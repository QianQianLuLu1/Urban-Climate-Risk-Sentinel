/* 本地开发服务器：静态托管本目录 + /api/weather 天气代理（与线上 Edge Function 共用同一套 core.mjs）。
   用法：node serve.mjs                 →  http://localhost:8787 （需 Node 18+，在线模式）
         node serve.mjs --offline      →  离线演示模式（data/samples/ 冻结样例，零外联）
   健康出口：GET /api/health（online|mock，容器健康检查与前端离线横幅共用） */
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { handleWeather } from './supabase/functions/weather/core.mjs';
import { handleRates } from './supabase/functions/rates/core.mjs';
import { handleClimateRoute, createClimateContext } from './supabase/functions/climate/core.mjs';
import { handleLlmRoute } from './supabase/functions/llm/core.mjs';
import { createSampleReplay } from './supabase/functions/shared/samples.mjs';

const ROOT = fileURLToPath(new URL('.', import.meta.url));

/* .env 加载（可选）：仅填充 process.env 尚未定义的变量；注释行/空行跳过，值不写日志。
   GE_NO_ENV=1 跳过加载（自测钩子，check-llm 集成用它保证零密钥确定性）。
   密钥模型见 .env.example——气候风险工具箱的服务端密钥（CLIMATE_FIRMS_MAP_KEY / CLIMATE_WAQI_TOKEN）
   只从环境变量读取，不提供「用户自行填 key」的绕过入口；无 .env 即默认零密钥启动。 */
try {
  if (process.env.GE_NO_ENV !== '1') {
    const envText = readFileSync(join(ROOT, '.env'), 'utf8').replace(/^\uFEFF/, '');
    for (const raw of envText.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const k = line.slice(0, eq).trim();
      let v = line.slice(eq + 1).trim();
      const quoted = (v.startsWith('"') && v.endsWith('"') && v.length >= 2) || (v.startsWith("'") && v.endsWith("'") && v.length >= 2);
      if (quoted) v = v.slice(1, -1);
      else v = v.replace(/\s+#.*$/, ''); /* 非引号值去掉行内注释 */
      /* 用 undefined 判定而非 in 运算符：后者走原型链，键名撞上 constructor 等会被误判为已存在 */
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && process.env[k] === undefined) process.env[k] = v;
    }
  }
} catch { /* 无 .env：零密钥默认启动 */ }

const PORT = Number(process.env.PORT) || 8787;

/* Offline requests replay frozen source bytes. Request context separates mode and caches.
   GE_RECORD_SAMPLES records public upstream responses for reproducible previews. */
const reqCtx = new AsyncLocalStorage();
const OFFLINE = process.env.GE_OFFLINE === '1' || process.argv.includes('--offline');
const RECORD = process.env.GE_RECORD_SAMPLES === '1';
const BOOT_AT = Date.now();
const SAMPLES_DIR = join(ROOT, 'data', 'samples');
const SAMPLE_MANIFEST_PATH = join(SAMPLES_DIR, 'manifest.json');
let sampleManifest = null;
function loadSampleManifest() {
  if (sampleManifest) return sampleManifest;
  try {
    sampleManifest = JSON.parse(readFileSync(SAMPLE_MANIFEST_PATH, 'utf8'));
  } catch {
    sampleManifest = { version: 1, captured_at: new Date().toISOString(), cities: [], routes: [] };
  }
  if (!Array.isArray(sampleManifest.routes)) sampleManifest.routes = [];
  return sampleManifest;
}

let sampleReplay = null;
function samples() {
  if (!sampleReplay) sampleReplay = createSampleReplay(loadSampleManifest(),
    (file) => readFile(join(SAMPLES_DIR, file), 'utf8'));
  return sampleReplay;
}
function pinnedOf(url) { return samples().pinnedOf(url); }
function coordOf(url) { return samples().coordOf(url); }
function requestMode() { return OFFLINE || reqCtx.getStore()?.mock ? 'sample' : 'live'; }
function modeCacheKey(key) { return requestMode() + ':' + key; }
const liveClimate = createClimateContext();
let sampleClimate;
function climateContext() {
  if (requestMode() === 'live') return liveClimate;
  sampleClimate ||= createClimateContext({
    dataMode: 'sample', capturedAt: loadSampleManifest().captured_at,
    fetch: (input) => samples().replay(input)
  });
  return sampleClimate;
}

const realFetch = global.fetch;
{
  if (RECORD) {
    /* 录制模式禁用服务端密钥子源：WAQI/FIRMS 的密钥出现在 URL 中，严禁落入样例文件 */
    for (const k of ['CLIMATE_WAQI_TOKEN', 'CLIMATE_FIRMS_MAP_KEY']) delete process.env[k];
    console.log('[serve] 样例录制模式：上游响应将写入 ' + SAMPLES_DIR + '（须真实网络；密钥子源已禁用）');
  }
  const recorded = new Map();
  const recordSample = async (url, resClone) => {
    try {
      if (!resClone) return;
      /* 密钥防泄漏双保险：URL 带任何 token/key 形态参数的响应一律不录制 */
      if (/token|key|apikey/i.test(url.search)) return;
      const ctype = resClone.headers.get('content-type') || '';
      const kind = /json/i.test(ctype) ? 'json' : (/text\/plain|text\/csv/i.test(ctype) ? 'text' : null);
      if (!kind) return;
      const body = await resClone.text();
      if (!body || body.length > 8 * 1024 * 1024) return;
      const coord = coordOf(url);
      const pinned = pinnedOf(url);
      /* slug 取 SHA-256 摘要前 24 字符（144 位）：pinned 前缀截断曾致同前缀参数集共享文件互相覆盖（celestrak 四组 / weather-heat），摘要杜绝该类碰撞 */
      const slug = url.hostname.replace(/\./g, '-') + '__'
        + (url.pathname.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'root') + '--'
        + (pinned.length ? createHash('sha256').update(pinned.join('&')).digest('base64url').slice(0, 24) : 'any') + '--'
        + (coord ? coord.lat + '_' + coord.lon : 'global');
      const file = 'upstream/' + url.hostname.replace(/\./g, '-') + '/' + slug + (kind === 'json' ? '.json' : '.txt');
      const abs = join(SAMPLES_DIR, file);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, body);
      recorded.set(url.hostname + url.pathname + '|' + pinned.join('&') + '|' + (coord ? coord.lat + ',' + coord.lon : 'global'), {
        host: url.hostname, path: url.pathname, pinned,
        lat: coord ? coord.lat : null, lon: coord ? coord.lon : null, file, kind,
      });
      /* 逐条落盘清单（Windows 的 kill(SIGTERM) 是 TerminateProcess，信号回调不执行，不能只依赖退出时 flush） */
      flushManifest();
    } catch { /* 录制失败不影响响应 */ }
  };
  const flushManifest = () => {
    try {
      const prev = loadSampleManifest();
      /* 按请求签名（host+path+pinned+坐标）去重：签名相同的新记录替换旧路由（slug 规则变更后旧条目自然退场） */
      const sigOf = (r) => r.host + r.path + '|' + (Array.isArray(r.pinned) ? r.pinned.join('&') : '') + '|' + (r.lat != null ? r.lat + ',' + r.lon : 'global');
      const newSigs = new Set([...recorded.values()].map(sigOf));
      const routes = (prev.routes || []).filter((x) => !newSigs.has(sigOf(x)));
      for (const r of recorded.values()) routes.push(r);
      routes.sort((a, b) => (a.file < b.file ? -1 : 1));
      const man = { version: 1, captured_at: new Date().toISOString(), cities: prev.cities || [], routes };
      mkdirSync(SAMPLES_DIR, { recursive: true });
      writeFileSync(SAMPLE_MANIFEST_PATH, JSON.stringify(man, null, 2) + '\n');
      console.log('[serve] 样例清单已写入（' + routes.length + ' 条路由）');
    } catch (err) { console.error('[serve] 样例清单写入失败:', err); }
  };
  if (RECORD) {
    process.on('SIGTERM', () => { flushManifest(); process.exit(0); });
    process.on('SIGINT', () => { flushManifest(); process.exit(0); });
  }
  global.fetch = async function geSampleFetch(input, init) {
    let url;
    try { url = new URL((typeof input === 'string' || input instanceof URL) ? String(input) : (input && input.url) || ''); }
    catch { return new Response('', { status: 503 }); }
    if (RECORD && requestMode() === 'live') {
      const out = await realFetch(input, init);
      try { await recordSample(url, out.clone()); } catch { /* 忽略录制失败 */ }
      return out;
    }
    if (requestMode() === 'live') return realFetch(input, init);
    return samples().replay(url);
  };
  if (OFFLINE) loadSampleManifest();
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.cur': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8'
};

/* ── 上帝视角数据代理（移植自 gods-eye-view，MIT License © Bilal Sidhu）────────
   CelesTrak 不发送 CORS 头，由本地服务器中转；扩展代理覆盖火箭发射（LL2）、气旋（NHC）。
   上游 host 为硬编码 https 常量，group/坐标经白名单与数值校验，无用户可控 host。 */

/* 卫星 TLE 代理：6h 内存缓存 + 单飞刷新 + 失败回 stale（移植 celestrakProxy）
   starlink 组约 8000+ 颗（~1.5MB），前端默认不选装（面板"星链"开关按需加载） */
const TLE_GROUPS = new Set(['stations', 'visual', 'gps-ops', 'glo-ops', 'galileo', 'geo', 'starlink']);
const TLE_TTL_MS = 6 * 3600_000;
const tleCache = new Map();    // group -> { at, body }
const tleInflight = new Map(); // group -> Promise<{at, body}|null>

function celestrakTleUrl(group) {
  /* 同源项目 src/data/spaceProviderRequests.js 的 celestrakTleUrl */
  const url = new URL('https://celestrak.org/NORAD/elements/gp.php');
  url.searchParams.set('GROUP', group);
  url.searchParams.set('FORMAT', 'tle');
  return url;
}

async function fetchTle(group) {
  const res = await fetch(celestrakTleUrl(group), {
    signal: AbortSignal.timeout(20000),
    /* CelesTrak 对无描述 UA 的批量分组请求会 403 */
    headers: { 'User-Agent': 'earth-exhibit-celestrak-proxy/1.0 (+https://localhost)' }
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = await res.text();
  /* 上游错误页解析不出 TLE——视为失败，保留旧缓存 */
  if (!/^1 /m.test(body)) throw new Error('no TLE lines in response');
  return { at: Date.now(), body };
}

async function handleCelestrak(group, res) {
  const send = (status, body, cache) => {
    if (res.headersSent) return;
    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'x-tle-cache': cache });
    res.end(body);
  };
  if (!TLE_GROUPS.has(group)) { send(400, 'invalid group', 'ERROR'); return; }
  try {
    const hit = tleCache.get(modeCacheKey(group));
    if (hit && Date.now() - hit.at < TLE_TTL_MS) { send(200, hit.body, 'HIT'); return; }
    /* 过期或缺失 → 单飞刷新；上游失败时回退最近一份旧数据（旧 TLE 好过空图层） */
    if (!tleInflight.has(modeCacheKey(group))) {
      tleInflight.set(modeCacheKey(group), fetchTle(group)
        .then((fresh) => { tleCache.set(modeCacheKey(group), fresh); return fresh; })
        .catch(() => null)
        .finally(() => tleInflight.delete(modeCacheKey(group))));
    }
    const fresh = await tleInflight.get(modeCacheKey(group));
    if (fresh) send(200, fresh.body, 'MISS');
    else if (hit) send(200, hit.body, 'STALE-ERROR');
    else send(502, 'celestrak fetch failed and no cache available', 'NONE');
  } catch { send(500, 'celestrak proxy error', 'ERROR'); }
}

/* 火箭发射代理：Launch Library 2 即将发射（15min 缓存 + 单飞 + 失败回 stale）。
   服务端裁剪为渲染所需字段（原始响应 ~11.5KB/条），pad 坐标缺失的条目丢弃 */
const LL2_TTL_MS = 15 * 60_000;
const LL2_STALE_MS = 2 * LL2_TTL_MS;
const ll2State = { live: { cache: null, inflight: null }, sample: { cache: null, inflight: null } };

function slimLaunch(l) {
  if (!l || typeof l !== 'object' || Array.isArray(l)) return null;
  const lat = numOrNull(l.pad && l.pad.latitude), lon = numOrNull(l.pad && l.pad.longitude);
  if (lat === null || lon === null || lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  const loc = typeof l.location === 'string' ? l.location
    : (l.location && l.location.name) || (l.pad && l.pad.location && l.pad.location.name) || '';
  return {
    id: String(l.id || ''), name: String(l.name || ''),
    status: (l.status && l.status.abbrev) || '', statusName: (l.status && l.status.name) || '',
    net: String(l.net || ''),
    lsp: (l.launch_service_provider && l.launch_service_provider.name) || l.lsp_name || '',
    mission: (l.mission && l.mission.name) || (typeof l.mission === 'string' ? l.mission : '') || '',
    pad: (l.pad && l.pad.name) || '', loc, lat, lon
  };
}

async function fetchLaunches() {
  /* 同源项目 src/data/spaceProviderRequests.js 的 launchLibraryRecentUrl（匿名额度） */
  const url = new URL('https://ll.thespacedevs.com/2.2.0/launch/upcoming/');
  url.searchParams.set('limit', '25');
  url.searchParams.set('hide_recent_previous', 'true');
  const res = await fetch(url, {
    signal: AbortSignal.timeout(25000),
    headers: { 'User-Agent': 'earth-exhibit-launch-proxy/1.0' }
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.results)) throw new Error('invalid launches schema');
  const launches = [];
  let skipped = 0;
  for (const raw of data.results) {
    const slim = slimLaunch(raw);
    if (slim) launches.push(slim);
    else skipped++;
  }
  const at = Date.now();
  return { at, body: JSON.stringify({ count: launches.length, results: launches, fetched_at: new Date(at).toISOString(), stale: false, skipped }) };
}

async function handleLaunches(res) {
  const state = ll2State[requestMode()];
  const send = (status, body, cache) => {
    if (res.headersSent) return;
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'x-launches-cache': cache });
    res.end(body);
  };
  try {
    if (state.cache && Date.now() - state.cache.at < LL2_TTL_MS) { send(200, state.cache.body, 'HIT'); return; }
    if (!state.inflight) {
      state.inflight = fetchLaunches()
        .then((fresh) => { state.cache = fresh; return fresh; })
        .catch(() => null)
        .finally(() => { state.inflight = null; });
    }
    const fresh = await state.inflight;
    if (fresh) send(200, fresh.body, 'MISS');
    else if (state.cache && Date.now() - state.cache.at <= LL2_STALE_MS) {
      const stale = { ...JSON.parse(state.cache.body), stale: true };
      send(200, JSON.stringify(stale), 'STALE-ERROR');
    } else send(502, JSON.stringify({ error: 'launches fetch failed' }), 'NONE');
  } catch { send(500, JSON.stringify({ error: 'launches proxy error' }), 'ERROR'); }
}

/* 气旋代理：NOAA NHC CurrentStorms.json（5min 缓存 + 单飞 + stale）。
   字段口径（2026-10 实测）：activeStorms 小写、经纬度为数值、intensity/pressure 为字符串；
   无活跃风暴是合法空结果，同样缓存 */
const CYC_TTL_MS = 5 * 60_000;
const cycState = { live: { cache: null, inflight: null }, sample: { cache: null, inflight: null } };

function numOrNull(v) {
  if (v == null || typeof v === 'boolean' || (typeof v !== 'number' && typeof v !== 'string')) return null;
  if (typeof v === 'string' && !v.trim()) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function slimStorm(s) {
  const lat = numOrNull(s.latitudeNumeric), lon = numOrNull(s.longitudeNumeric);
  if (lat === null || lon === null) return null;
  return {
    id: String(s.id || ''), name: String(s.name || ''), cls: String(s.classification || ''),
    kt: numOrNull(s.intensity), mb: numOrNull(s.pressure),
    lat, lon, dir: numOrNull(s.movementDir), spd: numOrNull(s.movementSpeed),
    at: String(s.lastUpdate || ''),
    url: String((s.publicAdvisory && s.publicAdvisory.url) || (s.forecastAdvisory && s.forecastAdvisory.url) || '')
  };
}

async function fetchCyclones() {
  const res = await fetch('https://www.nhc.noaa.gov/CurrentStorms.json', {
    signal: AbortSignal.timeout(15000),
    headers: { 'User-Agent': 'earth-exhibit-cyclone-proxy/1.0' }
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const payload = await res.json();
  const raw = payload.activeStorms || payload.ActiveStorms || [];
  const storms = (Array.isArray(raw) ? raw : []).map(slimStorm).filter(Boolean);
  return { at: Date.now(), body: JSON.stringify({ storms }) };
}

async function handleCyclones(res) {
  const state = cycState[requestMode()];
  const send = (status, body, cache) => {
    if (res.headersSent) return;
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'x-cyclones-cache': cache });
    res.end(body);
  };
  try {
    if (state.cache && Date.now() - state.cache.at < CYC_TTL_MS) { send(200, state.cache.body, 'HIT'); return; }
    if (!state.inflight) {
      state.inflight = fetchCyclones()
        .then((fresh) => { state.cache = fresh; return fresh; })
        .catch(() => null)
        .finally(() => { state.inflight = null; });
    }
    const fresh = await state.inflight;
    if (fresh) send(200, fresh.body, 'MISS');
    else if (state.cache) send(200, state.cache.body, 'STALE-ERROR');
    else send(502, JSON.stringify({ error: 'cyclones fetch failed' }), 'NONE');
  } catch { send(500, JSON.stringify({ error: 'cyclones proxy error' }), 'ERROR'); }
}

/* OpenAI Realtime 语音问答：临时令牌代理（移植 realtime provider 精简版）。
   用户 sk- 密钥仅经 x-ge-key 头进入内存，转发上游换取短期 ek_ 临时令牌后立即回传；
   正式密钥不回传浏览器、不落盘不写日志；10s 冷却防抖，模型走白名单 */
const OPENAI_SECRET_URL = 'https://api.openai.com/v1/realtime/client_secrets';
const VOICE_MODEL_DEFAULT = 'gpt-realtime-2';
const VOICE_MODELS = new Set(['gpt-realtime-2', 'gpt-realtime-2.1-mini']);
const voiceCooldowns = new Map();

/* 非破坏式大请求体判定：超限只置标志不销毁 socket，让 413 响应仍能送达（LLM chat 用）。
   聚合 Buffer 后一次性解码——逐块 toString('utf8') 会把被 chunk 边界截断的多字节字符（如中文）打成 U+FFFD */
function readBodyCapped(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let over = false;
    req.on('data', (c) => {
      if (over) return;
      size += c.length; /* c 为 Buffer，按字节累计 */
      if (size > limit) { over = true; chunks.length = 0; return; }
      chunks.push(c);
    });
    req.on('end', () => resolve({ text: over ? '' : Buffer.concat(chunks).toString('utf8'), tooLarge: over }));
    req.on('error', reject);
  });
}

async function handleVoiceToken(req, res) {
  const send = (status, body, extra = {}) => {
    if (res.headersSent) return;
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra });
    res.end(JSON.stringify(body));
  };
  if (req.method !== 'POST') { send(405, { error: 'method not allowed' }, { Allow: 'POST' }); return; }
  const key = readKey(req);
  if (!key || !/^sk-[A-Za-z0-9_\-]{20,}$/.test(key)) { send(401, { error: 'invalid or missing OpenAI key' }); return; }
  let model = VOICE_MODEL_DEFAULT;
  try {
    const { text, tooLarge } = await readBodyCapped(req, 4096);
    if (tooLarge) { send(413, { error: 'body too large' }); return; }
    const p = JSON.parse(text);
    if (!p || typeof p !== 'object' || Array.isArray(p)) { send(400, { error: 'invalid request body' }); return; }
    if (p.model !== undefined && !VOICE_MODELS.has(p.model)) { send(400, { error: 'unsupported voice model' }); return; }
    model = p.model || VOICE_MODEL_DEFAULT;
  } catch { send(400, { error: 'invalid JSON body' }); return; }
  const now = Date.now(), bucket = keyHash(key);
  for (const [k, until] of voiceCooldowns) if (until <= now) voiceCooldowns.delete(k);
  if (voiceCooldowns.has(bucket)) { send(429, { error: 'cooldown' }); return; }
  try {
    const out = await fetch(OPENAI_SECRET_URL, {
      method: 'POST',
      signal: AbortSignal.timeout(30000),
      headers: {
        'Authorization': 'Bearer ' + key,
        'Content-Type': 'application/json',
        'OpenAI-Safety-Identifier': 'earth-exhibit-voice'
      },
      body: JSON.stringify({ session: { type: 'realtime', model } })
    });
    if (out.status === 401 || out.status === 403) { send(401, { error: 'OpenAI key rejected by upstream' }); return; }
    if (out.status === 429) {
      if (!voiceCooldowns.has(bucket) && voiceCooldowns.size >= 64) voiceCooldowns.delete(voiceCooldowns.keys().next().value);
      voiceCooldowns.set(bucket, now + 10_000); send(429, { error: 'upstream rate limited' }); return;
    }
    if (!out.ok) { send(502, { error: 'openai upstream ' + out.status }); return; }
    const data = await out.json();
    const valid = data && typeof data === 'object' && typeof data.value === 'string' && data.value.trim()
      && Number.isInteger(data.expires_at) && data.expires_at > Math.floor(Date.now() / 1000);
    if (!valid) { send(502, { error: 'invalid ephemeral token response' }); return; }
    send(200, { value: data.value, expires_at: data.expires_at, model });
  } catch { send(502, { error: 'voice token proxy error' }); }
}

/* ── 密钥图层代理（模块 C）：密钥经 x-ge-key 请求头传入，仅内存使用、不落盘不写日志 ── */

function readKey(req) {
  const k = req.headers['x-ge-key'];
  return typeof k === 'string' ? k.trim() : '';
}
function keyHash(k) {
  /* 仅用于缓存分桶，不还原明文：FNV-1a */
  let h = 0x811c9dc5;
  for (let i = 0; i < k.length; i++) { h ^= k.charCodeAt(i); h = (h * 0x01000193) >>> 0; }
  return h.toString(36);
}

/* FIRMS 活跃火灾：NASA FIRMS area CSV（VIIRS SNPP）。
   key 必填且 /^\d{10,30}$/；bbox 数值校验 + 0.5° 网格缓存 30min + 单飞 + stale */
const FIRMS_TTL_MS = 30 * 60_000;
const FIRMS_SOURCE = 'VIIRS_SNPP_NRT'; /* 上游 firms.js 的默认卫星源 */
const firmsCache = new Map();    // keyHash:grid:day -> { at, body }
const firmsInflight = new Map();

async function fetchFirms(key, area, day) {
  const url = `https://firms.modaps.eosdis.nasa.gov/api/area/csv/${encodeURIComponent(key)}/${FIRMS_SOURCE}/${area}/${day}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  const body = await res.text();
  /* 无效 key 时上游返回 'Invalid MAP_KEY' 文本而非错误码 */
  if (/invalid\s*map[_\s]?key/i.test(body)) {
    throw Object.assign(new Error('invalid MAP_KEY'), { status: 401 });
  }
  return { at: Date.now(), body };
}

async function handleFirms(url, req, res) {
  const send = (status, body, cache) => {
    if (res.headersSent) return;
    res.writeHead(status, { 'Content-Type': 'text/csv; charset=utf-8', 'x-firms-cache': cache });
    res.end(body);
  };
  const key = readKey(req);
  if (!/^\d{10,30}$/.test(key)) { send(401, 'missing or malformed MAP_KEY (10-30 digits)', 'ERROR'); return; }
  const num = (name) => {
    const q = url.searchParams.get(name);
    return q !== null && q.trim() !== '' ? Number(q) : NaN;
  };
  const west = num('west'), south = num('south'), east = num('east'), north = num('north');
  if (![west, south, east, north].every(Number.isFinite)
    || south < -90 || north > 90 || south >= north
    || west < -180 || east > 180 || west >= east) {
    send(400, 'invalid bbox', 'ERROR');
    return;
  }
  const dayRaw = url.searchParams.get('day');
  const day = dayRaw === '2' ? 2 : 1;
  const gw = Math.floor(west * 2) / 2, ge = Math.ceil(east * 2) / 2;
  const gs = Math.floor(south * 2) / 2, gn = Math.ceil(north * 2) / 2;
  const cacheKey = keyHash(key) + ':' + gw + ',' + gs + ',' + ge + ',' + gn + ':' + day;
  const area = `${gw},${gs},${ge},${gn}`;
  try {
    const hit = firmsCache.get(modeCacheKey(cacheKey));
    if (hit && Date.now() - hit.at < FIRMS_TTL_MS) { send(200, hit.body, 'HIT'); return; }
    if (!firmsInflight.has(modeCacheKey(cacheKey))) {
      /* 错误连同状态码一起穿过单飞链，便于把无效 key 与上游宕机区分开 */
      firmsInflight.set(modeCacheKey(cacheKey), fetchFirms(key, area, day)
        .then((fresh) => { firmsCache.set(modeCacheKey(cacheKey), fresh); return { fresh }; })
        .catch((err) => ({ err }))
        .finally(() => firmsInflight.delete(modeCacheKey(cacheKey))));
    }
    const out = await firmsInflight.get(modeCacheKey(cacheKey));
    const fresh = out && out.fresh;
    const err = out && out.err;
    if (fresh) send(200, fresh.body, 'MISS');
    else if (err && (err.status === 400 || err.status === 401 || err.status === 403)) send(401, 'upstream rejected MAP_KEY', 'NONE');
    else if (hit) send(200, hit.body, 'STALE-ERROR');
    else send(502, 'firms fetch failed', 'NONE');
  } catch { send(500, 'firms proxy error', 'ERROR'); }
}

/* FIRMS 配额校验（mapkey_status）：保存密钥时由前端调用 */
const firmsStatusCache = new Map(); // keyHash -> { at, status, body }
const FIRMS_STATUS_TTL_MS = 5 * 60_000;

async function handleFirmsStatus(req, res) {
  const send = (status, body) => {
    if (res.headersSent) return;
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(body);
  };
  const key = readKey(req);
  if (!/^\d{10,30}$/.test(key)) { send(401, JSON.stringify({ error: 'malformed MAP_KEY' })); return; }
  const h = keyHash(key);
  const hit = firmsStatusCache.get(modeCacheKey(h));
  if (hit && Date.now() - hit.at < FIRMS_STATUS_TTL_MS) { send(hit.status, hit.body); return; }
  try {
    const out = await fetch(`https://firms.modaps.eosdis.nasa.gov/api/mapkey_status/${encodeURIComponent(key)}/`, {
      signal: AbortSignal.timeout(20000)
    });
    const body = await out.text();
    firmsStatusCache.set(modeCacheKey(h), { at: Date.now(), status: out.status, body });
    send(out.status, body);
  } catch { send(502, JSON.stringify({ error: 'mapkey_status fetch failed' })); }
}

/* 火线周界代理：NIFC WFIGS 当前过火周界（ArcGIS FeatureServer，美国境内数据）。
   bbox 数值校验 + 跨度截断（>30° 以中心裁剪），0.5° 网格缓存（10min TTL + 单飞），
   每页 2000 条、最多翻 2 页控响应规模；属性字段裁剪为前端所需六项 */
const PERIM_TTL_MS = 10 * 60_000;
const PERIM_MAX_SPAN_DEG = 30;
const perimCache = new Map();    // gridKey -> { at, body }
const perimInflight = new Map();

function slimPerimProps(p) {
  return {
    name: p.attr_IncidentName || p.poly_IncidentName || '未命名火情',
    acres: Number.isFinite(p.poly_GISAcres) ? Math.round(p.poly_GISAcres) : null,
    pct: Number.isFinite(p.attr_PercentContained) ? p.attr_PercentContained : null,
    disc: Number.isFinite(p.attr_FireDiscoveryDateTime) ? p.attr_FireDiscoveryDateTime : null,
    cause: p.attr_FireCauseGeneral || '',
    st: p.attr_POOState || ''
  };
}

async function fetchPerimeters(bbox) {
  const base = 'https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/WFIGS_Interagency_Perimeters_Current/FeatureServer/0/query';
  const features = [];
  for (let page = 0; page < 2; page++) {
    const url = new URL(base);
    url.searchParams.set('f', 'geojson');
    url.searchParams.set('where', '1=1');
    url.searchParams.set('geometry', `${bbox.west},${bbox.south},${bbox.east},${bbox.north}`);
    url.searchParams.set('geometryType', 'esriGeometryEnvelope');
    url.searchParams.set('inSR', '4326');
    url.searchParams.set('spatialRel', 'esriSpatialRelIntersects');
    url.searchParams.set('outFields', 'poly_IncidentName,attr_IncidentName,poly_GISAcres,attr_PercentContained,attr_FireDiscoveryDateTime,attr_FireCauseGeneral,attr_POOState');
    url.searchParams.set('outSR', '4326');
    url.searchParams.set('maxAllowableOffset', '0.001');
    url.searchParams.set('resultRecordCount', '2000');
    url.searchParams.set('resultOffset', String(page * 2000));
    const res = await fetch(url, { signal: AbortSignal.timeout(40000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const batch = Array.isArray(data.features) ? data.features : [];
    for (const f of batch) {
      if (!f || !f.geometry || !Array.isArray(f.geometry.coordinates) || !f.geometry.coordinates.length) continue;
      features.push({ type: 'Feature', geometry: f.geometry, properties: slimPerimProps(f.properties || {}) });
    }
    if (batch.length < 2000) break;
  }
  return { at: Date.now(), body: JSON.stringify({ type: 'FeatureCollection', count: features.length, features }) };
}

async function handleFirePerimeters(url, res) {
  const send = (status, body, cache) => {
    if (res.headersSent) return;
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'x-perim-cache': cache });
    res.end(body);
  };
  const num = (name) => {
    const q = url.searchParams.get(name);
    return q !== null && q.trim() !== '' ? Number(q) : NaN;
  };
  const west = num('west'), south = num('south'), east = num('east'), north = num('north');
  if (![west, south, east, north].every(Number.isFinite)
    || south < -90 || north > 90 || south >= north
    || west < -180 || east > 180 || west >= east) {
    send(400, JSON.stringify({ error: 'invalid bbox' }), 'ERROR');
    return;
  }
  let w = west, e = east, s = south, n = north;
  if (e - w > PERIM_MAX_SPAN_DEG) { const c = (w + e) / 2; w = c - PERIM_MAX_SPAN_DEG / 2; e = c + PERIM_MAX_SPAN_DEG / 2; }
  if (n - s > PERIM_MAX_SPAN_DEG) { const c = (s + n) / 2; s = c - PERIM_MAX_SPAN_DEG / 2; n = c + PERIM_MAX_SPAN_DEG / 2; }
  const gw = Math.floor(w * 2) / 2, ge = Math.ceil(e * 2) / 2;
  const gs = Math.floor(s * 2) / 2, gn = Math.ceil(n * 2) / 2;
  const key = gw + ',' + gs + ',' + ge + ',' + gn;
  const bbox = { west: gw, south: gs, east: ge, north: gn };
  try {
    const hit = perimCache.get(modeCacheKey(key));
    if (hit && Date.now() - hit.at < PERIM_TTL_MS) { send(200, hit.body, 'HIT'); return; }
    if (!perimInflight.has(modeCacheKey(key))) {
      perimInflight.set(modeCacheKey(key), fetchPerimeters(bbox)
        .then((fresh) => { perimCache.set(modeCacheKey(key), fresh); return fresh; })
        .catch(() => null)
        .finally(() => perimInflight.delete(modeCacheKey(key))));
    }
    const fresh = await perimInflight.get(modeCacheKey(key));
    if (fresh) send(200, fresh.body, 'MISS');
    else if (hit) send(200, hit.body, 'STALE-ERROR');
    else send(502, JSON.stringify({ error: 'perimeters fetch failed' }), 'NONE');
  } catch { send(500, JSON.stringify({ error: 'perimeters proxy error' }), 'ERROR'); }
}

/* 导航路线代理：OSRM on FOSSGIS（无密钥）。kind 白名单映射实例，坐标数值校验；
   FOSSGIS 使用政策要求 ≤1 req/s——全局串行 + 1.05s 间隔节流，10min 缓存 + 单飞 */
const ROUTE_TTL_MS = 10 * 60_000;
const ROUTE_MIN_INTERVAL_MS = 1050;
const ROUTE_KINDS = { car: 'routed-car', bike: 'routed-bike', foot: 'routed-foot' };
const routeCache = new Map();    // kind:from;to -> { at, body }
const routeInflight = new Map();
let routeLastFetchAt = 0;
let routeQueue = Promise.resolve();

function enqueueRoute(task) {
  const run = routeQueue.then(async () => {
    const wait = ROUTE_MIN_INTERVAL_MS - (Date.now() - routeLastFetchAt);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    routeLastFetchAt = Date.now();
    return task();
  });
  routeQueue = run.then(() => null, () => null);
  return run;
}

async function fetchRoute(kind, from, to) {
  const url = `https://routing.openstreetmap.de/${ROUTE_KINDS[kind]}/route/v1/driving/`
    + `${from.lon},${from.lat};${to.lon},${to.lat}?overview=full&geometries=geojson&steps=false`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'earth-exhibit-route-proxy/1.0 (local development)' },
    signal: AbortSignal.timeout(40000)
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const r = data.routes && data.routes[0];
  if (!r || !r.geometry || !Array.isArray(r.geometry.coordinates) || r.geometry.coordinates.length < 2) {
    throw new Error('no route');
  }
  const coords = r.geometry.coordinates
    .filter((c) => Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1]))
    .map((c) => [Math.round(c[0] * 1e5) / 1e5, Math.round(c[1] * 1e5) / 1e5]);
  return {
    at: Date.now(),
    body: JSON.stringify({ kind, distance: Math.round(r.distance), duration: Math.round(r.duration), coords })
  };
}

async function handleRoute(url, res) {
  const send = (status, body, cache) => {
    if (res.headersSent) return;
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'x-route-cache': cache });
    res.end(body);
  };
  const kind = url.searchParams.get('kind');
  if (!Object.prototype.hasOwnProperty.call(ROUTE_KINDS, kind)) {
    send(400, JSON.stringify({ error: 'invalid kind (car|bike|foot)' }), 'ERROR');
    return;
  }
  const pt = (name) => {
    const raw = String(url.searchParams.get(name) || '').split(',');
    return {
      lon: raw[0] !== undefined && raw[0].trim() !== '' ? Number(raw[0]) : NaN,
      lat: raw[1] !== undefined && raw[1].trim() !== '' ? Number(raw[1]) : NaN
    };
  };
  const from = pt('from'), to = pt('to');
  for (const p of [from, to]) {
    if (!Number.isFinite(p.lon) || !Number.isFinite(p.lat) || Math.abs(p.lon) > 180 || Math.abs(p.lat) > 90) {
      send(400, JSON.stringify({ error: 'invalid coordinates (from=lon,lat&to=lon,lat)' }), 'ERROR');
      return;
    }
  }
  const key = kind + ':' + from.lon.toFixed(4) + ',' + from.lat.toFixed(4) + ';' + to.lon.toFixed(4) + ',' + to.lat.toFixed(4);
  try {
    const hit = routeCache.get(modeCacheKey(key));
    if (hit && Date.now() - hit.at < ROUTE_TTL_MS) { send(200, hit.body, 'HIT'); return; }
    if (!routeInflight.has(modeCacheKey(key))) {
      routeInflight.set(modeCacheKey(key), enqueueRoute(() => fetchRoute(kind, from, to))
        .then((fresh) => { routeCache.set(modeCacheKey(key), fresh); return fresh; })
        .catch(() => null)
        .finally(() => routeInflight.delete(modeCacheKey(key))));
    }
    const fresh = await routeInflight.get(modeCacheKey(key));
    if (fresh) send(200, fresh.body, 'MISS');
    else if (hit) send(200, hit.body, 'STALE-ERROR');
    else send(502, JSON.stringify({ error: 'route fetch failed' }), 'NONE');
  } catch { send(500, JSON.stringify({ error: 'route proxy error' }), 'ERROR'); }
}

/* ── 上帝视角五轮代理：公共交通 GTFS-RT / 共享单车 GBFS ──────────────────────
   上游 host 全部硬编码 https 常量并白名单；出站 URL 统一过 assertPublicHttpUrl
   （仅 http/https，拒绝环回/私有/保留地址）；上游失败回 stale 或 502，前端统一"离线"。
   GTFS-RT 的 .pb 原样透传，protobuf 解码在前端由本地 pbf@3.3.0 完成（上游同构做法：解码表手写）。 */
const GE_UA = 'earth-exhibit-local/1.0 (local development)';

function assertPublicHttpUrl(raw) {
  let u;
  try { u = new URL(raw); } catch (err) { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.toLowerCase(); /* WHATWG URL：IPv6 字面量保留方括号 */
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return null;
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  /* IPv6 环回/ULA/link-local 直接拒绝（仅对含冒号的主机做 v6 判定，避免误伤 fc/fd 开头的普通域名） */
  if (bare.includes(':') && (bare === '::1' || bare === '::' || /^(f[cd]|fe80)/.test(bare))) return null;
  /* IPv4 映射/内嵌地址：WHATWG 把 ::ffff:127.0.0.1 归一化为十六进制 ::ffff:7f00:1，
     解出末两个 hextet 还原点分四段后再过私网/保留段判定 */
  const em = /^(::ffff:|::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(bare);
  if (em) {
    const hi = parseInt(em[2], 16), lo = parseInt(em[3], 16);
    const v4 = ((hi >> 8) & 255) + '.' + (hi & 255) + '.' + ((lo >> 8) & 255) + '.' + (lo & 255);
    if (/^127\.|^10\.|^192\.168\.|^169\.254\.|^0\.|^2[2-5]\d\./.test(v4)) return null;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(v4)) return null;
  }
  if (/^127\.|^10\.|^192\.168\.|^169\.254\.|^0\.|^2[2-5]\d\./.test(bare)) return null;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(bare)) return null;
  return u;
}

/* 公共交通 GTFS-RT：七个免钥 feed（上游 transitFeeds.js 白名单，许可随前端署名）。
   Entur 要求 ET-Client-Name 自报身份；.pb 20s 缓存 + 单飞，失败回 stale（≤2min）。 */
const GTFS_FEEDS = {
  mbta: { url: 'https://cdn.mbta.com/realtime/VehiclePositions.pb', label: '波士顿 MBTA' },
  capmetro: { url: 'https://data.texas.gov/download/eiei-9rpf/application%2Foctet-stream', label: '奥斯汀 CapMetro' },
  metrotransit: { url: 'https://svc.metrotransit.org/mtgtfs/vehiclepositions.pb', label: '明尼阿波利斯 Metro Transit' },
  hsl: { url: 'https://realtime.hsl.fi/realtime/vehicle-positions/v2/hsl', label: '赫尔辛基 HSL' },
  ovapi: { url: 'https://gtfs.ovapi.nl/nl/vehiclePositions.pb', label: '荷兰 OVapi' },
  entur: { url: 'https://api.entur.io/realtime/v1/gtfs-rt/vehicle-positions', label: '挪威 Entur', headers: { 'ET-Client-Name': 'earth-exhibit-local' } },
  translink: { url: 'https://gtfsrt.api.translink.com.au/api/realtime/seq/VehiclePositions', label: '昆士兰 TransLink' }
};
const GTFS_TTL_MS = 20_000;
const GTFS_STALE_MS = 2 * 60_000;
const GTFS_MAX_BYTES = 8 * 1024 * 1024;
const GTFS_TYPES = new Set(['application/x-protobuf', 'application/octet-stream', 'application/protobuf', 'application/vnd.google.protobuf']);
const gtfsCache = new Map();    // feed -> { at, buf }
const gtfsInflight = new Map(); // feed -> Promise<{ buf, at }>

function gtfsFailure(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

async function fetchGtfsBuf(feed) {
  const cacheKey = modeCacheKey(feed);
  const hit = gtfsCache.get(cacheKey);
  if (hit && Date.now() - hit.at < GTFS_TTL_MS) return { buf: hit.buf, at: hit.at, cache: 'HIT' };
  if (gtfsInflight.has(cacheKey)) {
    try { const fresh = await gtfsInflight.get(cacheKey); return { ...fresh, cache: 'SINGLE' }; }
    catch (err) { return { err, stale: hit }; }
  }
  const def = GTFS_FEEDS[feed], target = assertPublicHttpUrl(def.url);
  if (!target) throw gtfsFailure('invalid_url', 'invalid feed URL');
  const job = (async () => {
    const res = await fetch(target, {
      headers: { 'User-Agent': GE_UA, ...(def.headers || {}) },
      signal: AbortSignal.timeout(15000)
    });
    if (!res.ok) throw gtfsFailure('upstream_http', 'HTTP ' + res.status);
    const type = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!GTFS_TYPES.has(type)) throw gtfsFailure('invalid_content_type', 'unsupported content type');
    const declared = Number(res.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > GTFS_MAX_BYTES) throw gtfsFailure('feed_too_large', 'feed too large');
    const chunks = [];
    let size = 0;
    if (res.body) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > GTFS_MAX_BYTES) { await reader.cancel(); throw gtfsFailure('feed_too_large', 'feed too large'); }
        chunks.push(Buffer.from(value));
      }
    }
    const buf = Buffer.concat(chunks);
    if (!buf.length) throw gtfsFailure('empty_feed', 'empty feed');
    const at = Date.now();
    gtfsCache.set(cacheKey, { at, buf });
    return { buf, at };
  })().finally(() => gtfsInflight.delete(cacheKey));
  gtfsInflight.set(cacheKey, job);
  try { return { ...await job, cache: 'MISS' }; }
  catch (err) { return { err: err.code ? err : gtfsFailure('network_error', err && err.message), stale: hit }; }
}

async function handleGtfs(url, res) {
  const feed = url.pathname.slice('/api/gtfs/'.length);
  const send = (status, buf, cache, type, extra = {}) => {
    if (res.headersSent) return;
    const headers = { 'Content-Type': type || 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
    if (cache) headers['x-gtfs-cache'] = cache;
    Object.assign(headers, extra);
    res.writeHead(status, headers);
    res.end(buf);
  };
  if (!Object.prototype.hasOwnProperty.call(GTFS_FEEDS, feed)) {
    send(400, JSON.stringify({ error: 'invalid feed', code: 'invalid_feed' }), 'ERROR');
    return;
  }
  const r = await fetchGtfsBuf(feed);
  if (r.buf) {
    send(200, r.buf, r.cache, 'application/octet-stream', { 'x-gtfs-fetched-at': new Date(r.at).toISOString() });
    return;
  }
  if (r.stale && Date.now() - r.stale.at < GTFS_STALE_MS) {
    send(200, r.stale.buf, 'STALE', 'application/octet-stream', { 'x-gtfs-fetched-at': new Date(r.stale.at).toISOString() });
    return;
  }
  const code = r.stale ? 'stale_expired' : ((r.err && r.err.code) || 'upstream_unavailable');
  send(502, JSON.stringify({ error: 'upstream unavailable', code }), r.stale ? 'STALE-EXPIRED' : 'NONE');
}

/* 共享单车 GBFS：gbfs.json 自动发现 + station_information/status 合并（纯 JSON，无专用库）。
   系统白名单为实测可达端点（上游主机白名单的子集）；5min 缓存 + 单飞。 */
const GBFS_SYSTEMS = {
  boston: { gbfs: 'https://gbfs.bluebikes.com/gbfs/gbfs.json', label: '波士顿 Blue Bikes' },
  portland: { gbfs: 'https://gbfs.biketownpdx.com/gbfs/gbfs.json', label: '波特兰 BIKETOWN' }
};
const GBFS_TTL_MS = 5 * 60_000;
const gbfsCache = new Map();    // system -> { at, body }
const gbfsInflight = new Map(); // system -> Promise<body>

async function fetchGbfsBody(system) {
  const hit = gbfsCache.get(modeCacheKey(system));
  if (hit && Date.now() - hit.at < GBFS_TTL_MS) return { body: hit.body, cache: 'HIT' };
  if (gbfsInflight.has(modeCacheKey(system))) {
    try { return { body: await gbfsInflight.get(modeCacheKey(system)), cache: 'SINGLE' }; }
    catch (err) { return { err, stale: hit }; }
  }
  const def = GBFS_SYSTEMS[system];
  const job = (async () => {
    /* 1. gbfs.json 自动发现：任取一个语言的 feeds 列表按 name 匹配 */
    const discRes = await fetch(def.gbfs, { headers: { 'User-Agent': GE_UA }, signal: AbortSignal.timeout(15000) });
    if (!discRes.ok) throw new Error('HTTP ' + discRes.status + ' (gbfs.json)');
    const disc = await discRes.json();
    const langs = disc && disc.data && typeof disc.data === 'object' ? Object.values(disc.data) : [];
    const feeds = langs.find((l) => l && Array.isArray(l.feeds))?.feeds || [];
    const findUrl = (name) => {
      const f = feeds.find((x) => x && x.name === name && typeof x.url === 'string');
      return f ? assertPublicHttpUrl(f.url) : null;
    };
    const infoUrl = findUrl('station_information');
    const statusUrl = findUrl('station_status');
    if (!infoUrl) throw new Error('station_information feed missing');
    /* 2. 站点信息 + 状态合并（状态缺省时仅站点静态数据） */
    const infoRes = await fetch(infoUrl, { headers: { 'User-Agent': GE_UA }, signal: AbortSignal.timeout(20000) });
    if (!infoRes.ok) throw new Error('HTTP ' + infoRes.status + ' (station_information)');
    const info = await infoRes.json();
    const stations = (info.data && info.data.stations) || [];
    let statusMap = null;
    if (statusUrl) {
      try {
        const stRes = await fetch(statusUrl, { headers: { 'User-Agent': GE_UA }, signal: AbortSignal.timeout(20000) });
        if (stRes.ok) {
          const st = await stRes.json();
          statusMap = new Map(((st.data && st.data.stations) || []).map((s) => [s.station_id, s]));
        }
      } catch (err) { /* 状态缺失降级为纯站点 */ }
    }
    const items = [];
    for (const s of stations) {
      const lat = Number(s.lat), lon = Number(s.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      const st = statusMap ? statusMap.get(s.station_id) : null;
      items.push({
        id: String(s.station_id || s.name || items.length),
        name: s.name || '共享单车站',
        lat, lon,
        bikes: st && Number.isFinite(st.num_bikes_available) ? st.num_bikes_available : null,
        docks: st && Number.isFinite(st.num_docks_available) ? st.num_docks_available : null,
        capacity: Number.isFinite(s.capacity) ? s.capacity : null,
        renting: st ? st.is_renting !== 0 && st.is_renting !== false : true
      });
    }
    const body = JSON.stringify({ count: items.length, stations: items });
    gbfsCache.set(modeCacheKey(system), { at: Date.now(), body });
    return body;
  })().finally(() => gbfsInflight.delete(modeCacheKey(system)));
  gbfsInflight.set(modeCacheKey(system), job);
  try { return { body: await job, cache: 'MISS' }; }
  catch (err) { return { err, stale: hit }; }
}

async function handleGbfs(url, res) {
  const send = (status, body, cache) => {
    if (res.headersSent) return;
    const headers = { 'Content-Type': 'application/json; charset=utf-8' };
    if (cache) headers['x-gbfs-cache'] = cache;
    res.writeHead(status, headers);
    res.end(body);
  };
  const system = url.searchParams.get('system') || '';
  if (!Object.prototype.hasOwnProperty.call(GBFS_SYSTEMS, system)) {
    send(400, JSON.stringify({ error: 'invalid system' }), 'ERROR');
    return;
  }
  const r = await fetchGbfsBody(system);
  if (r.body) { send(200, r.body, r.cache); return; }
  if (r.stale) { send(200, r.stale.body, 'STALE'); return; }
  send(502, JSON.stringify({ error: 'upstream unavailable', detail: String((r.err && r.err.message) || r.err) }));
}

/* 气候风险工具箱：SDG 本地快照 provider（构建期由 work/fetch-climate-data.mjs 生成
   data/climate/sdg-indicators-v1.json），按 mtime 缓存解析结果，运行时零上游依赖 */
const CLIMATE_SNAPSHOT_PATH = join(ROOT, 'data', 'climate', 'sdg-indicators-v1.json');
let climateSnapCache = { mtimeMs: 0, data: null };
async function loadClimateSnapshot() {
  const st = await stat(CLIMATE_SNAPSHOT_PATH);
  if (!climateSnapCache.data || st.mtimeMs !== climateSnapCache.mtimeMs) {
    climateSnapCache = { mtimeMs: st.mtimeMs, data: JSON.parse(await readFile(CLIMATE_SNAPSHOT_PATH, 'utf8')) };
  }
  return climateSnapCache.data;
}

async function sendWebResponse(res, response) {
  if (res.destroyed) { await response.body?.cancel(); return; }
  res.writeHead(response.status, Object.fromEntries(response.headers));
  if (!response.body) { res.end(); return; }
  const reader = response.body.getReader();
  const cancel = () => { reader.cancel().catch(() => {}); };
  res.once('close', cancel);
  try {
    while (!res.destroyed) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!res.write(Buffer.from(value))) {
        await new Promise(resolve => {
          const done = () => {
            res.removeListener('drain', done);
            res.removeListener('close', done);
            resolve();
          };
          res.once('drain', done);
          res.once('close', done);
          if (res.destroyed) done();
        });
      }
    }
  } catch { res.destroy(); }
  finally {
    res.removeListener('close', cancel);
    reader.releaseLock();
    if (!res.destroyed && !res.writableEnded) res.end();
  }
}

async function handleRequest(req, res, url) {
  try {
    /* 健康出口：容器健康检查与前端离线横幅共用；effective 反映本次请求的实际数据模式 */
    if (url.pathname === '/api/health') {
      const store = reqCtx.getStore() || {};
      const mock = OFFLINE || store.mock;
      const man = mock ? loadSampleManifest() : null;
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({
        ok: true, service: 'earth-showroom',
        mode: OFFLINE ? 'mock' : 'online', effective: mock ? 'mock' : 'online',
        node: process.version, uptime_s: Math.round((Date.now() - BOOT_AT) / 1000),
        sample_cities: man ? (man.cities || []) : [],
        captured_at: man ? man.captured_at : null,
        time: new Date().toISOString(),
      }));
      return;
    }

    /* 天气代理：转成 Web Request 交给共享处理器，再把 Response 写回 */
    if (url.pathname === '/api/weather') {
      const webReq = new Request('http://localhost' + url.pathname + url.search, { method: req.method });
      const out = await handleWeather(webReq);
      await sendWebResponse(res, out);
      return;
    }

    /* 汇率代理：同上，与线上 Edge Function 共用 rates/core.mjs */
    if (url.pathname === '/api/rates') {
      const webReq = new Request('http://localhost' + url.pathname + url.search, { method: req.method });
      const out = await handleRates(webReq);
      await sendWebResponse(res, out);
      return;
    }

    /* 上帝视角代理：卫星 TLE（CelesTrak 无 CORS，需服务端中转） */
    if (url.pathname.startsWith('/api/celestrak/')) {
      await handleCelestrak(url.pathname.slice('/api/celestrak/'.length), res);
      return;
    }

    /* 上帝视角代理：即将发射的火箭（Launch Library 2） */
    if (url.pathname === '/api/launches') {
      await handleLaunches(res);
      return;
    }

    /* 上帝视角代理：活跃热带气旋（NOAA NHC） */
    if (url.pathname === '/api/cyclones') {
      await handleCyclones(res);
      return;
    }

    /* 上帝视角密钥代理：语音问答临时令牌（OpenAI Realtime） */
    if (url.pathname === '/api/voice/token') {
      await handleVoiceToken(req, res);
      return;
    }

    /* 上帝视角密钥代理：FIRMS 火灾 CSV / 配额校验 */
    if (url.pathname === '/api/firms') {
      await handleFirms(url, req, res);
      return;
    }
    if (url.pathname === '/api/firms/status') {
      await handleFirmsStatus(req, res);
      return;
    }

    /* 上帝视角代理：火线周界（NIFC WFIGS，美国境内，免密钥） */
    if (url.pathname === '/api/fires/perimeters') {
      await handleFirePerimeters(url, res);
      return;
    }

    /* 上帝视角代理：导航路线（OSRM on FOSSGIS，免密钥，1 req/s 节流） */
    if (url.pathname === '/api/route') {
      await handleRoute(url, res);
      return;
    }

    /* 上帝视角五轮代理：公共交通 GTFS-RT（.pb 透传）/ 共享单车 GBFS */
    if (url.pathname.startsWith('/api/gtfs/')) {
      await handleGtfs(url, res);
      return;
    }
    if (url.pathname === '/api/gbfs') {
      await handleGbfs(url, res);
      return;
    }

    /* ── 多智能体 LLM 代理（2026-10-05）：短期令牌交换 + 对话补全（tools 往返 / SSE 流式透传）──
       契约、密钥模型、限额与白名单见 supabase/functions/llm/core.mjs 头注 */
    if (url.pathname.startsWith('/api/llm/')) {
      let bodyText = '';
      if (req.method === 'POST') {
        const { text, tooLarge } = await readBodyCapped(req, 262144); /* ≤256KB（字节），与 llm/core.mjs 契约一致 */
        if (tooLarge) {
          if (!res.destroyed && !res.headersSent) {
            res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: false, error: 'body_too_large', message: '请求体过大（≤256KB）' }));
          }
          return;
        }
        bodyText = text;
      }
      /* 只转发必要请求头（密钥仅经 x-ge-key / authorization 进入内存，不落盘不写日志）。
         x-forwarded-for 不转发：客户端可伪造刷限流桶；本机语义固定为 'local'（Edge 由平台注入真实值） */
      const h = new Headers();
      for (const k of ['content-type', 'authorization', 'x-ge-key', 'x-ge-provider']) {
        if (req.headers[k]) h.set(k, req.headers[k]);
      }
      const webReq = new Request('http://localhost' + url.pathname + url.search,
        { method: req.method, headers: h, body: req.method === 'POST' ? bodyText : undefined });
      const out = await handleLlmRoute(webReq);
      await sendWebResponse(res, out);
      return;
    }

    /* ── 气候风险数据工具箱（SDG 13 气候行动主线，2026-10-05）：统一 /api/climate/* 风险契约 ──
       九条路由 heat/air/flood/cyclones/earthquakes/wildfire/disasters/sdg/status，
       契约、阈值、熔断与缓存策略见 supabase/functions/climate/core.mjs 头注 */
    if (url.pathname.startsWith('/api/climate/')) {
      /* 非 GET 会被 405：先排空请求体，避免未读流在 keep-alive 上触发客户端 ECONNRESET */
      if (req.method !== 'GET') req.resume();
      const webReq = new Request('http://localhost' + url.pathname + url.search, { method: req.method });
      const out = await handleClimateRoute(webReq, loadClimateSnapshot, climateContext());
      await sendWebResponse(res, out);
      return;
    }

    let path = decodeURIComponent(url.pathname);
    if (path.endsWith('/')) path += 'index.html';
    const file = normalize(join(ROOT, path));
    /* ROOT 已带尾部路径分隔符，前缀比对即可拦截目录穿越 */
    if (!file.startsWith(ROOT)) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream' });
    res.end(data);
  } catch (err) {
    /* 客户端可能中途断开（如刷新页面），此时响应对象已销毁，不能再写回 */
    const notFound = err && (err.code === 'ENOENT' || err.code === 'EISDIR');
    /* 路由只取 pathname：查询参数可能带敏感参数，不入日志 */
    let route = req.url;
    try { route = new URL(route, 'http://localhost').pathname; } catch { /* 解析失败保留原值 */ }
    /* 日志在写回判定之外，不受响应能否写回影响；标注 404/500 以免误读 */
    console.error('[serve] 请求处理失败:', req.method, route, '→ ' + (notFound ? 404 : 500), err);
    if (!res.destroyed && !res.headersSent) {
      res.writeHead(notFound ? 404 : 500, { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    if (!res.destroyed && !res.writableEnded) {
      res.end(notFound ? 'Not Found' : 'Server Error');
    }
  }
}

/* AsyncLocalStorage 传递单请求 mock 标记：离线 fetch 桩据此决定是否以样例替换数据源。
   进程级 OFFLINE 时所有请求皆 mock；单请求级由 ?mock=1 / x-ge-mode:mock 请求头触发。 */
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const mock = OFFLINE || url.searchParams.get('mock') === '1' || req.headers['x-ge-mode'] === 'mock';
  if (url.pathname.startsWith('/api/')) {
    res.setHeader('Vary', 'x-ge-mode');
    res.setHeader('x-ge-data-mode', mock ? 'sample' : 'live');
    const writeHead = res.writeHead;
    res.writeHead = function (status, headers) {
      if (mock) headers = { ...headers, 'Cache-Control': 'no-store' };
      return writeHead.call(this, status, headers);
    };
  }
  reqCtx.run({ mock }, () => handleRequest(req, res, url)).catch((err) => {
    console.error('[serve] 请求处理失败（外层）:', err);
    if (!res.destroyed && !res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    if (!res.destroyed && !res.writableEnded) res.end('Server Error');
  });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('地球展厅开发服务器已启动: http://localhost:' + PORT);
  console.log('数据模式: ' + (OFFLINE ? '离线演示（data/samples 冻结样例 · 零外联 · 前端显示模拟数据横幅）' : '在线（上游不可达时各端点按契约如实降级）'));
  console.log('健康检查: http://localhost:' + PORT + '/api/health');
  console.log('天气接口示例: http://localhost:' + PORT + '/api/weather?city=beijing');
  console.log('汇率接口示例: http://localhost:' + PORT + '/api/rates');
  console.log('卫星 TLE 示例: http://localhost:' + PORT + '/api/celestrak/stations');
  console.log('上帝视角扩展: /api/launches /api/cyclones /api/fires/perimeters /api/route /api/gtfs/:feed /api/gbfs');
  console.log('气候风险工具箱: /api/climate/heat|air|flood|cyclones|earthquakes|wildfire|disasters|sdg|status');
  console.log('智能体 LLM 代理: /api/llm/exchange /api/llm/chat（密钥仅服务端 env 或用户经 x-ge-key 自带；未配置时前端自动离线演示）');
});

/* 开发服务器兜底：边缘情况（如客户端断开）不应让整个服务器退出 */
process.on('uncaughtException', (err) => console.error('[serve] 未捕获异常（已忽略）:', err));
process.on('unhandledRejection', (err) => console.error('[serve] 未处理的 Promise 拒绝（已忽略）:', err));
