#!/usr/bin/env node
import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

function loadLocalSecret() {
  if (process.env.ADMIN_AUTH_SECRET) return process.env.ADMIN_AUTH_SECRET;
  const path = resolve(process.cwd(), '.dev.vars');
  if (!existsSync(path)) return '';
  const line = readFileSync(path, 'utf8').split(/\r?\n/).find((entry) => /^\s*ADMIN_AUTH_SECRET\s*=/.test(entry));
  return line ? line.slice(line.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '') : '';
}

const adminId = process.argv[2] || 'nimbus_operator';
const ttlHours = Number(process.argv[3] || '12');
const secret = loadLocalSecret();
if (!/^[a-zA-Z0-9_-]{3,64}$/.test(adminId)) {
  console.error('Admin ID must be 3–64 letters, numbers, underscores or hyphens.');
  process.exit(1);
}
if (!Number.isFinite(ttlHours) || ttlHours < 1 || ttlHours > 720) {
  console.error('Token lifetime must be between 1 and 720 hours.');
  process.exit(1);
}
if (!secret || secret.trim().length < 16) {
  console.error('ADMIN_AUTH_SECRET is missing. Set it in worker/.dev.vars or the ADMIN_AUTH_SECRET environment variable.');
  process.exit(1);
}
const now = Date.now();
const jti = `jti_${randomBytes(8).toString('hex')}`;
const payload = { sub: adminId, role: 'ADMIN', iat: now, exp: now + ttlHours * 60 * 60 * 1000, jti };
const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
const signature = createHmac('sha256', secret.trim()).update(payloadB64).digest('base64url');
const token = payloadB64 + '.' + signature;
console.log('NIMBUS admin token generated.');
console.log('Admin ID: ' + adminId);
console.log('Expires: ' + new Date(payload.exp).toISOString());
console.log('\nCopy this token into the NIMBUS Admin Login page. It will not be saved by this script.\n');
console.log(token);
