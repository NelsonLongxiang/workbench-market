#!/usr/bin/env node
// ci-suite: unit
/** 会话发图纯逻辑与客户端调用单测（server/src/services/session-images.ts + web/src/session-images.ts + web/src/node-session.ts）。 */
import assert from 'node:assert/strict';
import { detectImageType, IMAGE_COUNT_MAX, IMAGE_MAX_BYTES, validateImageIds } from '../server/src/services/session-images.ts';
import { detectImageBytes, formatImageSize, NO_IMAGES_HINT, SESSION_IMAGE_MAX_BYTES, SESSION_IMAGE_MAX_COUNT, uploadSessionImage, validateImageBatch } from '../web/src/session-images.ts';
import { sessionChannel } from '../web/src/node-session.ts';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAF0lEQVR4nGP4z8BAEiJN9aiGUQ1DSgMAkPn/Afnh+ngAAAAASUVORK5CYII=', 'base64');
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const WEBP = Buffer.from([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20]);
const GIF = Buffer.from('GIF89a\x01\x00\x01\x00', 'binary');
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf8');

// 1. 服务端与浏览器侧文件头识别（不信文件名与扩展名）
assert.equal(detectImageType(PNG), 'image/png');
assert.equal(detectImageType(JPEG), 'image/jpeg');
assert.equal(detectImageType(WEBP), 'image/webp');
assert.equal(detectImageType(GIF), undefined);
assert.equal(detectImageType(SVG), undefined);
assert.equal(detectImageType(Buffer.from('hello')), undefined);
assert.equal(detectImageType(Buffer.alloc(0)), undefined);

assert.equal(detectImageBytes(PNG), 'image/png');
assert.equal(detectImageBytes(JPEG), 'image/jpeg');
assert.equal(detectImageBytes(WEBP), 'image/webp');
assert.equal(detectImageBytes(GIF), undefined);
assert.equal(detectImageBytes(SVG), undefined);

// 2. validateImageIds
assert.equal(validateImageIds(undefined), undefined);
const id1 = 'a'.repeat(32), id2 = '0123456789abcdef0123456789abcdef';
assert.deepEqual(validateImageIds([id1, id2]), [id1, id2]);
assert.throws(() => validateImageIds([]), (e) => e.status === 400 && e.extra?.code === 'node_session_images_invalid');
assert.throws(() => validateImageIds([id1, id1, id1, id1, id1]), (e) => e.status === 400 && e.extra?.code === 'node_session_images_invalid');
assert.throws(() => validateImageIds(['not-hex']), (e) => e.status === 400 && e.extra?.code === 'node_session_images_invalid');
assert.throws(() => validateImageIds(['A'.repeat(32)]), (e) => e.status === 400 && e.extra?.code === 'node_session_images_invalid');
assert.throws(() => validateImageIds('not-array'), (e) => e.status === 400 && e.extra?.code === 'node_session_images_invalid');
assert.equal(IMAGE_COUNT_MAX, 4);
assert.equal(SESSION_IMAGE_MAX_COUNT, 4);
assert.equal(IMAGE_MAX_BYTES, 5 * 1024 * 1024);
assert.equal(SESSION_IMAGE_MAX_BYTES, 5 * 1024 * 1024);

// 3. 浏览器侧批量校验：张数、大小、改后缀名的假图、缺 type 的合法 PNG 补回 MIME
{
  const okBatch = await validateImageBatch([new File([PNG], 'a.bin', { type: '' }), new File([JPEG], 'b.jpg', { type: 'image/jpeg' })], 2);
  assert.equal(okBatch.ok, true);
  assert.equal(okBatch.files.length, 2);
  assert.equal(okBatch.files[0].type, 'image/png');
  assert.equal(okBatch.files[1].type, 'image/jpeg');

  const tooMany = await validateImageBatch([new File([PNG], 'c.png', { type: 'image/png' })], 4);
  assert.equal(tooMany.ok, false);
  assert.match(tooMany.error, /最多发 4 张/);

  const fakePng = await validateImageBatch([new File([SVG], 'evil.png', { type: 'image/png' })], 0);
  assert.equal(fakePng.ok, false);
  assert.match(fakePng.error, /PNG、JPEG、WebP/);

  const emptyFile = await validateImageBatch([new File([], 'empty.png', { type: 'image/png' })], 0);
  assert.equal(emptyFile.ok, false);

  const bigBuf = new Uint8Array(SESSION_IMAGE_MAX_BYTES + 1);
  bigBuf.set(PNG, 0);
  const tooBig = await validateImageBatch([new File([bigBuf], 'big.png', { type: 'image/png' })], 0);
  assert.equal(tooBig.ok, false);
  assert.match(tooBig.error, /5 MB/);

  assert.equal(formatImageSize(512), '512 B');
  assert.equal(formatImageSize(12 * 1024), '12 KB');
  assert.equal(formatImageSize(2.5 * 1024 * 1024), '2.5 MB');
}

// 4. 客户端 uploadSessionImage 与 sessionChannel.act 错误映射（含 Codex 收不了图 与 传到一半断线）
const origFetch = globalThis.fetch;
try {
  // 4a) 上传成功
  globalThis.fetch = async (url, init) => {
    assert.match(String(url), /\/api\/node-sessions\/images\?node=peer_a&session=session-1&request_id=req-1/);
    assert.equal(init.method, 'POST');
    assert.equal(init.credentials, 'same-origin');
    return new Response(JSON.stringify({ ok: true, image: id1, bytes: PNG.length, type: 'image/png' }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const up = await uploadSessionImage('peer_a', 'session-1', new File([PNG], 'p.png', { type: 'image/png' }), 'req-1', new AbortController().signal);
  assert.deepEqual(up, { ok: true, data: { image: id1, bytes: PNG.length, type: 'image/png' } });

  // 4b) 传到一半断线
  globalThis.fetch = async () => { throw new Error('network cut'); };
  const cut = await uploadSessionImage('peer_a', 'session-1', new File([PNG], 'p.png', { type: 'image/png' }), 'req-2', new AbortController().signal);
  assert.equal(cut.ok, false);
  assert.match(cut.text, /留在输入框/);

  // 4c) 节点返回 Codex 收不了图
  globalThis.fetch = async () => new Response(JSON.stringify({ ok: false, code: 'no-images', error: 'Codex 收不了图' }), { status: 409, headers: { 'content-type': 'application/json' } });
  const cx = await uploadSessionImage('peer_a', 'codex:1', new File([PNG], 'p.png', { type: 'image/png' }), 'req-3', new AbortController().signal);
  assert.equal(cx.ok, false);
  assert.equal(cx.text, 'Codex 收不了图');

  // 4d) 英文 no-images 兜底中文「这个会话收不了图」
  globalThis.fetch = async () => new Response(JSON.stringify({ ok: false, code: 'no-images', error: 'no images' }), { status: 409, headers: { 'content-type': 'application/json' } });
  const enNo = await uploadSessionImage('peer_a', 'session-1', new File([PNG], 'p.png', { type: 'image/png' }), 'req-4', new AbortController().signal);
  assert.equal(enNo.ok, false);
  assert.equal(enNo.text, NO_IMAGES_HINT);

  // 4e) sessionChannel.act 只发图（text: '' + images: [id1]）透传 images
  let sentBody = null;
  globalThis.fetch = async (_url, init) => {
    sentBody = JSON.parse(String(init.body));
    return new Response(JSON.stringify({ ok: true, delivered: 'steered', woken: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const ch = sessionChannel('peer_a', 'session-11111111-1111-4111-8111-111111111111');
  const sent = await ch.act({ action: 'steer', text: '', images: [id1], own: true, time_zone: 'Asia/Shanghai', requestId: 'r-img-only' }, new AbortController().signal);
  assert.equal(sent.ok, true);
  assert.deepEqual(sentBody.images, [id1]);
  assert.equal(sentBody.text, '');
} finally {
  globalThis.fetch = origFetch;
}

console.log('✓ session-images-unit: all checks passed');
