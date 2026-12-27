/** 会话接入说明只使用属主已读到的节点和清单。这里生成供人核对的命令，不执行命令。 */
import { defaultSources, REPORT_SOURCES } from '../../server/src/session-sources.ts';
import { unheard, type NodeList } from './sessions-view.ts';

/** 节点地址会粘贴到终端。只允许普通的 HTTP(S) 地址和路径，原文不能含凭据、参数或 shell 展开字符。 */
function homeOf(raw: string): string | undefined {
  if (!/^https?:\/\/(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::\d+)?(?:\/[a-z0-9._~/-]*)?$/i.test(raw)) return;
  try {
    const u = new URL(raw);
    if (u.href.replace(/\/+$/, '') !== raw.replace(/\/+$/, '')) return;
    return u.href.replace(/\/+$/, '');
  } catch { return; }
}

/** 不带 --sources 的生产命令沿用原来两个来源。给已有程序只生成参数，保留它原来的选项和配对。 */
export function reportCommands(list: NodeList, selected: string[], installed = false) {
  const home = homeOf(list.node.url);
  const names = REPORT_SOURCES.map((s) => s.id).filter((id) => selected.includes(id));
  if (!list.node.paired || list.problem || !home || !names.length) return;
  const prefix = installed ? 'a2a-net' : 'node cli/a2a.mjs';
  const defaults = names.join(',') === defaultSources.join(',');
  const option = defaults ? '' : `--sources "${names.join(',')}"`;
  return {
    option,
    dropsDefault: defaultSources.some((id) => !names.includes(id)),
    pair: `${prefix} user pair --home "${home}" --scope session.report`,
    report: `${prefix} user report --home "${home}"${option ? ' ' + option : ''} --interval 30`,
  };
}

/** 节点的清单和上报机器的最近联系是两件事。只看这一台节点，不用跨节点合并后的列表。 */
export function reportStatus(list: NodeList, source: string) {
  if (!list.node.paired) return { text: '市场尚未配对' };
  if (list.problem) return { text: '节点清单读取失败' };
  if (!list.sessions) return { text: '正在读取清单' };
  const rows = list.sessions.filter((r) => r.harness === source);
  if (!rows.length) return { text: list.truncated ? '清单不完整' : '暂未收到会话' };
  const last = Math.max(...rows.map((r) => r.machine?.seen_at ?? 0));
  const recent = rows.filter((r) => r.state !== 'lost' && !unheard({ machine: r.machine, asked: list.asked }));
  const readable = recent.filter((r) => r.can.includes('read')).length;
  const sendable = list.node.voice === true
    ? recent.filter((r) => r.can.includes('read') && r.can.includes('say') && !r.ambiguous && r.why !== 'dialog').length : 0;
  const state = !recent.length ? '最近没有上报' : !readable ? '仅有清单'
    : sendable ? `可读 ${readable} · 可发 ${sendable}` : `${readable} 个可读详情`;
  return { text: `${list.truncated ? '至少 ' : ''}${rows.length} 个会话 · ${state}`, last };
}
