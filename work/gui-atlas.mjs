/* End-to-end atlas tests without outside network access. Install Playwright in
 * work/gui only. Use --browser=msedge or set ATLAS_BROWSER_PATH to a local binary.
 */
import assert from 'node:assert/strict';
import { motionCases } from './gui-motion.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(new URL('./gui/package.json', import.meta.url))('playwright');
const root = fileURLToPath(new URL('../', import.meta.url));
const single = new URL('../offline-preview/城市气候风险哨兵-离线预览.html', import.meta.url).href;
const events = JSON.parse(await readFile(new URL('../data/events/manifest.json', import.meta.url)));
const directory = JSON.parse(await readFile(new URL('../data/china/places-v1.json', import.meta.url)));
const browserId = process.argv.find(x => x.startsWith('--browser='))?.slice(10) || 'chromium';
const launched = process.env.ATLAS_BROWSER_PATH;
const issues = [];
let browser, server, base;

async function start() {
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  base = 'http://127.0.0.1:' + port + '/';
  server = spawn(process.execPath, ['serve.mjs', '--offline'], {
    cwd: root, windowsHide: true, stdio: 'ignore',
    env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH,
      GE_NO_ENV: '1', GE_RECORD_SAMPLES: '0', PORT: String(port) }
  });
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) break;
    const health = await fetch(base + 'api/health').then(r => r.json()).catch(() => null);
    if (health?.effective === 'mock') return;
    await new Promise(resolve => setTimeout(resolve, 60));
  }
  throw new Error('Local offline server not ready');
}

async function pageFor({ width = 1440, height = 900, lang = 'zh', file = false, hash = '', touch = false, motion = false, setup } = {}) {
  const page = await browser.newPage({ viewport: {width, height}, locale: 'zh-CN', hasTouch: touch, isMobile: touch,
    reducedMotion: motion ? 'no-preference' : 'reduce', colorScheme: lang === 'en' ? 'dark' : 'light', serviceWorkers: 'block' });
  page.setDefaultTimeout(12000);
  page.on('pageerror', e => issues.push(e.message));
  const allowed = url => /^(blob|data|about):/.test(url) || (file ? url.split(/[?#]/)[0] === single : url.startsWith(base));
  page.on('request', req => { if (!allowed(req.url())) issues.push('Unexpected request ' + new URL(req.url()).pathname); });
  await page.route('**/*', r => allowed(r.request().url()) ? r.continue() : r.abort());
  await page.addInitScript(({language, motion}) => {
    localStorage.setItem('earth.lang', language);
    localStorage.setItem('earth.fps', '30');
    if (!motion) localStorage.setItem('earth.anims', 'off');
  }, {language:lang, motion});
  if (setup) await setup(page);
  if (file) await page.context().setOffline(true);
  await page.goto((file ? single : base + '?ma_debug=1&orbit_debug&ge_debug') + hash, {waitUntil: 'domcontentloaded'});
  await page.waitForFunction(() => window.__earthBoot?.state === 'ready');
  return page;
}
const shown = async (p, selector) => p.locator(selector).first().waitFor({state:'visible'});
const ready = async (p, id) => {
  await p.waitForFunction(id => document.documentElement.dataset.event === id &&
    !document.getElementById('rpPanel').hasAttribute('aria-busy') &&
    document.getElementById('rpCurrent').dateTime && document.getElementById('rpOverlay').clientWidth > 0, id);
  await p.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
};
const hash = p => new URLSearchParams(new URL(p.url()).hash.slice(1));
const hour = async p => Number(await p.inputValue('#rpSlider'));
const visibleRows = p => p.locator('#cityList li:not([hidden]) .city-item');
const downloadText = async (p, button) => {
  const [download] = await Promise.all([p.waitForEvent('download'), button.click()]);
  return readFile(await download.path(), 'utf8');
};
async function checkFit(p, selectors) {
  const overflow = await p.evaluate(list => {
    const bad = [];
    for (const key of list) {
      const el = document.querySelector(key);
      if (!el || el.offsetWidth === 0) { bad.push(key + ' absent'); continue; }
      const r = el.getBoundingClientRect();
      if (r.left < -1 || r.right > innerWidth + 1 || r.top < -1 || r.bottom > innerHeight + 1) {
        bad.push(key + ' outside viewport ' + JSON.stringify([r.left,r.top,r.right,r.bottom].map(Math.round)));
      }
      if (el.scrollWidth > el.clientWidth + 2 && el.tagName !== 'SELECT') bad.push(key + ' overflow ' + (el.scrollWidth - el.clientWidth));
    }
    return bad;
  }, selectors);
  assert.deepEqual(overflow, [], JSON.stringify(p.viewportSize()));
}

async function drag(p, touch) {
  const area = await p.locator('#rpSlider').boundingBox();
  assert.ok(area.width > 120, 'slider must align with the plot');
  const y = Math.round(area.y + area.height / 2);
  const x = f => Math.min(Math.floor(area.x + area.width) - 1, Math.ceil(area.x + area.width * f));
  const cdp = touch && await p.context().newCDPSession(p);
  if (!touch) { await p.mouse.move(x(0), y); await p.mouse.down(); }
  for (const [i, fraction] of [0, .25, .5, .8, 1].entries()) {
    if (touch) {
      await cdp.send('Input.dispatchTouchEvent', { type: i ? 'touchMove' : 'touchStart', touchPoints:[{x:x(fraction),y}] });
    } else await p.mouse.move(x(fraction), y, { steps: 3 });
    const target = Math.round(167 * fraction);
    await p.waitForFunction(n => Math.abs(Number(document.getElementById('rpSlider').value) - n) <= 1, target);
    const frame = await hour(p);
    assert.equal(Number(hash(p).get('h')), frame);
    assert.equal(Date.parse(await p.getAttribute('#rpCurrent', 'datetime')), (events.cases[0].first + frame * 3600) * 1000);
  }
  if (touch) { await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]}); await cdp.detach(); }
  else await p.mouse.up();
  assert.equal(await hour(p), 167);
  assert.equal(await p.locator('#rpSources').evaluate(el => el.open), false);
}

async function replayFlow() {
  const resourceRequests = [];
  const p = await pageFor({setup: page => page.on('request', req => {
    if (req.url().includes('/data/events/')) resourceRequests.push(new URL(req.url()).pathname);
  })});
  await p.waitForSelector('html[data-relief=on]', {state:'attached'});
  assert.deepEqual(resourceRequests, ['/data/events/manifest.json']);
  const ge = await p.evaluate(() => window.__GE_TEST.geSelfTest());
  assert.equal(ge.ok, true, JSON.stringify(ge.problems));
  const ma = await p.evaluate(async () => (await window.__MA.selfTest()).filter(t => !t.pass));
  assert.deepEqual(ma, []);
  await p.click('#entryReplay');
  await ready(p, 'henan');
  assert.equal(await hour(p), 89);
  assert.equal(await p.innerText('#rpCurrent'), '2021-07-20 17:00');
  assert.match(await p.innerText('#rpRecords'), /201\.9 mm/);
  assert.match(await p.innerText('#rpValues'), /1\.1 mm[\s\S]+0\.7 mm/);
  assert.equal(await p.locator('#rpPlot canvas').count(), 1);
  assert.equal(await p.evaluate(() => document.activeElement.id),'rpSlider');
  await p.keyboard.press('ArrowLeft');
  assert.equal(await hour(p), 88);
  await p.keyboard.press('ArrowRight');
  await p.keyboard.press('Space');
  assert.equal(await p.getAttribute('#rpPlay','aria-pressed'), 'true');
  await p.keyboard.press('Space');
  assert.equal(await p.getAttribute('#rpPlay','aria-pressed'), 'false');
  assert.deepEqual((await p.locator('#rpGrid .rp-distance').allTextContents()).map(x => x.match(/(\d+\.\d) km/)?.[1]), ['9.3','4.4']);
  assert.equal(await p.locator('#rpLabels button').count(), 4);
  assert.equal(await p.locator('#rpProvenance code').count(), 2);
  assert.equal(await p.evaluate(async () => (await window.__MA.callTool('globe_fly_to',{city:'beijing'},'zh')).ok), false);
  const result = await p.evaluate(async () => {
    const request = { event:'henan', city:'cn-410100', metric:'precipitation', hour:89 };
    const read = s => window.__MA.callTool('history_evidence', s, 'zh');
    const good = await read(request);
    const bad = await Promise.all([{hour:168},{hour:-1},{city:'beijing'},{event:'bogus'},{metric:'temp'},{hour:1.1}].map(x => read({...request,...x})));
    return {ok:good.ok, risk:good.risk_level, mode:good.data_mode, records:good.evidence.records.map(x=>x.value),
      invalid:bad.some(x=>x.ok), saved:localStorage.getItem('earth.ma_profiles')};
  });
  assert.deepEqual(result, {ok:true, risk:null, mode:'historical', records:[201.9], invalid:false, saved:null});
  await p.click('#rpPin');
  await p.click('#rpPrev');
  assert.equal(hash(p).get('a'), '89');
  assert.match(await p.innerText('#rpValues'), /Δ/);
  await p.press('#rpSlider','ArrowRight');
  assert.equal(await hour(p), 89);
  await p.click('#rpWidest');
  assert.equal(await hour(p), Number(await p.getAttribute('#rpWidest','data-hour')));
  await p.click('#rpPeak');
  assert.equal(await hour(p), Number(await p.getAttribute('#rpPeak','data-hour')));
  await drag(p, false);
  await p.press('#rpSlider','Home');
  assert.equal(await hour(p), 0);
  await p.selectOption('#rpSpeed','4');
  await p.click('#rpPlay');
  await p.waitForFunction(() => document.getElementById('rpSlider').valueAsNumber > 1);
  await p.click('#rpPlay');
  assert.equal(await p.getAttribute('#rpPlay','aria-pressed'), 'false');
  await p.locator('#rpLabels [data-city="cn-410700"]').click();
  assert.equal(hash(p).get('city'), 'cn-410700');
  await p.selectOption('#rpMode', 'ecmwf_ifs');
  await p.selectOption('#rpMetric', 'temperature_2m');
  assert.equal(await p.locator('#rpValues button').count(), 4);
  assert.match(await p.innerText('#rpValues'), /°C/);
  await p.click('#rpSlider');
  assert.equal(await p.locator('#rpSources').evaluate(el => el.open), true);
  assert.match(await p.innerText('#rpProvenance'), /SHA-256/);
  const bookmark = new URL(p.url()).hash;
  const copy = await pageFor({hash:bookmark});
  await ready(copy,'henan');
  assert.equal(new URL(copy.url()).hash, bookmark);
  assert.equal(await copy.inputValue('#rpMode'), 'ecmwf_ifs');
  assert.equal(await copy.inputValue('#rpMetric'), 'temperature_2m');
  await copy.close();
  const csv = await downloadText(p,p.locator('#rpCsv'));
  assert.equal(csv.trim().split('\r\n').length, 1346);
  for (const text of ['"time_utc"', 'station', '201.9', 'temperature_2m', '新乡', bookmark]) assert.ok(csv.includes(text), text);
  await p.keyboard.press('Escape');
  await shown(p,'#entryChina');
  assert.equal(new URL(p.url()).hash, '');
  assert.equal(await p.locator('#btnNow').isVisible(), false);
  assert.equal(await p.evaluate(()=>localStorage.getItem('earth.ma_profiles')), null);
  await p.click('#viewOrbit');
  await p.waitForFunction(() => window.__ORBIT_TEST.snapshot().solarVisible && !window.__ORBIT_TEST.snapshot().tween);
  await p.click('#entryReplay');
  await ready(p, 'henan');
  await p.click('#rpClose');
  await p.waitForFunction(() => window.__ORBIT_TEST.snapshot().solarVisible && !window.__ORBIT_TEST.snapshot().tween);
  assert.equal(await p.getAttribute('#viewOrbit','aria-pressed'),'true');
  assert.equal(resourceRequests.length, 2, 'reload from event cache');
  await p.close();
  console.log('✓ Lazy load, globe, keyboard, hour 0, play, compare, CSV, permalink, read-only history, GE / MA and solar view');
}

async function rapidScrub() {
  const p = await pageFor({hash: '#event=henan&h=9'});
  await ready(p,'henan');
  const updates = await p.evaluate(() => {
    const slider = document.getElementById('rpSlider');
    const replace = history.replaceState.bind(history);
    let count = 0;
    history.replaceState = (...args) => { count++; return replace(...args); };
    for (let i = 0; i < 501; i++) {
      slider.value = i % 168;
      slider.dispatchEvent(new Event('input', {bubbles:true}));
    }
    return count;
  });
  assert.equal(await hour(p),164);
  assert.ok(updates < 80, 'continuous input exhausted the browser history budget: ' + updates);
  await p.waitForFunction(() => new URLSearchParams(location.hash.slice(1)).get('h') === '164');
  await p.reload({waitUntil:'domcontentloaded'});
  await ready(p,'henan');
  assert.equal(await hour(p),164);
  await p.evaluate(() => {
    const slider = document.getElementById('rpSlider');
    for (let i = 0; i < 100; i++) {
      slider.value = i;
      slider.dispatchEvent(new Event('input'));
    }
    document.getElementById('rpClose').click();
  });
  await p.waitForTimeout(650); // An outstanding write must not put a closed event back in the URL.
  assert.equal(new URL(p.url()).hash, '');
  assert.equal(await p.getAttribute('html','data-event'), null);
  await p.close();
  console.log('✓ Rapid timeline input keeps the final hour on reload and clears pending link updates on exit');
}

async function chinaFlow() {
  const p = await pageFor({width:1366,height:850});
  await p.click('#entryFeatured');
  assert.equal(await visibleRows(p).count(),8);
  await p.click('#scopeCapitals');
  await p.waitForFunction(() => document.querySelectorAll('#cityList .city-item').length === 193);
  await p.click('#scopeChina');
  assert.equal(await visibleRows(p).count(),418);
  assert.equal(await p.locator('#chinaRegion option').count(),35);
  for (const region of directory.regions) {
    await p.selectOption('#chinaRegion', region.code);
    const count = directory.places.filter(x => x.code.startsWith(region.code)).length;
    assert.equal(await visibleRows(p).count(),count,region.zh);
  }
  await p.click('#chinaAll');
  await p.fill('#citySearch','suzhou');
  assert.equal(await visibleRows(p).count(),2);
  const ask = await p.evaluate(() => window.__MA.localPlan('suzhou'));
  assert.ok(ask.need_user && !ask.city_id);
  await p.selectOption('#chinaRegion','32');
  assert.equal(await p.inputValue('#citySearch'),'suzhou');
  assert.equal(await visibleRows(p).count(),1);
  // content-visibility:auto promotes the newly filtered row on the next paint.
  await shown(p,'#cityList li:not([hidden]) .city-item .zh');
  assert.match(await visibleRows(p).first().innerText(),/苏州/);
  await p.selectOption('#chinaRegion','34');
  assert.equal(await visibleRows(p).count(),1);
  await shown(p,'#cityList li:not([hidden]) .city-item .zh');
  assert.match(await visibleRows(p).first().innerText(),/宿州/);
  await p.selectOption('#chinaRegion', '41');
  await p.fill('#citySearch','zhengzhou');
  assert.equal(await visibleRows(p).count(),1);
  await p.press('#citySearch', 'Enter');
  await shown(p,'#assessCity');
  assert.equal(await p.innerText('#cName'), '郑州市');
  assert.match(await p.innerText('#cCoord'), /34\.7578°N, 113\.6486°E/);
  assert.match(await p.innerText('#wBody'), /没有离线天气样例/);
  await p.click('#placeReplay');
  await ready(p, 'henan');
  await p.click('#rpClose');
  await shown(p, '#assessCity');
  assert.equal(await p.innerText('#cName'), '郑州市');
  await p.click('#assessCity');
  await p.waitForFunction(() => !window.__MA.MA.busy && window.__MA.MA.currentArchive, undefined, {timeout:30000});
  const status = await p.evaluate(() => {
    const a = window.__MA.MA.currentArchive;
    return [a.city_id, a.geometry, a.risk_level, a.steps.length, JSON.parse(localStorage.getItem('earth.ma_profiles'))[0].city];
  });
  assert.deepEqual(status,['cn-410100', {lat:34.7578,lon:113.6486},'insufficient',8,'cn-410100']);
  const brief = await downloadText(p, p.locator('#maReport button').filter({hasText:'.md'}).first());
  assert.match(brief,/郑州/);
  assert.ok(brief.includes('cn-410100') && brief.includes('34.7578'));
  const saved = await p.evaluate(()=>localStorage.getItem('earth.ma_profiles'));
  await p.click('.report-replay');
  await ready(p, 'henan');
  await p.click('#rpNext');
  await p.click('#rpClose');
  await shown(p,'.report-replay');
  assert.equal(await p.evaluate(()=>localStorage.getItem('earth.ma_profiles')), saved);
  await p.click('#maClose');
  await p.click('#navBack');
  await shown(p,'#chinaRegion');
  assert.equal(await p.inputValue('#chinaRegion'),'41');
  assert.equal(await p.inputValue('#citySearch'),'zhengzhou');
  await p.click('#navBack');
  await shown(p,'#entryChina');
  assert.equal(await p.locator('#labels .blabel').count(),8);
  await p.close();
  console.log('✓ All 34 regions, 418 places, homonyms, offline evidence gaps, saved location, Markdown and return from a card');
}

async function mapLabels() {
  const p = await pageFor({file:true, width:390,height:844});
  await p.click('#entryChina');
  const visible = '#labels .blabel.show:not([hidden])';
  const labelsFit = async min => {
    await p.waitForFunction(([key,n]) => document.querySelectorAll(key).length >= n, [visible,min]);
    assert.equal(await p.locator('#labels .blabel:not(.show)[tabindex="0"]').count(),0);
    const problems = await p.evaluate(key => {
      const list = [...document.querySelectorAll(key)];
      const boxes = list.map(el => el.getBoundingClientRect());
      return list.filter((el,i) => {
        const {left,top,right,bottom} = boxes[i];
        return !el.contains(document.elementFromPoint((left+right)/2,(top+bottom)/2))
          || boxes.some((box,j) => i !== j && box.left < right && box.right > left && box.top < bottom && box.bottom > top);
      }).map(el => el.textContent);
    }, visible);
    assert.deepEqual(problems,[]);
  };
  await labelsFit(3);
  const luoyang = visibleRows(p).filter({hasText:'洛阳市'}).first();
  await luoyang.focus();
  await shown(p, '#labels .reading.show');
  assert.equal(await p.innerText('#labels .reading.show .b-zh'),'洛阳市');
  await p.selectOption('#chinaRegion','41');
  await labelsFit(4);
  const label = p.locator(visible).filter({hasText:'郑州市'}).first();
  await label.click();
  await shown(p,'#assessCity');
  assert.equal(await p.innerText('#cName'),'郑州市');
  await p.click('#navBack');
  for (const [width,height] of [[320,568],[1440,900]]) {
    await p.setViewportSize({width,height});
    await p.selectOption('#chinaRegion','65');
    await labelsFit(width > 1000 ? 5 : 2);
    await p.selectOption('#chinaRegion','41');
    await labelsFit(width > 1000 ? 8 : 2);
  }
  await p.mouse.move(10,10);
  await visibleRows(p).filter({hasText:'鹤壁市'}).first().hover();
  await shown(p,'#labels .reading.show');
  assert.equal(await p.innerText('#labels .reading.show .b-zh'),'鹤壁市');
  await labelsFit(4);
  await p.close();
  console.log('✓ China label placement, list focus, pointing, clickable city names and long region names');
}

async function offlineFile() {
  const p = await pageFor({file:true,width:390,height:844,touch:true});
  await p.waitForSelector('html[data-relief=on]',{state:'attached'});
  await shown(p,'#offlineBanner');
  await p.click('#entryReplay');
  for (const e of events.cases) {
    if (e.id !== 'henan') await p.selectOption('#rpEvent',e.id);
    await ready(p,e.id);
    assert.equal(await p.locator('#rpCities button').count(),e.cities.length);
    assert.equal(await p.getAttribute('#rpSlider','max'), String(e.count - 1));
    assert.equal(await p.inputValue('#rpMetric'),e.metric);
    assert.equal(await p.locator('#rpPlot canvas').count(),1);
    await checkFit(p,['#rpTimeline','#rpPanel','#rpClose','#rpPlay','#rpPin','#rpEvent']);
    if (e.id === 'henan') {
      await drag(p,true);
      await p.click('#rpFold');
      assert.equal(await p.getAttribute('#rpFold','aria-expanded'),'false');
      await p.click('#rpFold');
    }
    if (e.cities.length > 1) {
      await p.selectOption('#rpMode','era5');
      assert.equal(await p.locator('#rpValues button').count(), e.cities.length);
      await p.locator('#rpCities button').last().click();
      assert.equal(hash(p).get('city'),e.cities.at(-1));
    } else {
      assert.equal(await p.locator('#rpMode').isDisabled(),true);
      assert.equal(await p.innerText('#rpZone'),'UTC+9');
    }
    await p.locator('#rpRecords button').first().click();
    const t = Date.parse(e.records[0].at);
    assert.equal(await hour(p),Math.floor((t / 1000 - e.first) / 3600));
    if (e.storm) {
      assert.match(await p.innerText('#rpTrackInfo'),/JMA/);
      assert.equal(await p.locator('#rpProvenance code').count(),3);
    }
    const csv = await downloadText(p, p.locator('#rpCsv'));
    assert.ok(csv.includes(e.sha256));
    assert.equal(csv.includes('"storm_fix"'),!!e.storm);
  }
  await p.click('#rpClose');
  await p.click('#entryChina');
  await p.selectOption('#chinaRegion','82');
  assert.equal(await visibleRows(p).count(),8);
  await visibleRows(p).first().click();
  await shown(p,'#wBody .w-note');
  await p.close();
  console.log('✓ Network disabled, file://, touch, four event packs, both typhoon tracks, offline CSV and Macao');
}

async function chinaReplayReturn() {
  const p = await pageFor({ width:1366, height:850 });
  const snap = () => p.evaluate(() => window.__SENTINEL_TEST.beaconSnapshot());
  const settle = () => p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const ids = s => [...s.visibleIds].sort((a, b) => a - b);
  const openViaHash = async (value, id) => {
    await p.evaluate(h => { location.hash = h; }, value);
    await ready(p, id);
  };
  const closePanel = async () => {
    await p.click('#rpClose');
    await p.waitForFunction(() => !document.documentElement.hasAttribute('data-replay'));
    await settle();
  };
  const assertRestored = (after, before, label) => {
    assert.equal(after.scope, 'china', label + ' scope');
    assert.ok(after.visible <= 40 && after.visible < after.total, `${label}: ${after.visible}/${after.total} beacons visible`);
    assert.equal(after.visible, before.visible, label + ' visible count');
    assert.deepEqual(ids(after), ids(before), label + ' visible ids');
    assert.equal(after.labelsShown, before.labelsShown, label + ' labels');
  };
  await p.click('#entryChina');
  await p.waitForFunction(() => document.documentElement.dataset.scope === 'china');
  await p.waitForFunction(() => window.__SENTINEL_TEST?.beaconSnapshot().visible > 0);
  await settle();
  const baseline = await snap();
  assert.equal(baseline.scope, 'china');
  assert.equal(baseline.total, 418, 'China has 418 places');
  assert.ok(baseline.visible > 0 && baseline.visible <= 40, 'overview keeps one beacon per province: ' + baseline.visible);
  assert.ok(baseline.visible < baseline.total, 'overview must not enable every place');
  // 1) China overview → replay via hash route → close: every province keeps its single beacon
  await openViaHash('#event=henan&h=89', 'henan');
  assert.equal((await snap()).visible, 0, 'replay hides globe beacons');
  await closePanel();
  assertRestored(await snap(), baseline, 'hash route');
  await p.screenshot({ path: 'work/gui-artifacts/china-replay-return.png' });
  // 2) City card entry: selected city must stay selected and visible
  await p.fill('#citySearch', 'zhengzhou');
  await p.waitForFunction(() => document.querySelectorAll('#cityList li:not([hidden]) .city-item').length === 1);
  await visibleRows(p).first().click();
  await shown(p, '#assessCity');
  assert.equal(await p.innerText('#cName'), '郑州市');
  await shown(p, '#placeReplay');
  const detailBefore = await snap();
  await p.click('#placeReplay');
  await ready(p, 'henan');
  assert.equal((await snap()).visible, 0, 'replay hides globe beacons from a city card');
  await p.click('#rpClose');
  await p.waitForFunction(() => !document.documentElement.hasAttribute('data-replay'));
  await shown(p, '#assessCity');
  await settle();
  const detailAfter = await snap();
  assertRestored(detailAfter, detailBefore, 'city card');
  assert.equal(detailAfter.selectedIdx, detailBefore.selectedIdx, 'selected city retained');
  // 3) Region filter (Macao districts) → replay → close: filtered set and district panel kept
  await p.click('#navBack');
  await shown(p, '#chinaRegion');
  await p.fill('#citySearch', '');
  await p.selectOption('#chinaRegion', '82');
  await shown(p, '#districtView:not([hidden])');
  await settle();
  const regionBefore = await snap();
  assert.equal(regionBefore.visible, 8, 'Macao region filter');
  await openViaHash('#event=henan&h=40', 'henan');
  assert.equal((await snap()).visible, 0, 'replay hides filtered beacons');
  await closePanel();
  assertRestored(await snap(), regionBefore, 'region filter');
  assert.equal(await p.isVisible('#districtView'), true, 'district panel survives replay return');
  // 4) Rapid open/close cycles leave no stale state
  for (let i = 0; i < 3; i++) {
    await openViaHash('#event=henan&h=' + (30 + i), 'henan');
    await closePanel();
  }
  assertRestored(await snap(), regionBefore, 'rapid cycles');
  await p.close();
  console.log('✓ Replay return keeps one China beacon per province (overview, city card, region filter, rapid cycles)');
}

async function languages() {
  // 真实用户路径：语言入口只在设置面板内；顶栏、回放与 MA 面板均不可再出现语言控件
  const p = await pageFor({file:true,width:320,height:568});
  await p.click('#btnSettings');
  await shown(p,'#settings');
  assert.equal(await p.locator('#rpLang').count(),0,'replay language selector removed');
  assert.equal(await p.locator('#maLangSelect').count(),0,'MA language selector removed');
  assert.equal(await p.locator('.bar #langSelect').count(),0,'top bar language selector removed');
  assert.equal(await p.locator('select#langSelect').count(),1,'single language selector in DOM');
  await shown(p,'#settings #langSelect');
  for (const lang of ['zh','ar','fr','ru','es','en']) {
    await p.selectOption('#settings #langSelect',lang);
    await p.waitForFunction(key => document.documentElement.lang === key, lang);
    await p.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    assert.equal(await p.getAttribute('html','dir'),lang === 'ar' ? 'rtl' : 'ltr');
    assert.equal(await p.inputValue('#settings #langSelect'),lang);
    assert.ok(await p.locator('#settings').evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'settings overflow ' + lang);
    const text = await p.innerText('#settings');
    assert.ok(!/\{\{|(?:settings|a11y|opt)\.[a-zA-Z]|undefined|NaN/.test(text),lang);
    // 320px 窄屏设置面板纵向滚动可达：滚入视口后语言行完整可操作
    await p.locator('#settings #langSelect').scrollIntoViewIfNeeded();
    const row = await p.locator('#settings #langSelect').boundingBox();
    assert.ok(row && row.x >= 0 && row.x + row.width <= 320 && row.y >= 0 && row.y + row.height <= 568,
      'language selector reachable in narrow settings: ' + JSON.stringify(row));
  }
  await p.keyboard.press('Escape');
  await p.waitForSelector('#settings', {state:'hidden'});
  await p.close();
  // 回放六语存活：面板内已无语言入口，经产品自带 changeLanguage 切换，六语/RTL/布局不回归
  const q = await pageFor({file:true,width:320,height:568,hash:'#event=yagi&mode=cities&model=ecmwf_ifs&h=55&city=cn-450500&a=0'});
  await ready(q,'yagi');
  for (const lang of ['zh','ar','fr','ru','es','en']) {
    await q.evaluate(code => window.__earthI18n.changeLanguage(code), lang);
    await q.waitForFunction(key => document.documentElement.lang === key, lang);
    await q.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    assert.equal(await q.getAttribute('html','dir'),lang === 'ar' ? 'rtl' : 'ltr');
    assert.equal(hash(q).get('a'),'0');
    assert.equal(await hour(q),55);
    const text = await q.innerText('#rpPanel');
    assert.ok(!/\{\{|(?:replay|event|atlas)\.[a-zA-Z]|undefined|NaN/.test(text),lang);
    await checkFit(q,['#rpTimeline','#rpPanel','#rpEvent','#rpClose','#rpPin','#rpSpeed','#rpBody','#rpLegend']);
  }
  for (const [width,height] of [[844,390],[768,1024],[912,680],[1024,768],[1440,900]]) {
    await q.setViewportSize({width,height});
    await q.waitForTimeout(180);
    await checkFit(q,['#rpTimeline','#rpPanel','#rpEvent','#rpClose','#rpPin','#rpBody','#rpLegend']);
  }
  await q.click('#rpClose');
  await q.close();
  console.log('✓ Language selector lives only in settings; six languages, RTL, 320px phone, landscape, tablet and desktop');
}

async function unavailable() {
  const p = await pageFor({setup:async page => {
    await page.route('**/data/relief/*', r=>r.abort());
    await page.route('**/vendor/uplot/**', r=>r.abort());
    await page.route('**/data/events/' + events.cases[1].path, r=>r.fulfill({contentType:'application/json',body:'{}'}));
  }});
  await p.click('#entryReplay');
  await ready(p,'henan');
  await p.click('#rpNext');
  assert.equal(await hour(p),90);
  assert.match(await p.innerText('#rpValues'),/mm/);
  await p.selectOption('#rpEvent',events.cases[1].id);
  await p.waitForFunction(()=>!document.getElementById('rpPanel').hasAttribute('aria-busy'));
  assert.equal(await p.inputValue('#rpEvent'),'henan');
  assert.equal(hash(p).get('event'),'henan');
  await p.click('#rpClose');
  await shown(p,'#entryFeatured');
  await p.close();
  console.log('✓ Optional terrain and plot missing, corrupt pack rejected, previous timeline retained');
}

async function districts() {
  const p = await pageFor({width:1280,height:800});
  await p.click('#entryChina');
  await p.selectOption('#chinaRegion','81');
  await shown(p,'#districtPlot');
  assert.equal(await p.locator('#districtDots span').count(),18);
  await visibleRows(p).nth(1).focus();
  assert.equal(await p.innerText('#districtRead'),'湾仔区');
  await p.focus('#districtDots .current');
  await p.keyboard.press('ArrowRight');
  assert.equal(await p.innerText('#districtRead'),'东区');
  await p.keyboard.press('Enter');
  await shown(p, '#assessCity');
  assert.equal(await p.innerText('#cName'),'东区');
  await p.click('#navBack');
  await p.click('#districtClose');
  await shown(p,'#districtOpen');
  await p.click('#districtOpen');
  await p.selectOption('#chinaRegion','82');
  assert.equal(await p.locator('#districtDots span').count(),8);
  await p.setViewportSize({width:320,height:568});
  await p.click('#districtMax');
  await shown(p,'#districtDialog[open]');
  await p.locator('.district-hit[data-city="cn-82-11875160"] span').click();
  await shown(p,'#assessCity');
  assert.equal(await p.innerText('#cName'),'路氹填海区');
  assert.equal(await p.isVisible('#districtDialog'),false);
  await p.click('#navBack');
  await p.click('#districtMax');
  await p.keyboard.press('Escape');
  await shown(p,'#districtMax');
  await p.click('#chinaAll');
  assert.equal(await p.isVisible('#districtView'),false);
  await p.click('#scopeFeatured');
  assert.equal(await visibleRows(p).count(),8);
  await p.close();
  console.log('✓ Hong Kong / Macao diagram, list focus, keyboard selection, enlarged narrow-screen labels and return');
}
async function replayCommands() {
  const p = await pageFor({file:true});
  await p.focus('#entryReplay');
  await p.keyboard.press('Tab');
  assert.equal(await p.evaluate(() => document.activeElement.dataset.event),'heat');
  await p.keyboard.press('ArrowRight');
  assert.equal(await p.evaluate(() => document.activeElement.dataset.event),'yagi');
  await p.keyboard.press('Tab');
  assert.equal(await p.evaluate(() => document.activeElement.id),'entryFeatured');
  await p.click('#maBtn');
  const send = async command => {
    await p.fill('#maInput', command);
    await p.press('#maInput', 'Enter');
  };
  await send('回放郑州和新乡 2021年7月20日17时');
  await ready(p, 'henan');
  assert.equal(await hour(p),89);
  assert.equal(await p.inputValue('#rpMode'),'era5');
  assert.equal(hash(p).get('city'),'cn-410100');
  await p.click('#rpClose');
  await send('回放天津 2019-10-12 16:00');
  await shown(p,'#maChips .ma-ask');
  assert.match(await p.innerText('#maChips'),/没有匹配的历史整点资料/);
  await send('回放');
  assert.equal(await p.locator('#maChips [data-replay]').count(),4);
  await p.click('#maChips [data-replay="hagibis"]');
  await ready(p,'hagibis');
  assert.equal(await p.evaluate(()=>localStorage.getItem('earth.ma_profiles')),null);
  await p.click('#rpClose');
  assert.equal(await p.locator('#maSteps li').count(),0);
  await p.close();
  console.log('✓ Offline replay commands, unavailable hours, time-local cross-city selection and keyboard event toolbar');
}

async function clarifyPlace() {
  const p = await pageFor({width:1280,height:840});
  await p.click('#maBtn');
  await p.fill('#maInput','suzhou');
  await p.press('#maInput','Enter');
  await shown(p,'#maChips .ma-ask');
  const chips = p.locator('#maChips .ma-chip');
  assert.equal(await chips.count(),2);
  assert.match(await chips.first().innerText(),/苏州.*江苏/);
  assert.match(await chips.last().innerText(),/宿州.*安徽/);
  assert.equal(await p.evaluate(()=>localStorage.getItem('earth.ma_profiles')),null);
  await chips.last().click();
  await p.waitForFunction(() => !window.__MA.MA.busy && window.__MA.MA.currentArchive);
  assert.equal(await p.evaluate(()=>window.__MA.MA.currentArchive.city_id),'cn-341300');
  assert.equal(await chips.count(),8);
  assert.equal(await p.isVisible('#maChips .ma-ask'),false);
  await p.close();
  console.log('✓ Ambiguous query resolved explicitly before creating an assessment');
}

async function onlineCoordinates() {
  // Simulate online mode at the browser boundary. No upstream network, writes or API keys.
  const seen = [];
  const p = await pageFor({ setup: async page => {
    await page.route('**/api/health*',r => r.fulfill({json:{ok:true,mode:'online',effective:'online'}}));
    await page.route(/\/api\/(?:weather\?|climate\/)/, async r => {
      const u = new URL(r.request().url());
      const key = u.pathname.split('/').pop();
      const query = Object.fromEntries(u.searchParams);
      seen.push([key,query]);
      if (key === 'weather') {
        await r.fulfill({json:{ok:true,cond:'晴',temp:21,code:0,observedAt:'2026-10-01T12:00:00Z'}});
      } else {
        await r.fulfill({status:503,json:{ok:false,error:'source_unreachable'}});
      }
    });
  }});
  await p.click('#entryChina');
  await p.fill('#citySearch','上海市');
  await p.press('#citySearch','Enter');
  await p.waitForFunction(() => document.getElementById('wBody').textContent.includes('21'));
  await shown(p, '#assessCity');
  assert.equal(await p.innerText('#cName'), '上海市');
  assert.equal(await p.isVisible('#offlineBanner'), false);
  const point = {lat:'31.2222', lon:'121.4581'};
  assert.deepEqual(seen.filter(([k])=>k==='weather').at(-1),['weather',point]);
  seen.length = 0;
  await p.click('#assessCity');
  await p.waitForFunction(() => !window.__MA.MA.busy && window.__MA.MA.currentArchive, undefined, {timeout:30000});
  for (const name of ['heat','air','flood','cyclones','earthquakes','wildfire','disasters']) {
    const args = seen.find(([key])=>key===name)?.[1];
    assert.ok(args, name);
    assert.equal(args.city, undefined);
    assert.deepEqual({lat:args.lat,lon:args.lon},point,name);
  }
  assert.equal(seen.find(([k])=>k==='sdg')?.[1].country, 'CN');
  assert.equal(await p.evaluate(()=>window.__MA.MA.currentArchive.risk_level), 'insufficient');
  for (const city of ['beijing','cn-71-1675151','cn-81-7533607','cn-82-11875160','cn-320500','cn-341300']) {
    const place = directory.places.find(x => x.ref===city || 'cn-'+x.code===city);
    const args = city==='beijing' ? {city} : {lat:String(place.lat),lon:String(place.lon)};
    await p.evaluate(city => window.__MA.callTool('climate_heat',{city},'zh'),city);
    assert.deepEqual(seen.at(-1), ['heat',args],city);
  }
  await p.close();
  console.log('✓ Online request simulation, seven local hazard queries, SDG, Hong Kong / Macao / Taiwan and unavailable sources');
}

async function catalogueFailure() {
  const p = await pageFor({ setup: async page => {
    await page.route('**/data/china/*', r => r.abort());
  }});
  assert.equal(await p.isDisabled('#entryChina'),true);
  assert.equal(await p.isDisabled('#entryReplay'),true);
  assert.equal(await p.isDisabled('#entryFeatured'),false);
  await p.click('[data-event="hagibis"]');
  await ready(p,'hagibis');
  assert.equal(await p.locator('#rpEvent option').count(),1);
  await p.close();
  const q = await pageFor({ setup: async page => {
    await page.route('**/data/events/manifest.json', r => r.fulfill({json:{cases:[]}}));
    await page.route('**/data/china/*', r => r.fulfill({json:{regions:[]}}));
  }});
  assert.equal(await q.isDisabled('#entryChina'),true);
  assert.equal(await q.isDisabled('#entryReplay'),true);
  await q.click('#entryFeatured');
  assert.equal(await visibleRows(q).count(),8);
  await q.close();
  console.log('✓ Incomplete local catalogues keep unaffected events, capitals and original city list usable');
}

async function main() {
  await start();
  browser = await chromium.launch({
    ...(launched ? {executablePath:launched} : browserId === 'chromium' ? {} : {channel:browserId}),
    headless:true, ignoreDefaultArgs:['--disable-ipc-flooding-protection'], args:['--enable-unsafe-swiftshader','--disable-background-networking','--no-first-run']
  });
  console.log('[atlas-gui]', browserId, browser.version());
  const checks = { replayFlow, rapidScrub, chinaFlow, chinaReplayReturn, mapLabels, offlineFile, languages, unavailable, catalogueFailure, onlineCoordinates, clarifyPlace, districts, replayCommands, ...motionCases(pageFor) };
  const named = process.argv.find(x => x.startsWith('--only='))?.slice(7);
  for (const name of named ? named.split(',') : Object.keys(checks)) {
    assert.ok(Object.hasOwn(checks, name), 'No such GUI check: ' + name);
    await checks[name]();
  }
  assert.deepEqual(issues, []);
}

try {
  await main();
} finally {
  if (browser) await browser.close();
  if (server?.exitCode === null) {
    const done = once(server,'exit');
    server.kill();
    await done;
  }
  if (issues.length) console.error('Browser errors:',issues.slice(0,8));
}
