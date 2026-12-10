/* work/async-utils.test.mjs —— shared/async-utils.mjs 的单测（node:test，零依赖）
 *
 * 覆盖四类历史缺陷：TTL 边界、2×TTL stale 窗口、并发单飞、串行队列最小间隔与错误隔离。
 * 用注入时钟 now() 控制时间，避免真实等待；只有队列最小间隔一项需要真实计时。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createTtlCache, createSerialQueue } from '../supabase/functions/shared/async-utils.mjs';

function clock(start = 1000) {
  let t = start;
  return { now: () => t, tick: (ms) => { t += ms; }, set: (v) => { t = v; } };
}

test('TTL 内命中：二次 get 返回 HIT 且只调上游一次', async () => {
  const c = clock();
  const cache = createTtlCache({ ttl: 100, now: c.now });
  let calls = 0;
  const doFetch = async () => { calls += 1; return { body: 'v1' }; };

  const first = await cache.get('k', doFetch);
  assert.equal(first.cache, 'MISS');
  const second = await cache.get('k', doFetch);
  assert.equal(second.cache, 'HIT');
  assert.deepEqual(second.data, { body: 'v1' });
  assert.equal(calls, 1);
});

test('TTL 边界：now - at === ttl 视为过期并刷新', async () => {
  const c = clock();
  const cache = createTtlCache({ ttl: 100, now: c.now });
  let calls = 0;
  const doFetch = async () => { calls += 1; return { body: 'v' + calls }; };

  await cache.get('k', doFetch);
  c.tick(99);
  assert.equal((await cache.get('k', doFetch)).cache, 'HIT');
  c.tick(1);
  const refreshed = await cache.get('k', doFetch);
  assert.equal(refreshed.cache, 'MISS');
  assert.deepEqual(refreshed.data, { body: 'v2' });
  assert.equal(calls, 2);
});

test('并发单飞：同 key 并发 10 次 get 只发一次上游', async () => {
  const c = clock();
  const cache = createTtlCache({ ttl: 100, now: c.now });
  let calls = 0;
  const doFetch = async () => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 20));
    return { body: 'once' };
  };

  const all = await Promise.all(Array.from({ length: 10 }, () => cache.get('k', doFetch)));
  assert.equal(calls, 1);
  assert.ok(all.every((r) => r.cache === 'MISS' && r.data.body === 'once'));
});

test('上游失败且有旧值：返回 STALE-ERROR 并保留旧数据', async () => {
  const c = clock();
  const cache = createTtlCache({ ttl: 100, now: c.now });
  await cache.get('k', async () => ({ body: 'old' }));
  c.tick(150);

  const stale = await cache.get('k', async () => { throw new Error('upstream 502'); });
  assert.equal(stale.cache, 'STALE-ERROR');
  assert.deepEqual(stale.data, { body: 'old' });
});

test('stale 窗口：staleFactor=2 时超过 2×TTL 不再兜底', async () => {
  const c = clock();
  const cache = createTtlCache({ ttl: 100, staleFactor: 2, now: c.now });
  await cache.get('k', async () => ({ body: 'old' }));

  c.tick(200); // 恰好 2×TTL：仍在窗口内
  assert.equal((await cache.get('k', async () => { throw new Error('down'); })).cache, 'STALE-ERROR');

  c.tick(1); // 超出窗口：不再回 stale
  await assert.rejects(
    cache.get('k', async () => { throw new Error('down'); }),
    (err) => err.code === 'UPSTREAM_UNAVAILABLE' && /上游不可用且无可用旧值/.test(err.message)
  );
});

test('无旧值且上游失败：抛 UPSTREAM_UNAVAILABLE', async () => {
  const cache = createTtlCache({ ttl: 100 });
  await assert.rejects(
    cache.get('k', async () => { throw new Error('boom'); }),
    (err) => err.code === 'UPSTREAM_UNAVAILABLE' && err.cause instanceof Error
  );
});

test('staleFactor=Infinity：旧值永不过期（TLE/路线原语义）', async () => {
  const c = clock();
  const cache = createTtlCache({ ttl: 100, staleFactor: Infinity, now: c.now });
  await cache.get('k', async () => ({ body: 'very-old' }));
  c.tick(10_000_000);
  const stale = await cache.get('k', async () => { throw new Error('down'); });
  assert.equal(stale.cache, 'STALE-ERROR');
  assert.deepEqual(stale.data, { body: 'very-old' });
});

test('队列：相邻任务起始间隔不小于 minIntervalMs', async () => {
  const c = clock(0);
  const q = createSerialQueue({ minIntervalMs: 40, now: c.now });
  const stamps = [];
  const started = Date.now();
  await q.add(async () => { stamps.push(Date.now() - started); c.tick(0); });
  await q.add(async () => { stamps.push(Date.now() - started); });

  assert.ok(stamps[0] < 20, `首任务不应等待，实际 ${stamps[0]}ms`);
  assert.ok(stamps[1] >= 35, `次任务应等待 ≥40ms，实际 ${stamps[1]}ms`);
});

test('队列：单个任务抛错不阻断后续任务', async () => {
  const q = createSerialQueue({});
  const order = [];
  const bad = q.add(async () => { order.push('bad'); throw new Error('task failed'); });
  const good = q.add(async () => { order.push('good'); return 'ok'; });

  await assert.rejects(bad, /task failed/);
  assert.equal(await good, 'ok');
  assert.deepEqual(order, ['bad', 'good']);
});

test('队列：minIntervalMs=0 时串行但不额外等待', async () => {
  const q = createSerialQueue({ minIntervalMs: 0 });
  const started = Date.now();
  await q.add(async () => 'a');
  await q.add(async () => 'b');
  assert.ok(Date.now() - started < 35);
});

test('入参校验：非法 ttl / staleFactor / now / doFetch / minIntervalMs / task 立即抛 TypeError', async () => {
  assert.throws(() => createTtlCache({ ttl: 0 }), TypeError);
  assert.throws(() => createTtlCache({ ttl: NaN }), TypeError);
  assert.throws(() => createTtlCache({ ttl: 100, staleFactor: 0.5 }), TypeError);
  assert.throws(() => createTtlCache({ ttl: 100, now: 5 }), TypeError);
  assert.throws(() => createSerialQueue({ minIntervalMs: -1 }), TypeError);
  assert.throws(() => createSerialQueue({ now: 'now' }), TypeError);

  const cache = createTtlCache({ ttl: 100 });
  await assert.rejects(cache.get('', async () => 1), TypeError);
  await assert.rejects(cache.get('k', null), TypeError);
  const q = createSerialQueue({});
  assert.throws(() => q.add('not-a-function'), TypeError);
});
