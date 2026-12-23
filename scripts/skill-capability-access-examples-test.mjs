#!/usr/bin/env node
/**
 * 技能 wm-capability-access 里写的都是真的（防漂移，渐进开放第 16 篇七之一）：
 *   - 标了 ```json mcp:<工具>``` 的代码块，按先后在隔离实例上经 /mcp 逐个调用，都要成功；
 *   - 标了 ```json rest:<工具>``` 的代码块，经 POST /api/mcp-rest/tools/<工具> 调用，都要 2xx；
 *   - {{ref}}、{{result_id}} 换成前面拿到的值：ref 是技能里 access_request 那一步的申请编号（这里由管理员当场批准，模拟「等批」），
 *     result_id 是脚本自己调出来的一份大结果的引用编号；
 *   - 技能里点名的字段（catalog 的四个键、how_to_detail、input_schema、ref、status、result_ref 的五个键、summary、how_to_fetch、
 *     text、total_chars、next_offset、openapi_url、rest_base、X-Content-Sha256）在真实应答里都有；
 *   - 技能里写的数（64 KB、32768、15 分钟、20 份，申请理由 500 字、每会话每小时 10 条）和代码里的常量对得上；
 *   - 技能里写的说法（MCP 没批回 Method not found；REST 没批 403、没这个工具 404；offset 越界回空）和真实行为一致。
 *   - references/rest.md：标了 ```sh rest:<名字>``` 的例子按先后用 bash 和 curl 真跑，结果逐个核；地址表和 surfaces/routes.json 里的路由一条不多一条不少；
 *     状态码表里能在一个隔离实例上打出来的都真的打出来（409 由 mcp-grant-scope-smoke、502 由 mcp-rest-smoke 打）；写的时长和大小和代码里的常量对得上。
 * 代码改了、技能没跟上，这里会红。隔离实例：全新数据目录、NODE_ENV=test、合成的管理口令，用测试专用的 WM_MCP_RESULT_LIMITS 把阈值调到 16 000 字节：目录（约 11 KB）照常整份回，设计规范（约 24 KB）给引用。
 *   node scripts/skill-capability-access-examples-test.mjs
 */
import { freePort } from './lib/free-port.mjs';
import { startFakeGithub, ghPublish } from './github-fixture.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = resolve(import.meta.dirname, '..');
const SKILL = join(ROOT, 'skills', 'wm-capability-access', 'SKILL.md');
const REST_DOC = join(ROOT, 'skills', 'wm-capability-access', 'references', 'rest.md');
const ADMIN = 'skill-capability-synthetic-admin';
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${typeof extra === 'string' ? extra : JSON.stringify(extra)}`); } };
const J = (x) => JSON.stringify(x);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const text = readFileSync(SKILL, 'utf8').replace(/\r\n/g, '\n');
const blocks = [...text.matchAll(/```json (mcp|rest):([a-z_]+)\n([\s\S]*?)```/g)].map((m, i) => ({ n: i + 1, via: m[1], tool: m[2], body: m[3] }));

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const data = join(ROOT, 'tmp', `skill-capability-${Date.now().toString(36)}`);
rmSync(data, { recursive: true, force: true });
mkdirSync(join(data, 'home'), { recursive: true });
const gh = await startFakeGithub(); // 自产台只能从仓库同步：替身仓库
const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', pathToFileURL(join(ROOT, 'scripts', 'identity-fake-preload.mjs')).href, 'server/src/index.ts'], {
  cwd: ROOT,
  env: { PATH: process.env.PATH, HOME: join(data, 'home'), NODE_ENV: 'test', WM_LOGIN_GATE: 'enforce', WM_GITHUB_API: gh.api, IDENTITY_SEAM_ROOT: ROOT, IDENTITY_FAKE_ADMIN_GRANT: 'admin', PORT: String(port), WM_CONTROL_PORT: '0', DATA_DIR: data, ADMIN_TOKEN: ADMIN, MCP_GATEWAY: 'on', REDIS_URL: '', MARKET_PUBLIC_URL: base, WM_MCP_RESULT_LIMITS: 'inline=16000,ttl=600000' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
child.stdout.on('data', (d) => { log += String(d); });
child.stderr.on('data', (d) => { log += String(d); });

try {
  let up = false;
  for (const end = Date.now() + 60000; !up && Date.now() < end && child.exitCode === null;) {
    try { up = (await fetch(`${base}/api/health`)).status === 200; } catch { /* 还没起来 */ }
    if (!up) await sleep(200);
  }
  if (!up) throw new Error('实例没起来\n' + log.slice(-1500));
  const AT = { 'x-admin-token': ADMIN };
  const call = async (method, path, body, headers = {}) => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const t = await r.text();
    let json = null; try { json = JSON.parse(t); } catch { /* 不是 JSON */ }
    return { status: r.status, text: t, json, headers: r.headers };
  };
  const rpc = async (token, name, args) => {
    const r = await call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { authorization: `Bearer ${token}` });
    const t = r.json?.result?.content?.[0]?.text ?? '';
    let payload = null; try { payload = JSON.parse(t); } catch { /* 出错时是一句话 */ }
    return { rpcError: r.json?.error ?? null, isError: r.json?.result?.isError === true, text: t, payload };
  };
  const made = await call('POST', '/api/mcp/sessions', { name: 'skill-agent' }, AT);
  const sess = { id: made.json?.id, token: made.json?.token };
  await call('PUT', `/api/mcp/sessions/${sess.id}/grants`, { grants: ['design_standard'] }, AT);
  const auth = { authorization: `Bearer ${sess.token}` };

  // 一份大结果：给 {{result_id}} 用，也用来核第五节写的字段
  const big = await rpc(sess.token, 'design_standard', {});
  const ref = big.payload?.result_ref;
  const vars = { result_id: ref?.id ?? '' };

  console.log('一、技能里的例子逐个真跑');
  ok('技能里有例子可验：四种调法都有（access_info、access_request、result_read、REST）', ['access_info', 'access_request', 'result_read'].every((t) => blocks.some((b) => b.via === 'mcp' && b.tool === t)) && blocks.some((b) => b.via === 'rest'), blocks.map((b) => `${b.via}:${b.tool}`));
  const seen = {};
  for (const b of blocks) {
    let args;
    try { args = JSON.parse(b.body.replace(/\{\{([a-z_]+)\}\}/g, (_, k) => vars[k] ?? `{{${k}}}`)); } catch (e) { ok(`第 ${b.n} 个例子（${b.via}:${b.tool}）是合法的 JSON`, false, e.message); continue; }
    const unresolved = JSON.stringify(args).match(/\{\{[a-z_]+\}\}/);
    if (unresolved) { ok(`第 ${b.n} 个例子（${b.via}:${b.tool}）的占位都换得上`, false, unresolved[0]); continue; }
    if (b.via === 'mcp') {
      const r = await rpc(sess.token, b.tool, args);
      ok(`第 ${b.n} 个例子（mcp:${b.tool} ${J(args).slice(0, 60)}）调得通`, !r.isError && !r.rpcError && r.payload !== null, r.rpcError ?? r.text.slice(0, 160));
      (seen[b.tool] ??= []).push({ args, out: r.payload });
      // access_request 那一步：记下编号，再由管理员当场批准（模拟「等批」），后面的 {ref} 和 REST 例子就有了授权
      if (b.tool === 'access_request' && r.payload?.request?.ref) {
        vars.ref = r.payload.request.ref;
        const appr = await call('POST', `/api/mcp/access-requests/${r.payload.request.id}/approve`, { note: '合成：技能例子' }, AT);
        ok('（准备）管理员批准技能里的那条申请', appr.status === 200, appr.text.slice(0, 120));
      }
    } else {
      const r = await call('POST', `/api/mcp-rest/tools/${b.tool}`, args, auth);
      ok(`第 ${b.n} 个例子（rest:${b.tool}）调得通`, r.status >= 200 && r.status < 300, `${r.status} ${r.text.slice(0, 120)}`);
    }
  }

  console.log('二、技能点名的字段在真实应答里都有');
  let idx = seen.access_info?.find((x) => Object.keys(x.args).length === 0)?.out;
  // 目录增长后也可能超过这个测试刻意调低的内联阈值，按技能里的取件步骤核对原文。
  if (idx?.result_ref) {
    const ref = idx.result_ref;
    const url = new URL(ref.url, base);
    if (url.origin !== base) throw new Error('目录的结果引用不是本站地址');
    const reply = await fetch(url, { headers: auth, redirect: 'error' });
    const raw = await reply.text();
    const digest = createHash('sha256').update(raw).digest('hex');
    const verified = reply.ok && reply.headers.get('x-content-sha256') === ref.sha256 && digest === ref.sha256;
    ok('取回引用的目录并核对 SHA-256', verified, reply.status);
    idx = verified ? JSON.parse(raw) : null;
  }
  ok('access_info 默认：catalog 每项有 name、description、category、granted，不带 input_schema；有 how_to_detail、openapi_url、rest_base',
    Array.isArray(idx?.catalog) && idx.catalog.every((t) => typeof t.name === 'string' && typeof t.description === 'string' && typeof t.category === 'string' && typeof t.granted === 'boolean' && !('input_schema' in t))
    && typeof idx.how_to_detail === 'string' && typeof idx.openapi_url === 'string' && typeof idx.rest_base === 'string', Object.keys(idx ?? {}));
  const det = seen.access_info?.find((x) => x.args.tool)?.out;
  ok('access_info {tool}：tool 里有 name、description、category、granted、input_schema', ['name', 'description', 'category', 'granted', 'input_schema'].every((k) => det?.tool && k in det.tool), Object.keys(det?.tool ?? {}));
  const req = seen.access_request?.[0]?.out;
  ok('access_request：应答里有 ref（mcp-N），status 是 pending', /^mcp-\d+$/.test(req?.request?.ref ?? '') && req.request.status === 'pending', req);
  const byRef = seen.access_info?.find((x) => x.args.ref)?.out;
  ok('access_info {ref}：批了之后 status 是 approved', byRef?.request?.status === 'approved', byRef);
  ok('大结果：result_ref 有 id、url、sha256、bytes、expires_at，另有 summary、how_to_fetch', ref && ['id', 'url', 'sha256', 'bytes', 'expires_at'].every((k) => k in ref) && big.payload.summary && typeof big.payload.how_to_fetch === 'string', big.text.slice(0, 200));
  const got = await fetch(ref.url, { headers: auth });
  const gotText = await got.text();
  ok('用同一个令牌 GET result_ref.url：拿到原来那份，X-Content-Sha256 和 sha256 对得上', got.status === 200 && got.headers.get('x-content-sha256') === ref.sha256 && createHash('sha256').update(gotText).digest('hex') === ref.sha256, got.status);
  const rr = seen.result_read?.[0]?.out;
  ok('result_read：有 text、total_chars、next_offset', rr && typeof rr.text === 'string' && typeof rr.total_chars === 'number' && 'next_offset' in rr, rr && Object.keys(rr));
  for (const k of ['how_to_detail', 'input_schema', 'openapi_url', 'rest_base', 'result_ref', 'summary', 'how_to_fetch', 'total_chars', 'next_offset', 'X-Content-Sha256', 'scopable', 'granted']) {
    ok(`技能里写到了 \`${k}\``, text.includes(k));
  }

  console.log('三、技能写的数和代码里的常量对得上');
  const { MCP_RESULT_DEFAULTS, MCP_RESULT_READ_DEFAULT, MCP_RESULT_READ_MAX } = await import('../server/src/mcp-result-limits.ts');
  const indexSrc = readFileSync(join(ROOT, 'server', 'src', 'index.ts'), 'utf8');
  const keep = Number(/const MCP_RESULT_KEEP = (\d+);/.exec(indexSrc)?.[1]);
  ok(`阈值 ${MCP_RESULT_DEFAULTS.inline / 1024} KB`, text.includes(`超过 ${MCP_RESULT_DEFAULTS.inline / 1024} KB`), MCP_RESULT_DEFAULTS);
  ok(`引用 ${MCP_RESULT_DEFAULTS.ttl / 60000} 分钟过期`, text.includes(`${MCP_RESULT_DEFAULTS.ttl / 60000} 分钟过期`), MCP_RESULT_DEFAULTS);
  ok(`result_read 一段缺省 ${MCP_RESULT_READ_DEFAULT} 个字符，在代码里读写到 ${MCP_RESULT_READ_MAX}`, text.includes(`一段缺省 ${MCP_RESULT_READ_DEFAULT} 个字符`) && text.includes(`\`length\` 写到 ${MCP_RESULT_READ_MAX}`) && text.includes(`"length": ${MCP_RESULT_READ_MAX} }`), [MCP_RESULT_READ_DEFAULT, MCP_RESULT_READ_MAX]);
  ok(`每个会话最多留最新的 ${keep} 份`, Number.isInteger(keep) && text.includes(`最多留最新的 ${keep} 份`), keep);
  const reasonMax = Number(/const ACCESS_REASON_MAX = (\d+);/.exec(indexSrc)?.[1]);
  const hourlyMax = Number(/const ACCESS_REQUEST_HOURLY_MAX = (\d+);/.exec(indexSrc)?.[1]);
  ok(`申请理由不超过 ${reasonMax} 字`, Number.isInteger(reasonMax) && text.includes(`不超过 ${reasonMax} 字`), reasonMax);
  ok(`每会话每小时最多 ${hourlyMax} 条申请`, Number.isInteger(hourlyMax) && text.includes(`每会话每小时最多 ${hourlyMax} 条`), hourlyMax);

  console.log('四、技能写的说法和真实行为一致');
  const notGrantedMcp = await rpc(sess.token, 'workbench_vars_set', { id: 1, key: 'x', value: 1 });
  const unknownMcp = await rpc(sess.token, 'no_such_tool', {});
  ok('MCP：没批和不存在同一句 Method not found', /Method not found/.test(notGrantedMcp.rpcError?.message ?? '') && notGrantedMcp.rpcError?.message === unknownMcp.rpcError?.message, [notGrantedMcp.rpcError, unknownMcp.rpcError]);
  const notGrantedRest = await call('POST', '/api/mcp-rest/tools/workbench_vars_set', { id: 1, key: 'x', value: 1 }, auth);
  const unknownRest = await call('POST', '/api/mcp-rest/tools/no_such_tool', {}, auth);
  ok('REST：没批 403 带 hint，没这个工具 404', notGrantedRest.status === 403 && typeof notGrantedRest.json?.hint === 'string' && unknownRest.status === 404, [notGrantedRest.status, unknownRest.status]);
  const past = await rpc(sess.token, 'result_read', { id: ref.id, offset: 10 ** 9 });
  ok('result_read 的 offset 超出末尾：不报错，回空的 text', !past.isError && past.payload?.text === '' && past.payload.next_offset === null, past.text.slice(0, 120));
  const longReason = await rpc(sess.token, 'access_request', { tools: ['workbench_list'], reason: '长'.repeat(reasonMax + 1) });
  const fitReason = await rpc(sess.token, 'access_request', { tools: ['workbench_list'], reason: '长'.repeat(reasonMax) });
  ok(`申请理由：${reasonMax + 1} 字被拒，${reasonMax} 字收下`, longReason.isError && !fitReason.isError && /^mcp-\d+$/.test(fitReason.payload?.request?.ref ?? ''), [longReason.text.slice(0, 80), fitReason.text.slice(0, 80)]);
  const unknownDetail = await rpc(sess.token, 'access_info', { tool: 'no_such_tool' });
  ok('按名字取详情：名字不在目录里会报错', unknownDetail.isError, unknownDetail.text.slice(0, 120));
  const listed = (await call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, auth)).json?.result?.tools?.map((t) => t.name) ?? [];
  ok('tools/list 里有免授权的看目录、提申请、读技能、分段读大结果', ['access_info', 'access_request', 'skill_search', 'skill_read', 'result_read'].every((n) => listed.includes(n)), listed);

  console.log('五、references/rest.md：例子用 curl 逐个真跑');
  const doc = readFileSync(REST_DOC, 'utf8').replace(/\r\n/g, '\n');
  const sh = Object.fromEntries([...doc.matchAll(/```sh rest:([a-z_]+)\n([\s\S]*?)```/g)].map((m) => [m[1], m[2]]));
  const SLUG = 'files-demo';
  const pub = await ghPublish(base, gh, { slug: SLUG, title: '合成：文件台', files: [{ path: 'index.html', content: '<h1>demo</h1>' }] }, AT);
  await call('POST', `/api/apps/${SLUG}/data`, { data: { title: '合成的一条提交' } });
  // 数据视图台：管理层登记、建数据集、写行，再把查询批给这个会话
  await fetch(`${base}/api/auth/viewer`, { headers: { cookie: `session_id=${SESSIONS.alpha}` } });
  const g = (await call('POST', '/api/grants', { principal: 'user:alpha', role: 'management', scope: '*', reason: '合成：技能例子' })).json?.grant?.id;
  await call('POST', `/api/grants/${g}/submit`);
  await call('POST', `/api/grants/${g}/approve`);
  const mgr = { cookie: `session_id=${SESSIONS.alpha}`, origin: base, 'sec-fetch-site': 'same-origin' };
  await call('POST', '/api/bench-views', { slug: 'demo', title: '合成：数据台' }, mgr);
  await call('PUT', '/api/bench-views/demo/datasets/orders', { key: ['id'], columns: [{ name: 'id', type: 'integer' }, { name: 'day', type: 'date' }] }, mgr);
  await call('POST', '/api/bench-views/demo/datasets/orders/rows?op=replace', [{ id: 1, day: '2026-01-01' }, { id: 2, day: '2026-01-02' }, { id: 3, day: '2026-01-03' }], mgr);
  const caller = (await call('POST', '/api/mcp/sessions', { name: 'rest-doc' }, AT)).json;
  await call('PUT', `/api/mcp/sessions/${caller.id}/grants`, { grants: ['app_files_upload', 'app_files_list', 'app_data_list', 'design_standard'] }, AT);
  const bg = await call('PUT', '/api/bench-views/demo/mcp-grants', { session: 'rest-doc', tools: ['dataset_query'], note: '合成' }, mgr);
  ok('（准备）自产台、数据台、会话和授予都有了', pub.status === 201 && typeof caller.token === 'string' && bg.status === 200, [pub.status, bg.status, bg.text.slice(0, 160)]);

  const work = join(data, 'rest-work');
  mkdirSync(work, { recursive: true });
  const csv = Array.from({ length: 400 }, (_, i) => `${i},合成\n`).join('');
  writeFileSync(join(work, 'report.csv'), csv);
  const env = { PATH: process.env.PATH, HOME: work, MARKET: base, TOKEN: caller.token, SLUG };
  const ran = new Set(['setup']);
  const run = (name) => {
    ran.add(name);
    const r = spawnSync('bash', ['-euo', 'pipefail', '-c', `${sh.setup ?? ''}\n${sh[name] ?? 'exit 99'}`], { cwd: work, env, encoding: 'utf8', timeout: 30000 });
    let json = null; try { json = JSON.parse(r.stdout); } catch { /* 写进了文件，或者没成 */ }
    return { code: r.status, json, text: `${r.stdout}${r.stderr}`.slice(0, 200) };
  };
  const file = (name) => { try { return readFileSync(join(work, name), 'utf8'); } catch { return ''; } };
  const bearer = { authorization: `Bearer ${caller.token}` };

  let r = run('openapi');
  const paths = Object.keys(JSON.parse(file('openapi.json') || '{}').paths ?? {});
  ok('openapi：拿到接口说明，只列这个会话能调的', r.code === 0 && paths.includes('/api/mcp-rest/apps/{slug}/files/{name}') && paths.includes('/api/mcp-rest/tools/design_standard') && !paths.includes('/api/mcp-rest/tools/workbench_summary'), [r.code, r.text, paths]);
  r = run('access_request');
  ok('access_request：收下申请，等批', r.code === 0 && r.json?.request?.status === 'pending', r.text);
  env.REF = r.json?.request?.ref ?? '';
  await call('POST', `/api/mcp/access-requests/${r.json?.request?.id}/approve`, { note: '合成：技能例子' }, AT);
  r = run('request_status');
  ok('request_status：按编号查到已经批了', r.code === 0 && /^mcp-\d+$/.test(env.REF) && r.json?.request?.status === 'approved', [env.REF, r.text]);
  r = run('workbench_summary');
  ok('workbench_summary：批了就调得通', r.code === 0 && r.json !== null, r.text);
  const mine = (await call('POST', '/api/mcp-rest/tools/access_info', { tool: 'dataset_query' }, bearer)).json?.tool;
  ok('access_info 按名字取：看得到手上有哪些台', J(mine?.granted_benches) === J(['demo']) && doc.includes('`granted_benches`'), mine?.granted_benches);
  r = run('dataset_query');
  ok('dataset_query：按条件查到台里的两行', r.code === 0 && r.json?.rows?.length === 2, r.text);
  r = run('submissions');
  ok('submissions：读到自产台收到的提交，翻页的两个字段都有', r.code === 0 && r.json?.items?.length === 1 && ['has_more', 'next_before_id'].every((k) => k in r.json && doc.includes(k)), r.text);
  const large = (await call('POST', '/api/mcp-rest/tools/design_standard', {}, bearer)).json?.result_ref;
  env.RESULT_URL = large?.url ?? '';
  r = run('result');
  ok('result：按 result_ref.url 一次取完，sha256 对得上', r.code === 0 && createHash('sha256').update(file('result.json')).digest('hex') === large?.sha256, r.text);
  r = run('upload');
  ok('upload：存好了，服务端核过 sha256', r.code === 0 && r.json?.integrity === 'sha256-verified' && r.json.sha256 === createHash('sha256').update(csv).digest('hex'), r.text);
  env.FILE_ID = String(r.json?.id ?? '');
  ok('upload：应答里的 url 是脚本用的地址，download_url 是页面用的', r.json?.url?.endsWith(`/api/mcp-rest/apps/${SLUG}/files/${env.FILE_ID}`) && r.json.download_url?.endsWith(`/api/apps/${SLUG}/files/${env.FILE_ID}`), [r.json?.url, r.json?.download_url]);
  r = run('files');
  ok('files：列表里有刚传的那份', r.code === 0 && r.json?.items?.[0]?.id === Number(env.FILE_ID) && r.json.items[0].original_name === 'report.csv', r.text);
  r = run('download');
  ok('download：下下来和原文件一样', r.code === 0 && file('copy.csv') === csv, r.text);
  writeFileSync(join(work, 'copy.csv'), 'x'.repeat(100)); // 断在半路：前 100 字节做上记号，整份重下的话记号就没了
  r = run('download');
  ok('download：断了再跑一遍，只取剩下的', r.code === 0 && file('copy.csv') === 'x'.repeat(100) + Buffer.from(csv).subarray(100).toString('utf8'), r.text);
  writeFileSync(join(work, 'copy.csv'), csv); // 已经下完了
  r = run('download');
  ok('download：下完再跑，416、退出码 22，文件没动', r.code === 22 && file('copy.csv') === csv, [r.code, r.text]);
  r = run('upload_ticket');
  env.UPLOAD_URL = r.json?.upload_url ?? '';
  ok('upload_ticket：拿到一次性的地址', r.code === 0 && env.UPLOAD_URL.includes('/api/mcp-rest/uploads/'), r.text);
  const token = env.TOKEN; env.TOKEN = '';
  r = run('upload_by_ticket');
  const again = run('upload_by_ticket');
  env.TOKEN = token;
  ok('upload_by_ticket：不用令牌传上去了；同一张票再用就不行', r.code === 0 && r.json?.integrity === 'sha256-verified' && again.code === 22, [r.text, again.text]);
  // Python 那段：原样跑一遍；再借它的 call 去取一份大结果、去碰一个没批的工具
  const py = /```python rest:python\n([\s\S]*?)```/.exec(doc)?.[1] ?? '';
  const python = (tail) => { const x = spawnSync('python3', ['-c', py + tail], { cwd: work, env: { ...env, PYTHONIOENCODING: 'utf-8' }, encoding: 'utf8', timeout: 30000 }); return { code: x.status, out: x.stdout ?? '', err: x.stderr ?? String(x.error ?? '') }; };
  let p = python('');
  ok('python：原样跑，查到台里的三行', py !== '' && p.code === 0 && /'day': '2026-01-03'/.test(p.out) && (p.out.match(/'day':/g) ?? []).length === 3, [p.code, p.out.slice(0, 200), p.err.slice(-200)]);
  p = python("\nx = call('design_standard'); print(json.dumps(sorted(x)), len(json.dumps(x)))\n");
  ok('python：结果太大时自己再取一次，拿到的是全文', p.code === 0 && !p.out.includes('result_ref') && Number(p.out.trim().split(' ').pop()) > 16000, [p.code, p.out.slice(-200), p.err.slice(-200)]);
  p = python("\ncall('workbench_register')\n");
  ok('python：没批的工具，报出 403 和下一步；令牌不进报错', p.code === 1 && /RuntimeError: 403 .*access_request/.test(p.err) && !p.err.includes(token), [p.code, p.err.slice(-300)]);
  ok('文档里的例子一个不落都跑了', Object.keys(sh).every((n) => ran.has(n)) && Object.keys(sh).length === 13, Object.keys(sh).filter((n) => !ran.has(n)));

  console.log('六、references/rest.md：地址表、状态码、时长和大小');
  const shape = (p) => p.replace(/<[^>]+>|:[A-Za-z]+/g, '*');
  const inDoc = [...doc.matchAll(/^\| `(GET|POST|PUT|DELETE) (\/[^`]+)` \|/gm)].map((m) => `${m[1]} ${shape(m[2])}`).sort();
  const inCode = JSON.parse(readFileSync(join(ROOT, 'surfaces', 'routes.json'), 'utf8')).apps.flat().map((x) => x.split('  <- ')[0]).filter((x) => /^[A-Z]+ (\/openapi\.json$|\/api\/mcp-rest\/)/.test(x)).map(shape).sort();
  ok(`地址表和路由快照一条不多一条不少（${inCode.length} 条）`, inCode.length > 0 && J(inDoc) === J(inCode), { 文档多写: inDoc.filter((x) => !inCode.includes(x)), 文档漏写: inCode.filter((x) => !inDoc.includes(x)) });
  const src = (f) => readFileSync(join(ROOT, 'server', 'src', f), 'utf8');
  const put = (name, body, headers = {}) => fetch(`${base}/api/mcp-rest/apps/${SLUG}/files/${name}`, { method: 'PUT', headers: { ...bearer, ...headers }, body });
  const got2 = {
    400: await put('a.txt', 'hi', { 'x-content-sha256': '0'.repeat(64) }),
    401: await fetch(`${base}/openapi.json`, { headers: { authorization: `Bearer ${'0'.repeat(64)}` } }),
    403: await fetch(`${base}/api/mcp-rest/sop/runs/1`, { headers: bearer }),
    404: await fetch(`${base}/api/mcp-rest/tools/no_such_tool`, { method: 'POST', headers: bearer }),
    413: await fetch(`${base}/api/mcp-rest/tools/app_files_upload`, { method: 'POST', headers: { ...bearer, 'content-type': 'application/json' }, body: J({ slug: SLUG, name: 'big.bin', size: 100 * 1024 * 1024 + 1, sha256: '0'.repeat(64) }) }),
    415: await put('fake.png', 'not a png', { 'content-type': 'image/png' }),
    416: await fetch(`${base}/api/mcp-rest/apps/${SLUG}/files/${env.FILE_ID}`, { headers: { ...bearer, range: 'bytes=999999-' } }),
  };
  for (const [code, res] of Object.entries(got2)) ok(`状态码 ${code}：文档写了，也真的这么回`, res.status === Number(code) && doc.includes(`| ${code} |`), res.status);
  // 每小时的申请上限：换着工具一条条提，直到被拦
  let info = (await call('POST', '/api/mcp-rest/tools/access_info', {}, bearer)).json;
  if (info?.result_ref) info = await (await fetch(info.result_ref.url, { headers: bearer })).json();
  ok('access_info 里写着这份文档在哪', info?.rest_hint?.includes('wm-capability-access') && info.rest_hint.includes('references/rest.md'), info?.rest_hint);
  const names = info.catalog.filter((t) => !t.granted && !t.bench_scoped).map((t) => t.name);
  let asked = 1, busy = null; // 上面已经提过一条
  for (const n of names) { const x = await call('POST', '/api/mcp-rest/tools/access_request', { tools: [n], reason: '合成：试上限' }, bearer); if (x.status !== 200) { busy = x; break; } asked++; }
  const perSession = [src('upload-tickets.ts'), src('download-tickets.ts')].map((s) => Number(/TICKETS_PER_SESSION = (\d+);/.exec(s)?.[1]));
  ok(`状态码 429：提到第 ${asked + 1} 条申请被拦，票的上限也写对了`, busy?.status === 429 && doc.includes(`每小时最多 ${asked} 条申请`) && perSession.every((n) => doc.includes(`最多 ${n} 张没用的票`)), [busy?.status, asked, perSession]);
  const denied = await got2[403].json();
  ok('403：文件类接口带 required_tool 和 hint', denied.required_tool === 'sop_run_get' && typeof denied.hint === 'string', denied);
  // 冒充远程：本机命令行不过登录门，看不出来
  const page = await call('GET', '/api/apps', undefined, { ...bearer, 'x-forwarded-for': '198.51.100.9' });
  ok('拿会话令牌调页面的接口：401 login_required', page.status === 401 && page.json?.error === 'login_required' && doc.includes('401 login_required'), [page.status, page.json]);
  const uploadMb = Number(/const UPLOAD_MAX = (\d+) \* 1024 \* 1024;/.exec(indexSrc)?.[1]);
  const upMin = Number(/UPLOAD_TICKET_TTL_MS = (\d+) \* 60_000;/.exec(src('upload-tickets.ts'))?.[1]);
  const downMin = Number(/DOWNLOAD_TICKET_TTL_MS = (\d+) \* 60_000;/.exec(src('download-tickets.ts'))?.[1]);
  const imageMb = Number(/bytes: (\d+) \* 1024 \* 1024/.exec(src('bench-image.ts'))?.[1]);
  const days = /min_expires_in_days: (\d+), max_expires_in_days: (\d+)/.exec(src('services/owner-personal-tokens.ts'));
  ok('令牌的期限：席位 1 小时，个人令牌和代码里的上下限一样', /SEAT_TOKEN_TTL_MS = 60 \* 60_000;/.test(src('services/seat-tokens.ts')) && doc.includes('| 1 小时，到期重换 |') && doc.includes(`| ${days?.[1]}～${days?.[2]} 天 |`), days?.slice(1));
  ok(`文件 ${uploadMb} MB、图片 ${imageMb} MB、上传票 ${upMin} 分钟、下载票 ${downMin} 分钟、结果 ${MCP_RESULT_DEFAULTS.ttl / 60000} 分钟、阈值 ${MCP_RESULT_DEFAULTS.inline / 1024} KB`,
    [`不超过 ${uploadMb} MB`, `不超过 ${imageMb} MB`, `${upMin} 分钟、只能用一次`, `${downMin} 分钟、默认一次`, `${MCP_RESULT_DEFAULTS.ttl / 60000} 分钟内有效`, `超过 ${MCP_RESULT_DEFAULTS.inline / 1024} KB`].every((t) => doc.includes(t)), [uploadMb, imageMb, upMin, downMin]);
} catch (e) {
  fail++;
  console.log(`  ✗ 没跑完：${e?.message ?? e}`);
} finally {
  await gh.close();
  child.kill('SIGTERM');
  await sleep(300);
  rmSync(data, { recursive: true, force: true });
}
console.log(`skill-capability-access-examples-test: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
