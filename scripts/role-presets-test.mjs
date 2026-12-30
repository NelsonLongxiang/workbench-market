#!/usr/bin/env node
// ci-suite: identity
/**
 * 角色预设（单测）：十个内置预设在判定里各自能做什么——尤其是两处有意的改变（原来的 dept-lead 部门负责人随部门清退删了，见 docs/domains-step1.md 第六之二节）：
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
import { grantIn, areaIn, scopeGrantRows } from './lib/area-seed.mjs';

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

  // ---------- 一、十个预设、两张域清单 ----------
  const ids = grants.roles().filter((r) => r.platform).map((r) => r.id);
  check(show(ids) === show(['owner', 'admin', 'management', 'member', 'guest', 'ai-staff', 'area-member', 'area-spec', 'area-lead', 'area-report']), '内置预设十个：属主、系统管理员、管理层、普通员工、访客、AI 员工（沿用 6b 的 id；部门负责人随部门清退删了），加领域的领域成员、定规范、领域负责人（docs/domains-step1.md），和定报告维度（docs/report-step1.md 第四节）', show(ids));
  const names = Object.fromEntries(grants.roles().map((r) => [r.id, r.name]));
  check(names.admin === '系统管理员' && names.member === '普通员工' && !('dept-lead' in names), '沿用 id、只改显示名：admin 是系统管理员、member 是普通员工；dept-lead 已经不在内置预设里', show(names));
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
    // 按范围授予的读写拍板角色：组织角色（非平台、非自定义）按范围判，和清退前的内置预设 dept-lead 同一个形状
    const lead = roles.roleMatrix({ id: 'syn-scoped-lead', closure: [{ kinds: ['read', 'write', 'decide'] }], platform: false, custom: false }, catalog);
    const admin = cell('admin'), mgmt = cell('management'), emp = cell('member'), ai = cell('ai-staff'), owner = cell('owner');
    const picks = {
      adminBenchRead: admin['bench-data'].read, adminSystemRead: admin.system.read, adminBenchAdmin: admin['bench-data'].admin, adminWorkDecide: admin.work.decide,
      mgmtAccessAdmin: mgmt.access.admin, mgmtWorkDecide: mgmt.work.decide, empWorkWrite: emp.work.write, empWorkDecide: emp.work.decide, empSystemWrite: emp.system.write,
      leadWorkRead: lead.work.read, leadBenchRead: lead['bench-data'].read, leadKnowledgeDecide: lead.knowledge.decide, empKnowledgeDecide: emp.knowledge.decide, aiDecideAny: roles.BLOCKS.some((b) => !['none', 'na'].includes(ai[b.key].decide)), ownerAll: roles.BLOCKS.every((b) => Object.values(owner[b.key]).every((c) => c !== 'none')), overviewDecide: owner.overview.decide,
    };
    check(picks.adminBenchRead === 'none' && picks.adminSystemRead === 'all' && picks.adminBenchAdmin === 'all' && picks.adminWorkDecide === 'none'
      && picks.mgmtAccessAdmin === 'none' && picks.mgmtWorkDecide === 'all' && picks.empWorkWrite === 'some' && picks.empWorkDecide === 'self' && picks.empSystemWrite !== 'all'
      && picks.leadWorkRead !== 'scoped' && picks.leadBenchRead === 'scoped' && picks.leadKnowledgeDecide === 'none' && picks.empKnowledgeDecide === 'none' && picks.aiDecideAny === false && picks.ownerAll === true && picks.overviewDecide === 'na',
      '矩阵（服务端从定义算）：系统管理员看不到工作台数据、系统全部、各处能管、不拍业务的板；管理层不管权限；普通员工事项只能做部分、拍板只限自己的（经验库的拍板不算）；按范围授予的读写拍板角色只在按范围判的台、经验库上范围内（事项、经验库的拍板都不算）；AI 员工哪里都不能拍板；属主全部；这一块没有这一类动作的格子是 na（全景没有可拍板的） [red-line:system-admin-no-business]', show(picks));
    const seats = grants.roles().map((r) => [r.id, roles.roleMatrix(r, catalog).session]);
    check(seats.length >= 10 && seats.every(([id, c]) => c.read === (id === 'owner' ? 'all' : 'none') && c.write === (id === 'owner' ? 'all' : 'none') && c.decide === 'na' && c.admin === (id === 'owner' ? 'all' : 'none')),
      '矩阵：各节点的会话只有属主能看、能说、能配「本人的话」；管理层、系统管理员和别的角色都不能', show(seats));
    const sum = roles.matrixSummary(admin);
    check(/工作台数据/.test(sum.cannot) === false && /能看：/.test(sum.see) && !/工作台数据/.test(sum.see), '卡片的四句白话从格子生成：系统管理员的「能看」里没有工作台数据', show(sum));
  }

  // ---------- 二、判定里各自能做什么 ----------
  const now = Date.now();
  const insert = (id, kind = 'person', owner = '') => db.prepare('INSERT INTO principals (id, id_key, kind, owner) VALUES (?, ?, ?, ?)').run(id, id.toLowerCase(), kind, owner);
  const cliActor = { by: 'cli', principal: null, owner: true };
  // 授予一律从草稿开始（表上的触发器管着）：起草、提交、放行
  const give = (principal, role, scope = '*') => {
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
  const talks = ['node-session.list', 'node-session.read', 'node-session.write', 'node-session.image-upload', 'node-session.pair', 'node-session.draft-list', 'node-session.draft-decide', 'node-session.says',
    'node-session.open-list', 'node-session.open', 'node-session.permit', 'node-session.model-look', 'node-session.model', 'node-session.reset-look', 'node-session.reset', 'node-session.rename', 'node-session.file-list', 'node-session.file-read'];
  const talk = Object.fromEntries(['user:boss', 'user:sys', 'user:emp', 'user:both'].map((id) => [id, talks.map((a) => v(id, a))]));
  for (const name of ['admin-token', 'local-cli', 'anonymous']) talk[name] = talks.map((a) => v({ type: 'builtin', name }, a));
  check(Object.values(talk).every((vs) => vs.every((x) => x === 'deny')), '各节点的会话：管理层、系统管理员、普通员工、两样都有的，还有管理口令、本机命令行、匿名，哪个动作都拒', show(talk));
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

  // ---------- 三之二、领域范围的判定只认已放行的授予；部门清退前留下的 dept: 授予不再认 ----------
  // 部门已清退（属主 2026-12-21）：台、经验条目绑的标识 x 照旧写成 dept:<x> 来问，判定只认领域 x（没撤的）上的 area:<x> 授予
  {
    grants.setRoles(roles.buildRoles(roles.INITIAL_ORG_ROLES, catalog)); // 带上初始的组织角色「部门成员」（读、写；带 area:<领域> 范围在这个领域上管用）
    for (const id of ['user:dm', 'user:dl', 'user:pend', 'user:rel', 'user:gone', 'user:mg', 'user:sa', 'user:own', 'user:old']) insert(id);
    insert('seat:dept-bot', 'seat', 'user:own');
    // 两个合成领域：sales 的负责人是 dl（生效的 area-lead，领域是 active）；ops 还没有负责人（pending-lead，没撤，照样认）
    areaIn(db, 'sales', '合成 sales', 'user:dl');
    areaIn(db, 'ops', '合成 ops');
    const on = (principal, role, scope, expiresAt = null) => {
      const d = grants.draft({ principal, role, scope, expiresAt, reason: '合成' }, cli);
      if (!d.ok) throw new Error(`起草 ${principal} ${role} ${scope}：${d.code}`);
      grants.submit(d.grant.id, cli, now); return grants.approve(d.grant.id, cli, now).grant ?? d.grant;
    };
    on('user:dm', 'dept-member', 'area:sales');
    on('user:mg', 'management', '*');
    on('user:sa', 'admin', '*');
    on('user:gone', 'dept-member', 'area:sales');
    db.prepare("UPDATE principals SET status = 'disabled' WHERE id = 'user:gone'").run();
    { const d = grants.draft({ principal: 'user:pend', role: 'dept-member', scope: 'area:sales', expiresAt: null, reason: '合成' }, cli); if (!d.ok) throw new Error(`起草 user:pend：${d.code}`); grants.submit(d.grant.id, cli, now); } // 待放行
    const brief = on('user:own', 'dept-member', 'area:sales', now + 1000); // 一会儿就过期
    on('seat:dept-bot', 'ai-staff', 'area:sales');
    // 部门清退前留下的 dept: 授予（起草会被拒，只能直接写库造）：old 拿着 sales 的部门成员、部门负责人两条，库里还是生效
    grantIn(db, 'user:old', 'dept-member', 'dept:sales', { reason: '合成：清退前留下的' });
    grantIn(db, 'user:old', 'dept-lead', 'dept:sales', { reason: '合成：清退前留下的' });
    { const rows = scopeGrantRows(db, 'area:'); check(show(rows) === show(['seat:dept-bot ai-staff area:sales active', 'user:dl area-lead area:sales active', 'user:dm dept-member area:sales active', 'user:gone dept-member area:sales active', 'user:own dept-member area:sales active', 'user:pend dept-member area:sales pending']), '（前置）领域上的授予确实在、状态对', rows); }
    { const rows = scopeGrantRows(db, 'dept:'); check(show(rows) === show(['user:old dept-lead dept:sales active', 'user:old dept-member dept:sales active']), '（前置）清退前留下的 dept: 授予确实在、状态是生效（直接写库造；没造出来时后面「不认」的断言不能白白成立）', rows); }
    const v = (principal, action, kind, scope = 'dept:sales', at = now) => scopedVerdict({ principal, action, kind, scope, now: at }).verdict;
    // 只认登记过按范围问的动作（judgment-builtins.ts 的 ASKED）：写用台的写数据，读用经验库的看，拍板用台的批 MCP 授予
    const W = ['bench-store.rows-write', 'write'], R = ['knowledge.read', 'read'], D = ['bench-store.mcp-grant', 'decide'];
    const got = {
      memberWrite: v('user:dm', ...W), memberRead: v('user:dm', ...R), memberDecide: v('user:dm', ...D), memberOtherDept: v('user:dm', ...W, 'dept:ops'),
      leadDecide: v('user:dl', ...D), mgmtAnyDept: v('user:mg', ...W, 'dept:ops'), sysAdminWrite: v('user:sa', ...W), sysAdminRead: v('user:sa', ...R),
      pending: v('user:pend', ...W), disabled: v('user:gone', ...W),
      expired: v('user:own', ...W, 'dept:sales', now + 5000), seatWrite: v('seat:dept-bot', ...W), seatDecide: v('seat:dept-bot', ...D),
      seatOwnerLapsed: v('seat:dept-bot', ...W, 'dept:sales', now + 5000), badScope: v('user:dm', ...W, 'domain:x'), noPrincipal: v('user:nobody', ...R),
    };
    check(show(got) === show({
      memberWrite: 'allow', memberRead: 'allow', memberDecide: 'deny', memberOtherDept: 'deny', leadDecide: 'allow', mgmtAnyDept: 'allow', sysAdminWrite: 'deny', sysAdminRead: 'deny',
      pending: 'deny', disabled: 'deny', expired: 'deny', seatWrite: 'allow', seatDecide: 'deny', seatOwnerLapsed: 'deny', badScope: 'deny', noPrincipal: 'deny',
    }) && brief.id > 0,
      '领域范围的判定（问 dept:<领域>，认 area:<领域> 授予）：领域 sales 上的部门成员（组织角色，读写）能读写本领域、不能拍板、别的领域不行；领域负责人能拍板；管理层哪个领域都行；系统管理员没有业务读写；待放行、停用、过期都不行；席位要责任人也有同一项权限、不能拍板；范围写法不对、主体不存在都拒',
      show(got));
    // 部门已清退：清退前留下的 dept: 授予不再认（第 2b 片之前过渡期 dept:<x> 等同 area:<x>，只对台和经验库）——读、写、拍板一律拒，规则是没有授予
    const old = [R, W, D].map(([a, k]) => scopedVerdict({ principal: 'user:old', action: a, kind: k, scope: 'dept:sales', now }));
    check(old.every((r) => r.verdict === 'deny' && r.rule === 'no-grant'),
      '部门已清退：只拿着清退前留下的 dept:sales 授予（部门成员、部门负责人），领域 sales 上的读、写、拍板一律拒（no-grant）；同一领域上有 area: 授予的照认（上一条）',
      show(old));

    // 拍板只给人：授予服务会拦住「带拍板的角色给席位」，这里直接在库里种一条（草稿 → 待核 → 生效），看判定这一层自己也拒
    insert('seat:decide-bot', 'seat', 'user:mg');
    const gid = Number(db.prepare("INSERT INTO grants (principal_id, role, scope, reason, created_by, created_at, updated_at) VALUES ('seat:decide-bot', 'management', 'area:sales', '合成：绕过授予服务', 'cli', ?, ?)").run(now, now).lastInsertRowid);
    db.prepare("UPDATE grants SET status = 'pending' WHERE id = ?").run(gid);
    db.prepare("UPDATE grants SET status = 'active', approved_by = 'cli' WHERE id = ?").run(gid);
    const seatDec = scopedVerdict({ principal: 'seat:decide-bot', action: 'bench-store.mcp-grant', kind: 'decide', scope: 'dept:sales', now });
    const seatWr = scopedVerdict({ principal: 'seat:decide-bot', action: 'bench-store.rows-write', kind: 'write', scope: 'dept:sales', now });
    check(seatDec.verdict === 'deny' && seatDec.rule === 'decide-non-person' && seatWr.verdict === 'allow',
      '领域范围的判定：库里硬种的「管理层给席位」（范围 area:sales，责任人也有这项权限），拍板照样拒（decide-non-person）；对照：同一条授予的写能过',
      show({ seatDec, seatWr }));
    // 范围写法：只收 dept:<领域标识>、area:<领域标识>。持 * 授予的人，别的写法一律拒（scope-unsupported），不能因为 * 授予就放行
    const odd = ['*', 'dept:', 'DEPT:x', 'dept:X', 'team:x', '', 'dept:sales/x'];
    const oddGot = odd.map((sc) => { const r = scopedVerdict({ principal: 'user:mg', action: 'knowledge.read', kind: 'read', scope: sc, now }); return `${sc}=${r.verdict}:${r.rule}`; });
    const missing = scopedVerdict({ principal: 'user:mg', action: 'knowledge.read', kind: 'read', scope: 'dept:syn-nowhere', now });
    check(oddGot.every((x) => x.endsWith('=deny:scope-unsupported')) && scopedVerdict({ principal: 'user:mg', action: 'knowledge.read', kind: 'read', scope: 'dept:sales', now }).verdict === 'allow'
      && scopedVerdict({ principal: 'user:mg', action: 'knowledge.read', kind: 'read', scope: 'area:sales', now }).verdict === 'allow'
      // 领域不在：谁都不认（area-missing），持 * 授予的管理层也一样
      && missing.verdict === 'deny' && missing.rule === 'area-missing'
      // 没登记按范围问的动作、或者类别对不上：一律拒（scope-not-declared），持 * 授予的管理层也一样
      && scopedVerdict({ principal: 'user:mg', action: 'sop-run.read', kind: 'read', scope: 'dept:sales', now }).rule === 'scope-not-declared'
      && scopedVerdict({ principal: 'user:mg', action: 'bench-store.rows-write', kind: 'read', scope: 'dept:sales', now }).rule === 'scope-not-declared',
      '领域范围的判定：范围只收 dept:<领域标识>、area:<领域标识>；* 、空、大写、别的前缀、带斜杠的一律拒（scope-unsupported），持 * 授予的管理层也一样；对照：dept:sales、area:sales 都能过；领域不在的谁都不认（area-missing）；没登记按范围问的动作、类别对不上的都拒（scope-not-declared）',
      show({ oddGot, missing }));
    // 「关注」条目上的显示名（attention-names.ts）：只给看的人本来就看得到的人的名字
    for (const [id, n] of [['user:rel', '合成·关系人'], ['user:dm', '合成·领域上的部门成员'], ['user:pend', '合成·没领域的'], ['user:gone', '合成·停用的']]) db.prepare('UPDATE principals SET display_name = ? WHERE id = ?').run(n, id);
    const nm = (viewer) => { const f = nameResolver(viewer); return [f('user:rel'), f('receiver:user:rel'), f('user:gone'), f('seat:dept-bot'), f('mcp:合成会话'), f('zone1/0000000b'), f('')]; };
    // 对同一个没撤的领域都有授予才看得到：dm 有 sales 的授予，rel 还没有——看不到
    const oneSide = nm({ admin: false, principal: 'user:dm' });
    on('user:rel', 'area-member', 'area:sales'); // rel 也拿到 sales 的授予：两人同在一个领域
    const names = {
      sameArea: nm({ admin: false, principal: 'user:dm' }), noArea: nm({ admin: false, principal: 'user:pend' }), mgmt: nm({ admin: false, principal: 'user:mg' }),
      admin: nm({ admin: true, principal: null }), self: nameResolver({ admin: false, principal: 'user:pend' })('user:pend'),
    };
    check(show(oneSide) === show([null, null, null, null, 'MCP 会话 合成会话', null, null])
      && show(names.sameArea) === show(['合成·关系人', '合成·关系人', null, null, 'MCP 会话 合成会话', null, null])
      && show(names.noArea) === show([null, null, null, null, 'MCP 会话 合成会话', null, null])
      && names.mgmt[0] === '合成·关系人' && names.admin[0] === '合成·关系人' && names.self === '合成·没领域的',
      '「关注」的显示名：同一个领域都有授予的、管理层、管理员、本人看得到名字；只有看的人一边有这个领域的授予、不在一个领域的普通员工拿到 null；停用的、席位、节点句柄给 null；MCP 会话给类型加名字',
      show({ oneSide, ...names }));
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
