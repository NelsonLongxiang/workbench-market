/**
 * 图片入库服务（#1114）：成员经 MCP 工具 image_ingest 或 REST POST /api/mcp-rest/benches/:bench/images
 * 上传图片与 sha256，服务端核对格式（PNG/JPEG/WebP）、大小（≤5MB）、像素（≤4000 万）、真解码与 sha256，
 * 经主机内图库接口上传（凭据只留在服务端），再回读一次核对 sha256 一致，返回可填进 image 列的相对路径。
 * 同一 sha256 重复入库幂等返回已有路径；每次入库进审计，按台限流。
 */
import { createHash } from 'node:crypto';
import { db } from '../db.ts';
import { HttpError } from '../errors.ts';
import { decodeAndValidateImage, IMAGE_LIMITS, ImageError, readbackGallerySha256, uploadToGallery } from '../bench-image.ts';
import { uploadNameOk, UPLOAD_NAME_INVALID } from '../upload-file-name.ts';

export interface ImageIngestConfig {
  galleryBase: string | null;
  uploadBase: string | null;
  uploadToken: string | null;
  hourlyMax: number;
}

export interface ImageIngestResult {
  relative_path: string;
  sha256: string;
  bytes: number;
  width: number;
  height: number;
  duplicate: boolean;
}

export interface IngestBenchImageInput {
  bench: string;
  sessionId: number | null;
  actor: string;
  buf: Buffer;
  declaredSha256: string;
  filename?: string;
  config: ImageIngestConfig;
  now?: number;
}

type StoredRow = {
  sha256: string;
  relative_path: string;
  mime: string;
  bytes: number;
  width: number;
  height: number;
};

const SHA256_RE = /^[0-9a-f]{64}$/;

export function parseImageIngestSha256(raw: unknown): string {
  if (typeof raw !== 'string') throw new HttpError(400, 'sha256 必填（64 位十六进制）');
  const v = raw.trim().toLowerCase();
  if (!SHA256_RE.test(v)) throw new HttpError(400, 'sha256 须为 64 位十六进制');
  return v;
}

export function validateOptionalFilename(raw: unknown): string {
  if (raw === undefined || raw === null || raw === '') return '';
  if (typeof raw !== 'string') throw new HttpError(400, 'filename 须为字符串');
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (!uploadNameOk(trimmed)) throw new HttpError(400, UPLOAD_NAME_INVALID);
  return trimmed;
}

/** 根据 sha256、识别出的扩展名与可选建议文件名生成图库相对路径（永远满足 galleryPathOk） */
export function buildGalleryRelativePath(sha256: string, ext: 'png' | 'jpg' | 'webp', filename = ''): string {
  const stem = filename
    .replace(/\.[^.]+$/, '')
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  const suffix = stem ? `-${stem}` : '';
  return `ingested/${sha256.slice(0, 2)}/${sha256.slice(0, 16)}${suffix}.${ext}`;
}

export function findIngestedImage(sha256: string): Omit<ImageIngestResult, 'duplicate'> | null {
  const row = db.prepare(
    'SELECT sha256, relative_path, mime, bytes, width, height FROM bench_image_ingests WHERE sha256 = ?',
  ).get(sha256) as StoredRow | undefined;
  if (!row) return null;
  return {
    relative_path: String(row.relative_path),
    sha256: String(row.sha256),
    bytes: Number(row.bytes),
    width: Number(row.width),
    height: Number(row.height),
  };
}

export function checkBenchImageRateLimit(bench: string, hourlyMax: number, now = Date.now()): void {
  const row = db.prepare(
    'SELECT COUNT(*) AS n FROM bench_image_ingest_log WHERE bench = ? AND ok = 1 AND at > ?',
  ).get(bench, now - 3_600_000) as { n: number };
  if (Number(row.n) >= hourlyMax) {
    throw new HttpError(429, `该台每小时图片入库已达上限（${hourlyMax} 次），请稍后再试`);
  }
}

export function recordImageIngestAudit(entry: {
  bench: string;
  sessionId: number | null;
  actor: string;
  sha256: string;
  relativePath?: string;
  bytes?: number;
  width?: number;
  height?: number;
  ok: boolean;
  duplicate?: boolean;
  error?: string;
  at: number;
}): void {
  db.prepare(
    `INSERT INTO bench_image_ingest_log
      (bench, session_id, actor, sha256, relative_path, bytes, width, height, ok, duplicate, error, at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    entry.bench,
    entry.sessionId,
    entry.actor,
    entry.sha256,
    entry.relativePath ?? '',
    entry.bytes ?? 0,
    entry.width ?? 0,
    entry.height ?? 0,
    entry.ok ? 1 : 0,
    entry.duplicate ? 1 : 0,
    (entry.error ?? '').slice(0, 300),
    entry.at,
  );
}

export function listBenchImageIngestAudit(bench: string, limit = 50): Array<{
  id: number;
  bench: string;
  session_id: number | null;
  actor: string;
  sha256: string;
  relative_path: string;
  bytes: number;
  width: number;
  height: number;
  ok: boolean;
  duplicate: boolean;
  error: string;
  at: number;
}> {
  const rows = db.prepare(
    'SELECT id, bench, session_id, actor, sha256, relative_path, bytes, width, height, ok, duplicate, error, at FROM bench_image_ingest_log WHERE bench = ? ORDER BY id DESC LIMIT ?',
  ).all(bench, Math.max(1, Math.min(200, limit))) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: Number(r.id),
    bench: String(r.bench),
    session_id: r.session_id === null ? null : Number(r.session_id),
    actor: String(r.actor),
    sha256: String(r.sha256),
    relative_path: String(r.relative_path),
    bytes: Number(r.bytes),
    width: Number(r.width),
    height: Number(r.height),
    ok: Number(r.ok) === 1,
    duplicate: Number(r.duplicate) === 1,
    error: String(r.error),
    at: Number(r.at),
  }));
}

/** 已入库 sha256 的无字节幂等查询（MCP 申请票前短路用）：照样核图库配置、按台限流并记审计 */
export function lookupExistingBenchImage(params: {
  bench: string;
  sessionId: number | null;
  actor: string;
  declaredSha256: string;
  config: ImageIngestConfig;
  now?: number;
}): ImageIngestResult | null {
  const at = params.now ?? Date.now();
  if (!params.config.galleryBase || !params.config.uploadBase) {
    throw new HttpError(503, '未配置图库地址（WM_IMAGE_GALLERY_BASE），暂不支持图片入库');
  }
  const existing = findIngestedImage(params.declaredSha256);
  if (!existing) return null;
  try {
    checkBenchImageRateLimit(params.bench, params.config.hourlyMax, at);
  } catch (e: any) {
    recordImageIngestAudit({
      bench: params.bench, sessionId: params.sessionId, actor: params.actor, sha256: params.declaredSha256,
      ok: false, error: String(e?.message ?? e), at,
    });
    throw e;
  }
  recordImageIngestAudit({
    bench: params.bench, sessionId: params.sessionId, actor: params.actor, sha256: existing.sha256,
    relativePath: existing.relative_path, bytes: existing.bytes, width: existing.width, height: existing.height,
    ok: true, duplicate: true, at,
  });
  return { ...existing, duplicate: true };
}

/** 执行图片入库：核限流、大小、sha256、真解码、幂等命中、图库上传与回读核验、落账与审计 */
export async function ingestBenchImage(input: IngestBenchImageInput): Promise<ImageIngestResult> {
  const at = input.now ?? Date.now();
  const sha256 = parseImageIngestSha256(input.declaredSha256);
  const filename = validateOptionalFilename(input.filename);
  const fail = (err: unknown): never => {
    const httpErr = err instanceof HttpError
      ? err
      : err instanceof ImageError
        ? new HttpError(err.http, err.message, { code: err.code })
        : new HttpError(502, String((err as Error)?.message ?? err));
    recordImageIngestAudit({
      bench: input.bench,
      sessionId: input.sessionId,
      actor: input.actor,
      sha256,
      bytes: input.buf.length,
      ok: false,
      error: httpErr.message,
      at,
    });
    throw httpErr;
  };

  if (!input.config.galleryBase || !input.config.uploadBase) {
    return fail(new HttpError(503, '未配置图库地址（WM_IMAGE_GALLERY_BASE），暂不支持图片入库'));
  }
  try {
    checkBenchImageRateLimit(input.bench, input.config.hourlyMax, at);
    if (!input.buf.length) throw new HttpError(400, '图片内容为空');
    if (input.buf.length > IMAGE_LIMITS.bytes) throw new HttpError(413, '图片超过 5 MB 上限');
    const actualSha = createHash('sha256').update(input.buf).digest('hex');
    if (actualSha !== sha256) {
      throw new HttpError(400, `收到内容的 sha256 与声明不符（收到 ${input.buf.length} 字节）：内容可能在传输中被截断或改动，未入库`);
    }
    const decoded = decodeAndValidateImage(input.buf);
    const existing = findIngestedImage(sha256);
    if (existing) {
      recordImageIngestAudit({
        bench: input.bench, sessionId: input.sessionId, actor: input.actor, sha256: existing.sha256,
        relativePath: existing.relative_path, bytes: existing.bytes, width: existing.width, height: existing.height,
        ok: true, duplicate: true, at,
      });
      return { ...existing, duplicate: true };
    }
    const relativePath = buildGalleryRelativePath(sha256, decoded.ext, filename);
    await uploadToGallery(relativePath, input.buf, decoded.mime, sha256, {
      uploadBase: input.config.uploadBase,
      uploadToken: input.config.uploadToken,
    });
    const readback = await readbackGallerySha256(relativePath, input.config.galleryBase);
    if (readback.sha256 !== sha256) {
      throw new ImageError(502, 'image_readback_mismatch', '图库回读校验失败：回读 sha256 与上传内容不一致');
    }
    db.prepare(
      `INSERT INTO bench_image_ingests (sha256, relative_path, mime, bytes, width, height, bench, actor, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (sha256) DO NOTHING`,
    ).run(sha256, relativePath, decoded.mime, input.buf.length, decoded.width, decoded.height, input.bench, input.actor, at);
    const stored = findIngestedImage(sha256) ?? {
      relative_path: relativePath,
      sha256,
      bytes: input.buf.length,
      width: decoded.width,
      height: decoded.height,
    };
    const duplicate = stored.relative_path !== relativePath;
    recordImageIngestAudit({
      bench: input.bench, sessionId: input.sessionId, actor: input.actor, sha256: stored.sha256,
      relativePath: stored.relative_path, bytes: stored.bytes, width: stored.width, height: stored.height,
      ok: true, duplicate, at,
    });
    return { ...stored, duplicate };
  } catch (e) {
    return fail(e);
  }
}
