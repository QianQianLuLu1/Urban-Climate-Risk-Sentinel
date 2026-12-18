/* Uses the isolated, offline Playwright pages from gui-atlas.mjs. */
import assert from 'node:assert/strict';

export function motionCases(pageFor) {
  const open = (prefs = {}, options = {}) => pageFor({
    motion: true, lang: 'zh', ...options,
    setup: p => p.addInitScript(values => {
      if (sessionStorage.getItem('setup')) return;
      for (const [key, value] of Object.entries(values)) localStorage.setItem('earth.' + key, value);
      sessionStorage.setItem('setup', '1');
    }, { glass:'on', ...prefs })
  });
  const levels = '#glassLevels input[type="radio"]';
  const blur = (p, selectors) => p.evaluate(list => list.map(css => {
    const [selector, pseudo] = css.split('::');
    const s = getComputedStyle(document.querySelector(selector), pseudo ? '::' + pseudo : null);
    const value = s.backdropFilter || s.webkitBackdropFilter || '';
    return Number(/blur\(([\d.]+)px\)/.exec(value)?.[1] || 0);
  }), selectors);
  const surfaces = ['.stage-hud .view-seg', '#planetCard', '.panel::before', '#settings', '#maPanel',
    '#gePanel', '.ge-hud', '#rpTimeline', '#districtCard', '#timeChip'];
  const ready = p => p.waitForFunction(() => window.__earthBoot?.state === 'ready');

  // Observe the preference change in the page. A round trip to the test process
  // can miss a short animation entirely on slow GPU hosts.
  async function restoreWithoutReplay(p, selectors) {
    const probe = await p.evaluateHandle(css => {
      const root = document.documentElement;
      const samples = [];
      const sample = () => {
        if (root.dataset.anims !== 'on') return;
        samples.push([...document.querySelectorAll(css)].filter(node =>
          node.getAnimations().some(a => !(a instanceof CSSTransition) &&
            a.playState === 'running' && Number.isFinite(a.effect.getTiming().iterations))
        ).map(node => node.id || node.getAttribute('class') || node.localName));
      };
      const observer = new MutationObserver(sample);
      observer.observe(root, {attributes:true, attributeFilter:['data-anims']});
      return () => { observer.disconnect(); sample(); return samples; };
    }, selectors);
    await p.emulateMedia({ reducedMotion:'no-preference' });
    await p.waitForFunction(() => document.documentElement.dataset.anims === 'on');
    const frames = await probe.evaluate(finish => finish());
    await probe.dispose();
    assert.ok(frames.length >= 2, 'observed restoration of the motion preference');
    assert.deepEqual(frames.flat(), [], 'restoring motion must not re-animate existing content');
  }

  async function glassLevels() {
    const p = await open({ glassLevel:'invalid' });
    await p.click('#btnSettings');
    assert.equal(await p.locator(levels).count(), 3, 'three material choices');
    assert.equal(await p.inputValue(levels + ':checked'), 'natural');
    const sizes = [];
    for (const value of ['realistic','natural','soft']) {
      await p.click('#glassLevels label:has([value="' + value + '"])');
      assert.equal(await p.inputValue(levels + ':checked'), value);
      sizes.push(await blur(p, surfaces));
    }
    surfaces.forEach((sel, i) => assert.ok(sizes[0][i] > 0 && sizes[0][i] < sizes[1][i] &&
      sizes[1][i] < sizes[2][i], 'blur must increase at ' + sel + ' ' + sizes.map(s => s[i])));
    await p.click('#tglGlass');
    assert.equal(await p.locator(levels + ':disabled').count(), 3);
    await p.reload();
    await ready(p);
    assert.equal(await p.getAttribute('html','data-glass'), 'off');
    await p.click('#btnSettings');
    await p.click('#tglGlass');
    assert.equal(await p.inputValue(levels + ':checked'), 'soft');
    await p.focus(levels + ':checked');
    await p.keyboard.press('ArrowLeft');
    assert.equal(await p.inputValue(levels + ':checked'), 'natural');
    assert.equal(await p.evaluate(() => localStorage.getItem('earth.glassLevel')), 'natural');
    await p.close();
    console.log('✓ Blur strength, invalid preference, persistence and keyboard selection');
  }

  async function materialPreferences() {
    const p = await pageFor({ motion:true });
    const cdp = await p.context().newCDPSession(p);
    const transparency = value => cdp.send('Emulation.setEmulatedMedia', {
      features:[{ name:'prefers-reduced-transparency', value }]
    });
    await transparency('reduce');
    await p.waitForFunction(() => document.documentElement.dataset.glass === 'off');
    await p.click('#btnSettings');
    assert.ok(await p.isVisible('#glassReduced'));
    assert.equal(await p.evaluate(() => localStorage.getItem('earth.glass')), null);
    await transparency('no-preference');
    await p.waitForFunction(() => document.documentElement.dataset.glass === 'on');
    await transparency('reduce');
    await p.waitForFunction(() => document.documentElement.dataset.glass === 'off');
    await p.click('#tglGlass');
    await p.reload();
    await ready(p);
    assert.equal(await p.getAttribute('html','data-glass'), 'on', 'manual preference wins after reload');
    await p.addInitScript(() => {
      const supports = CSS.supports.bind(CSS);
      CSS.supports = (...args) => !args[0].includes('backdrop-filter') && supports(...args);
    });
    await p.reload();
    await ready(p);
    await p.click('#btnSettings');
    assert.ok(await p.isVisible('#glassUnsupported'));
    assert.ok(await p.isDisabled('#tglGlass'));
    assert.equal(await p.locator(levels + ':disabled').count(), 3);
    assert.deepEqual(await blur(p, surfaces), surfaces.map(() => 0));
    assert.equal(await p.evaluate(() => localStorage.getItem('earth.glass')), 'on');
    await p.close();
    console.log('✓ System transparency changes, explicit override and unsupported browser fallback');
  }

  async function glassOff() {
    const p = await open({glass:'off'});
    await p.click('#btnSettings');
    assert.deepEqual(await blur(p, surfaces), surfaces.map(() => 0), 'glass leaked into a solid surface');
    await p.click('#tglLight');
    assert.equal(await p.locator('.touch-glow').count(), 0, 'no glow on solid materials');
    await p.close();
    console.log('✓ All surfaces respect opaque mode');
  }

  async function touchLight() {
    const p = await open({}, { width:390, height:844, touch:true });
    await p.waitForTimeout(720);
    const box = await p.locator('#entryReplay').boundingBox();
    const client = await p.context().newCDPSession(p);
    const send = (type, points = []) => client.send('Input.dispatchTouchEvent', { type, touchPoints:points });
    const point = { x: Math.round(box.x+19), y: Math.round(box.y+18) };
    await send('touchStart', [point]);
    const spots = await p.locator('.touch-glow').evaluateAll(nodes => nodes.map(node => {
      const r = node.getBoundingClientRect();
      return [r.x+r.width/2, r.y+r.height/2, getComputedStyle(node).pointerEvents];
    }));
    assert.equal(spots.length, 1, 'one light at the original contact');
    assert.ok(Math.abs(spots[0][0]-point.x) < 3 && Math.abs(spots[0][1]-point.y) < 3);
    assert.equal(spots[0][2], 'none');
    await send('touchCancel');
    await p.waitForTimeout(150);
    assert.equal(await p.locator('.touch-glow').count(), 0);
    await send('touchStart', [point]);
    await send('touchMove', [{x:point.x, y:point.y-24}]);
    await send('touchEnd');
    assert.equal(await p.locator('.touch-glow').count(), 0, 'drag cancels the light');
    await p.tap('#entryReplay');
    await p.waitForFunction(() => document.getElementById('rpCurrent').dateTime);
    await p.waitForTimeout(650);
    await p.tap('#rpPin');
    assert.equal(await p.locator('.touch-glow').count(), 1);
    await p.waitForTimeout(650);
    assert.equal(await p.locator('.touch-glow').count(), 0);
    await p.tap('#rpSlider');
    assert.equal(await p.locator('.touch-glow').count(), 0, 'timeline keeps native dragging');
    await p.close();
    console.log('✓ Touch origin, cancellation, replay controls and cleanup');
  }

  async function interruptMotion() {
    const p = await open();
    const frames = await p.evaluate(() => {
      const t = document.getElementById('btnSettings');
      const panel = document.getElementById('settings');
      const opacity = () => Number(getComputedStyle(panel).opacity);
      t.click();
      const opening = panel.getAnimations().find(a =>
        a.effect.getKeyframes().some(frame => frame.opacity != null));
      if (!opening) return null;
      // Seek inside the opening instead of racing the compositor with a timer.
      opening.currentTime = opening.effect.getComputedTiming().activeDuration / 2;
      const middle = opacity();
      t.click();
      const closing = opacity(), inert = panel.inert;
      t.click();
      return { middle, closing, inert, reopened:opacity(), interactive:!panel.inert };
    });
    assert.ok(frames && frames.middle > 0 && frames.middle < 1, 'opening should have a visible intermediate frame');
    assert.ok(frames.inert && frames.interactive, 'only the latest panel state accepts input');
    assert.ok(Math.abs(frames.middle - frames.closing) < .01 && Math.abs(frames.middle - frames.reopened) < .01,
      'reversing an interrupted drawer must preserve its current opacity');
    await p.waitForFunction(() => !document.getElementById('settings').getAnimations().length);
    assert.equal(await p.isVisible('#settings'), true, 'reopen while closing');
    assert.equal(await p.getAttribute('#btnSettings','aria-expanded'), 'true');
    assert.equal(await p.evaluate(() => document.getElementById('entryReplay').closest('[inert]') !== null), true);
    await p.keyboard.press('Escape');
    await p.click('#entryFeatured');
    await p.keyboard.press('Control+Shift+a');
    await p.waitForFunction(() => document.documentElement.dataset.anims === 'off');
    assert.equal(await p.locator('.view[data-active]').count(), 1, 'disable during transition');
    assert.equal(await p.locator('.view.leaving,.touch-glow').count(), 0);
    await p.close();
    console.log('✓ Interrupted actions leave the latest view interactive');
  }

  async function compactPanels() {
    const p = await open({}, { width:390, height:844, touch:true });
    const switchPanel = selector => p.locator(selector).evaluate(button => {
      button.focus({ preventScroll:true });
      const existing = new Set(document.getAnimations());
      button.click();
      const travel = css => {
        const frames = document.querySelector(css).getAnimations().filter(a => !existing.has(a))
          .flatMap(a => a.effect.getKeyframes());
        return Math.max(0, ...frames.map(f => Math.abs(parseFloat(f.translate?.split(' ')[1])) || 0));
      };
      return { bar:travel('.panel > .bar'), body:travel('.panel-body'), replay:travel('#rpPanel'),
        panel:travel('.panel'), timeline:travel('#rpTimeline') };
    });
    const list = await switchPanel('#entryFeatured');
    assert.ok(list.bar > 0 && list.bar <= 12 && list.body === list.bar && list.panel === 0,
      'only the header and content shift a short distance, keeping the background in place');
    await p.tap('#navBack');
    await p.tap('#maBtn');
    assert.equal(await p.locator('.panel').evaluate(el => el.inert), true);
    assert.equal(await p.locator('#maPanel').evaluate(el => el.contains(document.activeElement)), true);
    await p.keyboard.press('Escape');
    assert.equal(await p.evaluate(() => document.activeElement.id), 'maBtn');
    assert.equal(await p.locator('.panel').evaluate(el => el.inert), false);
    await p.locator('#maPanel').waitFor({ state:'hidden' });
    await p.tap('#entryReplay');
    await p.waitForFunction(() => document.getElementById('rpCurrent').dateTime && !window.__ORBIT_TEST.snapshot().cityTween);
    const time = await p.getAttribute('#rpCurrent','datetime');
    const fold = await switchPanel('#rpFold');
    assert.ok(fold.replay > 0 && fold.replay <= 12 && fold.panel === 0 && fold.timeline === 0,
      'fold feedback stays inside the panel and leaves the chart anchored');
    assert.equal(await p.getAttribute('#rpFold','aria-expanded'), 'false');
    assert.equal(await p.isVisible('#rpBody'), false);
    await switchPanel('#rpFold');
    await p.emulateMedia({ reducedMotion:'reduce' });
    await p.waitForFunction(() => document.documentElement.dataset.anims === 'off');
    assert.equal(await p.evaluate(() => document.activeElement.id), 'rpFold');
    assert.equal(await p.getAttribute('#rpFold','aria-expanded'), 'true');
    assert.equal(await p.isVisible('#rpBody'), true);
    assert.equal(await p.getAttribute('#rpCurrent','datetime'), time);
    const motionLeft = () => p.locator('.panel,#rpPanel,#rpTimeline').evaluateAll(nodes => nodes.some(el => el.getAnimations().length));
    assert.equal(await motionLeft(), false);
    await p.tap('#rpFold');
    assert.equal(await p.getAttribute('#rpFold','aria-expanded'), 'false');
    assert.equal(await motionLeft(), false);
    await p.setViewportSize({ width:1050, height:740 });
    await p.waitForSelector('#rpFold[aria-expanded="true"]', { state:'attached' });
    assert.equal(await p.isVisible('#rpBody'), true);
    await p.close();
    console.log('✓ Mobile panel, agent focus handoff, replay folding, motion interruption and resize');
  }

  async function districtMotion() {
    const p = await open();
    await p.click('#entryChina');
    const results = await p.locator('#chinaRegion').evaluate(select => {
      const rows = Array.from(document.querySelectorAll('#cityList > li'));
      return ['81','82','81'].map(code => {
        select.value = code;
        select.dispatchEvent(new Event('change', {bubbles:true}));
        const active = rows.filter(row => row.getAnimations().length);
        return { matches:rows.filter(row => !row.hidden).length, moving:active.length,
          stale:active.some(row => row.hidden) };
      });
    });
    assert.deepEqual(results.map(r => r.matches), [18,8,18]);
    assert.ok(results.every(r => r.moving > 0 && r.moving <= 8 && !r.stale), 'only the latest visible results should move');
    await p.setViewportSize({ width:390, height:844 });
    await p.waitForSelector('#districtMax');
    const opened = await p.locator('#districtMax').evaluate(button => {
      button.focus();
      button.click();
      const dialog = document.getElementById('districtDialog');
      return { focus:document.activeElement.id, open:dialog.open,
        moving:dialog.getAnimations().some(a => a.effect.getKeyframes().some(f => f.translate)) };
    });
    assert.deepEqual(opened, { focus:'districtClose', open:true, moving:true });
    await p.keyboard.press('Escape');
    await p.waitForSelector('#districtView > #districtCard #districtMax');
    assert.equal(await p.evaluate(() => document.activeElement.id), 'districtMax');
    await p.keyboard.press('Control+Shift+a');
    assert.equal(await p.locator('#districtCard,#districtDialog,#cityList > li').evaluateAll(nodes =>
      nodes.some(el => el.getAnimations().length)), false);
    await p.click('#chinaAll');
    assert.equal(await p.isVisible('#districtView'), false);
    assert.equal(await p.locator('#cityList > li:not([hidden])').count(), 418);
    await p.close();
    console.log('✓ Rapid region filtering, district expansion, Escape focus and motion cleanup');
  }

  async function reducedMotion() {
    const p = await open({}, { file:true, width:320, height:568, touch:true, lang:'ar' });
    await p.emulateMedia({ reducedMotion:'reduce' });
    await p.waitForFunction(() => document.documentElement.dataset.anims === 'off');
    await p.tap('#btnSettings');
    assert.equal(await p.locator('.touch-glow').count(), 0);
    assert.equal(await p.locator('#planetCard').evaluate(el => getComputedStyle(el).animationName), 'none');
    assert.equal(await p.locator(levels).count(), 3);
    assert.ok(await p.locator('#settings').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await p.tap('#glassLevels label:has([value="realistic"])');
    assert.equal(await p.inputValue(levels + ':checked'), 'realistic');
    await p.close();
    console.log('✓ Offline preview, RTL, narrow settings and reduced motion');
  }
  async function cityFeedback() {
    const p = await open();
    await p.click('#entryFeatured');
    await p.waitForTimeout(360);
    const counts = await p.evaluate(() => {
      const results = [];
      for (const id of ['scopeCapitals','scopeFeatured','scopeCapitals']) {
        document.getElementById(id).click();
        results.push(document.querySelectorAll('#cityList .city-item').length);
      }
      return results;
    });
    assert.deepEqual(counts, [193,8,193], 'the selected scope must match its list immediately');
    assert.ok(await p.evaluate(() => Array.from(document.querySelectorAll('#cityList .city-item'))
      .filter(el => el.getAnimations().length).length <= 8), 'long lists must not animate off-screen rows');
    await p.emulateMedia({ reducedMotion:'reduce' });
    await p.waitForFunction(() => document.documentElement.dataset.anims === 'off');
    assert.equal(await p.locator('.city-arrival').count(), 0);
    await p.keyboard.press('Control+Shift+a');
    assert.equal(await p.getAttribute('#tglAnims','aria-checked'), 'false');
    assert.equal(await p.evaluate(() => localStorage.getItem('earth.anims')), null);
    await restoreWithoutReplay(p, '.panel-body, .city-item');
    assert.equal(await p.locator('.panel-body').evaluate(el => getComputedStyle(el).animationName), 'none',
      'restoring motion must not replay the intro');
    const entering = await p.evaluate(() => {
      document.getElementById('scopeChina').click();
      const buttons = [...document.querySelectorAll('#cityList .city-item')];
      const rows = buttons.filter(el => el.getAnimations().some(a =>
        !(a instanceof CSSTransition) && a.playState === 'running' && a.effect.getTiming().duration > 0));
      const view = document.getElementById('view-list').getBoundingClientRect();
      return { total:buttons.length, moving:rows.length, outside:rows.filter(el => {
        // content-visibility:auto can defer the button's own box until paint.
        const box = el.parentElement.getBoundingClientRect();
        return box.bottom <= view.top || box.top >= view.bottom;
      }).length };
    });
    assert.equal(entering.total, 418);
    assert.ok(entering.moving > 0 && entering.moving <= 8, 'China should animate 1–8 rows: ' + entering.moving);
    assert.equal(entering.outside, 0, 'China only animates visible rows');
    await p.close();
    console.log('✓ Rapid scope changes, bounded list animation and live preferences');
  }

  async function viewHandoffs() {
    const p = await open();
    await p.click('#entryChina');
    await p.waitForFunction(() => window.__ORBIT_TEST.snapshot().zoom === 1.48);
    await p.click('#viewOrbit');
    await p.waitForFunction(() => !window.__ORBIT_TEST.snapshot().tween);
    await p.click('#viewEarth');
    await p.waitForFunction(() => window.__ORBIT_TEST.snapshot().zoom > 1.04);
    const switched = await p.evaluate(() => {
      const read = () => window.__ORBIT_TEST.snapshot();
      const before = read();
      document.getElementById('scopeFeatured').click();
      return [before.tween, before.zoom, read().zoom];
    });
    assert.ok(switched[0], 'changed scope during the return flight');
    assert.equal(switched[1], switched[2], 'changing scope must not jump the zoom');
    await p.waitForFunction(() => !window.__ORBIT_TEST.snapshot().tween);
    assert.equal(await p.evaluate(() => window.__ORBIT_TEST.snapshot().zoom), 1);
    await p.click('#navBack');

    // The user can exit while Cesium is still downloading and start a replay.
    let release;
    const hold = new Promise(resolve => { release = resolve; });
    await p.route('**/Cesium.js', async route => { await hold; await route.continue(); });
    try {
      await p.click('#btnSettings');
      const loading = p.waitForRequest('**/Cesium.js');
      await p.click('#tglGodsEye');
      await loading;
      assert.equal(await p.getAttribute('#godsEye','data-waiting'), '', 'loading is distinct from a painted Cesium frame');
      assert.ok(await p.isEnabled('#geExit'));
      await p.click('#geExit');
      assert.equal(await p.getAttribute('#godsEye','data-waiting'), null);
      await p.click('#entryReplay');
      await p.waitForFunction(() => document.getElementById('rpCurrent').dateTime, null, {timeout:3000});
    } finally { release(); }
    await p.waitForFunction(() => !document.getElementById('tglGodsEye').disabled);
    assert.equal(await p.getAttribute('html','data-ge'), 'off');
    assert.ok(await p.isVisible('#rpTimeline'), 'the late engine load must not interrupt replay');
    await p.close();
    console.log('✓ Scope change during return from solar view and replay during cancelled imagery loading');
  }

  // Read before and after dispatch in a single task. A round trip to the
  // driver would include part of the flight and hide one-frame jumps.
  async function cameraAction(p, selector) {
    const result = await p.locator(selector).first().evaluate(el => {
      const read = () => {
        const { cam, viewTarget, zoom, fov, fade } = window.__ORBIT_TEST.snapshot();
        return { cam, viewTarget, zoom, fov, fade };
      };
      el.focus({ preventScroll:true });
      const before = read();
      el.click();
      const { kind, cityTween, controlsEnabled } = window.__ORBIT_TEST.snapshot();
      return { before, after:read(), kind, cityTween, controlsEnabled, focus:document.activeElement.id };
    });
    assert.deepEqual(result.after, result.before, selector + ' must leave the first camera pose intact');
    assert.equal(result.controlsEnabled, false, 'controls are suspended during the flight');
    return result;
  }

  async function orbitRoutes() {
    // Shorter viewport keeps the selection halo within its visible size range.
    const p = await open({ anims:'off' }, { width:1200, height:600 });
    await p.click('#viewOrbit');
    await p.click('#olJupiter');
    await p.waitForFunction(() => window.__ORBIT_TEST.snapshot().bodies.jupiter?.haloOpacity > 0);
    const pulse = await p.evaluate(async () => {
      const values = [];
      const start = performance.now();
      do {
        await new Promise(requestAnimationFrame);
        values.push(window.__ORBIT_TEST.snapshot().bodies.jupiter.haloOpacity);
      } while (performance.now() - start < 240 || values.length < 4);
      return values;
    });
    assert.ok(pulse.every(x => x > 0 && Math.abs(x - pulse[0]) < .001), 'motion off keeps a visible, steady selection halo');
    await p.keyboard.press('Control+Shift+a');
    await p.waitForFunction(steady => Math.abs(window.__ORBIT_TEST.snapshot().bodies.jupiter.haloOpacity - steady) > .02, pulse[0]);

    const checkFlight = async kind => {
      await p.waitForFunction(target => {
        const s = window.__ORBIT_TEST.snapshot();
        return s.kind === target && !s.cityTween && !s.controlsEnabled && s.fade > .05 && s.fade < .95;
      }, kind);
      await p.waitForFunction(() => {
        const s = window.__ORBIT_TEST.snapshot();
        return !s.tween && !s.cityTween && s.controlsEnabled;
      });
    };
    await p.click('#entryReplay');
    await p.waitForFunction(() => document.getElementById('rpCurrent').dateTime);
    await checkFlight('home');
    assert.equal(await p.evaluate(() => document.activeElement.id), 'rpSlider');
    const back = await cameraAction(p, '#rpClose');
    assert.equal(back.focus, 'entryReplay', 'restore focus before the camera arrives');
    assert.equal(back.kind, 'jupiter');
    assert.equal(back.cityTween, null);
    await checkFlight('jupiter');
    const planet = await p.evaluate(() => window.__ORBIT_TEST.snapshot());
    assert.ok(planet.sel === 'jupiter' && planet.focus === 'jupiter' && planet.cardOpen);
    await p.click('#entryFeatured');
    const city = await cameraAction(p, '#cityList .city-item');
    assert.equal(city.kind, 'home');
    assert.equal(city.cityTween, null);
    await checkFlight('home');
    const earth = await p.evaluate(() => window.__ORBIT_TEST.snapshot());
    assert.ok(earth.selectedIdx === 0 && earth.fade === 0 && !earth.cardOpen);
    assert.equal(await p.getAttribute('html', 'data-transition'), null);
    await p.close();
    console.log('✓ Static planet halo and uninterrupted planet → replay → planet → city camera flights');
  }

  async function cityCamera() {
    const p = await open();
    const atRest = () => p.waitForFunction(() => window.__ORBIT_TEST.snapshot().cityTween === null);
    await p.click('#entryChina');
    await atRest();
    const { origin, start, before, after } = await p.evaluate(async () => {
      const read = () => {
        const { cam, zoom, cityTween } = window.__ORBIT_TEST.snapshot();
        return { cam, zoom, cityTween };
      };
      const cities = document.querySelectorAll('#cityList .city-item');
      const origin = read();
      cities[3].click();
      const start = read();
      // The renderer can be capped at 30 fps even on a high refresh display.
      for (let i = 0; i < 10; i++) {
        await new Promise(requestAnimationFrame);
        if (i > 0 && read().zoom !== origin.zoom) break;
      }
      const before = read();
      cities[55].click();
      return { origin, start, before, after:read() };
    });
    assert.equal(origin.zoom, 1.48);
    assert.equal(start.zoom, origin.zoom, 'selecting the first city must not snap the zoom');
    assert.equal(start.cityTween?.toZoom, 4.2);
    assert.equal(before.cityTween?.index, 3);
    assert.ok(before.zoom > origin.zoom && before.zoom < start.cityTween.toZoom, 'sampled an in-flight zoom');
    assert.deepEqual(after.cam, before.cam, 'retargeting uses the current camera position');
    assert.equal(after.zoom, before.zoom);
    assert.equal(after.cityTween?.index, 55);
    await p.waitForFunction(() => {
      const s = window.__ORBIT_TEST.snapshot();
      return s.cityTween === null && s.selectedIdx === 55 && s.arrival === 55 && s.zoom === 4.2;
    });
    await p.waitForFunction(() => window.__ORBIT_TEST.snapshot().arrival === -1);
    await p.click('#navBack');
    await atRest();
    const search = await p.locator('#citySearch').evaluate(async input => {
      input.focus();
      input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles:true }));
      input.value = 'zhengzhou';
      input.dispatchEvent(new InputEvent('input', { bubbles:true, data:input.value, isComposing:true }));
      // Stay in composition past the search delay, then select the filtered result.
      await new Promise(resolve => setTimeout(resolve, 150));
      const { cityTween, zoom } = window.__ORBIT_TEST.snapshot();
      const matches = document.querySelectorAll('#cityList li:not([hidden]) .city-item');
      input.dispatchEvent(new CompositionEvent('compositionend', { bubbles:true, data:input.value }));
      matches[0]?.click();
      return { cityTween, zoom, count:matches.length, flight:window.__ORBIT_TEST.snapshot().cityTween };
    });
    assert.equal(search.count, 1);
    assert.equal(search.cityTween, null, 'composition filters the list without moving the camera');
    assert.equal(search.zoom, origin.zoom);
    assert.equal(search.flight?.toZoom, 4.2);
    await p.emulateMedia({ reducedMotion:'reduce' });
    await p.waitForFunction(() => document.documentElement.dataset.anims === 'off');
    const settled = await p.evaluate(() => {
      const { cityTween, zoom, selectedIdx, controlsEnabled, arrival, beaconIntro } = window.__ORBIT_TEST.snapshot();
      return { cityTween, zoom, selectedIdx, controlsEnabled, arrival, beaconIntro };
    });
    assert.deepEqual(settled, { cityTween:null, zoom:4.2, selectedIdx:search.flight.index,
      controlsEnabled:true, arrival:-1, beaconIntro:false }, 'reduced motion immediately settles the selected city');
    await p.close();
    console.log('✓ Continuous city camera retargeting, arrival, composed search and mid-flight reduced motion');
  }

  async function liveReadings() {
    const p = await open();
    await p.click('#entryFeatured');
    const probe = await p.evaluateHandle(() => {
      const readings = { weather:new Set(), rate:new Set() };
      const observer = new MutationObserver(() => {
        for (const [key, selector] of [['weather','#wBody .w-val'], ['rate','#rBody .r-val']]) {
          const el = document.querySelector(selector);
          if (el) readings[key].add(el.textContent);
        }
      });
      for (const id of ['wBody','rBody']) {
        observer.observe(document.getElementById(id), {childList:true, characterData:true, subtree:true});
      }
      return () => {
        observer.disconnect();
        return { weather:[...readings.weather], rate:[...readings.rate] };
      };
    });
    const [response] = await Promise.all([
      p.waitForResponse(res => new URL(res.url()).pathname === '/api/weather'),
      p.locator('#cityList .city-item').filter({hasText:'北京'}).first().click()
    ]);
    const data = await response.json();
    assert.equal(data.ok, true);
    await p.waitForSelector('#wBody .w-val', {state:'attached'});
    await p.waitForSelector('#rBody .r-val', {state:'attached'});
    const values = await probe.evaluate(finish => finish());
    await probe.dispose();
    assert.deepEqual(values, { weather:[data.temp.toFixed(1)], rate:['1.00'] },
      'the first published weather and currency values must already be accurate');
    await p.close();
    console.log('✓ Live values match the weather response and CNY from the first DOM update');
  }
  async function replayFeedback() {
    const p = await open({ light:'off' });
    await p.click('#entryReplay');
    await p.waitForFunction(() => document.getElementById('rpCurrent').dateTime);
    await p.waitForTimeout(400);
    const positions = page => page.evaluate(() => ['rpAB','rpNowTime','rpInsight','rpPin','rpSpeed'].map(id => {
      // Measure layout independently of the press and entrance transforms.
      const el = document.getElementById(id);
      return [id, el.offsetLeft, el.offsetTop, el.offsetWidth];
    }));
    const first = await positions(p);
    await p.click('#rpPin');
    assert.deepEqual(await positions(p), first, 'time, interpretation and transport should stay in place');
    assert.match(await p.textContent('#rpAB'), /^A (.+) → B \1$/);
    assert.ok(await p.getByRole('button', {name:'清除 A', exact:true}).isVisible());
    assert.match(await p.innerText('#rpValues'), /Δ/);
    const box = await p.locator('#rpNext').boundingBox();
    await p.mouse.move(box.x + box.width/2, box.y + box.height/2);
    await p.mouse.down();
    await p.waitForTimeout(120);
    const held = await p.locator('#rpNext').boundingBox();
    assert.ok(held.width < box.width && held.width >= .93 * box.width, 'subtle press without layout changes');
    await p.mouse.up();
    await p.waitForTimeout(350);
    assert.equal((await p.locator('#rpNext').boundingBox()).width, box.width);
    await p.keyboard.press('Control+Shift+a');
    await p.click('#rpPrev');
    assert.equal(await p.locator('.touch-glow').count(), 0);
    await p.close();
    const mobile = await open({}, { width:390, height:844, lang:'fr', touch:true });
    await mobile.tap('#entryReplay');
    await mobile.waitForFunction(() => document.getElementById('rpCurrent').dateTime);
    await mobile.waitForTimeout(400);
    const start = await positions(mobile);
    await mobile.tap('#rpPin');
    await mobile.waitForTimeout(360);
    assert.deepEqual(await positions(mobile), start, 'translated controls should not push the speed selector');
    const pin = await mobile.evaluate(() => {
      const style = getComputedStyle(document.getElementById('rpPin'));
      const marker = getComputedStyle(document.querySelector('#rpReference span'));
      const needle = getComputedStyle(document.querySelector('#rpNeedle'));
      return { fill:style.backgroundColor, label:style.color, above:Number(marker.zIndex) > Number(needle.zIndex) };
    });
    assert.ok(pin.above, 'the pin label stays above the time cursor at the same hour');
    assert.ok(pin.fill.startsWith('rgb(') && pin.fill !== pin.label, 'the selected pin keeps its solid fill on touch hover');
    await mobile.close();
    console.log('✓ Pin layout, transport press and release and replay keyboard shortcut');
  }

  async function replayCamera() {
    const p = await open();
    await p.click('#entryReplay');
    await p.waitForFunction(() => document.getElementById('rpCurrent').dateTime && !window.__ORBIT_TEST.snapshot().cityTween);
    const view = await p.evaluate(async () => {
      const snapshot = () => window.__ORBIT_TEST.snapshot();
      const start = snapshot();
      const toggle = document.getElementById('rpCenter');
      toggle.click();
      const initial = snapshot();
      const deadline = performance.now() + 350;
      while (window.__earthBoot.camera.zoom === start.zoom && performance.now() < deadline) {
        await new Promise(requestAnimationFrame);
      }
      const mid = snapshot();
      toggle.click();
      const reverse = snapshot();
      return { start:start.zoom, first:initial.zoom, target:initial.cityTween?.toZoom,
        mid:mid.zoom, reversed:reverse.zoom, end:reverse.cityTween?.toZoom };
    });
    assert.equal(view.first, view.start);
    assert.ok(view.target < view.mid && view.mid < view.start, 'overview zoom advances from its previous position');
    assert.equal(view.reversed, view.mid, 'a reversal must not jump');
    assert.equal(view.end, view.start);
    await p.emulateMedia({ reducedMotion:'reduce' });
    await p.waitForFunction(() => document.documentElement.dataset.anims === 'off');
    await p.click('#rpClose');
    const end = await p.evaluate(() => window.__ORBIT_TEST.snapshot());
    assert.ok(end.controlsEnabled && !end.cityTween && end.zoom === 1, 'closing replay restores the globe');
    await p.close();
    console.log('✓ Replay camera zoom, reversal, reduced motion and return to globe');
  }

  async function replayReturn() {
    const p = await open();
    await p.click('#entryReplay');
    await p.waitForFunction(() => document.getElementById('rpCurrent').dateTime && !window.__ORBIT_TEST.snapshot().cityTween);
    // Interrupt a recenter in the same task, before animation frames advance.
    const manual = await p.evaluate(() => {
      document.getElementById('rpCenter').click();
      const started = !!window.__ORBIT_TEST.snapshot().cityTween;
      document.querySelector('#stage > canvas').dispatchEvent(new WheelEvent('wheel', {
        clientX:250, clientY:220, deltaY:120, bubbles:true, cancelable:true
      }));
      const { replayManual, cityTween, controlsEnabled, zoom } = window.__ORBIT_TEST.snapshot();
      return { started, stopped:replayManual && !cityTween && controlsEnabled, zoom };
    });
    assert.ok(manual.started && manual.stopped, 'the first wheel event should take over the camera');
    await p.setViewportSize({ width:1240, height:780 });
    const resized = await p.evaluate(() => new Promise(resolve => requestAnimationFrame(() =>
      requestAnimationFrame(() => resolve(window.__ORBIT_TEST.snapshot().zoom)))));
    assert.equal(resized, manual.zoom, 'a resize must not re-center a manually controlled replay');
    const leave = await cameraAction(p, '#rpClose');
    assert.equal(leave.focus, 'entryReplay');
    assert.equal(leave.cityTween?.toZoom, 1);
    assert.equal(leave.kind, null);
    await p.waitForFunction(from => {
      const s = window.__ORBIT_TEST.snapshot();
      return s.cityTween && s.zoom > 1 && s.zoom < from;
    }, leave.before.zoom);
    await p.waitForFunction(() => {
      const s = window.__ORBIT_TEST.snapshot();
      return s.controlsEnabled && !s.cityTween && s.zoom === 1;
    });
    assert.equal(await p.evaluate(() => document.activeElement.id), 'entryReplay');
    assert.equal(await p.isVisible('#rpTimeline'), false);
    await p.close();
    console.log('✓ Closing replay restores focus immediately and glides back to the globe');
  }

  async function replayRestore() {
    const p = await open();
    await p.click('#entryReplay');
    await p.waitForFunction(() => document.getElementById('rpCurrent').dateTime);
    const pinFeedback = await p.evaluate(() => {
      document.getElementById('rpPin').click();
      return [...document.querySelectorAll('#rpPin,#rpAB,#rpReference,.rp-change')]
        .some(el => el.getAnimations({subtree:true}).some(a => !(a instanceof CSSTransition)));
    });
    assert.ok(pinFeedback, 'pinning a time should briefly emphasize the comparison');
    await p.click('#rpSources summary');
    await p.emulateMedia({ reducedMotion:'reduce' });
    await p.waitForFunction(() => document.documentElement.dataset.anims === 'off');
    const targets = '#rpTimeline,#rpPanel,#rpBody,#rpSources,#rpSources > :not(summary),#rpAB,#rpReference,#rpReference > *,.rp-change,.rp-trend';
    assert.equal(await p.locator(targets).evaluateAll(nodes => nodes.some(el => el.getAnimations().length)), false);
    await restoreWithoutReplay(p, targets);
    assert.equal(await p.getAttribute('#rpPin','aria-pressed'), 'true');
    assert.ok(await p.isVisible('#rpProvenance'));
    await p.close();
    console.log('✓ Motion restoration keeps the pin and open sources without replaying their entrances');
  }

  async function scrubMotion() {
    const p = await open();
    await p.click('#entryReplay');
    await p.waitForSelector('#rpNeedle > i', {state:'attached'});
    const slider = p.locator('#rpSlider');
    await slider.hover();
    const box = await slider.boundingBox();
    const y = box.y + box.height / 2;
    const probe = await p.evaluateHandle(() => {
      const groups = ['#rpLabels button > *', '#rpLegend > span', '#rpLegend b', '#rpNeedle > i'];
      const before = groups.map(css => [...document.querySelectorAll(css)]);
      const initial = document.getElementById('rpCurrent').dateTime;
      const cues = () => [...document.querySelectorAll('#rpLabels,#rpReadings,#rpCurrent,#rpLegend,#rpNeedle')]
        .flatMap(el => el.getAnimations({subtree:true})).filter(a => !(a instanceof CSSTransition));
      const existing = new Set(cues());
      let updates = 0, restarted = false;
      const monitor = new MutationObserver(() => {
        updates++;
        if (cues().some(a => !existing.has(a))) restarted = true;
      });
      monitor.observe(document.getElementById('rpCurrent'), {attributes:true, attributeFilter:['datetime']});
      return () => {
        monitor.disconnect();
        const changed = groups.filter((css,i) => {
          const now = document.querySelectorAll(css);
          return !now.length || now.length !== before[i].length || before[i].some((el,j) => now[j] !== el);
        });
        const texts = css => [...document.querySelectorAll(css)].map(el => el.textContent);
        return { changed, updates, restarted, moved:initial !== document.getElementById('rpCurrent').dateTime,
          values:texts('#rpValues strong'), legend:texts('#rpLegend b') };
      };
    });
    await p.mouse.move(box.x + 1, y);
    await p.mouse.down();
    await p.mouse.move(box.x + box.width - 1, y, {steps:24});
    await p.mouse.up();
    const result = await probe.evaluate(finish => finish());
    await probe.dispose();
    assert.ok(result.moved && result.updates > 1 && result.values.length > 0, 'scrub produced multiple time updates');
    assert.equal(result.restarted, false, 'continuous scrubbing should not trigger per-hour entry effects');
    assert.deepEqual(result.changed, [], 'scrubbing must reuse map readings, legend and plot markers');
    assert.deepEqual(result.legend, result.values, 'legend and readings stay in sync after dragging');
    assert.equal(await slider.evaluate(el => el.value === el.max), true);
    assert.equal(await p.locator('#rpSources').evaluate(el => el.open), false, 'drag should not activate a tap');
    await p.close();
    console.log('✓ Continuous motion-on drag reuses map, legend and needle nodes with up-to-date readings');
  }

  async function toastFeedback() {
    const p = await open();
    // Simulate a successful copy without changing the OS clipboard.
    await p.evaluate(() => { Object.defineProperty(navigator, 'clipboard', {value:{writeText:async () => {}}}); });
    await p.click('#entryReplay');
    await p.waitForFunction(() => document.getElementById('rpCurrent').dateTime);
    const dismiss = async () => {
      await p.click('#rpShare');
      await p.mouse.move(0, 0);
      return p.locator('#toasts .toast[role="status"] .toast-x').last().evaluate(button => {
        const toast = button.closest('.toast');
        const countdown = toast.querySelector('.toast-life').getAnimations()[0];
        button.focus({preventScroll:true});
        const paused = countdown?.playState;
        button.blur();
        const resumed = countdown?.playState;
        button.focus({preventScroll:true});
        button.click();
        return { paused, resumed, focus:document.activeElement.id, removed:!toast.isConnected,
          blocked:!toast.isConnected || toast.inert ||
          (button.disabled && getComputedStyle(toast).pointerEvents === 'none') };
      });
    };
    const toast = await dismiss();
    assert.equal(toast.paused, 'paused', 'keyboard focus pauses the countdown');
    assert.equal(toast.resumed, 'running', 'leaving the notification resumes the countdown');
    assert.equal(toast.focus, 'rpShare', 'a manual dismissal returns focus to the trigger');
    assert.ok(toast.blocked, 'a departing notification cannot accept a second action');
    await p.waitForSelector('#toasts .toast', {state:'detached'});
    await p.keyboard.press('Control+Shift+a');
    assert.equal(await p.getAttribute('html','data-anims'), 'off');
    assert.ok((await dismiss()).removed, 'an unanimated dismissal should immediately remove the notification');
    await p.close();
    console.log('✓ Dismissed notifications stop accepting input immediately, with and without motion');
  }

  async function archiveMotion() {
    const profiles = [{city:'tokyo', risk_level:'low', summary:'Tokyo test'}];
    const p = await open({ma_profiles:JSON.stringify(profiles)});
    await p.click('#maBtn');
    const chip = await p.waitForSelector('#maArchives .ma-arch[data-city="tokyo"]');
    await p.locator('#maChips .ma-chip').filter({ hasText:'北京' }).first().click();
    await p.waitForSelector('#maArchives .ma-arch[data-city="beijing"]', {timeout:30000});
    assert.ok(await chip.evaluate(node => node === document.querySelector('#maArchives .ma-arch[data-city="tokyo"]')),
      'archiving a city must retain the previous history button');
    await p.emulateMedia({reducedMotion:'reduce'});
    await p.waitForFunction(() => document.documentElement.dataset.anims === 'off');
    assert.equal(await p.locator('#maArchives').evaluate(bar => bar.getAnimations({subtree:true}).length), 0);
    await p.waitForSelector('#maArchives .ma-arch[aria-disabled="false"]');
    await chip.click();
    assert.match(await p.innerText('#maReport'), /Tokyo test/);
    await p.close();
    console.log('✓ Stable archive identity, interrupted reordering and selection of a previous report');
  }

  async function unifiedTransitions() {
    const p = await open();
    const tokens = await p.evaluate(() => {
      const s = getComputedStyle(document.documentElement);
      const ms = v => parseFloat(s.getPropertyValue(v)) * (s.getPropertyValue(v).trim().endsWith('ms') ? 1 : 1000);
      return { view: ms('--t-view'), fast: ms('--t-fast'), ease: s.getPropertyValue('--ease').trim(), exit: s.getPropertyValue('--ease-outgoing').trim() };
    });
    const norm = s => String(s || '').replace(/\s+/g, '').replace(/(^|[^\d.])0\./g, '$1.');
    const read = (css, opacityOnly = false) => `(() => {
      const el = document.querySelector(${JSON.stringify(css)});
      const a = el?.getAnimations().find(x => !(x instanceof CSSTransition) &&
        x.effect.getKeyframes().some(f => f.opacity != null || (!${opacityOnly} && f.translate != null)));
      return a ? { duration:a.effect.getComputedTiming().duration, easing:a.effect.getTiming().easing,
        frames:a.effect.getKeyframes(), closing:el.classList.contains('closing') } : null;
    })()`;
    // 页面栈前进/返回：进入 280ms(view)+ease，退出 180ms(fast)+exit
    const fwd = await p.evaluate(`(() => {
      document.getElementById('entryFeatured').click();
      return { enter:${read('#view-list')}, exit:${read('#view-home')} };
    })()`);
    assert.ok(fwd.enter && fwd.exit, 'view forward animates both directions');
    assert.equal(fwd.enter.duration, tokens.view, 'view enter uses --t-view');
    assert.equal(fwd.exit.duration, tokens.fast, 'view exit uses --t-fast');
    assert.equal(norm(fwd.enter.easing), norm(tokens.ease), 'view enter uses --ease');
    assert.equal(norm(fwd.exit.easing), norm(tokens.exit), 'view exit uses --ease-outgoing');
    assert.ok(String(fwd.enter.frames[0].translate).includes('16px'), 'view enter slides in from the travel axis');
    assert.ok(String(fwd.exit.frames.at(-1).translate).includes('-10px'), 'view exit slides back along the axis');
    const back = await p.evaluate(`(() => {
      document.getElementById('navBack').click();
      return { enter:${read('#view-home')}, exit:${read('#view-list')} };
    })()`);
    assert.ok(back.enter && back.exit, 'view back animates both directions');
    assert.equal(back.enter.duration, tokens.view);
    assert.equal(back.exit.duration, tokens.fast);
    assert.equal(norm(back.enter.easing), norm(tokens.ease));
    assert.equal(norm(back.exit.easing), norm(tokens.exit));
    await p.waitForFunction(() => !document.querySelector('.view').getAnimations().length);
    // 浮层开合：与页面共用同一档位
    const openLayer = await p.evaluate(`(() => {
      document.getElementById('btnSettings').click();
      return ${read('#settings')};
    })()`);
    assert.ok(openLayer, 'settings opening animates');
    assert.equal(openLayer.duration, tokens.view);
    assert.equal(norm(openLayer.easing), norm(tokens.ease));
    assert.ok(String(openLayer.frames[0].translate).includes('16px'));
    await p.waitForFunction(() => !document.getElementById('settings').getAnimations().length);
    const closeLayer = await p.evaluate(`(() => {
      document.getElementById('btnSettings').click();
      return ${read('#settings')};
    })()`);
    assert.ok(closeLayer && closeLayer.closing, 'settings closing animates and marks closing');
    assert.equal(closeLayer.duration, tokens.fast);
    assert.equal(norm(closeLayer.easing), norm(tokens.exit));
    await p.waitForFunction(() => document.getElementById('settings').hidden && !document.querySelector('.closing'));
    // 回放舞台开合：三层（面板 / 时间轴 / 地图叠层）同源 preset，退场保留 closing 直到动画结束
    const replayOpen = await p.evaluate(`new Promise(resolve => {
      const seen = {};
      const scan = () => {
        for (const id of ['rpPanel', 'rpTimeline', 'rpMap']) {
          const el = document.getElementById(id);
          const a = el?.getAnimations().find(x => !(x instanceof CSSTransition) &&
            x.effect.getKeyframes().some(f => f.opacity != null));
          if (a && !seen[id]) seen[id] = { duration:a.effect.getComputedTiming().duration,
            easing:a.effect.getTiming().easing, frames:a.effect.getKeyframes() };
        }
        if (Object.keys(seen).length === 3) resolve(seen);
        else requestAnimationFrame(scan);
      };
      document.getElementById('entryReplay').click();
      scan();
    })`);
    for (const [id, info] of Object.entries(replayOpen)) {
      assert.equal(info.duration, tokens.view, id + ' replay enter uses --t-view');
      assert.equal(norm(info.easing), norm(tokens.ease), id + ' replay enter uses --ease');
    }
    assert.ok(String(replayOpen.rpPanel.frames[0].translate).includes('12px'), 'replay panel slides in from the side');
    assert.equal(Number(replayOpen.rpMap.frames[0].opacity), 0, 'replay map overlay fades in');
    await p.waitForFunction(() => document.getElementById('rpCurrent').dateTime &&
      !document.getElementById('rpPanel').getAnimations().length && !document.getElementById('rpTimeline').getAnimations().length);
    const replayClose = await p.evaluate(`new Promise(resolve => {
      const seen = {};
      const scan = () => {
        for (const id of ['rpPanel', 'rpTimeline', 'rpMap']) {
          const el = document.getElementById(id);
          const a = el?.getAnimations().find(x => !(x instanceof CSSTransition) &&
            x.effect.getKeyframes().some(f => f.opacity != null));
          if (a && !seen[id]) seen[id] = { duration:a.effect.getComputedTiming().duration,
            easing:a.effect.getTiming().easing, closing:el.classList.contains('closing') };
        }
        if (Object.keys(seen).length === 3) resolve(seen);
        else requestAnimationFrame(scan);
      };
      document.getElementById('rpClose').click();
      scan();
    })`);
    for (const [id, info] of Object.entries(replayClose)) {
      assert.equal(info.duration, tokens.fast, id + ' replay exit uses --t-fast');
      assert.equal(norm(info.easing), norm(tokens.exit), id + ' replay exit uses --ease-outgoing');
      assert.equal(info.closing, true, id + ' stays marked closing during exit');
    }
    await p.waitForFunction(() => ['rpPanel', 'rpTimeline', 'rpMap']
      .every(id => document.getElementById(id).hidden && !document.getElementById(id).classList.contains('closing')));
    assert.equal(await p.locator('.closing').count(), 0, 'no closing residue after replay exit');
    // 四级区县下钻：对话框形变与页面进入同档
    await p.click('#entryChina');
    await p.waitForSelector('#chinaRegion');
    await p.selectOption('#chinaRegion', '82');
    await p.waitForFunction(() => !document.getElementById('districtView').hidden);
    await p.setViewportSize({ width:390, height:844 });
    await p.waitForSelector('#districtMax');
    const drill = await p.evaluate(`(() => {
      document.getElementById('districtMax').click();
      const d = document.getElementById('districtDialog');
      const a = d.getAnimations().find(x => !(x instanceof CSSTransition));
      return a ? { duration:a.effect.getComputedTiming().duration, easing:a.effect.getTiming().easing } : null;
    })()`);
    assert.ok(drill, 'district dialog animates when maximising');
    assert.equal(drill.duration, tokens.view, 'district drill uses --t-view');
    assert.equal(norm(drill.easing), norm(tokens.ease), 'district drill uses --ease');
    await p.keyboard.press('Escape');
    await p.waitForFunction(() => !document.getElementById('districtDialog').open);
    await p.close();
    console.log('✓ Unified transition preset: view, layer, replay stage and district drill share one duration/easing spec');
  }

  async function reportMotion() {
    const p = await open({}, {width:375, height:812, touch:true});
    await p.tap('#maBtn');
    await p.locator('#maChips .ma-chip').filter({ hasText:'北京' }).first().tap();
    await p.waitForSelector('#maReport [data-reveal]', {state:'attached', timeout:30000});
    await p.emulateMedia({ reducedMotion:'reduce' });
    await p.waitForFunction(() => document.documentElement.dataset.anims === 'off');
    assert.equal(await p.locator('#maReport [data-reveal],#maReport [data-aa]').count(), 0);
    assert.equal(await p.isVisible('#maBusy'), false);
    assert.ok(await p.locator('#maReport [data-layer="content"]:visible').count() > 0, 'report remains readable');
    await restoreWithoutReplay(p, '.ma-step .st-ico,.ma-badge[data-state="DONE"],#maReport [data-layer="content"]');
    await p.waitForTimeout(450);
    const h = await p.evaluate(() => {
      const panel = document.getElementById('maPanel');
      const open = panel.offsetHeight;
      document.getElementById('maClose').click();
      return [open, panel.offsetHeight];
    });
    assert.equal(h[1], h[0], 'the report must keep its height throughout its exit');
    await p.locator('#maPanel').waitFor({ state:'hidden', timeout:1000 });
    await p.close();
    console.log('✓ Reduced motion during report reveal and stable drawer exit');
  }
  return { glassLevels, materialPreferences, glassOff, touchLight, interruptMotion, compactPanels, districtMotion, reducedMotion,
    cityFeedback, cityCamera, viewHandoffs, orbitRoutes, liveReadings, unifiedTransitions, replayFeedback, replayCamera, replayReturn, replayRestore, scrubMotion, toastFeedback, archiveMotion, reportMotion };
}
