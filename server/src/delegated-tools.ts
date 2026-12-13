/**
 * 只凭本人签的代办委托能用的 MCP 工具（#1107）：回答提问（delegated-asks.ts）、看事项进度（delegated-work.ts）。
 * 它们不看会话的授予，网关关着也不放开，管理员不能授给会话、会话也不能申请。
 */
import { ASK_TOOL_NAMES, WORK_CREATE_TOOL } from './ask-mcp-tools.ts';
import { delegatedAskSelfCheck, delegatedAskTool, runAskTool } from './delegated-asks.ts';
import { delegatedCreateTool, runDelegatedCreate } from './delegated-create.ts';
import { delegatedWorkTool, runWorkTool } from './delegated-work.ts';
import { WORK_TOOL_NAMES } from './work-mcp-tools.ts';

export const DELEGATED_ONLY_NAMES: ReadonlySet<string> = new Set([...ASK_TOOL_NAMES, ...WORK_TOOL_NAMES, WORK_CREATE_TOOL]);
export const DELEGATED_ONLY_NOT_GRANTABLE = '这个工具只能凭本人签的代办委托使用（设置页「代办委托」），不能授给会话，也不用申请';

export const delegatedOnlyGranted = (sessionId: number, toolName: string): boolean =>
  toolName === WORK_CREATE_TOOL ? delegatedCreateTool(sessionId)
    : ASK_TOOL_NAMES.has(toolName) ? delegatedAskTool(sessionId) : delegatedWorkTool(sessionId);
/** 此刻没有对应的委托返回 null（按未授权处理） */
export const runDelegatedOnly = async (sessionId: number, toolName: string, args: unknown): Promise<unknown> =>
  toolName === WORK_CREATE_TOOL ? runDelegatedCreate(sessionId, args)
    : ASK_TOOL_NAMES.has(toolName) ? runAskTool(sessionId, toolName, args) : runWorkTool(sessionId, toolName, args);

/** 启动自检：不是席位主体的会话一个都拿不到 */
export function delegatedOnlySelfCheck(): { ok: boolean; reason: string | null } {
  const asks = delegatedAskSelfCheck();
  if (!asks.ok) return asks;
  return (delegatedWorkTool(-1) || delegatedCreateTool(-1)) ? { ok: false, reason: 'delegated-tool-open-to-anyone' } : { ok: true, reason: null };
}
