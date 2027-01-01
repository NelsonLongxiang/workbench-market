/**
 * 市场向节点配对、取用「限定动作范围的属主委托」的公用部分（从 seat-sessions.ts 抽出，#1107 A 片）。
 * 每种用途一份范围、一条凭据库条目：席位会话（session.*）、决策卡确认（team.read、decision.decide）、属主本人的话（session.owner-voice）、
 * 属主亲手办的几样（owner-hands.ts）、看会话的文件（session-files.ts）。互不替代，改一种的范围不影响另一种已经配好的凭据。凭据只进市场凭据库；配对中的状态只在内存里。
 */
import { createHash, randomUUID } from 'node:crypto';
import { Service } from '@deepseek-ai/cordis';
import { acceptScopedUserDelegate, createUserClient, type OwnerAction, type UserFailure, type UserResult } from 'market-a2a-user-sdk/sdk/user';
import { noteBlocked, outboundOff } from '../outbound-gate.ts';
import { putVaultCredential, vaultCredential, vaultCredentialFields, vaultAvailable } from '../vault-api.ts';
import { keyFingerprint, type A2aPeerService, type PeerRow, type SeenCard } from './a2a-peers.ts';
import type { GrantService } from './grant.ts';
import type { NodeSessionService } from './node-sessions.ts';
import type { NodeBinding } from './team.ts';

const PAIR_PATH = '/__dsh_a2a/owner-delegates/pair';
/** 最大的一份是会话清单：自己的、别处报来的各至多两百行，每行带它最后说的两千字 */
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const PAIR_TTL_MS = 10 * 60_000;

type Pairing = { node: PeerRow; by: string; id: string; code: string; secret: string; expires: number; polling: boolean };
/** 给页面的：要对的短码、几时过期、到那台自己的页面上哪去点（一打开就停在这一行） */
const toAllow = (handle: string, { node, id, code, expires }: Pairing) => ({ ok: true as const, handle, code, expires_at: new Date(expires).toISOString(), url: `${node.root_url}/__dsh_a2a_nexus/?pairing=${encodeURIComponent(id)}` });
export type PinnedPeer = Pick<PeerRow, 'id' | 'root_url' | 'key_fingerprint' | 'public_key' | 'status'>;
export type JsonObject = Record<string, unknown>;
export const fail = (status: number, code: string, error: string): UserFailure => ({ ok: false, status, code, error });
export const object = (x: unknown): x is JsonObject => !!x && typeof x === 'object' && !Array.isArray(x);

/** 一种用途的委托：范围、节点上显示的名字、凭据条目标题、错误代号前缀和说法 */
export type DelegateSpec = {
  /** SDK 认得的几种动作走它的客户端；节点后来加的（0.8.29 起）它不认得，请求在 ask 里拼 */
  scope: readonly string[];
  /** 管多少天，写在他点「允许」的那一行。不写的，节点给三十天 */
  days?: number;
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
/** 说话、停下要等得久一点：闲着的会话已经从内存里收起来了，节点先把它叫醒再送话；停别的电脑上的，要看到它真停了才回。最长都要半分钟 */
export const PROMPT_TIMEOUT_MS = 45_000;

// Bound the node response before giving it to a JSON reader.
export async function bounded(reply: Response): Promise<Response> {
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
}
const boundedFetch = (timeoutMs: number): typeof fetch => async (input, init) => bounded(await fetch(input, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) }));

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
/** 别的电脑上的会话，现在插不了话、停不下来，为什么（0.8.41 起）：那个程序没留入口；那个 Codex 没接共用的后台服务；那台的程序是旧版；后面几样和不能打字的同义；两台都报了它；那台没声了。
 *  清单那一行上写的，和停的时候回的，是同一套 */
export const CANNOT = ['no-entry', 'no-server', 'older', 'off', 'window', 'access', 'exited', 'dialog', 'ambiguous', 'lost'];
/** 文件读不出来（0.8.40 起）：那台电脑的屏幕上正问让不让读这个文件夹。那台的定时看不了（0.8.37 起）：没装、装的版本不对 */
const REASONS = new Map<string, readonly string[]>([
  ['not-live', NOT_WOKEN], ['window', NOT_TYPED], ['no-stop', CANNOT], ['no-recall', CANNOT], ['no-model', CANNOT], ['no-lets', CANNOT],
  ['unreadable', ['asks']], ['no-schedules', ['absent', 'version']], ['images', ['type', 'size', 'form', 'number']],
]);
/** 文件在会话的文件夹外面，要他再点一样才给看（0.8.39 起） */
export const HANDED = 'session.handed';
type Refusal = UserFailure & { why?: unknown; confirm?: unknown; needs?: unknown; bytes?: unknown; most?: unknown };

export function nodeFailure(result: Refusal, token?: string): UserFailure {
  const validStatus = Number.isInteger(result.status) && result.status >= 400 && result.status < 600;
  const sanitize = (text: string) => (token ? text.replaceAll(token, '[redacted]') : text).slice(0, 512);
  const why = REASONS.get(result.code)?.find((x) => x === result.why);
  // 那台的屏幕上正问着让不让这个浏览器说话：框里写着这四个字，页面上也写，他对得上才点「允许」
  const confirm = result.code === 'browser-asks' && typeof result.confirm === 'string' && /^[A-Z0-9]{4}$/.test(result.confirm) ? { confirm: result.confirm } : {};
  const size = (n: unknown) => (Number.isSafeInteger(n) ? n : undefined);
  const file = result.code === 'outside' && result.needs === HANDED ? { needs: HANDED } : result.code === 'too-large' ? { bytes: size(result.bytes), most: size(result.most) } : {};
  return { ...fail(validStatus ? result.status : 502, sanitize(result.code), sanitize(result.error)), ...(why ? { why } : {}), ...confirm, ...file };
}
/** 节点直接答的没接：代号和说法照它的，没写的补上 */
export const refusal = (status: number, fields: unknown, secret: string): UserFailure => {
  const { code, error, ...more } = object(fields) ? fields : {};
  return nodeFailure({ ...more, ...fail(status, typeof code === 'string' ? code : 'node-refused', typeof error === 'string' ? error : '节点没有接这个请求') }, secret);
};
/** 没收到答复的 */
export const silent = (): UserFailure => fail(502, 'node-unavailable', '没收到节点的答复');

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

  /** 有没有这份委托，管到几时：不取出来。写着哪天以前配的（没记到期的）是 null，没有的是 undefined */
  async lasts(node: PinnedPeer, by = ''): Promise<string | null | undefined> {
    const kept = await vaultCredentialFields(this.credentialTitle(node), node.key_fingerprint, this.credentialFields(by));
    return kept ? typeof kept.until === 'string' ? kept.until : null : undefined;
  }

  protected async storedDelegate(node: PinnedPeer) {
    const secret = await this.storedSecret(node), scope = this.spec.scope as readonly OwnerAction[];
    const issued = secret && acceptScopedUserDelegate(scope, { state: 'approved', scope, token: secret });
    return secret && issued && issued.ok ? { delegate: issued.delegate, secret } : null;
  }

  /** 对节点上的会话办一件 SDK 还没有的事：写法照它，同样的头、不跟着跳转、答复有上限；没收到答复、节点不接，也回同样的失败。不带 body 是读 */
  protected async ask(node: PinnedPeer, secret: string, path: string, body?: JsonObject, timeoutMs = READ_TIMEOUT_MS): Promise<UserResult<JsonObject>> {
    try {
      const reply = await boundedFetch(timeoutMs)(node.root_url + '/__dsh_a2a/user' + (path.startsWith('/') ? path : '/session/' + path), {
        cache: 'no-store', ...(body ? { method: 'POST', headers: { 'content-type': 'application/json', 'x-dsh-owner-delegate': secret }, body: JSON.stringify(body) } : { headers: { 'x-dsh-owner-delegate': secret } }),
      });
      const fields: unknown = await reply.json().catch(() => null);
      if (reply.ok && object(fields) && fields.ok === true) return { ...fields, ok: true };
      const no = refusal(reply.status, fields, secret);
      // 开关：几台电脑都报着的一个会话，有一台没办成，答的是那一台的错，别的撤下来的几句照样写在里面。session-lets.ts 收下，往外只交句数
      return path === 'lets' && object(fields) ? { ...no, recalled: fields.recalled, going: fields.going } as UserFailure : no;
    } catch { return silent(); }
  }

  /** 节点客户端。代办人只用于节点留痕，不参与授权。SDK 回失败时只留代号和说法，为什么没送到、没停成（why）从节点的答复里另外取 */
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
    const telling = <A extends unknown[], R extends { ok: boolean }>(send: (...ask: A) => Promise<R>) => async (...ask: A) => { const result = await send(...ask); return result.ok ? result : { ...result, why }; };
    return { ...client, prompt: telling(client.prompt), stop: telling(client.stop) };
  }

  private async pairingRequest(peer: PinnedPeer, fields: JsonObject): Promise<UserResult<{ body: JsonObject }>> {
    const failed = (status: number, text = '节点未能完成配对请求', what = '_pairing_failed') => fail(status, this.spec.code + what, text);
    try {
      const reply = await boundedFetch(READ_TIMEOUT_MS)(peer.root_url + PAIR_PATH, {
        method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify(fields),
      });
      const body: unknown = await reply.json();
      if (reply.status === 429) return failed(429, object(body) && body.code === 'busy' ? '那台上等着点「允许」的已经满了：先去点掉，或者过十分钟再来' : '刚才要得太勤了，过十分钟再来');
      // 开始的时候说写法不对：它不认得这一样
      if (reply.status === 400 && fields.action === 'start') return failed(409, '那台的 A2A-NET 还没升级，还给不了这一样', '_node_version');
      if (!reply.ok || !object(body)) return failed(502);
      return { ok: true, body };
    } catch { return failed(502); }
  }

  protected off(): UserFailure | undefined {
    if (!outboundOff()) return undefined;
    noteBlocked(this.spec.blocked);
    return fail(503, 'outbound_off', '对外已断开（WM_OUTBOUND=off）');
  }

  /** 要一份委托。上一次要的还等着他点，就还是那一个：重复点、刷新以后再点，那台上不会摆出两行 */
  async startPairing(peerId: string, by: string) {
    const off = this.off();
    if (off) return off;
    const peer = this.peers.byId(peerId);
    if (!validPin(peer) || !await this.checkCard(peer)) return this.nodeChanged();
    // 凭据库锁着就先说：让他到那台点完了才发现收不进来，那一下白点
    if (!await vaultAvailable()) return this.vaultLocked();
    for (const [handle, pairing] of this.pairings) if (pairing.expires <= Date.now() && !pairing.polling) this.pairings.delete(handle);
    const [again] = [...this.pairings].filter(([, p]) => p.by === by && p.node.id === peer.id && p.node.key_fingerprint === peer.key_fingerprint && p.expires - Date.now() > 60_000);
    if (again) return toAllow(...again);
    const busy = () => fail(429, this.spec.code + '_pairing_busy', '市场当前等待中的配对过多');
    if (this.pairings.size >= 128) return busy();
    const { days } = this.spec, result = await this.pairingRequest(peer, { action: 'start', name: this.spec.pairName, scope: this.spec.scope, ...(days ? { days } : {}) });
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
    const handle = randomUUID(), pairing: Pairing = { node: peer, by, id: body.id, code: body.code, secret: body.secret, expires: Math.min(expiry, Date.now() + PAIR_TTL_MS), polling: false };
    this.pairings.set(handle, pairing);
    return toAllow(handle, pairing);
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
      // retry：点过「允许」了，那台一时没发出来，再领一次
      if (state === 'waiting' || state === 'retry') return { ok: true as const, state: 'waiting' as const };
      this.pairings.delete(handle);
      if (state === 'denied' || state === 'expired' || state === 'not-found') return { ok: true as const, state };
      const { token, scope } = result.body;
      if (state !== 'approved' || typeof token !== 'string' || !token || !sameScope(this.spec.scope, scope)) return this.scopeMissing();
      if (!this.current(pending.node)) return this.nodeChanged();
      const { days } = this.spec;
      await putVaultCredential(this.credentialTitle(pending.node), pending.node.key_fingerprint, token, { ...this.credentialFields(by), ...(days ? { until: new Date(Date.now() + days * 86_400_000).toISOString() } : {}) });
      return { ok: true as const, state };
    } catch { return this.vaultLocked(); }
    finally { pending.polling = false; }
  }
}

export type Person = { principal: string; display_name: string };
/** 用他本人那份委托对一个节点办一件事：path 对着会话，/ 开头的是那台别的地址。不带 body 是读；带的，写明是他本人 */
export type Hand = (path: string, body?: JsonObject, timeoutMs?: number) => Promise<UserResult<JsonObject>>;
/**
 * 属主本人的委托：是谁配的，就只认谁，别的人就算也是市场属主也用不上。
 * 节点说过不认的那几份（委托撤了、换回了旧版本）之后当没配过，直到重新配对或者重启。
 */
export abstract class OwnDelegateService extends NodeDelegateService {
  private readonly refused = new Set<string>();

  /** 不是市场属主的，回这句 */
  protected abstract notOwner(): UserFailure;
  /** 他后来点过的、里面也有这一样的那一份：有它就用它 */
  protected get wider(): OwnDelegateService | undefined { return undefined; }
  /** 那台这样回，是不是不认这份委托了。只是不让这一个浏览器来的不算；顺带问的（path 以 / 开头，不是对着会话的）没让看也不算：旧一点的那台不认得那个地址，答的也是 403 */
  protected lost({ status, code }: UserFailure, path = ''): boolean { return (status === 401 || status === 403) && code !== 'browser-refused' && !path.startsWith('/'); }
  protected isOwner(principal: string): boolean { return (this.ctx.get('grants') as GrantService).isOwner(principal); }
  protected override credentialFields(by: string): Record<string, string> { return { ...super.credentialFields(by), by }; }

  override async startPairing(peerId: string, by: string): ReturnType<NodeDelegateService['startPairing']> {
    return this.isOwner(by) ? super.startPairing(peerId, by) : this.notOwner();
  }
  override async pollPairing(handle: string, by: string): ReturnType<NodeDelegateService['pollPairing']> {
    if (!this.isOwner(by)) return this.notOwner();
    const result = await super.pollPairing(handle, by);
    if (result.ok && result.state === 'approved') this.refused.clear();
    return result;
  }

  /** 这个人在这个节点上有没有这份委托（或者更大的那一份），不取出来 */
  async holds(node: PinnedPeer, principal: string): Promise<boolean> {
    return this.isOwner(principal) && (await this.wider?.holds(node, principal) || (!this.refused.has(this.credentialTitle(node)) && await this.lasts(node, principal) !== undefined));
  }

  /** 他本人这份委托的令牌；那台不认了就 refuse：记下来，之后当没配过。没有这份、不是他配的给不出。gone：给不出、不认了怎么说，code：回哪个代号 */
  protected async own(node: PinnedPeer, principal: string, gone: string, code: string, exact = false): Promise<{ secret: string; refuse: () => UserFailure } | UserFailure> {
    if (!this.isOwner(principal)) return this.notOwner();
    if (!exact && await this.wider?.holds(node, principal)) return this.wider!.own(node, principal, gone, code);
    const title = this.credentialTitle(node), secret = this.refused.has(title) ? null : await this.storedSecret(node, principal);
    return secret ? { secret, refuse: () => { this.refused.add(title); return fail(409, code, gone); } } : fail(409, code, gone);
  }

  /** 能用他本人这份委托办事的口子。同一件事可能发几次，每次都按现状再核一遍人和节点。
   *  exact：只用这一份，不换成更大的那一份；speaker：他打开了开关的智能体借这一份说话，写明说话的是它（session-lets.ts） */
  async hand(node: PinnedPeer, who: Person, gone: string, { exact = false, speaker = { kind: 'owner', ...nameTag(who) } }: { exact?: boolean; speaker?: JsonObject } = {}): Promise<Hand | UserFailure> {
    const mine = await this.own(node, who.principal, gone, this.spec.code + '_refused', exact);
    if ('ok' in mine) return mine;
    return async (path, body, timeoutMs) => {
      if (!this.isOwner(who.principal)) return this.notOwner();
      if (!this.current(node)) return this.nodeChanged();
      const done = await this.ask(node, mine.secret, path, body && { ...body, speaker }, timeoutMs);
      // 开关没动成、智能体借着说没说成，只算这一件：他本人说话的这一份还好好的
      const aside = done.ok || (done.status === 403 && (path === 'lets' || speaker.kind === 'agent'));
      return aside || !this.lost(done, path) ? done : mine.refuse();
    };
  }

  /** 在一个节点上办一件：人、节点、这份委托都过了才去办；办完再按现状核一遍，才把内容交出去。gone：没有这一份、收回了怎么说；old：那台旧得还不能这样办，回哪一句；version：那台名片上写着的版本 */
  async byHand(person: string, node: string, gone: string, old: UserFailure, run: (hand: Hand, version?: string) => Promise<UserResult<JsonObject>>): Promise<UserResult<JsonObject>> {
    const sessions = this.ctx.get('nodeSessions') as NodeSessionService, at = await sessions.reach(() => sessions.permit(person), node);
    if ('ok' in at) return at;
    const hand = await this.hand(at.peer, at.actor, gone);
    if (typeof hand !== 'function') return hand;
    const done = await run(hand, at.card.version);
    if (done.ok) return at.still() ?? done;
    // 旧版没有这个地址，答的是没有代号的 404；有这个地址、还不许拿这一份来办的，答的是不在范围里
    return done.code === 'owner-delegate-scope' || (done.code === 'node-refused' && (done.status === 404 || done.status === 405)) ? old : done;
  }
}
