import assert from 'node:assert/strict';
import test from 'node:test';
import { NimbusApiClient, resolveApiBaseUrl } from './api-client';

const DEPLOYED_WORKER_URL = 'https://nimbus-realtime-worker.mvishnuvardhan2229.workers.dev';

test('resolveApiBaseUrl strips trailing slashes and prefers explicit override over env default', () => {
  assert.equal(resolveApiBaseUrl(undefined, `${DEPLOYED_WORKER_URL}/`), DEPLOYED_WORKER_URL);
  assert.equal(resolveApiBaseUrl(`  ${DEPLOYED_WORKER_URL}///  `, 'https://other.example'), DEPLOYED_WORKER_URL);
  assert.equal(resolveApiBaseUrl('', DEPLOYED_WORKER_URL), '');
  assert.equal(resolveApiBaseUrl(undefined, ''), '');
});

test('NimbusApiClient targets the configured Worker URL with credentials: include and no Authorization header', async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];

  const mockFetch: typeof fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, init });

    if (url.endsWith('/api/admin/login')) {
      return new Response(
        JSON.stringify({
          authenticated: true,
          admin: {
            adminId: 'nimbus_admin',
            role: 'ADMIN',
            issuedAtMs: 1_750_000_000_000,
            expiresAtMs: 1_750_028_800_000,
            sessionId: 'sess_test_1',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (url.endsWith('/api/admin/me')) {
      return new Response(
        JSON.stringify({
          authenticated: true,
          admin: {
            adminId: 'nimbus_admin',
            role: 'ADMIN',
            issuedAtMs: 1_750_000_000_000,
            expiresAtMs: 1_750_028_800_000,
            sessionId: 'sess_test_1',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (url.endsWith('/api/matches/match_demo/public-status')) {
      return new Response(
        JSON.stringify({
          matchId: 'match_demo',
          title: 'Buildathon Qualifier',
          gameType: 'LIVE_QUIZ',
          mode: 'COMPETITION',
          status: 'LOBBY',
          questionCount: 10,
          resultRevealPolicy: 'AFTER_ADMIN_PUBLISH',
          resultsPublished: false,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const client = new NimbusApiClient({
    baseUrl: `${DEPLOYED_WORKER_URL}/`,
    fetchImpl: mockFetch,
  });

  await client.publicMatchStatus('match_demo');
  const loginRes = await client.adminLogin('StrongAdminPass!2026');
  await client.adminMe();

  assert.equal(calls.length, 3);
  assert.equal(loginRes.admin.adminId, 'nimbus_admin');
  assert.equal(loginRes.admin.sessionId, 'sess_test_1');

  // Public request targets deployed Worker with credentials: include
  assert.equal(calls[0].url, `${DEPLOYED_WORKER_URL}/api/matches/match_demo/public-status`);
  assert.equal(calls[0].init.credentials, 'include');
  assert.equal(calls[0].init.cache, 'no-store');
  assert.equal(new Headers(calls[0].init.headers).get('Authorization'), null);

  // Password login sends { password } with credentials: include
  assert.equal(calls[1].url, `${DEPLOYED_WORKER_URL}/api/admin/login`);
  assert.equal(calls[1].init.method, 'POST');
  assert.equal(calls[1].init.credentials, 'include');
  assert.deepEqual(JSON.parse(String(calls[1].init.body)), { password: 'StrongAdminPass!2026' });

  // Authenticated request relies solely on HttpOnly cookie (no Bearer Authorization header)
  assert.equal(calls[2].url, `${DEPLOYED_WORKER_URL}/api/admin/me`);
  assert.equal(calls[2].init.credentials, 'include');
  assert.equal(new Headers(calls[2].init.headers).get('Authorization'), null);
});

test('NimbusApiClient.changeAdminPassword sends POST /api/admin/change-password and validates input locally', async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];

  const mockFetch: typeof fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, init });
    return new Response(
      JSON.stringify({
        ok: true,
        passwordChanged: true,
        sessionsInvalidated: true,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };

  const client = new NimbusApiClient({
    baseUrl: DEPLOYED_WORKER_URL,
    fetchImpl: mockFetch,
  });

  // Client schema rejects short, mismatched, or unchanged passwords before hitting the network
  assert.throws(() =>
    client.changeAdminPassword({
      currentPassword: 'OldPassword!2026',
      newPassword: 'short',
      confirmPassword: 'short',
    }),
  );
  assert.throws(() =>
    client.changeAdminPassword({
      currentPassword: 'OldPassword!2026',
      newPassword: 'NewStrongPassword!2026',
      confirmPassword: 'DifferentPassword!2026',
    }),
  );
  assert.throws(() =>
    client.changeAdminPassword({
      currentPassword: 'SamePassword!2026',
      newPassword: 'SamePassword!2026',
      confirmPassword: 'SamePassword!2026',
    }),
  );
  assert.equal(calls.length, 0);

  const result = await client.changeAdminPassword({
    currentPassword: 'OldPassword!2026',
    newPassword: 'NewStrongPassword!2026',
    confirmPassword: 'NewStrongPassword!2026',
  });
  assert.equal(result.passwordChanged, true);
  assert.equal(result.sessionsInvalidated, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${DEPLOYED_WORKER_URL}/api/admin/change-password`);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.credentials, 'include');
  assert.equal(new Headers(calls[0].init.headers).get('Authorization'), null);
});
