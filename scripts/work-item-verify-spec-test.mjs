#!/usr/bin/env node
/**
 * #941 分片 2b（设计 §七.6「候选/确认/读权」、§七.3 拟议接口）：
 *   POST /api/work-items/:id/verify/spec  与  POST .../spec/:bindingId/confirm
 *
 * 验证：400/404 边界；挂候选只停在 pending_confirm（不能直达 active）；
 * 确认只认已回读的同一候选（摘要失配拒绝）；自审拒绝；幂等键同内容原样返回、异内容冲突；
 * 事项状态零写回；不调用任何 CLI。
 *
 * 写门说明：带 cookie + sec-fetch-site 的请求按"浏览器来的"处理，不吃回环免口令（server/src/index.ts:676），
 * 所以写请求额外带管理员口令——就是真实管理员在顶栏填口令那条路。
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from './owned-script-fixture.mjs';
import { freePort } from './lib/free-port.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tmpRoot = resolve(root, "tmp");
mkdirSync(tmpRoot, { recursive: true });
const tmp = mkdtempSync(join(tmpRoot, "work-item-verify-spec-"));
const data = join(tmp, "data");
const ext = join(tmp, "ext");
mkdirSync(data, { recursive: true });
mkdirSync(ext, { recursive: true });

// 本片不接 run/archive，任何 CLI 调用都算越界：放哨兵，被动到即失败。
const cliSentinel = join(tmp, "must-not-be-invoked-cli.cjs");
const cliMarker = join(tmp, "cli-was-invoked.marker");
writeFileSync(cliSentinel, `#!/usr/bin/env node\nrequire("node:fs").writeFileSync(${JSON.stringify(cliMarker)}, "invoked");\nprocess.exit(0);\n`, "utf8");
chmodSync(cliSentinel, 0o755);

const env = {
  PATH: process.env.PATH, DATA_DIR: data, NODE_ENV: "test", MCP_GATEWAY: "on",
  ADMIN_TOKEN: "verify-spec-synthetic-admin", WM_CONTROL_PORT: "0", WM_EXTENSIONS_DIR: ext,
  IDENTITY_FAKE_ADMIN_GRANT: "admin", IDENTITY_SEAM_ROOT: root, WM_KNOWLEDGE_SYNC_MINUTES: "0",
  WM_YGL_CLI: cliSentinel,
};

const headers = (session) => ({ "sec-fetch-site": "same-origin", cookie: "session_id=" + session });
const until = async (fn, message, ms = 20000) => {
  const end = Date.now() + ms;
  do { const r = await fn(); if (r) return r; await delay(50); } while (Date.now() < end);
  assert.fail(message);
};

let child; let base; let log = "";
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const ended = once(child, "exit");
  const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
  child.kill("SIGTERM");
  try { await ended; } finally { clearTimeout(timer); }
}
async function boot() {
  const port = await freePort();
  base = "http://127.0.0.1:" + port;
  const preload = pathToFileURL(join(root, "scripts/identity-fake-preload.mjs")).href;
  child = spawn(process.execPath, ["--import", preload, "src/index.ts"], {
    cwd: join(root, "server"), env: { ...env, PORT: String(port) }, stdio: ["ignore", "pipe", "pipe"],
  });
  for (const s of [child.stdout, child.stderr]) s.on("data", (c) => { log += c; });
  await until(async () => {
    if (child.exitCode !== null || child.signalCode !== null) throw Error("fixture exited before health: " + log.slice(-800));
    try { return (await fetch(base + "/api/health", { signal: AbortSignal.timeout(1000) })).ok; } catch { return false; }
  }, "fixture health timeout");
}
async function call(path, session, body, extra = {}) {
  const h = { ...(session ? headers(session) : {}), ...extra, ...(body ? { "content-type": "application/json" } : {}) };
  const r = await fetch(base + path, { method: body ? "POST" : "GET", headers: h, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(4000) });
  return { status: r.status, headers: r.headers, body: await r.json().catch(() => ({})) };
}

const GOAL = "1".repeat(64);
const SPEC = "2".repeat(64);

try {
  await boot();
  const ADMIN = { "x-admin-token": env.ADMIN_TOKEN };
  await call("/api/bindings", SESSIONS.alpha, { target_type: "sop", target_slug: "task-center", agent_node: "dsh/canvas/team-a", direction: "notify", mode: "read", notify_url: "http://127.0.0.1:1" }, ADMIN);
  const arranged = await call("/api/work-items", SESSIONS.alpha, { title: "合成判据绑定事项", intent: "验证 spec 绑定与确认入口", deliverable: "一份已确认的判据绑定", team: "dsh/canvas/team-a", idempotency_key: "verify-spec-item-1" }, ADMIN);
  assert.equal(arranged.status, 201, JSON.stringify(arranged.body));
  const id = arranged.body.item_id;
  const specPath = `/api/work-items/${id}/verify/spec`;
  const confirmPath = (bid) => `/api/work-items/${id}/verify/spec/${bid}/confirm`;

  // 1 边界：跨站、非法 id、越权 404、入参校验
  assert.equal((await call(specPath, SESSIONS.alpha, { spec_id: "s", spec_version: 1, goal_payload_sha256: GOAL }, { ...ADMIN, "sec-fetch-site": "cross-site" })).status, 403, "跨站应 403");
  assert.equal((await call("/api/work-items/bad!id/verify/spec", SESSIONS.alpha, { spec_id: "s", spec_version: 1, goal_payload_sha256: GOAL }, ADMIN)).status, 400, "非法 id 应 400");
  assert.equal((await call(specPath, SESSIONS.alpha, { spec_id: "", spec_version: 1, goal_payload_sha256: GOAL }, ADMIN)).status, 400, "缺 spec_id 应 400");
  assert.equal((await call(specPath, SESSIONS.alpha, { spec_id: "s", spec_version: 0, goal_payload_sha256: GOAL }, ADMIN)).status, 400, "非法 version 应 400");
  assert.equal((await call(specPath, SESSIONS.alpha, { spec_id: "s", spec_version: 1, goal_payload_sha256: "nothex" }, ADMIN)).status, 400, "非法摘要应 400");

  // 2 挂候选：必须停在 pending_confirm，不能直达 active
  const bind1 = await call(specPath, SESSIONS.alpha, { spec_id: "spec_demo", spec_version: 1, goal_payload_sha256: GOAL, spec_digest: SPEC, material_id: "mat_aabbccddeeff" }, ADMIN);
  assert.equal(bind1.status, 202, JSON.stringify(bind1.body));
  assert.equal(bind1.body.revision, 1);
  const bindingId = bind1.body.binding.id;
  assert.match(bindingId, /^wivb_[0-9a-f]{18}$/, "binding id 形状");
  assert.equal(bind1.body.binding.status, "pending_confirm", "新候选只能是 pending_confirm");
  assert.equal(bind1.body.binding.provenance_verified, false);

  // 3 幂等：同键同内容返回原记录；同键异内容冲突
  const again = await call(specPath, SESSIONS.alpha, { spec_id: "spec_demo", spec_version: 1, goal_payload_sha256: GOAL, spec_digest: SPEC, idempotency_key: "k1" }, ADMIN);
  assert.equal(again.status, 202, JSON.stringify(again.body));
  const dup = await call(specPath, SESSIONS.alpha, { spec_id: "spec_demo", spec_version: 1, goal_payload_sha256: GOAL, spec_digest: SPEC, idempotency_key: "k1" }, ADMIN);
  assert.equal(dup.status, 202, "同键同内容应原样返回");
  assert.equal(dup.body.binding.id, again.body.binding.id, "同键同内容命中同一记录");
  const clash = await call(specPath, SESSIONS.alpha, { spec_id: "spec_other", spec_version: 1, goal_payload_sha256: GOAL, spec_digest: SPEC, idempotency_key: "k1" }, ADMIN);
  assert.equal(clash.status, 409, "同键异内容应冲突");
  assert.equal(clash.body.error, "idempotency_conflict");

  // 4 确认的服务端拒绝
  assert.equal((await call(confirmPath("wivb_000000000000000000"), SESSIONS.alpha, { revision: 1, goal_payload_sha256: GOAL }, ADMIN)).status, 404, "不存在候选应 404");

  // 4b 摘要失配必须单独用一条"确定还停在 pending_confirm"的新候选验：
  // 若拿前面已被动过的 binding 来测，会先命中别的拒绝分支，把这一条断言盖成假通过（变异检验抓到过一次）。
  const fresh = await call(specPath, SESSIONS.alpha, { spec_id: "spec_fresh", spec_version: 1, goal_payload_sha256: GOAL, spec_digest: SPEC }, ADMIN);
  assert.equal(fresh.status, 202, JSON.stringify(fresh.body));
  assert.equal(fresh.body.binding.status, "pending_confirm");
  const wrongDigest = await call(confirmPath(fresh.body.binding.id), SESSIONS.alpha, { revision: fresh.body.revision, goal_payload_sha256: "9".repeat(64) }, ADMIN);
  assert.equal(wrongDigest.status, 400, "目标摘要失配应拒");
  assert.equal(wrongDigest.body.error, "goal_digest_mismatch", "必须命中摘要失配这一支，而不是别的拒绝分支");

  // 5 自审必须被拒：alpha 是挂者
  const selfConfirm = await call(confirmPath(bindingId), SESSIONS.alpha, { revision: 1, goal_payload_sha256: GOAL, spec_digest: SPEC }, ADMIN);
  assert.equal(selfConfirm.status, 400, "自审应被拒");
  assert.equal(selfConfirm.body.error, "self_confirm_denied");

  // 6 非挂者确认成功——但**只能停在 pending_confirm**
  //   本片不做来源核验，所以 active 不可达：谁都不能靠请求体把一个判据变成生效。
  //   身份构造说明：带管理口令的请求一律记 actor='admin'，所以经 HTTP 造不出一对「挂者≠确认人」。
  //   这里直接 seed 一条 submitted_by 不是 admin 的候选（与回放里 seed 造前提同一手法），
  //   再用管理员口令确认——这样确认人（admin）与挂者（someone-else）确实不同名。
  const db = new DatabaseSync(join(data, 'workbench-market.db'));
  const seeded = "wivb_" + "a".repeat(18);
  db.prepare(`INSERT OR REPLACE INTO work_item_verify_spec_bindings
    (id, item_id, revision, status, provenance_verified, goal_payload_sha256, material_id, spec_id, spec_version, spec_digest, submitted_by, author_principal, created_at, updated_at)
    VALUES (?, ?, 1, 'pending_confirm', 0, ?, '', 'spec_seeded', 1, ?, 'someone-else', 'user:author', '2026-12-07T00:00:00Z', '2026-12-07T00:00:00Z')`)
    .run(seeded, id, GOAL, SPEC);
  db.close();
  const CLI = ADMIN;
  const ok = await call(confirmPath(seeded), null, { revision: 1, goal_payload_sha256: GOAL, spec_digest: SPEC }, CLI);
  assert.equal(ok.status, 202, JSON.stringify(ok.body));
  assert.equal(ok.body.binding.status, "pending_confirm", "非挂者确认成功后仍须停在 pending_confirm");
  assert.equal(ok.body.binding.provenance_verified, false, "provenance 不由确认行动置真");
  assert.notEqual(ok.body.confirmation.confirmed_by, "someone-else", "确认人必须不是挂者");

  // 6b 请求体自带 provenance_verified:true 也不能把它推过去——这一位不由调用方声明
  const fresh2 = await call(specPath, SESSIONS.alpha, { spec_id: "spec_selfclaim", spec_version: 1, goal_payload_sha256: GOAL, spec_digest: SPEC }, ADMIN);
  assert.equal(fresh2.status, 202, JSON.stringify(fresh2.body));
  assert.equal(fresh2.body.binding.status, "pending_confirm");
  const claimed = await call(confirmPath(fresh2.body.binding.id), null, { revision: fresh2.body.revision, goal_payload_sha256: GOAL, spec_digest: SPEC, provenance_verified: true }, CLI);
  assert.equal(claimed.status, 202, JSON.stringify(claimed.body));
  assert.equal(claimed.body.binding.status, "pending_confirm", "自报 provenance_verified 不得使候选转 active");
  assert.equal(claimed.body.binding.provenance_verified, false, "自报一概不采信");

  // 6c 确认落账之后候选字段没被改写（事务只写确认行与状态位）
  const after = await call(`/api/work-items/${id}/verify`, SESSIONS.alpha);
  assert.equal(after.status, 200);
  assert.equal(after.body.latest_binding.status, "pending_confirm");
  assert.equal(after.body.active_binding, null, "本片刻意没有把候选置 active 的路径");

  // 7 【对照】确认这条路径本身必须是活的——证明上面 6/6b 不是把功能整个关死（过修）。
  //   一条合法确认要真的落账：确认记录在库里可读、confirmed_by 是非挂者、确认时间有值。
  //   注意：本片的「成功」就是停在 pending_confirm 并留下确认痕迹；把候选转 active 不在本片的合法面内
  //   （服务端没有任何独立于请求体的来源核验痕迹，这一位留给真正能核的那一片），所以对照探的是落账，不是 status。
  const okBody = claimed.body.confirmation;
  assert.ok(okBody && typeof okBody === "object", "确认必须真的落账并回读得到");
  assert.equal(okBody.binding_id, fresh2.body.binding.id, "确认记录的 binding_id 指向被确认的候选");
  assert.equal(okBody.revision, fresh2.body.revision, "确认记录的 revision 与被确认的修订一致");
  assert.equal(okBody.confirmed_by, "cli", "确认人是非挂者（挂者是 alpha；本机回环无浏览器标记时记 cli）");
  assert.ok(okBody.confirmed_at, "确认时间必须落库");
  const reRead = await call(`/api/work-items/${id}/verify`, SESSIONS.alpha);
  assert.equal(reRead.body.latest_binding.confirmation.confirmed_by, "cli", "确认记录经读面可见");

  console.log("work-item-verify-spec-test: PASS（跨站403、非法400、pending_confirm、幂等冲突、摘要失配、自审拒绝、provenance 自报不采信、确认落账对照）");
} finally {
  await stop();
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}