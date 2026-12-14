import {
  ClientWsMessageSchema,
  MAX_WS_INBOUND_MESSAGE_BYTES,
  MAX_WS_OUTBOUND_MESSAGE_BYTES,
  ServerWsMessageSchema,
  WS_PROTOCOL_VERSION,
  type ClientWsMessage,
  type ServerWsMessage,
} from '../contracts/ws';
import { resolveApiBaseUrl } from './api-client';
import { serverClock } from './server-clock';

export { MAX_WS_INBOUND_MESSAGE_BYTES, MAX_WS_OUTBOUND_MESSAGE_BYTES };

export type RealtimeStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'closed';
export type RealtimeCredential =
  | { readonly type: 'session'; readonly token: string }
  | { readonly type: 'reconnect'; readonly token: string };

export interface FatalWsAuthError {
  readonly code: number;
  readonly reason: string;
  readonly serverCode?: string;
  readonly message: string;
}

export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'open', listener: () => void): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<string | ArrayBuffer>) => void): void;
  addEventListener(type: 'error', listener: () => void): void;
  addEventListener(type: 'close', listener: (event: CloseEvent) => void): void;
}

export interface RealtimeClientOptions {
  readonly matchId: string;
  readonly credential: RealtimeCredential;
  readonly baseUrl?: string;
  readonly onStatus?: (status: RealtimeStatus) => void;
  readonly onMessage?: (message: ServerWsMessage) => void;
  readonly onCredential?: (credential: RealtimeCredential) => void;
  readonly onError?: (error: Error) => void;
  readonly onFatalAuthError?: (detail: FatalWsAuthError) => void;
  readonly onProtocolError?: (message: string) => void;
  readonly maxReconnectAttempts?: number;
  /** Maximum accepted server->client frame size in bytes (defaults to 256 KiB). */
  readonly maxInboundMessageBytes?: number;
  /** Optional socket factory for deterministic unit tests. */
  readonly createSocket?: (url: string) => WebSocketLike;
}

export const FATAL_AUTH_WS_CLOSE_CODES = new Set<number>([4001, 4003]);
export const FATAL_AUTH_SERVER_ERROR_CODES = new Set<string>([
  'INVALID_SESSION',
  'SESSION_REVOKED',
  'SESSION_EXPIRED',
  'UNAUTHORIZED',
  'FORBIDDEN',
]);

const WS_READY_STATE_CONNECTING = 0;
const WS_READY_STATE_OPEN = 1;
const MAX_RECONNECT_DELAY_MS = 15_000;
const HEARTBEAT_INTERVAL_MS = 25_000;
const textEncoder = new TextEncoder();

export type WsCloseDisposition =
  | {
      readonly action: 'halt_fatal_auth';
      readonly code: number;
      readonly reason: string;
      readonly serverCode?: string;
      readonly message: string;
    }
  | {
      readonly action: 'halt_protocol';
      readonly code: number;
      readonly reason: string;
      readonly message: string;
    }
  | {
      readonly action: 'reconnect';
      readonly code: number;
      readonly reason: string;
    };

/**
 * Pure state-machine classifier for WebSocket close events.
 * Fatal session/authentication errors (`4001`, `4003`, or non-retryable auth errors)
 * halt automatic retries immediately; network/transient closures schedule backoff reconnects.
 */
export function classifyWsClose(
  code: number,
  reason: string,
  lastFatalAuthServerError: { readonly code: string; readonly message: string } | null = null,
  protocolHalted = false,
): WsCloseDisposition {
  const cleanReason = reason.trim();

  if (protocolHalted || code === 1009) {
    return {
      action: 'halt_protocol',
      code,
      reason: cleanReason,
      message:
        cleanReason ||
        'Realtime frame exceeded the maximum client protocol safety limit. Refresh the page or reduce snapshot size.',
    };
  }

  if (FATAL_AUTH_WS_CLOSE_CODES.has(code)) {
    const message =
      code === 4003
        ? 'Your session was revoked by the host. Please return to the entry screen if you need to rejoin.'
        : cleanReason.toLowerCase().includes('revoked')
          ? 'Your session was revoked by the host. Please return to the entry screen.'
          : 'Your match session expired or is no longer valid. Please rejoin the match.';
    return {
      action: 'halt_fatal_auth',
      code,
      reason: cleanReason,
      serverCode: lastFatalAuthServerError?.code,
      message,
    };
  }

  if (lastFatalAuthServerError) {
    return {
      action: 'halt_fatal_auth',
      code,
      reason: cleanReason,
      serverCode: lastFatalAuthServerError.code,
      message: lastFatalAuthServerError.message,
    };
  }

  return {
    action: 'reconnect',
    code,
    reason: cleanReason,
  };
}

export function computeReconnectDelayMs(attempt: number, randomUnit = Math.random()): number {
  const safeAttempt = Math.max(0, Math.floor(attempt));
  const clampedRandom = Math.max(0, Math.min(1, randomUnit));
  const base = Math.min(MAX_RECONNECT_DELAY_MS, 500 * 2 ** safeAttempt);
  return Math.round(base * (0.8 + clampedRandom * 0.4));
}

function createMessageId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `msg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export function resolveMatchWebSocketUrl(
  baseUrl: string | undefined,
  matchId: string,
  fallbackOrigin?: string,
): string {
  const configuredBase = resolveApiBaseUrl(baseUrl);
  const source =
    configuredBase ||
    fallbackOrigin ||
    (typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000');
  const url = new URL(`/api/matches/${encodeURIComponent(matchId)}/ws`, source);
  if (url.protocol === 'https:' || url.protocol === 'wss:') {
    url.protocol = 'wss:';
  } else if (url.protocol === 'http:' || url.protocol === 'ws:') {
    url.protocol = 'ws:';
  } else {
    throw new Error(`Unsupported WebSocket base URL protocol: ${url.protocol}`);
  }
  url.search = '';
  url.hash = '';
  return url.toString();
}

export class NimbusRealtimeClient {
  private socket: WebSocketLike | null = null;
  private status: RealtimeStatus = 'idle';
  private credential: RealtimeCredential;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectAttempts = 0;
  private intentionalClose = false;
  private protocolHalted = false;
  private lastFatalAuthServerError: { readonly code: string; readonly message: string } | null = null;
  private lastEventSeq = -1;

  constructor(private readonly options: RealtimeClientOptions) {
    this.credential = options.credential;
  }

  connect(): void {
    if (
      this.status === 'connecting' ||
      this.status === 'connected' ||
      this.status === 'reconnecting' ||
      this.reconnectTimer !== null
    ) {
      return;
    }
    if (
      this.socket &&
      (this.socket.readyState === WS_READY_STATE_CONNECTING ||
        this.socket.readyState === WS_READY_STATE_OPEN)
    ) {
      return;
    }
    this.intentionalClose = false;
    this.protocolHalted = false;
    this.lastFatalAuthServerError = null;
    this.openSocket();
  }

  private setStatus(status: RealtimeStatus): void {
    this.status = status;
    this.options.onStatus?.(status);
  }

  private openSocket(): void {
    if (this.intentionalClose) return;
    if (
      this.socket &&
      (this.socket.readyState === WS_READY_STATE_CONNECTING ||
        this.socket.readyState === WS_READY_STATE_OPEN)
    ) {
      return;
    }
    this.setStatus(this.reconnectAttempts === 0 ? 'connecting' : 'reconnecting');

    const url = resolveMatchWebSocketUrl(this.options.baseUrl, this.options.matchId);
    let socket: WebSocketLike;
    try {
      socket = this.options.createSocket
        ? this.options.createSocket(url)
        : (new WebSocket(url) as unknown as WebSocketLike);
    } catch (error) {
      this.options.onError?.(error instanceof Error ? error : new Error('WebSocket connection failed.'));
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;

    socket.addEventListener('open', () => {
      if (this.socket !== socket || this.intentionalClose) return;
      const auth: ClientWsMessage = {
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: createMessageId(),
        matchId: this.options.matchId,
        type: 'auth.hello',
        ...(this.credential.type === 'session'
          ? { sessionToken: this.credential.token }
          : { reconnectToken: this.credential.token }),
      };
      this.send(auth);
    });

    socket.addEventListener('message', (event: MessageEvent<string | ArrayBuffer>) => {
      if (this.socket !== socket) return;
      const raw = typeof event.data === 'string'
        ? event.data
        : event.data instanceof ArrayBuffer
          ? new TextDecoder().decode(event.data)
          : '';
      if (!raw) return;

      const maxInboundBytes = this.options.maxInboundMessageBytes ?? MAX_WS_INBOUND_MESSAGE_BYTES;
      const frameBytes = textEncoder.encode(raw).byteLength;
      if (frameBytes > maxInboundBytes) {
        const limitKiB = Math.round(maxInboundBytes / 1024);
        const errMsg = `Server message (${frameBytes.toLocaleString()} bytes) exceeded the ${limitKiB} KiB client safety limit.`;
        this.protocolHalted = true;
        this.intentionalClose = true;
        this.stopHeartbeat();
        this.options.onProtocolError?.(errMsg);
        socket.close(1009, 'Message too large');
        if (this.socket === socket) this.socket = null;
        this.setStatus('closed');
        return;
      }

      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch {
        this.options.onProtocolError?.('Server sent invalid JSON.');
        return;
      }
      const parsed = ServerWsMessageSchema.safeParse(json);
      if (!parsed.success) {
        this.options.onProtocolError?.('Server message did not match WebSocket protocol 1.0.');
        return;
      }

      const message = parsed.data;
      if (message.matchId !== this.options.matchId) {
        this.options.onProtocolError?.('Received a message for a different match.');
        return;
      }
      if ('eventSeq' in message && typeof message.eventSeq === 'number') {
        if (message.eventSeq < this.lastEventSeq) return;
        this.lastEventSeq = Math.max(this.lastEventSeq, message.eventSeq);
      }
      const receivedAtMs = Date.now();
      if ('serverNowMs' in message && typeof message.serverNowMs === 'number') {
        const sampleStartedAt = message.type === 'pong' && message.clientSentAtMs !== undefined
          ? message.clientSentAtMs
          : receivedAtMs;
        serverClock.synchronize(message.serverNowMs, sampleStartedAt, receivedAtMs);
      }
      if (message.type === 'auth.validated') {
        this.credential = { type: 'reconnect', token: message.reconnectToken };
        this.options.onCredential?.(this.credential);
        this.reconnectAttempts = 0;
        this.lastFatalAuthServerError = null;
        this.setStatus('connected');
        this.startHeartbeat();
      } else if (message.type === 'connection.ack') {
        this.setStatus('connected');
      } else if (message.type === 'error' && !message.retryable) {
        if (FATAL_AUTH_SERVER_ERROR_CODES.has(message.code)) {
          this.lastFatalAuthServerError = { code: message.code, message: message.message };
        }
        this.options.onError?.(new Error(`${message.code}: ${message.message}`));
      }
      this.options.onMessage?.(message);
    });

    socket.addEventListener('error', () => {
      if (this.socket !== socket) return;
      this.options.onError?.(new Error('WebSocket connection encountered a network error.'));
    });

    socket.addEventListener('close', (event: CloseEvent) => {
      if (this.socket !== socket) return;
      this.stopHeartbeat();
      this.socket = null;
      if (this.intentionalClose) {
        this.setStatus('closed');
        return;
      }

      const disposition = classifyWsClose(
        event.code,
        event.reason ?? '',
        this.lastFatalAuthServerError,
        this.protocolHalted,
      );

      if (disposition.action === 'halt_fatal_auth') {
        this.intentionalClose = true;
        if (this.reconnectTimer) {
          clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
        }
        this.setStatus('closed');
        this.options.onFatalAuthError?.({
          code: disposition.code,
          reason: disposition.reason,
          serverCode: disposition.serverCode,
          message: disposition.message,
        });
        this.options.onError?.(new Error(disposition.message));
        return;
      }

      if (disposition.action === 'halt_protocol') {
        this.intentionalClose = true;
        if (this.reconnectTimer) {
          clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
        }
        this.setStatus('closed');
        this.options.onProtocolError?.(disposition.message);
        return;
      }

      this.scheduleReconnect();
    });
  }

  private scheduleReconnect(): void {
    if (this.intentionalClose || this.reconnectTimer) return;
    const max = this.options.maxReconnectAttempts ?? 12;
    if (this.reconnectAttempts >= max) {
      this.setStatus('closed');
      this.options.onError?.(new Error('Could not reconnect. Please check your connection and try again.'));
      return;
    }
    const delay = computeReconnectDelayMs(this.reconnectAttempts);
    this.reconnectAttempts += 1;
    this.setStatus('reconnecting');
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.openSocket();
    }, delay);
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      this.send({
        protocolVersion: WS_PROTOCOL_VERSION,
        messageId: createMessageId(),
        matchId: this.options.matchId,
        type: 'ping',
        clientSentAtMs: Date.now(),
      });
    }, HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  send(input: ClientWsMessage): boolean {
    const parsed = ClientWsMessageSchema.safeParse(input);
    if (!parsed.success || !this.socket || this.socket.readyState !== WS_READY_STATE_OPEN) return false;
    const encoded = JSON.stringify(parsed.data);
    if (textEncoder.encode(encoded).byteLength > MAX_WS_OUTBOUND_MESSAGE_BYTES) return false;
    this.socket.send(encoded);
    return true;
  }

  close(): void {
    this.intentionalClose = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.stopHeartbeat();
    const activeSocket = this.socket;
    this.socket = null;
    activeSocket?.close(1000, 'Client closed');
    this.setStatus('closed');
  }

  get connectionStatus(): RealtimeStatus {
    return this.status;
  }

  get currentCredential(): RealtimeCredential {
    return this.credential;
  }

  get latestEventSeq(): number {
    return this.lastEventSeq;
  }
}
