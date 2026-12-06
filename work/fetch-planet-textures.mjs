#!/usr/bin/env node
/* work/fetch-planet-textures.mjs —— 日地视角"写实贴图"素材落地脚本（Node 18+，零依赖）
 *
 * 将 Solar System Scope 的 2K 行星贴图（CC BY 4.0，官方注明基于 NASA 影像数据）落地 assets/planets/，
 * 逐文件 SHA-256 记录于 assets/planets/planet-textures-lock.json。
 *
 * 用法：
 *   node work/fetch-planet-textures.mjs            # 落地（已存在且校验通过的文件跳过；lock 缺失时先下载后建 lock）
 *   node work/fetch-planet-textures.mjs --check    # 零网络：按 lock 逐文件复核 SHA-256，任一漂移即非 0 退出
 *
 * 不放 vendor/：fetch-vendor --check 对 vendor/ 做全目录孤儿检测，未登记文件会判失败。
 * 冥王星该贴图包没有素材，页面两种模式均用风格贴图。
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, 'assets', 'planets');
const LOCK = path.join(DIR, 'planet-textures-lock.json');
const CHECK = process.argv.includes('--check');
const SOURCE = 'https://www.solarsystemscope.com/textures/download/';
const FILES = [
  '2k_mercury.jpg',
  '2k_venus_atmosphere.jpg',
  '2k_mars.jpg',
  '2k_jupiter.jpg',
  '2k_saturn.jpg',
  '2k_saturn_ring_alpha.png',
  '2k_uranus.jpg',
  '2k_neptune.jpg'
];
const TIMEOUT_MS = 60000;
const UA = 'earth-showroom-asset-fetch/1.0 (+local planet textures; CC BY 4.0)';

/* 图片魔数：防止把网关错误页 / 重定向页当成贴图保存 */
const sniff = (buf) => {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  return null;
};

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const rel = (name) => 'assets/planets/' + name;

async function download(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: { 'user-agent': UA, accept: 'image/*' }, signal: ctrl.signal, redirect: 'follow' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return Buffer.from(await res.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
}

if (CHECK) {
  if (!existsSync(LOCK)) {
    console.error('[fetch-planets] --check 失败：assets/planets/planet-textures-lock.json 不存在，先运行 node work/fetch-planet-textures.mjs 落地');
    process.exit(1);
  }
  let lock;
  try { lock = JSON.parse(readFileSync(LOCK, 'utf8')); } catch (err) {
    console.error('[fetch-planets] --check 失败：lock 文件不是合法 JSON（' + err.message + '）');
    process.exit(1);
  }
  let ok = 0;
  const bad = [];
  for (const [key, meta] of Object.entries(lock.entries || {})) {
    const abs = path.join(ROOT, key);
    if (!existsSync(abs)) { bad.push(key + '（缺失）'); continue; }
    const sum = sha256(abs);
    if (sum !== meta.sha256) { bad.push(key + '（校验不符）'); continue; }
    ok++;
  }
  /* 孤儿检测：目录内实有文件必须全部在基线内 */
  const orphans = readdirSync(DIR).filter((n) => n !== path.basename(LOCK) && !lock.entries[rel(n)]).map(rel);
  if (bad.length || orphans.length) {
    console.error(`[fetch-planets] --check 失败：${bad.length} 个文件缺失/漂移、${orphans.length} 个文件未登记基线（${ok} 个文件通过）`);
    for (const line of [...bad, ...orphans]) console.error('  ✗ ' + line);
    process.exit(1);
  }
  console.log(`[fetch-planets] --check 通过：${ok} 个文件 SHA-256 全部一致（基线 ${lock.generated_at}）`);
  process.exit(0);
}

mkdirSync(DIR, { recursive: true });
let lock = null;
if (existsSync(LOCK)) {
  try { lock = JSON.parse(readFileSync(LOCK, 'utf8')); } catch { lock = null; }
}
const entries = (lock && lock.entries) || {};
let fetched = 0, skipped = 0;
for (const name of FILES) {
  const abs = path.join(DIR, name);
  const key = rel(name);
  const url = SOURCE + name;
  if (!lock || !entries[key]) {
    process.stdout.write(`  ↓ ${name} … `);
    let buf;
    try { buf = await download(url); } catch (err) {
      console.error(`\n[fetch-planets] 下载失败：${url}（${err.name === 'AbortError' ? '超时 ' + TIMEOUT_MS + 'ms' : err.message}）`);
      process.exit(1);
    }
    const kind = sniff(buf);
    if (!kind) { console.error(`\n[fetch-planets] 内容不是图片（${buf.length} 字节），拒绝保存：${url}`); process.exit(1); }
    const tmp = abs + '.part';
    writeFileSync(tmp, buf);
    renameSync(tmp, abs);
    entries[key] = { sha256: createHash('sha256').update(buf).digest('hex'), bytes: buf.length, source: url };
    fetched++;
    console.log(`${(buf.length / 1024).toFixed(0)} KB ${kind}`);
  } else if (existsSync(abs) && sha256(abs) === entries[key].sha256) {
    skipped++;
  } else {
    /* 与基线不符：以 lock 为准重新下载 */
    process.stdout.write(`  ↻ ${name}（与基线不符，重下）… `);
    let buf;
    try { buf = await download(url); } catch (err) {
      console.error(`\n[fetch-planets] 下载失败：${url}（${err.message}）`);
      process.exit(1);
    }
    if (createHash('sha256').update(buf).digest('hex') !== entries[key].sha256) {
      console.error(`\n[fetch-planets] 重下后仍与基线不符：${url}（上游内容已变，需人工复核后更新 lock）`);
      process.exit(1);
    }
    const tmp = abs + '.part';
    writeFileSync(tmp, buf);
    renameSync(tmp, abs);
    fetched++;
    console.log(`${(buf.length / 1024).toFixed(0)} KB`);
  }
}
if (!lock) {
  lock = {
    version: 1,
    generated_at: new Date().toISOString(),
    note: '写实贴图供应链基线：任一文件 SHA-256 变化即视为漂移；改本文件必须同步核对来源 URL。',
    source: SOURCE,
    license: 'CC BY 4.0 (Solar System Scope; based on NASA elevation and imagery data)',
    entries
  };
}
writeFileSync(LOCK, JSON.stringify(lock, null, 2) + '\n');
const total = Object.values(entries).reduce((a, e) => a + e.bytes, 0);
console.log(`[fetch-planets] 完成：新下载 ${fetched} 个、跳过 ${skipped} 个；共 ${Object.keys(entries).length} 个文件 / ${(total / 1048576).toFixed(2)} MB；lock 已写入 assets/planets/planet-textures-lock.json`);
