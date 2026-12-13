import { z } from 'zod';
import {
  base64UrlDecode,
  base64UrlEncode,
  constantTimeEqual,
  generateSafeId,
  generateSecureToken,
  sha256Hex,
} from './tokens';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export const ADMIN_SESSION_COOKIE_NAME = 'nimbus_admin_session';
export const DEFAULT_SINGLE_ADMIN_ID = 'nimbus_admin';
export const ADMIN_SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours
export const ADMIN_PBKDF2_ITERATIONS = 100_000;
const PBKDF2_KEY_BITS = 256;
const PBKDF2_SALT_BYTES = 16;
const PBKDF2_PREFIX = 'pbkdf2_sha256';

const COMMON_WEAK_PASSWORDS = new Set([
  'password1234',
  'password12345',
  'password123456',
  '123456789012',
  '1234567890123',
  'qwertyuiop12',
  'admin1234567',
  'admin12345678',
  'nimbus123456',
  'nimbusadmin1',
  'letmein12345',
  'welcome12345',
]);

const AdminClaimsSchema = z.object({
  sub: z.string().regex(/^[a-zA-Z0-9_-]{3,64}$/),
  role: z.literal('ADMIN'),
  exp: z.number().int().positive(),
  iat: z.number().int().nonnegative().optional(),
  jti: z.string().regex(/^[a-zA-Z0-9_-]{8,64}$/).optional(),
});

export interface VerifiedAdminPrincipal {
  readonly adminId: string;
  readonly role: 'ADMIN';
  readonly issuedAtMs: number | null;
  readonly expiresAtMs: number;
  readonly tokenKey: string;
  readonly jti: string | null;
  readonly sessionId?: string | null;
}

export class AdminAuthError extends Error {
  public readonly code:
    | 'UNAUTHORIZED'
    | 'FORBIDDEN'
    | 'AUTH_MISCONFIGURED'
    | 'AUTH_NOT_INITIALIZED'
    | 'RATE_LIMITED'
    | 'VALIDATION_ERROR';
  public readonly statusCode: number;
  public readonly retryAfterSec?: number;

  constructor(
    code:
      | 'UNAUTHORIZED'
      | 'FORBIDDEN'
      | 'AUTH_MISCONFIGURED'
      | 'AUTH_NOT_INITIALIZED'
      | 'RATE_LIMITED'
      | 'VALIDATION_ERROR',
    message: string,
    statusCode: number,
    retryAfterSec?: number,
  ) {
    super(message);
    this.name = 'AdminAuthError';
    this.code = code;
    this.statusCode = statusCode;
    this.retryAfterSec = retryAfterSec;
  }
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
}

/**
 * Validates administrator password strength before hashing/storing.
 * Enforces >= 12 chars, <= 128 chars, non-blank, non-trivial, and at least 2 character classes.
 */
export function validateAdminPasswordPolicy(
  password: string,
): { readonly ok: true } | { readonly ok: false; readonly message: string } {
  if (typeof password !== 'string' || password.length < 12) {
    return { ok: false, message: 'Password must be at least 12 characters long.' };
  }
  if (password.length > 128) {
    return { ok: false, message: 'Password must be at most 128 characters long.' };
  }
  if (password.trim().length < 12) {
    return {
      ok: false,
      message: 'Password must contain at least 12 non-leading/trailing-whitespace characters.',
    };
  }
  const uniqueChars = new Set(password);
  if (uniqueChars.size < 4) {
    return { ok: false, message: 'Password is too repetitive. Use a stronger passphrase.' };
  }
  if (COMMON_WEAK_PASSWORDS.has(password.trim().toLowerCase())) {
    return { ok: false, message: 'Password is too common. Choose a stronger passphrase.' };
  }
  let classes = 0;
  if (/[a-z]/.test(password)) classes += 1;
  if (/[A-Z]/.test(password)) classes += 1;
  if (/\d/.test(password)) classes += 1;
  if (/[^a-zA-Z0-9]/.test(password)) classes += 1;
  if (classes < 2) {
    return {
      ok: false,
      message:
        'Password must include at least two character types (uppercase, lowercase, numbers, or symbols).',
    };
  }
  return { ok: true };
}

async function derivePbkdf2Bits(
  password: string,
  salt: Uint8Array,
  iterations: number,
): Promise<Uint8Array> {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const derived = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: salt as BufferSource,
      iterations,
    },
    keyMaterial,
    PBKDF2_KEY_BITS,
  );
  return new Uint8Array(derived);
}

/**
 * Hashes an administrator password using PBKDF2-HMAC-SHA256 with a fresh 16-byte CSPRNG salt.
 * Output format: `pbkdf2_sha256$<iterations>$<saltB64Url>$<hashB64Url>`.
 */
export async function hashAdminPassword(
  password: string,
  iterations = ADMIN_PBKDF2_ITERATIONS,
): Promise<string> {
  const salt = new Uint8Array(PBKDF2_SALT_BYTES);
  crypto.getRandomValues(salt);
  const derived = await derivePbkdf2Bits(password, salt, iterations);
  return `${PBKDF2_PREFIX}$${iterations}$${base64UrlEncode(salt)}$${base64UrlEncode(derived)}`;
}

/**
 * Verifies a plaintext password against a stored PBKDF2-SHA256 salted hash in constant time.
 */
export async function verifyAdminPasswordHash(
  password: string,
  encodedHash: string,
): Promise<boolean> {
  const parts = encodedHash.split('$');
  if (parts.length !== 4 || parts[0] !== PBKDF2_PREFIX) {
    return false;
  }
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 10_000 || iterations > ADMIN_PBKDF2_ITERATIONS) {
    return false;
  }
  const salt = base64UrlDecode(parts[2]);
  const expectedHashB64 = parts[3];
  if (!salt || salt.length < 8 || !expectedHashB64) {
    return false;
  }
  const derived = await derivePbkdf2Bits(password, salt, iterations);
  const actualHashB64 = base64UrlEncode(derived);
  return constantTimeEqual(actualHashB64, expectedHashB64);
}

/**
 * Constant-work dummy PBKDF2 derivation used when rejecting uninitialized or malformed logins
 * to prevent timing side channels from distinguishing account initialization state.
 */
export async function runDummyPasswordWork(password: string): Promise<void> {
  const dummySalt = textEncoder.encode('nimbus-dummy-salt-01');
  await derivePbkdf2Bits(password || 'dummy', dummySalt, ADMIN_PBKDF2_ITERATIONS);
}

/**
 * Constant-time equality comparison for bootstrap password verification.
 */
export async function verifyBootstrapPasswordConstantTime(
  candidate: string,
  bootstrapSecret: string,
): Promise<boolean> {
  const [candHash, expectedHash] = await Promise.all([
    sha256Hex(candidate),
    sha256Hex(bootstrapSecret),
  ]);
  return constantTimeEqual(candHash, expectedHash);
}

/**
 * Creates a server-signed opaque session cookie value:
 * `<sessionId>.<randomSecret>.<hmacSigB64Url>`.
 * Only `sha256Hex(cookieValue)` is stored in Durable Object SQLite.
 */
export async function createSignedAdminSessionCookie(params: {
  readonly secret: string | undefined;
}): Promise<{
  readonly sessionId: string;
  readonly cookieValue: string;
  readonly tokenHash: string;
}> {
  const secret = params.secret?.trim();
  if (!secret || secret.length < 16) {
    throw new AdminAuthError(
      'AUTH_MISCONFIGURED',
      'ADMIN_AUTH_SECRET binding is missing or shorter than 16 characters',
      500,
    );
  }
  const sessionId = generateSafeId('asess', 12);
  const nonce = generateSecureToken(24);
  const unsigned = `${sessionId}.${nonce}`;
  const key = await importHmacKey(secret);
  const sigBytes = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, textEncoder.encode(unsigned)),
  );
  const cookieValue = `${unsigned}.${base64UrlEncode(sigBytes)}`;
  const tokenHash = await sha256Hex(cookieValue);
  return { sessionId, cookieValue, tokenHash };
}

/**
 * Verifies the HMAC-SHA256 integrity of a session cookie value before Durable Object lookup.
 */
export async function verifySignedAdminSessionCookie(params: {
  readonly cookieValue: string | null | undefined;
  readonly secret: string | undefined;
}): Promise<{ readonly sessionId: string; readonly tokenHash: string }> {
  const secret = params.secret?.trim();
  if (!secret || secret.length < 16) {
    throw new AdminAuthError(
      'AUTH_MISCONFIGURED',
      'ADMIN_AUTH_SECRET binding is missing or shorter than 16 characters',
      500,
    );
  }
  const raw = params.cookieValue?.trim();
  if (!raw) {
    throw new AdminAuthError('UNAUTHORIZED', 'Authentication required', 401);
  }
  const parts = raw.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw new AdminAuthError('UNAUTHORIZED', 'Invalid administrator session', 401);
  }
  const [sessionId, nonce, providedSig] = parts;
  if (!/^asess_[a-f0-9]{24}$/.test(sessionId) || !/^[A-Za-z0-9_-]{16,128}$/.test(nonce)) {
    throw new AdminAuthError('UNAUTHORIZED', 'Invalid administrator session', 401);
  }
  const unsigned = `${sessionId}.${nonce}`;
  const key = await importHmacKey(secret);
  const expectedSigBytes = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, textEncoder.encode(unsigned)),
  );
  const expectedSig = base64UrlEncode(expectedSigBytes);
  if (!constantTimeEqual(providedSig, expectedSig)) {
    throw new AdminAuthError('UNAUTHORIZED', 'Invalid administrator session', 401);
  }
  const tokenHash = await sha256Hex(raw);
  return { sessionId, tokenHash };
}

/**
 * Signs a compact `<payloadB64Url>.<sigB64Url>` HMAC-SHA256 token (internal cryptographic utility).
 */
export async function signAdminToken(params: {
  readonly adminId: string;
  readonly secret: string;
  readonly expiresAtMs: number;
  readonly issuedAtMs?: number;
  readonly jti?: string;
}): Promise<string> {
  const secret = params.secret?.trim();
  if (!secret || secret.length < 16) {
    throw new AdminAuthError(
      'AUTH_MISCONFIGURED',
      'ADMIN_AUTH_SECRET must be at least 16 characters',
      500,
    );
  }
  const jti = params.jti ?? generateSafeId('jti', 16);
  const payload = {
    sub: params.adminId,
    role: 'ADMIN' as const,
    exp: params.expiresAtMs,
    jti,
    ...(params.issuedAtMs !== undefined ? { iat: params.issuedAtMs } : {}),
  };
  const payloadB64 = base64UrlEncode(textEncoder.encode(JSON.stringify(payload)));
  const key = await importHmacKey(secret);
  const sig = await crypto.subtle.sign('HMAC', key, textEncoder.encode(payloadB64));
  const sigB64 = base64UrlEncode(new Uint8Array(sig));
  return `${payloadB64}.${sigB64}`;
}

/**
 * Verifies a signed HMAC-SHA256 admin token (internal cryptographic utility).
 */
export async function verifyAdminToken(params: {
  readonly token: string | null | undefined;
  readonly secret: string | undefined;
  readonly nowMs?: number;
}): Promise<VerifiedAdminPrincipal> {
  const secret = params.secret?.trim();
  if (!secret || secret.length < 16) {
    throw new AdminAuthError(
      'AUTH_MISCONFIGURED',
      'ADMIN_AUTH_SECRET binding is missing or shorter than 16 characters',
      500,
    );
  }

  const rawToken = params.token?.trim();
  if (!rawToken) {
    throw new AdminAuthError('UNAUTHORIZED', 'Missing admin authorization token', 401);
  }

  const parts = rawToken.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new AdminAuthError('UNAUTHORIZED', 'Malformed admin token', 401);
  }

  const [payloadB64, sigB64] = parts;
  const key = await importHmacKey(secret);
  const expectedSigBytes = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, textEncoder.encode(payloadB64)),
  );
  const expectedSigB64 = base64UrlEncode(expectedSigBytes);

  if (!constantTimeEqual(sigB64, expectedSigB64)) {
    throw new AdminAuthError('UNAUTHORIZED', 'Invalid admin token signature', 401);
  }

  const decodedBytes = base64UrlDecode(payloadB64);
  if (!decodedBytes) {
    throw new AdminAuthError('UNAUTHORIZED', 'Malformed admin token payload', 401);
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(textDecoder.decode(decodedBytes));
  } catch {
    throw new AdminAuthError('UNAUTHORIZED', 'Invalid admin token JSON', 401);
  }

  const parsed = AdminClaimsSchema.safeParse(parsedJson);
  if (!parsed.success) {
    throw new AdminAuthError('FORBIDDEN', 'Token lacks valid ADMIN claims', 403);
  }

  const now = params.nowMs ?? Date.now();
  if (parsed.data.exp <= now) {
    throw new AdminAuthError('UNAUTHORIZED', 'Admin token expired', 401);
  }

  const jti = parsed.data.jti ?? null;
  const tokenKey = jti ?? (await sha256Hex(rawToken));

  return {
    adminId: parsed.data.sub,
    role: 'ADMIN',
    issuedAtMs: parsed.data.iat ?? null,
    expiresAtMs: parsed.data.exp,
    tokenKey,
    jti,
  };
}

/**
 * Extracts bearer token from `Authorization: Bearer <token>` header (used by participant endpoints).
 */
export function extractBearerToken(request: Request): string | null {
  const authHeader = request.headers.get('Authorization');
  if (!authHeader) {
    return null;
  }
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  return match ? match[1].trim() : null;
}

/**
 * Extracts the HttpOnly administrator session cookie when present.
 */
export function extractAdminCookieToken(request: Request): string | null {
  const cookieHeader = request.headers.get('Cookie');
  if (!cookieHeader) {
    return null;
  }
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const name = pair.slice(0, idx).trim();
    if (name !== ADMIN_SESSION_COOKIE_NAME) continue;
    const rawValue = pair.slice(idx + 1).trim();
    if (!rawValue) return null;
    try {
      return decodeURIComponent(rawValue);
    } catch {
      return rawValue;
    }
  }
  return null;
}

/**
 * Resolves the administrator session cookie credential from a request.
 */
export function extractAdminCredential(request: Request): string | null {
  return extractAdminCookieToken(request);
}
