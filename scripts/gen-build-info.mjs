#!/usr/bin/env node
/** 将镜像构建参数写成 JSON；由 Dockerfile 重定向到镜像内，不读运行环境。 */
const [sha = '', batch = ''] = process.argv.slice(2);
if (!/^[0-9a-f]{40}$/i.test(sha)) throw new Error('Build requires the full 40-character Git commit SHA');
if (batch && !/^\d{1,12}$/.test(batch)) throw new Error('Release batch must be a numeric identifier (1–12 digits)');
console.log(JSON.stringify({
  version: sha.slice(0, 12).toLowerCase(),
  ...(batch ? { release_batch: batch } : {}),
  built_at: new Date().toISOString(),
}));
