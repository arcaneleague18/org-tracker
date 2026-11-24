import { DateRangeOption, DashboardCredentials } from '../types';
import { githubApi } from './githubApi';
import { mapConcurrent } from './concurrency';
import { RawSyncData } from './dataAggregator';

export function getSinceDate(range: DateRangeOption, now = new Date()): string | undefined {
  if (range === 'all') return undefined;
  const days = range === 'year' ? 365 : Number(range.slice(0, -1));
  return new Date(now.getTime() - days * 86400000).toISOString();
}

export function inWindow(date: string | undefined, since: string | undefined, until: string): boolean {
  const time = Date.parse(date || '');
  return Number.isFinite(time) && (!since || time >= Date.parse(since)) && time <= Date.parse(until);
}

export async function syncOrganization(
  credentials: DashboardCredentials,
  range: DateRangeOption,
  progress: (repo: string, percentage: number) => void,
  isCurrent: () => boolean = () => true
): Promise<RawSyncData> {
  const { password, org } = credentials;
  if (!password.trim()) throw new Error('Enter the shared dashboard password in CONFIG.');
  const until = new Date().toISOString();
  const since = getSinceDate(range, new Date(until));
  const [members, repos] = await Promise.all([
    githubApi.fetchOrgMembers(password, org), githubApi.fetchOrgRepos(password, org)
  ]);
  const data: RawSyncData = {
    members, repos, commitsByRepo: Object.create(null), pullsByRepo: Object.create(null),
    reviewsByRepoPull: Object.create(null), issuesByRepo: Object.create(null)
  };
  let completed = 0;
  let failed = false;
  let firstError: unknown;
  const check = () => {
    if (failed) throw firstError;
    if (!isCurrent()) throw new Error('Sync superseded');
  };
  const request = async <T,>(operation: () => Promise<T>): Promise<T> => {
    check();
    try { const result = await operation(); check(); return result; }
    catch (error) { if (!failed) firstError = error; failed = true; throw firstError; }
  };
  await mapConcurrent(repos, 3, async repo => {
    check();
    progress(repo.name, 10 + Math.floor(completed / repos.length * 80));
    const [rawCommits, pulls, issues] = await Promise.all([
      request(() => githubApi.fetchRepoCommits(password, org, repo.name, since)),
      request(() => githubApi.fetchRepoPulls(password, org, repo.name)),
      request(() => githubApi.fetchRepoIssues(password, org, repo.name, since))
    ]);
    const commits = rawCommits.filter(c => inWindow(c.commit.committer?.date || c.commit.author?.date, since, until));
    // Both detail streams share the API client's global four-request ceiling.
    await Promise.all([
      mapConcurrent(commits, 4, async commit => {
        commit.stats = await request(() => githubApi.fetchCommitStats(password, org, repo.name, commit.sha));
      }),
      mapConcurrent(pulls, 4, async pr => {
        // Keep old PRs: they can have reviews submitted within the selected window.
        const reviews = await request(() => githubApi.fetchPullReviews(password, org, repo.name, pr.number));
        data.reviewsByRepoPull[repo.name + ':' + pr.number] = reviews
          .filter(r => r.state !== 'PENDING' && inWindow(r.submitted_at, since, until));
      })
    ]);
    data.commitsByRepo[repo.name] = commits;
    data.pullsByRepo[repo.name] = pulls.filter(pr => inWindow(pr.created_at, since, until))
      .map(pr => ({ ...pr, merged_at: inWindow(pr.merged_at || undefined, since, until) ? pr.merged_at : null }));
    data.issuesByRepo[repo.name] = issues.filter(issue => inWindow(issue.created_at, since, until));
    completed++;
    progress(repo.name, 10 + Math.floor(completed / repos.length * 80));
  });
  return data;
}

export function filterRepositories(data: RawSyncData, excluded: string[]): RawSyncData {
  const excludedSet = new Set(excluded.map(name => name.trim().toLowerCase()));
  const allowed = (name: string) => !excludedSet.has(name.toLowerCase());
  const filter = <T,>(entries: Record<string, T>, review = false): Record<string, T> =>
    Object.fromEntries(Object.entries(entries).filter(([name]) => allowed(review ? name.split(':')[0] : name)));
  return {
    ...data, repos: data.repos.filter(repo => allowed(repo.name)),
    commitsByRepo: filter(data.commitsByRepo), pullsByRepo: filter(data.pullsByRepo),
    reviewsByRepoPull: filter(data.reviewsByRepoPull, true), issuesByRepo: filter(data.issuesByRepo)
  };
}
