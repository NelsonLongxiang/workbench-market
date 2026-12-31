/**
 * 知识树页「教智能体用」弹窗的引导提示词与跨环境复制工具。
 *
 * 局域网非 HTTPS 地址下，浏览器不提供 navigator.clipboard.writeText（isSecureContext 为 false）。
 * copyTextWithFallback 先尝试现代 Clipboard API，不可用或失败时自动回退到
 * 临时只读 textarea + document.execCommand('copy')，保证两种地址都能复制成功。
 */

export const AGENT_GUIDE_TEMPLATE = `从现在起，你可以用团队的知识树。它在工作台市场（{{origin}}），是大家共用的一棵名词树。

现在做三步：
1. 用市场的 skill_read 工具读技能「wm-knowledge-tree」，照它做。
2. 调 knowledge_tree_get，看树上现在有哪些枝。
3. 挑一个和你手上工作最相关的名词，用 knowledge_tree_search 查一次。

做完用两句话告诉我：树上有哪些枝和你有关，查到的那条用在了哪一步。

以后碰到拿不准的名词先查树；照着做错了就改那一条；同一个问题在两个项目都碰到、或我纠正过你而且别处也成立，才写新的。没有可写的是常态；想长新枝就提请，等我同意。

没有这些工具，就告诉我「还没连上工作台市场」，附上报错原文。`;

export function buildAgentGuidePrompt(origin: string): string {
  const clean = (origin || '').trim().replace(/\/+$/, '');
  return AGENT_GUIDE_TEMPLATE.replace(/\{\{origin\}\}/g, clean || '当前市场地址');
}

export async function copyTextWithFallback(text: string): Promise<boolean> {
  if (
    typeof navigator !== 'undefined'
    && navigator.clipboard
    && typeof navigator.clipboard.writeText === 'function'
    && (typeof window === 'undefined' || window.isSecureContext !== false)
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // 回退到 execCommand('copy')（例如非 HTTPS 局域网地址或浏览器剪贴板权限拒绝）
    }
  }

  if (typeof document === 'undefined' || !document.body) return false;
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.top = '-9999px';
  ta.style.left = '-9999px';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  try {
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    return document.execCommand('copy') === true;
  } catch {
    return false;
  } finally {
    document.body.removeChild(ta);
  }
}
