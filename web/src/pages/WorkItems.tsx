/** 事项列表：最上面一排是视角（我安排的 / 我的 AI 员工手上的 / 我的团队的 / 全部，服务端按身份给哪些能用、各几件），
 *  切视角改地址里的 ?view=，刷新、分享链接回到同一个视角；视角里面按状态分组（等你拍板 / 在办 / 已结束 / 未派发）或按对象分组。
 *  数据来自 GET /api/work-items；最近变化的在前，游标翻页。
 *  各组角标用服务端给的按状态计数（覆盖整个可见范围），已取回的行不够时组底注明「已加载 x / 共 n」，页底「加载更多」。 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Alert, Badge, Button, Card, Checkbox, Collapse, Empty, Flex, Grid, List, Segmented, Skeleton, Space, Tag, Typography } from 'antd';
import { CheckCircleOutlined, CloseOutlined, ExclamationCircleOutlined, FileOutlined, HourglassOutlined, ReloadOutlined, RobotOutlined, SyncOutlined } from '@ant-design/icons';
import FilterTiles, { type Tile } from '../components/FilterTiles';
import WmPage from '../components/WmPage';
import RelTime from '../components/RelTime';
import { ATTENTION_CHANGED, api, getAttention, getLifecycleNameSources, getRosterTeams } from '../api';
import { adminActive, subscribeAdminToken } from '../admin-token';
import { answerChoices, workItemTurns, type AttentionItem } from '../attention-view';
import dayjs from 'dayjs';
import { STATE, WorkItemBody } from './WorkItem';
import { listDueTag, listPriorityTag, priorityColor } from '../work-item-extras';
import { TERMINAL } from '../work-item-view';
import { STATE_GROUPS, appendPage, byObject, byState, groupCount, groupOf, isDecideState, splitTest, objectName, phaseName, rowLine, rowTime, viewsFor, decideLabel, emptyText, OTHERS_GROUP, othersTurnLabel, splitDecide, avatarChar, lifecycleNames, urlFilter, NO_NAMES, type Names, type View, type ViewKey, type Who, type WorkItemListRow } from '../work-items-view';
import { rosterNames, seatNameOnly, speakerName } from '../people';

/** 列表行里「谁」只写名字（句柄在详情里才带）：席位查名册；来源标记 receiver:<区> 用承接席位顶上，别的去前缀 */
const whoFor = (roster: Record<string, string>): Who => ({
  seat: (x) => seatNameOnly(x, roster),
  actor: (x, seat) => speakerName(x, seat, roster),
});

type Mode = 'state' | 'object';
const MODE_KEY = 'wm-work-items-mode';
const savedMode = (): Mode => { try { return localStorage.getItem(MODE_KEY) === 'object' ? 'object' : 'state'; } catch { return 'state'; } };

/** turn：不轮到你时这一行等的是谁（「等别人处理」组用），有它就用中性色写它，代替状态名 */
/** 宽屏两栏（产品形态研究 S3 第二片）：选中的是哪一件、点了选哪一件。没有 onPick 就是窄屏，行照旧点进整页 */
const PickCtx = createContext<{ selected: string | null; onPick?: (id: string) => void }>({ selected: null });

function Row({ r, mode, who, names, turn }: { r: WorkItemListRow; mode: Mode; who: Who; names: Names; turn?: string }) {
  const { selected, onPick } = useContext(PickCtx);
  const seat = who.seat(r.seat ?? '');
  const st = STATE[r.state];
  const unread = Number(r.unread) || 0;
  // 期限：不限期的不显示；快到了、过期了用现有的提醒色（warning / error），不新加颜色
  const due = listDueTag(r, dayjs().format('YYYY-MM-DD'), TERMINAL.includes(r.state));
  const pri = listPriorityTag(r);
  const tags = <Space size="middle" align="center" wrap>
      {due ? <Tag color={due.tone ?? 'default'} data-testid="work-item-row-due" data-tone={due.tone ?? ''}>{due.text}</Tag> : null}
      {/* 优先级（#941 第 1a 步）：只标 P0、P1，P2、P3 是常态不占地方 */}
      {pri ? <Tag color={priorityColor(pri)} data-testid="work-item-row-priority">{pri}</Tag> : null}
      {mode === 'object' && phaseName(r.phase, names) ? <Tag>{phaseName(r.phase, names)}</Tag> : null}
      {turn ? <Tag data-testid="work-item-turn">{turn}</Tag> : <Tag color={st?.color ?? 'default'}>{st?.label ?? r.state}</Tag>}
      <RelTime value={rowTime(r)} />
    </Space>;
  const on = selected === r.id;
  // 两栏时整行可点，点了在右栏看这一件；标题仍是链接：按住 Ctrl、⌘ 或中键照样新开一页，直接点只选中不跳走
  return <List.Item data-testid="work-item-row" data-id={r.id} aria-current={on ? 'true' : undefined}
    className={onPick ? (on ? 'wm-wi-row on' : 'wm-wi-row') : undefined} onClick={onPick ? () => onPick(r.id) : undefined}
    extra={onPick ? undefined : tags}>
    <List.Item.Meta
      avatar={<span className={seat ? 'wm-avatar' : 'wm-avatar wm-avatar-none'} title={seat || '还没有席位'} aria-hidden="true">{avatarChar(seat) || (seat ? <RobotOutlined /> : null)}</span>}
      title={<Space size={6}>
        <Link to={`/work-items/${encodeURIComponent(r.id)}`}
          onClick={onPick ? (e) => { if (e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) e.preventDefault(); } : undefined}>{r.title || r.id}</Link>
        {unread > 0 ? <Badge count={unread} title={`${unread} 条未读的席位消息`} data-testid="work-item-unread" /> : null}
      </Space>}
      description={<>
        <Typography.Text type="secondary" ellipsis={{ tooltip: true }}>{rowLine(r, mode, who, names)}</Typography.Text>
        {onPick && <div className="wm-wi-row-tags">{tags}</div>}
      </>} />
  </List.Item>;
}

/** 组的件数：只有「等你拍板」用醒目的角标，其余用次要文字，免得满屏红点 */
function Count({ n, urgent }: { n: number; urgent?: boolean }) {
  return urgent && n > 0 ? <Badge count={n} /> : <Typography.Text type="secondary" className="wm-num">{n}</Typography.Text>;
}

function Rows({ rows, mode, empty, total, who, names, turnOf }: { rows: WorkItemListRow[]; mode: Mode; empty: string; total?: number; who: Who; names: Names; turnOf?: (r: WorkItemListRow) => string }) {
  if (!rows.length) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={total ? `还没加载到（共 ${total} 件，往下点「加载更多」）` : empty} />;
  return <>
    <List size="small" dataSource={rows} rowKey="id" renderItem={(r) => <Row r={r} mode={mode} who={who} names={names} turn={turnOf?.(r)} />} />
    {total !== undefined && total > rows.length ? <Typography.Text type="secondary" className="wm-caption">已加载 {rows.length} / 共 {total} 件</Typography.Text> : null}
  </>;
}

export default function WorkItems() {
  const [mode, setMode] = useState<Mode>(savedMode);
  const [rows, setRows] = useState<WorkItemListRow[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [total, setTotal] = useState(0);
  const [views, setViews] = useState<View[]>([]);
  const [view, setView] = useState<ViewKey | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [roster, setRoster] = useState<Record<string, string>>({});
  useEffect(() => { void getRosterTeams().then((t) => setRoster(rosterNames(t))); }, []);
  const who = useMemo(() => whoFor(roster), [roster]);
  const [names, setNames] = useState<Names>(NO_NAMES);
  // 哪些事项轮到你：和侧栏角标、全景同一份「关注」、同一个判法（isMyDecision）；读不到是 null，这时不标红
  const admin = useSyncExternalStore(subscribeAdminToken, adminActive);
  // undefined = 还在读（「等你拍板」那一组先用骨架，不先按状态数出一个数再改）；null = 读不到
  const [items, setItems] = useState<AttentionItem[] | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    const read = () => { void getAttention().then((a) => { if (live) setItems(a.status >= 200 && a.status < 300 ? a.items as unknown as AttentionItem[] : null); }); };
    read(); window.addEventListener(ATTENTION_CHANGED, read);
    return () => { live = false; window.removeEventListener(ATTENTION_CHANGED, read); };
  }, []);
  const turns = useMemo(() => (items ? workItemTurns(items, (x) => answerChoices(admin, x)) : null), [items, admin]);
  useEffect(() => { void getLifecycleNameSources().then((x) => setNames(lifecycleNames(x.types, x.objects))); }, []);

  // 地址里带的视角、席位（驾驶舱「AI 员工」点卡过来的）；这个视角对看的人还不能用（403）就退回不带，告诉一声
  const { search } = useLocation();
  const navigate = useNavigate();
  // 宽屏（≥ lg）左边清单、右边面板（产品形态研究 S3 第二片）；选中的那一件写进地址的 ?item=，刷新、分享回到同一件。
  // 不自动选第一件：打开详情会把未读的席位消息标成看过，要等人自己点
  const wide = !!Grid.useBreakpoint().lg;
  const [params, setParams] = useSearchParams();
  const selId = wide ? params.get('item') : null;
  const pick = useCallback((id: string | null) => setParams((prev) => {
    const next = new URLSearchParams(prev); if (id) next.set('item', id); else next.delete('item'); return next;
  }, { replace: true }), [setParams]);
  const pickCtx = useMemo(() => ({ selected: selId, onPick: wide ? (id: string) => pick(id) : undefined }), [selId, wide, pick]);
  const [filter, setFilter] = useState(() => urlFilter(search));
  // 只在视角、席位变了才换筛选：地址里别的参数（选中的 ?item=）变了不重新拉清单
  useEffect(() => { setFilter((cur) => { const nx = urlFilter(search); return cur.view === nx.view && cur.seat === nx.seat ? cur : nx; }); }, [search]);
  const [filterNote, setFilterNote] = useState('');
  /** 测试与演示（产品形态研究 S3）：默认不显示，开关和市场一样 */
  const [showTest, setShowTest] = useState(false);
  /** 汇总格选中的那一类；null＝都看。换视角时回到都看（别的视角未必有这一类） */
  const [tile, setTile] = useState<string | null>(null);
  const fetchPage = useCallback(async (after: string | null) => {
    setLoading(true); setError('');
    try {
      let page: Awaited<ReturnType<typeof api.listWorkItems>>;
      try { page = await api.listWorkItems({ ...filter, ...(after ? { cursor: after } : {}) }); }
      catch (e) {
        if (!(filter.view || filter.seat) || !/view_unavailable|seat|view_invalid/.test(e instanceof Error ? e.message : '')) throw e;
        setFilterNote('地址里要的视角你现在还看不了，先给你看能看的全部。');
        page = await api.listWorkItems(after ? { cursor: after } : {});
      }
      setRows((prev) => (after ? appendPage(prev, page.items) : page.items));
      if (!after) { setViews(viewsFor(page.views)); setView(page.view ?? null); }
      setCounts(page.counts ?? {}); setTotal(page.total ?? 0); setCursor(page.next_cursor); setLoaded(true);
    } catch (e) {
      const msg = e instanceof Error ? e.message : '读取失败';
      // 401 是没登录；身份服务连不上（502 identity_unavailable）由请求层（#641）换成「身份服务暂时连不上，稍后再试」，这里原样显示
      setError(/auth_required/.test(msg) ? '请先登录' : msg);
    } finally { setLoading(false); }
  }, [filter]);
  useEffect(() => { setFilterNote(''); void fetchPage(null); }, [fetchPage]);

  const changeMode = (m: Mode) => { setMode(m); try { localStorage.setItem(MODE_KEY, m); } catch { /* 存不了就只在本页有效 */ } };
  useEffect(() => { setTile(null); }, [view]);
  // 藏起测试与演示：轮到你拍板的不藏（侧栏角标、全景都数它）。各组件数从服务端的总数里扣掉藏起的（只扣已加载的里认出来的）
  const { shown, hidden, hiddenBy } = useMemo(() => splitTest(rows, showTest, turns?.mine), [rows, showTest, turns]);
  const grouped = byState(shown);
  const countOf = (key: string) => Math.max(0, groupCount(counts, key) - (hiddenBy[key] ?? 0));
  const sp = turns ? splitDecide(shown, turns.mine, countOf('decide')) : null;
  // 汇总格（产品形态研究 S2、S3）：按状态分几类，点一格只看那一类，再点一下回到都看。
  // 「等你拍板」一格总在，数字和侧栏角标同一个；读不到「关注」时分不出轮到谁，整类叫「等拍板」、用中性色
  const tiles: Tile[] = [
    items === undefined ? { key: 'decide', icon: <ExclamationCircleOutlined />, tone: 'warning', count: '…', label: '等你拍板', hint: '正在读' }
      : sp ? { key: 'decide', icon: <ExclamationCircleOutlined />, tone: 'warning', count: sp.mineCount, label: '等你拍板', hint: '能当场办的' }
      : { key: 'decide', icon: <ExclamationCircleOutlined />, tone: 'neutral', count: countOf('decide'), label: '等拍板', hint: '分不出轮到谁' },
    ...(sp && sp.othersCount > 0 ? [{ key: 'others', icon: <HourglassOutlined />, tone: 'neutral' as const, count: sp.othersCount, label: OTHERS_GROUP.title, hint: '行里写着等谁' }] : []),
    { key: 'doing', icon: <SyncOutlined />, tone: 'info', count: countOf('doing'), label: '在办', hint: '席位在做' },
    { key: 'closed', icon: <CheckCircleOutlined />, tone: 'neutral', count: countOf('closed'), label: '已结束', hint: '已经收口' },
    ...(countOf('draft') > 0 ? [{ key: 'draft', icon: <FileOutlined />, tone: 'neutral' as const, count: countOf('draft'), label: '未派发', hint: '只通知的' }] : []),
  ];
  // 选中的那一格不在了（办完最后一件、格子不出了）：清掉选择、回到全部；那一格以后再出现也不自动选回去。
  // 清掉之前的这一帧也按没选画（picked），不留一片空
  const tileKeys = tiles.map((t) => t.key).join(',');
  useEffect(() => { if (tile !== null && !tileKeys.split(',').includes(tile)) setTile(null); }, [tile, tileKeys]);
  const picked = tiles.some((t) => t.key === tile) ? tile : null;
  const show = (key: string) => picked === null || picked === key;
  /** 一行归哪一格：等拍板的几种状态里，轮到你的归「等你拍板」，别人的归「等别人处理」 */
  const tileOf = (r: WorkItemListRow) => (isDecideState(r.state) ? (turns && !turns.mine.has(r.id) ? 'others' : 'decide') : groupOf(r.state));
  // 已经全加载、却一件都没剩：这个视角里只有测试与演示，说清楚、给一个显示的入口
  const onlyTest = loaded && total > 0 && !error && shown.length === 0 && hidden.length > 0 && !cursor;

  // 清单本体：按状态分组（或按对象）、加载更多；两栏时放左边，窄屏照旧整页一列
  const listBody = <PickCtx.Provider value={pickCtx}>
      {loaded && total > 0 && !onlyTest && mode === 'state' ? STATE_GROUPS.flatMap((g) => {
        const n = countOf(g.key);
        if (g.key === 'decide') {
          if (!show('decide') && !show('others')) return [];
          if (items === undefined) return show('decide') ? [<Card key="decide" size="small" data-testid="work-items-group-decide-loading" title={g.title}><Skeleton active title={false} paragraph={{ rows: 2 }} /></Card>] : [];
          // 「等你拍板」只放轮到你、能当场办的，红色数就是它；别人的另成「等别人处理」，写清等谁，中性色。
          // 读不到「关注」时分不出来：整组叫「等拍板」，不标红
          if (!turns || !sp) return show('decide') ? [<Card key="decide" size="small" data-testid="work-items-group-decide" title={<Space size={6}><span>等拍板</span><Count n={n} /></Space>}>
            <Rows rows={grouped.decide} mode="state" empty={g.empty} total={n} who={who} names={names} /></Card>] : [];
          const label = (r: WorkItemListRow) => othersTurnLabel(r.state, String(turns.byItem.get(r.id)?.creator?.display_name ?? ''));
          return [
            ...(show('decide') ? [<Card key="decide" size="small" data-testid="work-items-group-decide" title={<Space size={6}><span>{g.title}</span><Count n={sp.mineCount} urgent /></Space>}>
              <Rows rows={sp.mine} mode="state" empty={g.empty} who={who} names={names} /></Card>] : []),
            ...(show('others') && sp.othersCount > 0 ? [<Card key="others" size="small" data-testid="work-items-group-others" title={<Space size={6}><span>{OTHERS_GROUP.title}</span><Count n={sp.othersCount} /></Space>}>
              <Rows rows={sp.others} mode="state" empty={OTHERS_GROUP.empty} total={sp.othersCount} who={who} names={names} turnOf={label} /></Card>] : []),
          ];
        }
        if (!show(g.key)) return [];
        const head = <Space size={6}><span>{g.title}</span><Count n={n} /></Space>;
        const body = <Rows rows={grouped[g.key]} mode="state" empty={g.empty} total={n} who={who} names={names} />;
        // 平时折着的组（未派发），点了它那一格就直接展开
        return [g.collapsed && picked !== g.key
          ? <Collapse key={g.key} data-testid={`work-items-group-${g.key}`} items={[{ key: g.key, label: head, children: body }]} />
          : <Card key={g.key} size="small" title={head} data-testid={`work-items-group-${g.key}`}>{body}</Card>];
      }) : null}
      {loaded && total > 0 && !onlyTest && mode === 'object' ? byObject(picked ? shown.filter((r) => tileOf(r) === picked) : shown).map((g) => (
        <Card key={g.object || '-'} size="small" data-testid="work-items-object"
          title={<Space size={6}><span>{g.object ? objectName(g.object, names) : '没关联对象'}</span><Count n={g.rows.length} /></Space>}>
          <Rows rows={g.rows} mode="object" empty="这条线上现在没有事项" who={who} names={names} />
        </Card>
      )) : null}
      {loaded && cursor ? <Flex justify="center">
        <Button loading={loading} onClick={() => void fetchPage(cursor)} data-testid="work-items-more">加载更多（已加载 {rows.length} / 共 {total} 件）</Button>
      </Flex> : null}
      {loaded && mode === 'object' && cursor ? <Typography.Text type="secondary" className="wm-caption">按对象分组只数已加载的事项；要看全部，先加载完。</Typography.Text> : null}
  </PickCtx.Provider>;
  // 右栏：选中的那一件（复用整页的详情内容，换一件就重新挂载）；还没选时说一句怎么用
  const detail = selId
    ? <WorkItemBody key={selId} id={selId} panel onChanged={() => void fetchPage(null)}
      onMarkedRead={() => setRows((rs) => rs.map((r) => (r.id === selId ? { ...r, unread: 0 } : r)))}
      frame={({ title, loading: busy, reload, content }) => <>
        <div className="wm-wi-detail-head">
          <Typography.Text strong className="wm-wi-detail-title" ellipsis={{ tooltip: title }} data-testid="work-item-panel-title">{title ?? '事项'}</Typography.Text>
          <Space size={2}>
            <Button size="small" type="text" icon={<ReloadOutlined />} loading={busy} onClick={reload} aria-label="刷新这一件" data-testid="work-item-panel-reload" />
            <Link to={`/work-items/${encodeURIComponent(selId)}`} data-testid="work-item-panel-open">打开整页 →</Link>
            <Button size="small" type="text" icon={<CloseOutlined />} onClick={() => pick(null)} aria-label="关上这一件" data-testid="work-item-panel-close" />
          </Space>
        </div>
        {content}
      </>} />
    : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="点左边一件，在这里看详情、就地处理" data-testid="work-item-panel-empty" />;

  return <WmPage
    extra={<Button icon={<ReloadOutlined />} loading={loading} onClick={() => void fetchPage(null)}>刷新</Button>}>
    <Flex vertical gap="middle">
      {filter.seat && !filterNote && <Typography.Text type="secondary" data-testid="work-items-url-filter">
        只看这个 AI 员工手上的：{seatNameOnly(filter.seat, roster)} · <a onClick={() => navigate(`/work-items?view=${view ?? 'seats'}`)}>看这个视角的全部</a>
      </Typography.Text>}
      {filterNote && <Alert type="info" showIcon closable message={filterNote} data-testid="work-items-url-filter-note" onClose={() => setFilterNote('')} />}
      {/* 视角在最上面一排；「按状态 / 按对象」是视角里面的分组 */}
      {/* 只出能用的视角；切换改地址（去掉按席位的筛选），件数是这个视角的全部 */}
      <div className="wm-view-row" role="tablist" aria-label="视角" data-testid="work-items-views">
        {views.map((v) => <button type="button" role="tab" key={v.key} aria-selected={v.key === view} className={v.key === view ? 'wm-view on' : 'wm-view'} data-testid={`work-items-view-${v.key}`}
          onClick={() => { if (v.key !== view || filter.seat) navigate(`/work-items?view=${v.key}`); }}>{v.label}<i>{v.count}</i>
          {/* 这个视角里有几件等你拍板：只在大于 0 时出红数（侧栏角标是总数，各页签不相加） */}
          {v.decide > 0 && <span className="wm-view-decide" data-testid={`work-items-view-decide-${v.key}`} aria-label={decideLabel(v.decide)} title={decideLabel(v.decide)}>{v.decide}</span>}</button>)}
        <span className="wm-view-group">
          {/* 和市场一样的开关；藏了几件写在旁边，不悄悄丢 */}
          <Checkbox checked={showTest} onChange={(e) => setShowTest(e.target.checked)} data-testid="work-items-test-toggle">显示测试与演示</Checkbox>
          {hidden.length > 0 && <Typography.Text type="secondary" className="wm-caption" data-testid="work-items-test-hidden">
            {cursor ? `已加载的里藏了 ${hidden.length} 件` : `已藏 ${hidden.length} 件`}</Typography.Text>}
          <Typography.Text type="secondary" className="wm-caption">分组</Typography.Text>
          <Segmented<Mode> size="small" value={mode} onChange={changeMode} data-testid="work-items-mode"
            options={[{ label: '按状态', value: 'state' }, { label: '按对象', value: 'object' }]} />
        </span>
      </div>
      {error && <Alert type="error" showIcon message={error} />}
      {/* 第一页回来之前：骨架，不留白、也不先说「没有」 */}
      {!loaded && !error ? <Card data-testid="work-items-loading"><Skeleton active paragraph={{ rows: 5 }} /></Card> : null}
      {loaded && total === 0 && !error ? <Card data-testid="work-items-empty"><Empty description={emptyText(view, filter.seat)} /></Card> : null}
      {onlyTest ? <Card data-testid="work-items-only-test"><Empty description={`这个视角里只有测试与演示（${hidden.length} 件），已经藏起来了`}>
        <Button onClick={() => setShowTest(true)} data-testid="work-items-only-test-show">显示测试与演示</Button></Empty></Card> : null}
      {loaded && total > 0 && !onlyTest ? <FilterTiles testid="work-items-tiles" label="按状态看" value={picked} onChange={(k) => setTile(picked === k ? null : k)} tiles={tiles} /> : null}
      {wide && loaded && total > 0 && !onlyTest
        ? <div className="wm-one wm-wi" data-testid="work-items-workspace">
          <div className="wm-wi-list"><Flex vertical gap="middle">{listBody}</Flex></div>
          <section className="wm-one-detail wm-wi-detail" aria-label="这一件" data-testid="work-item-panel">{detail}</section>
        </div>
        : listBody}
    </Flex>
  </WmPage>;
}
