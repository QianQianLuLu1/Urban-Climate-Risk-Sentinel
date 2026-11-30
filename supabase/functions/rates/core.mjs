/* 汇率代理核心 —— 供 Supabase Edge Function（Deno）与本地开发服务器 serve.mjs（Node）共用。
   仅使用 Web 标准 API（fetch / Request / Response），不依赖任何运行时专有接口。
   说明：数据源 ExchangeRate-API 开放端点与 Frankfurter（欧洲央行参考汇率）均免密钥，
   本文件不包含任何凭据；若日后更换为需要密钥的服务商，
   API Key 一律从运行时环境变量读取（Deno.env.get / process.env），绝不写入源码。 */

/* 展签涉及的全部货币（精选八城 + 193 个会员国首都；除本币 CNY 外 141 种）：
   固定白名单，不接受任意传参，避免代理成为可任意指定币种的开放汇率转发器。 */
const BASE = 'CNY';
const SYMBOLS = [
  'AED', 'AFN', 'ALL', 'AMD', 'AOA', 'ARS', 'AUD', 'AZN', 'BAM', 'BBD',
  'BDT', 'BGN', 'BHD', 'BIF', 'BND', 'BOB', 'BRL', 'BSD', 'BTN', 'BWP',
  'BYN', 'BZD', 'CAD', 'CDF', 'CHF', 'CLP', 'COP', 'CRC', 'CUP', 'CVE',
  'CZK', 'DJF', 'DKK', 'DOP', 'DZD', 'EGP', 'ERN', 'ETB', 'EUR', 'FJD',
  'GBP', 'GEL', 'GHS', 'GMD', 'GNF', 'GTQ', 'GYD', 'HNL', 'HTG', 'HUF',
  'IDR', 'ILS', 'INR', 'IQD', 'IRR', 'ISK', 'JMD', 'JOD', 'JPY', 'KES',
  'KGS', 'KHR', 'KMF', 'KPW', 'KRW', 'KWD', 'KZT', 'LAK', 'LBP', 'LKR',
  'LRD', 'LSL', 'LYD', 'MAD', 'MDL', 'MGA', 'MKD', 'MMK', 'MNT', 'MRU',
  'MUR', 'MVR', 'MWK', 'MXN', 'MYR', 'MZN', 'NAD', 'NGN', 'NIO', 'NOK',
  'NPR', 'NZD', 'OMR', 'PAB', 'PEN', 'PGK', 'PHP', 'PKR', 'PLN', 'PYG',
  'QAR', 'RON', 'RSD', 'RUB', 'RWF', 'SAR', 'SBD', 'SCR', 'SDG', 'SEK',
  'SGD', 'SLE', 'SOS', 'SRD', 'SSP', 'STN', 'SYP', 'SZL', 'THB', 'TJS',
  'TMT', 'TND', 'TOP', 'TRY', 'TTD', 'TZS', 'UAH', 'UGX', 'USD', 'UYU',
  'UZS', 'VES', 'VND', 'VUV', 'WST', 'XAF', 'XCD', 'XOF', 'YER', 'ZAR',
  'ZMW'
];

const UPSTREAM_TIMEOUT_MS = 5000;

/* 跨域：与天气代理一致，部署后可用环境变量收紧到站点域名，如 supabase secrets set ALLOWED_ORIGIN=https://你的站点 */
function allowedOrigin() {
  try {
    if (typeof Deno !== 'undefined' && Deno.env) return Deno.env.get('ALLOWED_ORIGIN') || '*';
    if (typeof process !== 'undefined' && process.env) return process.env.ALLOWED_ORIGIN || '*';
  } catch (_) { /* 环境变量不可读时使用默认值 */ }
  return '*';
}

/* 汇率为日更数据，缓存时长长于天气（600s） */
function json(body, status) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': allowedOrigin(),
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      /* BUG-1 修复：错误响应禁止缓存（此前非 200 也被浏览器缓存 30 分钟，重试失效） */
      'Cache-Control': status === 200 ? 'public, max-age=1800' : 'no-store'
    }
  });
}

function fetchWithTimeout(url) {
  return fetch(url, { signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
}

/* 主上游：ExchangeRate-API 开放端点（免密钥，每日更新，覆盖全部展签货币）。
   响应 rates[X] = 1 单位人民币兑 X 货币的数量。 */
async function fetchFromErApi() {
  const res = await fetchWithTimeout('https://open.er-api.com/v6/latest/' + BASE);
  if (!res.ok) throw new Error('upstream_error');
  const data = await res.json();
  if (!data || data.result !== 'success' || data.base_code !== BASE || !data.rates) {
    throw new Error('upstream_error');
  }
  return { rates: data.rates, updatedAt: data.time_last_update_utc || '' };
}

/* 备用上游：Frankfurter（欧洲央行参考汇率，免密钥，工作日更新），主源失败时兜底。
   不传 symbols：其支持币种仅为白名单子集，拉全量后由下方统一过滤，
   避免部分冷门币种导致整次请求失败。 */
async function fetchFromFrankfurter() {
  const url = 'https://api.frankfurter.dev/v1/latest?base=' + BASE;
  const res = await fetchWithTimeout(url);
  if (!res.ok) throw new Error('upstream_error');
  const data = await res.json();
  if (!data || !data.rates) throw new Error('upstream_error');
  return { rates: data.rates, updatedAt: data.date || '' };
}

export async function handleRates(req) {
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

  /* 依次尝试主 / 备上游；超时与失败分开上报，便于前端与日志区分降级原因 */
  let payload = null;
  let timedOut = false;
  for (const fetcher of [fetchFromErApi, fetchFromFrankfurter]) {
    try {
      payload = await fetcher();
      break;
    } catch (err) {
      if (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) timedOut = true;
    }
  }
  if (!payload) {
    return json({ ok: false, error: timedOut ? 'upstream_timeout' : 'upstream_error' }, timedOut ? 504 : 502);
  }

  const rates = {};
  for (const sym of SYMBOLS) {
    const v = payload.rates[sym];
    if (typeof v === 'number' && isFinite(v) && v > 0) rates[sym] = Math.round(v * 1e6) / 1e6;
  }
  if (Object.keys(rates).length === 0) return json({ ok: false, error: 'upstream_error' }, 502);

  return json({
    ok: true,
    base: BASE,
    rates,
    updatedAt: payload.updatedAt
  }, 200);
}
