#!/usr/bin/env node
/**
 * 数据视图的 MCP 工具（docs/data-views.md 第十节 3b）。起隔离实例（假的登录提供方，NODE_ENV=test）：
 *
 *   一、没有授予：目录里没有这些工具，调用和「没有这个工具」一个样；台存不存在看不出来
 *   二、申请：必须写成 工具@bench:台（读也一样）；不和别的工具混；一次一个台；重复的认得；台没登记也照收（不泄露）
 *   三、系统管理员那条路给不了：会话的 grants 里写不进这些工具；管理口令看不了、批不了台上的申请；
 *       就算库里的 grants 被直接改了也不生效
 *   四、台的管理层批：普通员工批不了；批准之后生效；批过的不能再批；别的台的申请批不到
 *   五、只在批了的那个台、批了的那几个工具上生效：别的台、别的工具、别的会话都不行
 *   六、写：建数据集、写行（幂等键）、存视图；留痕里是 mcp:<会话名>；出错只有代号、说明、细目
 *   七、收回：立即失效；会话吊销之后它的申请批不了
 *   七之二、「等你拍板」里的待批清单：只有有拍板权限的人看得到、答得了；答法和直接调路由是同一处判断
 *   七之二b、写成卡片号、卡片还没开台库的申请：看得到、批得成（批准时顺带开台库）；不能登记台的角色批不了；
 *           驳回、会话吊销不开台库；改绑、删卡片时这种申请一起驳回
 *   八、入口关着：工具不在目录里、调不了、申请不了。网关关着：别的工具放开了，这些照样调不了
 *
 *   node scripts/bench-mcp-test.mjs              测本仓库
 *   node scripts/bench-mcp-test.mjs --root DIR   测另一棵目录树（变异测试用）
 */
import { request as httpRequest } from 'node:http';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { mock } from 'node:test';
import { spawn } from './owned-script-fixture.mjs';
import { spawn as spawnCli } from 'node:child_process';
import { SESSIONS } from './identity-fake-provider.mjs';
import { areaSeed } from './lib/area-seed.mjs';
import { freePort } from './lib/free-port.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = process.argv.indexOf('--root');
const ROOT = resolve(arg >= 0 ? process.argv[arg + 1] : join(HERE, '..'));
const OUT = join(HERE, '..', 'tmp', `bench-mcp-${process.pid}-${Date.now().toString(36)}`);
const PRELOAD = pathToFileURL(join(HERE, 'identity-fake-preload.mjs')).href;
const ADMIN_TOKEN = 'synthetic-bench-mcp-admin';
const REMOTE = { 'x-forwarded-for': '192.0.2.61' };
const PUBLIC_ORIGIN = 'https://market.example.test:9443';
const PUBLIC_HEADERS = { ...REMOTE, host: new URL(PUBLIC_ORIGIN).host, origin: PUBLIC_ORIGIN, 'sec-fetch-site': 'same-origin' };

let pass = 0, fail = 0;
const check = (ok, label, detail = '') => { if (ok) pass++; else fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${ok || !detail ? '' : `（${typeof detail === 'string' ? detail : JSON.stringify(detail)}）`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const running = [];
const openDbs = [];
const openDb = (p) => { const d = new DatabaseSync(p, { timeout: 5000 }); openDbs.push(d); return d; };
async function boot(name, extraEnv = {}, { expectFail = false } = {}) {
  const port = await freePort();
  const data = join(OUT, name, 'data'), home = join(OUT, name, 'home'), ext = join(OUT, name, 'ext');
  for (const d of [data, home, ext]) mkdirSync(d, { recursive: true });
  const env = {};
  for (const k of ['SystemRoot', 'WINDIR', 'PATH', 'PATHEXT', 'TEMP', 'TMP']) if (process.env[k]) env[k] = process.env[k];
  Object.assign(env, { HOME: home, PORT: String(port), WM_CONTROL_PORT: '0', DATA_DIR: data, NODE_ENV: 'test', MCP_GATEWAY: 'on', ADMIN_TOKEN, REDIS_URL: '', IDENTITY_SEAM_ROOT: ROOT, IDENTITY_FAKE_ADMIN_GRANT: 'admin', WM_EXTENSIONS_DIR: ext, ...extraEnv });
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', PRELOAD, 'src/index.ts'], { cwd: join(ROOT, 'server'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => { log += String(d); });
  child.stderr.on('data', (d) => { log += String(d); });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + (expectFail ? 20000 : 40000);
  let ready = false;
  while (!ready && Date.now() < deadline && child.exitCode === null) {
    try { ready = (await fetch(`${base}/api/health`)).status === 200; } catch { /* 还没起来 */ }
    if (!ready) await sleep(200);
  }
  const exited = () => child.exitCode !== null || child.signalCode !== null;
  const waitExit = (ms) => new Promise((r) => { if (exited()) r(); else { const t = setTimeout(r, ms); child.once('exit', () => { clearTimeout(t); r(); }); } });
  const stop = async () => { if (!exited()) { child.kill('SIGTERM'); await waitExit(3000); } if (!exited()) { child.kill('SIGKILL'); await waitExit(5000); } };
  if (!ready) {
    const selfExit = child.exitCode, listening = await fetch(`${base}/api/health`).then(() => true, () => false);
    await stop();
    if (expectFail) return { failed: true, refused: selfExit !== null && selfExit !== 0 && !listening, log };
    throw new Error(`隔离实例 ${name} 没起来：${log.trim().split('\n').slice(-4).join(' | ') || '没有输出'}`);
  }
  if (expectFail) { await stop(); return { failed: false, log }; }
  /** raw：请求体是原始字节（行的写入）；否则按 JSON 发 */
  const call = async (method, path, { headers = {}, body, raw, session } = {}) => {
    const h = { ...headers };
    if (session) h.cookie = `session_id=${session}`;
    if (raw !== undefined) h['content-type'] = 'application/json';
    else if (body !== undefined) h['content-type'] = 'application/json';
    try {
      const payload = raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body);
      const signal = AbortSignal.timeout(60000);
      // fetch 会把 Host 替换成连接地址。反代用例需要保留公共 Host，同时只连接隔离实例。
      const { status, text } = h.host === undefined
        ? await fetch(base + path, { method, headers: h, body: payload, redirect: 'manual', signal })
            .then(async res => ({ status: res.status, text: await res.text() }))
        : await new Promise((resolve, reject) => {
            const req = httpRequest(base + path, { method, headers: h, signal }, res => {
              let text = '';
              res.setEncoding('utf8').on('data', chunk => { text += chunk; }).on('end', () => resolve({ status: res.statusCode, text })).on('error', reject);
            });
            req.on('error', reject).end(payload);
          });
      let json = null; try { json = JSON.parse(text); } catch { /* 不是 JSON */ }
      return { status, text, json };
    } catch (e) { return { status: 0, text: String(e?.name ?? e), json: null }; }
  };
  const srv = { name, base, host: new URL(base).host, data, stop, call, log: () => log, db: () => openDb(join(data, 'workbench-market.db')) };
  running.push(srv);
  return srv;
}


/** 经 /mcp 调一个工具。返回 { rpcError, isError, json, text } */
async function tool(srv, token, name, args) {
  const r = await srv.call('POST', '/mcp', { headers: token ? { authorization: `Bearer ${token}` } : {}, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } });
  const res = r.json?.result, text = res?.content?.[0]?.text ?? '';
  let json = null; try { json = JSON.parse(text); } catch { /* 出错时是一句话 */ }
  // 工具层拒绝的正文是人读的一句 + 机器可读的一行 JSON（#1484）：把后者也解出来，断言错误码用
  const last = text.split('\n').at(-1) ?? '';
  let detail = null; try { detail = JSON.parse(last); } catch { /* 没有附带的 JSON */ }
  return { status: r.status, rpcError: r.json?.error?.code ?? null, rpcMessage: r.json?.error?.message ?? '', isError: res?.isError === true, json, detail, text };
}
const listed = async (srv, token) => ((await srv.call('POST', '/mcp', { headers: { authorization: `Bearer ${token}` }, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).json?.result?.tools ?? []).map((t) => t.name);
const BENCH_TOOLS = ['dataset_list', 'dataset_query', 'dataset_snapshots', 'view_get', 'view_versions', 'view_diff', 'dataset_define', 'dataset_replace', 'dataset_upsert', 'dataset_append', 'dataset_delete_rows', 'dataset_snapshot', 'dataset_restore', 'dataset_drop', 'view_put', 'view_rollback'];

try {
  const srv = await boot('on', { WM_BENCH_VIEWS: 'on', MARKET_PUBLIC_URL: PUBLIC_ORIGIN, WM_RETIRE_PURGE_AFTER_MS: '1' });
  const db = srv.db();
  const health = await srv.call('GET', '/api/health');
  const publicOriginRows = health.json?.self_probe?.rows?.filter(row => row.id === 'market.bench-mcp.public-origin-anonymous' || row.id === 'market.bench-mcp.other-origin-anonymous');
  check(publicOriginRows?.length === 2 && publicOriginRows.every(row => row.verdict === 'pass'), '公共来源已配置时，两项台 MCP 启动自检通过', publicOriginRows);
  for (const s of [SESSIONS.admin, SESSIONS.alpha, SESSIONS.beta]) await srv.call('GET', '/api/auth/viewer', { session: s });
  const same = { origin: `http://${srv.host}`, 'sec-fetch-site': 'same-origin' };
  const who = (session) => ({ headers: { ...REMOTE, ...same }, session });
  const admin = { headers: { ...REMOTE, 'x-admin-token': ADMIN_TOKEN } };
  const activate = async (body) => { const d = await srv.call('POST', '/api/grants', { body: { scope: '*', reason: '合成：数据视图的 MCP 工具', ...body } }); const id = d.json?.grant?.id; await srv.call('POST', `/api/grants/${id}/submit`); return (await srv.call('POST', `/api/grants/${id}/approve`)).status; };
  await activate({ principal: 'user:alpha', role: 'management' });
  await activate({ principal: 'user:beta', role: 'member' });
  const mgr = who(SESSIONS.alpha), member = who(SESSIONS.beta);
  const mk = async (name) => { const r = await srv.call('POST', '/api/mcp/sessions', { ...admin, body: { name } }); return { id: r.json?.id, token: r.json?.token, name }; };
  const A = await mk('sess-a'), B = await mk('sess-b');
  for (const slug of ['demo', 'other']) await srv.call('POST', '/api/bench-views', { ...mgr, body: { slug, title: slug } });
  await srv.call('PUT', '/api/bench-views/demo/datasets/seed', { ...mgr, body: { key: ['id'], columns: [{ name: 'id', type: 'integer' }, { name: 'secret', type: 'text' }] } });
  await srv.call('POST', '/api/bench-views/demo/datasets/seed/rows?op=replace', { ...mgr, raw: JSON.stringify([{ id: 1, secret: 'bench-only-marker' }]) });
  check(typeof A.token === 'string' && typeof B.token === 'string', '（准备）两个会话、两个台、demo 里一个数据集');

  console.log('一、没有授予');
  let names = await listed(srv, A.token);
  check(names.length > 0 && !names.some((n) => BENCH_TOOLS.includes(n)), '工具目录（tools/list）里没有数据视图的工具', names.filter((n) => BENCH_TOOLS.includes(n)));
  let r = await tool(srv, A.token, 'dataset_list', { bench: 'demo' });
  const unknown = await tool(srv, A.token, 'no_such_tool', {});
  const ghost = await tool(srv, A.token, 'dataset_list', { bench: 'ghost' });
  check(r.isError && r.detail?.code === 'forbidden' && unknown.rpcError === -32601 && ghost.text === r.text, '调用：和没有这个工具一个样；台登记过没有也看不出来', { demo: r.rpcError, unknown: unknown.rpcError, ghost: ghost.rpcError });
  r = await tool(srv, A.token, 'dataset_query', { bench: 'demo', query: { dataset: 'seed' } });
  check(r.detail?.code === 'forbidden' && !r.text.includes('bench-only-marker'), '读也一样：没有授予读不到一行');
  r = await tool(srv, A.token, 'access_info', {});
  const cat = r.json?.catalog?.find((t) => t.name === 'dataset_list');
  check(cat?.bench_scoped === true && cat?.scope === '必须限定到台' && cat?.granted === false && Array.isArray(cat?.granted_benches) && cat.granted_benches.length === 0 && /bench:/.test(r.json?.how_to_request_bench ?? ''), 'access_info：标着「必须限定到台」，还没有授予，写明怎么申请', cat);

  console.log('一之二、授予变更后通知在线会话（#1452）');
  const init1452 = await srv.call('POST', '/mcp', { headers: { authorization: 'Bearer ' + A.token }, body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '0' } } } });
  check(init1452.json?.result?.capabilities?.tools?.listChanged === true, '#1452 initialize 声明 tools.listChanged', init1452.text.slice(0, 180));
  const anonGet = await srv.call('GET', '/mcp');
  check(anonGet.status === 401, '#1452 没令牌的 GET /mcp 仍是 401，不把流挂给匿名', anonGet.status);
  let sseBuf = '';
  const sseReq = httpRequest(srv.base + '/mcp', { method: 'GET', headers: { authorization: 'Bearer ' + A.token, accept: 'text/event-stream' } }, (res) => {
    res.setEncoding('utf8');
    res.on('data', (c) => { sseBuf += c; });
  });
  sseReq.end();
  const noteCount = () => sseBuf.split('notifications/tools/list_changed').length - 1;
  const waitNote = async (from) => {
    const end = Date.now() + 5000; // 刚调过工具的，歇够三秒才说
    while (Date.now() < end) { if (noteCount() > from) return noteCount(); await sleep(40); }
    return noteCount();
  };
  await sleep(200);
  check(sseBuf.includes(':ok'), '#1452 有效会话 GET /mcp 挂上 SSE', sseBuf.slice(0, 80));
  let notes = noteCount();
  const granted = await srv.call('PUT', '/api/bench-views/demo/mcp-grants', { ...mgr, body: { session: 'sess-a', tools: ['dataset_list'], note: '1452' } });
  const afterGrant = await waitNote(notes);
  const namesAfter = await listed(srv, A.token);
  check(granted.status === 200 && afterGrant > notes && namesAfter.includes('dataset_list'), '#1452 台上授予一变：SSE 收到 tools/list_changed，tools/list 里出现 dataset_list', { status: granted.status, notes: afterGrant, names: namesAfter.filter((n) => BENCH_TOOLS.includes(n)), sse: sseBuf.slice(0, 120) });
  notes = afterGrant;
  const revoked = await srv.call('PUT', '/api/bench-views/demo/mcp-grants', { ...mgr, body: { session: 'sess-a', tools: [], note: '收回' } });
  const afterRevoke = await waitNote(notes);
  const namesBack = await listed(srv, A.token);
  check(revoked.status === 200 && afterRevoke > notes && !namesBack.includes('dataset_list'), '#1452 收回之后再通知一次，目录里没有了', { status: revoked.status, notes: afterRevoke });
  notes = afterRevoke;
  const sessGrant = await srv.call('PUT', '/api/mcp/sessions/' + A.id + '/grants', { ...admin, body: { grants: ['workbench_list'] } });
  const afterSess = await waitNote(notes);
  const namesSess = await listed(srv, A.token);
  check(sessGrant.status === 200 && afterSess > notes && namesSess.includes('workbench_list'), '#1452 会话 grants 变更同样通知，目录跟上', { status: sessGrant.status, notes: afterSess, body: sessGrant.text.slice(0, 160) });
  await srv.call('PUT', '/api/mcp/sessions/' + A.id + '/grants', { ...admin, body: { grants: [] } });
  sseReq.destroy();

  console.log('一之三、上线换了工具：宿主重新挂上通知流时先听到；没换的不惊动；等它歇下来再说');
  {
    let m = await boot('relist'); const CHANGED = 'notifications/tools/list_changed', local = { headers: { 'x-admin-token': ADMIN_TOKEN } };
    const reg = async (name) => (await m.call('POST', '/api/mcp/sessions', { ...local, body: { name, responsibility: 'system' } })).json;
    /** 挂上通知流。text 是流上写过的全部，told 是说过几次「工具表变了」 */
    const hang = async ({ token }) => {
      const stop = new AbortController(), on = { text: '', told: () => on.text.split(CHANGED).length - 1, close: () => stop.abort() };
      const r = await fetch(m.base + '/mcp', { headers: { ...REMOTE, accept: 'text/event-stream', authorization: `Bearer ${token}` }, signal: stop.signal });
      (async () => { try { for await (const c of r.body.pipeThrough(new TextDecoderStream())) on.text += c; } catch { /* 挂断了 */ } })();
      await sleep(250);
      return on;
    };
    const row = (id, sql, ...more) => m.db().prepare(sql).run(...more, id);
    const [same, moved] = [await reg('list-same'), await reg('list-moved')];
    const first = [await hang(same), await hang(same), await hang(moved)];
    check(first.every((x) => x.text.startsWith('retry: 30000\n:ok\n\n') && x.told() === 1), '头一次来挂的：写明断了过三十秒再来，工具表是新的先说一声；同一个登记的几条连接都听得到', first.map((x) => x.text));
    await m.stop(); first.forEach((x) => x.close());
    for (const id of [same.id, moved.id]) row(id, 'UPDATE mcp_sessions SET tools_since = tools_since - 660000 WHERE id = ?');
    row(moved.id, 'UPDATE mcp_sessions SET tools_sha256 = ? WHERE id = ?', '换之前的那张');
    m = await boot('relist');
    const again = [await hang(same), await hang(moved), await hang(moved)].map((x) => x.told());
    check(again.join() === '0,1,1', '市场重启以后：工具没换的一句都不说，换了的才说', again);
    await m.call('PUT', `/api/mcp/sessions/${same.id}/grants`, { ...local, body: { grants: ['workbench_list'] } });
    const later = [await hang(same), await hang(moved)].map((x) => x.told());
    check(later.join() === '1,1', '没挂着的时候授予变了：再挂上时说', later);
    const mcp = async (method, params) => (await m.call('POST', '/mcp', { headers: { ...REMOTE, authorization: `Bearer ${same.token}` }, body: { jsonrpc: '2.0', id: 1, method, params } })).json.result;
    const now = (await mcp('tools/list')).tools.map((t) => [t.name, t.description, t.inputSchema]), kept = m.db().prepare('SELECT tools_sha256 FROM mcp_sessions WHERE id = ?').get(same.id).tools_sha256;
    check(now.some(([name]) => name === 'workbench_list') && kept === createHash('sha256').update(JSON.stringify(now)).digest('hex'), '比的就是它拉得到的那张表：名字、说明、参数，给它的都算上', { kept, tools: now.length });
    const on = await hang(same), had = on.told(); await mcp('tools/call', { name: 'access_info', arguments: {} });
    await m.call('PUT', `/api/mcp/sessions/${same.id}/grants`, { ...local, body: { grants: [] } }); await sleep(1500); const soon = on.told(); await sleep(2200);
    check([had, soon, on.told()].join() === '1,1,2', '刚调过工具的，歇够三秒才说', [had, soon, on.told()]);
    await m.stop();
  }
  {
    const bus = await import(pathToFileURL(join(ROOT, 'server/src/mcp-tool-list-bus.ts')).href);
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
    try {
      const told = [], on = (id, name) => bus.addMcpListStream(id, () => told.push(name)), pass = (ms) => { for (let t = 0; t < ms; t += 500) mock.timers.tick(500); }, said = () => told.splice(0).join();
      const a = on(1, 'a'), b = on(1, 'b'), other = on(2, '别的'), seen = [];
      const done = bus.calling(1); bus.notifyToolsChanged(1); bus.notifyToolsChanged(1); bus.notifyToolsChanged(2); seen.push(said()); pass(20_000); seen.push(said());
      done(); pass(2_500); seen.push(said()); pass(3_000); seen.push(said());
      check(seen.join('|') === '别的|||a,b', '它手上还有调用没回、回了还没歇够三秒：先不说；歇下来说，连着变几次只说一次；别的登记不用等', seen);
      a.tell(); const now = said(); const c = bus.calling(1); a.tell(); b.tell(); b.drop(); c(); pass(10_000);
      check([now, said()].join('|') === 'a|a', '手上没有调用的当场说；等着说的时候挂断了，就不说了', now);
      for (let t = 0; t < 58; t += 2) { bus.calling(1)(); if (t === 0) a.tell(); pass(2_000); }
      const busy = said(); bus.calling(1)(); pass(2_000);
      check([busy, said()].join('|') === '|a', '一直不歇的，一分钟后照说', busy);
      const full = Array.from({ length: 9 }, () => on(3, '满')), bad = bus.addMcpListStream(4, () => { throw new Error('断了'); }), had = bus.mcpListStreamCounts();
      full[0].drop(); full[0].drop(); bad.tell(); a.drop(); other.drop();
      check(full.filter(Boolean).length === 8 && full[8] === null && JSON.stringify([had, bus.mcpListStreamCounts()]) === '[{"sessions":4,"streams":11},{"sessions":1,"streams":7}]', '一个登记至多挂八条；写不进去的那条摘掉，摘两次也只摘一条', [had, bus.mcpListStreamCounts()]);
    } finally { mock.timers.reset(); }
  }

  console.log('二、申请');
  r = await tool(srv, A.token, 'access_request', { tools: ['dataset_list'], reason: 'x' });
  check(r.isError && /必须限定到台/.test(r.text) && /dataset_list@bench:/.test(r.text), '不带台：拒，提示写成 工具@bench:台', r.text.slice(0, 120));
  r = await tool(srv, A.token, 'access_request', { tools: ['dataset_list@7'], reason: 'x' });
  check(r.isError && /必须限定到台/.test(r.text), '写成 工具@数字（工作台的写法）：拒', r.text.slice(0, 120));
  r = await tool(srv, A.token, 'access_request', { tools: ['dataset_list@bench:demo', 'workbench_list'], reason: 'x' });
  check(r.isError && /单独申请/.test(r.text), '和别的工具混在一条里：拒', r.text.slice(0, 120));
  r = await tool(srv, A.token, 'access_request', { tools: ['dataset_list@bench:demo', 'dataset_list@bench:other'], reason: 'x' });
  check(r.isError && /一个台/.test(r.text), '一条里两个台：拒', r.text.slice(0, 120));
  r = await tool(srv, A.token, 'access_request', { tools: ['dataset_list@bench:demo'], reason: '' });
  check(r.isError && /reason/.test(r.text), '不写用途：拒', r.text.slice(0, 120));
  r = await tool(srv, A.token, 'access_request', { tools: ['dataset_list@bench:demo', 'dataset_query@bench:demo'], reason: '读订单做日报' });
  const reqId = r.json?.request?.id;
  check(r.json?.ok === true && r.json.duplicate === false && r.json.request.bench === 'demo' && r.json.request.status === 'pending' && r.json.request.decided_by === undefined, '写对了：收下，等台的管理层批（应答里没有审批人）', r.text.slice(0, 200));
  r = await tool(srv, A.token, 'access_request', { tools: ['dataset_query@bench:demo', 'dataset_list@bench:demo'], reason: '读订单做日报' });
  check(r.json?.duplicate === true && r.json.request.id === reqId, '同样的再申请一次：认得是同一条');
  const g = await tool(srv, A.token, 'access_request', { tools: ['dataset_list@bench:ghost'], reason: '探一下' });
  check(g.json?.ok === true && g.json.request.status === 'pending', '台没登记：照收，应答和登记过的一个样（看不出台存不存在）', g.text.slice(0, 160));
  r = await tool(srv, A.token, 'access_info', {});
  check(r.json?.bench_requests?.some((x) => x.id === reqId && x.status === 'pending') && !r.json?.requests?.some((x) => JSON.stringify(x).includes('bench:')), 'access_info：自己的申请看得到，和工作台那类申请分开列');

  console.log('三、系统管理员那条路给不了');
  r = await srv.call('PUT', `/api/mcp/sessions/${A.id}/grants`, { ...admin, body: { grants: ['dataset_list'] } });
  const r2 = await srv.call('PUT', `/api/mcp/sessions/${A.id}/grants`, { ...admin, body: { grants: ['dataset_list@bench:demo'] } });
  check(r.status === 400 && r2.status === 400 && /台的管理层/.test(r.text) && db.prepare('SELECT grants FROM mcp_sessions WHERE id = ?').get(A.id).grants === '[]', '管理口令改会话的 grants：这些工具写不进去（带不带台都是 400）', { bare: r.status, scoped: r2.status });
  r = await srv.call('GET', '/api/mcp/access-requests', admin);
  check(r.status === 200 && !r.text.includes('dataset_list') && !r.text.includes('读订单做日报'), '管理口令看 MCP 网关页的申请清单：里面没有台的申请');
  r = await srv.call('GET', '/api/bench-views/demo/mcp-grants', admin);
  const dec = await srv.call('POST', `/api/bench-views/demo/mcp-requests/${reqId}`, { ...admin, body: { approve: true } });
  const put = await srv.call('PUT', '/api/bench-views/demo/mcp-grants', { ...admin, body: { session: 'sess-a', tools: ['dataset_list'] } });
  check(r.status === 403 && dec.status === 403 && put.status === 403 && db.prepare('SELECT COUNT(*) AS n FROM bench_mcp_grants').get().n === 0, '管理口令到台上看、批、直接给：都是 403，没有产生授予', { list: r.status, decide: dec.status, put: put.status });
  db.prepare('UPDATE mcp_sessions SET grants = ? WHERE id = ?').run(JSON.stringify(['dataset_list', 'dataset_list@bench:demo', 'dataset_query']), B.id);
  r = await tool(srv, B.token, 'dataset_list', { bench: 'demo' });
  names = await listed(srv, B.token);
  check(r.detail?.code === 'forbidden' && !names.includes('dataset_list'), '就算库里会话的 grants 被直接改成带这些工具：不生效');
  db.prepare("UPDATE mcp_sessions SET grants = '[]' WHERE id = ?").run(B.id);

  console.log('四、台的管理层批');
  r = await srv.call('GET', '/api/bench-views/demo/mcp-grants', { headers: REMOTE });
  check(r.status === 401, '没登录看台上的授予：401', r.status);
  r = await srv.call('POST', `/api/bench-views/demo/mcp-requests/${reqId}`, { ...member, body: { approve: true } });
  const mList = await srv.call('GET', '/api/bench-views/demo/mcp-grants', member);
  check(r.status === 403 && mList.status === 403, '普通员工（范围「全部」）看台上的授予、批申请：都是 403', { decide: r.status, list: mList.status });
  // 能改台里的数据、但没有「拍板」的角色（部门成员，范围「全部」）：数据改得了，替会话开权限不行
  await srv.call('GET', '/api/auth/viewer', { session: SESSIONS.strasse });
  const gStaff = await activate({ principal: 'user:strasse', role: 'dept-member' });
  const staff = who(SESSIONS.strasse);
  const sw = await srv.call('PUT', '/api/bench-views/other/datasets/t', { ...staff, body: { columns: [{ name: 'a', type: 'text' }] } });
  const sd = await srv.call('POST', `/api/bench-views/demo/mcp-requests/${reqId}`, { ...staff, body: { approve: true } });
  const sg = await srv.call('PUT', '/api/bench-views/demo/mcp-grants', { ...staff, body: { session: 'sess-a', tools: ['dataset_list'] } });
  check(sw.status === 200 && sd.status === 403 && sg.status === 403 && db.prepare('SELECT COUNT(*) AS n FROM bench_mcp_grants').get().n === 0, '有「做」没有「拍板」的角色：改得了数据，批不了申请、也给不了授予', { grant: gStaff, write: sw.status, decide: sd.status, put: sg.status });
  r = await srv.call('GET', '/api/bench-views/demo/mcp-grants', mgr);
  check(r.status === 200 && r.json?.requests?.some((x) => x.id === reqId && x.session === 'sess-a' && x.reason === '读订单做日报') && r.json.grants.length === 0, '管理层看得到这条申请：哪个会话、要什么、为什么', r.text.slice(0, 200));
  r = await srv.call('GET', '/api/bench-views/other/mcp-grants', mgr);
  check(r.status === 200 && r.json?.requests?.length === 0, '别的台上看不到这条申请');
  r = await srv.call('POST', `/api/bench-views/other/mcp-requests/${reqId}`, { ...mgr, body: { approve: true } });
  check(r.status === 404, '到别的台上批这条申请：404', r.status);
  r = await srv.call('POST', `/api/bench-views/demo/mcp-requests/${reqId}`, { ...mgr, body: { approve: 'yes' } });
  check(r.status === 400, 'approve 不是布尔：拒', r.status);
  const decisionPath = `/api/bench-views/demo/mcp-requests/${reqId}`;
  const decide = (headers, session) => srv.call('POST', decisionPath, { headers, session, body: { approve: true } });
  for (const [label, headers] of [
    ['Host 不匹配', { ...PUBLIC_HEADERS, host: 'other.example.test:9443' }],
    ['协议不匹配', { ...PUBLIC_HEADERS, origin: 'http://market.example.test:9443' }],
    ['公共端口不匹配', { ...PUBLIC_HEADERS, origin: 'https://market.example.test' }],
    ['不透明 来源', { ...PUBLIC_HEADERS, origin: 'null' }],
    ['来源带路径', { ...PUBLIC_HEADERS, origin: PUBLIC_ORIGIN + '/path' }],
    ['跨站浏览器标记', { ...PUBLIC_HEADERS, 'sec-fetch-site': 'cross-site' }],
    ['转发头不参与来源信任', { ...PUBLIC_HEADERS, origin: 'https://other.example.test:9443', 'x-forwarded-host': 'market.example.test:9443', 'x-forwarded-proto': 'https' }],
  ]) {
    const denial = await decide(headers, SESSIONS.alpha);
    check(denial.status === 403 && denial.json?.error === 'bench_views_cross_origin_denied', `HTTPS 反代拒绝：${label}`, denial.status);
  }
  const anonymous = await decide(PUBLIC_HEADERS);
  const ungranted = await decide(PUBLIC_HEADERS, SESSIONS.beta);
  check(anonymous.status === 401 && anonymous.json?.error === 'login_required', '公共来源的匿名请求仍需登录', anonymous.status);
  check(ungranted.status === 403 && ungranted.json?.error === 'bench_views_forbidden', '公共来源的无权账号仍不能批准', ungranted.status);
  check(db.prepare('SELECT status FROM bench_mcp_requests WHERE id = ?').get(reqId)?.status === 'pending', '被拒请求没有办理申请');
  r = await srv.call('POST', decisionPath, { headers: PUBLIC_HEADERS, session: SESSIONS.alpha, body: { approve: true, note: '可以' } });
  check(r.status === 200 && r.json?.status === 'approved' && r.json.granted.join() === 'dataset_list,dataset_query', '管理层批准', r.text.slice(0, 160));
  r = await srv.call('POST', `/api/bench-views/demo/mcp-requests/${reqId}`, { ...mgr, body: { approve: false } });
  check(r.status === 409, '批过的再定一次：冲突', r.status);
  const au = db.prepare("SELECT bench, actor, action, tools, request_id FROM bench_mcp_audit WHERE action = 'approve'").get();
  check(au?.bench === 'demo' && au.actor === 'user:alpha' && au.request_id === reqId && au.tools === '["dataset_list","dataset_query"]', '留痕：谁批的、哪个台、哪几个工具', au);

  console.log('五、只在批了的台和工具上生效');
  r = await tool(srv, A.token, 'dataset_list', { bench: 'demo' });
  check(!r.isError && r.json?.datasets?.[0]?.name === 'seed', '批了的会话在批了的台上：读得到', r.text.slice(0, 120));
  r = await tool(srv, A.token, 'dataset_query', { bench: 'demo', query: { dataset: 'seed' } });
  check(r.json?.rows?.[0]?.secret === 'bench-only-marker', '查询也行');
  r = await tool(srv, A.token, 'dataset_list', { bench: 'other' });
  check(r.detail?.code === 'forbidden', '同一个会话到别的台：不行', r.rpcError);
  r = await tool(srv, A.token, 'dataset_define', { bench: 'demo', definition: { name: 'x', columns: [{ name: 'a', type: 'text' }] } });
  const r3 = await tool(srv, A.token, 'view_get', { bench: 'demo' });
  check(r.rpcError === -32601 && r3.detail?.code === 'forbidden', '没批的工具（写的、别的读的）：不行', { define: r.rpcError, view_get: r3.rpcError });
  // #1484：在这个台上有别的授权的会话本来就知道台在，要对它说清是缺哪一类
  check(r3.rpcError === null && r3.isError === true && r3.detail?.code === 'forbidden' && r3.detail?.ok === false && /不包括这个工具/.test(r3.detail?.error ?? '') && /access_request/.test(r3.detail?.hint ?? '') && !/Method not found/.test(r3.text), '#1484 有别的授权、缺这个工具：isError 带明确的 code=forbidden 和下一步，不再报 Method not found', { rpcError: r3.rpcError, detail: r3.detail });
  {
    // 在这个台上一个授权都没有的：同一句话，一个字都不能差，差了就能探出台在不在、工具有没有
    const alike = {
      '台在、一个工具都没批': await tool(srv, A.token, 'view_get', { bench: 'other' }),
      '台不存在': await tool(srv, A.token, 'view_get', { bench: 'no-such-bench-1484' }),
      '台标识写法不对': await tool(srv, A.token, 'view_get', { bench: '../demo' }),
      '别的会话问有的台': await tool(srv, B.token, 'view_get', { bench: 'demo' }),
      '别的会话问没有的台': await tool(srv, B.token, 'view_get', { bench: 'no-such-bench-1484' }),
    };
    const said = Object.fromEntries(Object.entries(alike).map(([k, v]) => [k, JSON.stringify([v.rpcError, v.isError, v.text])]));
    check(new Set(Object.values(said)).size === 1, '#1484 在这个台上没有任何授权：台在不在、工具有没有，应答完全相同', said);
    const plain = alike['台不存在'].text;
    check(alike['台不存在'].detail?.code === 'forbidden' && /access_info/.test(plain), '#1484 统一拒绝提供下一步', plain);
    check(!/demo|other|view_get|no-such|no_such/.test(plain + r3.rpcMessage), '#1484 拒绝的话不带请求里的任何东西', [plain, r3.rpcMessage]);
  }
  r = await tool(srv, B.token, 'dataset_list', { bench: 'demo' });
  check(r.detail?.code === 'forbidden', '别的会话：不行', r.rpcError);
  r = await tool(srv, A.token, 'dataset_list', { bench: ['demo'] });
  const r4 = await tool(srv, A.token, 'dataset_list', {});
  check(r.detail?.code === 'forbidden' && r4.detail?.code === 'forbidden', 'bench 不是字符串、没写 bench：不行', { array: r.rpcError, none: r4.rpcError });
  // 授予还在、台却没登记（登记被撤了，或者库里留着旧的授予）：不行，也不会建出库文件
  db.prepare('INSERT INTO bench_mcp_grants (session_id, bench, tool, granted_by, granted_at) VALUES (?, ?, ?, ?, ?)').run(A.id, 'never-registered', 'dataset_list', 'user:alpha', 1);
  r = await tool(srv, A.token, 'dataset_list', { bench: 'never-registered' });
  check(r.rpcError === null && r.isError === true && !existsSync(join(srv.data, 'bench-stores', 'never-registered.sqlite')), '有授予但台没登记：不行，数据目录里没有多出库文件', { rpcError: r.rpcError, isError: r.isError });
  check(r.detail?.code === 'bench-not-found' && r.detail?.ok === false && /没有登记/.test(r.detail?.error ?? '') && /access_info/.test(r.detail?.hint ?? '') && !/Method not found/.test(r.text), '#1484 有授予但台没登记：isError 带明确的 code=bench-not-found，不再报 Method not found', r.detail);
  {
    // 手里只有这个台上别的工具的授予：台都没登记了，说缺授权会让人去申请一个申请不到的东西
    const other = await tool(srv, A.token, 'view_get', { bench: 'never-registered' });
    check(other.rpcError === null && other.isError === true && other.detail?.code === 'bench-not-found' && other.detail?.code !== 'forbidden', '#1484 只有别的工具授予、台没登记：也是 code=bench-not-found，不是 forbidden', other.detail);
  }
  {
    const ghost = await tool(srv, B.token, 'dataset_list', { bench: 'never-registered' });
    check(ghost.detail?.code === 'forbidden' && !/forbidden|bench-not-found/.test(ghost.rpcMessage) && ghost.isError === true, '#1484 没有授予的会话问这个台：仍是统一那句，看不出它有没有登记过', { rpcError: ghost.rpcError, detail: ghost.detail });
  }
  db.prepare("DELETE FROM bench_mcp_grants WHERE bench = 'never-registered'").run();
  names = await listed(srv, A.token);
  check(BENCH_TOOLS.filter((n) => names.includes(n)).join() === 'dataset_list,dataset_query', '目录里现在只多了批了的那两个', names.filter((n) => BENCH_TOOLS.includes(n)));
  r = await tool(srv, A.token, 'access_info', {});
  check(r.json?.catalog?.find((t) => t.name === 'dataset_list')?.granted_benches?.join() === 'demo' && r.json.catalog.find((t) => t.name === 'view_put')?.granted === false, 'access_info：写着在哪个台上有');
  r = await srv.call('POST', '/api/mcp-rest/tools/dataset_list', { headers: { authorization: `Bearer ${A.token}` }, body: { bench: 'demo' } });
  const rb = await srv.call('POST', '/api/mcp-rest/tools/dataset_list', { headers: { authorization: `Bearer ${B.token}` }, body: { bench: 'demo' } });
  check(r.status === 200 && rb.status === 403 && !rb.text.includes('seed'), 'REST 渠道同一个口径：批了的 200，没批的 403', { a: r.status, b: rb.status });

  console.log('六、写');
  r = await srv.call('PUT', '/api/bench-views/demo/mcp-grants', { ...member, body: { session: 'sess-a', tools: ['dataset_list'] } });
  check(r.status === 403, '普通员工直接给授予：403', r.status);
  r = await srv.call('PUT', '/api/bench-views/demo/mcp-grants', { ...mgr, body: { session: 'sess-a', tools: ['workbench_list'] } });
  const r5 = await srv.call('PUT', '/api/bench-views/demo/mcp-grants', { ...mgr, body: { session: 'no-such-seat', tools: ['dataset_list'] } });
  check(r.status === 400 && r5.status === 404, '给的不是数据视图的工具：拒；会话不存在：404', { tool: r.status, session: r5.status });
  r = await srv.call('PUT', '/api/bench-views/demo/mcp-grants', { ...mgr, body: { session: 'sess-a', tools: ['dataset_list', 'dataset_query', 'dataset_define', 'dataset_replace', 'view_put', 'view_get'], note: '让它维护日报' } });
  check(r.status === 200 && r.json?.added?.join() === 'dataset_define,dataset_replace,view_get,view_put' && r.json.removed.length === 0, '管理层直接改这个会话在台上的工具', r.text.slice(0, 200));
  r = await tool(srv, A.token, 'dataset_define', { bench: 'demo', definition: { name: 'daily', key: ['day'], columns: [{ name: 'day', type: 'date', label: '日期' }, { name: 'n', type: 'integer', label: '件数' }] } });
  check(!r.isError && r.json?.created === true, '会话建数据集', r.text.slice(0, 120));
  // #1444: a server-side rejection on the REST channel must carry the full sentence — a bare code
  // gives the caller nothing to fix. Red first: before the fix the body is only {error: code}.
  // seed 的 secret 列是 text；改成 date 由服务端按规则拒（unsupported/400）。
  {
    const rr = await srv.call('POST', '/api/mcp-rest/tools/dataset_define', { headers: { authorization: `Bearer ${A.token}` }, body: { bench: 'demo', definition: { name: 'seed', key: ['id'], columns: [{ name: 'id', type: 'integer' }, { name: 'secret', type: 'date' }] } } });
    check(rr.status === 400 && rr.json?.error === 'unsupported' && typeof rr.json?.message === 'string' && rr.json.message.includes('列 secret 的类型不能从 text 改成 date'),
      '#1444 REST 服务端拒绝带 error=code 与 message 原文', rr.text.slice(0, 200));
  }
  {
    const sentence = '列 secret 的类型不能从 text 改成 date';
    const mcp = await tool(srv, A.token, 'dataset_define', { bench: 'demo', definition: { name: 'seed', key: ['id'], columns: [{ name: 'id', type: 'integer' }, { name: 'secret', type: 'date' }] } });
    const times = mcp.text.split(sentence).length - 1;
    check(mcp.isError === true && times === 1 && mcp.text.includes('"error":"unsupported"') && !mcp.text.includes('"message":"' + sentence),
      '#1444 MCP 类型冲突 isError 且原文只出现一次', JSON.stringify({ isError: mcp.isError, times, text: mcp.text.slice(0, 220) }));
  }
  {
    const badFilter = await tool(srv, A.token, 'dataset_query', { bench: 'demo', query: { dataset: 'seed', filter: [{ col: 'nope', op: '=', value: 1 }] } });
    const badMeasures = await tool(srv, A.token, 'dataset_query', { bench: 'demo', query: { dataset: 'seed', measures: 'nope' } });
    check(badFilter.isError === true && badFilter.text.includes('没有列 nope') && badMeasures.isError === true && badMeasures.text.includes('measures 须为数组'),
      '#1444 dataset_query 的 filter、measures 写错要报错，不能当成空结果', JSON.stringify({ filter: badFilter.text.slice(0, 120), measures: badMeasures.text.slice(0, 120) }));
  }
  {
    // 名字写错时说出能用的有哪些，照着改一次就对。只说「没有」的话，会话要把整台的数据集清单读回来才知道（大的台一百多 KB）
    const ask = (query, more = {}) => tool(srv, A.token, 'dataset_query', { bench: 'demo', query: { dataset: 'seed', ...query }, ...more });
    const has = 'seed 的列（列名:类型）：id:integer、secret:text', wrong = {};
    for (const [where, q] of Object.entries({ select: { select: ['nope'] }, filter: { filter: [{ col: 'nope', op: '=', value: 1 }] }, group: { group: ['nope'] }, measures: { measures: [{ as: 'n', fn: 'sum', col: 'nope' }] }, sort: { sort: [{ col: 'nope' }] } })) {
      const r = await ask(q); if (!(r.isError && r.text.includes('没有列 nope') && r.text.includes(has))) wrong[where] = r.text.slice(0, 160);
    }
    check(Object.keys(wrong).length === 0, '列名写错（选、筛、分组、度量、排序五处）：说没有这一列，并列出这个数据集有哪些列、什么类型', JSON.stringify(wrong));
    const rest = await srv.call('POST', '/api/mcp-rest/tools/dataset_query', { headers: { authorization: `Bearer ${A.token}` }, body: { bench: 'demo', query: { dataset: 'seed', select: ['nope'] } } });
    check(rest.status === 400 && rest.json?.message === 'select：数据集 seed 没有列 nope' && JSON.stringify(rest.json?.details) === JSON.stringify([has]), 'REST 渠道：原因那一句不变，有哪些列放在 details', rest.text.slice(0, 200));
    const named = String(rest.json?.details?.[0] ?? '').split('：')[1]?.split('、').map((x) => x.split(':')[0]) ?? [], again = await ask({ select: named });
    check(named.length === 2 && !again.isError && again.json?.columns?.length === 2, '照细目里的列名再查一次就成', again.text.slice(0, 160));
    const badOp = await ask({ filter: [{ col: 'secret', op: 'is_not_null' }] }), ops = /能用的：([^\n]+)/.exec(badOp.text)?.[1].split('、') ?? [], refusedOps = [];
    for (const op of ops) { const r = await ask({ filter: [{ col: 'secret', op, ...(/null|blank/.test(op) ? {} : op === 'in' ? { values: ['x'] } : { value: 'x' }) }] }); if (r.isError) refusedOps.push(op); }
    check(badOp.isError && badOp.text.includes('不认识的比较符 is_not_null') && ops.length === 12 && refusedOps.length === 0, '比较符写错：列出能用的，列出来的每一个都真能用', JSON.stringify({ said: badOp.text.slice(0, 160), refusedOps }));
    const badKey = await tool(srv, A.token, 'dataset_query', { bench: 'demo', dataset: 'seed', query: { dataset: 'seed' } });
    check(badKey.isError && badKey.text.includes('dataset_query 不认识这些参数：dataset。能用的参数：bench、query、params'), '参数写错：列出这个工具收哪些参数', badKey.text.slice(0, 160));
  }
  {
    // 整份替换时漏带了一列：以前照换，那一列就悄悄全空了。MCP 和 REST 两条路都拦，点了名才换
    const day = (n, more = {}) => Array.from({ length: n }, (_, i) => ({ id: i, ...(more.sku === false ? {} : { sku: `S${i}` }) })), at = { bench: 'demo', dataset: 'dailycols' };
    await tool(srv, A.token, 'dataset_define', { bench: 'demo', definition: { name: 'dailycols', key: ['id'], columns: [{ name: 'id', type: 'integer' }, { name: 'sku', type: 'text' }] } });
    const viaMcp = (rows, more = {}) => tool(srv, A.token, 'dataset_replace', { ...at, rows, ...more }), viaRest = (rows, q = '', op = 'replace') => srv.call('POST', `/api/bench-views/demo/datasets/dailycols/rows?op=${op}${q}`, { ...mgr, body: rows });
    const see = async () => (await tool(srv, A.token, 'dataset_query', { bench: 'demo', query: { dataset: 'dailycols' } })).text;
    await viaMcp(day(8)); const was = await see(), bare = day(8, { sku: false });
    const lone = await viaMcp(bare), rest = await viaRest(bare);
    check(lone.isError && /"error":"conflict"/.test(lone.text) && lone.text.includes('sku（现在 8 行有值）') && lone.text.includes('empty_columns') && was.includes('S7') && (await see()) === was, 'MCP 整份替换漏带一列：不换，点名是哪一列、现在几行有值，数据没动', lone.text.slice(0, 260));
    check(rest.status === 409 && rest.json?.error === 'conflict' && rest.json.message.includes('sku（现在 8 行有值）') && (await see()) === was, 'REST 同一条规矩：409，说清是哪一列', rest.text.slice(0, 260));
    const wrong = [await viaRest(bare, '&empty_columns=nope'), await viaRest(bare, '&empty_columns=sku', 'upsert'), await viaRest(bare, '&empty_columns=')];
    check(wrong.map((x) => x.status).join() === '400,400,409' && wrong[0].json.message.includes('nope') && wrong[1].json.message.includes('op=replace') && (await see()) === was, 'REST 点了没有的列、用在别的写法上：400；写了空的等于没点名，照样拦', wrong.map((x) => x.text.slice(0, 160)));
    const byRest = await viaRest(bare, '&empty_columns=id,%20sku');
    check(byRest.status === 200 && JSON.stringify(byRest.json?.emptied) === '[{"column":"sku","had":8}]' && Number.isInteger(byRest.json?.snapshot_id), 'REST 在地址里点名（逗号隔开）：照换，应答写明哪一列空了、原来几行有值', byRest.text.slice(0, 260));
    await viaMcp(day(8)); const byMcp = await viaMcp(bare, { empty_columns: ['sku'] });
    check(!byMcp.isError && /"emptied":\[\{"column":"sku","had":8\}\]/.test(byMcp.text), 'MCP 点了名就换，应答同样写明', byMcp.text.slice(0, 260));
    const told = await viaMcp(day(8), { note: '经 MCP 整份' }); await viaRest([{ id: 51 }], '&note=' + encodeURIComponent('经 REST 更新'), 'upsert');
    const listed = await srv.call('GET', '/api/bench-views/demo/datasets/dailycols/writes', mgr);
    check(listed.status === 200 && !told.isError && JSON.stringify(listed.json?.writes?.slice(0, 3).map((x) => x.note)) === JSON.stringify(['经 REST 更新', '经 MCP 整份', null]), '写入时给的一句说明留在写入记录里，MCP 和 REST 都一样；没给的是空', listed.text.slice(0, 400));
  }
  {
    // 改列时只写了新列、漏写了旧列：以前照存，旧列连数据一起没了。MCP 和 REST 两条路都拦，点了名才删
    const def = (...n) => ({ key: ['id'], columns: n.map((name) => ({ name, type: name === 'id' ? 'integer' : 'text' })) }), named = (...n) => ({ name: 'keepcols', ...def(...n) });
    const viaMcp = (definition, more = {}) => tool(srv, A.token, 'dataset_define', { bench: 'demo', definition, ...more }), viaRest = (body) => srv.call('PUT', '/api/bench-views/demo/datasets/keepcols', { ...mgr, body });
    await viaMcp(named('id', 'a', 'b'));
    await tool(srv, A.token, 'dataset_replace', { bench: 'demo', dataset: 'keepcols', rows: [{ id: 1, a: 'x', b: 'y' }, { id: 2, a: 'z', b: null }] });
    const see = async () => (await tool(srv, A.token, 'dataset_query', { bench: 'demo', query: { dataset: 'keepcols' } })).text, was = await see();
    const lone = await viaMcp(named('id', 'c')), rest = await viaRest(def('id', 'a'));
    check(lone.isError && /"error":"conflict"/.test(lone.text) && lone.text.includes('a（2 行有值）、b（1 行有值）') && lone.text.includes('drop_columns') && (await see()) === was, 'MCP 改列只写新列：不存，点名哪几列、各有几行值，数据没动', lone.text.slice(0, 260));
    check(rest.status === 409 && rest.json?.error === 'conflict' && rest.json.message.includes('b（1 行有值）') && !rest.json.message.includes('a（') && was.includes('"x"') && (await see()) === was, 'REST 改列同一条规矩：409，只点名漏写的那一列', rest.text.slice(0, 260));
    const gone = await viaMcp(named('id', 'a'), { drop_columns: ['b'] }), goneRest = await viaRest({ ...def('id'), drop_columns: ['a'] });
    const kept = (await srv.call('GET', '/api/bench-views/demo/datasets', mgr)).json?.datasets?.find((d) => d.name === 'keepcols');
    check(!gone.isError && /"removed":\["b"\]/.test(gone.text) && /"snapshot_id":\d+/.test(gone.text), 'MCP 点了名就删，删前留快照', gone.text.slice(0, 260));
    check(goneRest.status === 200 && goneRest.json?.removed?.join() === 'a' && Number.isInteger(goneRest.json?.snapshot_id) && kept?.columns?.map((c) => c.name).join() === 'id' && !JSON.stringify(kept).includes('drop_columns'), 'REST 点名写在请求体里：照删，不算进定义', goneRest.text.slice(0, 260));
  }
  {
    // 同一种东西又按月份拆一张：照建，应答点名像哪一张。MCP 和 REST 说的一样
    const columns = ['bill', 'sku', 'qty', 'fee'].map((name) => ({ name, type: name === 'qty' ? 'integer' : 'text' })), def = { key: ['bill'], columns };
    const viaMcp = (name) => tool(srv, A.token, 'dataset_define', { bench: 'demo', definition: { name, ...def } }), viaRest = (name) => srv.call('PUT', `/api/bench-views/demo/datasets/${name}`, { ...mgr, body: def });
    const first = await viaMcp('bills_01'), second = await viaMcp('bills_02'), third = await viaRest('bills_03');
    check(!first.isError && !first.text.includes('similar') && !second.isError && second.json?.created === true && second.json.similar?.map((x) => x.name).join() === 'bills_01' && /写进那一张/.test(second.json.similar_note), 'MCP 建一张列几乎一样的表：照建，应答点名像哪一张', second.text.slice(0, 300));
    check(third.status === 200 && third.json?.created === true && third.json.similar?.map((x) => x.name).join() === 'bills_01,bills_02' && third.json.similar_note === second.json.similar_note, 'REST 同一条：点名两张', third.text.slice(0, 300));
    for (const n of ['bills_01', 'bills_02', 'bills_03']) await srv.call('DELETE', `/api/bench-views/demo/datasets/${n}`, mgr);
  }
  {
    // #1444: the other write tools, and the REST channel for each of them. A rejected write must reach the caller as an error
    // that carries the reason (MCP: isError + the sentence; REST: a 4xx with error=code and message), never as a quiet 200.
    // The session holds dataset_define / dataset_replace / dataset_query here (dataset_append is granted further down); daily is (day date, n integer).
    const REST = (name, body) => srv.call('POST', `/api/mcp-rest/tools/${name}`, { headers: { authorization: `Bearer ${A.token}` }, body });
    const badRows = [{ day: 'not-a-date', n: 'x' }];
    for (const name of ['dataset_replace']) {
      const viaMcp = await tool(srv, A.token, name, { bench: 'demo', dataset: 'daily', rows: badRows });
      const viaRest = await REST(name, { bench: 'demo', dataset: 'daily', rows: badRows });
      check(viaMcp.isError === true && /"error":"invalid"/.test(viaMcp.text) && viaMcp.text.length > 60,
        `#1444 ${name} 写坏了的行：MCP 是 isError，带代号和原因`, viaMcp.text.slice(0, 200));
      check(viaRest.status === 400 && viaRest.json?.error === 'invalid' && typeof viaRest.json?.message === 'string' && viaRest.json.message.length > 10 && Array.isArray(viaRest.json?.details),
        `#1444 ${name} 写坏了的行：REST 是 400，error=代号、message=原因原文、details=细目`, viaRest.text.slice(0, 240));
    }
    const noDataset = await REST('dataset_replace', { bench: 'demo', dataset: 'no-such-dataset', rows: [] });
    check(noDataset.status >= 400 && noDataset.status < 500 && typeof noDataset.json?.message === 'string' && noDataset.json.message.length > 0,
      '#1444 REST 写到不存在的数据集：4xx，带原因原文', noDataset.text.slice(0, 200));
    const restQuery = await REST('dataset_query', { bench: 'demo', query: { dataset: 'seed', filter: [{ col: 'nope', op: '=', value: 1 }] } });
    const restMeasures = await REST('dataset_query', { bench: 'demo', query: { dataset: 'seed', measures: 'nope' } });
    check(restQuery.status === 400 && /没有列 nope/.test(restQuery.json?.message ?? '') && restMeasures.status === 400 && /measures 须为数组/.test(restMeasures.json?.message ?? ''),
      '#1444 REST dataset_query 的 filter、measures 写错：400，带原因原文，不是空结果', JSON.stringify({ filter: restQuery.text.slice(0, 120), measures: restMeasures.text.slice(0, 120) }));
    // The write that was refused changed nothing: the data set still reads back what it held.
    const after = await tool(srv, A.token, 'dataset_query', { bench: 'demo', query: { dataset: 'daily' } });
    check(!after.isError && !JSON.stringify(after.json ?? {}).includes('not-a-date'), '#1444 被拒的写没有落库', after.text.slice(0, 160));
  }
  {
    // 数据集清单只要其中一个：大的台整份一百多 KB，只能给引用再分段读，会话多半只要一个数据集的列定义
    const list = (args = {}, who = A) => tool(srv, who.token, 'dataset_list', { bench: 'demo', ...args });
    const whole = await list(), names = whole.json?.datasets?.map((d) => d.name) ?? [], one = await list({ dataset: 'seed' });
    check(names.length > 1 && one.json?.datasets?.length === 1 && JSON.stringify(one.json.datasets[0]) === JSON.stringify(whole.json.datasets.find((d) => d.name === 'seed')), '写 dataset 只回那一个，内容和整份清单里的一样', one.text.slice(0, 200));
    const rest = await srv.call('POST', '/api/mcp-rest/tools/dataset_list', { headers: { authorization: `Bearer ${A.token}` }, body: { bench: 'demo', dataset: 'seed' } });
    check(rest.status === 200 && rest.text === one.text, 'REST 渠道一样', rest.text.slice(0, 160));
    const none = await list({ dataset: 'nope' }), near = await list({ dataset: 'see' });
    check([none, near].every((r) => r.isError && r.detail?.error === 'not_found' && r.detail.details?.[0] === `这个台有：${names.join('、')}`), '名字不对（完全没有的、只差一个字母的）：说没有这个数据集，并列出这个台有哪些', none.text.slice(0, 240) + near.text.slice(0, 80));
    const query = (dataset, who = A) => tool(srv, who.token, 'dataset_query', { bench: 'demo', query: { dataset } }), miss = await query('nope');
    const restMiss = await srv.call('POST', '/api/mcp-rest/tools/dataset_query', { headers: { authorization: `Bearer ${A.token}` }, body: { bench: 'demo', query: { dataset: 'nope' } } });
    check(miss.isError && miss.text.includes('没有数据集 nope') && miss.text.includes(`这个台有：${names.join('、')}`) && restMiss.status === 404 && JSON.stringify(restMiss.json?.details) === JSON.stringify(none.detail.details), '查数据时数据集名写错：同样列出这个台有哪些，MCP、REST 一样', miss.text.slice(0, 200) + restMiss.text.slice(0, 200));
    const missB = await query('nope', B); check(missB.isError && !names.some((n) => missB.text.includes(n)), '没有这个台授权的会话查：一个名字都看不到', missB.text.slice(0, 160));
    const odd = []; for (const v of ['', 7, ['seed'], { name: 'seed' }, true]) { const r = await list({ dataset: v }); if (!(r.isError && /dataset 须为数据集名/.test(r.text))) odd.push([v, r.text.slice(0, 80)]); }
    const nul = await list({ dataset: null });
    check(odd.length === 0 && nul.text === whole.text, 'dataset 写得不是名字：拒，不当成要整份；写成 null 当没写', JSON.stringify(odd));
    const stranger = await list({ dataset: 'seed' }, B), strangerNone = await list({ dataset: 'nope' }, B);
    check(stranger.detail?.code === 'forbidden' && stranger.text === strangerNone.text && !names.some((n) => stranger.text.includes(n)), '没有这个台授权的会话：写不写对名字都是同一句拒绝，一个名字都看不到', stranger.text.slice(0, 160));
    const made = await tool(srv, A.token, 'dataset_define', { bench: 'demo', definition: { name: 'wide', key: ['k'], columns: [{ name: 'k', type: 'integer' }, ...Array.from({ length: 11 }, (_, i) => ({ name: `c${i}`, type: 'text', values: Object.fromEntries(Array.from({ length: 100 }, (__, j) => [`v${j}`, '说明'.repeat(30)])) }))] } });
    const big = await list(), short = await list({ dataset: 'seed' }), wide = await list({ dataset: 'wide' });
    check(!made.isError && big.json?.result_ref?.bytes > 65536 && JSON.stringify(big.json.summary?.datasets) === JSON.stringify([...names, 'wide'].sort()) && big.json.how_to_fetch.startsWith('只要其中一个数据集：') && big.text.length < 3000,
      '清单大到只给引用：摘要里有全部数据集的名字，并告诉怎么只要一个', big.text.slice(0, 400));
    check(short.json?.datasets?.[0]?.name === 'seed' && !short.json.result_ref, '照名字再要一个：定义直接在应答里', short.text.slice(0, 160));
    check(wide.json?.result_ref?.bytes > 65536 && !('datasets' in (wide.json.summary ?? {})) && !/只要其中一个/.test(wide.json.how_to_fetch), '只要一个、它自己就很大：照旧给引用，不再叫人缩小范围', wide.text.slice(0, 300));
    const gone = await srv.call('DELETE', '/api/bench-views/demo/datasets/wide?note=' + encodeURIComponent('测试收尾'), mgr);
    check(gone.status === 200, '收尾：删掉那个很宽的数据集', gone.text.slice(0, 160));
  }
  {
    // #1358 删除数据集：REST 只有台管理员（拍板）能删；MCP 的 dataset_drop 是写类工具，没批不能用
    const mk = (name) => tool(srv, A.token, 'dataset_define', { bench: 'demo', definition: { name, key: ['k'], columns: [{ name: 'k', type: 'integer' }] } });
    await mk('droprest'); await mk('dropmcp');
    const has = async (name) => (await tool(srv, A.token, 'dataset_list', { bench: 'demo' })).json?.datasets?.some((d) => d.name === name);
    const asMember = await srv.call('DELETE', '/api/bench-views/demo/datasets/droprest', member);
    const asStaff = await srv.call('DELETE', '/api/bench-views/demo/datasets/droprest', staff);
    const asToken = await srv.call('DELETE', '/api/bench-views/demo/datasets/droprest', { headers: { 'x-admin-token': ADMIN_TOKEN } });
    check(asMember.status === 403 && asStaff.status === 403 && asToken.status === 403 && await has('droprest'),
      '#1358 REST 删数据集：普通员工、有「做」没有「拍板」的、管理口令都 403，数据集还在', { member: asMember.status, staff: asStaff.status, token: asToken.status });
    const asMgr = await srv.call('DELETE', '/api/bench-views/demo/datasets/droprest?note=' + encodeURIComponent('腾名额'), mgr);
    check(asMgr.status === 200 && asMgr.json?.dropped === true && Number.isSafeInteger(asMgr.json?.snapshot_id) && !(await has('droprest')),
      '#1358 REST 管理层删数据集：200，带删前快照号，清单里没了', asMgr.text.slice(0, 200));
    const noGrant = await tool(srv, A.token, 'dataset_drop', { bench: 'demo', dataset: 'dropmcp' });
    check(noGrant.rpcError === -32601 && await has('dropmcp'), '#1358 MCP 没批 dataset_drop：和没有这个工具一个样，数据集还在', noGrant.rpcError);
    const held = ['dataset_list', 'dataset_query', 'dataset_define', 'dataset_replace', 'dataset_append', 'view_put', 'view_get'];
    await srv.call('PUT', '/api/bench-views/demo/mcp-grants', { ...mgr, body: { session: 'sess-a', tools: [...held, 'dataset_drop'], note: '允许删集' } });
    const viaMcp = await tool(srv, A.token, 'dataset_drop', { bench: 'demo', dataset: 'dropmcp' });
    check(!viaMcp.isError && viaMcp.json?.dropped === true && Number.isSafeInteger(viaMcp.json?.snapshot_id) && !(await has('dropmcp')), '#1358 MCP 批了 dataset_drop 以后能删，带删前快照号', viaMcp.text.slice(0, 200));
    // #1439 安全边界：默认只删空集；有数据的集要有属主在市场页确认——页面签发一张绑行数的一次性票（confirm_token），
    // 光复述行数不算确认：行数 dataset_list 查得到，持 dataset_drop 授予的会话能自答。评审 7532136559 方案 1。
    const mkRows = async (name, n) => {
      const def = await tool(srv, A.token, 'dataset_define', { bench: 'demo', definition: { name, key: ['k'], columns: [{ name: 'k', type: 'integer' }] } });
      if (def.isError) throw new Error('造数据失败（define ' + name + '）：' + def.text.slice(0, 200));
      if (n) {
        const ap = await tool(srv, A.token, 'dataset_append', { bench: 'demo', dataset: name, rows: Array.from({ length: n }, (_, i) => ({ k: i + 1 })) });
        if (ap.isError) throw new Error('造数据失败（append ' + name + '）：' + ap.text.slice(0, 200));
        // 追加被静默拒过（工具没批 → 被拒但返回值没检查 → 一直是 0 行），所以这里真的回读行数
        const listed = await tool(srv, A.token, 'dataset_list', { bench: 'demo' });
        const got = (listed.json?.datasets ?? []).find((d) => d.name === name)?.row_count;
        if (got !== n) throw new Error('造数据失败（' + name + ' 期望 ' + n + ' 行，实际 ' + String(got) + '）');
      }
    };
    await mkRows('rollback_mcp', 0);
    const rollbackArgs = { bench: 'demo', dataset: 'rollback_mcp', rows: [{ k: 1 }], rollback: true, idempotency_key: 'rollback-mcp-0001' };
    const rb = await tool(srv, A.token, 'dataset_append', rollbackArgs);
    const retry = await tool(srv, A.token, 'dataset_append', rollbackArgs);
    check(!rb.isError && rb.json?.rollback === true && Number.isSafeInteger(rb.json?.snapshot_id) && retry.json?.duplicate === true && retry.json?.snapshot_id === rb.json?.snapshot_id,
      '#1456 MCP 追加可显式留快照，重放返回相同快照号', rb.text.slice(0, 160));
    const cannotList = await tool(srv, B.token, 'dataset_snapshots', { bench: 'demo', dataset: 'rollback_mcp' });
    const cannotRestore = await tool(srv, B.token, 'dataset_restore', { bench: 'demo', snapshot_id: rb.json?.snapshot_id, note: '合成未授权' });
    check(cannotList.isError && cannotList.detail?.code === 'forbidden' && !cannotList.json?.snapshots && cannotRestore.rpcError === -32601, '#1456 MCP 没有该台授权的会话读不了快照也退不回', { list: cannotList.detail?.code, restore: cannotRestore.rpcError });
    await mkRows('dropempty', 0); await mkRows('dropfull', 3); await mkRows('dropmoved', 2); await mkRows('dropother', 4);
    const listed0 = await tool(srv, A.token, 'dataset_list', { bench: 'demo' });
    const rowsOf = (js, name) => (js?.datasets ?? []).find((d) => d.name === name)?.row_count;
    check(rowsOf(listed0.json, 'dropempty') === 0 && rowsOf(listed0.json, 'dropfull') === 3 && rowsOf(listed0.json, 'dropmoved') === 2 && rowsOf(listed0.json, 'dropother') === 4,
      '#1439 前提：四个夹具真的造出来了（空集 0 行、有数据 3 / 2 / 4 行），不是被拒后留着 0 行', JSON.stringify((listed0.json?.datasets ?? []).map((d) => [d.name, d.row_count])));
    const emptyOk = await tool(srv, A.token, 'dataset_drop', { bench: 'demo', dataset: 'dropempty' });
    check(!emptyOk.isError && emptyOk.json?.dropped === true, '#1439 空集（0 行）默认可以删，无需确认', emptyOk.text.slice(0, 200));
    const fullDenied = await tool(srv, A.token, 'dataset_drop', { bench: 'demo', dataset: 'dropfull' });
    check(fullDenied.isError === true && /空集|确认票/.test(fullDenied.text) && !/有 \d+ 行/.test(fullDenied.text) && await has('dropfull'),
      '#1439 有数据的集默认拒绝，提示走市场页确认，且提示里不回显行数，数据集还在', fullDenied.text.slice(0, 200));
    const legacyRows = await tool(srv, A.token, 'dataset_drop', { bench: 'demo', dataset: 'dropfull', confirm_rows: 3 });
    check(legacyRows.isError === true && /不认识这些参数/.test(legacyRows.text) && await has('dropfull'),
      '#1439 裸行数（confirm_rows）不再是确认：参数都不认，数据集还在', legacyRows.text.slice(0, 200));
    const forged = await tool(srv, A.token, 'dataset_drop', { bench: 'demo', dataset: 'dropfull', confirm_token: 'A'.repeat(43) });
    check(forged.isError === true && /确认票/.test(forged.text) && await has('dropfull'),
      '#1439 票是编的：拒绝，数据集还在', forged.text.slice(0, 200));
    // 属主在市场页预检：发一张绑行数的一次性票
    const pre = await srv.call('POST', '/api/bench-views/demo/datasets/dropfull/drop/precheck', mgr);
    check(pre.status === 200 && typeof pre.json?.ticket === 'string' && pre.json?.ticket.length >= 40 && pre.json?.rows === 3 && Array.isArray(pre.json?.blockers) && pre.json.blockers.length === 0,
      '#1439 市场页预检：200，发一张确认票，带上当时的行数', { status: pre.status, rows: pre.json?.rows, blockers: pre.json?.blockers });
    const preDenied = await srv.call('POST', '/api/bench-views/demo/datasets/dropfull/drop/precheck', member);
    const preToken = await srv.call('POST', '/api/bench-views/demo/datasets/dropfull/drop/precheck', { 'x-admin-token': ADMIN_TOKEN });
    check(preDenied.status === 403 && preToken.status === 403,
      '#1439 预检（发票）只认有 dataset-drop 授予的登录主体：普通成员、管理口令都进不来，发票面不外露', { member: preDenied.status, token: preToken.status });
    const wrongDs = await tool(srv, A.token, 'dataset_drop', { bench: 'demo', dataset: 'dropother', confirm_token: pre.json?.ticket });
    check(wrongDs.isError === true && await has('dropother') && await has('dropfull'),
      '#1439 票绑数据集：拿 dropfull 的票删 dropother 被拒，两边都还在', wrongDs.text.slice(0, 160));
    const fullOk = await tool(srv, A.token, 'dataset_drop', { bench: 'demo', dataset: 'dropfull', confirm_token: pre.json?.ticket });
    check(!fullOk.isError && fullOk.json?.dropped === true && fullOk.json?.row_count === 3 && fullOk.json?.confirmed === true && typeof fullOk.json?.ticket_ref === 'string' && !(await has('dropfull')),
      '#1439 带属主签发的票才删，应答带原行数、确认标记与票号', fullOk.text.slice(0, 240));
    // 变更记录在台库里（bench-stores/<台>.sqlite），不在主库
    const benchDb = openDb(join(srv.data, 'bench-stores', 'demo.sqlite'));
    const dropNote = benchDb.prepare("SELECT note, actor FROM bs_changes WHERE kind = 'dataset.drop' AND target = 'dropfull'").get();
    check(typeof dropNote?.note === 'string' && dropNote.note.includes('删前 3 行'),
      '#1439 变更记录带原行数（删掉之后行数最查不回来）', dropNote?.note);
    check(typeof dropNote?.actor === 'string' && dropNote.actor === 'mcp:sess-a' && /确认票 dt-[0-9a-f]{8}（属主 user:alpha 签发）/.test(dropNote.note),
      '#1439 变更记录写清谁删的、票是谁签发的：执行者是会话，确认人是属主', dropNote?.note);
    benchDb.close(); openDbs.splice(openDbs.indexOf(benchDb), 1);
    const reused = await tool(srv, A.token, 'dataset_drop', { bench: 'demo', dataset: 'dropfull', confirm_token: pre.json?.ticket });
    check(reused.isError === true, '#1439 票只能用一次：用过之后再拿同一张来被拒', reused.text.slice(0, 160));
    // 确认之后数据变了（签发时 2 行，之后又追加 1 行）：票里绑的行数对不上，要求重新确认
    const preMoved = await srv.call('POST', '/api/bench-views/demo/datasets/dropmoved/drop/precheck', mgr);
    await tool(srv, A.token, 'dataset_append', { bench: 'demo', dataset: 'dropmoved', rows: [{ k: 99 }] });
    const movedDenied = await tool(srv, A.token, 'dataset_drop', { bench: 'demo', dataset: 'dropmoved', confirm_token: preMoved.json?.ticket });
    check(movedDenied.isError === true && /确认票|变化/.test(movedDenied.text) && await has('dropmoved'),
      '#1439 确认之后数据变了：票里的行数对不上，拒绝并要求重新确认', movedDenied.text.slice(0, 200));
    const back = await srv.call('PUT', '/api/bench-views/demo/mcp-grants', { ...mgr, body: { session: 'sess-a', tools: held, note: '收回删集' } });
    const revoked = db.prepare("SELECT tools FROM bench_mcp_audit WHERE action = 'revoke' AND bench = 'demo' ORDER BY rowid DESC LIMIT 1").get();
    check(back.status === 200 && back.json?.removed?.join() === 'dataset_drop' && String(revoked?.tools).includes('dataset_drop'), '#1358 收回 dataset_drop 也留痕', { removed: back.json?.removed, revoked });
    // #1383（#1015 物理清理）：权限与 MCP 通道。保留期配成 1 毫秒，只为让「满期」立刻成立；未配置的 fail-closed 在 dataset-retire-purge-test 里测
    const retireIt = async (name) => {
      await mk(name);
      const pre = await srv.call('POST', `/api/bench-views/demo/datasets/${name}/retire/precheck`, mgr);
      return srv.call('POST', `/api/bench-views/demo/datasets/${name}/retire`, { ...mgr, body: { ticket: pre.json?.ticket, confirm_name: name, reason: '合成：待清理', operation_id: 'op-' + name } });
    };
    const rr1 = await retireIt('purgerest'), rr2 = await retireIt('purgemcp');
    check(rr1.status === 200 && rr2.status === 200, '#1383 （准备）两个数据集先退役', { a: rr1.text.slice(0, 100), b: rr2.text.slice(0, 100) });
    const purgeRest = (who, name = 'purgerest') => srv.call('DELETE', `/api/bench-views/demo/datasets/${name}/retired`, { ...who, body: { confirm_name: name, reason: '合成：权限' } });
    const prMember = await purgeRest(member), prStaff = await purgeRest(staff), prToken = await purgeRest({ headers: { 'x-admin-token': ADMIN_TOKEN } });
    check(prMember.status === 403 && prStaff.status === 403 && prToken.status === 403,
      '#1383 REST 清理退役数据集：普通员工、有「做」没有「拍板」的、管理口令都 403', { member: prMember.status, staff: prStaff.status, token: prToken.status });
    const prMgr = await purgeRest(mgr);
    check(prMgr.status === 200 && prMgr.json?.purged === true && Number.isSafeInteger(prMgr.json?.snapshot_id),
      '#1383 REST 管理层清理：200，带删前快照号（前面的 403 没动到它）', prMgr.text.slice(0, 200));
    const mcpPurge = () => tool(srv, A.token, 'dataset_purge', { bench: 'demo', dataset: 'purgemcp', confirm_name: 'purgemcp', reason: '合成：MCP 清理' });
    const pNoGrant = await mcpPurge();
    check(pNoGrant.rpcError === -32601, '#1383 MCP 没批 dataset_purge：和没有这个工具一个样', pNoGrant.rpcError);
    await srv.call('PUT', '/api/bench-views/demo/mcp-grants', { ...mgr, body: { session: 'sess-a', tools: [...held, 'dataset_purge'], note: '允许清理' } });
    const pViaMcp = await mcpPurge();
    check(!pViaMcp.isError && pViaMcp.json?.purged === true && Number.isSafeInteger(pViaMcp.json?.snapshot_id), '#1383 MCP 批了 dataset_purge 以后能清理，带删前快照号', pViaMcp.text.slice(0, 200));
    const backP = await srv.call('PUT', '/api/bench-views/demo/mcp-grants', { ...mgr, body: { session: 'sess-a', tools: held, note: '收回清理' } });
    const pRevoked = await mcpPurge();
    check(backP.status === 200 && backP.json?.removed?.join() === 'dataset_purge' && pRevoked.rpcError === -32601, '#1383 收回 dataset_purge 以后失效', { removed: backP.json?.removed, rpc: pRevoked.rpcError });
  }
  {
    // #1287：数据集说明走 MCP 也写得进、读得回（REST 那一边在 bench-views-entry-test）
    const text = '用途：合成日报\n来源：合成\n口径：按天\n维护方：本测试';
    const def = { name: 'described', columns: [{ name: 'a', type: 'text' }] };
    const readBack = async () => (await tool(srv, A.token, 'dataset_list', { bench: 'demo' })).json?.datasets?.find((d) => d.name === 'described')?.description;
    const made = await tool(srv, A.token, 'dataset_define', { bench: 'demo', definition: { ...def, description: text } });
    check(!made.isError && made.json?.created === true && (await readBack()) === text, '#1287 MCP dataset_define 带说明（用途、来源、口径、维护方），dataset_list 原样读回', made.text.slice(0, 160));
    const kept = await tool(srv, A.token, 'dataset_define', { bench: 'demo', definition: def });
    check(!kept.isError && (await readBack()) === text, '#1287 MCP 重定义时不带说明：原说明还在', kept.text.slice(0, 160));
    const bad = await tool(srv, A.token, 'dataset_define', { bench: 'demo', definition: { ...def, description: 'x'.repeat(1001) } });
    check(bad.isError && /这一份有 1001 个，至少要减掉 1 个/.test(bad.text) && (await readBack()) === text, '#1287 MCP 说明超过 1000 字：拒，报出要减掉几个，原说明不变', bad.text.slice(0, 160));
  }
  const rows = [{ day: '2026-01-01', n: 3 }, { day: '2026-01-02', n: 5 }];
  r = await tool(srv, A.token, 'dataset_replace', { bench: 'demo', dataset: 'daily', rows, idempotency_key: 'mcp-replace-0001', note: '日报' });
  const again = await tool(srv, A.token, 'dataset_replace', { bench: 'demo', dataset: 'daily', rows, idempotency_key: 'mcp-replace-0001', note: '日报' });
  check(r.json?.row_count === 2 && again.json?.duplicate === true, '会话整份替换；带同一个幂等键再发认得是同一次', { first: r.text.slice(0, 80), again: again.text.slice(0, 80) });
  {
    const none = await tool(srv, A.token, 'view_get', { bench: 'demo' });
    check(!none.isError && none.rpcError === null && none.json?.view === null && none.json?.reason === 'no-view' && none.json?.ok !== false && !/Method not found/.test(none.text), '#1484 有权读、台还没有视图：成功应答里写明 no-view，不是错误、不报 Method not found', none.text.slice(0, 160));
  }
  r = await tool(srv, A.token, 'view_put', { bench: 'demo', doc: { title: '日报', views: [{ key: 'main', title: '总览', blocks: [{ type: 'table', query: { dataset: 'daily', sort: [{ col: 'day' }] } }] }] }, base: 0, note: '首版' });
  const vg = await tool(srv, A.token, 'view_get', { bench: 'demo' });
  check(r.json?.version === 1 && vg.json?.view?.active_version === 1, '会话存视图、读回来');
  {
    // #904：管理页上，直接授予的工具 request_id 是 null（和批准申请来的分得开）；入口告诉页面能不能进管理页、能不能批（入口要台上已有视图描述，放在会话存了视图之后）
    const page = (await srv.call('GET', '/api/bench-views/demo/mcp-grants', mgr)).json;
    const direct = page?.grants?.find((g) => g.session === 'sess-a')?.tools?.find((t) => t.tool === 'view_put');
    // 对照要进得了入口：普通员工临时授一个只点名「取数、读视图」的自定义角色（看得到台、管不了 MCP），核完收回，不影响后面的用例
    await srv.call('POST', '/api/roles/guest/copy', { body: { id: 'mcp-viewer', name: '合成·只看视图' } });
    await srv.call('PUT', '/api/roles/mcp-viewer', { body: { permissions: [{ actions: ['bench-store.render', 'bench-store.view-get'] }] } });
    await srv.call('POST', '/api/roles/mcp-viewer/approve');
    const gv = await srv.call('POST', '/api/grants', { body: { principal: 'user:beta', role: 'mcp-viewer', scope: '*', reason: '合成：入口对照' } });
    await srv.call('POST', `/api/grants/${gv.json?.grant?.id}/submit`); await srv.call('POST', `/api/grants/${gv.json?.grant?.id}/approve`);
    const eM = await srv.call('GET', '/api/bench-views/demo/entry', mgr), eS = await srv.call('GET', '/api/bench-views/demo/entry', staff), eN = await srv.call('GET', '/api/bench-views/demo/entry', member);
    const pS = await srv.call('GET', '/api/bench-views/demo/mcp-grants', staff), pN = await srv.call('GET', '/api/bench-views/demo/mcp-grants', member);
    const gone = await srv.call('POST', `/api/grants/${gv.json?.grant?.id}/revoke`, { body: { reason: '合成：核完收回' } });
    const back = await srv.call('GET', '/api/bench-views/demo/entry', member);
    const canOf = (x) => (x.status === 200 ? x.json?.can : null);
    check(direct && direct.request_id === null && direct.category === 'write' && direct.granted_by === 'user:alpha'
        && canOf(eM)?.mcp === true && canOf(eM)?.mcp_decide === true && eS.status === 200 && canOf(eS)?.mcp_decide === false && eN.status === 200 && canOf(eN)?.mcp === false && canOf(eN)?.mcp_decide === false && gone.status === 200 && back.status === 404
        && page?.can?.decide === true && page?.bench?.slug === 'demo' && pS.status === 200 && pS.json?.can?.decide === false && pN.status === 403,
      '（#904）直接授予的 request_id 为 null；入口的 can.mcp、can.mcp_decide：管理层都是 true；有做没有拍板的人能进管理页、批不了（mcp_decide false）；只能读视图的人两项都是 false（核完收回授予，入口回到 404）；管理页应答的 can.decide 同一个判法：管理层 true、有做没有拍板 false、只能读视图的进不了管理页（403）', { decide: [page?.can, pS.status, pS.json?.can, pN.status], direct, mgr: canOf(eM), staff: [eS.status, canOf(eS)], member: [eN.status, canOf(eN)], revoke: gone.status, back: back.status });
  }
  // 表格的列都要有说明名：聚合出来的列没给 label，会话存也拒，点名缺的是哪一列；不产生新版本
  r = await tool(srv, A.token, 'view_put', { bench: 'demo', doc: { title: '日报', views: [{ key: 'main', title: '总览', blocks: [{ type: 'table', query: { dataset: 'daily', group: ['day'], measures: [{ as: 'total', fn: 'sum', col: 'n' }] } }] }] }, base: 1, note: '缺说明名' });
  check(/列 total 没有说明名/.test(r.text) && (await tool(srv, A.token, 'view_get', { bench: 'demo' })).json?.view?.active_version === 1, '会话存视图：表格的列没有说明名就拒，点名是哪一列', r.text.slice(0, 200));
  check(/references\/view-doc-schema\.json/.test(r.text), '被拒时应答里指向技能里的完整契约（view_put 的参数说明里只有大致形状）', r.text.slice(0, 200));
  r = await srv.call('GET', '/api/bench-views/demo/log', mgr);
  check(r.json?.writes?.some((w) => w.actor === 'mcp:sess-a') && r.json.changes.some((c) => c.actor === 'mcp:sess-a'), '台的留痕里记的是 mcp:<会话名>', r.text.slice(0, 160));
  r = await tool(srv, A.token, 'dataset_replace', { bench: 'demo', dataset: 'daily', rows: [{ day: 'not-a-date', n: 'x' }] });
  check(r.isError && /"error":"invalid"/.test(r.text) && /details/.test(r.text) && !/SQLITE|sqlite|INSERT INTO/.test(r.text), '写坏了的行：代号、说明、细目，没有库的报错原文', r.text.slice(0, 200));
  r = await tool(srv, A.token, 'dataset_list', { bench: 'demo', extra: 1 });
  check(r.isError && /不认识这些参数/.test(r.text), '多给了不认识的参数：拒', r.text.slice(0, 100));
  r = await tool(srv, A.token, 'view_put', { bench: 'demo', doc: {}, base: '1', note: 'x' });
  check(r.isError && /base/.test(r.text), '编号写成文字：拒', r.text.slice(0, 100));

  console.log('七、收回');
  const revokesBefore = db.prepare("SELECT COUNT(*) AS n FROM bench_mcp_audit WHERE action = 'revoke' AND actor = 'user:alpha' AND bench = 'demo'").get().n;
  r = await srv.call('PUT', '/api/bench-views/demo/mcp-grants', { ...mgr, body: { session: 'sess-a', tools: [] } });
  const after = await tool(srv, A.token, 'dataset_list', { bench: 'demo' });
  // 收回按精确集合核（评审 7532136559：原注释写「7 个」却只核 > 0）。
  // 会话此刻手上的就是 #1358 段 held 那 7 个（含 dataset_append）：dataset_drop、dataset_purge 在各自那段末尾已收回、留下 held。
  // 集合写成字面量：held 在上面那段的块作用域里，这里引用不到。
  const heldNow = ['dataset_list', 'dataset_query', 'dataset_define', 'dataset_replace', 'dataset_append', 'view_put', 'view_get'];
  const removedNow = Array.isArray(r.json?.removed) ? [...r.json.removed].sort() : null;
  check(r.status === 200 && removedNow !== null && removedNow.join() === [...heldNow].sort().join() && after.isError && after.detail?.code === 'forbidden',
    '管理层全收回：7 个授予一个不少、一个不多地收回，下一次调用就不行了', { removed: removedNow, after: after.rpcError });
  check(db.prepare("SELECT COUNT(*) AS n FROM bench_mcp_audit WHERE action = 'revoke' AND actor = 'user:alpha' AND bench = 'demo'").get().n === revokesBefore + 1, '收回也留痕');
  r = await tool(srv, B.token, 'access_request', { tools: ['dataset_list@bench:demo'], reason: '吊销之前提的' });
  const bReq = r.json?.request?.id;
  await srv.call('DELETE', `/api/mcp/sessions/${B.id}`, admin);
  r = await srv.call('POST', `/api/bench-views/demo/mcp-requests/${bReq}`, { ...mgr, body: { approve: true } });
  const dead = await tool(srv, B.token, 'dataset_list', { bench: 'demo' });
  check(r.status === 409 && dead.status === 401 && db.prepare('SELECT COUNT(*) AS n FROM bench_mcp_grants WHERE session_id = ?').get(B.id).n === 0, '会话吊销之后：它的申请批不了，令牌也进不来', { decide: r.status, call: dead.status });
  r = await srv.call('PUT', '/api/bench-views/demo/mcp-grants', { ...mgr, body: { session: 'sess-b', tools: ['dataset_list'] } });
  check(r.status === 409, '给吊销了的会话直接授予：拒', r.status);
  console.log('七之二、「等你拍板」里的待批清单');
  r = await tool(srv, A.token, 'access_request', { tools: ['dataset_list@bench:other', 'dataset_append@bench:other'], reason: '往 other 里追加' });
  const att1 = r.json?.request?.id;
  r = await tool(srv, A.token, 'access_request', { tools: ['view_get@bench:other'], reason: '看页面' });
  const att2 = r.json?.request?.id;
  const attention = async (opts) => (await srv.call('GET', '/api/attention', opts)).json;
  const mine = (v) => (v?.items ?? []).filter((x) => x.source === 'bench-mcp');
  const answer = (opts, source_id, ans, input = {}) => srv.call('POST', '/api/attention/answer', { ...opts, body: { source: 'bench-mcp', source_id, answer: ans, input } });
  let v = await attention(mgr);
  const card = mine(v).find((x) => x.source_id === `other:${att1}`);
  check(mine(v).filter((x) => x.source_id.startsWith('other:')).length === 2 && card?.category === 'grant' && card.kind === 'bench-mcp' && card.mine === true && card.answers.join() === 'approve,reject' && card.waiting_for === 'mcp:sess-a'
    && card.detail?.bench === 'other' && card.detail.session === 'sess-a' && card.detail.reason === '往 other 里追加' && card.detail.tools.map((t) => `${t.tool}:${t.category}`).join() === 'dataset_append:write,dataset_list:read' && /含写/.test(card.title) && card.answer_via?.method === 'POST' && card.answer_via.path === `/api/bench-views/other/mcp-requests/${att1}` && JSON.stringify(card.answer_via.answers) === JSON.stringify({ approve: { body: { approve: true, from_attention: true }, input: { note: { to: 'note', max: 500 } } }, reject: { body: { approve: false, from_attention: true }, input: { note: { to: 'note', required: true, max: 500 } } } }) && Object.keys(card.answer_via.answers).join() === card.answers.join(),
    '管理层的「关注」里有这两条：哪个会话、哪个台、要哪几个工具（读写分开）、为什么', JSON.stringify(mine(v)).slice(0, 300));
  check(!mine(v).some((x) => x.source_id.startsWith('ghost:') || x.source_id.startsWith('cap-')), '台没登记的申请不在清单里（没有人能批它）');
  check(db.prepare("SELECT COUNT(*) AS n FROM bench_mcp_requests WHERE id = ? AND status = 'pending'").get(bReq).n === 1 && !mine(v).some((x) => x.source_id === `demo:${bReq}`) && mine(v).length === 2, '吊销了的会话之前提的申请不在清单里（批不了）；台上的管理页里还看得到', mine(v).map((x) => x.source_id));
  const seen = {};
  for (const [name, opts] of [['管理口令', admin], ['普通员工', member], ['有做没有拍板', staff], ['身份来源说的管理员', who(SESSIONS.admin)], ['本机命令行', {}]]) { const x = await attention(opts); seen[name] = `${mine(x).length}/${x?.sources?.['bench-mcp']?.visible}`; }
  check(Object.values(seen).every((x) => x === '0/false'), '管理口令、普通员工、有做没有拍板的角色、没有授予的管理员、本机命令行：清单里都没有这类条目', seen);
  r = await answer(admin, `other:${att1}`, 'approve');
  const r6 = await answer(member, `other:${att1}`, 'approve');
  const r7 = await answer(staff, `other:${att1}`, 'approve');
  check(r.status === 403 && r.json?.error === 'bench_views_admin_token_denied' && r6.status === 403 && r7.status === 403 && db.prepare("SELECT COUNT(*) AS n FROM bench_mcp_grants WHERE bench = 'other'").get().n === 0, '他们来答：和直接调那条路由一样被拒（管理口令 403、没有拍板 403），没有产生授予', { token: r.text.slice(0, 60), member: r6.status, staff: r7.status });
  // 答复入口 /api/attention/answer 对登录的人放开了（L20）：过不过得了不看是不是管理员，由条目的来源判——这里就是台上那条路由的判断。
  // 所以管理层（不是管理员）经它答和直接调台上的路由（条目的 detail.answer_via 写着）是同一处判断，两条路都通；下面批的那一步就用这个人。
  await activate({ principal: 'user:root-admin', role: 'management' });
  const boss = who(SESSIONS.admin);
  r = await answer(mgr, `other:${att1}`, 'reject', {});
  check(r.status === 400 && r.json?.result?.error === 'reason_required' && db.prepare('SELECT status FROM bench_mcp_requests WHERE id = ?').get(att1).status === 'pending' && db.prepare("SELECT COUNT(*) AS n FROM bench_mcp_grants WHERE bench = 'other'").get().n === 0,
    '管理层（不是管理员）经答复入口答：进得来，由台上那条路由判——不批不写理由照样被拒，申请还在', r.text.slice(0, 120));
  r = await answer(boss, `other:${att2}`, 'reject', {});
  check(r.status === 400 && r.json?.result?.error === 'reason_required' && db.prepare('SELECT status FROM bench_mcp_requests WHERE id = ?').get(att2).status === 'pending', '不批不写理由：拒，申请还在', r.text.slice(0, 120));
  const wrong = [];
  for (const bad of ['other', `other:${att1}:x`, `../other:${att1}`, `OTHER:${att1}`, 'other:0', `demo:${att1}`]) { const x = await answer(mgr, bad, 'approve'); if (x.status < 400) wrong.push(bad); }
  check(wrong.length === 0 && db.prepare('SELECT COUNT(*) AS n FROM bench_mcp_grants WHERE request_id IN (?, ?)').get(att1, att2).n === 0, '条目 id 写错、写成别的台：都被拒，没批成', wrong);
  r = await answer(mgr, `other:${att1}`, 'approve', { note: '可以', approve: false, session: 'sess-b' });
  check(r.status === 200 && r.json?.result?.status === 'approved' && r.json.duplicate === false && db.prepare("SELECT COUNT(*) AS n FROM bench_mcp_grants WHERE bench = 'other' AND session_id = ?").get(A.id).n === 2
    && db.prepare("SELECT actor FROM bench_mcp_audit WHERE request_id = ? AND action = 'approve'").get(att1)?.actor === 'user:alpha', '管理层（不是管理员）经答复入口批：生效，留痕记的是这个人；多带的字段不算数', r.text.slice(0, 160));
  r = await answer(mgr, `other:${att1}`, 'approve');
  check(r.status === 200 && r.json?.duplicate === true && db.prepare('SELECT COUNT(*) AS n FROM bench_mcp_audit WHERE request_id = ?').get(att1).n === 1, '同一条再答一次：认得是答过的，不再生效', r.text.slice(0, 100));
  // 照条目的 answer_via 拼请求：固定的字段加上填的那一项
  const via = mine(await attention(mgr)).find((x) => x.source_id === `other:${att2}`).answer_via;
  const noReason = await srv.call(via.method, via.path, { ...mgr, body: { ...via.answers.reject.body } });
  r = await srv.call(via.method, via.path, { ...mgr, body: { ...via.answers.reject.body, [via.answers.reject.input.note.to]: '页面由人改' } });
  const info2 = await tool(srv, A.token, 'access_info', {});
  check(noReason.status === 400 && r.status === 200 && r.json?.status === 'rejected' && info2.json?.bench_requests?.find((x) => x.id === att2)?.note === '页面由人改' && !mine(await attention(mgr)).some((x) => x.source_id.startsWith('other:')), '管理层照条目的 answer_via 答：不批不写理由被拒；写了理由生效，申请的会话看得到理由；清单里没有了', r.text.slice(0, 120));
  r = await tool(srv, A.token, 'dataset_list', { bench: 'other' });
  check(!r.isError && Array.isArray(r.json?.datasets), '批了之后会话在那个台上用得了');

  console.log('七之二b、写成卡片号的申请：卡片还没开台库也看得到、批得成（批准时顺带开台库）');
  // 属主 11-18 实际踩到的：会话写的是卡片 id，那张卡片还没开台库。原来「关注」里看不到，照台上的路由批又回 404 bench_not_found
  const mkCard = (name) => Number(db.prepare("INSERT INTO workbenches (name, url, type, enabled) VALUES (?, ?, 'market-app', 1)").run(name, `/apps/${name}/`).lastInsertRowid);
  const WC = mkCard('合成卡片甲'), WD = mkCard('合成卡片乙');
  const H = await mk('sess-h');
  const h1 = await tool(srv, H.token, 'access_request', { tools: [`dataset_list@bench:${WC}`, `dataset_query@bench:${WC}`], reason: '维护卡片甲的数据' });
  const h2 = await tool(srv, H.token, 'access_request', { tools: [`view_get@bench:wb-${WC}`], reason: '看卡片甲的页面' });
  const h3 = await tool(srv, H.token, 'access_request', { tools: [`dataset_list@bench:${WD}`], reason: '卡片乙，要被驳回的' });
  const h4 = await tool(srv, H.token, 'access_request', { tools: ['dataset_list@bench:987654'], reason: '没有这张卡片' });
  // 开台库之前提、开了之后还没定的：申请表里存的是卡片号（开了之后再提的，MCP 那一层先换成台标识再存）
  const h6 = await tool(srv, H.token, 'access_request', { tools: [`dataset_snapshots@bench:${WC}`], reason: '开台库之前提的，留到改绑' });
  check([h1, h2, h3, h4].every((x) => x.json?.ok === true && x.json.request.status === 'pending') && h1.json.request.bench === String(WC) && h4.json.request.bench === '987654',
    '（准备）会话写卡片号申请：照收，应答里的台照会话写的原样（不透露卡片开没开台库）', [h1, h2, h3, h4].map((x) => x.text.slice(0, 80)));
  v = await attention(mgr);
  const hc = mine(v).find((x) => x.source_id === `wb-${WC}:${h1.json.request.id}`);
  check(hc?.detail?.bench === `wb-${WC}` && hc.detail.bench_title === '合成卡片甲' && hc.detail.bench_registered === false && hc.detail.workbench_id === WC && hc.detail.session === 'sess-h'
    && hc.detail.tools.map((t) => t.tool).join() === 'dataset_list,dataset_query' && hc.answer_via?.path === `/api/bench-views/wb-${WC}/mcp-requests/${h1.json.request.id}`
    && mine(v).some((x) => x.source_id === `wb-${WC}:${h2.json.request.id}`) && mine(v).some((x) => x.source_id === `wb-${WD}:${h3.json.request.id}`),
    '管理层的「关注」里看得到：卡片名、哪个会话、要哪些工具，标着「还没开台库」；写卡片 id 和 wb-<卡片 id> 的都在', JSON.stringify(mine(v).filter((x) => x.source_id.startsWith('wb-'))).slice(0, 300));
  check(!mine(v).some((x) => x.source_id.endsWith(`:${h4.json.request.id}`)), '没有这张卡片的申请：照旧不在清单里');
  for (const [name, opts] of [['普通员工', member], ['有做没有拍板', staff], ['管理口令', admin]]) { const x = await attention(opts); seen[name] = mine(x).some((y) => y.source_id.startsWith('wb-')); }
  const nb = await srv.call('POST', `/api/bench-views/wb-${WC}/mcp-requests/${h1.json.request.id}`, { ...member, body: { approve: true } });
  const ns = await srv.call('POST', `/api/bench-views/${WC}/mcp-requests/${h1.json.request.id}`, { ...staff, body: { approve: true } });
  const na = await srv.call('POST', `/api/bench-views/wb-${WC}/mcp-requests/${h1.json.request.id}`, { ...admin, body: { approve: true } });
  check(!seen['普通员工'] && !seen['有做没有拍板'] && !seen['管理口令'] && nb.status === 403 && ns.status === 403 && na.status === 403 && !db.prepare('SELECT 1 FROM bench_views WHERE workbench_id = ?').get(WC),
    '普通员工、有做没有拍板的角色、管理口令：清单里看不到，批也是 403，没有开出台库', { member: nb.status, staff: ns.status, token: na.status });
  const miss = await srv.call('POST', `/api/bench-views/987654/mcp-requests/${h4.json.request.id}`, { ...mgr, body: { approve: true } });
  const cross = await srv.call('POST', `/api/bench-views/wb-${WD}/mcp-requests/${h1.json.request.id}`, { ...mgr, body: { approve: true } });
  check(miss.status === 404 && cross.status === 404 && !db.prepare('SELECT 1 FROM bench_views WHERE workbench_id IN (?, ?)').get(WC, WD) && !existsSync(join(srv.data, 'bench-stores', `wb-${WD}.sqlite`)),
    '没有这张卡片：404；拿别的卡片的路径批这条申请：404，也不会白开一个台库', { miss: miss.status, cross: cross.status });
  // 照条目的 answer_via 批（属主在界面上点「同意」走的就是这一条）
  // 只有数据视图「拍板」、没有「做」的自定义角色：批得了登记过的台上的申请，批不了要顺带开台库的（开台库和 POST /api/bench-views 带 workbench_id 同一道门）
  await srv.call('GET', '/api/auth/viewer', { session: SESSIONS.claimsAdmin });
  const rc = await srv.call('POST', '/api/roles/guest/copy', { body: { id: 'bench-decider', name: '台上拍板' } });
  const ru = await srv.call('PUT', '/api/roles/bench-decider', { body: { permissions: [{ kinds: ['read', 'decide'], domains: ['bench-store'] }] } });
  // 本机命令行就是属主：改动当场生效，没有待放行的提议时放行回 409，两种都算
  const ra = await srv.call('POST', '/api/roles/bench-decider/approve');
  const gDec = await activate({ principal: 'user:claims-admin', role: 'bench-decider' });
  const decider = who(SESSIONS.claimsAdmin);
  const h5 = await tool(srv, H.token, 'access_request', { tools: ['dataset_snapshots@bench:other'], reason: '登记过的台' });
  const dOpen = await srv.call('POST', `/api/bench-views/wb-${WC}/mcp-requests/${h1.json.request.id}`, { ...decider, body: { approve: true } });
  const dReg = await srv.call('POST', `/api/bench-views/other/mcp-requests/${h5.json?.request?.id}`, { ...decider, body: { approve: true } });
  check(rc.status === 201 && ru.status === 200 && [200, 409].includes(ra.status) && gDec === 200 && dOpen.status === 403 && !db.prepare('SELECT 1 FROM bench_views WHERE workbench_id = ?').get(WC)
    && db.prepare('SELECT status FROM bench_mcp_requests WHERE id = ?').get(h1.json.request.id)?.status === 'pending' && dReg.status === 200 && dReg.json?.status === 'approved',
    '只有「拍板」、不能登记台的角色：要顺带开台库的申请批不了（403，申请还在、没开台库）；登记过的台上的照常批得了', { role: [rc.status, ru.status, ra.status, gDec], open: dOpen.status, registered: dReg.status });
  // 条目缺了（改之前就是这样）也照同一个地址批一次，好看出批准这一步本身通不通
  const hvia = hc?.answer_via ?? { method: 'POST', path: `/api/bench-views/wb-${WC}/mcp-requests/${h1.json.request.id}`, answers: { approve: { body: { approve: true, from_attention: true } } } };
  r = await srv.call(hvia.method, hvia.path, { headers: PUBLIC_HEADERS, session: SESSIONS.alpha, body: { ...hvia.answers.approve.body, note: '同意' } });
  const opened = db.prepare('SELECT slug, title, workbench_id, created_by FROM bench_views WHERE workbench_id = ?').get(WC);
  check(r.status === 200 && r.json?.status === 'approved' && r.json.granted.join() === 'dataset_list,dataset_query' && r.json.opened_bench?.slug === `wb-${WC}` && r.json.opened_bench.title === '合成卡片甲'
    && opened?.slug === `wb-${WC}` && opened.created_by === 'user:alpha' && db.prepare('SELECT COUNT(*) AS n FROM bench_mcp_grants WHERE bench = ? AND session_id = ?').get(`wb-${WC}`, H.id).n === 2,
    '管理层批准：一步办成——给卡片开台库（wb-<卡片 id>，名字用卡片的，记是谁开的），授予写上', r.text.slice(0, 200));
  r = await tool(srv, H.token, 'dataset_list', { bench: String(WC) });
  const viaSlug = await tool(srv, H.token, 'dataset_list', { bench: `wb-${WC}` });
  const notGranted = await tool(srv, H.token, 'view_get', { bench: String(WC) });
  check(!r.isError && Array.isArray(r.json?.datasets) && !viaSlug.isError && notGranted.isError && notGranted.detail?.code === 'forbidden', '授予生效：会话写卡片 id、写台标识都调得了；没批的工具照旧不行', { card: r.text.slice(0, 60), slug: viaSlug.text.slice(0, 60), view_get: notGranted.rpcError });
  v = await attention(mgr);
  const h2c = mine(v).find((x) => x.source_id === `wb-${WC}:${h2.json.request.id}`);
  const listedH = await srv.call('GET', `/api/bench-views/${WC}/mcp-grants`, mgr);
  check(!mine(v).some((x) => x.source_id === `wb-${WC}:${h1.json.request.id}`) && h2c?.detail?.bench_registered === true
    && listedH.status === 200 && listedH.json?.requests?.some((x) => x.id === h1.json.request.id && x.status === 'approved') && listedH.json.requests.some((x) => x.id === h2.json.request.id && x.status === 'pending'),
    '批过的从清单里消失；同一张卡片的另一条（写的 wb-<卡片 id>）还在，现在标着台已登记；台上的管理页里两条都看得到', { h2: h2c?.detail, listed: listedH.json?.requests?.map((x) => `${x.id}:${x.status}`) });
  r = await answer(mgr, `wb-${WC}:${h2.json.request.id}`, 'approve', { note: '可以' });
  check(r.status === 200 && r.json?.result?.status === 'approved' && r.json.result.opened_bench === undefined && (await tool(srv, H.token, 'view_get', { bench: `wb-${WC}` })).rpcError === null, '台开了以后，同一张卡片的下一条照常批（不再开台库）', r.text.slice(0, 160));
  // 驳回：不开台库
  r = await srv.call('POST', `/api/bench-views/wb-${WD}/mcp-requests/${h3.json.request.id}`, { ...mgr, body: { approve: false } });
  const r8 = await srv.call('POST', `/api/bench-views/wb-${WD}/mcp-requests/${h3.json.request.id}`, { ...mgr, body: { approve: false, note: '卡片乙不开放给会话' } });
  const infoH = await tool(srv, H.token, 'access_info', {});
  check(r.status === 400 && r8.status === 200 && r8.json?.status === 'rejected' && !db.prepare('SELECT 1 FROM bench_views WHERE workbench_id = ?').get(WD) && !existsSync(join(srv.data, 'bench-stores', `wb-${WD}.sqlite`))
    && infoH.json?.bench_requests?.find((x) => x.id === h3.json.request.id)?.note === '卡片乙不开放给会话',
    '驳回没开台库的卡片上的申请：要写理由；驳回了也不开台库；会话看得到理由', { noNote: r.status, reject: r8.status });
  // 会话已吊销：批不了，也不白开台库
  const J = await mk('sess-j');
  const WE = mkCard('合成卡片丙');
  const j1 = await tool(srv, J.token, 'access_request', { tools: [`dataset_list@bench:${WE}`], reason: '吊销前提的' });
  await srv.call('DELETE', `/api/mcp/sessions/${J.id}`, admin);
  r = await srv.call('POST', `/api/bench-views/${WE}/mcp-requests/${j1.json?.request?.id}`, { ...mgr, body: { approve: true } });
  check(r.status === 409 && !db.prepare('SELECT 1 FROM bench_views WHERE workbench_id = ?').get(WE), '提申请的会话已吊销：409，没有为这张卡片开台库', r.status);
  // 开台库之前写成卡片号、开了之后还没定的申请也算这个台的：台改绑领域、卡片删掉时和写台标识的一起驳回
  const h6pending = db.prepare('SELECT bench, status FROM bench_mcp_requests WHERE id = ?').get(h6.json?.request?.id);
  areaSeed(join(srv.data, 'workbench-market.db')).area('dv-sales', '合成销售'); // 台绑定只认领域（部门已清退）：直接写库造
  const rebind = await srv.call('PUT', `/api/bench-views/wb-${WC}/binding`, { ...mgr, body: { department: 'dv-sales' } });
  const h6row = db.prepare('SELECT status, note FROM bench_mcp_requests WHERE id = ?').get(h6.json?.request?.id);
  check(h6pending?.bench === String(WC) && h6pending.status === 'pending' && rebind.status === 200 && rebind.json?.rejected_mcp_requests === 1 && h6row?.status === 'rejected' && /改绑/.test(h6row.note ?? ''),
    '台改绑领域：开台库之前写卡片号、还没定的申请一起驳回', { h6pending, rebind: rebind.json, h6row });
  // 卡片已经对应了一个别的名字的台，会话却写成 wb-<卡片 id>：不算「没开台库的卡片」（开不出第二个台库），不进清单、批是 404
  const WG = mkCard('合成卡片戊');
  const linkG = await srv.call('POST', '/api/bench-views', { ...mgr, body: { slug: 'linked-g', title: '已对应的台', workbench_id: WG } });
  const hg = await tool(srv, H.token, 'access_request', { tools: [`dataset_list@bench:wb-${WG}`], reason: '写成了 wb-<卡片 id>' });
  const gListed = mine(await attention(mgr)).some((x) => x.source_id.endsWith(`:${hg.json?.request?.id}`));
  const gApprove = await srv.call('POST', `/api/bench-views/wb-${WG}/mcp-requests/${hg.json?.request?.id}`, { ...mgr, body: { approve: true } });
  const gViaLinked = await srv.call('POST', `/api/bench-views/linked-g/mcp-requests/${hg.json?.request?.id}`, { ...mgr, body: { approve: true } });
  // 认法三处一致：清单、台上的管理页、批。管理页上显示待批、却从这个台批不了，只能等它到期——不该出现
  const gPage = await srv.call('GET', '/api/bench-views/linked-g/mcp-grants', mgr);
  check(linkG.status === 201 && hg.json?.ok === true && !gListed && gApprove.status === 404 && gViaLinked.status === 404 && db.prepare('SELECT COUNT(*) AS n FROM bench_views WHERE workbench_id = ?').get(WG).n === 1,
    '卡片已对应了别的台、申请写成 wb-<卡片 id>：不进清单，批是 404（两个路径都是），不会再开一个台库', { link: linkG.status, listed: gListed, approve: gApprove.status, viaLinked: gViaLinked.status });
  check(gPage.status === 200 && !gPage.json?.requests?.some((x) => x.id === hg.json?.request?.id), '这种申请也不出现在那个台的管理页的申请清单上（显示了也批不了）', gPage.json?.requests?.map((x) => `${x.id}:${x.status}`));
  // #904：但也不能让管理页看起来「没有申请」——单列在 unmatched 里，写明会话写的是什么、该用哪个标识重新申请
  const um = gPage.json?.unmatched?.find((x) => x.id === hg.json?.request?.id);
  check(um?.status === 'pending' && um.bench === `wb-${WG}` && um.session === 'sess-h' && um.why.includes(`wb-${WG}`) && um.why.includes('linked-g') && um.tool_kinds?.[0]?.category === 'read'
      && (await srv.call('GET', `/api/bench-views/other/mcp-grants`, mgr)).json?.unmatched?.length === 0,
    '（#904）写法对不上、这个台批不了的申请：管理页单列在 unmatched，写明会话写的标识和该用的标识；别的台（标识就是自己的）这一栏是空的', { um, unmatched: gPage.json?.unmatched?.length });
  // #904 复现：申请写的是卡片号、那时卡片还没有台；之后给这张卡片登记了一个自己起名的台（不是 wb-<卡片 id>）。
  // 「关注」、台上的管理页、按规范标识批，三处要认得同一条申请
  const WX = mkCard('合成卡片己');
  const hx = await tool(srv, H.token, 'access_request', { tools: [`dataset_list@bench:${WX}`], reason: '先提申请、后登记台' });
  const linkX = await srv.call('POST', '/api/bench-views', { ...mgr, body: { slug: 'linked-x', title: '后登记的台', workbench_id: WX } });
  const xCard = mine(await attention(mgr)).find((x) => x.source_id.endsWith(`:${hx.json?.request?.id}`));
  const xPage = await srv.call('GET', '/api/bench-views/linked-x/mcp-grants', mgr);
  const xApprove = await srv.call('POST', `/api/bench-views/linked-x/mcp-requests/${hx.json?.request?.id}`, { ...mgr, body: { approve: true } });
  const xUse = await tool(srv, H.token, 'dataset_list', { bench: 'linked-x' });
  // #904：管理页上的授予标明是批准哪条申请来的；申请带工具的读写分类
  const xAfter = (await srv.call('GET', '/api/bench-views/linked-x/mcp-grants', mgr)).json;
  const xGrant = xAfter?.grants?.find((g) => g.session === 'sess-h')?.tools?.find((t) => t.tool === 'dataset_list');
  const xReq = xAfter?.requests?.find((x) => x.id === hx.json?.request?.id);
  check(xGrant?.request_id === hx.json?.request?.id && xGrant.category === 'read' && xReq?.status === 'approved' && xReq.decided_by === 'user:alpha' && JSON.stringify(xReq.tool_kinds) === JSON.stringify([{ tool: 'dataset_list', category: 'read' }]),
    '（#904）管理页：批准来的授予带着申请编号（request_id）；申请带工具读写分类、谁定的', { xGrant, xReq });
  check(hx.json?.ok === true && linkX.status === 201 && xCard?.detail?.bench === 'linked-x' && xCard.detail.bench_registered === true && xCard.answer_via?.path === `/api/bench-views/linked-x/mcp-requests/${hx.json.request.id}`
      && xPage.json?.requests?.some((x) => x.id === hx.json.request.id && x.status === 'pending') && xApprove.status === 200 && xApprove.json?.status === 'approved' && !xUse.isError,
    '（#904 复现）先写卡片号申请、后给卡片登记自己起名的台：「关注」里按规范标识列出、台上的管理页里看得到、按规范标识批得成，会话随即调得了', { card: xCard?.detail, path: xCard?.answer_via?.path, page: xPage.json?.requests?.map((x) => `${x.id}:${x.status}`), approve: [xApprove.status, xApprove.text.slice(0, 120)], use: xUse.text.slice(0, 80) });
  // #938 独立验收：标识正好是 wb-<卡片 id> 的台，是另一个登记了的台。卡片改对应到别的台以后，那个台的申请不能出现在新台的 unmatched 里
  // （新台的管理员不一定进得了旧台：旧台在别的领域时就是越界看到别人的会话名、理由和工具）；台自己的申请也不进自己的 unmatched
  const WY = mkCard('合成卡片庚');
  const Y = await mk('sess-y'); // 自己一个会话：不占 sess-h 的待批名额
  const y1 = await tool(srv, Y.token, 'access_request', { tools: [`dataset_list@bench:${WY}`], reason: '开台库那一条' });
  const openY = await srv.call('POST', `/api/bench-views/${WY}/mcp-requests/${y1.json?.request?.id}`, { ...mgr, body: { approve: true } });
  const y2 = await tool(srv, Y.token, 'access_request', { tools: [`dataset_snapshots@bench:wb-${WY}`], reason: '旧台上还没定的那一条' });
  const ownPage = await srv.call('GET', `/api/bench-views/wb-${WY}/mcp-grants`, mgr);
  const unlinkY = await srv.call('PUT', `/api/bench-views/wb-${WY}/workbench`, { ...mgr, body: { workbench_id: null } });
  const linkY = await srv.call('POST', '/api/bench-views', { ...mgr, body: { slug: 'linked-y', title: '改对应过来的台', workbench_id: WY } });
  const yPage = await srv.call('GET', '/api/bench-views/linked-y/mcp-grants', mgr);
  const yOld = await srv.call('GET', `/api/bench-views/wb-${WY}/mcp-grants`, mgr);
  check(openY.status === 200 && openY.json?.opened_bench?.slug === `wb-${WY}` && y2.json?.ok === true
      && ownPage.status === 200 && ownPage.json?.requests?.some((x) => x.id === y2.json.request.id) && ownPage.json?.unmatched?.length === 0,
    '（#938 验收 m10）标识就是 wb-<卡片 id> 的台：自己的申请在申请清单里，不进自己的 unmatched', { open: openY.status, own: ownPage.json?.unmatched?.length });
  check(unlinkY.status === 200 && linkY.status === 201 && yPage.status === 200 && !yPage.json?.unmatched?.some((x) => x.id === y2.json?.request?.id) && !yPage.json?.requests?.some((x) => x.id === y2.json?.request?.id)
      && yOld.json?.requests?.some((x) => x.id === y2.json?.request?.id && x.status === 'pending'),
    '（#938 验收）wb-<卡片 id> 已经是登记了的台、卡片改对应到别的台：那个台的申请不出现在新台的 unmatched 和申请清单里，还在它自己的台上', { unlink: unlinkY.status, link: linkY.status, unmatched: yPage.json?.unmatched?.map((x) => x.id), old: yOld.json?.requests?.map((x) => `${x.id}:${x.status}`) });
  const WF = mkCard('合成卡片丁');
  const h7 = await tool(srv, H.token, 'access_request', { tools: [`dataset_list@bench:${WF}`], reason: '开库那一条' });
  const h8 = await tool(srv, H.token, 'access_request', { tools: [`dataset_snapshots@bench:${WF}`], reason: '开台库之前提的，留到删卡片' });
  const openF = await srv.call('POST', `/api/bench-views/${WF}/mcp-requests/${h7.json?.request?.id}`, { ...mgr, body: { approve: true } });
  const del = await srv.call('DELETE', `/api/workbenches/${WF}`, { ...admin, body: { confirm_bench_data: true } });
  const h8row = db.prepare('SELECT bench, status, note FROM bench_mcp_requests WHERE id = ?').get(h8.json?.request?.id);
  check(openF.status === 200 && openF.json?.opened_bench?.slug === `wb-${WF}` && del.status === 200 && h8row?.bench === String(WF) && h8row.status === 'rejected' && h8row.note === '卡片已删',
    '删卡片：开台库之前写卡片号、还没定的申请一起驳回', { open: openF.status, del: del.status, h8row });

  console.log('七之三、没人处理的申请到期失效');
  const E = await mk('sess-e');
  const e1 = await tool(srv, E.token, 'access_request', { tools: ['dataset_list@bench:other'], reason: '到期前没人批' });
  const e2 = await tool(srv, E.token, 'access_request', { tools: ['dataset_list@bench:ghost-two'], reason: '标识写错了' });
  const e3 = await tool(srv, E.token, 'access_request', { tools: ['view_get@bench:other'], reason: '刚提的' });
  check(e1.json?.ok && e2.json?.ok && e3.json?.ok && /72 小时内没人处理/.test(e1.json?.note ?? '') && e1.json.note.includes(e1.json.request.ref) && e1.json.note.includes('「other」')
    && e1.json.note.replace(e1.json.request.ref, '#').replace('「other」', '「@」') === e2.json?.note?.replace(e2.json.request.ref, '#').replace('「ghost-two」', '「@」'),
    '提申请时说清期限：72 小时内没人处理就失效，并给出申请编号和标识供核对；除了这两处，写错标识的应答和写对的一样', [e1.json?.note, e2.json?.note]);
  check(mine(await attention(mgr)).some((x) => x.source_id === `other:${e1.json.request.id}`), '（对照）到期之前，「关注」里有这一条');
  // 把前两条的提出时间往前拨 73 小时（第三条不动）
  for (const id of [e1.json.request.id, e2.json.request.id]) db.prepare('UPDATE bench_mcp_requests SET created_at = created_at - ? WHERE id = ?').run(73 * 3_600_000, id);
  const infoEE = await tool(srv, E.token, 'access_info', {});
  const stE = Object.fromEntries((infoEE.json?.bench_requests ?? []).map((x) => [x.id, `${x.status}|${x.note}`]));
  check(stE[e1.json.request.id] === 'expired|失效：没有人处理' && stE[e2.json.request.id] === 'expired|失效：没有人处理' && stE[e3.json.request.id]?.startsWith('pending'),
    '到期的两条：申请的会话查到「失效：没有人处理」——写错标识的和有台没人管的结局一样；没到期的照旧待批', stE);
  check(!mine(await attention(mgr)).some((x) => x.source_id === `other:${e1.json.request.id}`) && mine(await attention(mgr)).some((x) => x.source_id === `other:${e3.json.request.id}`), '「关注」里到期的那条一起消失，没到期的还在');
  const lateE = await srv.call('POST', `/api/bench-views/other/mcp-requests/${e1.json.request.id}`, { ...mgr, body: { approve: true } });
  check(lateE.status === 409 && /失效/.test(lateE.json?.message ?? '') && !db.prepare("SELECT 1 FROM bench_mcp_grants g JOIN mcp_sessions s ON s.id = g.session_id WHERE s.name = 'sess-e'").get(), '到期之后再批：409，说已经失效；没有授予', lateE.text.slice(0, 160));
  const listedE = await srv.call('GET', '/api/bench-views/other/mcp-grants', mgr);
  const trailE = db.prepare("SELECT actor, note FROM bench_mcp_audit WHERE action = 'expire' AND request_id = ?").get(e1.json.request.id);
  check(listedE.json?.requests?.find((x) => x.id === e1.json.request.id)?.status === 'expired' && trailE?.actor === 'system' && trailE?.note === '失效：没有人处理', '台的管理层那边也看到「失效」；留痕记一行，做的人是 system', { listedE: listedE.json?.requests?.find((x) => x.id === e1.json.request.id)?.status, trail: trailE });

  // 单查一条（access_info 带 ref）：先清到期，和清单一样说「失效」。把 e3 拨到过期后直接单查，中间不经过清单
  db.prepare('UPDATE bench_mcp_requests SET created_at = created_at - ? WHERE id = ?').run(73 * 3_600_000, e3.json.request.id);
  const oneE = await tool(srv, E.token, 'access_info', { ref: `bench-${e3.json.request.id}` });
  check(oneE.json?.request?.status === 'expired' && oneE.json?.request?.note === '失效：没有人处理', '单查一条到期没清的申请：同样说「失效：没有人处理」，不说待批', oneE.text?.slice(0, 160) ?? oneE.json);

  // 管理层驳回时备注正好写成「失效：没有人处理」：仍是人驳回，不当成过期
  const F = await mk('sess-f');
  const f1 = await tool(srv, F.token, 'access_request', { tools: ['dataset_list@bench:other'], reason: '要被人驳回的' });
  const fid = f1.json?.request?.id;
  const fr = await answer(mgr, `other:${fid}`, 'reject', { note: '失效：没有人处理' });
  const fInfo = await tool(srv, F.token, 'access_info', {});
  const fOne = await tool(srv, F.token, 'access_info', { ref: `bench-${fid}` });
  const fListed = await srv.call('GET', '/api/bench-views/other/mcp-grants', mgr);
  const fAgain = await answer(mgr, `other:${fid}`, 'reject', { note: '失效：没有人处理' });
  const fLate = await srv.call('POST', `/api/bench-views/other/mcp-requests/${fid}`, { ...mgr, body: { approve: true } });
  const fTrail = db.prepare('SELECT action, actor FROM bench_mcp_audit WHERE request_id = ? ORDER BY id').all(fid);
  check(fr.status === 200 && fInfo.json?.bench_requests?.find((x) => x.id === fid)?.status === 'rejected' && fOne.json?.request?.status === 'rejected'
    && fListed.json?.requests?.find((x) => x.id === fid)?.status === 'rejected'
    && fAgain.status === 200 && fAgain.json?.duplicate === true && !mine(await attention(mgr)).some((x) => x.source_id === `other:${fid}`)
    && fLate.status === 409 && /驳回/.test(fLate.json?.message ?? '') && !/失效/.test(fLate.json?.message ?? '')
    && JSON.stringify(fTrail) === JSON.stringify([{ action: 'reject', actor: 'user:alpha' }]),
    '管理层驳回时理由正好写「失效：没有人处理」：申请人（清单和单查）、台的管理层看到的都是 rejected；「关注」按人驳回处理（再答认得是答过的，再批说已驳回）；留痕是这个人驳回',
    { fr: fr.status, info: fInfo.json?.bench_requests?.find((x) => x.id === fid)?.status, one: fOne.json?.request?.status, listed: fListed.json?.requests?.find((x) => x.id === fid)?.status, again: fAgain.json, late: fLate.json?.message, fTrail });

  let n = 0; for (let i = 0; i < 12; i++) { const x = await tool(srv, A.token, 'access_request', { tools: [`dataset_list@bench:cap-${i}`], reason: '刷' }); if (x.json?.ok) n++; }
  check(n < 12 && n >= 4, '申请有每小时的上限', n);

  const ownerGrant = await activate({ principal: 'user:root-admin', role: 'owner' });
  const owner = { headers: PUBLIC_HEADERS, session: SESSIONS.admin };
  const ownerIdentity = await srv.call('GET', '/api/admin/whoami', owner);
  const requester = await mk('sess-public-origin');
  const pending = await tool(srv, requester.token, 'access_request', { tools: ['dataset_list@bench:demo'], reason: 'HTTPS 批准用例' });
  const ownerPage = await srv.call('GET', '/api/bench-views/demo/mcp-grants', owner);
  const ownerApprove = await srv.call('POST', `/api/bench-views/demo/mcp-requests/${pending.json?.request?.id}`, { ...owner, body: { approve: true } });
  check(ownerGrant === 200 && ownerIdentity.json?.admin === true && ownerIdentity.json?.via === 'grant'
    && ownerPage.json?.can?.decide === true && pending.json?.request?.status === 'pending'
    && ownerApprove.status === 200 && ownerApprove.json?.status === 'approved',
  'HTTPS 反代：站内 owner 可以从台的授权页批准合成申请', { grant: ownerGrant, identity: ownerIdentity.status, page: ownerPage.status, approve: ownerApprove.status });
  {
    console.log('属主个人令牌与终端');
    const api = '/api/owner/personal-tokens';
    const input = { name: '终端合成', scopes: ['bench:read', 'bench:write', 'view', 'grants'], benches: ['demo'] };
    const tokenOwner = { ...owner, headers: { ...owner.headers, 'x-forwarded-proto': 'https' } };
    const issue = await srv.call('POST', api, { ...tokenOwner, body: input });
    const token = issue.json?.token;
    check(issue.status === 201 && typeof token === 'string' && /^wmu_[A-Za-z0-9_-]{43}$/.test(token), '同源属主签发，单次返回原文', issue.status);
    if (issue.status !== 201 || typeof token !== 'string') throw new Error('个人令牌签发准备失败');
    const personal = { headers: { authorization: 'Bearer ' + token } };
    const browserToken = await srv.call('POST', api, { ...owner, headers: { ...owner.headers, origin: 'https://other.example.test' }, body: input });
    const nonOwnerToken = await srv.call('POST', api, { ...tokenOwner, session: SESSIONS.alpha, body: input });
    check(browserToken.status === 403 && nonOwnerToken.status === 403, '签发要求当前属主和同源浏览器登录');
    const subject = { query: { dataset: 'seed' } };
    const readEndpoint = '/api/bench-views/demo/query';
    const publicToken = { headers: { authorization: 'Bearer ' + token, host: PUBLIC_HEADERS.host, ...REMOTE, 'x-forwarded-proto': 'https' } };
    const query = await srv.call('POST', readEndpoint, { ...publicToken, body: subject });
    const browserQuery = await srv.call('POST', readEndpoint, { ...owner, body: subject });
    check(query.status === 200 && browserQuery.status === 200 && JSON.stringify(query.json) === JSON.stringify(browserQuery.json), '公共 HTTPS 反代的令牌查询与原属主相同');
    const wrongBench = await srv.call('POST', '/api/bench-views/other/query', { ...personal, body: subject });
    const wrongScope = await srv.call('POST', '/api/report-dimensions/test/activate', { ...personal, body: { version: 1 } });
    const wrongRoute = await srv.call('GET', '/api/grants', personal);
    check(wrongBench.status === 403 && wrongBench.json?.error === 'personal_token_bench_denied' && wrongScope.status === 403
      && wrongScope.json?.message?.includes('report-dimensions') && wrongRoute.status === 403, '非授权台、作用域、路径均拒绝', [wrongBench.status, wrongScope.status, wrongRoute.status]);
    const a2 = await mk('sess-personal-approval');
    const p2 = await tool(srv, a2.token, 'access_request', { tools: ['dataset_list@bench:demo'], reason: '个人令牌批准' });
    const approval = await srv.call('POST', '/api/bench-views/demo/mcp-requests/' + p2.json?.request?.id, { ...personal, body: { approve: true } });
    check(approval.status === 200 && approval.json?.status === 'approved'
      && db.prepare("SELECT granted_by FROM bench_mcp_grants WHERE bench = 'demo' AND session_id = ? AND tool = 'dataset_list'").get(a2.id)?.granted_by === '属主（令牌 终端合成）', 'MCP 批准按原规则执行并标注令牌', approval.status);
    // #1064 G3：团队助理用自己的会话（账户）读本队台的数据和报告；授予由台的管理层批，别的台 403
    const helper = await mk('sess-team-assistant');
    const helperGrant = await srv.call('PUT', '/api/bench-views/demo/mcp-grants', { ...mgr, body: { session: helper.name, tools: ['dataset_query', 'report_list', 'report_get'] } });
    const helperRest = (name, bench, extra = {}) => srv.call('POST', '/api/mcp-rest/tools/' + name, { headers: { authorization: 'Bearer ' + helper.token }, body: { bench, ...extra } });
    const hq = await helperRest('dataset_query', 'demo', { query: subject.query });
    const hl = await helperRest('report_list', 'demo');
    const hqOther = await helperRest('dataset_query', 'other', { query: subject.query });
    const hlOther = await helperRest('report_list', 'other');
    check(helperGrant.status === 200 && hq.status === 200 && hq.text.includes('bench-only-marker') && hl.status === 200 && Array.isArray(hl.json?.reports)
      && hqOther.status === 403 && hlOther.status === 403 && !hqOther.text.includes('bench-only-marker'),
    '#1064 G3 助理自己的会话：本队台读数据、报告清单 200；别的台 403', { grant: helperGrant.status, hq: hq.status, hl: hl.status, hqOther: hqOther.status, hlOther: hlOther.status });
    // #1064 G4：交给助理代办的令牌。作用域没开写就 403 并说缺哪项；开了的照原规则办，留痕看得出助理代办
    const badDelegate = await srv.call('POST', api, { ...tokenOwner, body: { name: '助理错代办', scopes: ['bench:read'], benches: ['demo'], delegate: 'someone' } });
    const helperIssue = await srv.call('POST', api, { ...tokenOwner, body: { name: '助理合成', scopes: ['bench:read', 'grants'], benches: ['demo'], delegate: 'assistant' } });
    const helperToken = { headers: { authorization: 'Bearer ' + helperIssue.json?.token } };
    const helperRead = await srv.call('POST', readEndpoint, { ...helperToken, body: subject });
    const helperWrite = await srv.call('POST', '/api/bench-views/demo/datasets/seed/rows?op=upsert', { ...helperToken, raw: JSON.stringify([{ id: 9, secret: 'helper' }]) });
    const ha = await mk('sess-helper-approval');
    const hp = await tool(srv, ha.token, 'access_request', { tools: ['dataset_list@bench:demo'], reason: '助理代办批准' });
    const helperApprove = await srv.call('POST', '/api/bench-views/demo/mcp-requests/' + hp.json?.request?.id, { ...helperToken, body: { approve: true } });
    check(badDelegate.status === 400 && helperIssue.status === 201 && helperIssue.json?.personal_token?.delegate === 'assistant' && issue.json?.personal_token?.delegate === null
      && helperRead.status === 200 && JSON.stringify(helperRead.json) === JSON.stringify(browserQuery.json)
      && helperWrite.status === 403 && helperWrite.json?.error === 'personal_token_scope_denied' && helperWrite.json?.message?.includes('bench:write')
      && helperApprove.status === 200 && helperApprove.json?.status === 'approved'
      && db.prepare("SELECT granted_by FROM bench_mcp_grants WHERE bench = 'demo' AND session_id = ? AND tool = 'dataset_list'").get(ha.id)?.granted_by === '属主（令牌 助理合成·助理代办）',
    '#1064 G4 助理代办令牌：未知代办对象 400；读与属主浏览器一致；没开写 403 并写明缺 bench:write；开了的批准照原规则，留痕「属主（令牌 名·助理代办）」',
    { bad: badDelegate.status, issue: helperIssue.status, read: helperRead.status, write: [helperWrite.status, helperWrite.json?.message], approve: helperApprove.status });
    const secretFile = join(OUT, 'personal-file');
    const cliConfig = join(OUT, 'personal-cli');
    writeFileSync(secretFile, token, { flag: 'wx', mode: 0o600 });
    const runCli = args => new Promise((ok, no) => {
      const c = spawnCli(process.execPath, [join(ROOT, 'bin/wm'), 'user', ...args], { env: { XDG_CONFIG_HOME: cliConfig }, stdio: ['ignore', 'pipe', 'pipe'] });
      let output = '';
      c.stdout.on('data', chunk => { output += chunk; });
      c.stderr.on('data', chunk => { output += chunk; });
      c.on('error', no).on('close', code => ok({ code, output }));
    });
    const imported = await runCli(['login', '--token-file', secretFile, '--url', srv.base]);
    const stored = join(cliConfig, 'workbench-market', 'user.json');
    check(imported.code === 0 && existsSync(stored) && (statSync(stored).mode & 0o777) === 0o600 && !imported.output.includes(token), 'CLI 导入只写本人 0600 文件');
    const a3 = await mk('sess-cli-approval');
    const p3 = await tool(srv, a3.token, 'access_request', { tools: ['dataset_list@bench:demo'], reason: 'CLI 批准' });
    const cliGrant = await runCli(['grants', 'demo', 'approve', String(p3.json?.request?.id)]);
    check(cliGrant.code === 0 && db.prepare("SELECT granted_by FROM bench_mcp_grants WHERE bench = 'demo' AND session_id = ? AND tool = 'dataset_list'").get(a3.id)?.granted_by === '属主（令牌 终端合成）', 'CLI 批准成功并写入令牌审计');
    const cliQuery = await runCli(['query', 'demo', JSON.stringify(subject)]);
    const fixture = (name, body) => { const p = join(OUT, name); writeFileSync(p, JSON.stringify(body), { flag: 'wx' }); return '@' + p; };
    const cliRows = await runCli(['rows', 'demo', 'seed', '--op', 'upsert', fixture('personal-rows.json', [{ id: 2, secret: 'terminal-row' }])]);
    const priorView = await srv.call('GET', '/api/bench-views/demo/view', owner);
    const cliView = await runCli(['view', 'put', 'demo', fixture('personal-view.json', { base: priorView.json?.view?.version ?? 0, note: '终端保存对照', doc: { title: '终端测试', views: [{ key: 'v', title: 'V', blocks: [{ type: 'stat', query: { dataset: 'seed', measures: [{ as: 'n', fn: 'count' }] }, value: 'n' }] }] } })]);
    check(cliQuery.code === 0 && cliQuery.output.includes('bench-only-marker') && cliRows.code === 0 && cliView.code === 0, 'CLI 查数、写行、保存视图走真实业务 API', [cliQuery.code, cliRows.code, cliView.code, cliView.output.trim().slice(0, 140)]);
    const retryPath = '/api/bench-views/demo/datasets/seed/rows?op=upsert';
    const retryBody = JSON.stringify([{ id: 3, secret: 'idem' }]);
    const retryKey = { 'idempotency-key': 'personal-retry' };
    const firstWrite = await srv.call('POST', retryPath, { ...owner, headers: { ...owner.headers, ...retryKey }, raw: retryBody });
    const sameWrite = await srv.call('POST', retryPath, { headers: { ...personal.headers, ...retryKey }, raw: retryBody });
    check(firstWrite.status === 200 && sameWrite.status === 200 && sameWrite.json?.duplicate === true, '同一属主换用令牌重试写入仍命中原幂等键');
    const records = await srv.call('GET', api, tokenOwner);
    check(records.status === 200 && records.json?.personal_tokens?.[0]?.last_used_at > 0 && !records.text.includes(token)
      && !records.text.includes('token_sha256'), '列表有最近使用时间，仅显示元数据');
    const rev = await srv.call('DELETE', api + '/' + issue.json.personal_token.id, tokenOwner);
    const unused = await srv.call('POST', api, { ...tokenOwner, body: { name: '尚未使用', scopes: ['bench:read'], benches: ['demo'] } });
    const used = await srv.call('POST', api, { ...tokenOwner, body: { name: '已使用', scopes: ['bench:read'], benches: ['demo'], expires_in_days: 7 } });
    const markUsed = await srv.call('POST', readEndpoint, { headers: { authorization: 'Bearer ' + used.json?.token }, body: subject });
    const fixtureList = await srv.call('GET', api, tokenOwner);
    const byName = new Map(fixtureList.json?.personal_tokens?.map(row => [row.name, row]));
    check(unused.status === 201 && used.status === 201 && markUsed.status === 200 && byName.size === 4 && byName.get('助理合成')?.delegate === 'assistant'
      && byName.get('尚未使用')?.last_used_at === null && byName.get('已使用')?.last_used_at > 0
      && byName.get('终端合成')?.revoked_at > 0 && !fixtureList.text.includes(unused.json.token) && !fixtureList.text.includes(used.json.token),
    '设置页三态夹具：真实签发未用、用过与撤销，清单无原文');
    const scopeIds = fixtureList.json?.available_scopes?.map(scope => scope.id);
    check(scopeIds?.join() === input.scopes.concat('report-dimensions').join()
      && fixtureList.json.available_scopes.every(scope => scope.label && scope.description)
      && fixtureList.json.limits?.default_expires_in_days === 30 && fixtureList.json.limits?.max_expires_in_days === 90,
    '设置页读到服务端作用域文案与签发期限边界');

    // #1325：数据视图终端命令的令牌作用域矩阵（CI 守护）。bench:read 放行四条读；回滚 403；
    // 相邻未放行路由（entry）仍须 403——防「多放行一条」不被发现。
    const curView = await srv.call('GET', '/api/bench-views/demo/view', tokenOwner);
    const curBase = curView.json?.view?.active_version ?? 0;
    const publishForMatrix = await srv.call('PUT', '/api/bench-views/demo/view', { ...tokenOwner, body: { base: curBase, note: '权限矩阵合成', doc: { title: '权限矩阵', views: [{ key: 'main', title: '总览', blocks: [] }] } } });
    const readOnlyIssue = await srv.call('POST', api, { ...tokenOwner, body: { name: '只读视图', scopes: ['bench:read'], benches: ['demo'] } });
    const readOnly = { headers: { authorization: 'Bearer ' + readOnlyIssue.json?.token } };
    const roView = await srv.call('GET', '/api/bench-views/demo/view', readOnly);
    const roVersions = await srv.call('GET', '/api/bench-views/demo/view/versions', readOnly);
    const roDiff = await srv.call('GET', '/api/bench-views/demo/view/diff?a=1&b=1', readOnly);
    const roDatasets = await srv.call('GET', '/api/bench-views/demo/datasets', readOnly);
    const roRollback = await srv.call('POST', '/api/bench-views/demo/view/rollback', { ...readOnly, body: { to: 1, base: 0 } });
    const roLog = await srv.call('GET', '/api/bench-views/demo/log', readOnly);
    const roChanges = await srv.call('GET', '/api/bench-views/demo/changes', readOnly);
    const roSnapshots = await srv.call('GET', '/api/bench-views/demo/datasets/seed/snapshots', readOnly);
    const viewIssue = await srv.call('POST', api, { ...tokenOwner, body: { name: '视图回滚', scopes: ['view'], benches: ['demo'] } });
    const viewTok = { headers: { authorization: 'Bearer ' + viewIssue.json?.token } };
    const activeNow = (await srv.call('GET', '/api/bench-views/demo/view', tokenOwner)).json?.view?.active_version ?? 1;
    const viewRollback = await srv.call('POST', '/api/bench-views/demo/view/rollback', { ...viewTok, body: { to: activeNow, base: activeNow, note: '矩阵回滚' } });
    const writeIssue = await srv.call('POST', api, { ...tokenOwner, body: { name: '写回滚', scopes: ['bench:write'], benches: ['demo'] } });
    const writeRollback = await srv.call('POST', '/api/bench-views/demo/view/rollback', { headers: { authorization: 'Bearer ' + writeIssue.json?.token }, body: { to: 1, base: 1 } });
    const roEntry = await srv.call('GET', '/api/bench-views/demo/entry', readOnly);
    check(readOnlyIssue.status === 201 && publishForMatrix.status === 200 && roView.status === 200 && roVersions.status === 200
      && roDiff.status === 200 && roDatasets.status === 200
      && roRollback.status === 403 && roRollback.json?.error === 'personal_token_scope_denied'
      && roEntry.status === 403 && roEntry.json?.error === 'personal_token_route_denied'
      && roLog.status === 403 && roLog.json?.error === 'personal_token_route_denied'
      && roChanges.status === 403 && roChanges.json?.error === 'personal_token_route_denied'
      && roSnapshots.status === 403 && roSnapshots.json?.error === 'personal_token_route_denied'
      && viewRollback.status === 200 && writeRollback.status === 403 && writeRollback.json?.error === 'personal_token_scope_denied',
      '#1325 令牌作用域矩阵：bench:read 读视图/版本/差异/数据集 200；回滚 403；相邻未放行路由 entry 仍 403',
      { issue: readOnlyIssue.status, publish: publishForMatrix.status, view: roView.status, versions: roVersions.status, diff: roDiff.status, datasets: roDatasets.status, rollback: roRollback.status, entry: roEntry.status, log: roLog.status, changes: roChanges.status, snapshots: roSnapshots.status, viewRollback: viewRollback.status, writeRollback: writeRollback.status });
    const invalidForm = await srv.call('POST', api, { ...tokenOwner, body: { ...input, expires_in_days: 0 } });
    const noSession = await srv.call('GET', api);
    const foreignSession = await srv.call('GET', api, { ...tokenOwner, session: SESSIONS.alpha });
    check(invalidForm.status === 400 && noSession.status === 401 && foreignSession.status === 403
      && [invalidForm, noSession, foreignSession].every(r => /[㐀-鿿]/.test(r.json?.message || '')),
    '设置接口的常见拒绝返回中文提示');
    const repeatedRevoke = await srv.call('DELETE', api + '/' + issue.json.personal_token.id, tokenOwner);
    check(repeatedRevoke.status === 204 && repeatedRevoke.text === '', '重复撤销仍返回空的 204');
    const denied = await runCli(['query', 'demo', JSON.stringify(subject)]);
    check(rev.status === 204 && denied.code === 1 && denied.output.includes('HTTP 401') && !denied.output.includes(token) && !srv.log().includes(token), '撤销立即拒绝，令牌原文不进入终端输出或服务日志');
  }
  await srv.stop();

  console.log('八、入口关着、网关关着');
  const off = await boot('entry-off', { WM_BENCH_VIEWS: 'off' }); // 入口缺省开，关要显式 off
  const C = await (async () => { const x = await off.call('POST', '/api/mcp/sessions', { headers: { ...REMOTE, 'x-admin-token': ADMIN_TOKEN }, body: { name: 'sess-c' } }); return { id: x.json?.id, token: x.json?.token }; })();
  // 入口以前开过：台登记着、授予也在。关了之后照样不行
  off.db().prepare('INSERT INTO bench_views (slug, title, created_by, created_at) VALUES (?, ?, ?, ?)').run('demo', 'demo', 'user:alpha', 1);
  off.db().prepare('INSERT INTO bench_mcp_grants (session_id, bench, tool, granted_by, granted_at) VALUES (?, ?, ?, ?, ?)').run(C.id, 'demo', 'dataset_list', 'user:alpha', 1);
  names = await listed(off, C.token);
  r = await tool(off, C.token, 'dataset_list', { bench: 'demo' });
  const info = await tool(off, C.token, 'access_info', {});
  const ask = await tool(off, C.token, 'access_request', { tools: ['dataset_list@bench:demo'], reason: 'x' });
  check(!names.some((x) => BENCH_TOOLS.includes(x)) && r.isError && r.detail?.code === 'forbidden' && !info.json?.catalog?.some((t) => BENCH_TOOLS.includes(t.name)) && info.json?.bench_requests === undefined && ask.isError && !existsSync(join(off.data, 'bench-stores')),
    '入口关着：目录里没有、调不了（台登记着、库里有授予也不行）、申请不了、不建台库', { call: r.rpcError, ask: ask.text.slice(0, 80) });
  await off.stop();
  const gw = await boot('gateway-off', { WM_BENCH_VIEWS: 'on', MCP_GATEWAY: 'off' });
  gw.db().prepare('INSERT INTO bench_views (slug, title, created_by, created_at) VALUES (?, ?, ?, ?)').run('demo', 'demo', 'user:alpha', 1);
  const open = await tool(gw, null, 'workbench_list', {});
  r = await tool(gw, null, 'dataset_list', { bench: 'demo' });
  const rest = await gw.call('POST', '/api/mcp-rest/tools/dataset_list', { body: { bench: 'demo' } });
  check(!open.isError && open.rpcError === null && r.isError && r.detail?.code === 'forbidden' && rest.status !== 200 && !existsSync(join(gw.data, 'bench-stores', 'demo.sqlite')),
    '网关关着：别的工具不用令牌就能调，数据视图的工具照样调不了（两个渠道都是），也不建台库', { other: open.rpcError, bench: r.rpcError, rest: rest.status });

  console.log('九、大结果给引用：数据视图的工具按台的授予再判');
  {
    const rr = await boot('result-ref', { WM_BENCH_VIEWS: 'on', WM_MCP_RESULT_LIMITS: 'inline=2000,ttl=600000' });
    for (const s of [SESSIONS.admin, SESSIONS.alpha]) await rr.call('GET', '/api/auth/viewer', { session: s });
    const sameR = { origin: `http://${rr.host}`, 'sec-fetch-site': 'same-origin' };
    const mgrR = { headers: { ...REMOTE, ...sameR }, session: SESSIONS.alpha };
    const g = await rr.call('POST', '/api/grants', { body: { scope: '*', reason: '合成：大结果的引用', principal: 'user:alpha', role: 'management' } });
    await rr.call('POST', `/api/grants/${g.json?.grant?.id}/submit`); await rr.call('POST', `/api/grants/${g.json?.grant?.id}/approve`);
    await rr.call('POST', '/api/bench-views', { ...mgrR, body: { slug: 'demo', title: 'demo' } });
    await rr.call('PUT', '/api/bench-views/demo/datasets/seed', { ...mgrR, body: { key: ['id'], columns: [{ name: 'id', type: 'integer' }, { name: 'note', type: 'text' }] } });
    await rr.call('POST', '/api/bench-views/demo/datasets/seed/rows?op=replace', { ...mgrR, raw: JSON.stringify(Array.from({ length: 40 }, (_, i) => ({ id: i + 1, note: 'n'.repeat(100) }))) });
    const made = await rr.call('POST', '/api/mcp/sessions', { headers: { ...REMOTE, 'x-admin-token': ADMIN_TOKEN }, body: { name: 'sess-ref' } });
    const R = { id: made.json?.id, token: made.json?.token };
    const grant = await rr.call('PUT', '/api/bench-views/demo/mcp-grants', { ...mgrR, body: { session: 'sess-ref', tools: ['dataset_query'] } });
    const q = await tool(rr, R.token, 'dataset_query', { bench: 'demo', query: { dataset: 'seed' } });
    const ref = q.json?.result_ref;
    check(grant.status === 200 && !!ref?.id, '（准备）台上授予了 dataset_query，查出来的结果超过阈值：给引用', { grant: grant.status, text: q.text.slice(0, 160) });
    const ok1 = await rr.call('GET', `/api/mcp-rest/results/${ref?.id}`, { headers: { authorization: `Bearer ${R.token}` } });
    check(ok1.status === 200 && ok1.text.includes('nnnn'), '授予还在：取得到', ok1.status);
    await rr.call('PUT', '/api/bench-views/demo/mcp-grants', { ...mgrR, body: { session: 'sess-ref', tools: [] } });
    const gone = await rr.call('GET', `/api/mcp-rest/results/${ref?.id}`, { headers: { authorization: `Bearer ${R.token}` } });
    const goneRead = await tool(rr, R.token, 'result_read', { id: ref?.id });
    check(gone.status === 403 && goneRead.isError, '收回这个台上的授予：REST 和 result_read 都取不到', { rest: gone.status, read: goneRead.text.slice(0, 80) });
    await rr.stop();
  }

  console.log('十、#1224 台 MCP 授权页：已收回状态、当前生效汇总与主体显示名');
  {
    const u = await boot('ux-1224', { WM_BENCH_VIEWS: 'on' });
    for (const s of [SESSIONS.admin, SESSIONS.alpha]) await u.call('GET', '/api/auth/viewer', { session: s });
    const sameU = { origin: `http://${u.host}`, 'sec-fetch-site': 'same-origin' };
    const mgrU = { headers: { ...REMOTE, ...sameU }, session: SESSIONS.alpha };
    const adminU = { headers: { ...REMOTE, 'x-admin-token': ADMIN_TOKEN } };
    const g = await u.call('POST', '/api/grants', { body: { scope: '*', reason: '合成：#1224 验收', principal: 'user:alpha', role: 'management' } });
    await u.call('POST', `/api/grants/${g.json?.grant?.id}/submit`);
    await u.call('POST', `/api/grants/${g.json?.grant?.id}/approve`);
    await u.call('POST', '/api/bench-views', { ...mgrU, body: { slug: 'demo', title: '合成台' } });
    const mkU = async (name) => { const x = await u.call('POST', '/api/mcp/sessions', { ...adminU, body: { name } }); return { id: x.json?.id, token: x.json?.token, name }; };
    const S1 = await mkU('sess-1224-a'), S2 = await mkU('sess-1224-b');
    const effToolsOf = (page, name) => (page?.effective?.find((e) => e.session === name)?.tools ?? []).map((t) => t.tool).sort();
    const reqOf = (page, id) => page?.requests?.find((q) => q.id === id);

    // 1. 申请两个工具（一读一写）并批准
    const ask1 = await tool(u, S1.token, 'access_request', { tools: ['dataset_list@bench:demo', 'dataset_append@bench:demo'], reason: '合成：首轮申请读写' });
    const id1 = ask1.json?.request?.id;
    const dec1 = await u.call('POST', `/api/bench-views/demo/mcp-requests/${id1}`, { ...mgrU, body: { approve: true, note: '同意首轮' } });
    const p1 = (await u.call('GET', '/api/bench-views/demo/mcp-grants', mgrU)).json;
    const callOk1 = await tool(u, S1.token, 'dataset_list', { bench: 'demo' });
    check(dec1.status === 200 && reqOf(p1, id1)?.status === 'approved' && reqOf(p1, id1)?.revoked_at === null
      && JSON.stringify(effToolsOf(p1, S1.name)) === '["dataset_append","dataset_list"]'
      && callOk1.rpcError === null && !callOk1.isError
      && p1?.names?.actors?.['user:alpha'] === 'Synthetic alpha',
      '#1224 批准后：申请状态已批准、当前生效与 MCP 放行一致、names.actors 返回显示名', { req: reqOf(p1, id1), eff: effToolsOf(p1, S1.name), actors: p1?.names?.actors });

    // 2. 部分收回（只收回写权限，保留只读）：申请尚未全收回，当前生效仅剩只读
    await u.call('PUT', '/api/bench-views/demo/mcp-grants', { ...mgrU, body: { session: S1.name, tools: ['dataset_list'], note: '收回写权限' } });
    const pPartial = (await u.call('GET', '/api/bench-views/demo/mcp-grants', mgrU)).json;
    const denyWrite = await tool(u, S1.token, 'dataset_append', { bench: 'demo', dataset: 'x', rows: [] });
    const allowRead = await tool(u, S1.token, 'dataset_list', { bench: 'demo' });
    check(reqOf(pPartial, id1)?.status === 'approved' && reqOf(pPartial, id1)?.revoked_at === null
      && JSON.stringify(effToolsOf(pPartial, S1.name)) === '["dataset_list"]'
      && denyWrite.rpcError === -32601 && allowRead.rpcError === null,
      '#1224 部分收回：当前生效立刻去掉被收回工具并与实际放行一致，未全收回的申请暂保持已批准', { req: reqOf(pPartial, id1), eff: effToolsOf(pPartial, S1.name) });

    // 3. 全部收回：申请状态变为 revoked，revoked_at 与留痕最后一次收回一致，当前生效清空
    await u.call('PUT', '/api/bench-views/demo/mcp-grants', { ...mgrU, body: { session: S1.name, tools: [], note: '全部收回' } });
    const pRev = (await u.call('GET', '/api/bench-views/demo/mcp-grants', mgrU)).json;
    const lastRevLog = pRev?.log?.find((l) => l.action === 'revoke' && l.tools.includes('dataset_list'));
    const denyRead = await tool(u, S1.token, 'dataset_list', { bench: 'demo' });
    check(reqOf(pRev, id1)?.status === 'revoked' && reqOf(pRev, id1)?.revoked_at === lastRevLog?.at && typeof lastRevLog?.at === 'number'
      && effToolsOf(pRev, S1.name).length === 0 && denyRead.isError && denyRead.detail?.code === 'forbidden',
      '#1224 全部收回：申请标 revoked 且 revoked_at 与留痕收回时间一致，当前生效为空且 MCP 拒绝', { req: reqOf(pRev, id1), log: lastRevLog, eff: effToolsOf(pRev, S1.name) });

    // 4. 再批准（同一会话重新申请 dataset_append 并批准）：旧申请 #1 保持 revoked，新申请 #2 为 approved，当前生效只含新批准工具
    const ask2 = await tool(u, S1.token, 'access_request', { tools: ['dataset_append@bench:demo'], reason: '合成：收回后再申请写' });
    const id2 = ask2.json?.request?.id;
    await u.call('POST', `/api/bench-views/demo/mcp-requests/${id2}`, { ...mgrU, body: { approve: true, note: '再批准' } });
    const pRe = (await u.call('GET', '/api/bench-views/demo/mcp-grants', mgrU)).json;
    const reGrant = pRe?.effective?.find((e) => e.session === S1.name)?.tools?.find((t) => t.tool === 'dataset_append');
    const callAgain = await tool(u, S1.token, 'dataset_append', { bench: 'demo', dataset: 'missing', rows: [] });
    check(reqOf(pRe, id1)?.status === 'revoked' && reqOf(pRe, id1)?.revoked_at === lastRevLog?.at
      && reqOf(pRe, id2)?.status === 'approved' && reqOf(pRe, id2)?.revoked_at === null
      && JSON.stringify(effToolsOf(pRe, S1.name)) === '["dataset_append"]' && reGrant?.request_id === id2
      && callAgain.rpcError === null,
      '#1224 批准→收回→再批准：旧申请仍标已收回及原收回时间，新申请已批准，当前生效与放行一致', { r1: reqOf(pRe, id1), r2: reqOf(pRe, id2), eff: effToolsOf(pRe, S1.name) });

    // 5. 附带只读（report_generate）与前置要求（report_respond 需 report_get）及已吊销会话不入当前生效
    await u.call('PUT', '/api/bench-views/demo/mcp-grants', { ...mgrU, body: { session: S2.name, tools: ['report_generate', 'report_respond'] } });
    const pS2 = (await u.call('GET', '/api/bench-views/demo/mcp-grants', mgrU)).json;
    const s2Eff = effToolsOf(pS2, S2.name);
    const s2Listed = (await listed(u, S2.token)).filter((n) => n.startsWith('report_')).sort();
    const s2RespDenied = await tool(u, S2.token, 'report_respond', { bench: 'demo', id: 1, stance: 'agree', reason: 'x' });
    check(JSON.stringify(s2Eff) === '["report_binding_get","report_dimension_get","report_generate","report_template_get"]'
      && s2RespDenied.rpcError === -32601 && s2Listed.includes('report_binding_get'),
      '#1224 当前生效包含 report_generate 附带只读工具，并剔除缺 report_get 而不可用的 report_respond', { s2Eff, s2Listed, respRpc: s2RespDenied.rpcError });

    await u.call('DELETE', `/api/mcp/sessions/${S2.id}`, adminU);
    const pRevSess = (await u.call('GET', '/api/bench-views/demo/mcp-grants', mgrU)).json;
    check(effToolsOf(pRevSess, S2.name).length === 0 && pRevSess?.grants?.some((x) => x.session === S2.name && x.revoked === true),
      '#1224 已吊销会话不再出现在当前生效汇总中', { eff: effToolsOf(pRevSess, S2.name) });
    await u.stop();
  }
} catch (e) {
  fail++; console.log(`  ✗ 中途抛错：${e?.stack ?? e}`);
} finally {
  for (const d of openDbs) d.close();
  for (const s of running) await s.stop();
  rmSync(OUT, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`bench-mcp-test: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
