#!/usr/bin/env node
// ci-suite: unit
/** 排着的话撤回纯逻辑与客户端调用单测（session-page.ts + sessions-view.ts + seat-session.ts + node-session.ts）。 */
import assert from 'node:assert/strict';
import { sessionPage } from '../server/src/services/session-page.ts';
import { pageOf } from '../web/src/seat-session.ts';
import { lostMessageText, noRecallText } from '../web/src/sessions-view.ts';
import { sessionChannel } from '../web/src/node-session.ts';

let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log('  ✓', name); };

await test('sessionPage：仅在 steps=true 时解析 queued（按顺序去重、保留 at 与 lost、跳过无 said 的旧格式）', () => {
  const answer = {
    events: [],
    queued: [
      { said: 'req-1', at: 1_790_000_001_000 },
      { said: 'req-1', at: 1_790_000_002_000 }, // 重复去重
      { text: '旧格式无 said', at: 1_790_000_003_000 }, // 跳过
      { said: 'bad id with spaces', at: 1_790_000_004_000 }, // 非法跳过
      { said: 'req-2', at: '2026-12-29T07:00:00Z', lost: 'busy' },
      { said: 'req-3', at: 1_790_000_005_000, lost: 'unsure' },
    ],
  };
  const ownerPage = sessionPage(answer, {}, { steps: true });
  assert.equal(ownerPage.ok, true);
  assert.deepEqual(ownerPage.queued, [
    { said: 'req-1', at: 1_790_000_001_000 },
    { said: 'req-2', at: Date.parse('2026-12-29T07:00:00Z'), lost: 'busy' },
    { said: 'req-3', at: 1_790_000_005_000, lost: 'unsure' },
  ]);
  const seatPage = sessionPage(answer, {}, { steps: false });
  assert.equal(seatPage.ok, true);
  assert.equal('queued' in seatPage, false);
});

await test('pageOf：保留 queued 里的 said / at / lost / text / mine', () => {
  const parsed = pageOf({
    events: [],
    queued: [
      { said: 'r1', at: 123, text: '第一句', mine: true },
      { said: 'r2', at: 124, lost: 'draft', text: '第二句', mine: true },
      { said: 'r3', at: 125 },
      { bad: true },
    ],
  });
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.data.queued, [
    { said: 'r1', at: 123, text: '第一句', mine: true },
    { said: 'r2', at: 124, lost: 'draft', text: '第二句', mine: true },
    { said: 'r3', at: 125 },
  ]);
});

await test('noRecallText 与 lostMessageText：覆盖全部规定代号，unsure 不写「没送进去」', () => {
  assert.ok(noRecallText('no-entry')?.includes('不支持撤回'));
  assert.ok(noRecallText('no-server')?.includes('共用服务'));
  assert.ok(noRecallText('older')?.includes('旧的'));
  assert.equal(noRecallText(undefined), undefined);

  const table = [
    ['busy', '没送进去', '等了一天，它一直没歇下来'],
    ['closed', '没送进去', '它的窗口关了，没再打开'],
    ['draft', '没送进去', '它的窗口里有没发出去的字'],
    ['dialog', '没送进去', '它的窗口里一直弹着一道题'],
    ['off', '没送进去', '那台电脑停用了代打'],
    ['access', '没送进去', '那台电脑没给打字的权限'],
    ['future-code', '没送进去，原因不明', '原因不明'],
  ];
  for (const [code, must1, must2] of table) {
    const out = lostMessageText(code);
    assert.ok(out.label.includes(must1) && out.label.includes(must2), `${code} -> ${out.label}`);
    assert.equal(out.unsure, undefined);
  }
  const unsure = lostMessageText('unsure');
  assert.equal(unsure.unsure, true);
  assert.ok(unsure.label.includes('说不准') && unsure.label.includes('程序中途重启过'));
  assert.equal(unsure.label.includes('没送进去'), false, 'unsure 不得写「没送进去」');
});

await test('sessionChannel.recall：各应答映射准确（recalled / read / gone / no-recall / 503 / 504 / 断线）', async () => {
  const realFetch = globalThis.fetch;
  try {
    const ch = sessionChannel('peer_01', 'codex:t-1');
    const ac = new AbortController();
    const sent = [];

    globalThis.fetch = async (url, init) => {
      const body = JSON.parse(String(init.body));
      sent.push({ url: String(url), body });
      return Response.json({ ok: true, id: body.session, said: body.said, recalled: true });
    };
    const rOk = await ch.recall('orig-1', ac.signal, { own: true, time_zone: 'Asia/Shanghai' });
    assert.deepEqual(rOk, { ok: true, recalled: true });
    assert.equal(sent[0].url, '/api/node-sessions/messages');
    assert.equal(sent[0].body.action, 'recall');
    assert.equal(sent[0].body.said, 'orig-1');
    assert.notEqual(sent[0].body.request_id, 'orig-1');
    assert.equal(sent[0].body.own, true);

    globalThis.fetch = async () => Response.json({ ok: true, recalled: false, why: 'read' });
    assert.deepEqual(await ch.recall('orig-2', ac.signal, { own: true }), { ok: true, recalled: false, why: 'read' });

    globalThis.fetch = async () => Response.json({ ok: true, recalled: false, why: 'gone' });
    assert.deepEqual(await ch.recall('orig-3', ac.signal, { own: true }), { ok: true, recalled: false, why: 'gone' });

    globalThis.fetch = async () => Response.json({ ok: false, code: 'no-recall', why: 'no-server' }, { status: 409 });
    const rNo = await ch.recall('orig-4', ac.signal, { own: true });
    assert.equal(rNo.ok, false);
    assert.equal(rNo.noRecall, true);
    assert.equal(rNo.why, 'no-server');

    for (const [status, body] of [[503, { ok: false, code: 'recall-unconfirmed' }], [504, { ok: false, code: 'machine-silent' }]]) {
      globalThis.fetch = async () => Response.json(body, { status });
      const rU = await ch.recall('orig-5', ac.signal, { own: true });
      assert.equal(rU.ok, false);
      assert.equal(rU.unsure, true);
      assert.ok(rU.text.includes('没问到，不知道撤没撤'));
    }

    globalThis.fetch = async () => { throw new Error('network down'); };
    const rDrop = await ch.recall('orig-6', ac.signal, { own: true });
    assert.equal(rDrop.ok, false);
    assert.equal(rDrop.unsure, true);
    assert.ok(rDrop.text.includes('没问到，不知道撤没撤'));
  } finally {
    globalThis.fetch = realFetch;
  }
});

console.log(`session-recall-unit: ${passed} passed / 0 failed`);
