const LEGACY_ADMIN_TOKEN_KEY = 'nimbus.admin-token.v1';

export interface AdminSessionPrincipal {
  readonly adminId: string;
  readonly role: 'ADMIN';
  readonly issuedAtMs: number | null;
  readonly expiresAtMs: number;
  readonly jti: string | null;
}

let inMemoryAdminToken: string | null = null;
let inMemoryAdminPrincipal: AdminSessionPrincipal | null = null;
let lastVerifiedAtMs = 0;
let inFlightVerifyPromise: Promise<AdminSessionPrincipal> | null = null;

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
 * sessionStorage). Combined with the Worker's HttpOnly session cookie, protected admin routes
 * can verify identity across reloads without ever exposing tokens to web storage.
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
