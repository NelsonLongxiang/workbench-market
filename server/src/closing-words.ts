/**
 * 一个会话停下来，它收尾说的那几句是哪一种：在等人回话（问的是哪一句），还是没有要他看的（回别的智能体的、定时说一声没有变化的、只应了一声的）。
 * 两样都不是，或者说不准，就是「出了成果」，照旧摆出来，不会漏掉。会话清单、全景和聊天室都用这一处。
 * 节点说得出它在等什么的（清单里的 waiting），以节点的为准。
 * 纯函数：页面按相对路径引它、构建时打进包里；聊天室在服务端照它数还有几件在等（room-asks.ts）。
 */
import { answersNothing } from './session-words.ts';

/** 在问人的那句多半在最后几行：问完常常还补一两行依据 */
const LAST = 4;
/** 链接：[字](网址)。字里不许再有 [，网址最多两千字：很长一串 [ 也只从头看一遍（scripts/regex-linear-unit.mjs） */
const LINK = /!?\[([^[\]\n]*)\]\((?:<[^>\n]{0,2000}>|[^)\n]{0,2000})\)/g;
/** 一整段不换行的长话，照句子拆成几行看：认引号、认哪一句都要从头看一遍，一行太长就越看越慢 */
const pieces = (line: string): readonly string[] => (line.length > 2000 ? line.match(/[^]{1,2000}(?:[。！!？?；;]|$)|[^]{1,2000}/gu)! : [line]);
/** 一行一行的话：代码、表格、网址去掉，链接留字，强调的记号去掉。under：带横杠、圆点的几条列在第几行下面，自己成行的就是它自己 */
function rowsOf(text: string): { lines: string[]; under: number[] } {
  const lines: string[] = [], under: number[] = []; let head = 0;
  for (const row of text
    .replace(/```[\s\S]*?(?:```|$)/g, '\n').replace(/^[^\S\r\n\u2028\u2029]*\|.*$/gm, '')
    .replace(LINK, '$1').replace(/https?:\/\/[^\s，。；、）)】」]+/g, '').replace(/\*\*|__|`/g, '').split('\n')) {
    const line = row.replace(/^\s*(?:[>#*+-]+\s*)*/, '').trim();
    if (!/[\p{L}\p{N}]/u.test(line)) continue;
    const listed = /^\s*(?:>\s*)*[*+•-]\s/.test(row);
    for (const part of pieces(line)) { if (!listed) head = lines.length; under.push(head); lines.push(part); }
  }
  return { lines, under };
}
const linesOf = (text: string): string[] => rowsOf(text).lines;
const SHUTS = new Map([['「', '」'], ['『', '』'], ['“', '”']]);
/** 每个引号在哪里关上：「还有「一层」的」成对地认；里外对不齐的，照后面头一个关上的算。从头只看一遍 */
function shutsOf(line: string): Map<number, number> {
  const out = new Map<number, number>();
  for (const [open, shut] of SHUTS) {
    const up: number[] = []; let next = -1;
    for (let at = 0; at < line.length; at++) if (line[at] === open) up.push(at); else if (line[at] === shut && up.length) out.set(up.pop()!, at);
    for (let at = line.length - 1; at >= 0; at--) if (line[at] === shut) next = at; else if (line[at] === open && next >= 0 && !out.has(at)) out.set(at, next);
  }
  return out;
}
/** 引号里的是别人的话、别处的字样：不算它在问 */
function bare(line: string): string {
  const shuts = shutsOf(line);
  let out = '', from = 0;
  for (let at = 0; at < line.length; at++) {
    const end = shuts.get(at);
    if (end === undefined) continue;
    out += `${line.slice(from, at)}「」`; at = end; from = end + 1;
  }
  return out + line.slice(from);
}
const sentences = (line: string): string[] => line.match(/[^。！!？?；;]+[。！!？?；;]*[)）」”』]*/g) ?? [];

const HIM = '(?:你(?!们)|您|属主)', SOFT = '(?:本人|亲口|直接|先|再|来|也|就|的)*';
const DO = '(?:做|定|选|挑|回|批|裁|补|决定|确认|拍板|授权|提供|完成|点头|审阅|过目)';
/** 他亲手做的几样：在屏幕上点什么，登录、扫码、插拔；重启、开关机。「22 点一次重启完」是钟点，「点一下就能答」是说法 */
const PRESS = '(?<![\\d几两半] ?)点(?:掉|「|一(?:下|次|个))(?!就|即|便|也|才|再|能)', SIT = `${PRESS}|登(?:录(?!失效|失败|过期|不上|态|名|页)|一[下次])|扫码|扫一下|输入?密码|断电|[拔插换][^，。；]{0,4}网线`, POWER = '重启|开机|关机';
const WHEN = '(?:先|再|现在|有空时?|方便时?|抽空)*';
/** 没用问号，也是在等他：请你确认、请你去哪里点一下、请二选一、需要你定、你选、你告诉我、回「同意」我就办、你点头我再动 */
const WAITS = [
  new RegExp(`(?:^|[\\s，,、：:（(—-])请${HIM}?${SOFT}(?:[二三四]选一|选|定|挑|确认|拍板|告诉|回复|回一|回我|回「|提供|上传|决定|批准|授权|指定|补充|审阅|过目)`),
  new RegExp(`(?:^|[\\s，,、：:（(—-])请${HIM}?在.{1,60}?(?:授权|上传|登录|确认|回复|勾选)`),
  new RegExp(`(?:^|[\\s，,、：:（(—-])请${HIM}(?:本人|亲自)?${WHEN}(?:到|去)[^。；;]{1,60}?(?:${SIT}|${POWER})`),
  new RegExp(`(?:需要|需|须|等|待|由|要|还缺|还差)${HIM}(?:在.{1,12}?)?${SOFT}${DO}`),
  new RegExp(`${HIM}(?:可以|可|直接|先)*(?:选(?:[^了过定择中]|中(?=哪|谁))|定顺序|挑|回一句|回我|回复(?:[：:]|「|我)|告诉我(?![过了的])|点头|拍板|说一声)`),
  new RegExp(`${HIM}(?:先)?(?:确认|点头|同意|批准|拍板|回复?)\\s*(?:「」)?\\s*(?:之?前|之?后|以后|了)?[，,]?\\s*我?(?:再|才|就|不)`),
  /(?:^|[\s，,、：:])(?:回|回复|说)\s*「」\s*(?:之?后)?[，,]?\s*我?(?:再|才|就)/,
  /(?:^|[\s，,、：:])告诉我一[句声][，,]?\s*我(?:再|才|就|照|按)/,
];
/** 不是在等：你现在不用做什么、按你确认的、上次请你的、打不开再告诉我 */
const SETTLED = new RegExp(`${HIM}(?:现在|目前|暂时|眼下|这次|这边|先|都|就)*(?:不用|无需|不必|不需要)再?(?:做|管|动|操作|处理|回)|(?:按|照|经|据|因为|已|替)${HIM}|(?:上次|之前|此前|已经|刚才)请|(?:如|若|万一|要是|有问题|不对|打不开|不行)[^。；]*(?:告诉|说一声)`);
/** 说的正是不用他：「不用你定」「无需等待属主决定」「现在没有要你定的事」「没有别的等你拍板」「等你定的：无」「要你点头的两件都办完了」。这几个字先去掉再看，同一句里另有在问他的照样认得出 */
const WANT = `(?:需要|需|须|等|待|由|要|让)${HIM}`, NIL = '(?:这会儿|现在|目前|眼下|暂时|仍|都|还|已经?)*(?:没有|[暂尚]?无|0 ?[件条项个])(?:了|呢)?(?=$|[\\s。！!；;，,、（(])';
const NONE = new RegExp([
  // 「你点头用旧价的那 7 款」：说的是哪几款，他早点过头了
  `${HIM}(?:点头|批准)[^。；;，,：:！!？?]{0,20}的[那这] ?[一二两三四五六七八九十几\\d]+ ?[\u4e00-\u9fff]`,
  `(?:不|无|没|未|别)(?:再|需|用|必|替|劳|等|待|要|须)*${HIM}`,
  `(?:没有?|无)(?:什么|任何|别的|其[他它余]的?|另外|新增?的?|更多|剩下?的?|[一哪几]?[件条项个]|事情?|东西|人|会话|卡片?|真正?|卡在|停在|正?在|是|还){0,5}${WANT}`,
  `不(?:算|是)(?:真正?的?|在)?${WANT}`, `不(?:会|再)[^。；，,]{0,8}(?:当成|当作|列进|列成|列入|算作)${WANT}`,
  `${WANT}(?:${SOFT}${DO}的?|的)(?:[一二两三四五六七八九十几\\d]*[件条项个])?(?:事情?|事项)?[：:]?\\s*${NIL}`,
  `${WANT}(?:${SOFT}${DO})?的(?:事情?)?[^。；;，,：:]{0,8}[，,]?(?:都|已经?|全部?)(?:改|修|办|做|处理|解决|撤|关|删|结|换|定)(?:好|完|掉|过|结)?了(?=[，,。；;：:！!]|$)`,
].join('|'), 'g'), EMPTY = new RegExp(`^${NIL}`);
/** 真在问人的问句：有你我、有得选（「停不停」「要不要」）、有「哪」「谁」「怎么」。没有的多半是把题目念一遍；「先问一句：」是它在问自己 */
const ASKING = /你(?!们)|您|我|属主|是否|还是|哪|谁|几[点号时]|[周期拜]几|多少|(?<!为)什么|怎么|吗|([\u4e00-\u9fff])不\1/;
const ITSELF = /(?:先|自|反|多)问(?:自己|一句|一遍)?[：:]/;
/** 说的不是现在要他做：定下的规矩（「凡是要你点头的事」「那几样仍要你点头」），以后再来问的，万一才用得着的，那件事的名字（「记在等你定的清单里」） */
const LATER = new RegExp([
  `(?:凡是?|每[台份个次]都?|一律|必须|照旧|仍旧?|仍然)[^。；;，,：:]{0,16}(?:要|需要?|须)${HIM}`, `(?:有|碰到|遇到)[^。；;，,]{0,12}(?:要|需要)${HIM}[^。；;]{0,16}(?:才|先|就)`,
  `(?:到时|以后|之后|下次|明早|明天|早上|后)[，,]?[^。；;，,]{0,14}(?:再|来|一起|拿来|拿)[^。；;，,]{0,8}(?:问|请|找|给|告诉)${HIM}`, `我再(?:来|把)[^。；;]{0,16}${HIM}`, `时(?:再|先|才|就)[^。；;，,]{0,6}(?:请|问|找|告诉)${HIM}`, `(?:可能|也许)[^。；;，,]{0,6}要${HIM}`,
  `${HIM}${SOFT}${DO}复?的?(?:这段|那段|时候|时间|期间|清单|表|结果|事情?[，,。]|事情?$)`, '^(?:如果|要是|若|万一|以后)',
].join('|'));
/** 要回的是别人：「某某」会话看过了，回「可以」 */
const OTHERS = /^等?「[^」]*」(?:会话|席|那边)/;
const asks = (sentence: string): boolean => {
  if (/[？?][)）」”』\s]*$/.test(sentence)) return ASKING.test(sentence) && !ITSELF.test(sentence);
  const rest = sentence.replace(NONE, '');
  return ![SETTLED, OTHERS].some((not) => not.test(sentence)) && !LATER.test(rest) && WAITS.some((way) => way.test(rest));
};
/** 它把等他的几件列全了：「等你定的：」「等你的两件：」「还在等你定的一件：」「要你定的两件：」。单写「要你定：」的是新的一件，不是一张单子 */
const COUNT = ' ?(?:还|就|只|仍)*(?:有|剩|是|在)?(?:原来|那|这)* ?[一二两三四五六七八九十\\d]+ ?[件条项个]';
const LIST = new RegExp(`(?:等|待)${HIM}(?:${SOFT}${DO})?的(?:事情?)?(?:${COUNT}|$|[：:（(])|(?:需要|要)${HIM}${SOFT}${DO}的(?:事情?)?${COUNT}|(?:等|待|需要|要|差)${HIM}${SOFT}${DO}(?:这|那)? ?[二两三四五六七八九十\\d]+ ?[件条项个]`);
/** 你点头以后它办什么：说的是下一步，前面多半还有真在问的那句 */
const THEN = new RegExp(`^${HIM}(?:先)?(?:确认|点头|同意|批准|拍板|回复?)\\s*(?:「」)?\\s*(?:之?后|以后|了)?[：:，,]`);
/** 写成小标题、单独一行的：「需要你定的两件事」「请属主定：」「等属主一句话」「第三批：需要你定」，后面的话隔得再远也算 */
const TITLE = new RegExp(`^(?:\\d+[.、]\\s*|[^。！？；：:]{1,18}[：:]\\s*)?(?:还|仍|现在|目前|正)*在?(?:(?:需要|要|等|待|请|还?差)(?:${HIM}|本人)${SOFT}(?:一句|[两二三]句|${DO})|等${HIM}的(?:${COUNT})?\\s*(?:$|[：:（(]))`);
const titled = (line: string): boolean => TITLE.test(bare(line).replace(NONE, '')) && ![LATER, SETTLED].some((not) => not.test(bare(sentences(line)[0] ?? '')));
/** 题头和它下面那一行，连成一句 */
const joined = (head: string, line: string): string => `${head.replace(/[：:]$/, '')}：${line}`;
/** 别的智能体叫它做的那一轮，话里的「你」是那个智能体；这样写的才是在对属主说 */
const OWNER = /属主|你本人|回「按(?:你的?)?(?:推荐|建议)/;

/** 问句只有这么几个字的，单看不知道在问什么：「你定 A 还是 B？」「请回复「同意」。」 */
const SHORT = 12;
/** 一串选项、步骤里的一条 */
const ITEM = /^(?:\d{1,2}|[A-Za-z])[.、)）]/;
/** 它前面说的那几句：最近的一行，太短就再往前；一串选项连着上面那句说明一起给。「还在等你定的一件：」这样的题头什么都没说，跳过 */
function before(lines: readonly string[]): string {
  const got: string[] = [];
  for (const line of lines.filter((l) => !(isHead(l) && LIST.test(bare(l)))).reverse()) {
    got.unshift(line);
    if (!ITEM.test(line) && got.join('').length >= 2 * SHORT) break;
  }
  const all = got.join(' ');
  return all.length > 160 ? `${all.slice(0, 160)}…` : all;
}

/** 不用打字的回答：照它自己的建议办；要他本人动手的，办完了说一声，它收到就去核 */
export const AS_ADVISED = '按你推荐的做', DONE = '我弄好了';
/** 它写明了回哪几个字就行：「同意就回「按推荐」」「要试，回一个「试」」「回「加」或者「不加」」。说的是以后、是别人该回的，举例怎么写的，不算 */
const REPLY = /(?:^|[，,。；;：:、（(！!？?\n]|\d[.)）]|(?<![让叫])[你您]|就|请|可以|直接|只用|只要|只需|清楚|想好|同意|还是)(?:的话[，,])?\s*(?:回复?|回我)(?:我|[一两]?[句声个字])*\s*[：:]?\s*[「“"]([^」”"\n]{1,16})[」”"]((?:\s?(?:或者?|还是|、|\/)?\s?[「“"][^」”"\n]{1,16}[」”"]){0,3})(?!这样|这种|之类|那样|的|时)/g;
const MANY = '(?<!第 ?)(?:[二两三四五六七八九十]|(?<![\\d.])[2-9]|(?<!\\d)[1-9]\\d+) ?(?:件|条|项|处|张|份|样|题|问|个|句|步)';
/** 等他的不止一件：一句「按你推荐的做」说不清答的是哪一件 */
const SEVERAL = new RegExp(`${HIM}[^。；;\\n]{0,8}(?:定|点头|拍板|选|回|批|确认|办|做)[^。；;：:，,\\n]{0,6}?${MANY}|${MANY}(?:事情?|问题)?[^。；;，,\\n]{0,6}${HIM}|(?:等|待|要|请|需要)${HIM}[^。；;，,\\n]{0,6}${MANY}`);
/** 它自己给了建议。只提一句「建议不变」「照上面的建议」的不算：建议写在别处，这里看不到。「建议：回一句谁保管」「建议你去点一下」也不算：要他写字、要他自己动手，一句照办答不上 */
const ADVISED = /(?:^|[\s，,。；;：:！!？?（(、]|我(?:们)?的?|更|还是|先|所以)(?:建议|推荐|倾向)(?!不变|同上|都|收到|里|中|[：:，,\s]*(?:(?:先|直接|就)?(?:回[我一个复]|告诉|说一声|填|给我|发我|发来|提供)|(?:由|请|让)?(?:你|您|属主)(?!选|挑|同意|批|要|点头)))/;
/** 只有他本人动手才办得成的：到哪台、哪个屏幕、哪个窗口上点什么，登录、扫码、插拔、重启。回一句「按你推荐的做」没人替他办，他却当成办了。
 *  要写明是叫他去的：「我去点一下」「让运维上去重启」「点一下就能答」都不算 */
const TOLD_HIM = `(?:^[-*#>\\d.、)）\\s]*|[，,：:（(]\\s*|建议|推荐|请|麻烦|(?:要|得|等|由)(?=[你您]))(?:[你您](?:本人|亲手|亲自)?)?${WHEN}`;
const BY_HAND = new RegExp(`(?:建议|推荐|倾向)[：:，,\\s]*(?:还是|先)?${PRESS}|${TOLD_HIM}(?:(?:到|去)[^。；;]{0,50}?(?:${SIT}|${POWER})|在[^。；;]{0,50}?(?:${SIT}))|(?:(?:请|麻烦|要|得|等|由)[你您]|[你您](?=本人|亲手|亲自))(?:本人|亲手|亲自)?[^。；;，,：:]{0,16}?(?:${SIT}|(?<!次)(?:${POWER}))`);
/** 写明只能他本人去的：「得你本人去办」「要你本人来」「要你本人在那一页点删」「请你转给财务」「联系现场归你」。「列出要你本人点的那几步」说的是以后，不算 */
const IN_PERSON = new RegExp(`(?:只能[你您](?:本人|亲自|亲手)?|(?:得|要|须|需|由)[你您](?:本人|亲自|亲手))(?:在[^。；;，,]{0,60}?|[^。；;，,]{0,6}?)(?:办(?!法)|做(?!决定|主)|点(?!头)|删|签|登录|联系|转|扫|来(?=[，,。；;：:！!]|$))(?![^。；;，,：:]{0,12}的[那这几一])`
  + '|(?:请|要|得|麻烦|建议|由)[你您](?:本人|亲自|亲手|今天|先)*(?:去)?(?:转|发|交)给(?!我)|(?<!不)归[你您](?:本人)?来?[办做]?(?=[，,。；;！!）)]|$)');
/** 写在「要你做的：」后面、下面的，一开头就是动手：「先点掉屏幕上的框」；写在「两件要你本人来：」下面的，哪件都是。问行不行的（「重启网关行不行？」）不算 */
const TO_DO = new RegExp(`${HIM}(?:本人|亲手|亲自)?(?:做|办|动手|操作)`), ACTS = new RegExp(`^(?:\\d{1,2}[.、)）]\\s*)?[你您]?${WHEN}(?:(?:到|去|在)[^。；;，,]{0,50}?)?(?:${SIT}|${POWER})`);
/** 这一件要不要他动手。said：问的那几句；near：它旁边的几行，提到登录、重启的只看写着建议的那句；own：说的就是这一件的几行，写明归他本人的在哪一行都算；head：它上面的题头 */
function byHand(said: readonly string[], near: readonly string[], own: readonly string[], head = ''): boolean {
  const clean = (text: string) => bare(text).replace(NONE, ''), all = said.map(clean), [first = ''] = all, [, over = '', after = ''] = /^([^：:。]{0,20})[：:](.+)$/.exec(first) ?? [];
  return all.some((s) => BY_HAND.test(s)) || own.some((line) => IN_PERSON.test(clean(line))) || [[head, first], [over, after]].some(([title, s]) => (IN_PERSON.test(title) || (TO_DO.test(title) && ACTS.test(s))) && !/[？?]/.test(s))
    || near.some((line) => sentences(clean(line)).some((s) => /建议|推荐|倾向/.test(s) && BY_HAND.test(s)));
}
/** 问的是哪一个、怎么办：不是一句同意就能答的，建议要紧挨着写才答得上 */
const WHICH = /哪|什么|怎么|谁|多少|几[个件条点天种]|为何|如何/;
/** 明明白白在问他的：问句，「要你定：」「请你确认」。顺口带一句「你点头我再动」的，不当成另一件 */
const PLAINLY = new RegExp(`[？?][)）」”』\\s]*$|(?:^|[\\s，,、：:（(])请${HIM}|(?:需要|要|等|待)${HIM}[^。；;，,]{0,8}[：:]`);
const firm = (sentence: string): boolean => asks(bare(sentence)) && PLAINLY.test(bare(sentence));
/** 没用问号，说的也是眼前这一件：「开不开，等你定」「需要您定（…）：」「还要你本人定的，是…」「请告诉它…」 */
const CLEAR = new RegExp(`(?:([\\u4e00-\\u9fff])不\\1|还是(?!等|由|要|需|归)|是否|哪|谁|几[点号时]|[周期拜]几|多少)[^。；;：:]{0,24}(?:等|由|要|需要|请)${HIM}${SOFT}${DO}|(?:需要|要|等|待|差)${HIM}[^。；;，,（(]{0,8}(?:（[^）]{0,60}）)?[：:]|(?:要|等|待|需要)${HIM}(?:本人|亲自)?${DO}的[，,]?是|(?:^|[\\s，,、：:（(—-])请(?:告诉|回|选|定|挑|确认|[二三四]选一)`);
/** 一句管着上面几件的：「以上都同意就回「按推荐」」；说的是其中几件的：「只同意一件，回「1」」 */
const ALL = /(?:^|[\s，,。；;：:、])以上|上面[这那几两]|都(?:同意|可以|行|没问题|按|照)/, SOME_OF = /只(?:同意|要|做|批|选|认)/;
/** 能直接点的一个回答：text 是回哪几个字；says 是它写在哪一句里，连着前面那句，写明了好几样的要看清各答哪一件；or：同一句的几个回法，只选一个。照它的建议办的没有 says */
export interface Reply { readonly text: string; readonly says?: string; readonly or?: true }
/** 这个回答答的是哪一件：只选一个的几个是同一件，别的各是各的 */
export const matterOf = ({ text, says = '', or }: Reply): string => (or ? says : `${says}\n${text}`);
/** 这几个回答，答的是哪几件：一件一组，照写着的先后 */
export const mattersIn = (replies: readonly Reply[] = []): Reply[][] => [...replies.reduce((all, r) => all.set(matterOf(r), [...(all.get(matterOf(r)) ?? []), r]), new Map<string, Reply[]>()).values()];
/** 「您回「写」以后：」说的是回了会怎样，不是又一处要他回的 */
const ONCE = /^(?:之?后|以后|就|，?我(?:就|再|才))/;
/** 前面只写着什么情形下回它，没说是哪一件：「同意就回」「不急就回」「先放着：回」 */
const THIN = /^(?:[\s，,、：:。；;（(—-]|\d{1,2}[.、)）]|如果|要是|若|否则|不然|或者?|那么?|就|都|也|还是?|你|您|我|觉得|认为|同意|认可|照办|意见|问题|清楚|放心|不|没有?|行|好|要|急|用|做|办|改|了|想|可以|先|再|放一?放|放着|等一?等|缓一?缓|看一?看|的话?|请|直接|只[要用需]|回复?|[一两]?[句声个字])*$/;
const thinly = (ask: string): boolean => { const n = ask.search(REPLY); return n >= 0 && THIN.test(bare(ask.slice(0, n))); };
/** 只问选哪个、行不行，没说是哪一件的：「选哪种？」「你定哪一个？」「这样可以吗？」 */
const VAGUE = /^(?:[你您我请那这就要想先都也看选挑定用走按做办改来行好不吗呢吧么了的，,、：:。.？?！!\s]|帮|觉得|决定|确认|拍板|同意|可以|怎么|还是|一下|哪|[一二两三几]|[种个家样边款份条件])*$/;
const mute = (ask: string): boolean => thinly(ask) || VAGUE.test(bare(ask));
/** 题头：只说有几件等他，问的是什么写在下面，括号里补的话不算。写着两件以上的，下面一条就是一件 */
const ASIDES = /（[^（）]*）|\([^()]*\)/g, ITS_OWN = new RegExp(`${HIM}[^：:]*[：:]\\s*\\S`), isHead = (line: string): boolean => /[：:]$|^[^。！!？?；;，,]+$/.test(line.replace(ASIDES, '').trim()), COUNTED = /[二两三四五六七八九十\d] ?[件条项处张份样题问个句]/;
type Rows = ReturnType<typeof rowsOf>;
/** 前后还写着别的话的题头：「都过了一遍，还有三件要你定，都附了建议：」「有两件请你办：」「那几件还在等你，最要紧的两件：」。
 *  写着几件、下面就跟着一串的才算：没写几件的，多半说的是别处在等。「要你知道的两件」「等你的三处，都改了」不是在等 */
const FEW = '(?<![哪第每任某同])(?:[一二两三四五六七八九十]|\\d+) ?[件条项处张]', CALL = `(?:(?:等|待)${HIM}(?=的|了|[，,：:]|$)|(?:等|待|需要|需|要|请|得)${HIM}(?:各|分别)?${SOFT}(?:${DO}|来|去|办|点|动手|说一?句))`;
const CALLS = new RegExp(`(?:${FEW}[^。！!？?；;：:]{0,24}?${CALL}|${CALL}[^。！!？?；;：:]{0,24}?${FEW})[^。！!？?；;：:]*[：:]$`);
function calls({ lines, under }: Rows, at: number): string {
  if (under[at + 1] !== at && ![1, 2].some((k) => /^1[.、)）]/.test(lines[at + k] ?? ''))) return '';
  const said = bare(sentences(lines[at]).pop() ?? '').replace(NONE, '').trim(), [found = ''] = CALLS.exec(said) ?? [];
  return LATER.test(said.replace(/有(?= ?[一二两三四五六七八九十\d])/g, '')) || SETTLED.test(found) ? '' : found;
}
/** 这一行是题头的，它说等他的那半句；不是的是空的 */
const heading = (rows: Rows, at: number): string => { const line = rows.lines[at] ?? ''; return isHead(line) && (titled(line) || LIST.test(bare(line))) ? bare(line) : calls(rows, at); };
/** 几种里选一种：下面几条是几个回法，不是几件事 */
const CHOICE = /[二三四]选一|选(?:其中)?(?:一|哪)[个种样条项]?|[哪一]种/;
/** 这一行列在一句问话下面，自己没另问别的：它说的就是上面那一句。从问的那句起；「还在等你定的一件」自成一行的，问的是它下面那行。没有的是空的。thin：它自己没说是哪一件 */
function headOver(rows: Rows, at: number, said = rows.lines[at], thin = false): string {
  const { lines, under } = rows, head = under[at], line = lines[head], over = lines[head - 1] ?? '';
  if (head === at || sentences(said).some(firm)) return '';
  if (CHOICE.test(bare(line)) && asks(bare(line))) return line;
  // 下面的几条各是一件；只有一件的，几条说的都是它，说的是什么写在第一条
  if (heading(rows, head)) return thin && at > head + 1 && !COUNTED.test(bare(line)) ? joined(line, lines[head + 1]) : '';
  const all = sentences(line), n = all.findIndex(firm);
  return n >= 0 ? all.slice(n).join('').trim() : titled(over) ? joined(over, line) : '';
}
/** 写着回哪几个字的几处：在第几行、第几句。回了会怎样的，前后已经写过回那几个字的不另算。
 *  接着上一处、只换个情形说的（「不急就回「先不停」」），答的还是上一处那件；同一句里各说各的，是几件，各引自己那半句 */
function toldIn(rows: Rows): (Reply & { at: number; n: number })[] {
  const spots = rows.lines.flatMap((line, at) => { const told = [...line.matchAll(REPLY)], all = told.length ? sentences(line) : []; return told.flatMap(({ 0: found, 1: words, 2: more, index }) => {
    const open = index + found.indexOf(words) - 1; let n = 0, from = 0;
    for (; n < all.length - 1 && from + all[n].length <= open; n++) from += all[n].length;
    const texts = [words, ...[...more.matchAll(/[「“"]([^」”"]{1,16})[」”"]/g)].map(([, other]) => other)].map((text) => text.trim());
    return OTHERS.test((all[n] ?? '').trim()) ? [] : [{ line, all, at, n, from, open, end: index + found.length, texts, or: /或|还是/.test(more.replace(/[「“"][^」”"]{1,16}[」”"]/g, '')), once: ONCE.test(line.slice(index + found.length)) }];
  }); }).filter((s, _, all) => !s.once || !s.texts.every((text) => all.some((x) => !x.once && x.texts.includes(text))));
  const beside = (a?: typeof spots[number], b?: typeof spots[number]) => !!a && !!b && a.at === b.at && a.n === b.n;
  const cuts = spots.map((s, i) => (beside(spots[i - 1], s) ? spots[i - 1].end : s.from)), thin = spots.map((s, i) => THIN.test(bare(s.line.slice(cuts[i], s.open))));
  const goesOn = spots.map((s, i) => { const was = spots[i - 1]; return !!was && ((thin[i] && (s.at === was.at ? s.n - was.n <= 1 : s.at === was.at + 1 && !s.n)) || (beside(was, s) && /[？?]\s*$/.test(s.n ? s.all[s.n - 1] : rows.lines[s.at - 1] ?? '') && !SEVERAL.test(bare(s.line)))); });
  const says: string[] = [];
  spots.forEach((s, i) => {
    const alone = !(beside(spots[i - 1], s) && !goesOn[i]) && !(beside(s, spots[i + 1]) && !goesOn[i + 1]), own = alone ? s.all.slice(Math.max(0, s.n - 1), s.n + 1).join('') : s.line.slice(cuts[i], s.end).replace(/^[\s，,、；;]+/, '');
    const all = goesOn[i] ? says[i - 1] : headOver(rows, s.at, s.line, thin[i]) || own.trim() || s.line;
    says.push(all.length > 121 ? `${all.slice(0, 120)}…` : all);
  });
  return spots.flatMap(({ at, n, texts, or }, i) => texts.map((text) => ({ at, n, text, says: says[i], ...(or || says.some((x, k) => k !== i && x === says[i]) ? { or: true as const } : {}) })));
}
/** 题头写着几件 */
const countsIn = (head: string): number[] => [...head.matchAll(new RegExp(FEW, 'g'))].map(([some]) => { const n = '一二三四五六七八九十'.indexOf(some[0].replace('两', '二')); return n < 0 ? parseInt(some, 10) : n + 1; });
/** 接着上面那一件说的几行：「建议：」「理由：」「你点头后：」 */
const MORE = /^(?:我的?)?(?:建议|推荐|倾向|理由|原因|依据|最晚|[你您]?(?:点头|同意)(?:以|之)?后)/;
/** 等他的几件列在题头下面，编着号，或者带着横杠：题头在第几行，每件是哪几行。编着号的，下面带横杠的几条归它。
 *  号里又套着号的、和题头写的件数对不上的说不准，标成 mixed。题头写着只有一件的、冒号后面自己就写着那件事的（「要你定：旧锁要不要换」），列着的是它的几步、几种办法，不是几件 */
function listsIn(rows: Rows): { head: number; items: number[][]; mixed: boolean }[] {
  const { lines, under } = rows, no = (at: number) => Number(/^(\d{1,2})[.、)）]/.exec(lines[at])?.[1] ?? 0);
  const asList = (head: number, items: number[][], mixed: boolean) => {
    const said = heading(rows, head).replace(ASIDES, ''), counts = countsIn(said), one = counts.length ? counts.every((n) => n === 1) : ITS_OWN.test(said);
    if ((items.length < 2 && !mixed) || one || CHOICE.test(said) || WHICH.test(said)) return [];
    return [{ head, items, mixed: mixed || (counts.length > 0 && !counts.includes(items.length)) }];
  };
  return lines.flatMap((_, first) => {
    const items = [[first]]; let loose: number[] = [], mixed = false;
    if (under[first] === first - 1 && !no(first - 1) && heading(rows, first - 1)) {
      for (let at = first + 1; under[at] === first - 1; at++) if (MORE.test(lines[at])) items[items.length - 1].push(at); else items.push([at]);
      return asList(first - 1, items, false);
    }
    const head = no(first) === 1 ? [first - 1, first - 2].find((at) => at >= 0 && !no(at) && heading(rows, at)) : undefined;
    if (head === undefined) return [];
    for (let at = first + 1; at < lines.length; at++) {
      const last = items[items.length - 1];
      if (no(at) === items.length + 1) { last.push(...loose); loose = []; items.push([at]); }
      else if (no(at)) { mixed = !loose.length; break; }
      else if (!loose.length && (last.includes(under[at]) || MORE.test(lines[at]))) last.push(at);
      else loose.push(at);
    }
    return asList(head, items, mixed);
  });
}
/** 几件各有各的回答：写明了回哪几个字的照它写的，要他动手的是「我弄好了」，写着建议的是「按你推荐的做」。有一件说不清怎么回的，一个都不给 */
function eachOf(rows: Rows, { head, items, mixed }: ReturnType<typeof listsIn>[number], told: ReturnType<typeof toldIn>, open: readonly { at: number }[]): Reply[] {
  const { lines } = rows, within = (at: number) => at === head || items.some((some) => some.includes(at));
  if (mixed || items.length > 6 || !open.every(({ at }) => within(at)) || !told.every(({ at, says }) => within(at) || ALL.test(says!))) return [];
  const all = items.map((some): Reply[] => {
    const [at] = some, line = lines[at], near = some.map((row) => lines[row]), mine = told.filter((t) => some.includes(t.at)), says = line.length > 121 ? `${line.slice(0, 120)}…` : line;
    if (mine.length) return mine.map(({ at: _, n, ...one }) => one);
    if (open.some((o) => o.at !== at && some.includes(o.at))) return [];
    return byHand(sentences(line).filter((s, n) => !n || firm(s)), near, near, heading(rows, head)) ? [{ text: DONE, says }] : near.some((row) => ADVISED.test(row)) ? [{ text: AS_ADVISED, says }] : [];
  });
  return all.every((one) => one.length) ? all.flat() : [];
}
/** 能直接点的几个回答：它写明了回哪几个字的，照它写的；没写、可是旁边就写着它的建议的，给一句「按你推荐的做」，要他动手的给「我弄好了」。
 *  同一段里还问着别的、没写怎么回的，一个都不给：点了这一句，它就算有人回过了，另一件不会再提。own：问的那句在第几行，连着的小标题、下面一行也算 */
function repliesIn(rows: Rows, own: readonly number[], ask: string, him: (line: string) => boolean): Reply[] {
  const { lines, under } = rows;
  const told = toldIn(rows), several = lines.some((line) => SEVERAL.test(bare(line).replace(ASIDES, '')));
  const open = lines.flatMap((line, at) => (him(line) ? sentences(line).flatMap((s, n) => (firm(s) ? [{ at, n }] : [])) : []));
  if (told.length) {
    /** 一个回答管它同一行前面问的；自己那行没在问的，管上一行，写在问句下面那几条里的管那一句。「等你定：」这样的题头，问的就是下面那行：那行没写怎么回、后面一条才写的，答的是另一件；只有一件的，几条说的都是它。「以上都…」管前面所有的 */
    const only = (at: number) => (heading(rows, at) ? joined(lines[at], lines[at + 1] ?? '') : joined(lines[under[at]], lines[at])).slice(0, 120);
    const met = ({ at, n }: { at: number; n: number }) => told.some((t) => (t.at === at ? t.n >= n : t.at > at && (ALL.test(t.says!) || t.says!.startsWith(only(at)))) || (t.at > at && (t.at === at + 1 || (under[t.at] === at && !heading(rows, at))) && !open.some((o) => o.at === t.at) && !(ITEM.test(lines[at]) && ITEM.test(lines[t.at]))))
      || (/[：:]$/.test(lines[at]) && [...told, ...open].some((x) => x.at === at + 1));
    // 两处写着回同样的字，说不清答的是哪一处；好几件只有一个回答的，不让他一下答了全部；一句管着前面几件、前面又各有各的回答的，两样只能选一样，也不给
    const clear = new Set(told.map((t) => t.text)).size === told.length && told.length <= 4 && (told.length > 1 || !(several || ALL.test(told[0].says!))) && !(mattersIn(told).length > 1 && told.some((t, i) => ALL.test(t.says!) && (i > 0 || told.some((x) => SOME_OF.test(x.says!)))));
    if (clear && open.every(met)) return told.map(({ at, n, ...one }) => one);
  }
  const list = listsIn(rows).find(({ head, items }) => own.some((at) => at === head || items.some((some) => some.includes(at))));
  if (list) return eachOf(rows, list, told, open);
  if (told.length) return [];
  const [from = 0] = own, near = lines.slice(WHICH.test(bare(ask)) ? from : Math.max(0, from - 8), from + 4);
  if (several || !open.every(({ at }) => own.includes(at))) return [];
  return byHand(sentences(ask).filter((s, n) => !n || firm(s)), near, lines.slice(from, from + 4)) ? [{ text: DONE }] : near.some((line) => ADVISED.test(line)) ? [{ text: AS_ADVISED }] : [];
}

/** 它自己记着等他定的一件，整段就是在问这一件：能直接点的几个回答 */
export function repliesTo(what: string): Reply[] {
  const rows = rowsOf(what);
  return repliesIn(rows, rows.lines.map((_, at) => at), what, () => true);
}

/** 它在问他的。ask：问的那句（小标题连着下面一行）；about：那句太短、单看不懂的，它前面说的是什么；replies：能直接点的几个回答，没有的不写。
 *  kind：没写的是明明白白问了一件；list 是它把等他的几件列全了；aside 是说别的时顺带一提（「你点头后我再动」） */
export interface Ask { ask: string; about?: string; replies?: readonly Reply[]; kind?: 'list' | 'aside' }
const kindOf = (ask: string): Pick<Ask, 'kind'> => { const said = bare(ask); return LIST.test(said) ? { kind: 'list' } : sentences(ask).some(firm) || CLEAR.test(said) || toldIn(rowsOf(ask)).length ? {} : { kind: 'aside' }; };
/** 它在问的那一处，没在问的没有。明白在问的先于顺带一提的，一样的取最后说的。
 *  byAgent：这一轮是别的智能体叫它做的，话里的「你」是那个智能体，写明属主的才算 */
export function askIn(text: string, byAgent = false): Ask | undefined {
  const rows = rowsOf(text), { lines, under } = rows, him = (s: string) => !byAgent || OWNER.test(s);
  // 题头连着下面一行；下面写着「无」的，是没有要他定的
  const from = (n: number, said: string) => (!/[：:]$|^.{0,24}[^。！!？?；;，,」”"]$/.test(said) || !lines[n + 1] ? said : EMPTY.test(lines[n + 1]) ? '' : joined(said, lines[n + 1]));
  /** 小标题带着的下一行、问的那句上面的小标题，都是同一件 */
  const ready = (n: number, ask: string, said: string, up = '') => {
    const replies = repliesIn(rows, [...(up ? [under[n]] : []), n, ...(ask === said ? [] : [n + 1]), ...(/[：:]$/.test(lines[n - 1] ?? '') ? [n - 1] : [])], up || ask, him);
    return replies.length ? { replies } : {};
  };
  // 先看最后几行；没有的，写明了回哪几个字就办的，隔得再远也算
  const last = lines.map((_, n) => [n, sentences(lines[n]).findIndex((s) => asks(bare(s)) && him(s))]).slice(-LAST), told = toldIn(rows).filter(({ at }) => him(lines[at])).map(({ at, n }) => [at, n]);
  let aside: Ask | undefined;
  for (const [n, first] of [...last.reverse(), ...told.reverse()]) {
    const parts = sentences(lines[n]);
    const said = parts.slice(first).join('').trim(), line = first < 0 ? '' : from(n, said);
    if (!line) continue;
    // 列在问句下面的，问的就是上面那一句
    const up = him(lines[under[n]]) ? headOver(rows, n, said) : '', ask = up || line;
    const about = (ask.match(/[\p{L}\p{N}]/gu) ?? []).length > SHORT && !thinly(ask) ? '' : before((up ? lines.slice(0, under[n]) : [...lines.slice(0, n), parts.slice(0, first).join('').trim()]).filter(Boolean));
    const found: Ask = { ask, ...(about ? { about } : {}), ...ready(n, line, said, up), ...kindOf(ask) };
    if (found.kind !== 'aside') return found;
    if (!aside || THEN.test(bare(aside.ask))) aside = found;
  }
  for (let n = lines.length - 1; n >= 0; n--) {
    const said = titled(lines[n]) ? lines[n] : calls(rows, n) && sentences(lines[n]).pop()!.trim(), ask = said && him(lines[n]) ? from(n, said) : '';
    if (ask) return { ask, ...ready(n, ask, said), ...(LIST.test(bare(said)) ? { kind: 'list' } : {}) };
  }
  return aside;
}
export const askOf = (text: string, byAgent = false): string | undefined => askIn(text, byAgent)?.ask;

/** 「还等你一句：」「等你定：」这样的开头，说的是在等他，不是那件事：比两句话像不像的时候去掉 */
const LEAD = new RegExp(`^(?:还|就|只|先|再|也|另外|最后|有|是|等|需?要|请|想|问|麻烦|剩|差)*${HIM}(?:本人|来|再|先)*(?:定|回|答|看|说|选|批|点头|拍板|确认|给)?(?:一[句件声下个][话事]?)?的?[是有]?[：:]`);
const plainly = (text: string): string => text.replace(/[*`\s]+/g, '').replace(LEAD, '').toLowerCase();
/** 两段话有多少一样：一样的两字词有几个，占短的那段几成 */
const pairs = (text: string): Set<string> => { const s = plainly(text).replace(/[^\p{L}\p{N}]+/gu, ''); return new Set(Array.from({ length: Math.max(0, s.length - 1) }, (_, i) => s.slice(i, i + 2))); };
function alike(a: string, b: string): { n: number; share: number } {
  const [x, y] = [pairs(a), pairs(b)], n = [...x].filter((g) => y.has(g)).length;
  return { n, share: n / Math.max(1, Math.min(x.size, y.size)) };
}
/** 写着是哪一个的：三号、第 4 批、#12、PO-31。两边都写着、没有一个对得上的，说的是两件事：三号泵停不停、四号泵停不停 */
const idsOf = (text: string): string[] => (text.match(/[\d一二两三四五六七八九十百]+ ?[号批]|#\d+|[A-Za-z]{1,8}-?\d+/g) ?? []).map((id) => id.replace(/[\s-]/g, '').toLowerCase());
const apart = (a: string, b: string): boolean => { const [x, y] = [idsOf(a), idsOf(b)]; return !!x.length && !!y.length && !x.some((id) => y.includes(id)); };
/** 短的问话换一两个字就是另一件：「备件柜的锁要不要换」「备件柜的灯要不要修」。只看问号前面写的是什么东西、怎么办（「要不要」这样的话、日子和件数不算）：两边都有对方没有的，就是两件 */
const wordsOf = (text: string): Set<string> => new Set(plainly(text).split(/[？?]/)[0].replace(/[^\p{L}]|[的了吗呢吧把那这个些是否要不行可以能好就再先都也还和与或在给对你您我它们请]/gu, ''));
const differ = (a: string, b: string): boolean => { const [x, y] = [wordsOf(a), wordsOf(b)]; return [...x].some((c) => !y.has(c)) && [...y].some((c) => !x.has(c)); };
/** 两次问的是同一件：换了说法的，一样的词够多就算 */
export const same = (a: string, b: string): boolean => { const { n, share } = alike(a, b); return !apart(a, b) && (n >= 10 ? share >= .4 : share >= .6 && !differ(a, b)); };
/** 单看说不出是哪一件的：只写着选哪种、行不行的，短到只有「停不停？」的 */
/** 二选一的、要写进哪里、要发出去、要花钱、要他定的：不只是问要不要接着做 */
const WEIGHTY = /还是|或者|写(?:进|入|到|回|库)|[进入]系统|发(?:给|出|布|送|版)|付|买|钱|费用|采购|下单|删|撤|停掉|换掉|合并|合入|上线|部署|重启|登录|授权|账号|密码|对外|批准|审批|点头|确认|定(?:一|哪|下)|选哪/;
/** 问的只是要不要接着做：「要我继续找下一个吗？」「接着往下做，可以吗？」。拿不准的不算：多摆一件，不漏一件 */
export function asksToGoOn({ ask, about = '', kind }: Pick<Ask, 'ask' | 'about' | 'kind'>): boolean {
  const said = bare(ask).replace(/[*_`]/g, '').trim();
  return kind !== 'list' && said.length <= 40 && /^[^。！!？?；;：:]*(?:继续|接着|往下)[^。！!？?；;：:]{0,20}(?:吗|么|吧|不要|行不行|好不好|可不可以)?[？?]$/.test(said) && !WEIGHTY.test(said) && !WEIGHTY.test(bare(about));
}
const unclear = (ask: string): boolean => mute(ask) || pairs(ask).size < 4;
/** 另外记着的一件，是不是就是它问的这一句。自己说得清的单比它；太短的、只写着什么情形回什么的，连着它前面说的一起比，它自己也得沾上边：「三号泵停过了。备件订哪家？」问的不是三号泵 */
export const isIt = ({ ask, about }: Pick<Ask, 'ask' | 'about'>, what: string): boolean => (same(ask, what) && !(about && unclear(ask)))
  || (!!about && (mute(ask) ? isAbout(about, what) : alike(ask, what).share >= .4 && same(`${about} ${ask}`, what)));
/** 写着的号，另加三位以上的数：「3105 台」。日期、钟点、小数里的不算 */
const numbersOf = (text: string): string[] => [...idsOf(text), ...(text.match(/(?<![\d.,:：/-])\d{3,}(?![\d.,:：/-])/g) ?? [])];
/** 写着这一天没有：「12-30」「12 月 30 日」 */
const onDay = (text: string, at: number): boolean => { const d = new Date(at); return [...text.matchAll(/(?<!\d)(\d{1,2}) ?[-/月] ?(\d{1,2})(?!\d)/g)].some(([, m, day]) => +m === d.getMonth() + 1 && +day === d.getDate()); };
/** 列着的一件说的是什么事：「同意就回「删」」这样只教他怎么回的一句不算 */
const pointOf = (says: string): string => sentences(says).filter((s) => !thinly(s)).join('');
/** 列着的几件（says）里，哪几件另外有自己的一张（named：写的是什么、到几时为止）。一张一张找：说的就是它的；一件都不像的，写着同一个号、又同一天到期，只有一件这样的才算——同一个台上两件事都今天到期，说不准是哪一件 */
export const haveOwn = (says: Iterable<string>, named: readonly { what: string; until?: number }[]): Set<string> => new Set(named.flatMap(({ what, until }) => {
  const each = [...new Set(says)], like = each.filter((s) => isIt({ ask: pointOf(s) }, what)), ids = numbersOf(what);
  const due = like.length || !until ? [] : each.filter((s) => onDay(s, until) && numbersOf(s).some((id) => ids.includes(id)));
  return due.length === 1 ? due : like;
}));
/** 前后两次问的是不是同一件。单看说不出是哪一件的，连着它前面说的那句一起比 */
export const sameAsk = (a: Pick<Ask, 'ask' | 'about'>, b: Pick<Ask, 'ask' | 'about'>): boolean => {
  const says = ({ ask, about }: Pick<Ask, 'ask' | 'about'>) => (about && unclear(ask) ? `${about} ${ask}` : ask);
  return same(says(a), says(b));
};
/** 这一行说的是不是问他的那一件：四成以上的词一样，至少四个 */
export const isAbout = (ask: string, line: string): boolean => { const { n, share } = alike(ask.slice(0, 160), line); return n >= 4 && share >= .4 && !apart(ask, line); };

/** 它自己收回一件：「上条要你定的那件不用定了」「照你选的保留重置」「你选了保留，这件就结了」「这件我替你定了」 */
const BACK = new RegExp(`不用(?:${HIM})?(?:本人|再|来|去)*(?:定|管|点|回|答|做|选|批|动手)了|(?:照|按)${HIM}(?:刚才|昨晚|今早|后来)?(?:选|定|说|回|批|点)的|${HIM}(?:已经?|刚才?|昨晚|今早|都|也)*(?:选|定|回|答|点头|同意|批|拍板)了|替${HIM}(?:定|同意|批|答)了|(?:这|那)件(?:事)?(?:就|算|也)*(?:结|办完|了结)了|(?:建议|这件|那件)[^。；;，,]{0,6}收回`);
/** 说的是万一、以后的，不算 */
const UNLESS = new RegExp(`(?:如果|要是|若|万一|等|能|只要)[^。；;，,]{0,16}(?:不用|${HIM})|${HIM}(?:定|选|点头|同意|批|回|答)了(?:以后|之后|再|就|才|后|，?我)`);
/** 平常话里说的是哪一问：「重启那一问撤回，已办完」「4 个旧柜子那一问已定」。前面写的就是那一件 */
const THAT = /(?:这|那|上)(?:一|个)?[问件条项题](?:事情?)?/, GONE = new RegExp(`${THAT.source}[^。；;，,？?]{0,6}(?<![不没未别])(?:撤回|撤掉|收回|撤了|已经?[定办][完好了]?(?![在成])|[办问]完了|有结果了)`);
const gone = (s: string): boolean => (BACK.test(s) && !UNLESS.test(s)) || (GONE.test(s) && !/[？?]|(?:如果|要是|若|万一|等|能|只要|还没|要不要)[^。；;，,]{0,24}[问件条项题]/.test(s));
export const takesBack = (text: string): string[] => linesOf(text).filter((line) => sentences(bare(line)).some(gone));
/** 收回的是等着的哪几件。写的像那一件的，就是它；只写了「某某那一问」的，那几个字只在一件里有才算。对不上、两件都像的，一件都不收：别把真在等的收没了 */
export function backFrom<T extends Pick<Ask, 'ask' | 'about'>>(text: string, open: readonly T[]): readonly T[] {
  const has = (a: T, topic: string): boolean => {
    const all = `${a.about ?? ''} ${a.ask}`, { n, share } = alike(topic, all), of = (t: string): string[] => t.match(/\d+/g) ?? [];
    return n >= 2 && n / Math.max(1, pairs(topic).size) >= .6 && share >= .6 && !apart(topic, all) && of(topic).every((d) => of(all).includes(d));
  };
  return takesBack(text).flatMap((line) => {
    const like = open.filter((a) => isAbout(a.ask, line));
    if (like.length) return like;
    const [, topic = ''] = new RegExp(`^(.{2,40}?)(?:的|是)?${THAT.source}`).exec(line) ?? [], named = topic ? open.filter((a) => has(a, topic)) : [];
    return named.length === 1 ? named : [];
  });
}
/** 别的会话替他答了：「代定」「你问的二选一我定」「你标等你定的两件，照你的推荐办」「这一条已经定了，不用再等属主」「属主已经批了」。请它替属主定的，是在问，不算 */
const FOR_HIM = /(?<![不别没未能请你您])(?:代定|替(?:属主|他)(?:定|答|批|回))|[你您][^。；;\n]{0,30}(?:问|标|提|列)[^。；;\n]{0,30}(?:我来?定|我接)|[照按](?:你的?)?(?:建议|推荐)|不用再?(?:去|来)?(?:等|问|找)属主|(?:这|那)一?[件条项]事?(?:已经?定了|不用再?等)|属主[^。；;，,\n]{0,16}(?:批|定|同意|点头|答|回)[了过]/;
/** 还要等属主点头、说的是万一的，还没有谁答：「等属主同意了再停」「属主点头以后照你的建议办」。「不用再问属主」的不算在内 */
const PENDING = /(?:等|待|需要?|要|须|得|请|问|看)(?:由|经)?属主|(?:如果|要是|若|万一|只要)[^。；;，,]{0,10}属主|属主(?:本人)?(?:要是|如果|若|还没|没|未)|属主[^。；;，,]{0,6}(?:定|选|点头|同意|批|回|答)[了过]?(?:以?后|之后|再|才|就)/;
export const forHim = (text: string): boolean => linesOf(text).flatMap((line) => sentences(bare(line))).some((s) => FOR_HIM.test(s) && !PENDING.test(s.replace(/(?:不用|无需|不必|别)再?(?:去|来)?(?:等|问|找|请)属主/g, '')));

const UNIT = '(?:行|组|条|处|项|张|件|个)', SOME = `[1-9][\\d,]* ?${UNIT}`, WRITES = '更新|写入|写进|改动|变更|修正|刷新|重写', CHANGES = '改动|变化|变更|更新|新增|差异';
/** 写明这次没有变化。零后面还有小数的不是零 */
const SAME = new RegExp([
  `无(?:任何|新)?(?:${CHANGES}|变动|修改|进展|快照)`, `没有(?:任何|新的?)?(?:${CHANGES}|变动|修改|进展)`,
  `(?:^|[^\\d.])0 ?${UNIT}?(?:${CHANGES}|差|改)`, `(?:${CHANGES}|差额?|写入(?:行数)?)(?:为|是|[=＝：:])? ?0(?!\\.?\\d) ?${UNIT}?`,
  '未到齐', '(?:仍|都|均|全部)未到', '全同', '(?<!不)全对', '一分未变', '保持原状', '无需(?:重复)?写入', '未超[^。\\n]{0,8}静默',
].join('|'));
/** 写着改了几行、写进几行的，变了：只说「没有新增」，原有的那些可能改过 */
const WROTE = new RegExp(`(?:${WRITES}|改了|upsert)[^\\d。；\\n]{0,8}${SOME}|(?<![\\d.,-])${SOME}[^\\d。；\\n]{0,16}(?:${WRITES})`, 'i');
/** 出了事。有一样就当他该知道，宁可多摆一张 */
const WRONG = /失败|报错|出错|异常|超时|告警|卡在|卡住|没拿到|没取到|未取[得到]|不完整|缺项|部分成功|(?:未|没)(?:全|通)?过(?!期|多久|几)|还不能|停在|[采取找]不到|连不上|冲突|中断|被拒|拦[截下住了]|被[^。\n]{0,4}拦|过期|失效|对不上|不一致|不满足|不合规|不可用|落后|阻塞|缺口|未齐|未生成|跳过|停[写更项]|丢了|漏了|负数|赔偿|高水位|ok ?[=:] ?false|(?<![\w.,+])(?:40[13]|50[0234])(?![\w.,+]*\w| ?(?:行|组|条|处|项|张|件|个|款|元|家|单))|⚠/;
/** 说的不是出了事的几个字，先去掉再找：写明没有的，和「异常回退」这样的名目。只认这几种写法，中间夹着别的字的（「没有处理的异常」「无法连接异常的那台」）是真的出了事 */
const FINE = /异常(?:回退|处理|捕获|值)|[没未不]过期|(?:无|没有|未见|未发现|零)(?:任何|新的?)?(?:状态|数据|写入|主键)?(?:异常|冲突|失败|报错|告警|缺口|缺陷)|(?:^|[^\d.])0 ?(?:行|组|条|处|项|张|件|个|次)?(?:异常|冲突|失败|报错|告警|缺口)/g;
/** 开头那几句。结论都写在最前面 */
const headOf = (text: string, lines?: number): string => linesOf(text).slice(0, lines).join('\n').slice(0, lines ? 240 : 400).replace(FINE, '');
/** 说的就是出了事：头两行里写着。后面顺带提到的不算 */
export const troubled = (text: string): boolean => WRONG.test(headOf(text, 2));

/** 没有要他看的几种收尾：回别的智能体的、定时说一声没有变化的、只应了一声的 */
export type Quiet = 'relay' | 'same' | 'ack';
/** 只应了一声，别的什么都没说 */
const ACK = /^(?:(?:收到|已收到|好的|明白|了解|知道了)[，。！!. ]*)*(?:(?:走查|核对|检查|复核)?(?:正常|无误|没问题)[，。！!. ]*)?(?:可以收掉|到此为止)?[。！!.]*$/;
/** 自己写着在一轮一轮地查 */
const ROUNDS = /Round ?\d|巡检|日核|日更|守卫|自检|点检/i;
/** 没有要他看的是哪一种；有的、说不准的都没有，照旧摆出来。在问他的、开头写着出了事的都不算；别的智能体叫它做的，结果归叫它的那个管，问到属主才算。
 *  by：这一轮是谁叫它做的，这一段里没见到的不写。far：别的电脑报来的，只有它最后一句，说不出是谁叫的，要开头自己写着在巡检才算 */
export function quietOf(text: string, by?: 'person' | 'deputy' | 'agent' | 'plan', far = false): Quiet | undefined {
  if (!text.trim()) return undefined;
  // 只回了一个「·」这样的记号、一个字没写的，不管谁叫的，都是没有新的要说
  if (!/[\p{L}\p{N}]/u.test(text)) return 'ack';
  const relay = by === 'agent' || by === 'deputy';
  if (askOf(text, relay)) return undefined;
  if (relay) return 'relay';
  const head = headOf(text), lines = linesOf(text), all = lines.join(' ');
  if (WRONG.test(head)) return undefined;
  if (all.length <= 24 && ACK.test(all)) return 'ack';
  return (by === 'plan' || (far && ROUNDS.test(lines[0].slice(0, 40)))) && SAME.test(head) && !WROTE.test(head) ? 'same' : undefined;
}

// —— 他怎么答的 ——

/** 只写字：标题号、加粗、代码、链接、表格这些写法去掉 */
export const plain = (text: string): string => text
  .replace(/^[\s|:-]+$/gm, ' ')
  .replace(/^\s*(?:#{1,6}|[>*+-])\s+/gm, '')
  .replace(LINK, '$1')
  .replace(/```\w*|\*\*|`/g, '')
  .replace(/[\s|]+/g, ' ').trim();
/** 引一句原话放进「」里：原话里自己的引号换成里层的 */
export const inner = (text: string): string => plain(text).replace(/[「」]/g, (c) => (c === '「' ? '『' : '』'));
/** 点了现成的回答，答的是哪一件：引它写着的那句，长的只引开头。发的时候照它写（todo-view.ts 的 replyText），认的时候照它比（下面的 stillOpen） */
export const quoteOf = (text: string): string => { const what = inner(text); return what.length > 40 ? `${what.slice(0, 40)}…` : what; };

/** 挂着的一件。part：写着好几件的，他回过其中几件，这是剩下的 */
export interface Asked extends Pick<Ask, 'ask' | 'about' | 'replies'> { part?: true }
/** 一段里写着好几件怎么回的，去掉回过的几件（keeps 为否的），还剩哪几件。都回过了的，没有了 */
export function partLeft<T extends Asked>(a: T, keeps: (r: Reply) => boolean): T | undefined {
  const all = a.replies ?? [], rest = all.filter(keeps);
  if (rest.length === all.length) return a;
  return rest.length ? { ...a, about: undefined, part: true, replies: rest, ask: [...new Set(rest.map((r) => r.says))].join(' ') } : undefined;
}

/** 他点的回答，一行答一件：「问的那句」：回的话（todo-view.ts 的 replyText）。不是这样写的，是他自己说的话 */
const QUOTED = /^「([^」]+)」：(\S.*)$/;
export const quotedIn = (text: string): (readonly [quote: string, words: string])[] | null => {
  const all = text.trim().split('\n').flatMap((line) => { const found = QUOTED.exec(line.trim()); return found ? [[found[1], found[2].trim()] as const] : []; });
  return all.length && all.length === text.trim().split('\n').length ? all : null;
};
/** 他说了这一句，还剩哪几件没答：自己说的，那以前的都算答过了；点的回答只答它引着的那一件，那一段里写着的别的几件还留着 */
export function stillOpen<T extends Asked>(open: readonly T[], text: string): readonly T[] {
  const all = quotedIn(text), from = (a: T, is: (said: string) => boolean) => (a.replies ?? []).filter((r) => !!r.says && is(r.says));
  if (answersNothing(text)) return open;
  if (!all) return [];
  return all.reduce<readonly T[]>((left, [quote, words]) => {
    const is = [(s: string) => quoteOf(s) === quote, (s: string) => same(quoteOf(s), quote)].find((like) => left.some((a) => like(a.ask) || from(a, like).length));
    return is ? left.flatMap((a) => {
      const mine = from(a, is);
      if (!mine.length) return is(a.ask) ? [] : a;
      // 引的那一句里写着两件的，看回的是哪几个字
      const said = mine.filter((r) => r.text === words), gone = new Set((said.length ? said : mine).map(matterOf));
      return partLeft(a, (r) => !gone.has(matterOf(r))) ?? [];
    }) : left;
  }, open);
}
/** 顺带提一句的摆这么久，明明白白问的摆两周：再旧的多半已经过去了 */
export const stays = ({ kind }: Pick<Ask, 'kind'>): number => (kind === 'aside' ? 60 : 14 * 24) * 3_600_000;
