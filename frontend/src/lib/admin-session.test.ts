import assert from 'node:assert/strict';
import test from 'node:test';
import { clearAdminToken, getAdminToken, saveAdminToken } from './admin-session';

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

test('admin-session keeps token strictly in memory and never writes to sessionStorage or localStorage', () => {
  const { sessionStorage, localStorage } = installFakeWindow();
  clearAdminToken();
  assert.equal(getAdminToken(), null);

  saveAdminToken('  eyJtest.admin.token.example  ');
  assert.equal(getAdminToken(), 'eyJtest.admin.token.example');
  assert.equal(sessionStorage.length, 0);
  assert.equal(localStorage.length, 0);

  clearAdminToken();
  assert.equal(getAdminToken(), null);
});

test('admin-session scrubs any legacy sessionStorage admin token on save and clear', () => {
  const { sessionStorage } = installFakeWindow();
  sessionStorage.setItem('nimbus.admin-token.v1', 'legacy-persisted-token');

  saveAdminToken('fresh-in-memory-token');
  assert.equal(sessionStorage.getItem('nimbus.admin-token.v1'), null);
  assert.equal(getAdminToken(), 'fresh-in-memory-token');

  sessionStorage.setItem('nimbus.admin-token.v1', 'legacy-again');
  clearAdminToken();
  assert.equal(sessionStorage.getItem('nimbus.admin-token.v1'), null);
  assert.equal(getAdminToken(), null);
});

test('admin-session ignores whitespace-only tokens', () => {
  installFakeWindow();
  saveAdminToken('   ');
  assert.equal(getAdminToken(), null);
});
