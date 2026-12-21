#!/usr/bin/env node
/**
 * #941 分片 3a（docs/task-goal-verify-design.md §7.2 / §7.4）：冻结交付清单隔离集成与攻击测试。
 *
 * 验证：
 *   1. 纯模型：normalizeManifestEntries / canonicalManifestDigest 对入参顺序无关、对字节/版本/行数变更敏感；
 *   2. 鉴权与边界：匿名 401、跨站 403、纯管理口令（浏览器/本机回环）403、无关人员 404 隐藏存在性、
 *      请求体夹带自报摘要/路径/正文 400、空清单 400、重复引用 400、非 ready 事项 409；
 *   3. 附件与报告原读权及防泄露：未绑定附件与他事项附件统一 404（零存在性泄露、零落库）、
 *      落盘附件字节被篡改 409、无权台/不存在台/不存在报告统一 404（零存在性泄露、不建台库）、
 *      合法附件混入越权报告整批原子拒绝（零落库）；
 *   4. 正向冻结、幂等与修订：ready 时读面 actions.freeze_manifest 与写入口同口径；
 *      首次冻结 201 rev=1（含附件 sha256 与冻结报告模板/视图版本/sha/行数，不含正文与本机路径）；
 *      同键换序重交 200 reused=true（同 id/rev/digest）；同键异内容 409；显式重冻 201 rev=2（旧修订保留）；
 *      GET /verify 返回最新清单摘要与计数、零报告正文、零本机路径、execution_enabled=false；
 *      事项状态与日志零 verify/return 事实、零 ygl CLI 调用；
 *   5. 库层只增触发器：UPDATE / DELETE / INSERT OR REPLACE 一律拒绝。
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from './owned-script-fixture.mjs';
import { freePort } from './lib/free-port.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';
import { canonicalManifestDigest, normalizeManifestEntries } from '../server/src/services/work-item-verify-model.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tmpRoot = resolve(root, 'tmp');
mkdirSync(tmpRoot, { recursive: true });
const tmp = mkdtempSync(join(tmpRoot, 'work-item-verify-manifest-'));
const data = join(tmp, 'data');
const ext = join(tmp, 'ext');
mkdirSync(data, { recursive: true });
mkdirSync(ext, { recursive: true });

// 哨兵 CLI：分片 3a 严禁调用 ygl CLI；一旦调用就会落盘 marker
const cliSentinel = join(tmp, 'must-not-be-invoked-cli.cjs');
const cliMarker = join(tmp, 'cli-was-invoked.marker');
writeFileSync(cliSentinel, `#!/usr/bin/env node\nrequire('node:fs').writeFileSync(${JSON.stringify(cliMarker)}, 'invoked');\nprocess.exit(0);\n`, 'utf8');
chmodSync(cliSentinel, 0o755);

const ADMIN_TOKEN = 'verify-manifest-synthetic-admin';
const REMOTE = { 'x-forwarded-for': '192.0.2.63' };
const env = {
  PATH: process.env.PATH,
  DATA_DIR: data,
  NODE_ENV: 'test',
  MCP_GATEWAY: 'on',
  REDIS_URL: '',
  ADMIN_TOKEN,
  WM_CONTROL_PORT: '0',
  WM_EXTENSIONS_DIR: ext,
  IDENTITY_FAKE_ADMIN_GRANT: 'admin',
  IDENTITY_SEAM_ROOT: root,
  WM_KNOWLEDGE_SYNC_MINUTES: '0',
  WM_BENCH_VIEWS: 'on',
  WM_YGL_CLI: cliSentinel,
};

let pass = 0;
let fail = 0;
const check = (ok, label, detail) => {
  if (ok) pass++;
  else fail++;
  console.log(`  ${ok ? '✓' : '✗'} ${label}${ok || detail === undefined ? '' : ' :: ' + JSON.stringify(detail).slice(0, 300)}`);
};

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

const until = async (fn, ms = 20000) => {
  const end = Date.now() + ms;
  do {
    const r = await fn();
    if (r) return r;
    await delay(80);
  } while (Date.now() < end);
  return null;
};

let child;
let base;
let host;
let log = '';

async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const ended = once(child, 'exit');
  const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
  child.kill('SIGTERM');
  try { await ended; } finally { clearTimeout(timer); }
}

async function boot() {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  host = `127.0.0.1:${port}`;
  const preload = pathToFileURL(join(root, 'scripts/identity-fake-preload.mjs')).href;
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', preload, 'src/index.ts'], {
    cwd: join(root, 'server'),
    env: { ...env, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const s of [child.stdout, child.stderr]) s.on('data', (c) => { log += c; });
  const up = await until(async () => {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error('fixture exited: ' + log.slice(-800));
    try { return (await fetch(base + '/api/health', { signal: AbortSignal.timeout(1000) })).ok; } catch { return false; }
  });
  assert.ok(up, 'fixture health timeout: ' + log.slice(-800));
}

async function call(method, path, { headers = {}, body, raw, session } = {}) {
  const h = { ...headers };
  if (session) h.cookie = `session_id=${session}`;
  let payload;
  if (raw !== undefined) {
    payload = raw;
  } else if (body !== undefined) {
    h['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const r = await fetch(base + path, { method, headers: h, body: payload, signal: AbortSignal.timeout(15000) });
  const text = await r.text();
  let json = {};
  try { json = JSON.parse(text); } catch { /* ignore */ }
  return { status: r.status, headers: r.headers, body: json, text };
}

// 1. 纯模型：规范化与摘要确定性
console.log('一、纯模型规范化与摘要');
{
  const a1 = { kind: 'attachment', attachment_id: 2, event_id: 'wbe-0000000000000001', name: 'b.txt', mime: 'text/plain', size: 3, sha256: 'b'.repeat(64) };
  const a2 = { kind: 'attachment', attachment_id: 1, event_id: 'wbe-0000000000000001', name: 'a.txt', mime: 'text/plain', size: 2, sha256: 'a'.repeat(64) };
  const r1 = {
    kind: 'report', bench: 'b-open', report_id: 5, dimension_id: 'monthly', template_version: 1,
    template_sha256: 'c'.repeat(64), binding_version: 1, subject: 'card:b-open@2026-11', content_sha256: 'd'.repeat(64),
    sources: [
      { slot: 'z', view: 'v', block: 1, view_version: 2, view_sha256: 'e'.repeat(64), rows: 3 },
      { slot: 'a', view: 'v', block: 0, view_version: 1, view_sha256: 'f'.repeat(64), rows: 1 },
    ],
    created_at: 1700000000000,
  };
  const d1 = canonicalManifestDigest([r1, a1, a2]);
  const d2 = canonicalManifestDigest([a2, a1, { ...r1, sources: [...r1.sources].reverse() }]);
  const d3 = canonicalManifestDigest([a2, a1, { ...r1, sources: [{ ...r1.sources[0], rows: 4 }, r1.sources[1]] }]);
  const norm = normalizeManifestEntries([r1, a1, a2]);
  check(d1 === d2 && /^[0-9a-f]{64}$/.test(d1), '不同入参顺序产生同一 64 位十六进制规范化摘要', { d1, d2 });
  check(d1 !== d3, '来源行数变化立即改变规范化摘要');
  check(norm[0].kind === 'attachment' && norm[0].attachment_id === 1 && norm[1].attachment_id === 2 && norm[2].kind === 'report' && norm[2].sources[0].slot === 'a',
    'normalizeManifestEntries 稳定排序（附件 id 升序在前、报告按 bench+id、来源按 slot）');
}

try {
  await boot();
  const dbPath = join(data, 'workbench-market.db');
  const q = (sql, ...args) => {
    const d = new DatabaseSync(dbPath);
    try { return d.prepare(sql).all(...args).map((r) => ({ ...r })); } finally { d.close(); }
  };
  const execSql = (sql, ...args) => {
    const d = new DatabaseSync(dbPath);
    try { return d.prepare(sql).run(...args); } finally { d.close(); }
  };

  // 初始化主体
  for (const s of [SESSIONS.alpha, SESSIONS.beta, SESSIONS.admin]) {
    await call('GET', '/api/auth/viewer', { session: s });
  }
  const sysId = q("SELECT id FROM principals WHERE id LIKE '%root-admin%'")[0]?.id;
  assert.ok(sysId, 'missing root-admin principal');

  const same = { origin: `http://${host}`, 'sec-fetch-site': 'same-origin' };
  const browser = (s) => ({ headers: { ...same, 'x-admin-token': ADMIN_TOKEN }, session: s });
  const bvActor = (s) => ({ headers: { ...REMOTE, ...same }, session: s });
  const cli = (method, path, body) => call(method, path, body === undefined ? {} : { body });

  const activateGrant = async (body) => {
    const d = await cli('POST', '/api/grants', { reason: '合成：3a', ...body });
    const gid = d.body?.grant?.id;
    assert.ok(gid, 'grant create failed: ' + d.text);
    await cli('POST', `/api/grants/${gid}/submit`);
    const ap = await cli('POST', `/api/grants/${gid}/approve`);
    assert.equal(ap.status, 200, 'grant approve failed: ' + ap.text);
    return gid;
  };

  // 角色与领域配置：
  // - sysId 持 owner + management（负责搭台与生成冻结报告）
  // - alpha 仅在领域 dept-open 持 area-lead（可读 bench-open 报告，不可读 bench-secret 报告），并建事项 #1
  // - beta 无台读权也看不到事项 #1
  await activateGrant({ principal: sysId, role: 'owner', scope: '*' });
  await activateGrant({ principal: sysId, role: 'management', scope: '*' });
  await cli('POST', '/api/areas', { id: 'dept-open', name: '合成开放领域' });
  await cli('POST', '/api/areas', { id: 'dept-secret', name: '合成保密领域' });
  const alphaLeadGid = await activateGrant({ principal: 'user:alpha', role: 'area-lead', scope: 'area:dept-open' });

  // 准备两个台 + 跨领域模板 + 各生成 1 份真实冻结报告
  const tpl = {
    schema_version: 2,
    title: '合成月度报告',
    parameters: { period: { type: 'month', required: true } },
    fields: { summary: { required: true, max_length: 500 } },
    slots: {
      orders: { columns: [{ name: 'id', type: 'integer', label: '单号' }, { name: 'amount', type: 'decimal', label: '金额' }], key: ['id'], max_rows: 10, completeness: 'all' },
    },
    body: [
      { id: 'cover', type: 'cover', title: ['合成 ', { ref: { scope: 'parameter', name: 'period' } }], content: [{ ref: { scope: 'field', name: 'summary' } }] },
      { id: 'detail', type: 'section', title: ['明细'], children: [{ id: 'tbl', type: 'data-view', component: 'table', data: 'orders', props: { columns: ['id', 'amount'] } }] },
    ],
    claims: [{ kind: 'conclusion', label: '结论', min: 1, max: 2 }],
    responses: { stances: ['agree', 'dispute', 'supplement'], reason_required: true },
    gate: { open_dispute_blocks_acceptance: false },
  };
  const viewDoc = {
    title: '合成订单台',
    views: [{
      key: 'board',
      title: '看板',
      blocks: [
        { type: 'filter-bar', fields: [{ name: 'month', kind: 'month' }] },
        { type: 'table', title: '订单', query: { dataset: 'orders', filter: [{ col: 'day', op: 'prefix', value: '$month' }], sort: [{ col: 'id' }] } },
      ],
    }],
  };
  const bindingSlots = { orders: { view: 'board', block: 1, params: { month: { ref: { scope: 'parameter', name: 'period' } } }, columns: { id: 'id', amount: 'amount' } } };

  await cli('POST', '/api/report-dimensions', { id: 'monthly', title: '合成月度' });
  const betaOwnerGid = await activateGrant({ principal: 'user:beta', role: 'owner', scope: '*' });
  const t1 = await call('POST', '/api/report-dimensions/monthly/templates', { ...bvActor(SESSIONS.admin), body: { body: tpl } });
  assert.equal(t1.status, 201, t1.text);
  const rv = await call('POST', '/api/report-dimensions/monthly/templates/1/review', { ...bvActor(SESSIONS.beta), body: {} });
  assert.equal(rv.status, 200, rv.text);
  const ac = await cli('POST', '/api/report-dimensions/monthly/activate', { version: 1 });
  assert.equal(ac.status, 200, ac.text);
  // 经正式接口撤回 beta 的临时 owner 授予，确保 beta 是纯无关普通成员
  const rev = await cli('POST', `/api/grants/${betaOwnerGid}/revoke`, { reason: '合成：撤回临时复核授予' });
  assert.equal(rev.status, 200, rev.text);

  const setupBenchWithReport = async (slug, dept, summaryText) => {
    const mk = await call('POST', '/api/bench-views', { ...bvActor(SESSIONS.admin), body: { slug, title: `合成台 ${slug}`, department: dept } });
    assert.equal(mk.status, 201, mk.text);
    const ds = await call('PUT', `/api/bench-views/${slug}/datasets/orders`, {
      ...bvActor(SESSIONS.admin),
      body: { key: ['id'], columns: [{ name: 'id', type: 'integer', label: '单号' }, { name: 'day', type: 'date', label: '日期' }, { name: 'amount', type: 'decimal', label: '金额' }] },
    });
    assert.equal(ds.status, 200, ds.text);
    const ins = await call('POST', `/api/bench-views/${slug}/datasets/orders/rows?op=replace`, {
      ...bvActor(SESSIONS.admin),
      headers: { ...REMOTE, ...same, 'content-type': 'application/json' },
      raw: JSON.stringify([{ id: 1, day: '2026-11-05', amount: 88.5 }, { id: 2, day: '2026-11-08', amount: 41.5 }]),
    });
    assert.equal(ins.status, 200, ins.text);
    const vp = await call('PUT', `/api/bench-views/${slug}/view`, { ...bvActor(SESSIONS.admin), body: { doc: viewDoc, base: 0, note: '合成' } });
    assert.equal(vp.status, 200, vp.text);
    const bd = await call('PUT', `/api/bench-views/${slug}/reports/monthly/binding`, { ...bvActor(SESSIONS.admin), body: { base: 0, slots: bindingSlots } });
    assert.equal(bd.status, 200, bd.text);
    const rp = await call('POST', `/api/bench-views/${slug}/reports`, {
      ...bvActor(SESSIONS.admin),
      body: {
        dimension: 'monthly',
        subject: `card:${slug}@2026-11`,
        inputs: { parameters: { period: '2026-11' }, fields: { summary: summaryText } },
        claims: [{ kind: 'conclusion', text: `结论:${summaryText}`, basis: [{ slot: 'orders', key: [1] }] }],
      },
    });
    assert.equal(rp.status, 201, rp.text);
    return rp.body.report;
  };

  const openReport = await setupBenchWithReport('bench-open', 'dept-open', 'SECRET_BODY_OPEN_MARKER');
  const secretReport = await setupBenchWithReport('bench-secret', 'dept-secret', 'SECRET_BODY_CONFIDENTIAL_MARKER');

  // 创建路由绑定 + 附件 + 两件事项
  const bindRes = await call('POST', '/api/bindings', {
    ...browser(SESSIONS.admin),
    body: { target_type: 'sop', target_slug: 'task-center', agent_node: 'dsh/canvas/team-a', direction: 'notify', mode: 'read', notify_url: 'http://127.0.0.1:1' },
  });
  assert.equal(bindRes.status, 201, bindRes.text);

  const uploadAttachment = async (session, name, content) => {
    const buf = Buffer.from(content, 'utf8');
    const r = await call('PUT', `/api/work-items/attachments/${encodeURIComponent(name)}`, {
      headers: { ...same, 'content-type': 'text/plain', 'x-content-sha256': sha256(buf) },
      raw: buf,
      session,
    });
    assert.equal(r.status, 201, r.text);
    return r.body;
  };

  const att1 = await uploadAttachment(SESSIONS.alpha, 'delivery-1.txt', 'deliverable-one-bytes');
  const att2 = await uploadAttachment(SESSIONS.alpha, 'delivery-2.txt', 'deliverable-two-bytes');
  const attOther = await uploadAttachment(SESSIONS.alpha, 'other-item.txt', 'belongs-to-item-2');
  const attUnbound = await uploadAttachment(SESSIONS.alpha, 'unbound.txt', 'never-bound');

  const item1Res = await call('POST', '/api/work-items', {
    ...browser(SESSIONS.alpha),
    body: { title: '3a 主事项', intent: '验证冻结交付清单', deliverable: '附件与月度报告', team: 'dsh/canvas/team-a', attachments: [att1.id, att2.id], idempotency_key: 'verify-manifest-item-1' },
  });
  assert.equal(item1Res.status, 201, item1Res.text);
  const item1Id = item1Res.body.item_id;

  const item2Res = await call('POST', '/api/work-items', {
    ...browser(SESSIONS.alpha),
    body: { title: '3a 他事项', intent: '隔离测试', deliverable: '附件', team: 'dsh/canvas/team-a', attachments: [attOther.id], idempotency_key: 'verify-manifest-item-2' },
  });
  assert.equal(item2Res.status, 201, item2Res.text);

  const manifestCount = () => q('SELECT COUNT(*) AS n FROM work_item_verify_delivery_manifests WHERE item_id = ?', item1Id)[0].n;

  // 2. 鉴权与非 ready 拦截
  console.log('二、鉴权、参数校验与非 ready 拦截');
  {
    const anonLoop = await call('POST', `/api/work-items/${item1Id}/verify/manifests`, { body: { attachments: [att1.id] } });
    const crossSite = await call('POST', `/api/work-items/${item1Id}/verify/manifests`, {
      headers: { 'sec-fetch-site': 'cross-site', 'x-admin-token': ADMIN_TOKEN },
      session: SESSIONS.alpha,
      body: { attachments: [att1.id] },
    });
    const tokenOnlyBrowser = await call('POST', `/api/work-items/${item1Id}/verify/manifests`, {
      headers: { ...same, 'x-admin-token': ADMIN_TOKEN },
      body: { attachments: [att1.id] },
    });
    const tokenOnlyLoop = await call('POST', `/api/work-items/${item1Id}/verify/manifests`, {
      headers: { 'x-admin-token': ADMIN_TOKEN },
      body: { attachments: [att1.id] },
    });
    const betaHide = await call('POST', `/api/work-items/${item1Id}/verify/manifests`, {
      ...browser(SESSIONS.beta),
      body: { attachments: [att1.id] },
    });
    check(anonLoop.status === 401, '本机无会话调用返回 401', anonLoop.status);
    check(crossSite.status === 403, '跨站调用返回 403', crossSite.status);
    check(tokenOnlyBrowser.status === 403 && tokenOnlyLoop.status === 403 && tokenOnlyBrowser.body.error === 'work_item_verify_identity_required',
      '仅持管理口令（无会话）拒绝冻结', [tokenOnlyBrowser.status, tokenOnlyLoop.status, tokenOnlyBrowser.body]);
    check(betaHide.status === 404 && betaHide.body.error === 'work_item_not_found',
      '不可见事项的无关人员返回 404 隐藏存在性', [betaHide.status, betaHide.body]);

    const forgedTop = await call('POST', `/api/work-items/${item1Id}/verify/manifests`, {
      ...browser(SESSIONS.alpha),
      body: { attachments: [att1.id], digest: 'f'.repeat(64) },
    });
    const forgedRep = await call('POST', `/api/work-items/${item1Id}/verify/manifests`, {
      ...browser(SESSIONS.alpha),
      body: { reports: [{ bench: 'bench-open', report_id: openReport.id, content_sha256: 'f'.repeat(64) }] },
    });
    const emptyBody = await call('POST', `/api/work-items/${item1Id}/verify/manifests`, {
      ...browser(SESSIONS.alpha),
      body: {},
    });
    const notReady = await call('POST', `/api/work-items/${item1Id}/verify/manifests`, {
      ...browser(SESSIONS.alpha),
      body: { attachments: [att1.id] },
    });
    const preRead = await call('GET', `/api/work-items/${item1Id}/verify`, browser(SESSIONS.alpha));
    check(forgedTop.status === 400 && forgedRep.status === 400, '夹带自报 digest/content_sha256 等非法字段一律 400', [forgedTop.status, forgedRep.status]);
    check(notReady.status === 409 && notReady.body.error === 'item_not_ready', '非 ready 事项拒绝冻结（409 item_not_ready）', [notReady.status, notReady.body]);
    check(preRead.status === 200 && preRead.body.actions.freeze_manifest === false && preRead.body.latest_manifest === null && preRead.body.manifest_count === 0,
      '非 ready 时读面 actions.freeze_manifest=false、latest_manifest=null、manifest_count=0', preRead.body.actions);
    // 空清单在 ready 前先撞 item_not_ready，放进 ready 后再测 manifest_empty
    check(emptyBody.status === 409 || emptyBody.status === 400, '空清单不会被接受', emptyBody.status);
  }

  // 把 item1 经 work_item_log 事实推进到 ready，继续测试原读权、篡改检测与正向冻结
  const curState = q('SELECT state FROM work_items WHERE id = ?', item1Id)[0].state;
  execSql(
    "INSERT INTO work_item_log (item_id, fact, fact_source, fact_id, from_state, to_state, actor, detail) VALUES (?, 'report', 'test-seed', 'ready-1', ?, 'ready', 'seat:a', '{\"status\":\"ready\"}')",
    item1Id, curState,
  );
  execSql("UPDATE work_items SET state = 'ready' WHERE id = ?", item1Id);

  console.log('三、ready 后越权材料、篡改检测与零泄露');
  {
    const readyRead = await call('GET', `/api/work-items/${item1Id}/verify`, browser(SESSIONS.alpha));
    check(readyRead.status === 200 && readyRead.body.actions.freeze_manifest === true, 'ready 后建立人读面 actions.freeze_manifest=true', readyRead.body.actions);

    const emptyReady = await call('POST', `/api/work-items/${item1Id}/verify/manifests`, { ...browser(SESSIONS.alpha), body: { attachments: [], reports: [] } });
    const dupAtt = await call('POST', `/api/work-items/${item1Id}/verify/manifests`, { ...browser(SESSIONS.alpha), body: { attachments: [att1.id, att1.id] } });
    const dupRep = await call('POST', `/api/work-items/${item1Id}/verify/manifests`, {
      ...browser(SESSIONS.alpha),
      body: { reports: [{ bench: 'bench-open', report_id: openReport.id }, { bench: 'bench-open', report_id: openReport.id }] },
    });
    check(emptyReady.status === 400 && emptyReady.body.error === 'manifest_empty', 'ready 下空清单 400 manifest_empty', [emptyReady.status, emptyReady.body]);
    check(dupAtt.status === 400 && dupAtt.body.error === 'duplicate_attachment_ref', '重复附件引用 400', [dupAtt.status, dupAtt.body]);
    check(dupRep.status === 400 && dupRep.body.error === 'duplicate_report_ref', '重复报告引用 400', [dupRep.status, dupRep.body]);

    // 附件越权与不存在统一 404 attachment_not_found
    const attGhost = await call('POST', `/api/work-items/${item1Id}/verify/manifests`, { ...browser(SESSIONS.alpha), body: { attachments: [999999] } });
    const attCross = await call('POST', `/api/work-items/${item1Id}/verify/manifests`, { ...browser(SESSIONS.alpha), body: { attachments: [attOther.id] } });
    const attUnb = await call('POST', `/api/work-items/${item1Id}/verify/manifests`, { ...browser(SESSIONS.alpha), body: { attachments: [attUnbound.id] } });
    check(
      attGhost.status === 404 && attCross.status === 404 && attUnb.status === 404
        && attGhost.body.error === 'attachment_not_found' && attCross.body.error === 'attachment_not_found' && attUnb.body.error === 'attachment_not_found',
      '不存在附件、他事项附件、未绑定附件统一 404 attachment_not_found（零存在性泄露）',
      [attGhost.body, attCross.body, attUnb.body],
    );

    // 报告越权/台不存在/报告不存在统一 404 report_unavailable（且混入合法附件时原子拒绝、零落库）
    const repNoAuth = await call('POST', `/api/work-items/${item1Id}/verify/manifests`, {
      ...browser(SESSIONS.alpha),
      body: { attachments: [att1.id], reports: [{ bench: 'bench-secret', report_id: secretReport.id }] },
    });
    const repGhostBench = await call('POST', `/api/work-items/${item1Id}/verify/manifests`, {
      ...browser(SESSIONS.alpha),
      body: { reports: [{ bench: 'bench-nonexistent', report_id: 1 }] },
    });
    const repGhostId = await call('POST', `/api/work-items/${item1Id}/verify/manifests`, {
      ...browser(SESSIONS.alpha),
      body: { reports: [{ bench: 'bench-open', report_id: 9999 }] },
    });
    check(
      repNoAuth.status === 404 && repGhostBench.status === 404 && repGhostId.status === 404
        && repNoAuth.body.error === 'report_unavailable' && repGhostBench.body.error === 'report_unavailable' && repGhostId.body.error === 'report_unavailable',
      '无读权台、不存在台、不存在报告统一 404 report_unavailable（零存在性泄露、合法附件同批原子拒绝）',
      [repNoAuth.body, repGhostBench.body, repGhostId.body],
    );
    check(manifestCount() === 0, '越权与异常请求均零落库', manifestCount());

    // 落盘附件字节被篡改：409 attachment_digest_mismatch 且零落库
    const att2Row = q('SELECT path FROM work_item_attachments WHERE id = ?', att2.id)[0];
    const att2Abs = resolve(data, att2Row.path);
    writeFileSync(att2Abs, 'tampered-bytes-diff!!', 'utf8');
    const tampered = await call('POST', `/api/work-items/${item1Id}/verify/manifests`, { ...browser(SESSIONS.alpha), body: { attachments: [att2.id] } });
    writeFileSync(att2Abs, 'deliverable-two-bytes', 'utf8');
    check(tampered.status === 409 && tampered.body.error === 'attachment_digest_mismatch' && manifestCount() === 0,
      '落盘附件字节与入库 sha256 不符时拒收（409 attachment_digest_mismatch）且零落库', [tampered.status, tampered.body]);
  }

  console.log('四、正向冻结、同键换序幂等、同键冲突、显式重冻与只摘要读面');
  {
    // 1) 首次冻结：2 附件 + 1 份有读权的冻结报告
    const f1 = await call('POST', `/api/work-items/${item1Id}/verify/manifests`, {
      ...browser(SESSIONS.alpha),
      body: { attachments: [att2.id, att1.id], reports: [{ bench: 'bench-open', report_id: openReport.id }], idempotency_key: 'freeze-k1' },
    });
    check(f1.status === 201 && f1.body.reused === false && f1.body.revision === 1 && f1.body.manifest?.attachment_count === 2 && f1.body.manifest?.report_count === 1,
      '首次冻结成功 201 rev=1（2 附件 + 1 报告）', [f1.status, f1.body]);

    const m1 = f1.body.manifest;
    const m1Json = JSON.stringify(m1);
    const repEntry = m1.items.find((x) => x.kind === 'report');
    const attEntries = m1.items.filter((x) => x.kind === 'attachment');
    check(
      attEntries.length === 2 && attEntries[0].attachment_id === att1.id && attEntries[0].sha256 === att1.sha256
        && attEntries[1].attachment_id === att2.id && attEntries[1].sha256 === att2.sha256,
      '附件条目按 id 规范化排序并记录真实字节 sha256（不虚构 version）',
      attEntries,
    );
    check(
      repEntry && repEntry.bench === 'bench-open' && repEntry.report_id === openReport.id
        && repEntry.template_version === 1 && /^[0-9a-f]{64}$/.test(repEntry.template_sha256)
        && repEntry.binding_version === 1 && repEntry.content_sha256 === openReport.content_sha256
        && Array.isArray(repEntry.sources) && repEntry.sources.length === 1
        && repEntry.sources[0].view_version === 1 && /^[0-9a-f]{64}$/.test(repEntry.sources[0].view_sha256) && repEntry.sources[0].rows === 2,
      '报告条目记录模板/绑定/来源视图版本、sha256 与行数',
      repEntry,
    );
    check(!m1Json.includes('SECRET_BODY_OPEN_MARKER') && !m1Json.includes('uploads/') && !('path' in attEntries[0]) && !('body' in repEntry),
      '冻结清单不含报告正文与本机文件路径');

    // 2) 同键换序重交：200 reused=true，同一 id/rev/digest
    const f1Replay = await call('POST', `/api/work-items/${item1Id}/verify/manifests`, {
      ...browser(SESSIONS.alpha),
      body: { attachments: [att1.id, att2.id], reports: [{ bench: 'bench-open', report_id: openReport.id }], idempotency_key: 'freeze-k1' },
    });
    check(
      f1Replay.status === 200 && f1Replay.body.reused === true && f1Replay.body.revision === 1
        && f1Replay.body.manifest.id === m1.id && f1Replay.body.manifest.digest === m1.digest && manifestCount() === 1,
      '同幂等键不同入参顺序幂等返回原修订（200 reused=true，不多建修订）',
      [f1Replay.status, f1Replay.body],
    );

    // 3) 同键异内容：409 idempotency_conflict，不多建修订
    const f1Conflict = await call('POST', `/api/work-items/${item1Id}/verify/manifests`, {
      ...browser(SESSIONS.alpha),
      body: { attachments: [att1.id], idempotency_key: 'freeze-k1' },
    });
    check(f1Conflict.status === 409 && f1Conflict.body.error === 'idempotency_conflict' && manifestCount() === 1,
      '同幂等键不同内容返回 409 idempotency_conflict', [f1Conflict.status, f1Conflict.body]);

    // 4) 显式重冻（管理层代办 sys 另带新键，且 sys 对 bench-secret 有读权）：201 rev=2，旧修订原位保留
    const f2 = await call('POST', `/api/work-items/${item1Id}/verify/manifests`, {
      ...browser(SESSIONS.admin),
      body: { attachments: [att1.id], reports: [{ bench: 'bench-secret', report_id: secretReport.id }], idempotency_key: 'freeze-k2' },
    });
    check(f2.status === 201 && f2.body.reused === false && f2.body.revision === 2 && manifestCount() === 2,
      '显式重冻另存新修订 rev=2，旧修订 rev=1 原位保留', [f2.status, f2.body]);

    // 5) GET /verify 读面仅给摘要，不含报告正文与本机路径，execution_enabled=false
    const afterRead = await call('GET', `/api/work-items/${item1Id}/verify`, browser(SESSIONS.alpha));
    const afterText = JSON.stringify(afterRead.body);
    check(
      afterRead.status === 200 && afterRead.body.execution_enabled === false
        && afterRead.body.manifest_count === 2 && afterRead.body.latest_manifest?.revision === 2
        && afterRead.body.latest_manifest?.digest === f2.body.manifest.digest
        && !afterText.includes('SECRET_BODY_CONFIDENTIAL_MARKER') && !afterText.includes('SECRET_BODY_OPEN_MARKER') && !afterText.includes('uploads/'),
      'GET /verify 返回最新清单摘要与计数（无正文、无路径、execution_enabled=false）',
      { count: afterRead.body.manifest_count, rev: afterRead.body.latest_manifest?.revision },
    );

    // 5b) #1422 复核必修 1：事项可见 ≠ 报告读权。alpha 读得到这件事项、对 bench-secret 没有读权，
    // 而 rev=2 的清单里冻结的正是 bench-secret 的报告 → 应答里不许出现该台的标识、subject 与报告编号。
    const leakText = JSON.stringify(afterRead.body);
    check(afterRead.body.latest_manifest?.report_count === 1 && afterRead.body.latest_manifest?.items.every((e) => e.kind !== 'report'),
      '（读权）无 bench-secret 读权的人读 /verify：报告条目不给，只留 report_count 计数',
      { count: afterRead.body.latest_manifest?.report_count, items: afterRead.body.latest_manifest?.items });
    check(!leakText.includes('bench-secret') && !leakText.includes(secretReport.subject) && !leakText.includes('SECRET_BODY_CONFIDENTIAL_MARKER'),
      '（读权）应答里不出现该台标识、报告 subject 与正文标记',
      leakText.slice(0, 200));
    // 正对照：对 bench-secret 有读权的管理层（会话认出的 person）读同一件事项，报告条目照给
    // 正对照改为只持报告所在台的按台读权。读的人是建立人 alpha（看得到事项）：先撤掉它唯一的 area-lead 授予，
    // 再只给 bench:bench-secret 的报告读权——除这一条按台授予外不持任何全局、领域授予（按台授予用的是组织角色 dept-member，范围 bench:）。
    const revokeGrant = (gid) => cli('POST', `/api/grants/${gid}/revoke`, { reason: '合成：撤回授予' });
    // 绑定入口只认按台授予：管理层（management 角色）不覆盖挂判据动作，也要先有该台的按台授予
    const binderGid = await activateGrant({ principal: sysId, role: 'dept-member', scope: 'bench:bench-secret' });
    const bindSecret = await call('POST', `/api/work-items/${item1Id}/verify/bench`, { ...browser(SESSIONS.admin), body: { bench: 'bench-secret' } });
    check(bindSecret.status === 201, '（准备）把事项验收台绑到报告所在台 bench-secret', [bindSecret.status, bindSecret.body]);
    await revokeGrant(binderGid);
    await revokeGrant(alphaLeadGid);
    const ownGid = await activateGrant({ principal: 'user:alpha', role: 'dept-member', scope: 'bench:bench-secret' });
    const ownRead = await call('GET', `/api/work-items/${item1Id}/verify`, browser(SESSIONS.alpha));
    check(ownRead.status === 200 && JSON.stringify(ownRead.body).includes('bench-secret') && ownRead.body.latest_manifest?.items.some((e) => e.kind === 'report'),
      '（读权正对照）只持报告所在台的按台读权：报告条目照给', [ownRead.status, ownRead.body.latest_manifest?.items]);
    await revokeGrant(ownGid);
    const noneRead = await call('GET', `/api/work-items/${item1Id}/verify`, browser(SESSIONS.alpha));
    check(noneRead.status === 200 && noneRead.body.latest_manifest?.items.every((e) => e.kind !== 'report') && !JSON.stringify(noneRead.body.latest_manifest).includes(secretReport.subject) && !JSON.stringify(noneRead.body.runs).includes('bench-secret'),
      '（读权负对照）撤回按台读权后：报告条目不给', noneRead.body.latest_manifest?.items);
    // 跨台：只持另一张台（bench-open）的读权，读不到 bench-secret 的条目
    const otherGid = await activateGrant({ principal: 'user:alpha', role: 'dept-member', scope: 'bench:bench-open' });
    const crossRead = await call('GET', `/api/work-items/${item1Id}/verify`, browser(SESSIONS.alpha));
    check(crossRead.status === 200 && crossRead.body.latest_manifest?.items.every((e) => e.kind !== 'report') && !JSON.stringify(crossRead.body.latest_manifest).includes(secretReport.subject) && !JSON.stringify(crossRead.body.runs).includes('bench-secret'),
      '（读权跨台）只持别台的按台读权：报告条目不给', crossRead.body.latest_manifest?.items);
    await revokeGrant(otherGid);

    // 6) 事项状态未变，无 verify/return 事实，零 CLI 调用
    const itemRow = q('SELECT state FROM work_items WHERE id = ?', item1Id)[0];
    const factRows = q("SELECT fact FROM work_item_log WHERE item_id = ? AND fact IN ('verify', 'return')", item1Id);
    check(itemRow.state === 'ready' && factRows.length === 0, '冻结清单不改事项状态、不写 verify/return 事实', { state: itemRow.state, facts: factRows });
    check(!existsSync(cliMarker), '分片 3a 全程零 ygl CLI 调用');
  }

  console.log('五、库层只增触发器（UPDATE / DELETE / INSERT OR REPLACE 均拒）');
  {
    const rows = q('SELECT * FROM work_item_verify_delivery_manifests WHERE item_id = ? ORDER BY revision ASC', item1Id);
    assert.equal(rows.length, 2);
    const mustThrow = (fn, pattern) => {
      try { fn(); return false; } catch (e) { return pattern.test(String(e)); }
    };
    const noUpd = mustThrow(() => execSql("UPDATE work_item_verify_delivery_manifests SET digest = ? WHERE id = ?", '0'.repeat(64), rows[0].id), /不可修改/);
    const noDel = mustThrow(() => execSql('DELETE FROM work_item_verify_delivery_manifests WHERE id = ?', rows[0].id), /不可删除/);
    const noRep = mustThrow(() => execSql(
      'INSERT OR REPLACE INTO work_item_verify_delivery_manifests (id, item_id, revision, digest, items_json, attachment_count, report_count, frozen_by, idempotency_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      rows[0].id, rows[0].item_id, rows[0].revision, '0'.repeat(64), '[]', 0, 0, 'user:alpha', '', '2026-12-08T00:00:00Z',
    ), /不能用同一个键覆盖/);
    const rid = q('SELECT rowid FROM work_item_verify_delivery_manifests WHERE id = ?', rows[0].id)[0].rowid;
    const noRowidRep = mustThrow(() => execSql(
      'INSERT OR REPLACE INTO work_item_verify_delivery_manifests (rowid, id, item_id, revision, digest, items_json, attachment_count, report_count, frozen_by, idempotency_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      rid, 'wivm_other_key_rowid_collision', rows[0].item_id, 99, '0'.repeat(64), '[]', 0, 0, 'user:alpha', '', '2026-12-08T00:00:00Z',
    ), /不能用同一个键覆盖/);
    check(noUpd && noDel && noRep && noRowidRep, 'UPDATE / DELETE / INSERT OR REPLACE（含换键撞 rowid）均被只增触发器拒绝', { noUpd, noDel, noRep, noRowidRep });
  }
} finally {
  await stop();
  rmSync(tmp, { recursive: true, force: true });
}

console.log(`\nwork-item-verify-manifest-test: ${pass} passed / ${fail} failed`);
if (fail > 0) process.exit(1);
