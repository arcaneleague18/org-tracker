import { DateRangeOption, DashboardCredentials } from '../types';
import type { RawSyncData } from './dataAggregator';
import { clearCommitStatsCache } from './githubApi';

const PASSWORD_KEY = 'm2m_dashboard_password';
const CAPTCHA_KEY = 'm2m_captcha_verified_v1';
const CACHE_PREFIX = 'm2m_dashboard_v4:';
const CACHE_TTL = 15 * 60 * 1000;
const memory = new Map<string, string>();
function read(key: string, session = false): string | null {
  try { return (session ? sessionStorage : localStorage).getItem(key) ?? memory.get(key) ?? null; }
  catch { return memory.get(key) ?? null; }
}
function write(key: string, value: string, session = false): void {
  memory.set(key, value);
  try { (session ? sessionStorage : localStorage).setItem(key, value); } catch { /* memory fallback */ }
}
function remove(key: string, session = false): void {
  memory.delete(key);
  try { (session ? sessionStorage : localStorage).removeItem(key); } catch { /* unavailable */ }
}
// Remove legacy credentials and unscoped private dashboard caches.
for (const key of [PASSWORD_KEY, 'm2m_github_token', CAPTCHA_KEY, 'm2m_cached_dashboard_data', 'm2m_cache_timestamp']) remove(key);
remove('m2m_github_token', true);
function cacheKey(org: string, range: DateRangeOption): string {
  return CACHE_PREFIX + encodeURIComponent(org.trim().toLowerCase()) + ':' + range;
}
export interface CachedDashboardPayload { data: RawSyncData; timestamp: string; }
export const cacheService = {
  getExcludedRepos(): string[] {
    try {
      const stored: unknown = JSON.parse(read('m2m_excluded_repos') || '[]');
      return Array.isArray(stored) ? stored.filter((s): s is string => typeof s === 'string').map(s => s.trim()).filter(Boolean) : [];
    } catch { return []; }
  },
  saveExcludedRepos(repos: string[]): void { write('m2m_excluded_repos', JSON.stringify([...new Set(repos.map(s => s.trim()).filter(Boolean))])); },
  getDashboardPassword(): string { return (read(PASSWORD_KEY, true) || '').trim(); },
  hasDashboardPassword(): boolean { return Boolean(this.getDashboardPassword()); },
  clearDashboardPassword(): void { remove(PASSWORD_KEY, true); this.clearCache(); },
  getCredentials(): DashboardCredentials {
    return { password: this.getDashboardPassword(), org: read('m2m_github_org') || import.meta.env.VITE_GITHUB_ORG || 'Move2Move' };
  },
  saveCredentials(credentials: DashboardCredentials): void {
    const previous = this.getCredentials();
    if (previous.password !== credentials.password.trim() || previous.org.toLowerCase() !== credentials.org.trim().toLowerCase()) this.clearCache();
    if (credentials.password.trim()) write(PASSWORD_KEY, credentials.password.trim(), true);
    else remove(PASSWORD_KEY, true);
    write('m2m_github_org', credentials.org.trim());
  },
  clearCredentials(): void { this.clearDashboardPassword(); },
  getCachedData(org: string, range: DateRangeOption): CachedDashboardPayload | null {
    if (!this.getDashboardPassword()) return null;
    const key = cacheKey(org, range);
    try {
      const payload = JSON.parse(read(key, true) || 'null') as CachedDashboardPayload | null;
      if (!payload) return null;
      const age = Date.now() - Date.parse(payload.timestamp);
      if (!Number.isFinite(age) || age < 0 || age > CACHE_TTL || !Array.isArray(payload.data?.repos) || !Array.isArray(payload.data?.members)) {
        remove(key, true); return null;
      }
      return payload;
    } catch { remove(key, true); return null; }
  },
  saveCachedData(data: RawSyncData, org: string, range: DateRangeOption): void {
    write(cacheKey(org, range), JSON.stringify({ data, timestamp: new Date().toISOString() }), true);
  },
  getTheme(): 'dark' | 'light' { return read('m2m_theme') === 'light' ? 'light' : 'dark'; },
  setTheme(theme: 'dark' | 'light'): void { write('m2m_theme', theme); },
  isCaptchaVerified(): boolean { return read(CAPTCHA_KEY, true) === 'true'; },
  setCaptchaVerified(verified = true): void { write(CAPTCHA_KEY, String(verified), true); },
  clearCache(): void {
    clearCommitStatsCache();
    const keys = new Set(memory.keys());
    try { for (let i = 0; i < sessionStorage.length; i++) { const key = sessionStorage.key(i); if (key) keys.add(key); } } catch { /* unavailable */ }
    for (const key of keys) if (key.startsWith(CACHE_PREFIX)) remove(key, true);
  }
};
