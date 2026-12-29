/**
 * 工作台市场（照产品化原型 3fbfd0b 的 #/market）：一个入口里按「工作台 / 流程 / 技能 / 连接器」分类浏览，卡片三列；「全部」里一类一段。
 * 原来分散的三处并进来：工作台、/sops 的已发布流程、技能；「连接器」（MCP 上游）只给管理员。原型里的「质量评级」没有数据来源，不出现。
 * 找台不用打字（属主 2026-12-24 的 OA 规范）：上面一排是最近用过的和主题，点一下就筛；一页九张、正好一屏，多了翻页，翻到哪一页写在地址里，点进去再回来还在原处。
 * 卡片点了照原型直接「打开」；右下「打开 →」旁边另有一个次要的入口（右上角是原型里质量评级那一格，不放东西）：
 *   工作台是「详情」。流程查图、查步骤都进交付空间，只有「执行」打开执行页。
 * 技能卡片的「查看」去这个技能自己的页面 /market/skill/<标识>（名字、说明、历次版本）；上一版的「技能市场」总表 /skills 2026-11-14 删了，旧链接跳到「技能」分类。
 * 管理（只对管理员露出）：工作台的登记、停用、删除、检测在 /market/manage（原来的表格）；流程的发布、停用、绑定在 /sops。
 * 判断逻辑在 web/src/market-view.ts（有单测）。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import './market.css';
import { Alert, Button, Checkbox, Dropdown, Empty, Grid, Pagination, Skeleton } from 'antd';
import { DownOutlined } from '@ant-design/icons';
import RelTime from '../../components/RelTime';
import WmPage from '../../components/WmPage';
import { useRecent } from '../../components/Recent';
import { getMarketConnectors, getMarketRunningSops, getMarketSettings, getMarketSkills, getMarketSops, getMarketWorkbenches, listBenchViewNames } from '../../api';
import { adminActive, subscribeAdminToken } from '../../admin-token';
import { isPatrolOff } from '../../bench-link-view';
import FoundViews from './FoundViews';
import ProcessTerms from '../sop/ProcessTerms';
import { MissingDescriptionCard } from './MissingDescription';
import { NO_DESCRIPTION, PAGE_ROWS, inTopic, shouldWarnMissingDescription, cardsOf, connectorCards, directoryCards, emptyText, filterCards, findViews, needsDescription, runningBySlug, searchEmptyText, sectionsOf, skillCards, sopCards, sourceProblem, tabFromQuery, tabsFor, topicsOf, viewIndexOf, workbenchCards } from '../../market-view';
import type { MarketCard, MarketKind, MarketSection, MarketTab, SourceResult, ViewIndex } from '../../market-view';

type Sources = { wb: SourceResult | null; sop: SourceResult | null; skill: SourceResult | null; running: SourceResult | null; conn: SourceResult | null; settings: SourceResult | null };
const NONE: Sources = { wb: null, sop: null, skill: null, running: null, conn: null, settings: null };
const ok = (r: SourceResult | null) => !!r && r.status >= 200 && r.status < 300;
/** 主题那一排的第一个：这个人最近打开过的台 */
const RECENT = '最近用过';

/** 详情入口：只有工作台有详情页（/market/wb/:id）。放在卡片外面一层，免得链接套链接 */
const detailHref = (c: MarketCard): string | null => (c.kind === '工作台' && c.key.startsWith('wb-') ? `/market/wb/${c.key.slice(3)}` : null);

function Card({ c }: { c: MarketCard }) {
  const detail = detailHref(c), run = c.kind === '流程' ? c.run : undefined;
  return (
    <div className="wm-mkt-cell">
    <Link to={c.href} className="wm-mkt-card" data-testid="mkt-card" data-kind={c.kind}>
      <div className="wm-mkt-card-head">
        <span className={c.initial ? 'wm-mkt-ic wm-mkt-ic-initial' : 'wm-mkt-ic'} aria-hidden>{c.icon}</span>
        <span className="wm-mkt-name-box">
          <b className="wm-mkt-name" title={c.name}>{c.name}</b>
          {c.caption && <span className="wm-mkt-caption">{c.caption}{c.processMap && <span className="wm-mkt-layers">业务流程 · 工作流程</span>}</span>}
        </span>
      </div>
      {shouldWarnMissingDescription(c)
        ? <MissingDescriptionCard />
        : needsDescription(c)
          ? <div className="wm-mkt-desc wm-mkt-desc-none">{NO_DESCRIPTION}</div>
          : <div className="wm-mkt-desc">{c.description}</div>}
      <div className="wm-mkt-foot">
        <span className="wm-mkt-usage">{c.usage}{c.checkedAt && <> · <RelTime value={c.checkedAt} /></>}</span>
        <span className="wm-mkt-go">{c.action} →</span>
      </div>
    </Link>
    {detail && <Link to={detail} className="wm-mkt-detail" aria-label={`${c.name}的详情`} data-testid="mkt-detail">详情</Link>}
    {run && <Link to={`${c.href}?tab=${c.processMap ? 'process' : 'definition'}`}
      className="wm-mkt-detail wm-mkt-process" data-testid="mkt-process"
      aria-label={`查看${c.name}的${c.processMap ? '业务流程和工作流程图' : '步骤'}`}>{c.processMap ? '流程图' : '看步骤'}</Link>}
    {run && <a href={run} target="_blank" rel="noreferrer" className="wm-mkt-detail" aria-label={`开始执行${c.name}（开在新窗口）`} data-testid="mkt-run">执行</a>}
    </div>
  );
}

/** 一页三行（row：一行几张），多了翻页。page、turn 不给就自己记着（搜索时几类各翻各的） */
function Cards({ list, row, page, turn }: { list: MarketCard[]; row: number; page?: number; turn?: (n: number) => void }) {
  const [own, setOwn] = useState(1);
  const size = row * PAGE_ROWS, last = Math.max(1, Math.ceil(list.length / size)), at = Math.min(page ?? own, last);
  return <>
    <div className="wm-mkt-grid">{list.slice((at - 1) * size, at * size).map((c) => <Card key={c.key} c={c} />)}</div>
    {last > 1 && <div className="wm-mkt-pager" data-testid="mkt-pager">
      <Pagination current={at} pageSize={size} total={list.length} showSizeChanger={false} showTotal={(n) => `共 ${n} 个`} onChange={turn ?? setOwn} />
    </div>}
  </>;
}

/** 「全部」里的一段。没列全的写还有几个，点了到那一类的页签，从头看起 */
function Section({ s, row, onMore, page, turn }: { s: MarketSection; row: number; onMore: () => void; page?: number; turn?: (n: number) => void }) {
  const rest = s.total - s.cards.length;
  return (
    <section className="wm-mkt-sec" aria-label={s.kind} data-testid="mkt-section" data-kind={s.kind}>
      <div className="wm-sec-h"><h3>{s.kind}</h3><span className="wm-sec-n">{s.total}</span></div>
      <Cards list={s.cards} row={row} page={page} turn={turn} />
      {rest > 0 && <Link to={`/market?k=${s.kind}`} className="wm-more-link" data-testid="mkt-more" onClick={onMore}>还有 {rest} 个{s.kind}，看全部 →</Link>}
    </section>
  );
}

export default function Market() {
  const [params, setParams] = useSearchParams();
  const row = Grid.useBreakpoint().xxl ? 4 : 3; // 和 index.css 的 .wm-mkt-grid 对着：窗口 1600 以上一行四张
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
  // 最近用过、主题：点一下筛，再点一下放开；记在地址里（?t=），刷新、从台里回来都还在
  const recent = useRecent(), recentHrefs = (recent ?? []).map((r) => r.path.split('/').slice(0, 3).join('/'));
  const mine = recentHrefs.map((h) => listed.find((c) => c.href === h)).filter((c): c is MarketCard => !!c);
  const topics = topicsOf(listed.filter((c) => c.kind === '工作台'), row);
  const t = params.get('t') ?? '', topic = t === RECENT ? (mine.length > 0 ? t : '') : topics.some((x) => x.word === t) ? t : '';
  const narrowed = topic === RECENT ? mine : topic ? listed.filter((c) => inTopic(c, topic)) : listed;
  const shown = filterCards(narrowed, q);
  const page = Math.max(1, Number.parseInt(params.get('p') ?? '1', 10) || 1);
  /** 改地址里的一项；换了筛选从第一页看起 */
  const go = (key: 't' | 'p', value: string) => setParams((old) => { const n = new URLSearchParams(old); if (key === 't') n.delete('p'); if (value) n.set(key, value); else n.delete(key); return n; }, { replace: true });
  const turn = (n: number) => go('p', n > 1 ? String(n) : '');
  const found = findingViews && viewIdx ? findViews(viewIdx.views, q).filter((v) => showTestDemo || !v.testDemo) : [];
  const noMatch = q.trim() && narrowed.length > 0 ? searchEmptyText(q, tab)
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
          onChange={(e) => { setQ(e.target.value); if (page > 1) turn(1); }}
        />
      </div>
      <div className="wm-mkt-topics">
        {viewsHere && !loading && (mine.length > 0 || topics.length > 0) && <div role="group" aria-label="按主题筛" data-testid="mkt-topics">
          {[...(mine.length > 0 ? [{ word: RECENT, n: mine.length }] : []), ...topics].map((x) => (
            <button key={x.word} type="button" className="wm-pick" aria-pressed={topic === x.word} data-testid="mkt-topic" onClick={() => go('t', topic === x.word ? '' : x.word)}>{x.word} {x.n}</button>
          ))}
        </div>}
        <Checkbox checked={showTestDemo} onChange={e => setShowTestDemo(e.target.checked)}>显示测试与演示</Checkbox>
        <Checkbox checked={onlyNeedsDescription} onChange={e => setOnlyNeedsDescription(e.target.checked)}>只看待补说明</Checkbox>
        {tab === '流程' && <ProcessTerms />}
      </div>
      {problems.map(({ k, p }) => <Alert key={k} className="wm-mkt-alert" type={p!.type} showIcon message={p!.text} />)}
      {findingViews && viewIdx && <FoundViews key={q} found={found} first={row * PAGE_ROWS} index={viewIdx} onRetry={() => setViewIdx(null)} />}
      {loading ? <Skeleton active /> : shown.length > 0
        ? tab !== '全部' ? <Cards list={shown} row={row} page={page} turn={turn} />
          : sectionsOf(shown, q.trim() !== '' || onlyNeedsDescription || topic !== '', row).map((s) => <Section key={s.kind} s={s} row={row} onMore={() => { toTop.current = true; }} {...(s.kind === '工作台' ? { page, turn } : {})} />)
        : findingViews && !viewIdx ? <Skeleton active />
          : problems.length === 0 && found.length === 0 && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={noMatch} />}
    </WmPage>
  );
}
