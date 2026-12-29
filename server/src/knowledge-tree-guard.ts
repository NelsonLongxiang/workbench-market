/**
 * 知识树写入内容安全校验与智能体显示名格式化（纯函数，网页与 MCP 共用）。
 *
 * 规则：
 *   · 拒绝明显像口令、令牌、密钥、私钥的内容进入知识树，拒绝时只报字段名，绝不回显原文；
 *   · MCP 会话写的人在树上统一显示「会话名（智能体）」，不露内部会话编号。
 */

const SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i,
  /\bsk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b/,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}\b/,
  /\bglpat-[A-Za-z0-9_-]{16,}\b/,
  /\bwm_[a-z0-9_]{2,24}_[A-Za-z0-9_-]{16,}\b/,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/i,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  /(?:^|[\s,;，；(（])(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|private[_-]?key|client[_-]?secret)\s*[:=：]\s*[^\s,;，；)）]{6,}/i,
  /(?:^|[\s,;，；(（])(?:密码|口令|令牌|密钥|秘钥)\s*[:=：]\s*[^\s,;，；)）]{6,}/,
];

/** 检测文本是否包含疑似口令、令牌、密钥或私钥内容 */
export function looksLikeSecret(text: string): boolean {
  if (!text) return false;
  for (const re of SECRET_PATTERNS) {
    if (re.test(text)) return true;
  }
  return false;
}

/** 格式化 MCP 智能体在树上显示的名字：某某（智能体），不露内部编号 */
export function formatAgentDisplayName(sessionName: string): string {
  const clean = String(sessionName || '').trim().replace(/(?:\s*[（(]智能体[)）])+$/, '').trim();
  return `${clean || '未命名会话'}（智能体）`;
}
