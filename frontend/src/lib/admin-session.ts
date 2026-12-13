const LEGACY_ADMIN_TOKEN_KEY = 'nimbus.admin-token.v1';

let inMemoryAdminToken: string | null = null;

function scrubLegacySessionStorage(): void {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.removeItem(LEGACY_ADMIN_TOKEN_KEY);
    }
  } catch {
    // Storage may be unavailable; in-memory token and server-side validation remain authoritative.
  }
}

scrubLegacySessionStorage();

/**
 * Holds the HMAC admin bearer token strictly in JavaScript page memory (never localStorage or
 * sessionStorage), matching `docs/ADMIN_ACCESS.md`: SPA route navigation preserves the active
 * session while refreshing or closing the tab clears it automatically.
 */
export function getAdminToken(): string | null {
  return inMemoryAdminToken;
}

export function saveAdminToken(token: string): void {
  const trimmed = token.trim();
  inMemoryAdminToken = trimmed.length > 0 ? trimmed : null;
  scrubLegacySessionStorage();
}

export function clearAdminToken(): void {
  inMemoryAdminToken = null;
  scrubLegacySessionStorage();
}
