/**
 * 前端构建产物（/assets/ 下的脚本、样式、字体）怎么发给浏览器。
 *
 * 构建出来的文件名都带内容指纹，内容一变名字就变。所以浏览器装过一次就能一直留着，打开页面时不用逐个回来问一遍；
 * 登录后才拿得到，只许浏览器自己存。脚本和样式压缩了再传（第三方组件那一块两兆多，压完七百多 KB），第一次要的时候压，压好留在内存里。
 * 不认压缩的、字体、压不了的，都交给后面的静态托管原样发。
 */
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import express from 'express';

const gzipAsync = promisify(gzip);
/** 只认一段文件名：带斜杠的、编码过的一律不在这里读盘 */
const TEXT = /^\/[\w.-]+\.(js|css|svg)$/;
const KEEP = 'private, max-age=31536000, immutable';

export function webAssets(dir: string): express.RequestHandler[] {
  const packed = new Map<string, Promise<Buffer>>();
  const compressed: express.RequestHandler = (req, res, next) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || !TEXT.test(req.path)) return next();
    res.vary('Accept-Encoding');
    if (!req.acceptsEncodings('gzip')) return next();
    const name = req.path.slice(1);
    let body = packed.get(name);
    if (!body) packed.set(name, body = readFile(join(dir, name)).then((raw) => gzipAsync(raw, { level: 9 })));
    body.then((buf) => {
      res.set({ 'Cache-Control': KEEP, 'Content-Encoding': 'gzip', ETag: `"${name}.gz"` }).type(extname(name)).send(buf);
    }, () => { packed.delete(name); next(); }); // 没有这个文件：不记着，交给静态托管回 404
  };
  return [compressed, express.static(dir, { index: false, setHeaders: (res) => { res.setHeader('Cache-Control', KEEP); } })];
}
