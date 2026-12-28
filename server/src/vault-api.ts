/** 凭据库板块（融合 dsh-vault@1.10.75）：REST 面 /api/vault/*。
 *  存储层原样复用上游（server/src/vault/，AES-256-GCM + scrypt，磁盘格式不变）。
 *  缺省库文件是市场自己的 DATA_DIR/vault/default.json。WM_VAULT_PATH 可指向 DSH 插件那份（$DSH_HOME/vault/default.json），
 *  但上游插件进程常驻一份内存库、写盘前不重读文件：两边同时写会互相覆盖（丢更新），所以不做缺省，页面会提示。
 *  安全口径：
 *    - 每个路由（**读也算**）都过 guard：浏览器只认控制面 + 口令；业务面一律 403（业务面跑着 /go/ 外站与 SOP 同源内容）。
 *    - 列表/回收站/健康报告只回无密摘要（自定义字段只给键名）；完整条目只在 GET /entries/:id 显式读取，且记入库内审计。
 *    - 主密码只在进程内存：解锁后闲置 WM_VAULT_IDLE_MIN 分钟（缺省 15）由定时器主动上锁；取验证码不算活动。
 *      服务端配了主密码（DSH_VAULT_PASSWORD_FILE 优先，其次 DSH_VAULT_PASSWORD）时，管理员访问即按需自动解锁、不闲置上锁，不用在页面输入。
 *      文件模式下文件为准：读不到或为空回 503，不回落到环境变量。
 *      服务端持有主密码时只在不承载外部内容的源开放（index.ts 传入：凭据库专用域名 WM_VAULT_HOST 或控制面）：主域名跑着 /go/ 外站与 SOP 正文，
 *      同源脚本可借管理员的 Odoo 会话静默读走全库；那里一律 403 vault_control_only，状态接口只报 control_only。
 *    - 解锁/上锁/重开串行执行；文件被别的进程改过就先重开再读写；重开不删别人正持有的写锁。
 *    - 新建库的主密码过 vault-policy 门槛（长度/全数字/常见口令/弱），不过就拒、不落盘；已有库照常解锁，只回 weak_master 提示。 */
import type express from 'express';
import type { HttpService } from './http.ts';
import { readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { AsyncLocalStorage } from 'node:async_hooks';
import { join } from 'node:path';
import { dataDir } from './db.ts';
import { root } from './root-context.ts';
import { defaultVaultPath, openVault, type VaultEntry, type VaultEntryPatch, type VaultEntrySummary, type VaultStore } from './vault/store.ts';
import { parseTotpSecret, totp } from './vault/totp.ts';
import { generatePassphrase, generatePassword } from './vault/password.ts';
import { estimateStrength } from './vault/password-strength.ts';
import { checkMasterPassword, COMMON_PASSWORD_COUNT, MASTER_POLICY } from './vault-policy/policy.ts';
import { defineConfig, loadConfig, str } from './config.ts';

/**
 * 凭据库的启动配置：闲置上锁分钟数、库文件路径、服务端主密码的来源。解析口径照原来逐个照搬。
 * 主密码文件的内容不在这里取：每次开库现读（改文件不用重启）
 */
export const Config = defineConfig((env) => {
  const n = Number(env.WM_VAULT_IDLE_MIN ?? 15);
  return {
    idleMin: Number.isFinite(n) && n >= 0 ? n : 15,
    /** 空串＝用缺省（DATA_DIR/vault/default.json） */
    path: env.WM_VAULT_PATH?.trim() || '',
    passwordFile: str(env.DSH_VAULT_PASSWORD_FILE),
    password: env.DSH_VAULT_PASSWORD ?? '',
  };
});
const config = loadConfig(Config);

export const VAULT_UPSTREAM = 'dsh-vault@1.10.75';
const KINDS = ['login', 'ssh', 'api-key', 'secret', 'oauth', 'cookie', 'card', 'custom'] as const;
/** 页面可编辑的字段（cookies/attachments/passwordHistory 等走 DSH 工具，不经页面改） */
const EDITABLE = ['title', 'kind', 'username', 'email', 'phone', 'password', 'host', 'port', 'privateKey', 'apiKey', 'secret',
  'accessToken', 'refreshToken', 'expiresAt', 'otpSecret', 'cardNumber', 'cardExpiry', 'cardCvv', 'cardHolder', 'url', 'notes',
  'tags', 'favorite', 'sensitivity', 'rotationDays', 'icon', 'fields'] as const;

type Guard = (req: express.Request, res: express.Response) => boolean;

class VaultHttpError extends Error {
  status: number;
  code?: string;
  extra?: Record<string, unknown>;
  constructor(status: number, message: string, code?: string, extra?: Record<string, unknown>) { super(message); this.status = status; this.code = code; this.extra = extra; }
}

/** 新建库前的门槛：不过就抛 400，调用方此时还没碰磁盘 */
function assertNewMaster(password: string, who: string): void {
  const c = checkMasterPassword(password);
  if (!c.ok) throw new VaultHttpError(400, `${who}不满足新建库要求：${c.reasons.join('；')}`, 'vault_weak_master', { reasons: c.reasons, strength: { score: c.strength.score, verdict: c.strength.verdict } });
}

function idleMs(): number {
  return config.idleMin * 60_000;
}

export function vaultPath(): string {
  return config.path || join(dataDir, 'vault', 'default.json');
}

/** 服务端配置的主密码来源：'file' | 'env' | ''（未配置 = 页面输入） */
function serverPasswordSource(): 'file' | 'env' | '' {
  if (config.passwordFile) return 'file';
  return config.password ? 'env' : '';
}
/** 每次开库现读（改文件不用重启）；只去掉末尾一个换行，主密码里的空格原样保留 */
function serverPassword(): string {
  const file = config.passwordFile;
  if (!file) return config.password;
  let pw: string;
  try { pw = readFileSync(file, 'utf8').replace(/\r?\n$/, ''); } catch { throw new VaultHttpError(503, '主密码文件读不到（DSH_VAULT_PASSWORD_FILE）', 'vault_password_file'); }
  if (!pw) throw new VaultHttpError(503, '主密码文件为空（DSH_VAULT_PASSWORD_FILE）', 'vault_password_file');
  return pw;
}

/** weak：主密码按新标准不达标的原因（旧库照常能开，只提示；空 = 达标） */
interface Open { store: VaultStore; password: string; fromEnv: boolean; mtimeMs: number; size: number; lastUsed: number; weak: string[] }
let open: Open | null = null;
let failures = 0;
let blockedUntil = 0;

/** 状态切换（解锁/上锁/重开/闲置上锁）一律串行：否则「重开中途有人点锁定」会把库又打开，并发解锁也能绕过限流 */
let chain: Promise<unknown> = Promise.resolve();
const transaction = new AsyncLocalStorage<boolean>();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  // Route transactions may call unlocked/lockNow without queuing behind themselves.
  if (transaction.getStore()) return fn();
  const run = () => transaction.run(true, fn);
  const next = chain.then(run, run);
  chain = next.catch(() => {});
  return next;
}

async function fileSig(path: string): Promise<{ mtimeMs: number; size: number } | null> {
  try { const s = await stat(path); return { mtimeMs: s.mtimeMs, size: s.size }; } catch { return null; }
}

async function doOpen(password: string, fromEnv: boolean): Promise<Open> {
  const path = vaultPath();
  // clearStaleLock:false —— 运行中重开不能删 DSH 插件等别的进程正持有的 <file>.lock
  const store = await openVault({ masterPassword: password, path, clearStaleLock: false });
  const sig = await fileSig(path);
  return { store, password, fromEnv, mtimeMs: sig?.mtimeMs ?? 0, size: sig?.size ?? 0, lastUsed: Date.now(), weak: checkMasterPassword(password).reasons };
}

/** 换下旧实例时把它的派生密钥清零（lock 会先落审计，再由新实例读入） */
async function retire(o: Open | null): Promise<void> {
  if (o) await o.store.lock().catch(() => {});
}

function idleExpired(o: Open | null): boolean {
  const idle = idleMs();
  return !!o && !o.fromEnv && idle > 0 && Date.now() - o.lastUsed > idle;
}

const lockNow = () => serial(async () => { const cur = open; open = null; await retire(cur); });

/** 主动闲置上锁：不等下一次请求（没人来时主密码与明文条目也不能一直留在内存）。挂在根上下文的 effect 上，卸载时一起停 */
root.effect(() => {
  const idleTimer = setInterval(() => { if (idleExpired(open)) void serial(async () => { if (idleExpired(open)) { const cur = open; open = null; await retire(cur); } }); }, Math.max(1000, Math.min(30_000, idleMs() / 4 || 30_000)));
  idleTimer.unref();
  return () => { clearInterval(idleTimer); };
}, 'vault.idle-lock');

/** 取已解锁的库；闲置超时先上锁；文件被外部改过就重开。touch=false：取验证码这类被动轮询不算活动 */
function unlocked(touch = true): Promise<Open> {
  return serial(async () => {
    if (idleExpired(open)) { const cur = open; open = null; await retire(cur); }
    if (!open) {
      const envPw = serverPassword();
      if (!envPw) throw new VaultHttpError(423, '凭据库已锁定，请先输入主密码解锁', 'vault_locked');
      if (!(await fileSig(vaultPath()))) assertNewMaster(envPw, serverPasswordSource() === 'file' ? 'DSH_VAULT_PASSWORD_FILE 里的主密码' : 'DSH_VAULT_PASSWORD ');
      open = await doOpen(envPw, true);
    }
    const sig = await fileSig(vaultPath());
    if (sig && (sig.mtimeMs !== open.mtimeMs || sig.size !== open.size)) {
      const cur = open;
      await retire(cur);
      open = await doOpen(cur.password, cur.fromEnv);
    }
    if (touch) open.lastUsed = Date.now();
    return open;
  });
}

/** 写完把签名同步成自己写出的那份，避免下次请求把自己的写当成外部改动而白重开一次 */
async function afterWrite(o: Open): Promise<void> {
  const sig = await fileSig(vaultPath());
  if (sig) { o.mtimeMs = sig.mtimeMs; o.size = sig.size; }
}

/** 摘要出口：上游摘要会带自定义字段的值（用户可能把 PIN/恢复码放在里面），这里只给键名 */
function summaryOut<T extends VaultEntrySummary>(r: T): Omit<T, 'fields'> & { fieldKeys?: string[] } {
  const { fields, ...rest } = r;
  return fields && Object.keys(fields).length ? { ...rest, fieldKeys: Object.keys(fields) } : rest;
}

const clampInt = (v: unknown, lo: number, hi: number, dflt: number) => {
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) && n > 0 ? Math.min(hi, Math.max(lo, n)) : dflt;
};
const totpAudited = new Map<string, number>();

/** 列表行：与上游 search 摘要同口径，再补回收站时间；不含任何密钥 */
function trashRow(e: VaultEntry) {
  return { id: e.id, title: e.title, kind: e.kind, username: e.username, email: e.email, host: e.host, url: e.url, tags: e.tags, deletedAt: e.deletedAt, updatedAt: e.updatedAt };
}

/** 完整条目出口：附件只给文件名与大小、Cookie 只给数量、历史密码只给条数——这些大块/旧值走 DSH 工具取 */
function entryOut(e: VaultEntry) {
  const { attachments, cookies, passwordHistory, ...rest } = e;
  return {
    ...rest,
    attachments: attachments ? Object.entries(attachments).map(([name, a]) => ({ name, size: (a as { size?: number }).size ?? null })) : undefined,
    cookieCount: Array.isArray(cookies) ? cookies.length : undefined,
    passwordHistoryCount: passwordHistory?.length ?? 0,
  };
}

function pickPatch(body: unknown, creating: boolean): VaultEntryPatch {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new VaultHttpError(400, '请求体须为 JSON 对象');
  const src = body as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of EDITABLE) if (k in src) out[k] = src[k];
  const unknownKeys = Object.keys(src).filter((k) => !(EDITABLE as readonly string[]).includes(k));
  if (unknownKeys.length) throw new VaultHttpError(400, `不支持的字段：${unknownKeys.join(', ')}`);
  if (creating && (typeof out.title !== 'string' || !out.title.trim())) throw new VaultHttpError(400, 'title 必填');
  if (out.kind !== undefined && out.kind !== '' && !(KINDS as readonly string[]).includes(String(out.kind))) throw new VaultHttpError(400, `kind 只能是 ${KINDS.join('/')}`);
  if (typeof out.otpSecret === 'string' && out.otpSecret.trim()) {
    // 上游 parseTotpSecret 不校验裸 Base32，totp() 会真解码一次
    try { totp(out.otpSecret); } catch { throw new VaultHttpError(400, 'otpSecret 不是有效的 Base32 或 otpauth:// URI'); }
  }
  return out as VaultEntryPatch;
}

function totpPeriod(secret: string): number {
  try { return parseTotpSecret(secret).periodSeconds || 30; } catch { return 30; }
}

/**
 * 服务端内部读一条应用凭证（登录插件取飞书应用的标识和密钥用），不经 HTTP，不交给浏览器。
 *   · 按标题精确匹配一个没被删除的条目；同名有多条就不取（说不清是哪一条）。
 *   · 标识取 username，密钥取 password、secret、apiKey 里第一个非空的；自定义字段（只收字符串值）一并交出（飞书事件的 Encrypt Key 等）。
 *   · 库锁着、又没配服务端主密码（DSH_VAULT_PASSWORD_FILE / DSH_VAULT_PASSWORD），或者任何别的错：返回 null，调用方按不可用处理。
 *   · 读一次记一条 read 审计（和页面上读完整条目同一种）。
 */
export async function vaultCredential(title: string): Promise<{ id: string; secret: string; fields: Record<string, string> } | null> {
  try {
    const o = await unlocked(false);
    const hits = o.store.list().filter((e) => e.title === title && !e.deletedAt);
    if (hits.length !== 1) return null;
    const e = hits[0];
    const id = typeof e.username === 'string' ? e.username.trim() : '';
    const secret = [e.password, e.secret, e.apiKey].find((v) => typeof v === 'string' && v.length > 0) ?? '';
    if (!id || !secret) return null;
    o.store.audit('read', e.id, e.title);
    const fields: Record<string, string> = {};
    for (const [k, v] of Object.entries((e as { fields?: Record<string, unknown> }).fields ?? {})) if (typeof v === 'string') fields[k] = v;
    return { id, secret, fields };
  } catch {
    return null;
  }
}

/** 有没有这样一条服务凭据（标题唯一、账号名和附带字段对得上、有密文）：有就给出附带的字段，不交出密钥，不记读取审计 */
export async function vaultCredentialFields(title: string, id: string, expected: Record<string, string>): Promise<Record<string, unknown> | null> {
  try {
    const o = await unlocked(false);
    const hits = o.store.list().filter((e) => e.title === title && !e.deletedAt);
    if (hits.length !== 1) return null;
    const e = hits[0] as { username?: unknown; password?: unknown; secret?: unknown; apiKey?: unknown; fields?: Record<string, unknown> };
    return (typeof e.username === 'string' ? e.username.trim() : '') === id
      && [e.password, e.secret, e.apiKey].some((v) => typeof v === 'string' && v.length > 0)
      && Object.entries(expected).every(([k, v]) => e.fields?.[k] === v) ? { ...e.fields } : null;
  } catch {
    return null;
  }
}
export const vaultHasCredential = async (...asked: Parameters<typeof vaultCredentialFields>): Promise<boolean> => await vaultCredentialFields(...asked) !== null;

/** Service-side credential access uses the same serialized vault writes as its admin routes. */
export async function vaultAvailable(): Promise<boolean> {
  try { await unlocked(false); return true; } catch { return false; }
}

export function putVaultCredential(title: string, id: string, secret: string, fields: Record<string, string>): Promise<void> {
  return serial(async () => {
    const o = await unlocked();
    const hits = o.store.list().filter(entry => entry.title === title && !entry.deletedAt);
    if (hits.length > 1) throw new Error('duplicate service credential');
    const patch = { title, kind: 'secret' as const, username: id, password: '', secret, apiKey: '', fields };
    if (hits.length) {
      if (!await o.store.update(hits[0].id, patch)) throw new Error('service credential no longer exists');
    } else {
      await o.store.add(patch);
    }
    await afterWrite(o);
  });
}

/**
 * 17 条路由经 HTTP 服务注册，每条报动作（域 vault）。除状态接口外都声明面门：服务端持有主密码、请求又不是从控制面或凭据库专用域名来的，
 * 由这里的 controlOnly 回 403 vault_control_only——那是面的规则，不是「谁能做什么」（判定比对记「被面门拦下」，切换时不抢先）。
 * handler() 只造处理函数（口令门、面门、串行、错误出口），注册在下面逐条写，动作紧跟路径。
 */
export function mountVault(app: HttpService, guard: Guard, serverPasswordSurface: (req: express.Request) => boolean = () => true, dedicatedHost = ''): void {
  const controlOnly = (req: express.Request) => serverPasswordSource() !== '' && !serverPasswordSurface(req);
  const GATE = { why: '服务端持有主密码时，凭据库只在控制面或凭据库专用域名开放（主域名承载外站与流程正文）', when: controlOnly };
  const handler = (method: 'get' | 'post' | 'put' | 'delete', path: string, fn: (req: express.Request, res: express.Response) => Promise<unknown>): express.RequestHandler =>
    (req, res, next) => {
      res.setHeader('Cache-Control', 'no-store');
      if (!guard(req, res)) return;
      if (path !== '/api/vault/status' && controlOnly(req)) {
        res.status(403).json({ error: '服务端持有主密码时，凭据库只在凭据库专用域名开放（主域名承载 /go/ 外站与 SOP 正文等同源内容）', code: 'vault_control_only' });
        return;
      }
      serial(async () => {
        try { return await fn(req, res); }
        catch (e) {
          // Invalidate failed in-memory writes before releasing the queue to another read/write.
          if (method !== 'get' && open && !(e instanceof VaultHttpError)) open.mtimeMs = -1;
          throw e;
        }
      }).then((body) => { if (!res.headersSent) res.json(body); }).catch((e: unknown) => {
        if (e instanceof VaultHttpError) return res.status(e.status).json({ error: e.message, ...(e.code ? { code: e.code } : {}), ...e.extra });
        const msg = String((e as Error)?.message ?? e);
        if (/timed out waiting for the writer lock/.test(msg)) {
          return res.status(503).json({ error: `库文件正被其他进程写入（${vaultPath()}.lock），请稍后重试；若确认没有进程在写，可手动删除该锁文件`, code: 'vault_busy' });
        }
        // 上游 validatePatchTypes / title 校验抛的是普通 Error：按 400 回，不当 500
        if (/^vault[:\s]/i.test(msg)) return res.status(400).json({ error: msg });
        next(e);
      });
    };

  app.get('/api/vault/status', { action: 'vault.status', kind: 'admin' }, handler('get', '/api/vault/status', async (req) => {
    if (controlOnly(req)) return { upstream: VAULT_UPSTREAM, control_only: true, password_source: serverPasswordSource(), host: dedicatedHost || null };
    const path = vaultPath();
    const sig = await fileSig(path);
    const idle = idleMs();
    if (idleExpired(open)) await lockNow();
    return {
      upstream: VAULT_UPSTREAM,
      path,
      shared_with_dsh: path === defaultVaultPath('default'),
      exists: sig !== null,
      unlocked: open !== null,
      env_password: serverPasswordSource() !== '',
      password_source: serverPasswordSource(),
      idle_lock_minutes: idle / 60_000,
      count: open ? open.store.list().length : null,
      weak_master: open ? open.weak.length > 0 : null,
      weak_reasons: open?.weak ?? [],
      master_policy: { min_length: MASTER_POLICY.minLength, common_list: COMMON_PASSWORD_COUNT },
    };
  }));

  app.post('/api/vault/unlock', { action: 'vault.unlock', kind: 'admin', statusNotVerdict: '主密码不对 401、尝试太多 429：是认主密码和限流的结果，不是授权的结论', surfaceGate: GATE }, handler('post', '/api/vault/unlock', async (req) => {
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!password) throw new VaultHttpError(400, '请输入主密码');
    return serial(async () => {
      if (Date.now() < blockedUntil) throw new VaultHttpError(429, `尝试过多，请 ${Math.ceil((blockedUntil - Date.now()) / 1000)} 秒后再试`);
      if (!(await fileSig(vaultPath()))) assertNewMaster(password, '主密码'); // 库还不存在 = 这次是新建
      let next: Open;
      try {
        next = await doOpen(password, false);
      } catch (e) {
        if (/incorrect/.test(String((e as Error).message))) {
          failures++;
          if (failures >= 5) { blockedUntil = Date.now() + 30_000; failures = 0; }
          throw new VaultHttpError(401, '主密码不正确', 'vault_bad_password'); // 已解锁的会话不受影响
        }
        throw e;
      }
      failures = 0;
      const cur = open;
      open = next;
      await retire(cur);
      return { unlocked: true, count: next.store.list().length, weak_master: next.weak.length > 0, weak_reasons: next.weak };
    });
  }));

  app.post('/api/vault/lock', { action: 'vault.lock', kind: 'admin', surfaceGate: GATE }, handler('post', '/api/vault/lock', async () => { await lockNow(); return { unlocked: false }; }));

  app.get('/api/vault/entries', { action: 'vault.list', kind: 'admin', surfaceGate: GATE }, handler('get', '/api/vault/entries', async (req) => {
    const o = await unlocked();
    const q = String(req.query.q ?? '');
    const kind = String(req.query.kind ?? '');
    const tag = String(req.query.tag ?? '');
    let rows = o.store.search(q, 10_000);
    if (kind) rows = rows.filter((r) => (r.kind ?? 'login') === kind);
    if (tag) rows = rows.filter((r) => r.tags?.includes(tag));
    const stats = o.store.stats();
    return { entries: rows.map(summaryOut), stats: { total: stats.total, byKind: stats.byKind, byTag: stats.byTag, withTotp: stats.withTotp, trashCount: stats.trashCount, favoriteCount: stats.favoriteCount, expired: stats.expired } };
  }));

  app.get('/api/vault/entries/:id', { action: 'vault.read', kind: 'admin', surfaceGate: GATE }, handler('get', '/api/vault/entries/:id', async (req) => {
    const o = await unlocked();
    const e = o.store.get(req.params.id);
    if (!e) throw new VaultHttpError(404, '条目不存在');
    o.store.audit('read', e.id, e.title);
    return entryOut(e);
  }));

  app.post('/api/vault/entries', { action: 'vault.create', kind: 'admin', surfaceGate: GATE }, handler('post', '/api/vault/entries', async (req, res) => {
    const o = await unlocked();
    const e = await o.store.add(pickPatch(req.body, true) as VaultEntryPatch & { title: string });
    await afterWrite(o);
    res.status(201);
    return entryOut(e);
  }));

  app.put('/api/vault/entries/:id', { action: 'vault.update', kind: 'admin', surfaceGate: GATE }, handler('put', '/api/vault/entries/:id', async (req) => {
    const o = await unlocked();
    const e = await o.store.update(req.params.id, pickPatch(req.body, false));
    if (!e) throw new VaultHttpError(404, '条目不存在');
    await afterWrite(o);
    return entryOut(e);
  }));

  app.delete('/api/vault/entries/:id', { action: 'vault.delete', kind: 'admin', surfaceGate: GATE }, handler('delete', '/api/vault/entries/:id', async (req) => {
    const o = await unlocked();
    if (!(await o.store.delete(req.params.id))) throw new VaultHttpError(404, '条目不存在或已在回收站');
    await afterWrite(o);
    return { ok: true, trashed: true };
  }));

  app.get('/api/vault/trash', { action: 'vault.trash', kind: 'admin', surfaceGate: GATE }, handler('get', '/api/vault/trash', async () => {
    const o = await unlocked();
    return o.store.listTrash().map(trashRow).sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0));
  }));

  app.post('/api/vault/trash/:id/restore', { action: 'vault.restore', kind: 'admin', surfaceGate: GATE }, handler('post', '/api/vault/trash/:id/restore', async (req) => {
    const o = await unlocked();
    if (!(await o.store.restore(req.params.id))) throw new VaultHttpError(404, '回收站里没有这个条目');
    await afterWrite(o);
    return { ok: true };
  }));

  /** 永久删除只对回收站里的条目开放（先软删、再清除，两步才能真删） */
  app.delete('/api/vault/trash/:id', { action: 'vault.purge', kind: 'admin', surfaceGate: GATE }, handler('delete', '/api/vault/trash/:id', async (req) => {
    const o = await unlocked();
    const e = o.store.getIncludingTrash(req.params.id);
    if (!e || e.deletedAt === undefined) throw new VaultHttpError(404, '回收站里没有这个条目');
    await o.store.purge(e.id);
    await afterWrite(o);
    return { ok: true, purged: true };
  }));

  app.get('/api/vault/entries/:id/totp', { action: 'vault.totp', kind: 'admin', surfaceGate: GATE }, handler('get', '/api/vault/entries/:id/totp', async (req) => {
    const o = await unlocked(false);
    const e = o.store.get(req.params.id);
    if (!e?.otpSecret) throw new VaultHttpError(404, '该条目没有 TOTP 密钥');
    // 详情抽屉每 30 秒自动刷新一次：同一条目 10 分钟内只记一次，免得挤掉审计里的真实事件（上限 600 条）
    if (Date.now() - (totpAudited.get(e.id) ?? 0) > 600_000) { totpAudited.set(e.id, Date.now()); o.store.audit('totp', e.id, e.title); }
    const period = totpPeriod(e.otpSecret);
    const now = Date.now();
    return { code: totp(e.otpSecret, now), period, remaining: period - (Math.floor(now / 1000) % period) };
  }));

  /** 生成与评估不碰库：不需解锁（仍要口令） */
  app.post('/api/vault/generate', { action: 'vault.generate', kind: 'admin', surfaceGate: GATE }, handler('post', '/api/vault/generate', async (req) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const password = b.passphrase
      ? generatePassphrase({ words: clampInt(b.words, 2, 12, 4), separator: typeof b.separator === 'string' && b.separator ? b.separator.slice(0, 3) : undefined })
      : generatePassword({
          length: clampInt(b.length, 8, 128, 20),
          symbols: b.symbols === undefined ? undefined : Boolean(b.symbols),
          digits: b.digits === undefined ? undefined : Boolean(b.digits),
          excludeAmbiguous: b.excludeAmbiguous === undefined ? undefined : Boolean(b.excludeAmbiguous),
        });
    return { password, strength: estimateStrength(password) };
  }));

  app.post('/api/vault/strength', { action: 'vault.strength', kind: 'admin', surfaceGate: GATE }, handler('post', '/api/vault/strength', async (req) => {
    const password = typeof req.body?.password === 'string' ? req.body.password.slice(0, 1024) : '';
    return estimateStrength(password);
  }));

  /** 新建库页面的实时校验：和 unlock 用同一个门槛 */
  app.post('/api/vault/master-check', { action: 'vault.master-check', kind: 'admin', surfaceGate: GATE }, handler('post', '/api/vault/master-check', async (req) => {
    const password = typeof req.body?.password === 'string' ? req.body.password.slice(0, 1024) : '';
    const c = checkMasterPassword(password);
    return { ok: c.ok, reasons: c.reasons, strength: c.strength };
  }));

  /** 健康报告：上游 health().reused 带着被复用的明文值——这里去掉，只回哪些条目在复用 */
  app.get('/api/vault/health', { action: 'vault.health', kind: 'admin', surfaceGate: GATE }, handler('get', '/api/vault/health', async () => {
    const o = await unlocked();
    const h = o.store.health();
    return {
      ...h,
      weak: h.weak.map(summaryOut), no2fa: h.no2fa.map(summaryOut), httpSites: h.httpSites.map(summaryOut),
      reused: h.reused.map((r) => ({ count: r.entries.length, entries: r.entries.map(summaryOut) })),
      rotation: o.store.rotationReport().map(summaryOut),
    };
  }));

  app.get('/api/vault/history', { action: 'vault.history', kind: 'admin', surfaceGate: GATE }, handler('get', '/api/vault/history', async () => {
    const o = await unlocked();
    return o.store.getHistory().slice(0, 200); // 上游已是新→旧
  }));
}
