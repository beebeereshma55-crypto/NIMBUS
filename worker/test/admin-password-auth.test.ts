// Mock cloudflare:workers so workerEntry can be exercised in Node Jest unit tests
jest.mock(
  'cloudflare:workers',
  () => ({
    DurableObject: class {},
  }),
  { virtual: true },
);

import {
  ADMIN_PBKDF2_ITERATIONS,
  ADMIN_SESSION_COOKIE_NAME,
  ADMIN_SESSION_TTL_MS,
  createSignedAdminSessionCookie,
  hashAdminPassword,
  validateAdminPasswordPolicy,
  verifyAdminPasswordHash,
  verifySignedAdminSessionCookie,
} from '../src/auth/admin-auth';
import type { WorkerEnv } from '../src/env';
import workerEntry from '../src/worker-entry';

const TEST_SECRET = 'nimbus-unit-test-secret-0123456789abcdef0123456789abcdef';
const ALLOWED_ORIGIN = 'https://nimbus.pages.dev';

function createMockEnv(overrides: {
  allowedOrigins?: string;
  authenticateAdminPassword?: jest.Mock;
  validateAdminSession?: jest.Mock;
  revokeAdminSession?: jest.Mock;
  changeAdminPassword?: jest.Mock;
} = {}): WorkerEnv {
  const stub = {
    authenticateAdminPassword:
      overrides.authenticateAdminPassword ??
      jest.fn(async (input: { sessionId: string; sessionTtlMs: number }) => {
        const now = Date.now();
        return {
          ok: true as const,
          adminId: 'nimbus_admin',
          role: 'ADMIN' as const,
          sessionId: input.sessionId,
          issuedAtMs: now,
          expiresAtMs: now + input.sessionTtlMs,
        };
      }),
    validateAdminSession:
      overrides.validateAdminSession ??
      jest.fn(async () => ({
        valid: true as const,
        adminId: 'nimbus_admin',
        sessionId: 'sess_unit_01',
        issuedAtMs: Date.now() - 1_000,
        expiresAtMs: Date.now() + ADMIN_SESSION_TTL_MS,
      })),
    revokeAdminSession: overrides.revokeAdminSession ?? jest.fn(async () => true),
    changeAdminPassword:
      overrides.changeAdminPassword ??
      jest.fn(async () => ({ ok: true as const, sessionsInvalidated: true })),
  };

  return {
    NIMBUS_ENV: 'production',
    AWS_REGION: 'ap-southeast-2',
    ADMIN_AUTH_SECRET: TEST_SECRET,
    ALLOWED_ORIGINS: overrides.allowedOrigins ?? ALLOWED_ORIGIN,
    GAME_COORDINATOR: {
      getByName: () => stub,
    } as unknown as WorkerEnv['GAME_COORDINATOR'],
    GAME_ROOM: {} as unknown as WorkerEnv['GAME_ROOM'],
    QUESTION_BANK: {} as unknown as WorkerEnv['QUESTION_BANK'],
  };
}

describe('Single-administrator password hashing & policy', () => {
  test('hashes passwords with unique per-password PBKDF2-SHA256 salts and verifies accurately', async () => {
    const plain = 'NimbusStrongPass!2026';
    const hash1 = await hashAdminPassword(plain);
    const hash2 = await hashAdminPassword(plain);

    expect(hash1).toMatch(new RegExp(`^pbkdf2_sha256\\$${ADMIN_PBKDF2_ITERATIONS}\\$`));
    expect(hash1).not.toBe(hash2);
    expect(hash1).not.toContain(plain);

    await expect(verifyAdminPasswordHash(plain, hash1)).resolves.toBe(true);
    await expect(verifyAdminPasswordHash(plain, hash2)).resolves.toBe(true);
    await expect(verifyAdminPasswordHash('WrongPassword!2026', hash1)).resolves.toBe(false);
    await expect(verifyAdminPasswordHash(plain, 'malformed-hash')).resolves.toBe(false);
  });

  test('enforces strong password policy (min 12 chars, >=2 character classes, rejects weak/common)', () => {
    expect(validateAdminPasswordPolicy('short1!').ok).toBe(false);
    expect(validateAdminPasswordPolicy('aaaaaaaaaaaa').ok).toBe(false);
    expect(validateAdminPasswordPolicy('onlylowercaseletters').ok).toBe(false);
    expect(validateAdminPasswordPolicy('123456789012').ok).toBe(false);
    expect(validateAdminPasswordPolicy('password123456').ok).toBe(false);
    expect(validateAdminPasswordPolicy('NimbusAdmin!2026').ok).toBe(true);
    expect(validateAdminPasswordPolicy('correct-horse-battery-99').ok).toBe(true);
  });

  test('signs and verifies HttpOnly session cookies and rejects tampered cookies', async () => {
    const created = await createSignedAdminSessionCookie({
      secret: TEST_SECRET,
    });
    const verified = await verifySignedAdminSessionCookie({
      cookieValue: created.cookieValue,
      secret: TEST_SECRET,
    });
    expect(verified.sessionId).toBe(created.sessionId);
    expect(verified.tokenHash).toBe(created.tokenHash);
    expect(verified.tokenHash).toMatch(/^[0-9a-f]{64}$/);

    await expect(
      verifySignedAdminSessionCookie({
        cookieValue: `${created.cookieValue}tampered`,
        secret: TEST_SECRET,
      }),
    ).rejects.toThrow();

    await expect(
      verifySignedAdminSessionCookie({
        cookieValue: created.cookieValue,
        secret: 'different-secret-value-000000000000000000000000',
      }),
    ).rejects.toThrow();
  });
});

describe('Admin authentication routes & security headers', () => {
  test('POST /api/admin/login sets HttpOnly Secure SameSite=None Partitioned cookie with 8h TTL and exact CORS origin', async () => {
    const env = createMockEnv();
    const res = await workerEntry.fetch(
      new Request('https://nimbus-worker.example.dev/api/admin/login', {
        method: 'POST',
        headers: {
          Origin: ALLOWED_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ password: 'NimbusStrongPass!2026' }),
      }),
      env,
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ALLOWED_ORIGIN);
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBe('true');
    expect(res.headers.get('Cache-Control')).toBe('no-store');

    const setCookie = res.headers.get('Set-Cookie') ?? '';
    expect(setCookie).toContain(`${ADMIN_SESSION_COOKIE_NAME}=`);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=None');
    expect(setCookie).toContain('Partitioned');
    expect(setCookie).toContain(`Max-Age=${Math.floor(ADMIN_SESSION_TTL_MS / 1000)}`);

    const rawText = await res.text();
    expect(rawText).not.toContain(TEST_SECRET);
    expect(rawText).not.toContain('NimbusStrongPass!2026');
  });

  test('rejects untrusted cross-origin requests with 403 and never returns wildcard ACAO', async () => {
    const env = createMockEnv();
    const res = await workerEntry.fetch(
      new Request('https://nimbus-worker.example.dev/api/admin/login', {
        method: 'POST',
        headers: {
          Origin: 'https://evil.example.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ password: 'NimbusStrongPass!2026' }),
      }),
      env,
    );

    expect(res.status).toBe(403);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  test('removed token generator and non-existent registration/reset endpoints return 404', async () => {
    const env = createMockEnv();
    for (const path of [
      '/api/admin/tokens',
      '/api/admin/register',
      '/api/admin/signup',
      '/api/admin/reset-password',
      '/api/admin/forgot-password',
    ]) {
      const res = await workerEntry.fetch(
        new Request(`https://nimbus-worker.example.dev${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        }),
        env,
      );
      expect(res.status).toBe(404);
    }
  });
});
