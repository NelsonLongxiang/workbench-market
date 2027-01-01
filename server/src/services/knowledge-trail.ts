/**
 * 知识树的流水：谁、几点、哪一家、做了什么、碰到哪几片叶子（词条）、哪几根枝（领域）。读和写在同一条线上，一行一个动作；要实时看、要重放，都只读这一本。
 *
 * - 读：搜、按编号看一片、看一根枝、看总览。搜的原话不记，只记命中了哪几个编号；一个也没有也是一行。同一位在一分钟里反复看同一处，合成一行、加次数。
 * - 写：照树自己的记录来，树上的一件（新写一片、改一次、提一份申请、长一根枝……）在这里正好一行，认 source。办成当场记；
 *   这本流水有以前的、当场没记上的，有人来读的时候照树上的时间补（KnowledgeTreeService.writtenSince），补的看不出是哪一家，空着。
 * - 名字分两样：登记认出来的（by_name）和它自己报的（said）。自己报的只给人看，不是身份，也不给权限。
 * - 哪一家照客户端自己报的认（houseOf），认不出就空着，不猜。
 * - 留 90 天。记不上只在日志里说一声，读和写照常。
 */
import { createHash } from 'node:crypto';
import { Service, type Context } from '@deepseek-ai/cordis';
import { db } from '../db.ts';
import type { KnowledgeTreeActor, KnowledgeTreeService } from './knowledge-tree.ts';
import type { McpService } from './mcp.ts';

/** 读：search 搜、look 看一片、branch 看一根枝、overview 看总览。写：write 新写、change 改、move 挪枝、rename 枝改名、
 *  propose 提一根新枝、grow 长出来了、decline 没同意、recall 提的人自己撤回、withdraw 撤回、restore 恢复 */
export type TrailAct = 'search' | 'look' | 'branch' | 'overview' | 'write' | 'change' | 'move' | 'rename' | 'propose' | 'grow' | 'decline' | 'recall' | 'withdraw' | 'restore';

/** 碰了一下。leaves、branches 是编号，挪枝写 [从哪根, 到哪根]；total 是一共碰到几处，没写照编号数（搜的一页装不下时比编号多；0 是没搜到、没这个编号）；
 *  proposal 是哪一份申请；source 是树上的哪一件，只有写才有 */
export interface Touch { act: TrailAct; at: number; leaves?: readonly number[]; branches?: readonly number[]; total?: number; proposal?: number; source?: string }

/** 给出去的一行 */
export interface TrailLine {
  id: number;
  /** 这一行每变一次（又看了一遍）就变大：只要新的，就从上次那个数往后要 */
  seq: number;
  at: number;
  last_at: number;
  times: number;
  /** 同一位一直是这个代号，画形象认它；不是登记的编号 */
  who: string;
  /** 给人看的名字；是它自己报的，会写明 */
  name: string;
  /** 登记认出来的名字 */
  registered: string;
  /** 它自己报的名字，没报是空的 */
  said: string;
  /** person、dsh、claude-code、codex、antigravity、pi-web；认不出是空的 */
  harness: string;
  act: TrailAct;
  leaves: number[];
  branches: number[];
  total: number;
  proposal?: number;
}

export interface TrailAsk { since?: number; until?: number; after?: number; cursor?: string; limit?: number }

interface Row { id: number; seq: number; at: number; last_at: number; times: number; by_id: string; by_name: string; said: string; harness: string; act: TrailAct; leaves: string; branches: string; total: number; proposal: number }

const DAY_MS = 24 * 60 * 60_000;
/** 留多久 */
export const KEEP_MS = 90 * DAY_MS;
/** 多久以内反复看同一处算一行 */
const SAME_MS = 60_000;
/** 一行里最多写几个编号 */
const IDS = 200;
const HOUR_MS = 60 * 60_000;

const HOUSES: readonly (readonly [RegExp, string, string])[] = [
  [/claude[-_ ]?(code|cli)/i, 'claude-code', 'Claude Code'],
  [/antigravity/i, 'antigravity', 'Antigravity'],
  [/\bcodex/i, 'codex', 'Codex'],
  [/\bdsh\b|deepseek-harness/i, 'dsh', 'DSH'],
  [/\bpi\b/i, 'pi-web', 'Pi'],
];
/** 客户端自己报的名字，或者请求头里的 User-Agent，说的是哪一家；认不出是空的 */
export const houseOf = (text: string): string => HOUSES.find(([re]) => re.test(text))?.[1] ?? '';

/** 自己报的名字：一行字，64 个字以内，去掉看不见的和会把字倒着排的。不是字就当没报 */
export const saidName = (v: unknown): string =>
  typeof v === 'string' ? [...v.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim()].slice(0, 64).join('') : '';

const ids = (list: readonly number[] = []): string => JSON.stringify(list.slice(0, IDS));

/** 读流水的几个条件：since、until 是毫秒数，或者写明时区的时间；after 是上次给的 seq，cursor 是上次给的 next；limit 最多 most。写错了回哪里不对 */
export function trailAsk(raw: Record<string, unknown>, most: number): TrailAsk | string {
  const ask: TrailAsk = {};
  for (const [key, v] of Object.entries(raw)) {
    const text = typeof v === 'string' || typeof v === 'number' ? String(v).trim() : v === undefined || v === null ? '' : '?';
    if (key === 'cursor') {
      if (text && !/^\d{1,16}-\d{1,16}$/.test(text)) return 'cursor 要照上次应答里的 next 原样填';
      if (text) ask.cursor = text;
    } else if (key === 'since' || key === 'until' || key === 'after' || key === 'limit') {
      if (!text) continue;
      const n = /^\d{1,16}$/.test(text) ? Number(text) : key !== 'after' && key !== 'limit' && /(Z|[+-]\d\d:?\d\d)$/.test(text) ? Date.parse(text) : NaN;
      if (!Number.isSafeInteger(n) || (key === 'limit' && (n < 1 || n > most))) {
        return key === 'limit' ? `limit 要是 1 到 ${most}` : key === 'after' ? 'after 要填上次应答里的 seq' : `${key} 要是毫秒数，或者写明时区的时间（2026-01-02T12:00:00+08:00）`;
      }
      ask[key] = n;
    } else return `不认识 ${key.slice(0, 40)}，能填的是 since、until、after、cursor、limit`;
  }
  return ask.after !== undefined && (ask.cursor || ask.since !== undefined || ask.until !== undefined) ? 'after 是只要新的，不和 since、until、cursor 一起填' : ask;
}

export class KnowledgeTrailService extends Service {
  private sweptAt = 0;
  private complainedAt = 0;
  private filled: Promise<void> | null = null;

  constructor(ctx: Context) {
    super(ctx, 'knowledgeTrail');
  }

  /** 记一行。读的：一分钟里同一位又看了同一处，加在那一行上。写的：树上的一件只有一行。记不上不往外抛 */
  note(who: KnowledgeTreeActor, t: Touch): void {
    try {
      const key = [who.by, who.said ?? '', who.harness ?? '', t.act, ids(t.leaves), ids(t.branches), t.total ?? (t.leaves?.length ?? 0) + (t.branches?.length ?? 0)];
      const seq = this.top() + 1;
      if (!t.source && db.prepare(`UPDATE knowledge_trail SET times = times + 1, last_at = ?, seq = ? WHERE id = (SELECT MAX(id) FROM knowledge_trail
        WHERE at > ? AND by_id = ? AND said = ? AND harness = ? AND act = ? AND leaves = ? AND branches = ? AND total = ?)`).run(t.at, seq, t.at - SAME_MS, ...key).changes) return;
      db.prepare(`INSERT INTO knowledge_trail (id, seq, at, last_at, by_name, proposal, source, by_id, said, harness, act, leaves, branches, total)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (source) DO NOTHING`).run(seq, seq, t.at, t.at, who.name, t.proposal ?? 0, t.source ?? null, ...key);
      this.sweep();
    } catch (e) { this.complain(e); }
  }

  /** 按时间取一段（since 到 until，先后照时间），或者只要上次以后新添的、又看了一遍的（after 填上次给的 seq）。没填从哪起，就是最近一天 */
  async lines(ask: TrailAsk): Promise<{ lines: TrailLine[]; seq: number; more: boolean; next: string | null }> {
    await this.fill();
    const limit = ask.limit ?? 200, top = this.top();
    if (ask.after !== undefined) {
      const rows = db.prepare('SELECT * FROM knowledge_trail WHERE seq > ? ORDER BY seq LIMIT ?').all(ask.after, limit + 1) as unknown as Row[];
      const more = rows.length > limit, lines = this.shown(rows.slice(0, limit));
      return { lines, seq: more ? lines[lines.length - 1].seq : top, more, next: null };
    }
    const [at, id] = ask.cursor ? ask.cursor.split('-').map(Number) : [ask.since ?? Date.now() - DAY_MS, 0];
    const rows = db.prepare('SELECT * FROM knowledge_trail WHERE (at > ? OR (at = ? AND id > ?)) AND at < ? ORDER BY at, id LIMIT ?')
      .all(at, at, id, ask.until ?? Number.MAX_SAFE_INTEGER, limit + 1) as unknown as Row[];
    const more = rows.length > limit, kept = rows.slice(0, limit), last = kept[kept.length - 1];
    return { lines: this.shown(kept), seq: top, more, next: more ? `${last.at}-${last.id}` : null };
  }

  private top(): number {
    return (db.prepare('SELECT MAX(seq) AS n FROM knowledge_trail').get() as { n: number | null }).n ?? 0;
  }

  /** 树上办成了、这里还没有的，照树上的时间补上。一个进程里补成一次就够：后面的都是当场记的 */
  private fill(): Promise<void> {
    return this.filled ??= (async () => {
      const tree = this.ctx.get('knowledgeTree') as KnowledgeTreeService | undefined;
      if (!tree) return;
      const before = this.top(), { rows, unknown } = await tree.writtenSince(Date.now() - KEEP_MS);
      for (const [who, touch] of rows) this.note(who, touch);
      console.log(JSON.stringify({ source: 'knowledge-trail', event: 'filled', added: this.top() - before, unknown }));
    })().catch((e) => { this.filled = null; this.complain(e); });
  }

  /** 每小时最多清一次。最新的那一行留着：编号接着它往后排 */
  private sweep(): void {
    const now = Date.now();
    if (now - this.sweptAt < HOUR_MS) return;
    this.sweptAt = now;
    db.prepare('DELETE FROM knowledge_trail WHERE last_at < ? AND seq < (SELECT MAX(seq) FROM knowledge_trail)').run(now - KEEP_MS);
  }

  private complain(e: unknown): void {
    const now = Date.now();
    if (now - this.complainedAt < HOUR_MS) return;
    this.complainedAt = now;
    console.error(JSON.stringify({ source: 'knowledge-trail', event: 'failed', error: String((e as Error)?.message ?? e).slice(0, 200) }));
  }

  private shown(rows: readonly Row[]): TrailLine[] {
    const mcp = this.ctx.get('mcp') as McpService | undefined;
    const known = new Map<string, { registered: string; shared: boolean }>();
    const whoIs = (r: Row) => {
      const hit = known.get(r.by_id);
      if (hit) return hit;
      const own = { registered: r.by_name.replace(/（智能体）$/, '') || '没记下名字', shared: false };
      const session = Number(/^mcp:session:(\d+)$/.exec(r.by_id)?.[1] ?? 0);
      const who = (session && mcp?.callerIs(session)) || own;
      known.set(r.by_id, who);
      return who;
    };
    return rows.map((r) => {
      const { registered, shared } = whoIs(r);
      const said = r.said, house = HOUSES.find(([, id]) => id === r.harness)?.[2];
      return {
        id: r.id, seq: r.seq, at: r.at, last_at: r.last_at, times: r.times,
        who: createHash('sha256').update(`${r.by_id}\n${shared ? said : ''}`).digest('hex').slice(0, 12),
        name: !shared ? registered : said ? `${said}（自己报的）` : `${registered} 上的某个${house ? ` ${house}` : '会话'}`,
        registered, said, harness: r.harness, act: r.act,
        leaves: JSON.parse(r.leaves) as number[], branches: JSON.parse(r.branches) as number[], total: r.total,
        ...(r.proposal ? { proposal: r.proposal } : {}),
      };
    });
  }
}
