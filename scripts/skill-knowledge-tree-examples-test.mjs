#!/usr/bin/env node
/**
 * 技能 wm-knowledge-tree 里的例子和说法都是真的（防漂移，照 skill-capability-access-examples-test）：
 *   1. 免申请读技能（158-乙 第 3 项）：把 skills/wm-knowledge-tree/SKILL.md 发布进隔离实例，
 *      验证普通登记过的零授权会话（含未绑人会话与绑普通成员会话）都能免申请通过 /mcp 与 /api/mcp-rest
 *      调 skill_read { slug: "wm-knowledge-tree" } 拿到原文；匿名仍 401；
 *   2. 技能正文里写的所有工具调用例子（`knowledge_tree_* {...}`、`access_info {...}`）逐个抽出在隔离实例上真跑，都要成功；
 *   3. 技能「应答怎么看」点名的真实行为（409 带最新内容和 version 可再写、锁着拒改、已有同名给编号、已被 #N 取代、待审与没同意原因、
 *      提请的应答里说很像、撤回以后只写编号重提）逐条打出来核对；
 *   4. 「收拢散落的词条」那几个例子跑完，真的挪过去了、标上了、搜旧名找得到；提请里写了编号的，同意之前原地不动；
 *   5. 「报上名字」「谁查过、谁改过」：没报名字的提醒一句，报了的流水里写着是自己报的；流水只有绑在管理员名下的登记看得到，例子用那一个跑。
 *
 *   node scripts/skill-knowledge-tree-examples-test.mjs
 */
import { freePort } from './lib/free-port.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

const ROOT = resolve(import.meta.dirname, '..');
const SKILL_PATH = join(ROOT, 'skills', 'wm-knowledge-tree', 'SKILL.md');
const ADMIN = 'skill-kt-synthetic-admin';
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name} ${typeof extra === 'string' ? extra : JSON.stringify(extra)}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const skillText = readFileSync(SKILL_PATH, 'utf8').replace(/\r\n/g, '\n');
// 从技能正文里抽取全部行内调用示例：`tool_name { ... }`
const examples = [...skillText.matchAll(/`([a-z_]+)\s+(\{[^`]*\})`/g)].map((m, i) => ({
  n: i + 1,
  tool: m[1],
  rawArgs: m[2],
}));

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const data = join(ROOT, 'tmp', `skill-kt-${Date.now().toString(36)}`);
rmSync(data, { recursive: true, force: true });
mkdirSync(join(data, 'home'), { recursive: true });

const child = spawn(process.execPath, [
  '--disable-warning=ExperimentalWarning',
  '--import', pathToFileURL(join(ROOT, 'scripts', 'identity-fake-preload.mjs')).href,
  'server/src/index.ts',
], {
  cwd: ROOT,
  env: {
    PATH: process.env.PATH,
    HOME: join(data, 'home'),
    NODE_ENV: 'test',
    WM_LOGIN_GATE: 'enforce',
    IDENTITY_SEAM_ROOT: ROOT,
    IDENTITY_FAKE_ADMIN_GRANT: 'admin',
    PORT: String(port),
    WM_CONTROL_PORT: '0',
    DATA_DIR: data,
    ADMIN_TOKEN: ADMIN,
    MCP_GATEWAY: 'on',
    REDIS_URL: '',
    MARKET_PUBLIC_URL: base,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
child.stdout.on('data', (d) => { log += String(d); });
child.stderr.on('data', (d) => { log += String(d); });

try {
  let up = false;
  for (const end = Date.now() + 60000; !up && Date.now() < end && child.exitCode === null;) {
    try { up = (await fetch(`${base}/api/health`)).status === 200; } catch { /* wait */ }
    if (!up) await sleep(200);
  }
  if (!up) throw new Error('实例没起来\n' + log.slice(-1500));

  const AT = { 'x-admin-token': ADMIN };
  const call = async (method, path, body, headers = {}) => {
    const r = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch { /* non-json */ }
    return { status: r.status, text, json };
  };
  const rpc = async (token, name, args) => {
    const headers = token ? { authorization: `Bearer ${token}` } : {};
    const r = await call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, headers);
    const text = r.json?.result?.content?.[0]?.text ?? '';
    let payload = null; try { payload = JSON.parse(text); } catch { /* error text */ }
    return { status: r.status, rpcError: r.json?.error ?? null, isError: r.json?.result?.isError === true, text, payload };
  };

  // 发布技能（按生产实际形态带 agents: 前缀，测试短名 wm-knowledge-tree 自动解析）
  const pub = await call('POST', '/api/skills/agents%3Awm-knowledge-tree/versions', {
    files: [{ path: 'SKILL.md', content: skillText }],
    changelog: '合成：知识树技能示例测试',
    reviewed_by: 'test-admin',
  }, AT);
  ok('（准备）发布技能 agents:wm-knowledge-tree', pub.status === 201, `${pub.status} ${pub.text.slice(0, 140)}`);

  // 创建普通成员与两个零授权会话（一个未绑人、一个绑定普通成员）
  await fetch(`${base}/api/auth/viewer`, { headers: { cookie: `session_id=${SESSIONS.alpha}` } });
  const bareSess = (await call('POST', '/api/mcp/sessions', { name: 'kt-skill-bare', display_name: '零授权助手' }, AT)).json;
  const memberSess = (await call('POST', '/api/mcp/sessions', { name: 'kt-skill-member', display_name: '成员助手' }, AT)).json;
  if (memberSess?.id) {
    const db = new DatabaseSync(join(data, 'workbench-market.db'), { timeout: 5000 });
    db.prepare('UPDATE mcp_sessions SET is_system = 0, responsible_principal = ? WHERE id = ?').run('user:alpha', memberSess.id);
    db.close();
  }
  await fetch(`${base}/api/auth/viewer`, { headers: { cookie: `session_id=${SESSIONS.admin}` } });
  const bossSess = (await call('POST', '/api/mcp/sessions', { name: 'kt-skill-boss', display_name: '管理员的助手' }, AT)).json;
  const sharedSess = (await call('POST', '/api/mcp/sessions', { name: 'kt-skill-shared' }, AT)).json;
  if (bossSess?.id) {
    const db = new DatabaseSync(join(data, 'workbench-market.db'), { timeout: 5000 });
    db.prepare('UPDATE mcp_sessions SET is_system = 0, responsible_principal = ? WHERE id = ?').run('user:root-admin', bossSess.id);
    db.close();
  }
  ok('（准备）创建零授权会话、普通成员会话、管理员名下的会话', Boolean(bareSess?.token && memberSess?.token && bossSess?.token && sharedSess?.token));

  console.log('一、免申请读技能（158-乙 第 3 项核查）');
  const anonRead = await rpc('', 'skill_read', { slug: 'wm-knowledge-tree' });
  ok('匿名调 skill_read 仍 401（不放宽权限）', anonRead.status === 401, anonRead.status);
  const bareRead = await rpc(bareSess.token, 'skill_read', { slug: 'wm-knowledge-tree' });
  ok('未绑人零授权会话经 /mcp 免申请 skill_read 拿到全文', !bareRead.isError && !bareRead.rpcError && bareRead.payload?.short_name === 'wm-knowledge-tree' && bareRead.payload?.content === skillText, bareRead.text.slice(0, 140));
  const bareRestRead = await call('POST', '/api/mcp-rest/tools/skill_read', { slug: 'wm-knowledge-tree' }, { authorization: `Bearer ${bareSess.token}` });
  ok('未绑人零授权会话经 /api/mcp-rest 免申请 skill_read 拿到全文', bareRestRead.status === 200 && bareRestRead.json?.content === skillText, `${bareRestRead.status} ${bareRestRead.text.slice(0, 140)}`);
  const memberRead = await rpc(memberSess.token, 'skill_read', { slug: 'wm-knowledge-tree' });
  ok('普通成员绑定会话（零额外授权）免申请 skill_read 拿到全文', !memberRead.isError && !memberRead.rpcError && memberRead.payload?.content === skillText, memberRead.text.slice(0, 140));

  // 准备两根领域（id=1、id=2）和两条词条（id=1、id=2 含「策略组」），让技能里的 JSON 原样跑通
  const d1 = await call('POST', '/api/knowledge-tree/branches', {
    parent_id: 0,
    name: '广告投放',
    meta_domain_id: 'meta-ontology',
    initial_knowledge: [{ term: '归因窗口', definition: '转化归因统计的有效时间窗。' }],
  }, AT);
  const d2 = await call('POST', '/api/knowledge-tree/branches', {
    parent_id: d1.json?.domain?.id ?? 1,
    name: '策略管理',
    meta_domain_id: 'meta-architecture',
    initial_knowledge: [{ term: '策略组', definition: '按业务目标归集的一组执行规则集合。' }],
  }, AT);
  ok('（准备）种出领域 #1/#2 与词条 #2「策略组」', d1.status === 201 && d2.status === 201 && d2.json?.domain?.id === 2 && d2.json?.knowledge?.[0]?.id === 2, [d1.status, d2.status, d2.json?.domain?.id, d2.json?.knowledge?.[0]?.id]);

  console.log('二、技能正文里的调用示例逐个真跑');
  const requiredTools = ['knowledge_tree_search', 'knowledge_tree_get', 'knowledge_tree_write', 'knowledge_tree_propose_branch', 'access_info'];
  ok(`技能里抽到全部 5 类工具示例（共 ${examples.length} 个）`, requiredTools.every((t) => examples.some((e) => e.tool === t)), examples.map((e) => e.tool));

  let proposedId = null;
  for (const ex of examples) {
    let args;
    try { args = JSON.parse(ex.rawArgs); } catch (e) { ok(`第 ${ex.n} 个例子（${ex.tool}）是合法 JSON`, false, e.message); continue; }
    if (args.request_id === '…') args.request_id = `skill-ex-${ex.n}`;
    if (ex.tool === 'access_info' && args.tool === '工具名') args.tool = 'knowledge_tree_write';
    const r = await rpc(args.trail ? bossSess.token : bareSess.token, ex.tool, args);
    ok(`第 ${ex.n} 个例子（${ex.tool} ${JSON.stringify(args).slice(0, 72)}）跑通`, !r.isError && !r.rpcError && r.payload !== null, r.rpcError ?? r.text.slice(0, 180));
    if (ex.tool === 'knowledge_tree_propose_branch' && !proposedId) proposedId = r.payload?.proposal_id ?? null;
  }
  const checkProp = await rpc(bareSess.token, 'knowledge_tree_propose_branch', { proposal_id: proposedId });
  ok('提请后带 proposal_id 再调一次：还在待审，首批写了什么读得回来', Number.isInteger(proposedId) && !checkProp.isError && checkProp.payload?.status === 'pending'
    && JSON.stringify(checkProp.payload.initial_knowledge) === JSON.stringify([{ term: '名词', definition: '解释' }]), checkProp.text.slice(0, 260));
  const back = (await rpc(bareSess.token, 'knowledge_tree_propose_branch', { proposal_id: 2 })).payload;
  ok('撤回的例子撤的就是写编号的那一份：状态是已撤回，要迁的两条还写着编号', back?.status === 'withdrawn' && back.initial_knowledge?.map((k) => k.knowledge_id).join() === '1,2', back);

  // 「收拢散落的词条」：上面几个例子已经真跑过，回读跑完的样子
  const search = async (query) => (await rpc(bareSess.token, 'knowledge_tree_search', { query })).payload?.items ?? [];
  const settled = (await rpc(bareSess.token, 'knowledge_tree_get', { knowledge_id: 1 })).payload;
  const found = await search('归因窗口');
  ok('挪过去的那条编号没变、到了新枝；标成被取代的排在取代它的后面，写着以哪条为准', settled?.version === 3 && settled?.superseded_by === 2 && found.map((x) => x.id).join() === '2,1' && found[1]?.domain_id === 2 && String(found[1]?.note ?? '').includes('已被 #2「策略组」取代'), [settled, found]);
  const byOld = await search('旧名');
  ok('记了别名以后，搜旧名找得到那一条', byOld[0]?.id === 3 && byOld[0]?.matched_alias === '旧名', byOld);

  // 「报上名字」「谁查过、谁改过」
  const mute = (await rpc(sharedSess.token, 'knowledge_tree_get', { knowledge_id: 2 })).payload, named = (await rpc(sharedSess.token, 'knowledge_tree_get', { knowledge_id: 2, i_am: '盘点席' })).payload;
  const book = (await rpc(bossSess.token, 'knowledge_tree_get', { trail: {} })).payload, last2 = book?.lines?.slice(-2) ?? [];
  ok('没报名字的应答里有 i_am_hint，报了就没有；流水里写着哪个是自己报的、哪个是登记认出来的', typeof mute?.i_am_hint === 'string' && named && !('i_am_hint' in named)
    && last2[0]?.said === '' && last2[0]?.registered === 'kt-skill-shared' && last2[1]?.name === '盘点席（自己报的）' && last2[1]?.registered === 'kt-skill-shared', last2);
  ok('查的、看的、写的按先后排在一起；搜的原话不在里面', ['search', 'look', 'write', 'move', 'propose', 'recall'].every((act) => book.lines.some((l) => l.act === act))
    && book.lines.every((l, i) => l.at >= (book.lines[i - 1]?.at ?? 0)) && !JSON.stringify(book.lines).includes('策略组'), book?.lines?.map((l) => l.act));
  const refused = await rpc(memberSess.token, 'knowledge_tree_get', { trail: {} });
  ok('绑在普通成员名下的登记看不到流水', refused.isError && !refused.text.includes('"lines"'), refused.text.slice(0, 160));

  console.log('三、技能「应答怎么看」逐条实测');
  // 1) 409：旧 version 写回 409 且带当前内容，读出新 version 再写成功
  const conflict = await call('POST', '/api/mcp-rest/tools/knowledge_tree_write', {
    knowledge_id: 2,
    version: 1,
    definition: '过期版本覆盖尝试',
    why: '测试 409 冲突',
    request_id: 'skill-ex-409-stale',
  }, { authorization: `Bearer ${bareSess.token}` });
  const curVer = conflict.json?.current?.version;
  const retry = await call('POST', '/api/mcp-rest/tools/knowledge_tree_write', {
    knowledge_id: 2,
    version: curVer,
    definition: '合并最新内容后的解释',
    why: '按 409 最新版本合并再写',
    request_id: 'skill-ex-409-retry',
  }, { authorization: `Bearer ${bareSess.token}` });
  ok('409：旧 version 被拒并返回 current 与新 version，用新 version 再写成功', conflict.status === 409 && curVer === 2 && typeof conflict.json?.current?.definition === 'string' && retry.status === 200 && retry.json?.version === 3, [conflict.status, conflict.json, retry.status, retry.json]);

  // 2) 已有同名：写重名名词回 409 并给那一条的编号
  const dup = await call('POST', '/api/mcp-rest/tools/knowledge_tree_write', {
    domain_id: 2,
    term: '名词',
    definition: '再写一次同名',
    why: '测试已有同名提示',
    request_id: 'skill-ex-dup',
  }, { authorization: `Bearer ${bareSess.token}` });
  ok('已有同名：回 409 且给出已有词条编号（existing.knowledge_id）', dup.status === 409 && Number.isInteger(dup.json?.existing?.knowledge_id) && String(dup.json?.error ?? '').includes(`#${dup.json.existing.knowledge_id}`), [dup.status, dup.text.slice(0, 180)]);

  // 3) 锁着：管理员锁住词条 #2 后，MCP 修改被拒
  const lockRes = await call('POST', '/api/knowledge-tree/knowledge/2/lock', { locked: true }, AT);
  const lockedWrite = await rpc(bareSess.token, 'knowledge_tree_write', {
    knowledge_id: 2,
    version: 3,
    definition: '尝试改锁住的词条',
    why: '测试锁定拒绝',
    request_id: 'skill-ex-locked',
  });
  ok('锁着：锁定的词条 MCP 不可改并说明已锁定', lockRes.status === 200 && lockedWrite.isError && lockedWrite.text.includes('锁'), lockedWrite.text.slice(0, 140));

  // 4) 待审没同意会写原因
  const rejRes = await call('POST', `/api/knowledge-tree/proposals/${proposedId}/reject`, { reason: '与现有策略管理重复，直接挂在下面即可' }, AT);
  const afterRej = await rpc(bareSess.token, 'knowledge_tree_propose_branch', { proposal_id: proposedId });
  ok('待审被拒后查 proposal_id 返回 rejected 和具体原因', rejRes.status === 200 && !afterRej.isError && afterRej.payload?.status === 'rejected' && String(afterRej.payload?.reject_reason ?? '').includes('重复'), afterRej.text.slice(0, 180));

  // 5) 提请的应答里说很像：撤回，只写那条的编号重提，同意了整条挪过去
  const say = (name, args) => rpc(bareSess.token, name, args);
  const known = (await say('knowledge_tree_write', { domain_id: 1, term: '放量条件', definition: '至少连续三天都达标才放量。', why: '测试很像', request_id: 'skill-ex-near' })).payload;
  const first = (await say('knowledge_tree_propose_branch', { parent_id: 0, name: '放量口径', meta_domain_id: 'meta-evidence', initial_knowledge: [{ term: '放量门槛', definition: '至少连续三周都达标才放量。' }], why: '单独一枝', request_id: 'skill-ex-copy' })).payload;
  ok('抄了一条很像的：应答的 similar 写着像哪条，amounts 写着数量差在哪', first?.similar?.[0]?.knowledge_id === known?.knowledge_id && first.similar[0].amounts.join() === '「三天」→「三周」', first);
  const undone = (await say('knowledge_tree_propose_branch', { proposal_id: first?.proposal_id, withdraw: true })).payload;
  const again = (await say('knowledge_tree_propose_branch', { parent_id: 0, name: '放量口径', meta_domain_id: 'meta-evidence', initial_knowledge: [{ knowledge_id: known?.knowledge_id }], why: '单独一枝', request_id: 'skill-ex-move' })).payload;
  const still = (await say('knowledge_tree_get', { knowledge_id: known?.knowledge_id })).payload;
  const agreed = await call('POST', `/api/knowledge-tree/proposals/${again?.proposal_id}/approve`, {}, AT);
  const moved = (await say('knowledge_tree_get', { knowledge_id: known?.knowledge_id })).payload;
  ok('撤回以后只写编号重提：同意之前原地不动，同意了整条挪过去，编号没变', undone?.status === 'withdrawn' && again?.status === 'pending' && !again.similar && still?.domain_id === 1 && agreed.status === 200
    && moved?.domain_id === agreed.json?.domain?.id && moved?.path?.join('/') === '放量口径/放量条件' && moved?.version === 2, [undone, again, agreed.text.slice(0, 200), moved]);
} catch (e) {
  fail++;
  console.log(`  ✗ 没跑完：${e?.message ?? e}`);
} finally {
  child.kill('SIGTERM');
  await sleep(300);
  rmSync(data, { recursive: true, force: true });
}
console.log(`skill-knowledge-tree-examples-test: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
