/** #1108 E3 第 11 组的合成扩展夹具：只给测试用（构建时经 WM_EXTENSIONS_DIR 指到这里，产物写进临时目录），不进正式产物。
 *  路由覆盖现在的几种先后规则：自有页、带参数页、和内置页同名（排在插入点之后的扩展生效、之前的内置页生效）、
 *  已清退的页面（/lifecycle，属主 2026-12-21 清退生命周期全景：扩展带着也不挂、菜单也不出）。菜单一条自有页作对照。 */
import { WmPage } from '@wm/host';

const Page = ({ tag }: { tag: string }) => <WmPage title={`合成扩展 ${tag}`}><div data-testid={`wm-fixture-${tag}`}>wm-fixture:{tag}</div></WmPage>;

export default {
  name: 'wm-fixture',
  routes: [
    { path: '/fixture-board', element: <Page tag="board" /> },
    { path: 'fixture-board/:id', element: <Page tag="item" /> },
    { path: '/settings', element: <Page tag="settings" /> },
    { path: '/team', element: <Page tag="team" /> },
    { path: '/lifecycle', element: <div data-testid="wm-fixture-lifecycle">wm-fixture:lifecycle</div> },
  ],
  nav: [
    { group: { key: '/g/wm-fixture', name: '合成扩展' }, page: { path: '/fixture-board', name: '合成看板', icon: null } },
    { group: { key: '/g/wm-fixture', name: '合成扩展' }, page: { path: '/lifecycle', name: '合成全景', icon: null } },
    { group: { key: '/g/wm-fixture-retired', name: '只有清退页的组' }, page: { path: '/lifecycle', name: '合成全景', icon: null } },
  ],
};
