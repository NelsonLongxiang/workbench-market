#!/usr/bin/env node
/** 弹窗逐个打开（Python Playwright/Chromium，CI browser-shell job）：web/src/cordis-shell/dialogs/ 里登记的每个弹窗都真的点开一次，
 *  看样子（按钮够不够大、关得掉、主按钮只有一个且看得见），有情节的接着点到办完。场景写在 scripts/dialog-scenes/，写法见 dialog-scenes-browser.py 开头。
 *  新登记一个弹窗就要有它的场景：<弹窗名>.json，或者 <弹窗名>-<哪一种>.json；缺了直接红。
 *  全新 DATA_DIR + 随机回环端口；假身份与合成口令；用完即删。跑完核一遍：合成的口令和凭据没进服务日志，也没进浏览器日志。 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { freePort } from './lib/free-port.mjs';
import { pythonBin } from './python-bin.mjs';

const names = (dir, ending) => readdirSync(dir).filter((f) => f.endsWith(ending)).map((f) => f.slice(0, -ending.length));
const scenes = names('scripts/dialog-scenes', '.json');
const unopened = names('web/src/cordis-shell/dialogs', '.dialog.ts').filter((d) => !scenes.some((s) => s === d || s.startsWith(d + '-')));
const orphans = names('scripts/dialog-scenes', '.py').filter((s) => !s.startsWith('_') && !scenes.includes(s));
if (unopened.length || orphans.length) {
  if (unopened.length) console.error('这些弹窗没有场景，没人打开过它们：' + unopened.join('、') + '。在 scripts/dialog-scenes/ 里各加一个 <弹窗名>.json');
  if (orphans.length) console.error('这些情节没有对应的场景：' + orphans.join('、'));
  process.exit(1);
}
if (!existsSync('web/dist/index.html')) { console.error('缺 web/dist：先 pnpm --filter web build'); process.exit(1); }

mkdirSync('tmp', { recursive: true });
const TMP = mkdtempSync(resolve('tmp/dialog-scenes-'));
for (const d of ['data', 'home', 'ext']) mkdirSync(join(TMP, d), { recursive: true });
const TOKEN = 'synthetic-dialog-scenes-admin', PERSON = 'session_id=fake-internal-admin-0001';
const secret = (what) => `synthetic-${what}-` + randomBytes(12).toString('hex');
const passwords = [secret('password'), secret('password')], entrySecret = secret('vault-entry-secret'), entryError = secret('vault-entry-error');

/** 给这个一次性实例种一点业务数据：一张卡片、它的数据视图（一张表、一个视图）、一个驾驶舱、一条凭据。种子失败就红，不对着空页面跑。 */
async function seed(base) {
  const post = async (path, body, person = false, method = 'POST') => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', ...(person ? { cookie: PERSON } : { 'x-admin-token': TOKEN, origin: base }) }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`种子 ${method} ${path} → ${r.status} ${(await r.text()).slice(0, 200)}`);
    return r.json().catch(() => null);
  };
  const card = String((await post('/api/workbenches', { name: '合成·卡片', url: 'http://127.0.0.1:9/', type: 'web', description: '用途·逐个打开弹窗' })).id);
  await post('/api/grants', { principal: 'user:root-admin', role: 'owner', scope: '*', reason: 'dialog scenes synthetic seed' });
  const bench = (await post('/api/bench-views', { workbench_id: Number(card) }, true)).bench.slug, at = '/api/bench-views/' + bench;
  await post(at + '/datasets/runs', { title: '合成运行', columns: [{ name: 'id', type: 'integer', label: '编号' }, { name: 'label', type: 'text', label: '结论' }], key: ['id'] }, true, 'PUT');
  await post(at + '/datasets/runs/rows?op=append', [{ id: 1, label: '通过' }, { id: 2, label: '未通过' }, { id: 3, label: '待核' }], true);
  await post(at + '/datasets/spare', { title: '合成·没人用的', columns: [{ name: 'id', type: 'integer' }], key: ['id'] }, true, 'PUT');
  await post(at + '/view', { base: 0, note: 'dialog scenes synthetic view', doc: { title: '合成数据视图', views: [{ key: 'detail', title: '合成明细', blocks: [{ type: 'table', title: '运行记录', query: { dataset: 'runs', sort: [{ col: 'id' }] }, span: 12 }] }] } }, true, 'PUT');
  const cockpit = String((await post('/api/cockpits', { name: '合成·驾驶舱', panels: [] })).id);
  await post('/api/vault/unlock', { password: 'synthetic-vault-master-for-dialogs-93' });
  await post('/api/vault/entries', { title: '合成·登录条目', username: 'shot-fixture', kind: 'login' });
  return { card, bench, cockpit };
}

let code = 1, server = null, logs = '', browser = '';
const canariesFile = join(TMP, 'canaries.json');
try {
  const port = await freePort(), base = `http://127.0.0.1:${port}`;
  const env = { ...process.env, NODE_ENV: 'test', PORT: String(port), DATA_DIR: join(TMP, 'data'), YGL_HOME: join(TMP, 'home'), ADMIN_TOKEN: TOKEN, REDIS_URL: '', MCP_GATEWAY: 'off', WM_CONTROL_PORT: '0',
    IDENTITY_SEAM_ROOT: resolve('.'), WM_EXTENSIONS_DIR: join(TMP, 'ext'), WM_BENCH_VIEWS: 'on', WM_VAULT_PATH: join(TMP, 'vault', 'default.json') };
  for (const k of ['WM_ODOO_URL', 'WM_ODOO_ORIGINS', 'DSH_VAULT_PASSWORD', 'DSH_VAULT_PASSWORD_FILE', 'WM_VAULT_HOST', 'WM_VAULT_SERVER_PASSWORD_ON_MAIN']) delete env[k];
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', pathToFileURL(resolve('scripts/identity-fake-preload.mjs')).href, 'server/src/index.ts'], { stdio: ['ignore', 'pipe', 'pipe'], env });
  for (const s of [server.stdout, server.stderr]) s.setEncoding('utf8').on('data', (c) => { logs += c; });
  const end = Date.now() + 40_000;
  for (;;) { try { if ((await fetch(base + '/api/health')).ok) break; } catch { /* 还没起来 */ } if (Date.now() > end) throw new Error('server not ready'); await new Promise((x) => setTimeout(x, 200)); }
  const cfg = join(TMP, 'config.json');
  writeFileSync(cfg, JSON.stringify({ base, ...(await seed(base)), admin_token: TOKEN, person_cookie: PERSON, canaries_file: canariesFile,
    password_change_canaries: passwords, vault_entry_secret: entrySecret, vault_entry_error: entryError }));
  const py = spawn(pythonBin(), ['-u', 'scripts/dialog-scenes-browser.py', cfg], { stdio: ['ignore', 'pipe', 'pipe'] });
  for (const s of [py.stdout, py.stderr]) s.setEncoding('utf8').on('data', (c) => { browser += c; process.stdout.write(c); });
  code = await new Promise((ok, bad) => { py.on('error', bad); py.on('close', ok); });
  const made = existsSync(canariesFile) ? JSON.parse(readFileSync(canariesFile, 'utf8')) : [];
  if ([...made, ...passwords, entrySecret, entryError].some((v) => logs.includes(v) || browser.includes(v))) { code = 1; console.error('✗ 合成的口令、凭据或失败标记进了服务或浏览器日志'); }
} catch (e) {
  console.error(String(e?.stack ?? e));
} finally {
  if (server) { const closed = new Promise((x) => server.once('close', x)); server.kill(); await closed; }
  if (code && logs) console.log(logs.slice(-1500));
  rmSync(TMP, { recursive: true, force: true });
}
process.exitCode = code ? 1 : 0;
