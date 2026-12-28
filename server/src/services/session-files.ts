/**
 * 看各节点上会话的文件：只能看，不能改也不能删。单独一份委托，和看会话、他亲手办的几样各管各的，能单独吊销。
 *
 * - 只给市场属主本人，这份委托是谁配的就只认谁（node-delegate.ts 的 OwnDelegateService）。每看一次都按现状核人和节点，等过节点以后再核一遍；给得久的，中途收回了就不再往下给。
 * - 平常这一份只看会话文件夹里面的。会话在回话里亲手交给他、却放在文件夹外面的，要他再点一次，给更大的那一份（SessionHandedService）；有大的就用大的。
 * - 哪些能看由节点定：路径照会话写的原样递过去，连着它写在哪一条里（at），节点照那一条找地方、认是不是真这么写过。名字像密钥、口令的只给名字。
 * - 内容只从这里经过：不入库、不留缓存、不进日志。日志只记谁、几时、哪台、哪个会话、哪个路径。
 * - 文件是会话写的，不可信：一律按附件给，除了图片都不说它是哪一种。拿着这个地址跑不了脚本，当不了样式，直接打开也只是下载。
 */
import type { UserFailure, UserResult } from 'market-a2a-user-sdk/sdk/user';
import { bounded, fail, HANDED, object, OwnDelegateService, refusal, silent, type JsonObject } from './node-delegate.ts';
import type { NodeSessionService } from './node-sessions.ts';

/** 哪台、哪个会话、哪个路径（空的是会话的文件夹），写在哪一条里 */
export interface FileAsk { readonly node: string; readonly session: string; readonly path: string; readonly at?: number }
/** 一份文件的字节，边收边给；不要了就 cancel，不再向节点要 */
export interface FileFlow { readonly ok: true; readonly headers: Record<string, string>; readonly flow: AsyncIterable<Uint8Array>; readonly cancel: () => void }

/** 文件夹里最多列这么多，节点那头也是这个数 */
const MAX_ENTRIES = 500;
/** 会话在别的电脑上的，节点转头去那台取，慢：等头一个字节、等下一段，都放这么久 */
const WAIT_MS = 60_000;
/** 给得久的，隔这么久按现状再核一遍 */
const RECHECK_MS = 1_000;
/** 只有这些照实说是什么：当图片摆出来要它，当图片用的时候里面的脚本不会跑 */
const PICTURE = /^image\/(?:png|jpeg|gif|webp|avif|x-icon|svg\+xml)$/;
const GONE = '这台还没开通看文件，或者收回了。';

const count = (v: unknown): number | undefined => (Number.isSafeInteger(v) && (v as number) >= 0 ? v as number : undefined);
const instant = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : undefined);
const text = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.length <= max ? v : undefined);
const KINDS = ['file', 'folder', 'other'];

/** 节点说的一个地方：文件夹列名字，文件给大小、时间、真正在哪和是哪一版。sealed 是名字像密钥、口令的，看不了内容 */
function shown(raw: JsonObject): JsonObject | null {
  const kind = KINDS.find((k) => k === raw.kind), path = text(raw.path, 8_192);
  if (!kind || path === undefined) return null;
  const at = { ok: true, kind, path, folder: text(raw.folder, 8_192) };
  if (kind === 'file') return { ...at, bytes: count(raw.bytes), at: instant(raw.mtimeMs), type: text(raw.type, 200), full: text(raw.absolutePath, 8_192), version: text(raw.version, 200), sealed: raw.sealed === true || undefined };
  if (kind === 'other') return at;
  if (!Array.isArray(raw.entries)) return null;
  const entries = raw.entries.slice(0, MAX_ENTRIES).flatMap((x) => {
    const name = object(x) ? text(x.name, 1_024) : undefined, what = object(x) && KINDS.find((k) => k === x.kind);
    return object(x) && name && what ? [{ name, kind: what, bytes: count(x.bytes), at: instant(x.mtimeMs), sealed: x.sealed === true || undefined }] : [];
  });
  return { ...at, entries, cut: raw.cut === true || raw.entries.length > MAX_ENTRIES || undefined };
}

/** 给浏览器的头，照这份单子自己写，节点给的别的一个不带 */
function headersOf(reply: Response, path: string): Record<string, string> | null {
  const get = (name: string) => reply.headers.get(name) ?? '';
  const bytes = get('content-length'), type = get('content-type').split(';')[0].trim().toLowerCase();
  // 压过的不收：大小就对不上了
  if (!/^\d{1,15}$/.test(bytes) || !['', 'identity'].includes(get('content-encoding'))) return null;
  const name = [...(path.split(/[\\/]/).at(-1) ?? '')].slice(0, 200).join('');
  return {
    'content-type': PICTURE.test(type) ? type : 'application/octet-stream', 'content-length': bytes,
    'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())}`,
    'x-content-type-options': 'nosniff', 'content-security-policy': "sandbox; default-src 'none'", 'cross-origin-resource-policy': 'same-origin',
  };
}

const SPEC = { days: 365, blocked: 'session-files', nodeChangedText: '这个节点连不上，或者登记变了，请稍后重试', notFoundText: '没有登记这个节点' };
const notOwner = (): UserFailure => fail(403, 'session_files_owner_required', '只有市场属主本人能看会话的文件');

/** 更大的那一份：文件夹里的，加上会话在回话里亲手交给他的（A2A-NET 0.8.39 起才给得出）。头一次点到那样的文件才向他要 */
export class SessionHandedService extends OwnDelegateService {
  constructor(ctx: any) {
    super(ctx, 'sessionHanded', { ...SPEC, scope: Object.freeze(['session.files', HANDED]), pairName: '工作台市场：看会话的文件，和它在回话里亲手交给你的，只能看', titlePrefix: 'Market session handed files', code: 'session_handed' });
  }
  protected notOwner(): UserFailure { return notOwner(); }
}

export class SessionFilesService extends OwnDelegateService {
  constructor(ctx: any) {
    super(ctx, 'sessionFiles', { ...SPEC, scope: Object.freeze(['session.files']), pairName: '工作台市场：看会话文件夹里的文件，只能看', titlePrefix: 'Market session files', code: 'session_files' });
  }
  protected notOwner(): UserFailure { return notOwner(); }
  protected override get wider(): SessionHandedService { return this.ctx.get('sessionHanded') as SessionHandedService; }
  /** 403 多半是这个文件不给看，说到委托的才是不认这一份 */
  protected override lost({ status, code }: UserFailure): boolean { return status === 401 || code === 'owner-delegate' || code === 'owner-delegate-scope'; }

  private log(by: string, action: string, { node, session, path }: FileAsk, status: number): void {
    console.log(JSON.stringify({ source: 'session-files', by, node, session, action, path: path.slice(0, 1_000), status, at: new Date().toISOString() }));
  }

  /** 人、节点、名片、他自己配的那份委托都过了 */
  private async reach(principal: string, peerId: string) {
    const sessions = this.ctx.get('nodeSessions') as NodeSessionService, at = await sessions.reach(() => sessions.permit(principal), peerId);
    if ('ok' in at) return at;
    const mine = await this.own(at.peer, principal, GONE, 'session_files_refused');
    return at.still() ?? ('ok' in mine ? mine : { ...at, ...mine });
  }

  /** 节点没给：旧版没有这个地址，答的是没有代号的 404；不认这份委托了的，之后当没配过；别的照它说的写 */
  private denied(said: UserFailure, refuse: () => UserFailure): UserFailure {
    if (said.status === 404 && said.code === 'node-refused') return fail(409, 'session_files_node_version', '那台的 A2A-NET 还没升级，还不能从这里看文件');
    return this.lost(said) ? refuse() : said;
  }

  private query(what: 'files' | 'file', { session, path, at }: FileAsk): string {
    return what + '?' + new URLSearchParams({ id: session, path, ...(at === undefined ? {} : { at: String(at) }) });
  }

  /** 一个路径是什么：文件夹列名字，文件给大小和时间 */
  async look(principal: string, file: FileAsk): Promise<UserResult<JsonObject>> {
    const run = async (): Promise<UserResult<JsonObject>> => {
      const node = await this.reach(principal, file.node);
      if ('ok' in node) return node;
      const got = await this.ask(node.peer, node.secret, this.query('files', file), undefined, WAIT_MS);
      return node.still() ?? (got.ok ? shown(got) as UserResult<JsonObject> | null ?? fail(502, 'session_files_node_response', '节点返回的文件清单不成样子') : this.denied(got, node.refuse));
    };
    const result = await run();
    this.log(principal, 'look', file, result.ok ? 200 : result.status);
    return result;
  }

  /** 一个文件的字节。gone：浏览器那头不要了 */
  async read(principal: string, file: FileAsk, gone: AbortSignal): Promise<FileFlow | UserFailure> {
    const run = async (): Promise<FileFlow | UserFailure> => {
      const node = await this.reach(principal, file.node);
      if ('ok' in node) return node;
      const stop = new AbortController(), cancel = () => stop.abort();
      // 只限等节点的时候：浏览器那头收得慢，不算节点没动静
      const timed = async <T>(wait: Promise<T>): Promise<T> => { const timer = setTimeout(cancel, WAIT_MS); try { return await wait; } finally { clearTimeout(timer); } };
      let reply: Response;
      try {
        reply = await timed(fetch(node.peer.root_url + '/__dsh_a2a/user/session/' + this.query('file', file), {
          cache: 'no-store', redirect: 'error', signal: AbortSignal.any([gone, stop.signal]), headers: { 'x-dsh-owner-delegate': node.secret, 'accept-encoding': 'identity' },
        }));
      } catch { return silent(); }
      const no = node.still();
      if (no) { cancel(); return no; }
      if (reply.status !== 200) return this.denied(refusal(reply.ok ? 502 : reply.status, await timed(bounded(reply).then((r) => r.json())).catch(() => null), node.secret), node.refuse);
      const headers = headersOf(reply, file.path), body = reply.body?.getReader();
      if (!headers || !body) { cancel(); return fail(502, 'session_files_node_response', '节点返回的文件不成样子'); }
      const flow = async function* (): AsyncGenerator<Uint8Array> {
        try {
          for (let checked = Date.now(); ;) {
            // 没给全的、给得和说好的大小不一样的，这里会抛错：断开，浏览器那头就知道没给全
            const { value, done } = await timed(body.read());
            if (done) return;
            if (Date.now() - checked > RECHECK_MS) { if (node.still()) throw new Error('不许看了'); checked = Date.now(); }
            yield value;
          }
        } finally { cancel(); }
      };
      return { ok: true, headers, flow: flow(), cancel };
    };
    const result = await run();
    this.log(principal, 'read', file, result.ok ? 200 : result.status);
    return result;
  }
}
