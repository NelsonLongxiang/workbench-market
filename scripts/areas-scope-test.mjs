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
 *   E7 带视图名的台清单（?include=views，市场里按名字找视图用）：给谁看哪个台的视图名，和他打不打得开那个台一致；仅供报告取数的不列；
 *      一个台的库坏了只影响它自己；没建过库的台不会因为列一次清单就建出库来
 *   E5 绑台：绑到撤了的领域拒（409）；只有领域的能绑；领域不在的 404
 *
 *   node scripts/areas-scope-test.mjs
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from './owned-script-fixture.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';
import { areaSeed, scopeGrantRows } from './lib/area-seed.mjs';
import { freePort } from './lib/free-port.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const OUT = join(ROOT, 'tmp', `areas-scope-${process.pid}-${Date.now().toString(36)}`);
const PRELOAD = pathToFileURL(join(HERE, 'identity-fake-preload.mjs')).href;
const REMOTE = { 'x-forwarded-for': '192.0.2.71' };

let pass = 0, fail = 0;
const check = (ok, label, detail = '') => { if (ok) pass++; else fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${ok || !detail ? '' : `（${typeof detail === 'string' ? detail : JSON.stringify(detail)}）`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

  // ---- E7 ----（要在 E3 撤领域之前）
  {
    const lister = SESSIONS.claimsAdmin; // 自定义角色只点名「列台」：清单里看得到有哪些台，一个也打不开
    await call('GET', '/api/auth/viewer', { session: lister });
    await call('POST', '/api/roles/guest/copy', { body: { id: 'bench-lister', name: '合成·只列台' } });
    await call('PUT', '/api/roles/bench-lister', { body: { permissions: [{ actions: ['bench-store.bench-list'] }] } });
    await call('POST', '/api/roles/bench-lister/approve');
    const made = [await issue('user:claims-admin', 'bench-lister', '*')];
    const doc = (title, views) => ({ base: 0, note: '首版', doc: { title, views: views.map(([key, name, reportOnly]) => ({ key, title: name, ...(reportOnly ? { report_only: true } : {}), blocks: [{ type: 'table', title: name, query: { dataset: 'd' }, column_labels: { a: '合成列' } }] })) } });
    for (const slug of ['b-bare', 'b-never', 'b-broken']) made.push((await call('POST', '/api/bench-views', { session: P.boss, body: { slug, title: slug } })).status);
    made.push((await call('PUT', '/api/bench-views/b-bare/datasets/d', { session: P.boss, body: { columns: [{ name: 'a', type: 'text' }] } })).status);
    made.push((await call('PUT', '/api/bench-views/b-sales/view', { session: P.boss, body: doc('合成销售', [['src', '合成取数', true], ['board', '合成看板']]) })).status);
    made.push((await call('PUT', '/api/bench-views/b-ops/view', { session: P.boss, body: doc('合成运营', [['src', '只有取数', true]]) })).status);
    const file = (slug) => join(data, 'bench-stores', `${slug}.sqlite`);
    writeFileSync(file('b-broken'), 'x'.repeat(8192));
    check(made.join() === '200,201,201,201,200,200,200', 'E7（准备）只能列台的角色；没有视图、没建过库、库坏了的台各一个；两个台各有视图', made);
    const list = async (session, q = '?include=views') => { const r = await call('GET', `/api/bench-views${q}`, { session }); return { status: r.status, rows: r.json?.benches ?? null }; };
    const names = (r) => r.rows && Object.fromEntries(r.rows.map((b) => [b.slug, b.views]).sort());
    const seen = { boss: await list(P.boss), beta: await list(P.beta), lister: await list(lister), nf: await list(P.nf), anon: (await fetch(`${base}/api/bench-views?include=views`, { headers: REMOTE })).status };
    check(!existsSync(file('b-never')) && existsSync(file('b-bare')), 'E7 列一次清单不会给没建过库的台建出库来');
    const board = [{ key: 'board', title: '合成看板' }];
    check(JSON.stringify(names(seen.boss)) === JSON.stringify({ 'b-bare': [], 'b-broken': null, 'b-never': [], 'b-ops': [{ key: 'src', title: '只有取数' }], 'b-sales': board }),
      'E7 管理层：各台的视图名都在；仅供取数的不列（全是取数的才列）；库坏了的那个台给 null，别的照常', names(seen.boss));
    check(JSON.stringify(names(seen.beta)) === JSON.stringify({ 'b-sales': board }) && seen.nf.status === 403 && seen.anon === 401,
      'E7 领域成员只有自己领域那个台的视图名；没有授予的 403、没登录 401', { beta: names(seen.beta), nf: seen.nf.status, anon: seen.anon });
    check(seen.lister.status === 200 && seen.lister.rows.length === 5 && seen.lister.rows.every((b) => JSON.stringify(b.views) === '[]'), 'E7 只能列台、打不开台的人：清单照给，一个视图名都不给', names(seen.lister));
    const odd = [];
    for (const [who, session] of [['boss', P.boss], ['beta', P.beta], ['lister', lister], ['nf', P.nf]]) for (const slug of ['b-bare', 'b-never', 'b-broken', 'b-ops', 'b-sales']) {
      const opens = (await call('GET', `/api/bench-views/${slug}/entry`, { session })).status === 200, named = !!seen[who].rows?.find((b) => b.slug === slug)?.views?.length;
      if (opens !== named) odd.push(`${who} ${slug}：打开 ${opens}、给名字 ${named}`);
    }
    check(odd.length === 0, 'E7 四个人对五个台：给不给视图名，和打不打得开一致', odd);
    const plain = await list(P.boss, ''), other = await list(P.boss, '?include=x');
    check([plain, other].every((r) => r.status === 200 && r.rows.length === 5 && r.rows.every((b) => !('views' in b))), 'E7 不带 include=views：和原来一样，不带视图名', { plain: plain.rows?.[0], other: other.rows?.[0] });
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
