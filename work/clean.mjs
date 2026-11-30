#!/usr/bin/env node
/**
 * work/clean.mjs — 一键清除项目中与「单文件架构」无关的历史冗余文件
 *
 * 用法：
 *   node work/clean.mjs --dry-run   仅预览待删除清单与预计释放体积，不做任何删除
 *   node work/clean.mjs             打印清单与警告，交互输入 yes 后执行真实删除
 *   node work/clean.mjs --yes (-y)  跳过交互确认直接执行（警告仍然打印）
 *
 *   收尾：正常结束（无待删项或真实删除完成）后自动运行 node work/check-html.mjs
 *   （语法 + 文档路径引用不变量），校验未通过则退出码非 0。
 *
 * 安全设计：
 *   - 项目根由脚本自身位置推导（../），与 CWD 无关；执行前校验 index.html 与
 *     serve.mjs 同时存在，否则拒绝运行（防止脚本被挪到其他目录误删）。
 *   - 删除清单为显式数组，绝不使用通配符扫描；清单外的任何文件都不会被触碰。
 *   - 不触碰 .git / .mimosa / .qoder / .zcode / node_modules 与脚本自身。
 *   - 每个条目独立 try/catch：目标不存在则跳过，单项失败不中断其余条目。
 */

import { rm, stat, access } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { spawnSync } from 'node:child_process';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

const args = new Set(process.argv.slice(2));
const DRY_RUN = args.has('--dry-run');
const ASSUME_YES = args.has('--yes') || args.has('-y');

/** 待删除清单，兼作清理台账。gitRecoverable 表示该路径在仓库中的可恢复性：仓库已初始化，true 项可由提交历史找回，false 项被 .gitignore 忽略、删除前必须自行备份。 */
const DELETIONS = [
  // —— 目录：均被 .gitignore 忽略，删除后无法从 git 恢复 ——
  { path: 'outputs', gitRecoverable: false, reason: '弃用构建产物（outputs/world-cities.html，早期多文件版本）' },
  { path: 'gui-test-screenshots', gitRecoverable: false, reason: '历史 GUI 测试截图（44 张，2026-09-26/30）' },
  { path: 'work/ui-audit', gitRecoverable: false, reason: '历史 UI 审计/验收截图与报告（69 张 PNG + 日志 + ACCEPTANCE-REPORT）' },
  // —— 文件：标记为 git 可恢复；仓库已初始化，执行前仍应先确认 git status 干净 ——
  { path: 'work/inject.mjs', gitRecoverable: true, reason: '弃用构建脚本（向 outputs/ 注入陆地数据）' },
  { path: 'work/check.mjs', gitRecoverable: true, reason: '早期原型快照（46KB，无引用，逻辑已内联进 index.html）' },
  { path: 'work/land2js.mjs', gitRecoverable: true, reason: '一次性数据转换脚本（TopoJSON → land-data.js）' },
  { path: 'work/land-110m.json', gitRecoverable: true, reason: '转换源数据（轮廓已内联进 index.html 的 data-geo）' },
  { path: 'work/land-data.js', gitRecoverable: true, reason: '转换产物（仅被弃用的 inject.mjs 消费）' },
  { path: 'work/static-check.mjs', gitRecoverable: true, reason: '旧校验脚本（引用已删除的 outputs/，已被 package.json validate 替代）' },
  { path: 'work/verify-capitals.mjs', gitRecoverable: true, reason: '旧校验脚本（核对 capitals.source.json，需联网）' },
  { path: 'work/capitals.source.json', gitRecoverable: true, reason: '数据母本（193 首都，同份数据已内联进 index.html 的 data-capitals）' },
  { path: 'work/UI-OVERHAUL-PLAN.md', gitRecoverable: true, reason: '历史改版计划（2026-10-02）' },
  { path: 'work/UI-OVERHAUL-REPORT.md', gitRecoverable: true, reason: '历史改版报告（2026-10-02）' },
  { path: 'RESPONSIVE-REPORT.md', gitRecoverable: true, reason: '历史响应式改造说明（2026-10-01，已被 10-02 改版覆盖）' },
  { path: 'standalone-offline', gitRecoverable: true, recoverFrom: '62115e9', reason: '目录形态独立运行版（2026-10-06 起由 offline-preview/ 单文件预览版取代，构建器改为 work/build-standalone.mjs 单文件形态）' },
  // —— 2026-12-01 文档盘点轮次已清理的生成产物（保留为台账，重跑时按「不存在」列出）——
  { path: 'work/backend-live-beijing.json', gitRecoverable: true, reason: '2026-11-15 后端在线验证输出，全库零引用，可由 npm run check:backend 重生成（本轮已 git rm）' },
  { path: 'work/backend-validation.log', gitRecoverable: false, reason: '同日期验证日志，被 .gitignore 忽略且无引用（本轮已删除）' },
  { path: 'work/ui-audit-20261118', gitRecoverable: false, reason: '2026-11-18 审计轮次截图与临时静态服务器，被 .gitignore 忽略（本轮已删除）' },
];

async function pathExists(p) {
  try { await access(p); return true; } catch { return false; }
}

function formatBytes(n) {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

async function measure(p) {
  try {
    const s = await stat(p);
    return s.isDirectory() ? null : s.size; // 目录大小不单独估算，交由删除后汇总
  } catch { return 0; }
}

/** 校验绝对路径确在项目根之下，防止清单被意外篡改后越界删除。 */
function isInsideRoot(abs) {
  const rootAbs = resolve(ROOT);
  const target = resolve(abs);
  return target === rootAbs || target.startsWith(rootAbs + sep);
}

/** 收尾校验：清理流程正常结束后自动运行项目校验入口，确保删除未破坏语法与文档路径引用。 */
function runFinalCheck() {
  console.log('');
  console.log('─'.repeat(62));
  console.log(' 收尾校验：node work/check-html.mjs（语法 + 文档路径引用不变量）');
  const r = spawnSync(process.execPath, [resolve(ROOT, 'work', 'check-html.mjs')], { stdio: 'inherit' });
  if (r.status !== 0) {
    console.error('[收尾] 校验未通过，请先处理上方报错再固化提交。');
    process.exitCode = 1;
  }
}

async function main() {
  // —— 安全护栏：确认脚本仍位于本项目内 ——
  for (const guard of ['index.html', 'serve.mjs']) {
    if (!(await pathExists(resolve(ROOT, guard)))) {
      console.error(`[中止] 未在项目根找到 ${guard}，脚本可能被挪动，拒绝执行以防误删。`);
      process.exit(1);
    }
  }

  const now = new Date();
  console.log('═'.repeat(62));
  console.log(' 地球展厅 · 历史冗余文件清理');
  console.log(` 项目根：${ROOT.replace(/[\\/]$/, '')}`);
  console.log(` 模式　：${DRY_RUN ? 'DRY-RUN（仅预览，不删除）' : '真实删除'}`);
  console.log(` 时间　：${now.toLocaleString()}`);
  console.log('═'.repeat(62));
  console.log('');

  // —— 打印清单并统计 ——
  let totalEntries = 0;
  let missingEntries = 0;
  let intercepted = 0;
  let fileBytes = 0;
  const lines = [];
  for (const item of DELETIONS) {
    const abs = resolve(ROOT, item.path);
    if (!isInsideRoot(abs)) {
      lines.push(`  [拦截] ${item.path} —— 解析后越出项目根，已跳过`);
      intercepted += 1;
      continue;
    }
    if (!(await pathExists(abs))) {
      lines.push(`  [跳过] ${item.path} —— 不存在`);
      missingEntries += 1;
      continue;
    }
    fileBytes += (await measure(abs)) ?? 0;
    const tag = item.gitRecoverable ? 'git 可恢复' : '不可恢复(gitignore)';
    lines.push(`  [待删] ${item.path}  (${tag})\n         理由：${item.reason}`);
    totalEntries += 1;
  }

  console.log(` 待删除 ${totalEntries} 项 / 不存在 ${missingEntries} 项 / 越界拦截 ${intercepted} 项：`);
  console.log(lines.join('\n'));
  console.log('');
  if (totalEntries === 0) {
    console.log('没有需要删除的内容，项目已是干净状态。');
    runFinalCheck();
    return;
  }

  // —— 分类计数（安全提示与预览汇总共用，随清单自动更新，避免硬编码失真） ——
  const dirEntries = DELETIONS.filter((i) => !i.gitRecoverable);
  const fileCount = DELETIONS.length - dirEntries.length;

  // —— 真实删除前的安全提示 ——
  if (!DRY_RUN) {
    console.log('⚠'.repeat(31));
    console.log('⚠  安全提示（请务必阅读）');
    console.log(`⚠  · ${dirEntries.length} 个目录（${dirEntries.map((i) => `${i.path}/`).join('、')}）`);
    console.log('⚠    被 .gitignore 忽略，删除后【无法】从 git 历史恢复；');
    console.log(`⚠  · ${fileCount} 个文件/目录被 git 跟踪，删除后可用以下命令逐个找回：`);
    console.log('⚠      git checkout b8161f6 -- <文件路径>');
    for (const it of DELETIONS.filter((x) => x.gitRecoverable && x.recoverFrom)) {
      console.log(`⚠      ${it.path} 例外：git checkout ${it.recoverFrom} -- ${it.path}（该提交才引入）`);
    }
    console.log('⚠  · 本次清理不会影响 node serve.mjs 与 index.html 的任何功能。');
    console.log('⚠'.repeat(31));
    console.log('');

    if (!ASSUME_YES) {
      const rl = createInterface({ input: stdin, output: stdout });
      const answer = (await rl.question('确认执行真实删除？输入 yes 继续，其他任意键取消：')).trim().toLowerCase();
      rl.close();
      if (answer !== 'yes') {
        console.log('已取消，未做任何更改。可先运行 node work/clean.mjs --dry-run 预览。');
        return;
      }
    }
  }

  // —— 逐项删除（或预览统计） ——
  let deleted = 0, failed = 0, skipped = 0;
  const failures = [];
  for (const item of DELETIONS) {
    const abs = resolve(ROOT, item.path);
    if (!isInsideRoot(abs) || !(await pathExists(abs))) { skipped += 1; continue; }
    if (DRY_RUN) { deleted += 1; continue; }
    try {
      await rm(abs, { recursive: true, force: true });
      console.log(`  已删除　${item.path}`);
      deleted += 1;
    } catch (err) {
      console.error(`  删除失败 ${item.path} —— ${err && err.code ? err.code + ' ' : ''}${err && err.message ? err.message.split('\n')[0] : err}`);
      failed += 1;
      failures.push(item.path);
    }
  }

  // —— 汇总 ——
  console.log('');
  console.log('─'.repeat(62));
  if (DRY_RUN) {
    console.log(`[预览] 将删除 ${deleted} 项（另有 ${skipped} 项不存在或越界将跳过）。`);
    console.log(`[预览] ${fileCount} 个文件直接占用约 ${formatBytes(fileBytes)}；`);
    console.log(`[预览] ${dirEntries.length} 个目录以截图为主，实际释放体积以真实执行后的统计为准。`);
    console.log('[预览] 未做任何更改。去掉 --dry-run 并输入 yes 以执行真实删除。');
  } else {
    console.log(`[完成] 删除 ${deleted} 项，跳过 ${skipped} 项，失败 ${failed} 项。`);
    if (failures.length) console.log(`[失败清单] ${failures.join(', ')}`);
    runFinalCheck();
    console.log('');
    console.log('后续步骤：');
    console.log('  1. 冒烟测试：node serve.mjs → http://localhost:8787');
    console.log('  2. git status 查看被跟踪文件的删除记录，确认后自行 commit 固化。');
    if (failed) process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(`[异常] 清理脚本未预期终止：${err && err.stack ? err.stack : err}`);
  process.exitCode = 1;
});
