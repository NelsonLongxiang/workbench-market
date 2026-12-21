/** 全景（首页，产品化原型 #/home）：问候语 + 一句总结 → 等你拍板（汇总格 + 每类前几条）。数据：市场自己的「关注」。
 *  原来总结句下面的「在走的线」表（对象 × 阶段，数据来自生命周期只读接口）随生命周期全景一起清退（属主 2026-12-21：
 *  生产上没有在走的线、数据源都已过期），点格筛选和「刷新线路」一并撤掉。「安排一件事」在页头。 */
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import { Button, Empty, Skeleton, Typography } from 'antd';
import { PlusOutlined, DisconnectOutlined, ExclamationCircleOutlined, UserSwitchOutlined, FieldTimeOutlined, ExportOutlined } from '@ant-design/icons';
import FilterTiles, { type Tile } from '../components/FilterTiles';
import WmPage from '../components/WmPage';
import DecisionCard from '../components/DecisionCard';
import ArrangeDrawer from '../components/ArrangeDrawer';
import { adminActive, subscribeAdminToken } from '../admin-token';
import { ATTENTION_CHANGED, attentionChanged, getAttention, getAuthMe, lastAttentionOkAt } from '../api';
import { PARTIAL_ATTENTION_EMPTY, SEAT_ASKS_MORE, STALE_UNASSIGNED_SOP_DAYS, answerChoices, attentionReadState, groupCards, splitElsewhereStale, stuckTotal, type AttentionItem } from '../attention-view';
import { greeting, decideLine, decideFailed, DECIDE_DOWN, DECIDE_DOWN_SHORT, DECIDE_SIGNED_OUT } from '../home-view';

/** 全景每一类只列前几条（产品形态研究 5.1 B：总览加入口），其余到「等你拍板」看全部 */
const PREVIEW = 3;
type Group = 'now' | 'proxy' | 'stuck' | 'elsewhere';

export default function Home() {
  const admin = useSyncExternalStore(subscribeAdminToken, adminActive);
  const [name, setName] = useState<string | null>(null);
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

  // 总结句、汇总格和卡片用同一份分组：能当场办的才算「等你拍板」
  const { now, proxy, stuck, elsewhere } = groupCards(attention, (x) => answerChoices(admin, x));
  const { active: activeElsewhere, stale: staleElsewhere } = splitElsewhereStale(elsewhere);
  const stuckN = stuckTotal(stuckCount, stuck.length);
  const card = (a: AttentionItem) => <DecisionCard key={`${a.source}:${a.source_id}`} item={a} admin={admin} onDone={() => undefined} />;
  // 汇总格：「轮到你」一格总在；代办、停太久、要到别处有件数才出（多数人没有，不摆一排 0）。停太久用服务端的总数，和总结句同数
  const tiles: Tile[] = [
    { key: 'now', icon: <ExclamationCircleOutlined />, tone: 'warning', count: now.length, label: '轮到你拍板', hint: '能当场办的' },
    ...(proxy.length > 0 ? [{ key: 'proxy', icon: <UserSwitchOutlined />, tone: 'info' as const, count: proxy.length, label: '你可以代办', hint: '别人的事' }] : []),
    ...(stuckN > 0 ? [{ key: 'stuck', icon: <FieldTimeOutlined />, tone: 'danger' as const, count: stuckN, label: '停太久', hint: '该追一下了' }] : []),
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

  // 模板的页头是「页面名 + 一句说明」：问候语放在「全景」下面那行说明里，不再另起一个更大的一级标题（1.3.0）
  return <WmPage subTitle={<span data-testid="home-greeting">{greeting(new Date().getHours(), name)}</span>}
    extra={<Button type="primary" icon={<PlusOutlined />} onClick={() => setArrange(true)} data-testid="arrange-open">安排一件事</Button>}>
    <div className="wm-home">
      <Typography.Paragraph type="secondary" className="wm-home-sum" data-testid="home-summary" aria-busy={!attLoaded}>
        {!attLoaded ? null : attDown ? DECIDE_DOWN_SHORT : attFailed ? decideFailed(lastAttentionOkAt()) : signedOut ? DECIDE_SIGNED_OUT : sourceWarnings.length > 0 && attention.length === 0 ? PARTIAL_ATTENTION_EMPTY : decideLine(now.length, activeElsewhere.length, proxy.length, stuckN, staleElsewhere.length)}
      </Typography.Paragraph>
      {sourceWarnings.length > 0 && <Typography.Paragraph role="status" type="warning" data-testid="home-attention-degraded">{sourceWarnings.join('，')}。</Typography.Paragraph>}
      {attLoaded && !attDown && more && <Typography.Paragraph type="secondary" className="wm-caption" data-testid="home-more">{SEAT_ASKS_MORE}</Typography.Paragraph>}

      <div className="wm-sec-h">
        <h3>等你拍板</h3><span className="wm-sec-n" data-testid="home-decide-n">{attDown || attFailed ? '暂时取不到' : signedOut ? '—' : now.length}</span>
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
        : attention.length === 0
        ? <div className="wm-home-box"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={sourceWarnings.length ? PARTIAL_ATTENTION_EMPTY : '眼下没有要你拍板的。'} /></div>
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
    <ArrangeDrawer open={arrange} onClose={() => setArrange(false)} />
  </WmPage>;
}
