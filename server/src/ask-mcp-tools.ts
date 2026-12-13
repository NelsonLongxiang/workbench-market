/** 回答提问的两个 MCP 工具的声明（#1107）。只凭本人签的代办委托用（delegated-asks.ts），不能授给会话、不能申请 */
import type { McpToolDef } from './mcp-tools.ts';

export const ASK_TOOL_DEFS: McpToolDef[] = [
  {
    name: 'ask_list',
    category: 'read',
    description: '列出等你替本人回答的提问：别的团队在本人安排的事上问的。只有本人签给你的代办委托带「回答提问」时可用。',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'ask_answer',
    category: 'write',
    description: '替本人回答一条提问（item_id、ask_id 来自 ask_list）。带选项的提问用 answer 填其中一个，否则用 text 写。记在本人名下并注明经助理。放行、验收、退回不在这里。',
    inputSchema: { type: 'object', additionalProperties: false, required: ['item_id', 'ask_id'], properties: {
      item_id: { type: 'string', description: '事项编号' },
      ask_id: { type: 'integer', description: '提问编号' },
      answer: { type: 'string', description: '提问带选项时，选中的那一项原文' },
      text: { type: 'string', description: '自由文字答复' },
    } },
  },
];
export const WORK_CREATE_TOOL = 'work_create';
export const WORK_CREATE_DEF: McpToolDef = {
  name: WORK_CREATE_TOOL,
  category: 'write',
  description: '凭本人签发的「替我安排事项」委托代建一件待过目的事项。重试使用原 idempotency_key。同一席位收到多人的委托时需指定 delegation_id。',
  inputSchema: { type: 'object', additionalProperties: false, required: ['title', 'intent', 'deliverable', 'team', 'idempotency_key'], properties: {
    title: { type: 'string' },
    intent: { type: 'string' },
    deliverable: { type: 'string' },
    team: { type: 'string' },
    idempotency_key: { type: 'string' },
    area: { type: 'string' },
    due: { type: 'string' },
    object: { type: 'string' },
    phase: { type: 'string' },
    priority: { type: 'string' },
    delegation_id: { type: 'string' },
  } },
};
export const ASK_TOOL_NAMES: ReadonlySet<string> = new Set(ASK_TOOL_DEFS.map((t) => t.name));
export const DELEGATED_TOOL_NAMES: ReadonlySet<string> = new Set([...ASK_TOOL_NAMES, WORK_CREATE_TOOL]);
/** 管理员授予、会话申请都用这一句拒 */
export const ASK_TOOL_NOT_GRANTABLE = 'ask_list、ask_answer、work_create 只能凭本人签的代办委托使用（设置页「代办委托」），不能授给会话，也不用申请';
