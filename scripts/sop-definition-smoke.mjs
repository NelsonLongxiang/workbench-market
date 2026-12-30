#!/usr/bin/env node
/** #318 GET /api/sops/:slug/definition 冒烟（独立实例、合成数据）：
 *  published 匿名可读且只有步骤 key/标题（不带步骤正文）· draft / deprecated 匿名 403、管理员 200 ·
 *  ?version 读指定版本 · 不存在的版本 404 · 坏 version 400 · 冷版本（目录不在）404 version_not_materialized · 非 SOP 404。 */
import { freePort } from './lib/free-port.mjs';
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { startFakeGithub, ghPublish } from './github-fixture.mjs';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); } };
const TMP = resolve('tmp/sop-definition-smoke-' + Date.now().toString(36));
mkdirSync(join(TMP, 'data'), { recursive: true });
const PORT = await freePort();
const base = `http://127.0.0.1:${PORT}`;
const ADMIN = 'synthetic-sopdef-admin';
const gh = await startFakeGithub();
const env = { ...process.env, MCP_GATEWAY: 'off', NODE_ENV: 'test', PORT: String(PORT), WM_CONTROL_PORT: '0', DATA_DIR: join(TMP, 'data'), ADMIN_TOKEN: ADMIN, WM_GITHUB_API: gh.api };
const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/src/index.ts'], { stdio: ['ignore', 'ignore', 'pipe'], env });
const stopped = new Promise(resolve => server.once('close', resolve));
let serverErr = ''; server.stderr.on('data', (c) => (serverErr += c));
const call = async (method, path, body, admin = true) => {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(admin ? { 'x-admin-token': ADMIN } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const publish = (body) => ghPublish(base, gh, body, { 'x-admin-token': ADMIN });
const yaml = (v) => `title: 定义冒烟 v${v}\ncode: DEF-${v}\nsteps:\n  - key: a\n    title: 第一步\n    body: <p>STEP-BODY-SECRET-${v}</p>\n${v > 1 ? '  - key: b\n    title: 第二步\n' : ''}`;
try {
  const end = Date.now() + 40_000;
  for (;;) { try { if ((await fetch(base + '/api/health')).ok) break; } catch {} if (Date.now() > end) throw new Error('server not ready'); await new Promise((x) => setTimeout(x, 250)); }
  await publish({ slug: 'def-sop', kind: 'sop', title: '定义冒烟', changelog: 'v1', files: [{ path: 'sop.yaml', content: yaml(1) }] });
  const d0 = await call('GET', '/api/sops/def-sop/definition', undefined, false);
  ok('draft 匿名 → 403', d0.status === 403, JSON.stringify(d0));
  const d1 = await call('GET', '/api/sops/def-sop/definition');
  ok('draft 管理员 → 200', d1.status === 200 && d1.body?.status === 'draft');
  await call('POST', '/api/sops/def-sop/publish', {});
  await publish({ slug: 'def-sop', kind: 'sop', title: '定义冒烟', changelog: 'v2', files: [{ path: 'sop.yaml', content: yaml(2) }] });
  const p = await call('GET', '/api/sops/def-sop/definition', undefined, false);
  ok('published 匿名 → 200，读当前生效版本', p.status === 200 && p.body?.version === p.body?.active_version, JSON.stringify(p.body));
  ok('只回步骤 key/标题，不带步骤正文', Array.isArray(p.body?.steps) && p.body.steps.every((s) => Object.keys(s).sort().join() === 'key,title') && !JSON.stringify(p.body).includes('STEP-BODY-SECRET'), JSON.stringify(p.body?.steps));
  const v1 = await call('GET', '/api/sops/def-sop/definition?version=1', undefined, false);
  ok('?version=1 读指定版本', v1.status === 200 && v1.body?.version === 1 && v1.body.steps.length === 1 && v1.body.code === 'DEF-1', JSON.stringify(v1.body));
  ok('不存在的版本 → 404', (await call('GET', '/api/sops/def-sop/definition?version=99', undefined, false)).status === 404);
  ok('坏 version → 400', (await call('GET', '/api/sops/def-sop/definition?version=abc', undefined, false)).status === 400);
  rmSync(join(TMP, 'data', 'apps', 'def-sop', 'v1'), { recursive: true, force: true });
  const cold = await call('GET', '/api/sops/def-sop/definition?version=1', undefined, false);
  ok('冷版本（目录不在）→ 404 version_not_materialized', cold.status === 404 && cold.body?.code === 'version_not_materialized', JSON.stringify(cold));
  await call('POST', '/api/sops/def-sop/deprecate', {});
  ok('deprecated 匿名 → 403', (await call('GET', '/api/sops/def-sop/definition', undefined, false)).status === 403);
  ok('deprecated 管理员 → 200', (await call('GET', '/api/sops/def-sop/definition')).status === 200);
  await publish({ slug: 'plain-app', kind: 'app', title: 'plain', changelog: 'x', files: [{ path: 'index.html', content: '<p>x</p>' }] });
  ok('非 SOP → 404', (await call('GET', '/api/sops/plain-app/definition')).status === 404);
  ok('不存在的 slug → 404', (await call('GET', '/api/sops/nope-sop/definition')).status === 404);
  // 流程图属于指定版本。步骤正文、附件和执行记录都不参与建图。
  const step = { input: '材料', rule: '核对齐全', output: '已核对的材料' };
  const business = [{ ...step, key: 'review', title: '复核', after: [] }, { ...step, key: 'accept', title: '验收', after: ['review'], pending: '待确定使用方' }];
  const work = [{ ...step, key: 'a', after: [], business: ['review'] }, { ...step, key: 'b', after: ['a'], business: ['review'] }];
  const map = { schema_version: 1, goal: '交付一份可复核的记录', business, work };
  const section = { key: 'receive', title: '材料接收与核对', area: '物资', output: '签收单', entry: 'review' };
  const catalog = { business: [section], work: { owner: '核对员', output: '核对记录', entry: 'b' } };
  const send = (graph) => publish({ slug: 'mapped', kind: 'sop', title: '合成核查', changelog: '核查规则', files: [
    { path: 'sop.yaml', content: yaml(2) },
    { path: 'sop-process.json', content: typeof graph === 'string' ? graph : JSON.stringify(graph) },
  ] });
  const readMap = (extra = '', admin = false) => call('GET', '/api/sops/mapped/definition?process=1' + extra, undefined, admin);
  const card = async () => (await call('GET', '/api/sops', undefined, false)).body.find(s => s.slug === 'mapped');
  ok('同步含流程图的版本', (await send(map)).ok);
  ok('草稿不显示流程图入口，读图沿用定义的可见范围', !(await card()).has_process_map && (await readMap()).status === 403);
  ok('流程定义文件不作为执行附件或预览页面提供', (await call('GET', '/sop/mapped/sop-process.json')).status === 404
    && (await call('GET', '/apps/mapped/sop-process.json')).status === 404);
  await call('POST', '/api/sops/mapped/publish', {});
  const summary = await card(), first = await readMap();
  ok('清单只提示有图，原定义接口不扩充正文', summary.has_process_map === true && !JSON.stringify(summary).includes(map.goal)
    && !('process_map' in (await call('GET', '/api/sops/mapped/definition')).body));
  ok('按需取双层图，保留待确认条件和步骤来源，不返回正文', first.body?.process_map?.goal === map.goal
    && first.body.process_map.business[1].pending === business[1].pending
    && first.body.process_map.work[1].title === '第二步' && !JSON.stringify(first.body).includes('STEP-BODY-SECRET'));
  for (const [label, bad] of [
    ['JSON 损坏', '{'], ['格式版本不支持', { ...map, schema_version: 2 }],
    ['缺步骤', { ...map, work: [{ ...work[0], key: 'other' }] }],
    ['缺业务节点', { ...map, work: [{ ...work[0], business: ['absent'] }] }],
    ['步骤无业务对应', { ...map, work: [{ ...work[0], business: [] }] }],
    ['同层重复', { ...map, work: [work[0], work[0]] }],
    ['缺少明确的前置关系', { ...map, work: [{ ...work[0], after: undefined }] }],
    ['重复引用', { ...map, work: [{ ...work[0], business: ['review', 'review'] }] }],
    ['规则为空', { ...map, business: [{ ...business[0], rule: '  ' }] }],
    ['超长说明', { ...map, goal: '测'.repeat(601) }],
    ['空工作层', { ...map, work: [] }],
    ['业务节点超过上限', { ...map, business: Array.from({ length: 49 }, (_, i) => ({ ...business[0], key: i ? 'extra' + i : 'review' })) }],
    ['缺依赖', { ...map, work: [{ ...work[0], after: ['unknown'] }] }],
    ['跨层当依赖', { ...map, work: [{ ...work[0], after: ['review'] }] }],
    ['自环', { ...map, work: [{ ...work[0], after: ['a'] }] }],
    ['业务成环', { ...map, business: [{ ...business[0], after: ['accept'] }, business[1]] }],
    ['工作成环', { ...map, work: [{ ...work[0], after: ['b'] }, work[1]] }],
    ['混入正文', { ...map, work: [{ ...work[0], body: '多余字段' }] }],
    ['目录重复业务标识', { ...map, catalog: { business: [section, section] } }],
    ['目录跨版步骤', { ...map, catalog: { ...catalog, work: { entry: 'old' } } }],
    ['目录没有业务范围', { ...map, catalog: { business: [section, { ...section, key: 'other' }] } }],
    ['目录业务入口越界', { ...map, catalog: { business: [{ ...section, nodes: ['review'], entry: 'accept' }] } }],
    ['目录悬空业务节点', { ...map, catalog: { business: [{ ...section, nodes: ['review', 'missing'] }] } }],
    ['目录未声明的执行地址', { ...map, catalog: { ...catalog, work: { url: '/run' } } }],
    ...[[0], [-3], [1.2], ['3'], [Number.MAX_SAFE_INTEGER + 1], [3, 3], '外部链接', null,
      Array.from({ length: 13 }, (_, i) => i + 1)].map((ids, i) =>
      ['非法工作台引用 ' + i, { ...map, work: [{ ...work[0], workbench_ids: ids }] }]),
  ]) {
    const res = await send(bad);
    ok('同步拒绝' + label, !res.ok && (await res.text()).includes('sop-process.json'), String(res.status));
  }
  ok('错误声明不影响当前版本', (await readMap()).body?.version === 1);
  ok('允许同层前向引用', (await send({ ...map, goal: '第二版', work: [...work].reverse() })).ok);
  ok('历史图不跟随当前版本变化', (await readMap('&version=1')).body?.process_map?.goal === map.goal && (await readMap()).body?.process_map?.goal === '第二版');
  writeFileSync(join(TMP, 'data', 'apps', 'mapped', 'v2', 'sop-process.json'), '{');
  ok('图损坏仍能读原定义，不借用上一版', (await readMap()).body?.process_map_error && (await call('GET', '/api/sops/mapped/definition')).body?.steps?.length === 2);
  // 合成步骤很短，去掉声明后体积减少一半以上。先确认原有的发布检查仍拦截，再验证有意精简的版本。
  const stepsOnly = { slug: 'mapped', kind: 'sop', title: '合成核查', changelog: '只保留步骤', files: [{ path: 'sop.yaml', content: yaml(2) }] };
  const shrink = await publish(stepsOnly);
  ok('未确认精简时原发布门禁仍生效', !shrink.ok && (await shrink.text()).includes('体积骤降') && (await readMap()).body?.version === 2);
  const onlySteps = await publish({ ...stepsOnly, force: true });
  const current = (await readMap()).body;
  ok('新版本移除图后卡片与定义同步恢复，历史图仍可读', onlySteps.ok && current?.version === 3 && !current?.process_map
    && !current?.process_map_error && !(await card()).has_process_map && (await readMap('&version=1')).body?.process_map?.goal === map.goal);
  // 给已发布的规程补图，保持快照和在途任务原样。
  const run = (await call('POST', '/api/sop/runs', { slug: 'mapped' })).body;
  const readRun = async () => (await call('GET', '/api/sop/runs/' + run.id)).body;
  const before = await readRun();
  const folder = join(TMP, 'data', 'sop-process-maps', 'mapped');
  mkdirSync(folder, { recursive: true });
  const attach = (v, doc) => writeFileSync(join(folder, 'v' + v + '.json'), JSON.stringify(doc));
  const supplement = { ...map, goal: '仅作本版说明' };
  attach(1, supplement); attach(2, supplement);
  ok('补图不跨版本，也不覆盖原版声明或掩盖损坏', !(await card()).has_process_map
    && (await readMap('&version=1')).body?.process_map?.goal === map.goal && (await readMap('&version=2')).body?.process_map_error);
  attach(3, { ...supplement, work: [{ ...work[0], key: 'missing' }] });
  const badMap = await readMap();
  ok('市场补图同样核对本版步骤，出错仍可读步骤', badMap.body?.process_map_error && !badMap.body?.process_map && badMap.body?.steps.length === 2);
  writeFileSync(join(folder, 'v3.json'), ' '.repeat(524289));
  ok('过大的补图不影响读取步骤', (await readMap()).body?.process_map_error && (await readMap()).body?.steps.length === 2);
  attach(3, supplement);
  const added = await readMap();
  ok('市场给已发布版本补图，无须重发或重启', (await card()).has_process_map && added.body?.process_map?.goal === supplement.goal
    && added.body?.version === 3 && added.body?.active_version === 3 && !(await call('GET', '/api/sops/mapped/definition')).body.process_map);
  attach(3, { ...supplement, business: [{ ...business[0], workbench_ids: [21] }, business[1]],
    work: [work[0], { ...work[1], workbench_ids: [21, 22] }] });
  const linked = (await readMap()).body?.process_map;
  ok('两层按版本读工作台编号，清单与旧版不夹带节点引用', linked?.business[0].workbench_ids?.[0] === 21
    && linked.work[1].workbench_ids.join() === '21,22' && !linked.work[0].workbench_ids
    && !JSON.stringify(await card()).includes('workbench_ids') && !(await readMap('&version=1')).body.process_map.business[0].workbench_ids);
  attach(3, { ...supplement, catalog });
  const listed = (await readMap()).body?.process_map?.catalog;
  ok('独立业务名称和工作入口按版本读取，目录信息不扩大清单和历史定义', listed?.business[0].title === section.title
    && listed?.work.entry === 'b' && !JSON.stringify(await card()).includes(section.title) && !(await readMap('&version=1')).body?.process_map?.catalog);
  attach(3, { ...supplement, catalog: { business: [{ ...section, nodes: ['review'] }, { ...section, key: 'check', title: '清单复核', nodes: ['review', 'accept'] }] } });
  ok('同一工作可支撑两套业务，允许共享环节', (await readMap()).body?.process_map?.catalog?.business.length === 2);
  ok('补图前后执行记录与版本不变', before?.status === 'running' && before.sop_version === 3 && JSON.stringify(await readRun()) === JSON.stringify(before));
  rmSync(join(folder, 'v3.json'));
  ok('撤下补图后原入口自动恢复', !(await card()).has_process_map && !(await readMap()).body?.process_map);
  attach(3, supplement);
  await call('POST', '/api/sops/mapped/deprecate', {});
  ok('停用后补图入口隐藏，匿名读图被拒绝', !(await card()).has_process_map && (await readMap()).status === 403);
  ok('停用后历史图同样受限', (await readMap('&version=1')).status === 403 && (await readMap('&version=1', true)).body?.process_map?.goal === map.goal);
  rmSync(join(TMP, 'data', 'apps', 'mapped', 'v3'), { recursive: true, force: true });
  ok('冷存版本有补图也不能脱离定义单独读', (await readMap('', true)).body?.code === 'version_not_materialized');
} catch (e) {
  fail++; console.error(String(e?.stack ?? e));
} finally {
  server.kill();
  await stopped;
  if (fail && serverErr) console.log(serverErr.slice(-1200));
  await gh.close();
  rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
}
console.log(`sop-definition-smoke: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
