/** #1108 E3 第 11 组的合成扩展夹具：只给测试用（构建时经 WM_EXTENSIONS_DIR 指到这里，产物写进临时目录），不进正式产物。
 *  路由覆盖现在的几种先后规则：自有页、带参数页、和内置页同名（排在全景页之后的扩展生效、之前的内置页生效）、全景页特例。 */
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
};
