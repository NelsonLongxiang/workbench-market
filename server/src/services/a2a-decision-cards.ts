/**
 * 团队的决策卡（观察者落地 T8，第 18 篇第七节；方案在统筹笔记 t8-decision-cards-proposal.md，信封 v1）。
 *
 * 宿主（dsh-open-a2a-net 的 superagent）在总工、观察者提的卡建立、定了、丢弃时，经 /a2a/direct 推一个
 * `[A2A decision-card] v1` 信封过来（入站分流在 a2a/decision-card-inbound.ts：只认绑定正文的签名、钉住的公钥、
 * 团队在签名宿主的名册里）。这里只管：信封的形状、落库的规矩、给「关注」列出还在等的卡。
 *
 *   · 收总工、观察者、助理和没见过的席位类型的卡，proposer_kind 记原值（#1435）；成员的（member）不收：成员在单上的提问属于那张单，市场派的单已经经提问回执进了「席位的提问」。
 *   · 多出来的字段不碍事；来源席位号 seat_id 记下来，写得不合格式就当没带。
 *   · 文件只存名字、大小、摘要，不存内容（文件留在宿主的文件通道里）。
 *   · rev 只收更大的；state 只往前走，decided / dropped 是终态，终态之后再来 created 不复活（不管 rev 多大）。
 *   · rev 相同：内容也相同算重复（duplicate），内容不同算过时（stale），都不改库。
 * 第一期市场只展示、不拍板（拍板要宿主上浏览器里登录的属主，设计稿 C5）：条目给 decide_at，不给答复地址。
 * SQL 都在这里；时间由调用方传入。
 */
import { createHash } from 'node:crypto';
import { db } from '../db.ts';
import { boundSql } from './team-binding-sql.ts';
import { hasEffectiveSeatDelegation } from './person-delegations.ts';

export const DECISION_CARD_HEAD = '[A2A decision-card] v1';
/** 整条信封文本的上限：问题 2000 字、选项 6×300、理由、16 个文件名，再留余量 */
export const DECISION_CARD_TEXT_MAX = 32 * 1024;
const LEVELS = ['P0', 'P1', 'P2', 'P3'] as const;
const PROPOSER_RE = /^[A-Za-z][A-Za-z0-9._-]{0,31}$/;
const SEAT_ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;
/** 市场页上能替属主确认的只有这两种席位提的卡；别的卡只给去节点上拍板的链接（放开收卡不放开确认）。助理的卡由它的主人确认，见 fromOwnAssistant */
export const confirmableHere = (proposerKind: string): boolean => proposerKind === 'router' || proposerKind === 'observer';
/** 按「同角色的席位分给了谁」认归属的只有观察者的卡 */
export const routedByRole = (proposerKind: string): boolean => proposerKind === 'observer';
/** 清单标题里提卡的是谁；没见过的席位类型不冒充总工 */
export const proposerLabel = (proposerKind: string): string => (proposerKind === 'router' ? '总工' : proposerKind === 'observer' ? '观察者' : proposerKind === 'assistant' ? '助理' : '团队');
const EVENTS = { created: 'waiting', decided: 'decided', dropped: 'dropped' } as const;
const QUESTION_MAX = 2000, OPTION_MAX = 300, OPTIONS_MIN = 2, OPTIONS_MAX = 6, REASON_MAX = 2000, FILES_MAX = 16, NAME_MAX = 200;
const CARD_ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;
/** 一个团队同时在等的卡最多这么多（宿主那边每个提的人最多开 10 张；总工加几个观察者，50 足够）：再多的新卡不收，免得一台宿主把属主的清单刷满 */
export const WAITING_PER_TEAM_MAX = 50;
const TEAM_RE = /^([a-z0-9-]+)\/canvas\/([^/\s]{1,128})$/i;
const SHA256_RE = /^[0-9a-f]{64}$/;

export type CardState = (typeof EVENTS)[keyof typeof EVENTS];
export type DecisionCardDoc = {
  state: CardState; rev: number;
  card: {
    id: string; team: string; proposer_kind: string; seat_id?: string; level: (typeof LEVELS)[number];
    question: string; options: string[]; recommended: string; reason: string;
    files: { name: string; size: number; sha256: string }[];
    created_at: string; decided_at: string; decided_option: string | null;
  };
  decide_at: string;
};

// 控制符换成空格；方向控制符（会把页面上的文字倒过来显示、伪装成别的意思）直接去掉
const clean = (s: string): string => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim();
const iso = (v: unknown): string | null => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(Date.parse(v)).toISOString() : null);
/** 团队写成画布地址（区/canvas/名字）；区和 canvas 段转小写，画布名原样（和名册入站同一种写法） */
export const teamKey = (t: string): string | null => { const m = TEAM_RE.exec(t); return m ? `${m[1].toLowerCase()}/canvas/${m[2]}` : null; };

/** 信封正文（首行之后那段 JSON）的形状。不合格返回原因（代号），不抛 */
export function parseDecisionCardDoc(raw: unknown): { ok: true; doc: DecisionCardDoc } | { ok: false; reason: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'not-object' };
  const o = raw as Record<string, unknown>;
  const state = typeof o.event === 'string' ? (EVENTS as Record<string, CardState>)[o.event] : undefined;
  if (!state) return { ok: false, reason: 'event' };
  if (typeof o.rev !== 'number' || !Number.isSafeInteger(o.rev) || o.rev < 1) return { ok: false, reason: 'rev' };
  const c = o.card;
  if (!c || typeof c !== 'object' || Array.isArray(c)) return { ok: false, reason: 'card' };
  const k = c as Record<string, unknown>;
  if (typeof k.id !== 'string' || !CARD_ID_RE.test(k.id)) return { ok: false, reason: 'card.id' };
  const team = typeof k.team === 'string' ? teamKey(k.team) : null;
  if (!team) return { ok: false, reason: 'card.team' };
  const proposer_kind = typeof k.proposer_kind === 'string' && PROPOSER_RE.test(k.proposer_kind) && k.proposer_kind !== 'member' ? k.proposer_kind : '';
  if (proposer_kind === '') return { ok: false, reason: 'card.proposer_kind' };
  // 没带就不放进内容里：旧信封的内容摘要和以前一样，节点原样重发仍是 duplicate
  const seat = typeof k.seat_id === 'string' && SEAT_ID_RE.test(k.seat_id) ? { seat_id: k.seat_id } : {};
  if (!(LEVELS as readonly unknown[]).includes(k.level)) return { ok: false, reason: 'card.level' };
  const question = typeof k.question === 'string' ? clean(k.question) : '';
  if (question === '' || question.length > QUESTION_MAX) return { ok: false, reason: 'card.question' };
  if (!Array.isArray(k.options) || k.options.length < OPTIONS_MIN || k.options.length > OPTIONS_MAX) return { ok: false, reason: 'card.options' };
  const options = k.options.map((x) => (typeof x === 'string' ? clean(x) : ''));
  if (options.some((x) => x === '' || x.length > OPTION_MAX) || new Set(options).size !== options.length) return { ok: false, reason: 'card.options' };
  const recommended = typeof k.recommended === 'string' ? clean(k.recommended) : '';
  if (!options.includes(recommended)) return { ok: false, reason: 'card.recommended' };
  const reason = typeof k.reason === 'string' ? clean(k.reason) : '';
  if (reason.length > REASON_MAX) return { ok: false, reason: 'card.reason' };
  const filesRaw = k.files === undefined ? [] : k.files;
  if (!Array.isArray(filesRaw) || filesRaw.length > FILES_MAX) return { ok: false, reason: 'card.files' };
  const files: DecisionCardDoc['card']['files'] = [];
  for (const f of filesRaw) {
    const x = (f && typeof f === 'object' && !Array.isArray(f) ? f : {}) as Record<string, unknown>;
    const name = typeof x.name === 'string' ? clean(x.name) : '';
    if (name === '' || name.length > NAME_MAX || typeof x.size !== 'number' || !Number.isSafeInteger(x.size) || x.size < 0 || typeof x.sha256 !== 'string' || !SHA256_RE.test(x.sha256)) return { ok: false, reason: 'card.files' };
    files.push({ name, size: x.size, sha256: x.sha256 });
  }
  const created_at = iso(k.created_at);
  if (!created_at) return { ok: false, reason: 'card.created_at' };
  let decided_at = '', decided_option: string | null = null;
  if (state === 'decided') {
    const d = iso(k.decided_at);
    if (!d) return { ok: false, reason: 'card.decided_at' };
    decided_at = d;
    // 属主自己写的决定（不在选项里）给 null；给了就得是选项之一
    if (k.decided_option !== undefined && k.decided_option !== null) {
      const opt = typeof k.decided_option === 'string' ? clean(k.decided_option) : '';
      if (!options.includes(opt)) return { ok: false, reason: 'card.decided_option' };
      decided_option = opt;
    }
  }
  // 拍板页面只给宿主上的路径（市场拼宿主名片上的地址）：不收完整 URL，免得把属主引到别处
  const decide_at = typeof o.decide_at === 'string' ? o.decide_at : '';
  // 宿主的面都在 /__dsh_a2a 开头的路径下（/__dsh_a2a/…、/__dsh_a2a_nexus/…）
  if (decide_at !== '' && !/^\/__dsh_a2a[a-z_]*\/[A-Za-z0-9/_.?=&%-]{0,300}$/.test(decide_at)) return { ok: false, reason: 'decide_at' };
  return { ok: true, doc: { state, rev: o.rev, card: { id: k.id, team, proposer_kind, ...seat, level: k.level as DecisionCardDoc['card']['level'], question, options, recommended, reason, files, created_at, decided_at, decided_option }, decide_at } };
}

/** 这个团队在不在签名宿主此刻有效的名册里（名册视图已经排除了停用、换钥匙、同号冲突的宿主） */
export function teamInSignerRoster(team: string, peerRoot: string, keyFingerprint: string): boolean {
  // 席位按（根地址、钥匙完整指纹）存（a2a_roster_node_seats）；再连名册视图，宿主停用、换钥匙、同号冲突时就不算
  return Boolean(db.prepare(`SELECT 1 FROM a2a_roster_node_seats s JOIN a2a_rosters_live r ON r.peer_root = s.peer_root AND r.key_fingerprint = s.key_fingerprint
    WHERE s.team = ? AND s.peer_root = ? AND s.key_fingerprint = ? AND s.peer_root <> '' AND s.key_fingerprint <> '' LIMIT 1`).get(team, peerRoot, keyFingerprint));
}

/** #1107 B-2/B-4：这张卡该投给谁——先按「来源席位」，再按「来源角色」。
 *  一、**按来源席位**（#1107 第 2 项原文：「按『这张卡来自哪个席位、这个席位分配给谁』投到那个人的『等你拍板』」）：
 *      卡带了 seat_id（#1435 起记下来）就找「(team, peer_root, key_fingerprint) 名册里这个席位的当前生效分配」，
 *      分给谁就投谁。助理席位因此投给它的主人；同队好几个助理也各投各的（#1435 说按角色认会投错人，正因为这样才按席位认）。
 *      这个席位没有生效分配（或分给了停用的人、节点换了）：返回空串照旧投属主——不再按角色猜一个可能是别人的。
 *  二、**按来源角色**（卡没带 seat_id 的旧格式）：找「这个团队在签名宿主上、同一角色的席位」当前生效分配里的人
 *      （设计 7487788550；评审 7493510841 M1：不能按团队任意席位取，否则总工卡会投给普通成员）。
 *      · 总工（router）不分配给员工（团队页 router_not_assignable）：总工提的卡一律留给属主，返回空串。
 *      · 按角色认人只对观察者开。助理和没见过的席位类型不按角色认（同一个队里可以有好几个人的助理）——它们的卡走上面第一档。
 *      · 多个同角色席位都分给人时取最早分配的那位；认不出席位、没有分配返回空串（= 属主）。
 *  只查表、不抛：席位分配写在 seat_assignments（团队页 /api/teams/assign 落库），测试与旧库可能没有这张表。 */
export function resolveCardAssignee(team: string, peerRoot: string, keyFingerprint: string, proposerKind: string, seatId = ''): string {
  // 一、卡带了来源席位号：就按这个席位此刻分给谁
  if (seatId) {
    try {
      const bySeat = db.prepare(`SELECT a.principal_id AS principal_id FROM a2a_roster_node_seats s
        JOIN seat_assignments a ON a.host = s.host AND a.team = s.team AND a.seat = s.seat AND a.seat_id = s.seat_id AND a.ended_at IS NULL
        WHERE s.team = ? AND s.peer_root = ? AND s.key_fingerprint = ? AND s.seat_id = ? AND ${boundSql('a')}
        ORDER BY a.assigned_at, a.id LIMIT 1`).get(team, peerRoot, keyFingerprint, seatId) as { principal_id: string } | undefined;
      return bySeat?.principal_id ?? '';
    } catch { return ''; }
  }
  // 二、没有席位号（旧格式）：只有观察者按角色认
  if (!routedByRole(proposerKind)) return '';
  try {
    // 与团队页 activeAssignment 同口径：按 (host, team, seat, seat_id) 找生效分配，并要求记下的节点就是现在认得出的那个（节点换了不算）
    const row = db.prepare(`SELECT a.principal_id AS principal_id FROM a2a_roster_node_seats s
      JOIN seat_assignments a ON a.host = s.host AND a.team = s.team AND a.seat = s.seat AND a.seat_id = s.seat_id AND a.ended_at IS NULL
      WHERE s.team = ? AND s.peer_root = ? AND s.key_fingerprint = ? AND s.role = ? AND ${boundSql('a')}
      ORDER BY a.assigned_at, a.id LIMIT 1`).get(team, peerRoot, keyFingerprint, proposerKind) as { principal_id: string } | undefined;
    return row?.principal_id ?? '';
  } catch { return ''; }
}

/** 卡表上的归属列在不在（#1107 B-2 的迁移成功没有）。启动自检用；表缺失、查询抛错都当不在 */
export function assigneeColumnPresent(): boolean {
  try {
    return Boolean(db.prepare("SELECT 1 FROM pragma_table_info('a2a_decision_cards') WHERE name = 'assignee_principal'").get());
  } catch { return false; }
}

/** #1107 B-2：投给某个人的还在等的卡（「等你拍板」里「投给我的」那类）。assignee_principal 精确等于该人。 */
export function waitingCardsForPrincipal(principal: string, limit = 200): WaitingCard[] {
  const rows = db.prepare(`SELECT c.*, p.name AS host_name FROM a2a_decision_cards c LEFT JOIN a2a_peers p ON p.root_url = c.peer_root
    WHERE c.state = 'waiting' AND c.assignee_principal = ? AND EXISTS (SELECT 1 FROM a2a_roster_node_seats s JOIN a2a_rosters_live r ON r.peer_root = s.peer_root AND r.key_fingerprint = s.key_fingerprint
      WHERE s.team = c.team AND s.peer_root = c.peer_root AND s.key_fingerprint = c.key_fingerprint)
    ORDER BY c.level, c.created_at LIMIT ?`).all(principal, limit) as Record<string, unknown>[];
  return rows.map(cardRowToWaiting);
}

/** 行 → WaitingCard（waitingDecisionCards 与 waitingCardsForPrincipal 共用）；assignee_principal 空串 = 投属主 */
function cardRowToWaiting(r: Record<string, unknown>): WaitingCard {
  return {
    peer_root: String(r.peer_root), key_fingerprint: String(r.key_fingerprint), team: String(r.team), card_id: String(r.card_id),
    proposer_kind: String(r.proposer_kind), level: String(r.level), question: String(r.question), options: parseJson<string[]>(String(r.options), []),
    // 文件对外只给名字和大小（摘要留在库里，不进「关注」的应答——与原 waitingDecisionCards 同一口径）
    recommended: String(r.recommended), reason: String(r.reason), files: parseJson<{ name: string; size: number; sha256?: string }[]>(String(r.files), []).map((f) => ({ name: f.name, size: f.size })),
    decide_at: String(r.decide_at), created_at: String(r.created_at), host_name: r.host_name == null ? '' : String(r.host_name), rev: Number(r.rev),
    assignee_principal: String(r.assignee_principal ?? ''), seat_id: String(r.seat_id ?? ''),
  };
}

const TERMINAL: readonly CardState[] = ['decided', 'dropped'];
/** 落库：stored 改了库；duplicate 同一版重复；stale 过时或想复活终态，都不改库 */
export function applyDecisionCard(signer: { peerRoot: string; keyFingerprint: string }, doc: DecisionCardDoc, now: number): 'stored' | 'duplicate' | 'stale' | 'limited' {
  const c = doc.card;
  const sha = createHash('sha256').update(JSON.stringify({ state: doc.state, rev: doc.rev, card: c, decide_at: doc.decide_at })).digest('hex');
  const key = [signer.peerRoot, signer.keyFingerprint, c.team, c.id];
  db.exec('BEGIN IMMEDIATE');
  try {
    const cur = db.prepare('SELECT rev, state, doc_sha256 FROM a2a_decision_cards WHERE peer_root = ? AND key_fingerprint = ? AND team = ? AND card_id = ?').get(...key) as { rev: number; state: CardState; doc_sha256: string } | undefined;
    let out: 'stored' | 'duplicate' | 'stale' | 'limited';
    if (cur && doc.rev === cur.rev) out = sha === cur.doc_sha256 ? 'duplicate' : 'stale';
    else if (cur && (doc.rev < cur.rev || (TERMINAL.includes(cur.state) && doc.state === 'waiting'))) out = 'stale';
    else if (!cur && doc.state === 'waiting' && Number((db.prepare("SELECT COUNT(*) AS n FROM a2a_decision_cards WHERE peer_root = ? AND key_fingerprint = ? AND team = ? AND state = 'waiting'").get(signer.peerRoot, signer.keyFingerprint, c.team) as { n: number }).n) >= WAITING_PER_TEAM_MAX) out = 'limited';
    else {
      // #1107 B-2/B-4：入卡时按「这张卡来自哪个团队的席位 → 该席位此刻分配给谁」落一个 assignee_principal（卡带了 seat_id 就按席位，没带才按角色）；空串 = 投属主。
      // 归属在卡**首次落库**那一次定（INSERT 带值；下面 ON CONFLICT 的 DO UPDATE 不含 assignee_principal，版本前进不改归属）；之后分配变化不迁移旧卡（语义见 attention 提供方 a2a-decisions-mine 与「投给谁谁看」）。
      // 解析失败（表缺失、查询抛错）一律回落空串，不影响收卡。
      let assignee = '';
      try {
        assignee = resolveCardAssignee(c.team, signer.peerRoot, signer.keyFingerprint, c.proposer_kind, c.seat_id ?? '');
      } catch { assignee = ''; }
      db.prepare(`INSERT INTO a2a_decision_cards (peer_root, key_fingerprint, team, card_id, rev, state, doc_sha256, proposer_kind, level, question, options, recommended, reason, files, decide_at, created_at, decided_at, decided_option, received_at, assignee_principal, seat_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (peer_root, key_fingerprint, team, card_id) DO UPDATE SET rev = excluded.rev, state = excluded.state, doc_sha256 = excluded.doc_sha256,
          proposer_kind = excluded.proposer_kind, level = excluded.level, question = excluded.question, options = excluded.options, recommended = excluded.recommended,
          reason = excluded.reason, files = excluded.files, decide_at = excluded.decide_at, created_at = excluded.created_at, decided_at = excluded.decided_at,
          decided_option = excluded.decided_option, received_at = excluded.received_at, seat_id = COALESCE(NULLIF(excluded.seat_id, ''), a2a_decision_cards.seat_id)`)
        .run(...key, doc.rev, doc.state, sha, c.proposer_kind, c.level, c.question, JSON.stringify(c.options), c.recommended, c.reason, JSON.stringify(c.files), doc.decide_at, c.created_at, c.decided_at, c.decided_option, now, assignee, c.seat_id ?? '');
      out = 'stored';
    }
    db.exec('COMMIT');
    return out;
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

export type WaitingCard = {
  peer_root: string; key_fingerprint: string; team: string; card_id: string; proposer_kind: string; level: string;
  question: string; options: string[]; recommended: string; reason: string; files: { name: string; size: number }[];
  decide_at: string; created_at: string; host_name: string; rev: number; assignee_principal: string; seat_id: string;
};
const parseJson = <T>(s: string, d: T): T => { try { return JSON.parse(s) as T; } catch { return d; } };
/**
 * 还在等的卡（「关注」用），按等级再按建立时间。只列团队此刻还在签名宿主名册里的：宿主停用、换钥匙之后，它的卡不再显示。
 * 给了 owner（属主的页面清单）就只取：没人领的、归属主本人的、归属人已不是在用的人的（评审 7493510841 M3，和团队页分配时同一判据）。
 * 不给 owner 是管理视角，全取。归属过滤放在 SQL 里、排在条数上限之前——先截条数再过滤，别人名下的卡会把属主该看的挤出去。
 */
export function waitingDecisionCards(owner?: { principal: string | null }, limit = 200): WaitingCard[] {
  // 按名册过滤放在 SQL 里（和 teamInSignerRoster 同一个口径）：宿主停用、换钥匙、同号冲突、团队不在它名册里的卡都不取
  const mine = owner ? `AND (c.assignee_principal = '' OR c.assignee_principal = ?
      OR NOT EXISTS (SELECT 1 FROM principals who WHERE who.id = c.assignee_principal AND who.kind = 'person' AND who.status = 'active'))` : '';
  const rows = db.prepare(`SELECT c.*, p.name AS host_name FROM a2a_decision_cards c LEFT JOIN a2a_peers p ON p.root_url = c.peer_root
    WHERE c.state = 'waiting' AND EXISTS (SELECT 1 FROM a2a_roster_node_seats s JOIN a2a_rosters_live r ON r.peer_root = s.peer_root AND r.key_fingerprint = s.key_fingerprint
      WHERE s.team = c.team AND s.peer_root = c.peer_root AND s.key_fingerprint = c.key_fingerprint) ${mine}
    ORDER BY c.level, c.created_at LIMIT ?`).all(...(owner ? [owner.principal ?? ''] : []), limit) as Record<string, unknown>[];
  return rows.map(cardRowToWaiting);
}

/** 市场页确认要用的那一张（#1107 A 片）：还在等、团队还在签名宿主名册里。同一把钥匙、团队、卡号对出不止一行时当没有 */
export type DecidableCard = {
  peer_root: string; key_fingerprint: string; team: string; card_id: string; rev: number; proposer_kind: string;
  question: string; options: string[]; recommended: string; reason: string; file_digests: string[];
  seat_id: string; assignee_principal: string;
};
export function waitingDecisionCard(keyFingerprint: string, team: string, cardId: string): DecidableCard | null {
  const rows = db.prepare(`SELECT c.* FROM a2a_decision_cards c WHERE c.state = 'waiting' AND c.key_fingerprint = ? AND c.team = ? AND c.card_id = ?
    AND EXISTS (SELECT 1 FROM a2a_roster_node_seats s JOIN a2a_rosters_live r ON r.peer_root = s.peer_root AND r.key_fingerprint = s.key_fingerprint
      WHERE s.team = c.team AND s.peer_root = c.peer_root AND s.key_fingerprint = c.key_fingerprint) LIMIT 2`).all(keyFingerprint, team, cardId) as Record<string, unknown>[];
  if (rows.length !== 1) return null;
  const r = rows[0];
  return {
    peer_root: String(r.peer_root), key_fingerprint: String(r.key_fingerprint), team: String(r.team), card_id: String(r.card_id), rev: Number(r.rev),
    proposer_kind: String(r.proposer_kind), question: String(r.question), options: parseJson<string[]>(String(r.options), []),
    recommended: String(r.recommended), reason: String(r.reason),
    file_digests: parseJson<{ sha256: string }[]>(String(r.files), []).map((f) => f.sha256),
    seat_id: String(r.seat_id ?? ''), assignee_principal: String(r.assignee_principal ?? ''),
  };
}

/**
 * 这张卡是不是 principal 自己的助理提的（#1107，属主 2026-12-11 定：普通人可以在市场页确认自己助理提的卡，确认时按当下的权限重判）。
 * 要同时满足：来源是助理；收卡时投给了他；卡的来源席位此刻仍分给他、仍标着他的助理；节点绑定没变；这条分配上仍有本人签的有效委托。
 * 任何一样对不上、查不出来，都不是。
 */
export function fromOwnAssistant(principal: string, card: Pick<DecidableCard, 'proposer_kind' | 'seat_id' | 'assignee_principal' | 'team' | 'peer_root' | 'key_fingerprint'>): boolean {
  if (card.proposer_kind !== 'assistant' || principal === '' || card.assignee_principal !== principal || card.seat_id === '') return false;
  try {
    const assignment = db.prepare(`SELECT a.id FROM a2a_roster_node_seats s
      JOIN seat_assignments a ON a.host = s.host AND a.team = s.team AND a.seat = s.seat AND a.seat_id = s.seat_id AND a.ended_at IS NULL
      WHERE s.team = ? AND s.peer_root = ? AND s.key_fingerprint = ? AND s.seat_id = ? AND a.principal_id = ? AND a.assistant = 1 AND ${boundSql('a')} LIMIT 1`)
      .get(card.team, card.peer_root, card.key_fingerprint, card.seat_id, principal) as { id: number } | undefined;
    return assignment !== undefined && hasEffectiveSeatDelegation(principal, assignment.id);
  } catch { return false; }
}

// 和节点推送时同一种截法（dsh-open-a2a-net 的 decision-push cut）：超长的在上限处截断、末尾加省略号，不劈开代理对
const cutLikeNode = (text: string, max: number): string => {
  if (text.length <= max) return text;
  let end = max - 1;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;
  return `${text.slice(0, end)}…`;
};
const shown = (v: unknown, max: number): string | null => (typeof v === 'string' ? clean(cutLikeNode(v, max)) : null);

/**
 * 节点此刻的这张卡，和市场给属主看过的是不是同一道题：提的人、问题、选项（含顺序）、推荐项、理由、附件摘要全对得上。
 * 对不上就不能拿市场页上的点击当成对节点现卡的答复。
 */
export function sameAsShown(card: DecidableCard, live: Record<string, unknown>): boolean {
  const options = Array.isArray(live.options) ? live.options : [];
  const files = Array.isArray(live.files) ? live.files : [];
  return live.source === card.proposer_kind
    && shown(live.question, QUESTION_MAX) === card.question
    && options.length === card.options.length && options.every((o, i) => shown(o, OPTION_MAX) === card.options[i])
    && shown(live.recommended, OPTION_MAX) === card.recommended
    && shown(live.reason ?? '', REASON_MAX) === card.reason
    && files.length === card.file_digests.length && files.every((f, i) => (f as { sha256?: unknown } | null)?.sha256 === card.file_digests[i]);
}
