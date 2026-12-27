/**
 * 市场向节点配对、取用「限定动作范围的属主委托」的公用部分（从 seat-sessions.ts 抽出，#1107 A 片）。
 * 每种用途一份范围、一条凭据库条目：席位会话（session.*）、决策卡确认（team.read、decision.decide）、属主本人的话（session.owner-voice）
 * 互不替代，改一种的范围不影响另一种已经配好的凭据。凭据只进市场凭据库；配对中的状态只在内存里。
 */
import { createHash, randomUUID } from 'node:crypto';
import { Service } from '@deepseek-ai/cordis';
import { acceptScopedUserDelegate, createUserClient, type OwnerAction, type UserFailure, type UserResult } from 'market-a2a-user-sdk/sdk/user';
import { noteBlocked, outboundOff } from '../outbound-gate.ts';
import { putVaultCredential, vaultCredential, vaultAvailable } from '../vault-api.ts';
import { keyFingerprint, type A2aPeerService, type PeerRow, type SeenCard } from './a2a-peers.ts';
import type { NodeBinding } from './team.ts';

const PAIR_PATH = '/__dsh_a2a/owner-delegates/pair';
/** 最大的一份是会话清单：自己的、别处报来的各至多两百行，每行带它最后说的两千字 */
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const PAIR_TTL_MS = 10 * 60_000;

type Pairing = { node: PeerRow; by: string; id: string; secret: string; expires: number; polling: boolean };
export type PinnedPeer = Pick<PeerRow, 'id' | 'root_url' | 'key_fingerprint' | 'public_key' | 'status'>;
export type JsonObject = Record<string, unknown>;
export const fail = (status: number, code: string, error: string): UserFailure => ({ ok: false, status, code, error });
export const object = (x: unknown): x is JsonObject => !!x && typeof x === 'object' && !Array.isArray(x);

/** 一种用途的委托：范围、节点上显示的名字、凭据条目标题、错误代号前缀和说法 */
export type DelegateSpec = {
  /** SDK 认得的几种动作走它的客户端；节点后来加的（0.8.29 起）它不认得，请求在 ask 里拼 */
  scope: readonly string[];
  pairName: string;
  titlePrefix: string;
  code: string;
  blocked: string;
  nodeChangedText: string;
  notFoundText: string;
};

/** 节点回的范围要和要的逐项一样：少一项、多一项、换了先后都不收 */
const sameScope = (asked: readonly string[], echoed: unknown): boolean =>
  Array.isArray(echoed) && echoed.length === asked.length && asked.every((action, n) => echoed[n] === action);

/** 代办人、说话的人在节点上怎么写：编号至多 64 字，名字至多 32 字，不带方括号和看不见的字 */
export const nameTag = (who: { principal: string; display_name: string }): { id: string; name: string } => ({
  id: who.principal.length <= 64 ? who.principal : 'wm:' + createHash('sha256').update(who.principal).digest('base64url'),
  name: [...who.display_name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\[\]]/gu, '').trim()].slice(0, 32).join('') || '市场用户',
});

function validPin(peer: PinnedPeer | undefined): peer is PinnedPeer {
  return !!peer && peer.status === 'active' && peer.public_key !== '' && peer.key_fingerprint === keyFingerprint(peer.public_key);
}

/** 读节点最多等这么久 */
const READ_TIMEOUT_MS = 8_000;
/** 读一页：会话在别的机器上的，节点转头去问那台机器，自己最多等十秒 */
export const PAGE_TIMEOUT_MS = 12_000;
/** 说话要等得久一点：闲着的会话已经从内存里收起来了，节点先把它叫醒再送话，最长要半分钟 */
export const PROMPT_TIMEOUT_MS = 45_000;

// Bound the node response before giving it to sdk/user's JSON reader.
const boundedFetch = (timeoutMs: number): typeof fetch => async (input, init) => {
  const reply = await fetch(input, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
  const reader = reply.body?.getReader();
  if (!reader) return reply;
  const parts: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > MAX_RESPONSE_BYTES) { await reader.cancel(); throw new Error('node response too large'); }
    parts.push(value);
  }
  return new Response(Buffer.concat(parts), { status: reply.status, headers: reply.headers });
};

/**
 * 读会话时请节点一件事一条地给（format=events，A2A-NET 0.8.28 起；said：只要两边说的话）。更早的不认，照旧只给说的话，请它留着换行（lines=keep）。
 * after：手上最新的是哪一件，只要它之后的（0.8.32 起；更早的不认，照旧给整页）；skip：每段文字从第几个字给起（0.8.29 起）。用的 SDK 还没有这几个选项，加在它拼好的地址上。
 */
const asEvents = (send: typeof fetch, said: boolean, places: { after?: number; skip?: number }): typeof fetch => (input, init) => {
  const url = new URL(String(input));
  if (init?.method === 'GET' && url.pathname.endsWith('/user/session')) {
    for (const [name, value] of Object.entries({ format: 'events', lines: 'keep', ...(said ? { steps: 'none' } : {}) })) url.searchParams.set(name, value);
    for (const [name, value] of Object.entries(places)) if (value !== undefined) url.searchParams.set(name, String(value));
  }
  return send(url, init);
};

/** 睡着的会话没叫醒，那台说的是为什么（A2A-NET 0.8.30 起；更早的不说）：只递认得的几种，页面照着写成人话（web/src/seat-session.ts 的 notWoken） */
const NOT_WOKEN = ['memory', 'excluded', 'loading', 'reset', 'failed'];
/** 话没打进别的电脑上开着的窗口（0.8.32 起），那台说的是为什么。页面照着写成人话（web/src/node-session.ts 的 NOT_TYPED） */
const NOT_TYPED = ['off', 'window', 'exited', 'dialog', 'draft', 'view', 'closed', 'access', 'unsent'];
const REASONS = new Map<string, readonly string[]>([['not-live', NOT_WOKEN], ['window', NOT_TYPED]]);
type Refusal = UserFailure & { why?: unknown; confirm?: unknown };

export function nodeFailure(result: Refusal, token?: string): UserFailure {
  const validStatus = Number.isInteger(result.status) && result.status >= 400 && result.status < 600;
  const sanitize = (text: string) => (token ? text.replaceAll(token, '[redacted]') : text).slice(0, 512);
  const why = REASONS.get(result.code)?.find((x) => x === result.why);
  // 那台的屏幕上正问着让不让这个浏览器说话：框里写着这四个字，页面上也写，他对得上才点「允许」
  const confirm = result.code === 'browser-asks' && typeof result.confirm === 'string' && /^[A-Z0-9]{4}$/.test(result.confirm) ? { confirm: result.confirm } : {};
  return { ...fail(validStatus ? result.status : 502, sanitize(result.code), sanitize(result.error)), ...(why ? { why } : {}), ...confirm };
}

export abstract class NodeDelegateService extends Service {
  private readonly pairings = new Map<string, Pairing>();
  protected readonly spec: DelegateSpec;

  constructor(ctx: any, name: string, spec: DelegateSpec) {
    super(ctx, name);
    this.spec = spec;
  }

  protected get peers(): A2aPeerService { return this.ctx.get('a2aPeers') as A2aPeerService; }

  protected nodeChanged(): UserFailure { return fail(409, this.spec.code + '_node_changed', this.spec.nodeChangedText); }
  protected vaultLocked(): UserFailure { return fail(503, this.spec.code + '_vault_unavailable', '无法读取节点委托凭据，请检查市场凭据库和配对状态'); }
  protected missing(): UserFailure { return fail(404, this.spec.code + '_not_found', this.spec.notFoundText); }
  private scopeMissing(): UserFailure { return fail(409, this.spec.code + '_node_version', '节点未返回完整动作范围，节点版本过低或配对应答不一致'); }

  protected credentialTitle(node: PinnedPeer): string {
    return this.spec.titlePrefix + ' ' + node.id + ' ' + node.key_fingerprint;
  }

  protected pin(node: NodeBinding): PinnedPeer | undefined {
    const peer = this.peers.byRoot(node.peer_root);
    return validPin(peer) && peer.root_url === node.peer_root && peer.key_fingerprint === node.key_fingerprint ? peer : undefined;
  }

  protected current(peer: PinnedPeer): boolean {
    return this.pin({ peer_root: peer.root_url, key_fingerprint: peer.key_fingerprint })?.id === peer.id;
  }

  /** 名片还是登记时那一张的，交出这次取到的；对不上、取不到是 null */
  protected async checkCard(peer: PinnedPeer): Promise<SeenCard | null> {
    try {
      const card = await this.peers.fetchVerifiedCard(peer.root_url);
      return keyFingerprint(card.publicKey) === peer.key_fingerprint && this.current(peer) ? card : null;
    } catch { return null; }
  }

  /** 和这份委托记在一条里、取的时候也要对上的：范围，本人的那份另有是谁配的 */
  protected credentialFields(_by: string): Record<string, string> { return { scope: JSON.stringify(this.spec.scope) }; }

  /** 取这个节点上本用途的令牌。条目缺、钥匙指纹或范围对不上，都当没有 */
  protected async storedSecret(node: PinnedPeer, by = ''): Promise<string | null> {
    const stored = await vaultCredential(this.credentialTitle(node));
    return stored && stored.id === node.key_fingerprint && Object.entries(this.credentialFields(by)).every(([k, v]) => stored.fields[k] === v) ? stored.secret : null;
  }

  protected async storedDelegate(node: PinnedPeer) {
    const secret = await this.storedSecret(node), scope = this.spec.scope as readonly OwnerAction[];
    const issued = secret && acceptScopedUserDelegate(scope, { state: 'approved', scope, token: secret });
    return secret && issued && issued.ok ? { delegate: issued.delegate, secret } : null;
  }

  /** 对节点上的会话办一件 SDK 还没有的事：写法照它，同样的头、不跟着跳转、答复有上限；没收到答复、节点不接，也回同样的失败。不带 body 是读 */
  protected async ask(node: PinnedPeer, secret: string, path: string, body?: JsonObject, timeoutMs = READ_TIMEOUT_MS): Promise<UserResult<JsonObject>> {
    const refused = (status: number, { code, error, why, confirm }: JsonObject) => nodeFailure(
      { ...fail(status, typeof code === 'string' ? code : 'node-refused', typeof error === 'string' ? error : '节点没有接这个请求'), why, confirm }, secret);
    try {
      const reply = await boundedFetch(timeoutMs)(node.root_url + '/__dsh_a2a/user/session/' + path, {
        cache: 'no-store', ...(body ? { method: 'POST', headers: { 'content-type': 'application/json', 'x-dsh-owner-delegate': secret }, body: JSON.stringify(body) } : { headers: { 'x-dsh-owner-delegate': secret } }),
      });
      const fields: unknown = await reply.json().catch(() => null);
      return reply.ok && object(fields) && fields.ok === true ? { ...fields, ok: true } : refused(reply.status, object(fields) ? fields : {});
    } catch { return refused(502, { code: 'node-unavailable', error: '没收到节点的答复' }); }
  }

  /** 节点客户端。代办人只用于节点留痕，不参与授权。SDK 回失败时只留代号和说法，没叫醒的原因（why）从节点的答复里另外取 */
  protected clientFor(node: PinnedPeer, delegate: NonNullable<Awaited<ReturnType<NodeDelegateService['storedDelegate']>>>['delegate'],
    actor: { principal: string; display_name: string }, { timeoutMs = READ_TIMEOUT_MS, said = false, after, skip }: { timeoutMs?: number; said?: boolean; after?: number; skip?: number } = {}) {
    const send = asEvents(boundedFetch(timeoutMs), said, { after, skip });
    let why: unknown;
    const client = createUserClient({
      baseUrl: node.root_url, delegate, onBehalfOf: nameTag(actor),
      fetch: async (input, init) => {
        const reply = await send(input, init), fields: unknown = reply.ok ? null : await reply.clone().json().catch(() => null);
        why = object(fields) ? fields.why : undefined;
        return reply;
      },
    });
    return { ...client, prompt: async (...ask: Parameters<typeof client.prompt>) => { const result = await client.prompt(...ask); return result.ok ? result : { ...result, why }; } };
  }

  private async pairingRequest(peer: PinnedPeer, fields: JsonObject): Promise<UserResult<{ body: JsonObject }>> {
    const failed = (status: number) => fail(status, this.spec.code + '_pairing_failed', '节点未能完成配对请求');
    try {
      const reply = await boundedFetch(READ_TIMEOUT_MS)(peer.root_url + PAIR_PATH, {
        method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify(fields),
      });
      const body: unknown = await reply.json();
      if (!reply.ok || !object(body)) return failed(reply.status === 429 ? 429 : 502);
      return { ok: true, body };
    } catch { return failed(502); }
  }

  protected off(): UserFailure | undefined {
    if (!outboundOff()) return undefined;
    noteBlocked(this.spec.blocked);
    return fail(503, 'outbound_off', '对外已断开（WM_OUTBOUND=off）');
  }

  async startPairing(peerId: string, by: string) {
    const off = this.off();
    if (off) return off;
    const peer = this.peers.byId(peerId);
    if (!validPin(peer) || !await this.checkCard(peer)) return this.nodeChanged();
    for (const [handle, pairing] of this.pairings) if (pairing.expires <= Date.now() && !pairing.polling) this.pairings.delete(handle);
    const busy = () => fail(429, this.spec.code + '_pairing_busy', '市场当前等待中的配对过多');
    if (this.pairings.size >= 128) return busy();
    const result = await this.pairingRequest(peer, { action: 'start', name: this.spec.pairName, scope: this.spec.scope });
    if (!result.ok) return result;
    const { body } = result;
    if (!sameScope(this.spec.scope, body.scope)) return this.scopeMissing();
    const expiry = typeof body.expiresAt === 'string' ? Date.parse(body.expiresAt) : NaN;
    if (body.ok !== true || typeof body.id !== 'string' || !body.id || body.id.length > 200 ||
        typeof body.code !== 'string' || !body.code || body.code.length > 32 ||
        typeof body.secret !== 'string' || !body.secret || body.secret.length > 200 || !Number.isFinite(expiry) || expiry <= Date.now()) {
      return fail(502, this.spec.code + '_pairing_invalid', '节点返回了无效配对应答');
    }
    if (!this.current(peer)) return this.nodeChanged();
    if (this.pairings.size >= 128) return busy();
    const handle = randomUUID();
    const expires = Math.min(expiry, Date.now() + PAIR_TTL_MS);
    this.pairings.set(handle, { node: peer, by, id: body.id, secret: body.secret, expires, polling: false });
    return { ok: true as const, handle, code: body.code, expires_at: new Date(expires).toISOString() };
  }

  async pollPairing(handle: string, by: string) {
    const off = this.off();
    if (off) return off;
    const pending = this.pairings.get(handle);
    if (!pending || pending.by !== by || pending.expires <= Date.now()) return this.missing();
    if (pending.polling) return fail(409, this.spec.code + '_pairing_busy', '此配对已有领取请求');
    pending.polling = true;
    try {
      if (!await this.checkCard(pending.node)) return this.nodeChanged();
      if (!await vaultAvailable()) return this.vaultLocked();
      if (pending.expires <= Date.now() || !this.current(pending.node)) return this.nodeChanged();
      const result = await this.pairingRequest(pending.node, { action: 'poll', id: pending.id, secret: pending.secret });
      if (!result.ok) return result;
      const state = result.body.state;
      if (state === 'waiting') return { ok: true as const, state };
      this.pairings.delete(handle);
      if (state === 'denied' || state === 'expired' || state === 'not-found') return { ok: true as const, state };
      const { token, scope } = result.body;
      if (state !== 'approved' || typeof token !== 'string' || !token || !sameScope(this.spec.scope, scope)) return this.scopeMissing();
      if (!this.current(pending.node)) return this.nodeChanged();
      await putVaultCredential(this.credentialTitle(pending.node), pending.node.key_fingerprint, token, this.credentialFields(by));
      return { ok: true as const, state };
    } catch { return this.vaultLocked(); }
    finally { pending.polling = false; }
  }
}
