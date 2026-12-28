/**
 * 看会话里的文件：取回来的字节怎么变成字、怎么一页一页给、网页怎么关在框里。
 * 只有算法，不碰页面，scripts/file-view-unit.mjs 直接跑。哪些字写的是文件、路径怎么接，在 file-words.ts。
 */

/** 官方的预览一次要一页字：最多这么多行、这么大。拿到的每一行它都画出来，滚到底自己要下一页：一页少给一点，开得快，拖宽窄也不卡 */
const PAGE = { lines: 2_000, bytes: 512 * 1024 };
/** md 没给完以前，里头的链接、图都点不了、不出来：一页给到这么多 */
const WRITTEN = { lines: 20_000, bytes: 2 * 1024 * 1024 };
/** 一行最多摆这么多字：几百 KB 的一行，浏览器排起来能把整页卡死 */
const LINE = 20_000;
/** 一份 JSON 平均一行超过这么多字，就是挤着写的 */
const PACKED = 1_000;

/** 字节变成字。认开头的记号；没有的先当 UTF-8，认不出的字一多就当 GB18030（Windows 上的 Excel、记事本常这么存）。里头夹着空字节的不是字，回 null */
export function wordsOf(data: Uint8Array): string | null {
  const mark = data[0] === 0xff && data[1] === 0xfe ? 'utf-16le' : data[0] === 0xfe && data[1] === 0xff ? 'utf-16be' : '';
  if (mark) return new TextDecoder(mark).decode(data);
  if (data.subarray(0, 8192).includes(0)) return null;
  const words = new TextDecoder().decode(data), broken = words.split('\uFFFD').length - 1;
  // 坏了一两处的 UTF-8 还是 UTF-8；整篇不是的，坏的比好的还多
  return broken && broken >= (words.match(/[^\x00-\x7f\uFFFD]/g)?.length ?? 0) ? new TextDecoder('gb18030').decode(data) : words;
}

/** 官方那几样自己解字的（表、网页和它旁边的样式、脚本）只认 UTF-8，不是的整个打不开：先换成 UTF-8 */
export function asUtf8(name: string, data: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  const words = /\.(?:csv|tsv|html?|css|[cm]?js)$/i.test(name) ? wordsOf(data) : null;
  return words === null ? data : new TextEncoder().encode(words) as Uint8Array<ArrayBuffer>;
}

/** 拆成一行一行；末尾那个换行不多算一行，空的一行都没有 */
export function linesOf(words: string): string[] {
  const lines = words.replace(/\r\n?/g, '\n').split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

/** 太长的一行只摆前面一段，写明还有多少 */
function short(line: string): string {
  if (line.length <= LINE) return line;
  const kept = line.slice(0, LINE).replace(/[\uD800-\uDBFF]$/, '');
  return `${kept}…（这一行还有 ${(line.length - kept.length).toLocaleString('en-US')} 个字，没有摆出来）`;
}

/** 从第 offset 行（1 开始）起的一页。一行就超过一页大的，那一行也给，不然永远停在那里 */
export function textPage(lines: readonly string[], offset: number, most = PAGE): { text: string; lines: number; eof: boolean } {
  const from = Math.max(1, offset) - 1, size = new TextEncoder(), page: string[] = [];
  for (let left = most.bytes; from + page.length < lines.length && page.length < most.lines;) {
    const line = short(lines[from + page.length]);
    left -= size.encode(line).byteLength + 1;
    if (left < 0 && page.length) break;
    page.push(line);
  }
  return { text: page.join('\n'), lines: page.length, eof: from + page.length >= lines.length };
}

/** 挤着写的 JSON 排开来，一样一行，里头的缩进去。只动字符串外面的空白，写着什么还是什么：先读成数再写回来，长的单号会变样。不成样子的也照着排到底。
 *  要到哪一行才排到哪一行 */
export function* spread(words: string): Generator<string, void, undefined> {
  let line = '', deep = 0, i = 0;
  const skip = () => { while (words[i] <= ' ') i++; }, indent = () => '  '.repeat(Math.min(deep, 40));
  for (skip(); i < words.length; skip()) {
    const c = words[i++];
    if (c === '{' || c === '[') {
      if (!deep && line) { yield line; line = ''; }
      skip();
      line += c;
      // 空的不拆开
      if (words[i] === '}' || words[i] === ']') { line += words[i++]; continue; }
      deep++;
      yield line;
      line = indent();
    } else if (c === '}' || c === ']') {
      deep = Math.max(0, deep - 1);
      yield line;
      line = indent() + c;
    } else if (c === ',') {
      yield line + c;
      line = indent();
    } else if (c === ':') line += ': ';
    else {
      const from = i - 1;
      if (c === '"') { while (i < words.length && words[i] !== '"') i += words[i] === '\\' ? 2 : 1; i++; } else while (words[i] > ' ' && !'"{}[],:'.includes(words[i])) i++;
      if (line && !line.endsWith(' ')) line += ' ';
      const rows = words.slice(from, i).split('\n');
      for (const row of rows.slice(0, -1)) { yield line + row; line = ''; }
      line += rows.at(-1);
    }
  }
  yield line;
}

/** 一份字，一页一页给。loose：挤着写的 JSON，给的是排开以后的，行号和原来的对不上 */
export function pagesOf(name: string, words: string): { readonly loose: boolean; readonly from: (offset: number) => ReturnType<typeof textPage> } {
  let lines = linesOf(words);
  const most = /\.(?:md|markdown)$/i.test(name) ? WRITTEN : PAGE, loose = /\.json$/i.test(name) && words.length > PACKED * lines.length;
  const more = loose ? spread(lines.join('\n')) : null;
  if (more) lines = [];
  return {
    loose,
    from(offset) {
      for (let next; more && lines.length < offset + most.lines && !(next = more.next()).done;) lines.push(next.value);
      return textPage(lines, offset, most);
    },
  };
}

/** 网页关在框里，只能用它自己带着的东西：写在里头的脚本、样式、图。往外的一样都不许：取图、取数、连别的站、打电话（WebRTC）、跳走、再套一层框、交表单 */
const ALONE = [
  "default-src 'none'", "script-src 'unsafe-inline' 'unsafe-eval' blob: data:", "style-src 'unsafe-inline' blob: data:", 'img-src data: blob:', 'font-src data: blob:', 'media-src data: blob:',
  'connect-src data: blob:', "frame-src 'none'", "worker-src 'none'", "object-src 'none'", "form-action 'none'", "base-uri 'none'", "webrtc 'block'",
].join('; ');
const RULE = `<meta http-equiv="Content-Security-Policy" content="${ALONE}">`, quoted = (html: string) => html.replaceAll('&', '&amp;').replaceAll('"', '&quot;');

/** 官方把网页装进一份会自己写开的文档（page）。给它外面再套一层框，规矩两层都写：
 *  里头那份的规矩写在它自己的脚本前面，写开以后还管着；外头那层管它自己跳走：跳到哪都是换掉里头那个框，外头不许 */
export function boxed(page: string): string {
  const [head] = /^<!doctype\s+html>\s*(?:<meta\s+charset=["']?utf-8["']?\s*\/?>)?/i.exec(page) ?? [''];
  const inner = `${head || '<!doctype html><meta charset="utf-8">'}${RULE}${page.slice(head.length)}`;
  return `<!doctype html><meta charset="utf-8">${RULE}<style>html,body,iframe{display:block;width:100%;height:100%;margin:0;padding:0;border:0;overflow:hidden}</style>`
    + `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="${quoted(inner)}"></iframe>`;
}

/** 网页自己带不全的：要从哪几家站上取（图、脚本、样式、字体、嵌着的网页），旁边还放着几张图。框里不联网，这些都出不来，页面上说一句。光是点得过去的链接不算 */
export function wantsOf(html: string): { sites: string[]; pictures: number } {
  const sites = new Set<string>(), pictures = new Set<string>();
  const add = (url = '') => { const site = /^\s*(?:https?:)?\/\/([^/?#\s"'<>)]+)/i.exec(url)?.[1]; if (site) sites.add(site.toLowerCase()); return !!site; };
  for (const [tag, kind] of html.matchAll(/<(script|img|iframe|video|audio|source|embed|object|link)\b[^>]{0,4000}>/gi)) {
    const of = (name: string) => { const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag); return m?.[1] ?? m?.[2] ?? m?.[3]; };
    const src = of('src');
    if (kind.toLowerCase() === 'link') { if (/stylesheet|icon|preload/i.test(of('rel') ?? '')) add(of('href')); continue; }
    if (!add(src) && kind.toLowerCase() === 'img' && src?.trim() && !/^\s*[a-z][a-z\d+.-]+:/i.test(src)) pictures.add(src.trim());
    for (const name of ['data', 'poster', 'srcset']) add(of(name));
  }
  for (const m of html.matchAll(/(?:@import\s+(?:url\(\s*)?|url\(\s*)["']?([^"')\s;]+)/gi)) add(m[1]);
  return { sites: [...sites], pictures: pictures.size };
}
