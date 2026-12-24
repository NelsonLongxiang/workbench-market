#!/usr/bin/env node
/** 直接调用 MCP 服务助手。库由真实 db.ts 在本次测试的临时目录初始化，数据全是合成的。 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const tmpRoot = join(import.meta.dirname, '..', 'tmp');
mkdirSync(tmpRoot, { recursive: true });
const fixture = mkdtempSync(join(tmpRoot, 'mcp-service-sqlite-'));
process.env.NODE_ENV = 'test';
process.env.DATA_DIR = fixture;

let db;
try {
  ({ db } = await import('../server/src/db.ts'));
  const { mcpChangeRequestsByStatus } = await import('../server/src/services/change-request.ts');
  const { inAccessRequestTx, McpService } = await import('../server/src/services/mcp.ts');
  const { root } = await import('../server/src/root-context.ts');
  const mcp = new McpService(root);

  await test('MCP 变更列表：按状态过滤、只投影九列、按 ID 倒序取 50 条', () => {
    const insert = db.prepare(`INSERT INTO change_requests
      (id, kind, slug, op, target_version, reason, source, requested_by, status, reviewed_by, created_at)
      VALUES (?, 'app', ?, 'rollback', ?, ?, 'mcp', ?, ?, 'synthetic-reviewer', ?)`);
    const expected = [];
    for (let id = 1; id <= 120; id++) {
      const status = id % 2 === 0 ? 'approved' : 'pending';
      // 时间与 ID 顺序相反，让误按 created_at 排序的实现也会失败。
      const createdAt = new Date(Date.UTC(2026, 0, 1) - id * 1000).toISOString();
      const row = {
        id, kind: 'app', slug: 'synthetic-' + id, op: 'rollback', target_version: id + 1,
        reason: 'fixture-' + id, status, requested_by: 'synthetic-requester', created_at: createdAt,
      };
      insert.run(id, row.slug, row.target_version, row.reason, row.requested_by, row.status, row.created_at);
      expected.push(row);
    }
    for (const status of ['pending', 'approved']) {
      const actual = mcpChangeRequestsByStatus(status).map(row => ({ ...row }));
      assert.deepEqual(actual, expected.filter(row => row.status === status).reverse().slice(0, 50), status);
    }
    assert.deepEqual(mcpChangeRequestsByStatus('rejected'), []);
  });

  await test('MCP 权限申请事务：提交成功返回，写后异常原样抛出且整笔回滚', () => {
    const session = db.prepare("INSERT INTO mcp_sessions (name, token_sha256) VALUES ('fixture-session', 'fixture-digest')").run();
    const sessionId = Number(session.lastInsertRowid);
    const tools = JSON.stringify(['fixture_tool']);
    const committed = inAccessRequestTx(() => mcp.accessRequestInsert(sessionId, tools, 'committed').lastInsertRowid);
    assert.equal(db.isTransaction, false);
    assert.equal(mcp.accessRequestById(Number(committed)).reason, 'committed');

    const failure = new Error('synthetic failure after writes');
    assert.throws(() => inAccessRequestTx(() => {
      mcp.accessRequestInsert(sessionId, tools, 'rollback-first');
      mcp.accessRequestInsert(sessionId, tools, 'rollback-second');
      throw failure;
    }), error => error === failure);
    assert.equal(db.isTransaction, false);
    assert.deepEqual(mcp.accessRequestsBySession(sessionId).map(row => row.reason), ['committed']);
  });

  // 调用记录：45,000 条，要走三段；编号从 1001 起、中间空一截；「少见的」只有 7 条，压在头一条、段的交界和空档两边
  const ids = rows => rows.map(r => r.id), T0 = Date.UTC(2026, 0, 1), at = id => new Date(T0 + id * 1000).toISOString().slice(0, 19).replace('T', ' ');
  const LAST = 50_000, RARE = [1001, 1002, 9_999, 15_000, 30_000, 30_001, 49_990];
  await test('调用记录：一条都没有时是空的，也不说还能往前找', async () => {
    assert.deepEqual(await mcp.calls(10), { rows: [], next: 0 });
    assert.deepEqual(await mcp.calls(10, { session: 'rare', until: T0, beforeId: 5 }), { rows: [], next: 0 });
  });
  const WHY = ['原因甲', '原因甲 '], why = id => (id % 10 ? '' : WHY[id % 20 ? 0 : 1]); // 两种只差末尾一个空格：原因记的时候截过，照原样比
  const add = db.prepare('INSERT INTO mcp_calls (id, at, session_name, method, tool, ok, error) VALUES (?, ?, ?, ?, ?, ?, ?)');
  db.exec('BEGIN');
  for (let id = 1001; id <= LAST; id++) if (id < 10_000 || id >= 15_000) add.run(id, at(id), RARE.includes(id) ? 'rare' : 'usual', 'tools/call', id % 2 ? 'odd_tool' : 'even_tool', id % 10 ? 1 : 0, why(id));
  db.exec('COMMIT');
  const rare = [...RARE].reverse();

  await test('调用记录：很久没来的会话也找得全，新的在前；找到头就说没有了', async () => {
    const all = await mcp.calls(50, { session: 'rare' });
    assert.deepEqual([ids(all.rows), all.next], [rare, 0]);
    assert.deepEqual(await mcp.calls(50, { session: 'nobody' }), { rows: [], next: 0 });
    assert.deepEqual(ids((await mcp.calls(3)).rows), [LAST, LAST - 1, LAST - 2]);
  });
  await test('调用记录：一页一页往前翻，不漏不重', async () => {
    const seen = []; let next = 0, pages = 0;
    do { const r = await mcp.calls(2, { session: 'rare', beforeId: next }); assert.ok(r.rows.length <= 2); seen.push(...ids(r.rows)); next = r.next; pages++; } while (next && pages < 20);
    assert.deepEqual([seen, pages], [rare, 4]);
    for (const n of [1, 3, 4, 7]) { const r = await mcp.calls(n, { session: 'rare' }); assert.deepEqual([ids(r.rows), r.next], [rare.slice(0, n), n === 7 ? 0 : rare[n - 1]], `一次要 ${n} 条`); } // 跨段时也不多给；正好翻到头一条就不说还有
    const plain = []; next = 0;
    do { const r = await mcp.calls(17_000, { beforeId: next }); plain.push(...ids(r.rows)); next = r.next; } while (next);
    assert.equal(plain.length, 43_999 + 1); assert.equal(new Set(plain).size, plain.length); assert.equal(plain.at(-1), 1001);
  });
  await test('调用记录：几个条件要都对上', async () => {
    assert.deepEqual(ids((await mcp.calls(50, { session: 'rare', tool: 'odd_tool' })).rows), rare.filter(i => i % 2));
    assert.deepEqual(ids((await mcp.calls(50, { session: 'rare', failed: true })).rows), rare.filter(i => i % 10 === 0));
    assert.deepEqual(ids((await mcp.calls(50, { session: 'rare', tool: 'odd_tool', failed: true })).rows), []);
    assert.deepEqual(ids((await mcp.calls(2, { tool: 'even_tool', failed: true })).rows), [LAST, LAST - 10]);
    for (const w of WHY) assert.deepEqual(ids((await mcp.calls(50, { session: 'rare', error: w })).rows), rare.filter(i => why(i) === w));
  });
  await test('调用记录：从某个时刻往前，那一秒的算在内；落在空档里取空档前最近的；比头一条还早就没有', async () => {
    const from = async (id, f = {}) => ids((await mcp.calls(2, { until: T0 + id * 1000, ...f })).rows);
    assert.deepEqual(await from(30_000), [30_000, 29_999]);
    assert.deepEqual(await from(12_000), [9_999, 9_998]);
    assert.deepEqual(await from(1001), [1001]); assert.deepEqual(await from(1000), []);
    assert.deepEqual(await from(LAST + 9), [LAST, LAST - 1]);
    assert.deepEqual(await from(30_000, { session: 'rare' }), [30_000, 15_000]);
    assert.deepEqual(await from(30_000, { beforeId: 20_000 }), [19_999, 19_998]); assert.deepEqual(await from(20_000, { beforeId: 30_000 }), [20_000, 19_999]);
  });
  await test('调用记录：时间用完就停在半路，写明从哪接着找；接着找能找全', async () => {
    const first = await mcp.calls(50, { session: 'nobody' }, 0);
    assert.deepEqual([first.rows, first.next], [[], LAST + 1 - 20_000]);
    const seen = []; let next = 0, turns = 0;
    do { const r = await mcp.calls(50, { session: 'rare', beforeId: next }, 0); seen.push(...ids(r.rows)); next = r.next; turns++; } while (next && turns < 20);
    assert.deepEqual([seen, turns], [rare, 3]);
  });
  await test('调用记录：找得久的时候，段和段之间别的请求插得进来', async () => {
    let others = 0, on = true; const tick = () => { others++; if (on) setImmediate(tick); }; setImmediate(tick);
    await mcp.calls(50, { session: 'nobody' }); on = false;
    assert.ok(others >= 2, `中间只轮到 ${others} 次`);
  });
} finally {
  try { db?.close(); } finally { rmSync(fixture, { recursive: true, force: true }); }
}
