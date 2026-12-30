/**
 * 属主/本人在市场里的每一次选择自动留底（经验库「我的选择」，第 1 片：自动留底）。
 *
 * 收三处：
 *   1. 会话页答的题（session-question）：DSH、Claude Code、Codex（及后续走同一条路的 Antigravity）选择题，
 *      仅在节点确认收下（taken: true）或已排队（delivered: 'queued'）时落库。
 *   2. 智能体请他定的事（draft-todo）：session_drafts 里带 todo 的卡片，点回答办成（sent/kept）或点「不用」（drop）落库；
 *      若 5 秒内点「撤回」（back）撤销「不用」，同步撤掉该条 drop 记录，便于重选。
 *   3. 「关注」答复卡（attention）：attention_answers 落成 done 且 2xx 时落库；启动时幂等补录已有可归属本人的历史行。
 *
 * 纪律：
 *   - 只记办成的；同一件事双击/重放/重复补录凭 (principal, dedupe_key) 唯一约束只留一条。
 *   - 写入前全部文本走已有的遮密钥（session-agents.ts 的 noSecrets）。
 *   - 留底失败记告警并吞掉，绝不阻断原答题/拍板动作。
 *   - 仅返回请求人自己的记录（WHERE principal = ?）；不设保留上限。
 *   - SQL 仅用 SQLite 与 PostgreSQL 共认写法；时间戳全部由代码生成（毫秒）。
 */
import { randomBytes } from 'node:crypto';
import { Service, type Context } from '@deepseek-ai/cordis';
import { db } from '../db.ts';
import { noSecrets } from './session-agents.ts';
import { SESSION_ID } from './seat-sessions.ts';
import type { TodoAsk } from './session-drafts.ts';

declare module '@deepseek-ai/cordis' {
  interface Context {
    ownerChoices: OwnerChoiceService;
  }
}

export type ChoiceSource = 'session-question' | 'draft-todo' | 'attention';
export type ChoiceAction = 'pick' | 'custom' | 'skip' | 'drop' | 'answer';

export interface ChoiceOptionView {
  label: string;
  description?: string;
  recommended?: boolean;
}

export interface OwnerChoiceView {
  id: string;
  source: ChoiceSource;
  category: string;
  category_label: string;
  asker: string;
  session: string | null;
  session_name: string | null;
  harness: string | null;
  harness_label: string | null;
  question: string;
  detail: string;
  options: ChoiceOptionView[];
  recommended: string | null;
  advice: string;
  selected: string[];
  custom: string;
  action: ChoiceAction;
  action_label: string;
  followed_recommended: boolean | null;
  created_at: string;
  created_at_ms: number;
}

export interface OwnerChoiceListResult {
  items: OwnerChoiceView[];
  total: number;
  all_count: number;
  sessions: { session: string; label: string; harness: string; count: number }[];
  askers: { asker: string; count: number }[];
  categories: { category: string; label: string; count: number }[];
  next_cursor: string | null;
}

export interface OwnerChoiceQuery {
  q?: string;
  session?: string;
  source?: ChoiceSource;
  asker?: string;
  category?: string;
  cursor?: string;
  limit?: number;
}

export interface CachedQuestionItem {
  id: string;
  question: string;
  header?: string;
  detail?: string;
  options: { label: string; description?: string }[];
  multiSelect?: boolean;
}

export interface CachedQuestionAsk {
  sessionName: string;
  harness: string;
  what: string;
  questions: CachedQuestionItem[];
  seenAt: number;
}

export interface SessionQuestionInput {
  principal: string;
  node: string;
  session: string;
  key: string;
  answers: { id: string; selected: string[]; custom?: string }[];
  cached?: CachedQuestionAsk;
  sessionMeta?: { name: string; harness: string };
  delivered: 'taken' | 'queued';
  atMs?: number;
}

export interface DraftTodoChoiceInput {
  principal: string;
  draftId: string;
  node: string;
  session: string;
  sessionName?: string;
  harness?: string;
  author: string;
  todo: TodoAsk;
  action: 'pick' | 'drop';
  pickedIndex?: number;
  delivered: 'sent' | 'kept' | 'dropped';
  atMs?: number;
}

export interface AttentionChoiceInput {
  source: string;
  sourceId: string;
  answer: string;
  answeredBy: string;
  title?: string;
  asker?: string;
  options?: string[];
  custom?: string;
  delegated?: 'assistant' | 'token' | 'delegate';
  atMs?: number;
}

interface ChoiceRow {
  id: string;
  principal: string;
  dedupe_key: string;
  source: ChoiceSource;
  category: string;
  asker: string;
  node: string;
  session: string;
  session_name: string;
  harness: string;
  question: string;
  detail: string;
  options_json: string;
  recommended: string;
  advice: string;
  selected_json: string;
  custom_text: string;
  choice_action: ChoiceAction;
  followed_rec: number | null;
  delivered_status: string;
  source_ref: string;
  created_at: number;
}

export const CHOICE_ID_RE = /^ch_[0-9a-f]{24}$/;
export const CHOICE_LIST_MAX = 100;
const CHOICE_LIST_DEFAULT = 20;

/** 推荐标记后缀（与 web/src/choice-view.ts 的 BEST 一致；调用前已 trim，不写 \s* 防回溯） */
const REC_SUFFIX = /(?:\((?:recommended|推荐)\)|（(?:recommended|推荐)）)$/i;

const CATEGORY_LABELS: Record<string, string> = {
  'session-question': '会话选择题',
  'draft-todo': '待定事项',
  'work-items': '事项拍板',
  'seat-asks': '席位提问',
  'change-requests': '变更审核',
  'mcp-access': '接口授权',
  'bench-mcp': '台接口授权',
  'principal-pending': '身份对接',
  'sop-runs': '流程验收',
  'a2a-peers': '节点确认',
};

const HARNESS_LABELS: Record<string, string> = {
  dsh: 'DSH',
  'claude-code': 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity',
  'pi-web': 'Pi Web',
};

const ACTION_LABELS: Record<ChoiceAction, string> = {
  pick: '选了选项',
  custom: '自己写了',
  skip: '跳过',
  drop: '不用',
  answer: '已处理',
};

const ATTENTION_ANSWER_TEXT: Record<string, string> = {
  release: '放行',
  withdraw: '撤回',
  verify: '验收',
  return: '退回',
  approve: '批准',
  reject: '驳回',
  answer: '答复',
  bind: '对接',
  finish: '验收通过',
  'confirm-key': '确认新公钥',
  disable: '停用这个对端',
};

const ATTENTION_DEFAULT_OPTIONS: Record<string, readonly string[]> = {
  'change-requests': ['approve', 'reject'],
  'mcp-access': ['approve', 'reject'],
  'bench-mcp': ['approve', 'reject'],
  'principal-pending': ['bind'],
  'sop-runs': ['finish'],
  'a2a-peers': ['confirm-key', 'disable'],
};

const textOf = (v: unknown, max: number): string => {
  if (typeof v !== 'string') return '';
  const cleaned = noSecrets(v.trim());
  if (!cleaned) return '';
  const chars = [...cleaned];
  return chars.length > max ? chars.slice(0, max).join('') + '…' : cleaned;
};

/** 去掉选项标签末尾的推荐标注 */
export function cleanOptionLabel(label: string): { clean: string; recommended: boolean } {
  const safe = noSecrets(label.trim());
  const recommended = REC_SUFFIX.test(safe);
  const clean = safe.replace(REC_SUFFIX, '').trim() || safe;
  return { clean, recommended };
}

export function categoryLabel(category: string): string {
  return CATEGORY_LABELS[category] ?? '其他';
}

export function harnessLabel(harness: string): string | null {
  if (!harness) return null;
  return HARNESS_LABELS[harness] ?? harness;
}

function inferHarness(session: string, given?: string): string {
  if (given) return given.slice(0, 40);
  if (!session) return '';
  if (SESSION_ID.test(session)) return 'dsh';
  const cut = session.indexOf(':');
  return cut > 0 ? session.slice(0, cut).slice(0, 40) : '';
}

function baseAttentionId(source: string, key: string): string {
  if (source === 'principal-pending') {
    const at = key.lastIndexOf('@');
    return at > 0 ? key.slice(0, at) : key;
  }
  if (source === 'work-items' || source === 'seat-asks' || source === 'owner-pending') {
    const c = key.indexOf(':');
    return c > 0 ? key.slice(0, c) : key;
  }
  return key;
}

function parseSqlUtc(raw: string): number {
  const s = raw.trim();
  if (!s) return Date.now();
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(s) ? `${s.replace(' ', 'T')}Z` : s;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) && ms > 0 ? ms : Date.now();
}

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, '\\$&');
}

function parseOptionsJson(raw: string): ChoiceOptionView[] {
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.flatMap((o) => {
      if (!o || typeof o !== 'object' || typeof (o as { label?: unknown }).label !== 'string') return [];
      const item = o as { label: string; description?: unknown; recommended?: unknown };
      return [{
        label: item.label,
        ...(typeof item.description === 'string' && item.description ? { description: item.description } : {}),
        ...(item.recommended === true ? { recommended: true } : {}),
      }];
    });
  } catch {
    return [];
  }
}

function parseStringArray(raw: string): string[] {
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function toView(r: ChoiceRow): OwnerChoiceView {
  return {
    id: r.id,
    source: r.source,
    category: r.category,
    category_label: categoryLabel(r.category),
    asker: r.asker,
    session: r.session || null,
    session_name: r.session_name || null,
    harness: r.harness || null,
    harness_label: harnessLabel(r.harness),
    question: r.question,
    detail: r.detail,
    options: parseOptionsJson(r.options_json),
    recommended: r.recommended || null,
    advice: r.advice,
    selected: parseStringArray(r.selected_json),
    custom: r.custom_text,
    action: r.choice_action,
    action_label: ACTION_LABELS[r.choice_action] ?? '已处理',
    followed_recommended: r.followed_rec === null ? null : r.followed_rec === 1,
    created_at: new Date(r.created_at).toISOString(),
    created_at_ms: r.created_at,
  };
}

/**
 * 判是否与推荐项一致（供第 2 片据此保留或停用经验）：
 *   - 无推荐项 → null
 *   - 跳过（skip）、不用（drop）→ null（跳过是让它自己定，不用多半是过期了，都不代表反对推荐）
 *   - 自己写了内容（custom 非空或 action === 'custom'）→ null（文字可能正是推荐那条的意思，机器判不出）
 *   - 明确点了选项且无自写，所选集合与推荐集合完全一致为 1，否则为 0
 */
export function computeFollowedRec(
  recommendedClean: readonly string[],
  selectedClean: readonly string[],
  custom: string,
  action: ChoiceAction = 'pick',
): 0 | 1 | null {
  if (!recommendedClean.length) return null;
  if (action === 'skip' || action === 'drop' || action === 'custom') return null;
  if (custom.trim() || !selectedClean.length) return null;
  const recSet = new Set(recommendedClean);
  const selSet = new Set(selectedClean);
  if (recSet.size !== selSet.size) return 0;
  for (const r of recSet) if (!selSet.has(r)) return 0;
  return 1;
}

/** 凡是助理、代办、令牌替本人办的，一律不记入「我的选择」 */
export function isDelegatedChoice(input: { delegated?: string; answeredBy?: string }): boolean {
  if (input.delegated) return true;
  const by = (input.answeredBy ?? '').trim();
  if (!by) return true;
  if (by === 'admin-token' || by === 'cli' || by === 'anonymous' || by.startsWith('mcp:') || by.includes('令牌') || by.includes('代办')) return true;
  return false;
}

export function parseCursor(raw: string): { at: number; id: string } | null {
  const cut = raw.indexOf(':');
  if (cut <= 0) return null;
  const atStr = raw.slice(0, cut), id = raw.slice(cut + 1);
  if (!/^[0-9]{1,16}$/.test(atStr) || !CHOICE_ID_RE.test(id)) return null;
  const at = Number(atStr);
  return Number.isSafeInteger(at) && at > 0 ? { at, id } : null;
}

export class OwnerChoiceService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'ownerChoices');
    this.backfillHistory();
  }

  /** 将答复人解析为启用或历史存在的真实主体（kind = 'person'）；admin-token / cli / anonymous 等非个人身份返回 null */
  private resolvePersonPrincipal(raw: string): string | null {
    const by = raw.trim();
    if (!by || by === 'admin-token' || by === 'cli' || by === 'anonymous' || by.startsWith('mcp:')) return null;
    if (by.startsWith('odoo:')) {
      const login = by.slice(5).trim();
      if (!login) return null;
      const rows = db.prepare(`SELECT p.id FROM principal_identities pi JOIN principals p ON p.id = pi.principal_id WHERE pi.provider = 'odoo' AND pi.external_id = ? AND p.kind = 'person'`)
        .all(login) as { id: string }[];
      return rows.length === 1 ? rows[0].id : null;
    }
    const row = db.prepare(`SELECT id FROM principals WHERE id = ? AND kind = 'person'`).get(by) as { id: string } | undefined;
    return row ? row.id : null;
  }

  private displayNameOf(principal: string): string {
    if (!principal) return '';
    const row = db.prepare(`SELECT display_name FROM principals WHERE id = ?`).get(principal) as { display_name?: string } | undefined;
    return textOf(row?.display_name ?? '', 120);
  }

  /** 将内部发起方标识（mcp:<名> / user:<名> / odoo:<名>）转为人可读名称，避免页面露出内部前缀 */
  private readableAsker(raw: string): string {
    const s = raw.trim();
    if (!s) return '';
    if (s.startsWith('mcp:')) {
      const name = s.slice(4).trim();
      if (!name) return '智能体';
      const row = db.prepare(`SELECT display_name FROM mcp_sessions WHERE name = ? ORDER BY id DESC LIMIT 1`).get(name) as { display_name?: string } | undefined;
      return textOf(row?.display_name?.trim() || name, 200);
    }
    if (s.startsWith('user:')) {
      return this.displayNameOf(s) || textOf(s.slice(5), 200);
    }
    if (s.startsWith('odoo:')) {
      const p = this.resolvePersonPrincipal(s);
      return (p && this.displayNameOf(p)) || textOf(s.slice(5), 200);
    }
    return textOf(s, 200);
  }

  private insertOne(row: {
    principal: string;
    dedupeKey: string;
    source: ChoiceSource;
    category: string;
    asker: string;
    node: string;
    session: string;
    sessionName: string;
    harness: string;
    question: string;
    detail: string;
    options: ChoiceOptionView[];
    recommended: string;
    advice: string;
    selected: string[];
    custom: string;
    action: ChoiceAction;
    followedRec: 0 | 1 | null;
    deliveredStatus: string;
    sourceRef: string;
    createdAt: number;
  }): string | null {
    const id = 'ch_' + randomBytes(12).toString('hex');
    const question = textOf(row.question, 2000) || '未命名选择';
    const options = row.options.slice(0, 50).map((o) => ({
      label: textOf(o.label, 500) || '选项',
      ...(o.description ? { description: textOf(o.description, 500) } : {}),
      ...(o.recommended ? { recommended: true } : {}),
    }));
    const selected = row.selected.slice(0, 50).map((s) => textOf(s, 500)).filter(Boolean);
    const info = db.prepare(`
      INSERT INTO owner_choices (
        id, principal, dedupe_key, source, category, asker, node, session, session_name, harness,
        question, detail, options_json, recommended, advice, selected_json, custom_text,
        choice_action, followed_rec, delivered_status, source_ref, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (principal, dedupe_key) DO NOTHING
    `).run(
      id,
      row.principal,
      row.dedupeKey,
      row.source,
      textOf(row.category, 64) || row.source,
      textOf(row.asker, 200),
      row.node.slice(0, 64),
      row.session.slice(0, 161),
      textOf(row.sessionName, 200),
      row.harness.slice(0, 40),
      question,
      textOf(row.detail, 4000),
      JSON.stringify(options),
      textOf(row.recommended, 500),
      textOf(row.advice, 500),
      JSON.stringify(selected),
      textOf(row.custom, 4000),
      row.action,
      row.followedRec,
      row.deliveredStatus.slice(0, 32),
      row.sourceRef.slice(0, 300),
      row.createdAt,
    );
    return Number(info.changes) > 0 ? id : null;
  }

  /** 1. 会话页选择题留底（留底失败绝不抛错） */
  recordSessionQuestion(input: SessionQuestionInput): string[] {
    try {
      const principal = this.resolvePersonPrincipal(input.principal);
      if (!principal) return [];
      const at = input.atMs ?? Date.now();
      const harness = inferHarness(input.session, input.cached?.harness || input.sessionMeta?.harness);
      const sessionName = textOf(input.cached?.sessionName || input.sessionMeta?.name || '', 200);
      const asker = sessionName || harnessLabel(harness) || '会话';
      const byId = new Map<string, CachedQuestionItem>();
      for (const q of input.cached?.questions ?? []) byId.set(q.id, q);
      const ids: string[] = [];
      for (const ans of input.answers) {
        const q = byId.get(ans.id);
        const rawOptions = q?.options ?? [];
        const options: ChoiceOptionView[] = rawOptions.map((o) => {
          const { clean, recommended } = cleanOptionLabel(o.label);
          return { label: clean, ...(o.description ? { description: o.description } : {}), ...(recommended ? { recommended: true } : {}) };
        });
        const recClean = options.filter((o) => o.recommended).map((o) => o.label);
        const selectedClean = ans.selected.map((s) => cleanOptionLabel(s).clean).filter(Boolean);
        const custom = typeof ans.custom === 'string' ? ans.custom.trim() : '';
        const action: ChoiceAction = selectedClean.length > 0 ? 'pick' : custom ? 'custom' : 'skip';
        const followedRec = computeFollowedRec(recClean, selectedClean, custom, action);
        const question = q?.question || input.cached?.what || (selectedClean[0] ? `选择：${selectedClean.join('、')}` : custom ? '自定义答复' : '跳过选择题');
        const detailParts = [q?.header ? `主题：${q.header}` : '', q?.detail ?? ''].filter(Boolean);
        const inserted = this.insertOne({
          principal,
          dedupeKey: `session-question:${input.node}:${input.session}:${input.key}:${ans.id}`,
          source: 'session-question',
          category: 'session-question',
          asker,
          node: input.node,
          session: input.session,
          sessionName,
          harness,
          question,
          detail: detailParts.join('\n\n'),
          options,
          recommended: recClean.join('、'),
          advice: '',
          selected: selectedClean,
          custom,
          action,
          followedRec,
          deliveredStatus: input.delivered,
          sourceRef: `${input.key}:${ans.id}`,
          createdAt: at,
        });
        if (inserted) ids.push(inserted);
      }
      return ids;
    } catch (e) {
      console.warn(JSON.stringify({ source: 'owner-choices', event: 'record-failed', kind: 'session-question', error: String((e as Error)?.message ?? e).slice(0, 200), at: new Date().toISOString() }));
      return [];
    }
  }

  /** 2. 智能体请他定的事（带 todo 的 session_drafts）留底 */
  recordDraftTodo(input: DraftTodoChoiceInput): string | null {
    try {
      const principal = this.resolvePersonPrincipal(input.principal);
      if (!principal) return null;
      const at = input.atMs ?? Date.now();
      const harness = inferHarness(input.session, input.harness);
      const answers = input.todo.answers ?? [];
      const options: ChoiceOptionView[] = answers.map((a, idx) => ({
        label: a.label,
        ...(a.text && a.text !== a.label ? { description: a.text } : {}),
        ...(idx === 0 ? { recommended: true } : {}),
      }));
      const recommended = answers[0]?.label ?? '';
      const advice = input.todo.advice ?? '';
      let selected: string[] = [];
      let action: ChoiceAction = 'drop';
      // 点「不用」多半是过期或暂不需要，不代表反对推荐，followed_rec 必须留空
      let followedRec: 0 | 1 | null = null;
      if (input.action === 'pick') {
        const idx = typeof input.pickedIndex === 'number' ? input.pickedIndex : -1;
        const picked = idx >= 0 && idx < answers.length ? answers[idx] : undefined;
        action = 'pick';
        selected = picked ? [picked.label] : [];
        followedRec = recommended && picked ? (idx === 0 ? 1 : 0) : null;
      }
      return this.insertOne({
        principal,
        dedupeKey: `draft-todo:${input.draftId}`,
        source: 'draft-todo',
        category: 'draft-todo',
        asker: input.author,
        node: input.node,
        session: input.session,
        sessionName: input.sessionName ?? '',
        harness,
        question: input.todo.title,
        detail: input.todo.why ?? '',
        options,
        recommended,
        advice,
        selected,
        custom: '',
        action,
        followedRec,
        deliveredStatus: input.delivered,
        sourceRef: input.draftId,
        createdAt: at,
      });
    } catch (e) {
      console.warn(JSON.stringify({ source: 'owner-choices', event: 'record-failed', kind: 'draft-todo', error: String((e as Error)?.message ?? e).slice(0, 200), at: new Date().toISOString() }));
      return null;
    }
  }

  /** 点「不用」后 5 秒内点「撤回」（back）：撤掉未落定的 drop 留底 */
  retractDraftDrop(principal: string, draftId: string): void {
    try {
      const p = this.resolvePersonPrincipal(principal);
      if (!p) return;
      db.prepare(`DELETE FROM owner_choices WHERE principal = ? AND dedupe_key = ? AND choice_action = 'drop'`)
        .run(p, `draft-todo:${draftId}`);
    } catch (e) {
      console.warn(JSON.stringify({ source: 'owner-choices', event: 'retract-failed', kind: 'draft-todo', error: String((e as Error)?.message ?? e).slice(0, 200), at: new Date().toISOString() }));
    }
  }

  /** 3. 「关注」答复卡留底（实时 + 历史补录共用） */
  recordAttention(input: AttentionChoiceInput): string | null {
    try {
      if (isDelegatedChoice({ delegated: input.delegated, answeredBy: input.answeredBy })) return null;
      const principal = this.resolvePersonPrincipal(input.answeredBy);
      if (!principal) return null;
      const baseId = baseAttentionId(input.source, input.sourceId);
      const enriched = this.enrichAttention(input.source, input.sourceId, baseId, input.answer, input.title ?? '');
      const answerLabel = ATTENTION_ANSWER_TEXT[input.answer] ?? input.answer;

      // 选项列表：优先用实时卡片上的答法/提问选项，其次用来源推断的默认答法
      let options: ChoiceOptionView[] = [];
      if (input.source === 'seat-asks' && enriched.seatOptions.length > 0) {
        options = enriched.seatOptions.map((label) => ({ label }));
      } else if (input.options && input.options.length > 0) {
        options = input.options.map((a) => ({ label: ATTENTION_ANSWER_TEXT[a] ?? a }));
      } else {
        options = enriched.defaultOptions.map((a) => ({ label: ATTENTION_ANSWER_TEXT[a] ?? a }));
      }

      const custom = (input.custom ?? '').trim();
      let selected: string[] = [answerLabel];
      let customOut = custom;
      if (input.source === 'seat-asks' && custom) {
        if (enriched.seatOptions.includes(custom)) {
          selected = [custom];
          customOut = '';
        } else {
          selected = [answerLabel];
        }
      }

      const question = enriched.title || `${categoryLabel(input.source)}：${answerLabel}`;
      const asker = this.readableAsker(input.asker || enriched.asker) || categoryLabel(input.source);
      return this.insertOne({
        principal,
        dedupeKey: `attention:${input.source}:${input.sourceId}`,
        source: 'attention',
        category: input.source,
        asker,
        node: '',
        session: '',
        sessionName: '',
        harness: '',
        question,
        detail: enriched.detail,
        options,
        recommended: '',
        advice: '',
        selected,
        custom: customOut,
        action: 'answer',
        followedRec: null,
        deliveredStatus: 'done',
        sourceRef: `${input.source}:${input.sourceId}`,
        createdAt: input.atMs ?? Date.now(),
      });
    } catch (e) {
      console.warn(JSON.stringify({ source: 'owner-choices', event: 'record-failed', kind: 'attention', error: String((e as Error)?.message ?? e).slice(0, 200), at: new Date().toISOString() }));
      return null;
    }
  }

  /** 从已有业务表补全关注条目的标题、发起人、席位提问选项（容错：查不到就给空） */
  private enrichAttention(source: string, sourceId: string, baseId: string, answer: string, givenTitle: string): {
    title: string;
    detail: string;
    asker: string;
    seatOptions: string[];
    defaultOptions: readonly string[];
  } {
    let title = givenTitle.trim();
    let detail = '';
    let asker = '';
    let seatOptions: string[] = [];
    let defaultOptions: readonly string[] = ATTENTION_DEFAULT_OPTIONS[source] ?? [answer];

    if (source === 'work-items') {
      defaultOptions = answer === 'verify' || answer === 'return' ? ['verify', 'return'] : answer === 'release' || answer === 'withdraw' ? ['release', 'withdraw'] : [answer];
      const item = db.prepare(`SELECT title, creator_principal FROM work_items WHERE id = ?`).get(baseId) as { title?: string; creator_principal?: string } | undefined;
      if (item) {
        if (!title && item.title) title = item.title;
        if (item.creator_principal) asker = this.displayNameOf(item.creator_principal) || item.creator_principal;
      }
    } else if (source === 'mcp-access') {
      const r = db.prepare(`SELECT tools, reason FROM mcp_access_requests WHERE id = ?`).get(Number(sourceId)) as { tools: string; reason: string } | undefined;
      let names: unknown = [];
      try { names = JSON.parse(r?.tools ?? '[]'); } catch { /* 写坏了的当没写 */ }
      detail = [Array.isArray(names) && names.length ? `要的工具：${names.join('、')}` : '', r?.reason ? `理由：${r.reason}` : ''].filter(Boolean).join('\n');
    } else if (source === 'seat-asks') {
      defaultOptions = ['answer'];
      const colon = sourceId.indexOf(':');
      const askLogId = colon > 0 ? Number(sourceId.slice(colon + 1)) : NaN;
      if (Number.isInteger(askLogId) && askLogId > 0) {
        const log = db.prepare(`SELECT event_id, actor, detail FROM workbench_event_log WHERE id = ?`).get(askLogId) as { event_id?: string; actor?: string; detail?: string } | undefined;
        if (log) {
          if (log.actor) asker = log.actor;
          try {
            const parsed = JSON.parse(log.detail || '{}') as { reason?: unknown; question?: { text?: unknown; options?: unknown } };
            const qText = typeof parsed.question?.text === 'string' && parsed.question.text.trim()
              ? parsed.question.text.trim()
              : typeof parsed.reason === 'string' && parsed.reason.trim()
                ? parsed.reason.trim()
                : '';
            if (qText) {
              if (!title) title = qText;
              else if (qText !== title) detail = qText;
            }
            if (Array.isArray(parsed.question?.options)) {
              seatOptions = parsed.question.options.filter((x): x is string => typeof x === 'string' && x.trim() !== '');
            }
          } catch { /* ignore malformed detail */ }
          if (!title && log.event_id) {
            const wi = db.prepare(`SELECT title FROM work_items WHERE source_ref = ?`).get(log.event_id) as { title?: string } | undefined;
            if (wi?.title) title = wi.title;
          }
        }
      }
    }
    return { title, detail, asker, seatOptions, defaultOptions };
  }

  /**
   * 核验历史席位提问答复是否由助理代办（via=assistant）：
   *   - 找得到对应 work_item_log 且 detail.via 非空 -> 'delegated'（跳过）
   *   - 找不到日志、编号不对或 detail 损坏（分不清谁答的）-> 'ambiguous'（跳过）
   *   - 找得到日志、detail 合法且无 via -> 'human'（并顺带取回答复正文）
   */
  private inspectSeatAskHistory(sourceId: string, bodyJson: string): { status: 'delegated' } | { status: 'ambiguous' } | { status: 'human'; answerText: string } {
    const colon = sourceId.indexOf(':');
    const askLogId = colon > 0 ? Number(sourceId.slice(colon + 1)) : NaN;
    if (!Number.isInteger(askLogId) || askLogId <= 0) return { status: 'ambiguous' };
    let itemId = '';
    const askRow = db.prepare(`SELECT event_id FROM workbench_event_log WHERE id = ?`).get(askLogId) as { event_id?: string } | undefined;
    if (askRow?.event_id) {
      itemId = `wi_${askRow.event_id}`;
    } else if (bodyJson) {
      try {
        const parsedBody = JSON.parse(bodyJson) as { item_id?: unknown };
        if (typeof parsedBody?.item_id === 'string' && parsedBody.item_id.startsWith('wi_')) itemId = parsedBody.item_id;
      } catch { /* fall through to ambiguous */ }
    }
    if (!itemId) return { status: 'ambiguous' };
    const logs = db.prepare(`SELECT detail FROM work_item_log WHERE item_id = ? AND fact = 'answer' AND rejected = '' ORDER BY seq ASC`)
      .all(itemId) as { detail?: string }[];
    for (const row of logs) {
      let detail: { ask_id?: unknown; via?: unknown; answer?: unknown };
      try { detail = JSON.parse(row.detail || '{}') as { ask_id?: unknown; via?: unknown; answer?: unknown }; } catch { return { status: 'ambiguous' }; }
      if (String(detail.ask_id ?? '') !== String(askLogId)) continue;
      if (typeof detail.via === 'string' && detail.via.trim() !== '') return { status: 'delegated' };
      return { status: 'human', answerText: typeof detail.answer === 'string' ? detail.answer : '' };
    }
    return { status: 'ambiguous' };
  }

  /** 核验历史事项拍板日志是否带 via（助理/代办）；仅跳过明确带 via 的行 */
  private isWorkItemDelegatedHistory(sourceId: string, answer: string): boolean {
    if (answer !== 'verify' && answer !== 'return' && answer !== 'release') return false;
    const baseId = baseAttentionId('work-items', sourceId);
    const logs = db.prepare(`SELECT detail FROM work_item_log WHERE item_id = ? AND fact = ? AND rejected = '' ORDER BY seq DESC LIMIT 5`)
      .all(baseId, answer) as { detail?: string }[];
    for (const row of logs) {
      try {
        const d = JSON.parse(row.detail || '{}') as { via?: unknown };
        if (typeof d.via === 'string' && d.via.trim() !== '') return true;
      } catch { /* ignore */ }
    }
    return false;
  }

  /** 核验历史台接口授权是否由个人令牌/助理代办批出 */
  private isBenchMcpDelegatedHistory(sourceId: string): boolean {
    const m = /^([a-z0-9][a-z0-9-]{0,63}):([1-9]\d{0,8})$/.exec(sourceId);
    if (!m) return false;
    try {
      const row = db.prepare(`SELECT decided_by FROM bench_mcp_requests WHERE bench = ? AND id = ?`).get(m[1], Number(m[2])) as { decided_by?: string } | undefined;
      const by = (row?.decided_by ?? '').trim();
      return Boolean(by && (by.includes('令牌') || by.includes('代办') || by.includes('助理')));
    } catch {
      return false;
    }
  }

  /**
   * 启动时幂等补录历史：仅按去重键左连接查尚未补录的 attention_answers 与 session_drafts（补完后再次启动扫描零行）。
   * 跳过非个人/口令、事件日志带 via=assistant 以及分不清归属或来源的行，并在启动日志里汇报个数。
   */
  backfillHistory(): {
    scannedAttention: number;
    scannedDrafts: number;
    attention: number;
    drafts: number;
    skippedDelegated: number;
    skippedAmbiguous: number;
    skippedNonPersonal: number;
  } {
    let scannedAttention = 0;
    let scannedDrafts = 0;
    let attentionCount = 0;
    let draftCount = 0;
    let skippedDelegated = 0;
    let skippedAmbiguous = 0;
    let skippedNonPersonal = 0;
    try {
      const principalCache = new Map<string, string | null>();
      const resolveCached = (raw: string): string | null => {
        if (principalCache.has(raw)) return principalCache.get(raw)!;
        const resolved = this.resolvePersonPrincipal(raw);
        principalCache.set(raw, resolved);
        return resolved;
      };

      const attRows = db.prepare(`
        SELECT a.source, a.source_id, a.answer, a.answered_by, a.at, a.title, a.body
        FROM attention_answers a
        LEFT JOIN owner_choices oc
          ON oc.dedupe_key = ('attention:' || a.source || ':' || a.source_id)
        WHERE a.state = 'done'
          AND a.status BETWEEN 200 AND 299
          AND oc.id IS NULL
        ORDER BY a.at ASC, a.source ASC, a.source_id ASC
      `).all() as { source: string; source_id: string; answer: string; answered_by: string; at: string; title: string; body: string }[];
      scannedAttention = attRows.length;

      for (const r of attRows) {
        const by = (r.answered_by ?? '').trim();
        if (!by || by === 'admin-token' || by === 'cli' || by === 'anonymous' || by.startsWith('mcp:')) {
          skippedNonPersonal++;
          continue;
        }
        if (by.includes('令牌') || by.includes('代办')) {
          skippedDelegated++;
          continue;
        }
        if (!resolveCached(by)) {
          skippedAmbiguous++;
          continue;
        }
        let custom: string | undefined;
        if (r.source === 'seat-asks') {
          const check = this.inspectSeatAskHistory(r.source_id, r.body);
          if (check.status === 'delegated') {
            skippedDelegated++;
            continue;
          }
          if (check.status === 'ambiguous') {
            skippedAmbiguous++;
            continue;
          }
          if (check.answerText) custom = check.answerText;
        } else if (r.source === 'work-items') {
          if (this.isWorkItemDelegatedHistory(r.source_id, r.answer)) {
            skippedDelegated++;
            continue;
          }
        } else if (r.source === 'bench-mcp') {
          if (this.isBenchMcpDelegatedHistory(r.source_id)) {
            skippedDelegated++;
            continue;
          }
        }
        const id = this.recordAttention({
          source: r.source,
          sourceId: r.source_id,
          answer: r.answer,
          answeredBy: r.answered_by,
          title: r.title,
          ...(custom ? { custom } : {}),
          atMs: parseSqlUtc(r.at),
        });
        if (id) attentionCount++;
      }

      const draftRows = db.prepare(`
        SELECT d.id, d.node, d.session, d.author, d.todo, d.state, d.picked, d.delivered, d.closed_at, d.closed_by
        FROM session_drafts d
        LEFT JOIN owner_choices oc
          ON oc.dedupe_key = ('draft-todo:' || d.id)
        WHERE d.todo IS NOT NULL
          AND d.state IN ('sent', 'dropped')
          AND d.closed_by IS NOT NULL
          AND d.closed_at IS NOT NULL
          AND oc.id IS NULL
        ORDER BY d.closed_at ASC, d.id ASC
      `).all() as {
        id: string; node: string; session: string; author: string; todo: string;
        state: 'sent' | 'dropped'; picked: string | null; delivered: number | null; closed_at: number; closed_by: string;
      }[];
      scannedDrafts = draftRows.length;

      for (const d of draftRows) {
        if (d.state === 'sent' && d.picked === null) {
          skippedAmbiguous++;
          continue;
        }
        if (!resolveCached(d.closed_by)) {
          skippedAmbiguous++;
          continue;
        }
        let todo: TodoAsk;
        try { todo = JSON.parse(d.todo) as TodoAsk; } catch { skippedAmbiguous++; continue; }
        if (!todo || typeof todo.title !== 'string') { skippedAmbiguous++; continue; }
        const pickedIndex = d.state === 'sent' && d.picked !== null && Array.isArray(todo.answers)
          ? todo.answers.findIndex((a) => a.label === d.picked)
          : undefined;
        const id = this.recordDraftTodo({
          principal: d.closed_by,
          draftId: d.id,
          node: d.node,
          session: d.session,
          author: d.author,
          todo,
          action: d.state === 'sent' ? 'pick' : 'drop',
          pickedIndex: pickedIndex !== undefined && pickedIndex >= 0 ? pickedIndex : undefined,
          delivered: d.state === 'dropped' ? 'dropped' : d.delivered === 0 ? 'kept' : 'sent',
          atMs: d.closed_at,
        });
        if (id) draftCount++;
      }

      if (attentionCount > 0 || draftCount > 0 || skippedDelegated > 0 || skippedAmbiguous > 0 || skippedNonPersonal > 0) {
        console.log(JSON.stringify({
          source: 'owner-choices',
          event: 'backfill',
          scanned_attention: scannedAttention,
          scanned_drafts: scannedDrafts,
          attention: attentionCount,
          drafts: draftCount,
          skipped_delegated: skippedDelegated,
          skipped_ambiguous: skippedAmbiguous,
          skipped_non_personal: skippedNonPersonal,
          at: new Date().toISOString(),
        }));
      }
    } catch (e) {
      console.warn(JSON.stringify({ source: 'owner-choices', event: 'backfill-failed', error: String((e as Error)?.message ?? e).slice(0, 200), at: new Date().toISOString() }));
    }
    return { scannedAttention, scannedDrafts, attention: attentionCount, drafts: draftCount, skippedDelegated, skippedAmbiguous, skippedNonPersonal };
  }

  /** 列出当前登录本人的选择记录（新的在前），支持按关键词、会话、来源、谁问的、哪类事筛选 */
  list(principal: string, query: OwnerChoiceQuery = {}): OwnerChoiceListResult {
    const limit = Math.max(1, Math.min(CHOICE_LIST_MAX, query.limit ?? CHOICE_LIST_DEFAULT));
    const where: string[] = ['principal = ?'];
    const params: (string | number)[] = [principal];

    if (query.source) {
      where.push('source = ?');
      params.push(query.source);
    }
    if (query.session !== undefined && query.session !== '') {
      if (query.session === '__none__') {
        where.push("session = ''");
      } else {
        where.push('session = ?');
        params.push(query.session);
      }
    }
    if (query.asker !== undefined && query.asker !== '') {
      where.push('asker = ?');
      params.push(query.asker);
    }
    if (query.category !== undefined && query.category !== '') {
      where.push('category = ?');
      params.push(query.category);
    }
    if (query.q && query.q.trim()) {
      const pattern = `%${escapeLike(query.q.trim())}%`;
      where.push(`(
        LOWER(question) LIKE LOWER(?) ESCAPE '\\'
        OR LOWER(detail) LIKE LOWER(?) ESCAPE '\\'
        OR LOWER(session_name) LIKE LOWER(?) ESCAPE '\\'
        OR LOWER(asker) LIKE LOWER(?) ESCAPE '\\'
        OR LOWER(selected_json) LIKE LOWER(?) ESCAPE '\\'
        OR LOWER(custom_text) LIKE LOWER(?) ESCAPE '\\'
        OR LOWER(recommended) LIKE LOWER(?) ESCAPE '\\'
        OR LOWER(advice) LIKE LOWER(?) ESCAPE '\\'
      )`);
      params.push(pattern, pattern, pattern, pattern, pattern, pattern, pattern, pattern);
    }

    const baseWhere = where.join(' AND ');
    const totalRow = db.prepare(`SELECT COUNT(*) AS n FROM owner_choices WHERE ${baseWhere}`).get(...params) as { n: number };
    const allRow = db.prepare(`SELECT COUNT(*) AS n FROM owner_choices WHERE principal = ?`).get(principal) as { n: number };

    const pageWhere = [...where];
    const pageParams = [...params];
    if (query.cursor) {
      const parsed = parseCursor(query.cursor);
      if (parsed) {
        pageWhere.push('(created_at < ? OR (created_at = ? AND id < ?))');
        pageParams.push(parsed.at, parsed.at, parsed.id);
      }
    }

    const rows = db.prepare(`
      SELECT * FROM owner_choices
      WHERE ${pageWhere.join(' AND ')}
      ORDER BY created_at DESC, id DESC
      LIMIT ?
    `).all(...pageParams, limit + 1) as unknown as ChoiceRow[];

    const hasMore = rows.length > limit;
    const slice = hasMore ? rows.slice(0, limit) : rows;
    const last = slice[slice.length - 1];
    const next_cursor = hasMore && last ? `${last.created_at}:${last.id}` : null;

    // 按会话聚合（仅当前本人自己的记录，最多列 100 个最近会话）
    const sessionRows = db.prepare(`
      SELECT session,
             COALESCE(MAX(CASE WHEN session_name <> '' THEN session_name ELSE NULL END), '') AS session_name,
             COALESCE(MAX(CASE WHEN harness <> '' THEN harness ELSE NULL END), '') AS harness,
             COUNT(*) AS n,
             MAX(created_at) AS latest
      FROM owner_choices
      WHERE principal = ? AND session <> ''
      GROUP BY session
      ORDER BY latest DESC, session ASC
      LIMIT 100
    `).all(principal) as { session: string; session_name: string; harness: string; n: number }[];

    const sessions = sessionRows.map((s) => ({
      session: s.session,
      label: s.session_name || (harnessLabel(s.harness) ? `${harnessLabel(s.harness)} 会话` : '未命名会话'),
      harness: s.harness,
      count: Number(s.n),
    }));

    // 按「谁问的」「哪类事」聚合（供筛选与下一片查询）
    const askerRows = db.prepare(`
      SELECT asker, COUNT(*) AS n
      FROM owner_choices
      WHERE principal = ? AND asker <> ''
      GROUP BY asker
      ORDER BY n DESC, asker ASC
      LIMIT 100
    `).all(principal) as { asker: string; n: number }[];

    const catRows = db.prepare(`
      SELECT category, COUNT(*) AS n
      FROM owner_choices
      WHERE principal = ?
      GROUP BY category
      ORDER BY n DESC, category ASC
      LIMIT 50
    `).all(principal) as { category: string; n: number }[];

    return {
      items: slice.map(toView),
      total: Number(totalRow.n),
      all_count: Number(allRow.n),
      sessions,
      askers: askerRows.map((a) => ({ asker: a.asker, count: Number(a.n) })),
      categories: catRows.map((c) => ({ category: c.category, label: categoryLabel(c.category), count: Number(c.n) })),
      next_cursor,
    };
  }

  /** 从旧到新，接着某一条往后读（总结经验的智能体一页页读，owner-lessons.ts）；严格按本人 principal 过滤 */
  after(principal: string, from: { at: number; id: string } | undefined, limit: number): OwnerChoiceView[] {
    const { at, id } = from ?? { at: 0, id: '' };
    return (db.prepare('SELECT * FROM owner_choices WHERE principal = ? AND (created_at > ? OR (created_at = ? AND id > ?)) ORDER BY created_at, id LIMIT ?')
      .all(principal, at, at, id, limit) as unknown as ChoiceRow[]).map(toView);
  }

  /** 读取单条详情（严格按本人 principal 过滤；别人的或不存在的均返回 null） */
  get(principal: string, id: string): OwnerChoiceView | null {
    if (!CHOICE_ID_RE.test(id)) return null;
    const row = db.prepare(`SELECT * FROM owner_choices WHERE id = ? AND principal = ?`).get(id, principal) as unknown as ChoiceRow | undefined;
    return row ? toView(row) : null;
  }
}
