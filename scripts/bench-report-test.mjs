#!/usr/bin/env node
/**
 * 报告第 1 步 PR B（docs/report-step1.md 第二节第 2 小节、第三节、第四节）：台对维度的绑定、按绑定生成并冻结报告、论断、读报告。
 * 起隔离实例（假的登录提供方，NODE_ENV=test），起法照 scripts/bench-card-test.mjs。合成数据：一个台、一份订单数据集、一份带「月份」筛选的视图，
 * 一个跨领域维度（本机命令行建、发模板，另一个属主复核后生效），一个属于 zeta 领域的维度（这个台没绑领域，用不了）。
 *
 *   G1 绑定：管理层绑成；普通员工（没有台上的授予）403；绑的槽缺、多、列对不上、参数引用模板没有的输入、块是表单或不存在：400；base 对不上 409；
 *      维度不存在 404、属于别的领域 409、没有生效模板 409
 *   G2 （#6）生成请求里带来源（视图版本、哈希、行数）、producer_kind 等：400 不认识的键，不被采纳；来源由服务端填（视图版本、sha256、行数对得上）
 *   G3 （#7）数据槽取到的行比 max_rows 多（截断）：拒，不出半份报告；列类型和模板不合（绑到别的类型的列上）：生成时拒
 *   G4 （#8）论断：条数不在模板范围内、类别不认识、正文空、依据指报告里没有的行：400；合格的冻结下来，claim_key 是「类别-序号」
 *   G5 （#9）生成之后台里数据变了、视图改了版：已冻结的报告逐字不变；再生成一份，来源的视图版本、哈希、行数都不同
 *   G6 更正：supersedes 接链头成；接已经被更正过的 409；接别的事物 409；清单里标被谁更正了
 *   G7i（#1194 增量复评）换版后更正链 404/409 不留绑定、报告、论断
 *   G7e–h（#1194 评审）绑定引用的字段被删 409 不续绑；被拒的生成不写绑定；并发生成只续一版；参数变了 409
 *   G7 （#1118 第 3 项）发版/复核带 activate 一步生效（要复核的整笔 409 不发）；槽和参数没变时绑定自动跟到新版，槽变了 409 列出变了的槽；
 *   G7 旧说明：模板换了版本（判据类、复核后生效）：旧绑定生成 409，要重新绑
 *   D1 （#1118 第 4 项）试算 dry_run: true：200、没有编号、带样稿和论断；报告表、论断表、清单都不变；重复试算一致；不合格的试算照常 400；
 *      更正链照正式那一套核（分叉 409、不存在 404、接链头成）；dry_run 写法不对 400；没权限的照样 403；试算之后正式生成的编号接着上一份
 *   G8 读：管理层读得到清单和单份；普通员工 403；没登录 401；不存在的 404
 *   L1 （#1118 第 2 项）报告清单不再手填（#1197 评审：导出、行详情同受报告读权限；出报告推进变更游标）：只读系统数据集 _reports 一份报告一行（结论、下一步、层、被谁更正）；出报告自动多一行；不能读报告的人看不到；不能做表单、不能被报告绑定
 *   P1（#994）真实写路径建出来的台库：报告族 15 条只增守护全部在位（只读核账，server/src/services/bench-report-guards.ts）
 *   G9 （#17）删卡片：台库里只有报告也算有数据，409 的规模里有报告份数，不带正文
 *   R1 回应：理由必填、立场照模板、回应者／类别／位置由服务端填；R2 未处理的反驳（人的链头、改主意接链头、不分叉）；
 *   R3 MCP 生成、回应记 AI，AI 的反驳不算；R4 被更正之后旧报告上的不算；R5 回应、报告、论断不能改不能删
 *   R6（#932 独立验收）能回应读不了的 404 和不存在一样；MCP 回应要有 report_get 授予；一个人一条链；接别人链头 409；对整份报告的反驳算
 *   R6e（#932 统筹）报告清单不越界：别的台的清单、按事物筛都 403、没有条数；MCP 只能列有授予的台
 *   R6d（属主 2026-11-21：收窄）回应记的位置只含管得到这个台的授予：别的领域的不记，台绑到那个领域以后才记
 *   R7（PR D）入口的 can.reports、can.respond 和接口同一套判法；读报告带回模板的立场和论断类别名、回应标出 mine；
 *   R7b（#937 统筹）读、清单带给人看的名字（维度、人、位置、来源视图），页面据此不露内部标识；
 *   N1（#965 y3）名字取不到给 null，不退回内部串
 *   G12（#930 统筹验收）产出方只有 person 记 human；带报告动作的自定义角色两人放行：提议没放行、授予没放行都不生效
 *   G11（#930 独立验收）只能看台的人读报告、生成、绑定 403；冻结后补论断、论断挂到不存在的报告都拒；三张冻结的表在库里 UPDATE、DELETE、INSERT OR REPLACE 都拒
 *   F（A～D 验收建议的补测）F1 预设 member 读不了报告；F2 领域授予读得了、回应得了；F2b 只有 read 档的领域授予读不了；F3 台绑的领域的授予记进位置、别的领域的不记；F4 旧报告带它那一版模板
 *   S （报告第 1 步 F，用例 16）跨台的同一事物 GET /api/report-subjects/:subject：按读者能读的台裁剪；读不到的台上的报告、台名、份数都不出现；没开过台库的台不建库
 *   S4 （#996 验收探针）只有 render、只有 respond 的授予：单台清单 403，跨台清单也读不了（钉住判法是 report-read）
 *   S5 （#996 验收建议①～④）合计是份数不是台数；?limit=1 每台只回 1 份；names 只带本台报告的维度和产出方；没有这件事物报告的台不列
 *   G10 产出方由服务端填：登录的那个人，记 human（数据视图的台只认人，本机命令行、管理口令进不来是既有规矩）
 *
 *   node scripts/bench-report-test.mjs
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { request as httpRequest, createServer as createHttpServer } from 'node:http';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from './owned-script-fixture.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';
import { areaSeed } from './lib/area-seed.mjs';
import { REPORT_LIST_CLAIMS_MAX, reportListSource } from '../server/src/services/bench-store-core.ts';
import { freePort } from './lib/free-port.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = process.argv.indexOf('--root');
const ROOT = resolve(arg >= 0 ? process.argv[arg + 1] : join(HERE, '..'));
const OUT = join(HERE, '..', 'tmp', `bench-report-${process.pid}-${Date.now().toString(36)}`);
const PRELOAD = pathToFileURL(join(HERE, 'identity-fake-preload.mjs')).href;
const ADMIN_TOKEN = 'synthetic-bench-report-admin';
const REMOTE = { 'x-forwarded-for': '192.0.2.62' };

let pass = 0, fail = 0;
const check = (ok, label, detail = '') => { if (ok) pass++; else fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${ok || !detail ? '' : `（${typeof detail === 'string' ? detail : JSON.stringify(detail)}）`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const running = [];
async function boot(name, extraEnv = {}, { expectFail = false } = {}) {
  const port = await freePort();
  const data = join(OUT, name, 'data'), home = join(OUT, name, 'home'), ext = join(OUT, name, 'ext');
  for (const d of [data, home, ext]) mkdirSync(d, { recursive: true });
  const env = {};
  for (const k of ['SystemRoot', 'WINDIR', 'PATH', 'PATHEXT', 'TEMP', 'TMP']) if (process.env[k]) env[k] = process.env[k];
  Object.assign(env, { HOME: home, PORT: String(port), WM_CONTROL_PORT: '0', DATA_DIR: data, NODE_ENV: 'test', MCP_GATEWAY: 'on', ADMIN_TOKEN, REDIS_URL: '', IDENTITY_SEAM_ROOT: ROOT, IDENTITY_FAKE_ADMIN_GRANT: 'admin', WM_EXTENSIONS_DIR: ext, ...extraEnv });
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', PRELOAD, 'src/index.ts'], { cwd: join(ROOT, 'server'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => { log += String(d); });
  child.stderr.on('data', (d) => { log += String(d); });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + (expectFail ? 20000 : 40000);
  let ready = false;
  while (!ready && Date.now() < deadline && child.exitCode === null) {
    try { ready = (await fetch(`${base}/api/health`)).status === 200; } catch { /* 还没起来 */ }
    if (!ready) await sleep(200);
  }
  const exited = () => child.exitCode !== null || child.signalCode !== null;
  const waitExit = (ms) => new Promise((r) => { if (exited()) r(); else { const t = setTimeout(r, ms); child.once('exit', () => { clearTimeout(t); r(); }); } });
  const stop = async () => { if (!exited()) { child.kill('SIGTERM'); await waitExit(3000); } if (!exited()) { child.kill('SIGKILL'); await waitExit(5000); } };
  if (!ready) {
    const selfExit = child.exitCode, listening = await fetch(`${base}/api/health`).then(() => true, () => false);
    await stop();
    if (expectFail) return { failed: true, refused: selfExit !== null && selfExit !== 0 && !listening, log };
    throw new Error(`隔离实例 ${name} 没起来：${log.trim().split('\n').slice(-4).join(' | ') || '没有输出'}`);
  }
  if (expectFail) { await stop(); return { failed: false, log }; }
  /** raw：请求体是原始字节（行的写入）；否则按 JSON 发 */
  const call = async (method, path, { headers = {}, body, raw, session } = {}) => {
    const h = { ...headers };
    if (session) h.cookie = `session_id=${session}`;
    if (raw !== undefined) h['content-type'] = 'application/json';
    else if (body !== undefined) h['content-type'] = 'application/json';
    try {
      const res = await fetch(base + path, { method, headers: h, body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(60000) });
      const text = await res.text();
      let json = null; try { json = JSON.parse(text); } catch { /* 不是 JSON */ }
      return { status: res.status, text, json };
    } catch (e) { return { status: 0, text: String(e?.name ?? e), json: null }; }
  };
  const srv = { name, base, host: new URL(base).host, data, stop, call, log: () => log, db: () => new DatabaseSync(join(data, 'workbench-market.db')) };
  running.push(srv);
  return srv;
}



/** 一份合格的模板（维度的第二版模板）：月份参数、一句摘要、订单明细一个槽（按编号作行键）、封面、表格、合计统计；论断要 1～2 条结论、0～3 条风险 */
const tpl = (over = {}) => ({
  schema_version: 2, title: '合成·月度经营',
  parameters: { period: { type: 'month', required: true } }, fields: { summary: { required: true, max_length: 500 }, subject_name: { required: false, max_length: 120 } },
  slots: {
    orders: { columns: [{ name: 'id', type: 'integer', label: '单号' }, { name: 'amount', type: 'decimal', label: '金额' }], key: ['id'], max_rows: 3, completeness: 'all' },
  },
  body: [
    { id: 'cover', type: 'cover', title: ['合成经营 ', { ref: { scope: 'parameter', name: 'period' } }], content: [{ ref: { scope: 'field', name: 'summary' } }] },
    { id: 'detail', type: 'section', title: ['明细'], children: [{ id: 'tbl', type: 'data-view', component: 'table', data: 'orders', props: { columns: ['id', 'amount'] } }] },
  ],
  claims: [{ kind: 'conclusion', label: '结论', min: 1, max: 2 }, { kind: 'risk', label: '风险', min: 0, max: 3 }],
  responses: { stances: ['agree', 'dispute', 'supplement'], reason_required: true },
  gate: { open_dispute_blocks_acceptance: false },
  ...over,
});
const VIEW = { title: '合成订单台', views: [{ key: 'board', title: '看板', blocks: [
  { type: 'filter-bar', fields: [{ name: 'month', kind: 'month' }] },
  { type: 'table', title: '订单', query: { dataset: 'orders', filter: [{ col: 'day', op: 'prefix', value: '$month' }], sort: [{ col: 'id' }] } },
  { type: 'form', dataset: 'orders', fields: ['id', 'day', 'amount'] },
] }] };
const BINDING = { orders: { view: 'board', block: 1, params: { month: { ref: { scope: 'parameter', name: 'period' } } }, columns: { id: 'id', amount: 'amount' } } };
const INPUTS = { parameters: { period: '2026-11' }, fields: { summary: '本月合成摘要' } };
const CLAIMS = [{ kind: 'conclusion', text: '本月合成结论', basis: [{ slot: 'orders', key: [1] }] }];

try {
  const srv = await boot('on', { WM_BENCH_VIEWS: 'on' });
  const db = srv.db();
  const P = { boss: SESSIONS.alpha, member: SESSIONS.beta, sys: SESSIONS.admin };
  for (const s of Object.values(P)) await srv.call('GET', '/api/auth/viewer', { session: s });
  const same = { origin: `http://${srv.host}`, 'sec-fetch-site': 'same-origin' };
  const who = (session) => ({ headers: { ...REMOTE, ...same }, session });
  const boss = who(P.boss), member = who(P.member), sys = who(P.sys);
  const activate = async (body) => { const d = await srv.call('POST', '/api/grants', { body: { reason: '合成：报告', ...body } }); const id = d.json?.grant?.id; await srv.call('POST', `/api/grants/${id}/submit`); const a = await srv.call('POST', `/api/grants/${id}/approve`); return a.status === 200; };
  const sysId = db.prepare("SELECT id FROM principals WHERE id LIKE '%root-admin%'").get()?.id;
  const g1 = await activate({ principal: 'user:alpha', role: 'management', scope: '*' });
  const g2 = await activate({ principal: sysId, role: 'owner', scope: '*' });
  // 判据类模板版本要作者以外、认得出的人复核（#926 验收）：本机命令行不能发判据类版本，所以由 alpha（另授属主）在浏览器里发、sys 复核
  const g3 = await activate({ principal: 'user:alpha', role: 'owner', scope: '*' });
  const pub = (id, body) => srv.call('POST', `/api/report-dimensions/${id}/templates`, { ...boss, body });
  const bv = (opts, method, path, body) => srv.call(method, `/api/bench-views${path}`, { ...opts, ...(body === undefined ? {} : { body }) });
  const cli = (method, path, body) => srv.call(method, path, body === undefined ? {} : { body });
  // 台、数据集、视图
  const mk = await bv(boss, 'POST', '', { slug: 'synth-orders', title: '合成订单台' });
  await bv(boss, 'PUT', '/synth-orders/datasets/orders', { key: ['id'], columns: [{ name: 'id', type: 'integer', label: '单号' }, { name: 'day', type: 'date', label: '日期' }, { name: 'amount', type: 'decimal', label: '金额' }] });
  const rows = (data, op = 'replace') => srv.call('POST', `/api/bench-views/synth-orders/datasets/orders/rows?op=${op}`, { ...boss, raw: JSON.stringify(data) });
  await rows([{ id: 1, day: '2026-11-03', amount: 100.5 }, { id: 2, day: '2026-11-09', amount: 20 }, { id: 3, day: '2026-10-30', amount: 7 }]);
  const vput = await bv(boss, 'PUT', '/synth-orders/view', { doc: VIEW, base: 0, note: '合成' });
  // 维度：跨领域的 monthly（本机命令行建，alpha 发模板，属主 sys 复核后生效）；属于 zeta 领域的 zdim
  await cli('POST', '/api/report-dimensions', { id: 'monthly', title: '合成月度经营' });
  const t1 = await pub('monthly', { body: tpl() });
  const rv = await srv.call('POST', '/api/report-dimensions/monthly/templates/1/review', { ...sys, body: {} });
  const ac = await cli('POST', '/api/report-dimensions/monthly/activate', { version: 1 });
  await cli('POST', '/api/report-dimensions', { id: 'pending', title: '合成还没生效' });
  await cli('POST', '/api/areas', { id: 'zeta', name: '合成己领域' });
  await cli('POST', '/api/report-dimensions', { id: 'zdim', title: '合成 zeta 的维度', area: 'zeta' });
  // zdim 也给一版生效的模板：G1 里它被拒，只能是因为「属于别的领域」，不是因为没有生效模板（变异 b7 存活后补）
  await pub('zdim', { body: tpl() });
  const zrv = await srv.call('POST', '/api/report-dimensions/zdim/templates/1/review', { ...sys, body: {} });
  const zac = await cli('POST', '/api/report-dimensions/zdim/activate', { version: 1 });
  check(g1 && g2 && g3 && mk.status === 201 && vput.status === 200 && t1.status === 201 && rv.status === 200 && ac.status === 200 && zrv.status === 200 && zac.status === 200,
    '（准备）管理层、属主；台、数据集（11 月两行、10 月一行）、视图；跨领域维度 monthly 第 1 版复核后生效', { g1, g2, mk: mk.status, vput: vput.status, t1: t1.status, rv: rv.text?.slice(0, 160), ac: ac.status });

  console.log('G1 绑定');
  const bind = (opts, slots, base = 0, dim = 'monthly') => bv(opts, 'PUT', `/synth-orders/reports/${dim}/binding`, { base, slots });
  {
    const byMember = await bind(member, BINDING);
    const bad = {
      missing: (await bind(boss, {})).status,
      extra: (await bind(boss, { ...BINDING, other: BINDING.orders })).status,
      colMissing: (await bind(boss, { orders: { ...BINDING.orders, columns: { id: 'id' } } })).status,
      paramUnknown: (await bind(boss, { orders: { ...BINDING.orders, params: { month: { ref: { scope: 'parameter', name: 'nope' } } } } })).status,
      formBlock: (await bind(boss, { orders: { ...BINDING.orders, block: 2 } })).status,
      noBlock: (await bind(boss, { orders: { ...BINDING.orders, block: 9 } })).status,
      noView: (await bind(boss, { orders: { ...BINDING.orders, view: 'ghost' } })).status,
      unknownKey: (await bv(boss, 'PUT', '/synth-orders/reports/monthly/binding', { base: 0, slots: BINDING, kind: 'x' })).status,
    };
    const zr = await bind(boss, BINDING, 0, 'zdim');
    const dims = { ghost: (await bind(boss, BINDING, 0, 'ghost')).status, zeta: zr.status, zetaWhy: /属于别的领域/.test(zr.text), pending: (await bind(boss, BINDING, 0, 'pending')).status };
    const ok1 = await bind(boss, BINDING);
    const stale = await bind(boss, BINDING, 0);
    const got = await bv(boss, 'GET', '/synth-orders/reports/monthly/binding');
    check(byMember.status === 403 && Object.values(bad).every((s) => s === 400) && dims.ghost === 404 && dims.zeta === 409 && dims.zetaWhy && dims.pending === 409
        && ok1.status === 200 && ok1.json?.binding?.version === 1 && ok1.json?.binding?.template_version === 1 && stale.status === 409 && got.json?.binding?.version === 1,
      'G1 普通员工绑 403；槽缺、多、列对不上、参数引用模板没有的输入、块是表单、块不存在、视图不存在、不认识的键 400；维度不存在 404、属于别的领域（有生效模板，拒的原因就是领域）409、没有生效模板 409；管理层绑成第 1 版；base 对不上 409；读回第 1 版',
      { byMember: byMember.status, bad, dims, ok1: ok1.text?.slice(0, 200), stale: stale.status });
  }

  console.log('G2 来源由服务端填');
  const gen = (opts, body) => bv(opts, 'POST', '/synth-orders/reports', body);
  const G = (over = {}) => ({ dimension: 'monthly', subject: 'card:synth-orders@2026-11', inputs: INPUTS, claims: CLAIMS, ...over });
  let first;
  {
    const smuggled = {
      sources: (await gen(boss, { ...G(), sources: [{ slot: 'orders', rows: 999 }] })).status,
      producerKind: (await gen(boss, { ...G(), producer_kind: 'human' })).status,
      viewSha: (await gen(boss, { ...G(), view_sha256: 'f'.repeat(64) })).status,
      expected: (await gen(boss, { ...G(), expected_rows: 2 })).status,
    };
    first = await gen(boss, G());
    const src = first.json?.report?.sources?.[0];
    check(Object.values(smuggled).every((s) => s === 400) && first.status === 201 && src?.rows === 2 && src?.view_version === 1 && /^[0-9a-f]{64}$/.test(src?.view_sha256 ?? '') && src?.view === 'board' && src?.block === 1,
      'G2 请求里带来源、producer_kind、视图哈希、预期行数：400 不认识的键；合格的生成 201，来源由服务端填（视图第 1 版、哈希、11 月 2 行）', { smuggled, first: first.text?.slice(0, 300) });
  }

  console.log('G3 不出半份报告');
  {
    await rows([{ id: 4, day: '2026-11-20', amount: 1 }, { id: 5, day: '2026-11-21', amount: 2 }], 'append');
    const tooMany = await gen(boss, G({ subject: 'card:synth-orders@2026-11b' }));
    await rows([{ id: 1, day: '2026-11-03', amount: 100.5 }, { id: 2, day: '2026-11-09', amount: 20 }, { id: 3, day: '2026-10-30', amount: 7 }]);
    check(tooMany.status === 400 && /incomplete_data/.test(tooMany.text), 'G3a 11 月有 4 行、槽最多 3 行：取不完就拒（report_incomplete_data），不出半份报告', tooMany.text?.slice(0, 200));
    // 金额那一列绑到日期列上：绑的时候不知道类型（只核写法），生成时按取回的列类型拒
    const rb = await bind(boss, { orders: { ...BINDING.orders, columns: { id: 'id', amount: 'day' } } }, 1);
    const wrongType = await gen(boss, G({ subject: 'card:synth-orders@2026-11t' }));
    const back = await bind(boss, BINDING, 2);
    check(rb.status === 200 && wrongType.status === 400 && /incompatible_column/.test(wrongType.text) && back.status === 200,
      'G3b 槽的「金额」（decimal）绑到日期列：生成时拒（report_incompatible_column）；改回来', { rb: rb.status, wrongType: wrongType.text?.slice(0, 160), back: back.status });
  }

  console.log('G4 论断');
  {
    const bad = {
      none: (await gen(boss, G({ claims: [] }))).text,
      tooMany: (await gen(boss, G({ claims: [CLAIMS[0], CLAIMS[0], CLAIMS[0]] }))).text,
      unknownKind: (await gen(boss, G({ claims: [...CLAIMS, { kind: 'praise', text: '合成' }] }))).text,
      empty: (await gen(boss, G({ claims: [{ kind: 'conclusion', text: '  ' }] }))).text,
      basisMissing: (await gen(boss, G({ claims: [{ kind: 'conclusion', text: '合成', basis: [{ slot: 'orders', key: [3] }] }] }))).text,
      basisSlot: (await gen(boss, G({ claims: [{ kind: 'conclusion', text: '合成', basis: [{ slot: 'ghost', key: [1] }] }] }))).text,
    };
    const codes = Object.fromEntries(Object.entries(bad).map(([k, t]) => [k, (/report_[a-z_]+/.exec(t) ?? [''])[0]]));
    const want = { none: 'report_claim_count', tooMany: 'report_claim_count', unknownKind: 'report_unknown_claim_kind', empty: 'report_invalid_claim_text', basisMissing: 'report_basis_not_in_report', basisSlot: 'report_basis_not_in_report' };
    const keys = (first.json?.claims ?? []).map((c) => c.claim_key);
    check(JSON.stringify(codes) === JSON.stringify(want) && JSON.stringify(keys) === '["conclusion-1"]',
      'G4 论断条数不够、太多、类别不认识、正文空、依据指 10 月那一行（不在这份报告里）、指不存在的槽：各自拦在预期的那一道；合格的冻结成 conclusion-1', { codes, keys });
  }

  console.log('G5 冻结');
  {
    const id = first.json?.report?.id;
    const before = await bv(boss, 'GET', `/synth-orders/reports/${id}`);
    await rows([{ id: 6, day: '2026-11-25', amount: 999 }], 'append');
    const bindingBefore = (await bv(boss, 'GET', '/synth-orders/reports/monthly/binding')).json?.binding;
    const VIEW2 = { ...VIEW, title: '合成订单台·二' };
    const v2 = await bv(boss, 'PUT', '/synth-orders/view', { doc: VIEW2, base: 1, note: '合成二版' });
    const after = await bv(boss, 'GET', `/synth-orders/reports/${id}`);
    const again = await gen(boss, G({ subject: 'card:synth-orders@2026-11c' }));
    const s1 = before.json?.report?.sources?.[0], s2 = again.json?.report?.sources?.[0];
    const bindingAfter = (await bv(boss, 'GET', '/synth-orders/reports/monthly/binding')).json?.binding;
    check(before.status === 200 && after.text === before.text && v2.status === 200 && again.status === 201 && s2?.rows === 3 && s2?.view_version === 2 && s2?.view_sha256 !== s1?.view_sha256
        && bindingAfter?.version === bindingBefore?.version + 1 && bindingAfter?.template_version === bindingBefore?.template_version
        && bindingAfter?.view_version === 2 && bindingAfter?.view_sha256 === s2?.view_sha256 && JSON.stringify(bindingAfter?.slots) === JSON.stringify(bindingBefore?.slots)
        && JSON.stringify(after.json?.report?.body).includes('100.5') && !JSON.stringify(after.json?.report?.body).includes('999'),
      'G5 台里加了一行、视图改到第 2 版：已冻结的报告逐字不变；再生成一份，来源是视图第 2 版、哈希不同、3 行', { v2: v2.status, s1, s2 });
  }

  console.log('G6 更正');
  {
    const id = first.json?.report?.id;
    const fix = await gen(boss, G({ supersedes: id }));
    const forked = await gen(boss, G({ supersedes: id }));
    const otherSubject = await gen(boss, G({ subject: 'card:other', supersedes: fix.json?.report?.id }));
    const ghost = await gen(boss, G({ supersedes: 99999 }));
    const list = await bv(boss, 'GET', '/synth-orders/reports?subject=card:synth-orders@2026-11');
    const old = (list.json?.reports ?? []).find((r) => r.id === id);
    check(fix.status === 201 && forked.status === 409 && otherSubject.status === 409 && ghost.status === 404 && old?.superseded_by === fix.json?.report?.id && list.json?.reports?.length === 2,
      'G6 更正链头成；再更正同一份（分叉）409；更正别的事物的 409；不存在的 404；清单里旧那份标着被谁更正了', { fix: fix.status, forked: forked.status, otherSubject: otherSubject.status, ghost: ghost.status, old });
  }

  console.log('D1 试算不落库（#1118 第 4 项）');
  {
    const storeCounts = () => { const d = new DatabaseSync(join(srv.data, 'bench-stores', 'synth-orders.sqlite'), { readOnly: true }); try { return { reports: d.prepare('SELECT COUNT(*) AS n, COALESCE(MAX(id), 0) AS max FROM bs_reports').get(), claims: d.prepare('SELECT COUNT(*) AS n FROM bs_report_claims').get().n }; } finally { d.close(); } };
    const before = storeCounts();
    const listBefore = (await bv(boss, 'GET', '/synth-orders/reports')).text;
    const dry = await gen(boss, G({ subject: 'card:synth-orders@dry', dry_run: true }));
    const dry2 = await gen(boss, G({ subject: 'card:synth-orders@dry', dry_run: true }));
    const src = dry.json?.report?.sources?.[0];
    check(dry.status === 200 && dry.json?.dry_run === true && !('id' in (dry.json?.report ?? {})) && JSON.stringify(dry.json?.report?.body ?? '').includes('100.5') && src?.rows === 3 && /^[0-9a-f]{64}$/.test(dry.json?.report?.content_sha256 ?? '')
        && (dry.json?.claims ?? []).map((c) => c.claim_key).join() === 'conclusion-1' && dry2.status === 200 && dry2.json?.report?.content_sha256 === dry.json?.report?.content_sha256,
      'D1 试算成功：200、dry_run true、没有编号，带冻结样稿（来源 3 行）和论断；同样的请求再试一次，样稿哈希一样', { dry: dry.text?.slice(0, 240), dry2: dry2.status });
    const bad = await gen(boss, G({ subject: 'card:synth-orders@dry', claims: [], dry_run: true }));
    const badFlag = await gen(boss, G({ subject: 'card:synth-orders@dry', dry_run: 'yes' }));
    const memberDry = await gen(member, G({ subject: 'card:synth-orders@dry', dry_run: true }));
    check(bad.status === 400 && /report_claim_count/.test(bad.text) && badFlag.status === 400 && memberDry.status === 403,
      'D1 不合格的试算照正式那一道拒（论断条数 400）；dry_run 不是 true/false 的 400；没有生成权的人试算 403', { bad: bad.status, badFlag: badFlag.status, memberDry: memberDry.status });
    const chain = (await bv(boss, 'GET', '/synth-orders/reports?subject=card:synth-orders@2026-11')).json?.reports ?? [];
    const old = chain.find((r) => r.superseded_by), head = chain.find((r) => !r.superseded_by);
    const forked = await gen(boss, G({ supersedes: old?.id, dry_run: true }));
    const ghost = await gen(boss, G({ supersedes: 99999, dry_run: true }));
    const other = await gen(boss, G({ subject: 'card:other', supersedes: head?.id, dry_run: true }));
    const onHead = await gen(boss, G({ supersedes: head?.id, dry_run: true }));
    check(!!old && !!head && forked.status === 409 && ghost.status === 404 && other.status === 409 && onHead.status === 200 && onHead.json?.report?.supersedes === head?.id,
      'D1 试算照正式那一套核更正链：更正已被更正的 409、不存在的 404、别的事物 409；接链头试算成功', { forked: forked.status, ghost: ghost.status, other: other.status, onHead: onHead.status });
    const after = storeCounts();
    const listAfter = (await bv(boss, 'GET', '/synth-orders/reports')).text;
    check(JSON.stringify(after) === JSON.stringify(before) && listAfter === listBefore,
      'D1 以上全部试算（成功、重复、失败、更正链）之后：报告表、论断表的行数和最大编号不变，清单逐字不变', { before, after });
    const real = await gen(boss, G({ subject: 'card:synth-orders@dry' }));
    check(real.status === 201 && real.json?.report?.id === before.reports.max + 1 && storeCounts().reports.n === before.reports.n + 1,
      'D1 试算之后正式生成：201，编号紧接试算前的最后一份（试算没有占号），清单多一份', { real: real.status, id: real.json?.report?.id, max: before.reports.max });
  }

  console.log('G7 模板换版（#1118 第 3 项：一步生效、槽不变绑定自动跟上）');
  {
    const tplStatus = async (v) => (await srv.call('GET', `/api/report-dimensions/monthly/templates/${v}`, boss)).status;
    const pubBy = (opts, body) => srv.call('POST', '/api/report-dimensions/monthly/templates', { ...opts, body });
    const bindingNow = async () => (await bv(boss, 'GET', '/synth-orders/reports/monthly/binding')).json?.binding;
    const v2body = tpl({ claims: [{ kind: 'conclusion', label: '结论', min: 1, max: 1 }] });
    // 另一个人（sys）先发判据变了的第 2 版、不生效；boss（属主）再发同判据的一版并带 activate：作者不只他一个，属主豁免不适用、也没人复核过——
    // 整笔 409，第 3 版没写进去
    const t2 = await pubBy(sys, { body: v2body });
    const t2a = await pub('monthly', { body: v2body, activate: true });
    const v3Missing = await tplStatus(3);
    const badFlag = await pub('monthly', { body: v2body, activate: 'yes' });
    const activeBefore = (await srv.call('GET', '/api/report-dimensions/monthly', boss)).json?.dimension?.active_version;
    // 复核带 activate：boss 不是第 2 版的作者，复核通过即生效
    const rv2 = await srv.call('POST', '/api/report-dimensions/monthly/templates/2/review', { ...boss, body: { activate: true } });
    check(t2.status === 201 && t2.json?.template?.version === 2 && !t2.json?.dimension && t2a.status === 409 && /report_template_unreviewed/.test(t2a.text) && v3Missing === 404 && badFlag.status === 400
        && activeBefore === 1 && rv2.status === 200 && rv2.json?.dimension?.active_version === 2,
      'G7a 判据变了、没人复核的版本发版带 activate：409，这一版没发（第 3 版不存在），生效版不动；activate 写法不对 400；作者以外的人复核带 activate：复核通过即生效（第 2 版）', { t2: t2.status, t2a: t2a.text?.slice(0, 160), v3Missing, badFlag: badFlag.status, activeBefore, rv2: rv2.text?.slice(0, 160) });
    // 槽和参数没变：照第 1 版绑的直接生成，绑定自动跟到第 2 版（追加一版、记生成的人）
    const b1 = await bindingNow();
    const carried = await gen(boss, G({ subject: 'card:synth-orders@2026-11d' }));
    const b2 = await bindingNow();
    const again = await gen(boss, G({ subject: 'card:synth-orders@2026-11e' }));
    const b2b = await bindingNow();
    check(b1?.template_version === 1 && carried.status === 201 && carried.json?.report?.template_version === 2 && b2?.version === b1.version + 1 && b2?.template_version === 2
        && JSON.stringify(b2?.slots) === JSON.stringify(b1?.slots) && carried.json?.report?.binding_version === b2.version && again.status === 201 && b2b?.version === b2.version,
      'G7b 模板换版但槽和参数没变：不用重绑，生成成（报告记模板第 2 版），绑定自动追加一版跟到第 2 版、槽原样；再生成不再追加', { b1: b1?.version, carried: carried.text?.slice(0, 160), b2: [b2?.version, b2?.template_version], b2b: b2b?.version });
    // 只改版式（判据和复核过的第 2 版一样）：发版带 activate 一步生效
    const t3 = await pubBy(sys, { body: { ...v2body, title: '合成·月度经营（新版式）' }, activate: true });
    const g3 = await gen(boss, G({ subject: 'card:synth-orders@2026-11f' }));
    check(t3.status === 201 && t3.json?.template?.kind === 'layout' && t3.json?.dimension?.active_version === 3 && g3.status === 201 && g3.json?.report?.template_version === 3,
      'G7c 只改版式的版本：发版带 activate 一步生效（不用另调激活），随后生成记模板第 3 版', { t3: t3.text?.slice(0, 200), g3: g3.status });
    // 槽变了：要重绑，逐项列出变了的槽；重绑之后照常
    const v4body = tpl({ claims: [{ kind: 'conclusion', label: '结论', min: 1, max: 1 }], slots: { orders: { ...v2body.slots.orders, max_rows: 4 } } });
    const t4 = await pub('monthly', { body: v4body });
    const rv4 = await srv.call('POST', `/api/report-dimensions/monthly/templates/${t4.json?.template?.version}/review`, { ...sys, body: { activate: true } });
    const bBefore4 = await bindingNow();
    const stale = await gen(boss, G({ subject: 'card:synth-orders@2026-11g' }));
    const bAfter4 = await bindingNow();
    const rebind = await bind(boss, BINDING, bAfter4.version);
    const ok = await gen(boss, G({ subject: 'card:synth-orders@2026-11g' }));
    check(t4.status === 201 && rv4.json?.dimension?.active_version === 4 && stale.status === 409 && /report_binding_slots_changed/.test(stale.text) && /槽 orders/.test(stale.text)
        && bAfter4?.version === bBefore4?.version && rebind.status === 200 && rebind.json?.binding?.template_version === 4 && ok.status === 201 && ok.json?.report?.template_version === 4,
      'G7d 槽变了（行数上限）：生成 409，列出「槽 orders」，绑定不动；重新绑之后生成成，记模板第 4 版', { t4: t4.status, rv4: rv4.status, stale: stale.text?.slice(0, 200), rebind: rebind.status, ok: ok.status });
    // ---- #1194 评审修改：以下各步都用和第 4 版同判据的版本（作者同第 4 版，复核仍是作者以外的人），最后回到和第 4 版等价的状态 ----
    const activeNow = async () => (await srv.call('GET', '/api/report-dimensions/monthly', boss)).json?.dimension?.active_version;
    // R2：绑定的参数引用模板字段 subject_name；新版去掉这个字段（只改字段，不动判据）——不续绑，409 列出「字段 subject_name（删了）」
    const fieldBind = { orders: { ...BINDING.orders, params: { month: { ref: { scope: 'field', name: 'subject_name' } } } } };
    const fb = await bind(boss, fieldBind, (await bindingNow()).version);
    const t5 = await pub('monthly', { body: { ...v4body, fields: { summary: v4body.fields.summary } }, activate: true });
    const before5 = await bindingNow();
    const stale5 = await gen(boss, G({ subject: 'card:synth-orders@r2' }));
    const after5 = await bindingNow();
    check(fb.status === 200 && t5.status === 201 && t5.json?.dimension?.active_version === await activeNow() && stale5.status === 409 && /report_binding_slots_changed/.test(stale5.text) && /字段 subject_name（删了）/.test(stale5.text)
        && after5?.version === before5?.version && after5?.template_version === before5?.template_version,
      'G7e（#1194 R2）绑定引用的模板字段在新版被删：生成 409 列出「字段 subject_name（删了）」，不写出新绑定版本', { fb: fb.status, t5: t5.status, stale5: stale5.text?.slice(0, 200), before5: before5?.version, after5: after5?.version });
    const rb5 = await bind(boss, BINDING, after5.version);
    // R1：再换一版（和第 4 版一样）；先发一个被拒的生成——绑定不变；再发合格的——恰好续一版
    const t6 = await pub('monthly', { body: v4body, activate: true });
    const b6a = await bindingNow();
    // 合 #1193 后（两边都改 generateReport）：换版后的试算照新版核、200，不写绑定版本（#1194 评审非阻断）
    const dry6 = await gen(boss, G({ subject: 'card:synth-orders@r1dry', dry_run: true }));
    const b6d = await bindingNow();
    check(dry6.status === 200 && dry6.json?.dry_run === true && b6d?.version === b6a?.version && b6d?.template_version === b6a?.template_version && dry6.json?.report?.binding_version === b6a?.version,
      'G7f 换版后的试算：200、照新版出样稿，不写绑定版本（样稿记旧绑定版本号）', { dry6: dry6.status, b6a: b6a?.version, b6d: [b6d?.version, b6d?.template_version] });
    const bad6 = await gen(boss, G({ subject: 'card:synth-orders@r1bad', claims: [] }));
    const b6b = await bindingNow();
    const ok6 = await gen(boss, G({ subject: 'card:synth-orders@r1ok' }));
    const b6c = await bindingNow();
    check(rb5.status === 200 && t6.status === 201 && bad6.status === 400 && b6b?.version === b6a?.version && b6b?.template_version === b6a?.template_version
        && ok6.status === 201 && b6c?.version === b6a.version + 1 && b6c?.template_version === t6.json?.dimension?.active_version && ok6.json?.report?.binding_version === b6c.version,
      'G7f（#1194 R1）换版后被拒的生成（论断条数不合 400）不写绑定版本；之后合格的生成才续一版', { bad6: bad6.status, b6a: b6a?.version, b6b: b6b?.version, ok6: ok6.status, b6c: [b6c?.version, b6c?.template_version] });
    // R3：再换一版后同时发 3 个生成：都 201，绑定只续一版，三份报告记同一个绑定版本
    const t7 = await pub('monthly', { body: { ...v4body, title: '合成·月度经营（并发）' }, activate: true });
    const b7a = await bindingNow();
    const conc = await Promise.all(['a', 'b', 'c'].map((x) => gen(boss, G({ subject: `card:synth-orders@r3${x}` }))));
    const b7b = await bindingNow();
    check(t7.status === 201 && conc.every((r) => r.status === 201) && b7b?.version === b7a.version + 1 && conc.every((r) => r.json?.report?.binding_version === b7b.version),
      'G7g（#1194 R3）换版后 3 个并发生成都成功：绑定只续一版，三份报告记同一个绑定版本', { t7: t7.status, conc: conc.map((r) => r.status), b7a: b7a?.version, b7b: b7b?.version, bv: conc.map((r) => r.json?.report?.binding_version) });
    // R1 续（#1194 增量复评）：换版后正式更正被拒（不存在的报告 404、已不是链头 409）——续绑和写报告同一个事务，报告、论断、绑定都不变；
    // 合格的更正才续一版。原先续绑先提交、更正链在写报告的事务里才核，这两种拒绝各留下一版绑定
    const counts = () => { const d = new DatabaseSync(join(srv.data, 'bench-stores', 'synth-orders.sqlite'), { readOnly: true }); try { return { reports: d.prepare('SELECT COUNT(*) AS n FROM bs_reports').get().n, claims: d.prepare('SELECT COUNT(*) AS n FROM bs_report_claims').get().n }; } finally { d.close(); } };
    const head1 = await gen(boss, G({ subject: 'card:synth-orders@chain' }));
    const head2 = await gen(boss, G({ subject: 'card:synth-orders@chain', supersedes: head1.json?.report?.id }));
    const t10 = await pub('monthly', { body: { ...v4body, title: '合成·月度经营（更正链）' }, activate: true });
    const b10a = await bindingNow(), c10a = counts();
    const ghost10 = await gen(boss, G({ subject: 'card:synth-orders@chain', supersedes: 2147483647 }));
    const stale10 = await gen(boss, G({ subject: 'card:synth-orders@chain', supersedes: head1.json?.report?.id }));
    const b10b = await bindingNow(), c10b = counts();
    const ok10 = await gen(boss, G({ subject: 'card:synth-orders@chain', supersedes: head2.json?.report?.id }));
    const b10c = await bindingNow();
    check(head1.status === 201 && head2.status === 201 && t10.status === 201 && ghost10.status === 404 && stale10.status === 409
        && b10b?.version === b10a?.version && b10b?.template_version === b10a?.template_version && JSON.stringify(c10b) === JSON.stringify(c10a)
        && ok10.status === 201 && b10c?.version === b10a.version + 1 && b10c?.template_version === t10.json?.dimension?.active_version && ok10.json?.report?.binding_version === b10c.version && ok10.json?.report?.supersedes === head2.json?.report?.id,
      'G7i（#1194 增量复评 R1）换版后更正不存在的报告 404、更正已不是链头的 409：报告、论断、绑定都不变；合格的更正才续一版', { head: [head1.status, head2.status], t10: t10.status, ghost10: ghost10.status, stale10: stale10.status, b10: [b10a?.version, b10b?.version, b10c?.version], c10a, c10b, ok10: ok10.status });
    // 非阻断补测：参数变了要重绑（判据变了，作者以外的人复核带 activate 生效），绑定不动；回到第 4 版的写法后照常续绑
    const t8 = await pubBy(sys, { body: { ...v4body, parameters: { period: { type: 'month', required: false } } } });
    const rv8 = await srv.call('POST', `/api/report-dimensions/monthly/templates/${t8.json?.template?.version}/review`, { ...boss, body: { activate: true } });
    const b8a = await bindingNow();
    const stale8 = await gen(boss, G({ subject: 'card:synth-orders@params' }));
    const b8b = await bindingNow();
    const t9 = await pub('monthly', { body: v4body, activate: true });
    const ok9 = await gen(boss, G({ subject: 'card:synth-orders@back' }));
    check(t8.status === 201 && rv8.status === 200 && stale8.status === 409 && /参数/.test(stale8.text) && b8b?.version === b8a?.version && t9.status === 201 && ok9.status === 201 && ok9.json?.report?.template_version === t9.json?.dimension?.active_version,
      'G7h 参数变了：生成 409 列出「参数」，绑定不动；换回和第 4 版一样的版本后，绑定照常续上', { t8: t8.status, rv8: rv8.text?.slice(0, 120), stale8: stale8.text?.slice(0, 160), t9: t9.status, ok9: ok9.status });
  }

  console.log('G7z 报告详情的论断顺序');
  {
    // 同一类超过 9 条：详情按序号排（1、2、…、12），不按键文本（1、10、11、12、2…）；不同类仍按类别分组，次序和原来一样
    const od = 'orderdim';
    const odc = await cli('POST', '/api/report-dimensions', { id: od, title: '合成·论断顺序' });
    const odp = await pub(od, { body: tpl({ claims: [{ kind: 'conclusion', label: '结论', min: 1, max: 12 }, { kind: 'next-step', label: '下一步', min: 0, max: 3 }] }) });
    const odr = await srv.call('POST', `/api/report-dimensions/${od}/templates/1/review`, { ...sys, body: {} });
    const oda = await cli('POST', `/api/report-dimensions/${od}/activate`, { version: 1 });
    const odb = await bind(boss, BINDING, 0, od);
    const twelve = Array.from({ length: 12 }, (_, k) => ({ kind: 'conclusion', text: `结论${k + 1}` }));
    const odg = await gen(boss, G({ dimension: od, subject: 'card:synth-orders@order', claims: [...twelve, { kind: 'next-step', text: '先甲' }, { kind: 'next-step', text: '再乙' }] }));
    const detail = await bv(boss, 'GET', `/synth-orders/reports/${odg.json?.report?.id}`);
    const keys = (detail.json?.claims ?? []).map((c) => c.claim_key);
    const want = [...twelve.map((_, k) => `conclusion-${k + 1}`), 'next-step-1', 'next-step-2'];
    check(odc.status === 201 && odp.status === 201 && odr.status === 200 && oda.status === 200 && odb.status === 200 && odg.status === 201 && detail.status === 200
        && JSON.stringify(keys) === JSON.stringify(want) && (detail.json?.claims ?? []).slice(0, 12).map((c) => c.text).join() === twelve.map((c) => c.text).join(),
      'G7z 报告详情：同一类 12 条论断按序号排（conclusion-1…12，不是 1、10、11、12、2…），不同类仍按类别分组（结论在前、下一步在后）', { statuses: [odc.status, odp.status, odr.status, oda.status, odb.status, odg.status, detail.status], keys, gen: odg.text?.slice(0, 160) });
  }

  console.log('G8 读');
  {
    const id = first.json?.report?.id;
    const r = {
      boss: (await bv(boss, 'GET', `/synth-orders/reports/${id}`)).status, member: (await bv(member, 'GET', `/synth-orders/reports/${id}`)).status,
      memberList: (await bv(member, 'GET', '/synth-orders/reports')).status, memberGen: (await gen(member, G({ subject: 'card:x' }))).status,
      anon: (await srv.call('GET', `/api/bench-views/synth-orders/reports/${id}`, { headers: REMOTE })).status,
      token: (await srv.call('GET', `/api/bench-views/synth-orders/reports/${id}`, { headers: { ...REMOTE, 'x-admin-token': ADMIN_TOKEN } })).status,
      missing: (await bv(boss, 'GET', '/synth-orders/reports/99999')).status, badId: (await bv(boss, 'GET', '/synth-orders/reports/abc')).status,
      badSubject: (await bv(boss, 'GET', '/synth-orders/reports?subject=no%20colon')).status,
    };
    check(r.boss === 200 && r.member === 403 && r.memberList === 403 && r.memberGen === 403 && r.anon === 401 && r.token === 403 && r.missing === 404 && r.badId === 400 && r.badSubject === 400,
      'G8 管理层读得到；普通员工读、列、生成都 403；没登录 401；管理口令 403；不存在 404；编号、事物写法不对 400', r);
  }

  console.log('G9 删卡片的门');
  {
    // 卡片 + 只有报告的台库：先建卡片、开台库，绑、生成一份，然后把数据集和视图以外的都看作数据——这里直接用规模核
    const card = (await srv.call('POST', '/api/workbenches', { headers: { ...REMOTE, 'x-admin-token': ADMIN_TOKEN }, body: { name: '合成·报告卡', url: 'http://127.0.0.1:9/rep', type: 'web', description: '用途·报告卡合成台' } })).json?.id;
    const link = await bv(boss, 'PUT', '/synth-orders/workbench', { workbench_id: card });
    const del = await srv.call('DELETE', `/api/workbenches/${card}`, { headers: { ...REMOTE, 'x-admin-token': ADMIN_TOKEN }, body: { confirm_bench_data: true } });
    const sc = del.json?.bench_data;
    check(link.status === 200 && del.status === 409 && sc?.reports >= 4 && sc?.report_bytes > 0 && !/合成经营|本月合成|100\.5/.test(del.text),
      'G9 删挂着报告的卡片：409 的规模里有报告份数和大小，不带正文', { link: link.status, del: del.status, sc });
  }

  console.log('G10 产出方');
  {
    // 数据视图的台只认人（本机命令行、管理口令都进不来，既有规矩）：产出方就是登录的那个人，由服务端填，记 human
    const r = first.json?.report;
    const stored = (await bv(boss, 'GET', `/synth-orders/reports/${r?.id}`)).json?.report;
    check(r?.producer === 'user:alpha' && r?.producer_kind === 'human' && stored?.producer === 'user:alpha' && stored?.producer_kind === 'human',
      'G10 产出方由服务端填：登录的管理层 user:alpha，记 human（存下来的也一样）', { producer: r?.producer, kind: r?.producer_kind, stored: stored?.producer });
  }

  // ================= R：回应、未处理的反驳、MCP（报告第 1 步 PR C） =================
  console.log('R1 回应');
  // 现在 monthly 生效的是第 2 版（结论 1 条），台已重新绑。先出一份新报告做回应
  const rep = await gen(boss, G({ subject: 'card:synth-orders@resp' }));
  const rid = rep.json?.report?.id;
  const respond = (opts, body, id = rid) => bv(opts, 'POST', `/synth-orders/reports/${id}/responses`, body);
  const read = async (id = rid) => (await bv(boss, 'GET', `/synth-orders/reports/${id}`)).json;
  {
    const bad = {
      noReason: (await respond(boss, { claim_key: 'conclusion-1', stance: 'agree', reason: '  ' })).status,
      longReason: (await respond(boss, { claim_key: 'conclusion-1', stance: 'agree', reason: '理'.repeat(4001) })).status,
      badStance: (await respond(boss, { claim_key: 'conclusion-1', stance: 'like', reason: '合成' })).status,
      smuggledKind: (await respond(boss, { claim_key: 'conclusion-1', stance: 'agree', reason: '合成', responder_kind: 'human' })).status,
      smuggledPos: (await respond(boss, { claim_key: 'conclusion-1', stance: 'agree', reason: '合成', position: 'owner@*' })).status,
      badKey: (await respond(boss, { claim_key: 'Conclusion', stance: 'agree', reason: '合成' })).status,
    };
    const nf = {
      claim: (await respond(boss, { claim_key: 'risk-9', stance: 'agree', reason: '合成' })).status,
      report: (await respond(boss, { claim_key: 'conclusion-1', stance: 'agree', reason: '合成' }, 99999)).status,
    };
    const deny = {
      member: (await respond(member, { claim_key: 'conclusion-1', stance: 'dispute', reason: '合成' })).status,
      anon: (await srv.call('POST', `/api/bench-views/synth-orders/reports/${rid}/responses`, { headers: REMOTE, body: { claim_key: 'conclusion-1', stance: 'dispute', reason: '合成' } })).status,
    };
    const okR = await respond(boss, { claim_key: 'conclusion-1', stance: 'dispute', reason: '合成：口径不对' });
    const resp = okR.json?.response;
    check(Object.values(bad).every((x) => x === 400) && nf.claim === 404 && nf.report === 404 && deny.member === 403 && deny.anon === 401
        && okR.status === 201 && resp?.responder === 'user:alpha' && resp?.responder_kind === 'human' && /management@\*/.test(resp?.position ?? ''),
      'R1 理由空、太长、立场不在模板里、请求里写回应者类别或位置、论断编号写法不对：400；没有这条论断、没有这份报告：404；普通员工 403、没登录 401；管理层反驳成：回应者、记人、位置（授予）由服务端填',
      { bad, nf, deny, resp });
  }

  console.log('R2 未处理的反驳');
  let firstResp;
  {
    const r1 = await read();
    firstResp = r1?.claims?.[0]?.responses?.[0]?.id;
    const c1 = r1?.claims?.[0];
    // 改主意：接自己的链头改成认可；再接同一条（分叉）409；接别人的、对不同论断的 409
    const change = await respond(boss, { claim_key: 'conclusion-1', stance: 'agree', reason: '合成：看错了', supersedes: firstResp });
    const fork = await respond(boss, { claim_key: 'conclusion-1', stance: 'agree', reason: '合成', supersedes: firstResp });
    const otherClaim = await respond(boss, { stance: 'agree', reason: '合成：对整份', supersedes: change.json?.response?.id });
    const r2 = await read();
    check(c1?.open_dispute === true && r1?.open_disputes === 1 && change.status === 201 && fork.status === 409 && otherClaim.status === 409
        && r2?.claims?.[0]?.open_dispute === false && r2?.open_disputes === 0 && r2?.gate?.open_dispute_blocks_acceptance === false,
      'R2 人的反驳是链头：这条论断有未处理的反驳（1 处）；本人改成认可（接链头）后没有了；同一条再接（分叉）、接到对整份报告上：409；读的时候带着模板的验收声明', { c1: c1?.open_dispute, n1: r1?.open_disputes, change: change.status, fork: fork.status, otherClaim: otherClaim.status, r2: r2?.claims?.[0]?.open_dispute });
  }

  console.log('R3 MCP：经会话生成、回应记 AI；AI 的反驳不算未处理');
  {
    const admin = { headers: { ...REMOTE, 'x-admin-token': ADMIN_TOKEN } };
    const sess = (await srv.call('POST', '/api/mcp/sessions', { ...admin, body: { name: 'synth-report-seat' } })).json;
    const tools = ['report_list', 'report_get', 'report_generate', 'report_respond'];
    const grant = await bv(boss, 'PUT', '/synth-orders/mcp-grants', { session: 'synth-report-seat', tools });
    const call = async (name, args) => {
      const r = await srv.call('POST', '/mcp', { headers: { authorization: `Bearer ${sess?.token}` }, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } });
      const res = r.json?.result, text = res?.content?.[0]?.text ?? '';
      let json = null; try { json = JSON.parse(text); } catch { /* 出错时是一句话 */ }
      return { isError: res?.isError === true, rpcError: r.json?.error?.code ?? null, json, text };
    };
    const made = await call('report_generate', { bench: 'synth-orders', ...G({ subject: 'card:synth-orders@mcp', inputs: { ...INPUTS, fields: { ...INPUTS.fields, subject_name: '合成登记对象' } } }) });
    const mid = made.json?.report?.id;
    const aiDispute = await call('report_respond', { bench: 'synth-orders', id: mid, claim_key: 'conclusion-1', stance: 'dispute', reason: '合成：AI 觉得不对' });
    const got = await call('report_get', { bench: 'synth-orders', id: mid });
    const listed = await call('report_list', { bench: 'synth-orders', subject: 'card:synth-orders@mcp' });
    const smuggle = await call('report_generate', { bench: 'synth-orders', ...G({ subject: 'card:synth-orders@mcp2' }), sources: [] });
    const other = await call('report_get', { bench: 'synth-orders-other', id: mid });
    const countReports = () => { const d = new DatabaseSync(join(srv.data, 'bench-stores', 'synth-orders.sqlite'), { readOnly: true }); try { return d.prepare('SELECT COUNT(*) AS n FROM bs_reports').get().n; } finally { d.close(); } };
    const nBeforeDry = countReports();
    const mcpDry = await call('report_generate', { bench: 'synth-orders', ...G({ subject: 'card:synth-orders@mcp-dry' }), dry_run: true });
    check(!mcpDry.isError && mcpDry.json?.dry_run === true && mcpDry.json?.report?.producer === 'mcp:synth-report-seat' && !('id' in (mcpDry.json?.report ?? {})) && countReports() === nBeforeDry,
      'D1 MCP 的 report_generate 也认 dry_run：返回样稿、产出方照样记会话，不落库', { text: mcpDry.text?.slice(0, 200) });
    check(!!sess?.token && grant.status === 200 && !made.isError && made.json?.report?.producer === 'mcp:synth-report-seat' && made.json?.report?.producer_kind === 'ai'
        && !aiDispute.isError && aiDispute.json?.response?.responder_kind === 'ai' && aiDispute.json?.response?.position === 'mcp'
        && got.json?.claims?.[0]?.open_dispute === false && got.json?.open_disputes === 0 && listed.json?.reports?.length === 1
        && smuggle.isError && (other.isError || other.rpcError !== null),
      'R3 MCP 会话生成：producer 是 mcp:会话名、记 AI；AI 反驳记 AI、位置 mcp，不算未处理的反驳；带来源的拒；没授予的台调不到',
      { made: made.text?.slice(0, 200), ai: aiDispute.json?.response, got: got.json?.claims?.[0]?.open_dispute, listed: listed.json?.reports?.length, smuggle: smuggle.isError, other: other.text?.slice(0, 80) });
    check(got.json?.names?.producer_label === 'synth-report-seat' && listed.json?.names?.actors?.['mcp:synth-report-seat'] === 'synth-report-seat'
      && got.json?.report?.subject_name === '合成登记对象' && listed.json?.reports?.[0]?.subject_name === '合成登记对象'
      && got.json?.report?.subject === 'card:synth-orders@mcp', 'R3b 清单和详情读回登记对象名与提交会话名，保留原对象键');
    // 人在 AI 那份上反驳：算；报告被更正之后旧报告上的不算
    const human = await respond(boss, { claim_key: 'conclusion-1', stance: 'dispute', reason: '合成：人也觉得不对' }, mid);
    const before = await read(mid);
    const fix = await gen(boss, G({ subject: 'card:synth-orders@mcp', supersedes: mid }));
    const after = await read(mid);
    check(human.status === 201 && before?.claims?.[0]?.open_dispute === true && fix.status === 201 && after?.report?.superseded_by === fix.json?.report?.id && after?.claims?.[0]?.open_dispute === false && after?.open_disputes === 0,
      'R4 人的反驳算未处理；这份报告被更正之后，旧报告上的反驳不再算（看新报告）', { human: human.status, before: before?.claims?.[0]?.open_dispute, after: after?.claims?.[0]?.open_dispute, sb: after?.report?.superseded_by });
  }

  console.log('R5 MCP 生成前读回维度、模板和绑定');
  {
    const admin = { headers: { ...REMOTE, 'x-admin-token': ADMIN_TOKEN } };
    const newSession = async name => (await srv.call('POST', '/api/mcp/sessions', { ...admin, body: { name } })).json;
    const genSeat = await newSession('synth-report-preflight');
    const readSeat = await newSession('synth-report-template-reader');
    const noGrant = await newSession('synth-report-no-grant');
    const setGrant = (session, tools) => bv(boss, 'PUT', '/synth-orders/mcp-grants', { session, tools });
    const granted = await setGrant('synth-report-preflight', ['report_generate']);
    const onlyRead = await setGrant('synth-report-template-reader', ['report_template_get']);
    const call = async (seat, name, args, method = 'tools/call') => {
      const r = await srv.call('POST', '/mcp', { headers: { authorization: 'Bearer ' + seat.token }, body: { jsonrpc: '2.0', id: 1, method, params: { name, arguments: args } } });
      const text = r.json?.result?.content?.[0]?.text;
      let data; try { data = text ? JSON.parse(text) : r.json?.result; } catch { /* 工具错误为文本 */ }
      // 工具层拒绝的正文是人读的一句 + 机器可读的一行 JSON（#1484）：解出后者，断言错误码用
      const last = (text ?? '').split('\n').at(-1) ?? '';
      let detail; try { detail = JSON.parse(last); } catch { /* 没有附带的 JSON */ }
      return { data, rpcCode: r.json?.error?.code ?? null, isError: r.json?.result?.isError, detail, text };
    };
    const tools = ['report_dimension_get', 'report_template_get', 'report_binding_get'];
    const args = { bench: 'synth-orders', dimension: 'monthly' };
    const dim = await cli('GET', '/api/report-dimensions/monthly');
    const version = dim.json?.dimension?.active_version;
    const template = await cli('GET', '/api/report-dimensions/monthly/templates/' + version);
    const binding = await bv(boss, 'GET', '/synth-orders/reports/monthly/binding');
    const expected = [dim.json, template.json, binding.json];
    const values = await Promise.all(tools.map(name => call(genSeat, name, args)));
    const listed = await call(genSeat, '', {}, 'tools/list');
    const info = await call(genSeat, 'access_info', { tool: 'report_binding_get' });
    check(granted.status === 200 && values.every((r, i) => JSON.stringify(r.data) === JSON.stringify(expected[i]))
      && tools.every(name => listed.data?.tools?.some(tool => tool.name === name))
      && info.data?.tool?.granted_benches?.join() === 'synth-orders',
      'R5a 仅授 report_generate 即可发现并调用三个工具，返回与 HTTP 读面一致');
    const expectedOld = await cli('GET', '/api/report-dimensions/monthly/templates/1');
    const own = await call(readSeat, 'report_template_get', { ...args, version: 1 });
    const wrongTool = await call(readSeat, 'report_dimension_get', args);
    const badVersion = await call(genSeat, 'report_template_get', { ...args, version: 0 });
    check(onlyRead.status === 200 && JSON.stringify(own.data) === JSON.stringify(expectedOld.json)
      && wrongTool.rpcCode === null && wrongTool.isError === true && wrongTool.detail?.code === 'forbidden' && wrongTool.data === undefined && badVersion.isError === true,
      'R5b 显式只读授予可取指定模板版，无其他工具权，非法版本拒绝');
    const denied = await Promise.all(tools.flatMap(name => [
      call(noGrant, name, args), call(genSeat, name, { ...args, bench: 'synth-orders-other' }),
      call(genSeat, name, { ...args, dimension: 'zdim' }), call(genSeat, name, { ...args, dimension: 'pending' }),
      call(genSeat, name, { ...args, dimension: 'missing' }),
    ]));
    // #1484：四类拒绝都走 isError 并带明确的 code，不再是 -32601；逐类断言，哪一类回归能直接看出
    // 每个工具依次五次调用，按位置取类（与上面 denied 的构造顺序一致）
    const ofKind = (rows, k) => rows.filter((_, i) => i % 5 === k);
    const refused = (rows) => rows.every(r => r.rpcCode === null && r.isError === true && r.detail?.ok === false
      && r.detail?.code === 'forbidden' && r.data === undefined && !/Method not found/.test(r.text ?? ''));
    const silent = (rows, needle) => rows.every(r => !r.text.includes(needle));
    check(refused(ofKind(denied, 0)), 'R5c 无授予：isError 带 code=forbidden，不暴露对象');
    check(refused(ofKind(denied, 1)) && silent(ofKind(denied, 1), 'synth-orders-other'), 'R5c 越台：isError 带 code=forbidden，应答不带请求里的台');
    check(refused(ofKind(denied, 2)) && silent(ofKind(denied, 2), 'zdim'), 'R5c 读台范围外的维度：code=forbidden，应答不带维度');
    check(refused(ofKind(denied, 3)) && silent(ofKind(denied, 3), 'pending'), 'R5c 未绑定维度：code=forbidden，与越范围同句，不暴露对象');
    check(refused(ofKind(denied, 4)) && silent(ofKind(denied, 4), 'missing'), 'R5c 未知维度：code=forbidden，与前两类同句，看不出维度存不存在');
    // 模拟台迁离领域后保留的历史绑定。服务端仍须按当前领域收窄读取。
    const db = new DatabaseSync(join(srv.data, 'bench-stores', 'synth-orders.sqlite'));
    try {
      // 仅在隔离测试库造停留在旧领域的绑定，使用与新版台库相同的协议标识。
      db.function('bench_protocol_v2', () => 1);
      db.prepare('INSERT INTO bs_report_bindings (dimension_id, version, template_version, slots, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run('zdim', 1, 1, JSON.stringify(BINDING), 'synthetic-fixture', Date.now());
    } finally { db.close(); }
    const foreign = await Promise.all(tools.map(name => call(genSeat, name, { ...args, dimension: 'zdim' })));
    const rest = await srv.call('POST', '/api/mcp-rest/tools/report_template_get', { headers: { authorization: 'Bearer ' + genSeat.token }, body: { ...args, dimension: 'zdim' } });
    check(foreign.every(r => r.rpcCode === null && r.isError === true && r.detail?.code === 'forbidden' && r.data === undefined && !/zdim|Method not found/.test(r.text ?? '')) && rest.status === 403 && !rest.json?.template,
      'R5f 有历史绑定也不得读取当前台范围之外的领域，REST 同样拒绝');
    const dimId = 'mcp-read-lifecycle';
    await cli('POST', '/api/report-dimensions', { id: dimId, title: '合成预检绑定' });
    await pub(dimId, { body: tpl() });
    await srv.call('POST', '/api/report-dimensions/' + dimId + '/templates/1/review', { ...sys, body: {} });
    await cli('POST', '/api/report-dimensions/' + dimId + '/activate', { version: 1 });
    const initial = await bind(boss, BINDING, 0, dimId);
    const path = '/synth-orders/reports/' + dimId + '/binding';
    const stopped = await bv(boss, 'POST', path + '/stop', { base: 1, reason: '合成停用后重绑' });
    const stoppedHttp = await bv(boss, 'GET', path);
    const stoppedMcp = await call(genSeat, 'report_binding_get', { ...args, dimension: dimId });
    const rebound = await bind(boss, BINDING, 2, dimId);
    const reboundHttp = await bv(boss, 'GET', path);
    const reboundMcp = await call(genSeat, 'report_binding_get', { ...args, dimension: dimId });
    check(initial.status === 200 && stopped.status === 200 && stoppedMcp.data?.binding?.version === 2
      && stoppedMcp.data.binding.disabled === true && stoppedMcp.data.binding.disabled_reason === '合成停用后重绑'
      && JSON.stringify(stoppedMcp.data) === JSON.stringify(stoppedHttp.json)
      && rebound.status === 200 && reboundMcp.data?.binding?.version === 3 && reboundMcp.data.binding.disabled === undefined
      && reboundMcp.data.binding.disabled_reason === undefined && JSON.stringify(reboundMcp.data) === JSON.stringify(reboundHttp.json),
      'R5d 停用后立即读到版本、停用理由；重绑返回新版本与现行槽，和 HTTP 一致');
    const revoked = await setGrant('synth-report-preflight', []);
    const nextReads = await Promise.all(tools.map(name => call(genSeat, name, args)));
    check(revoked.status === 200 && nextReads.every(r => r.rpcCode === null && r.isError === true && r.detail?.code === 'forbidden' && r.data === undefined && !/Method not found/.test(r.text ?? '')), 'R5e 撤掉生成授予，派生读权限立即失效：isError 带 code=forbidden');
  }

  console.log('R6 回应要读得了（第 14 条）；一个人一条链（第 15 条）；接别人的链头、对整份报告的反驳（#932 独立验收）');
  {
    // 只能回应、读不了报告的人（自定义角色只列 report-respond，范围 *）：和报告不存在一样 404，应答一字不差，库里没多一行
    await cli('POST', '/api/roles/guest/copy', { id: 'respond-only', name: '合成只能回应' });
    await cli('PUT', '/api/roles/respond-only', { permissions: [{ actions: ['bench-store.report-respond'] }] });
    await cli('POST', '/api/roles/respond-only/approve');
    const gR = await activate({ principal: 'user:beta', role: 'respond-only', scope: '*' });
    const beforeN = (await read())?.claims?.[0]?.responses?.length;
    const onReal = await respond(member, { claim_key: 'conclusion-1', stance: 'dispute', reason: '合成：读不了也想反驳' });
    const onGhost = await respond(member, { claim_key: 'conclusion-1', stance: 'dispute', reason: '合成：读不了也想反驳' }, 99999);
    const readDenied = await bv(member, 'GET', `/synth-orders/reports/${rid}`);
    const afterR = await read();
    check(gR && readDenied.status === 403 && onReal.status === 404 && onReal.status === onGhost.status && onReal.text === onGhost.text
        && afterR?.claims?.[0]?.responses?.length === beforeN && afterR?.open_disputes === 0,
      'R6a 能回应、读不了报告的人：回应存在的报告和不存在的报告一样 404、应答一字不差（探不出报告在不在）；没写进去，不算未处理的反驳',
      { gR, readDenied: readDenied.status, onReal: `${onReal.status} ${onReal.text?.slice(0, 80)}`, onGhost: `${onGhost.status} ${onGhost.text?.slice(0, 80)}`, n: [beforeN, afterR?.claims?.[0]?.responses?.length] });
    // MCP：只授了 report_respond、没授 report_get 的会话回应不了；两个都授了才行
    const admin = { headers: { ...REMOTE, 'x-admin-token': ADMIN_TOKEN } };
    const sess = (await srv.call('POST', '/api/mcp/sessions', { ...admin, body: { name: 'synth-respond-only' } })).json;
    const call = async (name, args) => {
      const r = await srv.call('POST', '/mcp', { headers: { authorization: `Bearer ${sess?.token}` }, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } });
      const res = r.json?.result;
      return { isError: res?.isError === true, rpcError: r.json?.error?.code ?? null, text: res?.content?.[0]?.text ?? JSON.stringify(r.json?.error ?? '') };
    };
    const g1 = await bv(boss, 'PUT', '/synth-orders/mcp-grants', { session: 'synth-respond-only', tools: ['report_respond'] });
    const only = await call('report_respond', { bench: 'synth-orders', id: rid, claim_key: 'conclusion-1', stance: 'dispute', reason: '合成：没授读' });
    const g2 = await bv(boss, 'PUT', '/synth-orders/mcp-grants', { session: 'synth-respond-only', tools: ['report_respond', 'report_get'] });
    const both = await call('report_respond', { bench: 'synth-orders', id: rid, stance: 'supplement', reason: '合成：授了读，对整份补充' });
    check(g1.status === 200 && (only.isError || only.rpcError !== null) && g2.status === 200 && !both.isError && both.rpcError === null,
      'R6b MCP：只授了 report_respond 的会话回应不了（要能读）；report_get 也授了才回应得了', { g1: g1.status, only: only.text.slice(0, 100), g2: g2.status, both: both.text.slice(0, 100) });
    // 一个人一条链：已经回应过的，不带 supersedes 再发 409（不然先反驳、后另起一条认可，反驳还算着）
    const mineHead = (r) => { const m = (r?.claims?.[0]?.responses ?? []).filter((x) => x.responder === 'user:alpha'); const rep = new Set(m.map((x) => x.supersedes)); return m.find((x) => !rep.has(x.id)); };
    const head = mineHead(await read());
    const fresh = await respond(boss, { claim_key: 'conclusion-1', stance: 'dispute', reason: '合成：另起一条' });
    // 接别人的链头：409
    const othersHead = await respond(sys, { claim_key: 'conclusion-1', stance: 'dispute', reason: '合成：接别人的', supersedes: head?.id });
    // 对整份报告的反驳算进未处理的反驳；本人改成认可后不算
    const whole = await respond(boss, { stance: 'dispute', reason: '合成：整份口径不对' });
    const w1 = await read();
    const wholeBack = await respond(boss, { stance: 'agree', reason: '合成：整份没问题', supersedes: whole.json?.response?.id });
    const w2 = await read();
    check(!!head && fresh.status === 409 && othersHead.status === 409 && whole.status === 201 && w1?.open_disputes === 1 && w1?.claims?.every((c) => c.open_dispute === false)
        && w1?.responses?.some((x) => x.stance === 'dispute') && wholeBack.status === 201 && w2?.open_disputes === 0,
      'R6c 已经回应过的不带 supersedes 再发 409；接别人的链头 409；对整份报告的反驳算一处未处理的反驳（论断上都没有），本人改成认可后为 0',
      { head: head?.id, fresh: fresh.status, othersHead: othersHead.status, whole: whole.status, w1: w1?.open_disputes, wholeBack: wholeBack.status, w2: w2?.open_disputes });
    // 收回 beta 的「只能回应」，下面入口 can 的对照从干净的 beta 开始
    const gid = db.prepare("SELECT id FROM grants WHERE principal_id = 'user:beta' AND role = 'respond-only' AND status = 'active'").get()?.id;
    const rv = await cli('POST', `/api/grants/${gid}/revoke`, { reason: '合成：R6 用完收回' });
    check(rv.status === 200, '（收尾）收回 beta 的只能回应', rv.status);
  }

  console.log('R7 报告页要的：入口的 can、读报告带回的模板信息和 mine（报告第 1 步 PR D）');
  {
    // 入口：能读报告、能回应的人 can.reports / can.respond 为 true。
    // 对照要进得了入口：普通员工先授一个只点名「取数、读视图」的自定义角色（入口 200，两项都 false），再加一个只点名「读报告」的（reports true、respond 还是 false）
    const role = async (id, actions) => {
      const c = await cli('POST', '/api/roles/guest/copy', { id, name: `合成·${id}` });
      const n = await cli('PUT', `/api/roles/${id}`, { permissions: [{ actions }] });
      await cli('POST', `/api/roles/${id}/approve`);
      return c.status === 201 && n.status === 200;
    };
    const prep = await role('rp-viewer', ['bench-store.render', 'bench-store.view-get']) && await activate({ principal: 'user:beta', role: 'rp-viewer', scope: '*' });
    const eBoss = await bv(boss, 'GET', '/synth-orders/entry'), eMember = await bv(member, 'GET', '/synth-orders/entry');
    const prep2 = await role('rp-reader', ['bench-store.report-read']) && await activate({ principal: 'user:beta', role: 'rp-reader', scope: '*' });
    const eReader = await bv(member, 'GET', '/synth-orders/entry');
    const canM = eMember.json?.can, canR = eReader.json?.can;
    check(prep && prep2 && eMember.status === 200 && canM?.reports === false && canM?.respond === false && eReader.status === 200 && canR?.reports === true && canR?.respond === false,
      'R7 入口的 can 对照：只能取数、读视图的人 reports、respond 都是 false；再授读报告：reports true、respond 仍是 false（和接口的判法一致）', { prep, prep2, member: [eMember.status, canM], reader: [eReader.status, canR] });
    // 读：带回这一版模板可选的立场、论断各类的名字；自己的回应 mine 为 true，MCP 会话的为 false
    const list = (await bv(boss, 'GET', '/synth-orders/reports?subject=card:synth-orders@mcp')).json?.reports ?? [];
    const old = list.find((x) => x.superseded_by !== null);
    const r = old ? (await bv(boss, 'GET', `/synth-orders/reports/${old.id}`)).json : null;
    const rs = r?.claims?.[0]?.responses ?? [];
    const mineOk = rs.length >= 2 && rs.every((x) => x.mine === (x.responder === 'user:alpha')) && rs.some((x) => x.mine) && rs.some((x) => !x.mine && x.responder_kind === 'ai');
    check(eBoss.status === 200 && eBoss.json?.can?.reports === true && eBoss.json?.can?.respond === true
        && JSON.stringify(r?.template) === JSON.stringify({ stances: ['agree', 'dispute', 'supplement'], claims: [{ kind: 'conclusion', label: '结论' }] }) && mineOk,
      'R7 入口的 can.reports、can.respond：管理层 true；读报告带回这份报告那一版模板（第 2 版只有「结论」一类）可选的立场和论断类别名；回应标出是不是读的人自己的（AI 会话的不是）',
      { boss: eBoss.json?.can, template: r?.template, mine: rs.map((x) => [x.responder, x.mine]) });
    // 给人看的名字（#937 统筹：页面不露内部标识）：读、清单都带 names，和库里的名字一致；取不到的是 null（页面写「未命名」）
    const dimTitle = (id) => db.prepare('SELECT title FROM report_dimensions WHERE id = ?').get(id)?.title ?? null;
    const pName = (id) => (db.prepare('SELECT display_name FROM principals WHERE id = ?').get(id)?.display_name || '').trim() || null;
    const nm = r?.names, ls = await bv(boss, 'GET', '/synth-orders/reports?subject=card:synth-orders@mcp');
    const actorsOk = nm && Object.keys(nm.actors).length >= 2 && Object.entries(nm.actors).every(([a, n]) => n === pName(a)) && nm.actors['user:alpha'] && !String(nm.actors['user:alpha']).includes(':');
    const posAlpha = rs.find((x) => x.responder === 'user:alpha')?.position, posAi = rs.find((x) => x.responder_kind === 'ai')?.position;
    const pa = nm?.positions?.[posAlpha];
    // 角色名照角色表（/api/roles）的 name，不是角色标识
    const roleNames = new Map(((await cli('GET', '/api/roles')).json?.roles ?? []).map((x) => [x.id, x.name]));
    const roleIds = String(posAlpha ?? '').split(',').map((g) => g.slice(0, g.lastIndexOf('@')));
    const posOk = posAlpha?.includes('@*') && Array.isArray(pa) && pa.length === roleIds.length && pa.every((g, i) => g.role === roleNames.get(roleIds[i]) && g.role !== roleIds[i] && g.scope === '全公司') && nm?.positions?.[posAi] === 'mcp';
    const srcOk = Array.isArray(nm?.sources) && nm.sources.length === r.report.sources.length && nm.sources.length >= 1
      && nm.sources.every((x, i) => x.slot === r.report.sources[i].slot && x.view === '看板' && (x.block === null || typeof x.block === 'string'));
    const ln = ls.json?.names;
    const listOk = ls.status === 200 && ln && Object.entries(ln.dimensions).every(([d, t]) => t === dimTitle(d)) && Object.values(ln.dimensions).some((t) => t)
      && Object.entries(ln.actors).every(([a, n]) => n === (pName(a) ?? (a === 'mcp:synth-report-seat' ? 'synth-report-seat' : null))) && Object.keys(ln.actors).length >= 1;
    check(nm?.dimension === dimTitle(r?.report?.dimension_id) && nm?.dimension && actorsOk && posOk && srcOk && listOk,
      'R7b 给人看的名字：读报告带维度标题、产出方和回应者的显示名、位置写成「角色名 + 范围名」（* 是全公司、MCP 会话是 mcp）、来源的视图标题；清单带维度标题、产出方显示名；和库里一致，取不到是 null',
      { names: nm, list: ln, posAlpha, posAi });
    // 收回 beta 的 rp-viewer、rp-reader：后面 G11「只能看台、不能读报告」从干净的 beta 开始
    const rvs = [];
    for (const role of ['rp-viewer', 'rp-reader']) {
      const gid = db.prepare("SELECT id FROM grants WHERE principal_id = 'user:beta' AND role = ? AND status = 'active'").get(role)?.id;
      rvs.push((await cli('POST', `/api/grants/${gid}/revoke`, { reason: '合成：R7 用完收回' })).status);
    }
    check(rvs.every((x) => x === 200), '（收尾）收回 beta 的 rp-viewer、rp-reader', rvs);
  }

  console.log('R6d 回应记的位置只含管得到这个台的授予（属主 2026-11-21：收窄）');
  {
    // alpha 另有一条只管 zeta 领域的授予：和这个台无关，不进位置；全公司（*）的照记
    const gZ = await activate({ principal: 'user:alpha', role: 'area-lead', scope: 'area:zeta' });
    const posRep = await gen(boss, G({ subject: 'card:synth-orders@pos' }));
    const pr = await respond(boss, { claim_key: 'conclusion-1', stance: 'agree', reason: '合成：看位置' }, posRep.json?.report?.id);
    const pos = pr.json?.response?.position ?? '';
    check(gZ && pr.status === 201 && pos === 'management@*,owner@*' && !pos.includes('zeta'),
      'R6d 回应记的位置只含管得到这个台的授予：全公司的 management、owner 记上，只管 zeta 领域的 area-lead 不记', { gZ, status: pr.status, pos });
    // 台绑到 zeta 以后，zeta 的授予就管得到这个台了：记上。用完解绑，后面照旧
    const bind = await bv(boss, 'PUT', '/synth-orders/binding', { department: 'zeta' });
    const pw = await respond(boss, { stance: 'supplement', reason: '合成：绑了 zeta 再看位置' }, posRep.json?.report?.id);
    const unbind = await bv(boss, 'PUT', '/synth-orders/binding', { department: '' });
    const posZ = pw.json?.response?.position ?? '';
    check(bind.status === 200 && pw.status === 201 && posZ === 'area-lead@area:zeta,management@*,owner@*' && unbind.status === 200,
      'R6d 台绑到 zeta 以后，zeta 的 area-lead 管得到这个台，记进位置', { bind: [bind.status, bind.text?.slice(0, 120)], pw: pw.status, posZ, unbind: unbind.status });
  }

  console.log('R6e 报告清单不越界：只列这一个台里的、读者能读的台（#932 统筹：用例 16 挪到后续 PR 的前提）');
  {
    // 持 zeta 领域成员授予的人：台绑到 zeta 时读得了这个台的清单；另一个没绑 zeta 的台（有报告）读不了清单、按事物筛也读不了，数目也看不到
    const other = await bv(boss, 'POST', '', { slug: 'synth-other', title: '合成别的台' });
    await cli('POST', '/api/areas', { id: 'eta', name: '合成庚领域' });
    const be = await bv(boss, 'PUT', '/synth-other/binding', { department: 'eta' }); // 别的台绑在别的领域：按台判时这一道要拦住 zeta 的人
    const ga = await activate({ principal: 'user:beta', role: 'area-member', scope: 'area:zeta' });
    const bz = await bv(boss, 'PUT', '/synth-orders/binding', { department: 'zeta' });
    const mine = await bv(member, 'GET', '/synth-orders/reports');
    const otherList = await bv(member, 'GET', '/synth-other/reports');
    const otherSubject = await bv(member, 'GET', '/synth-other/reports?subject=card:synth-orders@resp');
    const ub = await bv(boss, 'PUT', '/synth-orders/binding', { department: '' });
    const gid = db.prepare("SELECT id FROM grants WHERE principal_id = 'user:beta' AND role = 'area-member' AND status = 'active'").get()?.id;
    const rv = await cli('POST', `/api/grants/${gid}/revoke`, { reason: '合成：R6e 用完收回' });
    // 清单里每一条都是这个台自己的报告（台库是一台一个，清单只读这一个台库）
    const ids = (mine.json?.reports ?? []).map((r) => r.id);
    check(other.status === 201 && be.status === 200 && ga && bz.status === 200 && mine.status === 200 && ids.length > 0
        && otherList.status === 403 && !('reports' in (otherList.json ?? {})) && otherSubject.status === 403 && ub.status === 200 && rv.status === 200,
      'R6e 持 zeta 领域授予的人：绑到 zeta 的台清单 200；没绑 zeta 的别的台清单、按事物筛都 403，应答里没有报告也没有条数（用完解绑、收回）',
      { other: other.status, be: [be.status, be.text?.slice(0, 80)], ga, bz: bz.status, mine: [mine.status, ids.length], otherList: `${otherList.status} ${otherList.text?.slice(0, 80)}`, otherSubject: otherSubject.status, ub: ub.status, rv: rv.status });
    // MCP：会话只在 synth-orders 上有 report_list，到别的台列清单调不到
    const admin = { headers: { ...REMOTE, 'x-admin-token': ADMIN_TOKEN } };
    const sess = (await srv.call('POST', '/api/mcp/sessions', { ...admin, body: { name: 'synth-list-scope' } })).json;
    const g = await bv(boss, 'PUT', '/synth-orders/mcp-grants', { session: 'synth-list-scope', tools: ['report_list'] });
    const call = async (args) => { const r = await srv.call('POST', '/mcp', { headers: { authorization: `Bearer ${sess?.token}` }, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'report_list', arguments: args } } }); const res = r.json?.result; return { isError: res?.isError === true, rpcError: r.json?.error?.code ?? null, text: res?.content?.[0]?.text ?? '' }; };
    const own = await call({ bench: 'synth-orders' });
    const cross = await call({ bench: 'synth-other' });
    check(g.status === 200 && !own.isError && own.rpcError === null && (cross.isError || cross.rpcError !== null) && !/"reports"/.test(cross.text),
      'R6e MCP：会话只在本台有 report_list，列本台成、列别的台调不到（不回清单）', { g: g.status, own: own.text.slice(0, 60), cross: cross.text.slice(0, 80) });
  }

  console.log('#1358 删除数据集只认范围「全部」的拍板（和退役同一档）：领域上的拍板、只有「做」、别的领域都删不了');
  {
    const mkd = await bv(boss, 'POST', '', { slug: 'synth-drop', title: '合成删集台' });
    const bz = await bv(boss, 'PUT', '/synth-drop/binding', { department: 'zeta' });
    const def = await bv(boss, 'PUT', '/synth-drop/datasets/tmpx', { key: ['id'], columns: [{ name: 'id', type: 'integer', label: '编号' }] });
    const has = async () => ((await bv(boss, 'GET', '/synth-drop/datasets')).json?.datasets ?? []).some((d) => d.name === 'tmpx');
    const tryAs = async (role, scope) => {
      const ok1 = await activate({ principal: 'user:beta', role, scope });
      const r = await bv(member, 'DELETE', '/synth-drop/datasets/tmpx');
      const gid = db.prepare('SELECT id FROM grants WHERE principal_id = ? AND role = ? AND scope = ? AND status = ?').get('user:beta', role, scope, 'active')?.id;
      const rv = await cli('POST', `/api/grants/${gid}/revoke`, { reason: '合成：#1358 用完收回' });
      return { granted: ok1, status: r.status, revoked: rv.status, ...(rv.status === 200 ? {} : { why: rv.text?.slice(0, 160) }) };
    };
    // area-lead、area-member 只按动作清单给权限（不含 dataset-drop），测不出档位；用按类别给权限的管理层（读写拍板）、dept-member（读写），范围写成 area:<领域>
    //   （原来用内置预设 dept-lead，它随部门清退删了；管理层带 area: 范围是同一个形状）
    const writer = await tryAs('dept-member', 'area:zeta');
    // 别的领域用新建的 theta（上面没有绑任何台）。先让 alpha 当它的负责人：领域至少要有一位负责人（按类别带拍板的也算），否则收回 beta 那条会 409
    await cli('POST', '/api/areas', { id: 'theta', name: '合成辛领域' });
    const thetaLead = await activate({ principal: 'user:alpha', role: 'area-lead', scope: 'area:theta' });
    const otherLead = await tryAs('management', 'area:theta');
    const zetaLead = await tryAs('management', 'area:zeta');
    const still = await has();
    check(mkd.status === 201 && bz.status === 200 && def.status === 200 && thetaLead && writer.granted && otherLead.granted && zetaLead.granted
        && writer.status === 403 && otherLead.status === 403 && zetaLead.status === 403 && still
        && [writer, otherLead, zetaLead].every((x) => x.revoked === 200),
      '#1358 台绑在 zeta：zeta 只有「做」的、别的领域（theta）的拍板人、zeta 的拍板人删数据集都 403，数据集还在（用完收回）', { writer, otherLead, zetaLead, still });
    const byBoss = await bv(boss, 'DELETE', '/synth-drop/datasets/tmpx');
    check(byBoss.status === 200 && byBoss.json?.dropped === true && !(await has()), '#1358 范围「全部」的管理层删：200', byBoss.text?.slice(0, 160));
    await bv(boss, 'PUT', '/synth-drop/binding', { department: '' });
  }

  console.log('R5 回应不能改不能删');
  {
    // 台库是单独的文件，经主库查不到：直接开台库
    const { DatabaseSync } = await import('node:sqlite');
    const store = new DatabaseSync(join(srv.data, 'bench-stores', 'synth-orders.sqlite'));
    const tr = (sql) => { try { store.prepare(sql).run(); return false; } catch { return true; } };
    // 先确认表在、有行：不然改删报「没有这张表」也算拒，测不出触发器
    let rows = -1; try { rows = Number(store.prepare('SELECT COUNT(*) AS n FROM bs_report_responses').get().n); } catch { rows = -1; }
    const r = { upd: tr("UPDATE bs_report_responses SET stance = 'agree'"), del: tr('DELETE FROM bs_report_responses'), updReport: tr("UPDATE bs_reports SET subject = 'x'"), delClaim: tr('DELETE FROM bs_report_claims'),
      // 同键覆盖（INSERT OR REPLACE 删旧行不触发 DELETE 触发器）：回应也拒（#930 独立验收）
      repResp: tr("INSERT OR REPLACE INTO bs_report_responses (id, report_id, claim_key, stance, reason, responder, responder_kind, position, supersedes, created_at) SELECT id, report_id, claim_key, 'agree', '偷换', responder, responder_kind, position, supersedes, created_at FROM bs_report_responses ORDER BY id LIMIT 1") };
    let after = -1; try { after = Number(store.prepare('SELECT COUNT(*) AS n FROM bs_report_responses').get().n); } catch { after = -1; }
    store.close();
    check(rows > 0 && after === rows && Object.values(r).every(Boolean), 'R5 台库里直接改、删、同键覆盖回应，改报告、删论断：触发器都拒，回应一行没少', { rows, after, r });
  }

  console.log('G11 只能看台、不能读报告的人；冻结的三张表在库里不能改、删、覆盖（#930 独立验收）');
  {
    // 只授了「取数、读视图」的人（进得了台，没有读报告）：读报告 403（m11）
    await cli('POST', '/api/roles/guest/copy', { id: 'g-viewer', name: '合成·只看台' });
    await cli('PUT', '/api/roles/g-viewer', { permissions: [{ actions: ['bench-store.render', 'bench-store.view-get'] }] });
    await cli('POST', '/api/roles/g-viewer/approve');
    const gv = await activate({ principal: 'user:beta', role: 'g-viewer', scope: '*' });
    const rid0 = first.json?.report?.id;
    const view = await bv(member, 'GET', '/synth-orders/view');
    const one = await bv(member, 'GET', `/synth-orders/reports/${rid0}`);
    const list = await bv(member, 'GET', '/synth-orders/reports');
    // 只能看台的人也不能生成、不能绑（#930 统筹验收 A3：生成借用 render 的动作时没有用例守）
    const vGen = await gen(member, G({ subject: 'card:synth-orders@viewer' }));
    const vBind = await bv(member, 'PUT', '/synth-orders/reports/monthly/binding', { base: 0, slots: BINDING });
    const gid = db.prepare("SELECT id FROM grants WHERE principal_id = 'user:beta' AND role = 'g-viewer' AND status = 'active'").get()?.id;
    const rv = await cli('POST', `/api/grants/${gid}/revoke`, { reason: '合成：G11 用完收回' });
    check(gv && view.status === 200 && one.status === 403 && list.status === 403 && vGen.status === 403 && vBind.status === 403 && rv.status === 200,
      'G11 只授了取数、读视图的人：读视图 200，读一份报告、读清单、生成、绑定都 403（用完收回）', { gv, view: view.status, one: one.status, list: list.status, gen: vGen.status, bind: vBind.status, rv: rv.status });
    // 绑定的筛选参数不在视图的筛选栏里（#930 验收 m16）：绑得上，生成时 400，不出报告；再绑回好的
    const cur = (await bv(boss, 'GET', '/synth-orders/reports/monthly/binding')).json?.binding;
    const curSlots = cur?.slots;
    const badBind = await bv(boss, 'PUT', '/synth-orders/reports/monthly/binding', { base: cur?.version, slots: { orders: { ...curSlots?.orders, params: { region: { ref: { scope: 'parameter', name: 'period' } } } } } });
    const nBefore = (await bv(boss, 'GET', '/synth-orders/reports')).json?.reports?.length;
    const badGen = await gen(boss, G({ subject: 'card:synth-orders@badparam' }));
    const nAfter = (await bv(boss, 'GET', '/synth-orders/reports')).json?.reports?.length;
    const goodBind = await bv(boss, 'PUT', '/synth-orders/reports/monthly/binding', { base: badBind.json?.binding?.version, slots: curSlots });
    check(!!curSlots && badBind.status === 200 && badGen.status === 400 && /筛选项/.test(badGen.text ?? '') && nAfter === nBefore && goodBind.status === 200,
      'G11 绑定的筛选参数不在视图筛选栏里：生成 400（说清是哪个参数），不出报告；再绑回好的', { badBind: badBind.status, badGen: `${badGen.status} ${badGen.text?.slice(0, 100)}`, n: [nBefore, nAfter], goodBind: goodBind.status });
    // 冻结：台库里直接 UPDATE、DELETE、INSERT OR REPLACE（同键覆盖）三张表都拒，行原样
    const store = new DatabaseSync(join(srv.data, 'bench-stores', 'synth-orders.sqlite'));
    // 当成现行协议的写入方（服务端每个连接都注册它，返回 1）：不然报告绑定、报告的协议栅栏先拦，同键覆盖碰不到守护本身
    store.function('bench_protocol_v2', { deterministic: true }, () => 1);
    // 拒绝原因要对得上对应的守护（#994）：只看「被拒」时，同键覆盖可能被别的约束顺手拦下，守护本身被删也测不出
    const why = (sql, ...a) => { try { store.prepare(sql).run(...a); return 'accepted'; } catch (e) { return String(e?.message ?? e); } };
    const tr = (sql, ...a) => why(sql, ...a) !== 'accepted';
    const snap = () => JSON.stringify(['bs_report_bindings', 'bs_reports', 'bs_report_claims'].map((t) => store.prepare(`SELECT * FROM ${t} ORDER BY 1, 2`).all()));
    const before = snap();
    const rows0 = { b: store.prepare('SELECT COUNT(*) AS n FROM bs_report_bindings').get().n, r: store.prepare('SELECT COUNT(*) AS n FROM bs_reports').get().n, c: store.prepare('SELECT COUNT(*) AS n FROM bs_report_claims').get().n };
    const r = {
      updB: tr("UPDATE bs_report_bindings SET slots = '{}'"), delB: tr('DELETE FROM bs_report_bindings'),
      repB: why("INSERT OR REPLACE INTO bs_report_bindings (dimension_id, version, template_version, slots, created_by, created_at) VALUES ('monthly', 1, 1, '{}', 'x', 1)"),
      updR: tr("UPDATE bs_reports SET body = '[]'"), delR: tr('DELETE FROM bs_reports'),
      repR: why("INSERT OR REPLACE INTO bs_reports (id, dimension_id, template_version, template_sha256, binding_version, subject, inputs, body, sources, content_sha256, producer, producer_kind, supersedes, created_at, claim_count) VALUES (?, 'monthly', 1, 'x', 1, 'card:x', '{}', '[]', '[]', 'x', 'x', 'human', NULL, 1, 1)", rid0),
      updC: tr("UPDATE bs_report_claims SET text = 'x'"), delC: tr('DELETE FROM bs_report_claims'),
      repC: why("INSERT OR REPLACE INTO bs_report_claims (report_id, claim_key, kind, text, basis) VALUES (?, 'conclusion-1', 'conclusion', '偷换的结论', '[]')", rid0),
      // 冻结以后补一条新论断、把论断挂到不存在的报告上（#930 统筹验收：论断要随报告一起冻结）
      addClaim: tr("INSERT INTO bs_report_claims (report_id, claim_key, kind, text, basis) VALUES (?, 'risk-1', 'risk', '事后补的风险', '[]')", rid0),
      orphanClaim: tr("INSERT INTO bs_report_claims (report_id, claim_key, kind, text, basis) VALUES (99999, 'conclusion-1', 'conclusion', '没有报告的论断', '[]')"),
    };
    // 论断的同键覆盖：报告写满以后先被「论断冻结」拦下，碰不到 no_replace。在回滚的事务里造一份还没写满的报告（claim_count 2、只有 1 条），
    // 让冻结放行，再看同键覆盖是不是被 no_replace 本身拒；事务回滚，库里不留东西
    store.exec('BEGIN');
    try {
      const half = Number(store.prepare("INSERT INTO bs_reports (dimension_id, template_version, template_sha256, binding_version, subject, inputs, body, sources, content_sha256, producer, producer_kind, supersedes, created_at, claim_count) VALUES ('monthly', 1, 'x', 1, 'card:half', '{}', '[]', '[]', 'x', 'x', 'human', NULL, 1, 2) RETURNING id").get().id);
      store.prepare("INSERT INTO bs_report_claims (report_id, claim_key, kind, text, basis) VALUES (?, 'conclusion-1', 'conclusion', '第一条', '[]')").run(half);
      r.repCHalf = why("INSERT OR REPLACE INTO bs_report_claims (report_id, claim_key, kind, text, basis) VALUES (?, 'conclusion-1', 'conclusion', '偷换', '[]')", half);
    } finally { store.exec('ROLLBACK'); }
    const same = snap() === before;
    store.close();
    const byGuard = { repB: /bs_report_bindings 不能用同一个键覆盖/, repR: /bs_reports 不能用同一个键覆盖/, repC: /论断随报告一起冻结/, repCHalf: /bs_report_claims 不能用同一个键覆盖/ };
    const guarded = Object.entries(byGuard).every(([k, re]) => re.test(String(r[k])));
    check(rows0.b > 0 && rows0.r > 0 && rows0.c > 0 && Object.values(r).every(Boolean) && guarded && same,
      'G11 台库里直接 UPDATE、DELETE、INSERT OR REPLACE（同键覆盖）报告绑定、报告、论断，冻结后补论断、论断挂到不存在的报告：触发器都拒，三张表一行没变', { rows0, r, same });
  }

  console.log('G12 产出方算人还是 AI；带报告动作的自定义角色要两人放行（#930 统筹验收）');
  {
    // 只有主体表里登记为人的记 human，席位、应用、节点、系统、内置身份、MCP 会话、认不出的都记 ai
    const { actorKindOf } = await import(pathToFileURL(join(ROOT, 'server', 'src', 'services', 'report-compile.ts')).href);
    const kinds = { person: actorKindOf('person'), seat: actorKindOf('seat'), app: actorKindOf('app'), node: actorKindOf('node'), system: actorKindOf('system'), service: actorKindOf('service'), none: actorKindOf(null), undef: actorKindOf(undefined), empty: actorKindOf('') };
    check(kinds.person === 'human' && Object.entries(kinds).filter(([k]) => k !== 'person').every(([, v]) => v === 'ai'),
      'G12 产出方算人还是 AI：只有主体 kind 为 person 的记 human；席位、应用、节点、系统、服务、查不到的都记 ai', kinds);
    // 非人走不到生成：本机命令行（回环、不带浏览器标记）、本机页面（回环、同源浏览器）都是内置身份，生成 403——
    // 今天只有人的会话能走到产出方那一步；哪天内置身份被放进来，这里先红（#930 统筹增量验收）
    const before = (await bv(boss, 'GET', '/synth-orders/reports')).json?.reports?.length;
    const byCli = await srv.call('POST', '/api/bench-views/synth-orders/reports', { body: G({ subject: 'card:synth-orders@cli' }) });
    const byPage = await srv.call('POST', '/api/bench-views/synth-orders/reports', { headers: same, body: G({ subject: 'card:synth-orders@page' }) });
    const after = (await bv(boss, 'GET', '/synth-orders/reports')).json?.reports?.length;
    check(byCli.status === 403 && byPage.status === 403 && before === after,
      'G12 本机命令行、本机页面（内置身份，非人）生成报告：403，没出报告——走得到产出方的只有人的会话', { cli: `${byCli.status} ${byCli.text?.slice(0, 80)}`, page: `${byPage.status} ${byPage.text?.slice(0, 80)}`, n: [before, after] });
    // 两人制：管理口令改自定义角色只记成提议，属主放行前不生效；授予只起草、提交、没放行，也不生效
    const adminTok = { headers: { ...REMOTE, 'x-admin-token': ADMIN_TOKEN } };
    await cli('POST', '/api/roles/guest/copy', { id: 'rep-two', name: '合成·两人制' });
    await cli('PUT', '/api/roles/rep-two', { permissions: [{ actions: ['bench-store.render', 'bench-store.view-get'] }] });
    await cli('POST', '/api/roles/rep-two/approve');
    const proposed = await srv.call('PUT', '/api/roles/rep-two', { ...adminTok, body: { permissions: [{ actions: ['bench-store.render', 'bench-store.view-get', 'bench-store.report-generate', 'bench-store.report-read'] }] } });
    const gr = await activate({ principal: 'user:beta', role: 'rep-two', scope: '*' });
    const beforeApprove = await gen(member, G({ subject: 'card:synth-orders@two-1' }));
    const approved = await cli('POST', '/api/roles/rep-two/approve');
    const afterApprove = await gen(member, G({ subject: 'card:synth-orders@two-2' }));
    const gid2 = db.prepare("SELECT id FROM grants WHERE principal_id = 'user:beta' AND role = 'rep-two' AND status = 'active'").get()?.id;
    const rv2 = await cli('POST', `/api/grants/${gid2}/revoke`, { reason: '合成：G12 收回' });
    // 授予只起草、提交，没有放行
    const d = await srv.call('POST', '/api/grants', { body: { principal: 'user:beta', role: 'rep-two', scope: '*', reason: '合成：只提交' } });
    const sub = await srv.call('POST', `/api/grants/${d.json?.grant?.id}/submit`);
    const pending = await gen(member, G({ subject: 'card:synth-orders@two-3' }));
    const pendingList = await bv(member, 'GET', '/synth-orders/reports');
    check([200, 202].includes(proposed.status) && gr && beforeApprove.status === 403 && approved.status === 200 && afterApprove.status === 201 && rv2.status === 200
        && sub.status === 200 && pending.status === 403 && pendingList.status === 403,
      'G12 管理口令把自定义角色改成带报告动作，只是提议：属主放行前授给人，生成 403；放行后 201；授予只起草、提交没放行：生成、读清单 403',
      { proposed: [proposed.status, proposed.text?.slice(0, 120)], gr, beforeApprove: beforeApprove.status, approved: approved.status, afterApprove: [afterApprove.status, afterApprove.text?.slice(0, 100)], rv2: rv2.status, sub: sub.status, pending: pending.status, pendingList: pendingList.status });
  }
  console.log('F 验收建议的补测（报告第 1 步 A～D 合并后的跟进）');
  {
    const revoke = async (principal, role) => {
      const gid = db.prepare("SELECT id FROM grants WHERE principal_id = ? AND role = ? AND status = 'active'").get(principal, role)?.id;
      return (await cli('POST', `/api/grants/${gid}/revoke`, { reason: '合成：F 用完收回' })).status;
    };
    const rid0 = first.json?.report?.id;
    // F1（#930 验收 m11）按档授予的预设：普通员工（member，范围 *）读不了报告和清单
    const gm = await activate({ principal: 'user:beta', role: 'member', scope: '*' });
    const f1 = { view: (await bv(member, 'GET', '/synth-orders/view')).status, one: (await bv(member, 'GET', `/synth-orders/reports/${rid0}`)).status, list: (await bv(member, 'GET', '/synth-orders/reports')).status };
    const rv1 = await revoke('user:beta', 'member');
    // 台的动作全局都按 write 档判（judgment-builtins.ts），member 只有 read 档加点名的几个写动作，所以连视图也读不了：这里只守「读不了报告、清单」
    check(gm && f1.one === 403 && f1.list === 403 && rv1 === 200, 'F1 预设 member（范围 *）：读报告、读清单 403（视图也是 403：台的动作按 write 档判）', { gm, f1, rv1 });
    // F2（#932 验收 q3）领域授予：台绑到 zeta，持 area-member@area:zeta 的人读得了报告、清单，回应得了
    const ga = await activate({ principal: 'user:beta', role: 'area-member', scope: 'area:zeta' });
    const bz = await bv(boss, 'PUT', '/synth-orders/binding', { department: 'zeta' });
    const f2 = { one: (await bv(member, 'GET', `/synth-orders/reports/${rid0}`)).status, list: (await bv(member, 'GET', '/synth-orders/reports')).status,
      respond: (await bv(member, 'POST', `/synth-orders/reports/${rid0}/responses`, { stance: 'supplement', reason: '合成：领域成员补充' })).status };
    const ub = await bv(boss, 'PUT', '/synth-orders/binding', { department: '' });
    const f2off = (await bv(member, 'GET', `/synth-orders/reports/${rid0}`)).status;
    const rv2 = await revoke('user:beta', 'area-member');
    check(ga && bz.status === 200 && f2.one === 200 && f2.list === 200 && f2.respond === 201 && ub.status === 200 && f2off === 403 && rv2 === 200,
      'F2 台绑到 zeta：持 zeta 领域成员授予的人读报告、读清单 200，回应 201；解绑以后读 403', { ga, bz: bz.status, f2, ub: ub.status, f2off, rv2 });
    // F2b（#944 验收：读报告的范围档改成 read 的变异）按档给的、限定到领域的授予：自定义角色只有 read 档、范围 area:zeta，台绑到 zeta——
    // 读报告在范围档要 write，所以 403；范围档被放宽成 read 时就会 200
    await cli('POST', '/api/roles/guest/copy', { id: 'k-reader', name: '合成·只读档' });
    const kput = await cli('PUT', '/api/roles/k-reader', { permissions: [{ kinds: ['read'] }] });
    await cli('POST', '/api/roles/k-reader/approve');
    const gk = await activate({ principal: 'user:beta', role: 'k-reader', scope: 'area:zeta' });
    const bk = await bv(boss, 'PUT', '/synth-orders/binding', { department: 'zeta' });
    const f2b = { one: (await bv(member, 'GET', `/synth-orders/reports/${rid0}`)).status, list: (await bv(member, 'GET', '/synth-orders/reports')).status };
    const ubk = await bv(boss, 'PUT', '/synth-orders/binding', { department: '' });
    const rvk = await revoke('user:beta', 'k-reader');
    check(kput.status === 200 && gk && bk.status === 200 && f2b.one === 403 && f2b.list === 403 && ubk.status === 200 && rvk === 200,
      'F2b 只有 read 档、范围 area:zeta 的自定义角色，台绑到 zeta：读报告、读清单 403（读报告在范围档也按 write 判）', { kput: kput.status, gk, bk: bk.status, f2b, ubk: ubk.status, rvk });
    // F3（#932 验收 s1）台绑到一个领域：这个领域（dv-bound）的授予记进回应的位置，同一个人在别的领域（dv-else）的授予不记。
    // 原来测的是没迁成领域的老部门（dept: 授予）；部门已清退，台只能绑领域，改成同一条规则在两个领域上测（领域和授予直接写库造，scripts/lib/area-seed.mjs）
    const seed = areaSeed(join(srv.data, 'workbench-market.db'));
    seed.area('dv-bound', '合成台绑的领域'); seed.area('dv-else', '合成别的领域');
    seed.grant('user:alpha', 'area-member', 'area:dv-bound'); seed.grant('user:alpha', 'area-member', 'area:dv-else');
    const bd = await bv(boss, 'PUT', '/synth-orders/binding', { department: 'dv-bound' });
    const rep3 = await gen(boss, G({ subject: 'card:synth-orders@area' }));
    const r3 = await bv(boss, 'POST', `/synth-orders/reports/${rep3.json?.report?.id}/responses`, { claim_key: 'conclusion-1', stance: 'agree', reason: '合成：看领域位置' });
    const pos3 = r3.json?.response?.position ?? '';
    const ub3 = await bv(boss, 'PUT', '/synth-orders/binding', { department: '' });
    check(bd.status === 200 && r3.status === 201 && pos3.includes('area-member@area:dv-bound') && !pos3.includes('dv-else') && ub3.status === 200,
      'F3 台绑到领域 dv-bound：area:dv-bound 的授予记进位置，同一个人在 area:dv-else 的授予不记', { bd: [bd.status, bd.text?.slice(0, 100)], r3: r3.status, pos3, ub3: ub3.status });
    // F4（#937 验收 s5）读旧报告带的是它生成时那一版模板（第 1 版有结论、风险两类），不是现在生效的第 2 版
    const old = (await bv(boss, 'GET', `/synth-orders/reports/${rid0}`)).json;
    const kinds = (old?.template?.claims ?? []).map((c) => c.kind);
    check(old?.report?.template_version === 1 && JSON.stringify(kinds) === JSON.stringify(['conclusion', 'risk']),
      'F4 读第 1 版模板生成的旧报告：带回的模板是第 1 版的（结论、风险两类），不是现在生效的第 2 版', { tv: old?.report?.template_version, kinds });
  }

  console.log('S 跨台的同一事物（报告第 1 步 F，用例 16）：GET /api/report-subjects/:subject 按读者能读的台裁剪');
  {
    const SUBJ = 'card:synth-shared@2026-11';
    const subj = (opts, s = encodeURIComponent(SUBJ), q = '') => srv.call('GET', `/api/report-subjects/${s}${q}`, opts);
    const storeFile = (slug) => join(srv.data, 'bench-stores', `${slug}.sqlite`);
    // synth-other（R6e 建的，绑在 eta 领域）补数据集、视图、绑定，好在两个台上都生成同一件事物的报告
    await bv(boss, 'PUT', '/synth-other/datasets/orders', { key: ['id'], columns: [{ name: 'id', type: 'integer', label: '单号' }, { name: 'day', type: 'date', label: '日期' }, { name: 'amount', type: 'decimal', label: '金额' }] });
    await srv.call('POST', '/api/bench-views/synth-other/datasets/orders/rows?op=replace', { ...boss, raw: JSON.stringify([{ id: 7, day: '2026-11-05', amount: 70 }]) });
    const ov = await bv(boss, 'PUT', '/synth-other/view', { doc: VIEW, base: 0, note: '合成' });
    const ob = await bv(boss, 'PUT', '/synth-other/reports/monthly/binding', { base: 0, slots: BINDING });
    const rA = await gen(boss, G({ subject: SUBJ }));
    const rB = await bv(boss, 'POST', '/synth-other/reports', G({ subject: SUBJ, claims: [{ kind: 'conclusion', text: '别的台的结论', basis: [{ slot: 'orders', key: [7] }] }] }));
    // 第三个台登记了、从没开过台库：跨台读不能为了它顺手建库
    const mkE = await bv(boss, 'POST', '', { slug: 'synth-empty', title: '合成空台' });
    const emptyBefore = existsSync(storeFile('synth-empty'));
    const all = await subj(boss);
    const emptyAfter = existsSync(storeFile('synth-empty'));
    const slugs = (r) => (r.json?.benches ?? []).map((x) => x.bench?.slug).sort();
    check(ov.status === 200 && ob.status === 200 && rA.status === 201 && rB.status === 201 && mkE.status === 201
        && all.status === 200 && JSON.stringify(slugs(all)) === JSON.stringify(['synth-orders', 'synth-other']) && all.json?.total === 2
        && (all.json?.benches ?? []).every((x) => x.reports.length === 1 && x.reports[0].subject === SUBJ)
        && emptyBefore === false && emptyAfter === false,
      'S1 管理层：两个台上同一件事物的报告都列出（各一份，合计 2），带台名；登记了但没开过台库的台不列、也不被顺手建库',
      { ov: ov.status, ob: [ob.status, ob.text?.slice(0, 120)], rA: rA.status, rB: [rB.status, rB.text?.slice(0, 120)], mkE: mkE.status, all: [all.status, slugs(all), all.json?.total], emptyBefore, emptyAfter });

    // 反例（用例 16）：持 zeta 领域授予的人，只读得了绑到 zeta 的 synth-orders；synth-other（绑在 eta）上的报告不出现，份数也不出现
    const ga = await activate({ principal: 'user:beta', role: 'area-member', scope: 'area:zeta' });
    const bz = await bv(boss, 'PUT', '/synth-orders/binding', { department: 'zeta' });
    const part = await subj(member);
    const otherOnly = await subj(member, encodeURIComponent(SUBJ), '?limit=50');
    const ub = await bv(boss, 'PUT', '/synth-orders/binding', { department: '' });
    // 台解绑以后，这个人一个台都读不了：200、空清单、合计 0（不回 403，不暗示别处有）
    const none = await subj(member);
    const gid = db.prepare("SELECT id FROM grants WHERE principal_id = 'user:beta' AND role = 'area-member' AND status = 'active'").get()?.id;
    const rv = await cli('POST', `/api/grants/${gid}/revoke`, { reason: '合成：S 用完收回' });
    const leak = (r) => /synth-other|合成别的台|别的台的结论/.test(r.text ?? '');
    check(ga && bz.status === 200 && part.status === 200 && JSON.stringify(slugs(part)) === JSON.stringify(['synth-orders']) && part.json?.total === 1
        && !leak(part) && otherOnly.status === 200 && otherOnly.json?.total === 1 && !leak(otherOnly)
        && ub.status === 200 && none.status === 200 && (none.json?.benches ?? []).length === 0 && none.json?.total === 0 && !leak(none) && rv.status === 200,
      'S2 反例（用例 16）：持 zeta 领域授予的人只看到绑在 zeta 的台上那一份，合计 1；绑在别的领域的台上的报告、台名、份数都不出现。台解绑后一个台都读不了：200、空清单、合计 0',
      { ga, bz: bz.status, part: [part.status, slugs(part), part.json?.total, leak(part)], otherOnly: [otherOnly.status, otherOnly.json?.total], ub: ub.status, none: [none.status, none.text?.slice(0, 120)], rv: rv.status });

    // 预设 member（全公司范围，有取数、没有读报告）：也一个台都读不了
    const gm = await activate({ principal: 'user:beta', role: 'member', scope: '*' });
    const asMember = await subj(member);
    const gmid = db.prepare("SELECT id FROM grants WHERE principal_id = 'user:beta' AND role = 'member' AND status = 'active'").get()?.id;
    const rvm = await cli('POST', `/api/grants/${gmid}/revoke`, { reason: '合成：S 用完收回' });
    // 认人：没登录 401、管理口令 403（台里是业务数据，管理口令看不了）、跨站 403；写错的事物 400；没有报告的事物 200 空
    const anon = await srv.call('GET', `/api/report-subjects/${encodeURIComponent(SUBJ)}`, { headers: REMOTE });
    const tok = await srv.call('GET', `/api/report-subjects/${encodeURIComponent(SUBJ)}`, { headers: { ...REMOTE, 'x-admin-token': ADMIN_TOKEN } });
    const cross = await srv.call('GET', `/api/report-subjects/${encodeURIComponent(SUBJ)}`, { headers: { ...REMOTE, 'sec-fetch-site': 'cross-site' }, session: P.boss });
    const bad = await subj(boss, 'nope');
    const badLimit = await subj(boss, encodeURIComponent(SUBJ), '?limit=x');
    const miss = await subj(boss, encodeURIComponent('card:synth-nothing'));
    check(gm && asMember.status === 200 && asMember.json?.total === 0 && !leak(asMember) && rvm.status === 200
        && anon.status === 401 && !('benches' in (anon.json ?? {})) && tok.status === 403 && !('benches' in (tok.json ?? {})) && cross.status === 403
        && bad.status === 400 && badLimit.status === 400 && miss.status === 200 && miss.json?.total === 0,
      'S3 预设 member 读不了报告：空清单；没登录 401、管理口令 403、跨站 403，都不带清单；事物写错、limit 写错 400；没有报告的事物 200、合计 0',
      { asMember: [asMember.status, asMember.json?.total], rvm: rvm.status, anon: anon.status, tok: tok.status, cross: cross.status, bad: bad.status, badLimit: badLimit.status, miss: [miss.status, miss.json?.total] });
  }

  console.log('S4 （#996 验收探针）判法和单台清单一致：只有 render、只有 respond 的授予，单台清单 403，跨台清单也读不了');
  {
    const SUBJ4 = 'card:synth-orders@2026-11';
    const bossAll = await srv.call('GET', `/api/report-subjects/${encodeURIComponent(SUBJ4)}`, boss);
    for (const role of ['probe-render-only', 'respond-only']) {
      if (role === 'probe-render-only') {
        await cli('POST', '/api/roles/guest/copy', { id: role, name: '探针只看台' });
        await cli('PUT', `/api/roles/${role}`, { permissions: [{ actions: ['bench-store.render', 'bench-store.view-get'] }] });
        await cli('POST', `/api/roles/${role}/approve`);
      }
      const ga = await activate({ principal: 'user:beta', role, scope: '*' });
      const single = await bv(member, 'GET', '/synth-orders/reports');
      const cross = await srv.call('GET', `/api/report-subjects/${encodeURIComponent(SUBJ4)}`, member);
      const gid = db.prepare("SELECT id FROM grants WHERE principal_id = 'user:beta' AND role = ? AND status = 'active'").get(role)?.id;
      const rv = await cli('POST', `/api/grants/${gid}/revoke`, { reason: '合成：S4 用完收回' });
      check(ga && single.status === 403 && cross.status === 200 && cross.json?.total === 0 && (cross.json?.benches ?? []).length === 0 && rv.status === 200 && (bossAll.json?.total ?? 0) > 0,
        `S4 ${role}：单台清单 403，跨台清单空（管理层同一事物有报告，所以不是没数据）`, { ga, single: single.status, cross: [cross.status, cross.json?.total], boss: [bossAll.status, bossAll.json?.total], rv: rv.status });
    }
  }

  console.log('S5 （#996 验收建议①～④）合计是份数、limit 按台、names 不带出别台、没有这件事物报告的台不列');
  {
    const SUBJ5 = 'card:synth-s5@2026-11';
    const subj5 = (opts, s = encodeURIComponent(SUBJ5), q = '') => srv.call('GET', `/api/report-subjects/${s}${q}`, opts);
    // 第二个维度（跨领域，alpha 发模板、sys 复核后生效），绑到 synth-other；synth-other 上的报告由 sys 生成：维度和产出方都和 synth-orders 不同
    const d2 = await cli('POST', '/api/report-dimensions', { id: 'mdim2', title: '合成第二维度S5' });
    const t2 = await pub('mdim2', { body: tpl() });
    const r2 = await srv.call('POST', '/api/report-dimensions/mdim2/templates/1/review', { ...sys, body: {} });
    const a2 = await cli('POST', '/api/report-dimensions/mdim2/activate', { version: 1 });
    const b2 = await bv(boss, 'PUT', '/synth-other/reports/mdim2/binding', { base: 0, slots: BINDING });
    // synth-orders 上同一件事物两份（boss 生成），synth-other 上一份（sys 生成）：台数 2、份数 3，分得开
    const o1 = await gen(boss, G({ subject: SUBJ5 }));
    const o2 = await gen(boss, G({ subject: SUBJ5 }));
    const x1 = await bv(sys, 'POST', '/synth-other/reports', { dimension: 'mdim2', subject: SUBJ5, inputs: INPUTS, claims: [{ kind: 'conclusion', text: 'S5 第二维度的结论', basis: [{ slot: 'orders', key: [7] }] }] });
    const by = (r) => Object.fromEntries((r.json?.benches ?? []).map((x) => [x.bench?.slug, x]));
    const all = await subj5(boss);
    const one = await subj5(boss, encodeURIComponent(SUBJ5), '?limit=1');
    const A = by(all), L = by(one);
    check(d2.status === 201 && t2.status === 201 && r2.status === 200 && a2.status === 200 && b2.status === 200 && o1.status === 201 && o2.status === 201 && x1.status === 201
        && all.status === 200 && A['synth-orders']?.reports.length === 2 && A['synth-other']?.reports.length === 1 && (all.json?.benches ?? []).length === 2 && all.json?.total === 3,
      'S5① 一个台上同一件事物两份、另一个台一份：合计 3（份数），不是 2（台数）',
      { d2: d2.status, t2: t2.status, r2: r2.text?.slice(0, 120), a2: a2.status, b2: [b2.status, b2.text?.slice(0, 120)], o: [o1.status, o2.status], x1: [x1.status, x1.text?.slice(0, 160)], all: [all.status, all.json?.total, Object.keys(A)] });
    check(one.status === 200 && L['synth-orders']?.reports.length === 1 && L['synth-other']?.reports.length === 1 && one.json?.total === 2,
      'S5② ?limit=1：每个台只回 1 份，合计 2', { one: [one.status, one.json?.total, Object.entries(L).map(([k, v]) => [k, v.reports.length])] });
    const keysOf = (o) => Object.keys(o ?? {}).sort().join(',');
    const own = (x) => x && keysOf(x.names?.dimensions) === [...new Set(x.reports.map((r) => r.dimension_id))].sort().join(',')
      && keysOf(x.names?.actors) === [...new Set(x.reports.map((r) => r.producer))].sort().join(',');
    const ord = A['synth-orders'], oth = A['synth-other'];
    check(own(ord) && own(oth) && keysOf(ord?.names?.dimensions) === 'monthly' && keysOf(oth?.names?.dimensions) === 'mdim2'
        && keysOf(ord?.names?.actors) !== keysOf(oth?.names?.actors) && !JSON.stringify(ord ?? {}).includes('合成第二维度S5'),
      'S5③ 两个台维度、产出方都不同：每个台的 names 只有它自己报告里的维度和产出方，不带出别台的', { ord: ord?.names, oth: oth?.names });
    // ④ 口径（#996 验收建议④，按现行为定）：读得了、台库也在，但没有这件事物报告的台不列出；没有任何报告的事物回 200、空清单
    const none = await subj5(boss, encodeURIComponent('card:synth-s5-none'));
    check(none.status === 200 && none.json?.total === 0 && (none.json?.benches ?? []).length === 0,
      'S5④ 两个台都读得了、台库都在，但都没有这件事物的报告：benches 为空，不列「reports: []」的台', { none: [none.status, none.text?.slice(0, 160)] });
  }

  console.log('N 名字取不到时给 null，不退回内部串（#965 y3）');
  {
    // 位置里的范围指向已经不在的领域、回应者在主体表里查不到：正常流程造不出来（台只能绑在存在的领域上），直接往台库写一条回应。
    // 放在最后，免得这条回应影响前面各节的计数
    const rid0 = first.json?.report?.id;
    const store = new DatabaseSync(join(srv.data, 'bench-stores', 'synth-orders.sqlite'));
    const maxId = Number(store.prepare('SELECT COALESCE(MAX(id), 0) AS n FROM bs_report_responses').get().n);
    let wrote = false;
    try {
      store.prepare("INSERT INTO bs_report_responses (id, report_id, claim_key, stance, reason, responder, responder_kind, position, supersedes, created_at) VALUES (?, ?, '', 'supplement', '合成：范围名取不到', 'user:ghost-n1', 'human', 'area-member@area:ghost-n1,management@*', NULL, ?)").run(maxId + 1, rid0, Date.now());
      wrote = true;
    } catch (e) { wrote = String(e?.message ?? e); }
    store.close();
    const rd = await bv(boss, 'GET', `/synth-orders/reports/${rid0}`);
    const pos = rd.json?.names?.positions?.['area-member@area:ghost-n1,management@*'];
    const roleNames = new Map(((await cli('GET', '/api/roles')).json?.roles ?? []).map((x) => [x.id, x.name]));
    check(wrote === true && rd.status === 200 && Array.isArray(pos) && pos.length === 2
        && pos[0].role === roleNames.get('area-member') && pos[0].scope === null
        && pos[1].role === roleNames.get('management') && pos[1].scope === '全公司'
        && rd.json?.names?.actors?.['user:ghost-n1'] === null && !JSON.stringify(rd.json?.names ?? {}).includes('"area:ghost-n1"'),
      'N1 范围指向不在的领域：names.positions 里这一项的 scope 是 null（不退回 area:…），角色名照给；回应者查不到：actors 里是 null（页面都写「未命名」）',
      { wrote, status: rd.status, pos, actor: rd.json?.names?.actors?.['user:ghost-n1'] });
  }
  console.log('#994 P1 台库报告族只增守护：真实写路径建出来的台库全部在位');
  {
    // 合同清单从 db.ts 的 benchSqlKit 取（和服务同一份语句）；db.ts 一引用就开主库，开在本测试自己的空目录里，不碰实例的数据目录
    const kitDir = join(OUT, 'guard-kit');
    mkdirSync(kitDir, { recursive: true });
    const savedDataDir = process.env.DATA_DIR;
    process.env.DATA_DIR = kitDir;
    const { benchSqlKit } = await import(pathToFileURL(join(ROOT, 'server', 'src', 'db.ts')).href);
    if (savedDataDir === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = savedDataDir;
    const { inspectReportGuards } = await import(pathToFileURL(join(ROOT, 'server', 'src', 'services', 'bench-report-guards.ts')).href);
    // 只读连接核账（实例开着，库是 WAL：只读连接照 SQLite 规矩会在 -shm 里登记读标记，库文件和 -wal 不写）
    const ro = new DatabaseSync(join(srv.data, 'bench-stores', 'synth-orders.sqlite'), { readOnly: true });
    let inv;
    try { inv = inspectReportGuards(ro, 'sqlite', benchSqlKit('sqlite').reportGuards); } finally { ro.close(); }
    check(inv.scope === 'checked' && inv.counts.present === 15 && inv.results.length === 15,
      '#994 P1：生成过报告、回应过的台库，报告族 15 条只增守护（各表三条、论断冻结、两条更正链唯一索引）全部 present', inv.counts);
  }
  console.log('治理试点：精确作用域、MCP 和 REST、站内确认');
  {
    const area = 'zeta', bench = 'synth-orders', dimension = 'zdim';
    const benchPath = '/synth-orders';
    const bound = await bv(boss, 'PUT', benchPath + '/binding', { department: area });
    const proposerRole = await activate({ principal: 'user:beta', role: 'management', scope: '*' });
    const activeArea = db.prepare('SELECT status FROM areas WHERE id = ?').get(area)?.status;
    const lead = activeArea === 'active' || await activate({ principal: 'user:alpha', role: 'area-lead', scope: 'area:' + area });
    const created = await srv.call('POST', '/api/mcp/sessions', { ...member, body: { name: 'governance-synthetic-session', responsible_principal: 'user:beta' } });
    // 命名会话需站内管理员本人创建。这组以合成主库路径模拟已确认存量会话，仍用真实令牌过网关。
    const token = created.json?.token ?? 'b'.repeat(64);
    if (!created.json?.token) {
      db.prepare("INSERT INTO mcp_sessions (name, token_sha256, responsible_principal) VALUES ('governance-bound-fixture', ?, 'user:beta')").run(createHash('sha256').update(token).digest('hex'));
    }
    const bearer = { ...REMOTE, Authorization: 'Bearer ' + token };
    const access = await srv.call('POST', '/api/mcp-rest/tools/access_request', { headers: bearer, body: {
      area, actions: ['report.governance-bench-bind'], reason: '合成绑定', report_scope: { bench, dimension },
    } });
    const ref = access.json?.request?.ref;
    const okGrant = ref ? await srv.call('POST', '/api/areas/zeta/access-requests/' + ref.slice(5) + '/approve', { ...boss, body: {} }) : null;
    const dim = await srv.call('GET', '/api/report-dimensions/zdim/templates/1', boss);
    const view = await bv(boss, 'GET', benchPath + '/view');
    const current = await bv(boss, 'GET', benchPath + '/reports/zdim/binding');
    const viewSha = view.json?.sha256 ?? view.json?.view?.sha256;
    const templateSha = dim.json?.template?.sha256 ?? dim.json?.sha256;
    if (!viewSha || !templateSha) throw Error('合成模板或视图未取得摘要：' + JSON.stringify({ bound: bound.status, lead, proposerRole, access: access.status, view: Object.keys(view.json ?? {}), dim: Object.keys(dim.json ?? {}) }));
    const input = { op: 'bench-bind', idempotency_key: 'bind-fixture-1', args: {
      bench, dimension, template_version: 1, template_sha256: templateSha, base: current.json?.binding?.version ?? 0,
      view_version: view.json?.version ?? view.json?.view?.version, view_sha256: viewSha, slots: BINDING,
    } };
    const rest = body => srv.call('POST', '/api/report-governance/proposals', { headers: bearer, body });
    const ask = await rest(input);
    const wrongDimension = await rest({ ...input, args: { ...input.args, dimension: 'monthly' } });
    const missingDimension = await rest({ ...input, args: { ...input.args, dimension: 'missing-dimension' } });
    check(bound.status === 200 && lead && proposerRole && okGrant?.status === 200 && ask.status === 202 && ask.json?.status === 'pending' &&
      wrongDimension.status === 403 && wrongDimension.text === missingDimension.text,
      'RG1 授予精确到台和维度，未授权与未登记目标同拒', { bound: bound.status, lead, proposerRole, grant: okGrant?.status, access: access.text, ask: ask.text, wrong: wrongDimension.text });
    if (!ask.json?.id) throw Error('治理夹具未提案：' + ask.text);
    const catalog = await srv.call('POST', '/api/mcp-rest/tools/access_info', { headers: bearer, body: {} });
    const governance = catalog.json?.capabilities?.filter(row => row.name.startsWith('report.governance-')) ?? [];
    const fields = 'area,description,granted,kind,name';
    check(catalog.status === 200 && governance.map(row => row.name).sort().join(',') === 'report.governance-propose,report.governance-result' &&
      governance.every(row => Object.keys(row).sort().join(',') === fields && row.granted === true),
      'RG6 默认 access_info 只列两条治理简行，不展开参数', { status: catalog.status, governance });
    const id = ask.json.id;
    const invoked = await srv.call('POST', '/mcp', { headers: bearer, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
      name: 'invoke', arguments: { target: 'report.governance-propose', args: input },
    } } });
    const rpc = JSON.parse(invoked.json?.result?.content?.[0]?.text ?? '{}');
    const before = await bv(boss, 'GET', benchPath + '/reports/zdim/binding');
    const inbox = await srv.call('GET', '/api/report-governance/inbox', boss);
    const frozen = inbox.json?.proposals?.find(row => row.id === id);
    const path = '/api/report-governance/inbox/' + id + '/confirm';
    // 「关注」里的同一批请求（角标、全景数的都是它）：谁看得到，和确认入口同一个判法
    const outsider = who(SESSIONS.noAdminFlag);
    await srv.call('GET', '/api/auth/viewer', { session: SESSIONS.noAdminFlag });
    const waiting = async (opts) => ({ cards: (await srv.call('GET', '/api/attention', opts)).json?.items?.filter(row => row.source === 'report-governance') ?? null,
      inbox: ((await srv.call('GET', '/api/report-governance/inbox', opts)).json?.proposals ?? []).map(row => row.id) });
    const [bossSees, memberSees, outsiderSees] = [await waiting(boss), await waiting(member), await waiting(outsider)];
    const [card] = bossSees.cards ?? [];
    check([bossSees, memberSees].every(x => x.cards?.length === 1 && x.cards[0].source_id === id && x.inbox.join() === id) && outsiderSees.cards?.length === 0 && outsiderSees.inbox.length === 0 &&
      card.title === '报告绑定：合成订单台 · 合成 zeta 的维度' && card.link === '/attention',
      'RG8 绑定的请求在能确认的人的「关注」里有一件，写明哪个台、哪个维度；不能确认的人没有，和确认入口逐人一致', { bossSees, memberSees, outsiderSees });
    const confirmation = { snapshot_sha256: frozen?.snapshot_sha256 };
    const cliDenied = await srv.call('POST', path, { body: confirmation });
    const noBrowserEvidence = await srv.call('POST', path, { session: P.boss, body: confirmation });
    const agentDenied = await srv.call('POST', path, { headers: bearer, body: confirmation });
    const crossDenied = await srv.call('POST', path, { ...boss, headers: { ...boss.headers, origin: 'https://other.example.test', 'sec-fetch-site': 'cross-site' }, body: confirmation });
    const confirmed = await srv.call('POST', path, { ...boss, body: confirmation });
    const after = await bv(boss, 'GET', benchPath + '/reports/zdim/binding');
    const result = await srv.call('GET', '/api/report-governance/proposals/' + id, { headers: bearer });
    check(rpc.id === id && before.json?.binding?.version === current.json?.binding?.version && frozen && cliDenied.status === 401 &&
      agentDenied.status === 403 && noBrowserEvidence.status === 403 && crossDenied.status === 403 && confirmed.json?.status === 'confirmed' &&
      after.json?.binding?.version === input.args.base + 1 && result.json?.result?.version === input.args.base + 1 && !result.json?.frozen,
      'RG2 MCP 与 REST 幂等同一提案，只有有权同源自然人确认才写绑定', { rpc, frozen: !!frozen, cliDenied, agentDenied, noBrowserEvidence, crossDenied, confirmed, result });
    const replayConfirm = await srv.call('POST', path, { ...boss, body: confirmation });
    const duplicate = await rest({ ...input, args: { ...input.args, base: input.args.base + 1 } });
    const proposal2 = await rest({ ...input, idempotency_key: 'bind-fixture-2', args: { ...input.args, base: input.args.base + 1 } });
    const inbox2 = await srv.call('GET', '/api/report-governance/inbox', boss);
    const second = inbox2.json?.proposals?.find(row => row.id === proposal2.json?.id);
    if (!second) throw Error('第二条提案未冻结：' + proposal2.text);
    await rows([{ id: 100, day: '2026-11-18', amount: 1 }], 'append');
    const stale = await srv.call('POST', '/api/report-governance/inbox/' + second.id + '/confirm', { ...boss, body: { snapshot_sha256: second.snapshot_sha256 } });
    const unchanged = await bv(boss, 'GET', benchPath + '/reports/zdim/binding');
    check(replayConfirm.json?.result?.version === input.args.base + 1 && duplicate.status === 409 && stale.json?.status === 'conflict' &&
      unchanged.json?.binding?.version === input.args.base + 1, 'RG3 同号重试只回原版本，异参数冲突，来源修订漂移不写绑定', { replayConfirm, duplicate, stale, unchanged });
    // 模拟台库已提交但主库回执暂不可写。只能用持久绑定回执对账，不能再追加一版。
    const proposal3 = await rest({ ...input, idempotency_key: 'bind-fixture-3', args: { ...input.args, base: input.args.base + 1 } });
    const inbox3 = await srv.call('GET', '/api/report-governance/inbox', boss);
    const third = inbox3.json?.proposals?.find(row => row.id === proposal3.json?.id);
    if (!third) throw Error('第三条提案未冻结：' + proposal3.text);
    const path3 = '/api/report-governance/inbox/' + third.id + '/confirm';
    const confirm3 = { ...boss, body: { snapshot_sha256: third.snapshot_sha256 } };
    db.exec("CREATE TRIGGER fixture_settlement_failure BEFORE UPDATE ON report_governance_proposals WHEN NEW.status = 'confirmed' BEGIN SELECT RAISE(ABORT, 'fixture: lost settlement'); END");
    let firstConfirm;
    try { firstConfirm = await srv.call('POST', path3, confirm3); }
    finally { db.exec('DROP TRIGGER fixture_settlement_failure'); }
    const unsettled = db.prepare('SELECT status FROM report_governance_proposals WHERE id = ?').get(Number(third.id.slice(2)))?.status;
    const committed = await bv(boss, 'GET', benchPath + '/reports/zdim/binding');
    const recovered = await srv.call('POST', path3, confirm3);
    const settled = await bv(boss, 'GET', benchPath + '/reports/zdim/binding');
    check(firstConfirm.status >= 400 && unsettled === 'confirming' && committed.json?.binding?.version === input.args.base + 2 &&
      recovered.json?.status === 'confirmed' && recovered.json?.result?.version === input.args.base + 2 &&
      settled.json?.binding?.version === committed.json?.binding?.version,
      'RG5 台库提交后主库回执失败，重试查持久回执收敛且不重写绑定', { firstConfirm, unsettled, committed, recovered, settled });
    const proposalCount = () => db.prepare('SELECT COUNT(*) AS n FROM report_governance_proposals').get().n;
    const approval = db.prepare('SELECT * FROM area_access_requests WHERE id = ?');
    const approvalId = Number(ref.slice(5));
    const approvedBefore = approval.get(approvalId);
    const grantId = db.prepare("SELECT id FROM grants WHERE principal_id = 'user:beta' AND role = 'management' AND scope = '*' AND status = 'active'").get()?.id;
    const currentInput = { ...input, args: { ...input.args, base: settled.json?.binding?.version } };
    const allowed = await rest({ ...currentInput, idempotency_key: 'bind-fixture-grant-active' });
    const revokeManagement = await cli('POST', '/api/grants/' + grantId + '/revoke', { reason: '合成：验证报告治理当前授予撤销' });
    const countBefore = proposalCount();
    const denied = await rest({ ...currentInput, idempotency_key: 'bind-fixture-grant-revoked' });
    const countAfter = proposalCount();
    const approvedAfter = approval.get(approvalId);
    check(allowed.status === 202 && revokeManagement.status === 200 && approvedBefore?.status === 'approved' &&
      JSON.stringify(approvedBefore) === JSON.stringify(approvedAfter) && denied.status === 403 && denied.text === wrongDimension.text &&
      countAfter === countBefore, 'RG7 台和维度批准保留，责任人当前账户失权同拒且无新增提案',
      { allowed: allowed.status, revoked: revokeManagement.status, approval: approvedAfter?.status, denied: denied.status, counts: [countBefore, countAfter] });
    // 恢复账户授予，让后续改绑回转测试只受台范围的约束。
    if (!await activate({ principal: 'user:beta', role: 'management', scope: '*' })) throw Error('未恢复合成报告治理授予');
    const moved = await bv(boss, 'PUT', benchPath + '/binding', { department: '' });
    const movedBack = await bv(boss, 'PUT', benchPath + '/binding', { department: area });
    const lost = await srv.call('GET', '/api/report-governance/proposals/' + id, { headers: bearer });
    check(moved.status === 200 && movedBack.status === 200 && lost.status === 403, 'RG4 台范围改绑再回转不会恢复旧会话批准', { moved: moved.status, movedBack: movedBack.status, lost });
  }
  console.log('V3 平铺报告正文');
  {
    const name = 'report-v3';
    const conv = (content) => tpl({ schema_version: 3, body: {
      root: 'main', elements: {
        main: { type: 'document', props: {}, children: ['summary', 'numbers'] },
        summary: { type: 'section', props: { title: '合成报告' }, children: ['count'] },
        count: { type: 'text', props: { content } },
        numbers: { type: 'text', props: { content: { $join: { ref: { scope: 'slot', name: 'orders', column: 'id' } }, separator: ' / ' } } },
      },
    } });
    const count = { $count: { ref: { scope: 'slot', name: 'orders' } } };
    const valid = conv({ $concat: ['订单 ', count, ' 条，率 ',
      { $format: 'percent', locale: 'en-US', value: { $math: 'divide', a: count, b: 4 } },
      '，日期 ', { $format: 'date', locale: 'en-US', value: '2026-11-02T00:01:00Z' },
      '，摘要 ', { ref: { scope: 'field', name: 'summary' } },
    ] });
    const cycle = structuredClone(valid);
    cycle.body.elements.summary.children.push('main');
    const stray = structuredClone(valid);
    stray.body.elements.stray = { type: 'text', props: { content: '孤立' } };
    const event = structuredClone(valid);
    event.body.elements.count.on = { press: 'write' };
    await cli('POST', '/api/report-dimensions', { id: name, title: '合成平铺报告' });
    const rejected = [];
    for (const item of [cycle, stray, event, conv({ $state: '/inputs/fields/summary' }), conv({ $count: [], $concat: [] })]) {
      rejected.push((await pub(name, { body: item })).status);
    }
    check(rejected.every((status) => status === 400), 'V3a 发布拒循环、孤立元素、事件和非白名单或混写指令', rejected);
    const oldVersion = await pub(name, { body: tpl() });
    const review = await srv.call('POST', '/api/report-dimensions/' + name + '/templates/1/review', { ...sys, body: {} });
    const nextVersion = await pub(name, { body: valid });
    const act = await cli('POST', '/api/report-dimensions/' + name + '/activate', { version: 2 });
    check(oldVersion.status === 201 && review.status === 200 && nextVersion.status === 201 && nextVersion.json?.template?.kind === 'layout' && act.status === 200,
      'V3b 判据相同的 v3 只换版式，继承 v2 的复核', { old: oldVersion.status, review: review.status, next: nextVersion.json, active: act.status });
    await rows([{ id: 1, day: '2026-11-03', amount: 1 }, { id: 2, day: '2026-11-09', amount: 2 }]);
    const bound = await bind(boss, BINDING, 0, name);
    const request = G({ dimension: name, subject: 'card:v3-freeze', inputs: { ...INPUTS, fields: { summary: '{"$math":"add","a":5,"b":9}' } } });
    const filled = await gen(boss, request);
    const frozen = filled.json?.report?.body;
    const nextRows = await rows([{ id: 1, day: '2026-11-03', amount: 10 }]);
    const loaded = await bv(boss, 'GET', '/synth-orders/reports/' + filled.json?.report?.id);
    check(bound.status === 200 && filled.status === 201 && nextRows.status === 200 && loaded.status === 200 && frozen?.schema_version === 2 &&
      frozen.body?.[0]?.children?.[0]?.content === '订单 2 条，率 50%，日期 11/02/2026，摘要 {"$math":"add","a":5,"b":9}' &&
      frozen.body?.[1]?.content === '1 / 2' && JSON.stringify(loaded.json?.report?.body) === JSON.stringify(frozen),
      'V3c 服务端冻结五种指令，数据字段只作文字、改行后冻结正文保持', { bound: bound.status, filled: filled.status, nextRows: nextRows.status, frozen });
    const arithmetic = await pub(name, { body: conv({ $math: 'divide', a: 1, b: 0 }) });
    const a3 = await cli('POST', '/api/report-dimensions/' + name + '/activate', { version: 3 });
    const b3 = await bind(boss, BINDING, 1, name);
    const noReport = await gen(boss, request);
    check(arithmetic.status === 201 && a3.status === 200 && b3.status === 200 && noReport.status === 400 && noReport.text.includes('invalid_expression_number'),
      'V3d 运行期非有限算术报400，不冻结半份报告', { published: arithmetic.status, activate: a3.status, binding: b3.status, generate: noReport.text });

    const statTemplate = conv({ $format: 'percent', value: 0.211, minimum_fraction_digits: 2, maximum_fraction_digits: 2 });
    const elements = statTemplate.body.elements;
    elements.main.children.push('stat');
    elements.stat = { type: 'data-view', props: { component: 'stat', data: 'orders', props: {
      value: 'amount', format: { style: 'percent', minimum_fraction_digits: 2, maximum_fraction_digits: 2 },
    } } };
    const v4 = await pub(name, { body: statTemplate });
    const a4 = await cli('POST', '/api/report-dimensions/' + name + '/activate', { version: 4 });
    const b4 = await bind(boss, BINDING, 2, name);
    const sample = await rows([{ id: 1, day: '2026-11-03', amount: 0.211 }]);
    const withStat = await gen(boss, { ...request, subject: 'card:v3-stat-format' });
    const statBody = withStat.json?.report?.body;
    const node = statBody?.body?.find((n) => n.id === 'stat');
    await rows([{ id: 1, day: '2026-11-03', amount: 0.5 }]);
    const readStat = await bv(boss, 'GET', '/synth-orders/reports/' + withStat.json?.report?.id);
    check(v4.status === 201 && a4.status === 200 && b4.status === 200 && sample.status === 200 && withStat.status === 201 && readStat.status === 200 &&
      statBody?.body?.[0]?.children?.[0]?.content === '21.10%' && node?.display_text === '21.10%' && node?.data?.rows?.[0]?.amount === 0.211 &&
      JSON.stringify(readStat.json?.report?.body) === JSON.stringify(statBody),
      'V3e 文字及统计卡均冻结 21.10%，原数仍是 0.211，修改源行后读回不变',
      { published: v4.status, activate: a4.status, binding: b4.status, generate: withStat.status, read: readStat.status, node });

    const labelled = conv({ $concat: ['首笔 ', { $format: 'number', value: { $first: 'orders', col: 'amount' }, minimum_fraction_digits: 2, maximum_fraction_digits: 2 }, ' / ', { $cell: ['orders', 1, 'id'] }] });
    labelled.body.elements.main.children.push('labels');
    labelled.body.elements.labels = { type: 'data-view', props: { component: 'table', data: 'orders', props: {
      columns: ['id', 'amount'], value_labels: { id: { '1': { text: '首单', tone: 'success' } } },
    } } };
    const v5 = await pub(name, { body: labelled });
    const a5 = await cli('POST', '/api/report-dimensions/' + name + '/activate', { version: 5 });
    const b5 = await bind(boss, BINDING, 3, name);
    await rows([{ id: 1, day: '2026-11-03', amount: 1234.5 }, { id: 2, day: '2026-11-09', amount: 2 }]);
    const labelReport = await gen(boss, { ...request, subject: 'card:v3-labels' });
    const labelBody = labelReport.json?.report?.body;
    const labelNode = labelBody?.body?.find((n) => n.id === 'labels');
    check(v5.status === 201 && a5.status === 200 && b5.status === 200 && labelReport.status === 201 &&
      labelBody?.body?.[0]?.children?.[0]?.content === '首笔 1,234.50 / 2' && labelNode?.data?.rows?.[0]?.id === '首单' &&
      labelNode?.data?.rows?.[1]?.id === 2 && labelNode?.data?.columns?.find((c) => c.name === 'id')?.type === 'text' && labelNode?.data?.rows?.[0]?.amount === 1234.5 && labelNode?.props?.value_labels?.id?.['1']?.tone === 'success',
      'V3f #1104 真正生成冻结报告：槽标量共用格式化，标签写正文，未知值及数值原样', { published: v5.status, activate: a5.status, bind: b5.status, generate: labelReport.status, labelBody });
    labelled.body.elements.labels.props.props.value_labels.id['1'].text = '后改说法';
    const v6 = await pub(name, { body: labelled });
    const a6 = await cli('POST', '/api/report-dimensions/' + name + '/activate', { version: 6 });
    const b6 = await bind(boss, BINDING, 4, name);
    await rows([{ id: 1, day: '2026-11-03', amount: 9 }]);
    const labelRead = await bv(boss, 'GET', '/synth-orders/reports/' + labelReport.json?.report?.id);
    check(v6.status === 201 && a6.status === 200 && b6.status === 200 && labelRead.status === 200 &&
      JSON.stringify(labelRead.json?.report?.body) === JSON.stringify(labelBody) && labelRead.json?.report?.template_version === 5,
      'V3g #1104 改模板字典及源数据后，从真实存储读回冻结正文逐字不变', { published: v6.status, active: a6.status, bind: b6.status, read: labelRead.status });
    await rows([]);
    const countBeforeEmpty = (await bv(boss, 'GET', '/synth-orders/reports')).json?.reports?.length;
    const emptyFormat = await gen(boss, { ...request, subject: 'card:v3-labels-empty', claims: [{ kind: 'conclusion', text: '合成空槽' }] });
    const countAfterEmpty = (await bv(boss, 'GET', '/synth-orders/reports')).json?.reports?.length;
    check(emptyFormat.status === 400 && emptyFormat.text.includes('invalid_expression_number') && countAfterEmpty === countBeforeEmpty,
      'V3h #1104 空槽返回null沿现数值格式化拒收，真实存储不出现半份报告', { status: emptyFormat.status, before: countBeforeEmpty, after: countAfterEmpty });
  }
  console.log('L1 报告清单自动进只读系统数据集 _reports（#1118 第 2 项）');
  {
    const ro = () => new DatabaseSync(join(srv.data, 'bench-stores', 'synth-orders.sqlite'), { readOnly: true });
    // 库里直接算的对照：结论、下一步各按论断键的序号合并（先比长度再比文本，第 10 条不排到第 2 条前），和 _reports 的取法一致
    const joinedOf = (kind) => `(SELECT group_concat(x.text, '；') FROM (SELECT c.text FROM bs_report_claims c WHERE c.report_id = r.id AND c.kind = '${kind}' ORDER BY length(c.claim_key), c.claim_key) x)`;
    const dbList = () => { const d = ro(); try { return d.prepare(`SELECT r.id, r.subject, ${joinedOf('conclusion')} AS conclusion, ${joinedOf('next-step')} AS next_step FROM bs_reports r ORDER BY r.id`).all().map((x) => ({ ...x })); } finally { d.close(); } };
    const got = (await bv(boss, 'GET', '/synth-orders/view')).json;
    const doc = got?.view?.content ?? got?.content, base = got?.view?.version ?? got?.version ?? got?.active_version;
    const RLIST = { key: 'rlist', title: '报告清单', blocks: [
      { type: 'table', title: '报告', query: { dataset: '_reports', select: ['id', 'subject', 'layer', 'conclusion', 'next_step', 'superseded_by'], sort: [{ col: 'id' }], limit: 500 } },
      { type: 'stat', title: '链头份数', query: { dataset: '_reports', filter: [{ col: 'superseded_by', op: 'is_null' }], measures: [{ as: 'n', fn: 'count' }] }, value: 'n' },
      { type: 'table', title: '订单', query: { dataset: 'orders', sort: [{ col: 'id' }] } },
    ] };
    const put = await bv(boss, 'PUT', '/synth-orders/view', { doc: { ...doc, views: [...doc.views, RLIST] }, base, note: '合成：报告清单页签' });
    const render = async (who) => (await bv(who, 'GET', '/synth-orders/render?view=rlist')).json;
    const r1 = await render(boss), want1 = dbList();
    const rows1 = r1?.blocks?.[0]?.data?.rows ?? [];
    const sameAsDb = rows1.length === want1.length && rows1.every((x, i) => x.id === want1[i].id && x.subject === want1[i].subject && x.conclusion === want1[i].conclusion && x.next_step === want1[i].next_step && x.layer === x.subject.split(':')[0]);
    check(put.status === 200 && want1.length > 3 && sameAsDb && rows1.some((x) => x.conclusion === '本月合成结论' && x.layer === 'card') && rows1.some((x) => x.superseded_by !== null) && typeof r1?.blocks?.[1]?.data?.rows?.[0]?.n === 'number'
        && rows1.some((x) => x.subject === 'card:synth-orders@order' && x.conclusion === Array.from({ length: 12 }, (_, k) => `结论${k + 1}`).join('；') && x.next_step === '先甲；再乙'),
      'L1 不用手填：本台每份正式报告就是 _reports 的一行，编号、事物、结论、下一步与库里按序号合并的一致（含 G7z 那份 12 条结论、2 条下一步），层取事物前缀；被更正的标着被谁更正；统计卡能按它汇总', { put: put.status, n: rows1.length, db: want1.length, sample: rows1[0] });
    const cursorOf = async () => (await bv(boss, 'GET', '/synth-orders/changes')).json?.cursor;
    const cur0 = await cursorOf(), ctx0 = r1?.blocks?.[0]?.table_context?.revision;
    const extra = await gen(boss, G({ subject: 'item:synth-l1', claims: [{ kind: 'conclusion', text: '合成：清单自动多一行' }] }));
    const cur1 = await cursorOf();
    const r2 = await render(boss), rows2 = r2?.blocks?.[0]?.data?.rows ?? [];
    check(typeof cur0 === 'string' && typeof cur1 === 'string' && cur0 !== cur1 && typeof ctx0 === 'string' && r2?.blocks?.[0]?.table_context?.revision !== ctx0,
      'L1 出一份报告：变更游标变了（打开着的页面会自动重新取数），报告清单表格的取数标识也变了（#1197 评审 R2）', { cur0, cur1, ctx0, ctx1: r2?.blocks?.[0]?.table_context?.revision });
    const added = rows2.filter((x) => !rows1.some((y) => y.id === x.id));
    check(extra.status === 201 && added.length === 1 && added[0].id === extra.json?.report?.id && added[0].layer === 'item' && added[0].conclusion === '合成：清单自动多一行' && added[0].next_step === null,
      'L1 出一份报告：清单恰好多一行，层是 item、结论是这份的结论；这份没写下一步，下一步为空（别的报告的下一步按库里逐份核，见上）', { extra: extra.status, added });
    // 统筹 2026-12-01 定：下一步读 next-step 类论断，取法同结论（多条按论断键顺序用「；」连）。另建一个声明了这一类的维度
    const ns = 'nsdim';
    const nsc = await cli('POST', '/api/report-dimensions', { id: ns, title: '合成·带下一步' });
    const nsTpl = tpl({ claims: [{ kind: 'conclusion', label: '结论', min: 1, max: 2 }, { kind: 'next-step', label: '下一步', min: 0, max: 30 }] });
    const nsp = await pub(ns, { body: nsTpl });
    const nsr = await srv.call('POST', `/api/report-dimensions/${ns}/templates/1/review`, { ...sys, body: {} });
    const nsa = await cli('POST', `/api/report-dimensions/${ns}/activate`, { version: 1 });
    const nsb = await bind(boss, BINDING, 0, ns);
    const nsg = await gen(boss, G({ dimension: ns, subject: 'entry:synth-ns', claims: [{ kind: 'conclusion', text: '合成：做' }, { kind: 'next-step', text: '合成：先打样' }, { kind: 'next-step', text: '合成：再询价' }] }));
    const nsg0 = await gen(boss, G({ dimension: ns, subject: 'entry:synth-ns0', claims: [{ kind: 'conclusion', text: '合成：不做' }] }));
    // #1197 复评 N1：同一类 12 条，清单按提交顺序（论断键的序号）合并，不是按文本（不会出现 1,10,11,12,2…）
    const twelve = Array.from({ length: 12 }, (_, k) => ({ kind: 'next-step', text: `步${k + 1}` }));
    const ns12 = await gen(boss, G({ dimension: ns, subject: 'entry:synth-ns12', claims: [{ kind: 'conclusion', text: '合成：十二步' }, ...twelve] }));
    // #1197 复评非阻断建议：每列最多合并 REPORT_LIST_CLAIMS_MAX 条，多出来的在末尾标共几条（SQL 长度不再随最大论断数线性变长）
    const many = Array.from({ length: REPORT_LIST_CLAIMS_MAX + 5 }, (_, k) => ({ kind: 'next-step', text: `长${k + 1}` }));
    const nsBig = await gen(boss, G({ dimension: ns, subject: 'entry:synth-ns-big', claims: [{ kind: 'conclusion', text: '合成：很多步' }, ...many] }));
    const rows3 = (await render(boss))?.blocks?.[0]?.data?.rows ?? [];
    const r3 = rows3.find((x) => x.id === nsg.json?.report?.id), r30 = rows3.find((x) => x.id === nsg0.json?.report?.id), r12 = rows3.find((x) => x.id === ns12.json?.report?.id);
    const rBig = rows3.find((x) => x.id === nsBig.json?.report?.id);
    check(nsBig.status === 201 && rBig?.next_step === many.slice(0, REPORT_LIST_CLAIMS_MAX).map((x) => x.text).join('；') + `；……（共 ${many.length} 条）` && rBig?.conclusion === '合成：很多步',
      `L1 同一类超过 ${REPORT_LIST_CLAIMS_MAX} 条：清单只合并前 ${REPORT_LIST_CLAIMS_MAX} 条，末尾标「……（共 ${many.length} 条）」；结论照常`, { nsBig: nsBig.status, got: rBig?.next_step?.slice(-60) });
    check(r12?.next_step === twelve.map((x) => x.text).join('；'), `L1 有一份超过上限时，别的报告（12 条）照样全合并、不带截断标记`, { got: r12?.next_step });
    const len = (n) => reportListSource(n).length;
    check(len(REPORT_LIST_CLAIMS_MAX + 1) === len(200) && len(200) === len(1000) && len(REPORT_LIST_CLAIMS_MAX) < len(REPORT_LIST_CLAIMS_MAX + 1) && len(3) < len(REPORT_LIST_CLAIMS_MAX),
      `L1 规模：清单取数 SQL 的长度到上限（${REPORT_LIST_CLAIMS_MAX} 条）为止，台里最大论断数 21、200、1000 条时一样长`, { l3: len(3), l20: len(REPORT_LIST_CLAIMS_MAX), l21: len(REPORT_LIST_CLAIMS_MAX + 1), l200: len(200), l1000: len(1000) });
    check(ns12.status === 201 && r12?.next_step === twelve.map((x) => x.text).join('；'),
      'L1 同一类 12 条下一步：按提交顺序合并（步1；步2；…；步12），第 10 条不排到第 2 条前（#1197 复评 N1）', { ns12: ns12.status, got: r12?.next_step });
    check(nsc.status === 201 && nsp.status === 201 && nsr.status === 200 && nsa.status === 200 && nsb.status === 200 && nsg.status === 201 && nsg0.status === 201
        && r3?.next_step === '合成：先打样；合成：再询价' && r3?.conclusion === '合成：做' && r3?.layer === 'entry' && r30?.next_step === null,
      'L1 声明了 next-step 类论断的维度：清单的下一步按论断键顺序合并两条；这份没写下一步的为空', { nsc: nsc.status, nsp: nsp.status, nsr: nsr.status, nsa: nsa.status, nsb: nsb.status, nsg: nsg.text?.slice(0, 160), r3, r30 });
    // 只能看台、不能读报告的人：报告清单这两个组件各带 403 一类的错、不给行和条数；同页的订单表照常
    // 用一个干净的合成人（user:no-flag，前面各节都没给过授予），只给「取数、读视图」；先证明他确实读不了报告清单
    const viewOnly = who(SESSIONS.noAdminFlag);
    await srv.call('GET', '/api/auth/viewer', { session: SESSIONS.noAdminFlag });
    const gv = await activate({ principal: 'user:no-flag', role: 'g-viewer', scope: '*' });
    const listDenied = (await bv(viewOnly, 'GET', '/synth-orders/reports')).status;
    const rm = await render(viewOnly);
    // 报告清单表格的导出、行详情（#1197 评审 R1）：有报告读权限的人成功；只看台的人拿读者的表格上下文也一律 403，不给任何内容
    const rb = await render(boss), tctx = rb?.blocks?.[0]?.table_context, trows = rb?.blocks?.[0]?.data?.rows ?? [];
    const exBoss = await bv(boss, 'POST', '/synth-orders/table/export', tctx);
    const rowBoss = await bv(boss, 'POST', '/synth-orders/table/row', { target: tctx, index: 0, row: trows[0] });
    const exView = await bv(viewOnly, 'POST', '/synth-orders/table/export', tctx);
    const rowView = await bv(viewOnly, 'POST', '/synth-orders/table/row', { target: tctx, index: 0, row: trows[0] });
    check(!!tctx && trows.length > 0 && exBoss.status === 200 && exBoss.text.includes('合成：清单自动多一行') && rowBoss.status === 200 && rowBoss.json?.row?.id === trows[0].id && rowBoss.json?.dataset === '_reports'
        && exView.status === 403 && rowView.status === 403 && !exView.text.includes('合成') && !rowView.text.includes('合成'),
      'L1 报告清单表格：有报告读权限的人导出、行详情都成功；只看台的人两条都 403、不给任何内容', { exBoss: exBoss.status, rowBoss: `${rowBoss.status} ${rowBoss.text?.slice(0, 120)}`, exView: exView.status, rowView: rowView.status });
    const gid = db.prepare("SELECT id FROM grants WHERE principal_id = 'user:no-flag' AND role = 'g-viewer' AND status = 'active'").get()?.id;
    const rvk = await cli('POST', `/api/grants/${gid}/revoke`, { reason: '合成：L1 用完收回' });
    check(gv && listDenied === 403 && rm?.blocks?.[0]?.error?.code === 'forbidden' && rm?.blocks?.[0]?.data === undefined && rm?.blocks?.[1]?.error?.code === 'forbidden' && rm?.blocks?.[1]?.data === undefined
        && Array.isArray(rm?.blocks?.[2]?.data?.rows) && !JSON.stringify(rm).includes('本月合成结论') && rvk.status === 200,
      'L1 只能看台、不能读报告的人：报告清单的组件不给行也不给条数（forbidden），同一页的别的组件照常；应答里不出现任何结论', { gv, listDenied, blocks: rm?.blocks?.map((b) => [b.type, b.error?.code ?? 'ok']) });
    // #1287：行详情带上数据集说明（只读，同一份定义里的字段）；没写说明给空串，写了原样给
    {
      const dsList = (await bv(boss, 'GET', '/synth-orders/datasets')).json?.datasets ?? [];
      const before0Cols = dsList.find((d) => d.name === 'orders')?.columns;
      const ordersVer = dsList.find((d) => d.name === 'orders')?.version;
      // 订单表此时为空：临时追加一行合成数据，测完按主键删掉，后面各节看到的数据不变
      const probeRow = Object.fromEntries((before0Cols ?? []).map((c) => [c.name, c.type === 'integer' ? 990001 : c.type === 'date' ? '2026-01-01' : c.type === 'decimal' ? 1 : '合成']));
      const added = await rows([probeRow], 'append');
      const before = await render(boss), octx = before?.blocks?.[2]?.table_context, orows = before?.blocks?.[2]?.data?.rows ?? [];
      const rowNoDesc = octx && orows.length ? await bv(boss, 'POST', '/synth-orders/table/row', { target: octx, index: 0, row: orows[0] }) : null;
      const setDesc = await bv(boss, 'PUT', '/synth-orders/datasets/orders/description', { description: '用途：合成订单\n维护方：合成组', base: ordersVer });
      const after = await render(boss), actx = after?.blocks?.[2]?.table_context, arows = after?.blocks?.[2]?.data?.rows ?? [];
      const rowDesc = actx && arows.length ? await bv(boss, 'POST', '/synth-orders/table/row', { target: actx, index: 0, row: arows[0] }) : null;
      const removed = await rows([{ id: 990001 }], 'delete');
      const left = (await render(boss))?.blocks?.[2]?.data?.rows ?? [];
      check(added.status === 200 && removed.status === 200 && left.length === 0 && rowBoss.json?.dataset_description === '' && rowNoDesc?.status === 200 && rowNoDesc.json?.dataset === 'orders' && rowNoDesc.json?.dataset_description === ''
          && setDesc.status === 200 && rowDesc?.status === 200 && rowDesc.json?.dataset_description === '用途：合成订单\n维护方：合成组',
        '#1287 行详情带数据集说明：系统清单与没写说明的给空串，写了说明原样给（只读字段，不改判权）',
        { ordersVer, added: added.status, removed: removed.status, left: left.length, rowNoDesc: rowNoDesc && `${rowNoDesc.status} ${rowNoDesc.json?.dataset_description}`, setDesc: `${setDesc.status} ${setDesc.text?.slice(0, 120)}`, rowDesc: rowDesc && `${rowDesc.status} ${rowDesc.text?.slice(0, 160)}` });
    }
    // 只读：表单不能指向它；报告绑定也不能取它的块
    const cur = (await bv(boss, 'GET', '/synth-orders/view')).json, curDoc = cur?.view?.content ?? cur?.content, curBase = cur?.view?.version ?? cur?.version ?? cur?.active_version;
    const formPut = await bv(boss, 'PUT', '/synth-orders/view', { doc: { ...curDoc, views: [...curDoc.views.filter((v) => v.key !== 'rform'), { key: 'rform', title: '表单', blocks: [{ type: 'form', dataset: '_reports', fields: ['subject'] }] }] }, base: curBase, note: '合成：表单写系统数据集' });
    const binding = (await bv(boss, 'GET', '/synth-orders/reports/monthly/binding')).json?.binding;
    const badBind = await bind(boss, { orders: { view: 'rlist', block: 0, params: {}, columns: { id: 'id', amount: 'id' } } }, binding?.version ?? 0);
    const after = dbList().length;
    check(formPut.status === 400 && /系统数据集/.test(formPut.text) && badBind.status >= 400 && badBind.status < 500 && after === want1.length + 5,
      'L1 系统数据集只读：视图里拿它做表单保存时拒（400）；报告绑定不能取它的块（不让报告读报告清单）；报告表没有因此多写', { formPut: `${formPut.status} ${formPut.text?.slice(0, 120)}`, badBind: `${badBind.status} ${badBind.text?.slice(0, 120)}`, after });
  }

  // guard-kit 的 db.ts 已在上面的 P1 合同核对中隔离加载；复用同一 kit 与该合成主库。
  // 公共 HTTP 不能确定地停在提交过期点，这里直接核真实核心事务，读 SQLite schema 不碰缓存私有字段。
  {
    const { db: authority, benchSqlKit } = await import(pathToFileURL(join(ROOT, 'server/src/db.ts')).href);
    const { BenchHost } = await import(pathToFileURL(join(ROOT, 'server/src/services/bench-store-core.ts')).href);
    const { captureBenchStorageFence } = await import(pathToFileURL(join(ROOT, 'server/src/services/bench-registry.ts')).href);
    const base = join(OUT, 'review-first-read'), slug = 'synthetic-review-rollback';
    mkdirSync(base, { recursive: true });
    authority.prepare('INSERT INTO bench_views(slug, title, created_by, created_at) VALUES (?, ?, ?, ?)').run(slug, '合成首读恢复', 'fixture', Date.now());
    const host = new BenchHost(base, benchSqlKit('sqlite'), {}, join(OUT, 'guard-kit', 'workbench-market.db'));
    const tables = ['report_review_columns', 'report_review_events', 'report_review_states'];
    const schema = () => {
      const ro = new DatabaseSync(join(base, slug + '.sqlite'), { readOnly: true });
      try { return ro.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (?, ?, ?) ORDER BY name").all(...tables).map(r => r.name); }
      finally { ro.close(); }
    };
    let failure;
    try {
      const handle = await host.store(slug); // 两次读取一直持有它，不关闭/重开来掩盖 readiness 缓存。
      assert.deepEqual(schema(), [], '首次读取前不存在审阅表');
      await assert.rejects(handle.reportReviewGet(Date.now(), { ...captureBenchStorageFence(), expiresAt: 0 }),
        e => e.code === 'conflict' && /授予已到期/.test(e.message), '必须在事务提交前的过期检查拒绝，而非提前判权失败');
      assert.deepEqual(schema(), [], '首读延迟 DDL 随过期事务全部回滚');
      const board = await handle.reportReviewGet(Date.now(), { ...captureBenchStorageFence(), expiresAt: Date.now() + 60000 });
      assert.deepEqual(schema(), tables, '同句柄恢复后重建三张审阅表');
      assert.deepEqual(board.columns.map(c => c.name), ['待看', '审阅中', '有异议', '已认可']);
      assert.deepEqual(board.cards, []);
      const again = await handle.reportReviewGet(Date.now(), captureBenchStorageFence());
      assert.deepEqual(again.columns, board.columns, '成功后再读不重复建默认列');
      assert.equal(again.updated_at, board.updated_at);
    } catch (e) { failure = e; }
    finally { await host.closeAll(); }
    check(!failure, 'B0 首读DDL因提交围栏过期回滚后，同句柄用有效围栏恢复schema与四默认列', failure?.stack ?? '');
  }

  console.log('B1 报告审阅看板（独立流程，不改报告/论断/回应）');
  {
    const root = '/synth-orders/report-review';
    const board = (as = boss) => bv(as, 'GET', root);
    const moving = (body, as = boss) => bv(as, 'POST', root + '/moves', body);
    const columns = (body, as = boss) => bv(as, 'PUT', root + '/columns', body);
    const events = () => bv(boss, 'GET', root + '/events');
    const observe = () => { const d = new DatabaseSync(join(srv.data, 'bench-stores', 'synth-orders.sqlite'), { readOnly: true }); try {
      return { reports: d.prepare('SELECT COUNT(*) AS n FROM bs_reports').get().n, claims: d.prepare('SELECT COUNT(*) AS n FROM bs_report_claims').get().n, responses: d.prepare('SELECT COUNT(*) AS n FROM bs_report_responses').get().n };
    } finally { d.close(); } };
    const [b0, b0b] = await Promise.all([board(), board()]);
    const C = b0.json?.columns ?? [];
    const target = b0.json?.cards?.[0];
    if (!target || C.length !== 4) throw Error('审阅看板准备失败：' + b0.text.slice(0, 250));
    const mv = (extra = {}) => ({ dimension: target.dimension_id, subject: target.subject, report_id: target.report_id, from_column: C[0].id, to_column: C[1].id, ...extra });
    check(b0.status === 200 && b0b.status === 200 && C.map(c => c.name).join() === '待看,审阅中,有异议,已认可'
        && b0.json.updated_at === b0b.json.updated_at && b0.json.cards.every(c => c.column_id === C[0].id && !c.corrected)
        && new Set(b0.json.cards.map(c => c.dimension_id + ':' + c.subject)).size === b0.json.cards.length
        && b0.json.can.move && b0.json.can.edit_columns && Object.hasOwn(b0.json.names.dimensions, target.dimension_id),
      'B1 首读并发只建四默认列、每个维度×事物一张当前版卡；同报告读权且给名称、can', b0.json);
    const noRights = who(SESSIONS.noAdminFlag);
    const anonymous = await bv({ headers: REMOTE }, 'GET', root);
    const denied = await Promise.all([bv(noRights, 'GET', root), bv(noRights, 'GET', root + '/events'), moving(mv(), noRights), columns({ columns: [{ name: '待看' }], expected_updated_at: b0.json.updated_at }, noRights)]);
    check(anonymous.status === 401 && denied.every(r => r.status === 403 && !r.text.includes(target.subject)), 'B2 未登录401；无报告读/回应/管理权四入口403且不泄漏卡片', denied.map(r => r.status));
    // 同一个人只给不同的精确动作：读、回应、管理的能力和入口一致；不靠前端 can 放行。
    const role = async (id, actions) => {
      await cli('POST', '/api/roles/guest/copy', { id, name: '合成·' + id });
      await cli('PUT', '/api/roles/' + id, { permissions: [{ actions }] });
      await cli('POST', '/api/roles/' + id + '/approve');
      return activate({ principal: 'user:no-flag', role: id, scope: '*' });
    };
    await role('board-reader', ['bench-store.report-read']);
    const reader = await board(noRights), deniedMove = await moving(mv(), noRights);
    check(reader.status === 200 && reader.json.can.move === false && reader.json.can.edit_columns === false && deniedMove.status === 403, 'B3 只读报告：看得到卡，move/edit_columns均false且移动403');
    await role('board-responder', ['bench-store.report-respond']);
    const responder = await board(noRights), editDenied = await columns({ columns: [{ name: '待看' }], expected_updated_at: b0.json.updated_at }, noRights);
    check(responder.json?.can.move === true && responder.json?.can.edit_columns === false && editDenied.status === 403, 'B4 能回应就能移，改列仍须台管理权');
    const before = observe();
    const cursor0 = (await bv(boss, 'GET', '/synth-orders/changes')).json?.cursor;
    const competing = await Promise.all([moving(mv(), noRights), moving(mv({ to_column: C[2].id }))]);
    const winner = competing.find(r => r.status === 200), loser = competing.find(r => r.status === 409);
    const card = winner?.json?.card;
    if (!card) throw Error('移动未成功：' + JSON.stringify(competing));
    check(winner && loser?.json?.error === 'moved_by_other' && loser.json.current.column_id === card.column_id
        && (await events()).json?.events.length === 1,
      'B5 两人从同列并发移动：只提交一次，另一个409 moved_by_other带当前状态；事件只一条', competing.map(r => [r.status, r.json]));
    const ev1 = (await events()).json?.events?.[0];
    const noOp = await moving(mv({ from_column: card.column_id, to_column: card.column_id }));
    const invalidMove = await moving(mv({ report_id: '1' }));
    const missing = await moving(mv({ from_column: card.column_id, to_column: 'ghost' }));
    check(noOp.status === 200 && invalidMove.status === 400 && missing.status === 404 && (await events()).json.events.length === 1
        && ev1.cause === 'move' && ev1.report_id === target.report_id && ev1.from_column === C[0].id && ev1.to_column === card.column_id
        && JSON.stringify(observe()) === JSON.stringify(before)
        && (await bv(boss, 'GET', '/synth-orders/changes')).json?.cursor !== cursor0,
      'B6 事件记报告/操作者/前后列；同列不重复留痕、坏输入400、缺列404；报告论断回应不变、游标推进');
    // 后半写入失败：状态和事件必须一起回滚。
    const raw = new DatabaseSync(join(srv.data, 'bench-stores', 'synth-orders.sqlite'));
    try {
      raw.exec("CREATE TRIGGER synth_reject_review_event BEFORE INSERT ON report_review_events BEGIN SELECT RAISE(ABORT, 'synthetic event failure'); END");
      const bad = await moving(mv({ from_column: card.column_id, to_column: C[3].id }));
      const still = (await board()).json.cards.find(c => c.report_id === target.report_id);
      check(bad.status === 500 && still.column_id === card.column_id && (await events()).json.events.length === 1,
        'B7 事件插入失败，先写的状态回滚，卡片与事件均不变', { status: bad.status, still });
    } finally { raw.exec('DROP TRIGGER synth_reject_review_event'); raw.close(); }
    // 更正只读时判定；不挂生成钩子，不改报告。
    const chain = await gen(boss, G({ subject: 'item:board-chain', claims: [{ kind: 'conclusion', text: '合成审阅链' }] }));
    const chainMv = extra => ({ dimension: 'monthly', subject: 'item:board-chain', report_id: chain.json?.report?.id, from_column: C[0].id, to_column: C[3].id, ...extra });
    await moving(chainMv({}));
    const fixed = await gen(boss, G({ subject: 'item:board-chain', supersedes: chain.json?.report?.id, claims: [{ kind: 'conclusion', text: '合成审阅链更正' }] }));
    const corrected = (await board()).json.cards.find(c => c.subject === 'item:board-chain');
    const countAtCorrection = (await events()).json.events.length;
    const stale = await moving(chainMv({ from_column: C[3].id }));
    const confirm = await moving(chainMv({ report_id: fixed.json?.report?.id, to_column: C[0].id }));
    check(chain.status === 201 && fixed.status === 201 && corrected?.report_id === fixed.json.report.id && corrected.corrected && corrected.column_id === C[0].id
        && stale.status === 409 && stale.json?.error === 'stale_report' && stale.json.current.corrected
        && confirm.status === 200 && !confirm.json.card.corrected && confirm.json.card.column_id === C[0].id
        && (await events()).json.events.length === countAtCorrection + 1,
      'B8 更正版读时回第一列并corrected；旧报告移动409 stale_report无事件；在第一列确认新版也清corrected', { chain: chain.text, fixed: fixed.text, corrected, stale: stale.status, confirm: confirm.json });
    const short = (await board()).json;
    const badColumns = await Promise.all([
      columns({ columns: [], expected_updated_at: short.updated_at }),
      columns({ columns: Array.from({ length: 13 }, (_, i) => ({ name: '列' + i })), expected_updated_at: short.updated_at }),
      columns({ columns: [{ name: '重复' }, { name: ' 重复 ' }], expected_updated_at: short.updated_at }),
      columns({ columns: [{ name: '😀'.repeat(13) }], expected_updated_at: short.updated_at }),
      columns({ columns: [{ name: '唯一' }] }),
      columns({ columns: [{ id: C[0].id, name: '甲' }, { id: C[0].id, name: '乙' }], expected_updated_at: short.updated_at }),
    ]);
    check(badColumns.every(r => r.status === 400), 'B9 整组列设置：拒0/13列、重名、超12码点、缺版本、重复id', badColumns.map(r => r.status));
    const change = { columns: [{ id: C[0].id, name: '待看新' }, { name: '😀'.repeat(12) }], expected_updated_at: short.updated_at };
    const edited = await columns(change);
    const outdated = await columns(change);
    const remaining = (await board()).json;
    const movedBack = remaining.cards.find(c => c.report_id === target.report_id);
    const audit = (await events()).json.events;
    check(edited.status === 200 && edited.json.updated_at > short.updated_at && edited.json.columns.length === 2 && edited.json.columns[1].id.startsWith('col-')
        && outdated.status === 409 && outdated.json.expected_updated_at === edited.json.updated_at
        && movedBack.column_id === C[0].id && audit.some(e => e.cause === 'column-deleted' && e.report_id === target.report_id && e.from_column === card.column_id && e.to_column === C[0].id),
      'B10 删列卡退新第一列并逐卡记column-deleted；新列分配id；旧版本409带当前expected_updated_at', { edit: edited.status, outdated: outdated.json, movedBack });
    const badEvents = await bv(boss, 'GET', root + '/events?limit=0');
    const filtered = await bv(boss, 'GET', root + '/events?dimension=monthly&subject=item%3Aboard-chain&limit=1');
    check(badEvents.status === 400 && filtered.status === 200 && filtered.json.events.length === 1 && filtered.json.events[0].subject === 'item:board-chain'
        && filtered.json.events[0].id === Math.max(...audit.filter(e => e.subject === 'item:board-chain').map(e => e.id)), 'B11 记录按卡片筛选、限数、最新优先；非法限数400');
    const guard = new DatabaseSync(join(srv.data, 'bench-stores', 'synth-orders.sqlite'));
    try {
      let rejected = 0;
      for (const sql of ['UPDATE report_review_events SET actor = actor', 'DELETE FROM report_review_events', 'INSERT OR REPLACE INTO report_review_events SELECT * FROM report_review_events']) {
        try { guard.exec(sql); } catch { rejected++; }
      }
      check(rejected === 3, 'B12 审阅事件在库层不能改/删/同键覆盖');
    } finally { guard.close(); }
    await bv(boss, 'POST', '', { slug: 'board-empty', title: '合成空板' });
    const empty = await bv(boss, 'GET', '/board-empty/report-review');
    check(empty.status === 200 && empty.json.cards.length === 0 && empty.json.columns.length === 4 && empty.json.columns[0].name === '待看', 'B13 空台也有独立默认列、不借用别台状态');
    // 同列设置快照竞争仅一笔提交；列级CAS不借毫秒碰巧不同作保证。
    const fresh = (await board()).json;
    const racers = await Promise.all(['先改', '后改'].map(name => columns({ columns: [{ id: C[0].id, name }], expected_updated_at: fresh.updated_at })));
    check(racers.filter(r => r.status === 200).length === 1 && racers.filter(r => r.status === 409).length === 1, 'B14 两人用同一列版本编辑，仅一笔提交', racers.map(r => r.status));
    const fixedAgain = await gen(boss, G({ subject: 'item:board-chain', supersedes: fixed.json?.report?.id, claims: [{ kind: 'conclusion', text: '合成审阅链再次更正' }] }));
    const beforeFirstDelete = (await board()).json, eBeforeFirstDelete = (await events()).json.events.length;
    const newFirst = await columns({ columns: [{ name: '新首列' }], expected_updated_at: beforeFirstDelete.updated_at });
    const afterFirstDelete = (await board()).json;
    check(fixedAgain.status === 201 && newFirst.status === 200 && afterFirstDelete.cards.every(c => c.column_id === newFirst.json.columns[0].id)
        && (await events()).json.events.length === eBeforeFirstDelete + beforeFirstDelete.cards.length
        && afterFirstDelete.cards.find(c => c.subject === 'item:board-chain').corrected,
      'B14b 删首列：从未移动的隐式卡片也逐张留删除事件；删列不等于看过更正版，corrected不被清掉');
    const readerGrant = db.prepare("SELECT id FROM grants WHERE principal_id = ? AND role = ? AND status = 'active'").get('user:no-flag', 'board-reader');
    const revokedReader = await cli('POST', '/api/grants/' + readerGrant.id + '/revoke', { reason: '合成：验证仅回应不可越过报告读权' });
    const blind = await moving({ ...mv(), from_column: newFirst.json.columns[0].id, to_column: newFirst.json.columns[0].id }, noRights);
    check(revokedReader.status === 200 && blind.status === 403 && !(await board(noRights)).json?.cards,
      'B14c 仍能回应但读权已收回：移动和看板都403，不以can.respond绕读权限');
    // ---------- #1245 台级对象显示名映射 + 历史归档（不重生成、不改冻结报告正文） ----------
    const oldSubj = 'item:legacy-no-name';
    const ownNameSubj = 'item:has-own-name';
    const rOld = await gen(boss, G({ subject: oldSubj, claims: [{ kind: 'conclusion', text: '合成旧报告无对象名' }] }));
    const rOwn = await gen(boss, G({ subject: ownNameSubj, inputs: { ...INPUTS, fields: { ...INPUTS.fields, subject_name: '报告自有名称' } }, claims: [{ kind: 'conclusion', text: '合成新报告自有对象名' }] }));
    const oldId = rOld.json?.report?.id;
    const ownId = rOwn.json?.report?.id;
    const oldShaBefore = rOld.json?.report?.content_sha256;
    // B16：台级对象显示名映射（兜底旧报告、不覆盖自有 subject_name、不改冻结摘要）
    const badMap = await bv(boss, 'PUT', '/synth-orders/report-subject-names', { names: { bad_key: '非法键' } });
    const putMap = await bv(boss, 'PUT', '/synth-orders/report-subject-names', { names: { [oldSubj]: '合成旧报告中文名', [ownNameSubj]: '台级不应覆盖自有名' } });
    const getMap = await bv(boss, 'GET', '/synth-orders/report-subject-names');
    const listMapped = await bv(boss, 'GET', '/synth-orders/reports');
    const readOld = await bv(boss, 'GET', `/synth-orders/reports/${oldId}`);
    const readOwn = await bv(boss, 'GET', `/synth-orders/reports/${ownId}`);
    const boardMapped = await board();
    const crossMapped = await srv.call('GET', `/api/report-subjects/${encodeURIComponent(oldSubj)}`, boss);
    check(rOld.status === 201 && rOwn.status === 201 && badMap.status === 400 && putMap.status === 200 && putMap.json?.updated === 2
        && getMap.status === 200 && getMap.json?.names?.length === 2
        && listMapped.json?.reports?.find(x => x.id === oldId)?.subject_name === '合成旧报告中文名'
        && listMapped.json?.reports?.find(x => x.id === ownId)?.subject_name === '报告自有名称'
        && readOld.json?.report?.subject_name === '合成旧报告中文名'
        && readOld.json?.report?.content_sha256 === oldShaBefore
        && readOwn.json?.report?.subject_name === '报告自有名称'
        && boardMapped.json?.cards?.find(c => c.report_id === oldId)?.subject_name === '合成旧报告中文名'
        && crossMapped.json?.benches?.[0]?.reports?.find(x => x.id === oldId)?.subject_name === '合成旧报告中文名',
      'B16（#1245）台级对象显示名映射：旧报告在清单/详情/审阅看板/跨台视图均显示中文名，不改冻结哈希，也不覆盖报告自有 subject_name',
      { badMap: badMap.status, putMap: putMap.json, oldRead: readOld.json?.report?.subject_name, ownRead: readOwn.json?.report?.subject_name });
    // B17：历史归档——默认清单与审阅看板只列现行，archived=archived 只列归档（含中文名），详情直达照旧可读，不改冻结报告
    const archBad = await bv(boss, 'POST', `/synth-orders/reports/${oldId}/archive`, {});
    const archMissing = await bv(boss, 'POST', '/synth-orders/reports/999999/archive', { archived: true });
    const archOk = await bv(boss, 'POST', `/synth-orders/reports/${oldId}/archive`, { archived: true, reason: '合成历史批次' });
    const archIdem = await bv(boss, 'POST', `/synth-orders/reports/${oldId}/archive`, { archived: true });
    const listDefault = await bv(boss, 'GET', '/synth-orders/reports');
    const listArch = await bv(boss, 'GET', '/synth-orders/reports?archived=archived');
    const listAll = await bv(boss, 'GET', '/synth-orders/reports?archived=all');
    const listBadArch = await bv(boss, 'GET', '/synth-orders/reports?archived=bogus');
    const boardDefault = await board();
    const boardArch = await bv(boss, 'GET', root + '?archived=archived');
    const readArchived = await bv(boss, 'GET', `/synth-orders/reports/${oldId}`);
    check(archBad.status === 400 && archMissing.status === 404 && archOk.status === 200 && archOk.json?.changed === true
        && archIdem.status === 200 && archIdem.json?.changed === false && listBadArch.status === 400
        && !listDefault.json?.reports?.some(x => x.id === oldId) && listDefault.json?.reports?.some(x => x.id === ownId)
        && listArch.json?.reports?.length === 1 && listArch.json.reports[0].id === oldId && listArch.json.reports[0].archived === true && listArch.json.reports[0].subject_name === '合成旧报告中文名'
        && listAll.json?.reports?.some(x => x.id === oldId) && listAll.json?.reports?.some(x => x.id === ownId)
        && !boardDefault.json?.cards?.some(c => c.report_id === oldId) && boardDefault.json?.archived_count === 1
        && boardArch.json?.cards?.length === 1 && boardArch.json.cards[0].report_id === oldId && boardArch.json.cards[0].archived === true && boardArch.json.cards[0].subject_name === '合成旧报告中文名'
        && readArchived.status === 200 && readArchived.json?.report?.archived === true && readArchived.json?.report?.content_sha256 === oldShaBefore,
      'B17（#1245）历史归档：默认清单和审阅看板隐藏归档报告并给出 archived_count，archived=archived 展示归档与中文名，直达详情可读且冻结哈希不变',
      { archOk: archOk.json, archCount: boardDefault.json?.archived_count, boardArch: boardArch.json?.cards?.length });
    // B18：恢复现行与清除显示名映射
    const unarch = await bv(boss, 'POST', `/synth-orders/reports/${oldId}/archive`, { archived: false });
    const reArch = await bv(boss, 'POST', `/synth-orders/reports/${oldId}/archive`, { archived: true, reason: '合成保留验证重启持久' });
    const listAfterUnarch = await bv(boss, 'GET', '/synth-orders/reports?archived=archived');
    const clearOne = await bv(boss, 'PUT', '/synth-orders/report-subject-names', { names: { [ownNameSubj]: null } });
    check(unarch.status === 200 && unarch.json?.changed === true && reArch.status === 200 && listAfterUnarch.json?.reports?.length === 1
        && clearOne.status === 200 && clearOne.json?.deleted === 1,
      'B18（#1245）支持恢复现行、再次归档与清除单条显示名映射', { unarch: unarch.json, clearOne: clearOne.json });
    // B19：删台时清掉归档标记与台级对象显示名，同名重建后第 1 号报告不被隐藏也不继承旧名（#1250 评审必改 1）
    {
      const mkCard = await srv.call('POST', '/api/workbenches', { headers: { ...REMOTE, 'x-admin-token': ADMIN_TOKEN }, body: { name: '合成可删台卡片', url: 'http://127.0.0.1:9/recreate', type: 'web', description: '用途·可删台卡片' } });
      const cid = mkCard.json?.id;
      const mkB = await bv(boss, 'POST', '', { slug: 'synth-recreate', title: '合成可删台' });
      const linkB = await bv(boss, 'PUT', '/synth-recreate/workbench', { workbench_id: cid });
      await bv(boss, 'PUT', '/synth-recreate/datasets/orders', { key: ['id'], columns: [{ name: 'id', type: 'integer', label: '单号' }, { name: 'day', type: 'date', label: '日期' }, { name: 'amount', type: 'decimal', label: '金额' }] });
      await srv.call('POST', '/api/bench-views/synth-recreate/datasets/orders/rows?op=replace', { ...boss, raw: JSON.stringify([{ id: 1, day: '2026-11-01', amount: 100 }]) });
      await bv(boss, 'PUT', '/synth-recreate/view', { doc: VIEW, base: 0, note: '合成' });
      await bv(boss, 'PUT', '/synth-recreate/reports/monthly/binding', { base: 0, slots: BINDING });
      const r1 = await bv(boss, 'POST', '/synth-recreate/reports', G({ subject: 'item:reuse-1', claims: [{ kind: 'conclusion', text: '旧台第一号' }] }));
      const setOldName = await bv(boss, 'PUT', '/synth-recreate/report-subject-names', { names: { 'item:reuse-1': '旧台残留名字' } });
      const setOldArch = await bv(boss, 'POST', `/synth-recreate/reports/${r1.json?.report?.id}/archive`, { archived: true, reason: '旧台归档' });
      const beforeDelArch = db.prepare("SELECT COUNT(*) AS n FROM bench_report_archives WHERE bench = 'synth-recreate'").get().n;
      const beforeDelName = db.prepare("SELECT COUNT(*) AS n FROM bench_report_subject_names WHERE bench = 'synth-recreate'").get().n;
      const delCard = await srv.call('DELETE', `/api/workbenches/${cid}?confirm_bench_data=true`, boss);
      const afterDelArch = db.prepare("SELECT COUNT(*) AS n FROM bench_report_archives WHERE bench = 'synth-recreate'").get().n;
      const afterDelName = db.prepare("SELECT COUNT(*) AS n FROM bench_report_subject_names WHERE bench = 'synth-recreate'").get().n;
      const mkB2 = await bv(boss, 'POST', '', { slug: 'synth-recreate', title: '合成同名重建台' });
      await bv(boss, 'PUT', '/synth-recreate/datasets/orders', { key: ['id'], columns: [{ name: 'id', type: 'integer', label: '单号' }, { name: 'day', type: 'date', label: '日期' }, { name: 'amount', type: 'decimal', label: '金额' }] });
      await srv.call('POST', '/api/bench-views/synth-recreate/datasets/orders/rows?op=replace', { ...boss, raw: JSON.stringify([{ id: 1, day: '2026-11-02', amount: 200 }]) });
      await bv(boss, 'PUT', '/synth-recreate/view', { doc: VIEW, base: 0, note: '合成重建' });
      await bv(boss, 'PUT', '/synth-recreate/reports/monthly/binding', { base: 0, slots: BINDING });
      const r2 = await bv(boss, 'POST', '/synth-recreate/reports', G({ subject: 'item:reuse-1', claims: [{ kind: 'conclusion', text: '新台第一号' }] }));
      const list2 = await bv(boss, 'GET', '/synth-recreate/reports');
      const board2 = await bv(boss, 'GET', '/synth-recreate/report-review');
      const got2 = list2.json?.reports?.find(x => x.id === r2.json?.report?.id);
      check(mkCard.status === 201 && mkB.status === 201 && linkB.status === 200 && r1.status === 201 && setOldName.status === 200 && setOldArch.status === 200
          && beforeDelArch === 1 && beforeDelName === 1 && delCard.status === 200 && afterDelArch === 0 && afterDelName === 0
          && mkB2.status === 201 && r2.status === 201 && r2.json?.report?.id === 1
          && !!got2 && got2.archived === undefined && got2.subject_name === undefined
          && board2.json?.cards?.some(c => c.report_id === 1) && board2.json?.archived_count === undefined,
        'B19（#1250）删台同步清空两张新表；同名重建后新第 1 号报告不被旧归档隐藏，也不继承旧台对象显示名',
        { mkCard: mkCard.status, linkB: linkB.status, del: [delCard.status, delCard.text?.slice(0, 100)], counts: [beforeDelArch, beforeDelName, afterDelArch, afterDelName], mkB2: [mkB2.status, mkB2.text?.slice(0, 80)], r2Id: r2.json?.report?.id, got2, archCount: board2.json?.archived_count });
    }
    // B20：归档筛选落于分页补读之内——旧归档落在首批窗口之外（70份里旧10份归档）以及 active 模式受 200 上限挤出（最新205份全归档）均不假空（#1250 评审必改 2）
    {
      // (a) 真实 HTTP + SQLite 台库：60 份报告，旧 5 份归档、新 55 份现行；请求 archived=archived&limit=50 仍能取齐旧 5 份
      await bv(boss, 'POST', '', { slug: 'synth-arch-win', title: '合成归档分页窗口' });
      await bv(boss, 'PUT', '/synth-arch-win/datasets/orders', { key: ['id'], columns: [{ name: 'id', type: 'integer', label: '单号' }, { name: 'day', type: 'date', label: '日期' }, { name: 'amount', type: 'decimal', label: '金额' }] });
      await srv.call('POST', '/api/bench-views/synth-arch-win/datasets/orders/rows?op=replace', { ...boss, raw: JSON.stringify([{ id: 1, day: '2026-11-01', amount: 10 }]) });
      await bv(boss, 'PUT', '/synth-arch-win/view', { doc: VIEW, base: 0, note: '合成' });
      await bv(boss, 'PUT', '/synth-arch-win/reports/monthly/binding', { base: 0, slots: BINDING });
      const winIds = [];
      for (let i = 1; i <= 60; i++) {
        const rr = await bv(boss, 'POST', '/synth-arch-win/reports', G({ subject: `item:win-${i}`, claims: [{ kind: 'conclusion', text: `第${i}份` }] }));
        winIds.push(rr.json?.report?.id);
      }
      for (const id of winIds.slice(0, 5)) {
        await bv(boss, 'POST', `/synth-arch-win/reports/${id}/archive`, { archived: true, reason: '旧批次' });
      }
      const winArch = await bv(boss, 'GET', '/synth-arch-win/reports?archived=archived&limit=50');
      const winActive = await bv(boss, 'GET', '/synth-arch-win/reports?archived=active&limit=50');
      check(winIds.length === 60 && winArch.status === 200 && JSON.stringify((winArch.json?.reports ?? []).map(r => r.id)) === JSON.stringify([5, 4, 3, 2, 1])
          && winActive.status === 200 && winActive.json?.reports?.length === 50 && winActive.json.reports[0].id === 60 && winActive.json.reports[49].id === 11,
        'B20a（#1250 真实库）60 份报告中旧 5 份归档、新 55 份现行：archived=archived&limit=50 完整返回旧 5 份，不因先截断而假空',
        { winArch: (winArch.json?.reports ?? []).map(r => r.id), activeLen: winActive.json?.reports?.length });
      // (b) 200+ 上限跨页回归：真实生成到 215 份，验证 active 被前 205 份归档挤出和 archived 横跨 200 页两端
      // B20b 间歇少一份的诊断（属主裁定，调研 7484938160：srv.call 出错返回 status 0 不抛、服务端日志也不打印，候选根因是某一次 POST 静默失败）：
      // 逐份断言 2xx 且编号依次递增；不对就记下是哪一份、什么状态；失败时把服务端日志末尾一并打出，不再只看到「少一份」
      const WIN_TOTAL = 215, loopMade = [], loopBad = [];
      const logTail = () => srv.log().trim().split('\n').slice(-40).join('\n');
      for (let id = 61; id <= WIN_TOTAL; id++) {
        const rr = await bv(boss, 'POST', '/synth-arch-win/reports', G({ subject: `item:win-${id}`, claims: [{ kind: 'conclusion', text: `第${id}份` }] }));
        const gotId = rr.json?.report?.id;
        if (rr.status >= 200 && rr.status < 300 && gotId === id) loopMade.push(gotId);
        else loopBad.push({ want: id, status: rr.status, got: gotId, text: String(rr.text ?? '').slice(0, 120) });
      }
      check(loopBad.length === 0 && loopMade.length === WIN_TOTAL - 60,
        'B20b-0（#1250 真实库）61..215 共 155 份逐份生成：每次都是 2xx 且编号恰好是预期的那一号（少造或静默失败会点名是哪一份）',
        { made: loopMade.length, bad: loopBad.slice(0, 5), badCount: loopBad.length, serverLogTail: logTail() });
      // 归档最新 205 份（id 11..215），留下 id 6..10 现行（共 5 份现行落在前 200 之外），同时 id 1..5 仍是旧归档
      const insArch = db.prepare("INSERT OR REPLACE INTO bench_report_archives (bench, report_id, archived_by, archived_at, reason) VALUES ('synth-arch-win', ?, 'user:alpha', ?, '批量归档')");
      db.exec('BEGIN');
      for (let id = 11; id <= 215; id++) insArch.run(id, Date.now());
      db.exec('COMMIT');
      const deepActive = await bv(boss, 'GET', '/synth-arch-win/reports?archived=active&limit=50');
      const deepArch = await bv(boss, 'GET', '/synth-arch-win/reports?archived=archived&limit=50');
      // 清除 11..210 归档，只留旧 1..5 和新 211..215 归档（横跨 200 窗口两端）
      db.prepare("DELETE FROM bench_report_archives WHERE bench = 'synth-arch-win' AND report_id BETWEEN 11 AND 210").run();
      const splitArch = await bv(boss, 'GET', '/synth-arch-win/reports?archived=archived&limit=50');
      // B20b 拆成三条断言：哪一条红一眼看出是哪个读法错了；每条失败都带服务端日志末尾
      check(deepActive.status === 200 && JSON.stringify((deepActive.json?.reports ?? []).map(r => r.id)) === JSON.stringify([10, 9, 8, 7, 6]),
        'B20b-1（#1250 真实库跨200页）最新 205 份全归档时 active 模式跨页取回更早的 6..10',
        { status: deepActive.status, deepActive: (deepActive.json?.reports ?? []).map(r => r.id), serverLogTail: logTail() });
      check(deepArch.status === 200 && deepArch.json?.reports?.length === 50 && deepArch.json.reports[0].id === 215,
        'B20b-2（#1250 真实库跨200页）archived 模式 limit=50 取满 50 份，最新一份是 215',
        { status: deepArch.status, len: deepArch.json?.reports?.length, first: deepArch.json?.reports?.[0]?.id, serverLogTail: logTail() });
      check(splitArch.status === 200 && JSON.stringify((splitArch.json?.reports ?? []).map(r => r.id)) === JSON.stringify([215, 214, 213, 212, 211, 5, 4, 3, 2, 1]),
        'B20b-3（#1250 真实库跨200页）横跨两端的归档（211..215 + 1..5）一次取齐',
        { status: splitArch.status, splitArch: (splitArch.json?.reports ?? []).map(r => r.id), serverLogTail: logTail() });
    }
    // B21：只读权限拒归档/写显示名、跨台视图归档筛选与输入校验边界（杀变异 N6–N11）
    {
      const respGrant = db.prepare("SELECT id FROM grants WHERE principal_id = 'user:no-flag' AND role = 'board-responder' AND status = 'active'").get();
      if (respGrant) await cli('POST', `/api/grants/${respGrant.id}/revoke`, { reason: '合成：B21 清理旧回应权' });
      await cli('POST', '/api/roles/guest/copy', { id: 'rep-read-only-1250', name: '合成·仅读报告1250' });
      await cli('PUT', '/api/roles/rep-read-only-1250', { permissions: [{ actions: ['bench-store.report-read'] }] });
      await cli('POST', '/api/roles/rep-read-only-1250/approve');
      const gRO = await activate({ principal: 'user:no-flag', role: 'rep-read-only-1250', scope: '*' });
      const roGetNames = await bv(noRights, 'GET', '/synth-orders/report-subject-names');
      const roPutNames = await bv(noRights, 'PUT', '/synth-orders/report-subject-names', { names: { [oldSubj]: '越权改名' } });
      const roArchive = await bv(noRights, 'POST', `/synth-orders/reports/${ownId}/archive`, { archived: true });
      const gidRO = db.prepare("SELECT id FROM grants WHERE principal_id = 'user:no-flag' AND role = 'rep-read-only-1250' AND status = 'active'").get()?.id;
      const rvRO = await cli('POST', `/api/grants/${gidRO}/revoke`, { reason: '合成：B21 用完收回' });
      const crossDefault = await srv.call('GET', `/api/report-subjects/${encodeURIComponent(oldSubj)}`, boss);
      const crossArch = await srv.call('GET', `/api/report-subjects/${encodeURIComponent(oldSubj)}?archived=archived`, boss);
      const crossAll = await srv.call('GET', `/api/report-subjects/${encodeURIComponent(oldSubj)}?archived=all`, boss);
      const badCtrl = await bv(boss, 'PUT', '/synth-orders/report-subject-names', { names: { [oldSubj]: '带控制\u0007符' } });
      const badLongName = await bv(boss, 'PUT', '/synth-orders/report-subject-names', { names: { [oldSubj]: '名'.repeat(121) } });
      const badLongReason = await bv(boss, 'POST', `/synth-orders/reports/${ownId}/archive`, { archived: true, reason: '由'.repeat(501) });
      check(gRO && roGetNames.status === 200 && roPutNames.status === 403 && roArchive.status === 403 && rvRO.status === 200
          && crossDefault.status === 200 && crossDefault.json?.total === 0
          && crossArch.status === 200 && crossArch.json?.total === 1 && crossArch.json.benches[0].reports[0].id === oldId
          && crossAll.status === 200 && crossAll.json?.total === 1
          && badCtrl.status === 400 && badLongName.status === 400 && badLongReason.status === 400,
        'B21（#1250）仅读报告权限拒归档和写显示名(403)；跨台接口遵循 archived 筛选；拒控制字符、超长显示名和超长归档理由(400)',
        { ro: [roGetNames.status, roPutNames.status, roArchive.status], cross: [crossDefault.json?.total, crossArch.json?.total, crossAll.json?.total], bad: [badCtrl.status, badLongName.status, badLongReason.status] });
    }
    const saved = (await board()).json;
    await srv.stop();
    const restart = await boot('on', { WM_BENCH_VIEWS: 'on' });
    const restartWho = { ...boss, headers: { ...REMOTE, origin: 'http://' + restart.host, 'sec-fetch-site': 'same-origin' } };
    const persisted = await restart.call('GET', '/api/bench-views' + root, restartWho);
    const persistedArch = await restart.call('GET', '/api/bench-views' + root + '?archived=archived', restartWho);
    check(persisted.status === 200 && persisted.json.updated_at === saved.updated_at && JSON.stringify(persisted.json.columns) === JSON.stringify(saved.columns)
        && persisted.json.cards.length === saved.cards.length && persisted.json.archived_count === 1
        && persistedArch.status === 200 && persistedArch.json.cards.length === 1 && persistedArch.json.cards[0].subject_name === '合成旧报告中文名',
      'B15 重启后列、卡片、历史归档与台级显示名映射均持久，首次读不会重置默认值', persisted.status);
  }
  db.close();
} catch (e) {
  fail++;
  console.log(`  ✗ 跑不下去：${e?.stack ?? e}`);
} finally {
  for (const s of running) await s.stop();
  rmSync(OUT, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`bench-report-test: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
