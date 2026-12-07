/** #1108 片 D：逐像素比对要用的最小 PNG 读写，不引新依赖（Node 自带 zlib）。
 *  只收 Playwright 截图会产出的那一类：8 位、非隔行、RGB 或 RGBA；别的格式直接抛错，不猜。
 *  比对口径：阈值 0——任何一个像素的任何一个通道不同就是差异；尺寸不同直接算不同。 */
import { crc32, deflateSync, inflateSync } from 'node:zlib';

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

/** @returns {{ width: number, height: number, rgba: Uint8Array }} */
export function decodePng(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 33 || !buf.subarray(0, 8).equals(SIGNATURE)) throw new Error('不是 PNG');
  let pos = 8, header = null;
  const idat = [];
  while (pos + 12 <= buf.length) {
    const len = buf.readUInt32BE(pos), type = buf.toString('latin1', pos + 4, pos + 8);
    if (pos + 12 + len > buf.length) throw new Error('PNG 数据块被截断');
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (crc32(buf.subarray(pos + 4, pos + 8 + len)) !== buf.readUInt32BE(pos + 8 + len)) throw new Error('PNG 数据块校验和不对：' + type);
    if (type === 'IHDR') header = { width: data.readUInt32BE(0), height: data.readUInt32BE(4), depth: data[8], color: data[9], interlace: data[12] };
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (!header) throw new Error('PNG 缺 IHDR');
  const { width, height, depth, color, interlace } = header;
  if (depth !== 8 || interlace !== 0 || (color !== 2 && color !== 6)) throw new Error('只收 8 位非隔行的 RGB/RGBA PNG（收到 depth=' + depth + ' color=' + color + ' interlace=' + interlace + '）');
  if (!width || !height || width * height > 80_000_000) throw new Error('PNG 尺寸不合理：' + width + '×' + height);
  const bpp = color === 6 ? 4 : 3, stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  if (raw.length !== height * (stride + 1)) throw new Error('PNG 像素数据长度不对');
  const px = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[dst + x - bpp] : 0, b = y > 0 ? px[dst - stride + x] : 0, c = x >= bpp && y > 0 ? px[dst - stride + x - bpp] : 0;
      let add;
      switch (filter) {
        case 0: add = 0; break;
        case 1: add = a; break;
        case 2: add = b; break;
        case 3: add = (a + b) >> 1; break;
        case 4: { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; break; }
        default: throw new Error('PNG 行滤波类型不认识：' + filter);
      }
      px[dst + x] = (raw[src + x] + add) & 255;
    }
  }
  if (bpp === 4) return { width, height, rgba: new Uint8Array(px) };
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < px.length; i += 3, j += 4) { rgba[j] = px[i]; rgba[j + 1] = px[i + 1]; rgba[j + 2] = px[i + 2]; rgba[j + 3] = 255; }
  return { width, height, rgba };
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), 8 + data.length);
  return out;
}

/** @param {{ width: number, height: number, rgba: Uint8Array }} img */
export function encodePng({ width, height, rgba }) {
  const stride = width * 4, raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) { raw[y * (stride + 1)] = 0; Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([SIGNATURE, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** 逐像素比，阈值 0。尺寸不同直接不同。diff 是一张差异图：不同的像素标红，相同的压暗。
 *  @returns {{ same: boolean, reason?: string, total: number, diffCount: number, bbox: null | { x0: number, y0: number, x1: number, y1: number }, diff?: { width: number, height: number, rgba: Uint8Array } }} */
export function comparePixels(a, b) {
  if (a.width !== b.width || a.height !== b.height) return { same: false, reason: `尺寸不同：${a.width}×${a.height} 对 ${b.width}×${b.height}`, total: Math.max(a.width * a.height, b.width * b.height), diffCount: -1, bbox: null };
  const total = a.width * a.height, out = new Uint8Array(total * 4);
  let diffCount = 0, x0 = a.width, y0 = a.height, x1 = -1, y1 = -1;
  for (let i = 0; i < total; i++) {
    const o = i * 4;
    const differs = a.rgba[o] !== b.rgba[o] || a.rgba[o + 1] !== b.rgba[o + 1] || a.rgba[o + 2] !== b.rgba[o + 2] || a.rgba[o + 3] !== b.rgba[o + 3];
    if (differs) {
      diffCount++;
      const x = i % a.width, y = (i - x) / a.width;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      out[o] = 255; out[o + 3] = 255;
    } else { out[o] = a.rgba[o] >> 2; out[o + 1] = a.rgba[o + 1] >> 2; out[o + 2] = a.rgba[o + 2] >> 2; out[o + 3] = 255; }
  }
  return { same: diffCount === 0, total, diffCount, bbox: diffCount ? { x0, y0, x1, y1 } : null, ...(diffCount ? { diff: { width: a.width, height: a.height, rgba: out } } : {}) };
}
