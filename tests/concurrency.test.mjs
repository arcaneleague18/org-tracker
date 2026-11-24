import test from 'node:test';
import assert from 'node:assert/strict';
import { mapConcurrent } from '../src/services/concurrency.ts';
import { githubApi, clearCommitStatsCache } from '../src/services/githubApi.ts';

test('parallel map preserves ordering and stops taking work after failure', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const started = [];
  const running = mapConcurrent(Array.from({ length: 20 }, (_, i) => i), 4, async i => {
    started.push(i);
    if (i === 0) throw new Error('fixture failure');
    await gate;
    return i;
  });
  // Attach a rejection observer before allowing the workers to finish.
  const rejected = assert.rejects(running, /fixture failure/);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(started, [0, 1, 2, 3]);
  release();
  await rejected;
  assert.deepEqual(started, [0, 1, 2, 3]);
  assert.deepEqual(await mapConcurrent([3, 1, 2], 2, async i => i * 2), [6, 2, 4]);
});

test('HTTP requests overlap but never exceed four concurrent calls', async t => {
  let active = 0, maximum = 0, calls = 0, release;
  const gate = new Promise(resolve => { release = resolve; });
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    maximum = Math.max(maximum, ++active);
    await gate;
    active--;
    return Response.json([]);
  });
  const running = Promise.all(Array.from({ length: 16 }, (_, i) => githubApi.fetchPullReviews('fixture', 'example', 'one', i + 1)));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 4);
  assert.equal(active, 4);
  release();
  await running;
  assert.equal(calls, 16);
  assert.equal(maximum, 4);
});

test('immutable commit stats are reused, isolated by password/repo and cleared on sign-out', async t => {
  clearCommitStatsCache();
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    return Response.json({ stats: { additions: 50, deletions: 5, total: 55 } });
  });
  const sha = 'a'.repeat(40);
  const first = await githubApi.fetchCommitStats('fixture-a', 'example', 'one', sha);
  first.additions = 999;
  assert.equal((await githubApi.fetchCommitStats('fixture-a', 'example', 'one', sha)).additions, 50);
  assert.equal(calls, 1);
  await githubApi.fetchCommitStats('fixture-a', 'example', 'two', sha);
  await githubApi.fetchCommitStats('fixture-b', 'example', 'one', sha);
  assert.equal(calls, 3);
  clearCommitStatsCache();
  await githubApi.fetchCommitStats('fixture-b', 'example', 'one', sha);
  assert.equal(calls, 4);
});
