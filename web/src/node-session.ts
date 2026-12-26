/** 「会话」页读写各节点会话的接口（server/src/routes/node-sessions.ts），和智能体替他拟好的草稿。是不是属主、能不能读能不能说，每次都由服务端判 */
import { choiceIn } from './asked-view.ts';
import type { Choice } from './choice-view.ts';
import { actionResult, call, notWoken, ownProblem, pageOf, pageQuery, requestId, type PageAsk, type SessionEvent, type SessionPage, type SessionProblem, type SessionResult } from './seat-session.ts';
import type { SessionChannel } from './cordis-shell/conversation-datasource.ts';
import type { Draft } from './cordis-shell/seat-conversation/drafts.ts';
import { tailOf, type NodeList, type NodeRow, type SessionRow, type Tail } from './sessions-view.ts';

const LIST = '/api/node-sessions', MESSAGES = '/api/node-sessions/messages', DRAFTS = '/api/node-sessions/drafts';

/** 节点不接、读不出来的几种，按它给的代号说清楚 */
const REFUSED: Record<string, string> = {
  'no-log': '这个会话还没有记录。',
  'not-readable': '这个会话的记录在这里读不出来。',
  'too-large': '这一段太大，节点没有给。',
  'machine-silent': '那台机器没应答，稍后会再试。',
  archived: '这个会话归档了，不再接话。',
  'not-joined': '这个会话没有接入组网，不能从这里说话。',
};
/** unavailable：不许看了、会话没了，已经显示的也要清掉 */
function problem(status: number, body: Record<string, unknown> | null, writing = false): SessionProblem {
  const code = String(body?.code ?? body?.error ?? '');
  const said = (text: string, unavailable = false): SessionProblem => ({ ok: false, text, unavailable });
  const own = ownProblem(body ?? undefined);
  if (own) return own;
  if (code === 'session_draft_gone') return { ...said(String(body?.error)), gone: true };
  if (status === 0) return said(writing ? '没收到结果，不知道发出去没有。先看看会话里有没有这句话。' : '连不上市场，稍后会再试。');
  if (code === 'node_session_login_required') return said('登录过期了，重新登录后再看。', true);
  if (code === 'node_session_owner_required') return said('只有市场属主能看各节点的会话。', true);
  if (code === 'outbound_off') return said('这个实例对外断开了，读不到节点。', true);
  if (code === 'node_session_node_changed') return said('这个节点现在连不上，稍后会再试。');
  if (/^node_session_(vault_unavailable|pairing_[a-z_]+|node_version)$/.test(code)) return said('市场还没和这个节点接通，要管理员配对。');
  if (/^owner-delegate/.test(code)) return said('市场在这个节点上的委托失效了，要管理员重新配对。');
  if (REFUSED[code]) return said(REFUSED[code]);
  if (status === 404) return said('节点上找不到这个会话了。', true);
  const chinese = [body?.message, body?.error].find((t) => typeof t === 'string' && /[^\x00-\x7f]/.test(t)) as string | undefined;
  return said(chinese ? chinese.slice(0, 300) : writing ? '节点没有接这句话，稍后再试。' : '这个节点没应答，稍后会再试。');
}

export async function getNodes(signal: AbortSignal): Promise<SessionResult<NodeRow[]>> {
  const r = await call(LIST, signal);
  return r.status === 200 && Array.isArray(r.body?.nodes) ? { ok: true, data: r.body.nodes as NodeRow[] } : problem(r.status, r.body);
}

export async function getSessions(node: string, signal: AbortSignal): Promise<SessionResult<Pick<NodeList, 'machine' | 'truncated' | 'direct' | 'outside'> & { sessions: SessionRow[] }>> {
  const r = await call(`${LIST}?${new URLSearchParams({ node })}`, signal);
  if (r.status !== 200 || !Array.isArray(r.body?.sessions)) return problem(r.status, r.body);
  return { ok: true, data: { sessions: r.body.sessions as SessionRow[], machine: r.body.machine as NodeList['machine'], outside: r.body.outside as NodeList['outside'], truncated: r.body.truncated === true, direct: r.body.direct === true } };
}

async function read(node: string, session: string, ask: PageAsk, signal: AbortSignal): Promise<SessionResult<SessionPage>> {
  const r = await call(`${MESSAGES}?${pageQuery({ node, session }, ask)}`, signal);
  return r.status !== 200 || r.body?.ok !== true ? problem(r.status, r.body) : pageOf(r.body);
}
/** 它停在哪：只取两边最后说的几句，每句要全文：在问人的那一句多半在结尾 */
export async function getTail(node: string, session: string, signal: AbortSignal): Promise<SessionResult<Tail>> {
  const page = await read(node, session, { chars: 4000, said: true }, signal);
  return page.ok ? { ok: true, data: tailOf(page.data.events).tail } : page;
}
/** 它有没有停下来让人选，连着每一步翻。只看最后几件：正等着人选的，记录就停在那里。
 *  给了 back 就往前翻，翻到有人说过话、或者那一刻以前为止，最多三页：过了时间没人选的，后面它又做了很多步 */
export async function getChoice(node: string, session: string, signal: AbortSignal, back?: number): Promise<SessionResult<Choice | null | undefined>> {
  let events: SessionEvent[] = [], before: number | undefined;
  for (let left = back === undefined ? 1 : 3; left; left--) {
    const page = await read(node, session, { before, ...(back === undefined ? {} : { limit: 100, chars: 1000 }) }, signal);
    if (!page.ok) return page;
    events = [...page.data.events, ...events]; before = page.data.next;
    const choice = choiceIn(events);
    if (choice?.cut && back !== undefined) {
      // 题目长，那一页只给了开头：单独把那一件读全
      const whole = await read(node, session, { before: choice.seq + 1, limit: 1 }, signal), full = whole.ok ? choiceIn(whole.data.events) : null;
      return { ok: true, data: full ? { ...full, ...(choice.over ? { over: choice.over } : {}) } : choice };
    }
    if (choice !== undefined || before === undefined || (events[0]?.time ?? 0) <= back!) return { ok: true, data: choice };
  }
  return { ok: true, data: undefined };
}

/** 读一页、说一句、停当前轮 */
export const sessionChannel = (node: string, session: string): SessionChannel => ({
  read: (ask, signal) => read(node, session, ask, signal),
  async act(action, signal) {
    const r = await call(MESSAGES, signal, { node, session, ...action, request_id: requestId() });
    if (r.status !== 200 || r.body?.ok !== true) return notWoken(action, r.body) ?? problem(r.status, r.body, true);
    return actionResult(action, r.body, '已叫醒它，正在处理这句话。') ?? { ok: false, text: '节点没说清结果。先看看会话里有没有这句话。', unavailable: false };
  },
});

/** 智能体替他拟好、等他发的几句，先放的在前。谁拟的后面都接着汉字写：名字以字母、数字结尾的隔开一格 */
export async function getDrafts(signal: AbortSignal): Promise<SessionResult<Draft[]>> {
  const r = await call(DRAFTS, signal);
  if (r.status !== 200 || !Array.isArray(r.body?.drafts)) return problem(r.status, r.body);
  return { ok: true, data: (r.body.drafts as Draft[]).map((d) => ({ ...d, by: d.by.replace(/\w$/, '$& ') })) };
}
/** 一份不用了；back 是点错了要回来 */
export async function decideDraft(id: string, action: 'drop' | 'back'): Promise<SessionResult<null>> {
  const r = await call(DRAFTS, new AbortController().signal, { id, action });
  if (r.status === 200 && r.body?.ok === true) return { ok: true, data: null };
  return r.status === 0 ? { ok: false, text: '连不上市场，这一下没办成，再点一次。', unavailable: false } : problem(r.status, r.body, true);
}
