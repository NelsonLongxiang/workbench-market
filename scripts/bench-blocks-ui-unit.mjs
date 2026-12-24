#!/usr/bin/env node
/**
 * 数据视图组件（web/src/bench-blocks）里的纯函数：数字的写法、格子按什么画、图表的系列怎么拼、出错说什么、图表配置只取 token。
 * 用法：node scripts/bench-blocks-ui-unit.mjs
 */
const v = await import('../web/src/bench-blocks/blocks-view.ts');
const c = await import('../web/src/bench-blocks/chart-option.ts');

let pass = 0, fail = 0;
const ok = (n, cond, x = '') => { if (cond) { pass++; console.log(`  ✓ ${n}`); } else { fail++; console.log(`  ✗ ${n} ${typeof x === 'string' ? x : JSON.stringify(x)}`); } };
const col = (name, type, label) => ({ name, type, label });

console.log('数字和格子');
ok('千分位；整数不带小数点', v.fmtNumber(1234567) === '1,234,567' && v.fmtNumber(0) === '0' && v.fmtNumber(-1200) === '-1,200');
ok('小数最多两位，末尾的 0 不留', v.fmtNumber(3373.5) === '3,373.5' && v.fmtNumber(1.005) === '1' && v.fmtNumber(2.456) === '2.46' && v.fmtNumber(-0.5) === '-0.5', [v.fmtNumber(1.005), v.fmtNumber(2.456)]);
ok('不是数字的给「-」', v.fmtNumber(null) === '-' && v.fmtNumber('12') === '-' && v.fmtNumber(NaN) === '-' && v.fmtNumber(Infinity) === '-');
ok('格子的画法按类型推；显式给了就用给的', v.cellKind(col('a', 'integer')) === 'number' && v.cellKind(col('a', 'datetime')) === 'time' && v.cellKind(col('a', 'date')) === 'date' && v.cellKind(col('a', 'boolean')) === 'bool' && v.cellKind(col('a', 'text')) === 'text' && v.cellKind({ ...col('a', 'text'), display: 'person' }) === 'person');
ok('格子的文字：空给「-」，布尔说是否，对象不直接显示', v.cellText(null, 'text') === '-' && v.cellText('', 'text') === '-' && v.cellText(true, 'bool') === '是' && v.cellText(false, 'bool') === '否' && v.cellText({ a: 1 }, 'text') === '-' && v.cellText(1200, 'number') === '1,200');

console.log('统计卡和进度');
const one = { columns: [col('v', 'integer'), col('t', 'integer')], rows: [{ v: 3, t: 12 }, { v: 99, t: 1 }] };
ok('统计卡取第一行；没有数据、不是数字都给空', v.statOf(one, 'v') === 3 && v.statOf({ columns: [], rows: [] }, 'v') === null && v.statOf(null, 'v') === null && v.statOf({ columns: [], rows: [{ v: 'x' }] }, 'v') === null);
ok('进度：比例 = 值 / 总数', JSON.stringify(v.progressOf(one, 'v', 't')) === JSON.stringify({ value: 3, total: 12, ratio: 0.25 }));
ok('进度：总数可以是写死的数字；超过了夹到 1；负的夹到 0', v.progressOf(one, 'v', 2).ratio === 1 && v.progressOf({ columns: [], rows: [{ v: -1 }] }, 'v', 5).ratio === 0);
ok('进度：总数是 0 或负数时没有比例，不除零', v.progressOf({ columns: [], rows: [{ v: 0, t: 0 }] }, 'v', 't').ratio === null && v.progressOf(one, 'v', -3).ratio === null);
ok('进度：没有数据、缺列都给空', v.progressOf(null, 'v', 't') === null && v.progressOf(one, 'nope', 't') === null && v.progressOf({ columns: [], rows: [] }, 'v', 1) === null);

console.log('柱和线的系列');
const wide = { columns: [col('m', 'text', '月'), col('a', 'decimal', '金额'), col('q', 'integer', '件数')], rows: [{ m: '1月', a: 10, q: 1 }, { m: '2月', a: 20, q: 2 }, { m: '1月', a: 5, q: null }] };
let m = v.toSeries(wide, 'm', ['a', 'q']);
ok('多个 y：每个 y 一个系列，名字用列的显示名；类目按出现的先后；同类目相加', m.categories.join() === '1月,2月' && m.series.map((s) => `${s.name}:${s.values.join('/')}`).join() === '金额:15/20,件数:1/2' && !m.merged, m);
ok('每个类目记着它对应的原始行（点了下钻用）', m.rowsAt[0].length === 2 && m.rowsAt[1].length === 1);
const long = { columns: [col('m', 'text'), col('r', 'text'), col('a', 'decimal')], rows: [{ m: 'x', r: '东', a: 1 }, { m: 'x', r: '西', a: 2 }, { m: 'y', r: '东', a: 3 }, { m: 'y', r: null, a: 4 }] };
m = v.toSeries(long, 'm', 'a', 'r');
ok('一个 y 加 series 列：按那一列的取值分系列；缺的格子是空不是 0；空的取值叫「（空）」', m.series.map((s) => `${s.name}:${s.values.map((x) => x ?? '_').join('/')}`).join() === '东:1/3,西:2/_,（空）:_/4', m.series);
const tooMany = { columns: [], rows: ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((r, i) => ({ m: 'x', r, a: i + 1 })) };
m = v.toSeries(tooMany, 'm', 'a', 'r');
ok('系列超过 5 个：留前 4 个，其余并成「其他」并相加', m.merged && m.series.length === v.MAX_SERIES && m.series[4].name === v.OTHER && m.series[4].values[0] === 5 + 6 + 7, m.series);
ok('没有数据：空的类目和系列，不抛错', v.toSeries(null, 'm', 'a').categories.length === 0 && v.toSeries({ columns: [], rows: [] }, 'm', ['a']).series.length === 0);
ok('列名撞上对象原型上的名字不出怪事', v.toSeries({ columns: [], rows: [{ constructor: 'k', toString: 3 }] }, 'constructor', 'toString').series[0].values[0] === 3);
// #1118 1b：横轴类目、拆系列的名字按 value_labels 显示说法；分组仍按原值
{
  const band = { columns: [col('b', 'text'), col('r', 'text'), col('n', 'integer')], rows: [{ b: 'lt10', r: 'e', n: 1 }, { b: 'ge10', r: 'w', n: 2 }, { b: 'lt10', r: 'w', n: 3 }, { b: 'odd', r: null, n: 4 }] };
  const L = { b: { lt10: '少于 10', ge10: { text: '10 及以上', tone: 'success' } }, r: { e: '东区', w: '西区' } };
  const lm = v.toSeries(band, 'b', 'n', 'r', L);
  ok('横轴类目照说法（文字或带颜色的说法都取文字）；没配的照原值', lm.categories.join() === '少于 10,10 及以上,odd', lm.categories);
  ok('拆系列的名字照说法；空值仍叫「（空）」；数值照原值相加', lm.series.map((s) => `${s.name}:${s.values.map((x) => x ?? '_').join('/')}`).join() === '东区:1/_/_,西区:3/2/_,（空）:_/_/4', lm.series);
  const same = v.toSeries({ columns: [], rows: [{ b: 'a', n: 1 }, { b: 'c', n: 2 }] }, 'b', 'n', undefined, { b: { a: '同一句', c: '同一句' } });
  ok('两个取值配了同一句说法：仍各自一格，不合并', same.categories.length === 2 && same.series[0].values.join() === '1,2', same);
  ok('不给 value_labels：和原来一样', v.toSeries(band, 'b', 'n').categories.join() === 'lt10,ge10,odd');
  // R1：两个系列原值配了同一句说法：仍是两个系列、不相加；显示名带原值区分
  const twin = v.toSeries({ columns: [], rows: [{ b: 'x', r: 'e', n: 1 }, { b: 'x', r: 'w', n: 2 }] }, 'b', 'n', 'r', { r: { e: '同一区', w: '同一区' } });
  ok('两个系列原值同一说法：两个系列各自的值，名字带原值区分', twin.series.map((s) => `${s.name}:${s.values.join()}`).join('|') === '同一区（e）:1|同一区（w）:2', twin.series);
  const clash = v.toSeries({ columns: [], rows: [{ b: 'x', r: 'a', n: 1 }, { b: 'x', r: 'b', n: 2 }, { b: 'x', r: null, n: 3 }, { b: 'x', r: 'z', n: 4 }] }, 'b', 'n', 'r', { r: { a: 'b', z: '（空）' } });
  ok('说法撞上另一行的原值、撞上「（空）」：都不合并，各自带原值区分', clash.series.length === 4 && clash.series.map((s) => s.values[0]).join() === '1,2,3,4' && new Set(clash.series.map((s) => s.name)).size === 4, clash.series);
  const six = v.toSeries({ columns: [], rows: ['a', 'b', 'c', 'd', 'e', 'f'].map((r, i) => ({ b: 'x', r, n: i + 1 })) }, 'b', 'n', 'r', { r: { a: '同', b: '同' } });
  ok('同说法不减少系列数：六个原值仍并出「其他」', six.merged && six.series.length === v.MAX_SERIES);
  const catTwin = v.toSeries({ columns: [], rows: [{ b: 'a', n: 1 }, { b: 'c', n: 2 }] }, 'b', 'n', undefined, { b: { a: '同一句', c: '同一句' } });
  ok('类目同说法：显示名带原值区分，点图反查不会落到另一格', catTwin.categories.join() === '同一句（a）,同一句（c）');
  ok('下拉选项：文本照说法显示、值仍是原文；{value,label} 照用；不认识的项丢掉', JSON.stringify(v.filterOptions('stage', ['p0', 'p9', { value: 'x', label: '叉' }, 5, null], { stage: { p0: '首单' } })) === JSON.stringify([{ value: 'p0', label: '首单' }, { value: 'p9', label: 'p9' }, { value: 'x', label: '叉' }]));
  ok('下拉选项：说法表里继承来的键不当说法', v.filterOptions('stage', ['toString'], { stage: {} })[0].label === 'toString');
}

console.log('饼');
let p = v.toSlices({ columns: [], rows: [{ k: '甲', n: 3 }, { k: '乙', n: 7 }, { k: '甲', n: 2 }, { k: '丙', n: 0 }, { k: '丁', n: -4 }, { k: '戊', n: 'x' }] }, 'k', 'n');
ok('按标签合并、从大到小；不是正数的不画', p.slices.map((s) => `${s.name}:${s.value}`).join() === '乙:7,甲:5' && p.total === 12 && !p.merged && p.slices[1].rows.length === 2, p.slices);
p = v.toSlices({ columns: [], rows: [9, 8, 7, 6, 5, 4, 3].map((n, i) => ({ k: `k${i}`, n })) }, 'k', 'n');
ok('超过 5 块：小的并成「其他」', p.merged && p.slices.length === 5 && p.slices[4].name === v.OTHER && p.slices[4].value === 5 + 4 + 3 && p.slices[4].rows.length === 3);

console.log('四种状态和宽度');
ok('空：没有数据、rows 不是数组、一行也没有', v.isEmptyData(null) && v.isEmptyData({ columns: [], rows: 'x' }) && v.isEmptyData({ columns: [], rows: [] }) && !v.isEmptyData(one));
{
  // 空块说什么：看有没有起作用的条件、是不是人选的
  const F = (...value) => ({ dataset: 'd', filter: value.map((v) => ({ col: 'c', op: '=', ...v })) }), fixed = { value: '甲' }, bar = { value: '$site' }, many = { op: 'in', values: '$site' };
  const NONE = undefined, FIXED = '没有符合条件的数据', PICKED = '按现在选的条件没有数据，换一个再看';
  ok('空块：没写条件，或只引用了没选的筛选项：不说有条件', [v.emptyText({ dataset: 'd' }, {}), v.emptyText(F(bar), {}), v.emptyText(F(bar), { site: '' }), v.emptyText(F(many), { other: '北' }), v.emptyText(F(bar), undefined), v.emptyText(undefined, {}), v.emptyText(F({ value: '$constructor' }), {})].every((x) => x === NONE));
  ok('空块：视图里写死的条件、只看当前版本：说没有符合条件的', [v.emptyText(F(fixed), {}), v.emptyText(F({ op: 'is_null' }), {}), v.emptyText(F({ op: 'in', values: ['甲'] }), {}), v.emptyText({ dataset: 'd', current_only: true }, {}), v.emptyText(F(fixed, bar), {})].every((x) => x === FIXED));
  ok('空块：筛选栏里选了的在起作用：请人换一个（同时有写死的条件也一样）', v.emptyText(F(bar), { site: '北' }) === PICKED && v.emptyText(F(many), { site: '北' }) === PICKED && v.emptyText(F(fixed, bar), { site: '北' }) === PICKED);
}
const said = ['timeout', 'limit', 'invalid', 'not_found', 'busy', 'forbidden', 'internal', 'whatever'].map((code) => v.errorText({ code, message: 'SQLITE_ERROR: no such column c_x in ds_y' }));
ok('出错的说法：每种都是一句人话，不带服务端的原话和代号', said.every((s) => s.length > 8 && !/SQLITE|c_x|ds_y|timeout|limit|invalid|internal/.test(s)) && new Set(said).size === 7, said);
ok('宽度落到 3 / 4 / 6 / 12；不给时按类型', [1, 3, 4, 5, 6, 7, 12].map((s) => v.snapSpan(s, 'bar')).join() === '3,3,4,6,6,12,12' && v.snapSpan(undefined, 'stat') === 3 && v.snapSpan(undefined, 'table') === 12 && v.snapSpan(undefined, 'pie') === 6 && v.snapSpan('6', 'filter-bar') === 12);

console.log('取值 → 说法');
const L = { status: { done: { text: '已完成', tone: 'success' }, doing: '进行中', odd: { text: '怪', tone: 'purple' }, bad: { tone: 'danger' }, empty: '' } };
ok('对照里有的：给说法和颜色；只写文字的没有颜色', JSON.stringify(v.valueLabel(L, 'status', 'done')) === '{"text":"已完成","tone":"success"}' && JSON.stringify(v.valueLabel(L, 'status', 'doing')) === '{"text":"进行中"}');
ok('对照里没有的取值、没有对照的列：不给说法（表格显示灰色原文）', v.valueLabel(L, 'status', 'late') === null && v.valueLabel(L, 'other', 'done') === null && v.valueLabel(null, 'status', 'done') === null && v.valueLabel('x', 'status', 'done') === null);
ok('不认识的颜色当成缺省；没有文字的不算', v.valueLabel(L, 'status', 'odd').tone === 'default' && v.valueLabel(L, 'status', 'bad') === null && v.valueLabel(L, 'status', 'empty') === null);
ok('取值和列名撞上对象原型上的名字：不当成有对照', v.valueLabel(L, 'status', 'constructor') === null && v.valueLabel(L, 'toString', 'done') === null && v.valueLabel(L, '__proto__', 'x') === null);
// 只认自己带的键：继承来的、原型上的一律当作没有（这三条在把 Object.hasOwn 换成普通下标取值时会红）
ok('列是继承来的：当作没有对照', v.valueLabel(Object.create({ status: { done: '继承来的' } }), 'status', 'done') === null && v.valueLabel({}, 'constructor', 'name') === null && v.valueLabel({}, 'toString', 'name') === null && v.valueLabel({}, '__proto__', 'constructor') === null);
ok('取值是继承来的：当作没有说法', v.valueLabel({ status: Object.create({ done: '继承来的', late: { text: '也是继承来的' } }) }, 'status', 'done') === null && v.valueLabel({ status: Object.create({ late: { text: '也是继承来的' } }) }, 'status', 'late') === null && v.valueLabel({ status: {} }, 'status', 'constructor') === null && v.valueLabel({ status: {} }, 'status', '__proto__') === null && v.valueLabel({ status: {} }, 'status', 'toString') === null);
ok('数字、布尔的取值按文本对', v.valueLabel({ n: { 1: '一', true: '是' } }, 'n', 1).text === '一' && v.valueLabel({ n: { 1: '一', true: '是' } }, 'n', true).text === '是');
const wl = v.withLabelColumns({ columns: [col('status', 'text'), col('n', 'integer'), { ...col('who', 'text'), display: 'person' }], rows: [] }, { status: {}, who: {} });
ok('有对照的列按状态画；已经指定了画法的不改；别的列不动', wl.columns[0].display === 'status' && wl.columns[1].display === undefined && wl.columns[2].display === 'person' && v.withLabelColumns(null, L) === null);

console.log('按值着色');
const R = v.toneRules([{ col: 'm', op: '<', value: 20, tone: 'danger' }, { col: 'm', op: '<', value: 25, tone: 'warning' }, { col: 'm', op: '>=', value: 30, tone: 'success' }]);
ok('最多两条规则；写错的当作没有', R.length === 2 && v.toneRules('x').length === 0 && v.toneRules([{ col: 'm', op: 'like', value: 1, tone: 'danger' }, { col: 'm', op: '<', value: '20', tone: 'danger' }, { col: 'm', op: '<', value: 1, tone: '#ff0000' }, { col: 'm', op: 'constructor', value: 1, tone: 'danger' }, null]).length === 0);
ok('按先后，第一条满足的算；都不满足没有；那一列不是数字没有', v.toneOf({ m: 12 }, R) === 'danger' && v.toneOf({ m: 22 }, R) === 'warning' && v.toneOf({ m: 40 }, R) === null && v.toneOf({ m: '12' }, R) === null && v.toneOf({}, R) === null && v.toneOf(undefined, R) === null);
ok('行里那一列是继承来的、或者列名是原型上的名字：当作没有这个值', v.toneOf(Object.create({ m: 5 }), R) === null && v.toneOf({}, v.toneRules([{ col: 'constructor', op: '!=', value: 0, tone: 'danger' }, { col: '__proto__', op: '!=', value: 0, tone: 'danger' }])) === null && v.toneOf(Object.create({ toString: 1 }), v.toneRules([{ col: 'toString', op: '>', value: 0, tone: 'danger' }])) === null);
ok('六种比较符', ['<', '<=', '>', '>=', '=', '!='].map((op) => v.toneOf({ m: 20 }, v.toneRules([{ col: 'm', op, value: 20, tone: 'danger' }])) ? 1 : 0).join('') === '010110');
ok('说明那一行：红 = 列的显示名 低于 值（带单位）', v.toneNote(R, { columns: [col('m', 'decimal', '毛利率')], rows: [] }, '%') === '红 = 毛利率低于 20%；黄 = 毛利率低于 25%', v.toneNote(R, { columns: [col('m', 'decimal', '毛利率')], rows: [] }, '%'));

console.log('图表配置只取 token');
const T = { series: ['#111111', '#222222', '#333333', '#444444', '#555555'], muted: '#999999', tones: { danger: '#aa0001', warning: '#aa0002', success: '#aa0003' }, text: '#000001', textSecondary: '#000002', border: '#000003', surface: '#000004', fontFamily: 'F', fontSize: 12 };
const hexes = (o) => [...new Set(JSON.stringify(o).match(/#[0-9a-fA-F]{3,8}\b/g) ?? [])];
const model = { categories: ['a', 'b'], series: [{ name: 's1', values: [1, 2] }, { name: 's2', values: [3, null] }] };
const allowed = new Set([...T.series, T.muted, ...Object.values(T.tones), T.text, T.textSecondary, T.border, T.surface]);
for (const [name, o] of [['柱', c.cartesianOption('bar', model, T, { stacked: true })], ['横向柱', c.cartesianOption('bar', model, T, { horizontal: true })], ['线', c.cartesianOption('line', model, T, { area: true })], ['饼', c.pieOption([{ name: 'a', value: 1 }], T, { donut: true })]]) {
  ok(`${name}：出现的色值都是递进来的 token，没有图表库自带的颜色`, hexes(o).every((h) => allowed.has(h)) && o.color === T.series && o.textStyle.fontFamily === 'F', hexes(o));
}
const amountText = (n) => v.fmtColumnNumber(n, { format: { unit: '万', decimals: 2 } });
const ratioText = (n) => v.fmtColumnNumber(n, { format: { percent: true, decimals: 2 } });
const formatted = c.cartesianOption('bar', model, T, { horizontal: true, valueFmt: amountText });
ok('图表数值轴和提示使用列格式', formatted.xAxis.axisLabel.formatter(7000) === '0.70万' && formatted.tooltip.valueFormatter(7000) === '0.70万');
const mixed = c.cartesianOption('bar', model, T, { seriesFmt: [amountText, ratioText] });
ok('混合量纲共用原数值轴，各系列提示保留列格式', !mixed.yAxis.axisLabel.formatter && mixed.series[0].tooltip.valueFormatter(7000) === '0.70万'
  && mixed.series[1].tooltip.valueFormatter(0.15) === '15.00%');
let o = c.cartesianOption('bar', model, T, { horizontal: true });
ok('横向柱：类目在纵轴，从上往下排', o.yAxis.type === 'category' && o.yAxis.inverse === true && o.xAxis.type === 'value');
ok('只有一个系列时不画图例；多个时画', c.cartesianOption('bar', { categories: ['a'], series: [model.series[0]] }, T).legend.show === false && o.legend.show === true);
ok('堆叠：各系列同一个 stack；不堆叠没有', c.cartesianOption('bar', model, T, { stacked: true }).series.every((s) => s.stack === 'total') && o.series.every((s) => s.stack === undefined));
o = c.cartesianOption('line', { ...model, merged: true }, T);
ok('并出来的「其他」用中性色，别的系列不动', o.series[1].color === T.muted && o.series[0].color === undefined);
o = c.pieOption([{ name: 'a', value: 2 }, { name: '其他', value: 1 }], T, { merged: true });
ok('饼：并出来的那一块用中性色；环形和实心的半径不同', o.series[0].data[1].itemStyle.color === T.muted && o.series[0].data[0].itemStyle === undefined && o.series[0].radius[0] === 0 && c.pieOption([], T, { donut: true }).series[0].radius[0] !== 0);

const single = { categories: ['a', 'b', 'c'], series: [{ name: 's', values: [1, 2, 3] }] };
o = c.cartesianOption('bar', single, T, { tones: ['danger', null, 'warning'] });
ok('按值着色：只有那几根柱子换成语义色，别的还是系列的颜色', o.series[0].data[0].itemStyle.color === T.tones.danger && o.series[0].data[1] === 2 && o.series[0].data[2].itemStyle.color === T.tones.warning && hexes(o).every((h) => allowed.has(h)));
ok('多个系列、线图：不按值着色', c.cartesianOption('bar', model, T, { tones: ['danger', 'danger'] }).series[0].data[0] === 1 && c.cartesianOption('line', single, T, { tones: ['danger', null, null] }).series[0].data[0] === 1);
o = c.pieOption([{ name: 'a', value: 1 }], T, { donut: true });
ok('饼的半径按像素定（块再宽也不变大）；图例缺省在右，窄的时候在下', typeof o.series[0].radius[1] === 'number' && o.legend.orient === 'vertical' && c.pieOption([{ name: 'a', value: 1 }], T, { legendBelow: true }).legend.bottom === 0);

console.log('排版：块的宽度、表格的短值列');
const T3 = (t, span) => (span === undefined ? { type: t } : { type: t, span });
// 试点看板（驾驶舱里筛选栏不画）：两张统计卡、一张进度卡先各 3 栏，柱图放不下，独占下一行——撑满；三张卡平分剩下的 3 栏，各 4 栏
ok('独占一行、没写 span 的图撑满这一行（不留半边空白）', JSON.stringify(v.layoutSpans([T3('stat'), T3('stat'), T3('progress'), T3('bar')])) === '[4,4,4,12]', v.layoutSpans([T3('stat'), T3('stat'), T3('progress'), T3('bar')]));
ok('一行三张没写 span 的卡：各 4 栏，右边缘对齐（统筹 11-13）', JSON.stringify(v.layoutSpans([T3('stat'), T3('stat'), T3('stat')])) === '[4,4,4]');
ok('一行两张卡各 6 栏、四张各 3 栏、五张：四张一行、第五张独占下一行撑满', JSON.stringify(v.layoutSpans([T3('stat'), T3('progress')])) === '[6,6]' && JSON.stringify(v.layoutSpans([T3('stat'), T3('stat'), T3('stat'), T3('stat')])) === '[3,3,3,3]' && JSON.stringify(v.layoutSpans([T3('stat'), T3('stat'), T3('stat'), T3('stat'), T3('stat')])) === '[3,3,3,3,12]');
ok('写了 span 的卡不动，剩下的平分给没写的：写了 4 栏的一张加两张没写的，没写的各 4 栏', JSON.stringify(v.layoutSpans([T3('stat', 4), T3('stat'), T3('stat')])) === '[4,4,4]');
ok('平分后落不到 4 / 6 / 12 上就不分：两张卡加一张写了 3 栏的卡，余 3 栏不分', JSON.stringify(v.layoutSpans([T3('stat'), T3('stat'), T3('stat', 3)])) === '[3,3,3]');
ok('一张卡加一张没写 span 的图：卡 6 栏、图 6 栏', JSON.stringify(v.layoutSpans([T3('stat'), T3('bar')])) === '[6,6]');
ok('平分出来的宽度不在 3 / 4 / 6 / 12 里就不分：一张没写的卡加一张写了 4 栏的块，余 5 栏（3+5=8 栅格认不了），照旧 [3,4]', JSON.stringify(v.layoutSpans([T3('stat'), T3('stat', 4)])) === '[3,4]', v.layoutSpans([T3('stat'), T3('stat', 4)]));
ok('一行放得下的照旧：统计卡两张加一张图正好 12 栏', JSON.stringify(v.layoutSpans([T3('stat'), T3('stat'), T3('bar')])) === '[3,3,6]');
ok('写了 span 的照写的来，独占一行也不撑（三张没写的卡照样平分自己那一行）', JSON.stringify(v.layoutSpans([T3('stat'), T3('stat'), T3('progress'), T3('bar', 6)])) === '[4,4,4,6]');
ok('卡全写了 span：照写的，右边留空也不动', JSON.stringify(v.layoutSpans([T3('stat', 3), T3('stat', 3), T3('progress', 3), T3('bar')])) === '[3,3,3,12]');
ok('两张图一行各 6 栏；第三张独占下一行撑满', JSON.stringify(v.layoutSpans([T3('bar'), T3('line'), T3('pie')])) === '[6,6,12]');
ok('表格、筛选栏本来就是 12 栏', JSON.stringify(v.layoutSpans([T3('filter-bar'), T3('table')])) === '[12,12]');
ok('短值列（日期、数字、状态）按最长的值给宽度，日期「2026-01-25」放得下不折行', (v.nowrapWidth('date', '日期', ['2026-01-25', '2026-02-05']) ?? 0) >= 10 * 7.5 + 32 && v.nowrapWidth('number', '用时', ['13']) >= 64 && v.nowrapWidth('status', '结果', ['正常', '异常']) >= 64);
ok('列标题比值长时按标题算（表头也不折行）；中日韩字符按两个单位', v.nowrapWidth('number', '本月应巡检次数', ['9']) > v.nowrapWidth('number', 'n', ['9']));
ok('文本、人、席位列不给宽度（分剩下的、超长省略）；宽度有上限', v.nowrapWidth('text', '名字', ['x']) === undefined && v.nowrapWidth('person', '人', ['x']) === undefined && v.nowrapWidth('seat', '席位', ['x']) === undefined && v.nowrapWidth('number', 'n', ['9'.repeat(200)]) === 240);

console.log('表格的表头');
ok('有说明名用说明名；没有（空、空白、没给）写「第 N 列」，按页面上的次序，不露列名', v.tableHead(col('qty', 'integer', '件数'), 0) === '件数' && v.tableHead(col('qty', 'integer', ''), 2) === '第 3 列' && v.tableHead(col('qty', 'integer', '  '), 0) === '第 1 列' && v.tableHead(col('qty', 'integer'), 1) === '第 2 列');

console.log('在表里找');
{
  const hit = (cells, find) => v.hasWords(v.findText(cells), v.findWords(find));
  ok('空格隔开的几个词都要有，先后不限；多敲的空格不算；不分大小写', hit(['风机 20 号', '北区'], '北区 风机') && !hit(['风机 20 号', '南区'], '北区 风机') && hit(['SKU-A1', '北区'], '  sku-a1\t 北 ') && hit(['sku-a1'], 'SKU') && v.findWords(' \u3000 ').length === 0);
  ok('字中间的空格、全角半角不计较', hit(['风机 20 号'], '风机20号') && hit(['ＳＫＵ－１（样品）'], 'sku-1(样') && hit(['1,234.50'], '１，２３４'));
  ok('一个词不会跨着两格对上', !hit(['风机', '20 号'], '机2') && hit(['风机 20 号'], '机2'));
  const note = (o) => v.tableNote({ found: null, sorted: false, rows: 200, truncated: false, ...o });
  ok('表头下面那句：没在找、都显示全了就不说；找到几行；没找到', note({}) === '' && note({ sorted: true }) === '' && note({ found: 3 }) === '找到 3 行。' && note({ found: 0 }) === '没有找到。');
  ok('没显示全：排、找、又找又排各说清只管显示出来的这些；都没有就不说', note({ truncated: true }) === '' && note({ truncated: true, sorted: true }) === '只在显示出来的 200 行里排，没显示的行不在内。'
    && note({ truncated: true, found: 3 }) === '找到 3 行。只在显示出来的 200 行里找，没显示的行不在内。' && note({ truncated: true, found: 0, sorted: true }) === '没有找到。只在显示出来的 200 行里找和排，没显示的行不在内。');
}

console.log('点表头排序');
{
  const K = (list) => list.map((x) => v.sortKey(x)), S = (list, desc) => v.sortRows(list, v.sortKey, desc), J = JSON.stringify;
  ok('整格是一个数的文字当数比：千分位、金额、百分数、负数', J(K(['1,234.50', '¥12', '-3', '12%', '-¥1,200', '¥-5', ' 7 ', '+8'])) === J([1234.5, 12, -3, 12, -1200, -5, 7, 8]));
  const words = ['约 3 件', '3 天', '2026-01', '1e5', '1.2.3', '1234567890123456', '12a', '12,15,18', '1,23'];
  ok('带别的字的、日期、科学计数、逗号隔开的几个数、十五位以上的编号照文字比', J(K(words)) === J(words));
  ok('空、空白、不是数的数都当空；是否当 1 和 0；0 不是空', J(K([null, undefined, '', '  ', NaN, true, false, 0])) === J([null, null, null, null, null, 1, 0, 0]));
  ok('文字列里的数：20 在 100 前面，不照字母排', J(S(['100', '20', '9', '1,000'], false)) === J(['9', '20', '100', '1,000']) && J(S(['100', '20', '9'], true)) === J(['100', '20', '9']));
  ok('空的正着排、倒着排都在最后', J(S(['b', null, 'a', ''], false)) === J(['a', 'b', null, '']) && J(S(['b', null, 'a', ''], true)) === J(['b', 'a', null, '']));
  const same = [{ k: 1, n: 'x' }, { k: 2, n: 'y' }, { k: 1, n: 'z' }, { k: 2, n: 'w' }], asIs = J(same);
  ok('一样大的保持原来的先后，正倒都是；原来的数组不动', v.sortRows(same, (r) => r.k, false).map((r) => r.n).join('') === 'xzyw' && v.sortRows(same, (r) => r.k, true).map((r) => r.n).join('') === 'ywxz' && J(same) === asIs);
  ok('文字里带的数认得出来：第 2 次在第 10 次前面；中文按拼音', J(S(['第 10 次', '第 2 次'], false)) === J(['第 2 次', '第 10 次']) && J(S(['中', '安', '北'], false)) === J(['安', '北', '中']));
  ok('有数有文字的列：正着排数在前，不会两头乱跳', J(S(['b', '（待定）', 1.5, '-3', '1.25', 3], false)) === J(['-3', '1.25', 1.5, 3, '（待定）', 'b']) && J(S(['b', '（待定）', 1.5, '-3', '1.25', 3], true)) === J(['b', '（待定）', 3, 1.5, '1.25', '-3']));
  ok('第一下：数、日期、时间、是否先看大的，文字、状态、人先正序；文字列里全是数的当数', ['number', 'date', 'time', 'bool'].every((k) => v.bigFirst(k, [])) && ['status', 'person', 'seat'].every((k) => !v.bigFirst(k, [1])) && !v.bigFirst('text', ['a', 1]) && !v.bigFirst('text', [null, null]) && !v.bigFirst('text', []) && v.bigFirst('text', [1, null, 2]));
  ok('悬停说的是点一下会怎样：数、日期、是否、文字各有各的说法，第三下回到原来的次序', J([v.sortHint('number', true, null), v.sortHint('number', true, true), v.sortHint('number', true, false)]) === J(['点一下从大到小排', '点一下改成从小到大排', '点一下回到原来的次序'])
    && v.sortHint('date', true, null) === '点一下从新到旧排' && v.sortHint('bool', true, null) === '点一下把「是」排在前' && v.sortHint('text', false, null) === '点一下按正序排' && v.sortHint('text', false, false) === '点一下改成按倒序排' && v.sortHint('text', false, true) === '点一下回到原来的次序' && v.sortHint('text', true, null) === '点一下从大到小排');
  const labels = { state: { a: { text: '按时完成', tone: 'success' }, b: '进行中', c: { text: '已超期', tone: 'danger' }, d: '待安排', e: { text: '快到期', tone: 'warning' } } }, st = (x) => v.statusKey(x, v.valueLabel(labels, 'state', x));
  ok('状态列：要留意的在前（红、橙、灰、绿），同色按说法排，没配说法的再往后，空的最后；倒着排空的还在最后', v.sortRows(['a', null, 'zz', 'b', 'c', '', 'd', 'e'], st, false).join() === 'c,e,d,b,a,zz,,' && v.sortRows(['a', null, 'zz', 'b', 'c', '', 'd', 'e'], st, true).join() === 'zz,a,b,d,e,c,,');
  ok('状态列的悬停', v.sortHint('status', false, null) === '点一下按状态排' && v.sortHint('status', false, false) === '点一下改成反过来排' && v.sortHint('status', false, true) === '点一下回到原来的次序');
}

// 表格组件本身（React，这里不渲染）：表头和列宽都经 tableHead，源码里不再有拿列名兜底的写法（页面上的真实表头由前端的浏览器回归核）
const tableSrc = (await import('node:fs')).readFileSync(new URL('../web/src/bench-blocks/Table.tsx', import.meta.url), 'utf8');
// 表头文字的唯一来源是 tableHead（#1285 起它可能被包一层铅笔，所以这里不再钉 title 的具体形式，只钉来源与不得拿列名兜底）
ok('表格组件的表头经 tableHead，没有「label || name」的兜底', /const head = tableHead\(c, i\)/.test(tableSrc) && !/label \|\| c\.name/.test(tableSrc));
// #1285 在表格里直接改：表头的铅笔、能不能改、怎么存，在 scripts/bench-cell-edit-browser.mjs 里用真实例、真浏览器核，这里不再核源码长什么样
const nativeSrc = (await import('node:fs')).readFileSync(new URL('../web/src/bench-blocks/NativeTable.tsx', import.meta.url), 'utf8');
// #1287 来源抽屉里数据集说明：判据在纯函数里，组件只照它出图标
{
  const { datasetDescriptionOf } = await import('../web/src/bench-table-view.ts');
  ok('#1287 数据集说明：去首尾空白；空、只有空白、缺省、不是文本都不出', datasetDescriptionOf({ dataset_description: '  用途：对账\n维护方：甲  ' }) === '用途：对账\n维护方：甲'
    && datasetDescriptionOf({ dataset_description: '' }) === null && datasetDescriptionOf({ dataset_description: '  \n ' }) === null
    && datasetDescriptionOf({}) === null && datasetDescriptionOf({ dataset_description: 3 }) === null && datasetDescriptionOf(null) === null && datasetDescriptionOf([]) === null);
  ok('#1356 跟进：只有零宽字符、NBSP、全角空格或它们混在一起都不出；有可见内容时原样给（内部零宽不删）',
    datasetDescriptionOf({ dataset_description: '\u200B' }) === null && datasetDescriptionOf({ dataset_description: '\u200C\u200D' }) === null
    && datasetDescriptionOf({ dataset_description: '\u2060' }) === null && datasetDescriptionOf({ dataset_description: '\uFEFF' }) === null
    && datasetDescriptionOf({ dataset_description: '\u00A0\u00A0' }) === null && datasetDescriptionOf({ dataset_description: '\u3000\u3000' }) === null
    && datasetDescriptionOf({ dataset_description: ' \u200B\u00A0\u3000\n\u2060 ' }) === null
    && datasetDescriptionOf({ dataset_description: '0' }) === '0' && datasetDescriptionOf({ dataset_description: '用途\u200B：对账' }) === '用途\u200B：对账'
    && datasetDescriptionOf({ dataset_description: '\u200B用途' }) === '\u200B用途');
  ok('#1287 抽屉在数据集名称旁按 datasetDescriptionOf 出说明图标，悬停全文保留换行',
    /\{detail\.dataset_title\}\{datasetDescriptionOf\(detail\) && <Tooltip title=\{<span className="wm-ds-desc-full">\{datasetDescriptionOf\(detail\)\}<\/span>\}>/.test(nativeSrc)
    && /data-testid="bench-row-dataset-desc"/.test(nativeSrc) && /aria-label="数据集说明"/.test(nativeSrc) && /tabIndex=\{0\}/.test(nativeSrc));
}

// 筛选栏的值（连着改两个筛选，第一个不丢）
{
  const F = [{ name: 'month', default: '2026-01' }, { name: 'site' }, { name: 'owner', default: '' }];
  ok('筛选栏的值：视图缺省值打底，人选的盖上去；空值不算', JSON.stringify(v.filterBarValue(F, { site: '北区', owner: '' })) === JSON.stringify({ month: '2026-01', site: '北区' }));
  ok('……人选的月份盖过缺省值', v.filterBarValue(F, { month: '2026-03' }).month === '2026-03');
  // 第一个筛选改完、取数还在路上：上一次取数回来的 params 还是旧的 {}；按人选的算，第二次改动不会冲掉第一个
  const chosenAfterFirst = { site: '北区' };
  const next = { ...v.filterBarValue(F, chosenAfterFirst), owner: '合成甲' };
  ok('连着改两个筛选：第二次改动基于人选的值，第一个还在', next.site === '北区' && next.owner === '合成甲', next);
}

// 记录卡（records，#858）
{
  const srv = await import('../server/src/bench-views.ts');
  const LINKS = ['https://example.com/a?b=1', 'http://x.y', ' https://ok.com ', 'HTTPS://UP.com/p', 'javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,<b>x</b>', '//evil.example/x', '/rel/path', 'rel/path', 'ftp://x.y', 'https://u:p@h.example/', 'https:///nohost', 'https://', '', null, 5, 'https://ex.com/' + 'a'.repeat(2100)];
  ok('来源链接：页面和服务端用同一套规则（每一种写法两边结果一样）', LINKS.every((x) => JSON.stringify(v.safeLink(x)) === JSON.stringify(srv.safeLink(x))), LINKS.map((x) => [x, v.safeLink(x), srv.safeLink(x)]).filter(([, a, b]) => JSON.stringify(a) !== JSON.stringify(b)));
  ok('来源链接：只认 http(s) 完整网址，host 只给主机名', JSON.stringify(v.safeLink('https://example.com/a?b=1')) === JSON.stringify({ href: 'https://example.com/a?b=1', host: 'example.com' }));
  ok('来源链接：javascript:、data:、相对地址、协议相对地址（//）、ftp、带账号密码、没主机名都不认', ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,x', '//evil.example/x', '/rel/path', 'rel/path', 'ftp://x.y', 'https://u:p@h.example/', 'https:///nohost'].every((x) => v.safeLink(x) === null));
  const XSS = '<script>alert(1)</script><img src=x onerror=alert(2)>';
  const data = { columns: [{ name: 't', type: 'text', label: '事项' }, { name: 'st', type: 'text', label: '状态' }, { name: 'who', type: 'text', label: '负责人' }, { name: 'note', type: 'text', label: '说明' }, { name: 'day', type: 'date', label: '约定日期' }, { name: 'url', type: 'text', label: '来源' }, { name: 'url2', type: 'text', label: '资料' }],
    rows: [
      { t: XSS, st: 'open', who: null, note: XSS, day: null, url: 'https://ok.example/doc', url2: 'javascript:alert(3)' },
      { t: '第二件', st: 'weird', who: '合成乙', note: '短', day: '2026-11-21', url: 'https://ok.example/x', url2: null },
    ], truncated: false };
  const spec = { title_col: 't', badges: ['st'], fields: ['who'], details: ['note'], date_col: 'day', links: [{ col: 'url', label: '查看依据' }, { col: 'url2', label: '打开资料' }], value_labels: { st: { open: { text: '进行中', tone: 'warning' } } } };
  const targets = data.rows.map((r) => spec.links.map((l) => srv.safeLink(r[l.col])));
  const cards = v.recordCards(data, spec, targets);
  ok('字段一律当纯文本：带 <script>、<img onerror> 的值原样当文字给出（标题、次要字段都是）', cards[0].title === XSS && cards[0].details[0].text === XSS);
  ok('空值写「—」、空日期写「未填」，不当成完成', cards[0].fields[0].text === '—' && cards[0].fields[0].empty && cards[0].date === '未填' && cards[1].date === '2026-11-21');
  ok('徽标：有说法的照说法和语气；没有说法的照原值、标未定义的取值', cards[0].badges[0].text === '进行中' && cards[0].badges[0].tone === 'warning' && !cards[0].badges[0].undefinedValue && cards[1].badges[0].text === 'weird' && cards[1].badges[0].undefinedValue);
  ok('字段说明名取列的 label', cards[0].fields[0].label === '负责人' && cards[0].details[0].label === '说明');
  ok('来源链接：http(s) 给 href 和主机名；javascript: 标无效；这一行没有的不显示', JSON.stringify(cards[0].links) === JSON.stringify([{ label: '查看依据', href: 'https://ok.example/doc', host: 'ok.example' }, { label: '打开资料', invalid: true }]) && cards[1].links.length === 1);
  const noServer = v.recordCards(data, spec, undefined);
  ok('服务端没给核过的链接：一律当无效，不渲染成链接（两边都认才给）', noServer[0].links.every((l) => l.invalid === true));
  const mismatch = v.recordCards(data, spec, [[{ href: 'https://other.example/', host: 'other.example' }, null], [null]]);
  ok('服务端核出来的地址和页面核出来的不是同一个：当无效', mismatch[0].links[0].invalid === true);
  ok('长文字（超过 120 字或有换行）先收起', v.isLongText('x'.repeat(121)) && v.isLongText('a\nb') && !v.isLongText('短'));
  ok('记录卡缺省占一整行', v.snapSpan(undefined, 'records') === 12);
  // #1118 5b：跳到本台另一份视图，筛选值取这一行；值空就不给链接（免得跳过去是没筛的全部）
  const vspec = { title_col: 't', links: [{ view: 'detail', params: { owner: 'who', day: 'day' }, label: '看明细' }, { view: 'list', label: '全部' }] };
  const vcards = v.recordCards(data, vspec, undefined);
  ok('行内下钻：带这一行的筛选值；有一项为空就不给这条链接；不带 params 的照给', JSON.stringify(vcards[1].links) === JSON.stringify([{ label: '看明细', view: 'detail', params: { owner: '合成乙', day: '2026-11-21' } }, { label: '全部', view: 'list', params: {} }]) && JSON.stringify(vcards[0].links) === JSON.stringify([{ label: '全部', view: 'list', params: {} }]), vcards.map((c) => c.links));
  const mixed = v.recordCards(data, { title_col: 't', links: [{ col: 'url', label: '查看依据' }, { view: 'detail', params: { owner: 'who' }, label: '看明细' }] }, data.rows.map((r) => [srv.safeLink(r.url), null]));
  ok('网址链接和下钻链接可以混用：服务端给下钻那一位 null 不影响网址链接', mixed[1].links[0].href === 'https://ok.example/x' && mixed[1].links[1].view === 'detail');
  ok('下钻值是对象（不是文字、数字、布尔）：不给链接', v.recordCards({ columns: data.columns, rows: [{ t: 'x', who: { a: 1 } }], truncated: false }, { title_col: 't', links: [{ view: 'detail', params: { owner: 'who' }, label: '看明细' }] })[0].links.length === 0);
  const recSrc = (await import('node:fs')).readFileSync(new URL('../web/src/bench-blocks/Records.tsx', import.meta.url), 'utf8');
  ok('记录卡组件不用 innerHTML、链接带 noopener noreferrer 和新窗口、悬停和读屏给主机名', !/dangerouslySetInnerHTML|\.innerHTML\s*=/.test(recSrc) && /rel="noopener noreferrer"/.test(recSrc) && /target="_blank"/.test(recSrc) && /title=\{`打开 \$\{l\.host\}`\}/.test(recSrc) && /aria-label=\{`\$\{l\.label\}（打开 \$\{l\.host\}）`\}/.test(recSrc));
  ok('下钻链接走站内路由（同页打开、不另开窗），没给拼地址的办法时不画', /<Link key=\{i\} className="wm-rec-link" to=\{to as string\} data-testid="rec-view-link">/.test(recSrc) && /filter\(\(x\) => !\('view' in x\.l\) \|\| x\.to\)/.test(recSrc));
}

console.log('图片列（docs/image-step1.md 用例 9）');
{
  const src = { bench: 'wb-7', view: 'pics', version: 3, params: { month: '2026-01', empty: '' } };
  const u = v.imageSrc('photos/a b&c.png', src);
  const q = new URL(u, 'http://x').searchParams;
  ok('缩略图地址走市场代取路由，带来源视图（台、视图、版本、筛选值）；链接原样编码进 u', u.startsWith('/api/bench-views/wb-7/image?') && q.get('u') === 'photos/a b&c.png' && q.get('view') === 'pics' && q.get('version') === '3' && q.get('p.month') === '2026-01' && !q.has('p.empty'), u);
  ok('台标识也编码（不拼进路径层级）', v.imageSrc('a.png', { bench: 'a/b', view: 'v' }).startsWith('/api/bench-views/a%2Fb/image?'));
  ok('没有来源、没有台或视图、值为空或不是文本：不给地址（不让浏览器直接访问链接）', v.imageSrc('a.png', null) === null && v.imageSrc('a.png', { bench: '', view: 'v' }) === null && v.imageSrc('a.png', { bench: 'b', view: '' }) === null && v.imageSrc('', src) === null && v.imageSrc(null, src) === null && v.imageSrc(7, src) === null);
  ok('版本不是正整数就不带', !new URL(v.imageSrc('a.png', { bench: 'b', view: 'v', version: 0 }), 'http://x').searchParams.has('version') && !new URL(v.imageSrc('a.png', { bench: 'b', view: 'v', version: 1.5 }), 'http://x').searchParams.has('version'));
  ok('image 列的画法是 image；列宽固定、不随链接长短变', v.cellKind(col('p', 'image')) === 'image' && v.nowrapWidth('image', '图片', ['https://example.com/' + 'x'.repeat(300)]) === v.nowrapWidth('image', '图片', ['a.png']) && v.nowrapWidth('image', '图片', []) >= 80);
  const data = { columns: [col('t', 'text', '名'), col('p', 'image', '图片')], rows: [{ t: '甲', p: 'photos/a.png' }, { t: '乙', p: null }] };
  const cards = v.recordCards(data, { title_col: 't', fields: ['p'] });
  ok('记录卡：图片字段带原值（画缩略图），文字不露链接；空的写「—」、不带原值', cards[0].fields[0].image === 'photos/a.png' && cards[0].fields[0].text === '图片' && !cards[0].fields[0].empty && cards[1].fields[0].image === undefined && cards[1].fields[0].text === '—' && cards[1].fields[0].empty, cards.map((c) => c.fields[0]));
  const fsm = await import('node:fs');
  const read = (p) => fsm.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const img = read('../web/src/bench-blocks/BenchImage.tsx');
  ok('缩略图组件：地址只经 imageSrc 拼（不直接用链接当 src）、懒加载、取不到有占位、可点开看原图；没有内联样式和写死的颜色', /imageSrc\(value,/.test(img) && /<Image\s+src=\{src\}/.test(img) && !/src=\{[^}]*value/.test(img) && /loading="lazy"/.test(img) && /onError=/.test(img) && /图片取不到/.test(img) && /preview=/.test(img) && !/style=\{\{/.test(img) && !/#[0-9A-Fa-f]{3,6}\b|rgba?\(/.test(img));
  const css = fsm.readFileSync(new URL('../web/src/index.css', import.meta.url), 'utf8');
  const imgCss = css.split('\n').filter((l) => /\.wm-img|\.wm-rec-image/.test(l)).join('\n');
  // 数字块（Stat）的提醒色只改字色：全站的 .wm-tone-success / danger / warning 不许带底色、边框（#1614 的汇总格一度复用了这几个类名，数字块就多出彩色底）
  const toneRules = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]*\.wm-tone-(?:success|danger|warning)\b[^{}]*)\{([^}]*)\}/g)];
  ok('全站的 .wm-tone-* 只管字色：没有一条规则给它们加底色或边框', toneRules.length >= 3 && toneRules.every((m) => !/background|border|box-shadow/.test(m[2])), toneRules.map((m) => m[1].trim() + ' {' + m[2].trim() + '}').join(' | '));
  ok('缩略图尺寸：表格 48px 见方、记录卡 160px 高，object-fit: cover；颜色只用 token', /\.wm-img-cell \{ width: 48px; height: 48px; \}/.test(imgCss) && /\.wm-img-card \{[^}]*height: 160px/.test(imgCss) && /object-fit: cover/.test(imgCss) && !/#[0-9A-Fa-f]{3,6}\b|rgba?\(/.test(imgCss), imgCss);
  const bv = read('../web/src/bench-blocks/BenchView.tsx'), tb = read('../web/src/bench-blocks/Table.tsx'), rc = read('../web/src/bench-blocks/Records.tsx');
  ok('加载失败切到占位：onError 把状态置为失败，失败时画「图片取不到」而不是破图（#1008 评审 M8）', /onError=\{\(\) => setBroken\(true\)\}/.test(img) && /if \(broken\) return <ImageMissing/.test(img) && /key=\{src\}/.test(img));
  ok('来源视图取这次取数的台、视图、版本、筛选值；表格和记录卡都用缩略图组件', /view: result\.view\.key, version: result\.version, params: result\.params/.test(bv) && /ImageSourceContext\.Provider/.test(bv) && /kind === 'image'\) return <BenchImage/.test(tb) && /<BenchImage value=\{f\.image\} size="card"/.test(rc));
  const page = read('../web/src/pages/BenchPage.tsx'), panel = read('../web/src/components/cockpit/BenchViewPanel.tsx');
  ok('台页面和驾驶舱面板都给了图片的台', /imageBench=\{cardId\}/.test(page) && /imageBench=\{refItem\.bench\}/.test(panel));
}

console.log('一页画几行（page-rows.ts）');
{
  const p = await import('../web/src/bench-blocks/page-rows.ts');
  ok('视图里写的每页几行，20 以内照写的来；没写就是 10', p.firstRows(500, 5) === 5 && p.firstRows(500, 20) === 20 && p.firstRows(500) === 10 && p.firstRows(3, 5) === 5);
  ok('写得更多的：整张不超过 31 行一页放完，再多就先画 20 行', p.firstRows(31, 200) === 31 && p.firstRows(32, 200) === 20 && p.firstRows(5000, 21) === 20 && p.firstRows(25, 25) === 31 && p.firstRows(0, 200) === 31);
  ok('能选的每页几行：从打开时的往上，到一页放得完为止', JSON.stringify([p.rowChoices(36, 20), p.rowChoices(50, 20), p.rowChoices(51, 20), p.rowChoices(36, 5), p.rowChoices(12, 5), p.rowChoices(5000, 10)]) === JSON.stringify([[20, 50], [20, 50], [20, 50, 100], [5, 20, 50], [5, 20], [10, 20, 50, 100, 200]]), [p.rowChoices(36, 20), p.rowChoices(12, 5)]);
  ok('换了每页几行：原来那一页的第一行还在眼前', p.samePlace(5, 5, 20) === 2 && p.samePlace(1, 20, 50) === 1 && p.samePlace(3, 20, 50) === 1 && p.samePlace(4, 20, 50) === 2 && p.samePlace(2, 50, 20) === 3 && p.samePlace(7, 20, 20) === 7);
  const list = p.withPicked(p.withPicked([], 'a/v/1', 50), 'b/v/1', 200);
  ok('记下选过的：最近选的在最后；同一张表再选就换掉，选回打开时的就不记了', JSON.stringify(p.withPicked(list, 'a/v/1', 100)) === '[["b/v/1",200],["a/v/1",100]]' && JSON.stringify(p.withPicked(list, 'a/v/1', null)) === '[["b/v/1",200]]' && JSON.stringify(list) === '[["a/v/1",50],["b/v/1",200]]');
  let many = []; for (let i = 0; i < 130; i++) many = p.withPicked(many, 't/' + i, 50);
  ok('只留最近 100 张', many.length === 100 && many[0][0] === 't/30' && many[99][0] === 't/129');
  ok('浏览器里存的读不懂就当没选过；认不得的行数、别的形状丢掉，认得的留着', [null, '', '{', '7', '{"a":50}', 'null'].every((t) => p.parsePicked(t).length === 0) && JSON.stringify(p.parsePicked('[["a",50],["b",7],["c","50"],[1,50],["d",50,1],null,["e",200]]')) === '[["a",50],["e",200]]');
  const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage'), box = new Map();
  const give = (store) => Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: store });
  try {
    give({ getItem: (k) => box.get(k) ?? null, setItem: (k, v) => box.set(k, v) });
    p.pickRows('a/v/1', 50); p.pickRows('b/v/2', 100); p.pickRows('', 200);
    ok('选了就存进浏览器，读得回来；不知道是哪张表就不存', p.pickedRows('a/v/1') === 50 && p.pickedRows('b/v/2') === 100 && p.pickedRows('c') === undefined && p.pickedRows('') === undefined && [...box.keys()].join() === 'wm.rows' && JSON.parse(box.get('wm.rows')).length === 2);
    p.pickRows('a/v/1', null); ok('选回打开时的：那一条拿掉，别的还在', p.pickedRows('a/v/1') === undefined && p.pickedRows('b/v/2') === 100);
    give({ getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } });
    p.pickRows('a/v/1', 50); ok('浏览器不让存：不报错，当没选过', p.pickedRows('a/v/1') === undefined);
  } finally { if (had) Object.defineProperty(globalThis, 'localStorage', had); else delete globalThis.localStorage; }
}

console.log('搜索能点的取值（search-values.ts）');
{
  const { searchValues } = await import('../web/src/bench-blocks/search-values.ts');
  const bar = (...names) => ({ type: 'filter-bar', fields: names.map((n) => ({ name: n, kind: 'search', label: n })) });
  const on = (...items) => ({ query: { dataset: 'd', filter: items.map(([c, op, value]) => ({ col: c, op, value })) } });
  const table = (rows, over = {}) => ({ type: 'table', ...on(['item', 'contains', '$item']), data: { columns: [col('item', 'text'), col('area', 'text'), col('n', 'integer')], rows, truncated: false }, ...over });
  const values = (r, name = 'item') => r[name].options.map((o) => o.value), one = (...blocks) => [{ params: {}, blocks }];
  const rows = [{ item: '风机 10 号', area: '东区', n: 1 }, { item: '风机 2 号', area: '西区', n: 2 }, { item: '风机 10 号', area: '东区', n: 3 }, { item: null, area: '', n: 4 }, { item: '', area: '北区', n: 5 }];
  const got = searchValues(one(bar('item'), table(rows)));
  ok('从引用这个筛选项的那一列里取：去掉重复和空的，照名字排（2 号在 10 号前面）', JSON.stringify(got) === JSON.stringify({ item: { options: [{ value: '风机 2 号', label: '风机 2 号' }, { value: '风机 10 号', label: '风机 10 号' }], partial: false } }), JSON.stringify(got));
  ok('只取引用它的列：别的列、写死的条件、别的筛选项都不算', values(searchValues(one(bar('item', 'area'), table(rows, on(['item', 'contains', '$item'], ['area', '=', '东区'], ['n', '=', '$other'])))), 'area').length === 0);
  ok('一个筛选项管几块、几列：合在一起；数字照原文给', JSON.stringify(values(searchValues(one(bar('item'), table(rows, on(['item', '=', '$item'])), table([{ item: '水泵 1 号', area: '东区', n: 7 }], on(['item', 'prefix', '$item'], ['n', '=', '$item'])))))) === JSON.stringify(['7', '风机 2 号', '风机 10 号', '水泵 1 号']));
  ok('一次选几个的写法（values）也认', values(searchValues(one(bar('item'), table(rows, { query: { filter: [{ col: 'item', op: 'in', values: '$item' }] } })))).length === 2);
  ok('配了说法的：列出来的是说法，选中的是原文', JSON.stringify(searchValues(one(bar('item'), table([{ item: 'late' }, { item: 'wait' }], { value_labels: { item: { late: { text: '已超期', tone: 'danger' }, wait: '待安排' } } }))).item.options) === JSON.stringify([{ value: 'wait', label: '待安排' }, { value: 'late', label: '已超期' }]));
  ok('数据没显示全：说明这里列的不是全部', searchValues(one(bar('item'), table(rows, { data: { columns: [col('item', 'text')], rows, truncated: true } }))).item.partial === true && got.item.partial === false);
  ok('月份、日期、下拉不归这里；没有筛选栏、没有数据、块取数出错都不报错', Object.keys(searchValues(one({ type: 'filter-bar', fields: [{ name: 'item', kind: 'select' }, { name: 'day', kind: 'date' }] }, table(rows)))).length === 0 && Object.keys(searchValues([null, undefined, {}])).length === 0 && values(searchValues(one(bar('item'), { type: 'table', ...on(['item', '=', '$item']), error: { code: 'limit' } }))).length === 0);
  const picked = [{ params: { item: '风机 2 号' }, blocks: [bar('item'), table(rows.slice(1, 2))] }];
  ok('选了一个以后：取回来的只剩对得上的，没选它时见过的还在，换一个不用先清空', JSON.stringify(values(searchValues(picked, got))) === JSON.stringify(['风机 2 号', '风机 10 号']) && searchValues(picked, got).item.partial === false);
  ok('……清空以后照这一次取回来的重新列，不把老的一直留着', JSON.stringify(values(searchValues(one(bar('item'), table(rows.slice(1, 2))), got))) === JSON.stringify(['风机 2 号']));
  ok('打开时地址里就带着筛选：只知道对得上的这些，说明不是全部', JSON.stringify(searchValues(picked).item) === JSON.stringify({ options: [{ value: '风机 2 号', label: '风机 2 号' }], partial: true }));
  ok('太长的取值不列（台库收的筛选值最长 200 个字）', JSON.stringify(values(searchValues(one(bar('item'), table([{ item: '长'.repeat(201) }, { item: '长'.repeat(200) }]))))) === JSON.stringify(['长'.repeat(200)]));
  ok('筛选项的名字和对象自带的名字撞了也不出错', searchValues(one(bar('constructor'), table([{ item: '甲' }], on(['item', '=', '$constructor'])))).constructor.options.length === 1 && searchValues([{ params: { toString: 'x' }, blocks: [bar('toString'), table([], on(['item', '=', '$toString']))] }], {}).toString.partial === true);
}

console.log('大视图分几步画、刷新只重画变了的（draw-steps.ts）');
{
  const d = await import('../web/src/bench-blocks/draw-steps.ts');
  const table = (rows, cols, page_size) => ({ type: 'table', ...(page_size ? { page_size } : {}), data: { columns: Array.from({ length: cols }, (_, i) => col('c' + i, 'text')), rows: Array.from({ length: rows }, (_, r) => ({ c0: r })) } });
  ok('一块的分量：表格按这一页的行数 ×（列数＋操作列）算，不按总行数；没写每页几行照缺省 10 行，写得多的先画 20 行', d.cellsOf(table(5000, 6, 200)) === 1 + 20 * 7 && d.cellsOf(table(5000, 6)) === 1 + 10 * 7 && d.cellsOf(table(3, 6, 200)) === 1 + 3 * 7, [d.cellsOf(table(5000, 6, 200)), d.cellsOf(table(5000, 6))]);
  ok('……这个人选过一页几行的，按选的算（有几行算几行）', d.cellsOf(table(5000, 6, 200), 200) === 1 + 200 * 7 && d.cellsOf(table(120, 6), 200) === 1 + 120 * 7 && d.cellsOf({ ...table(90, 6), type: 'records' }, 50) === 1 + 50 * 8 && d.cellsOf(table(5000, 6, 200), undefined) === 1 + 20 * 7);
  ok('……写了 columns 就按要显示的列数；没数据、出错的块算 1 格；图算重的，统计卡、筛选栏算轻的', d.cellsOf({ ...table(100, 9, 100), columns: ['c0', 'c1'] }) === 1 + 20 * 3 && d.cellsOf({ type: 'table', error: { code: 'limit' } }) === 1 && d.cellsOf({ type: 'bar' }) > 100 && d.cellsOf({ type: 'stat' }) === 1 && d.cellsOf({ type: 'filter-bar' }) === 1);
  // 照页面上的走法：第一步 drawTo，之后每步 nextTo，走到头为止
  const walk = (cells) => { const at = [d.drawTo(cells)]; while (at[at.length - 1] < cells.length && at.length < 500) at.push(d.nextTo(cells, at[at.length - 1])); return at; };
  const small = [1, 1, 71, 300, 141];
  ok('小视图一步画完，和不分步时一样', JSON.stringify(walk(small)) === JSON.stringify([5]), walk(small));
  const big = [1, 1, ...Array.from({ length: 30 }, () => 1401)], steps = walk(big);
  ok('大视图：首屏的轻块第一步就出来，三十张大表一张一步，最后全画到', steps[0] === 2 && steps[1] === 3 && steps[steps.length - 1] === big.length && steps.length === 31 && steps.every((x, i) => i === 0 || x > steps[i - 1]), steps);
  ok('……没有一步画的超过一步的量，除非那一步只有一张表', steps.every((to, i) => { const part = big.slice(i ? steps[i - 1] : 0, to); return part.length <= 1 || part.reduce((a, b) => a + b, 0) <= d.STEP_CELLS; }));
  ok('头一张表就很大：第一步先不画它（先出占位），下一步画', walk([5000, 1])[0] === 0 && walk([5000, 1]).at(-1) === 2);
  ok('没有块：不用走', d.drawTo([]) === 0);
  ok('占位的高度跟画出来的差不多：行数、有没有翻页都算上；空表、空的图、统计卡不占高', d.heightOf(table(31, 6, 200)) === 105 + 31 * 47 && d.heightOf(table(32, 6, 200)) === 105 + 20 * 47 + 59 && d.heightOf(table(201, 6, 200), false, 200) === 105 + 200 * 47 + 59 && d.heightOf(table(10, 3), true) === 105 + 10 * 33 && d.heightOf(table(0, 3)) === undefined && d.heightOf({ type: 'stat' }) === undefined && d.heightOf({ type: 'line', data: { columns: [], rows: [{ a: 1 }] } }) === 300 && d.heightOf({ type: 'line', data: { columns: [], rows: [] } }) === undefined && d.heightOf({ type: 'pie' }) === undefined);

  const res = (rev, q = 1) => ({ title: 'x', version: 3, cursor: rev, params: { site: '北区' }, blocks: [
    { type: 'stat', value: 'n', data: { columns: [col('n', 'integer')], rows: [{ n: 7 }], truncated: false } },
    { type: 'table', table_context: { revision: rev }, value_labels: { s: { a: { text: '甲' } } }, data: { columns: [col('s', 'text')], rows: [{ s: 'a', q: 1 }, { s: 'b', q }], truncated: false } },
  ] });
  const a = res('r1'), b = d.keepSame(a, res('r2')), c2 = d.keepSame(a, res('r3', 2));
  ok('别人写了别的数据集：只有修订变了，数据、说法、没带修订的块都沿用上一次的对象，修订用新的', b !== a && b.cursor === 'r2' && b.blocks[0] === a.blocks[0] && b.blocks[1] !== a.blocks[1] && b.blocks[1].data === a.blocks[1].data && b.blocks[1].value_labels === a.blocks[1].value_labels && b.blocks[1].table_context.revision === 'r2' && b.params === a.params);
  ok('改了一行：那张表换成新数据，没改的那一行和别的块还是原来的对象', c2.blocks[1].data !== a.blocks[1].data && c2.blocks[1].data.rows[1].q === 2 && c2.blocks[1].data.rows[0] === a.blocks[1].data.rows[0] && c2.blocks[0] === a.blocks[0]);
  ok('比完的内容和新取回来的逐字一样（只换对象，不改值），也不改动两份原件', JSON.stringify(c2) === JSON.stringify(res('r3', 2)) && JSON.stringify(b) === JSON.stringify(res('r2')) && JSON.stringify(a) === JSON.stringify(res('r1')));
  ok('一模一样就是同一个对象；第一次（没有上一次）原样给', d.keepSame(a, res('r1')) === a && d.keepSame(null, a) === a);
  ok('多一行、少一行、多一列、少一列、类型换了、空值换了，都算变了', [[[1, 2], [1, 2, 3]], [[1, 2, 3], [1, 2]], [{ x: 1 }, { x: 1, y: 2 }], [{ x: 1, y: 2 }, { x: 1 }], [{ x: 1 }, { x: '1' }], [{ x: null }, { x: 0 }], [{ x: undefined }, { y: undefined }], [[1], { 0: 1 }], [{ x: [] }, { x: {} }]]
    .every(([p, n]) => { const k = d.keepSame(p, n); return k !== p && JSON.stringify(k) === JSON.stringify(n) && Object.keys(k).join() === Object.keys(n).join(); }));

  // 组件的接线（React，这里不渲染）：会让整页几千行重画的写法不许回来。真实页面上的表现由 bench-page-browser 核
  const { readFileSync } = await import('node:fs');
  const src = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
  const reg = src('../web/src/bench-blocks/jr/registry.tsx'), grid = src('../web/src/bench-blocks/Table.tsx'), nat = src('../web/src/bench-blocks/NativeTable.tsx');
  ok('块和表格本体都是 memo；每行的操作是一个固定的函数，不在画表时现造', /const BlockBody = memo\(/.test(reg) && /const TableGrid = memo\(/.test(grid) && /^const rowDetail = /m.test(nat) && /rowActions=\{rowDetail\}/.test(nat));
  ok('有相对时间列的表自己按分钟更新（不重画以后，「3 分钟前」不能停在打开那一刻）', /useTick\(60_000, defs\.some\(\(c\) => cellKind\(c\) === 'time'\)\)/.test(grid));
}

console.log(`\nbench-blocks-ui-unit: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
