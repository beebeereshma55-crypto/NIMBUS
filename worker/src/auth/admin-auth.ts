import { z } from 'zod';
import { base64UrlDecode, base64UrlEncode, constantTimeEqual } from './tokens';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const AdminClaimsSchema = z.object({
  sub: z.string().regex(/^[a-zA-Z0-9_-]{3,64}$/),
  role: z.literal('ADMIN'),
  exp: z.number().int().positive(),
  iat: z.number().int().nonnegative().optional(),
});

export interface VerifiedAdminPrincipal {
  readonly adminId: string;
  readonly expiresAtMs: number;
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
}): Promise<string> {
  if (!params.secret || params.secret.trim().length < 16) {
    throw new AdminAuthError(
      'AUTH_MISCONFIGURED',
      'ADMIN_AUTH_SECRET must be at least 16 characters',
      500,
    );
  }
  const payload = {
    sub: params.adminId,
    role: 'ADMIN' as const,
    exp: params.expiresAtMs,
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

  return {
    adminId: parsed.data.sub,
    expiresAtMs: parsed.data.exp,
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
