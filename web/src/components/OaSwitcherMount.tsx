/** OA 共享切换器的挂载点（属主 2026-12-21 贴来的《其他节点 OA 接入共享切换器与应用中心说明》；服务端是 server/src/routes/oa-switcher.ts）。
 *
 *  公共端脚本（同源 /oa-switcher.js）只在加载时找一次挂载点（boot），找不到就不挂、也不留重新挂的入口；侧栏要等登录信息取回来才渲染，
 *  所以样式和脚本都不写在页头：挂载点出现以后看一眼本站接没接 OA（服务端接了时往 index.html 注入 <meta name="wm-oa-switcher" content="on">，
 *  不另发请求，没接时也就没有失败的请求记进控制台），接了才把样式（一次）和脚本插进页面——那时页面早就加载完，脚本一跑就找得到挂载点。外壳被卸下又挂回来（换布局再回来），
 *  挂载点是新的、空的，就再插一次脚本（带计数参数，浏览器会再跑一遍）。
 *  里面的内容由公共端脚本整块写 innerHTML，React 不管：dangerouslySetInnerHTML 放模块常量（每次渲染同一个对象，React 不会回写）。
 *  没接 OA 时不渲染挂载点（返回 null）：页面和接入前一模一样，什么都不插、一个请求都不发。接了时挂载点在脚本写入之前空着、不占地方（样式见 index.css 的 .wm-brand-row）。 */
import { useEffect, useRef } from 'react';

/** 工作台市场在 OA 注册表里的标识：切换器按它标出「当前所在」 */
export const OA_CURRENT_APP_ID = 'workbench-market';
const EXTERNAL = { __html: '' };
let inserted = 0;

/** 把公共端脚本插进页面（第一次不带参数，之后带计数参数让浏览器再跑一遍） */
export function insertOaSwitcherScript(doc: Document = document): HTMLScriptElement {
  inserted += 1;
  const s = doc.createElement('script');
  s.src = inserted === 1 ? '/oa-switcher.js' : `/oa-switcher.js?again=${inserted}`;
  s.async = true;
  s.setAttribute('data-wm-oa-switcher', String(inserted));
  doc.head.appendChild(s);
  return s;
}

/** 本站接没接 OA：服务端注入的标记（server/src/index.ts 的 sendSurfaceIndex） */
export const oaSwitcherOn = (doc: Document = document): boolean => doc.querySelector('meta[name="wm-oa-switcher"]')?.getAttribute('content') === 'on';

/** 把公共端样式插进页头（一页只插一次） */
export function ensureOaSwitcherCss(doc: Document = document): void {
  if (doc.querySelector('link[data-wm-oa-switcher-css]')) return;
  const l = doc.createElement('link');
  l.rel = 'stylesheet';
  l.href = '/oa-switcher.css';
  l.setAttribute('data-wm-oa-switcher-css', '');
  doc.head.appendChild(l);
}

export function OaSwitcherMount() {
  const ref = useRef<HTMLDivElement>(null);
  const on = oaSwitcherOn();
  useEffect(() => {
    if (!on || !ref.current || ref.current.firstChild) return;
    ensureOaSwitcherCss();
    insertOaSwitcherScript();
  }, [on]);
  if (!on) return null;
  return <div ref={ref} className="oa-switcher-mount" data-oa-switcher="" data-oa-current={OA_CURRENT_APP_ID} data-testid="oa-switcher-mount"
    dangerouslySetInnerHTML={EXTERNAL} />;
}
