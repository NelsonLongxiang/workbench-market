#!/usr/bin/env node
/**
 * #1582 验收一次性票据 · 票的仓库与请求体写法（不起服务，注入时钟）。写入规则和各条拒绝走 e2e（scripts/accept-tickets-test.mjs）。
 * 用法：node --disable-warning=ExperimentalWarning scripts/accept-tickets-unit-test.mjs
 */
import {
  ACCEPT_TICKET_GLOBAL, ACCEPT_TICKET_PER_ACTOR, ACCEPT_TICKET_TTL_MS, AcceptError, acceptReturnOrigins, acceptTicketsOn,
  acceptTicketCount, issueAcceptTicket, parseAcceptItems, parseViewRef, peekAcceptTicket, takeAcceptTicket,
} from '../server/src/accept-tickets.ts';

let pass = 0, fail = 0;
const check = (ok, label, detail = '') => { if (ok) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label}（${typeof detail === 'string' ? detail : JSON.stringify(detail)}）`); } };
const throwsCode = (fn, code) => { try { fn(); return null; } catch (e) { return e instanceof AcceptError && e.code === code ? code : `wrong:${String(e)}`; } };

const bind = (over = {}) => ({ bench: 'demo', benchCreatedAt: 1700000000000, view: 'orders', version: 3, kind: 'request', items: [{ round: 1, fingerprint: 'fp-aaaa1111', reason: '首次提交' }], ...over });
const issuedBy = (over) => ({ issuedBy: 'user:alpha', ...bind(over) });

console.log('零、开关与回跳白名单（启动时读一次）');
check(acceptTicketsOn(undefined) === false && acceptTicketsOn('') === false && acceptTicketsOn(' off ') === false, '缺省关；off 关');
check(acceptTicketsOn('on') === true, 'on 开');
const errText = (fn) => { try { fn(); return 'NO_THROW'; } catch (e) { return String(e.message); } };
check(errText(() => acceptTicketsOn('yes')).includes('只接受 on 或 off'), '别的值抛错（装配方拒绝启动）');
check(JSON.stringify(acceptReturnOrigins(undefined)) === '[]' && JSON.stringify(acceptReturnOrigins(' https://a.example, ,https://b.example:8443/ ,https://a.example')) === JSON.stringify(['https://a.example', 'https://b.example:8443']), '白名单：逗号分隔、去重、去掉路径；缺省空', acceptReturnOrigins(' https://a.example, ,https://b.example:8443/ ,https://a.example'));
check(errText(() => acceptReturnOrigins('javascript:alert(1)')).includes('只收 http(s)'), '白名单：非 http(s) 的来源抛错');
check(errText(() => acceptReturnOrigins('not a url')).includes('不是合法的 origin'), '白名单：写坏的值抛错');

console.log('一、发票与票面');
let now = 1_000_000;
const t1 = issueAcceptTicket(issuedBy(), now);
check(t1 && /^[A-Za-z0-9_-]{43}$/.test(t1.ticket) && /^at-[0-9a-f]{8}$/.test(t1.ref) && t1.expires_at === now + ACCEPT_TICKET_TTL_MS, '发票返回原文 / 编号 / 过期时刻', t1);
check(acceptTicketCount() === 1, '只存一张（库里是 sha256，不是票本身）');
check(peekAcceptTicket(t1.ticket, now)?.issuedBy === 'user:alpha', '查票不烧票：拿得到签票人');
check(takeAcceptTicket(t1.ticket, bind(), now) !== null && peekAcceptTicket(t1.ticket, now) === null, '用票：对上就删掉');
check(takeAcceptTicket(t1.ticket, bind(), now) === null, '只能用一次：重放拿不到');

const t2 = issueAcceptTicket(issuedBy(), now);
check(takeAcceptTicket(t2.ticket, bind({ bench: 'other' }), now) === null && peekAcceptTicket(t2.ticket, now) !== null, '绑错台的不认，且不烧票');
check(takeAcceptTicket(t2.ticket, bind({ benchCreatedAt: 1 }), now) === null, '绑错建台时刻（同名台重建）的不认');
check(takeAcceptTicket(t2.ticket, bind({ view: 'other' }), now) === null, '绑错视图的不认');
check(takeAcceptTicket(t2.ticket, bind({ version: 4 }), now) === null, '绑错视图版本的不认');
check(takeAcceptTicket(t2.ticket, bind({ kind: 'decide' }), now) === null, '绑错 kind 的不认');
check(takeAcceptTicket(t2.ticket, bind({ items: [{ round: 2, fingerprint: 'fp-aaaa1111', reason: '首次提交' }] }), now) === null, '换项（轮次不同）的不认');
check(takeAcceptTicket(t2.ticket, bind({ items: [{ round: 1, fingerprint: 'fp-bbbb2222', reason: '首次提交' }] }), now) === null, '换项（指纹不同）的不认');
check(takeAcceptTicket(t2.ticket, bind({ items: [bind().items[0], bind().items[0]] }), now) === null, '多项少报的不认');
check(takeAcceptTicket(t2.ticket, bind(), now) !== null, '绑错的都没烧票：改对了还能用');
check(takeAcceptTicket('not-a-ticket', bind(), now) === null && takeAcceptTicket(undefined, bind(), now) === null && takeAcceptTicket(12345, bind(), now) === null, '不是票的写法一律当不存在');

const t3 = issueAcceptTicket(issuedBy(), now);
now += ACCEPT_TICKET_TTL_MS + 1;
check(takeAcceptTicket(t3.ticket, bind(), now) === null && acceptTicketCount() === 0, '过期票不能用，顺手清掉');

for (let i = acceptTicketCount(); i < ACCEPT_TICKET_PER_ACTOR; i++) issueAcceptTicket(issuedBy({ items: [{ round: 100 + i, fingerprint: 'fp-aaaa1111', reason: 'x' }] }), now);
check(issueAcceptTicket(issuedBy(), now) === null, `每个签票人最多同时 ${ACCEPT_TICKET_PER_ACTOR} 张`);
check(issueAcceptTicket({ ...issuedBy(), issuedBy: 'user:beta' }, now) !== null, '满了不挤掉别人的：别人照常发票');
let n = 1; while (n < ACCEPT_TICKET_GLOBAL) { if (!issueAcceptTicket({ ...issuedBy({ items: [{ round: n, fingerprint: 'fp-aaaa1111', reason: 'x' }] }), issuedBy: `user:p${n}` }, now)) break; n++; }
check(acceptTicketCount() === ACCEPT_TICKET_GLOBAL && issueAcceptTicket({ ...issuedBy(), issuedBy: 'user:overflow' }, now) === null, `全局最多 ${ACCEPT_TICKET_GLOBAL} 张`);

console.log('二、请求体写法（写法不对整单拒，不进逐项）');
const item = { round: 1, fingerprint: 'fp-aaaa1111' };
const req = (kind, items, over = {}) => ({ kind, items, ...over });
check(JSON.stringify(parseAcceptItems(req('request', [{ ...item, reason: '首次提交' }]), 'request')) === JSON.stringify([{ ...item, reason: '首次提交' }]), 'request：轮次 + 指纹 + 理由');
check(JSON.stringify(parseAcceptItems(req('decide', [{ ...item, decision: 'pass' }]), 'decide')) === JSON.stringify([{ ...item, decision: 'pass' }]), 'decide：轮次 + 指纹 + 结论');
check(throwsCode(() => parseAcceptItems(req('request', [{ ...item }]), 'request'), 'invalid') === 'invalid', 'request 不填理由：拒');
check(throwsCode(() => parseAcceptItems(req('request', [{ ...item, reason: '   ' }]), 'request'), 'invalid') === 'invalid', 'request 理由只有空格：拒');
check(throwsCode(() => parseAcceptItems(req('request', [{ ...item, reason: 'x', decision: 'pass' }]), 'request'), 'invalid') === 'invalid', 'request 带 decision：拒');
check(throwsCode(() => parseAcceptItems(req('decide', [{ ...item }]), 'decide'), 'invalid') === 'invalid', 'decide 不带结论：拒');
check(throwsCode(() => parseAcceptItems(req('decide', [{ ...item, decision: 'maybe' }]), 'decide'), 'invalid') === 'invalid', 'decide 结论不是 pass/return：拒');
check(throwsCode(() => parseAcceptItems(req('decide', [{ ...item, decision: 'pass' }]), 'request'), 'invalid') === 'invalid', 'kind 和路由给的对不上：拒');
check(throwsCode(() => parseAcceptItems(req('decide', []), 'decide'), 'invalid') === 'invalid', '空数组：拒');
check(throwsCode(() => parseAcceptItems(req('decide', [{ ...item }, { ...item }]), 'decide'), 'invalid') === 'invalid', '同一轮出现两次：拒');
check(throwsCode(() => parseAcceptItems(req('decide', [{ ...item, round: 0, decision: 'pass' }]), 'decide'), 'invalid') === 'invalid', '轮次不是正整数：拒');
check(throwsCode(() => parseAcceptItems(req('decide', [{ ...item, round: '1', decision: 'pass' }]), 'decide'), 'invalid') === 'invalid', '轮次写成文字：拒');
check(throwsCode(() => parseAcceptItems(req('decide', [{ ...item, fingerprint: 'x', decision: 'pass' }]), 'decide'), 'invalid') === 'invalid', '指纹写法不对：拒');
check(throwsCode(() => parseAcceptItems(req('decide', [{ ...item, decision: 'return' }]), 'decide'), 'invalid') === 'invalid', '退回不带原因：签票时就拒');
check(throwsCode(() => parseAcceptItems(req('decide', [{ ...item, decision: 'return', reason: '资料不全' }]), 'decide'), 'invalid') === null, '退回带原因：过');
check(throwsCode(() => parseAcceptItems(req('decide', [{ ...item, decision: 'pass', reason: 'x'.repeat(2001) }]), 'decide'), 'invalid') === 'invalid', '理由超长：拒');
check(throwsCode(() => parseAcceptItems(null, 'decide'), 'invalid') === 'invalid' && throwsCode(() => parseAcceptItems([], 'decide'), 'invalid') === 'invalid', '请求体不是对象：拒');
check(parseViewRef('orders', 3).version === 3, '视图与版本写法对');
check(throwsCode(() => parseViewRef('', 3), 'invalid') === 'invalid' && throwsCode(() => parseViewRef('orders', 0), 'invalid') === 'invalid', '视图名空、版本不是正整数：拒');

console.log(`accept-tickets-unit: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
