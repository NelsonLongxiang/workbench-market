/**
 * 图片代取（docs/image-step1.md 第四节；属主 2026-11-23：图片只用链接，浏览器不访问图库，由市场统一代取）。
 *
 * 浏览器只请求 /api/bench-views/<台>/image?u=<格子里的原值>；判权在路由里做（先判权，再到这里取）。这里只管：
 *   · 把格子里的值还原成地址：图库内的相对路径拼上 WM_IMAGE_GALLERY_BASE，完整的 http(s) 链接照用；
 *   · 唯一保留的一条防护：解析出的地址只要有一个不是公网就不取（只有图库前缀下的除外）——保护的是市场自己和内网服务；
 *     解析一次就把连接钉到这个地址上，取的时候不再解析（防解析结果被换）；
 *   · 只发 GET、不带读者的任何请求头、不跟随跳转、限大小限时限并发；对外断开（WM_OUTBOUND=off）时不发；
 *   · 只转出 png、jpeg、webp 三种（Q4），宽高从文件头纯解析、像素 ≤ 4000 万（Q2）；进程内短时缓存。
 *   · 判权在路由里按引用判（Q9）：来源视图属于这个台、读者能读、视图里确实有这条链接，见 viewRefersImage。
 */
import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { inflateSync } from 'node:zlib';
import sharp from 'sharp';
import { outboundOff } from './outbound-gate.ts';
import { IMAGE_REF_CHARS, galleryPathOk, imageRefOk } from './bench-query.ts';
import { classifyV4, classifyV6, parseV4, parseV6 } from './url-admission.ts';

export const IMAGE_LIMITS = { refChars: IMAGE_REF_CHARS, bytes: 5 * 1024 * 1024, pixels: 40_000_000, timeoutMs: 10_000, concurrent: 8, cacheMs: 5 * 60_000, cacheBytes: 64 * 1024 * 1024 };
// 属主 2026-11-23 定 Q4：只收 PNG、JPEG、WebP；GIF、SVG 不收
const TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

export class ImageError extends Error {
  readonly http: number;
  readonly code: string;
  constructor(http: number, code: string, message: string) { super(message); this.http = http; this.code = code; }
}

/** 地址是不是公网：照登记准入那一套分类（server/src/url-admission.ts 的 classifyV4、classifyV6），只认 public 一档。
 *  回环、私网、链路本地（含云元数据 169.254.169.254）、CGNAT、文档与基准网段、组播、IPv6 的 2000::/3 以外、映射到这些的 ::ffff: 地址都不取 */
export function blockedAddress(ip: string): boolean {
  const v4 = parseV4(ip);
  if (v4 !== null) return classifyV4(v4) !== 'public';
  const v6 = parseV6(ip);
  if (v6 !== null) return classifyV6(v6).cls !== 'public';
  return true;
}
/** 完整链接在不在配置的图库前缀下（唯一的例外：图库按属主决定只绑本机回环） */
export function underGallery(u: URL, galleryBase: string | null): boolean {
  return !!galleryBase && u.href.startsWith(galleryBase);
}

/** 宽高：只从文件头纯解析（不解码），和声明的类型对不上就是 null。PNG 读 IHDR；JPEG 找 SOF 段；WebP 认 VP8、VP8L、VP8X */
export function imageSize(b: Buffer, type: string): { w: number; h: number } | null {
  if (type === 'image/png') {
    if (b.length < 24 || b.readUInt32BE(0) !== 0x89504e47 || b.readUInt32BE(4) !== 0x0d0a1a0a || b.toString('latin1', 12, 16) !== 'IHDR') return null;
    return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  }
  if (type === 'image/jpeg') {
    if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return null;
      const m = b[i + 1];
      if (m === 0xff) { i++; continue; }
      if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) { i += 2; continue; }
      if (m === 0xd9 || m === 0xda) return null; // 到了图像数据还没见到 SOF
      if ((m >= 0xc0 && m <= 0xcf) && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5) };
      i += 2 + b.readUInt16BE(i + 2);
    }
    return null;
  }
  if (type === 'image/webp') {
    if (b.length < 30 || b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WEBP') return null;
    const chunk = b.toString('latin1', 12, 16);
    if (chunk === 'VP8 ' && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
    if (chunk === 'VP8L' && b[20] === 0x2f) return { w: 1 + (((b[22] & 0x3f) << 8) | b[21]), h: 1 + (((b[24] & 0x0f) << 10) | (b[23] << 2) | ((b[22] & 0xc0) >> 6)) };
    if (chunk === 'VP8X') return { w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3) };
    return null;
  }
  return null;
}

/** Q9 按引用判的「确实引用」：读者照这组视图、版本、筛选参数渲染出来的结果里，某个 image 类型的列有这条链接 */
export function viewRefersImage(rendered: { blocks?: unknown[] } | null | undefined, ref: string): boolean {
  for (const blk of rendered?.blocks ?? []) {
    const data = (blk as { data?: { columns?: { name: string; type: string }[]; rows?: Record<string, unknown>[] } } | null)?.data;
    const cols = (data?.columns ?? []).filter((c) => c?.type === 'image').map((c) => c.name);
    if (cols.length && (data?.rows ?? []).some((row) => cols.some((n) => row?.[n] === ref))) return true;
  }
  return false;
}

/** 钉址用的 lookup：连接只用判过的地址，不再解析（防 DNS 重绑定）；连接层要整组地址（all）时也只给这一个 */
export function pinnedLookup(pin: { address: string; family: number }) {
  return (_h: string, o: { all?: boolean } | number | undefined, cb: (e: Error | null, a: unknown, f?: number) => void): void =>
    (typeof o === 'object' && o?.all ? cb(null, [{ address: pin.address, family: pin.family }]) : cb(null, pin.address, pin.family));
}

/** 格子里的值 → 要取的地址。相对路径要有图库前缀 */
export function resolveImageRef(ref: string, galleryBase: string | null): URL {
  if (!imageRefOk(ref)) throw new ImageError(400, 'image_ref_invalid', '图片须为 http(s) 链接或图库内的相对路径');
  if (/^https?:\/\//i.test(ref)) {
    const full = new URL(ref);
    // 图库前缀下的完整链接，前缀之后的部分照相对路径的规矩核（..、%2f 不许拐出前缀）
    if (galleryBase && underGallery(full, galleryBase) && !galleryPathOk(full.href.slice(galleryBase.length))) throw new ImageError(400, 'image_ref_invalid', '图片路径出了图库范围');
    return full;
  }
  if (!galleryBase) throw new ImageError(400, 'image_gallery_unset', '没有配图库地址（WM_IMAGE_GALLERY_BASE），相对路径的图片取不了');
  const u = new URL(ref, galleryBase);
  if (!u.href.startsWith(galleryBase)) throw new ImageError(400, 'image_ref_invalid', '图片路径出了图库范围');
  return u;
}

type Got = { type: string; body: Buffer };
const cache = new Map<string, { at: number; got: Got }>();
let cacheBytes = 0;
let running = 0;

function fromCache(key: string, now: number): Got | null {
  const hit = cache.get(key);
  if (!hit) return null;
  if (now - hit.at > IMAGE_LIMITS.cacheMs) { cache.delete(key); cacheBytes -= hit.got.body.length; return null; }
  return hit.got;
}
function toCache(key: string, got: Got, now: number): void {
  if (got.body.length > IMAGE_LIMITS.cacheBytes) return;
  for (const [k, v] of cache) { if (cacheBytes + got.body.length <= IMAGE_LIMITS.cacheBytes) break; cache.delete(k); cacheBytes -= v.got.body.length; }
  cache.set(key, { at: now, got }); cacheBytes += got.body.length;
}
/** 测试用：清缓存 */
export function clearImageCache(): void { cache.clear(); cacheBytes = 0; }

/** 解析主机名；解析出的地址只要有一个不是公网就拒（图库前缀下的除外）。返回要钉住的地址：取的时候直接连它，不再解析 */
async function pinAddress(u: URL, galleryBase: string | null): Promise<{ address: string; family: number }> {
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const isGallery = underGallery(u, galleryBase);
  const all = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true, verbatim: true });
  if (!all.length) throw new ImageError(502, 'image_fetch_failed', '图片地址解析不出来');
  if (!isGallery && all.some((a) => blockedAddress(a.address))) throw new ImageError(400, 'image_address_blocked', '图片地址指向本机或内网，不取');
  return all[0];
}

function get(u: URL, pin: { address: string; family: number }): Promise<Got> {
  return new Promise((resolve, reject) => {
    const req = (u.protocol === 'https:' ? httpsRequest : httpRequest)(u, {
      method: 'GET',
      headers: { accept: 'image/png, image/jpeg, image/webp', 'user-agent': 'workbench-market-image' },
      lookup: pinnedLookup(pin),
      timeout: IMAGE_LIMITS.timeoutMs,
    } as never, (res: IncomingMessage) => {
      const status = res.statusCode ?? 0;
      if (status !== 200) { res.resume(); return reject(new ImageError(502, 'image_fetch_failed', status >= 300 && status < 400 ? '图片地址要跳转，不跟' : `图片地址回了 ${status}`)); }
      const type = String(res.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
      if (!TYPES.has(type)) { res.resume(); return reject(new ImageError(415, 'image_type_unsupported', '只认 PNG、JPEG、WebP')); }
      const chunks: Buffer[] = []; let n = 0;
      res.on('data', (c: Buffer) => { n += c.length; if (n > IMAGE_LIMITS.bytes) { req.destroy(); reject(new ImageError(502, 'image_too_large', '图片超过 5 MB')); } else chunks.push(c); });
      res.on('end', () => {
        const body = Buffer.concat(chunks);
        const size = imageSize(body, type);
        if (!size || !size.w || !size.h) return reject(new ImageError(415, 'image_unreadable', '内容不是声明的图片格式'));
        if (size.w * size.h > IMAGE_LIMITS.pixels) return reject(new ImageError(502, 'image_too_many_pixels', '图片超过 4000 万像素'));
        resolve({ type, body });
      });
      res.on('error', () => reject(new ImageError(502, 'image_fetch_failed', '图片取到一半断了')));
    });
    const deadline = setTimeout(() => { req.destroy(); reject(new ImageError(504, 'image_timeout', '取图超时')); }, IMAGE_LIMITS.timeoutMs);
    req.on('timeout', () => { req.destroy(); reject(new ImageError(504, 'image_timeout', '取图超时')); });
    req.on('error', (e) => reject(e instanceof ImageError ? e : new ImageError(502, 'image_fetch_failed', '图片取不到')));
    req.on('close', () => clearTimeout(deadline));
    req.end();
  });
}

/** 取一张图（路由已判过权）。出错抛 ImageError */
export async function fetchImage(ref: string, galleryBase: string | null, now = Date.now()): Promise<Got> {
  const u = resolveImageRef(ref, galleryBase);
  const key = u.href;
  const hit = fromCache(key, now);
  if (hit) return hit;
  if (outboundOff()) throw new ImageError(503, 'image_outbound_off', '图片暂不可用（对外已断开）');
  if (running >= IMAGE_LIMITS.concurrent) throw new ImageError(503, 'image_busy', '取图的人太多，稍后再试');
  running++;
  try {
    // 解析也算在 10 秒里：慢解析器不能一直占着并发名额
    let timer: ReturnType<typeof setTimeout> | undefined;
    const pin = await Promise.race([pinAddress(u, galleryBase), new Promise<never>((_r, reject) => { timer = setTimeout(() => reject(new ImageError(504, 'image_timeout', '解析图片地址超时')), IMAGE_LIMITS.timeoutMs); })]).finally(() => clearTimeout(timer));
    const got = await get(u, pin);
    toCache(key, got, now);
    return got;
  } finally { running--; }
}

// ---------- #1114 图片入库：真解码校验 + 图库上传 + 回读 sha256 核对 ----------

export type DecodedImage = {
  mime: 'image/png' | 'image/jpeg' | 'image/webp';
  ext: 'png' | 'jpg' | 'webp';
  width: number;
  height: number;
};

const CRC32_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const PNG_BIT_DEPTHS: Record<number, readonly number[]> = {
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
};
const PNG_CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const ADAM7_PASSES: readonly [number, number, number, number][] = [
  [0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2],
];

/** 真解码校验 PNG：逐 chunk 核 CRC32、IHDR 参数、zlib 解压 IDAT 并核扫描线字节数与 filter 类型 */
function decodePng(b: Buffer): { width: number; height: number } {
  if (b.length < 33 || b.readUInt32BE(0) !== 0x89504e47 || b.readUInt32BE(4) !== 0x0d0a1a0a) {
    throw new ImageError(415, 'image_decode_failed', 'PNG 图片解码失败：文件头不合法');
  }
  let off = 8;
  let ihdr: { w: number; h: number; bitDepth: number; colorType: number; interlace: number } | null = null;
  let hasPlte = false;
  let seenIend = false;
  const idats: Buffer[] = [];
  while (off < b.length) {
    if (seenIend) throw new ImageError(415, 'image_decode_failed', 'PNG 图片解码失败：IEND 之后有多余字节');
    if (off + 12 > b.length) throw new ImageError(415, 'image_decode_failed', 'PNG 图片解码失败：chunk 被截断');
    const len = b.readUInt32BE(off);
    if (len > 0x7fffffff || off + 12 + len > b.length) throw new ImageError(415, 'image_decode_failed', 'PNG 图片解码失败：chunk 长度越界');
    const type = b.toString('latin1', off + 4, off + 8);
    const data = b.subarray(off + 8, off + 8 + len);
    const expectedCrc = b.readUInt32BE(off + 8 + len);
    if (crc32(b.subarray(off + 4, off + 8 + len)) !== expectedCrc) {
      throw new ImageError(415, 'image_decode_failed', `PNG 图片解码失败：${type} chunk CRC 校验不通过`);
    }
    if (!ihdr) {
      if (type !== 'IHDR' || len !== 13) throw new ImageError(415, 'image_decode_failed', 'PNG 图片解码失败：缺少合法 IHDR');
      const w = data.readUInt32BE(0);
      const h = data.readUInt32BE(4);
      const bitDepth = data[8];
      const colorType = data[9];
      const compression = data[10];
      const filter = data[11];
      const interlace = data[12];
      if (!w || !h) throw new ImageError(415, 'image_unreadable', 'PNG 宽高必须大于 0');
      if (w * h > IMAGE_LIMITS.pixels) throw new ImageError(413, 'image_too_many_pixels', '图片超过 4000 万像素');
      if (compression !== 0 || filter !== 0 || (interlace !== 0 && interlace !== 1) || !(PNG_BIT_DEPTHS[colorType]?.includes(bitDepth))) {
        throw new ImageError(415, 'image_decode_failed', 'PNG 图片解码失败：IHDR 参数不合法');
      }
      ihdr = { w, h, bitDepth, colorType, interlace };
    } else if (type === 'IHDR') {
      throw new ImageError(415, 'image_decode_failed', 'PNG 图片解码失败：重复的 IHDR');
    } else if (type === 'PLTE') {
      if (len === 0 || len % 3 !== 0 || len > 768) throw new ImageError(415, 'image_decode_failed', 'PNG 图片解码失败：PLTE 长度不合法');
      hasPlte = true;
    } else if (type === 'IDAT') {
      idats.push(data);
    } else if (type === 'IEND') {
      if (len !== 0) throw new ImageError(415, 'image_decode_failed', 'PNG 图片解码失败：IEND 非空');
      seenIend = true;
    }
    off += 12 + len;
  }
  if (!ihdr || !seenIend || !idats.length) throw new ImageError(415, 'image_decode_failed', 'PNG 图片解码失败：缺少 IDAT 或 IEND');
  if (ihdr.colorType === 3 && !hasPlte) throw new ImageError(415, 'image_decode_failed', 'PNG 图片解码失败：索引色图缺少 PLTE');
  const bppBits = PNG_CHANNELS[ihdr.colorType] * ihdr.bitDepth;
  const passSpecs: { rows: number; rowBytes: number }[] = [];
  if (ihdr.interlace === 0) {
    passSpecs.push({ rows: ihdr.h, rowBytes: 1 + Math.ceil((ihdr.w * bppBits) / 8) });
  } else {
    for (const [sx, sy, dx, dy] of ADAM7_PASSES) {
      const pw = Math.ceil((ihdr.w - sx) / dx);
      const ph = Math.ceil((ihdr.h - sy) / dy);
      if (pw > 0 && ph > 0) passSpecs.push({ rows: ph, rowBytes: 1 + Math.ceil((pw * bppBits) / 8) });
    }
  }
  let expectedRaw = 0;
  for (const p of passSpecs) expectedRaw += p.rows * p.rowBytes;
  // 像素 ≤ 4000 万，单像素最多 8 字节 + filter 字节；硬封上限防解压炸弹
  const maxRaw = Math.min(expectedRaw + 1, 340 * 1024 * 1024);
  let raw: Buffer;
  try {
    raw = inflateSync(Buffer.concat(idats), { maxOutputLength: maxRaw });
  } catch {
    throw new ImageError(415, 'image_decode_failed', 'PNG 图片解码失败：IDAT 解压失败');
  }
  if (raw.length !== expectedRaw) {
    throw new ImageError(415, 'image_decode_failed', 'PNG 图片解码失败：解码像素流长度与尺寸不符');
  }
  let pos = 0;
  for (const p of passSpecs) {
    for (let r = 0; r < p.rows; r++) {
      if (raw[pos] > 4) throw new ImageError(415, 'image_decode_failed', 'PNG 图片解码失败：扫描线滤波类型不合法');
      pos += p.rowBytes;
    }
  }
  return { width: ihdr.w, height: ihdr.h };
}

/** 结构与扫描流校验 JPEG：核 SOI、DQT、SOF、SOS、熵编码段和 EOI，拒截断/仅文件头伪造 */
function decodeJpeg(b: Buffer): { width: number; height: number } {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) {
    throw new ImageError(415, 'image_decode_failed', 'JPEG 图片解码失败：缺少 SOI');
  }
  let i = 2;
  let width = 0;
  let height = 0;
  let sofComps = 0;
  let hasDqt = false;
  let hasDht = false;
  let hasSos = false;
  let hasEoi = false;
  while (i < b.length) {
    if (b[i] !== 0xff) throw new ImageError(415, 'image_decode_failed', 'JPEG 图片解码失败：标记同步错位');
    while (i < b.length && b[i] === 0xff) i++;
    if (i >= b.length) break;
    const marker = b[i++];
    if (marker === 0xd9) { hasEoi = true; break; }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    if (i + 2 > b.length) throw new ImageError(415, 'image_decode_failed', 'JPEG 图片解码失败：段长度被截断');
    const segLen = b.readUInt16BE(i);
    if (segLen < 2 || i + segLen > b.length) throw new ImageError(415, 'image_decode_failed', 'JPEG 图片解码失败：段数据越界');
    const segStart = i + 2;
    if (marker === 0xdb) {
      if (segLen < 67) throw new ImageError(415, 'image_decode_failed', 'JPEG 图片解码失败：DQT 长度不合法');
      hasDqt = true;
    } else if (marker === 0xc4) {
      if (segLen < 19) throw new ImageError(415, 'image_decode_failed', 'JPEG 图片解码失败：DHT 长度不合法');
      hasDht = true;
    } else if (marker >= 0xc0 && marker <= 0xc3) {
      if (segLen < 8) throw new ImageError(415, 'image_decode_failed', 'JPEG 图片解码失败：SOF 长度不合法');
      const precision = b[segStart];
      const h = b.readUInt16BE(segStart + 1);
      const w = b.readUInt16BE(segStart + 3);
      const nf = b[segStart + 5];
      if ((precision !== 8 && precision !== 12) || !w || !h || (nf !== 1 && nf !== 3 && nf !== 4) || segLen !== 8 + nf * 3) {
        throw new ImageError(415, 'image_decode_failed', 'JPEG 图片解码失败：SOF 参数不合法');
      }
      if (w * h > IMAGE_LIMITS.pixels) throw new ImageError(413, 'image_too_many_pixels', '图片超过 4000 万像素');
      for (let c = 0; c < nf; c++) {
        const hv = b[segStart + 6 + c * 3 + 1];
        if (((hv >> 4) & 0x0f) === 0 || (hv & 0x0f) === 0) {
          throw new ImageError(415, 'image_decode_failed', 'JPEG 图片解码失败：采样因子为 0');
        }
      }
      width = w;
      height = h;
      sofComps = nf;
    } else if (marker === 0xda) {
      if (!width || !height || !hasDqt || !hasDht) throw new ImageError(415, 'image_decode_failed', 'JPEG 图片解码失败：SOS 前缺少 SOF、DQT 或 DHT');
      const ns = b[segStart];
      if (ns < 1 || ns > sofComps || segLen !== 6 + ns * 2) {
        throw new ImageError(415, 'image_decode_failed', 'JPEG 图片解码失败：SOS 参数不合法');
      }
      i += segLen;
      let entropyBytes = 0;
      let foundNext = false;
      while (i < b.length) {
        if (b[i] === 0xff) {
          if (i + 1 >= b.length) throw new ImageError(415, 'image_decode_failed', 'JPEG 图片解码失败：扫描流截断');
          const next = b[i + 1];
          if (next === 0x00) { entropyBytes += 2; i += 2; continue; }
          if (next === 0xff) { i++; continue; }
          if (next >= 0xd0 && next <= 0xd7) { i += 2; continue; } // RSTn
          foundNext = true;
          break;
        }
        entropyBytes++;
        i++;
      }
      if (!foundNext || entropyBytes === 0) throw new ImageError(415, 'image_decode_failed', 'JPEG 图片解码失败：缺少扫描数据或结束标记');
      hasSos = true;
      continue;
    }
    i += segLen;
  }
  if (!width || !height || !hasDqt || !hasSos || !hasEoi) {
    throw new ImageError(415, 'image_decode_failed', 'JPEG 图片解码失败：缺少必需的图像帧、扫描数据或 EOI');
  }
  return { width, height };
}

/** 结构与帧流校验 WebP：核 RIFF 尺寸、子 chunk 边界，以及 VP8/VP8L 帧载荷（拒仅 VP8X 头的伪造文件） */
function decodeWebp(b: Buffer): { width: number; height: number } {
  if (b.length < 20 || b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WEBP') {
    throw new ImageError(415, 'image_decode_failed', 'WebP 图片解码失败：RIFF/WEBP 文件头不合法');
  }
  const riffSize = b.readUInt32LE(4);
  if (riffSize < 12 || 8 + riffSize > b.length) {
    throw new ImageError(415, 'image_decode_failed', 'WebP 图片解码失败：RIFF 长度越界');
  }
  const end = 8 + riffSize;
  let off = 12;
  let width = 0;
  let height = 0;
  let hasFrame = false;
  while (off < end) {
    if (off + 8 > end) throw new ImageError(415, 'image_decode_failed', 'WebP 图片解码失败：子 chunk 截断');
    const fourcc = b.toString('latin1', off, off + 4);
    const size = b.readUInt32LE(off + 4);
    const dataStart = off + 8;
    const dataEnd = dataStart + size;
    if (dataEnd > end) throw new ImageError(415, 'image_decode_failed', `WebP 图片解码失败：${fourcc} 越界`);
    const payload = b.subarray(dataStart, dataEnd);
    if (fourcc === 'VP8 ') {
      if (payload.length < 10) throw new ImageError(415, 'image_decode_failed', 'WebP 图片解码失败：VP8 帧过短');
      const frameTag = payload[0] | (payload[1] << 8) | (payload[2] << 16);
      const isKeyframe = (frameTag & 1) === 0;
      const firstPartSize = frameTag >>> 5;
      if (!isKeyframe || payload[3] !== 0x9d || payload[4] !== 0x01 || payload[5] !== 0x2a) {
        throw new ImageError(415, 'image_decode_failed', 'WebP 图片解码失败：VP8 关键帧签名不合法');
      }
      const w = payload.readUInt16LE(6) & 0x3fff;
      const h = payload.readUInt16LE(8) & 0x3fff;
      if (!w || !h || firstPartSize <= 0 || 10 + firstPartSize > payload.length) {
        throw new ImageError(415, 'image_decode_failed', 'WebP 图片解码失败：VP8 分区载荷不完整');
      }
      if (!width) { width = w; height = h; }
      hasFrame = true;
    } else if (fourcc === 'VP8L') {
      if (payload.length <= 5 || payload[0] !== 0x2f) {
        throw new ImageError(415, 'image_decode_failed', 'WebP 图片解码失败：VP8L 签名或长度不合法');
      }
      const bits = payload.readUInt32LE(1);
      const w = (bits & 0x3fff) + 1;
      const h = ((bits >>> 14) & 0x3fff) + 1;
      const version = (bits >>> 29) & 0x7;
      if (version !== 0 || !w || !h) {
        throw new ImageError(415, 'image_decode_failed', 'WebP 图片解码失败：VP8L 参数不合法');
      }
      if (!width) { width = w; height = h; }
      hasFrame = true;
    } else if (fourcc === 'VP8X') {
      if (payload.length !== 10 || (payload[0] & 0xc1) !== 0) {
        throw new ImageError(415, 'image_decode_failed', 'WebP 图片解码失败：VP8X 扩展头不合法');
      }
      width = 1 + payload.readUIntLE(4, 3);
      height = 1 + payload.readUIntLE(7, 3);
    }
    off = dataEnd + (size & 1);
  }
  if (!width || !height || !hasFrame) {
    throw new ImageError(415, 'image_decode_failed', 'WebP 图片解码失败：缺少有效图像帧数据');
  }
  if (width * height > IMAGE_LIMITS.pixels) {
    throw new ImageError(413, 'image_too_many_pixels', '图片超过 4000 万像素');
  }
  return { width, height };
}

/**
 * 经 sharp（libvips + libpng / libjpeg-turbo / libwebp）完整解码像素流：
 * 真正解完所有像素到原始缓冲区，校验格式、宽高、像素上限（≤4000 万）及解出字节数。
 */
async function fullDecodePixels(
  buf: Buffer,
  expectedFormat: 'png' | 'jpeg' | 'webp',
): Promise<{ width: number; height: number }> {
  let meta: { format?: string; width?: number; height?: number };
  try {
    meta = await sharp(buf, { failOn: 'warning', limitInputPixels: IMAGE_LIMITS.pixels }).metadata();
  } catch (e: unknown) {
    const msg = String((e as Error)?.message ?? e);
    if (/pixel limit|exceeds pixel/i.test(msg)) {
      throw new ImageError(413, 'image_too_many_pixels', '图片超过 4000 万像素');
    }
    throw new ImageError(415, 'image_decode_failed', `${expectedFormat.toUpperCase()} 图片完整解码失败：${msg.slice(0, 120)}`);
  }
  if (meta.format !== expectedFormat) {
    throw new ImageError(415, 'image_decode_failed', `图片实际格式与文件头不符（期望 ${expectedFormat}）`);
  }
  const mw = meta.width ?? 0;
  const mh = meta.height ?? 0;
  if (!mw || !mh) throw new ImageError(415, 'image_unreadable', '图片宽高必须大于 0');
  if (mw * mh > IMAGE_LIMITS.pixels) throw new ImageError(413, 'image_too_many_pixels', '图片超过 4000 万像素');
  try {
    const { data, info } = await sharp(buf, { failOn: 'warning', limitInputPixels: IMAGE_LIMITS.pixels })
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (!info.width || !info.height) throw new ImageError(415, 'image_unreadable', '图片宽高必须大于 0');
    if (info.width * info.height > IMAGE_LIMITS.pixels) {
      throw new ImageError(413, 'image_too_many_pixels', '图片超过 4000 万像素');
    }
    const expectedBytes = info.width * info.height * info.channels;
    if (expectedBytes <= 0 || data.length !== expectedBytes) {
      throw new ImageError(415, 'image_decode_failed', `${expectedFormat.toUpperCase()} 图片完整像素解码长度与尺寸不符`);
    }
    return { width: info.width, height: info.height };
  } catch (e: unknown) {
    if (e instanceof ImageError) throw e;
    const msg = String((e as Error)?.message ?? e);
    if (/pixel limit|exceeds pixel/i.test(msg)) {
      throw new ImageError(413, 'image_too_many_pixels', '图片超过 4000 万像素');
    }
    throw new ImageError(415, 'image_decode_failed', `${expectedFormat.toUpperCase()} 图片完整像素流解码失败`);
  }
}

/** 图片入库用：限制大小（≤5MB）、像素（≤4000 万）、格式（仅 PNG/JPEG/WebP），并完整解码像素流确认不是伪造或损坏文件 */
export async function decodeAndValidateImage(buf: Buffer): Promise<DecodedImage> {
  if (!buf.length) throw new ImageError(400, 'image_empty', '图片内容为空');
  if (buf.length > IMAGE_LIMITS.bytes) throw new ImageError(413, 'image_too_large', '图片超过 5 MB 上限');
  if (buf.length >= 8 && buf.readUInt32BE(0) === 0x89504e47 && buf.readUInt32BE(4) === 0x0d0a1a0a) {
    decodePng(buf);
    const { width, height } = await fullDecodePixels(buf, 'png');
    return { mime: 'image/png', ext: 'png', width, height };
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    // 先做头尺寸快检拦截像素炸弹，再走 libjpeg-turbo 完整像素流解码
    const header = imageSize(buf, 'image/jpeg');
    if (header && header.w * header.h > IMAGE_LIMITS.pixels) {
      throw new ImageError(413, 'image_too_many_pixels', '图片超过 4000 万像素');
    }
    decodeJpeg(buf);
    const { width, height } = await fullDecodePixels(buf, 'jpeg');
    return { mime: 'image/jpeg', ext: 'jpg', width, height };
  }
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') {
    const header = imageSize(buf, 'image/webp');
    if (header && header.w * header.h > IMAGE_LIMITS.pixels) {
      throw new ImageError(413, 'image_too_many_pixels', '图片超过 4000 万像素');
    }
    decodeWebp(buf);
    const { width, height } = await fullDecodePixels(buf, 'webp');
    return { mime: 'image/webp', ext: 'webp', width, height };
  }
  throw new ImageError(415, 'image_type_unsupported', '只收 PNG、JPEG、WebP 图片');
}

export interface GalleryUploadOptions {
  uploadBase: string;
  uploadToken: string | null;
}

/** 经主机内图库接口上传图片（PUT <uploadBase><relativePath>）。凭据只由服务端附带，不进日志与错误信息 */
export async function uploadToGallery(relativePath: string, body: Buffer, mime: string, sha256: string, opts: GalleryUploadOptions): Promise<void> {
  if (!galleryPathOk(relativePath)) throw new ImageError(400, 'image_ref_invalid', '图片目标路径不合法');
  const u = new URL(relativePath, opts.uploadBase);
  if (!u.href.startsWith(opts.uploadBase)) throw new ImageError(400, 'image_ref_invalid', '图片目标路径出了图库范围');
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pin = await Promise.race([
    pinAddress(u, opts.uploadBase),
    new Promise<never>((_r, reject) => { timer = setTimeout(() => reject(new ImageError(504, 'image_timeout', '解析图库上传地址超时')), IMAGE_LIMITS.timeoutMs); }),
  ]).finally(() => clearTimeout(timer));
  await new Promise<void>((resolve, reject) => {
    const headers: Record<string, string> = {
      'content-type': mime,
      'content-length': String(body.length),
      'x-content-sha256': sha256,
      'user-agent': 'workbench-market-image-ingest',
    };
    if (opts.uploadToken) headers.authorization = `Bearer ${opts.uploadToken}`;
    const req = (u.protocol === 'https:' ? httpsRequest : httpRequest)(u, {
      method: 'PUT',
      headers,
      lookup: pinnedLookup(pin),
      timeout: IMAGE_LIMITS.timeoutMs,
    } as never, (res: IncomingMessage) => {
      const status = res.statusCode ?? 0;
      res.resume();
      if (status === 200 || status === 201 || status === 204) return resolve();
      if (status >= 400 && status < 500) {
        return reject(new ImageError(502, 'image_gallery_upload_refused', `图库上传接口明确拒绝（HTTP ${status}）`));
      }
      reject(new ImageError(502, 'image_gallery_upload_failed', status >= 300 && status < 400 ? '图库上传接口要跳转，不跟' : `图库上传接口回了 ${status}`));
    });
    const deadline = setTimeout(() => { req.destroy(); reject(new ImageError(504, 'image_timeout', '上传图库超时')); }, IMAGE_LIMITS.timeoutMs);
    req.on('timeout', () => { req.destroy(); reject(new ImageError(504, 'image_timeout', '上传图库超时')); });
    req.on('error', (e) => reject(e instanceof ImageError ? e : new ImageError(502, 'image_gallery_upload_failed', '图库上传失败')));
    req.on('close', () => clearTimeout(deadline));
    req.end(body);
  });
}

export type GalleryReadbackResult =
  | { status: 'found'; sha256: string; bytes: number; type: string }
  | { status: 'not_found' };

/** 上传后/恢复对账时从图库新鲜回读一次（不走进程内缓存），区分 404 明确不存在与失联/异常 */
export async function readbackGallerySha256(relativePath: string, galleryBase: string): Promise<GalleryReadbackResult> {
  const u = resolveImageRef(relativePath, galleryBase);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pin = await Promise.race([
    pinAddress(u, galleryBase),
    new Promise<never>((_r, reject) => { timer = setTimeout(() => reject(new ImageError(504, 'image_timeout', '解析图库回读地址超时')), IMAGE_LIMITS.timeoutMs); }),
  ]).finally(() => clearTimeout(timer));
  return await new Promise<GalleryReadbackResult>((resolve, reject) => {
    const req = (u.protocol === 'https:' ? httpsRequest : httpRequest)(u, {
      method: 'GET',
      headers: { accept: 'image/png, image/jpeg, image/webp', 'user-agent': 'workbench-market-image-readback' },
      lookup: pinnedLookup(pin),
      timeout: IMAGE_LIMITS.timeoutMs,
    } as never, (res: IncomingMessage) => {
      const status = res.statusCode ?? 0;
      if (status === 404) { res.resume(); return resolve({ status: 'not_found' }); }
      if (status !== 200) {
        res.resume();
        return reject(new ImageError(502, 'image_fetch_failed', status >= 300 && status < 400 ? '图库回读地址要跳转，不跟' : `图库回读接口回了 ${status}`));
      }
      const type = String(res.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
      if (!TYPES.has(type)) { res.resume(); return reject(new ImageError(415, 'image_type_unsupported', '只认 PNG、JPEG、WebP')); }
      const chunks: Buffer[] = [];
      let n = 0;
      res.on('data', (c: Buffer) => {
        n += c.length;
        if (n > IMAGE_LIMITS.bytes) { req.destroy(); reject(new ImageError(502, 'image_too_large', '图片超过 5 MB')); }
        else chunks.push(c);
      });
      res.on('end', () => {
        const body = Buffer.concat(chunks);
        const size = imageSize(body, type);
        if (!size || !size.w || !size.h) return reject(new ImageError(415, 'image_unreadable', '回读内容不是声明的图片格式'));
        if (size.w * size.h > IMAGE_LIMITS.pixels) return reject(new ImageError(502, 'image_too_many_pixels', '图片超过 4000 万像素'));
        const sha256 = createHash('sha256').update(body).digest('hex');
        resolve({ status: 'found', sha256, bytes: body.length, type });
      });
      res.on('error', () => reject(new ImageError(502, 'image_fetch_failed', '图库回读到一半断了')));
    });
    const deadline = setTimeout(() => { req.destroy(); reject(new ImageError(504, 'image_timeout', '图库回读超时')); }, IMAGE_LIMITS.timeoutMs);
    req.on('timeout', () => { req.destroy(); reject(new ImageError(504, 'image_timeout', '图库回读超时')); });
    req.on('error', (e) => reject(e instanceof ImageError ? e : new ImageError(502, 'image_fetch_failed', '图库回读失败')));
    req.on('close', () => clearTimeout(deadline));
    req.end();
  });
}