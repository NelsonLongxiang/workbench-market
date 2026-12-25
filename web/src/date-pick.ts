/**
 * 日期控件共用的几样（04 的 4.6：日期用日历点选，加今天、明天这类快捷按钮）。用法 `<DatePicker {...DAY} … />`：
 * - 日历旁边一点就填好的几个，都从点的那一刻算起；
 * - 面板比上下的空都高时（125% 缩放下带时刻的那种）挪进窗口里。组件库自己的只会翻到另一边，上半截照样跑出去。
 */
import dayjs from 'dayjs';

type Quick = [label: string, n: number, unit: 'hour' | 'day' | 'week' | 'month'];
const place = (panel: string, box: string, y: number) => ({ points: [panel, box], offset: [0, y], overflow: { adjustX: 1, adjustY: 1, shiftY: 1 } });
/** 只要面板放得下，不给快捷的 */
export const PLAIN = { showNow: false, builtinPlacements: { bottomLeft: place('tl', 'bl', 4), bottomRight: place('tr', 'br', 4), topLeft: place('bl', 'tl', -4), topRight: place('br', 'tr', -4) } };
const quick = (list: Quick[]) => ({ ...PLAIN, presets: list.map(([label, n, unit]) => ({ label, value: () => dayjs().add(n, unit) })) });

/** 哪一天 */
export const DAY = quick([['今天', 0, 'day'], ['昨天', -1, 'day'], ['前天', -2, 'day'], ['明天', 1, 'day']]);
/** 哪个月 */
export const MONTH = { ...quick([['这个月', 0, 'month'], ['上个月', -1, 'month']]), picker: 'month' as const };
/** 哪个时刻 */
export const TIME = { ...quick([['现在', 0, 'hour'], ['一小时前', -1, 'hour'], ['昨天这时候', -1, 'day'], ['明天这时候', 1, 'day']]), showTime: true };
/** 从哪个时刻往前查 */
export const SINCE = { ...quick([['一小时前', -1, 'hour'], ['三小时前', -3, 'hour'], ['昨天这时候', -1, 'day'], ['一周前', -1, 'week']]), showTime: true };
