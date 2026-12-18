/* Run with Node, or Deno with read-only access to data/china/places-v1.json.
 * No network or credentials. Check all directory locations at the upstream request
 * boundary, including cache isolation between nearby locations. */
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { handleWeather } from '../supabase/functions/weather/core.mjs';
import { createClimateContext, handleClimateRoute } from '../supabase/functions/climate/core.mjs';
import { createSampleReplay } from '../supabase/functions/shared/samples.mjs';

const data = JSON.parse(readFileSync(new URL('../data/china/places-v1.json', import.meta.url), 'utf8'));
const priorFetch = globalThis.fetch;
const requests = [];
const request = path => new Request('http://localhost/api/' + path);
const stub = async input => {
  const url = new URL(input);
  requests.push([url.hostname, url.pathname, Number(url.searchParams.get('latitude')), Number(url.searchParams.get('longitude'))]);
  return Response.json({ current: { temperature_2m: 10, weather_code: 0, time: '2026-11-15T15:00' },
    daily: { temperature_2m_max:[14], temperature_2m_min:[6] }, utc_offset_seconds: 28800 });
};
const context = createClimateContext({fetch:stub, now: () => Date.parse('2026-11-15T07:05Z'), env: () => ''});
const heat = search => handleClimateRoute(request('climate/heat?' + search), async () => null, context);
const weather = search => handleWeather(request('weather?' + search));

try {
  globalThis.fetch = stub;
  for (const {ref, lat, lon, zh} of data.places) {
    const args = ref === 'beijing' ? 'city=beijing' : new URLSearchParams({lat,lon}).toString();
    const expected = ['api.open-meteo.com','/v1/forecast',lat,lon];
    const w = await (await weather(args)).json();
    assert.equal(w.ok, true, zh);
    assert.equal(w.city, ref === 'beijing' ? 'beijing' : '', zh);
    const h = await (await heat(args)).json();
    assert.equal(h.ok, true, zh);
    assert.equal(h.city, ref === 'beijing' ? '北京' : '', zh);
    assert.deepEqual(h.geometry, {lat,lon}, zh);
    assert.deepEqual(requests.splice(0), [expected,expected], zh);
  }
  for (const value of ['lat=&lon=20','lat=20x&lon=0','lat=90.01&lon=0','lat=0&lon=181','city=unknown','lat=4']) {
    assert.equal((await weather(value)).status,400);
    assert.equal((await heat(value)).status,400);
  }
  assert.equal(requests.length,0);
  // Older WFIGS samples use a single bounding-box fixture. It cannot answer new locations.
  let perimeterRequests = 0;
  const offline = createClimateContext({
    dataMode: 'sample', capturedAt: '2026-11-15T07:05Z', env: () => '',
    fetch: async () => { ++perimeterRequests; return Response.json({ features: [] }); }
  });
  const fire = search => handleClimateRoute(request('climate/wildfire?' + search), async () => null, offline);
  for (const key of ['lat=34.7578&lon=113.6486','lat=39.9042&lon=116.4075']) {
    const missing = await fire(key);
    assert.equal(missing.status,503);
    assert.equal((await missing.json()).ok,false);
  }
  assert.equal(perimeterRequests,0);
  assert.equal((await fire('city=beijing')).status,200);
  assert.equal(perimeterRequests,1);
  const frozen = createSampleReplay({routes:[{host:'api.open-meteo.com',path:'/v1/forecast',
    pinned:[],lat:39.9042,lon:116.4074,file:'beijing'}]}, () => '{}');
  const sample = pair => frozen.replay('https://api.open-meteo.com/v1/forecast?' + pair);
  assert.equal((await sample('latitude=39.9042&longitude=116.4074')).status,200);
  assert.equal((await sample('latitude=39.9042&longitude=116.4075')).status,503);
  assert.equal((await sample('latitude=31.2222&longitude=121.4581')).status,503);
  console.log('[location] Passed ' + data.places.length + ' weather and climate pairs, invalid inputs and sample isolation');
} finally {
  globalThis.fetch = priorFetch;
}
