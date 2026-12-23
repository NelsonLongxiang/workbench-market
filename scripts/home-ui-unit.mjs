#!/usr/bin/env node
/** 全景首页的纯函数单测（web/src/home-view.ts）：总结句、等你拍板的分组与件数、卡片说法、问候、读不到时的说法。全是合成值。
 *  生命周期全景属主 2026-12-21 清退：原来的「在走的线」表（行、格子、点格筛选、线路读取）连同它的单测一起删掉，
 *  末尾一组守着清退以后首页、事项页不再读生命周期。 */
import { cleanWho, seatLabel, teamLabel, waitingLabel } from '../web/src/people.ts';
import { SEAT_ASKS_MORE, answerChoices, decideCount, groupCards, isMine, isStuck, seatAsksMore, stuckLabel, stuckTotal } from '../web/src/attention-view.ts';
import * as homeView from '../web/src/home-view.ts';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
const { cardWording, splitAskTitle, greeting, decideLine, decideFailed, DECIDE_SIGNED_OUT } = homeView;

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); } };

ok('卡片的谁：去前缀、系统来源说人话；对端来源没有承接写「一位 AI 员工」（不露区名）', cleanWho('receiver:zone') === '一位 AI 员工' && cleanWho('human:root-admin') === 'root-admin' && cleanWho('market') === '市场' && cleanWho('mcp:s1') === 's1');
ok('卡片说法：非管理员看到的是自己的；管理员替建立人代办', cardWording('accept', false).label === '等你验收' && !cardWording('accept', false).proxy && cardWording('accept', true).label === '等建立人验收' && cardWording('accept', true).proxy && cardWording('ask', true).label === '在问建立人' && cardWording('glance', true).label === '等你过目' && !cardWording('glance', true).proxy);
ok('问候按时段，有名字带名字', greeting(9, 'alpha') === '早上好，alpha。' && greeting(15, null) === '下午好。' && greeting(21, 'b') === '晚上好，b。');

ok('团队名：画布团队显示名字，进程团队没名字显示句柄', teamLabel('zone/canvas/team-a') === 'team-a' && teamLabel('zone/0a1b2c3d') === 'zone/0a1b2c3d');
ok('卡片的谁：receiver:<区> 有承接时只写承接席位的名字；只有句柄写「一位 AI 员工」；画布团队写团队名', cleanWho('receiver:zone', '小采 · zone/0a1b2c3d') === '小采' && cleanWho('zone/canvas/team-a') === 'team-a' && seatLabel('zone/0a1b2c3d') === '一位 AI 员工' && cleanWho('seat:zone/0a1b2c3d') === '一位 AI 员工');
{
  const s = splitAskTitle('zone/canvas/team-a 问：用什么语气（可选：正式 / 口语 / 俏皮）');
  ok('提问标题：去掉「<团队> 问：」，拆出选项', s.question === '用什么语气' && s.options.join('|') === '正式|口语|俏皮', JSON.stringify(s));
  const n = splitAskTitle('普通标题');
  ok('提问标题：没有前缀和选项的原样', n.question === '普通标题' && n.options.length === 0);
}
{
  const it = (category, source_id, since = '') => ({ source: 'x', source_id, category, title: '', waiting_for: '', since, answers: category === 'review' ? [] : ['a'], object: '', phase: '', link: '' });
  const g = groupCards([it('review', 'r1'), it('glance', 'g1'), it('review', 'r2'), it('ask', 'q1'), it('accept', 'v1')], (x) => x.answers);
  ok('等你拍板：能当场办的在前（在问 → 验收 → 过目），要去别处办的另一组', g.now.map((x) => x.source_id).join(',') === 'q1,v1,g1' && g.elsewhere.map((x) => x.source_id).join(',') === 'r1,r2', JSON.stringify(g.now.map((x) => x.source_id)));
}

ok('等你拍板：建立人看到的席位提问算能当场办', groupCards([{ source: 'seat-asks', source_id: 'q', category: 'ask', title: '', waiting_for: '', since: '', answers: ['answer'], object: '', phase: '', link: '' }], (x) => answerChoices(false, x)).now.length === 1);
ok('不认识的类别写中性的「等你处理」，不露代号', cardWording('stuck', false).label === '等你处理' && cardWording('team-unclaimed', true).label === '等你处理' && !cardWording('stuck', true).proxy);
ok('总结只数能当场办的，要到别处处理的另说一句', decideLine(0, 3) === '眼下没有要你当场拍板的，另有 3 件要到别处处理。' && decideLine(0, 0) === '眼下没有要你拍板的。' && decideLine(4, 0) === '有 4 件等你拍板。');
ok('卡片说法只看条目的 mine：轮到你不算代办（管理员也是）；不轮到你才是代办；没带 mine 才按管理员推', cardWording('accept', true, true).label === '等你验收' && !cardWording('accept', true, true).proxy && cardWording('accept', false, false).proxy && cardWording('accept', false, false).label === '等建立人验收' && cardWording('ask', true, undefined).proxy && !cardWording('ask', false, undefined).proxy);
{
  const it = (id, category, mine, answers = ['a']) => ({ source: 'work-items', source_id: id, category, title: '', waiting_for: '', since: '', answers, object: '', phase: '', link: '', ...(mine === undefined ? {} : { mine }) });
  const items = [it('m1', 'glance', true), it('p1', 'accept', false), it('p2', 'ask', false), it('e1', 'review', true, []), it('old', 'accept', undefined)];
  const g = groupCards(items, (x) => x.answers);
  ok('三组：轮到你能当场办的 / 别人的事你能代办的 / 要到别处处理的', g.now.map((x) => x.source_id).join() === 'old,m1' && g.proxy.map((x) => x.source_id).join() === 'p2,p1' && g.elsewhere.map((x) => x.source_id).join() === 'e1', JSON.stringify([g.now.map((x) => x.source_id), g.proxy.map((x) => x.source_id)]));
  ok('「等你拍板」的件数：角标、总结句、卡片区同一个数——轮到你且能当场办的', decideCount(items, (x) => x.answers) === g.now.length && decideCount(items, (x) => x.answers) === 2 && isMine({}) && !isMine({ mine: false }));
  ok('总结句：代办的、别处处理的各说一句，不算进等你拍板', decideLine(2, 1, 3) === '有 2 件等你拍板。另有 3 件别人的事你可以代办，1 件要到别处处理。' && decideLine(0, 0, 2) === '眼下没有要你当场拍板的，另有 2 件别人的事你可以代办。' && decideLine(1, 2) === '有 1 件等你拍板。另有 2 件要到别处处理。');
  ok('代办的卡片写出在等谁：有建立人名字写名字，没有写「建立人」', cardWording('accept', true, false, 'alpha').label === '等 alpha 验收' && cardWording('ask', true, false, 'alpha').label === '在问 alpha' && cardWording('accept', true, false, '').label === '等建立人验收' && cardWording('accept', false, true, 'alpha').label === '等你验收');
}
{
  const people = [{ principal: 'person:synthetic-beta', display_name: 'Synthetic beta' }];
  const cases = [['person:synthetic-beta', 'Synthetic beta'], ['person:x', '一位同事'], ['user:pm-a', '一位同事'], ['synthetic:ext-1', '一个外部账号'], ['odoo:42', '一个外部账号'],
    ['mcp:合成会话', 'AI 会话「合成会话」'], ['task-center', '任务中心'], ['https://peer.invalid', '一个对端节点'], ['zone/canvas/team-a', 'team-a'], ['小采 · zone/0a1b2c3d', '小采'], ['zone/0a1b2c3d', '一位 AI 员工'], ['', '']];
  const got = cases.map(([raw]) => waitingLabel(raw, { people }));
  ok('卡片第一行的「谁」不露主体键、外部身份和来源代号：认得的人写显示名，别的说人话', JSON.stringify(got) === JSON.stringify(cases.map((c) => c[1])), JSON.stringify(got));
  ok('对端来源（receiver:）有承接席位写它的名字，没有写「对方团队」', waitingLabel('receiver:zone', { seat: '小运 · zone/11111111' }) === '小运' && waitingLabel('receiver:zone') === '对方团队');
}

ok('服务端给了名字（#657 的 waiting_for_name）就直接用；null、空串才退化', waitingLabel('person:x', { name: '合成同事甲' }) === '合成同事甲' && waitingLabel('person:x', { name: null }) === '一位同事'
  && waitingLabel('person:x', { name: '  ' }) === '一位同事' && waitingLabel('mcp:s1', { name: 'MCP 会话 s1' }) === 'MCP 会话 s1');

{
  // 停太久的事项（#649）：单独一组，不算进「要到别处处理」、不算进等你拍板；总结句另说一句，件数用服务端的 stuck_count
  const NOW = Date.parse('2026-11-13T12:00:00Z');
  const st = (id, since) => ({ source: 'work-items-stuck', source_id: id, category: 'glance', title: '合成事项停住了', waiting_for: '', since, answers: [], object: '', phase: '', link: `/work-items/${id}` });
  const other = { source: 'workbench-events', source_id: 'e1', category: 'glance', title: '', waiting_for: '', since: '', answers: [], object: '', phase: '', link: '' };
  const g = groupCards([st('s1', '2026-11-13 02:00:00'), other, st('s2', '2026-11-12 00:00:00')], (x) => x.answers);
  ok('停太久的单独一组，按停得最久的排；不在「要到别处处理」、不算等你拍板', g.stuck.map((x) => x.source_id).join() === 's2,s1' && g.elsewhere.map((x) => x.source_id).join() === 'e1' && g.now.length === 0 && decideCount([st('s1', '')], (x) => x.answers) === 0 && isStuck({ source: 'work-items-stuck' }) && !isStuck(other), JSON.stringify(g.stuck.map((x) => x.source_id)));
  ok('标签：停了 N 小时；满两天写天；认不出时间只写停太久', stuckLabel('2026-11-13 02:00:00', NOW) === '停了 10 小时' && stuckLabel('2026-11-10 12:00:00', NOW) === '停了 3 天' && stuckLabel('2026-11-11 13:00:00', NOW) === '停了 47 小时' && stuckLabel('', NOW) === '停太久' && stuckLabel('不是时间', NOW) === '停太久');
  ok('件数：服务端给的（含超出上限没列的）为准；没给或比列出来的少按列出来的', stuckTotal(12, 3) === 12 && stuckTotal(null, 3) === 3 && stuckTotal(undefined, 2) === 2 && stuckTotal(1, 3) === 3 && stuckTotal(NaN, 1) === 1);
  ok('总结句：停太久的另说一句，排在最后', decideLine(2, 1, 3, 4) === '有 2 件等你拍板。另有 3 件别人的事你可以代办，1 件要到别处处理，4 件停太久。' && decideLine(0, 0, 0, 2) === '眼下没有要你当场拍板的，另有 2 件停太久。' && decideLine(1, 0, 0, 0) === '有 1 件等你拍板。');
  ok('#1087 第四项：已折叠的陈旧 SOP 运行在总结句里单独说明，不混入活跃「要到别处处理」计数',
    decideLine(0, 0, 0, 0, 77) === '眼下没有要你当场拍板的，另有 77 件陈旧 SOP 运行（已折叠）。'
    && decideLine(2, 1, 0, 0, 5) === '有 2 件等你拍板。另有 1 件要到别处处理，5 件陈旧 SOP 运行（已折叠）。');
}
ok('AI 员工的提问没列全（#720）：只认 sources[\'seat-asks\'].more 严格为 true；没有、不是 true、形状不对都当列全', seatAsksMore({ 'seat-asks': { more: true } }) && !seatAsksMore({ 'seat-asks': { more: 'true' } }) && !seatAsksMore({ 'seat-asks': {} }) && !seatAsksMore({ other: { more: true } }) && !seatAsksMore(null) && !seatAsksMore([]));
ok('没列全的那句：说清只列了最早的一批、还有更多，不说接口和条数上限', SEAT_ASKS_MORE.includes('还有更多') && !/接口|1000|上限|seat/.test(SEAT_ASKS_MORE));

// 「关注」读不到（docs/attention-first-pass.md P1）：不说「没有要你拍板的」，读到过就带上多久以前
{
  const T = Date.parse('2026-12-18T12:00:00Z');
  ok('读不到：没读到过只说读不到；刚读到过写「刚才」，过了几分钟写几分钟前；都不说「没有」',
    decideFailed(null, T) === '等你拍板的事这会儿读不到。' && decideFailed(T - 20_000, T) === '等你拍板的事这会儿读不到（上次读到是刚才）。'
    && decideFailed(T - 5 * 60_000 - 1, T) === '等你拍板的事这会儿读不到（上次读到是 5 分钟前）。'
    && ![decideFailed(null, T), decideFailed(T, T)].some((t) => t.includes('没有')));
  ok('没登录不说「没有」', !DECIDE_SIGNED_OUT.includes('没有'));
}

// 生命周期全景清退（属主 2026-12-21）：首页、事项页不再读生命周期，相关文件删掉；总结句不再提「几条线在走」「红色格子」
{
  const web = (rel) => new URL('../web/src/' + rel, import.meta.url);
  const home = readFileSync(web('pages/Home.tsx'), 'utf8');
  ok('清退：首页不再引生命周期的读取和状态框，也不画「在走的线」表、不留点格筛选',
    !/from '\.\.\/(lifecycle-view|components\/LifecycleStatus)'/.test(home) && !/useLifecycleData|readHomepageLines|home-grid|home-cell|toggleFocus|filterAttention/.test(home));
  // 属主 2026-12-23：「安排一件事」先收起入口，记录留着。接口照旧，由 work-item-arrange-test 守
  ok('收起：首页、驾驶舱没有「安排一件事」的入口，只给它用的页面代码删掉了', [home, readFileSync(web('pages/Cockpit.tsx'), 'utf8')].every((x) => !/ArrangeDrawer|>[^<]*安排一件事</.test(x))
    && ['components/ArrangeDrawer.tsx', 'arrange-view.ts', 'components/attachments.css'].every((f) => !existsSync(web(f))));
  ok('清退：只给生命周期用的三个文件删掉了', ['lifecycle-view.ts', 'components/LifecycleStatus.tsx', 'pages/LifecycleOverview.tsx'].every((f) => !existsSync(web(f))));
  ok('清退：首页模块里行、格子、点格筛选、线路说法都不在了', ['buildRows', 'splitRows', 'stageColumns', 'panoramaType', 'summaryLine', 'downLine', 'failedLine', 'LINES_DOWN', 'toggleFocus', 'filterAttention', 'daysLabel', 'objectLabel'].every((k) => !(k in homeView)));
  ok('清退：总结句不再说「几条线在走」「红色标出来的格子」', !decideLine(3, 1, 2, 1, 1).includes('线在走') && !decideLine(3, 0).includes('格子') && decideLine(3, 0) === '有 3 件等你拍板。');
  const files = [];
  const walk = (dir) => { for (const n of readdirSync(dir)) { const f = dir + '/' + n; if (statSync(f).isDirectory()) walk(f); else if (/\.(ts|tsx)$/.test(n)) files.push(f); } };
  walk(new URL('../web/src', import.meta.url).pathname);
  const readers = files.filter((f) => /\/api\/lifecycle\b|getLifecycle(NameSources)?\(|lifecycleNames\(/.test(readFileSync(f, 'utf8')));
  ok('清退：前端没有哪个文件再读 /api/lifecycle（事项列表、事项详情也不再取线和阶段的名字）', files.length > 50 && readers.length === 0, readers.join(' '));
}
console.log(`\nhome-ui-unit: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
