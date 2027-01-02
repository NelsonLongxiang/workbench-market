/**
 * MCP 协议入口 /mcp（StreamableHTTP）：POST 收 JSON-RPC（initialize、ping、tools/list、tools/call）。
 * GET 给已登录会话挂一条 SSE（#1452）：宿主在 notifications/initialized 得到 202 后会自己来挂；授予变更时、上线把它的工具表换了时往上写
 * notifications/tools/list_changed，宿主收到就重新拉 tools/list。网关关、或通知流已满，仍回 405（宿主当没有这条流）。DELETE 回 405。
 * 搬自 index.ts。三条在 index.ts 里连在一起，在原来的位置注册。
 * 会话认定、审计、工具聚合与授权、工具执行都留在 index.ts（MCP 内嵌的 REST 也用），经参数传进来。
 *
 * app 是 HTTP 服务，不是 Express 应用本身：注册的写法和 Express 一样，路由挂在调用那一刻的位置，注册可以撤销。
 */
import type express from 'express';
import type { HttpService } from '../http.ts';
import { HttpError } from '../errors.ts';
import { BENCH_TOOL_DEFS } from '../bench-mcp-tools.ts';

const BENCH_READ_TOOLS = new Set(BENCH_TOOL_DEFS.filter(tool => tool.category === 'read').map(tool => tool.name));
import { addMcpListStream, calling, STREAM_OPENS } from '../mcp-tool-list-bus.ts';
import { svc } from '../context.ts';
import { agentOf, clientOf, rememberClientInfo, withRequest } from '../mcp-transport-registry.ts';
import type { McpService } from '../services/mcp.ts';

/** tools/call 没放行时的唯一应答。开头保留 JSON-RPC 的标准说法，已有的客户端按它认 */
const MCP_CALL_REFUSED = 'Method not found: tools/call。没有这个工具，或本会话没有调它的授权（按台授权的工具还要看是不是给了这个台）。'
  + '调 access_info 查看可用工具与授权状态，用 access_request 申请';
/**
 * 对在这个台上已经有授权的会话明说是哪一种（services/bench-mcp.ts 的 benchRefusalReason 判能不能说）。
 * 这是工具层的拒绝，不是协议层的「没有这个方法」：按 MCP 规范走 isError，带明确的 code 和原因，
 * 不再报 -32601（#1484）。话是固定的，不带请求里的任何东西。
 */
const MCP_CALL_REFUSED_BECAUSE = {
  forbidden: { code: 'forbidden', error: '本会话在这个台上有授权，但不包括这个工具。', hint: '调 access_info 查看已有的授权，用 access_request 申请' },
  'bench-not-found': { code: 'bench-not-found', error: '这个台现在没有登记（可能已经下架或删除）。', hint: '调 access_info 查看现在能用的台' },
} as const;

type McpSess = { id: number; name: string; grants: string[] };
type McpChannel = 'mcp' | 'rest';

/** 从 index.ts 传进来的：会话认定与审计、REST 入口、公开地址、协议版本、工具聚合与授权、工具执行。 */
export interface McpProtocolDeps {
  mcpGatewaySession: (req: express.Request, res: express.Response) => McpSess | null | undefined;
  mcpAudit: (sess: McpSess | null, channel: McpChannel, method: string, tool: string, ok: boolean, error: string, durationMs: number, args: unknown) => void;
  mcpRestInfo: (origin: string) => Record<string, string>;
  mcpPublicOrigin: (req: express.Request) => string;
  MCP_KNOWN_PROTOCOLS: string[];
  MCP_PROTOCOL: string;
  mcpAggregatedTools: () => Promise<{ name: string; description: string; inputSchema: unknown }[]>;
  mcpToolGranted: (sess: McpSess | null, toolName: string) => boolean;
  mcpInvokeTool: (sess: McpSess | null, toolName: string, args: any, channel: McpChannel, origin: string, t0?: number) => Promise<any>;
  /** 这个登记的工具表和上回挂流时比，换过没有 */
  mcpToolsChanged: (sess: McpSess) => boolean;
  /** 结果大就换成引用（渐进开放第 5 步）：两条通道同一个函数 */
  mcpByRef: (sess: McpSess | null, toolName: string, args: any, out: unknown, origin: string) => unknown;
}

export function registerMcpProtocolRoutes(app: HttpService, deps: McpProtocolDeps): void {
  const { mcpGatewaySession, mcpAudit, mcpRestInfo, mcpPublicOrigin, MCP_KNOWN_PROTOCOLS, MCP_PROTOCOL, mcpAggregatedTools, mcpToolGranted, mcpInvokeTool, mcpToolsChanged, mcpByRef } = deps;
  // /mcp 网关化（MCP_GATEWAY=on）：Bearer 有效→会话；无效/缺失/吊销→401+WWW-Authenticate（含 initialize，无兼容期）
  app.post('/mcp', { action: 'mcp.rpc', kind: 'write', statusNotVerdict: 'MCP 会话令牌与工具授权由网关判，不是登录身份的结论' }, async (req, res) => {
    // #1462：在请求作用域里处理，审计才问得到「这条请求是谁发起的」（mcpAudit 从作用域取）。
    // 包在函数体里而不是改签名：外部有按这个签名做变异注入的用例（startup-security-self-probe-http-test 的 hold-probe 锚点）。
    return withRequest(req, () => handle(req, res));
    async function handle(req: express.Request, res: express.Response): Promise<void> {
    const msg = req.body ?? {};
    const fail = (code: number, message: string) => res.json({ jsonrpc: '2.0', id: msg.id ?? null, error: { code, message } });

    // 网关会话判定 + 审计
    const sess = mcpGatewaySession(req, res);
    if (sess === undefined) return;
    const audit = (method: string, tool: string, ok: boolean, error: string, durationMs: number, args: unknown) =>
      mcpAudit(sess, 'mcp', method, tool, ok, error, durationMs, args);
    const t0 = Date.now();

    if (typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      audit('invalid', '', false, 'Invalid Request', 0, msg);
      return fail(-32600, 'Invalid Request');
    }
    if (msg.id === undefined || msg.id === null) return res.status(202).end(); // notification（含 notifications/initialized）——stateless 无会话态需要跟踪
    try {
      if (msg.method === 'initialize') {
        const want = typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : '';
        // #1462：客户端自报的 clientInfo 只在这一句里有。记在这条连接名下，后面同一条连接的每个调用都带上它，
        // 这样几个客户端共用一个会话身份时也能分开。
        rememberClientInfo(req, msg.params?.clientInfo);
        if (sess) svc<McpService>('mcp').clientSeen(sess.id, agentOf(req), clientOf(msg.params?.clientInfo));
        audit('initialize', '', true, '', Date.now() - t0, msg.params);
        const rest = mcpRestInfo(mcpPublicOrigin(req));
        return res.json({
          jsonrpc: '2.0', id: msg.id,
          result: {
            protocolVersion: MCP_KNOWN_PROTOCOLS.includes(want) ? want : MCP_PROTOCOL,
            capabilities: { tools: { listChanged: true } },
            serverInfo: { name: 'workbench-market', version: '0.1.0', title: '工作台市场' },
            instructions: `缺工具先调 access_info。大文件上传下载与资源读取可用同一会话令牌走 REST：${rest.rest_base}（OpenAPI：${rest.openapi_url}）。上传成功的应答自带核对结果（integrity、sha256），不需要下载回读。`,
            ...rest,
          },
        });
      }
      if (msg.method === 'ping') {
        audit('ping', '', true, '', Date.now() - t0, null);
        return res.json({ jsonrpc: '2.0', id: msg.id, result: {} });
      }
      if (msg.method === 'tools/list') {
        const all = await mcpAggregatedTools(); // 本地 + 上游（P2 聚合）
        // 按授权过滤；access_info / access_request 始终列出（缺权限时靠它们看目录、提申请）
        const tools = all.filter((t) => mcpToolGranted(sess, t.name))
          .map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }));
        audit('tools/list', '', true, '', Date.now() - t0, null);
        return res.json({ jsonrpc: '2.0', id: msg.id, result: { tools } });
      }
      if (msg.method === 'tools/call') {
        if (typeof msg.params?.name !== 'string') {
          audit('tools/call', '', false, 'params.name 必填', Date.now() - t0, msg.params);
          return fail(-32602, 'params.name 必填');
        }
        // 未授权与不存在同应答——不泄露存在性
        const toolName = msg.params.name;
        const r = await mcpInvokeTool(sess, toolName, msg.params?.arguments, 'mcp', mcpPublicOrigin(req), t0).finally(sess ? calling(sess.id) : undefined);
        // 在这个台上没有任何授权的：没授权、台不存在、没有这个工具回同一句，一个字都不随请求变（探不出台在不在）。
        // 有别的授权的才分清是哪一种：那是工具层的拒绝，走 isError 带明确的 code，不再报 -32601（#1484）
        if (r.kind === 'not_granted') {
          if (BENCH_READ_TOOLS.has(toolName)) {
            const { code, error, hint } = MCP_CALL_REFUSED_BECAUSE[r.reason ?? 'forbidden'];
            const reason = r.reason ? error : '本会话无权对指定目标调用这个工具。';
            return res.json({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: `执行失败：${reason}${hint}\n${JSON.stringify({ ok: false, code, error: reason, hint })}` }], isError: true } });
          }
          return fail(-32601, r.reason ? `Method not found: tools/call。${r.reason}：${MCP_CALL_REFUSED_BECAUSE[r.reason].error}${MCP_CALL_REFUSED_BECAUSE[r.reason].hint}` : MCP_CALL_REFUSED);
        }
        if (r.kind === 'ok') {
          // 上游结果已是 MCP 形状（{content,isError?}）→ 原样透传（下游客户端语义无损）；
          // 本地工具结果是业务对象 → 序列化为 text content。紧凑 JSON、不缩进：内容一样，换行和缩进只占上下文（渐进开放第 0 步量出来，access_info 省一半左右）
          const out = mcpByRef(sess, toolName, msg.params?.arguments, r.out, mcpPublicOrigin(req));
          if (r.upstream && out === r.out && out && typeof out === 'object' && Array.isArray((out as any).content)) {
            return res.json({ jsonrpc: '2.0', id: msg.id, result: out });
          }
          return res.json({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: JSON.stringify(out) }] } });
        }
        // 工具执行失败按 MCP 规范走 isError（协议层错误才用 JSON-RPC error）
        // 带具名字段的错误（如数据契约 violations）把状态码与字段原样附在后面，agent 能逐条改
        const e = r.error;
        // #1444：正文已经是 e.message。extra.message 若与正文相同，附加段不再重复带一遍。
        const extra = e instanceof HttpError && e.extra ? { ...e.extra } : null;
        if (extra && extra.message === (e.message ?? '')) delete extra.message;
        const detail = extra && Object.keys(extra).length ? `\n${JSON.stringify({ status: e.status, ...extra })}` : '';
        return res.json({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: `执行失败：${e?.message || e}${detail}` }], isError: true } });
      }
      audit(msg.method, '', false, 'Method not found', Date.now() - t0, msg.params);
      return fail(-32601, `Method not found: ${msg.method}`);
    } catch (e: any) {
      audit(msg.method, '', false, 'Internal error', Date.now() - t0, msg.params);
      return fail(-32603, `Internal error: ${e?.message || e}`);
    }
    }
  });
  app.get('/mcp', { action: 'mcp.stream', kind: 'read', statusNotVerdict: '无令牌 401；网关关或通知流已满 405；有效会话挂 SSE，工具表变了写 notifications/tools/list_changed（#1452）' }, (req, res) => {
    const sess = mcpGatewaySession(req, res);
    if (sess === undefined) return; // 401 已经回了
    if (!sess) return res.status(405).json({ error: 'stateless StreamableHTTP：网关未开，无服务端会话流' });
    const stream = addMcpListStream(sess.id, (line) => { res.write(line); });
    if (!stream) return res.status(405).json({ error: '工具表通知流已满，本次不挂（宿主会按没有这条流处理）' });
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(STREAM_OPENS);
    if (mcpToolsChanged(sess)) stream.tell();
    // 心跳用链式 setTimeout，不占用「裸 setInterval」的预算；连接一断就不再排下一次
    let hb: ReturnType<typeof setTimeout> | null = null;
    const beat = () => {
      hb = setTimeout(() => { try { res.write(':ka\n\n'); beat(); } catch { /* 连接已断 */ } }, 20_000);
    };
    beat();
    const close = () => { if (hb) clearTimeout(hb); hb = null; stream.drop(); };
    req.on('close', close);
    res.on('close', close);
  });
  app.delete('/mcp', { action: 'mcp.session-end', kind: 'write', statusNotVerdict: '固定应答：无会话可终止，谁来都是 405' }, (_req, res) => res.status(405).json({ error: '无会话可终止（stateless）' }));
}
