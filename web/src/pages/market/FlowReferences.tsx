import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Alert, Button, Dropdown, Skeleton } from 'antd';
import { ArrowRightOutlined, BookOutlined, DownOutlined } from '@ant-design/icons';
import { knowledgeTreeApi } from '../../knowledge-tree-api';
import { entryHref, methodEntry, type Reference } from '../../process-terms';
import { counterpart, nodeLink, questions, type FlowKind, type Listing, type Matches, type Match } from '../../process-directory';
import ProcessDelivery from '../sop/ProcessDelivery';
import AssetLinks from './AssetLinks';

type Lookup = { term?: Reference; failed?: boolean };

/** 把本页已读到的方法名填入普通搜索。只选词，不额外查树或宣称知识引用。 */
export function MethodMenu({ entries }: { entries: Map<string, Listing> }) {
  const [params, update] = useSearchParams();
  const methods = useMemo(() => {
    const names = new Set<string>();
    for (const entry of entries.values()) {
      const graph = entry.sources[0].graph;
      if (entry.kind !== 'work' || !graph) continue;
      for (const n of [...graph.business, ...graph.work]) if (n.method) names.add(n.method);
    }
    return [...names].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  }, [entries]);
  if (!methods.length) return null;
  return <Dropdown trigger={['click']} menu={{
    className: 'wm-dir-methods',
    items: methods.map(name => ({ key: name, label: name })),
    onClick: ({ key }) => {
      const next = new URLSearchParams(params);
      next.set('q', key.slice(0, 100));
      next.delete('p');
      if (next.get('view') === 'pending') next.delete('view');
      update(next, { replace: true });
    },
  }}><Button type="link" data-testid="flow-method-menu">搜方法 <DownOutlined /></Button></Dropdown>;
}

/** 只有从词条反查时才加载树，目录可同时读取。失效的编号不能退化成不限条件的搜索。 */
export function MethodFilter({ children }: { children: (method?: string) => ReactNode }) {
  const [params, update] = useSearchParams();
  const id = params.get('method');
  const clear = () => {
    const next = new URLSearchParams(params);
    next.delete('method');
    next.delete('p');
    update(next, { replace: true });
  };
  return id === null ? children() : <LookupMethod key={id} id={id} clear={clear}>{children}</LookupMethod>;
}

function LookupMethod({ id, clear, children }: { id: string; clear: () => void; children: (method: string) => ReactNode }) {
  const [result, setResult] = useState<Lookup>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) { setResult({}); return; }
    let live = true;
    setResult(undefined);
    knowledgeTreeApi.getTree().then(tree => {
      if (live) setResult({ term: methodEntry(tree, Number(id)) });
    }).catch(() => { if (live) setResult({ failed: true }); });
    return () => { live = false; };
  }, [id, attempt]);
  const term = result?.term;
  return <>
    <div className="wm-dir-method" data-testid="method-filter">
      {term ? <><BookOutlined /> <b>引用方法 · {term.term}</b>
        <Link className="wm-tap" to={entryHref(term.id)}>查看词条</Link></>
        : !result ? <span role="status">正在核对知识树词条…</span> : <span>方法反查</span>}
      <Button type="link" onClick={clear}>清除条件</Button>
    </div>
    {term ? children(term.term) : !result ? <Skeleton active paragraph={{ rows: 2 }} /> :
      <Alert type="warning" showIcon message={result.failed ? '知识树暂时无法读取，请重试或清除条件。'
        : '未找到唯一有效的词条，可能存在同名、已被取代、撤回或不可见的情况。请在知识树核对。'}
        action={<Button onClick={() => setAttempt(n => n + 1)}>重新读取</Button>} />}
  </>;
}

export const laneLabel = { business: '业务环节', work: '工作步骤' };

export function FlowExtras({ item, entries, matches }: {
  item: Listing; entries: Map<string, Listing>; matches: Matches;
}) {
  const { search } = useLocation();
  const navigate = useNavigate();
  const state = { flowDirectory: search };
  const sources = item.sources.filter(s => s.graph);
  const hits = new Map<string, { kind: FlowKind; match: Match }>();
  for (const id of [item.id, ...item.related]) {
    const kind = entries.get(id)!.kind;
    for (const match of matches.get(id) ?? []) {
      if (match.node && (id === item.id || counterpart(item, match))) hits.set(nodeLink(kind, match), { kind, match });
    }
  }
  const linked = item.sources.flatMap(s => {
    const id = s.card.sop;
    if (!id || (!s.graph && !id.workbenchId)) return [];
    return [{ slug: id.slug, version: id.version, keys: s.graph ? s.nodes.map(n => n.key) : undefined }];
  });
  if (!sources.length && !hits.size && !linked.length) return null;
  const pending = hits.size ? [] : sources.flatMap(source => questions(source.graph!).map(q => ({ ...q, source })));
  return <div className="wm-dir-extras">
    {pending.length > 0 && <div className="wm-dir-hits" data-testid="flow-open-questions">
      {pending.slice(0, 2).map(({ source, kind, node }) => {
        const href = nodeLink(kind, { source, node });
        return <Link key={href} className="wm-dir-pending" to={href} state={state} title={node.pending}>
          待确认 · {node.title} <ArrowRightOutlined />
        </Link>;
      })}
      {pending.length > 2 && <span>共 {pending.length} 项</span>}
    </div>}
    {hits.size > 0 && <div className="wm-dir-hits" data-testid="flow-hits">
      {[...hits].map(([href, { kind, match: { node, field, source } }]) => (
        <Link key={href} className={'wm-dir-' + kind} to={href} state={state}>
          {sources.length > 1 && source.card.name + ' · '}{laneLabel[kind]} · {node!.title}
          {field && field !== '名称' && <span>{field === '方法' ? node!.method : field}</span>}
          <ArrowRightOutlined />
        </Link>
      ))}
    </div>}
    {sources.map(source => <ProcessDelivery key={source.card.key} graph={source.graph!}
      version={source.card.name + ' · ' + source.card.caption} showName={sources.length > 1}
      locate={(kind, node) => navigate(nodeLink(kind, { source, node }), { state })} />)}
    {!!linked.length && <AssetLinks title={item.name} focus={{ kind: 'flow', lane: item.kind, sources: linked,
      demo: new URLSearchParams(search).get('demo') === '1' }} />}
  </div>;
}
