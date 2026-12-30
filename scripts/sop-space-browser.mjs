#!/usr/bin/env node
/** #318 SOP 交付空间浏览器回归（Python Playwright/Chromium，CI browser-security job）。
 *  合成 SOP（含私有填写值 + 附件）+ 全新 DATA_DIR + 随机回环端口；业务面无读授权、控制面持管理员口令两种视角。
 *  需先 pnpm --filter web build（服务端托管 web/dist）。 */
import { freePort } from './lib/free-port.mjs';
import { pythonBin } from './python-bin.mjs';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { startFakeGithub, ghPublish } from './github-fixture.mjs';
import { depthFormula, milestoneOf, realRingsFormula } from '../server/src/knowledge-tree-math.ts';

if (!existsSync('web/dist/index.html')) { console.error('缺 web/dist：先跑 pnpm --filter web build'); process.exit(2); }
const TMP = resolve('tmp/sop-space-browser-' + Date.now().toString(36));
mkdirSync(join(TMP, 'data'), { recursive: true });
const gh = await startFakeGithub(); // 来源收敛（属主 2026-11-02）：SOP 台只从 GitHub main 同步，测试用本机替身
const PORT = await freePort();
const base = `http://127.0.0.1:${PORT}`;
const env = { ...process.env, MCP_GATEWAY: 'off', NODE_ENV: 'test', PORT: String(PORT), DATA_DIR: join(TMP, 'data'), ADMIN_TOKEN: 'synthetic-sop-space-admin', WM_GITHUB_API: gh.api };
for (const k of ['WM_ODOO_URL', 'WM_EXTENSIONS_DIR', 'WM_ODOO_ORIGINS', 'WM_CONTROL_PORT']) delete env[k]; // 控制面用缺省 PORT+1
env.WM_CONTROL_PORT = String(PORT + 1); // 控制面缺省已不开；本测试显式开一个，覆盖业务面与控制面两种页面
const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/src/index.ts'], { stdio: ['ignore', 'ignore', 'pipe'], env });
const stopped = new Promise(resolve => server.once('close', resolve));
let serverErr = ''; server.stderr.on('data', (c) => (serverErr += c));
const api = async (method, path, body, form) => {
  const r = await fetch(base + path, { method, headers: { 'x-admin-token': env.ADMIN_TOKEN, ...(form ? {} : { 'content-type': 'application/json' }) }, body: form ?? (body === undefined ? undefined : JSON.stringify(body)) });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(j)}`);
  return j;
};
let code = 1;
try {
  const end = Date.now() + 40_000;
  for (;;) { try { if ((await fetch(base + '/api/health')).ok) break; } catch {} if (Date.now() > end) throw new Error('server not ready'); await new Promise((x) => setTimeout(x, 250)); }
  const yaml = 'title: 机柜验收\ncode: RK-01\nsteps:\n  - key: pos\n    title: 机位确认\n    body: <p>STEP-BODY-HTML</p>\n  - key: torque\n    title: 扭矩复核\n  - key: selftest\n    title: 通电自检\n';
  const item = { input: '安装单', rule: '核对清单', output: '检查记录' };
  const station = await api('POST', '/api/workbenches', {
    name: '现场验收台', url: base + '/api/health?fixture=station', type: 'web', description: '核对设备安装与机位。' });
  const processMap = {
    schema_version: 1, goal: '确认设备可以交付', note: '按同一版清单复核',
    catalog: {
      business: [{ key: 'equipment', title: '设备交付与接收', area: '设备管理', output: '交付凭据', entry: 'mount' }],
      work: { owner: '安装员', output: '现场检查单', entry: 'pos' },
    },
    business: [
      { ...item, key: 'scope', title: '明确范围', input: '使用方提交的设备清单和安装要求', owner: '设备主管', after: [] },
      { ...item, key: 'mount', title: '检查安装', after: ['scope'], method: '分项核对', workbench_ids: [station.id] },
      { ...item, key: 'power', title: '检查供电', after: ['scope'] },
      { ...item, key: 'accept', title: '接收确认', after: ['mount', 'power'], pending: '接收人待确认',
        rule: '使用方核对安装与供电记录后签收', output: '签收凭据', owner: '使用方' },
    ],
    work: [
      { ...item, key: 'pos', after: [], business: ['scope', 'mount'], on_failure: '先更正机位', workbench_ids: [station.id],
        input: '安装班组派发的机位检查单', method: '分项核对', owner: '安装员' },
      { ...item, key: 'torque', after: ['pos'], business: ['mount'], method: '读数 <b>按原件</b>' },
      { ...item, key: 'selftest', after: ['pos', 'torque'], business: ['power'], owner: '检查员',
        pending: '检查单采用哪个版本', rule: '记录通电自检结果并归档', output: '自检记录' },
    ],
  };
  const pub = await ghPublish(base, gh, { slug: 'rack-check', kind: 'sop', title: '机柜验收', description: '核对机位、扭矩与通电情况，形成现场检查单。', changelog: '首版', files: [
    { path: 'sop.yaml', content: yaml },
  ] }, { 'x-admin-token': env.ADMIN_TOKEN });
  if (!pub.ok) throw new Error(`sync rack-check → ${pub.status} ${await pub.text()}`);
  await api('POST', '/api/sops/rack-check/publish', {});
  const mapDir = join(env.DATA_DIR, 'sop-process-maps', 'rack-check');
  mkdirSync(mapDir, { recursive: true });
  writeFileSync(join(mapDir, 'v1.json'), JSON.stringify(processMap));
  const run = await api('POST', '/api/sop/runs', { slug: 'rack-check', started_by: '合成·张工' });
  await api('PUT', `/api/sop/runs/${run.id}`, { stepKey: 'pos', value: { 机位: 'A-12', 备注: '<b>SECRET-POS</b>' } });
  await api('PUT', `/api/sop/runs/${run.id}`, { stepKey: 'torque', value: 'PRIVATE-TORQUE-42' });
  const fd = new FormData(); fd.append('file', new Blob(['synthetic deliverable']), 'report-private.txt');
  await api('POST', `/api/sop/runs/${run.id}/files`, undefined, fd);
  await api('POST', `/api/sop/runs/${run.id}/finish`, {});
  // 作废：另一个 SOP 上三条进行中的执行——人开的两条（一条当场作废，一条在弹窗开着的时候被别人完成），别处派来的一条
  const cable = await ghPublish(base, gh, { slug: 'cable-check', kind: 'sop', title: '线缆盘点', description: '按清单逐项核对线缆数量与位置。', changelog: '首版', files: [{ path: 'sop.yaml', content: 'title: 线缆盘点\nsteps:\n  - key: count\n    title: 清点\n' }] }, { 'x-admin-token': env.ADMIN_TOKEN });
  if (!cable.ok) throw new Error(`sync cable-check → ${cable.status} ${await cable.text()}`);
  await api('POST', '/api/sops/cable-check/publish', {});
  const [stuck, taken] = [await api('POST', '/api/sop/runs', { slug: 'cable-check', started_by: '合成·李工' }), await api('POST', '/api/sop/runs', { slug: 'cable-check', started_by: '合成·李工' })];
  await api('PUT', `/api/sop/runs/${stuck.id}`, { stepKey: 'count', value: '还剩 3 根' });
  await api('POST', '/api/bindings', { target_type: 'sop', target_slug: 'cable-check', agent_node: 'dsh/0123void', mode: 'run', direction: 'admits' });
  const team = (await api('GET', '/.well-known/agent-card.json')).sessionTeams.find((t) => t.name === 'cable-check').team;
  const sent = await api('POST', '/a2a/direct', { team, caller_session: 'dsh/0123void', task_id: 'space-task-1', context_id: 'space-ctx-1', message: JSON.stringify({ sop: { slug: 'cable-check', action: 'start' } }) });
  const cfg = join(TMP, 'browser.json');
  const real = realRingsFormula(1, 4);
  writeFileSync(join(TMP, 'tree-state.json'), JSON.stringify({
    max_depth: 1, formula: depthFormula(1), real_rings: real, next_depth_preview: depthFormula(2), milestone: milestoneOf(real.rings_total),
    totals: { meta_active: 1, domains: 1, knowledge: 4, contributors: 1, growth_events: 0 }, can: { contribute: false, manage_meta: false },
  }));
  writeFileSync(cfg, JSON.stringify({ base, control: `http://127.0.0.1:${PORT + 1}`, token: env.ADMIN_TOKEN, slug: 'rack-check', run: run.id, cable: { slug: 'cable-check', stuck: stuck.id, taken: taken.id, sent: sent.sop.run_id }, private: ['A-12', 'SECRET-POS', 'PRIVATE-TORQUE-42', 'report-private.txt'], step_body: 'STEP-BODY-HTML', downloads: join(TMP, 'dl') }));
  const py = spawn(pythonBin(), ['scripts/sop-space-browser.py', cfg], { stdio: 'inherit' });
  code = await new Promise((x, j) => { py.on('error', j); py.on('exit', x); });
} catch (e) {
  console.error(String(e?.stack ?? e));
} finally {
  server.kill(); await stopped; await gh.close();
  if (code && serverErr) console.log(serverErr.slice(-1500));
  rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
}
process.exitCode = code ? 1 : 0;
