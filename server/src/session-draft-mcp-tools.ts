/** 替属主拟一句话的三个 MCP 工具的声明（services/session-drafts.ts）。只能放、看、收回自己放的；发由他在会话页上自己点 */
import type { McpToolDef } from './mcp-tools.ts';

export const SESSION_DRAFT_TOOL_DEFS: McpToolDef[] = [
  {
    name: 'session_draft_put',
    category: 'write',
    description: '替市场属主拟一句话，放进某个会话的输入框，等他看过、改过、自己点发出。这里发不出去：他点了，那个会话才收到，按他本人说的算。同一句重复放只算一份，要改就先收回再放。三天没发自动过期。应答里有编号和能给他点的链接。',
    inputSchema: { type: 'object', additionalProperties: false, required: ['node', 'session', 'text'], properties: {
      node: { type: 'string', description: '会话在哪个节点：市场登记的编号（会话页地址里 node= 后面的），或者它的地址（主机:端口）' },
      session: { type: 'string', description: '会话编号，写全（会话页地址里 s= 后面的）' },
      text: { type: 'string', description: '拟好的原话，4000 字以内。照他要说的写：发出去就是他说的，不用写你是谁、替谁说' },
    } },
  },
  {
    name: 'session_draft_list',
    category: 'read',
    description: '看你替属主拟的几句现在怎样：waiting 等他发，sent 他发了，dropped 他不用，withdrawn 你收回了，expired 过期。发了的写明他改没改过原话（changed）、那台节点当他本人说的还是当代办（own）。只列你自己放的，新的在前，最多 50 条。',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'session_draft_withdraw',
    category: 'write',
    description: '收回你替属主拟的一句。只能收回自己放的、他还没发的。',
    inputSchema: { type: 'object', additionalProperties: false, required: ['draft'], properties: {
      draft: { type: 'string', description: '草稿编号，session_draft_put 应答里的 id' },
    } },
  },
];
export const SESSION_DRAFT_TOOLS: ReadonlySet<string> = new Set(SESSION_DRAFT_TOOL_DEFS.map((t) => t.name));
