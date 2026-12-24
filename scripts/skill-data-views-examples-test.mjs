#!/usr/bin/env node
/**
 * 技能 wm-data-views 里的例子都是真的：把 SKILL.md 和 references 里标了用途的 JSON 代码块逐个拿出来，
 * 用台库的真实现跑一遍——建数据集、写数据、查询、保存视图描述、取数——都要成。上限表里的数字和代码里的常量对得上。
 * 代码改了、技能没跟上，这里会红。
 * 代码块的标记：```json dataset（同名再出现是改列）、```json rows:<数据集名>（整份替换）、```json upsert:<名>、```json append:<名>、
 * ```json delete:<名>、```json query、```json view-doc。按文件里出现的先后逐块执行。入口开之前，建台的人也用它先验自己的 JSON（技能里写了）。
 * 用法：node scripts/skill-data-views-examples-test.mjs
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';

mkdirSync(resolve('tmp'), { recursive: true }); // 新检出没有 tmp/
const DATA = mkdtempSync(resolve('tmp/skill-data-views-'));
process.env.DATA_DIR = DATA;
const { BenchHost } = await import('../server/src/services/bench-store-core.ts');
const { benchSqlKit, db } = await import('../server/src/db.ts');
const { BENCH_LIMITS } = await import('../server/src/bench-query.ts');

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fail++; console.log(`  ✗ ${n} ${typeof x === 'string' ? x : JSON.stringify(x)}`); } };
let clock = 1_700_000_000_000;
const ctx = (extra = {}) => ({ actor: 'skill-test', at: ++clock, ...extra });
const DIR = resolve('skills/wm-data-views');
const files = ['SKILL.md', ...readdirSync(join(DIR, 'references')).filter((f) => f.endsWith('.md')).sort().map((f) => `references/${f}`)];
const blocks = [];
for (const f of files) {
  const text = readFileSync(join(DIR, f), 'utf8').replace(/\r\n/g, '\n');
  for (const m of text.matchAll(/```json ([a-z-]+(?::[a-z0-9_]+)?)\n([\s\S]*?)```/g)) blocks.push({ file: f, kind: m[1], body: m[2], n: blocks.filter((b) => b.file === f).length + 1 });
}
const say = (b) => `${b.file} 第 ${b.n} 个例子（${b.kind}）`;
const tryIt = async (fn) => { try { return { value: await fn() }; } catch (e) { return { error: { code: e.code, message: e.message, details: e.details } }; } };

const host = new BenchHost(join(DATA, 'b'), benchSqlKit('sqlite'));
try {
  ok('技能里有例子可验', blocks.length >= 10 && ['dataset', 'query', 'view-doc'].every((k) => blocks.some((b) => b.kind === k)) && blocks.some((b) => b.kind.startsWith('rows:')), blocks.map((b) => b.kind));
  const parsed = blocks.map((b) => { try { return { ...b, json: JSON.parse(b.body) }; } catch (e) { ok(`${say(b)}：是合法的 JSON`, false, e.message); return null; } }).filter(Boolean);
  const s = await host.store('skill');
  // 按文件里出现的先后逐块执行
  const seen = new Set();
  for (const b of parsed) {
    const [kind, name] = b.kind.split(':');
    seen.add(kind);
    if (kind === 'dataset') { const r = await tryIt(() => s.defineDataset(b.json, ctx())); ok(`${say(b)}：数据集定义收得下`, !r.error, r.error); }
    else if (kind === 'rows') { const r = await tryIt(() => s.replace(name, b.json, ctx())); ok(`${say(b)}：整份替换进 ${name}`, !r.error && r.value.row_count === b.json.length, r.error ?? r.value); }
    else if (kind === 'upsert') { const r = await tryIt(() => s.upsert(name, b.json, ctx())); ok(`${say(b)}：按主键更新进 ${name}`, !r.error && r.value.inserted + r.value.updated === b.json.length, r.error ?? r.value); }
    else if (kind === 'append') { const r = await tryIt(() => s.append(name, b.json, ctx())); ok(`${say(b)}：追加进 ${name}`, !r.error && r.value.inserted === b.json.length, r.error ?? r.value); }
    else if (kind === 'delete') { const r = await tryIt(() => s.deleteRows(name, b.json, ctx())); ok(`${say(b)}：按主键从 ${name} 删行，给的主键都对得上`, !r.error && r.value.deleted === b.json.length, r.error ?? r.value); }
    else if (kind === 'query') { const r = await tryIt(() => s.query(b.json, { month: '2026-01' })); ok(`${say(b)}：查询跑得通`, !r.error, r.error); }
    else if (kind === 'view-doc') {
      const base = (await s.getView())?.version ?? 0;
      const r = await tryIt(() => s.putView(b.json, ctx({ base, note: say(b) })));
      ok(`${say(b)}：视图描述保存得了`, !r.error, r.error);
      if (r.error) continue;
      for (const v of b.json.views) {
        const out = await tryIt(() => s.renderView({ view: v.key, params: { month: '2026-01' } }));
        const bad = out.value?.blocks.filter((x) => x.error) ?? [];
        ok(`${say(b)}：视图 ${v.key} 取数时每个组件都有数、没有出错的`, !out.error && bad.length === 0, out.error ?? bad.map((x) => ({ type: x.type, error: x.error })));
      }
    } else ok(`${say(b)}：标记认得`, false, `不认识的标记 ${b.kind}`);
  }
  ok('七种标记技能里都有例子', ['dataset', 'rows', 'upsert', 'append', 'delete', 'query', 'view-doc'].every((k) => seen.has(k)), [...seen]);
  // 建新表之前（references/datasets.md 第一节）：能接着用的接着用、列像意思不一样的不硬并、说不清有没有人用的先留着，逐条用真实现核
  {
    const M = 'meter_readings', tables = async () => (await s.datasets()).length, all = async (n) => JSON.stringify((await s.query({ dataset: n, sort: [{ col: 'month' }, { col: 'meter_id' }] }, {})).rows);
    const def = blocks.map((b) => (b.kind === 'dataset' ? JSON.parse(b.body) : null)).find((d) => d?.name === M), march = [{ month: '2026-03', meter_id: 'M1', area: '东区', reading: 101 }];
    const had = await tables(), one = await s.upsert(M, march, ctx()), after = await all(M), again = await s.upsert(M, march, ctx());
    ok('查重：三月来了写进同一张，同一批再写一次不多出行，表一张也没多', one.inserted === 1 && again.inserted === 0 && again.updated === 1 && (await all(M)) === after && (await tables()) === had, [one, again]);
    const gas = await s.defineDataset({ ...def, name: 'gas_readings', title: '燃气读数', description: '口径：单位立方米，和抄表读数不能加在一起。' }, ctx());
    ok('查重：列一样、单位不一样的照样建得成；应答点名像哪一张，说清单位、口径不一样的就分开', gas.created && gas.similar?.[0]?.name === M && gas.similar[0].same_columns === def.columns.length && !gas.similar[0].differ.length && /单位、币种、口径/.test(gas.similar_note) && /就留着这一张/.test(gas.similar_note), gas);
    await s.append('gas_readings', [{ month: '2026-01', meter_id: 'M1', area: '东区', reading: 7 }], ctx());
    ok('查重：只提示，没有替人并——两张各放各的行，原来那张一格没动', (await all(M)) === after && JSON.parse(await all('gas_readings')).length === 1 && (await tables()) === had + 1);
    const text = await tryIt(() => s.defineDataset({ ...def, columns: def.columns.map((c) => (c.name === 'reading' ? { ...c, type: 'text' } : c)) }, ctx()));
    ok('查重：硬把类型不一样的并进来（改列的类型）被拒，数据没动', text.error?.code === 'unsupported' && (await all(M)) === after, text.error ?? text.value);
    const twice = await Promise.all([1, 2].map(() => s.defineDataset({ ...def, name: 'water_readings' }, ctx())));
    ok('查重：两个席位同时建同名的，只建成一张，后到的应答写着没有改动', twice.filter((r) => r.created).length === 1 && twice.filter((r) => !r.created && r.unchanged).length === 1 && (await tables()) === had + 2, twice);
    const base = (await s.getView())?.version ?? 0, cols = { month: '月份', reading: '读数' };
    const look = (dataset, from) => s.putView({ title: 'gas', views: [{ key: 'gas', title: '燃气', blocks: [{ type: 'table', query: { dataset, select: Object.keys(cols) }, column_labels: cols }] }] }, ctx({ base: from, note: `查重例子：看 ${dataset}` }));
    await look('gas_readings', base);
    const used = await tryIt(() => s.dropDataset('gas_readings', ctx()));
    ok('清理：还有视图在用的删不掉，数据没动', used.error?.code === 'conflict' && JSON.parse(await all('gas_readings')).length === 1, used.error ?? used.value);
    await look(M, base + 1);
    const unsaid = await tryIt(() => s.dropDataset('gas_readings', ctx()));
    ok('清理：视图不看了、还有行的，没有人在页面上确认也删不掉', unsaid.error?.code === 'conflict' && JSON.parse(await all('gas_readings')).length === 1, unsaid.error ?? unsaid.value);
    const gone = await s.dropDataset('gas_readings', ctx(), 1);
    ok('清理：确认过了才删，删前留了整张的快照', Number.isInteger(gone.snapshot_id) && (await tables()) === had + 1, gone);
    const back = await tryIt(() => s.undropDataset('gas_readings', gone.snapshot_id, ctx()));
    ok('清理：删错了找得回来，行和说明都在', !back.error && JSON.parse(await all('gas_readings')).length === 1 && (await s.datasets()).find((d) => d.name === 'gas_readings')?.description === '口径：单位立方米，和抄表读数不能加在一起。', back.error ?? back.value);
    ok('技能里写了比哪五样、拿不准和查不了各怎么办、空着和退役不等于没人用', ['装的是什么、一行代表什么、主键、单位和币种、口径', '先不并，也不删，去问维护方', '不当成「没有」去新建', '这两样都不说明没人用'].every((t) => readFileSync(join(DIR, 'references/datasets.md'), 'utf8').includes(t)));
  }
  // 谱系列（references/datasets.md「原件、派生与同源副本」）：文字里写的拒收规则，逐条用真实现核——例子只证明「写得进」，这里证明「该拒的拒」，文字和代码对不上会红
  {
    const E = 'evidence_index', SHA_A = 'a'.repeat(64), SHA_B = 'b'.repeat(64);
    const count = async () => (await s.query({ dataset: E, measures: [{ as: 'n', fn: 'count' }] }, {})).rows[0].n;
    const before = await count();
    const reject = async (what, fn, hint) => { const r = await tryIt(fn); ok(`谱系：${what} → 409 整批拒收，点名哪一行`, r.error?.code === 'conflict' && (r.error.details ?? []).some((d) => d.includes(hint)), r.error ?? r.value); };
    const good = await tryIt(() => s.append(E, [{ id: 'E9', category: '合同', site: '东区', day: '2026-02-01', status: '有效', kind: 'derived', origin: 'E1', sha256: SHA_A }], ctx()));
    ok('谱系：合规的派生件照常写入（对照：后面的拒收不是因为别的原因）', !good.error && good.value.inserted === 1, good.error ?? good.value);
    const row = (id, over) => ({ id, category: '合同', site: '东区', day: '2026-02-02', status: '有效', kind: 'derived', origin: 'E1', sha256: SHA_A, ...over });
    await reject('派生件不给 origin', () => s.append(E, [row('X1', { origin: null })], ctx()), 'X1');
    await reject('origin 指向不存在的行', () => s.append(E, [row('X2', { origin: 'NOPE' })], ctx()), 'NOPE');
    await reject('origin 指向自己', () => s.append(E, [row('X3', { origin: 'X3' })], ctx()), 'X3');
    await reject('派生件指向派生件（不接力）', () => s.append(E, [row('X4', { origin: 'E2' })], ctx()), 'X4');
    await reject('kind 不是三个值之一', () => s.append(E, [row('X5', { kind: 'other' })], ctx()), 'X5');
    await reject('副本摘要与原件不一致', () => s.append(E, [row('X6', { kind: 'copy', sha256: SHA_B })], ctx()), 'X6');
    await reject('副本不写摘要', () => s.append(E, [row('X7', { kind: 'copy', sha256: null })], ctx()), 'X7');
    await reject('摘要大小写不同算不一致（文字里写了区分大小写）', () => s.append(E, [row('X8', { kind: 'copy', sha256: 'A'.repeat(64) })], ctx()), 'X8');
    const noSha = await tryIt(() => s.append(E, [row('E10', { kind: 'original', origin: null, sha256: null })], ctx()));
    ok('谱系：原件可以不写 origin、不写摘要', !noSha.error && noSha.value.inserted === 1, noSha.error ?? noSha.value);
    await reject('原件没有摘要时副本无从比对', () => s.append(E, [row('X10', { kind: 'copy', origin: 'E10', sha256: SHA_A })], ctx()), 'X10');
    // 用原件来测格式：原件没有比对的对象，只有格式检查能拒它（用副本时，没有格式检查也会因和原件对不上而被拒，钉不住格式规则）
    await reject('原件的摘要不是 64 位十六进制', () => s.append(E, [row('X9', { kind: 'original', origin: null, sha256: 'zz' })], ctx()), 'X9');
    ok('谱系：被拒的写入一行都没落（整批拒收）', (await count()) === before + 2, [before, await count()]);
    await reject('删掉还有派生或副本指向的原件', () => s.deleteRows(E, [{ id: 'E1' }], ctx()), 'E1');
    const delCopy = await tryIt(() => s.deleteRows(E, [{ id: 'E3' }], ctx()));
    ok('谱系：只删副本（没人指向它）可以', !delCopy.error && delCopy.value.deleted === 1, delCopy.error ?? delCopy.value);
    const twice = await tryIt(() => s.defineDataset({ name: 'lineage_dup', columns: [{ name: 'id', type: 'text' }, { name: 'a', type: 'text', lineage: 'kind' }, { name: 'b', type: 'text', lineage: 'kind' }, { name: 'o', type: 'text', lineage: 'origin' }], key: ['id'] }, ctx()));
    ok('谱系：同一个角色在一个数据集里声明两列被拒（文字里写了每个角色最多一列）', twice.error?.code === 'invalid', twice.error ?? twice.value);
    // 文字里写的三条定义期规则：单列主键、kind 要有 origin、sha256 要有 kind——定义时就拒，不留到写入时
    const idCol = { name: 'id', type: 'text' };
    const multiKey = await tryIt(() => s.defineDataset({ name: 'lineage_mk', columns: [idCol, { name: 'v', type: 'text' }, { name: 'k', type: 'text', lineage: 'kind' }, { name: 'o', type: 'text', lineage: 'origin' }], key: ['id', 'v'] }, ctx()));
    ok('谱系：声明了谱系的数据集用复合主键被拒（文字里写了只能单列主键）', multiKey.error?.code === 'invalid' && /单列主键/.test(multiKey.error.message), multiKey.error ?? multiKey.value);
    const kindNoOrigin = await tryIt(() => s.defineDataset({ name: 'lineage_ko', columns: [idCol, { name: 'k', type: 'text', lineage: 'kind' }], key: ['id'] }, ctx()));
    ok('谱系：只声明 kind 不声明 origin 被拒', kindNoOrigin.error?.code === 'invalid' && /origin/.test(kindNoOrigin.error.message), kindNoOrigin.error ?? kindNoOrigin.value);
    const shaNoKind = await tryIt(() => s.defineDataset({ name: 'lineage_sk', columns: [idCol, { name: 'o', type: 'text', lineage: 'origin' }, { name: 'h', type: 'text', lineage: 'sha256' }], key: ['id'] }, ctx()));
    ok('谱系：只声明 sha256 不声明 kind 被拒', shaNoKind.error?.code === 'invalid' && /kind/.test(shaNoKind.error.message), shaNoKind.error ?? shaNoKind.value);
    const noKey = await tryIt(() => s.defineDataset({ name: 'lineage_nk', columns: [idCol, { name: 'k', type: 'text', lineage: 'kind' }, { name: 'o', type: 'text', lineage: 'origin' }], key: [] }, ctx()));
    ok('谱系：声明了谱系但无主键被拒（文字里写了必须单列主键）', noKey.error?.code === 'invalid' && /单列主键/.test(noKey.error.message), noKey.error ?? noKey.value);
    const originNoKind = await tryIt(() => s.defineDataset({ name: 'lineage_ok', columns: [idCol, { name: 'o', type: 'text', lineage: 'origin' }], key: ['id'] }, ctx()));
    ok('谱系：只声明 origin 不声明 kind 被拒（文字里写了成对声明）', originNoKind.error?.code === 'invalid' && /kind/.test(originNoKind.error.message), originNoKind.error ?? originNoKind.value);
    const lineageAsKey = await tryIt(() => s.defineDataset({ name: 'lineage_pk', columns: [{ name: 'k', type: 'text', lineage: 'kind' }, { name: 'o', type: 'text', lineage: 'origin' }], key: ['o'] }, ctx()));
    ok('谱系：谱系列同时作主键列被拒', lineageAsKey.error?.code === 'invalid' && /不能同时作主键/.test(lineageAsKey.error.message), lineageAsKey.error ?? lineageAsKey.value);
    const badKindType = await tryIt(() => s.defineDataset({ name: 'lineage_kt', columns: [idCol, { name: 'k', type: 'integer', lineage: 'kind' }, { name: 'o', type: 'text', lineage: 'origin' }], key: ['id'] }, ctx()));
    ok('谱系：kind 列非 text 被拒', badKindType.error?.code === 'invalid' && /text/.test(badKindType.error.message), badKindType.error ?? badKindType.value);
  }
  // 引用守卫（references/datasets.md「引用另一份数据集的行」）：文字里写的拒收规则、空值、不回头、删除限制、定义期规则，逐条用真实现核
  {
    const Q = 'quote_lines', P = 'quote_specs';
    const count = async (n) => (await s.query({ dataset: n, measures: [{ as: 'n', fn: 'count' }] }, {})).rows[0].n;
    const before = await count(Q);
    const L = (id, over = {}) => ({ line_id: id, spec_id: 'S2', approval_ref: 'A2', supplier: '供方乙', part: '内托', ...over });
    const rejectRef = async (what, fn, hint) => { const r = await tryIt(fn); ok(`引用：${what} → 409 整批拒收，点名${hint}`, r.error?.code === 'conflict' && (r.error.details ?? []).some((d) => d.includes(hint)), r.error ?? r.value); };
    const good = await tryIt(() => s.append(Q, [L('L2')], ctx()));
    ok('引用：合规的询价照常写入（对照：后面的拒收不是因为别的原因）', !good.error && good.value.inserted === 1, good.error ?? good.value);
    await rejectRef('询价指向草稿规格', () => s.append(Q, [L('X1', { spec_id: 'S1' })], ctx()), '列 spec_id');
    await rejectRef('询价指向不存在的规格', () => s.append(Q, [L('X2', { spec_id: 'S9' })], ctx()), '列 spec_id');
    await rejectRef('规格挂在草稿定义上', () => s.append(P, [{ spec_id: 'S8', version: 1, status: 'signed', definition_id: 'D2' }], ctx()), '列 definition_id');
    await rejectRef('回件指向不存在的询价', () => s.append('supplier_replies', [{ reply_id: 'RX', line_id: 'NOPE' }], ctx()), '列 line_id');
    await rejectRef('S3 的发送许可配 S2 的规格（两列各自都对）', () => s.append(Q, [L('X3', { approval_ref: 'A3' })], ctx()), '引用组 send');
    await rejectRef('details 写第几行', () => s.append(Q, [L('X4'), L('X5', { spec_id: 'S9' })], ctx()), '第 2 行');
    ok('引用：整批里有一行不合规，合规的那行也没落', (await count(Q)) === before + 1, [before, await count(Q)]);
    await rejectRef('整份替换里有不合规的行', () => s.replace(Q, [L('R1', { spec_id: 'S1' })], ctx()), '列 spec_id');
    await rejectRef('按主键更新把引用改成草稿规格', () => s.upsert(Q, [L('L1', { spec_id: 'S1' })], ctx()), '列 spec_id');
    const many = await tryIt(() => s.append(Q, Array.from({ length: 60 }, (_, i) => L('M' + i, { spec_id: 'S9' + i })), ctx()));
    ok('引用：details 最多 50 条', many.error?.code === 'conflict' && many.error.details?.length === 50, many.error?.details?.length ?? many.value);
    const same = await tryIt(() => s.append(Q, Array.from({ length: 5 }, (_, i) => L('K' + i, { spec_id: 'S9' })), ctx()));
    ok('引用：同一个找不到的值写在几行里，只点名第一行', same.error?.code === 'conflict' && same.error.details?.length === 1 && same.error.details[0].startsWith('第 1 行'), same.error?.details ?? same.value);
    // 不回头：规格改回草稿，已写进去的询价不报错也不被改；再写那一行才按当时的状态核
    const down = await tryIt(() => s.upsert(P, [{ spec_id: 'S2', version: 1, status: 'draft', send_approval_ref: 'A2', definition_id: 'D1' }], ctx()));
    const kept = (await s.query({ dataset: Q, filter: [{ col: 'line_id', op: '=', value: 'L1' }], select: ['line_id', 'spec_id'] }, {})).rows;
    ok('引用：规格改回草稿后，已写的询价还在、没被改', !down.error && kept.length === 1 && kept[0].spec_id === 'S2', down.error ?? kept);
    await rejectRef('规格改回草稿后再写那条询价', () => s.upsert(Q, [L('L1', { supplier: '供方丙' })], ctx()), '列 spec_id');
    const up = await tryIt(() => s.upsert(P, [{ spec_id: 'S2', version: 1, status: 'signed', send_approval_ref: 'A2', definition_id: 'D1' }], ctx()));
    ok('引用：把规格改回已签认（还原）', !up.error, up.error);
    // 同组比对（文字里写了：按写后的整行比，改单格和按主键更新也比；组里有值的列不足两个不比）
    const base = (await s.getView())?.version ?? 0;
    await s.putView({ title: 'ref-edit', views: [{ key: 'v', title: 'v', blocks: [{ type: 'table', query: { dataset: Q, sort: [{ col: 'line_id' }] }, column_labels: { line_id: '询价', spec_id: '规格', approval_ref: '发送许可' }, editable: ['spec_id', 'approval_ref'] }] }] }, ctx({ base, note: '引用例子：可编辑的同组列' }));
    const cell = async (c) => { const tc = (await s.renderView({ view: 'v' })).blocks[0].table_context; return s.updateCell(tc, c, ctx()); };
    const pairOf = async () => (await s.query({ dataset: Q, filter: [{ col: 'line_id', op: '=', value: 'L2' }], select: ['spec_id', 'approval_ref'] }, {})).rows[0];
    await rejectRef('改单格把发送许可改成另一份规格的', () => cell({ key: { line_id: 'L2' }, column: 'approval_ref', value: 'A3' }), '引用组 send');
    const l2 = await pairOf();
    ok('引用：改单格被拒后这一行两列都没动', l2?.spec_id === 'S2' && l2?.approval_ref === 'A2', l2);
    const both = await tryIt(() => s.upsert(Q, [{ line_id: 'L2', spec_id: 'S3', approval_ref: 'A3' }], ctx()));
    const moved = await pairOf();
    ok('引用：按主键更新把同组两列一起换到另一行，写得进', !both.error && moved?.spec_id === 'S3' && moved?.approval_ref === 'A3', both.error ?? moved);
    await s.upsert(Q, [{ line_id: 'L2', spec_id: 'S2', approval_ref: 'A2' }], ctx());
    // 同组列不声明 required：只给一列时另一列空着，不比；之后补另一列，按写后的整行比
    const pairRef = (column) => ({ dataset: P, column, group: 'g' });
    await s.defineDataset({ name: 'ref_pair', columns: [{ name: 'id', type: 'text' }, { name: 'a', type: 'text', ref: pairRef('spec_id') }, { name: 'b', type: 'text', ref: pairRef('send_approval_ref') }], key: ['id'] }, ctx());
    const half = await tryIt(() => s.append('ref_pair', [{ id: 'P1', a: 'S2' }, { id: 'P2', b: 'A3' }], ctx()));
    ok('引用：同组里只有一列有值，不比（文字里写了）', !half.error && half.value.inserted === 2, half.error ?? half.value);
    await rejectRef('按主键更新只补另一列、和已有那列指到不同行', () => s.upsert('ref_pair', [{ id: 'P1', b: 'A3' }], ctx()), '引用组 g');
    const only = await tryIt(() => s.upsert(Q, [{ line_id: 'L2', approval_ref: 'A3' }], ctx()));
    ok('引用：同组的列声明了 required，按主键更新只给一列被拒', only.error?.code === 'invalid', only.error ?? only.value);
    await rejectRef('按主键更新同时给出同组两列但指到不同行', () => s.upsert(Q, [{ line_id: 'L2', spec_id: 'S2', approval_ref: 'A3' }], ctx()), '引用组 send');
    // 空值不核：引用列没给值，被指向的数据集不存在也不拦
    await s.defineDataset({ name: 'ref_opt', columns: [{ name: 'id', type: 'text' }, { name: 'spec_id', type: 'text', ref: { dataset: 'no_such_dataset', column: 'x' } }], key: ['id'] }, ctx());
    const nul = await tryIt(() => s.append('ref_opt', [{ id: 'N1' }], ctx()));
    ok('引用：引用列不给值就不核（目标数据集不存在也不拦）', !nul.error && nul.value.inserted === 1, nul.error ?? nul.value);
    // 被别的数据集的 ref 指着的数据集删不掉
    const drop = await tryIt(() => s.dropDataset(P, ctx()));
    ok('引用：被别的数据集的 ref 指着的数据集删不掉（409，错误里列出引用的列）', drop.error?.code === 'conflict' && /quote_lines\.spec_id/.test(drop.error.message), drop.error ?? drop.value);
    // 定义期只核写法
    const badDef = async (what, ref, extra = []) => {
      const r = await tryIt(() => s.defineDataset({ name: 'ref_bad', columns: [{ name: 'id', type: 'text' }, { name: 'a', type: 'text', ref }, ...extra], key: ['id'] }, ctx()));
      ok(`引用：定义时 ${what} → invalid`, r.error?.code === 'invalid', r.error ?? r.value);
    };
    await badDef('ref 不是对象', 'quote_specs.spec_id');
    await badDef('ref 有不认识的键', { dataset: 'quote_specs', column: 'spec_id', where: 'x' });
    await badDef('ref 缺 column', { dataset: 'quote_specs' });
    const tooMany = await tryIt(() => s.defineDataset({ name: 'ref_bad', columns: [{ name: 'id', type: 'text' }, { name: 'a', type: 'text', ref: { dataset: 'quote_specs', column: 'spec_id', require: Object.fromEntries(Array.from({ length: 9 }, (_, i) => ['c' + i, 'v'])) } }], key: ['id'] }, ctx()));
    ok('引用：定义时 require 超过 8 项 → limit', tooMany.error?.code === 'limit', tooMany.error ?? tooMany.value);
    await badDef('require 的值不是文本', { dataset: 'quote_specs', column: 'spec_id', require: { status: 1 } });
    await badDef('组里只有一列', { dataset: 'quote_specs', column: 'spec_id', group: 'g' });
    await badDef('同组指向不同数据集', { dataset: 'quote_specs', column: 'spec_id', group: 'g' }, [{ name: 'b', type: 'text', ref: { dataset: 'quote_lines', column: 'line_id', group: 'g' } }]);
    const early = await tryIt(() => s.defineDataset({ name: 'ref_early', columns: [{ name: 'id', type: 'text' }, { name: 'z', type: 'text', ref: { dataset: 'defined_later', column: 'k' } }], key: ['id'] }, ctx()));
    ok('引用：定义时不核被指向的数据集在不在（可以先建引用方）', !early.error, early.error);
  }
  const sk = readFileSync(join(DIR, 'SKILL.md'), 'utf8');
  ok('技能里写了入口开之前怎么先验：脚本名和七种标记', sk.includes('scripts/skill-data-views-examples-test.mjs') && ['json dataset', 'json rows:', 'json upsert:', 'json append:', 'json delete:', 'json query', 'json view-doc'].every((m) => sk.includes('`' + m)));
  // 完整例子（references/example-inspection.md）第 5 步写的数，和真取到的一样（文字里写了几次、几个区，代码改了要跟着改）
  {
    const m = { month: '2026-01' };
    const F = [{ col: 'day', op: 'prefix', value: '$month' }];
    const total = (await s.query({ dataset: 'patrol_records', filter: F, measures: [{ as: 'v', fn: 'count' }] }, m)).rows[0]?.v;
    const bad = (await s.query({ dataset: 'patrol_records', filter: [...F, { col: 'result', op: '=', value: 'bad' }], measures: [{ as: 'v', fn: 'count' }] }, m)).rows[0]?.v;
    const byRegion = (await s.query({ dataset: 'patrol_records', filter: F, group: ['region'], sort: [{ col: 'region' }], measures: [{ as: 'n', fn: 'count' }] }, m)).rows.map((r) => `${r.region}${r.n}`).join(',');
    const text = readFileSync(join(DIR, 'references/example-inspection.md'), 'utf8');
    ok('完整例子：第 5 步写的数和真取到的一样（本月 6 次、异常 1 次、东南西各 2 次）', total === 6 && bad === 1 && byRegion === '东区2,南区2,西区2' && text.includes('本月巡检 6 次、异常 1 次') && text.includes('柱状图东区 2、南区 2、西区 2') && text.includes('明细 6 行'), { total, bad, byRegion });
  }
  // 上限表里的数字和代码里的常量对得上
  const limits = readFileSync(join(DIR, 'references/limits.md'), 'utf8'), skill = readFileSync(join(DIR, 'SKILL.md'), 'utf8');
  const L = BENCH_LIMITS, has = (t) => limits.includes(t);
  ok('上限表：数据集个数、列数、主键列数、行数', has(`| ${L.datasets} 个 |`) && has(`${L.columns} 列（主键最多 ${L.keyColumns} 列）`) && L.rows === 500_000 && has('50 万行'), [L.datasets, L.columns, L.keyColumns, L.rows]);
  const rest = readFileSync(join(DIR, 'references/rest.md'), 'utf8');
  ok('上限表和 REST 参考：数据集、整个台、整份替换、一次写入各能有多大', has(`| 50 万行、${L.replaceBytes / 1e6} MB |`) && has(`整份超过 ${L.replaceBytes / 1e6} MB 的`) && rest.includes(`整份替换最大 ${L.replaceBytes / 1e6} MB，追加、更新、删行最大 ${L.writeBytes / 1e6} MB`) && has(`| ${L.datasetBytes / 1e6} MB |`) && has(`| ${L.storeBytes / 1e6} MB |`) && has(`${L.rowsPerWrite} 行、${L.writeBytes / 1e6} MB`), [L.datasetBytes, L.storeBytes, L.writeBytes, L.replaceBytes]);
  ok('上限表：一格文本、一次查询、视图描述、快照、历史版本、幂等键、说明', L.textChars === 10_000 && has('1 万个字符') && has(`${L.queryLimit} 行、各格字符数合计 ${L.resultChars / 1e6 * 100} 万`) && has(`${L.viewBytes / 1000} KB`) && has(`| ${L.snapshots} 份 |`) && has(`视图 ${L.viewVersions} 版、列定义 ${L.datasetVersions} 版`) && has(`最近 ${L.writeLog} 次写入`) && has(`${L.noteChars} 个字符`), L);
  ok('上限表和主文件：时限、排队', has(`| ${L.queryMs / 1000} 秒 |`) && has(`| ${L.writeMs / 1000} 秒 |`) && has(`超过 ${L.queue} 件`) && skill.includes(`读超过 ${L.queryMs / 1000} 秒、写超过 ${L.writeMs / 1000} 秒`), [L.queryMs, L.writeMs, L.queue]);
  ok('查询参考：行数上限、筛选条数、聚合个数、in 的个数', readFileSync(join(DIR, 'references/query.md'), 'utf8').includes(`1～${L.queryLimit}，不给是 ${L.queryDefault}`) && readFileSync(join(DIR, 'references/query.md'), 'utf8').includes(`最多 ${L.filters} 条`) && readFileSync(join(DIR, 'references/query.md'), 'utf8').includes(`最多 ${L.measures} 个`) && readFileSync(join(DIR, 'references/query.md'), 'utf8').includes(`1～${L.inValues} 个`));
} catch (e) {
  fail++; console.log(`  ✗ 中途抛错：${e?.stack ?? e}`);
} finally {
  await host.closeAll();
  db.close();
  rmSync(DATA, { recursive: true, force: true });
}
console.log(`\nskill-data-views-examples-test: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
