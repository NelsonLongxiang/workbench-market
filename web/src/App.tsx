import { sessionGeneration, subscribeSession } from './session-watch';
import React from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { pageKind, retiredExtensionPath, retiredRedirect } from './page-paths';
import { watchStalls } from './page-stalls';
import { watchRenewal } from './renew';
import type { BuiltInRoutePluginId } from './cordis-shell/route-manifest';
import { ShellHostProvider, useShellExtensionShown, useShellLayout, useShellRoutes } from './cordis-shell/ShellContext';
import { shellSeed } from './cordis-shell/boot-browser';
import DialogHost from './cordis-shell/DialogHost';
import { entry, holding, latestEntry, prepareModules, recoverPage } from './cordis-shell/page-resources';
import type { LayoutPluginId } from './cordis-shell/layout-plan';
import { extensionRouteOverlaps, framelessUseRoutes, shellRoutesAfterExtensions, shellRoutesBeforeExtensions } from './cordis-shell/route-plan';
import PageBoundary from './components/PageBoundary';
import Shell from './components/Shell';
import { KeyOutlined } from '@ant-design/icons';
import { api, getAuthMe, postPageStall } from './api';
import { startCourier } from './courier';
import { getHeld } from './node-session';
import { deliverSaid } from './rooms-api';
import MarketHome from './pages/market/Market';
import AcceptHandoff from './pages/AcceptHandoff';
import { adminActive, adminTokenPresent, adminLogin, checkAdminToken, getAdminToken, refreshAdminIdentity, setAdminToken, subscribeAdminToken } from './admin-token';
import { marketOnly, marketUrl, onSurface, surface } from './surface';
import { WEB_EXTENSIONS } from './extensions';
import { Alert, Button as AButton, Input as AInput, Popover, Result, Tag } from 'antd';
import Home from './pages/Home';
import ViewerChip from './components/ViewerChip';
import LoginChip from './components/LoginChip';
import PasswordChip from './components/PasswordChip';

// 首页、市场目录与交接入口随外壳到达。其余页面按需读取，空闲时为跨版的标签备好。
const pages: (() => Promise<unknown>)[] = [];
function page(load: () => Promise<{ default: React.ComponentType }>) {
  pages.push(load);
  return React.lazy(() => load().catch(() => ({ default: PageLoadError })));
}

function PageLoadError() {
  const location = useLocation();
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => {
    const controller = new AbortController();
    void recoverPage(controller.signal).then(reloading => {
      if (!reloading && !controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [location]);
  if (!failed) return <div role="status">正在检查页面版本…</div>;
  return <Result status="warning" title="页面资源加载失败" subTitle="请检查网络，或刷新页面获取当前版本。"
    extra={<AButton onClick={() => window.location.reload()}>刷新页面</AButton>} />;
}

const Market = page(() => import('./pages/Market'));
const UseEntry = page(() => import('./pages/UseEntry'));
const WorkbenchDetail = page(() => import('./pages/market/WorkbenchDetail'));
const SkillDetail = page(() => import('./pages/market/SkillDetail'));
const Access = page(() => import('./pages/access/Access'));
const Types = page(() => import('./pages/Types'));
const Settings = page(() => import('./pages/Settings'));
const BenchReports = page(() => import('./pages/BenchReports'));
const BenchMcp = page(() => import('./pages/BenchMcp'));
const BenchDatasets = page(() => import('./pages/BenchDatasets'));
const Cockpit = page(() => import('./pages/Cockpit'));
const Sops = page(() => import('./pages/Sops'));
const SopSpace = page(() => import('./pages/SopSpace'));
const SopRunDetail = page(() => import('./pages/SopRunDetail'));
const McpGateways = page(() => import('./pages/McpGateways'));
const Vault = page(() => import('./pages/Vault'));
const Attention = page(() => import('./pages/Attention'));
const WorkItem = page(() => import('./pages/WorkItem'));
const Knowledge = page(() => import('./pages/knowledge/Knowledge'));
const KnowledgeItem = page(() => import('./pages/knowledge/KnowledgeItem'));
const KnowledgeProjects = page(() => import('./pages/knowledge/KnowledgeProjects'));
const KnowledgeTree = page(() => import('./pages/knowledge/KnowledgeTree'));
const Team = page(() => import('./pages/team/Team'));
const Areas = page(() => import('./pages/areas/Areas'));
const WorkItems = page(() => import('./pages/WorkItems'));
const Sessions = page(() => import('./pages/Sessions'));
const Rooms = page(() => import('./pages/Rooms'));

// import.meta.hot 只在 vite dev 时有；正式构建里它是 undefined，这一行连同演示页整个被摇掉
const extensionRoutes = WEB_EXTENSIONS.flatMap((extension) => (extension.routes ?? []).map((route) => ({ ...route, extensionName: extension.name, key: extension.name + ':' + route.path })));
// 扩展路由在这里登记进首屏宿主。启动模块不能自己去取扩展清单：扩展经 @wm/host 引回导航，导航又引扩展清单，启动模块一取就绕成圈、白屏
shellSeed.addExtensionRoutes(extensionRoutes.map(({ extensionName, path }) => ({ extensionName, path })));
for (const { extensionName, path, reason } of shellSeed.rejectedExtensionRoutes) {
  console.warn(`扩展 ${extensionName} 的路由 ${path} 没进外壳宿主（渲染照旧）：${reason}`);
}
const BenchBlocksDemo = import.meta.hot ? React.lazy(() => import('./pages/dev/BenchBlocksDemo')) : null;

/** #292 M1：控制面上的业务页跳回业务面同 path */
function MarketOnlyRedirect() {
  const location = useLocation();
  const href = onSurface(marketUrl, location.pathname + location.search);
  React.useEffect(() => { if (href) window.location.replace(href); }, [href]);
  return <Result status="info" title="这是业务页面，请在业务面打开" extra={href ? <AButton type="primary" href={href}>去业务面</AButton> : null} />;
}

/** 管理身份：管理员口令，或持管理员授予的站内账号（属主 2026-11-02 撤销「口令只在控制面输入」；Odoo 2026-11-17 下线） */
function AdminTokenBadge() {
  const who = React.useSyncExternalStore(subscribeAdminToken, adminLogin);
  return <>{who && <Tag color="blue" title="当前账号持有管理员授予，管理操作无需另输口令">站内管理员 · {who.replace(/^user:/, '')}</Tag>}<AdminTokenInput /></>;
}

function AdminTokenInput() {
  const [open, setOpen] = React.useState(false);
  const [val, setVal] = React.useState(getAdminToken());
  const [err, setErr] = React.useState('');
  const [checking, setChecking] = React.useState(false);
  const saved = React.useSyncExternalStore(subscribeAdminToken, adminTokenPresent); // GoFrame 里清除口令时同步
  const save = async () => {
    const t = val.trim();
    if (!t) { setAdminToken(''); setErr(''); setOpen(false); return; }
    setChecking(true);
    const why = await checkAdminToken(t);
    setChecking(false);
    if (why) { setErr(why); return; } // 口令不对就不存，免得各管理页再报「需要管理员」
    setAdminToken(t); setErr(''); setOpen(false);
  };
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      trigger="click"
      title="管理员口令（远程写操作需要）"
      content={(
        <div className="wm-w-260">
          <AInput.Password
            defaultValue={val}
            placeholder="ADMIN_TOKEN（仅本页；刷新或在本标签页跳出后需重输）"
            onChange={(e) => { setVal(e.target.value); setErr(''); }}
            onPressEnter={() => { void save(); }}
            status={err ? 'error' : undefined}
          />
          {err && <div className="wm-mt-1 wm-caption wm-tone-danger" role="alert">{err}</div>}
          <div className="wm-mt-2 wm-text-right">
            <AButton size="small" type="primary" loading={checking} onClick={() => { void save(); }}>保存</AButton>
          </div>
          <div className="wm-mt-1 wm-caption wm-secondary">本机 127.0.0.1 访问通常无需口令</div>
        </div>
      )}
    >
      <AButton size="small" icon={<KeyOutlined />} type={saved ? 'primary' : 'default'} ghost={saved}>
        {saved ? '管理员口令已设' : '管理员口令'}
      </AButton>
    </Popover>
  );
}

/** 预发实例（WM_OUTBOUND=off）：每一页顶上一条醒目的横幅，免得被当成正式环境用 */
function OutboundBanner() {
  const [off, setOff] = React.useState(false);
  React.useEffect(() => { api.getHealth().then((h) => setOff(h.outbound?.mode === 'off')).catch(() => { /* 取不到就不显示 */ }); }, []);
  if (!off) return null;
  return <Alert type="error" banner showIcon message="预发实例：对外已断开（WM_OUTBOUND=off）" description="这个实例的所有出站都在发出前被拦下：投递、回执、通知都不会发出，探活和外部登录也不可用。不要把它当成正式环境使用。" />;
}

type RenderableBuiltInPluginId = Exclude<BuiltInRoutePluginId, 'wm.page.fallback'>;

/** #1108 第一步薄适配：运行侧组件绑定表，严格穷举 BUILT_IN_ROUTE_MANIFEST 的每个内置页面插件 ID。 */
const BUILT_IN_ROUTE_ELEMENTS: Readonly<Record<RenderableBuiltInPluginId, () => React.ReactNode>> = {
  'wm.page.accept-handoff': () => <AcceptHandoff />,
  'wm.page.use-entry': () => <UseEntry />,
  'wm.page.bench-reports': () => <BenchReports />,
  'wm.page.home': () => <Home />,
  'wm.page.team': () => <Team />,
  'wm.page.areas': () => <Areas />,
  'wm.page.access': () => <Access />,
  'wm.page.knowledge': () => <Knowledge />,
  'wm.page.knowledge-projects': () => <KnowledgeProjects />,
  'wm.page.knowledge-item': () => <KnowledgeItem />,
  'wm.page.knowledge-tree': () => <KnowledgeTree />,
  'wm.page.cockpit': () => <Cockpit />,
  'wm.page.cockpit-detail': () => <Cockpit />,
  'wm.page.market': () => <MarketHome />,
  'wm.page.market-manage': () => <Market />,
  'wm.page.market-workbench-detail': () => <WorkbenchDetail />,
  'wm.page.market-skill-detail': () => <SkillDetail />,
  'wm.page.sops': () => <Sops />,
  'wm.page.sop-space': () => <SopSpace />,
  'wm.page.sop-run-detail': () => <SopRunDetail />,
  'wm.page.attention': () => <Attention />,
  'wm.page.work-items': () => <WorkItems />,
  'wm.page.work-item-detail': () => <WorkItem />,
  'wm.page.sessions': () => <Sessions />,
  'wm.page.rooms': () => <Rooms />,
  'wm.page.mcp-gateways': () => <McpGateways />,
  'wm.page.bench-mcp': () => <BenchMcp />,
  'wm.page.bench-datasets': () => <BenchDatasets />,
  'wm.page.vault': () => <Vault />,
  'wm.page.types': () => <Types />,
  'wm.page.settings': () => <Settings />,
  'wm.page.dev-bench-blocks': () => (BenchBlocksDemo ? <React.Suspense fallback={null}><BenchBlocksDemo /></React.Suspense> : null),
};

for (const { name, path, winner } of extensionRouteOverlaps(WEB_EXTENSIONS)) {
  console.warn(`扩展 ${name} 的路由 ${path} 和内置页同名，生效的是${winner === 'extension' ? '扩展页' : '内置页'}`);
}

/** #1108：路由表由外壳宿主产出，这里只做组件绑定和先后顺序。写法被 scripts/route-baseline-browser.mjs 钉住，改这里要一起改守卫。 */
function MarketRoutes({ frameless }: { frameless: boolean }) {
  const location = useLocation();
  const HOST_ROUTES = useShellRoutes();
  const FRAMELESS_USE_ROUTES = framelessUseRoutes(HOST_ROUTES);
  const SHELL_ROUTES_BEFORE_EXT = shellRoutesBeforeExtensions(HOST_ROUTES);
  const SHELL_ROUTES_AFTER_EXT = shellRoutesAfterExtensions(HOST_ROUTES);
  const extensionShown = useShellExtensionShown(shellSeed.extensionRouteIds);

  if (frameless) {
    return (
      <Routes>
        {FRAMELESS_USE_ROUTES.map((entry) => (
          <Route key={entry.id} path={entry.path} element={BUILT_IN_ROUTE_ELEMENTS[entry.id as RenderableBuiltInPluginId]()} />
        ))}
      </Routes>
    );
  }
  return (
    <Routes>
      {SHELL_ROUTES_BEFORE_EXT.map((entry) => (
        <Route key={entry.id} path={entry.path} element={BUILT_IN_ROUTE_ELEMENTS[entry.id as RenderableBuiltInPluginId]()} />
      ))}
      {extensionRoutes.filter((route) => !retiredExtensionPath(route.path) && extensionShown(route.extensionName, route.path)).map((route) => (
        <Route key={route.key} path={route.path} element={route.element} />
      ))}
      {SHELL_ROUTES_AFTER_EXT.filter((entry) => !entry.devOnly || BenchBlocksDemo !== null).map((entry) => (
        <Route key={entry.id} path={entry.path} element={BUILT_IN_ROUTE_ELEMENTS[entry.id as RenderableBuiltInPluginId]()} />
      ))}
      <Route path="*" element={<Navigate to={retiredRedirect(location.pathname) ?? '/'} replace />} />
    </Routes>
  );
}

/** #1108 第一步片 C：布局插件的运行侧组件绑定。布局由宿主按路由的 layout 选（layout-plan.ts），这里只做组件绑定，严格穷举 LayoutPluginId。 */
interface LayoutProps { readonly gen: number; readonly admin: boolean; readonly children: React.ReactNode }

/** wm.layout.shell：带侧栏的外壳（原样：Shell 按身份世代做 key，页脚放进用户卡弹出层里的身份工具） */
function SidebarLayout({ gen, admin, children }: LayoutProps) {
  return (
    <Shell key={gen} admin={admin} footer={<><LoginChip />{surface !== 'control' && <ViewerChip />}{surface !== 'control' && <PasswordChip />}<AdminTokenBadge /></>}>
      {children}
    </Shell>
  );
}

/** wm.layout.frameless-use：嵌入使用页占满整屏，脱离侧边栏壳（原样：Fragment 按身份世代做 key） */
function FramelessLayout({ gen, children }: LayoutProps) {
  return <React.Fragment key={gen}>{children}</React.Fragment>;
}

const BUILT_IN_LAYOUT_ELEMENTS: Readonly<Record<LayoutPluginId, React.ComponentType<LayoutProps>>> = {
  'wm.layout.shell': SidebarLayout,
  'wm.layout.frameless-use': FramelessLayout,
};

/** 按宿主登记的路由选布局插件，再包住横幅和路由。宿主里缺这个布局插件时照样用内置的，但报一条错，不静默。 */
function AppLayout({ gen, admin }: { gen: number; admin: boolean }) {
  const location = useLocation();
  const selection = useShellLayout(location.pathname);
  React.useEffect(() => {
    if (!selection.registered) console.error(`外壳宿主里没有登记布局插件 ${selection.pluginId}，用内置的`);
  }, [selection.registered, selection.pluginId]);
  const Layout = BUILT_IN_LAYOUT_ELEMENTS[selection.pluginId];
  return (
    <Layout gen={gen} admin={admin}>
      <OutboundBanner />
      <PageBoundary at={location.pathname + location.search}>
        <React.Suspense fallback={<div role="status">正在加载页面…</div>}>
          <MarketRoutes frameless={selection.layout === 'frameless-use'} />
        </React.Suspense>
      </PageBoundary>
      {/* #1108 对话框试点：对话框由外壳统一画（槽 wm.dialog），页面只留触发入口 */}
      <DialogHost />
    </Layout>
  );
}

export default function App() {
  React.useEffect(() => {
    if (!import.meta.hot) return prepareModules(pages);
  }, []);
  const location = useLocation();
  // 各页卡顿自己量、自己报。用布局副作用：它和画出新页面在同一个任务里，这一下的卡才算得到新页面头上
  const toPage = React.useRef<ReturnType<typeof watchStalls>>();
  React.useLayoutEffect(() => {
    const build = entry(document);
    if (build) toPage.current ??= watchStalls((report) => postPageStall(build, report));
    toPage.current?.(pageKind(location.pathname));
  }, [location.pathname]);
  // 市场上了新版，这一页自己换过去：只在他不在用的时候（renew.ts）
  React.useEffect(() => { const build = entry(document); if (build) return watchRenewal(build, latestEntry, holding); }, []);
  const admin = React.useSyncExternalStore(subscribeAdminToken, adminActive);
  // 身份世代：没登录了、换了人就加一。下面整棵按它做 key，各页的状态一起丢掉、按现在的人重读（session-watch.ts）
  const gen = React.useSyncExternalStore(subscribeSession, sessionGeneration);
  React.useEffect(() => { void refreshAdminIdentity(); }, [gen]);
  // 他排着的话，会话空下来了替他送进去（courier.ts）。开着哪一页都送；换了人、退出了就停
  React.useEffect(() => {
    let stop: (() => void) | undefined, live = true;
    void getAuthMe().then((m) => { if (live && m?.roles?.some((r) => r.id === 'owner')) stop = startCourier({ held: getHeld, deliver: deliverSaid }); });
    return () => { live = false; stop?.(); };
  }, [gen]);

  if (surface === 'control' && marketOnly(location.pathname)) return <MarketOnlyRedirect />;

  return (
    <ShellHostProvider generation={gen} host={shellSeed.host}>
      <AppLayout gen={gen} admin={admin} />
    </ShellHostProvider>
  );
}
