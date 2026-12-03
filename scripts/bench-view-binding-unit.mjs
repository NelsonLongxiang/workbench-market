#!/usr/bin/env node
/** #1113: real isolated stores + main authority fence; direct DB reads only inspect atomic rollback/history. */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
const ROOT = resolve('.');
mkdirSync(join(ROOT, 'tmp'), { recursive: true });
const DATA = mkdtempSync(join(ROOT, 'tmp', 'view-binding-unit-'));
process.env.DATA_DIR = DATA;
process.env.NODE_ENV = 'test';
const { db, benchSqlKit } = await import('../server/src/db.ts');
const { BenchHost } = await import('../server/src/services/bench-store-core.ts');
const { captureBenchStorageFence } = await import('../server/src/services/bench-registry.ts');
const { runBenchTool } = await import('../server/src/services/bench-mcp.ts');
const base = join(DATA, 'benches');
mkdirSync(base);
let host = new BenchHost(base, benchSqlKit('sqlite'), {}, join(DATA, 'workbench-market.db'));
let pass = 0, fail = 0, n = 0, clock = 1800000000000;
const ctx = (base) => ({ actor: 'synthetic-view-editor', at: ++clock, note: 'test', base });
const fence = () => captureBenchStorageFence();
const copy = x => structuredClone(x);
const doc = () => ({ title: 'Synthetic', views: [{ key: 'board', title: 'Board', blocks: [{ type: 'filter-bar', fields: [{ name: 'month', kind: 'month', label: 'Month' }] }, { type: 'table', title: 'Rows', query: { dataset: 'orders', select: ['id', 'amount'], filter: [{ col: 'day', op: 'prefix', value: '$month' }], sort: [{ col: 'id' }] } }] }] });
const slots = () => ({ orders: { view: 'board', block: 1, params: { month: { ref: { scope: 'parameter', name: 'period' } } }, columns: { line: 'id', value: 'amount' } } });
async function setup(keyed = false, bind = true, aggregate = false) { const slug = 'compat-' + (++n); db.prepare('INSERT INTO bench_views(slug,title,created_by,created_at) VALUES(?,?,?,?)').run(slug, 'Synthetic', 'test', clock); const s = await host.store(slug); await s.defineDataset({ name: 'orders', key: ['id'], columns: [{ name: 'id', type: 'text', label: 'ID' }, { name: 'amount', type: 'decimal', label: 'Amount' }, { name: 'extra', type: 'text', label: 'Extra' }, { name: 'day', type: 'date', label: 'Date' }] }, ctx()); await s.append('orders', [{ id: 'one', amount: 10, extra: 'note', day: '2026-11-01' }], ctx()); const v = doc(); if (aggregate) {
    delete v.views[0].blocks[1].query.select;
    Object.assign(v.views[0].blocks[1].query, { group: ['id'], measures: [{ fn: 'sum', col: 'amount', as: 'amount', label: 'Amount' }] });
} if (keyed)
    v.views[0].blocks[1].key = 'orders-table'; await s.putView(v, ctx(0), fence()); if (bind)
    await s.reportBindingPut('dimension-one', { base: 0, template_version: 1, slots: slots(), actor: 'test', at: clock, context: await s.reportBindingContext(slots()) }, fence()); return { slug, s, v }; }
function state(slug) { const c = new DatabaseSync(join(base, slug + '.sqlite'), { readOnly: true }); try {
    return JSON.stringify(Object.fromEntries(['bs_view_versions', 'bs_report_bindings', 'bs_meta', 'bs_changes', 'bs_reports'].map(t => [t, c.prepare('SELECT * FROM ' + t + ' ORDER BY 1,2').all()])));
}
finally {
    c.close();
} }
async function test(name, fn) { try {
    await fn();
    pass++;
    console.log('  ✓ ' + name);
}
catch (e) {
    fail++;
    console.log('  ✗ ' + name + ' ' + (e.stack ?? e));
} }
async function refusal(x, next, code = 'conflict', f = fence()) { const before = state(x.slug); let error; try {
    await x.s.putView(next, ctx(1), f);
}
catch (e) {
    error = e;
} assert.equal(error?.code, code); assert.equal(state(x.slug), before); return error; }
try {
    await test('projection addition carries binding, pins version/hash, reloads and freezes old report', async () => { const x = await setup(); const selected = await x.s.reportSlots([{ slot: 'orders', view: 'board', block: 1, params: { month: '2026-11' }, limit: 10 }]); const oldView = await x.s.getView(); assert.equal(selected.data.length, 1); const frozenSources = JSON.stringify(selected.data); const publication = { dimension_id: 'dimension-one', template_version: 1, template_sha256: 'synthetic', binding_version: 1, subject: 'synthetic:one', inputs: '{}', body: '{"frozen":true}', sources: frozenSources, content_sha256: 'synthetic', producer: 'test', producer_kind: 'human', supersedes: null, created_at: clock }; const { id: saved } = await x.s.reportInsert(publication, [], { ...selected.context, main: fence() }); const next = copy(x.v); next.views[0].blocks[1].query.select.push('extra'); const put = await x.s.putView(next, ctx(1), fence()); const b = await x.s.reportBindingGet('dimension-one'); assert.equal(put.version, 2); assert.equal(b.version, 2); assert.deepEqual(b.slots, slots()); assert.equal(b.template_version, 1); assert.equal(b.view_version, 2); assert.equal(b.view_sha256, (await x.s.getView()).sha256); const c = new DatabaseSync(join(base, x.slug + '.sqlite'), { readOnly: true }); assert.match(c.prepare('SELECT note FROM bs_changes WHERE kind=? ORDER BY id DESC LIMIT 1').get('report.binding').note, /随视图 v2 自动沿用/); c.close(); const frozen = (await x.s.reportGet(saved)).report; assert.equal(frozen.sources, frozenSources); assert.equal(frozen.binding_version, 1); assert.deepEqual((await x.s.getView(1)).content, x.v); await host.closeAll(); host = new BenchHost(base, benchSqlKit('sqlite'), {}, join(DATA, 'workbench-market.db')); assert.deepEqual(await (await host.store(x.slug)).reportBindingGet('dimension-one'), b); assert.equal(oldView.version, 1); });
    await test('title only also appends a binding version', async () => { const x = await setup(); const next = copy(x.v); next.title = 'Edited'; await x.s.putView(next, ctx(1), fence()); assert.equal((await x.s.reportBindingGet('dimension-one')).version, 2); });
    await test('unique persisted block key follows a move without changing logical mappings', async () => { const x = await setup(true); const next = copy(x.v); next.views[0].blocks.unshift({ type: 'stat', query: { dataset: 'orders', measures: [{ fn: 'count', as: 'n' }] }, value: 'n' }); await x.s.putView(next, ctx(1), fence()); const b = await x.s.reportBindingGet('dimension-one'); assert.equal(b.version, 2); assert.equal(b.slots.orders.block, 2); assert.deepEqual({ ...b.slots.orders, block: 1 }, slots().orders); });
    for (const [name, mutate] of [['used column removed', v => v.views[0].blocks[1].query.select = ['id']], ['query filter changed', v => v.views[0].blocks[1].query.filter = []], ['sort changed', v => v.views[0].blocks[1].query.sort = [{ col: 'id', dir: 'desc' }]], ['limit changed', v => v.views[0].blocks[1].query.limit = 1], ['parameter declaration changed', v => v.views[0].blocks[0].fields[0].default = '2026-10'], ['bound block removed', v => v.views[0].blocks.pop()], ['bound view identity changed', v => v.views[0].key = 'different']])
        await test(name + ' rejects and leaves all state unchanged', async () => { const x = await setup(); const next = copy(x.v); mutate(next); const error = await refusal(x, next); assert(error.details.some(s => s.includes('dimension-one') && s.includes('orders'))); });
    await test('stale view base preserves binding/history', async () => { const x = await setup(); const before = state(x.slug); await assert.rejects(x.s.putView(x.v, ctx(0), fence()), e => e.code === 'conflict'); assert.equal(state(x.slug), before); });
    await test('concurrent saves commit one view and one carry', async () => { const x = await setup(); const a = copy(x.v), b = copy(x.v); a.title = 'A'; b.title = 'B'; const r = await Promise.allSettled([x.s.putView(a, ctx(1), fence()), x.s.putView(b, ctx(1), fence())]); assert.equal(r.filter(x => x.status === 'fulfilled').length, 1); assert.equal((await x.s.reportBindingGet('dimension-one')).version, 2); assert.equal((await x.s.viewVersions()).length, 2); });
    await test('missing authority fence cannot derive binding writes', async () => { const x = await setup(); const next = copy(x.v); next.title = 'No fence'; const before = state(x.slug); await assert.rejects(x.s.putView(next, ctx(1)), e => e.code === 'unsupported'); assert.equal(state(x.slug), before); });
    await test('revoked authority revision rejects whole save', async () => { const x = await setup(); const stale = fence(); db.exec('UPDATE bench_storage_fence SET revision=revision+1 WHERE id=1'); const next = copy(x.v); next.title = 'Stale'; await refusal(x, next, 'conflict', stale); });
    await test('stopped binding is not reactivated or carried', async () => { const x = await setup(); await x.s.reportBindingStop('dimension-one', { base: 1, reason: 'test stop', actor: 'test', at: clock }, fence()); const next = copy(x.v); next.views[0].blocks[1].query.select = ['id']; await x.s.putView(next, ctx(1), fence()); const b = await x.s.reportBindingGet('dimension-one'); assert.equal(b.version, 2); assert.equal(b.disabled, true); });
    await test('no-binding save keeps original behavior', async () => { const x = await setup(false, false); const next = copy(x.v); next.views[0].blocks[1].query.select = ['id']; assert.equal((await x.s.putView(next, ctx(1))).version, 2); assert.equal(await x.s.reportBindingGet('dimension-one'), null); });
    await test('compatible carry is local to its bench', async () => { const a = await setup(), b = await setup(); const prior = state(b.slug); const next = copy(a.v); next.title = 'A only'; await a.s.putView(next, ctx(1), fence()); assert.equal(state(b.slug), prior); });
    await test('MCP calls same save logic with same carried binding', async () => { const x = await setup(); const next = copy(x.v); next.views[0].blocks[1].query.select.push('extra'); await runBenchTool(x.s, 'view_put', { doc: next, base: 1, note: 'synthetic MCP save' }, 'mcp:synthetic', ++clock, fence()); assert.equal((await x.s.reportBindingGet('dimension-one')).version, 2); });
    await test('rollback keeps binding provenance aligned and append-only', async () => { const x = await setup(); const next = copy(x.v); next.title = 'next'; await x.s.putView(next, ctx(1), fence()); await x.s.rollbackView(1, ctx(2), fence()); const b = await x.s.reportBindingGet('dimension-one'); assert.equal(b.version, 3); assert.equal(b.view_version, 1); assert.equal(b.view_sha256, (await x.s.getView(1)).sha256); });
    await test('unused aggregate output may be added, used expression may not change', async () => { const x = await setup(false, true, true); const next = copy(x.v); next.views[0].blocks[1].query.measures.push({ fn: 'count', as: 'count', label: 'Count' }); await x.s.putView(next, ctx(1), fence()); assert.equal((await x.s.reportBindingGet('dimension-one')).version, 2); const y = await setup(false, true, true); const changed = copy(y.v); changed.views[0].blocks[1].query.measures[0].fn = 'max'; await refusal(y, changed); });
    await test('unbound block can be added, identical save does not add history', async () => { const x = await setup(); const prior = state(x.slug); assert.equal((await x.s.putView(x.v, ctx(1), fence())).unchanged, true); assert.equal(state(x.slug), prior); const next = copy(x.v); next.views[0].blocks.push({ type: 'stat', query: { dataset: 'orders', measures: [{ fn: 'count', as: 'n' }] }, value: 'n' }); await x.s.putView(next, ctx(1), fence()); assert.deepEqual((await x.s.reportBindingGet('dimension-one')).slots, slots()); });
    await test('persisted key cannot be removed or replaced to change identity', async () => { for (const changedKey of [undefined, 'replacement']) {
        const x = await setup(true);
        const next = copy(x.v);
        if (changedKey)
            next.views[0].blocks[1].key = changedKey;
        else
            delete next.views[0].blocks[1].key;
        await refusal(x, next);
    } });
    await test('all incompatible binding slots are listed before any writes', async () => { const x = await setup(); const second = { summary: slots().orders }; await x.s.reportBindingPut('dimension-two', { base: 0, template_version: 1, slots: second, actor: 'test', at: clock, context: await x.s.reportBindingContext(second) }, fence()); const next = copy(x.v); next.views[0].blocks[1].query.select = ['id']; const error = await refusal(x, next); assert(error.details.some(x => x.includes('dimension-two') && x.includes('summary'))); });
    await test('failure after first derived insert rolls back every binding and view', async () => { const x = await setup(); await x.s.reportBindingPut('dimension-two', { base: 0, template_version: 1, slots: slots(), actor: 'test', at: clock, context: await x.s.reportBindingContext(slots()) }, fence()); const c = new DatabaseSync(join(base, x.slug + '.sqlite')); c.exec("CREATE TRIGGER fixture_fail_second BEFORE INSERT ON bs_report_bindings WHEN NEW.version=2 AND EXISTS(SELECT 1 FROM bs_report_bindings WHERE version=2) BEGIN SELECT RAISE(ABORT,'synthetic second carry failure'); END"); c.close(); const before = state(x.slug), next = copy(x.v); next.title = 'atomic'; await assert.rejects(x.s.putView(next, ctx(1), fence()), e => e.code === 'internal'); assert.equal(state(x.slug), before); });
    await test('#1237 report_only view/block: binding carries, report data byte-identical, retire still blocked, MCP view_get/dataset_query & reader/manager render behave as specified', async () => {
        const x = await setup(true);
        const slotPayload = (rows) => JSON.stringify(rows.map(({ view_version: _v, view_sha256: _h, ...rest }) => rest));
        const beforeSlots = slotPayload((await x.s.reportSlots([{ slot: 'orders', view: 'board', block: 1, params: { month: '2026-11' }, limit: 10 }])).data);
        const next = copy(x.v);
        next.views[0].report_only = true;
        next.views[0].blocks[1].report_only = true;
        next.views.push({ key: 'public', title: 'Public', blocks: [{ type: 'stat', title: 'Count', query: { dataset: 'orders', measures: [{ fn: 'count', as: 'n', label: 'N' }] }, value: 'n' }, { type: 'table', title: 'Hidden', report_only: true, query: { dataset: 'orders', select: ['id', 'amount'] } }] });
        const saved = await x.s.putView(next, ctx(1), fence());
        assert.equal(saved.version, 2);
        const afterSlots = slotPayload((await x.s.reportSlots([{ slot: 'orders', view: 'board', block: 1, params: { month: '2026-11' }, limit: 10 }])).data);
        assert.equal(afterSlots, beforeSlots, 'report slot content is byte-identical after marking view/block report_only');
        const mcpView = await runBenchTool(x.s, 'view_get', {}, 'mcp:synthetic', ++clock, fence());
        assert.equal(mcpView.view.content.views[0].report_only, true, 'MCP view_get still reads report_only view');
        const mcpQuery = await runBenchTool(x.s, 'dataset_query', { query: { dataset: 'orders', select: ['id', 'amount'] } }, 'mcp:synthetic', ++clock, fence());
        assert.equal(mcpQuery.rows.length, 1, 'MCP dataset_query still reads underlying dataset');
        const readerRender = await x.s.renderView({ includeReportOnly: false });
        assert.equal(readerRender.view.key, 'public', 'default render lands on first non-report_only view');
        assert.deepEqual(readerRender.views.map((v) => v.key), ['public'], 'reader render hides report_only tab');
        assert.equal(readerRender.blocks.length, 2, 'block indices preserved');
        assert.equal(readerRender.blocks[1].report_only, true);
        assert.equal(readerRender.blocks[1].data, undefined, 'reader render does not query report_only block');
        const managerRender = await x.s.renderView({ view: 'public', includeReportOnly: true });
        assert.deepEqual(managerRender.views.map((v) => v.key), ['board', 'public']);
        assert.equal(managerRender.blocks[1].data.rows.length, 1, 'manager render queries report_only block');
        const precheck = await x.s.datasetPrecheck('orders');
        assert.ok(precheck.references.some((r) => r.kind === 'report' && r.dimension === 'dimension-one'), 'retire precheck still blocks dataset referenced by report_only bound block');
        assert.ok(precheck.references.some((r) => r.kind === 'view' && r.view === 'board'), 'retire precheck still sees report_only view reference');
    });
    await test('#1242 select options {value,label}: save/read-back/render preserve labels, query filters by value, report binding carries across label-only updates and rejects value changes', async () => {
        const slug = 'select-opt-' + (++n);
        db.prepare('INSERT INTO bench_views(slug,title,created_by,created_at) VALUES(?,?,?,?)').run(slug, 'Synthetic', 'test', clock);
        const s = await host.store(slug);
        await s.defineDataset({ name: 'items', key: ['id'], columns: [{ name: 'id', type: 'text', label: 'ID' }, { name: 'batch', type: 'text', label: 'Batch' }, { name: 'amount', type: 'decimal', label: 'Amount' }] }, ctx());
        await s.append('items', [{ id: 'r1', batch: 'batch_01', amount: 12 }, { id: 'r2', batch: 'batch_02', amount: 34 }], ctx());
        const makeDoc = (options) => ({
            title: 'Select Options Test',
            views: [{
                key: 'main', title: 'Main',
                blocks: [
                    { type: 'filter-bar', fields: [{ name: 'batch', kind: 'select', label: '批次', default: 'batch_01', options }] },
                    { type: 'table', title: 'Items', query: { dataset: 'items', select: ['id', 'batch', 'amount'], filter: [{ col: 'batch', op: '=', value: '$batch' }], sort: [{ col: 'id' }] } },
                ],
            }],
        });
        const slotSpec = { items: { view: 'main', block: 1, params: { batch: { ref: { scope: 'parameter', name: 'batch' } } }, columns: { id: 'id', amount: 'amount' } } };
        const v1 = makeDoc(['batch_01', 'batch_02']);
        await s.putView(v1, ctx(0), fence());
        await s.reportBindingPut('dim-batch', { base: 0, template_version: 1, slots: slotSpec, actor: 'test', at: clock, context: await s.reportBindingContext(slotSpec) }, fence());
        const beforeSlots = JSON.stringify((await s.reportSlots([{ slot: 'items', view: 'main', block: 1, params: { batch: 'batch_01' }, limit: 10 }])).data.map(({ view_version: _v, view_sha256: _h, ...rest }) => rest));

        // 1) Pure string -> {value,label} + mixed plain string: save, read-back, renderView, and report binding carry all succeed
        const mixedOpts = [{ value: 'batch_01', label: '一号批次（展示名）' }, 'batch_02'];
        const p2 = await s.putView(makeDoc(mixedOpts), ctx(1), fence());
        assert.equal(p2.version, 2);
        const got2 = await s.getView();
        assert.deepEqual(got2.content.views[0].blocks[0].fields[0].options, mixedOpts, 'getView reads back {value,label} and plain strings verbatim');
        const rendered = await s.renderView({ view: 'main', params: { batch: 'batch_01' } });
        assert.deepEqual(rendered.blocks[0].fields[0].options, mixedOpts, 'renderView returns {value,label} options verbatim');
        assert.equal(rendered.blocks[0].fields[0].value, 'batch_01', 'renderView keeps raw value in filter state');
        assert.deepEqual(rendered.blocks[1].data.rows.map((r) => r.id), ['r1'], 'query filters by raw value');
        const afterSlots = JSON.stringify((await s.reportSlots([{ slot: 'items', view: 'main', block: 1, params: { batch: 'batch_01' }, limit: 10 }])).data.map(({ view_version: _v, view_sha256: _h, ...rest }) => rest));
        assert.equal(afterSlots, beforeSlots, 'report slot output stays byte-identical');
        assert.equal((await s.reportBindingGet('dim-batch')).version, 2, 'report binding carried across label-only options update');

        // 2) All {value,label} objects save and read back cleanly
        const objOpts = [{ value: 'batch_01', label: '第一批' }, { value: 'batch_02', label: '第二批' }];
        const p3 = await s.putView(makeDoc(objOpts), ctx(2), fence());
        assert.equal(p3.version, 3);
        assert.deepEqual((await s.getView()).content.views[0].blocks[0].fields[0].options, objOpts);

        // 3) Changing option value still rejects report binding compatibility
        const beforeValChange = state(slug);
        await assert.rejects(s.putView(makeDoc([{ value: 'batch_01', label: '第一批' }, { value: 'batch_03', label: '第三批' }]), ctx(3), fence()), (e) => e.code === 'conflict');
        assert.equal(state(slug), beforeValChange);

        // 4) Invalid {value,label} (missing label) rejects with invalid and leaves DB state unchanged
        await assert.rejects(s.putView(makeDoc([{ value: 'batch_01' }, { value: 'batch_02', label: '第二批' }]), ctx(3), fence()), (e) => e.code === 'invalid');
        assert.equal(state(slug), beforeValChange);
    });
}
finally {
    await host.closeAll();
    db.close();
    rmSync(DATA, { recursive: true, force: true });
}
console.log('bench-view-binding-unit: ' + pass + ' passed / ' + fail + ' failed');
process.exit(fail ? 1 : 0);
