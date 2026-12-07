import { sessionGeneration, subscribeSession } from './session-watch';
import React from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { retiredRedirect } from './page-paths';
import type { BuiltInRoutePluginId } from './cordis-shell/route-manifest';
import { ShellHostProvider, useShellRoutes } from './cordis-shell/ShellContext';
import { acceptedExtensionRoutes, framelessUseRoutes, registerExtensions, shellRoutesAfterExtensions, shellRoutesBeforeExtensions } from './cordis-shell/route-plan';
import { extensionRouteId, type ShellHost } from './cordis-shell/shell-registry';
import Shell from './components/Shell';
import { KeyOutlined } from '@ant-design/icons';
import { api } from './api';
import Market from './pages/Market';
import MarketHome from './pages/market/Market';
import WorkbenchDetail from './pages/market/WorkbenchDetail';
import SkillDetail from './pages/market/SkillDetail';
import Access from './pages/access/Access';
import Types from './pages/Types';
import Settings from './pages/Settings';
import UseEntry from './pages/UseEntry';
import BenchReports from './pages/BenchReports';
import BenchMcp from './pages/BenchMcp';
import BenchDatasets from './pages/BenchDatasets';
import Cockpit from './pages/Cockpit';
import Sops from './pages/Sops';
import SopSpace from './pages/SopSpace';
import SopRunDetail from './pages/SopRunDetail';
import McpGateways from './pages/McpGateways';
import Vault from './pages/Vault';
import { adminActive, adminTokenPresent, adminLogin, checkAdminToken, getAdminToken, refreshAdminIdentity, setAdminToken, subscribeAdminToken } from './admin-token';
import { marketOnly, marketUrl, onSurface, surface } from './surface';
import { WEB_EXTENSIONS } from './extensions';
import { Alert, Button as AButton, Input as AInput, Popover, Result, Tag } from 'antd';
import Attention from './pages/Attention';
import WorkItem from './pages/WorkItem';
import Knowledge from './pages/knowledge/Knowledge';
import KnowledgeItem from './pages/knowledge/KnowledgeItem';
import KnowledgeProjects from './pages/knowledge/KnowledgeProjects';
import NotYet, { NOT_YET } from './pages/NotYet';
import Team from './pages/team/Team';
import Areas from './pages/areas/Areas';
import Home from './pages/Home';
import LifecycleOverview from './pages/LifecycleOverview';

import WorkItems from './pages/WorkItems';
import ViewerChip from './components/ViewerChip';
import LoginChip from './components/LoginChip';
import PasswordChip from './components/PasswordChip';
// import.meta.hot 只在 vite dev 时有；正式构建里它是 undefined，这一行连同演示页整个被摇掉
const extensionRoutes = WEB_EXTENSIONS.flatMap((extension) => (extension.routes ?? []).map((route) => ({ ...route, key: extension.name + ':' + route.path, hostId: extensionRouteId(extension.name, route.path) })));
const lifecycleExtension = extensionRoutes.find((route) => route.path.replace(/^\/+|\/+$/g, '') === 'lifecycle');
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
        {saved ? '口令已设' : '口令'}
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
  'wm.page.use-entry': () => <UseEntry />,
  'wm.page.bench-reports': () => <BenchReports />,
  'wm.page.home': () => <Home />,
  'wm.page.team': () => <Team />,
  'wm.page.areas': () => <Areas />,
  'wm.page.access': () => <Access />,
  'wm.page.knowledge': () => <Knowledge />,
  'wm.page.knowledge-projects': () => <KnowledgeProjects />,
  'wm.page.knowledge-item': () => <KnowledgeItem />,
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
  'wm.page.lifecycle': () => <LifecycleOverview extension={lifecycleExtension?.element} />,
  'wm.page.mcp-gateways': () => <McpGateways />,
  'wm.page.bench-mcp': () => <BenchMcp />,
  'wm.page.bench-datasets': () => <BenchDatasets />,
  'wm.page.vault': () => <Vault />,
  'wm.page.types': () => <Types />,
  'wm.page.settings': () => <Settings />,
  'wm.page.dev-bench-blocks': () => (BenchBlocksDemo ? <React.Suspense fallback={null}><BenchBlocksDemo /></React.Suspense> : null),
};

function registerWebExtensions(host: ShellHost) {
  for (const { name, reason } of registerExtensions(host, WEB_EXTENSIONS)) console.error(`扩展 ${name} 的页面路由没有登记：${reason}`);
}

/** #1108：路由表由外壳宿主产出，这里只做组件绑定和先后顺序。写法被 scripts/route-baseline-browser.mjs 钉住，改这里要一起改守卫。 */
function MarketRoutes({ frameless }: { frameless: boolean }) {
  const location = useLocation();
  const HOST_ROUTES = useShellRoutes();
  const FRAMELESS_USE_ROUTES = framelessUseRoutes(HOST_ROUTES);
  const SHELL_ROUTES_BEFORE_EXT = shellRoutesBeforeExtensions(HOST_ROUTES);
  const ACCEPTED_EXTENSION_ROUTES = acceptedExtensionRoutes(extensionRoutes, HOST_ROUTES);
  const SHELL_ROUTES_AFTER_EXT = shellRoutesAfterExtensions(HOST_ROUTES);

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
      {ACCEPTED_EXTENSION_ROUTES.map((route) => (
        <Route key={route.key} path={route.path} element={route.element} />
      ))}
      {SHELL_ROUTES_AFTER_EXT.filter((entry) => !entry.devOnly || BenchBlocksDemo !== null).map((entry) => (
        <Route key={entry.id} path={entry.path} element={BUILT_IN_ROUTE_ELEMENTS[entry.id as RenderableBuiltInPluginId]()} />
      ))}
      <Route path="*" element={<Navigate to={retiredRedirect(location.pathname) ?? '/'} replace />} />
    </Routes>
  );
}

export default function App() {
  const location = useLocation();
  const admin = React.useSyncExternalStore(subscribeAdminToken, adminActive);
  // 身份世代：没登录了、换了人就加一。下面整棵按它做 key，各页的状态一起丢掉、按现在的人重读（session-watch.ts）
  const gen = React.useSyncExternalStore(subscribeSession, sessionGeneration);
  React.useEffect(() => { void refreshAdminIdentity(); }, [gen]);

  if (surface === 'control' && marketOnly(location.pathname)) return <MarketOnlyRedirect />;

  // 嵌入使用页占满整屏，脱离侧边栏壳
  if (location.pathname.startsWith('/use/')) {
    return (
      <ShellHostProvider generation={gen} onCreate={registerWebExtensions}>
        <React.Fragment key={gen}>
          <OutboundBanner />
          <MarketRoutes frameless />
        </React.Fragment>
      </ShellHostProvider>
    );
  }

  return (
    <ShellHostProvider generation={gen} onCreate={registerWebExtensions}>
      <Shell key={gen} admin={admin} footer={<><LoginChip />{surface !== 'control' && <ViewerChip />}{surface !== 'control' && <PasswordChip />}<AdminTokenBadge /></>}>
        <OutboundBanner />
        <MarketRoutes frameless={false} />
      </Shell>
    </ShellHostProvider>
  );
}
