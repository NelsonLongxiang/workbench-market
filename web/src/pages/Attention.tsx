/** 「等你拍板」的完整列表（全景「等你拍板」的「全部 →」链过来）：按新外壳和原型重写——
 *  和全景同一张卡（DecisionCard，当场能办）、同一个计数函数（groupCards / decideCount，侧栏角标、全景的总结句也用它），
 *  分四组：轮到你能当场办的、别人的事你可以代办的、停太久的、要到别处处理的。上面一排按类别筛（在问、等验收、等过目、待核准、等审核，另有「停太久」），
 *  筛只影响下面的卡，总结句照全部算。数据来自 GET /api/attention；别处办完一件（卡片会广播）这里跟着重读。 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Button, Grid, Segmented, Skeleton, Typography } from 'antd';
import { adminActive, subscribeAdminToken } from '../admin-token';
import WmPage from '../components/WmPage';
import DecisionCard from '../components/DecisionCard';
import { ATTENTION_CHANGED, attentionChanged, canRememberKnowledge, getAttention, lastAttentionOkAt } from '../api';
import RecentAnswers from '../components/RecentAnswers';
import ReportGovernanceInbox from '../components/ReportGovernanceInbox';
import ReportReviewInvitation from '../components/ReportReviewInvitation';
import { useSearchParams } from 'react-router-dom';
import { PARTIAL_ATTENTION_EMPTY, REPORT_GOVERNANCE_SOURCE, SEAT_ASKS_MORE, STALE_UNASSIGNED_SOP_DAYS, answerChoices, attentionReadState, decideCount, groupCards, isMyDecision, isStuck, splitElsewhereStale, stuckTotal, type AttentionItem, type AttentionReadState, type Category } from '../attention-view';
import { DECIDE_DOWN, decideFailed, decideLine } from '../home-view';
import { AttentionPane, ProcessPane } from '../components/cockpit/SidePanes';
import { rowKey } from '../cockpit-attention';

/** 筛的类别和说法（同卡片标签的叫法） */
const CATS: { key: Category; label: string }[] = [
  { key: 'ask', label: '在问' }, { key: 'accept', label: '等验收' }, { key: 'glance', label: '等过目' }, { key: 'grant', label: '待核准' }, { key: 'review', label: '等审核' },
];

export default function Attention() {
  const [params, setParams] = useSearchParams();
  const inviteId = params.get('report-review');
  const admin = useSyncExternalStore(subscribeAdminToken, adminActive);
  const [items, setItems] = useState<AttentionItem[] | null>(null);
  const [status, setStatus] = useState(0);
  const [state, setState] = useState<AttentionReadState>('ok');
  // now：只看轮到你、能当场办的（和侧栏角标、全景的件数同一口径，docs/attention-first-pass.md P2）
  const [cat, setCat] = useState<Category | 'all' | 'stuck' | 'now'>('all');
  // 一次处理一条（docs/attention-first-pass.md 第 3 节方案 B，#1588 T4 片 2）：左边清单、右边这一条，选中的写进地址（item）。
  // 12-19 属主「按你的建议做」（docs/ux-product-form.md 第 9 节第 3 条）：默认就是一次处理一条，?view=cards 才是卡片；旧链接 ?view=one 照样认
  // 复用驾驶舱的两栏（AttentionPane / ProcessPane）：清单只列轮到你、能当场办的，和侧栏角标同一口径
  const view: 'cards' | 'one' = params.get('view') === 'cards' ? 'cards' : 'one';
  const pickedKey = params.get('item');
  const narrow = !Grid.useBreakpoint().md;
  const [detailOpen, setDetailOpen] = useState(false);
  const listScroll = useRef(0);
  const setPick = useCallback((key: string | null) => {
    setParams((prev) => { const next = new URLSearchParams(prev); if (key) next.set('item', key); else next.delete('item'); return next; }, { replace: true });
  }, [setParams]);
  const setView = (v: 'cards' | 'one') => {
    setDetailOpen(false);
    setParams((prev) => { const next = new URLSearchParams(prev); if (v === 'one') next.delete('view'); else { next.set('view', 'cards'); next.delete('item'); } return next; }, { replace: true });
  };
  // 「我处理过的」只给能把拍板记成经验的人（can.remember_knowledge，#745）
  const [canRemember, setCanRemember] = useState(false);
  useEffect(() => { let live = true; void canRememberKnowledge().then((v) => { if (live) setCanRemember(v); }); return () => { live = false; }; }, []);
  const [stuckCount, setStuckCount] = useState<number | null>(null);
  const [more, setMore] = useState(false);
  const [sourceWarnings, setSourceWarnings] = useState<string[]>([]);
  /** 报告治理等你确认的几件：都在最上面那一栏里办（ReportGovernanceInbox），下面的清单不重复列，只把件数算进总结句 */
  const [reports, setReports] = useState(0);

  const load = useCallback(async () => {
    const r = await getAttention();
    const s = attentionReadState(r);
    setState(s);
    setStatus(r.status);
    setStuckCount(r.stuckCount);
    setMore(r.seatAsksMore);
    setSourceWarnings(r.sourceWarnings);
    const got = s === 'ok' ? r.items as unknown as AttentionItem[] : [];
    const list = got.filter((x) => x.source !== REPORT_GOVERNANCE_SOURCE);
    setReports(got.length - list.length);
    setItems(list);
  }, []);
  useEffect(() => { void load(); }, [load, admin]);
  useEffect(() => {
    const on = () => { void load(); };
    window.addEventListener(ATTENTION_CHANGED, on);
    return () => window.removeEventListener(ATTENTION_CHANGED, on);
  }, [load]);

  const choicesOf = useCallback((x: AttentionItem) => answerChoices(admin, x), [admin]);
  // 总结句照全部算；下面的卡按选的类别筛
  const all = useMemo(() => groupCards(items ?? [], choicesOf), [items, choicesOf]);
  const allElsewhere = useMemo(() => splitElsewhereStale(all.elsewhere), [all.elsewhere]);
  // 停太久的不算进它的类别（服务端给的是 glance），单独一项「停太久」
  const shown = useMemo(() => groupCards((items ?? []).filter((x) => cat === 'all' || (cat === 'now' ? isMyDecision(x, choicesOf) : cat === 'stuck' ? isStuck(x) : !isStuck(x) && x.category === cat)), choicesOf), [items, cat, choicesOf]);
  const shownElsewhere = useMemo(() => splitElsewhereStale(shown.elsewhere), [shown.elsewhere]);
  const n = (c: Category) => (items ?? []).filter((x) => !isStuck(x) && x.category === c).length;
  const nStuck = (items ?? []).filter(isStuck).length;
  const card = (a: AttentionItem) => <DecisionCard key={`${a.source}:${a.source_id}`} item={a} admin={admin} onDone={() => undefined} />;
  // 读不到（含身份服务连不上、没登录）都不能当成空清单：不出筛选、不出空态，写清是什么情况
  const failed = items !== null && state !== 'ok';
  const empty = shown.now.length + shown.proxy.length + shown.stuck.length + shown.elsewhere.length === 0;
  const pickedItem = useMemo(() => (items ?? []).find((x) => rowKey(x) === pickedKey) ?? null, [items, pickedKey]);
  /** 没有轮到你、能当场办的 */
  const nothingMine = all.now.length === 0;
  // 最后一条办完、清单空了：选中的和窄屏「正看着详情」一起收掉，下次来了新的从清单开始
  useEffect(() => { if (view === 'one' && items !== null && !failed && nothingMine) { setDetailOpen(false); if (pickedKey) setPick(null); } }, [view, items, failed, nothingMine, pickedKey, setPick]);
  // 进来时还没选：宽屏选第一条（窄屏先看清单，点了才进这一条）
  const firstNow = all.now[0];
  useEffect(() => { if (view === 'one' && !narrow && !pickedKey && firstNow) setPick(rowKey(firstNow)); }, [view, narrow, pickedKey, firstNow, setPick]);
  const onPick = useCallback((x: AttentionItem | null) => {
    setPick(x ? rowKey(x) : null);
    if (narrow && x && !detailOpen) { listScroll.current = window.scrollY; setDetailOpen(true); window.scrollTo(0, 0); }
    if (!x) setDetailOpen(false);
  }, [setPick, narrow, detailOpen]);
  const backToList = () => {
    setDetailOpen(false);
    // 回到清单：滚回原来的位置，焦点回到选中的那一行
    requestAnimationFrame(() => {
      window.scrollTo(0, listScroll.current);
      if (pickedKey) document.querySelector<HTMLButtonElement>(`[data-testid=ck-row][data-key="${CSS.escape(pickedKey)}"]`)?.focus();
    });
  };

  return <WmPage title="等你拍板">
    <div className="wm-home">
      {inviteId && <ReportReviewInvitation key={inviteId} id={inviteId} />}
      <Typography.Paragraph type="secondary" className="wm-home-sum" data-testid="attention-summary">
        {items === null ? '正在读……' : failed ? (state === 'signed-out' || status === 401 ? '请先登录。' : state === 'down' ? DECIDE_DOWN : decideFailed(lastAttentionOkAt())) : sourceWarnings.length > 0 && items.length + reports === 0 ? PARTIAL_ATTENTION_EMPTY : decideLine(all.now.length + reports, allElsewhere.active.length, all.proxy.length, stuckTotal(stuckCount, all.stuck.length), allElsewhere.stale.length)}
      </Typography.Paragraph>
      {items !== null && state === 'failed' && <Button size="small" onClick={() => attentionChanged()} data-testid="attention-retry">重试</Button>}
      {sourceWarnings.length > 0 && <Typography.Paragraph role="status" type="warning" data-testid="attention-attention-degraded">{sourceWarnings.join('，')}。</Typography.Paragraph>}
      {more && !failed && items !== null && <Typography.Paragraph type="secondary" className="wm-caption" data-testid="attention-more">{SEAT_ASKS_MORE}</Typography.Paragraph>}
      <ReportGovernanceInbox />
      {/* 一条都没有：上面那一句就是全部，不再摆切换、不再摆空框（属主 2026-12-24 的 OA 规范） */}
      {items !== null && !failed && items.length > 0 && !(view === 'one' && nothingMine) && <div className="wm-attention-bar">
        {view === 'cards' && <Segmented value={cat} onChange={(v) => setCat(v as Category | 'all' | 'stuck')} data-testid="attention-filter"
          options={[{ label: `轮到你 ${decideCount(items, choicesOf)}`, value: 'now' }, { label: `全部 ${items.length}`, value: 'all' }, ...CATS.filter((c) => n(c.key) > 0).map((c) => ({ label: `${c.label} ${n(c.key)}`, value: c.key })), ...(nStuck > 0 ? [{ label: `停太久 ${nStuck}`, value: 'stuck' }] : [])]} />}
        <Segmented className="wm-attention-view" value={view} onChange={(v) => setView(v as 'cards' | 'one')} data-testid="attention-view"
          options={[{ label: '卡片', value: 'cards' }, { label: '一次处理一条', value: 'one' }]} />
      </div>}
      {/* 没有轮到你、能当场办的，别处还有：给个去处 */}
      {items !== null && !failed && view === 'one' && nothingMine && items.length > 0
        && <Button onClick={() => setView('cards')} data-testid="attention-one-empty-cards">看另外 {items.length} 条：别人的事、停太久的、要到别处处理的</Button>}
      {items !== null && !failed && view === 'one' && !nothingMine && <>
        <div className={narrow ? 'wm-one wm-one-narrow' : 'wm-one'} data-testid="attention-one">
          <section className={narrow && detailOpen ? 'wm-one-list wm-one-hidden' : 'wm-one-list'} aria-label="轮到你、能当场办的">
            <AttentionPane items={items} picked={pickedKey} onPick={onPick} autoNext arrowKeys scopeNote={false} />
          </section>
          <section className={narrow && !detailOpen ? 'wm-one-detail wm-one-hidden' : 'wm-one-detail'} aria-label="这一条" data-testid="attention-one-detail">
            {narrow && <Button onClick={backToList} data-testid="attention-one-back">← 返回清单</Button>}
            <ProcessPane item={pickedItem} />
          </section>
        </div>
        <Typography.Paragraph type="secondary" className="wm-caption" data-testid="attention-one-note">这里只列轮到你、能当场办的；别人的事、停太久的、要到别处处理的，在「卡片」里看。</Typography.Paragraph>
      </>}
      {items === null && <Skeleton active paragraph={{ rows: 4 }} />}
      {view === 'cards' && <>
        {items !== null && !failed && items.length > 0 && empty && <Typography.Text type="secondary">{cat === 'now' ? '没有轮到你、能当场办的。' : '这一类现在没有。'}</Typography.Text>}
        {shown.now.length > 0 && <>
          <div className="wm-sec-h"><h3>等你拍板</h3><span className="wm-sec-n" data-testid="attention-now-n">{shown.now.length}</span></div>
          <div className="wm-decisions" data-testid="attention-now">{shown.now.map(card)}</div>
        </>}
        {shown.proxy.length > 0 && <>
          <div className="wm-sub-h">别人的事，你可以代办<span className="wm-sec-n">{shown.proxy.length}</span></div>
          <div className="wm-decisions" data-testid="attention-proxy">{shown.proxy.map(card)}</div>
        </>}
        {shown.stuck.length > 0 && <>
          <div className="wm-sub-h">停太久的<span className="wm-sec-n">{shown.stuck.length}</span></div>
          <div className="wm-decisions" data-testid="attention-stuck">{shown.stuck.map(card)}</div>
        </>}
        {shownElsewhere.active.length > 0 && <>
          <div className="wm-sub-h">要到别处处理的<span className="wm-sec-n">{shownElsewhere.active.length}</span></div>
          <div className="wm-decisions" data-testid="attention-elsewhere">{shownElsewhere.active.map(card)}</div>
        </>}
        {shownElsewhere.stale.length > 0 && <details className="wm-ended" data-testid="attention-elsewhere-stale">
          <summary>陈旧（未指派 SOP 运行，超过 {STALE_UNASSIGNED_SOP_DAYS} 天） {shownElsewhere.stale.length} 件</summary>
          <div className="wm-decisions">{shownElsewhere.stale.map(card)}</div>
        </details>}
      </>}
      {canRemember && <RecentAnswers />}
    </div>
  </WmPage>;
}
