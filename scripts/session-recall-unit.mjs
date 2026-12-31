#!/usr/bin/env node
// ci-suite: unit
/** 排着的话撤回纯逻辑与客户端调用单测（session-page.ts + sessions-view.ts + seat-session.ts + node-session.ts）。 */
import assert from 'node:assert/strict';
import { sessionPage, unnumberedQueuedOf } from '../server/src/services/session-page.ts';
import { pageOf } from '../web/src/seat-session.ts';
import { lostMessageText, noRecallText, queuedFromLabel } from '../web/src/sessions-view.ts';
import { sessionChannel } from '../web/src/node-session.ts';
import { createSeatSessions } from '../web/src/cordis-shell/seat-conversation/sessions.ts';

let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log('  ✓', name); };

await test('sessionPage：仅在 steps=true 时解析 queued（认 said 与 0.8.42 request_id，留无 said 行与 text，去重并跳过非法编号）', () => {
  const answer = {
    events: [],
    queued: [
      { said: 'req-1', at: 1_790_000_001_000 },
      { said: 'req-1', at: 1_790_000_002_000 }, // 重复去重
      { text: '0.8.42 老宿主排队一句', at: 1_790_000_002_500, request_id: 'req-0842' }, // 0.8.42 格式
      { said: 'req-0842', at: 1_790_000_002_600 }, // 与 request_id 同号去重
      { text: '窗内手打无编号', at: 1_790_000_003_000 }, // 无 said 也无 request_id
      { at: 1_790_000_003_100 }, // 无 said 无 text（默认窗内打的）
      { at: 1_790_000_003_200, by: 'other' }, // 别人说的无 said
      { said: 'bad id with spaces', at: 1_790_000_004_000 }, // 非法跳过
      { request_id: 'bad id with spaces', text: '坏编号', at: 1_790_000_004_100 }, // 非法跳过
      { said: 'req-2', at: '2026-12-29T07:00:00Z', lost: 'busy' },
      { said: 'req-3', at: 1_790_000_005_000, lost: 'unsure' },
    ],
  };
  const ownerPage = sessionPage(answer, {}, { steps: true });
  assert.equal(ownerPage.ok, true);
  assert.deepEqual(ownerPage.queued, [
    { said: 'req-1', at: 1_790_000_001_000 },
    { said: 'req-0842', at: 1_790_000_002_500, text: '0.8.42 老宿主排队一句' },
    { at: 1_790_000_003_000, text: '窗内手打无编号' },
    { at: 1_790_000_003_100 },
    { at: 1_790_000_003_200, by: 'other' },
    { said: 'req-2', at: Date.parse('2026-12-29T07:00:00Z'), lost: 'busy' },
    { said: 'req-3', at: 1_790_000_005_000, lost: 'unsure' },
  ]);
  const seatPage = sessionPage(answer, {}, { steps: false });
  assert.equal(seatPage.ok, true);
  assert.equal('queued' in seatPage, false);
});

await test('pageOf：保留 queued 里的 said/request_id、无 said 行、at / lost / text / cut / mine / by', () => {
  const parsed = pageOf({
    events: [],
    queued: [
      { said: 'r1', at: 123, text: '第一句', mine: true },
      { request_id: 'r-old', at: 1235, text: '老格式带 request_id', mine: true },
      { said: 'r2', at: 124, lost: 'draft', text: '第二句', mine: true },
      { said: 'r3', at: 125 },
      { at: 126, text: '窗内手打' },
      { at: 127, by: 'other' },
      { bad: true },
    ],
  });
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.data.queued, [
    { said: 'r1', at: 123, text: '第一句', mine: true },
    { said: 'r-old', at: 1235, text: '老格式带 request_id', mine: true },
    { said: 'r2', at: 124, lost: 'draft', text: '第二句', mine: true },
    { said: 'r3', at: 125 },
    { at: 126, text: '窗内手打' },
    { at: 127, by: 'other' },
  ]);
});

await test('noRecallText 与 lostMessageText：覆盖全部规定代号，unsure 不写「没送进去」', () => {
  assert.ok(noRecallText('no-entry')?.includes('不支持撤回'));
  assert.ok(noRecallText('no-server')?.includes('共用服务'));
  assert.ok(noRecallText('older')?.includes('旧的'));
  assert.ok(noRecallText('dialog')?.includes('弹着一道题或者一个框'));
  assert.equal(noRecallText('exited'), '它没开着，撤不了。');
  assert.equal(noRecallText(undefined), undefined);

  const table = [
    ['busy', '没送进去', '等了一天，它一直没歇下来'],
    ['closed', '没送进去', '它的窗口关了，没再打开'],
    ['draft', '没送进去', '它的窗口里有没发出去的字'],
    ['dialog', '没送进去', '它的窗口里一直弹着一道题或者一个框'],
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
  assert.ok(unsure.label.includes('说不准送没送到') && unsure.label.includes('看一眼'));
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

    // 同号重试：传入 reqId 时原样发给节点
    const retryIds = [];
    globalThis.fetch = async (_url, init) => {
      const b = JSON.parse(String(init.body));
      retryIds.push(b.request_id);
      return Response.json({ ok: true, id: b.session, said: b.said, recalled: true, replayed: true });
    };
    const rSame = await ch.recall('orig-7', ac.signal, { own: true }, undefined, 'fixed-recall-id-1');
    assert.deepEqual(rSame, { ok: true, recalled: true, replayed: true });
    assert.deepEqual(retryIds, ['fixed-recall-id-1']);
  } finally {
    globalThis.fetch = realFetch;
  }
});

await test('FIRST-179：unsure 时用同一个 request_id 再问一次；重读不在 queued 且记录未出时绝不谎称撤回了，保留原文与放回输入框', async () => {
  const recallIds = [];
  let pageReply = {
    events: [{ type: 'user/message', seq: 1, content: [{ type: 'text', text: '开头' }] }],
    queued: [{ said: 'q-unsure-1', at: 1_790_000_000_000, text: '绝不能谎称撤回了的密文', mine: true }],
  };
  const svc = createSeatSessions({
    sessionId: 'seat-u1',
    scope: {},
    canRecall: true,
    datasource: {
      readPage: async () => pageReply,
      send: async () => ({ ok: true, data: 'ok' }),
      stop: async () => ({ ok: true, data: 'ok' }),
      recall: async (_said, _sig, _hand, _waits, reqId) => {
        recallIds.push(reqId);
        // 模拟节点此刻已从 queued 拿走但记录还没写出来，两次都 503 unsure
        pageReply = { events: [{ type: 'user/message', seq: 1, content: [{ type: 'text', text: '开头' }] }], queued: [] };
        return { ok: false, unsure: true, code: 'recall-unconfirmed', text: '没问到，不知道撤没撤', unavailable: false };
      },
    },
  });

  await svc.refresh(true);
  await new Promise((r) => setTimeout(r, 25));
  let draft = '';
  await svc.recall('q-unsure-1', () => draft, (t) => { draft = t; });
  assert.equal(recallIds.length, 2, 'unsure 时应使用同一个 request_id 再问一次');
  assert.equal(recallIds[0], recallIds[1], '两次请求的 request_id 必须完全一致');
  const snap = svc.binding.session.getSnapshot();
  assert.ok(snap.recallNotice?.text.includes('没问到，不知道撤没撤'), `应写明没问到，实得：${snap.recallNotice?.text}`);
  assert.equal(snap.recallNotice?.text.includes('撤回了'), false, '绝不能猜成「撤回了」');
  assert.equal(snap.recallNotice?.restoreText, '绝不能谎称撤回了的密文', '应保留原文与「放回输入框」');
  assert.equal(draft, '', '不确定时不能擅自写回输入框');
  svc.dispose();
});

await test('FIRST-179：以前说过一模一样的「继续」时，unsure 绝不按前缀误判成已经读到了；同号重试拿到 replayed 才下结论', async () => {
  // 1) 同号重试拿到 replayed recalled:true -> 准确判「撤回了」，不被更早的「继续」误导
  const ids1 = [];
  const svc1 = createSeatSessions({
    sessionId: 'seat-u2',
    scope: {},
    canRecall: true,
    datasource: {
      readPage: async () => ({
        events: [{ type: 'user/message', seq: 1, content: [{ type: 'text', text: '继续' }] }],
        queued: ids1.length < 2 ? [{ said: 'q-same-1', at: 1_790_000_000_000, text: '继续', mine: true }] : [],
      }),
      send: async () => ({ ok: true, data: 'ok' }),
      stop: async () => ({ ok: true, data: 'ok' }),
      recall: async (_said, _sig, _hand, _waits, reqId) => {
        ids1.push(reqId);
        if (ids1.length === 1) return { ok: false, unsure: true, code: 'machine-silent', text: '没问到，不知道撤没撤', unavailable: false };
        return { ok: true, recalled: true, replayed: true };
      },
    },
  });
  await svc1.refresh(true);
  await new Promise((r) => setTimeout(r, 25));
  let draft1 = '';
  await svc1.recall('q-same-1', () => draft1, (t) => { draft1 = t; });
  assert.equal(ids1.length, 2);
  assert.equal(ids1[0], ids1[1]);
  assert.equal(draft1, '继续');
  assert.ok(svc1.binding.session.getSnapshot().recallNotice?.text.includes('撤回了'));
  svc1.dispose();

  // 2) 两次都 unsure 且历史里有过「继续」-> 保持「没问到，不知道撤没撤」+ 放回输入框，绝不误报「已经读到了」
  const ids2 = [];
  let firstRead = true;
  const svc2b = createSeatSessions({
    sessionId: 'seat-u3b',
    scope: {},
    canRecall: true,
    datasource: {
      readPage: async () => {
        const q = firstRead ? [{ said: 'q-same-2', at: 1_790_000_000_000, text: '继续', mine: true }] : [];
        firstRead = false;
        return { events: [{ type: 'user/message', seq: 1, content: [{ type: 'text', text: '继续' }] }], queued: q };
      },
      send: async () => ({ ok: true, data: 'ok' }),
      stop: async () => ({ ok: true, data: 'ok' }),
      recall: async (_said, _sig, _hand, _waits, reqId) => {
        ids2.push(reqId);
        return { ok: false, unsure: true, code: 'recall-unconfirmed', text: '没问到，不知道撤没撤', unavailable: false };
      },
    },
  });
  await svc2b.refresh(true);
  await new Promise((r) => setTimeout(r, 25));
  await svc2b.recall('q-same-2', () => '', () => {});
  assert.equal(ids2.length, 2);
  assert.equal(ids2[0], ids2[1]);
  const notice2 = svc2b.binding.session.getSnapshot().recallNotice;
  assert.ok(notice2?.text.includes('没问到，不知道撤没撤'), `实得：${notice2?.text}`);
  assert.equal(notice2?.text.includes('已经读到了'), false, '绝不能因历史说过「继续」而误判已读');
  assert.equal(notice2?.restoreText, '继续');
  svc2b.dispose();
});

await test('FIRST-182：本人排着但原话缺失时不丢项，照样可撤回，撤回后无原文则不给「放回输入框」', async () => {
  const recalled = [];
  let stillQueued = true;
  const svc = createSeatSessions({
    sessionId: 'seat-182-notext',
    scope: {},
    canRecall: true,
    datasource: {
      readPage: async () => ({
        events: [{ type: 'user/message', seq: 1, content: [{ type: 'text', text: '开头' }] }],
        queued: stillQueued ? [{ said: 'q-missing-text-1', at: 1_790_000_000_000, mine: true }] : [],
      }),
      send: async () => ({ ok: true, data: 'ok' }),
      stop: async () => ({ ok: true, data: 'ok' }),
      recall: async (said) => {
        recalled.push(said);
        stillQueued = false;
        return { ok: true, recalled: true };
      },
    },
  });
  await svc.refresh(true);
  await new Promise((r) => setTimeout(r, 25));
  const snapBefore = svc.binding.session.getSnapshot();
  assert.equal(snapBefore.queuedItems.length, 1, '本人排着但无原话的条目绝不能被整句丢掉');
  assert.equal(snapBefore.queuedItems[0].requestId, 'q-missing-text-1');
  assert.equal(snapBefore.queuedItems[0].mine, true);
  assert.equal(snapBefore.queuedItems[0].text, '');

  let draft = '';
  let wroteDraft = false;
  await svc.recall('q-missing-text-1', () => draft, (t) => { wroteDraft = true; draft = t; });
  assert.deepEqual(recalled, ['q-missing-text-1']);
  const snapAfter = svc.binding.session.getSnapshot();
  assert.equal(snapAfter.queuedItems.length, 0);
  assert.equal(wroteDraft, false, '没有原话时不得把空串写进输入框');
  assert.equal(snapAfter.recallNotice?.text, '撤回了。原来的字和图没留在这个浏览器里，要用就重新写、重新选。');
  assert.equal(snapAfter.recallNotice?.restoreText, undefined, '没有原话时撤回后不给「放回输入框」');
  svc.dispose();
});

await test('窗口关了、没有输入框：撤回一句，原文接进留着的草稿里，写明在哪；没送成的收起来也一样；没留下的字照实写；又能说话了照旧放回输入框', async () => {
  const SHUT = '它在那台上重新打开，这几句才送得进去', ALL = [{ said: 'h-1', text: '孔距都照总图来' }, { said: 'h-2', text: '改完列给我', lost: 'closed' }, { said: 'h-3', text: '先别发出去', lost: 'unsure' }, { said: 'h-4' }, { said: 'h-5', text: '再核一遍' }];
  let queued = ALL.map((q) => ({ at: 1_790_000_000_000, mine: true, ...q })), draft = '写到一半的';
  const svc = createSeatSessions({
    sessionId: 'seat-shut', scope: {}, canRecall: true,
    datasource: {
      readPage: async () => ({ events: [{ type: 'user/message', seq: 1, content: [{ type: 'text', text: '开头' }] }], queued }),
      send: async () => ({ ok: true, data: 'ok' }), stop: async () => ({ ok: true, data: 'ok' }),
      // 说不准送没送到的，那台只收走记号，答的是「不在了」
      recall: async (said) => { const { lost } = queued.find((q) => q.said === said); queued = queued.filter((q) => q.said !== said); return lost === 'unsure' ? { ok: true, recalled: false, why: 'gone' } : { ok: true, recalled: true }; },
    },
  }), now = () => svc.binding.session.getSnapshot(), stands = (shut) => svc.setStanding({ running: false, stopped: true, asked: Date.now(), ...(shut ? { shut } : {}) });
  const take = async (said) => { await svc.recall(said, () => draft, (text) => { draft = text; }); const { recallNotice: n, queuedItems } = now(); return [draft, n.text, n.tone, n.restoreText, queuedItems.length]; }, KEPT = '原文留着：这里又能说话的时候，它就在输入框里。';
  assert.equal(now().shut, null); stands(SHUT); assert.equal(now().shut, SHUT);
  await svc.refresh(true); await new Promise((r) => setTimeout(r, 25)); assert.equal(now().queuedItems.length, 5);
  assert.deepEqual(await take('h-1'), ['写到一半的\n孔距都照总图来', `撤回了。${KEPT}`, 'ok', undefined, 4]);
  assert.deepEqual(await take('h-2'), ['写到一半的\n孔距都照总图来\n改完列给我', `收起了。${KEPT}`, 'ok', undefined, 3]);
  draft = ''; assert.deepEqual(await take('h-3'), ['先别发出去', `收起了。${KEPT}`, 'ok', undefined, 2], '说不准的：那台只收走记号，这里也收起，不说「已经不在排着了」');
  assert.deepEqual(await take('h-4'), ['先别发出去', '撤回了。原来的字和图没留在这个浏览器里，要用就重新写、重新选。', 'ok', undefined, 1]);
  stands(); assert.equal(now().shut, null);
  assert.deepEqual(await take('h-5'), ['先别发出去', '撤回了。', 'ok', '再核一遍', 0], '有输入框的照旧：框里有字就不动它，给「放回输入框」');
  svc.dispose();
});

await test('窗口关了、没有输入框：带图的一句撤回来，字留着，图说明没留下来，不往收不了图的地方放', async () => {
  const file = new File([new Uint8Array(8)], '合成照片.png', { type: 'image/png' }), put = []; let queued = [], draft = '', n = 0;
  const svc = createSeatSessions({
    sessionId: 'seat-shut-image', scope: {}, canRecall: true, canImages: true, resolveDraftImage: () => ({ file, name: file.name, mediaType: file.type }),
    datasource: {
      readPage: async () => ({ events: [{ type: 'user/message', seq: 1, content: [{ type: 'text', text: '开头' }] }], queued, voice: true }),
      uploadImage: async () => ({ ok: true, data: { image: 'a'.repeat(32) } }), stop: async () => ({ ok: true, data: 'ok' }),
      send: async (text) => { const said = `i-${++n}`; queued = [...queued, { said, at: 1_790_000_000_000, mine: true, text }]; return { ok: true, data: 'ok', requestId: said, queued: true }; },
      recall: async (said) => { queued = queued.filter((q) => q.said !== said); return { ok: true, recalled: true }; },
    },
  }), now = () => svc.binding.session.getSnapshot(), KEPT = '原文留着：这里又能说话的时候，它就在输入框里。';
  svc.setStanding({ running: true, stopped: false, asked: Date.now() }); await svc.refresh(true);
  for (const text of ['照这张改', '']) assert.equal((await svc.binding.session.prompt([{ type: 'text', text }, { type: 'file', receiptId: 'r' }], 'queue')).ok, true, text);
  svc.setStanding({ running: false, stopped: true, asked: Date.now(), shut: '它在那台上重新打开，这几句才送得进去' });
  const take = async (said) => { await svc.recall(said, () => draft, (text) => { draft = text; }, (files) => { put.push(files.length); }); return [draft, now().recallNotice.text, now().recallNotice.restoreFiles, put.length]; };
  assert.deepEqual(await take('i-1'), ['照这张改', `撤回了。${KEPT}图没留下来，要用就重新选。`, undefined, 0]);
  assert.deepEqual(await take('i-2'), ['照这张改', '撤回了。图没留下来，要用就重新选。', undefined, 0], '只有图的那句：没有字，就不说原文留着');
  svc.dispose();
});

await test('FIRST-192/195：无 said 行与非本人 said 行照次序列出、计入总数、不露他人原话、不可撤回；0.8.42 老宿主连读三次原文仍在', async () => {
  // 1) 三种混排：窗内有字 + 窗内无字 + 别人无 said + 别人有 said + 本人有 said
  const svcMix = createSeatSessions({
    sessionId: 'seat-192-mix',
    scope: {},
    canRecall: true,
    datasource: {
      readPage: async () => ({
        events: [{ type: 'user/message', seq: 1, content: [{ type: 'text', text: '开头' }] }],
        queued: [
          { at: 1_790_000_001_000, text: '窗口里直接打的' },
          { at: 1_790_000_002_000 },
          { at: 1_790_000_003_000, by: 'other' },
          { said: 'other-said-9', at: 1_790_000_004_000, text: '他人原话绝不展示' },
          { said: 'own-said-1', at: 1_790_000_005_000, text: '本人排在后面', mine: true },
        ],
      }),
      send: async () => ({ ok: true, data: 'ok' }),
      stop: async () => ({ ok: true, data: 'ok' }),
      recall: async () => ({ ok: true, recalled: true }),
    },
  });
  await svcMix.refresh(true);
  await new Promise((r) => setTimeout(r, 25));
  const mix = svcMix.binding.session.getSnapshot().queuedItems;
  assert.equal(mix.length, 5, '三种混排必须全部数进队列，实得 ' + mix.length);
  assert.deepEqual(
    mix.map((x) => ({ requestId: x.requestId, text: x.text, kind: x.kind, mine: x.mine })),
    [
      { requestId: undefined, text: '窗口里直接打的', kind: 'window', mine: false },
      { requestId: undefined, text: '', kind: 'window', mine: false },
      { requestId: undefined, text: '', kind: 'other', mine: false },
      { requestId: 'other-said-9', text: '', kind: 'other', mine: false },
      { requestId: 'own-said-1', text: '本人排在后面', kind: 'owner', mine: true },
    ],
  );
  svcMix.dispose();

  // 2) 0.8.42 老宿主：无 canRecall，queued 只有 text/at/request_id，发出后连读三次都在且原文不丢
  let sentId = '';
  const svc0842 = createSeatSessions({
    sessionId: 'seat-195-0842',
    scope: {},
    canRecall: false,
    datasource: {
      readPage: async () => {
        const parsed = pageOf({
          events: [{ type: 'user/message', seq: 1, content: [{ type: 'text', text: '开头' }] }],
          queued: sentId ? [{ text: '0.8.42实样排一句', at: 1_790_000_010_000, request_id: sentId, mine: true }] : [],
        });
        assert.equal(parsed.ok, true);
        return parsed.data;
      },
      send: async (_text, _how, _sig, _hand, _asks, rid) => {
        sentId = rid;
        return { ok: true, data: '已加入队列。', queued: true, requestId: rid };
      },
      stop: async () => ({ ok: true, data: 'ok' }),
    },
  });
  await svc0842.refresh(true);
  await svc0842.binding.session.prompt([{ type: 'text', text: '0.8.42实样排一句' }], 'queue');
  for (let i = 0; i < 3; i++) {
    await svc0842.refresh(true);
    await new Promise((r) => setTimeout(r, 25));
    const snap = svc0842.binding.session.getSnapshot();
    assert.equal(snap.canRecall, false);
    assert.equal(snap.queuedItems.length, 1, `0.8.42 第 ${i + 1} 次读页后排队句不应消失`);
    assert.equal(snap.queuedItems[0].text, '0.8.42实样排一句');
    assert.equal(snap.queuedItems[0].mine, true);
  }
  svc0842.dispose();
});

await test('0.8.44 queued[].from：服务端白名单截断 80 字且多带字段出不来、前端 pageOf/queuedFromLabel/buildQueuedItems 完整支持', async () => {
  const longName = '巡检'.repeat(50); // 100 字
  const cleaned = unnumberedQueuedOf({
    text: '请复核这批单号',
    at: 1_790_000_030_000,
    cut: true,
    lost: 'busy',
    by: 'other',
    from: { kind: 'a2a', name: longName, extraFrom: 'nope' },
    extraTop: 'should-not-leak',
    mine: true,
    token: 'secret',
  });
  assert.deepEqual(cleaned, {
    text: '请复核这批单号',
    at: 1_790_000_030_000,
    cut: true,
    lost: 'busy',
    by: 'other',
    from: { kind: 'a2a', name: '巡检'.repeat(40) },
  });
  assert.equal([...cleaned.from.name].length, 80);

  // sessionPage 保留无 said 行的 from，拒绝非法 kind，对有 said 行不带 from
  const sp = sessionPage({
    events: [],
    queued: [
      { text: '定时任务内容', at: 1_790_000_031_000, cut: true, from: { kind: 'schedule', extra: 1 }, leak: 'x' },
      { text: '对账来件', at: 1_790_000_032_000, from: { kind: 'a2a', name: longName } },
      { text: '非法来源', at: 1_790_000_033_000, from: { kind: 'bad kind!' } },
      { said: 'own-9', at: 1_790_000_034_000, from: { kind: 'a2a', name: '伪造' } },
    ],
  }, {}, { steps: true });
  assert.equal(sp.ok, true);
  assert.deepEqual(sp.queued, [
    { at: 1_790_000_031_000, text: '定时任务内容', cut: true, from: { kind: 'schedule' } },
    { at: 1_790_000_032_000, text: '对账来件', from: { kind: 'a2a', name: '巡检'.repeat(40) } },
    { at: 1_790_000_033_000, text: '非法来源' },
    { said: 'own-9', at: 1_790_000_034_000 },
  ]);

  // pageOf 透传 from 与 cut
  const parsed = pageOf({
    events: [],
    queued: [
      { text: '定时任务内容', at: 1_790_000_031_000, cut: true, from: { kind: 'schedule' } },
      { text: '对账来件', at: 1_790_000_032_000, from: { kind: 'a2a', name: '对账席' } },
    ],
  });
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.data.queued, [
    { at: 1_790_000_031_000, text: '定时任务内容', cut: true, from: { kind: 'schedule' } },
    { at: 1_790_000_032_000, text: '对账来件', from: { kind: 'a2a', name: '对账席' } },
  ]);

  // queuedFromLabel 覆盖全部 6 种 + 没名字 + 未知 kind
  assert.deepEqual([
    queuedFromLabel({ kind: 'schedule' }),
    queuedFromLabel({ kind: 'schedule', name: '早会' }),
    queuedFromLabel({ kind: 'goal' }),
    queuedFromLabel({ kind: 'deputy', name: '总调度' }),
    queuedFromLabel({ kind: 'deputy' }),
    queuedFromLabel({ kind: 'agent', name: '运维席' }),
    queuedFromLabel({ kind: 'agent' }),
    queuedFromLabel({ kind: 'a2a', name: '对账席' }),
    queuedFromLabel({ kind: 'a2a' }),
    queuedFromLabel({ kind: 'plugin', name: '工单插件' }),
    queuedFromLabel({ kind: 'plugin' }),
    queuedFromLabel({ kind: 'unknown-future', name: '神秘来源' }),
  ], [
    '定时提醒',
    '定时提醒',
    '目标的下一轮',
    '总调度替你说的',
    '代办替你说的',
    '运维席发来的',
    '智能体发来的',
    '对账席发来的',
    '别的会话发来的',
    '工单插件发来的',
    '插件发来的',
    '别人发来的',
  ]);

  // buildQueuedItems 保留 from、cut，全部数进清单，非属主不给 mine 与 requestId
  const svcFrom = createSeatSessions({
    sessionId: 'seat-0844-from',
    scope: {},
    canRecall: true,
    datasource: {
      readPage: async () => ({
        events: [{ type: 'user/message', seq: 1, content: [{ type: 'text', text: '开头' }] }],
        queued: [
          { at: 1_790_000_031_000, text: '每小时核对一次库存', from: { kind: 'schedule' } },
          { at: 1_790_000_032_000, text: '请复核这批单号', cut: true, from: { kind: 'a2a', name: '对账席' } },
          { said: 'own-0844-1', at: 1_790_000_033_000, text: '属主自己排的一句', mine: true },
        ],
      }),
      send: async () => ({ ok: true, data: 'ok' }),
      stop: async () => ({ ok: true, data: 'ok' }),
      recall: async () => ({ ok: true, recalled: true }),
    },
  });
  await svcFrom.refresh(true);
  await new Promise((r) => setTimeout(r, 25));
  const items = svcFrom.binding.session.getSnapshot().queuedItems;
  assert.equal(items.length, 3);
  assert.deepEqual(
    items.map(({ requestId, text, cut, from, kind, mine }) => ({ requestId, text, cut, from, kind, mine })),
    [
      { requestId: undefined, text: '每小时核对一次库存', cut: undefined, from: { kind: 'schedule' }, kind: 'other', mine: false },
      { requestId: undefined, text: '请复核这批单号', cut: true, from: { kind: 'a2a', name: '对账席' }, kind: 'other', mine: false },
      { requestId: 'own-0844-1', text: '属主自己排的一句', cut: undefined, from: undefined, kind: 'owner', mine: true },
    ],
  );
  svcFrom.dispose();
});

/** 一个空着的窗口：queued 照给的列着，送和撤照安排好的答 */
function restingWindow(rows, { deliver = [], send } = {}) {
  let queued = rows.map((q) => ({ at: 1_790_000_000_000, mine: true, ...q })), draft = '';
  const given = [], svc = createSeatSessions({
    sessionId: 'window-' + rows[0]?.said, scope: {}, canRecall: true,
    datasource: {
      readPage: async () => ({ events: [{ type: 'user/message', seq: 1, content: [{ type: 'text', text: '开头' }] }], queued }),
      send: send ?? (async () => ({ ok: true, data: 'ok' })), stop: async () => ({ ok: true, data: 'ok' }),
      recall: async (said) => { queued = queued.filter((q) => q.said !== said); return { ok: true, recalled: true }; },
      deliver: async (said, _signal, hand) => {
        given.push([said, hand.own, now().againId]);
        const got = deliver.shift();
        if (got.put && got.put !== 'kept') queued = queued.filter((q) => q.said !== said);
        return got.put ? { ok: true, data: got } : { ok: false, text: got.text, unavailable: false };
      },
    },
  });
  const now = () => svc.binding.session.getSnapshot(), stands = (more) => svc.setStanding({ running: false, stopped: true, asked: Date.now(), typed: true, sends: true, ...more });
  return {
    svc, now, given, stands, list: () => now().queuedItems.map((x) => [x.requestId, x.kept, x.why]), draft: () => draft,
    read: async () => { await svc.refresh(true); await new Promise((r) => setTimeout(r, 25)); },
    drop: (said) => svc.recall(said, () => draft, (text) => { draft = text; }),
  };
}

await test('那台这一回没报排着的：上一回那份不留着。看到了的收起来，还没看到的照自己记的列着；别人的、窗口里打的跟着没有了', async () => {
  const user = (seq, text) => ({ type: 'user/message', seq, content: [{ type: 'text', text }] }), row = (said, text, more) => ({ said, text, at: 1_790_000_000_000, mine: true, ...more });
  const first = [user(1, '开头')], one = [...first, user(2, '第 11 张先核。')], both = [...one, user(3, '第 12 张也核。')], held = [row('a', '第 11 张先核。'), row('b', '第 12 张也核。')];
  for (const recalls of [true, false]) {
    let page;
    const svc = createSeatSessions({ sessionId: `gone-${recalls}`, scope: {}, canRecall: recalls, datasource: { readPage: async ({ after }) => ({ ...page, events: page.events.filter((e) => after === undefined || e.seq > after) }), send: async () => ({ ok: true, data: 'ok' }), stop: async () => ({ ok: true, data: 'ok' }) } });
    svc.setStanding({ running: true, stopped: false, asked: Date.now(), typed: true });
    // 市场自己画的那份，和没有撤回的旧程序交给上游画的那份，合起来就是他看到的
    const list = async (next) => { page = next; await svc.refresh(true); await new Promise((r) => setTimeout(r, 25)); const { queuedItems, pendingSubmissions } = svc.binding.session.getSnapshot(); return [...queuedItems.map((x) => x.requestId ?? x.kind), ...pendingSubmissions.map((x) => x.requestId)]; };
    assert.deepEqual(await list({ events: first, queued: [...held, { at: 1_790_000_000_500, by: 'other' }, { said: 'z', at: 1_790_000_000_600 }] }), ['a', 'b', 'other', 'z']);
    assert.deepEqual(await list({ events: one }), ['b'], '还没看到的那一句不能跟着没了');
    assert.deepEqual(await list({ events: both }), []);
    // 市场正送着的那一眼添上去的，下一回没有了就是没有了
    assert.deepEqual(await list({ events: both, queued: [row('a', '第 11 张先核。', { going: true })] }), ['a']);
    assert.deepEqual(await list({ events: both }), []);
    svc.dispose();
  }
});

await test('窗口空着，没自动送的那几句：写着为什么；点「还要」只报编号、算他亲手点的；进去了就没有了，没进去的写接下来怎样；连点两下只送一次', async () => {
  const w = restingWindow([{ said: 'k-1', text: '孔距都照总图来', kept: 'old' }, { said: 'k-2', text: '改完列给我', kept: 'browser' }, { said: 'k-3', text: '再核一遍', why: 'draft' }],
    { deliver: [{ put: 'in' }, { put: 'kept', why: 'silent' }, { text: '没有再等，这句还排着。' }, { put: 'back' }] });
  w.stands(); await w.read();
  assert.deepEqual([w.now().sends, w.list()], [true, [['k-1', 'old', undefined], ['k-2', 'browser', undefined], ['k-3', undefined, 'draft']]]);
  await Promise.all([w.svc.again('k-1'), w.svc.again('k-1'), w.svc.again('k-2')]);
  await new Promise((r) => setTimeout(r, 25));
  assert.deepEqual([w.given, w.now().recallNotice, w.now().againId, w.list().map((x) => x[0])], [[['k-1', true, 'k-1']], null, null, ['k-2', 'k-3']]);
  for (const text of ['那台这会儿没应答，过一会儿再送。', '没有再等，这句还排着。', '它又忙起来了，这一轮完了就送进去。']) { await w.svc.again('k-2'); assert.deepEqual(w.now().recallNotice, { text, tone: 'warn' }); }
  await w.svc.again('不在单子上'); assert.equal(w.given.length, 4);
  w.svc.dispose(); await w.svc.again('k-3'); assert.equal(w.given.length, 4, '窗口关了就不再送');
});

await test('窗口空着，没自动送的那一句点「不要了」：字不进输入框，点错了拿得回来；带图的、它又忙起来以后撤的，照旧放回输入框', async () => {
  const w = restingWindow([{ said: 'd-1', text: '孔距都照总图来', kept: 'stopped' }, { said: 'd-2', text: '改完列给我', kept: 'images' }, { said: 'd-3', text: '再核一遍', kept: 'old' }]);
  w.stands(); await w.read();
  await w.drop('d-1'); assert.deepEqual([w.draft(), w.now().recallNotice], ['', { text: '不送了。', tone: 'ok', restoreText: '孔距都照总图来' }]);
  await w.drop('d-2'); assert.deepEqual([w.draft(), w.now().recallNotice.text], ['改完列给我', '撤回了，原文已放回输入框。']);
  w.svc.dispose();
  const v = restingWindow([{ said: 'd-3', text: '再核一遍', kept: 'old' }]);
  v.stands({ running: true, stopped: false, sends: undefined }); await v.read(); assert.equal(v.now().sends, false);
  await v.drop('d-3'); assert.deepEqual([v.draft(), v.now().recallNotice.text], ['再核一遍', '撤回了，原文已放回输入框。']);
  v.svc.dispose();
});

await test('它在忙时说的一句写着「这一轮完了就看到」；一空下来，那一行收掉。空着、前面还有话的，不写它在忙。停下以后也不说「你再说一句」，别的会话、撤不回来的窗口照旧说', async () => {
  const BUSY = '送到了。它在忙，手上这一轮完了就看到。', send = async (_text, _mode, _signal, _hand, _waits, requestId) => ({ ok: true, data: BUSY, queued: true, requestId });
  const w = restingWindow([], { send }), say = (s, text) => s.svc.binding.session.prompt([{ type: 'text', text }], 'queue');
  w.stands({ running: true, stopped: false, sends: undefined }); await w.read(); await say(w, '孔距都照总图来');
  assert.equal(w.now().receipt, BUSY);
  w.stands({ running: true, stopped: false, sends: undefined }); assert.equal(w.now().receipt, BUSY);
  w.stands(); assert.equal(w.now().receipt, null);
  await say(w, '改完列给我'); assert.equal(w.now().receipt, null);
  w.svc.dispose();
  // 撤不回排着的话的旧程序，市场替他送不了：窗口也照旧说
  for (const [typed, recalls, parked] of [[true, true, 0], [undefined, true, 1], [true, false, 1]]) {
    const v = restingWindow([{ said: 'p-1', text: '再核一遍' }]); v.svc.setRecall(recalls);
    v.stands({ typed, sends: undefined }); await v.read(); await v.svc.binding.session.cancel(); assert.equal(v.now().parked, parked);
    v.svc.dispose();
  }
});

console.log(`session-recall-unit: ${passed} passed / 0 failed`);
