#!/usr/bin/env node
/** 事项的期限和附件（web/src/work-item-extras.ts）：字段没到不画、格式不对当没有、链接只认本站 /api/、大小怎么说；日期控件旁边一点就填好的几个（web/src/date-pick.ts）。 */
import { listPriorityTag, priorityColor, priorityEditable, priorityErrorText, priorityOf, PRIORITIES, dueSavedText, listDueTag, attachmentsOf, dueEditable, dueErrorText, dueChoices, dueLabel, dueStatus, agoText, endedLine, dueOf, hasDueField, overdueOf, safeFileUrl, sizeLabel } from '../web/src/work-item-extras.ts';
import { DAY, MONTH, SINCE, TIME } from '../web/src/date-pick.ts';
import { mock } from 'node:test';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); } };
const J = JSON.stringify;

ok('期限：YYYY-MM-DD 才认；没有、空、null、格式不对都当没有（不写「不限」）', dueOf({ due: '2026-11-30' }) === '2026-11-30' && dueOf({ due: ' 2026-11-30 ' }) === '2026-11-30'
  && dueOf({}) === null && dueOf({ due: '' }) === null && dueOf({ due: null }) === null && dueOf({ due: '11/30' }) === null && dueOf(null) === null && dueOf({ due: 20261130 }) === null);
ok('期限说离今天多远：还有 N 天 / 今天到期 / 过了 N 天', dueLabel('2026-11-30', '2026-11-12') === '2026-11-30（还有 18 天）' && dueLabel('2026-11-12', '2026-11-12') === '2026-11-12（今天到期）'
  && dueLabel('2026-11-10', '2026-11-12') === '2026-11-10（过了 2 天）' && dueLabel('2026-12-01', '2026-11-30') === '2026-12-01（还有 1 天）');
// 一点就选好的几个日子：2026-11 的 12 是周四，30 是周一
const pickable = (today) => dueChoices(today).map((x) => `${x.label} ${x.key.slice(5)}`).join('，');
ok('改期限能直接点的日子：一周从星期一算起；过去了的不列，重了的只列前一个', pickable('2026-11-10') === '今天 11-10，明天 11-11，这周五 11-13，下周五 11-20，月底 11-30'
  && pickable('2026-11-12') === '今天 11-12，明天 11-13，下周五 11-20，月底 11-30' && pickable('2026-11-13') === '今天 11-13，明天 11-14，下周五 11-20，月底 11-30'
  && pickable('2026-11-15') === '今天 11-15，明天 11-16，下周五 11-20，月底 11-30' && pickable('2026-11-30') === '今天 11-30，明天 12-01，这周五 12-04，下周五 12-11', [pickable('2026-11-10'), pickable('2026-11-12'), pickable('2026-11-13'), pickable('2026-11-15'), pickable('2026-11-30')].join(' | '));
ok('跨年、闰年的二月也对', pickable('2026-12-31') === '今天 12-31，明天 01-01，下周五 01-08' && dueChoices('2026-12-31')[1].key === '2027-01-01' && pickable('2028-02-28') === '今天 02-28，明天 02-29，这周五 03-03，下周五 03-10', [pickable('2026-12-31'), pickable('2028-02-28')].join(' | '));
// 日期控件旁边一点就填好的几个：页面开着过了一夜，「今天」也得是今天
mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 10, 12, 4) });
const hours = (set) => set.presets.map(({ label, value }) => `${label} ${(value() - Date.now()) / 3_600_000}`).join('，');
const wanted = ['今天 0，昨天 -24，前天 -48，明天 24', '现在 0，一小时前 -1，昨天这时候 -24，明天这时候 24', '一小时前 -1，三小时前 -3，昨天这时候 -24，一周前 -168'];
const first = [DAY, TIME, SINCE].map(hours), month = MONTH.presets.map(({ value }) => value().format('YYYY-MM')).join('，');
mock.timers.setTime(Date.UTC(2027, 0, 13, 4));
ok('日历旁边一点就填好的几个，都从点的那一刻算起', String(first) === String(wanted) && String([DAY, TIME, SINCE].map(hours)) === String(wanted) && month === '2026-11，2026-10' && MONTH.presets[1].value().format('YYYY-MM') === '2026-12', [first, month].join(' | '));
mock.timers.reset();
// #1091：过期和结局要一起读
const TD = '2026-11-26';
ok('#1091 过期写「已过期 N 天（期限 MM-DD）」：没结束的照 overdue 或本地已过那天', J(dueStatus('2026-11-19', TD, 'progress', true)) === J({ text: '已过期 7 天（期限 11-19）', overdue: true })
  && J(dueStatus('2026-11-19', TD, 'progress', false)) === J({ text: '已过期 7 天（期限 11-19）', overdue: true }) && J(dueStatus('2026-11-26', TD, 'progress', true)) === J({ text: '已过期（期限 11-26）', overdue: true }));
ok('#1091 期限过了、对方放弃（终态 overdue=false）：也算过期，天数照算；没办成、撤回同样', J(dueStatus('2026-11-19', TD, 'dropped', false)) === J({ text: '已过期 7 天（期限 11-19）', overdue: true })
  && dueStatus('2026-11-19', TD, 'failed', false).overdue && dueStatus('2026-11-19', TD, 'cancelled', false).overdue);
ok('#1091 已办结不算过期；没到期照原来的说法；跨年写全日期', J(dueStatus('2026-11-19', TD, 'done', false)) === J({ text: '2026-11-19（过了 7 天）', overdue: false })
  && J(dueStatus('2026-11-30', TD, 'dropped', false)) === J({ text: '2026-11-30（还有 4 天）', overdue: false }) && dueStatus('2025-12-30', '2026-01-02', 'waiting', false).text === '已过期 3 天（期限 2025-12-30）');
const NOW = Date.parse('2026-11-26T12:00:00Z');
ok('#1091 多久以前：服务端 UTC 时间；刚刚 / 分钟 / 小时 / 天；读不出是 null', agoText('2026-11-25 11:00:00', NOW) === '1 天前' && agoText('2026-11-26 09:30:00', NOW) === '2 小时前' && agoText('2026-11-26T11:55:00Z', NOW) === '5 分钟前'
  && agoText('2026-11-26 11:59:30', NOW) === '刚刚' && agoText('2026-11-27 00:00:00', NOW) === '刚刚' && agoText('昨天', NOW) === null);
ok('#1091 结束了：把时间和是什么事放一句（「对方 1 天前放弃」）；没结束或时间读不出不写', endedLine('dropped', '2026-11-25 11:00:00', NOW) === '对方 1 天前放弃' && endedLine('done', '2026-11-25 11:00:00', NOW) === '1 天前办结'
  && endedLine('failed', '2026-11-26 10:00:00', NOW) === '2 小时前报告没办成' && endedLine('cancelled', '2026-11-26 11:59:59', NOW) === '刚刚撤回' && endedLine('progress', '2026-11-25 11:00:00', NOW) === null && endedLine('dropped', null, NOW) === null);
ok('取件链接只认本站 /api/ 相对地址：外链、带协议、// 开头、带 .. 的都不认', safeFileUrl('/api/work-items/wi-1/files/3') === '/api/work-items/wi-1/files/3'
  && safeFileUrl('https://x.test/a') === null && safeFileUrl('//x.test/api/a') === null && safeFileUrl('javascript:alert(1)') === null && safeFileUrl('/api/../admin') === null && safeFileUrl('/files/a') === null && safeFileUrl(5) === null);
const list = attachmentsOf({ attachments: [
  { name: '报价单.xlsx', size: 23456, url: '/api/work-items/wi-1/files/1' },
  { name: '  ', size: 1, url: '/api/work-items/wi-1/files/2' },
  { name: '外链.pdf', size: 1, url: 'https://x.test/a.pdf' },
  { name: '不知道大小.png', size: -3, url: '/api/work-items/wi-1/files/4' },
  null, 'x',
] });
ok('附件：名字和安全链接都有才要；大小不是非负整数当不知道', J(list) === J([{ name: '报价单.xlsx', size: 23456, url: '/api/work-items/wi-1/files/1' }, { name: '不知道大小.png', size: null, url: '/api/work-items/wi-1/files/4' }]), J(list));
ok('附件字段没到（或不是数组）：一个都没有，详情不画附件', attachmentsOf({}).length === 0 && attachmentsOf({ attachments: 'x' }).length === 0 && attachmentsOf(null).length === 0);
ok('大小：B / KB / MB / GB，一位小数；不知道写空', sizeLabel(512) === '512 B' && sizeLabel(1536) === '1.5 KB' && sizeLabel(23456) === '23 KB' && sizeLabel(5 * 1024 * 1024) === '5 MB' && sizeLabel(3 * 1024 ** 3) === '3 GB' && sizeLabel(null) === '');

ok('服务端给没给期限字段：有 due 键（哪怕 null）才算给了；过期照服务端的 overdue', hasDueField({ due: null }) && !hasDueField({}) && !hasDueField(null) && overdueOf({ overdue: true }) && !overdueOf({ overdue: 'true' }) && !overdueOf({}));
ok('详情里服务端给的附件链接 /api/work-items/<事项>/attachments/<附件> 认得', attachmentsOf({ attachments: [{ id: 'a1', name: 'x.pdf', size: 3, mime: 'application/pdf', sha256: 'ab', url: '/api/work-items/wi-1/attachments/a1' }] }).length === 1);
ok('改期限没改成的说法：别人改 404、结束了 409、日期不对', dueErrorText(404).includes('建立人') && dueErrorText(409, 'work_item_ended').includes('结束') && dueErrorText(400, 'due_invalid') === '日期不对');
ok('期限能不能改：只照服务端的 can.due（建立人本人、没到终态；管理员不能代改）；没给 can.due 不给改', dueEditable({ can: { due: true } }) && !dueEditable({ can: { due: false } }) && !dueEditable({ can: {} }) && !dueEditable({ can: { due: 'true' } }) && !dueEditable(null));

const T = '2026-11-14';
ok('列表的期限标签：不限期 / 旧服务端没给不显示；过期照 overdue 用 error；今天到期、还剩 ≤3 天用 warning；更远的不上色', listDueTag({ due: null }, T, false) === null && listDueTag({}, T, false) === null
  && JSON.stringify(listDueTag({ due: '2026-11-12', overdue: true }, T, false)) === JSON.stringify({ text: '2026-11-12 · 已过期 2 天', tone: 'error' })
  && JSON.stringify(listDueTag({ due: '2026-11-14', overdue: false }, T, false)) === JSON.stringify({ text: '2026-11-14 · 今天到期', tone: 'warning' })
  && listDueTag({ due: '2026-11-17' }, T, false).tone === 'warning' && listDueTag({ due: '2026-11-18' }, T, false).tone === null && listDueTag({ due: '2026-11-18' }, T, false).text === '2026-11-18 · 还剩 4 天');
ok('列表的期限标签：已经结束的只写日期、不提醒；服务端说过期但本地日期还没过（时区差）照样标过期', JSON.stringify(listDueTag({ due: '2026-11-01', overdue: false }, T, true)) === JSON.stringify({ text: '期限 2026-11-01', tone: null })
  && JSON.stringify(listDueTag({ due: '2026-11-14', overdue: true }, T, false)) === JSON.stringify({ text: '2026-11-14 · 已过期', tone: 'error' }));
ok('列表的期限标签：本地日期已经过了、服务端还没算过期（overdue=false，服务端按 UTC 日期算，北京时间零点到八点之间会这样）照样标「已过期 1 天」，不写「还剩 -1 天」', JSON.stringify(listDueTag({ due: '2026-11-13', overdue: false }, T, false)) === JSON.stringify({ text: '2026-11-13 · 已过期 1 天', tone: 'error' }));
ok('改期限改成了的说法（#773）：告诉了在办的席位 / 还没派出的派出时带上 / 两个都有合成一句 / 都没有不提同步', dueSavedText('2026-12-01', { notified: 2, pending_release: false }) === '期限改成 2026-12-01，已告诉在办的席位'
  && dueSavedText('2026-12-01', { notified: 0, pending_release: true }) === '期限改成 2026-12-01，派出时会带上新期限'
  && dueSavedText('2026-12-01', { notified: 1, pending_release: true }) === '期限改成 2026-12-01；已告诉在办的席位，还没派出的派出时会带上新期限'
  && dueSavedText('2026-12-01', { notified: 0, pending_release: false }) === '期限改成 2026-12-01');
ok('清掉期限也照这个规矩说；不再写「已告诉在办的席位」除非 notified>0；pending_release 只认严格的 true、notified 只认正整数；旧服务端（没这两个键）不提同步', dueSavedText(null, { notified: 0, pending_release: true }) === '期限清掉了，派出时按不限期发'
  && dueSavedText(null, { notified: 3, pending_release: true }) === '期限清掉了；已告诉在办的席位，还没派出的派出时按不限期发' && dueSavedText(null, { notified: 1 }) === '期限清掉了，已告诉在办的席位'
  && dueSavedText('2026-12-01', { notified: '2', pending_release: 'true' }) === '期限改成 2026-12-01' && dueSavedText('2026-12-01', null) === '期限改成 2026-12-01');
// 优先级（#941 第 1a 步）
ok('优先级：只认 P0～P3；旧服务端没有这个键、小写、带空格、别的写法一律 null（不画）', PRIORITIES.join() === 'P0,P1,P2,P3' && priorityOf({ priority: 'P1' }) === 'P1' && priorityOf({}) === null && priorityOf({ priority: 'p1' }) === null && priorityOf({ priority: 'P1 ' }) === null && priorityOf({ priority: 1 }) === null && priorityOf(null) === null);
ok('优先级：列表只标 P0、P1；颜色 P0 error、P1 warning、P2/P3 不着色', listPriorityTag({ priority: 'P0' }) === 'P0' && listPriorityTag({ priority: 'P1' }) === 'P1' && listPriorityTag({ priority: 'P2' }) === null && listPriorityTag({ priority: 'P3' }) === null && listPriorityTag({}) === null
  && priorityColor('P0') === 'error' && priorityColor('P1') === 'warning' && priorityColor('P2') === undefined && priorityColor('P3') === undefined);
ok('优先级：能不能改只照服务端的 can.priority（严格 true），没给就不给「改」', priorityEditable({ can: { priority: true } }) === true && priorityEditable({ can: { priority: 'true' } }) === false && priorityEditable({ can: {} }) === false && priorityEditable(null) === false);
ok('优先级：没改成的说法照状态码和 error', priorityErrorText(0) === '连不上服务器，没改成' && priorityErrorText(401) === '请先登录' && priorityErrorText(403, 'work_item_priority_not_yours').includes('建立人或管理层')
  && priorityErrorText(404, 'work_item_not_found').includes('建立人或管理层') && priorityErrorText(403, 'work_items_cross_origin_denied').includes('刷新') && priorityErrorText(409, 'work_item_ended').includes('结束')
  && priorityErrorText(409, 'work_item_no_event_log').includes('留痕') && priorityErrorText(400, 'priority_invalid').includes('P0～P3') && priorityErrorText(500) === '没改成，稍后再试');

console.log(`\nwork-item-extras-unit: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
