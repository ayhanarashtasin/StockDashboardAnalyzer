import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCache } from '../lib/cache.js';

test('force reloads an entry that has not expired', async () => {
  const cache = createCache(60_000);
  let calls = 0;
  const loader = async () => ++calls;
  assert.equal((await cache.get('k', loader)).value, 1);
  assert.equal((await cache.get('k', loader)).value, 1);
  assert.equal((await cache.get('k', loader, { force: true })).value, 2);
  assert.equal((await cache.get('k', loader)).value, 2);
});

test('a failed forced reload keeps serving the current value', async () => {
  const cache = createCache(60_000);
  const first = await cache.get('k', async () => 'old');
  const failed = await cache.get('k', async () => { throw new Error('down'); }, { force: true });
  assert.deepEqual([failed.value, failed.stale, failed.error, failed.at], ['old', true, 'down', first.at]);
  assert.equal((await cache.get('k', async () => 'new')).value, 'old');
});
