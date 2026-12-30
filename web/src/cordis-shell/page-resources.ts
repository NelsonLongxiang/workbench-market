import { adminTokenPresent } from '../admin-token';
import { readShellHtml } from '../api';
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

// 口令随离页清除，撤回期内离页可能提前发出。正在输入或有打开的对话框时，也留给本人决定。
function busy() {
  return adminTokenPresent() || !!document.querySelector('.wm-undo, [role="dialog"], [contenteditable="true"], textarea')
    || Array.from(document.querySelectorAll<HTMLInputElement>('input:not([type]), input[type="text"], input[type="password"], input[type="search"]'))
      .some(input => input.value.length > 0);
}

/** 只在已打开的新路由加载失败时核对。绝不执行读回的 HTML，不用它给出的地址导航。 */
export async function recoverPage(signal: AbortSignal) {
  const current = entry(document), at = window.location.href;
  if (!current || history.state?.wmPageRetried || busy()) return;
  try {
    const html = await readShellHtml(AbortSignal.any([signal, AbortSignal.timeout(5_000)]));
    if (!html || signal.aborted) return;
    const template = document.createElement('template');
    template.innerHTML = html;
    const latest = entry(template.content);
    if (!latest || latest === current || window.location.href !== at || history.state?.wmPageRetried || busy()) return;
    // 标记随这一条历史记录跨过刷新。不另存地址、参数或用户输入，保留路由原有的 state。
    history.replaceState({ ...history.state, wmPageRetried: true }, '');
    window.location.reload();
    return true;
  } catch { /* 网络不通、登录跳转或历史记录不可写时只保留手动刷新 */ }
}
