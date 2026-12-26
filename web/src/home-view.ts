/** 全景首页的纯函数：不碰 React，scripts/home-ui-unit.mjs 直接测。
 *  数据只有市场自己的「关注」：总结句、等你拍板的件数与卡片说法。原来的「在走的线」表（生命周期的对象 × 阶段）
 *  随生命周期全景一起清退（属主 2026-12-21），行、格子、点格筛选这些函数一并删掉。 */

/** 各台机器上的会话，几个数：wait 在等他的，news 说完了他还没看的，missed 有几台机器没读到。连有几台都还不知道的：busy 还在读，down 没读成 */
export interface Talks { wait: number; news: number; missed: number; busy?: boolean; down?: boolean }
/** 总结句：只数能当场办的；可以代办的、要到别处处理的、停太久的、已折叠的陈旧 SOP 运行另说一句。talks：会话也算进来，只有市场属主有；有机器没读到就不说「没有」 */
export function decideLine(now: number, elsewhere: number, proxy = 0, stuck = 0, stale = 0, talks?: Talks): string {
  const { wait = 0, news = 0, missed = 0, busy = false, down = false } = talks ?? {};
  const parts = [
    news > 0 ? `${news} 个会话说完了你还没看` : '',
    proxy > 0 ? `${proxy} 件别人的事你可以代办` : '',
    elsewhere > 0 ? `${elsewhere} 件要到别处处理` : '',
    stuck > 0 ? `${stuck} 件停太久` : '',
    stale > 0 ? `${stale} 件陈旧 SOP 运行（已折叠）` : '',
  ].filter(Boolean), gap = down ? '会话这会儿读不到。' : busy ? '会话还在读。' : missed > 0 ? `${missed} 台机器的会话没读到。` : '';
  const more = parts.length ? `另有 ${parts.join('，')}。` : '', due = [wait > 0 ? `${wait} 个会话在等你` : '', now > 0 ? `${now} 件等你拍板` : ''].filter(Boolean);
  if (due.length) return `有 ${due.join('，')}。${more}${gap}`;
  if (!talks) return more ? `眼下没有要你当场拍板的，${more}` : '眼下没有要你拍板的。';
  return gap ? `眼下没看到要你办的，${more}${gap}` : more ? `眼下没有要你当场办的，${more}` : '眼下没有会话在等你，也没有要你拍板的。';
}
/** 等你拍板的事读不到、没登录、只读到一部分时，总结句说的是那个；有会话在等他的，先说有几个 */
export const waitLine = (talks?: Talks): string => (talks?.wait ? `有 ${talks.wait} 个会话在等你。` : '');

/** 身份服务连不上（#639）时：不说「没有要你拍板的」——那会让人以为没有待办。
 *  卡片区的说法带上「连上后会自动刷新」；总结句（DECIDE_DOWN_SHORT）只说取不到，原因由外壳的横幅说（不说三遍） */
export const DECIDE_DOWN = '等你拍板的事暂时取不到，连上后会自动刷新。';
export const DECIDE_DOWN_SHORT = '等你拍板的事暂时取不到。';

/** 「关注」读不到（断网、5xx、正文读不懂；身份服务连不上另有 DECIDE_DOWN）时那一句（docs/attention-first-pass.md P1）：
 *  不说「没有要你拍板的」，写清是读不到，读到过就带上是多久以前；lastOkAt 是本页这次打开以来最后一次读到完整清单的时刻 */
export function decideFailed(lastOkAt: number | null, now = Date.now()): string {
  if (lastOkAt === null) return '等你拍板的事这会儿读不到。';
  const mins = Math.floor(Math.max(0, now - lastOkAt) / 60000);
  return `等你拍板的事这会儿读不到（上次读到是${mins < 1 ? '刚才' : ` ${mins} 分钟前`}）。`;
}
/** 「关注」回 401（没登录）时：不说「没有要你拍板的」 */
export const DECIDE_SIGNED_OUT = '请先登录，再看等你拍板的事。';

/** 席位提问卡的标题是「<团队> 问：<问题>（可选：a / b）」：拆成问题本身和选项；不是这个样子的原样返回、没有选项 */
export function splitAskTitle(title: string): { question: string; options: string[] } {
  let q = (title || '').replace(/^\S+ 问：/, '');
  let options: string[] = [];
  const m = /（可选：([^（）]*)）$/.exec(q);
  if (m) { options = m[1].split(' / ').map((x) => x.trim()).filter(Boolean); q = q.slice(0, m.index); }
  return { question: q.trim(), options };
}

/** 「你」只给这件事本来该找的人：答复、验收找建立人。「关注」只把自己的事项给非管理员看，所以非管理员看到的就是自己的；
 *  管理员看到的是替建立人代办（卡片不知道建立人的名字，写「建立人」） */
export function cardWording(category: string, admin: boolean, mine?: unknown, creator = ''): { label: string; proxy: boolean } {
  // 条目带了 mine（#587）就只看它：轮到你不是代办，不轮到你才是。没带（旧的应答）才按管理员推
  const proxy = (category === 'ask' || category === 'accept') && (typeof mine === 'boolean' ? !mine : admin);
  const LABEL: Record<string, [string, string]> = { ask: ['在问你', '在问建立人'], accept: ['等你验收', '等建立人验收'], glance: ['等你过目', '等你过目'], review: ['等你审核', '等你审核'], grant: ['待你核准', '待你核准'] };
  const l = LABEL[category];
  // 不认识的类别（服务端以后会加：卡住的事、团队待认领、负责人缺位……）先写中性的「等你处理」，不把代号露出来（规范 14 第十节）
  // 代办时写出在等谁：有建立人的名字写名字，没有才写「建立人」
  const text = l ? l[proxy ? 1 : 0] : '等你处理';
  return { label: proxy && creator ? text.replace('建立人', ` ${creator} `).trim() : text, proxy };
}

/** 问候：按本地时间段 */
export function greeting(hour: number, name: string | null): string {
  const part = hour < 5 ? '夜深了' : hour < 11 ? '早上好' : hour < 13 ? '中午好' : hour < 18 ? '下午好' : '晚上好';
  return name ? `${part}，${name}。` : `${part}。`;
}
