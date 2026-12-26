/** 放给属主、等他点的三个 MCP 工具的声明（services/session-drafts.ts）。只能放、看、收回自己放的；发和点都由他在市场里自己来 */
import type { McpToolDef } from './mcp-tools.ts';

export const SESSION_DRAFT_TOOL_DEFS: McpToolDef[] = [
  {
    name: 'session_draft_put',
    category: 'write',
    description: '放一条给市场属主，等他自己点：请他办的一件事，或者替他拟好的一句话。请他办事写 title，进他首页的「要你动手」；他点了哪个回答，那一句就当他本人的话发进 session 那个会话，说不了话的会话用 session_draft_list 看他点了哪个。替他拟话写 text，进那个会话的输入框，他看过再点发出。替他发、替他点都不行。重复放只算一份，要改先收回；没写 by 的三天过期。',
    inputSchema: { type: 'object', additionalProperties: false, required: ['node', 'session'], properties: {
      node: { type: 'string', description: '会话在哪个节点：会话页地址里 node= 后面的，或者它的主机:端口' },
      session: { type: 'string', description: '话送进哪个会话，请他办事就写你自己的。编号写全（会话页地址里 s= 后面的）' },
      text: { type: 'string', description: '拟好的原话，4000 字以内，照他要说的写，不写替谁说。和 answers 只能给一样' },
      title: { type: 'string', description: '请他做什么，60 字以内' },
      advice: { type: 'string', description: '你建议怎么选，200 字以内' },
      why: { type: 'string', description: '为什么，写事实，300 字以内' },
      by: { type: 'string', description: '几点前要，写成 2026-01-05T18:00:00+08:00，最远 30 天，过了自己收起' },
      link: { type: 'string', description: '去哪点：完整网址，或者市场里 / 开头的地址，直接落到那一处' },
      steps: { type: 'array', items: { type: 'string' }, description: '怎么做，最多 5 步，每步 200 字以内' },
      answers: { type: 'array', description: '能点的回答，最多 3 个，建议的放第一个；不写就是「办好了」',
        items: { type: 'object', additionalProperties: false, required: ['label'], properties: {
          label: { type: 'string', description: '按钮上的字，12 字以内' }, text: { type: 'string', description: '点了发出去的话，200 字以内，不写就是按钮上的字' },
        } } },
    } },
  },
  {
    name: 'session_draft_list',
    category: 'read',
    description: '看你放给属主的几条现在怎样：waiting 等他点，sent 他点了，dropped 他不用，withdrawn 你收回了，expired 过期。点了回答的写明是哪一个（picked）、送没送进那个会话（delivered，没送进去的照 picked 办），发了拟好的话的写明他改没改过（changed）；own 是算不算他本人说的。只列你自己放的，新的在前，最多 50 条。',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'session_draft_withdraw',
    category: 'write',
    description: '收回你放给属主的一条。只能收回自己放的、他还没点的。',
    inputSchema: { type: 'object', additionalProperties: false, required: ['draft'], properties: {
      draft: { type: 'string', description: '编号，session_draft_put 应答里的 id' },
    } },
  },
];
export const SESSION_DRAFT_TOOLS: ReadonlySet<string> = new Set(SESSION_DRAFT_TOOL_DEFS.map((t) => t.name));
