/* 天气代理核心 —— 供 Supabase Edge Function（Deno）与本地开发服务器 serve.mjs（Node）共用。
   仅使用 Web 标准 API（fetch / Request / Response），不依赖任何运行时专有接口。
   说明：当前数据源 Open-Meteo 免密钥，本文件不包含任何凭据；
   若日后更换为需要密钥的服务商（和风天气 / OpenWeatherMap 等），
   API Key 一律从运行时环境变量读取（Deno.env.get / process.env），绝不写入源码。 */

/* 展签八城白名单：id → 经纬度（与 index.html 内 data-cities 保持一致）。
   白名单内的城市 id 直接使用映射坐标；其余请求需携带经纬度参数
   （世界首都和中国全境），经范围校验后转发，避免开放转发滥用。 */
const CITIES = new Map([
  ['beijing', { lat: 39.9042, lon: 116.4074 }],
  ['tokyo', { lat: 35.6762, lon: 139.6503 }],
  ['singapore', { lat: 1.3521, lon: 103.8198 }],
  ['paris', { lat: 48.8566, lon: 2.3522 }],
  ['london', { lat: 51.5074, lon: -0.1278 }],
  ['newyork', { lat: 40.7128, lon: -74.006 }],
  ['rio', { lat: -22.9068, lon: -43.1729 }],
  ['sydney', { lat: -33.8688, lon: 151.2093 }]
]);

/* WMO 天气码 → 中文状况（覆盖 Open-Meteo 全部取值） */
const WMO = {
  0: '晴', 1: '大部晴朗', 2: '晴间多云', 3: '阴',
  45: '雾', 48: '雾凇',
  51: '轻毛毛雨', 53: '毛毛雨', 55: '浓毛毛雨',
  56: '冻毛毛雨', 57: '强冻毛毛雨',
  61: '小雨', 63: '中雨', 65: '大雨',
  66: '冻雨', 67: '强冻雨',
  71: '小雪', 73: '中雪', 75: '大雪', 77: '雪粒',
  80: '小阵雨', 81: '阵雨', 82: '强阵雨',
  85: '小阵雪', 86: '阵雪',
  95: '雷阵雨', 96: '雷阵雨伴冰雹', 99: '雷阵雨伴大冰雹'
};

const UPSTREAM_TIMEOUT_MS = 5000;

function condFor(code) {
  return Object.prototype.hasOwnProperty.call(WMO, code) ? WMO[code] : '—';
}

/* 跨域：部署后可用环境变量收紧到站点域名，如 supabase secrets set ALLOWED_ORIGIN=https://你的站点 */
function allowedOrigin() {
  try {
    if (typeof Deno !== 'undefined' && Deno.env) return Deno.env.get('ALLOWED_ORIGIN') || '*';
    if (typeof process !== 'undefined' && process.env) return process.env.ALLOWED_ORIGIN || '*';
  } catch (_) { /* 环境变量不可读时使用默认值 */ }
  return '*';
}

function json(body, status) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': allowedOrigin(),
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      /* BUG-1 修复：错误响应禁止缓存（此前 400/405/502/504 也被浏览器缓存 10 分钟，
         导致断网恢复后前端「重试」按钮在缓存窗口内完全失效） */
      'Cache-Control': status === 200 ? 'public, max-age=600' : 'no-store'
    }
  });
}

export async function handleWeather(req) {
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
  if (req.method !== 'GET') return json({ ok: false, error: 'method_not_allowed' }, 405);

  let id = '', lat = NaN, lon = NaN;
  try {
    const params = new URL(req.url).searchParams;
    id = (params.get('city') || '').trim().toLowerCase();
    const coordinate = value => /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value?.trim() || '') ? Number(value) : NaN;
    lat = coordinate(params.get('lat'));
    lon = coordinate(params.get('lon'));
  } catch (_) { /* 保持空值 */ }
  /* 白名单 id 命中直接用其坐标；未命中时接受经纬度参数（世界首都和中国全境），
     范围外的垃圾取值一律拒绝，仅放行合法坐标做天气转发。 */
  const inRange = Number.isFinite(lat) && Number.isFinite(lon)
    && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
  const city = CITIES.get(id) || (inRange
    ? { lat: Math.round(lat * 1e4) / 1e4, lon: Math.round(lon * 1e4) / 1e4 }
    : null);
  if (!city) return json({ ok: false, error: 'invalid_city' }, 400);

  const upstream = 'https://api.open-meteo.com/v1/forecast'
    + '?latitude=' + city.lat + '&longitude=' + city.lon
    + '&current=temperature_2m,weather_code&timezone=auto';

  let res;
  try {
    res = await fetch(upstream, { signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
  } catch (err) {
    const timedOut = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
    return json({ ok: false, error: timedOut ? 'upstream_timeout' : 'upstream_error' }, timedOut ? 504 : 502);
  }
  if (!res.ok) return json({ ok: false, error: 'upstream_error' }, 502);

  let data;
  try { data = await res.json(); } catch (_) { return json({ ok: false, error: 'upstream_error' }, 502); }
  const cur = data && data.current;
  if (!cur || typeof cur.temperature_2m !== 'number' || typeof cur.weather_code !== 'number') {
    return json({ ok: false, error: 'upstream_error' }, 502);
  }

  return json({
    ok: true,
    city: id,
    temp: Math.round(cur.temperature_2m * 10) / 10,
    code: cur.weather_code,
    cond: condFor(cur.weather_code),
    observedAt: cur.time || ''
  }, 200);
}
