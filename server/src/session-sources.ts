/** 名称与发现方式。具体每个会话能做什么由节点实时报告。 */
export const REPORT_SOURCES = [
  { id: 'claude-code', name: 'Claude Code', byDefault: true, indexed: false },
  { id: 'antigravity', name: 'Antigravity', byDefault: true, indexed: false },
  { id: 'codex', name: 'Codex', byDefault: false, indexed: true },
  { id: 'pi-web', name: 'Pi Web', byDefault: false, indexed: true },
];
export const defaultSources = REPORT_SOURCES.filter((s) => s.byDefault).map((s) => s.id);
export const indexedReport = (id: string, harness?: string) =>
  REPORT_SOURCES.some((s) => s.indexed && (harness === s.id || id.startsWith(s.id + ':')));

/** 0.8.32 转发 say 和机器信息，较新的上报还能标明 native。索引会话只接受本人文字。can 里还写着别的（0.8.40 起有看文件），不影响能不能说话；那些词给不给页面，由调用方一个一个定。 */
export function acceptsIndexedText(raw: Record<string, unknown>, id: string, machine?: Record<string, unknown>): boolean {
  return raw.harness === id.split(':', 1)[0] && /^[a-z-]+:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id) &&
    !!machine?.id && !!machine.seen_at && raw.ambiguous !== true && raw.live !== false && raw.state !== 'lost' &&
    raw.why !== 'dialog' && raw.why !== 'exited' && raw.mute === undefined &&
    (raw.delivery === undefined || raw.delivery === 'native') && Array.isArray(raw.can) &&
    raw.can.includes('say') && raw.can.includes('read');
}

/** 0.8.44 起：非 DSH 窗口会话报了 can: goal 且允许 say、未重号、未归档时，才在市场收口后保留 goal 能力；索引会话仍须满足 acceptsIndexedText。 */
export function acceptsWindowGoal(raw: Record<string, unknown>, id: string, machine?: Record<string, unknown>): boolean {
  if (raw.archived === true || raw.ambiguous === true) return false;
  if (!Array.isArray(raw.can) || !raw.can.includes('say') || !raw.can.includes('goal')) return false;
  return indexedReport(id) ? acceptsIndexedText(raw, id, machine) : true;
}
