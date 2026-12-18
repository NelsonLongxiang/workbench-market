/** 「等你拍板」的完整列表（全景「等你拍板」的「全部 →」链过来）：按新外壳和原型重写——
 *  和全景同一张卡（DecisionCard，当场能办）、同一个计数函数（groupCards / decideCount，侧栏角标、全景的总结句也用它），
 *  分四组：轮到你能当场办的、别人的事你可以代办的、停太久的、要到别处处理的。上面一排按类别筛（在问、等验收、等过目、待核准、等审核，另有「停太久」），
 *  筛只影响下面的卡，总结句照全部算。数据来自 GET /api/attention；别处办完一件（卡片会广播）这里跟着重读。 */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Button, Empty, Segmented, Skeleton, Typography } from 'antd';
import { adminActive, subscribeAdminToken } from '../admin-token';
import WmPage from '../components/WmPage';
import DecisionCard from '../components/DecisionCard';
import { ATTENTION_CHANGED, attentionChanged, canRememberKnowledge, getAttention, lastAttentionOkAt } from '../api';
import RecentAnswers from '../components/RecentAnswers';
import ReportGovernanceInbox from '../components/ReportGovernanceInbox';
import ReportReviewInvitation from '../components/ReportReviewInvitation';
import { useSearchParams } from 'react-router-dom';
import { PARTIAL_ATTENTION_EMPTY, SEAT_ASKS_MORE, STALE_UNASSIGNED_SOP_DAYS, answerChoices, attentionReadState, decideCount, groupCards, isMyDecision, isStuck, splitElsewhereStale, stuckTotal, type AttentionItem, type AttentionReadState, type Category } from '../attention-view';
import { DECIDE_DOWN, decideFailed, decideLine } from '../home-view';

/** 筛的类别和说法（同卡片标签的叫法） */
const CATS: { key: Category; label: string }[] = [
  { key: 'ask', label: '在问' }, { key: 'accept', label: '等验收' }, { key: 'glance', label: '等过目' }, { key: 'grant', label: '待核准' }, { key: 'review', label: '等审核' },
];

export default function Attention() {
  const [params] = useSearchParams();
  const inviteId = params.get('report-review');
  const admin = useSyncExternalStore(subscribeAdminToken, adminActive);
  const [items, setItems] = useState<AttentionItem[] | null>(null);
  const [status, setStatus] = useState(0);
  const [state, setState] = useState<AttentionReadState>('ok');
  // now：只看轮到你、能当场办的（和侧栏角标、全景的件数同一口径，docs/attention-first-pass.md P2）
  const [cat, setCat] = useState<Category | 'all' | 'stuck' | 'now'>('all');
  // 「我处理过的」只给能把拍板记成经验的人（can.remember_knowledge，#745）
  const [canRemember, setCanRemember] = useState(false);
  useEffect(() => { let live = true; void canRememberKnowledge().then((v) => { if (live) setCanRemember(v); }); return () => { live = false; }; }, []);
  const [stuckCount, setStuckCount] = useState<number | null>(null);
  const [more, setMore] = useState(false);
  const [sourceWarnings, setSourceWarnings] = useState<string[]>([]);

  const load = useCallback(async () => {
    const r = await getAttention();
    const s = attentionReadState(r);
    setState(s);
    setStatus(r.status);
    setStuckCount(r.stuckCount);
    setMore(r.seatAsksMore);
    setSourceWarnings(r.sourceWarnings);
    setItems(s === 'ok' ? r.items as unknown as AttentionItem[] : []);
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

  return <WmPage title="等你拍板">
    <div className="wm-home">
      {inviteId && <ReportReviewInvitation key={inviteId} id={inviteId} />}
      <Typography.Paragraph type="secondary" className="wm-home-sum" data-testid="attention-summary">
        {items === null ? '正在读……' : failed ? (state === 'signed-out' || status === 401 ? '请先登录。' : state === 'down' ? DECIDE_DOWN : decideFailed(lastAttentionOkAt())) : sourceWarnings.length > 0 && items.length === 0 ? PARTIAL_ATTENTION_EMPTY : decideLine(all.now.length, allElsewhere.active.length, false, all.proxy.length, stuckTotal(stuckCount, all.stuck.length), allElsewhere.stale.length)}
      </Typography.Paragraph>
      {items !== null && state === 'failed' && <Button size="small" onClick={() => attentionChanged()} data-testid="attention-retry">重试</Button>}
      {sourceWarnings.length > 0 && <Typography.Paragraph role="status" type="warning" data-testid="attention-attention-degraded">{sourceWarnings.join('，')}。</Typography.Paragraph>}
      {more && !failed && items !== null && <Typography.Paragraph type="secondary" className="wm-caption" data-testid="attention-more">{SEAT_ASKS_MORE}</Typography.Paragraph>}
      {items !== null && !failed && <Segmented value={cat} onChange={(v) => setCat(v as Category | 'all' | 'stuck')} data-testid="attention-filter"
        options={[{ label: `轮到你 ${decideCount(items, choicesOf)}`, value: 'now' }, { label: `全部 ${items.length}`, value: 'all' }, ...CATS.filter((c) => n(c.key) > 0).map((c) => ({ label: `${c.label} ${n(c.key)}`, value: c.key })), ...(nStuck > 0 ? [{ label: `停太久 ${nStuck}`, value: 'stuck' }] : [])]} />}
      {items === null && <Skeleton active paragraph={{ rows: 4 }} />}
      {items !== null && !failed && empty && <div className="wm-home-box"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={sourceWarnings.length ? PARTIAL_ATTENTION_EMPTY : cat === 'all' ? '眼下没有要你拍板的。' : '这一类没有要你拍板的。'} /></div>}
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
      {(cat === 'all' || cat === 'review') && <ReportGovernanceInbox />}
      {canRemember && <RecentAnswers />}
    </div>
  </WmPage>;
}
