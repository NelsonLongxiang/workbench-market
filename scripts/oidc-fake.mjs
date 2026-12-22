/**
 * 本机起的假认证中心（OIDC 提供方），给 oidc-login-smoke.mjs 用。只听 127.0.0.1，不访问任何真实的外部系统。
 *
 * 发现文档、授权页、令牌端点、JWKS、userinfo 都按 OIDC 的样子回答：
 *   - 授权页只收 response_type=code、code_challenge_method=S256，记下 code_challenge、nonce、redirect_uri，发一次性授权码；
 *   - 令牌端点核授权码（一次性、回调地址一致）、PKCE（S256(code_verifier) 等于 code_challenge），
 *     带了 Basic 头就核客户端密钥，不带按公开客户端；
 *   - 签名用 RS256（kid rsa-1）或 ES256（kid ec-1），JWKS 只发这两把公钥。
 * `fake.as(人, 变化)` 指定下一次授权是谁、交回的令牌怎么「坏」，用来造各种验不过的令牌。
 */
import { createServer } from 'node:http';
import { createHash, createHmac, generateKeyPairSync, randomBytes, sign as signData } from 'node:crypto';

export const CLIENT = { id: 'wm-market-synthetic', secret: 'synthetic-oidc-client-secret-2026' };
/** 停用推送的签名密钥、状态复核的令牌（真实部署里由属主录进市场凭据库那一条的自定义字段） */
export const EVENTS_SECRET = 'synthetic-oidc-events-secret-2026';
export const STATUS_TOKEN = 'synthetic-oidc-status-token-2026';
export const TENANT = 'tenant_synth_alpha';
export const PEOPLE = {
  alice: { sub: 'sub-alice-0001', tenant_key: TENANT, union_id: `on_${'a1'.repeat(16)}`, name: '合成用户甲', email: 'alice@synthetic.invalid' },
  bob: { sub: 'sub-bob-0002', tenant_key: TENANT, union_id: `on_${'b2'.repeat(16)}`, name: '合成用户乙', email: 'bob@synthetic.invalid' },
  eve: { sub: 'sub-eve-0003', tenant_key: 'tenant_synth_other', union_id: `on_${'e3'.repeat(16)}`, name: '别租户合成用户', email: 'eve@synthetic.invalid' },
  dave: { sub: 'sub-dave-0004', tenant_key: TENANT, union_id: `on_${'d4'.repeat(16)}`, name: '合成用户丁', email: 'dave@synthetic.invalid' },
  frank: { sub: 'sub-frank-0005', tenant_key: TENANT, union_id: `on_${'f5'.repeat(16)}`, name: '合成用户戊', email: 'frank@synthetic.invalid' },
};

const b64 = (x) => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)).toString('base64url');

/** 照接入说明签一条停用推送：X-OA-Signature = v1=hex(HMAC-SHA256(events_secret, `${timestamp}.${原始请求体}`)) */
export function signedEvent(body, { secret = EVENTS_SECRET, ts = Math.floor(Date.now() / 1000), id = body.id } = {}) {
  const raw = JSON.stringify(body);
  const sig = `v1=${createHmac('sha256', secret).update(`${ts}.${raw}`).digest('hex')}`;
  return { raw, headers: { 'content-type': 'application/json', 'x-oa-event-id': id, 'x-oa-timestamp': String(ts), 'x-oa-signature': sig } };
}

export async function startFakeOidc() {
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const stray = generateKeyPairSync('rsa', { modulusLength: 2048 }); // 不在 JWKS 里的钥匙
  const jwks = { keys: [
    { ...rsa.publicKey.export({ format: 'jwk' }), kid: 'rsa-1', alg: 'RS256', use: 'sig' },
    { ...ec.publicKey.export({ format: 'jwk' }), kid: 'ec-1', alg: 'ES256', use: 'sig' },
  ] };
  const codes = new Map(), tokens = new Map();
  const seen = { authorize: [], token: [], status: [] };
  const statuses = new Map();
  let next = { person: 'alice', change: 'ok' };
  let url = '';

  function idToken(person, nonce, change) {
    const p = PEOPLE[person], now = Math.floor(Date.now() / 1000);
    const header = { alg: change === 'es256' ? 'ES256' : 'RS256', typ: 'JWT', kid: change === 'es256' ? 'ec-1' : change === 'unknown-kid' ? 'rsa-x' : 'rsa-1' };
    const claims = { iss: url, sub: p.sub, aud: CLIENT.id, iat: now, exp: now + 300, nonce, tenant_key: p.tenant_key, union_id: p.union_id, name: p.name, email: p.email };
    if (change === 'wrong-aud') claims.aud = 'someone-else';
    if (change === 'multi-aud-no-azp') claims.aud = [CLIENT.id, 'someone-else'];
    if (change === 'multi-aud-azp') { claims.aud = [CLIENT.id, 'someone-else']; claims.azp = CLIENT.id; }
    if (change === 'wrong-iss') claims.iss = `${url}/other`;
    // 签发在十分钟窗口里、只是过期了：只撞 exp 这一条
    if (change === 'expired') { claims.iat = now - 300; claims.exp = now - 200; }
    if (change === 'old-iat') { claims.iat = now - 3600; claims.exp = now + 300; }
    if (change === 'future-iat') claims.iat = now + 3600;
    if (change === 'wrong-nonce') claims.nonce = 'not-the-nonce-you-sent';
    if (change === 'no-nonce') delete claims.nonce;
    if (change === 'bad-union') claims.union_id = 'on_not-a-union-id';
    if (change === 'userinfo-only' || change === 'userinfo-other-sub') { delete claims.tenant_key; delete claims.union_id; }
    if (change === 'no-name' || change === 'no-name-other-sub') { delete claims.name; delete claims.email; }
    if (change === 'crit') header.crit = ['exp'];
    if (change === 'alg-none') { header.alg = 'none'; return `${b64(header)}.${b64(claims)}.`; }
    const input = `${b64(header)}.${b64(claims)}`;
    if (change === 'hs256') {
      header.alg = 'HS256';
      const i2 = `${b64(header)}.${b64(claims)}`;
      return `${i2}.${createHmac('sha256', CLIENT.secret).update(i2).digest('base64url')}`;
    }
    const key = change === 'es256' ? ec.privateKey : change === 'unknown-kid' ? stray.privateKey : rsa.privateKey;
    const sig = signData('sha256', Buffer.from(input), change === 'es256' ? { key, dsaEncoding: 'ieee-p1363' } : key).toString('base64url');
    if (change === 'tamper') {
      const forged = { ...claims, union_id: PEOPLE.bob.union_id };
      return `${b64(header)}.${b64(forged)}.${sig}`;
    }
    return `${input}.${sig}`;
  }

  const send = (res, status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(body)); };
  const server = createServer((req, res) => {
    const u = new URL(req.url, url);
    if (req.method === 'GET' && u.pathname === '/.well-known/openid-configuration') {
      return send(res, 200, { issuer: url, authorization_endpoint: `${url}/authorize`, token_endpoint: `${url}/token`, jwks_uri: `${url}/jwks`, userinfo_endpoint: `${url}/userinfo`, response_types_supported: ['code'], code_challenge_methods_supported: ['S256'], id_token_signing_alg_values_supported: ['RS256', 'ES256'] });
    }
    if (req.method === 'GET' && u.pathname === '/jwks') return send(res, 200, jwks);
    if (req.method === 'GET' && u.pathname === '/api/authz/user-status') {
      if (req.headers.authorization !== `Bearer ${STATUS_TOKEN}`) return send(res, 401, { error: 'unauthorized' });
      const key = u.searchParams.get('principal_key') ?? '';
      seen.status.push(key);
      const st = statuses.get(key);
      if (!st) return send(res, 200, { found: false, active: false });
      const [tenant_key, union_id] = key.split(':');
      return send(res, 200, { found: true, active: st.active, banned: st.banned ?? false, reason: st.reason ?? null, sub: 'sub-synthetic', principal_key: key, tenant_key, union_id });
    }
    if (req.method === 'GET' && u.pathname === '/authorize') {
      const q = Object.fromEntries(u.searchParams);
      seen.authorize.push(q);
      if (q.response_type !== 'code' || q.client_id !== CLIENT.id || q.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(q.code_challenge ?? '') || !q.nonce || !q.redirect_uri || !q.state) return send(res, 400, { error: 'invalid_request' });
      const code = randomBytes(18).toString('base64url');
      codes.set(code, { ...next, challenge: q.code_challenge, nonce: q.nonce, redirect_uri: q.redirect_uri, used: false });
      const to = new URL(q.redirect_uri);
      to.searchParams.set('code', code);
      to.searchParams.set('state', q.state);
      res.writeHead(302, { location: to.href }); return res.end();
    }
    if (req.method === 'POST' && u.pathname === '/token') {
      let raw = '';
      req.on('data', (d) => { raw += d; });
      req.on('end', () => {
        const f = Object.fromEntries(new URLSearchParams(raw));
        const auth = String(req.headers.authorization ?? '');
        seen.token.push({ ...f, auth: auth ? auth.split(' ')[0] : '' });
        if (auth) {
          const [id, secret] = Buffer.from(auth.replace(/^Basic /, ''), 'base64').toString('utf8').split(':').map(decodeURIComponent);
          if (id !== CLIENT.id || secret !== CLIENT.secret) return send(res, 401, { error: 'invalid_client' });
        }
        const c = codes.get(f.code);
        if (f.grant_type !== 'authorization_code' || !c || c.used || c.redirect_uri !== f.redirect_uri || f.client_id !== CLIENT.id) return send(res, 400, { error: 'invalid_grant' });
        if (createHash('sha256').update(String(f.code_verifier ?? '')).digest('base64url') !== c.challenge) return send(res, 400, { error: 'invalid_grant', error_description: 'pkce' });
        c.used = true;
        const access = randomBytes(18).toString('base64url');
        tokens.set(access, { person: c.person, change: c.change });
        return send(res, 200, { access_token: access, token_type: 'Bearer', expires_in: 300, id_token: idToken(c.person, c.nonce, c.change) });
      });
      return;
    }
    if (req.method === 'GET' && u.pathname === '/userinfo') {
      const t = tokens.get(String(req.headers.authorization ?? '').replace(/^Bearer /, ''));
      if (!t) return send(res, 401, { error: 'invalid_token' });
      const p = PEOPLE[t.person];
      return send(res, 200, { sub: t.change === 'userinfo-other-sub' || t.change === 'no-name-other-sub' ? 'sub-someone-else' : p.sub, tenant_key: p.tenant_key, union_id: p.union_id, name: p.name, email: p.email });
    }
    send(res, 404, { error: 'not_found' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${server.address().port}`;
  return {
    url,
    get statusUrl() { return `${url}/api/authz/user-status`; },
    seen,
    /** 下一次授权：是谁，令牌怎么变（ok、es256、tamper、alg-none、hs256、wrong-aud、wrong-iss、expired……） */
    as(person, change = 'ok') { next = { person, change }; },
    /** 状态复核接口对这个 principal_key 的回答：{ active, banned, reason }；不设就是 found:false */
    setStatus(key, st) { statuses.set(key, st); },
    env: { WM_OIDC_LOGIN: 'on', WM_OIDC_ISSUER: url, WM_OIDC_CLIENT_ID: CLIENT.id, WM_OIDC_TENANT_KEY: TENANT },
    close: () => new Promise((r) => server.close(r)),
  };
}
