/**
 * 看会话里的一个文件：先问那台它在哪、多大、给不给看，再取，交给官方的预览画（cordis-shell/file-host.ts）。
 *
 * 给不给看，每次都由那台和服务端定（server/src/services/session-files.ts）。取到的只在内存里，关了就没了。
 * 线路慢，1 MB 要几秒：一块一块收，写着取到多少；断了的不当成整个用。没看成的写明为什么、接下来能点什么。
 */
import { besideFile } from './file-words.ts';
import { asUtf8, pagesOf, wantsOf, wordsOf } from './file-view.ts';
import { denied, inChinese } from './node-session.ts';
import { fileSize } from './review-view.ts';

/** 哪个会话里写着的哪个文件。path 照它写的原样递：那台先从它写这句话时站的地方找，先替它拼上文件夹反而找不到；at：写在第几条里 */
export interface FileOf { readonly node: string; readonly session: string; readonly path: string; readonly at?: number }
/** 那台找到的：全路径、多大、几时改的（毫秒） */
export interface FileFound { readonly full: string; readonly bytes: number; readonly at?: number; readonly version: string }
/** 没看成。next：能点什么——再打开一次；去那台点「允许」，看这个会话的文件夹（files），或者连它亲手交的也看（handed） */
export interface FileRefusal { readonly text: string; readonly next?: 'again' | 'files' | 'handed' }
type Got<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly why: FileRefusal };

/** 一个最多看这么大：再大的，这条线路要取好几分钟 */
export const MOST = 20 * 1024 * 1024;
/** 这么久没来一点，才算断了。那台读一块最多要一分钟 */
const QUIET = 65_000;

const again = (text: string): FileRefusal => ({ text, next: 'again' });
const CUT = again('没取全，线路断了一下。');
const size = (n: unknown, other: string) => (typeof n === 'number' && n > 0 ? ` ${fileSize(n).replace('.0 ', ' ')}` : other);
const tooBig = (bytes: unknown, most: unknown = MOST): FileRefusal => ({ text: `这个文件${size(bytes, '太大')}，这里最多看${size(most, size(MOST, ''))} 的。` });
/** 那台、服务端给的代号，写成人看的一句 */
const REFUSED: Record<string, FileRefusal> = {
  'not-found': again('找不到这个文件：可能还没写出来，也可能挪走、改名了。'),
  'not-a-file': { text: '这不是一个文件，这里看不了。' },
  'no-folder': { text: '那台没记下这个会话在哪个文件夹，找不到这个文件。' },
  'not-readable': again('那台电脑这会儿不给从这里看文件：上报的程序没开这一样，或者有两台电脑报了同一个会话。'),
  'unknown-session': again('那台这会儿找不到这个会话。'),
  sealed: { text: '密钥、密码这类文件，从网页上不给看。' },
  audit: again('那台没能记下谁看了什么，所以没给。'),
  unreadable: again('那台读不出这个文件。'),
  'machine-silent': again('那台电脑这会儿没回话。'),
  'node-unavailable': again('那台这会儿连不上。'),
  session_files_owner_required: { text: '只有市场属主本人能看会话里的文件。' },
  session_files_node_response: again('那台回的认不出来。'),
};
/** 没看成，写成人看的一句、接下来能点什么。said：是它在回话里写着的，那台能认「它亲手交的」 */
export function refusalOf(status: number, body: Record<string, unknown> | null, said = false): FileRefusal {
  const code = String(body?.code ?? body?.error ?? '');
  if (status === 0) return again('连不上市场。');
  if (code === 'session_files_refused') return { text: '这台还没开通看文件，或者收回了。', next: 'files' };
  if (code === 'outside') return said && body?.needs === 'session.handed' ? { text: '这个文件不在这个会话的文件夹里。它在回话里交给你的，点一下允许就能看。', next: 'handed' } : { text: '这个文件不在这个会话的文件夹里，从这里不给看。' };
  if (code === 'unreadable' && body?.why === 'asks') return again('那台 Mac 的屏幕上正在问能不能读这个文件夹。到那台 Mac 上点一下，再打开一次。');
  if (code === 'too-large' || status === 413) return tooBig(body?.bytes, body?.most);
  if (Object.hasOwn(REFUSED, code)) return REFUSED[code];
  const no = denied(body);
  if (no) return { text: no.text, ...(no.unavailable ? {} : { next: 'again' }) };
  return { text: inChinese(body) ?? '现在打不开这个文件。', next: 'again' };
}

const BASE = '/api/node-sessions';
const asks = ({ node, session, path, at }: FileOf) => new URLSearchParams({ node, session, path, ...(at === undefined ? {} : { at: String(at) }) });
const bodyOf = async (r: Response) => { const body: unknown = await r.json().catch(() => null); return body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null; };

/** 盯着这条线：他不看了（signal）就断；太久没动静也断，late 是这一种。来了一点就说一声（heard） */
function lineOf(signal: AbortSignal) {
  const stop = new AbortController(), quit = () => stop.abort();
  let late = false, quiet: ReturnType<typeof setTimeout> | undefined;
  const line = {
    signal: stop.signal, quit, late: () => late,
    heard: () => { clearTimeout(quiet); quiet = setTimeout(() => { late = true; quit(); }, QUIET); },
    done: () => { clearTimeout(quiet); signal.removeEventListener('abort', quit); },
  };
  if (signal.aborted) quit(); else signal.addEventListener('abort', quit, { once: true });
  line.heard();
  return line;
}

/** 问那台：在哪、多大、给不给看。那台要叫醒、要去找，慢的要一分钟 */
export async function lookAt(file: FileOf, signal: AbortSignal, said = false): Promise<Got<FileFound>> {
  const line = lineOf(signal);
  let r: Response, body: Record<string, unknown> | null;
  try {
    r = await fetch(`${BASE}/files?${asks(file)}`, { cache: 'no-store', signal: line.signal });
    body = await bodyOf(r);
  } catch { return { ok: false, why: line.late() ? REFUSED['machine-silent'] : refusalOf(0, null) }; } finally { line.done(); }
  if (r.status !== 200 || body?.ok !== true) return { ok: false, why: refusalOf(r.status, body, said) };
  const { kind, full, bytes, at, version, sealed } = body;
  if (kind === 'folder') return { ok: false, why: { text: '这是一个文件夹，这里只能看文件。' } };
  if (kind !== 'file') return { ok: false, why: REFUSED['not-a-file'] };
  if (sealed === true) return { ok: false, why: REFUSED.sealed };
  if (typeof bytes !== 'number' || bytes > MOST) return { ok: false, why: tooBig(bytes) };
  return { ok: true, value: { full: typeof full === 'string' && full ? full : file.path, bytes, version: String(version ?? ''), ...(typeof at === 'number' ? { at } : {}) } };
}

/** 取一个文件。一直有东西来就一直等；说好多大、来的不够，不算取到。tell：取到多少、一共多少 */
export async function fetchFile(file: FileOf, signal: AbortSignal, { most = MOST, tell }: { most?: number; tell?: (got: number, all: number) => void } = {}): Promise<Got<{ data: Uint8Array<ArrayBuffer>; type: string }>> {
  const line = lineOf(signal);
  let got = 0;
  try {
    const r = await fetch(`${BASE}/file?${asks(file)}`, { cache: 'no-store', signal: line.signal });
    if (r.status !== 200 || !r.body) return { ok: false, why: refusalOf(r.status, await bodyOf(r)) };
    const all = Number(r.headers.get('content-length') ?? NaN), parts: Uint8Array[] = [];
    if (all > most) { line.quit(); return { ok: false, why: tooBig(all, most) }; }
    for (const reader = r.body.getReader();;) {
      const { done, value } = await reader.read();
      if (done) break;
      line.heard();
      got += value.byteLength;
      if (got > most) { line.quit(); return { ok: false, why: tooBig(got, most) }; }
      parts.push(value);
      tell?.(got, all);
    }
    if (all >= 0 && got !== all && !r.headers.get('content-encoding')) return { ok: false, why: CUT };
    const data = new Uint8Array(got);
    let at = 0;
    for (const part of parts) { data.set(part, at); at += part.byteLength; }
    return { ok: true, value: { data, type: r.headers.get('content-type') ?? '' } };
  } catch { return { ok: false, why: got ? CUT : line.late() ? REFUSED['machine-silent'] : refusalOf(0, null) }; } finally { line.done(); }
}

/** 同时最多几样。那台电脑一次只取三块，别的排着 */
export function atMost(most: number) {
  let free = most;
  const waits: (() => void)[] = [];
  return async <T>(run: () => Promise<T>): Promise<T> => {
    if (free > 0) free--; else await new Promise<void>((go) => { waits.push(go); });
    try { return await run(); } finally { const next = waits.shift(); if (next) next(); else free++; }
  };
}

/* 官方预览的写法（@deepseek-ai/dsh-api-workspace-files）：读不成不抛，回一个写着代号的。details 一定要有，它会去里头找 */
type Read<T> = { ok: true; value: T } | { ok: false; error: { code: string; message: string; details: object } };
const failed = <T>(message: string, code = 'wm-file/refused'): Read<T> => ({ ok: false, error: { code, message, details: {} } });
/** 一张网页旁边的样式、脚本，一样最多这么大：官方超过就整张打不开 */
const PIECE = 4 * 1024 * 1024;

export interface Hears {
  /** 取到多少、一共多少；两个一样多，是取完了、不取了 */
  readonly tell?: (got: number, all: number) => void;
  /** 是一张网页：它要从外面哪几家站取东西、旁边放着几张图，这里都不给 */
  readonly wants?: (what: ReturnType<typeof wantsOf>) => void;
  /** 网页旁边的样式、脚本有一样没取到：那一样空着给，不然官方整张打不开 */
  readonly missed?: (path: string) => void;
  /** 他点了「重新读取」：那台说它现在多大、几时改的 */
  readonly renewed?: (found: FileFound) => void;
  /** 取到了一份字。是挤着写的 JSON、排开了给的，行号和原来的对不上 */
  readonly loose?: (yes: boolean) => void;
}
/** 打开的这一份，做成官方预览要的那几样读法。它只认一份：地址里写什么都是这一份，旁边的东西另说 */
export function openFile(file: FileOf, found: FileFound, { tell, wants, missed, renewed, loose }: Hears = {}) {
  let kept: { data: Uint8Array<ArrayBuffer>; version: string; pages?: ReturnType<typeof pagesOf>; last: string } | null = null, times = 0;
  const beside = atMost(3);
  /** 换一种方式看，不用重取；接连两遍都是同一种方式，是他点了「重新读取」 */
  const whole = async (by: 'words' | 'bytes', signal: AbortSignal): Promise<Got<NonNullable<typeof kept>>> => {
    if (!kept || kept.last === by) {
      if (kept) void lookAt(file, signal).then((r) => { if (r.ok) renewed?.(r.value); });
      kept = null;
      const r = await fetchFile(file, signal, { tell });
      tell?.(0, 0);
      if (!r.ok) return r;
      kept = { data: r.value.data, version: `${found.version}.${++times}`, last: by };
    }
    kept.last = by;
    return { ok: true, value: kept };
  };
  return {
    async read(_session: string, _path: string, { offset = 1 }: { offset?: number }, signal: AbortSignal): Promise<Read<object>> {
      if (offset <= 1 || !kept?.pages) {
        const r = await whole('words', signal);
        if (!r.ok) return failed(r.why.text);
        const words = r.value.pages ? '' : wordsOf(r.value.data);
        if (words === null) return failed('这种还看不了。', 'workspace-file/not-text');
        r.value.pages ??= pagesOf(file.path, words);
        loose?.(r.value.pages.loose);
      }
      return { ok: true, value: { absolutePath: found.full, version: kept!.version, offset, bytes: kept!.data.byteLength, ...kept!.pages!.from(offset) } };
    },
    async readBytes(_session: string, path: string, { baseFile }: { baseFile?: string }, signal: AbortSignal): Promise<Read<object>> {
      if (baseFile === undefined) {
        const r = await whole('bytes', signal);
        if (!r.ok) return failed(r.why.text);
        const data = asUtf8(file.path, r.value.data);
        if (/\.html?$/i.test(file.path)) wants?.(wantsOf(new TextDecoder().decode(data)));
        return { ok: true, value: { absolutePath: found.full, version: r.value.version, bytes: r.value.data.byteLength, data } };
      }
      // 官方把地址里的反斜杠都换成了 /，接在那台找到的全路径后面才对
      const full = besideFile(found.full, path), r = await beside(() => fetchFile({ ...file, path: full }, signal, { most: PIECE }));
      const data = r.ok ? asUtf8(full, r.value.data) : null, fits = data && data.byteLength <= PIECE && wordsOf(data) !== null;
      if (!fits) missed?.(path);
      return { ok: true, value: { absolutePath: full, version: '', bytes: fits ? data.byteLength : 0, data: fits ? data : new Uint8Array(0) } };
    },
    /** 改没改过不盯着：要看新的，点「重新读取」 */
    changes: async (): Promise<Read<never>> => failed('', 'workspace-file/watch-unsupported'),
  };
}
