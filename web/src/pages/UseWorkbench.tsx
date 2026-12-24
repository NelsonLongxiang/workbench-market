import { useEffect, useState, useSyncExternalStore } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useRequest } from 'ahooks';
import { App, Button, Result, Space, Spin, Tag, Tooltip, Typography } from 'antd';
import { ExportOutlined, ReloadOutlined } from '@ant-design/icons';
import { adminActive, subscribeAdminToken } from '../admin-token';
import { api, getAuthMe, getBenchEntry, getMarketSettings } from '../api';
import StatusBadge from '../components/StatusBadge';
import GoFrame from '../components/GoFrame';
import { RecentMark } from '../components/Recent';
import UseTopBar from '../components/UseTopBar';
import { BENCH_DENIED_TEXT, BENCH_DENIED_TITLE, benchAskText, benchUseRef, benchUseText, isPatrolOff } from '../bench-link-view';
import { USE_SELF_TEXT, pointsAtMarket } from '../embed-guard';
import { tabTitle, useTabTitle } from '../tab-title';
import { personLabel } from '../people';

function usePatrolOff(): boolean {
  const [patrolOff, setPatrolOff] = useState(false);
  useEffect(() => {
    let live = true;
    void getMarketSettings().then((r) => {
      if (live && r.status >= 200 && r.status < 300) setPatrolOff(isPatrolOff(r.body));
    });
    return () => { live = false; };
  }, []);
  return patrolOff;
}

/** 取这张卡片，浏览器标签写成它的名字 */
function useCard(id: number) {
  const req = useRequest(() => api.getWorkbench(id), { manual: false });
  useTabTitle(tabTitle([req.data?.name]));
  return req;
}

// 这个函数里只放变量和提前返回，别的语句写到外面去：嵌进来的地址只能由卡片编号得出，scripts/portal-call-chain-test.mjs 守着
export default function UseWorkbench() {
  const { id } = useParams();
  const nav = useNavigate();
  const { message } = App.useApp();
  const [frameKey, setFrameKey] = useState(0);
  const [checking, setChecking] = useState(false);
  const patrolOff = usePatrolOff();
  const admin = useSyncExternalStore(subscribeAdminToken, adminActive); // 检测会改在线状态，只有管理员能点；别人看状态、重新载入

  const req = useCard(Number(id));

  if (req.loading) {
    return (
      <div className="wm-use-loading">
        <Spin size="large" />
      </div>
    );
  }
  // 不在了和这会儿读不到是两回事：读不到时别说「不存在」，给「再试一次」
  if ((req.error as { status?: number } | undefined)?.status === 404) {
    return (
      <div data-testid="use-missing">
        <RecentMark path={`/use/${id}`} />
        <Result
          status="404"
          title="工作台不存在"
          subTitle="这张卡片已经删掉了，或者地址不对。"
          extra={
            <Button type="primary" onClick={() => nav('/')}>
              返回全景
            </Button>
          }
        />
      </div>
    );
  }
  if (req.error || !req.data) {
    return (
      <div data-testid="use-unreadable">
        <Result status="warning" title="这个台这会儿读不到" subTitle={req.error?.message}
          extra={<Space><Button type="primary" onClick={() => req.refresh()}>再试一次</Button><Button onClick={() => nav('/')}>返回全景</Button></Space>} />
      </div>
    );
  }

  const w = req.data;
  // #1086：卡片地址是本站的 /use/<台>：这是一个数据视图台，还没对应到这张卡片。写明下一步；管理层带一个去台上的按钮（不在这里直接跳——入口按卡片 id 判权）
  const benchRef = benchUseRef(w.url, window.location.origin);
  if (benchRef !== null) {
    return <UseBenchHint bench={benchRef} card={w} />;
  }
  // 登记的地址指向市场自己：不嵌（嵌出来就是市场套市场），说一句、给个回去的按钮
  if (pointsAtMarket(w.url, window.location.origin)) {
    return <div data-testid="use-self"><Result status="info" title={USE_SELF_TEXT} extra={<Button onClick={() => nav('/')}>返回全景</Button>} /></div>;
  }

  return (
    <div className="wm-use-wrap">
      <RecentMark path={`/use/${w.id}`} label={w.name} />
      <UseTopBar cardId={String(id ?? '')} page="card" title={<span className="wm-use-title"><span className="wm-use-icon">{w.icon || '▢'}</span> {w.name}</span>}>
        <StatusBadge status={w.last_status} latency={w.last_latency_ms} error={w.last_error} checkedAt={w.last_checked_at} url={w.url} patrolOff={patrolOff} />
        <Tag color="geekblue">{w.type}</Tag>
        <Typography.Text className="wm-num wm-mono wm-caption">
          {w.url}
        </Typography.Text>
        <Space className="wm-use-bar-right">
          {admin && <Button
            type="text"
            size="small"
            loading={checking}
            data-testid="use-check"
            onClick={async () => {
              setChecking(true);
              try {
                const r = await api.checkOne(w.id);
                if (r.last_status === 'up') message.success(`在线（${r.last_latency_ms}ms）`);
                else message.error(`离线：${r.last_error || '未知原因'}`);
                req.refresh();
              } finally {
                setChecking(false);
              }
            }}
          >
            检测
          </Button>}
          <Tooltip title="重新载入内嵌页面；若页面空白，说明该工作台禁止被嵌入，请用新窗口打开">
            <Button
              type="text"
              size="small"
              icon={<ReloadOutlined />}
              onClick={() => setFrameKey((k) => k + 1)}
              aria-label="重新载入"
            />
          </Tooltip>
          <a href={w.url} target="_blank" rel="noreferrer">
            <Button type="text" size="small" icon={<ExportOutlined />} aria-label="新窗口" data-testid="use-open-new">
              新窗口
            </Button>
          </a>
        </Space>
      </UseTopBar>
      <GoFrame wid={w.id} name={w.name} frameKey={frameKey} className="wm-use-frame" />
      <Typography.Paragraph
        type="secondary"
        className="wm-caption wm-use-foot"
      >
        这里显示的是台自己的页面。显示不出来或跳走了，点右上角「新窗口」单独打开 ·{' '}
        <Link to="/market">返回工作台市场</Link>
      </Typography.Paragraph>
    </div>
  );
}

/** #1086 卡片地址指向本站台页面时：再问一次台本身。读得到，是卡片还没对应：说清楚是哪个台、下一步做什么，写台名，管理层看得到「去台上对应」；
 *  读不到，多半是没有查看权限：给一句能转给管理员的话（不露台标识）。两种以前都说成「还没对应」，没权限的人照着做也没用 */
function UseBenchHint({ bench, card }: { bench: string; card: { id: number; name: string } }) {
  const nav = useNavigate();
  const [info, setInfo] = useState<{ title: string | null; canLink: boolean } | 'denied' | null>(null);
  const [me, setMe] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void getBenchEntry(bench).then((r) => {
      if (!live) return;
      if (r.status === 404 || r.status === 401 || r.status === 403) { setInfo('denied'); return; }
      const e = (r.status === 200 && r.body && typeof r.body === 'object' ? r.body : {}) as { bench?: { title?: unknown }; can?: { rename?: unknown } };
      setInfo({ title: typeof e.bench?.title === 'string' && e.bench.title.trim() ? e.bench.title.trim() : null, canLink: e.can?.rename === true });
    });
    void getAuthMe().then((m) => { if (live && m?.authenticated) setMe(personLabel({ principal: m.login ?? '', display_name: m.display_name ?? null })); });
    return () => { live = false; };
  }, [bench]);
  if (info === null) return <div className="wm-use-loading"><Spin size="large" /></div>;
  if (info === 'denied') {
    const ask = benchAskText(card, me);
    return (
      <div data-testid="use-bench-denied">
        <RecentMark path={`/use/${card.id}`} />
        <Result status="info" title={BENCH_DENIED_TITLE} extra={<Button onClick={() => nav('/')}>返回全景</Button>}
          subTitle={<>
            {BENCH_DENIED_TEXT}
            <Typography.Paragraph className="wm-use-ask" data-testid="use-bench-ask" copyable={{ text: ask, icon: ['复制', '已复制'], tooltips: false }}>{ask}</Typography.Paragraph>
          </>} />
      </div>
    );
  }
  return (
    <div data-testid="use-bench-hint">
      <Result status="info" title="这张卡片还没对应到数据视图台" subTitle={benchUseText(info.title)}
        extra={[
          info.canLink ? <Button key="go" type="primary" onClick={() => nav(`/use/${encodeURIComponent(bench)}`)} data-testid="use-bench-go">去台上对应</Button> : null,
          <Button key="home" onClick={() => nav('/')}>返回全景</Button>,
        ]} />
    </div>
  );
}
