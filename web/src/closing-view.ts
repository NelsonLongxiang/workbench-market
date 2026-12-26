/**
 * 一个会话停下来，它收尾说的那几句是哪一种：在等人回话（问的是哪一句），还是定时的例行说一声、这次没有变化。
 * 两样都不是，或者说不准，就是「出了成果」，照旧摆出来，不会漏掉。会话清单和全景都用这一处。
 * 节点说得出它在等什么的（清单里的 waiting），以节点的为准。
 */

/** 在问人的那句多半在最后几行：问完常常还补一两行依据 */
const LAST = 4;
/** 一行一行的话：代码、表格、网址去掉，链接留字，强调的记号去掉 */
const linesOf = (text: string): string[] => text
  .replace(/```[\s\S]*?(?:```|$)/g, '\n').replace(/^\s*\|.*$/gm, '')
  .replace(/!?\[([^\]\n]*)\]\((?:<[^>\n]*>|[^)\n]*)\)/g, '$1').replace(/https?:\/\/[^\s，。；、）)】」]+/g, '').replace(/\*\*|__|`/g, '')
  .split('\n').map((line) => line.replace(/^\s*(?:[>#*+-]+\s*)*/, '').trim()).filter((line) => /[\p{L}\p{N}]/u.test(line));
/** 引号里的是别人的话、别处的字样：不算它在问 */
const bare = (line: string): string => line.replace(/「[^」]*」|『[^』]*』|“[^”]*”/g, '「」');
const sentences = (line: string): string[] => line.match(/[^。！!？?；;]+[。！!？?；;]*[)）」”』]*/g) ?? [];

const HIM = '(?:你|您|属主)', SOFT = '(?:本人|亲口|直接|先|再|来|也|就|的)*';
const DO = '(?:做|定|选|挑|回|批|裁|补|决定|确认|拍板|授权|提供|完成|点头|审阅|过目)';
/** 没用问号，也是在等他：请你确认、需要你定、你选、回「同意」我就办、你点头我再动 */
const WAITS = [
  new RegExp(`(?:^|[\\s，,、：:（(—-])请${HIM}?${SOFT}(?:选|定|挑|确认|拍板|告诉|回复|回一|回我|回「|提供|上传|决定|批准|授权|指定|补充|审阅|过目)`),
  new RegExp(`(?:^|[\\s，,、：:（(—-])请${HIM}?在.{1,60}?(?:授权|上传|登录|确认|回复|勾选)`),
  new RegExp(`(?:需要|需|须|等|待|由|要|还缺|还差)${HIM}(?:在.{1,12}?)?${SOFT}${DO}`),
  new RegExp(`${HIM}(?:可以|可|直接|先)*(?:选[^了过定择]|定顺序|挑|回一句|回我|点头|拍板|说一声)`),
  new RegExp(`${HIM}(?:先)?(?:确认|点头|同意|批准|拍板|回复?)\\s*(?:「」)?\\s*(?:之?前|之?后|以后|了)?[，,]?\\s*我?(?:再|才|就|不)`),
  /(?:^|[\s，,、：:])(?:回|回复|说)\s*「」\s*(?:之?后)?[，,]?\s*我?(?:再|才|就)/,
];
/** 不是在等：不用你、你现在不用做什么、按你确认的、上次请你的、打不开再告诉我 */
const SETTLED = new RegExp(`(?:不|无|没|未|别)(?:再|需要?|用|必|替|劳|等|要|须)*${HIM}|${HIM}(?:现在|目前|暂时|眼下|这次|这边|先|都|就)*(?:不用|无需|不必|不需要)再?(?:做|管|动|操作|处理|回)|(?:按|照|经|据|因为|已|替)${HIM}|(?:上次|之前|此前|已经|刚才)请|(?:如|若|万一|要是|有问题|不对|打不开|不行)[^。；]*(?:告诉|说一声)`);
/** 真在问人的问句：有你我、有得选、有「哪」「怎么」。没有的多半是把题目念一遍；「先问一句：」是它在问自己 */
const ASKING = /你|您|我|属主|是否|要不要|还是|哪|能不能|可不可以|够不够|怎么|吗/;
const ITSELF = /(?:先|自|反|多)问(?:自己|一句|一遍)?[：:]/;
const asks = (sentence: string): boolean => (/[？?][)）」”』\s]*$/.test(sentence) ? ASKING.test(sentence) && !ITSELF.test(sentence) : !SETTLED.test(sentence) && WAITS.some((way) => way.test(sentence)));
/** 写成小标题、单独一行的：「需要你定的两件事」「请属主定：」，后面的话隔得再远也算 */
const TITLE = new RegExp(`^(?:\\d+[.、]\\s*)?(?:还|仍|现在)?(?:需要|等|待|请)(?:${HIM}|本人)${SOFT}(?:一句|${DO})`);

/** 问句只有这么几个字的，单看不知道在问什么：「你定 A 还是 B？」「请回复「同意」。」 */
const SHORT = 12;
/** 一串选项、步骤里的一条 */
const ITEM = /^(?:\d{1,2}|[A-Za-z])[.、)）]/;
/** 它前面说的那几句：最近的一行，太短就再往前；一串选项连着上面那句说明一起给 */
function before(lines: readonly string[]): string {
  const got: string[] = [];
  for (const line of [...lines].reverse()) {
    got.unshift(line);
    if (!ITEM.test(line) && got.join('').length >= 2 * SHORT) break;
  }
  const all = got.join(' ');
  return all.length > 160 ? `${all.slice(0, 160)}…` : all;
}

/** 它在问的那句（小标题连着下面一行），没在问的没有；about：那句太短、单看不懂的，它前面说的是什么。
 *  byAgent：这一轮是别的智能体叫它做的，话里的「你」是那个智能体，写明属主的才算 */
export function askIn(text: string, byAgent = false): { ask: string; about?: string } | undefined {
  const lines = linesOf(text), him = (s: string) => !byAgent || s.includes('属主');
  const from = (n: number, said: string) => (/[：:]$|^.{0,24}[^。！!？?；;，,]$/.test(said) && lines[n + 1] ? `${said.replace(/[：:]$/, '')}：${lines[n + 1]}` : said);
  for (let n = lines.length - 1; n >= Math.max(0, lines.length - LAST); n--) {
    const parts = sentences(lines[n]), first = parts.findIndex((s) => asks(bare(s)) && him(s));
    if (first < 0) continue;
    const ask = from(n, parts.slice(first).join('').trim()), about = (ask.match(/[\p{L}\p{N}]/gu) ?? []).length > SHORT ? '' : before([...lines.slice(0, n), parts.slice(0, first).join('').trim()].filter(Boolean));
    return { ask, ...(about ? { about } : {}) };
  }
  for (let n = lines.length - 1 - LAST; n >= 0; n--) if (TITLE.test(bare(lines[n])) && him(lines[n])) return { ask: from(n, lines[n]) };
  return undefined;
}
export const askOf = (text: string, byAgent = false): string | undefined => askIn(text, byAgent)?.ask;

const SAME = /无(?:任何|新)?(?:变化|变更|变动|改动|进展|更新|新增|差异)|没有(?:任何|新的?)?(?:变化|变更|变动|改动|更新|新增|进展)|(?:^|[^\d.])0 ?(?:行|组|条|处|项|张|件|个)(?:改动|变化|变更|更新|新增)|(?:改动|变化|变更|更新|新增) ?0 ?(?:行|组|条|处|项|张|件|个)|未到齐|(?:仍|都|均|全部)未到|全同/;
const WRONG = /失败|报错|出错|异常|超时|告警|卡在|卡住|没拿到|没取到|未取[得到]|连不上|冲突|中断|被拒|过期|对不上|不一致|落后/;
/** 定时的例行回报，写明这次没有变化。开头几句里有出错、没取到的不算；byPlan：这一轮是定时叫起来的。
 *  只回了一个「·」这样的记号、一个字没写的，不管谁叫的，都是没有新的要说 */
export function calmOf(text: string, byPlan: boolean): boolean {
  if (text.trim() && !/[\p{L}\p{N}]/u.test(text)) return true;
  const head = linesOf(text).join('\n').slice(0, 400).replace(/(?:无|没有|未见|未发现)(?:任何)?(?:异常|冲突|失败|报错)/g, '');
  return byPlan && SAME.test(head) && !WRONG.test(head) && !askOf(text);
}
