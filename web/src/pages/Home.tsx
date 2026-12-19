/** 全景（首页，产品化原型 #/home）：问候语 + 一句总结 → 对象 × 阶段的表 → 等你拍板。
 *  表：每条产品线一行、每个非终态阶段一列；走过的「已走完」、现在这一步「走到这一步」并标天数，有等你定的格子标红；
 *  点一格只看这条线这一步的事，再点回到全部。数据：生命周期只读接口（行和阶段）+「关注」（格子上的件数和下面的卡片）。
 *  生命周期没挂上时表这一块给空状态，下面的「等你拍板」照常。「安排一件事」等后端，先不放入口；「今天」没有可靠来源的格子不出现。 */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import { Button, Empty, Skeleton, Tag, Typography } from 'antd';
import { CheckOutlined, PlusOutlined, DisconnectOutlined, ExclamationCircleOutlined, UserSwitchOutlined, FieldTimeOutlined, ExportOutlined } from '@ant-design/icons';
import FilterTiles, { type Tile } from '../components/FilterTiles';
import WmPage from '../components/WmPage';
import DecisionCard from '../components/DecisionCard';
import ArrangeDrawer from '../components/ArrangeDrawer';
import { adminActive, subscribeAdminToken } from '../admin-token';
import { ATTENTION_CHANGED, attentionChanged, getAttention, getAuthMe, lastAttentionOkAt } from '../api';
import { LifecycleStatus, useLifecycleData } from '../components/LifecycleStatus';
import { readHomepageLines } from '../lifecycle-view';
import { PARTIAL_ATTENTION_EMPTY, SEAT_ASKS_MORE, STALE_UNASSIGNED_SOP_DAYS, answerChoices, attentionReadState, groupCards, splitElsewhereStale, stuckTotal, type AttentionItem } from '../attention-view';
import { buildRows, splitRows, daysLabel, filterAttention, greeting, stageColumns, summaryLine, decideLine, downLine, failedLine, decideFailed, DECIDE_DOWN, DECIDE_SIGNED_OUT, toggleFocus, type Focus } from '../home-view';

/** 全景每一类只列前几条（产品形态研究 5.1 B：总览加入口），其余到「等你拍板」看全部 */
const PREVIEW = 3;
type Group = 'now' | 'proxy' | 'stuck' | 'elsewhere';

export default function Home() {
  const admin = useSyncExternalStore(subscribeAdminToken, adminActive);
  const [name, setName] = useState<string | null>(null);
  const lifecycle = useLifecycleData(readHomepageLines);
  const current = lifecycle.result?.kind === 'ok' ? lifecycle.result.value : null;
  const previous = lifecycle.history;
  const { type, objects } = current ?? previous?.value ?? { type: null, objects: [] };
  const [attention, setAttention] = useState<AttentionItem[]>([]);
  /** 身份服务连不上：等你拍板的事取不到，不能当成「没有」 */
  const [attDown, setAttDown] = useState(false);
  /** 「关注」读不到（断网、5xx、正文读不懂）：不显示成 0 或「没有」，写清读不到、给重试（docs/attention-first-pass.md P1） */
  const [attFailed, setAttFailed] = useState(false);
  /** 「关注」回 401：没登录，不说「没有要你拍板的」 */
  const [signedOut, setSignedOut] = useState(false);
  /** 停太久的一共几件（服务端的 counts.stuck_count） */
  const [stuckCount, setStuckCount] = useState<number | null>(null);
  const [more, setMore] = useState(false);
  const [sourceWarnings, setSourceWarnings] = useState<string[]>([]);
  /** 「关注」第一次读回来之前：总结句和卡片区都不写字（不先说「眼下没有要你拍板的」），用骨架 */
  const [attLoaded, setAttLoaded] = useState(false);
  const [focus, setFocus] = useState<Focus>(null);
  const [arrange, setArrange] = useState(false);
  /** 汇总格选中的那一类；null＝全都看（每类前几条） */
  const [tile, setTile] = useState<Group | null>(null);

  const loadAttention = useCallback(async () => {
    const r = await getAttention();
    const state = attentionReadState(r);
    setAttDown(state === 'down');
    setAttFailed(state === 'failed');
    setSignedOut(state === 'signed-out');
    setStuckCount(r.stuckCount);
    setMore(r.seatAsksMore);
    setSourceWarnings(r.sourceWarnings);
    setAttLoaded(true);
    setAttention(state === 'ok' ? r.items as AttentionItem[] : []);
  }, []);
  // 别处（侧栏、卡片）办完一件也跟着刷新
  useEffect(() => {
    const on = () => { void loadAttention(); };
    window.addEventListener(ATTENTION_CHANGED, on);
    return () => window.removeEventListener(ATTENTION_CHANGED, on);
  }, [loadAttention]);
  useEffect(() => { void loadAttention(); }, [loadAttention, admin]);
  useEffect(() => { void getAuthMe().then((m) => setName(m?.authenticated ? m.display_name || m.login || null : null)); }, []);

  const cols = type ? stageColumns(type) : [];
  const rows = useMemo(() => (type ? buildRows(type, objects, current ? attention : []) : []), [type, objects, current, attention]);
  const { active, ended } = splitRows(rows);
  const visibleFocus = current ? focus : null;
  // 总结句按全部条目算（不随点格筛选变）：能当场办的才算「等你拍板」
  const all = groupCards(attention, (x) => answerChoices(admin, x));
  const allElsewhere = splitElsewhereStale(all.elsewhere);
  const cards = filterAttention(attention, visibleFocus);
  const { now, proxy, stuck, elsewhere } = groupCards(cards, (x) => answerChoices(admin, x));
  const { active: activeElsewhere, stale: staleElsewhere } = splitElsewhereStale(elsewhere);
  const stuckN = stuckTotal(stuckCount, all.stuck.length);
  const card = (a: AttentionItem) => <DecisionCard key={`${a.source}:${a.source_id}`} item={a} admin={admin} onDone={() => undefined} />;
  const focusRow = visibleFocus ? rows.find((r) => r.id === visibleFocus.object) : null;
  // 汇总格：「轮到你」一格总在；代办、停太久、要到别处有件数才出（多数人没有，不摆一排 0）。停太久用服务端的总数，和总结句同数；点了格子筛选时按筛出来的算
  const stuckShown = visibleFocus ? stuck.length : stuckN;
  const tiles: Tile[] = [
    { key: 'now', icon: <ExclamationCircleOutlined />, tone: 'warning', count: now.length, label: '轮到你拍板', hint: '能当场办的' },
    ...(proxy.length > 0 ? [{ key: 'proxy', icon: <UserSwitchOutlined />, tone: 'info' as const, count: proxy.length, label: '你可以代办', hint: '别人的事' }] : []),
    ...(stuckShown > 0 ? [{ key: 'stuck', icon: <FieldTimeOutlined />, tone: 'danger' as const, count: stuckShown, label: '停太久', hint: '该追一下了' }] : []),
    ...(activeElsewhere.length > 0 ? [{ key: 'elsewhere', icon: <ExportOutlined />, tone: 'neutral' as const, count: activeElsewhere.length, label: '要到别处处理', hint: '在别的地方办' }] : []),
  ];
  // 选中的那一格不在了（办完最后一件、格子不出了）：清掉选择、回到全部；那一格以后再出现也不自动选回去。
  // 清掉之前的这一帧也按没选画（picked），不留一片空
  const tileKeys = tiles.map((t) => t.key).join(',');
  useEffect(() => { if (tile !== null && !tileKeys.split(',').includes(tile)) setTile(null); }, [tile, tileKeys]);
  const picked = tiles.some((t) => t.key === tile) ? tile : null;
  const show = (g: Group) => picked === null || picked === g;
  // 每类只列前几条；多出来的给一个入口，到「等你拍板」看全部（停太久、要到别处在卡片视图里分组）
  const moreLink = (g: Group, n: number, to: string) => n > PREVIEW
    ? <Link to={to} className="wm-more-link" data-testid={`home-more-${g}`}>还有 {n - PREVIEW} 条，到「等你拍板」看全部 →</Link> : null;
  const focusStage = visibleFocus ? cols.find((c) => c.code === visibleFocus.stage) : null;

  // 模板的页头是「页面名 + 一句说明」：问候语放在「全景」下面那行说明里，不再另起一个更大的一级标题（1.3.0）
  return <WmPage subTitle={<span data-testid="home-greeting">{greeting(new Date().getHours(), name)}</span>}
    extra={<Button type="primary" icon={<PlusOutlined />} onClick={() => setArrange(true)} data-testid="arrange-open">安排一件事</Button>}>
    <div className="wm-home">
      <Typography.Paragraph type="secondary" className="wm-home-sum" data-testid="home-summary" aria-busy={!attLoaded}>
        {!attLoaded ? null : attDown ? downLine(current ? rows : null) : attFailed ? failedLine(current ? rows : null, lastAttentionOkAt()) : signedOut ? DECIDE_SIGNED_OUT : sourceWarnings.length > 0 && attention.length === 0 ? PARTIAL_ATTENTION_EMPTY : current ? summaryLine(rows, all.now.length, allElsewhere.active.length, all.proxy.length, stuckN, allElsewhere.stale.length) : decideLine(all.now.length, allElsewhere.active.length, false, all.proxy.length, stuckN, allElsewhere.stale.length)}
      </Typography.Paragraph>
      {sourceWarnings.length > 0 && <Typography.Paragraph role="status" type="warning" data-testid="home-attention-degraded">{sourceWarnings.join('，')}。</Typography.Paragraph>}
      {attLoaded && !attDown && more && <Typography.Paragraph type="secondary" className="wm-caption" data-testid="home-more">{SEAT_ASKS_MORE}</Typography.Paragraph>}

      {/* 在走的线读到了却是 0 条：收成一行，不占首屏（产品形态研究 S4）；读不到、过期等照旧用框，要说明和重试 */}
      {(!current || current.objects.length === 0) && <LifecycleStatus {...lifecycle} admin={admin} label="在走的线" compact
        extra={current ? <Button type="link" size="small" loading={lifecycle.loading} onClick={lifecycle.retry}>刷新线路</Button> : undefined}
        filter={type?.name} last={previous ? { count: active.length, time: previous.time } : undefined} />}
      {current && current.objects.length > 0 && <Button type="link" size="small" loading={lifecycle.loading} onClick={lifecycle.retry}>刷新线路</Button>}
      {type && (previous || (current && current.objects.length > 0)) && <>
        <div className="wm-grid" data-testid="home-grid" style={{ gridTemplateColumns: `200px repeat(${cols.length}, minmax(96px, 1fr))` }}>
          <div className="wm-grid-h"><b>{type.name}</b><span>一条线一行</span></div>
          {cols.map((c) => <div key={c.code} className="wm-grid-h"><b>{c.name}</b></div>)}
          {current && active.length === 0 && <div className="wm-grid-empty">还没有在走的线。</div>}
          {active.map((r) => <div key={r.id} className="wm-grid-row" data-testid="home-row">
            <div className="wm-grid-obj">
              <b title={r.id}>{r.label}</b>
              <span className="wm-caption">{daysLabel(r.days)}{r.flags.map((f) => <Tag key={f} className="wm-ml-1">{f}</Tag>)}</span>
            </div>
            {r.cells.map((c) => {
              const on = visibleFocus?.object === r.id && visibleFocus.stage === c.stage;
              const cls = ['wm-cell', `wm-cell-${c.state}`, c.pending ? 'wm-cell-pending' : '', on ? 'wm-cell-on' : ''].filter(Boolean).join(' ');
              return <button type="button" key={c.stage} className={cls} data-testid="home-cell" disabled={!current} onClick={() => setFocus((f) => toggleFocus(f, { object: r.id, stage: c.stage }))}>
                {c.state === 'past' && <span className="wm-cell-done"><CheckOutlined /> 已走完</span>}
                {c.state === 'current' && <span className="wm-cell-cur">{r.terminal ? r.stageName : '走到这一步'}</span>}
                {c.state === 'future' && <span className="wm-cell-none">—</span>}
                {c.pending > 0 && <span className="wm-cell-badge">{c.pending} 件等你定</span>}
              </button>;
            })}
          </div>)}
        </div>
        {ended.length > 0 && <details className="wm-ended" data-testid="home-ended">
          <summary>已结束 {ended.length} 条</summary>
          <ul>{ended.map((r) => <li key={r.id}><b title={r.id}>{r.label}</b><span className="wm-caption">{r.stageName}</span></li>)}</ul>
        </details>}
        {current && <Typography.Text type="secondary" className="wm-caption">点任意一格，下面只看这条线这一步的事；再点一次回到全部。</Typography.Text>}
      </>}

      <div className="wm-sec-h">
        <h3>等你拍板</h3><span className="wm-sec-n" data-testid="home-decide-n">{attDown || attFailed ? '暂时取不到' : signedOut ? '—' : now.length}</span>
        {visibleFocus && <Typography.Text type="secondary" className="wm-caption">只看 {focusRow?.label ?? visibleFocus.object} · {focusStage?.name ?? visibleFocus.stage}（<button type="button" className="wm-link-btn" onClick={() => setFocus(null)}>看全部</button> · <button type="button" className="wm-link-btn" onClick={() => setArrange(true)}>就这一步安排一件事</button>）</Typography.Text>}
        <Link to="/attention" className="wm-sec-more">全部 →</Link>
      </div>
      {!attLoaded
        ? <div className="wm-home-box" data-testid="home-decide-loading"><Skeleton active paragraph={{ rows: 3 }} /></div>
        : attDown
        // 不用空态的图（那是「没有」的意思），写清是取不到
        ? <div className="wm-home-box wm-home-down" data-testid="home-decide-down"><DisconnectOutlined /><span>{DECIDE_DOWN}</span></div>
        : attFailed
        // 读不到也不用空态的图：写清读不到、上次读到是什么时候，给重试（重试会让侧栏角标和本页一起重读）
        ? <div className="wm-home-box wm-home-down" data-testid="home-decide-failed"><DisconnectOutlined /><span>{decideFailed(lastAttentionOkAt())}</span><Button size="small" onClick={() => attentionChanged()} data-testid="home-decide-retry">重试</Button></div>
        : signedOut
        ? <div className="wm-home-box" data-testid="home-decide-signed-out">{DECIDE_SIGNED_OUT}</div>
        : cards.length === 0
        ? <div className="wm-home-box"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={sourceWarnings.length ? PARTIAL_ATTENTION_EMPTY : focus ? '这一步没有要你拍板的。' : '眼下没有要你拍板的。'} /></div>
        : <>
          {/* 汇总格（产品形态研究 S2、S4）：先看每类几件；点一格只看那一类，再点一下回到全部。件数和总结句、侧栏角标同一口径 */}
          <FilterTiles testid="home-tiles" label="等你拍板的分类" value={picked} onChange={(k) => setTile(picked === k ? null : k as Group)} tiles={tiles} />
          {show('now') && now.length > 0 && <div className="wm-decisions" data-testid="decisions-now">{now.slice(0, PREVIEW).map(card)}</div>}
          {show('now') && moreLink('now', now.length, '/attention')}
          {show('proxy') && proxy.length > 0 && <>
            <div className="wm-sub-h">别人的事，你可以代办<span className="wm-sec-n">{proxy.length}</span></div>
            <div className="wm-decisions" data-testid="decisions-proxy">{proxy.slice(0, PREVIEW).map(card)}</div>
            {moreLink('proxy', proxy.length, '/attention')}
          </>}
          {show('stuck') && stuck.length > 0 && <>
            <div className="wm-sub-h">停太久的<span className="wm-sec-n">{stuck.length}</span></div>
            <div className="wm-decisions" data-testid="decisions-stuck">{stuck.slice(0, PREVIEW).map(card)}</div>
            {moreLink('stuck', stuck.length, '/attention?view=cards')}
          </>}
          {show('elsewhere') && activeElsewhere.length > 0 && <>
            <div className="wm-sub-h">要到别处处理的<span className="wm-sec-n">{activeElsewhere.length}</span></div>
            <div className="wm-decisions" data-testid="decisions-elsewhere">{activeElsewhere.slice(0, PREVIEW).map(card)}</div>
            {moreLink('elsewhere', activeElsewhere.length, '/attention?view=cards')}
          </>}
          {show('elsewhere') && staleElsewhere.length > 0 && <details className="wm-ended" data-testid="decisions-elsewhere-stale">
            <summary>陈旧（未指派 SOP 运行，超过 {STALE_UNASSIGNED_SOP_DAYS} 天） {staleElsewhere.length} 件</summary>
            <div className="wm-decisions">{staleElsewhere.map(card)}</div>
          </details>}
        </>}
    </div>
    <ArrangeDrawer open={arrange} onClose={() => setArrange(false)} preset={focus ? { object: focus.object, phase: focus.stage } : undefined}
      lines={active.map((r) => ({ id: r.id, label: r.label }))} stages={cols.map((c) => ({ code: c.code, name: c.name }))} />
  </WmPage>;
}
