/** 代办委托（#1107 D1）的接口适配层：页面只在这里碰路径。
 *  契约（server/src/routes/person-delegations.ts，#1467）：
 *  GET /api/person/delegations → { delegations, limits, scopes }；POST 同路径 → 201 委托；DELETE /api/person/delegations/:id → 200 { ok, id }。
 *  只认站内本人登录会话：不带管理口令（口令不是人，服务端一律 401）。这一片不发令牌，所以没有任何原文要存。 */
export interface SourceResult { status: number; body: unknown }

export const PERSONAL_DELEGATIONS_PATH = '/api/person/delegations';
export const personalDelegationPath = (id: string) => PERSONAL_DELEGATIONS_PATH + '/' + encodeURIComponent(id);

async function call(path: string, init?: RequestInit): Promise<SourceResult> {
  try {
    const r = await fetch(path, { ...init, credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json', ...(init?.body ? { 'content-type': 'application/json' } : {}) } });
    return { status: r.status, body: await r.json().catch(() => null) };
  } catch { return { status: 0, body: null }; }
}

export const listPersonalDelegations = () => call(PERSONAL_DELEGATIONS_PATH);
export const issuePersonalDelegation = (body: object) => call(PERSONAL_DELEGATIONS_PATH, { method: 'POST', body: JSON.stringify(body) });
export const revokePersonalDelegation = (id: string) => call(personalDelegationPath(id), { method: 'DELETE' });
