/**
 * 前端构建产物怎么发出去（server/src/web-assets.ts）：装过的留一年、不再回来问；脚本和样式压缩了传；
 * 不认压缩的、字体、没有的文件，照静态托管原来的样子。用临时目录里的假文件，不碰 web/dist。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { webAssets } from '../server/src/web-assets.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const express = createRequire(join(ROOT, 'server', 'package.json'))('express');
mkdirSync(join(ROOT, 'tmp'), { recursive: true });
const box = mkdtempSync(join(ROOT, 'tmp', 'web-assets-'));
const dir = join(box, 'assets');
mkdirSync(dir);
const JS = `console.log(${JSON.stringify('第三方组件 '.repeat(4000))});\n`;
writeFileSync(join(dir, 'vendor-a1B2c3D4.js'), JS);
writeFileSync(join(dir, 'index-a1B2c3D4.css'), 'body{margin:0}\n'.repeat(200));
writeFileSync(join(dir, 'font-a1B2c3D4.woff2'), Buffer.from([1, 2, 3, 4]));
writeFileSync(join(box, 'secret.js'), 'secret\n');

const app = express();
app.use('/assets', ...webAssets(dir));
app.use((_q, r) => r.status(404).json({ error: 'not found' }));
const server = createServer(app);
await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
const { port } = server.address();
/** 不用 fetch：它自己会加 accept-encoding，还会把压缩过的正文解开，看不出线上传的是什么 */
const get = (path, headers = {}, method = 'GET') => new Promise((ok, no) => {
  request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
    const parts = []; res.on('data', (d) => parts.push(d)); res.on('end', () => ok({ status: res.statusCode, h: res.headers, body: Buffer.concat(parts) }));
  }).on('error', no).end();
});
let pass = 0, fail = 0;
const check = async (name, fn) => { try { await fn(); pass++; console.log(`✓ ${name}`); } catch (e) { fail++; console.log(`✗ ${name}\n    ${e.message.split('\n').slice(0, 6).join('\n    ')}`); } };
const GZIP = { 'accept-encoding': 'gzip, deflate' }, KEEP = 'private, max-age=31536000, immutable', VENDOR = '/assets/vendor-a1B2c3D4.js';

await check('脚本：压缩了传，解开和原文件一字不差；留一年、只许浏览器自己存', async () => {
  const r = await get(VENDOR, GZIP);
  assert.equal(r.status, 200); assert.equal(r.h['content-encoding'], 'gzip'); assert.equal(gunzipSync(r.body).toString(), JS);
  assert.ok(r.body.length < JS.length / 5, `压完还有 ${r.body.length}`); assert.equal(Number(r.h['content-length']), r.body.length);
  assert.equal(r.h['cache-control'], KEEP); assert.match(r.h['content-type'], /^application\/javascript; charset=utf-8$/i); assert.match(r.h.vary, /Accept-Encoding/);
});
await check('样式：同样压缩了传，类型照旧', async () => {
  const r = await get('/assets/index-a1B2c3D4.css', GZIP);
  assert.equal(r.status, 200); assert.equal(r.h['content-encoding'], 'gzip'); assert.match(r.h['content-type'], /^text\/css/); assert.match(gunzipSync(r.body).toString(), /^body\{margin:0\}/);
});
await check('不认压缩的（没写、写了 q=0、只认别的）：原样发，也留一年，并写明应答随这个头变', async () => {
  for (const headers of [{}, { 'accept-encoding': 'gzip;q=0' }, { 'accept-encoding': 'br' }]) {
    const r = await get(VENDOR, headers);
    assert.equal(r.status, 200); assert.equal(r.h['content-encoding'], undefined, JSON.stringify(headers)); assert.equal(r.body.toString(), JS);
    assert.equal(r.h['cache-control'], KEEP); assert.match(r.h.vary, /Accept-Encoding/);
  }
});
await check('带着上次的标记来问：304，没有正文；压缩的和原样的标记不同', async () => {
  const a = await get(VENDOR, GZIP), b = await get(VENDOR);
  assert.notEqual(a.h.etag, b.h.etag);
  const r = await get(VENDOR, { ...GZIP, 'if-none-match': a.h.etag }); assert.equal(r.status, 304); assert.equal(r.body.length, 0);
});
await check('HEAD：头和 GET 一样，没有正文', async () => {
  const r = await get(VENDOR, GZIP, 'HEAD'), g = await get(VENDOR, GZIP);
  assert.equal(r.status, 200); assert.equal(r.body.length, 0); assert.equal(r.h['content-length'], g.h['content-length']); assert.equal(r.h['content-encoding'], 'gzip');
});
await check('字体：不压，留一年', async () => {
  const r = await get('/assets/font-a1B2c3D4.woff2', GZIP);
  assert.equal(r.status, 200); assert.equal(r.h['content-encoding'], undefined); assert.deepEqual([...r.body], [1, 2, 3, 4]); assert.equal(r.h['cache-control'], KEEP);
});
await check('没有的文件：404，不留能长期缓存的头；后来有了，照常发', async () => {
  const r = await get('/assets/late-a1B2c3D4.js', GZIP); assert.equal(r.status, 404); assert.equal(r.h['cache-control'], undefined);
  writeFileSync(join(dir, 'late-a1B2c3D4.js'), 'late\n');
  const again = await get('/assets/late-a1B2c3D4.js', GZIP); assert.equal(again.status, 200); assert.equal(gunzipSync(again.body).toString(), 'late\n');
});
await check('走出目录的写法一个都拿不到外面的文件', async () => {
  for (const path of ['/assets/../secret.js', '/assets/..%2fsecret.js', '/assets/%2e%2e/secret.js', '/assets/..\\secret.js', '/assets/%2e%2e%5csecret.js', '/assets//../../secret.js']) {
    const r = await get(path, GZIP); assert.ok(r.status >= 400, `${path} ${r.status}`); assert.ok(!r.body.includes('secret\n'), path);
  }
});
await check('别的方法不接：POST 落到后面的 404', async () => { assert.equal((await get(VENDOR, GZIP, 'POST')).status, 404); });
await check('同时来十个第一次的请求：都拿到完整的内容', async () => {
  writeFileSync(join(dir, 'burst-a1B2c3D4.js'), JS);
  const all = await Promise.all(Array.from({ length: 10 }, () => get('/assets/burst-a1B2c3D4.js', GZIP)));
  assert.ok(all.every((r) => r.status === 200 && gunzipSync(r.body).toString() === JS));
});
server.close(); rmSync(box, { recursive: true, force: true });
console.log(`\n${pass} 过 ${fail} 败`);
process.exit(fail ? 1 : 0);
