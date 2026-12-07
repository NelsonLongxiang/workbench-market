#!/usr/bin/env node
// ci-suite: identity
/**
 * #266 D2a 内部逐台读授权账本、canRead/canIssue 纯函数与只增审计单测（纯隔离合成夹具，不触碰数据库、路由或现役实例）：
 *   1. 默认拒绝（无授权 false）与显式红线：D1/D1b `attributionOnly: true` 归属记录恒拒；
 *   2. 四元组精确绑定与动作隔离（list / files / download 互不连带）；
 *   3. 状态机单向流转（draft → pending → active → revoked）与 0 宽限窗撤回/到期；
 *   4. 职责隔离（system_admin 禁止放行、两人制、credentialsSetBySystemAdmin 二次确认、180 天上限）；
 *   5. 非法/停用/非人/通配主体与不可用实例 fail-closed；
 *   6. 同名重建实例隔离（appId / appCreatedAt 变化即失效）与删台级联撤回 + read_epoch 递增失效；
 *   7. canRead 与 canIssue 严格分离及派生凭据最小读范围约束；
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
const ADMIN_CREATOR = 'user:sysadmin-1';
const OWNER_APPROVER = 'user:owner-1';
const INST_V1 = { appId: 101, appCreatedAt: '2026-12-01T00:00:00.000Z', slug: 'ops-board', status: 'active' };
const INST_REBUILT_ID = { appId: 202, appCreatedAt: '2026-12-01T00:00:00.000Z', slug: 'ops-board', status: 'active' };
const INST_REBUILT_TS = { appId: 101, appCreatedAt: '2026-12-07T00:00:00.000Z', slug: 'ops-board', status: 'active' };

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

  const i = evaluateCanIssue({ ledger, principal: ALICE, instance: INST_V1, issueAction: 'app-read-ticket.issue', now: T0, requestId: 'req-2' });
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

  const i = evaluateCanIssue({ ledger, principal: ALICE, instance: INST_V1, issueAction: 'app-read-ticket.issue', evidence: [d1AttributionScope], now: T0 });
  assert.equal(i.allowed, false);
  assert.equal(i.reason, 'attribution_only_not_grant');
});

await test('3. 状态机单向流转：draft/pending 不生效，active 生效，revoke 0 宽限窗立即失效且不可复批', () => {
  const ledger = new AppReadGrantLedger();
  const d = ledger.draft({ principal: ALICE, instance: INST_V1, action: 'app-data.list', expiresAt: FUTURE_30D, reason: 'r', createdByPrincipal: ADMIN_CREATOR, now: T0 });
  assert.equal(d.ok, true);
  assert.equal(evaluateCanRead({ ledger, principal: ALICE, instance: INST_V1, action: 'app-data.list', now: T0 }).allowed, false);
  assert.equal(evaluateCanRead({ ledger, principal: ALICE, instance: INST_V1, action: 'app-data.list', now: T0 }).reason, 'grant_not_active');

  const s = ledger.submit(d.value.id, ADMIN_CREATOR, T0);
  assert.equal(s.ok, true);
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

await test('4. 职责隔离与有效期硬上限：system_admin 禁批、两人制、凭据确认、180 天上限、0 宽限窗过期', () => {
  const ledger = new AppReadGrantLedger();

  // 禁止自授、禁止通配、禁止超过 180 天、禁止已过期时间
  assert.equal(ledger.draft({ principal: ALICE, instance: INST_V1, action: 'app-data.list', expiresAt: FUTURE_30D, reason: 'self', createdByPrincipal: ALICE.id, now: T0 }).code, 'self_grant_forbidden');
  assert.equal(ledger.draft({ principal: ALICE, instance: INST_V1, action: '*', expiresAt: FUTURE_30D, reason: 'wild', createdByPrincipal: ADMIN_CREATOR, now: T0 }).code, 'invalid_action');
  const tooLong = new Date(T0.getTime() + (APP_READ_GRANT_MAX_DAYS + 1) * 86_400_000).toISOString();
  assert.equal(ledger.draft({ principal: ALICE, instance: INST_V1, action: 'app-data.list', expiresAt: tooLong, reason: 'long', createdByPrincipal: ADMIN_CREATOR, now: T0 }).code, 'expires_at_exceeds_max');
  assert.equal(ledger.draft({ principal: ALICE, instance: INST_V1, action: 'app-data.list', expiresAt: T0.toISOString(), reason: 'past', createdByPrincipal: ADMIN_CREATOR, now: T0 }).code, 'invalid_expires_at');

  const d = ledger.draft({ principal: ALICE, instance: INST_V1, action: 'app-data.files', expiresAt: '2026-12-08T12:00:00.000Z', reason: 'audit review', createdByPrincipal: ADMIN_CREATOR, now: T0 });
  assert.equal(d.ok, true);
  assert.equal(ledger.submit(d.value.id, ADMIN_CREATOR, T0).ok, true);

  // system_admin 严禁放行
  assert.equal(ledger.approve({ grantId: d.value.id, approverPrincipal: 'user:sysadmin-2', approverRole: 'system_admin', now: T0 }).code, 'system_admin_cannot_approve');
  // 两人制：起草人不可自批
  assert.equal(ledger.approve({ grantId: d.value.id, approverPrincipal: ADMIN_CREATOR, approverRole: 'business_approver', now: T0 }).code, 'two_person_rule');
  // 凭据系系统管理员设置且未显式 confirmCredentials=true 时拦截
  assert.equal(ledger.approve({ grantId: d.value.id, approverPrincipal: OWNER_APPROVER, approverRole: 'owner', credentialsSetBySystemAdmin: true, now: T0 }).code, 'credentials_set_by_system_admin');
  // 显式确认后放行成功
  assert.equal(ledger.approve({ grantId: d.value.id, approverPrincipal: OWNER_APPROVER, approverRole: 'owner', credentialsSetBySystemAdmin: true, confirmCredentials: true, now: T0 }).ok, true);

  // 到期前 1ms 有效，到期整点 0 宽限窗立即拒绝
  const beforeExp = new Date(Date.parse('2026-12-08T12:00:00.000Z') - 1);
  const atExp = new Date(Date.parse('2026-12-08T12:00:00.000Z'));
  assert.equal(evaluateCanRead({ ledger, principal: ALICE, instance: INST_V1, action: 'app-data.files', now: beforeExp }).allowed, true);
  const expired = evaluateCanRead({ ledger, principal: ALICE, instance: INST_V1, action: 'app-data.files', now: atExp });
  assert.equal(expired.allowed, false);
  assert.equal(expired.reason, 'grant_expired');
});

await test('5. 非法/停用/非人/通配主体及非活跃实例一律 fail-closed', () => {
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
    { ...INST_V1, status: 'deleting' },
    { ...INST_V1, status: 'disabled' },
    { ...INST_V1, appId: 0 },
    { ...INST_V1, slug: '' },
  ]) {
    const r = evaluateCanRead({ ledger, principal: ALICE, instance: badInstance, action: 'app-data.list', now: T0 });
    assert.equal(r.allowed, false, `bad instance must be denied: ${JSON.stringify(badInstance)}`);
  }
});

await test('6. 实例同名重建隔离（appId / appCreatedAt 变化）、read_epoch 递增与删台级联撤回', () => {
  const ledger = new AppReadGrantLedger();
  const g1 = grantActive(ledger, { instance: INST_V1, action: 'app-data.download' });
  assert.equal(evaluateCanRead({ ledger, principal: ALICE, instance: INST_V1, action: 'app-data.download', now: T0 }).allowed, true);

  // 同 slug 但 appId 或 appCreatedAt 变化（同名重建新台）：旧授权恒 false！
  assert.equal(evaluateCanRead({ ledger, principal: ALICE, instance: INST_REBUILT_ID, action: 'app-data.download', now: T0 }).allowed, false);
  assert.equal(evaluateCanRead({ ledger, principal: ALICE, instance: INST_REBUILT_TS, action: 'app-data.download', now: T0 }).allowed, false);

  // 递增实例 read_epoch 后旧纪元授权立刻失效
  const bump = ledger.bumpEpoch(INST_V1, OWNER_APPROVER, 'emergency rotation', T0);
  assert.equal(bump.ok, true);
  assert.equal(bump.value, 2);
  const afterBump = evaluateCanRead({ ledger, principal: ALICE, instance: INST_V1, action: 'app-data.download', now: T0 });
  assert.equal(afterBump.allowed, false);
  assert.equal(afterBump.reason, 'epoch_mismatch');
  assert.equal(afterBump.readEpoch, 2);

  // 在新纪元（read_epoch=2）新批授权生效；删台级联撤回将所有未终结授权置 revoked 并递增 epoch
  const g2 = grantActive(ledger, { instance: INST_V1, action: 'app-data.download' });
  assert.equal(g2.readEpoch, 2);
  assert.equal(evaluateCanRead({ ledger, principal: ALICE, instance: INST_V1, action: 'app-data.download', now: T0 }).allowed, true);

  const cascade = ledger.cascadeRevokeAppDelete(INST_V1, OWNER_APPROVER, T0);
  assert.equal(cascade.ok, true);
  assert.deepEqual(cascade.value.revokedGrantIds, [g1.id, g2.id]);
  assert.equal(cascade.value.nextEpoch, 3);
  assert.equal(evaluateCanRead({ ledger, principal: ALICE, instance: INST_V1, action: 'app-data.download', now: T0 }).allowed, false);
});

await test('7. canRead 与 canIssue 严格分离：读权绝不推导发行权，发行范围不得超出已有读权', () => {
  const ledger = new AppReadGrantLedger();
  grantActive(ledger, { action: 'app-data.list' });
  grantActive(ledger, { action: 'app-data.download' });

  // 持有全部读权也不得推导 canIssue！
  const noIssue = evaluateCanIssue({ ledger, principal: ALICE, instance: INST_V1, issueAction: 'app-read-ticket.issue', now: T0 });
  assert.equal(noIssue.allowed, false);
  assert.equal(noIssue.reason, 'no_matching_grant');

  // 单独授予 app-read-ticket.issue 也不得反向推导未授的 app-data.files 读权
  grantActive(ledger, { action: 'app-read-ticket.issue' });
  assert.equal(evaluateCanRead({ ledger, principal: ALICE, instance: INST_V1, action: 'app-data.files', now: T0 }).allowed, false);

  // 传入 targetReadActions 校验最小范围：对已授的 list+download 放行；夹带未授的 files 拒绝；空数组拒绝
  assert.equal(
    evaluateCanIssue({ ledger, principal: ALICE, instance: INST_V1, issueAction: 'app-read-ticket.issue', targetReadActions: ['app-data.list', 'app-data.download'], now: T0 }).allowed,
    true,
  );
  const escalate = evaluateCanIssue({ ledger, principal: ALICE, instance: INST_V1, issueAction: 'app-read-ticket.issue', targetReadActions: ['app-data.list', 'app-data.files'], now: T0 });
  assert.equal(escalate.allowed, false);
  assert.equal(escalate.reason, 'missing_target_read_grant:app-data.files');
  assert.equal(
    evaluateCanIssue({ ledger, principal: ALICE, instance: INST_V1, issueAction: 'app-read-ticket.issue', targetReadActions: [], now: T0 }).reason,
    'target_read_actions_empty',
  );
  // 不可用读动作名冒充 issueAction
  assert.equal(
    evaluateCanIssue({ ledger, principal: ALICE, instance: INST_V1, issueAction: 'app-data.list', now: T0 }).reason,
    'invalid_issue_action',
  );
});

await test('8. 审计账本只增、深冻结且零凭据/路径泄露', () => {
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
