#!/usr/bin/env node
/**
 * #266 §3.2 下载票据（页面侧自产台单文件）的对抗组：发行 / 验票 / 用尽 / 过期，以及与既有读守卫共存。
 *
 * 分两层：
 *  零、票的仓库（注入时钟，不起服务）：绑定四样、过期即拒、次数用尽、绑错不烧票、上限；
 *  一、真实服务器（隔离实例 + 合成身份）：POST /api/apps/:slug/files/:id/dl-ticket 签发 → 凭 ?dl= 下载
 *      → 用尽后再下被拒（登录门开启 401，关闭且读守卫强制时 403）→ 别的文件不认 → 匿名签不出票。
 *
 * 测试数据都是合成的，不访问任何外部系统。
 */
import { freePort } from './lib/free-port.mjs';
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { SESSIONS } from './identity-fake-provider.mjs';
import {
  AppDlTickets, APP_DL_TICKET_TTL_MS, APP_DL_TICKET_USES_DEFAULT, APP_DL_TICKET_USES_MAX,
  APP_DL_TICKETS_MAX,
} from '../server/src/app-dl-tickets.ts';

const ROOT = process.cwd();
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log('  ✓ ' + name); } else { fail++; console.log('  ✗ ' + name + (extra ? ' :: ' + extra : '')); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 零、票的仓库 ----------
console.log('零、票的仓库（注入时钟）');
{
  let now = 1_000_000;
  const store = new AppDlTickets(() => now);
  const bind = { slug: 'syn-a', appId: 7, appCreatedAt: '2026-01-01 00:00:00', fileId: 42 };

  const issued = store.issue(bind);
  ok('发票返回原文/编号/过期时刻', typeof issued.ticket === 'string' && /^dl-[0-9a-f]{8}$/.test(issued.ref) && issued.expiresAt === now + APP_DL_TICKET_TTL_MS, JSON.stringify(issued.ref));
  ok('票是 base64url 的 32 字节（43 字符）', /^[A-Za-z0-9_-]{43}$/.test(issued.ticket));

  ok('预校验不扣次数、拒绝不匹配的绑定', store.canTake(issued.ticket, bind) && store.canTake(issued.ticket, bind) && !store.canTake(issued.ticket, { ...bind, fileId: 43 }));
  const taken = store.take(issued.ticket, bind);
  ok('验票通过返回编号与已用次数', taken !== null && taken.ref === issued.ref && taken.uses === 1, JSON.stringify(taken));

  ok('绑错台的不认', store.take(issued.ticket, { ...bind, appId: 8 }) === null);
  ok('绑错文件的不认', store.take(issued.ticket, { ...bind, fileId: 43 }) === null);
  ok('绑错建台时刻（同名台重建）的不认', store.take(issued.ticket, { ...bind, appCreatedAt: '2026-02-02 00:00:00' }) === null);
  ok('绑错 slug 的不认', store.take(issued.ticket, { ...bind, slug: 'syn-b' }) === null);
  ok('绑错不烧票：改对了还能用', store.take(issued.ticket, bind) !== null);

  // 用尽
  const few = store.issue({ ...bind, maxUses: 3 });
  ok('限次 3：第一次', store.take(few.ticket, bind)?.uses === 1);
  ok('限次 3：第二次（断点续传/重试）', store.take(few.ticket, bind)?.uses === 2);
  ok('限次 3：第三次用完', store.take(few.ticket, bind)?.uses === 3);
  ok('用尽之后不能预校验或扣次', !store.canTake(few.ticket, bind) && store.take(few.ticket, bind) === null);

  // 过期
  const old = store.issue(bind);
  now += APP_DL_TICKET_TTL_MS + 1;
  ok('过期票不能预校验或扣次', !store.canTake(old.ticket, bind) && store.take(old.ticket, bind) === null);

  // 次数与形状
  let threw = null;
  try { store.issue({ ...bind, maxUses: APP_DL_TICKET_USES_MAX + 1 }); } catch (e) { threw = e; }
  ok('次数超上限按 400 拒', threw !== null && threw.status === 400);
  threw = null;
  try { store.issue({ ...bind, maxUses: 0 }); } catch (e) { threw = e; }
  ok('次数 0 按 400 拒', threw !== null && threw.status === 400);
  ok('编造的票不认（形状不对）', store.take('x'.repeat(43), bind) === null && store.take('short', bind) === null && store.take(undefined, bind) === null);
  ok('缺省次数就是声明的缺省值', (() => { const s = new AppDlTickets(() => 0); const t = s.issue({ ...bind }); const r = s.take(t.ticket, bind); return r !== null && r.maxUses === APP_DL_TICKET_USES_DEFAULT; })());

  // 上限
  const cap = new AppDlTickets(() => 0);
  for (let i = 0; i < APP_DL_TICKETS_MAX; i++) cap.issue({ ...bind, fileId: i + 1 });
  threw = null;
  try { cap.issue({ ...bind, fileId: 999_999 }); } catch (e) { threw = e; }
  ok('全局上限满了按 503 拒', threw !== null && threw.status === 503);

  // drop
  const d = new AppDlTickets(() => 0);
  const dt = d.issue(bind);
  d.drop(dt.ticket);
  ok('作废之后拿不到', d.take(dt.ticket, bind) === null);
}

// ---------- 一、真实服务器 ----------
const gate = process.argv.includes('--login-gate') ? 'enforce' : 'off';
const readMode = process.argv.includes('--warn') ? 'warn' : 'enforce';
const denied = gate === 'enforce' ? 401 : 403;
const port = await freePort();
const TMP = join(ROOT, 'tmp', 'app-dl-ticket', gate + '-' + readMode + '-' + process.pid);
for (const d of ['data', 'home', 'ext']) mkdirSync(join(TMP, d), { recursive: true });
const ADMIN = 'synthetic-dl-ticket-admin';
const env = {
  ...process.env, PORT: String(port), DATA_DIR: join(TMP, 'data'), HOME: join(TMP, 'home'),
  NODE_ENV: 'test', ADMIN_TOKEN: ADMIN, IDENTITY_SEAM_ROOT: ROOT,
  WM_EXTENSIONS_DIR: join(TMP, 'ext'), MCP_GATEWAY: gate === 'enforce' ? 'on' : 'off',
  WM_OUTBOUND: 'off', WM_LOGIN_GATE: gate, WM_APP_DATA_READ: readMode,
};
for (const k of ['WM_ODOO_URL', 'WM_ODOO_ORIGINS', 'YGL_HOME']) delete env[k];
const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', pathToFileURL(join(ROOT, 'scripts', 'identity-fake-preload.mjs')).href, 'server/src/index.ts'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let out = ''; child.stdout.on('data', (c) => (out += c)); child.stderr.on('data', (c) => (out += c));
const base = 'http://127.0.0.1:' + port;

const stop = async () => { try { child.kill(); } catch {} await sleep(300); try { rmSync(TMP, { recursive: true, force: true }); } catch {} };
let ready = false;
for (let i = 0; i < 200; i++) {
  if (child.exitCode !== null) break;
  try { if ((await fetch(base + '/api/health')).ok) { ready = true; break; } } catch {}
  await sleep(150);
}
if (!ready) { console.log('  ✗ 服务器没起来 :: ' + out.slice(-400)); await stop(); process.exit(1); }

/** 浏览器请求：带 Origin（browserMarked 认这个），否则本机直连会被 cliOk 放行，票的路就走不到 */
const BROWSE = { origin: 'http://127.0.0.1:9' };
const getBrowse = (url, extra = {}, method = 'GET') => fetch(url, { method, headers: { ...BROWSE, ...extra } });
const call = async (method, path, { body, session, admin } = {}) => {
  const h = { 'content-type': 'application/json' };
  if (session) { h.cookie = 'session_id=' + session; h['sec-fetch-site'] = 'same-origin'; }
  if (admin) h['x-admin-token'] = ADMIN;
  if (!admin) Object.assign(h, BROWSE);
  const r = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  let json = null; try { json = await r.json(); } catch {}
  return { status: r.status, json, headers: r.headers };
};

console.log('一、真实服务器（隔离实例 + 合成身份）');
try {
  // 造一张台 + 一份文件（直接写库：没有对外的建台建文件捷径时，种子按既有 smoke 的做法）
  const db = new DatabaseSync(join(TMP, 'data', 'workbench-market.db'));
  db.exec("INSERT INTO apps (slug, title, description, created_by, status) VALUES ('syn-dl', '下载票台', '用途', 'synthetic', 'published')");
  const appId = Number(db.prepare("SELECT id FROM apps WHERE slug = 'syn-dl'").get().id);
  const appCreated = String(db.prepare('SELECT created_at FROM apps WHERE id = ?').get(appId).created_at);
  const fileDir = join(TMP, 'data', 'uploads', 'syn-dl');
  mkdirSync(fileDir, { recursive: true });
  const CANARY = 'CANARY-DL-TICKET-1';
  writeFileSync(join(fileDir, 'f1.txt'), CANARY);
  db.prepare("INSERT INTO app_files (app_slug, original_name, storage_path, mime, size, created_by) VALUES ('syn-dl', 'f1.txt', 'uploads/syn-dl/f1.txt', 'text/plain', ?, 'synthetic')").run(Buffer.byteLength(CANARY));
  const fileId = Number(db.prepare("SELECT id FROM app_files WHERE app_slug = 'syn-dl'").get().id);
  db.close();

  const ADM = { admin: true };
  const issued = await call('POST', `/api/apps/syn-dl/files/${fileId}/dl-ticket`, { ...ADM, body: {} });
  ok('管理员签票 → 200 且带票与下载地址', issued.status === 200 && typeof issued.json?.ticket === 'string' && String(issued.json?.url).includes('?dl='), JSON.stringify(issued.json).slice(0, 160));
  ok('签票响应不进缓存', String(issued.headers.get('cache-control') ?? '').includes('no-store'));
  const ticket = issued.json?.ticket;

  const dl = await getBrowse(base + `/api/apps/syn-dl/files/${fileId}?dl=${ticket}`);
  const body = await dl.text();
  ok('凭票下载 → 200 且内容逐字一致', dl.status === 200 && body === CANARY, dl.status + ' len=' + body.length + ' body=' + JSON.stringify(body.slice(0, 40)));
  ok('凭票下载沿用下载防线（nosniff/no-store/no-referrer）', dl.headers.get('x-content-type-options') === 'nosniff' && String(dl.headers.get('cache-control')).includes('no-store') && dl.headers.get('referrer-policy') === 'no-referrer');

  const again = await getBrowse(base + `/api/apps/syn-dl/files/${fileId}?dl=${ticket}`);
  ok('同一张票再下（浏览器重试/续传）仍然可用', again.status === 200);

  // 用尽：签一张 1 次的
  const one = await call('POST', `/api/apps/syn-dl/files/${fileId}/dl-ticket`, { ...ADM, body: { max_uses: 1 } });
  const oneTicket = one.json?.ticket;
  const first = await getBrowse(base + `/api/apps/syn-dl/files/${fileId}?dl=${oneTicket}`);
  const second = await getBrowse(base + `/api/apps/syn-dl/files/${fileId}?dl=${oneTicket}`);
  ok('一次性票：第一次 200、用尽后再下 被拒', first.status === 200 && second.status === denied, first.status + '/' + second.status);

  // 别的文件/别的台不认
  writeFileSync(join(fileDir, 'f2.txt'), 'CANARY-DL-TICKET-2');
  const db2 = new DatabaseSync(join(TMP, 'data', 'workbench-market.db'));
  db2.prepare("INSERT INTO app_files (app_slug, original_name, storage_path, mime, size, created_by) VALUES ('syn-dl', 'f2.txt', 'uploads/syn-dl/f2.txt', 'text/plain', ?, 'synthetic')").run(17);
  const fileId2 = Number(db2.prepare("SELECT id FROM app_files WHERE original_name = 'f2.txt'").get().id);
  db2.close();
  const cross = await getBrowse(base + `/api/apps/syn-dl/files/${fileId2}?dl=${ticket}`);
  ok('同一张票拿去下别的文件 → 被拒', cross.status === denied);

  // 编造的票
  const forged = await getBrowse(base + `/api/apps/syn-dl/files/${fileId}?dl=${'A'.repeat(43)}`);
  ok('编造的票 → 被拒', forged.status === denied);

  if (gate === 'enforce') {
    const target = `/api/apps/syn-dl/files/${fileId}`;
    const p = await call('POST', target + '/dl-ticket', { admin: true, body: { max_uses: 1 } });
    const dl = base + target + '?dl=' + p.json?.ticket;
    const wrongMethod = await getBrowse(dl, {}, 'POST');
    ok('登录门开启时下载票不能用于 POST', wrongMethod.status === 401, String(wrongMethod.status));
    const batch = await Promise.all([getBrowse(dl), getBrowse(dl)]);
    const status = batch.map((r) => r.status).sort();
    ok('同一张单次票的并发 GET 只放行一次', status[0] === 200 && [401, 403].includes(status[1]), status.join('/'));
    const headTicket = await call('POST', target + '/dl-ticket', { admin: true, body: { max_uses: 1 } });
    const headUrl = base + target + '?dl=' + headTicket.json?.ticket;
    const head = await getBrowse(headUrl, {}, 'HEAD');
    ok('HEAD 按下载路由计一次', head.status === 200 && (await getBrowse(headUrl)).status === 401);
  }

  // 没有读权时签不出票
  const anon = await call('POST', `/api/apps/syn-dl/files/${fileId}/dl-ticket`, { body: {} });
  ok('匿名签票被拒', anon.status === denied, String(anon.status));

  // 与既有守卫共存：不带票、不带凭据的下载仍然被拒；管理口令仍能直接下
  const plain = await getBrowse(base + `/api/apps/syn-dl/files/${fileId}`);
  ok('不带票不带凭据的下载仍然被拒', plain.status === denied);
  const adm = await fetch(base + `/api/apps/syn-dl/files/${fileId}`, { headers: { origin: base, 'x-admin-token': ADMIN } });
  ok('管理口令直接下照旧 200（既有路径不变）', adm.status === 200, 'status=' + adm.status);
} finally {
  await stop();
}

console.log(`app-dl-ticket: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
