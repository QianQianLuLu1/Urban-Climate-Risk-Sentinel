import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, copyFileSync, openSync, ftruncateSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { crc32, excluded, verifyZip, REQUIRED } from './pack.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'pack-中文 空格-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, '项目');
  function put(path, value = '示例\n') {
    const dest = join(root, path);
    mkdirSync(join(dest, '..'), { recursive: true });
    writeFileSync(dest, value);
  }
  for (const path of [...REQUIRED,'work/pack.mjs']) put(path);
  put('package.json', '{"type":"module"}');
  copyFileSync(fileURLToPath(new URL('./pack.mjs', import.meta.url)), join(root, 'work/pack.mjs'));
  const run = (...args) => spawnSync(process.execPath, [join(root, 'work/pack.mjs'), ...args], { encoding: 'utf8', cwd: dir });
  return { root, put, run, output: join(dir, '纤璐-城市气候风险哨兵.zip') };
}

test('CRC32 标准向量与排除规则', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
  assert.equal(crc32(Buffer.alloc(0)), 0);
  for (const path of ['.git/config', 'a/node_modules/pkg/file', '.env', 'a/.env.local', 'a/.env.example.local', 'work/gui/test', 'work/gui-artifacts/image.png', 'work/qa-screenshots/a', 'gui-test-screenshots/a', '.mimosa/hook-state/sess.json', '.qoder/commands/x.md', '.zcode/plans/y.md', 'a/旧包.ZIP', '.DS_Store', 'Thumbs.db', 'w3c-result.json']) assert.equal(excluded(path), true, path);
  for (const path of ['.env.example', 'a/.env.example', 'work/gui-check.mjs', 'README.md', 'vendor/vendor-lock.json']) assert.equal(excluded(path), false, path);
});

test('中文/空格路径、空文件、二进制、只预览不写盘和 CRC 损坏拒绝', (t) => {
  const f = fixture(t);
  f.put('中文 空格.txt', '完整中文文件名');
  f.put('empty.txt', '');
  f.put('binary.dat', Buffer.from([0, 1, 128, 255]));
  f.put('.env', 'sk-' + 'A'.repeat(24));
  f.put('.env.example', 'KEY=sk-' + 'x'.repeat(24));
  f.put('work/gui/不打包.txt');
  f.put('work/ui-audit-2026-12-12/cells/mobile/frame.png', Buffer.from([137,80,78,71]));
  f.put('work/gui-report-main.md');
  f.put('work/gui-results.json');
  f.put('work/gui-manual-checklist.md');
  f.put('work/gui-baseline.json');
  f.put('work/pilot/logs/serve-8787.log');
  f.put('work/demo.tmp');
  for (const file of ['host.pem', 'client.key', 'cert.pfx', 'demo.p12', 'id_rsa.pub', 'store.jks']) f.put(file);
  assert.equal(excluded('work/ui-audit-orbit.mjs'), false);
  assert.equal(excluded('work/ui-audit-2026-12-12/cells/mobile/frame.png'), true);
  const dry = f.run('--dry-run');
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(existsSync(f.output), false);
  const built = f.run();
  assert.equal(built.status, 0, built.stderr);
  const zip = readFileSync(f.output);
  const expected = REQUIRED.length + 5; // pack.mjs, .env.example, three additional files
  verifyZip(zip, expected);
  assert.ok(zip.includes(Buffer.from('纤璐-城市气候风险哨兵/中文 空格.txt')));
  const damaged = Buffer.from(zip);
  const central = damaged.readUInt32LE(damaged.length - 6);
  damaged.writeUInt32LE(0, central + 16);
  assert.throws(() => verifyZip(damaged, expected), /校验失败/);
  assert.throws(() => verifyZip(zip, expected + 1), /校验失败/);
  assert.equal(f.run('--unknown').status, 1);
});

test('必需文件缺失时非零退出', (t) => {
  const f = fixture(t);
  rmSync(join(f.root, 'README.md'));
  const result = f.run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /README.md/);
  assert.equal(existsSync(f.output), false);
});

test('区域索引、事件包、地形和图表库均为可重建分发所需文件', (t) => {
  const f = fixture(t);
  for (const path of ['data/china/places-v1.json','data/events/manifest.json','data/events/yagi-v1.json',
    'data/relief/etopo1-8m.bin','vendor/uplot/1.6.32/uPlot.iife.min.js']) {
    rmSync(join(f.root,path), {force:true});
    const result = f.run('--dry-run');
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes(path));
    f.put(path);
  }
  assert.equal(excluded('work/gui/package-lock.json'), false);
  assert.equal(excluded('work/gui/node_modules/test/a.txt'), true);
});

test('真实密钥阻断且不打印内容，example 也不能夹带真实密钥', (t) => {
  const f = fixture(t), secret = 'sk-' + 'Ab9'.repeat(10);
  for (const path of ['README.md', '.env.example']) {
    f.put(path, secret);
    const result = f.run();
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes(path));
    assert.ok(!(result.stdout + result.stderr).includes(secret));
    assert.equal(existsSync(f.output), false);
    f.put(path);
  }
});

test('超过 ZIP32 的稀疏文件在读取前拒绝', (t) => {
  const f = fixture(t);
  const fd = openSync(join(f.root, 'too-large.bin'), 'w');
  try { ftruncateSync(fd, 0xffffffff); } finally { closeSync(fd); }
  const result = f.run('--dry-run');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /ZIP64/);
  assert.equal(existsSync(f.output), false);
});
