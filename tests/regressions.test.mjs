import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../api/github.ts';
import { githubApi, requestAllPages } from '../src/services/githubApi.ts';
import { aggregateOrgData } from '../src/services/dataAggregator.ts';
import { filterRepositories, getSinceDate, inWindow, syncOrganization } from '../src/services/syncService.ts';

const date = '2026-11-25T10:00:00Z';
const repo = name => ({ name, private: true, description: null, language: null, stargazers_count: 0, forks_count: 0, updated_at: date });
const commit = index => ({ sha: String(index).padStart(40, '0'), commit: { author: { name: 'alice', date }, committer: { date } }, author: { login: 'alice' }, stats: { additions: 250, deletions: 10, total: 260 } });
const empty = () => ({ members: [], repos: [], commitsByRepo: {}, pullsByRepo: {}, reviewsByRepoPull: {}, issuesByRepo: {} });
const response = () => ({ code: 200, headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(code) { this.code = code; return this; }, json(data) { this.data = data; return this; }, send(data) { this.data = data; return this; } });

test('repository directory retains every contributor and combines case variants consistently', () => {
  const authors = ['alice', 'bob', 'carol', 'dave', 'ALICE'];
  const commits = authors.map((login, i) => ({ ...commit(i), author: { login } }));
  const result = aggregateOrgData({ ...empty(), repos: [repo('one')], commitsByRepo: { one: commits } }, 'example');
  const contributors = result.repositories[0].topContributors;
  assert.equal(contributors.length, 4);
  assert.equal(contributors.find(c => c.login.toLowerCase() === 'alice').commits, 2);
  assert.ok(contributors.some(c => c.login === 'dave'));
  assert.equal(contributors.reduce((sum, c) => sum + c.commits, 0), result.overview.totalCommits);
});

const proxyEnv = { GITHUB_TOKEN: 'dummy-server-pat', DASHBOARD_PASSWORD: 'dummy-shared-password', VITE_GITHUB_ORG: 'example' };
test('proxy rejects absent/wrong passwords and never accepts browser PATs', async t => {
  const mock = t.mock.method(globalThis, 'fetch', () => { throw new Error('must not reach GitHub'); });
  for (const headers of [{}, { 'x-dashboard-password': 'wrong' }, { 'x-github-token': 'dummy-server-pat' }]) {
    const res = response();
    await handler({ method: 'GET', headers, query: { path: '/orgs/example/repos' } }, res, proxyEnv);
    assert.equal(res.code, 401);
    assert.equal(res.headers['Cache-Control'], 'private, no-store');
  }
  assert.equal(mock.mock.calls.length, 0);
});

test('shared dashboard uses only the server PAT and enforces organization/route restrictions', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ authorization: options.headers.Authorization, url: String(url), redirect: options.redirect });
    return Response.json([{ login: 'fixture' }]);
  });
  const headers = { 'x-dashboard-password': proxyEnv.DASHBOARD_PASSWORD, 'x-github-token': 'ignored-browser-pat' };
  const res = response();
  await handler({ method: 'GET', headers, query: { path: '/orgs/example/repos' } }, res, proxyEnv);
  assert.equal(res.code, 200);
  assert.equal(calls[0].authorization, 'Bearer dummy-server-pat');
  assert.equal(calls[0].redirect, 'error');
  for (const path of ['/repos/example/private/contents', '//evil.invalid', '/orgs/other/repos', '/repos/other/private/commits']) {
    const denied = response();
    await handler({ method: 'GET', headers, query: { path } }, denied, proxyEnv);
    assert.ok(denied.code >= 400);
  }
  assert.equal(calls.length, 1);
});

test('missing server secrets fail closed and non-GET methods are rejected', async t => {
  const mock = t.mock.method(globalThis, 'fetch', () => { throw new Error('must not reach GitHub'); });
  const headers = { 'x-dashboard-password': proxyEnv.DASHBOARD_PASSWORD };
  for (const env of [{}, { GITHUB_TOKEN: 'dummy-pat' }, { DASHBOARD_PASSWORD: 'dummy-password' }]) {
    const res = response();
    await handler({ method: 'GET', headers, query: { path: '/user' } }, res, env);
    assert.equal(res.code, 503);
  }
  const res = response();
  await handler({ method: 'POST', headers, query: { path: '/user' } }, res, proxyEnv);
  assert.equal(res.code, 405);
  assert.equal(mock.mock.calls.length, 0);
});

test('browser sends the dashboard password, never a GitHub PAT header', async t => {
  const headers = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    headers.push(options.headers);
    return Response.json({ login: 'fixture' });
  });
  await githubApi.testConnection('dummy-password', 'example');
  assert.equal(headers.length, 2);
  for (const value of headers) {
    assert.equal(value['x-dashboard-password'], 'dummy-password');
    assert.equal(value['x-github-token'], undefined);
  }
});

test('pagination fetches beyond the first hundred results', async t => {
  const pages = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const page = Number(new URL(new URL(url, 'http://fixture').searchParams.get('path'), 'https://api.github.com').searchParams.get('page'));
    pages.push(page);
    return Response.json(Array.from({ length: page === 1 ? 100 : 7 }, (_, id) => ({ id })));
  });
  assert.equal((await requestAllPages('/orgs/example/repos?per_page=100', 'dummy')).length, 107);
  assert.deepEqual(pages, [1, 2]);
});

test('reviews and issues surface permission failures instead of silently returning zero', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ message: 'Denied' }, { status: 403 }));
  await assert.rejects(githubApi.fetchPullReviews('dummy', 'example', 'repo', 1), /403/);
  await assert.rejects(githubApi.fetchRepoIssues('dummy', 'example', 'repo'), /403/);
});

test('aggregation is deterministic and filtering preserves more than 100 events', () => {
  const data = { ...empty(), repos: [repo('one'), repo('two')], commitsByRepo: {
    one: Array.from({ length: 120 }, (_, i) => commit(i)), two: [commit(121)]
  } };
  const first = aggregateOrgData(data, 'example');
  assert.deepEqual(first, aggregateOrgData(data, 'example'));
  assert.equal(first.overview.totalLinesAdded, 121 * 250);
  const filtered = aggregateOrgData(filterRepositories(data, ['TWO']), 'example');
  assert.equal(filtered.overview.totalCommits, 120);
  assert.equal(filtered.overview.dailyActivity[0].total, 120);
  assert.equal(filtered.contributors[0].recentActivity.length, 120);
  assert.equal(filtered.contributors[0].punchcard.reduce((n, slot) => n + slot.count, 0), 120);
  assert.equal(aggregateOrgData(filterRepositories(data, ['one', 'two']), 'example').overview.dailyActivity.length, 0);
});

test('date boundaries include the full one-year range and exclude invalid/future dates', () => {
  const now = new Date('2026-11-26T00:00:00Z');
  assert.equal(getSinceDate('year', now), '2025-11-26T00:00:00.000Z');
  assert.equal(getSinceDate('all', now), undefined);
  assert.equal(inWindow('bad', undefined, now.toISOString()), false);
  assert.equal(inWindow('2027-01-01', undefined, now.toISOString()), false);
});

test('sync reads reviews on every PR, including old PRs, but applies the selected window', async t => {
  const today = new Date().toISOString();
  const old = '2020-01-01T00:00:00Z';
  const pulls = Array.from({ length: 18 }, (_, i) => ({ number: i + 1, created_at: i === 17 ? today : old, merged_at: null }));
  t.mock.method(githubApi, 'fetchOrgMembers', async () => []);
  t.mock.method(githubApi, 'fetchOrgRepos', async () => [repo('one')]);
  t.mock.method(githubApi, 'fetchRepoCommits', async () => []);
  t.mock.method(githubApi, 'fetchRepoPulls', async () => pulls);
  t.mock.method(githubApi, 'fetchRepoIssues', async () => [{ created_at: old }, { created_at: today }]);
  const reviewed = [];
  t.mock.method(githubApi, 'fetchPullReviews', async (_token, _org, _repo, number) => {
    reviewed.push(number);
    return [{ submitted_at: today, state: 'APPROVED' }, { submitted_at: old, state: 'APPROVED' }];
  });
  const data = await syncOrganization({ password: 'dummy', org: 'example' }, '7d', () => {});
  assert.equal(reviewed.length, 18);
  assert.equal(data.pullsByRepo.one.length, 1);
  assert.equal(data.reviewsByRepoPull['one:1'].length, 1);
  assert.equal(data.issuesByRepo.one.length, 1);
});

test('superseded sync stops before repository requests', async t => {
  t.mock.method(githubApi, 'fetchOrgMembers', async () => []);
  t.mock.method(githubApi, 'fetchOrgRepos', async () => [repo('one')]);
  t.mock.method(githubApi, 'fetchRepoCommits', async () => { throw new Error('should not fetch'); });
  await assert.rejects(syncOrganization({ password: 'dummy', org: 'example' }, '7d', () => {}, () => false), /superseded/);
});

test('review participation counts reviewed PRs once and review-only contributors are active', () => {
  const data = { ...empty(), repos: [repo('one')], members: [{ login: 'inactive' }],
    pullsByRepo: { one: [1, 2].map(number => ({ number, user: { login: 'alice' }, created_at: date, merged_at: null })) },
    reviewsByRepoPull: { 'one:1': [1, 2, 3].map(id => ({ id, user: { login: 'reviewer' }, submitted_at: date, state: 'APPROVED' })) }
  };
  const result = aggregateOrgData(data, 'example');
  assert.equal(result.overview.reviewParticipationRate, 50);
  assert.equal(result.overview.totalContributors, 2);
  assert.equal(result.contributors.find(c => c.login === 'reviewer').punchcard.reduce((sum, slot) => sum + slot.count, 0), 3);
  assert.equal(result.contributors.some(c => c.login === 'inactive'), false);
});

test('merged PR timeline uses merge time and missing churn never becomes an estimate', () => {
  const data = { ...empty(), repos: [repo('one')], pullsByRepo: { one: [{ number: 1, user: { login: 'alice' },
    created_at: '2026-11-20T00:00:00Z', merged_at: date }] } };
  assert.equal(aggregateOrgData(data, 'example').contributors[0].recentActivity[0].isoDate, '2026-11-25T10:00:00.000Z');
  const missingStats = { ...commit(1), stats: undefined };
  assert.throws(() => aggregateOrgData({ ...empty(), commitsByRepo: { one: [missingStats] } }, 'example'), /Missing commit statistics/);
});

test('sync requests real commit detail statistics using the current credentials', async t => {
  const currentCommit = commit(1);
  currentCommit.commit.committer.date = new Date().toISOString();
  delete currentCommit.stats;
  t.mock.method(githubApi, 'fetchOrgMembers', async token => { assert.equal(token, 'new-token'); return []; });
  t.mock.method(githubApi, 'fetchOrgRepos', async () => [repo('one')]);
  t.mock.method(githubApi, 'fetchRepoCommits', async () => [currentCommit]);
  t.mock.method(githubApi, 'fetchCommitStats', async (token, org, name, sha) => {
    assert.deepEqual([token, org, name, sha], ['new-token', 'new-org', 'one', currentCommit.sha]);
    return { additions: 321, deletions: 12, total: 333 };
  });
  t.mock.method(githubApi, 'fetchRepoPulls', async () => []);
  t.mock.method(githubApi, 'fetchRepoIssues', async () => []);
  const data = await syncOrganization({ password: 'new-token', org: 'new-org' }, '7d', () => {});
  assert.equal(aggregateOrgData(data, 'new-org').overview.totalLinesAdded, 321);
});
