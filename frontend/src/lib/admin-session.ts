const LEGACY_ADMIN_TOKEN_KEY = 'nimbus.admin-token.v1';

export interface AdminSessionPrincipal {
  readonly adminId: string;
  readonly role: 'ADMIN';
  readonly issuedAtMs: number | null;
  readonly expiresAtMs: number;
  readonly sessionId: string | null;
}

let inMemoryAdminPrincipal: AdminSessionPrincipal | null = null;
let lastVerifiedAtMs = 0;
let inFlightVerifyPromise: Promise<AdminSessionPrincipal> | null = null;

function scrubLegacySessionStorage(): void {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.removeItem(LEGACY_ADMIN_TOKEN_KEY);
    }
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(LEGACY_ADMIN_TOKEN_KEY);
    }
  } catch {
    // Storage may be unavailable; server-side HttpOnly session cookie remains authoritative.
  }
}

scrubLegacySessionStorage();

/**
 * Clears cached in-memory administrator session metadata and scrubs any legacy
 * bearer-token entries from browser storage. Admin credentials and sessions are
 * never written to localStorage or sessionStorage.
 */
export function clearAdminSession(): void {
  inMemoryAdminPrincipal = null;
  lastVerifiedAtMs = 0;
  inFlightVerifyPromise = null;
  scrubLegacySessionStorage();
}

export function getAdminPrincipal(): AdminSessionPrincipal | null {
  if (inMemoryAdminPrincipal && inMemoryAdminPrincipal.expiresAtMs <= Date.now()) {
    inMemoryAdminPrincipal = null;
    lastVerifiedAtMs = 0;
  }
  return inMemoryAdminPrincipal;
}

export function saveAdminPrincipal(principal: AdminSessionPrincipal): void {
  inMemoryAdminPrincipal = principal;
  lastVerifiedAtMs = Date.now();
  scrubLegacySessionStorage();
}

/**
 * Deduplicates concurrent session verification calls (such as React StrictMode double mounts)
 * and reuses a just-verified login principal within a brief 1.5s window.
 */
export function verifyAdminSessionOnce(
  fetcher: () => Promise<AdminSessionPrincipal>,
): Promise<AdminSessionPrincipal> {
  const existing = getAdminPrincipal();
  if (existing && Date.now() - lastVerifiedAtMs < 1500) {
    return Promise.resolve(existing);
  }
  if (!inFlightVerifyPromise) {
    inFlightVerifyPromise = fetcher()
      .then((principal) => {
        saveAdminPrincipal(principal);
        return principal;
      })
      .finally(() => {
        inFlightVerifyPromise = null;
      });
  }
  return inFlightVerifyPromise;
}
