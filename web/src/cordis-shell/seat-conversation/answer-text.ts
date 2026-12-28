/**
 * 会话里它说的话，交给官方的 MarkdownText 画之前先改几处写法。官方那份照 GitHub 写法画，有几样在这里不合适、又没有开关：
 *
 * - 一对 `$` 中间的字当公式，「单价 $12.5，运费 $3.2」会画坏：单个的 `$` 照字面写。`$$…$$`、`\(…\)`、`\[…\]` 还是公式；
 * - 站外的图直接画出来：换成一句「（图：说明）」；
 * - 光写着的网址要到空格才算完，「见 https://…，然后」把后面的字也算进网址：到中文标点为止；
 * - 没有人引用的 `[说明]: 内容` 整行不画：照原样写出来；
 * - 粗体从标点开始、前面紧挨着中文（「按**《规程》**办」），两头的星号原样露在外面：照官方 2026-11-10 起的认法认，装着的这一版只认了收尾那一头。
 *
 * 能看文件的会话，正文里写着的文件（web/src/file-words.ts 认）、贴着的它那台上的图也写成链接，画出来就能点；反引号里的由官方那份自己画成能点的。
 *
 * 只剩一行的（旧版本的节点把换行都压掉了），开头那个符号不当标题、列表。看一整份 md 的不算：它真的只有一行。
 * 这里只管画出来对不对。图一律不取、能点的只有网址和文件，是画好以后在页面上保证的（ChatParts.tsx 的 AnswerText）。
 */
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { attention } from 'micromark-core-commonmark';
import { gfm } from 'micromark-extension-gfm';
import { unicodePunctuation } from 'micromark-util-character';
import { classifyCharacter } from 'micromark-util-classify-character';
import { filesIn, mayNameFiles, pictureFile } from '../../file-words.ts';
import { inlineOnly } from '../../sessions-view.ts';

interface Node {
  type: string;
  alt?: string | null;
  url?: string;
  identifier?: string;
  children?: Node[];
  position?: { start: { offset?: number }; end: { offset?: number } };
}

const CJK = '\\p{scx=Han}\\p{scx=Hiragana}\\p{scx=Katakana}\\p{scx=Hangul}\\p{scx=Bopomofo}', cjk = new RegExp(`[${CJK}]`, 'u');
const isCjk = (code: number | null) => code !== null && code >= 0 && cjk.test(String.fromCodePoint(code));
/** 两个以上的星号，一头是标点、另一头紧挨着中文的，开头、收尾都算数。别的照 GitHub 写法 */
export const strong: typeof attention = {
  ...attention,
  tokenize(effects, ok) {
    const { previous } = this, before = classifyCharacter(previous), marks = this.parser.constructs.attentionMarkers.null!;
    let size = 0;
    const inside: ReturnType<typeof attention.tokenize> = (code) => {
      if (code === 42) {
        if (!size++) effects.enter('attentionSequence');
        effects.consume(code);
        return inside;
      }
      const run = effects.exit('attentionSequence'), after = classifyCharacter(code);
      run._open = !after || (after === 2 && !!before) || marks.includes(code) || (size > 1 && isCjk(previous) && unicodePunctuation(code));
      run._close = !before || (before === 2 && !!after) || marks.includes(previous) || (size > 1 && unicodePunctuation(previous) && isCjk(code));
      return ok(code);
    };
    return inside;
  },
};
/** 星号前面紧挨着中文、后面是标点。粗体从这里开始的，装着的那一版认不出来 */
const GLUED = `[${CJK}]\\*{2,}(?!\\*)[\\p{P}\\p{S}]`, glued = new RegExp(GLUED, 'u'), gluedAt = new RegExp(GLUED, 'uy');

// 光写网址的认成链接，有一步是解析完再拆字，拆出来的没有位置；这里用不着它
const syntax = { extensions: [gfm({ singleTilde: false }), { text: { 42: strong } }], mdastExtensions: gfmFromMarkdown().map((e) => ({ ...e, transforms: [] })) };

const entity = (c: string) => `&#${c.charCodeAt(0)};`;
/** 图的说明里没有写法，只有字 */
const literally = (text: string) => text.replace(/\s+/g, ' ').replace(/[!-/:-@[-`{-~]/g, entity);
/** 单个的 $ 照字面；写成 \$ 的、连着两个的不动 */
const plain = (text: string) => text.replace(/\\.|\$+/gs, (m) => (m === '$' ? '\\$' : m));
/** 光写着的网址：遇到中文标点就算写完了，垫一个看不见的空白；后面的是字 */
const address = (text: string) => text.replace(/[，。；：！？、…（）「」『』《》【】“”‘’].*/s, (rest) => '\uFEFF' + plain(rest));
/** 写着的文件写成链接：看到的还是那几个字，点它带着路径。% # ? 在链接里另有意思，写成编号。
 *  前后紧挨着星号的，垫一个看不见的字：链接两头是标点，粗体会不认。前面是「!」的，连起来就成了图 */
const linked = (words: string, alone: boolean, before = '', after = '') => {
  let done = '', at = 0;
  for (const { from, to, path, line, said } of filesIn(words, alone)) {
    const lead = plain(words.slice(at, from)).replace(/(?<!\\)!$/, entity), mark = (c: string) => (/[*_~]/.test(c) ? '\u2060' : '');
    done += `${lead}${from ? '' : mark(before)}[${literally(said)}](<${path.replace(/[%#?]/g, encodeURIComponent)}${line ? `:${line}` : ''}>)${to < words.length ? '' : mark(after)}`;
    at = to;
  }
  return done + plain(words.slice(at));
};
const nameOf = (node: Node) => `${node.type.startsWith('footnote') ? '^' : ''}${node.identifier}`;

function* all(node: Node): Generator<Node> {
  yield node;
  for (const child of node.children ?? []) yield* all(child);
}

/** files：正文里写着的文件做成能点的。picture：这是一整份 md，它旁边的哪几张图留着画，别的照旧写成一句 */
export function answerText(raw: string, { files = false, picture }: { files?: boolean; picture?: (destination: string) => boolean } = {}): string {
  const text = !picture && inlineOnly(raw)
    ? raw.trimStart().replace(/^#{1,6}\s+/, '').replace(/^(?:>|[-+*](?=\s)|\d(?=\d*[.)]\s))/, entity)
    : raw.replace(/^\uFEFF/, '');
  if (!/!\[|\$|\]:|:\/\/|www\./.test(text) && !glued.test(text) && !(files && mayNameFiles(text))) return text;
  const nodes = [...all(fromMarkdown(text, syntax) as Node)];
  const cited = new Set(nodes.filter((n) => n.type.endsWith('Reference')).map(nameOf));
  const defined = new Map(nodes.filter((n) => n.type === 'definition').map((n) => [nameOf(n), n.url]));
  /** 自成一格、一处粗体的那几个字 */
  const alone = new Set(nodes.filter((n) => /^(?:tableCell|strong|emphasis)$/.test(n.type) && n.children?.length === 1).map((n) => n.children![0]));
  let done = '', at = 0, inLink = 0;
  const put = (from: number, to: number, words: string) => { done += text.slice(at, from) + words; at = to; };
  for (const node of nodes) {
    const from = node.position?.start.offset ?? 0, to = node.position?.end.offset ?? 0;
    if (from < at) continue; // 已经整个改掉的，里头的不再看
    const words = text.slice(from, to);
    switch (node.type) {
      case 'text': put(from, to, files && from >= inLink ? linked(words, alone.has(node), text[from - 1], text[to]) : plain(words)); break;
      // 垫一个看不见的空白，那一版就认得这是开头
      case 'strong': case 'emphasis':
        gluedAt.lastIndex = from - 1;
        if (gluedAt.test(text)) put(from, from, '\uFEFF');
        break;
      // 链接里头不再套链接
      case 'link': case 'linkReference':
        inLink = to;
        if (node.type === 'link' && words[0] !== '[') put(from, to, words[0] === '<' ? words : address(words));
        break;
      case 'image': case 'imageReference': {
        const url = (node.type === 'image' ? node.url : defined.get(nameOf(node))) ?? '', said = node.alt ? `图：${node.alt}` : '图', where = node.type === 'image' ? words.lastIndexOf('](') : -1;
        if (!picture?.(url)) put(from, to, files && from >= inLink && where > 0 && pictureFile('', url) ? `[${literally(said)}${words.slice(where)}` : literally(`（${said}）`));
        break;
      }
      case 'definition': case 'footnoteDefinition': if (!cited.has(nameOf(node))) put(from, from + 1, entity('['));
    }
  }
  return done + text.slice(at);
}
