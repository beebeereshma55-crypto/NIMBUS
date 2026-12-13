import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearAdminSession,
  getAdminPrincipal,
  saveAdminPrincipal,
  verifyAdminSessionOnce,
} from './admin-session';

class MemoryStorage implements Storage {
  private readonly store = new Map<string, string>();
  public get length(): number {
    return this.store.size;
  }
  public clear(): void {
    this.store.clear();
  }
  public getItem(key: string): string | null {
    return this.store.has(key) ? this.store.get(key)! : null;
  }
  public key(index: number): string | null {
    return Array.from(this.store.keys())[index] ?? null;
  }
  public removeItem(key: string): void {
    this.store.delete(key);
  }
  public setItem(key: string, value: string): void {
    this.store.set(key, value);
  }
}

function installFakeWindow() {
  const sessionStorage = new MemoryStorage();
  const localStorage = new MemoryStorage();
  Object.defineProperty(globalThis, 'window', {
    value: { sessionStorage, localStorage },
    configurable: true,
    writable: true,
  });
  return { sessionStorage, localStorage };
}

test('admin-session keeps principal strictly in memory and never writes to sessionStorage or localStorage', () => {
  const { sessionStorage, localStorage } = installFakeWindow();
  clearAdminSession();
  assert.equal(getAdminPrincipal(), null);

  saveAdminPrincipal({
    adminId: 'nimbus_admin',
    role: 'ADMIN',
    issuedAtMs: Date.now(),
    expiresAtMs: Date.now() + 8 * 3_600_000,
    sessionId: 'sess_example',
  });

  assert.equal(getAdminPrincipal()?.adminId, 'nimbus_admin');
  assert.equal(sessionStorage.length, 0);
  assert.equal(localStorage.length, 0);

  clearAdminSession();
  assert.equal(getAdminPrincipal(), null);
});

test('admin-session scrubs any legacy sessionStorage or localStorage admin token on save and clear', () => {
  const { sessionStorage, localStorage } = installFakeWindow();
  sessionStorage.setItem('nimbus.admin-token.v1', 'legacy-persisted-token');
  localStorage.setItem('nimbus.admin-token.v1', 'legacy-local-token');

  saveAdminPrincipal({
    adminId: 'nimbus_admin',
    role: 'ADMIN',
    issuedAtMs: Date.now(),
    expiresAtMs: Date.now() + 3_600_000,
    sessionId: 'sess_clean',
  });
  assert.equal(sessionStorage.getItem('nimbus.admin-token.v1'), null);
  assert.equal(localStorage.getItem('nimbus.admin-token.v1'), null);

  sessionStorage.setItem('nimbus.admin-token.v1', 'legacy-again');
  clearAdminSession();
  assert.equal(sessionStorage.getItem('nimbus.admin-token.v1'), null);
  assert.equal(getAdminPrincipal(), null);
});

test('admin-session drops expired principals and deduplicates concurrent verification calls', async () => {
  installFakeWindow();
  clearAdminSession();

  saveAdminPrincipal({
    adminId: 'nimbus_admin',
    role: 'ADMIN',
    issuedAtMs: Date.now() - 10_000,
    expiresAtMs: Date.now() - 1_000,
    sessionId: 'sess_expired',
  });
  assert.equal(getAdminPrincipal(), null);

  let fetchCalls = 0;
  const fetcher = async () => {
    fetchCalls += 1;
    return {
      adminId: 'nimbus_admin',
      role: 'ADMIN' as const,
      issuedAtMs: Date.now(),
      expiresAtMs: Date.now() + 3_600_000,
      sessionId: 'sess_live',
    };
  };

  const [a, b] = await Promise.all([
    verifyAdminSessionOnce(fetcher),
    verifyAdminSessionOnce(fetcher),
  ]);
  assert.equal(fetchCalls, 1);
  assert.equal(a.sessionId, 'sess_live');
  assert.equal(b.sessionId, 'sess_live');
  clearAdminSession();
});
