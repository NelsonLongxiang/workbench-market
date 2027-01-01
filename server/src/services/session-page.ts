/**
 * 节点给的会话一页：照认得的字段重写一遍再交出去，有一处对不上就整页不要。
 *
 * A2A-NET 0.8.28 起一件事一条（format=events），从旧到新：两边说的话、它想的、调了什么工具、工具回了什么；0.8.40 起还有它用「交付」交出来的文件。
 * `seq` 是这件事在记录里的位置：越往后越大，不会变，不连着，也不是第几条。还有更早的就带着 `next`，下一页从它往前读。
 * 更早的版本不认这个写法，照旧给两边说的话（entries）：一句当一件事。它按第几条编号，记录太长时整段会往后挪，所以拿说话的时刻当位置。
 */
import type { UserResult } from 'market-a2a-user-sdk/sdk/user';
import { fail, object, type JsonObject } from './node-delegate.ts';

/** after：手上最新的是哪一件，只要它之后的；不和 before 一起用。skip：每段文字从第几个字给起 */
export interface PageAsked { readonly before?: number; readonly after?: number; readonly limit?: number; readonly chars?: number; readonly skip?: number }

/** 位置最大到这里：页面把一件事拆成几样画，每样再占一个编号，拆完还得是准确的整数 */
export const MAX_PLACE = 2 ** 43 - 1;
const MAX_EVENTS = 100;
/** 一件事里最多几块（一口气调几十个工具也远到不了） */
const MAX_BLOCKS = 500;
const TYPES = new Set<unknown>(['user/message', 'assistant/message', 'tool/result']);
/** 它用「交付」交出来的几个文件；一次最多这么多个 */
const HANDED = 'deliverables/presented', MAX_FILES = 100;
/** 一个文件的路径写法对不对。超长的不截：少一截就是另一个文件 */
export const isFilePath = (v: unknown): v is string => typeof v === 'string' && v.length <= 4096 && !/[\x00-\x1f\x7f]/.test(v);

const place = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= MAX_PLACE;
const moment = (v: unknown): { time?: number } => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? { time: v } : {});
const label = (v: unknown, max: number): string | null => (typeof v === 'string' && v !== '' ? v.slice(0, max) : null);
/** 节点写明了是谁说的（0.8.29 起）：属主本人、业务同事、智能体。只留是哪一种和名字。
 *  属主批准过的智能体替他说的（0.8.33 起），via 是谁替他说；写了却读不出名字的给空的，免得当成他本人说的 */
const SPEAKERS = new Set<unknown>(['owner', 'colleague', 'agent']);
function speakerOf(raw: unknown): JsonObject | undefined {
  const name = object(raw) && SPEAKERS.has(raw.kind) ? label(raw.name, 64) : null;
  if (!name) return undefined;
  const { kind, via } = raw as JsonObject;
  return { kind, name, ...(via === undefined || via === null ? {} : { via: (object(via) && label(via.name, 64)) || '' }) };
}

/** 文字、它想的、一次调用照写，最多要了多长就多长；图、文件这些只留是哪一种。sized：没给全的写明一共多长（total） */
function blockOf(raw: unknown, chars: number, sized: boolean): JsonObject | null {
  const type = object(raw) ? label(raw.type, 40) : null;
  if (!object(raw) || !type) return null;
  const words = type === 'text' || type === 'reasoning' ? raw.text : type === 'tool-call' ? raw.arguments : '';
  if (typeof words !== 'string') return null;
  const text = words.slice(0, chars), cut = { ...(raw.cut === true || words.length > chars ? { cut: true } : {}), ...(sized && place(raw.total) ? { total: raw.total } : {}) };
  if (type === 'text' || type === 'reasoning') return { type, text, ...cut };
  if (type !== 'tool-call') return { type };
  const id = label(raw.id, 300), name = label(raw.name, 200);
  return id && name ? { type, id, name, arguments: text, ...cut } : null;
}

/** 人在窗口里打给程序的命令：/model、!ls，点名叫的技能也算。不是对会话说的话，既没在问它，也没在答它：来历改写成 command。A2A-NET 0.8.49 起照打的样子给，
 *  写着 command 这个记号（更早的带着程序的标记）；宿主和那台的上报程序只换了一处的没有记号，照开头认，只认 Claude Code 的窗口：一开头是路径（/home/甲.md）、中文的，是话 */
const COMMAND = /^(?:\/[\w:.-]+(?:\s|$)|!\s*[\w.~/-])/;

/** sized：没给全的字写明一共多长；typed：这是 Claude Code 的窗口，没写记号的也可能是命令；numbers：他从网页说的那句，写上说的时候用的编号 */
function eventOf(raw: JsonObject, chars: number, { sized, typed, numbers }: { sized: boolean; typed: boolean; numbers: boolean }): JsonObject | null {
  const data = object(raw.data) ? raw.data : {}, message = object(data.message) ? data.message : {};
  const content = raw.type === 'user/message' ? data.content : message.content;
  const blocks = Array.isArray(content) && content.length <= MAX_BLOCKS ? content.map((block) => blockOf(block, chars, sized)) : [null];
  const call = raw.type === 'tool/result' ? label(message.toolCallId, 300) : undefined;
  if (call === null || blocks.includes(null)) return null;
  const source = raw.type === 'user/message' && object(data.source) ? data.source : {}, kind = label(source.kind, 64), speaker = speakerOf(source.speaker);
  const from = kind === 'user' && (source.command === true || (typed && blocks.length === 1 && COMMAND.test(String(blocks[0]!.text ?? '')))) ? 'command' : kind;
  const said = numbers && typeof source.request_id === 'string' && SAID_ID.test(source.request_id) ? { said: source.request_id } : {};
  // 替他说的，宿主在前面多写了一段（谁替他说的、哪些事还要他本人点头）：正文只留原话
  if (speaker?.via !== undefined && blocks.length > 1 && blocks[0]!.type === 'text') speaker.note = String(blocks.shift()!.text).trim();
  return {
    type: raw.type, seq: raw.seq, ...moment(raw.time), ...(from ? { from } : {}), ...(speaker ? { speaker } : {}), ...said,
    ...(call ? { call, ...(message.isError === true ? { failed: true } : {}) } : {}), content: blocks,
  };
}

/** 交了哪几个：路径照它写的原样，带一句说明。一个都认不出的就没有这一件 */
function handedOf({ seq, time, data }: JsonObject): JsonObject | null {
  const files = (object(data) && Array.isArray(data.files) ? data.files : []).slice(0, MAX_FILES).flatMap((raw: unknown) => {
    const { path, description } = object(raw) ? raw : {} as JsonObject, words = label(typeof description === 'string' && description.trim(), 500);
    return isFilePath(path) && path.trim() ? [{ path, ...(words ? { description: words } : {}) }] : [];
  });
  return files.length ? { type: HANDED, seq, ...moment(time), content: [], files } : null;
}

/** 0.8.28 以前的一页，换成同样的写法。同一刻的两句，后一句的位置加一；有一句没写时刻，就都用第几条。哪一句对不上，它的位置就空着，后面照样整页不要 */
function older({ from, to, entries }: JsonObject, before = Infinity): JsonObject {
  if (!Array.isArray(entries) || !place(from) || entries.length !== (to as number) - from || (to as number) > before) return {};
  const timed = entries.every((row) => object(row) && place(row.time));
  let last = -1;
  const events = entries.map((row, n) => {
    if (!object(row) || row.i !== from + n || (row.role !== 'user' && row.role !== 'assistant')) return {};
    last = Math.max(last + 1, (timed ? row.time : row.i) as number);
    const content = [{ type: 'text', text: row.text }];
    return { type: `${row.role}/message`, seq: last, time: row.time, data: row.role === 'user' ? { content } : { message: { content } } };
  });
  return { events, ...(from > 0 ? { next: from } : {}) };
}

/** 还在排队、还没被会话读到的几句：0.8.44 起用 said，0.8.42/0.8.43 用 request_id（同一个号）；两样都没有的是窗内手打或别人说的话（0.8.44 起带 from），照次序保留 */
/** 排着的话为什么还没进去（0.8.49 起）：在干活、窗口里有条命令没发出去、弹着框、关了、那台停了代打、没放行 */
const HELD_WHY = new Set<unknown>(['busy', 'draft', 'dialog', 'closed', 'off', 'access']);
const SAID_ID = /^[A-Za-z0-9._:-]{1,64}$/, LOST_WHY = /^[a-z0-9_-]{1,40}$/i, QUEUED_BY = new Set<unknown>(['window', 'other']), FROM_KIND = /^[a-z0-9_-]{1,40}$/i;
/** 非属主排着的话是谁发的：只收 kind 与 name，名字去掉控制字符并截到 80 字 */
export function queuedFromOf(raw: unknown): JsonObject | undefined {
  if (!object(raw) || typeof raw.kind !== 'string' || !FROM_KIND.test(raw.kind)) return undefined;
  const cleaned = typeof raw.name === 'string' ? raw.name.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : '';
  const name = cleaned ? [...cleaned].slice(0, 80).join('') : undefined;
  return { kind: raw.kind, ...(name ? { name } : {}) };
}
/** 读页里没有编号的排队行只放白名单字段；多带的字段一律不放，from.name 截到 80 字 */
export function unnumberedQueuedOf(item: JsonObject): JsonObject {
  const from = queuedFromOf(item.from);
  return {
    ...(typeof item.text === 'string' && item.text.length > 0 ? { text: item.text } : {}),
    ...(typeof item.at === 'number' && Number.isFinite(item.at) && item.at > 0 ? { at: item.at } : {}),
    ...(item.cut === true ? { cut: true } : {}),
    ...(typeof item.lost === 'string' && LOST_WHY.test(item.lost) ? { lost: item.lost } : {}),
    ...(QUEUED_BY.has(item.by) ? { by: item.by as string } : {}),
    ...(from ? { from } : {}),
  };
}
function queuedOf(raw: unknown, chars: number): JsonObject[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>(), out: JsonObject[] = [];
  for (const item of raw.slice(0, MAX_EVENTS)) {
    if (!object(item)) continue;
    const rawId = item.said !== undefined ? item.said : item.request_id;
    let said: string | undefined;
    if (rawId !== undefined) {
      if (typeof rawId !== 'string' || !SAID_ID.test(rawId)) continue;
      if (seen.has(rawId)) continue;
      seen.add(rawId);
      said = rawId;
    }
    const at = typeof item.at === 'number' && Number.isFinite(item.at) && item.at > 0 ? item.at
      : typeof item.at === 'string' && Number.isFinite(Date.parse(item.at)) && Date.parse(item.at) > 0 ? Date.parse(item.at) : undefined;
    const lost = typeof item.lost === 'string' && LOST_WHY.test(item.lost) ? item.lost : undefined, why = !lost && HELD_WHY.has(item.why) ? item.why as string : undefined;
    const by = QUEUED_BY.has(item.by) ? item.by as string : undefined;
    const from = said === undefined ? queuedFromOf(item.from) : undefined;
    const rawText = typeof item.text === 'string' && item.text.length > 0 ? item.text : undefined;
    const text = rawText !== undefined ? rawText.slice(0, chars) : undefined;
    const cut = rawText !== undefined && (item.cut === true || rawText.length > chars);
    if (said === undefined && text === undefined && at === undefined && from === undefined) continue;
    out.push({
      ...(said !== undefined ? { said } : {}),
      ...(at !== undefined ? { at } : {}),
      ...(lost ? { lost } : {}),
      ...(why ? { why } : {}),
      ...(text !== undefined ? { text } : {}),
      ...(cut ? { cut: true } : {}),
      ...(by ? { by } : {}),
      ...(from ? { from } : {}),
    });
  }
  return out;
}

/** 它的目标写着什么（0.8.49 起，只有最新一页有；停下的、做完了的也给，撤掉的没有）。cut：太长，那台只给了开头。
 *  id 认是不是清单上的那一个；太长的不带：清单上的截短过，永远对不上 */
const GOAL_MOST = 8000;
function goalOf(raw: unknown): JsonObject | undefined {
  if (!object(raw) || typeof raw.objective !== 'string' || !raw.objective.trim()) return undefined;
  const id = label(raw.id, 101);
  return { ...(id && id.length <= 100 ? { id } : {}), objective: raw.objective.slice(0, GOAL_MOST), ...(raw.cut === true || raw.objective.length > GOAL_MOST ? { cut: true } : {}) };
}

/** said：只要两边说的话。节点该照办，多给了也不交出去：看得到席位会话的不止属主。
 *  steps：节点只给说的话时，会写上每一句后面又调了几个工具；这个数、它此刻在不在干活、目标写着什么、还在排着的几句，也只给属主。
 *  files：它交出来的文件也给，没给全的字写明一共多长，只给属主本人的会话页
 *  typed：是 Claude Code 的窗口，打在里面的命令另算
 *  numbers：他从网页说的那几句，写上说的时候用的编号（0.8.36 起）。只有聊天室要，不往页面和智能体那边递 */
export function sessionPage(answer: JsonObject, { before, chars = 500, skip }: PageAsked, { said = false, steps = false, files = false, typed = false, numbers = false } = {}): UserResult<JsonObject> {
  const refused = fail(502, 'seat_session_node_response', '节点返回了无效会话页');
  const old = 'entries' in answer, page = old ? older(answer, before) : answer;
  if (!Array.isArray(page.events) || page.events.length > MAX_EVENTS) return refused;
  const events: JsonObject[] = [];
  let last = -1;
  for (const raw of page.events as unknown[]) {
    if (!object(raw) || !place(raw.seq) || raw.seq <= last || (!old && raw.seq >= (before ?? Infinity))) return refused;
    last = raw.seq;
    if (raw.type === HANDED) {
      const handed = files && !said ? handedOf(raw) : null;
      if (handed) events.push(handed);
      continue;
    }
    // 往后的节点多给出来的种类，这里还不认识：跳过它，不因为它打不开整个会话
    if (!TYPES.has(raw.type)) continue;
    const event = eventOf(raw, chars, { sized: files || skip !== undefined, typed, numbers });
    if (!event) return refused;
    if (said) {
      if (event.type === 'tool/result') continue;
      event.content = (event.content as JsonObject[]).filter((block) => block.type !== 'reasoning' && block.type !== 'tool-call');
      if (!(event.content as JsonObject[]).length) continue;
    }
    if (steps && place(raw.steps) && raw.steps) event.steps = raw.steps;
    events.push(event);
  }
  const first = (page.events[0] as JsonObject | undefined)?.seq as number | undefined, { next } = page;
  // 往前翻一定要越翻越早：不然页面会一直要同一页
  if (next !== undefined && (!place(next) || next > (first ?? (before ?? Infinity) - 1))) return refused;
  // anew：手上那一件节点的记录里没有了，记录是重新开始的，手上的都不作数。now：读这一页的时候它在做什么、用的哪个模型、想多深（0.8.30 起，只有最新一页有，各家都写），目标写着什么
  const doing = steps && object(answer.now) ? answer.now : {}, state = label(doing.state, 40), why = label(doing.why, 40), model = label(doing.model, 200), effort = label(doing.effort, 40), goal = goalOf(doing.goal);
  const queued = steps ? queuedOf(answer.queued, chars) : undefined;
  return { ok: true, events, ...(next === undefined ? {} : { next }), ...(answer.anew === true ? { anew: true } : {}), ...(state ? { now: { state, ...(why ? { why } : {}), ...(model ? { model, ...(effort ? { effort } : {}) } : {}), ...(goal ? { goal } : {}) } } : {}), ...(queued !== undefined ? { queued } : {}) };
}
