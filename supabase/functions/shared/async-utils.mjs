/* supabase/functions/shared/async-utils.mjs —— TTL 缓存 + 串行队列（Node/Deno 共用纯逻辑）
 *
 * 为什么存在：serve.mjs 的 TLE / Launch Library 2 / 路线三个代理各自手写了一份
 * 「TTL 命中 → 单飞刷新 → 失败回 stale」与「最小间隔串行」逻辑，TTL 边界、并发去重、
 * stale 窗口、节流四类缺陷此前要改三处。此处收敛成两个与业务无关的纯函数。
 *
 * 约束（C2）：只用 Web 标准 API（Map / Promise / setTimeout），不得 import npm 包或 `node:` 模块，
 * 以便 Supabase Edge（Deno）与 Node 同源加载。模块本身不感知 online/sample 分区——
 * 分区由调用侧把 modeCacheKey() 结果当 key 传入完成（与 serve.mjs 既有做法一致）。
 */

const UPSTREAM_UNAVAILABLE = 'UPSTREAM_UNAVAILABLE';

function assertPositiveNumber(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new TypeError(`[async-utils] ${name} 必须是正的有限数（收到 ${String(value)}）`);
  }
}

/* staleFactor 允许 Infinity（表示旧值永不过期），但不得小于 1——小于 1 会让 stale 窗口短于 TTL，语义自相矛盾 */
function assertStaleFactor(value) {
  if (typeof value !== 'number' || Number.isNaN(value) || value < 1) {
    throw new TypeError(`[async-utils] staleFactor 必须 ≥ 1 或 Infinity（收到 ${String(value)}）`);
  }
}

function assertNow(now) {
  if (typeof now !== 'function') throw new TypeError('[async-utils] now 必须是函数');
}

/**
 * TTL 缓存 + 单飞 + 失败回 stale。
 * @param {{ttl: number, staleFactor?: number, now?: () => number}} opts
 *   ttl：命中窗口（毫秒）；staleFactor：旧值可继续兜底的最大倍数（ttl * staleFactor，传 Infinity 表示不过期）；
 *   now：注入时钟，便于单测
 * @returns {{get: (key: string, doFetch: () => Promise<any>) => Promise<{at: number, data: any, cache: string}>}}
 *   get 解析为 { at, data, cache }，cache 取 'HIT' | 'MISS' | 'STALE-ERROR'；
 *   上游失败且无可用旧值时抛出 error.code === 'UPSTREAM_UNAVAILABLE' 的错误（调用侧据此回 502 + NONE）。
 */
export function createTtlCache({ ttl, staleFactor = 2, now = () => Date.now() } = {}) {
  assertPositiveNumber(ttl, 'ttl');
  assertStaleFactor(staleFactor);
  assertNow(now);

  const entries = new Map();  // key -> { at, data }
  const inflight = new Map(); // key -> Promise<{at, data, cache}>
  const staleLimit = ttl * staleFactor;

  async function get(key, doFetch) {
    if (typeof key !== 'string' || key === '') throw new TypeError('[async-utils] key 必须是非空字符串');
    if (typeof doFetch !== 'function') throw new TypeError('[async-utils] doFetch 必须是函数');

    /* 单次 get 只读一次时钟：过期判定、写入时间、stale 窗口必须基于同一时刻，
       否则注入时钟（测试夹具的 Date.now 步进）会让三处判据互相错位 */
    const nowMs = now();
    const hit = entries.get(key);
    /* 边界：now - at === ttl 视为已过期（与 serve.mjs 原 `Date.now() - at < TTL` 判据一致） */
    if (hit && nowMs - hit.at < ttl) return { at: hit.at, data: hit.data, cache: 'HIT' };

    if (!inflight.has(key)) {
      inflight.set(key, (async () => {
        try {
          const data = await doFetch();
          entries.set(key, { at: nowMs, data });
          return { at: nowMs, data, cache: 'MISS' };
        } finally {
          inflight.delete(key);
        }
      })());
    }

    try {
      return await inflight.get(key);
    } catch (err) {
      if (hit && nowMs - hit.at <= staleLimit) return { at: hit.at, data: hit.data, cache: 'STALE-ERROR' };
      const e = new Error('[async-utils] 上游不可用且无可用旧值：' + (err && err.message ? err.message : String(err)));
      e.code = UPSTREAM_UNAVAILABLE;
      e.cause = err;
      throw e;
    }
  }

  return { get };
}

/**
 * 串行队列：任务按提交顺序执行，相邻任务起始间隔不小于 minIntervalMs。
 * 单个任务抛错只影响它自己的返回值，不阻断队列（与原 routeQueue 的错误隔离一致）。
 * @param {{minIntervalMs?: number, now?: () => number}} opts
 * @returns {{add: (task: () => Promise<any>) => Promise<any>}}
 */
export function createSerialQueue({ minIntervalMs = 0, now = () => Date.now() } = {}) {
  if (typeof minIntervalMs !== 'number' || !Number.isFinite(minIntervalMs) || minIntervalMs < 0) {
    throw new TypeError(`[async-utils] minIntervalMs 必须是非负有限数（收到 ${String(minIntervalMs)}）`);
  }
  assertNow(now);

  /* -Infinity：首个任务不等待（与原 `routeLastFetchAt = 0` 的计算结果等价） */
  let lastStartAt = -Infinity;
  let tail = Promise.resolve();

  function add(task) {
    if (typeof task !== 'function') throw new TypeError('[async-utils] task 必须是函数');
    const run = tail.then(async () => {
      const wait = minIntervalMs - (now() - lastStartAt);
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      lastStartAt = now();
      return task();
    });
    tail = run.then(() => null, () => null);
    return run;
  }

  return { add };
}
