/**
 * 登录方式插件：OIDC 依赖方（授权码 + PKCE）。向 identity 服务登记一个登录方式 oidc，只管和认证中心打交道的两步：
 *   begin    把浏览器送去认证中心的授权页：带上核心给的 state 和回调地址，加 PKCE 的 code_challenge（S256）和 nonce；
 *   complete 拿回调带回来的 code，连同 code_verifier 去令牌端点换 ID 令牌，按 JWKS 验签、核声明，
 *            交回人员主键 tenant_key:union_id、显示名和邮箱。
 * state 的核销、回到哪里、对到主体、发会话、cookie，都是核心的事（routes/login-flows.ts），这里不碰。
 *
 * 配置（启动时读一次并校验，不合法拒绝启动；见 README）：
 *   WM_OIDC_LOGIN=on          打开（缺省关）
 *   WM_OIDC_ISSUER            认证中心的 issuer；发现文档是它去掉末尾斜杠再接 /.well-known/openid-configuration
 *   WM_OIDC_CLIENT_ID         市场在认证中心登记的客户端标识
 *   WM_OIDC_VAULT_ENTRY       可选：客户端密钥在凭据库里的条目名（password 是 client_secret，按 client_secret_basic 发）；
 *                             不配就是公开客户端，只靠 PKCE
 *   WM_OIDC_TENANT_KEY        只认这个租户的人（声明里的 tenant_key 必须相等）；打开时必须配
 *   WM_OIDC_CALLBACK_ORIGIN   可选：回调回到哪个站点，比如认证中心只登记了经入口网关的域名。只写站点；
 *                             核心只认 MARKET_PUBLIC_URL 或 MARKET_ALIAS_URLS 里的站点，从别的站点发起的登录先跳到它
 *   WM_OIDC_LABEL             可选：登录页按钮上的字（缺省「用认证中心登录」）
 *   WM_OIDC_STATUS_URL        可选：认证中心的人员状态复核接口（按 principal_key 查）；配了才每天对账
 * 地址只收 https；本机回环的 http 只给测试用（本机起的假认证中心）。
 *
 * 令牌：只认 RS256 和 ES256，带 crit 的不认。iss 必须等于配置的 issuer，aud 必须含本客户端（多个受众时 azp 必须是本客户端），
 * exp 没过、iat 在十分钟内（各留两分钟钟差），nonce 对得上，sub 不能空。scope 要 openid profile email。
 * ID 令牌里缺 tenant_key 或 union_id 时去 userinfo 取（取不到就不放行），没有名字时也去取显示名和邮箱（取不到照常）；
 * userinfo 的 sub 必须和 ID 令牌一致，不一致的回答不用。union_id 只认飞书的形状（on_ 加 32 位十六进制）。
 * PKCE 的 code_verifier 和 nonce 按 state 用进程里的随机密钥算出来，不另存：服务重启后，正在进行的登录要重来一次。
 *
 * 停用推送（handleEvent，POST /login/oidc/events）照认证中心的接入说明：
 *   请求头 X-OA-Event-Id、X-OA-Timestamp（Unix 秒，和本机差 5 分钟以内）、X-OA-Signature: v1=hex(HMAC-SHA256(events_secret, `${timestamp}.${原始请求体}`))；
 *   请求体的 id 要等于请求头的事件号；只认 type=user.disabled；租户不是本租户的不处理（回 200，免得对方一直重推）；
 *   principal_key 必须等于 tenant_key:union_id。验过签交回要停用的外部身份，事件号给核心防重放。
 * 状态复核（checkMembers）：按 principal_key 逐个查，found 且 active=false 或 banned=true 才算停用；found:false、出错都算查不清。
 * events_secret、status_token 放在凭据库同一条（WM_OIDC_VAULT_ENTRY）的自定义字段里。
 *
 * 从 identity.ts 只引用类型：那边在装配时引用本插件，带值的引用会绕成环。凭据库在用到时才引入（引入它会开库）。
 */
import type { Context } from '@deepseek-ai/cordis';
import { createHash, createHmac, createPublicKey, randomBytes, timingSafeEqual, verify as verifySignature, type KeyObject } from 'node:crypto';
import { defineConfig, loadConfig } from '../../config.ts';
import type { FlowBegin, FlowComplete, FlowEvent, IdentityService, LoginFlow } from '../../identity.ts';

const loopback = (u: URL) => u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]';

/** 只收 https；http 只收本机回环。不带用户名、密码、查询和片段 */
function checkedUrl(name: string, raw: string, siteOnly: boolean): string {
  let u: URL;
  try { u = new URL(raw); } catch { throw new Error(`[oidc] 拒绝启动：${name} 不是合法的地址`); }
  if (!(u.protocol === 'https:' || (u.protocol === 'http:' && loopback(u))) || u.username || u.password || u.search || u.hash) {
    throw new Error(`[oidc] 拒绝启动：${name} 只收 https 地址（本机回环的 http 只给测试用），不能带用户名、密码、查询或片段`);
  }
  if (siteOnly && u.pathname !== '/') throw new Error(`[oidc] 拒绝启动：${name} 只写站点（协议、主机、端口），不带路径`);
  return siteOnly ? u.origin : raw;
}

export const OidcLoginConfig = defineConfig((env) => {
  const mode = String(env.WM_OIDC_LOGIN ?? '').trim();
  if (mode !== '' && mode !== 'on' && mode !== 'off') throw new Error('[oidc] 拒绝启动：WM_OIDC_LOGIN 只接受 on / off / 不设');
  const issuerRaw = String(env.WM_OIDC_ISSUER ?? '').trim();
  const clientId = String(env.WM_OIDC_CLIENT_ID ?? '').trim();
  const vaultEntry = String(env.WM_OIDC_VAULT_ENTRY ?? '').trim();
  const tenant = String(env.WM_OIDC_TENANT_KEY ?? '').trim();
  const originRaw = String(env.WM_OIDC_CALLBACK_ORIGIN ?? '').trim();
  const label = String(env.WM_OIDC_LABEL ?? '').trim() || '用认证中心登录';
  const statusRaw = String(env.WM_OIDC_STATUS_URL ?? '').trim();
  if (clientId && !/^[A-Za-z0-9._:-]{1,200}$/.test(clientId)) throw new Error('[oidc] 拒绝启动：WM_OIDC_CLIENT_ID 不合法');
  if (vaultEntry && (vaultEntry.length > 200 || /[\x00-\x1f\x7f]/.test(vaultEntry))) throw new Error('[oidc] 拒绝启动：WM_OIDC_VAULT_ENTRY 不合法');
  if (tenant && !/^[A-Za-z0-9_-]{1,64}$/.test(tenant)) throw new Error('[oidc] 拒绝启动：WM_OIDC_TENANT_KEY 不合法');
  if (label.length > 24 || /[\x00-\x1f\x7f<>&"']/.test(label)) throw new Error('[oidc] 拒绝启动：WM_OIDC_LABEL 最多 24 个字，不能带控制字符和 <>&"\'');
  const issuer = issuerRaw ? checkedUrl('WM_OIDC_ISSUER', issuerRaw, false) : '';
  const callbackOrigin = originRaw ? checkedUrl('WM_OIDC_CALLBACK_ORIGIN', originRaw, true) : '';
  const statusUrl = statusRaw ? checkedUrl('WM_OIDC_STATUS_URL', statusRaw, false) : '';
  const on = mode === 'on';
  // 只认本组织的人：打开时租户必须配上，否则谁家的账号都能对上来
  if (on && (!issuer || !clientId || !tenant)) throw new Error('[oidc] 拒绝启动：WM_OIDC_LOGIN=on 时必须配 WM_OIDC_ISSUER、WM_OIDC_CLIENT_ID、WM_OIDC_TENANT_KEY');
  // 推送的密钥和复核的令牌都在凭据库那一条里：配了复核接口却没配条目，令牌无处可取
  if (statusUrl && !vaultEntry) throw new Error('[oidc] 拒绝启动：配了 WM_OIDC_STATUS_URL 就要配 WM_OIDC_VAULT_ENTRY（复核的令牌在凭据库那一条里）');
  return { on, issuer, clientId, vaultEntry, tenant, callbackOrigin, label, statusUrl };
});

/** 启动时读一次 */
const config = loadConfig(OidcLoginConfig);

/** 飞书的 union_id：on_ 加 32 位十六进制 */
const UNION_ID = /^on_[0-9a-f]{32}$/;
const TENANT = /^[A-Za-z0-9_-]{1,64}$/;
/** 授权码：只收这些字符，长度有限。真正的校验在认证中心 */
const CODE = /^[A-Za-z0-9_.~+/=-]{1,1024}$/;
const B64URL = /^[A-Za-z0-9_-]+$/;
const REQUEST_MS = 8_000;
const SKEW_S = 120;
/** ID 令牌签发后最多这么久还认（再旧的当重放） */
const ISSUED_WITHIN_S = 600;
const DISCOVERY_TTL_MS = 60 * 60_000;
const JWKS_TTL_MS = 10 * 60_000;
/** 碰到不认识的 kid 最多这么久重取一次 JWKS，免得被人拿乱填的 kid 打满对方 */
const JWKS_REFRESH_GAP_MS = 30_000;
const fail = (http: number, error: string) => ({ ok: false as const, http, error });

type Discovery = { authorization: string; token: string; jwks: string; userinfo: string | null };

/** 发一个请求、读 JSON。不跟随跳转；超时、非 JSON、过大、读失败都返回 null */
async function json(url: string, init: RequestInit): Promise<{ status: number; body: any } | null> {
  try {
    const res = await fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(REQUEST_MS) });
    const text = await res.text();
    if (text.length > 64 * 1024) return null;
    return { status: res.status, body: JSON.parse(text) };
  } catch {
    return null;
  }
}

/** 发现文档里的地址照样只收 https（回环 http 给测试用） */
function endpointOk(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > 2048) return false;
  try {
    const u = new URL(v);
    return (u.protocol === 'https:' || (u.protocol === 'http:' && loopback(u))) && !u.username && !u.password && !u.hash;
  } catch { return false; }
}

let discovered: { at: number; doc: Discovery } | null = null;
async function discovery(): Promise<Discovery | null> {
  if (discovered && Date.now() - discovered.at < DISCOVERY_TTL_MS) return discovered.doc;
  const r = await json(`${config.issuer.replace(/(?<!\/)\/+$/, '')}/.well-known/openid-configuration`, { method: 'GET', headers: { accept: 'application/json' } });
  const b = r && r.status === 200 && r.body && typeof r.body === 'object' ? r.body : null;
  const methods = b?.code_challenge_methods_supported;
  const ok = b && b.issuer === config.issuer && endpointOk(b.authorization_endpoint) && endpointOk(b.token_endpoint) && endpointOk(b.jwks_uri)
    && (b.userinfo_endpoint === undefined || endpointOk(b.userinfo_endpoint)) && (methods === undefined || (Array.isArray(methods) && methods.includes('S256')));
  // 取不到或不合格：手上有上一份就接着用，没有就不可用
  if (!ok) return discovered?.doc ?? null;
  discovered = { at: Date.now(), doc: { authorization: b.authorization_endpoint, token: b.token_endpoint, jwks: b.jwks_uri, userinfo: b.userinfo_endpoint ?? null } };
  return discovered.doc;
}

let jwks: { at: number; keys: unknown[] } | null = null;
let jwksTriedAt = 0;
async function signingKeys(doc: Discovery, refresh: boolean): Promise<unknown[]> {
  const fresh = jwks && Date.now() - jwks.at < JWKS_TTL_MS;
  if (fresh && !refresh) return jwks!.keys;
  if (refresh && Date.now() - jwksTriedAt < JWKS_REFRESH_GAP_MS) return jwks?.keys ?? [];
  jwksTriedAt = Date.now();
  const r = await json(doc.jwks, { method: 'GET', headers: { accept: 'application/json' } });
  const keys = r && r.status === 200 && Array.isArray(r.body?.keys) ? r.body.keys as unknown[] : null;
  if (keys) jwks = { at: Date.now(), keys };
  return jwks?.keys ?? [];
}

/** 从 JWKS 里挑出唯一一把对得上的公钥：kid（有就必须相等）、类型和算法对得上、用途是签名。挑出零把或不止一把都不认 */
function pickKey(keys: unknown[], kid: string | null, alg: 'RS256' | 'ES256'): KeyObject | null {
  const fit = keys.filter((k): k is Record<string, unknown> => {
    if (!k || typeof k !== 'object') return false;
    const j = k as Record<string, unknown>;
    if (kid !== null && j.kid !== kid) return false;
    if (j.use !== undefined && j.use !== 'sig') return false;
    if (j.alg !== undefined && j.alg !== alg) return false;
    return alg === 'RS256' ? j.kty === 'RSA' : j.kty === 'EC' && j.crv === 'P-256';
  });
  if (fit.length !== 1) return null;
  const j = fit[0];
  try {
    // 只拿公钥的成员：哪怕对方误把私钥成员放进 JWKS，也只当公钥用
    const key = createPublicKey({ key: (alg === 'RS256' ? { kty: 'RSA', n: j.n, e: j.e } : { kty: 'EC', crv: 'P-256', x: j.x, y: j.y }) as any, format: 'jwk' });
    if (alg === 'RS256' && (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) return null;
    return key;
  } catch { return null; }
}

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8'), y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}

/** 验 ID 令牌：签名、算法、声明。验不过返回 null，不说是哪一条（对外只说验不过） */
async function verifyIdToken(token: string, doc: Discovery, nonce: string): Promise<Record<string, any> | null> {
  const parts = token.split('.');
  if (parts.length !== 3 || !parts.every((p) => p.length > 0 && B64URL.test(p))) return null;
  let header: any, payload: any;
  try {
    header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch { return null; }
  if (!header || typeof header !== 'object' || Array.isArray(header) || !payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const alg = header.alg;
  if ((alg !== 'RS256' && alg !== 'ES256') || header.crit !== undefined) return null;
  const kid = typeof header.kid === 'string' ? header.kid : null;
  if (header.kid !== undefined && kid === null) return null;
  let key = pickKey(await signingKeys(doc, false), kid, alg);
  if (!key) key = pickKey(await signingKeys(doc, true), kid, alg);
  if (!key) return null;
  const data = Buffer.from(`${parts[0]}.${parts[1]}`, 'ascii');
  const sig = Buffer.from(parts[2], 'base64url');
  let good = false;
  try { good = alg === 'RS256' ? verifySignature('sha256', data, key, sig) : verifySignature('sha256', data, { key, dsaEncoding: 'ieee-p1363' }, sig); } catch { good = false; }
  if (!good) return null;
  const now = Math.floor(Date.now() / 1000);
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (payload.iss !== config.issuer) return null;
  if (!aud.every((a: unknown) => typeof a === 'string') || !aud.includes(config.clientId)) return null;
  if ((aud.length > 1 || payload.azp !== undefined) && payload.azp !== config.clientId) return null;
  if (typeof payload.exp !== 'number' || payload.exp + SKEW_S < now) return null;
  if (typeof payload.iat !== 'number' || payload.iat - SKEW_S > now || now - payload.iat > ISSUED_WITHIN_S + SKEW_S) return null;
  if (typeof payload.nonce !== 'string' || !sameText(payload.nonce, nonce)) return null;
  if (typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 255) return null;
  return payload;
}

/** 进程里的随机密钥：按 state 算出 PKCE 的 code_verifier 和 nonce，不用另存 */
const SECRET = randomBytes(32);
const derived = (purpose: string, state: string) => createHmac('sha256', SECRET).update(`${purpose}\0${state}`).digest('base64url');
const verifierOf = (state: string) => derived('pkce', state);
const nonceOf = (state: string) => derived('nonce', state);

/** 凭据库里的那一条：用户名必须是本客户端，对不上当没有 */
async function credential(): Promise<{ id: string; secret: string; fields: Record<string, string> } | null> {
  if (!config.vaultEntry) return null;
  const { vaultCredential } = await import('../../vault-api.ts');
  const cred = await vaultCredential(config.vaultEntry);
  return cred && cred.id === config.clientId ? cred : null;
}

async function clientSecret(): Promise<string | null | undefined> {
  if (!config.vaultEntry) return undefined; // 公开客户端
  const cred = await credential();
  return cred && cred.secret ? cred.secret : null;
}

/** 推送的时间戳最多和本机差这么多秒：再旧的按重放处理 */
const EVENT_SKEW_S = 300;
const EVENT_ID = /^[A-Za-z0-9_-]{8,128}$/;
const PRINCIPAL_KEY = /^[A-Za-z0-9_-]{1,64}:on_[0-9a-f]{32}$/;
const reject = (http: number, error: string): FlowEvent => ({ http, body: { error } });

async function handleEvent({ headers, rawBody }: { headers: Record<string, string>; rawBody: Buffer }): Promise<FlowEvent> {
  const ts = headers['x-oa-timestamp'] ?? '', eventId = headers['x-oa-event-id'] ?? '', sig = headers['x-oa-signature'] ?? '';
  if (!/^[0-9]{1,12}$/.test(ts) || !EVENT_ID.test(eventId) || !/^v1=[0-9a-f]{64}$/.test(sig)) return reject(401, 'event_unauthorized');
  if (Math.abs(Date.now() / 1000 - Number(ts)) > EVENT_SKEW_S) return reject(401, 'event_unauthorized');
  const secret = (await credential())?.fields.events_secret ?? '';
  if (!secret) return reject(503, 'event_unavailable');
  const expected = `v1=${createHmac('sha256', secret).update(Buffer.concat([Buffer.from(`${ts}.`, 'utf8'), rawBody])).digest('hex')}`;
  if (!timingSafeEqual(Buffer.from(expected), Buffer.from(sig))) return reject(401, 'event_unauthorized');
  // 签名对了才读内容
  let body: any;
  try { body = JSON.parse(rawBody.toString('utf8')); } catch { return reject(400, 'event_malformed'); }
  if (!body || typeof body !== 'object' || Array.isArray(body) || body.id !== eventId) return reject(400, 'event_malformed');
  // 别的事件类型、别的租户：回 200 不处理，免得对方一直重推
  if (body.type !== 'user.disabled' || body.tenant_key !== config.tenant) return { http: 200, body: {}, eventId, offboard: [] };
  const key = `${body.tenant_key}:${body.union_id}`;
  if (typeof body.union_id !== 'string' || !UNION_ID.test(body.union_id) || body.principal_key !== key) return reject(400, 'event_malformed');
  return { http: 200, body: {}, eventId, offboard: [key] };
}

async function checkMembers(externalIds: string[]): Promise<{ gone: string[]; unknown: string[] }> {
  const token = (await credential())?.fields.status_token ?? '';
  if (!token) return { gone: [], unknown: externalIds };
  const out = { gone: [] as string[], unknown: [] as string[] };
  let next = 0;
  // 同时最多查 8 个
  await Promise.all(Array.from({ length: Math.min(8, externalIds.length) }, async () => {
    while (next < externalIds.length) {
      const id = externalIds[next++];
      if (!PRINCIPAL_KEY.test(id)) { out.unknown.push(id); continue; }
      const u = new URL(config.statusUrl);
      u.searchParams.set('principal_key', id);
      const r = await json(u.href, { method: 'GET', headers: { authorization: `Bearer ${token}`, accept: 'application/json' } });
      const b = r && r.status === 200 && r.body && typeof r.body === 'object' ? r.body : null;
      // 只凭确切的证据算停用：查到了这个人，而且明说停用或封禁
      if (!b || b.found !== true || b.principal_key !== id) out.unknown.push(id);
      else if (b.active === false || b.banned === true) out.gone.push(id);
    }
  }));
  return out;
}

const flow: LoginFlow = {
  name: 'oidc',
  label: config.label,
  available: () => config.on,
  ...(config.callbackOrigin ? { callbackOrigin: config.callbackOrigin } : {}),
  handleEvent,
  ...(config.statusUrl ? { checkMembers } : {}),

  async begin({ state, callbackUrl }): Promise<FlowBegin> {
    // 配了密钥却取不到：发起时就说不可用，不先把人送去认证中心转一圈
    if (await clientSecret() === null) return fail(503, '认证中心登录暂时不可用：凭据库里取不到客户端密钥');
    const doc = await discovery();
    if (!doc) return fail(503, '认证中心暂时不可用：取不到发现文档');
    const u = new URL(doc.authorization);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('client_id', config.clientId);
    u.searchParams.set('redirect_uri', callbackUrl);
    u.searchParams.set('scope', 'openid profile email');
    u.searchParams.set('state', state);
    u.searchParams.set('code_challenge', createHash('sha256').update(verifierOf(state)).digest('base64url'));
    u.searchParams.set('code_challenge_method', 'S256');
    u.searchParams.set('nonce', nonceOf(state));
    return { ok: true, location: u.href };
  },

  async complete(query, { callbackUrl, state }): Promise<FlowComplete> {
    if (query.error !== undefined) return fail(401, '认证中心没有同意授权');
    const code = query.code;
    if (typeof code !== 'string' || !CODE.test(code)) return fail(400, '回调里没有合格的授权码');
    if (typeof state !== 'string' || !state) return fail(400, '回调里没有这次登录的 state');
    const doc = await discovery();
    if (!doc) return fail(503, '认证中心暂时不可用：取不到发现文档');
    const secret = await clientSecret();
    if (secret === null) return fail(503, '认证中心登录暂时不可用：凭据库里取不到客户端密钥');
    const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };
    if (secret !== undefined) headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(config.clientId)}:${encodeURIComponent(secret)}`).toString('base64')}`;
    const form = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: callbackUrl, code_verifier: verifierOf(state), client_id: config.clientId });
    const token = await json(doc.token, { method: 'POST', headers, body: form.toString() });
    const idToken = token && token.status === 200 ? token.body?.id_token : null;
    if (typeof idToken !== 'string' || !idToken || idToken.length > 16 * 1024) return fail(502, '认证中心没有换出 ID 令牌');
    const claims = await verifyIdToken(idToken, doc, nonceOf(state));
    if (!claims) return fail(502, '认证中心交回的身份验不过');
    // 人员标识以 ID 令牌为准；没有才去 userinfo 取（必须取到）。ID 令牌里没有名字时也去取一次显示名和邮箱（取不到照常登录）。
    // userinfo 只认同一个人：sub 和 ID 令牌一致，不一致的回答一个字也不用
    const needIds = typeof claims.tenant_key !== 'string' || typeof claims.union_id !== 'string';
    let info: Record<string, any> | null = null;
    if ((needIds || typeof claims.name !== 'string') && doc.userinfo) {
      const accessToken = token?.body?.access_token;
      if (typeof accessToken === 'string' && accessToken && accessToken.length <= 8192) {
        const r = await json(doc.userinfo, { method: 'GET', headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' } });
        const body = r && r.status === 200 && r.body && typeof r.body === 'object' ? r.body : null;
        if (body && typeof body.sub === 'string' && sameText(body.sub, claims.sub)) info = body;
      }
    }
    if (needIds && !info) return fail(502, '认证中心交回的身份验不过');
    const source: Record<string, any> = needIds ? info! : claims;
    const tenantKey = source.tenant_key, unionId = source.union_id;
    if (typeof unionId !== 'string' || !UNION_ID.test(unionId) || typeof tenantKey !== 'string' || !TENANT.test(tenantKey)) return fail(502, '认证中心交回的人员标识缺失或形状不对');
    // 租户不符：不直接报错，交回身份并标成外人——核心只把它记进待对接清单、留痕，不给会话
    const outsider = tenantKey !== config.tenant;
    const name = typeof claims.name === 'string' ? claims.name : typeof info?.name === 'string' ? info.name : null;
    const email = typeof claims.email === 'string' && claims.email ? claims.email : typeof info?.email === 'string' && info.email ? info.email : null;
    return { ok: true, identity: { externalId: `${tenantKey}:${unionId}`, displayName: name, email, emailTrusted: false, outsider } };
  },
};

export const name = 'login-provider-oidc';
export const inject = ['identity'];
export function apply(ctx: Context): void {
  ctx.effect(() => (ctx.get('identity') as IdentityService).registerFlow(flow), 'identity.registerFlow(oidc)');
}
