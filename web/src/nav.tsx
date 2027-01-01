/** 菜单与面包屑的唯一数据源（PATTERNS.md §2.1）：App 的侧栏和 WmPage 的面包屑都从这里取，改分组只改这一处。 */
import type { ReactNode } from 'react';
import { WEB_EXTENSIONS } from './extensions';
import { retiredExtensionPath } from './page-paths';
import {
  ApartmentOutlined,
  AppstoreOutlined,
  BookOutlined,
  BranchesOutlined,
  ClusterOutlined,
  CommentOutlined,
  DashboardOutlined,
  LayoutOutlined,
  LockOutlined,
  MessageOutlined,
  ProfileOutlined,
  SafetyOutlined,
  SafetyCertificateOutlined,
  SettingOutlined,
  TeamOutlined,
} from '@ant-design/icons';

export interface NavPage { path: string; name: string; icon: ReactNode; /** 侧栏内分段小标题（按语义拆成 ≤3 项一组，保持同一 nav 容器兼容） */ section?: string; /** 只给市场属主看 */ owner?: true }
/** key 只当菜单键用，不对应路由 */
export interface NavGroup { key: string; name: string; admin?: boolean; /** 不进侧栏，只给页面名、面包屑用（弃用中的旧入口） */ hidden?: boolean; pages: NavPage[] }

/** 入口按原型排（产品化 3fbfd0b）：主入口一列，顺序是 全景、事项、驾驶舱、领域、团队、谁能做什么、工作台市场、经验库（领域照原型 #/domains，统筹 11-20：领域第 1 步先只做列表；「团队」先保留，不在这次替换）。
 *  「会话」（各台机器上的智能体在做什么，直接说一句）只有市场属主看得到，插在事项后面。
 *  按 PATTERNS.md §2.1（每组 ≤6 项）与认知负荷分段：日常（全景/事项/驾驶舱）→ 组织与权限（领域/团队/谁能做什么）→ 市场与知识（工作台市场/经验库）。
 *  属主 2026-11-11：原来的 UI 弃用，按原型重新长；旧版页面直接弃用，不再给任何入口。下面的隐藏组只留页面名给还没删的旧路由用，
 *  旧页面代码的删除单独成 PR。 */
const BASE_GROUPS: NavGroup[] = [
  { key: '/g/main', name: '工作', pages: [
    { path: '/', name: '全景', icon: <DashboardOutlined /> },
    { path: '/work-items', name: '事项', icon: <ProfileOutlined /> },
    { path: '/sessions', name: '会话', icon: <CommentOutlined />, owner: true },
    { path: '/rooms', name: '聊天室', icon: <MessageOutlined />, owner: true },
    { path: '/cockpit', name: '驾驶舱', icon: <LayoutOutlined /> },
    { path: '/areas', name: '领域', section: '组织与权限', icon: <ApartmentOutlined /> },
    { path: '/team', name: '团队', icon: <TeamOutlined /> },
    { path: '/access', name: '谁能做什么', icon: <SafetyOutlined /> },
    { path: '/market', name: '工作台市场', section: '市场与知识', icon: <AppstoreOutlined /> },
    { path: '/knowledge', name: '经验库', icon: <BookOutlined /> },
    { path: '/knowledge-tree', name: '知识树', icon: <BranchesOutlined /> },
  ] },
  { key: '/g/legacy', name: '旧入口', hidden: true, pages: [
    { path: '/attention', name: '等你拍板', icon: null },
    { path: '/sops', name: 'SOP 交付空间', icon: null },
  ] },
  { key: '/g/admin', name: '管理', admin: true, pages: [
    { path: '/mcp-gateways', name: 'MCP 网关', icon: <SafetyCertificateOutlined /> },
    { path: '/vault', name: '凭据库', icon: <LockOutlined /> },
    { path: '/types', name: '类型管理', icon: <ClusterOutlined /> },
    { path: '/settings', name: '设置', icon: <SettingOutlined /> },
  ] },
];

/** 扩展的菜单项并进已有分组；新分组排在「管理」组之前。已清退的页面（page-paths 的 RETIRED_EXTENSION_PATHS）扩展还带着也不进侧栏，
 *  一个分组里只有这样的项时整组不出现 */
function withExtensions(base: NavGroup[]): NavGroup[] {
  const groups = base.map((g) => ({ ...g, pages: [...g.pages] }));
  for (const { group, page } of WEB_EXTENSIONS.flatMap((e) => e.nav ?? [])) {
    if (retiredExtensionPath(page.path)) continue;
    let g = groups.find((x) => x.key === group.key);
    if (!g) { g = { key: group.key, name: group.name ?? group.key, pages: [] }; groups.splice(groups.findIndex((x) => x.hidden || x.admin), 0, g); }
    g.pages.push(page);
  }
  return groups;
}
export const NAV_GROUPS: NavGroup[] = withExtensions(BASE_GROUPS);

/** 当前路径属于哪个分组、哪个页面（详情 /x/:id 归到 /x）；'/' 只精确匹配 */
export function findNav(pathname: string): { group: NavGroup; page: NavPage } | null {
  for (const group of NAV_GROUPS) {
    for (const page of group.pages) {
      if (page.path === '/' ? pathname === '/' : pathname === page.path || pathname.startsWith(page.path + '/')) return { group, page };
    }
  }
  return null;
}
