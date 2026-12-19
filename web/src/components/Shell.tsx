/** 外壳（PM-OA 项目模板，属主 2026-12-19 选 B）：顶上一条白色页眉，下面是灰底页面。
 *  页眉从左到右：品牌 → 主入口横排（「全景」带等你拍板数，三段之间一道细竖线）→「我的驾驶舱」下拉 → 右端（管理员的设置 / 管理、用户卡）。
 *  放不下时页眉横向滑动。页眉沿用 wm-side 这个名字和 data-testid，测试与选择器都认它。
 *  入口数据只来自 nav.tsx；AI 员工列表、在岗数、搜索等接口有了再加（不放占位）。 */
import { Fragment, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Alert, Button, Checkbox, Dropdown, Popover } from 'antd';
import { DownOutlined, PlusOutlined, SettingOutlined } from '@ant-design/icons';
import { NAV_GROUPS, findNav } from '../nav';
import { ATTENTION_CHANGED, getAttention, getAuthMe, listCockpitsShared } from '../api';
import { answerChoices, attentionReadState, decideCount, type AttentionItem } from '../attention-view';
import type { Cockpit } from '../types';
import { cockpitDirectory } from '../market-view';
import { IDENTITY_DOWN_TEXT, identityDown, retryIdentityNow, subscribeIdentity } from '../identity-status';
import { personLabel } from '../people';
import { dataCenterHref } from '../site-switch';

/** 数据中心的地址：构建时由 WM_DATA_CENTER_URL 给；没给就不显示切换 */
const DATA_CENTER = dataCenterHref(import.meta.env.WM_DATA_CENTER_URL);

/** 角标：数字；身份服务连不上（down）或「关注」读不到（failed：断网、5xx、正文读不懂）时是一个中性灰的「—」，悬停说明暂时取不到
 *  （不能写 0 或不显示——那会让人以为没有待办；四个字放不下）。没登录是 null，不出角标 */
export type Pending = number | 'down' | 'failed' | null;

function NavItem({ to, icon, name, on, count }: { to: string; icon: ReactNode; name: string; on: boolean; count?: Pending }) {
  return <Link to={to} className={on ? 'wm-nav-item on' : 'wm-nav-item'} data-testid={`nav-${to}`}>
    <span className="wm-nav-icon">{icon}</span><span>{name}</span>
    {count === 'down' || count === 'failed' ? <span className="wm-nav-cnt wm-nav-cnt-off" data-testid="nav-pending" data-state={count} title="等你拍板的事暂时取不到" aria-label="等你拍板的事暂时取不到">—</span>
      : count ? <span className="wm-nav-cnt" data-testid="nav-pending">{count}</span> : null}
  </Link>;
}

/** footer：放进用户卡弹出层里的身份工具（登录状态、管理员口令、退出），侧栏底部只露一张用户卡 */
export default function Shell({ admin, footer, children }: { admin: boolean; footer?: ReactNode; children: ReactNode }) {
  const { pathname } = useLocation();
  const current = findNav(pathname);
  const [pending, setPending] = useState<Pending>(null);
  const down = useSyncExternalStore(subscribeIdentity, identityDown);
  const [cockpits, setCockpits] = useState<Cockpit[] | null>(null);
  const [showTestDemo, setShowTestDemo] = useState(false);
  /** 用户卡上的名字：有显示名用显示名，没有再退登录名（people.ts 同一个取名函数） */
  /** undefined = 还在问是谁（不写「未登录」，不先说一句否定的话）；null = 问过了，没登录 */
  const [login, setLogin] = useState<string | null | undefined>(undefined);
  const [meOpen, setMeOpen] = useState(false);
  const [cockpitsOpen, setCockpitsOpen] = useState(false);
  // 换页就收起「我的驾驶舱」下拉（点了其中一个驾驶舱也走这里）
  useEffect(() => { setCockpitsOpen(false); }, [pathname]);
  // 用户卡的弹层在页眉右上角往下开，会盖住页面标题右边的按钮：口令存好或退出（管理员身份一变）、换页时都收起
  useEffect(() => { setMeOpen(false); }, [admin, pathname]);
  // 角标随换页、换身份刷新；驾驶舱和登录身份只在进来时读一次
  // 角标 = 轮到你、能当场办的件数，和全景的总结句、「等你拍板」的数是同一个函数算的
  // 一个 effect 管两件事：换页、换身份时读一次；页面上办完一件（卡片会广播 wm-attention-changed）再读一次。
  // 监听写在同一个 effect 里、依赖带上 admin：分开写、依赖留空时，监听拿到的是第一次渲染的 admin，办完一件角标会被算成 0
  useEffect(() => {
    let live = true;
    const read = () => { void getAttention().then((a) => { if (live) { const s = attentionReadState(a); setPending(s === 'down' || s === 'failed' ? s : s === 'ok' ? decideCount(a.items as unknown as AttentionItem[], (x) => answerChoices(admin, x)) : null); } }); };
    read();
    window.addEventListener(ATTENTION_CHANGED, read);
    return () => { live = false; window.removeEventListener(ATTENTION_CHANGED, read); };
  }, [pathname, admin]);
  // 接口给的不是数组（出错、被拦、形状不对）就不显示这一块，别让侧栏把整页带崩
  useEffect(() => { listCockpitsShared().then((x) => setCockpits(Array.isArray(x) ? x : null), () => setCockpits(null)); }, [admin]);
  useEffect(() => { void getAuthMe().then((m) => setLogin(m?.authenticated ? personLabel({ principal: m.login ?? '', display_name: m.display_name }) || null : null)); }, []);

  const shownCockpits = cockpitDirectory(cockpits ?? [], showTestDemo);
  const groups = NAV_GROUPS.filter((g) => !g.admin && !g.hidden);
  const adminPages = NAV_GROUPS.filter((g) => g.admin).flatMap((g) => g.pages);
  return (
    <div className="wm-app">
      <aside className="wm-side" data-testid="wm-side">
        <Link to="/" className="wm-brand"><span className="wm-logo">市</span><b>工作台市场</b></Link>
        {DATA_CENTER && <div className="wm-switch" role="group" aria-label="切换系统" data-testid="wm-switch">
          <span className="wm-switch-on" aria-current="true">工作台</span>
          <a className="wm-switch-to" href={DATA_CENTER} data-testid="wm-switch-data-center">数据中心</a>
        </div>}
        {groups.map((g, gi) => <nav key={g.key} aria-label={g.name}>
          {gi > 0 && <div className="wm-nav-sec">{g.name}</div>}
          {g.pages.map((p) => <Fragment key={p.path}>
            {p.section && <div className="wm-nav-sec">{p.section}</div>}
            <NavItem to={p.path} icon={p.icon} name={p.name} on={current?.page.path === p.path} count={p.path === '/' ? pending : null} />
          </Fragment>)}
        </nav>)}
        {cockpits && <Popover placement="bottomLeft" trigger="click" open={cockpitsOpen} onOpenChange={setCockpitsOpen} arrow={false}
          content={<nav aria-label="我的驾驶舱" className="wm-cockpits-pop">
          <div className="wm-nav-sec"><span>我的驾驶舱</span><Link to="/cockpit" aria-label="新建或管理驾驶舱" className="wm-nav-sec-act"><PlusOutlined /></Link></div>
          {cockpits.length > 0 && <div className="wm-nav-sub"><Checkbox checked={showTestDemo} onChange={e => setShowTestDemo(e.target.checked)}>显示测试与演示</Checkbox></div>}
          {shownCockpits.length === 0
            ? <span className="wm-nav-sub wm-nav-empty">{cockpits.length ? '没有正式驾驶舱' : '还没有驾驶舱'}</span>
            : shownCockpits.map(({ cockpit: c, empty }) => <Link key={c.id} to={`/cockpit/${c.id}`} className={pathname === `/cockpit/${c.id}` ? 'wm-nav-sub on' : 'wm-nav-sub'}>{c.name}{empty && <span className="wm-mkt-caption"> · 空</span>}</Link>)}
</nav>}>
          <button type="button" className="wm-nav-item" data-testid="nav-cockpits" aria-haspopup="dialog" aria-expanded={cockpitsOpen}>
            <span>我的驾驶舱</span><DownOutlined className="wm-nav-caret" />
          </button>
        </Popover>}
        <div className="wm-side-foot">
          {admin && adminPages.length > 0 && <Dropdown placement="bottomRight" trigger={['click', 'hover']} menu={{ items: adminPages.map((p) => ({ key: p.path, icon: p.icon, label: <Link to={p.path}>{p.name}</Link> })) }}>
            <button type="button" className={current && adminPages.some((p) => p.path === current.page.path) ? 'wm-nav-item on' : 'wm-nav-item'} data-testid="nav-admin">
              <span className="wm-nav-icon"><SettingOutlined /></span><span>设置 / 管理</span>
            </button>
          </Dropdown>}
          <Popover placement="bottomRight" trigger="click" open={meOpen} onOpenChange={setMeOpen} content={<div className="wm-me-pop">{footer}</div>}>
            <button type="button" className="wm-me" data-testid="wm-me" aria-haspopup="dialog" aria-expanded={meOpen}>
              <span className="wm-avatar" data-testid="wm-me-avatar">{login === undefined ? '' : (Array.from(login ?? '?')[0] ?? '?').toUpperCase()}</span>
              <span className="wm-me-name" data-testid="wm-me-name" aria-busy={login === undefined}>{login === undefined ? '' : login ?? '未登录'}</span>
            </button>
          </Popover>
        </div>
      </aside>
      <main className="wm-main">
        {down && <Alert type="warning" banner showIcon className="wm-identity-down" data-testid="wm-identity-down"
          message={`${IDENTITY_DOWN_TEXT}，认不出你是谁，有些内容这会儿取不到。正在自动重试，连上后这条提示会自己消失。`}
          action={<Button size="small" type="text" onClick={retryIdentityNow}>现在重试</Button>} />}
        {children}
      </main>
    </div>
  );
}
