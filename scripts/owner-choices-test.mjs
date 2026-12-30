#!/usr/bin/env node
// ci-suite: identity
/**
 * 属主在市场里的每一次选择自动进经验库（第 1 片：自动留底）全链路 + 安全对抗组测试。
 * 覆盖：
 *   一、三处实时留底：
 *       1) 会话页选择题（DSH / Claude Code / Codex / Antigravity 走同一条路）：收下（taken）和排队（queued）都记，
 *          节点拒收 / 超时 / 502 不记，双击/重放只有一条，动手前 permit（option）不记；
 *       2) 智能体请他定的事（session_drafts 带 todo）：点回答（推荐/非推荐/只读留档）和点「不用」都记，
 *          节点失败回滚不记，「不用」后撤回（back）同步撤掉 drop 留底且重选可正常记，纯文字草稿（无 todo）不记；
 *       3) 「关注」答复卡（attention_answers）：批准/驳回（含 reason）成功记、失败不记、重放（duplicate）只有一条。
 *   二、历史补录：已有 attention_answers（直接主体 + 历史 odoo: 映射）与未清空 todo 的已结 session_drafts 幂等补录；
 *       admin-token / cli / anonymous / pending / 非 2xx 不补；重启二次补录零重复。
 *   三、遮密钥与留底失败隔离：sk- / Bearer / 密码键值对在写入前被遮为［遮住了］；owner_choices 写入报错不阻断答题。
 *   四、查询与下一片接口：稳定编号、新在前、按名字搜（q）、按会话筛（session）、按谁问的（asker）和哪类事（category）查、游标分页、单条详情。
 *   五、安全对抗组：匿名 401、本机命令行 401、管理口令 403、智能体 MCP 令牌 403、伪造 Bearer 403、跨站 403、
 *       别的人（含另一管理员）列不到且读单条 404（与不存在一致）、停用账号 401、非法查询参数 400。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign as edSign } from 'node:crypto';
import { once } from 'node:events';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { SESSIONS } from './identity-fake-provider.mjs';
import { fakeDshNode } from './lib/fake-dsh-node.mjs';
import { ADMIN, LOCAL, nodeMarket } from './lib/node-market.mjs';
import { startWithEnvironmentRetry } from './lib/self-probe-env.mjs';

const OWNER = SESSIONS.admin;
const ALPHA = SESSIONS.alpha;
const BETA = SESSIONS.beta;
const ZONE = 'Asia/Shanghai';
const DSH_SID = 'session-11223344-5566-7788-9900-aabbccddeeff';
const CC_SID = 'claude-code:synth-cc-1';
const CODEX_SID = 'codex:synth-codex-1';
const AGY_SID = 'antigravity:synth-agy-1';
const MUTE_SID = 'claude-code:synth-mute-1';
const SCOPE = ['session.list', 'session.read', 'session.prompt', 'session.stop'];
const VOICE = ['session.owner-voice'];

let pass = 0, fail = 0;
async function check(name, fn) {
  try {
    await fn();
    pass++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    fail++;
    console.error(`  ✗ ${name}\n    ${e?.stack ?? e}`);
  }
}

const one = fakeDshNode('one', [SCOPE, VOICE], {
  '/__dsh_a2a/user/sessions': ({ node }) => [200, { sessions: node.list ?? [] }],
  '/__dsh_a2a/user/session/prompt': ({ node, body }) => {
    if (node.breaks) return [500, { ok: false, code: 'deliver-failed', error: 'synthetic node fail' }];
    return [200, { ok: true, id: body.id, ...(body.speaker ? { speaker: body.speaker } : {}), delivered: 'steered', ...(body.mode === 'trigger' ? { woken: true } : {}), request_id: body.request_id }];
  },
  '/__dsh_a2a/user/session/answer': ({ node, body, by }) => {
    if (by !== 1 || body.speaker?.kind !== 'owner') return [403, { ok: false, code: 'owner-voice-required', error: 'synthetic refusal' }];
    return node.took ?? [200, { ok: true, id: body.id, key: body.key, taken: true, speaker: body.speaker, request_id: body.request_id }];
  },
});
one.version = '0.8.44';
one.server.listen(0, '127.0.0.1');
await once(one.server, 'listening');
const oneUrl = 'http://127.0.0.1:' + one.server.address().port;

const market = nodeMarket('owner-choices', () => [['peer_01', oneUrl, 'active', one]]);
const srv = await startWithEnvironmentRetry(() => market.start('main', 'on', { MCP_GATEWAY: 'on' }), { label: 'owner-choices-test' });
const ownerOpts = { viewer: OWNER };
const alphaOpts = { viewer: ALPHA };
const betaOpts = { viewer: BETA };

try {
  // 配对 peer_01 的 sessions 与 voice 委托
  const pair = async (use) => {
    const started = await srv.call('POST', '/api/node-sessions/pair', { ...ownerOpts, body: { action: 'start', node: 'peer_01', use } });
    assert.equal(started.status, 200, started.text);
    const polled = await srv.call('POST', '/api/node-sessions/pair', { ...ownerOpts, body: { action: 'poll', node: 'peer_01', use, handle: started.json.handle } });
    assert.equal(polled.status, 200, polled.text);
    assert.equal(polled.json.state, 'approved', polled.text);
  };
  await pair('sessions');
  await pair('voice');

  const CHOICES = '/api/knowledge/choices';
  const getChoices = (qs = '', opts = ownerOpts) => srv.call('GET', CHOICES + (qs ? '?' + qs : ''), opts);
  const getChoice = (id, opts = ownerOpts) => srv.call('GET', `${CHOICES}/${encodeURIComponent(id)}`, opts);

  // 造一个登记过的智能体令牌（给草稿 todo 和对抗组用）
  const localAdmin = { ...LOCAL, 'x-admin-token': ADMIN };
  const madeAgent = await srv.call('POST', '/api/mcp/sessions', { body: { name: 'synthetic-planner', responsibility: 'system', display_name: '排班助手' }, headers: localAdmin });
  assert.equal(madeAgent.status, 201, madeAgent.text);
  const agentToken = madeAgent.json.token;
  const agentCall = (tool, args = {}) => srv.call('POST', `/api/mcp-rest/tools/${tool}`, { body: args, headers: { origin: null, 'sec-fetch-site': null, authorization: 'Bearer ' + agentToken } });

  const SECRET_TOKEN = 'sk-synthetic1234567890abcdef1234';
  const SECRET_PW = 'password=SyntheticSecret987654';

  // 设置节点会话列表，包含 DSH / Claude Code / Codex / Antigravity 四家选择题
  one.list = [
    {
      id: DSH_SID, name: '合成部署会话', harness: 'dsh', state: 'stopped', why: 'dialog', can: ['read', 'say', 'stop'],
      waiting: [{
        what: '选发布策略', key: 'q-dsh-1', since: Date.now() - 5000,
        questions: [
          {
            id: 'q1', header: '发布窗口', question: `何时切流？附检查 ${SECRET_TOKEN}`,
            options: [
              { label: '立即灰度 (Recommended)', description: '先放 10% 观察' },
              { label: '今晚十点全量', description: '低峰切换' },
            ],
          },
          {
            id: 'q2', header: '日志级别', question: '这次要不要改日志级别？',
            options: [
              { label: '保持默认 (Recommended)' },
              { label: '开调试日志' },
            ],
          },
        ],
      }],
    },
    {
      id: CC_SID, name: '代码评审窗口', harness: 'claude-code', state: 'stopped', why: 'dialog', can: ['read', 'say'],
      machine: { id: 'm-1', name: '合成机' },
      waiting: [{
        what: '选测试范围', key: 'q-cc-1', since: Date.now() - 4000,
        questions: [{
          id: 'q1', question: '本次跑哪组回归？',
          options: [{ label: '只跑单测（推荐）' }, { label: '全量回归' }],
        }],
      }],
    },
    {
      id: CODEX_SID, name: '脚本整理窗口', harness: 'codex', state: 'working', can: ['read', 'say'],
      machine: { id: 'm-1', name: '合成机' },
      waiting: [{
        what: '选导出格式', key: 'q-codex-1', since: Date.now() - 3000,
        questions: [{
          id: 'q1', question: '输出什么格式？',
          options: [{ label: 'JSON (Recommended)' }, { label: 'CSV' }],
        }],
      }],
    },
    {
      id: AGY_SID, name: '新引擎窗口', harness: 'antigravity', state: 'stopped', why: 'dialog', can: ['read', 'say'],
      machine: { id: 'm-1', name: '合成机' },
      waiting: [{
        what: '选目录', key: 'q-agy-1', since: Date.now() - 2000,
        questions: [{
          id: 'q1', question: '文档放哪？',
          options: [{ label: '放 docs 目录 (推荐)' }, { label: '放根目录' }],
        }],
      }],
    },
    {
      id: MUTE_SID, name: '只读观察窗', harness: 'claude-code', state: 'idle', can: ['read'],
      machine: { id: 'm-1', name: '合成机' },
    },
  ];

  await check('1a. 会话页选择题（DSH / Claude Code / Codex 排队 / Antigravity）办成自动留底，遮密钥、算推荐一致、去重，失败与 permit 不记', async () => {
    // 先拉一次清单（与浏览器一致），缓存真题与会话名
    const listed = await srv.call('GET', '/api/node-sessions?node=peer_01', ownerOpts);
    assert.equal(listed.status, 200, listed.text);

    const answerPermit = (body) => srv.call('POST', '/api/node-sessions/permits', { ...ownerOpts, body: { node: 'peer_01', own: true, time_zone: ZONE, ...body } });

    // DSH：q1 选推荐项 + q2 跳过（让它自己定）+ 重放两次只留各 1 条
    const r1 = await answerPermit({ session: DSH_SID, key: 'q-dsh-1', request_id: 'req-dsh-1', answers: [{ id: 'q1', selected: ['立即灰度 (Recommended)'] }, { id: 'q2', selected: [] }] });
    assert.equal(r1.status, 200, r1.text);
    const r1Dup = await answerPermit({ session: DSH_SID, key: 'q-dsh-1', request_id: 'req-dsh-1-replay', answers: [{ id: 'q1', selected: ['立即灰度 (Recommended)'] }, { id: 'q2', selected: [] }] });
    assert.equal(r1Dup.status, 200, r1Dup.text);

    // Claude Code：选非推荐项
    const r2 = await answerPermit({ session: CC_SID, key: 'q-cc-1', request_id: 'req-cc-1', answers: [{ id: 'q1', selected: ['全量回归'] }] });
    assert.equal(r2.status, 200, r2.text);

    // Codex：正忙排队（taken: false, delivered: 'queued'）+ 自己写一段含密钥的话（followed_recommended 应为 null）
    one.took = [200, { ok: true, taken: false, delivered: 'queued', until: 'turn' }];
    const r3 = await answerPermit({ session: CODEX_SID, key: 'q-codex-1', request_id: 'req-codex-1', answers: [{ id: 'q1', selected: [], custom: `按模板导出，凭据 ${SECRET_PW}` }] });
    assert.equal(r3.status, 200, r3.text);
    one.took = undefined;

    // Antigravity：走同一条路无需改代码
    const r4 = await answerPermit({ session: AGY_SID, key: 'q-agy-1', request_id: 'req-agy-1', answers: [{ id: 'q1', selected: ['放 docs 目录 (推荐)'] }] });
    assert.equal(r4.status, 200, r4.text);

    // 节点拒收（409 gone）和 502 不合规应答：绝对不记
    one.took = [409, { ok: false, code: 'gone', error: 'already answered' }];
    assert.equal((await answerPermit({ session: DSH_SID, key: 'q-fail-1', request_id: 'req-f-1', answers: [{ id: 'q1', selected: ['A'] }] })).status, 409);
    one.took = [200, { ok: true, taken: false }];
    assert.equal((await answerPermit({ session: DSH_SID, key: 'q-fail-2', request_id: 'req-f-2', answers: [{ id: 'q1', selected: ['A'] }] })).status, 502);
    one.took = undefined;

    // 动手前 permit（option，不是选择题）：不记
    assert.equal((await answerPermit({ session: CC_SID, key: 'permit-step-1', option: 'allow_once', request_id: 'req-p-1' })).status, 200);

    const got = await getChoices('source=session-question');
    assert.equal(got.status, 200, got.text);
    assert.equal(got.json.items.length, 5, `应只有 5 条（含跳过 1 条，重放合并+失败不记+permit不记），实际：${got.text}`);
    assert(!got.text.includes(SECRET_TOKEN) && !got.text.includes('SyntheticSecret987654'), '密钥原文绝不能落库或返回');

    const dshItem = got.json.items.find((x) => x.session === DSH_SID && x.action === 'pick');
    assert(dshItem, got.text);
    assert.equal(dshItem.session_name, '合成部署会话');
    assert.equal(dshItem.harness, 'dsh');
    assert.equal(dshItem.recommended, '立即灰度');
    assert.deepEqual(dshItem.selected, ['立即灰度']);
    assert.equal(dshItem.followed_recommended, true);
    assert(dshItem.question.includes('［遮住了］'), dshItem.question);
    assert.equal(dshItem.options.length, 2);

    const skipItem = got.json.items.find((x) => x.session === DSH_SID && x.action === 'skip');
    assert(skipItem, '跳过题应留底');
    assert.equal(skipItem.recommended, '保持默认');
    assert.equal(skipItem.followed_recommended, null, '跳过不代表反对推荐，followed_recommended 必须为 null');

    const bySession = new Map(got.json.items.map((x) => [x.session, x]));
    const ccItem = bySession.get(CC_SID);
    assert.equal(ccItem.recommended, '只跑单测');
    assert.deepEqual(ccItem.selected, ['全量回归']);
    assert.equal(ccItem.followed_recommended, false);

    const codexItem = bySession.get(CODEX_SID);
    assert.equal(codexItem.action, 'custom');
    assert.equal(codexItem.followed_recommended, null, '自己写了一句，机器判不出是否同推荐，followed_recommended 必须为 null');
    assert(codexItem.custom.includes('［遮住了］'), codexItem.custom);

    const agyItem = bySession.get(AGY_SID);
    assert.equal(agyItem.harness, 'antigravity');
    assert.equal(agyItem.harness_label, 'Antigravity');
    assert.equal(agyItem.followed_recommended, true);
  });

  await check('1b. 智能体请他定的事（session_drafts 带 todo）：点推荐/非推荐/只读留档/不用+撤回重选；节点失败和纯草稿不记', async () => {
    const putTodo = async (over) => {
      const r = await agentCall('session_draft_put', { node: 'peer_01', session: DSH_SID, advice: '优先按第一项处理', ...over });
      assert.equal(r.status, 200, r.text);
      return r.json.id;
    };
    const pickDraft = (id, answer) => srv.call('POST', '/api/node-sessions/drafts', { ...ownerOpts, body: { id, action: 'pick', answer, request_id: 'pick-' + id, own: true, time_zone: ZONE } });
    const decideDraft = (id, action) => srv.call('POST', '/api/node-sessions/drafts', { ...ownerOpts, body: { id, action } });

    // ① 点第 0 项（推荐项）成功
    const t1 = await putTodo({ title: '是否合并清理脚本', why: '避免重复跑批', answers: [{ label: '合并', text: '合并为一个脚本' }, { label: '暂缓', text: '下周再看' }] });
    assert.equal((await pickDraft(t1, 0)).status, 200);

    // ② 节点失败回滚：不记
    const t2 = await putTodo({ title: '节点宕机时不该留底', answers: [{ label: '执行' }, { label: '跳过' }] });
    one.breaks = true;
    assert.equal((await pickDraft(t2, 0)).status, 500);
    one.breaks = false;

    // ③ 点「不用」-> 记为 drop；再点「撤回」-> 撤掉 drop；再点第 1 项（非推荐）-> 记为 pick 且 followed_recommended=false
    assert.equal((await decideDraft(t2, 'drop')).status, 200);
    const afterDrop = await getChoices('source=draft-todo');
    assert.equal(afterDrop.json.items.filter((x) => x.question === '节点宕机时不该留底' && x.action === 'drop').length, 1);
    assert.equal((await decideDraft(t2, 'back')).status, 200);
    const afterBack = await getChoices('source=draft-todo');
    assert.equal(afterBack.json.items.filter((x) => x.question === '节点宕机时不该留底').length, 0, '撤回不用后应同步撤掉未落定的 drop 留底');
    assert.equal((await pickDraft(t2, 1)).status, 200);

    // ④ 真正点「不用」且不撤回
    const t3 = await putTodo({ title: '顺手清理旧缓存', answers: [{ label: '清理' }, { label: '保留' }] });
    assert.equal((await decideDraft(t3, 'drop')).status, 200);

    // ⑤ 只读会话的 todo 点回答（delivered: 'kept'）：算办成，照记
    const t4 = await putTodo({ session: MUTE_SID, title: '只读会话确认口径', answers: [{ label: '按旧口径' }, { label: '按新口径' }] });
    const rMute = await pickDraft(t4, 0);
    assert.equal(rMute.status, 200, rMute.text);
    assert.equal(rMute.json.delivered, 'kept');

    // ⑥ 纯文字草稿（不带 todo）发出和不用：不进「我的选择」
    const plain1 = await agentCall('session_draft_put', { node: 'peer_01', session: DSH_SID, text: '纯草稿不进选择库' });
    assert.equal(plain1.status, 200, plain1.text);
    assert.equal((await decideDraft(plain1.json.id, 'drop')).status, 200);

    const got = await getChoices('source=draft-todo');
    assert.equal(got.status, 200);
    assert.equal(got.json.items.length, 4, got.text);
    const byQ = new Map(got.json.items.map((x) => [x.question, x]));
    assert.equal(byQ.get('是否合并清理脚本').followed_recommended, true);
    assert.equal(byQ.get('是否合并清理脚本').asker, '排班助手');
    assert.equal(byQ.get('是否合并清理脚本').advice, '优先按第一项处理');
    assert.equal(byQ.get('节点宕机时不该留底').action, 'pick');
    assert.deepEqual(byQ.get('节点宕机时不该留底').selected, ['跳过']);
    assert.equal(byQ.get('节点宕机时不该留底').followed_recommended, false);
    assert.equal(byQ.get('顺手清理旧缓存').action, 'drop');
    assert.equal(byQ.get('顺手清理旧缓存').followed_recommended, null, '点不用不代表反对推荐，followed_recommended 必须为 null');
    assert.equal(byQ.get('只读会话确认口径').followed_recommended, true);
  });

  await check('1c. 「关注」答复卡（attention_answers）：批准/驳回办成自动留底、失败不记、重放只有一条、理由遮密钥', async () => {
    // 用管理面先造两条待审变更请求（change-requests）
    const mkCr = (slug) => Number(srv.db.prepare(`
      INSERT INTO change_requests (kind, slug, op, status, requested_by, reason, created_at)
      VALUES ('skill', ?, 'delete', 'pending', 'mcp:synthetic-planner', '合成测试申请', ?)
    `).run(slug, new Date().toISOString()).lastInsertRowid);
    const cr1 = mkCr('synth-skill-1');
    const cr2 = mkCr('synth-skill-2');

    // 先试一条缺理由的驳回（400）：绝对不记
    const badRej = await srv.call('POST', '/api/attention/answer', {
      ...ownerOpts,
      body: { source: 'change-requests', source_id: String(cr1), answer: 'reject', input: {} },
    });
    assert.equal(badRej.status, 400, badRej.text);

    // 正常驳回（含密钥在理由里）+ 重放同一次答复
    const okRej = await srv.call('POST', '/api/attention/answer', {
      ...ownerOpts,
      body: { source: 'change-requests', source_id: String(cr1), answer: 'reject', input: { reason: `先保留，勿带 ${SECRET_TOKEN}` } },
    });
    assert.equal(okRej.status, 200, okRej.text);
    const dupRej = await srv.call('POST', '/api/attention/answer', {
      ...ownerOpts,
      body: { source: 'change-requests', source_id: String(cr1), answer: 'reject', input: { reason: `先保留，勿带 ${SECRET_TOKEN}` } },
    });
    assert.equal(dupRej.status, 200, dupRej.text);
    assert.equal(dupRej.json.duplicate, true);

    // 正常批准第二条（change-requests delete 无真实 skill 也可以先换成 mcp-access 申请来测批准）
    const reqId = Number(srv.db.prepare(`
      INSERT INTO mcp_access_requests (session_id, tools, reason, status, created_at)
      VALUES (?, '["design_standard"]', '合成申请权限', 'pending', ?)
    `).run(madeAgent.json.id, new Date().toISOString()).lastInsertRowid);
    const okApp = await srv.call('POST', '/api/attention/answer', {
      ...ownerOpts,
      body: { source: 'mcp-access', source_id: String(reqId), answer: 'approve', input: { note: '先批只读' } },
    });
    assert.equal(okApp.status, 200, okApp.text);
    assert(cr2 > 0);

    const got = await getChoices('source=attention');
    assert.equal(got.status, 200);
    assert.equal(got.json.items.length, 2, got.text);
    assert(!got.text.includes(SECRET_TOKEN), '关注答复理由里的密钥应被遮住');
    const crItem = got.json.items.find((x) => x.category === 'change-requests');
    assert(crItem, got.text);
    assert.deepEqual(crItem.selected, ['驳回']);
    assert(crItem.custom.includes('［遮住了］'), crItem.custom);
    assert(crItem.options.some((o) => o.label === '批准') && crItem.options.some((o) => o.label === '驳回'));
    const mcpItem = got.json.items.find((x) => x.category === 'mcp-access');
    assert(mcpItem, got.text);
    assert.deepEqual(mcpItem.selected, ['批准']);
    assert.equal(mcpItem.custom, '先批只读');
    assert.equal(mcpItem.detail, '要的工具：design_standard\n理由：合成申请权限', '标题只写了几个工具，批的是哪些、拿去干什么记在明细里');
    assert(mcpItem.question.endsWith(' 申请用市场的 1 个工具（只读）'), mcpItem.question);
  });

  await check('1d. 对抗：助理经代办委托（delegated-asks via=assistant）替本人答席位提问，零新增；本人亲手答同类一次，有一条', async () => {
    // 准备两台合成宿主（H1 助理所在队，H2 提问方另一队）+ 席位令牌 + 属主签发 ask:answer 代办委托
    const mkHost = (name) => {
      const { privateKey, publicKey } = generateKeyPairSync('ed25519');
      const pk = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
      const full = 'sha256:' + createHash('sha256').update(Buffer.from(pk, 'base64')).digest('hex');
      return { name, key: privateKey, pk, full, id: full.slice(7, 15), root: `https://${name}.example.test`, team: `${name}/canvas/main` };
    };
    const H1 = mkHost('choice-ast-one'), H2 = mkHost('choice-ast-two');
    const nowIso = new Date().toISOString();
    for (const [h, seatId] of [[H1, 'seat-ast1'], [H2, 'seat-ask2']]) {
      srv.db.prepare("INSERT INTO a2a_peers (id, root_url, zone, public_key, key_fingerprint, status, registered_by, registered_at, updated_at) VALUES (?, ?, ?, ?, ?, 'active', 'test', ?, ?)")
        .run(`peer_${h.id}`, h.root, h.name, h.pk, h.full, nowIso, nowIso);
      srv.db.prepare('INSERT INTO a2a_roster_nodes (host, peer_root, key_fingerprint, peer_zone, reported_at, received_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(h.id, h.root, h.full, h.name, nowIso, nowIso);
      srv.db.prepare("INSERT INTO a2a_roster_node_seats (peer_root, key_fingerprint, host, team, seat, seat_id, name, role, first_seen_at) VALUES (?, ?, ?, ?, ?, ?, '合成助理席', 'assistant', ?)")
        .run(h.root, h.full, h.id, h.team, `${h.name}/00000001`, seatId, nowIso);
    }
    // 分配 H1/seat-ast1 为属主（user:root-admin）的助理并签发 ask:answer 代办委托
    srv.db.prepare("INSERT INTO seat_assignments (host, team, seat, seat_id, principal_id, assigned_by, assigned_at, assistant, peer_root, key_fingerprint) VALUES (?, ?, ?, ?, 'user:root-admin', 'cli', ?, 1, ?, ?)")
      .run(H1.id, H1.team, `${H1.name}/00000001`, 'seat-ast1', Date.now(), H1.root, H1.full);
    const del = await srv.call('POST', '/api/person/delegations', {
      ...ownerOpts,
      body: { seat: { host: H1.id, team: H1.team, seat: `${H1.name}/00000001`, seat_id: 'seat-ast1' }, scopes: ['ask:answer'], expires_in_days: 7 },
    });
    assert.equal(del.status, 201, del.text);

    // 换取助理席位令牌
    const tb = { v: 1, root: H1.root, host: H1.id, seat_id: 'seat-ast1', ts: Date.now(), nonce: 'astnonce00000001', aud: srv.base };
    const sig = edSign(undefined, Buffer.from(JSON.stringify(['wm-seat-token/1', tb.root, tb.host, tb.seat_id, tb.ts, tb.nonce, tb.aud])), H1.key).toString('base64');
    const tokRes = await srv.call('POST', '/api/a2a/seat-token', { body: { ...tb, sig }, headers: { origin: null, 'sec-fetch-site': null } });
    assert.equal(tokRes.status, 200, tokRes.text);
    const astToken = tokRes.json.token;
    assert(astToken, tokRes.text);

    // 种两条归属 user:root-admin 的事项 + H2 团队提问（一条给助理替答，一条给本人亲手答）
    const seedAsk = (tag, questionText) => {
      const evId = `wbe-${createHash('sha256').update(tag).digest('hex').slice(0, 16)}`;
      const itemId = `wi_${evId}`;
      srv.db.prepare("INSERT INTO workbench_events (event_id, source, workbench, item, context_id, submitter_kind, submitter, data_sha256, dispatch, routed, created_at) VALUES (?, 'task-center', 'task-center', ?, ?, 'human', 'human:root-admin', ?, 1, 'target', ?)")
        .run(evId, `task:${tag}`, `ctx-${tag}`, createHash('sha256').update(tag).digest('hex'), nowIso);
      const deliveryId = Number(srv.db.prepare("INSERT INTO workbench_event_deliveries (event_id, target_team, target_url, caller_session, status, sent_at, decision, decision_reason, decided_by, decided_at) VALUES (?, ?, ?, 'caller-synth', 'sent', ?, 'ask', ?, 'receiver-seat', ?)")
        .run(evId, H2.team, H2.root, nowIso, questionText, nowIso).lastInsertRowid);
      const askLogId = Number(srv.db.prepare("INSERT INTO workbench_event_log (event_id, delivery_id, actor, action, detail) VALUES (?, ?, 'receiver:team-two', 'decision:ask', ?)")
        .run(evId, deliveryId, JSON.stringify({ question: { text: questionText, options: ['方案一', '方案二'] } })).lastInsertRowid);
      srv.db.prepare("INSERT INTO work_items (id, source_kind, source_ref, title, target_team, state, creator_principal, created_by, open_asks, context, created_at, updated_at) VALUES (?, 'task-center', ?, ?, ?, 'draft', 'user:root-admin', 'human:root-admin', ?, '{}', ?, ?)")
        .run(itemId, evId, `席位提问事项-${tag}`, H2.team, JSON.stringify([{ id: String(askLogId), source: 'workbench-events', question: questionText }]), nowIso, nowIso);
      srv.db.prepare("INSERT INTO work_item_log (item_id, fact, fact_source, fact_id, from_state, to_state, actor, detail, rejected) VALUES (?, 'dispatch', 'workbench-events', ?, 'draft', 'progress', 'market', '{}', '')")
        .run(itemId, `disp-${tag}`);
      srv.db.prepare("UPDATE work_items SET state = 'progress' WHERE id = ?").run(itemId);
      srv.db.prepare("INSERT INTO work_item_log (item_id, fact, fact_source, fact_id, from_state, to_state, actor, detail, rejected) VALUES (?, 'ask', 'workbench-events', ?, 'progress', 'waiting', 'receiver:team-two', ?, '')")
        .run(itemId, String(askLogId), JSON.stringify({ question: questionText }));
      srv.db.prepare("UPDATE work_items SET state = 'waiting' WHERE id = ?").run(itemId);
      return { itemId, deliveryId, askLogId };
    };

    const askAssistant = seedAsk('ast1', '助理替答的席位提问：选哪套环境？');
    const askHuman = seedAsk('hum1', '本人亲手答的席位提问：选哪套方案？');

    const before = await getChoices('limit=100');
    assert.equal(before.status, 200);
    const beforeCount = before.json.all_count;

    // 1) 助理经真实 MCP ask_answer（走 delegated-asks.ts:103 -> answerItemAsk(..., 'assistant')）替本人答
    const rpcRes = await srv.call('POST', '/mcp', {
      headers: { origin: null, 'sec-fetch-site': null, authorization: 'Bearer ' + astToken },
      body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ask_answer', arguments: { item_id: askAssistant.itemId, ask_id: askAssistant.askLogId, answer: '方案一' } } },
    });
    assert.equal(rpcRes.status, 200, rpcRes.text);
    assert.notEqual(rpcRes.json?.result?.isError, true, rpcRes.text);

    // 确认事项日志确实记了 via: 'assistant'，而「我的选择」零新增！
    const astLog = srv.db.prepare("SELECT detail FROM work_item_log WHERE item_id = ? AND fact = 'answer' AND rejected = ''").get(askAssistant.itemId);
    assert(astLog && JSON.parse(astLog.detail).via === 'assistant', '事项日志应带 via=assistant');
    const afterAst = await getChoices('limit=100');
    assert.equal(afterAst.json.all_count, beforeCount, `助理替答不应记入「我的选择」（原 ${beforeCount}，现 ${afterAst.json.all_count}）`);
    assert(!afterAst.text.includes('助理替答的席位提问'), '助理替答的提问绝不能出现在「我的选择」');

    // 2) 本人亲手在页面接口答同类提问一次 -> 必须新增 1 条
    const humRes = await srv.call('POST', `/api/work-items/${askHuman.itemId}/asks/${askHuman.askLogId}/answer`, {
      ...ownerOpts,
      body: { answer: '方案二' },
    });
    assert.equal(humRes.status, 200, humRes.text);
    const afterHum = await getChoices('limit=100');
    assert.equal(afterHum.json.all_count, beforeCount + 1, `本人亲手答同类一次应新增 1 条（原 ${beforeCount}，现 ${afterHum.json.all_count}）`);
    const humChoice = afterHum.json.items.find((x) => x.category === 'seat-asks');
    assert(humChoice, afterHum.text);
    assert.equal(humChoice.question, '本人亲手答的席位提问：选哪套方案？');
    assert.deepEqual(humChoice.selected, ['方案二']);
  });

  await check('2. 留底失败不挡他答题：触发器制造写入异常时，会话页答题仍返回 200', async () => {
    srv.db.exec(`CREATE TRIGGER synthetic_choice_fail BEFORE INSERT ON owner_choices BEGIN SELECT RAISE(ABORT, 'synthetic choice db error'); END;`);
    try {
      const r = await srv.call('POST', '/api/node-sessions/permits', {
        ...ownerOpts,
        body: { node: 'peer_01', session: DSH_SID, key: 'q-db-fail-1', request_id: 'req-dbf-1', own: true, time_zone: ZONE, answers: [{ id: 'q1', selected: ['立即灰度 (Recommended)'] }] },
      });
      assert.equal(r.status, 200, r.text);
      assert.equal(r.json.taken, true);
    } finally {
      srv.db.exec('DROP TRIGGER IF EXISTS synthetic_choice_fail;');
    }
  });

  await check('3. 列表、按名字找、按会话筛、按谁问的/哪类事查（下一片留口）、游标分页、单条详情', async () => {
    const all = await getChoices('limit=100');
    assert.equal(all.status, 200);
    assert.equal(all.json.all_count, 12, `5+4+2+1=12 条，实际 ${all.json.all_count}`);
    assert.equal(all.json.items.length, 12);
    // 新的在前
    for (let i = 1; i < all.json.items.length; i++) {
      assert(all.json.items[i - 1].created_at_ms >= all.json.items[i].created_at_ms, '应按时间倒序');
    }
    // 稳定编号
    for (const item of all.json.items) assert.match(item.id, /^ch_[0-9a-f]{24}$/);

    // 按名字找（q）
    const searched = await getChoices('q=' + encodeURIComponent('发布') );
    assert.equal(searched.status, 200);
    assert(searched.json.items.some((x) => x.session === DSH_SID));

    // 按会话筛（session）
    const bySess = await getChoices('session=' + encodeURIComponent(CC_SID));
    assert.equal(bySess.status, 200);
    assert.equal(bySess.json.items.length, 1);
    assert.equal(bySess.json.items[0].session, CC_SID);

    // 下一片查询口：按谁问的（asker，横跨待定事项与关注答复统一落成可读名「排班助手」）和哪类事（category）
    const byAsker = await getChoices('asker=' + encodeURIComponent('排班助手'));
    assert.equal(byAsker.status, 200);
    assert.equal(byAsker.json.items.length, 6);
    const byAskerDraft = await getChoices('asker=' + encodeURIComponent('排班助手') + '&category=draft-todo');
    assert.equal(byAskerDraft.status, 200);
    assert.equal(byAskerDraft.json.items.length, 4);
    const byCat = await getChoices('category=mcp-access');
    assert.equal(byCat.status, 200);
    assert.equal(byCat.json.items.length, 1);

    // 游标翻页不重不漏
    const p1 = await getChoices('limit=4');
    assert.equal(p1.json.items.length, 4);
    assert(p1.json.next_cursor);
    const p2 = await getChoices('limit=4&cursor=' + encodeURIComponent(p1.json.next_cursor));
    assert.equal(p2.json.items.length, 4);
    assert(p2.json.next_cursor);
    const p3 = await getChoices('limit=4&cursor=' + encodeURIComponent(p2.json.next_cursor));
    assert.equal(p3.json.items.length, 4);
    assert.equal(p3.json.next_cursor, null);
    const pageIds = [...p1.json.items, ...p2.json.items, ...p3.json.items].map((x) => x.id);
    assert.equal(new Set(pageIds).size, 12);

    // 单条详情
    const oneId = all.json.items[0].id;
    const detail = await getChoice(oneId);
    assert.equal(detail.status, 200);
    assert.equal(detail.json.choice.id, oneId);
  });

  await check('4. 历史补录：按去重键左连接只查未补行（补完后启动扫描零行），跳过 via=assistant 与分不清的行并在启动日志报数', async () => {
    const ownerPrincipal = srv.db.prepare("SELECT id FROM principals WHERE id = 'user:root-admin'").get();
    assert(ownerPrincipal, 'root-admin 主体应在库中');
    srv.db.prepare("INSERT OR IGNORE INTO principal_identities (provider, external_id, external_key, principal_id) VALUES ('odoo', 'legacy-owner', 'legacy-owner', 'user:root-admin')").run();
    const insAtt = srv.db.prepare("INSERT INTO attention_answers (source, source_id, answer, state, status, body, answered_by, at, title) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
    insAtt.run('change-requests', 'hist-1', 'approve', 'done', 200, '{}', 'user:root-admin', '2026-12-01 08:00:00', `历史审批含密钥 ${SECRET_TOKEN}`);
    insAtt.run('work-items', 'hist-2:1', 'verify', 'done', 200, '{}', 'odoo:legacy-owner', '2026-12-02 09:00:00', '历史验收条目');
    insAtt.run('work-items', 'hist-alpha:1', 'return', 'done', 200, '{}', 'user:alpha', '2026-12-03 10:00:00', '他人历史条目');

    // 历史 seat-asks：一条明确本人答的（work_item_log 无 via）-> 应补；
    const mkHistAsk = (tag, qText, via) => {
      const evId = `wbe-${createHash('sha256').update(tag).digest('hex').slice(0, 16)}`;
      const itemId = `wi_${evId}`;
      const ts = '2026-12-03 11:00:00';
      srv.db.prepare("INSERT INTO workbench_events (event_id, source, workbench, item, context_id, submitter_kind, submitter, data_sha256, dispatch, routed, created_at) VALUES (?, 'task-center', 'task-center', ?, ?, 'human', 'human:root-admin', ?, 1, 'target', ?)")
        .run(evId, `task:${tag}`, `ctx-${tag}`, createHash('sha256').update(tag).digest('hex'), ts);
      const delId = Number(srv.db.prepare("INSERT INTO workbench_event_deliveries (event_id, target_team, target_url, caller_session, status, sent_at, decision, decision_reason, decided_by, decided_at) VALUES (?, 't/a', 'https://t.example.test', 'caller-hist', 'sent', ?, 'ask', ?, 'seat', ?)")
        .run(evId, ts, qText, ts).lastInsertRowid);
      const askId = Number(srv.db.prepare("INSERT INTO workbench_event_log (event_id, delivery_id, actor, action, detail) VALUES (?, ?, 'receiver:hist', 'decision:ask', ?)")
        .run(evId, delId, JSON.stringify({ question: { text: qText, options: ['甲', '乙'] } })).lastInsertRowid);
      srv.db.prepare("INSERT INTO work_items (id, source_kind, source_ref, title, target_team, state, creator_principal, created_by, open_asks, context, created_at, updated_at) VALUES (?, 'task-center', ?, ?, 't/a', 'draft', 'user:root-admin', 'human:root-admin', '[]', '{}', ?, ?)")
        .run(itemId, evId, `历史席位事项-${tag}`, ts, ts);
      srv.db.prepare("INSERT INTO work_item_log (item_id, fact, fact_source, fact_id, from_state, to_state, actor, detail, rejected) VALUES (?, 'dispatch', 'workbench-events', ?, 'draft', 'progress', 'market', '{}', '')")
        .run(itemId, `disp-${tag}`);
      srv.db.prepare("UPDATE work_items SET state = 'progress' WHERE id = ?").run(itemId);
      if (via !== 'missing') {
        const detail = { ask_id: String(askId), answer: '甲', ...(via ? { via } : {}) };
        srv.db.prepare("INSERT INTO work_item_log (item_id, fact, fact_source, fact_id, from_state, to_state, actor, detail, rejected) VALUES (?, 'answer', 'attention', ?, 'progress', 'progress', 'user:root-admin', ?, '')")
          .run(itemId, `fact-${tag}`, JSON.stringify(detail));
      }
      return { key: `${delId}:${askId}`, itemId };
    };
    const histAskHuman = mkHistAsk('hist-ask-human', '历史本人答席位提问', '');

    // 种一条近 3 天内（尚未被 sweep 清空 todo）的历史已结带 todo 的 session_drafts
    const histAt = Date.now() - 3_600_000;
    srv.db.prepare(`
      INSERT INTO session_drafts (id, node, session, text, todo, mcp_session, author, created_at, expires_at, state, changed, own, picked, delivered, closed_at, closed_by)
      VALUES ('draft_000000000000000000000001', 'peer_01', ?, '', ?, ?, '历史助手', ?, ?, 'sent', 0, 1, '方案甲', 1, ?, 'user:root-admin')
    `).run(DSH_SID, JSON.stringify({ title: '历史待定卡片', advice: '建议甲', answers: [{ label: '方案甲', text: '按甲走' }, { label: '方案乙', text: '按乙走' }] }), madeAgent.json.id, histAt - 60_000, histAt + 60_000, histAt);

    // 清理 1d 中助理替答那条在 attention_answers 的残留之前，先测试：只有干净可补行时，二次启动扫描零行
    insAtt.run('seat-asks', histAskHuman.key, 'answer', 'done', 200, JSON.stringify({ item_id: histAskHuman.itemId }), 'user:root-admin', '2026-12-03 12:00:00', '');

    // 同步种下：1) 历史 via=assistant 席位提问（跳过）、2) 缺 work_item_log 分不清的席位提问（跳过）、3) 非个人/口令/未完成行（跳过）
    const histAskAst = mkHistAsk('hist-ask-ast', '历史助理替答席位提问', 'assistant');
    const histAskAmbig = mkHistAsk('hist-ask-ambig', '历史分不清的席位提问', 'missing');
    insAtt.run('seat-asks', histAskAst.key, 'answer', 'done', 200, JSON.stringify({ item_id: histAskAst.itemId }), 'user:root-admin', '2026-12-03 13:00:00', '');
    insAtt.run('seat-asks', histAskAmbig.key, 'answer', 'done', 200, JSON.stringify({ item_id: histAskAmbig.itemId }), 'user:root-admin', '2026-12-03 14:00:00', '');
    insAtt.run('change-requests', 'hist-admin-tok', 'approve', 'done', 200, '{}', 'admin-token', '2026-12-04 10:00:00', '口令答复不补');
    insAtt.run('change-requests', 'hist-cli', 'approve', 'done', 200, '{}', 'cli', '2026-12-04 11:00:00', '命令行答复不补');
    insAtt.run('change-requests', 'hist-pending', 'approve', 'pending', 0, '{}', 'user:root-admin', '2026-12-04 12:00:00', '未完成不补');
    insAtt.run('change-requests', 'hist-409', 'approve', 'done', 409, '{}', 'user:root-admin', '2026-12-04 13:00:00', '非2xx不补');

    const ctxUrl = pathToFileURL(join(process.cwd(), 'server/src/context.ts')).href;
    const runBackfill = () => {
      const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', `
        const { svc } = await import(${JSON.stringify(ctxUrl)});
        const choices = svc('ownerChoices');
        const again = choices.backfillHistory();
        console.log('BACKFILL_SECOND ' + JSON.stringify(again));
        process.exit(0);
      `], { env: { ...process.env, DATA_DIR: srv.data, NODE_ENV: 'test' }, encoding: 'utf8' });
      assert.equal(r.status, 0, `backfill 子进程失败：${r.stderr}\n${r.stdout}`);
      return r.stdout;
    };
    const out1 = runBackfill();
    // 校验启动日志里报了 skipped_delegated / skipped_ambiguous 个数
    const backfillLogs = out1.split('\n').filter((l) => l.includes('"event":"backfill"')).map((l) => JSON.parse(l));
    assert(backfillLogs.length >= 1, `启动日志应输出 backfill 汇总：${out1}`);
    const firstLog = backfillLogs[0];
    assert(firstLog.skipped_delegated >= 2, `应跳过 1d 与历史两处 via=assistant，实际日志：${JSON.stringify(firstLog)}`);
    assert(firstLog.skipped_ambiguous >= 1, `应跳过分不清的行并报数，实际日志：${JSON.stringify(firstLog)}`);
    // 校验二次调用时：已补完的行（4 条有效历史 attention + 1 条 draft）全部被 LEFT JOIN 排除，scanned_drafts 必须为 0，且 attention/drafts 新增为 0
    const secondLine = out1.split('\n').find((l) => l.startsWith('BACKFILL_SECOND '));
    assert(secondLine, out1);
    const secondRes = JSON.parse(secondLine.slice('BACKFILL_SECOND '.length));
    assert.equal(secondRes.attention, 0, `二次补录 attention 应为 0：${secondLine}`);
    assert.equal(secondRes.drafts, 0, `二次补录 drafts 应为 0：${secondLine}`);
    assert.equal(secondRes.scannedDrafts, 0, `已补完的草稿再次启动应扫描 0 行：${secondLine}`);
    assert(secondRes.scannedAttention < firstLog.scanned_attention, `左连接应排除全部已补行（首次 ${firstLog.scanned_attention}，二次 ${secondRes.scannedAttention}）`);

    const ownerRes = await getChoices('limit=100', ownerOpts);
    assert.equal(ownerRes.status, 200, ownerRes.text);
    const qs = ownerRes.json.items.map((x) => x.question);
    assert(qs.some((q) => q.includes('历史审批含密钥') && q.includes('［遮住了］')), qs.join(' | '));
    assert(!ownerRes.text.includes(SECRET_TOKEN));
    assert(qs.includes('历史验收条目'), 'odoo: 历史身份应补给属主');
    assert(qs.includes('历史本人答席位提问'), '确认本人答的历史席位提问应补录');
    assert(qs.includes('历史待定卡片'), '历史已结 todo 草稿应补给属主');
    assert(!qs.includes('历史助理替答席位提问'), 'via=assistant 的历史席位提问必须跳过');
    assert(!qs.includes('历史分不清的席位提问'), '分不清是否助理答的历史席位提问必须跳过');
    assert(!qs.includes('他人历史条目'), '别人的历史不进属主列表');
    assert(!qs.includes('口令答复不补') && !qs.includes('命令行答复不补') && !qs.includes('未完成不补') && !qs.includes('非2xx不补'));
    assert.equal(ownerRes.json.all_count, 16, `原 12 + 补 4 = 16，实际 ${ownerRes.json.all_count}`);

    // alpha 登录看到自己的那条历史，看不到属主的 16 条
    const alphaRes = await getChoices('limit=100', alphaOpts);
    assert.equal(alphaRes.status, 200);
    assert.equal(alphaRes.json.all_count, 1);
    assert.equal(alphaRes.json.items[0].question, '他人历史条目');

    // 验证：若库里没有跳过行（所有 done 2xx 行都已补进 owner_choices），再次启动扫描严格 0 行
    srv.db.prepare("DELETE FROM attention_answers WHERE state = 'pending'").run();
    const cleanDbDir = join(srv.data, '..', 'owner-choices-clean-rescan-' + process.pid);
    const { mkdirSync, rmSync } = await import('node:fs');
    rmSync(cleanDbDir, { recursive: true, force: true });
    mkdirSync(cleanDbDir, { recursive: true });
    try {
      const rClean = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', `
        const { db } = await import(${JSON.stringify(pathToFileURL(join(process.cwd(), 'server/src/db.ts')).href)});
        db.prepare("INSERT INTO principals (id, id_key, kind, display_name, status) VALUES ('user:clean-owner', 'user:clean-owner', 'person', '清洁属主', 'active')").run();
        db.prepare("INSERT INTO attention_answers (source, source_id, answer, state, status, body, answered_by, at, title) VALUES ('change-requests', 'clean-1', 'approve', 'done', 200, '{}', 'user:clean-owner', '2026-12-01 08:00:00', '干净历史')").run();
        const { svc } = await import(${JSON.stringify(ctxUrl)});
        const choices = svc('ownerChoices');
        const totalAfterBoot = choices.list('user:clean-owner', { limit: 10 }).all_count;
        const r2 = choices.backfillHistory();
        console.log('CLEAN_RESCAN ' + JSON.stringify({ totalAfterBoot, r2 }));
        process.exit(0);
      `], { env: { ...process.env, DATA_DIR: cleanDbDir, NODE_ENV: 'test' }, encoding: 'utf8' });
      assert.equal(rClean.status, 0, rClean.stderr + rClean.stdout);
      const bootLog = rClean.stdout.split('\n').filter((l) => l.includes('"event":"backfill"')).map((l) => JSON.parse(l));
      assert.equal(bootLog.length, 1, `首次启动补录应打一次日志，二次扫描零行不应再打日志：${rClean.stdout}`);
      assert.equal(bootLog[0].scanned_attention, 1);
      assert.equal(bootLog[0].attention, 1);
      const cleanLine = rClean.stdout.split('\n').find((l) => l.startsWith('CLEAN_RESCAN '));
      assert(cleanLine, rClean.stdout);
      const { totalAfterBoot, r2 } = JSON.parse(cleanLine.slice('CLEAN_RESCAN '.length));
      assert.equal(totalAfterBoot, 1);
      assert.equal(r2.scannedAttention, 0, `补完后再次启动应扫描 0 行：${cleanLine}`);
      assert.equal(r2.scannedDrafts, 0, `补完后再次启动草稿应扫描 0 行：${cleanLine}`);
    } finally {
      rmSync(cleanDbDir, { recursive: true, force: true });
    }
  });

  await check('5. 安全对抗组：匿名/命令行/管理口令/智能体令牌/伪造Bearer/跨站/别人（含其他管理员）/停用账号全拒且零泄露', async () => {
    const ownerList = await getChoices('limit=100');
    assert(ownerList.json.items.length >= 10);
    const ownerChoiceId = ownerList.json.items[0].id;
    const sampleQuestion = ownerList.json.items[0].question;

    // (a) 远程匿名 -> 401
    for (const path of [CHOICES, `${CHOICES}/${ownerChoiceId}`]) {
      const r = await srv.call('GET', path, {});
      assert.equal(r.status, 401, `${path} 匿名应 401，实际 ${r.status}`);
      assert(!r.text.includes(sampleQuestion));
    }

    // (b) 本机命令行（无 cookie）-> 401
    for (const path of [CHOICES, `${CHOICES}/${ownerChoiceId}`]) {
      const r = await srv.cli('GET', path);
      assert.equal(r.status, 401, `${path} 命令行应 401，实际 ${r.status}`);
      assert(!r.text.includes(sampleQuestion));
    }

    // (c) 管理口令（单带 或 连 cookie 一起带）-> 403
    for (const opts of [
      { headers: { 'x-admin-token': ADMIN } },
      { ...ownerOpts, headers: { 'x-admin-token': ADMIN } },
    ]) {
      for (const path of [CHOICES, `${CHOICES}/${ownerChoiceId}`]) {
        const r = await srv.call('GET', path, opts);
        assert.equal(r.status, 403, `${path} 管理口令应 403，实际 ${r.status}`);
        assert(!r.text.includes(sampleQuestion));
      }
    }

    // (d) 智能体 MCP 令牌 / 任意 Bearer 令牌（单带 或 连 cookie 一起带）-> 403
    for (const tok of [agentToken, 'fake-personal-token-123456']) {
      for (const opts of [
        { headers: { authorization: 'Bearer ' + tok } },
        { ...ownerOpts, headers: { authorization: 'Bearer ' + tok } },
      ]) {
        for (const path of [CHOICES, `${CHOICES}/${ownerChoiceId}`]) {
          const r = await srv.call('GET', path, opts);
          assert.equal(r.status, 403, `${path} 令牌应 403，实际 ${r.status}`);
          assert(!r.text.includes(sampleQuestion));
        }
      }
    }

    // (e) 跨站（Sec-Fetch-Site: cross-site 或外站 Origin，哪怕带着属主本人 cookie）-> 403
    for (const headers of [
      { origin: 'https://evil.synthetic.invalid', 'sec-fetch-site': 'cross-site' },
      { origin: 'https://evil.synthetic.invalid', 'sec-fetch-site': 'same-origin' },
      { 'sec-fetch-site': 'cross-site' },
    ]) {
      for (const path of [CHOICES, `${CHOICES}/${ownerChoiceId}`]) {
        const r = await srv.call('GET', path, { ...ownerOpts, headers });
        assert.equal(r.status, 403, `${path} 跨站应 403，实际 ${r.status}`);
        assert(!r.text.includes(sampleQuestion));
      }
    }

    // (f) 别的登录人（普通用户 alpha、另一位管理员 beta）：列表看不到属主任何记录和会话分面；读属主单条 ID 回 404（与不存在一致）
    const revokeBetaOwner = await srv.makeOwner('user:beta');
    try {
      for (const [label, opts] of [['alpha', alphaOpts], ['beta(owner)', betaOpts]]) {
        const list = await getChoices('limit=100', opts);
        assert.equal(list.status, 200, `${label} 读自己列表应 200`);
        assert(!list.text.includes(sampleQuestion), `${label} 不应看到属主题目`);
        assert(!list.text.includes(DSH_SID), `${label} 不应看到属主会话编号`);
        const probeOther = await getChoice(ownerChoiceId, opts);
        const probeMissing = await getChoice('ch_000000000000000000000000', opts);
        assert.equal(probeOther.status, 404, `${label} 读属主单条应 404`);
        assert.deepEqual(probeOther.json, probeMissing.json, '别人的 ID 与不存在的 ID 应答必须完全一致，零存在性泄露');
      }
    } finally {
      await revokeBetaOwner();
    }

    // (g) 停用账号：即使持有原登录 cookie 也 401
    srv.db.prepare("UPDATE principals SET status = 'disabled' WHERE id = 'user:alpha'").run();
    try {
      assert.equal((await getChoices('', alphaOpts)).status, 401);
    } finally {
      srv.db.prepare("UPDATE principals SET status = 'active' WHERE id = 'user:alpha'").run();
    }

    // (h) 非法参数 -> 400
    assert.equal((await getChoices('source=bogus')).status, 400);
    assert.equal((await getChoices('limit=999')).status, 400);
    assert.equal((await getChoices('cursor=bad')).status, 400);
    assert.equal((await getChoices('q=' + encodeURIComponent('字'.repeat(101)))).status, 400);
    assert.equal((await getChoice('not-a-valid-id')).status, 404);
  });

  // 确认启动自检包含 market.knowledge.choices-anonymous-read
  await check('6. 启动安全自检已包含 /api/knowledge/choices 匿名拒绝项', async () => {
    const health = await srv.call('GET', '/api/health', { headers: localAdmin });
    assert.equal(health.status, 200);
    // 启动能通过 self-probe 即代表该行通过；再显式检查日志或探针清单
    const { readFileSync } = await import('node:fs');
    const probeSrc = readFileSync(join(process.cwd(), 'server/src/startup-security-self-probe.ts'), 'utf8');
    assert(probeSrc.includes('market.knowledge.choices-anonymous-read'));
  });
} finally {
  await market.close();
  one.server.close();
}

console.log(`owner-choices-test: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
