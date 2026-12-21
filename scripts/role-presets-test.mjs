#!/usr/bin/env node
// ci-suite: identity
/**
 * 角色预设（单测）：十一个内置预设在判定里各自能做什么——尤其是两处有意的改变：
 *   · 系统管理员默认不看业务数据（系统域的读写管，各处的管理类）；
 *   · 管理层有全公司的读、写、决定，没有管理类。
 * 还有：域两张清单盖住全部已登记动作；访客授予必须有期限；AI 员工只授予非人；管理口令照系统管理员加管理层算（今天的原样）。
 * 只用临时数据目录，动作清单取仓库里的快照（surfaces/actions.json），不起服务、不访问任何外部系统。
 *   node scripts/role-presets-test.mjs              测本仓库
 *   node scripts/role-presets-test.mjs --root DIR   测另一棵目录树
 */
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { legacyGrantIn, deptGrantRows } from './lib/legacy-dept-seed.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = process.argv.indexOf('--root');
const ROOT = resolve(arg >= 0 ? process.argv[arg + 1] : join(HERE, '..'));
const OUT = join(HERE, '..', 'tmp', `role-presets-${process.pid}-${Date.now().toString(36)}`);
const at = (p) => pathToFileURL(join(ROOT, p)).href;

let pass = 0, fail = 0;
const check = (ok, label, detail = '') => { if (ok) pass++; else fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${ok || !detail ? '' : `（${detail}）`}`); };
const show = (v) => JSON.stringify(v);

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
process.env.DATA_DIR = OUT;
try {
  const { svc } = await import(at('server/src/context.ts'));
  const { db } = await import(at('server/src/db.ts'));
  const roles = await import(at('server/src/roles.ts'));
  const { judgeBuiltin, scopedVerdict } = await import(at('server/src/judgment.ts'));
  const { nameResolver } = await import(at('server/src/attention-names.ts'));
  const { MCP_TOOLS } = await import(at('server/src/mcp-tools.ts'));

  // 动作清单：快照里每条路由报的动作（含细分的）和 MCP 工具
  const snap = JSON.parse(readFileSync(join(ROOT, 'surfaces', 'actions.json'), 'utf8'));
  const catalog = new Map(MCP_TOOLS.map((t) => [t.name, t.category]));
  for (const line of snap.apps.flat()) {
    const m = /->\s+([a-z][a-z0-9-]*\.[a-z][a-z0-9-]*)\s+(read|write|decide|admin)/.exec(line);
    if (m) catalog.set(m[1], m[2]);
    for (const r of String(line).matchAll(/细分：([a-z][a-z0-9-]*\.[a-z][a-z0-9-]*)\s+(read|write|decide|admin)/g)) catalog.set(r[1], r[2]);
  }
  const grants = svc('grants');
  grants.setRoles(roles.buildRoles([], catalog));

  // ---------- 一、十一个预设、两张域清单 ----------
  const ids = grants.roles().filter((r) => r.platform).map((r) => r.id);
  check(show(ids) === show(['owner', 'admin', 'management', 'dept-lead', 'member', 'guest', 'ai-staff', 'area-member', 'area-spec', 'area-lead', 'area-report']), '内置预设十一个：属主、系统管理员、管理层、部门负责人、普通员工、访客、AI 员工（沿用 6b 的 id），加领域的领域成员、定规范、领域负责人（docs/domains-step1.md），和定报告维度（docs/report-step1.md 第四节）', show(ids));
  const names = Object.fromEntries(grants.roles().map((r) => [r.id, r.name]));
  check(names.admin === '系统管理员' && names.member === '普通员工' && names['dept-lead'] === '部门负责人', '沿用 id、只改显示名：admin 是系统管理员、member 是普通员工、dept-lead 升为内置', show(names));
  const loose = roles.unclassifiedDomains(catalog.keys());
  const both = roles.SYSTEM_DOMAINS.filter((d) => roles.BUSINESS_DOMAINS.includes(d));
  check(loose.length === 0 && both.length === 0, '每个已登记动作的域都归了类（系统或业务），没有两边都算的', show({ loose, both }));
  check(roles.domainOf('app-data.list') === 'app-data' && roles.domainOf('app_data_list') === 'mcp-tool', '动作的域：点号前面那段；MCP 工具都算 mcp-tool（业务）');

  // ---------- 一之二、各大块的矩阵 ----------
  {
    const all = [...roles.SYSTEM_DOMAINS, ...roles.BUSINESS_DOMAINS];
    const owners = Object.fromEntries(all.map((d) => [d, roles.BLOCKS.filter((b) => b.domains.includes(d)).map((b) => b.key)]));
    const bad = Object.entries(owners).filter(([, bs]) => bs.length !== 1);
    const stray = roles.BLOCKS.flatMap((b) => b.domains.filter((d) => !all.includes(d)));
    const mixed = roles.BLOCKS.filter((b) => !(b.domains.every((d) => roles.SYSTEM_DOMAINS.includes(d)) || b.domains.every((d) => roles.BUSINESS_DOMAINS.includes(d)))).map((b) => b.key);
    check(bad.length === 0 && stray.length === 0 && mixed.length === 0, '各大块：每个动作的域归且只归一块；每块要么全是系统的、要么全是业务的', show({ bad, stray, mixed }));
    // 前端读不到矩阵时用的兜底名单（web/src/access-view.ts 的 BLOCK_NAMES）要和 BLOCKS 逐块一致：加块时两边一起加
    const webSrc = readFileSync(join(ROOT, 'web/src/access-view.ts'), 'utf8');
    const lit = /const BLOCK_NAMES[^=]*=\s*\{([^}]*)\}/.exec(webSrc)?.[1] ?? '';
    const webNames = Object.fromEntries([...lit.matchAll(/'?([\w-]+)'?\s*:\s*'([^']*)'/g)].map((m) => [m[1], m[2]]));
    const serverNames = Object.fromEntries(roles.BLOCKS.map((b) => [b.key, b.name]));
    check(JSON.stringify(Object.entries(webNames).sort()) === JSON.stringify(Object.entries(serverNames).sort()), '前端兜底的块名和服务端 BLOCKS 逐块一致', show({ webNames, serverNames }));
    const cell = (id) => { const r = grants.roles().find((x) => x.id === id); return roles.roleMatrix(r, catalog); };
    const admin = cell('admin'), mgmt = cell('management'), emp = cell('member'), lead = cell('dept-lead'), ai = cell('ai-staff'), owner = cell('owner');
    const picks = {
      adminBenchRead: admin['bench-data'].read, adminSystemRead: admin.system.read, adminBenchAdmin: admin['bench-data'].admin, adminWorkDecide: admin.work.decide,
      mgmtAccessAdmin: mgmt.access.admin, mgmtWorkDecide: mgmt.work.decide, empWorkWrite: emp.work.write, empWorkDecide: emp.work.decide, empSystemWrite: emp.system.write,
      leadWorkRead: lead.work.read, leadBenchRead: lead['bench-data'].read, leadKnowledgeDecide: lead.knowledge.decide, empKnowledgeDecide: emp.knowledge.decide, aiDecideAny: roles.BLOCKS.some((b) => !['none', 'na'].includes(ai[b.key].decide)), ownerAll: roles.BLOCKS.every((b) => Object.values(owner[b.key]).every((c) => c !== 'none')), overviewDecide: owner.overview.decide,
    };
    check(picks.adminBenchRead === 'none' && picks.adminSystemRead === 'all' && picks.adminBenchAdmin === 'all' && picks.adminWorkDecide === 'none'
      && picks.mgmtAccessAdmin === 'none' && picks.mgmtWorkDecide === 'all' && picks.empWorkWrite === 'some' && picks.empWorkDecide === 'self' && picks.empSystemWrite !== 'all'
      && picks.leadWorkRead !== 'scoped' && picks.leadBenchRead === 'scoped' && picks.leadKnowledgeDecide === 'none' && picks.empKnowledgeDecide === 'none' && picks.aiDecideAny === false && picks.ownerAll === true && picks.overviewDecide === 'na',
      '矩阵（服务端从定义算）：系统管理员看不到工作台数据、系统全部、各处能管、不拍业务的板；管理层不管权限；普通员工事项只能做部分、拍板只限自己的（经验库的拍板不算）；部门负责人只在按部门判的台、经验库上范围内（事项、经验库的拍板都不算）；AI 员工哪里都不能拍板；属主全部；这一块没有这一类动作的格子是 na（全景没有可拍板的） [red-line:system-admin-no-business]', show(picks));
    const sum = roles.matrixSummary(admin);
    check(/工作台数据/.test(sum.cannot) === false && /能看：/.test(sum.see) && !/工作台数据/.test(sum.see), '卡片的四句白话从格子生成：系统管理员的「能看」里没有工作台数据', show(sum));
  }

  // ---------- 二、判定里各自能做什么 ----------
  const now = Date.now();
  const insert = (id, kind = 'person', owner = '') => db.prepare('INSERT INTO principals (id, id_key, kind, owner) VALUES (?, ?, ?, ?)').run(id, id.toLowerCase(), kind, owner);
  const cliActor = { by: 'cli', principal: null, owner: true };
  // 授予一律从草稿开始（表上的触发器管着）：起草、提交、放行
  const give = (principal, role, scope = '*') => {
    // 部门已停写：dept: 范围的授予新起草会被拒，造成「停写前就生效的」那种（scripts/lib/legacy-dept-seed.mjs）
    if (scope.startsWith('dept:')) return void legacyGrantIn(db, principal, role, scope, { reason: '合成' });
    const d = grants.draft({ principal, role, scope, expiresAt: null, reason: '合成' }, cliActor);
    if (!d.ok) throw new Error(`起草 ${principal} ${role} 失败：${d.code}`);
    grants.submit(d.grant.id, cliActor);
    const a = grants.approve(d.grant.id, cliActor);
    if (!a.ok) throw new Error(`放行 ${principal} ${role} 失败：${a.code}`);
  };
  for (const p of ['user:sys', 'user:boss', 'user:emp', 'user:both']) insert(p);
  give('user:sys', 'admin'); give('user:boss', 'management'); give('user:emp', 'member'); give('user:both', 'admin'); give('user:both', 'management');
  const actor = (id) => ({ type: 'principal', id, kind: 'person', status: 'active', owner: '' });
  const v = (who, action) => judgeBuiltin({ actor: typeof who === 'string' ? actor(who) : who, action, kind: catalog.get(action), declared: true, now }).verdict;
  const sys = { system: v('user:sys', 'principal.list'), systemWrite: v('user:sys', 'type.create'), businessRead: v('user:sys', 'work-item.read'), businessDecide: v('user:sys', 'change-request.approve'), adminAnywhere: v('user:sys', 'app-data.delete'), mcpTool: v('user:sys', 'app_data_list') };
  check(sys.system === 'allow' && sys.systemWrite === 'allow' && sys.businessRead === 'deny' && sys.businessDecide === 'deny' && sys.adminAnywhere === 'allow' && sys.mcpTool === 'deny',
    '系统管理员：系统域的读写、各处的管理类可以；业务数据读不到（事项、MCP 读台数据），不拍业务的板', show(sys));
  const boss = { businessRead: v('user:boss', 'work-item.read'), decide: v('user:boss', 'change-request.approve'), admin: v('user:boss', 'principal.disable'), adminBusiness: v('user:boss', 'app-data.delete') };
  check(boss.businessRead === 'allow' && boss.decide === 'allow' && boss.admin === 'deny' && boss.adminBusiness === 'deny',
    '管理层：全公司的读、拍板可以；管理类一律没有（管主体、删数据都不行）', show(boss));
  const bothV = { businessRead: v('user:both', 'work-item.read'), admin: v('user:both', 'principal.disable'), decide: v('user:both', 'change-request.approve') };
  check(Object.values(bothV).every((x) => x === 'allow'), '同时有系统管理员和管理层两条（迁移给现有管理员的）：等于今天的「什么都能看、能管」', show(bothV));
  const emp = { read: v('user:emp', 'work-item.read'), submit: v('user:emp', 'sop-run.start'), adminWrite: v('user:emp', 'type.create'), decideAny: v('user:emp', 'change-request.approve') };
  check(emp.read === 'allow' && emp.submit === 'allow' && emp.adminWrite === 'deny' && emp.decideAny === 'deny',
    '普通员工：看可以；提需求（开建 run）可以；系统的写、拍别人的板不行', show(emp));
  // 匿名的底：只有访客授予的人，匿名今天能做的（开放读面、提需求）照样能做；别的读不到
  insert('user:visitor');
  { const d = grants.draft({ principal: 'user:visitor', role: 'guest', scope: '*', expiresAt: now + 86_400_000, reason: '合成' }, cliActor); grants.submit(d.grant.id, cliActor); grants.approve(d.grant.id, cliActor); }
  const visitor = { open: v('user:visitor', 'sop-run.list'), submit: v('user:visitor', 'app-data.submit'), closed: v('user:visitor', 'work-item.read') };
  check(visitor.open === 'allow' && visitor.submit === 'allow' && visitor.closed === 'deny', '匿名的底：只有访客授予的人，匿名能做的照样能做（开放读面、提交台数据）；别的读不到', show(visitor));
  const token = { businessRead: v({ type: 'builtin', name: 'admin-token' }, 'work-item.read'), system: v({ type: 'builtin', name: 'admin-token' }, 'principal.disable') };
  check(token.businessRead === 'allow' && token.system === 'allow', '管理口令照系统管理员加管理层算：业务读、系统管理都照今天放行', show(token));

  // ---------- 三、授予的规则 ----------
  insert('seat:bot', 'seat', 'user:sys');
  const cli = { by: 'cli', principal: null, owner: true };
  const guestNoExpiry = grants.draft({ principal: 'user:emp', role: 'guest', scope: '*', expiresAt: null, reason: '合成' }, cli);
  const guestExpiry = grants.draft({ principal: 'user:emp', role: 'guest', scope: '*', expiresAt: now + 86_400_000, reason: '合成' }, cli);
  const aiToPerson = grants.draft({ principal: 'user:emp', role: 'ai-staff', scope: '*', expiresAt: null, reason: '合成' }, cli);
  const aiToSeat = grants.draft({ principal: 'seat:bot', role: 'ai-staff', scope: '*', expiresAt: null, reason: '合成' }, cli);
  const mgmtToSeat = grants.draft({ principal: 'seat:bot', role: 'management', scope: '*', expiresAt: null, reason: '合成' }, cli);
  check(guestNoExpiry.ok === false && guestNoExpiry.code === 'expiry_required' && guestExpiry.ok === true, '访客的授予必须有期限：没期限 422，有期限能起草 [red-line:guest-needs-expiry]', show({ no: guestNoExpiry.code, yes: guestExpiry.ok }));
  check(aiToPerson.ok === false && aiToPerson.code === 'non_person_only' && aiToSeat.ok === true && mgmtToSeat.ok === false && mgmtToSeat.code === 'decide_non_person',
    'AI 员工只授予非人主体：给人 422；给席位可以；带决定类的预设（管理层）给席位照 6b 的规则 422 [red-line:ai-staff-non-person-only]', show({ aiToPerson: aiToPerson.code, aiToSeat: aiToSeat.ok, mgmtToSeat: mgmtToSeat.code }));

  // ---------- 三之二、部门范围的判定只认已放行的授予，关系（部门成员表、部门负责人）不带来权限 ----------
  {
    grants.setRoles(roles.buildRoles(roles.INITIAL_ORG_ROLES, catalog)); // 带上初始的组织角色「部门成员」
    const deps = svc('departments');
    for (const id of ['sales', 'ops']) deps.upsert({ id, name: `合成 ${id}`, functionCode: null, lead: null }, 'cli', now);
    for (const id of ['user:dm', 'user:dl', 'user:pend', 'user:rel', 'user:gone', 'user:mg', 'user:sa', 'user:own']) insert(id);
    insert('seat:dept-bot', 'seat', 'user:own');
    const on = (principal, role, scope, expiresAt = null) => {
      // 部门已停写：dept: 范围的授予造成「停写前就生效的」那种（scripts/lib/legacy-dept-seed.mjs）
      if (scope.startsWith('dept:')) return { id: legacyGrantIn(db, principal, role, scope, { reason: '合成', expiresAt }) };
      const d = grants.draft({ principal, role, scope, expiresAt, reason: '合成' }, cli);
      if (!d.ok) throw new Error(`起草 ${principal} ${role} ${scope}：${d.code}`);
      grants.submit(d.grant.id, cli, now); return grants.approve(d.grant.id, cli, now).grant ?? d.grant;
    };
    on('user:dm', 'dept-member', 'dept:sales');
    on('user:dl', 'dept-lead', 'dept:sales');
    on('user:mg', 'management', '*');
    on('user:sa', 'admin', '*');
    on('user:gone', 'dept-member', 'dept:sales');
    db.prepare("UPDATE principals SET status = 'disabled' WHERE id = 'user:gone'").run();
    legacyGrantIn(db, 'user:pend', 'dept-member', 'dept:sales', { reason: '合成', to: 'pending' }); // 待放行
    const brief = on('user:own', 'dept-member', 'dept:sales', now + 1000); // 一会儿就过期
    on('seat:dept-bot', 'ai-staff', 'dept:sales');
    { const rows = deptGrantRows(db); check(JSON.stringify(rows) === JSON.stringify(["seat:dept-bot ai-staff dept:sales active", "user:dl dept-lead dept:sales active", "user:dm dept-member dept:sales active", "user:gone dept-member dept:sales active", "user:own dept-member dept:sales active", "user:pend dept-member dept:sales pending"]), '（前置）停写前就有的 dept: 授予确实在、状态对（直接写库造；没造出来时后面「被拒 / 不认」的断言不能白白成立）', rows); }
    // 只有关系、没有授予：加进部门成员表，并指成部门负责人
    deps.addMember('sales', 'user:rel', 'cli', now);
    deps.upsert({ id: 'sales', name: '合成 sales', functionCode: null, lead: 'user:rel' }, 'cli', now);
    const v = (principal, action, kind, scope = 'dept:sales', at = now) => scopedVerdict({ principal, action, kind, scope, now: at }).verdict;
    // 只认登记过按部门问的动作（judgment-builtins.ts 的 ASKED）：写用台的写数据，读用经验库的看，拍板用台的批 MCP 授予
    const W = ['bench-store.rows-write', 'write'], R = ['knowledge.read', 'read'], D = ['bench-store.mcp-grant', 'decide'];
    const got = {
      memberWrite: v('user:dm', ...W), memberRead: v('user:dm', ...R), memberDecide: v('user:dm', ...D), memberOtherDept: v('user:dm', ...W, 'dept:ops'),
      leadDecide: v('user:dl', ...D), mgmtAnyDept: v('user:mg', ...W, 'dept:ops'), sysAdminWrite: v('user:sa', ...W), sysAdminRead: v('user:sa', ...R),
      pending: v('user:pend', ...W), relationOnly: [v('user:rel', ...R), v('user:rel', ...W), v('user:rel', ...D)], disabled: v('user:gone', ...W),
      expired: v('user:own', ...W, 'dept:sales', now + 5000), seatWrite: v('seat:dept-bot', ...W), seatDecide: v('seat:dept-bot', ...D),
      seatOwnerLapsed: v('seat:dept-bot', ...W, 'dept:sales', now + 5000), badScope: v('user:dm', ...W, 'domain:x'), noPrincipal: v('user:nobody', ...R),
    };
    check(show(got) === show({
      memberWrite: 'allow', memberRead: 'allow', memberDecide: 'deny', memberOtherDept: 'deny', leadDecide: 'allow', mgmtAnyDept: 'allow', sysAdminWrite: 'deny', sysAdminRead: 'deny',
      pending: 'deny', relationOnly: ['deny', 'deny', 'deny'], disabled: 'deny', expired: 'deny', seatWrite: 'allow', seatDecide: 'deny', seatOwnerLapsed: 'deny', badScope: 'deny', noPrincipal: 'deny',
    }) && brief.id > 0,
      '部门范围的判定：dept:<部门> 的部门成员能读写本部门、不能拍板、别的部门不行；部门负责人能拍板；管理层哪个部门都行；系统管理员没有业务读写；待放行、停用、过期都不行；只在部门成员表里、只被指成部门负责人（没有授予）一样都不行；席位要责任人也有同一项权限、不能拍板；范围写法不对、主体不存在都拒',
      show(got));

    // 拍板只给人：授予服务会拦住「带拍板的角色给席位」，这里直接在库里种一条（草稿 → 待核 → 生效），看判定这一层自己也拒
    insert('seat:decide-bot', 'seat', 'user:mg');
    const gid = Number(db.prepare("INSERT INTO grants (principal_id, role, scope, reason, created_by, created_at, updated_at) VALUES ('seat:decide-bot', 'management', 'dept:sales', '合成：绕过授予服务', 'cli', ?, ?)").run(now, now).lastInsertRowid);
    db.prepare("UPDATE grants SET status = 'pending' WHERE id = ?").run(gid);
    db.prepare("UPDATE grants SET status = 'active', approved_by = 'cli' WHERE id = ?").run(gid);
    const seatDec = scopedVerdict({ principal: 'seat:decide-bot', action: 'bench-store.mcp-grant', kind: 'decide', scope: 'dept:sales', now });
    const seatWr = scopedVerdict({ principal: 'seat:decide-bot', action: 'bench-store.rows-write', kind: 'write', scope: 'dept:sales', now });
    check(seatDec.verdict === 'deny' && seatDec.rule === 'decide-non-person' && seatWr.verdict === 'allow',
      '部门范围的判定：库里硬种的「管理层给席位」（责任人也有这项权限），拍板照样拒（decide-non-person）；对照：同一条授予的写能过',
      show({ seatDec, seatWr }));
    // 范围写法：只收 dept:<部门标识>。持 * 授予的人，别的写法一律拒（scope-unsupported），不能因为 * 授予就放行
    const odd = ['*', 'dept:', 'DEPT:x', 'dept:X', 'team:x', '', 'dept:sales/x'];
    const oddGot = odd.map((sc) => { const r = scopedVerdict({ principal: 'user:mg', action: 'knowledge.read', kind: 'read', scope: sc, now }); return `${sc}=${r.verdict}:${r.rule}`; });
    check(oddGot.every((x) => x.endsWith('=deny:scope-unsupported')) && scopedVerdict({ principal: 'user:mg', action: 'knowledge.read', kind: 'read', scope: 'dept:sales', now }).verdict === 'allow'
      // 没登记按部门问的动作、或者类别对不上：一律拒（scope-not-declared），持 * 授予的管理层也一样
      && scopedVerdict({ principal: 'user:mg', action: 'sop-run.read', kind: 'read', scope: 'dept:sales', now }).rule === 'scope-not-declared'
      && scopedVerdict({ principal: 'user:mg', action: 'bench-store.rows-write', kind: 'read', scope: 'dept:sales', now }).rule === 'scope-not-declared',
      '部门范围的判定：范围只收 dept:<部门标识>；* 、空、大写、别的前缀、带斜杠的一律拒（scope-unsupported），持 * 授予的管理层也一样；对照：dept:sales 能过；没登记按部门问的动作、类别对不上的都拒（scope-not-declared）',
      show(oddGot));
    // 「关注」条目上的显示名（attention-names.ts）：只给看的人本来就看得到的人的名字
    for (const [id, n] of [['user:rel', '合成·关系人'], ['user:dm', '合成·部门成员'], ['user:pend', '合成·没部门的'], ['user:gone', '合成·停用的']]) db.prepare('UPDATE principals SET display_name = ? WHERE id = ?').run(n, id);
    deps.addMember('sales', 'user:dm', 'cli', now); // dm 和 rel 同在部门 sales（rel 前面已经加进 sales 并当了负责人）
    const nm = (viewer) => { const f = nameResolver(viewer); return [f('user:rel'), f('receiver:user:rel'), f('user:gone'), f('seat:dept-bot'), f('mcp:合成会话'), f('zone1/0000000b'), f('')]; };
    // 部门清退（属主 2026-12-21）：同在一个部门不再看得到名字（旧代码看得到——先红后绿）；对同一个没撤的领域都有授予才看得到
    const deptOnly = nm({ admin: false, principal: 'user:dm' });
    const tA = Date.now();
    db.prepare("INSERT INTO areas (id, name, status, source, created_at, created_by, updated_at, updated_by) VALUES ('sales', '合成销售', 'active', 'department', ?, 'cli', ?, 'cli') ON CONFLICT (id) DO NOTHING").run(tA, tA);
    legacyGrantIn(db, 'user:rel', 'area-member', 'area:sales', { reason: '合成：同领域' });
    legacyGrantIn(db, 'user:dm', 'area-member', 'area:sales', { reason: '合成：同领域' });
    const names = {
      sameArea: nm({ admin: false, principal: 'user:dm' }), noArea: nm({ admin: false, principal: 'user:pend' }), mgmt: nm({ admin: false, principal: 'user:mg' }),
      admin: nm({ admin: true, principal: null }), self: nameResolver({ admin: false, principal: 'user:pend' })('user:pend'),
    };
    check(show(deptOnly) === show([null, null, null, null, 'MCP 会话 合成会话', null, null])
      && show(names.sameArea) === show(['合成·关系人', '合成·关系人', null, null, 'MCP 会话 合成会话', null, null])
      && show(names.noArea) === show([null, null, null, null, 'MCP 会话 合成会话', null, null])
      && names.mgmt[0] === '合成·关系人' && names.admin[0] === '合成·关系人' && names.self === '合成·没部门的',
      '「关注」的显示名：同一个领域都有授予的、管理层、管理员、本人看得到名字；只同在一个部门（部门清退）、不在一个领域的普通员工拿到 null；停用的、席位、节点句柄给 null；MCP 会话给类型加名字',
      show({ deptOnly, ...names }));
  }

  // ---------- 四、声明文件和内置预设同名：报错说清怎么改 ----------
  let msg = '';
  try { roles.buildRoles([{ id: 'management', name: '我们的管理层', permissions: [] }], catalog); } catch (e) { msg = String(e?.message ?? e); }
  check(/management/.test(msg) && /改法/.test(msg) && /改个 id 和名字，或者删掉它/.test(msg), '声明文件里有和内置预设同 id 的（升级前自己声明过 management）：拒绝，报错点名并说清改法', msg.slice(0, 200));
} catch (e) {
  fail++;
  console.log(`  ✗ 没跑完：${e?.stack ?? e}`);
} finally {
  rmSync(OUT, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`role-presets-test: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
