#!/usr/bin/env node
// ci-suite: identity
/**
 * 团队归属绑节点本身（根地址 + 完整指纹）的对抗组。全是合成数据：隔离的数据目录，节点、人、领域都是编的，不碰任何外部系统。
 *
 *   一、正常：认领、指定负责人、分配成员时记下这个 host 现在的节点（名册里的根地址、对端登记里的完整指纹）；负责人、成员的主人、事项归属都算数
 *   二、名册被清、别的节点报了同一个 8 位号（根地址、指纹都不同）：原负责人、成员的主人、认领都不转给它——
 *       负责人没了、成员不归谁、这个人「我分到的成员」「我负责的团队」里都没了、团队状态是 node-changed、细到团队的台绑不上；
 *       「等你拍板」的团队归属列出来；重新认领、指定、分配以后算数，旧的那几行自动结束（记 system:node-changed）
 *   三、同一个根地址换了钥（指纹变了）：同样不算数
 *   四、对端停用：不算数；恢复启用（同一根地址、同一指纹）就又算数
 *   五、节点没核过（名册里没有、对端没登记、对端没有指纹、对端停用）：认领、指定负责人、分配都拒（409 node_unverified），什么都不写
 *   六、存量回填只做一次：加列那一次按当时的名册回填；回填不上的留空、不算数；以后再启动、哪怕那个号后来有了名册，也不回填（不让后来的节点接走）
 *   七、「等你拍板」：团队归属要重新确认的，管理层、管理员看得到；普通员工看不到；不露节点标识以外的东西
 *   八、#1101 S1：所挂领域上生效的领域负责人授予自动算团队负责人（来源 area、带领域）；待放行、撤销、人停用不算；
 *       另外指定的不受影响、同一个人两种来源只列一次；移除按移除后的有效集合判断；领域来的不能当另外指定的移除；mine 一致
 *
 *   node scripts/team-node-binding-test.mjs
 */
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from './owned-script-fixture.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const OUT = join(ROOT, 'tmp', `team-node-binding-${process.pid}-${Date.now().toString(36)}`);
const at = (p) => JSON.stringify(pathToFileURL(join(ROOT, p)).href);
const PRELOAD = pathToFileURL(join(HERE, 'identity-fake-preload.mjs')).href;

let pass = 0, fail = 0;
const check = (ok, label, detail = '') => { if (ok) pass++; else fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${ok || !detail ? '' : `（${detail}）`}`); };
const show = (v) => JSON.stringify(v);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 在一个独立进程里（指定的数据目录）跑一段用到服务的代码，把它 console.log('OUT ' + JSON) 的东西拿回来 */
function inProc(name, dataDir, body) {
  const file = join(OUT, `${name}.mjs`);
  writeFileSync(file, `
const { db } = await import(${at('server/src/db.ts')});
const { svc } = await import(${at('server/src/context.ts')});
const { parseBinding } = await import(${at('server/src/services/bench-registry.ts')});
const teams = svc('teams');
const seedNode = (host, root, fp, status = 'active') => {
  // 名册以（根地址，完整指纹）为键：这个号原来的名册连席位一起换成这一份（指纹就是这台节点签名用的那把）
  db.prepare('DELETE FROM a2a_roster_nodes WHERE host = ?').run(host);
  db.prepare("INSERT INTO a2a_roster_nodes (host, peer_root, key_fingerprint, peer_zone, reported_at, received_at) VALUES (?, ?, ?, 'zsyn', '0', '0')").run(host, root, fp);
  // 这个号原来报的席位，现在由这台节点报（同一份席位）
  db.prepare('UPDATE a2a_roster_node_seats SET peer_root = ?, key_fingerprint = ? WHERE host = ?').run(root, fp, host);
  db.prepare("INSERT INTO a2a_peers (id, root_url, zone, name, status, key_fingerprint, registered_by, registered_at, updated_at) VALUES (?, ?, 'zsyn', '合成节点', ?, ?, 'seed', '0', '0') ON CONFLICT(root_url) DO UPDATE SET status = excluded.status, key_fingerprint = excluded.key_fingerprint").run('peer-' + root.length + '-' + Math.random().toString(36).slice(2), root, status, fp);
};
const seats = (host, team, list) => { const ins = db.prepare("INSERT INTO a2a_roster_node_seats (peer_root, key_fingerprint, host, team, seat, seat_id, name, role, online, queued, last_active_at, first_seen_at) VALUES ((SELECT peer_root FROM a2a_roster_nodes WHERE host = ?1 ORDER BY rowid LIMIT 1), (SELECT key_fingerprint FROM a2a_roster_nodes WHERE host = ?1 ORDER BY rowid LIMIT 1), ?1, ?2, ?3, ?4, ?5, ?6, 1, 0, '', '0')"); db.prepare('DELETE FROM a2a_roster_node_seats WHERE host = ?').run(host); for (const s of list) ins.run(host, team, s.seat, s.seat_id, s.seat, s.role ?? 'member'); };
const person = (id) => db.prepare("INSERT INTO principals (id, id_key, kind, display_name, status) VALUES (?, ?, 'person', ?, 'active') ON CONFLICT(id) DO NOTHING").run(id, id, 'Synthetic ' + id);
// 部门清退（属主 2026-12-21）：部门表已删，团队认领只认领域。原来建部门的地方改成经领域服务建同标识的领域（没负责人：pending-lead）
const mkArea = (id) => { const r = svc('areas').create({ id, name: '合成' + id }, { by: 'test', principal: null }, 1); if (!r.ok) throw new Error('领域建不起来：' + JSON.stringify(r)); };
const A = { by: 'test-management', principal: null };
let out = {};
${body}
console.log('OUT ' + JSON.stringify(out));
process.exit(0);
`);
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', file], { env: { ...process.env, DATA_DIR: dataDir, NODE_ENV: 'test' }, encoding: 'utf8', timeout: 120000 });
  const m = /OUT (.*)/.exec(r.stdout);
  if (!m) throw new Error(`${name} 跑不起来：${(r.stderr || r.stdout).slice(-900)}`);
  return JSON.parse(m[1]);
}

const H = 'a1b2c3d4', TEAM = 'zsyn/canvas/alpha-team';
const R1 = 'https://node-one.synthetic.invalid', F1 = 'sha256:' + '1'.repeat(64);
const R2 = 'https://node-impostor.synthetic.invalid', F2 = 'sha256:' + '2'.repeat(64);
const F3 = 'sha256:' + '3'.repeat(64);
const R4 = 'https://node-squatter.synthetic.invalid', F4 = 'sha256:' + '4'.repeat(64);
const SEAT = { seat: 'zsyn/0000000a', seat_id: 'seat-0000000a' };

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
let child = null;
try {
  // ---------- 一 ~ 五（服务层） ----------
  const o = inProc('scenarios', join(OUT, 'data-1'), `
const K = { host: '${H}', team: '${TEAM}' };
const S = { ...K, seat: '${SEAT.seat}', seat_id: '${SEAT.seat_id}' };
for (const p of ['user:lead1', 'user:owner1', 'user:lead2']) person(p);
mkArea('sales');
// 五：节点没核过——名册里没有 / 对端没登记 / 没指纹 / 停用：都拒、不写
const refused = {};
db.prepare("INSERT INTO a2a_roster_nodes (host, peer_root, key_fingerprint, peer_zone, reported_at, received_at) VALUES ('${H}', '${R1}', '${F1}', 'zsyn', '0', '0')").run();
seats('${H}', '${TEAM}', [${JSON.stringify(SEAT)}]);
refused.noPeer = teams.claim(K, 'sales', A, 1).code ?? 'ok';
db.prepare("INSERT INTO a2a_peers (id, root_url, zone, name, status, key_fingerprint, registered_by, registered_at, updated_at) VALUES ('p1', '${R1}', 'zsyn', '合成节点', 'active', '', 'seed', '0', '0')").run();
refused.noFp = teams.claim(K, 'sales', A, 1).code ?? 'ok';
db.prepare("UPDATE a2a_peers SET key_fingerprint = '${F1}', status = 'disabled' WHERE root_url = '${R1}'").run();
refused.disabled = teams.claim(K, 'sales', A, 1).code ?? 'ok';
refused.rows = db.prepare('SELECT COUNT(*) AS n FROM teams').get().n;
out.refused = refused;
db.prepare("UPDATE a2a_peers SET status = 'active' WHERE root_url = '${R1}'").run();
// 一：正常
out.claim = teams.claim(K, 'sales', A, 10).ok;
out.lead = teams.addLead(K, 'user:lead1', A, 11).ok;
out.assign = teams.assign(S, 'user:owner1', A, 12).ok;
const snap = () => ({
  status: teams.status(K), leads: teams.leads(K).map((l) => l.principal), owner: teams.ownerAt(S, 100), owners: teams.ownersAt([{ key: S, at: 100 }]),
  assignedTo: teams.assignedTo('user:owner1').length, history: teams.assignmentHistory('user:owner1').length, leadOf: teams.explicitLeadOf('user:lead1').length,
  member: teams.allViews().find((t) => t.host === K.host && t.team === K.team)?.members?.find((m) => m.seat_id === S.seat_id)?.assigned_to?.principal ?? null,
  stale: teams.staleBindings(), bench: (() => { try { parseBinding({ department: 'sales', team_host: K.host, team: K.team }); return 'ok'; } catch (e) { return e.message; } })(),
});
out.normal = snap();
const sessionTarget = (person, key = S, node) => teams.resolveSeatSessionTarget(person, key, node);
const allowed = (person, key = S) => sessionTarget(person, key)?.ok === true;
const notFound = (person, key = S) => sessionTarget(person, key)?.http === 404;
const target = sessionTarget('user:owner1', { ...S, seat: 'zsyn/11111111' });
out.session = {
  assigned: target?.ok === true && target.seat.seat === S.seat && target.seat.seat_id === S.seat_id
    && target.node.peer_root === '${R1}' && target.node.key_fingerprint === '${F1}',
  currentByHandle: allowed('user:owner1', { ...S, seat_id: '' }),
  lead: allowed('user:lead1'),
  unrelated: notFound('user:lead2'),
  missing: notFound('user:lead1', { ...S, seat: 'zsyn/11111111', seat_id: '' }),
  forgedId: notFound('user:lead1', { ...S, seat_id: 'other' }),
  noPrincipal: sessionTarget(null)?.http === 401,
};
db.prepare("UPDATE principals SET status = 'disabled' WHERE id = 'user:owner1'").run();
out.session.inactive = sessionTarget('user:owner1')?.http === 401;
db.prepare("UPDATE principals SET status = 'active' WHERE id = 'user:owner1'").run();
// 分配保留相同 seat_id，但当时的团队已不是此会话所在团队。
db.prepare("UPDATE seat_assignments SET team = 'zsyn/canvas/old-team' WHERE seat_id = ?").run(S.seat_id);
out.session.teamDrift = notFound('user:owner1');
db.prepare('UPDATE seat_assignments SET team = ? WHERE seat_id = ?').run(K.team, S.seat_id);
// 同一节点上 seat_id 重复时，不能任取一行转发会话。
db.prepare("INSERT INTO a2a_roster_node_seats (peer_root, key_fingerprint, host, team, seat, seat_id, name, role, online, queued, last_active_at, first_seen_at) VALUES (?, ?, ?, ?, ?, ?, '合成重复席位', 'member', 1, 0, '', '0')").run('${R1}', '${F1}', K.host, 'zsyn/canvas/other-team', 'zsyn/0000000b', S.seat_id);
out.session.ambiguousId = notFound('user:lead1') && notFound('user:owner1', { ...S, seat_id: '' });
db.prepare('DELETE FROM a2a_roster_node_seats WHERE host = ? AND seat = ?').run(K.host, 'zsyn/0000000b');
out.stamped = db.prepare("SELECT (SELECT peer_root || '|' || key_fingerprint FROM teams) AS t, (SELECT peer_root || '|' || key_fingerprint FROM team_leads) AS l, (SELECT peer_root || '|' || key_fingerprint FROM seat_assignments) AS a, (SELECT COUNT(*) FROM team_events WHERE peer_root = '${R1}' AND key_fingerprint = '${F1}') AS ev").get();
// 二：名册被清，别的节点报了同一个号
db.prepare("DELETE FROM a2a_roster_nodes WHERE host = '${H}'").run();
seedNode('${H}', '${R2}', '${F2}');
seats('${H}', '${TEAM}', [${JSON.stringify(SEAT)}]);
out.impostor = snap();
out.session.replacement = notFound('user:owner1') && notFound('user:lead1');
out.impostorAttempt = { lead: teams.addLead(K, 'user:lead2', A, 20).code ?? 'ok', assign: teams.assign(S, 'user:lead2', A, 20).code ?? 'ok' };
// 管理层重新认领、指定、分配：算数；旧行自动结束
out.reclaim = teams.claim(K, 'sales', A, 30).changed;
out.endedAtClaim = db.prepare("SELECT (SELECT COUNT(*) FROM team_leads WHERE ended_by = 'system:node-changed' AND ended_at = 30) AS l, (SELECT COUNT(*) FROM seat_assignments WHERE ended_by = 'system:node-changed' AND ended_at = 30) AS a").get();
out.relead = teams.addLead(K, 'user:lead1', A, 31).added;
out.reassign = teams.assign(S, 'user:owner1', A, 32).ok;
out.after = snap();
const newTarget = sessionTarget('user:owner1');
out.session.boundCurrent = newTarget?.ok === true && sessionTarget('user:owner1', S, newTarget.node).ok;
out.session.boundOldRoot = target?.ok === true && sessionTarget('user:owner1', S, target.node).http === 404;
out.session.boundOldKey = newTarget?.ok === true && sessionTarget('user:lead1', S, { ...newTarget.node, key_fingerprint: '${F3}' }).http === 404;
out.eventsLead = teams.events(K, true).map((e) => e.kind);
out.eventsAll = teams.events(K).map((e) => e.kind);
out.ended = db.prepare("SELECT (SELECT COUNT(*) FROM team_leads WHERE ended_by = 'system:node-changed') AS l, (SELECT COUNT(*) FROM seat_assignments WHERE ended_by = 'system:node-changed') AS a").get();
// 三：同一根地址换了钥
db.prepare("UPDATE a2a_peers SET key_fingerprint = '${F3}' WHERE root_url = '${R2}'").run();
out.rekey = snap();
out.session.rekey = notFound('user:owner1') && notFound('user:lead1');
// 四：对端停用、恢复
db.prepare("UPDATE a2a_peers SET key_fingerprint = '${F2}', status = 'disabled' WHERE root_url = '${R2}'").run();
out.disabled = snap();
out.session.disabled = notFound('user:owner1') && notFound('user:lead1');
// 对端停用时团队显示「节点换了」：节点名字、名册停推的提示照样给（属主要靠它去找那台机器），只是展示，不认人
out.disabledNode = teams.nodeInfo('${H}');
const seatRel = async () => (await import(${at('server/src/team-relation.ts')})).relationOf({ seat: S }, { seat: S }).relations.sort();
// 席位作主体：对端停用时这个席位不算在团队里（不给 team-seat、router、same-seat）
out.seatRelDisabled = await seatRel();
db.prepare("UPDATE a2a_roster_nodes SET received_at = '2000-01-01 00:00:00' WHERE host = '${H}'").run();
out.disabledStale = { one: teams.rosterStaleness('${H}', Date.parse('2026-11-13T00:00:00Z')).roster_stale, list: teams.staleRosters(Date.parse('2026-11-13T00:00:00Z')).some((r) => r.host === '${H}' && r.node_name === '合成节点') };
db.prepare("UPDATE a2a_roster_nodes SET received_at = '0' WHERE host = '${H}'").run();
db.prepare("UPDATE a2a_peers SET status = 'active' WHERE root_url = '${R2}'").run();
out.restored = snap();
out.session.restored = allowed('user:owner1') && allowed('user:lead1');
out.seatRelRestored = await seatRel();
// 撞号：另一个根地址、另一把键也报了这个号（对端启用）——同一个号下两个节点，两个都不算：现在的归属不算数；停用撞号的那台后恢复
db.prepare("INSERT INTO a2a_roster_nodes (host, peer_root, key_fingerprint, peer_zone, reported_at, received_at) VALUES ('${H}', '${R4}', '${F4}', 'zsyn', '0', '0')").run();
db.prepare("INSERT INTO a2a_peers (id, root_url, zone, name, status, key_fingerprint, registered_by, registered_at, updated_at) VALUES ('p-squat', '${R4}', 'zsyn', '撞号的', 'active', '${F4}', 'seed', '0', '0')").run();
// 撞号那台的名册里，同一个团队下还有一个原来那台没有的席位
db.prepare("INSERT INTO a2a_roster_node_seats (peer_root, key_fingerprint, host, team, seat, seat_id, name, role, online, queued, last_active_at, first_seen_at) VALUES ('${R4}', '${F4}', '${H}', '${TEAM}', 'zsyn/0000004a', 'seat-squat-only', '撞号节点上的成员', 'member', 1, 0, '', '0')").run();
out.collide = snap();
out.collideNode = (await import(${at('server/src/services/team.ts')})).currentNode('${H}');
db.prepare("UPDATE a2a_peers SET status = 'disabled' WHERE root_url = '${R4}'").run();
out.collideResolved = snap();
// 停用撞号那台之后：只在它名册里的席位不认（分配、改派都 404 seat_not_in_roster，什么都不写）；原来那台的席位照常能分
{
  const SQ = { ...K, seat: 'zsyn/0000004a', seat_id: 'seat-squat-only' };
  const n0 = db.prepare("SELECT COUNT(*) AS n FROM seat_assignments WHERE seat_id = 'seat-squat-only'").get().n;
  out.squatSeat = { assign: teams.assign(SQ, 'user:lead2', A, 50).code ?? 'ok', reassign: teams.reassign(SQ, 'user:lead2', A, 51).code ?? 'ok',
    written: db.prepare("SELECT COUNT(*) AS n FROM seat_assignments WHERE seat_id = 'seat-squat-only'").get().n - n0,
    legit: teams.reassign(S, 'user:lead2', A, 52).ok === true };
}
out.resolvedNode = (await import(${at('server/src/services/team.ts')})).currentNode('${H}');
`);
  check(show(o.refused) === show({ noPeer: 'node_unverified', noFp: 'node_unverified', disabled: 'node_unverified', rows: 0 }),
    '节点没核过（对端没登记、没有指纹、停用）：认领拒（409 node_unverified），什么都不写', show(o.refused));
  check(o.claim && o.lead && o.assign && o.normal.status === 'active' && show(o.normal.leads) === show(['user:lead1']) && o.normal.owner === 'user:owner1' && o.normal.owners[0] === 'user:owner1'
      && o.normal.assignedTo === 1 && o.normal.history === 1 && o.normal.leadOf === 1 && o.normal.member === 'user:owner1' && o.normal.stale.length === 0 && o.normal.bench === 'ok'
      && o.stamped.t === `${R1}|${F1}` && o.stamped.l === `${R1}|${F1}` && o.stamped.a === `${R1}|${F1}` && o.stamped.ev >= 3,
    '正常：认领、负责人、分配、团队事件都记下根地址和完整指纹；负责人、成员的主人、事项归属、细到团队的台都算数', show({ normal: o.normal, stamped: o.stamped }));
  check(o.session.assigned && o.session.currentByHandle && o.session.lead,
    '会话目标：只返回名册里的当前席位和对端根地址、完整指纹；席位所有人和负责人通过', show(o.session));
  check(o.session.unrelated && o.session.missing && o.session.forgedId && o.session.noPrincipal && o.session.inactive && o.session.teamDrift,
    '会话目标：拒绝未登录、停用、无关人员、伪造席位和已经移出团队的旧分配', show(o.session));
  check(o.session.replacement && o.session.rekey && o.session.disabled && o.session.restored,
    '会话目标：换节点、换钥、停用时拒绝，恢复相同节点后沿用现行关系', show(o.session));
  check(o.session.ambiguousId, '会话目标：同一可信节点重复了固定席位标识，按标识或句柄请求均拒', show(o.session));
  check(o.session.boundCurrent && o.session.boundOldRoot && o.session.boundOldKey,
    '会话目标：重新核对先前的根地址与完整指纹，已有新分配也不会复用旧绑定', show(o.session));
  const gone = (x) => x.status === 'node-changed' && x.leads.length === 0 && x.owner === null && x.owners[0] === null && x.assignedTo === 0 && x.history === 0 && x.leadOf === 0 && x.member === null && x.bench !== 'ok';
  check(gone(o.impostor) && show(o.impostor.stale) === show([{ host: H, team: TEAM, claim: true, leads: 1, assignments: 1 }]),
    '名册被清、别的节点报了同一个号：原负责人、成员的主人、认领都不转给它（负责人没了、成员不归谁、「我分到的」「我负责的」都没了、团队 node-changed、台绑不上）；团队归属列进待重新确认', show(o.impostor));
  check(show(o.impostorAttempt) === show({ lead: 'team_not_claimed', assign: 'team_not_claimed' }),
    '……在重新认领之前，往这个团队里指定负责人、分配成员都拒', show(o.impostorAttempt));
  check(o.reclaim === true && o.relead === true && o.reassign === true && o.after.status === 'active' && show(o.after.leads) === show(['user:lead1']) && o.after.owner === 'user:owner1' && o.after.stale.length === 0
      && o.ended.l === 1 && o.ended.a === 1,
    '管理层重新认领、指定、分配以后算数（记下现在的节点）；记在旧节点上的那几行自动结束（system:node-changed），待重新确认的清空', show({ after: o.after, ended: o.ended }));
  check(o.endedAtClaim.l === 1 && o.endedAtClaim.a === 1,
    '……重新认领的那一刻，旧节点上还挂着的负责人和分配就一起结束（不等重新指定、分配）', show(o.endedAtClaim));
  check(show(o.eventsLead) === show(['claim', 'lead-add', 'assign']) && show(o.eventsAll) === show(['claim', 'lead-add', 'assign', 'claim', 'lead-add', 'assign']),
    '团队留痕：负责人口径只给记在现在这个节点上的那几行（看不到旧节点时期的认领、分配和当时分到成员的人）；管理员、管理层口径看全部历史', show({ lead: o.eventsLead, all: o.eventsAll }));
  check(gone(o.rekey), '同一根地址换了钥（指纹变了）：归属同样不算数', show(o.rekey));
  check(gone(o.disabled) && o.restored.status === 'active' && o.restored.owner === 'user:owner1',
    '对端停用：不算数；恢复启用（同一根地址、同一指纹）就又算数', show({ disabled: o.disabled.status, restored: o.restored.status }));
  check(o.seatRelDisabled.length === 0 && o.seatRelRestored.includes('team-seat') && o.seatRelRestored.includes('same-seat'),
    '席位作主体（relationOf）：对端停用时不给 team-seat、same-seat（节点核不过就不认这个席位）；恢复后照常', show({ disabled: o.seatRelDisabled, restored: o.seatRelRestored }));
  check(o.disabledNode?.node_name === '合成节点' && o.disabledStale.one === true && o.disabledStale.list === true,
    '……对端停用、团队显示「节点换了」时，节点名字和名册停推的提示照样给（只是展示）', show({ node: o.disabledNode, stale: o.disabledStale }));
  check(o.squatSeat.assign === 'seat_not_in_roster' && o.squatSeat.reassign === 'seat_not_in_roster' && o.squatSeat.written === 0 && o.squatSeat.legit,
    '撞号那台停用之后：只在它名册里的席位不认——分配、改派都 404 seat_not_in_roster、什么都不写；原来那台的席位照常能改派', show(o.squatSeat));
  check(o.collide.leads.length === 0 && o.collide.owner === null && o.collide.assignedTo === 0 && o.collide.leadOf === 0 && o.collide.member === null && o.collide.bench !== 'ok'
      && o.collideNode === null && o.collideResolved.status === 'active' && o.collideResolved.owner === 'user:owner1' && show(o.collideResolved.leads) === show(['user:lead1'])
      && show(o.resolvedNode) === show({ peer_root: R2, key_fingerprint: F2 }),
    '撞号：另一个节点也报了这个号（对端启用）——两个都不算，负责人、成员的主人、「我分到的」「我负责的」、细到团队的台都不算数；停用撞号那台后恢复', show({ collide: o.collide, node: o.collideNode, resolved: o.collideResolved.status, resolvedNode: o.resolvedNode }));

  // ---------- 六、存量回填只做一次 ----------
  const d6 = join(OUT, 'data-6');
  inProc('fresh', d6, `out.ok = 1;`); // 建一个新库
  {
    // 退回加列之前的样子：去掉两列，放几行存量；B 这个号此时没有对端
    const db = new DatabaseSync(join(d6, 'workbench-market.db'));
    try {
      for (const t of ['teams', 'team_leads', 'seat_assignments', 'team_events']) { db.exec(`ALTER TABLE ${t} DROP COLUMN peer_root`); db.exec(`ALTER TABLE ${t} DROP COLUMN key_fingerprint`); }
      db.prepare("INSERT INTO a2a_roster_nodes (host, peer_root, key_fingerprint, peer_zone, reported_at, received_at) VALUES ('aaaa0001', 'https://legacy-a.synthetic.invalid', 'sha256:aaaa000100000000000000000000000000000000000000000000000000000000', 'zsyn', '0', '0')").run();
      db.prepare("INSERT INTO a2a_peers (id, root_url, zone, name, status, key_fingerprint, registered_by, registered_at, updated_at) VALUES ('pa', 'https://legacy-a.synthetic.invalid', 'zsyn', '', 'active', 'sha256:aaaa000100000000000000000000000000000000000000000000000000000000', 'seed', '0', '0')").run();
      for (const h of ['aaaa0001', 'bbbb0002']) {
        db.prepare("INSERT INTO teams (host, team, department_id, claimed, claimed_by, claimed_at, updated_at) VALUES (?, 'zsyn/canvas/t', '', 0, '', NULL, 1)").run(h);
        db.prepare("INSERT INTO team_leads (host, team, principal_id, added_by, added_at) VALUES (?, 'zsyn/canvas/t', 'user:x', 'seed', 1)").run(h);
        db.prepare("INSERT INTO seat_assignments (host, team, seat, seat_id, principal_id, assigned_by, assigned_at) VALUES (?, 'zsyn/canvas/t', 'zsyn/00000001', 'sid-1', 'user:x', 'seed', 1)").run(h);
      }
    } finally { db.close(); }
  }
  const m1 = inProc('migrate', d6, `out.rows = db.prepare("SELECT 'leads' AS t, host, peer_root, key_fingerprint FROM team_leads UNION ALL SELECT 'asg', host, peer_root, key_fingerprint FROM seat_assignments UNION ALL SELECT 'team', host, peer_root, key_fingerprint FROM teams ORDER BY 1, 2").all();`);
  {
    const db = new DatabaseSync(join(d6, 'workbench-market.db'));
    try {
      // B 这个号后来有了名册和启用的对端（可能是任何节点）
      db.prepare("INSERT INTO a2a_roster_nodes (host, peer_root, key_fingerprint, peer_zone, reported_at, received_at) VALUES ('bbbb0002', 'https://latecomer.synthetic.invalid', 'sha256:bbbb000200000000000000000000000000000000000000000000000000000000', 'zsyn', '0', '0')").run();
      db.prepare("INSERT INTO a2a_peers (id, root_url, zone, name, status, key_fingerprint, registered_by, registered_at, updated_at) VALUES ('pb', 'https://latecomer.synthetic.invalid', 'zsyn', '', 'active', 'sha256:bbbb000200000000000000000000000000000000000000000000000000000000', 'seed', '0', '0')").run();
    } finally { db.close(); }
  }
  const m2 = inProc('restart', d6, `out.b = db.prepare("SELECT peer_root, key_fingerprint FROM team_leads WHERE host = 'bbbb0002'").get(); out.leadOfX = teams.explicitLeadOf('user:x').map((k) => k.host);`);
  const byHost = (t, h) => m1.rows.find((r) => r.t === t && r.host === h);
  check(['leads', 'asg', 'team'].every((t) => byHost(t, 'aaaa0001')?.peer_root === 'https://legacy-a.synthetic.invalid' && byHost(t, 'aaaa0001')?.key_fingerprint === 'sha256:aaaa000100000000000000000000000000000000000000000000000000000000' && byHost(t, 'bbbb0002')?.peer_root === '' && byHost(t, 'bbbb0002')?.key_fingerprint === ''),
    '存量回填：加列那一次按当时的名册和启用的对端回填；回填不上的留空', show(m1.rows));
  check(m2.b?.peer_root === '' && m2.b?.key_fingerprint === '' && show(m2.leadOfX) === show(['aaaa0001']),
    '……之后再启动、那个号后来有了名册和对端，也不回填：后来的节点接不走旧的负责人', show(m2));

  // ---------- 七、「等你拍板」：管理层、管理员看得到，普通员工看不到 ----------
  const d7 = join(OUT, 'data-7');
  inProc('seed7', d7, `
person('user:seed-owner');
mkArea('sales');
seedNode('${H}', '${R1}', '${F1}');
seats('${H}', '${TEAM}', [${JSON.stringify(SEAT)}]);
teams.claim({ host: '${H}', team: '${TEAM}' }, 'sales', A, 1);
teams.assign({ host: '${H}', team: '${TEAM}', ...${JSON.stringify(SEAT)} }, 'user:seed-owner', A, 2);
db.prepare("DELETE FROM a2a_roster_nodes WHERE host = '${H}'").run();
seedNode('${H}', '${R2}', '${F2}');
out.ok = 1;`);
  const port = await new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', PRELOAD, 'src/index.ts'], {
    cwd: join(ROOT, 'server'), stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, HOME: join(OUT, 'home'), PORT: String(port), WM_CONTROL_PORT: '0', DATA_DIR: d7, NODE_ENV: 'test', MCP_GATEWAY: 'on', ADMIN_TOKEN: 'team-binding-synthetic-admin', REDIS_URL: '', IDENTITY_SEAM_ROOT: ROOT },
  });
  let log = ''; child.stdout.on('data', (c) => { log += c; }); child.stderr.on('data', (c) => { log += c; });
  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (const end = Date.now() + 40000; !ready && Date.now() < end && child.exitCode === null;) { try { ready = (await fetch(base + '/api/health')).status === 200; } catch { /* 还没起来 */ } if (!ready) await sleep(200); }
  if (!ready) throw new Error('市场没起来：' + log.slice(-600));
  const call = async (method, path, { session, body, headers = {} } = {}) => {
    const h = { ...headers, ...(session ? { cookie: `session_id=${session}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) };
    const r = await fetch(base + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* 不是 JSON */ }
    return { status: r.status, json, text };
  };
  for (const s of [SESSIONS.alpha, SESSIONS.noAdminFlag]) await call('GET', '/api/auth/viewer', { session: s });
  const issue = async (principal, role) => { const d = await call('POST', '/api/grants', { body: { principal, role, scope: '*', reason: '合成：团队归属' } }); await call('POST', `/api/grants/${d.json?.grant?.id}/submit`); return (await call('POST', `/api/grants/${d.json?.grant?.id}/approve`)).status; };
  const issued = [await issue('user:no-flag', 'management'), await issue('user:alpha', 'member')];
  const REMOTE = { 'x-forwarded-for': '192.0.2.70', 'sec-fetch-site': 'same-origin' };
  const rowsOf = (r) => (r.json?.items ?? []).filter((x) => x.source === 'team-binding');
  const mg = await call('GET', '/api/attention', { session: SESSIONS.noAdminFlag, headers: REMOTE });
  const al = await call('GET', '/api/attention', { session: SESSIONS.alpha, headers: REMOTE });
  const tk = await call('GET', '/api/attention', { headers: { 'x-admin-token': 'team-binding-synthetic-admin' } });
  const mgRows = rowsOf(mg), alRows = rowsOf(al), tkRows = rowsOf(tk);
  check(issued.every((s) => s === 200) && mgRows.length === 1 && tkRows.length === 1 && alRows.length === 0 && /1 个成员分配/.test(mgRows[0].title) && /认领/.test(mgRows[0].title)
      && !mgRows[0].title.includes(R1) && !mgRows[0].title.includes(R2) && !mgRows[0].title.includes(F1),
    '「等你拍板」：团队归属要重新确认的，管理层、管理员看得到（认领、几个成员分配），普通员工看不到；标题里不带根地址和指纹', show({ issued, mg: mgRows.map((r) => r.title), al: alRows.length, tk: tkRows.length }));
  // 团队留痕的口径：本机命令行（属主）重新认领、把 alpha 指定成负责人；alpha 只看得到现在这个节点上的留痕，管理层看全部历史
  const reclaim = await call('POST', '/api/teams/claim', { body: { host: H, team: TEAM, department: 'sales' } });
  const lead = await call('POST', '/api/teams/leads', { body: { host: H, team: TEAM, principal: 'user:alpha' } });
  const q = `/api/teams/events?host=${H}&team=${encodeURIComponent(TEAM)}`;
  const evAlpha = (await call('GET', q, { session: SESSIONS.alpha, headers: REMOTE })).json?.events?.map((e) => e.kind) ?? null;
  const evMg = (await call('GET', q, { session: SESSIONS.noAdminFlag, headers: REMOTE })).json?.events?.map((e) => e.kind) ?? null;
  check(reclaim.status === 200 && lead.status === 201 && show(evAlpha) === show(['claim', 'lead-add']) && show(evMg) === show(['claim', 'assign', 'claim', 'lead-add']),
    '团队留痕（GET /api/teams/events）：新节点上的负责人只看到现在这个节点上的认领、指定；管理层看全部历史（含旧节点时期的分配）', show({ reclaim: reclaim.status, lead: lead.status, evAlpha, evMg }));
  const area = await call('POST', '/api/areas', { body: { id: 'claim-fixture', name: '合成领域' } });
  // 部门清退（属主 2026-12-21）：原来「旧部门（不是领域的标识）仍可认领」，现在认领只认领域——字段写成 department 的按领域标识认，不是领域的 404 area_not_found
  const notArea = await call('POST', '/api/teams/claim', { body: { host: H, team: TEAM, department: 'no-such-fixture' } });
  const missing = await call('POST', '/api/teams/claim', { body: { host: H, team: TEAM, department: 'sales', area: 'missing-fixture' } });
  const moved = await call('POST', '/api/teams/claim', { body: { host: H, team: TEAM, department: 'sales', area: 'claim-fixture' } });
  const again = await call('POST', '/api/teams/claim', { body: { host: H, team: TEAM, area: 'claim-fixture' } });
  const records = (await call('GET', q)).json?.events ?? [];
  const grouping = (await call('GET', '/api/teams')).json?.departments?.find(d => d.id === 'claim-fixture');
  const view = grouping?.teams?.find(t => t.host === H && t.team === TEAM);
  const movements = records.filter(e => e.kind === 'department').map(e => typeof e.detail === 'string' ? JSON.parse(e.detail) : e.detail);
  check(reclaim.status === 200 && area.status === 201 && notArea.status === 404 && notArea.json?.error === 'area_not_found'
    && missing.status === 404 && missing.json?.error === 'area_not_found'
    && moved.status === 200 && moved.json?.changed === true && again.json?.changed === false
    && view?.area?.status === 'pending-lead' && view?.area?.name === '合成领域'
    && movements.length === 1 && movements[0]?.department === 'claim-fixture' && movements[0]?.before === 'sales',
    'S0：department 字段放领域标识照样认领、不是领域的标识 404 area_not_found（部门已清退）；area 优先、未知领域 404；改挂 pending-lead 领域仅记一条 department 事件', show({ area, notArea, missing, moved, again, movements }));

  // ---------- 八、#1101 S1：领域负责人推导 ----------
  const teamView = async () => { const all = (await call('GET', '/api/teams')).json?.departments ?? []; for (const g of all) for (const t of g.teams ?? []) if (t.host === H && t.team === TEAM) return t; return null; };
  const leadsNow = async () => ((await teamView())?.leads ?? []).map((l) => ({ p: l.principal, s: l.source, a: l.area?.id ?? null }));
  const draftAreaLead = async (principal) => { const d = await call('POST', '/api/grants', { body: { principal, role: 'area-lead', scope: 'area:claim-fixture', reason: '合成：领域负责人推导' } }); const id = d.json?.grant?.id; const s = await call('POST', `/api/grants/${id}/submit`); return { id, draft: d.status, submit: s.status }; };
  const approve = async (id) => (await call('POST', `/api/grants/${id}/approve`)).status;
  const revoke = async (id) => (await call('POST', `/api/grants/${id}/revoke`, { body: { reason: '合成：撤销' } })).status;
  const removeLead = (principal) => call('POST', '/api/teams/leads/remove', { body: { host: H, team: TEAM, principal } });
  const mineHas = async (session) => ((await call('GET', '/api/teams/mine', { session, headers: REMOTE })).json?.teams ?? []).some((t) => t.host === H && t.team === TEAM);
  await call('GET', '/api/auth/viewer', { session: SESSIONS.beta });
  const before8 = await leadsNow();
  const gBeta = await draftAreaLead('user:beta');
  const pendingLeads = await leadsNow();
  check(show(before8) === show([{ p: 'user:alpha', s: 'explicit', a: null }]) && gBeta.draft === 201 && gBeta.submit === 200 && show(pendingLeads) === show(before8) && !(await mineHas(SESSIONS.beta)),
    'S1 负例：领域负责人授予还在待放行（已提交未批准）：不算团队负责人，mine 里也没有', show({ before8, gBeta, pendingLeads }));
  const okBeta = await approve(gBeta.id);
  const withBeta = await leadsNow();
  const viewBeta = await teamView();
  check(okBeta === 200 && show(withBeta) === show([{ p: 'user:alpha', s: 'explicit', a: null }, { p: 'user:beta', s: 'area', a: 'claim-fixture' }]) && viewBeta?.area?.status === 'active' && viewBeta?.status === 'active' && await mineHas(SESSIONS.beta),
    'S1 正例：放行后领域负责人自动是团队负责人（来源 area、带领域），另外指定的 alpha 不受影响；beta 的 mine 里有这个团队', show({ okBeta, withBeta, area: viewBeta?.area, status: viewBeta?.status }));
  const rmBeta = await removeLead('user:beta');
  check(rmBeta.status === 409 && rmBeta.json?.error === 'lead_from_area' && show(await leadsNow()) === show(withBeta),
    'S1：领域来的负责人不能当另外指定的移除（409 lead_from_area），什么都不变', show(rmBeta));
  const rmAlpha = await removeLead('user:alpha');
  check(rmAlpha.status === 200 && show(await leadsNow()) === show([{ p: 'user:beta', s: 'area', a: 'claim-fixture' }]),
    'S1：还有领域负责人时，移除唯一另外指定的 alpha 不算移除最后一个（200）', show({ rmAlpha: rmAlpha.status, leads: await leadsNow() }));
  // 同一个人两种来源：alpha 另外指定 + 领域负责人；beta 的授予撤销
  const addAlpha = await call('POST', '/api/teams/leads', { body: { host: H, team: TEAM, principal: 'user:alpha' } });
  const gAlpha = await draftAreaLead('user:alpha');
  const okAlpha = await approve(gAlpha.id);
  const both = await leadsNow();
  const rvBeta = await revoke(gBeta.id);
  const afterRevoke = await leadsNow();
  check(addAlpha.status === 201 && okAlpha === 200 && show(both) === show([{ p: 'user:alpha', s: 'explicit', a: 'claim-fixture' }, { p: 'user:beta', s: 'area', a: 'claim-fixture' }])
      && rvBeta === 200 && show(afterRevoke) === show([{ p: 'user:alpha', s: 'explicit', a: 'claim-fixture' }]) && !(await mineHas(SESSIONS.beta)),
    'S1：同一个人另外指定又是领域负责人只列一次（来源 explicit、带领域）；撤销 beta 的授予后他即刻不算、mine 里也没了', show({ addAlpha: addAlpha.status, okAlpha, both, rvBeta, afterRevoke }));
  const rmAlpha2 = await removeLead('user:alpha');
  check(rmAlpha2.status === 200 && show(await leadsNow()) === show([{ p: 'user:alpha', s: 'area', a: 'claim-fixture' }]),
    'S1：alpha 是唯一负责人但还是领域负责人：去掉他的另外指定不算移除最后一个（200），他照样以领域来源在', show({ rmAlpha2: rmAlpha2.status, leads: await leadsNow() }));
  const off = await call('POST', '/api/principals/disable', { body: { id: 'user:alpha', reason: '合成：停用' } });
  const offView = await teamView();
  const on = await call('POST', '/api/principals/restore', { body: { id: 'user:alpha', reason: '合成：恢复' } });
  const onLeads = await leadsNow();
  check(off.status === 200 && (offView?.leads ?? []).length === 0 && offView?.status === 'lead-vacant' && on.status === 200 && show(onLeads) === show([{ p: 'user:alpha', s: 'area', a: 'claim-fixture' }]),
    'S1 负例：人停用后推出来的负责人即刻不算（团队负责人缺位）；恢复后照旧', show({ off: off.status, offLeads: offView?.leads, offStatus: offView?.status, on: on.status, onLeads }));
  // 领域最后一位负责人的授予按授予守卫不能直接收回（area_last_lead）：推导不绕这条规则，团队负责人照旧
  const rvAlpha = await call('POST', `/api/grants/${gAlpha.id}/revoke`, { body: { reason: '合成：撤销' } });
  const rvLeads = await leadsNow();
  const leadAdds = (await call('GET', `/api/teams/events?host=${H}&team=${encodeURIComponent(TEAM)}`)).json?.events?.filter((e) => e.kind === 'lead-add').length;
  check(rvAlpha.status === 409 && rvAlpha.json?.error === 'area_last_lead' && show(rvLeads) === show([{ p: 'user:alpha', s: 'area', a: 'claim-fixture' }]) && leadAdds === 2,
    'S1：领域最后一位负责人的授予照授予守卫不能收回（409 area_last_lead），团队负责人不变；推导从不写 team_leads（lead-add 只有两次另外指定）', show({ rv: rvAlpha.status, err: rvAlpha.json?.error, rvLeads, leadAdds }));

  // ---------- 九、#1101 多领域（一主多协作）与多负责人整包认领 ----------
  // 1) 存量迁移回填：已有 claimed=1 的团队只有 teams.department_id、没有 team_areas 行 → 重新启动后各有且仅有一条 primary 行
  const d9 = join(OUT, 'data-9');
  inProc('fresh9', d9, `out.ok = 1;`);
  {
    const db9 = new DatabaseSync(join(d9, 'workbench-market.db'));
    try {
      db9.prepare("INSERT INTO teams (host, team, department_id, claimed, claimed_by, claimed_at, updated_at, peer_root, key_fingerprint) VALUES ('cccc0001', 'zsyn/canvas/legacy1', 'sales', 1, 'cli', 100, 100, 'https://m1.synthetic.invalid', 'sha256:cccc000100000000000000000000000000000000000000000000000000000000')").run();
      db9.prepare("INSERT INTO teams (host, team, department_id, claimed, claimed_by, claimed_at, updated_at, peer_root, key_fingerprint) VALUES ('cccc0002', 'zsyn/canvas/legacy2', 'ops', 1, 'cli', 100, 100, 'https://m2.synthetic.invalid', 'sha256:cccc000200000000000000000000000000000000000000000000000000000000')").run();
      db9.prepare("INSERT INTO teams (host, team, department_id, claimed, claimed_by, claimed_at, updated_at) VALUES ('cccc0003', 'zsyn/canvas/unclaimed', '', 0, '', NULL, 100)").run();
    } finally { db9.close(); }
  }
  const m9 = inProc('migrate9', d9, `out.rows = db.prepare('SELECT host, team, area_id, is_primary FROM team_areas WHERE ended_at IS NULL ORDER BY host').all();`);
  check(show(m9.rows) === show([
    { host: 'cccc0001', team: 'zsyn/canvas/legacy1', area_id: 'sales', is_primary: 1 },
    { host: 'cccc0002', team: 'zsyn/canvas/legacy2', area_id: 'ops', is_primary: 1 },
  ]), '#1101 存量迁移：已认领的存量团队各回填且仅回填一条 primary 领域行，未认领的不回填', show(m9.rows));

  // 2) 多领域认领、加减、换主领域、去掉最后一个被拒、多领域负责人推导、协作领域成员读权限与可分配、整包提议一次确认
  for (const s of [SESSIONS.claimsAdmin, SESSIONS.strasse]) await call('GET', '/api/auth/viewer', { session: s });
  const aCoop = await call('POST', '/api/areas', { body: { id: 'coop-area', name: '合成协作领域' } });
  const aExtra = await call('POST', '/api/areas', { body: { id: 'extra-area', name: '合成扩展领域' } });
  const grantAndApprove = async (principal, role, scope) => {
    const d = await call('POST', '/api/grants', { body: { principal, role, scope, reason: '合成：#1101' } });
    const id = d.json?.grant?.id;
    await call('POST', `/api/grants/${id}/submit`);
    const ap = await call('POST', `/api/grants/${id}/approve`);
    return { id, status: ap.status };
  };
  const gCoopLead = await grantAndApprove('user:beta', 'area-lead', 'area:coop-area');
  const gCoopMember = await grantAndApprove('user:claims-admin', 'area-member', 'area:coop-area');
  const gExtraLead = await grantAndApprove('user:beta', 'area-lead', 'area:extra-area');

  // 退回待认领，再多领域 + 多负责人一次认领（一主一协作 + 明确指定两位负责人）
  const rel0 = await call('POST', '/api/teams/release', { body: { host: H, team: TEAM } });
  const multiClaim = await call('POST', '/api/teams/claim', {
    body: {
      host: H, team: TEAM,
      areas: [{ id: 'claim-fixture', primary: true }, { id: 'coop-area' }],
      leads: ['user:alpha', 'user:no-flag'],
    },
  });
  const listAll = (await call('GET', '/api/teams')).json?.departments ?? [];
  const mainGroupTeam = listAll.find((g) => g.id === 'claim-fixture')?.teams?.find((t) => t.host === H && t.team === TEAM);
  const coopGroupTeam = listAll.find((g) => g.id === 'coop-area')?.teams?.find((t) => t.host === H && t.team === TEAM);
  const leadPrincipals = (mainGroupTeam?.leads ?? []).map((l) => l.principal);
  check(aCoop.status === 201 && aExtra.status === 201 && gCoopLead.status === 200 && gCoopMember.status === 200 && gExtraLead.status === 200
      && rel0.status === 200 && multiClaim.status === 200 && multiClaim.json?.changed === true
      && show(multiClaim.json?.leads_added) === show(['user:alpha', 'user:no-flag'])
      && mainGroupTeam && !mainGroupTeam.collaborative && coopGroupTeam?.collaborative === true
      && show(mainGroupTeam.areas.map((a) => [a.id, a.primary])) === show([['claim-fixture', true], ['coop-area', false]])
      && leadPrincipals.includes('user:alpha') && leadPrincipals.includes('user:no-flag') && leadPrincipals.includes('user:beta')
      && mainGroupTeam.leads.find((l) => l.principal === 'user:beta')?.source === 'area'
      && mainGroupTeam.leads.find((l) => l.principal === 'user:beta')?.area?.id === 'coop-area',
    '#1101 多领域+多负责人认领：一次写入一主一协作与两位指定负责人，两领域下都可见（主领域无协作标、协作领域有协作标），协作领域负责人 beta 也自动推入',
    show({ multiClaim: multiClaim.json, mainAreas: mainGroupTeam?.areas, mainCollab: mainGroupTeam?.collaborative, coopCollab: coopGroupTeam?.collaborative, leads: mainGroupTeam?.leads }));

  // 读权限与可分配：协作领域成员 user:claims-admin 看得到团队且在 assignable 里；不相干的 user:strasse 看不到
  const coopMemberView = await call('GET', '/api/teams', { session: SESSIONS.claimsAdmin, headers: REMOTE });
  const outsiderView = await call('GET', '/api/teams', { session: SESSIONS.strasse, headers: REMOTE });
  const assignableIds = (mainGroupTeam?.assignable ?? []).map((p) => p.principal);
  const assignCoopMember = await call('POST', '/api/teams/assign', { body: { host: H, team: TEAM, ...SEAT, principal: 'user:claims-admin' } });
  const unassignCoopMember = await call('POST', '/api/teams/unassign', { body: { host: H, team: TEAM, ...SEAT } });
  check((coopMemberView.json?.departments ?? []).some((g) => g.teams.some((t) => t.host === H && t.team === TEAM))
      && (outsiderView.json?.departments ?? []).length === 0
      && assignableIds.includes('user:claims-admin')
      && assignCoopMember.status === 201 && unassignCoopMember.status === 200,
    '#1101 读权限与可分配：协作领域成员看得到团队且可被分配席位，无关员工照旧看不到',
    show({ coopDepts: coopMemberView.json?.departments?.length, outsiderDepts: outsiderView.json?.departments?.length, assignableIds, assign: assignCoopMember.status }));

  // 增减领域、换主领域、去掉最后一个领域被拒、事件记录 area-add / area-primary / area-remove
  const evSeqBeforeAreaOps = Math.max(0, ...((await call('GET', q)).json?.events ?? []).map((e) => e.seq));
  const addExtra = await call('POST', '/api/teams/areas/add', { body: { host: H, team: TEAM, area: 'extra-area' } });
  // 仅负责协作领域 coop-area 的 beta（即使持管理员口令）也不能单方面把主领域从 claim-fixture 切成 coop-area（需属主/管理层或同时负责原主领域与目标领域）
  const betaHijackPrimary = await call('POST', '/api/teams/areas/primary', { session: SESSIONS.beta, headers: { ...REMOTE, 'x-admin-token': 'team-binding-synthetic-admin' }, body: { host: H, team: TEAM, area: 'coop-area' } });
  // 旧式单字段认领兼容（#1249 评审阻断回归）：已挂多领域时，重放旧式 { department: 'claim-fixture' } 必须判 unchanged、保留所有协作领域且不新增事件
  const evBeforeLegacySame = ((await call('GET', q)).json?.events ?? []).length;
  const legacyReplaySame = await call('POST', '/api/teams/claim', { body: { host: H, team: TEAM, department: 'claim-fixture' } });
  const afterLegacySame = await teamView();
  const evAfterLegacySame = ((await call('GET', q)).json?.events ?? []).length;
  check(legacyReplaySame.status === 200 && legacyReplaySame.json?.changed === false
      && evAfterLegacySame === evBeforeLegacySame
      && show(afterLegacySame?.areas?.map((a) => [a.id, a.primary])) === show([['claim-fixture', true], ['coop-area', false], ['extra-area', false]]),
    '#1101 旧式单字段认领幂等：多领域团队重放同主领域 { department } 返回 changed:false、保留协作领域且不写多余事件',
    show({ legacyReplaySame: legacyReplaySame.json, evDiff: evAfterLegacySame - evBeforeLegacySame, areas: afterLegacySame?.areas }));

  // 旧式单字段切换主领域：仅替换主领域并保留既有协作领域，且记 department(含 removed) 与 area-remove(via: claim)
  const aAltMain = await call('POST', '/api/areas', { body: { id: 'alt-main', name: '合成备选主领域' } });
  const legacySwitchPrimary = await call('POST', '/api/teams/claim', { body: { host: H, team: TEAM, department: 'alt-main' } });
  const afterLegacySwitch = await teamView();
  const evAfterLegacySwitch = (await call('GET', q)).json?.events ?? [];
  const legacySwitchDeptEv = [...evAfterLegacySwitch].reverse().find((e) => e.kind === 'department');
  const legacySwitchRmEv = [...evAfterLegacySwitch].reverse().find((e) => e.kind === 'area-remove');
  const legacySwitchBack = await call('POST', '/api/teams/claim', { body: { host: H, team: TEAM, department: 'claim-fixture' } });
  check(aAltMain.status === 201 && legacySwitchPrimary.status === 200 && legacySwitchPrimary.json?.changed === true
      && afterLegacySwitch?.department?.id === 'alt-main'
      && show(afterLegacySwitch?.areas?.map((a) => [a.id, a.primary])) === show([['alt-main', true], ['coop-area', false], ['extra-area', false]])
      && show(legacySwitchDeptEv?.detail?.removed) === show(['claim-fixture'])
      && legacySwitchRmEv?.detail?.area === 'claim-fixture' && legacySwitchRmEv?.detail?.via === 'claim'
      && legacySwitchBack.status === 200 && legacySwitchBack.json?.changed === true,
    '#1101 旧式单字段换主：只换主领域并保留协作领域，同步 teams.department_id，并记录 department.removed 与 area-remove 事件',
    show({ legacySwitchPrimary: legacySwitchPrimary.json, dept: afterLegacySwitch?.department, areas: afterLegacySwitch?.areas, deptEv: legacySwitchDeptEv?.detail, rmEv: legacySwitchRmEv?.detail }));

  const swPrimary = await call('POST', '/api/teams/areas/primary', { body: { host: H, team: TEAM, area: 'coop-area' } });
  const afterSwPrimary = await teamView();
  let dbDeptAfterSw = null;
  {
    const db7 = new DatabaseSync(join(d7, 'workbench-market.db'), { readOnly: true });
    try { dbDeptAfterSw = db7.prepare('SELECT department_id FROM teams WHERE host = ? AND team = ?').get(H, TEAM)?.department_id ?? null; }
    finally { db7.close(); }
  }
  const rmPrimaryDenied = await call('POST', '/api/teams/areas/remove', { body: { host: H, team: TEAM, area: 'coop-area' } });
  const rmMain = await call('POST', '/api/teams/areas/remove', { body: { host: H, team: TEAM, area: 'claim-fixture' } });
  const rmExtra = await call('POST', '/api/teams/areas/remove', { body: { host: H, team: TEAM, area: 'extra-area' } });
  const rmLast = await call('POST', '/api/teams/areas/remove', { body: { host: H, team: TEAM, area: 'coop-area' } });
  const areaEventKinds = ((await call('GET', q)).json?.events ?? []).filter((e) => e.seq > evSeqBeforeAreaOps).map((e) => e.kind).filter((k) => k.startsWith('area-'));
  check(addExtra.status === 201 && betaHijackPrimary.status === 403 && betaHijackPrimary.json?.error === 'business_confirm_required'
      && swPrimary.status === 200 && swPrimary.json?.changed === true
      && afterSwPrimary?.department?.id === 'coop-area' && dbDeptAfterSw === 'coop-area'
      && rmPrimaryDenied.status === 409 && rmPrimaryDenied.json?.error === 'primary_area_cannot_remove'
      && rmMain.status === 200 && rmExtra.status === 200
      && rmLast.status === 409 && rmLast.json?.error === 'last_area'
      && show(areaEventKinds) === show(['area-add', 'area-remove', 'area-remove', 'area-primary', 'area-remove', 'area-remove']),
    '#1101 领域管理：单协作领域负责人不可越权换主（403）、切主同步 teams.department_id、主领域直删拒（409）、去掉最后一个领域拒（409 last_area），事件序列完整',
    show({ addExtra: addExtra.status, betaHijackPrimary: [betaHijackPrimary.status, betaHijackPrimary.json], swPrimary: swPrimary.json, dbDeptAfterSw, rmPrimaryDenied: rmPrimaryDenied.json, rmLast: rmLast.json, areaEventKinds }));

  // 整包提议一次确认：口令管理员（非属主）提交「双领域 + 双负责人」认领，只生成一条提议，属主确认一次后全部生效
  const rel1 = await call('POST', '/api/teams/release', { body: { host: H, team: TEAM } });
  const tokenHeaders = { ...REMOTE, 'x-admin-token': 'team-binding-synthetic-admin' };
  const bundledProp = await call('POST', '/api/teams/claim', {
    headers: tokenHeaders,
    body: {
      host: H, team: TEAM,
      areas: [{ id: 'claim-fixture', primary: true }, { id: 'coop-area' }],
      leads: ['user:alpha', 'user:no-flag'],
    },
  });
  const pid = bundledProp.json?.proposal?.id;
  const beforeApprove = await teamView();
  // 管理层（非属主）不能确认带指定负责人的整包认领提议
  const mgApprove = await call('POST', `/api/relations/proposals/${pid}/approve`, { session: SESSIONS.noAdminFlag, headers: REMOTE });
  // 属主（CLI）确认一次：双领域与双负责人一并生效
  const ownerApprove = await call('POST', `/api/relations/proposals/${pid}/approve`);
  const afterBundle = await teamView();
  const afterLeadIds = (afterBundle?.leads ?? []).map((l) => l.principal);
  check(rel1.status === 200 && bundledProp.status === 202 && typeof pid === 'number' && !beforeApprove
      && mgApprove.status === 404 && ownerApprove.status === 200
      && show(afterBundle?.areas?.map((a) => [a.id, a.primary])) === show([['claim-fixture', true], ['coop-area', false]])
      && afterLeadIds.includes('user:alpha') && afterLeadIds.includes('user:no-flag') && afterLeadIds.includes('user:beta'),
    '#1101 整包提议确认：非属主认领带多领域+多负责人只记一条提议，管理层不能越权确认，属主确认一次后双领域与双负责人全部生效',
    show({ bundledProp: [bundledProp.status, bundledProp.json], mgApprove: mgApprove.status, ownerApprove: ownerApprove.status, areas: afterBundle?.areas, leads: afterLeadIds }));

  // 新加协作领域由该领域的负责人确认（beta 是 extra-area 的领域负责人）
  const areaAddProp = await call('POST', '/api/teams/areas/add', { headers: tokenHeaders, body: { host: H, team: TEAM, area: 'extra-area' } });
  const apid = areaAddProp.json?.proposal?.id;
  const betaApproveArea = await call('POST', `/api/relations/proposals/${apid}/approve`, { session: SESSIONS.beta, headers: REMOTE });
  const afterAreaApprove = await teamView();
  check(areaAddProp.status === 202 && typeof apid === 'number' && betaApproveArea.status === 200
      && (afterAreaApprove?.areas ?? []).some((a) => a.id === 'extra-area' && a.primary === false),
    '#1101 协作领域提议确认：非业务侧管理员添加协作领域记成提议，由该协作领域的负责人（beta）确认后生效',
    show({ areaAddProp: [areaAddProp.status, areaAddProp.json], betaApproveArea: betaApproveArea.status, areas: afterAreaApprove?.areas }));

  // 3) 真实旧库迁移验证（覆盖未认领残值不回填、team_events / relation_proposals 整表重建保数据/高水位/只增触发器、二次启动幂等）
  const legacyDir = join(OUT, 'legacy-1101');
  mkdirSync(legacyDir, { recursive: true });
  const legacyDbFile = join(legacyDir, 'workbench-market.db');
  const ldb = new DatabaseSync(legacyDbFile);
  ldb.exec(`
    CREATE TABLE teams (
      host TEXT NOT NULL CHECK (length(host) = 8),
      team TEXT NOT NULL,
      department_id TEXT NOT NULL DEFAULT '',
      claimed INTEGER NOT NULL DEFAULT 0 CHECK (claimed IN (0, 1)),
      claimed_by TEXT NOT NULL DEFAULT '',
      claimed_at INTEGER,
      updated_at INTEGER NOT NULL,
      peer_root TEXT NOT NULL DEFAULT '',
      key_fingerprint TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (host, team),
      CHECK (claimed = 0 OR department_id <> '')
    );
    CREATE TABLE team_events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      host TEXT NOT NULL,
      team TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('claim','release','department','lead-add','lead-remove','assign','unassign')),
      seat TEXT NOT NULL DEFAULT '',
      seat_id TEXT NOT NULL DEFAULT '',
      principal_id TEXT NOT NULL DEFAULT '',
      detail TEXT NOT NULL DEFAULT '',
      actor TEXT NOT NULL,
      actor_principal TEXT,
      at INTEGER NOT NULL,
      peer_root TEXT NOT NULL DEFAULT '',
      key_fingerprint TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX idx_team_events_team ON team_events (host, team, seq);
    CREATE TRIGGER team_events_no_update BEFORE UPDATE ON team_events
      BEGIN SELECT RAISE(ABORT, 'team_events 只增不改'); END;
    CREATE TRIGGER team_events_no_delete BEFORE DELETE ON team_events
      BEGIN SELECT RAISE(ABORT, 'team_events 只增不改'); END;
    CREATE TRIGGER team_events_no_replace BEFORE INSERT ON team_events WHEN EXISTS (SELECT 1 FROM team_events WHERE seq = NEW.seq)
      BEGIN SELECT RAISE(ABORT, 'team_events 只增不改'); END;
    CREATE TABLE relation_proposals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL CHECK (kind IN ('dept-lead', 'team-lead', 'team-claim')),
      department_id TEXT NOT NULL DEFAULT '',
      host TEXT NOT NULL DEFAULT '',
      team TEXT NOT NULL DEFAULT '',
      principal_id TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
      proposed_by TEXT NOT NULL,
      proposed_by_principal TEXT,
      proposed_at INTEGER NOT NULL,
      decided_by TEXT,
      decided_by_principal TEXT,
      decided_at INTEGER,
      reason TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX idx_relation_proposals_status ON relation_proposals (status, id);
  `);
  ldb.prepare("INSERT INTO teams (host, team, department_id, claimed, claimed_by, claimed_at, updated_at, peer_root, key_fingerprint) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run('11111111', 't-claimed-a', 'sales', 1, 'user:alpha', 1000, 1500, 'https://a.invalid', 'sha256:aaa');
  ldb.prepare("INSERT INTO teams (host, team, department_id, claimed, claimed_by, claimed_at, updated_at, peer_root, key_fingerprint) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run('11111111', 't-claimed-b', 'ops', 1, '', null, 2000, 'https://a.invalid', 'sha256:aaa');
  // 未认领但 department_id 有残值：绝对不能回填进 team_areas
  ldb.prepare("INSERT INTO teams (host, team, department_id, claimed, claimed_by, claimed_at, updated_at, peer_root, key_fingerprint) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run('11111111', 't-unclaimed-stale', 'sales', 0, '', null, 2500, 'https://a.invalid', 'sha256:aaa');
  for (let i = 1; i <= 3; i++) {
    ldb.prepare("INSERT INTO team_events (host, team, kind, detail, actor, at, peer_root, key_fingerprint) VALUES (?, ?, 'claim', ?, 'cli', ?, 'https://a.invalid', 'sha256:aaa')")
      .run('11111111', 't-claimed-a', `{"n":${i}}`, 1000 + i);
  }
  for (let i = 1; i <= 2; i++) {
    ldb.prepare("INSERT INTO relation_proposals (kind, department_id, host, team, status, proposed_by, proposed_at) VALUES ('team-claim', 'sales', '11111111', ?, 'pending', 'cli', ?)")
      .run(`t-prop-${i}`, 1000 + i);
  }
  ldb.close();
  const runMigrateOnce = () => spawnSync(process.execPath, [
    '--experimental-strip-types', '-e', `await import(${at('server/src/db.ts')});`,
  ], { cwd: ROOT, env: { ...process.env, DATA_DIR: legacyDir }, encoding: 'utf8' });
  const mig1 = runMigrateOnce();
  const mig2 = runMigrateOnce();
  const ldb2 = new DatabaseSync(legacyDbFile);
  const backfilled = ldb2.prepare('SELECT team, area_id, is_primary, added_by, added_at FROM team_areas ORDER BY team').all();
  const evRows = ldb2.prepare('SELECT seq, kind, detail FROM team_events ORDER BY seq').all();
  const propRows = ldb2.prepare('SELECT id, kind, team, payload FROM relation_proposals ORDER BY id').all();
  const leftover = ldb2.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '%before_1101%'").all();
  let updateBlocked = false, deleteBlocked = false;
  try { ldb2.prepare("UPDATE team_events SET detail = 'tampered' WHERE seq = 1").run(); } catch { updateBlocked = true; }
  try { ldb2.prepare("DELETE FROM team_events WHERE seq = 1").run(); } catch { deleteBlocked = true; }
  const nextEvSeq = Number(ldb2.prepare("INSERT INTO team_events (host, team, kind, detail, actor, at) VALUES ('11111111', 't-claimed-a', 'area-primary', '{}', 'cli', 3000)").run().lastInsertRowid);
  const nextPropId = Number(ldb2.prepare("INSERT INTO relation_proposals (kind, department_id, host, team, status, proposed_by, proposed_at) VALUES ('team-area-add', 'ops', '11111111', 't-claimed-a', 'pending', 'cli', 3000)").run().lastInsertRowid);
  ldb2.close();
  check(mig1.status === 0 && mig2.status === 0
      && backfilled.length === 2
      && show(backfilled.map((r) => [r.team, r.area_id, r.is_primary, r.added_by, r.added_at])) === show([
        ['t-claimed-a', 'sales', 1, 'user:alpha', 1000],
        ['t-claimed-b', 'ops', 1, 'system:migration', 2000],
      ])
      && evRows.length === 3 && propRows.length === 2 && propRows.every((r) => r.payload === '')
      && leftover.length === 0 && updateBlocked && deleteBlocked
      && nextEvSeq === 4 && nextPropId === 3,
    '#1101 旧库迁移与幂等：未认领残值不回填、二次启动幂等、team_events/relation_proposals 重建保行与高水位（续号 4/3）且只增触发器有效、无残表',
    show({ mig: [mig1.status, mig2.status, mig1.stderr, mig2.stderr], backfilled, evLen: evRows.length, propLen: propRows.length, leftover, updateBlocked, deleteBlocked, nextEvSeq, nextPropId }));
} catch (e) {
  fail++;
  console.log(`  ✗ 没跑完：${e?.stack ?? e}`);
} finally {
  if (child && child.exitCode === null) { child.kill('SIGTERM'); await new Promise((r) => { const t = setTimeout(r, 3000); child.once('exit', () => { clearTimeout(t); r(); }); }); }
  rmSync(OUT, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`team-node-binding-test: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
