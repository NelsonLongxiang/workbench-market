/** 经验库的一条（/knowledge/:key）：GET /api/knowledge/:key（#717）给 { item, body（markdown）, evidence?（只有依据有） }。
 *  看不到的和不存在的同一个 404，一律写「没有这一条」；503 是暂时读不到，不当成空。条目编号只在地址里。
 *  正文用 react-markdown，原始 HTML 整段丢掉（skipHtml，既不执行也不当字显示）；依据的原文出处只认 http / https 的链接，在新标签页打开。 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import Markdown from 'react-markdown';
import { Alert, Button, Card, Empty, List, Skeleton, Space, Tag, Typography } from 'antd';
import WmPage from '../../components/WmPage';
import RelTime from '../../components/RelTime';
import { getKnowledgeItem } from '../../api';
import { asItem, problemOf, safeUrl, stanceLabel, type KnowledgeEvidence, type KnowledgeItem as Item } from '../../knowledge-view';
import { kindTag, statusTag } from './Knowledge';

type State = { phase: 'loading' } | { phase: 'ok'; item: Item; body: string; evidence: KnowledgeEvidence[] } | { phase: 'error'; status: number };

const asEvidence = (v: unknown): KnowledgeEvidence[] => (Array.isArray(v) ? v.filter((e): e is KnowledgeEvidence => !!e && typeof e === 'object' && typeof (e as KnowledgeEvidence).quote === 'string') : []);

/** 一条经验的内容：整页（/knowledge/:key）和经验库右栏的面板共用（研究 10.2 R4）。外框由 frame 给：整页套 WmPage，面板套一行「打开整页」。
 *  面板里不出「回经验库」（清单就在左边）；换一条由调用方用 key 重新挂载 */
export function KnowledgeBody({ itemKey, panel = false, frame }: {
  itemKey: string;
  panel?: boolean;
  frame: (p: { phase: State['phase']; title: string | undefined; content: ReactNode }) => ReactNode;
}) {
  const [s, setS] = useState<State>({ phase: 'loading' });
  const load = useCallback(async () => {
    setS({ phase: 'loading' });
    const r = await getKnowledgeItem(itemKey);
    const b = (r.body && typeof r.body === 'object' ? r.body : {}) as { item?: unknown; body?: unknown; evidence?: unknown };
    const item = r.status === 200 ? asItem(b.item) : null;
    setS(item ? { phase: 'ok', item, body: typeof b.body === 'string' ? b.body : '', evidence: asEvidence(b.evidence) } : { phase: 'error', status: r.status === 200 ? 500 : r.status });
  }, [itemKey]);
  useEffect(() => { void load(); }, [load]);

  let content: ReactNode;
  if (s.phase === 'loading') content = <Card data-testid="kn-detail-loading"><Skeleton active paragraph={{ rows: 8 }} /></Card>;
  else if (s.phase === 'error') {
    const p = problemOf(s.status, 'detail')!;
    content = <div data-testid="kn-detail-problem">
      {s.status === 404
        ? <Card><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={p.text}>{!panel && <Link to="/knowledge"><Button>回经验库</Button></Link>}</Empty></Card>
        : <Alert type={p.retry ? 'warning' : 'info'} showIcon message={p.text} action={p.retry ? <Button size="small" onClick={() => void load()}>再试一次</Button> : undefined} />}
    </div>;
  } else {
    const { item, body, evidence } = s;
    content = <div data-testid="kn-detail">
      <Space direction="vertical" size={16} className="wm-w-full">
        <Card>
          <Space size={8} wrap>{kindTag(item.kind)}{statusTag(item.status)}{item.tags.map((t) => <Tag key={t} bordered={false}>{t}</Tag>)}</Space>
          <Typography.Title level={4} className="wm-mt-3" data-testid="kn-detail-title">{item.title}</Typography.Title>
          <Space size={12} wrap className="wm-caption">
            {item.decided_by_name && <Typography.Text type="secondary" className="wm-caption" data-testid="kn-detail-decider">拍板：{item.decided_by_name}</Typography.Text>}
            {item.scope_label && <Typography.Text type="secondary" className="wm-caption" data-testid="kn-detail-scope">谁能看：{item.scope_label}</Typography.Text>}
            <Typography.Text type="secondary" className="wm-caption">更新于 <RelTime value={item.updated || item.created} /></Typography.Text>
          </Space>
          {body
            ? <div className="wm-kn-body" data-testid="kn-detail-body"><Markdown skipHtml>{body}</Markdown></div>
            : item.summary ? <Typography.Paragraph className="wm-mt-3" data-testid="kn-detail-body">{item.summary}</Typography.Paragraph> : null}
        </Card>
        {evidence.length > 0 && <Card size="small" title={`依据的原文 ${evidence.length}`} data-testid="kn-evidence">
          <List dataSource={evidence} renderItem={(e, i) => {
            const url = safeUrl(e.source?.url);
            return <List.Item key={i} data-testid="kn-evidence-row">
              <Space direction="vertical" size={4} className="wm-w-full">
                <Space size={8}>{stanceLabel(e.stance) && <Tag color={e.stance === 'refutes' ? 'error' : 'success'}>{stanceLabel(e.stance)}</Tag>}
                  {e.source?.title && (url ? <a href={url} target="_blank" rel="noopener noreferrer" className="wm-tap">{e.source.title}</a> : <Typography.Text type="secondary">{e.source.title}</Typography.Text>)}</Space>
                <blockquote className="wm-kn-quote">{e.quote}</blockquote>
                {e.note && <Typography.Text type="secondary">{e.note}</Typography.Text>}
              </Space>
            </List.Item>;
          }} />
        </Card>}
        {!panel && <Link to="/knowledge" className="wm-tap" data-testid="kn-back">← 回经验库</Link>}
      </Space>
    </div>;
  }
  return <>{frame({ phase: s.phase, title: s.phase === 'ok' ? s.item.title : undefined, content })}</>;
}

export default function KnowledgeItem() {
  const { key = '' } = useParams();
  return <KnowledgeBody key={key} itemKey={key} frame={({ phase, title, content }) => (
    <WmPage trail={[{ title: phase === 'loading' ? '…' : title ?? '一条经验' }]}><div className="wm-reading">{content}</div></WmPage>
  )} />;
}
