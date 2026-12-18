/* 气候数据核心，供 Node、Supabase Edge 和离线预览共用。
   context 隔离数据模式、缓存、并发请求及熔断；仅依赖 Web 标准 API。
   成功取数与可评级分别使用 ok / assessment_status 表达。
   密钥仅从服务端环境读取，样例模式不启用密钥子源。 */

export const DISCLAIMER = '本风险值基于公开数据计算，不构成官方防灾指令。';

const CLIMATE_TIMEOUT_MS = 30_000; /* 统一上游超时：放宽至 30s，覆盖地震(USGS 实测约16s)/气旋/灾害聚合等慢源，避免误中止标红；两端(Node serve / Deno Edge)共享本常量 */
const UA = 'earth-exhibit-climate-proxy/1.0 (local development)';

/* ── 展签八城（与 weather core CITIES 同 id 同坐标，另存中文名用于契约 city 字段） ── */
const CLIMATE_CITIES = new Map([
  ['beijing', { lat: 39.9042, lon: 116.4074, name: '北京' }],
  ['tokyo', { lat: 35.6762, lon: 139.6503, name: '东京' }],
  ['singapore', { lat: 1.3521, lon: 103.8198, name: '新加坡' }],
  ['paris', { lat: 48.8566, lon: 2.3522, name: '巴黎' }],
  ['london', { lat: 51.5074, lon: -0.1278, name: '伦敦' }],
  ['newyork', { lat: 40.7128, lon: -74.006, name: '纽约' }],
  ['rio', { lat: -22.9068, lon: -43.1729, name: '里约热内卢' }],
  ['sydney', { lat: -33.8688, lon: 151.2093, name: '悉尼' }]
]);

/* ── 运行时环境变量（Deno / Node 双运行时） ── */
function envGet(name) {
  try {
    if (typeof Deno !== 'undefined' && Deno.env) return Deno.env.get(name) || '';
    if (typeof process !== 'undefined' && process.env) return process.env[name] || '';
  } catch (_) { /* 环境不可读时按未配置处理 */ }
  return '';
}

/* ── 跨域与 JSON 响应（对齐 weather core 的 CORS / Cache-Control 惯例，另加 x-climate-cache 头） ── */
function allowedOrigin() {
  try {
    if (typeof Deno !== 'undefined' && Deno.env) return Deno.env.get('ALLOWED_ORIGIN') || '*';
    if (typeof process !== 'undefined' && process.env) return process.env.ALLOWED_ORIGIN || '*';
  } catch (_) { /* 默认全放开 */ }
  return '*';
}

function json(body, status = 200, { maxAge = 60, cache = 'HIT' } = {}) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': allowedOrigin(),
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    /* STALE-ERROR 是"上游失败回退的过期衍生数据"：不进缓存层，防浏览器/CDN 把它当新鲜数据缓存整个 TTL */
    'Cache-Control': status === 200 && cache !== 'STALE-ERROR' ? `public, max-age=${maxAge}` : 'no-store'
  };
  if (cache) headers['x-climate-cache'] = cache;
  return new Response(JSON.stringify(body), { status, headers });
}

/* OPTIONS 预检 / 非 GET 拒绝；命中即直接返回该 Response */
function optionsOr405(req) {
  if (req.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': allowedOrigin(),
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '86400'
      }
    });
  }
  if (req.method !== 'GET') {
    return json({ ok: false, error: 'method_not_allowed', message: '仅支持 GET', sources: [], as_of: new Date().toISOString(), disclaimer: DISCLAIMER }, 405, { cache: 'ERROR' });
  }
  return null;
}

/* ── 数据源台账（契约 sources 字段与 /api/climate/status 共用） ── */
const SRC_META = {
  'open-meteo-forecast': { name: 'Open-Meteo Forecast', license: 'CC BY 4.0', url: 'https://open-meteo.com/' },
  '7timer-civillight': { name: '7Timer!（civillight，南京信息工程大学）', license: 'CSP 开放使用（基于 NOAA GFS）', url: 'https://www.7timer.info/' },
  'open-meteo-air-quality': { name: 'Open-Meteo Air Quality', license: 'CC BY 4.0', url: 'https://open-meteo.com/en/docs/air-quality-api' },
  'waqi-feed': { name: 'WAQI（全球空气质量指数）', license: 'WAQI 条款（免费 token，需归因）', url: 'https://aqicn.org/api/' },
  'open-meteo-flood': { name: 'Open-Meteo Flood（GloFAS）', license: 'CC BY 4.0（© European Commission JRC GloFAS）', url: 'https://open-meteo.com/en/docs/flood-api' },
  'noaa-nhc': { name: 'NOAA NHC CurrentStorms', license: '美国政府公有领域', url: 'https://www.nhc.noaa.gov/' },
  'nmc-typhoon': { name: '中央气象台台风网', license: '中国气象局公开服务数据（归因：中央气象台 typhoon.nmc.cn）', url: 'https://typhoon.nmc.cn/' },
  'usgs-fdsn': { name: 'USGS Earthquake Catalog（FDSN）', license: '美国政府公有领域', url: 'https://earthquake.usgs.gov/fdsnws/' },
  'nifc-wfigs': { name: 'NIFC WFIGS 当前过火周界', license: '美国政府开放数据', url: 'https://data-nifc.opendata.arcgis.com/' },
  'nasa-firms': { name: 'NASA FIRMS（VIIRS SNPP 热点）', license: 'NASA 开放数据（MAP_KEY 免费申请、限速）', url: 'https://firms.modaps.eosdis.nasa.gov/' },
  'gdacs': { name: 'GDACS 全球灾害事件', license: '欧盟 JRC / 联合国开放数据（归因：European Union, GDACS）', url: 'https://www.gdacs.org/' }
};

function srcList(keys) {
  return keys.map((k) => ({ ...(SRC_META[k] || { name: k, license: '', url: '' }) }));
}

/* ── 熔断 + 内存缓存（每源一份；进程级内存，Deno isolate 内同样成立） ──
   stale 兜底窗口 = 2×TTL：仅作可用性缓冲且响应显式标 stale:true，绝不冒充实时。 */
const BREAK_FAILS = 3;
const BREAK_OPEN_MS = 60_000;
const CACHE_MAX_ENTRIES = 1000;
const SOURCES = new Map();

export function createClimateContext({ fetch: fetchImpl = (...args) => globalThis.fetch(...args),
  dataMode = 'live', capturedAt = null, now = () => Date.now(), env = envGet } = {}) {
  if (!['live', 'sample'].includes(dataMode)) throw new Error('invalid climate data mode');
  if (dataMode === 'sample' && !Number.isFinite(Date.parse(capturedAt))) throw new Error('missing sample capture time');
  return { fetch: fetchImpl, dataMode, capturedAt, now, env };
}
const LIVE_CONTEXT = createClimateContext();

function sourceTime(record, context) {
  return context.dataMode === 'sample' ? context.capturedAt : new Date(record.at).toISOString();
}

function mkSource(key, ttlMs) {
  const meta = SRC_META[key] || { name: key, license: '', url: '' };
  const partitions = new WeakMap();
  function partition(context) {
    if (!partitions.has(context)) {
      partitions.set(context, {
        state: { fails: 0, openUntil: 0, lastOkAt: 0, lastErrAt: 0, lastErr: '' },
        cache: new Map(), inflight: new Map()
      });
    }
    return partitions.get(context);
  }
  async function get(context, cacheKey, doFetch) {
    const { state, cache, inflight } = partition(context);
    const hit = cache.get(cacheKey);
    if (hit && context.now() - hit.at < ttlMs) return { ...hit, cache: 'HIT' };
    const stale = hit && context.now() - hit.at < ttlMs * 2 ? hit : null;
    if (context.now() < state.openUntil) {
      if (stale) return { ...stale, cache: 'STALE-ERROR' };
      const err = new Error('source breaker open');
      err.kind = 'breaker';
      throw err;
    }
    if (!inflight.has(cacheKey)) {
      const job = (async () => {
        try {
          const data = await doFetch();
          const record = { at: context.now(), data };
          if (cache.size >= CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value);
          cache.set(cacheKey, record);
          state.fails = 0;
          state.openUntil = 0;
          state.lastOkAt = record.at;
          return { ...record, cache: 'MISS' };
        } catch (err) {
          // Count one failed upstream attempt, regardless of the number of waiters.
          state.fails += 1;
          state.lastErrAt = context.now();
          state.lastErr = 'upstream request failed';
          if (state.fails >= BREAK_FAILS) state.openUntil = context.now() + BREAK_OPEN_MS;
          if (stale) return { ...stale, cache: 'STALE-ERROR' };
          throw err;
        }
      })().finally(() => inflight.delete(cacheKey));
      inflight.set(cacheKey, job);
    }
    return inflight.get(cacheKey);
  }
  const src = { key, ttlMs, get, meta, partition };
  SOURCES.set(key, src);
  return src;
}

/* ── 上游请求（统一 30s 超时，单一常量 CLIMATE_TIMEOUT_MS 治理，不另设第二套超时；见各 fetcher 默认继承） ── */
async function fetchJson(url, context, opts = {}) {
  const res = await context.fetch(url, {
    signal: AbortSignal.timeout(opts.timeoutMs || CLIMATE_TIMEOUT_MS),
    headers: { 'User-Agent': UA, ...(opts.headers || {}) }
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  try {
    return await res.json();
  } catch { throw new Error('bad JSON payload'); }
}

async function fetchText(url, context, opts = {}) {
  const res = await context.fetch(url, {
    signal: AbortSignal.timeout(opts.timeoutMs || CLIMATE_TIMEOUT_MS),
    headers: { 'User-Agent': UA, ...(opts.headers || {}) }
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.text();
}

/* ── 通用小件 ── */
function numOrNull(v) {
  if (v == null || typeof v === 'boolean' || (typeof v !== 'number' && typeof v !== 'string')) return null;
  if (typeof v === 'string' && !v.trim()) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function upstreamTime(value, offsetSeconds, context, allowFuture = false) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('missing upstream timestamp');
  const zoned = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value);
  const stamp = Date.parse(zoned ? value : value + 'Z');
  const time = stamp - (zoned ? 0 : offsetSeconds * 1000);
  if (!Number.isFinite(time) || (!allowFuture && time > context.now() + 5 * 60_000)) {
    throw new Error('invalid upstream timestamp');
  }
  return new Date(time).toISOString();
}
function nowIso() { return new Date().toISOString(); }

function haversineKm(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r, dLon = (lon2 - lon1) * r;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/* JSONP 剥壳：list_default 为双层括号、view_ 为单层，兼容两种（有效 JSON 不以 ( 开头，while 安全） */
function parseJsonp(text) {
  let s = String(text).trim();
  const a = s.indexOf('('), b = s.lastIndexOf(')');
  if (a >= 0 && b > a) s = s.slice(a + 1, b).trim();
  while (s.length > 1 && s.startsWith('(') && s.endsWith(')')) s = s.slice(1, -1).trim();
  return JSON.parse(s);
}

/* 参数定位：city=<八城id> 白名单优先，否则接受合法 lat/lon（中国全境与世界首都等地点）；
   坐标只有精确命中八城才补标签。其余地点由前端目录按 ID 展示。 */
function resolvePoint(req) {
  const params = new URL(req.url).searchParams;
  const id = (params.get('city') || '').trim().toLowerCase();
  const coordinate = value => /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value?.trim() || '') ? Number(value) : NaN;
  const lat = coordinate(params.get('lat'));
  const lon = coordinate(params.get('lon'));
  const inRange = Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
  if (CLIMATE_CITIES.has(id)) {
    const c = CLIMATE_CITIES.get(id);
    return { lat: c.lat, lon: c.lon, city: c.name, key: c.lat + ',' + c.lon };
  }
  if (inRange) {
    const rLat = Math.round(lat * 1e4) / 1e4, rLon = Math.round(lon * 1e4) / 1e4;
    let name = '';
    for (const c of CLIMATE_CITIES.values()) {
      if (rLat === c.lat && rLon === c.lon) { name = c.name; break; }
    }
    return { lat: rLat, lon: rLon, city: name, key: rLat + ',' + rLon };
  }
  return null;
}

/* 可选定位：全球型路由（cyclones/disasters）lat/lon 可缺省，此时 city='全球' 不做距离过滤 */
function resolvePointOptional(req) {
  const pt = resolvePoint(req);
  if (pt) return pt;
  return { lat: null, lon: null, city: '全球', key: 'global' };
}

/* 数值查询参数：缺省给 def，越界给 NaN（调用方 400） */
function qNum(params, name, def, min, max) {
  const raw = params.get(name);
  if (raw === null || raw.trim() === '') return def;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) return NaN;
  return n;
}

/* ── 契约构造 ── */
function failContract(tool, { status = 502, error = 'source_unreachable', message = '数据源当前不可达', sources = [], detail, cache = 'NONE' } = {}) {
  const body = { ok: false, tool, error, message, sources, as_of: nowIso(), disclaimer: DISCLAIMER };
  if (detail) body.detail = detail;
  return json(body, status, { cache });
}

function okContract(tool, { city, lat, lon, risk, evidence, sources, extra, missing = [], assessmentStatus, fetchedAt, maxAge = 60, cache = 'MISS' } = {}) {
  const body = {
    ok: true,
    tool,
    city,
    geometry: { lat, lon },
    risk_level: risk ?? null,
    assessment_status: assessmentStatus || (risk == null ? 'insufficient' : 'rated'),
    missing,
    fetched_at: fetchedAt || nowIso(),
    evidence,
    stale: cache === 'STALE-ERROR',
    sources,
    as_of: evidence.as_of || nowIso(),
    disclaimer: DISCLAIMER
  };
  if (extra) Object.assign(body, extra);
  return json(body, 200, { maxAge, cache });
}

/* 上游失败：超时 504 / 熔断 503 / 其余 502；detail 不含密钥（fetcher 错误信息一律不带 URL） */
function upstreamFail(tool, err, sources) {
  const timedOut = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
  const status = timedOut ? 504 : (err && err.kind === 'breaker' ? 503 : 502);
  const detail = String((err && err.message) || err).slice(0, 160);
  return failContract(tool, {
    status,
    message: '数据源当前不可达' + (timedOut ? '（上游超时）' : ''),
    sources,
    detail
  });
}

/* ── 风险评估纯函数（__test 导出供单测） ── */
const RISK_RANK = { low: 0, moderate: 1, high: 2, severe: 3 };
function worstRisk(a, b) {
  if (a == null) return b == null ? null : b;
  if (b == null) return a;
  return RISK_RANK[a] >= RISK_RANK[b] ? a : b;
}

/* 高温：≥35 中 / ≥37 高 / ≥40 严重（中央气象台高温预警分级参考）；
   低温：≤0 中 / ≤-10 高 / ≤-20 严重；取当前温 / 今日最高 / 今日最低的最坏档 */
function assessHeat(currentC, tmaxC, tminC) {
  if (![currentC, tmaxC, tminC].some(Number.isFinite)) return null;
  let hot = null;
  for (const t of [currentC, tmaxC]) {
    if (!Number.isFinite(t)) continue;
    hot = worstRisk(hot, t >= 40 ? 'severe' : t >= 37 ? 'high' : t >= 35 ? 'moderate' : null);
  }
  let cold = null;
  for (const t of [tminC, currentC]) {
    if (!Number.isFinite(t)) continue;
    cold = worstRisk(cold, t <= -20 ? 'severe' : t <= -10 ? 'high' : t <= 0 ? 'moderate' : null);
  }
  return worstRisk(hot, cold) || 'low';
}

/* PM2.5（µg/m³，24h 口径参考 GB 3095-2012 一级 35 / 二级 75 与污染过程分级）：≤35 低 / ≤75 中 / ≤150 高 / >150 严重 */
function assessAir(pm25) {
  if (!Number.isFinite(pm25) || pm25 < 0) return null;
  if (pm25 > 150) return 'severe';
  if (pm25 > 75) return 'high';
  if (pm25 > 35) return 'moderate';
  return 'low';
}

/* 地震：震级 × 距离简化传导矩阵 */
function quakeRisk(mag, distKm) {
  if (!Number.isFinite(mag) || !Number.isFinite(distKm)) return null;
  if (mag >= 6.5 && distKm <= 150) return 'severe';
  if (mag >= 5.5 && distKm <= 200) return 'high';
  if (mag >= 4.5 && distKm <= 300) return 'moderate';
  return null;
}

/* 野火：最近过火周界距离 ≤20km 严重 / ≤50km 高 / ≤150km 中；50km 内热点 ≥20 严重 / ≥5 高；取最坏 */
function wildfireRisk(nearestPerimKm, hotspots) {
  let r = null;
  if (Number.isFinite(nearestPerimKm)) {
    r = worstRisk(r, nearestPerimKm <= 20 ? 'severe' : nearestPerimKm <= 50 ? 'high' : nearestPerimKm <= 150 ? 'moderate' : null);
  }
  if (Number.isFinite(hotspots)) {
    r = worstRisk(r, hotspots >= 20 ? 'severe' : hotspots >= 5 ? 'high' : null);
  }
  return r || 'low';
}

/* 热带气旋：TS+（热带风暴及以上）距离 ≤100km 严重 / ≤250km 高 / ≤500km 中；弱扰动（TD 及以下）同距离降一档 */
function cycloneRisk(distKm, tsPlus) {
  if (distKm <= 100) return tsPlus ? 'severe' : 'high';
  if (distKm <= 250) return tsPlus ? 'high' : 'moderate';
  if (distKm <= 500 && tsPlus) return 'moderate';
  return null;
}

/* GDACS 直接采信官方 alertlevel：Red 严重 / Orange 高 / Green 低 */
function gdacsRisk(alert) {
  if (alert === 'Red') return 'severe';
  if (alert === 'Orange') return 'high';
  if (alert === 'Green') return 'low';
  return null;
}

/* SDG 指标分级仅用于有权威阈值的指标：PM2.5 年均暴露按 WHO 2021（指导值 5 / 过渡目标 15、35 µg/m³） */
function bandPm25Who(v) {
  if (!Number.isFinite(v)) return null;
  if (v > 35) return 'severe';
  if (v > 15) return 'high';
  if (v > 5) return 'moderate';
  return 'low';
}

/* ══════════ 1. 极端温度 /api/climate/heat ══════════
   主源 Open-Meteo Forecast（当前温 + 今日最高/最低）；备源 7Timer! civillight（NUIST 托管，
   仅日最高/最低温，精度降级并在 threshold 文案标注）。10min 缓存。 */
const S_OM_FC = mkSource('open-meteo-forecast', 10 * 60_000);
const S_7T = mkSource('7timer-civillight', 30 * 60_000);
const HEAT_THRESHOLD = '高温：≥35℃ 中 / ≥37℃ 高 / ≥40℃ 严重（中央气象台高温预警分级参考）；低温：≤0℃ 中 / ≤-10℃ 高 / ≤-20℃ 严重';

async function fetchOmForecast(lat, lon, context) {
  const u = 'https://api.open-meteo.com/v1/forecast?latitude=' + lat + '&longitude=' + lon
    + '&current=temperature_2m,apparent_temperature,weather_code&daily=temperature_2m_max,temperature_2m_min&forecast_days=1&timezone=auto';
  const d = await fetchJson(u, context);
  const cur = d && d.current, day = d && d.daily;
  if (!cur || typeof cur.temperature_2m !== 'number' || !day || !Array.isArray(day.temperature_2m_max) || !day.temperature_2m_max.length) {
    throw new Error('bad forecast payload');
  }
  return {
    temp: cur.temperature_2m,
    apparent: numOrNull(cur.apparent_temperature),
    tmax: numOrNull(day.temperature_2m_max[0]),
    tmin: numOrNull(day.temperature_2m_min?.[0]),
    obsAt: upstreamTime(cur.time, numOrNull(d.utc_offset_seconds) ?? 0, context)
  };
}

async function fetchSevenTimer(lat, lon, context) {
  const u = 'https://www.7timer.info/bin/api.pl?lon=' + lon + '&lat=' + lat + '&product=civillight&output=json';
  const d = await fetchJson(u, context);
  const ds = d && Array.isArray(d.dataseries) ? d.dataseries : [];
  if (!ds.length) throw new Error('bad 7timer payload');
  const day = ds[0];
  const tmax = numOrNull(day.temp2m && day.temp2m.max);
  const tmin = numOrNull(day.temp2m && day.temp2m.min);
  if (tmax === null && tmin === null) throw new Error('bad 7timer temps');
  const s = String(day.date || '');
  if (!/^\d{8}$/.test(s)) throw new Error('missing 7Timer forecast date');
  const at = upstreamTime(s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 8) + 'T00:00:00Z', 0, context, true);
  return { tmax, tmin, at };
}

async function climateHeat(req, context) {
  const pt = resolvePoint(req);
  if (!pt) {
    return failContract('极端温度', { status: 400, error: 'invalid_params', message: '参数无效：需 city=<八城id> 或合法的 lat/lon', sources: srcList(['open-meteo-forecast']) });
  }
  try {
    const r = await S_OM_FC.get(context, pt.key, () => fetchOmForecast(pt.lat, pt.lon, context));
    /* 判级与 evidence.value 用同一取整值：下发精度即复算精度（前端 maReassess 同口径） */
    const cur10 = Math.round(r.data.temp * 10) / 10;
    return okContract('极端温度', {
      city: pt.city, lat: pt.lat, lon: pt.lon,
      risk: assessHeat(cur10, r.data.tmax, r.data.tmin),
      evidence: {
        value: cur10, unit: '℃', metric: 'current_temperature', threshold: HEAT_THRESHOLD,
        as_of: r.data.obsAt || sourceTime(r, context),
        tmax: r.data.tmax, tmin: r.data.tmin, apparent: r.data.apparent
      },
      fetchedAt: new Date(r.at).toISOString(), sources: srcList(['open-meteo-forecast']), maxAge: 600, cache: r.cache
    });
  } catch (err) {
    try {
      const fb = await S_7T.get(context, pt.key, () => fetchSevenTimer(pt.lat, pt.lon, context));
      return okContract('极端温度', {
        city: pt.city, lat: pt.lat, lon: pt.lon,
        risk: assessHeat(null, fb.data.tmax, fb.data.tmin),
        evidence: {
          value: fb.data.tmax, unit: '℃', metric: 'daily_max_temperature', forecast_date: fb.data.at.slice(0, 10),
          threshold: HEAT_THRESHOLD + '（主源不可达，改用备源 7Timer! 城市简报：仅日最高/最低温，无逐时实况）',
          as_of: fb.data.at, tmax: fb.data.tmax, tmin: fb.data.tmin
        },
        fetchedAt: new Date(fb.at).toISOString(), sources: srcList(['7timer-civillight']), maxAge: 600, cache: fb.cache
      });
    } catch (err2) {
      return upstreamFail('极端温度', err2.kind ? err2 : err, srcList(['open-meteo-forecast', '7timer-civillight']));
    }
  }
}

/* ══════════ 2. 空气质量 /api/climate/air ══════════
   主源 Open-Meteo Air Quality；备源 WAQI（需服务端 env CLIMATE_WAQI_TOKEN，未配置则仅主源）。30min 缓存。 */
const S_OM_AIR = mkSource('open-meteo-air-quality', 30 * 60_000);
const S_WAQI = mkSource('waqi-feed', 30 * 60_000);
const AIR_THRESHOLD = 'PM2.5（µg/m³）：≤35 低 / ≤75 中 / ≤150 高 / >150 严重（GB 3095-2012 24h 口径）';

async function fetchOmAir(lat, lon, context) {
  const u = 'https://air-quality-api.open-meteo.com/v1/air-quality?latitude=' + lat + '&longitude=' + lon
    + '&current=pm2_5,pm10,ozone,us_aqi&hourly=pm2_5&past_days=2&forecast_days=1&timezone=GMT';
  const d = await fetchJson(u, context);
  if (!d || typeof d !== 'object' || (!d.current && !d.hourly)) throw new Error('bad air payload');
  const cur = d.current || {};
  const offset = numOrNull(d.utc_offset_seconds) ?? 0;
  const observed = cur.time ? upstreamTime(cur.time, offset, context) : null;
  // A sample uses its own observation clock, so old fixtures remain reproducible.
  const anchor = context.dataMode === 'sample' ? Date.parse(observed || context.capturedAt) : context.now();
  if (!Number.isFinite(anchor)) throw new Error('missing air observation clock');
  const end = Math.floor(anchor / 3600_000) * 3600_000;
  const start = end - 24 * 3600_000;
  const times = d.hourly?.time || [];
  const values = d.hourly?.pm2_5 || [];
  if (!Array.isArray(times) || !Array.isArray(values)) throw new Error('bad hourly air payload');
  const hours = new Map();
  for (let i = 0; i < times.length; i++) {
    // Hourly arrays also contain forecasts. Only completed hourly slots enter the mean.
    const stamp = Date.parse(upstreamTime(times[i], offset, context, true));
    const value = numOrNull(values[i]);
    if (stamp >= start && stamp < end && stamp % 3600_000 === 0 && value !== null && value >= 0) {
      hours.set(stamp, value);
    }
  }
  const pm25 = hours.size === 24 ? [...hours.values()].reduce((sum, v) => sum + v, 0) / 24 : null;
  return {
    pm25: pm25 === null ? null : Math.round(pm25 * 10) / 10,
    current_pm25: numOrNull(cur.pm2_5),
    sample_count: hours.size, window_start: new Date(start).toISOString(),
    window_end: new Date(end).toISOString(), obsAt: new Date(end).toISOString(),
    pm10: numOrNull(cur.pm10), o3: numOrNull(cur.ozone), usAqi: numOrNull(cur.us_aqi)
  };
}

function waqiToken(context) {
  if (context.dataMode === 'sample') return '';
  const t = context.env('CLIMATE_WAQI_TOKEN').trim();
  return /^[A-Za-z0-9]{10,64}$/.test(t) ? t : '';
}

async function fetchWaqi(lat, lon, context) {
  /* token 仅进上游 URL，不进错误信息 / 日志 / 响应 */
  const u = 'https://api.waqi.info/feed/geo:' + lat + ';' + lon + '/?token=' + encodeURIComponent(waqiToken(context));
  const d = await fetchJson(u, context);
  if (!d || d.status !== 'ok' || !d.data) throw new Error('waqi status ' + ((d && d.status) || 'unknown'));
  const pm25Aqi = numOrNull(d.data.iaqi?.pm25?.v);
  const aqi = numOrNull(d.data.aqi);
  if (pm25Aqi === null && aqi === null) throw new Error('bad waqi payload');
  const t = d.data.time || {};
  const timestamp = t.iso || (t.v ? new Date(Number(t.v) * 1000).toISOString() : '');
  return { pm25Aqi, aqi, obsAt: upstreamTime(timestamp, 0, context) };
}

async function climateAir(req, context) {
  const pt = resolvePoint(req);
  if (!pt) {
    return failContract('空气质量', { status: 400, error: 'invalid_params', message: '参数无效：需 city=<八城id> 或合法的 lat/lon', sources: srcList(['open-meteo-air-quality']) });
  }
  try {
    const r = await S_OM_AIR.get(context, pt.key, () => fetchOmAir(pt.lat, pt.lon, context));
    return okContract('空气质量', {
      city: pt.city, lat: pt.lat, lon: pt.lon,
      risk: assessAir(r.data.pm25),
      missing: r.data.sample_count === 24 ? [] : ['PM2.5 最近完整 24 小时有效数据不足（' + r.data.sample_count + '/24）'],
      evidence: {
        value: r.data.pm25, unit: 'µg/m³', metric: 'pm25_24h_mean', threshold: AIR_THRESHOLD,
        window_start: r.data.window_start, window_end: r.data.window_end,
        sample_count: r.data.sample_count, expected_count: 24, current_pm25: r.data.current_pm25,
        as_of: r.data.obsAt || sourceTime(r, context),
        pm10: r.data.pm10, ozone: r.data.o3, us_aqi: r.data.usAqi
      },
      fetchedAt: new Date(r.at).toISOString(), sources: srcList(['open-meteo-air-quality']), maxAge: 1800, cache: r.cache
    });
  } catch (err) {
    if (!waqiToken(context)) {
      return upstreamFail('空气质量', err, srcList(['open-meteo-air-quality']));
    }
    try {
      const fb = await S_WAQI.get(context, pt.key, () => fetchWaqi(pt.lat, pt.lon, context));
      const usePm = fb.data.pm25Aqi !== null;
      const value = usePm ? fb.data.pm25Aqi : fb.data.aqi;
      return okContract('空气质量', {
        city: pt.city, lat: pt.lat, lon: pt.lon,
        risk: value < 0 ? null : value > 150 ? 'severe' : value > 100 ? 'high' : value > 50 ? 'moderate' : 'low',
        evidence: {
          value, unit: 'US AQI', metric: usePm ? 'pm25_aqi' : 'station_aqi',
          threshold: ('US AQI：≤50 低 / ≤100 中 / ≤150 高 / >150 严重（备源 WAQI 站点口径）')
            + '（主源不可达，改用备源 WAQI）',
          as_of: fb.data.obsAt || sourceTime(fb, context),
          station_aqi: fb.data.aqi
        },
        fetchedAt: new Date(fb.at).toISOString(), sources: srcList(['waqi-feed']), maxAge: 1800, cache: fb.cache
      });
    } catch (err2) {
      return upstreamFail('空气质量', err2.kind ? err2 : err, srcList(['open-meteo-air-quality', 'waqi-feed']));
    }
  }
}

/* ══════════ 3. 河流流量预报 /api/climate/flood ══════════
   GloFAS ensemble median describes the forecast distribution, not a historical baseline. */
const S_OM_FLOOD = mkSource('open-meteo-flood', 60 * 60_000);
const FLOOD_THRESHOLD = '尚无经验证的洪水分级基线；集合预报中位数仅描述预报成员分布';

async function fetchOmFlood(lat, lon, context) {
  const u = 'https://flood-api.open-meteo.com/v1/flood?latitude=' + lat + '&longitude=' + lon
    + '&daily=river_discharge,river_discharge_median&forecast_days=5';
  const d = await fetchJson(u, context);
  const day = d?.daily;
  if (!Array.isArray(day?.time) || !Array.isArray(day?.river_discharge)) throw new Error('bad flood payload');
  const forecast = day.time.map((date, i) => ({
    date, discharge: numOrNull(day.river_discharge[i]),
    ensemble_median: numOrNull(day.river_discharge_median?.[i])
  }));
  const valid = forecast.filter(row => row.discharge !== null && row.discharge >= 0);
  if (!valid.length) throw new Error('missing flood observations');
  return { forecast, peak: valid.reduce((a, b) => b.discharge > a.discharge ? b : a) };
}

async function climateFlood(req, context) {
  const pt = resolvePoint(req);
  if (!pt) return failContract('洪涝', { status: 400, error: 'invalid_params', message: '需合法 city 或 lat/lon' });
  try {
    const r = await S_OM_FLOOD.get(context, pt.key, () => fetchOmFlood(pt.lat, pt.lon, context));
    return okContract('洪涝', {
      city: pt.city, lat: pt.lat, lon: pt.lon, risk: null,
      missing: ['缺少经验证的洪水分级基线，当前仅提供河流流量预报'],
      evidence: {
        value: r.data.peak.discharge, unit: 'm³/s', metric: 'forecast_peak_discharge',
        threshold: FLOOD_THRESHOLD, as_of: sourceTime(r, context), time_kind: 'retrieved',
        date: r.data.peak.date, median: r.data.peak.ensemble_median,
        median_kind: 'forecast_ensemble', ratio: null, forecast: r.data.forecast
      },
      fetchedAt: new Date(r.at).toISOString(),
      sources: srcList(['open-meteo-flood']), maxAge: 3600, cache: r.cache
    });
  } catch (err) {
    return upstreamFail('洪涝', err, srcList(['open-meteo-flood']));
  }
}



/* ══════════ 4. 热带气旋 /api/climate/cyclones ══════════
   NOAA NHC（大西洋 / 东中太平洋）+ 中央气象台台风网（西太平洋，中国侧补充）合并。
   任一源可用即返回（覆盖缺口在 notes 说明）；30min 缓存。lat/lon 可缺省（全球视图）。 */
const S_NHC = mkSource('noaa-nhc', 30 * 60_000);
const S_NMC = mkSource('nmc-typhoon', 30 * 60_000);
const CYC_THRESHOLD = '距最近风暴中心：TS+ ≤100km 严重 / ≤250km 高 / ≤500km 中；弱扰动（TD 及以下）同距离降一档；无风暴为低';

const TC_ZH = {
  TD: '热带低压', TS: '热带风暴', STS: '强热带风暴', TY: '台风', STY: '强台风', SuperTY: '超强台风',
  HU: '飓风', MH: '强飓风', SD: '亚热带气旋', SS: '亚热带风暴', EX: '后热带气旋', ET: '温带气旋',
  DB: '扰动', LO: '低压区', WV: '东风波', IN: '内陆扰动'
};
function tcLabel(s) { return TC_ZH[s] || s || ''; }
function tcTsPlus(storm) {
  if (['TS', 'STS', 'TY', 'STY', 'SuperTY', 'HU', 'MH'].includes(storm.strength)) return true;
  return storm.wind_ms != null && storm.wind_ms >= 17.2;
}

async function fetchNhcStorms(context) {
  const d = await fetchJson('https://www.nhc.noaa.gov/CurrentStorms.json', context);
  const raw = d && (d.activeStorms || d.ActiveStorms);
  if (!Array.isArray(raw)) throw new Error('bad NHC payload');
  const storms = (Array.isArray(raw) ? raw : []).map((s) => {
    const lat = numOrNull(s.latitudeNumeric), lon = numOrNull(s.longitudeNumeric);
    if (lat === null || lon === null) throw new Error('missing NHC storm coordinates');
    const kt = numOrNull(s.intensity);
    return {
      source: 'noaa-nhc', id: String(s.id || ''), name: String(s.name || ''),
      strength: String(s.classification || ''), strength_zh: tcLabel(String(s.classification || '')),
      wind_ms: kt !== null ? Math.round(kt * 0.5144 * 10) / 10 : null, pressure: numOrNull(s.pressure),
      lat, lon, at: upstreamTime(s.lastUpdate, 0, context)
    };
  }).filter(Boolean);
  return storms;
}

async function fetchNmcActiveIds(context) {
  const text = await fetchText('https://typhoon.nmc.cn/weatherservice/typhoon/jsons/list_default', context);
  const j = parseJsonp(text);
  const list = j && j.typhoonList;
  if (!Array.isArray(list)) throw new Error('bad NMC list');
  return (Array.isArray(list) ? list : [])
    .filter((a) => Array.isArray(a) && a.length >= 8 && a[7] === 'start')
    .map((a) => String(a[0]));
}

async function fetchNmcStorm(id, context) {
  if (!/^\d+$/.test(String(id))) throw new Error('bad typhoon id');
  const text = await fetchText('https://typhoon.nmc.cn/weatherservice/typhoon/jsons/view_' + id, context);
  const j = parseJsonp(text);
  const t = j && j.typhoon;
  /* t=[id,英文名,中文名,编号,编号,年份,含义,状态,定位点数组]；
     定位点=[点id,时间串,epoch,强度,lon,lat,气压,风速m/s,…]，末位为最新定位 */
  if (!Array.isArray(t) || t.length < 9 || !Array.isArray(t[8]) || !t[8].length) throw new Error('bad typhoon payload');
  const p = t[8][t[8].length - 1];
  const lon = numOrNull(p[4]), lat = numOrNull(p[5]);
  if (lat === null || lon === null) throw new Error('bad typhoon point');
  const strength = String(p[3] || '');
  return {
    source: 'nmc-typhoon', id: String(t[0] || id), name: String(t[2] || t[1] || ''),
    strength, strength_zh: tcLabel(strength),
    wind_ms: numOrNull(p[7]), pressure: numOrNull(p[6]), lat, lon, at: upstreamTime(p[1], 8 * 3600, context)
  };
}

async function fetchNmcStorms(context) {
  const ids = await fetchNmcActiveIds(context);
  const settled = await Promise.allSettled(ids.slice(0, 6).map((id) => fetchNmcStorm(id, context)));
  const storms = settled.filter((x) => x.status === 'fulfilled').map((x) => x.value);
  if (!storms.length && ids.length) throw new Error('nmc typhoon views failed');
  return { storms, missing: settled.flatMap((r, i) => r.status === 'rejected' ? ['NMC 风暴详情缺失：' + ids[i]] : []) };
}

async function climateCyclones(req, context) {
  const requested = new URL(req.url).searchParams;
  const pt = resolvePointOptional(req);
  if (pt.lat === null && ['city', 'lat', 'lon'].some(key => requested.has(key))) {
    return failContract('区域风险', { status: 400, error: 'invalid_params', message: '城市或坐标无效' });
  }
  const results = await Promise.allSettled([
    S_NHC.get(context, 'storms', () => fetchNhcStorms(context)),
    S_NMC.get(context, 'merged', () => fetchNmcStorms(context))
  ]);
  const storms = [];
  let freshLabel = null;
  let fetchedAt = 0;
  let anyStale = false;
  const notes = [];
  const failed = [];
  const CYC_KEYS = ['noaa-nhc', 'nmc-typhoon'];
  for (const [i, r] of results.entries()) {
    if (r.status === 'fulfilled') {
      fetchedAt = Math.max(fetchedAt, r.value.at);
      const data = r.value.data;
      storms.push(...(i === 0 ? data : data.storms));
      if (i === 1) notes.push(...data.missing);
      if (r.value.cache === 'STALE-ERROR') anyStale = true;
      else if (!freshLabel) freshLabel = r.value.cache;
    } else {
      failed.push(CYC_KEYS[i]);
    }
  }
  const cacheLabel = anyStale ? 'STALE-ERROR' : (freshLabel || 'MISS');
  if (failed.length === CYC_KEYS.length) return upstreamFail('热带气旋', new Error('both cyclone sources failed'), srcList(CYC_KEYS));
  if (failed.includes('nmc-typhoon')) notes.push('中央气象台源暂不可达：西太平洋风暴可能缺失，仅剩 NOAA NHC（大西洋/东中太平洋覆盖）');
  if (failed.includes('noaa-nhc')) notes.push('NOAA NHC 源暂不可达：大西洋/东太平洋风暴可能缺失，仅剩中央气象台（西太平洋覆盖）');
  const coveredBasin = pt.lat !== null && pt.lat >= 0
    && ((pt.lon >= 100 && pt.lon <= 180) || (pt.lon >= -180 && pt.lon <= 0));
  if (!coveredBasin) notes.push('当前气旋源未覆盖全部目标海盆，无法给出完整区域评级');
  let risk = 'low';
  let nearest = null;
  const events = storms.map((s) => {
    const e = { ...s, dist_km: null };
    if (pt.lat !== null) {
      e.dist_km = Math.round(haversineKm(pt.lat, pt.lon, s.lat, s.lon) * 10) / 10;
      const lv = cycloneRisk(e.dist_km, tcTsPlus(s));
      risk = worstRisk(risk, lv);
      if (!nearest || e.dist_km < nearest.dist_km) nearest = e;
    }
    return e;
  });
  /* 全球视图（无定位）所有 dist_km 均为 null：Infinity-Infinity=NaN 会让排序结果不确定，用可相减的哨兵值 */
  events.sort((a, b) => (a.dist_km ?? Number.MAX_SAFE_INTEGER) - (b.dist_km ?? Number.MAX_SAFE_INTEGER));
  const ev = {
    threshold: CYC_THRESHOLD,
    as_of: (events[0] && events[0].at) || sourceTime({ at: fetchedAt }, context),
    time_kind: events.length ? 'event' : 'retrieved',
    count: events.length
  };
  if (pt.lat !== null) {
    ev.value = nearest ? nearest.dist_km : null;
    ev.unit = 'km';
    ev.nearest = nearest ? { name: nearest.name, strength: nearest.strength_zh || nearest.strength, dist_km: nearest.dist_km, wind_ms: nearest.wind_ms != null ? nearest.wind_ms : null } : null;
  } else {
    ev.value = events.length;
    ev.unit = '个';
    ev.threshold += '；全球视图仅统计不分级';
  }
  return okContract('热带气旋', {
    city: pt.city, lat: pt.lat, lon: pt.lon, risk: notes.length || pt.lat === null ? null : risk,
    evidence: ev, sources: srcList(CYC_KEYS.filter((k) => !failed.includes(k))),
    missing: notes, fetchedAt: new Date(fetchedAt).toISOString(),
    extra: { events: events.slice(0, 30), ...(notes.length ? { notes } : {}) },
    maxAge: 1800, cache: cacheLabel
  });
}

/* ══════════ 5. 地震 /api/climate/earthquakes ══════════
   USGS FDSN 事件查询（radius/starttime/minmagnitude=2.5）。5min 缓存。lat/lon 必填。
   注：中国地震台网速报（news.ceic.ac.cn）因证书过期（实测 2026-10-05）未接入，见 DATA_SOURCES.md 第七节。 */
const S_USGS = mkSource('usgs-fdsn', 5 * 60_000);
const QUAKE_THRESHOLD = '震级×距离矩阵：M≥6.5 且 ≤150km 严重 / M≥5.5 且 ≤200km 高 / M≥4.5 且 ≤300km 中；其余为低';

async function fetchUsgs(lat, lon, radiusKm, days, context) {
  const start = new Date(context.now() - days * 86400_000).toISOString().slice(0, 10);
  const u = 'https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&latitude=' + lat + '&longitude=' + lon
    + '&maxradiuskm=' + radiusKm + '&starttime=' + start + '&minmagnitude=2.5&orderby=magnitude';
  const d = await fetchJson(u, context);
  if (!d || !Array.isArray(d.features) || d.error) throw new Error('bad feature collection');
  const feats = d.features;
  const missing = feats.length > 50 ? ['地震事件超过 50 条处理上限，评估不完整'] : [];
  const events = feats.slice(0, 50).map((f) => {
    const c = f && f.geometry && f.geometry.coordinates;
    return {
      id: String((f && f.id) || ''),
      mag: numOrNull(f && f.properties && f.properties.mag),
      place: String((f && f.properties && f.properties.place) || ''),
      at: f?.properties?.time != null ? upstreamTime(new Date(f.properties.time).toISOString(), 0, context) : '',
      lon: numOrNull(c && c[0]), lat: numOrNull(c && c[1]), depth_km: numOrNull(c && c[2]),
      url: String((f && f.properties && f.properties.url) || '')
    };
  });
  if (events.some(e => e.lat === null || e.lon === null || Math.abs(e.lat) > 90 || Math.abs(e.lon) > 180)) missing.push('地震事件缺少有效位置，无法判断城市距离');
  if (events.some(e => e.mag === null)) missing.push('地震事件缺少有效震级，无法完整评级');
  if (events.some(e => !e.at)) missing.push('地震事件缺少发生时间，无法确认查询时间范围');
  return { events, missing };
}

async function climateQuakes(req, context) {
  const pt = resolvePoint(req);
  if (!pt) {
    return failContract('地震', { status: 400, error: 'invalid_params', message: '参数无效：需 city=<八城id> 或合法的 lat/lon', sources: srcList(['usgs-fdsn']) });
  }
  const params = new URL(req.url).searchParams;
  const radius = qNum(params, 'radius', 300, 50, 1000);
  const days = qNum(params, 'days', 7, 1, 30);
  if (!Number.isFinite(radius) || !Number.isFinite(days)) {
    return failContract('地震', { status: 400, error: 'invalid_params', message: '参数无效：radius 取 50-1000（km），days 取 1-30', sources: srcList(['usgs-fdsn']) });
  }
  try {
    const r = await S_USGS.get(context, pt.key + ':' + radius + ':' + days, () => fetchUsgs(pt.lat, pt.lon, radius, days, context));
    let risk = 'low';
    let maxMag = null;
    let nearest = null;
    const events = r.data.events.map((e) => {
      if (e.lat === null || e.lon === null || Math.abs(e.lat) > 90 || Math.abs(e.lon) > 180) return { ...e, dist_km: null };
      const dist = haversineKm(pt.lat, pt.lon, e.lat, e.lon);
      const item = { ...e, dist_km: Math.round(dist * 10) / 10 };
      risk = worstRisk(risk, quakeRisk(item.mag, dist));
      if (maxMag === null || (item.mag !== null && item.mag > maxMag)) maxMag = item.mag;
      if (!nearest || dist < nearest.dist) nearest = { item, dist };
      return item;
    });
    return okContract('地震', {
      city: pt.city, lat: pt.lat, lon: pt.lon, risk: r.data.missing.length ? null : risk,
      missing: r.data.missing,
      evidence: {
        value: maxMag, unit: 'M', threshold: QUAKE_THRESHOLD,
        as_of: sourceTime(r, context), time_kind: 'retrieved',
        count: events.length, nearest_km: nearest ? Math.round(nearest.dist * 10) / 10 : null,
        radius_km: radius, days
      },
      fetchedAt: new Date(r.at).toISOString(), sources: srcList(['usgs-fdsn']),
      /* 下发全量判级基线（fetch 上限 50）：前端阈值复算只见下发事件，截断会误降级 */
      extra: { events: events.slice(0, 50) },
      maxAge: 300, cache: r.cache
    });
  } catch (err) {
    return upstreamFail('地震', err, srcList(['usgs-fdsn']));
  }
}

/* ══════════ 6. 野火 /api/climate/wildfire ══════════
   主源 NIFC WFIGS 当前过火周界（美国境内，免密钥）；子源 NASA FIRMS 热点（服务端 env CLIMATE_FIRMS_MAP_KEY，
   未配置则整体跳过并注明）。lat/lon 必填。周界 10min / 热点 30min 缓存。 */
const S_WFIGS = mkSource('nifc-wfigs', 10 * 60_000);
const S_FIRMS = mkSource('nasa-firms', 30 * 60_000);
const FIRE_THRESHOLD = '周界：最近 ≤20km 严重 / ≤50km 高 / ≤150km 中；热点：50km 内 ≥20 处严重 / ≥5 处高；取最坏，无则低';

/* 点到 GeoJSON 面/点几何的最近距离（顶点采样上限防大 polygon 卡 CPU） */
function pointGeomDistanceKm(geom, lat, lon, capVerts = 2000) {
  if (!geom || !Array.isArray(geom.coordinates)) return null;
  let best = null;
  let n = 0;
  const consider = (la, lo) => {
    if (!Number.isFinite(la) || !Number.isFinite(lo)) return;
    const d = haversineKm(lat, lon, la, lo);
    if (best === null || d < best) best = d;
  };
  const walk = (coords) => {
    if (n > capVerts) return;
    if (typeof coords[0] === 'number') { n += 1; consider(coords[1], coords[0]); return; }
    for (const c of coords) {
      if (n > capVerts) break;
      walk(c);
    }
  };
  if (geom.type === 'Polygon' || geom.type === 'MultiPolygon') walk(geom.coordinates);
  else if (geom.type === 'Point') { n = 1; consider(geom.coordinates[1], geom.coordinates[0]); }
  return best;
}

async function fetchWfigsNear(lat, lon, context) {
  const half = 2; /* ±2°（约 220km 纬向）查询窗口 */
  const u = new URL('https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/WFIGS_Interagency_Perimeters_Current/FeatureServer/0/query');
  u.searchParams.set('f', 'geojson');
  u.searchParams.set('where', '1=1');
  u.searchParams.set('geometry', `${lon - half},${lat - half},${lon + half},${lat + half}`);
  u.searchParams.set('geometryType', 'esriGeometryEnvelope');
  u.searchParams.set('inSR', '4326');
  u.searchParams.set('spatialRel', 'esriSpatialRelIntersects');
  u.searchParams.set('outFields', 'poly_IncidentName,attr_IncidentName,poly_GISAcres,attr_PercentContained');
  u.searchParams.set('outSR', '4326');
  u.searchParams.set('maxAllowableOffset', '0.01');
  u.searchParams.set('resultRecordCount', '2000');
  const d = await fetchJson(u, context); /* 继承统一 30s 超时（原 10s 显式覆盖已归一到 CLIMATE_TIMEOUT_MS） */
  if (!d || !Array.isArray(d.features) || d.error) throw new Error('bad feature collection');
  const feats = d.features;
  const fires = [];
  for (const f of feats) {
    const p = (f && f.properties) || {};
    const dist = pointGeomDistanceKm(f && f.geometry, lat, lon);
    if (dist === null) continue;
    fires.push({
      name: p.attr_IncidentName || p.poly_IncidentName || '未命名火情',
      acres: numOrNull(p.poly_GISAcres), pct: numOrNull(p.attr_PercentContained),
      dist_km: Math.round(dist * 10) / 10
    });
  }
  fires.sort((a, b) => a.dist_km - b.dist_km);
  return { nearest: fires.length ? fires[0] : null, fires: fires.slice(0, 10), count: fires.length };
}

function firmsKey(context) {
  if (context.dataMode === 'sample') return '';
  const k = context.env('CLIMATE_FIRMS_MAP_KEY').trim();
  return /^[A-Za-z0-9]{10,64}$/.test(k) ? k : '';
}

async function fetchFirmsNear(lat, lon, radiusKm, context) {
  /* 密钥仅进上游 URL；错误信息绝不回带 URL（防密钥泄漏进响应/日志） */
  const latSpan = radiusKm / 110.5;
  const lonSpan = radiusKm / (110.5 * Math.max(0.01, Math.cos(lat * Math.PI / 180)));
  const area = [Math.max(-180, lon - lonSpan), Math.max(-90, lat - latSpan),
    Math.min(180, lon + lonSpan), Math.min(90, lat + latSpan)].map(v => v.toFixed(4)).join(',');
  const u = 'https://firms.modaps.eosdis.nasa.gov/api/area/csv/' + firmsKey(context) + '/VIIRS_SNPP_NRT/' + area + '/1';
  const text = await fetchText(u, context); /* 继承统一 30s 超时（原 10s 显式覆盖已归一到 CLIMATE_TIMEOUT_MS） */
  if (/invalid\s*map[_\s]?key/i.test(text)) throw new Error('invalid FIRMS MAP_KEY (server env)');
  const lines = text.trim().split(/\r?\n/);
  const columns = lines[0].split(',').map(value => value.trim());
  const latitudeColumn = columns.indexOf('latitude'), longitudeColumn = columns.indexOf('longitude');
  const frpColumn = columns.indexOf('frp');
  if (latitudeColumn < 0 || longitudeColumn < 0) throw new Error('bad FIRMS CSV');
  let count = 0;
  let maxFrp = null;
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',');
    const la = numOrNull(cols[latitudeColumn]), lo = numOrNull(cols[longitudeColumn]);
    if (!Number.isFinite(la) || !Number.isFinite(lo) || Math.abs(la) > 90 || Math.abs(lo) > 180) throw new Error('bad FIRMS coordinates');
    if (haversineKm(lat, lon, la, lo) > radiusKm) continue;
    count += 1;
    const frp = numOrNull(cols[frpColumn]);
    if (Number.isFinite(frp) && (maxFrp === null || frp > maxFrp)) maxFrp = frp;
  }
  return { count, max_frp: maxFrp, radius_km: radiusKm };
}

async function climateWildfire(req, context) {
  const pt = resolvePoint(req);
  if (!pt) {
    return failContract('野火', { status: 400, error: 'invalid_params', message: '参数无效：需 city=<八城id> 或合法的 lat/lon', sources: srcList(['nifc-wfigs']) });
  }
  const params = new URL(req.url).searchParams;
  const radius = qNum(params, 'radius', 100, 20, 300);
  if (!Number.isFinite(radius)) {
    return failContract('野火', { status: 400, error: 'invalid_params', message: '参数无效：radius 取 20-300（km）', sources: srcList(['nifc-wfigs']) });
  }
  // The legacy sample contains one shared bounding box for the eight registered
  // locations. Other points must not silently inherit its (usually empty) result.
  if (context.dataMode === 'sample' && !pt.city) {
    return failContract('野火', { status: 503, detail: 'offline-sample-missing', sources: srcList(['nifc-wfigs']) });
  }
  const firmsOn = !!firmsKey(context);
  const [wfigs, firms] = await Promise.allSettled([
    S_WFIGS.get(context, pt.key, () => fetchWfigsNear(pt.lat, pt.lon, context)),
    firmsOn ? S_FIRMS.get(context, pt.key + ':' + Math.min(radius, 50), () => fetchFirmsNear(pt.lat, pt.lon, Math.min(radius, 50), context)) : Promise.resolve(null)
  ]);
  const wfigsData = wfigs.status === 'fulfilled' ? wfigs.value : null;
  const firmsData = firms.status === 'fulfilled' ? firms.value : null;
  if (!wfigsData && !firmsData) {
    const err = wfigs.status === 'rejected' ? wfigs.reason : firms.reason;
    return upstreamFail('野火', err, firmsOn ? srcList(['nifc-wfigs', 'nasa-firms']) : srcList(['nifc-wfigs']));
  }
  const nearestKm = wfigsData && wfigsData.data.nearest ? wfigsData.data.nearest.dist_km : null;
  const hotspots = firmsData && firmsData.data ? firmsData.data.count : null;
  /* 任一参与子源为 stale 即整体标 STALE-ERROR（响应体 stale:true，不冒充实时） */
  const anyStale = (wfigsData && wfigsData.cache === 'STALE-ERROR') || (firmsData && firmsData.cache === 'STALE-ERROR');
  const freshLabel = wfigsData && wfigsData.cache !== 'STALE-ERROR' ? wfigsData.cache
    : (firmsData && firmsData.cache !== 'STALE-ERROR' ? firmsData.cache : null);
  const cacheLabel = anyStale ? 'STALE-ERROR' : (freshLabel || 'MISS');
  const evidence = {
    value: nearestKm, unit: 'km（最近周界）', threshold: FIRE_THRESHOLD,
    as_of: wfigsData ? sourceTime(wfigsData, context) : sourceTime(firmsData, context), time_kind: 'retrieved',
    fires: wfigsData ? wfigsData.data.fires : [],
    perimeter_count: wfigsData ? wfigsData.data.count : null
  };
  if (firmsData && firmsData.data) {
    evidence.hotspots_50km = firmsData.data.count;
    evidence.hotspot_max_frp = firmsData.data.max_frp;
  }
  if (!firmsOn) evidence.notes = '未配置服务端密钥 CLIMATE_FIRMS_MAP_KEY，FIRMS 热点子源未参与评估';
  else if (!firmsData) evidence.notes = 'FIRMS 热点源本次不可达，仅周界数据参与评估';
  const missing = [];
  if (evidence.notes) missing.push(evidence.notes);
  if (!wfigsData) missing.push('WFIGS 周界数据源不可达');
  if (!firmsData && nearestKm === null) missing.push('WFIGS 为美国周界数据，空结果不能证明目标区域低风险');
  if (radius < 50 && firmsData) missing.push('热点查询半径小于 50km，无法使用 50km 阈值');
  const polarGap = Math.abs(pt.lat) > 85 || Math.abs(pt.lon) > 179;
  if (firmsData && polarGap) missing.push('热点查询跨越极区或日期变更线，覆盖不完整');
  evidence.hotspot_radius_km = firmsData ? Math.min(radius, 50) : null;
  const hasAssessment = (firmsData && radius >= 50 && !polarGap) || nearestKm !== null;
  const srcKeys = [];
  if (wfigsData) srcKeys.push('nifc-wfigs');
  if (firmsData) srcKeys.push('nasa-firms');
  return okContract('野火', {
    city: pt.city, lat: pt.lat, lon: pt.lon,
    risk: hasAssessment ? wildfireRisk(nearestKm, hotspots) : null,
    missing,
    fetchedAt: new Date(Math.max(wfigsData?.at || 0, firmsData?.at || 0)).toISOString(),
    evidence, sources: srcList(srcKeys), maxAge: 600, cache: cacheLabel
  });
}

/* ══════════ 7. 灾害事件聚合 /api/climate/disasters ══════════
   GDACS geteventlist（每类一个 eventtype 并发拉取合并：EQ/TC/FL/WF/DR/VO）。
   15min 缓存。lat/lon 可缺省（全球视图）。 */
const S_GDACS = mkSource('gdacs', 15 * 60_000);
const GDACS_TYPES = ['EQ', 'TC', 'FL', 'WF', 'DR', 'VO'];
const GDACS_THRESHOLD = 'GDACS 官方 alertlevel：Red 严重 / Orange 高 / Green 低；按查询半径内事件取最坏';

async function fetchGdacsAll(context) {
  const settled = await Promise.allSettled(GDACS_TYPES.map((t) =>
    fetchJson('https://www.gdacs.org/gdacsapi/api/events/geteventlist/MAP?eventtype=' + t, context)));
  const events = [];
  let okN = 0;
  let lastErr = null;
  const missing = [];
  for (let i = 0; i < settled.length; i++) {
    const r = settled[i];
    if (r.status !== 'fulfilled' || !Array.isArray(r.value?.features)) {
      lastErr = r.reason || new Error('bad GDACS payload');
      missing.push('GDACS ' + GDACS_TYPES[i] + ' 数据不可用');
      continue;
    }
    okN += 1;
    const feats = r.value && Array.isArray(r.value.features) ? r.value.features : [];
    const grouped = new Map();
    for (const f of feats) {
      const p = (f && f.properties) || {};
      const c = f && f.geometry && f.geometry.type === 'Point' ? f.geometry.coordinates : null;
      const lat = numOrNull(c && c[1]), lon = numOrNull(c && c[0]);
      const located = lat !== null && lon !== null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
      const key = String(p.eventtype || GDACS_TYPES[i]) + ':' + p.eventid + ':' + p.episodeid;
      // MAP includes multiple polygons and track points for the same event.
      const previous = grouped.get(key);
      if (previous && (!located || (previous.lat !== null && p.Class !== 'Point_Centroid'))) continue;
      grouped.set(key, {
        id: String(p.eventid || '') + ':' + String(p.episodeid || ''),
        type: String(p.eventtype || GDACS_TYPES[i]),
        name: String(p.eventname || p.name || ''),
        alert: String(p.alertlevel || ''),
        country: String(p.country || p.iso3 || ''),
        lat: located ? lat : null, lon: located ? lon : null,
        at: p.fromdate ? upstreamTime(String(p.fromdate), 0, context) : '',
        severity: (p.severitydata && p.severitydata.severitytext) || '',
        url: typeof p.url === 'string' ? p.url : String(p.url?.report || '')
      });
    }
    for (const event of grouped.values()) {
      if (event.lat === null) missing.push('GDACS ' + event.type + ' 事件 ' + event.id + ' 缺少有效位置，无法判断城市距离');
      if (!['green', 'orange', 'red'].includes(event.alert.toLowerCase())) missing.push('GDACS ' + event.type + ' 事件 ' + event.id + ' 缺少有效预警级别');
      events.push(event);
    }
  }
  if (!okN) throw (lastErr || new Error('gdacs all types failed'));
  return { events, missing };
}

async function climateDisasters(req, context) {
  const requested = new URL(req.url).searchParams;
  const pt = resolvePointOptional(req);
  if (pt.lat === null && ['city', 'lat', 'lon'].some(key => requested.has(key))) {
    return failContract('区域风险', { status: 400, error: 'invalid_params', message: '城市或坐标无效' });
  }
  const params = new URL(req.url).searchParams;
  const radius = qNum(params, 'radius', 500, 50, 2000);
  if (!Number.isFinite(radius)) {
    return failContract('灾害事件', { status: 400, error: 'invalid_params', message: '参数无效：radius 取 50-2000（km）', sources: srcList(['gdacs']) });
  }
  try {
    const r = await S_GDACS.get(context, 'all', () => fetchGdacsAll(context));
    let risk = 'low';
    let nearest = null;
    const events = [];
    for (const e of r.data.events) {
      const item = { ...e };
      if (pt.lat !== null && (e.lat === null || e.lon === null)) continue;
      if (pt.lat !== null && e.lat !== null && e.lon !== null) {
        item.dist_km = Math.round(haversineKm(pt.lat, pt.lon, e.lat, e.lon) * 10) / 10;
        if (item.dist_km > radius) continue;
        risk = worstRisk(risk, gdacsRisk(e.alert));
        if (!nearest || item.dist_km < nearest.dist_km) nearest = item;
      }
      events.push(item);
    }
    const inRadius = pt.lat !== null;
    return okContract('灾害事件', {
      city: pt.city, lat: pt.lat, lon: pt.lon, risk: r.data.missing.length || !inRadius ? null : risk,
      evidence: {
        value: inRadius ? events.filter((e) => e.dist_km != null).length : events.length,
        unit: '个', threshold: GDACS_THRESHOLD,
        as_of: sourceTime(r, context), time_kind: 'retrieved',
        count_global: r.data.events.length,
        nearest_km: nearest ? nearest.dist_km : null,
        radius_km: inRadius ? radius : null
      },
      missing: r.data.missing,
      fetchedAt: new Date(r.at).toISOString(),
      sources: srcList(['gdacs']),
      extra: { events: events.slice(0, 50) },
      maxAge: 900, cache: r.cache
    });
  } catch (err) {
    return upstreamFail('灾害事件', err, srcList(['gdacs']));
  }
}

/* ══════════ 8. SDG 指标 /api/climate/sdg ══════════
   本地版本化快照（work/fetch-climate-data.mjs 构建期下载 World Bank + UN Stats 落盘 data/climate/），
   运行时零上游依赖——离线或境外网络故障不影响本工具。快照内容经 snapshotProvider 注入。 */
const SDG_MISSING_SOURCES = [{
  name: '本地 SDG 快照（World Bank Open Data / UN Stats SDG API 构建期下载）',
  license: 'CC BY 4.0（World Bank）/ 联合国开放数据（UN Stats）',
  url: 'https://datacatalog.worldbank.org/'
}];
const SDG_THRESHOLD_NOTE = '仅对有权威阈值的指标分级（PM2.5 年均暴露：WHO 2021 指导值 5 / 过渡目标 15、35 µg/m³），其余为背景指标不分级';
/* SDG 官方指标编号映射（2026-10-06 叙事改造增量，纯加字段不改既有契约）：
   仅标注有权威对应关系的指标（UN SDG 指标元数据），无对应者 ref 留空作背景口径；
   un_sdgs（UN Stats 13.1.1 / 11.5.1 灾害系列）自快照透出为 evidence.un。
   所有指标均为国家层面数据，前端须以「国家层面」标签呈现，不得冒充城市数据。 */
const SDG_REFS = {
  'EN.GHG.ALL.MT.CE.AR5': '13.2.2',   /* 温室气体总排放（SDG 13.2.2 相关口径：现行官方定义为人均 GHG 排放量） */
  'EN.GHG.CO2.PC.CE.AR5': '13.2.2',   /* CO₂ 人均排放（13.2.2 相关口径） */
  'EN.ATM.PM25.MC.M3': '3.9.1',       /* PM2.5 年均暴露（SDG 3.9.1 相关口径：3.9.1 本体为空气污染归因死亡率，PM2.5 暴露为其输入指标；交叉） */
  'EG.FEC.RNEW.ZS': '7.2.1'           /* 可再生能源占比 = SDG 7.2.1 官方指标（转型背景） */
};

async function climateSdg(req, snapshotProvider) {
  const params = new URL(req.url).searchParams;
  const key = (params.get('country') || '').trim();
  if (!key) {
    return failContract('SDG 指标', { status: 400, error: 'invalid_params', message: '参数无效：需 country=<ISO3 / ISO2 / 中文或英文国名>，如 country=CHN 或 country=中国', sources: SDG_MISSING_SOURCES });
  }
  let snap;
  try {
    snap = await snapshotProvider();
  } catch {
    snap = null;
  }
  if (!snap || !Array.isArray(snap.countries) || !snap.countries.length) {
    return failContract('SDG 指标', {
      status: 503, error: 'snapshot_missing',
      message: 'SDG 本地快照缺失或为空：请先运行 node work/fetch-climate-data.mjs 生成 data/climate/sdg-indicators-v1.json',
      sources: SDG_MISSING_SOURCES
    });
  }
  const sources = Array.isArray(snap.sources) && snap.sources.length ? snap.sources : SDG_MISSING_SOURCES;
  const up = key.toUpperCase();
  const c = snap.countries.find((x) => !x ? false :
    x.iso3 === up || String(x.iso2 || '').toUpperCase() === up
    || (x.name_zh && x.name_zh === key)
    || (x.name_en && String(x.name_en).toLowerCase() === key.toLowerCase()));
  if (!c) {
    return failContract('SDG 指标', { status: 400, error: 'unknown_country', message: '未在国家索引中找到「' + key + '」：请使用 ISO3（如 CHN）、ISO2、中文或英文国名', sources });
  }
  const indicators = (snap.indicators_meta || []).map((m) => {
    const row = (c.indicators || {})[m.code];
    const has = row && Number.isFinite(row.value);
    return {
      code: m.code, name_zh: m.name_zh, unit: m.unit, provider: m.provider || '',
      value: has ? row.value : null, year: has ? row.year : null,
      ref: SDG_REFS[m.code] || '', level: 'national',
      risk: m.code === 'EN.ATM.PM25.MC.M3' && has ? bandPm25Who(row.value) : null
    };
  });
  /* UN Stats 灾害系列（13.1.1 / 11.5.1，按国别 best-effort）：best effort 录入，缺测国家自然为空 */
  const un = (Array.isArray(c.un_sdgs) ? c.un_sdgs : []).map((u) => ({
    series: u.series || '', name_zh: u.name_zh || '', unit: u.unit || '',
    indicator: u.indicator || '', year: Number.isFinite(u.year) ? u.year : null,
    value: Number.isFinite(u.value) ? u.value : null
  }));
  return okContract('SDG 指标', {
    city: c.name_zh || c.name_en, lat: null, lon: null,
    risk: null, assessmentStatus: 'background',
    evidence: {
      value: null, unit: '', threshold: SDG_THRESHOLD_NOTE,
      as_of: snap.generated_at || nowIso(),
      indicators, un, snapshot_version: snap.version || ''
    },
    sources, maxAge: 3600, cache: 'HIT',
    extra: { country: { iso3: c.iso3, iso2: c.iso2 || '', name_en: c.name_en || '' } }
  });
}

/* ══════════ 9. 源健康面板 /api/climate/status ══════════
   只读内存熔断状态与快照版本（不发上游请求）。健康路由，不承担 risk_level 语义。 */
async function climateStatus(snapshotProvider, context) {
  let snapshotInfo = null;
  try {
    const snap = await snapshotProvider();
    if (snap) snapshotInfo = { version: snap.version || '', generated_at: snap.generated_at || '', countries: Array.isArray(snap.countries) ? snap.countries.length : 0 };
  } catch { snapshotInfo = { version: '', generated_at: '', countries: 0, note: '快照缺失：node work/fetch-climate-data.mjs' }; }
  const rows = [...SOURCES.values()].map((s) => ({
    key: s.key,
    name: s.meta.name,
    state: context.now() < s.partition(context).state.openUntil ? 'open' : (s.partition(context).state.fails > 0 ? 'degraded' : 'ok'),
    fails: s.partition(context).state.fails,
    open_until: s.partition(context).state.openUntil ? new Date(s.partition(context).state.openUntil).toISOString() : null,
    last_ok_at: s.partition(context).state.lastOkAt ? new Date(s.partition(context).state.lastOkAt).toISOString() : null,
    last_err_at: s.partition(context).state.lastErrAt ? new Date(s.partition(context).state.lastErrAt).toISOString() : null,
    last_err: s.partition(context).state.lastErr || null,
    cache_entries: s.partition(context).cache.size
  }));
  return json({
    ok: true, tool: '气候工具箱状态', snapshot: snapshotInfo,
    breaker: { fail_threshold: BREAK_FAILS, open_ms: BREAK_OPEN_MS, timeout_ms: CLIMATE_TIMEOUT_MS },
    as_of: nowIso(), disclaimer: DISCLAIMER, sources: rows
  }, 200, { maxAge: 0, cache: 'HIT' });
}

/* ── 路由分发（serve.mjs 与 Deno index.ts 共用入口）──
   方法守卫（OPTIONS 预检 204 / 非 GET 405）统一在分发器做，各 handler 无需重复检查 */
export async function handleClimateRoute(req, snapshotProvider = async () => null, context = LIVE_CONTEXT) {
  const response = await dispatchClimate(req, snapshotProvider, context);
  if (response.status === 204) return response;
  const body = await response.json();
  const background = body.assessment_status === 'background';
  const dataMode = background ? 'snapshot' : context.dataMode;
  body.data_mode = dataMode;
  body.sample = dataMode === 'sample';
  body.missing ||= [];
  body.fetched_at ||= new Date(context.now()).toISOString();
  if (body.sample) body.captured_at = context.capturedAt;
  const headers = new Headers(response.headers);
  headers.set('x-ge-data-mode', dataMode);
  // A header-selected sample must never enter a shared/browser live cache.
  headers.append('Vary', 'x-ge-mode');
  if (body.sample) headers.set('Cache-Control', 'no-store');
  return new Response(JSON.stringify(body), { status: response.status, headers });
}

async function dispatchClimate(req, snapshotProvider, context) {
  const pre = optionsOr405(req);
  if (pre) return pre;
  let pathname = '';
  try { pathname = new URL(req.url).pathname; } catch { /* 落到 404 */ }
  /* 挂载点无关：本地 /api/climate/* 与 Edge /functions/v1/climate/* 均取工具名尾段 */
  const sm = pathname.match(/\/climate\/([a-z]+)\/?$/);
  const sub = sm ? sm[1] : '';
  switch (sub) {
    case 'heat': return climateHeat(req, context);
    case 'air': return climateAir(req, context);
    case 'flood': return climateFlood(req, context);
    case 'cyclones': return climateCyclones(req, context);
    case 'earthquakes': return climateQuakes(req, context);
    case 'wildfire': return climateWildfire(req, context);
    case 'disasters': return climateDisasters(req, context);
    case 'sdg': return climateSdg(req, snapshotProvider);
    case 'status': return climateStatus(snapshotProvider, context);
    default:
      return failContract('气候风险工具箱', {
        status: 404, error: 'unknown_tool', cache: 'ERROR',
        message: '未知工具「' + sub + '」：可用 heat / air / flood / cyclones / earthquakes / wildfire / disasters / sdg / status'
      });
  }
}

/* ── 单测出口（work/check-climate.mjs 使用；不承担业务语义） ── */
export const __test = {
  DISCLAIMER, CLIMATE_TIMEOUT_MS,
  CLIMATE_CITIES, SRC_META,
  haversineKm, parseJsonp, numOrNull, worstRisk,
  assessHeat, assessAir, quakeRisk, wildfireRisk, cycloneRisk, gdacsRisk, bandPm25Who,
  resolvePoint, upstreamTime
};
