import { RuleValidationError } from '../src/engine/live-quiz-rules';
import {
  assertParticipantExpectedQuestion,
  computeTugLiveProgress,
  computeTugOfWarOutcome,
  computeTugRopePosition,
  generateTugParticipantQuestionOrder,
  generateUniqueTugQuestionAllocations,
  validateUniqueAllocationQuestionCount,
  resolveTugOfWarMatchRules,
  scoreTugOfWarAnswer,
  shuffleQuestionOrderCrypto,
  TUG_ROPE_CENTER,
  TUG_ROPE_MAX,
  TUG_ROPE_MIN,
  validateTugTeamJoin,
  validateTugTeamStartReadiness,
  type TugParticipantScoreSnapshot,
} from '../src/engine/tug-of-war-rules';
import type { MatchQuestionInput } from '../src/engine/types';

function makeTugQuestions(count = 5, timeLimitSec = 60, basePoints = 500): MatchQuestionInput[] {
  return Array.from({ length: count }, (_, idx) => ({
    questionId: `q_${String(idx + 1).padStart(4, '0')}`,
    orderIndex: idx,
    prompt: `Tug Question ${idx + 1}`,
    options: [
      { optionId: 'a', label: 'True' },
      { optionId: 'b', label: 'False' },
    ],
    correctOptionId: idx % 2 === 0 ? 'a' : 'b',
    explanation: `Tug explanation ${idx + 1}`,
    timeLimitSec,
    basePoints,
  }));
}

describe('Phase 5 Tug of War Standalone Rules Module', () => {
  test('validates team assignment, 1-5 capacity per team, rejects 6th player, and checks start readiness', () => {
    expect(validateTugTeamJoin({ teamId: 'A', currentTeamCount: 0 })).toBe('A');
    expect(validateTugTeamJoin({ teamId: 'B', currentTeamCount: 4 })).toBe('B');

    expect(() => validateTugTeamJoin({ teamId: 'C', currentTeamCount: 0 })).toThrow(RuleValidationError);
    expect(() => validateTugTeamJoin({ teamId: undefined, currentTeamCount: 0 })).toThrow(RuleValidationError);
    expect(() => validateTugTeamJoin({ teamId: 'A', currentTeamCount: 5 })).toThrow(
      /maximum of 5 players/,
    );
    expect(() => validateTugTeamJoin({ teamId: 'B', currentTeamCount: 5 })).toThrow(
      /maximum of 5 players/,
    );

    // Start readiness supports asymmetric sizes within 1..5 per team, rejects 0 or >5
    expect(() => validateTugTeamStartReadiness({ teamACount: 1, teamBCount: 1 })).not.toThrow();
    expect(() => validateTugTeamStartReadiness({ teamACount: 5, teamBCount: 5 })).not.toThrow();
    expect(() => validateTugTeamStartReadiness({ teamACount: 2, teamBCount: 4 })).not.toThrow();
    expect(() => validateTugTeamStartReadiness({ teamACount: 0, teamBCount: 3 })).toThrow(RuleValidationError);
    expect(() => validateTugTeamStartReadiness({ teamACount: 3, teamBCount: 0 })).toThrow(RuleValidationError);
    expect(() => validateTugTeamStartReadiness({ teamACount: 6, teamBCount: 2 })).toThrow(RuleValidationError);
  });

  test('validates match rules reusing per-question timeLimitSec without requiring a separate match timer', () => {
    const resolved = resolveTugOfWarMatchRules({
      gameType: 'TUG_OF_WAR',
      mode: 'COMPETITION',
      questions: makeTugQuestions(4, 30, 250),
    });

    expect(resolved.gameType).toBe('TUG_OF_WAR');
    expect(resolved.minPlayersPerTeam).toBe(1);
    expect(resolved.maxPlayersPerTeam).toBe(5);
    expect(resolved.maxTotalPlayers).toBe(10);
    expect(resolved.totalQuestionDurationSec).toBe(120);
    expect(resolved.maxTeamPossibleScoreMilliPerPlayer).toBe(1_000_000);

    expect(() =>
      resolveTugOfWarMatchRules({
        gameType: 'TUG_OF_WAR',
        mode: 'COMPETITION',
        questions: makeTugQuestions(2, 60, 500),
        config: { maxParticipants: 11 },
      }),
    ).toThrow(RuleValidationError);
  });

  test('generates deterministic, stable, participant-specific shuffled question orders and enforces expected step', () => {
    const orderedIds = Array.from({ length: 10 }, (_, i) => `q_${String(i + 1).padStart(4, '0')}`);

    const p1OrderFirst = generateTugParticipantQuestionOrder({
      matchId: 'm_tug_001',
      participantId: 'p_alpha_01',
      orderedQuestionIds: orderedIds,
    });
    const p1OrderRepeat = generateTugParticipantQuestionOrder({
      matchId: 'm_tug_001',
      participantId: 'p_alpha_01',
      orderedQuestionIds: orderedIds,
    });
    const p2Order = generateTugParticipantQuestionOrder({
      matchId: 'm_tug_001',
      participantId: 'p_bravo_02',
      orderedQuestionIds: orderedIds,
    });
    const p3Order = generateTugParticipantQuestionOrder({
      matchId: 'm_tug_001',
      participantId: 'p_charlie_03',
      orderedQuestionIds: orderedIds,
    });

    // Exact determinism for the same participant
    expect(p1OrderRepeat).toEqual(p1OrderFirst);
    // Preserves every question with no duplicates/omissions
    expect([...p1OrderFirst].sort()).toEqual([...orderedIds].sort());
    expect([...p2Order].sort()).toEqual([...orderedIds].sort());
    // Distinct participants get independent orders
    expect(p1OrderFirst).not.toEqual(p2Order);
    expect(p2Order).not.toEqual(p3Order);

    // Step enforcement prevents answering another participant's question out of order
    expect(
      assertParticipantExpectedQuestion({
        questionOrder: p1OrderFirst,
        currentStepIndex: 0,
        submittedQuestionId: p1OrderFirst[0],
      }),
    ).toEqual({ ok: true });

    const wrongQ = orderedIds.find((id) => id !== p1OrderFirst[0])!;
    const rejected = assertParticipantExpectedQuestion({
      questionOrder: p1OrderFirst,
      currentStepIndex: 0,
      submittedQuestionId: wrongQ,
    });
    expect(rejected.ok).toBe(false);
  });

  test('validates mirrored unique allocation capacity and rotates remainder deterministically across matches', async () => {
    const {
      computeRotatedSlotQuestionCounts,
      generateMirroredUniqueTugQuestionAllocations,
    } = await import('../src/engine/tug-of-war-rules');

    expect(() =>
      validateUniqueAllocationQuestionCount({ questionCount: 10, teamACount: 3, teamBCount: 3 }),
    ).not.toThrow();
    expect(() =>
      validateUniqueAllocationQuestionCount({ questionCount: 2, teamACount: 3, teamBCount: 2 }),
    ).toThrow(/at least 3 questions/);
    expect(() => validateUniqueAllocationQuestionCount({ questionCount: 10, playerCount: 1 })).toThrow(
      /2–10 joined players/,
    );

    expect(computeRotatedSlotQuestionCounts({ questionCount: 10, slotCount: 3, remainderRotationOffset: 0 })).toEqual([4, 3, 3]);
    expect(computeRotatedSlotQuestionCounts({ questionCount: 10, slotCount: 3, remainderRotationOffset: 1 })).toEqual([3, 4, 3]);
    expect(computeRotatedSlotQuestionCounts({ questionCount: 10, slotCount: 3, remainderRotationOffset: 2 })).toEqual([3, 3, 4]);

    const questionIds = Array.from({ length: 10 }, (_, i) => `q_${i + 1}`);
    const participants = [
      { participantId: 'p_a1', teamId: 'A' as const, joinedAtMs: 1 },
      { participantId: 'p_a2', teamId: 'A' as const, joinedAtMs: 2 },
      { participantId: 'p_a3', teamId: 'A' as const, joinedAtMs: 3 },
      { participantId: 'p_b1', teamId: 'B' as const, joinedAtMs: 4 },
      { participantId: 'p_b2', teamId: 'B' as const, joinedAtMs: 5 },
      { participantId: 'p_b3', teamId: 'B' as const, joinedAtMs: 6 },
    ];
    const m0 = generateMirroredUniqueTugQuestionAllocations({
      matchId: 'm_mirror_01',
      participants,
      orderedQuestionIds: questionIds,
      remainderRotationOffset: 0,
    });
    expect(m0.summary.teamASlotCounts).toEqual([4, 3, 3]);
    expect(m0.summary.teamBSlotCounts).toEqual([4, 3, 3]);
    expect(m0.summary.balanced).toBe(true);
    expect(m0.summary.exactDivisible).toBe(false);

    // Mirrored slots on Team A and Team B get the exact same question subset (independently shuffled)
    expect([...m0.allocations.p_a1].sort()).toEqual([...m0.allocations.p_b1].sort());
    expect([...m0.allocations.p_a2].sort()).toEqual([...m0.allocations.p_b2].sort());
    expect([...m0.allocations.p_a3].sort()).toEqual([...m0.allocations.p_b3].sort());

    // Team A covers entire pool with zero duplicates; Team B covers entire pool with zero duplicates
    const teamAAll = [...m0.allocations.p_a1, ...m0.allocations.p_a2, ...m0.allocations.p_a3];
    const teamBAll = [...m0.allocations.p_b1, ...m0.allocations.p_b2, ...m0.allocations.p_b3];
    expect(new Set(teamAAll).size).toBe(10);
    expect(new Set(teamBAll).size).toBe(10);
  });

  test('allocates legacy single-array partition deterministically with balanced remainder rotation', () => {
    const participantIds = ['p_a', 'p_b', 'p_c', 'p_d'];
    const questionIds = Array.from({ length: 20 }, (_, i) => `q_${i + 1}`);
    const first = generateUniqueTugQuestionAllocations({ matchId: 'm_unique_001', participantIds, orderedQuestionIds: questionIds });
    const repeat = generateUniqueTugQuestionAllocations({ matchId: 'm_unique_001', participantIds, orderedQuestionIds: questionIds });
    expect(repeat).toEqual(first);
    expect(Object.values(first).every((items) => items.length === 5)).toBe(true);
    const flattened = Object.values(first).flat();
    expect(flattened).toHaveLength(questionIds.length);
    expect(new Set(flattened).size).toBe(questionIds.length);
    expect([...flattened].sort()).toEqual([...questionIds].sort());

    // Uneven count distributes within +-1 and rotates remainder across offsets
    const uneven0 = generateUniqueTugQuestionAllocations({
      matchId: 'm_unique_002',
      participantIds: ['p_a', 'p_b', 'p_c'],
      orderedQuestionIds: questionIds.slice(0, 10),
      remainderRotationOffset: 0,
    });
    const uneven1 = generateUniqueTugQuestionAllocations({
      matchId: 'm_unique_002',
      participantIds: ['p_a', 'p_b', 'p_c'],
      orderedQuestionIds: questionIds.slice(0, 10),
      remainderRotationOffset: 1,
    });
    expect([uneven0.p_a.length, uneven0.p_b.length, uneven0.p_c.length]).toEqual([4, 3, 3]);
    expect([uneven1.p_a.length, uneven1.p_b.length, uneven1.p_c.length]).toEqual([3, 4, 3]);
    expect(() => generateUniqueTugQuestionAllocations({
      matchId: 'm_unique_003', participantIds: ['p_a', 'p_a'], orderedQuestionIds: questionIds,
    })).toThrow(/Participant IDs must be unique/);
  });

  test('scores correct answers, scores wrong answers zero, bounds duration cleanly', () => {
    const qStart = 1_797_000_000_000;
    const deadline = qStart + 60_000;

    expect(
      scoreTugOfWarAnswer({
        isCorrect: true,
        basePoints: 500,
        questionStartedAtMs: qStart,
        acceptedAtMs: qStart + 4_250,
        timeLimitSec: 60,
        deadlineAtMs: deadline,
      }),
    ).toEqual({
      isCorrect: true,
      scoreDeltaMilli: 500_000,
      answerDurationMs: 4_250,
    });

    expect(
      scoreTugOfWarAnswer({
        isCorrect: false,
        basePoints: 500,
        questionStartedAtMs: qStart,
        acceptedAtMs: qStart + 2_100,
        timeLimitSec: 60,
        deadlineAtMs: deadline,
      }),
    ).toEqual({
      isCorrect: false,
      scoreDeltaMilli: 0,
      answerDurationMs: 2_100,
    });
  });

  test('computes deterministic bounded rope position centered at zero on equal scores', () => {
    expect(
      computeTugRopePosition({
        teamAScoreMilli: 1_500_000,
        teamBScoreMilli: 1_500_000,
        maxTeamPossibleScoreMilli: 5_000_000,
      }),
    ).toBe(TUG_ROPE_CENTER);

    // Correct answer on Team A moves rope strictly positive
    const posA = computeTugRopePosition({
      teamAScoreMilli: 2_000_000,
      teamBScoreMilli: 1_500_000,
      maxTeamPossibleScoreMilli: 5_000_000,
    });
    expect(posA).toBe(10);

    // Symmetric Team B advantage yields -10
    const posB = computeTugRopePosition({
      teamAScoreMilli: 1_500_000,
      teamBScoreMilli: 2_000_000,
      maxTeamPossibleScoreMilli: 5_000_000,
    });
    expect(posB).toBe(-10);

    // Clamped at +100 and -100 boundaries even if score delta exceeds scale
    expect(
      computeTugRopePosition({
        teamAScoreMilli: 10_000_000,
        teamBScoreMilli: 0,
        maxTeamPossibleScoreMilli: 5_000_000,
      }),
    ).toBe(TUG_ROPE_MAX);
    expect(
      computeTugRopePosition({
        teamAScoreMilli: 0,
        teamBScoreMilli: 10_000_000,
        maxTeamPossibleScoreMilli: 5_000_000,
      }),
    ).toBe(TUG_ROPE_MIN);

    // Non-zero tiny advantage preserves sign (+/- 1) rather than vanishing to 0
    expect(
      computeTugRopePosition({
        teamAScoreMilli: 1_000,
        teamBScoreMilli: 0,
        maxTeamPossibleScoreMilli: 50_000_000,
      }),
    ).toBe(1);
  });

  test('resolves Team A win, Team B win, lower aggregate time tie-break (with center rope=0), and exact tie', () => {
    const baseA: TugParticipantScoreSnapshot = {
      participantId: 'p_a1',
      teamId: 'A',
      scoreMilli: 1_000_000,
      totalAnswerTimeMs: 12_000,
      correctCount: 2,
      wrongCount: 1,
      unansweredCount: 0,
      finished: true,
    };
    const baseB: TugParticipantScoreSnapshot = {
      participantId: 'p_b1',
      teamId: 'B',
      scoreMilli: 500_000,
      totalAnswerTimeMs: 9_000,
      correctCount: 1,
      wrongCount: 1,
      unansweredCount: 1,
      finished: true,
    };

    // 1. Team A higher score
    const winA = computeTugOfWarOutcome({
      participants: [baseA, baseB],
      maxTeamPossibleScoreMilliPerPlayer: 1_500_000,
    });
    expect(winA.winnerTeamId).toBe('A');
    expect(winA.tieBreakOutcome).toBe('HIGHER_SCORE');
    expect(winA.ropeFinalPosition).toBeGreaterThan(0);

    // 2. Team B higher score
    const winB = computeTugOfWarOutcome({
      participants: [baseA, { ...baseB, scoreMilli: 1_500_000 }],
      maxTeamPossibleScoreMilliPerPlayer: 1_500_000,
    });
    expect(winB.winnerTeamId).toBe('B');
    expect(winB.tieBreakOutcome).toBe('HIGHER_SCORE');
    expect(winB.ropeFinalPosition).toBeLessThan(0);

    // 3. Tied score -> lower aggregate answer time wins, AND ropeFinalPosition stays strictly 0!
    const tieTimeWinner = computeTugOfWarOutcome({
      participants: [
        { ...baseA, scoreMilli: 1_000_000, totalAnswerTimeMs: 12_000 },
        { ...baseB, scoreMilli: 1_000_000, totalAnswerTimeMs: 9_500 },
      ],
      maxTeamPossibleScoreMilliPerPlayer: 1_500_000,
    });
    expect(tieTimeWinner.winnerTeamId).toBe('B');
    expect(tieTimeWinner.tieBreakOutcome).toBe('LOWER_AGGREGATE_TIME');
    expect(tieTimeWinner.ropeFinalPosition).toBe(0);

    // 4. Exact tie -> TIE + EXACT_TIE + rope=0
    const exactTie = computeTugOfWarOutcome({
      participants: [
        { ...baseA, scoreMilli: 1_000_000, totalAnswerTimeMs: 10_000 },
        { ...baseB, scoreMilli: 1_000_000, totalAnswerTimeMs: 10_000 },
      ],
      maxTeamPossibleScoreMilliPerPlayer: 1_500_000,
    });
    expect(exactTie.winnerTeamId).toBe('TIE');
    expect(exactTie.tieBreakOutcome).toBe('EXACT_TIE');
    expect(exactTie.ropeFinalPosition).toBe(0);

    // Verify live team progress aggregation across multiple players per team
    const progress = computeTugLiveProgress({
      participants: [
        { ...baseA, participantId: 'p_a1', scoreMilli: 1_000_000, totalAnswerTimeMs: 10_000, finished: true },
        { ...baseA, participantId: 'p_a2', scoreMilli: 500_000, totalAnswerTimeMs: 7_000, finished: false },
        { ...baseB, participantId: 'p_b1', scoreMilli: 500_000, totalAnswerTimeMs: 5_000, finished: true },
      ],
      maxTeamPossibleScoreMilliPerPlayer: 1_500_000,
    });
    expect(progress.teams.A.playerCount).toBe(2);
    expect(progress.teams.A.completedPlayers).toBe(1);
    expect(progress.teams.A.scoreMilli).toBe(1_500_000);
    expect(progress.teams.A.totalAnswerTimeMs).toBe(17_000);
    expect(progress.teams.B.playerCount).toBe(1);
    expect(progress.teams.B.scoreMilli).toBe(500_000);
    expect(progress.leaderTeamId).toBe('A');
    expect(progress.ropePosition).toBe(33);
  });

  test('supports all 4 scoring profiles for Tug of War and drives rope position accordingly', () => {
    const qStart = 1_797_000_000_000;
    const deadline = qStart + 60_000;

    // 1. ACCURACY_ONLY: basePoints only, no speed bonus, wrong = 0
    const accCorrect = scoreTugOfWarAnswer({
      isCorrect: true,
      basePoints: 100,
      questionStartedAtMs: qStart,
      acceptedAtMs: qStart + 10_000,
      timeLimitSec: 60,
      deadlineAtMs: deadline,
      scoringProfile: 'ACCURACY_ONLY',
    });
    expect(accCorrect.scoreDeltaMilli).toBe(100_000);

    // 2. ACCURACY_PLUS_SPEED: basePoints + floor(remainingSec) = 100 + 50 = 150
    const speedCorrect = scoreTugOfWarAnswer({
      isCorrect: true,
      basePoints: 100,
      questionStartedAtMs: qStart,
      acceptedAtMs: qStart + 10_000,
      timeLimitSec: 60,
      deadlineAtMs: deadline,
      scoringProfile: 'ACCURACY_PLUS_SPEED',
    });
    expect(speedCorrect.scoreDeltaMilli).toBe(150_000);

    // 3. OFFICIAL_PDF Tug rule: configured base points only (Live Quiz speed formula is separate).
    const officialCorrect = scoreTugOfWarAnswer({
      isCorrect: true,
      basePoints: 100,
      questionStartedAtMs: qStart,
      acceptedAtMs: qStart + 10_000,
      timeLimitSec: 60,
      deadlineAtMs: deadline,
      scoringProfile: 'OFFICIAL_PDF',
    });
    expect(officialCorrect.scoreDeltaMilli).toBe(100_000);

    // 4. ACCURACY_NEGATIVE: correct = basePoints, wrong = -negativeMarkingMilli (shifts rope toward opponent!)
    const negWrong = scoreTugOfWarAnswer({
      isCorrect: false,
      basePoints: 100,
      questionStartedAtMs: qStart,
      acceptedAtMs: qStart + 5_000,
      timeLimitSec: 60,
      deadlineAtMs: deadline,
      scoringProfile: 'ACCURACY_NEGATIVE',
      negativeMarkingMilli: 25_000,
    });
    expect(negWrong.scoreDeltaMilli).toBe(-25_000);

    // Verify negative Team A score moves rope toward Team B (< 0)
    const ropeAfterNeg = computeTugRopePosition({
      teamAScoreMilli: -25_000,
      teamBScoreMilli: 0,
      maxTeamPossibleScoreMilli: 100_000,
    });
    expect(ropeAfterNeg).toBeLessThan(0);

    // CSPRNG server-side question jumbling preserves exact set without duplicates/omissions
    const input = ['q1', 'q2', 'q3', 'q4', 'q5', 'q6'];
    const shuffled = shuffleQuestionOrderCrypto(input);
    expect(shuffled).toHaveLength(input.length);
    expect([...shuffled].sort()).toEqual([...input].sort());
  });
});

