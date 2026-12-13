/** 看本人事项进度的两个只读 MCP 工具的声明（#1107）。只凭本人签的代办委托用（delegated-work.ts） */
import type { McpToolDef } from './mcp-tools.ts';

export const WORK_TOOL_DEFS: McpToolDef[] = [
  {
    name: 'work_list',
    category: 'read',
    description: '列出本人安排的事和各自走到哪一步，标出哪件在等本人。只有本人签给你的代办委托带「看我安排的事」时可用。',
    inputSchema: { type: 'object', additionalProperties: false, properties: {
      state: { type: 'string', description: '只看一种状态；不给就全列（按最近更新在前，最多 50 件）' },
    } },
  },
  {
    name: 'work_get',
    category: 'read',
    description: '看本人安排的一件事（item_id 来自 work_list）：进展、团队的提问和答复、最近的经过。只读。',
    inputSchema: { type: 'object', additionalProperties: false, required: ['item_id'], properties: {
      item_id: { type: 'string', description: '事项编号' },
    } },
  },
];
export const WORK_TOOL_NAMES: ReadonlySet<string> = new Set(WORK_TOOL_DEFS.map((t) => t.name));
