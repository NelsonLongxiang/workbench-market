#!/usr/bin/env node
/** 全景首页的纯函数单测（web/src/home-view.ts）：进全景的类型、列、每格状态与待定件数、终态的线、总结句、问候、点格筛选。
 *  数据形状照生命周期只读接口（/api/lifecycle/stages、objects）；全是合成值。 */
import { cleanWho, seatLabel, teamLabel, waitingLabel } from '../web/src/people.ts';
import { SEAT_ASKS_MORE, answerChoices, decideCount, groupCards, isMine, isStuck, seatAsksMore, stuckLabel, stuckTotal } from '../web/src/attention-view.ts';
import { cardWording, splitAskTitle, buildRows, splitRows, daysLabel, filterAttention, greeting, objectLabel, panoramaType, stageColumns, summaryLine, decideLine, toggleFocus, decideFailed, failedLine, DECIDE_SIGNED_OUT } from '../web/src/home-view.ts';
import { historicalLifecycleSnapshot, lifecycleAttemptText, lifecycleRetryAt, lifecycleRetryLabel, readHomepageLines, readLifecycleBoard } from '../web/src/lifecycle-view.ts';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); } };

const pd = { type: 'pd', name: '产品', panorama_row: true, parent_type: null, flags: [{ code: 'fl_hold_01', name: '搁置' }],
  stages: [{ code: 'st_3', name: '三', order: 3, terminal: false }, { code: 'st_1', name: '一', order: 1, terminal: false }, { code: 'st_2', name: '二', order: 2, terminal: false }, { code: 'st_x', name: '取消', order: 9, terminal: true }] };
const po = { ...pd, type: 'po', panorama_row: false };
ok('进全景的只有 panorama_row 的类型', panoramaType([po, pd])?.type === 'pd' && panoramaType([po]) === null);
ok('列：非终态阶段按 order 排', stageColumns(pd).map((s) => s.code).join() === 'st_1,st_2,st_3');

const obj = (id, stage, extra = {}) => ({ id, type: 'pd', name: null, stage, since: null, days: null, parents: [], flags: [], ...extra });
const att = (object, phase) => ({ source: 'work-items', source_id: object + phase, category: 'accept', title: '', waiting_for: '', since: '', answers: [], object, phase, link: '' });
const rows = buildRows(pd, [obj('a', 'st_2', { days: 3, flags: ['fl_hold_01'] }), obj('b', 'st_x'), obj('c', 'st_unknown'), { ...obj('d', 'st_1'), type: 'po' }], [att('a', 'st_2'), att('a', 'st_2'), att('b', 'st_1')]);
ok('只出这一类的对象', rows.map((r) => r.id).join() === 'a,b,c');
ok('之前已走完、这一步走到、之后没到', rows[0].cells.map((c) => c.state).join() === 'past,current,future');
ok('格子上的待定件数按 object + phase 对', rows[0].cells.map((c) => c.pending).join() === '0,2,0' && rows[0].pending === 2);
ok('标记换成显示名', rows[0].flags.join() === '搁置');
ok('结束的线：不知道停在哪，一律不标已走完；行上标终态名', rows[1].terminal && rows[1].stageName === '取消' && rows[1].cells.every((c) => c.state === 'future'));
const sp = splitRows(rows);
ok('结束的线收到表底下，不进表', sp.active.map((r) => r.id).join() === 'a,c' && sp.ended.map((r) => r.id).join() === 'b');
ok('不认识的阶段码：不猜，一律没到', rows[2].cells.every((c) => c.state === 'future'));
ok('名字为空显示 id', objectLabel({ id: 'x-1', name: null }) === 'x-1' && objectLabel({ id: 'x-1', name: ' ' }) === 'x-1' && objectLabel({ id: 'x-1', name: '甲' }) === '甲');
ok('天数：null 显示未知', daysLabel(null) === '天数未知' && daysLabel(9) === '已 9 天');
ok('总结：只数进行中的线，件数按「关注」给你的条数，有红格时指一句', summaryLine(rows, 3) === '公司现在有 2 条线在走，有 3 件等你拍板——红色标出来的格子就是。', summaryLine(rows, 3));
ok('总结：有待办但对不上格子时不提红格', summaryLine(buildRows(pd, [obj('a', 'st_1')], []), 5) === '公司现在有 1 条线在走，有 5 件等你拍板。');
ok('总结：没有待办换一句', summaryLine(buildRows(pd, [obj('a', 'st_1')], []), 0) === '公司现在有 1 条线在走，眼下没有要你拍板的。');
ok('卡片的谁：去前缀、系统来源说人话；对端来源没有承接写「一位 AI 员工」（不露区名）', cleanWho('receiver:zone') === '一位 AI 员工' && cleanWho('human:root-admin') === 'root-admin' && cleanWho('market') === '市场' && cleanWho('mcp:s1') === 's1');
ok('卡片说法：非管理员看到的是自己的；管理员替建立人代办', cardWording('accept', false).label === '等你验收' && !cardWording('accept', false).proxy && cardWording('accept', true).label === '等建立人验收' && cardWording('accept', true).proxy && cardWording('ask', true).label === '在问建立人' && cardWording('glance', true).label === '等你过目' && !cardWording('glance', true).proxy);
ok('问候按时段，有名字带名字', greeting(9, 'alpha') === '早上好，alpha。' && greeting(15, null) === '下午好。' && greeting(21, 'b') === '晚上好，b。');
const f1 = toggleFocus(null, { object: 'a', stage: 'st_2' });
ok('点格筛选：点一格只看这一格，再点同一格回到全部', f1?.object === 'a' && toggleFocus(f1, { object: 'a', stage: 'st_2' }) === null && toggleFocus(f1, { object: 'b', stage: 'st_1' })?.object === 'b');
ok('筛选：按 object + phase', filterAttention([att('a', 'st_2'), att('b', 'st_1')], f1).length === 1 && filterAttention([att('a', 'st_2')], null).length === 1);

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
ok('筛选要同时看线和这一步：同一条线两个阶段各一条，点其中一格只剩那一条', (() => { const two = [att('a', 'st_1'), att('a', 'st_2')]; const r1 = filterAttention(two, { object: 'a', stage: 'st_1' }); const r2 = filterAttention(two, { object: 'a', stage: 'st_2' }); return r1.length === 1 && r1[0].phase === 'st_1' && r2.length === 1 && r2[0].phase === 'st_2' && filterAttention(two, { object: 'b', stage: 'st_1' }).length === 0; })());
ok('不认识的类别写中性的「等你处理」，不露代号', cardWording('stuck', false).label === '等你处理' && cardWording('team-unclaimed', true).label === '等你处理' && !cardWording('stuck', true).proxy);
ok('总结只数能当场办的，要到别处处理的另说一句', summaryLine(buildRows(pd, [obj('a', 'st_1')], []), 2, 2) === '公司现在有 1 条线在走，有 2 件等你拍板。另有 2 件要到别处处理。' && decideLine(0, 3) === '眼下没有要你当场拍板的，另有 3 件要到别处处理。' && decideLine(0, 0) === '眼下没有要你拍板的。' && decideLine(4, 0) === '有 4 件等你拍板。');
ok('卡片说法只看条目的 mine：轮到你不算代办（管理员也是）；不轮到你才是代办；没带 mine 才按管理员推', cardWording('accept', true, true).label === '等你验收' && !cardWording('accept', true, true).proxy && cardWording('accept', false, false).proxy && cardWording('accept', false, false).label === '等建立人验收' && cardWording('ask', true, undefined).proxy && !cardWording('ask', false, undefined).proxy);
{
  const it = (id, category, mine, answers = ['a']) => ({ source: 'work-items', source_id: id, category, title: '', waiting_for: '', since: '', answers, object: '', phase: '', link: '', ...(mine === undefined ? {} : { mine }) });
  const items = [it('m1', 'glance', true), it('p1', 'accept', false), it('p2', 'ask', false), it('e1', 'review', true, []), it('old', 'accept', undefined)];
  const g = groupCards(items, (x) => x.answers);
  ok('三组：轮到你能当场办的 / 别人的事你能代办的 / 要到别处处理的', g.now.map((x) => x.source_id).join() === 'old,m1' && g.proxy.map((x) => x.source_id).join() === 'p2,p1' && g.elsewhere.map((x) => x.source_id).join() === 'e1', JSON.stringify([g.now.map((x) => x.source_id), g.proxy.map((x) => x.source_id)]));
  ok('「等你拍板」的件数：角标、总结句、卡片区同一个数——轮到你且能当场办的', decideCount(items, (x) => x.answers) === g.now.length && decideCount(items, (x) => x.answers) === 2 && isMine({}) && !isMine({ mine: false }));
  ok('总结句：代办的、别处处理的各说一句，不算进等你拍板', decideLine(2, 1, false, 3) === '有 2 件等你拍板。另有 3 件别人的事你可以代办，1 件要到别处处理。' && decideLine(0, 0, false, 2) === '眼下没有要你当场拍板的，另有 2 件别人的事你可以代办。' && decideLine(1, 2) === '有 1 件等你拍板。另有 2 件要到别处处理。');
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
  ok('总结句：停太久的另说一句，排在最后', decideLine(2, 1, false, 3, 4) === '有 2 件等你拍板。另有 3 件别人的事你可以代办，1 件要到别处处理，4 件停太久。' && decideLine(0, 0, false, 0, 2) === '眼下没有要你当场拍板的，另有 2 件停太久。' && decideLine(1, 0, false, 0, 0) === '有 1 件等你拍板。');
  ok('全景的总结句也带停太久', summaryLine(buildRows(pd, [obj('a', 'st_1')], []), 1, 0, 0, 5) === '公司现在有 1 条线在走，有 1 件等你拍板。另有 5 件停太久。');
  ok('#1087 第四项：已折叠的陈旧 SOP 运行在总结句里单独说明，不混入活跃「要到别处处理」计数',
    decideLine(0, 0, false, 0, 0, 77) === '眼下没有要你当场拍板的，另有 77 件陈旧 SOP 运行（已折叠）。'
    && decideLine(2, 1, false, 0, 0, 5) === '有 2 件等你拍板。另有 1 件要到别处处理，5 件陈旧 SOP 运行（已折叠）。'
    && summaryLine(buildRows(pd, [obj('a', 'st_1')], []), 1, 2, 0, 0, 9) === '公司现在有 1 条线在走，有 1 件等你拍板。另有 2 件要到别处处理，9 件陈旧 SOP 运行（已折叠）。');
}
ok('AI 员工的提问没列全（#720）：只认 sources[\'seat-asks\'].more 严格为 true；没有、不是 true、形状不对都当列全', seatAsksMore({ 'seat-asks': { more: true } }) && !seatAsksMore({ 'seat-asks': { more: 'true' } }) && !seatAsksMore({ 'seat-asks': {} }) && !seatAsksMore({ other: { more: true } }) && !seatAsksMore(null) && !seatAsksMore([]));
ok('没列全的那句：说清只列了最早的一批、还有更多，不说接口和条数上限', SEAT_ASKS_MORE.includes('还有更多') && !/接口|1000|上限|seat/.test(SEAT_ASKS_MORE));
const stagesReply = { status: 200, body: { ok: true, types: [pd] } };
const objectsReply = (items = [], next_cursor = null, extra = {}) => ({ status: 200, body: { ok: true, items, next_cursor, ...extra } });
const linesOf = (...replies) => readHomepageLines(async () => replies.shift());
let lines = await linesOf(stagesReply, objectsReply());
ok('生命周期：完整对象空页才确认空，保留筛选类型', lines.kind === 'ok' && lines.value.objects.length === 0 && lines.value.type.type === 'pd');
lines = await linesOf(stagesReply, objectsReply([obj('a', 'st_2')], 'page-2'), { status: 0, body: null });
ok('生命周期：第二页超时保未知，已经取得的行不冒充完整值', lines.kind === 'unknown' && !('value' in lines));
lines = await linesOf(stagesReply, objectsReply([], 'repeat'), objectsReply([], 'repeat'));
ok('生命周期：重复游标保持未知', lines.kind === 'unknown');
lines = await linesOf(stagesReply, objectsReply([obj('a', 'st_2')], 'next'), objectsReply([obj('a', 'st_2')]));
ok('生命周期：跨页重复对象保持未知', lines.kind === 'unknown');
lines = await linesOf(stagesReply, objectsReply([], null, { stale: true, as_of: '2026-11-27T10:00:00Z', last_ok: '2026-11-27T09:59:00Z' }));
ok('生命周期：旧快照保留 as_of 与 last_ok，状态不能是真零', lines.kind === 'stale' && lines.time.asOf === '2026-11-27T10:00:00.000Z' && lines.time.lastOk === '2026-11-27T09:59:00.000Z');
const readBoard = (status, body, requestId) => readLifecycleBoard(async () => ({ status, body, requestId }), 'board');
const board = (summary, extra = {}) => ({ ok: true, data: { products: [], summary: { by_stage: {}, products: 0, sources_stale: 0, ...summary }, ...extra } });
ok('全景：确认的计数0和非空摘要互斥；缺结构不当0', (await readBoard(200, board())).kind === 'ok'
  && (await readBoard(200, board({ by_stage: { preparing: 1 } }))).kind === 'unknown'
  && (await readBoard(200, { ok: true, data: { summary: { products: 0 } } })).kind === 'unknown');
ok('全景：数据源过期和显式 stale 各自触发过期态', (await readBoard(200, board({ sources_stale: 1 }))).kind === 'stale'
  && (await readBoard(200, board({}, { sources: [{ stale: true }] }))).kind === 'stale');
ok('全景：结构化依赖失败不走空态，未知错误保留请求编号', (await readBoard(200, { ok: false, error: { code: 'NOT_REGISTERED' } })).kind === 'unavailable'
  && (await readBoard(500, { ok: true }, 'trace-001')).requestId === 'trace-001');
const retryStart = Date.parse('2026-11-27T10:00:00Z');
ok('Retry-After：支持相对秒和HTTP绝对日期，忽略过去日期', lifecycleRetryAt('3', retryStart) === retryStart + 3000
  && lifecycleRetryAt('Fri, 27 Nov 2026 10:00:02 GMT', retryStart) === retryStart + 2000
  && lifecycleRetryAt('Fri, 27 Nov 2026 09:59:59 GMT', retryStart) === undefined);

// 过期但带成功时间（last_ok）的快照：才算「上次成功结果」
const lifecycleView0 = await import('../web/src/lifecycle-view.ts');
const staleAt = (value, asOf, lastOk = '2026-11-27T09:59:00Z') => ({ kind: 'stale', value, time: { asOf, lastOk, stale: true } });
const older = staleAt(7, '2026-11-27T10:00:00Z');
const newer = staleAt(8, '2026-11-27T10:01:00Z');
const cached = { value: 3, time: { asOf: '2026-11-27T10:00:30Z', stale: false } };
ok('F1 首访使用完整过期响应，保留其数据时间', historicalLifecycleSnapshot(older, null) === older);
ok('F1 选更新的历史，时间相同时保留最近完整实时读取', historicalLifecycleSnapshot(older, cached) === cached
  && historicalLifecycleSnapshot(newer, cached) === newer
  && historicalLifecycleSnapshot(staleAt(0, cached.time.asOf), cached) === cached);
const neverOk = { kind: 'stale', value: 0, time: { asOf: '2026-12-07T18:00:00Z', stale: true } };
ok('#1088 过期且没有 last_ok（从未成功）不算上次成功结果：首访无历史，会话内有成功读过的就用那次',
  historicalLifecycleSnapshot(neverOk, null) === null && historicalLifecycleSnapshot(neverOk, cached) === cached);
ok('#1088 上次成功时刻：过期快照只认 last_ok，as_of 不冒充；会话内成功读的（不 stale）用其数据时点',
  lifecycleView0.lifecycleSuccessTime({ asOf: 'A', lastOk: 'L', stale: true }) === 'L' && lifecycleView0.lifecycleSuccessTime({ asOf: 'A', stale: true }) === undefined
    && lifecycleView0.lifecycleSuccessTime({ asOf: 'A', stale: false }) === 'A');
ok('F1 未知或无权时不渲染任何之前的历史', ['unknown', 'login', 'forbidden'].every(kind => historicalLifecycleSnapshot({ kind }, cached) === null));

// ---------- #1088 重试反馈：倒数与「最后尝试」 ----------
{
  const t0 = Date.UTC(2026, 11, 7, 9, 0, 0);
  ok('#1088 重试按钮字：无 Retry-After 或已到时写「重试」；90 秒内按秒向上取整倒数；以上按分钟',
    lifecycleRetryLabel(undefined, t0) === '重试' && lifecycleRetryLabel(t0, t0) === '重试' && lifecycleRetryLabel(t0 - 1, t0) === '重试'
      && lifecycleRetryLabel(t0 + 1, t0) === '1 秒后可重试' && lifecycleRetryLabel(t0 + 2000, t0) === '2 秒后可重试'
      && lifecycleRetryLabel(t0 + 90_000, t0) === '90 秒后可重试' && lifecycleRetryLabel(t0 + 90_001, t0) === '2 分钟后可重试'
      && lifecycleRetryLabel(t0 + 600_000, t0) === '10 分钟后可重试');
  const local = new Date(2026, 11, 7, 7, 5, 30).getTime();
  ok('#1088 最后尝试：本地时刻 HH:MM 补零；没有或不是有限数不显示',
    lifecycleAttemptText(local) === '最后尝试 07:05' && lifecycleAttemptText(undefined) === null && lifecycleAttemptText(NaN) === null);

  // 执行真实 LifecycleStatus：守住按钮字、禁用和「最后尝试」接线
  const { createRequire } = await import('node:module');
  const { readFileSync } = await import('node:fs');
  const vm = (await import('node:vm')).default;
  const lifecycleView = await import('../web/src/lifecycle-view.ts');
  const ts = createRequire(new URL('../web/package.json', import.meta.url))('typescript');
  const src = readFileSync(new URL('../web/src/components/LifecycleStatus.tsx', import.meta.url), 'utf8');
  const jsx = (type, props) => ({ type, props: props ?? {} });
  const modules = {
    react: { useState: (i) => [typeof i === 'function' ? i() : i, () => {}], useEffect() {} },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-router-dom': { useLocation: () => ({ pathname: '/', search: '' }) },
    antd: { Button: 'Button', Skeleton: 'Skeleton', Typography: { Text: 'Text', Paragraph: 'Paragraph' } },
    '../api': { getLifecycle: () => { throw Error('HTTP is outside this fixture'); } },
    '../home-view': { LINES_DOWN: '线路数据暂不可用' },
    '../login-href': { loginHref: () => '/login' },
    '../lifecycle-view': lifecycleView,
  };
  const exp = {};
  vm.runInNewContext(ts.transpile(src, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX }), {
    exports: exp, Date, Math, String, Number, window: { setTimeout, clearTimeout }, require: (n) => { if (!(n in modules)) throw Error('unexpected import: ' + n); return modules[n]; },
  });
  const walk = (r) => Array.isArray(r) ? r.flatMap(walk) : r && typeof r === 'object' ? [r, ...walk(r.props?.children)] : [];
  const say = (r) => Array.isArray(r) ? r.map(say).join('') : r && typeof r === 'object' ? say(r.props?.children) : typeof r === 'string' || typeof r === 'number' ? String(r) : '';
  const view = (result, attemptedAt) => walk(exp.LifecycleStatus({ result, loading: false, admin: false, retry: () => {}, label: '在走的线', attemptedAt }));
  const by = (tree, id) => tree.find((n) => n.props?.['data-testid'] === id);
  const waiting = view({ kind: 'unavailable', retryAt: Date.now() + 2500, requestId: 'trace-1088' }, local);
  const btn = by(waiting, 'lifecycle-retry');
  ok('#1088 组件实际渲染：503 带 Retry-After 时按钮倒数并禁用，写「最后尝试」，保留请求编号',
    btn?.props.disabled === true && /^[23] 秒后可重试$/.test(say(btn)) && say(by(waiting, 'lifecycle-attempted')) === '最后尝试 07:05'
      && waiting.some((n) => say(n) === '请求编号：trace-1088'), say(btn));
  const ready = view({ kind: 'unknown' }, local);
  ok('#1088 组件实际渲染：没有 Retry-After 时按钮写「重试」可点，仍写最后尝试', by(ready, 'lifecycle-retry')?.props.disabled === false && say(by(ready, 'lifecycle-retry')) === '重试' && !!by(ready, 'lifecycle-attempted'));
  const okView = view({ kind: 'ok', value: {}, time: { stale: false } }, local);
  const viewLast = (result, last) => walk(exp.LifecycleStatus({ result, loading: false, admin: false, retry: () => {}, label: '生命周期对象', attemptedAt: local, last }));
  const sec = (tree) => tree.find((n) => n.props?.['data-testid'] === 'lifecycle-state');
  const never = viewLast({ kind: 'stale', value: { products: 0 }, time: { asOf: '2026-12-07T18:00:00.000Z', stale: true } }, undefined);
  const neverText = say(sec(never));
  ok('#1088 从未成功：写「还没有成功同步过」，不写过期、上次成功、数量与任何时间，KPI 为「—」，仍写最后尝试',
    sec(never).props['data-history'] === 'never' && neverText.includes(exp.NEVER_SUCCEEDED) && !neverText.includes('过期') && !neverText.includes('上次成功')
      && !neverText.includes('2026') && say(by(never, 'lifecycle-kpi')) === '—' && say(by(never, 'lifecycle-attempted')) === '最后尝试 07:05', neverText);
  const oldTime = { asOf: '2026-12-07T18:00:00.000Z', lastOk: '2026-12-01T08:00:00.000Z', stale: true };
  const old = viewLast({ kind: 'stale', value: { products: 0 }, time: oldTime }, { count: 0, time: oldTime });
  const oldText = say(sec(old));
  ok('#1088 过期有旧值：括号里是成功时间 last_ok，as_of 只作「数据时点」标注、不冒充成功时间',
    sec(old).props['data-history'] === 'old' && oldText.includes('数据已过期，以下为上次成功结果（上次成功 2026-12-01T08:00:00.000Z）')
      && oldText.includes('上次成功数量：0 · 数据时点 2026-12-07T18:00:00.000Z') && !oldText.includes('（上次成功 2026-12-07T18'), oldText);
  ok('#1088 组件实际渲染：正常（空）与登录态不出重试与最后尝试', !by(okView, 'lifecycle-retry') && !by(okView, 'lifecycle-attempted') && !by(view({ kind: 'login' }, local), 'lifecycle-attempted'));

  // #1088 管理员看到错误码：只取码，不带 reason 原文
  const { lifecycleFailureCode } = lifecycleView;
  ok('#1088 错误码：外层 error 与 reason 里 denied 后的内层码合写；只有一个就写一个；坏格式和原文不进来',
    lifecycleFailureCode({ error: 'lc_unavailable', reason: 'lc stages denied：NOT_REGISTERED 树里没有 reg-api-codes-v3 /srv/x' }) === 'lc_unavailable（NOT_REGISTERED）'
      && lifecycleFailureCode({ error: 'NOT_REGISTERED' }) === 'NOT_REGISTERED'
      && lifecycleFailureCode({ error: { code: 'lc_timeout' } }) === '（未登记的错误码）'
      && lifecycleFailureCode({ code: 'lc_unavailable', reason: 'denied: NOT_REGISTERED' }) === 'lc_unavailable（NOT_REGISTERED）'
      && lifecycleFailureCode({ error: 'NOT_REGISTERED', reason: 'lc stages denied：NOT_REGISTERED' }) === 'NOT_REGISTERED'
      && lifecycleFailureCode({ reason: 'lc stages denied：NOT_REGISTERED' }) === 'NOT_REGISTERED'
      && lifecycleFailureCode({ reason: 'lc stages denied：TIMEOUT_UPSTREAM' }) === undefined
      && lifecycleFailureCode({ error: 'has space <script>', reason: 'no code here /srv/secret' }) === undefined
      && lifecycleFailureCode({ error: 'PRIVATE-CANARY' }) === undefined && lifecycleFailureCode({ error: 'MixedCase_x' }) === undefined);
  // #1337 评审 F1：reason 里的内层码不能截取任意文字的前缀，也不能整段照出令牌样的大写文字
  ok('#1088 错误码（F1）：内层码要紧跟结尾或分隔符，且只认已知拒绝码；连字符、句点、令牌样文字都只留外层码',
    lifecycleFailureCode({ error: 'lc_unavailable', reason: 'denied: PRIVATE-CANARY' }) === 'lc_unavailable'
      && lifecycleFailureCode({ error: 'lc_unavailable', reason: 'denied: SECRETTOKEN.abc' }) === 'lc_unavailable'
      && lifecycleFailureCode({ error: 'lc_unavailable', reason: 'denied: SK_LIVE_51HXYZABCDEFG' }) === 'lc_unavailable'
      && lifecycleFailureCode({ error: 'lc_unavailable', reason: 'denied: NOT_REGISTERED-extra' }) === 'lc_unavailable'
      && lifecycleFailureCode({ error: 'lc_unavailable', reason: 'registry denied: NOT_REGISTERED' }) === 'lc_unavailable（NOT_REGISTERED）'
      && lifecycleFailureCode({ error: 'lc_unavailable', reason: '（lc stages denied：NOT_REGISTERED）' }) === 'lc_unavailable（NOT_REGISTERED）'
      && lifecycleFailureCode({ error: 'lc_unavailable', reason: 'denied：NOT_REGISTERED，树里没有码表' }) === 'lc_unavailable（NOT_REGISTERED）'
      && lifecycleFailureCode({ reason: 'denied: SECRET_TOKEN_ABC' }) === undefined
      && lifecycleFailureCode({ error: 'x'.repeat(41) }) === undefined
      && lifecycleFailureCode('lc_unavailable') === undefined && lifecycleFailureCode(null) === undefined);
  // #1337 复审 7478461858 非阻断：外层码也只照出允许表里的已知码
  const { LIFECYCLE_OUTER_CODES, UNLISTED_CODE_TEXT } = lifecycleView;
  ok('#1088 错误码（外层允许表）：表里只有 lc_unavailable 与 NOT_REGISTERED；表外格式像码的写「（未登记的错误码）」，不照出原值',
    JSON.stringify([...LIFECYCLE_OUTER_CODES].sort()) === JSON.stringify(['NOT_REGISTERED', 'lc_unavailable']) && UNLISTED_CODE_TEXT === '（未登记的错误码）'
      && lifecycleFailureCode({ error: 'deadbeefcafe0123456789abcdef0123' }) === '（未登记的错误码）'
      && lifecycleFailureCode({ code: 'sk_live_abcdef123456' }) === '（未登记的错误码）'
      && lifecycleFailureCode({ error: { code: 'session_token_x9y8z7' } }) === '（未登记的错误码）'
      && lifecycleFailureCode({ error: 'SECRETTOKENVALUE' }) === '（未登记的错误码）'
      && lifecycleFailureCode({ error: 'NOT_REGISTERED' }) === 'NOT_REGISTERED' && lifecycleFailureCode({ code: 'lc_unavailable' }) === 'lc_unavailable');
  ok('#1088 错误码（外层允许表）：外层表外、内层是已知拒绝码时只写内层码；格式都不像码时仍不出',
    lifecycleFailureCode({ error: 'lc_internal_detail', reason: 'denied: NOT_REGISTERED' }) === 'NOT_REGISTERED'
      && lifecycleFailureCode({ error: 'deadbeefcafe0123456789abcdef0123', reason: 'denied: SECRET_TOKEN_ABC' }) === '（未登记的错误码）'
      && lifecycleFailureCode({ error: '0123456789abcdef' }) === undefined && lifecycleFailureCode({ error: 'has space' }) === undefined);
  const lines503 = await readHomepageLines(async () => ({ status: 503, body: { error: 'lc_unavailable', reason: 'lc stages denied：NOT_REGISTERED PRIVATE-CANARY' }, requestId: 'trace-1088' }));
  ok('#1088 错误码：503 读线路时失败结果带上码，原文不进结果', lines503.kind === 'unavailable' && lines503.code === 'lc_unavailable（NOT_REGISTERED）' && !JSON.stringify(lines503).includes('PRIVATE-CANARY'), JSON.stringify(lines503));
  const viewAs = (result, admin) => walk(exp.LifecycleStatus({ result, loading: false, admin, retry: () => {}, label: '在走的线' }));
  const failed = { kind: 'unavailable', requestId: 'trace-1088', code: 'lc_unavailable（NOT_REGISTERED）' };
  const unknownLeak = await readHomepageLines(async () => ({ status: 200, body: { ok: false, error: 'lc_internal_detail' } }));
  ok('#1088 错误码只跟不可用态：200 但 ok:false 的未知态不带码', unknownLeak.kind === 'unknown' && !('code' in unknownLeak), JSON.stringify(unknownLeak));
  ok('#1088 组件实际渲染：管理员在不可用态看到「错误码：…」；普通人、未知态、登录态与无码时都不出',
    say(by(viewAs(failed, true), 'lifecycle-code')) === '错误码：lc_unavailable（NOT_REGISTERED）'
      && !by(viewAs({ ...failed, kind: 'unknown' }, true), 'lifecycle-code')
      && !by(viewAs(failed, false), 'lifecycle-code')
      && !by(viewAs({ ...failed, kind: 'login' }, true), 'lifecycle-code')
      && !by(viewAs({ kind: 'unavailable', requestId: 'x' }, true), 'lifecycle-code'));
}

// 「关注」读不到（docs/attention-first-pass.md P1）：不说「没有要你拍板的」，读到过就带上多久以前
{
  const T = Date.parse('2026-12-18T12:00:00Z');
  ok('读不到：没读到过只说读不到；刚读到过写「刚才」，过了几分钟写几分钟前；都不说「没有」',
    decideFailed(null, T) === '等你拍板的事这会儿读不到。' && decideFailed(T - 20_000, T) === '等你拍板的事这会儿读不到（上次读到是刚才）。'
    && decideFailed(T - 5 * 60_000 - 1, T) === '等你拍板的事这会儿读不到（上次读到是 5 分钟前）。'
    && ![decideFailed(null, T), decideFailed(T, T)].some((t) => t.includes('没有')));
  const rows = buildRows(pd, [obj('a', 'st_1')], []);
  ok('读不到的总结句：表读到了照样说几条线在走；没登录不说「没有」',
    failedLine(rows, null, T) === '公司现在有 1 条线在走，等你拍板的事这会儿读不到。' && failedLine(null, null, T) === '等你拍板的事这会儿读不到。'
    && !DECIDE_SIGNED_OUT.includes('没有'), failedLine(rows, null, T));
}
console.log(`\nhome-ui-unit: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
