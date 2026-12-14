/** #1086 台页面顶栏的「对应卡片」入口。 */
import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button } from 'antd';
import { LinkOutlined } from '@ant-design/icons';
import type { BenchEntry } from '../api';
import { useDialog } from '../cordis-shell/ShellContext';

let nextOpening = 0;

export interface BenchLinkParams {
  readonly entry: BenchEntry;
  readonly opening: number;
  readonly initialCard: number | null;
  readonly onSaved: () => void;
}

export default function BenchLink({ cardId, entry, refreshEntry }: { cardId: string; entry: BenchEntry; refreshEntry: () => Promise<BenchEntry | null> }) {
  const nav = useNavigate();
  const { show, close, update, open, params } = useDialog<BenchLinkParams>('bench-link');
  const owner = useRef<number | null>(null);
  useEffect(() => () => {
    owner.current = null;
    close();
  }, [cardId, entry.bench.slug, close]);
  useEffect(() => {
    if (!open || params?.opening !== owner.current) return;
    if (!entry.can.rename) close();
    else if (params.entry !== entry) update({ ...params, entry });
  }, [open, params, entry, close, update]);
  if (!entry.can.rename) return null;
  const openDialog = () => {
    const opening = ++nextOpening;
    owner.current = opening;
    show({
      entry, opening, initialCard: entry.bench.workbench_id,
      onSaved: () => {
        if (cardId !== entry.bench.slug) nav(`/use/${encodeURIComponent(entry.bench.slug)}`, { replace: true });
        else void refreshEntry();
      },
    });
  };
  return <Button type="text" size="small" icon={<LinkOutlined />} onClick={openDialog} data-testid="bench-page-link">对应卡片</Button>;
}
