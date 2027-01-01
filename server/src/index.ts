// 对外断开（WM_OUTBOUND=off）的闸必须最先装上：之后引入的模块一开套接字就要经过它
import { scopeView } from './grant-scope-view.ts';
import { outboundOff, noteBlocked, outboundStatus, verifyOutboundGate } from './outbound-gate.ts';
// 启动闸也要赶在装服务（context.ts）之前拉上：后台任务（事项回填）等启动自检通过再开始
import './startup-gate-hold.ts';
import { startupPassed } from './startup-gate.ts';
import express from 'express';
import { SENSITIVE_QUERY_KEYS, createPortalAccess, isCredentialed, isInternalTarget, loginsOf, newOdooEntries, parseAccessInput } from './portal-access.ts';
import { skillSnapRel } from './skill-snap-path.ts'; // #183/#810：写快照与导入脚本同一个函数
import type { PrincipalService } from './services/principal.ts';
import { createStartupSecurityProbe, isStartupProbeRequest, TEST_ENV_WAITS } from './startup-security-self-probe.ts';
import { decisionCardsByPersonSelfCheck } from './attention-providers.ts';
import { delegatedTool } from './services/delegated-bench.ts';
import { ASK_TOOL_NAMES, ASK_TOOL_NOT_GRANTABLE } from './ask-mcp-tools.ts';
import { DELEGATED_ONLY_NAMES, DELEGATED_ONLY_NOT_GRANTABLE, delegatedOnlyGranted, runDelegatedOnly } from './delegated-tools.ts';
import { clientIp, createLoginGate, loginGateMode, trustedProxies, trustedProxyCheck } from './login-gate.ts';
import { identity, sourceDown } from './identity.ts';
import { warnOffboardedOdoo } from './retired-env.ts';
import { requestPerson, hasLoginCredential } from './request-person.ts';
import { countSubmission, countSubmitterTicket } from './services/submission-counts.ts';
import { renewalSelfCheck, sealSelfCheck } from './services/login-session.ts';
import { serveAppHtml } from './app-html.ts';
import { initSubmitterTickets, issueSubmitterTicket, selfCheckSubmitterTickets, submitterFromTicket } from './submitter-ticket.ts';
import { initializeTaskCenter, taskCenterSteps, taskView, taskListView, taskCenterPolicy } from './task-center.ts';
import { recordAppDataEvent, cancelTaskCenterDeliveries, kickWorkbenchEvents, startWorkbenchEventWorker, registerWorkbenchEventRoutes } from './workbench-events.ts';
import cors from 'cors';
import { createPortalObservation } from './portal-observation.ts';
import { addressesPublicMarketHttps, allSurfaceServers, drainSurfaces, marketAliasOrigins, marketPublicOrigin, browserMarked, originIsThisSurface, publicBusinessConfirmationOrigin, rawLoopback, registerSurface, surfaceOf, surfacePorts, surfaceUrl } from './surfaces.ts';
import { createProxyMiddleware } from 'http-proxy-middleware';
import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createReadStream, createWriteStream } from 'node:fs';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { spawn } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { dirname, join, posix, extname, relative, sep as pathSep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import multer from 'multer';
import { svc } from './context.ts';
import { SYSTEM_DOMAINS, domainOf } from './roles.ts';
import { markSystemAdminOnly } from './admin-tier.ts';
import type { HttpService } from './http.ts';
import { registerTypeRoutes } from './routes/types.ts';
import { registerCockpitRoutes } from './routes/cockpits.ts';
import { cockpitAccess } from './cockpit-access.ts';
import { registerCookieRoutes } from './routes/cookies.ts';
import { registerStatsRoutes } from './routes/stats.ts';
import { registerDesignTokenRoutes } from './routes/design-tokens.ts';
import { registerOaSwitcherRoutes } from './routes/oa-switcher.ts';
import { oaSwitcherOn } from './services/oa-switcher.ts';
import { registerAgentCardRoutes } from './routes/agent-card.ts';
import { registerSummaryRoutes } from './routes/summary.ts';
import { registerContentObservationRoutes } from './routes/content-observation.ts';
import { registerAuthViewerRoutes } from './routes/auth-viewer.ts';
import { registerPrincipalRoutes } from './routes/principals.ts';
import { registerLocalAccountRoutes } from './routes/local-accounts.ts';
import { loadRoleDeclarations, registerGrantRoutes } from './routes/grants.ts';
import { installBuiltinJudge } from './judgment.ts';
import { actorResolver, compareConfig, mountJudgmentCompare } from './judgment-compare.ts';
import { rememberRefusal, rememberUnavailable } from './knowledge-remember.ts';
import { checkEnforce, enforceConfig, enforceGate, type EnforceConfig } from './judgment-enforce.ts';
import { registerAttentionRoutes } from './routes/attention.ts';
import { registerWorkItemRoutes } from './routes/work-items.ts';
import { registerWorkItemAttachmentRoutes } from './routes/work-item-attachments.ts';
import { registerRosterRoutes } from './routes/a2a-roster.ts';
import { registerNodeDecisionRoutes } from './routes/node-decisions.ts';
import { registerNodeSessionRoutes } from './routes/node-sessions.ts';
import { registerRoomRoutes } from './routes/rooms.ts';
import { SESSION_AGENT_TOOLS } from './session-agent-mcp-tools.ts';
import { OWNER_LESSON_TOOLS } from './owner-lesson-mcp-tools.ts';
import { SESSION_DRAFT_TOOLS } from './session-draft-mcp-tools.ts';
import { KNOWLEDGE_TREE_TOOLS } from './knowledge-tree-mcp-tools.ts';
import { callKnowledgeTreeTool } from './knowledge-tree-mcp-dispatch.ts';
import type { SessionAgentService } from './services/session-agents.ts';
import type { OwnerLessonService } from './services/owner-lessons.ts';
import { deliverSelfCheck } from './services/session-deliver.ts';
import { letsSelfCheck } from './services/session-lets.ts';
import { roomsSelfCheck } from './services/rooms.ts';
import type { SessionDraftService } from './services/session-drafts.ts';
import { registerSettingsRoutes } from './routes/settings.ts';
import { settingsViewsLeak } from './settings-view.ts';
import { registerAdminTokenRoutes } from './routes/admin-token.ts';
import { registerBindingRoutes } from './routes/bindings.ts';
import { registerA2aPeerRoutes } from './routes/a2a-peers.ts';
import { decisionCardCounts } from './a2a/decision-card-inbound.ts';
import { registerA2aDirectRoutes } from './routes/a2a-direct.ts';
import { registerSeatTokenRoutes } from './routes/seat-token.ts';
import { recordMcpDownloadTicketIssuance } from './issuance-read-scope.ts';
import { AppReadGrantLedger } from './app-read-grants.ts';
import { createAppReadGrantsShadow, Config as AppReadGrantsConfig } from './app-read-grants-shadow.ts';
import { seatTokenSession } from './services/seat-tokens.ts';
import { registerA2aOutboundRoutes } from './routes/a2a-outbound.ts';
import { registerExportImportRoutes } from './routes/export-import.ts';
import { registerTeamRoutes } from './routes/teams.ts';
import { registerRelationRoutes } from './routes/relations.ts';
import { registerAreaRoutes } from './routes/areas.ts';
import { registerAreaAccessRoutes } from './routes/area-access.ts';
import type { AreaAccessService } from './services/area-access.ts';
import { registerReportDimensionRoutes } from './routes/report-dimensions.ts';
import { personalTokenAdmission, personalTokenOf, registerPersonalTokenRoutes } from './routes/owner-personal-tokens.ts';
import { assistantMarkEnabledFromEnv, rosterStaleMinutesFromEnv, type TeamService } from './services/team.ts';
import { proposalTtlDaysFromEnv, rosterGoneHoursFromEnv, type RelationProposalService } from './services/relation-proposal.ts';
import { registerAccessRoutes } from './routes/access.ts';
import { registerLoginFlowRoutes } from './routes/login-flows.ts';
import { registerLoginGateRoutes } from './routes/login-gate.ts';
import { registerWorkbenchRoutes } from './routes/workbenches.ts';
import { registerSpaFallbackRoute } from './routes/spa-fallback.ts';
import { webAssets } from './web-assets.ts';
import { registerSopPageRoutes } from './routes/sop-page.ts';
import { registerLoginEventRoutes } from './routes/login-events.ts';
import { registerTaskRoutes } from './routes/tasks.ts';
import { benchViewsConfig, registerBenchViewRoutes, BENCH_ROWS_PATH } from './routes/bench-views.ts';
import { registerKnowledgeRoutes } from './routes/knowledge.ts';
import { registerOwnerChoiceRoutes } from './routes/owner-choices.ts';
import { registerOwnerLessonRoutes } from './routes/owner-lessons.ts';
import { registerKnowledgeTreeRoutes } from './routes/knowledge-tree.ts';
import { BENCH_TOOL_NAMES, BENCH_GRANT_RE } from './bench-mcp-tools.ts';
import { setRowImageRetention, setRetirePurgeAfterMs } from './services/bench-store.ts';
import { BenchToolScopeError, benchGrantsOf, benchRequestOfSession, benchRequestsOf, benchRefusalReason, benchToolTarget, hasBenchGrant, requestBenchTools, runBenchTool } from './services/bench-mcp.ts';
import { outcomeOf, requestTtlConfig, requestTtlHours, setRequestTtlHours } from './services/request-ttl.ts';
import { checkBenchImageRateLimit, ingestBenchImage, lookupExistingBenchImage, parseImageIngestSha256, validateOptionalFilename, type ImageIngestConfig } from './services/bench-image-ingest.ts';
import { IMAGE_LIMITS } from './bench-image.ts';
import { benchOfCard, captureBenchStorageFence, getBench, resolveBenchRef } from './services/bench-registry.ts';
import { ownUseRef, pendingLinkError } from './services/bench-card-health.ts';
import { cardDeleterOf, checkCardDeletable, deleteCardWithBench, type CardDeleter } from './bench-card-delete.ts';
import { BenchError } from './bench-query.ts';
import { registerChangeRequestRoutes } from './routes/change-requests.ts';
import { registerPersonDelegationRoutes } from './routes/person-delegations.ts';
import { registerSopStateRoutes, registerSopSpaceRoutes } from './routes/sops.ts';
import { registerTaskReadRoutes, registerTaskControlRoutes } from './routes/task-center.ts';
import { registerSkillRoutes } from './routes/skills.ts';
import { startSkillShadowCatchUp } from './skill-shadow.ts';
import { registerMcpRoutes } from './routes/mcp.ts';
import { registerRemoteAllowRoutes } from './routes/remote-allow.ts';
import { registerAppRoutes, registerAppLifecycleRoutes } from './routes/apps.ts';
import { registerAppDataRoutes, appDataReadMode, rowIdParam, staleOnlyParam, type AppDataReadMode } from './routes/app-data.ts';
import { registerSopRunFileRoutes } from './routes/sop-run-files.ts';
import { registerSopRunLifecycleRoutes, sopRunWriteMode, type SopRunWriteMode } from './routes/sop-run-lifecycle.ts';
import { registerMcpRestRoutes } from './routes/mcp-rest.ts';
import { registerCapabilityRoutes } from './routes/capabilities.ts';
import { registerReportGovernanceRoutes } from './routes/report-governance.ts';
import { governanceCatalog, governanceForbidden, GOVERNANCE_PROPOSE, GOVERNANCE_RESULT, proposeReportGovernance, resultReportGovernance } from './services/report-governance.ts';
import { capability, capabilityIndex, capabilityBrief, capabilityDetail, capabilityDenied, executeCapability, type CapabilityChannel, type CapabilityDeclaration } from './capabilities.ts';
import { registerAppsStaticRoutes } from './routes/apps-static.ts';
import { managementGrantHolders } from './work-item-access.ts';
import { registerHealthRoutes } from './routes/health.ts';
import { readBuildInfo } from './build-info.ts';
import { clientInfoOf, currentRequest, rememberClientInfo, transportIdOf, withRequest } from './mcp-transport-registry.ts';
import { registerMcpProtocolRoutes } from './routes/mcp-protocol.ts';
import { registerSopRunControlRoutes } from './routes/sop-run-control.ts';
import { registerSopRunAccessRoutes } from './routes/sop-run-access.ts';
import type { WorkbenchService } from './services/workbench.ts';
import { workItemStuckHoursFromEnv, type WorkItemService } from './services/work-item.ts';
import type { SopService } from './services/sop.ts';
import { inAccessRequestTx, insertSkillSearchAudit, type McpService } from './services/mcp.ts';
import { insertMcpChangeRequest, mcpChangeRequestsByStatus, type ChangeRequestService } from './services/change-request.ts';
import type { TaskCenterService } from './services/task-center.ts';
import { allowNotifyBindings, insertAllowSnapshot, latestAllowSnapshot, type RemoteAllowService } from './services/remote-allow.ts';
import { deleteSkillRows, insertDownloadTicket, markSkillVersionShadowSkipped, purgeDownloadTicketsExpiredBefore, SkillService } from './services/skill.ts';
import { appVersionTotalBytes, type AppService } from './services/app.ts';
import { Config as AppDataConfig, type AppDataService } from './services/app-data.ts';
import type { GrantService } from './services/grant.ts';
import type { CookieService } from './services/cookie.ts';
import type { CockpitService } from './services/cockpit.ts';
import { ADMIN_TOKEN_KEY, markWmSkillsRebuilt, settingValue, type SettingService } from './services/setting.ts';
import type { BindingService } from './services/binding.ts';
import { recordLayerFsShadowOutcome, recordLayerFsSkillShadowOutcome } from './services/layerfs-shadow.ts';
import { db, getSettings, dataDir, appendOnlySelfCheck, rowToWorkbench, type WorkbenchRow, type TypeRow, type CockpitRow, type PanelConfig, type AppRow, type AppVersionRow, type SopRunRow } from './db.ts';
(globalThis as any).__wmDb = db; // #94 v3 S1：tasks.ts 直读 change_requests 桥
import { assertHttpUrl, composeProbeUrl, probe } from './health.ts';
import { HttpError } from './errors.ts';
import { designStandard } from './design-standard.ts';
import { mountVault } from './vault-api.ts';
import { expectedSha256, uploadIntegrity, type UploadIntegrity } from './upload-integrity.ts';
import { UploadTickets, UPLOAD_TICKET_TTL_MS, type UploadTicket } from './upload-tickets.ts';
import { AppDlTickets } from './app-dl-tickets.ts';
import { DownloadTickets, DOWNLOAD_TICKET_TTL_MS, DOWNLOAD_TICKET_USES_DEFAULT, DOWNLOAD_TICKET_USES_MAX, type DownloadTicket } from './download-tickets.ts';
import { uploadNameOk, UPLOAD_NAME_INVALID } from './upload-file-name.ts';
import { loadConfig } from './config.ts';
import { knowledgeStartupLine, knowledgeStartupState } from './knowledge-startup.ts';
import { Config as KnowledgeConfig } from './services/knowledge.ts';
import { Config as SessionPolicyConfig, sessionRenewal, type SessionLife } from './session-policy.ts';
import { createWorkbenchVars, dropWorkbenchVars, mcpVarsGet, mcpVarsSet, workbenchIdOf, reportHotVarKeys, reportHotPending, setVarsStoreMode, startHotVarsFlush, flushHotVars, Config as VarsConfig } from './workbench-vars.ts';
import { registerWorkbenchVarsRoutes } from './routes/workbench-vars.ts';
import { AdmissionError, admitUrl, analyzeUrl, auditAllow, auditDeny, checkHealthPath, checkTypeHealthPath, legacyGaps, loadAllowPolicy, markAuditChannelFailed, sameTarget, type AllowPolicy } from './url-admission.ts';
import { parse as parseYaml } from 'yaml';
import { startRedis, redisHealthy, redisConfigured, runStateRestore, runStateRead, runStateRetire, type RunStateRead } from './redis.ts';
import { createRunCheckpoints } from './sop-state-checkpoints.ts';
import { duplicateNode8s } from './services/a2a-handles.ts';
import { adminTokenFromEnv, envAdminTokenFingerprint } from './admin-token-env.ts';
import { adminTokenOk, buildAgentCard, a2aKeyPath, sopNode8, memberProvenanceMode, setMemberProvenance, progressReceiptsMode, setProgressReceipts, teamRosterMode, setTeamRoster, directedSeatsMode, setDirectedSeats, a2aSendOutbound, formatA2aReceipt, marketOriginClaim, marketPublicUrl, MARKET_TEAM } from './a2a.ts';
import type { IncomingMessage } from 'node:http';
import { a2aHealth } from './a2a/health.ts';
import { followupRateLimit } from './a2a/receipt-inbound.ts';
import { cardCooldownMs, createDirectSigVerifier, directSigBodyMode, directSigMode, type DirectSigMode } from './a2a-direct-sig.ts';
import { isInsideRoot } from './path-inside.ts';

const here = dirname(fileURLToPath(import.meta.url));
const http = svc<HttpService>('http'); // HTTP 服务持有 Express 应用；域模块经它注册路由（注册可撤销）
const app = http.expressApp(); // 全局中间件、监听和还没搬走的路由，照旧直接用应用本身
// 测试环境（NODE_ENV=test）等得久一点：只拉长等待，判定不变；生产照旧 1.5 秒一条、等监听 10 秒
const startupSecurity = createStartupSecurityProbe(process.env.NODE_ENV === 'test' ? { ...TEST_ENV_WAITS } : {});
app.use(startupSecurity.middleware); // #326: before parsers, content dispatch and every business route
// 阶段六 6c：判定事件的内置监听器（六步）；并行比对（WM_JUDGMENT_COMPARE，缺省关）在应答结束之后算新结论、和旧结论比，不改应答
installBuiltinJudge();
let judgmentEnforce: EnforceConfig = { domains: null };
{
  let cfg: ReturnType<typeof compareConfig>;
  try { cfg = compareConfig(); } catch (e) { console.error(`[judgment] 拒绝启动：${(e as Error).message}`); process.exit(1); }
  const compareDeps = { adminTokenOk: (req) => adminTokenCheck(req.headers['x-admin-token'] as string | undefined), skip: isStartupProbeRequest, facts: () => ({ adminTokenSet: adminTokenFromEnv() || dbAdminTokenSet() }) };
  const actorOf = actorResolver({ ...compareDeps, requestPrincipal: (req) => personalTokenOf(req)?.principal });
  mountJudgmentCompare(app, cfg, compareDeps, actorOf);
  // 阶段六 6d：判定切换的开关（WM_JUDGMENT_ENFORCE，缺省空 = 不切）。要在注册任何路由之前装门；写法不对、比对没开：拒绝启动
  let enforce: EnforceConfig;
  try { enforce = enforceConfig(cfg.on); } catch (e) { console.error(`[judgment] 拒绝启动：${(e as Error).message}`); process.exit(1); }
  judgmentEnforce = enforce;
  if (enforce.domains) {
    http.setGate(enforceGate(enforce, actorOf, compareDeps.facts));
    console.log(JSON.stringify({ source: 'judgment', event: 'enforce', domains: enforce.domains === 'all' ? 'all' : [...enforce.domains], at: new Date().toISOString() }));
  }
}
// 数据视图的入口（WM_BENCH_VIEWS=on|off，缺省 on）：显式 off 时每条路由都直接回 404。值不合法拒绝启动
const BENCH_VIEWS = (() => { try { return benchViewsConfig(); } catch (e) { console.error(`[bench-views] 拒绝启动：${(e as Error).message}`); process.exit(1); } })();
// 权限申请（MCP 工具的、台的）没人处理的总期限（WM_BENCH_REQUEST_TTL_HOURS，缺省 72，1～720 小时）：启动时读一次，不合法拒绝启动
setRequestTtlHours((() => { try { return requestTtlConfig(); } catch (e) { console.error(`[bench-views] 拒绝启动：${(e as Error).message}`); process.exit(1); } })());
// #1015 退役态数据集的物理清理保留期：与 WM_BENCH_VIEWS 同一处配置读一次（缺省 null=通道停用，待属主裁定），随 workerData 递进台库线程
setRetirePurgeAfterMs(BENCH_VIEWS.retirePurgeAfterMs);
// #1456 行级前像保留期：同一处配置读一次，递进台库线程
setRowImageRetention(BENCH_VIEWS.rowImageRetention);
// 工作台的常量、变量存在哪（WM_VARS_STORE：main / shadow / bench，缺省 main）。不合法拒绝启动；起来时报一次已有的 hot. 开头的键
setVarsStoreMode((() => { try { return loadConfig(VarsConfig).store; } catch (e) { console.error(`[vars] 拒绝启动：${(e as Error).message}`); process.exit(1); } })());
reportHotVarKeys();
// 台的提交记录和附件存在哪（WM_APP_DATA_STORE：main / shadow / bench，缺省 main）。不合法拒绝启动
svc<AppDataService>('appData').setMode((() => { try { return loadConfig(AppDataConfig).store; } catch (e) { console.error(`[app-data] 拒绝启动：${(e as Error).message}`); process.exit(1); } })());
reportHotPending(); // 上一个 bench 档进程留在 Redis 里没落盘的高频变量：不是 bench 档时醒目报一次
startHotVarsFlush(); // 高频变量（hot. 开头的键）每 30 秒落一次台库；只在 bench 档、配了 Redis 时有活
// 全站登录门（WM_LOGIN_GATE=enforce|off，缺省 off）：紧跟启动自检门，早于内容分发、解析器、静态资源、SPA 回落和各路由。
// 依赖都是函数声明或请求期才取的值（提升/闭包），这里只建不调。值不合法拒绝启动（同 MCP_GATEWAY #284）
const LOGIN_GATE_MODE = loginGateMode();
if (!LOGIN_GATE_MODE) {
  console.error('[login-gate] 拒绝启动：WM_LOGIN_GATE 只接受 enforce / off / 不设（当前值无法识别，不按关处理）');
  process.exit(1);
}
// 读台数据与附件的守卫（WM_APP_DATA_READ=enforce|warn，缺省 enforce）：启动时读一次，不合法拒绝启动
const APP_DATA_READ: AppDataReadMode = (() => {
  try { return appDataReadMode(process.env.WM_APP_DATA_READ); } catch (e) { console.error(`[app-data] 拒绝启动：${(e as Error).message}`); process.exit(1); }
})();
if (APP_DATA_READ === 'warn') console.warn('[app-data] WM_APP_DATA_READ=warn：没有台令牌、不是管理员的读照旧放行，只计数留痕（上线过渡用，过渡完设回 enforce）');
// #266 逐台读授权账本的对照（WM_APP_READ_GRANTS_MODE=off|shadow，缺省 off）：只算、只计数，不改放行结果。值不合法拒绝启动
const APP_READ_SHADOW = (() => {
  try { return loadConfig(AppReadGrantsConfig).mode === 'shadow' ? createAppReadGrantsShadow({ ledger: new AppReadGrantLedger() }) : undefined; } catch (e) { console.error(`[app-read-grants] 拒绝启动：${(e as Error).message}`); process.exit(1); }
})();
if (APP_READ_SHADOW) console.warn('[app-read-grants] WM_APP_READ_GRANTS_MODE=shadow：读守卫和发行入口另问一遍 canRead / canIssue，只计数，不改放行结果');
// 写 run 的守卫（WM_SOP_RUN_WRITE=enforce|warn，缺省 enforce）：启动时读一次，不合法拒绝启动
const SOP_RUN_WRITE: SopRunWriteMode = (() => {
  try { return sopRunWriteMode(process.env.WM_SOP_RUN_WRITE); } catch (e) { console.error(`[sop-run] 拒绝启动：${(e as Error).message}`); process.exit(1); }
})();
if (SOP_RUN_WRITE === 'warn') console.warn('[sop-run] WM_SOP_RUN_WRITE=warn：没带写凭据的保存、完成照旧放行，只计数留痕（上线过渡用，过渡完设回 enforce）');
// 市场会话的期限（session-policy.ts：WM_SESSION_IDLE_DAYS 滑动窗口、WM_SESSION_MAX_DAYS 绝对上限，旧的 WM_SESSION_TTL_MIN 兼容并警告）：启动时读一次，不合法拒绝启动
const { life: SESSION_LIFE, legacyOnly: SESSION_LEGACY_ONLY } = ((): { life: SessionLife; legacyOnly: boolean } => {
  try {
    const { life, warnings, legacyOnly } = loadConfig(SessionPolicyConfig);
    for (const w of warnings) console.warn(`[session] ${w}`);
    return { life, legacyOnly };
  } catch (e) { console.error(`[session] 拒绝启动：${(e as Error).message}`); process.exit(1); }
})();
/** 记成经验那几处认人用（管理口令认成内置身份，不能记） */
const rememberActorOf = actorResolver({ adminTokenOk: (req) => adminTokenCheck(req.headers['x-admin-token'] as string | undefined) });
const loginGateViewer = identity().cachedResolver({ ttlMs: 30_000, max: 2000 }); // 提供方的回答最多留 30 秒；主体停没停用每次现查
// #266 §3.2：自产台单文件下载票（页面侧；与 MCP 的 downloadTickets 是两件事，见 app-dl-tickets.ts 头注）
const appDlTickets = new AppDlTickets();
const loginGate = createLoginGate({
  mode: LOGIN_GATE_MODE,
  dataDir,
  adminTokenCheck: (t) => adminTokenCheck(t),
  adminTokenFingerprint: () => adminTokenFromEnv()
    ? envAdminTokenFingerprint()
    : String((svc<SettingService>('setting').get(ADMIN_TOKEN_KEY) as { value: string } | undefined)?.value ?? ''),
  viewer: async (cookie) => {
    if (!identity().configured() && !identity().hasSession(cookie)) return null; // 没登记身份来源时，只有市场会话还可能认得出人
    const who = await loginGateViewer(cookie);
    if (!who.ok) return who.held ? { held: true as const } : sourceDown(who) ? { down: true as const } : null; // 卡在主体那一步：登录门给等待页；身份来源不可达：接口回 502 identity_unavailable
    return { login: who.viewer.login, admin: who.viewer.admin, ...(who.via === 'session' ? { via: 'session' as const } : {}) };
  },
  // 身份来源刚认出来的人：由市场维持会话（期限见 session-policy.ts）。回答取自上面那份 30 秒缓存，不多问一次来源
  openSession: async (req) => {
    const cookie = String(req.headers.cookie ?? '');
    const who = await loginGateViewer(cookie);
    if (!who.ok || who.via === 'session') return null;
    return identity().openSession(cookie, who, SESSION_LIFE);
  },
  loginFlows: () => identity().flows(),
  profile: async (req) => {
    const who = await loginGateViewer(String(req.headers.cookie ?? ''));
    if (!who.ok) return { principal: null, display_name: null, roles: [] };
    const views = new Map(svc<GrantService>('grants').roles().map((r) => [r.id, r]));
    const roles = svc<GrantService>('grants').activeFor(who.viewer.sub).map((g) => ({ id: g.role, name: views.get(g.role)?.name ?? g.role, scope: g.scope, ...scopeView(g.scope), preset: !!views.get(g.role)?.platform, expires_at: g.expires_at, source: g.source, approved_by: g.approved_by }));
    // local_account：这个人名下有站内账号（外部身份 local/<用户名>），页面据此在用户卡里给「改密码」入口（POST /api/local-accounts/_self/password）
    // local_username：那个站内账号的用户名，只说本人自己的。改密码页拿它预检「不能和用户名一样」——用飞书等别的方式登录的人，
    // login 是那种方式的登录名，不是站内用户名（#802 验收发现 1）。
    const local = svc<PrincipalService>('principals').get(who.viewer.sub)?.identities.find((i) => i.provider === 'local');
    return { principal: who.viewer.sub, display_name: who.viewer.name ?? null, roles, local_account: !!local, local_username: local?.external_id ?? null };
  },
  // /api/auth/me 的 can：这个请求能做的、不属于某一个对象的事（只增）。和对应的写路由问同一处
  // remember_knowledge：能不能把拍板记成经验（和 POST /api/knowledge/remember、「关注」答复里的 remember 同一处判断，knowledge-remember.ts 的 rememberRefusal；
  // 经验库没接入 ygl-trees 时也为假：rememberUnavailable）
  can: async (req) => ({ create_cockpit: await cockpits.can(req, 'cockpit.create'), remember_knowledge: rememberRefusal((await rememberActorOf(req)).actor) === null && rememberUnavailable() === null }),
  appToken: (slug) => wmAppToken(slug),
  varsAppTokenOk: (req) => workbenchVars.appTokenWrite(req),
  appDlTicketOk: (slug, rawFileId, ticket) => {
    const fileId = rowIdParam(rawFileId);
    if (fileId === null) return false;
    let a: AppRow;
    try { a = getApp(slug); } catch { return false; }
    return appDlTickets.canTake(ticket, { slug: a.slug, appId: a.id, appCreatedAt: a.created_at, fileId });
  },
  runCapOk: async (kind, runId, presented) => {
    if (kind === 'read') return (await authorizeRunRead({ cap: presented }, runId)).authorized;
    const row = svc<SopService>('sop').runWriteCredential(runId);
    const want = String(row?.upload_token ?? '');
    return row?.status === 'running' && want.length > 0 && want.length === presented.length && timingSafeEqual(Buffer.from(want), Buffer.from(presented));
  },
  goAppSlug: (id) => /^\/apps\/([a-z0-9][a-z0-9-]{0,63})\/?$/.exec(wbById(id)?.url ?? '')?.[1] ?? null,
  tokensCss: () => loadTokensCss()?.css ?? '',
});
if (loginGate.enforced) console.log('[login-gate] enforce：无身份的请求一律拦截（页面 302 /login，API 401）');
// /a2a/direct 入站签名（WM_A2A_DIRECT_SIG=require|accept|off，缺省 accept）：enforce 时强制 require；值不合法拒绝启动
// 可信反代（WM_TRUSTED_PROXIES）：来源 IP（登录门限频与审计、SSO 票据按来源限额）只对这些对端认 X-Real-IP / XFF；非法项拒绝启动
{
  const tp = trustedProxies();
  if (tp.invalid.length) { console.error(`[trusted-proxies] 拒绝启动：WM_TRUSTED_PROXIES 有非法项（只收 IP 或 CIDR）：${tp.invalid.join(', ')}`); process.exit(1); }
  if (tp.entries.length) console.log(`[trusted-proxies] 认这些对端写入的 X-Real-IP/X-Forwarded-For：${tp.entries.join(', ')}（回环恒可信）`);
  // 启动自检：写成网段的，网段里任何能连到端口的机器都能自报来源（按来源的限额会被换头绕过），给 warn；见 login-gate.ts 的 trustedProxyCheck
  const tpc = trustedProxyCheck(tp.entries);
  console.log(JSON.stringify({ source: 'self-check', id: 'login.trusted-proxies', verdict: tpc.verdict, ...(tpc.ranges.length ? { ranges: tpc.ranges } : {}), at: new Date().toISOString() }));
}
const A2A_DIRECT_SIG_RAW = directSigMode();
// 名片是否声明 canvasMemberProvenance（WM_A2A_MEMBER_PROVENANCE=on|off，缺省 on）；值不合法拒绝启动
const A2A_MEMBER_PROVENANCE = memberProvenanceMode();
if (!A2A_MEMBER_PROVENANCE) {
  console.error('[a2a] 拒绝启动：WM_A2A_MEMBER_PROVENANCE 只接受 on / off / 不设');
  process.exit(1);
}
setMemberProvenance(A2A_MEMBER_PROVENANCE === 'on');
{ // 存量句柄撞车（随机 node8 碰上）：声明打开时这些句柄不上卡、入站 404；启动时告警，提醒管理员处理
  const dups = duplicateNode8s();
  if (dups.size > 0) console.warn(`[a2a] ${dups.size} 个 A2A 会话句柄被不止一个台占用（${[...dups].map((d) => `${MARKET_TEAM}/${d}`).join('、')}）：${A2A_MEMBER_PROVENANCE === 'on' ? '已不上卡、入站一律 404' : '开关关着，入站仍按第一个台承接'}；请给其中的台重新生成句柄`);
}
console.log(`[a2a] 名片${A2A_MEMBER_PROVENANCE === 'on' ? '声明' : '不声明'} canvasMemberProvenance（WM_A2A_MEMBER_PROVENANCE=${A2A_MEMBER_PROVENANCE}）`);
// 名片是否声明 progressReceipts（WM_A2A_PROGRESS_RECEIPTS=on|off，缺省 on）；值不合法拒绝启动
const A2A_PROGRESS_RECEIPTS = progressReceiptsMode();
if (!A2A_PROGRESS_RECEIPTS) {
  console.error('[a2a] 拒绝启动：WM_A2A_PROGRESS_RECEIPTS 只接受 on / off / 不设');
  process.exit(1);
}
setProgressReceipts(A2A_PROGRESS_RECEIPTS === 'on');
console.log(`[a2a] 名片${A2A_PROGRESS_RECEIPTS === 'on' ? '声明' : '不声明'} progressReceipts（WM_A2A_PROGRESS_RECEIPTS=${A2A_PROGRESS_RECEIPTS}）：进展回执只记录、不结清、不推状态`);
// 名片是否声明 teamRoster（WM_A2A_TEAM_ROSTER=on|off，缺省 on）；值不合法拒绝启动
const A2A_TEAM_ROSTER = teamRosterMode();
if (!A2A_TEAM_ROSTER) {
  console.error('[a2a] 拒绝启动：WM_A2A_TEAM_ROSTER 只接受 on / off / 不设');
  process.exit(1);
}
setTeamRoster(A2A_TEAM_ROSTER === 'on');
console.log(`[a2a] 名片${A2A_TEAM_ROSTER === 'on' ? '声明' : '不声明'} teamRoster（WM_A2A_TEAM_ROSTER=${A2A_TEAM_ROSTER}）：${A2A_TEAM_ROSTER === 'on' ? '节点推来的团队名册照规矩收' : '入站名册一律不收'}`);
// 名片是否声明 directedSeats（WM_A2A_DIRECTED_SEATS=on|off，缺省 on）；值不合法拒绝启动
const A2A_DIRECTED_SEATS = directedSeatsMode();
if (!A2A_DIRECTED_SEATS) {
  console.error('[a2a] 拒绝启动：WM_A2A_DIRECTED_SEATS 只接受 on / off / 不设');
  process.exit(1);
}
setDirectedSeats(A2A_DIRECTED_SEATS === 'on');
console.log(`[a2a] 名片${A2A_DIRECTED_SEATS === 'on' ? '声明' : '不声明'} directedSeats（WM_A2A_DIRECTED_SEATS=${A2A_DIRECTED_SEATS}）：${A2A_DIRECTED_SEATS === 'on' ? '「安排一件事」可以指名团队里的成员' : '不收指名'}`);
// 名册多久没更新算停推（WM_ROSTER_STALE_MINUTES，缺省 60 分钟）：超过就进管理员的「等你拍板」；值不合法拒绝启动
const ROSTER_STALE_MINUTES = rosterStaleMinutesFromEnv();
if (ROSTER_STALE_MINUTES === null) {
  console.error('[teams] 拒绝启动：WM_ROSTER_STALE_MINUTES 要是 1～10080 的整数（分钟），或者不设（缺省 60）');
  process.exit(1);
}
svc<TeamService>('teams').setRosterStaleMs(ROSTER_STALE_MINUTES * 60_000);
// #1107 首片：席位助理标记开关（WM_ASSISTANT_SEAT_MARK，缺省 on，显式 off 回退）；值不合法拒绝启动
const ASSISTANT_MARK_ENABLED = assistantMarkEnabledFromEnv();
if (ASSISTANT_MARK_ENABLED === null) {
  console.error('[teams] 拒绝启动：WM_ASSISTANT_SEAT_MARK 只接受 on 或 off（缺省 on）');
  process.exit(1);
}
svc<TeamService>('teams').setAssistantMarkEnabled(ASSISTANT_MARK_ENABLED);
// 关系的提议多久没人处理就失效（WM_PROPOSAL_TTL_DAYS，缺省 14 天）；值不合法拒绝启动
const PROPOSAL_TTL_DAYS = proposalTtlDaysFromEnv();
if (PROPOSAL_TTL_DAYS === null) {
  console.error('[relations] 拒绝启动：WM_PROPOSAL_TTL_DAYS 要是 1～365 的整数（天），或者不设（缺省 14）');
  process.exit(1);
}
svc<RelationProposalService>('relationProposals').setTtlDays(PROPOSAL_TTL_DAYS);
// 团队连续不在名册多久才让关系提议失效（WM_PROPOSAL_ROSTER_GONE_HOURS，缺省 24 小时）；值不合法拒绝启动
const PROPOSAL_ROSTER_GONE_HOURS = rosterGoneHoursFromEnv();
if (PROPOSAL_ROSTER_GONE_HOURS === null) {
  console.error('[relations] 拒绝启动：WM_PROPOSAL_ROSTER_GONE_HOURS 要是 1～720 的整数（小时），或者不设（缺省 24）');
  process.exit(1);
}
svc<RelationProposalService>('relationProposals').setRosterGoneHours(PROPOSAL_ROSTER_GONE_HOURS);
// 事项停多久算停太久（WM_WORK_ITEM_STUCK_HOURS，缺省 24 小时）：超过就冒给负责人（没有负责人冒给管理层）的「等你拍板」；值不合法拒绝启动
const WORK_ITEM_STUCK_HOURS = workItemStuckHoursFromEnv();
if (WORK_ITEM_STUCK_HOURS === null) {
  console.error('[work-items] 拒绝启动：WM_WORK_ITEM_STUCK_HOURS 要是 1～720 的整数（小时），或者不设（缺省 24）');
  process.exit(1);
}
svc<WorkItemService>('workItems').setStuckHours(WORK_ITEM_STUCK_HOURS);
const A2A_DIRECT_SIG_BODY = directSigBodyMode();
if (!A2A_DIRECT_SIG_RAW || !A2A_DIRECT_SIG_BODY) {
  console.error('[a2a-direct-sig] 拒绝启动：WM_A2A_DIRECT_SIG 只接受 require / accept / off / 不设，WM_A2A_DIRECT_SIG_BODY 只接受 require / accept / 不设');
  process.exit(1);
}
const A2A_DIRECT_SIG: DirectSigMode = loginGate.enforced ? 'require' : A2A_DIRECT_SIG_RAW;
if (loginGate.enforced && A2A_DIRECT_SIG_RAW !== 'require') console.warn(`[a2a-direct-sig] WM_A2A_DIRECT_SIG=${A2A_DIRECT_SIG_RAW} 被忽略：WM_LOGIN_GATE=enforce 时 /a2a/direct 强制 require`);
// 验签失败触发的强制重取卡按来源冷却（WM_A2A_CARD_COOLDOWN_S，缺省 30，1～3600）；值不合法拒绝启动
const A2A_CARD_COOLDOWN_MS = cardCooldownMs();
if (A2A_CARD_COOLDOWN_MS === null) {
  console.error('[a2a-direct-sig] 拒绝启动：WM_A2A_CARD_COOLDOWN_S 只接受 1～3600 的整数或不设');
  process.exit(1);
}
// 席位跟进按对端限频（WM_A2A_FOLLOWUP_RATE_10MIN，缺省 300，1～100000）：超出的不存正文、只计数，结清回执照回；值不合法拒绝启动
const A2A_FOLLOWUP_RATE = followupRateLimit();
if (A2A_FOLLOWUP_RATE === null) {
  console.error('[a2a] 拒绝启动：WM_A2A_FOLLOWUP_RATE_10MIN 只接受 1～100000 的整数或不设');
  process.exit(1);
}
/** 取卡或验签这一步的失败：只有调用方在绑定上登记了取卡地址时才可能区分，对外不能露出来 */
const FETCH_STEP_REFUSALS: ReadonlySet<string> = new Set(['unregistered', 'no-card', 'not-derivable', 'bad-sig']);
const directSig = createDirectSigVerifier({ audiences: () => [marketPublicUrl()], bodyMode: A2A_DIRECT_SIG_BODY, refreshCooldownMs: A2A_CARD_COOLDOWN_MS });
app.use(personalTokenAdmission(onVaultHost));
app.use(sessionRenewal(SESSION_LIFE)); // 一次登录持续保持：带着市场会话来的 /api/ 请求，满一天续一次（session-policy.ts）
// 只在这些业务确认的写入口接入公共市场。来源验证通过后仍要求会话本人，路由继续判对象与权限。
const publicBusinessConfirmationPaths = [
  /^\/api\/relations\/proposals\/[1-9]\d{0,15}\/(approve|reject)$/,
  /^\/api\/report-dimensions\/[a-z][a-z0-9-]{0,47}\/activate$/,
  /^\/api\/report-governance\/inbox\/p-[1-9][0-9]{0,14}\/(confirm|reject)$/,
  /^\/api\/areas\/[a-z][a-z0-9-]{0,47}\/(specs\/activate|access-requests\/[1-9][0-9]{0,11}\/(approve|reject))$/,
];
const publicConfirmationPerson = new WeakMap<express.Request, string>();
app.use(async (req, res, next) => {
  if (surfaceOf(req) === 'control' && addressesPublicMarketHttps(req)) {
    res.status(403).json({ error: 'business_confirmation_origin_denied' }); return;
  }
  if (personalTokenOf(req) || req.method !== 'POST' || !publicBusinessConfirmationPaths.some(path => path.test(req.path.toLowerCase()))) return next();
  const origin = publicBusinessConfirmationOrigin(req);
  if (origin === 'local') return next();
  res.set('Cache-Control', 'private, no-store');
  if (origin === 'denied' || onVaultHost(req)) { res.status(403).json({ error: 'business_confirmation_origin_denied' }); return; }
  if (req.headers['x-admin-token'] !== undefined || req.headers.authorization !== undefined) {
    res.status(403).json({ error: 'business_confirmation_person_required' }); return;
  }
  const person = await requestPerson(req);
  if (!person.principal) {
    res.status(person.hasCredential ? 403 : 401).json({ error: 'business_confirmation_person_required' }); return;
  }
  publicConfirmationPerson.set(req, person.principal);
  next();
});
const publicPerson = (req: express.Request): string | undefined => publicConfirmationPerson.get(req);

app.use((req, res, next) => personalTokenOf(req) ? next() : loginGate.middleware(req, res, next));
const portalObserver = process.env.WM_PORTAL_OBSERVE === '1' ? createPortalObservation(db, id => !!svc<WorkbenchService>('workbench').exists(id)) : null;
app.use((req, _res, next) => { if (surfaceOf(req) === 'market') portalObserver?.observe(req); next(); });
// 内容查看面（WM_CONTENT_PORT 等）只能凭 Odoo 会话认人，随 Odoo 一起下线（2026-11-17）：整块删掉，设了只在启动时告警（见 warnOffboardedOdoo）
// issue #1：CORS 从全开放收紧为白名单——生产形态（web/dist 由本服务同源托管）不需要跨源；
// 仅 web dev（vite 5173，其 /api 代理是同源转发、但直连调试场景保留）放行本机回环源。
// /mcp 为 StreamableHTTP POST（非浏览器 fetch 场景不受 CORS 约束；浏览器 MCP 客户端经同源门户）。
const CORS_ALLOW = new Set(['http://localhost:5173', 'http://127.0.0.1:5173']);
app.use(cors({
  origin(origin, callback) {
    if (!origin || CORS_ALLOW.has(origin)) return callback(null, true);
    return callback(null, false);
  },
  credentials: false,
}));
// 凭据库专用域名（WM_VAULT_HOST）：服务端持有主密码时凭据库只在这个源（或控制面）开放。按请求 Host 精确比较、不分大小写、不看端口；
// 防的是浏览器里主域名上的同源脚本（/go/ 外站、SOP 正文）——它们改不了 Host、也读不到跨源响应。非浏览器客户端本来就要管理员口令。
const VAULT_HOST = String(process.env.WM_VAULT_HOST ?? '').trim().toLowerCase();
if (VAULT_HOST && !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/.test(VAULT_HOST)) {
  console.error('[vault] 拒绝启动：WM_VAULT_HOST 只接受主机名（如 vault.example.com，不带协议、端口、路径）');
  process.exit(1);
}
// 属主取舍（不开 9801、不用专用域名，又要管理员免输主密码）：显式开关 WM_VAULT_SERVER_PASSWORD_ON_MAIN=accept-same-origin-risk
// 才让服务端持有主密码时凭据库也在主域名开放。残余风险：管理员登着时，/go/ 外站页面或带脚本的 SOP 正文可静默读走全部凭据明文。
const VAULT_ON_MAIN_RAW = String(process.env.WM_VAULT_SERVER_PASSWORD_ON_MAIN ?? '').trim();
if (VAULT_ON_MAIN_RAW && VAULT_ON_MAIN_RAW !== 'accept-same-origin-risk') {
  console.error('[vault] 拒绝启动：WM_VAULT_SERVER_PASSWORD_ON_MAIN 只接受 accept-same-origin-risk 或不设');
  process.exit(1);
}
const VAULT_ON_MAIN = VAULT_ON_MAIN_RAW === 'accept-same-origin-risk';
if (VAULT_ON_MAIN) console.warn('[vault] WM_VAULT_SERVER_PASSWORD_ON_MAIN=accept-same-origin-risk：服务端持有主密码时凭据库在主域名开放，同源内容可静默读走全部凭据');
function onVaultHost(req: express.Request): boolean {
  if (!VAULT_HOST) return false;
  return String(req.headers.host ?? '').trim().toLowerCase().replace(/:\d+$/, '') === VAULT_HOST;
}
// #292 M1 控制面围栏：控制面（WM_CONTROL_PORT）不承载任何不可信内容，也不许被嵌、不嵌别人；凭据库专用域名同一道围栏
app.use((req, res, next) => {
  if (surfaceOf(req) !== 'control' && !onVaultHost(req)) return next();
  // 用 Express 路由同一个 pathname（req.path：已剥查询串、已处理绝对形式 http://x/mcp），再按小写判——路由不区分大小写（/MCP、/A2A/direct 曾漏过；#299 绝对形式）
  const p = req.path.toLowerCase();
  if (/^\/(go|sop|apps)(\/|$)/.test(p) || p === '/mcp' || p === '/openapi.json' || p.startsWith('/api/mcp-rest/') || p.startsWith('/api/report-governance/') || p.startsWith('/a2a/')) return res.status(404).type('text').send(surfaceOf(req) === 'control' ? '控制面不提供此路径（请用业务面）\n' : '凭据库域名不提供此路径（请用主域名）\n');
  res.setHeader('content-security-policy', "frame-ancestors 'none'; frame-src 'none'");
  res.setHeader('x-frame-options', 'DENY');
  next();
});
// #336 工作台变量：鉴权依赖（函数声明有提升，请求期已定义）；沙箱页面按台令牌 CORS
const workbenchVars = createWorkbenchVars({ appToken: wmAppToken, markAdmin, adminRead: vaultGuard, adminWrite: adminGuard, adminActor });
app.use(workbenchVars.cors);
// #198（裁 A）：自产台数据/文件面的按台令牌 CORS——sandbox 页面（Origin: null）凭 X-App-Token 匹配 slug 才放行
app.use((req, res, next) => {
  // #198 复修②：路径匹配前剥查询串（GET …/data?limit= 形态此前漏放 ACAO）
  const _pathOnly = String(req.url ?? '').split('?')[0];
  const m = /^\/api\/apps\/([a-z0-9][a-z0-9-]*)\/(data|files)(?:\/|$)/.exec(_pathOnly);
  if (!m) return next();
  const origin = String(req.headers.origin ?? '');
  if (origin !== 'null') return next(); // 常规同源/白名单走 cors 中间件
  const slug = m[1];
  const _setAcao = () => {
    res.setHeader('access-control-allow-origin', 'null');
    res.setHeader('access-control-allow-methods', 'GET,POST,PATCH,DELETE,OPTIONS');
    res.setHeader('access-control-allow-headers', 'content-type,x-app-token');
    res.setHeader('access-control-max-age', '600');
  };
  // #198 复修①：预检（OPTIONS）按 CORS 规范**不带自定义头值**——只回 ACAO/允许头，不校验令牌；实际请求才校验
  if (req.method === 'OPTIONS') { _setAcao(); return res.status(204).end(); }
  const presented = String(req.headers['x-app-token'] ?? '').trim();
  const expected = wmAppToken(slug);
  const okTok = presented.length > 0 && presented.length === expected.length && timingSafeEqual(Buffer.from(presented), Buffer.from(expected));
  if (!okTok) return next(); // 无/错令牌：不发 ACAO（浏览器侧拒绝读）
  _setAcao();
  return next();
});
// body 解析：/go/ 路径跳过（品味席 direct-2999b07d 实测——express.json 在 HPM 之前
// 消费了 body 流，上游需要读 body 的 POST（如 taste-mcp 的 tools/call）永远等不到
// end 事件挂起；401 路径不读 body 所以「看起来通」）。/go/ 的 body 由 HPM 原样 pipe。
// /mcp 的 app_files_upload 用 base64 传文件：100MB 原始 ≈ 134MB base64，再留 JSON-RPC 包装余量。
// 只给带有效会话令牌的 /mcp 请求放大：本中间件先于 /mcp 路由里的会话判定执行，不先认令牌，匿名请求也能把 72MB 读进内存
// REST 开放的工具调用（/api/mcp-rest/tools/<name>）同口径：请求体就是工具参数，app_files_upload 一样带 base64
const MCP_BODY_LIMIT = '140mb';
function bodyLimitFor(req: express.Request): string {
  const path = (req.url ?? '').split('?')[0];
  if (path !== '/mcp' && !path.startsWith('/api/mcp-rest/tools/')) return '4mb';
  const m = /^Bearer ([0-9a-f]{64})$/i.exec(String(req.headers.authorization ?? ''));
  return m && mcpSessionByToken(m[1]) ? MCP_BODY_LIMIT : '4mb';
}
// MCP REST 原始字节上传（PUT /api/mcp-rest/apps/<slug>/files/<name>）：请求体就是文件（data.json 也带 application/json），由路由流式落盘，不经 JSON 解析。
// 用 req.path（与路由同一个 pathname，已处理绝对形式请求目标 #299）+ 不区分大小写（路由同样不区分）
// 上传票的直传（PUT /api/mcp-rest/uploads/<票>）同理：请求体就是文件
const MCP_REST_RAW_UPLOAD = /^\/api\/mcp-rest\/(apps\/[^/]+\/files\/[^/]+|uploads\/[^/]+)$/i;
// 经 REST 调工具、调领域能力：请求体就是 JSON 参数，脚本发来的不看 Content-Type。curl -d、PowerShell 缺省写的是表单，照类型认就会把参数悄悄丢掉，工具拿空参数跑完还回 200。
// 网页发来的必须写明 application/json（不带参数也要）：别的站的网页写这个类型，浏览器会先来问（预检），本站不答应就发不出；写成表单、纯文本的不问就发，所以在这里拒。
// 网关关着时工具不要令牌，跨站的网页能不能带着参数调工具，就看这一条
const MCP_REST_JSON_ARGS = /^\/api\/mcp-rest\/(tools|capabilities)\/[^/]+\/?$/i;
app.use((req, res, next) => {
  if ((req.url ?? '').startsWith('/go/')) return next();
  if (req.method === 'PUT' && MCP_REST_RAW_UPLOAD.test(req.path)) return next();
  // 数据视图的行写入：请求体原样递给台库的工作线程解析，不在这里解析（路由自己限大小）
  if (req.method === 'POST' && BENCH_ROWS_PATH.test(req.path)) return next();
  // 会话发图上传：请求体是原始图片字节，路由内先认人再限大小与核文件头，不经 JSON 解析
  if (req.method === 'POST' && /^\/api\/node-sessions\/images\/?$/i.test(req.path)) return next();
  // /a2a/direct 的 body 签名要原始字节（a2a-direct-sig.ts 的 X-WM-Body-Sha256）
  // 登录方式的失效通知（/login/<方式>/events）同样要原始字节：飞书的签名算在原始请求体上
  const keepRaw = req.method === 'POST' && (req.path.toLowerCase() === '/a2a/direct' || /^\/login\/[a-z0-9][a-z0-9-]{0,31}\/events$/i.test(req.path));
  const anyType = req.method === 'POST' && MCP_REST_JSON_ARGS.test(req.path);
  if (anyType && browserMarked(req) && !req.is('application/json')) return void res.status(415).json({ error: '在网页里调工具，请求头要写明 Content-Type: application/json' });
  return express.json({ limit: bodyLimitFor(req), ...(anyType ? { type: () => true } : {}), ...(keepRaw ? { verify: (r: IncomingMessage, _res: unknown, buf: Buffer) => { (r as IncomingMessage & { rawBody?: Buffer }).rawBody = buf; } } : {}) })(req, res, next);
});

// GH #20 P1 ④远程面收口：非本机请求只放 /mcp、/.well-known/agent-card.json、/a2a/direct——
// 其余 /api/* 写操作要 X-Admin-Token（本机 REST 面维持内网信任模型不变；此中间件只拦远程写）。
// 主人裁定 A（2026-10-23）：自产台数据/文件面对远程浏览器开放——应用层写，与发布面同口径；
// 控制面（/api/mcp/*、/api/sops/*/bindings 等）照旧收口。没有这条，远程节点浏览器提交表单会 403。
// 「关注」的答复入口（L20）：管理层、负责人看得到卡片也要能答。路由内核同源，能不能答由条目的来源判（转给原路由的照样再过这道门）
// 阶段七：节点宿主来换席位令牌（/api/a2a/seat-token）是远程来的写，路由内按钉住的节点公钥验签、核名册、限频，不认口令
const REMOTE_ALLOW_EXACT = new Set(['/mcp', '/.well-known/agent-card.json', '/a2a/direct', '/api/auth/login', '/api/auth/logout', '/api/attention/answer', '/api/a2a/seat-token', '/api/health/page-stalls']); // 登录/登出自带同源门与限频；page-stalls 是登录的人的网页自己报卡顿，只收固定页名和毫秒数
// ---------- 端点命中计数（总工程师 B 类单：采纳监测 instrumentation）----------
// 必须挂在所有业务路由之前（Express 按注册序匹配，路由先响应则后续 use 不再执行）
app.use(endpointStatsMiddleware());

// #T1（评审裁定 direct-7d8eaa75，与裁定 A 同语义）：SOP Runner 业务写面——建单/存步/完成/附件
// 对远程浏览器开放（业务侧同事裸开 Runner 页提交 403 即本缺口）；精确到业务子路径：
// assign（派单指派）是控制面不豁免；/api/sops/* 控制面照旧收口（smoke 判据④⑤护栏钉死）。
const REMOTE_ALLOW_PREFIX = [
  /^[/]api[/]owner[/]personal-tokens(?:[/][0-9a-f-]{36})?$/, // 自带同源属主登录门
  /^\/api\/apps\/[a-z0-9-]{1,64}\/(data|files)(\/|$)/,
  /^\/api\/sop\/runs(\/\d+(\/(finish|files|files\/refs))?)?$/, // files/refs：引用已有文件，路由内与上传同一道写门，另逐条核源 run 读授权
  // 工作台事件 v1：接单节点回写决定（凭投递里的 reply token 鉴权，不认口令；只此一条子路径）
  /^\/api\/workbench-events\/wbe-[0-9a-f]{16}\/decision$/,
  // 阶段八 8e：建立人本人验收、退回自己的事项（路由内经身份服务认人、事项服务判是不是建立人；只此一条子路径）
  /^\/api\/work-items\/wi_[A-Za-z0-9_-]{1,96}\/decision$/,
  // 验收台绑定由路由核同源、会话和台授予。
  /^\/api\/work-items\/wi_[A-Za-z0-9_-]{1,96}\/verify\/bench$/,
  // 规范 14：负责人放行（路由内认人、判是不是负责人或代办的管理层；只此一条子路径）
  /^\/api\/work-items\/wi_[A-Za-z0-9_-]{1,96}\/release$/,
  // 阶段七 R2：事项对话里的席位消息——看过、回复（路由内认人：管理员或建立人本人；只此两条子路径）
  /^\/api\/work-items\/wi_[A-Za-z0-9_-]{1,96}\/messages\/(read|[1-9]\d{0,15}\/reply)$/,
  // 「安排一件事」：登录的人直接建事项（路由内经身份服务认人，只认启用的人；只此一条路径，不带子路径）
  /^\/api\/work-items$/,
  // 站内账号：本人改自己的密码（路由内经身份服务认人、核同源、核原密码；只此一条路径）
  /^\/api\/local-accounts\/_self\/password$/,
  // 「安排一件事」的附件上传、建立人改截止日期：路由内经身份服务认人（上传的是启用的人本人；改截止只认建立人本人）；只此两条
  // 文件名段的长度放得很宽：总门看的是还没解码的路径，一个汉字编码后占 9 个字符（%E5%90%88），按 255 卡，中文长名就成了要口令的 403。
  // 长度不在这里判：超长的名字也要放到路由，由路由按解码后的名字回「文件名不合法」的 400（upload-file-name.ts 的 uploadNameOk），
  // 不能在这里回误导人的 403。8192 只是防病态长路径的上限；这一段不带斜杠，放宽不会让路径的形状变宽
  /^\/api\/work-items\/attachments\/[^/]{1,8192}$/,
  /^\/api\/work-items\/wi_[A-Za-z0-9_-]{1,96}\/due$/,
  // #1107 问二：建立人撤回助理代建的事项（路由内经身份服务认人、核同源、判是不是建立人；只此一条子路径）
  /^\/api\/work-items\/wi_[A-Za-z0-9_-]{1,96}\/withdraw$/,
  // #941 第 1a 步：改优先级（路由内经身份服务认人：建立人本人或持有管理层授予的人；只此一条子路径）
  /^\/api\/work-items\/wi_[A-Za-z0-9_-]{1,96}\/priority$/,
  // 团队：成员的分配、收回、改派、标记个人助理由团队的负责人做（路由内认人、核同源、判是不是负责人或管理层；只此四条）
  /^\/api\/teams\/(assign|unassign|reassign|assistant)$/,
  // 会话写回只放精确业务路径；路由核登录人和当前席位。配对仍经管理员面。
  /^[/]api[/]teams[/]seat-session$/,
  // #1107 A：市场属主确认节点决策卡（路由内认人、核同源、判属主；只此一条路径，配对仍经管理员面）
  /^[/]api[/]a2a[/]decision-cards[/]decide$/,
  // 授予的放行（L19）：管理层、属主多半不是管理员。路由内认人、核同源，三档规则判能不能放行；只此一条子路径
  /^\/api\/grants\/[1-9]\d{0,15}\/approve$/,
  // 驾驶舱的建、改、删：路由在处理之前自己判（cockpit-access.ts：管理员照旧；登录的人交给判定，管理层预设点名了这三个动作）
  /^\/api\/cockpits(\/[^/]+)?$/,
  // 关系的提议：确认、驳回由属主、管理层、接收部门的负责人做，他们大多不是管理员（路由内认人、核同源，服务判能不能确认；只此两条）
  /^\/api\/relations\/proposals\/[1-9]\d{0,15}\/(approve|reject)$/,
  // 阶段七：建立人本人回答自己事项上的席位提问（路由内认人：管理员或建立人本人；只此一条子路径）
  /^\/api\/work-items\/wi_[A-Za-z0-9_-]{1,96}\/asks\/[1-9]\d{0,15}\/answer$/,
  // MCP 工具 REST 开放：与 /mcp 同口径，凭会话令牌在路由内鉴权，不认管理口令
  // 上传票的直传：票本身就是凭据（只能用一次、10 分钟过期），路由内核票、再核发票的会话和授权还在
  // #1114 图片入库（multipart）：同凭会话令牌在路由内核 image_ingest 台写权限
  /^\/api\/mcp-rest\/(tools\/[^/]+|apps\/[a-z0-9-]{1,64}\/files(\/[^/]+)?|benches\/[a-z0-9][a-z0-9-]{0,63}\/images|uploads\/[A-Za-z0-9_-]{43})$/,
  /^\/api\/mcp-rest\/capabilities\/[a-z][a-z0-9-]{0,47}\.[a-z][a-z0-9-]{0,47}$/,
  /^\/api\/report-governance\/(proposals|inbox\/p-[1-9][0-9]{0,14}\/(confirm|reject))$/,
  // 数据视图的入口（开关关着时每条都回 404）：路由内自己判——先拒管理口令，再经身份服务认人、问判定，只有管理层和范围是「全部」的授予放行。
  // 这道门要的恰恰是管理口令，而这组路由不认管理口令，所以登记在这里
  /^\/api\/bench-views(\/[a-z0-9][a-z0-9-]{0,63}(\/[a-z0-9_/-]{1,160})?)?$/,
  // 经验库「记成经验」：管理层、属主拍板之后补记（他们大多不是管理员）。路由内认人、核同源、按拍板类问判定、核这个人答过这一条；只此一条路径
  /^\/api\/knowledge\/remember$/,
  // 经验库的「项目 → 部门」对照：管理层、属主改（他们大多不是管理员；系统管理员、管理口令反而不行）。路由内认人、核同源、按拍板类问判定；只此一条路径
  /^\/api\/knowledge\/project-depts$/,
  // 知识树全团队共养：提交待审分叉、撤回自己提的、补写与修改词条/领域名、撤回及本人 5 分钟内撤销恢复、记一行自己点开了哪一处（路由内认人、核同源、按统一判定放行；审批/锁定/退回留底/元领域维护仍走管理门）
  /^\/api\/knowledge-tree\/(branches|trail|proposals(\/[1-9]\d{0,15}\/withdraw)?|knowledge|(domains|knowledge)\/[1-9]\d{0,15}(\/(withdraw|restore))?)$/,
  // 领域的定规范：持本领域 area-spec 授予的人多半不是管理员。路由内认人、核同源、按对象判（routes/areas.ts 的 specSetter）；只此两条子路径
  /^\/api\/areas\/[a-z][a-z0-9-]{0,47}\/specs(\/activate)?$/,
  // 只为领域负责人和属主放行这三条路径；路由内强制登录的人、同源及当前范围。
  /^\/api\/areas\/[a-z][a-z0-9-]{0,47}\/(access-limits\/[1-9][0-9]{0,11}|access-requests\/[1-9][0-9]{0,11}\/(approve|reject))$/,
  // 归属确认的路由重新认登录本人，不能用管理口令或会话令牌代办。
  /^\/api\/mcp\/responsibilities\/[1-9][0-9]{0,11}\/confirm$/,
  // 报告维度的定报告维度（建、发版、复核、移指针、撤）：持本领域 area-report 授予的人多半不是管理员。路由内认人、核同源、按对象判
  // （routes/report-dimensions.ts 的 existingSetter；docs/report-step1.md 第四节）；只此几条路径
  /^\/api\/report-dimensions(\/[a-z][a-z0-9-]{0,47}\/(templates(\/[1-9][0-9]{0,8}\/review)?|activate|retire))?$/,
  // #1107 B-3 第三片：按人代办委托——本人签、列、撤自己的委托（路由内经身份服务认人：只认启用的人本人，
  // 不认口令、席位令牌；撤销只认签的人。只此三条路径）
  /^\/api\/person\/delegations(?:\/[A-Za-z0-9_-]{1,128})?$/,
];

// S3 豁免面可观测（评审席裁下批·PR#72 真事故锚）：启动时快照+diff——安全清单变更不再无声
const remoteAllowSnapshot = () => [
  ...[...REMOTE_ALLOW_EXACT],
  ...REMOTE_ALLOW_PREFIX.map((re) => String(re)),
];
function computeAllowDiff() {
  const cur = remoteAllowSnapshot();
  let prev: string[] | null = null;
  try {
    const snapshot = latestAllowSnapshot();
    if (snapshot !== undefined) prev = JSON.parse(snapshot);
  } catch { prev = null; }
  const added = prev === null ? [] : cur.filter((p) => !prev!.includes(p));
  const removed = prev === null ? [] : prev!.filter((p) => !cur.includes(p));
  if (prev === null || added.length > 0 || removed.length > 0) {
    insertAllowSnapshot(JSON.stringify(cur));
  }
  return { added, removed, current: cur };
}
// 快照在扩展加载之后才取（扩展可经 ctx.remoteWrite.allowExact 加业务写面），见下方扩展段
let lastAllowDiff: ReturnType<typeof computeAllowDiff> = { added: [], removed: [], current: remoteAllowSnapshot() };
function announceAllowDiff(): void {
  lastAllowDiff = computeAllowDiff();
  if (lastAllowDiff.added.length === 0 && lastAllowDiff.removed.length === 0) return;
  console.warn(`[S3 豁免面变更] added=${JSON.stringify(lastAllowDiff.added)} removed=${JSON.stringify(lastAllowDiff.removed)}`);
  // S3 联动（direct-6a39fc57 ③）：变更通知绑定台面——延迟投（等所有 svc 就绪·尽力而为）
  setTimeout(() => {
    if (outboundOff()) { noteBlocked('allow-notify'); console.warn('[S3-notify] 对外已断开：豁免面变更通知不发'); return; }
    try {
      const nts = allowNotifyBindings();
      for (const nt of nts) {
        a2aSendOutbound(a2aKeyPath(), { baseUrl: nt.notify_url, team: nt.agent_node }, JSON.stringify({
          type: 'remote-allow-changed', added: lastAllowDiff.added, removed: lastAllowDiff.removed,
          hint: '安全豁免清单已变更——如你的台面行为突变（403/201 变化），此处即根因',
        })).catch(e2 => console.error(`[S3-notify] ${nt.target_slug}→${nt.agent_node}: ${String(e2).slice(0, 80)}`));
      }
    } catch { /* 不阻启动 */ }
  }, 3000);
}
/** 扩展的业务写面：远程浏览器 POST 该路径不经管理写门（不要口令、不认管理员），由扩展路由自己判身份与同源。
 *  只收 /api/<命名空间>/… 精确路径，命名空间不得是宿主的；进 S3 豁免面快照，变更照常告警与通知 */
const HOST_API_NAMESPACES = new Set(['a2a', 'admin', 'admin-token', 'apps', 'auth', 'bindings', 'change-requests', 'check-all', 'cockpits', 'content', 'cookies', 'design', 'export', 'health', 'import', 'mcp', 'mcp-rest', 'report-governance', 'remote-allow', 'settings', 'skills', 'sop', 'sops', 'stats', 'summary', 'task-center', 'tasks', 'types', 'vault', 'workbench-events', 'workbenches']);
function allowExtensionRemoteWrite(path: string): void {
  const m = /^\/api\/([a-z0-9][a-z0-9-]{0,63})(\/[a-z0-9][a-z0-9-]{0,63}){1,3}$/.exec(path);
  if (!m) throw new Error(`业务写面路径非法（须 /api/<命名空间>/<段>，小写）：${path}`);
  if (HOST_API_NAMESPACES.has(m[1])) throw new Error(`业务写面不能落在宿主命名空间 /api/${m[1]}/：${path}`);
  REMOTE_ALLOW_EXACT.add(path);
}
// 管理身份（属主 2026-11-02 裁定：撤销 #292 M1「管理写只认控制面」，有管理员口令就够）：
//   没带有效口令的 /api 请求，按市场会话认出的人现查授予：持生效的 owner 授予的是完整的管理员，只持 admin 授予的是系统管理员。
//   每次现查，不缓存：收回、过期、主体停用，下一个请求就不再是管理员。Odoo 管理员认定已下线（2026-11-17）。
const adminReqs = new WeakMap<express.Request, string>(); // 本次请求认定的管理员：持 owner 授予的记 grant:<主体>；只持 admin 授予的系统管理员记 grant-system:<主体>
async function adminOf(cookieHeader: string): Promise<string | null> {
  if (!identity().hasCredential(cookieHeader)) return null;
  try {
    const who = await identity().resolveViewer(cookieHeader);
    if (!who.ok) return null;
    if (who.viewer.admin && who.viewer.adminBy === 'grant') return `grant:${who.viewer.sub}`; // 只认授予：别的来源说是管理员一律不算
    return who.viewer.systemAdmin === true ? `grant-system:${who.viewer.sub}` : null; // 系统管理员：只在非业务域的路由上算管理员（isAdmin）
  } catch { return null; }
}
/** 按需认定：只在确实要判管理员的请求上现查（写门调 adminGuard 前、管理读面、口令设置、whoami） */
async function markAdmin(req: express.Request): Promise<void> {
  if (adminReqs.has(req) || adminTokenCheck(req.headers['x-admin-token'])) return;
  const cookie = String(req.headers.cookie ?? '');
  if (!identity().hasCredential(cookie)) return;
  const login = await adminOf(cookie);
  if (login) adminReqs.set(req, login);
  if (login?.startsWith('grant-system:')) markSystemAdminOnly(req); // 系统管理员：各管理接口据此收紧（admin-tier.ts）
}
// 管理读面（GET 也走 adminGuard/vaultGuard 的）与口令/身份端点：进路由前先认定
const ADMIN_IDENTITY_PATHS = /^\/api\/(admin\/whoami|admin-token(\/|$)|mcp\/(sessions|upstreams|tools|calls|failures|access-requests)(\/|$)|change-requests(\/|$)|bindings(\/|$)|a2a\/(peers|state|seat-token\/log)(\/|$)|remote-allow\/diff|vault\/|tasks(\/|$)|workbench-events(?!\/[^/]*\/attachments(\/|$))(\/|$))/; // a2a/peers：对端登记表的管理接口，会话登录的管理员也算管理员（和绑定同口径）；a2a/seat-token/log：换令牌的记录同口径；tasks：统一待办读面同样认 Odoo 管理员（与口令管理员同为全量）；workbench-events：工作台事件的列表、详情也认（「关注」的席位提问同口径）；接单节点取附件（…/:id/attachments/…）只认回执令牌、不看管理员，不在这里
app.use(async (req, _res, next) => {
  if (ADMIN_IDENTITY_PATHS.test(req.path.toLowerCase())) await markAdmin(req);
  next();
});
// 写请求总门。
//   本机 CLI（回环直连、不带浏览器标记、没有反代转发头）照旧免口令——属主口径；
//   其余 /api 管理写走 adminGuard：有效口令或站内管理员，浏览器来的还要同源；同机反代转进来的按远程处理。
//   业务写白名单（REMOTE_ALLOW_*）不变，照旧免口令。
app.use(async (req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next(); // 读面不拦（掩码已有）
  // 与路由同口径分类：req.path 是 Express 路由用的 pathname（绝对形式 POST http://x/api/… 的原始 req.url 不以 /api/ 开头，曾绕过本门：#299）；
  // 再统一转小写：路由默认不区分大小写，/API/workbenches 也会命中 /api/workbenches（评审席 #294 复验；main 热修 #295）
  const p = req.path.toLowerCase();
  if (REMOTE_ALLOW_EXACT.has(p)) return next();
  if (REMOTE_ALLOW_PREFIX.some((re) => re.test(p))) return next(); // 自产台数据/文件面（主人裁定 A）
  if (!browserMarked(req) && rawLoopback(req)) return next(); // 本机 CLI
  if (workbenchVars.appTokenWrite(req)) return next(); // #336：自产台/SOP 台凭本台令牌写本台变量（路由内再判）
  if (p === '/api/admin-token') return next(); // 设/清口令由路由自己判（首次设置时还没有口令可验）
  if (/^\/api\/mcp-rest(\/|$)/.test(p)) return mcpRestUnknown(req, res); // 这组地址里能写的都登记在 REMOTE_ALLOW_PREFIX：走到这里是地址写错了，不说成「要管理员口令」
  if (p.startsWith('/api/')) {
    // 其余 /api/* 写：走 adminGuard（函数声明有提升，请求期已定义）；先按需认定站内管理员
    await markAdmin(req);
    if (adminGuard(req, res)) return next();
    return; // adminGuard 已回 403
  }
  return next(); // 其余非 /api 面（如 /go/ 门户读型代理）不在本判据范围
});

const wrap =
  (fn: (req: express.Request, res: express.Response) => Promise<unknown>) =>
  (req: express.Request, res: express.Response, next: express.NextFunction) => {
    // #1462：MCP 的 REST 入口也走这里，审计要能问到「这条请求是谁发起的」，所以统一开一个请求作用域。
    withRequest(req, () => { fn(req, res).catch(next); });
  };

const bad = (msg: string): never => { throw new HttpError(400, msg); };

// ---------- 工作台 CRUD ----------
function listWorkbenches(): ReturnType<typeof rowToWorkbench>[] {
  const rows = svc<WorkbenchService>('workbench').listSorted() as unknown as WorkbenchRow[];
  return rows.map(rowToWorkbench);
}

// 凭据面防浏览泄露（监督席派单 direct-30b57179/320ed1a5/74a7d418 安全批）：无认证 API 出口
// （REST 列表/详情 + MCP 工具）对 url query 敏感参数与 auth.value 统一掩码；代理侧 DB 直读不受影响。
// Shared with the portal credential-default policy; do not maintain two secret key lists.
function maskSensitiveQuery(url: string): string {
  const qi = url.indexOf('?');
  if (qi < 0) return url;
  const head = url.slice(0, qi + 1);
  const search = url.slice(qi + 1);
  const hashIdx = search.indexOf('#');
  const hash = hashIdx >= 0 ? search.slice(hashIdx) : '';
  const qs = hashIdx >= 0 ? search.slice(0, hashIdx) : search;
  if (!qs) return url;
  const masked = qs.split('&').map((kv) => {
    const eq = kv.indexOf('=');
    if (eq < 0) return kv;
    const k = kv.slice(0, eq);
    const v = kv.slice(eq + 1);
    return SENSITIVE_QUERY_KEYS.test(k) ? `${k}=****` : kv;
  }).join('&');
  return head + masked + hash;
}

/** API 出口统一脱敏（issue #2 auth.value + #3 MCP 通道）：REST 与 MCP 共用 */
function maskForApi<T extends { url: string; auth: { type: string; value: string } | null }>(w: T): T {
  return { ...w, url: maskSensitiveQuery(w.url), auth: w.auth ? { ...w.auth, value: '****' } : w.auth };
}

function validateWorkbenchBody(b: any, partial = false) {
  const out: any = {};
  if (!partial || b.name !== undefined) {
    if (typeof b.name !== 'string' || !b.name.trim()) bad('name 不能为空');
    out.name = b.name.trim();
  }
  if (!partial || b.url !== undefined) {
    if (typeof b.url !== 'string' || !b.url.trim()) bad('url 不能为空');
    const u = b.url.trim();
    // 掩码指纹不得入新建（复制工作台从列表带回掩码 url 时在这里拦下，防 **** 落库成坏台）
    if (u.includes('=****')) bad('url 含掩码占位（****）——请填写真实地址（列表展示的 token 已脱敏）');
    // #258：格式/分类/许可统一在 cores 里经 admitUrl 判（需要知道 update 前的原 url 与操作类型）
    out.url = u;
  }
  if (b.type !== undefined) out.type = String(b.type || 'web');
  for (const k of ['icon', 'description', 'category', 'health_path'] as const) {
    if (b[k] !== undefined) out[k] = String(b[k] ?? '');
  }
  if (b.tags !== undefined) {
    if (!Array.isArray(b.tags)) bad('tags 必须是数组');
    out.tags = JSON.stringify(b.tags.map(String));
  }
  if (b.enabled !== undefined) out.enabled = b.enabled ? 1 : 0;
  if (b.sort !== undefined) out.sort = Number(b.sort) || 0;
  // 凭据注入（可选）：{type:'bearer'|'basic', value} 经统一门户 /go/ 代理时注入 Authorization 头；
  // null / 空对象 / 空串 = 清除。明文入库是已知信任假设（内网全员模型，README「信任模型」）。
  if (b.auth !== undefined) {
    if (b.auth === null || b.auth === '' || (typeof b.auth === 'object' && b.auth !== null && !('type' in b.auth) && !('value' in b.auth))) {
      out.auth_config = '';
    } else if (typeof b.auth === 'object' && (b.auth.type === 'bearer' || b.auth.type === 'basic')) {
      if (typeof b.auth.value !== 'string' || !b.auth.value) bad('auth.value 不能为空');
      if (b.auth.value.length > 4096) bad('auth.value 过长（>4096）');
      // issue #2 掩码指纹：PUT（partial）视为「未变更」不写 out（保留 DB 原值）；POST 拒绝
      if (b.auth.value === '****') {
        if (!partial) bad('auth.value 含掩码占位（****）——请填写真实凭据（接口展示已脱敏）');
      } else {
        out.auth_config = JSON.stringify({ type: b.auth.type, value: b.auth.value });
      }
    } else {
      bad('auth 形态：{type:"bearer"|"basic", value:string} 或 null');
    }
  }
  if (b.cookie_set_id !== undefined) {
    // Preserve the existing update contract: Number(value)||0, nonpositive detaches.
    const id = Number(b.cookie_set_id) || 0;
    if (id > 0 && !svc<CookieService>('cookie').byId(id)) bad(`cookie_set_id 不存在: ${id}`);
    out.cookie_set_id = id;
  }
  if (b.access !== undefined || b.access_logins !== undefined) {
    try { out._access = parseAccessInput(b.access ?? (b.access_logins !== undefined ? 'listed' : undefined), b.access_logins); }
    catch (error) { bad((error as Error).message); }
  }
  return out;
}

// #258 R3 准入：WM_REGISTER_URL_ALLOWLIST 是进程启动快照；坏配置拒绝启动（不回落成更宽或更窄的默认）
const URL_POLICY: AllowPolicy = (() => {
  try { return loadAllowPolicy(process.env.WM_REGISTER_URL_ALLOWLIST); }
  catch (e: any) { console.error(`[R3] 拒绝启动：${e?.message ?? e}`); process.exit(1); }
})();
if (!process.stderr.writable) { console.log('[R3] 拒绝启动：stderr 不可写（准入审计日志渠道）'); process.exit(1); }
process.stderr.on('error', () => { markAuditChannelFailed(); }); // 审计渠道断：锁存故障，后续 allow 都报降级；不让 error 事件打死进程

/** 内部路径的台必须存在：/sop/<slug>/ 对 kind=sop，/apps/<slug>/ 对其余 */
function internalTargetExists(area: 'apps' | 'sop', slug: string): boolean {
  const row = svc<AppService>('app').bySlug(slug) as unknown as AppRow | undefined;
  return !!row && (area === 'sop' ? row.kind === 'sop' : row.kind !== 'sop');
}

/** 单核准入 + deny 审计（限量）；返回值供 commit 后写 allow 日志 */
function admitOrDeny(op: 'register' | 'update' | 'import', url: string) {
  try { return admitUrl(url, URL_POLICY, internalTargetExists); }
  catch (e) {
    if (e instanceof AdmissionError) {
      let key: string | null = null;
      try { key = analyzeUrl(url).key; } catch { /* 格式坏到无 key */ }
      auditDeny(op, e.code, key);
    }
    throw e;
  }
}

/** cores 的调用上下文：subject 只放已核认证标识；auditOk=false 时调用方回 X-WM-Audit-State: degraded */
interface WriteCtx { subject: string; auditOk?: boolean; viaMcp?: boolean }
/** MCP 面的凭据边界：凭据、Cookie 池挂接、访问范围只经人工 REST/表单（带凭据的台改地址的拦截在 workbenchUpdateCore 里，复用它的「地址未变」判定） */
function mcpWorkbenchGuard(body: any): void {
  for (const k of ['auth', 'cookie_set_id', 'access', 'access_logins'] as const) {
    if (body?.[k] !== undefined) throw new HttpError(400, k === 'auth' ? '凭据不接受 MCP 写入——auth 请人工经市场页配置' : `${k} 不接受 MCP 写入——请人工经市场页配置`);
  }
}

/** 自产台、SOP 台不经门户独占，门户范围对它们不起作用：只许 all（写库前调用） */
function checkAccessTarget(url: string, given: { access: string } | undefined): void {
  if (given && isInternalTarget(url) && given.access !== 'all') bad('自产台、SOP 台还能从 /apps、/sop 直接打开，门户访问范围对它们不起作用；只能设 all');
}

/** 写入后的访问范围：显式给了就用；没给时，新建或新带上凭据的外部台收紧为 admin（凭据不默认对全员开放） */
function applyAccess(id: number, url: string, given: { access: string; logins: string[] } | undefined, credentialedNow: boolean, credentialedBefore: boolean, curAccess: string | null): void {
  if (given) { svc<WorkbenchService>('workbench').setAccess(id, given.access, given.logins); return; }
  if (isInternalTarget(url)) return;
  if (credentialedNow && !credentialedBefore && (curAccess ?? 'all') === 'all') svc<WorkbenchService>('workbench').setAccess(id, 'admin', []);
}

/** 门户名单新写入不再收 odoo:<登录名>（Odoo 已下线）：改台时原来就有的可以留着，新加的回 400 */
function rejectNewOdooLogins(given: { logins: string[] } | undefined, existing: string[]): void {
  const fresh = given ? newOdooEntries(given.logins, existing) : [];
  if (fresh.length) bad(`access_logins 不再收 odoo:<登录名>（Odoo 已下线），改写成 user:<主体>：${fresh.join('、')}`);
}

// CRUD 共用核心（REST 与 MCP workbench_register/update/unregister 同链）：
// MCP 面不接受 auth 字段（凭据只经人工 REST/表单——安全边界内置）
function workbenchCreateCore(body: any, ctx: WriteCtx = { subject: 'anonymous' }): ReturnType<typeof rowToWorkbench> {
  if (ctx.viaMcp) mcpWorkbenchGuard(body);
  const { _access: givenAccess, ...f } = validateWorkbenchBody(body);
  checkAccessTarget(f.url, givenAccess);
  rejectNewOdooLogins(givenAccess, []);
  const adm = admitOrDeny('register', f.url);
  checkHealthPath(f.url, f.health_path ?? '');
  // #1287 统筹代定（issue 评论 2026-12-10 05:03Z）：建台「用途」服务端必填，只对新建生效——放在 url 准入与 health 门之后：
  // 错误优先级不变（先地址类 403/400，后用途 400）。编辑路径（workbenchUpdateCore，partial）不拦：存量台零迁移。
  if (!String(f.description ?? '').trim()) bad('description（用途/台说明）缺失：建台必填（#1287 服务端必填，统筹代定 2026-12-10）——请填写这项后再提交');
  const row = svc<WorkbenchService>('workbench').accessTransaction(() => {
    const r = svc<WorkbenchService>('workbench').createByNamed({ type: 'web', icon: '', description: '', category: '', tags: '[]', enabled: 1, health_path: '', sort: 0, auth_config: '', cookie_set_id: 0, ...f }) as unknown as { lastInsertRowid: number | bigint };
    const id = Number(r.lastInsertRowid);
    applyAccess(id, f.url, givenAccess, isCredentialed({ url: f.url, auth_config: f.auth_config ?? '', cookie_set_id: f.cookie_set_id ?? 0 }), false, 'all');
    return svc<WorkbenchService>('workbench').byId(id) as unknown as WorkbenchRow;
  });
  if (adm.allowlisted) ctx.auditOk = auditAllow('register', URL_POLICY, adm.key!, row.id, ctx.subject);
  return rowToWorkbench(row);
}

function workbenchUpdateCore(id: number, body: any, ctx: WriteCtx = { subject: 'anonymous' }): ReturnType<typeof rowToWorkbench> {
  const cur = svc<WorkbenchService>('workbench').byId(id) as unknown as WorkbenchRow | undefined;
  if (!cur) throw new HttpError(404, `workbench not found: ${id}`);
  if (ctx.viaMcp) mcpWorkbenchGuard(body);
  const { _access: givenAccess, ...f } = validateWorkbenchBody(body, true);
  // 掩码回传保护（url 面）：编辑表单从 API 取到的是掩码值，原样回传视为「未变更」
  if (f.url !== undefined && f.url.includes('=****') && f.url !== cur.url) delete f.url;
  // #258：url 未变（原样或同一规范化 key、同 fragment）= 纯元数据更新，沿旧行原 url（存量公网行不因改名被拒/删）；
  // scheme/host/port/path/query 任一变化都是新 url，必须重新准入
  if (f.url !== undefined && (f.url === cur.url || sameTarget(cur.url, f.url))) delete f.url;
  if (ctx.viaMcp && f.url !== undefined && isCredentialed(cur)) throw new HttpError(403, '带凭据的台不能经 MCP 改地址——请人工经市场页修改');
  checkAccessTarget(f.url ?? cur.url, givenAccess);
  rejectNewOdooLogins(givenAccess, loginsOf(cur));
  const adm = f.url !== undefined ? admitOrDeny('update', f.url) : null;
  if (f.url !== undefined || f.health_path !== undefined) checkHealthPath(f.url ?? cur.url, f.health_path ?? cur.health_path ?? '');
  const merged = { ...cur, ...f };
  const row = svc<WorkbenchService>('workbench').accessTransaction(() => {
  svc<WorkbenchService>('workbench').updateAll({
    name: merged.name, url: merged.url, type: merged.type, icon: merged.icon,
    description: merged.description, category: merged.category, tags: merged.tags,
    enabled: merged.enabled, health_path: merged.health_path, sort: merged.sort,
    auth_config: merged.auth_config ?? '', cookie_set_id: (merged as any).cookie_set_id ?? 0, id,
  });
  if (!givenAccess && isInternalTarget(merged.url) && cur.access !== 'all') svc<WorkbenchService>('workbench').setAccess(id, 'all', []);
  else applyAccess(id, merged.url, givenAccess, isCredentialed(merged), isCredentialed(cur), cur.access);
  return svc<WorkbenchService>('workbench').byId(id) as unknown as WorkbenchRow;
  });
  if (adm?.allowlisted) ctx.auditOk = auditAllow('update', URL_POLICY, adm.key!, id, ctx.subject);
  return rowToWorkbench(row);
}

// 删卡片连带它的台库（bench-card-delete.ts）：台库里有数据时要管理层并且确认，删前留备份；卡片本身那一份和台的登记在一个事务里
async function workbenchDeleteCore(id: number, deleter: CardDeleter = { kind: 'anonymous' }, confirmBenchData = false): Promise<{ ok: boolean; deleted: number }> {
  // 第 6 步（WM_APP_DATA_STORE 不是 main）：台的卡片的台库里有这个台的提交和附件，删卡片就是删它们——先对齐进台库，让下面那道门看得到规模
  const cardRow = svc<WorkbenchService>('workbench').byId(id) as { url?: unknown } | undefined;
  const appSlug = cardRow && typeof cardRow.url === 'string' ? await svc<AppDataService>('appData').beforeCardDelete(cardRow.url, id) : null;
  const out = await deleteCardWithBench({
    id, deleter, confirmBenchData,
    exists: () => !!svc<WorkbenchService>('workbench').byId(id),
    deleteCard: (slug) => {
      const r = svc<WorkbenchService>('workbench').delete(id);
      if (!r.changes) throw new HttpError(404, `workbench not found: ${id}`);
      dropWorkbenchVars(id); // #336 变量随台删除
      // issue #9：删除工作台同步清掉各驾驶舱对它的面板引用——否则悬空面板会让之后每次保存布局 400。挂这张卡片的台的视图面板一起摘
      const cocks = svc<CockpitService>('cockpit').all() as unknown as CockpitRow[];
      for (const c of cocks) {
        let panels: PanelConfig[];
        try { panels = JSON.parse(c.layout_config || '[]'); } catch { continue; }
        const kept = panels.filter((p) => p.workbenchId !== id && !(slug && p.kind === 'bench-view' && p.bench === slug));
        if (kept.length !== panels.length) {
          svc<CockpitService>('cockpit').setLayout(c.id, JSON.stringify(kept));
        }
      }
    },
  });
  // #452 G2：台已删掉，未撤销会话里指向它的 工具@台 当场剔除（不再等下次保存）。剔除失败不影响删台：调用侧对已删台本就 fail-closed，保存时也会剔
  try { pruneGrantsOfDeletedBench(id); } catch (e) { console.warn(`[mcp] 台 ${id} 已删除，剔除指向它的按台授权失败（下次保存授权时仍会剔除）：${(e as Error)?.message ?? e}`); }
  if (appSlug) {
    // 门过了、卡片删了（台库删前留了备份）：主库那份和附件字节一起删，不然以后再登记卡片时会按主库重抄回来
    const files = await svc<AppDataService>('appData').filePaths(appSlug);
    await svc<AppDataService>('appData').dataDelete(appSlug);
    for (const f of files) { try { rmSync(join(dataDir, f), { force: true }); } catch { /* 已删 */ } }
    await svc<AppDataService>('appData').filesDelete(appSlug);
  }
  return out;
}

/**
 * #452 G2：一批台删掉后，把未撤销会话 grants 里指向它们的 `工具@台` 剔掉。每个改到的会话写一行 grants_update 审计
 * （actor 写明来源：删台 system:workbench-delete、整库导入替换 system:import-replace；before/after 如实，与 #1317 直接保存
 * 同一张表、同一事务）；全局授权、别的台、已撤销会话不动；未结申请不动（批准时已对已删台整单 409）。返回改到的会话数。
 */
function pruneGrantsOfDeletedBenches(wids: ReadonlySet<number>, actor: string, note: string): number {
  if (wids.size === 0) return 0;
  const mcp = svc<McpService>('mcp');
  const live = (mcp.sessions() as Array<{ id: number; grants: string; revoked_at: string | null }>).filter((s) => !s.revoked_at);
  let changed = 0;
  mcp.accessTxBegin();
  try {
    for (const s of live) {
      const before = parseToolList(s.grants);
      const after = before.filter((t) => { const w = parseGrant(t).wid; return w === null || !wids.has(w); });
      if (after.length === before.length) continue;
      mcp.sessionGrants(s.id, JSON.stringify(after));
      mcp.grantAuditInsert(s.id, null, 'grants_update', actor, JSON.stringify(before), JSON.stringify(after), note);
      changed++;
    }
    mcp.accessTxCommit();
  } catch (e) {
    mcp.accessTxRollback();
    throw e;
  }
  return changed;
}
function pruneGrantsOfDeletedBench(wid: number): number {
  return pruneGrantsOfDeletedBenches(new Set([wid]), 'system:workbench-delete', `台 ${wid} 已删除，剔除指向它的按台授权`);
}

/** 审计主体：只认已核的管理口令；X-Market-Client 等自报头不算身份 */
const restSubject = (req: express.Request) => (adminHeaderOk(req) ? 'admin' : 'anonymous');

// ---------- 健康检查 ----------
function typeOf(key: string): TypeRow | undefined {
  return svc<WorkbenchService>('workbench').typeByKey(key) as unknown as TypeRow | undefined;
}

async function checkOne(w: WorkbenchRow): Promise<ReturnType<typeof rowToWorkbench>> {
  // #1086：对应到数据视图台的卡片按台的状态显示（台在就是在线），不对它的地址做外部探测——同源地址探出来只会是登录门或市场自己的页面
  let linked = false;
  try { linked = benchOfCard(w.id) !== null; } catch { linked = false; }
  if (linked) {
    svc<WorkbenchService>('workbench').markSelfUp(w.id);
    return rowToWorkbench(svc<WorkbenchService>('workbench').byId(w.id) as unknown as WorkbenchRow);
  }
  // 地址是市场自己的 /use/<台>、还没对应：记「待对应」并写下一步，不判离线
  const ownRef = ownUseRef(w.url, [marketPublicOrigin(), `http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`]);
  if (ownRef !== null) {
    svc<WorkbenchService>('workbench').markPendingLink(w.id, pendingLinkError(ownRef), new Date().toISOString().slice(0, 19).replace('T', ' '));
    return rowToWorkbench(svc<WorkbenchService>('workbench').byId(w.id) as unknown as WorkbenchRow);
  }
  // 自产台（url 以 / 开头）由本服务静态托管：不发 HTTP 探测，但要核实台本身还在——
  // /apps/<slug>/ 要求台存在，/sop/<slug>/ 要求 SOP 存在且已上架；否则记 down（台被删或下架后卡片不再显示在线）
  if (w.url.startsWith('/')) {
    const self = /^\/(apps|sop)\/([a-z0-9][a-z0-9-]*)(\/|$)/.exec(w.url);
    if (self) {
      const a = (self[1] === 'sop' ? svc<AppService>('app').sopBySlug(self[2]) : svc<AppService>('app').bySlug(self[2])) as unknown as AppRow | undefined;
      const why = !a ? `${self[1] === 'sop' ? 'SOP' : '自产台'}不存在：${self[2]}` : self[1] === 'sop' && a.status !== 'published' ? `SOP 状态为 ${a.status}，未上架` : '';
      if (why) {
        svc<WorkbenchService>('workbench').markDownWithError(w.id, why);
        return rowToWorkbench(svc<WorkbenchService>('workbench').byId(w.id) as unknown as WorkbenchRow);
      }
    }
    svc<WorkbenchService>('workbench').markSelfUp(w.id);
    const selfRow = svc<WorkbenchService>('workbench').byId(w.id) as unknown as WorkbenchRow;
    return rowToWorkbench(selfRow);
  }
  // 兜底：对外断开时，任何调用方都不去探外部地址，也不改这个台的状态（不然会被记成离线、污染副本）
  if (outboundOff()) { noteBlocked('health-check', w.url); return rowToWorkbench(w); }
  const t = typeOf(w.type);
  const settings = getSettings();
  // issue #8：坏 health_path / 非法组合不得让单测整体 500——探测目标构造失败时该台记 down
  let target: string;
  try {
    // #258 U15：实际生效的 health_path（台自己的或类型继承的）在探测处统一按台 origin 核——存量/类型/导入/MCP 同一处兜住
    const effective = w.health_path || t?.health_path || '';
    try { checkHealthPath(w.url, effective); } catch (e: any) { throw new Error(`health_path 被拒：${e?.extra?.message ?? e?.message}`); }
    target = composeProbeUrl(w.url, effective);
  } catch (e: any) {
    const reason = String(e?.message ?? e);
    svc<WorkbenchService>('workbench').markDownWithError(w.id, reason);
    const row = svc<WorkbenchService>('workbench').byId(w.id) as unknown as WorkbenchRow;
    return rowToWorkbench(row);
  }
  // probe 内部 assertHttpUrl 在 try 外（残缺 URL 如 http:// 会在断言处抛）——再兜一层，
  // 目标不可探测一律记 down 不炸单测/全测
  let result: Awaited<ReturnType<typeof probe>>;
  try {
    result = await probe(target, {
      method: t?.health_method || 'GET',
      timeoutMs: Number(settings.health_timeout_ms) || 5000,
      expectStatus: t?.expect_status ?? null,
    });
  } catch (e: any) {
    const reason = String(e?.message ?? e);
    svc<WorkbenchService>('workbench').markDownWithError(w.id, `探测失败：${reason}`);
    const row = svc<WorkbenchService>('workbench').byId(w.id) as unknown as WorkbenchRow;
    return rowToWorkbench(row);
  }
  svc<WorkbenchService>('workbench').applyProbeResult({ status: result.status, latency: result.latency_ms, code: result.http_code, error: result.error, id: w.id });
  const row = svc<WorkbenchService>('workbench').byId(w.id) as unknown as WorkbenchRow;
  return rowToWorkbench(row);
}

// 台驱逐冷却（与 a2a-net peer 驱逐冷却同名不同物·命名区分，direct-53caaed3）：
// 连续 down 的台进入 24h 冷却窗，窗内每窗只探一次（防 flapping）。up 即清零；内存态（重启清零，保守）。
const EVICT_COOLDOWN_MS = Number(process.env.A2A_EVICT_COOLDOWN_MS) > 0 ? Number(process.env.A2A_EVICT_COOLDOWN_MS) : 24 * 3_600_000; // 测试可加速
const downSince = new Map<number, number>();
const lastProbeAt = new Map<number, number>();
registerWorkbenchRoutes(http, { wrap, listWorkbenches, maskForApi, restSubject, workbenchCreateCore, workbenchUpdateCore, workbenchDeleteCore, adminTokenOk: (req) => adminHeaderOk(req), checkOne, downSince, lastProbeAt, EVICT_COOLDOWN_MS });

// ---------- 驾驶舱 CRUD（任务驾驶舱：多工作台分屏组合视图） ----------
// 驾驶舱的读应答带 can.edit：就是写请求总门对这个请求的判断（本机命令行照旧算属主；其余要有效口令或站内管理员，且同源）
const cockpits = cockpitAccess({
  adminOk: (req) => settingsAdminRead(req), // 和设置页的管理员读同一个判断（定义在后面，请求期才调用）
  crossOriginDenied: (req) => req.headers['sec-fetch-site'] === 'cross-site' || (!!req.headers.origin && !originIsThisSurface(req) && !devOriginOk(req)),
});
registerCockpitRoutes(http, { can: cockpits.can, gate: cockpits.gate });

// ---------- 自产台（台生成器：AI 发布 API + 全版本快照，发布即入册） ----------
const appsRoot = join(dataDir, 'apps');
const sopMapRoot = join(dataDir, 'sop-process-maps');
initializeTaskCenter(appsRoot);
startWorkbenchEventWorker(); // 工作台事件 v1（人提交 → 事件 → 团队接单）；表随 initializeTaskCenter 建
// #198（监督席裁 A·P11 回归修复）：自产台按台令牌——CSP sandbox 下页面源为 null，
// 交付空间模式（页面调本台 data/files）靠「Origin: null + X-App-Token 匹配 slug」放行 CORS。
const APP_TOKEN_KEY_FILE = join(dataDir, '.wm-app-token.key');
initSubmitterTickets(dataDir); // 8f-2：提交人票据的密钥（单独一把，不和台令牌共用）
selfCheckSubmitterTickets(); // 8f-2 启动自检：验不对就关掉票据（不出、不认）
let _appTokenKey = '';
// 登录门首次 enforce：按台令牌永久有效，开门之前它在公网页面上谁都拿得到；登录门又对带令牌的 data/files 直接放行，
// 所以首次 enforce 启动时换一把新密钥（旧令牌全部作废），写记号 .wm-app-token.gate 后不再重复。原子替换、权限 600、日志不记密钥。
// 写不进去（只读卷）：本进程用随机密钥（旧令牌同样作废，重启再换），不写记号
const APP_TOKEN_GATE_MARK = join(dataDir, '.wm-app-token.gate');
if (loginGate.enforced && !existsSync(APP_TOKEN_GATE_MARK)) {
  const fresh = randomBytes(32).toString('hex');
  try {
    const tmp = `${APP_TOKEN_KEY_FILE}.${process.pid}.tmp`;
    writeFileSync(tmp, fresh, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, APP_TOKEN_KEY_FILE);
    writeFileSync(APP_TOKEN_GATE_MARK, JSON.stringify({ rotated_at: new Date().toISOString(), reason: 'login-gate-enforce' }) + '\n', { mode: 0o600 });
    console.warn('[login-gate] 首次 enforce：已轮换按台令牌密钥，开门前发出的台令牌全部作废（已打开的自产台页面刷新即可）');
  } catch {
    console.warn('[login-gate] 首次 enforce：按台令牌密钥写不进 DATA_DIR，本进程改用随机密钥（旧令牌作废，重启后会再换一次）');
  }
  _appTokenKey = fresh;
}
function appTokenKey(): string {
  if (_appTokenKey) return _appTokenKey;
  try {
    _appTokenKey = String(readFileSync(APP_TOKEN_KEY_FILE, 'utf8')).trim();
  } catch { /* 首次 */ }
  if (!_appTokenKey) {
    _appTokenKey = randomBytes(32).toString('hex');
    try { writeFileSync(APP_TOKEN_KEY_FILE, _appTokenKey, { mode: 0o600 }); } catch { /* 只读卷降级：进程内随机（重启失效·可接受） */ }
  }
  return _appTokenKey;
}
/** 本台在市场里的卡片编号（注入页面供读写 /api/workbenches/:id/vars 用；没登记卡片时为 null）。台重新登记换了编号也跟着变，页面不必写死 */
function wmWorkbenchIdFor(url: string): number | null {
  try { const w = svc<WorkbenchService>('workbench').marketAppIdByUrl(url) as { id: number } | undefined; return w && Number.isInteger(w.id) ? w.id : null; } catch { return null; }
}
/** 台令牌（HMAC-SHA256(slug, key)·不可跨台复用） */
function wmAppToken(slug: string): string {
  return createHmac('sha256', appTokenKey()).update(String(slug)).digest('hex');
}
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** 系统占用的 LayerFS 项目名（技能库等）：台 slug 不得与之相同——否则台的发布、迁移、删台会写到或删掉系统项目。新增系统项目在这里登记。 */
const LAYERFS_SKILLS_PROJECT = 'wm-skills';
const LAYERFS_SYSTEM_PROJECTS: ReadonlySet<string> = new Set([LAYERFS_SKILLS_PROJECT]);
const MAX_APP_FILES = 64;
const MAX_APP_TOTAL_BYTES = 100 * 1024 * 1024;

/**
 * 取一个台。正在删除的台（status = deleting：删台已经删了它的卡片、远端或本地还没删完，见 deleteAppCascade）：
 * 读按不存在处理（和不存在同一个 404）；forWrite（提交、上传、改备注、软删、同步发布）回 409，说明正在删除
 */
function getApp(slug: string, forWrite = false): AppRow {
  const row = svc<AppService>('app').bySlug(slug) as unknown as AppRow | undefined;
  if (row && row.status === APP_DELETING) {
    if (forWrite) throw new HttpError(409, `台 ${slug} 正在删除，不接受写入`, { code: 'app_deleting' });
    throw new HttpError(404, `app not found: ${slug}`);
  }
  if (!row) throw new HttpError(404, `app not found: ${slug}`);
  return row;
}
const APP_DELETING = 'deleting';

function appDetail(a: AppRow) {
  const versions = (svc<AppService>('app').versions(a.id) as unknown as AppVersionRow[]).map(v => ({ ...v, shadow_status: (v as any).shadow_status ?? (v.commit_id ? 'succeeded' : 'pending'), shadow_error: String((v as any).shadow_error ?? '') }));
  const url = a.kind === 'sop' ? `/sop/${a.slug}/` : `/apps/${a.slug}/`;
  const wb = svc<WorkbenchService>('workbench').marketAppIdByUrl(url) as { id: number } | undefined;
  return { ...a, versions, workbench_id: wb?.id ?? null };
}

function validateAppFiles(raw: unknown, kind: 'app' | 'sop' = 'app'): { path: string; content: string }[] {
  if (!Array.isArray(raw) || raw.length === 0) bad('files 必须是非空数组 [{path, content}]');
  if (raw.length > MAX_APP_FILES) bad(`文件数超过上限 ${MAX_APP_FILES}`);
  let total = 0;
  const seen = new Set<string>();
  const files = raw.map((f: any) => {
    if (typeof f?.path !== 'string' || typeof f?.content !== 'string') bad('每个文件必须是 {path: string, content: string}（v1 仅支持 UTF-8 文本）');
    const p = posix.normalize(f.path.replace(/\\/g, '/'));
    if (p.length > 200 || p === '.' || p.startsWith('/') || p.startsWith('..') || p.includes('../')) bad(`文件路径非法: ${f.path}`);
    // 每一段和上传文件名同一条规则（upload-file-name.ts）：控制字符、DEL、方向控制符都拒；路径原样回显会被方向控制符倒着显示，所以转义后再写
    for (const seg of p.split('/')) if (!uploadNameOk(seg)) bad(`文件路径非法（含控制字符或方向控制符）: ${JSON.stringify(f.path).replace(/[^\x20-\x7e]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))}`);
    if (seen.has(p)) bad(`文件重复: ${p}`);
    seen.add(p);
    total += Buffer.byteLength(f.content, 'utf8');
    if (total > MAX_APP_TOTAL_BYTES) bad(`文件总量超过 ${MAX_APP_TOTAL_BYTES} 字节上限`);
    return { path: p, content: f.content };
  });
  // 入口检查按 kind 分流：app 类要 index.html（静态台入口）；sop 类要 sop.yaml（混合源，稍后校验）
  if (kind === 'sop') {
    if (!seen.has('sop.yaml')) bad('SOP 发布必须包含 sop.yaml（混合源）');
  } else if (!seen.has('index.html')) {
    bad('files 必须包含根目录 index.html（入口）');
  }
  // 数据契约写错在同步时就拦下，不留到业务提交时才 500
  const contract = files.find((f) => f.path === 'data-contract.json');
  if (contract) { try { parseContract(contract.content); } catch (e) { bad((e as Error).message); } }
  return files;
}

/** #94 S4 根修：快照路径统一解析——dataDir 相对形（'skill-snapshots/…'）为准；legacy 'server/data/…' 剥前缀；绝对路径直用（隔离实例自此真隔离——绝不因相对形落产库） */

function resolveSnap(p: string): string {
  // #601 P0：绝对路径若落在 dataDir/skill-snapshots 内＝合法（历史导入器存过绝对）→ 归一相对；域外仍封禁（K14）
  const _snapRoot = join(dataDir, "skill-snapshots");
  if (/^[A-Za-z]:[\\/]/.test(p) || p.startsWith("/")) {
    const abs = p.replace(/[\\/]+/g, "/");
    const root = _snapRoot.replace(/[\\/]+/g, "/");
    if (abs.startsWith(root + "/")) return join(_snapRoot, abs.slice(root.length + 1));
    return join(dataDir, "skill-snapshots", "_blocked_");
  }
  if (p.includes("..")) return join(dataDir, "skill-snapshots", "_blocked_");
  const rel = p.replace(/^server[\\/]data[\\/]/, "");
  return join(dataDir, rel);
}

/** #94 P2（L5）：物化目录保留策略——最新 3 版 ∪ 活跃版（回滚后活跃版不丢）；其余删除（Commit 在服务端=真源） */
function pruneAppDirs(slug: string): void {
  try {
    const a = svc<AppService>('app').bySlug(slug) as unknown as AppRow | undefined;
    if (!a) return;
    const vs = (svc<AppService>('app').versions(a.id) as { version: number }[]).map((v) => v.version).sort((x, y) => y - x);
    // #94 P2（L5）：活跃版优先 + 其余最新补足至 3——恒 ≤3 且含活跃（回滚后弃次新而非溢出）
    const keep = new Set<number>([a.active_version]);
    for (const v of vs) { if (keep.size >= 3) break; keep.add(v); }
    const root = join(appsRoot, slug);
    if (!existsSync(root)) return;
    // L15（加急）：只删**已落 Commit** 的版本目录——无 commit_id 一律保留（默认部署无服务=永不 prune·数据丢失灭类）
    const commitMap = new Map<number, string>();
    for (const v of svc<AppService>('app').versions(a.id) as any[]) commitMap.set(v.version, String(v.commit_id ?? ''));
    for (const d of readdirSync(root)) {
      const m = /^v(\d+)$/.exec(d);
      if (m && !keep.has(Number(m[1])) && commitMap.get(Number(m[1])) !== '') { try { rmSync(join(root, d), { recursive: true, force: true }); } catch { /* 下轮再试 */ } }
    }
  } catch { /* prune 失败不阻发布 */ }
}

function writeAppFiles(slug: string, version: number, files: { path: string; content: string }[]) {
  const dir = join(appsRoot, slug, `v${version}`);
  rmSync(dir, { recursive: true, force: true });
  let total = 0;
  for (const f of files) {
    const abs = join(dir, f.path);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, f.content, 'utf8');
    total += Buffer.byteLength(f.content, 'utf8');
  }
  return { file_count: files.length, total_bytes: total };
}

/** 发布即入册：自产台自动注册进 workbenches（type=market-app），门户/驾驶舱/市场全链立即可用 */
function syncWorkbenchRegistration(a: AppRow): number {
  const url = a.kind === 'sop' ? `/sop/${a.slug}/` : `/apps/${a.slug}/`;
  const icon = a.kind === 'sop' ? '📋' : '🧩';
  const category = a.kind === 'sop' ? 'SOP 台' : '自产台';
  admitOrDeny('register', url); // #258 同核：自动登记也只收托管白名单形态
  const cur = svc<WorkbenchService>('workbench').idByUrl(url) as { id: number } | undefined;
  if (cur) {
    svc<WorkbenchService>('workbench').renameDescByUrl(a.title, a.description, cur.id);
    return cur.id;
  }
  const r = svc<WorkbenchService>('workbench').registerMarketApp(a.title, url, icon, a.description, category) as unknown as { lastInsertRowid: number | bigint };
  return Number(r.lastInsertRowid);
}

// ---------- SOP 台：混合源（sop.yaml）解析与校验 ----------
interface SopStep { key: string; title: string; body?: string }
interface SopManifest { title: string; code?: string; description?: string; steps: SopStep[] }

/** 校验并解析 sop.yaml（混合源：结构化字段 + 步骤内嵌 HTML 块）；抛 HttpError 说明缺什么 */
function parseSopManifest(yamlText: string): SopManifest {
  let doc: Record<string, unknown>;
  try {
    doc = parseYaml(yamlText) as Record<string, unknown>;
  } catch (e) {
    throw new HttpError(400, `sop.yaml 解析失败: ${(e as Error).message}`);
  }
  if (!doc || typeof doc !== 'object') throw new HttpError(400, 'sop.yaml 必须是对象');
  const title = typeof doc.title === 'string' ? doc.title.trim() : '';
  if (!title) throw new HttpError(400, 'sop.yaml 缺少 title');
  const rawSteps = Array.isArray(doc.steps) ? doc.steps : [];
  if (rawSteps.length === 0) throw new HttpError(400, 'sop.yaml 缺少 steps（至少一步）');
  const steps: SopStep[] = [];
  const seen = new Set<string>();
  for (const s of rawSteps) {
    const o = s as Record<string, unknown>;
    const key = typeof o.key === 'string' ? o.key.trim() : '';
    const st = typeof o.title === 'string' ? o.title.trim() : '';
    if (!/^[a-z0-9][a-z0-9_-]*$/i.test(key)) throw new HttpError(400, `步骤 key 非法（字母数字开头，允许 _ -）: ${JSON.stringify(o.key)}`);
    if (!st) throw new HttpError(400, `步骤 ${key} 缺少 title`);
    if (seen.has(key)) throw new HttpError(400, `步骤 key 重复: ${key}`);
    seen.add(key);
    steps.push({ key, title: st, body: typeof o.body === 'string' ? o.body : undefined });
  }
  return {
    title, steps,
    code: typeof doc.code === 'string' ? doc.code.trim() : undefined,
    description: typeof doc.description === 'string' ? doc.description.trim() : undefined,
  };
}

function readActiveManifest(slug: string): { manifest: SopManifest; app: AppRow } | null {
  const a = svc<AppService>('app').sopBySlug(slug) as unknown as AppRow | undefined;
  if (!a) return null;
  const yamlPath = join(appsRoot, slug, `v${a.active_version}`, 'sop.yaml');
  if (!existsSync(yamlPath)) return null;
  return { manifest: parseSopManifest(readFileSync(yamlPath, 'utf8')), app: a };
}

/** #164 P1①（批派令尾件）：patch 合并——活跃版本文件树 + {set,delete} 片段 → 合并后全文件集 + diff 摘要 */
function mergePatchFiles(slug: string, activeVersion: number, patch: any): { files: { path: string; content: string }[]; diff: { added: string[]; modified: string[]; removed: string[] } } {
  const setList = Array.isArray(patch?.set) ? patch.set : [];
  const delList = Array.isArray(patch?.delete) ? patch.delete.map((x: unknown) => String(x)) : [];
  if (!setList.length && !delList.length) bad('patch 必须含 set 或 delete 非空数组');
  const baseDir = join(appsRoot, slug, `v${activeVersion}`);
  const base = new Map<string, string>();
  if (existsSync(baseDir)) {
    (function walk(d: string, rel: string) {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const abs = join(d, e.name);
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) walk(abs, r);
        else base.set(r, readFileSync(abs, 'utf8'));
      }
    })(baseDir, '');
  }
  const added: string[] = [], modified: string[] = [], removed: string[] = [];
  for (const f of setList) {
    const path = String(f?.path ?? '').replace(/^\/+/, '');
    const content = String(f?.content ?? '');
    if (!path) bad('patch.set 项缺 path');
    if (base.has(path)) { if (base.get(path) !== content) modified.push(path); }
    else added.push(path);
    base.set(path, content);
  }
  for (const path of delList) {
    if (base.has(path)) { base.delete(path); removed.push(path); }
  }
  return { files: [...base.entries()].map(([path, content]) => ({ path, content })), diff: { added, modified, removed } };
}

/** 发布/重发逻辑：返回响应体与状态码。
 *  属主 2026-11-02 来源收敛后只有两类调用方：GitHub main 同步（syncAppFromGithub，带 source）与 task-center 内置元台的人工面。 */
function publishAppBody(b: any, source?: { repo: string; path: string; commit: string }): { status: number; body: object } {
  const slug = typeof b.slug === 'string' ? b.slug.trim().toLowerCase() : '';
  if (!SLUG_RE.test(slug)) bad('slug 必须是小写字母/数字/连字符（≤64 字符，字母或数字开头）');
  if (layerfsReservedSlug(slug)) bad('slug 是系统保留名（LayerFS 系统项目），换一个');
  const kind = b.kind === 'sop' ? 'sop' : 'app';
  // #164 P1①：三种发布形态——全量 files / patch{set,delete}+base_version（合并活跃版）/ 两者皆无＝错
  let files: { path: string; content: string }[];
  let patchDiff: { added: string[]; modified: string[]; removed: string[] } | null = null;
  const hasFull = Array.isArray(b.files);
  const hasPatch = b.patch && (Array.isArray(b.patch.set) || Array.isArray(b.patch.delete));
  if (hasPatch && !hasFull) {
    const baseVersion = Number(b.base_version ?? svc<AppService>('app').bySlug(String(b.slug ?? '').trim().toLowerCase())?.active_version ?? 0);
    if (!Number.isInteger(baseVersion) || baseVersion <= 0) bad('patch 发布需 base_version（或缺省取当前活跃版本）且该台已存在版本');
    const merged = mergePatchFiles(String(b.slug ?? '').trim().toLowerCase(), baseVersion, b.patch);
    files = validateAppFiles(merged.files, kind);
    patchDiff = merged.diff;
  } else {
    files = validateAppFiles(b.files, kind);
  }
  const existing = svc<AppService>('app').bySlug(slug) as unknown as AppRow | undefined;
  if (existing?.status === APP_DELETING) throw new HttpError(409, `台 ${slug} 正在删除，不接受写入`, { code: 'app_deleting' });
  if (existing && existing.kind !== kind) bad(`slug 已被 ${existing.kind} 类台占用，kind 不可切换`);

  // SOP 类发布面：sop.yaml 必在且可解析、changelog 必填（版本化治理）
  let changelog = '';
  if (kind === 'sop') {
    const yf = files.find((f) => f.path === 'sop.yaml');
    if (!yf) throw new HttpError(400, 'SOP 发布必须包含 sop.yaml（混合源：结构化字段 + 步骤内嵌 HTML）');
    const parsedManifest = parseSopManifest(yf.content);
    const processMap = files.find(f => f.path === PROCESS_FILE);
    if (processMap) {
      try { parseSopProcess(processMap.content, parsedManifest.steps); } catch (e) { bad((e as Error).message); }
    }
    const meta = (parseYaml(yf.content) as any).meta;
    if (slug !== 'task-center' && meta !== undefined) bad('meta 仅允许 task-center 内置元台');
    if (slug === 'task-center' && (meta !== 'task-center' || taskCenterSteps.some(s => !parsedManifest.steps.some(v => v.key === s.key)))) bad('task-center 必须保留 meta 与六个固定步骤');
    changelog = typeof b.changelog === 'string' ? b.changelog.trim() : '';
    if (!changelog) throw new HttpError(400, 'SOP 发布必须携带 changelog（本版改了什么）');
  } else if (typeof b.changelog === 'string' && b.changelog.trim()) {
    changelog = b.changelog.trim();
  }

  // ── 发布内容门禁（S1·采购席反馈 P1/v16 事故锚·判据先红 publish-gate-smoke）──
  // 三闸全放发布入口服务端：①空 content 拒（v16 实证：空串照发上线 0 字节 2 分钟）
  // ②对前版体积骤降>50% 拒（显式 force:true 可越——合法瘦身通道）③HTML div 开闭配对失衡拒。
  const force = b.force === true;
  for (const f of files) {
    if (f.content.trim() === '') throw new HttpError(400, `发布门禁：${f.path} 内容为空（v16 事故锚——空文件照发曾致生产页 0 字节）`);
    if (/\.html?$/i.test(f.path)) {
      const opens = (f.content.match(/<div\b/gi) ?? []).length;
      const closes = (f.content.match(/<\/div\s*>/gi) ?? []).length;
      if (opens !== closes) throw new HttpError(400, `发布门禁：${f.path} div 开闭不配对（开 ${opens} / 闭 ${closes}）`);
    }
  }
  if (existing && !force) {
    const prev = svc<AppService>('app').versionsMax(existing.id) as { v: number | null };
    if (prev.v !== null && prev.v > 0) {
      const prevRow = appVersionTotalBytes(existing.id, prev.v);
      const prevBytes = prevRow?.total_bytes ?? 0;
      const newBytes = files.reduce((s, f) => s + Buffer.byteLength(f.content, 'utf8'), 0);
      if (prevBytes > 0 && newBytes < prevBytes * 0.5) {
        throw new HttpError(400, `发布门禁：体积骤降（前版 ${prevBytes}B → 本版 ${newBytes}B，降幅>${Math.round((1 - newBytes / prevBytes) * 100)}%）——若为有意精简请携带 force:true`);
      }
    }
  }

  let appRow: AppRow;
  let version: number;
  if (existing) {
    // 重新发布 = 新版本快照（title/description/created_by/code 缺省保留原值）
    const title = typeof b.title === 'string' && b.title.trim() ? b.title.trim() : existing.title;
    const description = b.description !== undefined ? String(b.description) : existing.description;
    const created_by = typeof b.created_by === 'string' && b.created_by.trim() ? b.created_by.trim() : existing.created_by;
    const code = typeof b.code === 'string' && b.code.trim() ? b.code.trim() : existing.code;
    const maxV = svc<AppService>('app').versionsMax(existing.id) as { v: number | null };
    version = (maxV.v ?? 0) + 1;
    const st = writeAppFiles(slug, version, files);
    svc<AppService>('app').updatePublish(existing.id, title, description, created_by, code, version);
    svc<AppService>('app').versionInsert(existing.id, version, st.file_count, st.total_bytes, created_by, changelog);
    appRow = getApp(slug);
  } else {
    if (typeof b.title !== 'string' || !b.title.trim()) bad('首次发布必须提供 title');
    const created_by = String(b.created_by ?? '');
    const code = typeof b.code === 'string' ? b.code.trim() : '';
    const st = writeAppFiles(slug, 1, files);
    const r = svc<AppService>('app').createFirst({ slug, title: b.title.trim(), description: String(b.description ?? ''), createdBy: created_by, kind, code, status: kind === 'sop' ? 'draft' : 'active' }) as unknown as { lastInsertRowid: number | bigint };
    svc<AppService>('app').versionInsertFirst(Number(r.lastInsertRowid), st.file_count, st.total_bytes, created_by, changelog);
    version = 1;
    appRow = getApp(slug);
  }
  if (source) {
    svc<AppService>('app').setSource(appRow.id, source.repo, source.path);
    svc<AppService>('app').setVersionCommit(appRow.id, version, source.commit);
    appRow = getApp(slug);
  }
  // Shadow remains non-blocking; persist each outcome so failures are visible and retryable.
  if (!layerfsReservedSlug(slug)) void layerfsPublish(layerfsProjectName(slug), files, String(changelog ?? `[publish] v${version}`)).then((out) => {
    try { recordLayerFsShadowOutcome(db, slug, version, layerfsProjectName(slug), out); }
    catch (e) { console.warn(`[P1-shadow] outcome persistence failed: ${slug} v${version}: ${String((e as Error).message).slice(0,100)}`); }
  }).catch((e) => {
    console.warn(`[P1-shadow] publish promise failed: ${slug} v${version}: ${String((e as Error).message).slice(0,100)}`);
    try { recordLayerFsShadowOutcome(db, slug, version, layerfsProjectName(slug), null); }
    catch (persistErr) { console.warn(`[P1-shadow] failure status persistence failed: ${String((persistErr as Error).message).slice(0,100)}`); }
  }); // fire-and-forget: keep local publication responsive
  pruneAppDirs(slug); // #94 P2（L5）：发布后留 3 版 ∪ 活跃

  // app 类发布即入册；sop 类走状态机——draft 不入册，publish 时入册
  const workbench_id = appRow.kind === 'app' ? syncWorkbenchRegistration(appRow) : 0;
  // #132 R1 软防护（监督席直裁）：发布响应带 served_version 基线（发布者可见供 diff 自查·不做跨域强制校验）
  return { status: existing ? 200 : 201, body: { ok: true, slug: appRow.slug, version, served_version: existing ? (version - 1) : 0, diff: patchDiff, patch_base_version: patchDiff ? Number(b.base_version ?? 0) : undefined, workbench_id, kind: appRow.kind, status: appRow.status, app: appDetail(appRow) } };
}

// #164 P1③（监督席 direct-848bcf34）：60s 同 slug 发布锁——异会话窗口内重发 409（双发互踩第二例防线）；同会话续发放行；force:true 显式越锁
const PUBLISH_LOCK_MS = Number(process.env.PUBLISH_LOCK_MS) > 0 ? Number(process.env.PUBLISH_LOCK_MS) : 60_000; // 测试可加速
const lastPublishBySlug = new Map<string, { at: number; who: string }>();
function publishLockGuard(slug: string, who: string, force: boolean): { ok: true } | { ok: false; hint: string } {
  const prev = lastPublishBySlug.get(slug);
  const now = Date.now();
  if (prev && !force && prev.who !== who && now - prev.at < PUBLISH_LOCK_MS) {
    return { ok: false, hint: `同 slug 60s 内已被另一会话发布（${prev.who}·${Math.ceil((PUBLISH_LOCK_MS - (now - prev.at)) / 1000)}s 后解锁）——发布前请先 GET served 基线做 diff；确需覆盖带 force:true` };
  }
  lastPublishBySlug.set(slug, { at: now, who });
  return { ok: true };
}

/** 属主 2026-11-02 来源收敛：自产台与 SOP 台只接受 GitHub 仓库 main 分支，直接传文件/patch 的发布一律拒（task-center 内置元台除外，仍只认管理员人工面） */
const DIRECT_PUBLISH_CLOSED = '自产台与 SOP 台只接受 GitHub 仓库 main 分支：把文件合进仓库 main，再调 POST /api/apps/<slug>/sync（首次须带 source_repo，可选 source_path；本机 CLI 或管理员）或 MCP app_sync';

/** 从 GitHub main 头同步一版。给了 source_repo 即（重新）绑定来源——只走 REST（本机 CLI 或管理员）；不给则按已绑定来源重拉（MCP app_sync 只能这样）。
 *  main 头与活跃版同一 commit 且来源未变 → 不出新版本（unchanged:true）。 */
async function syncAppFromGithub(slug: string, b: any, who: string): Promise<{ status: number; body: object }> {
  slug = String(slug ?? '').trim().toLowerCase();
  if (!SLUG_RE.test(slug)) bad('slug 必须是小写字母/数字/连字符（≤64 字符，字母或数字开头）');
  if (slug === 'task-center') throw new HttpError(403, 'task-center 内置元台不从仓库同步');
  if (layerfsReservedSlug(slug)) bad('slug 是系统保留名（LayerFS 系统项目），换一个');
  const existing = svc<AppService>('app').bySlug(slug) as unknown as AppRow | undefined;
  if (existing?.status === APP_DELETING) throw new HttpError(409, `台 ${slug} 正在删除，不接受写入`, { code: 'app_deleting' });
  const rebind = b?.source_repo !== undefined;
  if (!existing && !rebind) bad('该台尚未登记来源：首次同步须带 source_repo（owner/repo），可选 source_path');
  let src: { repo: string; path: string };
  try { src = rebind ? normalizeSource(b.source_repo, b.source_path) : { repo: existing!.source_repo, path: existing!.source_path }; }
  catch (e) { if (e instanceof SourceError) throw new HttpError(e.status, e.message); throw e; }
  if (!src.repo) bad('该台还没有 GitHub 来源（来源收敛前直接发布的旧台）：请管理员带 source_repo 绑定一次');
  const kind = existing ? existing.kind : (b?.kind === 'sop' ? 'sop' : 'app');
  let pulled: { commit: string; files: { path: string; content: string }[] };
  try { pulled = await fetchMainFiles(src.repo, src.path); }
  catch (e) { if (e instanceof SourceError) throw new HttpError(e.status, e.message); throw e; }
  if (existing) {
    const active = (svc<AppService>('app').versions(existing.id) as unknown as AppVersionRow[]).find((v) => v.version === existing.active_version);
    if (active?.source_commit === pulled.commit && existing.source_repo === src.repo && existing.source_path === src.path) {
      return { status: 200, body: { ok: true, unchanged: true, slug, version: existing.active_version, source: { ...src, branch: SOURCE_BRANCH, commit: pulled.commit }, app: appDetail(existing) } };
    }
  }
  const short = pulled.commit.slice(0, 7);
  const changelog = (typeof b?.changelog === 'string' && b.changelog.trim()) ? b.changelog.trim() : `[github] ${src.repo}${src.path ? '/' + src.path : ''}@${SOURCE_BRANCH} ${short}`;
  const out = publishAppBody({ slug, kind, title: b?.title, description: b?.description, code: b?.code, created_by: (typeof b?.created_by === 'string' && b.created_by.trim()) || who, changelog, force: b?.force === true, files: pulled.files }, { ...src, commit: pulled.commit });
  return { status: out.status, body: { ...out.body, source: { ...src, branch: SOURCE_BRANCH, commit: pulled.commit } } };
}

registerAppRoutes(http, { appDetail, getApp, DIRECT_PUBLISH_CLOSED, sameOriginGuard, adminGuard, adminTokenCheck, publishLockGuard, publishAppBody, wrap, isAdmin, syncAppFromGithub, appsRoot, layerfsReservedSlug, layerfsPublish, layerfsProjectName, layerfsServiceBase });

// 版本回滚：activate 指定历史版本为当前生效快照（文件不动，只切换指针）；REST 与 MCP 共用
async function activateAppVersion(slug: string, vRaw: unknown): Promise<object> {
  const a = getApp(slug);
  const v = Number(vRaw);
  if (!Number.isInteger(v) || v < 1) bad('version 必须是正整数');
  const hit = svc<AppService>('app').versionExists(a.id, v) as { version: number } | undefined;
  if (!hit) throw new HttpError(404, `版本不存在: ${v}`);
  // L15c（加急）：冷重建**先验成再切指针**——失败/无 Commit 锚=拒回滚（线上版本不动）
  const dir2 = join(appsRoot, slug, `v${v}`);
  if (!existsSync(dir2)) {
    const vrow = (svc<AppService>('app').versions(a.id) as any[]).find((x) => x.version === v);
    if (!vrow?.commit_id) throw new HttpError(409, `v${v} 物化已清且无 Commit 锚——不可回滚（L15：未落 Commit 的版本不删·此态不应存在）`);
    const { base, token } = layerfsServiceBase();
    if (!base) throw new HttpError(502, `v${v} 为冷版本且 layerfs 服务未配置——拒回滚（不切指针）`);
    let rebuilt = false;
    try {
      const fr = await fetch(base.replace(/(?<!\/)\/+$/, '') + '/v1/projects/' + encodeURIComponent(layerfsProjectName(slug)) + '/branches/release/commits/' + encodeURIComponent(vrow.commit_id) + '/files', { headers: token ? { Authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(10000) });
      if (fr.ok) {
        const fj = await fr.json() as { files: { path: string; content: string }[] };
        for (const f of fj.files) { const abs = join(dir2, f.path); mkdirSync(join(abs, '..'), { recursive: true }); writeFileSync(abs, f.content, 'utf8'); }
        rebuilt = existsSync(dir2);
      }
    } catch { rebuilt = false; }
    if (!rebuilt) throw new HttpError(502, `v${v} 冷重建失败——拒回滚（不切指针·线上版本不动）`);
  }
  svc<AppService>('app').setActiveVersion(a.id, v); // 指针最后切（重建验成后）
  pruneAppDirs(a.slug); // 回滚后 ≤3 ∪ 活跃
  return appDetail(getApp(a.slug));
  return appDetail(getApp(a.slug));
}

// ---------- #94 v3 S1 统一人审门：请求-批准两段（agent 提请求·人批准执行）----------
/** #94 v3 S1：技能回滚执行体（与批准执行体同源）。回滚=把「当前版本」指针移到已有版本，不复制出新版本：
 *  版本是不可变内容锚、同技能同指纹唯一（K9），复制出的 N+1 与目标同指纹必撞唯一索引；指针与台的 active_version 同构，
 *  可回可进（再指回新版即恢复），快照不碰所以二进制逐字节不变。取装/导出/安装计划/搜索缺省都取当前版本；发布新版恢复跟随最新。 */
async function executeSkillRollback(slug: string, targetVersion: number, reviewedBy: string): Promise<Record<string, unknown>> {
  const S = svc<SkillService>('skill');
  const row = S.skillBySlug(slug);
  if (!row) throw new HttpError(404, `skill not found: ${slug}`);
  const vs = S.versionsBySkill(row.id) as any[];
  const src = vs.find((v) => v.version === targetVersion);
  if (!src) throw new HttpError(404, `version not found: ${targetVersion}`);
  if (!src.snapshot_path || !existsSync(resolveSnap(src.snapshot_path))) throw new HttpError(409, `v${targetVersion} 快照缺失——拒回滚（当前版本不动）`);
  const prev = SkillService.currentOf(row, vs)?.version ?? null;
  S.setActive(row.id, targetVersion, reviewedBy);
  return { ok: true, slug, active_version: targetVersion, previous_version: prev, latest_version: vs[0].version, tree_digest: src.tree_digest, reviewed_by: reviewedBy };
}
/** #94 v3 S1：技能删除执行体（版本快照+台账+技能行级联） */
function executeSkillDelete(slug: string): void {
  const S = svc<SkillService>('skill');
  const row = S.skillBySlug(slug);
  if (!row) throw new HttpError(404, `skill not found: ${slug}`);
  for (const v of S.versionsBySkill(row.id) as any[]) { try { rmSync(resolveSnap(v.snapshot_path), { recursive: true, force: true }); } catch { /* 已不在 */ } }
  deleteSkillRows(row.id);
}
registerChangeRequestRoutes(http, { adminGuard, wrap, bad, activateAppVersion, deleteAppCascade, executeSkillRollback, executeSkillDelete, cardDeleter: (req) => cardDeleterOf(req, (r) => adminHeaderOk(r)) });

registerAppLifecycleRoutes(http, { sameOriginGuard, adminGuard, wrap, bad, activateAppVersion, deleteAppCascade, cardDeleter: (req) => cardDeleterOf(req, (r) => adminHeaderOk(r)) });

// 按人代办委托的对外面（#1107 B-3 第三片最小部分）：本人签、列、撤自己的委托；不含令牌语义
registerPersonDelegationRoutes(http, { wrap, crossOriginDenied: (req) => req.headers['sec-fetch-site'] === 'cross-site' || (!!req.headers.origin && !originIsThisSurface(req) && !devOriginOk(req)) });

/** #94 v3 S1：台删除级联体（一步式 REST 与人审批准共用一个执行体——单一事实源） */
/** #94 P1 影子双写：经 layerfs 服务发布 Commit（契约 v0 §2.1·Bearer）——失败不阻（warn·commit_id 留空） */
/** #94 ②（R9）：LayerFS 项目名——[a-z0-9_.-]{1,63}·超限 slug 折叠 wm-<前52>-<sha8> */
function layerfsReservedSlug(slug: string): boolean { return LAYERFS_SYSTEM_PROJECTS.has(layerfsProjectName(slug)); }
function layerfsProjectName(slug: string): string {
  if (/^[a-z0-9][a-z0-9._-]{0,62}$/.test(slug)) return slug;
  const h = createHash('sha256').update(slug).digest('hex').slice(0, 8);
  return ('wm-' + slug.slice(0, 52).replace(/[^a-z0-9._-]/g, '-') + '-' + h).slice(0, 63);
}

function layerfsServiceBase(): { base: string; token: string } {
  const s = getSettings() as Record<string, unknown>;
  const tokenFile = String(process.env.LAYERFS_SERVICE_TOKEN_FILE ?? '').trim();
  let token: string;
  if (tokenFile) {
    // In managed Docker mode this file is authoritative; never fall back to a stale DB/env token.
    token = String(readFileSync(tokenFile, 'utf8')).trim();
    if (Buffer.byteLength(token, 'utf8') < 32) throw new Error('LayerFS secret file must contain at least 32 bytes');
  } else {
    token = String(s['layerfs_service_token'] ?? process.env.LAYERFS_SERVICE_TOKEN ?? '').trim();
  }
  const base = tokenFile ? String(process.env.LAYERFS_SERVICE_URL ?? '').trim() : String(s['layerfs_service_url'] ?? process.env.LAYERFS_SERVICE_URL ?? '').trim();
  return { base, token };
}
async function layerfsPublish(project: string, files: { path: string; content: string }[], message: string, branch = 'release', opts: { quiet?: boolean } = {}): Promise<{ commit_id: string; changed: boolean } | null> {
  try {
    const { base, token } = layerfsServiceBase();
    if (!base) return null; // 未配置=不启用（契约 §1）
    // #94 契约 v1（监督席 direct-440fb53c）：项目+分支两级路由
    const res = await fetch(base.replace(/(?<!\/)\/+$/, '') + '/v1/projects/' + encodeURIComponent(project) + '/branches/' + encodeURIComponent(branch) + '/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ files, message }),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) throw new Error(`layerfs service HTTP ${res.status}`);
    const j = await res.json() as { commit_id?: string; changed?: boolean };
    if (!j.commit_id) throw new Error('layerfs service 无 commit_id');
    return { commit_id: j.commit_id, changed: j.changed === true };
  } catch (e) {
    // quiet：技能影子的定时补推自己按「通 ↔ 不通」的变化打日志（skill-shadow.ts），这里不再每次都打
    if (!opts.quiet) console.warn(`[P1-shadow] 影子写失败（不阻发布·commit_id 留空）: ${project}: ${String((e as Error).message).slice(0, 100)}`);
    return null;
  }
}

/**
 * 删台。card：删这个台的卡片的人、是否确认删台库里的业务数据（卡片的台库有数据时要管理层并且确认，见 bench-card-delete.ts）。
 * 这道门在任何删除之前先过；过了之后**紧接着**删卡片（逐张走删卡片那条路——台库删前备份、常量变量、驾驶舱面板一起处理），然后才删远端项目和台本身。
 * 门和删卡片之间不隔着远端调用（要几秒）：原来先删远端、最后才删卡片，这几秒里某张卡片的台库第一次写进数据，第二次过门就 409，台删了、卡片还在（半截）。
 * 现在远端删失败（502）时卡片已经按确认删了，台标成「删除中」（写入 409、读按不存在、发布也 409）——重试删台就收尾，不会留下「台没了、卡片和它的数据还在」。
 */
async function deleteAppCascade(slug: string, card: { deleter: CardDeleter; confirmBenchData: boolean } = { deleter: { kind: 'anonymous' }, confirmBenchData: false }): Promise<void> {
  // 正在删除的台也取得到：上一次删到一半（远端删失败）的，重试照常收尾
  const a = svc<AppService>('app').bySlug(slug) as unknown as AppRow | undefined;
  if (!a) throw new HttpError(404, `app not found: ${slug}`);
  const cardIds = svc<WorkbenchService>('workbench').idsByAppUrls(`/apps/${a.slug}/`, `/sop/${a.slug}/`);
  for (const id of cardIds) {
    const row = svc<WorkbenchService>('workbench').byId(id) as { url?: unknown } | undefined;
    if (row && typeof row.url === 'string') await svc<AppDataService>('appData').beforeCardDelete(row.url, id); // 第 6 步：提交和附件先对齐进台库，门才看得到
    await checkCardDeletable(id, card.deleter, card.confirmBenchData);
  }
  // Remove remote state first and retain local state on failure; without LayerFS config, apps never written there stay deletable.
  const versions = svc<AppService>('app').versions(a.id) as any[];
  const hasLayerfsState = Boolean((a as any).layerfs_project) || versions.some(v => String(v.commit_id ?? '') !== '');
  // 配了 LayerFS 就一律按项目名删远端（404 视为没有）：影子发布可能远端已建 Commit 而响应丢了，本地没留记号
  const { base, token } = layerfsServiceBase();
  // 保留名（历史遗留的同名台）：远端项目属于系统，绝不随删台删除，只删本地
  const reserved = layerfsReservedSlug(slug);
  if (reserved) console.warn(`[layerfs] 删台 ${slug}：slug 是系统保留项目名，跳过远端删除`);
  if (hasLayerfsState && !base && !reserved) throw new HttpError(503, 'LayerFS service is required to delete an app with LayerFS data');
  // 删卡片之前先把台标成「删除中」：从这里起到删完（包括远端删失败、台留着等重试），这个台的写入一律 409、读按不存在处理——
  // 卡片和台库已经没了，不能再往一个没有卡片的台里写。重试删台照常收尾；要撤销，由管理层从备份恢复卡片（设计稿，暂不做入口）
  if (a.status !== APP_DELETING) svc<AppService>('app').setStatus(a.id, APP_DELETING);
  // issue #6：清理应用与 SOP 对应的工作台注册——过了门紧接着逐张走删卡片那条路（台库删前备份、常量变量、驾驶舱面板一起），在远端调用之前
  for (const id of cardIds) {
    try { await workbenchDeleteCore(id, card.deleter, card.confirmBenchData); } catch (e) { if (!(e instanceof HttpError && e.status === 404)) throw e; } // 期间已被删了就算了
  }
  if (base && !reserved) {
    let remote: Response;
    try {
      remote = await fetch(base.replace(/(?<!\/)\/+$/, '') + '/v1/projects/' + encodeURIComponent(layerfsProjectName(slug)), {
        method: 'DELETE', headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000),
      });
    } catch (e) {
      throw new HttpError(502, `LayerFS project deletion unavailable; app retained for retry: ${String((e as Error).message).slice(0, 80)}`);
    }
    if (!remote.ok && remote.status !== 404) throw new HttpError(502, `LayerFS project deletion failed (HTTP ${remote.status}); app retained for retry`);
  }
  rmSync(join(appsRoot, slug), { recursive: true, force: true });
  svc<AppService>('app').versionsDelete(a.id);
  svc<AppService>('app').delete(a.id);
  await svc<AppDataService>('appData').dataDelete(slug);
  const files = await svc<AppDataService>('appData').filePaths(slug);
  for (const f of files) { try { rmSync(join(dataDir, f), { force: true }); } catch { /* 已删 */ } }
  await svc<AppDataService>('appData').filesDelete(slug);
}

// ---------- 自产台数据提交面（监督席派单 direct-22838fab：台不仅是看板，有交互提交数据） ----------
// 通用通道：POST 写入 / GET 游标分页（倒序 before_id）。JSON blob 哑存储——含义在台自身。
// 安全面：内网信任模型（同发布面口径）；台页 iframe 同源 fetch 直通。
// 无 DELETE——提交数据留审计，误提交由应用层覆盖语义处理。

/** 分页参数校验（评审 #22：limit=1.5 曾 500、limit=-1 绕过上限——输入错误一律 400） */
function pageLimit(v: unknown, def = 50, max = 200): number {
  if (v === undefined || v === null || v === '') return def;
  const n = Number(v);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1) bad(`limit 必须是 1-${max} 的正整数`);
  return Math.min(n, max);
}
function pageBeforeId(v: unknown): number {
  if (v === undefined || v === null || v === '') return 0;
  const n = Number(v);
  if (!Number.isFinite(n) || !Number.isInteger(n)) bad('before_id 必须是整数');
  return Math.max(0, n);
}
// 台的数据契约（可选，见 app-data-contract.ts）：取活跃版本目录里的 data-contract.json，按 slug@版本缓存
const _contractCache = new Map<string, DataContract | null>();
function appDataContract(a: AppRow): DataContract | null {
  const k = `${a.slug}@${a.active_version}`;
  if (_contractCache.has(k)) return _contractCache.get(k)!;
  const f = join(appsRoot, a.slug, `v${a.active_version}`, 'data-contract.json');
  const c = existsSync(f) ? parseContract(readFileSync(f, 'utf8')) : null;
  _contractCache.set(k, c);
  return c;
}

const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
/**
 * 幂等键按提交方隔开：同一个键，只在同一个提交方的提交之间算「重复」。提交方——
 *   page           台页面的提交（REST），带不带提交人票据都是这一方：一个台的页面靠固定的键拦并发首次登记（409），照旧拦得住；
 *   mcp:<会话名>   经 MCP 会话的工具调用，每个会话各是一方；
 *   anon           没有会话的工具调用。
 * 页面和会话之间不串。存的时候键前面加上提交方和一个换行（键本身不许有换行，拼起来不会撞），不动表、不动索引；上线之前存的键没有前缀，按不存在处理。
 * 应答：重复（200 duplicate）和 409 带不带那条记录的 id、时间——会话照旧带；页面这一方里票据认得出是谁的（登录了的人）照旧带，
 * 认不出是谁的匿名提交不带，只说「重复」或「这个键已用在另一份内容上」：知道键的外人最多知道内容是否相同。
 */
function idemScope(channel: 'app-data.rest' | 'app-data.tool', subject: string | undefined): string {
  if (channel === 'app-data.rest') return 'page';
  return subject && subject.startsWith('mcp:') ? subject : 'anon';
}
/** 台数据写入核心：REST POST /api/apps/:slug/data 与 MCP app_data_submit 共用——1MB 上限、数据契约、幂等键、写入后推事件。
 *  违约不抛错，回 status 400 + violations，由两个入口各自原样交出去。 */
function submitAppData(a: AppRow, input: Parameters<typeof submitAppDataNow>[1]): ReturnType<typeof submitAppDataNow> {
  // 同一个台的写入排队（services/app-data.ts 的 serialWrites）：查幂等键、契约查附件 → 插入，中间不让别的写入插进来
  return svc<AppDataService>('appData').serialWrites(a.slug, () => submitAppDataNow(a, input));
}
async function submitAppDataNow(a: AppRow, input: { data: unknown; createdBy?: unknown; idempotencyKey?: unknown; submitterTicket?: unknown; subject?: string; channel: { name: 'app-data.rest' | 'app-data.tool'; hasCredential: boolean } }): Promise<{ status: number; body: Record<string, unknown> }> {
  const data = input.data;
  const json = JSON.stringify(data);
  if (json === undefined) bad('data 必填');
  if (Buffer.byteLength(json, 'utf8') > 1024 * 1024) bad('data 超 1MB 上限');
  const key = input.idempotencyKey === undefined || input.idempotencyKey === null || input.idempotencyKey === '' ? '' : String(input.idempotencyKey);
  if (key && !IDEMPOTENCY_KEY_RE.test(key)) bad('idempotency_key 只能是 1–128 个字母/数字/_ . : -');
  // 8f-2：台页面在信封里带回的提交人票据。验得过、主体仍启用才记下这个人；验不过当没带（照样收、留空），不把原因回给调用方
  const submitter = input.channel.name === 'app-data.rest' ? submitterFromTicket(input.submitterTicket, a.slug) : null;
  const scope = idemScope(input.channel.name, input.subject);
  const storedKey = key ? `${scope}\n${key}` : '';
  if (key) {
    const prev = await svc<AppDataService>('appData').dataByIdempotencyKey(a.slug, storedKey);
    if (prev) {
      const known = scope === 'page' ? submitter !== null : scope !== 'anon';
      if (prev.data !== json) throw new HttpError(409, 'idempotency_key 已用于另一份内容', known ? { id: prev.id } : undefined);
      return { status: 200, body: known ? { ok: true, id: prev.id, slug: a.slug, created_at: prev.created_at, duplicate: true } : { ok: true, slug: a.slug, duplicate: true } };
    }
  }
  const contract = appDataContract(a);
  if (contract) {
    // 契约校验是同步的：引用到的附件先一次查出来（只查 file_ids 里给的那些）
    const refs = data && typeof data === 'object' && Array.isArray((data as { file_ids?: unknown }).file_ids) ? ((data as { file_ids: unknown[] }).file_ids.filter((x) => Number.isSafeInteger(x) && (x as number) > 0) as number[]) : [];
    const existing = refs.length ? await svc<AppDataService>('appData').fileIdsExisting(a.slug, refs) : new Set<number>();
    const violations = checkRecord(contract, data, (id) => existing.has(id));
    if (violations.length) return { status: 400, body: { error: '提交不符合本台数据契约', violations } };
  }
  const created_by = typeof input.createdBy === 'string' ? input.createdBy.trim().slice(0, 128) : '';
  const itemId = await svc<AppDataService>('appData').dataInsert(a.slug, json, created_by, storedKey, submitter);
  const createdAt = new Date().toISOString();
  // 属主裁 C（2026-10-26）：提交即推送——绑定 agent 异步收通知（不阻塞 201）。
  // 工作台事件 v1：推送改走事件投递队列（退避重试、终态 sent/dead 可查），信封带 event_id 与 submitter_kind。
  // 提交面匿名、created_by 自填 → submitter_kind 恒 unverified、dispatch:false（只通知不派发）。
  // 联合评审① C：统一绑定表——notify 方向行（授 admits 不触发推送·方向独立性铁律）
  // 8f：不带内容的提交计数。台的提交只凭票据认人（8f-2）
  countSubmission(input.channel.name, input.channel.hasCredential, submitter !== null);
  try {
    if (recordAppDataEvent({ slug: a.slug, id: itemId, data, json, createdBy: created_by, createdAt, submitterPrincipal: submitter })) kickWorkbenchEvents();
  } catch (err) { console.error(`[app-notify] event record failed ${a.slug}: ${String(err).slice(0, 120)}`); }
  return { status: 201, body: { ok: true, id: itemId, slug: a.slug, created_at: createdAt } };
}

// ---------- 自产台文件提交面（所有资源类型文件，单文件 100MB 上限） ----------
// multipart/form-data：字段 file（单文件）+ 可选 note/created_by。
// 落盘 DATA_DIR/uploads/<slug>/<YYYYMM>/<id>-<safeName>；元数据入 app_files；GET 列表 + 下载。
const UPLOAD_MAX = 100 * 1024 * 1024; // 属主 2026-11-03：单文件放宽到 100MB
// 每台文件数上限：浏览器上传与 MCP 上传共用；部署可用 WM_APP_FILES_MAX 调整（存量迁移台已有数百个文件）
const APP_FILES_MAX = Math.max(1, Number(process.env.WM_APP_FILES_MAX) || 2000);
/** 台的文件容量（上传前可查）：已用/上限文件数、单文件上限、MCP base64 上限 */
async function appFilesQuota(slug: string) {
  const used = Number(await svc<AppDataService>('appData').fileCount(slug)) || 0;
  return { files_used: used, files_max: APP_FILES_MAX, files_left: Math.max(0, APP_FILES_MAX - used), max_file_bytes: UPLOAD_MAX, mcp_max_base64_chars: Math.ceil(UPLOAD_MAX / 3) * 4 };
}
const uploadRoot = join(dataDir, 'uploads');
// multipart 文件名编码修复：busboy 默认把 UTF-8 字节按 latin1 解码（中文名变 mojibake）
const fixFileName = (s: string): string => {
  try {
    const buf = Buffer.from(s, 'latin1');
    const utf8 = buf.toString('utf8');
    // 若 latin1→utf8 往返合法且含多字节字符，采用修复值
    return /�/.test(utf8) ? s : utf8;
  } catch {
    return s;
  }
};
/** 按内容核对上传文件类型：扩展名与内容不符、或是可执行文件 → 删掉落盘文件并回 415（不按文件名自动改 MIME）；
 *  相符时返回应存的规范 MIME。返回 null 表示已回 415。 */
function checkUploadKind(res: express.Response, file: Express.Multer.File, name: string): Sniff | null {
  try { return uploadKindOrThrow(file.path, file.size, name, file.mimetype || ''); } catch (e) {
    if (!(e instanceof HttpError)) throw e;
    res.status(e.status).json({ error: e.message, ...e.extra });
    return null;
  }
}
function uploadKindOrThrow(path: string, size: number, name: string, reported: string): Sniff {
  const headLen = Math.min(size, 1024 * 1024);
  const head = Buffer.alloc(headLen);
  const fd = openSync(path, 'r');
  try { readSync(fd, head, 0, headLen, 0); } finally { closeSync(fd); }
  const kind = sniff(name, head, headLen === size, reported);
  if (kind.verdict === 'mismatch' || kind.verdict === 'executable') {
    rmSync(path, { force: true });
    throw new HttpError(415, `文件类型不符：${kind.reason}`, { name, detected: kind.detected || null });
  }
  return kind;
}
/** 自产台文件入库核心：浏览器 multipart 与 MCP REST（原始字节 PUT / multipart）共用——已落盘的文件按内容核类型（不符删盘 415）后写 app_files */
async function appFileStoreCore(slug: string, f: { path: string; size: number; name: string; reportedMime: string; createdBy: string; note: string; sha256?: string }) {
  // 文件名在这里再核一次：multipart 两个入口的名字只经过 fixFileName，到这里才第一次核；不合法就删掉已落盘的文件
  if (!uploadNameOk(f.name)) { rmSync(f.path, { force: true }); throw new HttpError(400, UPLOAD_NAME_INVALID); }
  const kind = uploadKindOrThrow(f.path, f.size, f.name, f.reportedMime);
  // 存储相对路径（dataDir 内，随数据目录迁移）
  const rel = f.path.replace(dataDir, '').replace(/\\/g, '/').replace(/^\/+/, '');
  // 查文件数上限 → 插入，排在这个台的写入队里：入口在收文件之前查过一次，这里排到了再核一次（并发的两笔不会一起用掉最后一个名额）
  return svc<AppDataService>('appData').serialWrites(slug, async () => {
    const quota = await appFilesQuota(slug);
    if (quota.files_left <= 0) { rmSync(f.path, { force: true }); throw new HttpError(413, `该台文件数已达上限（${APP_FILES_MAX}）`, { quota }); }
    const id = await svc<AppDataService>('appData').fileInsert(slug, f.name, kind.mime, f.size, rel, f.createdBy, f.note, f.sha256 ?? ''); // #132 P0①：note 落库；sha256 有就存（下载 ETag 不再重算）
    return { ok: true, id, slug, name: f.name, mime: kind.mime, size: f.size, note: f.note, url: `/api/apps/${slug}/files/${id}` };
  });
}
/** 上传落盘位置（multer 与原始字节上传同规则）：uploads/<YYYYMM>/<时间戳>-<随机><原扩展名> */
function uploadMonthDir(): string {
  const now = new Date();
  const dir = join(uploadRoot, `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}
function uploadFileName(originalName: string): string {
  // 保留原扩展名、抹掉路径与控制字符
  const ext = extname(originalName).slice(0, 16).replace(/[^.\w-]/g, '');
  return `${Date.now()}-${randomBytes(6).toString('hex')}${ext}`;
}
const upload = multer({
  storage: multer.diskStorage({
    destination(_req, _file, cb) {
      cb(null, uploadMonthDir());
    },
    filename(_req, file, cb) {
      cb(null, uploadFileName(fixFileName(file.originalname)));
    },
  }),
  limits: { fileSize: UPLOAD_MAX, files: 1 },
});


registerAppDataRoutes(http, { getApp, submitAppData, pageLimit, pageBeforeId, appFilesQuota, APP_FILES_MAX, upload, fixFileName, appFileStoreCore, sendStoredFile,
  issueDlTicket: (a, fileId, maxUses) => {
    const out = appDlTickets.issue({ slug: a.slug, appId: a.id, appCreatedAt: a.created_at, fileId, maxUses });
    return { ticket: out.ticket, ref: out.ref, expires_at: out.expiresAt };
  },
  admittedByAppDlTicket: loginGate.admittedByAppDlTicket,
  dlTicketOk: (a, fileId, presented) => appDlTickets.take(presented, { slug: a.slug, appId: a.id, appCreatedAt: a.created_at, fileId }) !== null, adminGuard, bad, read: {
  mode: APP_DATA_READ,
  appTokenOk: (slug, presented) => { const got = Buffer.from(presented), want = Buffer.from(wmAppToken(slug)); return got.length === want.length && timingSafeEqual(got, want); }, // 按字节比长度：非 ASCII 的令牌不让比较抛错
  adminOk: async (req) => { await markAdmin(req); return adminHeaderOk(req); },
  cliOk: (req) => !browserMarked(req) && rawLoopback(req),
  viewCapOk: (slug, cap) => loginGate.viewCapOk(slug, cap),
  onReadScope: APP_READ_SHADOW?.read,
  verifiedAdminPrincipal: (req) => {
    const marked = adminReqs.get(req);
    if (marked?.startsWith('grant:')) return marked.slice('grant:'.length);
    if (marked?.startsWith('grant-system:')) return marked.slice('grant-system:'.length);
    return null;
  },
} });

// ---------- SOP 台：状态机（draft → published → deprecated）+ 执行 Runner + 分层持久化 ----------
function sopTransition(slug: string, from: string[], to: string, label: string): AppRow {
  const a = getApp(slug);
  if (a.kind !== 'sop') throw new HttpError(400, `${slug} 不是 SOP 台`);
  if (!from.includes(a.status)) throw new HttpError(409, `状态机拒绝：当前 ${a.status}，${label} 仅允许 ${from.join('/')}`);
  svc<AppService>('app').setStatus(a.id, to);
  const updated = getApp(slug);
  if (to === 'published') {
    syncWorkbenchRegistration(updated); // 发布即入册（门户/市场/驾驶舱全链可见）
    // issue #10：废弃→重新上架时市场行仍是停用态（enabled=0），上架必须恢复启用
    svc<WorkbenchService>('workbench').setEnabledByUrl(1, `/sop/${updated.slug}/`);
  }
  return updated;
}

registerSopStateRoutes(http, { appDetail, getApp, sameOriginGuard, adminGuard, sopTransition, appsRoot, sopMapRoot });

// ---------- SOP Runner：GET /sop/:slug/ → 内置执行页（读活跃版本 sop.yaml 服务端渲染）----------
/** #321：执行页内联 DESIGN.md 生成的 --wm-* 变量，与市场前端同色同字号 */
const renderSopRunner = (manifest: Parameters<typeof renderSopRunnerRaw>[0], app: Parameters<typeof renderSopRunnerRaw>[1]) => renderSopRunnerRaw(manifest, app, loadTokensCss()?.css ?? '');


registerSopPageRoutes(http, { readActiveManifest, renderSopRunner, appsRoot, wmAppToken, wmWorkbenchIdFor });

// ---------- SOP run API：分层治理（Redis 热态 + SQLite 真源）----------
// core 函数为唯一持久化链：REST 与 MCP（sop_run_* 工具）共用——agent 更新持久化执行数据
// 与人在 Runner 页填数据走同一条链（GH #17 P4 的执行数据面提前交付，不经版本发布）。
const runCheckpoints = createRunCheckpoints({
  write(id, data) { svc<SopService>('sop').runCheckpointData(id, data); },
});
function runCacheCheckpoint(row: SopRunRow): string {
  // Namespace + durable revision prevent cache collisions, partial writes and same-value ABA resurrection.
  return createHash('sha256').update(JSON.stringify([dataDir, row.id, row.sop_slug, row.sop_version, row.started_at, row.cache_revision, row.status, row.data])).digest('hex');
}
function storedRunData(row: SopRunRow): Record<string, unknown> {
  try { const data = JSON.parse(row.data || '{}'); return data && typeof data === 'object' && !Array.isArray(data) ? data : {}; } catch { return {}; }
}
/**
 * #442 进行中 run 的最新数据：本进程缓冲 > 当前一代热态 > SQLite。
 * 没有缓冲又读不到热态时，Redis 里可能还有已确认、尚未落盘的写入，不能当成「没有热态」：
 *   error（连着但这次读出错）一律 503，稍后重试；
 *   down（配了但没连上）在 strict（完成、升级）时 503，等 Redis 恢复；日常保存仍按降级设计直写 SQLite，
 *   除非 SQLite 记着「热态有未落盘写入」（hot_pending，#448）——那时保存（writing）直写会让 Redis 里那份更新的写入再也对不上校验点，同样 503；只读照常降级。
 */
async function runLiveData(row: SopRunRow, strict: boolean, writing = false): Promise<{ data: Record<string, unknown>; buffered: boolean; hot: RunStateRead }> {
  const pending = runCheckpoints.peek(row.id);
  if (pending) return { data: pending, buffered: true, hot: { kind: 'miss' } };
  const hot = await runStateRead(row.id, runCacheCheckpoint(row));
  // #448: after a restart the buffer is gone; if SQLite says Redis may hold a newer acknowledged write, a degraded save would orphan it (reads stay degraded)
  if (hot.kind === 'error' || (hot.kind === 'down' && (strict || (writing && !!row.hot_pending)))) {
    throw new HttpError(503, `run ${row.id} 的热态暂时读不到（Redis ${hot.kind === 'down' ? '未连上' : '读出错'}），为免丢掉已确认的填写，稍后重试`, { redis: hot.kind, retryable: true });
  }
  return { data: { ...storedRunData(row), ...(hot.kind === 'hit' && hot.meta.status === 'running' ? hot.data : {}) }, buffered: false, hot };
}

function sopRunRow(id: number): SopRunRow {
  const r = svc<SopService>('sop').runById(id) as unknown as SopRunRow | undefined;
  if (!r) throw new HttpError(404, `run not found: ${id}`);
  return r;
}

function mergeRunData(row: SopRunRow, stepKey: string, value: unknown): string {
  let data: Record<string, unknown> = {};
  try { data = JSON.parse(row.data || '{}'); } catch { data = {}; }
  data[stepKey] = value;
  return JSON.stringify(data);
}

/** 开 run（钉当前版本；仅 published） */
function sopRunStartCore(slugRaw: string, startedByRaw: string, requester: string | null = null): { id: number; slug: string; version: number; status: string; data: Record<string, unknown>; read_capability: string } {
  const slug = slugRaw.trim().toLowerCase();
  if (!slug) bad('slug 必填');
  const hit = readActiveManifest(slug);
  if (!hit) throw new HttpError(404, `SOP not found: ${slug}`);
  if (hit.app.status !== 'published') throw new HttpError(409, `SOP 状态为 ${hit.app.status}，仅 published 可执行`);
  const started_by = startedByRaw.trim();
  const r = svc<SopService>('sop').runCreate(slug, hit.app.active_version, started_by, slug === 'task-center' ? requester : null) as unknown as { lastInsertRowid: number | bigint };
  const id = Number(r.lastInsertRowid);
  // P0：run-scoped 上传令牌（启动签发·Runner 页内嵌·files POST 必带）
  const uploadToken = randomBytes(32).toString('hex');
  try { svc<SopService>('sop').runSetUploadToken(id, uploadToken); } catch { /* 列缺=降级 */ }
  // Lazy Redis initialization under the per-run queue avoids racing a new save or finish.
  // #309 phase2：创建即得 run 级读能力（明文仅此一次；库内只存摘要）
  const readCapability = issueRunReadCap(id);
  return { id, slug, version: hit.app.active_version, status: 'running', started_by, data: {}, upload_token: uploadToken, read_capability: readCapability }; // 创建者即得上传令牌与读能力
}

/** 更新持久化数据（任意步骤键值；Redis 热写 + 30s checkpoint / 降级直写 SQLite） */
async function sopRunStepSaveCore(id: number, stepKeyRaw: string, value: unknown): Promise<{ ok: boolean; id: number; stepKey: string; persisted: string }> {
  const stepKey = stepKeyRaw.trim();
  if (!stepKey) bad('stepKey 必填');
  if (!/^[\w-]+$/.test(stepKey)) bad('stepKey 仅允许字母/数字/_/-');
  return runCheckpoints.serial(id, async () => {
    const row = sopRunRow(id);
    if (row.status !== 'running') throw new HttpError(409, 'run ' + id + ' 已 ' + row.status + '，不可再写');
    if (row.sop_slug === 'task-center') {
      svc<SopService>('sop').runUpdateData(id, mergeRunData(row, stepKey, value ?? null));
      return { ok: true, id, stepKey, persisted: 'sqlite' };
    }
    const { data } = await runLiveData(row, false, true);
    data[stepKey] = value ?? null;
    // Repopulate all known fields after a Redis loss; a partial HSET must not erase the durable baseline.
    const hotOk = await runCheckpoints.save(id, data, () =>
      runStateRestore(id, { slug: row.sop_slug, version: row.sop_version, status: 'running', started_by: row.started_by, updated_at: Date.now() }, data, runCacheCheckpoint(sopRunRow(id))),
      () => { if (redisConfigured()) svc<SopService>('sop').runMarkHotPending(id); }); // #466 N2：发布失败时强制落盘会清掉标记
    // A successful fallback bumps SQLite generation; any surviving OLD Redis payload now misses.
    return { ok: true, id, stepKey, persisted: hotOk ? 'redis+checkpoint' : 'sqlite' };
  });
}

/** 读 run（热读优先，miss 回 SQLite 真源并回填热态） */
/** P3 回执可见性：none / pending / sent / dead / rejected:<原因>（评审席判据 E1-E6 观测面） */
function receiptStatusOf(runId: number): string {
  const src = svc<SopService>('sop').ctxSourceByRun(runId) as { receipt_status?: string } | undefined;
  if (src && typeof src.receipt_status === 'string' && src.receipt_status.startsWith('rejected:')) return src.receipt_status;
  const ob = svc<SopService>('sop').outboxByRun(runId) as { status?: string } | undefined;
  if (ob?.status === 'sent') return 'sent';
  if (ob?.status === 'dead') return 'dead';
  if (ob?.status === 'pending') return 'pending';
  return 'none';
}

async function sopRunGetCore(id: number): Promise<{ id: number; sop_slug: string; sop_version: number; status: string; started_by: string; started_at: string; updated_at: string; finished_at: string | null; data: Record<string, unknown>; receipt: string; closure?: RunClosure }> {
  return runCheckpoints.serial(id, async () => {
    const row = sopRunRow(id);
    let data = storedRunData(row);
    if (row.status === 'running' && row.sop_slug !== 'task-center') {
      const live = await runLiveData(row, false);
      data = live.data;
      if (live.hot.kind === 'hit' && live.hot.meta.status === 'running') runCheckpoints.remember(id, data); // recovered acknowledged hot state must not stay uncheckpointed after restart
      if (redisHealthy() && live.hot.kind !== 'hit') await runStateRestore(id, { slug: row.sop_slug, version: row.sop_version, status: row.status, started_by: row.started_by, updated_at: Date.now() }, data, runCacheCheckpoint(row));
    }
    // 时间字段与无读凭证的元数据视图（sopRunGetMeta）、sop_run_list 一致
    return { id: row.id, sop_slug: row.sop_slug, sop_version: row.sop_version, status: row.status, started_by: row.started_by, started_at: row.started_at, updated_at: row.updated_at, finished_at: row.finished_at ?? null, data, receipt: receiptStatusOf(id), ...closureOf(row) };
  });
}
type RunClosure = { at: string; actor: string; reason: string };
/** 收掉的执行（作废、批次收口）：谁、什么时候、为什么；别的状态不带这一项 */
function closureOf(row: SopRunRow): { closure?: RunClosure } {
  const closure = row.status === 'expired' ? svc<SopService>('sop').runClosure(row.id) : null;
  return closure ? { closure } : {};
}

/** #309 phase2：未授权单 run 响应——显式元数据白名单，不含私有 data（缺归属即拒私有值）。 */
function sopRunGetMeta(id: number) {
  const row = sopRunRow(id);
  let steps = 0;
  try { steps = Object.keys(JSON.parse(row.data || '{}')).length; } catch { steps = 0; }
  return { id: row.id, sop_slug: row.sop_slug, sop_version: row.sop_version, status: row.status, started_by: row.started_by, started_at: row.started_at, updated_at: row.updated_at, finished_at: row.finished_at, steps, receipt: receiptStatusOf(id), private_read: 'authorization-required', ...closureOf(row) };
}
function runReadCapHeader(req: express.Request): string | undefined {
  const v = String(req.headers['x-run-read-capability'] ?? '').trim();
  return v || undefined;
}

/** 归档（热态全量沉淀 SQLite；Redis 条目 1h 平滑淘汰） */
/** 流式算文件 sha256（不把整个文件读进内存、不卡事件循环） */
function sha256File(abs: string): Promise<string> {
  return new Promise((done, fail) => {
    const h = createHash('sha256');
    createReadStream(abs).on('data', (c) => h.update(c)).on('error', fail).on('end', () => done(h.digest('hex')));
  });
}
/** #437① 旧文件没记 sha256 的现算一次，按存储路径给源行与引用行一起补记；返回补齐后的 sha（文件不在存储里返回 ''） */
async function ensureRunFileSha(f: { storage_path: string; sha256?: string }): Promise<string> {
  if (f.sha256) return f.sha256;
  if (!f.storage_path) return '';
  const abs = join(dataDir, f.storage_path);
  if (!existsSync(abs)) return '';
  const sha = await sha256File(abs);
  try { svc<SopService>('sop').runFileSetShaByPath(f.storage_path, sha); } catch { /* 补记失败不影响本次 */ }
  return sha;
}

/** #437① 文件清单逐行对文件面核：file_id 必须是本 run 的文件（上传或引用），登记的 sha256 必须等于文件实际 hash，
 *  文件名必须一致——同名不同内容、换了文件却沿用旧登记，都在完成时拦下。旧文件没记 sha 的现算一次并补记。 */
async function checkFileListsAgainstStore(rules: FieldRule[], data: Record<string, unknown>, runId: number): Promise<string[]> {
  const errs: string[] = [];
  for (const r of rules.filter((x) => x.type === 'file-list')) {
    const sv = data?.[r.step];
    const rows = fileListRows(sv && typeof sv === 'object' ? (sv as Record<string, unknown>)[r.field] : undefined) ?? [];
    for (const [i, row] of rows.entries()) {
      const o = row && typeof row === 'object' ? row as Record<string, unknown> : null;
      const fid = Number(o?.file_id);
      if (!o || !Number.isInteger(fid) || fid <= 0) continue; // 结构问题 checkRunData 已报
      const at = `${r.step}.${r.label} 第 ${i + 1} 行`;
      const f = svc<SopService>('sop').runFileById(runId, fid) as { id: number; original_name: string; storage_path: string; sha256?: string } | undefined;
      if (!f) { errs.push(`${at}：文件 ${fid} 不在本记录里（先上传或引用）`); continue; }
      const actual = await ensureRunFileSha(f);
      if (!actual) { errs.push(`${at}：文件 ${fid} 已不在存储里`); continue; }
      if (String(o.sha256 ?? '') !== actual) errs.push(`${at}：登记的 sha256 与文件 ${fid} 的实际内容不一致（文件可能已更换，请重新选择）`);
      if (o.name !== undefined && String(o.name) !== f.original_name) errs.push(`${at}：文件名与文件 ${fid} 不一致`);
    }
  }
  return errs;
}

async function sopRunFinishCore(id: number): Promise<{ ok: boolean; id: number; status: string; steps: number }> {
  return runCheckpoints.serial(id, () => sopRunFinishLockedCore(id));
}
/** 这个 run 用的那一版 SOP 清单（版本目录里的 sop.yaml，没有就取当前版本）；任务中心的录入 run 没有字段规则 */
function sopRunManifest(row: { sop_slug: string; sop_version: number }): SopManifest | null {
  if (row.sop_slug === 'task-center') return null;
  const yamlPath = join(appsRoot, row.sop_slug, `v${row.sop_version}`, 'sop.yaml');
  return (existsSync(yamlPath) ? parseSopManifest(readFileSync(yamlPath, 'utf8')) : readActiveManifest(row.sop_slug)?.manifest) ?? null;
}
/** 完成前的字段校验（只有这一处）：完成接口用它拦，「等你拍板」的验收卡片用它预先告诉人「现在能不能验收通过」 */
async function sopRunViolations(row: { id: number; sop_slug: string; sop_version: number }, data: string): Promise<string[]> {
  const manifest = sopRunManifest(row);
  if (!manifest) return [];
  let parsedData: Record<string, unknown> = {};
  try { parsedData = JSON.parse(data); } catch { parsedData = {}; }
  const rules = extractFieldRules(manifest);
  return [...checkRunData(rules, parsedData), ...(await checkFileListsAgainstStore(rules, parsedData, row.id))];
}
/**
 * 「等你拍板」里待验收的派单 run 的卡片内容：哪条流程、哪次执行、谁派来的、各步骤填了没有（只给步骤名和填没填，不给内容）、
 * 附件数和文件名（不给内容）、现在验收能不能通过（校验和完成接口同一处）。
 */
async function sopRunAcceptDetail(id: number): Promise<Record<string, unknown>> {
  const row = sopRunRow(id);
  const live = row.sop_slug === 'task-center' ? storedRunData(row) : (await runLiveData(row, false)).data;
  const manifest = sopRunManifest(row);
  const filled = (v: unknown) => v !== undefined && v !== null && !(typeof v === 'string' && v.trim() === '') && !(Array.isArray(v) && v.length === 0);
  const ctx = svc<SopService>('sop').ctxSourceByRun(id) as { team?: string; caller?: string; task_id?: string } | undefined;
  const files = (svc<SopService>('sop').runFiles(id) as { original_name: string }[]).map((f) => String(f.original_name ?? '').slice(0, 200));
  const problems = row.status === 'running' ? await sopRunViolations(row, JSON.stringify(live)) : [];
  return {
    sop: row.sop_slug, sop_title: manifest?.title ?? readActiveManifest(row.sop_slug)?.app.title ?? '', run_id: row.id, version: row.sop_version,
    started_at: row.started_at, updated_at: row.updated_at,
    dispatcher: { team: ctx?.team ?? '', caller: ctx?.caller ?? '', task_id: ctx?.task_id ?? '' },
    steps: (manifest?.steps ?? []).map((st) => ({ key: st.key, title: st.title, filled: filled((live as Record<string, unknown>)[st.key]) })),
    attachments: { count: files.length, names: files.slice(0, 20) },
    ready: problems.length === 0, problems: problems.slice(0, 5),
  };
}

async function sopRunFinishLockedCore(id: number): Promise<{ ok: boolean; id: number; status: string; steps: number }> {
  const row = sopRunRow(id);
  if (row.status !== 'running') throw new HttpError(409, `run ${id} 已 ${row.status}`);
  const data = JSON.stringify(row.sop_slug === 'task-center' ? storedRunData(row) : (await runLiveData(row, true)).data);
  // 完成前按该 run 所用 SOP 版本里的字段规则（required/pattern/长度/类型）校验；不符则不完成、run 保持进行中
  const violations = await sopRunViolations(row, data);
  if (violations.length) throw new HttpError(400, `有 ${violations.length} 个字段未通过校验，未完成：${violations.slice(0, 5).join('；')}${violations.length > 5 ? ' 等' : ''}`, { violations });
  svc<SopService>('sop').runFinish(id, data);
  runCheckpoints.forget(id); // only clear after the durable finish succeeds
  await runStateRetire(id); // best-effort cache retirement; SQLite status remains authoritative
  let parsed: Record<string, unknown> = {};
  try { parsed = JSON.parse(data); } catch { parsed = {}; }
  queueRunReceipt(id, '业务专家已完成验收', { outcome: 'completed', idempotencyKey: `run-${id}-finished` });
  return { ok: true, id, status: 'finished', steps: Object.keys(parsed).length };
}
/** P3 回执（network/a2a-receipt）：派单来源 + 有效 callback_url → 入 outbox（run_id 唯一幂等）。回执失败不影响完成、作废本身 */
function queueRunReceipt(id: number, summary: string, fields: { outcome: 'completed' | 'abandoned'; idempotencyKey: string }): void {
  try {
    const src = svc<SopService>('sop').ctxSourceByRun(id) as { task_id?: string; context_id?: string; callback_url?: string; receipt_status?: string } | undefined;
    if (src && src.receipt_status !== 'rejected:callback-mismatch' && (src.callback_url ?? '') !== '') {
      const payload = formatA2aReceipt(String(src.task_id ?? ''), summary, fields);
      svc<SopService>('sop').outboxInsert({ runId: id, taskId: String(src.task_id ?? ''), contextId: String(src.context_id ?? ''), targetUrl: String(src.callback_url ?? ''), payload });
      void deliverOutboxOnce(id);
    }
  } catch (e: any) { console.error('[receipt] enqueue failed:', e?.message ?? e); }
}

/**
 * 作废：没办成的执行由人收掉，之后只读。已填的内容（含还没落盘的）和附件都留着，不做完成前的字段校验；
 * 别处派进来的同时告诉派单方，免得对方一直等。撤销走离线命令（scripts/sop-run-closure.mjs undo）。
 */
async function sopRunVoidCore(id: number, actor: string, reason: string): Promise<{ ok: boolean; id: number; status: string }> {
  return runCheckpoints.serial(id, async () => {
    const row = sopRunRow(id);
    if (row.sop_slug === 'task-center') throw new HttpError(400, '任务中心的录入不在这里作废');
    if (row.status !== 'running') throw new HttpError(409, `第 ${id} 条执行已经${row.status === 'finished' ? '完成' : '作废'}，只能作废进行中的`);
    const live = await runLiveData(row, true);
    // 有更新的填写（缓冲或热态）才换；没有就原样留着库里那份，读不懂的也不动它
    const data = live.buffered || live.hot.kind === 'hit' ? JSON.stringify(live.data) : row.data;
    if (!svc<SopService>('sop').runVoid({ id, data, actor, reason })) throw new HttpError(409, `第 ${id} 条执行刚刚变了，刷新后再看`);
    runCheckpoints.forget(id);
    await runStateRetire(id, 'expired');
    // 理由是人写的自由文本，回执的首行是一行：空白（含换行）收成一个空格，拼不出另一段回执
    queueRunReceipt(id, `这次执行已作废：${reason.replace(/\s+/g, ' ')}`, { outcome: 'abandoned', idempotencyKey: `run-${id}-voided` });
    return { ok: true, id, status: 'expired' };
  });
}

// ---------- P3 回执 outbox worker（退避 1m/5m/15m/1h，5 次后 dead；行永不删） ----------
const OUTBOX_BACKOFF_MS = [60_000, 300_000, 900_000, 3_600_000];
/** #50：next_at 必须用与 datetime('now') 同构的 'YYYY-MM-DD HH:MM:SS.sss'（UTC 空格式）——
 *  ISO 串的 'T' > 空格，字符串比较同天内永不到期（E8/E9 红） */
function sqliteUtcIn(ms: number): string {
  return new Date(Date.now() + ms + 1_000).toISOString().slice(0, 19).replace('T', ' '); // 秒精度+1s 防同秒边界
}
function outboxBackoffScale(): number {
  const v = Number(process.env.A2A_OUTBOX_BACKOFF_SCALE);
  return Number.isFinite(v) && v > 0 ? v : 1;
}
async function postReceipt(targetUrl: string, row: { run_id: number; task_id: string; context_id: string; payload: string }): Promise<void> {
  const body = {
    team: MARKET_TEAM,
    caller_session: MARKET_TEAM,
    task_id: `receipt-${row.run_id}`,
    context_id: row.context_id,
    message: row.payload,
  };
  const url = `${targetUrl.replace(/(?<!\/)\/+$/, '')}/a2a/direct`;
  // OriginClaim：回执同样带绑定形式信封（#64 关窗后未签名的回执会被对端拒收）
  const bodyText = JSON.stringify(body);
  const r = await fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...marketOriginClaim(a2aKeyPath(), { url, method: 'POST', body: bodyText }) }, body: bodyText,
    signal: AbortSignal.timeout(10_000), redirect: 'manual',
  });
  if (r.status >= 300 && r.status < 400) {
    await r.body?.cancel();
    throw new Error('A2A receipt redirect rejected: HTTP ' + r.status);
  }
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
}
/** 立即试投一次（finish 触发）；失败留给 worker */
async function deliverOutboxOnce(runId: number): Promise<void> {
  if (outboundOff()) { noteBlocked('receipt-outbox'); return; } // 对外断开：不试投、不记失败，留给开关打开以后
  try {
    const row = svc<SopService>('sop').outboxByRun(runId) as { id: number; run_id: number; task_id: string; context_id: string; target_url: string; payload: string; attempts: number; status: string } | undefined;
    if (!row || row.status !== 'pending') return;
    await postReceipt(row.target_url, row);
    svc<SopService>('sop').outboxMarkSent(row.id);
  } catch (e: any) {
    try {
      const row = svc<SopService>('sop').outboxByRun(runId) as { id: number; attempts: number } | undefined;
      if (row) svc<SopService>('sop').outboxMarkRetry(row.id, row.attempts + 1, sqliteUtcIn(30_000 * outboxBackoffScale()), String(e?.message ?? e));
    } catch { /* 忽略 */ }
  }
}
async function outboxWorkerTick(): Promise<void> {
  if (outboundOff()) { noteBlocked('receipt-outbox'); return; } // 对外断开：整轮跳过，在途的保持 pending、attempts 不变
  try {
    const due = svc<SopService>('sop').outboxDue(20) as { id: number; run_id: number; task_id: string; context_id: string; target_url: string; payload: string; attempts: number }[];
    for (const row of due) {
      try {
        await postReceipt(row.target_url, row);
        svc<SopService>('sop').outboxMarkSent(row.id);
      } catch (e: any) {
        const attempts = row.attempts + 1;
        if (attempts >= 5) {
          svc<SopService>('sop').outboxMarkDead(row.id, String(e?.message ?? e));
        } else {
          const delay = (OUTBOX_BACKOFF_MS[Math.min(attempts - 1, OUTBOX_BACKOFF_MS.length - 1)] ?? 3_600_000) * outboxBackoffScale();
          svc<SopService>('sop').outboxMarkRetry(row.id, attempts, sqliteUtcIn(delay), String(e?.message ?? e));
        }
      }
    }
  } catch { /* worker 单轮失败不致命 */ }
}
const outboxTimer = setInterval(() => { void outboxWorkerTick(); }, 5_000);
outboxTimer.unref?.();

// ---------- P4 run 交付物（product/run-delivery F1-F4） ----------
// 上传：先校验 run 存在且 running（404/409 先于落盘——与 #25 同口径），再交给 multer 写盘。
const runFilesRoot = join(dataDir, 'run-files');
const runUpload = multer({
  storage: multer.diskStorage({
    destination(req, _file, cb) {
      const dir = join(runFilesRoot, String((req.params as any).id ?? '0'));
      mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename(_req, file, cb) {
      const ext = extname(fixFileName(file.originalname)).slice(0, 16).replace(/[^.\w-]/g, '');
      cb(null, `${Date.now()}-${randomBytes(6).toString('hex')}${ext}`);
    },
  }),
  limits: { fileSize: UPLOAD_MAX, files: 1 },
});
// ---------- #437② run 文件配额与引用已有文件 ----------
const RUN_UPLOAD_MAX_COUNT = 20;
const RUN_UPLOAD_MAX_BYTES = 200 * 1024 * 1024;
const RUN_REF_MAX_COUNT = 2000;   // 引用不占新存储，只限条数
const RUN_REF_BATCH_MAX = 200;    // 单次请求最多关联多少条，历史大包分批
function runFileQuota(runId: number) {
  const files = svc<SopService>('sop').runFiles(runId) as { size: number; ref_of: number }[];
  const own = files.filter((f) => !f.ref_of), refs = files.length - own.length;
  const bytes = own.reduce((n, f) => n + Number(f.size || 0), 0);
  return {
    upload_count: own.length, upload_bytes: bytes, upload_max_count: RUN_UPLOAD_MAX_COUNT, upload_max_bytes: RUN_UPLOAD_MAX_BYTES,
    upload_left_count: Math.max(0, RUN_UPLOAD_MAX_COUNT - own.length), upload_left_bytes: Math.max(0, RUN_UPLOAD_MAX_BYTES - bytes),
    ref_count: refs, ref_max_count: RUN_REF_MAX_COUNT, ref_left_count: Math.max(0, RUN_REF_MAX_COUNT - refs),
  };
}
/** 写入本 run 的门：与上传同一口径（run 进行中；严格模式要上传令牌或管理员） */
function runFileWriteGate(req: express.Request, runId: number): void {
  const row = sopRunRow(runId);
  if (row.status !== 'running') throw new HttpError(409, `run ${runId} 已 ${row.status}，不可再关联文件`);
  const strict = (() => { try { return String(settingValue('run_upload_require_token') ?? '') === '1'; } catch { return false; } })();
  if (strict && !adminHeaderOk(req)) {
    const presented = String(req.headers['x-run-upload-token'] ?? '').trim();
    const expected = String((row as any).upload_token ?? '');
    if (!expected) throw new HttpError(403, '该 run 无上传令牌（旧 run 上传面已关闭）');
    if (!presented) throw new HttpError(401, '缺少 X-Run-Upload-Token');
    if (presented !== expected) throw new HttpError(403, '上传令牌不符（run 不匹配或已过期）');
  }
}
registerSopRunFileRoutes(http, { wrap, markAdmin, runFileWriteGate, sopRunRow, adminHeaderOk, runReadCapHeader, bad, RUN_REF_BATCH_MAX, RUN_REF_MAX_COUNT, RUN_UPLOAD_MAX_COUNT, RUN_UPLOAD_MAX_BYTES, runFileQuota, runUpload, fixFileName, checkUploadKind, sha256Hex, ensureRunFileSha });

// ---------- Cookie 池（监督席派单 direct-5fbb2176：web 型外部台 cookie 认证） ----------
registerCookieRoutes(http);

// PUT /api/workbenches/:id 已扩展支持 cookie_set_id（在 validateWorkbenchBody 后 merged）

// ---------- 19a 任务发布面（监督席 direct-58d60ed6，主人已批）----------
// 零新概念：给已有 run 写派单来源（复用 a2a_run_ctx），使其入待验收列表（dispatched=1）
registerSopRunControlRoutes(http, { wrap, sopRunRow, bad, sopRunStartCore });

registerStatsRoutes(http);
registerContentObservationRoutes(http, { adminGuard, portalObserver });

/** 登录入口：站内的登录页，登录完回到 returnPath（站内路径；登录页自己再过一遍 safeNext）。Odoo 登录中继已下线（2026-11-17） */
function loginUrl(_req: express.Request, returnPath: string): string {
  return returnPath === '/' ? '/login' : `/login?next=${encodeURIComponent(returnPath)}`;
}

// ---------- 统一待办（omni-inbox · 总工程师设计 9c5557c1c0）：只读聚合；路由在域模块里 ----------
registerTaskRoutes(http, { wrap, adminGuard, adminHeaderOk, devOriginOk, loginUrl });
registerBenchViewRoutes(http, { on: BENCH_VIEWS.on, acceptTicketsOn: BENCH_VIEWS.acceptTicketsOn, acceptReturnOrigins: BENCH_VIEWS.acceptReturnOrigins, imageGalleryBase: BENCH_VIEWS.imageGalleryBase, wrap, adminTokenOk: (req) => adminTokenCheck(req.headers['x-admin-token'] as string | undefined), devOriginOk });
// 经验库「我的选择」「我的经验」（/api/knowledge/choices、/lessons）：挂在 /api/knowledge/:key 之前，只认登录本人，管理口令/令牌/跨站一律拒
for (const register of [registerOwnerChoiceRoutes, registerOwnerLessonRoutes]) register(http, { wrap, crossOriginDenied: (req) => req.headers['sec-fetch-site'] === 'cross-site' || (!!req.headers.origin && !originIsThisSurface(req) && !devOriginOk(req)) });
// 经验库（/knowledge 的接口）：只读；条目按看的人的授予逐条判，管理口令拒（services/knowledge.ts、routes/knowledge.ts）
registerKnowledgeRoutes(http, { wrap, adminTokenOk: (req) => adminTokenCheck(req.headers['x-admin-token'] as string | undefined), devOriginOk });
// 知识树（/knowledge-tree 的 Cordis 插件接口）：台库持久化，全团队共养分叉与名词解释，系统/管理员维护元领域
registerKnowledgeTreeRoutes(http, { wrap, adminTokenOk: (req) => adminTokenCheck(req.headers['x-admin-token'] as string | undefined), devOriginOk });

// 登录探测：前端拿它看现在是谁（顶栏用户 chip 同源）；没登录时给出站内登录页地址
registerAuthViewerRoutes(http, { wrap, loginUrl });

// ---------- 主体管理（列出、停用、恢复）：路由在域模块里 ----------
registerPrincipalRoutes(http, { markAdmin, adminGuard, adminActor });
registerLocalAccountRoutes(http, { markAdmin, adminGuard, adminActor });
registerGrantRoutes(http, { markAdmin, adminGuard, adminActor, adminHeaderOk, crossOriginDenied: (req) => req.headers['sec-fetch-site'] === 'cross-site' || (!!req.headers.origin && !originIsThisSurface(req) && !devOriginOk(req)) }); // 阶段六 6b：角色声明与授予（只建结构，不接判定）
// 迁移来的 admin 授予在认管理员时不算（services/grant.ts 的 heldAdmin）：启动时记一行有几条，属主据此决定要不要整批收回
{ const n = svc<GrantService>('grants').migrationAdminsIgnored(); if (n) console.log(JSON.stringify({ source: 'grants', event: 'migration-admin-ignored', count: n, note: '迁移来的 admin 授予在认管理员时不算；要整批收回用 POST /api/grants/revoke-migration', at: new Date().toISOString() })); }
registerTeamRoutes(http, { markAdmin, adminGuard, adminHeaderOk, adminActor, crossOriginDenied: (req) => req.headers['sec-fetch-site'] === 'cross-site' || (!!req.headers.origin && !originIsThisSurface(req) && !devOriginOk(req)) }); // 团队与分配（规范 14 第 1 步）：登录的人按可见范围读；认领、负责人是管理员，分配是负责人
registerRelationRoutes(http, { publicPerson, markAdmin, adminHeaderOk, adminActor, crossOriginDenied: (req) => req.headers['sec-fetch-site'] === 'cross-site' || (!!req.headers.origin && !originIsThisSurface(req) && !devOriginOk(req)) }); // 关系的提议（规范 14「关系由谁说了算」）：负责人、团队认领要属主或业务侧确认
registerAreaRoutes(http, { publicPerson, markAdmin, adminHeaderOk, adminActor, crossOriginDenied: (req) => req.headers['sec-fetch-site'] === 'cross-site' || (!!req.headers.origin && !originIsThisSurface(req) && !devOriginOk(req)) }); // 领域（规范 15）：属主建撤、定规范；属主、管理层看全部
registerAreaAccessRoutes(http, (req) => req.headers['sec-fetch-site'] === 'cross-site' || (!!req.headers.origin && !originIsThisSurface(req) && !devOriginOk(req)), publicPerson);
registerPersonalTokenRoutes(http, onVaultHost, { onIssuanceScope: APP_READ_SHADOW?.issuance });
registerReportDimensionRoutes(http, { publicPerson, markAdmin, adminHeaderOk, adminActor, crossOriginDenied: (req) => req.headers['sec-fetch-site'] === 'cross-site' || (!!req.headers.origin && !originIsThisSurface(req) && !devOriginOk(req)) }); // 报告的维度和模板（第 19 篇）：属主和持本领域 area-report 的人定；登录的人读
registerAccessRoutes(http, { markAdmin, adminGuard, adminHeaderOk, adminActor, crossOriginDenied: (req) => req.headers['sec-fetch-site'] === 'cross-site' || (!!req.headers.origin && !originIsThisSurface(req) && !devOriginOk(req)) }); // 角色预设 ②：以某人的身份看、红线清单、首次安装向导
registerAttentionRoutes(http, { markAdmin, adminGuard, adminHeaderOk, adminTokenOk: (req) => adminTokenCheck(req.headers['x-admin-token'] as string | undefined), crossOriginDenied: (req) => req.headers['sec-fetch-site'] === 'cross-site' || (!!req.headers.origin && !originIsThisSurface(req) && !devOriginOk(req)) }); // 阶段八 8c：「关注」的读
registerWorkItemRoutes(http, { markAdmin, adminGuard, adminTokenOk: (req) => adminTokenCheck(req.headers['x-admin-token'] as string | undefined), crossOriginDenied: (req) => req.headers['sec-fetch-site'] === 'cross-site' || (!!req.headers.origin && !originIsThisSurface(req) && !devOriginOk(req)) }); // 阶段八 8d：事项页的时间线
registerWorkItemAttachmentRoutes(http, { markAdmin, adminGuard, crossOriginDenied: (req) => req.headers['sec-fetch-site'] === 'cross-site' || (!!req.headers.origin && !originIsThisSurface(req) && !devOriginOk(req)) }); // 「安排一件事」的附件：上传、人读（跟事项走）、接单节点凭回执令牌取
registerRosterRoutes(http, { markAdmin, adminGuard, crossOriginDenied: (req) => req.headers['sec-fetch-site'] === 'cross-site' || (!!req.headers.origin && !originIsThisSurface(req) && !devOriginOk(req)) }); // 阶段七：团队名册的读（登录即可读，只有席位信息）
registerNodeDecisionRoutes(http, { markAdmin, adminGuard, adminActor, crossOriginDenied: (req) => req.headers['sec-fetch-site'] === 'cross-site' || (!!req.headers.origin && !originIsThisSurface(req) && !devOriginOk(req)) }); // #1107 A：市场页确认节点决策卡
for (const register of [registerNodeSessionRoutes, registerRoomRoutes]) register(http, (req) => req.headers['sec-fetch-site'] === 'cross-site' || (!!req.headers.origin && !originIsThisSurface(req) && !devOriginOk(req))); // 属主的会话页：各节点的会话，看过程、说一句；聊天室

// ---------- 扩展（WM_EXTENSIONS_DIR）：挂在身份/写门之后、SPA 回落之前；加载失败拒绝启动 ----------
try {
  const loaded = await loadExtensions(process.env.WM_EXTENSIONS_DIR, {
    app, wrap, http, routesMode: extensionRoutesMode(process.env.WM_EXTENSION_ROUTES),
    adminGuard: async (req, res) => { await markAdmin(req); return adminGuard(req, res); },
    identity: { resolveViewer: (cookie) => identity().resolveCaller(cookie), loginUrl }, // 口径和 /api/auth/viewer 一致：没有身份来源、有站内登录时，没登录是 401
    remoteWrite: { allowExact: allowExtensionRemoteWrite },
  });
  if (loaded.length) console.log(`[extensions] 已加载：${loaded.join('、')}（${process.env.WM_EXTENSIONS_DIR}）`);
} catch (e) {
  console.error(`[extensions] 拒绝启动：${String((e as Error)?.message ?? e)}`);
  process.exit(1);
}
announceAllowDiff();

// ---------- 技能文件暂存（MCP 一次只传一个文件：skill_file_put 先暂存，skill_publish 按 sha256 引用成版）----------
const SKILL_STAGE_DIR = join(dataDir, 'skill-staging');
const SKILL_STAGE_TTL_MS = 24 * 3600_000;
const SKILL_FILE_MAX = 10 * 1024 * 1024; // 单文件上限（MCP 传输面；更大的走 REST 导出/发布）
/** 暂存一个文件，内容寻址：同内容幂等；顺手清掉超过 24h 的暂存 */
function skillStagePut(content: unknown, encoding: unknown, expected?: unknown): { sha256: string; size: number; expires_in_hours: number; integrity: UploadIntegrity; next: string } {
  if (typeof content !== 'string') bad('content 必须是字符串');
  const wantSha = expectedSha256(expected); // 期望的 sha256（可选）：带了就在暂存前核对，不符拒收、不暂存
  if (wantSha === 'bad') bad('sha256 须为 64 位十六进制');
  if (encoding !== undefined && encoding !== 'utf8' && encoding !== 'base64') bad('encoding 只收 utf8 或 base64');
  if (encoding === 'base64' && !isStrictBase64(content as string)) bad('content 不是合法 base64');
  const buf = Buffer.from(content as string, encoding === 'base64' ? 'base64' : 'utf8');
  if (buf.length > SKILL_FILE_MAX) bad(`单文件超过 ${SKILL_FILE_MAX} 字节上限`);
  const sha = createHash('sha256').update(buf).digest('hex');
  if (wantSha !== null && sha !== wantSha) bad(`收到内容的 sha256 与声明不符（收到 ${buf.length} 字节）：内容可能在传输中被截断或改动，未暂存`);
  skillStageSweep();
  const fp = join(SKILL_STAGE_DIR, sha);
  if (existsSync(fp)) utimesSync(fp, new Date(), new Date()); // 重传续期
  else { const tmp = `${fp}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`; writeFileSync(tmp, buf); renameSync(tmp, fp); } // 先写临时再改名：发布不会读到半个文件
  return { sha256: sha, size: buf.length, expires_in_hours: 24, ...uploadIntegrity(wantSha as string | null, null) };
}
/** 建暂存目录，顺手清掉超过 24h 的暂存 */
function skillStageSweep(): void {
  mkdirSync(SKILL_STAGE_DIR, { recursive: true });
  const now = Date.now();
  for (const e of readdirSync(SKILL_STAGE_DIR)) {
    try { const fp = join(SKILL_STAGE_DIR, e); if (now - statSync(fp).mtimeMs > SKILL_STAGE_TTL_MS) rmSync(fp, { force: true }); } catch { /* 并发删除 */ }
  }
}
/** 上传票（先申请、再直传）收下的技能文件：已核过大小和 sha256 的临时文件挪进暂存（同内容已在就续期、丢掉这份），应答和 skill_file_put 一样 */
function skillStageFromFile(tmpAbs: string, size: number, sha: string): { sha256: string; size: number; expires_in_hours: number; integrity: UploadIntegrity; next: string } {
  skillStageSweep();
  const fp = join(SKILL_STAGE_DIR, sha);
  if (existsSync(fp)) { rmSync(tmpAbs, { force: true }); utimesSync(fp, new Date(), new Date()); }
  else renameSync(tmpAbs, fp);
  return { sha256: sha, size, expires_in_hours: 24, ...uploadIntegrity(sha, null) };
}
/** 技能文件经上传票收进来时，临时文件先落在暂存目录里（同一个盘，挪进去是改名）；名字带点开头，不会被当成某个 sha 的暂存 */
function skillStageIncomingPath(): string {
  skillStageSweep();
  return join(SKILL_STAGE_DIR, `.incoming-${process.pid}-${randomBytes(6).toString('hex')}.tmp`);
}

// ---------- MCP 上传票（先申请、再直传；见 upload-tickets.ts）----------
const uploadTickets = new UploadTickets();
/** 发票：调用方会话由 callTool 的 subject 给出（mcp:<会话名>；网关关着时是 anonymous）。别的调用方不发票 */
function issueUploadTicket(t: Omit<UploadTicket, 'issuedAt' | 'expiresAt' | 'session'>, subject: string, origin: string): Record<string, unknown> {
  const session = subject.startsWith('mcp:') ? subject.slice(4) : subject === 'anonymous' && !MCP_GATEWAY_ON ? null : undefined;
  if (session === undefined) throw new HttpError(403, '上传票只发给 MCP 会话');
  const { token, expiresAt } = uploadTickets.issue({ ...t, session });
  const path = `/api/mcp-rest/uploads/${token}`;
  const url = `${origin.replace(/(?<!\/)\/+$/, '')}${path}`;
  return {
    upload_url: url,
    upload_path: path,
    ticket: token,
    method: 'PUT',
    headers: { 'Content-Type': 'application/octet-stream' },
    size: t.size,
    sha256: t.sha256,
    expires_at: new Date(expiresAt).toISOString(),
    expires_in_seconds: Math.round(UPLOAD_TICKET_TTL_MS / 1000),
    curl: `curl -fsS -X PUT -H 'Content-Type: application/octet-stream' --data-binary @<本地文件> '${url}'`,
    next: `在 shell 里把文件的原始字节 PUT 到 upload_url（${Math.round(UPLOAD_TICKET_TTL_MS / 60000)} 分钟内、只能用一次、不用会话令牌）；字节数必须正好是 ${t.size}，sha256 必须是申请时给的。应答就是上传结果。连不上 upload_url 里那台主机，就把 upload_path 拼在你连市场用的那个地址后面，票照用。失败了（含字节对不上）票就作废，重新调本工具申请一张。`,
  };
}
/** 用票时再问一次：发票的会话还在不在、这项授权还在不在（app 文件还要对这个台）。不在就是 'denied' */
function uploadTicketSession(t: UploadTicket): McpSess | null | 'denied' {
  if (t.session === null) return MCP_GATEWAY_ON ? 'denied' : null;
  const row = svc<McpService>('mcp').sessionActiveByName(t.session) as { id: number; name: string; grants: string } | undefined;
  if (!row) return 'denied';
  let grants: string[] = [];
  try { grants = JSON.parse(row.grants || '[]'); } catch { grants = []; }
  const sess: McpSess = { id: row.id, name: row.name, grants };
  const ok = t.kind === 'bench_image'
    ? (BENCH_VIEWS.on && !!t.slug && hasBenchGrant(sess.id, t.slug, 'image_ingest') && !!getBench(t.slug))
    : t.kind === 'app_file'
      ? mcpToolAllowsApp(sess, 'app_files_upload', t.slug ?? '')
      : mcpToolScope(sess, 'skill_file_put') !== null;
  return ok ? sess : 'denied';
}
// ---------- MCP 附件短时下载票（见 download-tickets.ts）----------
const downloadTickets = new DownloadTickets();
/** 发票者：调用方会话由 callTool 的 subject 给出（mcp:<会话名>；网关关着时是 anonymous）。别的调用方不发票、也不撤票 */
function downloadTicketOwner(subject: string): { sessionId: number | null; session: string | null } {
  const name = subject.startsWith('mcp:') ? subject.slice(4) : subject === 'anonymous' && !MCP_GATEWAY_ON ? null : undefined;
  if (name === undefined) throw new HttpError(403, '下载票只发给 MCP 会话');
  if (name === null) return { sessionId: null, session: null };
  const row = svc<McpService>('mcp').sessionActiveByName(name) as { id: number } | undefined;
  if (!row) throw new HttpError(403, '下载票只发给有效的 MCP 会话');
  return { sessionId: row.id, session: name };
}
/**
 * 发票：app_files_list 对这个台的授权在分发前已核过（mcpInvokeTool），这里只核文件属于这个台、没删、盘上在，
 * 并把台、文件的当前样子（编号、建台时刻、大小、sha256、落盘位置）绑进票。
 */
async function issueDownloadTicket(a: AppRow, args: any, subject: string, origin: string): Promise<Record<string, unknown>> {
  const record = (input: Parameters<typeof recordMcpDownloadTicketIssuance>[0]) => recordMcpDownloadTicketIssuance(input, APP_READ_SHADOW && ((scope) => APP_READ_SHADOW.issuance(scope, a)));
  let owner: { sessionId: number | null; session: string | null };
  try {
    owner = downloadTicketOwner(subject);
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    record({ action: 'download-ticket.issue', appSlug: a.slug, allowed: false, outcome: status >= 500 ? 'error' : 'deny', reason: 'invalid-owner', statusCode: status });
    throw err;
  }
  const fileId = Number(args?.ticket_for_id);
  if (!Number.isSafeInteger(fileId) || fileId <= 0) {
    record({ action: 'download-ticket.issue', owner, appSlug: a.slug, app: a, allowed: false, outcome: 'deny', reason: 'invalid-file-id', statusCode: 400 });
    throw new HttpError(400, 'ticket_for_id 是文件 id（正整数，来自 app_files_list 的 items[].id）');
  }
  const maxUses = args?.max_uses === undefined || args.max_uses === null || args.max_uses === '' ? DOWNLOAD_TICKET_USES_DEFAULT : Number(args.max_uses);
  if (!Number.isSafeInteger(maxUses) || maxUses < 1 || maxUses > DOWNLOAD_TICKET_USES_MAX) {
    record({ action: 'download-ticket.issue', owner, appSlug: a.slug, app: a, fileId, allowed: false, outcome: 'deny', reason: 'invalid-max-uses', statusCode: 400 });
    throw new HttpError(400, `max_uses 是 1 到 ${DOWNLOAD_TICKET_USES_MAX} 的整数（默认 ${DOWNLOAD_TICKET_USES_DEFAULT}）`);
  }
  // 别的台的文件、不存在的、已删的：同一句 404，不说是哪一种
  const f = await svc<AppDataService>('appData').fileById(fileId, a.slug);
  const abs = f ? join(dataDir, f.storage_path) : '';
  if (!f || !existsSync(abs) || statSync(abs).size !== f.size) {
    record({ action: 'download-ticket.issue', owner, appSlug: a.slug, app: a, fileId, allowed: false, outcome: 'deny', reason: 'file-not-found', statusCode: 404 });
    throw new HttpError(404, `file not found: ${fileId}`);
  }
  const sha256 = String(f.sha256 || '') || await fileSha256(abs);
  const { token, ref, expiresAt } = downloadTickets.issue({ ...owner, slug: a.slug, appId: a.id, appCreatedAt: a.created_at, fileId: f.id, size: f.size, sha256, storagePath: String(f.storage_path), maxUses });
  record({ action: 'download-ticket.issue', owner, appSlug: a.slug, app: a, fileId: f.id, ticketRef: ref, allowed: true, outcome: 'allow', reason: null, statusCode: 200 });
  const path = `/api/mcp-rest/downloads/${token}`;
  const url = `${origin.replace(/(?<!\/)\/+$/, '')}${path}`;
  return {
    download_url: url,
    download_path: path,
    ticket: token,
    ticket_ref: ref,
    method: 'GET',
    file: { id: f.id, name: f.original_name, mime: f.mime, size: f.size, sha256 },
    max_uses: maxUses,
    expires_at: new Date(expiresAt).toISOString(),
    expires_in_seconds: Math.round(DOWNLOAD_TICKET_TTL_MS / 1000),
    curl: `curl -fsS -o <本地文件> '${url}'`,
    next: `在 shell 里直接 GET download_url（${Math.round(DOWNLOAD_TICKET_TTL_MS / 60000)} 分钟内、最多 ${maxUses} 次，不用会话令牌；只能取这一份文件，别的一概不行）。每次请求都算一次，带 Range 续传、If-None-Match 也各算一次，所以要续传就多申请几次的额度。连不上 download_url 里那台主机，就把 download_path 拼在你连市场用的那个地址后面，票照用。应答里的 sha256 就是 file.sha256，取完对一下。不再需要时用 app_files_list {slug, revoke_ticket: "${ref}"} 撤销。`,
  };
}
/** 撤票：只有发票的会话能撤，别人的、不存在的、已用完的都是 revoked:false（不说是哪一种） */
function revokeDownloadTicket(a: AppRow, args: any, subject: string): Record<string, unknown> {
  let owner: { sessionId: number | null; session: string | null };
  try {
    owner = downloadTicketOwner(subject);
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    recordMcpDownloadTicketIssuance({ action: 'download-ticket.revoke', appSlug: a.slug, allowed: false, outcome: status >= 500 ? 'error' : 'deny', reason: 'invalid-owner', statusCode: status });
    throw err;
  }
  const ref = typeof args?.revoke_ticket === 'string' ? args.revoke_ticket.trim() : '';
  const revoked = downloadTickets.revoke(ref, owner.sessionId, owner.session);
  recordMcpDownloadTicketIssuance({ action: 'download-ticket.revoke', owner, appSlug: a.slug, app: a, ticketRef: ref.slice(0, 16) || null, allowed: revoked, outcome: revoked ? 'allow' : 'deny', reason: revoked ? null : 'ticket-not-revoked', statusCode: 200 });
  return { ticket_ref: ref.slice(0, 16), revoked };
}
type DownloadOpen = { ok: true; sess: McpSess | null; abs: string; file: { name: string; mime: string; size: number } } | { ok: false; sess: McpSess | null; why: string };
/** 用票时再问一次：发票的会话还在不在（同一个编号、没被吊销）、对这个台的 app_files_list 授权还在不在、台和文件还是不是发票时的那一个 */
async function openDownloadTicket(t: DownloadTicket): Promise<DownloadOpen> {
  let sess: McpSess | null = t.session === null ? null : { id: t.sessionId!, name: t.session, grants: [] };
  const deny = (why: string): DownloadOpen => ({ ok: false, sess, why });
  if (t.session === null) { if (MCP_GATEWAY_ON) return deny('gateway turned on since issue'); }
  else {
    const mcp = svc<McpService>('mcp');
    const row = mcp.sessionActiveByName(t.session) as { id: number; name: string; grants: string } | undefined;
    if (!row || row.id !== t.sessionId) return deny('ticket session revoked or replaced');
    if (!mcp.sessionOwnerEnabled(row.id)) return deny('ticket session owner disabled');
    let grants: string[] = [];
    try { grants = JSON.parse(row.grants || '[]'); } catch { grants = []; }
    sess = { id: row.id, name: row.name, grants };
    if (!mcpToolAllowsApp(sess, 'app_files_list', t.slug)) return deny('app_files_list grant withdrawn');
  }
  let a: AppRow;
  try { a = getApp(t.slug); } catch { return deny('app gone'); }
  if (a.id !== t.appId || a.created_at !== t.appCreatedAt) return deny('app replaced');
  const f = await svc<AppDataService>('appData').fileById(t.fileId, t.slug);
  if (!f) return deny('file gone');
  if (f.size !== t.size || f.storage_path !== t.storagePath) return deny('file replaced');
  const abs = join(dataDir, f.storage_path);
  if (!existsSync(abs) || statSync(abs).size !== t.size) return deny('file missing on disk');
  if ((String(f.sha256 || '') || await fileSha256(abs)) !== t.sha256) return deny('file replaced');
  return { ok: true, sess, abs, file: { name: String(f.original_name), mime: String(f.mime), size: f.size } };
}
/**
 * 没有这张下载票的请求（编造的、写法不对、过期、用完、撤销了：这几种从仓里看不出区别，应答也不分）没有会话可记。
 * 为了让拒绝也留痕又不被外面的请求灌满：进有界的聚合——每分钟至多往 mcp_calls 写一行（会话名是固定的占位 DOWNLOAD_REJECT_SESSION，
 * ok=0，error 里只有这一分钟前后累计的次数），行里没有票、路径、来源地址；窗口里的其余请求只加次数，下一行带走。
 */
const DOWNLOAD_REJECT_SESSION = '(download-ticket)';
const DOWNLOAD_REJECT_WINDOW_MS = 60_000;
let downloadRejected = 0, downloadRejectedAt = 0;
function noteDownloadRejected(): void {
  downloadRejected += 1;
  const now = Date.now();
  if (!MCP_GATEWAY_ON || now - downloadRejectedAt < DOWNLOAD_REJECT_WINDOW_MS) return;
  const n = downloadRejected;
  downloadRejected = 0; downloadRejectedAt = now;
  try {
    svc<McpService>('mcp').callInsertStmt()
      .run(DOWNLOAD_REJECT_SESSION, 'rest/ticket_download_rejected', 'app_files_list', 0, `${n} request(s) with no valid download ticket since the last record`, 0, sha256Hex('{}'), 'rest', '', '', '', '', '', '');
  } catch { /* 审计写不进去不影响应答 */ }
}
/** 申请上传票时的公共校验：size 正整数且不超上限，sha256 必带 */
function ticketSizeSha(args: any, max: number): { size: number; sha256: string } {
  const size = Number(args?.size);
  if (!Number.isSafeInteger(size) || size <= 0) throw new HttpError(400, '申请上传票：size 必带，为正整数（原始字节数）');
  if (size > max) throw new HttpError(413, `申请上传票：size 超过上限 ${max} 字节`);
  const sha = expectedSha256(args?.sha256);
  if (sha === null || sha === 'bad') throw new HttpError(400, '申请上传票：sha256 必带，为 64 位十六进制');
  return { size, sha256: sha };
}
/** 某技能某版本的快照目录（缺省当前版本：回滚指针，未回滚即最新）+ 版本行 */
function skillVersionDir(slugIn: unknown, versionIn: unknown): { row: any; target: any; dir: string } {
  const S = svc<SkillService>('skill');
  const row = S.skillBySlug(String(slugIn ?? ''));
  if (!row) throw new HttpError(404, `skill not found: ${slugIn}`);
  const vs = S.versionsBySkill(row.id) as any[];
  const target = typeof versionIn === 'number' ? vs.find((v) => v.version === versionIn) : SkillService.currentOf(row, vs);
  if (!target) throw new HttpError(404, versionIn === undefined ? `无版本：${slugIn}` : `version not found: ${versionIn}`);
  const dir = resolveSnap(target.snapshot_path);
  if (!dir || !existsSync(dir)) throw new HttpError(404, `snapshot missing: v${target.version}`);
  return { row, target, dir };
}
/** 技能的短名字：去掉来源前缀（agents:wm-data-views → wm-data-views）；没有前缀就是它自己 */
const skillShortName = (slug: string) => String(slug).slice(String(slug).lastIndexOf(':') + 1);
/**
 * MCP 上传进来的技能名：完整名字照常认；库里没有、又不带前缀的，按短名字找——正好一个就用它（技能正文里一般写短名字），
 * 几个来源都有同名的就报错并列出完整名字（技能对所有会话都看得到，不按看的人裁）
 */
function resolveMcpSkillSlug(slugIn: unknown): string {
  const want = String(slugIn ?? '').trim();
  const S = svc<SkillService>('skill');
  if (!want || S.skillBySlug(want)) return want;
  if (want.includes(':')) throw new HttpError(404, `skill not found: ${want}（完整名字用 skills_list 查）`);
  const same = (S.skillsAll() as { slug: string }[]).map((r) => r.slug).filter((x) => x.includes(':') && skillShortName(x) === want).sort();
  if (same.length === 1) return same[0];
  if (same.length > 1) throw new HttpError(409, `有 ${same.length} 个同名技能，请用完整名字：${same.join('、')}`);
  throw new HttpError(404, `skill not found: ${want}（没有这个技能；先调 skills_list 看有哪些、完整名字是什么）`);
}
const SKILL_READ_MAX_BYTES = 256 * 1024;
/**
 * skill_read：读这一版里的一个普通文件（缺省 SKILL.md）。只认快照里列得出的普通文件——路径必须和列表里的一字不差；
 * 符号链接、目录、硬链接（链接数大于 1：可能和快照外的文件是同一份）都不算。发版写进快照的文件都是新建的，只有一个链接
 */
function skillRead(slugIn: unknown, pathIn: unknown, versionIn: unknown): Record<string, unknown> {
  const { row, target, dir } = skillVersionDir(resolveMcpSkillSlug(slugIn), versionIn);
  const files = skillSnapFiles(dir).filter((f) => { try { const st = lstatSync(f.abs); return st.isFile() && st.nlink === 1; } catch { return false; } });
  const want = pathIn === undefined || pathIn === null || pathIn === '' ? 'SKILL.md' : String(pathIn);
  const hit = files.find((f) => f.path === want);
  if (!hit) throw new HttpError(404, `这一版里没有这个文件：path 写这一版文件列表里的相对路径（缺省 SKILL.md；不带 path 调一次看 files）`);
  const bytes = readFileSync(hit.abs);
  const list = files.map((f) => ({ path: f.path, size: statSync(f.abs).size }));
  const head = { slug: row.slug, short_name: skillShortName(row.slug), version: target.version, path: hit.path, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), files: list };
  let text: string | null = null;
  if (bytes.length <= SKILL_READ_MAX_BYTES && !bytes.includes(0)) { try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { text = null; } }
  if (text === null) return { ...head, binary: bytes.length <= SKILL_READ_MAX_BYTES, note: bytes.length > SKILL_READ_MAX_BYTES ? `文件超过 ${SKILL_READ_MAX_BYTES / 1024}KB，不在这里给原文；要整包用 skill_download` : '二进制文件不给原文；要整包用 skill_download' };
  return { ...head, content: text };
}
function skillSnapFiles(dir: string): { path: string; abs: string }[] {
  const out: { path: string; abs: string }[] = [];
  (function walk(d: string, rel = '') { for (const e of readdirSync(d, { withFileTypes: true })) { const fp = join(d, e.name); if (e.isDirectory()) walk(fp, rel + e.name + '/'); else out.push({ path: rel + e.name, abs: fp }); } })(dir);
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

// ---------- 技能包下载（MCP skill_download 签发 10 分钟票据 → GET /api/skills/dl/<票号> 取 .tar.gz）----------
const SKILL_PKG_META = '.wm-skill.json';
const SKILL_PKG_VERIFY = '.wm-skill-verify.mjs';
const SKILL_PKG_RESERVED: ReadonlySet<string> = new Set([SKILL_PKG_META, SKILL_PKG_VERIFY]);
const SKILL_DL_TTL_MS = 10 * 60_000;
const SKILL_DL_MAX = 5; // 单票下载次数上限（留给网络重试），超过与过期同一 404，拒绝次数记在 denied
/** 票据表只存票号的 sha256：库被读走也拿不到能用的票（票号是 32 字节随机数，无需加盐） */
const skillTicketKey = (ticket: string) => createHash('sha256').update(ticket).digest('hex');
const SKILL_INSTALL_ROOT = '~/.workbench-market/skills';
/** 包内目录名：slug 里的 : 换成 .（slug 不允许 .，所以不会撞名；Windows 也不收 :） */
const skillPkgDir = (slug: string) => slug.replace(/:/g, '.');
let _skillVerifyScript: Buffer | null = null;
function skillVerifyScript(): Buffer {
  return (_skillVerifyScript ??= readFileSync(new URL('./skill-verify.mjs', import.meta.url)));
}
/** 技能包 = <目录名>/ 下的快照文件 + 市场生成的 .wm-skill.json（清单）与 .wm-skill-verify.mjs（固定模板）。tree_digest 不含这两个文件 */
function skillPackage(row: any, target: any, dir: string): Buffer {
  const files = skillSnapFiles(dir).map((f) => ({ path: f.path, content: readFileSync(f.abs) }));
  if (files.some((f) => SKILL_PKG_RESERVED.has(f.path))) throw new HttpError(409, `v${target.version} 快照里有保留名文件，不能打包`);
  const name = skillPkgDir(row.slug);
  const meta = {
    schema: 1, slug: row.slug, name: row.name, dir: name, version: target.version, tree_digest: target.tree_digest,
    published_at: target.created_at ?? '', changelog: target.changelog ?? '',
    files: files.map((f) => ({ path: f.path, sha256: createHash('sha256').update(f.content).digest('hex'), size: f.content.length })),
    verify: `node ${SKILL_PKG_VERIFY}`, install: `node ${SKILL_PKG_VERIFY} --install`,
  };
  files.push({ path: SKILL_PKG_META, content: Buffer.from(JSON.stringify(meta, null, 2) + '\n', 'utf8') }, { path: SKILL_PKG_VERIFY, content: skillVerifyScript() });
  const mtime = Date.parse(String(target.created_at ?? '').replace(' ', 'T') + 'Z');
  return gzipSync(ustarTar(files, { prefix: name + '/', mtime: Number.isFinite(mtime) ? mtime / 1000 : 0 })); // gzip 头 mtime 恒 0
}
/** 安装命令里会拼进对外地址：只收规范的 http(s)://主机[:端口]，带引号等字符的 Host 头直接拒（没设 MARKET_PUBLIC_URL 时取自请求） */
function skillDownloadOrigin(origin: string): string {
  let u: URL | null = null;
  try { u = new URL(origin); } catch { /* 下面统一报 */ }
  if (!u || !/^https?:$/.test(u.protocol) || u.username || u.password || u.pathname !== '/' || u.search || u.hash || !/^[A-Za-z0-9.\-\[\]:]+$/.test(u.host)) {
    throw new HttpError(400, '无法确定市场对外地址，不签发下载链接；请部署方设置 MARKET_PUBLIC_URL');
  }
  return u.origin;
}
function skillDownloadIssue(slugIn: unknown, versionIn: unknown, issuedTo: string, origin: string): Record<string, unknown> {
  const base = skillDownloadOrigin(origin);
  const { row, target } = skillVersionDir(slugIn, versionIn);
  const id = randomBytes(32).toString('hex');
  const exp = Date.now() + SKILL_DL_TTL_MS;
  purgeDownloadTicketsExpiredBefore(Date.now() - 86400_000); // 过期一天的票顺手清掉
  insertDownloadTicket(skillTicketKey(id), row.slug, target.version, issuedTo, exp);
  const name = skillPkgDir(row.slug);
  const url = `${base}/api/skills/dl/${id}`;
  const pkgSha = createHash('sha256').update(skillPackage(row, target, skillVersionDir(row.slug, target.version).dir)).digest('hex');
  // 安装链只信 MCP 应答（会话通道）里服务端给的摘要，并把它们写进命令本身：
  // 下载后先用命令内联的固定逻辑核对整个包的 sha256，再解压，再核对校验脚本 = 市场模板，最后才运行包里的脚本（它再核对清单指纹 = tree_digest）。
  // 明文 http 下包被换也能发现；仍建议设 MARKET_PUBLIC_URL 走 https。
  const scriptSha = createHash('sha256').update(skillVerifyScript()).digest('hex');
  const script = `"$d/${name}/${SKILL_PKG_VERIFY}"`;
  const pin = (file: string, sha: string) => `node -e 'const h=require("crypto").createHash("sha256").update(require("fs").readFileSync(process.argv[1])).digest("hex");if(h!==process.argv[2]){console.error("sha256 不符，已停止，未执行包内任何代码: "+process.argv[1]);process.exit(2)}' ${file} ${sha}`;
  return {
    slug: row.slug, version: target.version, tree_digest: target.tree_digest, file_count: target.file_count, total_bytes: target.total_bytes,
    download_url: url, expires_at: new Date(exp).toISOString(), package_dir: name, install_dir: `${SKILL_INSTALL_ROOT}/${name}`,
    package_sha256: pkgSha, verify_script_sha256: scriptSha,
    install_command: `d=$(mktemp -d) && curl -fsSL '${url}' -o "$d/pkg.tgz" && ${pin('"$d/pkg.tgz"', pkgSha)} && tar -xzf "$d/pkg.tgz" -C "$d" && ${pin(script, scriptSha)} && node ${script} --install --expect ${target.tree_digest}; rc=$?; rm -rf "$d"; (exit $rc)`, // 清理临时目录但保留安装结果的返回码
    verify_command: `node ${SKILL_INSTALL_ROOT}/${name}/${SKILL_PKG_VERIFY} --expect ${target.tree_digest}`,
  };
}
/** 技能发布核心（REST 口令面与 MCP skill_publish 共用）：首版建技能，此后每次 N+1；同技能同内容 409。
 *  refsOnly（MCP）：files 只收 {path, sha256}，内容取自 skill_file_put 的暂存，缺哪个点名 400 */
async function skillPublishCore(slugIn: unknown, files: any, changelogIn: unknown, reviewedByIn: unknown, opts: { refsOnly?: boolean } = {}): Promise<Record<string, unknown>> {
  const slug = String(slugIn ?? '').trim();
  // #94 S0③：slug 校验（小写字母数字开头·[a-z0-9:_-]·≤64）
  if (!/^[a-z0-9][a-z0-9:_-]{0,63}$/.test(slug)) bad('slug 非法（小写字母数字开头·仅 [a-z0-9:_-]·≤64 字符）');
  if (!Array.isArray(files) || files.length === 0) bad(opts.refsOnly ? 'files 必须为非空 [{path, sha256}]' : 'files 必须为非空 [{path, content}]');
  for (const f of files) {
    if (opts.refsOnly) {
      if (typeof f?.path !== 'string' || !f.path || typeof f?.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(f.sha256) || f.content !== undefined) bad('files 项须 {path, sha256}（内容先逐个经 skill_file_put 上传）');
    } else if (typeof f?.path !== 'string' || !f.path || typeof f?.content !== 'string') bad('files 项须 {path, content}');
    // 二进制文件（图片/字体/模板）用 encoding:'base64'；缺省 utf8 = 旧语义
    if (f.encoding !== undefined && f.encoding !== 'utf8' && f.encoding !== 'base64') bad(`encoding 只收 utf8 或 base64: ${f.path}`);
    if (f.encoding === 'base64' && !isStrictBase64(f.content)) bad(`content 不是合法 base64: ${f.path}`);
    // #94 S0③：path 严校验（反斜杠/绝对路径/空·.·..段全拒）
    if (f.path.length > 200) bad('path 过长（>200）');
    if (f.path.includes('\\')) bad(`path 非法（禁反斜杠）: ${f.path}`);
    if (f.path.startsWith('/') || /^[A-Za-z]:/.test(f.path)) bad(`path 非法（禁绝对路径）: ${f.path}`);
    for (const seg of f.path.split('/')) if (seg === '' || seg === '.' || seg === '..') bad(`path 非法（空/. / .. 段）: ${f.path}`);
    // 每一段和上传文件名同一条规则（upload-file-name.ts）：控制字符、DEL、方向控制符都拒；路径原样回显会被方向控制符倒着显示，所以转义后再写
    for (const seg of f.path.split('/')) if (!uploadNameOk(seg)) bad(`path 非法（含控制字符或方向控制符）: ${JSON.stringify(f.path).replace(/[^\x20-\x7e]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))}`);
    if (SKILL_PKG_RESERVED.has(f.path)) bad(`path ${f.path} 是技能包保留名（市场打包时生成）`);
  }
  // #94 S0③（K6）：同名重复路径拒收（同 path 两义——内容静默覆盖防）
  {
    const seen = new Set<string>();
    for (const f of files) {
      if (seen.has(f.path)) bad(`path 重复: ${f.path}（同名两义拒收）`);
      seen.add(f.path);
    }
  }
  const changelog = String(changelogIn ?? '').slice(0, 2000);
  const reviewedBy = String(reviewedByIn ?? '').trim();
  const S = svc<SkillService>('skill');
  // 指纹与落盘都按字节：utf8 文本与等价 base64 得同一 digest
  let blobs: { path: string; content: Buffer }[];
  if (opts.refsOnly) {
    const missing = (files as any[]).filter((f) => !existsSync(join(SKILL_STAGE_DIR, f.sha256))).map((f) => f.path);
    if (missing.length) bad(`这些文件还没经 skill_file_put 上传（或暂存已过 24h）：${missing.slice(0, 20).join(', ')}${missing.length > 20 ? ` 等 ${missing.length} 个` : ''}`);
    blobs = (files as any[]).map((f) => ({ path: String(f.path), content: readFileSync(join(SKILL_STAGE_DIR, f.sha256)) }));
  } else blobs = (files as any[]).map((f) => ({ path: String(f.path), content: Buffer.from(String(f.content), f.encoding === 'base64' ? 'base64' : 'utf8') }));
  const t = SkillService.filesDigest(blobs);
  let row = S.skillBySlug(slug);
  // #94 S0⑥（K9）：digest 按 skill 域查重（不同技能同内容各自可发布——全局唯一是误拒）
  const existed = row ? S.versionByDigest(t.digest, row.id) : undefined; // #94 S0⑥：仅同技能域查重（新技能无域可撞）
  if (existed) throw new HttpError(409, `内容 digest 已存在（skill_version #${existed.id}）——不可变锚拒重复发布`);
  const nextVer = row ? (S.versionsMax(row.id)?.v ?? 0) + 1 : 1;
  // #178 S14：发布吸收 SKILL.md frontmatter（name/description/argument-hint）——导入器同构
  let fmName = '';
  let fmDesc = '';
  let fmHint = '';
  {
    const sk = blobs.find((f) => /(^|\/)SKILL\.md$/i.test(f.path));
    if (sk) {
      const txt = sk.content.toString('utf8').replace(/\r\n?/g, '\n');
      if (txt.startsWith('---')) {
        const end = txt.indexOf('\n---', 3);
        if (end > 0) {
          for (const ln of txt.slice(4, end).split('\n')) {
            const m = /^([\w-]+):\s*(.*)$/.exec(ln);
            if (!m) continue;
            const k = m[1].toLowerCase();
            const v = m[2].replace(/^["']|["']$/g, '').trim();
            if (k === 'name') fmName = v;
            else if (k === 'description') fmDesc = v;
            else if (k === 'argument-hint') fmHint = v;
          }
        }
      }
    }
  }

  if (!row) {
    // #94 S0②（K4）：首版不再强制 reviewed_by（人审门取消——发布/导入同权）
    S.upsertSkill({ slug, name: fmName || (slug.split(':').pop() ?? slug), layer: 5, layerName: 'AI 原生运营', description: fmDesc, argumentHint: fmHint, source: 'publish' }); // #178 S14
    row = S.skillBySlug(slug);
  } else if (fmDesc || fmHint || fmName) {
    S.upsertSkill({ slug, name: fmName || row.name, layer: row.layer, layerName: row.layer_name, description: fmDesc || row.description, argumentHint: fmHint || row.argument_hint, source: 'publish' }); // #178 S14：已存技能同步吸收
  }
  // 快照落盘：先写同级临时目录，写完整体改名成 v{N}——写到一半崩溃不留半个版本；
  // v{N} 已在而库里没有这一版（旧回滚失败、崩溃留下的孤儿）就先挪进 .orphans/，绝不和旧内容混写（混进去的文件不在 tree_digest 里，安装会因指纹不符被拒）
  const snapDir = join(dataDir, skillSnapRel(slug, nextVer)); // #183：磁盘与 DB 同一函数（slug 唯一形）
  const tmpDir = `${snapDir}.tmp-${randomBytes(6).toString('hex')}`;
  try {
    for (const f of blobs) {
      const abs = join(tmpDir, f.path);
      mkdirSync(dirname(abs), { recursive: true }); // #94 S0②：子目录路径建父目录（docs/a.md 不再 500）
      writeFileSync(abs, f.content);
    }
    mkdirSync(tmpDir, { recursive: true }); // 空文件树也有目录（上面已校验非空，这里只兜底）
    if (existsSync(snapDir)) {
      const orphan = join(dirname(snapDir), '.orphans', `v${nextVer}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
      mkdirSync(dirname(orphan), { recursive: true });
      renameSync(snapDir, orphan);
      console.warn(`[skill-publish] ${slug} v${nextVer}: 快照目录已存在但库里无此版本（孤儿），已挪到 ${relative(dataDir, orphan).split('\\').join('/')}`);
    }
    renameSync(tmpDir, snapDir);
  } catch (e) { rmSync(tmpDir, { recursive: true, force: true }); throw e; }
  try {
    S.versionInsert({ skillId: row.id, version: nextVer, changelog, treeDigest: t.digest, fileCount: t.fileCount, totalBytes: t.totalBytes, snapshotPath: `skill-snapshots/${encodeURIComponent(slug)}/v${nextVer}`, reviewedBy }); // S4：存 dataDir 相对形
  } catch (e) { rmSync(snapDir, { recursive: true, force: true }); throw e; } // 版本行没落下就不留目录（否则又是孤儿）
  S.setActive(row.id, null); // 发布新版即恢复跟随最新（回滚指针清掉）
  // Skill shadow remains non-blocking; its per-version outcome is durable/retryable like app publishing.
  // LayerFS 契约 v1 只收文本：含二进制的版本不推影子，记 skipped（与 migrate-layerfs 的留档不迁同义）
  const binary = blobs.find((f) => !isUtf8Bytes(f.content));
  if (binary) markSkillVersionShadowSkipped(`含非 UTF-8（二进制）文件 ${binary.path}：LayerFS 契约只收文本，不推影子`, row.id, nextVer);
  else void layerfsPublish(LAYERFS_SKILLS_PROJECT, blobs.map((f) => ({ path: f.path, content: f.content.toString('utf8') })), `[skill-publish] ${slug} v${nextVer}`, `skill/${slug}`).then((out) => {
    try { recordLayerFsSkillShadowOutcome(db, Number(row.id), nextVer, out); }
    catch (e) { console.warn(`[S2-shadow] outcome persistence failed: ${slug} v${nextVer}: ${String((e as Error).message).slice(0,100)}`); }
  }).catch((e) => {
    console.warn(`[S2-shadow] publish promise failed: ${slug} v${nextVer}: ${String((e as Error).message).slice(0,100)}`);
    try { recordLayerFsSkillShadowOutcome(db, Number(row.id), nextVer, null); }
    catch (persistErr) { console.warn(`[S2-shadow] failure status persistence failed: ${String((persistErr as Error).message).slice(0,100)}`); }
  });
  return { ok: true, slug, version: nextVer, tree_digest: t.digest, file_count: t.fileCount, total_bytes: t.totalBytes, snapshot_path: `skill-snapshots/${encodeURIComponent(slug)}/v${nextVer}` }; // #94 S0⑤：不暴露 DATA_DIR 绝对路径
}

// ---------- #94 S4 D4：技能内容月度整库重建（layerfs#411 不能退役分支——定期重建清除已删技能残留） ----------
async function rebuildWmSkills(trigger: string): Promise<{ ok: boolean; deleted_project: boolean; republished: number; cleared_stale: number }> {
  const { base, token } = layerfsServiceBase();
  if (!base) throw new HttpError(502, 'layerfs 服务未配置——重建不可用');
  // ① 整库删（服务删项目·卷·备份——已删技能分支随之灭）
  let deleted = false;
  try {
    const r = await fetch(base.replace(/(?<!\/)\/+$/, '') + '/v1/projects/' + LAYERFS_SKILLS_PROJECT, { method: 'DELETE', headers: token ? { Authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(15000) });
    deleted = r.ok;
  } catch { deleted = false; }
  // ② 活技能当前版本重发布（旧 commit_id 清——重建后历史 commit 失效；回滚过的技能分支头即回滚到的版本）
  let republished = 0; let cleared = 0;
  const S = svc<SkillService>('skill');
  for (const sk of S.skillsAll() as any[]) {
    const vs = S.versionsBySkill(sk.id) as any[];
    const latest = SkillService.currentOf(sk, vs);
    if (!latest?.snapshot_path || !existsSync(resolveSnap(latest.snapshot_path))) continue;
    S.versionsShadowCleared(sk.id); cleared++; // commit_id 清掉，状态回到 pending（skipped 的不动）
    const raw: { path: string; bytes: Buffer }[] = [];
    try { (function walk(d: string, rel = '') { for (const e of readdirSync(d, { withFileTypes: true })) { const fp = join(d, e.name); if (e.isDirectory()) walk(fp, rel + e.name + '/'); else raw.push({ path: rel + e.name, bytes: readFileSync(fp) }); } })(resolveSnap(latest.snapshot_path)); } catch { continue; }
    if (raw.some((f) => !isUtf8Bytes(f.bytes))) continue; // 含二进制：LayerFS 只收文本，不迁
    const files = raw.map((f) => ({ path: f.path, content: f.bytes.toString('utf8') }));
    if (files.length === 0 || files.some((f) => f.content === '')) continue; // 异常快照不迁
    const out = await layerfsPublish(LAYERFS_SKILLS_PROJECT, files, `[rebuild] ${sk.slug} v${latest.version}`, `skill/${sk.slug}`);
    if (out) { S.versionMigrated(out.commit_id, latest.id); republished++; }
  }
  markWmSkillsRebuilt();
  console.log(`[S4-rebuild] ${trigger}: deleted=${deleted} republished=${republished} cleared=${cleared}`);
  return { ok: true, deleted_project: deleted, republished, cleared_stale: cleared };
}
// 月度调度：启动+每 24h 查——距上次重建 ≥30 天即自动触发
void (async function scheduleMonthlyRebuild() {
  const check = async () => {
    try {
      const lastRaw = settingValue('last_wm_skills_rebuild');
      const last = lastRaw ? Date.parse(lastRaw.replace(' ', 'T') + 'Z') : 0;
      if (Date.now() - last >= 30 * 24 * 3600 * 1000) await rebuildWmSkills('monthly-auto');
    } catch { /* 调度失败不阻运行 */ }
  };
  setTimeout(check, 60_000).unref?.();
  setInterval(check, 24 * 3600 * 1000).unref?.();
})();


/** 严格 base64（标准字母表、长度 4 的倍数、末尾至多两个 =）；Buffer.from 会静默跳过非法字符，不能拿它当校验 */
function isStrictBase64(s: string): boolean {
  return s.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(s);
}
/** 字节能无损按 UTF-8 往返 = 文本文件 */
function isUtf8Bytes(b: Buffer): boolean {
  return Buffer.from(b.toString('utf8'), 'utf8').equals(b);
}
/** #94 S3：最小 ustar 打包（薄分发导出——D5·无外部依赖） */
function ustarTar(files: { path: string; content: string | Buffer }[], opts: { prefix?: string; mtime?: number } = {}): Buffer {
  const chunks: Buffer[] = [];
  const header = (name: string, size: number, type: string) => {
    const h = Buffer.alloc(512, 0);
    // 名字超过 100 字节时拆进 ustar 的 prefix 字段（≤155 字节，在 / 处断开），不再静默截断
    let nm = name, pre = '';
    if (Buffer.byteLength(nm) > 100) {
      const cut = [...nm.matchAll(/\//g)].map((m) => m.index!).reverse().find((i) => Buffer.byteLength(nm.slice(0, i)) <= 155 && Buffer.byteLength(nm.slice(i + 1)) <= 100);
      if (cut === undefined) throw new HttpError(422, `路径过长，tar 装不下: ${name}`);
      pre = nm.slice(0, cut); nm = nm.slice(cut + 1);
    }
    h.write(nm, 0, 'utf8');
    if (pre) h.write(pre, 345, 'utf8');
    h.write('0000644\0', 100); h.write('0000000\0', 108); h.write('0000000\0', 116);
    h.write(size.toString(8).padStart(11, '0') + '\0', 124);
    h.write(Math.floor(opts.mtime ?? Date.now() / 1000).toString(8).padStart(11, '0') + '\0', 136); // 技能包传版本发布时刻：同一版本每次打出逐字节相同的包
    h.write(' '.repeat(8), 148);
    h.write(type, 156);
    h.write('ustar\0', 257); h.write('00', 263);
    let sum = 0; for (const b of h) sum += b;
    h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    return h;
  };
  for (const f of files) {
    const body = typeof f.content === 'string' ? Buffer.from(f.content, 'utf8') : f.content;
    chunks.push(header((opts.prefix ?? '') + f.path, body.length, '0')); // #132 P1④：包内 <slug>/ 顶层
    chunks.push(body, Buffer.alloc((512 - (body.length % 512)) % 512, 0));
  }
  chunks.push(Buffer.alloc(1024, 0));
  return Buffer.concat(chunks);
}


registerSkillRoutes(http, { adminGuard, adminRead: (req) => settingsAdminRead(req), wrap, bad, resolveSnap, skillPublishCore, skillTicketKey, skillVersionDir, skillPackage, skillRead, skillPkgDir, SKILL_DL_MAX, executeSkillRollback, executeSkillDelete, layerfsPublish, LAYERFS_SKILLS_PROJECT, layerfsServiceBase, rebuildWmSkills, ustarTar });
// 技能影子的定时补推（导入器写的版本、推失败的、重建漏掉的）：挂在根上下文上，卸载时一起停
startSkillShadowCatchUp({ layerfsPublish, layerfsServiceBase, LAYERFS_SKILLS_PROJECT, resolveSnap });

// ---------- #437③ 进行中的 run 升级到当前 SOP 版本（预检 + 人确认 + 审计） ----------
/** 每步的 data-field 名（含没有规则的字段），用来列出升级后新增、失效的字段 */
function sopStepFields(manifest: SopManifest): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const s of manifest.steps) {
    const set = new Set<string>();
    for (const m of String(s.body ?? '').matchAll(/data-field\s*=\s*["']([^"']+)["']/g)) set.add(m[1]);
    out.set(s.key, set);
  }
  return out;
}
function sopVersionManifest(slug: string, version: number): SopManifest | null {
  const p = join(appsRoot, slug, `v${version}`, 'sop.yaml');
  return existsSync(p) ? parseSopManifest(readFileSync(p, 'utf8')) : null;
}
/** 预检：run 现有数据分别按旧版、当前版规则核一遍，并列出字段增减与升级后无处安放的数据（数据保留，不删） */
async function sopRunUpgradePlan(id: number) {
  const row = sopRunRow(id);
  if (row.sop_slug === 'task-center') throw new HttpError(400, '任务中心记录不走 SOP 版本');
  if (row.status !== 'running') throw new HttpError(409, `run ${id} 已 ${row.status}，只能升级进行中的记录`);
  const active = readActiveManifest(row.sop_slug);
  if (!active) throw new HttpError(404, `SOP ${row.sop_slug} 当前版本不可读`);
  const { data } = await runLiveData(row, true); // 升级会换版本号，旧热态之后对不上校验点，读不到时必须等
  const oldM = sopVersionManifest(row.sop_slug, row.sop_version);
  const newM = active.manifest;
  const oldF = oldM ? sopStepFields(oldM) : new Map<string, Set<string>>();
  const newF = sopStepFields(newM);
  const list = (a: Map<string, Set<string>>, b: Map<string, Set<string>>) => [...a].flatMap(([step, fs]) => [...fs].filter((f) => !b.get(step)?.has(f)).map((f) => `${step}.${f}`));
  const orphan = Object.entries(data).flatMap(([step, v]) => !newF.has(step) ? [step] : v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v as Record<string, unknown>).filter((f) => !newF.get(step)!.has(f)).map((f) => `${step}.${f}`) : []);
  return {
    row, data, target: active.app.active_version,
    preflight: {
      run_id: id, sop_slug: row.sop_slug, from_version: row.sop_version, to_version: active.app.active_version,
      up_to_date: row.sop_version === active.app.active_version,
      old_rules_readable: !!oldM,
      violations_now: oldM ? checkRunData(extractFieldRules(oldM), data) : null,
      violations_after: checkRunData(extractFieldRules(newM), data),
      fields_added: list(newF, oldF), fields_removed: list(oldF, newF), data_without_field: orphan,
      history: svc<SopService>('sop').runUpgradeAuditList(id),
    },
  };
}
registerSopRunLifecycleRoutes(http, { wrap, adminHeaderOk, runReadCapHeader, sopRunGetCore, sopRunGetMeta, sopRunStepSaveCore, sopRunFinishCore, sopRunVoidCore, sopRunAcceptDetail, markAdmin, sopRunUpgradePlan, bad, runCheckpoints, adminActor, writeMode: SOP_RUN_WRITE });

// ---------- 自产台静态托管：GET /apps/:slug/* → DATA_DIR/apps/<slug>/v<active>/* ----------
function serveApp(req: express.Request, res: express.Response) {
  // #170 P11 sandbox：自产台与市场同源——CSP sandbox（不助 allow-same-origin）=不透明源，摸不到市场 API/存储
  try { res.setHeader('content-security-policy', 'sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads'); } catch { /* 已发头 */ }
  const m = /^\/apps\/([a-z0-9][a-z0-9-]*)\/?(.*)$/.exec(req.path ?? '');
  if (!m) return res.status(404).json({ error: 'not found' });
  let rest = '';
  try {
    rest = decodeURIComponent(m[2] || '');
  } catch {
    return res.status(400).json({ error: '路径编码非法' });
  }
  const a = svc<AppService>('app').bySlug(m[1]) as unknown as AppRow | undefined;
  if (!a) return res.status(404).json({ error: `app not found: ${m[1]}` });
  // S2 预览槽（采购席反馈 P2）：?version=N 服务历史版本（版本链已有，预览成本极低）——
  // 发布前对照/回滚核查用；非数字或不存在的版本回落活跃版。
  let ver = a.active_version;
  const qv = String(req.query.version ?? '');
  if (qv !== '' && /^\d+$/.test(qv)) {
    const hit = svc<AppService>('app').versionExists(a.id, Number(qv)) as { version: number } | undefined;
    if (hit) ver = hit.version;
  }
  const root = join(appsRoot, m[1], `v${ver}`);
  let rel = posix.normalize(rest || 'index.html');
  if (rel === '.' || rel.startsWith('/') || rel.startsWith('..')) return res.status(400).json({ error: '路径非法' });
  if (rel.endsWith('/')) rel += 'index.html';
  const abs = join(root, rel);
  if (!isInsideRoot(root, abs)) return res.status(400).json({ error: '路径非法' });
  // SOP 的流程图只走定义接口，预览槽也遵循相同的读取约定。
  if (a.kind === 'sop' && relative(root, abs).toLowerCase() === PROCESS_FILE) return res.status(404).json({ error: 'not found' });
  res.setHeader('X-App-Version', `v${ver}`);
  if (!existsSync(abs)) {
    // #94 P2（L6）：冷版本回读——物化已 prune·版本链在——经 layerfs 服务取该版 Commit 文件集
    void (async () => {
      try {
        const a2 = svc<AppService>('app').bySlug(m[1]) as unknown as AppRow | undefined;
        const vrow = a2 ? (svc<AppService>('app').versions(a2.id) as any[]).find((x) => x.version === ver) : undefined;
        if (!vrow?.commit_id) {
          if (!posix.extname(rel) && existsSync(join(root, 'index.html'))) return res.sendFile(join(root, 'index.html'));
          return res.status(404).json({ error: `file not found (cold, no commit): ${rel}` });
        }
        const { base, token } = layerfsServiceBase();
        if (!base) return res.status(502).json({ error: '冷版本需 layerfs 服务（未配置）' });
        const fr = await fetch(base.replace(/(?<!\/)\/+$/, '') + '/v1/projects/' + encodeURIComponent(layerfsProjectName(m[1])) + '/branches/release/commits/' + encodeURIComponent(vrow.commit_id) + '/files', { headers: token ? { Authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(10000) });
        if (!fr.ok) return res.status(502).json({ error: `冷回读服务 HTTP ${fr.status}` });
        const fj = await fr.json() as { files: { path: string; content: string }[] };
        const hitFile = fj.files.find((f) => f.path === rel) ?? (!posix.extname(rel) ? fj.files.find((f) => f.path === 'index.html') : undefined);
        if (!hitFile) return res.status(404).json({ error: `file not found in commit: ${rel}` });
        res.setHeader('Content-Length', String(Buffer.byteLength(hitFile.content, 'utf8')));
        return res.end(hitFile.content);
      } catch (e) {
        return res.status(502).json({ error: `冷回读失败: ${String((e as Error).message).slice(0, 80)}` });
      }
    })();
    return; // 异步冷回读接管
  }
  // #198（裁 A）：自产台 HTML 注入按台令牌——sandbox 页面凭它调本台 data/files（P11 回归修复）
  if (/\.html?$/i.test(rel)) {
    let raw: string;
    try { raw = readFileSync(abs, 'utf8'); } catch { return res.sendFile(abs); /* 读取失败回落原样 */ }
    // 8f-2：认得出看页面的是启用的人，就给一张只能在这个台的提交上记下他的票据（只有当前上架的版本出票）。
    // 出票抛错页面照常、不带票据；别的出错回到原样页面并计数（app-html.ts）
    void serveAppHtml(req, res, { raw, abs, slug: m[1], current: ver === a.active_version }, {
      person: async (r) => (await requestPerson(r)).principal,
      appToken: wmAppToken,
      workbenchId: (slug) => String(wmWorkbenchIdFor(`/apps/${slug}/`)),
      issueTicket: issueSubmitterTicket,
      rewrite: (r, html) => loginGate.rewriteAppHtml(r, html),
      countFallback: () => countSubmitterTicket('page_fallback'),
    });
    return;
  }
  res.sendFile(abs);
}
registerAppsStaticRoutes(http, { serveApp });
// #321 设计 token 的固定路径（自产台 <link> 引入）：/design/tokens@<主版本>.css 推荐（主版本内名字稳定、值可变，按需重新验证），
// /design/tokens@<完整版本>.css 精确钉版本（内容不变，可长缓存）；其他版本 404，不猜
registerDesignTokenRoutes(http);
// OA 共享切换器与应用中心的 6 条同源只读代理（属主 2026-12-21；没设 OA_APPS_REGISTRY_URL 时样式脚本回注释、其余 503）
registerOaSwitcherRoutes(http);

function summaryPayload() {
  const rows = listWorkbenches();
  const up = rows.filter((w) => w.enabled && w.last_status === 'up');
  const latencies = up.map((w) => w.last_latency_ms ?? 0).filter((n) => n > 0);
  const byCategory = new Map<string, { total: number; up: number }>();
  for (const w of rows) {
    const c = w.category || '未分类';
    const e = byCategory.get(c) ?? { total: 0, up: 0 };
    e.total += 1;
    if (w.enabled && w.last_status === 'up') e.up += 1;
    byCategory.set(c, e);
  }
  return {
    total: rows.length,
    enabled: rows.filter((w) => w.enabled).length,
    up: up.length,
    down: rows.filter((w) => w.enabled && w.last_status === 'down').length,
    unknown: rows.filter((w) => w.enabled && w.last_status === 'unknown').length,
    avg_latency_ms: latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : null,
    categories: Object.fromEntries([...byCategory].map(([k, v]) => [k, v])),
  };
}

registerSummaryRoutes(http, { summaryPayload });

// ---------- 类型管理 ----------
registerTypeRoutes(http);

// ---------- 设置 / 导入导出 ----------
// ---------- 管理员口令手动设置（本机引导：首次无口令时允许从 loopback 设置） ----------
/** 首次设口令（库里还没有口令）：本机直连（CLI 或本机同源页面），或站内管理员（持 owner 授予）；改/清口令：带当前口令或站内管理员 */
registerAdminTokenRoutes(http, { adminTokenCheck, adminReqs, dbAdminTokenSet, dbAdminTokenOk, hashAdminToken, browserSameSite, devOriginOk });

// 设置的出口分两级（settings-view.ts）：管理员看全部、凭据类的值只说有没有；别人只看白名单。导出用管理员那一级。
// 内部读取走 getSettings()/mcpUpstreams() 直读 DB，不受影响。管理员口令哈希出口一律剔除（评审 #27）。

// 启动自检（设置的出口）：拿真实的设置跑一遍两级出口，凭据类的值漏进任何一级就拒绝启动。只记键名，不记值
{
  const leaked = settingsViewsLeak(getSettings());
  console.log(JSON.stringify({ source: 'self-check', id: 'settings.no-secret-values', verdict: leaked.length ? 'fail' : 'pass', ...(leaked.length ? { keys: leaked } : {}), at: new Date().toISOString() }));
  if (leaked.length) { console.error(`[settings] 拒绝启动：设置的出口会带出凭据类的值（${leaked.join('、')}）`); process.exit(1); }
}
// 设置读的分级：管理员（口令或管理员登录，同源）与本机命令行看全部（凭据类的值只说有没有），别人只看巡检参数和开关。设置读与导出共用
const settingsAdminRead = async (req: express.Request): Promise<boolean> => { if (!browserMarked(req) && rawLoopback(req)) return true; await markAdmin(req); return adminHeaderOk(req); };
registerSettingsRoutes(http, { armPatrol, adminRead: settingsAdminRead }); // 本机命令行也看全部（写设置它本来就能过写请求总门）

registerExportImportRoutes(http, { listWorkbenches, maskForApi, URL_POLICY, admitOrDeny, restSubject, markAdmin: markAdmin, adminGuard, settingsAdminRead,
  pruneGrantsOfReplacedBenches: (wids) => pruneGrantsOfDeletedBenches(wids, 'system:import-replace', `整库导入替换删掉了 ${wids.size} 张台，剔除指向它们的按台授权`) });

// ---------- 凭据库（融合 dsh-vault）：读写全部过 vaultGuard ----------
// 与 adminGuard 同口径，只多认一种浏览器形态：同源 GET 不带 Origin（只有 Sec-Fetch-Site: same-origin），
// adminGuard 按「无 Origin 即非本面」会拒掉控制面页面自己的读请求；凭据读必须和写一样严，所以读也要口令。
function vaultGuard(req: express.Request, res: express.Response): boolean {
  if (browserMarked(req) && !req.headers.origin && req.headers['sec-fetch-site'] === 'same-origin') {
    if (isAdmin(req)) return true;
    res.status(403).json({ error: '需要有效的 X-Admin-Token 或站内管理员登录（凭据库读写都要管理员）' });
    return false;
  }
  return adminGuard(req, res);
}
mountVault(http, vaultGuard, (req) => VAULT_ON_MAIN || surfaceOf(req) === 'control' || onVaultHost(req), VAULT_HOST); // 服务端持有主密码时只在控制面或凭据库专用域名开放（两者都不承载 /go/、/sop/、/apps/）；属主显式接受同源风险时主域名也开放
registerWorkbenchVarsRoutes(http, workbenchVars.handle); // #336 /api/workbenches/:id/vars（路由在 routes/workbench-vars.ts）

// 存活 / 就绪分开：/api/health 是存活（只看本进程，不发外部请求）；/api/health/ready 是就绪（含 LayerFS）。
// 两者都是公开端点，LayerFS 探测结果缓存 10 秒、同一时刻只发一次，匿名请求打不穿到 LayerFS。
const LAYERFS_PROBE_TTL_MS = 10_000;
let layerfsProbe: { at: number; status: 'healthy' | 'unhealthy' | 'unreachable' } | null = null;
/** 上次 LayerFS 探测的缓存结果（还没探过是 null）。/api/health 只读这个、不触发探测；这个值会在就绪探测时更新，所以按调用取，不按值传 */
function layerfsProbeCached(): typeof layerfsProbe { return layerfsProbe; }
let layerfsProbing: Promise<'healthy' | 'unhealthy' | 'unreachable'> | null = null;
function layerfsReadiness(): Promise<'healthy' | 'unhealthy' | 'unreachable'> {
  if (layerfsProbe && Date.now() - layerfsProbe.at < LAYERFS_PROBE_TTL_MS) return Promise.resolve(layerfsProbe.status);
  layerfsProbing ??= (async () => {
    let status: 'healthy' | 'unhealthy' | 'unreachable';
    try {
      const { base } = layerfsServiceBase();
      const r = await fetch(base.replace(/(?<!\/)\/+$/, '') + '/healthz', { signal: AbortSignal.timeout(2500) });
      status = r.ok ? 'healthy' : 'unhealthy';
    } catch { status = 'unreachable'; }
    layerfsProbe = { at: Date.now(), status };
    return status;
  })().finally(() => { layerfsProbing = null; });
  return layerfsProbing;
}
const buildInfo = readBuildInfo();
function healthBase(req?: express.Request): Record<string, unknown> {
  // 事项回填的状态只报告（没跑、在跑到第几批、已完成），不因为它没跑完而报不就绪。
  // 匿名只给 state；批数、游标、核过的事件数会透露事件量，只给带管理口令的请求
  let backfill: unknown = null;
  try {
    const b = svc<WorkItemService>('workItems').backfillStatus();
    backfill = req && adminTokenCheck(req.headers['x-admin-token'] as string | undefined) ? b : { state: b.state };
  } catch { /* 事项服务没装上 */ }
  // 持有管理层授予的主体个数（只给管理口令，只给个数）：0 时团队没有负责人的事项没人能代办放行（存量差异清单 L21）
  let workItems: Record<string, unknown> | null = null;
  if (req && adminTokenCheck(req.headers['x-admin-token'] as string | undefined)) {
    try { workItems = { management_grant_holders: managementGrantHolders() }; } catch { /* 授予服务没装上 */ }
  }
  // 对外断开时健康检查和就绪检查都带上 outbound（匿名只给开关，管理员再给计数）：免得把预发实例当成正常实例
  const outbound = outboundStatus(Boolean(req && adminTokenCheck(req.headers['x-admin-token'] as string | undefined)));
  return { ok: true, service: 'workbench-market-server', ...buildInfo, uptime_s: Math.round(process.uptime()), login_gate: loginGate.mode, ...(workItems ? { work_items: workItems } : {}), ...(outbound ? { outbound } : {}), self_probe: startupSecurity.snapshot(), work_items_backfill: backfill };
}
registerHealthRoutes(http, { healthBase, layerfsProbeCached, layerfsReadiness, A2A_DIRECT_SIG, A2A_DIRECT_SIG_BODY, adminRead: (req) => adminTokenCheck(req.headers['x-admin-token'] as string | undefined), currentBuild: (build) => existsSync(join(webDist, 'index.html')) && shellHtml().includes(`src="${build}"`) });
// 没有任何主体持有管理层授予：团队没有负责人时，等过目的事项没人能代办放行。只告警、不拒绝启动（存量差异清单 L21）
try {
  if (managementGrantHolders() === 0) console.warn('[work-items] 注意：当前没有任何主体持有管理层授予；团队没有负责人时，等过目的事项没人能代办放行。上线前确认至少一人有管理层授予');
} catch { /* 授予服务没装上 */ }
registerLoginGateRoutes(http, loginGate.routeDeps); // /login、/api/auth/login|logout|me（解析器之后、SPA 回落之前）
registerLoginFlowRoutes(http, { publicUrl: marketPublicUrl, trustedOrigins: () => [new URL(marketPublicUrl()).origin, ...marketAliasOrigins()], sessionLife: SESSION_LIFE });
registerLoginEventRoutes(http); // /login/<方式>/events：离职、停用的失效通知；每天一次对账 // /login/<方式>、/login/<方式>/callback：飞书等发市场会话的登录

// ---------- A2A 网络接入（GH #17 P1：签名卡片 + 人工绑定，只读暴露） ----------
// 卡片：canonical/签名与上游 card.ts（裁判钉 75a3ebd）逐字节一致；sessionTeams 只列
// published 且 ≥1 有效绑定的 SOP；不发布 teamMemberships（修订 3：绑定图不出门）。
registerAgentCardRoutes(http);

// 人工绑定 API（读写都要 ADMIN_TOKEN + Origin 空或同源——服务端校验跨源，CORS 白名单管不住执行）
// 管理员口令存储（主人要求「页面手动设置」）：settings.admin_token_sha256（不可逆），
// 优先级 env ADMIN_TOKEN > 库内值 > 无（未设一律 403）。DB 仅存 sha256，明文不落库。
function dbAdminTokenSet(): boolean {
  return !!svc<SettingService>('setting').has(ADMIN_TOKEN_KEY);
}
// 口令哈希（评审 #27）：新值一律**加盐**——`<salt32hex>$<sha256(salt+token)64hex>`。
// 旧值（无 `$`，单轮无盐 sha256）保持可验证，下次设置口令时自动升级为加盐格式。
function hashAdminToken(token: string, salt?: string): string {
  const s = salt ?? randomBytes(16).toString('hex');
  return `${s}$${createHash('sha256').update(s + token, 'utf8').digest('hex')}`;
}
function dbAdminTokenOk(provided: string | undefined): boolean {
  const row = svc<SettingService>('setting').get(ADMIN_TOKEN_KEY) as { value: string } | undefined;
  if (!row) return false;
  const stored = String(row.value);
  const got = stored.includes('$')
    ? hashAdminToken(String(provided ?? ''), stored.split('$')[0])
    : createHash('sha256').update(String(provided ?? ''), 'utf8').digest('hex'); // 兼容旧无盐格式
  const a = Buffer.from(got.split('$').pop() ?? '', 'hex');
  const b = Buffer.from(stored.split('$').pop() ?? '', 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}
/** 口令校验：env 优先（启动环境注入），否则库内 sha256 */
function adminTokenCheck(provided: string | undefined): boolean {
  return adminTokenFromEnv() ? adminTokenOk(provided) : dbAdminTokenOk(provided);
}

/**
 * 这个请求落到的路由算不算业务：默认算。只有报了动作、动作的域在系统域白名单（roles.ts 的 SYSTEM_DOMAINS）里的才不算——
 * 对不上路由的（扩展直接挂的、没报动作的）、域不认识的（扩展自己的域、清单外新长出来的）一律按业务（系统管理员不放行）
 */
function businessRoute(req: express.Request): boolean {
  const spec = http.actionFor(req);
  return !spec || !SYSTEM_DOMAINS.includes(domainOf(spec.action));
}
/** 管理员：有效口令，或本次请求已认定为站内管理员（见上方预判中间件） */
function isAdmin(req: express.Request): boolean {
  if (adminTokenCheck(req.headers['x-admin-token'])) return true;
  const marked = adminReqs.get(req);
  if (!marked) return false;
  // 系统管理员（只持 admin 授予）：只在系统域的路由上算管理员（属主 2026-11-16 定：系统管理员不看业务数据）；对不上路由、域不认识的都不算
  if (marked.startsWith('grant-system:')) return !businessRoute(req);
  return true;
}

/** 浏览器来源门：带 Sec-Fetch-Site 的必须是同源（会话 cookie 是环境凭据，防跨站借用） */
function browserSameSite(req: express.Request): boolean {
  const site = req.headers['sec-fetch-site'];
  return site === undefined || site === 'same-origin' || site === 'none' || devOriginOk(req);
}

/** P0：静默管理员判定（不写响应——供上传面与 token 二选一逻辑用） */
function adminHeaderOk(req: express.Request): boolean {
  if (!isAdmin(req) || !browserSameSite(req)) return false;
  const origin = req.headers.origin;
  if (origin) { try { if (new URL(String(origin)).host !== String(req.headers.host ?? '')) return false; } catch { return false; } }
  return true;
}

function adminGuard(req: express.Request, res: express.Response): boolean {
  if (!isAdmin(req)) {
    res.status(403).json({ error: '需要有效的 X-Admin-Token 或站内管理员登录（口令缺失或无效一律拒绝；网页上点侧栏底部自己的名字，可以输入管理员口令）' }); // 属主报障文案修正：不再把「未带/无效」说成「未设置」
    return false;
  }
  if (!browserSameSite(req)) {
    res.status(403).json({ error: '跨源写操作被拒绝' });
    return false;
  }
  const origin = req.headers.origin;
  if (origin && !devOriginOk(req)) {
    try {
      const oh = new URL(String(origin)).host;
      if (oh !== String(req.headers.host ?? '')) {
        res.status(403).json({ error: '跨源写操作被拒绝' });
        return false;
      }
    } catch {
      res.status(403).json({ error: 'Origin 非法' });
      return false;
    }
  }
  return true;
}

/** web dev（vite 5173 经代理转 /api）：Origin 是白名单里的本机 dev 源、且本机直连时，视同控制面。
 *  **默认关闭**，只在显式开启时生效：启动参数 `--dev-origin`（`pnpm dev` 已带）或环境变量 `WM_DEV_ORIGIN=1`；
 *  生产 `pnpm start` / 容器不带，5173 来源的管理写一律 403（评审席 #294 ee13ad9：曾在 production 下 201）。 */
const DEV_ORIGIN_ENABLED = process.argv.includes('--dev-origin') || process.env.WM_DEV_ORIGIN === '1';
if (DEV_ORIGIN_ENABLED) console.warn('[surfaces] 已开启 web dev 来源例外（--dev-origin / WM_DEV_ORIGIN=1）：本机 vite 5173 页面可凭口令做管理写；生产不要开');
function devOriginOk(req: express.Request): boolean {
  return DEV_ORIGIN_ENABLED && CORS_ALLOW.has(String(req.headers.origin ?? '')) && rawLoopback(req);
}

// #159 M3 B2（决策 #010）：任务中心——同源门（C1/C9/C10 三态）+ 状态迁移（恰一条事件）+ 8 端点
/** 同源门：Origin 存在时必须与 Host 同源（跨站 → 403）；无 Origin（curl/同源）放行给 adminGuard 判口令 */
function sameOriginGuard(req: express.Request, res: express.Response): boolean {
  const origin = String(req.headers.origin ?? '');
  if (!origin) return true;
  const host = String(req.headers.host ?? '');
  try { return new URL(origin).host === host; } catch { return false; }
}

// ---- 任务中心 8 端点（读开放·写删人审·C13 元台只能人工面） ----
registerWorkbenchEventRoutes(http, { admin: adminGuard });
registerTaskReadRoutes(http, { wrap, adminHeaderOk, runReadCapHeader });
registerSopRunAccessRoutes(http, { adminGuard, sopRunRow, bad });
registerTaskControlRoutes(http, { readActiveManifest, sameOriginGuard, adminGuard });




// ---------- 统一绑定面（联合评审①裁定 C · 2026-10-26）：表层统一+语义分离 ----------
// 一张 bindings 表：direction(admits=入站准入|notify=出站推送|both=显式双授永非默认)。
// 授权独立铁律：admits 消费点只认 admits|both；notify 消费点只认 notify|both——授一边不隐含另一边。
// 跨型 CHECK（DDL）：app 行 remote_api_key 恒空、mode 恒 read（sop 专属语义不漂移）。
// S3 豁免面可观测（评审席裁下批）：GET /api/remote-allow/diff——安全清单变更管理面可查

registerRemoteAllowRoutes(http, { adminGuard, lastAllowDiff });

registerSopSpaceRoutes(http, { getApp, adminHeaderOk, bad, appsRoot, sopMapRoot, parseSopManifest });

registerBindingRoutes(http, { adminGuard, getApp });
registerA2aPeerRoutes(http, { adminGuard, adminActor, adminTokenOk: (req) => adminTokenCheck(req.headers['x-admin-token'] as string | undefined) }); // 对端登记表：只给管理员
registerA2aOutboundRoutes(http, {
  adminGuard,
  state: () => {
    const card = buildAgentCard(a2aKeyPath());
    return {
      team: MARKET_TEAM,
      key: existsSync(a2aKeyPath()) ? 'present' : 'missing',
      card: { name: card.name, session: card.session, team: card.team, expiresAt: card.expiresAt, sessionTeams: (card as any).sessionTeams ?? [] },
      binding: svc<SopService>('sop').activeBindingCount(),
      // 决策卡入站：每种结局的计数（含各类拒收），只读；用来判断一次 401 是哪一步没过
      decision_card_inbound: decisionCardCounts(),
    };
  },
  send: (target, message, contextId) => a2aSendOutbound(a2aKeyPath(), target, message, contextId),
}); // A2A 出站：只给管理员，send 只发给已登记的正常对端

// （旧双面绑定 CRUD 已删——统一面 /api/bindings 承接，410 过渡件在上）

// /a2a/direct（P2）：准入开放——有效绑定 + 同 context 续 run + 上游幂等族 + 512KiB + DELIVERED 形状。
// 查无 SOP 仍 404 不泄露；无绑定/draft/mode 不足 → 200 TASK_STATE_FAILED -32000（对齐上游 admission 形状）。
// ADMIN_TOKEN 未设置时绑定面休眠（主人裁定：内网信任模型）——direct 对无绑定的 SOP 自然全拒。
registerSeatTokenRoutes(http, { audiences: () => [marketPublicUrl()], adminGuard, onIssuanceScope: APP_READ_SHADOW?.issuance }); // 阶段七：席位用节点签名换 1 小时的 MCP 令牌
registerA2aDirectRoutes(http, { A2A_DIRECT_SIG, A2A_FOLLOWUP_RATE, FETCH_STEP_REFUSALS, directSig, sopRunStartCore, runCheckpoints, sopRunRow, storedRunData, runLiveData, runStateRestore, runCacheCheckpoint });

// ---------- 统一门户：/go/:id/* 反向代理到对应工作台 ----------
// 所有注册工作台挂到 9800 同域路径下：一个端口号 + 同源（CORS 消失）+
// 代理剥掉 X-Frame-Options / CSP（禁嵌防线失效）→ 使用页/驾驶舱全量可嵌。
const wbById = (id: number): ReturnType<typeof rowToWorkbench> | null => {
  const row = svc<WorkbenchService>('workbench').byId(id) as unknown as WorkbenchRow | undefined;
  return row ? rowToWorkbench(row) : null;
};

import { MCP_RESULT_LIMITS, MCP_RESULT_READ_DEFAULT, MCP_RESULT_READ_MAX, auditReadOnce } from './mcp-result-limits.ts';
import { MCP_SCOPED_TOOLS, YGL_UPSTREAM_TOOLS, isYglReadTool, isYglTreesTool, yglTreesReadRoutes, yglTreesCallAllowed, parseGrant, parseScopedGrantSlug, resolveScopedGrantSlug, resolveScopedTarget, type YglUpstreamTool } from './mcp-scope.ts';
import { MCP_TOOLS, catalogSummary, type McpToolDef, type McpToolCategory } from './mcp-tools.ts';
import { evalCandidates, evalConfigured } from './eval.ts'; // #178 评估模型客户端

import { renderSopRunner as renderSopRunnerRaw } from './sop-runner.ts';
import { loadTokensCss } from './design-tokens-css.ts';
import { closeYglUpstreams, yglHomeProblem, yglUpstreamRpc } from './mcp-stdio-upstream.ts';
import { loadExtensions, extensionRoutesMode, assertExtensionNamespaces } from './extensions.ts';
import { authorizeRunRead, issueRunReadCap, runReadGrantCreate, runReadGrantRevoke, runReadCapRevokeAll } from './sop-read-auth.ts';
import { endpointStatsMiddleware, flushEndpointStats } from './endpoint-stats.ts';
import { flushDatasetReads } from './services/bench-dataset-reads.ts';
import { fetchMainFiles, normalizeSource, SourceError, SOURCE_BRANCH } from './github-source.ts';
import { checkRecord, parseContract, type DataContract } from './app-data-contract.ts';
import { parseSopProcess, PROCESS_FILE } from './sop-process.ts';
import { timeLimitSelfCheck } from './time-limit.ts';
import { sniff, type Sniff } from './file-sniff.ts';
import { checkRunData, extractFieldRules, fileListRows, type FieldRule } from './sop-field-rules.ts';

// ---------- MCP 生产通道（StreamableHTTP · stateless：AI 会话直连市场，零依赖手写 JSON-RPC） ----------
const MCP_PROTOCOL = '2025-03-26';
const MCP_KNOWN_PROTOCOLS = ['2024-11-05', '2025-03-26', '2025-06-18'];

async function callTool(name: string, args: any, subject = 'anonymous', origin = ''): Promise<unknown> {
  const metaSlug = String(args?.slug ?? '').trim().toLowerCase();
  if (metaSlug === 'task-center' && ['app_sync','app_activate','sop_publish','sop_deprecate'].includes(name)) throw new HttpError(403, 'task-center 元台仅人工面可修改');
  switch (name) {
    case 'design_standard':
      return designStandard(args ?? {});
    case 'skills_list': {
      const S = svc<SkillService>('skill');
      let rows = S.skillsAll() as any[];
      if (typeof args?.layer === 'number' && args.layer >= 1 && args.layer <= 5) rows = rows.filter((r) => r.layer === args.layer);
      if (typeof args?.q === 'string' && args.q) { const k = args.q.toLowerCase(); rows = rows.filter((r) => `${r.name} ${r.description}`.toLowerCase().includes(k)); }
      return rows.slice(0, 200).map((r) => {
      const led = (S.ledgerActive() as any[]).find((l: any) => l.skill_id === r.id && l.status === 'installed');
      return { slug: r.slug, short_name: skillShortName(r.slug), name: r.name, description: String(r.description ?? ''), layer: r.layer, layer_name: r.layer_name, family_parent: r.family_parent, legacy: r.legacy === 1, versions: (S.versionsBySkill(r.id) as any[]).length, active_version: SkillService.currentOf(r, S.versionsBySkill(r.id) as any[])?.version ?? null, is_installed: !!led, current_version: led ? (S.versionsBySkill(r.id) as any[]).find((v) => v.id === led.version_id)?.version ?? null : null }; // #132 P1⑤ MCP
    });
    }
    case 'skill_versions': {
      const S = svc<SkillService>('skill');
      const row = S.skillBySlug(String(args?.slug ?? ''));
      if (!row) return { error: `skill not found: ${args?.slug}` };
      // 快照路径是服务端的内部文件路径，只给管理员；MCP 会话是代理、不是管理员，一律不带（摘要 tree_digest 照给，核对完整性用）
      const vs = S.versionsBySkill(row.id) as any[];
      const activeV = SkillService.currentOf(row, vs)?.version ?? null;
      return vs.map((v) => { const { snapshot_path: _snap, ...rest } = v; return { ...rest, active: v.version === activeV }; });
    }
    // 技能传输面：一次只传一个文件，不收也不发压缩包
    case 'skill_file_put':
      // 不带 content：申请上传票（字节随后由 PUT /api/mcp-rest/uploads/<票> 收进暂存）
      if (args?.content === undefined) {
        const { size, sha256 } = ticketSizeSha(args, SKILL_FILE_MAX);
        const name = String(args?.name ?? '').trim().slice(0, 255) || sha256;
        return issueUploadTicket({ kind: 'skill_file', name, size, sha256 }, subject, origin);
      }
      return skillStagePut(args?.content, args?.encoding, args?.sha256);
    case 'skill_publish': {
      // 审计人恒为调用会话（不收 agent 自报的 reviewed_by）；快照路径只给管理员，MCP 会话的应答里不带（REST 发布要管理口令，照旧带）
      const { snapshot_path: _snap, ...published } = await skillPublishCore(args?.slug, args?.files, args?.changelog, subject, { refsOnly: true });
      return published;
    }
    case 'skill_download':
      return skillDownloadIssue(resolveMcpSkillSlug(args?.slug), args?.version, subject, origin);
    case 'skill_read':
      return skillRead(args?.slug, args?.path, args?.version);
    case 'skill_install_plan': {
      const S = svc<SkillService>('skill');
      const row = S.skillBySlug(String(args?.slug ?? ''));
      if (!row) return { error: `skill not found: ${args?.slug}` };
      const vs = S.versionsBySkill(row.id) as any[];
      if (vs.length === 0) return { error: `无版本：${args?.slug}` };
      const target = typeof args?.version === 'number' ? vs.find((v) => v.version === args.version) : SkillService.currentOf(row, vs); // 缺省当前版本
      if (!target) return { error: `版本不存在：v${args?.version}` };
      // 快照路径是服务端的内部文件路径，只给管理员；MCP 会话是代理、不是管理员，不带。安装提示指向导出包地址
      return {
        slug: row.slug, version: target.version, tree_digest: target.tree_digest,
        expected_sha256: target.tree_digest,
        install_hint: '薄分发（手工落盘）：从 export_url 取这一版的导出包（tar），解到目标技能目录；以 expected_sha256 钉装校验',
        export_url: `/api/skills/${encodeURIComponent(row.slug)}/export?version=${target.version}`, // #94 S3②：导出包面（薄分发）
      };
    }
    case 'skill_search': {
      // #178（评审席 design v2·S1-S14）：语义搜——预筛 30 → jev 打分（批≤15）→ P>0.7 严格·≤3·降序；不可用报错不降级
      const need = String(args?.need ?? '').trim();
      if (!need || need.length > 2000) throw new HttpError(400, 'need 必填且 ≤2000 字');
      const layerFilter = Number(args?.layer);
      const SS = svc<SkillService>('skill');
      const all = (layerFilter >= 1 && layerFilter <= 5 ? SS.skillsByLayer(layerFilter) : SS.skillsAll()) as any[];
      const alive = all.filter((s) => !(s.legacy === 1 && (SS.versionsBySkill(s.id) as any[]).length === 0));
      // 库是空的（或这一层没有）：不调评估模型，直说还没有导入技能——和「有技能但没有够格的」分开，免得新人以为是自己描述得不好
      if (alive.length === 0) return { need_digest: createHash('sha256').update(need, 'utf8').digest('hex').slice(0, 12), candidates_total: 0, top_n: Math.max(1, Math.floor(Number((args as any)?.top_n ?? 30)) || 30), items: [],
        note: layerFilter >= 1 && layerFilter <= 5 ? `这一层（layer ${layerFilter}）还没有技能；去掉 layer 再搜，或用 skills_list 看全部` : '这个实例还没有导入技能（技能库是空的），搜不到不是描述的问题；照 access_info 的目录直接用或申请工具（参数表用 access_info {tool: 工具名} 取）' };
      // 词：按非字母数字切开；连着写的中文再拆成两字一组（「怎么申请工具」→ 怎么、么申、申请、请工、工具），不然整句只算一个词
      const words = need.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2);
      const tokens = [...new Set(words.flatMap((w) => (/\p{Script=Han}/u.test(w) && w.length > 2 ? [...w].slice(0, -1).map((c, i) => c + [...w][i + 1]) : [w])))];
      const scored = alive.map((s) => {
        const hay = (String(s.name ?? '') + ' ' + skillShortName(String(s.slug ?? '')) + ' ' + String(s.description ?? '') + ' ' + String(s.argument_hint ?? '')).toLowerCase();
        let sc = 0;
        for (const t of tokens) { if (!t) continue; if (hay.includes(t)) sc += 1; if (String(s.name ?? '').toLowerCase().includes(t)) sc += 2; }
        return { s, sc };
      });
      scored.sort((a, b) => b.sc - a.sc);
      // 实例上没配评估模型：退回关键词匹配（标题、短名字、描述），注明不是置信度；配了模型但调不通照旧报错不降级（#178）
      if (!evalConfigured()) {
        const hits = scored.filter((x) => x.sc > 0).slice(0, 3).map(({ s, sc }) => {
          const vs = SS.versionsBySkill(s.id) as any[];
          const cur = SkillService.currentOf(s, vs)?.version ?? null;
          return { slug: s.slug, short_name: skillShortName(s.slug), name: s.name, layer: s.layer, description: String(s.description ?? ''), keyword_hits: sc, version: cur, install_plan: { slug: s.slug, version: cur } };
        });
        return { need_digest: createHash('sha256').update(need, 'utf8').digest('hex').slice(0, 12), candidates_total: scored.length, match: 'keyword', items: hits,
          note: hits.length
            ? '这个实例没有配置评估模型，这是关键词匹配（按标题、短名字、描述里出现的词，命中多的在前），不是置信度；拿不准时用 skill_read 读正文核对'
            : `这个实例没有配置评估模型，这是关键词匹配：库里 ${scored.length} 个技能都没命中这些词；换几个词再搜，或用 skills_list 看全部（每项带描述）` };
      }
      // #178 Q2 + S10 回归裁（监督席 direct-25d8fdcd）：**守属主 30 上限** 同时保留「不臆截」精神——
      // ≤30 全量不截断；>30 且可排序取前 30；词法全 0/全并列=无从排序 → 不砍（全量分批交模型）
      // 总工决策 #007（C 案·30/45 冲突裁）：无硬上限 + top-N 参数（缺省 30·沿现值）+ 候选总量披露
      const topN = Math.max(1, Math.floor(Number((args as any)?.top_n ?? 30)) || 30);
      const maxScore = scored.length ? scored[0].sc : 0;
      const allTied = scored.every((x) => x.sc === maxScore);
      const candidatesTotal = scored.length; // 总量披露
      const prescreen = (allTied ? scored : scored.slice(0, topN)).map((x) => x.s); // 全并列=无从排序不砍；可排序取 top-N
      const qidOf = new Map<string, any>();
      const cands = prescreen.map((s) => { const qid = 'q' + s.id; qidOf.set(qid, s); return { qid, slug: s.slug, name: s.name, description: String(s.description ?? ''), argumentHint: String(s.argument_hint ?? '') }; });
      const probs = await evalCandidates(need, cands);
      const need_digest = createHash('sha256').update(need, 'utf8').digest('hex').slice(0, 12);
      const entries = Object.entries(probs).filter(([, pv]) => pv > 0.7).sort((a, b) => b[1] - a[1]).slice(0, 3);
      const items = entries.map(([qid, pv]) => {
        const s = qidOf.get(qid);
        const vs = SS.versionsBySkill(s.id) as any[];
        const cur = SkillService.currentOf(s, vs)?.version ?? null;
        return { slug: s.slug, short_name: skillShortName(s.slug), name: s.name, layer: s.layer, description: String(s.description ?? ''), confidence: pv, version: cur, install_plan: { slug: s.slug, version: cur } };
      });
      try { insertSkillSearchAudit(need_digest); } catch { /* 审计失败不阻 */ }
      const _total = { candidates_total: candidatesTotal, top_n: topN }; // #007 总量披露（恒报·含未截断）
      return items.length ? { need_digest, ..._total, items } : { need_digest, ..._total, items: [], note: `库里有 ${candidatesTotal} 个技能，没有置信度大于 0.7 的；换个说法再搜，或用 skills_list 按关键词看全部、用 skill_read 读正文` };
    }

    case 'workbench_list': {
      let list = listWorkbenches();
      if (args?.q) { const s = String(args.q).toLowerCase(); list = list.filter((w) => w.name.toLowerCase().includes(s) || w.url.toLowerCase().includes(s) || (w.description || '').toLowerCase().includes(s)); }
      if (args?.type) list = list.filter((w) => w.type === args.type);
      if (args?.status) list = list.filter((w) => w.last_status === args.status);
      // issue #3：MCP 通道同样掩码（agent 可编程面不得绕过 REST 脱敏）
      return list.map((w) => ({ id: w.id, name: w.name, type: w.type, status: w.last_status, latency_ms: w.last_latency_ms, url: maskSensitiveQuery(w.url), category: w.category, enabled: w.enabled }));
    }
    case 'workbench_summary':
      return summaryPayload();
    case 'workbench_check': {
      // 对外断开（预发）：和 check-all 一样不探
      if (outboundOff()) { noteBlocked('health-check'); throw new HttpError(503, '对外已断开（WM_OUTBOUND=off），不做探活'); }
      if (args?.all) {
        const settings = getSettings();
        const limit = Math.max(1, Number(settings.health_concurrency) || 8);
        const rows = svc<WorkbenchService>('workbench').enabled() as unknown as WorkbenchRow[];
        const results: ReturnType<typeof rowToWorkbench>[] = [];
        const queue = [...rows];
        const workers = Array.from({ length: Math.min(limit, queue.length) }, async () => {
          for (let w = queue.shift(); w; w = queue.shift()) results.push(await checkOne(w));
        });
        await Promise.all(workers);
        return { checked: results.length, up: results.filter((w) => w.last_status === 'up').length, down: results.filter((w) => w.last_status === 'down').length };
      }
      const row = svc<WorkbenchService>('workbench').byId(Number(args?.id)) as unknown as WorkbenchRow | undefined;
      if (!row) throw new HttpError(404, `工作台不存在: ${args?.id}`);
      const w = await checkOne(row);
      return { id: w.id, name: w.name, status: w.last_status, latency_ms: w.last_latency_ms, error: w.last_error };
    }
    case 'use_url': {
      const w = wbById(Number(args?.id));
      if (!w) throw new HttpError(404, `工作台不存在: ${args?.id}`);
      // issue #3：direct 也掩码——带 token 的直连地址不再下发；浏览器访问请走 portal（代理自动带票）
      return { id: w.id, name: w.name, portal: `/go/${w.id}/`, use_page: `/use/${w.id}`, direct: maskSensitiveQuery(w.url), note: 'portal 经统一门户同源代理（自动注入凭据/剥禁嵌头），推荐浏览器访问；direct 已脱敏' };
    }
    case 'app_sync': {
      // 属主 2026-11-02 来源收敛：MCP 只重拉已登记来源；绑定/改来源是管理员 REST 面
      const _slug = String(args?.slug ?? '').trim().toLowerCase();
      if (_slug === 'task-center') throw new HttpError(403, 'task-center 元台只能经人工面修改（#159 C13）');
      if (args?.source_repo !== undefined || args?.source_path !== undefined) throw new HttpError(403, 'MCP 不能绑定或改来源：须本机 CLI 或管理员走 POST /api/apps/<slug>/sync');
      const _app = svc<AppService>('app').bySlug(_slug) as unknown as AppRow | undefined;
      if (!_app) throw new HttpError(404, `台不存在: ${_slug}（首次登记来源须管理员走 POST /api/apps/<slug>/sync）`);
      const _who = 'mcp';
      // #193 F11：MCP 同步与 REST 同过发布锁（60s 同 slug 异会话 409）
      const _gate = publishLockGuard(_slug, _who, args?.force === true);
      if (!_gate.ok) throw new HttpError(409, _gate.hint);
      return (await syncAppFromGithub(_slug, { changelog: args?.changelog, force: args?.force === true }, _who)).body;
    }
    // #94 v3 S1（K12）：app_activate 直回滚工具**移除**（破坏性操作 MCP 不可直执）——改经 change_request_create 提请求
    // #94 v3 S1（契约形状·#94 评论 6424247402）：{kind: 'app'|'skill', slug, op: 'rollback'|'delete', target_version?, reason}
    // 属主 2026-11-02 来源收敛：app_publish 与 #94 P3 草稿三工具（app_draft_open/edit/submit）移除——内容只从 GitHub main 来
    case 'change_request_create': {
      const kind = String(args?.kind ?? '');
      if (!['app', 'skill'].includes(kind)) throw new HttpError(400, `kind 须 app|skill（得: ${kind}）`);
      const op = String(args?.op ?? '');
      if (!['rollback', 'delete'].includes(op)) throw new HttpError(400, `op 须 rollback|delete（得: ${op}）`);
      const slug = String(args?.slug ?? '').trim();
      if (!slug) bad('slug 必填');
      if (op === 'rollback' && typeof args?.target_version !== 'number') bad('rollback 需 target_version（数字）');
      if (kind === 'app') getApp(slug);
      else if (!svc<SkillService>('skill').skillBySlug(slug)) throw new HttpError(404, `skill not found: ${slug}`);
      const info = insertMcpChangeRequest(kind, slug, op, op === 'rollback' ? Number(args?.target_version) : null, String(args?.reason ?? '').slice(0, 500), String(args?.requested_by ?? 'mcp-agent'));
      return { id: Number(info.lastInsertRowid), kind, slug, op, target_version: args?.target_version ?? null, status: 'pending', note: '请求已建——批准前状态不变（人经 /api/change-requests/:id/approve 口令+reviewed_by 批准执行）' };
    }
    case 'change_requests': {
      const status = typeof args?.status === 'string' ? args.status : 'pending';
      return mcpChangeRequestsByStatus(status);
    }
    case 'sop_publish': {
      const a = sopTransition(String(args?.slug), ['draft', 'deprecated'], 'published', '发布');
      if (typeof args?.note === 'string' && args.note.trim()) {
        svc<AppService>('app').appendChangelog(a.id, a.active_version, `\n[publish] ${args.note.trim()}`);
      }
      const d = appDetail(getApp(a.slug)) as { slug: string; status: string; workbench_id: number | null };
      return { ok: true, slug: d.slug, status: d.status, runner_url: `/sop/${a.slug}/`, workbench_id: d.workbench_id };
    }
    // SOP 执行数据面（agent 直接更新持久化数据——与 REST/Runner 同链，不经版本发布）
    case 'sop_run_start':
      return sopRunStartCore(String(args?.slug ?? ''), String(args?.started_by ?? ''));
    case 'sop_run_step_save':
      return sopRunStepSaveCore(Number(args?.run_id), String(args?.step_key ?? ''), args?.value);
    case 'sop_run_get': {
      // #309 phase2：MCP 会话工具 grant ≠ run grant；机器迁移可带 args.read_capability（审计只存哈希）
      const runId = Number(args?.run_id);
      const capArg = typeof args?.read_capability === 'string' ? args.read_capability : undefined;
      const auth = await authorizeRunRead({ cap: capArg, mcpSubject: subject.startsWith('mcp:') ? subject : undefined }, runId);
      return auth.authorized ? sopRunGetCore(runId) : sopRunGetMeta(runId);
    }
    case 'sop_run_list': {
      const slug = typeof args?.slug === 'string' ? args.slug : '';
      const status = typeof args?.status === 'string' ? args.status : '';
      const where: string[] = [];
      const sqlArgs: unknown[] = [];
      if (slug) { where.push('sop_slug = ?'); sqlArgs.push(slug); }
      if (status) { where.push('status = ?'); sqlArgs.push(status); }
      // 翻页：limit 1–200（缺省 50）+ offset；同时间戳按 id 排定，翻页不漏不重
      const limit = Math.min(200, Math.max(1, Math.trunc(Number(args?.limit ?? 50)) || 50));
      const offset = Math.max(0, Math.trunc(Number(args?.offset ?? 0)) || 0);
      const sql = `SELECT * FROM sop_runs ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?`;
      return svc<SopService>('sop').runsQuery(sql, [...sqlArgs, limit, offset]);
    }
    case 'sop_run_finish':
      return sopRunFinishCore(Number(args?.run_id));
    // #94 P0 阻断①（总工 direct-d822d457）：沙箱真调用——工具声明此后必须有分发分支（真 tools/call 闸）
    case 'sop_run_sandbox':
      return svc<SandboxService>('sandbox').dispatch({
        runId: Number(args?.run_id),
        script: String(args?.script ?? ''),
        imageTag: typeof args?.image_tag === 'string' ? args.image_tag : undefined,
        timeoutMs: typeof args?.timeout_ms === 'number' ? args.timeout_ms : undefined,
      });
    // 工作台注册 CRUD（agent 登记外部台——与 REST 同链；凭据字段不接受：传入即拒）
    case 'workbench_register': {
      mcpWorkbenchGuard(args);
      const w = workbenchCreateCore(args, { subject, viaMcp: true });
      return maskForApi(w);
    }
    case 'workbench_update': {
      mcpWorkbenchGuard(args);
      const { id: _ignored, ...rest } = args ?? {};
      const w = workbenchUpdateCore(Number(args?.id), rest, { subject, viaMcp: true });
      return maskForApi(w);
    }
    case 'workbench_unregister':
      // MCP 会话不是人：卡片的台库里有数据时一律 409（要管理层来删）
      return await workbenchDeleteCore(Number(args?.id), { kind: 'session', name: String(subject).replace(/^mcp:/, '') });
    case 'workbench_vars_get':
      return await mcpVarsGet(args);
    case 'workbench_vars_set':
      return await mcpVarsSet(args, subject);
    case 'app_data_list': {
      const a = getApp(String(args?.slug ?? ''));
      const limit = pageLimit(args?.limit);
      const beforeId = pageBeforeId(args?.before_id);
      const rows = beforeId > 0
        ? await svc<AppDataService>('appData').dataPage(a.slug, beforeId, limit)
        : await svc<AppDataService>('appData').dataPage(a.slug, 0, limit);
      const items = (rows as any[]).map((r) => ({ id: r.id, data: JSON.parse(r.data || '{}'), created_by: r.created_by, created_at: r.created_at }));
      return { slug: a.slug, items, count: items.length, has_more: rows.length === limit, next_before_id: rows.length === limit ? items[items.length - 1].id : null };
    }
    case 'app_data_submit': {
      // 与 REST POST /api/apps/:slug/data 同一核心（契约校验、幂等、事件推送）；违约 → 400 + violations 原样
      const a = getApp(String(args?.slug ?? ''), true);
      if (args?.data === undefined || args?.data === null) bad('data 必填');
      // 工具调用凭的是会话令牌（席位、agent），不看 cookie
      const out = await submitAppData(a, { data: args.data, createdBy: args?.created_by ?? subject, idempotencyKey: args?.idempotency_key, subject, channel: { name: 'app-data.tool', hasCredential: false } });
      if (out.status >= 400) throw new HttpError(out.status, String(out.body.error), { violations: out.body.violations });
      return { ...out.body, status: out.status };
    }
    case 'app_files_list': {
      const a = getApp(String(args?.slug ?? ''));
      // 下载票（#1055）：同一个工具、同一个按台的授权，不另设常驻工具。ticket_for_id 申请一张票，revoke_ticket 撤一张；都不和翻页混用
      const asksTicket = args?.ticket_for_id !== undefined && args?.ticket_for_id !== null;
      const asksRevoke = args?.revoke_ticket !== undefined && args?.revoke_ticket !== null;
      if (asksTicket || asksRevoke) {
        if (asksTicket && asksRevoke) throw new HttpError(400, 'ticket_for_id 和 revoke_ticket 一次只能给一个');
        if (args?.limit !== undefined || args?.before_id !== undefined) throw new HttpError(400, '申请或撤销下载票时不翻页：不要带 limit / before_id');
        if (asksRevoke && args?.max_uses !== undefined) throw new HttpError(400, 'max_uses 只在申请下载票时用');
        return asksTicket ? await issueDownloadTicket(a, args, subject, origin) : revokeDownloadTicket(a, args, subject);
      }
      if (args?.max_uses !== undefined) throw new HttpError(400, 'max_uses 只在申请下载票（ticket_for_id）时用');
      const limit = pageLimit(args?.limit);
      const beforeId = pageBeforeId(args?.before_id);
      // #1587 第 2 片：stale: true 只列已标记久未使用的（解析和浏览器列表同一个函数）
      const staleOnly = staleOnlyParam(args?.stale, (m) => { throw new HttpError(400, m); });
      const more = { value: false };
      const rows = await svc<AppDataService>('appData').filePage(a.slug, beforeId, limit, staleOnly, more);
      const items = (rows as any[]).map((r) => ({ ...r, url: `/api/apps/${a.slug}/files/${r.id}` }));
      return { slug: a.slug, items, count: items.length, has_more: more.value, next_before_id: more.value ? items[items.length - 1].id : null, quota: await appFilesQuota(a.slug) };
    }
    case 'app_files_upload': {
      // #164 P1②（批派令）：MCP 侧上传——base64 入 app_files（与 REST multipart 同表同链）
      const slug = String(args?.slug ?? '').trim();
      // 文件名照原样用（#815）：MCP 的参数是 JSON，本来就是 UTF-8。fixFileName 是给 multipart 修 busboy 的 latin1 乱码用的，
      // 套在这里会把部分中文名弄成控制字符（合成.csv → "\b\u0010.csv"）。名字和 REST 原始字节上传同样校验
      const name = String(args?.name ?? '').trim();
      if (args?.content_base64 === undefined) {
        // 不带 content_base64：申请上传票。台、文件名、文件数余量现在就核，免得字节传完了才被拒。
        if (!slug || !name) throw new HttpError(400, 'slug/name 必填');
        if (!uploadNameOk(name)) throw new HttpError(400, UPLOAD_NAME_INVALID);
        const { size, sha256 } = ticketSizeSha(args, UPLOAD_MAX);
        const a = getApp(slug, true);
        if ((await appFilesQuota(a.slug)).files_left <= 0) throw new HttpError(413, `该台文件数已达上限（${APP_FILES_MAX}）`);
        const mime = typeof args?.mime === 'string' ? args.mime.trim().slice(0, 128) : '';
        const createdBy = String(args?.created_by ?? '').trim().slice(0, 128) || (subject.startsWith('mcp:') ? subject : '');
        const note = String(args?.note ?? '').trim().slice(0, 500);
        return issueUploadTicket({ kind: 'app_file', slug: a.slug, name, size, sha256, mime, createdBy, note }, subject, origin);
      }
      const b64 = String(args?.content_base64 ?? '');
      if (!slug || !name || !b64) throw new HttpError(400, 'slug/name/content_base64 必填');
      if (!uploadNameOk(name)) throw new HttpError(400, UPLOAD_NAME_INVALID);
      const a = getApp(slug, true);
      // 完整性：有的 MCP 客户端会把过长的参数截短（常见截在 64KB）。截在 4 的倍数上的 base64 照样能解码，
      // 不核就会把残缺文件当正常文件存下。所以：base64 严格校验；调用方带了 size / sha256 就逐项对；
      // 恰好 65536 字符又没带 size / sha256 的，按疑似截断拒收（要么带上 size / sha256，要么改用 REST 原始字节上传）。
      const compact = b64.replace(/\s+/g, '');
      if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(compact) || compact.length % 4 !== 0) throw new HttpError(400, `content_base64 不是完整的 base64（长 ${compact.length} 字符）：可能在传输中被截断，请改用 REST 原始字节上传，或带上 size / sha256 重传`);
      const wantSize = args?.size === undefined || args?.size === null || args?.size === '' ? null : Number(args.size);
      const wantSha = args?.sha256 === undefined || args?.sha256 === null || args?.sha256 === '' ? null : String(args.sha256).toLowerCase();
      if (wantSize !== null && (!Number.isSafeInteger(wantSize) || wantSize <= 0)) throw new HttpError(400, 'size 须为正整数（原始字节数）');
      if (wantSha !== null && !/^[0-9a-f]{64}$/.test(wantSha)) throw new HttpError(400, 'sha256 须为 64 位十六进制');
      if (compact.length === 65536 && wantSize === null && wantSha === null) throw new HttpError(400, 'content_base64 恰好 65536 字符，疑似被客户端截在 64KB：请带上 size（原始字节数）或 sha256 重传，大文件改用 REST 原始字节上传');
      const buf = Buffer.from(compact, 'base64');
      if (!buf.length) throw new HttpError(400, 'content_base64 解码为空');
      if (buf.length > UPLOAD_MAX) throw new HttpError(413, `文件超 100MB 上限（${buf.length}B）`);
      if (wantSize !== null && buf.length !== wantSize) throw new HttpError(400, `收到 ${buf.length} 字节，声明 ${wantSize} 字节：内容可能在传输中被截断，未保存`);
      if (wantSha !== null && createHash('sha256').update(buf).digest('hex') !== wantSha) throw new HttpError(400, `收到内容的 sha256 与声明不符（收到 ${buf.length} 字节）：内容可能在传输中被截断或改动，未保存`);
      // 查文件数上限 → 落盘 → 插入，排在这个台的写入队里（并发的两笔不会一起用掉最后一个名额）
      return svc<AppDataService>('appData').serialWrites(a.slug, async () => {
        if ((await appFilesQuota(a.slug)).files_left <= 0) throw new HttpError(413, `该台文件数已达上限（${APP_FILES_MAX}）`); // #193 F8：全量计数；上限与浏览器上传共用
        // 与浏览器上传同一套内容类型检查：扩展名与内容不符、或是可执行文件 → 拒收；相符则存规范 MIME
        const kind = sniff(name, buf.subarray(0, 1024 * 1024), buf.length <= 1024 * 1024, String(args?.mime ?? ''));
        if (kind.verdict === 'mismatch' || kind.verdict === 'executable') throw new HttpError(415, `文件类型不符：${kind.reason}`);
        const dir = join(dataDir, 'uploads');
        if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
        const safe = name.replace(/[^\w.\u4e00-\u9fa5-]+/g, '_').slice(0, 80);
        const fname = `${Date.now().toString(36)}-${safe}`;
        const abs = join(dir, fname);
        writeFileSync(abs, buf);
        const rel = abs.replace(dataDir, '').replace(/\\/g, '/').replace(/^\/+/, '');
        const createdBy = String(args?.created_by ?? '').trim().slice(0, 128);
        const note = String(args?.note ?? '').trim().slice(0, 500);
        const sha256 = createHash('sha256').update(buf).digest('hex');
        const id = await svc<AppDataService>('appData').fileInsert(a.slug, name, kind.mime, buf.length, rel, createdBy, note, sha256);
        return { ok: true, id, slug: a.slug, name, mime: kind.mime, size: buf.length, sha256, note, url: `/api/apps/${a.slug}/files/${id}`, ...uploadIntegrity(wantSha, wantSize) };
      });
    }
    default:
      throw new HttpError(400, `未知工具: ${name}`);
  }
}

// ---------- MCP 上游聚合（GH #20 P2：外部 MCP 服务以 <prefix>__<tool> 并入市场 /mcp） ----------
// 配置：settings.mcp_upstreams = JSON 数组 [{prefix,url,headers?,enabled?,toolCallTimeoutMs?}]
// prefix 规范 [a-z][a-z0-9]{0,15}（与本地工具名不冲突——本地工具无 __ 分隔）。
// 工具列表 30s 缓存（每请求不直打上游）；上游不可达时跳过其工具、不影响本地工具面。
// #474 kind='ygl-trees'：不走 HTTP，由服务端启动 `ygl-trees mcp`（stdio），工作区为 ygl_home（见 mcp-stdio-upstream.ts）；
// 默认关闭（enabled=false）且默认只暴露只读工具（allowed_tools=['read']），<prefix>__read 支持按台授权（@<id>）。
interface McpUpstream { prefix: string; url: string; headers?: Record<string, string>; enabled?: boolean; toolCallTimeoutMs?: number; kind?: 'ygl-trees'; ygl_home?: string; ygl_project?: string; allowed_tools?: YglUpstreamTool[] }
const MCP_UPSTREAM_PREFIX_RE = /^[a-z][a-z0-9]{0,15}$/;
const YGL_UPSTREAM_TOOL_SET: ReadonlySet<string> = new Set(YGL_UPSTREAM_TOOLS);
const upstreamToolCache = new Map<string, { at: number; tools: McpToolDef[] }>();
/** #474：各 ygl-trees 上游 trees 工具的只读路由（取自子进程 tools/list 的 dispatch 元数据）；没有就不暴露 trees */
const yglTreesRoutes = new Map<string, ReadonlySet<string>>();
const UPSTREAM_CACHE_MS = 30_000;
/** 上游健康（#379）：tools/list 成败都记下来，授权面缩水时管理端看得到原因 */
const upstreamHealth = new Map<string, { reachable: boolean; tools: number; last_error: string; last_ok_at: string; last_checked_at: string }>();

/** 全部已登记的上游（含 enabled=false 停用项，供管理端 GET /api/mcp/upstreams 与授权保留判断用） */
function mcpConfiguredUpstreams(): McpUpstream[] {
  try {
    const raw = getSettings()['mcp_upstreams'] ?? '';
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    if (outboundOff()) return []; // 对外断开：库里随副本带来的上游一律按关处理
    const out: McpUpstream[] = [];
    for (const u of arr) {
      if (!u || typeof u.prefix !== 'string' || !MCP_UPSTREAM_PREFIX_RE.test(u.prefix)) continue;
      if (u.kind === 'ygl-trees') {
        if (typeof u.ygl_home !== 'string') continue;
        // #474 只读先行：库里历史未带 allowed_tools 的 ygl-trees 旧配置行读侧同样默认 ['read']，不隐式放开 write/verify/doctor/trees
        const allowed: YglUpstreamTool[] = Array.isArray(u.allowed_tools)
          ? [...new Set((u.allowed_tools as unknown[]).filter((t): t is YglUpstreamTool => typeof t === 'string' && YGL_UPSTREAM_TOOL_SET.has(t)))]
          : ['read'];
        out.push({ prefix: u.prefix, kind: 'ygl-trees', ygl_home: u.ygl_home, ...(typeof u.ygl_project === 'string' ? { ygl_project: u.ygl_project } : {}), url: '', enabled: u.enabled !== false, toolCallTimeoutMs: u.toolCallTimeoutMs, allowed_tools: allowed });
      } else if (u.kind === undefined && typeof u.url === 'string' && /^https?:\/\//.test(u.url)) {
        out.push({ prefix: u.prefix, url: u.url, headers: u.headers, enabled: u.enabled !== false, toolCallTimeoutMs: u.toolCallTimeoutMs });
      }
    }
    return out;
  } catch {
    return [];
  }
}

/** 仅启用中的上游（聚合、探测与调用只走这里；停用项不启子进程、不探测、不进 /mcp 工具面） */
function mcpUpstreams(): McpUpstream[] {
  return mcpConfiguredUpstreams().filter((u) => u.enabled !== false);
}

function yglToolAllowed(u: McpUpstream, remoteTool: string): boolean {
  if (u.kind !== 'ygl-trees') return true;
  return (u.allowed_tools ?? ['read']).includes(remoteTool as YglUpstreamTool);
}

function yglUpstreamPrefixes(): Set<string> {
  return new Set(mcpUpstreams().filter((u) => u.kind === 'ygl-trees' && yglToolAllowed(u, 'read')).map((u) => u.prefix));
}

function yglTreesUpstreamPrefixes(): Set<string> {
  return new Set(mcpUpstreams().filter((u) => u.kind === 'ygl-trees' && yglToolAllowed(u, 'trees')).map((u) => u.prefix));
}

function isScopableTool(toolName: string): boolean {
  return MCP_SCOPED_TOOLS.has(toolName) || isYglReadTool(toolName, yglUpstreamPrefixes()) || isYglTreesTool(toolName, yglTreesUpstreamPrefixes());
}

async function upstreamRpc(u: McpUpstream, method: string, params: unknown, id = 1, clientIdent?: string): Promise<any> {
  const timeout = u.toolCallTimeoutMs && u.toolCallTimeoutMs > 0 ? u.toolCallTimeoutMs : 15_000;
  if (u.kind === 'ygl-trees') return yglUpstreamRpc({ prefix: u.prefix, yglHome: String(u.ygl_home), ...(u.ygl_project !== undefined ? { project: String(u.ygl_project) } : {}) }, method, params, timeout);
  // 身份透传（#20 P2）：网关会话存在时以 mcp/<会话名> 覆盖静态头——
  // 上游（如 taste-mcp）以此判 judge 身份：agent:<X-Market-Client>@<model>。
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(u.headers ?? {}) };
  if (clientIdent) headers['X-Market-Client'] = clientIdent;
  const r = await fetch(u.url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    signal: AbortSignal.timeout(timeout),
  });
  if (!r.ok) throw new Error(`upstream ${u.prefix} HTTP ${r.status}`);
  const text = await r.text();
  // 兼容 SSE 形态（data: {...}）与纯 JSON
  const payload = text.trim().startsWith('data:') ? text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('') : text;
  const j = JSON.parse(payload);
  if (j.error) throw new Error(`upstream ${u.prefix}: ${j.error.message ?? 'error'}`);
  return j.result;
}

/** 聚合工具面：本地 + 各上游（<prefix>__<name>）；上游失败时跳过其工具，并记入 upstreamHealth。
 *  上游工具的类别按其 annotations.readOnlyHint：明说只读才算 read，其余一律按 write（保守）。 */
async function mcpAggregatedTools(): Promise<McpToolDef[]> {
  // 数据视图的工具：入口关着时不在目录里
  const out: McpToolDef[] = MCP_TOOLS.filter((t) => BENCH_VIEWS.on || !t.benchScoped);
  const ups = mcpUpstreams();
  for (const u of ups) {
    const cached = upstreamToolCache.get(u.prefix);
    if (cached && Date.now() - cached.at < UPSTREAM_CACHE_MS) {
      out.push(...cached.tools.map((t) => ({ ...t, name: `${u.prefix}__${t.name}`, description: `[${u.prefix}] ${t.description}` })));
      continue;
    }
    try {
      const res = await upstreamRpc(u, 'tools/list', {}, 1);
      const rawTools = (res?.tools ?? []) as { name: string; description?: string; inputSchema?: Record<string, unknown>; annotations?: { readOnlyHint?: unknown }; _meta?: unknown }[];
      // #474 trees：读写混在一个工具名下，只在认得它的分发元数据时暴露，且只放行它路由到旧 read 的动作
      const treesRoutes = u.kind === 'ygl-trees' ? yglTreesReadRoutes(rawTools.find((t) => t?.name === 'trees')?._meta) : null;
      if (treesRoutes) yglTreesRoutes.set(u.prefix, treesRoutes); else yglTreesRoutes.delete(u.prefix);
      const tools = rawTools.filter((t) => typeof t.name === 'string' && yglToolAllowed(u, t.name) && !(u.kind === 'ygl-trees' && t.name === 'trees' && !treesRoutes));
      upstreamHealth.set(u.prefix, { reachable: true, tools: tools.length, last_error: '', last_ok_at: new Date().toISOString(), last_checked_at: new Date().toISOString() });
      const clean = tools.map((t) => ({
        // ygl-trees 的工具没有 readOnlyHint；它的 read 工具只读（只路由到 CLI 的读动作），按 read 归类，其余仍按 write
        name: t.name, description: t.description ?? '', category: (t.annotations?.readOnlyHint === true || (u.kind === 'ygl-trees' && (t.name === 'read' || t.name === 'trees')) ? 'read' : 'write') as McpToolCategory,
        inputSchema: t.inputSchema ?? { type: 'object', properties: {} },
      }));
      upstreamToolCache.set(u.prefix, { at: Date.now(), tools: clean });
      out.push(...clean.map((t) => ({ ...t, name: `${u.prefix}__${t.name}`, description: `[${u.prefix}] ${t.description}` })));
    } catch (e) {
      /* 上游不可达：跳过其工具，不影响本地工具面；原因记下来给管理端看 */
      // #474 trees：取不到目录就不知道现在这个子进程的分发表，丢掉旧表（含改配置前那张），trees 调用一律拒
      yglTreesRoutes.delete(u.prefix);
      const prev = upstreamHealth.get(u.prefix);
      upstreamHealth.set(u.prefix, { reachable: false, tools: 0, last_error: String((e as Error)?.message ?? e).slice(0, 200), last_ok_at: prev?.last_ok_at ?? '', last_checked_at: new Date().toISOString() });
    }
  }
  return out;
}

/** 上游工具路由：taste__rules → (upstream taste, tool rules)；受 allowed_tools 白名单约束 */
function routeUpstream(toolName: string): { upstream: McpUpstream; remoteTool: string } | null {
  const i = toolName.indexOf('__');
  if (i <= 0) return null;
  const prefix = toolName.slice(0, i);
  const remoteTool = toolName.slice(i + 2);
  if (!remoteTool) return null;
  const u = mcpUpstreams().find((x) => x.prefix === prefix);
  if (!u || !yglToolAllowed(u, remoteTool)) return null;
  return { upstream: u, remoteTool };
}

/** 当前注册表（本地 + 上游可用工具名；grants 校验用） */
async function mcpRegisteredNames(): Promise<Set<string>> {
  return new Set((await mcpAggregatedTools()).map((t) => t.name));
}


// #284 缺省开（fail closed）：未设/空/on 均开网关，只有显式 MCP_GATEWAY=off 才关并在启动时告警；
// 其它值拒绝启动（防拼写错误静默放开）。重启漏带环境变量不再把 /mcp 退回匿名可调。
// 网关开而无 ADMIN_TOKEN 时控制面全 403，无法建会话 → /mcp 全 401（拒绝而非放开）。
const MCP_GATEWAY_RAW = process.env.MCP_GATEWAY ?? '';
if (!['', 'on', 'off'].includes(MCP_GATEWAY_RAW)) {
  console.error(`[#284] 拒绝启动：MCP_GATEWAY 只接受 on / off / 不设（当前值无法识别，不按关处理）`);
  process.exit(1);
}
// 登录门 enforce 时网关强制开：/mcp 不走登录 cookie，只认网关会话令牌，匿名一律 401
const MCP_GATEWAY_ON = MCP_GATEWAY_RAW !== 'off' || loginGate.enforced;
if (MCP_GATEWAY_RAW === 'off' && loginGate.enforced) console.warn('[#284] MCP_GATEWAY=off 被忽略：WM_LOGIN_GATE=enforce 时网关强制开');
if (!MCP_GATEWAY_ON) console.warn('[#284] 警告：MCP_GATEWAY=off，/mcp 不校验会话令牌、匿名可调全部工具——只用于本地开发/测试，生产勿设');
const MCP_SESSION_NAME_RE = /^[a-z][a-z0-9-]{0,63}$/;
let mcp401Count = 0;

function sha256Hex(s: string): string {
  return createHash('sha256').update(s, 'utf8').digest('hex');
}

function mcpSessionByToken(token: string): { id: number; name: string; grants: string[]; seat?: string; tokenRef?: string } | null {
  const row = svc<McpService>('mcp').sessionByToken(sha256Hex(token)) as { id: number; name: string; grants: string } | undefined;
  // 不是管理员发的会话令牌：再看是不是席位换来的短期令牌（每次都复核席位和节点仍有效，见 services/seat-tokens.ts）
  if (!row) return seatTokenSession(sha256Hex(token));
  let grants: string[] = [];
  try { grants = JSON.parse(row.grants || '[]'); } catch { grants = []; }
  return { id: row.id, name: row.name, grants };
}

function scopableToolsListLabel(): string {
  const yglRead = [...yglUpstreamPrefixes()].map((p) => `${p}__read`);
  const yglTrees = [...yglTreesUpstreamPrefixes()].map((p) => `${p}__trees`);
  return [...MCP_SCOPED_TOOLS, ...yglRead, ...yglTrees].join(' / ');
}

/** grants 校验口径（#379，整体替换与批准申请共用）：注册表里有的保留；不在注册表的，只有 held 里已有的才不报错——
 *  所属上游已配置但暂不可达或已停用 → 保留（kept_unavailable）；其余（工具已下线/改名/已移出白名单）→ 剔除（dropped）。held 之外的未知名 400。 */
function resolveGrants(raw: unknown[], held: string[], registered: Set<string>): { saved: string[]; dropped: string[]; keptUnavailable: string[] } {
  const configured = mcpConfiguredUpstreams();
  const upByPrefix = new Map(configured.map((u) => [u.prefix, u]));
  const configuredYglReadPrefixes = new Set(configured.filter((u) => u.kind === 'ygl-trees' && yglToolAllowed(u, 'read')).map((u) => u.prefix));
  const configuredYglTreesPrefixes = new Set(configured.filter((u) => u.kind === 'ygl-trees' && yglToolAllowed(u, 'trees')).map((u) => u.prefix));
  const isUpstreamUnavailable = (toolName: string): boolean => {
    const i = toolName.indexOf('__');
    if (i <= 0) return false;
    const prefix = toolName.slice(0, i);
    const remoteTool = toolName.slice(i + 2);
    const u = upByPrefix.get(prefix);
    if (!u || !yglToolAllowed(u, remoteTool)) return false;
    return u.enabled === false || upstreamHealth.get(prefix)?.reachable === false;
  };
  const saved: string[] = [], dropped: string[] = [], keptUnavailable: string[] = [];
  for (const g of raw) {
    if (typeof g !== 'string') bad(`工具名必须是字符串: ${JSON.stringify(g)}`);
    const name = g as string;
    // 数据视图的工具不经这里授予：台里是业务数据，由台的管理层在台上批（/api/bench-views/<台>/mcp-grants）
    if (BENCH_GRANT_RE.test(name) || BENCH_TOOL_NAMES.has(parseGrant(name).tool)) bad(`${parseGrant(name).tool.split('@')[0]} 是数据视图的工具，必须限定到台，由台的管理层在台上授予，不经 MCP 网关页`);
    if (ASK_TOOL_NAMES.has(parseGrant(name).tool)) bad(ASK_TOOL_NOT_GRANTABLE);
    if (DELEGATED_ONLY_NAMES.has(parseGrant(name).tool)) bad(DELEGATED_ONLY_NOT_GRANTABLE);
    const scoped = parseGrant(name);
    if (scoped.wid !== null) { // #452 / #474 工具@台：工具须支持按台授权、台须存在；已持有但台已删除的剔除，上游暂不可用时保留
      if (!registered.has(scoped.tool)) {
        if (!held.includes(name)) bad(`未知工具名: ${JSON.stringify(scoped.tool)}（合法面见 GET /api/mcp/tools）`);
        if ((isYglReadTool(scoped.tool, configuredYglReadPrefixes) || isYglTreesTool(scoped.tool, configuredYglTreesPrefixes)) && isUpstreamUnavailable(scoped.tool) && svc<WorkbenchService>('workbench').exists(scoped.wid)) {
          if (!saved.includes(name)) { saved.push(name); keptUnavailable.push(name); }
        } else {
          dropped.push(name);
        }
        continue;
      }
      if (!isScopableTool(scoped.tool)) bad(`${scoped.tool} 暂不支持按台授权（目前只有 ${scopableToolsListLabel()}）`);
      if (svc<WorkbenchService>('workbench').exists(scoped.wid)) { if (!saved.includes(name)) saved.push(name); }
      else if (held.includes(name)) dropped.push(name);
      else bad(`台不存在: ${scoped.wid}（${name}）`);
      continue;
    }
    if (registered.has(name)) { if (!saved.includes(name)) saved.push(name); continue; }
    if (!held.includes(name)) bad(`未知工具名: ${JSON.stringify(name)}（合法面见 GET /api/mcp/tools）`);
    if (isUpstreamUnavailable(name)) { if (!saved.includes(name)) { saved.push(name); keptUnavailable.push(name); } }
    else dropped.push(name);
  }
  return { saved, dropped, keptUnavailable };
}

// ---------- MCP 权限自助：access_info / access_request（免 grants）+ 管理员审批面 ----------
// 会话只能看和申请；批准、驳回只走下面的管理员 REST（adminGuard：口令或站内管理员），会话令牌不是管理身份，自己批不了。
const MCP_EXEMPT_TOOLS = new Set(MCP_TOOLS.filter((t) => t.exempt).map((t) => t.name));
/** 权限自助的两个（由 mcpAccessTool 应答）；别的免授权工具（读技能的三个）照常走 callTool */
const MCP_ACCESS_TOOLS: ReadonlySet<string> = new Set(['access_info', 'access_request', 'result_read']);
// ---------- 大结果给引用（渐进开放第 5 步，docs/productization/16-progressive-capability-access.md）----------
// 工具结果（紧凑 JSON）超过阈值时，存进 mcp_result_refs，tools/call 和 REST 的工具调用都只回引用（地址、sha256、字节数、期限）和摘要。
// 能执行代码的拿地址、用同一个会话令牌 GET；不能执行代码的用免授权的 result_read 分段读。两条路都只认建它的会话，都按原工具再判一次授权。
// 阈值和期限的配置在 mcp-result-limits.ts（WM_MCP_RESULT_LIMITS 只给测试调小，别的环境设了就拒绝启动）
/** 每个会话最多留几份 */
const MCP_RESULT_KEEP = 20;
const MCP_RESULT_ID_RE = /^[A-Za-z0-9_-]{22}$/;
/** 摘要：让 agent 不取全文也知道大概是什么——对象列键和每个键的类型（数组给长度、短字符串给原文），数组给长度和第一项的键 */
function mcpResultSummary(out: unknown): Record<string, unknown> {
  const kind = (v: unknown) => (Array.isArray(v) ? `array(${v.length})` : v === null ? 'null' : typeof v);
  if (Array.isArray(out)) return { type: 'array', length: out.length, item_keys: out[0] && typeof out[0] === 'object' && !Array.isArray(out[0]) ? Object.keys(out[0]).slice(0, 30) : null };
  if (out && typeof out === 'object') {
    const fields: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(out as Record<string, unknown>).slice(0, 30)) {
      fields[k] = typeof v === 'number' || typeof v === 'boolean' || (typeof v === 'string' && v.length <= 120) ? v : kind(v);
    }
    return { type: 'object', fields };
  }
  return { type: typeof out };
}
/** 拿引用去取时再判一次：不是本会话的、过期的、不存在的同一个结论（missing）；本会话的但原工具的授权已经没了是 denied */
function mcpResultAccess(sess: McpSess | null, id: unknown): { kind: 'ok'; row: NonNullable<ReturnType<McpService['resultGet']>> } | { kind: 'missing' } | { kind: 'denied'; tool: string } {
  if (!sess || typeof id !== 'string' || !MCP_RESULT_ID_RE.test(id)) return { kind: 'missing' };
  const row = svc<McpService>('mcp').resultGet(id, Date.now());
  if (!row || row.session_id !== sess.id) return { kind: 'missing' };
  if (row.tool.startsWith('capability:')) {
    const cap = capability(row.tool.slice('capability:'.length));
    const caller = cap ? capabilityCaller(sess, cap) : null;
    return caller && row.bench === JSON.stringify([caller.area, caller.principal])
      ? { kind: 'ok', row } : { kind: 'denied', tool: row.tool.slice('capability:'.length) };
  }
  if (MCP_EXEMPT_TOOLS.has(row.tool)) return { kind: 'ok', row };
  if (BENCH_TOOL_NAMES.has(row.tool)) {
    const granted = BENCH_VIEWS.on && hasBenchGrant(sess.id, row.bench, row.tool);
    return granted ? { kind: 'ok', row } : { kind: 'denied', tool: row.tool };
  }
  if (row.tool.includes('__') && !routeUpstream(row.tool)) return { kind: 'denied', tool: row.tool };
  const scope = mcpToolScope(sess, row.tool);
  if (scope === null || (scope !== 'all' && (row.target === null || !scope.has(row.target)))) return { kind: 'denied', tool: row.tool };
  return { kind: 'ok', row };
}
/** 工具调用成功之后：结果大就换成引用。网关关着（没有会话）、result_read 自己、上游报错的结果，照原样回；
 *  老客户端点名要的整份目录（access_info 带 full）也是：它们不认引用，工具一多就取不到参数表了 */
function mcpByRef(sess: McpSess | null, toolName: string, args: any, out: unknown, origin: string, capabilityScope?: { area: string; principal: string }): unknown {
  if (!sess || toolName === 'result_read' || toolName === 'invoke' || (toolName === 'access_info' && args?.full === true)) return out;
  if (out && typeof out === 'object' && (out as any).isError === true) return out;
  const body = JSON.stringify(out ?? null);
  const bytes = Buffer.byteLength(body, 'utf8');
  if (bytes <= MCP_RESULT_LIMITS.inline) return out;
  const now = Date.now();
  const id = randomBytes(16).toString('base64url');
  const sha256 = createHash('sha256').update(body, 'utf8').digest('hex');
  const bench = capabilityScope ? JSON.stringify([capabilityScope.area, capabilityScope.principal])
    : BENCH_TOOL_NAMES.has(toolName) && typeof args?.bench === 'string' ? resolveBenchRef(args.bench) : '';
  const scope = mcpToolScope(sess, toolName);
  const target = scope !== null && scope !== 'all' ? mcpScopeTarget(toolName, args) : null;
  svc<McpService>('mcp').resultPut({ id, sessionId: sess.id, tool: capabilityScope ? 'capability:' + toolName : toolName, bench, target, sha256, bytes, body, createdAt: now, expiresAt: now + MCP_RESULT_LIMITS.ttl }, MCP_RESULT_KEEP);
  const url = `${origin}${MCP_REST_BASE}/results/${id}`;
  // 数据集清单大的台有一百多 KB，会话多半只要其中一个的列定义：先给名字，照名字再要那一个
  const names = toolName === 'dataset_list' && Array.isArray((out as any)?.datasets) && (out as any).datasets.length > 1 ? (out as any).datasets.map((d: any) => String(d.name)) as string[] : null;
  return {
    result_ref: { id, url, sha256, bytes, expires_at: new Date(now + MCP_RESULT_LIMITS.ttl).toISOString() },
    summary: names ? { ...mcpResultSummary(out), datasets: names } : mcpResultSummary(out),
    how_to_fetch: `${names ? '只要其中一个数据集：再调 dataset_list，加上 dataset（summary.datasets 里的名字），不用取整份。' : ''}结果有 ${bytes} 字节，没有放进应答。手上有会话令牌、能发 HTTP 的：curl -H "Authorization: Bearer <会话令牌>" ${url}（取到的字节算 sha256 对一下）；别的：result_read {id: "${id}"} 分段读，一段缺省 ${MCP_RESULT_READ_DEFAULT} 个字符，在代码里读就把 length 写大，最多 ${MCP_RESULT_READ_MAX}。引用只给本会话、${Math.round(MCP_RESULT_LIMITS.ttl / 60000) || 1} 分钟内有效，过期就重新调 ${toolName}`,
  };
}
/** #452 可按台授权（工具@台）的工具清单与严格目标解析抽至 server/src/mcp-scope.ts（N2 共用解析）：
 *  - workbench_vars_get/set、workbench_check（禁 all）、workbench_update（按台禁改 url/type，防跨台顶替）、workbench_unregister、use_url 按 id 参数（workbenchIdOf 严格十进制正整数）；
 *  - app_data_list / app_files_list / app_data_submit / app_files_upload 按严格规范 slug 找自产台卡片（/apps/<slug>/）；
 *  - app_sync、change_request_create（仅 kind=app）按严格规范 slug 找自产台或 SOP 台卡片（/apps/<slug>/ 或 /sop/<slug>/）；
 *  - sop_publish / sop_run_start / sop_run_list（按台时必传规范 slug）按严格规范 slug 找 SOP 台卡片（/sop/<slug>/）；
 *  - sop_run_step_save / sop_run_get / sop_run_sandbox / sop_run_finish 按严格正整数 run_id 反查 sop_runs.sop_slug 再找 SOP 台卡片（/sop/<slug>/）。
 *  app_files_upload@台 覆盖全部入口：MCP base64、上传票签发与 PUT /uploads/:ticket 核销、REST 原始字节与 multipart 上传；
 *  sop_run_get@台 同时覆盖 MCP、REST /sop/runs/:id 与附件 /sop/runs/:id/files(/:fileId)（不放松 #309 run 级读授权）。
 *  依赖 workbenches.id 为 AUTOINCREMENT、不复用：台删除后旧的 工具@台 要到下次保存才剔除，期间新台拿不到旧 id。
 *  例外：从备份恢复库或 sqlite_sequence 被重置时，要先清理各会话 grants 里的 工具@台。 */
function mcpScopeTarget(toolName: string, args: any): number | null {
  return resolveScopedTarget(toolName, args, {
    lookupCardByUrl: wmWorkbenchIdFor,
    parseWorkbenchId: workbenchIdOf,
    lookupSopRunSlug: (runId) => {
      const row = svc<SopService>('sop').runById(runId) as unknown as SopRunRow | undefined;
      return row ? row.sop_slug : null;
    },
    yglPrefixes: yglUpstreamPrefixes(),
    yglTreesPrefixes: yglTreesUpstreamPrefixes(),
  });
}
/** 会话能不能对这个台用这个工具（MCP 内嵌 REST 上传/下载与上传票/下载票不走工具分发，在这里核） */
function mcpToolAllowsApp(sess: McpSess | null, toolName: string, slug: string): boolean {
  const scope = mcpToolScope(sess, toolName);
  if (scope === null) return false;
  if (scope === 'all') return true;
  const wid = mcpScopeTarget(toolName, { slug });
  return wid !== null && scope.has(wid);
}
/** 会话能不能对这个 SOP run 所属的台用这个工具（MCP 内嵌 REST /sop/runs/:id(/files(/:fileId)) 与 MCP 共用严格口径，先于 runIdParam 核） */
function mcpToolAllowsSopRun(sess: McpSess | null, toolName: string, rawRunId: unknown): boolean {
  const scope = mcpToolScope(sess, toolName);
  if (scope === null) return false;
  if (scope === 'all') return true;
  const wid = mcpScopeTarget(toolName, { run_id: rawRunId });
  return wid !== null && scope.has(wid);
}
const ACCESS_REQUEST_HOURLY_MAX = 10;
const ACCESS_REASON_MAX = 500;
const ACCESS_STATUSES = ['pending', 'approved', 'rejected'];
/** seat：席位换来的令牌认出来的席位（<host>:<seat_id>）；claimed：请求头 X-Team-Seat 自报的，只进审计对账，不认作身份或授权 */
type McpSess = { id: number; name: string; grants: string[]; seat?: string; tokenRef?: string; claimed?: string };
type AccessRequestRow = { id: number; session_id: number; tools: string; reason: string; status: string; decided_by: string; decided_at: string; note: string; created_at: string };
function parseToolList(raw: string): string[] {
  try { const v = JSON.parse(raw || '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { return []; }
}
/** 库里的 UTC 时刻（sqlTime：「2026-11-12 08:00:00」）或毫秒数，对会话统一成 ISO（带 Z）；空、写不出的为 null */
function isoOf(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  const ms = typeof v === 'number' ? v : /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d(:\d\d(\.\d+)?)?$/.test(String(v)) ? Date.parse(String(v).replace(' ', 'T') + 'Z') : Date.parse(String(v));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}
/** 申请对会话的编号：通用申请 mcp-N，台的申请 bench-N（两套编号各自从 1 起，不带前缀会撞号） */
const ACCESS_REF_RE = /^(mcp|bench|area)-([1-9]\d{0,11})$/;
/** 会话看到的申请：不带 decided_by（管理员身份不外露给会话）；时刻统一成 ISO */
function accessRequestForSession(r: Pick<AccessRequestRow, 'id' | 'tools' | 'reason' | 'status' | 'decided_by' | 'note' | 'decided_at' | 'created_at'>) {
  return { id: r.id, ref: `mcp-${r.id}`, tools: parseToolList(r.tools), reason: r.reason, status: outcomeOf(r), note: r.note, decided_at: isoOf(r.decided_at), created_at: isoOf(r.created_at) };
}
function benchRequestForSession<T extends { id: number; created_at: unknown; decided_at: unknown }>(r: T) {
  return { ...r, ref: `bench-${r.id}`, created_at: isoOf(r.created_at), decided_at: isoOf(r.decided_at) };
}
/** 申请之后怎么知道批没批：两种申请同一套说法 */
const accessNext = (ref: string) => `批了就立即生效：回头调 access_info {ref: "${ref}"} 看这一条的 status（approved / rejected，驳回时 note 里有原因；expired 是 ${requestTtlHours()} 小时没人处理，还要用就重新申请），批了之后 tools/list 会多出这些工具。等的时候可以接着申请别的。`;

/** 对外基址：设了 MARKET_PUBLIC_URL 用它（反代/TLS 终止后 req.protocol 不可信），否则按本次请求的主机 */
function mcpPublicOrigin(req: express.Request): string {
  const pub = (process.env.MARKET_PUBLIC_URL ?? '').replace(/(?<!\/)\/+$/, '');
  return pub || `${req.protocol}://${req.get('host') ?? 'localhost'}`;
}
/** MCP 内嵌 REST 的入口（initialize 与 access_info 告诉 agent：大文件与资源走 REST） */
function mcpRestInfo(origin: string) {
  return {
    openapi_url: `${origin}/openapi.json`,
    rest_base: `${origin}/api/mcp-rest`,
    rest_hint: '同一个会话令牌（Authorization: Bearer）可按 REST 调用：大文件上传 PUT {rest_base}/apps/<slug>/files/<文件名>（请求体为原始字节），下载 GET {rest_base}/apps/<slug>/files/<id>（支持 Range）；完整接口见 openapi_url，逐步的写法和例子见技能 wm-capability-access 的 references/rest.md（用 skill_read 读）',
  };
}

async function mcpAccessTool(name: string, args: any, sess: McpSess | null, origin: string): Promise<unknown> {
  if (name === 'result_read') {
    const acc = mcpResultAccess(sess, args?.id);
    if (acc.kind === 'missing') bad('本会话没有这个结果（编号不对、已过期，或者不是本会话的）：重新调原来的工具');
    if (acc.kind === 'denied') throw new HttpError(403, `本会话已经没有 ${acc.tool} 的授权，读不了它的结果`);
    const { row } = acc as { kind: 'ok'; row: NonNullable<ReturnType<McpService['resultGet']>> };
    const offset = args?.offset === undefined ? 0 : Number(args.offset);
    const length = args?.length === undefined ? MCP_RESULT_READ_DEFAULT : Number(args.length);
    if (!Number.isInteger(offset) || offset < 0) bad('offset 要是不小于 0 的整数');
    if (!Number.isInteger(length) || length < 1) bad('length 要是正整数');
    const n = Math.min(length, MCP_RESULT_READ_MAX);
    const total = row.body.length;
    const end = Math.min(total, offset + n);
    return { id: row.id, tool: row.tool, sha256: row.sha256, total_chars: total, offset, text: row.body.slice(offset, end), next_offset: end < total ? end : null };
  }
  if (name === 'access_request' && (args?.area !== undefined || args?.actions !== undefined)) {
    if (!sess) throw new HttpError(403, '领域申请必须使用有可信归属的会话', { code: 'area_access_unbound_session' });
    return svc<AreaAccessService>('areaAccess').submit(sess.id, args);
  }
  if (name === 'access_info') {
    const given = (['ref', 'tool', 'full', 'area', 'capability'] as const).filter((k) => args?.[k] !== undefined && !(k === 'full' && args.full === false));
    if (given.length > 1) bad(`access_info 的 ${given.join('、')} 一次只能给一个`);
    if (args?.full !== undefined && typeof args.full !== 'boolean') bad('full 写 true 或 false');
  }
  if (name === 'access_info' && args?.area !== undefined) {
    if (!sess) throw new HttpError(403, '领域权限须用有可信归属的会话查询', { code: 'area_access_unbound_session' });
    return svc<AreaAccessService>('areaAccess').effectiveActions(sess.id, args.area);
  }
  if (name === 'access_info' && args?.ref !== undefined) {
    // 只查一条：只认本会话的；别的会话的和不存在的同一句
    const m = typeof args.ref === 'string' ? ACCESS_REF_RE.exec(args.ref.trim()) : null;
    if (!m) bad('ref 写成 mcp-<编号>、bench-<编号> 或 area-<编号>，编号见 access_request 的应答');
    const id = Number(m![2]);
    const notFound = () => bad(`本会话没有这条申请：${args.ref}`);
    if (!sess) notFound();
    if (m![1] === 'area') return { request: svc<AreaAccessService>('areaAccess').requestForSession(sess!.id, id) };
    if (m![1] === 'mcp') {
      const row = svc<McpService>('mcp').accessRequestById(id) as AccessRequestRow | undefined;
      if (!row || row.session_id !== sess!.id) notFound();
      return { request: accessRequestForSession(row!) };
    }
    const row = BENCH_VIEWS.on ? benchRequestOfSession(sess!.id, id) : null;
    if (!row) notFound();
    return { request: benchRequestForSession(row!) };
  }
  if (name === 'access_info' && args?.capability !== undefined) {
    const report = BENCH_VIEWS.on ? governanceCatalog(sess, true).find(cap => cap.name === args.capability) : undefined;
    if (report) return { capability: report };
    const cap = capability(args.capability);
    if (!cap) bad('领域能力未登记，请查看 access_info 目录');
    return { capability: capabilityDetail(cap!, capabilityCaller(sess, cap!) !== null) };
  }
  const catalog = await mcpAggregatedTools();
  if (name === 'access_info') {
    const granted = (t: McpToolDef) => mcpToolGranted(sess, t.name); // 网关关时全部可调
    const benchGrants = sess && BENCH_VIEWS.on ? benchGrantsOf(sess.id) : new Map<string, string[]>();
    const scopeOf = (t: McpToolDef) => { const sc = mcpToolScope(sess, t.name); return sc && sc !== 'all' ? [...sc].sort((a, b) => a - b) : null; };
    /** 目录一项：标记（台的范围、免授权……）在索引和全量里一样；full 时带完整说明和参数表，否则只有一行说明 */
    const entry = (t: McpToolDef, detail: boolean) => ({ name: t.name, description: detail ? t.description : catalogSummary(t.description), category: t.category, granted: granted(t), ...(detail ? { input_schema: t.inputSchema } : {}), ...(t.benchScoped ? { bench_scoped: true, scope: '必须限定到台', granted_benches: benchGrants.get(t.name) ?? [] } : {}), ...(scopeOf(t) ? { granted_workbenches: scopeOf(t) } : {}), ...(isScopableTool(t.name) ? { scopable: true } : {}), ...(t.exempt ? { always_allowed: true } : {}) });
    // 渐进开放第 1 步：按名字取一个工具的详情（没批的也给：目录本来就看得到，参数名不算机密）
    if (args?.tool !== undefined) {
      if (typeof args.tool !== 'string' || !args.tool.trim()) bad('tool 写工具名（来自目录）');
      const t = catalog.find((x) => x.name === args.tool.trim());
      if (!t) bad(`目录里没有这个工具：${JSON.stringify(String(args.tool).slice(0, 80))}（不带参数调 access_info 看目录）`);
      return { tool: entry(t!, true) };
    }
    const full = args?.full === true;
    return {
      gateway: MCP_GATEWAY_ON ? 'on' : 'off',
      session: sess?.name ?? null,
      granted_tools: catalog.filter(granted).map((t) => t.name),
      catalog: catalog.map((t) => entry(t, full)),
      capabilities: [
        ...capabilityIndex().map(cap => capabilityBrief(cap, capabilityCaller(sess, cap) !== null)),
        ...(BENCH_VIEWS.on ? governanceCatalog(sess, false) : []),
      ],
      ...(full ? {} : { how_to_detail: '要某个工具的参数表和完整说明：access_info {tool: "工具名"}（没批的也取得到）' }),
      requests: sess ? (svc<McpService>('mcp').accessRequestsBySession(sess.id) as AccessRequestRow[]).map(accessRequestForSession) : [],
      ...(BENCH_VIEWS.on ? { bench_requests: sess ? benchRequestsOf(sess.id).map(benchRequestForSession) : [], how_to_request_bench: 'access_request {tools: [工具名@bench:台的标识], reason: 用途}：数据视图的工具必须限定到台，读也一样；一次只申请一个台；由台的管理层批准，不经 MCP 网关页' } : {}),
      how_to_request: `access_request {tools: [工具名], reason: 用途}；只要一张台时写 工具@台号（数字台号，workbench_list 里的 id；自产台、SOP 台也可以写台的标识，服务端换成台号；目前 ${scopableToolsListLabel()} 支持）；管理员在「MCP 网关」页「权限申请」批准后立即生效（并入现有授权）`,
      ...mcpRestInfo(origin),
    };
  }
  // access_request
  if (!sess) bad('网关关闭时不校验授权，无需申请');
  const s = sess as McpSess;
  const raw = args?.tools;
  if (!Array.isArray(raw) || raw.length === 0) bad('tools 必须是非空的工具名数组');
  if (raw.length > 100) bad('tools 一次最多 100 个');
  const known = new Set(catalog.map((t) => t.name));
  // 数据视图的工具：必须写成 工具@bench:台，一次一个台，不和别的工具混着申请；交给台的管理层批
  const benchAsk = (raw as unknown[]).map((t) => (typeof t === 'string' ? BENCH_GRANT_RE.exec(t) : null));
  if ((raw as unknown[]).some((t) => typeof t === 'string' && ASK_TOOL_NAMES.has(parseGrant(t).tool.split('@')[0]))) bad(ASK_TOOL_NOT_GRANTABLE);
  if ((raw as unknown[]).some((t) => typeof t === 'string' && DELEGATED_ONLY_NAMES.has(parseGrant(t).tool.split('@')[0]))) bad(DELEGATED_ONLY_NOT_GRANTABLE);
  const bare = (raw as unknown[]).find((t): t is string => typeof t === 'string' && BENCH_TOOL_NAMES.has(parseGrant(t).tool.split('@')[0]) && !BENCH_GRANT_RE.test(t));
  if (BENCH_VIEWS.on && bare !== undefined) bad(`${bare.split('@')[0]} 是数据视图的工具，必须限定到台：写成 ${bare.split('@')[0]}@bench:<台的标识>（读也一样）`);
  if (BENCH_VIEWS.on && benchAsk.some((m) => m && BENCH_TOOL_NAMES.has(m[1]))) {
    if (!benchAsk.every((m) => m && BENCH_TOOL_NAMES.has(m[1]))) bad('数据视图的工具单独申请，不和别的工具写在同一条里');
    const benches = [...new Set(benchAsk.map((m) => resolveBenchRef(m![2])))]; // 写卡片 id 也认：申请和授予按台标识记
    if (benches.length !== 1) bad('一条申请只能是一个台的；几个台分开申请');
    let made;
    try { made = requestBenchTools(s.id, benches[0], benchAsk.map((m) => m![1]), args?.reason, Date.now()); } catch (e) { throw benchToolError(e); }
    const request = benchRequestForSession(made.request);
    // 台存不存在照旧不核（没有授予的会话看不出台存不存在，docs/data-views.md 第十节 3b）：写清写错了会怎样、拿什么去核对
    return { ...made, request, note: `${made.note}——拿不准时把申请编号 ${request.ref} 和标识「${benches[0]}」交给给你任务的人核对。`, next: accessNext(request.ref) };
  }
  // 工具@台 的「台」也可以写自产台、SOP 台的标识（工具@<slug>）：经共用 mcp-scope 解析（按工具类别区分自产台/SOP 台），换不到和数字台号不存在同一句
  const asked: string[] = [];
  for (const t of raw) {
    const bySlug = typeof t === 'string' ? parseScopedGrantSlug(t) : null;
    if (bySlug && known.has(bySlug.tool)) {
      if (!isScopableTool(bySlug.tool)) bad(`${bySlug.tool} 暂不支持按台申请（目前只有 ${scopableToolsListLabel()}）`);
      const wid = resolveScopedGrantSlug(bySlug.tool, bySlug.slug, wmWorkbenchIdFor);
      if (wid === null) bad(`台不存在: ${bySlug.slug}`);
      asked.push(`${bySlug.tool}@${wid}`);
      continue;
    }
    const p = typeof t === 'string' ? parseGrant(t) : null;
    if (!p || !known.has(p.tool)) bad(`不在工具目录里: ${JSON.stringify(t)}（先调 access_info 查目录）`);
    if (p!.wid !== null) {
      if (!isScopableTool(p!.tool)) bad(`${p!.tool} 暂不支持按台申请（目前只有 ${scopableToolsListLabel()}）`);
      if (!svc<WorkbenchService>('workbench').exists(p!.wid)) bad(`台不存在: ${p!.wid}`);
    }
    asked.push(t as string);
  }
  // 已有全局授权的工具，再申请它的 工具@台 也算已可用
  const wanted = [...new Set(asked)].filter((t) => !MCP_EXEMPT_TOOLS.has(t) && !s.grants.includes(t) && !s.grants.includes(parseGrant(t).tool)).sort();
  if (!wanted.length) bad('申请的工具本会话都已可用，无需申请');
  const reason = typeof args?.reason === 'string' ? args.reason.trim() : '';
  if (!reason) bad('reason 必填：写清要用这些工具做什么');
  if ([...reason].length > ACCESS_REASON_MAX) bad(`reason 超过 ${ACCESS_REASON_MAX} 字`);
  const toolsJson = JSON.stringify(wanted);
  const mcp = svc<McpService>('mcp');
  return inAccessRequestTx(() => {
    const dup = mcp.accessRequestPendingSame(s.id, toolsJson) as AccessRequestRow | undefined;
    let out;
    if (dup) out = { ok: true, duplicate: true, request: accessRequestForSession(dup) };
    else {
      if (mcp.accessRequestCountLastHour(s.id) >= ACCESS_REQUEST_HOURLY_MAX) throw new HttpError(429, `每个会话每小时最多提 ${ACCESS_REQUEST_HOURLY_MAX} 条权限申请，请稍后再试`);
      const r = mcp.accessRequestInsert(s.id, toolsJson, reason) as unknown as { lastInsertRowid: number | bigint };
      out = { ok: true, duplicate: false, request: accessRequestForSession(mcp.accessRequestById(Number(r.lastInsertRowid)) as AccessRequestRow) };
    }
    return { ...out, next: accessNext(out.request.ref) };
  });
}

/** 审批人：站内管理员记主体，口令记 admin-token（口令本身不落库）。历史留痕里的 odoo:<登录名> 不改 */
function adminActor(req: express.Request): string {
  const marked = adminReqs.get(req);
  if (marked?.startsWith('grant:')) return marked.slice('grant:'.length); // 站内管理员：留痕记主体（user:<名>）
  if (marked?.startsWith('grant-system:')) return marked.slice('grant-system:'.length); // 系统管理员：同样记主体
  return 'admin-token';
}
function accessRequestId(req: express.Request): number {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, `access request not found: ${req.params.id}`);
  return id;
}

registerMcpRoutes(http, { adminGuard, bad, sha256Hex, MCP_UPSTREAM_PREFIX_RE, MCP_SESSION_NAME_RE, MCP_SCOPED_TOOLS, YGL_UPSTREAM_TOOLS, YGL_UPSTREAM_TOOL_SET, isScopableTool, ACCESS_STATUSES, ACCESS_REASON_MAX, upstreamHealth, upstreamToolCache, mcpUpstreams, mcpConfiguredUpstreams, mcpAggregatedTools, mcpRegisteredNames, resolveGrants, pageLimit, parseToolList, adminActor, accessRequestId, crossOriginDenied: (req) => req.headers['sec-fetch-site'] === 'cross-site' || (!!req.headers.origin && !originIsThisSurface(req) && !devOriginOk(req)) });

// ---------- /mcp 与 REST（/api/mcp-rest/*）共用：会话认定、审计、tools/call ----------
type McpChannel = 'mcp' | CapabilityChannel;
/** 网关会话认定：只认 Authorization: Bearer <会话令牌>。网关开且令牌无效/缺失/吊销 → 已回 401，返回 undefined；
 *  网关关 → null（匿名可调全部工具，只用于本地开发）。 */
function mcpGatewaySession(req: express.Request, res: express.Response): McpSess | null | undefined {
  if (!MCP_GATEWAY_ON) return null;
  const m = /^Bearer ([0-9a-f]{64})$/i.exec(String(req.headers.authorization ?? ''));
  const sess = m ? mcpSessionByToken(m[1]) : null;
  if (!sess || !svc<McpService>('mcp').sessionOwnerEnabled(sess.id)) {
    if (!isStartupProbeRequest(req)) mcp401Count += 1; // self-probe is not adoption traffic
    res.setHeader('WWW-Authenticate', 'Bearer realm="workbench-market mcp"');
    res.status(401).json({ error: 'unauthorized: valid session token required', hint: '会话与令牌由管理员经 /api/mcp/sessions 创建分发' });
    return undefined;
  }
  svc<McpService>('mcp').sessionTouched(sess.id);
  const claimed = req.headers['x-team-seat'];
  return typeof claimed === 'string' && claimed !== '' ? { ...sess, claimed: claimed.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 128) } : sess;
}
/** resultId 只在分段读读成时给：同一份结果、要写的这一行（除了时刻、耗时、参数摘要）和已经记下的一模一样，就不再写。没读成的不给，每次都写。 */
function mcpAudit(sess: McpSess | null, channel: McpChannel, method: string, tool: string, ok: boolean, error: string, durationMs: number, args: unknown, req?: express.Request, resultId = ''): void {
  if (!MCP_GATEWAY_ON || !sess) return;
  // #1462：连同「谁发起的」一起记——来源地址、这条连接的 clientInfo、连接 id。
  // 调用点很深（工具执行、能力调用里各有几处），所以按请求作用域取，不逐个改签名；不在请求里（自检、定时）就留空。
  const src = req ?? currentRequest();
  const addr = src === undefined ? '' : clientIp(src);
  const info = src === undefined ? '' : clientInfoOf(src);
  const transport = src === undefined ? '' : transportIdOf(src);
  const what = [sess.name, method, tool, ok ? 1 : 0, error] as const, who = [channel, sess.seat ?? '', sess.claimed ?? '', sess.tokenRef ?? '', addr, info, transport] as const;
  const write = () => { svc<McpService>('mcp').callInsertStmt().run(...what, durationMs, sha256Hex(JSON.stringify(args ?? {})), ...who); }; // 不存参数原文
  if (resultId) auditReadOnce(JSON.stringify([resultId, ...what, ...who]), Date.now(), write);
  else write();
}
/** 会话对某工具的授权范围（#452）：'all'＝免授权/全局授权/网关关；台 id 集合＝只授权了 工具@台；null＝无权 */
function mcpToolScope(sess: McpSess | null, toolName: string): 'all' | Set<number> | null {
  // 数据视图的工具不看会话的 grants，也不因为网关关了就放开：只认 services/bench-mcp.ts 里按台记的授予（mcpInvokeTool 里另核）
  if (BENCH_TOOL_NAMES.has(toolName) || DELEGATED_ONLY_NAMES.has(toolName)) return null;
  if (!sess || MCP_EXEMPT_TOOLS.has(toolName) || (!toolName.includes('@') && sess.grants.includes(toolName))) return 'all'; // 全局授权只认不带 @ 的工具名
  if (!isScopableTool(toolName)) return null;
  const ids = new Set<number>();
  for (const g of sess.grants) { const p = parseGrant(g); if (p.wid !== null && p.tool === toolName) ids.add(p.wid); }
  return ids.size ? ids : null;
}
/** 会话可调用（列目录用）：免授权工具 + grants（含只限定到某些台的）；网关关时全部可调 */
function mcpToolGranted(sess: McpSess | null, toolName: string): boolean {
  // 数据视图的工具：在任何一个台上有授予就算（列目录用；具体哪个台在调用时核）
  if (BENCH_TOOL_NAMES.has(toolName)) return BENCH_VIEWS.on && !!sess && (benchGrantsOf(sess.id).has(toolName) || delegatedTool(sess.id, toolName));
  // #1107：只看此刻有没有带对应作用域的有效委托
  if (DELEGATED_ONLY_NAMES.has(toolName)) return !!sess && delegatedOnlyGranted(sess.id, toolName);
  return mcpToolScope(sess, toolName) !== null;
}
/** 台库的错对外的样子：代号、说明、细目；内部错误只有固定的一句，原始的错进日志 */
function benchToolError(e: unknown): Error {
  if (!(e instanceof BenchError)) return e instanceof Error ? e : new Error(String(e));
  if (e.code === 'internal') console.error(`[bench-mcp] 内部错误：${String((e.cause as Error | undefined)?.message ?? e.cause ?? '')}`);
  // #1444: keep error=code (existing REST contract) and carry the full sentence in message — otherwise the unified error exit's spread overwrites {error: message} and callers see only a bare code.
  return new HttpError(e.http, e.message, { error: e.code, message: e.message, ...(e.details.length ? { details: e.details } : {}) });
}
type McpInvokeResult =
  | { kind: 'not_granted'; reason?: 'forbidden' | 'bench-not-found' | null }
  | { kind: 'ok'; out: unknown; upstream: boolean }
  | { kind: 'error'; error: any; upstream: boolean };
function capabilityCaller(sess: McpSess | null, cap: CapabilityDeclaration) {
  if (!sess) return null;
  const mcp = svc<McpService>('mcp');
  const principal = mcp.areaAccessPrincipal(sess.id);
  if (!principal) return null;
  try {
    const { effective_actions } = svc<AreaAccessService>('areaAccess').effectiveActions(sess.id, cap.area);
    return effective_actions.includes(cap.name) ? { sessionId: sess.id, principal, area: cap.area } : null;
  } catch (e) {
    if (e instanceof HttpError && e.status === 403) return null;
    throw e;
  }
}

async function invokeCapability(sess: McpSess | null, target: unknown, args: unknown, channel: CapabilityChannel, origin: string) {
  if (target === GOVERNANCE_PROPOSE || target === GOVERNANCE_RESULT) {
    if (!BENCH_VIEWS.on) governanceForbidden();
    return target === GOVERNANCE_PROPOSE ? proposeReportGovernance(sess, args, channel) : resultReportGovernance(sess, args, channel);
  }
  const cap = capability(target);
  if (!cap) capabilityDenied();
  const start = Date.now();
  try {
    const caller = capabilityCaller(sess, cap);
    if (!caller) capabilityDenied();
    const out = await executeCapability(cap, caller, args);
    const result = mcpByRef(sess, cap.name, args, out, origin, caller);
    mcpAudit(sess, channel, 'capability/call', cap.name, true, '', Date.now() - start, args);
    return result;
  } catch (e) {
    mcpAudit(sess, channel, 'capability/call', cap.name, false, e instanceof HttpError ? String(e.status) : 'internal', Date.now() - start, args);
    throw e;
  }
}

const BENCH_IMAGE_INGEST_KEYS = new Set(['bench', 'sha256', 'size', 'filename', 'content_base64']);
const benchImageIngestConfig = (): ImageIngestConfig => ({
  galleryBase: BENCH_VIEWS.imageGalleryBase,
  uploadBase: BENCH_VIEWS.imageGalleryUploadBase,
  uploadToken: BENCH_VIEWS.imageGalleryUploadToken,
  hourlyMax: BENCH_VIEWS.imageIngestHourlyMax,
});
function benchImageTarget(sess: McpSess | null, rawBench: unknown): string | null {
  if (!BENCH_VIEWS.on || !sess || typeof rawBench !== 'string') return null;
  const bench = resolveBenchRef(rawBench.trim());
  if (!bench || !hasBenchGrant(sess.id, bench, 'image_ingest') || !getBench(bench)) return null;
  return bench;
}
async function invokeBenchImageIngestTool(bench: string, sess: McpSess, input: unknown, origin: string): Promise<unknown> {
  const a = (input && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<string, unknown>;
  const extra = Object.keys(a).filter((k) => !BENCH_IMAGE_INGEST_KEYS.has(k));
  if (extra.length) throw new HttpError(400, `image_ingest 不认识这些参数：${extra.map((k) => k.slice(0, 40)).join('、')}`);
  const sha256 = parseImageIngestSha256(a.sha256);
  const filename = validateOptionalFilename(a.filename);
  const config = benchImageIngestConfig();
  const actor = `mcp:${sess.name}`;
  if (a.content_base64 === undefined) {
    const existing = await lookupExistingBenchImage({ bench, sessionId: sess.id, actor, declaredSha256: sha256, config });
    if (existing) return existing;
    const size = Number(a.size);
    if (!Number.isSafeInteger(size) || size <= 0) throw new HttpError(400, '不带 content_base64 申请上传票时 size 必填（正整数，原始字节数）');
    if (size > IMAGE_LIMITS.bytes) throw new HttpError(413, '图片超过 5 MB 上限');
    checkBenchImageRateLimit(bench, config.hourlyMax);
    return issueUploadTicket({ kind: 'bench_image', slug: bench, name: filename, size, sha256 }, actor, origin);
  }
  const b64 = typeof a.content_base64 === 'string' ? a.content_base64 : '';
  if (!b64) throw new HttpError(400, 'content_base64 不能为空');
  const compact = b64.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(compact) || compact.length % 4 !== 0) {
    throw new HttpError(400, 'content_base64 不是完整的 base64：请改用上传票或 REST multipart 上传');
  }
  const wantSize = a.size === undefined || a.size === null || a.size === '' ? null : Number(a.size);
  if (wantSize !== null && (!Number.isSafeInteger(wantSize) || wantSize <= 0)) throw new HttpError(400, 'size 须为正整数（原始字节数）');
  const buf = Buffer.from(compact, 'base64');
  if (wantSize !== null && buf.length !== wantSize) {
    throw new HttpError(400, `收到 ${buf.length} 字节，声明 ${wantSize} 字节：内容可能在传输中被截断，未入库`);
  }
  return ingestBenchImage({ bench, sessionId: sess.id, actor, buf, declaredSha256: sha256, filename, config });
}
/** tools/call 唯一执行链：授权检查 → 免授权工具 / 上游转发 / 本地工具 → 审计。两个渠道各自把结果映射成自己的应答形状。 */
async function mcpInvokeTool(sess: McpSess | null, toolName: string, args: any, channel: McpChannel, origin: string, t0 = Date.now()): Promise<McpInvokeResult> {
  if (toolName === 'invoke') {
    try {
      if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length !== 2 || !Object.hasOwn(args, 'target') || !Object.hasOwn(args, 'args')) {
        throw new HttpError(400, 'invoke 只收 target 和 args');
      }
      return { kind: 'ok', out: await invokeCapability(sess, args.target, args.args, channel === 'mcp' ? 'mcp-invoke' : 'rest', origin), upstream: false };
    } catch (error) { return { kind: 'error', error, upstream: false }; }
  }
  if (DELEGATED_ONLY_NAMES.has(toolName)) {
    // #1107：只凭本人签的代办委托用，不看会话的 grants，网关关着也不放开
    try {
      const out = sess ? await runDelegatedOnly(sess.id, toolName, args) : null;
      if (out === null) {
        mcpAudit(sess, channel, 'tools/call', toolName, false, 'not granted: delegation', Date.now() - t0, args);
        return { kind: 'not_granted' };
      }
      mcpAudit(sess, channel, 'tools/call', toolName, true, '', Date.now() - t0, args);
      return { kind: 'ok', out, upstream: false };
    } catch (error: any) {
      mcpAudit(sess, channel, 'tools/call', toolName, false, String(error?.message ?? error).slice(0, 200), Date.now() - t0, args);
      return { kind: 'error', error, upstream: false };
    }
  }
  if (BENCH_TOOL_NAMES.has(toolName)) {
    // 数据视图的工具：授予按「会话 × 台 × 工具」核。入口关着、没有会话、没有授予、台没登记，都按未授权处理
    try {
      const fence = ['report_generate', 'view_put', 'view_rollback'].includes(toolName) ? captureBenchStorageFence() : undefined;
      const store = await benchToolTarget(BENCH_VIEWS.on, sess ? sess.id : null, toolName, args);
      if (!store) {
        mcpAudit(sess, channel, 'tools/call', toolName, false, 'not granted: bench scope', Date.now() - t0, args);
        return { kind: 'not_granted', reason: benchRefusalReason(BENCH_VIEWS.on, sess ? sess.id : null, toolName, args) };
      }
      const out = toolName === 'image_ingest'
        ? await invokeBenchImageIngestTool(store.slug, sess!, args, origin)
        : await runBenchTool(store, toolName, args, `mcp:${sess!.name}`, Date.now(), fence, { galleryBase: BENCH_VIEWS.imageGalleryBase });
      mcpAudit(sess, channel, 'tools/call', toolName, true, '', Date.now() - t0, args);
      return { kind: 'ok', out, upstream: false };
    } catch (e: any) {
      if (e instanceof BenchToolScopeError) {
        mcpAudit(sess, channel, 'tools/call', toolName, false, 'not granted: report dimension scope', Date.now() - t0, args);
        return { kind: 'not_granted' };
      }
      const err = benchToolError(e);
      mcpAudit(sess, channel, 'tools/call', toolName, false, String(err.message).slice(0, 200), Date.now() - t0, args);
      return { kind: 'error', error: err, upstream: false };
    }
  }
  const scope = mcpToolScope(sess, toolName);
  // 限定到台的授权在分发前核对：按 id 参数（与工具自身同样用 workbenchIdOf 解析，写法不对的算台外），读台数据和附件的按 slug 找卡片；台外按未授权处理并记审计
  const target = scope !== null && scope !== 'all' ? mcpScopeTarget(toolName, args) : null;
  if (scope === null || (scope !== 'all' && (target === null || !scope.has(target)))) {
    mcpAudit(sess, channel, 'tools/call', toolName, false, scope === null ? 'not granted' : 'not granted: workbench scope', Date.now() - t0, args);
    return { kind: 'not_granted' };
  }
  // 上游路由（P2 / #474）：<prefix>__<tool> → 转发到对应上游 MCP；上游未启用或工具不在白名单内一律 fail-closed（不启子进程、不落回本地工具）
  const up = MCP_EXEMPT_TOOLS.has(toolName) ? null : routeUpstream(toolName);
  if (!MCP_EXEMPT_TOOLS.has(toolName) && toolName.includes('__') && !up) {
    mcpAudit(sess, channel, 'tools/call', toolName, false, 'not granted: upstream tool unavailable', Date.now() - t0, args);
    return { kind: 'not_granted' };
  }
  // #474 trees 只读：市场按 ygl-trees 自己的分发表核动作，只放行 help 和路由到旧 read 的动作；元数据还没取到就先取一次工具目录
  if (up && up.upstream.kind === 'ygl-trees' && up.remoteTool === 'trees') {
    // 改配置会清工具缓存（routes/mcp.ts）：缓存里没有这个前缀就重取，免得沿用换工作区之前的分发表
    if (!yglTreesRoutes.has(up.upstream.prefix) || !upstreamToolCache.has(up.upstream.prefix)) await mcpAggregatedTools();
    const routes = yglTreesRoutes.get(up.upstream.prefix);
    if (!routes || !yglTreesCallAllowed(args, routes)) {
      mcpAudit(sess, channel, 'tools/call', toolName, false, 'not granted: trees action is not read-only', Date.now() - t0, args);
      return { kind: 'not_granted' };
    }
  }
  try {
    const out = MCP_ACCESS_TOOLS.has(toolName)
      ? await mcpAccessTool(toolName, args ?? {}, sess, origin)
      : SESSION_DRAFT_TOOLS.has(toolName)
      ? await svc<SessionDraftService>('sessionDrafts').call(toolName, args ?? {}, sess, origin)
      : SESSION_AGENT_TOOLS.has(toolName)
      ? await svc<SessionAgentService>('sessionAgents').call(toolName, args ?? {}, sess)
      : OWNER_LESSON_TOOLS.has(toolName)
      ? svc<OwnerLessonService>('ownerLessons').call(toolName, args ?? {}, sess)
      : KNOWLEDGE_TREE_TOOLS.has(toolName)
      ? await callKnowledgeTreeTool(toolName, args ?? {}, sess, channel)
      : up
      ? await upstreamRpc(up.upstream, 'tools/call', { name: up.remoteTool, arguments: args ?? {} }, 2, sess ? `mcp/${sess.name}` : undefined)
      : await callTool(toolName, args ?? {}, sess ? `mcp:${sess.name}` : 'anonymous', origin);
    mcpAudit(sess, channel, 'tools/call', toolName, true, '', Date.now() - t0, args, undefined, toolName === 'result_read' ? String(args.id) : '');
    return { kind: 'ok', out, upstream: !!up };
  } catch (e: any) {
    mcpAudit(sess, channel, 'tools/call', toolName, false, String(e?.message ?? e).slice(0, 200), Date.now() - t0, args);
    return { kind: 'error', error: e, upstream: !!up };
  }
}

registerCapabilityRoutes(http, { wrap, mcpGatewaySession, mcpPublicOrigin, invokeCapability });
registerReportGovernanceRoutes(http, { publicPerson, wrap, enabled: BENCH_VIEWS.on,
  session: req => {
    const bearer = /^Bearer ([0-9a-f]{64})$/i.exec(String(req.headers.authorization ?? ''));
    return MCP_GATEWAY_ON && bearer ? mcpSessionByToken(bearer[1]) : null;
  },
  crossOriginDenied: req => req.headers['sec-fetch-site'] === 'cross-site' || (!!req.headers.origin && !originIsThisSurface(req) && !devOriginOk(req)),
});
/** 它的工具表换过没有。只算市场自己的：上游一阵连得上一阵连不上，不算换 */
function mcpToolsChanged(sess: McpSess): boolean {
  const own = MCP_TOOLS.filter((t) => (BENCH_VIEWS.on || !t.benchScoped) && mcpToolGranted(sess, t.name)).map((t) => [t.name, t.description, t.inputSchema]);
  return svc<McpService>('mcp').toolsChanged(sess.id, sha256Hex(JSON.stringify(own)));
}
registerMcpProtocolRoutes(http, { mcpGatewaySession, mcpAudit, mcpRestInfo, mcpPublicOrigin, MCP_KNOWN_PROTOCOLS, MCP_PROTOCOL, mcpAggregatedTools, mcpToolGranted, mcpInvokeTool, mcpToolsChanged, mcpByRef });

// ---------- MCP 工具的 OpenAPI REST 开放：不说 MCP 协议的客户端用同一个会话令牌按 REST 调同一批工具 ----------
// 认证、授权、审计、上游转发全走上面的共用链（mcpGatewaySession / mcpInvokeTool），只换应答形状。
// 与 /mcp 不同：未授权回 403 并提示申请（REST 客户端要能区分「没权限」和「没这个工具」）；目录本就能经 access_info 看到，不另泄露。
const MCP_REST_TOOLS_PATH = '/api/mcp-rest/tools/';
const MCP_REST_DENIED_HINT = '调 access_info 查看可用工具与授权状态，用 access_request 申请（管理员批准后立即生效）';
async function mcpOpenApiDoc(req: express.Request, sess: McpSess | null): Promise<Record<string, unknown>> {
  const tools = (await mcpAggregatedTools()).filter((t) => mcpToolGranted(sess, t.name));
  const errRef = (name: string) => ({ $ref: `#/components/responses/${name}` });
  const paths: Record<string, any> = {};
  // 文件与资源接口（MCP 内嵌）：按所映射工具的授权过滤，与工具映射同口径
  for (const op of mcpRestResourceOps()) {
    if (!mcpToolGranted(sess, op.tool)) continue;
    const { path, method, tool, errors, ...rest } = op;
    (paths[path] ??= {})[method] = {
      ...rest, tags: [path.includes('/sop/') ? 'sop' : path.includes('/files') ? 'files' : 'resources'], 'x-requires-tool': tool, 'x-granted': true,
      responses: { ...op.responses, ...Object.fromEntries(errors.map((c) => [c, errRef(MCP_REST_ERR_NAMES[c])])) },
    };
  }
  for (const t of tools) {
    paths[MCP_REST_TOOLS_PATH + encodeURIComponent(t.name)] = {
      post: {
        tags: ['tools'],
        operationId: t.name,
        summary: t.description.split('\n')[0].slice(0, 120),
        description: t.description,
        'x-category': t.category,
        'x-granted': true,
        ...(t.exempt ? { 'x-exempt': true } : {}),
        requestBody: { required: false, content: { 'application/json': { schema: t.inputSchema } } },
        responses: {
          '200': { description: '工具结果（本地工具为业务对象 JSON；上游工具为其 MCP 结果 {content}）', content: { 'application/json': { schema: {} } } },
          '400': errRef('BadRequest'), '401': errRef('Unauthorized'), '403': errRef('Forbidden'), '404': errRef('NotFound'),
        },
      },
    };
  }
  const errSchema = { type: 'object', properties: { error: { type: 'string' }, hint: { type: 'string' }, violations: { type: 'array', items: { type: 'object' } } }, required: ['error'] };
  const errResp = (description: string) => ({ description, content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } });
  return {
    openapi: '3.1.0',
    info: {
      title: 'workbench-market MCP tools (REST)',
      version: '0.1.0',
      description: `与 /mcp 同一批工具、同一个会话令牌（Authorization: Bearer <会话令牌>）。含两部分：文件与资源接口（大文件原始字节上传、二进制下载支持 Range/ETag、列文件/读台数据/读 SOP run，授权映射到对应工具）与工具映射（每个工具一个 POST /api/mcp-rest/tools/{name}）。只列当前会话可调用的${sess ? `（会话 ${sess.name}）` : ''}；缺权限时调 access_info 查看目录、用 access_request 申请。`,
    },
    servers: [{ url: mcpPublicOrigin(req) }],
    security: [{ bearerAuth: [] }],
    paths,
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', description: 'MCP 会话令牌（管理员经 /api/mcp/sessions 创建，只显示一次）' } },
      schemas: { Error: errSchema },
      responses: {
        BadRequest: errResp('参数错误；违反台数据契约时带 violations'),
        Unauthorized: errResp('缺少或无效的会话令牌'),
        Forbidden: errResp('会话未获授权（响应 hint 提示用 access_request 申请）'),
        NotFound: errResp('工具或资源不存在'),
        PayloadTooLarge: errResp('文件超 100MB 或台文件数已达上限'),
        UnsupportedMediaType: errResp('文件内容与扩展名不符，或是可执行文件'),
        RangeNotSatisfiable: errResp('Range 超出文件范围'),
      },
    },
  };
}
const MCP_REST_ERR_NAMES: Record<string, string> = { '400': 'BadRequest', '401': 'Unauthorized', '403': 'Forbidden', '404': 'NotFound', '413': 'PayloadTooLarge', '415': 'UnsupportedMediaType', '416': 'RangeNotSatisfiable' };
/** 文件与资源接口的 OpenAPI 描述（路由在下方「MCP 内嵌的文件与资源 REST」） */
function mcpRestResourceOps(): { path: string; method: 'get' | 'put' | 'post'; tool: string; operationId: string; summary: string; description: string; parameters?: unknown[]; requestBody?: unknown; responses: Record<string, unknown>; errors: string[] }[] {
  const P = (name: string, description: string, schema: Record<string, unknown> = { type: 'string' }) => ({ name, in: 'path', required: true, description, schema });
  const Q = (name: string, description: string, schema: Record<string, unknown>) => ({ name, in: 'query', required: false, description, schema });
  const H = (name: string, description: string) => ({ name, in: 'header', required: false, description, schema: { type: 'string' } });
  const slug = P('slug', '自产台 slug', { type: 'string', pattern: '^[a-z0-9][a-z0-9-]*$' });
  const page = [Q('limit', '每页条数（默认 50，最多 200）', { type: 'integer', minimum: 1, maximum: 200 }), Q('before_id', '游标：上一页的 next_before_id', { type: 'integer', minimum: 1 })];
  // #1587 第 2 片：只有文件列表有 stale 筛选（数据列表没有）
  const staleQ = Q('stale', 'true = 只列已标记久未使用的文件；不给或 false = 不过滤', { type: 'boolean' });
  const json = (description: string) => ({ description, content: { 'application/json': { schema: { type: 'object' } } } });
  const uploaded = { description: '已入库', content: { 'application/json': { schema: { type: 'object', required: ['id', 'sha256', 'mime', 'size', 'url'], properties: {
    id: { type: 'integer' }, slug: { type: 'string' }, name: { type: 'string' }, mime: { type: 'string' }, size: { type: 'integer' }, sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
    note: { type: 'string' }, url: { type: 'string', description: 'REST 下载地址' }, download_url: { type: 'string', description: '台页面用的下载地址' },
    integrity: { type: 'string', enum: ['sha256-verified', 'unverified'], description: 'sha256-verified：服务端已按请求里的期望 sha256 核对过；unverified：请求没带，比对应答的 sha256 与本地即可' },
    next: { type: 'string', description: '给 agent 的下一步提示：不需要下载回读' } } } } } };
  const binary = (description: string) => ({
    description,
    headers: { ETag: { description: '强 ETag = 文件 sha256', schema: { type: 'string' } }, 'X-Content-SHA256': { schema: { type: 'string' } }, 'Accept-Ranges': { schema: { type: 'string' } }, 'Content-Range': { schema: { type: 'string' } } },
    content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } },
  });
  const download = { parameters: [H('Range', '单段字节范围，如 bytes=0-1023'), H('If-None-Match', '上次的 ETag；未变回 304'), H('If-Range', 'ETag 不符时忽略 Range 回整份')],
    responses: { '200': binary('文件内容（Content-Type 为入库时识别的类型，Content-Disposition: attachment）'), '206': binary('Range 片段'), '304': { description: '未变化' } } };
  const base = MCP_REST_BASE;
  return [
    { path: `${base}/benches/{bench}/images`, method: 'post', tool: 'image_ingest', operationId: 'rest_bench_image_ingest', summary: '图片入库（multipart，#1114）',
      description: 'multipart/form-data：字段 file（PNG/JPEG/WebP，≤5MB，≤4000 万像素）+ 必填 sha256（也可放请求头 X-Content-SHA256，两处都带须一致）+ 可选 filename。服务端真解码、经本机图库接口转存并回读核验 sha256，返回 relative_path、sha256、bytes、width、height；同一 sha256 幂等返回已有路径。',
      parameters: [P('bench', '数据视图台的标识或卡片 id'), H('X-Content-SHA256', '期望的图片 sha256（64 位十六进制，与表单字段 sha256 二选一必填，两处都带须一致）')],
      requestBody: { required: true, content: { 'multipart/form-data': { schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' }, sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' }, filename: { type: 'string' } } } } } },
      responses: { '201': json('{ relative_path, sha256, bytes, width, height, duplicate }'), '200': json('同一 sha256 幂等命中 { relative_path, sha256, bytes, width, height, duplicate: true }') }, errors: ['400', '401', '403', '413', '415', '429', '502', '503'] },
    { path: `${base}/apps/{slug}/files/{name}`, method: 'put', tool: 'app_files_upload', operationId: 'rest_file_upload', summary: '上传文件（原始字节，流式落盘）',
      description: '请求体即文件内容（≤100MB），边收边落盘，不经 base64。与浏览器上传同一套核心：按内容识别类型（扩展名与内容不符 415）、台文件数配额。推荐带请求头 X-Content-SHA256：服务端核对，不符 400、不保存。返回 id / sha256 / mime / url / integrity / next；应答的 sha256 是对已保存字节算的，与本地一致即完整，不必下载回读。',
      parameters: [slug, P('name', '文件名（含扩展名，URL 编码）'), Q('note', '备注（≤500 字）', { type: 'string' }), Q('created_by', '提交人（缺省 mcp:<会话名>）', { type: 'string' }), H('X-Content-SHA256', '期望的文件 sha256（64 位十六进制，推荐带：不符 400、不保存）')],
      requestBody: { required: true, content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } }, '*/*': { schema: { type: 'string', format: 'binary' } } } },
      responses: { '201': uploaded }, errors: ['400', '401', '403', '404', '413', '415'] },
    { path: `${base}/apps/{slug}/files`, method: 'post', tool: 'app_files_upload', operationId: 'rest_file_upload_multipart', summary: '上传文件（multipart）',
      description: 'multipart/form-data：字段 file（单文件 ≤100MB）+ 可选 note / created_by / sha256（期望的 sha256，也可放请求头 X-Content-SHA256，两处都带须一致）。其余同原始字节上传。',
      parameters: [slug, H('X-Content-SHA256', '期望的文件 sha256（64 位十六进制，推荐带：不符 400、不保存）')],
      requestBody: { required: true, content: { 'multipart/form-data': { schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' }, note: { type: 'string' }, created_by: { type: 'string' }, sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' } } } } } },
      responses: { '201': uploaded }, errors: ['400', '401', '403', '404', '413', '415'] },
    { path: `${base}/apps/{slug}/files`, method: 'get', tool: 'app_files_list', operationId: 'rest_files_list', summary: '列文件（倒序分页 + 配额）',
      description: '与 app_files_list 同一结果；items[].url 为 REST 下载地址，quota 为剩余文件数与单文件上限。', parameters: [slug, ...page, staleQ],
      responses: { '200': json('{ items, count, has_more, next_before_id, quota }') }, errors: ['401', '403', '404'] },
    { path: `${base}/apps/{slug}/files/{id}`, method: 'get', tool: 'app_files_list', operationId: 'rest_file_download', summary: '下载文件（二进制，支持 Range / ETag）',
      description: '返回文件原始字节；ETag 与 X-Content-SHA256 为 sha256，可续传。', parameters: [slug, P('id', '文件 id', { type: 'integer' }), ...download.parameters],
      responses: download.responses, errors: ['401', '403', '404', '416'] },
    { path: `${base}/apps/{slug}/data`, method: 'get', tool: 'app_data_list', operationId: 'rest_data_list', summary: '读台数据（倒序分页）',
      description: '与 app_data_list 同一结果。', parameters: [slug, ...page], responses: { '200': json('{ items, count, has_more, next_before_id }') }, errors: ['401', '403', '404'] },
    { path: `${base}/sop/runs/{id}`, method: 'get', tool: 'sop_run_get', operationId: 'rest_sop_run_get', summary: '读 SOP run',
      description: '与 sop_run_get 同一结果：有该 run 的读授权时含执行数据，否则只有元数据。', parameters: [P('id', 'run id', { type: 'integer' }), H('X-Run-Read-Capability', 'run 读凭证（可选）')],
      responses: { '200': json('run') }, errors: ['401', '403', '404'] },
    { path: `${base}/sop/runs/{id}/files`, method: 'get', tool: 'sop_run_get', operationId: 'rest_sop_run_files', summary: '列 SOP run 附件',
      description: '需该 run 的读授权（与 sop_run_get 同一判定）。', parameters: [P('id', 'run id', { type: 'integer' }), H('X-Run-Read-Capability', 'run 读凭证（可选）')],
      responses: { '200': json('{ run_id, items, count }') }, errors: ['401', '403', '404'] },
    { path: `${base}/sop/runs/{id}/files/{fileId}`, method: 'get', tool: 'sop_run_get', operationId: 'rest_sop_run_file_download', summary: '下载 SOP run 附件（二进制，支持 Range / ETag）',
      description: '需该 run 的读授权。', parameters: [P('id', 'run id', { type: 'integer' }), P('fileId', '附件 id', { type: 'integer' }), H('X-Run-Read-Capability', 'run 读凭证（可选）'), ...download.parameters],
      responses: download.responses, errors: ['401', '403', '404', '416'] },
  ];
}
const serveMcpOpenApi = wrap(async (req, res) => {
  const sess = mcpGatewaySession(req, res);
  if (sess === undefined) return;
  res.setHeader('Cache-Control', 'no-store'); // 内容随会话授权变化
  res.json(await mcpOpenApiDoc(req, sess));
});
// ---------- MCP 内嵌的文件与资源 REST：传文件不走 JSON-RPC 的 base64，下载直接拿二进制 ----------
// 认证同上（会话 Bearer）；授权映射到现有工具 grants，不另设权限：上传 = app_files_upload，列文件/下载 = app_files_list，
// 读台数据 = app_data_list，SOP run 元数据与附件 = sop_run_get（附件另过 run 读授权，与 sop_run_get 同一判定）。
const MCP_REST_BASE = '/api/mcp-rest';
/** 会话认定 + 工具授权。未授权已回 403（提示申请）并记审计，返回 undefined。 */
function mcpRestSession(req: express.Request, res: express.Response, tool: string, op: string): McpSess | null | undefined {
  const sess = mcpGatewaySession(req, res);
  if (sess === undefined) return undefined;
  if (!mcpToolGranted(sess, tool)) {
    mcpAudit(sess, 'rest', `rest/${op}`, tool, false, 'not granted', 0, req.params);
    res.status(403).json({ error: `会话未获授权：${op} 需要工具 ${tool} 的授权`, required_tool: tool, hint: MCP_REST_DENIED_HINT });
    return undefined;
  }
  return sess;
}
/** 资源接口的执行与审计：成功/失败都按 rest/<op> 记一行，错误交统一出口映射状态码 */
async function mcpRestRun(sess: McpSess | null, tool: string, op: string, auditArgs: unknown, fn: () => Promise<void> | void): Promise<void> {
  const t0 = Date.now();
  try {
    await fn();
    mcpAudit(sess, 'rest', `rest/${op}`, tool, true, '', Date.now() - t0, auditArgs);
  } catch (e: any) {
    mcpAudit(sess, 'rest', `rest/${op}`, tool, false, String(e?.message ?? e).slice(0, 200), Date.now() - t0, auditArgs);
    throw e;
  }
}
/** 文件 sha256（ETag 用，入库没存的才算）：按 路径+大小+mtime 缓存，同一文件每进程只算一次 */
const fileShaCache = new Map<string, string>();
async function fileSha256(abs: string): Promise<string> {
  const st = statSync(abs);
  const key = `${abs}|${st.size}|${st.mtimeMs}`;
  const hit = fileShaCache.get(key);
  if (hit) return hit;
  const h = createHash('sha256');
  for await (const chunk of createReadStream(abs)) h.update(chunk as Buffer);
  const hex = h.digest('hex');
  if (fileShaCache.size > 2000) fileShaCache.clear();
  fileShaCache.set(key, hex);
  return hex;
}
/** 二进制下载：强 ETag = sha256、If-None-Match → 304、单段 Range（bytes=a-b / a- / -n）→ 206、越界 416；安全头同现有下载（attachment + nosniff）
 *  #1587：这是台文件取内容的唯一出口（浏览器 GET、MCP REST、下载票三条路都到这里）。给了 appFile 就在这里记一次下载——
 *  只在真的要送内容时记：304、416、HEAD、空文件都不记。SOP run 文件不是台文件，不传 appFile。 */
async function sendStoredFile(req: express.Request, res: express.Response, f: {
  abs: string; size: number; mime: string; name: string; sha256?: string; onSha?: (sha: string) => void; noStore?: boolean;
  /** 台文件：按这一对记下载热度（#1587）。省略 = 不是台文件，不记。 */
  appFile?: { id: number; slug: string; ticketChain?: string };
  /** 浏览器下载按 mime 决定 inline/attachment（见 routes/app-data.ts）；默认 attachment。 */
  contentDisposition?: string;
  /** 调用方自己的安全头（CSP、referrer-policy 等），在既有头之后设置，不被这里覆盖掉。 */
  extraHeaders?: Record<string, string>;
}): Promise<void> {
  if (!existsSync(f.abs)) throw new HttpError(404, 'stored file missing on disk');
  const size = statSync(f.abs).size;
  // 入库时存了 sha256 就直接用；存量行（浏览器上传等未存的）算一次后经 onSha 回写
  let sha = f.sha256 && size === f.size ? f.sha256 : '';
  if (!sha) { sha = await fileSha256(f.abs); f.onSha?.(sha); }
  const etag = `"${sha}"`;
  res.setHeader('content-type', f.mime || 'application/octet-stream');
  res.setHeader('content-disposition', f.contentDisposition ?? `attachment; filename*=UTF-8''${encodeURIComponent(f.name || 'file')}`);
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('etag', etag);
  res.setHeader('x-content-sha256', sha);
  res.setHeader('accept-ranges', 'bytes');
  res.setHeader('cache-control', f.noStore ? 'no-store' : 'private, no-cache'); // 票的地址本身就是凭据，不进任何缓存
  for (const [k, v] of Object.entries(f.extraHeaders ?? {})) res.setHeader(k, v);
  const inm = String(req.headers['if-none-match'] ?? '');
  if (inm && inm.split(',').map((x) => x.trim()).some((x) => x === etag || x === '*')) { res.status(304).end(); return; }
  let start = 0, end = size - 1;
  const range = String(req.headers.range ?? '');
  const ifRange = String(req.headers['if-range'] ?? '');
  if (range && (!ifRange || ifRange === etag)) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (m && (m[1] || m[2])) { // 多段或坏格式忽略，回整份（RFC 9110 允许）
      if (m[1]) { start = Number(m[1]); end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1; }
      else { start = Math.max(0, size - Number(m[2])); }
      if (start >= size || start > end || (!m[1] && Number(m[2]) === 0)) {
        res.setHeader('content-range', `bytes */${size}`);
        res.status(416).json({ error: 'Range 超出文件范围', size });
        return;
      }
      res.status(206);
      res.setHeader('content-range', `bytes ${start}-${end}/${size}`);
    }
  }
  res.setHeader('content-length', String(end - start + 1));
  if (req.method === 'HEAD') { res.end(); return; }
  if (f.appFile) {
    // 下载票天然标识一次取件链。直接下载的续传客户端可复用同一个 X-Download-Chain UUID。
    // 无链标识的独立 HTTP 请求无法可靠关联；避免按 IP 或文件猜测并误合并不同下载。
    const supplied = req.headers['x-download-chain'];
    const chain = f.appFile.ticketChain ?? (typeof supplied === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(supplied) ? `client:${supplied.toLowerCase()}` : undefined);
    svc<AppDataService>('appData').fileMarkDownloaded(f.appFile.id, f.appFile.slug, chain ? `${sha}:${chain}` : undefined);
  }
  if (size === 0) { res.end(); return; }
  await pipeline(createReadStream(f.abs, { start, end }), res);
}
const restFileItem = (slug: string, r: any) => ({ ...r, url: `${MCP_REST_BASE}/apps/${slug}/files/${r.id}` });

/** SOP run 读授权：与 sop_run_get 同一判定（会话主体 mcp:<会话名> 的 run grant，或 X-Run-Read-Capability） */
async function mcpRestRunReadable(req: express.Request, sess: McpSess | null, runId: number): Promise<boolean> {
  return (await authorizeRunRead({ cap: runReadCapHeader(req), mcpSubject: sess ? `mcp:${sess.name}` : undefined }, runId)).authorized;
}
const runIdParam = (v: unknown): number => { if (!/^\d+$/.test(String(v))) throw new HttpError(404, `run not found: ${v}`); return Number(v); };
registerMcpRestRoutes(http, { wrap, serveMcpOpenApi, mcpGatewaySession, mcpAudit, mcpRegisteredNames, MCP_REST_DENIED_HINT, mcpInvokeTool, mcpPublicOrigin, mcpRestSession, mcpToolAllowsApp, mcpToolAllowsSopRun, mcpRestRun, bad, getApp, appFilesQuota, APP_FILES_MAX, UPLOAD_MAX, uploadMonthDir, uploadFileName, appFileStoreCore, MCP_REST_BASE, upload, fixFileName, fileSha256, sendStoredFile, restFileItem, mcpRestRunReadable, runIdParam, sopRunRow, runReadCapHeader,
  takeUploadTicket: (token) => uploadTickets.take(token), uploadTicketSession, takeDownloadTicket: (token) => downloadTickets.take(token), dropDownloadTicket: (token) => downloadTickets.drop(token), openDownloadTicket, noteDownloadRejected, skillStageIncomingPath, skillStageFromFile, mcpByRef, mcpResultAccess,
  benchImageTarget, benchImageIngest: (input) => ingestBenchImage({ ...input, config: benchImageIngestConfig() }) });
import { goPrefix, moduleProxy, sendFrameNote, stripSessionIdCookie, verifyPortalFailureQuiet, verifyPortalSessionStrip } from './portal.ts';
import { registerPortalRoutes } from './routes/portal.ts';
import { stripIncoming as stripPortalForward, verifyPortalForwardStrip, useMarketTokenCheck } from './portal-forward-headers.ts';
useMarketTokenCheck((token) => mcpSessionByToken(token) !== null); // 门户转发时认得市场的 MCP 会话令牌，摘掉不往台带

const portalAccess = createPortalAccess({
  byId: wbById,
  viewer: async req => {
    const login = await loginGate.identity(req);
    if (!login) return null;
    if (login.admin || login.via === 'cookie') return { ...login, principal: null, odooLogins: [] };
    const who = await identity().resolveViewer(String(req.headers.cookie ?? ''));
    if (!who.ok) return null;
    // 旧名单里的 odoo:<登录名> 项按这个人名下保留的历史 Odoo 身份对（只读库里的绑定，不问 Odoo）
    const odooLogins = svc<PrincipalService>('principals').externalIdsOf(who.viewer.sub, 'odoo');
    return { ...login, admin: who.viewer.admin === true, principal: who.viewer.sub, odooLogins };
  },
});
const portalAccessHttp: express.RequestHandler = (req, res, next) => {
  portalAccess(req, 'http').then(decision => {
    if (decision.allow) return next();
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-WM-Access-Denied', decision.reason);
    const id = goPrefix.exec(req.url ?? '')?.[1] ?? '', anonymous = decision.reason === 'anonymous';
    const message = anonymous ? '需要先登录。' : decision.reason === 'not-admin' ? '这个工作台只给管理员打开。' : '这个工作台只给指定人员打开。';
    sendFrameNote(req, res, 403, { error: 'workbench_access_denied', reason: decision.reason, message }, anonymous ? '需要先登录' : '你还打不开这个台',
      [anonymous ? '这个台要登录以后才能打开。' : message, ...(anonymous ? [] : [`要用它，请告诉管理员把你加进名单，台的编号是 ${id}。`])],
      anonymous ? { href: `/login?next=${encodeURIComponent(`/use/${id}`)}`, text: '去登录', top: true } : { href: '/market', text: '去工作台市场', top: true });
  }, next);
};
registerPortalRoutes(http, wbById, { serveApp, readActiveManifest, renderSopRunner, appsRoot, authorize: portalAccessHttp }); // 门户 /go/（路由在 routes/portal.ts），挂在原来两层中间件的位置

// REST 地址写错了（上面的路由都没接住）：说清楚工具怎么调、全部地址在哪看
function mcpRestUnknown(_req: express.Request, res: express.Response): void {
  res.status(404).json({ error: 'REST 接口里没有这个地址，或者方法、编号写得不对', hint: '调工具：POST /api/mcp-rest/tools/<工具名>，参数放 JSON 请求体，先调 access_info 看能用什么。全部地址：GET /openapi.json，或读技能 wm-capability-access 的 references/rest.md' });
}
app.use('/api/mcp-rest', mcpRestUnknown);

// ---------- 静态托管前端（生产形态：单端口） ----------
const webDist = join(here, '..', '..', 'web', 'dist');
// #292 M1：index.html 按面注入 <meta name="wm-surface">（market/control）与另一面的地址，前端据此分流管理入口
let indexHtmlCache: { mtimeMs: number; html: string } | null = null;
function shellHtml(): string {
  const file = join(webDist, 'index.html');
  const mtimeMs = statSync(file).mtimeMs;
  if (!indexHtmlCache || indexHtmlCache.mtimeMs !== mtimeMs) indexHtmlCache = { mtimeMs, html: readFileSync(file, 'utf8') };
  return indexHtmlCache.html;
}
function sendSurfaceIndex(req: express.Request, res: express.Response): void {
  const attr = (v: string | null) => (v ?? '').replace(/[&"<>]/g, (c) => ({ '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' }[c]!));
  const meta = `<meta name="wm-surface" content="${surfaceOf(req) === 'control' ? 'control' : 'market'}">`
    + `<meta name="wm-control-url" content="${attr(surfaceUrl(req, 'control'))}"><meta name="wm-market-url" content="${attr(surfaceUrl(req, 'market'))}">`
    // 接了 OA 共享切换器（OA_APPS_REGISTRY_URL）：业务面的页面据此在侧栏插切换器的样式和脚本（web/src/components/OaSwitcherMount.tsx）
    + (surfaceOf(req) === 'market' && oaSwitcherOn() ? '<meta name="wm-oa-switcher" content="on">' : '');
  res.setHeader('Cache-Control', 'no-cache');
  res.type('html').send(shellHtml().replace(/<head([^>]*)>/i, (m) => m + meta));
}
if (existsSync(webDist)) {
  app.use('/assets', ...webAssets(join(webDist, 'assets'))); // 带内容指纹的构建产物：留一年、压缩了传
  app.use(express.static(webDist, { index: false })); // index.html 由 sendSurfaceIndex 注入后下发
  registerSpaFallbackRoute(http, sendSurfaceIndex); // 页面兜底（路由在 routes/spa-fallback.ts），必须在静态托管之后、404 之前
  app.use((_req, res) => res.status(404).json({ error: 'not found' }));
}

// ---------- 统一错误出口 ----------
// issue #8：校验类普通 Error（assertHttpUrl 的「非法 URL/仅支持 http」）统一映射 400——
// 输入校验错误不得 500 泄内部细节。
const VALIDATION_ERR_PREFIX = ['非法 URL', '仅支持 http'];
app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  // body-parser 的坏 JSON / 超限：回 4xx 固定文案，不记日志也不回显——err.body 是原始请求体（凭据库解锁时就是主密码）
  if (err?.type === 'entity.parse.failed' || err?.type === 'entity.too.large') {
    return res.status(err.status ?? 400).json({ error: err.type === 'entity.too.large' ? '请求体过大' : '请求体不是合法 JSON' });
  }
  if (err?.type === 'charset.unsupported' || err?.type === 'encoding.unsupported') return res.status(415).json({ error: '请求体要用 UTF-8 的 JSON；压缩过的只认 gzip 和 deflate' });
  const msg = String(err?.message ?? err);
  let status = err instanceof HttpError ? err.status : 500;
  if (status === 500 && VALIDATION_ERR_PREFIX.some((p) => msg.startsWith(p))) status = 400;
  if (isStartupProbeRequest(_req)) {
    if (status === 500) console.error(JSON.stringify({ source: 'self-probe', event: 'handler-error', status }));
    return res.status(status).json({ error: 'self_probe_request_failed' }); // never echo or log raw probe exceptions
  }
  if (status === 500) console.error('[server] unhandled:', err);
  if (status === 503 && err instanceof HttpError && err.extra?.retryable) res.set('Retry-After', '5'); // #442 热态读不到：稍后重试
  res.status(status).json({ error: msg, ...(err instanceof HttpError && err.extra ? err.extra : {}) });
});

// 进程兜底日志（监督席顺查件 direct-db6fc70c③）：不吞异常只记栈——multer 等中间件内部 throw 不经 Express 链时留证
process.on('uncaughtException', (e) => { console.error('[fatal] uncaughtException:', e); });
process.on('unhandledRejection', (r) => { console.error('[fatal] unhandledRejection:', r); });

// ---------- 定期巡检 ----------
let timer: ReturnType<typeof setTimeout> | null = null;
let checking = false;
async function patrol(): Promise<void> {
  if (outboundOff()) { noteBlocked('health-patrol'); return; } // 对外断开：启动后那一次和定时的都不探——探不到会把副本里每个台都记成离线
  if (checking) return;
  checking = true;
  try {
    const rows = svc<WorkbenchService>('workbench').enabled() as unknown as WorkbenchRow[];
    for (const w of rows) {
      try {
        // down 即入冷却窗：窗内（距上次探测不足一个窗）跳过，每窗只探一次
        if (downSince.has(w.id) && Date.now() - (lastProbeAt.get(w.id) ?? 0) < EVICT_COOLDOWN_MS) continue;
        if (downSince.has(w.id)) lastProbeAt.set(w.id, Date.now());
        await checkOne(w);
        const after = svc<WorkbenchService>('workbench').byId(w.id) as unknown as WorkbenchRow | undefined;
        if (after?.last_status === 'down') { if (!downSince.has(w.id)) { downSince.set(w.id, Date.now()); lastProbeAt.set(w.id, Date.now()); } }
        else { downSince.delete(w.id); lastProbeAt.delete(w.id); }
      } catch { /* 单个失败不阻断巡检 */ }
    }
  } finally {
    checking = false;
  }
}
function armPatrol(): void {
  if (timer) clearTimeout(timer);
  if (outboundOff()) { noteBlocked('health-patrol'); return; } // 对外断开：库里随副本带来的巡检间隔一律按关处理
  const s = Number(getSettings().health_interval_seconds) || 0;
  if (s < 10) return; // 0 或过小视为关闭
  timer = setTimeout(() => { patrol().finally(armPatrol); }, s * 1000);
  timer.unref?.();
}
// #326: background patrol is armed only after the startup safety gate passes.

const PORT = Number(process.env.PORT) || 9800;
// A2A 出站的 /api/a2a/state、/api/a2a/send 在 routes/a2a-outbound.ts（只给管理员；send 只发给已登记的正常对端）

if (getApp('task-center').status === 'published') syncWorkbenchRegistration(getApp('task-center'));
const SURFACE_PORTS = surfacePorts();
// 阶段六 6b：所有路由都注册完之后、开始监听之前读角色声明并校验（动作清单要齐）；不合格抛错，拒绝启动
// 判定切换：开关里写的域都要有登记的动作，「暂不切」里的动作都要存在（全部路由注册完才核得了）
{
  const problems = checkEnforce(judgmentEnforce, http.actions());
  if (problems.length) { console.error(`[judgment] 拒绝启动：${problems.join('；')}`); process.exit(1); }
}
try { loadRoleDeclarations(http); } catch (e) {
  // 这里已经在全局 uncaughtException 兜底之后：不显式退出的话进程会以 0 结束，看上去像正常退出
  console.error(`[grants] 拒绝启动：${String((e as Error)?.message ?? e)}`);
  process.exit(1);
}
// 扩展名（动作前缀、路径首段）不能和核心动作的域、核心路径的首段重名：核心路由有的在扩展之后才注册，全部注册完再核一次
try { assertExtensionNamespaces(http.actions(), http.stackLayers()); } catch (e) { console.error(`[extensions] 拒绝启动：${(e as Error).message}`); process.exit(1); }
const goServer = registerSurface(app, 'market', PORT, () => {
  // #258 breaking：旧开关不再放行任何公网登记，只做兼容检测告警
  if (process.env.ALLOW_PUBLIC_NET === '1') console.warn('[R3] ALLOW_PUBLIC_NET=1: legacy flag no longer grants public registration; use WM_REGISTER_URL_ALLOWLIST exact entries.');
  console.log(`[R3] URL 准入 policy ${URL_POLICY.digest.slice(0, 12)}：精确许可 ${URL_POLICY.size} 条${URL_POLICY.duplicates ? `（去重 ${URL_POLICY.duplicates} 条）` : ''}`);
  {
    const gaps = legacyGaps(listWorkbenches().map((w) => ({ id: w.id, url: w.url })), URL_POLICY);
    // 迁移材料：存量行不删不停，只列按新规会被拒的 id + URL 摘要 + 原因（不出原 URL/query）
    if (gaps.length) console.warn(JSON.stringify({ event: 'workbench_url_legacy_gap', policy_digest: URL_POLICY.digest, count: gaps.length, rows: gaps }));
  }
  warnOffboardedOdoo(); // 还设着旧的 Odoo 变量：逐个警告「已下线、忽略」，不拒绝启动
  const counts = svc<WorkbenchService>('workbench').count() as { n: number };
  console.log(`[workbench-market] server  http://127.0.0.1:${PORT}  (workbenches: ${counts.n}, web-dist: ${existsSync(webDist) ? 'served' : 'none'}, portal: /go/<id>/)`);
  if (SURFACE_PORTS.control) console.log(`[workbench-market] control http://127.0.0.1:${SURFACE_PORTS.control}  （可选的独立管理端口；管理写在业务面凭口令或站内管理员同样可做）`);
  { // 经验库接入自检（#894、#1089）：入口、库源、同步周期缺哪样就 warn 点名，不拒绝启动
    const k = knowledgeStartupLine(knowledgeStartupState(loadConfig(KnowledgeConfig).syncMinutes));
    if (k.level === 'warn') console.warn(k.line); else console.log(k.line);
  }
  // The listener exists but HTTP/market WS remain gated until anonymous safety checks pass.
});

const controlServer = SURFACE_PORTS.control ? registerSurface(app, 'control', SURFACE_PORTS.control) : undefined;

void startupSecurity.run({ market: goServer, control: controlServer, gatewayOn: MCP_GATEWAY_ON, nodeEnv: process.env.NODE_ENV, loginGate: loginGate.mode, appDataRead: APP_DATA_READ, sopRunWrite: SOP_RUN_WRITE, benchViews: BENCH_VIEWS.on, outbound: outboundOff() ? verifyOutboundGate : undefined, sessionSeal: sealSelfCheck, sessionRenewal: () => renewalSelfCheck(SESSION_LIFE), appendOnly: appendOnlySelfCheck, timeLimit: timeLimitSelfCheck, sessionDeliver: deliverSelfCheck, sessionLets: letsSelfCheck, rooms: roomsSelfCheck, sessionLegacyTtl: SESSION_LEGACY_ONLY, portalForward: verifyPortalForwardStrip, portalSessionStrip: verifyPortalSessionStrip, portalFailure: verifyPortalFailureQuiet, decisionCardsByPerson: decisionCardsByPersonSelfCheck }).then((result) => {
  if (!result.passed) return refuseUnsafeStartup();
  startupPassed(); // 放开启动闸：事项回填这类后台任务从这里开始（自检没过不开始）
  startRedis();
  armPatrol();
  svc<SettingService>('setting').put('patrol_armed_at', new Date().toISOString());
  const boot = setTimeout(() => { void patrol(); }, 8_000);
  boot.unref?.();
}).catch(() => refuseUnsafeStartup());

function refuseUnsafeStartup(): void {
  const snap = startupSecurity.snapshot();
  // 失败项的原因与状态码也写 stderr（逐项结果在 stdout，只收 stderr 的冒烟与容器日志里看不到为什么拒绝）
  const why = snap.rows.filter((r) => r.verdict === 'fail').map((r) => ({ id: r.id, status: r.status, reason: r.reason }));
  console.error(JSON.stringify({ source: 'self-probe', event: 'startup-refused', failed: snap.failed, why }));
  // Only this process's listeners are closed; never signal a PID, parent cmd or host.
  for (const server of allSurfaceServers()) { server.closeAllConnections(); server.close(); }
  try { db.close(); } catch { /* initialization may already have closed it */ }
  process.exit(1);
}

// P1-3（#147）：优雅关闭——停巡检→等正在办的请求答完（最多 5 秒，挂着的通知流和 WebSocket 不等）→进度、计数、高频变量落库→WAL checkpoint(db.close)。
// 有请求一直不答也要走到关库；整个过程 8 秒还没完才强行退出（容器 stop 不丢写）
let shuttingDown = false;
const DRAIN_SECONDS = 5;
async function shutdown(sig: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('[shutdown] ' + sig + ' received——停止接受新请求');
  if (timer) clearTimeout(timer);
  const t0 = Date.now();
  const deadline = setTimeout(() => { console.error('[shutdown] checkpoint_timeout'); process.exit(1); }, 8000);
  deadline.unref?.();
  try {
    const left = await drainSurfaces(DRAIN_SECONDS * 1000);
    if (left) console.error(`[shutdown] ${left} 个请求 ${DRAIN_SECONDS} 秒没答完，不再等`);
    await runCheckpoints.close();
    flushEndpointStats(); // 采纳统计攒着的最后一批
    flushDatasetReads(Date.now()); // 谁读过哪张表，攒着的最后一批
    try { await flushHotVars(); } catch { console.error('[shutdown] hot_vars_flush_failed'); } // 高频变量退出前落一次（Redis 不通就留给下次起来时落）
    db.close();
    console.log(`[shutdown] 已落库、关库，用了 ${Date.now() - t0} 毫秒`);
    process.exit(0);
  } catch {
    console.error('[shutdown] sqlite_checkpoint_failed');
    process.exit(1);
  }
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// WebSocket 升级（Jupyter kernel / MCP / DSH web 实时通道等长连接走 /go/ 代理）。
// 关键：upgrade 事件不流经 Express 中间件链——前置中间件设置的 goOrigin/goBase/goQuery/goAuth
// 在这里全部不存在，必须对 upgrade 请求重做同样的准备，否则 router 兜底到 http://127.0.0.1（80 端口
// 无服务）→ DSH 台经门户打开后 WS 永远连不上（页面「重新连接中…」，实测踩坑）。
for (const srv of allSurfaceServers()) if (srv !== goServer) srv.on('upgrade', (_req, socket) => { socket.destroy(); }); // #292 M1：控制面不提供 WS
goServer.on('upgrade', async (req, socket, head) => {
  // 升级来的连接没有自带的错误监听：下面等登录和访问判定的时候对方断开，不接住就一路冒到进程级兜底
  socket.on('error', () => socket.destroy());
  if (!startupSecurity.snapshot().passed) return socket.destroy();
  if (!(await loginGate.upgradeAllowed(req))) return socket.destroy(); // 登录门：WS 升级同样要身份
  const access = await portalAccess(req, 'ws').catch(() => ({ allow: false }));
  if (!access.allow) return socket.destroy();
  if (socket.destroyed) return; // 判定的工夫里对方已经走了：不替它去连台
  portalObserver?.observe(req);
  const m = goPrefix.exec(req.url ?? '');
  if (!m) return socket.destroy(); // 非 /go/ 的升级请求：本服务自身不提供 WS
  const w = wbById(Number(m[1]));
  if (!w || w.url.startsWith('/')) return socket.destroy(); // 自产台纯静态无 WS
  let u: URL;
  try {
    u = new URL(w.url);
  } catch {
    return socket.destroy();
  }
  const rq = req as typeof req & { goOrigin?: string; goBase?: string; goQuery?: string; goAuth?: string };
  rq.goOrigin = u.origin;
  rq.goBase = u.pathname.replace(/(?<!\/)\/+$/, '');
  rq.goQuery = u.search;
  if (w.auth?.type === 'bearer') rq.goAuth = `Bearer ${w.auth.value}`;
  else if (w.auth?.type === 'basic') rq.goAuth = `Basic ${Buffer.from(w.auth.value, 'utf8').toString('base64')}`;
  // WS 握手不走 on.proxyReq 钩子（HPM v4 upgrade 路径不触发），头改写必须直接动 req.headers：
  // ① 浏览器握手必带 Origin（=9800 门户源），上游 Origin fence 要求 Origin==Host authority → 403（实测）
  // ② Host 改成上游 authority，与 changeOrigin 语义一致；cookie 名是 authority 的 sha256，
  //    Host 不符则上游取不到签名 cookie → 401（实测）
  stripSessionIdCookie(req.headers); // 同 HTTP 门户：浏览器带来的 Odoo 会话一律不转给任何上游
  stripPortalForward(req.headers); // 同 HTTP 门户：市场自己的口令、令牌、凭据头和会话 cookie 不往台带
  const upstreamHost = u.host; // host:port（authority 形态）
  if (req.headers.origin !== undefined) req.headers.origin = u.origin;
  req.headers.host = upstreamHost;
  (moduleProxy as unknown as { upgrade: (rq: typeof req, sk: typeof socket, hd: typeof head) => void }).upgrade(req, socket, head);
});
