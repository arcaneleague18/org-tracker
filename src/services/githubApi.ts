import { createLimiter } from './concurrency';

const limitRequests = createLimiter(4);
const commitStatsCache = new Map<string, NonNullable<RawCommit['stats']>>();
let statsPassword = '';

export function clearCommitStatsCache(): void {
  commitStatsCache.clear();
  statsPassword = '';
}

export interface RateLimitStatus {
  remaining: number;
  limit: number;
  resetDate: Date;
}

export interface RawMember {
  login: string;
  id: number;
  avatar_url: string;
  html_url: string;
  site_admin: boolean;
}

export interface RawRepo {
  name: string;
  private: boolean;
  description: string | null;
  language: string | null;
  stargazers_count: number;
  forks_count: number;
  updated_at: string;
}

export interface RawCommit {
  sha: string;
  stats?: { additions: number; deletions: number; total: number };
  commit: {
    author?: {
      name: string;
      email: string;
      date: string;
    };
    committer?: {
      name: string;
      email: string;
      date: string;
    };
    message?: string;
  };
  author: {
    login: string;
    avatar_url: string;
  } | null;
  html_url: string;
}

export interface RawPull {
  id: number;
  number: number;
  title: string;
  state: string;
  merged_at: string | null;
  closed_at: string | null;
  created_at: string;
  updated_at: string;
  user: {
    login: string;
    avatar_url: string;
  };
  html_url: string;
}

export interface RawReview {
  id: number;
  user: {
    login: string;
  };
  state: string;
  submitted_at: string;
}

export interface RawIssue {
  id: number;
  number: number;
  title: string;
  state: string;
  created_at: string;
  pull_request?: unknown;
  user: {
    login: string;
  };
}

class GitHubApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'GitHubApiError';
    this.status = status;
  }
}

let lastRateLimit: RateLimitStatus | null = null;

export const getLatestRateLimit = (): RateLimitStatus | null => lastRateLimit;

// Only the dashboard password is sent to the proxy. The GitHub PAT stays on the server.
async function requestGitHub<T>(apiPath: string, password?: string): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json'
  };

  const cleanPassword = password ? password.trim() : '';
  if (cleanPassword) {
    headers['x-dashboard-password'] = cleanPassword;
  }

  // Call the secure backend proxy
  const proxyUrl = `/api/github?path=${encodeURIComponent(apiPath)}`;
  // Include body consumption so slow response bodies also occupy a concurrency slot.
  const response = await limitRequests(async () => {
    const result = await fetch(proxyUrl, { headers, cache: 'no-store', signal: AbortSignal.timeout(30000) });
    const body = await result.text();
    return {
      ok: result.ok, status: result.status, statusText: result.statusText, headers: result.headers,
      json: async () => JSON.parse(body)
    };
  });

  const remainingHeader = response.headers.get('x-ratelimit-remaining');
  const limitHeader = response.headers.get('x-ratelimit-limit');
  const resetHeader = response.headers.get('x-ratelimit-reset');

  if (remainingHeader && limitHeader && resetHeader) {
    lastRateLimit = {
      remaining: parseInt(remainingHeader, 10),
      limit: parseInt(limitHeader, 10),
      resetDate: new Date(parseInt(resetHeader, 10) * 1000)
    };
  }

  if (!response.ok) {
    let errorDetail = response.statusText;
    try {
      const errJson = await response.json();
      if (errJson.message) {
        errorDetail = errJson.message;
      }
    } catch {
      // ignore json parse errors
    }

    if (response.status === 401) {
      throw new GitHubApiError(
        `Authentication Failed (401): ${errorDetail || 'Enter the shared dashboard password in CONFIG.'}`,
        401
      );
    }
    if (response.status === 403) {
      if (lastRateLimit && lastRateLimit.remaining === 0) {
        throw new GitHubApiError(
          `GitHub API rate limit exceeded. Reset time: ${lastRateLimit.resetDate.toLocaleTimeString()}`,
          403
        );
      }
      throw new GitHubApiError(
        `Access forbidden (403): ${errorDetail}. The administrator should check the server PAT permissions and configured organization.`,
        403
      );
    }
    if (response.status === 404) {
      throw new GitHubApiError(
        `Resource not found (404): ${errorDetail}. Check the configured organization and server PAT repository access.`,
        404
      );
    }
    throw new GitHubApiError(`GitHub API error (${response.status}): ${errorDetail}`, response.status);
  }

  return response.json() as Promise<T>;
}

export async function requestAllPages<T>(apiPath: string, password?: string): Promise<T[]> {
  const results: T[] = [];
  for (let page = 1; ; page++) {
    const rows = await requestGitHub<T[]>(apiPath + (apiPath.includes('?') ? '&' : '?') + 'page=' + page, password);
    if (!Array.isArray(rows)) throw new Error('Unexpected GitHub list response');
    results.push(...rows);
    if (rows.length < 100) return results;
  }
}

export const githubApi = {
  async testConnection(password: string | undefined, org: string): Promise<{ userLogin: string; orgName: string; rateLimit: RateLimitStatus | null }> {
    const safeOrg = encodeURIComponent(org.trim());
    const user = await requestGitHub<{ login: string }>('/user', password);
    const orgData = await requestGitHub<{ login: string; name?: string }>(`/orgs/${safeOrg}`, password);
    return {
      userLogin: user.login,
      orgName: orgData.name || orgData.login,
      rateLimit: lastRateLimit
    };
  },

  async fetchOrgMembers(password: string | undefined, org: string): Promise<RawMember[]> {
    const safeOrg = encodeURIComponent(org.trim());
    return requestAllPages<RawMember>(`/orgs/${safeOrg}/members?per_page=100`, password);
  },

  async fetchOrgRepos(password: string | undefined, org: string): Promise<RawRepo[]> {
    const safeOrg = encodeURIComponent(org.trim());
    return requestAllPages<RawRepo>(`/orgs/${safeOrg}/repos?type=all&per_page=100&sort=updated`, password);
  },

  async fetchRepoCommits(password: string | undefined, org: string, repo: string, sinceDate?: string): Promise<RawCommit[]> {
    const safeOrg = encodeURIComponent(org.trim());
    const safeRepo = encodeURIComponent(repo.trim());
    let path = `/repos/${safeOrg}/${safeRepo}/commits?per_page=100`;
    if (sinceDate) {
      path += `&since=${encodeURIComponent(sinceDate)}`;
    }
    try {
      return await requestAllPages<RawCommit>(path, password);
    } catch (err: unknown) {
      const e = err as { status?: number };
      if (e.status === 409) {
        // Git Repository is empty
        return [];
      }
      throw err;
    }
  },

  async fetchCommitStats(password: string | undefined, org: string, repo: string, sha: string): Promise<NonNullable<RawCommit['stats']>> {
    if (statsPassword !== (password || '')) {
      commitStatsCache.clear();
      statsPassword = password || '';
    }
    const key = `${org.toLowerCase()}/${repo.toLowerCase()}/${sha}`;
    const cached = commitStatsCache.get(key);
    if (cached) return { ...cached };
    const commit = await requestGitHub<RawCommit>('/repos/' + encodeURIComponent(org.trim()) + '/' + encodeURIComponent(repo) + '/commits/' + sha + '?per_page=1', password);
    if (!commit.stats) throw new Error('GitHub did not return commit statistics');
    if (statsPassword === (password || '')) {
      if (commitStatsCache.size >= 2000) commitStatsCache.delete(commitStatsCache.keys().next().value!);
      commitStatsCache.set(key, { ...commit.stats });
    }
    return commit.stats;
  },

  async fetchRepoPulls(password: string | undefined, org: string, repo: string): Promise<RawPull[]> {
    const safeOrg = encodeURIComponent(org.trim());
    const safeRepo = encodeURIComponent(repo.trim());
    const path = `/repos/${safeOrg}/${safeRepo}/pulls?state=all&per_page=100&sort=updated&direction=desc`;
    return requestAllPages<RawPull>(path, password);
  },

  async fetchPullReviews(password: string | undefined, org: string, repo: string, pullNumber: number): Promise<RawReview[]> {
    const safeOrg = encodeURIComponent(org.trim());
    const safeRepo = encodeURIComponent(repo.trim());
    const path = `/repos/${safeOrg}/${safeRepo}/pulls/${pullNumber}/reviews?per_page=100`;
    return requestAllPages<RawReview>(path, password);
  },

  async fetchRepoIssues(password: string | undefined, org: string, repo: string, sinceDate?: string): Promise<RawIssue[]> {
    const safeOrg = encodeURIComponent(org.trim());
    const safeRepo = encodeURIComponent(repo.trim());
    let path = `/repos/${safeOrg}/${safeRepo}/issues?state=all&per_page=100`;
    if (sinceDate) {
      path += `&since=${encodeURIComponent(sinceDate)}`;
    }
    const issues = await requestAllPages<RawIssue>(path, password);
    return issues.filter((i) => !i.pull_request);
  }
};
