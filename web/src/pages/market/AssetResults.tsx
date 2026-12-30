import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Alert, Button, Empty, Skeleton, Tag } from 'antd';
import { api, getMarketSops, getMarketWorkbenches } from '../../api';
import { knowledgeTreeApi } from '../../knowledge-tree-api';
import type { SourceResult } from '../../market-view';
import { assetCatalog, assetLinks, type AssetFocus, type AssetResult } from '../../process-links';
import type { SopDefinition } from '../../types';

/** 只在点开时读取。流程目录只查所选的版本，反查只需读取有图的已发布版本。 */
async function readAssets(focus: AssetFocus, signal: AbortSignal): Promise<AssetResult> {
  const [sops, wb, tree] = await Promise.all([
    getMarketSops(signal), getMarketWorkbenches(signal), knowledgeTreeApi.getTree({}, signal).catch(() => undefined),
  ]);
  const ok = (s: SourceResult) => s.status === 200 && Array.isArray(s.body);
  if (!ok(sops)) return { groups: [], warnings: ['流程清单暂时无法读取。'] };
  if (!ok(wb) && focus.kind === 'bench') return { groups: [], warnings: ['工作台清单暂时无法读取。'] };
  const { flows, benches } = assetCatalog(focus, sops.body, ok(wb) ? wb.body : [], window.location.origin);
  const queue = flows.filter(c => c.processMap && (focus.kind !== 'flow' ||
    focus.sources.some(s => s.slug === c.sop?.slug && s.version === c.sop.version)));
  const definitions = new Map<string, SopDefinition>();
  let i = 0;
  async function next() {
    while (!signal.aborted && i < queue.length) {
      const card = queue[i++];
      const { slug, version } = card.sop!;
      try {
        const definition = await api.getSopDefinition(slug, version, true, signal);
        if (!signal.aborted) definitions.set(card.key, definition);
      } catch { /* 每份失败单独处理，不用旧版替代。 */ }
    }
  }
  await Promise.all(Array.from({ length: Math.min(queue.length, 3) }, next));
  const result = assetLinks(focus, flows, benches, definitions, tree);
  if (!ok(wb)) result.warnings.push('工作台清单暂时无法读取。');
  if (!tree && focus.kind !== 'term') result.warnings.push('知识树暂时无法读取。');
  return result;
}

export default function AssetResults({ focus, close }: { focus: AssetFocus; close: () => void }) {
  const location = useLocation();
  const panel = useRef<HTMLDivElement>(null);
  const search = location.pathname === '/market' ? location.search : location.state?.flowDirectory;
  const state = typeof search === 'string' ? { flowDirectory: search } : undefined;
  const [result, setResult] = useState<AssetResult>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(25000)]);
    readAssets(focus, signal).then(data => {
      if (!controller.signal.aborted) setResult(data);
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ groups: [], warnings: ['关联暂时无法读取。'] });
    });
    return () => controller.abort();
  }, [focus, attempt]);

  const { warnings, groups } = result ?? { warnings: [], groups: [] };
  const link = (item: { href: string; name: string }, test: string) => {
    const current = (focus.kind === 'bench' && item.href === '/market/wb/' + focus.id) ||
      (focus.kind === 'term' && test === 'asset-knowledge');
    return current ? <span className="wm-assets-current">{item.name}</span>
      : <Link to={item.href} onClick={close} state={test === 'asset-knowledge' ? undefined : state}
        data-testid={test} className="wm-tap">{item.name}</Link>;
  };
  return <div className="wm-assets" tabIndex={-1} ref={panel} aria-busy={!result} data-testid="asset-results">
    {!result && <Skeleton active paragraph={{ rows: 4 }} />}
    {!!warnings.length && <Alert type="warning" showIcon message={warnings.join(' ')}
      action={<Button onClick={() => {
        panel.current?.focus();
        setResult(undefined);
        setAttempt(n => n + 1);
      }}>重新读取</Button>} />}
    {result && !groups.length && !warnings.length &&
      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前可见范围内没有已声明的关联。" />}
    {groups.map(group => {
      const titles = new Set(group.rows.map(row => row.business.join('、')));
      const shared = titles.size === 1 && group.rows[0].business.join('、');
      return <section key={group.href} className="wm-assets-group" data-testid="asset-group">
        <div className="wm-assets-heading">
          {shared && <span>业务流程　{shared}</span>}
          <span>工作流程　{link(group, 'asset-definition')} <Tag>第 {group.version} 版</Tag></span>
          {group.registered && <span>流程登记台　{link(group.registered, 'asset-registered')}</span>}
        </div>
        {!!group.rows.length && <table>
          <thead><tr><th>流程节点</th><th>节点使用的工作台</th><th>知识树方法依据</th></tr></thead>
          <tbody>{group.rows.map(row => <tr key={row.href} data-testid="asset-row">
            <td><Tag color={row.lane === 'business' ? 'blue' : 'cyan'}>{row.lane === 'business' ? '业务环节' : '工作步骤'}</Tag>
              {focus.kind === 'flow' && location.pathname !== '/market' ? row.name : link(row, 'asset-node')}
              {!shared && !!row.business.length && <div>业务流程　{row.business.join('、')}</div>}</td>
            <td>{row.benches.length ? row.benches.map(w => <div key={w.href}>{link(w, 'asset-workbench')}</div>) : '—'}</td>
            <td>{row.knowledge ? link(row.knowledge, 'asset-knowledge') : row.method ? <>{row.method}（待核对）</> : '—'}</td>
          </tr>)}</tbody>
        </table>}
      </section>;
    })}
  </div>;
}
