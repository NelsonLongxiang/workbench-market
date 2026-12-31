#!/usr/bin/env node
// ci-suite: identity
/**
 * 各台机器上设了哪些定时（services/node-schedules.ts，GET /api/node-sessions/schedules）：隔离实例、真数据库、假节点。
 *
 * - 只给市场属主本人看：没登录的、别的人、管理口令、本机命令行、别的网站来的，都看不到，那台也收不到请求；等着那台的时候他不再是属主了，也不交出去；
 * - 走的是他本人说话的那一份委托，不是看会话的那一份；没配过的那台不去问；
 * - 只交认得的几样：那台哪天多给了定时要说的话、涉及的文件夹，也不往外递；看不懂的算进 unread，不当没有；
 * - 那台说不出的，没装、版本不对、没读成、太旧、没应答，各说各的，不拿空清单顶；旧的那台不让看，他说话的那一份照用；
 * - 标题不进市场的库，也不进日志。
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { SESSIONS } from './identity-fake-provider.mjs';
import { fakeDshNode } from './lib/fake-dsh-node.mjs';
import { ADMIN, LOCAL, nodeMarket } from './lib/node-market.mjs';
import { startWithEnvironmentRetry } from './lib/self-probe-env.mjs';

const P = '/__dsh_a2a/user', AT = P + '/schedules', DSH = 'session-' + randomUUID(), TITLE = '合成的点检表催交', PROMPT = '合成的正文：把点检表催一遍';
const SEAT = ['session.list', 'session.read', 'session.prompt', 'session.stop'], HANDS = ['session.owner-voice', 'session.model', 'session.reset'];
const T = Date.parse('2026-05-06T01:00:00.000Z'), at = (min) => new Date(T + min * 60_000).toISOString(), ms = (min) => T + min * 60_000;
/** 那台给的一条：照 A2A-NET 的 schedules 写 */
const daily = (more = {}) => ({ id: 'sch-' + randomUUID(), title: TITLE, status: 'active', kind: 'daily', time: '09:00:00', timeZone: 'Asia/Shanghai', nextAt: at(1440), lastAt: at(0.1), lastDue: at(0), updatedAt: at(0.1), target: 'session', session: DSH, sessionName: '合成巡检', ...more });
/** 下一次怎么答；答完就清掉。hold：先压着，等测试放行 */
let told = null, hold = null;
const answer = (more) => [200, { ok: true, now: at(5), total: more.schedules?.length ?? 0, ...more }];
const refuse = (status, code, more) => [status, { ok: false, ...(code ? { code } : {}), error: 'synthetic refusal', ...more }];
const node = fakeDshNode('one', [SEAT, ['session.owner-voice'], HANDS], {
  [P + '/sessions']: async () => [200, { ok: true, count: 1, truncated: false, machine: { id: 'node-one', name: '合成节点' }, sessions: [{ id: DSH, name: '合成巡检', live: true, status: 'idle', can: ['read', 'say', 'stop'], mtimeMs: Date.now() }] }],
  [P + '/session/prompt']: async ({ body, by }) => [200, { ok: true, delivered: 'steered', ...(body.mode === 'trigger' ? { woken: true } : {}), ...(by ? { speaker: body.speaker } : {}) }],
  [AT]: async ({ by }) => { await hold; const now = told ?? answer({ schedules: [daily()] }); told = null; return by === 0 ? refuse(403, 'owner-voice-required') : now; },
});
node.version = '0.8.44';

let count = 0;
async function check(name, fn) {
  try { await fn(); } catch (err) { if (err instanceof assert.AssertionError) console.log('  ✗ ' + name); throw err; }
  count++;
  console.log('  ✓ ' + name);
}
let known = false;
const { start, close } = nodeMarket('node-schedules-test', () => (known ? [] : [['peer_01', 'http://127.0.0.1:' + node.server.address().port, 'active', node]]));
const URL_ = '/api/node-sessions/schedules?node=peer_01', asked = () => node.requests.filter((r) => r.path === AT);

try {
  node.server.listen(0, '127.0.0.1'); await once(node.server, 'listening');
  const srv = await startWithEnvironmentRetry((i) => start('schedules-' + i, 'on'));
  known = true;
  const look = (opts = {}) => srv.call('GET', URL_, { viewer: SESSIONS.admin, ...opts });
  const pair = async (path, use) => {
    const from = await srv.call('POST', path, { viewer: SESSIONS.admin, body: use ? { use, action: 'start', node: 'peer_01' } : { action: 'start', peer_id: 'peer_01' } });
    assert.equal((await srv.call('POST', path, { viewer: SESSIONS.admin, body: { ...(use ? { use } : {}), action: 'poll', handle: from.json.handle } })).json.state, 'approved');
  };
  /** 他亲手说一句，走的是同一份委托：看定时没看成，不能把这一份弄丢 */
  const says = async () => (await srv.call('POST', '/api/node-sessions/messages', { viewer: SESSIONS.admin, body: { action: 'steer', node: 'peer_01', session: DSH, text: '合成的一句', request_id: randomUUID(), own: true } })).status;
  await pair('/api/teams/seat-session/pair');

  await check('那台没配过他本人的话：说清看不到，不去问那台，更不拿看会话的那一份去试', async () => {
    const r = await look();
    assert.deepEqual([r.status, r.json.code, r.json.error, asked().length], [409, 'owner_voice_refused', '这台现在不认你本人的话，看不到它的定时。', 0]);
  });
  await pair('/api/node-sessions/pair', 'voice');

  await check('配过的看得到：标题、多久一次、上次下次、送进哪个会话，时刻都换成毫秒；用的是他本人说话的那一份', async () => {
    const one = daily({ id: 'sch-1', running: true });
    told = answer({ schedules: [one], total: 1 });
    const r = await look(), [sent] = asked().slice(-1);
    assert.deepEqual([r.status, r.json], [200, { ok: true, now: ms(5), total: 1, schedules: [{ id: 'sch-1', title: TITLE, status: 'active', running: true, rule: { kind: 'daily', time: '09:00:00', zone: 'Asia/Shanghai' }, target: 'session', next_at: ms(1440), last_at: ms(0.1), last_due: ms(0), updated_at: ms(0.1), session: DSH, session_name: '合成巡检' }] }], r.text);
    assert.deepEqual([sent.method, sent.by, sent.body, sent.query, r.cache], ['GET', 1, null, {}, 'private, no-store']);
  });

  await check('几种规则各带各的：隔多久、每周哪几天、cron、日历规则（几行）、一次性的；停着的不写下次', async () => {
    const rrule = 'DTSTART;TZID=Asia/Shanghai:20260501T090000\nRRULE:FREQ=MONTHLY;BYMONTHDAY=1', bare = { time: undefined, timeZone: undefined };
    told = answer({ schedules: [
      daily({ kind: 'every', everySeconds: 1800, ...bare }), daily({ kind: 'weekly', weekdays: [1, 3], status: 'paused' }), daily({ kind: 'cron', expression: '0 9 * * 1-5', time: undefined }),
      daily({ kind: 'rrule', rrule, ...bare, target: 'new' }), daily({ kind: 'at', ...bare, status: 'ended', target: 'new_once', archived: true }), daily({ kind: 'after', ...bare, archived: 'yes' }),
    ] });
    const r = await look();
    assert.deepEqual(r.json.schedules.map((x) => [x.rule, x.status, x.target, x.next_at, x.session, x.archived]), [
      [{ kind: 'every', seconds: 1800 }, 'active', 'session', ms(1440), DSH, undefined], [{ kind: 'weekly', time: '09:00:00', zone: 'Asia/Shanghai', days: [1, 3] }, 'paused', 'session', undefined, DSH, undefined],
      [{ kind: 'cron', zone: 'Asia/Shanghai', expression: '0 9 * * 1-5' }, 'active', 'session', ms(1440), DSH, undefined], [{ kind: 'rrule', expression: rrule }, 'active', 'new', ms(1440), undefined, undefined],
      [{ kind: 'at' }, 'ended', 'new_once', undefined, DSH, true], [{ kind: 'after' }, 'active', 'session', ms(1440), DSH, undefined]], r.text);
  });

  await check('那台多给了什么，都不往外递：要说的那段话、送达记录、文件夹、不认得的几样，应答里一个字也没有', async () => {
    told = answer({ schedules: [daily({ prompt: PROMPT, deliveryHistory: [{ text: PROMPT }], involvedSessionIds: ['合成的别的会话'], folder: 'D:\\合成\\文件夹', note: PROMPT })], host: '合成的别的' });
    const r = await look();
    assert.deepEqual([r.status, /合成的正文|合成\\\\文件夹|合成的别的|involved|history|prompt|folder/i.test(r.text), r.json.schedules.length], [200, false, 1], r.text);
  });

  await check('看不懂的不当没有：那台说有几条看不懂的，加上这里认不出的，写明一共几条；没列全的，总数照那台说的', async () => {
    told = answer({ total: 240, unread: 2, schedules: [daily(), daily({ status: 'sleeping' }), daily({ kind: 'lunar' }), daily({ target: 'fax' }), daily({ title: '  ' }), daily({ id: 'a\nb' }), null, 'x'] });
    const r = await look();
    assert.deepEqual([r.json.schedules.length, r.json.unread, r.json.total], [1, 9, 233], r.text);
    const none = await look();
    assert.deepEqual(['unread' in none.json, none.json.total], [false, 1]);
    told = answer({ total: 230, schedules: Array.from({ length: 230 }, (_, k) => daily({ id: 'sch-' + k })) });
    const long = await look();
    assert.deepEqual([long.json.schedules.length, long.json.total, 'unread' in long.json], [200, 230, false], '一次最多两百条，多出来的只写有几条');
  });

  await check('写法不对的那一项不带，别的照给：过长的标题截短，不是会话编号的不当会话，周几、时区、钟点、间隔不对的都不递', async () => {
    told = answer({ schedules: [daily({ title: '长'.repeat(300), session: '../../etc', kind: 'weekly', weekdays: [0, 9], time: '9 点', timeZone: '<b>', everySeconds: -5, expression: 'a\nb', running: 'yes', archived: 'yes', nextAt: 'soon', lastAt: -1 }), daily({ kind: 'rrule', rrule: '合'.repeat(20) })] });
    const [a, b] = (await look()).json.schedules;
    assert.deepEqual([a.title.length, a.rule, 'session' in a, 'session_name' in a, 'running' in a, 'archived' in a, a.next_at, a.last_at, a.last_due], [201, { kind: 'weekly' }, false, false, false, false, undefined, undefined, ms(0)]);
    assert.deepEqual(b.rule, { kind: 'rrule', time: '09:00:00', zone: 'Asia/Shanghai' });
  });

  await check('不是属主本人的一概看不到，那台收不到请求：没登录的、别的人、管理口令、本机命令行、别的网站来的', async () => {
    const from = asked().length, tries = [
      await look({ viewer: undefined }), await look({ viewer: SESSIONS.alpha }), await look({ viewer: undefined, headers: { 'x-admin-token': ADMIN } }),
      await srv.cli('GET', URL_), await look({ headers: { origin: 'https://elsewhere.invalid', 'sec-fetch-site': 'cross-site' } }),
    ];
    assert.deepEqual([tries.map((r) => r.status), tries.some((r) => r.text.includes(TITLE)), asked().length - from], [[401, 403, 401, 401, 403], false, 0], tries.map((r) => r.text).join('\n'));
  });

  await check('别的属主自己没配过那台的，也看不到：不拿头一位的那一份去问', async () => {
    const undo = await srv.makeOwner('user:alpha'), from = asked().length, other = await look({ viewer: SESSIONS.alpha });
    assert.deepEqual([other.status, other.json.code, asked().length - from], [409, 'owner_voice_refused', 0], other.text);
    await undo();
  });

  await check('那台说不出的照实说，各是一句，不拿空清单顶：没装、版本不对、没读成；没见过的原因不往外递', async () => {
    const got = [];
    for (const x of [refuse(501, 'no-schedules', { why: 'absent' }), refuse(501, 'no-schedules', { why: 'version' }), refuse(501, 'no-schedules', { why: PROMPT }), refuse(502, 'schedules-failed')]) { told = x; const r = await look(); got.push([r.status, r.json.code, r.json.why, r.json.schedules]); }
    assert.deepEqual(got, [[501, 'no-schedules', 'absent', undefined], [501, 'no-schedules', 'version', undefined], [501, 'no-schedules', undefined, undefined], [502, 'schedules-failed', undefined, undefined]]);
  });

  await check('旧的那台不认得这个地址：说清要等它升级；他说话的那一份照用', async () => {
    const got = [];
    for (const x of [refuse(404), refuse(403, 'owner-delegate-scope')]) { told = x; const r = await look(); got.push([r.status, r.json.code, r.json.error]); }
    assert.deepEqual([got, await says(), (await look()).status], [Array(2).fill([409, 'node_schedules_node_version', '那台的 A2A-NET 还没升级，还看不到它的定时']), 200, 200]);
  });

  await check('不成样子的答复不当成没有定时：没有清单的、没说它那边几点的', async () => {
    const got = [];
    for (const x of [[200, { ok: true, now: at(5) }], [200, { ok: true, schedules: [] }], [200, { ok: true, now: 'today', schedules: [] }]]) { told = x; const r = await look(); got.push([r.status, r.json.code]); }
    assert.deepEqual(got, Array(3).fill([502, 'node_session_node_response']));
  });

  await check('一条都没有的那台，就是没有：清单是空的，不算没读成', async () => {
    told = answer({ schedules: [] });
    const r = await look();
    assert.deepEqual([r.status, r.json], [200, { ok: true, now: ms(5), total: 0, schedules: [] }]);
  });

  await check('节点编号写法不对的、没登记的，回掉，不往外发', async () => {
    const from = asked().length, bad = await srv.call('GET', '/api/node-sessions/schedules?node=x', { viewer: SESSIONS.admin }), none = await srv.call('GET', '/api/node-sessions/schedules?node=peer_99', { viewer: SESSIONS.admin }), missing = await srv.call('GET', '/api/node-sessions/schedules', { viewer: SESSIONS.admin });
    assert.deepEqual([bad.status, none.status, missing.status, asked().length - from], [400, 404, 400, 0], [bad.text, none.text, missing.text].join('\n'));
  });

  await check('标题不进市场的库，也不进日志；记账只写谁看了哪一台', async () => {
    const tables = srv.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
    const kept = tables.filter((t) => srv.db.prepare(`SELECT * FROM "${t}"`).all().some((row) => JSON.stringify(row).includes(TITLE)));
    const lines = srv.log.split('\n').filter((l) => l.includes('"source":"node-sessions"')).map((l) => JSON.parse(l.slice(l.indexOf('{')))).filter((l) => l.action === 'schedules');
    assert.deepEqual([kept, srv.log.includes(TITLE), lines.length > 5, lines.some((l) => l.by === 'user:root-admin' && l.node === 'peer_01' && l.status === 200)], [[], false, true, true]);
  });

  await check('点过「亲手办的几样」的那台，用那一份，一样看得到', async () => {
    await pair('/api/node-sessions/pair', 'hands');
    const r = await look(), [sent] = asked().slice(-1);
    assert.deepEqual([r.status, sent.by], [200, 2]);
  });

  await check('等着那台的时候，他不再是市场属主了：读回来的不交出去', async () => {
    let go; hold = new Promise((done) => { go = done; });
    const from = asked().length, pending = look();
    for (const end = Date.now() + 5_000; asked().length === from && Date.now() < end;) await new Promise((on) => setTimeout(on, 20));
    const gone = srv.db.prepare("UPDATE grants SET status = 'revoked' WHERE principal_id = 'user:root-admin' AND role = 'owner' AND status = 'active'").run().changes;
    go(); hold = null;
    const r = await pending;
    assert.deepEqual([gone, asked().length - from, r.status, r.text.includes(TITLE)], [1, 1, 403, false], r.text);
  });
} finally { await close(); node.server.close(); }
console.log(`node-schedules-test: ${count} 过 / 0 败`);
