/** 回环上的假 DSH 节点：签名的名片、配对、按委托认人；其余路径怎么答由用的测试给。全是合成数据。 */
import { createHash, generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:http';
import { signCard } from '@nelsonlongxiang/dsh-open-a2a-net/card';

function json(res, status, value) { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); }

/**
 * scope：配对时答应给的动作；能给几份不同的，写成几组（[[…], […]]），一份一个令牌（node.tokens），要的不在里面就不给，和旧版本不认得一样。
 * answers：{ 路径: async ({ query, body, node, by, headers }) => [状态码, 答复] }，by 是用第几份委托来的；要自己写头、一段一段给字节的，回一个 (res) => …。
 * node.pairs：配对的答复另改成什么样（(答复) => 答复），试答得不对的；要换状态码的回 [状态码, 答复]。
 * node.version：名片上写的版本，不给就不写。node.front：人在浏览器里打开的那一页（/__dsh_a2a_nexus/ 底下），({ path, query }) => (res) => …，不给就没有。
 * node.onCard：答名片以前先办一件，试「市场正等着节点的时候」又发生了什么。
 * 收到的每个请求记在 node.requests 里（取名片另计在 node.cards），配对之外的请求没带对委托一律 403。
 */
export function fakeDshNode(name, scope, answers) {
  const strict = Array.isArray(scope[0]), offers = strict ? scope : [scope], tokens = offers.map((_, n) => 'dshod_synthetic-' + name + (n ? '-' + n : ''));
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  const node = { pairs: (answer) => answer, name, token: tokens[0], tokens, secret: 'one-off-' + name, publicKey: spki.toString('base64'), fp: 'sha256:' + createHash('sha256').update(spki).digest('hex'), requests: [], cards: 0 };
  node.server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/.well-known/agent-card.json') {
      node.cards++;
      await node.onCard?.();
      return json(res, 200, signCard({ capabilities: {}, expiresAt: Date.now() + 60_000, name: 'fixture', session: 'fixture', team: 'fixture', ...(node.version ? { version: node.version } : {}) }, privateKey));
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks);
    const ct = String(req.headers['content-type'] ?? '');
    const body = rawBody.length && (!ct || /json/i.test(ct)) ? JSON.parse(rawBody.toString()) : null;
    const query = Object.fromEntries(url.searchParams);
    const by = tokens.indexOf(req.headers['x-dsh-owner-delegate']);
    node.requests.push({ path: url.pathname, query, method: req.method, body, ...(body === null && rawBody.length ? { rawBytes: rawBody.length } : {}), headers: req.headers, by });
    if (url.pathname === '/__dsh_a2a/owner-delegates/pair') {
      const tell = (told) => (Array.isArray(told) ? json(res, ...told) : json(res, 200, told));
      if (body?.action === 'start') {
        const n = strict ? offers.findIndex((s) => JSON.stringify(s) === JSON.stringify(body.scope)) : 0;
        return n < 0 ? json(res, 400, { ok: false, code: 'scope', error: 'unknown scope' })
          : tell(node.pairs({ ok: true, id: 'pair-' + n, code: 'ABC123', secret: node.secret, expiresAt: new Date(Date.now() + 60_000).toISOString(), scope: offers[n] }));
      }
      const n = Number(String(body?.id).slice(5));
      return tell(node.pairs({ state: 'approved', token: tokens[n], scope: offers[n] }));
    }
    if (node.front && url.pathname.startsWith('/__dsh_a2a_nexus/')) return node.front({ path: url.pathname, query })(res);
    if (by < 0) return json(res, 403, { ok: false, code: 'owner-delegate-scope', error: '合成节点拒绝 ' + node.token });
    const answer = answers[url.pathname];
    if (!answer) return json(res, 404, { ok: false, error: 'fixture route not found' });
    const told = await answer({ query, body, rawBody, node, by, headers: req.headers });
    return typeof told === 'function' ? told(res) : json(res, ...told);
  });
  return node;
}
