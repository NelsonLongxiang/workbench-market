/**
 * 「会话」页清单上的一行写着什么。清单每隔几秒整份重读一遍，每一行都是新的一个对象，写着的却多半没变：
 * 一行要写的在这里都算成字、数和记号，components/SessionLine.tsx 照这几样比，没变的那一行不重画。
 */
import { pathParts } from './session-open.ts';
import { answeredBy, badgeOf, beside, clockOf, countText, fromWeb, isClosed, movedAt, needsOf, partOf, plain, sends, skipsAsks, type Look, type Part, type Row, type Tone } from './sessions-view.ts';
import type { Task } from '../../server/src/task-lines.ts';

/** 状态签没写完的说明（words）；在哪台机器、排着几句（rest；窗口空着、由市场替他送的，写还有几句没进去）。从网页上开的，写它在哪个文件夹（名字就是文件夹的不写第二遍）。窗口里（full）还写动手前先问你，不问的那种两处都挂着「跳过权限」（skips）；没开着、不知道几时关的，写它最后动过的时刻，清单上右边那个就是 */
export function aboutOf(row: Row, { full = false, now = Date.now() } = {}): { words: string; rest: string } {
  const { name } = pathParts(row.folder ?? ''), asks = !full || !fromWeb(row) ? '' : row.asks_first ? '动手前先问你' : '';
  const at = full && isClosed(row) && !row.closed_at ? movedAt(row) : undefined;
  return { words: [at ? `最后动过 ${clockOf(at, now)}` : '', beside(row, now)].filter(Boolean).join(' · '), rest: [row.where, name === row.name ? '' : name, asks, row.queued ? (sends(row) ? `还有 ${row.queued} 句没进去` : `排着 ${row.queued} 句`) : ''].filter(Boolean).join(' · ') };
}

/** 清单上点一下就放进输入框的：它最后在问他、又写了建议的那一件 */
export function taskOn(row: Row, now = Date.now()): Task | undefined {
  const [need] = needsOf(row, now);
  return need?.kind === 'asks' && !need.past && row.can.includes('say') ? row.asks?.task : undefined;
}

/** part：归在哪一段；sign 到 state：状态签和卡的颜色，只说它自己此刻怎样；words、rest：来源那一行；下面三样只写一样，有事等他的在前（ask，before 是它前面说的），再是别的会话替他答了的（answered，about 是问的那句），再是它最后说的（said） */
export interface Line {
  name: string; harness: string; where: string; place: string; folder?: string; watched: boolean; /** 他让哪个智能体对它说话，开着的才有 */ speaker?: string; at?: number;
  part: Part; sign: string; tone: Tone; quiet?: true; state: Part;
  words: string; rest: string;
  count: string; ask?: string; before?: string; answered?: string; about?: string; said?: string;
  /** 有「就按这个」「改」两个按钮 */
  offers: boolean;
  /** 从网页上开的，动手前不问他：那一行上一直挂着「跳过权限」 */
  skips?: true;
  /** 在干活、窗口里却有个框等他点的：那几个字也写全，不截成半句 */
  full?: true;
}
export function lineOf(row: Row, look: Look): Line {
  const now = look.now ?? Date.now(), { text: sign, tone, quiet, state } = badgeOf(row, look), [need] = needsOf(row, now), done = need ? undefined : row.handled?.at(-1);
  return {
    name: row.name, harness: row.harness, where: row.where, place: row.place, folder: row.folder, watched: !!row.watch?.enabled, speaker: row.lets?.on ? row.speaker : undefined, at: done?.at ?? movedAt(row),
    part: partOf(row, look), sign, tone, quiet, state, ...aboutOf(row, { now }), count: countText(row, now), offers: !!taskOn(row, now), ...(skipsAsks(row) ? { skips: true as const } : {}), ...(row.dialog_since ? { full: true as const } : {}),
    ...(need ? { ask: need.ask, before: need.about } : done ? { answered: answeredBy(done), about: plain(done.ask) } : { said: row.said && plain(row.said.text) }),
  };
}
