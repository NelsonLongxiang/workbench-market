#!/usr/bin/env node
/** 「团队」页的纯函数单测（web/src/team-view.ts）：应答整形、管理员视图、团队状态、负责人、成员归谁用、计数、空的说法、读不到和被拒的说法、建部门的校验。数据都是合成的。 */
// 在非 UTC 的时区里跑（东八区）：不带时区的时间写法要按 UTC 解析，在这里才看得出来
process.env.TZ = 'Asia/Shanghai';
import { actionProblem, approvedNotice, areasOf, assistantDoneText, assistantOps, assistantProblem, claimedAreaGroups, isAssistantMarkDisabled, isMyAssistant, myAssistantOnHost, needsMigration, DEPT_LEAD_DRAFTED, assignedText, memberlessText, departmentsOf, claimedTeams, emptyText, isAdminView, leadsOf, newDeptProblem, personName, memberLabel, nodeLabel, rosterAt, rosterStaleText, deptLeadText, leadPendingGrantText, reassignHintText, sourceProblem, teamCounts, teamStatusLabel, teamTitle, teamsOf, pendingText, proposedText , proposalsOf, knownNames, proposalTitle, proposerText, proposalGroups, rejectLabel, claimButtonText, LEAD_SKIPPED_TEXT, teamKey, outcomeLabel, outcomeReasonText, assignOps, assigneeOptions, assignDoneText, unassignConfirmText, ASSIGN_BY_TEXT } from '../web/src/team-view.ts';

import { canOpenSeatSession } from '../web/src/seat-session.ts';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); } };
const J = (x) => JSON.stringify(x);

const member = (seat, more = {}) => ({ seat, seat_id: '', name: '', role: 'worker', online: true, router: false, assigned_to: null, active_items: 0, ...more });
const team = (more = {}) => ({ host: 'a1b2c3d4', team: 'ops/canvas/合成运营', name: '合成运营', status: 'active', in_roster: true, department: { id: 'ops', name: '运营部' }, leads: [], router: null, members: [], ...more });
const body = {
  departments: [{ id: 'ops', name: '运营部', lead: { principal: 'user:zhang', display_name: '张经理' }, teams: [team({
    leads: [{ principal: 'user:zhang', display_name: '张经理', source: 'department' }, { principal: 'user:li', display_name: '', source: 'explicit' }, { principal: 'user:zhang', display_name: '张经理', source: 'explicit' }],
    router: member('ops/a1b2c3d4', { name: '总工', role: 'router', router: true, active_items: 2 }),
    members: [member('ops/00000001', { name: '小算', active_items: 3, assigned_to: { principal: 'user:wang', display_name: '王' } }), member('ops/00000002', { active_items: 1 }), { bad: true }],
  }), { team: 'x' }] }, { id: 7 }],
};

const t = teamsOf(body);
const sessionTeam = t.departments[0].teams[0];
const sessionMember = { ...sessionTeam.members[0], seat_id: 'stable-seat' };
const sessionKey = { host: sessionTeam.host, team: sessionTeam.team, seat: sessionMember.seat, seat_id: sessionMember.seat_id };
const memberMine = { principal: 'user:wang', teams: [], members: [sessionKey] };
const leadMine = { principal: 'user:zhang', teams: [{ host: sessionTeam.host, team: sessionTeam.team }], members: [] };
ok('席位会话：本人只进自己的确切席位', canOpenSeatSession(memberMine, sessionTeam, sessionMember)
  && !canOpenSeatSession(memberMine, sessionTeam, { ...sessionMember, seat_id: 'replacement' })
  && !canOpenSeatSession(memberMine, { ...sessionTeam, host: 'ffffffff' }, sessionMember));
ok('席位会话：团队负责人可进组内总工和成员', canOpenSeatSession(leadMine, sessionTeam, sessionTeam.router)
  && canOpenSeatSession(leadMine, sessionTeam, sessionTeam.members[1]));
ok('席位会话：不可凭管理权限、待放行或缺失的关系打开', !canOpenSeatSession(null, sessionTeam, sessionMember)
  && !canOpenSeatSession({ principal: 'user:other', teams: [], members: [] }, { ...sessionTeam, can_assign: true }, sessionMember)
  && !canOpenSeatSession(leadMine, { ...sessionTeam, leads: [], lead_pending_grant: { principal: 'user:zhang' } }, sessionMember)
  && !canOpenSeatSession(leadMine, { ...sessionTeam, in_roster: false }, sessionMember));
ok('席位会话：团队卡写着负责人，但本人的关系清单不含这个团队时不可进', !canOpenSeatSession({ ...leadMine, teams: [] }, sessionTeam, sessionTeam.router)
  && !canOpenSeatSession({ ...leadMine, teams: [{ host: sessionTeam.host, team: 'ops/canvas/其他团队' }] }, sessionTeam, sessionMember));
ok('席位会话：关系清单命中席位，但席位已分配给别人时不可进', !canOpenSeatSession(memberMine, sessionTeam, { ...sessionMember, assigned_to: { principal: 'user:other', display_name: '别人' } })
  && !canOpenSeatSession(memberMine, sessionTeam, { ...sessionMember, assigned_to: null }));
ok('整形：坏的部门、团队、成员丢掉，不崩', t.departments.length === 1 && t.departments[0].teams.length === 1 && t.departments[0].teams[0].members.length === 2);
ok('整形：不是对象、不是数组都按空', J(teamsOf(null)) === '{"departments":[],"unclaimed":null,"can":null}' && teamsOf({ departments: 'x', unclaimed: 'y' }).unclaimed === null);
ok('管理员视图：应答里有「待认领的团队」这一栏才算（空数组也算）', !isAdminView(t) && isAdminView(teamsOf({ departments: [], unclaimed: [] })));
ok('团队状态：四种说法；原型链上的名字、不认识的不当状态', J(['active', 'lead-vacant', 'off-roster', 'unclaimed'].map((s) => teamStatusLabel(s).text)) === '["正常","负责人缺位","不在名册","待认领"]' && teamStatusLabel('toString').text === '状态未知' && teamStatusLabel(undefined).text === '状态未知');
ok('#1101 S1 负责人：领域负责人带上领域名；同一个人另外指定又是领域负责人只列一次、也带领域名；领域形状不对、没名字的不带', J(leadsOf({ leads: [{ principal: 'user:a', display_name: '甲', source: 'area', area: { id: 'ops', name: '运营' } }, { principal: 'user:b', display_name: '乙', source: 'explicit', area: { id: 'ops', name: '运营' } }, { principal: 'user:b', display_name: '乙', source: 'area', area: { id: 'ops', name: '运营' } }, { principal: 'user:c', display_name: '丙', source: 'area', area: { id: 'x' } }, { principal: 'user:d', display_name: '丁', source: 'area', area: 'ops' }] })) === '[{"name":"甲","viaDepartment":false,"viaArea":"运营"},{"name":"乙","viaDepartment":false,"viaArea":"运营"},{"name":"丙","viaDepartment":false},{"name":"丁","viaDepartment":false}]');
ok('负责人：去重，挂部门带来的标出来；没有显示名用标识去前缀', J(leadsOf(t.departments[0].teams[0])) === '[{"name":"张经理","viaDepartment":true},{"name":"li","viaDepartment":false}]');
ok('成员归谁用：分配给某人 / 团队公用', assignedText(t.departments[0].teams[0].members[0]) === '分配给 王' && assignedText(t.departments[0].teams[0].members[1]) === '团队公用');
ok('计数：成员不算总工；在办把总工也算上', J(teamCounts(t.departments[0].teams[0])) === '{"members":2,"active":6}');
ok('计数：非法或未上报的在办数使合计未知，不显示部分合计',
  teamCounts({ members: [member('a/1', { active_items: -3 }), member('a/2', { active_items: 4 })], router: null }).active === null);
const missing = teamsOf({ departments: [], unclaimed: [team({ members: [{ seat: 'a/1', queued: 2 }, member('a/2')] })] }).unclaimed[0];
ok('旧成员未上报与明确 0 分开，排队数单列', missing.members[0].active_items === null && missing.members[0].queued === 2 && missing.members[1].active_items === 0);
ok('成员名：只写名字、不带句柄；名字自带的句柄后缀去掉；没有名字才用句柄', memberLabel({ name: '小算', seat: 'ops/00000001' }) === '小算' && memberLabel({ name: '合成成员二 (0a1b2c3d)', seat: 'ops/0a1b2c3d' }) === '合成成员二' && memberLabel({ name: '合成成员三（0a1b2c3e）', seat: 'x' }) === '合成成员三' && memberLabel({ name: ' ', seat: 'ops/2' }) === 'ops/2' && memberLabel({ name: '（备用）', seat: 'x' }) === '（备用）');
ok('节点：有名字写名字；没有名字不写这一项，标识不出现', nodeLabel({ node_name: '合成节点甲' }) === '合成节点甲' && nodeLabel({}) === '' && nodeLabel({ node_name: '  ' }) === '' && teamsOf({ departments: [], unclaimed: [{ host: 'a1b2c3d4', team: '', node_name: ' 合成节点乙 ' }] }).unclaimed[0].node_name === '合成节点乙');
ok('团队名：画布名；没有名字的不露团队句柄和节点标识', teamTitle({ name: '合成运营', team: 'ops/canvas/合成运营' }) === '合成运营' && teamTitle({ name: '', team: '' }) === '不在画布里的成员' && teamTitle({ name: '', team: 'ops/12345' }) === '一个没有名字的团队');
ok('没有成员时：不在名册的说不在名册了，别的说还没有成员', /不在节点的名册里/.test(memberlessText({ status: 'off-roster', in_roster: false })) && /还没有成员/.test(memberlessText({ status: 'active', in_roster: true })));
const at = (v) => teamsOf({ departments: [], unclaimed: [{ host: 'a1b2c3d4', team: '', roster_received_at: v }] }).unclaimed[0].roster_at;
const T0 = Date.parse('2030-01-01T00:00:00Z');
ok('名册时刻：ISO 时刻、毫秒数的字符串都认；坏的、空的、null 不带', at('2030-01-01T00:00:00Z') === T0 && at(String(T0)) === T0 && at('不是时间') === undefined && at('') === undefined && at(null) === undefined);
ok('名册时刻：服务端的 sqlTime 写法「2030-01-01 06:00:00」（UTC、不带时区、空格）按 UTC 解析；不带 Z 的 T 写法也按 UTC；带时区的照它', new Date().getTimezoneOffset() === -480 && at('2030-01-01 06:00:00') === Date.UTC(2030, 0, 1, 6) && rosterAt('2030-01-01T06:00:00') === Date.UTC(2030, 0, 1, 6) && rosterAt('2030-01-01 06:00') === Date.UTC(2030, 0, 1, 6) && rosterAt('2030-01-01T14:00:00+08:00') === Date.UTC(2030, 0, 1, 6) && rosterAt('2030-01-01 06:00:00.5') === Date.UTC(2030, 0, 1, 6) + 500);
ok('名册停推：只照服务端的 roster_stale，页面不按阈值自己算（没给、不是 true 都不提醒，收到时刻再旧也不提醒）', rosterStaleText({ roster_at: T0, roster_stale: false, roster_stale_for: null }, T0 + 50 * 3600_000) === null && rosterStaleText({ roster_at: T0 }, T0 + 50 * 3600_000) === null
  && teamsOf({ departments: [{ id: 'd', teams: [{ host: 'h', team: 't', roster_stale: true }, { host: 'h', team: 'u', roster_stale: 'yes' }, { host: 'h', team: 'v' }] }] }).departments[0].teams.map((x) => x.roster_stale).join() === 'true,false,false');
ok('名册停推：停了多久用服务端的 roster_stale_for_minutes（不看收到时刻）；没停推的不带分钟数；坏的分钟数不收', rosterStaleText({ roster_at: T0, roster_stale: true, roster_stale_for: 75 }, T0 + 5 * 60_000) === '名册已 75 分钟没更新'
  && teamsOf({ departments: [{ id: 'd', teams: [{ host: 'h', team: 't', roster_stale: true, roster_stale_for_minutes: 90.7 }, { host: 'h', team: 'u', roster_stale: false, roster_stale_for_minutes: 90 }, { host: 'h', team: 'v', roster_stale: true, roster_stale_for_minutes: -1 }, { host: 'h', team: 'w', roster_stale: true, roster_stale_for_minutes: '90' }] }] }).departments[0].teams.map((x) => x.roster_stale_for).join() === '90,,,'
  && J(teamsOf({ departments: [], roster_stale_minutes: 30 })).includes('roster_stale_minutes') === false);
ok('名册停推：服务端没给分钟数时按收到时刻算；两样都没有只说停推了', rosterStaleText({ roster_at: T0, roster_stale: true, roster_stale_for: null }, T0 + 5 * 60_000) === '名册已 5 分钟没更新' && rosterStaleText({ roster_stale: true, roster_stale_for: null }, T0) === '节点的名册停推了');
ok('名册停推：按分钟、两小时以上按小时、两天以上按天', rosterStaleText({ roster_at: T0, roster_stale: true, roster_stale_for: 15 }, T0) === '名册已 15 分钟没更新' && rosterStaleText({ roster_at: T0, roster_stale: true, roster_stale_for: 119 }, T0) === '名册已 119 分钟没更新' && rosterStaleText({ roster_at: T0, roster_stale: true, roster_stale_for: 180 }, T0) === '名册已 3 小时没更新' && rosterStaleText({ roster_at: T0, roster_stale: true, roster_stale_for: 3000 }, T0) === '名册已 2 天没更新');
ok('人名：显示名优先，没有去前缀，空的给空串', personName({ principal: 'user:zhao', display_name: '' }) === 'zhao' && personName(null) === '');

const deps = departmentsOf({ departments: [{ id: 'ops', name: '运营部', lead: null, member_count: 3 }, { name: '缺标识' }] });
ok('部门列表：缺标识的丢掉；不是对象按空', deps.length === 1 && deps[0].member_count === 3 && departmentsOf('x').length === 0);
ok('团队按卡片呈现：打平已裁剪的分组，保留成员和负责人，不从待认领列表补进来', claimedTeams(t).length === 1 && claimedTeams(t)[0] === t.departments[0].teams[0] && claimedTeams(teamsOf({ departments: [{ id: 'blank' }], unclaimed: [team()] })).length === 0);
ok('空态：管理员可见待认领提示，其他用户只提示无可见团队', /待认领的团队/.test(emptyText(teamsOf({ departments: [], unclaimed: [] }), true)) && emptyText(teamsOf({ departments: [] }), false) === '还没有你能看到的团队。');
ok('空态：分组空但有待认领团队，或存在已认领团队时不提示空', emptyText(teamsOf({ departments: [], unclaimed: [team({ status: 'unclaimed', department: null })] }), true) === null && emptyText(t, false) === null);

ok('读不到：401 请先登录、403 不能查看、404 没上线、其余读不到', sourceProblem('团队', { status: 401 }).text.startsWith('请先登录') && /不能查看团队/.test(sourceProblem('团队', { status: 403 }).text) && sourceProblem('团队', { status: 404 }).type === 'info' && sourceProblem('团队', { status: 0 }).text === '读不到团队，稍后再试。' && sourceProblem('团队', { status: 200 }) === null);
ok('被拒：服务端的说法优先；只有代码不显示代码', actionProblem({ status: 409, body: { error: 'last_lead', message: '最后一个负责人不能直接移除' } }) === '最后一个负责人不能直接移除' && actionProblem({ status: 403, body: { error: 'not_team_lead' } }) === '你的账号现在不能做这一步。' && actionProblem({ status: 201, body: {} }) === null);
ok('部门负责人的提议确认后（#920）：带 drafted_grant_id 的说「已起草领域负责人授予，待你放行」，链到「谁能做什么」', approvedNotice({ proposal: {}, drafted_grant_id: 7 })?.text === DEPT_LEAD_DRAFTED && DEPT_LEAD_DRAFTED === '已起草领域负责人授予，待你放行' && approvedNotice({ drafted_grant_id: 7 })?.link === '/access');
ok('已有一条没结束的（skipped: already_open）：说没有另起草、去看那一条；被否决过照样起草的（refused_before_overridden）：说已起草并说之前的被否决过',
  /没有另起草/.test(approvedNotice({ drafted_grant_id: 3, skipped: 'already_open' })?.text ?? '') && !(approvedNotice({ drafted_grant_id: 3, skipped: 'already_open' })?.text ?? '').includes(DEPT_LEAD_DRAFTED)
  && (approvedNotice({ drafted_grant_id: 4, refused_before_overridden: true })?.text ?? '').startsWith(DEPT_LEAD_DRAFTED) && /被否决过/.test(approvedNotice({ drafted_grant_id: 4, refused_before_overridden: true })?.text ?? ''));
ok('别的提议（没有 drafted_grant_id，或者不是数字）：不另提示', approvedNotice({ proposal: { status: 'approved' } }) === null && approvedNotice({ drafted_grant_id: '7' }) === null && approvedNotice(null) === null);
ok('确认被拒：409 area_not_migrated 才给去「领域」页的链接；照服务端的说法（actionProblem 原样给 message）', needsMigration({ status: 409, body: { error: 'area_not_migrated', message: '合成：先迁' } }) && !needsMigration({ status: 409, body: { error: 'state' } }) && !needsMigration({ status: 200, body: {} })
  && actionProblem({ status: 409, body: { error: 'area_not_migrated', message: '合成：先迁成领域' } }) === '合成：先迁成领域');
ok('建部门：名称必填、≤64；标识按服务端同一条；不能和已有的重复', newDeptProblem('ops-2', '运营二部', deps) === null && /部门名称/.test(newDeptProblem('x', ' ', deps)) && /小写字母开头/.test(newDeptProblem('2ops', '某部', deps)) && /小写字母开头/.test(newDeptProblem('Ops', '某部', deps)) && /已经有部门在用/.test(newDeptProblem('ops', '某部', deps)) && /最多 64/.test(newDeptProblem('ok', '长'.repeat(65), deps)));
ok('说法里没有开发用语', [emptyText(teamsOf({ departments: [] }), [], true), sourceProblem('团队', { status: 500 }).text, actionProblem({ status: 500, body: null })].every((s) => !/接口|字段|暂无数据|待实现|principal|seat/.test(s)));

// 关系确认制（#638）：提议不当成已生效；按钮照服务端的 can
{
  const pv = teamsOf({ can: { claim: false, propose_claim: true, add_lead: false, propose_lead: true, manage_departments: true },
    departments: [{ id: 'ops', name: '运营部', lead: null, pending_lead: { id: 3, principal: 'user:li', department: 'ops', confirm_by_text: '属主' }, teams: [team({ pending_leads: [{ id: 4, principal: 'user:li', department: null, confirm_by_text: '属主' }, { bad: 1 }] })] }],
    unclaimed: [{ host: 'a1b2c3d4', team: 'ops/canvas/别队', pending_claim: { id: 5, principal: null, department: 'ops', confirm_by_text: '管理层或接收部门的负责人' } }, { host: 'a1b2c3d4', team: 'ops/canvas/又一队', pending_claim: null }] });
  ok('整形：can 照服务端（缺的、不是 true 的都当假）；没有 can 是 null（老应答）', J(pv.can) === J({ claim: false, propose_claim: true, add_lead: false, propose_lead: true, manage_departments: true }) && teamsOf({ departments: [] }).can === null);
  ok('整形：待确认的认领、团队负责人、部门负责人带上；坏的丢掉；没有的是 null',
    pv.unclaimed[0].pending_claim?.id === 5 && pv.unclaimed[1].pending_claim === null && pv.departments[0].pending_lead?.principal === 'user:li' && pv.departments[0].teams[0].pending_leads.length === 1);
  ok('「已提出，等〈谁〉确认」：谁照服务端给的；没给写「业务侧」', pendingText({ confirm_by_text: '属主' }) === '已提出，等属主确认' && pendingText({ confirm_by_text: '' }) === '已提出，等业务侧确认'
    && pendingText(teamsOf({ departments: [], unclaimed: [{ host: 'a1b2c3d4', team: 'x', pending_claim: { id: 1 } }] }).unclaimed[0].pending_claim) === '已提出，等业务侧确认');
  ok('写操作的应答：202 带提议、建部门带 lead_proposal 都是「已提出」；直接生效的（200、201 不带提议）不是',
    proposedText({ status: 202, body: { ok: true, proposed: true, proposal: { id: 1, confirm_by_text: '管理层或接收部门的负责人' } } }) === '已提出，等管理层或接收部门的负责人确认'
    && proposedText({ status: 201, body: { department: {}, lead_proposal: { id: 2, confirm_by_text: '属主' } } }) === '已提出，等属主确认'
    && proposedText({ status: 200, body: { ok: true, changed: true } }) === null && proposedText({ status: 201, body: { department: {} } }) === null && proposedText({ status: 202, body: null }) === null);
}

// ---------- 关系的提议 ----------
const P = (id, kind, more = {}) => ({ id, kind, status: 'pending', department_id: 'synthetic-ops', host: 'a1b2c3d4', team: 'ops/canvas/合成运营', principal_id: 'user:yi', proposed_by: 'admin-token', proposed_at: 1000 + id, confirm_by_text: '管理层或接收部门的负责人', can_approve: false, approve_denied_text: null, can_reject: false, ...more });
const props = proposalsOf({ proposals: [P(1, 'team-claim', { can_approve: true, can_reject: true }), P(2, 'team-lead', { mine: true, can_reject: true, confirm_by_text: '属主' }), P(3, 'dept-lead', { approve_denied_text: '只有属主能放行', can_reject: true }), P(4, 'team-claim', { status: 'approved' }), P(5, 'weird'), { id: 'x' }] });
ok('提议整形：can_approve、can_reject、mine 只认真正的布尔真（字符串 \'true\'、数字 1 都当不是）', (() => { const q = proposalsOf({ proposals: [P(31, 'team-claim', { can_approve: 'true', can_reject: 1, mine: 'true' }), P(32, 'team-claim', { can_approve: 1 })] }); return q[0].can_approve === false && q[0].can_reject === false && q[0].mine === null && q[1].can_approve === false && proposalGroups(q).forMe.length === 0 && rejectLabel(q[0]) === null; })());
ok('提议整形：只留待确认的、种类认得的；mine 没给是 null', props.length === 3 && props[0].mine === null && props[1].mine === true && props[2].approve_denied_text === '只有属主能放行');
const kn = knownNames(teamsOf({ departments: [{ id: 'synthetic-ops', name: '合成运营部', teams: [] }], unclaimed: [{ host: 'a1b2c3d4', team: 'ops/canvas/合成运营', name: '合成运营' }] }), [], [{ id: 'user:yi', name: '乙主管' }]);
ok('提议怎么说：认领、团队负责人、部门负责人；名字取页面已有的', proposalTitle(props[0], kn) === '把「合成运营」挂到「合成运营部」' && proposalTitle(props[1], kn) === '让 乙主管 做「合成运营」的负责人' && proposalTitle(props[2], kn) === '让 乙主管 做「合成运营部」的负责人');
const none = knownNames(teamsOf({ departments: [] }), null, []);
ok('名字页面也不知道时写人话，不露标识；服务端给了名字就用服务端的', proposalTitle(props[0], none) === '把「一个团队」挂到「一个部门」' && proposalTitle(props[1], none) === '让 一位同事 做「一个团队」的负责人' && proposalTitle(proposalsOf({ proposals: [P(9, 'team-claim', { team_name: '服务端团队', department_name: '服务端部门' })] })[0], none) === '把「服务端团队」挂到「服务端部门」');
ok('谁提的：服务端的名字；管理口令写「管理员」，本机命令行写「本机命令行」；对不到人写「一位同事」', proposerText(props[0], none) === '管理员' && proposerText(proposalsOf({ proposals: [P(9, 'team-claim', { proposed_by: 'cli' })] })[0], none) === '本机命令行' && proposerText(proposalsOf({ proposals: [P(9, 'team-claim', { proposed_by: 'user:zz' })] })[0], none) === '一位同事' && proposerText(proposalsOf({ proposals: [P(9, 'team-claim', { proposed_by_name: '丙' })] })[0], none) === '丙');
const g = proposalGroups(props);
ok('分组：能确认的进「等你确认」，自己提的进「你提的」（能确认也不进前一组），其余进「别的」', J(g.forMe.map((p) => p.id)) === '[1]' && J(g.mine.map((p) => p.id)) === '[2]' && J(g.others.map((p) => p.id)) === '[3]' && proposalGroups(proposalsOf({ proposals: [P(7, 'team-claim', { mine: true, can_approve: true })] })).forMe.length === 0);
ok('驳回按钮：自己提的叫「撤回」，别人提的叫「驳回」，服务端说不能就不出', rejectLabel(props[1]) === '撤回' && rejectLabel(props[0]) === '驳回' && rejectLabel(proposalsOf({ proposals: [P(8, 'team-claim')] })[0]) === null);
const dec = proposalsOf({ proposals: [
  P(41, 'team-claim', { status: 'rejected', outcome: 'expired', outcome_reason: '部门已经不在了', mine: true, decided_by_name: '系统' }),
  P(42, 'team-lead', { status: 'rejected', outcome: 'rejected', outcome_reason: '人选再议', mine: true }),
  P(43, 'team-lead', { status: 'rejected', outcome: 'withdrawn', mine: true }),
  P(44, 'team-claim', { status: 'approved', outcome: 'approved', mine: true }),
  P(45, 'team-claim', { status: 'approved', outcome: 'approved' }),
  P(46, 'team-claim', { status: 'rejected', mine: true }),
  P(47, 'team-claim', { outcome: 'weird', mine: true }),
  P(48, 'team-claim', { mine: true, can_reject: true }),
] });
ok('结局：处理过的只留自己提的、服务端给了结局的；别人的、没给结局的、结局不认得的都不列', J(dec.map((p) => p.id)) === '[41,42,43,44,48]');
const gd = proposalGroups(dec);
ok('你提的：待确认的在前，处理过的在后；别的两组只有待确认的', J(gd.mine.map((p) => p.id)) === '[48,41,42,43,44]' && gd.forMe.length === 0 && gd.others.length === 0);
ok('结局怎么说：失效叫「失效」不叫驳回；被驳回、已撤回、已确认；按 outcome 判，不看处理人', J(dec.slice(0, 4).map((p) => outcomeLabel(p).text)) === '["失效","被驳回","已撤回","已确认"]' && outcomeLabel(dec[4]).text === '待确认');
ok('结局的原因：失效、驳回写服务端的原因；撤回没给原因不写；失效没给原因写一句兜底；已确认不写', outcomeReasonText(dec[0]) === '原因：部门已经不在了' && outcomeReasonText(dec[1]) === '原因：人选再议' && outcomeReasonText(dec[2]) === null && outcomeReasonText({ outcome: 'expired', outcome_reason: null }) === '原因：没有人否决，已经不能确认了' && outcomeReasonText(dec[3]) === null);
ok('处理过的不出撤回、驳回（就算 can_reject 写成真）', rejectLabel({ ...dec[0], can_reject: true }) === null && rejectLabel(dec[4]) === '撤回');
ok('认领按钮照 can：能直接认领写「认领」，只能提议写「提议认领」，都不能不出；没给 can 照旧「认领」', claimButtonText({ claim: true, propose_claim: false }) === '认领' && claimButtonText({ claim: false, propose_claim: true }) === '提议认领' && claimButtonText({ claim: false, propose_claim: false }) === null && claimButtonText(null) === '认领');
ok('认领只是提议、选了负责人：补一句负责人等认领确认后再指定', /负责人等认领确认后再指定/.test(LEAD_SKIPPED_TEXT) && teamKey('a', 'b') !== teamKey('ab', ''));

// ---------- 成员分配（规范 14 第二节）----------
const asg = teamsOf({ departments: [{ id: 'ops', name: '运营部', teams: [
  team({ can_assign: true, assign_denied_text: null, assignable: [{ principal: 'user:wang', display_name: '王' }, { principal: 'user:zhao', display_name: '赵' }, { principal: 'user:wang', display_name: '王' }, { bad: 1 }, { principal: 'user:li', display_name: '' }],
    members: [member('ops/00000001', { name: '小算', assigned_to: { principal: 'user:wang', display_name: '王' } }), member('ops/00000002', { name: '小记' })], router: member('ops/r', { router: true }) }),
  team({ team: 'ops/canvas/另一个', can_assign: false, assign_denied_text: '只有这个团队的负责人或管理层能分配、收回成员', assignable: [{ principal: 'user:wang', display_name: '王' }], members: [member('ops/00000003')] }),
  team({ team: 'ops/canvas/没给', members: [member('ops/00000004')] }),
] }] }).departments[0].teams;
ok('整形：can_assign 只认 true；不能分配时不收 assignable（服务端给了也丢）；说法原样留', asg[0].can_assign === true && asg[1].can_assign === false && asg[2].can_assign === false
  && asg[1].assignable.length === 0 && asg[2].assignable.length === 0 && asg[1].assign_denied_text === '只有这个团队的负责人或管理层能分配、收回成员' && asg[2].assign_denied_text === null);
ok('整形：assignable 里坏的丢掉', asg[0].assignable.length === 4);
ok('操作：团队公用的出「分配给…」，已分配的出「改派」「收回」', J(assignOps(asg[0], asg[0].members[1])) === '{"assign":true,"reassign":false,"unassign":false}' && J(assignOps(asg[0], asg[0].members[0])) === '{"assign":false,"reassign":true,"unassign":true}');
ok('操作：总工不分配（不论当总工传进来、还是成员上标了 router）', J(assignOps(asg[0], asg[0].router, true)) === '{"assign":false,"reassign":false,"unassign":false}' && !assignOps(asg[0], member('x', { router: true })).assign);
ok('操作：can_assign 不是真、没给、团队待认领，一个都不出', J([assignOps(asg[1], asg[1].members[0]), assignOps(asg[2], asg[2].members[0]), assignOps({ ...asg[0], status: 'unclaimed' }, asg[0].members[1])].map((o) => o.assign || o.reassign || o.unassign)) === '[false,false,false]');
ok('选人：去重、按名字排；没显示名的用标识去前缀', J(assigneeOptions(asg[0], asg[0].members[1]).map((o) => o.label)) === J(['li', '王', '赵'].sort((a, b) => a.localeCompare(b, 'zh-CN'))));
ok('选人：改派时去掉现在归的那个人', !assigneeOptions(asg[0], asg[0].members[0]).some((o) => o.value === 'user:wang') && assigneeOptions(asg[0], asg[0].members[0]).length === 2);
ok('办成的说法：分配、改派直接生效写「已分配给」「已改派给」，是成功；回 202 照提议说，是提示、不当成已生效',
  J(assignDoneText('assign', '小记', '赵', { status: 201, body: { ok: true, id: 3 } })) === J({ kind: 'success', text: '「小记」已分配给 赵。' })
  && J(assignDoneText('reassign', '小算', '赵', { status: 200, body: { ok: true, changed: true, id: 4, from: 'user:wang' } })) === J({ kind: 'success', text: '「小算」已改派给 赵。' })
  && J(assignDoneText('assign', '小记', '赵', { status: 202, body: { ok: true, proposed: true, proposal: { id: 9, confirm_by_text: '业务侧负责人' } } })) === J({ kind: 'info', text: '「小记」分配给 赵：已提出，等业务侧负责人确认。' }));
ok('收回的说法：收回了写回到团队公用（成功）；本来就没分配（removed=false）照实说（提示）', assignDoneText('unassign', '小算', '', { status: 200, body: { ok: true, removed: true } }).text.includes('现在是团队公用') && J(assignDoneText('unassign', '小算', '', { status: 200, body: { ok: true, removed: false } })) === J({ kind: 'info', text: '「小算」本来就是团队公用。' }));
ok('收回的确认：照实说变成团队公用，分给他期间接手的事他照样看得到，之后的不算他的', unassignConfirmText('小算', '丙') === '收回后「小算」变成团队公用，由总工分派。它分给 丙 期间接手的事，丙 照样看得到；收回之后再接的事，不再算 丙 的。');
ok('名册过期：正常的团队改标「名册过期」（提醒色），不和「名册已 N 天没更新」打架；别的状态照旧', J(teamStatusLabel('active', true)) === J({ text: '名册过期', tone: 'warning' }) && teamStatusLabel('active', false).text === '正常' && teamStatusLabel('lead-vacant', true).text === '负责人缺位' && teamStatusLabel('active').text === '正常');
ok('系统管理员头卡上的一句：分配归负责人或管理层', ASSIGN_BY_TEXT === '成员分配由团队负责人或管理层做');
ok('收回回 202：照提议说（提示），不说已收回', J(assignDoneText('unassign', '小算', '', { status: 202, body: { ok: true, proposed: true, proposal: { id: 5, confirm_by_text: '管理层' } } })) === J({ kind: 'info', text: '收回「小算」已提出，等管理层确认。' }));
ok('一步改派：本来就分给这个人（changed=false）照实说，是提示；原来没人分着（from=null）写「已分配给」', J(assignDoneText('reassign', '小算', '赵', { status: 200, body: { ok: true, changed: false, id: 4, from: 'user:zhao' } })) === J({ kind: 'info', text: '「小算」本来就分给 赵。' })
  && J(assignDoneText('reassign', '小算', '赵', { status: 200, body: { ok: true, changed: true, id: 5, from: null } })) === J({ kind: 'success', text: '「小算」已分配给 赵。' }));
ok('改派前的说明：一步办完，事项归属和收回同一个口径', reassignHintText('丙') === '现在分给 丙。改派一步办完：分给 丙 期间接手的事，丙 照样看得到；改派之后再接的事，算新的人的。');
{
  const pg = teamsOf({ departments: [{ id: 'ops', name: '运营部', lead: { principal: 'user:zhang', display_name: '张经理', grant: 'missing' }, teams: [team({ lead_pending_grant: { principal: 'user:zhang', display_name: '张经理' } })] },
    { id: 'rd', name: '研发部', lead: { principal: 'user:li', display_name: '', grant: 'active' }, teams: [team({ lead_pending_grant: 'x' })] }, { id: 'qa', name: '质检部', lead: { principal: 'user:qian', display_name: '钱' }, teams: [] }] });
  ok('部门负责人待属主放行（grant=missing）：写「（待属主放行权限）」，不当成负责人；已放行、没给 grant（旧应答）照常写', deptLeadText(pg.departments[0].lead) === '负责人 张经理（待属主放行权限）' && deptLeadText(pg.departments[1].lead) === '负责人 li' && deptLeadText(pg.departments[2].lead) === '负责人 钱' && deptLeadText(null) === '部门还没有负责人'
    && departmentsOf({ departments: [{ id: 'ops', name: '运营部', lead: { principal: 'user:zhang', display_name: '张经理', grant: 'missing' } }] })[0].lead.pending === true);
  const taken = departmentsOf({ departments: [{ id: 'ops', name: '运营部', lead: { principal: 'user:zhang', display_name: '张经理', grant: 'superseded' } }] })[0].lead;
  ok('部门授予已收口、他是同标识领域负责人（grant=superseded）：写「（权限按领域负责人）」，不写待放行', taken.pending === false && taken.superseded === true && deptLeadText(taken) === '负责人 张经理（权限按领域负责人）');
  ok('团队上的 lead_pending_grant：头卡补一句「部门负责人 X（待属主放行权限）」；不是人（形状不对）、没给的不写', leadPendingGrantText(pg.departments[0].teams[0]) === '部门负责人 张经理（待属主放行权限）' && leadPendingGrantText(pg.departments[1].teams[0]) === null && leadPendingGrantText(teamsOf({ departments: [{ id: 'd', teams: [team()] }] }).departments[0].teams[0]) === null);
}
ok('分配被拒：服务端的说法原样给（409 已分给别人、422 不是启用的人、403 不是负责人）', actionProblem({ status: 409, body: { error: 'seat_assigned', message: '这个成员已经分给 user:wang，先收回再分' } }) === '这个成员已经分给 user:wang，先收回再分' && actionProblem({ status: 403, body: { error: 'not_team_lead' } }) === '你的账号现在不能做这一步。');

// #1101 多领域与整包提议视图逻辑
{
  const parsedAreas = areasOf({ areas: [{ id: 'ops', name: '运营', status: 'active' }, { id: 'fin', name: '财务', status: 'pending-lead' }, { id: 'old', name: '已撤', status: 'retired' }] });
  ok('#1101 areasOf：过滤已撤领域，保留 active 与 pending-lead', J(parsedAreas.map((a) => a.id)) === '["ops","fin"]');
  const multi = teamsOf({
    departments: [
      { id: 'ops', name: '运营', teams: [team({ areas: [{ id: 'ops', name: '运营', primary: true }, { id: 'fin', name: '财务', primary: false }], leads: [{ principal: 'user:a', display_name: '甲', source: 'area', area: { id: 'fin', name: '财务' } }] })] },
      { id: 'fin', name: '财务', teams: [team({ collaborative: true, areas: [{ id: 'ops', name: '运营', primary: true }, { id: 'fin', name: '财务', primary: false }] })] },
    ],
  });
  const grp = claimedAreaGroups(multi);
  ok('#1101 多领域分组与协作标记：主领域无协作标，协作领域带协作标，且 teamOf 保留 leads[].area',
    grp.grouped === true && grp.groups.length === 2 && grp.groups[0].teams[0].collaborative === false && grp.groups[1].teams[0].collaborative === true
    && multi.departments[0].teams[0].leads[0].area?.name === '财务' && claimedAreaGroups(t).grouped === false);
  const bundled = proposalsOf({
    proposals: [
      P(61, 'team-claim', { areas: [{ id: 'ops', name: '运营', primary: true }, { id: 'fin', name: '财务', primary: false }], leads: [{ principal: 'user:a', display_name: '甲' }, { principal: 'user:b', display_name: '乙' }] }),
      P(62, 'team-area-add', { department_id: 'fin', department_name: '财务' }),
    ],
  });
  ok('#1101 提议标题：整包认领列出主/协作领域与多位负责人，协作领域添加单列标题',
    proposalTitle(bundled[0], kn) === '把「合成运营」挂到「运营（主）、财务（协作）」并指定负责人 甲、乙'
    && proposalTitle(bundled[1], kn) === '把「合成运营」协作挂到「财务」');
}
{
  const hostA = 'a1b2c3d4';
  const hostB = 'b2c3d4e5';
  const tA = team({ host: hostA, team: 'ops/canvas/合成运营', status: 'active', can_assign: true });
  const tB = team({ host: hostB, team: 'ops/canvas/合成二组', status: 'active', can_assign: true });
  const m1 = member('ops/00000001', { seat_id: 's-1', name: '小算', assigned_to: { principal: 'user:wang', display_name: '王' } });
  const m2 = member('ops/00000002', { seat_id: 's-2', name: '小核', assigned_to: { principal: 'user:wang', display_name: '王' } });
  const mOther = member('ops/00000003', { seat_id: 's-3', name: '小张', assigned_to: { principal: 'user:zhang', display_name: '张' } });
  const mUnassigned = member('ops/00000004', { seat_id: 's-4', name: '公用' });
  const mRouter = member('ops/00000005', { seat_id: 's-5', name: '总工', router: true, assigned_to: { principal: 'user:wang', display_name: '王' } });
  const mineNone = {
    principal: 'user:wang',
    teams: [],
    members: [
      { host: hostA, team: tA.team, seat: m1.seat, seat_id: m1.seat_id, name: '小算 (00000001)' },
      { host: hostA, team: tA.team, seat: m2.seat, seat_id: m2.seat_id, name: '小核' },
    ],
  };
  const mineMarked = {
    principal: 'user:wang',
    teams: [],
    members: [
      { host: hostA, team: tA.team, seat: m1.seat, seat_id: m1.seat_id, name: '小算 (00000001)', assistant: true },
      { host: hostA, team: tA.team, seat: m2.seat, seat_id: m2.seat_id, name: '小核' },
    ],
  };

  ok('#1107 isMyAssistant：仅对本人已分配且 mine 中 assistant=true 的精确席位为真；改派给别人或 seat_id 不符为假',
    isMyAssistant(mineMarked, tA, m1) === true
      && isMyAssistant(mineMarked, tA, m2) === false
      && isMyAssistant(mineMarked, tA, { ...m1, seat_id: 'other-id' }) === false
      && isMyAssistant(mineMarked, tA, { ...m1, assigned_to: { principal: 'user:zhang', display_name: '张' } }) === false
      && isMyAssistant(mineNone, tA, m1) === false);

  ok('#1107 myAssistantOnHost：按节点返回已标助理并去掉句柄后缀；其它节点返回 null',
    myAssistantOnHost(mineMarked, hostA)?.name === '小算'
      && myAssistantOnHost(mineMarked, hostA)?.seat_id === 's-1'
      && myAssistantOnHost(mineMarked, hostB) === null
      && myAssistantOnHost(mineNone, hostA) === null);

  ok('#1107 assistantOps：本人无助理时可点设为我的助理；已标出取消助理；同节点第二席位置灰并写明原助理',
    J(assistantOps(tA, m1, mineNone)) === J({ show: true, action: 'mark', disabled: false, disabledReason: null })
      && J(assistantOps(tA, m1, mineMarked)) === J({ show: true, action: 'unmark', disabled: false, disabledReason: null })
      && assistantOps(tA, m2, mineMarked).show === true
      && assistantOps(tA, m2, mineMarked).action === 'mark'
      && assistantOps(tA, m2, mineMarked).disabled === true
      && String(assistantOps(tA, m2, mineMarked).disabledReason).includes('小算')
      && assistantOps(tB, m2, mineMarked).disabled === false);

  ok('#1107 assistantOps 守卫：未分配、总工、无 can_assign、待认领/换节点、功能关闭一律隐藏（分给别人的席位见 B 片）',
    !assistantOps(tA, mUnassigned, mineMarked).show
      && !assistantOps(tA, mRouter, mineMarked).show
      && !assistantOps(tA, m1, mineMarked, true).show
      && !assistantOps({ ...tA, can_assign: false }, m1, mineMarked).show
      && !assistantOps({ ...tA, status: 'unclaimed' }, m1, mineMarked).show
      && !assistantOps({ ...tA, status: 'node-changed' }, m1, mineMarked).show
      && !assistantOps(tA, m1, mineMarked, false, true).show);

  ok('#1107 isAssistantMarkDisabled 与 assistantProblem：404 开关关闭与 409 同节点已有助理给中文说明',
    isAssistantMarkDisabled({ status: 404, body: { error: 'assistant_mark_disabled' } }) === true
      && isAssistantMarkDisabled({ status: 404, body: { error: 'not_found' } }) === false
      && String(assistantProblem({ status: 404, body: { error: 'assistant_mark_disabled' } })).includes('未启用')
      && String(assistantProblem({ status: 409, body: { code: 'assistant_already_marked', message: '这位员工在这个节点上已有标记为助理的席位' } })).includes('已有标记为助理')
      && String(assistantProblem({ status: 409, body: { code: 'assistant_already_marked' } })).includes('每人每节点最多一个')
      && assistantProblem({ status: 200, body: { ok: true } }) === null);

  ok('#1107 assistantDoneText：生效为 success，幂等未变化为 info',
    assistantDoneText(true, '小算', { status: 200, body: { ok: true, changed: true } }).kind === 'success'
      && assistantDoneText(false, '小算', { status: 200, body: { ok: true, changed: true } }).text.includes('取消')
      && assistantDoneText(true, '小算', { status: 200, body: { ok: true, changed: false } }).kind === 'info'
      && assistantDoneText(false, '小算', { status: 200, body: { ok: true, changed: false } }).kind === 'info');
}

// ---------- #1107 B：负责人、管理层看见并标记分配给别人的助理 ----------
{
  const { assistantMarkLabel, teamsOf: shapeTeams } = await import('../web/src/team-view.ts');
  const hostA = 'a1b2c3d4';
  const zhang = { principal: 'user:zhang', display_name: '张' };
  const leadMine = { principal: 'user:lead', teams: [], members: [] };
  const z1 = member('ops/00000011', { seat_id: 's-11', name: '小甲', assigned_to: zhang });
  const z2 = member('ops/00000012', { seat_id: 's-12', name: '小乙', assigned_to: zhang });
  const z1m = { ...z1, assistant: true };
  const tLead = team({ host: hostA, can_assign: true, members: [z1, z2] });
  const tLeadMarked = team({ host: hostA, can_assign: true, members: [z1m, z2] });

  const parsed = shapeTeams({ departments: [{ id: 'ops', name: '运营部', teams: [team({ members: [{ ...z1, assistant: true }, { ...z2, assistant: 'true' }, { ...member('ops/13', { seat_id: 's-13' }), assistant: 1 }] })] }] });
  const pm = parsed.departments[0].teams[0].members;
  ok('#1107 B 整形：只认 assistant === true，其余写法不带这个字段', pm[0].assistant === true && !('assistant' in pm[1]) && !('assistant' in pm[2]));

  ok('#1107 B assistantOps：负责人看分给别人的席位，没标时可设、已标时可取消',
    J(assistantOps(tLead, z1, leadMine)) === J({ show: true, action: 'mark', disabled: false, disabledReason: null })
      && J(assistantOps(tLeadMarked, z1m, leadMine)) === J({ show: true, action: 'unmark', disabled: false, disabledReason: null }));
  const twin = assistantOps(tLeadMarked, z2, leadMine);
  ok('#1107 B assistantOps：同一个人在本团队已有助理席位时，另一个席位置灰并写明原助理',
    twin.show && twin.action === 'mark' && twin.disabled && String(twin.disabledReason).includes('张') && String(twin.disabledReason).includes('小甲'));
  ok('#1107 B assistantOps 守卫：没有分配权、待认领、换节点、功能关闭、总工、未分配仍隐藏',
    !assistantOps({ ...tLeadMarked, can_assign: false }, z1m, leadMine).show
      && !assistantOps({ ...tLeadMarked, status: 'unclaimed' }, z1m, leadMine).show
      && !assistantOps({ ...tLeadMarked, status: 'node-changed' }, z1m, leadMine).show
      && !assistantOps(tLeadMarked, z1m, leadMine, false, true).show
      && !assistantOps(tLeadMarked, z1m, leadMine, true).show
      && !assistantOps(tLeadMarked, member('ops/14', { seat_id: 's-14' }), leadMine).show);
  ok('#1107 B 按钮字与提示：分给别人写「设为张的助理」「已将…标为张的助理」；本人名下仍是「我的助理」',
    assistantMarkLabel(z1, leadMine) === '设为张的助理'
      && assistantMarkLabel(z1, { principal: 'user:zhang' }) === '设为我的助理'
      && assistantDoneText(true, '小甲', { status: 200, body: { changed: true } }, '张').text === '已将「小甲」标为张的助理'
      && assistantDoneText(true, '小甲', { status: 200, body: { changed: false } }, '张').text === '「小甲」已经是张的助理'
      && assistantDoneText(true, '小甲', { status: 200, body: { changed: true } }).text === '已将「小甲」标为我的助理');

  // 执行真实 Team.tsx 的 MemberCard：守住标签、按钮字和提交后的提示是否接上
  const { createRequire } = await import('node:module');
  const { readFileSync } = await import('node:fs');
  const vm = (await import('node:vm')).default;
  const teamView = await import('../web/src/team-view.ts');
  const aiStaff = await import('../web/src/ai-staff-view.ts');
  const ts = createRequire(new URL('../web/package.json', import.meta.url))('typescript');
  const src = readFileSync(new URL('../web/src/pages/team/Team.tsx', import.meta.url), 'utf8') + '\nexports.__MemberCard = MemberCard;\n';
  const jsx = (type, props) => ({ type, props: props ?? {} });
  const said = [];
  const posted = [];
  const modules = {
    react: { useState: (i) => [typeof i === 'function' ? i() : i, () => {}], useEffect() {}, useMemo: (fn) => fn(), useCallback: (fn) => fn },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-router-dom': { Link: 'Link' },
    antd: { ...Object.fromEntries(['Alert', 'Button', 'Dropdown', 'Empty', 'Input', 'Modal', 'Select', 'Skeleton', 'Tag', 'Tooltip'].map((n) => [n, n])), App: { useApp: () => ({ message: { open: (o) => said.push(o.content) } }) } },
    '@ant-design/icons': { DownOutlined: 'DownOutlined' },
    '../../components/WmPage': { default: 'WmPage' }, '../../components/RelTime': { default: 'RelTime' }, './SeatSessionDrawer': { default: 'SeatSessionDrawer' }, './DshConversationDrawer': { default: 'DshConversationDrawer', dshConversationOn: () => false },
    '../../api': new Proxy({}, { get: (_t, k) => k === 'setTeamSeatAssistant' ? async (...a) => { posted.push(a); return { status: 200, body: { ok: true, changed: true } }; } : () => { throw Error('HTTP is outside this fixture'); } }),
    '../../seat-session': { canOpenSeatSession: () => false, getSeatSessionRelations: async () => null },
    '../../cordis-shell/ShellContext': { useDialog: () => ({ open: false, params: null, show() {}, close() {} }) },
    '../../admin-token': { subscribeAdminToken: () => () => {} },
    '../../cordis-shell/ShellContext': { useDialog: () => ({ open: false, params: null, show: () => {}, close: () => {}, update: () => {} }) },
    '../../ai-staff-view': aiStaff,
    '../../team-view': teamView,
  };
  const exp = {};
  vm.runInNewContext(ts.transpile(src, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX }), {
    exports: exp, URLSearchParams, Date, require: (n) => { if (!(n in modules)) throw Error('unexpected import: ' + n); return modules[n]; },
  });
  // 研究 10.2 R3：设助理、分配、改派、收回收进行尾的「更多」（Dropdown 的 menu.items），往下找时把菜单项的 label 也算进去
  const walk = (r) => Array.isArray(r) ? r.flatMap(walk) : r && typeof r === 'object' ? [r, ...walk(r.props?.children), ...walk((r.props?.menu?.items ?? []).map((i) => i.label))] : [];
  /** 菜单里带这个 testid 的那一项（回调和置灰挂在菜单项上） */
  const itemOf = (tree, testid) => tree.filter((n) => n.type === 'Dropdown').flatMap((n) => n.props.menu.items).find((i) => walk(i.label).some((x) => x.props?.['data-testid'] === testid));
  const say = (r) => Array.isArray(r) ? r.map(say).join('') : r && typeof r === 'object' ? say(r.props?.children) : typeof r === 'string' || typeof r === 'number' ? String(r) : '';
  const card = (t, m) => walk(exp.__MemberCard({ m, t, mine: leadMine, onDone: () => {} }));
  const marked = card(tLeadMarked, z1m);
  const otherTag = marked.find((n) => n.props?.['data-testid'] === 'team-assistant-other-tag');
  ok('#1107 B 页面实际渲染：已标的席位写「张的助理」并给取消按钮，不写「我的助理」',
    say(otherTag) === '张的助理' && marked.some((n) => n.props?.['data-testid'] === 'team-assistant-unmark')
      && !marked.some((n) => n.props?.['data-testid'] === 'team-assistant-tag'));
  const plain = card(tLead, z1);
  const markBtn = plain.find((n) => n.props?.['data-testid'] === 'team-assistant-mark');
  ok('#1107 B 页面实际渲染：没标的席位不出标签，按钮写「设为张的助理」',
    say(markBtn) === '设为张的助理' && !plain.some((n) => n.props?.['data-testid'] === 'team-assistant-other-tag'));
  itemOf(plain, 'team-assistant-mark').onClick();
  await new Promise((r) => setTimeout(r, 0));
  ok('#1107 B 页面实际回调：提交原席位与 true，提示写「标为张的助理」',
    J(posted.at(-1)) === J([hostA, tLead.team, z1.seat, z1.seat_id, true]) && said.at(-1) === '已将「小甲」标为张的助理');
  const twinCard = card(tLeadMarked, z2);
  ok('#1107 B 页面实际渲染：同一人第二个席位「更多」里的这一项置灰', itemOf(twinCard, 'team-assistant-mark')?.disabled === true);
}

console.log(`\nteam-ui-unit: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
