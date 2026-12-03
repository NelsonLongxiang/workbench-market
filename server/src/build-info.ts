import { readFileSync } from 'node:fs';

export interface BuildInfo {
  version: string;
  release_batch?: string;
  built_at?: string;
}

/** 只读镜像构建阶段生成的文件；源码启动没有文件时才是 dev。 */
export function readBuildInfo(file = new URL('../build-info.json', import.meta.url)): BuildInfo {
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { version: 'dev' };
    throw error;
  }
  const { version, release_batch, built_at } = JSON.parse(raw) as BuildInfo;
  if (typeof version !== 'string' || !/^[0-9a-f]{12}$/.test(version) ||
      (release_batch !== undefined && (typeof release_batch !== 'string' || !/^\d{1,12}$/.test(release_batch))) ||
      typeof built_at !== 'string' || !Number.isFinite(Date.parse(built_at)) || new Date(built_at).toISOString() !== built_at) {
    throw new Error('Invalid generated build info');
  }
  return { version, ...(release_batch ? { release_batch } : {}), built_at };
}
