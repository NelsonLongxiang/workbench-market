/**
 * 工作台市场（照产品化原型 3fbfd0b 的 #/market）：一个入口里按「工作台 / 流程 / 技能 / 连接器」分类浏览，卡片三列；「全部」里一类一段。
 * 原来分散的三处并进来：工作台、/sops 的已发布流程、技能；「连接器」（MCP 上游）只给管理员。原型里的「质量评级」没有数据来源，不出现。
 * 找台不用打字（属主 2026-12-24 的 OA 规范）：上面一排是最近用过的和主题，点一下就筛；一页九张、正好一屏，多了翻页，翻到哪一页写在地址里，点进去再回来还在原处。
 * 卡片点了照原型直接「打开」；右下「打开 →」旁边另有一个次要的入口（右上角是原型里质量评级那一格，不放东西）：
 *   工作台是「详情」。流程查图、查步骤都进交付空间，市场只提供查阅入口。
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
import { adminActive, adminTokenPresent, subscribeAdminToken } from '../../admin-token';
import { isPatrolOff } from '../../bench-link-view';
import FoundViews from './FoundViews';
import ProcessDirectory from './ProcessDirectory';
import { createDirectoryCache } from '../../process-directory';
import { MissingDescriptionCard } from './MissingDescription';
import { NO_DESCRIPTION, PAGE_ROWS, inTopic, shouldWarnMissingDescription, cardsOf, combineEntrances, connectorCards, directoryCards, emptyText, filterCards, findViews, needsDescription, runningBySlug, searchEmptyText, sectionsOf, skillCards, sopCards, sourceProblem, tabFromQuery, tabsFor, topicsOf, viewIndexOf, workbenchCards } from '../../market-view';
import type { MarketCard, MarketKind, MarketSection, MarketTab, SourceResult, ViewIndex } from '../../market-view';

const ok = (r: SourceResult | null): r is SourceResult => !!r && r.status >= 200 && r.status < 300;

/** 每份清单独立就绪，只在当前页面与身份内复用。退出分类时取消未完成的请求。 */
function useSource(needed: boolean, load: (signal: AbortSignal) => Promise<SourceResult>, refreshKey?: string) {
  const [saved, save] = useState<{ key?: string; result: SourceResult }>();
  const result = saved && saved.key === refreshKey ? saved.result : null;
  useEffect(() => {
    if (!needed) {
      if (refreshKey !== undefined) save(undefined);
      return;
    }
    if (result) return;
    const controller = new AbortController();
    void load(controller.signal).then(value => {
      if (!controller.signal.aborted) save({ key: refreshKey, result: value });
    });
    return () => controller.abort();
  }, [needed, load, result, refreshKey]);
  return needed ? result : null;
}
/** 主题那一排的第一个：这个人最近打开过的台 */
const RECENT = '最近用过';

/** 详情入口：只有工作台有详情页（/market/wb/:id）。放在卡片外面一层，免得链接套链接 */
const detailHref = (c: MarketCard): string | null => (c.kind === '工作台' && c.key.startsWith('wb-') ? `/market/wb/${c.key.slice(3)}` : null);

function Card({ c }: { c: MarketCard }) {
  const detail = detailHref(c.workbench ?? c);
  const href = c.sop ? c.href + (c.processMap ? '?tab=process' : '?tab=definition') : c.href;
  return (
    <div className={c.workbench ? 'wm-mkt-cell wm-mkt-paired' : 'wm-mkt-cell'}>
    <Link to={href} className="wm-mkt-card" data-testid="mkt-card" data-kind={c.kind}>
      <div className="wm-mkt-card-head">
        <span className={c.initial ? 'wm-mkt-ic wm-mkt-ic-initial' : 'wm-mkt-ic'} aria-hidden>{c.icon}</span>
        <span className="wm-mkt-name-box">
          <b className="wm-mkt-name" title={c.name}>{c.name}</b>
          {c.caption && <span className="wm-mkt-caption">{c.caption}{c.processMap && <span className="wm-mkt-layers">业务流程 · 工作流程</span>}</span>}
          {c.workbench && c.workbench.name !== c.name && <span className="wm-mkt-caption" title={c.workbench.name}>工作台 · {c.workbench.name}</span>}
        </span>
      </div>
      {shouldWarnMissingDescription(c)
        ? <MissingDescriptionCard />
        : needsDescription(c)
          ? <div className="wm-mkt-desc wm-mkt-desc-none">{NO_DESCRIPTION}</div>
          : <div className="wm-mkt-desc">{c.description}</div>}
      <div className="wm-mkt-foot">
        <span className="wm-mkt-usage">{c.usage}{c.checkedAt && <> · <RelTime value={c.checkedAt} /></>}</span>
        <span className="wm-mkt-go">{c.sop ? (c.processMap ? '看流程' : '看步骤') : c.action} →</span>
      </div>
    </Link>
    {detail && <Link to={detail} className="wm-mkt-detail" aria-label={c.workbench ? c.workbench.name + '的工作台详情' : c.name + '的详情'}
      data-testid="mkt-detail">{c.workbench ? '工作台详情' : '详情'}</Link>}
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
  const [viewer, setViewer] = useState(() => ({ admin: adminActive(), revision: 0 }));
  useEffect(() => subscribeAdminToken(() => {
    const admin = adminActive();
    // 同一登录态的站内授予在首屏稍后确认。此时原请求已带登录身份，只需补管理员栏目。
    // 换口令、撤销或更换授予则丢弃全部结果。切换登录身份由外壳按世代重挂。
    const grant = admin && !adminTokenPresent();
    setViewer(prev => ({ admin, revision: !prev.admin && grant ? prev.revision : prev.revision + 1 }));
  }), []);
  return <Catalog key={viewer.revision} admin={viewer.admin} />;
}

function Catalog({ admin }: { admin: boolean }) {
  const [params, setParams] = useSearchParams();
  const row = Grid.useBreakpoint().xxl ? 4 : 3; // 和 index.css 的 .wm-mkt-grid 对着：窗口 1600 以上一行四张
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
  const [attempt, setAttempt] = useState(0);
  const [definitions] = useState(createDirectoryCache);
  const [running, setRunning] = useState<SourceResult | null>(null);
  const [showTestDemo, setShowTestDemo] = useState(tab === '流程' && params.get('demo') === '1');
  const [onlyNeedsDescription, setOnlyNeedsDescription] = useState(tab === '流程' && params.get('missing') === '1');
  // 台里的数据视图：点进搜索框就去读、读一次，打完字时多半已经在了，下面的卡片不用再往下挪。只在「全部」「工作台」里找
  const [viewIdx, setViewIdx] = useState<ViewIndex | null>(null);
  const viewsHere = tab === '全部' || tab === '工作台';
  const [wantViews, setWantViews] = useState(urlQ !== '');
  useEffect(() => {
    if (!wantViews || viewIdx || !viewsHere) return;
    let live = true;
    void listBenchViewNames().then((r) => { if (live) setViewIdx(viewIndexOf(r.status, r.body)); });
    return () => { live = false; };
  }, [wantViews, viewIdx, viewsHere]);
  const findingViews = viewsHere && q.trim() !== '' && !onlyNeedsDescription;

  // 只有流程目录把搜索词记进返回地址。离开时沿用市场当前搜索。
  useEffect(() => { if (tab === '流程') setQ(urlQ); }, [tab, urlQ]);

  const all = tab === '全部';
  const wb = useSource(viewsHere, getMarketWorkbenches);
  const settings = useSource(viewsHere, getMarketSettings);
  // 每次进入目录都先核对可见清单，包括从也有流程入口的「全部」切入。
  const sop = useSource(all || tab === '流程', getMarketSops, `${tab}:${attempt}`);
  const skill = useSource(all || tab === '技能', getMarketSkills);
  const conn = useSource(admin && (all || tab === '连接器'), getMarketConnectors);

  // 只有「全部」展示在办数。直接进入流程目录不取任务信息。
  useEffect(() => {
    if (!all) return;
    const controller = new AbortController();
    setRunning(null);
    void getMarketRunningSops(controller.signal).then(result => {
      if (!controller.signal.aborted) setRunning(result);
    });
    return () => controller.abort();
  }, [all]);

  // 巡检设置还没到时先展示台，避免误标离线。
  const patrolOff = !settings || (ok(settings) && isPatrolOff(settings.body));
  const counts = all ? running : null;
  const cards = useMemo(() => [
    ...(ok(wb) ? workbenchCards(wb.body, window.location.origin, patrolOff) : []),
    ...(ok(sop) ? sopCards(sop.body, ok(counts) ? runningBySlug(counts.body) : null) : []),
    ...(ok(skill) ? skillCards(skill.body) : []),
    ...(ok(conn) ? connectorCards(conn.body) : []),
  ], [wb, sop, skill, conn, patrolOff, counts]);
  const byTab = useMemo(() => cardsOf(cards, tab), [cards, tab]);
  const listed = useMemo(() => directoryCards(byTab, showTestDemo, onlyNeedsDescription), [byTab, showTestDemo, onlyNeedsDescription]);
  const catalog = useMemo(() => all ? combineEntrances(listed) : listed, [all, listed]);
  // 最近用过、主题：点一下筛，再点一下放开；记在地址里（?t=），刷新、从台里回来都还在
  const recent = useRecent(), recentHrefs = (recent ?? []).map((r) => r.path.split('/').slice(0, 3).join('/'));
  const mine = [...new Set(recentHrefs.map(h => catalog.find(c => c.href === h || c.workbench?.href === h))
    .filter((c): c is MarketCard => !!c))];
  const topics = topicsOf(listed.filter((c) => c.kind === '工作台'), row);
  const t = params.get('t') ?? '', topic = t === RECENT ? (mine.length > 0 ? t : '') : topics.some((x) => x.word === t) ? t : '';
  const narrowed = topic === RECENT ? mine : topic ? catalog.filter(c => inTopic(c, topic)) : catalog;
  const shown = filterCards(narrowed, q);
  const page = Math.max(1, Number.parseInt(params.get('p') ?? '1', 10) || 1);
  /** 改地址里的一项；换了筛选从第一页看起 */
  const go = (key: 't' | 'p' | 'q' | 'view' | 'demo' | 'missing', value: string) => setParams((old) => {
    const n = new URLSearchParams(old);
    if (key !== 'p') n.delete('p');
    if (value) n.set(key, value); else n.delete(key);
    return n;
  }, { replace: true });
  const turn = (n: number) => go('p', n > 1 ? String(n) : '');
  const found = findingViews && viewIdx ? findViews(viewIdx.views, q).filter((v) => showTestDemo || !v.testDemo) : [];
  const noMatch = q.trim() && narrowed.length > 0 ? searchEmptyText(q, tab)
    : onlyNeedsDescription || byTab.length > 0 ? '没有符合当前筛选的条目。' : emptyText(tab, admin);
  const sources: [MarketKind, SourceResult | null][] = [['工作台', wb], ['流程', sop], ['技能', skill]];
  if (admin) sources.push(['连接器', conn]);
  const visible = sources.filter(([k]) => all || tab === k);
  const loading = visible.filter(([, r]) => !r).map(([k]) => k);
  const problems = visible
    .map(([k, r]) => ({ k, p: sourceProblem(k, r) }))
    .filter((x) => x.p);
  const pick = (t: MarketTab) => {
    if (t === tab) return;
    const next = new URLSearchParams();
    if (t !== '全部') next.set('k', t);
    if (t === '流程') {
      if (showTestDemo) next.set('demo', '1');
      if (onlyNeedsDescription) next.set('missing', '1');
      if (q) next.set('q', q);
    }
    setParams(next, { replace: true });
  };
  const filters = <>
    <Checkbox checked={showTestDemo} onChange={e => { setShowTestDemo(e.target.checked); if (tab === '流程') go('demo', e.target.checked ? '1' : ''); }}>显示测试与演示</Checkbox>
    <Checkbox checked={onlyNeedsDescription} onChange={e => { setOnlyNeedsDescription(e.target.checked); if (tab === '流程') go('missing', e.target.checked ? '1' : ''); }}>只看待补说明</Checkbox>
  </>;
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
          placeholder={viewsHere ? '搜名称、说明、标签、数据视图…' : tab === '流程' ? '搜流程、方法、规则、交付物…' : '搜索名称、说明或标签…'}
          aria-label="搜索市场"
          data-testid="mkt-search"
          value={q}
          onFocus={() => setWantViews(true)}
          onChange={(e) => {
            const value = tab === '流程' ? e.target.value.slice(0, 100) : e.target.value;
            setQ(value);
            if (tab === '流程') go('q', value);
            else if (page > 1) turn(1);
          }}
        />
      </div>
      {tab !== '流程' && <div className="wm-mkt-topics">
        {viewsHere && wb && (mine.length > 0 || topics.length > 0) && <div role="group" aria-label="按主题筛" data-testid="mkt-topics">
          {[...(mine.length > 0 ? [{ word: RECENT, n: mine.length }] : []), ...topics].map((x) => (
            <button key={x.word} type="button" className="wm-pick" aria-pressed={topic === x.word} data-testid="mkt-topic" onClick={() => go('t', topic === x.word ? '' : x.word)}>{x.word} {x.n}</button>
          ))}
        </div>}
        {filters}
      </div>}
      {problems.map(({ k, p }) => <Alert key={k} className="wm-mkt-alert" type={p!.type} showIcon message={p!.text} />)}
      {findingViews && viewIdx && <FoundViews key={q} found={found} first={row * PAGE_ROWS} index={viewIdx} onRetry={() => setViewIdx(null)} />}
      {loading.length && !shown.length ? <Skeleton active /> : tab === '流程'
        ? <ProcessDirectory cards={listed} cache={definitions} query={q} view={params.get('view')} switchView={v => go('view', v)}
            page={page} turn={turn} filters={filters} retry={() => { definitions.clear(); setAttempt(n => n + 1); }} empty={problems.length ? '' : noMatch} />
        : shown.length > 0
        ? tab !== '全部' ? <Cards list={shown} row={row} page={page} turn={turn} />
          : sectionsOf(shown, q.trim() !== '' || onlyNeedsDescription || topic !== '', row).map((s) => <Section key={s.kind} s={s} row={row} onMore={() => { toTop.current = true; }} {...(s.kind === '工作台' ? { page, turn } : {})} />)
        : findingViews && !viewIdx ? <Skeleton active />
          : problems.length === 0 && found.length === 0 && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={noMatch} />}
      {loading.length > 0 && shown.length > 0 && <div className="wm-mkt-loading" role="status">正在读取{loading.join('、')}…</div>}
    </WmPage>
  );
}
