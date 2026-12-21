#!/usr/bin/env node
// ci-suite: identity
/**
 * #1107 B-3 第一片：按人代办委托的内部层（server/src/services/person-delegations.ts）。
 * 在进程内起真实的主体、授予、团队服务和台登记（隔离的临时数据目录，不起 HTTP、不碰生产），合成夹具：
 *   一 签发：管理层的人在两个台上签 bench:read+bench:write+view 成功；有分配的助理席位；默认 30 天；留一条 issue 痕。
 *   二 不超过本人：台 A 上有领域成员授予的人，只能在台 A 上签，签台 B 或 A+B 整份拒（over-ceiling）、不落行；没有任何授予的人什么都签不了。
 *   三 席位：只能签给「分给自己、并标了助理」的席位；别人的助理席位、自己没标助理的席位、不存在的席位都拒。
 *   四 作用域与输入：grants、report-dimensions 暂不能委托；未知作用域、未知字段、坏期限、没登记的台、空台单都拒；每次拒绝都留 deny 痕。
 *   五 停用的人不能签。
 *   六 读时现判（effectiveDelegation）：撤销、到期、席位分配结束、助理标记摘掉、改派后重新分回来（分配行号变了）、
 *      本人授予被收回（此刻不再不超过本人）、本人被停用——都不再有效；原样的仍有效。
 *   七 撤销：只有签的人撤得了自己的；已撤的再撤返回 false。
 *   九 部分权限的人（第二片，评审 37f9f49d 幸存变异）：持有 bench:read 的全部动作、view 里只有 view-put 没有 view-rollback 的人，
 *      只能签 bench:read；签 view 拒、拒绝痕指的是 view-rollback（第一个对不上的动作，不是每个作用域的第一个动作）。
 *   十 judgeDelegatedAction：有效委托里的动作、台放行；没授予的作用域、不在作用域表里的动作、没写明的台、没登记的台、坏输入各按原因拒；
 *      撤销、到期、席位标记摘掉后拒；只读不写库（委托行、事件行不变）。
 *   十一 拒绝事件限速：每人每小时 50 行封顶，超出的仍拒、不再记；全局每小时 1000 行封顶。
 *   八 台账只能增：事件表改、删都被库拒；委托行签发内容改、已撤销再改、删都被库拒。
 *
 *   node scripts/person-delegations-unit.mjs
 */
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(join(HERE, '..'));
const OUT = join(ROOT, 'tmp', 'person-delegations-' + process.pid);
const DATA = join(OUT, 'data');
let pass = 0, fail = 0;
const check = (ok, label, detail = '') => { if (ok) pass++; else fail++; console.log('  ' + (ok ? '✓' : '✗') + ' ' + label + (ok || !detail ? '' : '（' + detail + '）')); };
const trying = (fn) => { try { fn(); return null; } catch (e) { return e; } };
const code = (e) => e?.extra?.error ?? (e ? 'other:' + String(e.message).slice(0, 60) : null);

rmSync(OUT, { recursive: true, force: true });
mkdirSync(DATA, { recursive: true });
process.env.DATA_DIR = DATA;
process.env.NODE_ENV = 'test';
let exitCode = 0;
try {
  const src = (p) => pathToFileURL(join(ROOT, 'server', 'src', p)).href;
  await import(src('root-context.ts'));
  const { svc } = await import(src('context.ts'));
  const { db } = await import(src('db.ts'));
  const { buildRoles, orgRolesFromConfig } = await import(src('roles.ts'));
  const { DELEGABLE_SCOPES } = await import(src('services/person-delegations.ts'));
  const { MCP_TOOLS } = await import(src('mcp-tools.ts'));
  const { ASKED } = await import(src('judgment-builtins.ts'));
  const { createBench } = await import(src('services/bench-registry.ts'));
  const { areaSeed } = await import(pathToFileURL(join(HERE, 'lib', 'area-seed.mjs')).href);
  const D = await import(src('services/person-delegations.ts'));

  // 授予要有角色表（和 access-1093-cleanup-test 同一份目录）
  const snap = JSON.parse(readFileSync(join(ROOT, 'surfaces', 'actions.json'), 'utf8'));
  const catalog = new Map(MCP_TOOLS.map((t) => [t.name, t.category]));
  for (const line of snap.apps.flat()) {
    const m = /->\s+([a-z][a-z0-9-]*\.[a-z][a-z0-9-]*)\s+(read|write|decide|admin)/.exec(line);
    if (m) catalog.set(m[1], m[2]);
    for (const r of String(line).matchAll(/细分：([a-z][a-z0-9-]*\.[a-z][a-z0-9-]*)\s+(read|write|decide|admin)/g)) catalog.set(r[1], r[2]);
  }
  // 服务器起来时由路由注册的动作拼出角色目录；这里没有路由，就用判定表里登记的动作及其全局类别
  for (const [action, v] of Object.entries(ASKED)) catalog.set(action, v.global);
  const principals = svc('principals');
  const grants = svc('grants');
  const PARTIAL_ACTIONS = [...DELEGABLE_SCOPES['bench:read'], 'bench-store.view-put']; // 读的全有、view 里只有 view-put
  grants.setRoles(buildRoles([...orgRolesFromConfig({}).roles, { id: 'bench-partial', name: '台部分权限', permissions: [{ actions: PARTIAL_ACTIONS }] }], catalog)); // 和服务器起来时一样：平台预设 + 初始组织角色（含 dept-member）
  const owner = { by: 'cli', principal: null, owner: true };
  const PEOPLE = ['mgr', 'mem', 'none', 'off', 'part'];
  for (const p of PEOPLE) principals.bindIdentity({ provider: 'fake', externalId: p, principal: 'user:' + p, create: true, displayName: '合成' + p });

  // 部门已清退：台 A 绑领域 alpha，成员与部分权限的人持这个领域范围（area:alpha）的授予，直接写库造（scripts/lib/area-seed.mjs）
  const seed = areaSeed(join(DATA, 'workbench-market.db'));
  seed.area('alpha', '合成领域甲');
  const grantIds = { mgr: seed.grant('user:mgr', 'management', '*'), mem: seed.grant('user:mem', 'area-member', 'area:alpha'), part: seed.grant('user:part', 'bench-partial', 'area:alpha') };
  const now = Date.now();
  createBench({ slug: 'bench-a', title: 'A', department: 'alpha' }, 'unit', now);
  createBench({ slug: 'bench-b', title: 'B' }, 'unit', now);

  // 合成节点：名册里有、对端登记启用（团队页「节点换了不算」的核对条件）
  const HOST = 'a1b2c3d4', ROOT1 = 'https://node1.synthetic.invalid', FP1 = 'sha256:' + 'a1'.repeat(32), TEAM = 'team-x';
  const iso = new Date(now).toISOString();
  db.prepare('INSERT INTO a2a_roster_nodes (host, peer_root, peer_zone, reported_at, received_at, key_fingerprint) VALUES (?, ?, ?, ?, ?, ?)').run(HOST, ROOT1, 'zone1', iso, iso, FP1);
  db.prepare("INSERT INTO a2a_peers (id, root_url, zone, name, status, key_fingerprint, registered_by, registered_at, updated_at) VALUES (?, ?, ?, ?, 'active', ?, 'cli', ?, ?)").run('peer-syn-1', ROOT1, 'zone1', '合成节点', FP1, iso, iso);
  const SEATS = {};
  for (const [k, n] of [['mgr', 1], ['mem', 2], ['mem2', 3], ['none', 4], ['off', 5], ['spare', 6], ['part', 7]]) {
    SEATS[k] = { host: HOST, team: TEAM, seat: 'zone1/0000000' + n, seat_id: 'seat-0000000' + n };
    db.prepare('INSERT INTO a2a_roster_node_seats (peer_root, key_fingerprint, host, team, seat, seat_id, name, role, online, queued, last_active_at, first_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)')
      .run(ROOT1, FP1, HOST, TEAM, SEATS[k].seat, SEATS[k].seat_id, '合成席位' + n, 'member', iso, iso);
  }
  const assign = (principal, seat, assistant) => Number(db.prepare('INSERT INTO seat_assignments (host, team, seat, seat_id, principal_id, assigned_by, assigned_at, peer_root, key_fingerprint, assistant) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(seat.host, seat.team, seat.seat, seat.seat_id, principal, 'cli', now - 1000, ROOT1, FP1, assistant ? 1 : 0).lastInsertRowid);
  const A = {
    mgr: assign('user:mgr', SEATS.mgr, true),
    mem: assign('user:mem', SEATS.mem, true),
    mem2: assign('user:mem', SEATS.mem2, false),
    none: assign('user:none', SEATS.none, true),
    off: assign('user:off', SEATS.off, true),
    part: assign('user:part', SEATS.part, true),
  };
  const count = () => Number(db.prepare('SELECT COUNT(*) n FROM person_delegations').get().n);
  const events = (kind) => db.prepare('SELECT * FROM person_delegation_events WHERE kind = ? ORDER BY seq').all(kind);
  const ALL = ['bench:read', 'bench:write', 'view'];

  // 一 签发
  const a = D.issuePersonDelegation('user:mgr', { seat: SEATS.mgr, scopes: ALL, benches: ['bench-a', 'bench-b'] }, now);
  check(a.principal_id === 'user:mgr' && a.assignment_id === A.mgr && a.seat_id === SEATS.mgr.seat_id && JSON.stringify(a.scopes) === JSON.stringify(ALL) && JSON.stringify(a.benches) === '["bench-a","bench-b"]', '一 管理层签两个台三档作用域成功，记下席位与分配行号', JSON.stringify(a));
  check(a.expires_at - a.created_at === 30 * 86_400_000 && a.revoked_at === null, '一 默认 30 天、未撤销');
  check(events('issue').length === 1 && events('issue')[0].delegation_id === a.id && events('issue')[0].principal_id === 'user:mgr', '一 留一条 issue 痕');
  const viaId = D.issuePersonDelegation('user:mgr', { seat: SEATS.mgr, scopes: ['bench:read'], benches: ['bench-a'], expires_in_days: 90 }, now);
  check(viaId.expires_at - viaId.created_at === 90 * 86_400_000, '一 期限可指定到 90 天');
  // 腾名额：perSeat 数的是此刻有效的（#1467 预审新增），这两份后面不再用，撤掉把名额让给后面的用例
  check(D.revokePersonDelegation('user:mgr', a.id, now + 1) === true, '一 腾名额：撤掉第一份');
  check(D.revokePersonDelegation('user:mgr', viaId.id, now + 1) === true, '一 腾名额：撤掉第二份');

  // 二 不超过本人
  const rows0 = count();
  check(D.issuePersonDelegation('user:mem', { seat: SEATS.mem, scopes: ['bench:read', 'bench:write', 'view'], benches: ['bench-a'] }, now).principal_id === 'user:mem', '二 领域成员在本领域的台 A 上签成功');
  const over = trying(() => D.issuePersonDelegation('user:mem', { seat: SEATS.mem, scopes: ['bench:read'], benches: ['bench-b'] }, now));
  check(over?.status === 403 && code(over) === 'person_delegation_over_ceiling', '二 在没绑领域的台 B 上签：拒 over-ceiling', code(over));
  const mixed = trying(() => D.issuePersonDelegation('user:mem', { seat: SEATS.mem, scopes: ['bench:read'], benches: ['bench-a', 'bench-b'] }, now));
  check(code(mixed) === 'person_delegation_over_ceiling', '二 A+B 一起签：整份拒', code(mixed));
  const nobody = trying(() => D.issuePersonDelegation('user:none', { seat: SEATS.none, scopes: ['bench:read'], benches: ['bench-a'] }, now));
  check(code(nobody) === 'person_delegation_over_ceiling', '二 没有任何授予的人签不了', code(nobody));
  check(count() === rows0 + 1, '二 被拒的没有落行（只多了成员签成功的那一行）', count() + ' vs ' + (rows0 + 1));
  const gap = events('deny').find((e) => JSON.parse(e.detail).reason === 'over-ceiling' && JSON.parse(e.detail).bench === 'bench-b');
  check(!!gap && JSON.parse(gap.detail).scope === 'bench:read' && String(JSON.parse(gap.detail).action).startsWith('bench-store.'), '二 拒绝痕里写明第一个对不上的台、作用域、动作', gap?.detail);

  // 三 席位
  const rows1 = count();
  const notMine = trying(() => D.issuePersonDelegation('user:mem', { seat: SEATS.mgr, scopes: ['bench:read'], benches: ['bench-a'] }, now));
  const notAssistant = trying(() => D.issuePersonDelegation('user:mem', { seat: SEATS.mem2, scopes: ['bench:read'], benches: ['bench-a'] }, now));
  const noSeat = trying(() => D.issuePersonDelegation('user:mem', { seat: { host: HOST, team: TEAM, seat: 'zone1/nope', seat_id: 'seat-nope' }, scopes: ['bench:read'], benches: ['bench-a'] }, now));
  check([notMine, notAssistant, noSeat].every((e) => code(e) === 'person_delegation_seat_not_assistant'), '三 别人的助理席位、自己没标助理的席位、不存在的席位都拒', [code(notMine), code(notAssistant), code(noSeat)].join('/'));
  check(count() === rows1, '三 没有落行');

  // 四 作用域与输入
  const bad = (input, who = 'mgr', seat = SEATS.mgr) => trying(() => D.issuePersonDelegation('user:' + who, { seat, ...input }, now));
  check(code(bad({ scopes: ['grants'], benches: ['bench-a'] })) === 'person_delegation_scope_not_delegable', '四 grants 暂不能委托（管理层也一样）');
  check(code(bad({ scopes: ['report-dimensions'], benches: ['bench-a'] })) === 'person_delegation_scope_not_delegable', '四 report-dimensions 暂不能委托');
  check(code(bad({ scopes: ['bench:read', 'nope'], benches: ['bench-a'] })) === 'person_delegation_input_invalid', '四 未知作用域拒（400）');
  check(code(bad({ scopes: ['bench:read', 'bench:read'], benches: ['bench-a'] })) === 'person_delegation_input_invalid', '四 作用域重复拒');
  check(code(bad({ scopes: ['bench:read'], benches: ['bench-a'], extra: 1 })) === 'person_delegation_input_invalid', '四 不认识的字段拒');
  check([0, 91, 1.5, '30'].every((d) => code(bad({ scopes: ['bench:read'], benches: ['bench-a'], expires_in_days: d })) === 'person_delegation_input_invalid'), '四 期限 0、91、1.5、字符串都拒');
  check(code(bad({ scopes: ['bench:read'], benches: [] })) === 'person_delegation_input_invalid' && code(bad({ scopes: ['bench:read'], benches: ['Bad Name'] })) === 'person_delegation_input_invalid', '四 空台单、写法不对的台拒');
  check(code(bad({ scopes: ['bench:read'], benches: ['bench-ghost'] })) === 'person_delegation_bench_unknown', '四 没登记的台拒（bench-unknown）');
  check(code(trying(() => D.issuePersonDelegation('user:mgr', { scopes: ['bench:read'], benches: ['bench-a'] }, now))) === 'person_delegation_input_invalid', '四 不写席位拒');
  check(events('deny').length >= 14, '四 每次拒绝都留 deny 痕', String(events('deny').length));

  // 五 停用的人
  principals.setStatus('user:off', 'disabled', 'unit', '合成停用');
  check(code(trying(() => D.issuePersonDelegation('user:off', { seat: SEATS.off, scopes: ['bench:read'], benches: ['bench-a'] }, now))) === 'person_delegation_person_inactive', '五 停用的人不能签');
  check(code(trying(() => D.issuePersonDelegation('user:ghost', { seat: SEATS.off, scopes: ['bench:read'], benches: ['bench-a'] }, now))) === 'person_delegation_person_inactive', '五 查无此人也拒');

  // 九 部分权限的人
  const partOk = D.issuePersonDelegation('user:part', { seat: SEATS.part, scopes: ['bench:read'], benches: ['bench-a'] }, now);
  check(partOk.principal_id === 'user:part', '九 持 bench:read 全部动作的人签 bench:read 成功');
  const partView = trying(() => D.issuePersonDelegation('user:part', { seat: SEATS.part, scopes: ['view'], benches: ['bench-a'] }, now));
  check(code(partView) === 'person_delegation_over_ceiling', '九 view 里只有 view-put 没有 view-rollback：签 view 拒', code(partView));
  const partMixed = trying(() => D.issuePersonDelegation('user:part', { seat: SEATS.part, scopes: ['bench:read', 'view'], benches: ['bench-a'] }, now));
  check(code(partMixed) === 'person_delegation_over_ceiling', '九 bench:read+view 一起签：整份拒', code(partMixed));
  const partGap = events('deny').filter((e) => e.principal_id === 'user:part').map((e) => JSON.parse(e.detail));
  check(partGap.length === 2 && partGap.every((d) => d.scope === 'view' && d.action === 'bench-store.view-rollback' && d.bench === 'bench-a'), '九 拒绝痕指的是第一个对不上的动作 view-rollback（不是 view 的第一个动作 view-put）', JSON.stringify(partGap));

  // 十 judgeDelegatedAction
  const jd = D.issuePersonDelegation('user:mgr', { seat: SEATS.mgr, scopes: ['bench:read', 'view'], benches: ['bench-a'] }, now);
  const rowsBefore = [count(), db.prepare('SELECT COUNT(*) n FROM person_delegation_events').get().n];
  const j = (action, bench = 'bench-a', at = now + 1000, id = jd.id) => D.judgeDelegatedAction(id, action, bench, at);
  const jr = (r) => (r.ok ? 'ok:' + r.scope : r.reason);
  check(jr(j('bench-store.query')) === 'ok:bench:read' && j('bench-store.query').bench === 'bench-a', '十 读动作、写明的台：放行，带回作用域与台');
  check(jr(j('bench-store.view-rollback')) === 'ok:view', '十 view 的动作放行');
  check(jr(j('bench-store.rows-write')) === 'scope-not-granted', '十 在 bench:write 里、委托没授予这档：拒 scope-not-granted');
  check(['bench-store.mcp-grant', 'bench-store.bench-create', 'nope.x', '', 7, null, undefined].every((a) => jr(j(a)) === 'action-not-delegable'), '十 不在作用域表里的动作（处理 MCP 申请、建台、不存在的、非字符串）：拒 action-not-delegable');
  check(jr(j('bench-store.query', 'bench-b')) === 'bench-not-delegated', '十 没写明的台（本人也有权限）：拒 bench-not-delegated');
  check(['bench-ghost', 'Bad Name', '', 5, null].every((b) => jr(j('bench-store.query', b)) === 'bench-not-delegated'), '十 没登记的台、坏写法、非字符串：拒 bench-not-delegated');
  check(jr(j('bench-store.query', 'bench-a', jd.expires_at)) === 'expired' && jr(j('bench-store.query', 'bench-a', jd.expires_at - 1)) === 'ok:bench:read', '十 到期那一刻起拒、之前放行');
  check(jr(j('bench-store.query', 'bench-a', now + 1000, '00000000-0000-0000-0000-000000000000')) === 'missing', '十 不存在的委托：拒 missing');
  db.prepare('UPDATE seat_assignments SET assistant = 0 WHERE id = ?').run(A.mgr);
  check(jr(j('bench-store.query')) === 'seat-lapsed', '十 助理标记摘掉后：拒 seat-lapsed');
  db.prepare('UPDATE seat_assignments SET assistant = 1 WHERE id = ?').run(A.mgr);
  check(jr(j('bench-store.query')) === 'ok:bench:read', '十 标记恢复后又放行');
  check(count() === rowsBefore[0] && db.prepare('SELECT COUNT(*) n FROM person_delegation_events').get().n === rowsBefore[1], '十 判定只读：委托行、事件行都没增');
  check(D.revokePersonDelegation('user:mgr', jd.id, now + 20) === true && jr(j('bench-store.query', 'bench-a', now + 30)) === 'revoked', '十 撤销后：拒 revoked');

  // 十 台的写法：卡片编号也认（先换成台标识）
  const cardId = Number(db.prepare("INSERT INTO workbenches (name, url, type, enabled) VALUES ('syn-card', '/apps/syn-card/', 'market-app', 1)").run().lastInsertRowid);
  db.prepare('INSERT INTO apps (slug, title) VALUES (?, ?)').run('syn-card', '合成卡片');
  createBench({ workbench_id: cardId }, 'unit', now);
  const byCard = D.issuePersonDelegation('user:mgr', { seat: SEATS.mgr, scopes: ['bench:read'], benches: [String(cardId)] }, now);
  check(JSON.stringify(byCard.benches) === JSON.stringify(['wb-' + cardId]), '十 签发时台写卡片编号：换成台标识记下', JSON.stringify(byCard.benches));
  const viaCard = D.judgeDelegatedAction(byCard.id, 'bench-store.query', String(cardId), now + 1000), viaSlug = D.judgeDelegatedAction(byCard.id, 'bench-store.query', 'wb-' + cardId, now + 1000);
  check(viaCard.ok === true && viaCard.bench === 'wb-' + cardId && viaSlug.ok === true, '十 判定时台写卡片编号、写台标识都放行（先换成台标识再对委托里写明的台）', JSON.stringify([viaCard.ok, viaCard.reason, viaSlug.ok]));

  // 十一 拒绝事件限速
  const denies = (who) => db.prepare("SELECT COUNT(*) n FROM person_delegation_events WHERE kind = 'deny' AND principal_id = ?").get(who).n;
  const bad1 = (who, at = now) => trying(() => D.issuePersonDelegation(who, { seat: SEATS.mgr, scopes: [], benches: [] }, at));
  const flood = Array.from({ length: 60 }, () => bad1('user:flood'));
  check(flood.every((e) => code(e) === 'person_delegation_person_inactive') && denies('user:flood') === D.DENY_EVENT_LIMITS.per_person_per_hour, '十一 同一个人 60 次被拒：全部仍拒，只记 ' + D.DENY_EVENT_LIMITS.per_person_per_hour + ' 行', String(denies('user:flood')));
  // 窗口是一小时：两小时前的拒绝不占今天的额度
  for (let k = 0; k < 50; k++) bad1('user:old', now - 2 * 3_600_000);
  bad1('user:old');
  check(denies('user:old') === 51, '十一 两小时前记满 50 行，现在再被拒仍记一行（窗口只看最近一小时）', String(denies('user:old')));
  const totalDeny = () => db.prepare("SELECT COUNT(*) n FROM person_delegation_events WHERE kind = 'deny' AND at > ?").get(now - 3_600_000).n;
  for (let i = 0; i < 24; i++) for (let k = 0; k < 50; k++) bad1('user:g' + i);
  check(totalDeny() === D.DENY_EVENT_LIMITS.total_per_hour, '十一 全局封顶：24 个人各 50 次后最近一小时的总数停在 ' + D.DENY_EVENT_LIMITS.total_per_hour, String(totalDeny()));
  const late = bad1('user:late');
  check(code(late) === 'person_delegation_person_inactive' && denies('user:late') === 0, '十一 封顶后新来的人被拒仍拒、不再记行');
  // 上限语境：清掉 mgr 名下此刻有效的，签满 perSeat 份后再签被拒 too-many、撤一份又能签；拒绝事件限速不拦正常签发
  for (const d of D.listPersonDelegations('user:mgr')) if (D.effectiveDelegation(d.id, now).ok) D.revokePersonDelegation('user:mgr', d.id, now + 1);
  const full = [];
  for (let i = 0; i < D.ACTIVE_LIMITS.perSeat; i++) full.push(D.issuePersonDelegation('user:mgr', { seat: SEATS.mgr, scopes: ['bench:read'], benches: ['bench-a'] }, now));
  check(code(trying(() => D.issuePersonDelegation('user:mgr', { seat: SEATS.mgr, scopes: ['bench:read'], benches: ['bench-a'] }, now))) === 'person_delegation_too_many', '十一 签满 perSeat 份后再签拒 too-many');
  D.revokePersonDelegation('user:mgr', full[0].id, now + 1);
  check(code(trying(() => D.issuePersonDelegation('user:mgr', { seat: SEATS.mgr, scopes: ['bench:read'], benches: ['bench-a'] }, now))) === null && events('issue').length >= 1, '十一 撤一份后又能签：拒绝事件限速封顶不影响正常签发');
  // 清场：六节的 fresh() 要在同席位再签满 3 份，把 mgr 名下此刻有效的清零让出
  for (const d of D.listPersonDelegations('user:mgr')) if (D.effectiveDelegation(d.id, now).ok) D.revokePersonDelegation('user:mgr', d.id, now + 1);

  // 六 读时现判
  const fresh = () => D.issuePersonDelegation('user:mgr', { seat: SEATS.mgr, scopes: ['bench:read', 'view'], benches: ['bench-a'] }, now);
  const why = (d, at = now + 1000) => { const r = D.effectiveDelegation(d.id, at); return r.ok ? 'ok' : r.reason; };
  const e1 = fresh();
  check(why(e1) === 'ok', '六 原样的仍有效');
  check(D.effectiveDelegation('00000000-0000-0000-0000-000000000000').reason === 'missing', '六 不存在：missing');
  check(why(e1, e1.expires_at) === 'expired' && why(e1, e1.expires_at - 1) === 'ok', '六 到期那一刻起失效、之前仍有效');
  check(D.revokePersonDelegation('user:mem', e1.id, now) === false && why(e1) === 'ok', '七 别人撤不了');
  check(D.revokePersonDelegation('user:mgr', e1.id, now + 5) === true && why(e1) === 'revoked', '七 本人撤销后失效');
  check(D.revokePersonDelegation('user:mgr', e1.id, now + 9) === false && db.prepare('SELECT revoked_at FROM person_delegations WHERE id = ?').get(e1.id).revoked_at === now + 5, '七 已撤的再撤返回 false、撤销时间不动');
  check(events('revoke').filter((e) => e.delegation_id === e1.id).length === 1, '七 撤销留一条 revoke 痕（再撤不重复记）');

  const e2 = fresh();
  db.prepare('UPDATE seat_assignments SET assistant = 0 WHERE id = ?').run(A.mgr);
  check(why(e2) === 'seat-lapsed', '六 助理标记摘掉后失效');
  db.prepare('UPDATE seat_assignments SET assistant = 1 WHERE id = ?').run(A.mgr);
  check(why(e2) === 'ok', '六 标记恢复（同一条分配）又有效');
  db.prepare('UPDATE seat_assignments SET ended_at = ?, ended_by = ? WHERE id = ?').run(now + 10, 'unit', A.mgr);
  check(why(e2) === 'seat-lapsed', '六 分配结束后失效');
  const A2 = assign('user:mgr', SEATS.mgr, true);
  check(A2 !== A.mgr && why(e2) === 'seat-lapsed', '六 同一席位又分回来（新分配行号）旧委托仍失效，不继承');
  const e3 = D.issuePersonDelegation('user:mgr', { seat: SEATS.mgr, scopes: ['bench:read'], benches: ['bench-a'] }, now);
  check(e3.assignment_id === A2 && why(e3) === 'ok', '六 新分配上可以重新签');

  const m1 = D.issuePersonDelegation('user:mem', { seat: SEATS.mem, scopes: ['bench:read'], benches: ['bench-a'] }, now);
  check(why(m1) === 'ok', '六 领域成员的委托有效');
  check(grants.revoke(grantIds.mem, owner, '合成收回').ok === true && why(m1) === 'over-ceiling', '六 本人授予被收回后：此刻不再不超过本人，委托失效（按当下权限重判）');
  const e4 = fresh();
  principals.setStatus('user:mgr', 'disabled', 'unit', '合成停用');
  check(why(e4) === 'person-inactive', '六 本人被停用后失效');
  check(D.listPersonDelegations('user:mem').every((d) => d.principal_id === 'user:mem') && D.listPersonDelegations('user:mgr').length >= 5 && D.listPersonDelegations('user:ghost').length === 0, '六 清单只列自己的');

  // 八 只增
  const one = events('issue')[0];
  check(code(trying(() => db.prepare('UPDATE person_delegation_events SET detail = ? WHERE seq = ?').run('{}', one.seq))) !== null, '八 事件表不能改');
  check(code(trying(() => db.prepare('DELETE FROM person_delegation_events WHERE seq = ?').run(one.seq))) !== null, '八 事件表不能删');
  check(code(trying(() => db.prepare("UPDATE person_delegations SET scopes = '[\"view\"]' WHERE id = ?").run(e2.id))) !== null, '八 签发内容不能改（作用域）');
  check(code(trying(() => db.prepare('UPDATE person_delegations SET expires_at = expires_at + 1000 WHERE id = ?').run(e2.id))) !== null, '八 签发内容不能改（期限）');
  check(code(trying(() => db.prepare('UPDATE person_delegations SET revoked_at = NULL, revoked_by = NULL WHERE id = ?').run(e1.id))) !== null, '八 已撤销的不能恢复');
  check(code(trying(() => db.prepare('UPDATE person_delegations SET revoked_at = ? WHERE id = ?').run(now, e3.id))) !== null, '八 撤销要同时写撤销人（只写时间被库的约束拒）');
  check(code(trying(() => db.prepare('DELETE FROM person_delegations WHERE id = ?').run(e2.id))) !== null, '八 委托行不能删');
  check(code(trying(() => db.prepare('INSERT INTO person_delegation_events (at, kind, principal_id) VALUES (1, ?, ?)').run('other', 'user:x'))) !== null, '八 事件类型只认 issue / revoke / deny');
} catch (e) {
  fail++;
  console.log('  ✗ 没跑完：' + (e?.stack ?? e));
} finally {
  rmSync(OUT, { recursive: true, force: true });
  console.log('\nperson-delegations-unit: ' + pass + ' 过 / ' + fail + ' 败');
  exitCode = fail ? 1 : 0;
}
process.exit(exitCode);
