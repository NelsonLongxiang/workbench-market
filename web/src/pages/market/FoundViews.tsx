/** 市场搜索里对上的数据视图：一份一格，写明在哪个台，点了直接打开那一份。先给三排（first 份），其余点「再看」。
 *  怎么算对上在 web/src/market-view.ts（有单测）。 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert, Button } from 'antd';
import type { ViewHit, ViewIndex } from '../../market-view';

export default function FoundViews({ found, first, index, onRetry }: { found: ViewHit[]; first: number; index: ViewIndex; onRetry: () => void }) {
  const [all, setAll] = useState(false);
  const rows = all ? found : found.slice(0, first), more = found.length - rows.length;
  return (
    <>
      {(index.failed || index.unread > 0) && (
        <Alert className="wm-mkt-alert" type="warning" showIcon data-testid="mkt-views-problem" action={<Button size="small" onClick={onRetry}>再试一次</Button>}
          message={index.failed ? '数据视图没读到，搜到的可能不全' : `有 ${index.unread} 个台的数据视图没读到，搜到的可能不全`} />
      )}
      {found.length > 0 && (
        <section className="wm-mkt-views" aria-label="数据视图" data-testid="mkt-views">
          <h2 className="wm-mkt-views-title">数据视图 <span>{found.length}</span></h2>
          <ul className="wm-mkt-grid">
            {rows.map((v) => <li key={v.key}><Link to={v.href} title={`${v.title} · ${v.bench}`} data-testid="mkt-view"><b>{v.title}</b><span>{v.bench}</span></Link></li>)}
          </ul>
          {more > 0 && <Button type="link" size="small" onClick={() => setAll(true)} data-testid="mkt-views-more">再看 {more} 份</Button>}
        </section>
      )}
    </>
  );
}
