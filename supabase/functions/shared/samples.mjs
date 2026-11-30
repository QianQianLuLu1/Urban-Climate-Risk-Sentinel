/* Shared by Node and the single-file preview. Replays original bytes and dates. */
export function createSampleReplay(manifest, readSample) {
  const volatile = new Set(['lat', 'lon', 'latitude', 'longitude', 'days', 'radius', 'maxradiuskm',
    'starttime', 'endtime', 'fromdate', 'todate', 'timezone', 'limit', 'north', 'south', 'east', 'west', 'geometry']);
  function pinnedOf(url) {
    return [...url.searchParams].filter(([key]) => !volatile.has(key.toLowerCase()))
      .map(([key, value]) => key.toLowerCase() + '=' + value).sort();
  }
  function coordOf(url) {
    const lat = parseFloat(url.searchParams.get('latitude') ?? url.searchParams.get('lat'));
    const lon = parseFloat(url.searchParams.get('longitude') ?? url.searchParams.get('lon'));
    return Number.isFinite(lat) && Number.isFinite(lon)
      ? { lat: Math.round(lat * 1e4) / 1e4, lon: Math.round(lon * 1e4) / 1e4 } : null;
  }
  function lookup(url) {
    const pinned = pinnedOf(url), point = coordOf(url);
    let best = null, bestDistance = Infinity;
    for (const row of manifest.routes || []) {
      if (row.host !== url.hostname || row.path !== url.pathname) continue;
      if (row.pinned.length !== pinned.length || row.pinned.some((value, i) => value !== pinned[i])) continue;
      const distance = point && row.lat != null
        ? (point.lat - row.lat) ** 2 + ((point.lon - row.lon) * Math.cos(point.lat * Math.PI / 180)) ** 2
        : Infinity;
      if (!best || distance < bestDistance) { best = row; bestDistance = distance; }
    }
    return best;
  }
  function lookupSample(url) {
    const exact = lookup(url);
    if (exact) return exact;
    // Legacy air fixtures contain a current value only. The core returns insufficient 24h coverage.
    if (url.hostname === 'air-quality-api.open-meteo.com' && url.pathname === '/v1/air-quality') {
      const legacy = new URL(url);
      for (const key of ['hourly', 'past_days', 'forecast_days']) legacy.searchParams.delete(key);
      return lookup(legacy);
    }
    return null;
  }
  async function replay(input) {
    try {
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
      const sample = lookupSample(url);
      if (sample) {
        const raw = await readSample(sample.file);
        if (raw != null) return new Response(raw, { status: 200, headers: {
          'content-type': sample.kind === 'text' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
          'x-ge-data-mode': 'sample'
        } });
      }
    } catch { /* Missing or unreadable sample is an explicit source failure. */ }
    return new Response('', { status: 503, statusText: 'offline-sample-missing' });
  }
  return { replay, lookupSample, pinnedOf, coordOf };
}
