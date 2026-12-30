#!/usr/bin/env node
// ci-suite: identity
/**
 * 会话页发图服务端与对抗组回归（隔离实例 + 真 SQLite + 两个假节点 0.8.45 / 0.8.42）：
 * - 只看节点报的 can.image，不按家名写死（DSH、Pi Web、Codex 全按节点报的走）；
 * - POST /api/node-sessions/images：只认属主本人 + 同源 + Origin；服务端看文件头（PNG/JPEG/WebP），不信文件名与 Content-Type，超 5 MB 413、空体 400、伪装图 400；
 * - POST /api/node-sessions/messages：支持带图（1～4 张）与只发图（空 text），插话/排着/撤回照常，图不落市场库与 stdout 日志；
 * - 对抗组：未登录、管理口令、本机命令行、普通员工、系统管理员、跨站 Sec-Fetch-Site/Origin、缺 Origin、缺 own、第二位属主未配个人委托、对外断开——一律拒绝且节点 0 请求；
 * - 传图后节点拒绝（如 Codex 409 no-images「Codex 收不了图」）原样带回页面。
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { SESSIONS } from './identity-fake-provider.mjs';
import { fakeDshNode } from './lib/fake-dsh-node.mjs';
import { ADMIN, LOCAL, nodeMarket } from './lib/node-market.mjs';
import { startWithEnvironmentRetry } from './lib/self-probe-env.mjs';

const OWNER = SESSIONS.admin;
const OWNER_B = SESSIONS.beta;
const EMP = SESSIONS.alpha;
const SCOPE = ['session.list', 'session.read', 'session.prompt', 'session.stop'];
const VOICE = ['session.owner-voice'];
const DSH_IMG = 'session-11223344-5566-7788-9900-aabbccddeeff';
const DSH_NO_IMG = 'session-22334455-5566-7788-9900-aabbccddeeff';
const PI_WEB = 'pi-web:019b67d2-1071-70a6-b254-0123456789ab';
const CODEX = 'codex:019b67d2-1071-70a6-b254-0123456789cd';

// 带唯一哨兵文字块的合法 16x16 PNG，用于断言图片字节绝不进市场数据库或 stdout 日志
const SENTINEL = 'WM_IMG_SENTINEL_NEVER_LOG_982341';
const BASE_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAF0lEQVR4nGP4z8BAEiJN9aiGUQ1DSgMAkPn/Afnh+ngAAAAASUVORK5CYII=', 'base64');
const PNG = Buffer.concat([BASE_PNG, Buffer.from(SENTINEL, 'utf8')]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const WEBP = Buffer.from([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20]);

function makeNode(name, version, sessionList) {
  const uploaded = new Map();
  const queue = new Map();
  const node = fakeDshNode(name, [SCOPE, VOICE], {
    '/__dsh_a2a/user/sessions': async () => [200, {
      ok: true, count: sessionList.length, truncated: false, sessions: sessionList,
      machine: { id: 'node-' + name, name: '合成节点' + name },
    }],
    '/__dsh_a2a/user/session': async ({ query }) => [200, {
      ok: true, id: query.id, format: 'events', events: [], now: { state: 'working' },
      queued: queue.get(query.id) ?? [],
    }],
    '/__dsh_a2a/user/session/image': async ({ query, rawBody, by, headers }) => {
      if (by !== 1) return [403, { ok: false, code: 'owner-voice-required', error: 'owner voice required' }];
      if (query.id === CODEX) return [409, { ok: false, code: 'no-images', error: 'Codex 收不了图' }];
      if (query.id === DSH_NO_IMG) return [409, { ok: false, code: 'no-images', error: 'this host does not accept images on its sessions' }];
      const id = createHash('sha256').update(rawBody).digest('hex').slice(0, 32);
      uploaded.set(id, { bytes: rawBody.length, contentType: headers['content-type'] });
      return [200, { ok: true, image: id, bytes: rawBody.length }];
    },
    '/__dsh_a2a/user/session/prompt': async ({ body, by }) => {
      if (body.images && (by !== 1 || body.speaker?.kind !== 'owner')) {
        return [403, { ok: false, code: 'owner-voice-required', error: 'owner voice required' }];
      }
      if (body.id === CODEX && body.images) return [409, { ok: false, code: 'no-images', error: 'Codex 收不了图' }];
      if (body.mode === 'trigger') return [409, { ok: false, code: 'busy', error: 'busy' }];
      const delivered = body.mode === 'steer' ? 'steered' : 'queued';
      if (delivered === 'queued') {
        const list = queue.get(body.id) ?? [];
        list.push({ said: body.request_id, at: Date.now() });
        queue.set(body.id, list);
      }
      return [200, { ok: true, id: body.id, ...(body.speaker ? { speaker: body.speaker } : {}), delivered, ...(delivered === 'queued' ? { until: 'turn' } : {}), request_id: body.request_id }];
    },
    '/__dsh_a2a/user/session/recall': async ({ body, by }) => {
      if (by !== 1 || body.speaker?.kind !== 'owner') return [403, { ok: false, code: 'owner-voice-required', error: 'owner voice required' }];
      const list = queue.get(body.id) ?? [];
      const idx = list.findIndex((x) => x.said === body.said);
      if (idx >= 0) { list.splice(idx, 1); return [200, { ok: true, id: body.id, recalled: true }]; }
      return [200, { ok: true, id: body.id, recalled: false, why: 'gone' }];
    },
  });
  node.version = version;
  return Object.assign(node, { uploaded, queue });
}

const nNew = makeNode('next', '0.8.45', [
  { id: DSH_IMG, name: 'DSH 支图', harness: 'dsh', state: 'working', can: ['read', 'say', 'image', 'stop', 'recall'], mtimeMs: 1_790_000_000_000 },
  { id: DSH_NO_IMG, name: 'DSH 不支图', harness: 'dsh', state: 'idle', can: ['read', 'say', 'stop'], mtimeMs: 1_790_000_000_000 },
  { id: PI_WEB, name: 'Pi Web 支图', harness: 'pi-web', delivery: 'native', machine: { id: 'm-1', name: '合成 Mac', seenAt: '2026-12-30T01:00:00Z' }, state: 'working', can: ['read', 'say', 'image', 'steer', 'queue', 'stop', 'recall'], mtimeMs: 1_790_000_000_000 },
  { id: CODEX, name: 'Codex 不支图', harness: 'codex', delivery: 'native', machine: { id: 'm-1', name: '合成 Mac', seenAt: '2026-12-30T01:00:00Z' }, state: 'idle', can: ['read', 'say', 'steer', 'queue', 'stop', 'recall'], mtimeMs: 1_790_000_000_000 },
]);
const n0842 = makeNode('v0842', '0.8.42', [
  { id: DSH_IMG, name: '0.8.42 DSH 支图', harness: 'dsh', state: 'idle', can: ['read', 'say', 'image', 'stop'], mtimeMs: 1_790_000_000_000 },
  { id: PI_WEB, name: '0.8.42 Pi Web 不支图', harness: 'pi-web', delivery: 'native', machine: { id: 'm-2', name: '合成 Win', seenAt: '2026-12-30T01:00:00Z' }, state: 'idle', can: ['read', 'say', 'steer', 'queue', 'stop'], mtimeMs: 1_790_000_000_000 },
]);

const pNew = 'peer_11111111', p0842 = 'peer_08420842';
const addr = (s) => `http://127.0.0.1:${s.address().port}`;
const market = nodeMarket('session-images', () => [
  [pNew, addr(nNew.server), 'active', nNew],
  [p0842, addr(n0842.server), 'active', n0842],
]);

let ok = 0;
const check = (name, cond, detail = '') => {
  if (!cond) { console.error('  ✗', name, detail); process.exitCode = 1; throw new Error(`FAIL: ${name}`); }
  ok++;
  console.log('  ✓', name);
};

try {
  for (const n of [nNew, n0842]) { n.server.listen(0, '127.0.0.1'); await once(n.server, 'listening'); }
  const srv = await startWithEnvironmentRetry(() => market.start('on', 'on'));

  const upload = async (query, data, opts = {}) => {
    const qs = new URLSearchParams(query).toString();
    return srv.call('POST', `/api/node-sessions/images?${qs}`, { body: data, ...opts });
  };
  const pairNode = async (peerId) => {
    for (const use of ['sessions', 'voice']) {
      const s = await srv.call('POST', '/api/node-sessions/pair', { viewer: OWNER, body: { node: peerId, use, action: 'start' } });
      assert.equal(s.status, 200, `pair start ${use}: ${s.text}`);
      const p = await srv.call('POST', '/api/node-sessions/pair', { viewer: OWNER, body: { node: peerId, use, action: 'poll', handle: s.json.handle } });
      assert.equal(p.status, 200, `pair poll ${use}: ${p.text}`);
      assert.equal(p.json.state, 'approved');
    }
  };
  await pairNode(pNew);
  await pairNode(p0842);

  // 1. 能力严格按节点报的 can.image 透传，不按家名写死（0.8.45 与 0.8.42 各照各自报的走）
  const listNew = await srv.call('GET', `/api/node-sessions?node=${pNew}`, { viewer: OWNER });
  assert.equal(listNew.status, 200);
  const byIdNew = Object.fromEntries(listNew.json.sessions.map((s) => [s.id, s]));
  check('0.8.45 节点：DSH_IMG 与 Pi Web 透传 can.image', byIdNew[DSH_IMG].can.includes('image') && byIdNew[PI_WEB].can.includes('image'), byIdNew);
  check('0.8.45 节点：DSH_NO_IMG 与 Codex 不含 can.image（绝不按家名写死）', !byIdNew[DSH_NO_IMG].can.includes('image') && !byIdNew[CODEX].can.includes('image'), byIdNew);

  const list0842 = await srv.call('GET', `/api/node-sessions?node=${p0842}`, { viewer: OWNER });
  const byId42 = Object.fromEntries(list0842.json.sessions.map((s) => [s.id, s]));
  check('0.8.42 节点：DSH 报了 image 就透传，Pi Web 没报就不给 image', byId42[DSH_IMG].can.includes('image') && !byId42[PI_WEB].can.includes('image'), byId42);

  // 2. 对抗组：未登录、管理口令、CLI、普通员工、系统管理员、跨站、缺 Origin、缺 own、第二属主——一律拒绝且节点 0 请求
  const beforeAdv = nNew.requests.length;
  const baseQ = { node: pNew, session: DSH_IMG, request_id: 'adv-1' };

  const rAnon = await upload(baseQ, PNG, { headers: { 'content-type': 'image/png' } });
  check('对抗·未登录传图拒 403（写请求总门即拦截）', rAnon.status === 403, rAnon);

  const rAdminTok = await upload(baseQ, PNG, { headers: { 'x-admin-token': ADMIN, 'content-type': 'image/png' } });
  check('对抗·仅管理口令传图拒 401', rAdminTok.status === 401, rAdminTok);

  const rCli = await upload(baseQ, PNG, { headers: { ...LOCAL, 'content-type': 'image/png' } });
  check('对抗·本机命令行传图拒 401', rCli.status === 401, rCli);

  const rEmp = await upload(baseQ, PNG, { viewer: EMP, headers: { 'content-type': 'image/png' } });
  check('对抗·普通员工传图拒 403', rEmp.status === 403, rEmp);

  // 给 alpha 授系统管理员（role id 为 admin，仍不是属主）
  const { id: sysGrantId } = (await srv.cli('POST', '/api/grants', { principal: 'user:alpha', role: 'admin', scope: '*', reason: '合成系统管理员' })).json.grant;
  await srv.cli('POST', `/api/grants/${sysGrantId}/submit`);
  await srv.cli('POST', `/api/grants/${sysGrantId}/approve`);
  const rSysAdmin = await upload(baseQ, PNG, { viewer: EMP, headers: { 'content-type': 'image/png' } });
  check('对抗·非属主系统管理员传图拒 403', rSysAdmin.status === 403, rSysAdmin);

  const rCrossSite = await upload(baseQ, PNG, { viewer: OWNER, headers: { 'sec-fetch-site': 'cross-site', 'content-type': 'image/png' } });
  check('对抗·跨站 Sec-Fetch-Site 传图拒 403', rCrossSite.status === 403, rCrossSite);

  const rForeignOrigin = await upload(baseQ, PNG, { viewer: OWNER, headers: { origin: 'https://evil.invalid', 'content-type': 'image/png' } });
  check('对抗·跨站 Origin 传图拒 403', rForeignOrigin.status === 403, rForeignOrigin);

  const rNoOrigin = await upload(baseQ, PNG, { viewer: OWNER, headers: { origin: null, 'content-type': 'image/png' } });
  check('对抗·缺 Origin（非网页请求）传图拒 403', rNoOrigin.status === 403 && rNoOrigin.json?.code === 'owner_voice_page_required', rNoOrigin);

  // 3. 服务端校验文件头与大小（不信文件名/Content-Type，节点 0 请求）
  const rEmpty = await upload(baseQ, Buffer.alloc(0), { viewer: OWNER, headers: { 'content-type': 'image/png' } });
  check('服务端校验·空图片拒 400', rEmpty.status === 400 && rEmpty.json?.code === 'image_empty', rEmpty);

  const rSpoof = await upload(baseQ, Buffer.from('<svg><script>alert(1)</script></svg>'), { viewer: OWNER, headers: { 'content-type': 'image/png' } });
  check('服务端校验·伪装 Content-Type: image/png 的 SVG 拒 400', rSpoof.status === 400 && rSpoof.json?.code === 'image_type_invalid', rSpoof);

  const rGif = await upload(baseQ, Buffer.from('GIF89a\x01\x00\x01\x00', 'binary'), { viewer: OWNER, headers: { 'content-type': 'image/png' } });
  check('服务端校验·不支持的 GIF 文件头拒 400', rGif.status === 400 && rGif.json?.code === 'image_type_invalid', rGif);

  const over = Buffer.alloc(5 * 1024 * 1024 + 1);
  PNG.copy(over, 0);
  const rOver = await upload(baseQ, over, { viewer: OWNER, headers: { 'content-type': 'image/png' } });
  check('服务端校验·超 5 MB 拒 413', rOver.status === 413 && rOver.json?.code === 'image_too_large', rOver);

  // 带图发话缺 own / 超过 4 张 / 错图号 / 带 draft：一律拒且节点 0 请求
  const fakeId = 'a'.repeat(32);
  const rNoOwn = await srv.call('POST', '/api/node-sessions/messages', { viewer: OWNER, body: { node: pNew, session: DSH_IMG, action: 'steer', text: '', images: [fakeId], request_id: 'no-own-1' } });
  check('对抗·带图发话缺 own 拒 403', rNoOwn.status === 403 && rNoOwn.json?.code === 'owner_voice_by_hand', rNoOwn);

  const rFive = await srv.call('POST', '/api/node-sessions/messages', { viewer: OWNER, body: { node: pNew, session: DSH_IMG, action: 'steer', text: '', images: [fakeId, fakeId, fakeId, fakeId, fakeId], own: true, request_id: 'five-1' } });
  check('服务端校验·5 张图拒 400', rFive.status === 400 && rFive.json?.code === 'node_session_images_invalid', rFive);

  const rBadHex = await srv.call('POST', '/api/node-sessions/messages', { viewer: OWNER, body: { node: pNew, session: DSH_IMG, action: 'steer', text: '', images: ['not-hex'], own: true, request_id: 'bad-hex-1' } });
  check('服务端校验·非法图号拒 400', rBadHex.status === 400 && rBadHex.json?.code === 'node_session_images_invalid', rBadHex);

  const rDraftImg = await srv.call('POST', '/api/node-sessions/messages', { viewer: OWNER, body: { node: pNew, session: DSH_IMG, action: 'steer', text: 'hi', images: [fakeId], draft: 'draft_' + 'a'.repeat(24), own: true, request_id: 'draft-img-1' } });
  check('服务端校验·草稿带图拒 400', rDraftImg.status === 400 && rDraftImg.json?.code === 'node_session_images_invalid', rDraftImg);

  check('以上所有对抗与非法请求：节点 0 请求到达', nNew.requests.length === beforeAdv, { before: beforeAdv, after: nNew.requests.length });

  // 4. 第二位属主不能冒用第一位属主的 owner-voice 委托传图
  const revokeB = await srv.makeOwner('user:beta');
  const beforeB = nNew.requests.length;
  const rOwnerB = await upload(baseQ, PNG, { viewer: OWNER_B, headers: { 'content-type': 'image/png' } });
  check('对抗·第二位属主未配个人委托不能借第一位委托传图', rOwnerB.status === 409 && rOwnerB.json?.code === 'owner_voice_refused' && nNew.requests.length === beforeB, rOwnerB);
  await revokeB();

  // 5. 正常上传 PNG / JPEG / WebP（即使请求头故意错写 octet-stream，转给节点时按文件头纠正 MIME）
  const upPng = await upload({ node: pNew, session: DSH_IMG, request_id: 'up-png' }, PNG, { viewer: OWNER, headers: { 'content-type': 'application/octet-stream' } });
  check('属主上传 PNG 成功（按文件头纠正为 image/png）', upPng.status === 200 && upPng.json?.ok === true && upPng.json.type === 'image/png' && nNew.uploaded.get(upPng.json.image)?.contentType === 'image/png', upPng);

  const upJpg = await upload({ node: pNew, session: DSH_IMG, request_id: 'up-jpg' }, JPEG, { viewer: OWNER, headers: { 'content-type': 'image/png' } });
  check('属主上传 JPEG 成功（忽略伪头按文件头转 image/jpeg）', upJpg.status === 200 && upJpg.json?.type === 'image/jpeg' && nNew.uploaded.get(upJpg.json.image)?.contentType === 'image/jpeg', upJpg);

  const upWebp = await upload({ node: pNew, session: PI_WEB, request_id: 'up-webp' }, WEBP, { viewer: OWNER, headers: { 'content-type': 'application/octet-stream' } });
  check('属主上传 WebP 给 Pi Web 成功', upWebp.status === 200 && upWebp.json?.type === 'image/webp' && nNew.uploaded.get(upWebp.json.image)?.contentType === 'image/webp', upWebp);

  // 6. 发图 + 字（steer）、只发图（queue + 空 text）、排着后撤回（recall）
  const mSteer = await srv.call('POST', '/api/node-sessions/messages', {
    viewer: OWNER,
    body: { node: pNew, session: DSH_IMG, action: 'steer', text: '看看这两张图', images: [upPng.json.image, upJpg.json.image], own: true, request_id: 'send-img-steer' },
  });
  check('文+图 steer 发送成功并带出 images 数组', mSteer.status === 200 && mSteer.json?.ok === true && nNew.requests.some((r) => r.path === '/__dsh_a2a/user/session/prompt' && r.body?.request_id === 'send-img-steer' && r.body?.images?.length === 2), mSteer);

  const mImgOnly = await srv.call('POST', '/api/node-sessions/messages', {
    viewer: OWNER,
    body: { node: pNew, session: PI_WEB, action: 'queue', text: '', images: [upWebp.json.image], own: true, request_id: 'send-img-only-q' },
  });
  check('只发图（空文本）queue 给 Pi Web 成功', mImgOnly.status === 200 && mImgOnly.json?.ok === true && mImgOnly.json?.delivered === 'queued', mImgOnly);

  const pagePi = await srv.call('GET', `/api/node-sessions/messages?node=${pNew}&session=${encodeURIComponent(PI_WEB)}`, { viewer: OWNER });
  check('只发图排着时读页归属 mine: true', pagePi.status === 200 && pagePi.json?.queued?.some((q) => q.said === 'send-img-only-q' && q.mine === true), pagePi.json?.queued);

  const rec = await srv.call('POST', '/api/node-sessions/messages', {
    viewer: OWNER,
    body: { node: pNew, session: PI_WEB, action: 'recall', said: 'send-img-only-q', own: true, request_id: 'rec-img-only-1' },
  });
  check('只发图排队消息撤回成功', rec.status === 200 && rec.json?.recalled === true, rec);

  // 7. Codex 传图和带图发话均原样返回 409 no-images「Codex 收不了图」
  const upCodex = await upload({ node: pNew, session: CODEX, request_id: 'up-cx' }, PNG, { viewer: OWNER, headers: { 'content-type': 'image/png' } });
  check('Codex 传图原样返回「Codex 收不了图」', upCodex.status === 409 && upCodex.json?.code === 'no-images' && upCodex.json?.error === 'Codex 收不了图', upCodex);

  const promptsBeforeCodex = nNew.requests.filter((r) => r.path === '/__dsh_a2a/user/session/prompt').length;
  const sendCodex = await srv.call('POST', '/api/node-sessions/messages', {
    viewer: OWNER,
    body: { node: pNew, session: CODEX, action: 'steer', text: '', images: [upPng.json.image], own: true, request_id: 'send-cx-img' },
  });
  const promptsAfterCodex = nNew.requests.filter((r) => r.path === '/__dsh_a2a/user/session/prompt').length;
  check('清单未报 image 的窗口会话（Codex）带图发话：市场自拒 409 no-images 且 0 次 prompt 转到节点', sendCodex.status === 409 && sendCodex.json?.code === 'no-images' && promptsAfterCodex === promptsBeforeCodex, { sendCodex, promptsBeforeCodex, promptsAfterCodex });

  // 0.8.42 节点上未报 image 的 Pi Web 窗口会话带图发话：市场同样自行拒 409 no-images，一次都不转到节点 prompt
  const promptsBefore42 = n0842.requests.filter((r) => r.path === '/__dsh_a2a/user/session/prompt').length;
  const sendPi42 = await srv.call('POST', '/api/node-sessions/messages', {
    viewer: OWNER,
    body: { node: p0842, session: PI_WEB, action: 'steer', text: '', images: [upPng.json.image], own: true, request_id: 'send-pi42-img' },
  });
  const promptsAfter42 = n0842.requests.filter((r) => r.path === '/__dsh_a2a/user/session/prompt').length;
  check('0.8.42 未报 image 的 Pi Web 窗口会话带图发话：市场自拒 409 no-images 且 0 次 prompt 转到节点', sendPi42.status === 409 && sendPi42.json?.code === 'no-images' && promptsAfter42 === promptsBefore42, { sendPi42, promptsBefore42, promptsAfter42 });

  // 8. 隐私与零落库：图字节与哨兵绝不进 SQLite，也绝不进服务端 stdout/stderr 日志
  const rows = srv.db.prepare('SELECT request_id, text FROM session_owner_says').all();
  const dump = JSON.stringify(rows);
  check('图片字节与哨兵零落市场数据库', !dump.includes(SENTINEL) && !dump.includes(upPng.json.image), dump);
  check('图片字节与哨兵零进服务端日志', !srv.log.includes(SENTINEL) && !srv.log.includes(upPng.json.image), srv.log.slice(0, 300));

  // 9. 对外断开（WM_OUTBOUND=off）：传图拒且节点 0 请求
  const srvOff = await startWithEnvironmentRetry(() => market.start('off', 'off'));
  const beforeOff = nNew.requests.length;
  const rOff = await srvOff.call('POST', `/api/node-sessions/images?node=${pNew}&session=${DSH_IMG}&request_id=off-1`, { viewer: OWNER, body: PNG, headers: { 'content-type': 'image/png' } });
  check('对抗·对外断开传图拒且节点 0 请求', rOff.status === 503 && nNew.requests.length === beforeOff, rOff);

  console.log(`\n✓ session-images-test: ${ok}/${ok} passed`);
} finally {
  await market.close().catch(() => {});
  for (const n of [nNew, n0842]) n.server.close();
}
