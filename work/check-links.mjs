/* 外链可访问性检查：抽取 index.html / serve.mjs 中的 http(s) URL 并逐一探测。
   普通源 HEAD 优先，405/501 回退 Range GET；业务源按运行时方法与参数探测；
   OpenAI Realtime 端点按无凭据 POST 探测，401/403 表示可达但需鉴权。 */
const files = ['index.html', 'serve.mjs'];
const urls = new Set();
for (const f of files) {
  const text = await import('node:fs').then((fs) => fs.promises.readFile(f, 'utf8'));
  for (const m of text.matchAll(/https?:\/\/[^\s'"`<>)\]]+/g)) {
    const u = m[0].replace(/[.,;]+$/, '');
    if (/^https?:\/\/(localhost|127\.)/i.test(u)) continue;
    if (u.includes('${')) continue;
    urls.add(u);
  }
}
const nonRequests = new Set(['http://www.w3.org/2000/svg', 'https://gibs.earthdata.nasa.gov/']);
const GE_UA = 'earth-exhibit-local/1.0 (local development)';
const CELESTRAK_UA = 'earth-exhibit-celestrak-proxy/1.0 (+https://localhost)';
const LL2_UA = 'earth-exhibit-launch-proxy/1.0';
const gtfsHosts = new Set([
  'cdn.mbta.com', 'data.texas.gov', 'svc.metrotransit.org', 'realtime.hsl.fi',
  'gtfs.ovapi.nl', 'api.entur.io', 'gtfsrt.api.translink.com.au'
]);
console.log('URL 来源字符串:', urls.size, '（非请求', nonRequests.size, '）');
let bad = 0;
for (const raw of urls) {
  if (nonRequests.has(raw)) { console.log('NON-REQUEST'.padEnd(10), '    0ms', raw); continue; }
  const t0 = Date.now();
  let status = 'ERR', note = '';
  try {
    const url = new URL(raw);
    let finalUrl = raw, authBoundary = false;
    let request = { method: 'HEAD', signal: AbortSignal.timeout(20000) };
    if (url.hostname === 'api.openai.com' && ['/v1/realtime/client_secrets', '/v1/realtime/calls'].includes(url.pathname)) {
      authBoundary = true;
      request = {
        method: 'POST',
        headers: { 'Content-Type': url.pathname.endsWith('client_secrets') ? 'application/json' : 'application/sdp' },
        body: url.pathname.endsWith('client_secrets') ? '{}' : '',
        signal: AbortSignal.timeout(20000)
      };
    } else if (url.hostname === 'api.open-meteo.com' && url.pathname === '/v1/forecast') {
      url.searchParams.set('latitude', '39.9042');
      url.searchParams.set('longitude', '116.4074');
      url.searchParams.set('current', 'temperature_2m,weather_code');
      url.searchParams.set('timezone', 'auto');
      finalUrl = url.href;
      request = { method: 'GET', signal: AbortSignal.timeout(20000) };
    } else if (url.hostname === 'celestrak.org' && url.pathname === '/NORAD/elements/gp.php') {
      url.searchParams.set('GROUP', 'stations');
      url.searchParams.set('FORMAT', 'tle');
      finalUrl = url.href;
      request = { method: 'GET', headers: { 'User-Agent': CELESTRAK_UA }, signal: AbortSignal.timeout(20000) };
    } else if (gtfsHosts.has(url.hostname)) {
      const headers = { 'User-Agent': GE_UA };
      if (url.hostname === 'api.entur.io') headers['ET-Client-Name'] = 'earth-exhibit-local';
      request = { method: 'GET', headers, signal: AbortSignal.timeout(20000) };
    } else if (url.hostname === 'll.thespacedevs.com' && url.pathname === '/2.2.0/launch/upcoming/') {
      url.searchParams.set('limit', '25');
      url.searchParams.set('hide_recent_previous', 'true');
      finalUrl = url.href;
      request = { method: 'GET', headers: { 'User-Agent': LL2_UA }, signal: AbortSignal.timeout(20000) };
    }
    let res = await fetch(url, request);
    if (request.method === 'HEAD' && (res.status === 405 || res.status === 501)) {
      res.body?.cancel?.();
      request = { method: 'GET', headers: { Range: 'bytes=0-0' }, signal: AbortSignal.timeout(20000) };
      res = await fetch(url, request);
    }
    res.body?.cancel?.();
    status = 'HTTP ' + res.status;
    if (authBoundary && (res.status === 401 || res.status === 403)) note = ' <-- 可达但需鉴权';
    else if (!res.ok && res.status >= 400) { bad++; note = ' <-- FAIL'; }
    console.log(status.padEnd(10), request.method.padEnd(4), String(Date.now() - t0).padStart(5) + 'ms',
      raw + (finalUrl === raw ? '' : ' -> ' + finalUrl) + note);
  } catch (e) {
    status = 'ERR ' + (e.cause?.code || e.message).slice(0, 40);
    bad++; note = ' <-- FAIL';
    console.log(status.padEnd(10), '     ', String(Date.now() - t0).padStart(5) + 'ms', raw + note);
  }
}
console.log(bad ? `\n${bad} 个失败` : '\n全部通过');
