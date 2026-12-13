import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCreateMatchPayload,
  buildJoinLink,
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
  const matrix = generateQrMatrix(url);
  assert.ok(matrix.length >= 21);
  assert.equal(matrix.length, matrix[0].length);
  // Top-left finder core pixel is always dark
  assert.equal(matrix[3][3], true);
});
