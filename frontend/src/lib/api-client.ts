import type {
  AdminChangePasswordRequest,
  AdminChangePasswordResponse,
  AdminMatchResultsResponse,
  AdminParticipantsResponse,
  AdminSessionResponse,
  ApiErrorEnvelope,
  CreateMatchRequest,
  DeleteMatchResponse,
  JoinMatchRequest,
  JoinMatchResponse,
  LocalQuestionPack,
  MatchRosterStatusResponse,
  ParticipantMyResultsResponse,
  PublicMatchStatusResponse,
  ReconnectMatchResponse,
  RosterJoinMatchRequest,
  StudentRegistryRecord,
  StudentSearchResponse,
  WorkerHealthResponse,
} from '../contracts/api';
import {
  AdminChangePasswordRequestSchema,
  AdminLoginRequestSchema,
  CreateMatchRequestSchema,
  JoinMatchRequestSchema,
  ReconnectHttpRequestSchema,
  RosterJoinMatchRequestSchema,
} from '../contracts/api';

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
  readonly fetchImpl?: typeof fetch;
}

function readEnvApiBaseUrl(): string {
  try {
    const value = import.meta.env.VITE_API_BASE_URL;
    return typeof value === 'string' ? value : '';
  } catch {
    return '';
  }
}

export function resolveApiBaseUrl(
  explicitBaseUrl?: string,
  envBaseUrl: string = readEnvApiBaseUrl(),
): string {
  const candidate = explicitBaseUrl !== undefined ? explicitBaseUrl : envBaseUrl;
  return candidate.trim().replace(/\/+$/, '');
}

export class NimbusApiClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: ApiClientOptions = {}) {
    this.baseUrl = resolveApiBaseUrl(options.baseUrl);
    this.fetchImpl = options.fetchImpl ?? fetch.bind(globalThis);
  }

  private async request<T>(
    path: string,
    init: RequestInit = {},
    _authenticated = false,
  ): Promise<T> {
    const headers = new Headers(init.headers);
    headers.set('Accept', 'application/json');
    if (init.body !== undefined) headers.set('Content-Type', 'application/json');

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        ...init,
        headers,
        credentials: 'include',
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

  adminLogin(password: string): Promise<AdminSessionResponse> {
    const body = AdminLoginRequestSchema.parse({ password });
    return this.request('/api/admin/login', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  adminMe(): Promise<AdminSessionResponse> {
    return this.request('/api/admin/me', {}, true);
  }

  changeAdminPassword(input: AdminChangePasswordRequest): Promise<AdminChangePasswordResponse> {
    const body = AdminChangePasswordRequestSchema.parse(input);
    return this.request(
      '/api/admin/change-password',
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
      true,
    );
  }

  adminLogout(): Promise<{ readonly ok: boolean; readonly revoked: boolean }> {
    return this.request('/api/admin/logout', { method: 'POST' }, true);
  }

  publicMatchStatus(matchId: string): Promise<PublicMatchStatusResponse> {
    return this.request(`/api/matches/${encodeURIComponent(matchId)}/public-status`);
  }

  joinMatch(
    matchId: string,
    input: JoinMatchRequest | RosterJoinMatchRequest,
    rosterVerificationRequired = false,
  ): Promise<JoinMatchResponse> {
    const body = rosterVerificationRequired
      ? RosterJoinMatchRequestSchema.parse(input)
      : JoinMatchRequestSchema.parse(input);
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

  deleteMatch(matchId: string): Promise<DeleteMatchResponse> {
    return this.request(
      `/api/matches/${encodeURIComponent(matchId)}`,
      { method: 'DELETE' },
      true,
    );
  }

  matchParticipants(matchId: string): Promise<AdminParticipantsResponse> {
    return this.request(
      `/api/matches/${encodeURIComponent(matchId)}/participants`,
      {},
      true,
    );
  }

  removeWaitingRoomParticipant(matchId: string, participantId: string): Promise<{ readonly removed: boolean; readonly closedSockets: number }> {
    return this.request(`/api/matches/${encodeURIComponent(matchId)}/participants/${encodeURIComponent(participantId)}/remove`, { method: 'POST' }, true);
  }

  restoreWaitingRoomParticipant(matchId: string, participantId: string): Promise<{ readonly restored: boolean }> {
    return this.request(`/api/matches/${encodeURIComponent(matchId)}/participants/${encodeURIComponent(participantId)}/restore`, { method: 'POST' }, true);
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
    tokens: {
      readonly reconnectToken?: string;
      readonly sessionToken?: string;
      readonly studentId?: string;
    },
  ): Promise<ParticipantMyResultsResponse> {
    return this.request(`/api/matches/${encodeURIComponent(matchId)}/my-results`, {
      method: 'POST',
      body: JSON.stringify(tokens),
    });
  }

  rosterStatus(matchId: string): Promise<MatchRosterStatusResponse> {
    return this.request(`/api/matches/${encodeURIComponent(matchId)}/roster-status`, {}, true);
  }


  listStudents(
    params:
      | string
      | {
          readonly q?: string;
          readonly branch?: string;
          readonly section?: string;
          readonly status?: 'all' | 'active' | 'inactive';
        } = '',
  ): Promise<StudentSearchResponse> {
    const search = new URLSearchParams();
    if (typeof params === 'string') {
      search.set('q', params);
    } else {
      if (params.q) search.set('q', params.q);
      if (params.branch) search.set('branch', params.branch);
      if (params.section) search.set('section', params.section);
      if (params.status && params.status !== 'all') search.set('status', params.status);
    }
    return this.request(`/api/admin/students?${search.toString()}`, {}, true);
  }

  updateStudentDetails(
    studentId: string,
    input: { readonly fullName: string; readonly rollNumber?: string; readonly branch?: string; readonly section?: string },
  ): Promise<{ readonly student: StudentRegistryRecord }> {
    return this.request(`/api/admin/students/${encodeURIComponent(studentId)}`, {
      method: 'PUT', body: JSON.stringify(input),
    }, true);
  }

  setStudentStatus(
    studentId: string,
    isActive: boolean,
  ): Promise<{ readonly student: StudentRegistryRecord }> {
    return this.request(
      `/api/admin/students/${encodeURIComponent(studentId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ isActive }),
      },
      true,
    );
  }

  importStudents(entries: readonly {
    readonly studentId: string; readonly fullName: string; readonly rollNumber?: string;
    readonly branch?: string; readonly section?: string;
  }[]): Promise<{ readonly result: {
    readonly totalRows: number; readonly insertedRows: number;
    readonly updatedRows: number; readonly skippedRows: number;
  } }> {
    return this.request('/api/admin/students', {
      method: 'POST',
      body: JSON.stringify({ entries }),
    }, true);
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
