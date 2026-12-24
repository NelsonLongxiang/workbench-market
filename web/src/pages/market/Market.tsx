/**
 * 工作台市场（照产品化原型 3fbfd0b 的 #/market）：一个入口里按「工作台 / 流程 / 技能 / 连接器」分类浏览，卡片三列；「全部」里一类一段。
 * 原来分散的三处并进来：工作台、/sops 的已发布流程、技能；「连接器」（MCP 上游）只给管理员。原型里的「质量评级」没有数据来源，不出现。
 * 卡片点了照原型直接「打开」；工作台卡片右下「打开 →」旁边另有一个次要的「详情」入口，去 /market/wb/:id（右上角是原型里质量评级那一格，不放东西）。
 * 技能卡片的「查看」去这个技能自己的页面 /market/skill/<标识>（名字、说明、历次版本）；上一版的「技能市场」总表 /skills 2026-11-14 删了，旧链接跳到「技能」分类。
 * 管理（只对管理员露出）：工作台的登记、停用、删除、检测在 /market/manage（原来的表格）；流程的发布、停用、绑定在 /sops。
 * 判断逻辑在 web/src/market-view.ts（有单测）。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import './market.css';
import { Alert, Button, Checkbox, Dropdown, Empty, Skeleton, Space } from 'antd';
import { DownOutlined } from '@ant-design/icons';
import RelTime from '../../components/RelTime';
import WmPage from '../../components/WmPage';
import { getMarketConnectors, getMarketRunningSops, getMarketSettings, getMarketSkills, getMarketSops, getMarketWorkbenches, listBenchViewNames } from '../../api';
import { adminActive, subscribeAdminToken } from '../../admin-token';
import { isPatrolOff } from '../../bench-link-view';
import FoundViews from './FoundViews';
import { MissingDescriptionCard } from './MissingDescription';
import { NO_DESCRIPTION, extraTags, shouldWarnMissingDescription, cardsOf, connectorCards, directoryCards, emptyText, filterCards, findViews, needsDescription, runningBySlug, searchEmptyText, sectionsOf, skillCards, sopCards, sourceProblem, tabFromQuery, tabsFor, viewIndexOf, workbenchCards } from '../../market-view';
import type { MarketCard, MarketKind, MarketSection, MarketTab, SourceResult, ViewIndex } from '../../market-view';

type Sources = { wb: SourceResult | null; sop: SourceResult | null; skill: SourceResult | null; running: SourceResult | null; conn: SourceResult | null; settings: SourceResult | null };
const NONE: Sources = { wb: null, sop: null, skill: null, running: null, conn: null, settings: null };
const ok = (r: SourceResult | null) => !!r && r.status >= 200 && r.status < 300;

/** 详情入口：只有工作台有详情页（/market/wb/:id）。放在卡片外面一层，免得链接套链接 */
const detailHref = (c: MarketCard): string | null => (c.kind === '工作台' && c.key.startsWith('wb-') ? `/market/wb/${c.key.slice(3)}` : null);

function Card({ c }: { c: MarketCard }) {
  const detail = detailHref(c);
  const tags = extraTags(c);
  return (
    <div className="wm-mkt-cell">
    <Link to={c.href} className="wm-mkt-card" data-testid="mkt-card" data-kind={c.kind}>
      <div className="wm-mkt-card-head">
        <span className={c.initial ? 'wm-mkt-ic wm-mkt-ic-initial' : 'wm-mkt-ic'} aria-hidden>{c.icon}</span>
        <span className="wm-mkt-name-box">
          <b className="wm-mkt-name" title={c.name}>{c.name}</b>
          {c.caption && <span className="wm-mkt-caption">{c.caption}</span>}
        </span>
      </div>
      {shouldWarnMissingDescription(c)
        ? <MissingDescriptionCard />
        : needsDescription(c)
          ? <div className="wm-mkt-desc wm-mkt-desc-none">{NO_DESCRIPTION}</div>
          : <div className="wm-mkt-desc">{c.description}</div>}
      {tags.length > 0 && <div className="wm-mkt-tags">{tags.map((t) => <span key={t} className="wm-mkt-tag">{t}</span>)}</div>}
      <div className="wm-mkt-foot">
        <span className="wm-mkt-usage">{c.usage}{c.checkedAt && <> · <RelTime value={c.checkedAt} suffix={c.checkedSuffix} /></>}</span>
        <span className="wm-mkt-go">{c.action} →</span>
      </div>
    </Link>
    {detail && <Link to={detail} className="wm-mkt-detail" aria-label={`${c.name}的详情`} data-testid="mkt-detail">详情</Link>}
    </div>
  );
}

const Cards = ({ list }: { list: MarketCard[] }) => <div className="wm-mkt-grid">{list.map((c) => <Card key={c.key} c={c} />)}</div>;

/** 「全部」里的一段。没列全的写还有几个，点了到那一类的页签，从头看起 */
function Section({ s, onMore }: { s: MarketSection; onMore: () => void }) {
  const rest = s.total - s.cards.length;
  return (
    <section className="wm-mkt-sec" aria-label={s.kind} data-testid="mkt-section" data-kind={s.kind}>
      <div className="wm-sec-h"><h3>{s.kind}</h3><span className="wm-sec-n">{s.total}</span></div>
      <Cards list={s.cards} />
      {rest > 0 && <Link to={`/market?k=${s.kind}`} className="wm-more-link" data-testid="mkt-more" onClick={onMore}>还有 {rest} 个{s.kind}，看全部 →</Link>}
    </section>
  );
}

export default function Market() {
  const [params, setParams] = useSearchParams();
  const [admin, setAdmin] = useState(adminActive());
  // 连接器只给管理员：别人地址里带 ?k=连接器 也落「全部」
  const asked = tabFromQuery(params.get('k'));
  const tab: MarketTab = tabsFor(admin).includes(asked) ? asked : '全部';
  // 从「全部」某一段点「看全部」过来的：回到页面开头。要等新的一类画上去再滚，早滚了浏览器会照着下面的卡片把位置又挪走
  const top = useRef<HTMLDivElement>(null), toTop = useRef(false);
  useLayoutEffect(() => {
    if (toTop.current) top.current?.closest('.wm-page')?.scrollIntoView({ block: 'start' });
    toTop.current = false;
  }, [tab]);
  const urlQ = (params.get('q') ?? '').slice(0, 100);
  const [q, setQ] = useState(urlQ);
  const [src, setSrc] = useState<Sources>(NONE);
  const [loading, setLoading] = useState(true);
  const [showTestDemo, setShowTestDemo] = useState(false);
  const [onlyNeedsDescription, setOnlyNeedsDescription] = useState(false);
  // 台里的数据视图：点进搜索框就去读、读一次，打完字时多半已经在了，下面的卡片不用再往下挪。只在「全部」「工作台」里找
  const [viewIdx, setViewIdx] = useState<ViewIndex | null>(null);
  const [wantViews, setWantViews] = useState(urlQ !== '');
  useEffect(() => {
    if (!wantViews || viewIdx) return;
    let live = true;
    void listBenchViewNames().then((r) => { if (live) setViewIdx(viewIndexOf(r.status, r.body)); });
    return () => { live = false; };
  }, [wantViews, viewIdx]);
  const viewsHere = tab === '全部' || tab === '工作台';
  const findingViews = viewsHere && q.trim() !== '' && !onlyNeedsDescription;

  useEffect(() => setQ(urlQ), [urlQ]);

  useEffect(() => subscribeAdminToken(() => setAdmin(adminActive())), []);
  useEffect(() => {
    let live = true;
    setLoading(true);
    // 连接器只给管理员去问（不是管理员的不发这个请求）；公开设置用于判断定期巡检是否开启（#1220）
    void Promise.all([getMarketWorkbenches(), getMarketSops(), getMarketSkills(), getMarketRunningSops(), admin ? getMarketConnectors() : Promise.resolve(null), getMarketSettings()]).then(([wb, sop, skill, running, conn, settings]) => {
      if (!live) return;
      setSrc({ wb, sop, skill, running, conn, settings });
      setLoading(false);
    });
    return () => { live = false; };
  }, [admin]);

  const patrolOff = ok(src.settings) && isPatrolOff(src.settings!.body);
  const cards = useMemo(() => [
    ...(ok(src.wb) ? workbenchCards(src.wb!.body, window.location.origin, patrolOff) : []),
    ...(ok(src.sop) ? sopCards(src.sop!.body, ok(src.running) ? runningBySlug(src.running!.body) : null) : []),
    ...(ok(src.skill) ? skillCards(src.skill!.body) : []),
    ...(admin && ok(src.conn) ? connectorCards(src.conn!.body) : []),
  ], [src, admin, patrolOff]);
  const byTab = cardsOf(cards, tab);
  const listed = directoryCards(byTab, showTestDemo, onlyNeedsDescription);
  const shown = filterCards(listed, q);
  const found = findingViews && viewIdx ? findViews(viewIdx.views, q).filter((v) => showTestDemo || !v.testDemo) : [];
  const noMatch = q.trim() && listed.length > 0 ? searchEmptyText(q, tab)
    : onlyNeedsDescription || byTab.length > 0 ? '没有符合当前筛选的条目。' : emptyText(tab, admin);
  const problems = ([['工作台', src.wb], ['流程', src.sop], ['技能', src.skill], ...(admin ? [['连接器', src.conn]] : [])] as [MarketKind, SourceResult | null][])
    .filter(([k]) => tab === '全部' || tab === k)
    .map(([k, r]) => ({ k, p: sourceProblem(k, r) }))
    .filter((x) => x.p);
  const pick = (t: MarketTab) => setParams(t === '全部' ? {} : { k: t }, { replace: true });

  return (
    <WmPage extra={admin ? (
      <Dropdown trigger={['click']} menu={{ items: [
        { key: 'wb', label: <Link to="/market/manage">管理工作台</Link> },
        { key: 'sop', label: <Link to="/sops">流程的发布与绑定</Link> },
      ] }}>
        <Button data-testid="mkt-manage">管理 <DownOutlined /></Button>
      </Dropdown>
    ) : undefined}>
      <div className="wm-mkt-tabs" role="tablist" ref={top}>
        {tabsFor(admin).map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} className={tab === t ? 'wm-mkt-tab on' : 'wm-mkt-tab'} data-testid={`mkt-tab-${t}`} onClick={() => pick(t)}>
            {t}
          </button>
        ))}
        <input
          type="search"
          className="wm-input wm-mkt-search"
          placeholder={viewsHere ? '搜名称、说明、标签、数据视图…' : '搜索名称、说明或标签…'}
          aria-label="搜索市场"
          data-testid="mkt-search"
          value={q}
          onFocus={() => setWantViews(true)}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      <Space wrap className="wm-mb-4">
        <Checkbox checked={showTestDemo} onChange={e => setShowTestDemo(e.target.checked)}>显示测试与演示</Checkbox>
        <Checkbox checked={onlyNeedsDescription} onChange={e => setOnlyNeedsDescription(e.target.checked)}>只看待补说明</Checkbox>
      </Space>
      {problems.map(({ k, p }) => <Alert key={k} className="wm-mkt-alert" type={p!.type} showIcon message={p!.text} />)}
      {findingViews && viewIdx && <FoundViews key={q} found={found} index={viewIdx} onRetry={() => setViewIdx(null)} />}
      {loading ? <Skeleton active /> : shown.length > 0
        ? tab !== '全部' ? <Cards list={shown} />
          : sectionsOf(shown, q.trim() !== '' || onlyNeedsDescription).map((s) => <Section key={s.kind} s={s} onMore={() => { toTop.current = true; }} />)
        : findingViews && !viewIdx ? <Skeleton active />
          : problems.length === 0 && found.length === 0 && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={noMatch} />}
    </WmPage>
  );
}
