import test from 'node:test';
import assert from 'node:assert/strict';
import type { ReconnectMatchResponse } from '../contracts/api';
import {
  isStudentSessionExpired,
  mapReconnectResponseToStudentSession,
} from './student-session';

function buildReconnectResponse(
  overrides: Partial<ReconnectMatchResponse> = {},
): ReconnectMatchResponse {
  return {
    matchId: 'm_tug_001',
    sessionId: 'sess_abc123',
    role: 'PLAYER',
    principalId: 'p_student_42',
    sessionToken: 'st_fresh_token_1234567890abcdef',
    reconnectToken: 'rt_valid_token_1234567890abcdef',
    reconnectTokenExpiresAtMs: 2_000_000_000_000,
    snapshot: {
      protocolVersion: '1.0',
      messageId: 'msg_snap_01',
      matchId: 'm_tug_001',
      type: 'reconnect.snapshot',
      eventSeq: 12,
      role: 'PLAYER',
      principalId: 'p_student_42',
      matchStatus: 'IN_PROGRESS',
      interruptedReason: null,
      resultsPublished: false,
      currentQuestion: null,
      activeRound: null,
      myParticipant: {
        participantId: 'p_student_42',
        displayName: 'Aarav',
        teamId: 'B',
        scoreMilli: 1500000,
        totalAnswerTimeMs: 9200,
        correctCount: 3,
        wrongCount: 0,
        unansweredCount: 0,
        connected: true,
      },
      myAcceptedAnswerForActiveRound: null,
      leaderboard: [
        {
          rank: 1,
          participantId: 'p_student_01',
          displayName: 'Meera',
          teamId: 'A',
          scoreMilli: 2000000,
          totalAnswerTimeMs: 8100,
          correctCount: 4,
          wrongCount: 0,
          unansweredCount: 0,
          connected: true,
        },
        {
          rank: 2,
          participantId: 'p_student_42',
          displayName: 'Aarav',
          teamId: 'B',
          scoreMilli: 1500000,
          totalAnswerTimeMs: 9200,
          correctCount: 3,
          wrongCount: 0,
          unansweredCount: 0,
          connected: true,
        },
      ],
      serverNowMs: 1_750_000_000_000,
    },
    ...overrides,
  };
}

test('mapReconnectResponseToStudentSession maps principalId, Team B, displayName, and rank from backend response', () => {
  const restored = mapReconnectResponseToStudentSession(buildReconnectResponse(), 'Fallback Name');

  assert.equal(restored.joined.participantId, 'p_student_42');
  assert.equal(restored.joined.teamId, 'B');
  assert.equal(restored.stored.participantId, 'p_student_42');
  assert.equal(restored.stored.teamId, 'B');
  assert.equal(restored.displayName, 'Aarav');
  assert.equal(restored.myParticipant?.participantId, 'p_student_42');
  assert.equal(restored.myRank?.rank, 2);
});

test('mapReconnectResponseToStudentSession restores null teamId for Live Quiz without inventing a fake team', () => {
  const base = buildReconnectResponse();
  const liveQuizResponse = buildReconnectResponse({
    matchId: 'm_quiz_001',
    snapshot: {
      ...base.snapshot,
      matchId: 'm_quiz_001',
      myParticipant: {
        ...base.snapshot.myParticipant!,
        teamId: null,
      },
      leaderboard: [],
    },
  });

  const restored = mapReconnectResponseToStudentSession(liveQuizResponse, 'Saved Name');
  assert.equal(restored.joined.participantId, 'p_student_42');
  assert.equal(restored.joined.teamId, null);
  assert.equal(restored.stored.teamId, null);
  assert.equal(restored.myRank, null);
});

test('mapReconnectResponseToStudentSession handles null myParticipant gracefully without fabricating team or participant', () => {
  const base = buildReconnectResponse();
  const restored = mapReconnectResponseToStudentSession(
    buildReconnectResponse({
      snapshot: {
        ...base.snapshot,
        myParticipant: null,
        leaderboard: [],
      },
    }),
    'Stored Student',
  );

  assert.equal(restored.joined.participantId, 'p_student_42');
  assert.equal(restored.joined.teamId, null);
  assert.equal(restored.myParticipant, null);
  assert.equal(restored.displayName, 'Stored Student');
});

test('mapReconnectResponseToStudentSession rejects non-PLAYER role or mismatched principalId', () => {
  assert.throws(
    () => mapReconnectResponseToStudentSession(buildReconnectResponse({ role: 'HOST' })),
    /Expected PLAYER reconnect session/,
  );

  const base = buildReconnectResponse();
  assert.throws(
    () =>
      mapReconnectResponseToStudentSession(
        buildReconnectResponse({
          snapshot: {
            ...base.snapshot,
            myParticipant: {
              ...base.snapshot.myParticipant!,
              participantId: 'p_someone_else',
            },
          },
        }),
      ),
    /does not match session principalId/,
  );
});

test('isStudentSessionExpired accurately classifies expired and valid reconnect tokens', () => {
  const now = 1_750_000_000_000;
  assert.equal(isStudentSessionExpired({ reconnectTokenExpiresAtMs: now - 1 }, now), true);
  assert.equal(isStudentSessionExpired({ reconnectTokenExpiresAtMs: now }, now), true);
  assert.equal(isStudentSessionExpired({ reconnectTokenExpiresAtMs: now + 60_000 }, now), false);
});
