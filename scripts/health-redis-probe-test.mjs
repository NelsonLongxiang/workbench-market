#!/usr/bin/env node
/**
 * #1257 HTTP integration test: /api/health and /api/health/ready include read-only Redis PING probe.
 * Spawns isolated server instances with a synthetic in-process Redis module (no real network, no production).
 * Verifies:
 *  1. Redis healthy (PONG): both /api/health and /api/health/ready return redis.ok=true + latencyMs + error=null.
 *  2. Redis auth failure (WRONGPASS/NOAUTH): both return redis.ok=false + error='auth_error', zero URL/credential leak.
 *  3. Redis PING timeout: both return within bounded timeout with redis.ok=false + error='timeout'.
 *  4. Redis unreachable/offline: both return HTTP 200 (optional hot layer), ok=true, redis.ok=false + error='connection_error'.
 *  5. Redis unconfigured: both return redis={ok:false,configured:false,latencyMs:null,error:'unconfigured'}.
 */
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = resolve('.');
const OUT = resolve('tmp/health-redis-probe-' + Date.now());
mkdirSync(OUT, { recursive: true });

const SECRET_PASS = 'synthetic-secret-redis-password-9988';
const SECRET_HOST = '127.0.0.1:6399';
const SECRET_URL = ['redis', '://default:', SECRET_PASS, '@', SECRET_HOST, '/0'].join('');

const FAKE_REDIS_PATH = join(OUT, 'fake-redis.mjs');
writeFileSync(FAKE_REDIS_PATH, `
let online = true;
let pingMode = 'ok';
const listeners = new Map();
const emit = (ev, arg) => { for (const fn of listeners.get(ev) ?? []) fn(arg); };
const client = {
  get isReady() { return online; },
  on(ev, fn) { const arr = listeners.get(ev) ?? []; arr.push(fn); listeners.set(ev, arr); return this; },
  async connect() { online = true; emit('ready'); return this; },
  destroy() { online = false; },
  async ping() {
    if (!online) throw new Error('ECONNREFUSED ${SECRET_URL}');
    if (pingMode === 'auth') throw new Error('NOAUTH Authentication required for ${SECRET_URL}');
    if (pingMode === 'timeout') return await new Promise(() => {});
    if (pingMode === 'bad') return 'NOT_PONG';
    return 'PONG';
  },
};
export const createClient = () => client;
export class ConnectionTimeoutError extends Error {}
export class SocketTimeoutError extends Error {}
export class TimeoutError extends Error {}
export class SocketClosedUnexpectedlyError extends Error {}
export class ClientClosedError extends Error {}
process.on('message', (msg) => {
  if (msg?.kind !== 'fake-redis') return;
  if (msg.mode === 'online') { pingMode = 'ok'; online = true; emit('ready'); }
  else if (msg.mode === 'auth-ping') { pingMode = 'auth'; online = true; emit('ready'); }
  else if (msg.mode === 'timeout-ping') { pingMode = 'timeout'; online = true; emit('ready'); }
  else if (msg.mode === 'bad-ping') { pingMode = 'bad'; online = true; emit('ready'); }
  else if (msg.mode === 'auth-down') {
    pingMode = 'ok';
    online = false;
    emit('error', new Error('WRONGPASS invalid username-password pair ${SECRET_URL}'));
    emit('reconnecting');
  } else if (msg.mode === 'offline') {
    pingMode = 'ok';
    online = false;
    emit('error', new Error('connect ECONNREFUSED ${SECRET_URL}'));
    emit('reconnecting');
  }
  process.send?.({ kind: 'fake-redis-ack', id: msg.id });
});
`, 'utf8');

async function freePort() {
  const s = createServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const port = s.address().port;
  await new Promise((r) => s.close(r));
  return port;
}

function httpGet(port, path) {
  return new Promise((res, rej) => {
    const req = request({ host: '127.0.0.1', port, path, method: 'GET', agent: false, headers: { connection: 'close' } }, (r) => {
      let text = '';
      r.setEncoding('utf8');
      r.on('data', (c) => { text += c; });
      r.on('end', () => {
        let json = null;
        try { json = JSON.parse(text); } catch { /* ignore */ }
        res({ status: r.statusCode, text, json });
      });
    });
    req.on('error', rej);
    req.setTimeout(5000, () => req.destroy(new Error('HTTP timeout on ' + path)));
    req.end();
  });
}

async function startServer({ redisUrl, tag }) {
  const port = await freePort();
  const dataDir = join(OUT, `data-${tag}`);
  const yglHome = join(OUT, `ygl-${tag}`);
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(yglHome, { recursive: true });
  const env = {};
  for (const k of ['SystemRoot', 'WINDIR', 'PATH', 'PATHEXT', 'TEMP', 'TMP']) if (process.env[k]) env[k] = process.env[k];
  Object.assign(env, {
    PORT: String(port),
    WM_CONTROL_PORT: '0',
    MCP_GATEWAY: 'off',
    ADMIN_TOKEN: 'synthetic-health-redis-admin',
    NODE_ENV: 'test',
    DATA_DIR: dataDir,
    YGL_HOME: yglHome,
    ...(redisUrl ? { REDIS_URL: redisUrl, FAKE_REDIS_MODULE: pathToFileURL(FAKE_REDIS_PATH).href } : {}),
  });
  const preload = redisUrl
    ? "import net from 'node:net';import{registerHooks}from'node:module';const l=net.Server.prototype.listen;net.Server.prototype.listen=function(...a){if(typeof a[0]==='number'&&typeof a[1]!=='string')a.splice(1,0,'127.0.0.1');return l.apply(this,a)};registerHooks({resolve(s,c,next){return s==='redis'?{url:process.env.FAKE_REDIS_MODULE,shortCircuit:true}:next(s,c)}});"
    : "import net from 'node:net';const l=net.Server.prototype.listen;net.Server.prototype.listen=function(...a){if(typeof a[0]==='number'&&typeof a[1]!=='string')a.splice(1,0,'127.0.0.1');return l.apply(this,a)};";
  const child = spawn(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(preload), 'server/src/index.ts'], {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  let stderr = '';
  child.stderr.on('data', (b) => { stderr += b; });
  const deadline = Date.now() + 30_000;
  let up = false;
  while (Date.now() < deadline) {
    try { if ((await httpGet(port, '/api/health')).status === 200) { up = true; break; } } catch { /* boot */ }
    if (child.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 150));
  }
  assert(up, `server (${tag}) failed to boot: ${stderr.slice(-600)}`);
  let seq = 0;
  const setMode = (mode) => new Promise((res, rej) => {
    const id = ++seq;
    const t = setTimeout(() => rej(new Error('IPC ack timeout')), 3000);
    const on = (m) => { if (m?.kind === 'fake-redis-ack' && m.id === id) { clearTimeout(t); child.off('message', on); res(); } };
    child.on('message', on);
    child.send({ kind: 'fake-redis', id, mode });
  });
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    let wait; await Promise.race([exited, new Promise((r) => { wait = setTimeout(r, 4000); })]); clearTimeout(wait);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  };
  return { port, setMode, stop };
}

let checks = 0;
const ok = (name, cond, detail) => {
  checks += 1;
  assert.ok(cond, `${name}${detail !== undefined ? ': ' + JSON.stringify(detail) : ''}`);
  console.log('PASS ' + name);
};

function assertNoSecrets(label, rawText) {
  for (const forbidden of [SECRET_PASS, SECRET_HOST, SECRET_URL, 'NOAUTH', 'WRONGPASS', 'ECONNREFUSED']) {
    ok(`${label} leaks no ${forbidden.slice(0, 12)}`, !rawText.includes(forbidden), rawText.slice(0, 300));
  }
}

let srvWithRedis = null;
let srvNoRedis = null;
try {
  // 1. Configured Redis scenarios
  srvWithRedis = await startServer({ redisUrl: SECRET_URL, tag: 'with-redis' });

  await srvWithRedis.setMode('online');
  for (const path of ['/api/health', '/api/health/ready']) {
    const r = await httpGet(srvWithRedis.port, path);
    ok(`${path} healthy -> 200 redis.ok=true`, r.status === 200 && r.json?.ok === true && r.json?.redis?.ok === true && r.json?.redis?.configured === true && typeof r.json?.redis?.latencyMs === 'number' && r.json?.redis?.error === null, r.json?.redis);
    ok(`${path} redis has allowlisted keys only`, Object.keys(r.json.redis).sort().join(',') === 'configured,error,latencyMs,ok', r.json.redis);
    assertNoSecrets(path + ' healthy', r.text);
  }

  await srvWithRedis.setMode('auth-ping');
  for (const path of ['/api/health', '/api/health/ready']) {
    const r = await httpGet(srvWithRedis.port, path);
    ok(`${path} PING NOAUTH -> 200 redis.ok=false auth_error`, r.status === 200 && r.json?.ok === true && r.json?.redis?.ok === false && r.json?.redis?.configured === true && r.json?.redis?.error === 'auth_error' && typeof r.json?.redis?.latencyMs === 'number', r.json?.redis);
    assertNoSecrets(path + ' auth-ping', r.text);
  }

  await srvWithRedis.setMode('auth-down');
  for (const path of ['/api/health', '/api/health/ready']) {
    const r = await httpGet(srvWithRedis.port, path);
    ok(`${path} connect WRONGPASS -> 200 redis.ok=false auth_error`, r.status === 200 && r.json?.ok === true && r.json?.redis?.ok === false && r.json?.redis?.configured === true && r.json?.redis?.error === 'auth_error' && r.json?.redis?.latencyMs === null, r.json?.redis);
    assertNoSecrets(path + ' auth-down', r.text);
  }

  await srvWithRedis.setMode('offline');
  for (const path of ['/api/health', '/api/health/ready']) {
    const r = await httpGet(srvWithRedis.port, path);
    ok(`${path} offline -> 200 redis.ok=false connection_error`, r.status === 200 && r.json?.ok === true && r.json?.redis?.ok === false && r.json?.redis?.configured === true && r.json?.redis?.error === 'connection_error', r.json?.redis);
    assertNoSecrets(path + ' offline', r.text);
  }

  await srvWithRedis.setMode('timeout-ping');
  for (const path of ['/api/health', '/api/health/ready']) {
    const t0 = Date.now();
    const r = await httpGet(srvWithRedis.port, path);
    const dt = Date.now() - t0;
    ok(`${path} hanging PING -> bounded timeout error`, r.status === 200 && r.json?.redis?.ok === false && r.json?.redis?.error === 'timeout' && dt < 2500, { dt, redis: r.json?.redis });
    assertNoSecrets(path + ' timeout', r.text);
  }

  await srvWithRedis.stop();
  srvWithRedis = null;

  // 2. Unconfigured Redis scenario
  srvNoRedis = await startServer({ redisUrl: null, tag: 'no-redis' });
  for (const path of ['/api/health', '/api/health/ready']) {
    const r = await httpGet(srvNoRedis.port, path);
    ok(`${path} unconfigured -> 200 redis.ok=false unconfigured`, r.status === 200 && r.json?.ok === true && r.json?.redis?.ok === false && r.json?.redis?.configured === false && r.json?.redis?.latencyMs === null && r.json?.redis?.error === 'unconfigured', r.json?.redis);
  }

  console.log(JSON.stringify({ checks, failures: 0, scope: 'isolated HTTP /api/health & /api/health/ready Redis PING probe' }));
} finally {
  if (srvWithRedis) await srvWithRedis.stop();
  if (srvNoRedis) await srvNoRedis.stop();
  rmSync(OUT, { recursive: true, force: true });
}
