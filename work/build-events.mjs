/* Freeze local calendar days as UTC hours. Network access only with --refresh.
 * Never derive a station observation from a grid or interpolate a missing sample. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { inflateRawSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const directory = new URL('data/events/', root);
const read = async path => (await readFile(new URL(path, root), 'utf8')).replace(/\r\n/g, '\n');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const version = 1;
const hour = 3600;
const epoch = date => Date.parse(date) / 1000;
const day = t => new Date(t * 1000).toISOString().slice(0, 10);
const sources = {
  era5: { name: 'ERA5', provider: 'Open-Meteo', grid: '0.25°', resolutionKm: 25 },
  ecmwf_ifs: { name: 'ECMWF IFS', provider: 'Open-Meteo', grid: '0.1°', resolutionKm: 9 },
};
const units = { precipitation: 'mm', temperature_2m: '°C', wind_speed_10m: 'm/s' };
const trackUrl = 'https://www.jma.go.jp/jma/jma-eng/jma-center/rsmc-hp-pub-eg/Besttracks/bst_all.zip';
const docs = {
  henan: 'https://www.mem.gov.cn/xw/bndt/202201/t20220121_407135.shtml',
  heat: 'https://www.beijing.gov.cn/fuwu/bmfw/sy/jrts/202306/t20230623_3143448.html',
  yagi: 'https://www.cma.gov.cn/zfxxgk/gknr/qxbg/202503/W020250302606211127018.pdf#page=43',
  landfall: 'https://wap.sasac.gov.cn/n2588020/n2877938/n2879597/n30275940/c31624590/content.html',
  hagibis: 'https://www.data.jma.go.jp/stats/data/bosai/report/2019/20191012/20191012.html',
};
const cases = [
  { id: 'henan', start: '2021-07-17', days: 7, offset: 8, metric: 'precipitation',
    cities: ['cn-410100', 'cn-410700', 'cn-410600', 'cn-410500'],
    records: [{ key: 'zhengzhou', kind: 'station', city: 'cn-410100', from: '2021-07-20T08:00:00Z',
      at: '2021-07-20T09:00:00Z', value: 201.9, unit: 'mm', references: ['henan'] }] },
  { id: 'heat', start: '2023-06-20', days: 6, offset: 8, metric: 'temperature_2m',
    cities: ['beijing', 'cn-120000', 'cn-130100'],
    records: [{ key: 'nanjiao', kind: 'station', city: 'beijing', at: '2023-06-22T07:19:00Z',
      value: 41.1, unit: '°C', references: ['heat'] }] },
  { id: 'yagi', start: '2024-09-04', days: 5, offset: 8, metric: 'wind_speed_10m',
    cities: ['cn-469005', 'cn-460100', 'cn-440800', 'cn-450500'], storm: '2411',
    records: [{ key: 'wenchang', kind: 'cyclone', city: 'cn-469005', at: '2024-09-06T08:20:00Z',
      value: 62, unit: 'm/s', references: ['yagi', 'landfall'] },
      { key: 'xuwen', kind: 'cyclone', city: 'cn-440800', at: '2024-09-06T14:20:00Z',
        value: 58, unit: 'm/s', references: ['yagi', 'landfall'] }] },
  { id: 'hagibis', start: '2019-10-10', days: 4, offset: 9, metric: 'wind_speed_10m',
    cities: ['tokyo'], storm: '1919',
    records: [{ key: 'izu', kind: 'before', at: '2019-10-12T10:00:00Z', references: ['hagibis'] },
      { key: 'transition', kind: 'cyclone', at: '2019-10-13T03:00:00Z', references: ['hagibis'] }] },
].map(e => ({ ...e, first: epoch(e.start + 'T00:00:00Z') - e.offset * hour, count: 24 * e.days }));

export async function locations() {
  const html = await read('index.html');
  const local = JSON.parse(await read('data/china/places-v1.json'));
  const { cities } = JSON.parse(html.match(/<script id="data-cities"[^>]*>(.+?)<\/script>/)[1]);
  return new Map([...cities, ...local.places.filter(p => p.ref !== 'beijing').map(p => ({ ...p, id: 'cn-' + p.code }))]
    .map(({ id, lat, lon }) => [id, { id, lat, lon }]));
}

function archiveUrl(e, points, model) {
  const params = new URLSearchParams({
    latitude: points.map(p => p.lat).join(','), longitude: points.map(p => p.lon).join(','),
    start_date: day(e.first), end_date: day(e.first + (e.count - 1) * hour),
    hourly: Object.keys(units).join(','), models: model, timezone: 'GMT',
    wind_speed_unit: 'ms', timeformat: 'unixtime',
  });
  return 'https://archive-api.open-meteo.com/v1/archive?' + params.toString().replaceAll('%2C', ',');
}

async function download(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error(url + ' HTTP ' + response.status);
  const bytes = Buffer.from(await response.arrayBuffer());
  return { bytes, source: { url, fetchedAt: new Date().toISOString(), sha256: digest(bytes) } };
}

export function align(e, point, raw) {
  assert.equal(raw.utc_offset_seconds, 0);
  const { time, ...columns } = raw.hourly;
  const index = new Map(time.map((t, i) => [t, i]));
  assert.equal(index.size, time.length, 'Duplicate timestamp');
  const result = { ...point, gridLat: raw.latitude, gridLon: raw.longitude, elevation: raw.elevation };
  for (const [key, unit] of Object.entries(units)) {
    assert.equal(raw.hourly_units[key], unit);
    assert.equal(columns[key].length, time.length);
    result[key] = Array.from({ length: e.count }, (_, i) => columns[key][index.get(e.first + i * hour)] ?? null);
  }
  return result;
}

/* The published archive stores a single deflated text file. Read only that entry,
 * never extract paths to disk. Fail closed on layout or size changes. */
async function tracks() {
  const { bytes, source } = await download(trackUrl);
  assert.equal(bytes.readUInt32LE(0), 0x04034b50);
  assert.equal(bytes.readUInt16LE(8), 8);
  const nameLength = bytes.readUInt16LE(26);
  assert.equal(bytes.subarray(30, 30 + nameLength).toString(), 'bst_all.txt');
  const body = inflateRawSync(bytes.subarray(30 + nameLength + bytes.readUInt16LE(28)), { maxOutputLength: 16000000 });
  return { source, lines: body.toString('ascii').split(/\r?\n/) };
}
export function trackFor(e, archive) {
  const i = archive.lines.findIndex(line => line.startsWith('66666 ' + e.storm + ' '));
  assert.ok(i >= 0);
  const [, , length] = archive.lines[i].split(/\s+/);
  const fixes = archive.lines.slice(i + 1, i + 1 + Number(length)).map(row => {
    const [date, , , lat, lon, pressure, wind] = row.trim().split(/\s+/);
    const at = Date.UTC(2000 + Number(date.slice(0, 2)), date.slice(2, 4) - 1, +date.slice(4, 6), +date.slice(6, 8)) / 1000;
    return { at, lat: +lat / 10, lon: +lon / 10, hPa: +pressure || null, kt: +wind || null };
  }).filter(p => p.at >= e.first && p.at < e.first + e.count * hour);
  return { ...archive.source, storm: e.storm, fixes };
}
async function freeze(e, points, archive) {
  const data = { version, id: e.id, time: Array.from({ length: e.count }, (_, i) => e.first + i * hour), models: {} };
  for (const id of Object.keys(sources)) {
    console.log('  ' + e.id + ' / ' + id);
    const { source, bytes } = await download(archiveUrl(e, points, id));
    const array = [JSON.parse(bytes)].flat();
    assert.equal(array.length, points.length);
    data.models[id] = { ...source, series: points.map((p, index) => align(e, p, array[index])) };
  }
  if (e.storm) data.track = trackFor(e, archive);
  return data;
}

function checkSource(source, url) {
  assert.equal(source.url, url);
  assert.match(source.sha256, /^[a-f0-9]{64}$/);
  assert.ok(Number.isFinite(Date.parse(source.fetchedAt)));
}
function checkPack(e, points, data) {
  assert.equal(data.version, version);
  assert.equal(data.id, e.id);
  assert.deepEqual(data.time, Array.from({ length: e.count }, (_, i) => e.first + i * hour));
  assert.deepEqual(Object.keys(data.models), Object.keys(sources));
  for (const id of Object.keys(sources)) {
    const model = data.models[id];
    checkSource(model, archiveUrl(e, points, id));
    assert.equal(model.series.length, points.length);
    model.series.forEach((row, index) => {
      const { id: city, lat, lon, gridLat, gridLon } = row;
      assert.deepEqual({ id: city, lat, lon }, points[index]);
      assert.ok(Number.isFinite(gridLat) && Number.isFinite(gridLon) && Math.hypot(gridLat - lat, gridLon - lon) < 0.5,
        id + ': mismatched grid for ' + city);
      for (const key of Object.keys(units)) {
        assert.equal(row[key].length, e.count);
        assert.ok(row[key].some(Number.isFinite));
        const [lo, hi] = { precipitation: [0, 700], temperature_2m: [-80, 65], wind_speed_10m: [0, 120] }[key];
        assert.ok(row[key].every(v => v === null || (Number.isFinite(v) && v >= lo && v <= hi)));
      }
    });
  }
  assert.equal(Boolean(data.track), Boolean(e.storm));
  if (e.storm) {
    checkSource(data.track, trackUrl);
    assert.equal(data.track.storm, e.storm);
    assert.ok(data.track.fixes.length > 5);
    let last = -Infinity;
    for (const f of data.track.fixes) {
      assert.ok(f.at > last && data.time.includes(f.at));
      assert.ok(f.lat > 0 && f.lat < 75 && f.lon > 80 && f.lon < 180);
      assert.ok(f.hPa > 800 && f.hPa < 1100 && (f.kt === null || f.kt > 0 && f.kt < 200));
      last = f.at;
    }
  }
  for (const note of e.records) {
    assert.ok(epoch(note.at) >= e.first && epoch(note.at) <= data.time.at(-1));
    assert.ok(!note.city || e.cities.includes(note.city));
    assert.ok(note.references.every(key => docs[key]?.startsWith('https://')));
  }
}

export async function run(refresh = false, reindex = false) {
  const cities = await locations();
  const archive = refresh && await tracks();
  const files = new Map();
  const manifest = { version, sources, units, docs, cases: [] };
  for (const e of cases) {
    const path = e.id + '-v' + version + '.json';
    const points = e.cities.map(id => cities.get(id));
    const data = refresh ? await freeze(e, points, archive) : JSON.parse(await read(new URL(path, directory)));
    checkPack(e, points, data);
    const content = JSON.stringify(data) + '\n';
    if (!refresh) assert.equal(digest(await read(new URL(path, directory))), digest(content), path);
    manifest.cases.push({ ...e, path, sha256: digest(content) });
    // Small overview series for the home page. The full event stays lazy-loaded.
    if (e.id === 'henan') manifest.overview = { model: 'ecmwf_ifs', city: e.cities[0], metric: e.metric,
      values: data.models.ecmwf_ifs.series[0][e.metric] };
    files.set(path, content);
  }
  const index = 'manifest.json';
  files.set(index, JSON.stringify(manifest, null, 2) + '\n');
  if (reindex) {
    await writeFile(new URL(index, directory), files.get(index));
  } else if (refresh) {
    await mkdir(directory, { recursive: true });
    for (const [name, body] of files) await writeFile(new URL(name, directory), body);
  } else {
    assert.deepEqual(JSON.parse(await read(new URL(index, directory))), manifest, 'Stale manifest or changed event pack');
    assert.deepEqual((await readdir(directory)).filter(p => p.endsWith('.json')).sort(), [...files.keys()].sort());
  }
  console.log('Historical weather verified · ' + cases.length + ' cases / ' + cases.reduce((n, e) => n + e.count, 0) + ' UTC hours');
  return manifest;
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  assert.ok(['--refresh', '--check', '--index'].includes(process.argv[2]), 'Use --check, --index or --refresh');
  await run(process.argv[2] === '--refresh', process.argv[2] === '--index');
}
