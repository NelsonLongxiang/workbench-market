#!/usr/bin/env node
// ci-suite: identity
/**
 * #266 D2a 内部逐台读授权账本、canRead/canIssue 纯函数与只增审计单测（纯隔离合成夹具，不触碰数据库、路由或现役实例）：
 *   1. 默认拒绝（无授权 false）与显式红线：D1/D1b `attributionOnly: true` 归属记录恒拒；
 *   2. 跨主体隔离（甲持授权、乙在 canRead 与 canIssue 均恒拒）与动作隔离（list / files / download 互不连带）；
 *   3. 状态机单向流转（draft → pending → active → revoked）与 0 宽限窗撤回/到期；
 *   4. 职责隔离（system_admin 禁止放行、两人制同时约束起草人与提交人、被授权人禁自批、credentialsSetBySystemAdmin 二次确认、180 天上限）；
 *   5. 非法/停用/非人/通配主体及实例 status 白名单（仅 active 允许，缺省/publishing/failed/deleting 一律 fail-closed）；
 *   6. 同名重建实例隔离（appId / appCreatedAt 原串比对不做时区归一）、read_epoch 递增与删台级联撤回（逐条落 revoked 状态 + 墓碑封禁旧实例）；
 *   7. canRead 与 canIssue 严格分离：targetReadActions 必填非空、读票仅限 list/files、下载票仅限 download、必须同时持底层读权；
 *   8. 只增审计事件完整、深冻结且零凭据/内容泄露。
 */
import assert from 'node:assert/strict';
import {
  APP_READ_GRANT_MAX_DAYS,
  AppReadGrantLedger,
  evaluateCanIssue,
  evaluateCanRead,
} from '../server/src/app-read-grants.ts';

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${name}: ${err?.stack ?? err}`);
  }
}

const T0 = new Date('2026-12-07T12:00:00.000Z');
const FUTURE_30D = '2027-01-06T12:00:00.000Z';
const ALICE = { id: 'user:alice', kind: 'person', status: 'active' };
const BOB = { id: 'user:bob', kind: 'person', status: 'active' };
const ADMIN_CREATOR = 'user:sysadmin-1';
const SUBMITTER_B = 'user:lead-submitter';
const OWNER_APPROVER = 'user:owner-1';
// 使用与 SQLite datetime('now') 一致的无时区原串，验证不经 Date.parse 归一化
const INST_V1 = { appId: 101, appCreatedAt: '2026-12-01 00:00:00', slug: 'ops-board', status: 'active' };
const INST_REBUILT_ID = { appId: 202, appCreatedAt: '2026-12-01 00:00:00', slug: 'ops-board', status: 'active' };
const INST_REBUILT_TS = { appId: 101, appCreatedAt: '2026-12-07 00:00:00', slug: 'ops-board', status: 'active' };
const INST_DIFFERENT_FORMAT_TS = { appId: 101, appCreatedAt: '2026-12-01T00:00:00.000Z', slug: 'ops-board', status: 'active' };

function grantActive(ledger, { principal = ALICE, instance = INST_V1, action = 'app-data.list', expiresAt = FUTURE_30D, now = T0 } = {}) {
  const d = ledger.draft({
    principal,
    instance,
    action,
    expiresAt,
    reason: 'business read needed',
    createdByPrincipal: ADMIN_CREATOR,
    now,
  });
  assert.equal(d.ok, true, `draft failed: ${JSON.stringify(d)}`);
  const s = ledger.submit(d.value.id, ADMIN_CREATOR, now);
  assert.equal(s.ok, true, `submit failed: ${JSON.stringify(s)}`);
  const a = ledger.approve({
    grantId: d.value.id,
    approverPrincipal: OWNER_APPROVER,
    approverRole: 'owner',
    now,
  });
  assert.equal(a.ok, true, `approve failed: ${JSON.stringify(a)}`);
  return a.value;
}

await test('1. 无授权默认拒绝（fail-closed）且记录只增 deny 审计', () => {
  const ledger = new AppReadGrantLedger();
  const r = evaluateCanRead({ ledger, principal: ALICE, instance: INST_V1, action: 'app-data.list', now: T0, requestId: 'req-1' });
  assert.equal(r.allowed, false);
  assert.equal(r.reason, 'no_matching_grant');
  assert.equal(r.grantId, null);
  assert.equal(r.auditEvent?.eventType, 'read.deny');
  assert.equal(r.auditEvent?.requestId, 'req-1');

  const i = evaluateCanIssue({ ledger, principal: ALICE, instance: INST_V1, issueAction: 'app-read-ticket.issue', targetReadActions: ['app-data.list'], now: T0, requestId: 'req-2' });
  assert.equal(i.allowed, false);
  assert.equal(i.reason, 'no_matching_grant');
  assert.equal(i.auditEvent?.eventType, 'ticket.issue_denied');
});

await test('2. 红线：D1/D1b attributionOnly=true 归属记录恒拒（即使账本中存在同名授权或 guard.allowed=true）', () => {
  const ledger = new AppReadGrantLedger();
  grantActive(ledger, { action: 'app-data.list' });
  grantActive(ledger, { action: 'app-read-ticket.issue' });

  const d1AttributionScope = Object.freeze({
    actor: { kind: 'principal', principal: 'user:alice', verified: true },
    target: { requestedSlug: 'ops-board', action: 'app-data.list', route: 'GET /api/apps/:slug/data', download: false, instance: { appId: 101, slug: 'ops-board', kind: 'app', status: 'active' } },
    guard: { mode: 'enforce', allowed: true, outcome: 'allow', via: 'admin', callerClass: null },
    attributionOnly: true,
  });

  const r = evaluateCanRead({ ledger, principal: ALICE, instance: INST_V1, action: 'app-data.list', evidence: d1AttributionScope, now: T0 });
  assert.equal(r.allowed, false);
  assert.equal(r.reason, 'attribution_only_not_grant');

  const i = evaluateCanIssue({ ledger, principal: ALICE, instance: INST_V1, issueAction: 'app-read-ticket.issue', targetReadActions: ['app-data.list'], evidence: [d1AttributionScope], now: T0 });
  assert.equal(i.allowed, false);
  assert.equal(i.reason, 'attribution_only_not_grant');
});

await test('3. 跨主体隔离（§10.5 G2）：甲持读/发行授权，乙在 canRead 与 canIssue 均必须被拒', () => {
  const ledger = new AppReadGrantLedger();
  grantActive(ledger, { principal: ALICE, action: 'app-data.list' });
  grantActive(ledger, { principal: ALICE, action: 'app-read-ticket.issue' });
  grantActive(ledger, { principal: ALICE, action: 'app-data.download' });
  grantActive(ledger, { principal: ALICE, action: 'app-dl-ticket.issue' });

  // 甲放行
  assert.equal(evaluateCanRead({ ledger, principal: ALICE, instance: INST_V1, action: 'app-data.list', now: T0 }).allowed, true);
  assert.equal(evaluateCanIssue({ ledger, principal: ALICE, instance: INST_V1, issueAction: 'app-read-ticket.issue', targetReadActions: ['app-data.list'], now: T0 }).allowed, true);
  assert.equal(evaluateCanIssue({ ledger, principal: ALICE, instance: INST_V1, issueAction: 'app-dl-ticket.issue', targetReadActions: ['app-data.download'], now: T0 }).allowed, true);

  // 乙（活跃规范人主体，但无授权）全部被拒
  const bobRead = evaluateCanRead({ ledger, principal: BOB, instance: INST_V1, action: 'app-data.list', now: T0 });
  assert.equal(bobRead.allowed, false);
  assert.equal(bobRead.reason, 'no_matching_grant');

  const bobIssueRead = evaluateCanIssue({ ledger, principal: BOB, instance: INST_V1, issueAction: 'app-read-ticket.issue', targetReadActions: ['app-data.list'], now: T0 });
  assert.equal(bobIssueRead.allowed, false);
  assert.equal(bobIssueRead.reason, 'no_matching_grant');

  const bobIssueDl = evaluateCanIssue({ ledger, principal: BOB, instance: INST_V1, issueAction: 'app-dl-ticket.issue', targetReadActions: ['app-data.download'], now: T0 });
  assert.equal(bobIssueDl.allowed, false);
  assert.equal(bobIssueDl.reason, 'no_matching_grant');
});

await test('4. 状态机单向流转：draft/pending 不生效，active 生效，revoke 0 宽限窗立即失效且不可复批', () => {
  const ledger = new AppReadGrantLedger();
  const d = ledger.draft({ principal: ALICE, instance: INST_V1, action: 'app-data.list', expiresAt: FUTURE_30D, reason: 'r', createdByPrincipal: ADMIN_CREATOR, now: T0 });
  assert.equal(d.ok, true);
  assert.equal(evaluateCanRead({ ledger, principal: ALICE, instance: INST_V1, action: 'app-data.list', now: T0 }).allowed, false);
  assert.equal(evaluateCanRead({ ledger, principal: ALICE, instance: INST_V1, action: 'app-data.list', now: T0 }).reason, 'grant_not_active');

  const s = ledger.submit(d.value.id, SUBMITTER_B, T0);
  assert.equal(s.ok, true);
  assert.equal(s.value.submittedByPrincipal, SUBMITTER_B);
  assert.equal(evaluateCanRead({ ledger, principal: ALICE, instance: INST_V1, action: 'app-data.list', now: T0 }).allowed, false);

  const a = ledger.approve({ grantId: d.value.id, approverPrincipal: OWNER_APPROVER, approverRole: 'business_approver', now: T0 });
  assert.equal(a.ok, true);
  const okRead = evaluateCanRead({ ledger, principal: ALICE, instance: INST_V1, action: 'app-data.list', now: T0 });
  assert.equal(okRead.allowed, true);
  assert.equal(okRead.grantId, d.value.id);
  assert.equal(okRead.readEpoch, 1);

  // 动作严格隔离：app-data.list 不得连带放行 files / download 或写动作
  assert.equal(evaluateCanRead({ ledger, principal: ALICE, instance: INST_V1, action: 'app-data.files', now: T0 }).allowed, false);
  assert.equal(evaluateCanRead({ ledger, principal: ALICE, instance: INST_V1, action: 'app-data.download', now: T0 }).allowed, false);
  assert.equal(evaluateCanRead({ ledger, principal: ALICE, instance: INST_V1, action: 'app-data.submit', now: T0 }).reason, 'invalid_read_action');

  // 撤回必填原因，且 0 宽限窗立即拒绝
  assert.equal(ledger.revoke(d.value.id, OWNER_APPROVER, '   ', T0).ok, false);
  const rev = ledger.revoke(d.value.id, OWNER_APPROVER, 'offboarded from project', T0);
  assert.equal(rev.ok, true);
  const afterRevoke = evaluateCanRead({ ledger, principal: ALICE, instance: INST_V1, action: 'app-data.list', now: T0 });
  assert.equal(afterRevoke.allowed, false);
  assert.equal(afterRevoke.reason, 'grant_revoked');

  // 历史行保留且不可再次放行或重复撤回
  assert.equal(ledger.get(d.value.id)?.status, 'revoked');
  assert.equal(ledger.approve({ grantId: d.value.id, approverPrincipal: OWNER_APPROVER, approverRole: 'owner', now: T0 }).ok, false);
  assert.equal(ledger.revoke(d.value.id, OWNER_APPROVER, 'again', T0).ok, false);
});

await test('5. 职责隔离与有效期硬上限：system_admin 禁批、两人制覆盖起草人与提交人、禁自批、凭据确认、180 天上限', () => {
  const ledger = new AppReadGrantLedger();

  // 禁止自授、禁止通配、禁止超过 180 天、禁止已过期时间
  assert.equal(ledger.draft({ principal: ALICE, instance: INST_V1, action: 'app-data.list', expiresAt: FUTURE_30D, reason: 'self', createdByPrincipal: ALICE.id, now: T0 }).code, 'self_grant_forbidden');
  assert.equal(ledger.draft({ principal: ALICE, instance: INST_V1, action: '*', expiresAt: FUTURE_30D, reason: 'wild', createdByPrincipal: ADMIN_CREATOR, now: T0 }).code, 'invalid_action');
  const tooLong = new Date(T0.getTime() + (APP_READ_GRANT_MAX_DAYS + 1) * 86_400_000).toISOString();
  assert.equal(ledger.draft({ principal: ALICE, instance: INST_V1, action: 'app-data.list', expiresAt: tooLong, reason: 'long', createdByPrincipal: ADMIN_CREATOR, now: T0 }).code, 'expires_at_exceeds_max');
  assert.equal(ledger.draft({ principal: ALICE, instance: INST_V1, action: 'app-data.list', expiresAt: T0.toISOString(), reason: 'past', createdByPrincipal: ADMIN_CREATOR, now: T0 }).code, 'invalid_expires_at');

  // 甲起草、乙提交
  const d = ledger.draft({ principal: ALICE, instance: INST_V1, action: 'app-data.files', expiresAt: '2026-12-08T12:00:00.000Z', reason: 'audit review', createdByPrincipal: ADMIN_CREATOR, now: T0 });
  assert.equal(d.ok, true);
  assert.equal(ledger.submit(d.value.id, SUBMITTER_B, T0).ok, true);

  // system_admin 严禁放行
  assert.equal(ledger.approve({ grantId: d.value.id, approverPrincipal: 'user:sysadmin-2', approverRole: 'system_admin', now: T0 }).code, 'system_admin_cannot_approve');
  // 两人制：起草人不可自批，提交人也不可自批！
  assert.equal(ledger.approve({ grantId: d.value.id, approverPrincipal: ADMIN_CREATOR, approverRole: 'business_approver', now: T0 }).code, 'two_person_rule');
  assert.equal(ledger.approve({ grantId: d.value.id, approverPrincipal: SUBMITTER_B, approverRole: 'business_approver', now: T0 }).code, 'two_person_rule');
  // 被授权人本人（ALICE）不可放行别人替自己起草的授权
  assert.equal(ledger.approve({ grantId: d.value.id, approverPrincipal: ALICE.id, approverRole: 'business_approver', now: T0 }).code, 'self_approve_forbidden');
  // 凭据系系统管理员设置且未显式 confirmCredentials=true 时拦截
  assert.equal(ledger.approve({ grantId: d.value.id, approverPrincipal: OWNER_APPROVER, approverRole: 'owner', credentialsSetBySystemAdmin: true, now: T0 }).code, 'credentials_set_by_system_admin');
  // 第三人业务放行 + 显式确认凭据后放行成功
  assert.equal(ledger.approve({ grantId: d.value.id, approverPrincipal: OWNER_APPROVER, approverRole: 'owner', credentialsSetBySystemAdmin: true, confirmCredentials: true, now: T0 }).ok, true);

  // 到期前 1ms 有效，到期整点 0 宽限窗立即拒绝
  const beforeExp = new Date(Date.parse('2026-12-08T12:00:00.000Z') - 1);
  const atExp = new Date(Date.parse('2026-12-08T12:00:00.000Z'));
  assert.equal(evaluateCanRead({ ledger, principal: ALICE, instance: INST_V1, action: 'app-data.files', now: beforeExp }).allowed, true);
  const expired = evaluateCanRead({ ledger, principal: ALICE, instance: INST_V1, action: 'app-data.files', now: atExp });
  assert.equal(expired.allowed, false);
  assert.equal(expired.reason, 'grant_expired');
});

await test('6. 非法/停用/非人/通配主体与实例 status 白名单（仅 active 允许）一律 fail-closed', () => {
  const ledger = new AppReadGrantLedger();
  grantActive(ledger, { action: 'app-data.list' });

  for (const badPrincipal of [
    null,
    undefined,
    { id: '*', kind: 'person', status: 'active' },
    { id: 'alice', kind: 'person', status: 'active' },
    { id: 'user:alice bad', kind: 'person', status: 'active' },
    { id: 'user:alice', kind: 'service', status: 'active' },
    { id: 'user:alice', kind: 'person', status: 'disabled' },
    { id: 'user:alice', kind: 'person', status: 'held' },
  ]) {
    const r = evaluateCanRead({ ledger, principal: badPrincipal, instance: INST_V1, action: 'app-data.list', now: T0 });
    assert.equal(r.allowed, false, `bad principal must be denied: ${JSON.stringify(badPrincipal)}`);
  }

  for (const badInstance of [
    null,
    { appId: 101, appCreatedAt: '2026-12-01 00:00:00', slug: 'ops-board' }, // 缺省 status 必拒
    { ...INST_V1, status: '' },
    { ...INST_V1, status: 'publishing' },
    { ...INST_V1, status: 'failed' },
    { ...INST_V1, status: 'unknown-state' },
    { ...INST_V1, status: 'deleting' },
    { ...INST_V1, status: 'disabled' },
    { ...INST_V1, appId: 0 },
    { ...INST_V1, slug: '' },
  ]) {
    const r = evaluateCanRead({ ledger, principal: ALICE, instance: badInstance, action: 'app-data.list', now: T0 });
    assert.equal(r.allowed, false, `bad instance must be denied: ${JSON.stringify(badInstance)}`);
    const d = ledger.draft({ principal: ALICE, instance: badInstance, action: 'app-data.list', expiresAt: FUTURE_30D, reason: 'r', createdByPrincipal: ADMIN_CREATOR, now: T0 });
    assert.equal(d.ok, false, `bad instance draft must be refused: ${JSON.stringify(badInstance)}`);
  }
});

await test('7. 同名重建隔离（appCreatedAt 原串比对）、read_epoch 递增与删台级联撤回（落 revoked 状态 + 墓碑封禁旧实例）', () => {
  const ledger = new AppReadGrantLedger();
  const g1 = grantActive(ledger, { instance: INST_V1, action: 'app-data.download' });
  // appCreatedAt 必须按原串保留（不经 Date.parse 归一化）
  assert.equal(g1.instance.appCreatedAt, '2026-12-01 00:00:00');
  assert.equal(evaluateCanRead({ ledger, principal: ALICE, instance: INST_V1, action: 'app-data.download', now: T0 }).allowed, true);

  // 同 slug 但 appId、appCreatedAt 或时间串写法不同（即便 Date.parse 同刻）：均不得当成同一实例！
  const instIsoZ = { appId: 303, appCreatedAt: '2026-12-01T00:00:00Z', slug: 'iso-board', status: 'active' };
  const instIsoMsZ = { appId: 303, appCreatedAt: '2026-12-01T00:00:00.000Z', slug: 'iso-board', status: 'active' };
  grantActive(ledger, { instance: instIsoZ, action: 'app-data.list' });
  assert.equal(evaluateCanRead({ ledger, principal: ALICE, instance: instIsoMsZ, action: 'app-data.list', now: T0 }).allowed, false);
  assert.equal(evaluateCanRead({ ledger, principal: ALICE, instance: INST_REBUILT_ID, action: 'app-data.download', now: T0 }).allowed, false);
  assert.equal(evaluateCanRead({ ledger, principal: ALICE, instance: INST_REBUILT_TS, action: 'app-data.download', now: T0 }).allowed, false);
  assert.equal(evaluateCanRead({ ledger, principal: ALICE, instance: INST_DIFFERENT_FORMAT_TS, action: 'app-data.download', now: T0 }).allowed, false);

  // 递增实例 read_epoch 后旧纪元授权立刻失效
  const bump = ledger.bumpEpoch(INST_V1, OWNER_APPROVER, 'emergency rotation', T0);
  assert.equal(bump.ok, true);
  assert.equal(bump.value, 2);
  const afterBump = evaluateCanRead({ ledger, principal: ALICE, instance: INST_V1, action: 'app-data.download', now: T0 });
  assert.equal(afterBump.allowed, false);
  assert.equal(afterBump.reason, 'epoch_mismatch');
  assert.equal(afterBump.readEpoch, 2);

  // 在新纪元（read_epoch=2）新批授权生效；另留一条 pending 授权验证一并级联撤回
  const g2 = grantActive(ledger, { instance: INST_V1, action: 'app-data.download' });
  assert.equal(g2.readEpoch, 2);
  const gPending = ledger.draft({ principal: BOB, instance: INST_V1, action: 'app-data.list', expiresAt: FUTURE_30D, reason: 'pending', createdByPrincipal: ADMIN_CREATOR, now: T0 });
  assert.equal(gPending.ok, true);
  assert.equal(ledger.submit(gPending.value.id, SUBMITTER_B, T0).ok, true);

  // 删台级联撤回：逐条落 status='revoked' + revokeReason='app_deleted'，写入墓碑并递增 epoch
  const cascade = ledger.cascadeRevokeAppDelete(INST_V1, OWNER_APPROVER, T0);
  assert.equal(cascade.ok, true);
  assert.deepEqual(cascade.value.revokedGrantIds, [g1.id, g2.id, gPending.value.id]);
  assert.equal(cascade.value.nextEpoch, 3);
  assert.equal(ledger.isInstanceDeleted(INST_V1), true);
  for (const id of [g1.id, g2.id, gPending.value.id]) {
    const row = ledger.get(id);
    assert.equal(row?.status, 'revoked', `grant ${id} must be marked revoked`);
    assert.equal(row?.revokeReason, 'app_deleted');
    assert.equal(row?.revokedByPrincipal, OWNER_APPROVER);
    assert.notEqual(row?.revokedAt, null);
  }
  assert.equal(evaluateCanRead({ ledger, principal: ALICE, instance: INST_V1, action: 'app-data.download', now: T0 }).reason, 'instance_deleted');

  // 墓碑封禁：即使调用方仍误传 status='active'，也不得对同一旧实例再起草新授权
  const redraftOld = ledger.draft({ principal: ALICE, instance: INST_V1, action: 'app-data.list', expiresAt: FUTURE_30D, reason: 'retry', createdByPrincipal: ADMIN_CREATOR, now: T0 });
  assert.equal(redraftOld.ok, false);
  assert.equal(redraftOld.code, 'instance_deleted');

  // 同名重建的新物理实例（新 appId）不受旧墓碑阻塞，初始无权、可独立新授
  assert.equal(ledger.isInstanceDeleted(INST_REBUILT_ID), false);
  assert.equal(evaluateCanRead({ ledger, principal: ALICE, instance: INST_REBUILT_ID, action: 'app-data.list', now: T0 }).allowed, false);
  grantActive(ledger, { instance: INST_REBUILT_ID, action: 'app-data.list' });
  assert.equal(evaluateCanRead({ ledger, principal: ALICE, instance: INST_REBUILT_ID, action: 'app-data.list', now: T0 }).allowed, true);
});

await test('8. canRead 与 canIssue 严格分离：targetReadActions 必填非空且按票据类型隔离，无底层读权恒拒', () => {
  const ledger = new AppReadGrantLedger();

  // 情形 A：仅有 app-read-ticket.issue 发行授权、无任何读授权 -> 无论传不传 targetReadActions 均必须拒绝！
  grantActive(ledger, { action: 'app-read-ticket.issue' });
  assert.equal(
    evaluateCanIssue({ ledger, principal: ALICE, instance: INST_V1, issueAction: 'app-read-ticket.issue', now: T0 }).allowed,
    false,
  );
  assert.equal(
    evaluateCanIssue({ ledger, principal: ALICE, instance: INST_V1, issueAction: 'app-read-ticket.issue', targetReadActions: [], now: T0 }).reason,
    'target_read_actions_required',
  );
  assert.equal(
    evaluateCanIssue({ ledger, principal: ALICE, instance: INST_V1, issueAction: 'app-read-ticket.issue', targetReadActions: ['app-data.list'], now: T0 }).reason,
    'missing_target_read_grant:app-data.list',
  );

  // 情形 B：补齐 app-data.list + app-data.download 读权，但尚未授 app-dl-ticket.issue
  grantActive(ledger, { action: 'app-data.list' });
  grantActive(ledger, { action: 'app-data.download' });
  // 读权绝不推导下载票发行权
  assert.equal(
    evaluateCanIssue({ ledger, principal: ALICE, instance: INST_V1, issueAction: 'app-dl-ticket.issue', targetReadActions: ['app-data.download'], now: T0 }).reason,
    'no_matching_grant',
  );
  // 读票发行动作仅允许 list / files，夹带 download 必拒（§10.2.3）
  assert.equal(
    evaluateCanIssue({ ledger, principal: ALICE, instance: INST_V1, issueAction: 'app-read-ticket.issue', targetReadActions: ['app-data.list'], now: T0 }).allowed,
    true,
  );
  assert.equal(
    evaluateCanIssue({ ledger, principal: ALICE, instance: INST_V1, issueAction: 'app-read-ticket.issue', targetReadActions: ['app-data.download'], now: T0 }).reason,
    'target_read_action_incompatible:app-data.download',
  );
  assert.equal(
    evaluateCanIssue({ ledger, principal: ALICE, instance: INST_V1, issueAction: 'app-read-ticket.issue', targetReadActions: ['app-data.list', 'app-data.files'], now: T0 }).reason,
    'missing_target_read_grant:app-data.files',
  );

  // 情形 C：授予 app-dl-ticket.issue 后，仅允许 download，夹带 list / files 必拒（§10.2.3）
  grantActive(ledger, { action: 'app-dl-ticket.issue' });
  assert.equal(
    evaluateCanIssue({ ledger, principal: ALICE, instance: INST_V1, issueAction: 'app-dl-ticket.issue', targetReadActions: ['app-data.download'], now: T0 }).allowed,
    true,
  );
  assert.equal(
    evaluateCanIssue({ ledger, principal: ALICE, instance: INST_V1, issueAction: 'app-dl-ticket.issue', targetReadActions: ['app-data.list'], now: T0 }).reason,
    'target_read_action_incompatible:app-data.list',
  );
  assert.equal(
    evaluateCanIssue({ ledger, principal: ALICE, instance: INST_V1, issueAction: 'app-dl-ticket.issue', targetReadActions: ['app-data.files'], now: T0 }).reason,
    'target_read_action_incompatible:app-data.files',
  );
  // 不可用读动作名冒充 issueAction
  assert.equal(
    evaluateCanIssue({ ledger, principal: ALICE, instance: INST_V1, issueAction: 'app-data.list', targetReadActions: ['app-data.list'], now: T0 }).reason,
    'invalid_issue_action',
  );
});

await test('9. 审计账本只增、深冻结且零凭据/路径泄露', () => {
  const ledger = new AppReadGrantLedger();
  const g = grantActive(ledger, { action: 'app-data.list' });
  evaluateCanRead({ ledger, principal: ALICE, instance: INST_V1, action: 'app-data.list', now: T0, requestId: 'req-audit-ok' });
  ledger.revoke(g.id, OWNER_APPROVER, 'done', T0, 'req-audit-rev');
  evaluateCanRead({ ledger, principal: ALICE, instance: INST_V1, action: 'app-data.list', now: T0, requestId: 'req-audit-deny' });

  const events = ledger.listAuditEvents();
  assert.deepEqual(
    events.map(e => e.eventType),
    ['grant.draft', 'grant.submit', 'grant.approve', 'read.allow', 'grant.revoke', 'read.deny'],
  );
  assert.deepEqual(events.map(e => e.seq), [1, 2, 3, 4, 5, 6]);
  assert.equal(Object.isFrozen(events), true);
  assert.equal(Object.isFrozen(events[0]), true);
  assert.equal(Object.isFrozen(g), true);
  assert.equal(Object.isFrozen(g.instance), true);
  const serialized = JSON.stringify(events);
  assert.equal(serialized.includes('secret'), false);
  assert.equal(serialized.includes('token='), false);
});

console.log(`\napp-read-grants-unit: ${passed} passed / ${failed} failed`);
if (failed > 0) process.exit(1);
