import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Alert, Button, Empty, Pagination, Skeleton } from 'antd';
import { AimOutlined, ApartmentOutlined, ArrowRightOutlined, InboxOutlined, LinkOutlined, RightOutlined } from '@ant-design/icons';
import { api } from '../../api';
import type { SopDefinition } from '../../types';
import { NO_DESCRIPTION, type MarketCard } from '../../market-view';
import { flowDirectory, findFlows, flowLink, type FlowKind, type Listing } from '../../process-directory';
import ProcessTerms from '../sop/ProcessTerms';
import './process-directory.css';

interface Props {
  cards: MarketCard[];
  query: string;
  view: string | null;
  switchView: (view: FlowKind) => void;
  page: number;
  turn: (page: number) => void;
  filters: ReactNode;
  empty: string;
  retry: () => void;
}

const labels = { business: '业务流程', work: '工作流程' };
const kinds: FlowKind[] = ['business', 'work'];
const pageSize = 6;

/** 目录只读取通过上架与显示筛选的同版定义。限制请求并发，换页签或切换身份时丢弃旧结果。 */
function useDirectory(cards: MarketCard[]) {
  const [loaded, setLoaded] = useState<{ cards: MarketCard[]; entries: Map<string, Listing> }>();
  useEffect(() => {
    const controller = new AbortController();
    const defs = new Map<string, SopDefinition>();
    let cursor = 0;
    async function next() {
      while (cursor < cards.length && !controller.signal.aborted) {
        const card = cards[cursor++];
        if (!card.sop) continue;
        try {
          const { slug, version } = card.sop;
          const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(25000)]);
          defs.set(card.key, await api.getSopDefinition(slug, version, !!card.processMap, signal));
        } catch {
          // 单独显示读取失败的工作流程，其余定义可继续查阅。
        }
      }
    }
    void Promise.all(Array.from({ length: Math.min(3, cards.length) }, next)).then(() => {
      if (!controller.signal.aborted) setLoaded({ cards, entries: flowDirectory(cards, defs) });
    });
    return () => controller.abort();
  }, [cards]);
  return loaded?.cards === cards ? loaded.entries : undefined;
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
  const match = matches.get(item.id);
  const hit = from?.kind === 'work' && match?.source.card.key !== from.id ? undefined : match?.node;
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

export default function ProcessDirectory({ cards, query, view, switchView, page, turn, filters, empty, retry }: Props) {
  const entries = useDirectory(cards);
  const result = useMemo(() => entries && findFlows(entries, query), [entries, query]);
  if (!entries || !result) return <Skeleton active paragraph={{ rows: 4 }} />;
  const mode: FlowKind = view === 'business' || view === 'work' ? view : result.business.length ? 'business' : 'work';
  const business = mode === 'business';
  const list = result[mode], relatedLabel = business ? '支撑该业务的工作流程' : '关联的业务流程';
  const loose = result.work.filter(item => !item.related.length && !item.unavailable);
  const unavailable = [...entries.values()].filter(e => e.unavailable).length;
  const current = Math.min(page, Math.max(1, Math.ceil(list.length / pageSize)));
  const subtitle = !cards.length ? empty : query.trim() ? '没找到匹配的' + labels[mode]
    : '暂未登记业务流程，可以切换到工作流程查看步骤。';
  return <section className="wm-dir" data-testid="flow-directory" aria-label="流程目录">
    <div className="wm-dir-toolbar">
      <div role="group" aria-label="切换流程视角" className="wm-dir-switch">
        {kinds.map(kind => <button type="button" key={kind} className={'wm-dir-' + kind}
          data-testid={'flow-view-' + kind} aria-pressed={mode === kind} onClick={() => switchView(kind)}>
          {labels[kind]} <span>{result[kind].length}</span>
        </button>)}
      </div>
      <div className="wm-dir-options">{filters}<ProcessTerms /></div>
    </div>
    {unavailable > 0 && <Alert type="warning" showIcon message={`${unavailable} 项流程的定义或关联暂不可用，仍可查看其余流程。`}
      action={<Button size="small" onClick={retry}>重新读取</Button>} />}
    {list.length > 0 ? <>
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
      </section>)}
    </> : subtitle && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={subtitle} />}
    {business && loose.length > 0 && <div className="wm-dir-loose">
      <span>{loose.length} 项工作流程暂未关联业务</span>
      <Button type="link" onClick={() => switchView('work')}>查看工作流程 <ArrowRightOutlined /></Button>
    </div>}
    {list.length > pageSize && <div className="wm-mkt-pager" data-testid="mkt-pager">
      <Pagination current={current} pageSize={pageSize} total={list.length} showSizeChanger={false} onChange={turn} />
    </div>}
  </section>;
}
