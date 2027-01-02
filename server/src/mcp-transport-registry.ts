/**
 * #1462：一条 MCP 连接自己的标识，以及 initialize 时客户端自报的 clientInfo。
 *
 * 为什么要有：几个客户端可以共用一个会话身份（同一份 Bearer 令牌，例如一台机器上的两个进程，
 * 或者两个人共用一条席位令牌）。mcp_calls 只记 session_name 时，写类调用落到纸上全是同一个名字，
 * 追不出这次写入是哪台机器、哪个客户端做的。
 *
 * 认哪条连接：MCP 的 StreamableHTTP 里客户端可以给 `Mcp-Session-Id`。给了就按它认（同一份令牌下
 * 两个客户端各自 initialize 会拿到不同的值）。没给时退回到 transport 头的组合，再没有就只剩会话身份——
 * 这时候 transport_id 留空，如实表示「这条调用认不出连接」，而不是编一个。
 *
 * clientInfo 只在 initialize 那一句里有：记在这条连接名下，后续同一条连接的每个调用都带上它。
 * 只在内存里：进程重启连接都断，客户端会重新 initialize。
 * @module @nelsonlongxiang/dsh-open-a2a-net/../server/mcp-transport-registry
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import type { IncomingMessage } from 'node:http'

/** 连接注册表：只记最近回过 initialize 的那些，且有时效。 */
const MAX_TRANSPORTS = 2000
/** 一条连接多久没再出现就忘掉它的 clientInfo（与 MCP 连接的自然寿命同量级，不是审计保留期）。 */
const TTL_MS = 6 * 60 * 60 * 1000

type Entry = { clientInfo: string; at: number }

const byTransport = new Map<string, Entry>()

/** 反过来按 clientInfo 找连接时用不上；这里只是给测试和排查看规模。 */
export function transportCount(): number {
  return byTransport.size
}

/** 清掉过期的，必要时丢最旧的。 */
function sweep(now: number): void {
  for (const [key, entry] of byTransport) if (now - entry.at > TTL_MS) byTransport.delete(key)
  while (byTransport.size > MAX_TRANSPORTS) {
    const oldest = byTransport.keys().next()
    if (oldest.done === true) break
    byTransport.delete(oldest.value)
  }
}

/** 请求头里的一个值，去了控制字符、限了长度。 */
function header(req: IncomingMessage, name: string): string {
  const raw = req.headers[name]
  const value = Array.isArray(raw) ? raw[0] : raw
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200) : ''
}

/**
 * 这条请求属于哪条连接。不用会话身份当键：那正是这次要分开的东西。
 * @param req - 进来的请求。
 * @returns 连接标识；认不出时是空串（审计里如实留空，不拿会话身份冒充）。
 */
export function transportIdOf(req: IncomingMessage): string {
  const explicit = header(req, 'mcp-session-id')
  if (explicit !== '') return 'sid:' + explicit
  const agent = header(req, 'user-agent')
  const proto = header(req, 'mcp-protocol-version')
  // 没有 Mcp-Session-Id 时，同一个客户端进程的连续调用至少共享 UA 与协议版本。这比会话身份细，比会话身份诚实。
  if (agent === '' && proto === '') return ''
  return 'ua:' + agent + '|' + proto
}

/**
 * clientInfo 里只留这两个字段，各截到 100 字。
 *
 * MCP 规范只约定 name 与 version；其余字段没有约定形状，客户端（或把配置整块塞进来的 SDK）
 * 完全可能带上 token、password 之类。mcp_calls 是只增的审计表、管理面可读、长期保留，
 * 原样存进去就等于把凭据长期留在库里，还会随导出与日志扩散。
 * 而这张表要的只是「把共用同一身份的调用分开」，name + version 已经够了。
 */
const CLIENT_INFO_FIELDS = ['name', 'version'] as const
const CLIENT_INFO_MAX = 100

/** 一个字段：只收字符串，去控制字符、限长；别的类型（含对象、数组、数字）一律丢掉。 */
function clientInfoField(value: unknown): string {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, CLIENT_INFO_MAX) : ''
}

/** 请求头里的 User-Agent */
export const agentOf = (req: IncomingMessage): string => header(req, 'user-agent')

/** initialize 里自报的名字和版本（同一张白名单）；没报、形状不对的是空串 */
export function clientOf(clientInfo: unknown): { name: string; version: string } {
  const own = clientInfo !== null && typeof clientInfo === 'object' && !Array.isArray(clientInfo) ? clientInfo as Record<string, unknown> : {}
  return { name: clientInfoField(own.name), version: clientInfoField(own.version) }
}

/**
 * initialize 时记下这个客户端自报的 clientInfo，挂在这条连接名下。
 * 只留 name / version 两个字段（白名单），其余一律丢弃、不落库。
 * @param req - initialize 那一句所在的请求。
 * @param clientInfo - JSON-RPC initialize 的 params.clientInfo（形状不保证，不是对象就当没自报）。
 */
export function rememberClientInfo(req: IncomingMessage, clientInfo: unknown): void {
  const transport = transportIdOf(req)
  if (transport === '') return
  if (clientInfo === null || typeof clientInfo !== 'object' || Array.isArray(clientInfo)) return
  const kept: Record<string, string> = {}
  for (const field of CLIENT_INFO_FIELDS) {
    const value = clientInfoField((clientInfo as Record<string, unknown>)[field])
    if (value !== '') kept[field] = value
  }
  const info = Object.keys(kept).length === 0 ? '' : JSON.stringify(kept)
  if (info === '') return
  const now = Date.now()
  sweep(now)
  byTransport.set(transport, { clientInfo: info, at: now })
}

/**
 * 这条请求所属连接的 clientInfo（initialize 记下的那份）。
 * @param req - 进来的请求。
 * @returns JSON 文本；没见过这条连接、或它没自报过，就是空串。
 */
export function clientInfoOf(req: IncomingMessage): string {
  const transport = transportIdOf(req)
  if (transport === '') return ''
  const entry = byTransport.get(transport)
  if (entry === undefined) return ''
  if (Date.now() - entry.at > TTL_MS) { byTransport.delete(transport); return '' }
  return entry.clientInfo
}

/** 只有测试用：把注册表清空，免得用例之间互相看见。 */
export function resetTransports(): void {
  byTransport.clear()
}

/**
 * 这一句请求本身。审计在很深的地方写（工具执行、能力调用里各有几处 mcpAudit），
 * 与其一路把 req 传下去改十几处签名，不如在入口开一个作用域、由 mcpAudit 自己取。
 */
const requestScope = new AsyncLocalStorage<IncomingMessage>()

/** 在这条请求的作用域里跑 fn：它（含其 await 链）里的 mcpAudit 都看得到这条请求。 */
export function withRequest<T>(req: IncomingMessage, fn: () => T): T {
  return requestScope.run(req, fn)
}

/** 当前作用域里的请求；不在任何请求里（启动自检、定时任务）就是 undefined。 */
export function currentRequest(): IncomingMessage | undefined {
  return requestScope.getStore()
}
