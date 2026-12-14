import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCreateMatchPayload,
  buildJoinLink,
  canStudentChangeAnswer,
  classifyAdminMatchResultsState,
  formatDurationMs,
  formatScoreMilli,
  formatTimerMode,
  getAvailableHostCommands,
  ropePositionToLeftPercent,
  selectQuestionsForMatch,
} from './match-rules';
import { generateQrMatrix } from './qr-code';

test('ropePositionToLeftPercent maps Team A positive advantage left and Team B negative advantage right', () => {
  assert.equal(ropePositionToLeftPercent(0), 50);
  assert.equal(ropePositionToLeftPercent(100), 0);
  assert.equal(ropePositionToLeftPercent(-100), 100);
  assert.equal(ropePositionToLeftPercent(50), 25);
  assert.equal(ropePositionToLeftPercent(-50), 75);
  assert.equal(ropePositionToLeftPercent(250), 0);
  assert.equal(ropePositionToLeftPercent(-250), 100);
});

test('formatScoreMilli and formatDurationMs render clean tabular figures', () => {
  assert.equal(formatScoreMilli(null), 'Hidden');
  assert.equal(formatScoreMilli(542000), '542');
  assert.equal(formatScoreMilli(542500), '542.5');
  assert.equal(formatDurationMs(null), '—');
  assert.equal(formatDurationMs(12340), '12.3s');
  assert.equal(formatDurationMs(65400), '1m 05.4s');
});

test('buildCreateMatchPayload enforces official Buildathon Competition Mode rules', () => {
  const payload = buildCreateMatchPayload({
    requestId: 'req_official_01',
    title: 'Buildathon Finals',
    gameType: 'LIVE_QUIZ',
    mode: 'COMPETITION',
    resultRevealPolicy: 'AFTER_ADMIN_PUBLISH',
    officialTimeLimitSec: 120,
    maxParticipants: 900, // should be capped to 500 in Competition Mode
    questions: [
      {
        questionId: 'q_001',
        orderIndex: 99,
        prompt: 'What is 2 + 2?',
        options: [
          { optionId: 'a', label: '3' },
          { optionId: 'b', label: '4' },
        ],
        correctOptionId: 'b',
        explanation: 'Basic arithmetic',
        timeLimitSec: 30, // must be forced to official 120s
        basePoints: 100, // must be forced to official 500
      },
    ],
  });

  assert.equal(payload.mode, 'COMPETITION');
  assert.equal(payload.config?.officialTimeLimitSec, 120);
  assert.equal(payload.config?.maxParticipants, 500);
  assert.equal(payload.config?.customConfig, undefined);
  assert.equal(payload.questions[0].orderIndex, 0);
  assert.equal(payload.questions[0].timeLimitSec, 120);
  assert.equal(payload.questions[0].basePoints, 500);
});

test('buildCreateMatchPayload supports isolated Custom Mode configuration', () => {
  const payload = buildCreateMatchPayload({
    requestId: 'req_custom_01',
    title: 'Practice Custom Quiz',
    gameType: 'LIVE_QUIZ',
    mode: 'CUSTOM',
    resultRevealPolicy: 'IMMEDIATE',
    officialTimeLimitSec: 60,
    maxParticipants: 120,
    questions: [
      {
        questionId: 'q_001',
        orderIndex: 0,
        prompt: 'Pick A',
        options: [
          { optionId: 'a', label: 'Alpha' },
          { optionId: 'b', label: 'Beta' },
        ],
        correctOptionId: 'a',
        explanation: '',
        timeLimitSec: 45,
        basePoints: 250,
      },
    ],
    customOptions: {
      negativeMarkingPoints: 50,
      allowAnswerChange: true,
      allowCustomNavigation: true,
      wholeQuizTimerSec: 600,
    },
  });

  assert.equal(payload.mode, 'CUSTOM');
  assert.equal(payload.config?.customConfig?.negativeMarkingMilli, 50_000);
  assert.equal(payload.config?.customConfig?.allowAnswerChange, true);
  assert.equal(payload.config?.customConfig?.allowCustomNavigation, true);
  assert.equal(payload.config?.customConfig?.wholeQuizTimerSec, 600);
  assert.equal(payload.questions[0].timeLimitSec, 45);
  assert.equal(payload.questions[0].basePoints, 250);
});

test('getAvailableHostCommands exposes correct lifecycle commands per game and status', () => {
  const liveQuizCmds = getAvailableHostCommands('LIVE_QUIZ', 'IN_PROGRESS', false).map((c) => c.command);
  assert.deepEqual(liveQuizCmds, ['NEXT_QUESTION', 'CLOSE_QUESTION', 'PAUSE_MATCH', 'END_MATCH']);

  const tugCmds = getAvailableHostCommands('TUG_OF_WAR', 'IN_PROGRESS', false).map((c) => c.command);
  assert.deepEqual(tugCmds, ['PAUSE_MATCH', 'END_MATCH']);

  assert.deepEqual(
    getAvailableHostCommands('LIVE_QUIZ', 'COMPLETED', false).map((c) => c.command),
    ['PUBLISH_RESULTS'],
  );
  assert.deepEqual(getAvailableHostCommands('LIVE_QUIZ', 'COMPLETED', true), []);
});

test('buildJoinLink and generateQrMatrix produce valid link and square QR matrix', () => {
  const url = buildJoinLink('https://nimbus.rgukt.edu/', 'm_abc12345');
  assert.equal(url, 'https://nimbus.rgukt.edu/play?matchId=m_abc12345');
  assert.equal(
    buildJoinLink('https://nimbus.rgukt.edu/', 'm_abc12345', 'LIVE_QUIZ'),
    'https://nimbus.rgukt.edu/play?matchId=m_abc12345',
  );
  assert.equal(
    buildJoinLink('https://nimbus.rgukt.edu/', 'm_tug001', 'TUG_OF_WAR'),
    'https://nimbus.rgukt.edu/play?matchId=m_tug001&entry=team',
  );
  const matrix = generateQrMatrix(url);
  assert.ok(matrix.length >= 21);
  assert.equal(matrix.length, matrix[0].length);
  // Top-left finder core pixel is always dark
  assert.equal(matrix[3][3], true);
});

test('buildCreateMatchPayload supports scoringProfile and wholeQuizTimerSec for Tug of War Custom Mode while omitting Live Quiz-only options', () => {
  const payload = buildCreateMatchPayload({
    requestId: 'req_tug_custom_01',
    title: 'Custom Tug Round',
    gameType: 'TUG_OF_WAR',
    mode: 'CUSTOM',
    resultRevealPolicy: 'AFTER_ADMIN_PUBLISH',
    officialTimeLimitSec: 60,
    maxParticipants: 500,
    jumbleQuestions: true,
    usePermanentStudentRegistry: true,
    questions: [
      {
        questionId: 'q_tug_01',
        orderIndex: 0,
        prompt: 'Pull left',
        options: [
          { optionId: 'a', label: 'A' },
          { optionId: 'b', label: 'B' },
        ],
        correctOptionId: 'a',
        explanation: '',
        timeLimitSec: 30,
        basePoints: 100,
      },
    ],
    customOptions: {
      scoringProfile: 'ACCURACY_NEGATIVE',
      negativeMarkingPoints: 50,
      allowAnswerChange: true,
      allowCustomNavigation: true,
      wholeQuizTimerSec: 300,
    },
  });

  assert.equal(payload.gameType, 'TUG_OF_WAR');
  assert.equal(payload.mode, 'CUSTOM');
  assert.equal(payload.config?.maxParticipants, 10);
  assert.equal(payload.config?.jumbleQuestions, true);
  assert.equal(payload.config?.usePermanentStudentRegistry, true);
  assert.equal(payload.config?.customConfig?.scoringProfile, 'ACCURACY_NEGATIVE');
  assert.equal(payload.config?.customConfig?.negativeMarkingMilli, 50_000);
  assert.equal(payload.config?.customConfig?.wholeQuizTimerSec, 300);
  assert.equal(payload.config?.customConfig?.allowAnswerChange, undefined);
  assert.equal(payload.config?.customConfig?.allowCustomNavigation, undefined);
});

test('canStudentChangeAnswer locks Competition Mode, Tug of War, expired deadlines, and unadvertised Custom Mode', () => {
  // Competition Mode always locked even if flag is true
  assert.equal(
    canStudentChangeAnswer({
      gameType: 'LIVE_QUIZ',
      mode: 'COMPETITION',
      matchStatus: 'IN_PROGRESS',
      serverAllowAnswerChange: true,
      isDeadlineExpired: false,
    }),
    false,
  );
  // Tug of War always locked
  assert.equal(
    canStudentChangeAnswer({
      gameType: 'TUG_OF_WAR',
      mode: 'CUSTOM',
      matchStatus: 'IN_PROGRESS',
      serverAllowAnswerChange: true,
      isDeadlineExpired: false,
    }),
    false,
  );
  // Custom Live Quiz when backend omits flag (undefined) must stay locked (never invent true)
  assert.equal(
    canStudentChangeAnswer({
      gameType: 'LIVE_QUIZ',
      mode: 'CUSTOM',
      matchStatus: 'IN_PROGRESS',
      serverAllowAnswerChange: undefined,
      isDeadlineExpired: false,
    }),
    false,
  );
  // Custom Live Quiz when explicitly enabled and before deadline -> allowed
  assert.equal(
    canStudentChangeAnswer({
      gameType: 'LIVE_QUIZ',
      mode: 'CUSTOM',
      matchStatus: 'IN_PROGRESS',
      serverAllowAnswerChange: true,
      isDeadlineExpired: false,
    }),
    true,
  );
  // Custom Live Quiz after deadline -> locked
  assert.equal(
    canStudentChangeAnswer({
      gameType: 'LIVE_QUIZ',
      mode: 'CUSTOM',
      matchStatus: 'IN_PROGRESS',
      serverAllowAnswerChange: true,
      isDeadlineExpired: true,
    }),
    false,
  );
});

test('classifyAdminMatchResultsState accurately separates available, loading, archive_pending, and unavailable_backend', () => {
  assert.equal(
    classifyAdminMatchResultsState({
      matchStatus: 'COMPLETED',
      loadingDetails: true,
      loadingArchive: false,
      leaderboardCount: 0,
      archiveOutbox: null,
    }),
    'loading',
  );
  assert.equal(
    classifyAdminMatchResultsState({
      matchStatus: 'COMPLETED',
      loadingDetails: false,
      loadingArchive: false,
      leaderboardCount: 12,
      archiveOutbox: null,
    }),
    'available',
  );
  assert.equal(
    classifyAdminMatchResultsState({
      matchStatus: 'COMPLETED',
      loadingDetails: false,
      loadingArchive: false,
      leaderboardCount: 0,
      archiveOutbox: {
        id: 1,
        status: 'RETRY_PENDING',
        attempts: 2,
        archive_digest: 'abc',
        last_error_code: 'THROTTLED',
        next_retry_at_ms: 1_750_000_000_000,
        completed_at_ms: null,
        publish_sync_status: 'NONE',
        publish_sync_attempts: 0,
        publish_next_retry_at_ms: null,
      },
    }),
    'archive_pending',
  );
  assert.equal(
    classifyAdminMatchResultsState({
      matchStatus: 'COMPLETED',
      loadingDetails: false,
      loadingArchive: false,
      leaderboardCount: 0,
      archiveOutbox: {
        id: 1,
        status: 'COMPLETED',
        attempts: 1,
        archive_digest: 'abc',
        last_error_code: null,
        next_retry_at_ms: null,
        completed_at_ms: 1_750_000_000_000,
        publish_sync_status: 'COMPLETED',
        publish_sync_attempts: 1,
        publish_next_retry_at_ms: null,
      },
    }),
    'unavailable_backend',
  );
  assert.equal(
    classifyAdminMatchResultsState({
      matchStatus: 'LOBBY',
      loadingDetails: false,
      loadingArchive: false,
      leaderboardCount: 0,
      archiveOutbox: null,
    }),
    'not_completed',
  );
});

test('buildCreateMatchPayload enforces Official PDF Tug +1 scoring, Tug Unique allocation, and 4 scoring profiles', () => {
  const officialTug = buildCreateMatchPayload({
    requestId: 'req_tug_official_01',
    title: 'Official Tug',
    gameType: 'TUG_OF_WAR',
    mode: 'COMPETITION',
    resultRevealPolicy: 'AFTER_ADMIN_PUBLISH',
    officialTimeLimitSec: 60,
    maxParticipants: 10,
    questions: [
      {
        questionId: 'q_01',
        orderIndex: 0,
        prompt: 'Tug Q',
        options: [
          { optionId: 'a', label: 'Yes' },
          { optionId: 'b', label: 'No' },
        ],
        correctOptionId: 'a',
        explanation: '',
        timeLimitSec: 30,
        basePoints: 500, // Should normalize to +1 in Competition Mode Tug of War
      },
    ],
  });
  assert.equal(officialTug.questions[0].basePoints, 1);
  assert.equal(officialTug.config?.questionDistributionMode, 'SHARED_SET');

  const uniqueTug = buildCreateMatchPayload({
    requestId: 'req_tug_unique_01',
    title: 'Unique Tug',
    gameType: 'TUG_OF_WAR',
    mode: 'CUSTOM',
    resultRevealPolicy: 'WINNERS_ONLY',
    officialTimeLimitSec: 60,
    maxParticipants: 10,
    questionDistributionMode: 'UNIQUE_PER_PLAYER',
    questions: [
      {
        questionId: 'q_02',
        orderIndex: 0,
        questionType: 'EXACT_MATCH',
        prompt: 'Blank Q',
        options: [],
        correctOptionId: 'SQLite',
        acceptedAnswers: ['SQLite'],
        explanation: '',
        timeLimitSec: 30,
        basePoints: 10,
      },
    ],
  });
  assert.equal(uniqueTug.config?.questionDistributionMode, 'UNIQUE_PER_PLAYER');
  assert.equal(uniqueTug.resultRevealPolicy, 'WINNERS_ONLY');
  assert.equal(uniqueTug.questions[0].basePoints, 10);

  const speedQuiz = buildCreateMatchPayload({
    requestId: 'req_speed_01',
    title: 'Speed Quiz',
    gameType: 'LIVE_QUIZ',
    mode: 'CUSTOM',
    resultRevealPolicy: 'IMMEDIATE',
    officialTimeLimitSec: 60,
    maxParticipants: 200,
    questions: [
      {
        questionId: 'q_03',
        orderIndex: 0,
        prompt: 'Speed',
        options: [
          { optionId: 'a', label: 'A' },
          { optionId: 'b', label: 'B' },
        ],
        correctOptionId: 'a',
        explanation: '',
        timeLimitSec: 45,
        basePoints: 250,
      },
    ],
    customOptions: {
      scoringProfile: 'ACCURACY_PLUS_SPEED',
    },
  });
  assert.equal(speedQuiz.config?.customConfig?.scoringProfile, 'ACCURACY_PLUS_SPEED');
  assert.equal(speedQuiz.config?.customConfig?.negativeMarkingMilli, 0);
});

test('selectQuestionsForMatch enforces exact admin question count and never silently selects fewer', () => {
  const pool = [1, 2, 3, 4].map((idx) => ({
    questionId: `q_${idx}`,
    orderIndex: idx - 1,
    prompt: `Question ${idx}`,
    options: [
      { optionId: 'a', label: 'A' },
      { optionId: 'b', label: 'B' },
    ],
    correctOptionId: 'a',
    explanation: '',
    timeLimitSec: 30,
    basePoints: 100,
  }));

  const exact = selectQuestionsForMatch(pool, 3);
  assert.equal(exact.ok, true);
  assert.equal(exact.availableCount, 4);
  assert.equal(exact.requestedCount, 3);
  assert.deepEqual(
    exact.selected.map((q) => q.questionId),
    ['q_1', 'q_2', 'q_3'],
  );

  const shortage = selectQuestionsForMatch(pool, 6);
  assert.equal(shortage.ok, false);
  assert.equal(shortage.availableCount, 4);
  assert.equal(shortage.requestedCount, 6);
  assert.equal(shortage.selected.length, 0);
  assert.match(shortage.error ?? '', /only has 4/i);

  const empty = selectQuestionsForMatch([], 2);
  assert.equal(empty.ok, false);
  assert.equal(empty.availableCount, 0);

  assert.equal(formatTimerMode('PER_QUESTION'), 'Per-Question Timer');
  assert.equal(formatTimerMode('WHOLE_QUIZ'), 'Whole-Quiz Timer');
  assert.equal(formatTimerMode('WHOLE_QUIZ', 300), 'Whole-Quiz Timer (5m)');
});

