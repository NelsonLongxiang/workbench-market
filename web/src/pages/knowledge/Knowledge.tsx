/** 经验库（照产品化原型 3fbfd0b 的 #/knowledge）：从事项里沉淀下来的依据、经验、方法、检查。
 *  数据来自 GET /api/knowledge（#717，只含这个人看得到的，新的在前）。顶上那一句照原型；下面按四类筛（地址带 ?k=），一条一行，点了看详情。
 *  这个实例没接上经验库的来源：中性地说「经验库未接入」；经验库还没同步成过：整页说「还在准备」；最近一轮没同步上：列表照常，上面轻提示可能不是最新的。读不到按状态码说（knowledge-view.ts 的 problemOf）。
 *  条目的编号只用在地址里，不写在页面的字上。 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Alert, Button, Card, Empty, Grid, List, Skeleton, Space, Tag, theme, Typography } from 'antd';
import FilterTiles, { type Tile, type TileTone } from '../../components/FilterTiles';
import { KnowledgeBody } from './KnowledgeItem';
import OwnerChoicesPanel from './OwnerChoicesPanel';
import OwnerLessonsPanel from './OwnerLessonsPanel';
import { AppstoreOutlined, BookOutlined, BulbOutlined, CheckOutlined, CheckSquareOutlined, CompassOutlined, SafetyOutlined } from '@ant-design/icons';
import WmPage from '../../components/WmPage';
import RelTime from '../../components/RelTime';
import { getAuthMe, getKnowledge, getOwnerChoices, getOwnerLessons, getProjectDepts } from '../../api';
import {
  KNOWLEDGE_EMPTY, KNOWLEDGE_INTRO, KNOWLEDGE_KINDS, SOURCE_DEGRADED, SOURCE_NOT_CONNECTED, SOURCE_NOT_READY, asList, emptyKindText, itemsOf, kindLabel, problemOf, statusOf, tabFromQuery,
  type KnowledgeKind, type KnowledgeTab,
} from '../../knowledge-view';
import { asChoiceList } from '../../owner-choices-view';
import { asLessons, inGroup, type Lesson } from '../../owner-lessons-view';

export const KIND_ICON: Record<KnowledgeKind, ReactNode> = { claim: <SafetyOutlined />, kb: <BookOutlined />, skill: <BulbOutlined />, verify: <CheckOutlined /> };
const KIND_COLOR: Record<string, string> = { claim: 'green', kb: 'blue', skill: 'purple', verify: 'cyan' };
export const kindTag = (kind: string) => <Tag color={KIND_COLOR[kind] ?? 'default'} data-testid="kn-item-kind">{kindLabel(kind)}</Tag>;
const TONE_COLOR: Record<string, string | undefined> = { success: 'success', error: 'error', warning: 'warning', default: undefined };
export const statusTag = (status: string | null) => { const s = statusOf(status); return s ? <Tag color={TONE_COLOR[s.tone]} data-testid="kn-item-status">{s.text}</Tag> : null; };

type State = { query: string; phase: 'ok'; data: ReturnType<typeof asList> } | { query: string; phase: 'error'; status: number };
type PageTab = KnowledgeTab | 'choices' | 'lessons';

/** 汇总格每类的一句提示（研究 10.2 R4）：短，一行放得下 */
const KIND_HINT: Record<KnowledgeKind, string> = { claim: '复核过的结论', kb: '拍过板的取舍', skill: '公司的标准做法', verify: '数据规范检查' };
/** 清单一页几条，翻页走接口游标：连上面的汇总格正好一屏左右（属主 2026-12-24 的 OA 规范）。原来一页 50 条，要滚八屏 */
const KN_PAGE_SIZE = 10;
/** 汇总格的色调：紫色没有档位，归中性 */
const TILE_TONE: Record<'success' | 'info' | 'purple', TileTone> = { success: 'success', info: 'info', purple: 'neutral' };

export default function Knowledge() {
  const { token } = theme.useToken();
  // 底色用设计档位（tokens.css）：antd 主题里的 colorSuccessBg 这类在本站是灰的，不合原型的浅底。紫色没有档位，用 antd 的紫色预设
  const tone = { success: ['var(--wm-color-success-bg)', 'var(--wm-color-success)'], info: ['var(--wm-color-info-bg)', 'var(--wm-color-info)'], purple: [token['purple-1'], token['purple-6']] } as const;
  const [q, setQ] = useSearchParams();
  const rawK = q.get('k');
  const own = rawK === 'choices' || rawK === 'lessons' ? rawK : null;
  const tab: KnowledgeTab = tabFromQuery(rawK);
  const pageTab: PageTab = own ?? tab;
  const cursor = q.get('cursor') ?? '';
  const [retry, setRetry] = useState(0);
  const query = String(retry) + ':' + tab + ':' + cursor;
  const [result, setResult] = useState<State | null>(null);
  const s = result?.query === query ? result : null;
  // 「我的选择」计数：只有登录本人能读（200）；未登录/管理口令/旧模拟返回非 200 时不显示该格
  const [choicesCount, setChoicesCount] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    void getOwnerChoices({ limit: 1 }).then((r) => {
      if (!live) return;
      if (r.status === 200) setChoicesCount(asChoiceList(r.body).all_count);
    });
    return () => { live = false; };
  }, []);
  // 「我的经验」只给市场属主本人：不是他就不去读。切到这一页时悄悄重读一遍；删掉、放回来的那一条照应答换上，在路上的旧应答不要了
  const [owner, setOwner] = useState<boolean | null>(null);
  useEffect(() => { let live = true; void getAuthMe().then((m) => { if (live) setOwner(!!m?.authenticated && !!m.roles?.some((r) => r.id === 'owner')); }, () => { if (live) setOwner(false); }); return () => { live = false; }; }, []);
  const [lessons, setLessons] = useState<{ status: number | null; all: readonly Lesson[] }>({ status: null, all: [] });
  const round = useRef(0);
  const readLessons = useCallback(async (): Promise<void> => {
    const n = ++round.current, r = await getOwnerLessons();
    if (n === round.current) setLessons((was) => (r.status === 200 ? { status: 200, all: asLessons(r.body) } : was.status === 200 ? was : { status: r.status, all: [] }));
  }, []);
  const putLesson = useCallback((x: Lesson) => { round.current += 1; setLessons((was) => ({ ...was, all: was.all.map((y) => (y.id === x.id ? x : y)) })); }, []);
  useEffect(() => { if (owner && (own === 'lessons' || !round.current)) void readLessons(); }, [owner, own, readLessons]);

  const go = (category: PageTab, key?: string | null) => {
    setQ({ ...(category === 'all' ? {} : { k: category }), ...(key ? { cursor: key } : {}) });
  };
  useEffect(() => {
    let active = true;
    void getKnowledge({ kind: tab === 'all' ? undefined : tab, cursor, limit: KN_PAGE_SIZE }).then((r) => {
      if (active) setResult(r.status === 200 ? { query, phase: 'ok', data: asList(r.body) } : { query, phase: 'error', status: r.status });
    });
    return () => { active = false; };
  }, [query, tab, cursor]);
  // 「项目对应的领域」的入口：只给读得了那张表的人（接口回 200 的，管理层和属主），别人连入口都没有
  // 宽屏（≥ lg）左边清单、右边看全文和依据（研究 10.2 R4，属主 12-20「按你建议」）；选中的写进地址的 ?item=。
  // 打开一条没有副作用，所以没选时默认第一条；换类别、翻页时地址重写，选中跟着回到那一页的第一条
  const wide = !!Grid.useBreakpoint().lg;
  const firstKey = s?.phase === 'ok' ? itemsOf(s.data.items, tab)[0]?.key : undefined;
  const sel = wide ? (q.get('item') || firstKey || null) : null;
  const selectedChoice = q.get('choice') || null, selectedLesson = q.get('lesson') || null;
  const pick = useCallback((key: string) => setQ((prev) => { const next = new URLSearchParams(prev); next.set('item', key); return next; }, { replace: true }), [setQ]);
  // 自己换了一条、翻了页，就不再是从哪条经验点过来的那一次
  const pickChoice = useCallback((id: string | null) => setQ({ k: 'choices', ...(id ? { choice: id } : {}) }, { replace: true }), [setQ]);
  const pickLesson = useCallback((id: string) => setQ({ k: 'lessons', lesson: id }, { replace: true }), [setQ]);
  // 标题仍是链接：两栏时直接点只选中不跳走，按住 Ctrl、⌘ 或中键照样新开一页
  const plainClick = (e: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; preventDefault: () => void }) => {
    if (wide && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) e.preventDefault();
  };
  const [canProjects, setCanProjects] = useState(false);
  useEffect(() => { let live = true; void getProjectDepts().then((r) => { if (live) setCanProjects(r.status === 200); }); return () => { live = false; }; }, []);

  const choicesTile: Tile | null = choicesCount !== null ? {
    key: 'choices',
    icon: <CheckSquareOutlined />,
    tone: 'info',
    count: choicesCount,
    label: '我的选择',
    hint: '每次选定与拍板',
  } : null;
  const mine: Tile[] = [...(choicesTile ? [choicesTile] : []), ...(lessons.status === 200 ? [{ key: 'lessons', icon: <CompassOutlined />, tone: 'success' as const, count: inGroup(lessons.all, 'use').length, label: '我的经验', hint: '从我的选择总结' }] : [])];

  const kinds = <List size="small" dataSource={KNOWLEDGE_KINDS} rowKey="key" renderItem={(k) => (
    <List.Item data-testid="kn-kind" data-kind={k.key}>
      <List.Item.Meta
        avatar={<span aria-hidden="true" style={{ display: 'inline-grid', placeItems: 'center', width: token.controlHeight, height: token.controlHeight, borderRadius: token.borderRadius, background: tone[k.tone][0], color: tone[k.tone][1] }}>{KIND_ICON[k.key]}</span>}
        title={k.label}
        description={k.meaning} />
    </List.Item>
  )} />;

  const hasKnowledgeItems = s?.phase === 'ok' && s.data.source !== 'not_connected' && s.data.source !== 'not_ready' && s.data.counts.all > 0;
  const fullWidth = own !== null || hasKnowledgeItems;

  const buildTiles = (): Tile[] => {
    if (hasKnowledgeItems && s?.phase === 'ok') {
      const { counts } = s.data;
      return [
        { key: 'all', icon: <AppstoreOutlined />, tone: 'neutral', count: counts.all, label: '全部', hint: '各类都在' },
        ...KNOWLEDGE_KINDS.map((k) => ({ key: k.key, icon: KIND_ICON[k.key], tone: TILE_TONE[k.tone], count: counts[k.key], label: k.label, hint: KIND_HINT[k.key] })),
        ...mine,
      ];
    }
    if (mine.length > 0) {
      return [
        { key: 'all', icon: <AppstoreOutlined />, tone: 'neutral', count: 0, label: '经验库', hint: '沉淀下来的四类' },
        ...mine,
      ];
    }
    return [];
  };

  let body: ReactNode;
  if (own) {
    const tiles = buildTiles();
    body = (
      <Space direction="vertical" size={16} className="wm-w-full">
        {tiles.length > 0 && (
          <div className="wm-kn-tiles"><FilterTiles testid="kn-tabs" label="按类看" value={own} onChange={(k) => go(k === own ? 'all' : k as PageTab)} tiles={tiles} /></div>
        )}
        {own === 'choices'
          ? <OwnerChoicesPanel selectedId={selectedChoice} onSelect={pickChoice} onCountChange={setChoicesCount} from={selectedLesson} />
          : <OwnerLessonsPanel status={owner === false ? 403 : lessons.status} all={lessons.all} selectedId={selectedLesson} onSelect={pickLesson} onChange={putLesson} onRetry={() => void readLessons()} />}
      </Space>
    );
  } else if (!s) {
    body = <Card data-testid="kn-loading"><Skeleton active paragraph={{ rows: 5 }} /></Card>;
  } else if (s.phase === 'error') {
    const p = problemOf(s.status, 'list')!;
    const action = cursor && (s.status === 400 || s.status === 409) ? <Button size="small" onClick={() => go(tab)}>回到第一页</Button>
      : p.retry ? <Button size="small" onClick={() => setRetry((n) => n + 1)}>再试一次</Button> : undefined;
    body = <Alert type={p.retry ? 'warning' : 'info'} showIcon data-testid="kn-problem" message={p.text} action={action} />;
  } else if (!hasKnowledgeItems) {
    const emptyCard = s.data.source === 'not_connected'
      ? <Card data-testid="kn-not-connected"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={SOURCE_NOT_CONNECTED} />{kinds}</Card>
      : s.data.source === 'not_ready'
        ? <Card data-testid="kn-not-ready"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={SOURCE_NOT_READY} />{kinds}</Card>
        : <Card data-testid="kn-empty"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={KNOWLEDGE_EMPTY} />{kinds}</Card>;
    const tiles = buildTiles();
    body = tiles.length > 0
      ? <Space direction="vertical" size={16} className="wm-w-full">
          <div className="wm-kn-tiles"><FilterTiles testid="kn-tabs" label="按类看" value="all" onChange={(k) => go(k as PageTab)} tiles={tiles} /></div>
          {emptyCard}
        </Space>
      : emptyCard;
  } else {
    const { counts, offset, previousCursor, nextCursor, items, source } = s.data;
    const shown = itemsOf(items, tab);
    const tiles = buildTiles();
    const list = shown.length === 0
      ? <Card data-testid="kn-kind-empty"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={cursor ? '这页没有更多条目。' : emptyKindText(tab)} /></Card>
      : <Card size="small" className="wm-kn-list" data-testid="kn-list"><List dataSource={shown} rowKey="key" renderItem={(x) => (
        <List.Item data-testid="kn-item" data-key={x.key} aria-current={sel === x.key ? 'true' : undefined}
          className={wide ? (sel === x.key ? 'wm-wi-row on' : 'wm-wi-row') : undefined} onClick={wide ? () => pick(x.key) : undefined}>
          <List.Item.Meta
            title={<Link to={`/knowledge/${encodeURIComponent(x.key)}`} onClick={plainClick} className="wm-tap" data-testid="kn-item-title">{x.title}</Link>}
            description={<Space direction="vertical" size={2} className="wm-w-full">
              {/* 宽屏右边就是全文，左边不再放摘要：一条两行，一屏多看几条 */}
              {!wide && x.summary && <Typography.Paragraph type="secondary" className="wm-mb-0 wm-clamp-2" data-testid="kn-item-summary">{x.summary}</Typography.Paragraph>}
              <Space size={8} wrap className="wm-caption">
                {/* 筛到一类以后，每行都是这一类，不再写；「还没定」在详情里写 */}
                {tab === 'all' && kindTag(x.kind)}{x.status !== 'open' && statusTag(x.status)}
                {x.decided_by_name && <Typography.Text type="secondary" className="wm-caption" data-testid="kn-item-decider">拍板：{x.decided_by_name}</Typography.Text>}
                {x.scope_label && <Typography.Text type="secondary" className="wm-caption" data-testid="kn-item-scope">{x.scope_label}</Typography.Text>}
                {!wide && x.tags.slice(0, 3).map((t) => <Tag key={t} bordered={false}>{t}</Tag>)}
                <RelTime value={x.updated || x.created} />
              </Space>
            </Space>} />
        </List.Item>
      )} /></Card>;
    const pager = (cursor || nextCursor) && <Space wrap data-testid="kn-pagination">
      <Typography.Text type="secondary" aria-live="polite">{shown.length ? '显示第 ' + (offset + 1) + '–' + (offset + shown.length) + ' 条，共 ' + counts[tab] + ' 条' : '共 ' + counts[tab] + ' 条'}</Typography.Text>
      <Button disabled={!cursor} onClick={() => go(tab, previousCursor)}>上一页</Button>
      <Button disabled={!nextCursor} onClick={() => go(tab, nextCursor)}>下一页</Button>
    </Space>;
    const column = <Space direction="vertical" size={16} className="wm-w-full">{list}{pager}</Space>;
    body = <Space direction="vertical" size={16} className="wm-w-full">
      {source === 'degraded' && <Alert type="info" showIcon data-testid="kn-degraded" message={SOURCE_DEGRADED} />}
      <div className="wm-kn-tiles"><FilterTiles testid="kn-tabs" label="按类看" value={pageTab} onChange={(k) => go(k === pageTab && k !== 'all' ? 'all' : k as PageTab)} tiles={tiles} /></div>
      {wide && shown.length > 0 && sel
        ? <div className="wm-one wm-wi" data-testid="kn-workspace">
          <div className="wm-wi-list">{column}</div>
          <section className="wm-one-detail wm-wi-detail" aria-label="这一条" data-testid="kn-panel">
            <KnowledgeBody key={sel} itemKey={sel} panel frame={({ content }) => <>
              <div className="wm-kn-panel-head"><Link to={`/knowledge/${encodeURIComponent(sel)}`} className="wm-tap" data-testid="kn-panel-open">打开整页 →</Link></div>
              {content}
            </>} />
          </section>
        </div>
        : <div className="wm-reading">{column}</div>}
    </Space>;
  }

  return <WmPage extra={canProjects ? <Link to="/knowledge/projects" data-testid="kn-projects-link"><Button type="text" size="small">项目对应的领域</Button></Link> : undefined}>
    <Typography.Paragraph className="wm-page-intro wm-reading" data-testid="kn-intro">{KNOWLEDGE_INTRO}</Typography.Paragraph>
    {/* 有内容、看「我的选择」「我的经验」时宽屏两栏铺满；读取中、出错、没接上这些状态照旧放在阅读宽度里 */}
    {fullWidth ? body : <div className="wm-reading">{body}</div>}
  </WmPage>;
}
