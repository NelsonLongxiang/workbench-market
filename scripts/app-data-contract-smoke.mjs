#!/usr/bin/env node
/** 自产台数据契约 + 上传内容识别冒烟（纯函数，不起服务、不读数据库）。
 *  判据：契约本身写错时报错；必填/枚举/格式/条件必填/file_ids 归属逐条拦下；未声明类型按 unknown_types 放行或拒绝；
 *  上传按内容识别 PNG/JPEG/PDF/JSON/XLSX，扩展名与内容不符、可执行文件、旧的 octet-stream 存量都能判出。 */
import { checkRecord, parseContract } from '../server/src/app-data-contract.ts';
import { sniff } from '../server/src/file-sniff.ts';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fail++; console.log(`  ✗ ${n} ${x}`); } };
const throws = (fn) => { try { fn(); return false; } catch { return true; } };

console.log('契约解析');
ok('非 JSON 报错', throws(() => parseContract('{')));
ok('缺 version 报错', throws(() => parseContract('{"types":{}}')));
ok('坏正则报错', throws(() => parseContract(JSON.stringify({ version: 1, types: { t: { pattern: { a: '(' } } } }))));
ok('unknown_types 非法值报错', throws(() => parseContract(JSON.stringify({ version: 1, unknown_types: 'maybe', types: {} }))));
ok('when.if 形态错报错', throws(() => parseContract(JSON.stringify({ version: 1, types: { t: { when: [{ if: { a: 'x' } }] } } }))));
// 规则数上限 500：一张台多种记录类型各有一组规则，合计 500 条以内能解析，超出报错
const ruleSet = (n) => JSON.stringify({ version: 1, types: Object.fromEntries(Array.from({ length: n }, (_, k) => [`t${k}`, { required: ['a', 'b', 'c', 'd', 'e'] }])) });
ok('规则数 500 以内能解析（100 型 × 5 条）', !throws(() => parseContract(ruleSet(100))));
ok('规则数超过 500 报错', throws(() => parseContract(ruleSet(101))));

const C = parseContract(JSON.stringify({
  version: 1, type_fields: ['record_type', 'type'], unknown_types: 'allow',
  types: {
    human_task: {
      required: ['item', 'line', 'task_kind', 'owner', 'state'],
      enum: { line: ['negotiate', 'appeal', 'reship', 'finance', 'other'], task_kind: ['progress', 'todo', 'issue', 'handoff'], state: ['待办', '进行中', '阻塞', '已完成'] },
      pattern: { task_ref: '^t\\d{3,}$', due_at: '^\\d{4}-\\d{2}-\\d{2}$' },
      when: [{ if: { line: ['negotiate', 'appeal', 'reship'] }, require: ['case_ref'] }],
      file_ids: true,
    },
    agent_delivery: {
      pattern: { zip_sha256: '^[a-f0-9]{64}$', spec_ref: '^spec_[0-9a-f]{12}@v\\d+$', run_id: '^run_[0-9a-f]{16}$', archive_id: '^arc_[0-9a-f]{12}$' },
      when: [{ if: { verdict: ['PASS'] }, require: ['spec_ref', 'run_id', 'archive_id', 'zip_sha256'], equals: { human_ack: true } }],
      file_ids: true,
    },
  },
}));
const files = new Set([10, 11]);
const has = (id) => files.has(id);
const good = { record_type: 'human_task', item: '补录发货凭证', line: 'reship', task_kind: 'todo', owner: '张三', state: '待办', case_ref: 'PO-1', task_ref: 't100001', due_at: '2026-11-05', file_ids: [10] };

console.log('人工任务');
ok('完整记录通过', checkRecord(C, good, has).length === 0, JSON.stringify(checkRecord(C, good, has)));
ok('缺必填被拦', checkRecord(C, { ...good, owner: '' }, has).some((e) => e.includes('owner')));
ok('不支持的 task_kind 被拦', checkRecord(C, { ...good, task_kind: 'deploy' }, has).some((e) => e.includes('task_kind')));
ok('格式不符的 task_ref 被拦', checkRecord(C, { ...good, task_ref: 'abc' }, has).some((e) => e.includes('task_ref')));
ok('售后线缺 case_ref 被拦', checkRecord(C, { ...good, case_ref: '' }, has).some((e) => e.includes('case_ref')));
ok('财务线不要求 case_ref', checkRecord(C, { ...good, line: 'finance', case_ref: '' }, has).length === 0);
ok('file_ids 指向别台/不存在的文件被拦', checkRecord(C, { ...good, file_ids: [99] }, has).some((e) => e.includes('99')));
ok('file_ids 非整数被拦', checkRecord(C, { ...good, file_ids: ['10'] }, has).some((e) => e.includes('正整数')));
ok('非对象被拦', checkRecord(C, [1], has).length === 1);
ok('超长字符串不进正则、直接拦下', checkRecord(C, { ...good, task_ref: 't' + '1'.repeat(5000) }, has).some((e) => e.includes('超过')));

console.log('交付事件（PASS 前提）');
const pass0 = { type: 'agent_delivery', verdict: 'PASS', spec_ref: 'spec_0123456789ab@v2', run_id: 'run_0123456789abcdef', archive_id: 'arc_0123456789ab', zip_sha256: 'a'.repeat(64), human_ack: true };
ok('PASS 要件齐全通过', checkRecord(C, pass0, has).length === 0, JSON.stringify(checkRecord(C, pass0, has)));
ok('PASS 缺 spec 被拦', checkRecord(C, { ...pass0, spec_ref: '' }, has).some((e) => e.includes('spec_ref')));
ok('PASS 缺人工确认被拦', checkRecord(C, { ...pass0, human_ack: false }, has).some((e) => e.includes('human_ack')));
ok('坏 SHA 被拦', checkRecord(C, { ...pass0, zip_sha256: 'xyz' }, has).some((e) => e.includes('zip_sha256')));
ok('坏 spec 格式被拦（含 FAIL）', checkRecord(C, { type: 'agent_delivery', verdict: 'FAIL', spec_ref: 'spec_x' }, has).some((e) => e.includes('spec_ref')));
ok('FAIL 不要求 PASS 要件', checkRecord(C, { type: 'agent_delivery', verdict: 'FAIL' }, has).length === 0);
ok('type 与 record_type 并存时取已声明的那个', checkRecord(C, { type: 'agent_delivery', record_type: 'production_progress', verdict: 'PASS' }, has).length > 0);

console.log('数组对象（items）');
const I = parseContract(JSON.stringify({ version: 1, types: { task: { items: { refs: { required: ['kind', 'id'], enum: { kind: ['run', 'spec'] }, pattern: { id: '^(run_[0-9a-f]{16}|spec_[0-9a-f]{12})$', size: '^[1-9]\\d*$' }, max_items: 2 } } } } }));
ok('合规数组通过', checkRecord(I, { type: 'task', refs: [{ kind: 'run', id: 'run_0123456789abcdef' }] }, has).length === 0);
ok('元素缺必填', checkRecord(I, { type: 'task', refs: [{ kind: 'run' }] }, has).some((e) => e.includes('refs[0].id 必填')));
ok('元素枚举不符', checkRecord(I, { type: 'task', refs: [{ kind: 'x', id: 'run_0123456789abcdef' }] }, has).some((e) => e.includes('refs[0].kind')));
ok('元素格式不符（任意文字冒充 run）', checkRecord(I, { type: 'task', refs: [{ kind: 'run', id: 'arbitrary-not-a-run' }] }, has).some((e) => e.includes('refs[0].id 格式不符')));
ok('数字字段也按格式核对', checkRecord(I, { type: 'task', refs: [{ kind: 'run', id: 'run_0123456789abcdef', size: 0 }] }, has).some((e) => e.includes('size')));
ok('超过 max_items', checkRecord(I, { type: 'task', refs: [1, 2, 3].map(() => ({ kind: 'run', id: 'run_0123456789abcdef' })) }, has).some((e) => e.includes('最多 2')));
ok('不是数组', checkRecord(I, { type: 'task', refs: 'x' }, has).some((e) => e.includes('必须是数组')));
ok('元素不是对象', checkRecord(I, { type: 'task', refs: ['x'] }, has).some((e) => e.includes('refs[0] 必须是对象')));
const J = parseContract(JSON.stringify({ version: 1, types: { task: { items: { refs: { required: ['id'] } } } } }));
const many = checkRecord(J, { type: 'task', refs: Array.from({ length: 120 }, () => ({})) }, has);
ok('违约多于 50 条时截断并附总数', many.length === 51 && many[50].includes('共 120 条'), String(many.length));
ok('items 坏正则在解析时报错', throws(() => parseContract(JSON.stringify({ version: 1, types: { t: { items: { a: { pattern: { b: '(' } } } } } }))));

console.log('条件规则里的格式（when.pattern，顶层与数组对象）');
const W = parseContract(JSON.stringify({ version: 1, types: { task: {
  when: [{ if: { kind: ['material'] }, require: ['sha'], pattern: { sha: '^[0-9a-f]{64}$' } }],
  items: { attachments: { required: ['role', 'name'], when: [
    { if: { role: ['结算单'] }, pattern: { name: '\\.(xlsx|csv)$' } },
    { if: { role: ['业务ZIP'] }, require: ['sha256'], pattern: { name: '\\.zip$' } },
  ] } },
} } }));
const sha = 'a'.repeat(64);
ok('条件成立且格式对：通过', checkRecord(W, { type: 'task', kind: 'material', sha }, has).length === 0);
ok('条件成立格式不符：拒绝并写明条件', checkRecord(W, { type: 'task', kind: 'material', sha: 'xyz' }, has).some((e) => e.startsWith('kind=material 时 task.sha 格式不符')));
ok('条件不成立：不核格式', checkRecord(W, { type: 'task', kind: 'progress', sha: 'xyz' }, has).length === 0);
ok('元素角色与扩展名相符：通过', checkRecord(W, { type: 'task', attachments: [{ role: '结算单', name: 'a.xlsx' }, { role: '业务ZIP', name: 'b.zip', sha256: sha }] }, has).length === 0);
const mis = checkRecord(W, { type: 'task', attachments: [{ role: '结算单', name: 'a.png' }, { role: '业务ZIP', name: 'b.pdf' }] }, has);
ok('元素角色与扩展名错配：逐个指名', mis.some((e) => e.includes('role=结算单 时 task.attachments[0].name 格式不符')) && mis.some((e) => e.includes('task.attachments[1].name 格式不符')), JSON.stringify(mis));
ok('元素条件必填', mis.some((e) => e.includes('role=业务ZIP 时 task.attachments[1].sha256 必填')));
ok('其他角色不受影响', checkRecord(W, { type: 'task', attachments: [{ role: '其他', name: 'a.png' }] }, has).length === 0);
ok('when.pattern 坏正则在解析时报错', throws(() => parseContract(JSON.stringify({ version: 1, types: { t: { when: [{ if: { a: ['x'] }, pattern: { b: '(' } }] } } }))));
ok('items.when.if 形态错报错', throws(() => parseContract(JSON.stringify({ version: 1, types: { t: { items: { a: { when: [{ if: { r: 'x' } }] } } } } }))));

console.log('未声明类型');
ok('allow：放行', checkRecord(C, { record_type: 'whatever' }, has).length === 0);
const R = parseContract(JSON.stringify({ version: 1, unknown_types: 'reject', types: { a: {} } }));
ok('reject：拒绝', checkRecord(R, { record_type: 'whatever' }, has).length === 1);

console.log('上传内容识别');
const b = (...xs) => new Uint8Array(xs);
const PNG = b(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0);
const JPG = b(0xff, 0xd8, 0xff, 0xe0, 0, 0);
const PDF = new TextEncoder().encode('%PDF-1.7\n...');
const ZIP = b(0x50, 0x4b, 0x03, 0x04, 0, 0);
const EXE = b(0x4d, 0x5a, 0x90, 0);
const enc = (s) => new TextEncoder().encode(s);
ok('PNG 识别并存 image/png', sniff('a.png', PNG, true, 'application/octet-stream').mime === 'image/png');
ok('JPEG 识别', sniff('a.JPG', JPG, true).verdict === 'ok');
ok('PDF 识别', sniff('a.pdf', PDF, true).mime === 'application/pdf');
ok('XLSX（ZIP 容器）识别', sniff('a.xlsx', ZIP, true).mime.includes('spreadsheetml'));
ok('JSON 识别', sniff('a.json', enc('{"a":1}'), true).mime === 'application/json');
ok('MD 识别为文本', sniff('README.md', enc('# 标题'), true).verdict === 'ok');
ok('.png 实为 PDF 判不符', sniff('a.png', PDF, true).verdict === 'mismatch');
ok('.pdf 无文件头判不符', sniff('a.pdf', enc('hello'), true).verdict === 'mismatch');
ok('.json 内容坏判不符', sniff('a.json', enc('{bad'), true).verdict === 'mismatch');
ok('.json 只读到文件头时不解析', sniff('a.json', enc('{"a":'), false).verdict === 'ok');
ok('.txt 含二进制判不符', sniff('a.txt', PNG, true).verdict === 'mismatch');
const GBK_CSV = b(0xb6, 0xa9, 0xb5, 0xa5, 0xba, 0xc5, 0x2c, 0xbd, 0xf0, 0xb6, 0xee, 0x0a, 0x31, 0x2c, 0x32, 0x0a); // 「订单号,金额」GBK 编码
ok('GBK 编码的 CSV 放行，存不带 charset 的 text/csv', (() => { const s = sniff('导出.csv', GBK_CSV, true); return s.verdict === 'ok' && s.mime === 'text/csv'; })());
ok('带 BOM 的 UTF-16 .txt 放行（Excel「Unicode 文本」）', sniff('导出.txt', b(0xff, 0xfe, 0x61, 0, 0x62, 0), true).mime === 'text/plain');
ok('带 BOM 的 UTF-16 .json 判不符', sniff('a.json', b(0xff, 0xfe, 0x7b, 0, 0x7d, 0), true).verdict === 'mismatch');
ok('含 NUL 的 .csv 判不符', sniff('a.csv', b(0x61, 0, 0x62), true).verdict === 'mismatch');
ok('非 UTF-8 的 .json 判不符', sniff('a.json', GBK_CSV, true).verdict === 'mismatch');
const SQLITE = new Uint8Array([...new TextEncoder().encode('SQLite format 3'), 0, 1, 2]);
const OLE = b(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0);
ok('SQLite 识别', sniff('snap.sqlite', SQLITE, true).mime === 'application/vnd.sqlite3');
ok('.sqlite 实为文本判不符', sniff('snap.sqlite', enc('hello'), true).verdict === 'mismatch');
ok('旧版 xls（OLE）识别', sniff('old.xls', OLE, true).mime === 'application/vnd.ms-excel');
ok('.xls 实为 ZIP 判不符', sniff('old.xls', ZIP, true).verdict === 'mismatch');
ok('HTML 表格导出的 .xls 放行', sniff('export.xls', enc('<html><table><tr><td>1</td></tr></table></html>'), true).verdict === 'ok');
ok('制表符文本的 .xls 放行', sniff('export.xls', enc('a\tb\n1\t2\n'), true).verdict === 'ok');
ok('PDF 冒充 .xls 判不符', sniff('x.xls', PDF, true).verdict === 'mismatch');
ok('含 NUL 又无签名的 .doc 判不符', sniff('x.doc', b(0x61, 0, 0x62), true).verdict === 'mismatch');
ok('RAR 识别', sniff('a.rar', b(0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0), true).verdict === 'ok');
ok('7z 识别', sniff('a.7z', b(0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c), true).verdict === 'ok');
ok('.rar 实为 ZIP 判不符', sniff('a.rar', ZIP, true).verdict === 'mismatch');
ok('.db 不当 SQLite 强判（未知扩展名沿用上报）', sniff('x.db', enc('anything'), true, 'application/octet-stream').verdict === 'unknown');
ok('可执行文件拒收', sniff('setup.zip', EXE, true).verdict === 'executable');
ok('未知扩展名有签名时按签名', sniff('blob.bin', PNG, true).mime === 'image/png');
ok('未知扩展名无签名时沿用上报值', sniff('x.dat', enc('abc'), true, 'application/x-foo').mime === 'application/x-foo');

console.log('作者写的 pattern 太慢：打得断、说得出是哪个字段，不卡住整个市场');
{
  // 重复里面又套重复，配 30 个数字加一个字母：不打断要试 5 亿多次（几秒），再长几位就是几小时
  const SLOW = '^(\\d+,?)+$', endless = '1'.repeat(30) + 'x';
  const s = parseContract(JSON.stringify({ version: 1, types: { t: {
    pattern: { codes: SLOW, name: '^[a-z]+$' }, when: [{ if: { kind: ['x'] }, pattern: { memo: SLOW } }], items: { rows: { pattern: { code: SLOW } } },
  } } }));
  const check = (data) => checkRecord(s, { type: 't', ...data }, () => true);
  for (const [what, data, at] of [
    ['顶层字段', { codes: endless }, 't.codes'], ['顶层字段是数组', { codes: ['1,2', endless] }, 't.codes'],
    ['带条件的字段', { kind: 'x', memo: endless }, 't.memo'], ['数组里的对象', { rows: [{ code: '1,2' }, { code: endless }] }, 't.rows[1].code'],
  ]) { const v = check(data); ok(`${what}：算违约，点名 ${at}，请作者改写`, v.length === 1 && v[0].startsWith(`${at} 的格式核不完`) && v[0].includes('请台的作者改写'), JSON.stringify(v)); }
  ok('同一份契约，填对了照样过', check({ codes: '12,34', name: 'abc', rows: [{ code: '7' }] }).length === 0);
  ok('打断过一次之后，别的契约照常核（过的过，不符的还是那句话）', checkRecord(C, { type: 'human_task', item: 'a', line: 'other', task_kind: 'todo', owner: 'b', state: '待办' }, () => true).length === 0
    && checkRecord(C, { type: 'agent_delivery', run_id: 'x' }, () => true).some((e) => e.includes('格式不符')));
  let own = ''; try { checkRecord(C, { type: 'human_task', item: 'a', line: 'other', task_kind: 'todo', owner: 'b', state: '待办', file_ids: [1] }, () => { throw new Error('查附件时出错'); }); } catch (e) { own = e.message; }
  ok('核对里面自己抛的错原样抛出来，不当成超时', own === '查附件时出错', own);
}

console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
