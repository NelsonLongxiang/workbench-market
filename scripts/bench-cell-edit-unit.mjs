#!/usr/bin/env node
/**
 * #1285 表格块行内编辑的纯逻辑（web/src/bench-cell-edit.ts）：哪些列能改、怎么按主键认行、输入框里的字和存的值怎么互换、发请求前的本地预检、没存上怎么说。
 * 真的在页面上改一遍见 scripts/bench-cell-edit-browser.mjs。
 * 用法：node scripts/bench-cell-edit-unit.mjs
 */
const e = await import('../web/src/bench-cell-edit.ts');

let pass = 0, fail = 0;
const ok = (n, cond, x = '') => { if (cond) { pass++; console.log(`  ✓ ${n}`); } else { fail++; console.log(`  ✗ ${n} ${typeof x === 'string' ? x : JSON.stringify(x)}`); } };

// 合成的列：id 是自增主键，status 带取值表，memo 必填，qty 整数，note 普通文本
const COLS = [
  { name: 'id', type: 'integer', label: '编号', key: true, auto: true },
  { name: 'status', type: 'text', label: '状态', values: { open: '未完成', done: '已完成' } },
  { name: 'memo', type: 'text', label: '备注', required: true },
  { name: 'qty', type: 'integer', label: '数量' },
  { name: 'note', type: 'text', label: '说明' },
];
const ROW = { id: 7, status: 'open', memo: 'keep', qty: 5, note: 'a' };
const base = (over = {}) => ({ editable: ['status', 'memo', 'qty', 'note'], can_submit: true, columns: COLS, ...over });

console.log('声明解析：哪些列算可编辑');
ok('只收非空字符串，保持次序', JSON.stringify(e.editableNames(['status', 'qty', '', 3, null, 'note'])) === JSON.stringify(['status', 'qty', 'note']));
ok('重复的只留一个', JSON.stringify(e.editableNames(['status', 'status'])) === JSON.stringify(['status']));
ok('不是数组就没有可编辑列', e.editableNames(undefined).length === 0 && e.editableNames('status').length === 0 && e.editableNames(null).length === 0);
ok('editable 声明了主键或自增列：那一列不算可编辑', e.editableColumn(COLS, 'id') === null);
ok('不存在的列不算可编辑', e.editableColumn(COLS, 'nope') === null);
ok('普通声明列可编辑', e.editableColumn(COLS, 'status')?.name === 'status');

console.log('整表能不能改');
ok('声明了、有 can_submit：能改', e.tableEditable(base()) === true);
ok('没声明 editable：不能改', e.tableEditable(base({ editable: undefined })) === false && e.tableEditable(base({ editable: [] })) === false);
ok('editable 里只有主键列（等于没声明）：不能改', e.tableEditable(base({ editable: ['id'] })) === false);
ok('取回来的列里没有主键：认不出是哪一行，不能改（表头也就不画铅笔）', e.tableEditable(base({ columns: COLS.filter((c) => !c.key) })) === false);
ok('can_submit 不是 true：不能改（false、缺省都不行）', e.tableEditable(base({ can_submit: false })) === false && e.tableEditable(base({ can_submit: undefined })) === false);

console.log('按主键定位这一行');
ok('主键列按列的次序取', e.keyColumns(COLS).map((c) => c.name).join(',') === 'id');
ok('组 cell.key：从这一行取主键值', JSON.stringify(e.cellKey(COLS, ROW)) === JSON.stringify({ id: 7 }));
ok('复合主键每一列都要给', JSON.stringify(e.cellKey([{ name: 'a', type: 'text', key: true }, { name: 'b', type: 'integer', key: true }], { a: 'x', b: 2 })) === JSON.stringify({ a: 'x', b: 2 }));
ok('主键值为空：这一行改不了，不给 key（不发请求）', e.cellKey(COLS, { ...ROW, id: null }) === null && e.cellKey(COLS, { ...ROW, id: '' }) === null && e.cellKey(COLS, { status: 'open' }) === null);
ok('没有主键列：不给 key', e.cellKey(COLS.filter((c) => !c.key), ROW) === null);
ok('主键是 0 也算有值', JSON.stringify(e.cellKey(COLS, { ...ROW, id: 0 })) === JSON.stringify({ id: 0 }));

console.log('行按主键认');
ok('编号就是主键值；复合主键连起来，不会把 a|bc 和 ab|c 认成一行', e.rowId(COLS, ROW) === '[7]' && e.rowId([{ name: 'a', type: 'text', key: true }, { name: 'b', type: 'text', key: true }], { a: 'a', b: 'bc' }) !== e.rowId([{ name: 'a', type: 'text', key: true }, { name: 'b', type: 'text', key: true }], { a: 'ab', b: 'c' }));
ok('主键给不齐的、列里没有主键信息的（旧服务端）：没有编号，改不了', e.rowId(COLS, { ...ROW, id: null }) === null && e.rowId(COLS.map(({ key, auto, ...c }) => c), ROW) === null);
{
  const a = { ...ROW, id: 1 }, b = { ...ROW, id: 2 }, b2 = { ...ROW, id: 2, note: '同号' }, none = { ...ROW, id: null };
  const m = e.rowsById(COLS, [a, b, b2, none]);
  ok('两行撞了同一个编号（对不回唯一的一行）：两行都不收，别的照收', m.size === 1 && m.get('[1]') === a);
}

console.log('输入框里的字和存的值');
const N = (format, type = 'decimal') => ({ name: 'n', type, label: '数', format });
const there = (c, v) => e.draftText(c, v), back = (c, t) => e.readDraft(c, t);
ok('格里写百分数，输入框也写百分数：0.125 ↔ 12.5，单位写在框边上', there(N({ percent: true, decimals: 1 }), 0.125) === '12.5' && back(N({ percent: true }), '12.5') === 0.125 && e.numberScale(N({ percent: true })).suffix === '%');
ok('带单位的按那个单位写：12000 ↔ 1.2 万', there(N({ unit: '万', decimals: 2 }), 12000) === '1.2' && back(N({ unit: '万' }), '1.2') === 12000 && e.numberScale(N({ unit: '万' })).suffix === '万');
ok('换算不带出浮点尾巴：7% 是 7 不是 7.000000000000001，存回去是 0.07', there(N({ percent: true }), 0.07) === '7' && back(N({ percent: true }), '7') === 0.07 && back(N({ percent: true }), '29') === 0.29);
ok('没写格式的数字原样；显示几位小数不影响能改的位数', there(N(undefined), 3.14159) === '3.14159' && there(N({ decimals: 2 }), 3.14159) === '3.14159');
ok('全角数字、千分位、顺手带上的单位都认', back(N(undefined), '１，２３４．５') === 1234.5 && back(N(undefined), ' 1,234.5 ') === 1234.5 && back(N({ percent: true }), '30%') === 0.3 && back(N({ unit: '万' }), '2.5万') === 25000);
ok('空的是清空；认不出是数的原样留着，交给预检说原因', back(N(undefined), '  ') === null && back(N(undefined), '12a') === '12a' && e.precheckValue(N(undefined), back(N(undefined), '12a')).ok === false);
ok('文字、取值表的列不换算', there(COLS[4], 'a') === 'a' && back(COLS[4], '１，２') === '１，２' && there({ ...COLS[3], values: { 1: '一' } }, 1) === '1' && there(COLS[4], null) === '');

console.log('本地预检：和服务端同一套规则');
ok('必填列清空：拦下，提示带列名', JSON.stringify(e.precheckValue(COLS[2], '')) === JSON.stringify({ ok: false, message: '请填备注' }) && e.precheckValue(COLS[2], null).ok === false);
ok('非必填列清空：放行，值是 null', JSON.stringify(e.precheckValue(COLS[4], '')) === JSON.stringify({ ok: true, value: null }));
ok('文本去首尾空白', e.precheckValue(COLS[4], '  abc  ').value === 'abc');
ok('文本超上限：拦下', e.precheckValue(COLS[4], 'x'.repeat(10001)).ok === false && e.precheckValue(COLS[4], 'x'.repeat(10000)).ok === true);
ok('整数列给小数：拦下', e.precheckValue(COLS[3], 1.5).ok === false);
ok('整数列给非数字：拦下', e.precheckValue(COLS[3], 'abc').ok === false && e.precheckValue(COLS[3], NaN).ok === false);
ok('整数列给数字字符串：转成数字放行', JSON.stringify(e.precheckValue(COLS[3], '12')) === JSON.stringify({ ok: true, value: 12 }));
ok('整数列给 0：是有效值，不当成清空', JSON.stringify(e.precheckValue(COLS[3], 0)) === JSON.stringify({ ok: true, value: 0 }));
ok('values 列给取值里的键：放行并写回键', JSON.stringify(e.precheckValue(COLS[1], 'done')) === JSON.stringify({ ok: true, value: 'done' }));
ok('values 列给取值外的值：拦下，提示列出可选值', e.precheckValue(COLS[1], 'later').ok === false && e.precheckValue(COLS[1], '已完成').ok === false);
ok('values 列不能清空时按 required 判：status 非必填，可清空', JSON.stringify(e.precheckValue(COLS[1], null)) === JSON.stringify({ ok: true, value: null }));

console.log('值没变就不发请求');
ok('同值', e.sameValue('open', 'open') === true && e.sameValue(5, 5) === true && e.sameValue(null, null) === true && e.sameValue(null, undefined) === true);
ok('文本只差首尾空白算同值', e.sameValue('open', '  open ') === true);
ok('不同值', e.sameValue('open', 'done') === false && e.sameValue(5, 6) === false && e.sameValue('a', null) === false);
ok('undefined 与 null 与空串是同一个值（清空）', e.sameValue(undefined, null) === true && e.sameValue('', undefined) === true);
ok('null 与空串算同值（都是清空）', e.sameValue(null, '') === true);
ok('数字与其字符串不强行判同：交给服务端并原样回', e.sameValue(1, '1') === false);

console.log('保存失败怎么说（按状态码，不猜）');
ok('400 带服务端说明；没说明也有兜底', e.cellSaveFailure(400, { error: 'invalid', message: '列 qty：要是整数' }) === '没存上：列 qty：要是整数' && e.cellSaveFailure(400, null) === '没存上：这一格的值不合要求');
ok('409 是这一格刚有变化，说清现在看到的是新的', e.cellSaveFailure(409, { error: 'conflict', message: '服务端的原话' }) === '没存上：这一格刚刚有变化。现在显示的是最新的值，要改请再改一次。');
ok('409 带逐条原因（引用对不上）：说那个原因，不说成有变化', e.cellSaveFailure(409, { error: 'conflict', details: ['列 supplier：供方里没有「甲」'] }) === '没存上：列 supplier：供方里没有「甲」');
ok('404 行已不在', e.cellSaveFailure(404, { error: 'not_found' }) === '没存上：这一行已经不在了。');
ok('403 没权限、401 登录过期', e.cellSaveFailure(403, null) === '没存上：你没有改这张表的权限。' && e.cellSaveFailure(401, null).includes('登录过期'));
ok('断网（状态码 0）和 5xx', e.cellSaveFailure(0, null) === '没存上：网络或服务暂时不通。' && e.cellSaveFailure(502, null) === e.cellSaveFailure(0, null));

console.log('失败之后整表要不要退回只读');
ok('只有 403／401 退回只读', e.tableGoesReadOnly(403) === true && e.tableGoesReadOnly(401) === true);
ok('冲突、校验、断网只影响这一格，表还能改', [400, 404, 409, 413, 0, 500, 502].every((s) => e.tableGoesReadOnly(s) === false));

console.log('');
console.log(pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
