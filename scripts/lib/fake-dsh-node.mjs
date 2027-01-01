/** 回环上的假 DSH 节点：签名的名片、配对、按委托认人；其余路径怎么答由用的测试给。全是合成数据。 */
import { createHash, createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { createServer } from 'node:http';
import { signCard } from '@nelsonlongxiang/dsh-open-a2a-net/card';

function json(res, status, value) { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); }
/** 来取名片的带着签名、签名是对着这台这个地址的、核得过。照真宿主那样，钥匙回头到来人自己的名片上取 */
async function claimed({ headers, url }) {
  const [caller, from, ts, audience, sig] = ['', '-url', '-ts', '-aud', '-sig2'].map((n) => String(headers['x-a2a-caller' + n] ?? ''));
  if (!sig || audience !== 'http://' + headers.host || Math.abs(Date.now() - Number(ts)) > 60_000) return false;
  const card = await (await fetch(from + '/.well-known/agent-card.json')).json();
  return card.team === caller && verify(null, Buffer.from(JSON.stringify(['a2a-origin-claim/2', caller, from, Number(ts), audience, 'GET', url])), createPublicKey({ key: Buffer.from(card.publicKey, 'base64'), format: 'der', type: 'spki' }), Buffer.from(sig, 'base64'));
}

/**
 * scope：配对时答应给的动作；能给几份不同的，写成几组（[[…], […]]），一份一个令牌（node.tokens），要的不在里面就不给，和旧版本不认得一样。
 * answers：{ 路径: async ({ query, body, node, by, headers }) => [状态码, 答复] }，by 是用第几份委托来的；要自己写头、一段一段给字节的，回一个 (res) => …。
 * node.pairs：配对的答复另改成什么样（(答复) => 答复），试答得不对的；要换状态码的回 [状态码, 答复]。
 * node.version：名片上写的版本，不给就不写。node.front：人在浏览器里打开的那一页（/__dsh_a2a_nexus/ 底下），({ path, query }) => (res) => …，不给就没有。
 * node.onCard：答名片以前先办一件，试「市场正等着节点的时候」又发生了什么。
 * node.org：给邻居看的名片上多写的几项（有哪些队、各有谁）。带着核得过的签名来取的才给（来过几次记在 node.claims）；不给这一项，就是没把市场列成邻居。
 * 收到的每个请求记在 node.requests 里（取名片另计在 node.cards），配对之外的请求没带对委托一律 403。
 */
export function fakeDshNode(name, scope, answers) {
  const strict = Array.isArray(scope[0]), offers = strict ? scope : [scope], tokens = offers.map((_, n) => 'dshod_synthetic-' + name + (n ? '-' + n : ''));
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  const node = { pairs: (answer) => answer, name, token: tokens[0], tokens, secret: 'one-off-' + name, publicKey: spki.toString('base64'), fp: 'sha256:' + createHash('sha256').update(spki).digest('hex'), requests: [], cards: 0, claims: 0 };
  node.server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/.well-known/agent-card.json') {
      node.cards++;
      await node.onCard?.();
      const card = signCard({ capabilities: {}, expiresAt: Date.now() + 60_000, name: 'fixture', session: 'fixture', team: 'fixture', ...(node.version ? { version: node.version } : {}) }, privateKey);
      if (!await claimed(req)) return json(res, 200, card);
      node.claims++;
      return json(res, 200, { ...card, ...node.org });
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
