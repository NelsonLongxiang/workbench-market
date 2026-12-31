/** 全景（首页）：打开就是手上的事（属主 2026-12-24 的 OA 产品设计规范，docs/04 的 4.6）。
 *  市场属主接通了节点的：一句总结 → 一张单子「要你动手」，凡是等他本人的都在上面（components/TodoList.tsx）→ 他可以代办的、停太久的 → 别的会话替他答了的 → 说完了他还没看的会话 → 接着用的台。
 *  别的人：一句总结 → 等他拍板的，最急的几张卡，当场办 → 接着用的台。都没有：最近用的那个台放大，点一下回到原处。
 *  数据：市场自己的「关注」；会话只有市场属主有，和「会话」页读的是同一份（web/src/use-sessions.ts），别的人一条请求都不发。
 *  原来总结句下面的「在走的线」表（对象 × 阶段，数据来自生命周期只读接口）随生命周期全景一起清退（属主 2026-12-21：
 *  生产上没有在走的线、数据源都已过期），点格筛选和「刷新线路」一并撤掉。页头的「安排一件事」也收起了（属主 2026-12-23）。 */
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import { Button, Skeleton, Typography } from 'antd';
import { DisconnectOutlined, ExclamationCircleOutlined, UserSwitchOutlined, FieldTimeOutlined, ExportOutlined } from '@ant-design/icons';
import FilterTiles, { type Tile } from '../components/FilterTiles';
import WmPage from '../components/WmPage';
import DecisionCard from '../components/DecisionCard';
import HomeTalks, { HomeAnswered } from '../components/HomeTalks';
import HomeTimers from '../components/HomeTimers';
import { LostPicks } from '../components/QuestionCard';
import TodoList from '../components/TodoList';
import ContinueWith, { useRecent } from '../components/Recent';
import { adminActive, subscribeAdminToken } from '../admin-token';
import { ATTENTION_CHANGED, attentionChanged, getAttention, getAuthMe, lastAttentionOkAt } from '../api';
import { PARTIAL_ATTENTION_EMPTY, SEAT_ASKS_MORE, STALE_UNASSIGNED_SOP_DAYS, answerChoices, attentionReadState, groupCards, isMine, splitElsewhereStale, stuckTotal, type AttentionItem } from '../attention-view';
import { greeting, decideLine, decideFailed, DECIDE_DOWN, DECIDE_DOWN_SHORT, DECIDE_SIGNED_OUT, type Talks } from '../home-view';
import { pageShown } from '../page-stalls';
import { noticesOf } from '../schedule-view';
import { noteReplied, parts, placesOf, stillAsked, withSeen } from '../sessions-view';
import { decideTodos, handledOf, inOrder, olderCount, todoLine } from '../todo-view';
import { useTimers } from '../use-schedules';
import { useSessions } from '../use-sessions';

/** 全景每一类只列最急的几条，其余到「等你拍板」看全部；说完了他还没看的会话最多几行 */
const PREVIEW = 3, NEWS = 5;
type Group = 'now' | 'proxy' | 'stuck' | 'elsewhere';

export default function Home() {
  const recent = useRecent();
  const admin = useSyncExternalStore(subscribeAdminToken, adminActive);
  const [name, setName] = useState<string | null>(null);
  /** 是不是市场属主：会话只给他列，null 是还在问 */
  const [owner, setOwner] = useState<boolean | null>(null);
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
  useEffect(() => {
    void getAuthMe().then((m) => {
      setName(m?.authenticated ? m.display_name || m.login || null : null);
      setOwner(!!m?.authenticated && !!m.roles?.some((r) => r.id === 'owner'));
    }, () => setOwner(false));
  }, []);

  // 会话：钉住的在这里不另算一类，照样按在等他、说完了没看过分
  const { lists, problem, rows, todos, older, marks, change, settled, seeking, again, draftsAgain } = useSessions(owner === true);
  /** 各台机器的定时，该跑没跑的、刚被停下的 */
  const timers = useTimers(lists), ticks = noticesOf(timers.all ?? [], marks.seen);
  const look = { marks: { ...marks, pins: [] } }, mine = rows.map((r) => stillAsked(r, look)), done = handledOf(mine);
  /** 别的会话替他答了的，自成一段：同一个会话不在「说完了你还没看」里再摆一遍 */
  const news = parts(mine, look).find((g) => g.part === 'unread')?.rows.filter((r) => !r.handled) ?? [];
  /** 接通了、这会儿没读到的机器；上次读到过的，上面摆的是那时候的 */
  const missed = (lists ?? []).filter((l) => l.node.paired && (l.problem || l.sessions === null));
  /** 读到了，可那台还说不出有没有配对在等他点的：不当成没有 */
  const mute = (lists ?? []).filter((l) => l.node.paired && l.sessions && !l.problem && !l.clicks);
  /** 一台都没登记、一台都没接通，或者轮不到他看的：没有「要你动手」这张单子，还是「等你拍板」。连有几台都还没问到的，照实说还在读 */
  const talks: Talks | undefined = todos ? { news: news.length, done: done.length, timers: ticks.length, older: olderCount(older), missed: missed.length, seeking } : owner && !lists && !problem?.unavailable ? { news: 0, missed: 0, ...(problem ? { down: true } : { busy: true }) } : undefined;

  // 总结句、汇总格和卡片用同一份分组：能当场办的才算「等你拍板」
  const choices = (x: AttentionItem) => answerChoices(admin, x), { now, proxy, stuck, elsewhere } = groupCards(attention, choices);
  const { active: activeElsewhere, stale: staleElsewhere } = splitElsewhereStale(elsewhere);
  /** 「要你动手」这张单子：会话那边的几样，和「关注」里等他本人的，排在一起。别人的事、停太久的在单子下面另列 */
  const hands = talks && inOrder([...(todos ?? []), ...decideTodos(attention, choices)]), others = hands ? activeElsewhere.filter((x) => !isMine(x)) : activeElsewhere;
  const stuckN = stuckTotal(stuckCount, stuck.length);
  const card = (a: AttentionItem) => <DecisionCard key={`${a.source}:${a.source_id}`} item={a} admin={admin} onDone={() => undefined} />;
  // 汇总格：有件数的才出一格（不摆 0）。停太久用服务端的总数，和总结句同数
  const tiles: Tile[] = [
    ...(now.length > 0 ? [{ key: 'now', icon: <ExclamationCircleOutlined />, tone: 'warning' as const, count: now.length, label: '轮到你拍板', hint: '能当场办的' }] : []),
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

  /** 该读的都读到了。会话要都看清了、或者等够了才摆：这里的按钮点了就发出去，不能刚摆上又往下挪 */
  const ready = attLoaded && (owner === false || (owner === true && settled && timers.settled));
  useEffect(() => { if (ready) pageShown('home'); }, [ready]);
  /** 等你拍板的一件也没有，这一块就不摆；会话也没有，首屏给「接着用」 */
  const decides = attDown || attFailed || signedOut || attention.length > 0, idle = !decides && !hands?.length && !older.length && !news.length && !done.length && !ticks.length;
  /** 「关注」读不到、只读到一部分时，单子上还有的照说有几件 */
  const known = hands?.length ? todoLine(hands.length, talks!) : '';
  const summary = !ready ? null : signedOut ? DECIDE_SIGNED_OUT : attDown ? known + DECIDE_DOWN_SHORT : attFailed ? known + decideFailed(lastAttentionOkAt())
    : sourceWarnings.length > 0 && attention.length === 0 ? known + PARTIAL_ATTENTION_EMPTY
    : hands ? todoLine(hands.length, talks!, { proxy: proxy.length, others: others.length, stuck: stuckN, stale: staleElsewhere.length })
    : decideLine(now.length, activeElsewhere.length, proxy.length, stuckN, staleElsewhere.length);
  const trouble = attDown
    // 写清是取不到，不是没有
    ? <div className="wm-home-box wm-home-down" data-testid="home-decide-down"><DisconnectOutlined /><span>{DECIDE_DOWN}</span></div>
    : attFailed
    // 写清读不到、上次读到是什么时候，给重试（重试会让侧栏角标和本页一起重读）
    ? <div className="wm-home-box wm-home-down" data-testid="home-decide-failed"><DisconnectOutlined /><span>{decideFailed(lastAttentionOkAt())}</span><Button size="small" onClick={() => attentionChanged()} data-testid="home-decide-retry">重试</Button></div>
    : signedOut && <div className="wm-home-box wm-go-none" data-testid="home-decide-signed-out"><span>{DECIDE_SIGNED_OUT}</span><Link to="/login" className="wm-go-btn">去登录</Link></div>;

  // 页头一句话：问候，加上现在有几件要他动手、几件等着拍板。只在这里说一遍
  return <WmPage subTitle={<><span data-testid="home-greeting">{greeting(new Date().getHours(), name)}</span><span data-testid="home-summary" aria-busy={!ready}>{summary}</span></>}>
    <LostPicks rows={rows} />
    <div className="wm-home">
      {sourceWarnings.length > 0 && <Typography.Paragraph role="status" type="warning" data-testid="home-attention-degraded">{sourceWarnings.join('，')}。</Typography.Paragraph>}
      {attLoaded && !attDown && more && <Typography.Paragraph type="secondary" className="wm-caption" data-testid="home-more">{SEAT_ASKS_MORE}</Typography.Paragraph>}
      {/* 几样都读到了再画：先画一样、另一样再挤进来，手上正要点的会跳走 */}
      {!ready || recent === null
        ? <div className="wm-home-box" data-testid="home-decide-loading"><Skeleton active paragraph={{ rows: 3 }} /></div>
        : idle ? <ContinueWith items={recent} />
        : <>
          {hands && <><TodoList items={hands} older={older} admin={admin} again={draftsAgain} onTaken={again} change={change} onReplied={({ row, need }, picked) => { change((m) => withSeen(m, noteReplied(row, need, picked))); again(row.node); }} />{trouble && <div className="wm-todo-trouble">{trouble}</div>}</>}
          {decides && <>{!hands && <><div className="wm-sec-h">
            <h3>等你拍板</h3><span className="wm-sec-n" data-testid="home-decide-n">{attDown || attFailed ? '暂时取不到' : signedOut ? '—' : now.length}</span>
            <Link to="/attention" className="wm-sec-more">全部 →</Link>
          </div>
          {trouble}
          {/* 汇总格：不止一类才出，点一格只看那一类，再点一下回到全部。件数和总结句、侧栏角标同一口径 */}
          {tiles.length > 1 && <FilterTiles testid="home-tiles" label="等你拍板的分类" value={picked} onChange={(k) => setTile(picked === k ? null : k as Group)} tiles={tiles} />}
          {show('now') && now.length > 0 && <div className="wm-decisions" data-testid="decisions-now">{now.slice(0, PREVIEW).map(card)}</div>}
          {show('now') && moreLink('now', now.length, '/attention')}</>}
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
          {show('elsewhere') && others.length > 0 && <>
            <div className="wm-sub-h">要到别处处理的<span className="wm-sec-n">{others.length}</span></div>
            <div className="wm-decisions" data-testid="decisions-elsewhere">{others.slice(0, PREVIEW).map(card)}</div>
            {moreLink('elsewhere', others.length, '/attention?view=cards')}
          </>}
          {show('elsewhere') && staleElsewhere.length > 0 && <details className="wm-ended" data-testid="decisions-elsewhere-stale">
            <summary>陈旧（未指派 SOP 运行，超过 {STALE_UNASSIGNED_SOP_DAYS} 天） {staleElsewhere.length} 件</summary>
            <div className="wm-decisions">{staleElsewhere.map(card)}</div>
          </details>}</>}
          <HomeAnswered items={done} change={change} />
          <HomeTalks rows={news} max={NEWS} />
          <HomeTimers items={ticks} change={change} />
          <ContinueWith items={recent} beside={attention.length > 0 || signedOut || !!hands?.length || older.length > 0 || news.length > 0 || done.length > 0 || ticks.length > 0} />
        </>}
      {ready && recent !== null && missed.length > 0 && <Typography.Paragraph type="secondary" className="wm-caption wm-talks-missed" data-testid="home-talks-missed">
        {missed.map((l) => placesOf(lists!).get(l.node.id)!.where).join('、')} 的会话这会儿没读到{missed.some((l) => l.sessions) ? '，上面列的是上次读到的' : ''}。</Typography.Paragraph>}
      {ready && recent !== null && mute.length > 0 && <Typography.Paragraph type="secondary" className="wm-caption wm-talks-missed" data-testid="home-clicks-unknown">
        {mute.length < lists!.filter((l) => l.node.paired).length && `${mute.map((l) => placesOf(lists!).get(l.node.id)!.where).join('、')} 上`}有没有程序在等你点「允许」，这里还看不到，要等那边升级。</Typography.Paragraph>}
    </div>
  </WmPage>;
}
