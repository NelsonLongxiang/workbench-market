/**
 * 它说的话里，哪些字写的是文件；路径怎么拆、怎么接。
 *
 * 只认写法，不问那台有没有：一个名字问一次，慢的机器受不了；点开了没有，旁边写一句就是。
 * 九成多不是写成链接的：多半在反引号里，三成光写着名字。所以三种写法都要认，拿不准的宁可还当普通的字。
 * 只有算法，scripts/file-view-unit.mjs 直接跑。
 */

/** 图、网页、排好版的字、表、PDF：光写着名字也算 */
const DOC = 'png|jpe?g|gif|webp|svg|bmp|html?|md|markdown|pdf|csv|tsv|xlsx?|docx?|pptx?';
/** 代码和别的纯字：要带着路径。只写着「index.ts」的，十个有九个不在会话的文件夹里，点开只会说找不到 */
const CODE = 'ico|txt|log|jsonl?|ya?ml|toml|ini|conf|xml|sql|sh|bat|ps1|py|[cm]?[jt]sx?|css|vue|java|go|rs|rb|php|c|h|cpp';
const HAN = '\\p{Script=Han}';

/** 写全了的：/…、~/…、C:\…、\\机器\… */
const FULL = /^(?:[A-Za-z]:[\\/]|\\\\|~[\\/]|\/)/;
/** Windows 的：带盘符、\\机器\ 开头的 */
const WINDOWS = /^(?:[A-Za-z]:[\\/]|\\\\)/;
const KNOWN = new RegExp(`[^\\\\/]\\.(?:${DOC}|${CODE})$`, 'i'), READABLE = new RegExp(`[^\\\\/]\\.(?:${DOC})$`, 'i');
/** 后面跟着的第几行：:24、:24:5、:24-30、#L24-L30 */
const LINE = /(?:#L(\d+)(?:C\d+)?(?:-L?\d+(?:C\d+)?)?|:(\d+)(?::\d+)?(?:-\d+(?::\d+)?)?)$/;
/** 一串里写了好几个文件，不是一个名字 */
const SEVERAL = new RegExp(`\\.(?:${DOC}|${CODE})(?:[\\s、，,;；+&]|->)`, 'i');
/** 省了开头的网址；站上的地址（/index.html，根目录下面没有这种文件） */
const SITE = /^(?:www\.|[\w-]+(?:\.[\w-]+)*\.(?:com|cn|org|net|io|dev|ai|gov|edu|co|info|top|xyz|site)[\\/])|^\/[^\\/]+$/i;

export interface FileSpot { path: string; /** 从第几行看起 */ line?: number }

/** 这几个字整个写的是不是一个文件。反引号里的命令、网址、通配的、省略号代替的都不是 */
export function fileIn(words: string): FileSpot | null {
  const said = words.trim();
  if (!said || said.length > 1000 || /[\u0000-\u001f\u007f*?<>|{}$"'`=…]|\.{3}|:\/\/|\]\(|^\/\/|^[@-]/.test(said)) return null;
  const tail = LINE.exec(said), path = tail ? said.slice(0, tail.index) : said, line = Number(tail?.[1] ?? tail?.[2]);
  if (!KNOWN.test(path) || SEVERAL.test(path) || SITE.test(path) || (!/[\\/]/.test(path) && !READABLE.test(path))) return null;
  // 冒号只能是盘符的：「main:docs/a.md」是别的写法
  if (path.replace(/^[A-Za-z]:(?=[\\/])/, '').includes(':')) return null;
  // 名字里有空格的，写全了、又不是代码的才算；「python3 a.py」「/bin/cat /x/a.md」是命令
  if (/\s/.test(path) && !(FULL.test(path) && READABLE.test(path) && !/\s(?:[/~-]|[A-Za-z]:[\\/])/.test(path))) return null;
  return { path, ...(Number.isSafeInteger(line) && line > 0 ? { line } : {}) };
}

/** 正文里到这几样就断：空白、中文标点、引号、通配、省略号 */
const STOP = '\\s，。；：！？、（）「」『』《》【】“”‘’"\'`<>|*?{}$,;=…';
/** 后缀后面还连着字的不是后缀：a.md.bak、a.mdx。前面还连着字的不是开头：$HOME/a.md、…/a/b.md */
const END = '(?![\\w/\\\\]|[.-]\\w)', START = '(?<![\\w./\\\\~:@%$}*…-])';
const REST = `[^${STOP}]{0,300}?\\.(?:${DOC}|${CODE})${END}(?::\\d+(?::\\d+|-\\d+)?(?!\\w)|#L\\d+(?:-L?\\d+)?)?`;
/** 带着路径的 */
const PATH = new RegExp(`${START}(?:[A-Za-z]:[\\\\/]|\\\\\\\\|~[\\\\/]|\\.{1,2}[\\\\/]|/(?!/)|[A-Za-z0-9_.][\\w.-]*[\\\\/])${REST}`, 'giu');
/** 前面粘着的话：「都放在交付/图.png」「写进对账表.xlsx」，名字从它后面开始 */
const GLUE = '[放写]在|保存在|[放写存出][到进]|位于|[详参]见', FREE = `(?![^${STOP}()\\\\/]{0,120}(?:${GLUE})[^${STOP}])`;
/** 开头那个文件夹是中文的：和前面的话连着就看不出从哪开始，断开了的才算 */
const HAN_PATH = new RegExp(`(?<=^|[\\s（(：:、]|${GLUE})${FREE}${HAN}[^${STOP}()\\\\/]{0,40}[\\\\/]${REST}`, 'giu');
/** 光一个名字：英文、数字开头，用 - 或 _ 连着的中文也算在里头 */
const NAME = new RegExp(`${START}[A-Za-z0-9_][\\w.-]*(?:(?<=[-_])[\\w.${HAN}-]*)?\\.(?:${DOC})${END}`, 'giu');
/** 中文名字从哪开始看不出来，两头断开的才算：引号、书名号里的，冒号、顿号后面的，「写进」「放在」后面的 */
const QUOTED = new RegExp(`(?<=[「『《“"])[^${STOP}]{1,120}?\\.(?:${DOC})(?=[」』》”"])`, 'giu');
const LISTED = new RegExp(`(?<=[（(：:、]\\s?|${GLUE})${FREE}[^${STOP}()\\\\/]{1,120}?\\.(?:${DOC})(?=$|[\\s）)，。；、,;])`, 'giu');
const HINT = new RegExp(`\\.(?:${DOC}|${CODE})(?!\\w)`, 'i');
/** 名字从哪开始，只有前面是「放在」这些的才说得准。别的：
 *  紧挨着中文的一截，可能只是名字的后半，「对账表2026-12.xlsx」「交付/2026/a.md」：开头是 CLEAR 这几样的才算，「写进README.md」「见/Users/…」；
 *  中文开头的，可能把前面的话也带上了，「先看交付/a.md」「报告在交付/a.md」：头一截里有 TALK 这些字的不算 */
const SURE = new RegExp(`(?:${GLUE})$`), AFTER_HAN = new RegExp(`${HAN}$`, 'u'), TALK = /[看见把给了请先再已是的从将]|.在|^在(?![途用库建产])/;
const CLEAR = /^(?:[a-z]{3}|[a-z]:|\\\\|~|\.|\/(?:Users|home|root|tmp|private|var|opt|usr|etc|srv|mnt|data|app|workspace|Volumes)\/)/i;

/** 这段字里可能写着文件，值得细看 */
export const mayNameFiles = (words: string): boolean => HINT.test(words);

export interface FileWords extends FileSpot { from: number; to: number; /** 给人看的字 */ said: string }

/** 正文里写着的文件：从哪到哪、是哪个。words 照原样写着的，反斜杠还在；alone：这几个字自成一格、一处粗体，整个就是名字 */
export function filesIn(words: string, alone = false): FileWords[] {
  if (!mayNameFiles(words)) return [];
  const found: FileWords[] = [];
  const take = (from: number, to: number) => {
    if (found.some((f) => from < f.to && f.from < to)) return;
    const raw = words.slice(from, to), kept = WINDOWS.test(raw) || (!raw.includes('/') && /\\[\p{L}\p{N}]/u.test(raw));
    // 照 Markdown 写法，标点前面的反斜杠不是名字里的；Windows 的路径不照它
    const said = kept ? raw : raw.replace(/\\([!-/:-@[-`{-~])/g, '$1'), spot = fileIn(said);
    if (spot) found.push({ ...spot, from, to, said });
  };
  const whole = alone ? words.trim() : '';
  if (whole && !/[，。；：！？、]/.test(whole)) take(words.indexOf(whole), words.indexOf(whole) + whole.length);
  for (const kind of [QUOTED, PATH, HAN_PATH, LISTED, NAME]) for (const m of words.matchAll(kind)) {
    const before = words.slice(Math.max(0, m.index - 3), m.index);
    if (kind !== QUOTED && !SURE.test(before) && (kind === HAN_PATH || kind === LISTED ? TALK.test(m[0].split(/[\\/]/)[0]) : AFTER_HAN.test(before) && !CLEAR.test(m[0]))) continue;
    take(m.index, m.index + m[0].length);
  }
  return found.sort((a, b) => a.from - b.from);
}

/** 只写着名字的，同一段话里别处写过它的路径，就按那一处找；写过两处不一样的，还按名字 */
export function fullerIn(said: string, path: string): string {
  if (/[\\/]/.test(path)) return path;
  const ways = new Set(filesIn(said).map((f) => f.path).filter((p) => p !== path && splitPath(p).name === path));
  return ways.size === 1 ? [...ways][0] : path;
}

/** 名字和它在哪个文件夹 */
export function splitPath(path: string): { name: string; dir: string } {
  const at = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return { name: path.slice(at + 1) || path, dir: path.slice(0, at === 0 || (at === 2 && WINDOWS.test(path)) ? at + 1 : Math.max(at, 0)) };
}

/** 写在 base 那个文件里的相对路径是哪个文件：接在它的文件夹后面，「..」往上走，走不出盘符和根。写全了的照原样 */
export function besideFile(base: string, path: string): string {
  if (FULL.test(path)) return path;
  const windows = WINDOWS.test(base), split = windows ? /[\\/]/ : '/';
  const head = (windows ? /^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+[\\/])/ : /^\//).exec(base)?.[0] ?? '';
  const parts = base.slice(head.length).split(split).slice(0, -1);
  for (const part of path.split(split)) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  return head + parts.join(windows ? '\\' : '/');
}

/** md 里一张图写的是哪个文件；在站外的（网址）回 null。base：那份 md 在哪 */
export function pictureFile(base: string, destination: string): string | null {
  const said = destination.trim().replace(/^file:\/\/(?:localhost)?\/(?=[A-Za-z]:[\\/])/i, '').replace(/^file:\/\/(?:localhost)?(?=\/)/i, '');
  if (!said || said.startsWith('//') || /^[a-z][a-z\d+.-]+:/i.test(said)) return null;
  let path = said.replace(/[?#].*$/s, '');
  try { path = decodeURIComponent(path); } catch { /* 名字里本来就有 % */ }
  return path && !/[\u0000-\u001f\u007f]/.test(path) ? besideFile(base, path) : null;
}

/** 写全了，又明摆着不在 folder 里。~ 开头的说不准；不知道是哪个文件夹的也说不准 */
export function elsewhere(path: string, folder: string | undefined): boolean {
  if (!folder || path.startsWith('~') || !FULL.test(path)) return false;
  const windows = WINDOWS.test(folder), plain = (p: string) => (windows ? p.replaceAll('\\', '/').toLowerCase() : p).replace(/\/+$/, '');
  return !`${plain(path)}/`.startsWith(`${plain(folder)}/`);
}
