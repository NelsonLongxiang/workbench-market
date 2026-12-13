/**
 * #941 分片 3c（docs/task-goal-verify-design.md §7.5 处置表 + §六 分片 4）：已定的自动策略与元验证器。
 *
 * 只做两件事：
 *   一、采纳（adoptRun）：把一条 3b 落的 evidence_only run 引用，按已定政策变成事项上的一条 verify/return 事实。
 *       政策（属主 2026-11-22 定）：只有 P2/P3 自动；PASS 至多一条 verify；FAIL 至多三次自动 return，第 4 次起转人工；
 *       NEEDS-MATERIAL / ERROR / 网关不可用 / 未核归档 / 不是当前精确绑定一律不采纳、不消耗那三次。
 *       一切采集都经 items.apply(fact)——不另造写状态的路径；事实 id 就是 run 引用 id，重复采纳天然去重。
 *   二、元验证（auditM7）：核三类不变量，返回问题清单（不写库）：
 *       ① 自动 done 都有当前绑定且归档核过的 PASS run；自动 return 只认 FAIL 且同事项不超过三次；
 *       ② 人点的 done 要么有 PASS run、要么带理由；
 *       ③ P0/P1 没有任何一条自动执行的事实。
 *
 * 开关 WM_WORK_ITEM_VERIFY_AUTO_POLICY 缺省 off：关着的时候一切照旧，结果只当证据（3b 的原样）。
 */
import { Service } from '@deepseek-ai/cordis';
import { db } from '../db.ts';
import { defineConfig, str } from '../config.ts';
import { svc } from '../context.ts';
import { TERMINAL, type Fact, type WorkItemService } from './work-item.ts';

const RUN_KEEP_MS = 90 * 86_400_000;
// 只认成功进入当前终态的状态迁移。晚到回执的同态日志不改变锚点。
// SQLite 将历史空格格式和 ISO UTC 格式都转换为数值。缺迁移或时间无法解析时保留引用。
const expiredRunItem = `w.state IN (${TERMINAL.map(() => '?').join(', ')}) AND julianday((
  SELECT l.at FROM work_item_log l
  WHERE l.item_id = w.id AND l.rejected = '' AND l.to_state = w.state AND l.from_state <> l.to_state
  ORDER BY l.seq DESC LIMIT 1
)) <= julianday(?)`;
const retentionParams = (at: number) => [...TERMINAL, new Date(at - RUN_KEEP_MS).toISOString()];

export function pruneExpiredVerifyRuns(at = Date.now()): number {
  return Number(db.prepare(`DELETE FROM work_item_verify_run_refs WHERE item_id IN (SELECT w.id FROM work_items w WHERE ${expiredRunItem})`)
    .run(...retentionParams(at)).changes);
}

export const Config = defineConfig((env) => ({ autoPolicy: str(env.WM_WORK_ITEM_VERIFY_AUTO_POLICY).trim() === 'on' }));

/** 同一事项最多自动打回几次（属主 2026-11-22 定） */
export const MAX_AUTO_RETURNS = 3;
/** 自动执行只在这两个优先级上（P0/P1 从不自动） */
export const AUTO_PRIORITIES = ['P2', 'P3'] as const;
/** 自动采纳写进事实的 source：审计按它把「机器执行的」和人点的分开 */
export const AUTO_POLICY_SOURCE = 'work-item-verify';

type RunRefRow = {
  id: string;
  item_id: string;
  binding_id: string;
  binding_revision: number;
  manifest_revision: number;
  manifest_digest: string;
  run_id: string;
  overall: string;
  failed_count: number;
  archive_verified: number;
  adoption_status: string;
};

type BindingRow = { id: string; revision: number; status: string; spec_digest: string };

export type AdoptOutcome =
  | { ok: true; action: 'verified' | 'returned' | 'skipped'; reason?: string; adoption_status: string }
  | { ok: false; reason: 'unknown_run' | 'item_not_ready' | 'policy_off' | 'priority_not_automatic' | 'not_current_binding' | 'not_machine_judged' | 'already_adopted' | 'auto_return_limit' };

export class WorkItemVerifyPolicyService extends Service {
  static Config = Config;
  private readonly enabled: boolean;

  constructor(ctx: any, options: ReturnType<typeof Config.read>) {
    super(ctx, 'workItemVerifyPolicy');
    this.enabled = options.autoPolicy;
  }

  /** 开关当前是开是关（读面与测试都用这一处） */
  autoPolicyEnabled(): boolean { return this.enabled; }

  /** 这件事项已经自动打回几次（按写进事实的 source 数，不看阶段） */
  autoReturnCount(itemId: string): number {
    return (db.prepare(
      "SELECT COUNT(*) AS n FROM work_item_log WHERE item_id = ? AND fact = 'return' AND fact_source = ? AND rejected = ''"
    ).get(itemId, AUTO_POLICY_SOURCE) as { n: number }).n;
  }

  /**
   * 采纳一条 run 引用（§7.5 处置表）。只在该引用是「当前精确绑定 + 归档核过 + 机器判的」时才动事项。
   * 事务内再核一次 ready / 绑定 / 开关 / 优先级（设计：采纳事务再比对，冲突则重核而不沿旧自动授权执行）。
   */
  adoptRun(itemId: string, runRefId: string): AdoptOutcome {
    const run = db.prepare(
      'SELECT id, item_id, binding_id, binding_revision, manifest_revision, manifest_digest, run_id, overall, failed_count, archive_verified, adoption_status FROM work_item_verify_run_refs WHERE id = ? AND item_id = ?'
    ).get(runRefId, itemId) as RunRefRow | undefined;
    if (!run) return { ok: false, reason: 'unknown_run' };
    // 已经采纳过：直接答原状（同一次 run 只采纳一次）
    if (run.adoption_status === 'adopted_verify' || run.adoption_status === 'adopted_return') {
      return { ok: true, action: 'skipped', reason: 'already_adopted', adoption_status: run.adoption_status };
    }
    if (!this.enabled) return { ok: false, reason: 'policy_off' };
    // 只有 PASS / FAIL 且归档核过才算「机器判的」；NEEDS-MATERIAL / ERROR / UNKNOWN / 未核不采纳（也不消耗三次）
    const machineJudged = (run.overall === 'PASS' || run.overall === 'FAIL') && run.archive_verified === 1;
    if (!machineJudged) return { ok: false, reason: 'not_machine_judged' };

    const items = svc<WorkItemService>('workItems');
    const item = items.get(itemId);
    if (!item) return { ok: false, reason: 'unknown_run' };
    if (item.state !== 'ready') return { ok: false, reason: 'item_not_ready' };
    if (!(AUTO_PRIORITIES as readonly string[]).includes(String(item.priority ?? ''))) {
      return { ok: false, reason: 'priority_not_automatic' };
    }
    // 当前绑定必须就是这条引用指向的那一个修订（旧目标/spec 的结论不采纳）
    const active = db.prepare(
      "SELECT id, revision, status, spec_digest FROM work_item_verify_spec_bindings WHERE item_id = ? AND status = 'active' ORDER BY revision DESC LIMIT 1"
    ).get(itemId) as BindingRow | undefined;
    if (!active || active.id !== run.binding_id || active.revision !== run.binding_revision) {
      return { ok: false, reason: 'not_current_binding' };
    }

    if (run.overall === 'PASS') {
      const fact: Fact = {
        kind: 'verify', source: AUTO_POLICY_SOURCE, id: runRefId, actor: 'market',
        summary: '机器验收通过（ygl verify，run ' + run.run_id + '）',
      };
      const out = items.apply(itemId, fact);
      if (!out.ok) return { ok: false, reason: out.reason === 'terminal' ? 'item_not_ready' : 'not_current_binding' };
      db.prepare("UPDATE work_item_verify_run_refs SET adoption_status = 'adopted_verify' WHERE id = ?").run(runRefId);
      return { ok: true, action: 'verified', adoption_status: 'adopted_verify' };
    }

    // FAIL：最多三次自动打回，第 4 次起转人工（不加第 4 条自动 return，也不假装采纳）
    if (this.autoReturnCount(itemId) >= MAX_AUTO_RETURNS) {
      return { ok: false, reason: 'auto_return_limit' };
    }
    const fact: Fact = {
      kind: 'return', source: AUTO_POLICY_SOURCE, id: runRefId, actor: 'market',
      reason: '机器判定未通过（ygl verify，run ' + run.run_id + '，未过 ' + run.failed_count + ' 条判据）',
    };
    const out = items.apply(itemId, fact);
    if (!out.ok) return { ok: false, reason: out.reason === 'terminal' ? 'item_not_ready' : 'not_current_binding' };
    db.prepare("UPDATE work_item_verify_run_refs SET adoption_status = 'adopted_return' WHERE id = ?").run(runRefId);
    return { ok: true, action: 'returned', adoption_status: 'adopted_return' };
  }

  /**
   * M7 元验证器（设计 §M7，新写）：只读扫库，核三类不变量，返回问题清单。不修、不写。
   * 每条问题都带上事项与依据（run 引用 id / 事实 id），交给页面或启动自检用。
   */
  auditM7(at = Date.now()): { problems: { code: string; item_id: string; detail: string }[]; checked: number } {
    const problems: { code: string; item_id: string; detail: string }[] = [];
    const doneFacts = db.prepare(
      `SELECT l.item_id, l.fact, l.fact_source, l.fact_id, l.actor, w.priority, (${expiredRunItem}) AS expired FROM work_item_log l JOIN work_items w ON w.id = l.item_id WHERE l.rejected = '' AND l.fact IN ('verify', 'return')`
    ).all(...retentionParams(at)) as { item_id: string; fact: string; fact_source: string; fact_id: string; actor: string; priority: string; expired: number }[];

    for (const f of doneFacts) {
      const automatic = f.fact_source === AUTO_POLICY_SOURCE;
      // ③ P0/P1 没有任何一条自动执行的事实
      if (automatic && (f.priority === 'P0' || f.priority === 'P1')) {
        problems.push({ code: 'auto_on_p0_p1', item_id: f.item_id, detail: f.fact + ' by ' + f.fact_source + ' on ' + f.priority });
        continue;
      }
      if (automatic) {
        // ① 自动 done 必须有当前绑定且归档核过的 PASS run；自动 return 只认 FAIL run
        const run = db.prepare('SELECT overall, archive_verified, run_id FROM work_item_verify_run_refs WHERE id = ?').get(f.fact_id) as { overall: string; archive_verified: number; run_id: string } | undefined;
        if (!run) {
          if (!f.expired) problems.push({ code: 'auto_without_run', item_id: f.item_id, detail: f.fact + ' has no run ref ' + f.fact_id });
        } else if (f.fact === 'verify' && !(run.overall === 'PASS' && run.archive_verified === 1)) {
          problems.push({ code: 'auto_verify_not_pass', item_id: f.item_id, detail: run.overall + ' archive=' + run.archive_verified });
        } else if (f.fact === 'return' && !(run.overall === 'FAIL' && run.archive_verified === 1)) {
          problems.push({ code: 'auto_return_not_fail', item_id: f.item_id, detail: run.overall + ' archive=' + run.archive_verified });
        }
      } else if (f.fact === 'verify') {
        // ② 人点的 done：要么有 PASS run，要么带理由（here：事实里没有 reason 也算问题，只有 spec 在场时才有 override 义务）
        const row = db.prepare('SELECT detail FROM work_item_log WHERE item_id = ? AND fact = ? AND fact_source = ? AND fact_id = ? LIMIT 1')
          .get(f.item_id, f.fact, f.fact_source, f.fact_id) as { detail: string } | undefined;
        let detail: Record<string, unknown> = {};
        try { detail = JSON.parse(row?.detail ?? '{}'); } catch { /* 坏 detail 当没有 */ }
        const hasPassRun = (db.prepare(
          "SELECT COUNT(*) AS n FROM work_item_verify_run_refs WHERE item_id = ? AND overall = 'PASS' AND archive_verified = 1 AND adoption_status IN ('evidence_only','adopted_verify')"
        ).get(f.item_id) as { n: number }).n > 0;
        const hasReason = typeof detail.reason === 'string' && detail.reason.trim() !== '';
        const hasOverride = detail.override === true;
        const bindingExists = (db.prepare("SELECT COUNT(*) AS n FROM work_item_verify_spec_bindings WHERE item_id = ?").get(f.item_id) as { n: number }).n > 0;
        if (!f.expired && !hasPassRun && !hasReason && !hasOverride) {
          problems.push({ code: 'human_verify_without_basis', item_id: f.item_id, detail: 'no PASS run, no reason' + (bindingExists ? ', spec present' : '') });
        }
      }
    }

    // ① 同一事项的自动打回不超过三次（按事实数；多于三次就是策略被绕过）
    const perItem = db.prepare(
      "SELECT item_id, COUNT(*) AS n FROM work_item_log WHERE fact = 'return' AND fact_source = ? AND rejected = '' GROUP BY item_id"
    ).all(AUTO_POLICY_SOURCE) as { item_id: string; n: number }[];
    for (const r of perItem) {
      if (r.n > MAX_AUTO_RETURNS) problems.push({ code: 'auto_return_limit_exceeded', item_id: r.item_id, detail: String(r.n) });
    }

    return { problems, checked: doneFacts.length };
  }
}
