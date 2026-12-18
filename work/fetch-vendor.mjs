#!/usr/bin/env node
/* work/fetch-vendor.mjs —— 第三方依赖本地化落地脚本（Node 18+，零依赖）
 *
 * 将渲染层全部第三方库以锁定版本落地 vendor/，逐文件 SHA-256 记录于 vendor/vendor-lock.json，
 * 并生成人类可读的 vendor/VENDORS.md（版本/来源/许可/校验值）。
 *
 * 用法：
 *   node work/fetch-vendor.mjs           # 落地（已存在且校验通过的文件跳过；lock 缺失时先下载后建 lock）
 *   node work/fetch-vendor.mjs --check   # 零网络：按 lock 逐文件复核 SHA-256，任一漂移即非 0 退出
 *   node work/fetch-vendor.mjs --force   # 忽略现状整包重下（清空 vendor/ 后重建）
 *   node work/fetch-vendor.mjs --report-outdated  # 只读：查 registry 的 latest 版本与许可，出「版本差报告」
 *
 * 下载源：jsdelivr（既有单文件）+ npm registry（Cesium/i18next tarball；Cesium 另有 npmmirror 兜底镜像）。
 * cdnjs 不用于落地（分发源只认 jsdelivr/npm registry；cdnjs 仅作为页面端次要镜像之一）。
 * i18next 仅从官方 npm registry 下载，并校验锁定的 registry SRI 与 tarball SHA-256。
 * lock 一经提交即为供应链基线：改 lock 必须同步 review 来源 URL 与版本号。
 */

import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, cpSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { readFile, writeFile, mkdir, readdir, rename, rm } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VENDOR = path.join(ROOT, 'vendor');
const LOCK = path.join(VENDOR, 'vendor-lock.json');
const VENDORS_MD = path.join(VENDOR, 'VENDORS.md');

const FORCE = process.argv.includes('--force');
const CHECK = process.argv.includes('--check');
const REPORT_OUTDATED = process.argv.includes('--report-outdated');

/* 未知参数直接拒绝：静默忽略 --forse 之类的笔误会让"以为升级了"变成事故 */
const KNOWN_FLAGS = new Set(['--force', '--check', '--report-outdated']);
const unknownFlags = process.argv.slice(2).filter((a) => a.startsWith('--') && !KNOWN_FLAGS.has(a));
if (unknownFlags.length) {
  console.error(`[fetch-vendor] 未知参数：${unknownFlags.join(' ')}
用法：node work/fetch-vendor.mjs [--check | --force | --report-outdated]`);
  process.exit(2);
}

/* ── 锁定版本清单（与 index.html importmap/CFG 引用一一对应）────────────── */
const LIBRARIES = [
  {
    id: 'three', version: '0.185.0', license: 'MIT',
    base: 'vendor/three/0.185.0',
    origin: 'https://cdn.jsdelivr.net/npm/three@0.185.0/',
    files: [
      { rel: 'LICENSE', url: 'https://unpkg.com/three@0.185.0/LICENSE' },
      { rel: 'build/three.webgpu.js', deep: true },
      { rel: 'build/three.module.js', deep: true },
      { rel: 'examples/jsm/controls/OrbitControls.js', deep: true },
    ],
  },
  {
    id: 'cesium', version: '1.124.0', license: 'Apache-2.0',
    base: 'vendor/cesium/1.124.0',
    origin: 'https://registry.npmjs.org/cesium/-/cesium-1.124.0.tgz',
    tarball: {
      urls: [
        'https://registry.npmjs.org/cesium/-/cesium-1.124.0.tgz',
        'https://registry.npmmirror.com/cesium/-/cesium-1.124.0.tgz',
      ],
      subDir: 'package/Build/Cesium',   // tarball 内需解出的目录
      dest: 'Build/Cesium',             // vendor/cesium/1.124.0/ 下落地位置
    },
  },
  {
    id: 'satellite.js', version: '6.0.2', license: 'MIT',
    base: 'vendor/satellite.js/6.0.2',
    origin: 'https://cdn.jsdelivr.net/npm/satellite.js@6.0.2/',
    files: [{ rel: 'dist/satellite.min.js' }],
  },
  {
    id: 'pbf', version: '3.3.0', license: 'MIT',
    base: 'vendor/pbf/3.3.0',
    origin: 'https://cdn.jsdelivr.net/npm/pbf@3.3.0/',
    files: [{ rel: 'dist/pbf.min.js' }],
  },
  {
    id: 'i18next', version: '27.2.7', license: 'MIT',
    base: 'vendor/i18next/27.2.7',
    origin: 'https://registry.npmjs.org/i18next/-/i18next-27.2.7.tgz',
    runtimeDependencies: '无',
    tarball: {
      urls: ['https://registry.npmjs.org/i18next/-/i18next-27.2.7.tgz'],
      // npm registry 的 dist.integrity（SRI）；与下载字节逐次核对。
      integrity: 'sha512-q3XlM8YSo6Nmomd+MQ4JPGJGvhgHwfCRXNeFrM8l0F4TuIuoJBqhCxQrdGDHNMjObRuw5O0ReuU968ZeMVlfnw==',
      minBytes: 1, // 小 tarball，不套用 Cesium 的 1MB 下限。
      marker: 'i18next.min.js',
      extract: [
        { from: 'package/dist/umd/i18next.min.js', to: 'i18next.min.js' },
        { from: 'package/LICENSE', to: 'LICENSE' },
      ],
    },
  },
  {
    /* 板块内容切换动画（MA 报告区）：零依赖 ESM 单文件，仅取 index.min.js + LICENSE */
    id: 'auto-animate', version: '0.10.2', license: 'MIT',
    base: 'vendor/auto-animate/0.10.2',
    origin: 'https://registry.npmjs.org/@formkit/auto-animate/-/auto-animate-0.10.2.tgz',
    runtimeDependencies: '无',
    tarball: {
      urls: ['https://registry.npmjs.org/@formkit/auto-animate/-/auto-animate-0.10.2.tgz'],
      integrity: 'sha512-t2Z3y8b/zB3wPWwgpc6JDVm4q0ezb5vfe2mqfUrQJ7XziZY8iYuhocQ7eJdTzowRePihrNbZ/DNJoFa6Yi5blg==',
      minBytes: 1000,
      marker: 'index.min.js',
      extract: [
        { from: 'package/index.min.js', to: 'index.min.js' },
        { from: 'package/LICENSE', to: 'LICENSE' },
      ],
    },
  },
  {
    id: 'uplot', version: '1.6.32', license: 'MIT',
    base: 'vendor/uplot/1.6.32',
    origin: 'https://registry.npmjs.org/uplot/-/uplot-1.6.32.tgz',
    runtimeDependencies: '无',
    tarball: {
      urls: ['https://registry.npmjs.org/uplot/-/uplot-1.6.32.tgz'],
      integrity: 'sha512-KIMVnG68zvu5XXUbC4LQEPnhwOxBuLyW1AHtpm6IKTXImkbLgkMy+jabjLgSLMasNuGGzQm/ep3tOkyTxpiQIw==',
      minBytes: 1000, marker: 'uPlot.iife.min.js',
      extract: [
        { from: 'package/dist/uPlot.iife.min.js', to: 'uPlot.iife.min.js' },
        { from: 'package/dist/uPlot.min.css', to: 'uPlot.min.css' },
        { from: 'package/LICENSE', to: 'LICENSE' },
      ],
    },
  },
];

/* ── 工具 ──────────────────────────────────────────────────────────────── */
const sha256 = (p) => new Promise((resolve, reject) => {
  const h = createHash('sha256');
  createReadStream(p).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* 下载文件并落盘（多源回退 × 2 次重试） */
async function fetchFile(urls, dest, minBytes = 1) {
  let lastErr = null;
  for (const url of urls) {
    for (let i = 0; i < 2; i++) {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(300000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length < minBytes) throw new Error(`响应过小（${buf.length} bytes）`);
        await mkdir(path.dirname(dest), { recursive: true });
        await writeFile(dest, buf);
        return buf;
      } catch (err) { lastErr = err; await sleep(800); }
    }
  }
  throw new Error(`下载失败 ${urls[0]}：${lastErr && lastErr.message}`);
}

/* 流式下载大文件（Cesium tarball 约 60MB；小 tarball 由调用方给 minBytes） */
async function downloadTarball(urls, dest, minBytes = 1024 * 1024) {
  let lastErr = null;
  for (const url of urls) {
    for (let i = 0; i < 2; i++) {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(300000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        await pipeline(Readable.fromWeb(res.body), createWriteStream(dest));
        const size = statSync(dest).size;
        if (size < minBytes) throw new Error(`tarball 过小（${size} bytes，下限 ${minBytes}）`);
        return size;
      } catch (err) { lastErr = err; await sleep(1000); }
    }
  }
  throw new Error(`tarball 下载失败：${lastErr && lastErr.message}`);
}

/* 校验 npm dist.integrity 的 SRI 摘要（sha-256/384/512 + base64） */
function verifyIntegrity(buf, integrity) {
  const m = /^sha(256|384|512)-([A-Za-z0-9+/]+={0,2})$/.exec(integrity || '');
  if (!m) throw new Error(`无效的 registry integrity：${integrity || '(缺失)'}`);
  const actual = createHash(`sha${m[1]}`).update(buf).digest('base64');
  if (actual !== m[2]) throw new Error(`registry integrity 校验不符（期望 ${integrity}，实际 sha${m[1]}-${actual}）`);
}

/* 零网络核对 tarball 包基线仍与脚本内固定的版本/来源/SRI 一致 */
function tarballBaselineMatches(lib, meta) {
  const tarball = lib.tarball;
  if (!tarball || !tarball.integrity) return true; // Cesium 沿用既有文件级基线，不新增下载约束。
  return Boolean(meta
    && meta.version === lib.version
    && meta.license === lib.license
    && meta.url === tarball.urls[0]
    && meta.integrity === tarball.integrity
    && /^[0-9a-f]{64}$/.test(meta.sha256 || '')
    && Number.isInteger(meta.bytes)
    && meta.bytes >= tarball.minBytes);
}

/* 解析 ESM 文件内的相对 import，返回相对目标列表（自动发现 three.core.js 等） */
function relativeImports(src) {
  const out = [];
  const re = /(?:from|import)\s*['"](\.[^'"]+)['"]/g;
  let m;
  while ((m = re.exec(src))) out.push(m[1]);
  return out;
}

/* ── 版本差报告（只读）────────────────────────────────────────────────────
   把「改脚本 + 重生成 386 文件基线」的人肉升级，变成先看报告的常规动作。
   硬约束：不下载、不改写 vendor/、不改写 vendor-lock.json、不改写 VENDORS.md。 */

/* id 与 npm 包名不一致的唯一一个（scoped 包），其余 id 即包名 */
const NPM_NAME = { 'auto-animate': '@formkit/auto-animate' };

function semverCore(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(version || ''));
  return m ? { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) } : null;
}

/* 落后多少：同 major 内按 minor / patch 计，跨 major 不下结论（升级风险需人工评估） */
function gapLabel(locked, latest) {
  const a = semverCore(locked), b = semverCore(latest);
  if (!a || !b) return '版本号无法解析';
  if (a.major !== b.major) return `跨 major（${a.major}→${b.major}）`;
  if (b.minor !== a.minor) return `${b.minor - a.minor} 个 minor`;
  if (b.patch !== a.patch) return `${b.patch - a.patch} 个 patch`;
  return '已是最新';
}

async function fetchLatestMeta(npmName) {
  const res = await fetch(`https://registry.npmjs.org/${npmName.replace('/', '%2F')}/latest`, {
    signal: AbortSignal.timeout(15000),
    headers: { 'User-Agent': 'earth-exhibit-vendor-report/1.0' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (!data || typeof data.version !== 'string') throw new Error('registry 响应缺少 version 字段');
  const license = typeof data.license === 'string' ? data.license
    : (data.license && typeof data.license.type === 'string' ? data.license.type : '');
  return { version: data.version, license };
}

async function reportOutdated() {
  if (!Array.isArray(LIBRARIES) || !LIBRARIES.length) throw new Error('LIBS 常量缺失或为空，无法生成版本差报告');
  const rows = [];
  let failed = 0, licenseChanged = 0;

  for (const lib of LIBRARIES) {
    const npmName = NPM_NAME[lib.id] || lib.id;
    let latest = null;
    try {
      latest = await fetchLatestMeta(npmName);
    } catch (err) {
      failed++;
      rows.push({ pkg: npmName, locked: lib.version, latest: 'n/a', gap: 'n/a', license: lib.license, state: '网络不可达：' + (err && err.message ? err.message : String(err)) });
      continue;
    }
    const gap = gapLabel(lib.version, latest.version);
    const changed = Boolean(latest.license) && latest.license !== lib.license;
    if (changed) licenseChanged++;
    rows.push({
      pkg: npmName,
      locked: lib.version,
      latest: latest.version,
      gap,
      license: changed ? `${lib.license} → ${latest.license}` : lib.license,
      state: gap === '已是最新' ? '最新' : (gap.startsWith('跨 major') || gap.startsWith('版本号') ? '需人工评估' : '落后'),
    });
  }

  console.log('[fetch-vendor] 版本差报告（只读；不下载、不改写 vendor/、vendor-lock.json、VENDORS.md）');
  console.log('| 包 | 锁定版本 | latest | 落后 | 许可 | 状态 |');
  console.log('|---|---|---|---|---|---|');
  for (const r of rows) console.log(`| ${r.pkg} | ${r.locked} | ${r.latest} | ${r.gap} | ${r.license} | ${r.state} |`);

  if (licenseChanged) {
    console.error(`[fetch-vendor] 有 ${licenseChanged} 个库的上游许可与锁定值不一致，须人工复核后再升级。`);
    process.exitCode = 1;
  }
  if (failed) {
    console.error(`[fetch-vendor] 有 ${failed} 个库查询失败（网络不可达/响应异常），报告不完整，不作为通过。`);
    process.exitCode = 1;
  }
  if (!process.exitCode) console.log('[fetch-vendor] 报告完成：许可无变化，锁定值与上游 latest 均已取到。');
}

/* ── 主流程 ────────────────────────────────────────────────────────────── */
async function main() {
  if (REPORT_OUTDATED) { await reportOutdated(); return; }
  if (!existsSync(VENDOR)) mkdirSync(VENDOR, { recursive: true });

  let lock = null;
  if (!FORCE && existsSync(LOCK)) {
    try { lock = JSON.parse(await readFile(LOCK, 'utf8')); } catch { lock = null; }
  }

  /* --check：零网络，按 lock 逐文件复核 */
  if (CHECK) {
    if (!lock) { console.error('[fetch-vendor] --check 失败：vendor/vendor-lock.json 不存在，先运行 node work/fetch-vendor.mjs 落地'); process.exit(1); }
    let bad = 0, ok = 0;
    for (const [rel, meta] of Object.entries(lock.entries)) {
      const abs = path.join(ROOT, rel);
      if (!existsSync(abs)) { console.error(`  ✗ 缺失 ${rel}`); bad++; continue; }
      const sum = await sha256(abs);
      if (sum !== meta.sha256) { console.error(`  ✗ 校验不符 ${rel}（期望 ${meta.sha256.slice(0, 12)}…，实际 ${sum.slice(0, 12)}…）`); bad++; }
      else ok++;
    }
    /* 包级基线：锁定 registry integrity 的包还须核对版本/来源/SRI/tarball SHA-256 元数据。 */
    for (const lib of LIBRARIES) {
      if (!lib.tarball || !lib.tarball.integrity) continue;
      const key = `${lib.id}@${lib.version}`;
      if (!tarballBaselineMatches(lib, lock.tarballs && lock.tarballs[key])) {
        console.error(`  ✗ tarball 包基线不符 ${key}（版本/来源/integrity/SHA-256 必须与脚本锁定值一致）`);
        bad++;
      }
    }
    /* 孤儿检测：vendor/ 磁盘实有文件必须全部在基线内——单向遍历 lock 会让漏登记的文件永不被复核 */
    const orphans = [];
    const walkOrphans = async (dir) => {
      for (const e of await readdir(dir, { withFileTypes: true })) {
        const abs = path.join(dir, e.name);
        if (e.isDirectory()) { await walkOrphans(abs); continue; }
        if (abs === LOCK || abs === VENDORS_MD) continue;
        const rel = path.relative(ROOT, abs).split(path.sep).join('/');
        if (!lock.entries[rel]) orphans.push(rel);
      }
    };
    await walkOrphans(VENDOR);
    for (const rel of orphans) console.error(`  ✗ 未登记基线 ${rel}`);
    if (bad || orphans.length) { console.error(`[fetch-vendor] --check 失败：${bad} 个文件或包基线缺失/漂移、${orphans.length} 个文件未登记基线（${ok} 个文件通过）`); process.exit(1); }
    if (!existsSync(VENDORS_MD)) { console.error('[fetch-vendor] --check 失败：vendor/VENDORS.md 不存在'); process.exit(1); }
    console.log(`[fetch-vendor] --check 通过：${ok} 个文件 SHA-256 全部一致（基线 ${lock.generated_at}）`);
    return;
  }

  if (FORCE && existsSync(VENDOR)) {
    console.log('[fetch-vendor] --force：清空 vendor/ 重建');
    await rm(VENDOR, { recursive: true, force: true });
    mkdirSync(VENDOR, { recursive: true });
    lock = null;
  }

  const entries = (lock && lock.entries) || {};
  const tarballEntries = { ...((lock && lock.tarballs) || {}) };
  const newEntries = {};
  let downloaded = 0, reused = 0;

  const verifyOrKeep = async (rel, abs, fallbackSource) => {
    if (!existsSync(abs)) return false;
    const lockMeta = entries[rel];
    if (lockMeta) {
      const sum = await sha256(abs);
      if (sum === lockMeta.sha256) { newEntries[rel] = lockMeta; reused++; return true; }
      console.log(`  ↻ 校验不符，重新下载 ${rel}`);
      return false;
    }
    // 无 lock（首次落地）：保留现有文件并计入基线
    const sum = await sha256(abs);
    newEntries[rel] = { sha256: sum, bytes: statSync(abs).size, source: fallbackSource || 'existing' };
    reused++;
    return true;
  };

  for (const lib of LIBRARIES) {
    console.log(`\n◆ ${lib.id}@${lib.version}（${lib.license}）`);
    const libDir = path.join(ROOT, lib.base);

    if (lib.tarball) {
      const tarball = lib.tarball;
      const tarballKey = `${lib.id}@${lib.version}`;
      const oldTarball = tarballEntries[tarballKey];

      /* 单文件提取模式（i18next）：复用前逐一核对 marker 与全部目标文件，不能套用 Cesium marker。 */
      if (tarball.extract) {
        const targets = tarball.extract.map((f) => ({ ...f, rel: `${lib.base}/${f.to}`, abs: path.join(libDir, ...f.to.split('/')) }));
        const marker = path.join(libDir, tarball.marker);
        let reusable = tarballBaselineMatches(lib, oldTarball) && existsSync(marker) && targets.every((f) => existsSync(f.abs));
        if (reusable) {
          for (const f of targets) {
            if (entries[f.rel] && await sha256(f.abs) !== entries[f.rel].sha256) { reusable = false; break; }
          }
        }
        if (reusable) {
          for (const f of targets) await verifyOrKeep(f.rel, f.abs, tarball.urls[0]);
          console.log(`  ✓ 已存在且校验一致，复用（${targets.length} 个文件）`);
          continue;
        }
        if (existsSync(marker)) console.log('  ↻ 单文件提取不完整或校验不符，重新下载 tarball');
      } else {
        /* 目录提取模式（Cesium）：保留既有整目录复用行为。 */
        const destDir = path.join(libDir, ...tarball.dest.split('/'));
        const marker = path.join(destDir, tarball.marker || 'Cesium.js');
        const relPrefix = `${lib.base}/${tarball.dest}`;
        if (existsSync(marker) && await verifyOrKeep(`${relPrefix}/${tarball.marker || 'Cesium.js'}`, marker, tarball.urls[0])) {
          await collectDir(relPrefix, destDir, newEntries, entries, tarball.urls[0]);
          console.log(`  ✓ 已存在且校验一致，复用（${Object.keys(newEntries).filter((k) => k.startsWith(relPrefix)).length} 个文件）`);
          continue;
        }
      }

      console.log(`  下载 ${lib.id} tarball${tarball.extract ? '' : '（约 60MB）'}…`);
      const tgz = path.join(tmpdir(), `${lib.id}-${lib.version}.tgz`);
      const size = await downloadTarball(tarball.urls, tgz, tarball.minBytes);
      const tgzBuf = await readFile(tgz);
      if (tarball.integrity) verifyIntegrity(tgzBuf, tarball.integrity);
      const tgzSum = createHash('sha256').update(tgzBuf).digest('hex');
      if (oldTarball && oldTarball.sha256 && oldTarball.sha256 !== tgzSum) {
        throw new Error(`tarball SHA-256 与既有基线不符（期望 ${oldTarball.sha256}，实际 ${tgzSum}）`);
      }
      console.log(`  tarball ${(size / 1048576).toFixed(2)} MB · sha256 = ${tgzSum}`);
      // 在临时目录内用相对路径解包：GNU tar 会把含盘符的绝对路径（C:\…）当作远程主机名
      const tmpName = `${lib.id.replace(/[^A-Za-z0-9.-]/g, '_')}-extract-${Date.now()}`;
      mkdirSync(path.join(tmpdir(), tmpName), { recursive: true });
      const extractPaths = tarball.extract ? tarball.extract.map((f) => f.from) : [tarball.subDir];
      const r = spawnSync('tar', ['-xzf', path.basename(tgz), '-C', tmpName, ...extractPaths], { cwd: tmpdir(), stdio: 'pipe' });
      if (r.status !== 0) throw new Error(`tar 解包失败：${(r.stderr || '').toString().slice(0, 300)}`);
      const tmp = path.join(tmpdir(), tmpName);

      if (tarball.extract) {
        for (const f of tarball.extract) {
          const src = path.join(tmp, ...f.from.split('/'));
          if (!existsSync(src) || !statSync(src).isFile()) throw new Error(`解包后未找到 ${f.from}`);
          const dest = path.join(libDir, ...f.to.split('/'));
          await mkdir(path.dirname(dest), { recursive: true });
          cpSync(src, dest, { force: true });
          const rel = `${lib.base}/${f.to}`;
          const sum = await sha256(dest);
          const old = entries[rel];
          newEntries[rel] = (old && old.sha256 === sum) ? old : { sha256: sum, bytes: statSync(dest).size, source: tarball.urls[0] };
          downloaded++;
          console.log(`  ✓ ${rel}（单文件提取）`);
        }
      } else {
        const destDir = path.join(libDir, ...tarball.dest.split('/'));
        const relPrefix = `${lib.base}/${tarball.dest}`;
        const srcDir = path.join(tmp, ...tarball.subDir.split('/'));
        if (!existsSync(path.join(srcDir, tarball.marker || 'Cesium.js'))) throw new Error(`解包后未找到 ${tarball.subDir}/${tarball.marker || 'Cesium.js'}`);
        await rm(destDir, { recursive: true, force: true });
        // 临时目录（系统盘）与仓库可能跨盘，rename 会 EXDEV，用递归复制
        cpSync(srcDir, destDir, { recursive: true });
        await collectDir(relPrefix, destDir, newEntries, entries, tarball.urls[0]);
        const n = Object.keys(newEntries).filter((k) => k.startsWith(relPrefix)).length;
        downloaded += n;
        console.log(`  解包落地 ${relPrefix}（${n} 个文件）`);
      }

      tarballEntries[tarballKey] = {
        version: lib.version,
        license: lib.license,
        url: tarball.urls[0],
        integrity: tarball.integrity || null,
        sha256: tgzSum,
        bytes: size,
      };
      await rm(tmp, { recursive: true, force: true });
      await rm(tgz, { force: true });
      continue;
    }

    for (const f of lib.files) {
      const abs = path.join(libDir, ...f.rel.split('/'));
      const rel = `${lib.base}/${f.rel}`;
      const url = f.url || `${lib.origin}${f.rel}`;
      /* 复用命中时不得跳过下方 deep 块：newEntries 每轮从空重建，一旦 continue，
       * 该文件递归发现的相对依赖（如 three.core.js）就整条掉出基线，且 --check 只遍历 lock 而永不复核它。 */
      let buf = null;
      if (await verifyOrKeep(rel, abs, url)) {
        console.log(`  ✓ 已存在且校验一致，复用 ${rel}`);
        if (f.deep) buf = await readFile(abs);
      } else {
        buf = await fetchFile([url], abs);
        newEntries[rel] = { sha256: createHash('sha256').update(buf).digest('hex'), bytes: buf.length, source: url };
        downloaded++;
        console.log(`  ✓ ${rel}（${(buf.length / 1024).toFixed(0)} KB）`);
      }
      if (f.deep) {
        // 递归下载相对 import 依赖（three.webgpu.js / three.module.js → three.core.js 等）
        const seen = new Set([rel]);
        let queue = relativeImports(buf.toString('utf8')).map((p) => path.posix.join(path.posix.dirname(f.rel), p));
        while (queue.length) {
          const from = queue.shift();
          if (seen.has(from)) continue;
          seen.add(from);
          if (!from.endsWith('.js')) continue;
          const depAbs = path.join(libDir, ...from.split('/'));
          const depRel = `${lib.base}/${from}`;
          const depUrl = `https://cdn.jsdelivr.net/npm/three@${lib.version}/${from}`;
          if (await verifyOrKeep(depRel, depAbs, depUrl)) {
            queue = queue.concat(relativeImports((await readFile(depAbs)).toString('utf8')).map((p) => path.posix.join(path.posix.dirname(from), p)));
            continue;
          }
          const depBuf = await fetchFile([depUrl], depAbs);
          newEntries[depRel] = { sha256: createHash('sha256').update(depBuf).digest('hex'), bytes: depBuf.length, source: depUrl };
          downloaded++;
          console.log(`  ✓ ${depRel}（相对依赖，${(depBuf.length / 1024).toFixed(0)} KB）`);
          queue = queue.concat(relativeImports(depBuf.toString('utf8')).map((p) => path.posix.join(path.posix.dirname(from), p)));
        }
      }
    }
  }

  /* 写 lock + VENDORS.md */
  const finalLock = {
    version: 1,
    generated_at: new Date().toISOString(),
    note: 'vendor 供应链基线：任一文件 SHA-256 变化即视为漂移；改本文件必须同步核对来源 URL 与版本。',
    entries: Object.fromEntries(Object.entries(newEntries).sort(([a], [b]) => a.localeCompare(b))),
  };
  if (Object.keys(tarballEntries).length) {
    finalLock.tarballs = Object.fromEntries(Object.entries(tarballEntries).sort(([a], [b]) => a.localeCompare(b)));
  }
  await writeFile(LOCK, JSON.stringify(finalLock, null, 2) + '\n');
  await writeVendorsMd(finalLock);

  const total = Object.values(finalLock.entries).reduce((s, e) => s + (e.bytes || 0), 0);
  console.log(`\n[fetch-vendor] 完成：新下载 ${downloaded}，复用 ${reused}，共 ${Object.keys(finalLock.entries).length} 个文件 / ${(total / 1048576).toFixed(1)} MB`);
  console.log('[fetch-vendor] 基线已写入 vendor/vendor-lock.json，说明已写入 vendor/VENDORS.md');
}

/* 递归收集目录内全部文件进基线 */
async function collectDir(relPrefix, dir, out, oldEntries, source) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    const rel = `${relPrefix}/${e.name}`;
    if (e.isDirectory()) { await collectDir(rel, abs, out, oldEntries, source); continue; }
    if (out[rel]) continue;
    const sum = await sha256(abs);
    const old = oldEntries[rel];
    out[rel] = (old && old.sha256 === sum) ? old : { sha256: sum, bytes: statSync(abs).size, source: old ? old.source : source };
  }
}

async function writeVendorsMd(lock) {
  let totalBytes = 0;
  for (const meta of Object.values(lock.entries)) totalBytes += meta.bytes || 0;
  const rows = LIBRARIES.map((lib) => {
    const files = Object.keys(lock.entries).filter((r) => r.startsWith(lib.base + '/'));
    const bytes = files.reduce((s, r) => s + (lock.entries[r].bytes || 0), 0);
    const key = files.find((r) => /Cesium\.js$|three\.webgpu\.js$|satellite\.min\.js$|pbf\.min\.js$|i18next\.min\.js$|index\.min\.js$|uPlot\.iife\.min\.js$/.test(r));
    return `| ${lib.id} | ${lib.version} | ${lib.license} | ${files.length} | ${(bytes / 1048576).toFixed(1)} MB | \`${key}\` | \`${(lock.entries[key] || {}).sha256 || ''}\` |`;
  });
  const tarballRows = Object.entries(lock.tarballs || {}).map(([name, meta]) =>
    `| ${name} | \`${meta.url || ''}\` | \`${meta.integrity || '—'}\` | \`${meta.sha256 || ''}\` | ${meta.bytes || 0} |`
  );
  const md = `# vendor/ —— 本地化第三方依赖（随项目分发）

> 本文件由 \`node work/fetch-vendor.mjs\` 自动生成；基线校验：\`node work/fetch-vendor.mjs --check\`（零网络，逐文件 SHA-256 复核）。
> 供应链基线：\`vendor-lock.json\`（${Object.keys(lock.entries).length} 个文件 / ${(totalBytes / 1048576).toFixed(1)} MB / 生成于 ${lock.generated_at}）。
> 主版本的 CDN 仅为页面端次要镜像（锁定同版本，见 index.html importmap 与 CFG *_MIRROR 常量）；单文件预览版禁用 CDN 回退。分发与运行以本目录为准。
> i18next、auto-animate 与 uPlot 仅使用官方 npm registry tarball（无 CDN、无运行时依赖）；下载时校验 registry SRI，并锁定 tarball SHA-256。

| 库 | 版本 | 许可 | 文件数 | 体积 | 关键文件 | 关键文件 SHA-256 |
|---|---|---|---|---|---|---|
${rows.join('\n')}

## 来源

- three 0.185.0：https://cdn.jsdelivr.net/npm/three@0.185.0/（LICENSE 来自 https://unpkg.com/three@0.185.0/LICENSE ，其余为 build/three.webgpu.js、build/three.module.js、examples/jsm/controls/OrbitControls.js 及其相对依赖，自动发现）
- Cesium 1.124.0：npm tarball（https://registry.npmjs.org/cesium/-/cesium-1.124.0.tgz，兜底镜像 registry.npmmirror.com），仅解出 \`package/Build/Cesium\`（含 Workers/Assets/ThirdParty）
- satellite.js 6.0.2：https://cdn.jsdelivr.net/npm/satellite.js@6.0.2/dist/satellite.min.js
- pbf 3.3.0：https://cdn.jsdelivr.net/npm/pbf@3.3.0/dist/pbf.min.js
- i18next 27.2.7：MIT，无运行时依赖；官方 npm tarball https://registry.npmjs.org/i18next/-/i18next-27.2.7.tgz，仅解出 \`package/dist/umd/i18next.min.js\` 与 \`package/LICENSE\` 到 \`vendor/i18next/27.2.7/\`
- auto-animate 0.10.2（@formkit/auto-animate）：MIT，无运行时依赖；官方 npm tarball https://registry.npmjs.org/@formkit/auto-animate/-/auto-animate-0.10.2.tgz，仅解出 \`package/index.min.js\`（ESM，导出 autoAnimate / getTransitionSizes）与 \`package/LICENSE\` 到 \`vendor/auto-animate/0.10.2/\`

- uPlot 1.6.32：MIT，https://registry.npmjs.org/uplot/-/uplot-1.6.32.tgz，提取 IIFE、CSS、LICENSE，主版本从本地载入，单文件预览内联。

## Tarball 完整性校验

\`vendor-lock.json\` 的 \`tarballs\` 固定 registry integrity（SRI）与 tarball SHA-256；表中各包每次下载均校验 SRI，已有 SHA-256 基线时亦须一致。

| 包 | 官方来源 | registry integrity | tarball SHA-256 | bytes |
|---|---|---|---|---|
${tarballRows.join('\n') || '| — | — | — | — | 0 |'}

## 重建命令

\`\`\`bash
node work/fetch-vendor.mjs           # 落地（幂等，已存在且校验通过则跳过）
node work/fetch-vendor.mjs --check   # 零网络复核
node work/fetch-vendor.mjs --force   # 整包重下
\`\`\`
`;
  await writeFile(VENDORS_MD, md);
}

main().catch((err) => { console.error('[fetch-vendor] 失败：', err && err.message); process.exit(1); });
