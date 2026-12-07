#!/usr/bin/env node
/** #941 1b：从正常建事项入口交冻结材料，使用隔离实例和只收约定 argv/stdin 的假 CLI。 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { spawn } from './owned-script-fixture.mjs';
import { freePort } from './lib/free-port.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tmpRoot = resolve(root, 'tmp');
mkdirSync(tmpRoot, { recursive: true });
const tmp = mkdtempSync(join(tmpRoot, 'work-item-material-'));
const data = join(tmp, 'data'), ygl = join(tmp, 'ygl'), verifyYgl = join(tmp, 'verify-ygl'), cli = join(tmp, 'fake-cli.cjs');
for (const dir of [data, ygl, verifyYgl, join(tmp, 'ext')]) mkdirSync(dir);
// 假 CLI 把调用记在它拿到的 YGL_HOME 里：这里读得到，就说明交进的是验收专用工作区
const callsFile = join(verifyYgl, 'calls.jsonl'), release = join(verifyYgl, 'release');
const env = { PATH: process.env.PATH, DATA_DIR: data, NODE_ENV: 'test', MCP_GATEWAY: 'on',
  ADMIN_TOKEN: 'material-synthetic-admin', WM_CONTROL_PORT: '0', WM_EXTENSIONS_DIR: join(tmp, 'ext'),
  IDENTITY_FAKE_ADMIN_GRANT: 'admin', IDENTITY_SEAM_ROOT: root, WM_KNOWLEDGE_SYNC_MINUTES: '0',
  YGL_HOME: ygl, WM_WORK_ITEM_VERIFY_HOME: verifyYgl, WM_YGL_CLI: cli };
const headers = (session) => ({ 'sec-fetch-site': 'same-origin', cookie: 'session_id=' + session });
for (const dir of [ygl, verifyYgl]) writeFileSync(join(dir, 'ygl-trees.db'), 'synthetic CLI marker');
writeFileSync(cli,
  "const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');\n" +
  "const a=process.argv.slice(2),home=process.env.YGL_HOME;\n" +
  "if(a.length!==7||a[0]!=='verify'||a[1]!=='submit'||a[2]!=='--title'||a[4]!=='--text'||a[5]!=='-'||a[6]!=='--json')process.exit(2);\n" +
  "const raw=fs.readFileSync(0,'utf8'), p=path.join(home,'calls.jsonl');\n" +
  "const previous=fs.existsSync(p)?fs.readFileSync(p,'utf8').trim().split('\\n').map(JSON.parse):[];\n" +
  "fs.appendFileSync(p,JSON.stringify({argv:a,body:JSON.parse(raw)})+'\\n');\n" +
  "const digest=createHash('sha256').update(raw).digest('hex');\n" +
  "if(previous.some(x=>x.argv[3]===a[3])||!raw.includes('delay-marker')) process.stdout.write(JSON.stringify({material_id:'mat_'+digest.slice(0,12),text_sha256:digest}));\n" +
  "else {const timer=setInterval(()=>{if(!fs.existsSync(path.join(home,'release')))return;clearInterval(timer);process.stdout.write(JSON.stringify({material_id:'mat_000000000000',text_sha256:'bad-digest'}));},25);}\n");
const readCalls = () => {
  try { return readFileSync(callsFile, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse); }
  catch (e) { if (e.code === 'ENOENT') return []; throw e; }
};
const until = async (fn, message, ms = 10000) => {
  const end = Date.now() + ms;
  do { const result = await fn(); if (result) return result; await delay(50); } while (Date.now() < end);
  assert.fail(message);
};
let child, base, log = '';
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const ended = once(child, 'exit');
  const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
  child.kill('SIGTERM');
  try { await ended; } finally { clearTimeout(timer); }
}
async function boot(opts = {}) {
  const port = await freePort();
  base = 'http://127.0.0.1:' + port;
  const preload = pathToFileURL(join(root, 'scripts/identity-fake-preload.mjs')).href;
  child = spawn(process.execPath, ['--import', preload, 'src/index.ts'], { cwd: join(root, 'server'),
    env: { ...env, PORT: String(port), ...opts }, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { log += chunk; });
  await until(async () => {
    if (child.exitCode !== null || child.signalCode !== null) throw Error('fixture exited before health');
    try { return (await fetch(base + '/api/health', { signal: AbortSignal.timeout(1000) })).ok; } catch { return false; }
  }, 'fixture health timeout', 20000);
}
async function call(path, session, body, extraHeaders = {}) {
  const r = await fetch(base + path, { method: body ? 'POST' : 'GET',
    headers: { ...headers(session), ...extraHeaders, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(4000) });
  return { status: r.status, body: await r.json() };
}
const create = (key, extra = {}) => ({ title: '合成标题', intent: '合成目标\n第二行', deliverable: '一份合成清单',
  team: 'dsh/canvas/team-a', idempotency_key: 'material-fixture-' + key, ...extra });
const arrange = (body) => call('/api/work-items', SESSIONS.alpha, body);
const item = (id, session = SESSIONS.alpha) => call('/api/work-items/' + id, session);
try {
  await boot();
  const seed = await call('/api/bindings', SESSIONS.alpha, { target_type: 'sop', target_slug: 'task-center',
    agent_node: 'dsh/canvas/team-a', direction: 'notify', mode: 'read', notify_url: 'http://127.0.0.1:1' }, { 'x-admin-token': env.ADMIN_TOKEN });
  assert.equal(seed.status, 201, JSON.stringify(seed.body));
  const old = await arrange(create('off'));
  assert.equal(old.status, 201);
  assert.equal((await item(old.body.item_id)).body.item.material_id, undefined);
  await stop();

  await boot({ WM_WORK_ITEM_VERIFY_MATERIAL: 'on' });
  const good = create('delay', { intent: 'delay-marker\n合成目标', material_id: 'mat_forged' });
  const result = await arrange(good);
  assert.equal(result.status, 201, '建事项应先于阻塞的冻结过程完成');
  const id = result.body.item_id;
  const first = await until(() => readCalls()[0], '#941 1b 未把已建事项的材料交给 ygl CLI');
  assert.deepEqual(first.body, { item_id: id, intent: good.intent, deliverable: good.deliverable });
  assert.equal(first.argv[3], '事项 ' + id);
  assert.equal((await item(id)).body.item.material_id, undefined);
  assert.equal((await item(old.body.item_id)).body.item.material_id, undefined, '不回填关闭期间的存量');
  assert.equal((await arrange(good)).status, 200);
  assert.equal((await arrange({ ...good, deliverable: '改写' })).status, 409);
  assert.equal((await arrange(create('invalid', { team: 'dsh/canvas/nonexistent' }))).status, 400);
  writeFileSync(release, 'go');
  await until(() => log.includes('bad_reply'), '错误摘要应拒绝登记且记一行');
  assert.equal((await item(id)).body.item.material_id, undefined, '错误摘要不能登记伪造 id');
  await stop();

  await boot({ WM_WORK_ITEM_VERIFY_MATERIAL: 'on' });
  const saved = await until(async () => (await item(id)).body.item?.material_id, '重启后重交仍未回填 material_id', 18000);
  const refs = readCalls();
  assert.equal(refs.length, 2, '失败重交一次，幂等请求及拒绝请求不新增提交');
  assert.deepEqual(refs[0], refs[1], '重试冻结相同的事务输入');
  assert.equal(saved, 'mat_' + createHash('sha256').update(JSON.stringify(refs[0].body)).digest('hex').slice(0, 12));
  assert.equal((await item(id)).body.item.state, 'held', '冻结不改变事项状态');
  assert.equal((await item(id, SESSIONS.beta)).status, 404, '别人的事项仍不可读');
  await stop();
  await boot();
  assert.equal((await item(id)).body.item.material_id, saved, '开关关闭后仍可按原读权读已登记编号');
  assert.equal((await item(id)).body.item.state, 'held');
  assert.equal(readCalls().length, 2, '已登记材料不会因再次启动而重复提交');
  await stop();
  await boot({ WM_WORK_ITEM_VERIFY_MATERIAL: 'on', WM_YGL_CLI: join(tmp, 'missing-cli.cjs') });
  const manual = await arrange(create('missing-cli'));
  assert.equal(manual.status, 201, '缺CLI不挡建事项');
  assert.equal((await item(manual.body.item_id)).body.item.state, 'held');
  assert.equal((await item(manual.body.item_id)).body.item.material_id, undefined);
  await until(() => log.includes('缺 ygl 命令行'), '启用但缺依赖时须明确启动提示');
  assert.equal(readCalls().length, 2);
  console.log('work-item-material-test: PASS（默认关闭、异步冻结、失败重交、幂等、访问边界与状态不变）');
} catch (error) {
  console.error(log.split('\n').slice(-24).join('\n'));
  throw error;
} finally {
  await stop();
  rmSync(tmp, { recursive: true, force: true });
}
