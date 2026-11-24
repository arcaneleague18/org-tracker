import test from 'node:test';
import assert from 'node:assert/strict';

class Storage {
  values = new Map();
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
  key(index) { return [...this.values.keys()][index] ?? null; }
  get length() { return this.values.size; }
}
globalThis.localStorage = new Storage();
globalThis.sessionStorage = new Storage();
const { cacheService } = await import('../src/services/cacheService.ts');
const data = { members: [], repos: [], commitsByRepo: {}, pullsByRepo: {}, reviewsByRepoPull: {}, issuesByRepo: {} };

test('private caches are session-scoped, separated by org/window, expired, and cleared on password change', () => {
  cacheService.saveCredentials({ password: 'dummy-a', org: 'example' });
  cacheService.saveCachedData(data, 'example', '7d');
  assert.deepEqual(cacheService.getCachedData('EXAMPLE', '7d').data, data);
  assert.equal(cacheService.getCachedData('other', '7d'), null);
  assert.equal(cacheService.getCachedData('example', '30d'), null);
  assert.equal(localStorage.getItem('m2m_github_token'), null);
  const key = [...sessionStorage.values.keys()].find(k => k.startsWith('m2m_dashboard_v4:'));
  const payload = JSON.parse(sessionStorage.getItem(key));
  payload.timestamp = new Date(Date.now() - 16 * 60000).toISOString();
  sessionStorage.setItem(key, JSON.stringify(payload));
  assert.equal(cacheService.getCachedData('example', '7d'), null);
  cacheService.saveCachedData(data, 'example', '7d');
  cacheService.saveCredentials({ password: 'dummy-b', org: 'example' });
  assert.equal(cacheService.getCachedData('example', '7d'), null);
  cacheService.saveCachedData(data, 'example', '7d');
  cacheService.clearCredentials();
  assert.equal(cacheService.getCachedData('example', '7d'), null);
});

test('disabled storage falls back to memory', () => {
  globalThis.localStorage = globalThis.sessionStorage = {
    getItem() { throw new Error('disabled'); }, setItem() { throw new Error('disabled'); }, removeItem() { throw new Error('disabled'); }
  };
  cacheService.saveCredentials({ password: 'dummy-memory', org: 'example' });
  cacheService.saveCachedData(data, 'example', '30d');
  assert.equal(cacheService.getCredentials().password, 'dummy-memory');
  assert.deepEqual(cacheService.getCachedData('example', '30d').data, data);
  cacheService.clearCredentials();
  assert.equal(cacheService.getCredentials().password, '');
});
