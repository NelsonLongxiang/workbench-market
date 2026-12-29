/**
 * 会话发图（只转给节点，不落市场库、不写盘、不进日志）。
 * 服务端只看前几个字节（文件头），不信文件名和 Content-Type，上限与 A2A-NET 节点一致（单张 5 MiB、每句最多 4 张）。
 */
import type { IncomingMessage } from 'node:http';
import { HttpError } from '../errors.ts';

export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const IMAGE_COUNT_MAX = 4;
export const IMAGE_ID_SHAPE = /^[0-9a-f]{32}$/;

export type ImageMime = 'image/png' | 'image/jpeg' | 'image/webp';

/** 只看文件头字节判断是不是 PNG / JPEG / WebP，不信文件名和请求头 */
export function detectImageType(data: Uint8Array): ImageMime | undefined {
  if (data.length >= 8
    && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47
    && data[4] === 0x0d && data[5] === 0x0a && data[6] === 0x1a && data[7] === 0x0a) {
    return 'image/png';
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return 'image/jpeg';
  }
  if (data.length >= 12
    && data[0] === 0x52 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x46
    && data[8] === 0x57 && data[9] === 0x45 && data[10] === 0x42 && data[11] === 0x50) {
    return 'image/webp';
  }
  return undefined;
}

/** 校验发话请求里的 images 字段：不传返回 undefined；传了须为 1～4 个 32 位小写十六进制图号 */
export function validateImageIds(raw: unknown): readonly string[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > IMAGE_COUNT_MAX) {
    throw new HttpError(400, `每次最多带 ${IMAGE_COUNT_MAX} 张图`, { code: 'node_session_images_invalid' });
  }
  const ids: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !IMAGE_ID_SHAPE.test(item)) {
      throw new HttpError(400, '图片编号写法不对', { code: 'node_session_images_invalid' });
    }
    ids.push(item);
  }
  return ids;
}

export type ReadRawImageResult =
  | { readonly ok: true; readonly data: Buffer }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string };

/** 读取原始图片字节，硬限 maxBytes（默认 5 MiB）：不信 Content-Length，超限立刻止读 */
export async function readRawImageBody(req: IncomingMessage, maxBytes = IMAGE_MAX_BYTES): Promise<ReadRawImageResult> {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > maxBytes) {
    req.resume();
    return { ok: false, status: 413, code: 'image_too_large', error: '单张图片不能超过 5 MB' };
  }
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      total += buf.length;
      if (total > maxBytes) {
        req.resume();
        return { ok: false, status: 413, code: 'image_too_large', error: '单张图片不能超过 5 MB' };
      }
      chunks.push(buf);
    }
  } catch {
    return { ok: false, status: 400, code: 'image_upload_aborted', error: '图片上传中断，请重试' };
  }
  if (total === 0) return { ok: false, status: 400, code: 'image_empty', error: '图片内容为空' };
  return { ok: true, data: Buffer.concat(chunks, total) };
}
