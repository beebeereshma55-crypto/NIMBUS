import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyWsClose,
  computeReconnectDelayMs,
  MAX_WS_INBOUND_MESSAGE_BYTES,
  MAX_WS_OUTBOUND_MESSAGE_BYTES,
  NimbusRealtimeClient,
  resolveMatchWebSocketUrl,
  type FatalWsAuthError,
  type RealtimeStatus,
  type WebSocketLike,
} from './realtime-client';
import type { ServerWsMessage } from '../contracts/ws';

class MockSocket implements WebSocketLike {
  public readyState = 0; // CONNECTING
  public sent: string[] = [];
  public closedWith: { code?: number; reason?: string } | null = null;
  private listeners = new Map<string, Array<(ev: unknown) => void>>();

  addEventListener(type: string, listener: (ev: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.readyState = 3; // CLOSED
    this.closedWith = { code, reason };
  }

  emitOpen(): void {
    this.readyState = 1; // OPEN
    for (const fn of this.listeners.get('open') ?? []) fn({});
  }

  emitMessage(data: string): void {
    for (const fn of this.listeners.get('message') ?? []) fn({ data });
  }

  emitClose(code: number, reason = ''): void {
    this.readyState = 3; // CLOSED
    for (const fn of this.listeners.get('close') ?? []) fn({ code, reason });
  }
}

function buildLeaderboardPayload(count: number, namePadding = ''): string {
  const entries = Array.from({ length: count }, (_, idx) => ({
    rank: idx + 1,
    participantId: `p_user_${String(idx + 1).padStart(4, '0')}`,
    displayName: `Student ${idx + 1}${namePadding}`,
    teamId: null,
    scoreMilli: 500_000 + idx * 1000,
    totalAnswerTimeMs: 12_000 + idx * 50,
    correctCount: 5,
    wrongCount: 1,
    unansweredCount: 0,
    connected: true,
  }));

  return JSON.stringify({
    protocolVersion: '1.0',
    messageId: 'msg_lb_500',
    matchId: 'm_scale_500',
    type: 'leaderboard.updated',
    eventSeq: 42,
    entries,
  });
}

test('WebSocket inbound 256 KiB limit accepts a realistic 500-participant host leaderboard snapshot', () => {
  const sockets: MockSocket[] = [];
  const received: ServerWsMessage[] = [];
  const protocolErrors: string[] = [];

  const client = new NimbusRealtimeClient({
    matchId: 'm_scale_500',
    credential: { type: 'session', token: 'st_host_token_1234567890abcdef' },
    baseUrl: 'https://nimbus.example.edu',
    createSocket: () => {
      const s = new MockSocket();
      sockets.push(s);
      return s;
    },
    onMessage: (m) => received.push(m),
    onProtocolError: (e) => protocolErrors.push(e),
  });

  client.connect();
  assert.equal(sockets.length, 1);
  sockets[0].emitOpen();

  const payload = buildLeaderboardPayload(500);
  const byteLen = new TextEncoder().encode(payload).byteLength;
  assert.ok(byteLen > MAX_WS_OUTBOUND_MESSAGE_BYTES, '500-player host snapshot exceeds old 16 KiB cap');
  assert.ok(byteLen <= MAX_WS_INBOUND_MESSAGE_BYTES, '500-player host snapshot fits inside 256 KiB cap');

  sockets[0].emitMessage(payload);

  assert.equal(protocolErrors.length, 0);
  assert.equal(received.length, 1);
  assert.equal(received[0].type, 'leaderboard.updated');
  if (received[0].type === 'leaderboard.updated') {
    assert.equal(received[0].entries.length, 500);
  }
  assert.equal(sockets[0].closedWith, null);

  client.close();
});

test('WebSocket inbound frame exceeding 256 KiB is rejected gracefully without reconnect storm', () => {
  const sockets: MockSocket[] = [];
  const statuses: RealtimeStatus[] = [];
  const protocolErrors: string[] = [];

  const client = new NimbusRealtimeClient({
    matchId: 'm_scale_500',
    credential: { type: 'session', token: 'st_host_token_1234567890abcdef' },
    baseUrl: 'https://nimbus.example.edu',
    createSocket: () => {
      const s = new MockSocket();
      sockets.push(s);
      return s;
    },
    onStatus: (s) => statuses.push(s),
    onProtocolError: (e) => protocolErrors.push(e),
  });

  client.connect();
  sockets[0].emitOpen();

  const oversized = 'x'.repeat(MAX_WS_INBOUND_MESSAGE_BYTES + 1);
  sockets[0].emitMessage(oversized);

  assert.equal(protocolErrors.length, 1);
  assert.match(protocolErrors[0], /256 KiB/);
  assert.equal(sockets[0].closedWith?.code, 1009);
  assert.equal(client.connectionStatus, 'closed');
  assert.equal(statuses.includes('reconnecting'), false);
  assert.equal(sockets.length, 1);
});

test('Fatal close codes 4001 and 4003 halt automatic retries and notify onFatalAuthError', () => {
  for (const closeCode of [4001, 4003]) {
    const sockets: MockSocket[] = [];
    const statuses: RealtimeStatus[] = [];
    const fatalEvents: FatalWsAuthError[] = [];

    const client = new NimbusRealtimeClient({
      matchId: 'm_auth_test',
      credential: { type: 'session', token: 'st_player_token_1234567890abcdef' },
      baseUrl: 'https://nimbus.example.edu',
      createSocket: () => {
        const s = new MockSocket();
        sockets.push(s);
        return s;
      },
      onStatus: (s) => statuses.push(s),
      onFatalAuthError: (detail) => fatalEvents.push(detail),
    });

    client.connect();
    sockets[0].emitOpen();
    sockets[0].emitClose(closeCode, closeCode === 4003 ? 'Session revoked' : 'Invalid session');

    assert.equal(fatalEvents.length, 1);
    assert.equal(fatalEvents[0].code, closeCode);
    assert.equal(client.connectionStatus, 'closed');
    assert.equal(statuses.includes('reconnecting'), false);
    assert.equal(sockets.length, 1);
  }
});

test('Recoverable network close (1006) schedules exponential backoff reconnect with jitter', () => {
  const sockets: MockSocket[] = [];
  const statuses: RealtimeStatus[] = [];
  const fatalEvents: FatalWsAuthError[] = [];

  const client = new NimbusRealtimeClient({
    matchId: 'm_net_test',
    credential: { type: 'session', token: 'st_player_token_1234567890abcdef' },
    baseUrl: 'https://nimbus.example.edu',
    createSocket: () => {
      const s = new MockSocket();
      sockets.push(s);
      return s;
    },
    onStatus: (s) => statuses.push(s),
    onFatalAuthError: (detail) => fatalEvents.push(detail),
  });

  client.connect();
  sockets[0].emitOpen();
  sockets[0].emitClose(1006, 'Abnormal closure');

  assert.equal(fatalEvents.length, 0);
  assert.equal(client.connectionStatus, 'reconnecting');
  assert.equal(statuses.includes('reconnecting'), true);

  // Verify backoff bounds & jitter
  assert.equal(computeReconnectDelayMs(0, 0), 400);
  assert.equal(computeReconnectDelayMs(0, 1), 600);
  assert.equal(computeReconnectDelayMs(1, 0.5), 1000);
  assert.equal(computeReconnectDelayMs(10, 0.5), 15_000);

  client.close();
});

test('Duplicate connect() calls do not spawn duplicate WebSocket connections', () => {
  const sockets: MockSocket[] = [];
  const client = new NimbusRealtimeClient({
    matchId: 'm_dup_guard',
    credential: { type: 'session', token: 'st_player_token_1234567890abcdef' },
    baseUrl: 'https://nimbus.example.edu',
    createSocket: () => {
      const s = new MockSocket();
      sockets.push(s);
      return s;
    },
  });

  client.connect();
  client.connect();
  sockets[0].emitOpen();
  client.connect();

  assert.equal(sockets.length, 1);
  client.close();
});

test('classifyWsClose distinguishes fatal auth, protocol overflow, and recoverable network closes', () => {
  assert.equal(classifyWsClose(4001, 'Session expired').action, 'halt_fatal_auth');
  assert.equal(classifyWsClose(4003, 'Session revoked').action, 'halt_fatal_auth');
  assert.equal(classifyWsClose(1009, 'Message too large').action, 'halt_protocol');
  assert.equal(
    classifyWsClose(1000, '', { code: 'SESSION_REVOKED', message: 'Revoked' }).action,
    'halt_fatal_auth',
  );
  assert.equal(classifyWsClose(1006, '').action, 'reconnect');
  assert.equal(classifyWsClose(4008, 'Authentication timeout').action, 'reconnect');
});

test('resolveMatchWebSocketUrl builds wss:// match endpoint without query parameters', () => {
  const workerBase = 'https://nimbus-realtime-worker.mvishnuvardhan2229.workers.dev';
  assert.equal(
    resolveMatchWebSocketUrl(workerBase, 'match_alpha_01'),
    'wss://nimbus-realtime-worker.mvishnuvardhan2229.workers.dev/api/matches/match_alpha_01/ws',
  );
  assert.equal(
    resolveMatchWebSocketUrl(`${workerBase}/?token=forbidden`, 'match_alpha_01'),
    'wss://nimbus-realtime-worker.mvishnuvardhan2229.workers.dev/api/matches/match_alpha_01/ws',
  );
  assert.equal(
    resolveMatchWebSocketUrl(
      'wss://nimbus-realtime-worker.mvishnuvardhan2229.workers.dev',
      'match_alpha_01',
    ),
    'wss://nimbus-realtime-worker.mvishnuvardhan2229.workers.dev/api/matches/match_alpha_01/ws',
  );
  assert.equal(
    resolveMatchWebSocketUrl('http://127.0.0.1:8787', 'match_local_01'),
    'ws://127.0.0.1:8787/api/matches/match_local_01/ws',
  );

  // Verify NimbusRealtimeClient passes the exact wss:// URL to createSocket and authenticates via auth.hello frame
  const openedUrls: string[] = [];
  const sockets: MockSocket[] = [];
  const client = new NimbusRealtimeClient({
    matchId: 'match_alpha_01',
    credential: { type: 'session', token: 'st_session_token_1234567890abcdef' },
    baseUrl: workerBase,
    createSocket: (url) => {
      openedUrls.push(url);
      const s = new MockSocket();
      sockets.push(s);
      return s;
    },
  });
  client.connect();
  sockets[0].emitOpen();

  assert.deepEqual(openedUrls, [
    'wss://nimbus-realtime-worker.mvishnuvardhan2229.workers.dev/api/matches/match_alpha_01/ws',
  ]);
  assert.equal(sockets[0].sent.length, 1);
  const authFrame = JSON.parse(sockets[0].sent[0]) as { type: string; sessionToken?: string };
  assert.equal(authFrame.type, 'auth.hello');
  assert.equal(authFrame.sessionToken, 'st_session_token_1234567890abcdef');
  client.close();
});

