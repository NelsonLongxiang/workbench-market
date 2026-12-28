// ci-suite: identity
// 看各节点上会话的文件（GET /api/node-sessions/files、/api/node-sessions/file，配对 use=files、use=handed）。隔离实例 + 回环上的三个假节点（第二个还是旧版本，第三个专管不答）和一个没人应答的地址，全是合成数据。
// 对抗组：没登录、只有管理口令、本机命令行、智能体的令牌、普通人、系统管理员、跨站、别的属主、没配对、撤掉的委托、写法不对的路径，
// 等节点期间和给到一半时收回属主、停用节点，节点给得不成样子（没给全、压过、跳到别处、夹带别的头、没动静）——拿不到内容，夹带的一样都不出来。
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { SESSIONS } from './identity-fake-provider.mjs';
import { fakeDshNode } from './lib/fake-dsh-node.mjs';
import { ADMIN, LOCAL, nodeMarket } from './lib/node-market.mjs';
import { startWithEnvironmentRetry } from './lib/self-probe-env.mjs';

const SCOPE = ['session.list', 'session.read', 'session.prompt', 'session.stop'], FILES = ['session.files'], HANDED = [...FILES, 'session.handed'];
const session = 'session-11223344-5566-7788-9900-aabbccddeeff';
const LOOK = '/__dsh_a2a/user/session/files', READ = '/__dsh_a2a/user/session/file';
const DAY = Date.parse('2026-12-26T01:02:03Z');
const written = '合成文件正文-不该进库也不该进日志', html = `<!doctype html><script>top.location = 'https://away.invalid/'</script>${written}`;
/** 节点夹带的头：照着带出去，就等于让会话写的文件指挥浏览器 */
const FOREIGN = { 'set-cookie': 'session_id=planted', location: 'https://away.invalid/', refresh: '0;url=https://away.invalid/', 'access-control-allow-origin': '*', 'content-security-policy': 'default-src *', 'x-from-node': 'yes', link: '</x.js>; rel=preload; as=script' };
/** 会话文件夹外面的，和它写在哪一条里 */
const OUT = '/别处/交给你的.png', SAID = '1500';
/** 照 A2A-NET 的样子给一个文件 */
const file = (type, body, more = {}, status = 200) => (res) => {
  const bytes = Buffer.from(body);
  res.writeHead(status, { 'content-type': type, 'content-length': String(bytes.length), 'last-modified': new Date(DAY).toUTCString(), 'accept-ranges': 'bytes', etag: '"v-1"', 'content-disposition': "attachment; filename*=UTF-8''from-node", ...more });
  res.end(bytes);
};
const FOLDER = { ok: true, id: session, folder: '/合成/工作目录', path: '交付', kind: 'folder', entries: [{ name: '报告.html', kind: 'file', bytes: 120, mtimeMs: DAY }] };

/**
 * 假节点。listing：一个路径是什么；serve：一个文件怎么给；refusal：不给，回什么；empty：没有这条路（旧版本），回一个空的 404；
 * during：答之前插一段（等节点期间收回属主、停用节点）；revoked：在那台收回了的是第几份。
 * 规矩照真的节点（0.8.39）：第二、第三份委托才许看文件；文件夹外面的只认第三份，还要写对是哪一条里说的。
 */
const seen = (answer) => async (ask) => {
  const { node, by, query } = ask, no = (code, more) => [403, { ok: false, code, error: '合成拒绝 ' + node.tokens[by], ...more }];
  await node.during?.();
  if (node.empty) return (res) => { res.writeHead(404); res.end(); };
  if (by < 1) return no('owner-delegate-scope');
  if (node.revoked === by) return no('owner-delegate');
  if (query.path === OUT && by !== 2) return no('outside', { needs: 'session.handed' });
  if (query.path === OUT && query.at !== SAID) return no('outside');
  return node.refusal ?? answer(ask);
};
const fakeNode = (name, old = false) => Object.assign(fakeDshNode(name, old ? SCOPE : [SCOPE, FILES, HANDED], {
  [LOOK]: seen(({ node }) => (typeof node.listing === 'function' ? node.listing : [200, node.listing])),
  [READ]: seen(({ node, headers, query }) => (res) => node.serve(res, headers, query)),
}), { listing: FOLDER, serve: file('text/html; charset=utf-8', html), revoked: 0 });
const one = fakeNode('one'), two = fakeNode('two', true), mum = fakeNode('mum'), address = (n) => 'http://127.0.0.1:' + n.server.address().port;
const heard = () => one.requests.length + two.requests.length;

let count = 0;
async function check(name, test) { await test(); count++; console.log('  ✓ ' + name); }

const { start, close } = nodeMarket('session-files-test', () => [['peer_01', address(one), 'active', one], ['peer_02', address(two), 'active', two], ['peer_03', 'http://127.0.0.1:9', 'active', one], ['peer_04', 'http://127.0.0.1:10', 'disabled', one], ['peer_05', address(mum), 'active', mum]]);
const LIST = '/api/node-sessions', PAIR = LIST + '/pair';
const q = (what, path, over = {}) => `${LIST}/${what}?${new URLSearchParams({ node: 'peer_01', session, path, ...over })}`;
/** 两条都要一遍：是什么、内容。只用在该被拒的时候：答的都是 JSON */
const both = (srv, opts, path = '交付/报告.html', over = {}) => Promise.all(['files', 'file'].map((what) => srv.call('GET', q(what, path, over), opts)));

try {
  for (const n of [one, two, mum]) { n.server.listen(0, '127.0.0.1'); await once(n.server, 'listening'); }
  const srv = await startWithEnvironmentRetry((i) => start('on-' + i, 'on'));
  const owner = { viewer: SESSIONS.admin }, alpha = { viewer: SESSIONS.alpha }, beta = { viewer: SESSIONS.beta }, ME = 'user:root-admin';
  const pair = (body, opts = owner) => srv.call('POST', PAIR, { ...opts, body: { use: 'files', ...body } });
  const pairFiles = async (opts = owner, use = 'files', node = 'peer_01') => {
    const started = await pair({ action: 'start', node, use }, opts);
    assert.equal(started.status, 200, started.text);
    assert.deepEqual((await pair({ action: 'poll', handle: started.json.handle, use }, opts)).json, { ok: true, state: 'approved' });
  };
  /** 清单上写的：哪几台看得了文件 */
  const canSee = async (opts = owner) => (await srv.call('GET', LIST, opts)).json.nodes.filter((n) => n.files === true).map((n) => n.id).sort();   // 清单按地址排，端口每次不同
  /** 要一个文件：状态、头、字节 */
  const take = async (path = '交付/报告.html', opts = owner) => { const r = await srv.send('GET', q('file', path), opts); return { status: r.status, headers: r.headers, bytes: Buffer.from(await r.arrayBuffer()) }; };
  const codes = (got) => got.map((r) => [r.status, r.json.code]), twice = (x) => [x, x];

  // 等多久算没动静，要真等满：另用一台，开头就放着，最后再看
  await pairFiles(owner, 'files', 'peer_05');
  const part = (res) => { res.writeHead(200, { 'content-type': 'image/png', 'content-length': '100' }); res.write('x'.repeat(10)); };
  mum.listing = () => undefined;
  mum.serve = (res, _, { path }) => { if (path === '给一半') part(res); };
  const waited = async (what, path) => {
    const began = Date.now(), opts = { ...owner, signal: AbortSignal.timeout(90_000) };
    const end = await srv.send('GET', q(what, path, { node: 'peer_05' }), opts).then(async (r) => (await r.arrayBuffer(), r.status)).catch(() => '断开');
    return [end, Math.round((Date.now() - began) / 1000)];
  };
  const patience = [waited('files', 'a'), waited('file', '不答'), waited('file', '给一半')];

  await check('没开通看文件：清单上不写能看，要了 409；看会话那份配着，也不拿它顶替，节点一条请求都没收到', async () => {
    const started = await srv.call('POST', '/api/teams/seat-session/pair', { ...owner, body: { action: 'start', peer_id: 'peer_01' } });
    assert.equal((await srv.call('POST', '/api/teams/seat-session/pair', { ...owner, body: { action: 'poll', handle: started.json.handle } })).json.state, 'approved');
    const before = heard();
    assert.deepEqual(codes(await both(srv, owner)), twice([409, 'session_files_refused']));
    assert.deepEqual([await canSee(), heard()], [['peer_05'], before]);
  });
  await check('属主开通：单独一份，只要看文件夹里的这一样，管一年；答应的范围多一样、节点还是旧版本，都配不出', async () => {
    one.pairs = (answer) => ({ ...answer, scope: [...FILES, 'session.read'] });
    assert.equal((await pair({ action: 'start', node: 'peer_01' })).json.code, 'session_files_node_version');
    one.pairs = (answer) => answer;
    assert.equal((await pair({ action: 'start', node: 'peer_02' })).json.code, 'session_files_node_version');
    const before = one.requests.length;
    await pairFiles();
    assert.deepEqual(one.requests[before].body, { action: 'start', name: '工作台市场：看会话文件夹里的文件，只能看', scope: FILES, days: 365 });
    assert.deepEqual(await canSee(), ['peer_01', 'peer_05']);
    assert(!readFileSync(join(srv.data, 'vault', 'default.json'), 'utf8').includes(one.tokens[1]));
  });

  await check('没登录、管理口令、本机命令行、智能体的令牌、普通人、系统管理员、别的网站：看不了也配不了，节点一条请求都没收到', async () => {
    const minted = await srv.call('POST', '/api/mcp/sessions', { body: { name: 'synthetic-agent', responsibility: 'system' }, headers: { ...LOCAL, 'x-admin-token': ADMIN } });
    assert(minted.json.token, minted.text);
    const { id } = (await srv.cli('POST', '/api/grants', { principal: 'user:beta', role: 'admin', scope: '*', reason: '合成：系统管理员' })).json.grant;
    await srv.cli('POST', `/api/grants/${id}/submit`);
    assert.equal((await srv.cli('POST', `/api/grants/${id}/approve`)).status, 200);
    const agent = { authorization: 'Bearer ' + minted.json.token }, before = heard(), token = { 'x-admin-token': ADMIN };
    for (const [opts, read, write] of [
      [{}, 401, 403], [{ headers: token }, 401, 401], [{ headers: LOCAL }, 401, 401], [{ headers: { ...LOCAL, ...token } }, 401, 401], [{ headers: agent }, 401, 403], [{ headers: { ...agent, ...LOCAL } }, 401, 401],
      [alpha, 403, 403], [beta, 403, 403], [{ ...alpha, headers: token }, 403, 403],
      // 会话写的网页就算在市场里打开着：隔离的框里发出来的请求，来源是 null，也是跨站
      ...[{ origin: 'https://cross-site.invalid', 'sec-fetch-site': 'cross-site' }, { origin: 'null', 'sec-fetch-site': 'cross-site' }, { origin: null, 'sec-fetch-site': 'cross-site' }].map((headers) => [{ ...owner, headers }, 403, 403]),
    ]) {
      const got = await both(srv, opts);
      assert.deepEqual(got.map((r) => r.status), twice(read), JSON.stringify(opts));
      for (const r of got) assert(!r.text.includes(written) && !r.text.includes('127.0.0.1'));
      for (const body of [{ action: 'start', node: 'peer_01' }, { action: 'poll', handle: '00000000-0000-0000-0000-000000000000' }]) assert.equal((await pair(body, opts)).status, write, JSON.stringify(opts));
    }
    assert.equal(heard(), before);
  });
  await check('是谁配的就只认谁：别的市场属主借不到这一份；不当属主了，自己配过的也用不上', async () => {
    const revoke = await srv.makeOwner('user:alpha'), before = heard();
    assert.deepEqual([await canSee(alpha), codes(await both(srv, alpha)), heard()], [[], twice([409, 'session_files_refused']), before]);
    await pairFiles(alpha);
    assert.deepEqual([await canSee(alpha), await canSee(), (await take(undefined, alpha)).status], [['peer_01'], ['peer_05'], 200], '一台只留一份，后配的换掉先配的');
    await revoke();
    assert.deepEqual((await both(srv, alpha)).map((r) => r.status), [403, 403]);
    await pairFiles();
    assert.deepEqual(await canSee(), ['peer_01', 'peer_05']);
  });
  await check('写法不对的路径、会话、节点、哪一条：400；没登记、停用的节点 404；都不往节点发', async () => {
    const before = heard();
    for (const [path, over] of [['a\nb'], ['a\0'], ['a'.repeat(4097)], ['a', { node: 'peer_zz' }], ['a', { node: '' }], ['a', { session: '../x' }], ['a', { session: '' }], ...['', '-1', 'x', '1.5', '9'.repeat(20)].map((at) => ['a', { at }])]) assert.deepEqual((await both(srv, owner, path, over)).map((r) => r.status), [400, 400], path.slice(0, 9) + JSON.stringify(over ?? ''));
    for (const more of ['&path=b', '&path[x]=b', '&node=peer_02']) assert.equal((await srv.call('GET', q('file', 'a') + more, owner)).status, 400, more);
    for (const node of ['peer_ff', 'peer_04']) assert.deepEqual((await both(srv, owner, 'a', { node })).map((r) => r.status), [404, 404], node);
    assert.equal(heard(), before);
    assert.deepEqual(codes(await both(srv, owner, 'a', { node: 'peer_03' })), twice([409, 'node_session_node_changed']), '没人应答的');
  });

  await check('文件夹：路径和写在哪一条里，照原样递过去；只交出认得的几样，名字像密钥的只有名字，多的写明没列全；不成样子的 502', async () => {
    const look = async (path = '交付') => srv.call('GET', q('files', path, { at: SAID }), owner), entry = { name: '报告.html', kind: 'file', bytes: 120, at: DAY }, at = { ok: true, path: FOLDER.path, folder: FOLDER.folder };
    one.listing = { ...FOLDER, root: '节点多给的', entries: [{ ...FOLDER.entries[0], owner: '合成系统用户' }, { name: '.env', kind: 'file', bytes: 9, sealed: true }, { name: '图', kind: 'folder' }, { name: '管道', kind: 'other' }, { name: '大小不对的', kind: 'file', bytes: -1, mtimeMs: 'x', sealed: 1 }, { name: 7, kind: 'file' }, { name: '没写哪一种' }, { name: '认不出的', kind: 'link' }, null] };
    const got = await look('./交付/../交付');
    assert.deepEqual([got.status, got.cache, got.json], [200, 'private, no-store', { ...at, kind: 'folder', entries: [entry, { name: '.env', kind: 'file', bytes: 9, sealed: true }, { name: '图', kind: 'folder' }, { name: '管道', kind: 'other' }, { name: '大小不对的', kind: 'file' }] }]);
    const { path, query, by, headers } = one.requests.at(-1);
    assert.deepEqual([path, query, by, headers.cookie], [LOOK, { id: session, path: './交付/../交付', at: SAID }, 1, undefined]);
    one.listing = { ...FOLDER, entries: Array.from({ length: 501 }, (_, i) => ({ name: 'f' + i, kind: 'file' })) };
    assert.deepEqual(await look().then((r) => [r.json.entries.length, r.json.cut]), [500, true]);
    one.listing = { ...FOLDER, cut: true };
    assert.deepEqual((await look()).json, { ...at, kind: 'folder', entries: [entry], cut: true });
    one.listing = { ...FOLDER, entries: undefined, kind: 'file', bytes: 7, mtimeMs: DAY + 0.4, type: 'text/html; charset=utf-8', absolutePath: '/合成/真正在这里.html', version: 'v-1', sealed: true, inode: 5 };
    assert.deepEqual((await look()).json, { ...at, kind: 'file', bytes: 7, at: DAY, type: 'text/html; charset=utf-8', full: '/合成/真正在这里.html', version: 'v-1', sealed: true });
    one.listing = { ...FOLDER, entries: undefined, kind: 'other' };
    assert.deepEqual((await look()).json, { ...at, kind: 'other' });
    for (const [odd, code = 'session_files_node_response'] of [[{ kind: 'link' }], [{ kind: undefined }], [{ entries: undefined }], [{ entries: '不是清单' }], [{ path: undefined }], [{ path: 7 }], [{ ok: false }, 'node-refused']]) {
      one.listing = { ...FOLDER, ...odd };
      assert.deepEqual(await look().then((r) => [r.status, r.json.code, 'entries' in r.json]), [502, code, false], JSON.stringify(odd));
    }
    one.listing = FOLDER;
  });
  await check('文件：字节原样；只有图片照实说是什么，别的都当一段看不出是什么的数据，一律按附件给；节点夹带的头一个都不带出去', async () => {
    const plain = 'application/octet-stream';
    for (const [type, shown] of [['text/html; charset=utf-8', plain], ['text/javascript', plain], ['text/css; charset=utf-8', plain], ['application/xhtml+xml', plain], ['text/xml', plain], ['application/pdf', plain], ['multipart/x-mixed-replace; boundary=x', plain], ['image/png, text/html', plain], ['', plain],
      ['image/png', 'image/png'], ['IMAGE/JPEG; q=1', 'image/jpeg'], ['image/svg+xml', 'image/svg+xml']]) {
      one.serve = file(type, html, FOREIGN);
      const { status, headers, bytes } = await take();
      assert.deepEqual([status, headers.get('content-type'), bytes.toString()], [200, shown, html], type);
      assert.deepEqual(['content-length', 'content-disposition', 'x-content-type-options', 'content-security-policy', 'cross-origin-resource-policy', 'cache-control'].map((h) => headers.get(h)),
        [String(Buffer.byteLength(html)), "attachment; filename*=UTF-8''%E6%8A%A5%E5%91%8A.html", 'nosniff', "sandbox; default-src 'none'", 'same-origin', 'private, no-store']);
      for (const name of [...Object.keys(FOREIGN), 'etag', 'last-modified', 'accept-ranges']) if (name !== 'content-security-policy') assert.equal(headers.get(name), null, name);
    }
    const { path, query, by, headers } = one.requests.at(-1);
    assert.deepEqual([path, query, by, headers.cookie], [READ, { id: session, path: '交付/报告.html' }, 1, undefined]);
    await take(undefined, { ...owner, headers: { range: 'bytes=0-3', 'if-range': '"v-1"', cookie: 'session_id=' + SESSIONS.admin + '; wm_browser=synthetic' } });
    assert.deepEqual(['range', 'if-range', 'cookie'].map((h) => one.requests.at(-1).headers[h]), [undefined, undefined, undefined], '浏览器的头一个都不递过去，一律给整份');
    one.serve = file('image/png', '');
    assert.deepEqual(await take().then((r) => [r.status, r.headers.get('content-length'), r.bytes.length]), [200, '0', 0], '空文件');
  });
  await check('文件名写进头里：引号、分号、括号、反斜杠、很长的，都进不了头的写法里', async () => {
    for (const name of [`它's “表”(1)*;".html`, 'a; filename=x.exe', '%0d%0aset-cookie: a=b', '报'.repeat(300) + '.md', '😀'.repeat(210)]) {
      for (const path of ['D:\\合成\\' + name, '/合成/' + name]) {
        const said = (await take(path)).headers.get('content-disposition');
        assert.match(said, /^attachment; filename\*=UTF-8''[A-Za-z0-9%._~!-]*$/);
        assert.equal(decodeURIComponent(said.split("''")[1]), [...name].slice(0, 200).join(''));
      }
    }
    const odd = await srv.send('GET', `${LIST}/file?node=peer_01&session=${session}&path=%ED%A0%80.png`, owner);
    assert.deepEqual([odd.status, (await odd.arrayBuffer()).byteLength], [200, 0], '半个字');
  });
  await check('节点不给：照它的代号回，话里带着的委托抹掉；要多大、最多多大、要他再点哪一样、那台屏幕上正问着，照它说的带上，多的一样不带；读不懂的答复也当没给', async () => {
    const odd = { needs: 'session.files', why: 'synthetic', bytes: 9, most: 8, token: one.tokens[1], folder: '/合成/不该说的' };
    for (const [status, code, more = {}, told = {}] of [[400, 'path'], [400, 'at'], [403, 'outside'], [403, 'sealed'], [404, 'not-found'], [404, 'no-folder'], [404, 'unknown-session'], [404, 'not-readable'], [409, 'not-a-file'], [413, 'too-large', {}, { bytes: 9, most: 8 }], [413, 'too-large', { bytes: '9', most: 1.5 }],
      [500, 'unreadable'], [500, 'unreadable', { why: 'asks' }, { why: 'asks' }], [503, 'audit'], [504, 'machine-silent'], [403, 'outside', { needs: 'session.handed' }, { needs: 'session.handed' }]]) {
      one.refusal = [status, { ok: false, code, error: '合成拒绝 ' + one.tokens[1], ...odd, ...more }];
      for (const r of await both(srv, owner)) {
        const { error, ...rest } = r.json;
        assert.deepEqual([r.status, rest], [status, { ok: false, status, code, ...told }], code);
        assert(!r.text.includes(one.tokens[1]) && error.startsWith('合成拒绝'));
      }
    }
    assert.deepEqual(await canSee(), ['peer_01', 'peer_05'], '一个文件不给看，不等于不认这份委托');
    one.refusal = (res) => { res.writeHead(500, { 'content-type': 'text/html' }); res.end(html); };
    for (const r of await both(srv, owner)) assert.deepEqual([r.status, r.json.code, r.text.includes(written)], [500, 'node-refused', false]);
    one.refusal = undefined;
  });
  await check('文件夹外面的：平常那一份看不了，写着要再点哪一样；点了以后走大的那一份，还要写对是哪一条里说的；文件夹里的也走它，别的人借不到', async () => {
    const out = (at) => Promise.all(['files', 'file'].map((what) => srv.call('GET', q(what, OUT, at ? { at } : {}), owner)));
    assert.deepEqual((await out(SAID)).map((r) => [r.status, r.json.code, r.json.needs]), twice([403, 'outside', 'session.handed']));
    const before = one.requests.length;
    await pairFiles(owner, 'handed');
    assert.deepEqual(one.requests[before].body, { action: 'start', name: '工作台市场：看会话的文件，和它在回话里亲手交给你的，只能看', scope: HANDED, days: 365 });
    one.listing = { ...FOLDER, entries: undefined, kind: 'file', path: OUT, bytes: 7 };
    one.serve = file('text/html', html);
    assert.deepEqual([(await srv.call('GET', q('files', OUT, { at: SAID }), owner)).json.path, one.requests.at(-1).by], [OUT, 2]);
    const got = await srv.send('GET', q('file', OUT, { at: SAID }), owner);
    assert.deepEqual([got.status, await got.text(), one.requests.at(-1).by], [200, html, 2]);
    for (const at of ['7', '']) assert.deepEqual((await out(at)).map((r) => [r.status, r.json.code, 'needs' in r.json]), twice([403, 'outside', false]), '没说过这个路径的一条');
    assert.deepEqual([(await take()).status, one.requests.at(-1).by], [200, 2]);
    const heardBy = heard(), revoke = await srv.makeOwner('user:alpha');
    assert.deepEqual([await canSee(alpha), codes(await Promise.all(['files', 'file'].map((what) => srv.call('GET', q(what, OUT, { at: SAID }), alpha)))), heard()], [[], twice([409, 'session_files_refused']), heardBy]);
    await revoke();
    one.listing = FOLDER;
  });
  await check('大的那一份在那台收回了：这一次照实说，之后退回平常那一份，文件夹里的照看', async () => {
    one.revoked = 2;
    assert.deepEqual(await srv.call('GET', q('files', '交付'), owner).then((r) => [r.status, r.json.code]), [409, 'session_files_refused']);
    assert.deepEqual([await canSee(), (await take()).status, one.requests.at(-1).by], [['peer_01', 'peer_05'], 200, 1]);
    assert.deepEqual(await srv.call('GET', q('files', OUT, { at: SAID }), owner).then((r) => [r.status, r.json.needs]), [403, 'session.handed'], '外面的又要重新点');
    one.revoked = 0;
  });
  await check('文件给得不成样子：没写多大、压过、没要却给了一段、叫去别处，一个字节都不交出去，也不跟着去', async () => {
    const before = one.requests.length;
    for (const [name, serve, code] of [
      ['没写多大', (res) => { res.writeHead(200, { 'content-type': 'image/png' }); res.write(written); res.end(); }, 'session_files_node_response'], ['压过', file('image/png', written, { 'content-encoding': 'x-unknown' }), 'session_files_node_response'],
      ['没要却给了一段', file('image/png', written, { 'content-range': 'bytes 0-3/9' }, 206), 'node-refused'],
      ['叫去别处', file('image/png', written, { location: address(one) + '/elsewhere' }, 302), 'node-unavailable'], ['话没说完', (res) => { res.socket.end('HTTP/1.1 200 OK\r\ncontent-type: image/png\r\n'); }, 'node-unavailable'],
    ]) {
      one.serve = serve;
      const got = await srv.call('GET', q('file', '图.png'), owner).catch((e) => ({ status: 0, json: { code: String(e.cause ?? e) }, text: '' }));
      assert.deepEqual([got.status, got.json.code, got.text.includes(written)], [502, code, false], name);
    }
    assert(one.requests.slice(before).every((r) => r.path === READ), '没跟着去');
  });
  await check('没给全就断开，不当成给全了', async () => {
    one.serve = (res) => { part(res); setTimeout(() => res.destroy(), 100); };
    await assert.rejects(take());
  });
  await check('浏览器那头不要了、只问头：和节点的连接当场断开，不再往下取', async () => {
    const left = Promise.withResolvers(), big = (res) => { res.once('close', () => left.resolve('断了')); res.writeHead(200, { 'content-type': 'image/png', 'content-length': '9000000' }); res.write('x'.repeat(1000)); };
    one.serve = big;
    const stop = new AbortController(), reply = await srv.send('GET', q('file', '大.png'), { ...owner, signal: stop.signal });
    await reply.body.getReader().read();
    stop.abort();
    assert.equal(await Promise.race([left.promise, sleep(3_000)]), '断了');
    const headOnly = Promise.withResolvers();
    one.serve = (res) => { res.once('close', () => headOnly.resolve('断了')); big(res); };
    const head = await Promise.race([srv.send('HEAD', q('file', '大.png'), owner), sleep(5_000)]);
    assert(head, '只问头的，头一到就该答完');
    assert.deepEqual([head.status, head.headers.get('content-length'), (await head.arrayBuffer()).byteLength, await Promise.race([headOnly.promise, sleep(3_000)])], [200, '9000000', 0, '断了']);
    // 头一个字节还没来就走了的，也一样
    const early = Promise.withResolvers(), soon = new AbortController();
    one.serve = (res) => { res.once('close', () => early.resolve('断了')); soon.abort(); };
    await assert.rejects(srv.send('GET', q('file', '大.png'), { ...owner, signal: soon.signal }));
    assert.equal(await Promise.race([early.promise, sleep(3_000)]), '断了');
  });

  await check('等节点期间收回了属主、停用了节点：什么都不交出去', async () => {
    one.serve = file('image/png', written);
    const status = srv.db.prepare("UPDATE a2a_peers SET status = ? WHERE id = 'peer_01'");
    for (const what of ['files', 'file']) {
      const revoke = await srv.makeOwner('user:alpha');
      await pairFiles(alpha);
      one.during = async () => { one.during = undefined; await revoke(); };
      const got = await srv.call('GET', q(what, '图.png'), alpha);
      assert.deepEqual([got.status, got.json.code, got.text.includes(written), 'entries' in got.json], [403, 'node_session_owner_required', false, false], what);
      await pairFiles();
      one.during = () => { one.during = undefined; status.run('disabled'); };
      const off = await srv.call('GET', q(what, '图.png'), owner);
      status.run('active');
      assert.deepEqual([off.status, off.json.code, off.text.includes(written)], [409, 'node_session_node_changed', false], what);
    }
  });
  await check('大文件给到一半收回了属主、停用了节点：不再往下给，和节点的连接也断开', async () => {
    const status = srv.db.prepare("UPDATE a2a_peers SET status = ? WHERE id = 'peer_01'");
    /** 每 0.2 秒给一点，一共要给一百秒 */
    const slow = (over) => (res) => { res.once('close', () => { clearInterval(timer); over(); }); res.writeHead(200, { 'content-type': 'image/png', 'content-length': '500000' }); const timer = setInterval(() => res.write('x'.repeat(1000)), 200); };
    const cutShort = async (opts, act) => {
      const over = Promise.withResolvers();
      one.serve = slow(() => over.resolve('断了'));
      const reader = (await srv.send('GET', q('file', '大.png'), opts)).body.getReader();
      await reader.read();
      await act();
      const began = Date.now(), rest = (async () => { for (let n = 0; ; ) { const { done, value } = await reader.read(); if (done) return '给全了'; n += value.length; if (n > 100_000) return '还在给'; } })().catch(() => '断开');
      return [await rest, await Promise.race([over.promise, sleep(3_000)]), Date.now() - began < 4_000];
    };
    const revoke = await srv.makeOwner('user:alpha');
    await pairFiles(alpha);
    assert.deepEqual(await cutShort(alpha, revoke), ['断开', '断了', true]);
    await pairFiles();
    assert.deepEqual(await cutShort(owner, () => status.run('disabled')), ['断开', '断了', true]);
    status.run('active');
  });
  await check('节点不认这份委托了：写明没开通，清单上不再写能看，也不再拿它去试；重新开通就好了', async () => {
    one.serve = file('image/png', written);
    for (const [status, code] of [[403, 'owner-delegate'], [403, 'owner-delegate-scope'], [401, 'login']]) {
      one.refusal = [status, { ok: false, code, error: '合成：撤了' }];
      assert.deepEqual(await srv.call('GET', q('file', '图.png'), owner).then((r) => [r.status, r.json.code]), [409, 'session_files_refused']);
      one.refusal = undefined;
      const before = heard();
      assert.deepEqual([await canSee(), codes(await both(srv, owner)), heard()], [['peer_05'], twice([409, 'session_files_refused']), before]);
      await pairFiles();
      assert.deepEqual([await canSee(), (await take()).status], [['peer_01', 'peer_05'], 200]);
    }
    one.empty = true;
    assert.deepEqual(codes(await both(srv, owner)), twice([409, 'session_files_node_version']), '换回了旧版本：没有这条路');
    one.empty = false;
    assert.equal((await take()).status, 200, '版本再换上来不用重新配');
    // 平常那一份不认了，后来只开了大的那一份：清单上照样写能看
    one.refusal = [403, { ok: false, code: 'owner-delegate', error: '合成：撤了' }];
    assert.equal((await srv.call('GET', q('file', '图.png'), owner)).status, 409);
    one.refusal = undefined;
    assert.deepEqual(await canSee(), ['peer_05']);
    await pairFiles(owner, 'handed');
    assert.deepEqual([await canSee(), (await take()).status, one.requests.at(-1).by], [['peer_01', 'peer_05'], 200, 2]);
  });

  await check('看了哪个，留一行：谁、哪台、哪个会话、哪个路径、给没给；内容和委托不进日志，也不进库、不留在盘上', async () => {
    const lines = srv.log.split('\n').filter((l) => l.includes('"source":"session-files"')).map((l) => JSON.parse(l));
    for (const [by, action, status] of [[ME, 'look', 200], [ME, 'read', 200], [ME, 'read', 403], [ME, 'read', 409], ['user:alpha', 'read', 403]]) assert(lines.some((l) => l.by === by && l.action === action && l.status === status && l.node === 'peer_01' && l.session === session), [by, action, status].join());
    for (const l of lines) { assert.deepEqual(Object.keys(l).sort(), ['action', 'at', 'by', 'node', 'path', 'session', 'source', 'status']); assert(l.path.length <= 1000); }
    assert(lines.some((l) => l.path === '交付/报告.html'));
    for (const hidden of [written, ...one.tokens, one.secret]) assert(!srv.log.includes(hidden), hidden.slice(0, 8));
    for (const name of readdirSync(srv.data, { recursive: true })) { const at = join(srv.data, name); if (statSync(at).isFile()) assert(!readFileSync(at).includes(written), name); }
  });

  await check('没动静的，等满一分钟就不等了：是什么、头一个字节、下一段，都一样；给了一半的断开', async () => {
    const [look, silent, stuck] = await Promise.all(patience);
    for (const [[end, seconds], want] of [[look, 502], [silent, 502], [stuck, '断开']]) assert(end === want && seconds >= 59 && seconds <= 66, JSON.stringify([end, seconds, want]));
  });

  const off = await startWithEnvironmentRetry((i) => start('off-' + i, 'off'));
  await check('对外断开：看、配对都 503，一条请求都没发', async () => {
    const before = heard();
    for (const r of [...await both(off, owner), ...await Promise.all(['files', 'handed'].map((use) => off.call('POST', PAIR, { ...owner, body: { use, action: 'start', node: 'peer_01' } })))]) assert.deepEqual([r.status, r.json.code], [503, 'outbound_off']);
    assert.equal(heard(), before);
  });
  console.log(`session-files-test: ${count} passed / 0 failed`);
} finally {
  await close();
  for (const n of [one, two, mum]) { n.server.closeAllConnections(); await new Promise((r) => n.server.close(r)); }
}
