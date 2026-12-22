#!/usr/bin/env node
// ci-suite: identity
/**
 * 认证中心（OIDC 依赖方）登录的对抗组（安全面）。真实的 server/src/index.ts，认证中心换成本机起的假提供方（oidc-fake.mjs），
 * 客户端密钥预先放进临时凭据库，服务端用合成的主密码打开。只在 127.0.0.1 上，不访问任何真实的外部系统。
 * 请求都带反代转发头，按远程浏览器算；浏览器的 cookie 按主机分开存，和真浏览器一样。
 *
 * 每一例是一个谓词对：拒绝的那一头，加上合法对照，两头都对才算过。
 *
 *   node scripts/oidc-login-smoke.mjs              测本仓库
 *   node scripts/oidc-login-smoke.mjs --root DIR   测另一棵目录树（变异测试用）
 */
import { createServer } from 'node:net';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { spawn } from './owned-script-fixture.mjs';
import { CLIENT, PEOPLE, startFakeOidc } from './oidc-fake.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = process.argv.indexOf('--root');
const ROOT = resolve(arg >= 0 ? process.argv[arg + 1] : join(HERE, '..'));
const OUT = join(HERE, '..', 'tmp', `oidc-login-${process.pid}-${Date.now().toString(36)}`);
const ADMIN_TOKEN = 'synthetic-oidc-login-admin';
const MASTER = 'Synthetic-Vault-Master-2026!oidc-login';
const admin = { 'x-admin-token': ADMIN_TOKEN };

let pass = 0, fail = 0;
const check = (ok, label, detail = '') => { if (ok) pass++; else fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${ok || !detail ? '' : `（${detail}）`}`); };
const show = (o) => JSON.stringify(o);

async function freePort() {
  const probe = createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const { port } = probe.address();
  await new Promise((r) => probe.close(r));
  return port;
}

/** 临时凭据库：要放客户端密钥时放一条（username 是客户端标识，password 是密钥） */
async function makeVault(file, secret) {
  const { openVault } = await import(pathToFileURL(join(ROOT, 'server/src/vault/store.ts')).href);
  const store = await openVault({ masterPassword: MASTER, path: file });
  if (secret !== undefined) await store.add({ title: 'oidc-login', kind: 'login', username: CLIENT.id, password: secret });
  await store.lock();
}

const running = [];
function spawnServer(name, env) {
  const full = {};
  for (const k of ['SystemRoot', 'WINDIR', 'PATH', 'PATHEXT', 'TEMP', 'TMP']) if (process.env[k]) full[k] = process.env[k];
  Object.assign(full, env);
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/index.ts'], { cwd: join(ROOT, 'server'), env: full, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => { log += String(d); });
  child.stderr.on('data', (d) => { log += String(d); });
  const stop = async () => { child.kill('SIGTERM'); await new Promise((r) => { if (child.exitCode !== null) r(); else { child.once('exit', r); setTimeout(r, 3000); } }); };
  return { child, stop, log: () => log };
}

async function dirs(name, secret) {
  const data = join(OUT, name, 'data'), home = join(OUT, name, 'home'), vault = join(OUT, name, 'vault', 'default.json');
  mkdirSync(data, { recursive: true }); mkdirSync(home, { recursive: true }); mkdirSync(dirname(vault), { recursive: true });
  await makeVault(vault, secret);
  return { data, home, vault };
}

async function boot(name, extraEnv = {}, { secret, port, publicHost = '127.0.0.1' } = {}) {
  port = port ?? await freePort();
  const d = await dirs(name, secret);
  const env = {
    HOME: d.home, PORT: String(port), WM_CONTROL_PORT: '0', DATA_DIR: d.data, NODE_ENV: 'test', ADMIN_TOKEN, REDIS_URL: '',
    MARKET_PUBLIC_URL: `http://${publicHost}:${port}`, WM_VAULT_PATH: d.vault, DSH_VAULT_PASSWORD: MASTER, ...extraEnv,
  };
  for (const [k, v] of Object.entries(env)) if (v === null) delete env[k];
  const proc = spawnServer(name, env);
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 40000;
  let ready = false;
  while (!ready && Date.now() < deadline && proc.child.exitCode === null) {
    try { ready = (await fetch(`${base}/api/health`)).status === 200; } catch { /* 还没起来 */ }
    if (!ready) await new Promise((r) => setTimeout(r, 200));
  }
  if (!ready) { await proc.stop(); throw new Error(`隔离实例 ${name} 没起来：${proc.log().trim().split('\n').slice(-4).join(' | ') || '没有输出'}`); }
  const srv = { name, base, port, stop: proc.stop, log: proc.log };
  running.push(srv);
  return srv;
}

/** 配置不对就该拒绝启动：等它自己退出，交回退出码和输出；二十秒还活着就是起来了（不该） */
async function bootRefused(name, extraEnv) {
  const port = await freePort();
  const d = await dirs(name);
  const proc = spawnServer(name, { HOME: d.home, PORT: String(port), WM_CONTROL_PORT: '0', DATA_DIR: d.data, NODE_ENV: 'test', ADMIN_TOKEN, REDIS_URL: '', MARKET_PUBLIC_URL: `http://127.0.0.1:${port}`, ...extraEnv });
  const exited = await new Promise((r) => { if (proc.child.exitCode !== null) r(true); proc.child.once('exit', () => r(true)); setTimeout(() => r(false), 20000); });
  if (!exited) await proc.stop();
  return { exited, code: proc.child.exitCode, log: proc.log() };
}

let ipSeq = 10;
/** 一个浏览器：cookie 按主机分开存。请求不跟随跳转 */
function browser() {
  const jars = new Map();
  const ip = `192.0.2.${(ipSeq++ % 240) + 10}`;
  async function req(method, url, { headers = {}, body } = {}) {
    const u = new URL(url), jar = jars.get(u.host) ?? new Map(); jars.set(u.host, jar);
    const h = { 'x-forwarded-for': ip, ...headers };
    if (jar.size) h.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    if (body !== undefined) h['content-type'] = 'application/json';
    try {
      const res = await fetch(url, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(20000) });
      for (const line of res.headers.getSetCookie()) {
        const [pair, ...attrs] = line.split(';');
        const i = pair.indexOf('='); const k = pair.slice(0, i).trim(), v = pair.slice(i + 1).trim();
        const gone = attrs.some((a) => /^\s*max-age=0/i.test(a) || /^\s*expires=thu, 01 jan 1970/i.test(a)) || v === '';
        if (gone) jar.delete(k); else jar.set(k, v);
      }
      const text = await res.text();
      let json = null; try { json = JSON.parse(text); } catch { /* 不是 JSON */ }
      const loc = res.headers.get('location');
      return { status: res.status, location: loc ? new URL(loc, url).href : '', text, json };
    } catch (e) { return { status: 0, location: '', text: String(e?.name ?? e), json: null }; }
  }
  return { req, has: (host, name) => jars.get(host)?.has(name) ?? false };
}

/** 走一遍认证中心登录：发起 → 假认证中心授权页 → 回调。site 是发起的站点（缺省本机 IP） */
async function oidcLogin(b, srv, fake, person, change = 'ok', { site = srv.base, next = '/work-items' } = {}) {
  fake.as(person, change);
  const start = await b.req('GET', `${site}/login/oidc?next=${encodeURIComponent(next)}`);
  if (start.status !== 302 || !start.location.startsWith(fake.url)) return { start };
  const auth = await fetch(start.location, { redirect: 'manual' });
  const callback = auth.headers.get('location') ?? '';
  const cb = callback ? await b.req('GET', callback) : null;
  return { start, callback, cb };
}
const host = (srv) => new URL(srv.base).host;
const whoami = async (b, base) => { const r = await b.req('GET', `${base}/api/auth/viewer`); return { status: r.status, sub: r.json?.viewer?.sub ?? null }; };
const bind = (srv, person, principal) => browser().req('POST', `${srv.base}/api/principals/bind`, { headers: admin, body: { provider: 'oidc', external_id: `${PEOPLE[person].tenant_key}:${PEOPLE[person].union_id}`, principal, create: true, reason: '合成' } });

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const fake = await startFakeOidc();
try {
  const open = await boot('open', fake.env);

  // ---------- 一、能登录的样子 ----------
  {
    const b = browser();
    const r = await oidcLogin(b, open, fake, 'bob');
    const pending = (await browser().req('GET', `${open.base}/api/principals/pending`, { headers: admin })).json?.pending ?? [];
    const listed = pending.find((p) => p.provider === 'oidc' && p.external_id === `${PEOPLE.bob.tenant_key}:${PEOPLE.bob.union_id}`);
    check(r.cb?.status === 403 && !b.has(host(open), 'wm_session') && listed?.display_name === PEOPLE.bob.name,
      '还没对到主体的人（bob）：停在「等管理员开通」（403），不发会话，按 tenant_key:union_id 列进待对接清单', show({ cb: r.cb?.status, listed }));
  }
  {
    const pendingName = async (person) => ((await browser().req('GET', `${open.base}/api/principals/pending`, { headers: admin })).json?.pending ?? [])
      .find((p) => p.provider === 'oidc' && p.external_id === `${PEOPLE[person].tenant_key}:${PEOPLE[person].union_id}`);
    const d = await oidcLogin(browser(), open, fake, 'dave', 'no-name');
    const dave = await pendingName('dave');
    const f = await oidcLogin(browser(), open, fake, 'frank', 'no-name-other-sub');
    const frank = await pendingName('frank');
    check(d.cb?.status === 403 && dave?.display_name === PEOPLE.dave.name && f.cb?.status === 403 && frank && !frank.display_name,
      'ID 令牌里没有名字：去 userinfo 取显示名进待对接清单；userinfo 的 sub 对不上就不用它的名字（照常按 ID 令牌认人）', show({ dave: dave?.display_name, frank: frank?.display_name }));
  }
  {
    const bound = await bind(open, 'alice', 'user:alice');
    const b = browser();
    const r = await oidcLogin(b, open, fake, 'alice');
    const me = await whoami(b, open.base);
    const a = fake.seen.authorize.at(-1), t = fake.seen.token.at(-1);
    check(bound.status === 200 && r.cb?.status === 302 && r.cb.location.endsWith('/work-items') && b.has(host(open), 'wm_session') && me.sub === 'user:alice',
      '绑过的人（alice）：登录后回到 next，发市场会话，认出来是 user:alice', show({ bind: bound.status, cb: r.cb?.status, me }));
    check(a?.code_challenge_method === 'S256' && /^[A-Za-z0-9_-]{43}$/.test(a?.code_challenge ?? '') && a?.nonce && a?.scope === 'openid profile email' && /^[A-Za-z0-9_-]{43}$/.test(t?.code_verifier ?? '') && t?.auth === '',
      'PKCE：发起带 S256 的 code_challenge 和 nonce，换令牌带 code_verifier（假认证中心逐字核过才发令牌）；没配密钥按公开客户端，不带 Basic 头', show({ a, t }));
  }
  for (const [change, label] of [['es256', 'ES256 签名'], ['userinfo-only', 'ID 令牌里没有人员标识，去 userinfo 取（sub 一致）'], ['multi-aud-azp', '多个受众、azp 是本客户端']]) {
    const b = browser();
    const r = await oidcLogin(b, open, fake, 'alice', change);
    check(r.cb?.status === 302 && b.has(host(open), 'wm_session'), `合格的另一种令牌：${label}，照常登录`, show({ cb: r.cb?.status, text: r.cb?.text?.slice(0, 80) }));
  }

  // ---------- 二、验不过的令牌：一律不发会话 ----------
  const bad = [
    ['tamper', '签名之后改了声明（把人换成 bob）'],
    ['alg-none', 'alg 是 none、没有签名'],
    ['hs256', 'HS256（拿客户端密钥当对称钥签）'],
    ['unknown-kid', 'JWKS 里没有的钥匙签的'],
    ['crit', '头里带 crit'],
    ['wrong-aud', '受众不是本客户端'],
    ['multi-aud-no-azp', '多个受众、没有 azp'],
    ['wrong-iss', 'iss 不是配置的认证中心'],
    ['expired', '已经过期'],
    ['old-iat', '一小时前签发（超过十分钟）'],
    ['future-iat', '签发时间在一小时后'],
    ['wrong-nonce', 'nonce 对不上'],
    ['no-nonce', '没有 nonce'],
    ['bad-union', 'union_id 形状不对'],
    ['userinfo-other-sub', 'userinfo 的 sub 和 ID 令牌不一致'],
  ];
  for (const [change, label] of bad) {
    const b = browser();
    const r = await oidcLogin(b, open, fake, 'alice', change);
    const c = browser();
    const ok = await oidcLogin(c, open, fake, 'alice', 'ok');
    check(r.cb?.status === 502 && !b.has(host(open), 'wm_session') && ok.cb?.status === 302 && c.has(host(open), 'wm_session'),
      `验不过：${label} → 502、不发会话；对照：合格令牌照常`, show({ bad: r.cb?.status, ok: ok.cb?.status }));
  }

  // ---------- 三、租户：只认本组织 ----------
  {
    const b = browser();
    const r = await oidcLogin(b, open, fake, 'eve');
    await bind(open, 'eve', 'user:eve-bound');
    const b2 = browser();
    const again = await oidcLogin(b2, open, fake, 'eve');
    const pendingEve = ((await browser().req('GET', `${open.base}/api/principals/pending`, { headers: admin })).json?.pending ?? []).some((p) => p.external_id === `${PEOPLE.eve.tenant_key}:${PEOPLE.eve.union_id}`);
    const c = browser(); const ok = await oidcLogin(c, open, fake, 'alice');
    check(r.cb?.status === 403 && again.cb?.status === 403 && !b.has(host(open), 'wm_session') && !b2.has(host(open), 'wm_session') && pendingEve && ok.cb?.status === 302,
      '别的租户的人：哪怕身份被绑过也拿不到会话（403），只进待对接清单；对照：本租户的人照常', show({ first: r.cb?.status, bound: again.cb?.status, pendingEve, own: ok.cb?.status }));
  }

  // ---------- 四、回调与客户端认证 ----------
  {
    const b = browser();
    const r = await oidcLogin(b, open, fake, 'alice');
    const replay = await b.req('GET', r.callback);
    const stranger = await browser().req('GET', r.callback);
    check(r.cb?.status === 302 && replay.status === 400 && stranger.status === 400,
      '回调只认一次：同一个回调再来一次 400；别的浏览器（没有这次登录的浏览器半边）拿着回调地址也是 400', show({ first: r.cb?.status, replay: replay.status, stranger: stranger.status }));
  }
  {
    const conf = await boot('confidential', { ...fake.env, WM_OIDC_VAULT_ENTRY: 'oidc-login' }, { secret: CLIENT.secret });
    const wrong = await boot('wrong-secret', { ...fake.env, WM_OIDC_VAULT_ENTRY: 'oidc-login' }, { secret: 'not-the-client-secret' });
    const missing = await boot('no-entry', { ...fake.env, WM_OIDC_VAULT_ENTRY: 'oidc-login' });
    await bind(conf, 'alice', 'user:alice'); await bind(wrong, 'alice', 'user:alice'); await bind(missing, 'alice', 'user:alice');
    const b = browser(); const r = await oidcLogin(b, conf, fake, 'alice');
    const usedBasic = fake.seen.token.at(-1)?.auth === 'Basic';
    const w = browser(); const rw = await oidcLogin(w, wrong, fake, 'alice');
    const m = browser(); const rm = await oidcLogin(m, missing, fake, 'alice');
    check(r.cb?.status === 302 && b.has(host(conf), 'wm_session') && usedBasic && rw.cb?.status === 502 && !w.has(host(wrong), 'wm_session') && rm.start?.status === 503 && !rm.start.location && !m.has(host(missing), 'wm_session'),
      '配了客户端密钥：按 Basic 头发，对了照常登录；密钥不对回调 502，凭据库里没有这一条发起就 503、不跳去认证中心，都不发会话', show({ ok: r.cb?.status, usedBasic, wrong: rw.cb?.status, missing: rm.start?.status }));
    await conf.stop(); await wrong.stop(); await missing.stop();
  }

  // ---------- 五、回调站点 ----------
  {
    const port = await freePort();
    const site = `http://localhost:${port}`;
    const hop = await boot('hop', { ...fake.env, WM_OIDC_CALLBACK_ORIGIN: site }, { port, publicHost: 'localhost' });
    await bind(hop, 'alice', 'user:alice');
    const b = browser();
    const first = await b.req('GET', `${hop.base}/login/oidc?next=${encodeURIComponent('/work-items')}`);
    const expected = `${site}/login/oidc?next=%2Fwork-items&hop=1`;
    const loop = await browser().req('GET', `${hop.base}/login/oidc?next=%2F&hop=1`);
    const r = await oidcLogin(b, hop, fake, 'alice', 'ok', { site });
    const redirectUri = fake.seen.authorize.at(-1)?.redirect_uri;
    check(first.status === 302 && first.location === expected && !b.has(host(hop), 'wm_login_state') && loop.status === 400,
      '声明了回调站点、从别的站点发起：先送到声明的站点再发起（这边不种 state 的 cookie）；到了还对不上（带 hop）就停在 400，不来回跳', show({ first: first.status, location: first.location, loop: loop.status }));
    check(r.cb?.status === 302 && redirectUri === `${site}/login/oidc/callback` && b.has(new URL(site).host, 'wm_session') && !b.has(host(hop), 'wm_session'),
      '在声明的站点发起：回调地址就是那个站点，会话 cookie 落在那个站点', show({ cb: r.cb?.status, redirectUri }));
    await hop.stop();
  }
  {
    const evil = await boot('untrusted-origin', { ...fake.env, WM_OIDC_CALLBACK_ORIGIN: 'https://wm-untrusted.example.test' });
    const before = fake.seen.authorize.length;
    const r = await browser().req('GET', `${evil.base}/login/oidc?next=%2F`);
    const ownSite = await browser().req('GET', `${open.base}/login/oidc?next=%2F`);
    check(r.status === 503 && !r.location && fake.seen.authorize.length === before && ownSite.status === 302,
      '声明的回调站点不在受信的站点里（MARKET_PUBLIC_URL、MARKET_ALIAS_URLS）：这种登录方式不可用（503），不跳去认证中心；对照：没声明的照常', show({ evil: r.status, open: ownSite.status }));
    await evil.stop();
  }

  // ---------- 六、部署配置 ----------
  {
    const off = await boot('off', {});
    const r = await browser().req('GET', `${off.base}/login/oidc?next=%2F`);
    const cb = await browser().req('GET', `${off.base}/login/oidc/callback?state=${randomBytes(32).toString('base64url')}&code=x`);
    const offPage = await browser().req('GET', `${off.base}/login`, { headers: { accept: 'text/html' } });
    const onPage = await browser().req('GET', `${open.base}/login`, { headers: { accept: 'text/html' } });
    check(r.status === 404 && cb.status === 400 && !offPage.text.includes('/login/oidc') && onPage.text.includes('/login/oidc') && onPage.text.includes('用认证中心登录'),
      '没打开：发起 404、回调 400，登录页上没有这个按钮；对照：打开了的登录页上有「用认证中心登录」', show({ start: r.status, cb: cb.status }));
    await off.stop();
  }
  for (const [label, env, word] of [
    ['打开了但没配 issuer、客户端、租户', { WM_OIDC_LOGIN: 'on' }, 'WM_OIDC_ISSUER'],
    ['issuer 是非本机的 http', { ...fake.env, WM_OIDC_ISSUER: 'http://wm-oidc.example.test' }, 'WM_OIDC_ISSUER'],
    ['回调站点带了路径', { ...fake.env, WM_OIDC_CALLBACK_ORIGIN: 'https://wm-alias.example.test/login' }, 'WM_OIDC_CALLBACK_ORIGIN'],
    ['租户形状不对', { ...fake.env, WM_OIDC_TENANT_KEY: 'bad tenant' }, 'WM_OIDC_TENANT_KEY'],
  ]) {
    const r = await bootRefused(`refuse-${word}-${randomBytes(3).toString('hex')}`, env);
    check(r.exited && r.code !== 0 && r.log.includes('[oidc] 拒绝启动') && r.log.includes(word), `配置不对拒绝启动：${label}`, show({ exited: r.exited, code: r.code, tail: r.log.trim().split('\n').slice(-2).join(' | ').slice(0, 200) }));
  }
} catch (e) {
  fail++;
  console.log(`  ✗ 对抗组没跑完：${String(e?.stack ?? e).slice(0, 600)}`);
} finally {
  for (const s of running) await s.stop().catch(() => {});
  await fake.close();
  rmSync(OUT, { recursive: true, force: true });
}
console.log(`oidc-login-smoke: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
