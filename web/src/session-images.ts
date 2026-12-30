/**
 * 会话页发图：客户端校验（文件头 + 大小 + 张数）与向市场服务端上传（只转给节点，不入市场库）。
 */
import { ownProblem, type SessionProblem, type SessionResult } from './seat-session.ts';

export const SESSION_IMAGE_MAX_COUNT = 4;
export const SESSION_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
/** 发不了图的：Codex 是哪个会话都收不了，写出是它；别家的只说这一个会话。节点答的那句有的版本是英文，认编号（no-images），不照抄 */
export const noImages = (session: string): string => (session.startsWith('codex:') ? 'Codex 收不了图' : '这个会话收不了图');
export type SessionImageMime = 'image/png' | 'image/jpeg' | 'image/webp';

const IMAGES_ROUTE = '/api/node-sessions/images';

export interface UploadedSessionImage {
  readonly image: string;
  readonly bytes: number;
  readonly type: SessionImageMime;
}

/** 浏览器侧也先看文件头字节，拦住改后缀名的非图文件；服务端仍会独立重验 */
export function detectImageBytes(data: Uint8Array): SessionImageMime | undefined {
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

const MIME_EXT: Readonly<Record<SessionImageMime, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};

export function formatImageSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** 校验准备放进输入框的一批文件：只放 PNG/JPEG/WebP、单张 ≤ 5 MB、总数 ≤ 4 张 */
export async function validateImageBatch(files: readonly File[], existingCount: number): Promise<
  | { readonly ok: true; readonly files: readonly File[] }
  | { readonly ok: false; readonly error: string }
> {
  if (files.length === 0) return { ok: true, files: [] };
  if (existingCount + files.length > SESSION_IMAGE_MAX_COUNT) {
    return { ok: false, error: `一句话最多发 ${SESSION_IMAGE_MAX_COUNT} 张图` };
  }
  const normalized: File[] = [];
  for (const file of files) {
    if (file.size === 0) return { ok: false, error: '图片内容为空，换一张试试' };
    if (file.size > SESSION_IMAGE_MAX_BYTES) return { ok: false, error: '单张图片不能超过 5 MB' };
    let head: Uint8Array;
    try {
      head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    } catch {
      return { ok: false, error: '读不到这张图片，请重新选择' };
    }
    const mime = detectImageBytes(head);
    if (!mime) return { ok: false, error: '只支持 PNG、JPEG、WebP 图片' };
    if (file.type === mime) normalized.push(file);
    else normalized.push(new File([file], file.name || `image.${MIME_EXT[mime]}`, { type: mime, lastModified: file.lastModified }));
  }
  return { ok: true, files: normalized };
}

const inChinese = (body: Record<string, unknown> | null): string | undefined =>
  ([body?.message, body?.error].find((t) => typeof t === 'string' && /[^\x00-\x7f]/.test(t)) as string | undefined)?.slice(0, 300);

function uploadProblem(session: string, status: number, body: Record<string, unknown> | null): SessionProblem {
  const code = String(body?.code ?? body?.error ?? '');
  const own = ownProblem(body ?? undefined);
  if (own) return own;
  if (code === 'node_session_login_required') return { ok: false, text: '登录过期了，重新登录后再发图。', unavailable: true };
  if (code === 'node_session_owner_required') return { ok: false, text: '只有市场属主能给会话发图。', unavailable: true };
  if (code === 'outbound_off') return { ok: false, text: '这个实例对外断开了，传不了图。', unavailable: true };
  if (code === 'no-images') return { ok: false, text: noImages(session), unavailable: false };
  if (code === 'image_too_large' || (code === 'images' && body?.why === 'size')) return { ok: false, text: '单张图片不能超过 5 MB。', unavailable: false };
  if (code === 'image_type_invalid' || (code === 'images' && body?.why === 'type')) return { ok: false, text: '只支持 PNG、JPEG、WebP 图片。', unavailable: false };
  if (code === 'image-gone') return { ok: false, text: '节点图片缓存已满，稍后再试。', unavailable: false };
  if (status === 0 || status === 502 || status === 504 || code === 'node-unavailable') {
    return { ok: false, text: '图片上传中断，字和图都留在输入框，没有发出去。请重试。', unavailable: false };
  }
  return { ok: false, text: inChinese(body) ?? '图片没传上去，字和图都留在输入框，请重试。', unavailable: false };
}

/** 把一张已校验的图经市场转给节点（POST /api/node-sessions/images） */
export async function uploadSessionImage(
  node: string,
  session: string,
  file: File,
  requestId: string,
  signal: AbortSignal,
): Promise<SessionResult<UploadedSessionImage>> {
  const url = `${IMAGES_ROUTE}?${new URLSearchParams({ node, session, request_id: requestId })}`;
  try {
    const response = await fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
      headers: { Accept: 'application/json', 'Content-Type': file.type || 'application/octet-stream' },
      body: file,
    });
    const raw = await response.json().catch(() => null);
    const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
    if (response.status === 200 && body?.ok === true && typeof body.image === 'string') {
      return {
        ok: true,
        data: {
          image: body.image,
          bytes: typeof body.bytes === 'number' ? body.bytes : file.size,
          type: (body.type === 'image/jpeg' || body.type === 'image/webp' ? body.type : 'image/png'),
        },
      };
    }
    return uploadProblem(session, response.status, body);
  } catch {
    return uploadProblem(session, 0, null);
  }
}
