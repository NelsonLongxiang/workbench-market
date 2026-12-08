#!/usr/bin/env node
/**
 * #941 第 2a 步：目标验收绑定数据结构与只读接口 GET /api/work-items/:id/verify 隔离集成测试。
 * 验证：401 匿名、403 跨站、400 非法 id、404 越权隐藏存在性、200 合法读取（private/no-store）、
 * 数据库 provenance 触发器护栏、非作者确认读时校验（自审/缺确认/撤销/摘要失配均降级 unverified）、
 * 有界 run 引用（上限 10、不含报告正文或本机路径）及事项状态零写回、零 CLI 执行。
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from './owned-script-fixture.mjs';
import { freePort } from './lib/free-port.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tmpRoot = resolve(root, 'tmp');
mkdirSync(tmpRoot, { recursive: true });
const tmp = mkdtempSync(join(tmpRoot, 'work-item-verify-read-'));
const data = join(tmp, 'data');
const ext = join(tmp, 'ext');
mkdirSync(data, { recursive: true });
mkdirSync(ext, { recursive: true });

const cliSentinel = join(tmp, 'must-not-be-invoked-cli.cjs');
const cliMarker = join(tmp, 'cli-was-invoked.marker');
writeFileSync(cliSentinel, `#!/usr/bin/env node\nrequire('node:fs').writeFileSync(${JSON.stringify(cliMarker)}, 'invoked');\nprocess.exit(0);\n`, 'utf8');
chmodSync(cliSentinel, 0o755);

const env = {
  PATH: process.env.PATH,
  DATA_DIR: data,
  NODE_ENV: 'test',
  MCP_GATEWAY: 'on',
  ADMIN_TOKEN: 'verify-read-synthetic-admin',
  WM_CONTROL_PORT: '0',
  WM_EXTENSIONS_DIR: ext,
  IDENTITY_FAKE_ADMIN_GRANT: 'admin',
  IDENTITY_SEAM_ROOT: root,
  WM_KNOWLEDGE_SYNC_MINUTES: '0',
  WM_YGL_CLI: cliSentinel,
  // 分片 2c-2：采用要看记下的确认人现在还算确认人（启用的人 + 在名单里）；名单里只有 alpha
  WM_WORK_ITEM_VERIFY_CONFIRMERS: 'user:alpha',
};

const headers = (session) => ({ 'sec-fetch-site': 'same-origin', cookie: 'session_id=' + session });

const until = async (fn, message, ms = 20000) => {
  const end = Date.now() + ms;
  do {
    const result = await fn();
    if (result) return result;
    await delay(50);
  } while (Date.now() < end);
  assert.fail(message);
};

let child;
let base;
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
  base = 'http://127.0.0.1:' + port;
  const preload = pathToFileURL(join(root, 'scripts/identity-fake-preload.mjs')).href;
  child = spawn(process.execPath, ['--import', preload, 'src/index.ts'], {
    cwd: join(root, 'server'),
    env: { ...env, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { log += chunk; });
  await until(async () => {
    if (child.exitCode !== null || child.signalCode !== null) throw Error('fixture exited before health');
    try { return (await fetch(base + '/api/health', { signal: AbortSignal.timeout(1000) })).ok; } catch { return false; }
  }, 'fixture health timeout', 20000);
}

async function call(path, session, body, extraHeaders = {}) {
  const hdrs = { ...(session ? headers(session) : {}), ...extraHeaders, ...(body ? { 'content-type': 'application/json' } : {}) };
  const r = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: hdrs,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(4000),
  });
  return { status: r.status, headers: r.headers, body: await r.json().catch(() => ({})) };
}

try {
  await boot();
  const seed = await call('/api/bindings', SESSIONS.alpha, {
    target_type: 'sop',
    target_slug: 'task-center',
    agent_node: 'dsh/canvas/team-a',
    direction: 'notify',
    mode: 'read',
    notify_url: 'http://127.0.0.1:1',
  }, { 'x-admin-token': env.ADMIN_TOKEN });
  assert.equal(seed.status, 201, JSON.stringify(seed.body));

  const arranged = await call('/api/work-items', SESSIONS.alpha, {
    title: '合成目标验收测试事项',
    intent: '验证目标绑定数据结构与只读接口',
    deliverable: '一份只读绑定视图',
    team: 'dsh/canvas/team-a',
    idempotency_key: 'verify-read-item-1',
  });
  assert.equal(arranged.status, 201, JSON.stringify(arranged.body));
  const id = arranged.body.item_id;

  // 1. 权限与边界检查
  assert.equal((await call(`/api/work-items/${id}/verify`, null)).status, 401, '匿名读取应返回 401');
  assert.equal((await call(`/api/work-items/${id}/verify`, SESSIONS.alpha, null, { 'sec-fetch-site': 'cross-site' })).status, 403, '跨站读取应返回 403');
  assert.equal((await call('/api/work-items/bad!id/verify', SESSIONS.alpha)).status, 400, '非法事项 id 应返回 400');
  assert.equal((await call(`/api/work-items/${id}/verify`, SESSIONS.beta)).status, 404, '无权查看者应返回 404 隐藏存在性');
  assert.equal((await call('/api/work-items/wi_does_not_exist/verify', SESSIONS.alpha)).status, 404, '不存在事项应返回 404');

  const empty = await call(`/api/work-items/${id}/verify`, SESSIONS.alpha);
  assert.equal(empty.status, 200);
  assert.equal(empty.headers.get('cache-control'), 'private, no-store');
  assert.match(empty.headers.get('vary') || '', /Cookie/i);
  assert.match(empty.headers.get('vary') || '', /X-Admin-Token/i);
  assert.equal(empty.body.item_id, id);
  assert.equal(empty.body.execution_enabled, false);
  assert.equal(empty.body.machine_state, 'not_configured');
  assert.equal(empty.body.goal.status, 'not_submitted');
  assert.equal(empty.body.active_binding, null);
  assert.equal(empty.body.latest_binding, null);
  assert.equal(empty.body.latest_manifest, null);
  assert.equal(empty.body.manifest_count, 0);
  assert.deepEqual(empty.body.runs, []);
  // 分片 2c-1/3a：actions 按看的人判，和写入口同一个判法。建立人事项尚非 ready（freeze_manifest=false）、既不是承接团队负责人也不是确认人；run 仍属分片 3b。
  assert.deepEqual(empty.body.actions, { submit_spec: false, confirm_spec: false, freeze_manifest: false, run_verify: false });

  // 管理层可读同一事项
  const adminRead = await call(`/api/work-items/${id}/verify`, null, null, { 'x-admin-token': env.ADMIN_TOKEN });
  assert.equal(adminRead.status, 200);
  assert.equal(adminRead.body.item_id, id);

  // 2. 数据库触发器与只读读面不变量验证
  const db = new DatabaseSync(join(data, 'workbench-market.db'));
  try {
    const goalDigest = '1'.repeat(64);
    const specDigest = '2'.repeat(64);
    const now = '2026-12-04T02:00:00Z';

    // 2a. 目标冻结材料读取
    db.prepare('INSERT INTO work_item_verify_submissions (item_id, task_id, payload_sha256, material_id, attempts, next_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, 1, goalDigest, 'mat_aabbccddeeff', 1, null);
    const afterGoal = await call(`/api/work-items/${id}/verify`, SESSIONS.alpha);
    assert.equal(afterGoal.body.goal.status, 'frozen');
    assert.equal(afterGoal.body.goal.material_id, 'mat_aabbccddeeff');
    assert.equal(afterGoal.body.machine_state, 'awaiting_spec');

    // 2b. DB 触发器与唯一活跃索引护栏：
    //   - INSERT 触发器：禁止 provenance_verified = 0 直接标 active
    assert.throws(() => {
      db.prepare(`INSERT INTO work_item_verify_spec_bindings
        (id, item_id, revision, status, provenance_verified, goal_payload_sha256, material_id, spec_id, spec_version, spec_digest, submitted_by, author_principal, created_at, updated_at)
        VALUES (?, ?, ?, 'active', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run('bind_illegal', id, 1, goalDigest, 'mat_aabbccddeeff', 'spec_demo', 1, specDigest, 'user:lead-1', 'user:author-1', now, now);
    }, /provenance_verified = 1/, 'DB INSERT 触发器必须阻止未核来源直接成为 active');

    //   - UPDATE 触发器：禁止将 provenance_verified = 0 的 checking 行直接更新为 active
    db.prepare(`INSERT INTO work_item_verify_spec_bindings
      (id, item_id, revision, status, provenance_verified, goal_payload_sha256, material_id, spec_id, spec_version, spec_digest, submitted_by, author_principal, created_at, updated_at)
      VALUES (?, ?, ?, 'checking', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run('bind_checking_unverified', id, 99, goalDigest, 'mat_aabbccddeeff', 'spec_demo', 1, specDigest, 'user:lead-1', 'user:author-1', now, now);
    assert.throws(() => {
      db.prepare(`UPDATE work_item_verify_spec_bindings SET status = 'active' WHERE id = ?`)
        .run('bind_checking_unverified');
    }, /provenance_verified = 1/, 'DB UPDATE 触发器必须阻止未核来源更新为 active');
    db.prepare('DELETE FROM work_item_verify_spec_bindings WHERE id = ?').run('bind_checking_unverified');

    // 2c. provenance_verified = 1 但缺确认记录：读面降级 unverified，不暴露 active_binding
    db.prepare(`INSERT INTO work_item_verify_spec_bindings
      (id, item_id, revision, status, provenance_verified, goal_payload_sha256, material_id, namespace_ref, spec_id, spec_version, spec_digest, trace_digest, submitted_by, author_principal, author_team, created_at, updated_at)
      VALUES (?, ?, ?, 'active', 1, ?, ?, 'default', ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run('bind_r1', id, 1, goalDigest, 'mat_aabbccddeeff', 'spec_demo', 1, specDigest, '3'.repeat(64), 'user:lead-1', 'user:author-1', 'dsh/canvas/team-a', now, now);

    //   - 唯一部分索引 idx_wi_verify_spec_active：同一事项禁止同时存在第二条 active 绑定
    assert.throws(() => {
      db.prepare(`INSERT INTO work_item_verify_spec_bindings
        (id, item_id, revision, status, provenance_verified, goal_payload_sha256, material_id, spec_id, spec_version, spec_digest, submitted_by, author_principal, created_at, updated_at)
        VALUES (?, ?, ?, 'active', 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run('bind_r2_dup_active', id, 2, goalDigest, 'mat_aabbccddeeff', 'spec_demo', 2, specDigest, 'user:lead-1', 'user:author-1', now, now);
    }, /UNIQUE constraint failed/, '唯一部分索引必须阻止同一事项并存两条 active 绑定');

    const noConfirm = await call(`/api/work-items/${id}/verify`, SESSIONS.alpha);
    assert.equal(noConfirm.body.active_binding, null, '无确认记录不得视为有效 active_binding');
    assert.equal(noConfirm.body.latest_binding?.id, 'bind_r1');
    assert.equal(noConfirm.body.machine_state, 'unverified');

    // 2d. 自审确认（confirmed_by === author_principal）：读面同样拒绝视为 active
    db.prepare(`INSERT INTO work_item_verify_spec_confirmations
      (binding_id, item_id, revision, goal_payload_sha256, spec_digest, confirmed_by, author_principal, auth_basis, confirmed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'owner', ?)`)
      .run('bind_r1', id, 1, goalDigest, specDigest, 'user:author-1', 'user:author-1', now);
    const selfConfirm = await call(`/api/work-items/${id}/verify`, SESSIONS.alpha);
    assert.equal(selfConfirm.body.active_binding, null, '自审确认不得生效');
    assert.equal(selfConfirm.body.machine_state, 'unverified');

    // 2d-2. 摘要失配（confirmation.spec_digest !== binding.spec_digest）：即使非作者确认也不得生效
    db.prepare('UPDATE work_item_verify_spec_confirmations SET confirmed_by = ?, spec_digest = ? WHERE binding_id = ? AND revision = 1')
      .run('user:reviewer-2', '9'.repeat(64), 'bind_r1');
    const digestMismatch = await call(`/api/work-items/${id}/verify`, SESSIONS.alpha);
    assert.equal(digestMismatch.body.active_binding, null, 'spec_digest 失配不得视为有效 active_binding');
    assert.equal(digestMismatch.body.machine_state, 'unverified');

    // 2d-3. 已撤销确认（revoked_at 非空）：即使非作者且摘要匹配也不得生效，并透出 revoked=true
    db.prepare('UPDATE work_item_verify_spec_confirmations SET spec_digest = ?, revoked_at = ? WHERE binding_id = ? AND revision = 1')
      .run(specDigest, '2026-12-04T02:01:00Z', 'bind_r1');
    const revokedConfirm = await call(`/api/work-items/${id}/verify`, SESSIONS.alpha);
    assert.equal(revokedConfirm.body.active_binding, null, '已撤销确认不得视为有效 active_binding');
    assert.equal(revokedConfirm.body.latest_binding?.confirmation?.revoked, true, '撤销标记应透出给只读视图');
    assert.equal(revokedConfirm.body.machine_state, 'unverified');

    // 2e. 恢复为有效非作者确认 + 12 条 run 引用（验证上限 10 与严格字段白名单）
    db.prepare("UPDATE work_item_verify_spec_confirmations SET confirmed_by = ?, spec_digest = ?, revoked_at = '' WHERE binding_id = ? AND revision = 1")
      .run('user:reviewer-2', specDigest, 'bind_r1');
    for (let i = 1; i <= 12; i++) {
      const idx = String(i).padStart(2, '0');
      db.prepare(`INSERT INTO work_item_verify_run_refs
        (id, item_id, binding_id, binding_revision, manifest_revision, manifest_digest, run_id, overall, failed_count, archive_sha256, archive_verified, policy_priority, adoption_status, created_at)
        VALUES (?, ?, 'bind_r1', 1, 1, ?, ?, ?, ?, ?, 1, 'P2', 'evidence_only', ?)`)
        .run(`rr_${idx}`, id, '4'.repeat(64), `run_${idx}`, i === 12 ? 'PASS' : 'FAIL', i === 12 ? 0 : 1, '5'.repeat(64), `2026-12-04T02:${idx}:00Z`);
    }

    // 2e-1. 确认人 reviewer-2 不是启用的人、也不在确认人名单里：确认记录再完整，读面也不采用（停止采用，记录保留）
    const notCurrent = await call(`/api/work-items/${id}/verify`, SESSIONS.alpha);
    assert.equal(notCurrent.status, 200);
    assert.equal(notCurrent.body.active_binding, null, '确认人已不作数：不得采用');
    assert.equal(notCurrent.body.machine_state, 'unverified');
    assert.equal(db.prepare('SELECT confirmed_by FROM work_item_verify_spec_confirmations WHERE binding_id = ?').get('bind_r1').confirmed_by, 'user:reviewer-2', '确认记录保留');
    // 2e-2. 换成名单里、启用的 alpha 确认（alpha 不是作者）：采用
    db.prepare('UPDATE work_item_verify_spec_confirmations SET confirmed_by = ? WHERE binding_id = ? AND revision = 1').run('user:alpha', 'bind_r1');
    const active = await call(`/api/work-items/${id}/verify`, SESSIONS.alpha);
    assert.equal(active.status, 200);
    assert.equal(active.body.machine_state, 'active');
    assert.equal(active.body.active_binding?.id, 'bind_r1');
    assert.equal(active.body.active_binding?.confirmation?.confirmed_by, 'user:alpha');
    assert.equal(active.body.binding_count, 1);
    assert.equal(active.body.runs.length, 10, 'run 引用应限制在 10 条以内');
    assert.equal(active.body.runs[0].run_id, 'run_12', '最新 run 排最前');
    assert.equal(active.body.runs[0].overall, 'PASS');
    assert.equal('report_body' in active.body.runs[0], false);
    assert.equal('path' in active.body.runs[0], false);

    // 2f. 修订号失配（binding 升为 revision=2，确认行仍停在 revision=1）：
    //     确认查询必须按 (binding_id, revision) 精确匹配，不透出旧修订确认且降级 unverified
    db.prepare('UPDATE work_item_verify_spec_bindings SET revision = 2 WHERE id = ?').run('bind_r1');
    const revMismatch = await call(`/api/work-items/${id}/verify`, SESSIONS.alpha);
    assert.equal(revMismatch.status, 200);
    assert.equal(revMismatch.body.active_binding, null, '旧修订确认不得使新修订生效');
    assert.equal(revMismatch.body.latest_binding?.confirmation, null, '确认查询必须按 revision 过滤，不得返回旧修订确认');
    assert.equal(revMismatch.body.machine_state, 'unverified');
    db.prepare('UPDATE work_item_verify_spec_bindings SET revision = 1 WHERE id = ?').run('bind_r1');

    // 确认只读读面不会改写事项状态（不产生 verify 事实）且全程零 CLI 调用
    const detail = await call(`/api/work-items/${id}`, SESSIONS.alpha);
    assert.equal(detail.body.item.state, 'held', '只读绑定视图不得改变事项状态');
    assert.equal(existsSync(cliMarker), false, '只读接口绝不得触发 WM_YGL_CLI');
  } finally {
    db.close();
  }

  console.log('work-item-verify-read-test: PASS（鉴权401/403/400/404、private/no-store、DB INSERT/UPDATE 触发器与唯一索引、自审/撤销/摘要失配降级、有界run引用、零写回、零CLI执行）');
} catch (error) {
  console.error(log.split('\n').slice(-24).join('\n'));
  throw error;
} finally {
  await stop();
  rmSync(tmp, { recursive: true, force: true });
}
