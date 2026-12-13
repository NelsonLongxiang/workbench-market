/**
 * #941（docs/task-goal-verify-design.md §7.2–§7.3）：任务目标语义验收绑定的领域服务。
 *
 * 读目标材料、判据候选/确认修订与有界 run 引用；写候选和确认。候选的来源由 work-item-spec-check 在后台核。
 * 不产生事项 verify/return 事实；响应不含任意报告正文、密钥或本机路径。
 */
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, copyFileSync, mkdirSync, createReadStream, readFileSync, rmSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { Service } from '@deepseek-ai/cordis';
import { svc } from '../context.ts';
import { dataDir, db, exportTablesToSnapshot } from '../db.ts';
import { defineConfig, str } from '../config.ts';
import type { JudgedActor } from '../judgment.ts';
import { canBenchAction } from './bench-access.ts';
import { getBench } from './bench-registry.ts';
import { benchStore, benchStoreExists } from './bench-store.ts';
import type { PrincipalService } from './principal.ts';
import { attachmentById } from './work-item-attachments.ts';
import { execYgl, yglHome } from '../ygl-cli.ts';
import { passEnv } from '../config.ts';
import type { WorkItemRow } from './work-item.ts';
import { VERIFY_RUN_OVERALLS,
  type WorkItemVerifyUnjudged,
  MAX_MANIFEST_ATTACHMENTS,
  MAX_MANIFEST_REPORTS,
  MAX_VERIFY_RUN_REFS,
  canonicalManifestDigest,
  deriveGoalStatus,
  deriveVerifyMachineState,
  isConfirmationValidForBinding,
  normalizeManifestEntries,
  type VerifyAdoptionStatus,
  type VerifyRunOverall,
  type VerifySpecStatus,
  type WorkItemVerifyBindingView,
  type WorkItemVerifyConfirmationView,
  type WorkItemVerifyGoalView,
  type WorkItemVerifyManifestEntry,
  type WorkItemVerifyManifestReportSourceSummary,
  type WorkItemVerifyManifestSummaryView,
  type WorkItemVerifyRunRefView,
  type WorkItemVerifyView,
} from './work-item-verify-model.ts';

export * from './work-item-verify-model.ts';

const Config = defineConfig((env) => {
  const confirmers = str(env.WM_WORK_ITEM_VERIFY_CONFIRMERS).split(',').map((s) => s.trim()).filter(Boolean);
  if (confirmers.some((p) => !/^user:[^\s,]{1,128}$/.test(p))) throw new Error('WM_WORK_ITEM_VERIFY_CONFIRMERS 要是逗号分隔的主体标识（user:…）');
  return { confirmers };
});

/** 验收专用工作区在市场侧的名字：只是个标识，不是路径 */
export const VERIFY_NAMESPACE = 'work-item-verify';

type SubmissionRow = {
  item_id: string;
  payload_sha256: string;
  material_id: string | null;
  attempts: number;
  next_at: number | null;
};

type SpecBindingRow = {
  id: string;
  item_id: string;
  revision: number;
  status: VerifySpecStatus;
  provenance_verified: number;
  goal_payload_sha256: string;
  goal_text_sha256: string;
  material_id: string;
  namespace_ref: string;
  spec_id: string;
  spec_version: number;
  spec_digest: string;
  trace_digest: string;
  submitted_by: string;
  author_principal: string;
  author_team: string;
  created_at: string;
  updated_at: string;
  check_reason?: string;
  unjudged_json?: string;
};

type SpecConfirmationRow = {
  binding_id: string;
  item_id: string;
  revision: number;
  goal_payload_sha256: string;
  spec_digest: string;
  confirmed_by: string;
  author_principal: string;
  auth_basis: string;
  confirmed_at: string;
  revoked_at: string;
  revoked_reason: string;
};

type RunRefRow = {
  bench: string;
  item_id: string;
  run_by: string;
  idempotency_key: string;
  id: string;
  binding_id: string;
  binding_revision: number;
  manifest_revision: number;
  manifest_digest: string;
  run_id: string;
  overall: VerifyRunOverall;
  failed_count: number;
  archive_sha256: string;
  archive_verified: number;
  policy_priority: string;
  adoption_status: VerifyAdoptionStatus;
  created_at: string;
};

type DeliveryManifestRow = {
  id: string;
  item_id: string;
  revision: number;
  digest: string;
  items_json: string;
  attachment_count: number;
  report_count: number;
  frozen_by: string;
  idempotency_key: string;
  created_at: string;
};

const SHA256_HEX = /^[0-9a-f]{64}$/;

function parseManifestItems(json: string): WorkItemVerifyManifestEntry[] {
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? (parsed as WorkItemVerifyManifestEntry[]) : [];
  } catch {
    return [];
  }
}

function toManifestView(row: DeliveryManifestRow): WorkItemVerifyManifestSummaryView {
  return {
    id: row.id,
    revision: row.revision,
    digest: row.digest,
    attachment_count: row.attachment_count,
    report_count: row.report_count,
    items: parseManifestItems(row.items_json),
    frozen_by: row.frozen_by,
    created_at: row.created_at,
  };
}

/** 提交物文件名：用清单记的名字，去掉任何路径成分，重名的加 attachment id 前缀（CLI 只认平铺目录里的文件） */
function sanitizeSubmissionName(name: string, attachmentId: number): string {
  const base = name.replace(/[\\/]+/g, '_').replace(/^\.+/, '_').trim();
  return base === '' ? String(attachmentId) : base;
}

/** 归档摘要：真实回执带 `sha256:` 前缀，去掉前缀后只认 64 位小写十六进制；其余一律当「没有」 */
function digestOf(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const bare = raw.startsWith('sha256:') ? raw.slice('sha256:'.length) : raw;
  return /^[0-9a-f]{64}$/.test(bare) ? bare : '';
}

/** 重名提交物：按 attachment id 加后缀，仍然只留一个平铺文件名 */
function qualifiedSubmissionName(name: string, attachmentId: number): string {
  const base = name.replace(/[\\/]+/g, '_').replace(/^\.+/, '_').trim() || String(attachmentId);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? `${base.slice(0, dot)}--${attachmentId}${base.slice(dot)}` : `${base}--${attachmentId}`;
}

/** 冻结 spec 所在的 ygl 工作区里读 spec.json；读不到返回 null（不猜、不替它准备） */
function readSpecFromWorkspace(home: string, specId: string): Record<string, unknown> | null {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(specId)) return null;
  try {
    return JSON.parse(readFileSync(join(home, 'verify', 'specs', specId, 'spec.json'), 'utf8')) as Record<string, unknown>;
  } catch { return null; }
}

/**
 * 判据声明里要读的表：三种检查器都从 `predicate.from` 取表名（sql / count / exists / sql-pair 同源）。
 * 只认字符串表名；file / agent / command 型不读库。取不到任何表就是空库。
 */
function tablesOfSpec(spec: Record<string, unknown>): string[] {
  const out = new Set<string>();
  const vu = Array.isArray(spec.vu) ? spec.vu : [];
  for (const unit of vu) {
    const checker = (unit as { checker?: { predicate?: { from?: unknown } } })?.checker;
    const from = checker?.predicate?.from;
    if (typeof from === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(from)) out.add(from);
  }
  return [...out];
}

function hashFileSha256(absPath: string): Promise<{ sha256: string; size: number }> {
  return new Promise((res, rej) => {
    const hash = createHash('sha256');
    let size = 0;
    const stream = createReadStream(absPath);
    stream.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      size += buf.length;
      hash.update(buf);
    });
    stream.on('error', rej);
    stream.on('end', () => res({ sha256: hash.digest('hex'), size }));
  });
}

function parseReportSources(raw: string): WorkItemVerifyManifestReportSourceSummary[] | null {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return null; }
  if (!Array.isArray(parsed)) return null;
  const out: WorkItemVerifyManifestReportSourceSummary[] = [];
  for (const s of parsed) {
    if (!s || typeof s !== 'object' || Array.isArray(s)) return null;
    const o = s as Record<string, unknown>;
    if (typeof o.slot !== 'string' || !o.slot || typeof o.view !== 'string' || !o.view) return null;
    if (typeof o.block !== 'number' || !Number.isSafeInteger(o.block) || o.block < 0) return null;
    if (typeof o.view_version !== 'number' || !Number.isSafeInteger(o.view_version) || o.view_version < 1) return null;
    if (typeof o.view_sha256 !== 'string' || !SHA256_HEX.test(o.view_sha256)) return null;
    if (typeof o.rows !== 'number' || !Number.isSafeInteger(o.rows) || o.rows < 0) return null;
    out.push({
      slot: o.slot,
      view: o.view,
      block: o.block,
      view_version: o.view_version,
      view_sha256: o.view_sha256,
      rows: o.rows,
    });
  }
  return out;
}

function toConfirmationView(row: SpecConfirmationRow | undefined): WorkItemVerifyConfirmationView | null {
  if (!row) return null;
  const revoked = row.revoked_at !== '';
  return {
    binding_id: row.binding_id,
    revision: row.revision,
    goal_payload_sha256: row.goal_payload_sha256,
    spec_digest: row.spec_digest,
    confirmed_by: row.confirmed_by,
    author_principal: row.author_principal,
    auth_basis: row.auth_basis,
    confirmed_at: row.confirmed_at,
    revoked,
    revoked_at: revoked ? row.revoked_at : null,
    revoked_reason: revoked && row.revoked_reason !== '' ? row.revoked_reason : null,
  };
}

/** 只认本服务自己写下的形状；读不懂按没记到算 */
function readUnjudged(json: string | undefined): WorkItemVerifyUnjudged | null {
  if (!json) return null;
  try {
    const v = JSON.parse(json) as WorkItemVerifyUnjudged;
    return Number.isInteger(v?.total) && Array.isArray(v.items) ? v : null;
  } catch {
    return null;
  }
}

function toBindingView(row: SpecBindingRow, confirmation: SpecConfirmationRow | undefined): WorkItemVerifyBindingView {
  return {
    id: row.id,
    revision: row.revision,
    status: row.status,
    provenance_verified: row.provenance_verified === 1,
    goal_payload_sha256: row.goal_payload_sha256,
    goal_text_sha256: row.goal_text_sha256,
    material_id: row.material_id !== '' ? row.material_id : null,
    namespace_ref: row.namespace_ref !== '' ? row.namespace_ref : null,
    spec_id: row.spec_id,
    spec_version: row.spec_version,
    spec_digest: row.spec_digest,
    trace_digest: row.trace_digest,
    submitted_by: row.submitted_by,
    author_principal: row.author_principal !== '' ? row.author_principal : null,
    author_team: row.author_team !== '' ? row.author_team : null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    check_reason: row.check_reason ? row.check_reason : null,
    unjudged: readUnjudged(row.unjudged_json),
    confirmation: toConfirmationView(confirmation),
  };
}

function toRunRefView(row: RunRefRow): WorkItemVerifyRunRefView {
  return {
    id: row.id,
    binding_id: row.binding_id,
    binding_revision: row.binding_revision,
    manifest_revision: row.manifest_revision,
    manifest_digest: row.manifest_digest,
    run_id: row.run_id,
    overall: row.overall,
    failed_count: row.failed_count,
    archive_sha256: row.archive_sha256 !== '' ? row.archive_sha256 : null,
    archive_verified: row.archive_verified === 1,
    policy_priority: row.policy_priority !== '' ? row.policy_priority : null,
    adoption_status: row.adoption_status,
    judged: (row.overall === 'PASS' || row.overall === 'FAIL') && row.archive_verified === 1 && row.adoption_status !== 'ignored_unverified'
      ? 'machine_judged'
      : 'machine_cannot_judge',
    created_at: row.created_at,
  };
}

const nowIso = (): string => new Date().toISOString();

/**
 * 候选上没有确认记录，或有一条（2c-1 时代落下的）：没撤销、对得上这条候选（摘要、非作者）、原确认人现在仍作数，再确认才补得上采用。
 * 读面 confirmable() 和写入口 confirmSpec 共用这一处，两头同一判定。
 */
function adoptableConfirmation(row: SpecBindingRow, c: SpecConfirmationRow | undefined, confirmerCurrent: (principal: string) => boolean): boolean {
  if (!c) return true;
  return isConfirmationValidForBinding(toBindingView(row, c), toConfirmationView(c)) && confirmerCurrent(c.confirmed_by);
}

/** 回读一条已落账的确认（§7.2：确认独立落账，按 binding_id + revision 唯一）。 */
function readConfirmation(bindingId: string, revision: number): SpecConfirmationRow | undefined {
  return db.prepare(
    'SELECT * FROM work_item_verify_spec_confirmations WHERE binding_id = ? AND revision = ?'
  ).get(bindingId, revision) as SpecConfirmationRow | undefined;
}

/** `POST .../verify/spec` 的入参。材料号、命名空间、判据摘要、作者归属都不收：服务端自己取 */
export interface BindSpecInput {
  specId: string;
  specVersion: number;
  goalPayloadSha256: string;
  /** 按会话认出来的挂者 */
  submittedBy: string;
  idempotencyKey?: string;
}

export type BindSpecResult =
  | { ok: true; binding: WorkItemVerifyBindingView }
  | { ok: false; code: 'goal_not_frozen' | 'goal_digest_mismatch' | 'idempotency_conflict' | 'revision_conflict' };

/** `POST .../verify/spec/:bindingId/confirm` 的入参：只确认已回读的同一候选 */
export interface ConfirmSpecInput {
  bindingId: string;
  revision: number;
  goalPayloadSha256: string;
  specDigest: string;
  /** 按会话认出来的确认人 */
  confirmedBy: string;
  authBasis: 'owner' | 'listed';
  /** 这个主体现在还算确认人吗（启用、在名单或持属主授予）：重复确认已采用的候选时，用它核原确认人 */
  confirmerCurrent: (principal: string) => boolean;
}

export type ConfirmSpecResult =
  | { ok: true; binding: WorkItemVerifyBindingView; confirmation?: WorkItemVerifyConfirmationView }
  | {
      ok: false;
      code:
        | 'binding_not_found'
        | 'self_confirm_denied'
        | 'binding_not_verified'
        | 'binding_not_pending'
        | 'binding_superseded'
        | 'goal_digest_mismatch'
        | 'spec_digest_mismatch'
        | 'confirmation_revoked'
        | 'confirmation_not_current';
    };

/** #941 分片 3a（§7.4）：冻结交付清单入参。只收附件 id 与冻结报告 (bench, reportId) 引用，不收客户端自报摘要或路径。 */
export interface FreezeManifestReportRef {
  bench: string;
  reportId: number;
}

export interface FreezeManifestInput {
  attachmentIds: readonly number[];
  reports: readonly FreezeManifestReportRef[];
  frozenBy: string;
  idempotencyKey?: string;
}

export type FreezeManifestResult =
  | { ok: true; manifest: WorkItemVerifyManifestSummaryView; reused: boolean }
  | {
      ok: false;
      code:
        | 'item_not_ready'
        | 'manifest_empty'
        | 'manifest_limit_exceeded'
        | 'duplicate_attachment_ref'
        | 'duplicate_report_ref'
        | 'attachment_not_found'
        | 'attachment_digest_mismatch'
        | 'report_unavailable'
        | 'report_integrity_invalid'
        | 'idempotency_conflict'
        | 'revision_conflict';
    };

/** #941 分片 3b（§7.5）：手动触发的机器预检入参。只收触发人主体与幂等键；不收路径、home、CLI 参数或回调。 */
export interface TriggerEvidenceRunInput {
  runBy: string;
  bench: string;
  idempotencyKey?: string;
}

export type TriggerEvidenceRunResult =
  | { ok: true; run: WorkItemVerifyRunRefView; reused: boolean }
  | {
      ok: false;
      code:
        | 'item_not_ready'
        | 'no_active_binding'
        | 'no_frozen_manifest'
        | 'idempotency_conflict'
        | 'attachment_not_found'
        | 'attachment_digest_mismatch'
        // 提交物复制失败：不把本机路径带出去，只回这个代号（422）
        | 'submission_failed'
        // 市场工作区没配好 / 里面找不到这份 spec：过程问题，可重试（503）
        | 'no_workspace'
        | 'no_workspace_spec'
        | 'run_failed';
    };

/** run 的单次受控执行上限：超时按失败处理（可重试），不落引用。 */
const RUN_TIMEOUT_MS = 10 * 60_000;

export class WorkItemVerifyService extends Service {
  static Config = Config;
  private readonly listed: readonly string[];

  constructor(ctx: any, options: ReturnType<typeof Config.read>) {
    super(ctx, 'workItemVerify');
    this.listed = options.confirmers;
  }

  /** 确认人名单；空表示缺省（持全局属主授予的人） */
  confirmers(): readonly string[] { return this.listed; }

  /** 已经冻结进验收专用工作区的目标；没有返回 null */
  frozenGoal(itemId: string): { payload_sha256: string; material_id: string } | null {
    const row = db.prepare(
      "SELECT payload_sha256, material_id FROM work_item_verify_submissions WHERE item_id = ? AND workspace = 'verify' AND material_id IS NOT NULL"
    ).get(itemId) as { payload_sha256: string; material_id: string } | undefined;
    return row ?? null;
  }

  /** 这个人现在能不能确认最新候选（不含「他在不在确认人里」，那一条由调用方判） */
  confirmable(itemId: string, principal: string, confirmerCurrent: (principal: string) => boolean = () => false): boolean {
    const row = db.prepare('SELECT * FROM work_item_verify_spec_bindings WHERE item_id = ? ORDER BY revision DESC LIMIT 1')
      .get(itemId) as SpecBindingRow | undefined;
    return !!row && row.status === 'pending_confirm' && row.provenance_verified === 1 && row.submitted_by !== principal && adoptableConfirmation(row, readConfirmation(row.id, row.revision), confirmerCurrent);
  }

  /** 只读查询单件事项的目标验收绑定视图；不触发 CLI，不写任何表。actions 由调用方按看的人给。 */
  read(
    item: Pick<WorkItemRow, 'id' | 'priority'>,
    can: { submit_spec: boolean; confirm_spec: boolean; freeze_manifest?: boolean } = { submit_spec: false, confirm_spec: false, freeze_manifest: false },
    // 记下的确认人现在还算确认人吗；缺省不算（认不出就不采用）。名单撤销、人停用后，已有确认保留在库里，但不再被采用
    confirmerCurrent: (principal: string) => boolean = () => false,
    // #1422 复核必修 1：看的人的主体（user:…）。事项可见 ≠ 报告读权：清单里冻结的报告条目要按看的人
    // 逐条核 bench-store.report-read，读不了的只留总数（report_count 原值）不回条目。
    // 读不出主体（管理口令、本机命令行）按既有报告读接口同一判法处理：报告条目同样不给。
    viewerPrincipal?: string | null,
    reportBench: string | null = null,
  ): WorkItemVerifyView {
    const sub = db.prepare(
      'SELECT item_id, payload_sha256, material_id, attempts, next_at FROM work_item_verify_submissions WHERE item_id = ?'
    ).get(item.id) as SubmissionRow | undefined;

    const goalStatus = deriveGoalStatus(sub);
    const goal: WorkItemVerifyGoalView = {
      status: goalStatus,
      material_id: sub?.material_id ?? null,
      payload_sha256: sub?.payload_sha256 ?? null,
      priority: item.priority,
      attempts: sub?.attempts ?? 0,
    };

    const countRow = db.prepare(
      'SELECT COUNT(*) AS n FROM work_item_verify_spec_bindings WHERE item_id = ?'
    ).get(item.id) as { n: number };

    const latestRow = db.prepare(`
      SELECT id, item_id, revision, status, provenance_verified, goal_payload_sha256, goal_text_sha256,
             material_id, namespace_ref, spec_id, spec_version, spec_digest, trace_digest,
             submitted_by, author_principal, author_team, created_at, updated_at, check_reason, unjudged_json
      FROM work_item_verify_spec_bindings
      WHERE item_id = ?
      ORDER BY revision DESC
      LIMIT 1
    `).get(item.id) as SpecBindingRow | undefined;

    const activeRow = db.prepare(`
      SELECT id, item_id, revision, status, provenance_verified, goal_payload_sha256, goal_text_sha256,
             material_id, namespace_ref, spec_id, spec_version, spec_digest, trace_digest,
             submitted_by, author_principal, author_team, created_at, updated_at, check_reason, unjudged_json
      FROM work_item_verify_spec_bindings
      WHERE item_id = ? AND status = 'active'
      ORDER BY revision DESC
      LIMIT 1
    `).get(item.id) as SpecBindingRow | undefined;

    const readConfirm = (row: SpecBindingRow | undefined): SpecConfirmationRow | undefined => {
      if (!row) return undefined;
      return db.prepare(`
        SELECT binding_id, item_id, revision, goal_payload_sha256, spec_digest,
               confirmed_by, author_principal, auth_basis, confirmed_at, revoked_at, revoked_reason
        FROM work_item_verify_spec_confirmations
        WHERE binding_id = ? AND revision = ?
        LIMIT 1
      `).get(row.id, row.revision) as SpecConfirmationRow | undefined;
    };

    const latestBinding = latestRow ? toBindingView(latestRow, readConfirm(latestRow)) : null;
    const rawActiveBinding = activeRow
      ? (latestRow && activeRow.id === latestRow.id ? latestBinding : toBindingView(activeRow, readConfirm(activeRow)))
      : null;
    const activeBinding = rawActiveBinding && isConfirmationValidForBinding(rawActiveBinding, rawActiveBinding.confirmation)
      && !!rawActiveBinding.confirmation && confirmerCurrent(rawActiveBinding.confirmation.confirmed_by)
      ? rawActiveBinding
      : null;

    const manifestCountRow = db.prepare(
      'SELECT COUNT(*) AS n FROM work_item_verify_delivery_manifests WHERE item_id = ?'
    ).get(item.id) as { n: number };

    const latestManifestRow = db.prepare(`
      SELECT id, item_id, revision, digest, items_json, attachment_count, report_count, frozen_by, idempotency_key, created_at
      FROM work_item_verify_delivery_manifests
      WHERE item_id = ?
      ORDER BY revision DESC
      LIMIT 1
    `).get(item.id) as DeliveryManifestRow | undefined;

    const runRows = db.prepare(`
      SELECT id, binding_id, binding_revision, manifest_revision, manifest_digest, run_id,
             overall, failed_count, archive_sha256, archive_verified, policy_priority, adoption_status, created_at
      FROM work_item_verify_run_refs
      WHERE item_id = ? AND bench = ?
      ORDER BY created_at DESC, id DESC
      LIMIT ?
    `).all(item.id, reportBench, MAX_VERIFY_RUN_REFS) as RunRefRow[];

    // 有 active 行但确认人已不作数：停止采用（unverified），要重新挂、重新确认；确认记录和历史保留
    // 确认人不作数之后重挂了新修订：新修订在核对或待确认时，如实显示它的状态（checking_spec / pending_confirm），不再停在 unverified
    const retrying = !activeBinding && (latestBinding?.status === 'checking' || latestBinding?.status === 'pending_confirm');
    const machineState = rawActiveBinding && !activeBinding && !retrying
      ? 'unverified'
      : deriveVerifyMachineState({ goalStatus, activeBinding: retrying ? null : rawActiveBinding, latestBinding });

    // #1422 复核必修 1：报告条目按看的人的 bench-store.report-read 过滤（items_json 原样返回会带出台标识、
    // subject、content_sha256、来源视图名和行数——这是报告元信息，事项可见不等于报告读权，设计 §7）。
    // 读不出主体（管理口令、本机）按既有报告读接口同一判法（bench-views 对 admin-token 是 403）→ 条目不给。
    let manifestView: WorkItemVerifyManifestSummaryView | null = null;
    if (latestManifestRow) {
      manifestView = toManifestView(latestManifestRow);
      const reports = manifestView.items.filter((e): e is Extract<WorkItemVerifyManifestEntry, { kind: 'report' }> => e.kind === 'report');
      if (reports.length > 0) {
        const principalRow = viewerPrincipal
          ? svc<PrincipalService>('principals').get(viewerPrincipal)
          : null;
        const actor: JudgedActor | null = principalRow && principalRow.kind === 'person' && principalRow.status === 'active'
          ? { type: 'principal', id: principalRow.id, kind: principalRow.kind, status: principalRow.status, owner: principalRow.owner }
          : null;
        const readable = new Set<string>();
        if (actor) {
          for (const r of reports) {
            const bench = getBench(r.bench);
            if (bench && canBenchAction(actor, 'bench-store.report-read', bench)) readable.add(r.bench + ':' + r.report_id);
          }
        }
        manifestView = { ...manifestView, items: manifestView.items.filter((e) => e.kind !== 'report' || readable.has(e.bench + ':' + e.report_id)) };
      }
    }

    return {
      item_id: item.id,
      execution_enabled: false,
      machine_state: machineState,
      goal,
      active_binding: activeBinding,
      latest_binding: latestBinding,
      binding_count: countRow.n,
      latest_manifest: manifestView,
      manifest_count: manifestCountRow.n,
      runs: runRows.map(toRunRefView),
      actions: {
        // 和写入口同一个判法（work-item-access 的 verifySpecSubmitter / verifySpecConfirmer / verifyManifestFreezer）。run 仍不开放（分片 3b）
        submit_spec: can.submit_spec,
        confirm_spec: can.confirm_spec,
        freeze_manifest: can.freeze_manifest ?? false,
        run_verify: false,
      },
    };
  }

  /**
   * 挂一份判据候选（设计 §七.3 `POST .../verify/spec`）。谁能挂由路由按会话判。
   *
   * 目标摘要要等于本事项冻结进验收工作区的那一份。新修订停在 `checking`，等后台核来源；
   * 材料号、命名空间、作者归属由服务端填，判据摘要由核对结果填。同幂等键同内容返回原记录；同键异内容冲突。
   */
  bindSpec(item: Pick<WorkItemRow, 'id' | 'target_team'>, input: BindSpecInput): BindSpecResult {
    const goal = this.frozenGoal(item.id);
    if (!goal) return { ok: false, code: 'goal_not_frozen' };
    if (input.goalPayloadSha256 !== goal.payload_sha256) return { ok: false, code: 'goal_digest_mismatch' };

    const idempotencyKey = input.idempotencyKey ?? '';
    if (idempotencyKey !== '') {
      const seen = db.prepare(
        'SELECT * FROM work_item_verify_spec_bindings WHERE item_id = ? AND idempotency_key = ? AND check_version = 1'
      ).get(item.id, idempotencyKey) as SpecBindingRow | undefined;
      if (seen) {
        const same = seen.goal_payload_sha256 === input.goalPayloadSha256
          && seen.spec_id === input.specId
          && seen.spec_version === input.specVersion
          && seen.submitted_by === input.submittedBy;
        if (!same) return { ok: false, code: 'idempotency_conflict' };
        return { ok: true, binding: toBindingView(seen, readConfirmation(seen.id, seen.revision)) };
      }
    }

    const nextRow = db.prepare(
      'SELECT COALESCE(MAX(revision), 0) + 1 AS next FROM work_item_verify_spec_bindings WHERE item_id = ?'
    ).get(item.id) as { next: number };

    const id = 'wivb_' + randomBytes(9).toString('hex');
    const at = nowIso();
    try {
      db.prepare(`
        INSERT INTO work_item_verify_spec_bindings (
          id, item_id, revision, status, provenance_verified, goal_payload_sha256, material_id, namespace_ref,
          spec_id, spec_version, submitted_by, author_principal, author_team, idempotency_key, created_at, updated_at,
          check_version, check_next_at
        ) VALUES (?, ?, ?, 'checking', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
      `).run(
        id, item.id, nextRow.next, input.goalPayloadSha256, goal.material_id, VERIFY_NAMESPACE,
        input.specId, input.specVersion, input.submittedBy, input.submittedBy, item.target_team, idempotencyKey, at, at, Date.now(),
      );
    } catch (error) {
      // 并发下同事项的修订号由 UNIQUE(item_id, revision) 兜底：撞号即让调用方重试，不静默改写。
      if (String(error).includes('UNIQUE')) return { ok: false, code: 'revision_conflict' };
      throw error;
    }

    const row = db.prepare('SELECT * FROM work_item_verify_spec_bindings WHERE id = ?').get(id) as SpecBindingRow;
    return { ok: true, binding: toBindingView(row, undefined) };
  }

  /**
   * 确认一份来源已核的候选（设计 §七.3 `POST .../verify/spec/:bindingId/confirm`），确认即采用（2c-2，统筹按 10:56 帖放行）。
   * 谁能确认由路由按会话判（认得出、启用、在确认人名单、看得到事项）。
   *
   * 拒：挂的人确认自己的、来源没核过、已经有更新的修订、目标或判据摘要对不上。通过后在同一个事务里：落确认记录、
   * 这件事项原有的 active 置 superseded、这份候选 pending_confirm → active（表上「每事项至多一条 active」「active 必须来源已核」兜底）。
   * 已采用的候选再确认：返回原记录，不二次改状态；原确认人现在已不作数则拒（confirmation_not_current），要重新挂、重新确认。
   * 不调用 run/archive，不产生事项 verify/return 事实，不改事项状态。
   */
  confirmSpec(item: Pick<WorkItemRow, 'id'>, input: ConfirmSpecInput): ConfirmSpecResult {
    const row = db.prepare(
      'SELECT * FROM work_item_verify_spec_bindings WHERE id = ? AND item_id = ? AND revision = ?'
    ).get(input.bindingId, item.id, input.revision) as SpecBindingRow | undefined;
    if (!row) return { ok: false, code: 'binding_not_found' };
    if (input.confirmedBy === row.submitted_by) return { ok: false, code: 'self_confirm_denied' };
    if (row.provenance_verified !== 1) return { ok: false, code: 'binding_not_verified' };
    const existing = readConfirmation(row.id, row.revision);
    const digestProblem = (): 'goal_digest_mismatch' | 'spec_digest_mismatch' | null => {
      if (input.goalPayloadSha256 !== row.goal_payload_sha256 || this.frozenGoal(item.id)?.payload_sha256 !== row.goal_payload_sha256) return 'goal_digest_mismatch';
      if (input.specDigest !== row.spec_digest) return 'spec_digest_mismatch';
      return null;
    };
    const done = (r: SpecBindingRow, c: SpecConfirmationRow | undefined): ConfirmSpecResult => {
      const view = toConfirmationView(c);
      const binding = toBindingView(r, c);
      return view ? { ok: true, binding, confirmation: view } : { ok: true, binding };
    };

    if (row.status === 'active' && existing) {
      const bad = digestProblem();
      if (bad) return { ok: false, code: bad };
      if (existing.revoked_at !== '') return { ok: false, code: 'confirmation_revoked' };
      if (!input.confirmerCurrent(existing.confirmed_by)) return { ok: false, code: 'confirmation_not_current' };
      return done(row, existing);
    }
    if (row.status !== 'pending_confirm') return { ok: false, code: 'binding_not_pending' };
    const newer = db.prepare('SELECT 1 AS x FROM work_item_verify_spec_bindings WHERE item_id = ? AND revision > ? LIMIT 1').get(item.id, row.revision);
    if (newer) return { ok: false, code: 'binding_superseded' };
    const bad = digestProblem();
    if (bad) return { ok: false, code: bad };
    if (existing && existing.revoked_at !== '') return { ok: false, code: 'confirmation_revoked' };
    // 2c-1 时代的旧确认补采用：旧确认要对得上这条候选（摘要、非作者），原确认人现在要仍作数（统筹 17:35Z 裁定第 4 条：名单撤销后，已有确认不再可采用）
    if (!adoptableConfirmation(row, existing, input.confirmerCurrent)) return { ok: false, code: 'confirmation_not_current' };

    const at = nowIso();
    db.exec('BEGIN IMMEDIATE');
    try {
      // 2c-1 时代落下的「已确认、仍待确认」记录：沿用原确认记录，只补上采用这一步
      if (!existing) {
        db.prepare(`
          INSERT INTO work_item_verify_spec_confirmations (
            binding_id, item_id, revision, goal_payload_sha256, spec_digest,
            confirmed_by, author_principal, auth_basis, confirmed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          row.id, item.id, row.revision, row.goal_payload_sha256, row.spec_digest,
          input.confirmedBy, row.author_principal, input.authBasis, at,
        );
      }
      db.prepare("UPDATE work_item_verify_spec_bindings SET status = 'superseded', updated_at = ? WHERE item_id = ? AND status = 'active' AND id <> ?")
        .run(at, item.id, row.id);
      const adopted = db.prepare("UPDATE work_item_verify_spec_bindings SET status = 'active', updated_at = ? WHERE id = ? AND status = 'pending_confirm' AND provenance_verified = 1")
        .run(at, row.id);
      if (adopted.changes !== 1) throw new Error('adopt_conflict');
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* 事务已经不在了 */ }
      if (String(error).includes('adopt_conflict') || String(error).includes('UNIQUE')) return { ok: false, code: 'binding_not_pending' };
      throw error;
    }

    const now = db.prepare('SELECT * FROM work_item_verify_spec_bindings WHERE id = ?').get(row.id) as SpecBindingRow;
    return done(now, readConfirmation(row.id, row.revision));
  }

  /**
   * #941 分片 3a（docs/task-goal-verify-design.md §7.2/§7.4）：
   * 在事项处于 ready 状态时，按原读权把事项附件（sha256）与冻结报告（模板/来源视图版本、sha、行数）冻结成带修订的不可变清单。
   * 越权或不存在的材料一律拒收且不落半条、不泄露对象存在性；同键同摘要幂等返回原修订；同键异内容冲突；显式重冻另存新修订。
   * 不调 ygl，不写事项 verify/return 事实，不改事项状态。
   */
  async freezeManifest(item: Pick<WorkItemRow, 'id' | 'state' | 'source_ref'>, input: FreezeManifestInput): Promise<FreezeManifestResult> {
    if (item.state !== 'ready') return { ok: false, code: 'item_not_ready' };
    if (input.attachmentIds.length === 0 && input.reports.length === 0) return { ok: false, code: 'manifest_empty' };
    if (input.attachmentIds.length > MAX_MANIFEST_ATTACHMENTS || input.reports.length > MAX_MANIFEST_REPORTS) {
      return { ok: false, code: 'manifest_limit_exceeded' };
    }

    const seenAttachments = new Set<number>();
    for (const aid of input.attachmentIds) {
      if (seenAttachments.has(aid)) return { ok: false, code: 'duplicate_attachment_ref' };
      seenAttachments.add(aid);
    }

    const principal = svc<PrincipalService>('principals').get(input.frozenBy);
    if (!principal || principal.kind !== 'person' || principal.status !== 'active') {
      return { ok: false, code: 'report_unavailable' };
    }
    const actor: JudgedActor = {
      type: 'principal',
      id: principal.id,
      kind: principal.kind,
      status: principal.status,
      owner: principal.owner,
    };

    const entries: WorkItemVerifyManifestEntry[] = [];

    // 1. 事项附件：仅接受已绑定到当前事项（event_id === item.source_ref）的附件，复算落盘文件字节 sha256 与大小
    const uploadBase = resolve(join(dataDir, 'uploads')) + sep;
    for (const aid of input.attachmentIds) {
      const a = attachmentById(aid);
      if (!a || !item.source_ref || a.event_id !== item.source_ref || !SHA256_HEX.test(a.sha256)) {
        return { ok: false, code: 'attachment_not_found' };
      }
      const abs = resolve(dataDir, a.path);
      if (!abs.startsWith(uploadBase)) return { ok: false, code: 'attachment_not_found' };
      let st: ReturnType<typeof statSync>;
      try { st = statSync(abs); } catch { return { ok: false, code: 'attachment_not_found' }; }
      if (!st.isFile()) return { ok: false, code: 'attachment_not_found' };
      let actual: { sha256: string; size: number };
      try { actual = await hashFileSha256(abs); } catch { return { ok: false, code: 'attachment_not_found' }; }
      if (actual.size !== a.size || actual.sha256 !== a.sha256) {
        return { ok: false, code: 'attachment_digest_mismatch' };
      }
      entries.push({
        kind: 'attachment',
        attachment_id: a.id,
        event_id: a.event_id,
        name: a.name,
        mime: a.mime,
        size: a.size,
        sha256: a.sha256,
      });
    }

    // 2. 冻结报告：先按调用方自己的 bench-store.report-read 原读权判定（无权或台未登记时不打开台库，统一返回 report_unavailable 避免存在性泄露）
    const seenReports = new Set<string>();
    for (const ref of input.reports) {
      const bench = getBench(ref.bench);
      if (!bench || !canBenchAction(actor, 'bench-store.report-read', bench)) {
        return { ok: false, code: 'report_unavailable' };
      }
      const rkey = `${bench.slug}:${ref.reportId}`;
      if (seenReports.has(rkey)) return { ok: false, code: 'duplicate_report_ref' };
      seenReports.add(rkey);
      if (!benchStoreExists(bench.slug)) return { ok: false, code: 'report_unavailable' };
      const got = await (await benchStore(bench.slug)).reportGet(ref.reportId);
      if (!got) return { ok: false, code: 'report_unavailable' };
      const r = got.report;
      if (!SHA256_HEX.test(r.content_sha256) || !SHA256_HEX.test(r.template_sha256)) {
        return { ok: false, code: 'report_integrity_invalid' };
      }
      const bodySha = createHash('sha256').update(r.body, 'utf8').digest('hex');
      if (bodySha !== r.content_sha256) return { ok: false, code: 'report_integrity_invalid' };
      const sources = parseReportSources(r.sources);
      if (!sources) return { ok: false, code: 'report_integrity_invalid' };
      entries.push({
        kind: 'report',
        bench: bench.slug,
        report_id: r.id,
        dimension_id: r.dimension_id,
        template_version: r.template_version,
        template_sha256: r.template_sha256,
        binding_version: r.binding_version,
        subject: r.subject,
        content_sha256: r.content_sha256,
        sources,
        created_at: r.created_at,
      });
    }

    const normalized = normalizeManifestEntries(entries);
    const digest = canonicalManifestDigest(normalized);
    const itemsJson = JSON.stringify(normalized);
    const key = input.idempotencyKey ?? '';
    const at = nowIso();
    const id = 'wivm_' + randomBytes(9).toString('hex');

    db.exec('BEGIN IMMEDIATE');
    try {
      // 事务内再核事项仍在 ready（防异步读附件/报告期间事项状态迁移的 TOCTOU）
      const liveItem = db.prepare('SELECT state FROM work_items WHERE id = ?').get(item.id) as { state: string } | undefined;
      if (!liveItem || liveItem.state !== 'ready') {
        db.exec('ROLLBACK');
        return { ok: false, code: 'item_not_ready' };
      }
      if (key !== '') {
        const dup = db.prepare(
          'SELECT id, item_id, revision, digest, items_json, attachment_count, report_count, frozen_by, idempotency_key, created_at FROM work_item_verify_delivery_manifests WHERE item_id = ? AND idempotency_key = ? LIMIT 1'
        ).get(item.id, key) as DeliveryManifestRow | undefined;
        if (dup) {
          db.exec('COMMIT');
          if (dup.digest === digest) return { ok: true, manifest: toManifestView(dup), reused: true };
          return { ok: false, code: 'idempotency_conflict' };
        }
      }
      const nextRev = ((db.prepare('SELECT MAX(revision) AS n FROM work_item_verify_delivery_manifests WHERE item_id = ?').get(item.id) as { n: number | null }).n ?? 0) + 1;
      db.prepare(`
        INSERT INTO work_item_verify_delivery_manifests (
          id, item_id, revision, digest, items_json, attachment_count, report_count, frozen_by, idempotency_key, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, item.id, nextRev, digest, itemsJson, input.attachmentIds.length, input.reports.length, input.frozenBy, key, at);
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* 事务已经不在了 */ }
      if (String(error).includes('UNIQUE') || String(error).includes('不能用同一个键覆盖')) {
        return { ok: false, code: 'revision_conflict' };
      }
      throw error;
    }

    const saved = db.prepare(
      'SELECT id, item_id, revision, digest, items_json, attachment_count, report_count, frozen_by, idempotency_key, created_at FROM work_item_verify_delivery_manifests WHERE id = ?'
    ).get(id) as DeliveryManifestRow;
    return { ok: true, manifest: toManifestView(saved), reused: false };
  }

  /**
   * #941 分片 3b（§7.5，手动触发的机器预检）：对当前采用的绑定 + 最新冻结清单跑一次 verify run，只把结果当证据存进
   * run 引用（adoption_status 恒 evidence_only）；不产生事项 verify/return 事实、不改事项状态、不调度重跑。
   *
   * 前置（不满足一律不调 CLI）：事项 ready；有被采用的绑定（active 且确认人现仍作数，与 read() 同口径，由调用方传入
   * confirmerCurrent）；有冻结清单（3a）。幂等：同键须对同一绑定+清单且同触发人，一致则复用原引用不重跑，不一致报冲突。
   *
   * 受控输入（§7.4；12-08 复核后口径）：附件从 uploads 复算摘要后只读复制进受控运行区 tmp/verify-runs/<runId>/submission/，
   * 作为 verify run 的 --submission；数据库是**最小快照**（只导判据声明要读的表，不需要就是空库），跑完/失败都删；
   * spec 在市场配置的 ygl 工作区里跑（CLI 要在那里找 specs/<spec_id>/），归档复制进运行区后对副本核验；报告不导出正文；
   * CLI 走最小 env 白名单并强制 YGL_VERIFY_ALLOW_CMD 为空（与 1b 的 submit 同款），固定参数数组，不透传
   * home/路径/回调 URL。单次 10 分钟超时、8MB 输出上限；超时/CLI 缺失/退出码不可解析不落引用，返回 run_failed 可重试。
   *
   * 结果归类（§7.5 表）：overall 按报告如实记（PASS/FAIL/NEEDS-MATERIAL/ERROR/UNKNOWN 之外一律 UNKNOWN）；
   * 归档核验：archive verify 对运行区里的副本通过，且两边 archive_sha256（去 sha256: 前缀）逐字相等、archive_id 相同，
   * 才 archive_verified=1；坏包/核验不过/摘要或 id 不一致 → 引用照存但
   * adoption_status=ignored_unverified（读面显示「判不了」，不进入后续任何自动采纳）。
   */
  /** #941 收尾（c851f6e4 第 3 件）：这件事项最近一次归档核过的 run 引用的 overall；没有核过的返回 null。
   *  人点验收/打回与机器判定不一致的判定（override 留痕）用；SQL 只在 services/ 里（tech-route 的 sql-outside-services 预算）。 */
  latestVerifiedRunOverall(itemId: string): string | null {
    const row = db.prepare(
      'SELECT overall FROM work_item_verify_run_refs WHERE item_id = ? AND archive_verified = 1 ORDER BY created_at DESC, id DESC LIMIT 1'
    ).get(itemId) as { overall: string } | undefined;
    return row?.overall ?? null;
  }

  async triggerEvidenceRun(
    item: Pick<WorkItemRow, 'id' | 'priority'>,
    input: TriggerEvidenceRunInput,
    confirmerCurrent: (principal: string) => boolean = () => false,
  ): Promise<TriggerEvidenceRunResult> {
    const live = db.prepare('SELECT id, state FROM work_items WHERE id = ?').get(item.id) as { id: string; state: string } | undefined;
    if (!live || live.state !== 'ready') return { ok: false, code: 'item_not_ready' };

    const bindingRow = db.prepare(
      "SELECT id, item_id, revision, status, provenance_verified, goal_payload_sha256, goal_text_sha256, material_id, namespace_ref, spec_id, spec_version, spec_digest, trace_digest, submitted_by, author_principal, author_team, created_at, updated_at, check_reason, unjudged_json FROM work_item_verify_spec_bindings WHERE item_id = ? AND status = 'active' ORDER BY revision DESC LIMIT 1"
    ).get(item.id) as SpecBindingRow | undefined;
    const confirmRow = bindingRow
      ? db.prepare('SELECT binding_id, item_id, revision, goal_payload_sha256, spec_digest, confirmed_by, author_principal, auth_basis, confirmed_at, revoked_at, revoked_reason FROM work_item_verify_spec_confirmations WHERE binding_id = ? AND revision = ? LIMIT 1')
          .get(bindingRow.id, bindingRow.revision) as SpecConfirmationRow | undefined
      : undefined;
    const bindingView = bindingRow ? toBindingView(bindingRow, confirmRow) : null;
    const activeBinding = bindingView && isConfirmationValidForBinding(bindingView, bindingView.confirmation)
      && !!bindingView.confirmation && confirmerCurrent(bindingView.confirmation.confirmed_by)
      ? bindingView
      : null;
    if (!activeBinding) return { ok: false, code: 'no_active_binding' };

    const manifestRow = db.prepare(
      'SELECT id, item_id, revision, digest, items_json, attachment_count, report_count, frozen_by, idempotency_key, created_at FROM work_item_verify_delivery_manifests WHERE item_id = ? ORDER BY revision DESC LIMIT 1'
    ).get(item.id) as DeliveryManifestRow | undefined;
    if (!manifestRow) return { ok: false, code: 'no_frozen_manifest' };

    const idempotencyKey = input.idempotencyKey ?? '';
    if (idempotencyKey !== '') {
      const dup = db.prepare(
        'SELECT id, binding_id, binding_revision, manifest_revision, manifest_digest, run_id, overall, failed_count, archive_sha256, archive_verified, policy_priority, adoption_status, run_by, idempotency_key, created_at, item_id, bench FROM work_item_verify_run_refs WHERE item_id = ? AND idempotency_key = ? LIMIT 1'
      ).get(item.id, idempotencyKey) as RunRefRow | undefined;
      if (dup) {
        const same = dup.binding_id === activeBinding.id && dup.manifest_revision === manifestRow.revision && dup.run_by === input.runBy && dup.bench === input.bench;
        if (!same) return { ok: false, code: 'idempotency_conflict' };
        return { ok: true, run: toRunRefView(dup), reused: true };
      }
    }

    // 受控运行区（设计 §7.4；12-08 复核后口径）：
    //   submission/  清单附件按清单记的名字只读复制进来，作为 verify run 的 --submission
    //   snapshot.db  最小快照：只导出判据声明里要读的表（用不到库就是空库），跑完/失败都删
    // archive verify 也在市场工作区里跑（真实 CLI 要求 home 已 db init）；核的是运行区里的副本，所以与工作区无关
    // verify run 本身必须跑在**冻结这份 spec 的工作区**里（CLI 要读该工作区的 specs/<spec_id>/），
    // 所以 home 用市场配置的 YGL_HOME；跑完把归档复制进本运行区，再对副本做 archive verify。
    const refId = 'wivrr_' + randomBytes(9).toString('hex');
    const workRoot = join(dataDir, 'tmp', 'verify-runs', refId);
    const submissionDir = join(workRoot, 'submission');
    const snapshotPath = join(workRoot, 'snapshot.db');
    mkdirSync(submissionDir, { recursive: true });

    /** 收尾：快照一律删（成功、失败、提前返回都走这里），不留整库副本 */
    const dropSnapshot = (): void => { try { rmSync(snapshotPath, { force: true }); } catch { /* 删不掉也不改变结论 */ } };

    try {
      // 提交物：清单里的名字就是 CLI 看到的名字；重名按 attachment id 加后缀，复制异常一律转成结构化错误
      const uploadBase = resolve(join(dataDir, 'uploads')) + sep;
      const usedNames = new Set<string>();
      for (const entry of parseManifestItems(manifestRow.items_json)) {
        if (entry.kind !== 'attachment') continue;
        const a = attachmentById(entry.attachment_id);
        if (!a) return { ok: false, code: 'attachment_not_found' };
        const abs = resolve(dataDir, a.path);
        if (!abs.startsWith(uploadBase)) return { ok: false, code: 'attachment_not_found' };
        const actual = await hashFileSha256(abs);
        if (actual.sha256 !== a.sha256 || actual.size !== a.size) return { ok: false, code: 'attachment_digest_mismatch' };
        let name = sanitizeSubmissionName(a.name, a.id);
        if (usedNames.has(name)) name = qualifiedSubmissionName(a.name, a.id);
        usedNames.add(name);
        try {
          const target = join(submissionDir, name);
          copyFileSync(abs, target);
          chmodSync(target, 0o444); // 只读副本：跑的时候 CLI 改不动
        } catch {
          // 不把本机路径带出去（本入口声明响应不含本机路径）
          return { ok: false, code: 'submission_failed' };
        }
      }

      // 最小快照：先看这份 spec 实际读哪些表，只导这些；一张都不读就是空库
      const home = yglHome();
      if (!home) return { ok: false, code: 'no_workspace' };
      const spec = readSpecFromWorkspace(home, activeBinding.spec_id);
      if (!spec) return { ok: false, code: 'no_workspace_spec' };
      try {
        exportTablesToSnapshot(snapshotPath, tablesOfSpec(spec));
      } catch {
        return { ok: false, code: 'run_failed' };
      }

      // 跑：固定参数数组；--db 指最小快照，--submission 指受控副本；home 必须是冻结这份 spec 的工作区
      const runResult = await execYgl(['verify', 'run', activeBinding.spec_id, '--db', snapshotPath, '--submission', submissionDir, '--json'], {
        timeoutMs: RUN_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, home,
        env: { ...passEnv(['PATH', 'SystemRoot', 'TMPDIR', 'TEMP', 'TMP']), YGL_VERIFY_ALLOW_CMD: '' },
      });

      // 报告解析：overall/summary.fail 只认枚举与数字，其余一律按「判不了」落 UNKNOWN。
      const report = (runResult.json ?? null) as {
        overall?: unknown; run_id?: unknown; summary?: { fail?: unknown };
        archive?: { path?: unknown; archive_sha256?: unknown; archive_id?: unknown } | null;
      } | null;
      const overallRaw = typeof report?.overall === 'string' ? report.overall : '';
      const overall = (VERIFY_RUN_OVERALLS as readonly string[]).includes(overallRaw) ? (overallRaw as VerifyRunOverall) : 'UNKNOWN';
      const failedCount = typeof report?.summary?.fail === 'number' && Number.isSafeInteger(report.summary.fail) && report.summary.fail >= 0 ? report.summary.fail : 0;
      const cliRunId = typeof report?.run_id === 'string' && report.run_id !== '' ? report.run_id : null;
      // 运行本身没成（CLI 缺失/超时/退出码异常且没有可解析报告）：不落引用，可重试。
      if (!runResult.ok || !cliRunId) return { ok: false, code: 'run_failed' };

      // 归档核验：把归档复制进本运行区，对副本做 archive verify；两边 archive_sha256（去 sha256: 前缀后）
      // 逐字相等**且** archive_id 相同才算核过。只核「命令没报错」不算。
      let archiveVerified = 0;
      let archiveSha = '';
      const archivePathRaw = typeof report?.archive?.path === 'string' ? report.archive.path : '';
      const runArchiveSha = digestOf(report?.archive?.archive_sha256);
      const runArchiveId = typeof report?.archive?.archive_id === 'string' ? report.archive.archive_id : '';
      if (archivePathRaw !== '' && runArchiveSha !== '' && runArchiveId !== '') {
        let localArchive = '';
        try {
          localArchive = join(workRoot, 'archive.zip');
          copyFileSync(resolve(archivePathRaw), localArchive);
        } catch {
          localArchive = ''; // 归档搬不进运行区就不核（引用照存，读面显示「判不了」）
        }
        if (localArchive !== '') {
          const archiveResult = await execYgl(['verify', 'archive', 'verify', localArchive, '--json'], {
            timeoutMs: RUN_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, home,
            env: { ...passEnv(['PATH', 'SystemRoot', 'TMPDIR', 'TEMP', 'TMP']), YGL_VERIFY_ALLOW_CMD: '' },
          });
          const archive = (archiveResult.json ?? null) as { ok?: unknown; archive_sha256?: unknown; archive_id?: unknown } | null;
          const verifiedSha = digestOf(archive?.archive_sha256);
          const verifiedId = typeof archive?.archive_id === 'string' ? archive.archive_id : '';
          if (archiveResult.ok && archive?.ok === true && verifiedSha !== '' && verifiedSha === runArchiveSha
            && verifiedId !== '' && verifiedId === runArchiveId) {
            archiveVerified = 1;
            archiveSha = verifiedSha;
          }
        }
      }
      // 坏包/核验不过/摘要或 id 不一致：引用照存（保历史），adoption_status=ignored_unverified —— 读面「判不了」。
      const adoptionStatus: VerifyAdoptionStatus = archiveVerified === 1 ? 'evidence_only' : 'ignored_unverified';

      const at = nowIso();
      try {
        db.prepare(`
          INSERT INTO work_item_verify_run_refs (
            id, item_id, binding_id, binding_revision, manifest_revision, manifest_digest, run_id, overall, failed_count,
            archive_sha256, archive_verified, policy_priority, adoption_status, run_by, idempotency_key, created_at, bench
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?)
        `).run(
          refId, item.id, activeBinding.id, activeBinding.revision, manifestRow.revision, manifestRow.digest,
          cliRunId, overall, failedCount, archiveSha, archiveVerified, adoptionStatus, input.runBy, idempotencyKey, at, input.bench,
        );
      } catch (error) {
        // 幂等键部分唯一索引兜底并发：同键撞上时读回先落的那行，一致则复用，不一致冲突。
        if (!String(error).includes('UNIQUE')) throw error;
        const winner = db.prepare('SELECT * FROM work_item_verify_run_refs WHERE item_id = ? AND idempotency_key = ? LIMIT 1')
          .get(item.id, idempotencyKey) as RunRefRow | undefined;
        if (!winner) throw error;
        const same = winner.binding_id === activeBinding.id && winner.manifest_revision === manifestRow.revision && winner.run_by === input.runBy && winner.bench === input.bench;
        if (!same) return { ok: false, code: 'idempotency_conflict' };
        return { ok: true, run: toRunRefView(winner), reused: true };
      }

      const saved = db.prepare('SELECT * FROM work_item_verify_run_refs WHERE id = ?').get(refId) as RunRefRow;
      return { ok: true, run: toRunRefView(saved), reused: false };
    } finally {
      // 成功、失败、提前返回一律删最小快照：不留库副本
      dropSnapshot();
    }
  }
}
