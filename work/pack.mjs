import { readFileSync, readdirSync, lstatSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync, inflateRawSync } from 'node:zlib';

// 相对项目根目录；无斜杠的模式匹配任意层级的同名文件/目录。
export const EXCLUDES = [
  '.git/', 'node_modules/', '.env', '.env.*', // 保留 .env.example；不读取私密环境配置
  '.mimosa/', '.qoder/', '.zcode/', // 本地 Agent 状态目录，与 .gitignore 保持一致
  'work/qa-screenshots/', 'work/gui-artifacts/', 'gui-test-screenshots/',
  'work/gui-results.json', 'work/gui-baseline.json', 'work/gui-manual-checklist.md',
  '*.log', '*.tmp', '*.pem', '*.key', '*.p12', '*.pfx', '*.jks', 'id_rsa*',
  'w3c-result.json', '*.zip', '.DS_Store', 'Thumbs.db',
];
export const REQUIRED = [
  'index.html', 'serve.mjs', 'package.json', 'README.md',
  'offline-preview/城市气候风险哨兵-离线预览.html', 'vendor/vendor-lock.json',
  'vendor/i18next/27.2.7/i18next.min.js', 'vendor/i18next/27.2.7/LICENSE',
  'src/locales/ar.json', 'src/locales/zh.json', 'src/locales/en.json',
  'src/locales/fr.json', 'src/locales/ru.json', 'src/locales/es.json',
  'src/locales/resources.generated.js',
  'data/china/places-v1.json', 'data/china/LICENSE.cn-division.txt',
  'data/relief/etopo1-8m.bin', 'data/events/manifest.json',
  ...['henan','heat','yagi','hagibis'].map(id => 'data/events/' + id + '-v1.json'),
  'vendor/uplot/1.6.32/uPlot.iife.min.js', 'vendor/uplot/1.6.32/uPlot.min.css',
  'vendor/uplot/1.6.32/LICENSE', 'vendor/three/0.185.0/LICENSE',
  'work/gui/package.json', 'work/gui/package-lock.json',
];
const TOP = '纤璐-城市气候风险哨兵/';
const LIMIT = 100_000_000; // 使用十进制 MB，保证严格小于 100 MB
const UINT32 = 0xffffffff;
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n & 1) ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});

export function crc32(data) {
  let crc = UINT32;
  for (const byte of data) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (crc ^ UINT32) >>> 0;
}

export function excluded(path, isDirectory = false) {
  const parts = path.toLowerCase().split('/');
  // Keep reproducible browser-test manifests without shipping browsers or dependencies.
  if (parts[0] === 'work' && parts[1] === 'gui' && parts.length > 2) {
    return parts.length !== 3 || !['package.json','package-lock.json','.gitignore'].includes(parts[2]);
  }
  // 同 .gitignore 的 work/ui-audit-*/，仅排除生成目录，保留同前缀的审计脚本。
  if (parts[0] === 'work' && parts[1]?.startsWith('ui-audit-') && (isDirectory || parts.length > 2)) return true;
  if (parts[0] === 'work' && parts.length === 2 && /^gui-report-.*\.md$/.test(parts[1])) return true;
  return EXCLUDES.some((pattern) => {
    const rule = pattern.toLowerCase().replace(/\/$/, '');
    if (rule.includes('/')) return path.toLowerCase() === rule || path.toLowerCase().startsWith(rule + '/');
    return parts.some((part) => {
      if (part === '.env.example' && rule === '.env.*') return false;
      if (rule === '.env.*') return part.startsWith('.env.');
      if (rule.startsWith('*.')) return part.endsWith(rule.slice(1));
      if (rule.endsWith('*')) return part.startsWith(rule.slice(0,-1));
      return part === rule;
    });
  });
}

function filesIn(root, relative = '') {
  const files = [];
  for (const entry of readdirSync(join(root, relative), { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) {
    const path = relative ? relative + '/' + entry.name : entry.name;
    if (excluded(path, entry.isDirectory())) continue;
    if (entry.isSymbolicLink()) throw new Error(`不打包符号链接：${path}`);
    if (entry.isDirectory()) files.push(...filesIn(root, path));
    else if (entry.isFile()) files.push(path);
    else throw new Error(`不支持的文件类型：${path}`);
  }
  return files;
}

function check32(value) {
  if (value >= UINT32) throw new Error('文件或总量超出普通 ZIP 范围；不支持 ZIP64');
}

function dosDate(date) {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()));
  return [(date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()];
}

// 回读中央目录和本地头，再逐文件解压验 CRC；不依赖外部压缩工具。
export function verifyZip(zip, expectedCount) {
  const require = (condition) => { if (!condition) throw new Error('ZIP 回读校验失败（目录、UTF-8 文件名、长度或 CRC 不一致）'); };
  const end = zip.length - 22;
  require(end >= 0 && zip.readUInt32LE(end) === 0x06054b50);
  require(zip.readUInt32LE(end + 4) === 0 && zip.readUInt16LE(end + 20) === 0);
  const count = zip.readUInt16LE(end + 10);
  require(count === expectedCount && zip.readUInt16LE(end + 8) === count);
  const cdStart = zip.readUInt32LE(end + 16);
  require(cdStart + zip.readUInt32LE(end + 12) === end);
  let pos = cdStart, localEnd = 0;
  const names = new Set();
  for (let i = 0; i < count; i++) {
    require(pos + 46 <= end && zip.readUInt32LE(pos) === 0x02014b50);
    const size = zip.readUInt32LE(pos + 20), rawSize = zip.readUInt32LE(pos + 24);
    const nameLen = zip.readUInt16LE(pos + 28), extraLen = zip.readUInt16LE(pos + 30), commentLen = zip.readUInt16LE(pos + 32);
    const offset = zip.readUInt32LE(pos + 42);
    require(pos + 46 + nameLen + extraLen + commentLen <= end);
    const nameBytes = zip.subarray(pos + 46, pos + 46 + nameLen);
    const name = new TextDecoder('utf-8', { fatal: true }).decode(nameBytes);
    require(name.startsWith(TOP) && !name.split('/').includes('..') && !names.has(name));
    names.add(name);
    require(zip.readUInt16LE(pos + 8) === 0x0800 && zip.readUInt16LE(pos + 10) === 8);
    require(offset === localEnd && offset + 30 <= cdStart && zip.readUInt32LE(offset) === 0x04034b50);
    require(zip.readUInt16LE(offset + 6) === 0x0800 && zip.readUInt16LE(offset + 8) === 8);
    require(zip.readUInt32LE(offset + 14) === zip.readUInt32LE(pos + 16));
    require(zip.readUInt32LE(offset + 18) === size && zip.readUInt32LE(offset + 22) === rawSize);
    require(zip.readUInt16LE(offset + 26) === nameLen && zip.readUInt16LE(offset + 28) === 0);
    const dataStart = offset + 30 + nameLen;
    require(dataStart + size <= cdStart && zip.subarray(offset + 30, dataStart).equals(nameBytes));
    const raw = inflateRawSync(zip.subarray(dataStart, dataStart + size));
    require(raw.length === rawSize && crc32(raw) === zip.readUInt32LE(pos + 16));
    localEnd = dataStart + size;
    pos += 46 + nameLen + extraLen + commentLen;
  }
  require(pos === end && localEnd === cdStart);
}

export function pack(root = ROOT, dryRun = false) {
  for (const path of REQUIRED) {
    let isFile = false;
    try { isFile = lstatSync(join(root, path)).isFile(); } catch { /* 统一报告缺失路径 */ }
    if (!isFile) throw new Error(`缺少必需文件或不是普通文件：${path}`);
  }
  const paths = filesIn(root);
  if (paths.length >= 65535) throw new Error('文件数超出普通 ZIP 范围；不支持 ZIP64');
  const local = [], central = [], sizes = [], secrets = [];
  let offset = 0, rawTotal = 0, centralSize = 0;
  for (const path of paths) {
    const stat = lstatSync(join(root, path));
    check32(stat.size);
    rawTotal += stat.size;
    check32(rawTotal);
    const raw = readFileSync(join(root, path));
    if (!raw.includes(0)) {
      const matches = raw.toString('utf8').match(/sk-[A-Za-z0-9]{20,}/g) || [];
      // 只豁免 example 中明确的重复字符占位符，不能豁免整个示例文件。
      if (matches.some((key) => !(basename(path) === '.env.example' && /^sk-(?:x{20,}|X{20,}|0{20,})$/.test(key)))) secrets.push(path);
    }
    const compressed = deflateRawSync(raw, { level: 9 });
    const name = Buffer.from(TOP + path, 'utf8');
    if (name.length > 65535) throw new Error(`ZIP 文件名过长：${path}`);
    const crc = crc32(raw), [time, date] = dosDate(stat.mtime);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x0800, 6);
    header.writeUInt16LE(8, 8);
    header.writeUInt16LE(time, 10);
    header.writeUInt16LE(date, 12);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(compressed.length, 18);
    header.writeUInt32LE(raw.length, 22);
    header.writeUInt16LE(name.length, 26);
    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50, 0);
    directory.writeUInt16LE(0x0314, 4); // Unix 属性，保留 Linux 启动脚本的可执行权限
    header.copy(directory, 6, 4, 30);
    const mode = path.endsWith('.sh') ? 0o100755 : (stat.mode & 0o777) | 0o100000;
    directory.writeUInt32LE((mode << 16) >>> 0, 38);
    directory.writeUInt32LE(offset, 42);
    if (!dryRun) { local.push(header, name, compressed); central.push(directory, name); }
    offset += header.length + name.length + compressed.length;
    centralSize += directory.length + name.length;
    check32(offset + centralSize + 22);
    sizes.push({ path, raw: raw.length, compressed: compressed.length });
  }
  if (secrets.length) throw new Error(`疑似真实密钥，停止打包（不输出密钥内容）：\n${secrets.join('\n')}`);
  const total = offset + centralSize + 22;
  const mb = (bytes) => `${(bytes / 1_000_000).toFixed(2)} MB`;
  if (dryRun) for (const file of sizes) console.log(`${file.path}\t${file.raw} B → ${file.compressed} B`);
  console.log(`文件数：${paths.length}；原始总大小：${mb(rawTotal)}；${dryRun ? '预计压缩后' : '压缩后'}：${mb(total)} (${total} B)`);
  console.log('原始体积最大的 10 个文件：');
  for (const file of [...sizes].sort((a, b) => b.raw - a.raw).slice(0, 10)) console.log(`  ${mb(file.raw)} → ${mb(file.compressed)}  ${file.path}`);
  if (total >= LIMIT) throw new Error('压缩包达到或超过 100 MB，停止输出');
  if (total >= 80_000_000) console.warn('警告：压缩包达到 80 MB，请留意提交体积上限');
  if (dryRun) { console.log('--dry-run 完成，未写入任何文件'); return; }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(paths.length, 8);
  end.writeUInt16LE(paths.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  const output = join(root, '..', TOP.slice(0, -1) + '.zip');
  const temp = `${output}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, Buffer.concat([...local, ...central, end]), { flag: 'wx' });
    verifyZip(readFileSync(temp), paths.length);
    renameSync(temp, output);
  } finally {
    rmSync(temp, { force: true });
  }
  console.log(`中央目录 / UTF-8 文件名 / ${paths.length} 个文件 CRC 校验通过\n已生成：${resolve(output)}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.slice(2).some((arg) => arg !== '--dry-run')) throw new Error('用法：node work/pack.mjs [--dry-run]');
    pack(ROOT, process.argv.includes('--dry-run'));
  } catch (error) {
    console.error(`[pack] ${error.message}`);
    process.exitCode = 1;
  }
}
