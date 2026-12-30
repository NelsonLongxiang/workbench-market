/**
 * 从属主的选择里总结出来的经验（经验库「我的经验」）：什么情况、怎么办、出自哪几次选择。
 * 选择由市场自动留底（owner-choices.ts）；读、写、判由属主亲手给过授予的智能体做（四个 MCP 工具，owner-lesson-mcp-tools.ts）。智能体说了不算的几样都在这里定：
 *
 * - 是谁的：给出这一项的那位属主的。他不再是属主，这一项就用不了。
 * - 凭什么：至少两次、是两件不同的事；每次写凭哪一句，那一句一定出自他选的那一项，或者他自己写的字。点了推荐的、跳过的、点了不用的都不算。
 * - 哪一档：刚写成是试用；后来又有两件别的事判了一致，转成正式；有一次不一样就停用，不再变。他点了推荐、推荐又和经验相反的，也算不一样。
 *   试用的两周没碰上就收起来，不给别的智能体看，再碰上自己回来。
 * - 能不能照做：碰到写业务系统、对外发送、花钱、删除、授权、登录的，只能把推荐排到前面，仍由他本人点。认字面认不全，所以每一条「照做」都带着同一句例外。
 * - 他删掉的：同一类（动作、碰什么、在取舍什么都一样）不许再写。只有他本人能删、能撤回（routes/owner-lessons.ts）。
 */
import { randomBytes } from 'node:crypto';
import { Service } from '@deepseek-ai/cordis';
import { defineConfig } from '../config.ts';
import { db } from '../db.ts';
import { HttpError } from '../errors.ts';
import { LESSON_ACTIONS, LESSON_TOUCHES, OWNER_ONLY_TOUCHES } from '../owner-lesson-mcp-tools.ts';
import type { GrantService } from './grant.ts';
import type { McpService } from './mcp.ts';
import type { JsonObject } from './node-delegate.ts';
import { CHOICE_ID_RE, CHOICE_LIST_MAX, parseCursor, type OwnerChoiceService, type OwnerChoiceView } from './owner-choices.ts';
import type { PrincipalService } from './principal.ts';
import { fitting, noSecrets } from './session-agents.ts';
import { wordsFrom } from './session-drafts.ts';

export const LESSON_ID_RE = /^ls_[0-9a-f]{24}$/;
/** 选了别的类、字面上又碰到这些的，照样只能把推荐排到前面。部署方自己的系统叫什么，从 WM_LESSON_RED_WORDS 加 */
const RED = /付款|打款|转账|付费|花钱|充值|报销|对外|外发|群发|发给(?:客户|供应商|供方)|删除|删掉|清空|销毁|授权|权限|登录|密码|口令|令牌|密钥|账号|业务系统|过账|入账/;

/** 出处至少几次、最多几次；转成正式要几件事一致；试用的多久没碰上就收起来；一位属主最多留几条 */
const SOURCES_MIN = 2, SOURCES_MAX = 20, AGREED = 2, AWAY = 14 * 86_400_000, MOST = 200;

/** 带着哪个令牌来的（McpSess） */
interface Caller { readonly id: number; readonly name: string; readonly seat?: string }
interface LessonRow {
  id: string; principal: string; applies: string; advice: string; action: string; touches: string; tradeoff: string; kind_key: string; use_as: 'do' | 'rank';
  narrower_of: string; author: string; created_at: number; formal_at: number | null; stopped_at: number | null; stopped_by: string; removed_at: number | null;
}
interface Link { lesson_id: string; choice_id: string; role: 'source' | 'same' | 'different'; matter: string; matter_key: string; question_key: string; quote: string; author: string; at: number }
export type LessonStage = 'trial' | 'formal' | 'stopped' | 'away';
const STAGE = { trial: '试用', formal: '正式', stopped: '停用', away: '收起来了' } as const;

const refuse = (status: number, code: string, message: string): never => { throw new HttpError(status, message, { code }); };
const bad = (message: string): never => refuse(400, 'owner_lesson_invalid', message);
const iso = (ms: number): string => new Date(ms).toISOString();
const start = (text: string): string => ([...text].length > 200 ? `${[...text].slice(0, 200).join('')}…` : text);
/** 去掉标点、空格，全角半角、大小写不分：换个写法还是同一句 */
const plain = (text: string): string => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
/** 智能体写的一行字：看不见的字符不收，像令牌、密码的遮住 */
const line = (v: unknown, name: string, max: number): string => noSecrets(wordsFrom(typeof v === 'string' ? v.replace(/\s+/g, ' ') : v, name, max, 'owner_lesson_words'));
const only = (args: JsonObject, names: readonly string[]): void => {
  const more = Object.keys(args).filter((k) => !names.includes(k));
  if (more.length) bad(`不收这几项：${more.join('、')}。哪一档、一致了几次、是谁写的都由市场定`);
};
const oneOf = (v: unknown, name: string, all: readonly string[]): string => (typeof v === 'string' && all.includes(v) ? v : bad(`${name} 只能是这几种里的一种：${all.join('、')}`));

/** 他选的、他写的几段字：凭哪一句只能出自这里。题目和没选的那几项不是他说的 */
const wordsOf = (c: OwnerChoiceView): string[] => [...c.selected, ...c.options.flatMap((o) => (o.description && c.selected.includes(o.label) ? [o.description] : [])), c.custom].filter(Boolean);
/** 这一次为什么看不出他的取舍；看得出的不写 */
const unfit = (c: OwnerChoiceView): string | undefined => (c.action === 'skip' ? '他跳过了，让它自己定' : c.action === 'drop' ? '他点的是不用' : c.followed_recommended ? '他点的就是推荐那一项，说不准是不是他自己的取舍' : undefined);

/** 同一件事只算一次：写的是同一件，或者问的是同一句，就是同一件。几个之间串得起来的也归在一起 */
function mattersOf(links: readonly Link[]): Link[][] {
  let groups: Link[][] = [];
  for (const x of links) {
    const near = groups.filter((g) => g.some((y) => y.matter_key === x.matter_key || y.question_key === x.question_key));
    groups = [...groups.filter((g) => !near.includes(g)), [...near.flat(), x]];
  }
  return groups;
}
/** 后来判了一致、又不是出处说过的那几件事，每件一组 */
const agreedIn = (links: readonly Link[]): Link[][] => mattersOf(links.filter((x) => x.role !== 'different')).filter((g) => g.every((x) => x.role === 'same'));
const stageOf = (r: LessonRow, links: readonly Link[], now: number): LessonStage => (r.stopped_at !== null ? 'stopped' : r.formal_at !== null ? 'formal'
  : now - Math.max(r.created_at, ...links.filter((x) => x.role === 'same').map((x) => x.at)) > AWAY ? 'away' : 'trial');
/** 怎么用它：给智能体的每一条都带着这一句 */
const howTo = (r: LessonRow, stage: LessonStage): string => `${r.use_as === 'rank' ? `${stage === 'formal' ? '' : '当参考，'}只把推荐排到前面，仍由他本人点` : stage === 'formal' ? '照做，写系统、外发、花钱、删除、授权除外' : '当参考'}。他当下说的话优先于这条。`;

export class OwnerLessonService extends Service {
  static Config = defineConfig((env) => ({ red: (env.WM_LESSON_RED_WORDS ?? '').split(',').map((x) => x.trim()).filter(Boolean) }));
  private readonly red: readonly string[];
  constructor(ctx: any, config: { red: string[] }) {
    super(ctx, 'ownerLessons');
    this.red = config.red;
  }

  private get choices(): OwnerChoiceService { return this.ctx.get('ownerChoices') as OwnerChoiceService; }

  /** 四个工具都从这里进。给没给过这一项，网关每次调用先核过；没有登记过的身份不行，网关关着也一样 */
  call(tool: string, args: JsonObject, by: Caller | null): JsonObject {
    if (!by) return refuse(403, 'owner_lesson_unregistered', '读他的选择、写他的经验要带登记过的 MCP 令牌');
    const mcp = this.ctx.get('mcp') as McpService, owner = this.giver(mcp, by.id, tool);
    if (!owner) return refuse(403, 'owner_lesson_giver', '给你这一项的人现在不是市场属主：要属主本人登录着重新给一次');
    if (tool === 'owner_choice_list') return this.choiceList(args, owner);
    if (tool === 'owner_lesson_write') return this.write(args, owner, mcp.callerName(by));
    if (tool === 'owner_lesson_judge') return this.judge(args, owner, mcp.callerName(by));
    return this.lessonList(args, owner, (JSON.parse((mcp.sessionById(by.id) as { grants: string }).grants) as unknown[]).includes('owner_lesson_write'));
  }

  /** 这一项是哪位属主给的：读到、写进的都是他的 */
  private giver(mcp: McpService, session: number, tool: string): string | undefined {
    const id = mcp.grantedBy(session, tool), p = id ? (this.ctx.get('principals') as PrincipalService).get(id) as { kind?: string; status?: string } | undefined : undefined;
    return id && p?.kind === 'person' && p.status === 'active' && (this.ctx.get('grants') as GrantService).isOwner(id) ? id : undefined;
  }

  private rows(owner: string): LessonRow[] {
    return db.prepare('SELECT * FROM owner_lessons WHERE principal = ? ORDER BY created_at DESC, id DESC').all(owner) as unknown as LessonRow[];
  }
  private row(owner: string, id: unknown): LessonRow | undefined {
    return typeof id === 'string' && LESSON_ID_RE.test(id) ? db.prepare('SELECT * FROM owner_lessons WHERE id = ? AND principal = ?').get(id, owner) as unknown as LessonRow | undefined : undefined;
  }
  private linksOf(owner: string): Map<string, Link[]> {
    const all = db.prepare('SELECT l.* FROM owner_lesson_links l JOIN owner_lessons o ON o.id = l.lesson_id WHERE o.principal = ? ORDER BY l.at, l.choice_id').all(owner) as unknown as Link[], by = new Map<string, Link[]>();
    for (const x of all) by.set(x.lesson_id, [...(by.get(x.lesson_id) ?? []), x]);
    return by;
  }
  private links(lesson: string): Link[] { return db.prepare('SELECT * FROM owner_lesson_links WHERE lesson_id = ? ORDER BY at, choice_id').all(lesson) as unknown as Link[]; }
  private link(x: Link): void {
    db.prepare('INSERT INTO owner_lesson_links (lesson_id, choice_id, role, matter, matter_key, question_key, quote, author, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(x.lesson_id, x.choice_id, x.role, x.matter, x.matter_key, x.question_key, x.quote, x.author, x.at);
  }
  private together<T>(run: () => T): T {
    db.exec('BEGIN IMMEDIATE');
    try { const out = run(); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; }
  }

  /** 从旧到新读他的选择，接着上次的往后读 */
  private choiceList(args: JsonObject, owner: string): JsonObject {
    only(args, ['after', 'limit']);
    const from = args.after === undefined ? undefined : parseCursor(String(args.after)) ?? bad('after 照上一次应答里的 next 写');
    const limit = args.limit === undefined ? 50 : Number.isInteger(args.limit) && (args.limit as number) > 0 && (args.limit as number) <= CHOICE_LIST_MAX ? args.limit as number : bad(`limit 是 1 到 ${CHOICE_LIST_MAX} 的整数`);
    const got = this.choices.after(owner, from, limit + 1), on = new Map<string, JsonObject[]>();
    for (const x of [...this.linksOf(owner).values()].flat()) on.set(x.choice_id, [...(on.get(x.choice_id) ?? []), { id: x.lesson_id, as: x.role }]);
    const page = fitting(got.slice(0, limit).map((c) => ({
      id: c.id, at: c.created_at, kind: c.category_label, asker: c.asker || undefined, session: c.session ?? undefined, session_name: c.session_name ?? undefined, question: c.question, detail: c.detail || undefined,
      options: c.options.length ? c.options : undefined, recommended: c.recommended ?? undefined, advice: c.advice || undefined, selected: c.selected, wrote: c.custom || undefined,
      counts: !unfit(c), why_not: unfit(c), lessons: on.get(c.id),
    })));
    const last = page.length ? got[page.length - 1] : undefined;
    return { choices: page, next: last ? `${last.created_at_ms}:${last.id}` : args.after, more: page.length < got.length };
  }

  /** 一次选择、是哪件事、凭哪一句：编号查得到，那一句核得上 */
  private basis(owner: string, v: JsonObject, at: string): { choice: OwnerChoiceView; matter: string; quote: string } {
    const choice = typeof v.choice === 'string' && CHOICE_ID_RE.test(v.choice) ? this.choices.get(owner, v.choice) : null;
    if (!choice) return refuse(404, 'owner_choice_not_found', `${at}没有这一次选择：照 owner_choice_list 里的 id 写`);
    const matter = line(v.matter, `${at}matter`, 60), quote = wordsFrom(v.quote, `${at}quote`, 300, 'owner_lesson_words'), tight = (s: string) => s.replace(/\s+/g, ''), want = tight(quote), said = wordsOf(choice).map(tight);
    // 一两个字到处都找得到：短的要正好是他选的那一项，或者他写的整句
    if (!said.some((s) => (want.length > 2 ? s.includes(want) : s === want))) refuse(409, 'owner_lesson_quote', `${at}quote 要从他选的那一项或者他写的字里原样抄。题目、他没选的那几项都不算他说的`);
    return { choice, matter, quote };
  }
  private asLink(lesson: string, role: Link['role'], { choice, matter, quote }: ReturnType<OwnerLessonService['basis']>, author: string, at: number): Link {
    return { lesson_id: lesson, choice_id: choice.id, role, matter, matter_key: plain(matter) || matter, question_key: plain(choice.question) || choice.id, quote, author, at };
  }

  /** 写一条，从试用开始 */
  private write(args: JsonObject, owner: string, author: string): JsonObject {
    only(args, ['applies', 'advice', 'action', 'touches', 'tradeoff', 'sources', 'narrower_of']);
    const applies = line(args.applies, 'applies', 200), advice = line(args.advice, 'advice', 200), tradeoff = line(args.tradeoff, 'tradeoff', 100);
    const action = oneOf(args.action, 'action', LESSON_ACTIONS), touches = oneOf(args.touches, 'touches', LESSON_TOUCHES);
    // 两头调个个儿还是同一个取舍
    const sides = tradeoff.split('还是').map(plain).filter(Boolean).sort();
    if (sides.length < 2) bad('tradeoff 写成「A 还是 B」：他在哪两头之间选');
    const kind = [action, touches, ...sides].join('|');
    const given = Array.isArray(args.sources) && args.sources.length >= SOURCES_MIN && args.sources.length <= SOURCES_MAX ? args.sources as unknown[] : bad(`sources 要 ${SOURCES_MIN} 到 ${SOURCES_MAX} 次选择`);
    const from = given.map((v, i) => {
      const at = `出处第 ${i + 1} 次：`, o = v && typeof v === 'object' && !Array.isArray(v) ? v as JsonObject : bad(`${at}要写 choice、matter、quote`);
      only(o, ['choice', 'matter', 'quote']);
      const got = this.basis(owner, o, at), no = unfit(got.choice);
      return no ? refuse(409, 'owner_lesson_unfit', `${at}${no}，不能当出处`) : got;
    });
    if (new Set(from.map((x) => x.choice.id)).size < from.length) bad('同一次选择只写一遍');
    const now = Date.now(), id = `ls_${randomBytes(12).toString('hex')}`, links = from.map((x) => this.asLink(id, 'source', x, author, now));
    if (mattersOf(links).length < SOURCES_MIN) refuse(409, 'owner_lesson_one_matter', '这几次说的是同一件事，只算一次。要有两件不同的事，才写得出一条');
    const red = this.redIn([applies, advice, tradeoff, ...from.flatMap((x) => [x.quote, ...wordsOf(x.choice)])]);
    const use = OWNER_ONLY_TOUCHES.has(touches) || red ? 'rank' : 'do';
    return this.together(() => {
      const all = this.rows(owner), kin = all.filter((r) => r.kind_key === kind), same = (r: LessonRow): boolean => plain(r.applies) === plain(applies);
      if (kin.some((r) => r.removed_at !== null)) refuse(409, 'owner_lesson_removed', '这一类他删掉过（动作、碰什么、在取舍什么都一样），不再写');
      const there = kin.find((r) => r.stopped_at === null && same(r));
      if (there) refuse(409, 'owner_lesson_exists', `同一类、同一种情况的已经有一条：${there.id}`);
      const over = kin.filter((r) => r.stopped_at !== null), wide = args.narrower_of === undefined ? undefined : all.find((r) => r.id === args.narrower_of && r.removed_at === null && r.stopped_at !== null);
      if (args.narrower_of !== undefined && !wide) refuse(404, 'owner_lesson_not_found', 'narrower_of 要写一条停用了的经验的编号');
      if (over.length && (!wide || !over.includes(wide) || over.some(same))) refuse(409, 'owner_lesson_stopped', `同一类的 ${over[0].id} 被他后来的选择推翻了。要再写就写窄的：narrower_of 填它的编号，applies 写清和那一次差在哪个前提`);
      if (all.filter((r) => r.stopped_at === null && r.removed_at === null).length >= MOST) refuse(409, 'owner_lesson_full', `在用的已经有 ${MOST} 条，先把说同一件事的并起来`);
      db.prepare('INSERT INTO owner_lessons (id, principal, applies, advice, action, touches, tradeoff, kind_key, use_as, narrower_of, author, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, owner, applies, advice, action, touches, tradeoff, kind, use, wide?.id ?? '', author, now);
      for (const x of links) this.link(x);
      return { lesson: this.brief(this.row(owner, id)!, links, now), ...(use === 'rank' ? { why_rank: OWNER_ONLY_TOUCHES.has(touches) ? `碰的是「${touches}」` : `写到了「${red}」` } : {}) };
    });
  }
  /** 字面上碰到了哪个要他本人点的词 */
  private redIn(texts: readonly string[]): string | undefined {
    const all = texts.join('\n');
    return RED.exec(all)?.[0] ?? this.red.find((w) => all.toLowerCase().includes(w.toLowerCase()));
  }

  /** 拿他后来的一次选择判一条：两件别的事一致转正式，一次不一样就停用 */
  private judge(args: JsonObject, owner: string, author: string): JsonObject {
    only(args, ['lesson', 'choice', 'verdict', 'matter', 'quote']);
    const verdict = oneOf(args.verdict, 'verdict', ['same', 'different']) as 'same' | 'different', got = this.basis(owner, args, '');
    return this.together(() => {
      const now = Date.now(), row = this.row(owner, args.lesson), id = row?.id ?? '', links = this.links(id), was = links.find((x) => x.choice_id === got.choice.id);
      if (!row || row.removed_at !== null) return refuse(404, 'owner_lesson_not_found', '没有这一条经验：照 owner_lesson_list 里的 id 写');
      if (was?.role === 'source') refuse(409, 'owner_lesson_source', '这一次就是它的出处，不能再拿来判');
      if (was) return was.role === verdict ? { again: true, lesson: this.brief(row, links, now) } : refuse(409, 'owner_lesson_judged', '这一次已经判过了，不改');
      if (row.stopped_at !== null) refuse(409, 'owner_lesson_stopped', '这一条已经停用，不再判。要再用就写一条更窄的');
      if (got.choice.created_at_ms <= row.created_at) refuse(409, 'owner_lesson_early', '这一次是写成以前选的，不能拿来判');
      // 点了推荐的说不准是不是他的取舍；可推荐和经验相反、他照样点了，就说明这条不对了
      const no = verdict === 'different' && got.choice.followed_recommended ? undefined : unfit(got.choice);
      if (no) refuse(409, 'owner_lesson_unfit', `${no}，不能判${verdict === 'same' ? '一致' : '不一样'}`);
      const before = agreedIn(links).length, all = [...links, this.asLink(id, verdict, got, author, now)], agreed = agreedIn(all).length;
      this.link(all[all.length - 1]);
      if (verdict === 'different') db.prepare('UPDATE owner_lessons SET stopped_at = ?, stopped_by = ? WHERE id = ?').run(now, got.choice.id, id);
      else if (agreed >= AGREED && row.formal_at === null) db.prepare('UPDATE owner_lessons SET formal_at = ? WHERE id = ?').run(now, id);
      const after = this.row(owner, id)!;
      return { ...(verdict === 'same' ? { counted: agreed > before } : {}), lesson: verdict === 'different' ? this.whole(owner, after, all, now) : this.brief(after, all, now) };
    });
  }

  /** 一条经验，给智能体用的样子：不带出处的原话 */
  private brief(r: LessonRow, links: readonly Link[], now: number): JsonObject {
    const stage = stageOf(r, links, now);
    return { id: r.id, stage: STAGE[stage], applies: r.applies, advice: r.advice, action: r.action, touches: r.touches, tradeoff: r.tradeoff, ...(stage === 'stopped' ? {} : { how: howTo(r, stage) }), agreed: agreedIn(links).length, written_at: iso(r.created_at) };
  }
  /** 给写经验的人看的样子：停用的写明是哪一次推翻的、那一次什么情况，好判断是不是只差一个前提 */
  private whole(owner: string, r: LessonRow, links: readonly Link[], now: number): JsonObject {
    const over = r.stopped_at === null ? null : this.choices.get(owner, r.stopped_by), link = links.find((x) => x.choice_id === r.stopped_by);
    return {
      ...this.brief(r, links, now), narrower_of: r.narrower_of || undefined, matters: [...new Set(links.map((x) => x.matter))],
      ...(over && link ? { overturned: { at: iso(r.stopped_at!), choice: over.id, matter: link.matter, question: over.question, detail: over.detail || undefined, selected: over.selected, wrote: over.custom || undefined, quote: link.quote,
        next: '先看和出处那几次差在哪个前提。只差一个前提的，写一条更窄的（narrower_of 填这条的编号），从试用开始；整条都不对的，就停在这里' } } : {}),
    };
  }

  /** 查经验。照着用的只有正式的和试用的；写经验的人还看得到收起来的、停用的，和他删掉的是哪几类 */
  private lessonList(args: JsonObject, owner: string, writes: boolean): JsonObject {
    only(args, ['view', 'action', 'touches', 'since']);
    const all = args.view === undefined ? false : oneOf(args.view, 'view', ['use', 'write']) === 'write';
    if (all && !writes) refuse(403, 'owner_lesson_view', 'view: write 要先有 owner_lesson_write 这一项');
    const action = args.action === undefined ? undefined : oneOf(args.action, 'action', LESSON_ACTIONS), touches = args.touches === undefined ? undefined : oneOf(args.touches, 'touches', LESSON_TOUCHES);
    const text = args.since, since = text === undefined ? undefined : typeof text === 'string' && /(?:Z|[+-]\d\d:?\d\d)$/.test(text) && Date.parse(text) > 0 ? Date.parse(text) : bad('since 写带时区的时刻，比如 2026-01-02T03:00:00Z');
    const now = Date.now(), links = this.linksOf(owner), rows = this.rows(owner), live = rows.filter((r) => r.removed_at === null), of = (r: LessonRow): Link[] => links.get(r.id) ?? [];
    const kept = live.filter((r) => (!action || r.action === action) && (!touches || r.touches === touches)).filter((r) => all || ['trial', 'formal'].includes(stageOf(r, of(r), now)));
    const later = (at: keyof LessonRow): number => live.filter((r) => Number(r[at] ?? 0) >= since!).length;
    // 正式的在前，里头新的在前
    const list = [...kept].sort((a, b) => Number(b.formal_at !== null && b.stopped_at === null) - Number(a.formal_at !== null && a.stopped_at === null)).map((r) => (all ? this.whole(owner, r, of(r), now) : this.brief(r, of(r), now))), lessons = fitting(list);
    return {
      lessons, ...(lessons.length < list.length ? { left: list.length - lessons.length, hint: '一次装不下：用 action、touches 分开查' } : {}),
      ...(all ? { removed: rows.filter((r) => r.removed_at !== null).map((r) => ({ action: r.action, touches: r.touches, tradeoff: r.tradeoff })) } : {}),
      ...(since === undefined ? {} : { counts: { written: later('created_at'), formal: later('formal_at'), stopped: later('stopped_at') } }),
    };
  }

  // ---- 页面上给他本人看的（routes/owner-lessons.ts） ----
  /** 一条经验连它的每一次出处、每一次判定。他删掉的也在，好让他放回来；题目、答案太长的只给开头，全文在「我的选择」那一条里 */
  private shown(r: LessonRow, links: readonly Link[], now: number): JsonObject {
    const stage = stageOf(r, links, now), counted = new Set(agreedIn(links).map((g) => g[0].choice_id));
    return {
      id: r.id, stage, applies: r.applies, advice: r.advice, action: r.action, touches: r.touches, tradeoff: r.tradeoff, use: r.use_as, how: stage === 'stopped' ? '' : howTo(r, stage), author: r.author, agreed: counted.size, needed: AGREED,
      created_at: iso(r.created_at), formal_at: r.formal_at && iso(r.formal_at), stopped_at: r.stopped_at && iso(r.stopped_at), removed_at: r.removed_at && iso(r.removed_at), narrower_of: r.narrower_of || null,
      links: links.map((x) => {
        const c = this.choices.get(r.principal, x.choice_id);
        return { choice: x.choice_id, role: x.role, matter: x.matter, quote: x.quote, at: iso(x.at), ...(x.role === 'same' ? { counted: counted.has(x.choice_id) } : {}), question: start(c?.question ?? ''), picked: (c?.selected ?? []).map(start), wrote: start(c?.custom ?? ''), session_name: c?.session_name ?? null, chosen_at: c?.created_at ?? null };
      }),
    };
  }
  listFor(owner: string): JsonObject {
    const now = Date.now(), links = this.linksOf(owner);
    return { lessons: this.rows(owner).map((r) => this.shown(r, links.get(r.id) ?? [], now)) };
  }
  /** 他删掉一条，或者放回来。原来那一条什么都不改，放回来还是那一档 */
  remove(owner: string, id: string, removed: boolean): JsonObject {
    const at = Date.now(), done = removed ? db.prepare('UPDATE owner_lessons SET removed_at = ? WHERE id = ? AND principal = ? AND removed_at IS NULL').run(at, id, owner)
      : db.prepare('UPDATE owner_lessons SET removed_at = NULL WHERE id = ? AND principal = ? AND removed_at IS NOT NULL').run(id, owner), row = this.row(owner, id);
    if (!row) return refuse(404, 'owner_lesson_not_found', '没有这一条经验');
    if (Number(done.changes)) console.log(JSON.stringify({ source: 'owner-lessons', event: removed ? 'removed' : 'restored', lesson: id, by: owner, at: iso(at) }));
    return { removed: row.removed_at !== null, lesson: this.shown(row, this.links(id), at) };
  }
}
