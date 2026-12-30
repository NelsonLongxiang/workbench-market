/**
 * 登记了几个假节点的隔离市场，属主会话页那几条接口的对抗测试共用（node-sessions-test、session-files-test）。全是合成数据。
 *
 * nodeMarket(名字, 节点) → { start, close }。节点一行一个：[登记编号, 地址, active 或 disabled, 用谁的名片]。
 * start(目录名, 对外开没开, 另加的环境变量) 起一个，回：
 *   call(方法, 路径, { viewer, body, headers })  从浏览器来的一次请求；viewer 是登录的人，不给就是没带任何凭据的远程请求，头写 null 是不带这个头
 *   send(…)                                      同上，回原样的 Response，读字节、读头用
 *   cli(方法, 路径, body)                        本机命令行来的
 *   makeOwner(主体)                              让一个人临时当属主，回的是撤掉它的办法（授予只能往前走，撤了不能放回去）
 *   db、log、data                                它的库、标准输出、数据目录
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SESSIONS } from '../identity-fake-provider.mjs';
import { spawn } from '../owned-script-fixture.mjs';
import { freePort } from './free-port.mjs';
import { instanceStartError } from './self-probe-env.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const ADMIN = 'fixture-market-admin-only', VAULT = 'IsolatedVault!Node-Sessions-2026';
/** 不是从浏览器来的 */
export const LOCAL = { 'x-forwarded-for': null, origin: null, 'sec-fetch-site': null };

export function nodeMarket(name, peers) {
  /** 答的不是 JSON：断言照样有东西可比，看得出是哪一条不对 */
  const parsed = (text) => { try { return JSON.parse(text); } catch { return { notJson: text.slice(0, 200) }; } };
  const scratch = join(root, 'tmp', name);
  mkdirSync(scratch, { recursive: true });
  const work = mkdtempSync(join(scratch, 'run-')), running = [];

  async function start(label, outbound, more = {}) {
    const dir = join(work, label), port = await freePort(), base = 'http://127.0.0.1:' + port;
    for (const d of ['data', 'home', 'ext']) mkdirSync(join(dir, d), { recursive: true });
    const env = {};
    for (const k of ['PATH', 'SystemRoot', 'WINDIR', 'PATHEXT']) if (process.env[k]) env[k] = process.env[k];
    Object.assign(env, { HOME: join(dir, 'home'), TMPDIR: dir, TEMP: dir, TMP: dir, PORT: String(port), WM_CONTROL_PORT: '0', DATA_DIR: join(dir, 'data'), NODE_ENV: 'test', ADMIN_TOKEN: ADMIN,
      REDIS_URL: '', WM_OUTBOUND: outbound, WM_EXTENSIONS_DIR: join(dir, 'ext'), IDENTITY_SEAM_ROOT: root, DSH_VAULT_PASSWORD: VAULT, ...more });
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', pathToFileURL(join(root, 'scripts/identity-fake-preload.mjs')).href, 'src/index.ts'], { cwd: join(root, 'server'), env, stdio: ['ignore', 'pipe', 'pipe'] });
    const srv = { log: '', child, data: join(dir, 'data'), base };
    running.push(srv);
    for (const s of [child.stdout, child.stderr]) s.on('data', (c) => { srv.log += String(c); });
    srv.send = (method, path, { viewer, body, headers = {}, signal = AbortSignal.timeout(60_000) } = {}) => {
      const raw = body instanceof Uint8Array || Buffer.isBuffer(body);
      const h = { 'x-forwarded-for': '192.0.2.83', origin: base, 'sec-fetch-site': 'same-origin', ...(viewer ? { cookie: 'session_id=' + viewer } : {}), ...(body && !raw ? { 'content-type': 'application/json' } : {}), ...headers };
      for (const k of Object.keys(h)) if (h[k] === null) delete h[k];
      return fetch(base + path, { method, headers: h, body: raw ? body : body ? JSON.stringify(body) : undefined, signal, redirect: 'manual' });
    };
    srv.call = async (method, path, opts) => {
      const r = await srv.send(method, path, opts), text = await r.text();
      return { status: r.status, text, json: parsed(text), cache: r.headers.get('cache-control'), cookies: r.headers.getSetCookie() };
    };
    srv.cli = (method, path, body) => srv.call(method, path, { body, headers: LOCAL });
    srv.makeOwner = async (principal) => {
      const { id } = (await srv.cli('POST', '/api/grants', { principal, role: 'owner', scope: '*', reason: '合成：临时属主' })).json.grant;
      await srv.cli('POST', `/api/grants/${id}/submit`);
      assert.equal((await srv.cli('POST', `/api/grants/${id}/approve`)).status, 200);
      return async () => assert.equal((await srv.cli('POST', `/api/grants/${id}/revoke`, { reason: '合成：撤' })).status, 200);
    };
    let ready = false;
    for (const end = Date.now() + 35_000; !ready && Date.now() < end && child.exitCode === null;) {
      try { ready = (await fetch(base + '/api/health')).status === 200; } catch { await sleep(100); }
    }
    if (!ready) throw instanceStartError('隔离实例没起来', srv.log);
    srv.db = new DatabaseSync(join(srv.data, 'workbench-market.db'), { timeout: 5_000 });
    const now = new Date().toISOString();
    const add = srv.db.prepare("INSERT INTO a2a_peers (id, root_url, zone, name, status, key_fingerprint, public_key, registered_by, registered_at, updated_at) VALUES (?, ?, 'fixture', '各节点名片上的名字都一样', ?, ?, ?, 'cli', ?, ?)");
    for (const [id, address, status, card] of peers()) add.run(id, address, status, card.fp, card.publicKey, now, now);
    for (const v of [SESSIONS.admin, SESSIONS.alpha, SESSIONS.beta]) await srv.call('GET', '/api/auth/viewer', { viewer: v });
    return srv;
  }

  async function close() {
    for (const s of running) {
      s.db?.close();
      if (s.child.exitCode === null && s.child.signalCode === null) { s.child.kill('SIGTERM'); await once(s.child, 'exit'); }
    }
    rmSync(work, { recursive: true, maxRetries: 5, retryDelay: 100 });
  }
  return { start, close };
}
