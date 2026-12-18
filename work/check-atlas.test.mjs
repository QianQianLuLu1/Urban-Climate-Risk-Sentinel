import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { run, align } from './build-events.mjs';

const text = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const html = text('index.html');
const inline = id => html.match(new RegExp('<script id="' + id + '"[^>]*>([\\s\\S]+?)</script>'))[1];
const core = Function('window', inline('atlas-core') + ';return window.__earthAtlasCore')({});
const china = text('data/china/places-v1.json');
const data = JSON.parse(china);
const featured = JSON.parse(inline('data-cities')).cities;
const capitals = JSON.parse(inline('data-capitals')).cities;
const directory = core.directory(featured, capitals, data);
const manifest = JSON.parse(text('data/events/manifest.json'));
const eventPack = e => JSON.parse(text('data/events/' + e.path));

test('34 regions, 418 traceable points, full administrative coverage and no mixed geocodes', () => {
  const { regions, places } = data;
  const { supported, byChina, paramsFor } = directory;
  assert.equal(regions.length, 34);
  assert.equal(places.length, 418);
  assert.equal(byChina.size, places.length);
  assert.equal(supported.size, places.length + 7);
  assert.equal(data.sources.version, 'cn-division@2026.0.1');
  assert.equal(data.sources.crs, 'WGS84');
  assert.equal(new Set(places.map(p => p.ref)).size, places.length);
  assert.equal(new Set(places.map(p => [p.lat, p.lon].join())).size, places.length);
  assert.equal(new Set(places.map(p => p.code.slice(0, 2) + p.zh)).size, places.length);
  const counts = { 11:1,12:1,13:11,14:11,15:12,21:14,22:9,23:13,31:1,32:13,33:11,34:16,35:9,36:11,37:16,
    41:18,42:17,43:14,44:21,45:14,46:19,50:1,51:21,52:9,53:16,54:7,61:10,62:14,63:8,64:5,65:27,71:22,81:18,82:8 };
  assert.deepEqual(regions.map(p => p.code), Object.keys(counts));
  for (const [code, n] of Object.entries(counts)) assert.equal(places.filter(c => c.code.startsWith(code)).length, n, code);
  const numbers = {};
  for (const p of directory.china) {
    assert.ok(p.parent && p.zh && p.en && p.py && p.abbr && p.ref);
    assert.match(p.code, /^(?:\d{6}|(?:71|81|82)-\d+)$/);
    assert.match(p.ref, /^(?:beijing|Q?\d+)$/);
    assert.ok(p.lat > 15 && p.lat < 54 && p.lon > 73 && p.lon < 135, p.zh);
    assert.ok(directory.matches(p, p.py) && directory.matches(p, p.abbr) && directory.matches(p, p.zh));
    assert.deepEqual(paramsFor(p.id), p.id === 'beijing' ? { city: 'beijing' } : { lat: p.lat, lon: p.lon });
    numbers[p.kind] = (numbers[p.kind] || 0) + 1;
  }
  assert.deepEqual(numbers, { municipality: 4, prefecture: 333, direct: 33, countyCity: 22, district: 18, area: 8 });
  for (const collection of [capitals, featured]) {
    const { id, lat, lon } = collection.find(c => c.id === 'beijing');
    const b = byChina.get(id);
    assert.deepEqual([b.lat,b.lon], [lat,lon]);
  }
  assert.equal(paramsFor('cn-000000'), null);
  assert.equal(paramsFor('__proto__'), null);
  assert.equal(createHash('sha256').update(china).digest('hex'), '0888358c36e830304a67b26f612435a4cf7e2f593f1c017a4d695e08db22a538');
});

test('Chinese names, aliases, initials, parent and ambiguous place selection', () => {
  const { china, matches, candidates } = directory;
  for (const [q, id] of [['重庆','500000'],['sjz','130100'],['zheng zhou','410100'],['wulumuqi','650100'],['羊城','440100'],
    ['神农架','429021'],['鄂尔多斯','150600'],['伊宁','654000'],['六安','341500'],['嘉义县','71-1668347'],['澎湖','71-1672228'],
    ['深水埗','81-7533611'],['氹仔','82-11875159'],['珠海','440400'],['草湖市','659013']]) {
    assert.ok(china.some(c => matches(c, q) && c.code === id), q);
  }
  assert.deepEqual(candidates('苏州'), ['cn-320500']);
  assert.deepEqual(candidates('江苏省苏州市'), ['cn-320500']);
  assert.deepEqual(candidates('河南省郑州市天气'), ['cn-410100']);
  assert.deepEqual(candidates('suzhou').sort(), ['cn-320500','cn-341300']);
  assert.deepEqual(candidates('新竹').sort(), ['cn-71-1675151','cn-71-1677112']);
  assert.deepEqual(candidates('xian'), ['cn-610100']);
  assert.deepEqual(candidates('未知城市'), []);
  assert.deepEqual(candidates('石家庄和上海').sort(), ['cn-130100','cn-310000']);
  assert.deepEqual(candidates('郑州、新乡、石家庄').sort(), ['cn-130100','cn-410100','cn-410700']);
  assert.deepEqual(candidates('Jiangsu Suzhou weather'), ['cn-320500']);
  assert.deepEqual(candidates('安徽 suzhou 天气'), ['cn-341300']);
  assert.deepEqual(candidates('臺北目前的气温'), ['cn-71-1668341']);
  assert.deepEqual(candidates('香港灣仔'), ['cn-81-7533607']);
  assert.deepEqual(candidates('Wan Chai climate'), ['cn-81-7533607']);
  assert.deepEqual(candidates('内蒙古锡林郭勒'), ['cn-152500']);
  assert.deepEqual(candidates('大理州的天气'), ['cn-532900']);
  assert.deepEqual(candidates('新疆伊犁洪涝'), ['cn-654000']);
  assert.deepEqual(candidates('海南文昌'), ['cn-469005']);
  assert.deepEqual(candidates('吉林省天气'), []);
  assert.deepEqual(candidates('吉林省长春'), ['cn-220100']);
  assert.deepEqual(candidates('Hainan weather'), []);
  assert.deepEqual(candidates('Jilin City'), ['cn-220200']);
  assert.deepEqual(candidates('Qinghai Hainan'), ['cn-632500']);
  for (const c of china) {
    assert.deepEqual(candidates(c.parent.zh + c.zh + '的气候'), [c.id], c.zh);
  }
});

test('local point diagram is north-up, keeps Hong Kong and Macao distances in km and fits narrow displays', () => {
  for (const code of ['81','82']) {
    const list = directory.china.filter(c => c.region === code);
    for (const [width,height] of [[180,96],[552,432]]) {
      const { points, pxPerKm } = core.localPlot(list,width,height);
      assert.equal(points.length, list.length);
      for (const [i,p] of points.entries()) {
        assert.ok(p.x>=0 && p.x<=width && p.y>=0 && p.y<=height);
        if (i===0) continue;
        assert.equal(Math.sign(p.y-points[0].y),Math.sign(list[0].lat-list[i].lat));
        assert.equal(Math.sign(p.x-points[0].x),Math.sign(list[i].lon-list[0].lon));
        const km = Math.hypot(p.x-points[0].x,p.y-points[0].y)/pxPerKm;
        const rad = Math.PI/180;
        const a = Math.sin(rad*(list[0].lat-list[i].lat)/2)**2 + Math.cos(rad*list[0].lat)*
          Math.cos(rad*list[i].lat)*Math.sin(rad*(list[0].lon-list[i].lon)/2)**2;
        const distance = 12742*Math.asin(Math.sqrt(a));
        assert.ok(Math.abs(km-distance) < .03, list[i].zh);
      }
    }
  }
});

test('crowded globe labels leave room for controls, points and the selected city, including mobile widths', () => {
  for (const [width,height] of [[320,190],[390,272],[976,820]]) {
    const bounds = {left:6, right:width-6, top:47, bottom:height-22};
    const points = Array.from({length:22}, (_,id) => ({
      id, x:width/2 + (id%4 - 1.5)*14, y:height/2 + (Math.floor(id/4)-2)*9,
      w:id % 3 === 0 ? 113 : 54, h:28, priority:id === 21 ? 2 : 0
    }));
    const positions = core.placeLabels(points,bounds,11);
    assert.ok(positions.has(21));
    assert.ok(positions.size >= 3, String(width));
    assert.deepEqual(core.placeLabels(points,bounds,11),positions);
    const seen = [];
    for (const box of positions.values()) {
      assert.ok(box.left >= bounds.left && box.top >= bounds.top && box.right <= bounds.right && box.bottom <= bounds.bottom);
      for (const other of seen) assert.ok(box.left > other.right || box.right < other.left || box.top > other.bottom || box.bottom < other.top);
      for (const p of points) assert.ok(p.x < box.left || p.x > box.right || p.y < box.top || p.y > box.bottom);
      seen.push(box);
    }
  }
});

test('replay commands match only supported cities, dates, complete local hours and named cases', () => {
  const ask = (q,cities = directory.candidates(q)) => core.replayQuery(q, manifest, cities);
  assert.equal(ask('北京今天的高温风险'), null);
  assert.equal(ask('郑州的降雨风险'), null);
  assert.equal(ask('查询 2021 年统计数据'), null);
  assert.equal(ask('回放').length,4);
  assert.equal(ask('回放天津 2024 年').length,0);
  assert.equal(ask('回放上海暴雨').length,0);
  assert.equal(ask('回放郑州 2021-07-26').length,0);
  assert.equal(ask('回放郑州 2021-07-20 25:00').length,0);
  assert.equal(ask('回放郑州 2021-07-20 17:30').length,0);
  assert.equal(ask('回放摩羯')[0].event.id,'yagi');
  assert.equal(ask('Rejouer Hagibis')[0].event.id,'hagibis');
  const midnight = ask('Replay Zhengzhou 2021-07-17 00:00')[0];
  assert.equal(midnight.hour,0);
  const linked = ask('回放郑州和新乡 2021年7月20日17时')[0];
  assert.equal(linked.hour, 89);
  assert.equal(linked.mode, 'cities');
  assert.equal(linked.city, 'cn-410100');
  assert.equal(ask('回放 2023-06-22 15:00 石家庄')[0].city, 'cn-130100');
});

test('event manifest, pack hashes, independent requests, time bounds and track IDs', async () => {
  const m = await run();
  assert.deepEqual(m.cases.map(e => [e.count, e.cities.length]), [[168,4],[144,3],[120,4],[96,1]]);
  for (const e of m.cases) {
    const d = eventPack(e);
    assert.equal(core.localTime(d.time[0], e.offset), e.start + ' 00:00');
    assert.equal(core.localTime(d.time.at(-1), e.offset).slice(-5), '23:00');
    assert.notEqual(d.models.era5.sha256, d.models.ecmwf_ifs.sha256);
    if (e.storm) {
      const t = d.track.fixes[1];
      assert.equal(core.fixAt(d, d.time.indexOf(t.at) + 1).at, t.at);
      assert.equal(core.fixAt(d, -1), null);
    }
  }
});

test('Zhengzhou station hour ends 09 UTC. Grid values and units stay separate in series and CSV', () => {
  const e = manifest.cases[0], pack = eventPack(e);
  const state = core.decode('#event=henan', manifest);
  assert.equal(core.localTime(pack.time[state.hour], 8), '2021-07-20 17:00');
  const note = e.records[0];
  assert.equal(note.at, '2021-07-20T09:00:00Z');
  assert.equal(note.from, '2021-07-20T08:00:00Z');
  assert.equal(note.value, 201.9);
  assert.deepEqual(core.series(pack, state).map(s => s.values[state.hour]), [1.1,0.7]);
  state.mode = 'cities';
  assert.deepEqual(core.series(pack, state).map(s => s.city), e.cities);
  const rows = core.csv(manifest, pack, state).trim().split('\r\n');
  assert.equal(rows.length, 2 + 2 * e.cities.length * e.count);
  assert.equal(rows.filter(s => s.includes('"201.9"')).length, 1);
  assert.ok(rows.every(row => row.split('","').length === 26));
  assert.ok(rows[1].includes(e.sha256) && rows[1].includes(core.encode(state)));
  const labelled = core.csv(manifest, pack, state, () => '城市 A', () => '降水"记录"');
  assert.ok(labelled.includes('"城市 A","降水""记录"""'));
});

test('time links preserve hour 0 and pins. Missing samples neither zero nor interpolated', () => {
  const x = core.decode('#event=yagi&h=0&a=0&city=cn-450500&model=ecmwf_ifs&mode=cities&metric=precipitation', manifest);
  assert.equal(x.hour, 0); assert.equal(x.pin, 0);
  assert.deepEqual(core.decode(core.encode(x), manifest), x);
  assert.equal(core.decode('#ge_share=abc', manifest), null);
  assert.equal(core.decode('#event=__proto__', manifest), null);
  const bad = core.decode('#event=hagibis&h=987&a=-1&city=abc&model=toString&mode=cities', manifest);
  assert.deepEqual([bad.city,bad.model,bad.pin,bad.mode], ['tokyo','era5',null,'sources']);
  assert.deepEqual(core.point([0,null,3.2], 1, 0), {value:null, base:0, delta:null});
  assert.deepEqual(core.point([0,null,3.2], 0, 2), {value:0, base:3.2, delta:-3.2});
  assert.equal(core.peak([null,null]), -1);
  assert.equal(core.peak([0,null]), 0);
  const raw = { utc_offset_seconds:0, hourly:{time:[0,7200],precipitation:[1,0],temperature_2m:[2,0],wind_speed_10m:[0,1]},
    hourly_units:{precipitation:'mm',temperature_2m:'°C',wind_speed_10m:'m/s'} };
  assert.deepEqual(align({count:3, first:0}, {}, raw).precipitation, [1,null,0]);
  raw.hourly_units.precipitation = 'inch';
  assert.throws(() => align({count:3, first:0}, {}, raw));
});

test('widest spread uses simultaneous observations and skips non-comparable hours', () => {
  const compare = (...arrays) => core.widestSpread(arrays.map(values => ({ values })));
  assert.deepEqual(compare([0, null], [null, 5]), {hour: -1, spread: null});
  assert.deepEqual(compare([0, null], [0, null]), {hour: 0, spread: 0});
  assert.deepEqual(compare([0, 12.1, 12.2], [null, 5, 5.1], [0, null, 9]), {hour: 1, spread: 7.1});
  assert.deepEqual(compare([-8, -10], [-2, 0], [1, null]), {hour: 1, spread: 10});
});
