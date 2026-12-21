/** OA 共享切换器的挂载点（属主 2026-12-21 贴来的《其他节点 OA 接入共享切换器与应用中心说明》；服务端是 server/src/routes/oa-switcher.ts）。
 *
 *  公共端脚本（同源 /oa-switcher.js）只在加载时找一次挂载点（boot），找不到就不挂、也不留重新挂的入口；侧栏要等登录信息取回来才渲染，
 *  所以脚本不写在页头，而是挂载点出现以后由这里插进页面——那时页面早就加载完，脚本一跑就找得到它。外壳被卸下又挂回来（换布局再回来），
 *  挂载点是新的、空的，就再插一次（带计数参数，浏览器会再跑一遍）。
 *  里面的内容由公共端脚本整块写 innerHTML，React 不管：dangerouslySetInnerHTML 放模块常量（每次渲染同一个对象，React 不会回写）。
 *  服务端没接 OA（没设 OA_APPS_REGISTRY_URL）时脚本只是一段注释，挂载点一直是空的、不占地方（样式见 index.css 的 .wm-brand-row）。 */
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

export function OaSwitcherMount() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current && !ref.current.firstChild) insertOaSwitcherScript();
  }, []);
  return <div ref={ref} className="oa-switcher-mount" data-oa-switcher="" data-oa-current={OA_CURRENT_APP_ID} data-testid="oa-switcher-mount"
    dangerouslySetInnerHTML={EXTERNAL} />;
}
