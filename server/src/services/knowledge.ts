/**
 * 经验库（/knowledge）的来源：ygl-trees 的 library 只读出口（契约 ygl-library/1，同机 CLI，YGL_HOME 由部署给）。
 *
 * 四类：claim 依据、note 经验、skill 方法、check 检查。
 *   · 目录（标题、摘要、状态、范围、时间）按类增量同步进 knowledge_items（--since 拉到的最大 updated），每天全量对账一次
 *     （library 的增量里不出现删除，全量时没再见到的去掉）。正文不存，详情按需 `library show`。
 *   · 同步是后台任务：等启动自检通过才开始，随插件卸载停下；一轮失败只记原因（给管理员看），下一轮再试，不判死。
 *   · 谁能看哪条不在这里存、不在同步时判：路由按看的人的授予逐条判（visibleTo），见文件末尾。
 *
 * 不露内部标识：页面拿到的是 key（对 kind:id 做带本库密钥的 HMAC 截断），不是 ygl-trees 的 id；不给工作区路径、内部计数。
 */
import { Service } from '@deepseek-ai/cordis';
import { createHmac, randomBytes } from 'node:crypto';
import { db } from '../db.ts';
import { svc } from '../context.ts';
import { defineConfig, loadConfig, str } from '../config.ts';
import { execYgl, yglCliEntry, yglHome } from '../ygl-cli.ts';
import { afterStartup } from '../startup-gate.ts';
import { judge, scopedVerdict, type JudgedActor } from '../judgment.ts';
import type { DepartmentService } from './department.ts';
import type { AreaService } from './area.ts';

export const Config = defineConfig((env) => {
  // 同步间隔（分钟）：缺省 10；0 = 不同步（经验库只显示已经同步过的）；别的值拒绝启动
  const raw = str(env.WM_KNOWLEDGE_SYNC_MINUTES);
  const minutes = raw === '' ? 10 : Number(raw);
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440) throw new Error('WM_KNOWLEDGE_SYNC_MINUTES 要是 0～1440 的整数（分钟，0 = 不同步）');
  // 记成经验没写上（ygl-trees 暂时不通）时，多久重试一次（秒）：缺省 60；0 = 不自动重试；别的值拒绝启动。重试间隔按次数翻倍，封顶 6 小时
  const rawRetry = str(env.WM_KNOWLEDGE_WRITE_RETRY_SECONDS);
  const retry = rawRetry === '' ? 60 : Number(rawRetry);
  if (!Number.isInteger(retry) || retry < 0 || retry > 3600) throw new Error('WM_KNOWLEDGE_WRITE_RETRY_SECONDS 要是 0～3600 的整数（秒，0 = 不自动重试）');
  return { syncMinutes: minutes, writeRetrySeconds: retry };
});

/** 记成经验的写入：最多试这么多次（第一次加重试），之后放弃（status = failed，给管理员看） */
const WRITE_MAX_ATTEMPTS = 12;
const WRITE_BACKOFF_CAP_MS = 6 * 3600_000;
/** 一轮重试最多处理几条 */
const WRITE_BATCH = 20;
/** 答完以后多久之内还能补记成经验（小时） */
export const REMEMBER_WINDOW_HOURS = 48;
export type RememberInput = { answerKey: string; principal: string; scope: string; cue: string; lesson: string; evidence: string };
export type RememberOutcome = { status: 'written' | 'pending' | 'failed'; duplicate: boolean };

export const KINDS = ['claim', 'note', 'skill', 'check'] as const;
export type YglKind = (typeof KINDS)[number];
/** 页面上的四类（web/src/knowledge-view.ts 的 key）：claim 依据、kb 经验、skill 方法、verify 检查 */
export const PAGE_KIND: Record<YglKind, 'claim' | 'kb' | 'skill' | 'verify'> = { claim: 'claim', note: 'kb', skill: 'skill', check: 'verify' };
export const CONTRACT = 'ygl-library/1';

const CALL_TIMEOUT_MS = 10_000;
/** 一次试写占住这一行的时长：比命令行超时长，期间别的一方（当场试写或后台重试）不会再拿去写 */
const WRITE_LEASE_MS = CALL_TIMEOUT_MS + 5_000;
const PAGE_LIMIT = 500;
/** 列表接口一页最多几条（也是不给 limit 时的条数） */
export const LIST_LIMIT_MAX = 500;
const MAX_PAGES = 200;
const FULL_EVERY_MS = 24 * 3600_000;

type Row = { kind: YglKind; ygl_id: string; key: string; title: string; summary: string; status: string; project: string; scope: string; tags: string; created: string; updated: string };
export type KnowledgeView = { key: string; kind: 'claim' | 'kb' | 'skill' | 'verify'; title: string; summary: string; status: string | null; tags: string[]; created: string | null; updated: string | null; scope_label: string;
  /** 经验（kb）才有：这条是市场里谁拍板时记下的（那个人现在的显示名）；不是经市场记的一律 null，不猜 */
  decided_by_name?: string | null };

const clip = (v: unknown, n: number): string => (typeof v === 'string' ? v.slice(0, n) : '');
/** ygl-trees 给的 scope：只认这几种写法，别的一律当空（空就是「只给管理层」） */
const SCOPE_RE = /^(\*|restricted|dept:[A-Za-z0-9._-]{1,64}|bench:[A-Za-z0-9._-]{1,64})$/;
/** 市场的部门标识（和授予范围 dept: 同一个写法）：ygl-trees 那边允许的字符更宽，对不上市场部门写法的不认 */
const MARKET_DEPT = /^dept:[a-z][a-z0-9-]{0,47}$/;
/** 项目名（ygl-trees 给的，同步时截到 128）：对照表只收 1～128 个字、不含控制字符的 */
const PROJECT_RE = /^[^\u0000-\u001f\u007f]{1,128}$/u;
const ISO_RE =/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;

/** 接不上的原因（还没同步成过时，页面看到的是「未接入」）：本机没有 ygl-trees 命令行或工作区、版本太旧不认 library、契约版本对不上、回的不是 JSON */
const NOT_CONNECTED = new Set(['no_cli', 'no_home', 'exit', 'not_json', 'contract_unsupported', 'bad_shape']);
const REASON_TEXT: Record<string, string> = {
  no_cli: '本机找不到 ygl-trees 命令行（看 WM_YGL_CLI 或安装位置）', no_home: '没有设 ygl-trees 工作区（YGL_HOME）或目录不在',
  exit: 'ygl-trees 命令行出错退出（版本可能太旧，还没有 library 出口）', not_json: 'ygl-trees 命令行回的不是 JSON',
  contract_unsupported: `ygl-trees 的 library 契约版本对不上（要 ${CONTRACT}）`, bad_shape: 'ygl-trees 的 library 应答形状不对',
  timeout: '调 ygl-trees 命令行超时', too_many_pages: 'library 一次翻页太多，没取完',
};

export type SourceState = 'ok' | 'not_connected' | 'not_ready' | 'degraded';

type DeptRow = { id: string; name: string; function_code: string };
export type SuggestedDepartment = { id: string; name: string; reason: string };

const DEPT_SUFFIX_RE = /(部门|部|中心|团队|小组|组)$/;
const KEYWORD_RULES: readonly { projectRe: RegExp; deptRe: RegExp; reason: string }[] = [
  { projectRe: /^review-/i, deptRe: /研发|技术|开发|工程|产研|信息|dev|tech|eng|rd|it|qa|质量|品控/i, reason: '评审过程项目，建议归属研发或技术领域' },
  { projectRe: /(^|[-_./])(qa|qc|test|quality|audit|check)([-_./]|$)/i, deptRe: /品控|质量|测试|质检|审核|qa|qc/i, reason: '按项目名称与性质建议' },
  { projectRe: /(^|[-_./])(ops|sre|deploy|patrol|monitor|infra)([-_./]|$)/i, deptRe: /运维|基础架构|技术|研发|ops|sre/i, reason: '按项目名称与性质建议' },
  { projectRe: /(^|[-_./])(buy|purchase|procure|supply|vendor|stock|warehouse)([-_./]|$)/i, deptRe: /采购|供应|仓储|物流|buy|purchase|supply/i, reason: '按项目名称与性质建议' },
  { projectRe: /(^|[-_./])(fin|finance|cost|price|pricing|budget|tax|acct|accounting|invoice|billing)([-_./]|$)/i, deptRe: /财务|成本|核算|结算|fin|finance/i, reason: '按项目名称与性质建议' },
  { projectRe: /(^|[-_./])(sales|crm|biz|commerce|order|customer|client|marketing|growth|brand)([-_./]|$)/i, deptRe: /销售|商务|营销|市场|客服|运营|sales|crm|marketing/i, reason: '按项目名称与性质建议' },
  { projectRe: /(^|[-_./])(product|design|ux|ui|pm|proto)([-_./]|$)/i, deptRe: /产品|设计|产研|product|design/i, reason: '按项目名称与性质建议' },
  { projectRe: /(^|[-_./])(hr|admin|people|recruit|office|legal|contract|policy)([-_./]|$)/i, deptRe: /人事|人力|行政|法务|综合|hr|admin|legal/i, reason: '按项目名称与性质建议' },
  { projectRe: /(^|[-_./])(dev|tech|eng|code|repo|api|cli|sdk|mcp|a2a|tree|trees|workbench|market|prompt|bot|agent|platform|web|server|app|tool|system|data|ai|llm|sync|verify|spec|skill)([-_./]|$)/i, deptRe: /研发|技术|开发|工程|产研|信息|dev|tech|eng|rd|it/i, reason: '按项目名称与性质建议' },
];

export function suggestProjectDepartment(
  project: string,
  departments: readonly DeptRow[],
  items: readonly { scope: string; title: string; tags: string }[],
): SuggestedDepartment | null {
  if (departments.length === 0) return null;
  const byId = new Map(departments.map((d) => [d.id, d]));

  // 1) 该项目下已有明确 dept:<id> 归属的条目：取出现最多且存在的部门
  const scopeCounts = new Map<string, number>();
  for (const item of items) {
    if (!item.scope.startsWith('dept:')) continue;
    const id = item.scope.slice(5);
    if (byId.has(id)) scopeCounts.set(id, (scopeCounts.get(id) ?? 0) + 1);
  }
  if (scopeCounts.size > 0) {
    const ranked = [...scopeCounts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    const top = byId.get(ranked[0][0])!;
    return { id: top.id, name: top.name, reason: '项目下已有条目归属该领域' };
  }

  // 2) 条目标题或标签里提到现有部门名称：取唯一最高分
  if (items.length > 0) {
    const mentions = new Map<string, number>();
    const corpus = items.map((it) => `${it.title} ${it.tags}`).join('\n').toLowerCase();
    for (const d of departments) {
      const full = d.name.trim().toLowerCase();
      const stem = full.replace(DEPT_SUFFIX_RE, '');
      let hits = 0;
      if (full.length >= 2 && corpus.includes(full)) hits += 2;
      else if (stem.length >= 2 && corpus.includes(stem)) hits += 1;
      if (hits > 0) mentions.set(d.id, hits);
    }
    if (mentions.size > 0) {
      const ranked = [...mentions.entries()].sort((a, b) => b[1] - a[1]);
      if (ranked.length === 1 || ranked[0][1] > ranked[1][1]) {
        const top = byId.get(ranked[0][0])!;
        return { id: top.id, name: top.name, reason: '项目条目内容提到该领域' };
      }
    }
  }

  // 3) 项目名直接命中部门名称 / 标识 / 职能代号
  const lower = project.toLowerCase();
  const tokens = new Set(lower.split(/[^a-z0-9\u4e00-\u9fff]+/).filter((t) => t.length >= 2));
  for (const d of departments) {
    const nameLower = d.name.trim().toLowerCase();
    const stem = nameLower.replace(DEPT_SUFFIX_RE, '');
    const idLower = d.id.toLowerCase();
    const idParts = idLower.split('-').filter((p) => p.length >= 2 && p !== 'dept' && p !== 'syn');
    const fnLower = d.function_code.trim().toLowerCase();
    if (
      (nameLower.length >= 2 && lower.includes(nameLower)) ||
      (stem.length >= 2 && lower.includes(stem)) ||
      tokens.has(idLower) ||
      (fnLower.length >= 2 && tokens.has(fnLower)) ||
      idParts.some((p) => tokens.has(p))
    ) {
      return { id: d.id, name: d.name, reason: '项目名与该领域名称相关' };
    }
  }

  // 4) 常见领域/过程关键词匹配现有部门
  for (const rule of KEYWORD_RULES) {
    if (!rule.projectRe.test(project)) continue;
    const hit = departments.find((d) => rule.deptRe.test(`${d.name} ${d.id} ${d.function_code}`));
    if (hit) return { id: hit.id, name: hit.name, reason: rule.reason };
  }

  // 5) 公司仅有一个部门时直接建议该部门
  if (departments.length === 1) {
    return { id: departments[0].id, name: departments[0].name, reason: '当前仅有一个可选领域' };
  }
  return null;
}

export class KnowledgeService extends Service {
  private running = false;
  private secret: string | null = null;
  /** 已经告警过的原因：同一个原因在这个进程里只告警一次，不刷屏 */
  private warned = new Set<string>();
  /** 插件卸载了：排着的、跑到一半的同步都不再碰库 */
  private stopped = false;

  /** 写入重试停了（插件卸载） */
  private writesStopped = false;

  constructor(ctx: any) {
    super(ctx, 'knowledge');
    const { syncMinutes: minutes, writeRetrySeconds } = loadConfig(Config);
    // 记成经验的重试：等启动自检通过再开始；随插件卸载停下；只调本机 ygl-trees，不往外发
    if (writeRetrySeconds > 0) {
      ctx.effect(() => {
        this.writesStopped = false;
        let timer: ReturnType<typeof setInterval> | null = null;
        const round = () => { if (!this.writesStopped) this.retryWrites().catch(() => { /* 一轮出错：下一轮再试 */ }); };
        const cancel = afterStartup(() => {
          if (this.writesStopped) return;
          round();
          timer = setInterval(round, writeRetrySeconds * 1000);
          timer.unref?.();
        });
        return () => { this.writesStopped = true; cancel(); if (timer) clearInterval(timer); };
      }, 'knowledge.write-retry');
    }
    if (minutes === 0) return;
    // 后台同步：等启动自检通过再开始；只读本机的 ygl-trees，不往外发；随插件卸载停下，不拦进程退出。
    // 每一轮都兜住错误（比如库已经关了）：记一行、下一轮再试，不把进程带崩
    ctx.effect(() => {
      this.stopped = false;
      let timer: ReturnType<typeof setInterval> | null = null;
      const cancel = afterStartup(() => {
        if (this.stopped) return;
        this.backgroundRound();
        timer = setInterval(() => this.backgroundRound(), minutes * 60_000);
        timer.unref?.();
      });
      return () => { this.stopped = true; cancel(); if (timer) clearInterval(timer); };
    }, 'knowledge.sync');
  }

  /** 后台的一轮：停了就不跑；出错只记一行（同一个说法只记一次、去掉路径），下一轮再试 */
  private backgroundRound(): void {
    if (this.stopped) return;
    this.syncAll().catch((e) => {
      if (this.stopped) return;
      const msg = String((e as Error)?.message ?? e).replace(/(?:[A-Za-z]:)?[\\/][^\s'"`]+/g, '<路径>').slice(0, 200);
      if (this.warned.has(`crash:${msg}`)) return;
      this.warned.add(`crash:${msg}`);
      console.error(`[knowledge] 经验库后台同步出错（下一轮再试；同一个说法只提示这一次）：${msg}`);
    });
  }

  /** 给页面的不透明键：本库自己的密钥（第一次用时随机生成并存下）对 kind:id 做 HMAC，截 22 位 */
  keyOf(kind: YglKind, id: string): string {
    if (!this.secret) {
      const got = db.prepare("SELECT v FROM knowledge_meta WHERE k = 'key-secret'").get() as { v: string } | undefined;
      if (got) this.secret = got.v;
      else {
        const fresh = randomBytes(32).toString('base64url');
        db.prepare("INSERT INTO knowledge_meta (k, v) VALUES ('key-secret', ?) ON CONFLICT (k) DO NOTHING").run(fresh);
        this.secret = (db.prepare("SELECT v FROM knowledge_meta WHERE k = 'key-secret'").get() as { v: string }).v;
      }
    }
    return createHmac('sha256', this.secret).update(`${kind}:${id}`).digest('base64url').slice(0, 22);
  }

  /** 同步四类；上一轮还没完就跳过这一轮 */
  async syncAll(now = Date.now()): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (const kind of KINDS) {
        if (this.stopped) return;
        const st = db.prepare('SELECT last_full_at FROM knowledge_sync WHERE kind = ?').get(kind) as { last_full_at: number | null } | undefined;
        const full = !st?.last_full_at || now - st.last_full_at >= FULL_EVERY_MS;
        await this.syncKind(kind, full, now);
      }
    } finally { this.running = false; }
  }

  /** 同步一类。full：不带 --since 从头拉，拉完没再见到的去掉（library 的增量里不出现删除） */
  async syncKind(kind: YglKind, full: boolean, now = Date.now()): Promise<{ ok: boolean; error?: string; seen: number }> {
    const st = db.prepare('SELECT since FROM knowledge_sync WHERE kind = ?').get(kind) as { since: string } | undefined;
    const since = full ? '' : (st?.since ?? '');
    let cursor: string | null = null, maxUpdated = since, seen = 0;
    const fail = (error: string) => {
      db.prepare('INSERT INTO knowledge_sync (kind, last_error) VALUES (?, ?) ON CONFLICT (kind) DO UPDATE SET last_error = excluded.last_error').run(kind, error);
      const reason = error.startsWith('store_failed') ? 'store_failed' : error;
      if (!this.warned.has(reason)) {
        this.warned.add(reason);
        console.warn(`[knowledge] 经验库这一轮没同步上：${REASON_TEXT[reason] ?? reason}（同一个原因只提示这一次；同步状态看 GET /api/knowledge/status）`);
      }
      return { ok: false, error, seen };
    };
    const upsert = db.prepare(`INSERT INTO knowledge_items (kind, ygl_id, key, title, summary, status, project, scope, tags, created, updated, seen_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (kind, ygl_id) DO UPDATE SET title = excluded.title, summary = excluded.summary, status = excluded.status, project = excluded.project,
        scope = excluded.scope, tags = excluded.tags, created = excluded.created, updated = excluded.updated, seen_at = excluded.seen_at`);
    for (let page = 0; page < MAX_PAGES; page++) {
      // 一律等号写法：游标是 base64url，可能以「-」开头，空格写法会被当成下一个参数
      const args = ['library', 'list', `--kind=${kind}`, `--limit=${PAGE_LIMIT}`, ...(since ? [`--since=${since}`] : []), ...(cursor ? [`--cursor=${cursor}`] : []), '--json'];
      const r = await execYgl(args, { timeoutMs: CALL_TIMEOUT_MS });
      if (this.stopped) return { ok: false, error: 'stopped', seen };
      if (!r.ok) return fail(r.error);
      const j = r.json as { contract?: unknown; items?: unknown; next_cursor?: unknown };
      if (!j || typeof j !== 'object' || j.contract !== CONTRACT) return fail('contract_unsupported');
      if (!Array.isArray(j.items)) return fail('bad_shape');
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const it of j.items as Record<string, unknown>[]) {
          const id = clip(it?.id, 128);
          if (!id || it?.kind !== kind) continue;
          const updated = typeof it.updated === 'string' && ISO_RE.test(it.updated) ? it.updated : '';
          const scope = typeof it.scope === 'string' && SCOPE_RE.test(it.scope) ? it.scope : '';
          // tags：ygl-library/1 给的是逗号分隔的一串（库里原样存的，比如 "market,decision"）；也认数组。别的写法当没有
          const rawTags: unknown[] = typeof it.tags === 'string' ? it.tags.split(',') : Array.isArray(it.tags) ? it.tags : [];
          const tags = rawTags.filter((t): t is string => typeof t === 'string').map((t) => t.trim()).filter(Boolean).slice(0, 20).map((t) => t.slice(0, 64));
          upsert.run(kind, id, this.keyOf(kind, id), clip(it.title, 500), clip(it.summary, 600), clip(it.status, 32), clip(it.project, 128), scope, JSON.stringify(tags),
            typeof it.created === 'string' && ISO_RE.test(it.created) ? it.created : '', updated, now);
          if (updated > maxUpdated) maxUpdated = updated;
          seen++;
        }
        db.exec('COMMIT');
      } catch (e) { try { db.exec('ROLLBACK'); } catch { /* 事务已经不在了 */ } return fail(`store_failed:${String((e as Error)?.message ?? e).slice(0, 80)}`); }
      cursor = typeof j.next_cursor === 'string' && j.next_cursor ? j.next_cursor : null;
      if (!cursor) break;
    }
    if (cursor) return fail('too_many_pages');
    if (full) db.prepare('DELETE FROM knowledge_items WHERE kind = ? AND seen_at < ?').run(kind, now);
    db.prepare(`INSERT INTO knowledge_sync (kind, since, last_ok_at, last_full_at, last_error) VALUES (?, ?, ?, ?, '')
      ON CONFLICT (kind) DO UPDATE SET since = excluded.since, last_ok_at = excluded.last_ok_at, last_full_at = COALESCE(excluded.last_full_at, knowledge_sync.last_full_at), last_error = ''`)
      .run(kind, maxUpdated, now, full ? now : null);
    return { ok: true, seen };
  }

  /** 同步状态（给管理员看：上次成功、上次全量、上次失败的原因、每类条数；不带条目内容） */
  status(): { kind: YglKind; items: number; last_ok_at: number | null; last_full_at: number | null; last_error: string }[] {
    return KINDS.map((kind) => {
      const st = db.prepare('SELECT last_ok_at, last_full_at, last_error FROM knowledge_sync WHERE kind = ?').get(kind) as { last_ok_at: number | null; last_full_at: number | null; last_error: string } | undefined;
      const n = (db.prepare('SELECT COUNT(*) AS n FROM knowledge_items WHERE kind = ?').get(kind) as { n: number }).n;
      return { kind, items: Number(n), last_ok_at: st?.last_ok_at ?? null, last_full_at: st?.last_full_at ?? null, last_error: st?.last_error ?? '' };
    });
  }

  /**
   * 来源的大致状态（给页面，不带原因）：
   *   ok：每类都同步成过、最近一轮也成了；
   *   not_connected：一类都没成过，原因是接不上（没有命令行或工作区、版本太旧、契约对不上、回的不是 JSON）——「未接入」；
   *   not_ready：一类都没成过，还没跑过或只是超时这类；
   *   degraded：成过，但最近一轮有类没同步上（列表照常给已有的）。
   */
  /**
   * 记成经验的写入目标能不能用：本机找得到 ygl-trees 命令行和工作区（和 execYgl 同一处判断），并且同步过的话来源不是「未接入」
   *（版本太旧、契约对不上这类，写也写不进去）。不能用时记成经验当场拒，不排待写、不进重试（knowledge-remember.ts）
   */
  writeTarget(): { ok: true } | { ok: false; reason: string } {
    if (!yglCliEntry()) return { ok: false, reason: 'no_cli' };
    if (!yglHome()) return { ok: false, reason: 'no_home' };
    if (this.sourceState() === 'not_connected') return { ok: false, reason: this.status().find((s) => NOT_CONNECTED.has(s.last_error))?.last_error ?? 'not_connected' };
    return { ok: true };
  }

  sourceState(): SourceState {
    const st = this.status();
    if (st.every((s) => s.last_ok_at === null)) return st.some((s) => NOT_CONNECTED.has(s.last_error)) ? 'not_connected' : 'not_ready';
    return st.some((s) => s.last_error) ? 'degraded' : 'ok';
  }

  /** 「项目 → 领域」对照（只含领域还在、没撤的）：判范围时用。列名沿用 department_id，存的是领域标识。
   *  部门清退（属主 2026-12-21）后不再认部门表：部门都已迁成同名领域，没迁的老部门对上的项目回到只给管理层（收紧，不放宽） */
  private projectMap(): Map<string, string> {
    const rows = db.prepare(`SELECT p.project, p.department_id FROM knowledge_project_depts p JOIN areas a ON a.id = p.department_id WHERE a.status <> 'retired'`).all() as { project: string; department_id: string }[];
    return new Map(rows.map((r) => [r.project, r.department_id]));
  }

  /**
   * 对照表给管理层看：已经设了的（领域撤了、不在了的标 department_missing），加上条目里出现过、还没设的项目，再加最近 50 条改动。
   * 能选的、记录里的名字都取领域（部门清退，属主 2026-12-21）；应答的字段名沿用 department*，页面上叫领域。
   * 项目名只在这里给（看的人是能改对照的人），条目的列表、详情里不给。
   */
  projectDepts(): {
    projects: { project: string; department: { id: string; name: string } | null; department_missing: boolean; items: number; updated_at: number | null; suggested_department: SuggestedDepartment | null }[];
    log: { project: string; old_department: string | null; old_department_name: string | null; new_department: string | null; new_department_name: string | null; by_name: string | null; at: number }[];
    departments: { id: string; name: string }[];
  } {
    const set = db.prepare(`SELECT p.project, p.department_id, p.updated_at, a.name AS dept_name FROM knowledge_project_depts p LEFT JOIN areas a ON a.id = p.department_id AND a.status <> 'retired'`).all() as { project: string; department_id: string; updated_at: number; dept_name: string | null }[];
    const counts = new Map((db.prepare(`SELECT project, COUNT(*) AS n FROM knowledge_items WHERE project != '' GROUP BY project`).all() as { project: string; n: number }[]).map((r) => [r.project, Number(r.n)]));
    const itemSignals = new Map<string, { scope: string; title: string; tags: string }[]>();
    for (const r of db.prepare(`SELECT project, scope, title, tags FROM knowledge_items WHERE project != ''`).all() as { project: string; scope: string; title: string; tags: string }[]) {
      const list = itemSignals.get(r.project) ?? [];
      list.push({ scope: r.scope, title: r.title, tags: r.tags });
      itemSignals.set(r.project, list);
    }
    // 能选的：没撤的领域（等负责人的也能选：判定照认）。领域没有职能代号，建议只按名字和标识
    const deptRows = (db.prepare(`SELECT id, name FROM areas WHERE status <> 'retired' ORDER BY id`).all() as { id: string; name: string }[]).map((a) => ({ id: a.id, name: a.name, function_code: '' })) as DeptRow[];
    const out = new Map<string, { project: string; department: { id: string; name: string } | null; department_missing: boolean; items: number; updated_at: number | null; suggested_department: SuggestedDepartment | null }>();
    for (const r of set) {
      const dept = r.dept_name === null ? null : { id: r.department_id, name: r.dept_name };
      out.set(r.project, {
        project: r.project,
        department: dept,
        department_missing: r.dept_name === null,
        items: counts.get(r.project) ?? 0,
        updated_at: Number(r.updated_at),
        suggested_department: dept ? null : suggestProjectDepartment(r.project, deptRows, itemSignals.get(r.project) ?? []),
      });
    }
    for (const [project, n] of counts) {
      if (!out.has(project)) {
        out.set(project, {
          project,
          department: null,
          department_missing: false,
          items: n,
          updated_at: null,
          suggested_department: suggestProjectDepartment(project, deptRows, itemSignals.get(project) ?? []),
        });
      }
    }
    // 改动记录给名字（领域名、改的人的显示名；查不到给 null），不给主体标识
    const log = (db.prepare(`SELECT l.project, l.old_department, od.name AS old_department_name, l.new_department, nd.name AS new_department_name, p.display_name AS by_name, l.at
      FROM knowledge_project_dept_log l LEFT JOIN areas od ON od.id = l.old_department LEFT JOIN areas nd ON nd.id = l.new_department LEFT JOIN principals p ON p.id = l.actor
      ORDER BY l.id DESC LIMIT 50`).all() as { project: string; old_department: string | null; old_department_name: string | null; new_department: string | null; new_department_name: string | null; by_name: string | null; at: number }[])
      .map((r) => ({ ...r, old_department_name: r.old_department_name || null, new_department_name: r.new_department_name || null, by_name: r.by_name || null, at: Number(r.at) }));
    // 能选的领域：没撤的（对照只要求领域在、没撤）
    const departments = deptRows.map(({ id, name }) => ({ id, name }));
    return { projects: [...out.values()].sort((a, b) => (a.project < b.project ? -1 : a.project > b.project ? 1 : 0)), log, departments };
  }

  /** 设或清一个项目对到的领域（department 为 null 是清掉；参数名沿用）。领域要在、没撤；每次改都记一行（谁、从哪个到哪个） */
  setProjectDept(project: string, department: string | null, by: string, now: number): { ok: true; changed: boolean } | { ok: false; error: 'project_invalid' | 'department_invalid' | 'department_missing' } {
    if (!PROJECT_RE.test(project)) return { ok: false, error: 'project_invalid' };
    if (department !== null) {
      if (!/^[a-z][a-z0-9-]{0,47}$/.test(department)) return { ok: false, error: 'department_invalid' };
      if (!db.prepare(`SELECT 1 FROM areas WHERE id = ? AND status <> 'retired'`).get(department)) return { ok: false, error: 'department_missing' };
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      const old = (db.prepare('SELECT department_id FROM knowledge_project_depts WHERE project = ?').get(project) as { department_id: string } | undefined)?.department_id ?? null;
      if (old === department) { db.exec('COMMIT'); return { ok: true, changed: false }; }
      if (department === null) db.prepare('DELETE FROM knowledge_project_depts WHERE project = ?').run(project);
      else db.prepare(`INSERT INTO knowledge_project_depts (project, department_id, updated_by, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (project) DO UPDATE SET department_id = excluded.department_id, updated_by = excluded.updated_by, updated_at = excluded.updated_at`).run(project, department, by, now);
      db.prepare('INSERT INTO knowledge_project_dept_log (project, old_department, new_department, actor, at) VALUES (?, ?, ?, ?, ?)').run(project, old, department, by, now);
      db.exec('COMMIT');
      return { ok: true, changed: true };
    } catch (e) { try { db.exec('ROLLBACK'); } catch { /* 事务已经不在了 */ } throw e; }
  }

  /** 分类计数和分页共用同一遍可见性过滤。游标只引用已公开的条目键。 */
  list(actor: JudgedActor, opts: { kind?: YglKind; cursor?: string; limit?: number } = {}) {
    const can = visibility(actor);
    const projects = this.projectMap();
    const deciders = this.deciders();
    const counts = { all: 0, claim: 0, kb: 0, skill: 0, verify: 0 };
    const items: KnowledgeView[] = [];
    const limit = opts.limit !== undefined && Number.isInteger(opts.limit) && opts.limit >= 1 && opts.limit <= LIST_LIMIT_MAX ? opts.limit : LIST_LIMIT_MAX;
    const preceding: string[] = [];
    let found = !opts.cursor;
    let offset = 0;
    let previousCursor: string | null = null;
    let hasMore = false;
    const rows = db.prepare('SELECT * FROM knowledge_items ORDER BY updated DESC, kind, ygl_id').iterate() as Iterable<Row>;
    for (const row of rows) {
      const scope = effectiveScope(row, projects);
      if (!can(scope)) continue;
      counts.all++;
      counts[PAGE_KIND[row.kind]]++;
      if (opts.kind && row.kind !== opts.kind) continue;
      if (!found) {
        // 只保留游标前一页的公开键，便于从直接打开的游标地址向前翻。
        const slot = offset % limit;
        offset++;
        if (row.key === opts.cursor) {
          found = true;
          previousCursor = offset > limit ? preceding[slot] : null;
        } else {
          preceding[slot] = row.key;
        }
      } else if (items.length < limit) {
        items.push(withDecider(view(row, scope), row, deciders));
      } else {
        hasMore = true;
      }
    }
    if (!found) return null;
    return { items, counts, offset, previous_cursor: previousCursor, next_cursor: hasMore ? items.at(-1)!.key : null };
  }

  /**
   * 一条的详情：看不到的和不存在的都回 null（路由回同一个 404）。正文现取（library show）；
   * ygl-trees 说没有这一条（rc 1）也当不存在，顺手从目录去掉；别的失败回 'unavailable'。
   */
  async show(actor: JudgedActor, key: string): Promise<null | 'unavailable' | { item: KnowledgeView; body: string; evidence?: unknown[] }> {
    const r = db.prepare('SELECT * FROM knowledge_items WHERE key = ?').get(key) as Row | undefined;
    const scope = r ? effectiveScope(r, this.projectMap()) : '';
    if (!r || !visibility(actor)(scope)) return null;
    // ygl-trees 的用法是 library show <kind> <id>（两个参数）；写成 kind:id 会回 rc 2 用法错
    const res = await execYgl(['library', 'show', r.kind, r.ygl_id, '--json'], { timeoutMs: CALL_TIMEOUT_MS });
    if (!res.ok) {
      const gone = res.error === 'exit' && res.code === 1 && !!res.json && typeof res.json === 'object' && 'error' in (res.json as object);
      if (gone) { db.prepare('DELETE FROM knowledge_items WHERE kind = ? AND ygl_id = ?').run(r.kind, r.ygl_id); return null; }
      return 'unavailable';
    }
    const j = res.json as Record<string, unknown>;
    if (!j || j.contract !== CONTRACT) return 'unavailable';
    const body = typeof j.body === 'string' ? j.body.slice(0, 200_000) : '';
    // 依据带它的证据：只拣这几样给页面（原文摘录、解读、立场、来源的标题和地址），别的字段一律不转
    const evidence = r.kind === 'claim' && Array.isArray(j.evidence)
      ? (j.evidence as Record<string, unknown>[]).slice(0, 200).map((e) => ({
        quote: clip(e?.quote, 4000), note: clip(e?.note, 4000), stance: clip(e?.stance, 32), created: clip(e?.created, 40),
        source: e?.source && typeof e.source === 'object' ? { title: clip((e.source as Record<string, unknown>).title, 300), url: safeUrl((e.source as Record<string, unknown>).url) } : null,
      }))
      : undefined;
    return { item: withDecider(view(r, scope), r, this.deciders()), body, ...(evidence ? { evidence } : {}) };
  }

  /** 经市场记下、已经写进 ygl-trees 的经验：ygl-trees 的 id → 拍板人现在的显示名（停用了也照给名字；没有显示名给 null） */
  private deciders(): Map<string, string | null> {
    const rows = db.prepare(`SELECT w.ygl_id AS id, p.display_name AS name FROM knowledge_writes w LEFT JOIN principals p ON p.id = w.principal_id
      WHERE w.status = 'written' AND w.ygl_id <> ''`).all() as { id: string; name: string | null }[];
    return new Map(rows.map((r) => [r.id, r.name || null]));
  }

  // ---------- 第 2 步：拍板时记成经验，回写 ygl-trees 的 kb ----------

  /** 给 ygl-trees 的依据引用：不透明（对「来源、那一轮、谁答的」做带本库密钥的 HMAC），不露市场的内部编号 */
  evidenceRef(answerKey: string): string {
    this.keyOf('note', 'x'); // 确保密钥已经有了
    return 'market:answer/' + createHmac('sha256', this.secret!).update(`answer:${answerKey}`).digest('base64url').slice(0, 22);
  }

  /**
   * 记成经验：同一次答复只记一条（answerKey 幂等，第二次回 duplicate 和第一次的状态）。先落一行待写，再试着写一次；
   * 写不上不挡调用方（答复照常生效），留在待写里由后台重试。参数被 ygl-trees 拒（rc 2）就放弃，不重试
   */
  async remember(input: RememberInput, now = Date.now()): Promise<RememberOutcome> {
    const prior = db.prepare('SELECT status FROM knowledge_writes WHERE answer_key = ?').get(input.answerKey) as { status: RememberOutcome['status'] } | undefined;
    if (prior) return { status: prior.status, duplicate: true };
    const { title, body } = noteOf(input);
    const ins = db.prepare(`INSERT INTO knowledge_writes (answer_key, principal_id, scope, title, body, status, attempts, next_at, created_at)
      VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, ?) ON CONFLICT (answer_key) DO NOTHING`).run(input.answerKey, input.principal, input.scope, title, body, now + WRITE_LEASE_MS, now);
    if (ins.changes !== 1) {
      const again = db.prepare('SELECT status FROM knowledge_writes WHERE answer_key = ?').get(input.answerKey) as { status: RememberOutcome['status'] };
      return { status: again.status, duplicate: true };
    }
    const id = Number(ins.lastInsertRowid);
    // 新行落下时就带着租约（next_at 在命令行超时之后），后台重试不会在当场试写的同时也去写它
    return { status: await this.attemptWrite(id, now, true), duplicate: false };
  }

  /**
   * 试写一条待写的：成了记下 ygl-trees 的 id、清掉正文、顺手同步一轮经验目录；没成按次数排下一次（rc 2 或试到头就放弃）。
   * 同一行同一时刻只由一方写：没持有租约的先认领（到点的待写，把 next_at 推到租约之后，改到了才算认领到），
   * 认领不到就不调命令行；收尾的更新只改仍是待写的行，后完成的一方不会把已经写成的改回待写
   */
  private async attemptWrite(id: number, now = Date.now(), leased = false): Promise<RememberOutcome['status']> {
    if (!leased) {
      const claim = db.prepare("UPDATE knowledge_writes SET next_at = ? WHERE id = ? AND status = 'pending' AND next_at <= ?").run(now + WRITE_LEASE_MS, id, now);
      if (claim.changes !== 1) return (db.prepare('SELECT status FROM knowledge_writes WHERE id = ?').get(id) as { status: RememberOutcome['status'] } | undefined)?.status ?? 'failed';
    }
    const w = db.prepare("SELECT id, scope, title, body, attempts FROM knowledge_writes WHERE id = ? AND status = 'pending'").get(id) as { id: number; scope: string; title: string; body: string; attempts: number } | undefined;
    if (!w) return (db.prepare('SELECT status FROM knowledge_writes WHERE id = ?').get(id) as { status: RememberOutcome['status'] } | undefined)?.status ?? 'failed';
    const res = await execYgl(['kb', 'add', `--title=${w.title}`, `--body=${w.body}`, '--tags=market,decision', `--scope=${w.scope}`, '--json'], { timeoutMs: CALL_TIMEOUT_MS });
    const attempts = w.attempts + 1;
    const j = res.ok ? res.json as Record<string, unknown> : null;
    const yglId = j && typeof j.id === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(j.id) ? j.id : '';
    if (res.ok && yglId) {
      db.prepare("UPDATE knowledge_writes SET status = 'written', attempts = ?, ygl_id = ?, body = '', last_error = '', written_at = ? WHERE id = ? AND status = 'pending'").run(attempts, yglId, now, id);
      // 新写的经验尽快出现在 /knowledge：同步一轮经验（增量）；出错不影响这次写
      if (!this.stopped) this.syncKind('note', false).catch(() => { /* 下一轮同步照样会带上 */ });
      return 'written';
    }
    const reason = res.ok ? 'bad_shape' : res.error === 'exit' && res.code === 2 ? 'rejected' : res.error;
    const giveUp = reason === 'rejected' || attempts >= WRITE_MAX_ATTEMPTS;
    const delay = Math.min(loadConfig(Config).writeRetrySeconds * 1000 * 2 ** (attempts - 1), WRITE_BACKOFF_CAP_MS);
    const settled = db.prepare("UPDATE knowledge_writes SET status = ?, attempts = ?, next_at = ?, last_error = ? WHERE id = ? AND status = 'pending'").run(giveUp ? 'failed' : 'pending', attempts, now + Math.max(delay, 1000), reason, id);
    if (settled.changes !== 1) return (db.prepare('SELECT status FROM knowledge_writes WHERE id = ?').get(id) as { status: RememberOutcome['status'] } | undefined)?.status ?? 'failed';
    // 诊断一行：原因类别，不带内容和人
    console.warn(JSON.stringify({ source: 'knowledge', event: giveUp ? 'remember-gave-up' : 'remember-retry-later', cause: reason, attempts, at: new Date(now).toISOString() }));
    return giveUp ? 'failed' : 'pending';
  }

  /** 后台的一轮重试：到点的待写各试一次 */
  async retryWrites(now = Date.now()): Promise<number> {
    const due = db.prepare("SELECT id FROM knowledge_writes WHERE status = 'pending' AND next_at <= ? ORDER BY next_at, id LIMIT ?").all(now, WRITE_BATCH) as { id: number }[];
    for (const d of due) { if (this.writesStopped) break; await this.attemptWrite(d.id, now); }
    return due.length;
  }

  /** 这几次答复（answer_key）各自记成经验的情况：没记过的不在结果里 */
  rememberedOf(keys: readonly string[]): Map<string, RememberOutcome['status']> {
    const out = new Map<string, RememberOutcome['status']>();
    const q = db.prepare('SELECT status FROM knowledge_writes WHERE answer_key = ?');
    for (const k of keys) { const r = q.get(k) as { status: RememberOutcome['status'] } | undefined; if (r) out.set(k, r.status); }
    return out;
  }

  /** 记成经验的写入情况（给管理员的同步状态）：待写几条、放弃几条 */
  writeStatus(): { pending: number; failed: number } {
    const r = db.prepare("SELECT SUM(status = 'pending') AS pending, SUM(status = 'failed') AS failed FROM knowledge_writes").get() as { pending: number | null; failed: number | null };
    return { pending: Number(r.pending ?? 0), failed: Number(r.failed ?? 0) };
  }
}

/**
 * 写进 ygl-trees 的那一条：正文开头是 frontmatter（cue 这件事是什么情况、lesson 取舍、evidence 市场里这次答复的不透明引用），
 * 这样以后能直接 promote 成方法；正文按中性写法（「遇到……时：……」），模板里不出现「你」。值都用 JSON 字符串写（合法的 YAML），换行压成空格
 */
export function noteOf(input: Pick<RememberInput, 'cue' | 'lesson' | 'evidence'>): { title: string; body: string } {
  const one = (v: string, n: number) => v.replace(/\s+/g, ' ').trim().slice(0, n);
  const cue = one(input.cue, 200), lesson = one(input.lesson, 500);
  const title = cue.slice(0, 100);
  const body = `---\ncue: ${JSON.stringify(cue)}\nlesson: ${JSON.stringify(lesson)}\nevidence: ${JSON.stringify(input.evidence)}\n---\n遇到「${cue}」时：${lesson}\n`;
  return { title, body };
}

/** 经验（kb）条目带上拍板人：经市场记下的给名字，别的给 null */
function withDecider(v: KnowledgeView, r: Pick<Row, 'kind' | 'ygl_id'>, deciders: Map<string, string | null>): KnowledgeView {
  return r.kind === 'note' ? { ...v, decided_by_name: deciders.get(r.ygl_id) ?? null } : v;
}

/** 来源的地址：只给 http/https 的绝对地址，别的（javascript:、本机路径）不给 */
function safeUrl(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 2000) return null;
  try { const u = new URL(v); return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null; } catch { return null; }
}

/**
 * 这一条实际按什么范围判：
 *   · ygl-trees 给了 scope 的，就用它（合规的 *、restricted、市场写法的 dept:）；给了别的（bench:、对不上写法的）只给管理层；
 *   · 没给 scope、有项目的：按「项目 → 部门」对照（projects，只含部门还在的）当那个部门的部门级；
 *   · 都没有、对不上的：只给管理层（restricted）。
 */
export function effectiveScope(r: Pick<Row, 'scope' | 'project'>, projects: ReadonlyMap<string, string> = new Map()): string {
  const s = r.scope;
  if (s === '') {
    const d = r.project ? projects.get(r.project) : undefined;
    return d !== undefined && MARKET_DEPT.test(`dept:${d}`) ? `dept:${d}` : 'restricted';
  }
  if (s === '*' || s === 'restricted') return s;
  if (MARKET_DEPT.test(s)) return s;
  // bench:<台>：统一判定还不认台范围（scopedVerdict 只认 dept:），先按只给管理层判——宁严勿宽
  return 'restricted';
}

function view(r: Row, scope: string): KnowledgeView {
  let tags: string[] = [];
  try { const t = JSON.parse(r.tags); if (Array.isArray(t)) tags = t.filter((x) => typeof x === 'string'); } catch { /* 坏了就当没有 */ }
  return {
    key: r.key, kind: PAGE_KIND[r.kind], title: r.title, summary: r.summary, status: r.status || null, tags,
    created: r.created || null, updated: r.updated || null, scope_label: scopeLabel(scope),
  };
}

/** 范围给人看的说法：全公司、领域名（同一个标识的领域；没有再找旧部门名，随部门表在清退第 2 片 2b 一起删；都读不到写「一个领域」）、只给管理层。不露标识 */
function scopeLabel(scope: string): string {
  if (scope === '*') return '全公司';
  if (scope.startsWith('dept:')) return svc<AreaService>('areas').get(scope.slice(5))?.name ?? svc<DepartmentService>('departments').scopeName(scope) ?? '一个领域';
  return '只给管理层';
}

/**
 * 看的人能不能看某个范围（规范 14：权限由授予给；关系只收窄，这里不用关系放宽）：
 *   · 全公司（*）：knowledge.read（看）。普通员工预设有业务的看，全员看得到。
 *   · 部门（dept:D）：管理层、属主（knowledge.read-restricted，拍板类，范围全部）；或者这个人持有范围正好是 dept:D 的授予盖住 knowledge.read。
 *     普通员工迁移来的那条范围「全部」的 member 不算——否则人人都看得到每个部门的。所以问 scopedVerdict 时带 exact，只认范围正好是 dept:D 的授予。
 *     条目照写 dept:D（ygl-trees 给的写法不变）；判定按领域问（第 1 步 PR3b）：领域 D 在、没撤时持 area:D 的授予也算（scopedVerdict 认），领域 D 撤了谁都看不到这一档。
 *   · 只给管理层（restricted，以及 bench:、对不上的、空的）：knowledge.read-restricted（拍板类），只有管理层、属主有；系统管理员、普通员工预设都没有。
 * 管理口令、匿名在路由那一层就拒了，到不了这里。
 */
export function visibility(actor: JudgedActor): (scope: string) => boolean {
  const memo = new Map<string, boolean>();
  const restricted = () => {
    if (!memo.has('restricted')) memo.set('restricted', judge({ actor, action: 'knowledge.read-restricted', kind: 'decide', declared: true }).verdict === 'allow');
    return memo.get('restricted')!;
  };
  return (scope: string) => {
    if (scope === '*') {
      if (!memo.has('*')) memo.set('*', judge({ actor, action: 'knowledge.read', kind: 'read', declared: true }).verdict === 'allow');
      return memo.get('*')!;
    }
    if (restricted()) return true;
    if (scope.startsWith('dept:') && actor.type === 'principal') {
      if (!memo.has(scope)) memo.set(scope, scopedVerdict({ principal: actor.id, action: 'knowledge.read', kind: 'read', scope, exact: true }).verdict === 'allow');
      return memo.get(scope)!;
    }
    return false;
  };
}
