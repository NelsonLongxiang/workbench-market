#!/usr/bin/env node
// ci-suite: unit
/** 会话改名纯逻辑与客户端调用单测（server/src/services/session-rename.ts + web/src/session-rename.ts）。 */
import assert from 'node:assert/strict';
import { cleanRename, RENAME_NAME_MAX } from '../server/src/services/session-rename.ts';
import { cleanRenameInput, renameSession } from '../web/src/session-rename.ts';

let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log('  ✓', name); };

const HAND = { own: true };

await test('cleanRename / cleanRenameInput：去两头空格、控制字与换行，1–100 字放行，空与 101 字拒收', () => {
  assert.equal(cleanRename('  排班\n核对\u200b\r\t '), '排班核对');
  assert.equal(cleanRenameInput('  排班\n核对\u200b  '), '排班核对');
  assert.equal(cleanRename('港'.repeat(RENAME_NAME_MAX)), '港'.repeat(RENAME_NAME_MAX));
  for (const bad of ['', '   ', '\n\r\t\u200e', 123, null, undefined, 'a'.repeat(RENAME_NAME_MAX + 1)]) {
    assert.throws(() => cleanRename(bad), (err) => err?.status === 400 && err?.extra?.code === 'name_invalid');
  }
});

await test('renameSession：返回以节点给的 name 为准，支持 shows: now 与 shows: reopen', async () => {
  const realFetch = globalThis.fetch;
  try {
    const sent = [];
    globalThis.fetch = async (url, init) => {
      const body = JSON.parse(String(init.body));
      sent.push({ url: String(url), body });
      const reopen = body.session.startsWith('codex:');
      return Response.json({ ok: true, id: body.session, name: reopen ? body.name : '截断后的实存名', shows: reopen ? 'reopen' : 'now', request_id: body.request_id });
    };
    const r1 = await renameSession('peer_01', 'session-11223344', '非常长的新名字', HAND, new AbortController().signal);
    assert.deepEqual(r1, { ok: true, data: { id: 'session-11223344', name: '截断后的实存名', shows: 'now' } });
    assert.equal(sent[0].url, '/api/node-sessions/rename');
    assert.equal(sent[0].body.own, true);
    assert.ok(typeof sent[0].body.request_id === 'string' && sent[0].body.request_id.length >= 16);

    const r2 = await renameSession('peer_01', 'codex:t-1', '接口复核', HAND, new AbortController().signal);
    assert.deepEqual(r2, { ok: true, data: { id: 'codex:t-1', name: '接口复核', shows: 'reopen' } });
  } finally {
    globalThis.fetch = realFetch;
  }
});

await test('renameSession：504 暂态失败时使用同一个 request_id 重试，不重复改名', async () => {
  const realFetch = globalThis.fetch;
  const origSetTimeout = globalThis.setTimeout;
  try {
    const ids = [];
    globalThis.setTimeout = (fn) => origSetTimeout(fn, 5);
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(String(init.body));
      ids.push(body.request_id);
      if (ids.length === 1) return Response.json({ ok: false, code: 'machine-silent', error: 'timeout' }, { status: 504 });
      return Response.json({ ok: true, id: body.session, name: body.name, shows: 'now', replayed: true });
    };
    const r = await renameSession('peer_01', 'claude-code:abc', '重试后的名', HAND, new AbortController().signal);
    assert.deepEqual(r, { ok: true, data: { id: 'claude-code:abc', name: '重试后的名', shows: 'now', replayed: true } });
    assert.equal(ids.length, 2);
    assert.equal(ids[0], ids[1]);
  } finally {
    globalThis.fetch = realFetch;
    globalThis.setTimeout = origSetTimeout;
  }
});

await test('renameSession：各失败代号映射清晰中文原因（window/draft、older、rename-unconfirmed、403、401）', async () => {
  const realFetch = globalThis.fetch;
  try {
    const cases = [
      [409, { ok: false, code: 'window', why: 'draft' }, '打了一半没发的字'],
      [409, { ok: false, code: 'window', why: 'dialog' }, '弹着一道题或者一个框，要先去那边点。没有改名。'],
      [409, { ok: false, code: 'window', why: 'exited' }, '它没开着，没有改名。'],
      [409, { ok: false, code: 'older' }, '程序还是旧的'],
      [503, { ok: false, code: 'rename-unconfirmed' }, '还没看到那边换过来'],
      [403, { ok: false, code: 'node_session_owner_required' }, '只有市场属主'],
      [401, { ok: false, error: 'node_session_login_required' }, '登录过期了'],
    ];
    for (const [status, body, want] of cases) {
      globalThis.fetch = async () => Response.json(body, { status });
      const r = await renameSession('peer_01', 'claude-code:abc', '新名字', HAND, new AbortController().signal);
      assert.equal(r.ok, false);
      assert.ok(r.text.includes(want), `${status} ${JSON.stringify(body)} -> got "${r.text}"`);
    }
  } finally {
    globalThis.fetch = realFetch;
  }
});

console.log(`session-rename-unit: ${passed} passed / 0 failed`);
