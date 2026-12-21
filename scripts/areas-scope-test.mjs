#!/usr/bin/env node
// ci-suite: identity
/**
 * 数据视图的台改按领域判（docs/domains-step1.md 第 1 步 PR3b）。隔离实例（NODE_ENV=test，WM_BENCH_VIEWS=on，假的登录提供方）。
 * 合成的人：alpha 管理层（登记、绑台）；beta 是 sales 的领域成员（area:sales）；strasse 是 sales 的领域负责人；
 * no-flag 只有清退时漏撤的部门范围授予（dept:ops、dept:legacy，直接写库造）。领域 sales、ops 是 active；legacy 没有领域。
 * 台：b-sales（绑 sales）、b-ops（绑 ops）。部门清退（属主 2026-12-21）以后 dept: 授予一律不认，过渡期的「dept:x 等同 area:x」没了。
 *
 *   E1 （#10 台的一半）持 area:sales 的人：sales 的台读写都行；ops 的台 403
 *   E2 （#12）只持 dept:ops 的人：领域 ops 在、没撤，ops 的台也进不去（403）；领域 ops 上读不到（404）、定不了规范（403）
 *   E3 （统筹 11-20）领域 ops 撤了：ops 的台照样 403
 *   E4 只有 dept:legacy、没有同名领域：台绑不到 legacy 上（404 没有领域）
 *   E6 「以某人的身份看」（/api/principals/:id/access）对台的动作带领域范围：和 E1～E4 实际进不进得去一致
 *   E5 绑台：绑到撤了的领域拒（409）；只有领域的能绑；领域不在的 404
 *
 *   node scripts/areas-scope-test.mjs
 */
import { createServer } from 'node:net';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from './owned-script-fixture.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';
import { areaSeed, scopeGrantRows } from './lib/area-seed.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const OUT = join(ROOT, 'tmp', `areas-scope-${process.pid}-${Date.now().toString(36)}`);
const PRELOAD = pathToFileURL(join(HERE, 'identity-fake-preload.mjs')).href;
const REMOTE = { 'x-forwarded-for': '192.0.2.71' };

let pass = 0, fail = 0;
const check = (ok, label, detail = '') => { if (ok) pass++; else fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${ok || !detail ? '' : `（${typeof detail === 'string' ? detail : JSON.stringify(detail)}）`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function freePort() { const p = createServer(); await new Promise((r) => p.listen(0, '127.0.0.1', r)); const { port } = p.address(); await new Promise((r) => p.close(r)); return port; }

let child = null;
rmSync(OUT, { recursive: true, force: true });
try {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const data = join(OUT, 'data'), home = join(OUT, 'home');
  for (const d of [data, home]) mkdirSync(d, { recursive: true });
  const env = {};
  for (const k of ['SystemRoot', 'WINDIR', 'PATH', 'PATHEXT', 'TEMP', 'TMP']) if (process.env[k]) env[k] = process.env[k];
  Object.assign(env, { HOME: home, PORT: String(port), WM_CONTROL_PORT: '0', DATA_DIR: data, NODE_ENV: 'test', MCP_GATEWAY: 'on', REDIS_URL: '', IDENTITY_SEAM_ROOT: ROOT, WM_BENCH_VIEWS: 'on' });
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', PRELOAD, 'src/index.ts'], { cwd: join(ROOT, 'server'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => { log += String(d); }); child.stderr.on('data', (d) => { log += String(d); });
  let ready = false;
  for (const deadline = Date.now() + 40000; !ready && Date.now() < deadline && child.exitCode === null;) { try { ready = (await fetch(`${base}/api/health`)).status === 200; } catch { /* 还没起来 */ } if (!ready) await sleep(200); }
  if (!ready) throw new Error(`实例没起来：${log.trim().split('\n').slice(-5).join(' | ')}`);
  const host = new URL(base).host;
  const call = async (method, path, { session, body } = {}) => {
    const h = session ? { ...REMOTE, origin: `http://${host}`, 'sec-fetch-site': 'same-origin', cookie: `session_id=${session}` } : {};
    if (body !== undefined) h['content-type'] = 'application/json';
    const res = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
    const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch { /* 不是 JSON */ }
    return { status: res.status, json, text };
  };
  const P = { boss: SESSIONS.alpha, beta: SESSIONS.beta, strasse: SESSIONS.strasse, nf: SESSIONS.noAdminFlag };
  for (const s of Object.values(P)) await call('GET', '/api/auth/viewer', { session: s });
  const issue = async (principal, role, scope) => {
    const d = await call('POST', '/api/grants', { body: { principal, role, scope, reason: '合成' } });
    const id = d.json?.grant?.id; await call('POST', `/api/grants/${id}/submit`); return (await call('POST', `/api/grants/${id}/approve`)).status;
  };
  // 领域两个（sales、ops，各放行一位负责人变 active）；legacy 没有领域。
  // no-flag 的 dept: 授予是清退时漏撤的那种（起草已经 422），直接写库造（scripts/lib/area-seed.mjs）
  const seed = areaSeed(join(data, 'workbench-market.db'));
  const legacyIssue = (principal, role, scope) => { seed.grant(principal, role, scope, { reason: '合成' }); return 200; };
  for (const id of ['sales', 'ops']) await call('POST', '/api/areas', { body: { id, name: `合成${id}` } });
  const prep = [
    await issue('user:alpha', 'management', '*'),
    await issue('user:strasse', 'area-lead', 'area:sales'), await issue('user:strasse', 'area-lead', 'area:ops'),
    await issue('user:beta', 'area-member', 'area:sales'),
    legacyIssue('user:no-flag', 'dept-member', 'dept:ops'), legacyIssue('user:no-flag', 'dept-member', 'dept:legacy'),
  ];
  const benches = [];
  for (const [slug, department] of [['b-sales', 'sales'], ['b-ops', 'ops']]) {
    benches.push((await call('POST', '/api/bench-views', { session: P.boss, body: { slug, title: slug, department } })).status);
    await call('PUT', `/api/bench-views/${slug}/datasets/d`, { session: P.boss, body: { columns: [{ name: 'a', type: 'text' }] } });
  }
  { const rows = scopeGrantRows(join(data, 'workbench-market.db'), 'dept:'); check(JSON.stringify(rows) === JSON.stringify(["user:no-flag dept-member dept:legacy active", "user:no-flag dept-member dept:ops active"]), '（前置）漏撤的 dept: 授予确实在、状态对（直接写库造；没造出来时后面「不认」的断言不能白白成立）', rows); }
  check(prep.every((s) => s === 200) && benches.every((s) => s === 201), '（准备）领域 sales、ops 有负责人；beta 持 area:sales；no-flag 持 dept:ops、dept:legacy；两个台各绑一个领域', { prep, benches });
  const reads = async (session, slug) => (await call('GET', `/api/bench-views/${slug}/datasets`, { session })).status;

  // ---- E1 ----
  {
    const s = {
      read: await reads(P.beta, 'b-sales'), write: (await call('PUT', '/api/bench-views/b-sales/datasets/mine', { session: P.beta, body: { columns: [{ name: 'a', type: 'text' }] } })).status,
      ops: await reads(P.beta, 'b-ops'),
      list: ((await call('GET', '/api/bench-views', { session: P.beta })).json?.benches ?? []).map((b) => b.slug).join(','),
    };
    check(s.read === 200 && s.write === 200 && s.ops === 403 && s.list === 'b-sales',
      'E1（#10）持 area:sales 的领域成员：sales 的台读写都行、清单里只有它；ops 的台 403', s);
  }

  // ---- E2 ----
  {
    const s = {
      ops: await reads(P.nf, 'b-ops'), area: (await call('GET', '/api/areas/ops', { session: P.nf })).status,
      spec: (await call('POST', '/api/areas/ops/specs', { session: P.nf, body: { body: '合成' } })).status, sales: await reads(P.nf, 'b-sales'),
    };
    check(s.ops === 403 && s.area === 404 && s.spec === 403 && s.sales === 403,
      'E2（#12，部门清退后）只持 dept:ops 的人：领域 ops 在、没撤也进不去 ops 的台（dept: 一律不认）；领域 ops 读不到（404）、定不了规范（403）；sales 的台 403', s);
  }

  // ---- E3 ----
  {
    const ret = await call('POST', '/api/areas/ops/retire', { body: { reason: '合成' } });
    const s = { retire: ret.status, ops: await reads(P.nf, 'b-ops') };
    check(s.retire === 200 && s.ops === 403, 'E3（统筹 11-20）领域 ops 撤了：ops 的台照样 403', s);
  }

  // ---- E4 ----
  {
    const r = await call('POST', '/api/bench-views', { session: P.boss, body: { slug: 'b-legacy', title: 'b-legacy', department: 'legacy' } });
    check(r.status === 404, 'E4 只有 dept:legacy、没有同名领域：台绑不到 legacy 上（404 没有领域）', { status: r.status, error: r.json?.error });
  }

  // ---- E6 ----
  {
    const ask = async (who, scope) => (await call('GET', `/api/principals/${who}/access?action=bench-store.dataset-list&scope=${scope}`)).json?.decision;
    const d = { betaSales: await ask('user:beta', 'area:sales'), betaOps: await ask('user:beta', 'area:ops'), nfOps: await ask('user:no-flag', 'dept:ops'), nfLegacy: await ask('user:no-flag', 'dept:legacy') };
    const v = Object.fromEntries(Object.entries(d).map(([k, x]) => [k, `${x?.verdict}/${x?.via}`]));
    check(v.betaSales === 'allow/area' && v.betaOps.startsWith('deny') && v.nfOps.startsWith('deny') && v.nfLegacy.startsWith('deny') && /按领域判/.test(d.betaSales?.scope_note ?? ''),
      'E6 access 对台的动作带领域范围：beta 在 sales 上 allow（按领域判）、在 ops 上 deny；no-flag 在撤了的 ops、没有领域的 legacy 上都 deny——和实际一致', v);
  }

  // ---- E5 ----
  {
    await call('POST', '/api/areas', { body: { id: 'only-area', name: '合成只有领域' } });
    const s = {
      retired: (await call('POST', '/api/bench-views', { session: P.boss, body: { slug: 'b-r', title: 'r', department: 'ops' } })).status,
      onlyArea: (await call('POST', '/api/bench-views', { session: P.boss, body: { slug: 'b-a', title: 'a', department: 'only-area' } })).status,
      none: (await call('POST', '/api/bench-views', { session: P.boss, body: { slug: 'b-n', title: 'n', department: 'nowhere' } })).status,
      rebind: (await call('PUT', '/api/bench-views/b-sales/binding', { session: P.boss, body: { department: 'ops' } })).status,
    };
    check(s.retired === 409 && s.onlyArea === 201 && s.none === 404 && s.rebind === 409,
      'E5 绑台：绑到撤了的领域拒（409，登记和改绑都是）；只有领域的能绑；领域不在的 404', s);
  }
} catch (e) {
  fail++;
  console.log(`  ✗ 跑不下去：${e?.stack ?? e}`);
} finally {
  if (child && child.exitCode === null) child.kill('SIGTERM');
  await sleep(500);
  rmSync(OUT, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`areas-scope-test: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
