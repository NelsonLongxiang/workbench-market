/**
 * 在线 MCP 连接的工具表变更通知（#1452）。
 *
 * 宿主（DSH 0.2.2）在 initialize 之后，若 notifications/initialized 得到 202，会自己 GET /mcp
 * 开一条 SSE。授予一变，往这条流上写 notifications/tools/list_changed；宿主收到就重新拉 tools/list。
 * 只在内存里：进程重启连接都断，宿主会重连后再挂。满了就不再挂新的（GET 回 405，宿主当没有这条流，不报错）。
 *
 * 市场重启多半是上线：宿主手上的工具表可能就旧了。官方 SDK 断了只连两次，隔一两秒，市场那时还没起来，流从此就没了；所以流一开头写明过三十秒再来。
 * 重新挂上时比一比，它那张工具表换过的先告诉它（routes/mcp-protocol.ts，记在 services/mcp.ts 的 toolsChanged）。
 */
const PER_SESSION = 8;
const GLOBAL = 500;
/** 流的开头。retry 是断了以后过多久再来，官方 SDK 照着等 */
export const STREAM_OPENS = 'retry: 30000\n:ok\n\n';
const LIST_CHANGED = 'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n\n';
/** 歇了 QUIET 就当它手上没有正在跑的程序；一直不歇的，到 LATEST 照说 */
const QUIET = 3_000, LATEST = 60_000;
type Writer = (line: string) => void;
interface Stream { write: Writer; waiting?: ReturnType<typeof setTimeout> }
const bySession = new Map<number, Set<Stream>>();
/** 每个登记手上有几个调用没回、上一个是几时回的 */
const calls = new Map<number, { running: number; last: number }>();

export function mcpListStreamCounts(): { sessions: number; streams: number } {
  let streams = 0;
  for (const set of bySession.values()) streams += set.size;
  return { sessions: bySession.size, streams };
}

/** 这个登记来调一次工具；返回的函数在调完时叫一次 */
export function calling(sessionId: number): () => void {
  const c = calls.get(sessionId) ?? { running: 0, last: 0 };
  calls.set(sessionId, c);
  c.running += 1;
  return () => { c.running -= 1; c.last = Date.now(); };
}

/** 摘掉一条流，等着说的也不说了。重复调无害 */
function drop(sessionId: number, stream: Stream): void {
  clearTimeout(stream.waiting);
  const set = bySession.get(sessionId);
  if (set?.delete(stream) && set.size === 0) bySession.delete(sessionId);
}

/**
 * 告诉这一条流：工具表变了。宿主收到就把这家的工具整批换成新的，正在跑的那段程序里，后面的调用从此认不出工具
 * （DSH 的 packages/core/tools/README.md「Conditional tools」：same-name replacement prevent unstarted calls from using it）。
 * 所以等它手上没有调用、又歇了一会儿再说。已经在等着说的，不另说一次。
 */
function tell(sessionId: number, stream: Stream): void {
  if (stream.waiting) return;
  const latest = Date.now() + LATEST;
  const look = (): void => {
    stream.waiting = undefined;
    const { running, last } = calls.get(sessionId) ?? { running: 0, last: 0 };
    const left = Math.min(running ? QUIET : last + QUIET - Date.now(), latest - Date.now());
    if (left > 0) { stream.waiting = setTimeout(look, left); stream.waiting.unref(); return; }
    try { stream.write(LIST_CHANGED); } catch { drop(sessionId, stream); }
  };
  look();
}

/** 挂上一条流。满了回 null（调用方回 405）。 */
export function addMcpListStream(sessionId: number, write: Writer): { tell: () => void; drop: () => void } | null {
  const { streams } = mcpListStreamCounts();
  const set = bySession.get(sessionId) ?? new Set<Stream>();
  if (set.size >= PER_SESSION || streams >= GLOBAL) return null;
  const stream: Stream = { write };
  set.add(stream);
  bySession.set(sessionId, set);
  return { tell: () => tell(sessionId, stream), drop: () => drop(sessionId, stream) };
}

/** 通知这个会话的在线连接。没有挂着的流就什么都不做：再挂上时会比出来 */
export function notifyToolsChanged(sessionId: number): void {
  for (const stream of [...bySession.get(sessionId) ?? []]) tell(sessionId, stream);
}

export function notifyToolsChangedMany(ids: Iterable<number>): void {
  for (const id of ids) notifyToolsChanged(id);
}
