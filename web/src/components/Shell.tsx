/** 外壳（产品化原型 3fbfd0b）：左边 248px 浅色侧栏，右边一张圆角的主区卡片。
 *  侧栏从上到下：品牌行 → 主入口一列（「全景」带等你拍板数）→ 我的驾驶舱 → 底部（管理员的设置 / 管理、口令、登录身份）。
 *  入口数据只来自 nav.tsx；AI 员工列表、在岗数、搜索等接口有了再加（不放占位）。 */
import { Fragment, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Alert, Button, Dropdown, Popover } from 'antd';
import { SettingOutlined } from '@ant-design/icons';
import { NAV_GROUPS, findNav } from '../nav';
import { ATTENTION_CHANGED, getAttention, getAuthMe, listCockpitsShared } from '../api';
import { answerChoices, attentionReadState, decideCount, type AttentionItem } from '../attention-view';
import { decideTodos } from '../todo-view';
import { sideCount } from '../use-sessions';
import type { Cockpit } from '../types';
import { menuCockpits } from '../market-view';
import { IDENTITY_DOWN_TEXT, identityDown, retryIdentityNow, subscribeIdentity } from '../identity-status';
import { personLabel } from '../people';
import { dataCenterHref } from '../site-switch';
import { THEME_CHOICES, chooseTheme, useThemeChoice } from '../theme';
import { OaSwitcherMount } from './OaSwitcherMount';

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

/** 界面深浅三档：一直看得见，一点就换，记在这台电脑上 */
function ThemeSwitch() {
  const choice = useThemeChoice();
  return <div className="wm-switch wm-theme" role="group" aria-label="界面深浅" data-testid="theme-switch">
    {THEME_CHOICES.map((c) => <button key={c.key} type="button" data-choice={c.key} aria-pressed={choice === c.key} className={choice === c.key ? 'wm-switch-on' : 'wm-switch-to'} onClick={() => chooseTheme(c.key)}>{c.name}</button>)}
  </div>;
}

/** footer：放进用户卡弹出层里的身份工具（登录状态、管理员口令、退出），侧栏底部只露一张用户卡 */
export default function Shell({ admin, footer, children }: { admin: boolean; footer?: ReactNode; children: ReactNode }) {
  const { pathname } = useLocation();
  const current = findNav(pathname);
  const [pending, setPending] = useState<Pending>(null);
  /** 市场属主接通了节点的，角标是「要你动手」一共几件：会话那边的几件，加上「关注」里等他本人的（hands），和全景那张单子同一个数 */
  const side = useSyncExternalStore(sideCount.subscribe, sideCount.get), [hands, setHands] = useState(0);
  const down = useSyncExternalStore(subscribeIdentity, identityDown);
  const [cockpits, setCockpits] = useState<Cockpit[] | null>(null);
  /** 用户卡上的名字：有显示名用显示名，没有再退登录名（people.ts 同一个取名函数） */
  /** undefined = 还在问是谁（不写「未登录」，不先说一句否定的话）；null = 问过了，没登录 */
  const [login, setLogin] = useState<string | null | undefined>(undefined);
  const [owner, setOwner] = useState(false);
  const [meOpen, setMeOpen] = useState(false);
  // 角标随换页、换身份刷新；驾驶舱在进出驾驶舱页时重读（刚建的、刚摆上面板的跟着进菜单）；登录身份只在进来时读一次
  // 角标 = 轮到你、能当场办的件数，和全景的总结句、「等你拍板」的数是同一个函数算的
  // 一个 effect 管两件事：换页、换身份时读一次；页面上办完一件（卡片会广播 wm-attention-changed）再读一次。
  // 监听写在同一个 effect 里、依赖带上 admin：分开写、依赖留空时，监听拿到的是第一次渲染的 admin，办完一件角标会被算成 0
  useEffect(() => {
    let live = true;
    const read = () => { void getAttention().then((a) => { if (live) { const s = attentionReadState(a), items = s === 'ok' ? a.items as unknown as AttentionItem[] : [], choices = (x: AttentionItem) => answerChoices(admin, x); setPending(s === 'down' || s === 'failed' ? s : s === 'ok' ? decideCount(items, choices) : null); setHands(decideTodos(items, choices).length); } }); };
    read();
    window.addEventListener(ATTENTION_CHANGED, read);
    return () => { live = false; window.removeEventListener(ATTENTION_CHANGED, read); };
  }, [pathname, admin]);
  // 接口给的不是数组（出错、被拦、形状不对）就不显示这一块，别让侧栏把整页带崩
  const inCockpit = pathname.startsWith('/cockpit');
  useEffect(() => { listCockpitsShared().then((x) => setCockpits(Array.isArray(x) ? x : null), () => setCockpits(null)); }, [admin, inCockpit]);
  useEffect(() => {
    void getAuthMe().then((m) => {
      setLogin(m?.authenticated ? personLabel({ principal: m.login ?? '', display_name: m.display_name }) || null : null);
      setOwner(m?.roles?.some((r) => r.id === 'owner') === true);
    });
  }, []);

  const shownCockpits = menuCockpits(cockpits ?? [], Number(/^\/cockpit\/(\d+)/.exec(pathname)?.[1]));
  const groups = NAV_GROUPS.filter((g) => !g.admin && !g.hidden);
  const adminPages = NAV_GROUPS.filter((g) => g.admin).flatMap((g) => g.pages);
  return (
    <div className="wm-app">
      <aside className="wm-side" data-testid="wm-side">
        <div className="wm-brand-row">
          <Link to="/" className="wm-brand"><span className="wm-logo">市</span><b>工作台市场</b></Link>
          <OaSwitcherMount />
        </div>
        {DATA_CENTER && <div className="wm-switch" role="group" aria-label="切换系统" data-testid="wm-switch">
          <span className="wm-switch-on" aria-current="true">工作台</span>
          <a className="wm-switch-to" href={DATA_CENTER} data-testid="wm-switch-data-center">数据中心</a>
        </div>}
        {groups.map((g, gi) => <nav key={g.key} aria-label={g.name}>
          {gi > 0 && <div className="wm-nav-sec">{g.name}</div>}
          {g.pages.filter((p) => !p.owner || owner).map((p) => <Fragment key={p.path}>
            {p.section && <div className="wm-nav-sec">{p.section}</div>}
            <NavItem to={p.path} icon={p.icon} name={p.name} on={current?.page.path === p.path} count={p.path !== '/' ? null : side === undefined || typeof pending !== 'number' ? pending : side + hands} />
          </Fragment>)}
        </nav>)}
        {/* 只放点进去有东西的；一个也没有就不占地方。新建、空的、演示的都在上面的「驾驶舱」页 */}
        {shownCockpits.length > 0 && <nav aria-label="我的驾驶舱">
          <div className="wm-nav-sec">我的驾驶舱</div>
          {shownCockpits.map((c) => <Link key={c.id} to={`/cockpit/${c.id}`} className={pathname === `/cockpit/${c.id}` ? 'wm-nav-sub on' : 'wm-nav-sub'}>{c.name}</Link>)}
        </nav>}
        <div className="wm-side-foot">
          {admin && adminPages.length > 0 && <Dropdown placement="topLeft" trigger={['click']} menu={{ items: adminPages.map((p) => ({ key: p.path, icon: p.icon, label: <Link to={p.path}>{p.name}</Link> })) }}>
            <button type="button" className={current && adminPages.some((p) => p.path === current.page.path) ? 'wm-nav-item on' : 'wm-nav-item'} data-testid="nav-admin">
              <span className="wm-nav-icon"><SettingOutlined /></span><span>设置 / 管理</span>
            </button>
          </Dropdown>}
          <ThemeSwitch />
          <Popover placement="topLeft" trigger="click" open={meOpen} onOpenChange={setMeOpen} content={<div className="wm-me-pop">{footer}</div>}>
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
