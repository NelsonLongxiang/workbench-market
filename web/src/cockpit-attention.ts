/** 驾驶舱左栏「等你拍板」的紧凑行（照原型 3fbfd0b 的驾驶舱：一行一条，标题、一行小字、右边一个标签，没有按钮）。
 *  选中一行后，右栏「办理过程」上面放这一条的答法（DecisionCard，和全景同一套），下面是时间线。
 *  哪些算「等你拍板」、件数多少，和侧栏角标、全景同一个判法（attention-view 的 groupCards / isMyDecision），这里不另判。
 *  纯函数，不引别的文件：scripts/cockpit-attention-unit.mjs 直接测。 */

type Item = { source: string; source_id: string; category: string; link?: string };

/** 一条的键：来源 + 来源里的编号（同一件事项可能有几条，例如一条验收、一条席位提问） */
export const rowKey = (x: Pick<Item, 'source' | 'source_id'>): string => `${x.source}:${x.source_id}`;

/** 右边的标签：等你做什么。在问你的写「某某在问你」（who 是问的人的名字，页面用 people.ts 的 waitingLabel 给，没有就不写名字） */
export function rowTag(x: Pick<Item, 'category'>, who = ''): string {
  const name = who.trim();
  switch (x.category) {
    case 'accept': return '等你验收';
    case 'glance': return '等你过目';
    case 'ask': return name ? `${name} 在问你` : '在问你';
    case 'grant': return '等你核准';
    case 'review': return '等你审核';
    default: return '等你处理';
  }
}

/** 标签的颜色档：和全景卡片同一组（问的用金色，验收绿，过目灰，核准紫，审核蓝） */
// 待办类别照模板的状态色（属主 12-19「整体风格和样式都需要跟模版保持一致」）：在问你＝要跟进；验收、审核、核准＝待复核；过目不分状态
export const TAG_COLOR: Record<string, string> = { ask: 'warning', accept: 'processing', glance: 'default', grant: 'processing', review: 'processing' };

/** 选中的那一条还在不在列表里（答完一条它会从「关注」里消失，右栏就回到没选的样子） */
export function stillThere(picked: string | null, rows: Pick<Item, 'source' | 'source_id'>[]): boolean {
  return picked !== null && rows.some((r) => rowKey(r) === picked);
}

/** 一次处理一条（/attention?view=one，docs/attention-first-pass.md 第 3 节方案 B）：列表变了（办完一条、重读）以后选哪一条。
 *  原来那条还在就不动；不在了选它后面第一条还在的，后面没有了选前面最近的；原来没选或认不出选第一条；列表空了是 null */
export function keepSelection(prevKeys: readonly string[], nextKeys: readonly string[], picked: string | null): string | null {
  if (!nextKeys.length) return null;
  if (picked !== null && nextKeys.includes(picked)) return picked;
  const i = picked === null ? -1 : prevKeys.indexOf(picked);
  if (i < 0) return nextKeys[0];
  for (let j = i + 1; j < prevKeys.length; j++) if (nextKeys.includes(prevKeys[j])) return prevKeys[j];
  for (let j = i - 1; j >= 0; j--) if (nextKeys.includes(prevKeys[j])) return prevKeys[j];
  return nextKeys[0];
}

/** 键盘上下换条：到头停住不绕回；没选或认不出时选第一条；列表空了是 null */
export function stepSelection(keys: readonly string[], picked: string | null, delta: 1 | -1): string | null {
  if (!keys.length) return null;
  const i = picked === null ? -1 : keys.indexOf(picked);
  if (i < 0) return keys[0];
  return keys[Math.min(keys.length - 1, Math.max(0, i + delta))];
}
