/**
 * 提请新枝的首批词条和树上相近的词条逐字对（纯函数，不碰库、不判权）：
 *   · 相近：名字（含别名）一样，或者解释的字大半一样（改了名的抄本也认得出）；
 *   · 对出来是一段段「一样 / 少了 / 多了」，数字连同后面的量词当一个整体（「两次」「30 天」不拆成字）；
 *   · 数量不一样的单列出来：抄错一个字，意思就变了。
 */

/** 一段：same 两边都有，del 只在树上那条里，add 只在新写的这条里；amount 是这一段里有数量 */
export interface DiffPiece { kind: 'same' | 'del' | 'add'; text: string; amount?: true }

/** 一处数量不一样：from 是树上那条写的，to 是新写的；空的那边是没写 */
export interface AmountChange { from: string; to: string }

const CN_NUM = '零〇一二两三四五六七八九十百千万亿几半';
const UNITS = [
  '个工作日', '个自然日', '个小时', '个百分点', '个月', '工作日', '自然日', '小时', '分钟', '星期', '季度', '毫秒', '百分点',
  '千克', '公斤', '毫米', '厘米', '公里', '美元', '欧元', '英镑',
  ...'个家项条件款批次份张页行列格段句字词人名位组队类种层级圈轮步天日周月年季时分秒点倍成折元块角箱托柜吨克斤米号版期台站户处遍趟回场笔单只枚支根片套双对枝棵瓶袋包盒盘档道环岁',
].join('|');
/** 数字带单位的算一个。中文数字后面没有量词的不算（「统一」「万一」），「同一款」「每一家」「十分重要」这类也不是在说数量 */
const TOKEN = new RegExp([
  `(?<amount>第?[0-9０-９]+(?:[.,:][0-9０-９]+)*\\s*(?:${UNITS}|[%％‰]|[A-Za-z]{1,4}(?![A-Za-z]))?|第[${CN_NUM}]+(?:${UNITS})?|(?<![同每任某另这那哪各])(?!十分(?![之钟]))[${CN_NUM}]+(?:${UNITS}))\\s*`,
  '[A-Za-z][A-Za-z0-9_-]*\\s*',
  '\\S\\s*',
].join('|'), 'gsu');
const LONE_NUMERAL = new RegExp(`^[${CN_NUM}]$`, 'u');

interface Token { text: string; key: string; amount: boolean }

/** 切成一个个来比：空白跟着前面的字走，比的时候不算（「30 天」和「30天」是一样的） */
const cut = (s: string): Token[] => [...s.trim().matchAll(TOKEN)].map((m) => ({ text: m[0], key: m[0].replace(/\s+/g, ''), amount: Boolean(m.groups?.amount) }));

/** 逐字对两段话。before 是树上那条，after 是新写的；说「一样」的段落照新写的写法 */
export function diffText(before: string, after: string): { pieces: DiffPiece[]; amounts: AmountChange[] } {
  const a = cut(before), b = cut(after);
  let head = 0, tail = 0;
  while (head < a.length && head < b.length && a[head].key === b[head].key) head++;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail].key === b[b.length - 1 - tail].key) tail++;
  const x = a.slice(head, a.length - tail), y = b.slice(head, b.length - tail);
  // 最长公共子序列。一份首批连存带写最多一万字，两边相乘也放得下
  const width = y.length + 1;
  const common = new Uint16Array((x.length + 1) * width);
  for (let i = x.length - 1; i >= 0; i--) {
    for (let j = y.length - 1; j >= 0; j--) {
      common[i * width + j] = x[i].key === y[j].key
        ? common[(i + 1) * width + j + 1] + 1
        : Math.max(common[(i + 1) * width + j], common[i * width + j + 1]);
    }
  }
  const pieces: DiffPiece[] = [], amounts: AmountChange[] = [];
  const push = (kind: DiffPiece['kind'], list: readonly Token[], amount = false): void => {
    if (!list.length) return;
    const text = list.map((t) => t.text).join(''), last = pieces.at(-1);
    if (last?.kind === kind) { last.text += text; if (amount) last.amount = true; } else pieces.push({ kind, text, ...(amount ? { amount: true as const } : {}) });
  };
  let gone: Token[] = [], come: Token[] = [];
  /** 一处改动收尾：里面的数量前后配成对。单单多了少了「一个」「一种」的不算，那多半只是说法 */
  const settle = (): void => {
    const swap = gone.some((t) => LONE_NUMERAL.test(t.key)) && come.some((t) => LONE_NUMERAL.test(t.key));
    const pick = (list: readonly Token[]): string[] => list.filter((t) => t.amount || (swap && LONE_NUMERAL.test(t.key))).map((t) => t.key);
    const from = pick(gone), to = pick(come);
    const found = Array.from({ length: Math.max(from.length, to.length) }, (_, i) => ({ from: from[i] ?? '', to: to[i] ?? '' }))
      .filter((c) => (c.from && c.to) || !/^一.$/u.test(c.from + c.to));
    amounts.push(...found);
    push('del', gone, found.some((c) => c.from));
    push('add', come, found.some((c) => c.to));
    gone = []; come = [];
  };
  push('same', b.slice(0, head));
  let i = 0, j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i].key === y[j].key) { settle(); push('same', [y[j]]); i++; j++; }
    else if (j >= y.length || (i < x.length && common[(i + 1) * width + j] >= common[i * width + j + 1])) gone.push(x[i++]);
    else come.push(y[j++]);
  }
  settle();
  push('same', b.slice(b.length - tail));
  return { pieces, amounts };
}

const letters = (s: string): string[] => [...s.replace(/\s+/g, '').toLowerCase()];
/** 相邻两个字一对，去重 */
const pairs = (s: string): Set<string> => { const cs = letters(s); return new Set(cs.slice(1).map((c, i) => cs[i] + c)); };
function overlap(p: ReadonlySet<string>, q: ReadonlySet<string>): number {
  if (!p.size || !q.size) return 0;
  const [few, many] = p.size < q.size ? [p, q] : [q, p];
  let both = 0;
  for (const s of few) if (many.has(s)) both++;
  return (2 * both) / (p.size + q.size);
}

export interface Comparable { id: number; term: string; definition: string; aliases: readonly string[] }

/** 树上的词条拆好了等着比：一次要看几份申请的，只拆一遍 */
export interface Known<T extends Comparable> { entry: T; names: string[]; text: ReadonlySet<string> }
export const prepare = <T extends Comparable>(entries: readonly T[]): Known<T>[] =>
  entries.map((e) => ({ entry: e, names: [e.term, ...e.aliases].map((n) => n.trim().toLowerCase()), text: pairs(e.definition) }));

/** 新写的这条和树上哪一条相近。same 是解释一字不差；pieces 是逐字对的结果，只是名字一样、解释说的不是一回事时没有（对出来全是碎的） */
export interface Near<T extends Comparable> { entry: T; same: boolean; pieces: DiffPiece[] | null; amounts: AmountChange[] }

/** 每条新写的找出树上最相近的一条，没有就是 null */
export function nearest<T extends Comparable>(items: readonly { term: string; definition: string }[], known: readonly Known<T>[]): (Near<T> | null)[] {
  return items.map((it) => {
    const name = it.term.trim().toLowerCase(), nameParts = pairs(it.term), text = pairs(it.definition);
    let best: { entry: T; score: number; alike: number } | null = null;
    for (const k of known) {
      const named = k.names.includes(name);
      // 长短差太多的，全对上也到不了三成，不用一对对去数
      if (!named && 2 * Math.min(text.size, k.text.size) < 0.3 * (text.size + k.text.size)) continue;
      const alike = overlap(text, k.text);
      if (!named && !(alike >= 0.5) && !(alike >= 0.3 && k.names.some((n) => overlap(nameParts, pairs(n)) >= 0.5))) continue;
      const score = alike + (named ? 1 : 0);
      if (!best || score > best.score) best = { entry: k.entry, score, alike };
    }
    if (!best) return null;
    const d = diffText(best.entry.definition, it.definition);
    const same = d.pieces.every((p) => p.kind === 'same');
    return { entry: best.entry, same, pieces: same || best.alike >= 0.3 ? d.pieces : null, amounts: best.alike >= 0.3 ? d.amounts : [] };
  });
}

/** 一处数量不一样怎么说：「三天」→「五天」 */
export const amountText = (c: AmountChange): string => (c.from && c.to ? `「${c.from}」→「${c.to}」` : c.from ? `少了「${c.from}」` : `多了「${c.to}」`);
