import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readBuildInfo } from '../server/src/build-info.ts';
import { aboutBuildInfo } from '../web/src/build-info.ts';

const generator = fileURLToPath(new URL('./gen-build-info.mjs', import.meta.url));
const sha = 'ABCDEF1234567890abcdef1234567890abcdef12';
function generate(...args) {
  const result = spawnSync(process.execPath, [generator, ...args], { encoding: 'utf8', timeout: 5000 });
  if (result.error) throw result.error;
  return result;
}
function withFile(run) {
  const root = fileURLToPath(new URL('../tmp/', import.meta.url));
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, 'build-info-'));
  try { return run(pathToFileURL(join(dir, 'build-info.json'))); }
  finally { rmSync(dir, { recursive: true }); }
}

test('the About view model preserves the health build values, including an optional batch', () => withFile((file) => {
  for (const batch of ['17', '']) {
    const result = generate(sha, batch);
    assert.equal(result.status, 0, result.stderr);
    writeFileSync(file, result.stdout);
    const health = readBuildInfo(file);
    assert.equal(health.version, 'abcdef123456');
    assert.equal(health.release_batch, batch || undefined);
    assert.equal(new Date(health.built_at).toISOString(), health.built_at);
    assert.deepEqual(aboutBuildInfo(health), { version: health.version, batch: health.release_batch, builtAt: health.built_at });
  }
}));

test('a source checkout reports dev, while absent health data does not invent a version', () => withFile((file) => {
  const health = readBuildInfo(file);
  assert.deepEqual(health, { version: 'dev' });
  assert.deepEqual(aboutBuildInfo(health), { version: 'dev', batch: undefined, builtAt: undefined });
  assert.equal(aboutBuildInfo().version, '—');
}));

test('invalid build inputs cannot silently become dev', () => withFile((file) => {
  for (const args of [[], ['abcdef123456'], [sha, 'batch 17']]) {
    const result = generate(...args);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
  }
  writeFileSync(file, '{"version":"dev"}');
  assert.throws(() => readBuildInfo(file), /Invalid generated build info/);
}));
