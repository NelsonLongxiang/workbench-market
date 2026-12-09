/**
 * 在线 MCP 连接的工具表变更通知（#1452）。
 *
 * 宿主（DSH 0.2.2）在 initialize 之后，若 notifications/initialized 得到 202，会自己 GET /mcp
 * 开一条 SSE。授予一变，往这条流上写 notifications/tools/list_changed；宿主收到就重新拉 tools/list。
 * 只在内存里：进程重启连接都断，宿主会重连后再挂。满了就不再挂新的（GET 回 405，宿主当没有这条流，不报错）。
 */
const PER_SESSION = 8;
const GLOBAL = 500;
type Writer = (line: string) => void;
const bySession = new Map<number, Set<Writer>>();

export function mcpListStreamCounts(): { sessions: number; streams: number } {
  let streams = 0;
  for (const set of bySession.values()) streams += set.size;
  return { sessions: bySession.size, streams };
}

/** 挂上一条流。满了回 null（调用方回 405）。返回的函数摘掉这一条，重复调无害。 */
export function addMcpListStream(sessionId: number, write: Writer): (() => void) | null {
  const { streams } = mcpListStreamCounts();
  const set = bySession.get(sessionId) ?? new Set<Writer>();
  if (set.size >= PER_SESSION || streams >= GLOBAL) return null;
  set.add(write);
  bySession.set(sessionId, set);
  let gone = false;
  return () => {
    if (gone) return;
    gone = true;
    set.delete(write);
    if (set.size === 0) bySession.delete(sessionId);
  };
}

const NOTE = JSON.stringify({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
const LINE = `event: message\ndata: ${NOTE}\n\n`;

/** 通知这个会话的在线连接。没有挂着的流就什么都不做。写失败的那条摘掉。 */
export function notifyToolsChanged(sessionId: number): number {
  const set = bySession.get(sessionId);
  if (!set) return 0;
  let n = 0;
  for (const write of [...set]) {
    try { write(LINE); n++; } catch { set.delete(write); }
  }
  if (set.size === 0) bySession.delete(sessionId);
  return n;
}

export function notifyToolsChangedMany(ids: Iterable<number>): void {
  for (const id of ids) notifyToolsChanged(id);
}
