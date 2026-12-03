#!/usr/bin/env node
/**
 * #1114 图片入库（image_ingest MCP 工具 + POST /api/mcp-rest/benches/:bench/images）：
 *
 * 1. 纯单测（decodeAndValidateImage）：合法 PNG/JPEG/WebP 通过；GIF/HTML/超 5MB/超 4000 万像素/伪造坏 CRC/坏 zlib/仅文件头 JPEG/仅 VP8X 头 WebP 全被拒。
 * 2. 隔离实例实测（假登录 + 本机回环假图库，PUT 要求服务端私有 Bearer 凭据，GET 公开回环读）：
 *    - 权限：未登录 401；无该台写权限、只有读权限、只有别的台权限均 403/未授权，图库零写入；
 *    - MCP image_ingest 上传票流：申请票 → PUT 原始字节 → 图库收到服务端 Bearer 凭据并被回读核 sha256 → 返回 relative_path/sha256/bytes/width/height；
 *    - 同一 sha256 重复入库幂等（MCP 与 REST 均直接返回原 relative_path，不重复 PUT 图库）；
 *    - REST multipart（同一会话 Bearer 令牌）：合法 JPEG 入库、sha256 不符 400、GIF 415、超 5MB 413；
 *    - MCP inline base64：合法 WebP 入库；
 *    - 图库回读 sha256 被篡改：502 拒收，不记幂等；
 *    - 按台每小时限流（WM_IMAGE_INGEST_HOURLY_MAX=2）：第 3 次返回 429；
 *    - 端到端闭环：成员拿 relative_path 回填数据集 image 列，视图代取与冻结报告代取均返回 200 且字节一致，全程无运维中转。
 *
 *   node scripts/bench-image-ingest-test.mjs
 */
import { createServer as createHttpServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { createHash } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';
import { spawn } from './owned-script-fixture.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(join(HERE, '..'));
const OUT = join(HERE, '..', 'tmp', `bench-image-ingest-${process.pid}-${Date.now().toString(36)}`);
const PRELOAD = pathToFileURL(join(HERE, 'identity-fake-preload.mjs')).href;
const ADMIN = 'synthetic-image-ingest-admin';
const GALLERY_TOKEN = 'synthetic-gallery-upload-secret';
const REMOTE = { 'x-forwarded-for': '192.0.2.77' };

const { decodeAndValidateImage, ImageError } = await import(pathToFileURL(join(ROOT, 'server/src/bench-image.ts')).href);

let pass = 0, fail = 0;
const check = (ok, label, detail = '') => {
  if (ok) pass++; else fail++;
  console.log(`  ${ok ? '✓' : '✗'} ${label}${ok || !detail ? '' : `（${typeof detail === 'string' ? detail : JSON.stringify(detail)}）`}`);
};
const sha256Hex = (b) => createHash('sha256').update(b).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function freePort() {
  const p = createNetServer();
  await new Promise((r) => p.listen(0, '127.0.0.1', r));
  const { port } = p.address();
  await new Promise((r) => p.close(r));
  return port;
}

// —— 构造真正合法的合成 PNG / JPEG / WebP 样本 ——
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const body = Buffer.concat([head.subarray(4), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([head, data, crc]);
}
function makePng(w, h, rgba = [0x11, 0x22, 0x33, 0xff]) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const row = Buffer.alloc(1 + w * 4);
  row[0] = 0; // filter None
  for (let x = 0; x < w; x++) {
    row[1 + x * 4] = rgba[0];
    row[1 + x * 4 + 1] = rgba[1];
    row[1 + x * 4 + 2] = rgba[2];
    row[1 + x * 4 + 3] = rgba[3];
  }
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  const idat = deflateSync(raw);
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}
// 真实独立编码器产出的合法 JPEG / WebP 样本（确保经 sharp / libjpeg-turbo / libwebp 完整像素流解码通过）：
// - JPG_1：macOS CoreGraphics (/usr/bin/sips) 编码的 4x3 真 JPEG
// - JPG_16X12：macOS CoreGraphics (/usr/bin/sips) 编码的 16x12 真 JPEG（同时用于派生截断扫描流反例）
// - WEBP_1 / WEBP_LOSSY：libwebp 编码的 3x5 真 VP8L 无损与 VP8 有损 WebP
const JPG_1 = Buffer.from(
  '/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAABKADAAQAAAABAAAAAwAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/8AAEQgAAwAEAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMAAgICAgICAwICAwUDAwMFBgUFBQUGCAYGBgYGCAoICAgICAgKCgoKCgoKCgwMDAwMDA4ODg4ODw8PDw8PDw8PD//bAEMBAgICBAQEBwQEBxALCQsQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEP/dAAQAAf/aAAwDAQACEQMRAD8A+c/Av/It2/8AnsK7CuP8C/8AIt2/+ewrsK/qA/Cz/9k=',
  'base64',
);
const JPG_16X12 = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAGQAZAAD/4QCARXhpZgAATU0AKgAAAAgABAEaAAUAAAABAAAAPgEbAAUAAAABAAAARgEoAAMAAAABAAIAAIdpAAQAAAABAAAATgAAAAAAAAAZAAAAAQAAABkAAAABAAOgAQADAAAAAQABAACgAgAEAAAAAQAAABCgAwAEAAAAAQAAAAwAAAAA/+0AOFBob3Rvc2hvcCAzLjAAOEJJTQQEAAAAAAAAOEJJTQQlAAAAAAAQ1B2M2Y8AsgTpgAmY7PhCfv/AABEIAAwAEAMBIgACEQEDEQH/xAAfAAABBQEBAQEBAQAAAAAAAAAAAQIDBAUGBwgJCgv/xAC1EAACAQMDAgQDBQUEBAAAAX0BAgMABBEFEiExQQYTUWEHInEUMoGRoQgjQrHBFVLR8CQzYnKCCQoWFxgZGiUmJygpKjQ1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4eLj5OXm5+jp6vHy8/T19vf4+fr/xAAfAQADAQEBAQEBAQEBAAAAAAAAAQIDBAUGBwgJCgv/xAC1EQACAQIEBAMEBwUEBAABAncAAQIDEQQFITEGEkFRB2FxEyIygQgUQpGhscEJIzNS8BVictEKFiQ04SXxFxgZGiYnKCkqNTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqCg4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2dri4+Tl5ufo6ery8/T19vf4+fr/2wBDAAICAgICAgMCAgMFAwMDBQYFBQUFBggGBgYGBggKCAgICAgICgoKCgoKCgoMDAwMDAwODg4ODg8PDw8PDw8PDw//2wBDAQICAgQEBAcEBAcQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/3QAEAAH/2gAMAwEAAhEDEQA/AMf+x/h9FBZxa58I7bSV02J7t73R7e3jt0g/jM8thePEQAhbEpDRj5uFY7ktrTw5ZWv2nwT8RJFMEbkW9+bG5M8hCmJPLsrfdCockMxWY7SGwNpBvfEu/wDEfw58eeKPDuia/fyWegWcUkAeVYS5azS4IkFssKsC7kdAduBngVj6F48HimzN54k0DTtQu9QkhWe6YXMd2wjA2/6TFOk4wEVeHHyjafl4qsC3WwtRx/gwtzRd/ZpXako0Nea6balOtvvF6WvijAvJnRlim4KpFShKk21Zr7VGrzQXxNtQkm2l76eq/9k=',
  'base64',
);
const WEBP_1 = Buffer.from(
  'UklGRjoAAABXRUJQVlA4TC0AAAAvAgABAHcgEEhC3F9ohSt4HHl//rPSQEEjSc33RvWEJzzhCWER/Y9NR2+89icA',
  'base64',
);
const WEBP_LOSSY = Buffer.from(
  'UklGRkQAAABXRUJQVlA4IDgAAACwAQCdASoDAAUAAUAmJbACdAEOZzzEAP7u7kRDK4/7Dc037OWzganD34P5O3/8BvvuZ/9M92oAAA==',
  'base64',
);

// 仅拼凑头与假扫描字节（无 DHT/无真实像素流）的伪造 JPEG，用于回归验证真解码拦截
function makeFakeJpeg(w = 4, h = 3) {
  const dqt = Buffer.concat([Buffer.from([0xff, 0xdb, 0x00, 0x43, 0x00]), Buffer.alloc(64, 16)]);
  const sof = Buffer.from([
    0xff, 0xc0, 0x00, 0x11, 0x08,
    (h >> 8) & 0xff, h & 0xff,
    (w >> 8) & 0xff, w & 0xff,
    0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x00, 0x03, 0x11, 0x00,
  ]);
  const sos = Buffer.from([0xff, 0xda, 0x00, 0x0c, 0x03, 0x01, 0x00, 0x02, 0x00, 0x03, 0x00, 0x00, 0x3f, 0x00]);
  const entropy = Buffer.from([0xaa, 0x55, 0x12, 0x34]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), dqt, sof, sos, entropy, Buffer.from([0xff, 0xd9])]);
}

const PNG_1 = makePng(2, 2, [10, 20, 30, 255]);
const PNG_2 = makePng(3, 2, [40, 50, 60, 255]);
const PNG_3 = makePng(4, 2, [70, 80, 90, 255]);
const PNG_4 = makePng(5, 2, [100, 110, 120, 255]);
const PNG_5 = makePng(6, 2, [130, 140, 150, 255]);
const PNG_6 = makePng(7, 2, [160, 170, 180, 255]);
const GIF_1 = Buffer.from('474946383961010001000000002c00000000010001000002003b', 'hex');

// —— 1. 纯单测：decodeAndValidateImage（sharp 完整像素流解码） ——
console.log('1) decodeAndValidateImage 纯单测');
{
  const p = await decodeAndValidateImage(PNG_1);
  check(p.mime === 'image/png' && p.ext === 'png' && p.width === 2 && p.height === 2, '合法 PNG 完整解码返回尺寸与类型');
  const j = await decodeAndValidateImage(JPG_1);
  check(j.mime === 'image/jpeg' && j.ext === 'jpg' && j.width === 4 && j.height === 3, '独立编码器真 JPEG (4x3) 完整解码返回尺寸与类型');
  const j2 = await decodeAndValidateImage(JPG_16X12);
  check(j2.mime === 'image/jpeg' && j2.ext === 'jpg' && j2.width === 16 && j2.height === 12, '独立编码器真 JPEG (16x12) 完整解码返回尺寸与类型');
  const w = await decodeAndValidateImage(WEBP_1);
  check(w.mime === 'image/webp' && w.ext === 'webp' && w.width === 3 && w.height === 5, '合法 WebP (VP8L 无损) 完整解码返回尺寸与类型');
  const wl = await decodeAndValidateImage(WEBP_LOSSY);
  check(wl.mime === 'image/webp' && wl.ext === 'webp' && wl.width === 3 && wl.height === 5, '合法 WebP (VP8 有损) 完整解码返回尺寸与类型');

  const expectErr = async (fn, code, http, label) => {
    try { await fn(); check(false, label, '意外通过'); }
    catch (e) { check(e instanceof ImageError && e.code === code && e.http === http, label, e instanceof ImageError ? `${e.http}/${e.code}` : String(e)); }
  };
  await expectErr(() => decodeAndValidateImage(GIF_1), 'image_type_unsupported', 415, '拒绝 GIF（415）');
  await expectErr(() => decodeAndValidateImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), 'image_type_unsupported', 415, '拒绝 SVG（415）');
  await expectErr(() => decodeAndValidateImage(Buffer.alloc(5 * 1024 * 1024 + 1)), 'image_too_large', 413, '拒绝超 5MB（413）');
  // 构造 8000x8000 超像素 PNG（带正确 CRC，在解压前即按像素上限拒收）
  const hugeIhdr = Buffer.alloc(13);
  hugeIhdr.writeUInt32BE(8000, 0); hugeIhdr.writeUInt32BE(8000, 4); hugeIhdr[8] = 8; hugeIhdr[9] = 6;
  const hugePng = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), pngChunk('IHDR', hugeIhdr), pngChunk('IEND', Buffer.alloc(0))]);
  await expectErr(() => decodeAndValidateImage(hugePng), 'image_too_many_pixels', 413, '拒绝超 4000 万像素 PNG（413）');
  const badCrc = Buffer.from(PNG_1); badCrc[badCrc.length - 1] ^= 0xff;
  await expectErr(() => decodeAndValidateImage(badCrc), 'image_decode_failed', 415, '拒绝 CRC 损坏的 PNG（415）');
  const badIdat = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), pngChunk('IHDR', PNG_1.subarray(16, 29)), pngChunk('IDAT', Buffer.from('not-zlib')), pngChunk('IEND', Buffer.alloc(0))]);
  await expectErr(() => decodeAndValidateImage(badIdat), 'image_decode_failed', 415, '拒绝 IDAT 非合法 zlib 流的伪造 PNG（415）');
  const headerOnlyJpg = Buffer.from('ffd8ffe000104a46494600010100000100010000ffc0001108000300040301220002110103110001ffd9', 'hex');
  await expectErr(() => decodeAndValidateImage(headerOnlyJpg), 'image_decode_failed', 415, '拒绝仅文件头无 DQT/SOS 扫描流的伪造 JPEG（415）');
  await expectErr(() => decodeAndValidateImage(makeFakeJpeg(4, 3)), 'image_decode_failed', 415, '拒绝缺 DHT 的伪造 JPEG（415）');
  // 头标记齐全（SOI/DQT/DHT/SOF0/SOS/EOI），但扫描熵编码流被截断的损坏 JPEG → 经 libjpeg-turbo 真解码拒收
  const sosIdx = JPG_16X12.indexOf(Buffer.from([0xff, 0xda]));
  const truncatedScanJpg = Buffer.concat([JPG_16X12.subarray(0, sosIdx + 20), Buffer.from([0xff, 0xd9])]);
  await expectErr(() => decodeAndValidateImage(truncatedScanJpg), 'image_decode_failed', 415, '拒绝头标记齐全但扫描像素流截断损坏的 JPEG（415）');
  const headerOnlyWebpX = Buffer.alloc(30);
  headerOnlyWebpX.write('RIFF', 0, 'latin1'); headerOnlyWebpX.writeUInt32LE(22, 4); headerOnlyWebpX.write('WEBPVP8X', 8, 'latin1'); headerOnlyWebpX.writeUInt32LE(10, 16); headerOnlyWebpX.writeUIntLE(1, 24, 3); headerOnlyWebpX.writeUIntLE(1, 27, 3);
  await expectErr(() => decodeAndValidateImage(headerOnlyWebpX), 'image_decode_failed', 415, '拒绝仅 VP8X 扩展头无图像帧的伪造 WebP（415）');
  // RIFF/VP8L 头与尺寸签名合法，但像素压缩比特流被破坏 → 经 libwebp 真解码拒收
  const corruptWebpL = Buffer.from(WEBP_1);
  for (let i = 25; i < corruptWebpL.length; i++) corruptWebpL[i] ^= 0xff;
  await expectErr(() => decodeAndValidateImage(corruptWebpL), 'image_decode_failed', 415, '拒绝头合法但像素流损坏的 WebP VP8L（415）');
  // RIFF/VP8 关键帧头与同步码合法，但宏块像素流被破坏 → 经 libwebp 真解码拒收
  const corruptWebpLossy = Buffer.from(WEBP_LOSSY);
  for (let i = 30; i < corruptWebpLossy.length; i++) corruptWebpLossy[i] ^= 0xaa;
  await expectErr(() => decodeAndValidateImage(corruptWebpLossy), 'image_decode_failed', 415, '拒绝头合法但像素流损坏的 WebP VP8（415）');
}

// —— 假图库：PUT 要求服务端私有 Bearer 凭据，GET 提供读回，支持按路径注入失联/403 拒收故障 ——
const galleryStore = new Map();
const galleryLog = [];
const dropReadbackMatches = new Set();
const refusePutMatches = new Set();
const gallery = createHttpServer((req, res) => {
  const u = req.url || '/';
  if (req.method === 'PUT') {
    const auth = String(req.headers.authorization ?? '');
    galleryLog.push({ method: 'PUT', path: u, hasAuth: auth === `Bearer ${GALLERY_TOKEN}`, shaHeader: req.headers['x-content-sha256'] });
    if (auth !== `Bearer ${GALLERY_TOKEN}`) {
      res.writeHead(401, { 'content-type': 'text/plain' });
      return void res.end('unauthorized');
    }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if ([...refusePutMatches].some((m) => u.includes(m))) {
        res.writeHead(403, { 'content-type': 'text/plain' });
        return void res.end('forbidden');
      }
      let body = Buffer.concat(chunks);
      // 模拟图库写入损坏/篡改：带 tamper-readback 文件名时改写回读字节
      if (u.includes('tamper-readback')) body = Buffer.from(PNG_2);
      galleryStore.set(u, { type: String(req.headers['content-type'] ?? 'application/octet-stream'), body });
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
    return;
  }
  if (req.method === 'GET') {
    galleryLog.push({ method: 'GET', path: u, hasAuth: !!req.headers.authorization });
    if ([...dropReadbackMatches].some((m) => u.includes(m))) {
      req.socket.destroy();
      return;
    }
    const hit = galleryStore.get(u);
    if (!hit) { res.writeHead(404); return void res.end(); }
    res.writeHead(200, { 'content-type': hit.type, 'content-length': hit.body.length });
    return void res.end(hit.body);
  }
  res.writeHead(405); res.end();
});
await new Promise((r) => gallery.listen(0, '127.0.0.1', r));
const GBASE = `http://127.0.0.1:${gallery.address().port}/`;

const running = [];
async function boot(name, extraEnv = {}) {
  const port = await freePort();
  const data = join(OUT, name, 'data'), home = join(OUT, name, 'home'), ext = join(OUT, name, 'ext');
  for (const d of [data, home, ext]) mkdirSync(d, { recursive: true });
  const env = {};
  for (const k of ['SystemRoot', 'WINDIR', 'PATH', 'PATHEXT', 'TEMP', 'TMP']) if (process.env[k]) env[k] = process.env[k];
  Object.assign(env, {
    HOME: home, PORT: String(port), WM_CONTROL_PORT: '0', DATA_DIR: data, NODE_ENV: 'test',
    MCP_GATEWAY: 'on', ADMIN_TOKEN: ADMIN, REDIS_URL: '', IDENTITY_SEAM_ROOT: ROOT,
    IDENTITY_FAKE_ADMIN_GRANT: 'admin', WM_EXTENSIONS_DIR: ext, WM_BENCH_VIEWS: 'on',
    WM_IMAGE_GALLERY_BASE: GBASE, WM_IMAGE_GALLERY_UPLOAD_BASE: GBASE, WM_IMAGE_GALLERY_UPLOAD_TOKEN: GALLERY_TOKEN,
    ...extraEnv,
  });
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', PRELOAD, 'src/index.ts'], {
    cwd: join(ROOT, 'server'), env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => { log += String(d); });
  child.stderr.on('data', (d) => { log += String(d); });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 40000;
  let ready = false;
  while (!ready && Date.now() < deadline && child.exitCode === null) {
    try { ready = (await fetch(`${base}/api/health`)).status === 200; } catch {}
    if (!ready) await sleep(200);
  }
  const exited = () => child.exitCode !== null || child.signalCode !== null;
  const waitExit = (ms) => new Promise((r) => { if (exited()) r(); else { const t = setTimeout(r, ms); child.once('exit', () => { clearTimeout(t); r(); }); } });
  const stop = async () => { if (!exited()) { child.kill('SIGTERM'); await waitExit(3000); } if (!exited()) { child.kill('SIGKILL'); await waitExit(5000); } };
  if (!ready) { await stop(); throw new Error(`实例 ${name} 没起来：${log.trim().split('\n').slice(-4).join(' | ')}`); }
  const call = async (method, path, { headers = {}, body, raw, session, token } = {}) => {
    const h = { ...headers };
    if (session) h.cookie = `session_id=${session}`;
    if (token) h.authorization = `Bearer ${token}`;
    if (body !== undefined && raw === undefined) h['content-type'] = 'application/json';
    const res = await fetch(base + path, {
      method, headers: h,
      body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual', signal: AbortSignal.timeout(30000),
    });
    const buf = Buffer.from(await res.arrayBuffer());
    let json = null; try { json = JSON.parse(buf.toString('utf8')); } catch {}
    return { status: res.status, headers: res.headers, buf, json, text: buf.toString('utf8') };
  };
  const mcpCall = async (token, toolName, args) => {
    const r = await call('POST', `/api/mcp-rest/tools/${toolName}`, { token, body: args });
    return r;
  };
  const inst = { base, host: `127.0.0.1:${port}`, call, mcpCall, stop };
  running.push(inst);
  return inst;
}

async function setupBoss(inst) {
  await inst.call('GET', '/api/auth/viewer', { session: SESSIONS.alpha });
  const grantRole = async (role) => {
    const d = await inst.call('POST', '/api/grants', { body: { reason: '合成：图片入库', principal: 'user:alpha', role, scope: '*' } });
    const id = d.json?.grant?.id;
    await inst.call('POST', `/api/grants/${id}/submit`);
    const a = await inst.call('POST', `/api/grants/${id}/approve`);
    return a.status === 200;
  };
  const ok1 = await grantRole('management');
  const ok2 = await grantRole('owner');
  const same = { origin: `http://${inst.host}`, 'sec-fetch-site': 'same-origin' };
  return { ok: ok1 && ok2, opts: { headers: { ...REMOTE, ...same }, session: SESSIONS.alpha } };
}

function makeMultipart(fields, fileField) {
  const boundary = `----wm-img-${Date.now().toString(36)}-${Math.random().toString(16).slice(2)}`;
  const parts = [];
  for (const [k, v] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`, 'utf8'));
  }
  if (fileField) {
    parts.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${fileField.field}"; filename="${fileField.filename}"\r\nContent-Type: ${fileField.type || 'application/octet-stream'}\r\n\r\n`,
      'utf8',
    ));
    parts.push(fileField.buf);
    parts.push(Buffer.from('\r\n', 'utf8'));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
  return { boundary, body: Buffer.concat(parts) };
}

try {
  console.log('2) 隔离实例：权限、上传票、REST multipart、base64、幂等、篡改拦截、端到端展示');
  const s = await boot('main');
  const bossSetup = await setupBoss(s);
  const boss = bossSetup.opts;
  const b1 = await s.call('POST', '/api/bench-views', { ...boss, body: { slug: 'bench-a', title: '合成图片台 A' } });
  const b2 = await s.call('POST', '/api/bench-views', { ...boss, body: { slug: 'bench-b', title: '合成图片台 B' } });
  check(bossSetup.ok && b1.status === 201 && b2.status === 201, '创建两个合成数据视图台 bench-a / bench-b', { boss: bossSetup.ok, b1: b1.status, b2: b2.status });

  // 建两个 MCP 会话：writer（拿 bench-a 写权限含 image_ingest）与 reader（只拿 bench-a 读权限 + bench-b image_ingest）
  const sWriter = await s.call('POST', '/api/mcp/sessions', { headers: { 'x-admin-token': ADMIN }, body: { name: 'img-writer', grants: [] } });
  const sReader = await s.call('POST', '/api/mcp/sessions', { headers: { 'x-admin-token': ADMIN }, body: { name: 'img-reader', grants: [] } });
  const writerToken = sWriter.json?.token;
  const readerToken = sReader.json?.token;
  check(!!writerToken && !!readerToken, '签发两个 MCP 会话令牌');

  const gw = await s.call('PUT', '/api/bench-views/bench-a/mcp-grants', {
    ...boss,
    body: { session: 'img-writer', tools: ['image_ingest', 'dataset_define', 'dataset_replace', 'view_put', 'report_generate', 'report_get'], note: 'writer' },
  });
  const gr1 = await s.call('PUT', '/api/bench-views/bench-a/mcp-grants', {
    ...boss,
    body: { session: 'img-reader', tools: ['dataset_list', 'dataset_query'], note: 'read-only on bench-a' },
  });
  const gr2 = await s.call('PUT', '/api/bench-views/bench-b/mcp-grants', {
    ...boss,
    body: { session: 'img-reader', tools: ['image_ingest'], note: 'other bench only' },
  });
  check(gw.status === 200 && gr1.status === 200 && gr2.status === 200, '按台授予 MCP 权限', { gw: gw.status, gr1: gr1.status, gr2: gr2.status });

  // 权限拒收：匿名、只有读权限、只有别的台权限
  const mpAuthTest = makeMultipart({ sha256: sha256Hex(PNG_1) }, { field: 'file', filename: 'a.png', buf: PNG_1, type: 'image/png' });
  const anonRest = await s.call('POST', '/api/mcp-rest/benches/bench-a/images', {
    headers: { ...REMOTE, 'content-type': `multipart/form-data; boundary=${mpAuthTest.boundary}` }, raw: mpAuthTest.body,
  });
  check(anonRest.status === 401, '无令牌调 REST image_ingest 被 401 拒收', { status: anonRest.status, body: anonRest.text.slice(0, 120) });

  const readerMcp = await s.mcpCall(readerToken, 'image_ingest', { bench: 'bench-a', sha256: sha256Hex(PNG_1), size: PNG_1.length });
  check(readerMcp.status === 403, '仅有读权限（或他台权限）调 MCP image_ingest 被 403 拒收', readerMcp.status);

  const readerRest = await s.call('POST', '/api/mcp-rest/benches/bench-a/images', {
    token: readerToken,
    headers: { 'content-type': `multipart/form-data; boundary=${mpAuthTest.boundary}` }, raw: mpAuthTest.body,
  });
  check(readerRest.status === 403, '仅有读权限（或他台权限）调 REST image_ingest 被 403 拒收', readerRest.status);
  check(galleryLog.length === 0, '未授权调用不触碰图库', galleryLog.length);

  // MCP image_ingest 上传票流程（PNG_1）
  const png1Sha = sha256Hex(PNG_1);
  const ticketRes = await s.mcpCall(writerToken, 'image_ingest', { bench: 'bench-a', sha256: png1Sha, size: PNG_1.length, filename: 'sample-shot.png' });
  check(ticketRes.status === 200 && typeof ticketRes.json?.upload_path === 'string' && ticketRes.json?.method === 'PUT', 'MCP image_ingest 签发一次性上传票', ticketRes.json);

  // 上传票错字节 sha256 不符 → 400
  const badTicket = await s.mcpCall(writerToken, 'image_ingest', { bench: 'bench-a', sha256: sha256Hex(PNG_2), size: PNG_2.length, filename: 'mismatch.png' });
  const badPut = await s.call('PUT', badTicket.json.upload_path, { headers: { 'content-type': 'application/octet-stream' }, raw: Buffer.alloc(PNG_2.length, 0x41) });
  check(badPut.status === 400, '上传票直传 sha256 不符返回 400 且未入库', badPut.status);

  // 上传票伪造坏图（sha256 匹配但不是合法图片）→ 415
  const fakeBytes = Buffer.from('not-a-real-png-body-12345');
  const fakeTicket = await s.mcpCall(writerToken, 'image_ingest', { bench: 'bench-a', sha256: sha256Hex(fakeBytes), size: fakeBytes.length, filename: 'fake.png' });
  const fakePut = await s.call('PUT', fakeTicket.json.upload_path, { headers: { 'content-type': 'application/octet-stream' }, raw: fakeBytes });
  check(fakePut.status === 415, '上传票直传伪造文件（sha256 对得上但解码失败）返回 415', fakePut.status);

  // 上传票正常直传 PNG_1 → 201
  const putCountBefore = galleryLog.filter((x) => x.method === 'PUT').length;
  const putOk = await s.call('PUT', ticketRes.json.upload_path, { headers: { 'content-type': 'application/octet-stream' }, raw: PNG_1 });
  const rel1 = putOk.json?.relative_path;
  check(
    putOk.status === 201 && typeof rel1 === 'string' && rel1.endsWith('.png') && putOk.json.sha256 === png1Sha && putOk.json.bytes === PNG_1.length && putOk.json.width === 2 && putOk.json.height === 2 && putOk.json.duplicate === false,
    '上传票直传合法 PNG 返回 relative_path / sha256 / bytes / width / height',
    putOk.json,
  );
  const putEntries = galleryLog.filter((x) => x.method === 'PUT');
  const getEntries = galleryLog.filter((x) => x.method === 'GET');
  check(putEntries.length === putCountBefore + 1 && putEntries[putEntries.length - 1].hasAuth === true, '图库 PUT 仅由服务端携带 Bearer 凭据');
  check(getEntries.some((x) => x.path === `/${rel1}` && x.hasAuth === false), '上传后执行图库 GET 回读校验且不泄露上传凭据');
  check(!JSON.stringify(putOk.json).includes(GALLERY_TOKEN), '应答不含图库凭据');

  // 幂等：同一 sha256 再次调 MCP image_ingest（无 content_base64）直接返回原 relative_path，不发新票、不重复 PUT
  const putCountAfter1 = galleryLog.filter((x) => x.method === 'PUT').length;
  const dupMcp = await s.mcpCall(writerToken, 'image_ingest', { bench: 'bench-a', sha256: png1Sha });
  check(dupMcp.status === 200 && dupMcp.json?.relative_path === rel1 && dupMcp.json?.duplicate === true && galleryLog.filter((x) => x.method === 'PUT').length === putCountAfter1, 'MCP 同一 sha256 重复入库幂等返回已有路径', dupMcp.json);

  // REST multipart 上传合法 JPEG → 201 + 重复上传幂等 → 200
  const jpg1Sha = sha256Hex(JPG_1);
  const mpJpg = makeMultipart({ sha256: jpg1Sha, filename: 'photo-jpg.jpg' }, { field: 'file', filename: 'photo-jpg.jpg', buf: JPG_1, type: 'image/jpeg' });
  const restJpg = await s.call('POST', '/api/mcp-rest/benches/bench-a/images', {
    token: writerToken, headers: { 'content-type': `multipart/form-data; boundary=${mpJpg.boundary}` }, raw: mpJpg.body,
  });
  const relJpg = restJpg.json?.relative_path;
  check(
    restJpg.status === 201 && typeof relJpg === 'string' && relJpg.endsWith('.jpg') && restJpg.json.sha256 === jpg1Sha && restJpg.json.width === 4 && restJpg.json.height === 3 && restJpg.json.duplicate === false,
    'REST multipart 合法 JPEG 入库成功',
    restJpg.json,
  );
  const putCountAfterJpg = galleryLog.filter((x) => x.method === 'PUT').length;
  const restJpgDup = await s.call('POST', '/api/mcp-rest/benches/bench-a/images', {
    token: writerToken, headers: { 'content-type': `multipart/form-data; boundary=${mpJpg.boundary}` }, raw: mpJpg.body,
  });
  check(
    restJpgDup.status === 200 && restJpgDup.json?.relative_path === relJpg && restJpgDup.json?.duplicate === true && galleryLog.filter((x) => x.method === 'PUT').length === putCountAfterJpg,
    'REST multipart 同 sha256 重复入库幂等返回已有路径',
    restJpgDup.json,
  );

  // REST multipart 拒绝：sha256 不符 (400)、GIF (415)、超 5MB (413)
  const mpBadSha = makeMultipart({ sha256: '0'.repeat(64) }, { field: 'file', filename: 'a.jpg', buf: JPG_1, type: 'image/jpeg' });
  const rBadSha = await s.call('POST', '/api/mcp-rest/benches/bench-a/images', {
    token: writerToken, headers: { 'content-type': `multipart/form-data; boundary=${mpBadSha.boundary}` }, raw: mpBadSha.body,
  });
  check(rBadSha.status === 400, 'REST multipart sha256 不符被 400 拒收', rBadSha.status);

  const mpGif = makeMultipart({ sha256: sha256Hex(GIF_1) }, { field: 'file', filename: 'anim.gif', buf: GIF_1, type: 'image/gif' });
  const rGif = await s.call('POST', '/api/mcp-rest/benches/bench-a/images', {
    token: writerToken, headers: { 'content-type': `multipart/form-data; boundary=${mpGif.boundary}` }, raw: mpGif.body,
  });
  check(rGif.status === 415, 'REST multipart GIF 格式被 415 拒收', rGif.status);

  const bigBuf = Buffer.alloc(5 * 1024 * 1024 + 10, 0x22);
  const mpBig = makeMultipart({ sha256: sha256Hex(bigBuf) }, { field: 'file', filename: 'big.png', buf: bigBuf, type: 'image/png' });
  const rBig = await s.call('POST', '/api/mcp-rest/benches/bench-a/images', {
    token: writerToken, headers: { 'content-type': `multipart/form-data; boundary=${mpBig.boundary}` }, raw: mpBig.body,
  });
  check(rBig.status === 413, 'REST multipart 超 5MB 被 413 拒收', rBig.status);

  // MCP inline content_base64 上传合法 WebP
  const webpSha = sha256Hex(WEBP_1);
  const b64Res = await s.mcpCall(writerToken, 'image_ingest', {
    bench: 'bench-a', sha256: webpSha, size: WEBP_1.length, filename: 'shot.webp', content_base64: WEBP_1.toString('base64'),
  });
  check(
    b64Res.status === 200 && typeof b64Res.json?.relative_path === 'string' && b64Res.json.relative_path.endsWith('.webp') && b64Res.json.width === 3 && b64Res.json.height === 5,
    'MCP inline content_base64 合法 WebP 入库成功',
    b64Res.json,
  );

  // 图库回读 sha256 不一致 → 502 且不写入幂等表
  const tamperSha = sha256Hex(PNG_3);
  const tamperRes = await s.mcpCall(writerToken, 'image_ingest', {
    bench: 'bench-a', sha256: tamperSha, size: PNG_3.length, filename: 'tamper-readback.png', content_base64: PNG_3.toString('base64'),
  });
  check(tamperRes.status === 502, '图库回读 sha256 不一致返回 502 拒收', { status: tamperRes.status, body: tamperRes.json });

  // 端到端闭环：回填 image 列 → 台视图与冻结报告代取都返回 200 且字节完全一致
  const defRes = await s.mcpCall(writerToken, 'dataset_define', {
    bench: 'bench-a',
    definition: {
      name: 'shots', title: '照片表', key: ['id'],
      columns: [
        { name: 'id', type: 'integer', label: '编号' },
        { name: 'title', type: 'text', label: '名称' },
        { name: 'pic', type: 'image', label: '主图' },
      ],
    },
    note: 'init shots',
  });
  const repRes = await s.mcpCall(writerToken, 'dataset_replace', {
    bench: 'bench-a', dataset: 'shots', rows: [{ id: 1, title: '样本一', pic: rel1 }], note: 'fill image col',
  });
  const viewRes = await s.mcpCall(writerToken, 'view_put', {
    bench: 'bench-a', base: 0, note: 'view with image col',
    doc: {
      title: '图片台',
      views: [{
        key: 'main', title: '主视图',
        blocks: [{ type: 'table', title: '列表', query: { dataset: 'shots' }, columns: ['id', 'title', 'pic'] }],
      }],
    },
  });
  check(defRes.status === 200 && repRes.status === 200 && viewRes.status === 200, '成员回填 relative_path 到 image 列并建视图', { def: defRes.status, rep: repRes.status, view: viewRes.status });

  const viewImg = await s.call('GET', `/api/bench-views/bench-a/image?u=${encodeURIComponent(rel1)}&view=main`, boss);
  check(viewImg.status === 200 && viewImg.headers.get('content-type') === 'image/png' && viewImg.buf.equals(PNG_1), '台视图代取路由成功显示入库图片（字节一致）', viewImg.status);

  // 报告闭环：建维度 + 模板（发版 + 非作者复核 + 生效）+ 绑定 + 生成冻结报告 → 按报告代取返回 200 且字节一致
  await s.call('GET', '/api/auth/viewer', { session: SESSIONS.beta });
  const dBeta = await s.call('POST', '/api/grants', { body: { reason: '合成：图片入库复核', principal: 'user:beta', role: 'owner', scope: '*' } });
  const betaGrantId = dBeta.json?.grant?.id;
  await s.call('POST', `/api/grants/${betaGrantId}/submit`);
  await s.call('POST', `/api/grants/${betaGrantId}/approve`);
  const reviewer = { headers: { ...REMOTE, origin: `http://${s.host}`, 'sec-fetch-site': 'same-origin' }, session: SESSIONS.beta };
  const dimCreate = await s.call('POST', '/api/report-dimensions', { body: { id: 'img-check', title: '图片核验报告' } });
  const tplCreate = await s.call('POST', '/api/report-dimensions/img-check/templates', {
    ...boss,
    body: {
      note: 'v1',
      body: {
        schema_version: 2,
        title: '图片报告',
        parameters: {},
        fields: {},
        slots: {
          shots: {
            columns: [
              { name: 'id', type: 'integer', label: '编号' },
              { name: 'pic', type: 'image', label: '主图' },
            ],
            key: ['id'], max_rows: 10, completeness: 'all',
          },
        },
        body: [
          {
            id: 'each', type: 'repeat', data: 'shots', row_key: ['id'], max_items: 10,
            children: [{ id: 'img-node', type: 'image', src: { ref: { scope: 'row', name: 'pic' } }, alt: '样本图' }],
          },
        ],
        claims: [{ kind: 'conclusion', label: '结论', min: 1, max: 1 }],
        responses: { stances: ['agree', 'dispute'], reason_required: true },
        gate: { open_dispute_blocks_acceptance: false },
      },
    },
  });
  const tplReview = await s.call('POST', '/api/report-dimensions/img-check/templates/1/review', { ...reviewer, body: {} });
  const tplActivate = await s.call('POST', '/api/report-dimensions/img-check/activate', { body: { version: 1 } });
  const bindRes = await s.call('PUT', '/api/bench-views/bench-a/reports/img-check/binding', {
    ...boss,
    body: { base: 0, slots: { shots: { view: 'main', block: 0, params: {}, columns: { id: 'id', pic: 'pic' } } } },
  });
  const genRes = await s.mcpCall(writerToken, 'report_generate', {
    bench: 'bench-a', dimension: 'img-check', subject: 'sample:1',
    inputs: { parameters: {}, fields: {} },
    claims: [{ kind: 'conclusion', text: '图片已入库并冻结', basis: [{ slot: 'shots', key: [1] }] }],
  });
  const reportId = genRes.json?.report?.id ?? genRes.json?.id;
  check(
    dimCreate.status === 201 && tplCreate.status === 201 && tplReview.status === 200 && tplActivate.status === 200 && bindRes.status === 200 && genRes.status === 200 && Number.isInteger(reportId),
    '含入库相对路径的冻结报告生成成功',
    { dim: dimCreate.status, tpl: tplCreate.status, rev: tplReview.status, act: tplActivate.status, bind: bindRes.status, gen: genRes.status, genBody: genRes.json },
  );
  const repImg = await s.call('GET', `/api/bench-views/bench-a/image?u=${encodeURIComponent(rel1)}&report=${reportId}`, boss);
  check(repImg.status === 200 && repImg.headers.get('content-type') === 'image/png' && repImg.buf.equals(PNG_1), '冻结报告代取路由成功显示入库图片（字节一致）', repImg.status);

  // 审计留痕检查（MCP 审计）
  const auditRes = await s.call('GET', '/api/mcp/calls?limit=50', { headers: { 'x-admin-token': ADMIN } });
  const auditItems = Array.isArray(auditRes.json?.calls) ? auditRes.json.calls : Array.isArray(auditRes.json) ? auditRes.json : [];
  check(auditItems.some((a) => a.tool === 'image_ingest' && a.ok === 1), 'MCP 审计记录了 image_ingest 成功调用', auditItems.length);
  check(auditItems.some((a) => a.tool === 'image_ingest' && a.ok === 0), 'MCP 审计记录了 image_ingest 失败/越权调用', auditItems.length);

  // —— 3. 按台限流（WM_IMAGE_INGEST_HOURLY_MAX=2） ——
  console.log('3) 按台限流（WM_IMAGE_INGEST_HOURLY_MAX=2）');
  const sLim = await boot('rate-limit', { WM_IMAGE_INGEST_HOURLY_MAX: '2' });
  const limBoss = (await setupBoss(sLim)).opts;
  await sLim.call('POST', '/api/bench-views', { ...limBoss, body: { slug: 'bench-lim', title: '限流测试台' } });
  const limSess = await sLim.call('POST', '/api/mcp/sessions', { headers: { 'x-admin-token': ADMIN }, body: { name: 'lim-writer', grants: [] } });
  const limTok = limSess.json.token;
  await sLim.call('PUT', '/api/bench-views/bench-lim/mcp-grants', { ...limBoss, body: { session: 'lim-writer', tools: ['image_ingest'], note: 'lim' } });
  const r1 = await sLim.mcpCall(limTok, 'image_ingest', { bench: 'bench-lim', sha256: sha256Hex(PNG_1), size: PNG_1.length, content_base64: PNG_1.toString('base64') });
  const r2 = await sLim.mcpCall(limTok, 'image_ingest', { bench: 'bench-lim', sha256: sha256Hex(PNG_2), size: PNG_2.length, content_base64: PNG_2.toString('base64') });
  const r3 = await sLim.mcpCall(limTok, 'image_ingest', { bench: 'bench-lim', sha256: sha256Hex(PNG_3), size: PNG_3.length, content_base64: PNG_3.toString('base64') });
  check(r1.status === 200 && r2.status === 200 && r3.status === 429, '每小时上限 2 次时第 3 次入库返回 429', { r1: r1.status, r2: r2.status, r3: r3.status });

  // —— 4. 崩溃/重启后先对账恢复（reconcile-first）与明确 4xx 拒收重试（B2） ——
  console.log('4) 崩溃/重启后 pending 先回读对账恢复 + 明确 4xx 拒收重试');
  const recDbPath = join(OUT, 'reconcile', 'data', 'workbench-market.db');
  const readIngestRow = (sha) => {
    const dbh = new DatabaseSync(recDbPath, { readOnly: true });
    try {
      return dbh.prepare('SELECT sha256, relative_path, status FROM bench_image_ingests WHERE sha256 = ?').get(sha) ?? null;
    } finally {
      dbh.close();
    }
  };

  const sRec1 = await boot('reconcile');
  const recBoss = (await setupBoss(sRec1)).opts;
  await sRec1.call('POST', '/api/bench-views', { ...recBoss, body: { slug: 'bench-rec', title: '对账恢复台' } });
  const recSess = await sRec1.call('POST', '/api/mcp/sessions', { headers: { 'x-admin-token': ADMIN }, body: { name: 'rec-writer', grants: [] } });
  const recTok = recSess.json.token;
  await sRec1.call('PUT', '/api/bench-views/bench-rec/mcp-grants', { ...recBoss, body: { session: 'rec-writer', tools: ['image_ingest'], note: 'rec' } });

  // 4a) 错 sha256 在碰图库前即 400 拒收，图库零请求
  const logBeforeBad = galleryLog.length;
  const mpWrongSha = makeMultipart({ sha256: 'f'.repeat(64), filename: 'wrong.png' }, { field: 'file', filename: 'wrong.png', buf: PNG_4, type: 'image/png' });
  const wrongShaRes = await sRec1.call('POST', '/api/mcp-rest/benches/bench-rec/images', {
    token: recTok, headers: { 'content-type': `multipart/form-data; boundary=${mpWrongSha.boundary}` }, raw: mpWrongSha.body,
  });
  check(wrongShaRes.status === 400 && galleryLog.length === logBeforeBad, '对账台错 sha256 返回 400 且不触碰图库', { status: wrongShaRes.status, calls: galleryLog.length - logBeforeBad });

  // 4b) REST 链路：PUT 201 写入图库后回读断连 → 502 + SQLite 持久留 pending → 重启服务 + 恢复图库 → 同 sha256 重试先 GET 对账转 confirmed，PUT 次数保持 1
  const png4Sha = sha256Hex(PNG_4);
  dropReadbackMatches.add('drop-rest');
  const mpDropRest = makeMultipart({ sha256: png4Sha, filename: 'drop-rest.png' }, { field: 'file', filename: 'drop-rest.png', buf: PNG_4, type: 'image/png' });
  const dropRestRes = await sRec1.call('POST', '/api/mcp-rest/benches/bench-rec/images', {
    token: recTok, headers: { 'content-type': `multipart/form-data; boundary=${mpDropRest.boundary}` }, raw: mpDropRest.body,
  });
  const pendingRowRest = readIngestRow(png4Sha);
  const relDropRest = pendingRowRest?.relative_path;
  const putCountDropRest1 = galleryLog.filter((x) => x.method === 'PUT' && x.path === `/${relDropRest}`).length;
  check(
    dropRestRes.status === 502 && pendingRowRest?.status === 'pending' && putCountDropRest1 === 1,
    'REST 上传 PUT 成功但回读断连时返回 502 且 SQLite 持久记录 pending',
    { status: dropRestRes.status, row: pendingRowRest, puts: putCountDropRest1 },
  );

  // 模拟市场服务进程重启并恢复图库连通
  await sRec1.stop();
  dropReadbackMatches.delete('drop-rest');
  const sRec2 = await boot('reconcile');
  const logBeforeRestRetry = galleryLog.length;
  const retryRestRes = await sRec2.call('POST', '/api/mcp-rest/benches/bench-rec/images', {
    token: recTok, headers: { 'content-type': `multipart/form-data; boundary=${mpDropRest.boundary}` }, raw: mpDropRest.body,
  });
  const afterRestRetryOps = galleryLog.slice(logBeforeRestRetry);
  const confirmedRowRest = readIngestRow(png4Sha);
  const putCountDropRest2 = galleryLog.filter((x) => x.method === 'PUT' && x.path === `/${relDropRest}`).length;
  check(
    retryRestRes.status === 200 &&
    retryRestRes.json?.duplicate === true &&
    retryRestRes.json?.relative_path === relDropRest &&
    afterRestRetryOps.length === 1 &&
    afterRestRetryOps[0].method === 'GET' &&
    afterRestRetryOps[0].path === `/${relDropRest}` &&
    putCountDropRest2 === 1 &&
    confirmedRowRest?.status === 'confirmed',
    '服务重启后 REST 重试先发 GET 回读对账转 confirmed，不重复 PUT（总 PUT=1）',
    { status: retryRestRes.status, body: retryRestRes.json, ops: afterRestRetryOps, puts: putCountDropRest2, row: confirmedRowRest },
  );

  // 4c) MCP 链路：PUT 201 写入图库后回读断连 → 502 + pending → 重启服务 + 恢复图库 → MCP 重试先 GET 对账转 confirmed，总 PUT=1
  const png5Sha = sha256Hex(PNG_5);
  dropReadbackMatches.add('drop-mcp');
  const dropMcpRes = await sRec2.mcpCall(recTok, 'image_ingest', {
    bench: 'bench-rec', sha256: png5Sha, size: PNG_5.length, filename: 'drop-mcp.png', content_base64: PNG_5.toString('base64'),
  });
  const pendingRowMcp = readIngestRow(png5Sha);
  const relDropMcp = pendingRowMcp?.relative_path;
  const putCountDropMcp1 = galleryLog.filter((x) => x.method === 'PUT' && x.path === `/${relDropMcp}`).length;
  check(
    dropMcpRes.status === 502 && pendingRowMcp?.status === 'pending' && putCountDropMcp1 === 1,
    'MCP 上传 PUT 成功但回读断连时返回 502 且 SQLite 持久记录 pending',
    { status: dropMcpRes.status, row: pendingRowMcp, puts: putCountDropMcp1 },
  );

  await sRec2.stop();
  dropReadbackMatches.delete('drop-mcp');
  const sRec3 = await boot('reconcile');
  const logBeforeMcpRetry = galleryLog.length;
  const retryMcpRes = await sRec3.mcpCall(recTok, 'image_ingest', { bench: 'bench-rec', sha256: png5Sha });
  const afterMcpRetryOps = galleryLog.slice(logBeforeMcpRetry);
  const confirmedRowMcp = readIngestRow(png5Sha);
  const putCountDropMcp2 = galleryLog.filter((x) => x.method === 'PUT' && x.path === `/${relDropMcp}`).length;
  check(
    retryMcpRes.status === 200 &&
    retryMcpRes.json?.duplicate === true &&
    retryMcpRes.json?.relative_path === relDropMcp &&
    afterMcpRetryOps.length === 1 &&
    afterMcpRetryOps[0].method === 'GET' &&
    afterMcpRetryOps[0].path === `/${relDropMcp}` &&
    putCountDropMcp2 === 1 &&
    confirmedRowMcp?.status === 'confirmed',
    '服务重启后 MCP 重试先发 GET 回读对账转 confirmed，不重复 PUT（总 PUT=1）',
    { status: retryMcpRes.status, body: retryMcpRes.json, ops: afterMcpRetryOps, puts: putCountDropMcp2, row: confirmedRowMcp },
  );

  // 4d) 图库 PUT 明确 4xx（403）拒绝 → 返回 502 并清除 pending → 恢复后重试正常新建入库（201, confirmed）
  const png6Sha = sha256Hex(PNG_6);
  refusePutMatches.add('refuse-403');
  const mpRefuse = makeMultipart({ sha256: png6Sha, filename: 'refuse-403.png' }, { field: 'file', filename: 'refuse-403.png', buf: PNG_6, type: 'image/png' });
  const refuseRes = await sRec3.call('POST', '/api/mcp-rest/benches/bench-rec/images', {
    token: recTok, headers: { 'content-type': `multipart/form-data; boundary=${mpRefuse.boundary}` }, raw: mpRefuse.body,
  });
  const rowAfterRefuse = readIngestRow(png6Sha);
  check(
    refuseRes.status === 502 && rowAfterRefuse === null,
    '图库明确 403 拒绝 PUT 时返回 502 并清除 pending 记录',
    { status: refuseRes.status, row: rowAfterRefuse },
  );

  refusePutMatches.delete('refuse-403');
  const retryAfterRefuse = await sRec3.call('POST', '/api/mcp-rest/benches/bench-rec/images', {
    token: recTok, headers: { 'content-type': `multipart/form-data; boundary=${mpRefuse.boundary}` }, raw: mpRefuse.body,
  });
  const rowAfterRecovery = readIngestRow(png6Sha);
  check(
    retryAfterRefuse.status === 201 &&
    retryAfterRefuse.json?.duplicate === false &&
    rowAfterRecovery?.status === 'confirmed',
    '明确 4xx 清除 pending 后图库恢复，重试正常完成 PUT + GET 入库并转 confirmed',
    { status: retryAfterRefuse.status, body: retryAfterRefuse.json, row: rowAfterRecovery },
  );
} finally {
  for (const inst of running) await inst.stop();
  gallery.close();
  rmSync(OUT, { recursive: true, force: true });
}

console.log(`\nbench-image-ingest-test: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
