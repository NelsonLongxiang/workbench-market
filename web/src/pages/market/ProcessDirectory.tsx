import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Alert, Button, Empty, Pagination, Skeleton } from 'antd';
import { AimOutlined, ApartmentOutlined, ArrowRightOutlined, InboxOutlined, LinkOutlined, RightOutlined } from '@ant-design/icons';
import { api } from '../../api';
import type { SopDefinition } from '../../types';
import { NO_DESCRIPTION, type MarketCard } from '../../market-view';
import { flowDirectory, findFlows, flowHit, flowLink, flowQuestions, nodeLink, type createDirectoryCache, type FlowKind, type Listing } from '../../process-directory';
import { FlowExtras, MethodFilter, MethodMenu, laneLabel } from './FlowReferences';
import ProcessTerms from '../sop/ProcessTerms';
import './process-directory.css';

interface Props {
  cards: MarketCard[];
  cache: ReturnType<typeof createDirectoryCache>;
  query: string;
  view: string | null;
  switchView: (view: FlowKind | 'pending') => void;
  page: number;
  turn: (page: number) => void;
  filters: ReactNode;
  empty: string;
  retry: () => void;
}

const labels = { business: '业务流程', work: '工作流程' };
const kinds: FlowKind[] = ['business', 'work'];
const pageSize = 6;

/** 优先读有图的规程。只把已返回的项目交给目录归组，未返回不等于没有关联或读取失败。 */
function useDirectory(cards: MarketCard[], cache: Props['cache']) {
  const [loaded, setLoaded] = useState<{ cards: MarketCard[]; entries: Map<string, Listing>; pending: number; waitingForMap: boolean }>();
  useEffect(() => {
    const controller = new AbortController();
    const defs = new Map<string, SopDefinition>();
    const queue = cards.filter(card => {
      const saved = cache.get(card);
      if (saved) defs.set(card.key, saved);
      return !saved;
    }).sort((a, b) => Number(!!b.processMap) - Number(!!a.processMap));
    const pending = new Set(queue);
    let timer: number | undefined;
    // 快速连续返回的定义一起更新。慢项仍在等待时，其他流程已能搜索、打开。
    function publish() {
      timer = undefined;
      if (controller.signal.aborted) return;
      const ready = cards.filter(card => !pending.has(card));
      setLoaded({ cards, entries: flowDirectory(ready, defs), pending: pending.size,
        waitingForMap: cards.some(card => card.processMap && pending.has(card)) });
    }
    let cursor = 0;
    async function next() {
      while (cursor < queue.length && !controller.signal.aborted) {
        const card = queue[cursor++];
        try {
          if (!card.sop) continue;
          const { slug, version } = card.sop;
          const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(25000)]);
          const definition = await api.getSopDefinition(slug, version, !!card.processMap, signal);
          if (!signal.aborted) {
            defs.set(card.key, definition);
            cache.save(card, definition);
          }
        } catch {
          // 单独显示读取失败的工作流程，其余定义可继续查阅。
        } finally {
          pending.delete(card);
          if (!controller.signal.aborted && pending.size && timer === undefined) timer = window.setTimeout(publish, 80);
        }
      }
    }
    if (defs.size && queue.length) publish();
    void Promise.all(Array.from({ length: Math.min(3, queue.length) }, next)).then(() => {
      window.clearTimeout(timer);
      publish();
    });
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [cards, cache]);
  return loaded?.cards === cards ? loaded : undefined;
}

function meta(item: Listing) {
  const { sources, area, kind } = item;
  const first = sources[0];
  const stats = sources.length > 1 ? sources.length + ' 套工作流程'
    : first.nodes.length ? first.nodes.length + (kind === 'business' ? ' 个业务环节' : ' 个工作步骤') : '';
  return [area, kind === 'work' && first.card.caption, stats].filter(Boolean).join(' · ');
}

function FlowLink({ item, matches, from }: {
  item: Listing;
  matches: ReturnType<typeof findFlows>['matches'];
  from?: Listing;
}) {
  const peer = !!from;
  const location = useLocation();
  const business = item.kind === 'business';
  const hit = flowHit(item, matches, from)?.node;
  const summary = meta(item);
  return <Link className={`wm-dir-link wm-dir-${item.kind} ${peer ? 'wm-dir-peer' : 'wm-dir-main'}`}
    to={flowLink(item, matches, from)} state={{ flowDirectory: location.search }}
    data-testid={peer ? 'flow-peer' : 'mkt-card'} data-kind="流程" data-flow-kind={item.kind}
    aria-label={`查看${labels[item.kind]}，${item.name}`}>
    <span className="wm-dir-head">
      <span className="wm-dir-icon">{business ? <AimOutlined /> : <ApartmentOutlined />}</span>
      <span className="wm-dir-copy">
        <b>{item.name}</b>
        {summary && <span>{summary}</span>}
        {hit && <span className="wm-dir-hit">{business ? '匹配环节' : '匹配步骤'} · {hit.title}</span>}
      </span>
      {peer && <RightOutlined />}
    </span>
    {!peer && <>
      <span className="wm-dir-goal">{item.goal || NO_DESCRIPTION}</span>
      <span className="wm-dir-foot">
        {item.output && <span><InboxOutlined /> {item.output}</span>}
        <strong data-testid="mkt-process">{business ? '看流程' : '看步骤'} <ArrowRightOutlined /></strong>
      </span>
    </>}
  </Link>;
}

export default function ProcessDirectory(props: Props) {
  const loaded = useDirectory(props.cards, props.cache);
  return <MethodFilter>{method => loaded ? <DirectoryResults {...props} loaded={loaded} method={method} />
    : <Skeleton active paragraph={{ rows: 4 }} />}</MethodFilter>;
}

function DirectoryResults({ loaded, method, cards, query, view, switchView, page, turn, filters, empty, retry }: Props & {
  loaded: NonNullable<ReturnType<typeof useDirectory>>; method?: string;
}) {
  const { entries } = loaded;
  const { search } = useLocation();
  const result = useMemo(() => findFlows(entries, query, method), [entries, query, method]);
  const pending = useMemo(() => {
    const questions = flowQuestions(entries);
    if (!method && !query.trim()) return questions;
    const nodes = new Set([...result.matches.values()].flat().map(m => m.node));
    const sources = new Set([...result.matches].flatMap(([id, hits]) => hits.some(h => !h.node)
      ? entries.get(id)!.sources.map(s => s.card.key) : []));
    return questions.filter(q => nodes.has(q.node) || sources.has(q.source.card.key));
  }, [entries, result, query, method]);
  const directWork = method && result.work.length && !result.business.some(e => result.matches.has(e.id));
  const mode: FlowKind = view === 'business' || view === 'work' ? view
    : !directWork && (result.business.length || loaded.waitingForMap) ? 'business' : 'work';
  const business = mode === 'business';
  const asking = view === 'pending';
  const list = result[mode], relatedLabel = business ? '支撑该业务的工作流程' : '关联的业务流程';
  const loose = result.work.filter(item => !item.related.length && !item.unavailable);
  const unavailable = [...entries.values()].filter(e => e.unavailable).length;
  const total = asking ? pending.length : list.length;
  const current = Math.min(page, Math.max(1, Math.ceil(total / pageSize)));
  const subtitle = loaded.pending ? '' : !cards.length ? empty
    : asking ? '当前范围内没有标注待确认的事项。'
    : method && !result.matches.size ? '当前可见流程中没有匹配的引用。'
    : query.trim() || method ? '没找到匹配的' + labels[mode]
    : '暂未登记业务流程，可以切换到工作流程查看步骤。';
  return <section className="wm-dir" data-testid="flow-directory" aria-label="流程目录">
    <div className="wm-dir-toolbar">
      <div role="group" aria-label="切换流程视角" className="wm-dir-switch">
        {kinds.map(kind => <button type="button" key={kind} className={'wm-dir-' + kind}
          data-testid={'flow-view-' + kind} aria-pressed={!asking && mode === kind} onClick={() => switchView(kind)}>
          {labels[kind]} <span>{result[kind].length}</span>
        </button>)}
        <button type="button" className="wm-dir-pending" data-testid="flow-view-pending"
          aria-pressed={asking} onClick={() => switchView('pending')}>待确认 <span>{pending.length}</span></button>
      </div>
      <div className="wm-dir-options">{!method && <MethodMenu entries={entries} />}{filters}<ProcessTerms /></div>
    </div>
    {loaded.pending > 0 && <div className="wm-mkt-loading" role="status">还有 {loaded.pending} 项流程正在读取…</div>}
    {unavailable > 0 && <Alert type="warning" showIcon message={`${unavailable} 项流程的定义或关联暂不可用，仍可查看其余流程。`}
      action={<Button size="small" onClick={retry}>重新读取</Button>} />}
    {asking && total > 0 ? <div className="wm-dir-questions" data-testid="flow-questions">
      {pending.slice((current - 1) * pageSize, current * pageSize).map(({ kind, source, node }) => {
        const href = nodeLink(kind, { source, node });
        return <Link className={'wm-dir-question wm-dir-' + kind} key={href} to={href} state={{ flowDirectory: search }}>
          <span>{laneLabel[kind]} · {node.title}</span>
          <b>{node.pending}</b>
          <span>{[source.card.name, source.card.caption, node.owner && '负责 · ' + node.owner].filter(Boolean).join(' · ')}</span>
          <ArrowRightOutlined />
        </Link>;
      })}
    </div> : !asking && list.length > 0 ? <>
      <div className="wm-dir-labels">
        <span>{business ? <AimOutlined /> : <ApartmentOutlined />} {business ? '业务目标与交付物' : '工作任务与结果'}</span>
        <span><LinkOutlined /> {relatedLabel}</span>
      </div>
      {list.slice((current - 1) * pageSize, current * pageSize).map(item => <section className="wm-dir-card" key={item.id} aria-label={item.name}>
        <FlowLink item={item} matches={result.matches} />
        <div className="wm-dir-related">
          <span className="wm-dir-narrow">{relatedLabel}</span>
          {item.related.length > 0 ? <>
            <span className="wm-dir-joint"><LinkOutlined /></span>
            {item.related.map(id => <FlowLink key={id} item={entries.get(id)!} matches={result.matches} from={item} />)}
          </> : <span className="wm-dir-plain">{item.unavailable ? '关联暂不可用' : '暂未关联业务流程'}</span>}
        </div>
        <FlowExtras item={item} entries={entries} matches={result.matches} />
      </section>)}
    </> : subtitle && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={subtitle} />}
    {!asking && business && loose.length > 0 && <div className="wm-dir-loose">
      <span>{loose.length} 项工作流程暂未关联业务</span>
      <Button type="link" onClick={() => switchView('work')}>查看工作流程 <ArrowRightOutlined /></Button>
    </div>}
    {total > pageSize && <div className="wm-mkt-pager" data-testid="mkt-pager">
      <Pagination current={current} pageSize={pageSize} total={total} showSizeChanger={false} onChange={turn} />
    </div>}
  </section>;
}
