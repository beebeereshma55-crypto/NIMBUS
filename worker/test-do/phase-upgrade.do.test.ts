import { reset, SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { adminHeaders } from './test-admin-auth';

function makeCustomQuizBody(
  requestId: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    requestId,
    title: 'Phase Upgrade Verification Match',
    gameType: 'LIVE_QUIZ',
    mode: 'CUSTOM',
    resultRevealPolicy: 'AFTER_ADMIN_PUBLISH',
    config: {
      maxParticipants: 50,
      jumbleQuestions: true,
      customConfig: {
        scoringProfile: 'ACCURACY_PLUS_SPEED',
        negativeMarkingMilli: 0,
      },
    },
    questions: [
      {
        questionId: 'q_01',
        orderIndex: 0,
        prompt: 'What is 10 + 5?',
        options: [
          { optionId: 'a', label: '15' },
          { optionId: 'b', label: '20' },
        ],
        correctOptionId: 'a',
        explanation: '10 + 5 = 15',
        timeLimitSec: 30,
        basePoints: 100,
      },
      {
        questionId: 'q_02',
        orderIndex: 1,
        prompt: 'What is 6 * 7?',
        options: [
          { optionId: 'a', label: '42' },
          { optionId: 'b', label: '48' },
        ],
        correctOptionId: 'a',
        explanation: '6 * 7 = 42',
        timeLimitSec: 30,
        basePoints: 100,
      },
    ],
    ...overrides,
  };
}

describe('13-Phase Upgrade Durable Object Integration', () => {
  beforeEach(async () => {
    await reset();
  });

  it('prevents deleting active matches (409) and allows deleting cancelled/completed matches (200)', async () => {
    const headers = await adminHeaders();

    const createRes = await SELF.fetch('http://localhost/api/matches', {
      method: 'POST',
      headers,
      body: JSON.stringify(makeCustomQuizBody('req_delete_test_01')),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { match: { matchId: string } };
    const matchId = created.match.matchId;

    // Open lobby -> still active, deletion MUST be blocked
    const lobbyRes = await SELF.fetch(`http://localhost/api/matches/${matchId}/commands`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ commandId: 'cmd_open_01', command: 'OPEN_LOBBY' }),
    });
    expect(lobbyRes.status).toBe(200);

    const blockedDelete = await SELF.fetch(`http://localhost/api/matches/${matchId}`, {
      method: 'DELETE',
      headers,
    });
    expect(blockedDelete.status).toBe(409);
    const blockedBody = (await blockedDelete.json()) as { error: { code: string } };
    expect(blockedBody.error.code).toBe('ACTIVE_MATCH_DELETE_FORBIDDEN');

    // Cancel match -> now inactive, safe deletion MUST succeed
    const cancelRes = await SELF.fetch(`http://localhost/api/matches/${matchId}/commands`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ commandId: 'cmd_cancel_01', command: 'CANCEL_MATCH' }),
    });
    expect(cancelRes.status).toBe(200);

    const okDelete = await SELF.fetch(`http://localhost/api/matches/${matchId}`, {
      method: 'DELETE',
      headers,
    });
    expect(okDelete.status).toBe(200);
    const okBody = (await okDelete.json()) as { deleted: boolean; matchId: string };
    expect(okBody.deleted).toBe(true);
    expect(okBody.matchId).toBe(matchId);

    // Match should no longer appear in coordinator listing
    const listRes = await SELF.fetch('http://localhost/api/matches', { headers });
    const listJson = (await listRes.json()) as { matches: Array<{ matchId: string }> };
    expect(listJson.matches.some((m) => m.matchId === matchId)).toBe(false);
  });

  it('tracks roster metadata separation, logs unauthorized join attempts, and exposes admin participants endpoint', async () => {
    const headers = await adminHeaders();

    const baseBody = makeCustomQuizBody('req_participants_01');
    const createRes = await SELF.fetch('http://localhost/api/matches', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        ...baseBody,
        config: {
          ...baseBody.config,
          requireRosterVerification: true,
          authorizedRoster: [
            {
              studentId: 'O210123',
              rollNumber: '14',
              fullName: 'Ananya Rao',
              branch: 'CSE',
              section: 'A',
            },
          ],
        },
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { match: { matchId: string } };
    const matchId = created.match.matchId;

    const openRes = await SELF.fetch(`http://localhost/api/matches/${matchId}/commands`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ commandId: 'cmd_open_02', command: 'OPEN_LOBBY' }),
    });
    expect(openRes.status).toBe(200);

    // Authorized student joins cleanly with optional blank displayName (auto-filled from roster!)
    const joinOk = await SELF.fetch(`http://localhost/api/matches/${matchId}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ studentId: 'O210123', displayName: '' }),
    });
    expect(joinOk.status).toBe(201);
    const joinOkJson = (await joinOk.json()) as { displayName: string };
    expect(joinOkJson.displayName).toBe('Ananya Rao');

    // Unauthorized student attempt gets rejected and recorded in audit log
    const joinBad = await SELF.fetch(`http://localhost/api/matches/${matchId}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ studentId: 'O219999', displayName: 'Intruder' }),
    });
    expect(joinBad.status).toBe(403);

    // Admin participants endpoint returns full metadata + rejected join audit log
    const partRes = await SELF.fetch(`http://localhost/api/matches/${matchId}/participants`, {
      headers,
    });
    expect(partRes.status).toBe(200);
    const partJson = (await partRes.json()) as {
      participants: Array<{
        displayName: string;
        studentId: string | null;
        rollNumber: string | null;
        branch: string | null;
        section: string | null;
      }>;
      rejectedAttempts: Array<{
        studentId: string;
        reasonCode: string;
      }>;
    };

    expect(partJson.participants).toHaveLength(1);
    expect(partJson.participants[0].displayName).toBe('Ananya Rao');
    expect(partJson.participants[0].studentId).toBe('O210123');
    expect(partJson.participants[0].rollNumber).toBe('14');
    expect(partJson.participants[0].branch).toBe('CSE');
    expect(partJson.participants[0].section).toBe('A');

    expect(partJson.rejectedAttempts.length).toBeGreaterThanOrEqual(1);
    expect(partJson.rejectedAttempts[0].studentId).toBe('O219999');
    expect(partJson.rejectedAttempts[0].reasonCode).toBe('ROSTER_NOT_AUTHORIZED');
  });

  it('removes and restores a QR participant only through the waiting-room admin controls', async () => {
    const headers = await adminHeaders();
    const createRes = await SELF.fetch('http://localhost/api/matches', {
      method: 'POST',
      headers,
      body: JSON.stringify(makeCustomQuizBody('req_remove_restore_01')),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { match: { matchId: string } };
    const matchId = created.match.matchId;

    const openRes = await SELF.fetch(`http://localhost/api/matches/${matchId}/commands`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ commandId: 'cmd_open_remove_01', command: 'OPEN_LOBBY' }),
    });
    expect(openRes.status).toBe(200);

    const joinRes = await SELF.fetch(`http://localhost/api/matches/${matchId}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ studentId: '2300101', displayName: 'QR Student' }),
    });
    expect(joinRes.status).toBe(201);
    const joined = (await joinRes.json()) as { participantId: string };
    expect(joined.participantId).toBeTruthy();

    const removeRes = await SELF.fetch(
      `http://localhost/api/matches/${matchId}/participants/${joined.participantId}/remove`,
      { method: 'POST', headers },
    );
    expect(removeRes.status).toBe(200);

    const removedRes = await SELF.fetch(`http://localhost/api/matches/${matchId}/participants`, { headers });
    const removedBody = (await removedRes.json()) as {
      participants: Array<{ participantId: string; removed: boolean; connectionStatus: string }>;
      summary: { total: number };
    };
    const removed = removedBody.participants.find((p) => p.participantId === joined.participantId);
    expect(removed?.removed).toBe(true);
    expect(removed?.connectionStatus).toBe('REVOKED');
    expect(removedBody.summary.total).toBe(1);

    const restoreRes = await SELF.fetch(
      `http://localhost/api/matches/${matchId}/participants/${joined.participantId}/restore`,
      { method: 'POST', headers },
    );
    expect(restoreRes.status).toBe(200);

    const restoredRes = await SELF.fetch(`http://localhost/api/matches/${matchId}/participants`, { headers });
    const restoredBody = (await restoredRes.json()) as {
      participants: Array<{ participantId: string; removed: boolean; connectionStatus: string }>;
    };
    const restored = restoredBody.participants.find((p) => p.participantId === joined.participantId);
    expect(restored?.removed).toBe(false);
    expect(restored?.connectionStatus).toBe('DISCONNECTED');
  });

  it('persists jumbled questions and returns per-question analytics in admin results', async () => {
    const headers = await adminHeaders();

    const createRes = await SELF.fetch('http://localhost/api/matches', {
      method: 'POST',
      headers,
      body: JSON.stringify(makeCustomQuizBody('req_analytics_01')),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { match: { matchId: string } };
    const matchId = created.match.matchId;

    await SELF.fetch(`http://localhost/api/matches/${matchId}/commands`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ commandId: 'cmd_open_03', command: 'OPEN_LOBBY' }),
    });

    await SELF.fetch(`http://localhost/api/matches/${matchId}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ studentId: '2300101', displayName: 'Student One' }),
    });

    await SELF.fetch(`http://localhost/api/matches/${matchId}/commands`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ commandId: 'cmd_start_03', command: 'START_MATCH' }),
    });

    await SELF.fetch(`http://localhost/api/matches/${matchId}/commands`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ commandId: 'cmd_end_03', command: 'END_MATCH' }),
    });

    const resultsRes = await SELF.fetch(`http://localhost/api/matches/${matchId}/results`, {
      headers,
    });
    expect(resultsRes.status).toBe(200);
    const resultsJson = (await resultsRes.json()) as {
      questions: Array<{
        questionId: string;
        answeredCount: number;
        correctCount: number;
        wrongCount: number;
        avgDurationMs: number | null;
      }>;
    };

    expect(resultsJson.questions).toHaveLength(2);
    expect(resultsJson.questions.map((q) => q.questionId).sort()).toEqual(['q_01', 'q_02']);
    for (const q of resultsJson.questions) {
      expect(typeof q.answeredCount).toBe('number');
      expect(typeof q.correctCount).toBe('number');
      expect(typeof q.wrongCount).toBe('number');
    }
  });
});
