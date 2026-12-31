import { adminTokenPresent } from '../admin-token';
import { carry, HALF_CHOSEN, readShellHtml } from '../api';
import { builtinDialogLoaders } from './builtin-dialogs.ts';

type Load = () => Promise<unknown>;

/** 首屏不等这些文件。空闲时一次只读一个模块，不挂载页面、不请求业务数据。 */
export function prepareModules(pages: readonly Load[]) {
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (connection?.saveData) return;
  const loaders = [...pages, ...builtinDialogLoaders.values()];
  let index = 0, disposed = false;
  let idle: number | undefined;
  let timer = window.setTimeout(next, 5_000);
  function next() {
    if (disposed) return;
    if (index === loaders.length) {
      performance.mark('wm:modules-ready');
      return;
    }
    if (document.hidden) {
      document.addEventListener('visibilitychange', next, { once: true });
      return;
    }
    if (document.readyState !== 'complete' || document.querySelector('.wm-mkt-loading, .wm-dir .ant-skeleton')) {
      timer = window.setTimeout(next, 1_000);
      return;
    }
    if (window.requestIdleCallback) idle = window.requestIdleCallback(readOne);
    else timer = window.setTimeout(readOne, 100);
  }
  async function readOne() {
    if (disposed) return;
    if (!document.hidden) {
      // 若旧文件已经下线，停止后台读取，避免把剩下的文件也逐一请求一遍。
      try { await loaders[index++](); } catch { return; }
    }
    next();
  }
  return () => {
    disposed = true;
    window.clearTimeout(timer);
    if (idle !== undefined) window.cancelIdleCallback(idle);
    document.removeEventListener('visibilitychange', next);
  };
}

/** 网页的入口文件：文件名带内容指纹，换一版就换一个。开发时没有 */
export function entry(root: ParentNode) {
  const src = root.querySelector('script[type="module"][src]')?.getAttribute('src');
  return src && /^\/assets\/index-[\w-]+\.js$/.test(src) ? src : null;
}

const LINES = 'input:not([type]), input[type="text"], input[type="password"], input[type="search"]';
/** 框里写着字。看不见的那一格是 antd 拿来量高度的，一直留着上次的字，不算 */
const written = (boxes: string) => Array.from(document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(boxes)).some((box) => box.value.length > 0 && box.getAttribute('aria-hidden') !== 'true');
// 口令随离页清除，撤回期内离页可能提前发出。正在输入或有打开的对话框时，也留给本人决定。
function busy() {
  return adminTokenPresent() || !!document.querySelector('.wm-undo, [role="dialog"], [contenteditable="true"], textarea') || written(LINES);
}

/** 离开这么久（毫秒）还没回来的，看到哪儿、开着什么就不留了 */
const PLACE_MS = 6 * 3_600_000;
/** 重新载入就没了的还在不在（renew.ts）；away：多久没碰过这一页。
 *  再找不回来的一直留着：管理口令、写在框里的字、选了一半的答案、还撤得回的那几秒、开着的对话框、嵌着的网页、贴着的图（data-keep）。会话页输入框里没发的字不算：官方输入框自己留着，再打开还在。
 *  看到哪儿了只留一阵：往上翻到的地方、筛着的、开着的文件（data-place），再点一下就有，不为它一直停在旧版 */
export function holding(away: number): boolean {
  const shown = (what: string) => Array.from(document.querySelectorAll(what)).some((el) => el.getClientRects().length > 0), talk = document.querySelector('[data-conversation-scroll]');
  return adminTokenPresent() || !!carry.get<Map<string, unknown>>(HALF_CHOSEN)?.size || written(`textarea, ${LINES}`) || shown('.wm-undo, [role="dialog"], iframe, [data-keep]')
    || (away < PLACE_MS && (shown('[data-place]') || (!!talk && talk.scrollHeight - talk.clientHeight - talk.scrollTop > 40)));
}

/** 市场现在发的外壳用的是哪个入口文件。只认文件名：绝不执行读回的 HTML，不用它给出的地址导航。 */
export async function latestEntry(signal: AbortSignal) {
  const html = await readShellHtml(signal);
  if (!html) return null;
  const template = document.createElement('template');
  template.innerHTML = html;
  return entry(template.content);
}

/** 只在已打开的新路由加载失败时核对。 */
export async function recoverPage(signal: AbortSignal) {
  const current = entry(document), at = window.location.href;
  if (!current || history.state?.wmPageRetried || busy()) return;
  try {
    const latest = await latestEntry(AbortSignal.any([signal, AbortSignal.timeout(5_000)]));
    if (!latest || latest === current || signal.aborted || window.location.href !== at || history.state?.wmPageRetried || busy()) return;
    // 标记随这一条历史记录跨过刷新。不另存地址、参数或用户输入，保留路由原有的 state。
    history.replaceState({ ...history.state, wmPageRetried: true }, '');
    window.location.reload();
    return true;
  } catch { /* 网络不通、登录跳转或历史记录不可写时只保留手动刷新 */ }
}
