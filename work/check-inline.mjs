/* index.html 内联脚本语法自检：
   1) 提取全部无 src 的 <script> 块；JSON 数据块做 JSON.parse 校验；
   2) module 脚本落盘临时文件后交给 `node --check` 做完整 ESM 语法校验。
   用法：node work/check-inline.mjs */
import { readFile, writeFile, unlink } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const re = /<script([^>]*)>([\s\S]*?)<\/script>/g;
let m, i = 0, fail = 0;
const tmpFiles = [];
while ((m = re.exec(html))) {
  i++;
  const attrs = m[1] || '';
  const code = m[2];
  if (/\bsrc=/.test(attrs)) continue;
  if (/application\/json/.test(attrs) || /type="importmap"/.test(attrs)) {
    try { JSON.parse(code); console.log(`block ${i}: JSON OK (${code.length} bytes)`); }
    catch (err) { fail++; console.error(`block ${i}: JSON FAIL — ${err.message}`); }
    continue;
  }
  if (!code.trim()) continue;
  const isModule = /type="module"/.test(attrs);
  const tmp = join(tmpdir(), `ge-check-${i}.mjs`);
  await writeFile(tmp, code, 'utf8');
  tmpFiles.push(tmp);
  const r = spawnSync(process.execPath, ['--check', isModule ? tmp : tmp], { encoding: 'utf8' });
  if (r.status === 0) console.log(`block ${i}: ${isModule ? 'ESM' : 'classic'} OK (${code.length} bytes)`);
  else { fail++; console.error(`block ${i}: SYNTAX FAIL\n${r.stderr}`); }
}
await Promise.all(tmpFiles.map((f) => unlink(f).catch(() => {})));
console.log(fail ? `\n${fail} block(s) FAILED` : '\nall inline blocks OK');
process.exit(fail ? 1 : 0);
