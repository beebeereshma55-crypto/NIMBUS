import { z } from 'zod';
import {
  base64UrlDecode,
  base64UrlEncode,
  constantTimeEqual,
  generateSafeId,
  sha256Hex,
} from './tokens';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export const ADMIN_SESSION_COOKIE_NAME = 'nimbus_admin_session';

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
}

export class AdminAuthError extends Error {
  public readonly code: 'UNAUTHORIZED' | 'FORBIDDEN' | 'AUTH_MISCONFIGURED';
  public readonly statusCode: number;

  constructor(
    code: 'UNAUTHORIZED' | 'FORBIDDEN' | 'AUTH_MISCONFIGURED',
    message: string,
    statusCode: number,
  ) {
    super(message);
    this.name = 'AdminAuthError';
    this.code = code;
    this.statusCode = statusCode;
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
 * Signs a compact `<payloadB64Url>.<sigB64Url>` admin token using HMAC-SHA256.
 * Used by admin login bootstrap and automated tests.
 */
export async function signAdminToken(params: {
  readonly adminId: string;
  readonly secret: string;
  readonly expiresAtMs: number;
  readonly issuedAtMs?: number;
  readonly jti?: string;
}): Promise<string> {
  if (!params.secret || params.secret.trim().length < 16) {
    throw new AdminAuthError(
      'AUTH_MISCONFIGURED',
      'ADMIN_AUTH_SECRET must be at least 16 characters',
      500,
    );
  }
  const jti = params.jti ?? generateSafeId('jti', 8);
  const payload = {
    sub: params.adminId,
    role: 'ADMIN' as const,
    exp: params.expiresAtMs,
    jti,
    ...(params.issuedAtMs !== undefined ? { iat: params.issuedAtMs } : {}),
  };
  const payloadB64 = base64UrlEncode(textEncoder.encode(JSON.stringify(payload)));
  const key = await importHmacKey(params.secret);
  const sig = await crypto.subtle.sign('HMAC', key, textEncoder.encode(payloadB64));
  const sigB64 = base64UrlEncode(new Uint8Array(sig));
  return `${payloadB64}.${sigB64}`;
}

/**
 * Verifies a signed admin token (`<payloadB64>.<sigB64>`) against `ADMIN_AUTH_SECRET`.
 * Rejects missing secrets, invalid signatures, expired tokens, and non-ADMIN roles.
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
 * Extracts bearer token from `Authorization: Bearer <token>` header.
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
 * Extracts an HttpOnly admin session cookie token when present.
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
 * Resolves the admin credential from Authorization header first, falling back to HttpOnly cookie.
 */
export function extractAdminCredential(request: Request): string | null {
  return extractBearerToken(request) ?? extractAdminCookieToken(request);
}
