#!/usr/bin/env node
// ci-suite: identity
/**
 * #1107 B-3 第一片：按人代办委托的内部层（server/src/services/person-delegations.ts）。
 * 在进程内起真实的主体、授予、团队服务和台登记（隔离的临时数据目录，不起 HTTP、不碰生产），合成夹具：
 *   一 签发：管理层的人在两个台上签 bench:read+bench:write+view 成功；有分配的助理席位；默认 30 天；留一条 issue 痕。
 *   二 不超过本人：台 A 上有部门成员授予的人，只能在台 A 上签，签台 B 或 A+B 整份拒（over-ceiling）、不落行；没有任何授予的人什么都签不了。
 *   三 席位：只能签给「分给自己、并标了助理」的席位；别人的助理席位、自己没标助理的席位、不存在的席位都拒。
 *   四 作用域与输入：grants、report-dimensions 暂不能委托；未知作用域、未知字段、坏期限、没登记的台、空台单都拒；每次拒绝都留 deny 痕。
 *   五 停用的人不能签。
 *   六 读时现判（effectiveDelegation）：撤销、到期、席位分配结束、助理标记摘掉、改派后重新分回来（分配行号变了）、
 *      本人授予被收回（此刻不再不超过本人）、本人被停用——都不再有效；原样的仍有效。
 *   七 撤销：只有签的人撤得了自己的；已撤的再撤返回 false。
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
  const { MCP_TOOLS } = await import(src('mcp-tools.ts'));
  const { ASKED } = await import(src('judgment-builtins.ts'));
  const { createBench } = await import(src('services/bench-registry.ts'));
  const { legacySeed } = await import(pathToFileURL(join(HERE, 'lib', 'legacy-dept-seed.mjs')).href);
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
  grants.setRoles(buildRoles(orgRolesFromConfig({}).roles, catalog)); // 和服务器起来时一样：平台预设 + 初始组织角色（含 dept-member）
  const owner = { by: 'cli', principal: null, owner: true };
  const PEOPLE = ['mgr', 'mem', 'none', 'off'];
  for (const p of PEOPLE) principals.bindIdentity({ provider: 'fake', externalId: p, principal: 'user:' + p, create: true, displayName: '合成' + p });

  const seed = legacySeed(join(DATA, 'workbench-market.db'));
  seed.department('alpha', '合成部门甲');
  const grantIds = { mgr: seed.grant('user:mgr', 'management', '*'), mem: seed.grant('user:mem', 'dept-member', 'dept:alpha') };
  const now = Date.now();
  createBench({ slug: 'bench-a', title: 'A', department: 'alpha' }, 'unit', now);
  createBench({ slug: 'bench-b', title: 'B' }, 'unit', now);

  // 合成节点：名册里有、对端登记启用（团队页「节点换了不算」的核对条件）
  const HOST = 'a1b2c3d4', ROOT1 = 'https://node1.synthetic.invalid', FP1 = 'sha256:' + 'a1'.repeat(32), TEAM = 'team-x';
  const iso = new Date(now).toISOString();
  db.prepare('INSERT INTO a2a_roster_nodes (host, peer_root, peer_zone, reported_at, received_at, key_fingerprint) VALUES (?, ?, ?, ?, ?, ?)').run(HOST, ROOT1, 'zone1', iso, iso, FP1);
  db.prepare("INSERT INTO a2a_peers (id, root_url, zone, name, status, key_fingerprint, registered_by, registered_at, updated_at) VALUES (?, ?, ?, ?, 'active', ?, 'cli', ?, ?)").run('peer-syn-1', ROOT1, 'zone1', '合成节点', FP1, iso, iso);
  const SEATS = {};
  for (const [k, n] of [['mgr', 1], ['mem', 2], ['mem2', 3], ['none', 4], ['off', 5], ['spare', 6]]) {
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

  // 二 不超过本人
  const rows0 = count();
  check(D.issuePersonDelegation('user:mem', { seat: SEATS.mem, scopes: ['bench:read', 'bench:write', 'view'], benches: ['bench-a'] }, now).principal_id === 'user:mem', '二 部门成员在本部门的台 A 上签成功');
  const over = trying(() => D.issuePersonDelegation('user:mem', { seat: SEATS.mem, scopes: ['bench:read'], benches: ['bench-b'] }, now));
  check(over?.status === 403 && code(over) === 'person_delegation_over_ceiling', '二 在没绑部门的台 B 上签：拒 over-ceiling', code(over));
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
  check(events('revoke').length === 1 && events('revoke')[0].delegation_id === e1.id, '七 撤销留一条 revoke 痕（再撤不重复记）');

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
  check(why(m1) === 'ok', '六 部门成员的委托有效');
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
