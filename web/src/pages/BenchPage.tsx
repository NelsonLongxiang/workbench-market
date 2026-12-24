/** 视图台页面：从市场打开一张视图台卡片（入口 200）后画这一页。
 *  顶栏：返回、台名、右边「详情」；下面一排视图页签（一份视图就不出），兼容路径页签与旧 ?v=<键>，筛选值带 p.<字段>，链接发给别人看到的是同一份。
 *  正文：带外框的 BenchView（和驾驶舱里同一套组件，驾驶舱里是不带外框的紧凑版）。表单在这里能交：交上去之后整页重新取数；没交上去在表单里说原因。
 *  台标识、视图键都不写在页面的字上（键只在地址里）。 */
import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Alert, Button, Empty, Result, Skeleton } from 'antd';
import { ApiOutlined, EyeInvisibleOutlined, EyeOutlined, InfoCircleOutlined, ReloadOutlined } from '@ant-design/icons';
import { BenchView, type ViewResult } from '../bench-blocks/BenchView';
import { getBenchView, submitBenchForm, type BenchEntry } from '../api';
import { useChangePoll } from '../bench-change-poll';
import UseTopBar from '../components/UseTopBar';
import { RecentMark } from '../components/Recent';
import BenchLink from './BenchLink';
import { BackToTop, TocLayout, useAnchorJump } from '../components/PageToc';
import ViewTabs from '../components/ViewTabs';
import { viewTocEntries } from '../page-toc-view';
import { BENCH_VIEWS_OFF, STILL_READING, benchViewError, isBenchViewsOff } from '../cockpit-frame-view';
import { afterReload, canToggleReportOnly, formError, pageTitle, paramsFromQuery, pollAction, shouldRefreshEntry, toQuery, toViewPath, viewFromQuery, visibleViewsOf, type PollAction } from '../bench-page-view';
import BenchRename from './BenchRename';
import { ReportsLink } from './BenchReports';
import { recentOfView } from '../recent-view';

type State = { phase: 'loading' } | { phase: 'ok'; result: ViewResult; requestKey: string } | { phase: 'off' } | { phase: 'error'; text: string };

export default function BenchPage({ cardId, entry, refreshEntry }: { cardId: string; entry: BenchEntry; refreshEntry: () => Promise<BenchEntry | null> }) {
  const nav = useNavigate();
  const [q, setQ] = useSearchParams();
  const { viewKey } = useParams();
  const canShowAll = canToggleReportOnly(entry);
  const [showReportOnly, setShowReportOnly] = useState(false);
  const effectiveShowAll = canShowAll && showReportOnly;
  const shownViews = useMemo(() => visibleViewsOf(entry, effectiveShowAll), [entry, effectiveShowAll]);
  const view = viewFromQuery(entry, q, viewKey, effectiveShowAll);
  const params = paramsFromQuery(q);
  const key = JSON.stringify([cardId, view, params]);
  const [s, setS] = useState<State>({ phase: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  const [slow, setSlow] = useState(false); // 头一次没取完，还在接着读
  const seq = useRef(0);
  useEffect(() => () => { seq.current++; }, []); // 人离开了：在途的取数不用再接着取

  useEffect(() => { document.title = pageTitle(entry); }, [entry]);
  // 标签页切回前台：重新问一次入口（别人改了台名，回来看到的是新名字）；30 秒内只问一次，不轮询
  const lastEntryAt = useRef(Date.now());
  useEffect(() => {
    const onBack = () => {
      if (document.visibilityState !== 'visible' || !shouldRefreshEntry(lastEntryAt.current, Date.now())) return;
      lastEntryAt.current = Date.now();
      void refreshEntry();
    };
    document.addEventListener('visibilitychange', onBack);
    window.addEventListener('focus', onBack);
    return () => { document.removeEventListener('visibilitychange', onBack); window.removeEventListener('focus', onBack); };
  }, [refreshEntry]);

  // background：实时刷新触发的后台取数。临时失败时留着旧图（afterReload 的 keep），交给轮询退避再试
  const load = useCallback(async (background = false): Promise<PollAction> => {
    const mine = ++seq.current;
    setSlow(false);
    const r = await getBenchView({ bench: cardId, view }, params, () => { if (mine !== seq.current) return false; setSlow(true); return true; });
    if (mine !== seq.current) return 'ok'; // 连着换了几次视图或筛选：只认最后一次（这一次由新的那次接手）
    const act = pollAction(r.status, r.error, !!r.body);
    const next = afterReload(act, background);
    // 换上新数据放在过渡里：大视图重画要一会儿，这期间旧数据照常看、照常点，画好了一次换上
    if (next === 'show') { startTransition(() => { setRefreshing(false); setS({ phase: 'ok', result: r.body as ViewResult, requestKey: key }); }); return act; }
    setRefreshing(false);
    if (next === 'collapse') setS(isBenchViewsOff(r.status, r.error) ? { phase: 'off' } : { phase: 'error', text: benchViewError(r.status, r.error) });
    return act;
  // key 是视图和筛选值的指纹
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cardId, key]);
  // 交表单、改格都要等一趟网络：回来时人可能已经换了视图，重新取数按那一刻的来
  const loadNow = useRef(load); loadNow.current = load;
  // 实时刷新：台库或视图变了就在后台重新取数（旧图照常显示）。没权限、台没了、未开启：作废在途的取数、收起旧结果
  const { paused } = useChangePoll({
    bench: cardId, cursor: s.phase === 'ok' ? s.result.cursor : null, active: s.phase === 'ok' && s.requestKey === key && !refreshing,
    onChanged: () => load(true),
    onStop: (status, error) => { seq.current++; setS(isBenchViewsOff(status, error) ? { phase: 'off' } : { phase: 'error', text: benchViewError(status, error) }); },
  });
  // 换了视图：先回骨架，免得新数据回来前正文还是上一份视图的、看错；只改筛选（同一份视图）时留着现在的数据，刷新按钮转着
  const shownView = useRef(view);
  useEffect(() => {
    const switched = shownView.current !== view;
    shownView.current = view;
    setS((cur) => (cur.phase === 'ok' && !switched ? cur : { phase: 'loading' }));
    setRefreshing(true); void load();
  // view 已经在 load 的 key 里，换视图一定会走到这里
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  // #1118 记录卡行内下钻：只跳当前可见页签清单里有的视图，地址走 5a 的路径页签写法（reports 同名视图仍回旧 query）
  const viewHref = useCallback((v: string, p: Record<string, string>) => (shownViews.some((x) => x.key === v) ? toViewPath(entry, cardId, v, p) : null), [shownViews, entry, cardId]);
  const go = (v: string, p: Record<string, string>) => {
    if (viewKey !== undefined) nav(toViewPath(entry, cardId, v, p));
    else setQ(new URLSearchParams(toQuery(entry, v, p)), { replace: false });
  };
  const toggleShowAll = () => {
    const next = !showReportOnly;
    setShowReportOnly(next);
    if (!next && entry.views.find((x) => x.key === view)?.report_only === true) {
      const fallback = visibleViewsOf(entry, false)[0]?.key ?? entry.default_view;
      if (fallback !== view) go(fallback, {});
    }
  };
  // #1099 打开带 #<块键> 的地址：这份视图画好以后定位到那一块
  useAnchorJump(s.phase === 'ok', view);
  const submit = async (block: number, values: Record<string, unknown>) => {
    const version = s.phase === 'ok' ? s.result.version : entry.version;
    const r = await submitBenchForm(cardId, { view, block, version, values });
    if (r.status !== 200) throw formError(r.status, r.body);
    void loadNow.current(); // 交上去了：整页按现在的视图和筛选重新取数
  };

  return (
    <div className="wm-use-wrap" data-testid="bench-page">
      {s.phase === 'ok' && <RecentMark {...recentOfView(entry, cardId, view)} />}
      <UseTopBar cardId={cardId} page="bench" title={<span className="wm-use-title" data-testid="bench-page-name">{entry.bench.title}</span>}>
        <div className="wm-bp-bar-extra">
          <BenchRename cardId={cardId} entry={entry} refreshEntry={refreshEntry} />
          <BenchLink cardId={cardId} entry={entry} refreshEntry={refreshEntry} />
          <ReportsLink cardId={cardId} entry={entry} />
          {entry.can.dataset_lifecycle === true && <Link to={`/bench-datasets/${encodeURIComponent(entry.bench.slug)}`} data-testid="bench-page-datasets"><Button type="text" size="small">数据集管理</Button></Link>}
          {entry.can.mcp ? <Link to={`/bench-mcp/${encodeURIComponent(entry.bench.slug)}`} data-testid="bench-page-mcp"><Button type="text" size="small" icon={<ApiOutlined />}>MCP 授权</Button></Link> : null}
          <Link to={`/market/wb/${encodeURIComponent(cardId)}`} data-testid="bench-page-detail"><Button type="text" size="small" icon={<InfoCircleOutlined />}>详情</Button></Link>
        </div>
      </UseTopBar>
      <div className="wm-bp-head">
        <h1 className="wm-bp-title" data-testid="bench-page-title">{entry.title}</h1>
        {shownViews.length > 1 ? (
          <ViewTabs views={shownViews} view={view} onPick={(k) => { if (k !== view) go(k, {}); }}>{shownViews.map((v) => (
              <button key={v.key} type="button" role="tab" aria-selected={v.key === view} className={v.key === view ? 'wm-ck-tab on' : 'wm-ck-tab'} onClick={() => { if (v.key !== view) go(v.key, {}); }} data-testid="bench-page-tab" {...(v.report_only ? { 'data-report-only': 'true' } : {})}>
                {v.title}{v.report_only ? <span className="wm-bp-report-tag" data-testid="bench-tab-report-only">仅供取数</span> : null}
              </button>
            ))}</ViewTabs>
        ) : null}
        <div className="wm-bp-head-actions">
          {canShowAll && (
            <Button
              size="small"
              type={effectiveShowAll ? 'primary' : 'default'}
              icon={effectiveShowAll ? <EyeInvisibleOutlined /> : <EyeOutlined />}
              onClick={toggleShowAll}
              data-testid="bench-page-show-report-only"
            >
              {effectiveShowAll ? '隐藏取数块' : '显示全部（含取数块）'}
            </Button>
          )}
          <Button size="small" type="text" icon={<ReloadOutlined />} loading={refreshing && s.phase === 'ok'} onClick={() => { setRefreshing(true); void refreshEntry(); void load(); }} data-testid="bench-page-refresh">刷新</Button>
        </div>
      </div>
      <main className="wm-bp-body">
        {paused && s.phase === 'ok' && <div className="wm-bb-truncated" role="status" data-testid="bench-page-poll-paused">自动刷新暂停（连不上服务），稍后会再试；现在显示的是上一次取到的数据。</div>}
        {s.phase === 'ok' && s.result.view.report_only === true && (
          <Alert
            type="info"
            showIcon
            className="wm-mb-3"
            data-testid="bench-view-report-only-banner"
            message="当前页签标为「仅供报告取数」，前台默认对读者隐藏，不影响报告绑定与生成。"
          />
        )}
        {s.phase === 'loading' ? <div className="wm-dash-card" data-testid="bench-page-loading">{slow && <div className="wm-bb-truncated" role="status" data-testid="bench-page-slow">{STILL_READING}</div>}<Skeleton active paragraph={{ rows: 6 }} /></div>
          : s.phase === 'off' ? <div className="wm-bp-state" data-testid="bench-page-off"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={BENCH_VIEWS_OFF} /></div>
            : s.phase === 'error' ? <div className="wm-bp-state" data-testid="bench-page-error"><Result status="warning" title={s.text} extra={<Button onClick={() => { setS({ phase: 'loading' }); void load(); }}>再试一次</Button>} /></div>
              : <TocLayout entries={viewTocEntries(s.result.blocks, effectiveShowAll)}><BenchView result={s.result} tableBench={cardId} imageBench={cardId} viewHref={viewHref} tableDisabled={refreshing || s.requestKey !== key} frame="card" showReportOnly={effectiveShowAll} filterValue={params} onParams={(p) => go(view, p)} onSubmit={submit} onEdited={() => void loadNow.current(true)} /></TocLayout>}
        <BackToTop />
      </main>
    </div>
  );
}
