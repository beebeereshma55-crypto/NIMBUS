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

test('NimbusApiClient targets the configured Worker URL with credentials: include and Bearer auth', async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];

  const mockFetch: typeof fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, init });

    if (url.endsWith('/api/admin/me')) {
      return new Response(
        JSON.stringify({
          ok: true,
          admin: { adminId: 'admin_1', role: 'HOST', issuedAtMs: 1_700_000_000_000 },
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
          participantCount: 12,
          maxParticipants: 500,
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
    getAccessToken: () => 'adm_test_token_1234567890',
    fetchImpl: mockFetch,
  });

  await client.publicMatchStatus('match_demo');
  await client.adminMe();

  assert.equal(calls.length, 2);

  // Public request targets deployed Worker without Authorization header
  assert.equal(calls[0].url, `${DEPLOYED_WORKER_URL}/api/matches/match_demo/public-status`);
  assert.equal(calls[0].init.credentials, 'include');
  assert.equal(calls[0].init.cache, 'no-store');
  const publicHeaders = new Headers(calls[0].init.headers);
  assert.equal(publicHeaders.get('Authorization'), null);

  // Authenticated request targets deployed Worker with Bearer token
  assert.equal(calls[1].url, `${DEPLOYED_WORKER_URL}/api/admin/me`);
  assert.equal(calls[1].init.credentials, 'include');
  const authHeaders = new Headers(calls[1].init.headers);
  assert.equal(authHeaders.get('Authorization'), 'Bearer adm_test_token_1234567890');
});
