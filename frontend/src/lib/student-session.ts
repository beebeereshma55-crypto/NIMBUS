export interface StoredStudentSession {
  readonly matchId: string;
  readonly participantId: string;
  readonly displayName: string;
  readonly teamId: 'A' | 'B' | null;
  readonly reconnectToken: string;
  readonly reconnectTokenExpiresAtMs: number;
}

const STORAGE_PREFIX = 'nimbus.student-session.v1:';

export function saveStudentSession(session: StoredStudentSession): void {
  try {
    window.sessionStorage.setItem(`${STORAGE_PREFIX}${session.matchId}`, JSON.stringify(session));
  } catch {
    // Ignore storage unavailability in restricted browser contexts.
  }
}

export function loadStudentSession(matchId: string): StoredStudentSession | null {
  try {
    const raw = window.sessionStorage.getItem(`${STORAGE_PREFIX}${matchId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredStudentSession>;
    if (
      typeof parsed.matchId !== 'string' ||
      typeof parsed.participantId !== 'string' ||
      typeof parsed.displayName !== 'string' ||
      typeof parsed.reconnectToken !== 'string' ||
      typeof parsed.reconnectTokenExpiresAtMs !== 'number'
    ) {
      return null;
    }
    if (parsed.reconnectTokenExpiresAtMs <= Date.now()) {
      clearStudentSession(matchId);
      return null;
    }
    return {
      matchId: parsed.matchId,
      participantId: parsed.participantId,
      displayName: parsed.displayName,
      teamId: parsed.teamId === 'A' || parsed.teamId === 'B' ? parsed.teamId : null,
      reconnectToken: parsed.reconnectToken,
      reconnectTokenExpiresAtMs: parsed.reconnectTokenExpiresAtMs,
    };
  } catch {
    return null;
  }
}

export function clearStudentSession(matchId: string): void {
  try {
    window.sessionStorage.removeItem(`${STORAGE_PREFIX}${matchId}`);
  } catch {
    // Ignore storage errors.
  }
}
