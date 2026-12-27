#!/usr/bin/env node
/**
 * 身份接缝的变异测试：「先红后绿」里的红。
 *
 * 把 server/src 和 scripts 抄一份，每次只改坏一处（一种真实会犯的错），然后在那份副本上跑契约单测、主体服务单测和对抗组：
 * 必须变红。一处都不改的副本必须是绿的。有哪个改坏了还全绿，就说明对抗组守不住那一处，本脚本失败。
 *
 * 副本只抄 server/src 和 scripts，其余（依赖、前端产物、设计文件）用符号链接指回本仓库；跑完删掉。
 *
 *   node scripts/identity-seam-mutation.mjs             全部变体，两个一起跑（按耗时权重从重到轻排程）
 *   node scripts/identity-seam-mutation.mjs --jobs 1    一个一个跑
 *   node scripts/identity-seam-mutation.mjs --only a,b  只跑点名的变体（调试用）
 *   node scripts/identity-seam-mutation.mjs --select-from <文件>  按改动路径选（#1532）：文件采用 git diff --name-only -z 格式；
 *                            分不出类、碰共享层、读不到 → 全量。CI 只在 pull_request 事件下传，main 每次全量
 *   node scripts/identity-seam-mutation.mjs --shard k/N [--skip-baseline]  确定性均衡分片（#1532）：精确划分全量变体不重不漏；
 *                            --skip-baseline 仅允许在 k > 1 时使用（由 1 号分片承担基线验证）
 *   node scripts/identity-seam-mutation.mjs --list      只列出变体
 *   node scripts/identity-seam-mutation.mjs --check     只核每个变体要找的那一句还在不在，不跑（一秒内；改了那些文件先跑它）
 *
 * 跑哪些（#1532 裁定）：PR 按路径选、main 全量。判定强度不变——被选中的每个变体照旧必须变红。
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnTestTree, killTestTreeSync, testTreeResult } from './lib/test-process-tree.mjs';
import { readChangedFiles, selectMutantsForChanges } from './lib/identity-mutation-scope.mjs';
import { assignShard, estimateBaselineHeadroom, orderMutantsByWeight, orderSuitesByWeight, parseShardSpec } from './lib/identity-mutation-shard.mjs';

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log('Usage: node scripts/identity-seam-mutation.mjs [--jobs 1|2] [--only id[,id]] [--select-from <changed-files>] [--shard k/N [--skip-baseline]] [--list] [--check]\n--select-from <file>  Pick mutants by changed paths (#1532): PR selects by path, main runs all.\n                     Unclassifiable, shared-layer or unreadable input runs ALL mutants.\n--shard k/N          Run balanced shard k of N (1 <= k <= N); shards partition selected mutants with zero drops.\n--skip-baseline      Skip unchanged-copy baseline (only valid with --shard k/N where k > 1).\n--help, -h  Show usage only; never create copies or run suites.');
  process.exit(0);
}
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const OUT = join(ROOT, 'tmp', `identity-mutation-${process.pid}`);
const jobsArg = process.argv.indexOf('--jobs');
// 并行跑的套数：每一套自己还要起好几个隔离实例，CI 机器上开满核数会让实例的启动自检超时（拒绝启动，按没跑成算）。上限 2
const JOBS = Math.min(2, Math.max(1, Number(jobsArg >= 0 ? process.argv[jobsArg + 1] : 2) || 2));

const CONTRACT = 'identity-contract-test.mjs', SMOKE = 'identity-seam-smoke.mjs', SERVICE = 'principal-service-test.mjs', FOLD = 'principal-fold-test.mjs', FEISHU = 'feishu-login-smoke.mjs', OFFBOARD = 'feishu-offboard-smoke.mjs', GRANTS = 'grants-smoke.mjs', JUDGE = 'judgment-compare-smoke.mjs', ZERO = 'judgment-compare-zero-test.mjs', SWEEP = 'judgment-compare-sweep-test.mjs', PRESETS = 'role-presets-test.mjs', CUSTOM = 'custom-roles-smoke.mjs';
const IDENTITY = 'server/src/identity.ts';
const SESSIONS_SVC = 'server/src/services/login-session.ts', FLOWS = 'server/src/routes/login-flows.ts', EVENTS = 'server/src/routes/login-events.ts', GRANT_SVC = 'server/src/services/grant.ts', GRANT_ROUTES = 'server/src/routes/grants.ts', ROLES = 'server/src/roles.ts', COMPARE = 'server/src/judgment-compare.ts', BUILTINS_FILE = 'server/src/judgment-builtins.ts', JUDGE_FILE = 'server/src/judgment.ts', GRANT_SVC2 = 'server/src/services/grant.ts', FEISHU_PLUGIN = 'server/src/login-providers/feishu/index.ts';
const PRINCIPAL = 'server/src/services/principal.ts', ROUTES = 'server/src/routes/principals.ts', DB = 'server/src/db.ts', GATE = 'server/src/login-gate.ts', GATE_ROUTES = 'server/src/routes/login-gate.ts'; // 登录门的四条路由搬进了 routes/（阶段三）

const INDEX = 'server/src/index.ts';
const REQUEST_PERSON = 'server/src/request-person.ts', LOCAL = 'local-accounts-test.mjs';
const SYSADMIN = 'system-admin-boundary-test.mjs', ADMIN_TIER = 'server/src/admin-tier.ts', ADMIN_TOKEN_ROUTES = 'server/src/routes/admin-token.ts', MCP_ROUTES = 'server/src/routes/mcp.ts';
const LOCAL_SVC = 'server/src/services/local-account.ts', LOCAL_ROUTES = 'server/src/routes/local-accounts.ts';
const PRELOAD = 'scripts/identity-fake-preload.mjs', FAKE = 'scripts/identity-fake-provider.mjs';

/** 变体：file 里的 find 恰好出现一次，换成 replace。suites 里的每一套都必须变红。 */
const MUTANTS = [
  { id: 'indexed-session-stale-say', what: '索引会话发送前不核对当前的发话权限', file: 'server/src/services/node-sessions.ts', suites: ['node-sessions-test.mjs'],
    find: "if (!row || !(row.can as string[]).includes('say'))", replace: 'if (!row)' },
  { id: 'indexed-session-duplicate', what: '多台上报同号索引会话时发到第一台', file: 'server/src/services/node-sessions.ts', suites: ['node-sessions-test.mjs'],
    find: 'matches.length === 1 && listed.truncated !== true', replace: 'matches.length > 0 && listed.truncated !== true' },
  // —— 接缝本身：身份服务对提供方的回答收得不严 ——
  // （admin-flag-default-true 已删：提供方回答里的管理员标记不再参与认定，elevated() 一律按授予重算，写法改不改都一样；由 core-trusts-provider-admin 守）
  { id: 'subject-not-checked', what: '不核对主体和登录名是否一致（冒名）', file: IDENTITY, suites: [CONTRACT, SMOKE],
    find: '      if (sub !== `user:${login}`) return unrecognized();\n', replace: '' },
  { id: 'login-shape-not-checked', what: '不校登录名的形状', file: IDENTITY, suites: [CONTRACT, SMOKE],
    find: '      if (!loginOk(login)) return unrecognized();\n', replace: '' },
  { id: 'uid-type-not-checked', what: '不校 uid 是不是数', file: IDENTITY, suites: [CONTRACT, SMOKE],
    find: "      if (typeof uid !== 'number') return unrecognized();\n", replace: '' },
  { id: 'name-type-not-checked', what: '不校显示名的类型', file: IDENTITY, suites: [CONTRACT, SMOKE],
    find: "      if (name !== null && typeof name !== 'string') return unrecognized();\n", replace: '' },
  { id: 'missing-viewer-filled-in', what: '回答里没有查看者就补一个', file: IDENTITY, suites: [CONTRACT, SMOKE],
    find: 'const v = a.viewer;', replace: "const v = a.viewer ?? { login: 'anonymous', uid: 0, sub: 'user:anonymous', name: null, admin: false };" },
  { id: 'refusal-turned-into-guest', what: '提供方说认不出，服务却放一个访客进来', file: IDENTITY, suites: [CONTRACT, SMOKE],
    find: "return { ok: false, http, error, ...(typeof cause === 'string' && CAUSES.includes(cause) ? { cause: cause as SourceCause } : {}) };", replace: "return { ok: true, viewer: { login: 'guest', uid: 0, sub: 'user:guest', name: null, admin: false } };" },
  { id: 'refusal-status-floor-removed', what: '拒绝应答的状态码不设下限（说 200 也照传）', file: IDENTITY, suites: [CONTRACT, SMOKE],
    find: 'http < 400 || ', replace: '' },
  { id: 'refusal-without-reason-accepted', what: '拒绝应答没有说法也照传', file: IDENTITY, suites: [CONTRACT],
    find: "      if (typeof error !== 'string') return unrecognized();\n", replace: '' },
  { id: 'answer-accessor-not-guarded', what: '读回答时抛的错不接住', file: IDENTITY, suites: [CONTRACT, SMOKE],
    find: '  } catch { /* 读回答的时候抛错：按认不出 */ }', replace: '  } catch (e) { throw e; }' },
  { id: 'provider-error-not-caught', what: '提供方抛错不接住', file: IDENTITY, suites: [CONTRACT, SMOKE],
    find: 'try { answer = await within(Promise.resolve(provider.resolveViewer(cookieHeader, source)), this.deadlineMs); } catch (e) {',
    replace: 'answer = await within(Promise.resolve(provider.resolveViewer(cookieHeader, source)), this.deadlineMs); if (Date.now() < 0) { const e: unknown = null;' },
  { id: 'deadline-removed', what: '认人不设期限（提供方不回答就一直等）', file: IDENTITY, suites: [CONTRACT],
    find: 'await within(Promise.resolve(provider.resolveViewer(cookieHeader, source)), this.deadlineMs)', replace: 'await Promise.resolve(provider.resolveViewer(cookieHeader, source))' },
  { id: 'provider-deadline-ignored', what: '不理会提供方自报的期限', file: IDENTITY, suites: [CONTRACT],
    find: 'this.deadlineMs = deadline ?? DEFAULT_DEADLINE_MS;', replace: 'this.deadlineMs = DEFAULT_DEADLINE_MS;' },
  { id: 'no-provider-recognizes-someone', what: '没装提供方也认出一个人', file: IDENTITY, suites: [CONTRACT],
    find: 'if (!provider) return { provider: null, result: { ok: false, http: 503, error: NO_PROVIDER } };',
    replace: "if (!provider) return { provider: { name: 'none' } as LoginProvider, result: { ok: true, viewer: { login: 'nobody', uid: 0, sub: 'user:nobody', name: null, admin: false } } };" },
  { id: 'identity-accessor-unguarded', what: '身份服务不在时 identity() 交出 undefined', file: IDENTITY, suites: [CONTRACT],
    find: "  if (!service) throw new Error('身份服务没有装上');\n", replace: '' },
  // —— 核心的入口：绕开身份服务，或者拿到结果之后判错 ——
  { id: 'core-bypasses-service', what: '待办读权绕开身份服务，直接调实现', file: 'server/src/tasks-read-access.ts', suites: [SMOKE],
    find: 'const who = await identity().resolveViewer(cookie);', replace: "const who = await (await import('./login-providers/odoo/odoo-viewer.ts')).resolveOdooViewer(cookie);" },
  { id: 'any-viewer-is-admin', what: '管理员认定：认得出人就当管理员', file: INDEX, suites: [SMOKE],
    find: 'return who.viewer.systemAdmin === true ? `grant-system:${who.viewer.sub}` : null;', replace: 'return who.viewer.login;' },
  { id: 'gate-admits-unrecognized', what: '登录门：认不出也放进来', file: INDEX, suites: [SMOKE],
    find: "    if (!who.ok) return who.held ? { held: true as const } : sourceDown(who) ? { down: true as const } : null;", replace: "    if (!who.ok) return { login: 'guest', admin: false };" },
  // —— 上线当天「我进不去了」：登录成功、卡在主体那一步的人给等待页，对不上主体的进待对接清单 ——
  { id: 'held-sent-to-login', what: '登录门：登录成功、卡在主体那一步的人照旧跳回登录页', file: GATE, suites: [SMOKE],
    find: "      if (held.has(req) && wantsPage(req) && !p.startsWith('/api/')) return holdPage(res);\n", replace: '' },
  { id: 'held-gets-identity', what: '登录门：卡住的人被当成有身份放进去', file: GATE, suites: [SMOKE],
    find: "      if (who && 'held' in who) held.add(req);\n      else if (who && 'down' in who)", replace: "      if (who && 'held' in who) id = { via: 'odoo', login: 'held', admin: false };\n      else if (who && 'down' in who)" },
  { id: 'held-page-tells-disabled', what: '等待页按停用和没对到分开说（透露这个人被停用了）', file: IDENTITY, suites: [SMOKE],
    find: "          if (reason === 'disabled') return { ok: false, http: 403, error: DISABLED, held: true };", replace: "          if (reason === 'disabled') return { ok: false, http: 403, error: DISABLED };" },
  { id: 'held-unauthenticated', what: '没通过提供方认证的（门户账号）也给等待页', file: IDENTITY, suites: [SMOKE],
    find: "    if (!result.ok) return { ...result }; // 副本", replace: "    if (!result.ok) return result.http === 403 ? { ...result, held: true } : { ...result }; // 副本" },
  { id: 'pending-only-from-flows', what: '只有登录方式的回调记待对接，现有登录对不上主体的进不了清单', file: PRINCIPAL, suites: [SMOKE],
    find: "    if (out.ok === false && out.reason === 'unbound') {\n", replace: "    if (false) {\n" },
  { id: 'pending-takes-disabled', what: '停用的也进待对接清单', file: PRINCIPAL, suites: [SMOKE],
    find: "    if (out.ok === false && out.reason === 'unbound') {\n", replace: "    if (out.ok === false) {\n" },
  { id: 'pending-seat-reason-dropped', what: '绑在席位上的账号进清单时不单列原因（管理员以为点对接就行）', file: PRINCIPAL, suites: [SERVICE],
    find: "held && held.kind !== 'person' ? 'bound-to-non-person' : 'unbound'", replace: "'unbound'" },
  { id: 'pending-email-overwritten', what: '待对接清单再来时拿空邮箱盖掉原来的', file: PRINCIPAL, suites: [SERVICE],
    find: "        email = CASE WHEN excluded.email <> '' THEN excluded.email ELSE principal_pending.email END,\n", replace: "        email = excluded.email,\n" },
  { id: 'gate-falls-back-to-guest', what: '登录门：认人的结果是空的就补一个访客', file: GATE, suites: [SMOKE],
    find: 'try { return await deps.viewer(cookie); } catch { return null; }',
    replace: "try { return (await deps.viewer(cookie)) ?? { login: 'guest', admin: false }; } catch { return null; }" },
  // Odoo 下线（2026-11-17）：管理员只认授予，身份来源自己说「是管理员」一律不算
  { id: 'core-trusts-provider-admin', what: '核心认身份来源自己说的管理员标记（不看授予）', file: IDENTITY, suites: [CONTRACT],
    find: "    const { adminBy: _by, systemAdmin: _sys, ...base } = viewer;\n    let held", replace: "    const { adminBy: _by, systemAdmin: _sys, ...base } = viewer;\n    if (viewer.admin === true) return { ...base, admin: true };\n    let held" },
  // （admin-mark-trusts-provider 已删：核心给出的 admin 为真时一定是授予来的（adminBy=grant），这一处的判断是多加的一道，变体打不到；由 core-trusts-provider-admin 守）
  // 门户：浏览器带来的 session_id 对任何上游都剥掉（HTTP 门户、WebSocket 门户各一处）
  { id: 'portal-forwards-session-id', what: '门户 HTTP：session_id 照转给上游', file: 'server/src/portal.ts', suites: ['portal-odoo-session-smoke.mjs'],
    find: '      stripSessionIdCookie(req.headers);\n', replace: '' },
  { id: 'portal-ws-forwards-session-id', what: '门户 WebSocket：session_id 照转给上游', file: INDEX, suites: ['portal-odoo-session-smoke.mjs'],
    find: '  stripSessionIdCookie(req.headers); // 同 HTTP 门户', replace: '  // 同 HTTP 门户' },
  { id: 'retired-env-silent', what: '旧的 Odoo 环境变量还设着，启动时不告警', file: 'server/src/retired-env.ts', suites: ['portal-odoo-session-smoke.mjs'],
    find: '  for (const name of set) console.warn(', replace: '  for (const name of []) console.warn(' },
  // 业务数据里的旧 odoo:<登录名>（D1～D3）：新写入只收 user:；旧的按主体名下保留的历史 Odoo 绑定对回，不问 Odoo
  { id: 'portal-accepts-new-odoo-entries', what: '门户名单：新写入照收 odoo:<登录名>', file: INDEX, suites: ['portal-access-test.mjs'],
    find: '  if (fresh.length) bad(`access_logins 不再收', replace: '  if (false) bad(`access_logins 不再收' },
  { id: 'portal-legacy-odoo-any-viewer', what: '门户名单：旧的 odoo: 项谁来都算对上（不看名下的历史绑定）', file: 'server/src/portal-access.ts', suites: ['portal-access-test.mjs'],
    find: "(e.startsWith('user:') ? me !== '' && e === me : bound.includes(e))", replace: "(e.startsWith('user:') ? me !== '' && e === me : true)" },
  { id: 'portal-user-entry-by-login', what: '门户名单：user: 项拿登录名对（不认主体标识）', file: 'server/src/portal-access.ts', suites: ['portal-access-test.mjs'],
    find: "const me = viewer.principal ? normalizeLogin(viewer.principal) : '';", replace: "const me = normalizeLogin(viewer.login);" },
  { id: 'const-author-ignores-odoo-binding', what: '常量作者：旧作者 odoo:<登录名> 谁都对不上（名下有历史绑定也不算）', file: 'server/src/workbench-vars.ts', suites: ['workbench-const-owner-smoke.mjs'],
    find: "  if (!owner.startsWith('odoo:') || !actor.startsWith('user:')) return false;", replace: '  return false;' },
  { id: 'const-author-odoo-any-user', what: '常量作者：旧作者 odoo:<登录名> 任何站内登录的人都算', file: 'server/src/workbench-vars.ts', suites: ['workbench-const-owner-smoke.mjs'],
    find: ".externalIdsOf(actor, 'odoo').some((x) => x.toLowerCase() === login)", replace: ".externalIdsOf(actor, 'odoo').length >= 0" },
  { id: 'const-author-any-odoo-binding', what: '常量作者：旧作者 odoo:<登录名>，名下有任意一条 Odoo 绑定就算', file: 'server/src/workbench-vars.ts', suites: ['workbench-const-owner-smoke.mjs'],
    find: ".externalIdsOf(actor, 'odoo').some((x) => x.toLowerCase() === login)", replace: ".externalIdsOf(actor, 'odoo').length > 0" },
  { id: 'retired-provider-bindable', what: '历史 Odoo 身份只读：已下线的来源照收新绑定', file: 'server/src/services/principal.ts', suites: ['workbench-const-owner-smoke.mjs', 'portal-access-test.mjs'],
    find: "export const RETIRED_PROVIDERS: ReadonlySet<string> = new Set(['odoo']);", replace: 'export const RETIRED_PROVIDERS: ReadonlySet<string> = new Set([]);' },
  { id: 'viewer-anonymous-503', what: '登录探测：没有身份来源时没登录的人回 503（不是 401）', file: 'server/src/identity.ts', suites: ['local-accounts-test.mjs'],
    find: '    if (this.flows().length > 0 && (who.http === 401', replace: '    if (false && (who.http === 401' },
  { id: 'caller-anonymous-503', what: '交给扩展和 whoami 的认人：有登录方式、没登录时仍回 503「未配置身份来源」（不是 401）', file: 'server/src/identity.ts', suites: ['local-accounts-test.mjs'],
    find: '      return who.error === NO_PROVIDER ? { ok: false, http: 401, error: NOT_SIGNED_IN } : who;', replace: '      return who;' },
  { id: 'const-owner-accepts-odoo', what: '常量作者：新写入的 owner 照收 odoo:', file: 'server/src/workbench-vars.ts', suites: ['workbench-const-owner-smoke.mjs'],
    find: 'const PERSONAL_RE = /^(mcp|user):[^\\s]{1,128}$/;', replace: 'const PERSONAL_RE = /^(mcp|user|odoo):[^\\s]{1,128}$/;' },
  { id: 'run-read-ignores-grant', what: 'run 私有读：认得出人就给，不看授权', file: 'server/src/sop-read-auth.ts', suites: [SMOKE],
    find: 'if (viewer.ok && runGrantActive(runId, viewer.viewer.sub)) return', replace: 'if (viewer.ok) return' },
  { id: 'run-read-keyed-by-login', what: 'run 私有读：拿登录名拼主体去查授权，不用目录给的主体标识', file: 'server/src/sop-read-auth.ts', suites: [SMOKE],
    find: 'runGrantActive(runId, viewer.viewer.sub)', replace: "runGrantActive(runId, 'user:' + viewer.viewer.login)" },
  { id: 'extension-viewer-unchecked', what: '交给扩展的认人：认不出也说认得出', file: INDEX, suites: [SMOKE],
    find: 'resolveViewer: (cookie) => identity().resolveCaller(cookie), loginUrl',
    replace: "resolveViewer: async (cookie) => { const r = await identity().resolveCaller(cookie); return r.ok ? r : { ok: true as const, viewer: { login: 'guest', uid: 0, sub: 'user:guest', name: null, admin: false } }; }, loginUrl" },
  { id: 'extension-admin-guard-open', what: '交给扩展的管理员门：谁都放', file: INDEX, suites: [SMOKE],
    find: 'adminGuard: async (req, res) => { await markAdmin(req); return adminGuard(req, res); },', replace: 'adminGuard: async () => true,' },
  // —— 主体目录这一步：提供方认出的人，对到主体上才算数 ——
  { id: 'principal-directory-skipped', what: '认出来的人不过主体目录就交出去', file: IDENTITY, suites: [CONTRACT, SMOKE],
    find: '    return this.admitted(provider.name, result.viewer);', replace: '    return result;' },
  { id: 'missing-directory-admits', what: '主体目录没装上也照样认人', file: IDENTITY, suites: [CONTRACT],
    find: 'if (!directory) return { ok: false, http: 503, error: NO_DIRECTORY };', replace: 'if (!directory) return { ok: true, viewer };' },
  { id: 'directory-error-admits', what: '主体目录抛错就放行', file: IDENTITY, suites: [CONTRACT],
    find: '    } catch { return { ok: false, http: 503, error: DIRECTORY_FAILED }; }', replace: '    } catch { return { ok: true, viewer }; }' },
  { id: 'disabled-principal-admitted', what: '主体停用了照样认', file: IDENTITY, suites: [CONTRACT, SMOKE],
    find: "if (reason === 'disabled') return { ok: false, http: 403, error: DISABLED, held: true };", replace: "if (reason === 'disabled') return { ok: true, viewer };" },
  { id: 'unbound-identity-admitted', what: '外部身份对不到主体也照样认', file: IDENTITY, suites: [CONTRACT, SMOKE],
    find: "if (reason === 'unbound') return { ok: false, http: 403, error: UNBOUND, held: true };", replace: "if (reason === 'unbound') return { ok: true, viewer };" },
  { id: 'directory-answer-unchecked', what: '目录给的主体标识不校形状', file: IDENTITY, suites: [CONTRACT],
    find: 'if (personIdOk(principal)) return', replace: 'if (principal) return' },
  { id: 'directory-garbage-admits', what: '目录的回答看不懂就放行', file: IDENTITY, suites: [CONTRACT],
    find: '    } catch { /* 读回答的时候抛错：按不可用 */ }\n    return { ok: false, http: 503, error: DIRECTORY_FAILED };', replace: '    } catch { /* 读回答的时候抛错：按不可用 */ }\n    return { ok: true, viewer };' },
  { id: 'subject-from-provider', what: '主体标识不用目录给的，用提供方自己写的', file: IDENTITY, suites: [CONTRACT],
    find: 'return { ok: true, viewer: this.elevated({ ...viewer, sub: principal }) };', replace: 'return { ok: true, viewer: this.elevated(viewer) };' },
  // —— 带缓存的认人：缓存的只能是提供方的回答 ——
  { id: 'cache-hit-skips-directory', what: '缓存命中时不问主体目录（停用要等缓存过期才生效）', file: IDENTITY, suites: [CONTRACT, SMOKE],
    find: '      const { provider, result } = await cachedRecognize(cookieHeader);\n      return this.settled(provider, result);', replace: '      const { result } = await cachedRecognize(cookieHeader);\n      return { ...result };' },
  { id: 'cache-keeps-directory-verdict', what: '把目录的结论也缓存了（恢复要等缓存过期才生效）', file: IDENTITY, suites: [CONTRACT, SMOKE],
    find: '      const r = await this.recognize(header, undefined, ctx);', replace: '      const r0 = await this.recognize(header, undefined, ctx); const r = { provider: r0.provider, result: this.settled(r0.provider, r0.result) };' },
  { id: 'cache-ignores-provider-swap', what: '换了提供方，旧提供方的回答还拿来用', file: IDENTITY, suites: [CONTRACT],
    find: 'hit.provider === this.provider && ', replace: '' },
  { id: 'cache-never-expires', what: '缓存不过期', file: IDENTITY, suites: [CONTRACT],
    find: 'Date.now() - hit.at < ttlMs', replace: 'true' },
  { id: 'cache-unbounded', what: '缓存没有容量上限', file: IDENTITY, suites: [CONTRACT],
    find: '        if (cache.size > max) cache.clear();\n', replace: '' },
  // —— 主体服务和两张表 ——
  { id: 'status-not-checked', what: '主体服务：不看主体停没停用', file: PRINCIPAL, suites: [SERVICE, SMOKE],
    find: "(b.kind !== 'person' ? { ok: false, reason: 'unbound' } : b.status === 'active' ? { ok: true, principal: b.id } : { ok: false, reason: 'disabled' })", replace: "(b.kind !== 'person' ? { ok: false, reason: 'unbound' } : { ok: true, principal: b.id })" },
  { id: 'non-person-can-log-in', what: '主体服务：绑在席位上的外部身份也能登录', file: PRINCIPAL, suites: [SERVICE],
    find: "b.kind !== 'person' ? { ok: false, reason: 'unbound' } : ", replace: '' },
  { id: 'squatted-id-claimed', what: '主体服务：标识被占着就把外部身份绑上去（外来账号顶替已有主体）', file: PRINCIPAL, suites: [SERVICE, SMOKE],
    find: "else if (db.prepare('SELECT 1 FROM principals WHERE id_key = ?').get(idKey)) out = { ok: false, reason: 'unbound' };",
    replace: "else if (db.prepare('SELECT 1 FROM principals WHERE id_key = ?').get(idKey)) { db.prepare('INSERT INTO principal_identities (provider, external_id, external_key, principal_id) VALUES (?, ?, ?, ?)').run(provider, externalId, externalKey, id); out = { ok: true, principal: id }; }" },
  { id: 'identity-lookup-ignores-provider', what: '主体服务：查外部身份不分提供方', file: PRINCIPAL, suites: [SERVICE],
    find: 'WHERE i.provider = ? AND i.external_id = ?', replace: 'WHERE ? IS NOT NULL AND i.external_id = ?' },
  { id: 'disable-is-a-no-op', what: '主体服务：停用其实没改状态', file: PRINCIPAL, suites: [SERVICE, SMOKE],
    find: '.run(status, text(by, 256), text(reason, 500), id, status).changes === 1;', replace: ".run('active', text(by, 256), text(reason, 500), id, status).changes === 1;" },
  { id: 'identity-shape-not-checked', what: '主体服务：不校外部身份的形状', file: PRINCIPAL, suites: [SERVICE],
    find: "    if (!providerOk(provider) || !externalIdOk(externalId)) throw new Error('外部身份的形状不对');\n    // 登录认出来的只能是人", replace: '    // 登录认出来的只能是人' },
  { id: 'half-built-principal', what: '主体服务：建了主体却没建外部身份', file: PRINCIPAL, suites: [SERVICE, SMOKE],
    find: "        db.prepare('INSERT INTO principal_identities (provider, external_id, external_key, principal_id) VALUES (?, ?, ?, ?)').run(provider, externalId, externalKey, id);\n", replace: '' },
  // —— 等价写法：比较按规范化之后的值（验收 M1）——
  { id: 'identity-key-collision-ignored', what: '主体服务：不看外部身份的等价写法', file: PRINCIPAL, suites: [SERVICE],
    find: "      else if (db.prepare('SELECT 1 FROM principal_identities WHERE provider = ? AND external_key = ?').get(provider, externalKey)) out = { ok: false, reason: 'unbound' };\n", replace: '' },
  { id: 'principal-key-collision-ignored', what: '主体服务：主体标识按原值比，不按规范化之后的值', file: PRINCIPAL, suites: [SERVICE, SMOKE],
    find: "get(idKey)) out = { ok: false, reason: 'unbound' };", replace: "get(idKey) && false) out = { ok: false, reason: 'unbound' };" },
  { id: 'fold-lower-only', what: '规范化：大小写只转小写，不做完整折叠（ß、ẞ、ς、ſ 漏网）', file: PRINCIPAL, suites: [FOLD, SERVICE, SMOKE],
    find: '  if (!CWCF.test(c)) f = c;\n  else {', replace: '  if (true) f = c.toLowerCase();\n  else {' },
  { id: 'fold-one-case-round', what: '规范化：只转一轮大写再小写（ẞ 漏网，验收 M1′ 那种；外层迭代到不动点会把它补回来，所以只有成批测试抓得到这一层）', file: PRINCIPAL, suites: [FOLD],
    find: '  if (!CWCF.test(c)) f = c;\n  else {', replace: '  if (true) f = c.toUpperCase().toLowerCase();\n  else {' },
  { id: 'fold-no-casefold-guard', what: '规范化：不看 Changes_When_Casefolded，切罗基文折反方向', file: PRINCIPAL, suites: [FOLD],
    find: '  if (!CWCF.test(c)) f = c;\n', replace: '  if (false) f = c;\n' },
  { id: 'fold-no-full-expansion', what: '规范化：不用完整折叠的展开（ß 不折成 ss）', file: PRINCIPAL, suites: [FOLD],
    find: '    if ([...full].length > 1) f = full;\n', replace: '    if (false) f = full;\n' },
  { id: 'fold-turkic-dotless-i', what: '规范化：土耳其语的 ı 也折成 i（把不同的人算成撞上）', file: PRINCIPAL, suites: [FOLD],
    find: '  if (!CWCF.test(c)) f = c;\n', replace: "  if (c === '\\u0131') f = 'i';\n  else if (!CWCF.test(c)) f = c;\n" },
  { id: 'key-no-nfkc', what: '规范化：不做 NFKC（全角半角、连字算两个）', file: PRINCIPAL, suites: [FOLD, SERVICE, SMOKE],
    find: "[...s.normalize('NFD').normalize('NFKC').replace(IGNORABLE, '')].map(caseFoldChar).join('').normalize('NFKC').replace(IGNORABLE, '')",
    replace: "[...s.normalize('NFD').replace(IGNORABLE, '')].map(caseFoldChar).join('').normalize('NFC').replace(IGNORABLE, '')" },
  { id: 'key-keeps-ignorables', what: '规范化：不去零宽一类的字符', file: PRINCIPAL, suites: [FOLD, SERVICE, SMOKE],
    find: "const IGNORABLE = /\\p{Default_Ignorable_Code_Point}/gu;", replace: 'const IGNORABLE = /(?!)/gu;' },
  { id: 'principal-key-not-unique', what: '表：主体标识的规范化值不唯一', file: DB, suites: [SERVICE],
    find: "  id_key TEXT NOT NULL UNIQUE CHECK (id_key <> ''),", replace: "  id_key TEXT NOT NULL CHECK (id_key <> '')," },
  { id: 'identity-key-not-unique', what: '表：外部身份的规范化值不唯一', file: DB, suites: [SERVICE],
    find: "  PRIMARY KEY (provider, external_id),\n  UNIQUE (provider, external_key)\n", replace: "  PRIMARY KEY (provider, external_id)\n" },
  { id: 'kind-prefix-loose', what: '表：外部节点的前缀不看类别（席位也能用 node: 前缀）', file: DB, suites: [SERVICE],
    find: "(kind = 'node' AND id GLOB 'node:?*')", replace: "(id GLOB 'node:?*')" },
  { id: 'status-change-not-logged', what: '停用、恢复不写日志', file: ROUTES, suites: [SMOKE],
    find: "    if (out.changed) console.log(", replace: "    if (false) console.log(" },
  { id: 'owner-not-required', what: '表：不是人的主体不要求责任人', file: DB, suites: [SERVICE],
    find: "  CHECK (kind = 'person' OR owner <> '')\n", replace: '  CHECK (1)\n' },
  { id: 'id-prefix-unchecked', what: '表：标识的前缀不必和类别对上', file: DB, suites: [SERVICE],
    find: "  CHECK ((kind = 'person' AND id GLOB 'user:?*')", replace: "  CHECK (1 OR (kind = 'person' AND id GLOB 'user:?*')" },
  { id: 'identity-not-unique', what: '表：同一个外部身份可以挂到两个主体上', file: DB, suites: [SERVICE],
    find: "  PRIMARY KEY (provider, external_id),\n  UNIQUE (provider, external_key)\n", replace: "  PRIMARY KEY (provider, external_id, principal_id)\n" },
  // —— 主体管理接口 ——
  { id: 'principal-list-open', what: '列出主体不要管理员', file: ROUTES, suites: [SMOKE],
    find: '    if (!(await admin(req, res))) return;\n    res.json({ principals: principals().list() });', replace: '    res.json({ principals: principals().list() });' },
  { id: 'everyone-is-cli', what: '主体管理接口：把所有请求都当成本机命令行', file: ROUTES, suites: [SMOKE],
    find: "    if (!browserMarked(req) && rawLoopback(req)) return 'cli'; // 本机命令行", replace: "    if (rawLoopback(req) || true) return 'cli';" },
  { id: 'browser-counts-as-cli', what: '主体管理接口：带浏览器标记的本机请求也算命令行', file: ROUTES, suites: [SMOKE],
    find: "    if (!browserMarked(req) && rawLoopback(req)) return 'cli'; // 本机命令行", replace: "    if (rawLoopback(req)) return 'cli';" },
  { id: 'self-disable-allowed', what: '管理员可以停用自己', file: ROUTES, suites: [SMOKE],
    find: "if (status === 'disabled' && actorPrincipal(actor) === id) throw new HttpError(409, '不能停用自己');", replace: '' },
  // —— 管理员对一次外部身份 ——
  { id: 'bind-steals-identity', what: '绑定：外部身份已经绑在别人身上也照样改绑', file: PRINCIPAL, suites: [SERVICE, SMOKE],
    find: "        if (held) return { ok: false, reason: 'conflict', principal: held.principal_id };\n", replace: "        if (held) db.prepare('DELETE FROM principal_identities WHERE provider = ? AND principal_id = ?').run(provider, held.principal_id);\n" },
  { id: 'bind-to-disabled', what: '绑定：可以绑到停用的人身上', file: PRINCIPAL, suites: [SERVICE],
    find: "        if (target.status !== 'active') return { ok: false, reason: 'disabled' };\n", replace: '' },
  { id: 'bind-create-ignores-clash', what: '绑定：新建的标识和已有的等价也照建', file: PRINCIPAL, suites: [SERVICE],
    find: "          if (clash) return { ok: false, reason: 'taken', principal: clash.id };\n", replace: '' },
  { id: 'bind-to-self', what: '管理员可以往自己身上绑外部身份', file: ROUTES, suites: [SMOKE],
    find: "    if (selfOf(actor) === target) throw new HttpError(409, '不能往自己身上绑外部身份');\n", replace: '' },
  { id: 'unbind-own', what: '管理员可以解绑自己名下的外部身份', file: ROUTES, suites: [SMOKE],
    find: "    if (self && principals().principalOf(provider, externalId) === self) throw new HttpError(409, '不能解绑自己名下的外部身份');\n", replace: '' },
  { id: 'bind-open', what: '绑定不要管理员', file: ROUTES, suites: [SMOKE],
    find: "    const actor = await admin(req, res);\n    if (!actor) return;\n    const { provider, externalId } = identityOf(req.body);\n    if (retiredProvider(provider))", replace: "    const actor = 'nobody';\n    const { provider, externalId } = identityOf(req.body);\n    if (retiredProvider(provider))" },
  // —— 一次登录持续保持（session-policy.ts、login-session.ts 的 renewSession）——
  { id: 'renew-revoked', what: '续期：注销了的会话也续（续得回来）', file: 'server/src/services/login-session.ts', suites: ['session-persistence-test.mjs'],
    find: "UPDATE market_sessions SET expires_at = ?, renewed_at = ? WHERE token_sha256 = ? AND revoked_at IS NULL AND expires_at = ?", replace: "UPDATE market_sessions SET expires_at = ?, renewed_at = ?, revoked_at = NULL WHERE token_sha256 = ? AND expires_at = ?" },
  { id: 'renew-expired', what: '续期：已经过期的会话也续（过期的救得回来）', file: 'server/src/services/login-session.ts', suites: ['session-persistence-test.mjs'],
    find: "      WHERE s.token_sha256 = ? AND s.expires_at > ? AND p.status = 'active'", replace: "      WHERE s.token_sha256 = ? AND ? > 0 AND p.status = 'active'" },
  { id: 'renew-every-request', what: '续期：不限一天一次，每个请求都续', file: 'server/src/services/login-session.ts', suites: ['session-persistence-test.mjs'],
    find: '    if (now - last < everyMs) return null;\n', replace: '' },
  { id: 'renew-past-cap', what: '续期：不看绝对上限', file: 'server/src/services/login-session.ts', suites: ['session-persistence-test.mjs'],
    find: '    const next = Math.min(now + life.idleMs, cap);', replace: '    const next = now + life.idleMs;' },
  { id: 'renew-extends-old', what: '续期：升级前的旧会话（没有上限）按新上限续长', file: 'server/src/services/login-session.ts', suites: ['session-persistence-test.mjs'],
    find: '    const cap = Number(row.cap ?? row.expiresAt);', replace: '    const cap = Number(row.cap ?? (now + life.maxMs));' },
  { id: 'session-cookie-not-persistent', what: '会话 cookie 不带 Max-Age（关了浏览器就掉）', file: 'server/src/session-policy.ts', suites: ['session-persistence-test.mjs'],
    find: ", secure: overHttps(req), maxAge: Math.max(0, expiresAt - now) });", replace: ", secure: overHttps(req) });" },
  { id: 'renew-on-pages', what: '续期：页面和静态文件的应答也带 Set-Cookie', file: 'server/src/session-policy.ts', suites: ['session-persistence-test.mjs'],
    find: "      if (req.path.startsWith('/api/') && !fromElsewhere(req)) {", replace: '      if (!fromElsewhere(req)) {' },
  { id: 'ttl-min-ignored', what: '旧变量 WM_SESSION_TTL_MIN 单独设时不起作用（按缺省 30 天）', file: 'server/src/session-policy.ts', suites: ['session-persistence-test.mjs'],
    find: "  if (idleRaw === '' && maxRaw === '' && ttlRaw !== '') {", replace: "  if (false) {" },
  { id: 'idle-over-max-accepted', what: '滑动窗口大于绝对上限也照样启动', file: 'server/src/session-policy.ts', suites: ['session-persistence-test.mjs'],
    find: "  if (idleDays > maxDays) throw", replace: "  if (false) throw" },
  { id: 'renewal-self-probe-missing', what: '启动自检少了「续期有界」那一行', file: 'server/src/index.ts', suites: ['session-persistence-test.mjs'],
    find: 'sessionRenewal: () => renewalSelfCheck(SESSION_LIFE), ', replace: '' },
  { id: 'renew-cross-site', what: '续期：别的站点发来的请求也续', file: 'server/src/session-policy.ts', suites: ['session-persistence-test.mjs'],
    find: "      if (req.path.startsWith('/api/') && !fromElsewhere(req)) {", replace: "      if (req.path.startsWith('/api/')) {" },
  { id: 'renew-same-site', what: '续期：只挡 cross-site，same-site 照样续', file: 'server/src/session-policy.ts', suites: ['session-persistence-test.mjs'],
    find: "  return site !== undefined && site !== 'same-origin' && site !== 'none';", replace: "  return site === 'cross-site';" },
  { id: 'legacy-ttl-warn-missing', what: '只设旧变量时启动自检没有「登录持久化未生效」那一行', file: 'server/src/index.ts', suites: ['session-persistence-test.mjs'],
    find: 'sessionLegacyTtl: SESSION_LEGACY_ONLY, ', replace: '' },
  // —— 飞书登录和市场会话（5b）——
  { id: 'state-not-bound-to-browser', what: 'state 不核对浏览器半边（回调链接换个浏览器也能用）', file: SESSIONS_SVC, suites: [FEISHU],
    find: " || !sameHex(row.browser_sha256, sha(browser))) return null;\n    const taken = db.prepare('DELETE FROM login_states WHERE state_sha256 = ? AND browser_sha256 = ? AND flow = ? AND expires_at > ? RETURNING next').get(sha(state), sha(browser), flow, now)",
    replace: ") return null;\n    const taken = db.prepare('DELETE FROM login_states WHERE state_sha256 = ? AND ? <> \\'\\' AND flow = ? AND expires_at > ? RETURNING next').get(sha(state), sha(browser), flow, now)" },
  { id: 'state-reusable', what: 'state 核对之后不作废（可以重放）', file: SESSIONS_SVC, suites: [FEISHU],
    find: "db.prepare('DELETE FROM login_states WHERE state_sha256 = ? AND browser_sha256 = ? AND flow = ? AND expires_at > ? RETURNING next')", replace: "db.prepare('SELECT next FROM login_states WHERE state_sha256 = ? AND ? <> \\'\\' AND flow = ? AND expires_at > ?')" },
  { id: 'next-not-sanitized', what: 'next 不过防外跳', file: FLOWS, suites: [FEISHU],
    find: '    const next = safeNext(req.query.next);', replace: "    const next = String(req.query.next ?? '/');" },
  { id: 'union-shape-unchecked', what: '飞书给的 union_id 不校形状（缺失、被篡改照样认）', file: FEISHU_PLUGIN, suites: [FEISHU],
    find: "    if (typeof unionId !== 'string' || !UNION_ID.test(unionId)) return fail(502, '飞书返回的用户标识缺失或形状不对');", replace: "    if (typeof unionId !== 'string' || !unionId) return fail(502, '飞书返回的用户标识缺失或形状不对');" },
  { id: 'auto-bind-default-on', what: '按邮箱自动对上缺省就开着', file: FEISHU_PLUGIN, suites: [FEISHU],
    find: "    autoBind: autoBind === 'on',", replace: "    autoBind: autoBind !== 'off'," },
  { id: 'session-ignores-status', what: '会话不看主体停没停用', file: SESSIONS_SVC, suites: [FEISHU],
    find: "s.revoked_at IS NULL AND s.expires_at > ? AND p.status = 'active' AND p.kind = 'person'`", replace: "s.revoked_at IS NULL AND s.expires_at > ?`" },
  { id: 'session-ignores-expiry', what: '会话不看期限', file: SESSIONS_SVC, suites: [FEISHU],
    find: 'WHERE s.token_sha256 = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND', replace: 'WHERE s.token_sha256 = ? AND s.revoked_at IS NULL AND ? > 0 AND' },
  { id: 'logout-keeps-session', what: '注销不注销市场会话', file: GATE_ROUTES, suites: [FEISHU],
    find: '    const marketSession = identityService().endSession(cookie);', replace: '    const marketSession = false;' },
  { id: 'disable-keeps-sessions', what: '停用不注销这个人的会话（恢复之后旧会话复活）', file: ROUTES, suites: [FEISHU],
    find: "    if (status === 'disabled') svc<LoginSessionService>('loginSessions').revokeAllFor(id);", replace: '' },
  { id: 'secret-to-userinfo', what: '应用密钥也发给取用户信息那一步', file: FEISHU_PLUGIN, suites: [FEISHU],
    find: "{ method: 'GET', headers: { authorization: `Bearer ${accessToken}` } }", replace: "{ method: 'GET', headers: { authorization: `Bearer ${accessToken}`, 'x-app-secret': cred.secret } }" },
  { id: 'odoo-before-session', what: '两种会话都带着时先认 Odoo（优先顺序反了）', file: IDENTITY, suites: [FEISHU],
    find: "      const fromSession = await this.sessionViewer(cookieHeader, cachedRecognize); // 市场会话本身不进缓存，每次现查；存下的提供方凭据按上面的缓存问\n      if (fromSession?.ok) { this.noteMismatch(cookieHeader, fromSession.viewer); return fromSession; }\n      if (fromSession) return fromSession;\n      const credential = this.credentialOf(cookieHeader);",
    replace: "      const credential = this.credentialOf(cookieHeader);\n      if (!credential) { const fromSession = await this.sessionViewer(cookieHeader, cachedRecognize); if (fromSession?.ok) return fromSession; }" },
  { id: 'mismatch-not-logged', what: '两种会话认出不同的人时不留痕', file: IDENTITY, suites: [FEISHU],
    find: "        if (other.ok && other.viewer.sub !== session.sub) {", replace: '        if (false) {' },
  { id: 'pending-kept-forever', what: '待对接清单不清过期的', file: PRINCIPAL, suites: [FEISHU],
    find: "export const PENDING_DAYS = 30;", replace: 'export const PENDING_DAYS = 3650;' },
  { id: 'disabled-page-differs', what: '停用的人看到的等待页和没对到主体的不一样（透露这个人被停用了）', file: FLOWS, suites: [FEISHU],
    find: "displayName: who.displayName, email: who.email });\n      return holdPage(res, others());\n    }\n    const session", replace: "displayName: who.displayName, email: who.email });\n      if (admitted.reason === 'disabled') return page(res, 403, '等管理员处理', '账号已停用。');\n      return holdPage(res, others());\n    }\n    const session" },
  { id: 'auto-bind-over-existing', what: '自动对上时不管那个人是不是已经有别的飞书身份', file: PRINCIPAL, suites: [FEISHU],
    find: ' && !held && !already) {', replace: ' && !held) {' },
  { id: 'session-ignores-binding', what: '会话不核对凭的那条外部身份还绑没绑着', file: SESSIONS_SVC, suites: [FEISHU],
    find: '      JOIN principal_identities i ON i.provider = s.provider AND i.external_id = s.external_id AND i.principal_id = s.principal_id\n      WHERE s.token_sha256 = ? AND s.revoked_at IS NULL', replace: '      WHERE s.token_sha256 = ? AND s.revoked_at IS NULL' },
  { id: 'unbind-keeps-sessions', what: '解绑不注销凭这条身份发出的会话（绑回去之后旧会话复活）', file: ROUTES, suites: [FEISHU],
    find: "    svc<LoginSessionService>('loginSessions').revokeForIdentity(provider, externalId);\n", replace: '' },
  { id: 'auto-bind-without-tenant', what: '没配租户也能打开按邮箱自动对上', file: FEISHU_PLUGIN, suites: [FEISHU],
    find: "  if (autoBind === 'on' && !tenant) throw new Error(", replace: "  if (false) throw new Error(" },
  { id: 'auto-bind-ignores-trust', what: '核心自动对上时不看邮箱是不是来自本组织', file: FLOWS, suites: [FEISHU],
    find: ' && who.email && who.emailTrusted && ', replace: ' && who.email && ' },
  { id: 'outsider-admitted', what: '核心不看「不是本组织的人」，照常对主体、发会话', file: FLOWS, suites: [FEISHU],
    find: '    if (who.outsider) {', replace: '    if (false) {' },
  { id: 'tenant-mismatch-not-flagged', what: '插件租户不符也不标外人', file: FEISHU_PLUGIN, suites: [FEISHU],
    find: '    const outsider = Boolean(config.tenant) && data.tenant_key !== config.tenant;', replace: '    const outsider = false;' },
  // —— 离职即时失效（5c）——
  { id: 'event-signature-unchecked', what: '事件不验签', file: FEISHU_PLUGIN, suites: [OFFBOARD],
    find: "  if (!timingSafeEqual(Buffer.from(expected), Buffer.from(sig))) return reject(401, 'event_unauthorized');\n", replace: '' },
  { id: 'event-timestamp-unchecked', what: '事件不看时间戳新旧（旧请求能重放）', file: FEISHU_PLUGIN, suites: [OFFBOARD],
    find: "  if (Math.abs(Date.now() / 1000 - Number(ts)) > EVENT_SKEW_S) return reject(401, 'event_unauthorized');\n", replace: '' },
  { id: 'event-token-unchecked', what: '事件不核对 Verification Token', file: FEISHU_PLUGIN, suites: [OFFBOARD],
    find: " || h.token !== verificationToken || ", replace: ' || ' },
  { id: 'event-app-unchecked', what: '事件不核对 App ID', file: FEISHU_PLUGIN, suites: [OFFBOARD],
    find: " || h.app_id !== cred.id) return reject(401, 'event_unauthorized');", replace: ") return reject(401, 'event_unauthorized');" },
  { id: 'event-replay-not-deduped', what: '事件不按事件号去重（重放会再处理一次）', file: SESSIONS_SVC, suites: [OFFBOARD],
    find: "      if (!this.firstSeen(flow, eventId, now)) { db.exec('ROLLBACK'); return { seen: true }; }\n", replace: '' },
  { id: 'event-dedupe-outside-tx', what: '先提交事件号再停用（停用出错时事件号不撤回，重推被当成重复跳过）', file: SESSIONS_SVC, suites: [OFFBOARD],
    find: '      const result = work();', replace: "      db.exec('COMMIT'); db.exec('BEGIN IMMEDIATE');\n      const result = work();" },
  { id: 'event-error-leaks', what: '事件接口出错时把内部原因回给对方', file: EVENTS, suites: [OFFBOARD],
    find: "res.status(503).json({ error: 'event_unavailable' });", replace: 'res.status(503).json({ error: String((e as Error)?.message ?? e) });' },
  { id: 'reconcile-unknown-not-listed', what: '对账留痕不列查不清的外部身份（人工复核无从下手）', file: EVENTS, suites: [OFFBOARD],
    find: 'unknown_ids: unknownIds.slice(0, 100), ', replace: '' },
  { id: 'event-updated-any', what: '「员工信息被修改」不看状态一律停用', file: FEISHU_PLUGIN, suites: [OFFBOARD],
    find: "h.event_type === 'contact.user.updated_v3' && gone(object.status)", replace: "h.event_type === 'contact.user.updated_v3'" },
  { id: 'offboard-keeps-sessions', what: '离职停用时不注销会话（恢复之后旧会话复活）', file: EVENTS, suites: [OFFBOARD],
    find: '  if (id) sessions().revokeAllFor(id);\n', replace: '' },
  { id: 'event-other-tenant-processed', what: '配了租户也处理别的租户的事件', file: FEISHU_PLUGIN, suites: [OFFBOARD],
    find: "  if (config.tenant && h.tenant_key !== config.tenant) return { http: 200, body: {}, eventId, offboard: [] };\n", replace: '' },
  { id: 'url-verification-token-unchecked', what: 'URL 校验不看 Token', file: FEISHU_PLUGIN, suites: [OFFBOARD],
    find: "return payload.token === verificationToken && typeof payload.challenge === 'string'", replace: "return typeof payload.challenge === 'string'" },
  // 只改飞书这一种：所有没打开的方式都这样改坏时，启动自检里 oidc 那一行在每个实例起来之前就拦下（关着的 oidc 也回 401），套件跑不起来
  { id: 'event-when-off', what: '没打开飞书登录也收事件（不先看这个登录方式收不收）', file: EVENTS, suites: [OFFBOARD],
    find: "if (!FLOW_RE.test(flow) || !identity().flowCapabilities(flow).events) return res.status(401).json({ error: 'event_unauthorized' });", replace: "if (!FLOW_RE.test(flow)) return res.status(401).json({ error: 'event_unauthorized' });\n    if (flow === 'feishu' && !identity().flowCapabilities(flow).events) return res.status(200).json({});\n    if (!identity().flowCapabilities(flow).events) return res.status(401).json({ error: 'event_unauthorized' });" },
  { id: 'reconcile-unknown-as-gone', what: '对账把查不清的当成离职', file: FEISHU_PLUGIN, suites: [OFFBOARD],
    find: '      if (!user) out.unknown.push(id);', replace: '      if (!user) out.gone.push(id);' },
  { id: 'reconcile-error-disables-all', what: '对账时飞书出错就把所有人当离职', file: FEISHU_PLUGIN, suites: [OFFBOARD],
    find: "  if (typeof tenantToken !== 'string' || !tenantToken) return { gone: [], unknown: externalIds };", replace: "  if (typeof tenantToken !== 'string' || !tenantToken) return { gone: externalIds, unknown: [] };" },
  { id: 'event-status-truthy', what: '「员工信息被修改」的状态字段只看真假（字符串 "true" 也算离职）', file: FEISHU_PLUGIN, suites: [OFFBOARD],
    find: 'return s?.is_resigned === true || s?.is_frozen === true || s?.is_exited === true;', replace: 'return !!(s?.is_resigned || s?.is_frozen || s?.is_exited);' },
  { id: 'event-plaintext-accepted', what: '签名对的明文事件（没有加密）也处理', file: FEISHU_PLUGIN, suites: [OFFBOARD],
    find: "typeof outer?.encrypt === 'string' ? decrypt(encryptKey, outer.encrypt) as Record<string, any> | null : null;", replace: "typeof outer?.encrypt === 'string' ? decrypt(encryptKey, outer.encrypt) as Record<string, any> | null : outer as Record<string, any>;" },
  // —— 角色声明与授予（6b）——
  { id: 'grant-self-unchecked', what: '服务不查自授（只剩库里的约束）', file: GRANT_SVC, suites: [GRANTS],
    find: "    if (actor.principal === g.principal_id && (g.role !== 'area-lead' || p.kind !== 'person' || this.heldAdmin(actor.principal, now) !== 'owner')) {\n      return refuse(403, 'self_grant', '不能给自己授予');\n    }\n", replace: '' },
  { id: 'grant-self-db-check', what: '库里不拦无资格的自授起草', file: DB, suites: [GRANTS],
    find: "  WHEN NEW.created_by_principal = NEW.principal_id AND NOT (${ownerSelfAreaLead})\n", replace: "  WHEN 0\n" },
  { id: 'grant-owner-unchecked', what: '管理员级的授予谁都能放行', file: GRANT_SVC, suites: [GRANTS],
    find: " && !actor.owner) return refuse(403, 'owner_required',", replace: " && false) return refuse(403, 'owner_required'," },
  { id: 'grant-admin-level-by-id-only', what: '管理员级只认 owner、admin 两个 id（带管理类权限的组织角色漏掉）', file: ROLES, suites: [GRANTS],
    find: "adminLevel: r.id === 'owner' || r.id === 'admin' || kindsIn.has('admin')", replace: "adminLevel: r.id === 'owner' || r.id === 'admin'" },
  // 授予的放行入口（L19 起走 approverOf）
  { id: 'grant-owner-any-admin', what: '放行时管理员登录一律当属主', file: GRANT_ROUTES, suites: [GRANTS],
    find: 'owner: grants().isOwner(principal), admin: true,', replace: 'owner: !!principal, admin: true,' },
  { id: 'grant-cli-not-owner', what: '放行时本机命令行不当属主（管理员级的授予没人能放行）', file: GRANT_ROUTES, suites: [GRANTS],
    find: "return { by: 'cli', principal: null, owner: true, admin: true };", replace: "return { by: 'cli', principal: null, owner: false, admin: true };" },
  // 管理面（actorOf）：自定义角色的放行、迁移授予的整批撤销只认属主
  { id: 'grant-admin-owner-any-admin', what: '管理面上管理员登录一律当属主（自定义角色放行、整批撤销）', file: GRANT_ROUTES, suites: [GRANTS],
    find: 'return { by, principal, owner: grants().isOwner(principal), ...(isSystemAdminOnly(req)', replace: 'return { by, principal, owner: !!principal, ...(isSystemAdminOnly(req)' },
  { id: 'grant-admin-cli-not-owner', what: '管理面上本机命令行不当属主（自定义角色、整批撤销没人能做）', file: GRANT_ROUTES, suites: [CUSTOM, JUDGE],
    find: "return { by: 'cli', principal: null, owner: true };", replace: "return { by: 'cli', principal: null, owner: false };" },
  { id: 'grant-owner-ignores-revoke', what: '属主身份不看授予状态（撤销了的 owner 还算）', file: GRANT_SVC, suites: [GRANTS],
    find: "return !!principal && this.activeFor(principal, now).some((g) => g.role === 'owner');", replace: "return !!principal && !!db.prepare(\"SELECT 1 FROM grants WHERE principal_id = ? AND role = 'owner' AND approved_by IS NOT NULL\").get(principal);" },
  { id: 'grant-owner-ignores-expiry', what: '属主判断不看期限（过期了的 owner 还算属主）', file: GRANT_SVC, suites: [GRANTS],
    find: "return !!principal && this.activeFor(principal, now).some((g) => g.role === 'owner');", replace: "return !!principal && !!db.prepare(\"SELECT 1 FROM grants WHERE principal_id = ? AND role = 'owner' AND status = 'active'\").get(principal);" },
  { id: 'grant-active-ignores-expiry', what: '判断生效不看期限（只看库里的状态）', file: GRANT_SVC, suites: [GRANTS],
    find: "WHERE principal_id = ? AND status = 'active' AND (expires_at IS NULL OR expires_at > ?) ORDER BY id\").all(principal, now)", replace: "WHERE principal_id = ? AND status = 'active' AND ? IS NOT NULL ORDER BY id\").all(principal, now)" },
  { id: 'grant-browser-local-is-cli', what: '带浏览器标记的本机请求也当本机命令行（属主）：起草、角色这些管理面', file: GRANT_ROUTES, suites: [GRANTS],
    find: 'if (!browserMarked(req) && rawLoopback(req)) return { by: \'cli\', principal: null, owner: true };', replace: 'if (rawLoopback(req)) return { by: \'cli\', principal: null, owner: true };' },
  { id: 'grant-approver-browser-local-is-cli', what: '带浏览器标记的本机请求也当本机命令行（属主）：授予的读和放行入口（L19）', file: GRANT_ROUTES, suites: [GRANTS],
    find: 'if (!browserMarked(req) && rawLoopback(req)) return { by: \'cli\', principal: null, owner: true, admin: true };', replace: 'if (rawLoopback(req)) return { by: \'cli\', principal: null, owner: true, admin: true };' },
  { id: 'roles-refusal-exits-zero', what: '角色声明不合格时只抛错不退出（被全局兜底接住，进程以 0 结束）', file: INDEX, suites: [GRANTS],
    find: "  console.error(`[grants] 拒绝启动：${String((e as Error)?.message ?? e)}`);\n  process.exit(1);\n", replace: '  throw e;\n' },
  { id: 'grant-no-responsible-unchecked', what: '非人主体不查在职责任人', file: GRANT_SVC, suites: [GRANTS],
    find: "      if (!o || o.kind !== 'person' || o.status !== 'active') return refuse(422, 'no_responsible',", replace: "      if (!o) return refuse(422, 'no_responsible'," },
  { id: 'grant-decide-to-seat', what: '决定类权限也授予给非人主体', file: GRANT_SVC, suites: [GRANTS],
    find: "      if (role.decides) return refuse(422, 'decide_non_person',", replace: "      if (false) return refuse(422, 'decide_non_person'," },
  { id: 'grant-includes-not-expanded', what: '判决定类不展开 includes（经包含带进来的漏掉）', file: ROLES, suites: [GRANTS],
    find: '    for (const inc of r.includes ?? []) out.push(...expand(inc, [...path, id]));\n', replace: '    for (const inc of r.includes ?? []) expand(inc, [...path, id]);\n' },
  { id: 'grant-scope-unchecked', what: '角色里的范围不和授予的比', file: ROLES, suites: [GRANTS],
    find: "  return inner === undefined || inner === 'self' || outer === '*' || inner === outer;", replace: '  return true;' },
  { id: 'grant-forward-only-relaxed', what: '库里允许生效退回待核', file: DB, suites: [GRANTS],
    find: "OR (OLD.status = 'active' AND NEW.status IN ('revoked','expired')))", replace: "OR (OLD.status = 'active' AND NEW.status IN ('revoked','expired','pending')))" },
  { id: 'grant-fields-mutable', what: '库里允许改授予的角色和范围', file: DB, suites: [GRANTS],
    find: 'OR NEW.role IS NOT OLD.role OR NEW.scope IS NOT OLD.scope', replace: 'OR 0' },
  { id: 'grant-not-expired', what: '到期的不标过期', file: GRANT_SVC, suites: [GRANTS],
    find: "    for (const { id } of due) if (this.move(id, ['active'], 'expired', 'expire',", replace: "    for (const { id } of due.slice(0, 0)) if (this.move(id, ['active'], 'expired', 'expire'," },
  { id: 'roles-platform-overridable', what: '外部声明能覆盖平台角色（同名不拒）', file: ROLES, suites: [GRANTS],
    find: "    if (platformIds.has(r.id) || platformNames.has(r.name)) {\n", replace: "    if (false) {\n" },
  { id: 'roles-unknown-action-ok', what: '角色引用不存在的动作也放行', file: ROLES, suites: [GRANTS],
    find: '    for (const p of r.permissions) for (const a of p.actions ?? []) if (!catalog.has(a)) fail(', replace: '    for (const p of r.permissions) for (const a of p.actions ?? []) if (false) fail(' },
  // —— 判定的并行比对（6c）——
  { id: 'compare-default-on', what: '比对缺省开', file: COMPARE, suites: [JUDGE],
    find: "return { on: raw === 'on', out: out || null, tagSteps: env.NODE_ENV === 'test' };", replace: "return { on: raw !== 'off', out: out || null, tagSteps: env.NODE_ENV === 'test' };" },
  { id: 'compare-judges-404', what: '404 也判（把藏起来的「没权限」当成允许或拒绝）', file: COMPARE, suites: [JUDGE],
    find: "  if (status === 404) return 'skip-404';\n", replace: '' },
  { id: 'compare-uncertain-as-allow', what: '400 这类当成允许', file: COMPARE, suites: [JUDGE],
    find: "  if (status >= 200 && status < 400) return 'allow';", replace: "  if (status >= 200 && status < 500) return 'allow';" },
  { id: 'compare-migrates-again', what: '迁移不看迁没迁过（撤掉的会被补回来）', file: GRANT_SVC2, suites: [JUDGE],
    find: "      if (db.prepare(\"SELECT 1 FROM grants WHERE principal_id = ? AND role = ? AND source = 'migration'\").get(principal, role)) { db.exec('ROLLBACK'); return null; }", replace: "      if (db.prepare(\"SELECT 1 FROM grants WHERE principal_id = ? AND role = ? AND source = 'migration' AND status = 'active'\").get(principal, role)) { db.exec('ROLLBACK'); return null; }" },
  { id: 'compare-records-real-path', what: '比对记录记实际路径（带查询串和 id）', file: COMPARE, suites: [JUDGE],
    find: '    const pattern = `${req.method} ${String(route.path)}`;', replace: '    const pattern = `${req.method} ${req.originalUrl}`;' },
  { id: 'compare-error-uncaught', what: '判定出错不接住（抛到进程里）', file: COMPARE, suites: [JUDGE],
    find: "    const result = judge({ actor, action: spec.action, kind: spec.kind, declared: true });", replace: "    let result; try { result = judge({ actor, action: spec.action, kind: spec.kind, declared: true }); } catch (e) { setImmediate(() => { throw e; }); return; }" },
  { id: 'compare-actor-after-response', what: '身份在应答之后才认（改口令的请求认错人）', file: COMPARE, suites: [JUDGE],
    find: "    const { actor } = await actorAtStart;", replace: "    const { actor } = await actorOf(req);" },
  // —— 判定比对的登记（6c 第二轮）：改了放行范围却没改登记，零不一致门槛就红 ——
  { id: 'builtin-anon-missing-read', what: '匿名清单漏了一个今天开放的读面', file: BUILTINS_FILE, suites: [ZERO, SWEEP],
    find: "  'setting.read',\n  'skill.list',\n", replace: "  'setting.read',\n" },
  // —— 6c 验收 M1：按身份 × 路由铺满才抓得到的清单漂移 ——
  { id: 'local-page-own-list', what: '本机页面另抄一份短清单，不由匿名的推出来', file: BUILTINS_FILE, suites: [SWEEP],
    find: "    actions: [...new Set([...ANONYMOUS_ACTIONS, 'admin-token.first-set'])].sort(),", replace: "    actions: ['admin-token.first-set', 'admin-token.state', 'agent-card.read', 'design-token.read']," },
  { id: 'anonymous-floor-dropped', what: '登录的人判不过时不按匿名兜底（匿名能做的，只有访客授予的人反而不能）', file: JUDGE_FILE, suites: [PRESETS],
    find: "  if (ANONYMOUS_ACTIONS.includes(action)) return { verdict: 'allow', rule: 'anonymous-floor' };\n", replace: '' },
  { id: 'narrowed-observation-dropped', what: '门户观测状态不再只认口令（迁移出来的 admin 能读）', file: BUILTINS_FILE, suites: [SWEEP],
    find: "  { action: 'content.observation', only: ['admin-token'],", replace: "  { action: 'content.observation-off', only: ['admin-token']," },
  { id: 'revoke-migration-for-admins', what: '整批撤销迁移授予放给管理口令（处理函数只认属主）', file: BUILTINS_FILE, suites: [SWEEP],
    find: "  { action: 'grant.revoke-migration', only: ['owner', 'local-cli'],", replace: "  { action: 'grant.revoke-migration', only: ['owner', 'local-cli', 'admin-token']," },
  // —— 角色预设：两处有意的改变、迁移和口令的原样、授予的规则、自定义角色的放行 ——
  { id: 'sysadmin-sees-business', what: '系统管理员的读写不圈在系统域里（默认看得到业务数据）', file: ROLES, suites: [PRESETS],
    find: "permissions: [{ kinds: ['read', 'write', 'admin'], domains: [...SYSTEM_DOMAINS] }, { kinds: ['admin'] }] },", replace: "permissions: [{ kinds: ['read', 'write', 'admin'] }] }," },
  { id: 'management-has-admin', what: '管理层也有管理类', file: ROLES, suites: [PRESETS],
    find: "{ id: 'management', name: '管理层', permissions: [{ kinds: ['read', 'write', 'decide'] }, { actions: ['cockpit.create', 'cockpit.update', 'cockpit.delete'] }] },", replace: "{ id: 'management', name: '管理层', permissions: [{ kinds: ['read', 'write', 'decide', 'admin'] }, { actions: ['cockpit.create', 'cockpit.update', 'cockpit.delete'] }] }," },
  { id: 'token-sysadmin-only', what: '管理口令只照系统管理员算（今天口令能看的业务数据，新判定拒绝）', file: BUILTINS_FILE, suites: [PRESETS, SWEEP],
    find: "roles: ['admin', 'management'],", replace: "roles: ['admin']," },
  { id: 'migration-adds-management', what: '比对迁移顺手给第一次见到的人管理层（团队分配、认领直接落、数据视图跟着放宽，L6）', file: COMPARE, suites: [JUDGE],
    find: "    grants().migrate(actor.id, 'member', ", replace: "    grants().migrate(actor.id, 'management', '');\n    grants().migrate(actor.id, 'member', " },
  { id: 'migration-adds-admin', what: '比对迁移又给第一次见到的人 admin（管理员只认授予之后不该再迁）', file: COMPARE, suites: [JUDGE],
    find: "    grants().migrate(actor.id, 'member', ", replace: "    grants().migrate(actor.id, 'admin', '');\n    grants().migrate(actor.id, 'member', " },
  { id: 'guest-without-expiry', what: '访客的授予可以没有期限', file: GRANT_SVC, suites: [PRESETS],
    find: "    if (EXPIRY_REQUIRED_ROLES.includes(g.role) && (g.expires_at === null || g.expires_at === undefined)) return refuse(", replace: "    if (false) return refuse(" },
  { id: 'ai-staff-to-person', what: 'AI 员工也能授予人', file: GRANT_SVC, suites: [PRESETS],
    find: "    if (NON_PERSON_ONLY_ROLES.includes(g.role) && p.kind === 'person') return refuse(", replace: "    if (false) return refuse(" },
  { id: 'domain-unclassified', what: '业务域清单漏了一个域（两边都不算）', file: ROLES, suites: [PRESETS],
    find: "'sop-run', 'summary', 'task-center',", replace: "'sop-run', 'task-center'," },
  { id: 'custom-approve-by-admin', what: '自定义角色的放行不核属主（口令管理员也能放行）', file: GRANT_ROUTES, suites: [CUSTOM],
    find: "    if (!actor.owner) return res.status(403).json({ error: 'owner_required', message: '带管理类或决定类权限的自定义角色只有属主能放行' });\n", replace: '' },
  { id: 'custom-pending-skipped', what: '口令管理员建带决定类的自定义角色直接生效（不等属主放行）', file: GRANT_ROUTES, suites: [CUSTOM],
    find: "    const pending = (shape.adminLevel || shape.decides || shape.business) && !actor.owner;", replace: "    const pending = false;" },
  { id: 'custom-ai-decide', what: '从 AI 员工复制出来的能加决定类', file: GRANT_ROUTES, suites: [CUSTOM],
    find: "    if (customRoles().descendsFrom(id, 'ai-staff') && shape.decides) return res", replace: "    if (false) return res" },
  { id: 'custom-ai-decide-one-level', what: '从 AI 员工复制的只看一层来源（复制两层就能加决定类）', file: GRANT_ROUTES, suites: [CUSTOM],
    find: "    if (customRoles().descendsFrom(id, 'ai-staff') && shape.decides) return res", replace: "    if (cur.based_on === 'ai-staff' && shape.decides) return res" },
  { id: 'custom-delete-in-use', what: '有授予在用的自定义角色也能删', file: GRANT_ROUTES, suites: [CUSTOM],
    find: "    if (using.length) return res.status(409)", replace: "    if (false) return res.status(409)" },
  { id: 'builtin-cli-extra', what: '本机命令行清单多列了一个今天要口令的管理面', file: BUILTINS_FILE, suites: [ZERO],
    find: "      'auth.me',\n      'cockpit.create',\n", replace: "      'auth.me',\n      'binding.list',\n      'cockpit.create',\n" },
  { id: 'acts-for-owner-dropped', what: '去掉「口令代属主行事」的登记', file: BUILTINS_FILE, suites: [ZERO],
    find: "      'attention.answer',\n      'change-request.approve',\n      'change-request.reject',\n      'mcp.access-approve',\n      'mcp.access-reject',\n", replace: '' },
  { id: 'integrity-not-separate', what: '被完整性门拦下的不单列，拿去和判定比', file: COMPARE, suites: [ZERO, JUDGE],
    find: "    if (old === 'deny' && crossMarked(req)) {", replace: "    if (false && old === 'deny' && crossMarked(req)) {" },
  { id: 'not-verdict-ignored', what: '不看「状态码不代表授权」的声明', file: COMPARE, suites: [ZERO, JUDGE],
    find: "    if (spec.statusNotVerdict) {", replace: "    if (false && spec.statusNotVerdict) {" },
  { id: 'refine-ignored', what: '不看路由按请求细分的动作', file: COMPARE, suites: [ZERO, JUDGE],
    find: "    const refined = declared?.refine?.find(", replace: "    const refined = undefined && declared?.refine?.find(" },
  { id: 'local-page-any-origin', what: '本机页面不看 Origin 是不是本站', file: COMPARE, suites: [ZERO],
    find: "      if (sameSiteOrigin(req)) return { actor: { type: 'builtin', name: 'local-page' } };", replace: "      return { actor: { type: 'builtin', name: 'local-page' } };" },
  // —— 夹具：假提供方不该在测试环境之外装得上 ——
  { id: 'fixture-preload-guard-removed', what: '预加载不看环境', file: PRELOAD, suites: [CONTRACT, SMOKE],
    find: "if (process.env.NODE_ENV !== 'test') {", replace: 'if (false) {' },
  { id: 'fixture-guard-removed', what: '夹具的函数不看环境', file: FAKE, suites: [CONTRACT],
    find: "  if (process.env.NODE_ENV !== 'test') throw new Error(", replace: '  if (false) throw new Error(' },
  // —— 站内管理员（docs/local-accounts.md P2）：持生效 owner / admin 授予（范围 *）的人是管理员 ——
  { id: 'grant-admin-ignored', what: '站内管理员：不认授予（持 admin 授予的人还不是管理员）', file: IDENTITY, suites: [LOCAL, GRANTS],
    find: "held = g && typeof g.heldAdmin === 'function' ? g.heldAdmin(viewer.sub) : null;", replace: 'held = null;' },
  { id: 'grant-admin-any-role', what: '站内管理员：任何角色、任何范围的生效授予都算管理员', file: GRANT_SVC, suites: [LOCAL, GRANTS],
    find: "g.scope === '*' && (g.role === 'owner' || (g.role === 'admin' && g.source !== 'migration'))", replace: 'true' },
  { id: 'grant-admin-ignores-state', what: '站内管理员：不看授予的状态和期限（待放行、收回、过期的还算）', file: GRANT_SVC, suites: [LOCAL],
    find: "const held = this.activeFor(principal, now).filter(",
    replace: "const held = (db.prepare('SELECT * FROM grants WHERE principal_id = ?').all(principal) as GrantRow[]).filter(" },
  { id: 'system-admin-sees-business', what: '系统管理员（只持 admin 授予）在业务域的路由上也算管理员（看得到事项全部）', file: INDEX, suites: [LOCAL, 'work-item-views-test.mjs'],
    find: "  if (marked.startsWith('grant-system:')) return !businessRoute(req);\n", replace: '' },
  { id: 'admin-grant-full-admin', what: 'admin 授予直接当完整管理员（admin 记真，业务面也认）', file: IDENTITY, suites: [LOCAL, 'work-item-views-test.mjs'],
    find: "if (held === 'admin') return { ...base, admin: false, systemAdmin: true };", replace: "if (held === 'admin') return { ...base, admin: true, adminBy: 'grant' };" },
  { id: 'grant-admin-actor-unmapped', what: '站内管理员的留痕对不回主体（不能停用自己、不能放行授给自己的就失守）', file: REQUEST_PERSON, suites: [LOCAL],
    find: 'return /^user:[^\\s]{1,160}$/.test(by) ? by : null;', replace: 'return null;' },
  { id: 'grant-admin-audit-as-odoo', what: '站内管理员的留痕写成口令（admin-token），对不回主体', file: INDEX, suites: [LOCAL],
    find: "  if (marked?.startsWith('grant:')) return marked.slice('grant:'.length); // 站内管理员：留痕记主体（user:<名>）\n", replace: '' },
  { id: 'system-admin-audit-as-odoo', what: '系统管理员的留痕写成口令（admin-token），对不回主体', file: INDEX, suites: [LOCAL],
    find: "  if (marked?.startsWith('grant-system:')) return marked.slice('grant-system:'.length); // 系统管理员：同样记主体\n", replace: '' },
  // 系统管理员的边界（docs/local-accounts.md 第 5 节）：系统面上也不能借道拿到业务
  { id: 'system-admin-unrouted-allowed', what: '对不上路由的（扩展直接挂、没报动作的）按非业务，系统管理员放行', file: INDEX, suites: [SYSADMIN],
    find: 'return !spec || !SYSTEM_DOMAINS.includes(domainOf(spec.action));', replace: 'return !!spec && !SYSTEM_DOMAINS.includes(domainOf(spec.action));' },
  { id: 'system-admin-unknown-domain-allowed', what: '域不认识的（扩展自己的域）按非业务，系统管理员放行', file: INDEX, suites: [SYSADMIN],
    find: 'return !spec || !SYSTEM_DOMAINS.includes(domainOf(spec.action));', replace: "return !spec || (!SYSTEM_DOMAINS.includes(domainOf(spec.action)) && domainOf(spec.action) !== 'synthetic-ext');" },
  { id: 'system-admin-not-marked', what: '认管理员时不标「只是系统管理员」（各管理接口不收紧）', file: INDEX, suites: [SYSADMIN],
    find: "  if (login?.startsWith('grant-system:')) markSystemAdminOnly(req);", replace: '' },
  { id: 'system-admin-touches-business-principal', what: '系统管理员能对业务侧的人动手（重置、绑定、停用）', file: ADMIN_TIER, suites: [SYSADMIN],
    find: "  if (!svc<GrantService>('grants').businessProtected(principal)) return null;", replace: '  return null;' },
  { id: 'system-admin-revokes-business', what: '系统管理员能收回业务侧主体的授予', file: GRANT_SVC, suites: [SYSADMIN],
    find: 'if (actor.systemOnly && this.businessProtected(g.principal_id, now))', replace: 'if (false)' },
  { id: 'system-admin-handles-business-grant', what: '系统管理员能经手给业务数据的授予（给自己控制的账号开业务）', file: GRANT_SVC, suites: [SYSADMIN],
    find: '    if (!actor.systemOnly) return null;\n', replace: '    return null;\n' },
  { id: 'system-admin-writes-token', what: '系统管理员能改管理口令', file: ADMIN_TOKEN_ROUTES, suites: [SYSADMIN],
    find: "if (marked && !marked.startsWith('grant-system:')) return true;", replace: 'if (marked) return true;' },
  { id: 'system-admin-adds-mcp-tools', what: '系统管理员能给 MCP 会话加工具', file: MCP_ROUTES, suites: [SYSADMIN],
    find: 'if (added.length && isSystemAdminOnly(req))', replace: 'if (false)' },
  { id: 'business-protected-active-only', what: '业务侧只看生效的授予（草稿、待放行的不算，系统管理员能先动手再等放行）', file: GRANT_SVC, suites: [SYSADMIN],
    find: "status IN ('draft', 'pending', 'active') AND (expires_at IS NULL OR expires_at > ?)\").all(principal, now)", replace: "status IN ('active') AND (expires_at IS NULL OR expires_at > ?)\").all(principal, now)" },
  { id: 'two-person-skips-first-tier', what: '第一档（普通员工这类）给业务数据的授予，起草的人能自己放行', file: GRANT_SVC, suites: [SYSADMIN],
    find: "if ((tier !== 'admin' || this.businessData(g.role)) && !actor.owner && mine) {", replace: "if (tier !== 'admin' && !actor.owner && mine) {" },
  { id: 'credentials-confirm-skipped', what: '凭据由系统管理员设置时，放行不要确认', file: GRANT_ROUTES, suites: [SYSADMIN],
    find: "if (cred && req.body?.confirm_credentials !== true) {", replace: 'if (false) {' },
  { id: 'system-admin-approves-mcp-access', what: '系统管理员能批准 MCP 访问申请', file: MCP_ROUTES, suites: [SYSADMIN],
    find: "    if (isSystemAdminOnly(req)) return void res.status(403).json({ error: 'system_admin_business_tools', message: 'MCP 工具都碰业务：系统管理员不能批准访问申请，要属主或完整的管理员' });\n", replace: '' },
  { id: 'mcp-creator-approves-own', what: '建会话的人能批自己会话的访问申请（整条不拦）', file: MCP_ROUTES, suites: [SYSADMIN],
    find: 'if (creator && creator === approver && !ownerNow)', replace: 'if (false)' },
  { id: 'mcp-owner-cannot-approve-own', what: '属主批不了自己建的会话的访问申请（只有一位属主时没人能批）', file: MCP_ROUTES, suites: [SYSADMIN],
    find: 'if (creator && creator === approver && !ownerNow)', replace: 'if (creator && creator === approver)' },
  { id: 'mcp-own-approval-any-admin', what: '批自己建的会话：进了管理门就放，不看现在还是不是属主', file: MCP_ROUTES, suites: [SYSADMIN],
    find: "const ownerNow = isActivePerson(approver) && svc<GrantService>('grants').isOwner(approver);", replace: 'const ownerNow = isActivePerson(approver);' },
  { id: 'mcp-own-approval-disabled-owner', what: '批自己建的会话：只看有没有属主授予，人停用了也放', file: MCP_ROUTES, suites: [SYSADMIN],
    find: "const ownerNow = isActivePerson(approver) && svc<GrantService>('grants').isOwner(approver);", replace: "const ownerNow = svc<GrantService>('grants').isOwner(approver);" },
  { id: 'system-admin-reveals-export', what: '系统管理员能取导出的真实值', file: 'server/src/routes/export-import.ts', suites: [SYSADMIN],
    find: "if (isSystemAdminOnly(req)) { res.status(403).json({ error: 'system_admin_reveal'", replace: "if (false) { res.status(403).json({ error: 'system_admin_reveal'" },
  { id: 'system-bind-not-marked', what: '系统管理员经 bind 绑的外部身份不记下', file: ROUTES, suites: [SYSADMIN],
    find: "    if (isSystemAdminOnly(req)) principals().markBoundBySystem(provider, externalId, actorPrincipal(actor) ?? actor);\n    console.log(", replace: '    console.log(' },
  { id: 'system-bind-batch-not-marked', what: '系统管理员经 bind-batch 绑的外部身份不记下', file: ROUTES, suites: [SYSADMIN],
    find: "        if (isSystemAdminOnly(req)) principals().markBoundBySystem(provider, externalId, actorPrincipal(actor) ?? actor);\n", replace: '' },
  { id: 'system-bind-not-flagged', what: '凭据提示不看系统管理员绑的外部身份', file: GRANT_ROUTES, suites: [SYSADMIN],
    find: "  if (b) return { username: `${b.provider}/${b.external_id}`, by: b.by, at: b.at, kind: 'bind' };", replace: '' },
  { id: 'business-side-cannot-approve-member', what: '业务侧放行不了给业务数据的普通档（只认管理员）', file: GRANT_SVC, suites: [SYSADMIN],
    find: "&& !(this.businessData(g.role) && managesIt())) return refuse(403, 'admin_required'", replace: ") return refuse(403, 'admin_required'" },
  { id: 'dept-lead-any-scope', what: '部门负责人放行不看范围（别的部门、全公司的也能放）', file: GRANT_SVC, suites: [SYSADMIN],
    find: "const managesIt = () => this.decidesBusinessIn(actor.principal, g.scope, now);", replace: "const managesIt = () => !!actor.principal && this.activeFor(actor.principal, now).some((x) => !!this.roleViews.get(x.role)?.businessDecide);" },
  { id: 'dept-lead-cannot-approve-business-tier', what: '部门负责人放行不了本部门的带业务写（部门成员）', file: GRANT_SVC, suites: [SYSADMIN],
    find: "!this.isBusinessSide(actor.principal, now) && !managesIt())", replace: "!this.isBusinessSide(actor.principal, now))" },
  { id: 'migration-admin-counts', what: '迁移来的 admin 授予也让人成系统管理员', file: GRANT_SVC, suites: [SYSADMIN],
    find: "(g.role === 'admin' && g.source !== 'migration')", replace: "g.role === 'admin'" },
  // —— 自己注册（docs/local-accounts.md P3）：只建账号、要核准 ——
  { id: 'signup-ignores-reserved', what: '注册不看已有同名的人（核准时必撞名，也能抢占别人的用户名）', file: LOCAL_SVC, suites: [LOCAL],
    find: 'if (taken || this.get(username, now)) return', replace: 'if (this.get(username, now)) return' },
  { id: 'signup-unthrottled', what: '注册不按来源限额', file: LOCAL_SVC, suites: [LOCAL],
    find: 'if (hits.length >= SIGNUP_MAX) {', replace: 'if (false) {' },
  { id: 'signup-confirm-unchecked', what: '注册不核对两次密码', file: LOCAL_SVC, suites: [LOCAL],
    find: "if (input.password !== input.confirm) return { ok: false, reason: 'invalid', message: '两次输的密码不一样。' };", replace: '' },
  { id: 'reject-bound-account', what: '已经对接的账号也能拒绝（删掉正在用的账号）', file: LOCAL_ROUTES, suites: [LOCAL],
    find: "if (principals().principalOf(PROVIDER, username)) throw new HttpError(409, '这个账号已经对接了，不能拒绝；要停用请用停用');", replace: '' },
  { id: 'signup-state-reusable', what: '注册不换 state（同一个表单 state 能反复交）', file: 'server/src/login-providers/local/index.ts', suites: [LOCAL],
    find: "    const fresh = sessions().rotateState('local', state);\n    if (!fresh) return stalePage();\n    const typedName", replace: "    const fresh = state;\n    const typedName" },
  // —— #1107 首片：既有分配席位标记个人助理（权限边界、总工拒绝、部分唯一索引、本人读回不越界、回滚开关） ——
  { id: 'assistant-mark-skips-lead-auth', what: '助理标记绕过负责人/管理层权限门', file: 'server/src/routes/teams.ts', suites: ['team-assistant-mark-test.mjs'],
    find: "    const actor = await leadOrAdmin(req, res, k);\n    if (!actor) return;\n    const r = teams().setAssistant(", replace: "    const actor: Actor = { by: 'mutated', principal: null };\n    const r = teams().setAssistant(" },
  { id: 'assistant-mark-allows-router', what: '允许把总工席位标为个人助理', file: 'server/src/services/team.ts', suites: ['team-assistant-mark-test.mjs'],
    find: "    if (seat.role === 'router') return refuse(422, 'router_not_assignable', '总工不能标为个人助理');\n", replace: '' },
  { id: 'assistant-mark-drops-unique-index', what: '去掉同人同节点助理部分唯一索引兜底', file: DB, suites: ['team-assistant-mark-test.mjs'],
    find: 'CREATE UNIQUE INDEX IF NOT EXISTS idx_seat_assign_assistant_per_host ON seat_assignments', replace: 'CREATE INDEX IF NOT EXISTS idx_seat_assign_assistant_per_host ON seat_assignments' },
  { id: 'assistant-mark-leaks-unmarked-seat', what: '「我的 AI 员工」对未标记席位也返回 assistant:true', file: 'server/src/routes/teams.ts', suites: ['team-assistant-mark-test.mjs'],
    find: '...(isAssistant(t.host, t.team, m.seat, m.seat_id) ? { assistant: true as const } : {}),', replace: 'assistant: true as const,' },
  { id: 'assistant-mark-ignores-rollback-write', what: 'WM_ASSISTANT_SEAT_MARK=off 时仍放行写入口', file: 'server/src/routes/teams.ts', suites: ['team-assistant-mark-test.mjs'],
    find: "    if (!teams().assistantMarkEnabled()) {\n      res.setHeader('Cache-Control', 'private, no-store');", replace: "    if (false) {\n      res.setHeader('Cache-Control', 'private, no-store');" },
  { id: 'assistant-mark-ignores-rollback-read', what: 'WM_ASSISTANT_SEAT_MARK=off 时「我的 AI 员工」仍泄露 assistant 标记', file: 'server/src/routes/teams.ts', suites: ['team-assistant-mark-test.mjs'],
    find: 'const assistantMarks = teams().assistantMarkEnabled()\n      ? teams().assignedTo(me).filter((a) => Number(a.assistant) === 1)\n      : [];', replace: 'const assistantMarks = teams().assignedTo(me).filter((a) => Number(a.assistant) === 1);' },
];

if (process.argv.includes('--list')) {
  // 一次写、写完再退出。逐行写完马上 process.exit，读的那头慢一点就丢掉后半截：Linux 上一小段输出占一整块缓冲，约 170 行就满（CI 上见过 237 行只到 172 行）
  await new Promise((done) => process.stdout.write(MUTANTS.map((m) => `${m.id}\t${m.file}\t${m.what}\n`).join(''), done));
  process.exit(0);
}
/** 那个文件里要找的那一句恰好一处；不是的写明是哪个变体 */
const stale = (m, text) => { const hits = text.split(m.find).length - 1; return hits === 1 ? '' : `变体 ${m.id} 过期了：${m.file} 里要找的那一句出现了 ${hits} 次（应为 1）`; };
if (process.argv.includes('--check')) {
  const lost = MUTANTS.map((m) => stale(m, readFileSync(join(ROOT, m.file), 'utf8'))).filter(Boolean);
  console.log(lost.join('\n') || `${MUTANTS.length} 个变体要找的那一句都在`);
  process.exit(lost.length ? 1 : 0);
}
const onlyArg = process.argv.indexOf('--only');
const ONLY = onlyArg >= 0 ? String(process.argv[onlyArg + 1] ?? '').split(',').filter(Boolean) : null;
if (ONLY) {
  const unknown = ONLY.filter((id) => !MUTANTS.some((m) => m.id === id));
  if (unknown.length || !ONLY.length) { console.error(`--only：没有这些变体：${unknown.join('、') || '（空）'}`); process.exit(2); }
}
const SELECTED = ONLY ? MUTANTS.filter((m) => ONLY.includes(m.id)) : MUTANTS;

const shardArg = process.argv.indexOf('--shard');
let SHARD = null;
if (shardArg >= 0) {
  try {
    SHARD = parseShardSpec(process.argv[shardArg + 1]);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
}
const SKIP_BASELINE = process.argv.includes('--skip-baseline');
if (SKIP_BASELINE && (!SHARD || SHARD.index <= 1)) {
  console.error('--skip-baseline 仅允许配合 --shard k/N（k > 1）使用，1 号分片或非分片运行必须执行基线自检');
  process.exit(2);
}

// #1532：按改动路径选（只在传了 --select-from 且没用 --only 时启用）。规则见 lib/identity-mutation-scope.mjs：默认全量。
// null = 全量（原样跑）；[] = 改动能确定与身份无关，不跑变体，只跑「没改过的副本」基线。
// 白名单外的路径一律全量，所以现在实际只会得到这两种结果之一；判定强度不变——被选中的每个变体照旧必须变红。
const selectFromArg = process.argv.indexOf('--select-from');
const PATH_SCOPED = selectFromArg >= 0 && ONLY === null;
const RUN = (() => {
  if (!PATH_SCOPED) return SELECTED;
  const changed = readChangedFiles(String(process.argv[selectFromArg + 1] ?? ''));
  const picked = selectMutantsForChanges(changed ?? [], MUTANTS);
  const run = picked === null ? MUTANTS : picked;
  console.log(`#1532 按路径选变体：改动文件 ${changed === null ? '取不到' : changed.length + ' 个'} → ${picked === null ? '全量' : '都和身份无关，只跑没改过的副本'}（共 ${MUTANTS.length} 个变体）`);
  return run;
})();
// --only is a bounded debug run: prove the exact suites its selected mutants use, not unrelated suites.
// The unfiltered integration run retains all original nine baseline suites.
const BASELINE_SUITES = orderSuitesByWeight(
  ONLY ? [...new Set(SELECTED.flatMap(m => m.suites))] : [CONTRACT, SERVICE, FOLD, SMOKE, FEISHU, OFFBOARD, GRANTS, JUDGE, ZERO],
);
const SHARD_RUN = SHARD
  ? assignShard(RUN, SHARD.index, SHARD.total, { shardOneHeadroom: estimateBaselineHeadroom(BASELINE_SUITES, JOBS) })
  : orderMutantsByWeight(RUN);
if (SHARD) {
  console.log(`#1532 分片 ${SHARD.index}/${SHARD.total}：本片负责 ${SHARD_RUN.length}/${RUN.length} 个变体${SKIP_BASELINE ? '（基线由 1 号分片负责）' : ` + ${BASELINE_SUITES.length} 套基线`}`);
}

/** 一棵副本目录树：server/src 和 scripts 是真抄的，别的都链回本仓库。 */
function plant(name, mutant) {
  const tree = join(OUT, name);
  mkdirSync(join(tree, 'server'), { recursive: true });
  const link = (from, to) => symlinkSync(from, to, statSync(from).isDirectory() ? 'junction' : 'file');
  for (const n of readdirSync(ROOT)) if (!['server', 'scripts', 'tmp'].includes(n) && !n.startsWith('.')) link(join(ROOT, n), join(tree, n));
  cpSync(join(ROOT, 'scripts'), join(tree, 'scripts'), { recursive: true });
  for (const n of readdirSync(join(ROOT, 'server'))) if (!['src', 'data'].includes(n) && !n.startsWith('.')) link(join(ROOT, 'server', n), join(tree, 'server', n));
  cpSync(join(ROOT, 'server', 'src'), join(tree, 'server', 'src'), { recursive: true });
  if (mutant) {
    const file = join(tree, mutant.file);
    const text = readFileSync(file, 'utf8');
    const lost = stale(mutant, text);
    if (lost) throw new Error(lost);
    writeFileSync(file, text.replace(mutant.find, () => mutant.replace));
  }
  return tree;
}

// 每一套在自己的进程组里跑（detached）。套件结束之后（包括超时、自己崩了、没收好它起的实例），把整组收掉，
// 确认都退出了再删副本：不然实例还在往副本里写，删目录会撞上（ENOTEMPTY）
const groups = new Set();
const children = new Map();
const WIN = process.platform === 'win32';
const groupAlive = (pgid) => { try { process.kill(-pgid, 0); return true; } catch { return false; } };
async function reap(pgid) {
  if (WIN) { const child = children.get(pgid); if (child) killTestTreeSync(child); }
  else { try { process.kill(-pgid, 'SIGKILL'); } catch { /* 组里已经没有进程了 */ } }
  for (let i = 0; i < 100 && groupAlive(pgid); i++) await new Promise((r) => setTimeout(r, 50));
  if (groupAlive(pgid)) console.warn(`  ⚠ 进程组 ${pgid} 5 秒内没退干净（不影响结果）`);
  groups.delete(pgid);
  children.delete(pgid);
}
process.on('exit', () => { for (const g of groups) { if (WIN) { try { killTestTreeSync(children.get(g)); } catch { /* exit cleanup failure is retained by parent status */ } } else { try { process.kill(-g, 'SIGKILL'); } catch { /* 已退出 */ } } } });
/** 删副本：带重试；还是删不掉只打一行警告，不把检查全过的结果改成失败 */
function removeTree(dir) {
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
  catch (e) { console.warn(`  ⚠ 临时目录没删干净（不影响结果）：${dir}：${e?.code ?? e?.message ?? e}`); }
}

// 每个套件的墙钟上限。缺省 5 分钟对其余套件够用（时间最长的 grants-smoke 约 40 秒）；
// judgment-compare-zero-test.mjs 例外：它自己不干活，整个回放（route-replay-test.mjs）都得在它一个进程里跑完。
// CI 上实测 297 秒（09:30:35→09:35:32），离 5 分钟只差 3 秒——等于把「正常跑完」和「超时被杀」压在同一根线上，
// 机器一忙就被 SIGKILL，再被 broken() 判成「没跑成（不算变红）」，和真正的检查不过混在一起（#1460）。
// 本机（12 核、负载约 3）实测超过 12 分钟还没跑完，所以给到 25 分钟，留足慢机器与负载的余量。
const SUITE_TIMEOUT_MS = { 'judgment-compare-zero-test.mjs': 25 * 60 * 1000 };
const DEFAULT_SUITE_TIMEOUT_MS = 5 * 60 * 1000;

// 跑的是副本里的脚本：夹具也在副本里，改坏夹具的变体才作数
const run = (script, tree) => new Promise((done) => {
  const child = spawnTestTree(process.execPath, [join(tree, 'scripts', script), '--root', tree], { cwd: tree, stdio: ['ignore', 'pipe', 'pipe'] });
  if (child.pid) { groups.add(child.pid); children.set(child.pid, child); }
  const out = [], err = [];
  child.stdout.on('data', (b) => out.push(b));
  child.stderr.on('data', (b) => err.push(b));
  // 超时：整组杀掉（不只是套件本身）
  const timeoutMs = SUITE_TIMEOUT_MS[script] ?? DEFAULT_SUITE_TIMEOUT_MS;
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; if (WIN) killTestTreeSync(child); else { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* 已退出 */ } } }, timeoutMs);
  child.on('close', (code) => {
    clearTimeout(timer);
    const result = testTreeResult(child, code);
    // 被本脚本的超时杀掉的，说清楚是超时（不是「实例没起来」），读日志的人才知道该加时限还是查别处
    const note = timedOut ? `\n被杀：超过上限 ${Math.round(timeoutMs / 60000)} 分钟\n` : '';
    const r = { status: typeof result.code === 'number' ? result.code : null, stdout: Buffer.concat(out).toString('utf8') + note, stderr: Buffer.concat(err).toString('utf8') + (result.error || '') + note };
    reap(child.pid).then(() => done(r));
  });
});
const failedLines = (r) => r.stdout.split('\n').filter((l) => l.trim().startsWith('✗')).map((l) => l.trim().slice(2).split('（')[0].split(' → ')[0]);
/** 脚本自己没跑成（实例没起来、超时、崩了），不是「有检查没过」：这种不算变红 */
const broken = (r) => r.status !== 0 && (r.status !== 1 || failedLines(r).length === 0 || r.stdout.includes('没跑完'));
/** 没跑成（实例没起来、超时，多半是机器忙）就再跑，最多共 3 次；都没跑成，交给调用方当作失败 */
async function runTwice(script, tree) {
  let r = await run(script, tree);
  for (let i = 1; i < 3 && broken(r); i++) r = await run(script, tree);
  return r;
}
async function pool(items, size, work) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await work(items[i]); } }));
  return out;
}
const tailOf = (r) => (r.stdout + r.stderr).trim().split('\n').slice(-8).join('\n');

let bad = 0;
const note = (ok, text, detail = '') => { if (!ok) bad++; console.log(`  ${ok ? '✓' : '✗'} ${text}`); if (!ok && detail) console.log(detail); };
const fmtSec = (ms) => `${(ms / 1000).toFixed(1)}s`;
removeTree(OUT);
try {
  // 绿：没改过的副本，所有基线套件都过。先证明「抄一份」这件事本身不会把测试弄红。
  // #1532：按权重重到轻并行跑（最慢的 judgment-compare-zero-test 立即启动，其余套重叠在其窗口内）。
  if (!SKIP_BASELINE) {
    const clean = plant('unchanged', null);
    let baseDone = 0;
    await pool(BASELINE_SUITES, JOBS, async (script) => {
      const started = Date.now();
      const r = await runTwice(script, clean);
      baseDone += 1;
      note(r.status === 0, `[基线 ${baseDone}/${BASELINE_SUITES.length} · ${fmtSec(Date.now() - started)}] 没改过的副本：${script} 通过`, r.status === 0 ? '' : tailOf(r));
    });
    removeTree(clean);
  }
  // 红：每个变体，指定的每一套都必须失败，并且是因为有检查没过（不是脚本自己没跑成）。
  // #1532 方案 B：每个变体完成即刻写出结果行（含进度与耗时），不再缓冲到结束才刷出。
  let done = 0;
  if (SHARD_RUN.length > 0) {
    await pool(SHARD_RUN, JOBS, async (m) => {
      const started = Date.now();
      const tree = plant(m.id, m);
      const runs = [];
      for (const script of m.suites) runs.push({ script, r: await runTwice(script, tree) });
      removeTree(tree);
      done += 1;
      const elapsed = fmtSec(Date.now() - started);
      for (const { script, r } of runs) {
        const caught = failedLines(r);
        const red = r.status === 1 && caught.length > 0 && !broken(r);
        note(red, `[${done}/${SHARD_RUN.length} · ${elapsed}] ${m.id}（${m.what}）：${script} ${red ? `变红，${caught.length} 项没过，如「${caught[0]}」` : broken(r) ? '没跑成（不算变红）' : '还是绿的：没被抓住'}`, red ? '' : tailOf(r));
      }
    });
  }
} finally {
  removeTree(OUT);
}
const shardTag = SHARD ? `（分片 ${SHARD.index}/${SHARD.total}）` : '';
console.log(bad ? `identity-seam-mutation${shardTag}: ${bad} 处不符合预期（有变体没被抓住，或者没改过的副本不绿）`
  : RUN.length === 0 ? `identity-seam-mutation${shardTag}: 本次改动与身份无关，没跑变体；${SKIP_BASELINE ? '基线由 1 号分片核验' : '没改过的副本全绿'}（全量共 ${MUTANTS.length} 个，main 上照跑）`
  : `identity-seam-mutation${shardTag}: ${SHARD_RUN.length} 个变体全部被抓住，${SKIP_BASELINE ? '基线由 1 号分片核验' : '没改过的副本全绿'}${ONLY || PATH_SCOPED || SHARD ? `（总选定 ${RUN.length} / 全量 ${MUTANTS.length} 个）` : ''}`);
process.exit(bad ? 1 : 0);
