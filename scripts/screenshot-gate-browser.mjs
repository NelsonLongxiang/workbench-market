#!/usr/bin/env node
/** #1108 片 D 截图零差异门：换外壳前后同一组页面截图要逐像素一致，差了就让 CI 变红。
 *
 *  9 页 × 1440×900 与 390×844 两个视口，逐像素、阈值 0。基线不入库：每次在 CI 里从「换外壳前」的树上现生成，再和候选比。
 *  起实例的办法照 #1199 的 route-baseline-browser（全新合成实例、管理员身份、一张合成卡片、浏览器时钟钉住）。
 *  **临时**：只为 #1108 第一步换外壳存在，第一步各片合入后撤掉（见 lib/screenshot-gate.mjs 的 GATE_SUNSET）。
 *  只对**标明**换外壳的 PR 做完整比对：PR 标题带 [换外壳] 或 [shell-swap]（CI 经环境变量 PR_TITLE 传入，或 --title）；
 *  其它 PR 一律跳过，改了外壳相关文件时只打印提示，普通界面改动不受它挡。
 *
 *  用法：
 *    node scripts/screenshot-gate-browser.mjs capture --out <目录> [--root <仓库目录>]   在 <仓库目录>（默认当前）的 web/dist 上截一套
 *    node scripts/screenshot-gate-browser.mjs compare <基线目录> <候选目录> [--diff <目录>]   两套逐像素比，有差异退出码 1
 *    node scripts/screenshot-gate-browser.mjs selfcheck [--root <目录>] [--out <目录>]   同一构建连截两遍，必须逐像素相同，否则门不可靠
 *    node scripts/screenshot-gate-browser.mjs needed [--title <PR 标题>] [--files <文件>]   要不要比：打印 yes 或 no（CI 用它决定要不要准备基线树）
 *    node scripts/screenshot-gate-browser.mjs gate --base-root <换外壳前的树> --out <目录> [--title <PR 标题>] [--files <文件>] [--force]
 *        基线树连截两遍（确定性自检），候选截一遍，比；改动文件清单默认取 git diff --name-only HEAD^1 HEAD。需先在两棵树里 pnpm --filter web build。 */
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { freePort } from './lib/free-port.mjs';
import { pythonBin } from './python-bin.mjs';
import { GATE_SUNSET, MASKS, PAGES, VIEWPORTS, compareDirs, decideGate, imageName, validateMasks } from './lib/screenshot-gate.mjs';

const HERE = resolve(fileURLToPath(new URL('.', import.meta.url)));
const flag = (name) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined; };
/** 这个 PR 动了哪些文件：--files 给的清单，否则 CI 里合并提交相对第一个父提交（当时的 main 头）的差。 */
/** PR 标题：--title 优先，否则 CI 的环境变量 PR_TITLE（经 env 传，不在 run 里内联展开，免得标题里的字符被当成命令）。 */
const prTitle = () => flag('--title') ?? process.env.PR_TITLE ?? '';
const changedFiles = (root) => (flag('--files') ? readFileSync(flag('--files'), 'utf8').split('\n').map((s) => s.trim()).filter(Boolean) : execFileSync('git', ['-C', root, 'diff', '--name-only', 'HEAD^1', 'HEAD'], { encoding: 'utf8' }).split('\n').filter(Boolean));

/** 起一个全新的合成实例，在 root 的 web/dist 上截一套到 out。实例和数据目录用完即删。 */
/** #1108 U2：给合成实例种一层「业务数据」，让 market / work-items / use-entry 这三页截到的不是空态。
 *  台库读的是业务身份而不是管理口令（会答 bench_views_admin_token_denied），所以先用管理口令给合成管理员本身一份属主授予，
 *  再以 `session_id=`（假登录提供方的固定会话）调台库：一条台、一份数据集、三行。种子失败就让门失败，不静默截空页。
 *  **只对一次性合成实例**：下面的属主授予 scope 是 `*`，这段代码永远不许指着真实实例跑（它随 capture 起在临时目录的合成实例上）。 */
const PERSON_COOKIE = 'session_id=fake-internal-admin-0001'; // 假登录提供方的固定会话（只对一次性合成实例）
async function seedData(base, token, card) {
  const adminJson = { 'content-type': 'application/json', 'x-admin-token': token, 'sec-fetch-site': 'same-origin' };
  const personJson = { 'content-type': 'application/json', cookie: PERSON_COOKIE, 'sec-fetch-site': 'same-origin' };
  const call = async (url, init, what) => { const res = await fetch(url, init); if (!res.ok) throw new Error(`seed ${what} → ${res.status} ${(await res.text()).slice(0, 200)}`); return res.json().catch(() => null); };
  await call(base + '/api/grants', { method: 'POST', headers: adminJson, body: JSON.stringify({ principal: 'user:root-admin', role: 'owner', scope: '*', reason: 'screenshot gate synthetic seed' }) }, 'owner grant');
  const made = await call(base + '/api/bench-views', { method: 'POST', headers: personJson, body: JSON.stringify({ workbench_id: Number(card) }) }, 'bench');
  const bench = made?.bench?.slug;
  if (!bench) throw new Error('seed bench → 应答里没有 bench.slug');
  await call(base + '/api/bench-views/' + bench + '/datasets/runs', {
    method: 'PUT', headers: personJson,
    body: JSON.stringify({ title: '合成运行', columns: [{ name: 'id', type: 'integer' }, { name: 'label', type: 'text' }], key: ['id'] }),
  }, 'dataset');
  await call(base + '/api/bench-views/' + bench + '/datasets/runs/rows?op=append', {
    method: 'POST', headers: personJson,
    body: JSON.stringify([{ id: 1, label: '通过' }, { id: 2, label: '未通过' }, { id: 3, label: '待核' }]),
  }, 'rows');
  // #1108 F-JSON：存一份真正的数据视图描述（走 json-render 的同一条渲染链），两张视图：board（计数）在前、detail（明细表）在后，
  // 这样 /use/{card} 截到的是第一张、/use/{card}/detail 截到的是按 viewKey 选中的第二张，两页画面不同。
  await call(base + '/api/bench-views/' + bench + '/view', {
    method: 'PUT', headers: personJson,
    body: JSON.stringify({ base: 0, note: 'screenshot gate synthetic view', doc: { title: '合成数据视图', views: [
      { key: 'board', title: '合成总览', blocks: [{ type: 'stat', title: '运行条数', query: { dataset: 'runs', measures: [{ fn: 'count', as: 'n', label: '条数' }] }, value: 'n', unit: '条' }] },
      { key: 'detail', title: '合成明细', blocks: [{ type: 'table', title: '运行记录', query: { dataset: 'runs', sort: [{ col: 'id' }] }, column_labels: { id: '编号', label: '结论' }, span: 12 }] },
    ] } }),
  }, 'view');
  // #1370 评审 7491205653（必改 1）：巡检竞态——种子把台绑到卡片后，后台巡检（启动 +8s 那一次）或 check-all 会对
  // 「已绑台」的卡片 markSelfUp 写 last_checked_at；market 页脚在 checkedAt 出现时会多出「上次检测 …」前缀
  // （web/src/market-view.ts:111），截图落在写入前后就 3 跑 1 红（selfcheck rc=3）。这里把状态等到收敛：轮询卡片
  // 直到 last_checked_at 非空且连续两次读值相同（巡检一旦写过就不会再变——时钟已钉、巡检间隔缺省 0 不再巡），
  // 或 15 秒仍为空（巡检被对外断开挡住、永远不写）也认收敛。等待期不裁决任何像素。
  const settle = async () => {
    const list = await call(base + '/api/workbenches', { headers: adminJson }, 'workbench list');
    const row = (Array.isArray(list) ? list : []).find((w) => String(w.id) === String(card));
    return row?.last_checked_at ?? '';
  };
  const deadline = Date.now() + 15_000;
  let prev = await settle(), stable = 0;
  while (Date.now() < deadline) {
    if (prev !== '') { await new Promise((x) => setTimeout(x, 1200)); const now = await settle(); if (now === prev && now !== '') { stable = 2; break; } prev = now; }
    else { await new Promise((x) => setTimeout(x, 500)); prev = await settle(); }
  }
  if (stable !== 2 && prev !== '') throw new Error('seed settle → 卡片巡检状态 15 秒内未稳定（last_checked_at=' + prev + '）');
  console.log('  · 种子收敛：卡片 last_checked_at=' + (prev === '' ? '（空，巡检未写）' : prev));
}

export async function capture(root, out) {
  if (!existsSync(join(root, 'web/dist/index.html'))) throw new Error('缺 ' + join(root, 'web/dist') + '：先在那棵树里构建 web（pnpm --filter web build）');
  const bad = validateMasks(); if (bad.length) throw new Error('遮罩清单不合格：' + bad.join('；'));
  const tmp = resolve(join(HERE, '..', 'tmp'), `shot-gate-${process.pid}-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`);
  for (const d of ['data', 'home', 'ext']) mkdirSync(join(tmp, d), { recursive: true });
  const port = await freePort(), base = `http://127.0.0.1:${port}`, token = 'synthetic-shot-gate-admin';
  const env = { ...process.env, NODE_ENV: 'test', PORT: String(port), DATA_DIR: join(tmp, 'data'), YGL_HOME: join(tmp, 'home'), ADMIN_TOKEN: token, REDIS_URL: '', MCP_GATEWAY: 'off', WM_CONTROL_PORT: '0',
    IDENTITY_SEAM_ROOT: root, WM_EXTENSIONS_DIR: join(tmp, 'ext'), WM_BENCH_VIEWS: 'on' };
  for (const k of ['WM_ODOO_URL', 'WM_ODOO_ORIGINS']) delete env[k];
  const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', pathToFileURL(join(root, 'scripts/identity-fake-preload.mjs')).href, 'server/src/index.ts'], { cwd: root, stdio: ['ignore', 'ignore', 'pipe'], env });
  let serverErr = ''; server.stderr.on('data', (c) => (serverErr += c));
  let code = 1;
  try {
    const end = Date.now() + 40_000;
    for (;;) { try { if ((await fetch(base + '/api/health')).ok) break; } catch {} if (Date.now() > end) throw new Error('server not ready'); await new Promise((x) => setTimeout(x, 250)); }
    const r = await fetch(base + '/api/workbenches', { method: 'POST', headers: { 'content-type': 'application/json', 'x-admin-token': token, 'sec-fetch-site': 'same-origin' }, body: JSON.stringify({ name: '合成·截图卡片', url: 'http://127.0.0.1:9/', type: 'web' }) });
    if (!r.ok) throw new Error(`seed workbench → ${r.status} ${await r.text()}`);
    const card = String((await r.json()).id);
    await seedData(base, token, card);
    mkdirSync(out, { recursive: true });
    const cfg = join(tmp, 'config.json');
    writeFileSync(cfg, JSON.stringify({ base, card, admin_token: token, person_cookie: PERSON_COOKIE, out: resolve(out), pages: PAGES.map((p) => ({ ...p, names: Object.fromEntries(VIEWPORTS.map((v) => [v.id, imageName(p, v)])) })), viewports: VIEWPORTS, masks: MASKS }));
    const py = spawn(pythonBin(), [join(HERE, 'screenshot-gate-browser.py'), cfg], { stdio: 'inherit' });
    code = await new Promise((x, j) => { py.on('error', j); py.on('exit', x); });
  } finally {
    server.kill();
    await new Promise((x) => setTimeout(x, 400));
    if (code && serverErr) console.log(serverErr.slice(-1500));
    rmSync(tmp, { recursive: true, force: true });
  }
  if (code) throw new Error('截图没有截成（浏览器一侧退出码 ' + code + '）');
}

function report(rows, label) {
  let bad = 0;
  for (const r of rows) { if (r.ok) console.log('  ✓ ' + r.name); else { bad++; console.log(`  ✗ ${r.name}：${r.why}${r.diffFile ? '（差异图 ' + r.diffFile + '）' : ''}`); } }
  console.log(`\n${label}: ${rows.length - bad} 同 / ${bad} 差`);
  return bad;
}

/** 同一棵树连截两遍必须逐像素相同。不同就说明这组页面在这台机器上本身不稳定，门没法裁决：点名页面，拒绝裁决，不降阈值。 */
export async function selfcheck(root, outBase, shoot = capture) {
  const a = join(outBase, 'run-a'), b = join(outBase, 'run-b');
  await shoot(root, a); await shoot(root, b);
  const rows = compareDirs(a, b, join(outBase, 'unstable'));
  const bad = report(rows, 'screenshot-gate 确定性自检（同一构建两遍）');
  if (bad) console.log('  同一个构建截两遍就不一样：这几张不稳定，门不裁决。查清是哪一块在变（时间、随机、动画、字体加载），再在 scripts/lib/screenshot-gate.mjs 的 MASKS 里逐条加遮罩并写明原因；不要调阈值。');
  return bad === 0 ? 0 : 3;
}

/** shoot 只给单测换掉截图这一步（不起浏览器）；真跑时就是 capture。 */
export async function gate({ root, baseRoot, out, files, title = '', force, shoot = capture }) {
  const d = decideGate({ title, files, force });
  if (!d.run) { console.log('screenshot-gate（临时门：' + GATE_SUNSET + '）：' + d.why); return 0; }
  console.log('screenshot-gate（临时门：' + GATE_SUNSET + '）：' + d.why + '，做完整比对');
  const st = await selfcheck(baseRoot, join(out, 'baseline-selfcheck'), shoot);
  if (st) return st;
  const cand = join(out, 'candidate');
  await shoot(root, cand);
  const bad = report(compareDirs(join(out, 'baseline-selfcheck', 'run-a'), cand, join(out, 'diff')), 'screenshot-gate 换外壳前后');
  return bad ? 1 : 0;
}

const IS_MAIN = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (IS_MAIN) {
  const cmd = process.argv[2], root = resolve(flag('--root') ?? '.');
  let code = 1;
  try {
    if (cmd === 'capture') { await capture(root, resolve(flag('--out') ?? 'tmp/shot-gate/out')); code = 0; }
    else if (cmd === 'compare') { const [a, b] = process.argv.slice(3).filter((x) => !x.startsWith('--') && x !== flag('--diff')); code = report(compareDirs(resolve(a), resolve(b), flag('--diff') ? resolve(flag('--diff')) : undefined), 'screenshot-gate') ? 1 : 0; }
    else if (cmd === 'selfcheck') code = await selfcheck(root, resolve(flag('--out') ?? 'tmp/shot-gate/selfcheck'));
    else if (cmd === 'gate') {
      const baseRoot = flag('--base-root'); if (!baseRoot) throw new Error('gate 要 --base-root（换外壳前的树）');
      code = await gate({ root, baseRoot: resolve(baseRoot), out: resolve(flag('--out') ?? 'tmp/shot-gate/out'), files: changedFiles(root), title: prTitle(), force: process.argv.includes('--force') });
    } else if (cmd === 'needed') { console.log(decideGate({ title: prTitle(), files: changedFiles(root) }).run ? 'yes' : 'no'); code = 0; }
    else { console.error('用法：见文件头注释（capture | compare | selfcheck | needed | gate）'); code = 2; }
  } catch (e) { console.error(String(e?.stack ?? e)); }
  process.exit(code);
}
