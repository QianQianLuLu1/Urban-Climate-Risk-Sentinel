// Loaded only by check-backend's child process. Every upstream response is deterministic.
const realNow = Date.now.bind(Date);
let ll2Calls = 0, gtfsCalls = 0, dateCalls = 0;
const staleStep = process.env.GE_TEST_LL2_STALE === '1' ? 16 * 60_000 : 70_000;
if (process.env.GE_TEST_LL2_STALE === '1' || process.env.GE_TEST_GTFS_STALE === '1') {
  Date.now = () => realNow() + Math.floor(++dateCalls / 2) * staleStep;
}
const gtfsHosts = new Set(['cdn.mbta.com', 'data.texas.gov', 'svc.metrotransit.org', 'realtime.hsl.fi', 'gtfs.ovapi.nl', 'api.entur.io', 'gtfsrt.api.translink.com.au']);
function gtfsFixtureBytes() {
  const chunks = [];
  const vi = (n) => { n = Math.floor(Math.abs(Number(n))); do { let b = n & 127; n = Math.floor(n / 128); if (n) b |= 128; chunks.push(b); } while (n); };
  const tag = (f, w) => vi((f << 3) | w);
  const num = (f, n) => { tag(f, 0); vi(n); };
  const bytes = (f, arr) => { tag(f, 2); vi(arr.length); chunks.push(...arr); };
  const str = (f, s) => bytes(f, Array.from(new TextEncoder().encode(s)));
  const f32 = (f, n) => { tag(f, 5); const b = new Uint8Array(4); new DataView(b.buffer).setFloat32(0, n, true); chunks.push(...b); };
  const message = (f, build) => { const start = chunks.length; build(); const body = chunks.splice(start); bytes(f, body); };
  const now = Math.floor(realNow() / 1000);
  message(1, () => { str(1, '2.0'); num(2, 0); num(3, now); });
  message(2, () => {
    str(1, 'fixture-v1');
    message(4, () => {
      message(1, () => str(5, 'R1'));
      message(2, () => { f32(1, 39.9042); f32(2, 116.4074); f32(3, 45); f32(5, 12.5); });
      num(4, 2); num(5, now);
      message(8, () => { str(1, 'fixture-bus'); str(2, 'Fixture bus'); });
    });
  });
  return new Uint8Array(chunks);
}

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (url.hostname === 'flood-api.open-meteo.com') return Response.json({ daily: {
    time: ['2026-11-15'], river_discharge: [42], river_discharge_median: [41]
  } });
  if (url.hostname === 'api.open-meteo.com') return Response.json({ current: { temperature_2m: 18, weather_code: 0, time: '2026-11-15T07:00' } });
  if (url.hostname === 'open.er-api.com') return Response.json({ result: 'success', base_code: 'CNY', rates: { USD: 0.14, EUR: 0.13 } });
  if (url.hostname === 'll.thespacedevs.com') {
    if (process.env.GE_TEST_LL2_STALE === '1') {
      ll2Calls++;
      if (ll2Calls > 1) throw new Error('LL2 unavailable');
    }
    const scenario = process.env.GE_TEST_LL2_SCENARIO || '';
    if (scenario === 'malformed') return Response.json({});
    if (scenario === 'nonarray') return Response.json({ results: {} });
    if (scenario === 'empty') return Response.json({ results: [] });
    return Response.json({ results: [
      { id: 'test', name: 'Backend test launch', pad: { latitude: 28, longitude: -80 } },
      { id: 'zero', name: 'Null island must be skipped', pad: { latitude: null, longitude: null } },
      { id: 'range', name: 'Out of range must be skipped', pad: { latitude: 91, longitude: 0 } },
      { id: 'nopad', name: 'Missing pad must be skipped' }
    ] });
  }
  if (url.hostname === 'api.openai.com' && url.pathname === '/v1/realtime/client_secrets') {
    const auth = String((init.headers && (init.headers.Authorization || init.headers.authorization)) || '');
    if (auth.includes('401')) return new Response(null, { status: 401 });
    if (auth.includes('403')) return new Response(null, { status: 403 });
    if (auth.includes('429')) return new Response(null, { status: 429 });
    if (auth.includes('invalid')) return Response.json({ value: '', expires_at: Math.floor(Date.now() / 1000) + 600 });
    if (auth.includes('missing')) return Response.json({ value: 'ek_fixture_ephemeral_token' });
    if (auth.includes('noninteger')) return Response.json({ value: 'ek_fixture_ephemeral_token', expires_at: 'soon' });
    if (auth.includes('expired')) return Response.json({ value: 'ek_fixture_ephemeral_token', expires_at: 1 });
    return Response.json({ value: 'ek_fixture_ephemeral_token', expires_at: Math.floor(Date.now() / 1000) + 600 });
  }
  if (url.hostname === 'celestrak.org') return new Response('ISS (ZARYA)\n1 25544U 98067A   26319.50000000  .0001000  00000-0  18000-3 0  9991\n2 25544  51.6400 100.0000 0001000 100.0000 100.0000 15.50000000123456\n');
  if (gtfsHosts.has(url.hostname)) {
    if (url.hostname === 'gtfs.ovapi.nl' && process.env.GE_TEST_GTFS_STALE === '1') {
      gtfsCalls++;
      if (gtfsCalls > 1) throw new Error('GTFS unavailable');
      return new Response(gtfsFixtureBytes(), { headers: { 'content-type': 'application/x-protobuf' } });
    }
    if (process.env.GE_TEST_GTFS_SCENARIO === 'network') throw new Error('GTFS network failure');
    if (process.env.GE_TEST_GTFS_SCENARIO === 'errors') {
      if (url.hostname === 'cdn.mbta.com') return new Response('<html>blocked</html>', { headers: { 'content-type': 'text/html' } });
      if (url.hostname === 'data.texas.gov') return Response.json({ error: 'blocked' });
      if (url.hostname === 'svc.metrotransit.org') return new Response(gtfsFixtureBytes());
      if (url.hostname === 'realtime.hsl.fi') return new Response(new Uint8Array(), { headers: { 'content-type': 'application/x-protobuf' } });
      if (url.hostname === 'api.entur.io') return new Response(gtfsFixtureBytes(), { headers: { 'content-type': 'application/x-protobuf', 'content-length': String(8 * 1024 * 1024 + 1) } });
      if (url.hostname === 'gtfsrt.api.translink.com.au') return new Response(null, { status: 403 });
    }
    if (url.hostname === 'gtfs.ovapi.nl') return new Response(gtfsFixtureBytes(), { headers: { 'content-type': 'application/x-protobuf' } });
    throw new Error('Unexpected fixture GTFS upstream: ' + url.hostname);
  }
  if (url.hostname.includes('bluebikes.com') || url.hostname.includes('lyft.com')) {
    if (url.pathname.includes('station_information')) return Response.json({ data: { stations: [{ station_id: '1', name: 'Test station', lat: 40.7, lon: -74 }] } });
    if (url.pathname.includes('station_status')) return Response.json({ data: { stations: [{ station_id: '1', num_bikes_available: 3, num_docks_available: 4 }] } });
    return Response.json({ data: { en: { feeds: [
      { name: 'station_information', url: 'https://gbfs.bluebikes.com/station_information.json' },
      { name: 'station_status', url: 'https://gbfs.bluebikes.com/station_status.json' }
    ] } } });
  }
  if (url.hostname.includes('routing.openstreetmap.de') || url.hostname.includes('project-osrm.org')) return Response.json({ code: 'Ok', routes: [{ distance: 1000, duration: 60, geometry: { type: 'LineString', coordinates: [[116.4, 39.9], [116.5, 40]] } }] });
  if (url.pathname.endsWith('/chat/completions')) {
    let timer;
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"test"}}]}\n\n'));
        timer = setInterval(() => controller.enqueue(new TextEncoder().encode(': heartbeat\n\n')), 1000);
      },
      cancel() { clearInterval(timer); }
    }), { headers: { 'content-type': 'text/event-stream' } });
  }
  throw new Error('Unexpected fixture upstream: ' + url.hostname + url.pathname);
};
