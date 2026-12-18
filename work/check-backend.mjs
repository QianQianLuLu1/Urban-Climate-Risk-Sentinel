import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createClimateContext, handleClimateRoute, __test } from '../supabase/functions/climate/core.mjs';
import { handleWeather } from '../supabase/functions/weather/core.mjs';
import { createSampleReplay } from '../supabase/functions/shared/samples.mjs';

const NOW = Date.parse('2026-11-15T07:15:00Z');
const root = fileURLToPath(new URL('../', import.meta.url));
const context = (fetch, options = {}) => createClimateContext({ fetch, now: () => NOW, env: () => '', ...options });
async function query(route, ctx, snapshot = async () => null) {
  const response = await handleClimateRoute(new Request('http://localhost/api/climate/' + route), snapshot, ctx);
  return { status: response.status, headers: response.headers, body: await response.json() };
}
async function withFixtureServer(extraEnv, run) {
  const probe = createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
  const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  const child = spawn(process.execPath, ['--import', new URL('./fixtures/backend-upstream.mjs', import.meta.url).href, 'serve.mjs'], {
    cwd: root, env: { ...process.env, GE_NO_ENV: '1', GE_OFFLINE: '0', GE_RECORD_SAMPLES: '0', PORT: String(port), ...extraEnv },
    stdio: ['ignore', 'ignore', 'pipe']
  });
  let stderr = ''; child.stderr.on('data', chunk => { stderr += chunk; });
  const base = 'http://127.0.0.1:' + port;
  try {
    let ready = false;
    for (let i = 0; i < 40; i++) {
      try { if ((await fetch(base + '/api/health')).ok) { ready = true; break; } } catch {}
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(ready, stderr);
    await run(base);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill(); await exited;
    }
  }
}
function airPayload(count = 24) {
  const end = Math.floor(NOW / 3600_000) * 3600_000;
  return {
    utc_offset_seconds: 8 * 3600,
    current: { time: '2026-11-15T15:00', pm2_5: 200 },
    hourly: {
      time: Array.from({ length: count }, (_, i) => new Date(end - (24 - i) * 3600_000 + 8 * 3600_000).toISOString().slice(0, 16)),
      pm2_5: Array(count).fill(20)
    }
  };
}

test('缺失数值保持缺失，真实零值保留', () => {
  for (const value of [null, undefined, '', ' ', false, [], {}, 'oops', Infinity]) assert.equal(__test.numOrNull(value), null);
  for (const value of [0, '0', ' 0 ']) assert.equal(__test.numOrNull(value), 0);
});

test('各时区转换为 UTC，异常未来时间拒绝', () => {
  const ctx = context(() => {});
  assert.equal(__test.upstreamTime('2026-11-15T15:00', 28800, ctx), '2026-11-15T07:00:00.000Z');
  assert.equal(__test.upstreamTime('2026-11-15T02:00', -18000, ctx), '2026-11-15T07:00:00.000Z');
  assert.equal(__test.upstreamTime('2026-11-15T16:00+09:00', 0, ctx), '2026-11-15T07:00:00.000Z');
  assert.throws(() => __test.upstreamTime('2026-11-16T07:00Z', 0, ctx));
  assert.throws(() => __test.upstreamTime('', 0, ctx));
});

test('非法坐标拒绝，合法零坐标保留', async () => {
  for (const pair of ['lat=0&lon=', 'lat=12abc&lon=30', 'lat=0x50&lon=1', 'lat=91&lon=80', 'lat=0&lon=181', 'lat=36']) {
    const req = new Request('http://localhost/?' + pair);
    assert.equal(__test.resolvePoint(req), null);
    assert.equal((await handleWeather(req)).status, 400);
  }
  for (const route of ['heat?lat=&lon=0', 'cyclones?lat=12junk&lon=0', 'disasters?city=unknown']) {
    const result = await query(route, context(() => assert.fail('invalid input must not fetch')));
    assert.equal(result.status, 400);
  }
  assert.equal(__test.resolvePoint(new Request('http://localhost/?lat=0&lon=0')).lat, 0);
});

test('洪涝全空返回失败，合法零值和预报序列保留且不评级', async () => {
  for (const value of [null, 0, 12]) {
    const ctx = context(async () => Response.json({ daily: {
      time: ['2026-11-15', '2026-11-16'], river_discharge: [value, null], river_discharge_median: [2, null]
    } }));
    const result = await query('flood?city=beijing', ctx);
    if (value === null) { assert.equal(result.status, 502); assert.equal(result.body.ok, false); }
    else {
      assert.equal(result.body.evidence.value, value);
      assert.equal(result.body.risk_level, null);
      assert.equal(result.body.assessment_status, 'insufficient');
      assert.equal(result.body.evidence.ratio, null);
      assert.equal(result.body.evidence.median_kind, 'forecast_ensemble');
      assert.equal(result.body.evidence.forecast.length, 2);
    }
  }
});

test('空气质量使用完整 24 小时均值，排除当前及未来时段', async () => {
  const data = airPayload();
  data.hourly.time.push('2026-11-15T15:00', '2026-11-16T15:00');
  data.hourly.pm2_5.push(999, 999);
  const result = await query('air?city=beijing', context(async () => Response.json(data)));
  assert.equal(result.body.evidence.value, 20);
  assert.equal(result.body.evidence.current_pm25, 200);
  assert.equal(result.body.evidence.sample_count, 24);
  assert.equal(result.body.risk_level, 'low');
  assert.equal(result.body.as_of, '2026-11-15T07:00:00.000Z');
  assert.equal(result.body.evidence.window_start, '2026-11-14T07:00:00.000Z');
});

test('缺测、重复小时和旧版 current-only 样例不能冒充完整均值', async () => {
  const incomplete = airPayload(23);
  const duplicate = airPayload(); duplicate.hourly.time[23] = duplicate.hourly.time[0];
  const missing = airPayload(); missing.hourly.pm2_5[4] = null;
  for (const data of [incomplete, duplicate, missing, { current: { time: '2026-11-15T07:00', pm2_5: 33 } }]) {
    const { body } = await query('air?city=beijing', context(async () => Response.json(data)));
    assert.equal(body.assessment_status, 'insufficient');
    assert.equal(body.risk_level, null);
    assert.ok(body.missing.length);
  }
});

test('WAQI 的 PM2.5 字段保留 AQI 单位和指数阈值', async () => {
  const ctx = context(async url => {
    if (String(url).includes('open-meteo')) throw new Error('primary unavailable');
    return Response.json({ status: 'ok', data: { iaqi: { pm25: { v: 80 } }, aqi: 90, time: { iso: '2026-11-15T15:00+08:00' } } });
  }, { env: name => name === 'CLIMATE_WAQI_TOKEN' ? 'testfixture00001' : '' });
  const { body } = await query('air?city=beijing', ctx);
  assert.equal(body.evidence.unit, 'US AQI');
  assert.equal(body.evidence.metric, 'pm25_aqi');
  assert.equal(body.risk_level, 'moderate');
});

test('SDG 只作为国家背景，保留指标年份和快照模式', async () => {
  const snap = JSON.parse(await readFile(new URL('../data/climate/sdg-indicators-v1.json', import.meta.url)));
  const { body } = await query('sdg?country=CN', context(() => assert.fail('No upstream required')), async () => snap);
  assert.equal(body.assessment_status, 'background');
  assert.equal(body.risk_level, null);
  assert.equal(body.data_mode, 'snapshot');
  assert.equal(body.evidence.indicators.find(i => i.code === 'EN.ATM.PM25.MC.M3').year, 2023);
});

test('北京只有 WFIGS 空结果时证据不足，错误响应不能当无火情', async () => {
  const empty = await query('wildfire?city=beijing', context(async () => Response.json({ features: [] })));
  assert.equal(empty.body.risk_level, null);
  assert.equal(empty.body.assessment_status, 'insufficient');
  assert.ok(empty.body.missing.some(note => note.includes('美国')));
  const malformed = await query('wildfire?city=beijing', context(async () => Response.json({ error: { code: 500 } })));
  assert.equal(malformed.body.ok, false);
});

test('FIRMS 密钥及 CSV 列识别，缺失周界源仍报告覆盖缺口', async () => {
  const ctx = context(async url => {
    if (String(url).includes('arcgis')) throw new Error('WFIGS unavailable');
    return new Response('latitude,longitude,frp\n39.9,116.4,17\n');
  }, { env: name => name === 'CLIMATE_FIRMS_MAP_KEY' ? 'abcdef0123456789abcdef0123456789' : '' });
  const { body } = await query('wildfire?city=beijing', ctx);
  assert.equal(body.evidence.hotspots_50km, 1);
  assert.equal(body.evidence.hotspot_max_frp, 17);
  assert.ok(body.missing.some(note => note.includes('WFIGS')));
});

test('地震缺失位置或震级不降为低风险，FIRMS 损坏行不当成无热点', async () => {
  for (const [mag, coordinates] of [[null, [116.4, 39.9]], [5, [null, null]]]) {
    const { body } = await query('earthquakes?city=beijing', context(async () => Response.json({ features: [
      { properties: { mag, time: NOW - 3600_000 }, geometry: { coordinates } }
    ] })));
    assert.equal(body.assessment_status, 'insufficient');
    assert.equal(body.risk_level, null);
    assert.ok(body.missing.length);
  }
  const ctx = context(async url => String(url).includes('arcgis') ? Response.json({ features: [] })
    : new Response('latitude,longitude,frp\n,,17\n'),
  { env: name => name === 'CLIMATE_FIRMS_MAP_KEY' ? 'abcdef0123456789' : '' });
  const { body } = await query('wildfire?city=beijing', ctx);
  assert.equal(body.risk_level, null);
  assert.ok(body.missing.some(note => note.includes('FIRMS')));
});

test('气旋一个海盆失败时保留来源缺口', async () => {
  const ctx = context(async url => {
    if (String(url).includes('noaa')) return Response.json({ activeStorms: [] });
    throw new Error('NMC unavailable');
  });
  const { body } = await query('cyclones?city=beijing', ctx);
  assert.equal(body.ok, true);
  assert.equal(body.assessment_status, 'insufficient');
  assert.equal(body.risk_level, null);
  assert.ok(body.missing.some(note => note.includes('西太平洋')));
});

test('GDACS 任一灾种请求失败时保留缺口', async () => {
  const ctx = context(async url => {
    if (String(url).endsWith('eventtype=FL')) throw new Error('flood unavailable');
    return Response.json({ features: [] });
  });
  const { body } = await query('disasters?city=beijing', ctx);
  assert.equal(body.risk_level, null);
  assert.ok(body.missing.some(note => note.includes('FL')));
});

test('GDACS 同事件几何去重、报告链接和缺失位置不误判低风险', async () => {
  const feature = geometry => ({ geometry, properties: { eventid: 1, episodeid: 1, eventtype: 'EQ', alertlevel: 'Red', url: { report: 'https://www.gdacs.org/report.aspx?eventid=1' } } });
  const polygon = feature({ type: 'Polygon', coordinates: [] });
  for (const located of [true, false]) {
    const ctx = context(async url => Response.json({ features: String(url).endsWith('eventtype=EQ')
      ? [polygon, ...(located ? [feature({ type: 'Point', coordinates: [116.4, 39.9] })] : []), polygon] : [] }));
    const { body } = await query('disasters?city=beijing', ctx);
    assert.equal(body.evidence.count_global, 1);
    assert.equal(body.risk_level, located ? 'severe' : null);
    if (located) { assert.equal(body.events.length, 1); assert.match(body.events[0].url, /^https:/); }
    else assert.ok(body.missing.some(note => note.includes('位置')));
  }
});

test('实时与样例并发隔离缓存、合并请求、熔断和来源标记', async () => {
  let liveCalls = 0, sampleCalls = 0;
  const payload = value => ({ daily: { time: ['2026-10-07'], river_discharge: [value], river_discharge_median: [value] } });
  const live = context(async () => { liveCalls++; await new Promise(r => setTimeout(r, 10)); return Response.json(payload(42)); });
  const sample = context(async () => { sampleCalls++; await new Promise(r => setTimeout(r, 10)); return Response.json(payload(2)); },
    { dataMode: 'sample', capturedAt: '2026-10-07T00:00:00Z' });
  const results = await Promise.all(Array.from({ length: 8 }, (_, i) => query('flood?city=beijing', i % 2 ? live : sample)));
  assert.equal(liveCalls, 1); assert.equal(sampleCalls, 1);
  for (let i = 0; i < results.length; i++) {
    assert.equal(results[i].body.evidence.value, i % 2 ? 42 : 2);
    assert.equal(results[i].body.data_mode, i % 2 ? 'live' : 'sample');
    if (!(i % 2)) {
      assert.equal(results[i].body.captured_at, '2026-10-07T00:00:00Z');
      assert.equal(results[i].body.as_of, '2026-10-07T00:00:00Z');
      assert.equal(results[i].headers.get('cache-control'), 'no-store');
    }
  }
  let failedCalls = 0;
  const failing = context(async () => { failedCalls++; await new Promise(r => setTimeout(r, 10)); throw new Error('fail'); });
  await Promise.all(Array.from({ length: 8 }, () => query('flood?city=beijing', failing)));
  assert.equal(failedCalls, 1);
  const { body: health } = await query('status', failing);
  assert.equal(health.sources.find(s => s.key === 'open-meteo-flood').fails, 1);
  await query('flood?city=beijing', failing); await query('flood?city=beijing', failing);
  assert.equal((await query('flood?city=beijing', failing)).status, 503);
  assert.equal(failedCalls, 3);
  assert.equal((await query('flood?city=beijing', sample)).body.evidence.value, 2);
});

test('上游故障仅在 2×TTL 内回退旧缓存，保留原获取时间', async () => {
  let now = NOW, fail = false;
  const ctx = context(async () => {
    if (fail) throw new Error('source unavailable');
    return Response.json({ daily: { time: ['2026-11-15'], river_discharge: [0] } });
  }, { now: () => now });
  const initial = await query('flood?city=beijing', ctx);
  fail = true; now += 3600_001;
  const stale = await query('flood?city=beijing', ctx);
  assert.equal(stale.body.stale, true);
  assert.equal(stale.body.fetched_at, initial.body.fetched_at);
  assert.equal(stale.body.as_of, initial.body.as_of);
  now += 3600_000;
  assert.equal((await query('flood?city=beijing', ctx)).status, 502);
});

test('坐标定位仅在坐标吻合时使用八城名称，邻近城市不冒用北京标签', () => {
  const resolve = point => __test.resolvePoint(new Request('http://localhost/?' + point));
  for (const point of ['lat=39.1333&lon=117.2', 'lat=38.0428&lon=114.5149']) {
    assert.equal(resolve(point).city, '');
  }
  assert.equal(resolve('lat=39.9042&lon=116.4074').city, '北京');
  assert.equal(resolve('city=beijing').city, '北京');
});

test('冻结样例按地点精确匹配，未知地点、缺坐标和缺一轴均不得借用其他城市', async () => {
  const manifest = JSON.parse(await readFile(root + 'data/samples/manifest.json', 'utf8'));
  const { lookupSample } = createSampleReplay(manifest, () => assert.fail());
  const forecast = 'https://api.open-meteo.com/v1/forecast?current=temperature_2m,weather_code';
  const air = 'https://air-quality-api.open-meteo.com/v1/air-quality?current=pm2_5,pm10,ozone,us_aqi&hourly=pm2_5&past_days=2&forecast_days=1';
  for (const endpoint of [forecast, air]) {
    for (const suffix of ['', '&latitude=39.9042xxx&longitude=116.4074', '&latitude=39.9042', '&latitude=31.2304&longitude=121.4737',
      '&latitude=30.5928&longitude=114.3055', '&latitude=23.1291&longitude=113.2644']) {
      assert.equal(lookupSample(new URL(endpoint + suffix)), null, suffix);
    }
    const bj = lookupSample(new URL(endpoint + '&latitude=39.9042&longitude=116.4074'));
    assert.equal(bj.lat, 39.9042);
    assert.equal(bj.lon, 116.4074);
  }
});

test('样例回放保留原始字节和日期，未知源失败', async () => {
  const raw = '{"time":"2020-01-01T00:00Z","value":0}';
  const replay = createSampleReplay({ routes: [{ host: 'example.test', path: '/x', pinned: [], file: 'fixture', kind: 'json' }] }, () => raw);
  assert.equal(await (await replay.replay('https://example.test/x')).text(), raw);
  assert.equal((await replay.replay('https://missing.test/x')).status, 503);
});

test('HTTP 入口保留外围功能，在线与 mock 交替，SSE 流式转发及断开释放', async () => {
  const probe = createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
  const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  const child = spawn(process.execPath, ['--import', new URL('./fixtures/backend-upstream.mjs', import.meta.url).href, 'serve.mjs'], {
    cwd: root, env: { ...process.env, GE_NO_ENV: '1', GE_OFFLINE: '0', GE_RECORD_SAMPLES: '0', PORT: String(port) },
    stdio: ['ignore', 'ignore', 'pipe']
  });
  let stderr = ''; child.stderr.on('data', chunk => { stderr += chunk; });
  const base = 'http://127.0.0.1:' + port;
  const get = (route, mock = false) => fetch(base + route, { headers: mock ? { 'x-ge-mode': 'mock' } : {}, signal: AbortSignal.timeout(6000) });
  try {
    let ready = false;
    for (let i = 0; i < 40; i++) {
      try { if ((await get('/api/health')).ok) { ready = true; break; } } catch {}
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(ready, stderr);
    for (const mock of [false, true, false, true]) {
      const response = await get('/api/climate/flood?city=beijing', mock);
      const body = await response.json();
      assert.equal(body.data_mode, mock ? 'sample' : 'live');
      if (!mock) assert.equal(body.evidence.value, 42);
      assert.equal(response.headers.get('x-ge-data-mode'), mock ? 'sample' : 'live');
    }
    const mixed = await Promise.all([get('/api/launches'), get('/api/launches', true)]);
    assert.equal((await mixed[0].json()).results[0].name, 'Backend test launch');
    assert.notEqual((await mixed[1].json()).results[0].name, 'Backend test launch');
    for (const route of ['/api/weather?city=beijing', '/api/rates', '/api/celestrak/stations',
      '/api/gtfs/ovapi', '/api/gbfs?system=boston', '/api/route?kind=car&from=116.4,39.9&to=116.5,40']) {
      const response = await get(route);
      assert.equal(response.status, 200, route + ': ' + await response.text());
    }
    const exchange = await fetch(base + '/api/llm/exchange', { method: 'POST', headers: { 'content-type': 'application/json', 'x-ge-key': 'sk-' + 'fixture'.repeat(5) }, body: '{}' });
    const token = await exchange.json();
    assert.equal(exchange.status, 200, JSON.stringify(token));
    const auth = { 'content-type': 'application/json', authorization: 'Bearer ' + token.token };
    const chat = () => fetch(base + '/api/llm/chat', { method: 'POST', headers: auth, body: JSON.stringify({ messages: [{ role: 'user', content: 'test' }], stream: true }) });
    const response = await chat();
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /event-stream/);
    const reader = response.body.getReader();
    const first = await reader.read(); assert.match(new TextDecoder().decode(first.value), /data:/);
    await reader.cancel();
    await new Promise(resolve => setTimeout(resolve, 80));
    const again = await chat(); assert.equal(again.status, 200); await again.body.cancel();
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill(); await exited;
    }
  }
});


test('OpenAI Client Secrets 方法、大小、模型、响应结构与分桶冷却', async () => {
  await withFixtureServer({}, async (base) => {
    const key = (tag) => 'sk-' + tag + 'a'.repeat(20);
    const post = (k, body = JSON.stringify({ model: 'gpt-realtime-2' })) => fetch(base + '/api/voice/token', {
      method: 'POST', headers: { 'x-ge-key': k, 'Content-Type': 'application/json' }, body
    });
    const get = await fetch(base + '/api/voice/token', { headers: { 'x-ge-key': key('valid') } });
    assert.equal(get.status, 405); assert.equal(get.headers.get('allow'), 'POST');
    assert.equal((await post(key('valid'), '{"model":"' + 'a'.repeat(4097) + '"}')).status, 413);
    assert.equal((await post(key('valid'), '{')).status, 400);
    assert.equal((await post(key('valid'), JSON.stringify({ model: 'unknown' }))).status, 400);
    assert.equal((await post(key('401'))).status, 401);
    assert.equal((await post(key('403'))).status, 401);
    const limited = key('429');
    assert.equal((await post(limited)).status, 429);
    assert.equal((await post(limited)).status, 429);
    const valid = await post(key('valid'));
    assert.equal(valid.status, 200);
    const token = await valid.json();
    assert.equal(token.value, 'ek_fixture_ephemeral_token');
    assert.ok(Number.isInteger(token.expires_at) && token.expires_at > Math.floor(Date.now() / 1000));
    assert.equal(JSON.stringify(token).includes(key('valid')), false);
    assert.equal((await post(key('invalid'))).status, 502);
    assert.equal((await post(key('missing'))).status, 502);
    assert.equal((await post(key('noninteger'))).status, 502);
    assert.equal((await post(key('expired'))).status, 502);
  });
});

test('Launch Library 2 严格 schema、坐标过滤与合法空数组', async () => {
  await withFixtureServer({}, async (base) => {
    const response = await fetch(base + '/api/launches');
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.count, 1); assert.equal(body.results.length, 1);
    assert.equal(body.skipped, 3); assert.equal(body.stale, false);
    assert.ok(Number.isFinite(Date.parse(body.fetched_at)));
    const hit = await fetch(base + '/api/launches');
    assert.equal(hit.headers.get('x-launches-cache'), 'HIT');
    assert.equal((await hit.json()).fetched_at, body.fetched_at);
  });
  for (const [scenario, status] of [['malformed', 502], ['nonarray', 502], ['empty', 200]]) {
    await withFixtureServer({ GE_TEST_LL2_SCENARIO: scenario }, async (base) => {
      const response = await fetch(base + '/api/launches');
      assert.equal(response.status, status);
      const body = await response.json();
      if (status === 200) { assert.equal(body.count, 0); assert.deepEqual(body.results, []); }
    });
  }
});

test('Launch Library 2 stale 仅保留 30 分钟且保留原获取时间', async () => {
  await withFixtureServer({ GE_TEST_LL2_STALE: '1' }, async (base) => {
    const first = await (await fetch(base + '/api/launches')).json();
    const stale = await fetch(base + '/api/launches');
    assert.equal(stale.status, 200); assert.equal(stale.headers.get('x-launches-cache'), 'STALE-ERROR');
    const staleBody = await stale.json();
    assert.equal(staleBody.stale, true); assert.equal(staleBody.fetched_at, first.fetched_at);
    assert.equal((await fetch(base + '/api/launches')).status, 502);
  });
});

test('GTFS 后端校验 MIME、空响应、大小、状态码与缓存元数据', async () => {
  await withFixtureServer({}, async (base) => {
    const first = await fetch(base + '/api/gtfs/ovapi');
    assert.equal(first.status, 200); assert.equal(first.headers.get('cache-control'), 'no-store');
    assert.ok(Number.isFinite(Date.parse(first.headers.get('x-gtfs-fetched-at'))));
    const bytes = Buffer.from(await first.arrayBuffer());
    const hit = await fetch(base + '/api/gtfs/ovapi');
    assert.equal(hit.headers.get('x-gtfs-cache'), 'HIT');
    assert.deepEqual(Buffer.from(await hit.arrayBuffer()), bytes);
    assert.equal((await fetch(base + '/api/gtfs/unknown')).status, 400);
  });
  await withFixtureServer({ GE_TEST_GTFS_SCENARIO: 'errors' }, async (base) => {
    const expected = {
      mbta: 'invalid_content_type', capmetro: 'invalid_content_type', metrotransit: 'invalid_content_type',
      hsl: 'empty_feed', entur: 'feed_too_large', translink: 'upstream_http'
    };
    for (const [feed, code] of Object.entries(expected)) {
      const response = await fetch(base + '/api/gtfs/' + feed);
      assert.equal(response.status, 502, feed);
      assert.equal((await response.json()).code, code, feed);
      assert.equal(response.headers.get('cache-control'), 'no-store');
    }
    assert.equal((await fetch(base + '/api/gtfs/ovapi')).status, 200);
  });
  await withFixtureServer({ GE_TEST_GTFS_SCENARIO: 'network' }, async (base) => {
    const response = await fetch(base + '/api/gtfs/ovapi');
    assert.equal(response.status, 502); assert.equal((await response.json()).code, 'network_error');
  });
});

test('GTFS stale 边界保留字节与获取时间，超窗返回 502', async () => {
  await withFixtureServer({ GE_TEST_GTFS_STALE: '1' }, async (base) => {
    const first = await fetch(base + '/api/gtfs/ovapi');
    const firstBytes = Buffer.from(await first.arrayBuffer());
    const fetchedAt = first.headers.get('x-gtfs-fetched-at');
    const stale = await fetch(base + '/api/gtfs/ovapi');
    assert.equal(stale.status, 200); assert.equal(stale.headers.get('x-gtfs-cache'), 'STALE');
    assert.equal(stale.headers.get('x-gtfs-fetched-at'), fetchedAt);
    assert.deepEqual(Buffer.from(await stale.arrayBuffer()), firstBytes);
    const expired = await fetch(base + '/api/gtfs/ovapi');
    assert.equal(expired.status, 502); assert.equal((await expired.json()).code, 'stale_expired');
  });
});
