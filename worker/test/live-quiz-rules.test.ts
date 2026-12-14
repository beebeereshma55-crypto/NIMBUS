import {
  evaluateExactMatchAnswer,
  isAnswerRevealVisibleForPolicy,
  isRankedTie,
  isScoreVisibleForPolicy,
  normalizeExactMatchAnswer,
  OFFICIAL_LIVE_QUIZ_BASE_POINTS,
  OFFICIAL_LIVE_QUIZ_MAX_PLAYERS,
  resolveLiveQuizMatchRules,
  RuleValidationError,
  scoreCustomLiveQuizAnswer,
  scoreOfficialLiveQuizAnswer,
  validateHostCommandRules,
} from '../src/engine/live-quiz-rules';
import type { MatchQuestionInput } from '../src/engine/types';

function makeOfficialQuestions(timeLimitSec: 60 | 120, count = 2): MatchQuestionInput[] {
  return Array.from({ length: count }, (_, idx) => ({
    questionId: `q_${String(idx + 1).padStart(4, '0')}`,
    orderIndex: idx,
    prompt: `Official Question ${idx + 1}`,
    options: [
      { optionId: 'a', label: 'Correct' },
      { optionId: 'b', label: 'Wrong' },
    ],
    correctOptionId: 'a',
    explanation: 'Explanation text',
    timeLimitSec,
    basePoints: OFFICIAL_LIVE_QUIZ_BASE_POINTS,
  }));
}

describe('Phase 4 Live Quiz Rules (Competition Mode vs Custom Mode)', () => {
  test('enforces official 60s/120s timer, 500 base points, max 500 players, and rejects Custom settings in Competition Mode', () => {
    const r60 = resolveLiveQuizMatchRules({
      gameType: 'LIVE_QUIZ',
      mode: 'COMPETITION',
      resultRevealPolicy: 'AFTER_ADMIN_PUBLISH',
      questions: makeOfficialQuestions(60),
    });
    expect(r60.officialTimeLimitSec).toBe(60);
    expect(r60.maxParticipants).toBe(OFFICIAL_LIVE_QUIZ_MAX_PLAYERS);
    expect(r60.custom.negativeMarkingMilli).toBe(0);
    expect(r60.custom.allowAnswerChange).toBe(false);
    expect(r60.custom.allowCustomNavigation).toBe(false);
    expect(r60.custom.wholeQuizTimerSec).toBeNull();

    const r120 = resolveLiveQuizMatchRules({
      gameType: 'LIVE_QUIZ',
      mode: 'COMPETITION',
      resultRevealPolicy: 'IMMEDIATE',
      questions: makeOfficialQuestions(120),
      config: { officialTimeLimitSec: 120 },
    });
    expect(r120.officialTimeLimitSec).toBe(120);

    // Reject non-60/120 timers in Competition Mode
    expect(() =>
      resolveLiveQuizMatchRules({
        gameType: 'LIVE_QUIZ',
        mode: 'COMPETITION',
        resultRevealPolicy: 'AFTER_ADMIN_PUBLISH',
        questions: [
          {
            ...makeOfficialQuestions(60, 1)[0],
            timeLimitSec: 45,
          },
        ],
      }),
    ).toThrow(RuleValidationError);

    // Reject altered basePoints in Competition Mode
    expect(() =>
      resolveLiveQuizMatchRules({
        gameType: 'LIVE_QUIZ',
        mode: 'COMPETITION',
        resultRevealPolicy: 'AFTER_ADMIN_PUBLISH',
        questions: [
          {
            ...makeOfficialQuestions(60, 1)[0],
            basePoints: 1000,
          },
        ],
      }),
    ).toThrow(RuleValidationError);

    // Reject customConfig in Competition Mode
    expect(() =>
      resolveLiveQuizMatchRules({
        gameType: 'LIVE_QUIZ',
        mode: 'COMPETITION',
        resultRevealPolicy: 'AFTER_ADMIN_PUBLISH',
        questions: makeOfficialQuestions(60),
        config: { customConfig: { negativeMarkingMilli: 100_000 } },
      }),
    ).toThrow(RuleValidationError);

    // Reject > 500 participants in Competition Mode
    expect(() =>
      resolveLiveQuizMatchRules({
        gameType: 'LIVE_QUIZ',
        mode: 'COMPETITION',
        resultRevealPolicy: 'AFTER_ADMIN_PUBLISH',
        questions: makeOfficialQuestions(60),
        config: { maxParticipants: 501 },
      }),
    ).toThrow(RuleValidationError);
  });

  test('calculates official 60s and 120s scoring with exact whole-second boundary semantics', () => {
    const startMs = 1_796_900_000_000;
    const deadline60 = startMs + 60_000;

    // 60.000s left -> 500 + 60 = 560 pts
    expect(
      scoreOfficialLiveQuizAnswer({
        isCorrect: true,
        serverNowMs: startMs,
        deadlineAtMs: deadline60,
        timeLimitSec: 60,
      }),
    ).toEqual({
      isCorrect: true,
      scoreDeltaMilli: 560_000,
      answerDurationMs: 0,
      remainingWholeSeconds: 60,
    });

    // 59.999s left -> floor(59999/1000) = 59 -> 559 pts
    expect(
      scoreOfficialLiveQuizAnswer({
        isCorrect: true,
        serverNowMs: startMs + 1,
        deadlineAtMs: deadline60,
        timeLimitSec: 60,
      }),
    ).toEqual({
      isCorrect: true,
      scoreDeltaMilli: 559_000,
      answerDurationMs: 1,
      remainingWholeSeconds: 59,
    });

    // Exactly 1.000s left -> 500 + 1 = 501 pts
    expect(
      scoreOfficialLiveQuizAnswer({
        isCorrect: true,
        serverNowMs: deadline60 - 1_000,
        deadlineAtMs: deadline60,
        timeLimitSec: 60,
      }),
    ).toEqual({
      isCorrect: true,
      scoreDeltaMilli: 501_000,
      answerDurationMs: 59_000,
      remainingWholeSeconds: 1,
    });

    // 0.999s left -> floor(999/1000) = 0 -> 500 pts
    expect(
      scoreOfficialLiveQuizAnswer({
        isCorrect: true,
        serverNowMs: deadline60 - 999,
        deadlineAtMs: deadline60,
        timeLimitSec: 60,
      }),
    ).toEqual({
      isCorrect: true,
      scoreDeltaMilli: 500_000,
      answerDurationMs: 59_001,
      remainingWholeSeconds: 0,
    });

    // Exact deadline (0.000s left) -> 500 pts
    expect(
      scoreOfficialLiveQuizAnswer({
        isCorrect: true,
        serverNowMs: deadline60,
        deadlineAtMs: deadline60,
        timeLimitSec: 60,
      }),
    ).toEqual({
      isCorrect: true,
      scoreDeltaMilli: 500_000,
      answerDurationMs: 60_000,
      remainingWholeSeconds: 0,
    });

    // Incorrect at 60s -> strictly 0 points (no negative marking), duration tracked for tie-breaks
    expect(
      scoreOfficialLiveQuizAnswer({
        isCorrect: false,
        serverNowMs: startMs + 5_250,
        deadlineAtMs: deadline60,
        timeLimitSec: 60,
      }),
    ).toEqual({
      isCorrect: false,
      scoreDeltaMilli: 0,
      answerDurationMs: 5_250,
      remainingWholeSeconds: 54,
    });

    // 120s official timer boundary
    const deadline120 = startMs + 120_000;
    expect(
      scoreOfficialLiveQuizAnswer({
        isCorrect: true,
        serverNowMs: startMs + 45_500, // 74_500 ms remaining -> 74 whole seconds
        deadlineAtMs: deadline120,
        timeLimitSec: 120,
      }),
    ).toEqual({
      isCorrect: true,
      scoreDeltaMilli: 574_000,
      answerDurationMs: 45_500,
      remainingWholeSeconds: 74,
    });
  });

  test('isolates Custom Mode negative marking and custom navigation from Competition Mode', () => {
    const customRules = resolveLiveQuizMatchRules({
      gameType: 'LIVE_QUIZ',
      mode: 'CUSTOM',
      resultRevealPolicy: 'AFTER_ADMIN_PUBLISH',
      questions: [
        {
          ...makeOfficialQuestions(60, 1)[0],
          timeLimitSec: 45,
          basePoints: 1000,
        },
      ],
      config: {
        customConfig: {
          negativeMarkingMilli: 250_000,
          allowAnswerChange: true,
          allowCustomNavigation: true,
          wholeQuizTimerSec: 300,
        },
      },
    });
    expect(customRules.officialTimeLimitSec).toBeNull();
    expect(customRules.custom.negativeMarkingMilli).toBe(250_000);
    expect(customRules.custom.allowAnswerChange).toBe(true);
    expect(customRules.custom.allowCustomNavigation).toBe(true);
    expect(customRules.custom.wholeQuizTimerSec).toBe(300);

    const wrongCustom = scoreCustomLiveQuizAnswer({
      isCorrect: false,
      serverNowMs: 10_000,
      deadlineAtMs: 45_000,
      timeLimitSec: 45,
      basePoints: 1000,
      custom: customRules.custom,
    });
    expect(wrongCustom.scoreDeltaMilli).toBe(-250_000);

    // Host navigation checks
    expect(() =>
      validateHostCommandRules({
        gameType: 'LIVE_QUIZ',
        mode: 'COMPETITION',
        command: 'NEXT_QUESTION',
        currentQuestionIndex: 0,
        questionIndex: 2,
        allowCustomNavigation: false,
      }),
    ).toThrow(RuleValidationError);

    expect(() =>
      validateHostCommandRules({
        gameType: 'LIVE_QUIZ',
        mode: 'COMPETITION',
        command: 'START_MATCH',
        currentQuestionIndex: -1,
        timeLimitSecOverride: 30,
        allowCustomNavigation: false,
      }),
    ).toThrow(RuleValidationError);

    expect(() =>
      validateHostCommandRules({
        gameType: 'LIVE_QUIZ',
        mode: 'CUSTOM',
        command: 'NEXT_QUESTION',
        currentQuestionIndex: 0,
        questionIndex: 2,
        allowCustomNavigation: true,
      }),
    ).not.toThrow();
  });

  test('tie-break equality and result reveal policy matrix', () => {
    expect(
      isRankedTie(
        { scoreMilli: 1_100_000, totalAnswerTimeMs: 12_500 },
        { scoreMilli: 1_100_000, totalAnswerTimeMs: 12_500 },
      ),
    ).toBe(true);
    expect(
      isRankedTie(
        { scoreMilli: 1_100_000, totalAnswerTimeMs: 12_500 },
        { scoreMilli: 1_100_000, totalAnswerTimeMs: 12_501 },
      ),
    ).toBe(false);

    expect(
      isScoreVisibleForPolicy({
        policy: 'AFTER_MATCH_END',
        matchStatus: 'COMPLETED',
        resultsPublished: false,
      }),
    ).toBe(true);
    expect(
      isScoreVisibleForPolicy({
        policy: 'AFTER_ADMIN_PUBLISH',
        matchStatus: 'COMPLETED',
        resultsPublished: false,
      }),
    ).toBe(false);
    expect(
      isAnswerRevealVisibleForPolicy({
        policy: 'SCORE_ONLY',
        matchStatus: 'COMPLETED',
        resultsPublished: true,
      }),
    ).toBe(false);
    expect(
      isScoreVisibleForPolicy({
        policy: 'SCORE_ONLY',
        matchStatus: 'COMPLETED',
        resultsPublished: true,
      }),
    ).toBe(true);
    expect(
      isScoreVisibleForPolicy({
        policy: 'WINNERS_ONLY',
        matchStatus: 'COMPLETED',
        resultsPublished: false,
      }),
    ).toBe(false);
    expect(
      isScoreVisibleForPolicy({
        policy: 'WINNERS_ONLY',
        matchStatus: 'COMPLETED',
        resultsPublished: true,
      }),
    ).toBe(true);
    expect(
      isAnswerRevealVisibleForPolicy({
        policy: 'WINNERS_ONLY',
        matchStatus: 'COMPLETED',
        resultsPublished: true,
      }),
    ).toBe(true);
  });

  test('supports all four established scoring profiles in Custom Mode and exact-match normalization', () => {
    // 1. Accuracy Only
    const accOnlyRules = resolveLiveQuizMatchRules({
      gameType: 'LIVE_QUIZ',
      mode: 'CUSTOM',
      resultRevealPolicy: 'IMMEDIATE',
      questions: [{ ...makeOfficialQuestions(60, 1)[0], basePoints: 200, timeLimitSec: 40 }],
      config: { customConfig: { scoringProfile: 'ACCURACY_ONLY' } },
    });
    expect(accOnlyRules.custom.scoringProfile).toBe('ACCURACY_ONLY');
    expect(
      scoreCustomLiveQuizAnswer({
        isCorrect: true,
        serverNowMs: 10_000,
        deadlineAtMs: 40_000,
        timeLimitSec: 40,
        basePoints: 200,
        custom: accOnlyRules.custom,
      }).scoreDeltaMilli,
    ).toBe(200_000);

    // 2. Accuracy + Speed
    const accSpeedRules = resolveLiveQuizMatchRules({
      gameType: 'LIVE_QUIZ',
      mode: 'CUSTOM',
      resultRevealPolicy: 'IMMEDIATE',
      questions: [{ ...makeOfficialQuestions(60, 1)[0], basePoints: 200, timeLimitSec: 40 }],
      config: { customConfig: { scoringProfile: 'ACCURACY_PLUS_SPEED' } },
    });
    expect(
      scoreCustomLiveQuizAnswer({
        isCorrect: true,
        serverNowMs: 10_000,
        deadlineAtMs: 40_000,
        timeLimitSec: 40,
        basePoints: 200,
        custom: accSpeedRules.custom,
      }).scoreDeltaMilli,
    ).toBe(230_000);

    // 3. Official PDF Scoring (500 + remaining whole sec; example: 60s @ 6s elapsed -> 554, @ 54s -> 506)
    const start = 1_796_900_000_000;
    const deadline60 = start + 60_000;
    expect(
      scoreOfficialLiveQuizAnswer({
        isCorrect: true,
        serverNowMs: start + 6_000,
        deadlineAtMs: deadline60,
        timeLimitSec: 60,
      }).scoreDeltaMilli,
    ).toBe(554_000);
    expect(
      scoreOfficialLiveQuizAnswer({
        isCorrect: true,
        serverNowMs: start + 54_000,
        deadlineAtMs: deadline60,
        timeLimitSec: 60,
      }).scoreDeltaMilli,
    ).toBe(506_000);

    // 4. Accuracy + Negative Marking
    const accNegRules = resolveLiveQuizMatchRules({
      gameType: 'LIVE_QUIZ',
      mode: 'CUSTOM',
      resultRevealPolicy: 'IMMEDIATE',
      questions: [{ ...makeOfficialQuestions(60, 1)[0], basePoints: 200, timeLimitSec: 40 }],
      config: {
        customConfig: { scoringProfile: 'ACCURACY_NEGATIVE', negativeMarkingMilli: 75_000 },
      },
    });
    expect(
      scoreCustomLiveQuizAnswer({
        isCorrect: false,
        serverNowMs: 10_000,
        deadlineAtMs: 40_000,
        timeLimitSec: 40,
        basePoints: 200,
        custom: accNegRules.custom,
      }).scoreDeltaMilli,
    ).toBe(-75_000);

    // Exact-match normalization
    expect(normalizeExactMatchAnswer('  Consistent   HASHING \n')).toBe('consistent hashing');
    expect(
      evaluateExactMatchAnswer({
        submittedText: '  CONSISTENT   hashing  ',
        acceptedAnswers: ['Consistent Hashing', 'hash ring'],
      }),
    ).toBe(true);
    expect(
      evaluateExactMatchAnswer({
        submittedText: '   ',
        acceptedAnswers: ['Consistent Hashing'],
      }),
    ).toBe(false);
  });
});
