import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Alert, Button, Modal, Skeleton } from 'antd';
import { LinkOutlined } from '@ant-design/icons';
import { subscribeAdminToken } from '../../admin-token';
import type { AssetFocus } from '../../process-links';
import { entryHref } from '../../process-terms';
import './asset-links.css';

const labels = { flow: '关联工作台与知识', bench: '关联流程与知识', term: '关联流程与工作台' };

function Panel({ focus, title, close }: { focus: AssetFocus; title: string; close: () => void }) {
  useEffect(() => subscribeAdminToken(close), [close]);
  const Results = useMemo(() => lazy(() => import('./AssetResults').catch(() => ({
    default: () => <Alert type="warning" showIcon message="关联面板暂时无法载入，请关闭后重新打开。" />,
  }))), []);
  return <Modal open title={labels[focus.kind] + ' · ' + title} width={900} centered footer={null}
    onCancel={close} styles={{ body: { maxHeight: '65vh', overflowY: 'auto' } }}>
    <Suspense fallback={<div data-testid="asset-loading"><Skeleton active paragraph={{ rows: 4 }} /></div>}>
      <Results focus={focus} close={close} />
    </Suspense>
  </Modal>;
}

/** 词条抽屉保留只读链接，可以复制定位。关闭关联后仍选中同一个词条。 */
export function TermAssetLinks({ id, term }: { id: number; term: string }) {
  const [params, setParams] = useSearchParams();
  const focus = useMemo(() => ({ kind: 'term' as const, id, term }), [id, term]);
  const open = params.get('entry') === String(id) && params.get('links') === '1' && !params.has('proposal');
  const close = useCallback(() => setParams(prev => {
    const next = new URLSearchParams(prev);
    next.delete('links');
    return next;
  }, { replace: true }), [setParams]);
  return <>
    <Link className="wm-tap" data-testid="asset-links-term" aria-label={labels.term + '，' + term}
      to={entryHref(id) + '&links=1'}>{labels.term} <LinkOutlined /></Link>
    {open && <Panel focus={focus} title={term} close={close} />}
  </>;
}

/** 与交付说明一样就地查阅，不切换到执行页。 */
export default function AssetLinks({ focus, title }: { focus: AssetFocus; title: string }) {
  const [selected, setSelected] = useState<AssetFocus>();
  const close = useCallback(() => setSelected(undefined), []);
  return <>
    <Button className="wm-assets-trigger" type="link" icon={<LinkOutlined />} data-testid={'asset-links-' + focus.kind}
      aria-label={labels[focus.kind] + '，' + title} onClick={() => setSelected(focus)}>{labels[focus.kind]}</Button>
    {selected && <Panel focus={selected} title={title} close={close} />}
  </>;
}
