import type { JoinMatchResponse, ReconnectMatchResponse } from '../contracts/api';
import type {
  LeaderboardEntry,
  PublicParticipant,
  ServerReconnectSnapshot,
} from '../contracts/ws';

export interface StoredStudentSession {
  readonly matchId: string;
  readonly participantId: string;
  readonly displayName: string;
  readonly teamId: 'A' | 'B' | null;
  readonly reconnectToken: string;
  readonly reconnectTokenExpiresAtMs: number;
}

export interface RestoredStudentSession {
  readonly joined: JoinMatchResponse;
  readonly stored: StoredStudentSession;
  readonly displayName: string;
  readonly myParticipant: PublicParticipant | null;
  readonly myRank: LeaderboardEntry | null;
  readonly snapshot: ServerReconnectSnapshot;
}

export type StudentSessionLoadResult =
  | { readonly status: 'valid'; readonly session: StoredStudentSession }
  | { readonly status: 'expired' }
  | { readonly status: 'missing' };

const STORAGE_PREFIX = 'nimbus.student-session.v1:';

export function isStudentSessionExpired(
  session: Pick<StoredStudentSession, 'reconnectTokenExpiresAtMs'>,
  nowMs = Date.now(),
): boolean {
  return !Number.isFinite(session.reconnectTokenExpiresAtMs) || session.reconnectTokenExpiresAtMs <= nowMs;
}

/**
 * Maps the Worker's `POST /api/matches/:matchId/reconnect` response
 * (`principalId` + `snapshot.myParticipant`) into normalized student session state.
 * Never invents a fake participantId or teamId.
 */
export function mapReconnectResponseToStudentSession(
  response: ReconnectMatchResponse,
  fallbackDisplayName = '',
): RestoredStudentSession {
  if (!response || typeof response !== 'object') {
    throw new Error('Reconnect response payload is missing.');
  }
  if (response.role !== 'PLAYER') {
    throw new Error(`Expected PLAYER reconnect session, received role "${String(response.role)}".`);
  }
  if (!response.matchId || typeof response.matchId !== 'string') {
    throw new Error('Reconnect response is missing matchId.');
  }
  if (!response.principalId || typeof response.principalId !== 'string') {
    throw new Error('Reconnect response is missing principalId.');
  }
  if (!response.sessionId || typeof response.sessionId !== 'string') {
    throw new Error('Reconnect response is missing sessionId.');
  }
  if (!response.sessionToken || !response.reconnectToken) {
    throw new Error('Reconnect response is missing session credentials.');
  }
  if (!response.snapshot || response.snapshot.matchId !== response.matchId) {
    throw new Error('Reconnect response snapshot does not match the requested match.');
  }

  const myParticipant = response.snapshot.myParticipant ?? null;
  if (myParticipant && myParticipant.participantId !== response.principalId) {
    throw new Error('Reconnect snapshot participant identity does not match session principalId.');
  }

  const participantId = response.principalId;
  const teamId: 'A' | 'B' | null =
    myParticipant?.teamId === 'A' || myParticipant?.teamId === 'B' ? myParticipant.teamId : null;
  const displayName = myParticipant?.displayName?.trim() || fallbackDisplayName.trim();
  const myRank =
    response.snapshot.leaderboard.find((entry) => entry.participantId === participantId) ?? null;

  const joined: JoinMatchResponse = {
    matchId: response.matchId,
    participantId,
    sessionId: response.sessionId,
    teamId,
    sessionToken: response.sessionToken,
    reconnectToken: response.reconnectToken,
    reconnectTokenExpiresAtMs: response.reconnectTokenExpiresAtMs,
  };

  const stored: StoredStudentSession = {
    matchId: response.matchId,
    participantId,
    displayName,
    teamId,
    reconnectToken: response.reconnectToken,
    reconnectTokenExpiresAtMs: response.reconnectTokenExpiresAtMs,
  };

  return {
    joined,
    stored,
    displayName,
    myParticipant,
    myRank,
    snapshot: response.snapshot,
  };
}

export function saveStudentSession(session: StoredStudentSession): void {
  try {
    window.sessionStorage.setItem(`${STORAGE_PREFIX}${session.matchId}`, JSON.stringify(session));
  } catch {
    // Ignore storage unavailability in restricted browser contexts.
  }
}

export function loadStudentSessionWithStatus(
  matchId: string,
  nowMs = Date.now(),
): StudentSessionLoadResult {
  try {
    const raw = window.sessionStorage.getItem(`${STORAGE_PREFIX}${matchId}`);
    if (!raw) return { status: 'missing' };
    const parsed = JSON.parse(raw) as Partial<StoredStudentSession>;
    if (
      typeof parsed.matchId !== 'string' ||
      typeof parsed.participantId !== 'string' ||
      parsed.participantId.trim().length === 0 ||
      typeof parsed.displayName !== 'string' ||
      typeof parsed.reconnectToken !== 'string' ||
      parsed.reconnectToken.trim().length === 0 ||
      typeof parsed.reconnectTokenExpiresAtMs !== 'number'
    ) {
      clearStudentSession(matchId);
      return { status: 'missing' };
    }
    if (isStudentSessionExpired({ reconnectTokenExpiresAtMs: parsed.reconnectTokenExpiresAtMs }, nowMs)) {
      clearStudentSession(matchId);
      return { status: 'expired' };
    }
    return {
      status: 'valid',
      session: {
        matchId: parsed.matchId,
        participantId: parsed.participantId,
        displayName: parsed.displayName,
        teamId: parsed.teamId === 'A' || parsed.teamId === 'B' ? parsed.teamId : null,
        reconnectToken: parsed.reconnectToken,
        reconnectTokenExpiresAtMs: parsed.reconnectTokenExpiresAtMs,
      },
    };
  } catch {
    clearStudentSession(matchId);
    return { status: 'missing' };
  }
}

export function loadStudentSession(matchId: string, nowMs = Date.now()): StoredStudentSession | null {
  const result = loadStudentSessionWithStatus(matchId, nowMs);
  return result.status === 'valid' ? result.session : null;
}

export function clearStudentSession(matchId: string): void {
  try {
    window.sessionStorage.removeItem(`${STORAGE_PREFIX}${matchId}`);
  } catch {
    // Ignore storage errors.
  }
}
