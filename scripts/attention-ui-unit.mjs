#!/usr/bin/env node
/** 「关注」页、事项页的纯函数单测（阶段八 8d，web/src/attention-view.ts）：等了多久、排序、日志一行的说明。 */
import {
  STALE_UNASSIGNED_SOP_DAYS,
  STALE_UNASSIGNED_SOP_MS,
  attentionSourceWarnings,
  answerFailure,
  attentionReadState,
  answerChoices,
  answerRoute,
  byWaited,
  describe,
  isStaleUnassignedSopRun,
  splitElsewhereStale,
  waited,
} from '../web/src/attention-view.ts';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); } };
const NOW = Date.parse('2026-11-11T12:00:00Z');
ok('降级提示使用所有失败来源的标签，不暴露错误码，权限不可见不算失败', JSON.stringify(attentionSourceWarnings({
  tasks: { label: '任务中心收件', visible: true, error: 'tasks_source_unavailable' },
  team: { label: '团队健康', visible: false, error: 'team_source_unavailable' },
  hidden: { label: '对本用户不可见', visible: false },
  ready: { label: '正常来源', visible: true },
})) === '["任务中心收件暂时取不到","团队健康暂时取不到"]');
ok('旧响应没有来源状态时不显示提示', attentionSourceWarnings(undefined).length === 0);

ok('等了多久：分钟、小时、天', waited('2026-11-11 11:30:00', NOW) === '30 分钟' && waited('2026-11-11T09:00:00Z', NOW) === '3 小时' && waited('2026-11-08 12:00:00', NOW) === '3 天');
ok('等了多久：空的显示「—」，认不出的原样', waited('', NOW) === '—' && waited('不是时间', NOW) === '不是时间');
ok('等了多久：未来的时间不显示负数', waited('2026-11-12 00:00:00', NOW) === '0 分钟');
const it = (id, since) => ({ source: 's', source_id: id, category: 'ask', title: id, waiting_for: '', since, answers: [], object: '', phase: '', link: '' });
const sorted = byWaited([it('none', ''), it('new', '2026-11-11 11:00:00'), it('old', '2026-11-01 00:00:00'), it('bad', '坏'), it('mid', '2026-11-05T00:00:00Z')]).map((x) => x.source_id);
ok('排序：等得最久的在前；不知道从何时等的排最后、保持原来的先后', JSON.stringify(sorted) === '["old","mid","new","none","bad"]', JSON.stringify(sorted));
ok('日志说明：提问、答复、进展、判断', describe({ detail: '{"question":"哪天？"}' }) === '哪天？' && describe({ detail: '{"answer":"1 号","ask_id":"9"}' }) === '1 号' && describe({ detail: '{"status":"ready","summary":"做完了"}' }) === '做完了 · 状态：做完了' && describe({ detail: '{"verdict":"stop","reason":"不在范围"}' }) === '不在范围 · 判断：不做了');
ok('日志说明：未路由、未采信、晚到', describe({ detail: '{"note":"unrouted"}' }) === '没有目标团队' && describe({ detail: '{"note":"untrusted"}' }) === '提交方未验证，收到但未采信' && describe({ detail: '{"outcome":"done","late":true}' }) === '结果：done · 晚到');
ok('日志说明：席位发来的消息、人的回复、人看过（阶段七 R2）——原文在前、加一个标签；别的 note 带 text 不显示', describe({ detail: '{"note":"followup","text":"答复收到，继续处理"}' }) === '答复收到，继续处理 · 席位发来的消息' && describe({ detail: '{"note":"followup-reply","text":"发 apps 仓库"}' }) === '发 apps 仓库 · 人回复了席位的消息' && describe({ detail: '{"note":"followup-read"}' }) === '人看过席位的消息' && describe({ detail: '{"note":"untrusted","text":"不该显示"}' }) === '提交方未验证，收到但未采信');
ok('日志说明：被拒那一行的固定备注不重复显示（原因另有标签）', describe({ detail: '{"note":"收到，未采信"}' }) === '');
ok('日志说明：坏的 detail 当空，不抛', describe({ detail: '{坏' }) === '' && describe({ detail: '' }) === '');

const cr = { source: 'change-requests', category: 'review', answers: ['approve', 'reject'] };
const acc = { source: 'work-items', category: 'accept', answers: ['verify', 'return'] };
const glance = { source: 'work-items', category: 'glance', answers: ['release', 'withdraw'] };
ok('不是管理员：别的来源不给答法和提交按钮（答复入口先过写请求总门），只留「在原页面处理」', answerChoices(false, cr).length === 0 && answerChoices(false, glance).length === 0);
ok('不是管理员：自己「等验收」的事项能答验收、退回，走建立人入口（8e）', JSON.stringify(answerChoices(false, acc)) === '["verify","return"]' && answerRoute(false, acc) === 'creator');
ok('管理员：答法照条目给的列出，都走答复入口', JSON.stringify(answerChoices(true, cr)) === '["approve","reject"]' && answerRoute(true, acc) === 'attention' && answerRoute(true, cr) === 'attention');

ok('建立人（非管理员）能答自己事项上的席位提问，走事项的提问入口', answerChoices(false, { source: 'seat-asks', category: 'ask', answers: ['answer'] }).join() === 'answer' && answerRoute(false, { source: 'seat-asks', category: 'ask' }) === 'ask' && answerRoute(true, { source: 'seat-asks', category: 'ask' }) === 'attention');

// #1087 第四项：陈旧未指派 SOP 运行折叠分组（阈值严格 > 7 天）
{
  const sopItem = (id, title, since, extra = {}) => ({
    source: 'tasks', source_id: `market:run-${id}`, category: 'review', kind: 'sop-run',
    title, waiting_for: 'market', since, answers: [], object: 'demo', phase: '', link: `/sop/demo/?run=${id}`,
    ...extra,
  });
  const exactly7d = new Date(NOW - STALE_UNASSIGNED_SOP_MS).toISOString();
  const over7d = new Date(NOW - STALE_UNASSIGNED_SOP_MS - 1000).toISOString();
  const older10d = '2026-11-01 11:00:00'; // SQLite UTC 格式，10 天前
  const fresh2d = '2026-11-09 12:00:00';

  const staleOld = sopItem(1, 'SOP demo run#1 进行中（未指派）', older10d);
  const staleJustOver = sopItem(2, 'SOP demo run#2 进行中（未指派）', over7d);
  const boundaryExact7d = sopItem(3, 'SOP demo run#3 进行中（未指派）', exactly7d);
  const freshRun = sopItem(4, 'SOP demo run#4 进行中（未指派）', fresh2d);
  const dispatchedOld = sopItem(5, 'SOP demo run#5 待验收', older10d);
  const missingSince = sopItem(6, 'SOP demo run#6 进行中（未指派）', '');
  const badSince = sopItem(7, 'SOP demo run#7 进行中（未指派）', 'not-a-date');
  const nonSopTask = { ...staleOld, source_id: 'market:task-9', kind: 'task', title: '普通任务 进行中（未指派）' };
  const otherSource = { ...staleOld, source: 'sop-runs' };

  ok('陈旧 SOP 判定：阈值 7 天，严格超过 7 天且未指派才归陈旧，恰好 7 天不归陈旧',
    STALE_UNASSIGNED_SOP_DAYS === 7
    && isStaleUnassignedSopRun(staleOld, NOW) === true
    && isStaleUnassignedSopRun(staleJustOver, NOW) === true
    && isStaleUnassignedSopRun(boundaryExact7d, NOW) === false
    && isStaleUnassignedSopRun(freshRun, NOW) === false);

  ok('陈旧 SOP 判定：待验收、缺时间、坏时间、普通任务或其他来源绝不误折叠',
    isStaleUnassignedSopRun(dispatchedOld, NOW) === false
    && isStaleUnassignedSopRun(missingSince, NOW) === false
    && isStaleUnassignedSopRun(badSince, NOW) === false
    && isStaleUnassignedSopRun(nonSopTask, NOW) === false
    && isStaleUnassignedSopRun(otherSource, NOW) === false);

  const split = splitElsewhereStale([staleOld, dispatchedOld, staleJustOver, boundaryExact7d, freshRun, missingSince], NOW);
  ok('splitElsewhereStale 拆分活跃与陈旧两组并各自保持原先后顺序',
    split.stale.map((x) => x.source_id).join(',') === 'market:run-1,market:run-2'
    && split.active.map((x) => x.source_id).join(',') === 'market:run-5,market:run-3,market:run-4,market:run-6',
    JSON.stringify({ stale: split.stale.map((x) => x.source_id), active: split.active.map((x) => x.source_id) }));
}
// 读成什么样（docs/attention-first-pass.md P1）：只有读到完整清单才算 ok；身份服务连不上、没登录、其余读不到分开
ok('读成什么样：200 且正文读得懂才算读到；身份服务连不上、401、5xx、断网、正文读不懂各归各的',
  attentionReadState({ status: 200, readable: true, identityDown: false }) === 'ok'
  && attentionReadState({ status: 502, readable: false, identityDown: true }) === 'down'
  && attentionReadState({ status: 401, readable: false, identityDown: false }) === 'signed-out'
  && attentionReadState({ status: 500, readable: false, identityDown: false }) === 'failed'
  && attentionReadState({ status: 502, readable: false, identityDown: false }) === 'failed'
  && attentionReadState({ status: 0, readable: false, identityDown: false }) === 'failed'
  && attentionReadState({ status: 200, readable: false, identityDown: false }) === 'failed');
// 答复没办成（P4、P5）：服务端的句子照说；409、条目已不在要重读；代号不露
{
  const conflict = answerFailure(409, { error: 'conflict', message: '这条已经有人定过了' });
  const conflictBare = answerFailure(409, { error: 'conflict' });
  const gone = answerFailure(404, { error: 'attention_item_not_found' });
  const otherNotFound = answerFailure(404, { error: 'work_item_not_found' });
  const bareCode = answerFailure(500, { error: 'internal' });
  const sentence = answerFailure(400, { error: '理由不能为空' });
  const nested = answerFailure(400, { result: { message: '这一步要先写理由' } });
  ok('答复没办成：409 照服务端的话说并重读，没话时说已经有人办过',
    conflict.text === '这条已经有人定过了' && conflict.reload && conflictBare.text === '这一条已经有人办过了，列表已刷新。' && conflictBare.reload,
    JSON.stringify({ conflict, conflictBare }));
  ok('答复没办成：条目已不在说人话并重读，别的 404 不重读、不露代号',
    gone.text === '这一条已经不在等你拍板里了，列表已刷新。' && gone.reload && !otherNotFound.reload && otherNotFound.text === '没办成',
    JSON.stringify({ gone, otherNotFound }));
  ok('答复没办成：代号不原样给人看，写成句子的 error 和 result.message 照说；401、403 按状态说',
    bareCode.text === '没办成' && !bareCode.reload && sentence.text === '理由不能为空' && nested.text === '这一步要先写理由'
    && answerFailure(401, null).text === '请先登录' && answerFailure(403, {}).text === '你没有权限办这一条'
    && answerFailure(403, { error: 'attention_cross_origin_denied' }).text.includes('从市场的正式地址打开') && answerFailure(403, { error: 'seat_ask_answer_forbidden', message: '建立人本人才能答' }).text === '建立人本人才能答',
    JSON.stringify({ bareCode, sentence, nested }));
}
console.log(`\nattention-ui-unit: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
