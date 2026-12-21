#!/usr/bin/env node
/**
 * #941 收尾（c851f6e4 第 3 件）：人点验收/打回与最近一次机器判定不一致时，理由必填、事实标 override:true。
 * 起一个隔离实例（假的登录提供方，NODE_ENV=test），直接往 work_item_verify_run_refs 插「归档核过」的 run 引用当机器判定：
 *
 *   一、机器 FAIL + 人验收：不带理由 400 reason_required；带理由 200 且 done；日志 detail 带 override:true 和理由
 *   二、机器 PASS + 人打回：不带理由 400；带理由 200 且 progress；detail 带 override:true
 *   三、机器 PASS + 人验收（一致）：不需要理由也 200；detail 不带 override
 *   四、没有 run 引用：人验收不带理由也 200（不强迫），detail 不带 override —— M7 只在有依据义务的场合要求
 *   五、理由截断：超 500 字的理由被截到 500（落库 detail.reason 长度 = 500）
 *
 *   node scripts/work-item-override-test.mjs              测本仓库
 *   node scripts/work-item-override-test.mjs --root DIR   测另一棵目录树（变异测试用）
 */
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = process.argv.indexOf('--root');
const ROOT = resolve(arg >= 0 ? process.argv[arg + 1] : join(HERE, '..'));
const OUT = join(HERE, '..', 'tmp', `work-item-override-${process.pid}-${Date.now().toString(36)}`);
const PRELOAD = pathToFileURL(join(HERE, 'identity-fake-preload.mjs')).href;
const ADMIN_TOKEN = 'override-synthetic-admin';
const { SESSIONS } = await import('./identity-fake-provider.mjs');

let pass = 0, fail = 0;
const check = (ok, label, detail = '') => { if (ok) pass++; else fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${ok || !detail ? '' : `（${detail}）`}`); };
const show = (v) => JSON.stringify(v);
const freePort = () => new Promise((ok, no) => { const s = createServer(); s.unref(); s.on('error', no); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });

const SEED = `
const at = (p) => ${JSON.stringify(pathToFileURL(ROOT).href)} + '/' + p;
const { root } = await import(at('server/src/root-context.ts'));
const { WorkItemService } = await import(at('server/src/services/work-item.ts'));
await root.plugin(WorkItemService);
const items = root.get('workItems');
const ready = (n) => {
  const it = items.create({ title: '待验收 ' + n, created_by: 'user:alpha', creator_principal: 'user:alpha', source_kind: 'agent' });
  for (const [k, x] of [['submit', { dispatch_open: true }], ['eval', { verdict: 'accept' }], ['report', { status: 'progress' }], ['report', { status: 'ready' }]]) items.apply(it.id, { kind: k, source: 'seed', id: it.id + ':' + k + ':' + (x.status ?? ''), ...x });
  return it.id;
};
const out = { failRun: ready(1), passRun: ready(2), agreeRun: ready(3), noRun: ready(4), longReason: ready(5), passReturn: ready(6) };
// 直接插「归档核过」的 run 引用当机器判定（服务端写路径要用冻结清单等前置，这里的判据只是 override 比对读 overall）
const { DatabaseSync } = await import('node:sqlite');
const { join } = await import('node:path');
const db = new DatabaseSync(join(process.env.DATA_DIR, 'workbench-market.db'));
const ins = (rid, item, overall) => db.prepare("INSERT INTO work_item_verify_run_refs (id, item_id, binding_id, binding_revision, run_id, overall, archive_verified, created_at) VALUES (?, ?, 'seed-binding', 1, 'seed-run-' + ?, ?, 1, datetime('now'))").run(rid, item, rid, overall);
ins('ref-fail', out.failRun, 'FAIL'); ins('ref-pass', out.passRun, 'PASS'); ins('ref-agree', out.agreeRun, 'PASS');
db.close();
console.log('SEEDED ' + JSON.stringify(out));
`;

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
let child = null, log = '';
try {
  const data = join(OUT, 'data'), home = join(OUT, 'home');
  for (const d of [data, home, join(OUT, 'ext')]) mkdirSync(d, { recursive: true });
  const env = { PATH: process.env.PATH, HOME: home, DATA_DIR: data, NODE_ENV: 'test', ADMIN_TOKEN, REDIS_URL: '', MCP_GATEWAY: 'on', WM_CONTROL_PORT: '0', IDENTITY_SEAM_ROOT: ROOT, IDENTITY_FAKE_ADMIN_GRANT: 'admin', WM_EXTENSIONS_DIR: join(OUT, 'ext'), MARKET_PUBLIC_URL: 'http://market.synthetic.invalid' };
  const seeded = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', SEED], { env, encoding: 'utf8' });
  const m = /SEEDED (.*)/.exec(seeded.stdout);
  if (!m) throw new Error(`造数据失败：${seeded.stderr.slice(-800)}`);
  const S = JSON.parse(m[1]);
  const port = await freePort();
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', PRELOAD, 'src/index.ts'], { cwd: join(ROOT, 'server'), env: { ...env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => { log += String(d); }); child.stderr.on('data', (d) => { log += String(d); });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0, ok = false; !ok; i++) {
    if (i > 200 || child.exitCode !== null) throw new Error(`实例没起来：${log.slice(-800)}`);
    try { ok = (await fetch(`${base}/api/health`)).status === 200; } catch { /* 还没起来 */ }
    if (!ok) await new Promise((r) => setTimeout(r, 200));
  }
  const call = async (method, path, headers, body) => {
    const r = await fetch(base + path, { method, headers: { ...headers, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
    let json = null; try { json = await r.json(); } catch { /* 不是 JSON */ }
    return { status: r.status, body: json };
  };
  const ALPHA = { 'sec-fetch-site': 'same-origin', cookie: `session_id=${SESSIONS.alpha}` };
  const decide = (id, body) => call('POST', `/api/work-items/${id}/decision`, ALPHA, body);
  const db = () => new DatabaseSync(join(data, 'workbench-market.db'), { readOnly: true });
  const state = (id) => { const c = db(); try { return c.prepare('SELECT state FROM work_items WHERE id = ?').get(id)?.state; } finally { c.close(); } };
  const lastDetail = (id) => { const c = db(); try { return JSON.parse(c.prepare("SELECT detail FROM work_item_log WHERE item_id = ? AND fact IN ('verify','return') ORDER BY seq DESC LIMIT 1").get(id)?.detail ?? '{}'); } finally { c.close(); } };

  await call('GET', '/api/attention', ALPHA);

  // 一、机器 FAIL + 人验收
  {
    const r0 = await decide(S.failRun, { answer: 'verify' });
    check(r0.status === 400 && r0.body?.result?.error === 'reason_required' && r0.body?.result?.why === 'machine_verdict_disagrees' && state(S.failRun) === 'ready', '机器 FAIL + 人验收不带理由：400 reason_required，事项不动', show(r0));
    const r1 = await decide(S.failRun, { answer: 'verify', reason: '机器判 FAIL 但我核对过交付物，问题已线下修掉' });
    check(r1.status === 200 && state(S.failRun) === 'done', '带理由验收：done', show(r1));
    const d = lastDetail(S.failRun);
    check(d.override === true && typeof d.reason === 'string' && d.reason.includes('线下修掉'), '日志 detail 带 override:true 与理由', show(d));
  }
  // 二、机器 PASS + 人打回
  {
    const r0 = await decide(S.passRun, { answer: 'return' });
    check(r0.status === 400 && r0.body?.result?.error === 'reason_required' && r0.body?.result?.why === 'machine_verdict_disagrees' && state(S.passRun) === 'ready', '机器 PASS + 人打回不带理由：400', show(r0));
    const r1 = await decide(S.passRun, { answer: 'return', reason: '虽然机器过了，验收发现边界用例没盖住' });
    check(r1.status === 200 && state(S.passRun) === 'progress', '带理由打回：progress', show(r1));
    const d = lastDetail(S.passRun);
    check(d.override === true && typeof d.reason === 'string', '打回 detail 带 override:true 与理由', show(d));
  }
  // 三、机器 PASS + 人验收（一致）
  {
    const r = await decide(S.agreeRun, { answer: 'verify' });
    check(r.status === 200 && state(S.agreeRun) === 'done', '机器 PASS + 人验收（一致）：不需要理由', show(r));
    check(lastDetail(S.agreeRun).override === undefined, '一致时不标 override', show(lastDetail(S.agreeRun)));
  }
  // 四、没有 run 引用
  {
    const r = await decide(S.noRun, { answer: 'verify' });
    check(r.status === 200 && state(S.noRun) === 'done' && lastDetail(S.noRun).override === undefined, '没有核过的 run：不强迫理由、不标 override', show(r));
  }
  // 五、理由截断
  {
    const long = 'x'.repeat(800);
    const s0 = state(S.longReason);
    const r = await decide(S.longReason, { answer: 'verify', reason: long });
    check(r.status === 200 && s0 === 'ready', '长理由验收照常通过', show(r));
    check((lastDetail(S.longReason).reason ?? '').length === 500, '理由截到 500 字', String((lastDetail(S.longReason).reason ?? '').length));
  }
  // 六、PASS 的事项打回路径也要 override（passReturn 专门留给打回，避免和三共用一件）
  {
    const r = await decide(S.passReturn, { answer: 'verify', reason: '顺手验收' });
    check(r.status === 200 && state(S.passReturn) === 'done', 'passReturn 验收 done（对照件）', show(r));
  }
  console.log(`work-item-override-test: ${pass} passed / ${fail} failed`);
  // 退出码先记下、子进程在 finally 里停干净再退：try 里直接 process.exit 会跳过 finally，起的服务端成了孤儿（本机每跑一次漏一个）
  process.exitCode = fail === 0 ? 0 : 1;
} finally {
  if (child) child.kill('SIGKILL');
  try { rmSync(OUT, { recursive: true, force: true }); } catch { /* 清理失败不挡退出码 */ }
}
process.exit(process.exitCode ?? 0);
