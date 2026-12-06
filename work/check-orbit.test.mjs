/* 开发工具：日地视角纯逻辑单测（node:test，零依赖）。
   被测对象是 index.html 内 <script id="orbit-core"> 的真实源码——按 id 抽取后在 Node 直接执行
   （与 i18n.test.mjs 抽取 i18n-bootstrap 同一做法），不维护第二份实现。
   用法：npm run check:orbit   （exit 0 = 全部通过） */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { LANGUAGES, loadLocales } from './locales-core.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const source = html.match(/<script id="orbit-core">([\s\S]*?)<\/script>/)?.[1];
assert.ok(source, 'index.html 缺少 <script id="orbit-core"> 纯逻辑块');

/* 与主版本相同的配置：日地距离 1600、地球半径 5.5、视场角 35°、远裁剪面 30000 */
const CFG = { sunDist: 1600, earthR: 5.5, fovDeg: 35, camFar: 30000 };
vm.runInThisContext(source, { filename: 'orbit-core.js' });
const core = globalThis.__earthOrbitCore.create(CFG);

const DEG = Math.PI / 180;
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const finite3 = (v) => [v.x, v.y, v.z].every(Number.isFinite);
const dist = (s) => Math.hypot(s.pos.x - s.tgt.x, s.pos.y - s.tgt.y, s.pos.z - s.tgt.z);
const ANG_DIFF = (a, b) => { const d = Math.abs(((a - b) % 360 + 360) % 360); return Math.min(d, 360 - d); };

test('行星表：id 唯一、字段合法、日距递增，八大行星之外只有冥王星标记为矮行星', () => {
  const ids = core.SOLAR.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(core.SOLAR.filter((p) => !p.dwarf).length, 8);
  assert.deepEqual(core.SOLAR.filter((p) => p.dwarf).map((p) => p.id), ['pluto']);
  for (let i = 0; i < core.SOLAR.length; i++) {
    const p = core.SOLAR[i];
    for (const k of ['au', 'periodDays', 'rEarth', 'diameterKm']) assert.ok(Number.isFinite(p[k]) && p[k] > 0, `${p.id}.${k}`);
    assert.ok(Number.isFinite(p.lon0Deg), `${p.id}.lon0Deg`);
    assert.ok(['rocky', 'giant', 'ice', 'dwarf'].includes(p.type), `${p.id}.type`);
    if (i) assert.ok(p.au > core.SOLAR[i - 1].au, `${p.id} 日距应大于 ${core.SOLAR[i - 1].id}`);
  }
  assert.equal(core.byId('earth').au, 1);
  assert.equal(core.byId('nope'), null);
});

test('配置自检：非法 create() 入参抛 TypeError，不静默生成 NaN', () => {
  for (const bad of [null, { sunDist: 0 }, { earthR: -1 }, { fovDeg: NaN }, { camFar: Infinity }]) {
    if (bad === null) continue; // null → 全默认，合法
    assert.throws(() => globalThis.__earthOrbitCore.create(bad), TypeError, JSON.stringify(bad));
  }
  assert.equal(globalThis.__earthOrbitCore.create(null).orbitRadius(1), CFG.sunDist);
});

test('尺度：轨道半径随日距递增且不越远裁剪面，巨行星明显大于岩质行星', () => {
  const radii = core.SOLAR.map((p) => core.orbitRadius(p.au));
  for (let i = 1; i < radii.length; i++) assert.ok(radii[i] > radii[i - 1], `${core.SOLAR[i].id} 轨道应更远`);
  assert.ok(near(radii[2], CFG.sunDist), '地球轨道半径等于日地距离');
  assert.ok(near(radii[7], 5266, 2), `海王星轨道约 5266（实际 ${radii[7].toFixed(1)}）`);
  assert.ok(radii[radii.length - 1] < CFG.camFar / 4, '最外圈轨道远小于远裁剪面');
  const big = core.SOLAR.filter((p) => p.type === 'giant' || p.type === 'ice').map((p) => core.planetRadius(p.rEarth));
  const small = core.SOLAR.filter((p) => p.type === 'rocky').map((p) => core.planetRadius(p.rEarth));
  assert.ok(Math.min(...big) > 2 * Math.max(...small), '最小的巨行星半径超过最大岩质行星的 2 倍');
  assert.ok(near(core.planetRadius(1), CFG.earthR), '地球半径与主舞台一致');
  assert.ok(core.planetRadius(core.byId('jupiter').rEarth) > core.planetRadius(core.byId('saturn').rEarth));
});

test('公转：J2000 黄经等于平黄经，一个周期后回到原值，结果始终落在 [0, 360)', () => {
  for (const p of core.SOLAR) {
    assert.ok(near(core.lonDeg(p, 0), p.lon0Deg % 360, 1e-9), `${p.id} J2000`);
    assert.ok(near(ANG_DIFF(core.lonDeg(p, p.periodDays), p.lon0Deg), 0, 1e-6), `${p.id} 一个周期`);
    for (const d of [-1000, 0.5, 123.4, 9e5]) {
      const v = core.lonDeg(p, d);
      assert.ok(v >= 0 && v < 360, `${p.id} @${d} 天`);
    }
  }
  /* 外行星更慢：同一时段木星扫过的角度小于地球 */
  const swept = (id) => ANG_DIFF(core.lonDeg(core.byId(id), 10), core.lonDeg(core.byId(id), 0));
  assert.ok(swept('jupiter') < swept('earth'));
  /* 历元换算必须挂在 create() 的返回对象上：场景每帧经它取"当前模拟时刻"的日数 */
  assert.ok(near(core.daysSinceJ2000(Date.UTC(2000, 0, 1, 12)), 0, 1e-9), 'J2000.0 历元起算为 0 天');
  assert.ok(near(core.daysSinceJ2000(Date.UTC(2000, 0, 2, 12)), 1, 1e-9), '一天后为 1 天');
});

test('过渡时长：随距离单调递增并钳在 1.5–2.5 秒，非法输入兜底为最长时长', () => {
  assert.equal(core.transitionMs(600), 1500);
  assert.equal(core.transitionMs(20000), 2500);
  assert.equal(core.transitionMs(1), 1500);
  assert.equal(core.transitionMs(1e9), 2500);
  let prev = -1;
  for (let d = 600; d <= 20000; d += 137) {
    const v = core.transitionMs(d);
    assert.ok(v >= prev && v >= 1500 && v <= 2500, `dist=${d} → ${v}`);
    prev = v;
  }
  for (const bad of [NaN, Infinity, -Infinity, -1, 0, undefined, null, 'abc']) assert.equal(core.transitionMs(bad), 2500, `dist=${String(bad)}`);
});

test('缓动：端点与中点精确、单调递增、关于中心对称', () => {
  assert.equal(core.easeInOut(0), 0);
  assert.equal(core.easeInOut(1), 1);
  assert.equal(core.easeInOut(0.5), 0.5);
  assert.equal(core.easeInOut(-1), 0);
  assert.equal(core.easeInOut(2), 1);
  let prev = -1;
  for (let i = 0; i <= 100; i++) {
    const v = core.easeInOut(i / 100);
    assert.ok(v >= prev, `t=${i / 100}`);
    prev = v;
    assert.ok(near(core.easeInOut(1 - i / 100), 1 - v, 1e-12), `对称性 t=${i / 100}`);
  }
});

test('相机插值：端点精确回到起止状态，FOV 线性、距离按对数推进', () => {
  const from = { pos: { x: 0, y: 0, z: 22 }, tgt: { x: 0, y: 0, z: 0 }, fov: 35 };
  const to = { pos: { x: 3000, y: 8000, z: -13000 }, tgt: { x: 10, y: -20, z: 30 }, fov: 46 };
  for (const bias of [-1, 0, 1]) {
    const a = core.lerpShot(from, to, 0, bias);
    const b = core.lerpShot(from, to, 1, bias);
    for (const k of ['x', 'y', 'z']) {
      assert.ok(near(a.pos[k], from.pos[k], 1e-6) && near(a.tgt[k], from.tgt[k], 1e-6), `起点 pos.${k}`);
      assert.ok(near(b.pos[k], to.pos[k], 1e-6) && near(b.tgt[k], to.tgt[k], 1e-6), `终点 pos.${k}`);
    }
    assert.equal(a.fov, 35);
    assert.equal(b.fov, 46);
  }
  const d0 = dist(from), d1 = dist(to);
  for (const t of [0.1, 0.25, 0.5, 0.75, 0.9]) {
    const s = core.lerpShot(from, to, t, 0);
    const e = core.easeInOut(t);
    assert.ok(near(s.fov, 35 + 11 * e, 1e-9), `FOV t=${t}`);
    assert.ok(near(Math.log(dist(s) / d0) / Math.log(d1 / d0), e, 1e-9), `距离对数 t=${t}`);
  }
  /* 枢轴补间：相机位置全程不动，只有目标点与 FOV 变化 */
  const pivot = core.lerpShot(from, to, 0.5, 0, { pivot: true });
  for (const k of ['x', 'y', 'z']) assert.ok(near(pivot.pos[k], from.pos[k], 1e-9), `枢轴模式 pos.${k}`);
  assert.ok(near(pivot.tgt.x, 5, 1e-9) && near(pivot.tgt.y, -10, 1e-9) && near(pivot.tgt.z, 15, 1e-9), '枢轴模式目标点取中点');
});

test('相机插值：方向共线、反向、零距离等退化输入不产生 NaN，极向夹取生效', () => {
  const O = { x: 0, y: 0, z: 0 };
  const cases = [
    [{ pos: { x: 0, y: 0, z: 22 }, tgt: O, fov: 35 }, { pos: { x: 0, y: 0, z: 15500 }, tgt: O, fov: 46 }], /* 共线同向 */
    [{ pos: { x: 0, y: 0, z: 22 }, tgt: O, fov: 35 }, { pos: { x: 0, y: 0, z: -15500 }, tgt: O, fov: 46 }], /* 反向 */
    [{ pos: O, tgt: O, fov: 35 }, { pos: { x: 0, y: 3, z: 40 }, tgt: O, fov: 35 }], /* 起点零距离 */
    [{ pos: { x: 0, y: 0, z: 22 }, tgt: O, fov: 35 }, { pos: O, tgt: O, fov: 35 }], /* 终点零距离 */
  ];
  for (const [from, to] of cases) {
    for (const bias of [-1, 0, 1]) {
      for (let i = 0; i <= 20; i++) {
        const s = core.lerpShot(from, to, i / 20, bias);
        assert.ok(finite3(s.pos) && finite3(s.tgt) && Number.isFinite(s.fov), `bias=${bias} i=${i}`);
      }
    }
  }
  /* 从北极正上方出发：方向与世界 +Y 重合，夹取后仍有限且不越过极向夹角上限 */
  const s = core.lerpShot({ pos: { x: 0, y: 22, z: 0 }, tgt: O, fov: 35 }, { pos: { x: 0, y: 9000, z: -12000 }, tgt: O, fov: 46 }, 0, 0);
  assert.ok(finite3(s.pos));
  const d = dist(s);
  assert.ok(Math.abs((s.pos.y - s.tgt.y) / d) <= Math.cos(6 * DEG) + 1e-9, '方向不越过极向夹角上限');
});

test('全景取景：各宽高比下八大行星轨道完整入画，冥王星轨道不越界，全部落在远裁剪面内', () => {
  const base = core.panorama(16 / 9);
  assert.equal(base.fovDeg, 46);
  for (const aspect of [0.45, 0.5625, 0.75, 0.92, 1.1, 1.33, 1.78, 2.4, 3.5]) {
    const shot = core.panorama(aspect);
    const halfV = shot.fovDeg / 2 * DEG;
    const halfH = Math.atan(Math.tan(halfV) * aspect);
    const k = Math.min(halfV, halfH);
    for (const p of core.SOLAR) {
      const a = core.orbitRadius(p.au);
      /* 轨道环相对相机的最大角半径：按包围球保守估计 */
      const ang = Math.asin(Math.min(1, a / shot.dist));
      if (p.dwarf) assert.ok(ang <= k, `aspect=${aspect} ${p.id} 轨道越出视锥`);
      else assert.ok(ang <= k * 0.9, `aspect=${aspect} ${p.id} 八大行星轨道应留出边距`);
      assert.ok(shot.dist + a < CFG.camFar, `aspect=${aspect} ${p.id} 轨道远端越过远裁剪面`);
      assert.ok(shot.max + a < CFG.camFar, `aspect=${aspect} ${p.id} 拉到最远时轨道远端越过远裁剪面`);
    }
    assert.ok(shot.min < shot.dist && shot.dist <= shot.max, '默认距离落在缩放范围内');
    assert.ok(shot.min > 141, '最近缩放不进入太阳日面');
    assert.ok(shot.fovDeg >= 46 - 1e-9 && shot.fovDeg <= 62 + 1e-9, `FOV ${shot.fovDeg}`);
  }
  assert.deepEqual(core.panorama(NaN), base);
  assert.deepEqual(core.panorama(0), base);
  assert.deepEqual(core.panorama(-3), base);
});

test('行星特写：行星约占画面高度一半，缩放范围不进入球体且默认距离在范围内', () => {
  for (const p of core.SOLAR) {
    const v = core.planetView(p);
    const r = core.planetRadius(p.rEarth);
    const fill = (2 * Math.atan(r / v.dist)) / (v.fovDeg * DEG);
    assert.ok(fill >= 0.4 && fill <= 0.6, `${p.id} 占画面 ${fill.toFixed(2)}`);
    assert.ok(v.min >= r * 2 && v.min < v.dist && v.dist < v.max, `${p.id} 缩放范围`);
    assert.equal(v.fovDeg, CFG.fovDeg);
  }
});

test('标签缩放与极向夹取：结果有界、单调，方向保持单位长度', () => {
  assert.equal(core.labelScale(0), 0.85);
  assert.equal(core.labelScale(NaN), 0.85);
  assert.equal(core.labelScale(-4), 0.85);
  assert.equal(core.labelScale(1e6), 1.25);
  let prev = -1;
  for (const px of [1, 3, 6, 12, 24, 48, 96, 200]) {
    const s = core.labelScale(px);
    assert.ok(s >= prev && s >= 0.85 && s <= 1.25, `px=${px} → ${s}`);
    prev = s;
  }
  const d = core.clampPolar({ x: 0, y: 1, z: 0 });
  assert.ok(near(Math.hypot(d.x, d.y, d.z), 1, 1e-12), '夹取后仍是单位向量');
  assert.ok(Math.abs(d.y) <= Math.cos(6 * DEG) + 1e-12, '不越过极向夹角上限');
  const calm = { x: 0.3, y: -0.2, z: Math.sqrt(0.87) };
  assert.deepEqual(core.clampPolar({ ...calm }), calm, '常规方向原样返回');
});

test('日地视角挂点：静态行星标签、HUD 开关、信息卡片与设置开关齐全', () => {
  for (const p of core.SOLAR) {
    const id = 'ol' + p.id[0].toUpperCase() + p.id.slice(1);
    const re = new RegExp(`<button id="${id}" class="ol ol-planet"[^>]*data-planet="${p.id}"[^>]*data-i18n="orbit\\.${p.id}"`);
    /* 用 test() 而非 assert.match：失败时不把整份 HTML 打进断言信息 */
    assert.ok(re.test(html), `缺少行星标签按钮 ${p.id}`);
  }
  for (const id of ['btnDwarf', 'planetCard', 'pcName', 'pcClose', 'pcPanorama', 'tglPtex']) assert.ok(html.includes(`id="${id}"`), `缺少 #${id}`);
});

test('六语资源：日地视角新增文案键在全部语言中存在', () => {
  const resources = loadLocales(ROOT);
  const keys = [
    ...['mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto'].map((id) => `orbit.${id}`),
    'orbit.type.rocky', 'orbit.type.giant', 'orbit.type.ice',
    'orbit.card.type', 'orbit.card.distance', 'orbit.card.period', 'orbit.card.diameter', 'orbit.card.note',
    'orbit.card.close', 'orbit.card.panorama', 'orbit.unit.days', 'orbit.unit.years',
    'orbit.dwarf', 'orbit.credit.tex',
    'orbit.dwarfOn', 'orbit.dwarfOff', 'orbit.planetSelected', 'orbit.planetCleared', 'orbit.panoramaAria',
    'settings.ptex', 'settings.ptexDescription', 'settings.ptexOn', 'settings.ptexOff', 'orbit.ptexLoad',
    'errors.planetTexFailed', 'errors.planetTexUnavailable', 'errors.orbitBuildFailed'
  ];
  for (const lang of LANGUAGES) for (const k of keys) assert.ok(resources[lang][k], `${lang}:${k}`);
});
