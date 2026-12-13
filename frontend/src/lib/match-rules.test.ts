import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCreateMatchPayload,
  buildJoinLink,
  canStudentChangeAnswer,
  classifyAdminMatchResultsState,
  formatDurationMs,
  formatScoreMilli,
  getAvailableHostCommands,
  ropePositionToLeftPercent,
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

test('buildCreateMatchPayload omits unsupported Live Quiz customConfig overrides for Tug of War Custom Mode', () => {
  const payload = buildCreateMatchPayload({
    requestId: 'req_tug_custom_01',
    title: 'Custom Tug Round',
    gameType: 'TUG_OF_WAR',
    mode: 'CUSTOM',
    resultRevealPolicy: 'IMMEDIATE',
    officialTimeLimitSec: 60,
    maxParticipants: 500,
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
      negativeMarkingPoints: 50,
      allowAnswerChange: true,
      allowCustomNavigation: true,
      wholeQuizTimerSec: 300,
    },
  });

  assert.equal(payload.gameType, 'TUG_OF_WAR');
  assert.equal(payload.mode, 'CUSTOM');
  assert.equal(payload.config?.maxParticipants, 10);
  assert.equal(payload.config?.customConfig, undefined);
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
