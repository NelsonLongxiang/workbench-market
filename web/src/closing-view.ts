/**
 * 一个会话停下来，它收尾说的那几句是哪一种：在等人回话（问的是哪一句），还是没有要他看的（回别的智能体的、定时说一声没有变化的、只应了一声的）。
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
/** 不是在等：你现在不用做什么、按你确认的、上次请你的、打不开再告诉我 */
const SETTLED = new RegExp(`${HIM}(?:现在|目前|暂时|眼下|这次|这边|先|都|就)*(?:不用|无需|不必|不需要)再?(?:做|管|动|操作|处理|回)|(?:按|照|经|据|因为|已|替)${HIM}|(?:上次|之前|此前|已经|刚才)请|(?:如|若|万一|要是|有问题|不对|打不开|不行)[^。；]*(?:告诉|说一声)`);
/** 说的正是不用他：「不用你定」「无需等待属主决定」「现在没有要你定的事」「没有别的等你拍板」「等你定的：无」。这几个字先去掉再看，同一句里另有在问他的照样认得出 */
const WANT = `(?:需要|需|须|等|待|由|要|让)${HIM}`, NIL = '(?:这会儿|现在|目前|眼下|暂时|仍|都|还|已经?)*(?:没有|[暂尚]?无|0 ?[件条项个])(?:了|呢)?(?=$|[\\s。！!；;，,、（(])';
const NONE = new RegExp([
  `(?:不|无|没|未|别)(?:再|需|用|必|替|劳|等|待|要|须)*${HIM}`,
  `(?:没有?|无)(?:什么|任何|别的|其[他它余]的?|另外|新增?的?|更多|剩下?的?|[一哪几]?[件条项个]|事情?|东西|人|会话|卡片?|真正?|卡在|停在|正?在|是|还){0,5}${WANT}`,
  `不(?:算|是)(?:真正?的?|在)?${WANT}`, `不(?:会|再)[^。；，,]{0,8}(?:当成|当作|列进|列成|列入|算作)${WANT}`,
  `${WANT}${SOFT}${DO}的?(?:[一二两三四五六七八九十几\\d]*[件条项个])?(?:事情?|事项)?[：:]?\\s*${NIL}`,
].join('|'), 'g'), EMPTY = new RegExp(`^${NIL}`);
/** 真在问人的问句：有你我、有得选（「停不停」「要不要」）、有「哪」「谁」「怎么」。没有的多半是把题目念一遍；「先问一句：」是它在问自己 */
const ASKING = /你|您|我|属主|是否|还是|哪|谁|几[点号]|多少|(?<!为)什么|怎么|吗|([\u4e00-\u9fff])不\1/;
const ITSELF = /(?:先|自|反|多)问(?:自己|一句|一遍)?[：:]/;
const asks = (sentence: string): boolean => (/[？?][)）」”』\s]*$/.test(sentence) ? ASKING.test(sentence) && !ITSELF.test(sentence) : !SETTLED.test(sentence) && WAITS.some((way) => way.test(sentence.replace(NONE, ''))));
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

/** 不用打字的回答：照它自己的建议办 */
export const AS_ADVISED = '按你推荐的做';
/** 它写明了回哪几个字就行：「同意就回「按推荐」」「要试，回一个「试」」「回「加」或者「不加」」。说的是以后、是别人该回的，举例怎么写的，不算 */
const REPLY = /(?:^|[，,。；;：:、（(！!？?\n]|你|您|就|请|可以|直接|只用|只要|只需|清楚|想好|同意|还是)(?:的话[，,])?\s*(?:回复?|回我)(?:我|[一两]?[句声个字])*\s*[：:]?\s*[「“"]([^」”"\n]{1,16})[」”"]((?:\s?(?:或者?|还是|、|\/)?\s?[「“"][^」”"\n]{1,16}[」”"]){0,3})(?!这样|这种|之类|那样|的)/g;
const MANY = '(?<!第 ?)(?:[二两三四五六七八九十]|(?<![\\d.])[2-9]|(?<!\\d)[1-9]\\d+) ?(?:件|条|项|处|张|份|样|题|问|个)';
/** 等他的不止一件：一句「按你推荐的做」说不清答的是哪一件 */
const SEVERAL = new RegExp(`${HIM}[^。；;\\n]{0,8}(?:定|点头|拍板|选|回|批|确认|办|做)[^。；;：:，,\\n]{0,6}?${MANY}|${MANY}(?:事情?|问题)?[^。；;，,\\n]{0,6}${HIM}|(?:等|待|要|请|需要)${HIM}[^。；;，,\\n]{0,6}${MANY}`);
/** 它自己给了建议。只提一句「建议不变」「照上面的建议」的不算：建议写在别处，这里看不到。「建议：回一句谁保管」「建议你去点一下」也不算：要他写字、要他自己动手，一句照办答不上 */
const ADVISED = /(?:^|[\s，,。；;：:！!？?（(、]|我(?:们)?的?|更|还是|先|所以)(?:建议|推荐|倾向)(?!不变|同上|都|收到|里|中|[：:，,\s]*(?:(?:先|直接|就)?(?:回[我一个复]|告诉|说一声|填|给我|发我|发来|提供)|(?:由|请|让)?(?:你|您|属主)(?!选|挑|同意|批|要|点头)))/;
/** 问的是哪一个、怎么办：不是一句同意就能答的，建议要紧挨着写才答得上 */
const WHICH = /哪|什么|怎么|谁|多少|几[个件条点天种]|为何|如何/;
/** 明明白白在问他的：问句，「要你定：」「请你确认」。顺口带一句「你点头我再动」的，不当成另一件 */
const PLAINLY = new RegExp(`[？?][)）」”』\\s]*$|(?:^|[\\s，,、：:（(])请${HIM}|(?:需要|要|等|待)${HIM}[^。；;，,]{0,8}[：:]`);
const firm = (sentence: string): boolean => asks(bare(sentence)) && PLAINLY.test(bare(sentence));
/** 一句管着上面几件的：「以上都同意就回「按推荐」」 */
const ALL = /以上|上面[这那几两]|都(?:同意|可以|行|没问题|按|照)/;
/** 能直接点的一个回答：text 是回哪几个字；says 是它写在哪一句里，连着前面那句，写明了好几样的要看清各答哪一件；or：写的是「回这个或者那个」，几个里只选一个。照它的建议办的没有 says */
export interface Reply { readonly text: string; readonly says?: string; readonly or?: true }
/** 写着回哪几个字的几处：在第几行、第几句 */
const toldIn = (lines: readonly string[]): (Reply & { at: number; n: number })[] => lines.flatMap((line, at) => [...line.matchAll(REPLY)].flatMap(({ 0: found, 1: words, 2: more, index }) => {
  const all = sentences(line), end = index + found.indexOf(words); let n = 0;
  for (let till = all[0]?.length ?? 0; till < end && n < all.length - 1; till += all[++n].length);
  const says = all.slice(Math.max(0, n - 1), n + 1).join('').trim() || line, or = /或|还是/.test(more.replace(/[「“"][^」”"]*[」”"]/g, ''));
  return [words, ...[...more.matchAll(/[「“"]([^」”"]*)[」”"]/g)].map(([, other]) => other)].map((text) => ({ at, n, text: text.trim(), says: says.length > 120 ? `${says.slice(0, 120)}…` : says, ...(or ? { or: true as const } : {}) }));
}));
/** 能直接点的几个回答：它写明了回哪几个字的，照它写的；没写、可是旁边就写着它的建议的，给一句「按你推荐的做」。
 *  同一段里还问着别的、没写怎么回的，一个都不给：点了这一句，它就算有人回过了，另一件不会再提。own：问的那句在第几行，连着的小标题、下面一行也算 */
function repliesIn(lines: readonly string[], own: readonly number[], ask: string, him: (line: string) => boolean): Reply[] {
  const told = toldIn(lines), several = lines.some((line) => SEVERAL.test(bare(line).replace(/（[^（）]*）|\([^()]*\)/g, '')));
  const open = lines.flatMap((line, at) => (him(line) ? sentences(line).flatMap((s, n) => (firm(s) ? [{ at, n }] : [])) : []));
  if (told.length) {
    /** 一个回答管它同一行前面问的；自己那行没在问的，管上一行。「等你定：」这样的题头，问的就是下面那行。「以上都…」管前面所有的 */
    const met = ({ at, n }: { at: number; n: number }) => told.some((t) => (t.at === at ? t.n >= n : t.at > at && ALL.test(t.says!)) || (t.at === at + 1 && !open.some((o) => o.at === t.at) && !(ITEM.test(lines[at]) && ITEM.test(lines[t.at]))))
      || (/[：:]$/.test(lines[at]) && [...told, ...open].some((x) => x.at === at + 1));
    // 两处写着回同样的字，说不清答的是哪一处；好几件只有一个回答的，不让他一下答了全部
    const clear = new Set(told.map((t) => t.text)).size === told.length && told.length <= 4 && (told.length > 1 || !(several || ALL.test(told[0].says!)))
      // 「回这个或者那个」只有自成一处才给：和别的几件摆在一起，就要另说清哪两个只能选一个
      && (!told.some((t) => t.or) || told.every((t) => t.at === told[0].at && t.n === told[0].n));
    return clear && open.every(met) ? told.map(({ at, n, ...one }) => one) : [];
  }
  const [from = 0] = own, near = lines.slice(WHICH.test(bare(ask)) ? from : Math.max(0, from - 8), from + 4);
  return !several && near.some((line) => ADVISED.test(line)) && open.every(({ at }) => own.includes(at)) ? [{ text: AS_ADVISED }] : [];
}

/** 它自己记着等他定的一件，整段就是在问这一件：能直接点的几个回答 */
export function repliesTo(what: string): Reply[] {
  const lines = linesOf(what);
  return repliesIn(lines, lines.map((_, at) => at), what, () => true);
}

/** 它在问的那句（小标题连着下面一行），没在问的没有；about：那句太短、单看不懂的，它前面说的是什么；replies：能直接点的几个回答，没有的不写。
 *  byAgent：这一轮是别的智能体叫它做的，话里的「你」是那个智能体，写明属主的才算 */
export function askIn(text: string, byAgent = false): { ask: string; about?: string; replies?: readonly Reply[] } | undefined {
  const lines = linesOf(text), him = (s: string) => !byAgent || s.includes('属主');
  // 题头连着下面一行；下面写着「无」的，是没有要他定的
  const from = (n: number, said: string) => (!/[：:]$|^.{0,24}[^。！!？?；;，,]$/.test(said) || !lines[n + 1] ? said : EMPTY.test(lines[n + 1]) ? '' : `${said.replace(/[：:]$/, '')}：${lines[n + 1]}`);
  /** 小标题带着的下一行、问的那句上面的小标题，都是同一件 */
  const ready = (n: number, ask: string, said: string) => {
    const replies = repliesIn(lines, [n, ...(ask === said ? [] : [n + 1]), ...(/[：:]$/.test(lines[n - 1] ?? '') ? [n - 1] : [])], ask, him);
    return replies.length ? { replies } : {};
  };
  // 先看最后几行；没有的，写明了回哪几个字就办的，隔得再远也算
  const last = lines.map((_, n) => [n, sentences(lines[n]).findIndex((s) => asks(bare(s)) && him(s))]).slice(-LAST), told = toldIn(lines).filter(({ at }) => him(lines[at])).map(({ at, n }) => [at, n]);
  for (const [n, first] of [...last.reverse(), ...told.reverse()]) {
    const parts = sentences(lines[n]);
    const said = parts.slice(first).join('').trim(), ask = first < 0 ? '' : from(n, said);
    if (!ask) continue;
    const about = (ask.match(/[\p{L}\p{N}]/gu) ?? []).length > SHORT ? '' : before([...lines.slice(0, n), parts.slice(0, first).join('').trim()].filter(Boolean));
    return { ask, ...(about ? { about } : {}), ...ready(n, ask, said) };
  }
  for (let n = lines.length - 1 - LAST; n >= 0; n--) if (TITLE.test(bare(lines[n]).replace(NONE, '')) && him(lines[n]) && from(n, lines[n])) return { ask: from(n, lines[n]), ...ready(n, from(n, lines[n]), lines[n]) };
  return undefined;
}
export const askOf = (text: string, byAgent = false): string | undefined => askIn(text, byAgent)?.ask;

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
