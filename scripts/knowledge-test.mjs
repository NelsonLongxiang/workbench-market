#!/usr/bin/env node
/**
 * 经验库（/api/knowledge）的对抗组。真实的 server/src/index.ts，ygl-trees 换成假的命令行（scripts/fixtures/ygl-library-fake.mjs，经 WM_YGL_CLI），
 * 身份来源是假提供方；只在 127.0.0.1 上，不访问任何外部系统，不读宿主的 ygl-trees 工作区。
 *
 *   一、同步：四类都进目录，按页取（假命令行每页 2 条），游标走完
 *   二、谁看得到哪条（规范 14：权限由授予给，关系只收窄）：
 *       匿名 401；管理口令 403；跨站 403；
 *       普通员工（范围「全部」的 member）：只看全公司的；
 *       部门已清退（属主 2026-12-21）：条目范围照旧写 dept:<x>，只认领域 x 上的 area:<x> 授予；只拿着清退前留下的 dept-lead dept:sales 的，和普通员工一样；
 *       领域负责人（member + area:sales 的 area-lead）：全公司的 + 销售领域的；别的领域、只给管理层的看不到；
 *       身份来源的管理员（迁移出的 admin + member）：和普通员工一样，只看全公司的（系统管理员不看业务内容）；
 *       管理层：全部；
 *       看不到的详情和不存在的逐字相同（404）
 *   三、不露内部标识：任何应答里都没有 ygl-trees 的 id、工作区路径和假命令行塞的多余字段；证据里的 javascript: 地址不给
 *   四、范围的说法：全公司、领域名（dept:<x> 取同标识领域的名字，领域不在写「一个领域」）、只给管理层；bench:、空的、对不上写法的一律当只给管理层
 *   八、「项目 → 领域」对照（原来对部门，属主 2026-12-21 清退部门后改选领域）：只有管理层、属主看和改（管理口令、系统管理员、领域负责人、普通员工 403，
 *       匿名 401，跨站 403）；设了以后，有项目、没给范围的条目（依据）当那个领域的领域级；别的领域也能对，领域成员看得到；
 *       不存在的、撤了的领域选不了；对到的领域撤了，回到只给管理层；条目自己给了范围的（restricted）不受对照影响；
 *       清掉就回到只给管理层；每次改记一行，没改成的不记
 *   五、来源坏了：详情现取失败 503（不当成空）；ygl-trees 说没这一条，回 404 并从目录去掉；
 *       重启后同一个库，键不变
 *   七、没接入（命令行不在、版本太旧不认 library、list 失败、回的不是 JSON、契约版本不对、工作区没设）：启动照常、自检不红；
 *       接口回空列表和 source=not_connected（不带原因）；管理员看得到原因；同一个原因只告警一次
 *   六、同步状态只给管理员：管理口令、本机命令行（属主）、系统管理员预设（身份来源的管理员第一次来就迁移出来）看得到；管理层、普通员工 403
 *
 *   node scripts/knowledge-test.mjs
 */
import { createServer } from 'node:net';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from './owned-script-fixture.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';
import { areaSeed, scopeGrantRows } from './lib/area-seed.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const OUT = join(ROOT, 'tmp', `knowledge-test-${process.pid}-${Date.now().toString(36)}`);
const PRELOAD = pathToFileURL(join(HERE, 'identity-fake-preload.mjs')).href;
const FAULT = pathToFileURL(join(HERE, 'judgment-fault-preload.mjs')).href;
const FAKE_CLI = join(HERE, 'fixtures', 'ygl-library-fake.mjs');
const ADMIN_TOKEN = 'synthetic-knowledge-admin';
const REMOTE = { 'x-forwarded-for': '192.0.2.64' };
const token = { ...REMOTE, 'x-admin-token': ADMIN_TOKEN };
const SECRET_IDS = ['claimSECRET1', 'noteSECRETstar', 'noteSECRETsales', 'noteSECRETops', 'noteSECRETrestr', 'noteSECRETempty', 'noteSECRETweird', 'skillSECRETbench', 'checkSECRET1'];

let pass = 0, fail = 0;
const check = (ok, label, detail = '') => { if (ok) pass++; else fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${ok || !detail ? '' : `（${detail}）`}`); };
const show = (o) => JSON.stringify(o);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const T = (m) => `2026-11-${String(10 + m).padStart(2, '0')}T08:00:00Z`;
const FIXTURE = {
  page_size: 2,
  items: {
    claim: [{ kind: 'claim', id: 'claimSECRET1', title: '合成依据：样品要复检', summary: '复核过的结论', status: 'supported', project: 'syn-project', created: T(0), updated: T(1) }],
    note: [
      { kind: 'note', id: 'noteSECRETstar', title: '合成经验：全公司', summary: '人人可见', scope: '*', tags: 'market, decision,,', created: T(0), updated: T(2) },
      { kind: 'note', id: 'noteSECRETsales', title: '合成经验：销售部', summary: '销售部可见', scope: 'dept:sales', tags: ['legacy'], created: T(0), updated: T(3) },
      { kind: 'note', id: 'noteSECRETops', title: '合成经验：运营部', summary: '运营部可见', scope: 'dept:ops', created: T(0), updated: T(4) },
      { kind: 'note', id: 'noteSECRETrestr', title: '合成经验：只给管理层', summary: '', scope: 'restricted', project: 'syn-project', created: T(0), updated: T(5) },
      { kind: 'note', id: 'noteSECRETempty', title: '合成经验：没有范围', summary: '', created: T(0), updated: T(6) },
      { kind: 'note', id: 'noteSECRETweird', title: '合成经验：怪范围', summary: '', scope: 'team:x', created: T(0), updated: T(7) },
    ],
    skill: [{ kind: 'skill', id: 'skillSECRETbench', title: '合成方法', summary: '台范围', scope: 'bench:wb-1', created: T(0), updated: T(8) }],
    check: [{ kind: 'check', id: 'checkSECRET1', title: '合成检查', summary: '3 过 0 败', status: 'PASS', created: T(0), updated: T(9) }],
  },
  bodies: {
    'note:noteSECRETstar': { body: '# 合成正文\n以后照这样办。', yglhome_path: '/srv/SECRET-PATH', hits: 99 },
    'claim:claimSECRET1': { body: '断言正文', evidence: [
      { quote: '原文摘录', note: '解读', stance: 'support', created: T(0), source: { title: '合成来源', url: 'https://example.invalid/a' }, session: 'SECRET-SESSION' },
      { quote: '坏地址', note: '', stance: 'oppose', created: T(0), source: { title: '坏', url: 'javascript:alert(1)' } },
      { quote: '本机文件', note: '', stance: 'oppose', created: T(0), source: { title: '本机', url: 'file:///etc/hosts' } },
    ] },
  },
};

async function freePort() {
  const probe = createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const { port } = probe.address();
  await new Promise((r) => probe.close(r));
  return port;
}

let child = null;
async function boot(name, fixture, { data, env: extraEnv = {}, dropEnv = [], fault = false } = {}) {
  const port = await freePort();
  const dir = join(OUT, name), home = join(dir, 'home'), ygl = join(dir, 'ygl');
  const dataDir = data ?? join(dir, 'data');
  for (const d of [dataDir, home, ygl]) mkdirSync(d, { recursive: true });
  writeFileSync(join(ygl, 'library-fixture.json'), JSON.stringify(fixture));
  const env = {};
  for (const k of ['SystemRoot', 'WINDIR', 'PATH', 'PATHEXT', 'TEMP', 'TMP']) if (process.env[k]) env[k] = process.env[k];
  Object.assign(env, { HOME: home, PORT: String(port), WM_CONTROL_PORT: '0', DATA_DIR: dataDir, NODE_ENV: 'test', MCP_GATEWAY: 'on', ADMIN_TOKEN, REDIS_URL: '', IDENTITY_SEAM_ROOT: ROOT, IDENTITY_FAKE_ADMIN_GRANT: 'none',
    WM_YGL_CLI: FAKE_CLI, YGL_HOME: ygl, WM_KNOWLEDGE_SYNC_MINUTES: '1', ...extraEnv });
  for (const k of dropEnv) delete env[k];
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', PRELOAD, ...(fault ? ['--import', FAULT] : []), 'src/index.ts'], { cwd: join(ROOT, 'server'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => { log += String(d); });
  child.stderr.on('data', (d) => { log += String(d); });
  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (const deadline = Date.now() + 40000; !ready && Date.now() < deadline && child.exitCode === null;) {
    try { ready = (await fetch(`${base}/api/health`)).status === 200; } catch { /* 还没起来 */ }
    if (!ready) await sleep(200);
  }
  if (!ready) throw new Error(`隔离实例没起来：${log.trim().split('\n').slice(-4).join(' | ') || '没有输出'}`);
  const call = async (method, path, { headers = {}, body, session } = {}) => {
    const h = { ...headers };
    if (session) h.cookie = `session_id=${session}`;
    if (body !== undefined) h['content-type'] = 'application/json';
    const res = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(30000) });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* 不是 JSON */ }
    return { status: res.status, text, json };
  };
  // 等第一轮同步做完（启动自检通过后开始）：管理员看同步状态，四类都成过一次，或者都有失败原因
  for (const deadline = Date.now() + 30000; !fault && Date.now() < deadline;) {
    const st = (await call('GET', '/api/knowledge/status', { headers: token })).json?.kinds ?? [];
    if (st.length === 4 && st.every((k) => k.last_ok_at !== null || k.last_error)) break;
    await sleep(200);
  }
  return { host: new URL(base).host, call, ygl, dataDir, log: () => log };
}
async function stop() {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise((r) => { const t = setTimeout(r, 3000); child.once('exit', () => { clearTimeout(t); r(); }); });
  if (child.exitCode === null) child.kill('SIGKILL');
}

try {
  const srv = await boot('main', FIXTURE);
  const same = { origin: `http://${srv.host}`, 'sec-fetch-site': 'same-origin' };
  const as = (s) => ({ headers: { ...REMOTE, ...same }, session: s });
  for (const s of [SESSIONS.admin, SESSIONS.alpha, SESSIONS.beta, SESSIONS.noAdminFlag]) await srv.call('GET', '/api/auth/viewer', { session: s });
  // 本机命令行（属主）建领域、发授予：alpha 普通员工；beta 普通员工（销售领域负责人在二里再给）；root-admin 迁移出的系统管理员 + 普通员工；no-flag 管理层
  // 部门已清退（属主 2026-12-21）：部门都已迁成同名领域（名字沿用），经验条目的范围照旧写 dept:<x>。sales、ops 两个合成领域直接写库造（scripts/lib/area-seed.mjs）；
  // beta 先只拿着清退前留下的销售部负责人授予（dept-lead dept:sales：起草就拒，直接写库造），二里看它不再算数
  const dbFile = join(srv.dataDir, 'workbench-market.db');
  const seed = areaSeed(dbFile);
  seed.area('sales', '合成销售部');
  seed.area('ops', '合成运营部');
  const issue = async (principal, role, scope) => { const d = await srv.call('POST', '/api/grants', { body: { principal, role, scope, reason: '合成：经验库对抗' } }); await srv.call('POST', `/api/grants/${d.json?.grant?.id}/submit`); return (await srv.call('POST', `/api/grants/${d.json?.grant?.id}/approve`)).status; };
  const issued = [await issue('user:alpha', 'member', '*'), await issue('user:beta', 'member', '*'),
    await issue('user:root-admin', 'member', '*'), await issue('user:root-admin', 'admin', '*'), await issue('user:no-flag', 'management', '*')];
  seed.grant('user:beta', 'dept-lead', 'dept:sales', { reason: '合成：清退前留下的' });
  { const rows = scopeGrantRows(dbFile, 'dept:'); check(show(rows) === show(['user:beta dept-lead dept:sales active']), '（前置）清退前留下的 dept: 授予确实在、状态是生效（直接写库造；没造出来时后面「不认」的断言不能白白成立）', rows); }
  const titles = (r) => (r.json?.items ?? []).map((i) => i.title).sort();
  const list = async (who) => srv.call('GET', '/api/knowledge', who);

  // ---------- 一、同步 ----------
  {
    const st = (await srv.call('GET', '/api/knowledge/status', { headers: token })).json?.kinds ?? [];
    const by = Object.fromEntries(st.map((k) => [k.kind, k]));
    check(issued.every((s) => s === 200) && by.claim?.items === 1 && by.note?.items === 6 && by.skill?.items === 1 && by.check?.items === 1 && st.every((k) => k.last_ok_at && !k.last_error),
      '同步：四类都进了目录（经验 6 条按每页 2 条翻了 3 页），没有失败', show({ issued, st }));
  }

  // ---------- 二、谁看得到哪条 ----------
  const all = (await list(as(SESSIONS.noAdminFlag)));
  const keyOf = (t) => all.json?.items?.find((i) => i.title === t)?.key;
  {
    const anon = await list({ headers: REMOTE });
    const tok = await list({ headers: token });
    const cross = await list({ headers: { ...REMOTE, origin: 'https://elsewhere.example', 'sec-fetch-site': 'cross-site' }, session: SESSIONS.noAdminFlag });
    // 只带 Sec-Fetch-Site、不带 Origin 的跨站（浏览器的简单 GET 就是这样）：靠 sec-fetch-site 那一支拦
    const crossSf = await list({ headers: { ...REMOTE, 'sec-fetch-site': 'cross-site' }, session: SESSIONS.noAdminFlag });
    const a = await list(as(SESSIONS.alpha)), r = await list(as(SESSIONS.admin));
    // beta 这时只拿着清退前留下的 dept-lead dept:sales；再给他 sales 的领域负责人（本机命令行，属主起草、放行）
    const bLegacy = await list(as(SESSIONS.beta));
    const betaLead = await issue('user:beta', 'area-lead', 'area:sales');
    const b = await list(as(SESSIONS.beta));
    check(anon.status === 401 && tok.status === 403 && tok.json?.error === 'knowledge_admin_token_denied' && cross.status === 403 && crossSf.status === 403 && crossSf.json?.error === 'knowledge_cross_origin_denied',
      '匿名 401；管理口令 403（经验是业务内容）；跨站 403（带 Origin 的、只带 Sec-Fetch-Site 的都拦）', show({ anon: anon.status, tok: [tok.status, tok.json?.error], cross: cross.status, crossSf: crossSf.status }));
    check(show(titles(a)) === show(['合成经验：全公司']) && show(titles(r)) === show(['合成经验：全公司']),
      '普通员工、身份来源的管理员（迁移出的 admin + member）：只看得到全公司的', show({ alpha: titles(a), rootAdmin: titles(r) }));
    check(show(titles(bLegacy)) === show(['合成经验：全公司']),
      '部门已清退：只拿着清退前留下的销售部负责人授予（dept-lead dept:sales），销售部的条目看不到（dept: 授予不再认），和普通员工一样只看全公司的', show(titles(bLegacy)));
    check(betaLead === 200 && show(titles(b)) === show(['合成经验：全公司', '合成经验：销售部']),
      '销售领域负责人（area-lead area:sales）：全公司的 + 销售领域的（条目范围照旧写 dept:sales）；运营领域的、只给管理层的看不到（范围「全部」的 member 不让人看到每个领域的）', show({ betaLead, b: titles(b) }));
    check(all.status === 200 && (all.json?.items ?? []).length === 9 && all.json?.source === 'ok', '管理层：九条全看得到', show(titles(all)));
    // 看不到的详情和不存在的逐字一样
    const hidden = await srv.call('GET', `/api/knowledge/${keyOf('合成经验：销售部')}`, as(SESSIONS.alpha));
    const ghost = await srv.call('GET', '/api/knowledge/AAAAAAAAAAAAAAAAAAAAAA', as(SESSIONS.alpha));
    const junk = await srv.call('GET', '/api/knowledge/..%2F..%2Fetc', as(SESSIONS.alpha));
    const okDetail = await srv.call('GET', `/api/knowledge/${keyOf('合成经验：销售部')}`, as(SESSIONS.beta));
    check(hidden.status === 404 && hidden.text === ghost.text && ghost.status === 404 && junk.status === 404 && okDetail.status === 200,
      '看不到的详情和不存在的、写法不对的键，一样回 404、应答逐字相同；看得到的人 200', show({ hidden: [hidden.status, hidden.text], ghost: ghost.text, junk: junk.status, ok: okDetail.status }));
    const kb = await srv.call('GET', '/api/knowledge?kind=kb', as(SESSIONS.noAdminFlag));
    const bad = await srv.call('GET', '/api/knowledge?kind=note', as(SESSIONS.noAdminFlag));
    const badAnon = await srv.call('GET', '/api/knowledge?kind=note', { headers: REMOTE });
    check((kb.json?.items ?? []).length === 6 && kb.json.items.every((i) => i.kind === 'kb') && bad.status === 400 && badAnon.status === 401,
      '按类筛：kind=kb 只给经验；页面的四类之外（比如 ygl-trees 自己的 note）400；匿名带坏参数照样 401（先认人）', show({ kb: (kb.json?.items ?? []).length, bad: bad.status, badAnon: badAnon.status }));
  }

  // 665 条可见数据和三条隐藏数据。同一时间戳跨页，检查排序与游标都不泄露上游 ID。
  {
    const conn = new DatabaseSync(join(srv.dataDir, 'workbench-market.db'), { timeout: 5000 });
    const insert = conn.prepare('INSERT INTO knowledge_items (kind, ygl_id, key, title, scope, updated, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const publicKey = (n) => 'p' + String(n).padStart(21, '0');
    let serial = 0;
    const add = (kind, scope, updated) => {
      const n = ++serial;
      insert.run(kind, 'pager-fixture-' + String(n).padStart(4, '0'), publicKey(n), '分页夹具 ' + n, scope, updated, 1);
    };
    const time = '2098-01-01T00:00:00Z';
    const get = (obj = {}, principal = SESSIONS.alpha) => srv.call('GET', '/api/knowledge?' + new URLSearchParams(obj), as(principal));
    try {
      for (const [kind, number] of [['claim', 396], ['note', 205], ['check', 63]]) {
        for (let n = 0; n < number; n++) add(kind, '*', time);
      }
      for (const scope of ['restricted', 'dept:sales', 'dept:ops']) add('skill', scope, time);
      const expected = { all: 665, claim: 396, kb: 206, skill: 0, verify: 63 };
      const first = await get(), next = await get({ cursor: first.json?.next_cursor ?? '' }), filter = await get({ kind: 'claim' });
      check(first.status === 200 && show(first.json?.counts) === show(expected) && first.json.items.length === 500
        && first.json.next_cursor === first.json.items.at(-1).key && !first.text.includes('pager-fixture-'),
        '分页：665 条可见按分类全量计数，第一页仍最多 500，游标只复用公开键', show({ counts: first.json?.counts, rows: first.json?.items?.length, cursor: first.json?.next_cursor }));
      const merged = [...(first.json?.items ?? []), ...(next.json?.items ?? [])];
      check(next.status === 200 && next.json?.offset === 500 && next.json?.next_cursor === null && next.json?.previous_cursor === null
        && show(next.json?.counts) === show(expected) && merged.length === 665 && new Set(merged.map(x => x.key)).size === 665
        && merged[0].key === publicKey(602) && merged[499].key === publicKey(437) && merged[500].key === publicKey(438),
        '分页：同秒排序稳定，全部两页不重不漏，第二页计数和第一页一致', show({ received: merged.length, offset: next.json?.offset, last: next.json?.next_cursor }));
      const p1 = await get({ limit: '50' }), p2 = await get({ limit: '50', cursor: p1.json?.next_cursor ?? '' }), p3 = await get({ limit: '50', cursor: p2.json?.next_cursor ?? '' });
      const p3back = await get({ limit: '50', cursor: p3.json?.previous_cursor ?? '' });
      const keysOf = (r) => show(r.json?.items?.map((x) => x.key));
      check(p1.status === 200 && p1.json?.items?.length === 50 && p1.json.offset === 0 && p1.json.previous_cursor === null && p1.json.next_cursor === p1.json.items.at(-1).key
        && keysOf(p1) === show(first.json?.items?.slice(0, 50).map((x) => x.key)) && show(p1.json.counts) === show(expected)
        && p2.json?.offset === 50 && p2.json.previous_cursor === null && keysOf(p2) === show(first.json?.items?.slice(50, 100).map((x) => x.key))
        && p3.json?.offset === 100 && p3.json.previous_cursor === p1.json.next_cursor && keysOf(p3back) === keysOf(p2),
        '每页条数：limit=50 一页 50 条，和不给 limit 的前 100 条同序；第三页的上一页回到第二页；计数不变', show({ p1: p1.json?.items?.length, p2: p2.json?.offset, p3: p3.json?.offset, back: p3back.json?.offset }));
      const badLimits = await Promise.all(['0', '501', '05', '1.5', 'x', ''].map((v) => get({ limit: v })));
      const twice = await srv.call('GET', '/api/knowledge?limit=1&limit=2', as(SESSIONS.alpha));
      const max = await get({ limit: '500' });
      check(badLimits.every((r) => r.status === 400 && r.json?.error === 'limit_invalid') && twice.status === 400 && twice.json?.error === 'limit_invalid' && max.json?.items?.length === 500,
        '每页条数：0、501、前导零、小数、非数字、空串、给两次都回 400 limit_invalid；500 照收', show({ bad: badLimits.map((r) => r.status), twice: twice.status, max: max.json?.items?.length }));
      const leads = await get({ kind: 'skill' }, SESSIONS.beta);
      check(filter.status === 200 && filter.json?.items?.length === 396 && filter.json.items.every(x => x.kind === 'claim') && show(filter.json.counts) === show(expected)
        && leads.json?.counts?.skill === 1 && leads.json?.items?.length === 1,
        '分类列表仍返回所有可见类别的计数；领域负责人只计自己可看的隐藏类别', show({ selected: filter.json?.counts, lead: leads.json?.counts }));
      const forged = await get({ cursor: 'bad' });
      const hidden = await get({ cursor: publicKey(serial) });
      const absent = await get({ cursor: publicKey(9999) });
      check(forged.status === 400 && hidden.status === 409 && hidden.text === absent.text,
        '非法游标 400，不可见与不存在的游标均 409 且逐字相同', show({ bad: forged.status, hidden: hidden.status, missing: absent.status }));
      for (let n = 0; n < 500; n++) add('note', '*', time);
      const expandedFirst = await get();
      const expandedSecond = await get({ cursor: expandedFirst.json.next_cursor });
      const third = await get({ cursor: expandedSecond.json.next_cursor });
      const back = await get({ cursor: third.json?.previous_cursor ?? '' });
      check(third.status === 200 && third.json?.offset === 1000 && third.json.previous_cursor === expandedFirst.json.next_cursor
        && back.json?.offset === 500 && show(back.json?.items.map(x => x.key)) === show(expandedSecond.json?.items.map(x => x.key)),
        '分页：第三页的上一页游标返回正确的第二页', show({ third: third.status, offset: third.json?.offset, back: back.json?.offset }));
    } finally {
      conn.prepare('DELETE FROM knowledge_items WHERE seen_at = 1 AND ygl_id LIKE ?').run('pager-fixture-%');
      conn.close();
    }
  }

  // ---------- 三、不露内部标识 ----------
  {
    const texts = [all.text, (await srv.call('GET', `/api/knowledge/${keyOf('合成经验：全公司')}`, as(SESSIONS.alpha))).text, (await srv.call('GET', `/api/knowledge/${keyOf('合成依据：样品要复检')}`, as(SESSIONS.noAdminFlag))).text];
    const leaked = SECRET_IDS.filter((id) => texts.some((t) => t.includes(id)));
    const extra = ['SECRET-PATH', 'SECRET-SESSION', 'hits', 'yglhome', srv.ygl].filter((w) => texts.some((t) => t.includes(w)));
    const claim = JSON.parse(texts[2]);
    check(leaked.length === 0 && extra.length === 0 && claim.evidence?.length === 3 && claim.evidence[0].source?.url === 'https://example.invalid/a' && claim.evidence[1].source?.url === null && claim.evidence[2].source?.url === null
      && JSON.parse(texts[1]).body.includes('以后照这样办') && (all.json?.items ?? []).every((i) => /^[A-Za-z0-9_-]{22}$/.test(i.key)),
      '不露内部标识：列表、详情里没有 ygl-trees 的 id、工作区路径、多余字段；键是不透明的 22 位；证据的 javascript:、file: 地址不给（只放 http/https）',
      show({ leaked, extra, ev: claim.evidence }));
  }

  // ---------- 四、范围的说法 ----------
  {
    const label = Object.fromEntries((all.json?.items ?? []).map((i) => [i.title, i.scope_label]));
    check(label['合成经验：全公司'] === '全公司' && label['合成经验：销售部'] === '合成销售部' && ['合成经验：只给管理层', '合成经验：没有范围', '合成经验：怪范围', '合成方法', '合成检查', '合成依据：样品要复检'].every((t) => label[t] === '只给管理层'),
      '范围的说法：全公司、领域名（条目范围 dept:sales 取同标识领域的名字，不露 dept:）；没给范围的、bench:、对不上写法的、依据和检查（没有范围）一律只给管理层', show(label));
    // 条目范围 dept:<x> 而领域 x 不在：写「一个领域」（部门表已删，不再找部门名）。直接写库放一条，看完删掉
    {
      const conn = new DatabaseSync(dbFile, { timeout: 5000 });
      try {
        conn.prepare("INSERT INTO knowledge_items (kind, ygl_id, key, title, scope, updated, seen_at) VALUES ('note', 'nowhere-fixture-1', 'nowhereFixtureKey00001', '合成经验：领域不在', 'dept:syn-nowhere', '2026-11-16T08:00:00Z', 1)").run();
        const nowhere = ((await list(as(SESSIONS.noAdminFlag))).json?.items ?? []).find((i) => i.title === '合成经验：领域不在');
        check(nowhere?.scope_label === '一个领域',
          '范围的说法：条目范围 dept:<x> 而同标识的领域不在（部门表已删），写「一个领域」，不露标识', show(nowhere));
      } finally {
        conn.prepare("DELETE FROM knowledge_items WHERE ygl_id = 'nowhere-fixture-1'").run();
        conn.close();
      }
    }
    // 标签：library 出口给的是逗号分隔的一串（ygl-trees 0.126.0 实测），拆开、去空白、去空项；数组的写法也认
    const tags = Object.fromEntries((all.json?.items ?? []).map((i) => [i.title, i.tags]));
    check(show(tags['合成经验：全公司']) === show(['market', 'decision']) && show(tags['合成经验：销售部']) === show(['legacy']) && show(tags['合成经验：运营部']) === show([]),
      '标签：逗号分隔的一串拆成数组（去空白、去空项）；数组照收；没有就是空', show(tags));
  }

  // ---------- 八、「项目 → 领域」对照 ----------
  {
    const P = '/api/knowledge/project-depts';
    // 部门清退（属主 2026-12-21）：对照改选领域。sales、ops 是一开始建的同名领域（生产上部门都迁过了）；另建一个领域 syn-area（直接当作已有负责人，是 active）。
    // alpha 是 syn-area 的领域成员
    seed.run((d) => d.prepare("INSERT INTO areas (id, name, status, source, created_at, created_by, updated_at, updated_by) VALUES ('syn-area', '合成领域甲', 'active', 'manual', 0, 'cli', 0, 'cli')").run());
    const alphaArea = await issue('user:alpha', 'area-member', 'area:syn-area');
    check(alphaArea === 200, '（前置）alpha 拿到 syn-area 的领域成员授予（没拿到时后面「领域成员看得到」的断言不能成立）', alphaArea);
    const who = { token: { headers: token }, rootAdmin: as(SESSIONS.admin), alpha: as(SESSIONS.alpha), beta: as(SESSIONS.beta), mgmt: as(SESSIONS.noAdminFlag),
      anon: { headers: REMOTE }, crossSf: { headers: { ...REMOTE, 'sec-fetch-site': 'cross-site' }, session: SESSIONS.noAdminFlag } };
    const getM = {}, putM = {};
    for (const [k, o] of Object.entries(who)) {
      getM[k] = (await srv.call('GET', P, o)).status;
      if (k !== 'mgmt') putM[k] = (await srv.call('PUT', P, { ...o, body: { project: 'syn-project', department: 'sales' } })).status;
    }
    check(show(getM) === show({ token: 403, rootAdmin: 403, alpha: 403, beta: 403, mgmt: 200, anon: 401, crossSf: 403 }) && show(putM) === show({ token: 403, rootAdmin: 403, alpha: 403, beta: 403, anon: 401, crossSf: 403 }),
      '对照表：只有管理层看得到、改得了；管理口令、系统管理员、领域负责人、普通员工 403；匿名 401；跨站 403', show({ getM, putM }));
    const before = (await srv.call('GET', P, who.mgmt)).json;
    const sp = before?.projects?.find((p) => p.project === 'syn-project');
    const claimTitle = '合成依据：样品要复检';
    const betaBefore = titles(await list(who.beta));
    check(sp && sp.department === null && sp.items === 2 && (before.log ?? []).length === 0 && !betaBefore.includes(claimTitle),
      '还没设：条目里出现过的项目列出来（没对到领域、两条），没有改动记录（上面被拒的都没记）；依据只给管理层', show({ before, betaBefore }));
    const set = await srv.call('PUT', P, { ...who.mgmt, body: { project: 'syn-project', department: 'sales' } });
    const again = await srv.call('PUT', P, { ...who.mgmt, body: { project: 'syn-project', department: 'sales' } });
    const bL = await list(who.beta), aL = await list(who.alpha);
    const claimKey = keyOf(claimTitle);
    const bD = await srv.call('GET', `/api/knowledge/${claimKey}`, who.beta), aD = await srv.call('GET', `/api/knowledge/${claimKey}`, who.alpha);
    check(set.status === 200 && set.json?.changed === true && again.json?.changed === false && (again.json?.log ?? []).length === 1
      && titles(bL).includes(claimTitle) && !titles(bL).includes('合成经验：只给管理层') && bL.json.items.find((i) => i.title === claimTitle)?.scope_label === '合成销售部'
      && !titles(aL).includes(claimTitle) && bD.status === 200 && aD.status === 404,
      '设成销售领域（部门迁来的同名领域）：销售领域的负责人看得到依据（列表、详情，说法是领域名）；普通员工还是看不到；自己给了 restricted 的那条不受对照影响；同样再设一次不记',
      show({ set: set.status, again: again.json?.changed, beta: titles(bL), alpha: titles(aL), bD: bD.status, aD: aD.status }));
    // 别的领域 syn-area 也能对：领域成员 alpha 看得到（列表、详情，说法是领域名），销售领域的负责人 beta 看不到
    const toArea = await srv.call('PUT', P, { ...who.mgmt, body: { project: 'syn-project', department: 'syn-area' } });
    const aArea = await list(who.alpha), bArea = await list(who.beta);
    const aAreaD = await srv.call('GET', `/api/knowledge/${claimKey}`, who.alpha), bAreaD = await srv.call('GET', `/api/knowledge/${claimKey}`, who.beta);
    check(toArea.status === 200 && toArea.json?.changed === true && titles(aArea).includes(claimTitle) && aArea.json.items.find((i) => i.title === claimTitle)?.scope_label === '合成领域甲'
      && aAreaD.status === 200 && !titles(bArea).includes(claimTitle) && bAreaD.status === 404 && !titles(aArea).includes('合成经验：只给管理层')
      && show((toArea.json?.departments ?? []).map((d) => d.id)) === show(['ops', 'sales', 'syn-area']),
      '对到另一个领域 syn-area：领域成员看得到依据（说法是领域名），别的领域的人看不到；能选的是没撤的领域',
      show({ toArea: toArea.status, alpha: titles(aArea), beta: titles(bArea), aAreaD: aAreaD.status, bAreaD: bAreaD.status, opts: (toArea.json?.departments ?? []).map((d) => d.id) }));
    const bad = {
      missingDept: (await srv.call('PUT', P, { ...who.mgmt, body: { project: 'syn-project', department: 'nope' } })).status,
      badDept: (await srv.call('PUT', P, { ...who.mgmt, body: { project: 'syn-project', department: 'dept:sales' } })).status,
      emptyProject: (await srv.call('PUT', P, { ...who.mgmt, body: { project: '', department: 'sales' } })).status,
      ctrlProject: (await srv.call('PUT', P, { ...who.mgmt, body: { project: 'a\nb', department: 'sales' } })).status,
      noBody: (await srv.call('PUT', P, { ...who.mgmt, body: { project: 'syn-project' } })).status,
    };
    check(show(bad) === show({ missingDept: 404, badDept: 400, emptyProject: 400, ctrlProject: 400, noBody: 400 }),
      '对照的写法：领域不存在 404；写成 dept:、空项目名、带控制字符、缺 department 都 400', show(bad));
    // 对到的领域撤了：对照不再生效（回到只给管理层，领域成员也看不到了），对照表上标出领域不在了；撤了的领域也选不了
    seed.run((d) => d.prepare("INSERT INTO areas (id, name, status, source, created_at, created_by, updated_at, updated_by) VALUES ('syn-gone', '合成临时领域', 'active', 'manual', 0, 'cli', 0, 'cli')").run());
    const goneMember = await issue('user:alpha', 'area-member', 'area:syn-gone');
    const toGone = await srv.call('PUT', P, { ...who.mgmt, body: { project: 'syn-project', department: 'syn-gone' } });
    const goneLabelBefore = (await list(who.mgmt)).json?.items?.find((i) => i.title === claimTitle)?.scope_label;
    const aGoneBefore = titles(await list(who.alpha)).includes(claimTitle);
    const retire = { status: seed.run((d) => d.prepare("UPDATE areas SET status = 'retired' WHERE id = 'syn-gone'").run().changes) === 1 ? 200 : 500 };
    const goneLabel = (await list(who.mgmt)).json?.items?.find((i) => i.title === claimTitle)?.scope_label;
    const aGoneAfter = titles(await list(who.alpha)).includes(claimTitle);
    const goneRow = (await srv.call('GET', P, who.mgmt)).json?.projects?.find((p) => p.project === 'syn-project');
    const toRetired = (await srv.call('PUT', P, { ...who.mgmt, body: { project: 'syn-other', department: 'syn-gone' } })).status;
    check(goneMember === 200 && toGone.status === 200 && goneLabelBefore === '合成临时领域' && aGoneBefore && retire.status === 200 && goneLabel === '只给管理层' && !aGoneAfter
      && goneRow?.department === null && goneRow?.department_missing === true && toRetired === 404,
      '对到的领域撤了：对照不再生效，依据回到只给管理层（这个领域的成员也看不到了）；对照表上标出领域不在了；撤了的领域选不了（404）',
      show({ goneMember, toGone: toGone.status, goneLabelBefore, aGoneBefore, retire: retire.status, goneLabel, aGoneAfter, goneRow, toRetired }));
    const clear = await srv.call('PUT', P, { ...who.mgmt, body: { project: 'syn-project', department: null } });
    const bAfter = await list(who.beta);
    const log = clear.json?.log ?? [];
    check(clear.status === 200 && clear.json?.changed === true && !titles(bAfter).includes(claimTitle) && log.length === 4
      && show(log.map((l) => [l.old_department, l.new_department])) === show([['syn-gone', null], ['syn-area', 'syn-gone'], ['sales', 'syn-area'], [null, 'sales']]) && !show(log).includes('user:')
      && show(log.map((l) => [l.old_department_name, l.new_department_name])) === show([['合成临时领域', null], ['合成领域甲', '合成临时领域'], ['合成销售部', '合成领域甲'], [null, '合成销售部']])
      && log.every((l) => l.by_name === 'Synthetic no-flag')
      && show((clear.json?.departments ?? []).map((d) => d.id)) === show(['ops', 'sales', 'syn-area']) && clear.json.departments.find((d) => d.id === 'sales')?.name === '合成销售部',
      '清掉：依据回到只给管理层；改动记录四行、新的在前，带领域名和改的人的名字（撤了的领域照写名字，不露主体标识），被拒的、写坏了的、没变的都没记；能选的是没撤的领域，撤了的不在里面',
      show({ clear: clear.status, beta: titles(bAfter), log }));
    // #1222：未对应领域的项目返回非空 suggested_department（含纯中文理由、不露 dept:），对应后置为 null
    seed.run((d) => d.prepare(
      `INSERT INTO knowledge_items (kind, ygl_id, key, title, scope, project, tags, updated, seen_at)
       VALUES ('note', 'suggest-fixture-1', 'suggestFixtureKey00001', '合成线索：销售跟进记录', 'dept:sales', 'syn-suggest-proj', 'sales', '2026-11-15T08:00:00Z', 1)`
    ).run());
    try {
      const sugBefore = (await srv.call('GET', P, who.mgmt)).json?.projects?.find((p) => p.project === 'syn-suggest-proj');
      const sugSet = await srv.call('PUT', P, { ...who.mgmt, body: { project: 'syn-suggest-proj', department: 'sales' } });
      const sugAfter = sugSet.json?.projects?.find((p) => p.project === 'syn-suggest-proj');
      check(sugBefore?.department === null && sugBefore?.suggested_department?.id === 'sales'
        && sugBefore?.suggested_department?.name === '合成销售部'
        && typeof sugBefore?.suggested_department?.reason === 'string' && sugBefore.suggested_department.reason.length > 0
        && !sugBefore.suggested_department.reason.includes('dept:')
        && sugSet.status === 200 && sugAfter?.department?.id === 'sales' && sugAfter?.suggested_department === null,
        '建议领域契约：未对应领域的项目返回非空 suggested_department（带纯中文理由、不露 dept:），对应领域后返回 null',
        show({ sugBefore, sugAfter }));
    } finally {
      seed.run((d) => {
        d.prepare("DELETE FROM knowledge_items WHERE ygl_id = 'suggest-fixture-1'").run();
        d.prepare("DELETE FROM knowledge_project_depts WHERE project = 'syn-suggest-proj'").run();
      });
    }
  }

  // ---------- 五、来源坏了 ----------
  {
    const starKey = keyOf('合成经验：全公司'), salesKey = keyOf('合成经验：销售部');
    writeFileSync(join(srv.ygl, 'library-fixture.json'), JSON.stringify({ ...FIXTURE, show_fail: 'exit2' }));
    const down = await srv.call('GET', `/api/knowledge/${starKey}`, as(SESSIONS.alpha));
    writeFileSync(join(srv.ygl, 'library-fixture.json'), JSON.stringify({ ...FIXTURE, show_fail: 'gone' }));
    const gone = await srv.call('GET', `/api/knowledge/${salesKey}`, as(SESSIONS.beta));
    const after = titles(await list(as(SESSIONS.beta)));
    check(down.status === 503 && down.json?.error === 'knowledge_unavailable' && gone.status === 404 && !after.includes('合成经验：销售部'),
      '详情现取失败回 503（不当成空）；ygl-trees 说没这一条，回 404 并从目录去掉', show({ down: down.status, gone: gone.status, after }));
    // 六、同步状态只给管理员
    const stOf = async (o) => (await srv.call('GET', '/api/knowledge/status', o)).status;
    const stm = { token: await stOf({ headers: token }), localCli: await stOf({}), rootAdmin: await stOf(as(SESSIONS.admin)), mgmt: await stOf(as(SESSIONS.noAdminFlag)), alpha: await stOf(as(SESSIONS.alpha)),
      anon: await stOf({ headers: REMOTE }), crossSf: await stOf({ headers: { ...token, 'sec-fetch-site': 'cross-site' } }) };
    check(show(stm) === show({ token: 200, localCli: 200, rootAdmin: 200, mgmt: 403, alpha: 403, anon: 401, crossSf: 403 }),
      '同步状态按统一判定（管理类）：管理口令、本机命令行（属主）、持系统管理员预设的人看得到；管理层、普通员工 403；匿名 401；跨站 403', show(stm));
    await stop();
    // 重启：同一个库，键不变；顺带全量对账——ygl-trees 那边删掉了运营部那条，重启后到了全量的时候，目录里要去掉
    {
      const kdb = new DatabaseSync(join(srv.dataDir, 'workbench-market.db'), { timeout: 5000 });
      try { kdb.prepare("UPDATE knowledge_sync SET last_full_at = NULL WHERE kind = 'note'").run(); } finally { kdb.close(); }
    }
    const dropped = { ...FIXTURE, items: { ...FIXTURE.items, note: FIXTURE.items.note.filter((n) => n.id !== 'noteSECRETops') } };
    const again = await boot('main-again', dropped, { data: srv.dataDir });
    for (const deadline = Date.now() + 30000; Date.now() < deadline;) {
      const note = ((await again.call('GET', '/api/knowledge/status', { headers: token })).json?.kinds ?? []).find((k) => k.kind === 'note');
      if (note?.last_full_at) break;
      await sleep(200);
    }
    const againList = (await again.call('GET', '/api/knowledge', { headers: { ...REMOTE, origin: `http://${again.host}`, 'sec-fetch-site': 'same-origin' }, session: SESSIONS.noAdminFlag })).json?.items ?? [];
    const keyAgain = againList.find((i) => i.title === '合成经验：全公司')?.key;
    check(keyAgain === starKey, '重启后同一个库，同一条的键不变（密钥存在库里）', show({ keyAgain, starKey }));
    check(!againList.some((i) => i.title === '合成经验：运营部') && againList.some((i) => i.title === '合成经验：只给管理层'),
      '全量对账：ygl-trees 那边删掉的条目，全量同步后从目录去掉；还在的照留', show(againList.map((i) => i.title)));
    await stop();
  }
  // ---------- 九、判定出错：安全地拒（503），不冒成 500、不放行；没登录照样 401（不进判定） ----------
  {
    const bad = await boot('judgment-fault', FIXTURE, { fault: true });
    const sameF = { origin: `http://${bad.host}`, 'sec-fetch-site': 'same-origin' };
    await bad.call('GET', '/api/auth/viewer', { session: SESSIONS.alpha });
    let anyKey = '';
    for (const deadline = Date.now() + 30000; !anyKey && Date.now() < deadline;) {
      try { const kdb = new DatabaseSync(join(bad.dataDir, 'workbench-market.db'), { timeout: 5000 }); try { anyKey = kdb.prepare("SELECT key FROM knowledge_items WHERE scope = '*' LIMIT 1").get()?.key ?? ''; } finally { kdb.close(); } } catch { /* 表还没建 */ }
      if (!anyKey) await sleep(200);
    }
    const m = {
      statusAnon: (await bad.call('GET', '/api/knowledge/status', { headers: REMOTE })).status,
      statusToken: (await bad.call('GET', '/api/knowledge/status', { headers: token })).status,
      listAnon: (await bad.call('GET', '/api/knowledge', { headers: REMOTE })).status,
      listAlpha: (await bad.call('GET', '/api/knowledge', { headers: { ...REMOTE, ...sameF }, session: SESSIONS.alpha })).status,
      detailAlpha: (await bad.call('GET', `/api/knowledge/${anyKey}`, { headers: { ...REMOTE, ...sameF }, session: SESSIONS.alpha })).status,
      mapAnon: (await bad.call('GET', '/api/knowledge/project-depts', { headers: REMOTE })).status,
      mapPutAnon: (await bad.call('PUT', '/api/knowledge/project-depts', { headers: { ...REMOTE, origin: `http://${bad.host}` }, body: { project: 'x', department: null } })).status,
      mapAlpha: (await bad.call('GET', '/api/knowledge/project-depts', { headers: { ...REMOTE, ...sameF }, session: SESSIONS.alpha })).status,
    };
    check(anyKey && show(m) === show({ statusAnon: 401, statusToken: 503, listAnon: 401, listAlpha: 503, detailAlpha: 503, mapAnon: 401, mapPutAnon: 401, mapAlpha: 503 }),
      '判定出错：同步状态、列表、详情、对照表都回 503（不冒成 500、不放行）；没登录照样 401，不进判定（启动自检那一行也过得了）', show({ m, anyKey: !!anyKey }));
    await stop();
  }

  // ---------- 七、没接入：ygl-trees 不在、太旧、契约不对、工作区没设——启动不受影响、自检不红，接口照常回空列表加「未接入」，同一个原因只告警一次 ----------
  const cases = [
    ['exit2', { ...FIXTURE, fail: 'exit2' }, {}, [], 'exit'],
    ['notjson', { ...FIXTURE, fail: 'notjson' }, {}, [], 'not_json'],
    ['contract', { ...FIXTURE, contract: 'ygl-library/2' }, {}, [], 'contract_unsupported'],
    ['old-cli', { ...FIXTURE, fail: 'unknowncmd' }, {}, [], 'exit'],
    ['no-cli', FIXTURE, { WM_YGL_CLI: join(OUT, 'nowhere', 'bin.cjs') }, [], 'no_cli'],
    ['no-home', FIXTURE, {}, ['YGL_HOME'], 'no_home'],
  ];
  for (const [mode, fixture, env, drop, want] of cases) {
    const bad = await boot(`bad-${mode}`, fixture, { env, dropEnv: drop });
    const sameB = { origin: `http://${bad.host}`, 'sec-fetch-site': 'same-origin' };
    const health = await bad.call('GET', '/api/health');
    const l = await bad.call('GET', '/api/knowledge', { headers: { ...REMOTE, ...sameB }, session: SESSIONS.noAdminFlag });
    const st = (await bad.call('GET', '/api/knowledge/status', { headers: token })).json?.kinds ?? [];
    const warns = bad.log().split('\n').filter((line) => line.includes('[knowledge] 经验库这一轮没同步上'));
    check(health.status === 200 && !bad.log().includes('startup-refused') && /"id":"market\.knowledge\.anonymous-read"[^}]*"verdict":"pass"/.test(bad.log())
      && l.status === 200 && (l.json?.items ?? []).length === 0 && l.json?.source === 'not_connected' && !l.text.includes(want)
      && st.every((k) => k.last_error === want) && warns.length === 1 && !warns[0].includes(bad.ygl),
      `没接入（${mode}）：启动照常、自检不红；接口回空列表、source=not_connected、不带原因；管理员看得到原因 ${want}；四类同一个原因只告警一次、不带路径`,
      show({ health: health.status, status: l.status, source: l.json?.source, errors: st.map((k) => k.last_error), warns }));
    if (mode === 'exit2') {
      // 全新的库、谁都没发过授予：同步状态（没接入时管理员要靠它看原因）本机命令行（属主）、管理口令看得到。
      // 身份来源自己说是管理员的人不算管理员（Odoo 下线起管理员只认授予），和普通员工一样 403
      const stOf = async (o) => (await bad.call('GET', '/api/knowledge/status', o)).status;
      const fresh = { localCli: await stOf({}), odooAdmin: await stOf({ headers: { ...REMOTE, ...sameB }, session: SESSIONS.admin }), token: await stOf({ headers: token }),
        alpha: await stOf({ headers: { ...REMOTE, ...sameB }, session: SESSIONS.alpha }) };
      check(show(fresh) === show({ localCli: 200, odooAdmin: 403, token: 200, alpha: 403 }),
        '全新的库：本机命令行、管理口令看得到同步状态；身份来源自称的管理员（没有授予）、普通员工 403', show(fresh));
    }
    await stop();
  }
} catch (e) {
  fail++;
  console.log(`  ✗ 没跑完：${e?.stack ?? e}`);
} finally {
  await stop();
  rmSync(OUT, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`knowledge-test: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
