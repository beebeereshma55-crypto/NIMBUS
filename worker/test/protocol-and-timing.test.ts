import {
  AdminAuthError,
  assertEventSeqNotStale,
  computeDeadlineMs,
  computeRemainingMs,
  computeServerDurationMs,
  constantTimeEqual,
  CreateMatchRequestSchema,
  generateSafeId,
  generateSecureToken,
  isDeadlinePassed,
  JoinMatchRequestSchema,
  MAX_WS_MESSAGE_BYTES,
  parseClientWsMessage,
  sha256Hex,
  signAdminToken,
  verifyAdminToken,
  WindowRateLimiter,
  WS_PROTOCOL_VERSION,
} from '../src';

describe('Phase 3 protocol, auth, and timing unit tests', () => {
  test('validates versioned WebSocket client messages and rejects invalid or oversized payloads', () => {
    const validAnswer = parseClientWsMessage(
      JSON.stringify({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: 'msg_0001',
        matchId: 'm_0001',
        type: 'player.answer',
        questionId: 'q_0001',
        selectedOptionId: 'a',
        idempotencyKey: 'idem_0001',
      }),
    );
    expect(validAnswer.ok).toBe(true);

    const invalidJson = parseClientWsMessage('{bad json');
    expect(invalidJson).toMatchObject({ ok: false, code: 'INVALID_JSON' });

    const wrongVersion = parseClientWsMessage(
      JSON.stringify({
        protocolVersion: '2.0',
        messageId: 'msg_0001',
        matchId: 'm_0001',
        type: 'ping',
      }),
    );
    expect(wrongVersion).toMatchObject({ ok: false, code: 'INVALID_WS_MESSAGE' });

    const oversized = parseClientWsMessage('x'.repeat(MAX_WS_MESSAGE_BYTES + 1));
    expect(oversized).toMatchObject({ ok: false, code: 'MESSAGE_TOO_LARGE' });
  });

  test('validates HTTP join and create-match schemas (7-digit studentId)', () => {
    expect(
      JoinMatchRequestSchema.safeParse({
        displayName: 'Student A',
        studentId: '2100123',
      }).success,
    ).toBe(true);

    expect(
      JoinMatchRequestSchema.safeParse({
        displayName: 'Student Bad',
        studentId: '210012', // 6 digits
      }).success,
    ).toBe(false);

    expect(
      CreateMatchRequestSchema.safeParse({
        requestId: 'req_0001',
        title: 'Unit Match',
        gameType: 'LIVE_QUIZ',
        mode: 'COMPETITION',
        questions: [
          {
            questionId: 'q_001',
            orderIndex: 0,
            prompt: 'Test?',
            options: [
              { optionId: 'a', label: 'Yes' },
              { optionId: 'b', label: 'No' },
            ],
            correctOptionId: 'a',
            timeLimitSec: 60,
            basePoints: 500,
          },
        ],
      }).success,
    ).toBe(true);
  });

  test('server-authoritative timing, event sequence, and rate limiter helpers work deterministically', () => {
    const start = 1_700_000_000_000;
    const deadline = computeDeadlineMs(start, 60);
    expect(deadline).toBe(start + 60_000);
    expect(isDeadlinePassed(deadline, deadline)).toBe(false);
    expect(isDeadlinePassed(deadline + 1, deadline)).toBe(true);
    expect(isDeadlinePassed(deadline + 500, deadline, 500)).toBe(false);
    expect(isDeadlinePassed(deadline + 501, deadline, 500)).toBe(true);
    expect(computeRemainingMs(start + 15_000, deadline)).toBe(45_000);
    expect(computeRemainingMs(deadline + 5_000, deadline)).toBe(0);
    expect(computeServerDurationMs(start, start + 12_345, 60)).toBe(12_345);
    expect(computeServerDurationMs(start, start - 500, 60)).toBe(0);
    expect(computeServerDurationMs(start, start + 90_000, 60)).toBe(60_000);

    expect(assertEventSeqNotStale(5, 5).ok).toBe(true);
    expect(assertEventSeqNotStale(5, 4).ok).toBe(false);

    const limiter = new WindowRateLimiter(2, 1_000);
    expect(limiter.allow('s1', 1_000)).toBe(true);
    expect(limiter.allow('s1', 1_100)).toBe(true);
    expect(limiter.allow('s1', 1_200)).toBe(false);
    expect(limiter.allow('s1', 2_001)).toBe(true);
    limiter.prune(2_500);
    expect(limiter.trackedKeyCount).toBe(0);
  });

  test('admin HMAC token signing, verification, and CSPRNG token hashing', async () => {
    const secret = 'unit-test-hmac-secret-at-least-32-chars';
    const now = 1_700_000_000_000;
    const token = await signAdminToken({
      adminId: 'admin_01',
      secret,
      expiresAtMs: now + 60_000,
      issuedAtMs: now,
    });

    const verified = await verifyAdminToken({ token, secret, nowMs: now + 10_000 });
    expect(verified.adminId).toBe('admin_01');

    await expect(
      verifyAdminToken({ token, secret, nowMs: now + 60_000 }),
    ).rejects.toThrow(AdminAuthError);

    await expect(
      verifyAdminToken({ token: `${token}x`, secret, nowMs: now }),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });

    await expect(
      verifyAdminToken({ token, secret: undefined, nowMs: now }),
    ).rejects.toMatchObject({ code: 'AUTH_MISCONFIGURED' });

    await expect(
      verifyAdminToken({ token, secret: 'too-short', nowMs: now }),
    ).rejects.toMatchObject({ code: 'AUTH_MISCONFIGURED' });

    const tok1 = generateSecureToken();
    const tok2 = generateSecureToken();
    expect(tok1).not.toBe(tok2);
    expect(await sha256Hex(tok1)).toMatch(/^[a-f0-9]{64}$/);
    expect(constantTimeEqual('abc123', 'abc123')).toBe(true);
    expect(constantTimeEqual('abc123', 'abc124')).toBe(false);
    expect(generateSafeId('m', 6)).toMatch(/^m_[a-f0-9]{12}$/);
  });
});
