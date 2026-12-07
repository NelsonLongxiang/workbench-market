#!/usr/bin/env node
/**
 * #1285 表格块行内编辑的纯逻辑（web/src/bench-cell-edit.ts）：哪些格能改、怎么按主键组 cell.key、发请求前的本地预检、保存失败怎么说。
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
ok('can_submit 不是 true：不能改（false、缺省都不行）', e.tableEditable(base({ can_submit: false })) === false && e.tableEditable(base({ can_submit: undefined })) === false);
ok('页面禁用（比如驾驶舱里）：不能改', e.tableEditable(base({ disabled: true })) === false);
ok('只读报告：不能改', e.tableEditable(base({ reportOnly: true })) === false);
ok('分组汇总的结果：不能改', e.tableEditable(base({ aggregated: true })) === false);
ok('列里没有主键信息（旧服务端）：没有任何一列可编辑，等于不能改', e.tableEditable(base({ columns: COLS.map(({ key, auto, ...c }) => c) })) === true && e.cellEditable(base({ columns: COLS.map(({ key, auto, ...c }) => c) }), 'status', ROW) === false);

console.log('按主键定位这一行');
ok('主键列按列的次序取', e.keyColumns(COLS).map((c) => c.name).join(',') === 'id');
ok('组 cell.key：从这一行取主键值', JSON.stringify(e.cellKey(COLS, ROW)) === JSON.stringify({ id: 7 }));
ok('复合主键每一列都要给', JSON.stringify(e.cellKey([{ name: 'a', type: 'text', key: true }, { name: 'b', type: 'integer', key: true }], { a: 'x', b: 2 })) === JSON.stringify({ a: 'x', b: 2 }));
ok('主键值为空：这一行改不了，不给 key（不发请求）', e.cellKey(COLS, { ...ROW, id: null }) === null && e.cellKey(COLS, { ...ROW, id: '' }) === null && e.cellKey(COLS, { status: 'open' }) === null);
ok('没有主键列：不给 key', e.cellKey(COLS.filter((c) => !c.key), ROW) === null);
ok('主键是 0 也算有值', JSON.stringify(e.cellKey(COLS, { ...ROW, id: 0 })) === JSON.stringify({ id: 0 }));

console.log('这一格能不能进入编辑');
ok('声明列、主键齐全：能', e.cellEditable(base(), 'status', ROW) === true && e.cellEditable(base(), 'note', ROW) === true);
ok('没声明的列：不能', e.cellEditable(base({ editable: ['status'] }), 'qty', ROW) === false);
ok('主键取不到的行：不能', e.cellEditable(base(), 'status', { ...ROW, id: null }) === false);
ok('整表只读时任何格都不能', e.cellEditable(base({ can_submit: false }), 'status', ROW) === false);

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
ok('400 带服务端说明', e.cellSaveFailure(400, { error: 'invalid', message: '列 qty：要是整数' }) === '没改成：列 qty：要是整数');
ok('400 没说明也有兜底', e.cellSaveFailure(400, null) === '没改成：这一格的值不合要求');
ok('409 是「被别人改过」，不是「列不可编」（服务端先判修订后判 editable）', e.cellSaveFailure(409, { error: 'conflict' }) === '这一行已经被别人改过，已恢复为原值，请刷新后再改。');
ok('404 行已不在', e.cellSaveFailure(404, { error: 'not_found' }).includes('已经不在了'));
ok('403 没权限', e.cellSaveFailure(403, null) === '你没有改这张表的权限。');
ok('401 未登录', e.cellSaveFailure(401, null) === '请先登录');
ok('断网（状态码 0）', e.cellSaveFailure(0, null) === '没保存上，请稍后再试。');
ok('5xx', e.cellSaveFailure(502, null) === '没保存上，请稍后再试。');

console.log('失败之后整表要不要退回只读');
ok('只有 403／401 退回只读', e.tableGoesReadOnly(403) === true && e.tableGoesReadOnly(401) === true);
ok('冲突、校验、断网只影响这一格，表还能改', [400, 404, 409, 413, 0, 500, 502].every((s) => e.tableGoesReadOnly(s) === false));

console.log('');
console.log(pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
