#!/usr/bin/env node
/** #941 第 2a 步：目标验收绑定纯模型归约（server）与只读展示解析（web）单测。 */
import assert from 'node:assert/strict';
import {
  deriveGoalStatus,
  deriveVerifyMachineState,
  isConfirmationValidForBinding,
} from '../server/src/services/work-item-verify-model.ts';
import {
  hasVerifySummaryContent,
  parseWorkItemVerifySummary,
  shortDigest,
  verifyGoalLabel,
  verifyMachineStateTag,
  verifyRunOverallTag,
} from '../web/src/work-item-verify-view.ts';

let pass = 0;
const ok = (name, fn) => {
  fn();
  pass++;
  console.log(`  ✓ ${name}`);
};

const baseBinding = {
  id: 'bind_001',
  revision: 2,
  status: 'active',
  provenance_verified: true,
  goal_payload_sha256: 'a'.repeat(64),
  goal_text_sha256: 'b'.repeat(64),
  material_id: 'mat_1234567890ab',
  namespace_ref: 'default',
  spec_id: 'spec_demo01',
  spec_version: 3,
  spec_digest: 'c'.repeat(64),
  trace_digest: 'd'.repeat(64),
  submitted_by: 'user:lead-1',
  author_principal: 'user:author-1',
  author_team: 'dsh/canvas/team-a',
  created_at: '2026-12-04T00:00:00Z',
  updated_at: '2026-12-04T00:00:00Z',
  confirmation: null,
};

const validConfirm = {
  binding_id: 'bind_001',
  revision: 2,
  goal_payload_sha256: 'a'.repeat(64),
  spec_digest: 'c'.repeat(64),
  confirmed_by: 'user:reviewer-2',
  author_principal: 'user:author-1',
  auth_basis: 'owner',
  confirmed_at: '2026-12-04T00:05:00Z',
  revoked: false,
  revoked_at: null,
  revoked_reason: null,
};

ok('deriveGoalStatus 区分 not_submitted / pending / frozen / failed', () => {
  assert.equal(deriveGoalStatus(undefined), 'not_submitted');
  assert.equal(deriveGoalStatus({ material_id: null, next_at: 12345 }), 'pending');
  assert.equal(deriveGoalStatus({ material_id: null, next_at: null }), 'failed');
  assert.equal(deriveGoalStatus({ material_id: 'mat_abcdef012345', next_at: null }), 'frozen');
});

ok('isConfirmationValidForBinding 放行精确绑定且非作者未撤销确认', () => {
  assert.equal(isConfirmationValidForBinding(baseBinding, validConfirm), true);
});

ok('isConfirmationValidForBinding 拒绝自审、未知作者、未核来源、已撤销与摘要/修订失配', () => {
  assert.equal(isConfirmationValidForBinding(baseBinding, { ...validConfirm, confirmed_by: 'user:author-1' }), false);
  assert.equal(isConfirmationValidForBinding({ ...baseBinding, author_principal: null }, { ...validConfirm, author_principal: '' }), false);
  assert.equal(isConfirmationValidForBinding({ ...baseBinding, author_principal: null }, { ...validConfirm, author_principal: 'user:someone-else', confirmed_by: 'user:reviewer-2' }), false);
  assert.equal(isConfirmationValidForBinding({ ...baseBinding, provenance_verified: false }, validConfirm), false);
  assert.equal(isConfirmationValidForBinding(baseBinding, { ...validConfirm, revoked: true }), false);
  assert.equal(isConfirmationValidForBinding(baseBinding, { ...validConfirm, revision: 1 }), false);
  assert.equal(isConfirmationValidForBinding(baseBinding, { ...validConfirm, spec_digest: 'e'.repeat(64) }), false);
  assert.equal(isConfirmationValidForBinding(baseBinding, { ...validConfirm, goal_payload_sha256: 'f'.repeat(64) }), false);
  assert.equal(isConfirmationValidForBinding(baseBinding, null), false);
});

ok('deriveVerifyMachineState 在缺少有效确认或来源未核时降级为 unverified', () => {
  assert.equal(deriveVerifyMachineState({ goalStatus: 'not_submitted', activeBinding: null, latestBinding: null }), 'not_configured');
  assert.equal(deriveVerifyMachineState({ goalStatus: 'pending', activeBinding: null, latestBinding: null }), 'goal_pending');
  assert.equal(deriveVerifyMachineState({ goalStatus: 'failed', activeBinding: null, latestBinding: null }), 'goal_failed');
  assert.equal(deriveVerifyMachineState({ goalStatus: 'frozen', activeBinding: null, latestBinding: null }), 'awaiting_spec');
  assert.equal(deriveVerifyMachineState({ goalStatus: 'frozen', activeBinding: null, latestBinding: { ...baseBinding, status: 'checking' } }), 'checking_spec');
  assert.equal(deriveVerifyMachineState({ goalStatus: 'frozen', activeBinding: null, latestBinding: { ...baseBinding, status: 'pending_confirm', provenance_verified: true } }), 'pending_confirm');
  assert.equal(deriveVerifyMachineState({ goalStatus: 'frozen', activeBinding: null, latestBinding: { ...baseBinding, status: 'pending_confirm', provenance_verified: false } }), 'unverified');
  assert.equal(deriveVerifyMachineState({ goalStatus: 'frozen', activeBinding: { ...baseBinding, confirmation: null }, latestBinding: baseBinding }), 'unverified');
  assert.equal(deriveVerifyMachineState({ goalStatus: 'frozen', activeBinding: { ...baseBinding, confirmation: validConfirm }, latestBinding: { ...baseBinding, confirmation: validConfirm } }), 'active');
});

ok('parseWorkItemVerifySummary 严格校验并剔除畸形行、旧服务端返回 null', () => {
  assert.equal(parseWorkItemVerifySummary(null), null);
  assert.equal(parseWorkItemVerifySummary({}), null);
  assert.equal(parseWorkItemVerifySummary({ item_id: 'wi_1', machine_state: 'bogus', goal: { status: 'frozen' } }), null);

  const parsed = parseWorkItemVerifySummary({
    item_id: 'wi_demo1',
    execution_enabled: false,
    machine_state: 'active',
    goal: { status: 'frozen', material_id: 'mat_1234567890ab', priority: 'P2', attempts: 1 },
    active_binding: { ...baseBinding, confirmation: validConfirm },
    latest_binding: { ...baseBinding, confirmation: validConfirm },
    binding_count: 2,
    runs: [
      { id: 'rr_1', binding_id: 'bind_001', binding_revision: 2, run_id: 'run_001', overall: 'PASS', failed_count: 0, archive_verified: true, adoption_status: 'evidence_only', created_at: '2026-12-04T01:00:00Z' },
      { id: 'rr_bad', binding_id: 'bind_001', binding_revision: 0, run_id: 'run_bad', overall: 'INVALID' },
    ],
  });
  assert.ok(parsed);
  assert.equal(parsed.execution_enabled, false);
  assert.equal(parsed.active_binding?.spec_id, 'spec_demo01');
  assert.equal(parsed.active_binding?.confirmation?.confirmed_by, 'user:reviewer-2');
  assert.equal(parsed.runs.length, 1);
  assert.equal(parsed.runs[0].overall, 'PASS');
  assert.equal(hasVerifySummaryContent(parsed), true);
});

ok('hasVerifySummaryContent 对存量未接入空白事项返回 false，不制造页面噪音', () => {
  const empty = parseWorkItemVerifySummary({
    item_id: 'wi_empty',
    execution_enabled: false,
    machine_state: 'not_configured',
    goal: { status: 'not_submitted', material_id: null, priority: 'P2', attempts: 0 },
    active_binding: null,
    latest_binding: null,
    binding_count: 0,
    runs: [],
  });
  assert.ok(empty);
  assert.equal(hasVerifySummaryContent(empty), false);
});

ok('标签与摘要辅助函数文案稳定', () => {
  assert.equal(verifyMachineStateTag('active').label, '判据已确认');
  assert.equal(verifyMachineStateTag('unverified').color, 'warning');
  assert.equal(verifyGoalLabel('frozen'), '已冻结');
  assert.equal(verifyRunOverallTag('NEEDS-MATERIAL').label, '缺材料');
  assert.equal(shortDigest('abcdef0123456789'), 'abcdef012345…');
  assert.equal(shortDigest('short'), 'short');
});

console.log(`work-item-verify-ui-unit: ${pass}/${pass} PASS`);
