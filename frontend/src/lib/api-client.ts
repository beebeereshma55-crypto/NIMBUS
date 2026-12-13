import type {
  AdminMatchResultsResponse,
  ApiErrorEnvelope,
  CreateMatchRequest,
  JoinMatchRequest,
  JoinMatchResponse,
  LocalQuestionPack,
  ParticipantMyResultsResponse,
  PublicMatchStatusResponse,
  ReconnectMatchResponse,
  WorkerHealthResponse,
} from '../contracts/api';
import { CreateMatchRequestSchema, JoinMatchRequestSchema, ReconnectHttpRequestSchema } from '../contracts/api';

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code = 'HTTP_ERROR') {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
  }
}

export interface ApiClientOptions {
  readonly baseUrl?: string;
  readonly getAccessToken?: () => string | null | undefined;
  readonly fetchImpl?: typeof fetch;
}

export class NimbusApiClient {
  private readonly baseUrl: string;
  private readonly getAccessToken?: ApiClientOptions['getAccessToken'];
  private readonly fetchImpl: typeof fetch;

  constructor(options: ApiClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? '').replace(/\/$/, '');
    this.getAccessToken = options.getAccessToken;
    this.fetchImpl = options.fetchImpl ?? fetch.bind(globalThis);
  }

  private async request<T>(
    path: string,
    init: RequestInit = {},
    authenticated = false,
  ): Promise<T> {
    const headers = new Headers(init.headers);
    headers.set('Accept', 'application/json');
    if (init.body !== undefined) headers.set('Content-Type', 'application/json');

    if (authenticated) {
      const token = this.getAccessToken?.();
      if (!token) throw new ApiClientError('Admin authorization is required.', 401, 'ADMIN_TOKEN_REQUIRED');
      headers.set('Authorization', `Bearer ${token}`);
    }

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        ...init,
        headers,
        credentials: 'same-origin',
        cache: 'no-store',
      });
    } catch {
      throw new ApiClientError('Cannot reach the NIMBUS server. Check your connection.', 0, 'NETWORK_ERROR');
    }

    const raw = await response.text();
    let payload: unknown = null;
    if (raw) {
      try {
        payload = JSON.parse(raw);
      } catch {
        throw new ApiClientError('The server returned an invalid response.', response.status, 'INVALID_RESPONSE');
      }
    }

    if (!response.ok) {
      const envelope = payload as Partial<ApiErrorEnvelope> | null;
      const fallbackMessage =
        response.status >= 500
          ? `Could not reach the NIMBUS competition server (${response.status}). Check that the Worker backend is running.`
          : `Request failed (${response.status}).`;
      throw new ApiClientError(
        envelope?.error?.message ?? fallbackMessage,
        response.status,
        envelope?.error?.code ?? (response.status >= 500 ? 'SERVER_UNAVAILABLE' : 'HTTP_ERROR'),
      );
    }

    return payload as T;
  }

  health(): Promise<WorkerHealthResponse> {
    return this.request('/health');
  }

  publicMatchStatus(matchId: string): Promise<PublicMatchStatusResponse> {
    return this.request(`/api/matches/${encodeURIComponent(matchId)}/public-status`);
  }

  joinMatch(matchId: string, input: JoinMatchRequest): Promise<JoinMatchResponse> {
    const body = JoinMatchRequestSchema.parse(input);
    return this.request(`/api/matches/${encodeURIComponent(matchId)}/join`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  reconnectMatch(matchId: string, reconnectToken: string): Promise<ReconnectMatchResponse> {
    const body = ReconnectHttpRequestSchema.parse({ reconnectToken });
    return this.request(`/api/matches/${encodeURIComponent(matchId)}/reconnect`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  createMatch(input: CreateMatchRequest): Promise<unknown> {
    const body = CreateMatchRequestSchema.parse(input);
    return this.request('/api/matches', { method: 'POST', body: JSON.stringify(body) }, true);
  }

  activeMatch<T = unknown>(): Promise<{ activeMatch: T | null }> {
    return this.request('/api/matches/active', {}, true);
  }

  listMatches<T = unknown>(): Promise<{ matches: T[] }> {
    return this.request('/api/matches', {}, true);
  }

  matchDetails<T = unknown>(matchId: string): Promise<T> {
    return this.request(`/api/matches/${encodeURIComponent(matchId)}`, {}, true);
  }

  createHostSession<T = unknown>(matchId: string): Promise<T> {
    return this.request(
      `/api/matches/${encodeURIComponent(matchId)}/host-session`,
      { method: 'POST' },
      true,
    );
  }

  sendHostCommand<T = unknown>(matchId: string, command: Record<string, unknown>): Promise<T> {
    return this.request(
      `/api/matches/${encodeURIComponent(matchId)}/commands`,
      { method: 'POST', body: JSON.stringify(command) },
      true,
    );
  }

  archiveStatus<T = { outbox: import('../contracts/api').ArchiveOutboxRecord | null }>(
    matchId: string,
  ): Promise<T> {
    return this.request(`/api/matches/${encodeURIComponent(matchId)}/archive-status`, {}, true);
  }

  revokeSession<T = import('../contracts/api').RevokeSessionResponse>(
    matchId: string,
    input: import('../contracts/api').RevokeSessionRequest,
  ): Promise<T> {
    return this.request(
      `/api/matches/${encodeURIComponent(matchId)}/sessions/revoke`,
      { method: 'POST', body: JSON.stringify(input) },
      true,
    );
  }

  matchResults(matchId: string): Promise<AdminMatchResultsResponse> {
    return this.request(`/api/matches/${encodeURIComponent(matchId)}/results`, {}, true);
  }

  retryArchive(
    matchId: string,
  ): Promise<{
    readonly flushResult: Record<string, unknown>;
    readonly outbox: import('../contracts/api').ArchiveOutboxRecord | null;
  }> {
    return this.request(
      `/api/matches/${encodeURIComponent(matchId)}/archive-retry`,
      { method: 'POST' },
      true,
    );
  }

  myMatchResults(
    matchId: string,
    tokens: { readonly reconnectToken?: string; readonly sessionToken?: string },
  ): Promise<ParticipantMyResultsResponse> {
    return this.request(`/api/matches/${encodeURIComponent(matchId)}/my-results`, {
      method: 'POST',
      body: JSON.stringify(tokens),
    });
  }

  listQuestionPacks(): Promise<{ readonly packs: LocalQuestionPack[] }> {
    return this.request('/api/question-packs', {}, true);
  }

  upsertQuestionPack(pack: LocalQuestionPack): Promise<{ readonly pack: LocalQuestionPack }> {
    return this.request(
      `/api/question-packs/${encodeURIComponent(pack.packId)}`,
      { method: 'PUT', body: JSON.stringify(pack) },
      true,
    );
  }

  deleteQuestionPack(packId: string): Promise<{ readonly deleted: boolean; readonly packId: string }> {
    return this.request(
      `/api/question-packs/${encodeURIComponent(packId)}`,
      { method: 'DELETE' },
      true,
    );
  }
}

export const nimbusApi = new NimbusApiClient();
