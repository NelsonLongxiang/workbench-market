#!/usr/bin/env node
/** 经验库页（web/src/knowledge-view.ts）的纯函数单测：四类的先后和说法、认不出的类别不露代号；读接口（#717）的应答怎么读、状态和读不到怎么说。数据都是合成的。 */
import { KNOWLEDGE_EMPTY, KNOWLEDGE_FORBIDDEN, KNOWLEDGE_INTRO, KNOWLEDGE_KINDS, SOURCE_DEGRADED, SOURCE_NOT_CONNECTED, SOURCE_NOT_READY, asItem, asList, countsOf, emptyKindText, itemsOf, kindLabel, problemOf, safeUrl, stanceLabel, statusOf, tabFromQuery, NO_DEPT, asProjectDepts, effectiveSuggestion, groupProjectDepts, isReviewProcessProject, projectDeptLogLine, projectDeptSaveError, projectDeptText, projectDeptsProblem, projectDeptsSummary, suggestDepartmentForProject } from '../web/src/knowledge-view.ts';
import { asChoiceItem, asChoiceList, choiceOutcomePreview, choicesProblem, followBadge, followComparisonText, sessionDisplay } from '../web/src/owner-choices-view.ts';
import { STAGES, asLessons, countText, groupOf, inGroup, laterOf, lessonAt, lessonsProblem, roleText, saysOf, sourcesOf, useText } from '../web/src/owner-lessons-view.ts';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); } };

ok('四类，先后照原型：依据、经验、方法、检查', KNOWLEDGE_KINDS.map((k) => k.label).join() === '依据,经验,方法,检查');
ok('每类都有一句说法，类别键不重复', KNOWLEDGE_KINDS.every((k) => k.meaning.trim().length > 0) && new Set(KNOWLEDGE_KINDS.map((k) => k.key)).size === 4);
ok('类别名：认得的写名字，认不出的写「其他」（不露代号）', kindLabel('claim') === '依据' && kindLabel('verify') === '检查' && kindLabel('weird') === '其他' && kindLabel(undefined) === '其他' && kindLabel('toString') === '其他');
ok('顶上那一句照原型；空态不说在等哪个接口', KNOWLEDGE_INTRO.startsWith('公司越用越聪明') && !/接口|API|还在做/.test(KNOWLEDGE_EMPTY));


// 读接口（#717）
const it = (key, kind, more = {}) => ({ key, kind, title: `合成${key}`, summary: '', status: null, tags: [], created: '2026-11-12 08:00:00', updated: '2026-11-13 08:00:00', scope_label: '全公司', ...more });
const L = asList({ items: [it('k1', 'claim', { status: 'supported' }), it('k2', 'kb'), { key: '', title: 'x' }, null, it('k3', 'verify', { status: 'PASS', tags: ['a', 3, ' ', 'b'] }), it('k4', 'claim')], source: 'degraded' });
ok('列表：形状不对的条目丢掉（没有 key、没有标题、不是对象）；tags 只留文字', L.items.map((x) => x.key).join() === 'k1,k2,k3,k4' && JSON.stringify(L.items[2].tags) === '["a","b"]');
ok('来源：not_connected 照认（没接上不是出错），说法是「经验库未接入」', asList({ items: [], source: 'not_connected' }).source === 'not_connected' && SOURCE_NOT_CONNECTED.startsWith('经验库未接入'));
ok('来源：not_ready / degraded 照认；认不出、没给的当 ok', L.source === 'degraded' && asList({ items: [], source: 'not_ready' }).source === 'not_ready' && asList({ items: [] }).source === 'ok' && asList({ source: 'weird' }).source === 'ok' && asList(null).items.length === 0);
ok('一条：缺字段给空，status 空串当没有', asItem({ key: 'k', title: 't', status: '' }).status === null && asItem({ key: 'k', title: 't' }).scope_label === '' && asItem({ key: 'k' }) === null);
const c = countsOf(L.items);
ok('各类条数：全部 4、依据 2、经验 1、方法 0、检查 1；认不出的类别只算进全部', c.all === 4 && c.claim === 2 && c.kb === 1 && c.skill === 0 && c.verify === 1 && countsOf([it('x', 'weird')]).all === 1);
ok('按类别筛：全部原样，别的只留那一类', itemsOf(L.items, 'all').length === 4 && itemsOf(L.items, 'claim').map((x) => x.key).join() === 'k1,k4' && itemsOf(L.items, 'skill').length === 0);
ok('地址里的类别：认得的照用，认不出、没写的当全部', tabFromQuery('kb') === 'kb' && tabFromQuery('weird') === 'all' && tabFromQuery(null) === 'all' && tabFromQuery('toString') === 'all');
ok('状态：依据的仲裁、检查的结论各有说法；认不出的不显示', statusOf('supported').text === '有依据支持' && statusOf('refuted').tone === 'error' && statusOf('PASS').text === '通过' && statusOf('NEEDS-MATERIAL').text === '缺材料' && statusOf('weird') === null && statusOf(null) === null);
ok('依据原文：支持 / 反驳；别的不写', stanceLabel('supports') === '支持' && stanceLabel('refutes') === '反驳' && stanceLabel('x') === '');
ok('读不到：401 请先登录；403 管理口令写「经验库是业务内容」；详情 404 一律「没有这一条」；503 暂时读不到可再试；断网、别的读不到', problemOf(401, 'list').text === '请先登录。' && problemOf(403, 'list').text === KNOWLEDGE_FORBIDDEN && KNOWLEDGE_FORBIDDEN.includes('业务内容') && problemOf(404, 'detail').text === '没有这一条。' && !problemOf(404, 'detail').retry && problemOf(503, 'detail').retry && problemOf(503, 'list').text.includes('暂时读不到') && problemOf(0, 'list').text.includes('连不上') && problemOf(200, 'list') === null);
ok('列表的 404 不说「没有这一条」（列表只有详情才说这句）', problemOf(404, 'list').text !== '没有这一条。');
ok('空着：全部用四类的说明；某一类说这一类还没有', emptyKindText('all') === KNOWLEDGE_EMPTY && emptyKindText('skill') === '「方法」这一类还没有内容。');
ok('出处链接只认 http / https', safeUrl('https://a.example/x') === 'https://a.example/x' && safeUrl('http://a.example') !== null && safeUrl('javascript:alert(1)') === null && safeUrl('/api/x') === null && safeUrl(null) === null);
ok('说法里没有开发用语、不露代号', [SOURCE_NOT_CONNECTED, SOURCE_NOT_READY, SOURCE_DEGRADED, KNOWLEDGE_FORBIDDEN, ...[401, 403, 503, 0, 500].map((x) => problemOf(x, 'detail').text)].every((t) => !/接口|字段|ygl|dept:|not_ready|degraded|null/i.test(t)));


// 「项目 → 部门」对照（#729）
const PD = asProjectDepts({ projects: [
  { project: 'proj-a', department: { id: 'dept-buy', name: '采购部' }, department_missing: false, items: 3, updated_at: 1763000000000 },
  { project: 'proj-b', department: null, department_missing: true, items: 1, updated_at: null },
  { project: 'proj-c', department: null, department_missing: false, items: 'x' },
  { project: '' }, null,
], log: [{ project: 'proj-a', old_department: null, old_department_name: null, new_department: 'dept-buy', new_department_name: '采购部', by_name: '合成管理层', at: 1763000000000 }, { project: 'x' }],
  departments: [{ id: 'dept-buy', name: '采购部' }, { id: 7, name: 'bad' }] });
ok('对照整形：形状不对的行丢掉；条数不是数当 0；部门清单只留形状对的', PD.projects.map((p) => p.project).join() === 'proj-a,proj-b,proj-c' && PD.projects[2].items === 0 && PD.log.length === 1 && PD.departments.length === 1 && asProjectDepts(null).projects.length === 0);
ok('这个项目归谁看：领域名；领域撤了或不在提示重设；没对写只给管理层（部门清退后选的是领域）', projectDeptText(PD.projects[0]).text === '采购部' && projectDeptText(PD.projects[1]).warn && projectDeptText(PD.projects[1]).text.includes('请重设') && projectDeptText(PD.projects[2]).text === NO_DEPT);
const line = (o) => projectDeptLogLine({ project: 'proj-a', old_department: null, old_department_name: null, new_department: null, new_department_name: null, by_name: null, at: 1, ...o });
ok('改动记录：写名字，不露领域标识和人的标识；人查不到写「一位同事」，领域不在了写「一个已不在的领域」，没对写「不对应领域」',
  line({ new_department: 'dept-buy', new_department_name: '采购部', by_name: '合成管理层' }) === '合成管理层把「proj-a」从不对应领域改成「采购部」'
  && line({ old_department: 'dept-gone', new_department: null }) === '一位同事把「proj-a」从一个已不在的领域改成不对应领域'
  && !line({ old_department: 'dept-gone', new_department: 'dept-x' }).includes('dept-'));
ok('没改成的说法：401、403、领域撤了或不在了、别的；不露代号', projectDeptSaveError(401, null) === '请先登录。' && projectDeptSaveError(403, null).includes('管理层和属主') && projectDeptSaveError(404, { error: 'department_missing' }).includes('领域撤了或不在了') && projectDeptSaveError(400, { error: 'project_invalid' }).includes('改不了') && projectDeptSaveError(0, null).includes('连不上') && ![401, 403, 404, 400, 0, 500].some((x) => /project_|department_|body_/.test(projectDeptSaveError(x, { error: 'department_missing' }))));
ok('读不到这张表：403 说只有管理层和属主能看、不给再试；别的给再试', projectDeptsProblem(403).text.includes('只有管理层和属主') && !projectDeptsProblem(403).retry && projectDeptsProblem(500).retry && projectDeptsProblem(200) === null);
ok('经验条目的拍板人（#745）：有名字留着（去空格），没有、空串、不是文字都是 null', asItem({ key: 'k', title: 't', decided_by_name: ' 合成管理层 ' }).decided_by_name === '合成管理层' && asItem({ key: 'k', title: 't', decided_by_name: null }).decided_by_name === null && asItem({ key: 'k', title: 't', decided_by_name: '  ' }).decided_by_name === null && asItem({ key: 'k', title: 't', decided_by_name: 3 }).decided_by_name === null && asItem({ key: 'k', title: 't' }).decided_by_name === null);

// #1222 评审过程项目归并 + 建议部门
ok('评审过程项目识别：review-0.105.0 / review-66d10ab / review-issue-3 命中，正式项目不误判',
  isReviewProcessProject('review-0.105.0')
  && isReviewProcessProject('review-66d10ab')
  && isReviewProcessProject('review-issue-3')
  && !isReviewProcessProject('workbench-market')
  && !isReviewProcessProject('review'));

const DEPTS_1222 = [
  { id: 'dept-dev', name: '研发部' },
  { id: 'dept-buy', name: '采购部' },
  { id: 'dept-qc', name: '品控部' },
];
const PROJS_1222 = asProjectDepts({
  projects: [
    { project: 'workbench-market', department: null, department_missing: false, items: 5, updated_at: null },
    { project: 'purchase-flow', department: null, department_missing: false, items: 3, updated_at: null },
    { project: 'review-workbench-market-01', department: null, department_missing: false, items: 2, updated_at: null },
    { project: 'review-0.105.0', department: null, department_missing: false, items: 4, updated_at: null },
    { project: 'review-66d10ab', department: null, department_missing: false, items: 2, updated_at: null },
    { project: 'review-issue-3', department: null, department_missing: false, items: 1, updated_at: null },
  ],
  log: [],
  departments: DEPTS_1222,
});
const grouped = groupProjectDepts(PROJS_1222.projects, DEPTS_1222);
ok('归并：属于正式项目的 review-workbench-market-01 并入 workbench-market；其余 3 个版本/提交评审项目折叠成 1 行',
  grouped.length === 3
  && grouped[0].kind === 'formal' && grouped[0].project === 'workbench-market' && grouped[0].children.length === 1 && grouped[0].totalItems === 7
  && grouped[1].kind === 'formal' && grouped[1].project === 'purchase-flow' && grouped[1].children.length === 0 && grouped[1].totalItems === 3
  && grouped[2].kind === 'review-group' && grouped[2].children.length === 3 && grouped[2].totalItems === 7,
  JSON.stringify(grouped.map((r) => [r.kind, r.project, r.children.length, r.totalItems])));

ok('建议部门：研发/采购/评审过程项目各自命中对应建议部门，且理由不露 dept- 标识',
  grouped[0].suggested_department?.id === 'dept-dev'
  && grouped[1].suggested_department?.id === 'dept-buy'
  && grouped[2].suggested_department?.id === 'dept-dev'
  && grouped.every((r) => !r.suggested_department?.reason.includes('dept-')));

ok('无 review-* 项目时，列表行序与原表完全一致（不影响旧场景）',
  groupProjectDepts(PD.projects, PD.departments).map((r) => r.project).join() === 'proj-a,proj-b,proj-c');

ok('服务端已给 suggested_department 时优先采用；已设有效部门时不再重复给建议',
  effectiveSuggestion({ project: 'x-unknown', department: null, department_missing: false, items: 1, updated_at: null, suggested_department: { id: 'dept-qc', name: '品控部', reason: '项目下已有条目归属该部门' } }, DEPTS_1222)?.id === 'dept-qc'
  && effectiveSuggestion({ project: 'workbench-market', department: { id: 'dept-dev', name: '研发部' }, department_missing: false, items: 1, updated_at: 1 }, DEPTS_1222) === null);

ok('单部门兜底：公司只有 1 个部门时对未知项目名也给出该部门建议',
  suggestDepartmentForProject('arbitrary-proj', [{ id: 'dept-only', name: '综合部' }])?.id === 'dept-only');

const sum1222 = projectDeptsSummary(PROJS_1222.projects);
ok('页头汇总：正式 2 个、评审过程 4 个、未对应 6 个',
  sum1222.total === 6 && sum1222.formalCount === 2 && sum1222.reviewCount === 4 && sum1222.unmappedCount === 6);

// 「我的选择」纯函数
const chList = asChoiceList({
  items: [
    { id: 'ch_111111111111111111111111', source: 'session-question', category: 'session-question', category_label: '会话选择题', asker: '部署会话', session: 'session-1', session_name: '部署会话', harness: 'dsh', harness_label: 'DSH', question: '是否先灰度？', detail: '', options: [{ label: '先灰度', recommended: true }, { label: '直接全量' }], recommended: '先灰度', advice: '', selected: ['先灰度'], custom: '', action: 'pick', action_label: '选了选项', followed_recommended: true, created_at: '2026-12-30T08:00:00.000Z', created_at_ms: 1798617600000 },
    { id: '', question: '坏行丢掉' },
  ],
  total: 1,
  all_count: 1,
  sessions: [{ session: 'session-1', label: '部署会话', harness: 'dsh', count: 1 }],
  next_cursor: null,
});
ok('我的选择列表整形：坏行丢掉，会话名不露原始编号，推荐对比标签清晰',
  chList.items.length === 1
  && chList.all_count === 1
  && sessionDisplay(chList.items[0]) === '部署会话（DSH）'
  && sessionDisplay({ session: 'codex:raw-id', session_name: null, harness_label: 'Codex', source: 'session-question' }) === 'Codex 会话'
  && !sessionDisplay({ session: 'codex:raw-id', session_name: null, harness_label: 'Codex', source: 'session-question' }).includes('raw-id')
  && choiceOutcomePreview(chList.items[0]) === '先灰度'
  && choiceOutcomePreview({ action: 'drop', selected: [], custom: '' }) === '点了不用'
  && choiceOutcomePreview({ action: 'skip', selected: [], custom: '' }) === '跳过，让它自己定'
  && followBadge(true)?.text === '和推荐一样'
  && followBadge(false)?.text === '和推荐不一样'
  && followBadge(null) === null
  && followComparisonText({ followed_recommended: true, recommended: 'A', advice: '', action: 'pick', custom: '' }) === '和推荐一样'
  && followComparisonText({ followed_recommended: false, recommended: 'A', advice: '', action: 'pick', custom: '' }) === '和推荐不一样'
  && followComparisonText({ followed_recommended: null, recommended: 'A', advice: '', action: 'skip', custom: '' }) === '未判（跳过，让它自己定）'
  && followComparisonText({ followed_recommended: null, recommended: 'A', advice: '建议 A', action: 'drop', custom: '' }) === '未判（点了不用）'
  && followComparisonText({ followed_recommended: null, recommended: 'A', advice: '', action: 'custom', custom: '按 A 做' }) === '未判（自己写了内容）'
  && followComparisonText({ followed_recommended: null, recommended: null, advice: '', action: 'answer', custom: '' }) === '当时没有推荐项'
  && asChoiceItem(null) === null
  && choicesProblem(403)?.retry === false
  && choicesProblem(500)?.retry === true
  && choicesProblem(200) === null);

// 「我的经验」：档位由服务端给，页面只管怎么说、怎么分
const link = (role, more = {}) => ({ choice: `ch_${role}${more.n ?? 1}`, role, matter: '合成的一件事', quote: '接着做', at: '2026-12-02T00:00:00.000Z', question: '做完一轮，接着做吗？', picked: ['接着做'], wrote: '', session_name: null, chosen_at: '2026-12-01T00:00:00.000Z', ...more });
const lesson = (id, stage, more = {}) => ({ id, stage, applies: `情况${id}`, advice: '接着做', action: '推进', touches: '内部草稿和表', tradeoff: '停下来等他还是接着做', use: 'do', how: '当参考。', author: '合成助理', agreed: 0, needed: 2, created_at: '2026-12-01T00:00:00.000Z', formal_at: null, stopped_at: null, removed_at: null, narrower_of: null, links: [link('source'), link('source', { n: 2 })], ...more });
const LS = asLessons({ lessons: [lesson('a', 'stopped'), lesson('b', 'trial'), lesson('c', 'formal', { removed_at: '2026-12-03T00:00:00.000Z', how: '照做。' }), lesson('d', 'away'), lesson('e', 'formal'), lesson('f', 'formal', { use: 'rank' }),
  lesson('g', 'weird'), { ...lesson('h', 'trial'), applies: ' ' }, { ...lesson('', 'trial') }, null] });
ok('经验：认不出档位的、没写情况的、没有编号的都丢掉；别的样子不对的应答当一条都没有', LS.map((x) => x.id).join('') === 'abcdef' && asLessons(null).length === 0 && asLessons({ lessons: 'x' }).length === 0);
ok('在用的：正式的在前，再是试用的；不在用的：收起来的、停用的、他删掉的。删掉的不管原来哪一档都算不在用，也不再带着交给智能体的话',
  inGroup(LS, 'use').map((x) => x.id).join('') === 'efb' && inGroup(LS, 'rest').map((x) => x.id).join('') === 'dac' && LS.every((x) => inGroup(LS, groupOf(x)).includes(x)) && LS[2].stage === 'removed' && LS[2].how === '');
ok('碰到要他本人点的：正式了也写明仍由他点，不写照着做；没写清能不能照做的，当成要他点的',
  useText(LS[4]) === '照着做' && saysOf(LS[4]) === STAGES.formal.says && useText(LS[5]) === '仍由你点' && saysOf(LS[5]).includes('仍由你点') && !saysOf(LS[5]).includes('照着做') && asLessons({ lessons: [lesson('i', 'formal', { use: undefined })] })[0].asks && useText(LS[1]) === '当参考' && ['a', 'c', 'd'].every((id) => useText(LS.find((x) => x.id === id)) === ''));
const [judged] = asLessons({ lessons: [lesson('j', 'stopped', { links: [link('source'), link('same', { n: 1, counted: true }), link('same', { n: 2, counted: false }), link('different'), link('weird'), { role: 'same' }] })] });
ok('后来又选过的：不一样的摆最前，再是一致的，同一件事不另算的在最后；样子不对的不摆', laterOf(judged).map((l) => l.choice).join() === 'ch_different1,ch_same1,ch_same2' && sourcesOf(judged).length === 1
  && laterOf(judged).map((l) => roleText(l).text).join() === '不一样,一致,一致，同一件事不另算');
const tell = (stage, more) => countText(asLessons({ lessons: [lesson('k', stage, more)] })[0]);
ok('清单上那一行：试用的写还差几件，正式的写后来几件一致，停用的写有一次不一样',
  tell('trial') === '出自 2 次选择，再有 2 件一致转正式' && tell('trial', { agreed: 1 }) === '出自 2 次选择，后来 1 件事一致，再有 1 件一致转正式' && tell('formal', { agreed: 2 }) === '出自 2 次选择，后来 2 件事一致' && tell('stopped', { agreed: 1 }) === '出自 2 次选择，后来有一次不一样' && tell('away') === '出自 2 次选择');
ok('经验的地址；读不到各有说法，只有值得再试的才给再试', lessonAt('ls_a&b') === '/knowledge?k=lessons&lesson=ls_a%26b' && lessonsProblem(200) === null && !lessonsProblem(401).retry && !lessonsProblem(403).retry && lessonsProblem(403).text.includes('市场属主本人') && lessonsProblem(0).retry && lessonsProblem(500).retry);

console.log(`\nknowledge-ui-unit: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
