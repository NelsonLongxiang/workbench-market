/** 视图台页面顶栏的「改名」（#905）：只有入口说 can.rename 的人看得到（和 PUT /title 同一个判法，只有管理层）。
 *  #1108 对话框试点：这里只留触发入口。点开时把「当时看到的入口」交给对话框（提交带 base_title：别人在这之间改过，
 *  服务端回 409，照它的说法提示，给「重新读一次」——这些都在对话框本体 BenchRenameDialog 里，行为和之前一样）。 */
import { useEffect, useMemo } from 'react';
import { Button } from 'antd';
import { EditOutlined } from '@ant-design/icons';
import type { BenchEntry } from '../api';
import { useDialog } from '../cordis-shell/ShellContext';

/** 改台名对话框的参数：点开那一刻页面手上的东西。对话框开着时页面后台重取了入口，这里的 entry 不跟着变（和之前一样）。 */
export interface BenchRenameParams {
  readonly cardId: string;
  readonly entry: BenchEntry;
  readonly refreshEntry: () => Promise<BenchEntry | null>;
}

export default function BenchRename({ cardId, entry, refreshEntry }: BenchRenameParams) {
  const { open, show, update, close } = useDialog<BenchRenameParams>('bench-rename');
  const params = useMemo(() => ({ cardId, entry, refreshEntry }), [cardId, entry, refreshEntry]);
  // 对话框开着的时候，页面在后台重新取了入口：把最新的入口交给它（「跟卡片同名」的按钮名、can.rename 跟着变），
  // 和搬之前 entry 是活的 prop 一个样。输入框里正在输入的不受影响——那一份是对话框自己记的，只在点开那一刻预填
  useEffect(() => {
    if (!open) return;
    if (entry.can.rename) update(params);
    else close();
  }, [open, params, entry.can.rename, update, close]);
  if (!entry.can.rename) return null;
  return <Button type="text" size="small" icon={<EditOutlined />} onClick={() => show(params)} data-testid="bench-page-rename">改名</Button>;
}
