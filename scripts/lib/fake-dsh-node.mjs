/** 回环上的假 DSH 节点：签名的名片、配对、按委托认人；其余路径怎么答由用的测试给。全是合成数据。 */
import { createHash, generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:http';
import { signCard } from '@nelsonlongxiang/dsh-open-a2a-net/card';

function json(res, status, value) { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); }

/**
 * scope：配对时答应给的动作。answers：{ 路径: async ({ query, body, node }) => [状态码, 答复] }。
 * 收到的每个请求记在 node.requests 里（取名片另计在 node.cards），配对之外的请求没带对委托一律 403。
 */
export function fakeDshNode(name, scope, answers) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  const node = { name, token: 'dshod_synthetic-' + name, secret: 'one-off-' + name, publicKey: spki.toString('base64'), fp: 'sha256:' + createHash('sha256').update(spki).digest('hex'), requests: [], cards: 0 };
  node.server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/.well-known/agent-card.json') {
      node.cards++;
      return json(res, 200, signCard({ capabilities: {}, expiresAt: Date.now() + 60_000, name: 'fixture', session: 'fixture', team: 'fixture' }, privateKey));
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null, query = Object.fromEntries(url.searchParams);
    node.requests.push({ path: url.pathname, query, method: req.method, body, headers: req.headers });
    if (url.pathname === '/__dsh_a2a/owner-delegates/pair') {
      if (body?.action === 'start') return json(res, 200, { ok: true, id: 'pair', code: 'ABC123', secret: node.secret, expiresAt: new Date(Date.now() + 60_000).toISOString(), scope });
      return json(res, 200, { state: 'approved', token: node.token, scope });
    }
    if (req.headers['x-dsh-owner-delegate'] !== node.token) return json(res, 403, { ok: false, code: 'owner-delegate-scope', error: '合成节点拒绝 ' + node.token });
    const answer = answers[url.pathname];
    return answer ? json(res, ...await answer({ query, body, node })) : json(res, 404, { ok: false, error: 'fixture route not found' });
  });
  return node;
}
