#!/usr/bin/env node
/** 设置页「代办委托」（#1107 D1）的纯函数单测（web/src/personal-delegations-view.ts）与接口适配层实发请求，加上不带管理口令、不发令牌的源码检查。数据都是合成的。 */
import { readFileSync } from 'node:fs';
import { PERSONAL_DELEGATIONS_PATH, issuePersonalDelegation, listPersonalDelegations, personalDelegationPath, revokePersonalDelegation } from '../web/src/personal-delegations-api.ts';
import {
  DAY_CHOICES, DEPLOYMENT_OFF_HINT, EMPTY_NEXT_STEP, FALLBACK_LIMITS, SCOPES, SELF_ONLY_NOTE, actionProblem, needsBenches, benchesLabel, candidateSeats, dayChoices, delegationRowOf, delegationsOf,
  draftProblem, expiryLabel, issueBody, limitsOf, listProblem, newDraft, noSeatProblem, rowSeatLabel, scopesLabel, scopesOf, seatLabel, stateNote, stateOf, stateTag,
} from '../web/src/personal-delegations-view.ts';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log('  ✓ ' + name); } else { fail++; console.log('  ✗ ' + name + ' ' + extra); } };
const J = (x) => JSON.stringify(x);
const NOW = Date.parse('2026-12-09T12:00:00Z'), DAY = 86400000;
const row = (id, more = {}) => ({ id, principal_id: 'user:alpha', host: 'a1b2c3d4', team: 'team-pd', seat: 'zone-pd/00000001', seat_id: 'seat-1', scopes: ['bench:read'], benches: ['bench-pd'], created_at: NOW - 5 * DAY, expires_at: NOW + 25 * DAY, revoked_at: null, ...more });

// —— 一、一行委托 ——
const r0 = delegationRowOf(row('a', { token: 'secret', token_sha256: 'x' }));
ok('一行：只挑认得的字段，不留原文、哈希', r0 && J(Object.keys(r0)) === J(['id', 'principal', 'host', 'team', 'seat', 'seat_id', 'scopes', 'benches', 'createdAt', 'expiresAt', 'revokedAt']), r0 ? J(Object.keys(r0)) : 'null');
ok('一行：id、principal_id、scopes、benches、时间缺一不可', delegationRowOf({ id: 'a' }) === null && delegationRowOf(row('a', { principal_id: undefined })) === null && delegationRowOf(row('a', { benches: 'all' })) === null && delegationRowOf(null) === null);

// —— 二、状态：以服务端现判的 status 为准，没给才按时间推 ——
const active = delegationRowOf(row('a')), expired = delegationRowOf(row('e', { expires_at: NOW - 1 })), revoked = delegationRowOf(row('r', { revoked_at: NOW - DAY }));
ok('状态：应答的 status 优先（读时现判，席位被接管、权限变小都当场变）', stateOf(active, 'seat-lapsed', NOW) === 'seat-lapsed' && stateOf(active, 'over-ceiling', NOW) === 'over-ceiling' && stateOf(active, 'person-inactive', NOW) === 'person-inactive');
ok('状态：应答没给 status 时按时间推', stateOf(active, undefined, NOW) === 'active' && stateOf(expired, undefined, NOW) === 'expired' && stateOf(revoked, undefined, NOW) === 'revoked');
ok('状态：不认识的 status 不采信，退回按时间推', stateOf(active, 'nonsense', NOW) === 'active');
ok('状态文案：六种各有说法', J(['active', 'expired', 'revoked', 'seat-lapsed', 'person-inactive', 'over-ceiling'].map((s) => stateTag(s).text)) === J(['有效', '已过期', '已撤销', '已失效·席位变了', '已失效·本人停用', '已失效·超出本人权限']));
ok('失效原因的小字：三种失效有、有效/过期/撤销没有', !!stateNote('seat-lapsed') && !!stateNote('over-ceiling') && !!stateNote('person-inactive') && stateNote('active') === null && stateNote('expired') === null && stateNote('revoked') === null);

// —— 三、清单 ——
const list = delegationsOf({ delegations: [
  { ...row('old', { created_at: NOW - 9 * DAY }), status: 'active' }, { ...row('lap'), status: 'seat-lapsed' }, { ...row('rev'), status: 'revoked' }, { ...row('exp'), status: 'expired' }, { ...row('new', { created_at: NOW - DAY }), status: 'active' }, { bad: 1 },
] }, NOW);
ok('清单：有效在前（新签的在上）、过期次之、其余失效、撤销最后；坏行跳过', J(list.map((x) => x.row.id)) === J(['new', 'old', 'exp', 'lap', 'rev']), J(list.map((x) => x.row.id)));
ok('清单：认 delegations、不认旧键；空与 null 都是空', delegationsOf({ tokens: [row('x')] }, NOW).length === 0 && delegationsOf(null, NOW).length === 0 && delegationsOf({ delegations: [] }, NOW).length === 0);

// —— 四、作用域、期限 ——
ok('作用域：正好六档（与服务端 DELEGABLE_SCOPES 同 id 同序），前三档按台，答提问、看进度和代建不按台', J(SCOPES.map((s) => s.key)) === J(['bench:read', 'bench:write', 'view', 'ask:answer', 'work:read', 'work:create']) && needsBenches(['bench:read']) && needsBenches(['ask:answer', 'view']) && !needsBenches(['ask:answer', 'work:read', 'work:create']) && !needsBenches([]));
ok('作用域：服务端给的 scopes 优先，说法按 id 对；认不得的只留代号当标签', J(scopesOf({ scopes: ['view'] }).map((s) => s.label)) === J(['改视图']) && scopesOf({ scopes: ['x:y'] })[0].label === 'x:y' && J(scopesOf(null)) === J(SCOPES) && J(scopesOf({ scopes: [] })) === J(SCOPES));
ok('作用域说法：认得的写中文，认不得的只说有几项、不露代号', scopesLabel(['bench:read', 'secret:x']) === '读台数据、另有 1 项' && scopesLabel([]) === '—');
ok('台说法：有标题写标题，没有写标识', benchesLabel(['bench-pd', 'other'], new Map([['bench-pd', '委托测试台']])) === '委托测试台、other');
ok('期限上下限：服务端给的 limits 优先，不合理用兜底', J(limitsOf({ limits: { min_expires_in_days: 2, max_expires_in_days: 60, default_expires_in_days: 15 } })) === J({ defaultDays: 15, minDays: 2, maxDays: 60 }) && limitsOf({ limits: { min_expires_in_days: 90, max_expires_in_days: 1, default_expires_in_days: 30 } }) === FALLBACK_LIMITS && limitsOf(null) === FALLBACK_LIMITS);
ok('期限选项：1、7、30、60、90 里落在上下限内的；缺省 30', J(DAY_CHOICES) === J([1, 7, 30, 60, 90]) && FALLBACK_LIMITS.defaultDays === 30 && J(dayChoices(FALLBACK_LIMITS)) === J([1, 7, 30, 60, 90]) && J(dayChoices({ defaultDays: 15, minDays: 7, maxDays: 60 })) === J([7, 30, 60]));
ok('期限选项：上下限之间一个候选都没有时至少给缺省值', J(dayChoices({ defaultDays: 45, minDays: 40, maxDays: 50 })) === J([45]));
const t = (s, now) => expiryLabel(delegationRowOf(row('x', { expires_at: NOW + 25 * DAY, revoked_at: s === 'revoked' ? NOW - DAY : null })), s, now);
ok('期限：还剩几天向上取整；过期、撤销各说各的', /到期（还剩 25 天）$/.test(t('active', NOW)) && / 已过期$/.test(t('expired', NOW + 30 * DAY)) && / 撤销$/.test(t('revoked', NOW)));

// —— 五、候选席位 ——
const mine = { principal: 'user:alpha', members: [
  { host: 'h1', team: 'team-a', team_name: '甲队', seat: 'zone/0001', seat_id: 's1', name: '小甲 (0a1b2c3d)', assistant: true },
  { host: 'h1', team: 'team-a', team_name: '甲队', seat: 'zone/0002', seat_id: 's2', name: '小乙' },
  { host: 'h1', team: 'team-a', team_name: '甲队', seat: 'zone/0001', seat_id: 's1', name: '小甲 (0a1b2c3d)', assistant: true },
  { host: 'h2', team: 'zone/canvas/画布队', seat: 'zone/0003', seat_id: '', name: '', assistant: true },
  { host: 'h2', team: 'team-c', team_name: '丙队', seat: '', seat_id: 's4', name: '坏行', assistant: true },
], teams: [] };
const cands = candidateSeats(mine);
ok('候选席位：只留 assistant === true 的；同一席位去重；没有 seat 的坏行跳过', cands.length === 2 && J(cands.map((c) => c.seat_id)) === J(['s1', '']));
ok('候选席位：名字去掉名册句柄后缀；没名字用句柄；画布团队写画布名', cands[0].name === '小甲' && seatLabel(cands[0]) === '小甲 · 甲队' && cands[1].name === 'zone/0003' && seatLabel(cands[1]) === 'zone/0003 · 画布队');
ok('候选席位：认不得的应答当没有', candidateSeats(null).length === 0 && candidateSeats({ members: 'x' }).length === 0 && candidateSeats({ members: [{ assistant: 'true' }] }).length === 0);

// —— 六、没有席位时怎么说（不猜开关） ——
ok('没有席位：members 为空 → 下一步、不带开关提示', J(noSeatProblem({ status: 200, body: { members: [] } })) === J({ text: EMPTY_NEXT_STEP, hint: null }));
ok('没有席位：有成员但一个没标 → 下一步 + 开关提示（读面分不开「关着」和「没标」，不猜）', noSeatProblem({ status: 200, body: { members: [{ seat: 'a' }] } }).hint === DEPLOYMENT_OFF_HINT && noSeatProblem({ status: 200, body: mine }).hint === DEPLOYMENT_OFF_HINT);
ok('没有席位：读不到就说读不到，不装作知道', noSeatProblem(null)?.text.includes('读不到') && noSeatProblem({ status: 401, body: null })?.text.includes('读不到') && noSeatProblem({ status: 200, body: {} })?.text.includes('读不到'));
ok('说明文案：只认本人登录', SELF_ONLY_NOTE.includes('只有你自己') && SELF_ONLY_NOTE.includes('管理口令'));

// —— 七、签之前的核对与正文 ——
const d0 = newDraft(FALLBACK_LIMITS);
ok('新表单：不选席位、不选作用域、不选台，期限缺省 30', J(d0) === J({ seat: '', scopes: [], benches: [], days: 30 }));
ok('核对：先说席位，再说作用域，再说台，最后说期限', draftProblem(d0, cands) === '先选一个你的助理席位'
  && draftProblem({ ...d0, seat: cands[0].key }, cands) === '至少选一项能做的事'
  && draftProblem({ ...d0, seat: cands[0].key, scopes: ['bench:read'] }, cands) === '至少选一个台（委托是按台给的）'
  && draftProblem({ ...d0, seat: cands[0].key, scopes: ['bench:read'], benches: ['bench-pd'], days: 999 }, cands) === '期限在 1 到 90 天之间'
  && draftProblem({ ...d0, seat: cands[0].key, scopes: ['bench:read'], benches: ['bench-pd'] }, cands) === null);
ok('核对：选的席位不在候选里就不让签', draftProblem({ ...d0, seat: '别人的席位' }, cands) === '选的席位不在你的助理席位里，刷新看看');
ok('只选答提问：不用选台就能签', draftProblem({ ...d0, seat: cands[0].key, scopes: ['ask:answer'] }, cands) === null);
ok('只选答提问：就算之前选过台，正文里也不带', J(issueBody({ ...d0, seat: cands[0].key, scopes: ['ask:answer'], benches: ['b1'], days: 7 }, cands)?.benches) === J([]));
const body = issueBody({ ...d0, seat: cands[0].key, scopes: ['view', 'bench:read', 'bench:read'], benches: ['b2', 'b1', 'b2'], days: 7 }, cands);
ok('正文：seat 展开成 host/team/seat/seat_id；作用域按定义顺序、去重；台排序去重；字段名与服务端一致、不带多余字段', J(body) === J({ seat: { host: 'h1', team: 'team-a', seat: 'zone/0001', seat_id: 's1' }, scopes: ['bench:read', 'view'], benches: ['b1', 'b2'], expires_in_days: 7 }), J(body));
ok('正文：席位不在候选里不出正文', issueBody({ ...d0, seat: 'nope' }, cands) === null);

// —— 八、出错怎么说 ——
const said = { status: 403, body: { error: 'person_delegation_x', message: '服务端写成中文的一句话' } };
ok('出错：服务端写了中文句子就照说', actionProblem(said) === '服务端写成中文的一句话');
ok('出错：只给代号时翻成人话，代号不露', actionProblem({ status: 403, body: { error: 'person_delegation_over_ceiling' } }).includes('不能超过你自己现在能做的')
  && actionProblem({ status: 403, body: { error: 'person_delegation_seat_not_assistant' } }).includes('不是分给你的助理席位')
  && actionProblem({ status: 404, body: { error: 'person_delegation_not_found' } }).includes('找不到这条委托')
  && !actionProblem({ status: 403, body: { error: 'person_delegation_over_ceiling' } }).includes('person_delegation'));
const codes = ['person_delegation_login_required', 'person_delegation_seat_not_assistant', 'person_delegation_over_ceiling', 'person_delegation_bench_unknown', 'person_delegation_scope_not_delegable', 'person_delegation_person_inactive', 'person_delegation_input_invalid', 'person_delegation_not_found', 'person_delegation_too_many', 'person_delegations_cross_origin_denied'];
ok('十个错误码每个都有非空人话、且不含代号（含 #1467 预审后新增的 too_many 与跨站拒）', codes.every((c) => { const s = actionProblem({ status: 400, body: { error: c } }); return typeof s === 'string' && s.length > 4 && !s.includes('person_delegation'); }));
ok('出错：状态码兜底', actionProblem({ status: 0, body: null }).includes('连不上') && actionProblem({ status: 401, body: null }).includes('重新登录') && actionProblem({ status: 403, body: null }).includes('不能做这一步') && actionProblem({ status: 500, body: null }).includes('没办成'));
ok('读清单：401 请登录、404 说没上线、其余说读不到；成功是 null', listProblem({ status: 401, body: null }).text.includes('请先登录') && listProblem({ status: 404, body: null }).text.includes('还没上线') && listProblem({ status: 503, body: null }).text.includes('读不到') && listProblem({ status: 200, body: {} }) === null && listProblem(null) === null);

// —— 九、接口适配层：实发请求（本地起一个只记请求的服务） ——
{
  const seen = [];
  const srv = (await import('node:http')).createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
      seen.push({ m: req.method, u: req.url, h: req.headers, b }); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise((x) => srv.listen(0, '127.0.0.1', x));
  const port = srv.address().port; const origin = 'http://127.0.0.1:' + port;
  const realFetch = globalThis.fetch; const realOrigin = process.env.PD_TEST_ORIGIN;
  // 适配层写的是同源相对路径：用 Node 的 fetch 钩子把它指到本地服务，不改适配层
  globalThis.fetch = (input, init) => realFetch(origin + String(input), init);
  try {
    await listPersonalDelegations(); await issuePersonalDelegation({ seat: {}, scopes: ['bench:read'], benches: ['b'], expires_in_days: 7 }); await revokePersonalDelegation('id/with slash');
  } finally { globalThis.fetch = realFetch; srv.close(); void realOrigin; }
  ok('路径：GET、POST 同路径，DELETE 带编码后的 id', J(seen.map((s) => s.m + ' ' + s.u)) === J(['GET ' + PERSONAL_DELEGATIONS_PATH, 'POST ' + PERSONAL_DELEGATIONS_PATH, 'DELETE ' + personalDelegationPath('id/with slash')]) && seen[2].u.endsWith('/id%2Fwith%20slash'), J(seen.map((s) => s.m + ' ' + s.u)));
  ok('请求头：同源凭据、不缓存；不带管理口令、不带 Authorization', seen.every((s) => !('x-admin-token' in s.h) && !('authorization' in s.h) && s.h.accept === 'application/json') && seen[1].h['content-type'] === 'application/json' && !('content-type' in seen[0].h));
  ok('正文：只发 JSON，不带凭据类字段', J(JSON.parse(seen[1].b)) === J({ seat: {}, scopes: ['bench:read'], benches: ['b'], expires_in_days: 7 }) && seen[0].b === '' && seen[2].b === '');
}

// —— 十、源码检查：这一片不发令牌、卡片不碰 shell-registry、请求不带口令 ——
const card = readFileSync(new URL('../web/src/components/PersonalDelegationsCard.tsx', import.meta.url), 'utf8');
const view = readFileSync(new URL('../web/src/personal-delegations-view.ts', import.meta.url), 'utf8');
const apiSrc = readFileSync(new URL('../web/src/personal-delegations-api.ts', import.meta.url), 'utf8');
const settings = readFileSync(new URL('../web/src/pages/Settings.tsx', import.meta.url), 'utf8');
ok('不发令牌：适配层与卡片里没有 wmu_/wmd_/wma_ 这类原文形状，也不写 localStorage/sessionStorage', !/wm[uda]_/.test(apiSrc + card + view) && !/localStorage|sessionStorage/.test(card + view));
ok('不带口令：适配层与卡片都不出现 x-admin-token、Authorization', !/x-admin-token|authorization/i.test(apiSrc + card + view));
const importsOf = (src) => src.split('\n').filter((l) => /^\s*(import|export)\b.*\bfrom\s+['"]/.test(l) || /^\s*import\s+['"]/.test(l)).join('\n');
ok('页面插件：卡片不 import shell-registry / slot-bridge（#1108 方案 A：换外壳时整页接手；只看 import 语句，注释里提到不算）', !/shell-registry|slot-bridge/.test(importsOf(card) + importsOf(view) + importsOf(apiSrc)), importsOf(card));
ok('卡片已挂进设置页，紧挨个人令牌', settings.includes("import PersonalDelegationsCard from '../components/PersonalDelegationsCard'") && settings.indexOf('<PersonalTokensCard />') < settings.indexOf('<PersonalDelegationsCard />'));
ok('只读 GET /api/teams/mine 取候选（不另起服务端读面）', card.includes('getMyTeams') && !/\/api\/teams[?'"]/.test(card + apiSrc));

// 12-20 现场体验：委托表里助理显示成席位号，普通人认不出是谁。还在本人名下的显示「名字 · 团队」，不在了才退回席位号
{
  const c0 = cands[0];
  const row = { host: c0.host, team: c0.team, seat: c0.seat, seat_id: c0.seat_id };
  ok('委托表：还标在本人名下的助理显示名字 · 团队，不露席位号', rowSeatLabel(row, cands) === seatLabel(c0) && !rowSeatLabel(row, cands).includes(c0.seat), rowSeatLabel(row, cands));
  ok('委托表：已不在本人名下的（撤了分配）退回席位号，不报错', rowSeatLabel({ ...row, seat_id: 'seat-gone' }, cands) === c0.seat + ' · seat-gone' && rowSeatLabel({ ...row, seat_id: '' }, []) === c0.seat);
  ok('委托表：卡片的表格和撤销确认都用这个说法', (card.match(/rowSeatLabel\(x\.row, candidates\)/g) || []).length === 2 && !card.includes("x.row.seat_id ? ' · '"));
}

console.log('\npersonal-delegations-ui-unit: ' + pass + ' 过 / ' + fail + ' 败');
process.exit(fail ? 1 : 0);
