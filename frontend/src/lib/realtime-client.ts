import {
  ClientWsMessageSchema,
  MAX_WS_MESSAGE_BYTES,
  ServerWsMessageSchema,
  WS_PROTOCOL_VERSION,
  type ClientWsMessage,
  type ServerWsMessage,
} from '../contracts/ws';
import { serverClock } from './server-clock';

export type RealtimeStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'closed';
export type RealtimeCredential =
  | { readonly type: 'session'; readonly token: string }
  | { readonly type: 'reconnect'; readonly token: string };

export interface RealtimeClientOptions {
  readonly matchId: string;
  readonly credential: RealtimeCredential;
  readonly baseUrl?: string;
  readonly onStatus?: (status: RealtimeStatus) => void;
  readonly onMessage?: (message: ServerWsMessage) => void;
  readonly onCredential?: (credential: RealtimeCredential) => void;
  readonly onError?: (error: Error) => void;
  readonly onProtocolError?: (message: string) => void;
  readonly maxReconnectAttempts?: number;
}

const MAX_RECONNECT_DELAY_MS = 15_000;
const HEARTBEAT_INTERVAL_MS = 25_000;

function createMessageId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `msg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function socketUrl(baseUrl: string | undefined, matchId: string): string {
  const source = baseUrl || window.location.origin;
  const url = new URL(`/api/matches/${encodeURIComponent(matchId)}/ws`, source);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString();
}

export class NimbusRealtimeClient {
  private socket: WebSocket | null = null;
  private status: RealtimeStatus = 'idle';
  private credential: RealtimeCredential;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectAttempts = 0;
  private intentionalClose = false;
  private lastEventSeq = -1;

  constructor(private readonly options: RealtimeClientOptions) {
    this.credential = options.credential;
  }

  connect(): void {
    if (this.status === 'connecting' || this.status === 'connected' || this.status === 'reconnecting') return;
    this.intentionalClose = false;
    this.openSocket();
  }

  private setStatus(status: RealtimeStatus): void {
    this.status = status;
    this.options.onStatus?.(status);
  }

  private openSocket(): void {
    if (this.intentionalClose) return;
    this.setStatus(this.reconnectAttempts === 0 ? 'connecting' : 'reconnecting');

    let socket: WebSocket;
    try {
      socket = new WebSocket(socketUrl(this.options.baseUrl, this.options.matchId));
    } catch (error) {
      this.options.onError?.(error instanceof Error ? error : new Error('WebSocket connection failed.'));
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;

    socket.addEventListener('open', () => {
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
      const raw = typeof event.data === 'string'
        ? event.data
        : event.data instanceof ArrayBuffer
          ? new TextDecoder().decode(event.data)
          : '';
      if (!raw) return;
      if (new TextEncoder().encode(raw).byteLength > MAX_WS_MESSAGE_BYTES) {
        this.options.onProtocolError?.('Server message exceeded the 16 KB protocol limit.');
        socket.close(1009, 'Message too large');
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
        this.setStatus('connected');
        this.startHeartbeat();
      } else if (message.type === 'connection.ack') {
        this.setStatus('connected');
      } else if (message.type === 'error' && !message.retryable) {
        this.options.onError?.(new Error(`${message.code}: ${message.message}`));
      }
      this.options.onMessage?.(message);
    });

    socket.addEventListener('error', () => {
      this.options.onError?.(new Error('WebSocket connection encountered a network error.'));
    });

    socket.addEventListener('close', () => {
      this.stopHeartbeat();
      if (this.socket === socket) this.socket = null;
      if (!this.intentionalClose) this.scheduleReconnect();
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
    const base = Math.min(MAX_RECONNECT_DELAY_MS, 500 * 2 ** this.reconnectAttempts);
    const delay = Math.round(base * (0.8 + Math.random() * 0.4));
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
    if (!parsed.success || !this.socket || this.socket.readyState !== WebSocket.OPEN) return false;
    const encoded = JSON.stringify(parsed.data);
    if (new TextEncoder().encode(encoded).byteLength > MAX_WS_MESSAGE_BYTES) return false;
    this.socket.send(encoded);
    return true;
  }

  close(): void {
    this.intentionalClose = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.stopHeartbeat();
    this.socket?.close(1000, 'Client closed');
    this.socket = null;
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
