#!/usr/bin/env node
// ci-suite: identity
/**
 * 验收一次性票据（server/src/accept-tickets.ts，#1582）的纯函数单测。不起实例。
 *
 *   一、签票：32 字节 base64url（43 字符）、只存 sha256、5 分钟有效、返回 ref；
 *   二、认票：对上就删（只能用一次）、并发重放拿不到第二次；
 *   三、绑定：台标识、台登记时刻变了都对不上；拿错票不烧别人的票；
 *   四、过期：到点就认不出；过期的顺手清掉；
 *   五、限额：每个签票人 10 张、全局 500 张，满了拒绝，不挤掉别人的；
 *   六、伪造：不是票的形状、空、别的字符串，一律当不存在。
 *
 *   node scripts/accept-ticket-test.mjs              测本仓库
 *   node scripts/accept-ticket-test.mjs --root DIR   测另一棵目录树（变异测试用）
 */
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = process.argv.indexOf('--root');
const ROOT = resolve(arg >= 0 ? process.argv[arg + 1] : join(HERE, '..'));
const M = await import(pathToFileURL(join(ROOT, 'server/src/accept-tickets.ts')).href);

let pass = 0, fail = 0;
const check = (ok, label, detail = '') => { if (ok) pass++; else fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${ok || !detail ? '' : `（${typeof detail === 'string' ? detail : JSON.stringify(detail)}）`}`); };
const item = (round, decision = 'verify', reason = undefined) => ({ round, fingerprint: 'a'.repeat(63) + String(round % 10), ...(decision ? { decision } : {}), ...(reason ? { reason } : {}) });
const binding = { bench: 'demo', benchCreatedAt: 1700000000000, view: 'accept', version: 1, kind: 'decide', items: [item(1)] };
const issue = (over = {}, now = 1_000_000) => M.issueAcceptTicket({ ...binding, issuedBy: 'user:alpha', ...over }, now);

console.log('一、签票');
M.resetAcceptTickets();
const a = issue();
check(/^[A-Za-z0-9_-]{43}$/.test(a.ticket), '票是 32 字节的 base64url（43 字符）', a.ticket.length);
check(/^at-[0-9a-f]{8}$/.test(a.ref), '编号 ref 给审计用', a.ref);
check(a.expiresAt === 1_000_000 + 5 * 60_000, '5 分钟有效', a.expiresAt - 1_000_000);
const b2 = issue({ issuedBy: 'user:beta' });
check(a.ticket !== b2.ticket, '两次签的票不一样');
check(M.acceptTicketCount() === 2, '这里只存 sha256，数得出来有几张', M.acceptTicketCount());

console.log('二、认票：只能用一次');
const bench = { bench: 'demo', benchCreatedAt: 1700000000000 };
const t1 = M.takeAcceptTicket(a.ticket, bench, 1_000_001);
check(t1?.issuedBy === 'user:alpha' && t1.kind === 'decide' && t1.items.length === 1 && t1.view === 'accept' && t1.version === 1, '对上的票认出来，带回购票人和逐项内容', t1);
const t2 = M.takeAcceptTicket(a.ticket, bench, 1_000_002);
check(t2 === null, '同一张票第二次认不出（已删）');
const race = issue({}, 1_100_000);
const got = await Promise.all([0, 1, 2, 3, 4].map(() => Promise.resolve().then(() => M.takeAcceptTicket(race.ticket, bench, 1_100_001))));
check(got.filter(Boolean).length === 1, '同一张票同时认 5 次：恰好一次拿到', got.filter(Boolean).length);

console.log('三、绑定：台换了、台登记时刻换了都对不上');
const c = issue();
check(M.takeAcceptTicket(c.ticket, { bench: 'other', benchCreatedAt: 1700000000000 }, 1_000_003) === null, '台标识不同：认不出');
check(M.takeAcceptTicket(c.ticket, { bench: 'demo', benchCreatedAt: 1700000000001 }, 1_000_004) === null, '台登记时刻不同（同名台删建后）：认不出');
check(M.takeAcceptTicket(c.ticket, bench, 1_000_005)?.ref === c.ref, '拿错票不烧票：之前两次没对上，票还在，对上后照常认出');
const d = issue({ items: [item(1), item(2, 'return', '缺附件')] });
const d1 = M.takeAcceptTicket(d.ticket, bench, 1_000_006);
check(d1.items.length === 2 && d1.items[1].decision === 'return' && d1.items[1].reason === '缺附件', '多项、退回原因原样带回', d1.items);
check(M.takeAcceptTicket(d.ticket, bench, 1_000_007) === null, '多项票也只用一次');
const mutable = [item(3)];
const m = issue({ items: mutable }, 1_200_000);
mutable[0].decision = 'return'; mutable[0].reason = '事后改的'; mutable.push(item(4));
const m1 = M.takeAcceptTicket(m.ticket, bench, 1_200_001);
check(m1.items.length === 1 && m1.items[0].decision === 'verify' && m1.items[0].reason === undefined, '签完改原数组：票里的内容不变（换项换不掉）', m1.items);

console.log('四、过期');
const e = issue({}, 2_000_000);
check(M.takeAcceptTicket(e.ticket, bench, 2_000_000 + 5 * 60_000 - 1)?.ref === e.ref, '差 1 毫秒到点：还认得出');
const f1 = issue({}, 3_000_000);
check(M.takeAcceptTicket(f1.ticket, bench, 3_000_000 + 5 * 60_000) === null, '到点就认不出');
M.resetAcceptTickets();
issue({}, 3_500_000);
issue({}, 3_500_000 + 5 * 60_000);
check(M.acceptTicketCount() === 1, '过期的在下次签票时顺手清掉', M.acceptTicketCount());

console.log('五、限额');
M.resetAcceptTickets();
let issued = 0;
for (let i = 0; i < 10; i++) if (issue({}, 4_000_000 + i)) issued++;
const refused = issue({}, 4_000_100);
check(issued === 10 && refused === null, '同一签票人最多同时 10 张，第 11 张拒绝', { issued, refused });
const other = issue({ issuedBy: 'user:beta' }, 4_000_200);
check(other !== null, '满了不挤掉别人的：别人照常签得到', other !== null);
M.resetAcceptTickets();
let total = 0;
for (let i = 0; i < 50; i++) for (let j = 0; j < 10; j++) if (issue({ issuedBy: 'user:' + i }, 5_000_000)) total++;
check(total === 500, '全局 500 张', total);
check(issue({ issuedBy: 'user:fresh' }, 5_000_001) === null, '全局满了：新人也拒绝');
M.resetAcceptTickets();

console.log('六、伪造');
const NOW = 7_000_000;
const g = issue({}, NOW);
for (const bad of ['', 'x', 'a'.repeat(43), g.ticket.slice(1), g.ticket + 'A', 'A'.repeat(64), null, undefined, 42, {}, []]) {
  check(M.takeAcceptTicket(bad, bench, NOW) === null, '不是票的形状：' + JSON.stringify(bad)?.slice(0, 30));
}
const forged = (g.ticket[0] === 'A' ? 'B' : 'A') + g.ticket.slice(1);
check(M.takeAcceptTicket(forged, bench, NOW) === null, '改一位的票认不出');
check(M.takeAcceptTicket(g.ticket, bench, NOW)?.ref === g.ref, '伪造的尝试不烧真票');
const h = issue({}, NOW);
check(M.takeAcceptTicket('not-a-ticket', bench, NOW - 1) === null && M.takeAcceptTicket(h.ticket, bench, NOW)?.ref === h.ref, '时钟比签票早：真票不被误清，照常认出');

console.log('六之二、提交待验的项（轮次号由市场发，票里不带 round）');
const reqItem = (n) => ({ subject: 'SO-2026-0042', row: n, version: 3, fingerprint: 'b'.repeat(63) + String(n % 10) });
const reqTicket = issue({ kind: 'request', items: [reqItem(1), reqItem(2)] }, 6_500_000);
const reqTaken = M.takeAcceptTicket(reqTicket.ticket, bench, 6_500_001);
check(reqTaken?.kind === 'request' && reqTaken.items.length === 2 && reqTaken.items[0].subject === 'SO-2026-0042' && reqTaken.items[0].row === 1 && reqTaken.items[0].version === 3 && !('round' in reqTaken.items[0]) && !('decision' in reqTaken.items[0]), '提交项原样带回：单号、行号、版本、指纹；没有 round，也没有结论', reqTaken?.items);

console.log('七、结论的取值是白名单');
check(M.ACCEPT_DECISIONS.join() === 'verify,return', '结论只有 verify（通过）、return（退回），和事项验收用同一组词', M.ACCEPT_DECISIONS);
check(M.isAcceptDecision('verify') && M.isAcceptDecision('return'), 'verify、return 认');
for (const v of ['pass', 'VERIFY', 'approved', 'reject', '', ' verify', 'return ', null, undefined, 1, {}, []]) {
  check(!M.isAcceptDecision(v), '不在白名单的不认：' + JSON.stringify(v));
}

console.log('\naccept-ticket-test: ' + pass + ' 过 / ' + fail + ' 败');
process.exit(fail ? 1 : 0);
