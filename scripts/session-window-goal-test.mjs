#!/usr/bin/env node
// ci-suite: identity
/**
 * 窗口会话长期目标（0.8.44 can: goal）服务端与安全对抗组回归（隔离实例 + 真 SQLite + 两个假节点 0.8.44 / 0.8.42）：
 * - 清单透传 can: goal 与窗口 goal 摘要（Codex、Claude Code、Antigravity），没报 goal 的或重号窗口一律不出 goal；
 * - 属主本人亲手发 /goal <内容>、/goal pause、/goal resume、/目标 停：原样一字不差发往节点，delivered: 'command' 正常回传，正文不留市场库与日志；
 * - 对抗组（先红后绿 + 变异）：
 *   1) 智能体（MCP session_say / session_watch_add_rounds / session_draft_put / 无 own / 无 Origin）；
 *   2) 普通员工、匿名、管理口令、本机 CLI、未配个人委托的第二属主；
 *   3) 跨站（外站 Origin / Sec-Fetch-Site: cross-site）；
 *   4) 没报 goal 的窗口（Codex/Claude Code/Pi Web/老节点/重号）以及带图发 /goal——市场自拒且 0 次 prompt 转到节点；
 *   5) 节点拒绝（422 command、409 window、409 browser-asks、403 browser-refused、delivered:'command' kind:'error'、畸形/误把 /goal 当普通 steered 回复）。
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { SESSIONS } from './identity-fake-provider.mjs';
import { fakeDshNode } from './lib/fake-dsh-node.mjs';
import { ADMIN, LOCAL, nodeMarket } from './lib/node-market.mjs';
import { startWithEnvironmentRetry } from './lib/self-probe-env.mjs';

const OWNER = SESSIONS.admin;
const OWNER_B = SESSIONS.beta;
const EMP = SESSIONS.alpha;
const SCOPE = ['session.list', 'session.read', 'session.prompt', 'session.stop'];
const VOICE = ['session.owner-voice'];

const CODEX_GOAL = 'codex:019b67d2-1071-70a6-b254-012345678901';
const CODEX_NO_GOAL = 'codex:019b67d2-1071-70a6-b254-012345678902';
const CC_GOAL = 'claude-code:synthetic-goal-1';
const CC_NO_GOAL = 'claude-code:synthetic-plain-1';
const AGY_GOAL = 'antigravity:synthetic-goal-1';
const PI_NO_GOAL = 'pi-web:019b67d2-1071-70a6-b254-012345678903';
const AMBIG_GOAL = 'claude-code:synthetic-ambig-1';

const MACHINE = { id: 'm-win-1', name: '合成电脑', seenAt: '2026-12-30T01:00:00Z' };
const MACHINE2 = { id: 'm-win-2', name: '合成二号', seenAt: '2026-12-30T01:00:00Z' };

const GOAL_SENTINEL = 'WM_WINDOW_GOAL_SECRET_TEXT_741953';

function makeGoalNode(name, version, rows) {
  let nextPromptReply = null;
  const goals = new Map();
  const seenReq = new Map();
  const list = () => rows.map((r) => (goals.has(r.id) ? { ...r, goal: goals.get(r.id) } : r));
  const node = fakeDshNode(name, [SCOPE, VOICE], {
    '/__dsh_a2a/user/sessions': async () => [200, {
      ok: true, count: rows.length, truncated: false, sessions: list(),
      machine: { id: 'node-' + name, name: '合成节点' + name },
    }],
    '/__dsh_a2a/user/session': async ({ query }) => [200, {
      ok: true, id: query.id, format: 'events', events: [], now: { state: 'idle' },
    }],
    '/__dsh_a2a/user/session/prompt': async ({ body, by }) => {
      if (by !== 1 || body.speaker?.kind !== 'owner') {
        return [403, { ok: false, code: 'owner-voice-required', error: 'owner voice required' }];
      }
      if (!/^[\w-]{32,64}$/.test(body.browser?.id ?? '') || !body.browser?.name) {
        return [400, { ok: false, code: 'browser', error: 'browser required' }];
      }
      if (nextPromptReply) {
        const reply = nextPromptReply;
        nextPromptReply = null;
        return reply;
      }
      const m = /^\/(?:goal|目标)(?=$|\s)(.*)$/s.exec(String(body.text ?? '').trim());
      if (!m) {
        return [200, { ok: true, id: body.id, delivered: 'steered', request_id: body.request_id }];
      }
      const asked = m[1].trim();
      const row = rows.find((r) => r.id === body.id);
      if (!row?.can?.includes('goal')) {
        return [422, { ok: false, code: 'command', error: 'words that begin as a command does are typed in the window itself' }];
      }
      if (seenReq.has(body.request_id)) {
        return [200, { ...seenReq.get(body.request_id), replayed: true }];
      }
      const cur = goals.get(body.id);
      let resp;
      if (asked === 'pause' || asked === '停') {
        if (!cur) resp = { ok: true, id: body.id, delivered: 'command', result: { kind: 'error', text: '没有目标' }, request_id: body.request_id };
        else {
          const next = { ...cur, state: 'stopped', why: 'paused' };
          goals.set(body.id, next);
          resp = { ok: true, id: body.id, delivered: 'command', result: { kind: 'success', text: `目标停着，第 ${next.rounds}/${next.maxRounds} 轮` }, request_id: body.request_id };
        }
      } else if (asked === 'resume') {
        if (!cur) resp = { ok: true, id: body.id, delivered: 'command', result: { kind: 'error', text: '没有目标' }, request_id: body.request_id };
        else if (cur.why === 'complete') resp = { ok: true, id: body.id, delivered: 'command', result: { kind: 'error', text: `目标做完了，第 ${cur.rounds}/${cur.maxRounds} 轮` }, request_id: body.request_id };
        else {
          const maxRounds = cur.rounds >= cur.maxRounds ? cur.rounds + 20 : cur.maxRounds;
          const next = { state: 'active', rounds: cur.rounds, maxRounds };
          goals.set(body.id, next);
          resp = { ok: true, id: body.id, delivered: 'command', result: { kind: 'success', text: `目标在做，第 ${next.rounds}/${next.maxRounds} 轮` }, request_id: body.request_id };
        }
      } else if (asked === '') {
        resp = { ok: true, id: body.id, delivered: 'command', result: { kind: 'success', text: cur ? `目标在做，第 ${cur.rounds}/${cur.maxRounds} 轮` : '没有目标' }, request_id: body.request_id };
      } else {
        if (cur && cur.why !== 'complete') {
          resp = { ok: true, id: body.id, delivered: 'command', result: { kind: 'error', text: '已经有一个没做完的目标：先撤掉它，或者用 /goal edit 改' }, request_id: body.request_id };
        } else {
          const next = { state: 'active', rounds: 1, maxRounds: 20 };
          goals.set(body.id, next);
          resp = { ok: true, id: body.id, delivered: 'command', result: { kind: 'success', text: '目标在做，第 1/20 轮' }, request_id: body.request_id };
        }
      }
      seenReq.set(body.request_id, resp);
      return [200, resp];
    },
  });
  node.version = version;
  return Object.assign(node, {
    goals,
    setNextReply(r) { nextPromptReply = r; },
    promptCount() { return node.requests.filter((r) => r.path === '/__dsh_a2a/user/session/prompt').length; },
  });
}

const n44 = makeGoalNode('v0844', '0.8.44', [
  { id: CODEX_GOAL, name: 'Codex 目标窗', harness: 'codex', delivery: 'native', machine: MACHINE, state: 'idle', can: ['read', 'say', 'steer', 'queue', 'stop', 'recall', 'goal'], mtimeMs: 1_790_000_000_000 },
  { id: CODEX_NO_GOAL, name: 'Codex 无目标', harness: 'codex', delivery: 'native', machine: MACHINE, state: 'idle', can: ['read', 'say', 'steer', 'queue', 'stop', 'recall'], mtimeMs: 1_790_000_000_000 },
  { id: CC_GOAL, name: 'CC 目标窗', harness: 'claude-code', machine: MACHINE, state: 'idle', can: ['read', 'say', 'steer', 'queue', 'stop', 'goal'], mtimeMs: 1_790_000_000_000 },
  { id: CC_NO_GOAL, name: 'CC 无目标', harness: 'claude-code', machine: MACHINE, state: 'idle', can: ['read', 'say', 'steer', 'stop'], mtimeMs: 1_790_000_000_000 },
  { id: AGY_GOAL, name: 'AGY 目标窗', harness: 'antigravity', machine: MACHINE, state: 'idle', can: ['read', 'say', 'steer', 'queue', 'stop', 'goal'], mtimeMs: 1_790_000_000_000 },
  { id: PI_NO_GOAL, name: 'Pi Web 无目标', harness: 'pi-web', delivery: 'native', machine: MACHINE, state: 'idle', can: ['read', 'say', 'steer', 'queue', 'stop'], mtimeMs: 1_790_000_000_000 },
  { id: AMBIG_GOAL, name: '重号窗口甲', harness: 'claude-code', machine: MACHINE, state: 'idle', can: ['read', 'say', 'goal'], ambiguous: true, mtimeMs: 1_790_000_000_000 },
]);
const n42 = makeGoalNode('v0842', '0.8.42', [
  { id: CODEX_NO_GOAL, name: '老节点 Codex', harness: 'codex', delivery: 'native', machine: MACHINE2, state: 'idle', can: ['read', 'say', 'steer', 'queue', 'stop'], mtimeMs: 1_790_000_000_000 },
]);

const p44 = 'peer_44444444', p42 = 'peer_42424242';
const addr = (s) => `http://127.0.0.1:${s.address().port}`;
const market = nodeMarket('session-window-goal', () => [
  [p44, addr(n44.server), 'active', n44],
  [p42, addr(n42.server), 'active', n42],
]);

let passed = 0, failed = 0;
const check = (name, cond, detail = '') => {
  if (!cond) {
    failed++;
    console.error('  ✗', name, typeof detail === 'string' ? detail : JSON.stringify(detail));
    process.exitCode = 1;
    return;
  }
  passed++;
  console.log('  ✓', name);
};

try {
  for (const n of [n44, n42]) { n.server.listen(0, '127.0.0.1'); await once(n.server, 'listening'); }
  const srv = await startWithEnvironmentRetry(() => market.start('on', 'on', { MCP_GATEWAY: 'on' }));

  const pairNode = async (peerId) => {
    for (const use of ['sessions', 'voice']) {
      const s = await srv.call('POST', '/api/node-sessions/pair', { viewer: OWNER, body: { node: peerId, use, action: 'start' } });
      assert.equal(s.status, 200, `pair start ${use}: ${s.text}`);
      const p = await srv.call('POST', '/api/node-sessions/pair', { viewer: OWNER, body: { node: peerId, use, action: 'poll', handle: s.json.handle } });
      assert.equal(p.status, 200, `pair poll ${use}: ${p.text}`);
    }
  };
  await pairNode(p44);
  await pairNode(p42);

  // 启动自检确认：包含 window-goal-gate 且通过
  const health = await srv.cli('GET', '/api/health');
  const gateRow = health.json?.self_probe?.rows?.find((r) => r.id === 'market.node-sessions.window-goal-gate');
  check('启动自检含 market.node-sessions.window-goal-gate 且 pass', gateRow?.verdict === 'pass', gateRow ?? health.json?.self_probe);

  // 1. 清单透传 can: goal 与 goal 摘要
  n44.goals.set(AGY_GOAL, { state: 'active', rounds: 3, maxRounds: 20 });
  const listed = await srv.call('GET', `/api/node-sessions?node=${p44}`, { viewer: OWNER });
  assert.equal(listed.status, 200);
  const byId = new Map(listed.json.sessions.map((s) => [s.id, s]));
  check('清单透传 Codex/CC/AGY 的 can: goal，不透传没报 goal 或重号的窗口',
    byId.get(CODEX_GOAL)?.can.includes('goal')
    && byId.get(CC_GOAL)?.can.includes('goal')
    && byId.get(AGY_GOAL)?.can.includes('goal')
    && !byId.get(CODEX_NO_GOAL)?.can.includes('goal')
    && !byId.get(CC_NO_GOAL)?.can.includes('goal')
    && !byId.get(PI_NO_GOAL)?.can.includes('goal')
    && !byId.get(AMBIG_GOAL)?.can.includes('goal'),
    [...byId.entries()].map(([id, s]) => [id, s.can]));
  check('清单透传窗口的 goal 摘要（状态与轮数，不含目标正文）',
    JSON.stringify(byId.get(AGY_GOAL)?.goal) === JSON.stringify({ state: 'active', rounds: 3, maxRounds: 20 }),
    byId.get(AGY_GOAL));
  n44.goals.delete(AGY_GOAL);

  // 2. 属主亲手立目标、看轮数、停目标、恢复目标、轮数用完加 20 轮、幂等重放
  const sendGoal = (session, text, reqId, opts = {}) => srv.call('POST', '/api/node-sessions/messages', {
    viewer: OWNER,
    body: { node: p44, session, action: 'queue', text, own: true, request_id: reqId, ...(opts.body ?? {}) },
    ...opts.req,
  });

  const goalText = `/goal 把这批单测修完 ${GOAL_SENTINEL}`;
  const setCodex = await sendGoal(CODEX_GOAL, goalText, 'wg-set-1');
  const lastNodeBody = n44.requests.filter((r) => r.path === '/__dsh_a2a/user/session/prompt').at(-1)?.body;
  check('Codex 窗口立目标：原样一字不差发往节点，回 delivered: command 与 1/20 轮',
    setCodex.status === 200
    && setCodex.json?.delivered === 'command'
    && setCodex.json?.done === true
    && setCodex.json?.result === '目标在做，第 1/20 轮'
    && lastNodeBody?.text === goalText
    && lastNodeBody?.speaker?.kind === 'owner'
    && !!lastNodeBody?.browser?.id,
    { setCodex: setCodex.json, lastNodeBody });

  // 幂等重放
  const replay = await sendGoal(CODEX_GOAL, goalText, 'wg-set-1');
  check('同 request_id 幂等重放返回 replayed: true', replay.status === 200 && replay.json?.delivered === 'command' && replay.json?.replayed === true, replay.json);

  // 停目标
  const paused = await sendGoal(CODEX_GOAL, '/goal pause', 'wg-pause-1');
  check('停目标（/goal pause）成功并回目标停着与轮数',
    paused.status === 200 && paused.json?.delivered === 'command' && paused.json?.done === true && paused.json?.result === '目标停着，第 1/20 轮',
    paused.json);

  // 清单里立即可见 stopped + paused + 1/20
  const afterPause = await srv.call('GET', `/api/node-sessions?node=${p44}`, { viewer: OWNER });
  const codexPaused = afterPause.json.sessions.find((s) => s.id === CODEX_GOAL);
  check('停目标后清单反映 state=stopped, why=paused, rounds=1, maxRounds=20',
    codexPaused?.goal?.state === 'stopped' && codexPaused?.goal?.why === 'paused' && codexPaused?.goal?.rounds === 1 && codexPaused?.goal?.maxRounds === 20,
    codexPaused?.goal);

  // 恢复目标
  const resumed = await sendGoal(CODEX_GOAL, '/goal resume', 'wg-resume-1');
  check('恢复目标（/goal resume）成功并回到目标在做',
    resumed.status === 200 && resumed.json?.delivered === 'command' && resumed.json?.done === true && resumed.json?.result === '目标在做，第 1/20 轮',
    resumed.json);

  // 轮数用完（20/20）后恢复：自动加 20 轮到 20/40
  n44.goals.set(CODEX_GOAL, { state: 'stopped', why: 'round-limit', rounds: 20, maxRounds: 20 });
  const addMore = await sendGoal(CODEX_GOAL, '/goal resume', 'wg-resume-limit');
  check('轮数用完（20/20）点恢复：按节点说的变成 20/40 轮',
    addMore.status === 200 && addMore.json?.delivered === 'command' && addMore.json?.done === true && addMore.json?.result === '目标在做，第 20/40 轮',
    addMore.json);

  // Claude Code 与 Antigravity 窗口同样走通
  for (const [sid, tag] of [[CC_GOAL, 'cc'], [AGY_GOAL, 'agy']]) {
    const r1 = await sendGoal(sid, '/goal 整理文档', `wg-${tag}-1`);
    const r2 = await sendGoal(sid, '/goal pause', `wg-${tag}-2`);
    const r3 = await sendGoal(sid, '/goal resume', `wg-${tag}-3`);
    check(`${tag} 窗口立/停/恢复均走通`,
      r1.status === 200 && r1.json?.done === true
      && r2.status === 200 && r2.json?.done === true
      && r3.status === 200 && r3.json?.done === true,
      { r1: r1.json, r2: r2.json, r3: r3.json });
  }

  // 3. 隐私：目标正文不留 session_owner_says，也不进日志
  const dbRows = srv.db.prepare('SELECT request_id, text FROM session_owner_says').all();
  check('窗口目标命令正文不落市场库且不进日志',
    !dbRows.some((r) => String(r.text).includes(GOAL_SENTINEL)) && !srv.log.includes(GOAL_SENTINEL),
    { dbRows });

  // 4. 对抗组 A：智能体（MCP 工具、缺 own、缺 Origin、草稿带 /）
  const reg = await srv.call('POST', '/api/mcp/sessions', {
    viewer: OWNER,
    body: { name: 'wg-agent', display_name: '窗口测试智能体', responsibility: 'system' },
  });
  assert.equal(reg.status, 201, `register mcp agent: ${reg.text}`);
  const grantRes = await srv.call('PUT', `/api/mcp/sessions/${reg.json.id}/grants`, {
    viewer: OWNER,
    body: { grants: ['session_list', 'session_read', 'session_say', 'session_watch_add_rounds'] },
  });
  assert.equal(grantRes.status, 200, `grant mcp agent: ${grantRes.text}`);
  const agentToken = reg.json.token;
  const mcpCall = (tool, args) => srv.call('POST', `/api/mcp-rest/tools/${tool}`, {
    headers: { authorization: `Bearer ${agentToken}`, origin: null, 'sec-fetch-site': null },
    body: args,
  });

  const pBeforeAgent = n44.promptCount();
  for (const sid of [CODEX_GOAL, CC_GOAL, AGY_GOAL]) {
    for (const cmd of ['/goal 接管窗口', '/goal pause', '/goal resume', '/目标 停']) {
      const r = await mcpCall('session_say', { node: p44, session: sid, mode: 'queue', text: cmd });
      check(`对抗组-智能体 session_say 调 ${sid} ${cmd} 被拒`, r.status === 403 || r.status === 409, { status: r.status, body: r.json });
    }
  }
  const watchAddWin = await mcpCall('session_watch_add_rounds', { node: p44, session: CODEX_GOAL, achievement: '完成', achievement_seq: 1 });
  check('对抗组-智能体 session_watch_add_rounds 对窗口会话被拒 409', watchAddWin.status === 409 && watchAddWin.json?.code === 'session_watch_rounds_dsh_only', watchAddWin);

  const draftSlash = await mcpCall('session_draft_put', {
    session: CODEX_GOAL,
    title: '点一下立目标',
    advice: '直接点',
    answers: [{ label: '立目标', text: '/goal 接着做' }],
  });
  check('对抗组-智能体草稿快捷回答含 /goal 被拒 400', draftSlash.status === 400, draftSlash);

  // 无 own 与无 Origin
  const noOwn = await srv.call('POST', '/api/node-sessions/messages', {
    viewer: OWNER,
    body: { node: p44, session: CODEX_GOAL, action: 'queue', text: '/goal 无own', request_id: 'wg-no-own' },
  });
  check('对抗组-无 own:true 发 /goal 被拒且不发往节点', noOwn.status === 403 || noOwn.status === 409, noOwn);
  const noOwnCc = await srv.call('POST', '/api/node-sessions/messages', {
    viewer: OWNER,
    body: { node: p44, session: CC_GOAL, action: 'queue', text: '/goal 无own', request_id: 'wg-no-own-cc' },
  });
  check('对抗组-无 own:true 发 CC /goal 被拒 409 owner_voice_by_hand', noOwnCc.status === 409 && noOwnCc.json?.code === 'owner_voice_by_hand', noOwnCc);
  const noOrigin = await srv.call('POST', '/api/node-sessions/messages', {
    viewer: OWNER,
    headers: { origin: null },
    body: { node: p44, session: CODEX_GOAL, action: 'queue', text: '/goal 无origin', own: true, request_id: 'wg-no-origin' },
  });
  check('对抗组-缺 Origin 带 own:true 被拒 403 owner_voice_page_required', noOrigin.status === 403 && noOrigin.json?.code === 'owner_voice_page_required', noOrigin);
  check('对抗组-智能体与非亲手全部 0 次 prompt 转到节点', n44.promptCount() === pBeforeAgent, { before: pBeforeAgent, after: n44.promptCount() });

  // 5. 对抗组 B：普通员工、非属主管理员、匿名、管理口令、本机 CLI、未配个人委托的第二属主
  const pBeforeAuth = n44.promptCount();
  const anon = await srv.call('POST', '/api/node-sessions/messages', {
    body: { node: p44, session: CODEX_GOAL, action: 'queue', text: '/goal 匿名', own: true, request_id: 'wg-anon' },
  });
  check('对抗组-匿名被拒（401/403）', anon.status === 401 || anon.status === 403, anon);
  const adminTok = await srv.call('POST', '/api/node-sessions/messages', {
    headers: { 'x-admin-token': ADMIN },
    body: { node: p44, session: CODEX_GOAL, action: 'queue', text: '/goal 管理口令', own: true, request_id: 'wg-adm' },
  });
  check('对抗组-管理口令过写门后仍被路由拒 401 node_session_login_required', adminTok.status === 401 && adminTok.json?.error === 'node_session_login_required', adminTok);
  const cliLocal = await srv.call('POST', '/api/node-sessions/messages', {
    headers: LOCAL,
    body: { node: p44, session: CODEX_GOAL, action: 'queue', text: '/goal CLI', own: true, request_id: 'wg-cli' },
  });
  check('对抗组-本机 CLI 401', cliLocal.status === 401, cliLocal);
  const emp = await srv.call('POST', '/api/node-sessions/messages', {
    viewer: EMP,
    body: { node: p44, session: CODEX_GOAL, action: 'queue', text: '/goal 员工', own: true, request_id: 'wg-emp' },
  });
  check('对抗组-普通员工 403', emp.status === 403, emp);
  // 给普通员工授非属主 admin 角色，验证穿过写门后服务层仍拒 403 node_session_owner_required
  const empAdminGrant = (await srv.cli('POST', '/api/grants', { principal: 'user:alpha', role: 'admin', scope: '*', reason: 'synthetic non-owner admin' })).json.grant;
  await srv.cli('POST', `/api/grants/${empAdminGrant.id}/submit`);
  assert.equal((await srv.cli('POST', `/api/grants/${empAdminGrant.id}/approve`)).status, 200);
  const empAdmin = await srv.call('POST', '/api/node-sessions/messages', {
    viewer: EMP,
    headers: { 'x-admin-token': ADMIN },
    body: { node: p44, session: CODEX_GOAL, action: 'queue', text: '/goal 非属主管理员', own: true, request_id: 'wg-emp-admin' },
  });
  check('对抗组-非属主管理员过写门后仍拒 403 node_session_owner_required', empAdmin.status === 403 && empAdmin.json?.code === 'node_session_owner_required', empAdmin);

  // 给 OWNER_B 属主授予但不配他的 owner-voice
  await srv.makeOwner('user:beta');
  const secondOwner = await srv.call('POST', '/api/node-sessions/messages', {
    viewer: OWNER_B,
    body: { node: p44, session: CODEX_GOAL, action: 'queue', text: '/goal 二属主', own: true, request_id: 'wg-owner-b' },
  });
  check('对抗组-第二属主未配个人委托 409 owner_voice_refused', secondOwner.status === 409 && secondOwner.json?.code === 'owner_voice_refused', secondOwner);
  check('对抗组-身份与权限类全部 0 次 prompt 转到节点', n44.promptCount() === pBeforeAuth, { before: pBeforeAuth, after: n44.promptCount() });

  // 6. 对抗组 C：跨站
  const pBeforeCsrf = n44.promptCount();
  const badOrigin = await srv.call('POST', '/api/node-sessions/messages', {
    viewer: OWNER,
    headers: { origin: 'https://evil.synthetic.invalid' },
    body: { node: p44, session: CODEX_GOAL, action: 'queue', text: '/goal 跨站', own: true, request_id: 'wg-csrf-1' },
  });
  check('对抗组-跨站 Origin 403', badOrigin.status === 403, badOrigin);
  const badFetchSite = await srv.call('POST', '/api/node-sessions/messages', {
    viewer: OWNER,
    headers: { 'sec-fetch-site': 'cross-site' },
    body: { node: p44, session: CODEX_GOAL, action: 'queue', text: '/goal 跨站2', own: true, request_id: 'wg-csrf-2' },
  });
  check('对抗组-Sec-Fetch-Site: cross-site 403', badFetchSite.status === 403, badFetchSite);
  const badOriginRead = await srv.call('GET', `/api/node-sessions?node=${p44}`, {
    viewer: OWNER,
    headers: { origin: 'https://evil.synthetic.invalid' },
  });
  check('对抗组-跨站读清单 403 node_session_cross_origin_denied', badOriginRead.status === 403 && badOriginRead.json?.error === 'node_session_cross_origin_denied', badOriginRead);
  check('对抗组-跨站全部 0 次 prompt 转到节点', n44.promptCount() === pBeforeCsrf, { before: pBeforeCsrf, after: n44.promptCount() });

  // 7. 对抗组 D：没报 goal 的窗口与带图发 /goal —— 市场自拒且 0 次 prompt 转到节点
  const pBeforeNoGoal44 = n44.promptCount();
  const pBeforeNoGoal42 = n42.promptCount();
  for (const [peer, sid, label] of [
    [p44, CODEX_NO_GOAL, 'Codex 未报 goal'],
    [p44, CC_NO_GOAL, 'Claude Code 未报 goal'],
    [p44, PI_NO_GOAL, 'Pi Web 未报 goal'],
    [p44, AMBIG_GOAL, '重号窗口'],
    [p42, CODEX_NO_GOAL, '0.8.42 老节点 Codex'],
  ]) {
    for (const cmd of ['/goal 接着做', '/goal pause', '/goal resume', '/目标 停']) {
      const r = await srv.call('POST', '/api/node-sessions/messages', {
        viewer: OWNER,
        body: { node: peer, session: sid, action: 'queue', text: cmd, own: true, request_id: `wg-ng-${label.length}-${cmd.length}-${Math.random().toString(36).slice(2, 8)}` },
      });
      check(`对抗组-${label} 发 ${cmd}：市场自拒 409 no-goal`, r.status === 409 && r.json?.code === 'no-goal', { label, cmd, r });
    }
  }
  const goalWithImg = await srv.call('POST', '/api/node-sessions/messages', {
    viewer: OWNER,
    body: { node: p44, session: CODEX_GOAL, action: 'queue', text: '/goal 带图', images: ['a'.repeat(32)], own: true, request_id: 'wg-img-goal' },
  });
  check('对抗组-带图发 /goal 市场自拒 422 command', goalWithImg.status === 422 && goalWithImg.json?.code === 'command', goalWithImg);
  check('对抗组-没报 goal 与带图发命令 0 次 prompt 转到节点',
    n44.promptCount() === pBeforeNoGoal44 && n42.promptCount() === pBeforeNoGoal42,
    { n44: [pBeforeNoGoal44, n44.promptCount()], n42: [pBeforeNoGoal42, n42.promptCount()] });

  // 8. 对抗组 E：节点拒绝与异常应答（照实回，绝不当成普通消息发进窗口）
  n44.setNextReply([422, { ok: false, code: 'command', error: 'words that begin as a command does are typed in the window itself' }]);
  const refCmd = await sendGoal(CODEX_GOAL, '/goal 节点拒命令', 'wg-ref-cmd');
  check('对抗组-节点拒 422 command 原样透传', refCmd.status === 422 && refCmd.json?.code === 'command', refCmd);

  n44.setNextReply([409, { ok: false, code: 'window', why: 'draft', error: 'half typed' }]);
  const refWin = await sendGoal(CODEX_GOAL, '/goal 窗口有草稿', 'wg-ref-win');
  check('对抗组-节点拒 409 window(draft) 保留 why', refWin.status === 409 && refWin.json?.code === 'window' && refWin.json?.why === 'draft', refWin);

  n44.setNextReply([409, { ok: false, code: 'browser-asks', confirm: 'HKMQ', error: 'browser asks' }]);
  const refAsk = await sendGoal(CODEX_GOAL, '/goal 首次浏览器', 'wg-ref-ask');
  check('对抗组-节点回 409 browser-asks 保留 confirm', refAsk.status === 409 && refAsk.json?.code === 'browser-asks' && refAsk.json?.confirm === 'HKMQ', refAsk);

  n44.setNextReply([403, { ok: false, code: 'browser-refused', error: 'browser refused' }]);
  const refRef = await sendGoal(CODEX_GOAL, '/goal 浏览器被拒', 'wg-ref-ref');
  check('对抗组-节点拒 403 browser-refused 原样透传', refRef.status === 403 && refRef.json?.code === 'browser-refused', refRef);

  const errCmd = await sendGoal(CODEX_GOAL, '/goal 重复立目标', 'wg-err-stands');
  check('对抗组-节点回 delivered:command kind:error 照实标 done:false 并带原文',
    errCmd.status === 200 && errCmd.json?.delivered === 'command' && errCmd.json?.done === false && /已经有一个没做完的目标/.test(errCmd.json?.result),
    errCmd.json);

  // 节点把 /goal 误按普通 steered 回：市场必须拒 502，不当成成功发送
  n44.setNextReply([200, { ok: true, id: CODEX_GOAL, delivered: 'steered', request_id: 'wg-bad-steered' }]);
  const badSteer = await sendGoal(CODEX_GOAL, '/goal 误当普通话', 'wg-bad-steered');
  check('对抗组-节点误回 steered 给 /goal：市场拒 502，不当成普通话发成功', badSteer.status === 502 && badSteer.json?.code === 'node_session_node_response', badSteer);

  // 节点回畸形 command 结果：市场拒 502
  n44.setNextReply([200, { ok: true, id: CODEX_GOAL, delivered: 'command', result: { kind: 'future' }, request_id: 'wg-bad-cmd' }]);
  const badCmd = await sendGoal(CODEX_GOAL, '/goal 畸形结果', 'wg-bad-cmd');
  check('对抗组-节点回畸形 command result：市场拒 502', badCmd.status === 502 && badCmd.json?.code === 'node_session_node_response', badCmd);

  console.log(`\n${failed ? '✗' : '✓'} session-window-goal-test: ${passed} passed / ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
} finally {
  await market.close();
  for (const n of [n44, n42]) n.server.close();
}
