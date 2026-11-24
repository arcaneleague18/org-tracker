// Server-only credentials. Viewers authenticate with the shared dashboard password.
declare const process: { env: Record<string, string | undefined> };
export interface ProxyEnvironment { GITHUB_TOKEN?: string; DASHBOARD_PASSWORD?: string; VITE_GITHUB_ORG?: string; }
async function matchesPassword(actual: string, expected: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const hash = (value: string) => crypto.subtle.digest('SHA-256', encoder.encode(value));
  const [a, b] = await Promise.all([hash(actual), hash(expected)]);
  const left = new Uint8Array(a), right = new Uint8Array(b);
  let difference = 0;
  for (let i = 0; i < left.length; i++) difference |= left[i] ^ right[i];
  return difference === 0;
}
export function isAllowedGitHubApiPath(pathname: string): boolean {
  return pathname === '/user' ||
    /^\/orgs\/[^/]+(?:\/(members|repos))?$/.test(pathname) ||
    /^\/repos\/[^/]+\/[^/]+\/(commits|pulls|issues)$/.test(pathname) ||
    /^\/repos\/[^/]+\/[^/]+\/commits\/[a-f0-9]{40,64}$/i.test(pathname) ||
    /^\/repos\/[^/]+\/[^/]+\/pulls\/\d+\/reviews$/.test(pathname);
}
export default async function handler(req: any, res: any, env: ProxyEnvironment = process.env) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ message: 'Method Not Allowed' });
  }
  const token = env.GITHUB_TOKEN?.trim();
  const expectedPassword = env.DASHBOARD_PASSWORD;
  if (!token || !expectedPassword) {
    return res.status(503).json({ message: 'Dashboard is not configured. The administrator must set GITHUB_TOKEN and DASHBOARD_PASSWORD on the server.' });
  }
  const password = req.headers['x-dashboard-password'];
  if (typeof password !== 'string' || !password || password.length > 1024 || !await matchesPassword(password, expectedPassword)) {
    return res.status(401).json({ message: 'Dashboard password is missing or incorrect. Open CONFIG to sign in.' });
  }
  const path = req.query?.path;
  if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || path.includes('\\') || path.includes('://')) {
    return res.status(400).json({ message: 'Invalid GitHub API path' });
  }
  const url = new URL(path, 'https://api.github.com');
  if (url.origin !== 'https://api.github.com' || !isAllowedGitHubApiPath(url.pathname)) {
    return res.status(403).json({ message: 'GitHub endpoint is not allowed' });
  }
  const org = (env.VITE_GITHUB_ORG || 'Move2Move').trim().toLowerCase();
  const requestedOrg = url.pathname.split('/')[2];
  if (url.pathname !== '/user' && (!requestedOrg || requestedOrg.toLowerCase() !== org)) {
    return res.status(403).json({ message: 'This dashboard is restricted to the configured organization.' });
  }
  try {
    const upstream = await fetch(url, {
      headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', Authorization: 'Bearer ' + token.trim() },
      redirect: 'error', signal: AbortSignal.timeout(30000)
    });
    for (const name of ['x-ratelimit-remaining', 'x-ratelimit-limit', 'x-ratelimit-reset', 'retry-after']) {
      const value = upstream.headers.get(name);
      if (value) res.setHeader(name, value);
    }
    res.setHeader('Content-Type', 'application/json');
    return res.status(upstream.status).send(await upstream.text());
  } catch {
    return res.status(502).json({ message: 'GitHub request failed or timed out. Retry the sync.' });
  }
}
