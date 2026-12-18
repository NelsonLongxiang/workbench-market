#!/usr/bin/env node
/**
 * 开工前自检（PM-OA 项目模板的 doctor，docs/03-开发运行时.md「开工前核对」）：只读、零依赖，不写文件、不连外部系统。
 *
 *   pnpm run doctor          或  node scripts/doctor.mjs（要带 run：pnpm 自带同名的 doctor 命令，查的是 pnpm 自己）
 *   node scripts/doctor.mjs --json   机器可读
 *
 * 核对：Node 版本（基线见 .node-version，CI 与部署镜像同为 24）、node:sqlite 可用、pnpm 版本与 packageManager 一致、
 * 只有 pnpm-lock.yaml 一份锁、server 与 web 的依赖已装；另报数据目录、端口占用和浏览器回归用的 Python Playwright（只报告）。
 * 退出码：0 没有失败项（提醒项不影响）；1 有失败项。
 */
import { accessSync, constants, existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { pythonBin } from './python-bin.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const rows = [];
const add = (level, item, detail) => rows.push({ level, item, detail });
const readText = (p) => { try { return readFileSync(join(root, p), 'utf8'); } catch { return ''; } };
const pkg = JSON.parse(readText('package.json') || '{}');

// Node：低于基线算失败；高于基线只提醒（CI 和部署镜像跑的是基线版本）
const base = Number.parseInt(readText('.node-version').trim(), 10) || 24;
const major = Number.parseInt(process.versions.node, 10);
if (major < base) add('fail', 'Node', `${process.versions.node}，低于基线 ${base}（.node-version）；用 node -p "process.execPath" 查实际用的是哪个可执行文件`);
else if (major > base) add('warn', 'Node', `${process.versions.node}，高于基线 ${base}；CI 和部署镜像跑的是 ${base}，交付前以 ${base} 复验`);
else add('ok', 'Node', `${process.versions.node}（基线 ${base}）`);

// node:sqlite：主库用它，内置模块，不需要原生依赖
try {
  const sqlite = await import('node:sqlite');
  if (typeof sqlite.DatabaseSync === 'function') add('ok', 'node:sqlite', '可用');
  else add('fail', 'node:sqlite', '模块在，但没有 DatabaseSync');
} catch (err) {
  add('fail', 'node:sqlite', `用不了：${String(err?.message || err).split('\n')[0]}`);
}

// pnpm：和 package.json 的 packageManager 一致；经 pnpm 启动时直接读它报的版本
const want = String(pkg.packageManager || '').replace(/^pnpm@/, '').split('+')[0];
const fromAgent = /\bpnpm\/(\d+\.\d+\.\d+)/.exec(process.env.npm_config_user_agent || '')?.[1];
let have = fromAgent;
if (!have) {
  const r = spawnSync('pnpm', ['--version'], { encoding: 'utf8', shell: process.platform === 'win32' });
  have = r.status === 0 ? r.stdout.trim() : '';
}
if (!want) add('warn', 'pnpm', 'package.json 没写 packageManager');
else if (!have) add('fail', 'pnpm', `找不到 pnpm（要 ${want}）；用 corepack 或安装对应版本，不要改用 npm 安装`);
else if (have !== want) add('fail', 'pnpm', `${have}，要 ${want}；检查 PATH 里先找到的是哪个 pnpm，不要改用 npm 安装`);
else add('ok', 'pnpm', have);

// 锁文件：只能有 pnpm-lock.yaml 一份
const otherLocks = ['', 'server/', 'web/'].flatMap((d) => ['package-lock.json', 'yarn.lock', 'npm-shrinkwrap.json'].map((f) => d + f)).filter((p) => existsSync(join(root, p)));
if (!existsSync(join(root, 'pnpm-lock.yaml'))) add('fail', '锁文件', '缺 pnpm-lock.yaml');
else if (otherLocks.length) add('fail', '锁文件', `多出别的锁：${otherLocks.join('、')}；先查明来源，保留 pnpm-lock.yaml`);
else add('ok', '锁文件', '只有 pnpm-lock.yaml');

// 依赖：根、server、web 都装了
const missing = ['node_modules', 'server/node_modules', 'web/node_modules'].filter((p) => !existsSync(join(root, p)));
if (missing.length) add('fail', '依赖', `没装：${missing.join('、')}；在仓库根跑 pnpm install --frozen-lockfile`);
else add('ok', '依赖', '根、server、web 都已安装');

// 数据目录（只报告）：开发、测试、预发、生产要分开
const dataDir = resolve(root, process.env.DATA_DIR || 'server/data');
if (!existsSync(dataDir)) add('info', '数据目录', `${process.env.DATA_DIR ? '按 DATA_DIR' : '缺省'}是 ${dataDir}，还不存在（首次启动时建）`);
else {
  let writable = true;
  try { accessSync(dataDir, constants.W_OK); } catch { writable = false; }
  add(writable ? 'info' : 'warn', '数据目录', `${dataDir}${writable ? '' : '，不可写'}；确认它不是别的实例或生产的目录`);
}

// 端口（只报告）：已有实例在听就保留它，副本换端口
const port = Number.parseInt(process.env.PORT || '9800', 10);
const inUse = await new Promise((done) => {
  const srv = createServer();
  srv.once('error', (err) => done(err.code === 'EADDRINUSE'));
  srv.listen(port, '127.0.0.1', () => srv.close(() => done(false)));
});
add('info', '端口', inUse ? `${port} 已有进程在听；保留它，副本用 PORT 换端口` : `${port} 空闲`);

// 浏览器回归（只报告）：Python Playwright，版本与 CI 一致
const py = pythonBin();
const pw = spawnSync(py, ['-c', 'from importlib.metadata import version; print(version("playwright"))'], { encoding: 'utf8' });
add('info', '浏览器回归', pw.status === 0 ? `${py} 装了 Playwright ${pw.stdout.trim()}（CI 用 1.57.0）` : `${py} 没装 Playwright（本机可选，一般交给 CI；装法见 README「快速开始」）`);

const fails = rows.filter((r) => r.level === 'fail').length;
const warns = rows.filter((r) => r.level === 'warn').length;
if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ ok: fails === 0, fails, warns, rows }, null, 2));
} else {
  const mark = { ok: '✓', warn: '⚠', fail: '✗', info: '·' };
  for (const r of rows) console.log(`${mark[r.level]} ${r.item}：${r.detail}`);
  console.log(`\n开工前自检：${rows.filter((r) => r.level === 'ok').length} 项通过，${warns} 项提醒，${fails} 项失败`);
}
process.exit(fails ? 1 : 0);
