#!/usr/bin/env node
/** #763 视图契约一致性：view_put 的机器可读 doc 描述与 bench-views 的校验同一来源。纯内存检查，不碰库不碰网。
 *   一、契约覆盖全部组件类型，键/必填/说明自洽
 *   二、视图描述的完整契约（VIEW_DOC_SCHEMA）机器可读：枚举、上限、pattern 都取自 VIEW_DOC_CONTRACT；
 *       它在技能 wm-data-views 的 references/view-doc-schema.json 里，和代码一字不差；view_put 的工具定义里只留最小形状
 *   三、每个 oneOf 分支与 BLOCK_CONTRACT 同构（键集合+顺序、必填、禁多余键）
 *   四、每种组件一个正例过校验；特征反例仍拒——工具描述不许比服务端校验松
 *   五、（#1198 评审 R1）bar / filter-bar 的 value_labels 与度量的 format：机器契约写出完整形状与静态界限，数值取自校验用的同一份常量；
 *       每条反例写明契约里挡它的那一条规则，并确认服务端同样拒、正例两边都收。本仓没有标准 JSON Schema 解释器（不新增依赖），所以这里核的是
 *       契约的结构与常量逐项对上，不是拿解释器去跑反例
 */
import assert from 'node:assert/strict';
import { validateViewDoc, dagGraphMeta, BLOCK_TYPES, BLOCK_CONTRACT, VIEW_DOC_CONTRACT, RECORDS_LIMITS } from '../server/src/bench-views.ts';
import { columnNumberSpec, CURRENCY_RE, MAX_FRACTION_DIGITS, UNIT_DIVISORS } from '../server/src/value-format.ts';
import { planQuery } from '../server/src/bench-query.ts';
import { BENCH_TOOL_DEFS, VIEW_DOC_SCHEMA } from '../server/src/bench-mcp-tools.ts';
import { readFileSync } from 'node:fs';
import { render } from './gen-view-doc-schema.mjs';
import { BLOCK_TYPE_LIST } from '../web/src/bench-blocks/jr/block-types.ts';
import { viewResultToSpec } from '../web/src/bench-blocks/jr/to-spec.ts';

assert.deepEqual([...BLOCK_TYPE_LIST], [...BLOCK_TYPES], '渲染注册表与服务端组件清单一致');
const data = { $state: '/secret', rows: [{ $template: 'literal' }] };
const spec = viewResultToSpec({ blocks: [
  { type: 'filter-bar' }, { type: 'table', data, table_context: { view: 'private' }, can_submit: false },
  { type: 'BenchGrid', title: '不认识的类型' },
] }, true);
assert.deepEqual(spec, { root: 'grid', elements: {
  grid: { type: 'BenchGrid', props: {}, children: ['b1', 'b2'] },
  b1: { type: 'table', props: { index: 1 }, children: [] },
  b2: { type: 'UnknownBlock', props: { index: 2 }, children: [] },
} }, '转换只传稳定序号，隐藏筛选不重新编号、取数与陌生类型不进解释器');
const graphTypes = ['dag', 'gantt', 'flow'];
const graphSpec = viewResultToSpec({ blocks: graphTypes.map((type) => ({ type, shape_col: 'kind' })) });
assert.deepEqual(graphSpec.elements.grid.children.map((id) => graphSpec.elements[id]),
  graphTypes.map((type, index) => ({ type, props: { index }, children: [] })), '三种任务图保留原来的类型和序号');
assert.deepEqual(viewResultToSpec(null).elements.grid.children, [], '空结果保留空网格');
// #1237 仅供报告取数块：默认不进 spec 且不重新编号，showReportOnly=true 时原序原号出现
{
  const mixed = { blocks: [{ type: 'stat', title: '正式' }, { type: 'table', title: '取数', report_only: true }, { type: 'bar', title: '图表' }] };
  assert.deepEqual(viewResultToSpec(mixed, false, false).elements.grid.children, ['b0', 'b2'], '默认隐藏 report_only 块且保留原序号');
  assert.deepEqual(viewResultToSpec(mixed, false, true).elements.grid.children, ['b0', 'b1', 'b2'], 'showReportOnly=true 恢复显示 report_only 块');
}

// 报告预检工具只收台、维度和可选模板版本，且在目录里归 read。
for (const name of ['report_dimension_get', 'report_template_get', 'report_binding_get']) {
  const tool = BENCH_TOOL_DEFS.find(t => t.name === name);
  assert.ok(tool, name);
  assert.equal(tool.category, 'read');
  assert.equal(tool.benchScoped, true);
  assert.deepEqual(tool.inputSchema.required, ['bench', 'dimension']);
  assert.equal(tool.inputSchema.additionalProperties, false);
  assert.deepEqual(Object.keys(tool.inputSchema.properties), name === 'report_template_get'
    ? ['bench', 'dimension', 'version'] : ['bench', 'dimension']);
}

// 一、契约自洽
assert.deepEqual(Object.keys(BLOCK_CONTRACT), [...BLOCK_TYPES]);
for (const t of BLOCK_TYPES) {
  const c = BLOCK_CONTRACT[t];
  assert.deepEqual(c.keys, [...new Set(c.keys)], `${t}：键不重复`);
  assert.equal(c.keys[0], 'type', `${t}：第一个键是 type`);
  assert.ok(c.required.includes('type'), `${t}：必填里有 type`);
  for (const r of c.required) assert.ok(c.keys.includes(r), `${t}：必填 ${r} 不在键清单里`);
  assert.ok(typeof c.note === 'string' && c.note.length >= 8, `${t}：note 讲了条件`);
}

// 二、doc 机器可读且同源（完整契约在技能里，工具定义里只留最小形状）
const viewPut = BENCH_TOOL_DEFS.find((t) => t.name === 'view_put');
assert.ok(viewPut, '有 view_put 工具');
const slim = viewPut.inputSchema.properties.doc;
assert.equal(slim.type, 'object');
assert.deepEqual([...slim.required].sort(), ['title', 'views']);
assert.ok(slim.description.includes('references/view-doc-schema.json'), 'view_put 的 doc 说明指向技能里的完整契约');
assert.ok(Buffer.byteLength(JSON.stringify(viewPut)) < 3000, `view_put 的定义要小（现在 ${Buffer.byteLength(JSON.stringify(viewPut))} 字节）：完整契约不放进工具定义`);
assert.equal(readFileSync(new URL('../skills/wm-data-views/references/view-doc-schema.json', import.meta.url), 'utf8'), render(), '技能里的 view-doc-schema.json 和代码生成的一字不差（不一致就跑 node scripts/gen-view-doc-schema.mjs）');
const doc = VIEW_DOC_SCHEMA;
assert.equal(doc.type, 'object');
const views = doc.properties.views;
assert.equal(views.maxItems, VIEW_DOC_CONTRACT.maxViews);
const viewItem = views.items;
assert.equal(viewItem.properties.key.pattern, VIEW_DOC_CONTRACT.viewKeyPattern);
const blocks = viewItem.properties.blocks;
assert.equal(blocks.maxItems, VIEW_DOC_CONTRACT.maxBlocks);
const branches = blocks.items.oneOf;
assert.deepEqual(branches.map((b) => b.properties.type.enum[0]), [...BLOCK_TYPES]);
const filterBranch = branches.find((b) => b.properties.type.enum[0] === 'filter-bar');
assert.equal(filterBranch.properties.fields.maxItems, VIEW_DOC_CONTRACT.filterFieldsMax);

// 三、分支与契约同构
for (const br of branches) {
  const t = br.properties.type.enum[0];
  const c = BLOCK_CONTRACT[t];
  assert.equal(br.type, 'object', t);
  assert.equal(br.additionalProperties, false, t);
  assert.deepEqual(Object.keys(br.properties), [...c.keys], `${t}：分支键与契约一致`);
  assert.deepEqual([...br.required].sort(), [...c.required].sort(), `${t}：必填与契约一致`);
  assert.ok(typeof br.description === 'string' && br.description.length >= 8, `${t}：分支带说明`);
}

// 四、正例过、反例拒（服务端校验是权威）
const datasets = new Map([
  ['d', { name: 'd', columns: [{ name: 'a', type: 'text', label: 'A' }, { name: 'n', type: 'decimal', label: 'N' }] }],
  ['d2', { name: 'd2', columns: [{ name: 'r', type: 'text', required: true, label: 'R' }, { name: 'n', type: 'decimal', label: 'N' }] }],
  ['d3', { name: 'd3', columns: [{ name: 't', type: 'text', label: '事项' }, { name: 'st', type: 'text', label: '状态' }, { name: 'who', type: 'text', label: '负责人' }, { name: 'note', type: 'text', label: '说明' }, { name: 'day', type: 'date', label: '约定日期' }, { name: 'url', type: 'text', label: '来源' }, { name: 'raw', type: 'text' }, { name: 'n', type: 'decimal', label: 'N' }], key: [] }],
  ['tasks', { name: 'tasks', columns: [{ name: 'id', type: 'text', label: '编号' }, { name: 'name', type: 'text', label: '任务' }, { name: 'deps', type: 'text', label: '前置' }, { name: 'role', type: 'text', label: '角色' }, { name: 'st', type: 'text', label: '状态' }, { name: 'pct', type: 'integer', label: '进度' }, { name: 'n', type: 'decimal', label: 'N' }, { name: 'start', type: 'date', label: '开始', required: true }, { name: 'due', type: 'date', label: '截止', required: true }, { name: 'loose', type: 'date', label: '大约' }, { name: 'at', type: 'datetime', label: '时刻', required: true }, { name: 'code', type: 'text', label: '代码', required: true }, { name: 'shape', type: 'text', label: '形状' }], key: ['id'] }],
]);
const docOf = (blocks) => ({ title: '契约台', views: [{ key: 'v', title: '总览', blocks }] });
const agg = { dataset: 'd', group: ['a'], measures: [{ fn: 'sum', col: 'n', as: 's', label: 'S' }] };
const positives = {
  'filter-bar': { type: 'filter-bar', fields: [{ name: 'p', kind: 'select', options: ['x', 'y'] }] },
  stat: { type: 'stat', query: agg, value: 's' },
  table: { type: 'table', query: agg, page_size: 20 },
  bar: { type: 'bar', query: agg, x: 'a', y: ['s'] },
  line: { type: 'line', query: agg, x: 'a', y: ['s'], area: true },
  pie: { type: 'pie', query: agg, label: 'a', value: 's' },
  progress: { type: 'progress', query: agg, value: 's', total: 100 },
  form: { type: 'form', dataset: 'd', fields: ['a', 'n'] },
  flow: { type: 'flow', query: { dataset: 'tasks' }, id_col: 'id', label_col: 'name', deps_col: 'deps', role_col: 'role', shape_col: 'shape', status_col: 'st', progress_col: 'pct', direction: 'LR', detail_cols: ['st'] },
  dag: { type: 'dag', query: { dataset: 'tasks', filter: [{ col: 'st', op: 'eq', value: 'todo' }] }, id_col: 'id', label_col: 'name', deps_col: 'deps', role_col: 'role', status_col: 'st', done_values: ['done', 'skipped'], progress_col: 'pct', detail_cols: ['st'], direction: 'TB', value_labels: { st: { done: { text: '完成', tone: 'success' } } } },
  gantt: { type: 'gantt', query: { dataset: 'tasks' }, id_col: 'id', label_col: 'name', start_col: 'start', end_col: 'due', deps_col: 'deps', role_col: 'role', status_col: 'st', done_values: ['done'], progress_col: 'pct', group_col: 'role', detail_cols: ['st'], value_labels: { st: { done: '完成' } } },
  records: { type: 'records', query: { dataset: 'd3' }, title_col: 't', badges: ['st'], fields: ['who'], details: ['note'], date_col: 'day', links: [{ col: 'url', label: '查看依据' }], page_size: 20, value_labels: { st: { open: '进行中' } }, empty_text: '暂无事项' },
};
for (const t of BLOCK_TYPES) {
  assert.deepEqual(validateViewDoc(docOf([positives[t]]), datasets), [], `${t} 正例须过`);
  assert.deepEqual(validateViewDoc(docOf([{ ...positives[t], key: "stable-block" }]), datasets), [], `${t} 可用稳定 key`);
  assert.deepEqual(validateViewDoc(docOf([{ ...positives[t], report_only: true }]), datasets), [], `${t} 可标 report_only`);
}
assert.deepEqual(validateViewDoc({ title: '契约台', views: [{ key: 'src', title: '报告取数', report_only: true, blocks: [positives.table] }] }, datasets), [], '页签可标 report_only');
assert.ok(validateViewDoc({ title: '契约台', views: [{ key: 'src', title: '报告取数', report_only: 'yes', blocks: [positives.table] }] }, datasets).some(x => x.includes('report_only')), '页签 report_only 非布尔拒收');
assert.ok(validateViewDoc(docOf([{ ...positives.table, report_only: 1 }]), datasets).some(x => x.includes('report_only')), '块 report_only 非布尔拒收');
assert.ok(validateViewDoc(docOf([{ ...positives.table, key: "same" }, { ...positives.table, key: "same" }]), datasets).some(x => x.includes("重复")));
assert.ok(validateViewDoc(docOf([{ ...positives.table, key: "../bad" }]), datasets).some(x => x.includes("key")));
// #1285 editable：改格靠主键认行，服务端一定会拒的几种，保存时先说清
{
  const cols = [{ name: 'id', type: 'integer', label: '编号' }, { name: 'st', type: 'text', label: '状态' }, { name: 'n', type: 'decimal', label: '数' }];
  const sets = new Map(Object.entries({ good: { key: ['id'] }, bare: { key: [] }, pub: { key: ['id'], columns: [...cols, { name: '_area', type: 'text', label: '写入方领域', system: true }] }, _sys: { key: ['id'], source: 'SELECT 1' } }).map(([name, x]) => [name, { name, columns: cols, ...x }]));
  const errsOf = (query, editable = ['st']) => validateViewDoc(docOf([{ type: 'table', query, editable }]), sets);
  assert.deepEqual(errsOf({ dataset: 'good' }), [], 'editable：输出里有主键，收');
  assert.deepEqual(validateViewDoc(docOf([{ type: 'table', query: { dataset: 'good', select: ['id', 'st'] }, columns: ['st'], editable: ['st'] }]), sets), [], 'editable：主键在输出里、没显示出来，也收');
  for (const [why, query, say] of [['没带出主键', { dataset: 'good', select: ['st'] }, '得带上主键列 id'], ['分组汇总', { dataset: 'good', group: ['st'], measures: [{ fn: 'count', as: 'c', label: '数' }] }, '得带上主键列 id'],
    ['没有主键', { dataset: 'bare' }, '没有主键'], ['公共区', { dataset: 'pub' }, '只能追加'], ['系统数据集', { dataset: '_sys' }, '只读']]) {
    assert.ok(errsOf(query).some((e) => e.includes('这里不能写 editable') && e.includes(say)), `editable 反例须拒、说清为什么：${why} ${JSON.stringify(errsOf(query))}`);
  }
}
// 任务图的特征反例：聚合查询、写了 limit 或 offset、依赖或角色列不是文本、进度不是数值、缺角色列、done_values 没配状态列、方向不对
{
  const base = { type: 'dag', query: { dataset: 'tasks' }, id_col: 'id', label_col: 'name', deps_col: 'deps', role_col: 'role' };
  const bad = {
    aggregate: { ...base, query: { dataset: 'tasks', group: ['st'], measures: [{ fn: 'count', as: 'c', label: 'C' }] } },
    limit: { ...base, query: { dataset: 'tasks', limit: 10 } },
    offset: { ...base, query: { dataset: 'tasks', offset: 10 } },
    depsNotText: { ...base, deps_col: 'pct' },
    roleNotText: { ...base, role_col: 'n' },
    progressNotNumber: { ...base, progress_col: 'name' },
    noRole: { type: 'dag', query: { dataset: 'tasks' }, id_col: 'id', label_col: 'name', deps_col: 'deps' },
    doneWithoutStatus: { ...base, done_values: ['done'] },
    direction: { ...base, direction: 'RL' },
    unknownCol: { ...base, label_col: 'nope' },
    tooManyDetails: { ...base, detail_cols: Array(13).fill('st') },
  };
  for (const [k, blk] of Object.entries(bad)) assert.ok(validateViewDoc(docOf([blk]), datasets).length > 0, `dag 反例 ${k} 须拒`);
  assert.deepEqual(validateViewDoc(docOf([base]), datasets), [], 'dag 只给必填项也合法');
}
// 流程图的特征反例：缺依赖列或角色列（与甘特图不同，流程图必填）、形状列不是文本、聚合、写了 limit、甘特图才有的 start_col
{
  const base = { type: 'flow', query: { dataset: 'tasks' }, id_col: 'id', label_col: 'name', deps_col: 'deps', role_col: 'role' };
  const bad = {
    noDeps: { type: 'flow', query: { dataset: 'tasks' }, id_col: 'id', label_col: 'name', role_col: 'role' },
    noRole: { type: 'flow', query: { dataset: 'tasks' }, id_col: 'id', label_col: 'name', deps_col: 'deps' },
    shapeNotText: { ...base, shape_col: 'pct' },
    shapeMissing: { ...base, shape_col: 'nope' },
    aggregate: { ...base, query: { dataset: 'tasks', group: ['st'], measures: [{ fn: 'count', as: 'c', label: 'C' }] } },
    limit: { ...base, query: { dataset: 'tasks', limit: 10 } },
    startCol: { ...base, start_col: 'start' },
  };
  for (const [k, blk] of Object.entries(bad)) assert.ok(validateViewDoc(docOf([blk]), datasets).length > 0, `flow 反例 ${k} 须拒`);
  assert.ok(validateViewDoc(docOf([bad.shapeNotText]), datasets).some((e) => /shape_col/.test(e) && /文本列/.test(e)), 'flow：形状列不是文本时说清楚');
  assert.ok(validateViewDoc(docOf([bad.aggregate]), datasets).some((e) => /流程图的查询须为明细查询/.test(e)), 'flow：聚合查询的报错写的是流程图');
  assert.deepEqual(validateViewDoc(docOf([base]), datasets), [], 'flow 只给必填项也合法');
  assert.deepEqual(validateViewDoc(docOf([{ ...base, shape_col: 'shape' }]), datasets), [], 'flow：形状列是文本列即可');
}
// 甘特图的特征反例：开始或截止不是必填列、不是日期、缺截止、聚合、写了 limit、带任务图才有的 direction、依赖列不是文本、进度不是数值
{
  const base = { type: 'gantt', query: { dataset: 'tasks' }, id_col: 'id', label_col: 'name', start_col: 'start', end_col: 'due' };
  const bad = {
    startNotRequired: { ...base, start_col: 'loose' },
    endNotRequired: { ...base, end_col: 'loose' },
    startNotDate: { ...base, start_col: 'code' },
    noEnd: { type: 'gantt', query: { dataset: 'tasks' }, id_col: 'id', label_col: 'name', start_col: 'start' },
    aggregate: { ...base, query: { dataset: 'tasks', group: ['st'], measures: [{ fn: 'count', as: 'c', label: 'C' }] } },
    limit: { ...base, query: { dataset: 'tasks', limit: 10 } },
    direction: { ...base, direction: 'TB' },
    sourceCol: { ...base, source_col: 'st' },
    depsNotText: { ...base, deps_col: 'pct' },
    progressNotNumber: { ...base, progress_col: 'name' },
  };
  for (const [k, blk] of Object.entries(bad)) assert.ok(validateViewDoc(docOf([blk]), datasets).length > 0, `gantt 反例 ${k} 须拒`);
  assert.ok(validateViewDoc(docOf([bad.startNotRequired]), datasets).some((e) => /必填列/.test(e)), 'gantt：开始不是必填列时说清楚要 required');
  assert.ok(validateViewDoc(docOf([bad.startNotDate]), datasets).some((e) => /日期或日期时间列/.test(e)), 'gantt：必填但不是日期的列也拒，说清楚要日期');
  assert.deepEqual(validateViewDoc(docOf([base]), datasets), [], 'gantt 只给必填项也合法（不给依赖、角色列）');
  assert.deepEqual(validateViewDoc(docOf([{ ...base, end_col: 'at' }]), datasets), [], 'gantt：截止可以是日期时间列');
  // 取数说明：有 filter 才算筛选；只开 current_only 不算（第五节之一）
  assert.deepEqual(dagGraphMeta({ dataset: 'tasks' }), { filtered: false });
  assert.deepEqual(dagGraphMeta({ dataset: 'tasks', current_only: true }), { filtered: false }, '只开 current_only 按全量');
  assert.deepEqual(dagGraphMeta({ dataset: 'tasks', filter: [{ col: 'st', op: 'eq', value: 'todo' }] }), { filtered: true });
  assert.deepEqual(dagGraphMeta({ dataset: 'tasks', filter: [] }), { filtered: false }, '空 filter 不算筛选');
}
// stat 独立取值（本台引用）也是合法形态（#777 引入）
assert.deepEqual(validateViewDoc(docOf([{ type: 'stat', value: { var: 'k' } }]), datasets), []);

const negatives = [
  ['未知类型', [{ type: 'gauge' }]],
  ['多余键', [{ type: 'stat', value: { var: 'k' }, zzz: 1 }]],
  ['缺 value', [{ type: 'stat', query: agg }]],
  ['缺 y', [{ type: 'bar', query: agg, x: 'a' }]],
  ['非 select 带 options', [{ type: 'filter-bar', fields: [{ name: 'p', kind: 'search', options: ['x'] }] }]],
  ['$参数未声明', [{ type: 'stat', query: { dataset: 'd', filter: [{ col: 'a', op: '=', value: '$p' }] }, value: 'n' }]],
  ['必填列不在表单', [{ type: 'form', dataset: 'd2', fields: ['n'] }]],
  ['独立取值还写 query', [{ type: 'stat', value: { var: 'k' }, query: agg }]],
  ['记录卡缺 title_col', [{ type: 'records', query: { dataset: 'd3' } }]],
  ['记录卡同一列放进两处', [{ type: 'records', query: { dataset: 'd3' }, title_col: 't', fields: ['who'], details: ['who'] }]],
  ['记录卡标题列又当徽标', [{ type: 'records', query: { dataset: 'd3' }, title_col: 't', badges: ['t'] }]],
  ['记录卡日期列又当主要字段', [{ type: 'records', query: { dataset: 'd3' }, title_col: 't', fields: ['day'], date_col: 'day' }]],
  ['记录卡 date_col 不是日期', [{ type: 'records', query: { dataset: 'd3' }, title_col: 't', date_col: 'who' }]],
  ['记录卡的列没有说明名', [{ type: 'records', query: { dataset: 'd3' }, title_col: 't', fields: ['raw'] }]],
  ['记录卡链接 label 太长', [{ type: 'records', query: { dataset: 'd3' }, title_col: 't', links: [{ col: 'url', label: '这是一个超过十二个字的链接说法啊' }] }]],
  ['记录卡链接指向数值列', [{ type: 'records', query: { dataset: 'd3' }, title_col: 't', links: [{ col: 'n', label: '打开' }] }]],
  ['记录卡链接多余键', [{ type: 'records', query: { dataset: 'd3' }, title_col: 't', links: [{ col: 'url', label: '打开', href: 'x' }] }]],
  ['记录卡徽标超过 3 个', [{ type: 'records', query: { dataset: 'd3' }, title_col: 't', badges: ['st', 'who', 'note', 'url'] }]],
  ['记录卡 page_size 超上限', [{ type: 'records', query: { dataset: 'd3' }, title_col: 't', page_size: 201 }]],
];
for (const [name, blocks] of negatives) {
  const errs = validateViewDoc(docOf(blocks), datasets);
  assert.notEqual(errs.length, 0, `${name} 须被拒`);
}
// #1242：select 筛选的 options 放行 { value, label }（各 1～64 字，与纯文本可混用）
{
  const sel = (options) => docOf([{ type: 'filter-bar', fields: [{ name: 'batch', kind: 'select', label: '批次', options }] }]);
  assert.deepEqual(validateViewDoc(sel(['b1', 'b2']), datasets), [], 'select 纯文本 options 兼容');
  assert.deepEqual(validateViewDoc(sel([{ value: 'b1', label: '批次一' }, { value: 'b2', label: '批次二' }]), datasets), [], 'select { value, label } options 须过');
  assert.deepEqual(validateViewDoc(sel(['legacy', { value: 'b1', label: '批次一' }]), datasets), [], 'select 纯文本与 { value, label } 混用须过');
  assert.deepEqual(validateViewDoc(sel([{ value: 'v'.repeat(64), label: '标'.repeat(64) }]), datasets), [], 'select { value, label } 恰好 64 字符须过');
  assert.deepEqual(validateViewDoc(sel(Array.from({ length: 100 }, (_, i) => ({ value: `v${i}`, label: `项${i}` }))), datasets), [], 'select { value, label } 恰好 100 项须过');
  const badOptions = {
    '空数组': [],
    '超过 100 项': Array.from({ length: 101 }, (_, i) => ({ value: `v${i}`, label: `项${i}` })),
    '缺 label': [{ value: 'b1' }],
    '缺 value': [{ label: '批次一' }],
    '空 value': [{ value: '', label: '批次一' }],
    '全空白 label': [{ value: 'b1', label: '   ' }],
    'value 超 64 字': [{ value: 'v'.repeat(65), label: '批次一' }],
    'label 超 64 字': [{ value: 'b1', label: '标'.repeat(65) }],
    'value 非文本': [{ value: 123, label: '批次一' }],
    'label 非文本': [{ value: 'b1', label: null }],
    '多余键': [{ value: 'b1', label: '批次一', extra: true }],
    '数组项为 null': [null],
    '数组项为数字': [42],
    '数组项为嵌套数组': [['b1']],
  };
  for (const [why, opts] of Object.entries(badOptions)) assert.ok(validateViewDoc(sel(opts), datasets).length > 0, `select options 反例 ${why} 须拒`);
  const extraErr = validateViewDoc(sel([{ value: 'b1', label: '批次一', extra: true }]), datasets).find((e) => e.includes('有不认识的键 extra'));
  assert.ok(extraErr?.includes('这里能用的键：value、label'), `select options 多余键须点名并列出可用键（${extraErr}）`);
}
// #1118 5b 记录卡行内下钻：{ view, params?, label } 跳到本台另一份视图，params 是「目标视图筛选字段 → 本块输出列」
{
  const two = (link) => ({ title: '契约台', views: [{ key: 'v', title: '总览', blocks: [{ type: 'records', query: { dataset: 'd3' }, title_col: 't', links: [link] }] }, { key: 'detail', title: '明细', blocks: [{ type: 'filter-bar', fields: [{ name: 'owner', kind: 'search' }] }] }] });
  assert.deepEqual(validateViewDoc(two({ view: 'detail', params: { owner: 'who' }, label: '看明细' }), datasets), [], '行内下钻正例须过');
  assert.deepEqual(validateViewDoc(two({ view: 'detail', label: '看明细' }), datasets), [], '不带筛选的页签链接须过');
  assert.deepEqual(validateViewDoc(two({ view: 'v', label: '回总览' }), datasets), [], '指向本视图自身也可以');
  const bad = {
    '目标视图不存在': { view: 'nope', label: '看明细' },
    '筛选字段不在目标视图筛选栏': { view: 'detail', params: { site: 'who' }, label: '看明细' },
    '取值列不是输出列': { view: 'detail', params: { owner: 'nocol' }, label: '看明细' },
    'col 和 view 同用': { col: 'url', view: 'detail', label: '看明细' },
    'params 为空对象': { view: 'detail', params: {}, label: '看明细' },
    'params 不是对象': { view: 'detail', params: ['who'], label: '看明细' },
    'params 超过 6 项': { view: 'detail', params: Object.fromEntries(Array.from({ length: 7 }, (_, i) => ['f' + i, 'who'])), label: '看明细' },
    '缺 label': { view: 'detail' },
    '只有 params 没有 view': { params: { owner: 'who' }, label: '看明细' },
  };
  for (const [name, link] of Object.entries(bad)) assert.ok(validateViewDoc(two(link), datasets).length > 0, `行内下钻反例 ${name} 须拒`);
  assert.ok(validateViewDoc(two({ view: 'nope', label: '看明细' }), datasets).some((e) => e.includes('v、detail')), '报错列出可用的视图 key');
}
// #1118 5b R1：完整机器契约（VIEW_DOC_SCHEMA）也要表达链接两种写法必须且只能取其一、params 1～6 项（不只靠说明文字）
{
  const recBranch = branches.find((b) => b.properties?.type?.const === 'records' || (Array.isArray(b.properties?.type?.enum) && b.properties.type.enum.includes('records')));
  assert.ok(recBranch, '找到 records 分支');
  const items = recBranch.properties.links.items;
  assert.equal(items.oneOf?.length, 2, 'links.items 用 oneOf 两个分支');
  const [urlB, viewB] = items.oneOf;
  assert.deepEqual([urlB.required, urlB.additionalProperties, Object.keys(urlB.properties)], [['col', 'label'], false, ['col', 'label']], '网址分支：col、label 必填，禁多余键（含 view、params）');
  assert.deepEqual([viewB.required, viewB.additionalProperties, Object.keys(viewB.properties)], [['view', 'label'], false, ['view', 'params', 'label']], '跳转分支：view、label 必填，禁多余键（含 col）');
  assert.deepEqual([viewB.properties.params.minProperties, viewB.properties.params.maxProperties], [1, RECORDS_LIMITS.linkParams], 'params 项数上下限是机器约束、上限取契约常量');
  assert.equal(urlB.properties.label.maxLength, RECORDS_LIMITS.linkLabel, 'label 长度上限取契约常量');
  // 只按这几处结构关键字（required / additionalProperties:false / min/maxProperties）判一个链接能命中几个分支；不是通用 JSON Schema 校验器
  const fits = (b, l) => b.required.every((k) => Object.hasOwn(l, k)) && Object.keys(l).every((k) => Object.hasOwn(b.properties, k))
    && (!l.params || (Object.keys(l.params).length >= (b.properties.params?.minProperties ?? 0) && Object.keys(l.params).length <= (b.properties.params?.maxProperties ?? Infinity)));
  const hits = (l) => items.oneOf.filter((b) => fits(b, l)).length;
  for (const l of [{ col: 'url', label: '查看依据' }, { view: 'detail', label: '看明细' }, { view: 'detail', params: { owner: 'who' }, label: '看明细' }]) assert.equal(hits(l), 1, '合法链接恰好命中一个分支：' + JSON.stringify(l));
  for (const l of [{ label: '明细' }, { col: 'url', view: 'detail', label: '明细' }, { view: 'detail', params: {}, label: '明细' }, { view: 'detail', params: Object.fromEntries(Array.from({ length: RECORDS_LIMITS.linkParams + 1 }, (_, i) => ['f' + i, 'who'])), label: '明细' }, { params: { owner: 'who' }, label: '明细' }])
    assert.equal(hits(l), 0, '机器契约结构上排除：' + JSON.stringify(l));
}

// 五、报错帮会话自己改对：不认识的键点名是哪个，并列出这里能用的键（和契约同一份）
{
  const errs = validateViewDoc(docOf([{ type: 'stat', query: agg, value: 's', colour: 'red' }]), datasets);
  const hit = errs.find((e) => e.includes('有不认识的键 colour'));
  assert.ok(hit, `多写了键：报出是哪个键（${errs.join(' | ')}）`);
  assert.ok(hit.includes(`这里能用的键：${BLOCK_CONTRACT.stat.keys.join('、')}`), `列出 stat 能用的键，和契约一致（${hit}）`);
  const top = validateViewDoc({ title: 'x', views: [{ key: 'v', title: 't', blocks: [] }], theme: 'dark' }, datasets).find((e) => e.includes('有不认识的键 theme'));
  assert.ok(top?.includes('这里能用的键：title、views'), `顶层也列出能用的键（${top}）`);
}
// 五、value_labels（bar、filter-bar）与度量 format 的完整机器形状
{
  const L = VIEW_DOC_CONTRACT.valueLabels;
  const branch = (t) => branches.find((b) => b.properties.type.enum[0] === t);
  const labelText = { type: 'string', minLength: 1, maxLength: L.textMax, pattern: '\\S' };
  const shape = (s) => JSON.parse(JSON.stringify(s, (k, v) => (k === 'description' ? undefined : v)));
  const want = {
    type: 'object', maxProperties: L.columnsMax,
    additionalProperties: {
      type: 'object', minProperties: 1, maxProperties: L.valuesMax, propertyNames: { maxLength: L.valueMax },
      additionalProperties: { oneOf: [labelText, { type: 'object', additionalProperties: false, required: ['text'], properties: { text: labelText, tone: { type: 'string', enum: [...L.tones] } } }] },
    },
  };
  for (const t of ['bar', 'filter-bar']) assert.deepEqual(shape(branch(t).properties.value_labels), want, `${t}.value_labels：机器契约写出完整形状，界限取自 VIEW_DOC_CONTRACT.valueLabels`);
  const fmt = shape(branch('bar').properties.query.properties.measures.items.properties.format);
  assert.deepEqual(fmt, {
    type: 'object', additionalProperties: false,
    properties: { decimals: { type: 'integer', minimum: 0, maximum: MAX_FRACTION_DIGITS }, thousands: { type: 'boolean' }, percent: { type: 'boolean' }, currency: { type: 'string', pattern: CURRENCY_RE.source }, unit: { type: 'string', enum: Object.keys(UNIT_DIVISORS) } },
    not: { anyOf: [{ required: ['currency', 'unit'] }, { required: ['percent', 'currency'], properties: { percent: { const: true } } }, { required: ['percent', 'unit'], properties: { percent: { const: true } } }] },
  }, '度量 format：机器契约写出已知键、类型、界限与三者互斥，常量取自 value-format');

  // 正反例：每条反例写明契约里挡它的规则；服务端同样拒。正例两边都收
  const bar = (vl) => docOf([{ type: 'bar', query: agg, x: 'a', y: ['s'], value_labels: vl }]);
  const fbar = (vl) => docOf([{ type: 'filter-bar', fields: [{ name: 'p', kind: 'select', options: ['x', 'y'] }], value_labels: vl }]);
  const many = (n, f) => Object.fromEntries(Array.from({ length: n }, (_, i) => f(i)));
  const vlCases = [
    ['数组当映射', bar({ a: ['wrong'] }), 'additionalProperties.type = object'],
    ['说法是数字', bar({ a: { open: 7 } }), 'oneOf：既不是字符串也不是对象'],
    ['空映射', fbar({ p: {} }), 'minProperties = 1'],
    [`超过 ${L.valuesMax} 个取值`, bar({ a: many(L.valuesMax + 1, (i) => [`v${i}`, '说']) }), `maxProperties = ${L.valuesMax}`],
    [`取值超过 ${L.valueMax} 字`, bar({ a: { ['x'.repeat(L.valueMax + 1)]: '说' } }), `propertyNames.maxLength = ${L.valueMax}`],
    [`说法超过 ${L.textMax} 字`, bar({ a: { open: '字'.repeat(L.textMax + 1) } }), `maxLength = ${L.textMax}`],
    ['说法全是空白', bar({ a: { open: '   ' } }), 'pattern \\S'],
    ['对象说法没有 text', fbar({ p: { x: { tone: 'success' } } }), 'required text'],
    ['tone 不认识', bar({ a: { open: { text: '开', tone: 'purple' } } }), 'tone enum'],
    ['对象说法多余键', bar({ a: { open: { text: '开', html: '<b>' } } }), 'additionalProperties = false'],
  ];
  for (const [why, d, rule] of vlCases) assert.ok(validateViewDoc(d, datasets).length > 0, `value_labels 反例（契约规则：${rule}）服务端也拒：${why}`);
  assert.ok(validateViewDoc(bar(many(L.columnsMax + 1, (i) => [`c${i}`, { x: '说' }])), datasets).length > 0, `value_labels 超过 ${L.columnsMax} 列（契约规则：maxProperties）服务端也拒`);
  for (const [why, d] of [['文字与 { text, tone } 两种说法', bar({ a: { open: '开', done: { text: '完', tone: 'success' } } })], ['下拉按字段名', fbar({ p: { x: '甲', y: { text: '乙' } } })],
    [`恰好 ${L.valuesMax} 个取值、取值 ${L.valueMax} 字、说法 ${L.textMax} 字`, bar({ a: { ...many(L.valuesMax - 1, (i) => [`v${i}`, '说']), ['x'.repeat(L.valueMax)]: '字'.repeat(L.textMax) } })]])
    assert.deepEqual(validateViewDoc(d, datasets), [], `value_labels 正例服务端收：${why}`);

  // 长度计法两端一致（#1198 增量复评 P2）：契约的 maxLength 按 Unicode 字符计，服务端也按字符计（不按 UTF-16 码元）。
  // 每条用「按字符计是否在上限内」当契约的判定，和服务端的结果逐条对上；含补充平面字符（emoji）与汉字混合
  const emo = (n) => '😀'.repeat(n), han = (n) => '字'.repeat(n);
  const lenCases = [
    ['说法 32 个 emoji', bar({ a: { open: emo(L.textMax) } }), [...emo(L.textMax)].length <= L.textMax],
    ['说法 33 个 emoji', bar({ a: { open: emo(L.textMax + 1) } }), false],
    ['说法 31 汉字 + 1 emoji', bar({ a: { open: han(L.textMax - 1) + '😀' } }), true],
    ['说法 32 汉字 + 1 emoji', bar({ a: { open: han(L.textMax) + '😀' } }), false],
    ['{ text } 32 个 emoji（下拉）', fbar({ p: { x: { text: emo(L.textMax), tone: 'success' } } }), true],
    ['{ text } 33 个 emoji', fbar({ p: { x: { text: emo(L.textMax + 1), tone: 'success' } } }), false],
    ['取值键 64 个 emoji', bar({ a: { [emo(L.valueMax)]: '说' } }), true],
    ['取值键 65 个 emoji', bar({ a: { [emo(L.valueMax + 1)]: '说' } }), false],
    ['取值键 63 汉字 + 1 emoji', bar({ a: { [han(L.valueMax - 1) + '😀']: '说' } }), true],
  ];
  for (const [why, d, schemaOk] of lenCases) assert.equal(validateViewDoc(d, datasets).length === 0, schemaOk, `长度按字符计，契约与服务端一致：${why}（契约判${schemaOk ? '收' : '拒'}）`);

  const fmtCases = [
    [`decimals 超过 ${MAX_FRACTION_DIGITS}`, { decimals: MAX_FRACTION_DIGITS + 1 }, 'decimals maximum'], ['decimals 不是整数', { decimals: 1.5 }, 'decimals type integer'],
    ['不认识的键', { decimals: 1, color: 'red' }, 'additionalProperties = false'], ['thousands 不是布尔', { thousands: 'yes' }, 'thousands type boolean'],
    ['币种小写', { currency: 'cny' }, `currency pattern ${CURRENCY_RE.source}`], ['单位不认识', { unit: '兆' }, 'unit enum'],
    ['percent 与 unit 并存', { percent: true, unit: '万' }, 'not anyOf（percent true + unit）'], ['percent 与 currency 并存', { percent: true, currency: 'CNY' }, 'not anyOf（percent true + currency）'],
    ['currency 与 unit 并存', { currency: 'CNY', unit: '万' }, 'not anyOf（currency + unit）'], ['不是对象', '2', 'type object'],
  ];
  const fmtDefs = new Map([['d', datasets.get('d')]]);
  for (const [why, fm, rule] of fmtCases) {
    assert.equal(columnNumberSpec(fm).ok, false, `format 反例（契约规则：${rule}）columnNumberSpec 拒：${why}`);
    assert.throws(() => planQuery({ dataset: 'd', group: ['a'], measures: [{ fn: 'sum', col: 'n', as: 's', format: fm }] }, fmtDefs, { params: {} }), (e) => e.code === 'invalid', `format 反例在取数描述里也是 invalid：${why}`);
  }
  for (const fm of [{ decimals: 0 }, { decimals: MAX_FRACTION_DIGITS, thousands: false }, { percent: true, decimals: 1 }, { percent: false, currency: 'CNY' }, { unit: '万', decimals: 2 }])
    assert.equal(columnNumberSpec(fm).ok, true, `format 正例服务端收：${JSON.stringify(fm)}`);
}

const { renderComponentCatalog } = await import('./gen-view-doc-schema.mjs');
const componentCatalog = readFileSync(new URL('../skills/wm-data-views/references/views.md', import.meta.url), 'utf8');
assert.equal(componentCatalog, renderComponentCatalog(componentCatalog), '组件一览与服务端契约一致');

console.log(`bench-view-contract-test: ${BLOCK_TYPES.length} 个契约分支同构 + 正反例全部通过；不认识的键报出能用的键`);
