/**
 * #941 分片 2c-1（docs/task-goal-verify-design.md §七.1、§七.3）：判据候选的来源由服务端核。
 *
 * 只读验收专用工作区里的两样：`verify trace`（出自哪份材料、谁构造）和 `verify export`（判据全文）。
 * 都对上才记「来源已核、待确认」。不跑判据、不产生事项事实。trace 的 units 只有检查器类型、没有阈值，
 * 所以判据摘要按导出的全文算。
 */
import { Service } from '@deepseek-ai/cordis';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { passEnv } from '../config.ts';
import { db } from '../db.ts';
import { afterStartup } from '../startup-gate.ts';
import { execYgl } from '../ygl-cli.ts';
import type { WorkItemMaterialService } from './work-item-material.ts';
import type { WorkItemVerifyUnjudged, WorkItemVerifyUnjudgedClause } from './work-item-verify-model.ts';

const CALL_MS = 10_000;
const LEASE_MS = CALL_MS * 2 + 5_000;
const POLL_MS = 1000;
const MAX_ATTEMPTS = 5;
const MAX_SPEC_BYTES = 256 * 1024;
const MAX_UNJUDGED = 50;
const MAX_CLAUSE = 500;
const MAX_NOTE = 300;

type Candidate = { id: string; spec_id: string; spec_version: number; material_id: string; check_attempts: number };
type Verdict =
  | { kind: 'verified'; specDigest: string; traceDigest: string; unjudged: string }
  | { kind: 'rejected' | 'unverified'; reason: string }
  | { kind: 'retry'; reason: string };

/** 键排序后的 JSON：同一份内容不管键的顺序，摘要一样 */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canonical((v as Record<string, unknown>)[k])).join(',') + '}';
  return JSON.stringify(v);
}
const digest = (v: unknown): string => createHash('sha256').update(canonical(v)).digest('hex');
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** 构造时有没有显式登记作者（prepare 的 --candidates-author / --reviews-author）；缺省值不算 */
const registered = (a: unknown): boolean => isObject(a) && typeof a.id === 'string' && a.id !== '' && typeof a.source === 'string' && a.source !== 'default';

const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const clip = (s: string, n: number): string => (s.length > n ? s.slice(0, n) + '…' : s);

/**
 * 构造里没进判据的条款：声明豁免的（trace.coverage_exempt）和被剔掉的候选所引的（trace.rejected）。
 * 判据全文里没有它们，不记下来确认人就看不到。trace 没给 rejected 清单时返回空串（没记到，不当作没有）。
 */
function unjudged(trace: Record<string, unknown>): string {
  if (!Array.isArray(trace.rejected)) return '';
  const judged = new Set((Array.isArray(trace.units) ? trace.units : []).map((u) => (isObject(u) ? text(u.source_clause) : '')).filter(Boolean));
  const found = new Map<string, WorkItemVerifyUnjudgedClause>();
  const add = (full: string, item: Omit<WorkItemVerifyUnjudgedClause, 'clause'>) => {
    found.set(JSON.stringify([item.kind, item.stage, full]), { clause: clip(full, MAX_CLAUSE), ...item });
  };
  for (const e of Array.isArray(trace.coverage_exempt) ? trace.coverage_exempt : []) {
    const o = isObject(e) ? e : {};
    add(text(o.clause_text) || text(o.text) || text(o.id), { kind: 'exempt', stage: '', note: clip(text(o.reason), MAX_NOTE), also_judged: false });
  }
  for (const r of trace.rejected) {
    const o = isObject(r) ? r : {};
    const full = text(o.source_clause);
    const stage = o.stage === 'P1' || o.stage === 'P2' || o.stage === 'P3' ? o.stage : '';
    add(full, { kind: 'rejected', stage, note: '', also_judged: judged.has(full) });
  }
  // 没有别的判据在判的排前面：只带得下一部分时，丢掉的先是另有判据的那些
  const items = [...found.values()].sort((a, b) => Number(a.also_judged) - Number(b.also_judged));
  const out: WorkItemVerifyUnjudged = { total: items.length, items: items.slice(0, MAX_UNJUDGED) };
  return JSON.stringify(out);
}

export class WorkItemSpecCheckService extends Service {
  static inject = ['workItemMaterial'];
  private running = false;

  constructor(ctx: any) {
    super(ctx, 'workItemSpecCheck');
    ctx.effect(() => {
      const stop = new AbortController();
      let timer: ReturnType<typeof setInterval> | undefined;
      const cancel = afterStartup(() => {
        const tick = () => { void this.checkNext(stop.signal); };
        timer = setInterval(tick, POLL_MS);
        timer.unref();
      });
      return () => { stop.abort(); cancel(); if (timer) clearInterval(timer); };
    });
  }

  private async checkNext(signal: AbortSignal): Promise<void> {
    if (signal.aborted || this.running) return;
    const home = (this.ctx.get('workItemMaterial') as WorkItemMaterialService).verifyHome();
    if (!home) return;
    this.running = true;
    try {
      const now = Date.now();
      const lease = now + LEASE_MS;
      // 一个语句拿到短租约；崩溃后租约到期重核，旧租约无权写回
      const row = db.prepare(`UPDATE work_item_verify_spec_bindings SET check_next_at = ?
        WHERE id = (SELECT id FROM work_item_verify_spec_bindings WHERE status = 'checking' AND check_version = 1 AND check_next_at <= ? ORDER BY check_next_at, id LIMIT 1)
        RETURNING id, spec_id, spec_version, material_id, check_attempts`).get(lease, now) as Candidate | undefined;
      if (!row) return;
      const verdict = await this.check(row, home, signal);
      if (signal.aborted) return;
      this.record(row, lease, verdict);
    } catch {
      if (!signal.aborted) console.warn('[work-item-spec-check] 核对队列处理失败，保留人工验收');
    } finally {
      this.running = false;
    }
  }

  private record(row: Candidate, lease: number, verdict: Verdict): void {
    const at = new Date().toISOString();
    const attempts = row.check_attempts + 1;
    if (verdict.kind === 'verified') {
      db.prepare(`UPDATE work_item_verify_spec_bindings SET status = 'pending_confirm', provenance_verified = 1, spec_digest = ?, trace_digest = ?, unjudged_json = ?, check_attempts = ?, check_next_at = NULL, check_reason = '', updated_at = ?
        WHERE id = ? AND status = 'checking' AND check_next_at = ?`).run(verdict.specDigest, verdict.traceDigest, verdict.unjudged, attempts, at, row.id, lease);
      return;
    }
    const again = verdict.kind === 'retry' && attempts < MAX_ATTEMPTS;
    const status = again ? 'checking' : verdict.kind === 'rejected' ? 'rejected' : 'unverified';
    db.prepare(`UPDATE work_item_verify_spec_bindings SET status = ?, check_attempts = ?, check_next_at = ?, check_reason = ?, updated_at = ?
      WHERE id = ? AND status = 'checking' AND check_next_at = ?`)
      .run(status, attempts, again ? Date.now() + 5000 * 2 ** (attempts - 1) : null, verdict.reason, at, row.id, lease);
    console.warn('[work-item-spec-check] 未通过', row.id, verdict.reason, again ? '待重核' : status);
  }

  private async check(row: Candidate, home: string, signal: AbortSignal): Promise<Verdict> {
    const opts = {
      home, timeoutMs: CALL_MS, maxBuffer: MAX_SPEC_BYTES, signal,
      env: { ...passEnv(['PATH', 'SystemRoot', 'TMPDIR', 'TEMP', 'TMP']), YGL_VERIFY_ALLOW_CMD: '' },
    };
    // 命令行失败一律当暂时的：退出码分不出「没有这份判据」和「库打不开」，不据此永久拒收
    const traced = await execYgl(['verify', 'trace', row.spec_id, '--spec-version', String(row.spec_version), '--json'], opts);
    if (!traced.ok || !isObject(traced.json)) return { kind: 'retry', reason: 'trace_failed' };
    const trace = traced.json;
    if (trace.material_id !== row.material_id) return { kind: 'rejected', reason: 'material_mismatch' };
    if (trace.spec_id !== row.spec_id || trace.spec_version !== row.spec_version) return { kind: 'rejected', reason: 'spec_mismatch' };
    if (!Array.isArray(trace.units) || trace.units.length === 0) return { kind: 'rejected', reason: 'no_criteria' };

    const dir = mkdtempSync(join(tmpdir(), 'wm-spec-check-'));
    try {
      const file = join(dir, 'spec.json');
      const exported = await execYgl(['verify', 'export', row.spec_id, '--out', file, '--json'], opts);
      if (!exported.ok) return { kind: 'retry', reason: 'export_failed' };
      if (statSync(file).size > MAX_SPEC_BYTES) return { kind: 'rejected', reason: 'criteria_too_large' };
      const spec = JSON.parse(readFileSync(file, 'utf8')) as unknown;
      if (!isObject(spec) || spec.spec_id !== row.spec_id) return { kind: 'rejected', reason: 'spec_mismatch' };
      // export 只导最新版：导出的版本不是所挂版本，说明所挂的那版已经被替换
      if (spec.spec_version !== row.spec_version) return { kind: 'rejected', reason: 'version_superseded' };
      if (!Array.isArray(spec.vu) || spec.vu.length === 0) return { kind: 'rejected', reason: 'no_criteria' };
      const authors = isObject(trace.authors) ? trace.authors : {};
      if (!registered(authors.candidates) || !registered(authors.reviews)) return { kind: 'unverified', reason: 'author_unregistered' };
      return { kind: 'verified', specDigest: digest(spec), traceDigest: digest(trace), unjudged: unjudged(trace) };
    } catch {
      return { kind: 'retry', reason: 'export_unreadable' };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
