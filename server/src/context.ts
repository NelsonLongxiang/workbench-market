/**
 * 服务容器（Cordis 化 S1）：把 server 的数据访问按域收进 Service。
 *
 * 纪律（监督席派单 direct-8585549e 红线）：**SQL 原文搬运**——同语句、同参数、同结果形状，
 * 只换容器；行为等价是唯一标准。迁移顺序：S1 骨架 → S2 调用点迁移 → S3 端点瘦身。
 *
 * 用法：`import { svc } from './context.ts'`；服务通过 `svc<X>('name')` 取用。
 */
import { Context, Service } from '@deepseek-ai/cordis';
import { root } from './root-context.ts';
import { db } from './db.ts';
import { WorkbenchService } from './services/workbench.ts';
import { SopService } from './services/sop.ts';
import { AppService } from './services/app.ts';
import { AppDataService } from './services/app-data.ts';
import { AppFileStaleService } from './services/app-file-stale.ts';
import { McpService } from './services/mcp.ts';
import { CookieService } from './services/cookie.ts';
import { CockpitService } from './services/cockpit.ts';
import { SettingService } from './services/setting.ts';
import { SkillService } from './services/skill.ts';
import { SandboxService } from './services/sandbox.ts';
import { WorkbenchVarsService } from './services/workbench-vars.ts';
import { PrincipalService } from './services/principal.ts';
import { BindingService } from './services/binding.ts';
import { ChangeRequestService } from './services/change-request.ts';
import { TaskCenterService } from './services/task-center.ts';
import { RemoteAllowService } from './services/remote-allow.ts';
import { LoginSessionService } from './services/login-session.ts';
import { LocalAccountService } from './services/local-account.ts';
import { GrantService } from './services/grant.ts';
import { CustomRoleService } from './services/custom-role.ts';
import { JudgmentCompareService } from './services/judgment-compare.ts';
import { AreaService } from './services/area.ts';
import { AreaAccessService } from './services/area-access.ts';
import { ReportDimensionService } from './services/report-dimension.ts';
import { ReportGovernanceProposalService } from './services/report-governance-proposal.ts';
import { TeamService } from './services/team.ts';
import { SeatSessionService } from './services/seat-sessions.ts';
import { NodeDecisionService } from './services/node-decisions.ts';
import { NodeSessionService } from './services/node-sessions.ts';
import { OwnerVoiceService } from './services/owner-voice.ts';
import { OwnerDeputyService } from './services/owner-deputy.ts';
import { SessionAgentService } from './services/session-agents.ts';
import { SessionDraftService } from './services/session-drafts.ts';
import { SessionWatchService } from './services/session-watches.ts';
import { SessionLetsService } from './services/session-lets.ts';
import { OwnerHandsService } from './services/owner-hands.ts';
import { SessionModelService } from './services/session-model.ts';
import { NodeSchedulesService } from './services/node-schedules.ts';
import { RoomService } from './services/rooms.ts';
import { SessionResetService } from './services/session-reset.ts';
import { SessionRenameService } from './services/session-rename.ts';
import { SessionDeliverService } from './services/session-deliver.ts';
import { SessionFilesService, SessionHandedService } from './services/session-files.ts';
import { SessionOpenService } from './services/session-open.ts';
import { SetupWizardService } from './services/setup-wizard.ts';
import { RelationProposalService } from './services/relation-proposal.ts';
import { KnowledgeService } from './services/knowledge.ts';
import { KnowledgeTreeService } from './services/knowledge-tree.ts';
import { KnowledgeTrailService } from './services/knowledge-trail.ts';
import { OwnerChoiceService } from './services/owner-choices.ts';
import { OwnerLessonService } from './services/owner-lessons.ts';
import { WorkItemService } from './services/work-item.ts';
import { WorkItemMaterialService } from './services/work-item-material.ts';
import { WorkItemVerifyService } from './services/work-item-verify.ts';
import { WorkItemVerifyPolicyService } from './services/work-item-verify-policy.ts';
import { WorkItemSpecCheckService } from './services/work-item-spec-check.ts';
import { AttentionService } from './services/attention.ts';
import { A2aPeerService } from './services/a2a-peers.ts';
import { StateLayerService } from './services/state-layer.ts';
import { BenchSweepService } from './services/bench-sweep.ts';
import { HttpService } from './http.ts';

/** 数据库连接服务：唯一持有 db 的地方（其余服务经注入取用）。 */
export class DbService extends Service {
  readonly db = db;
  constructor(ctx: Context) {
    super(ctx, 'db');
  }
}

/** 全进程一个上下文：就是 root-context.ts 的根（身份服务也装在它上面）。 */
export const ctx = root;

// 八域 + db + http + 主体：全部注册（顺序不影响语义，Cordis 按名解析）。http 持有 Express 应用，域模块经它注册路由。
// 主体目录（principals）装在同一个根上：身份服务认人时按名字取它，取不到就不认任何人。
// ctx.plugin 异步装配，等全部就绪再交出模块——否则 index.ts 的 listen 回调里 svc() 取到 undefined（#32）
await Promise.all([
  DbService,
  WorkbenchService,
  SopService,
  AppService,
  AppDataService,
  AppFileStaleService,
  McpService,
  CookieService,
  CockpitService,
  SettingService,
  SkillService,
  SandboxService,
  WorkbenchVarsService,
  PrincipalService,
  LoginSessionService,
  LocalAccountService,
  GrantService,
  CustomRoleService,
  JudgmentCompareService,
  AreaService,
  AreaAccessService,
  ReportDimensionService,
  ReportGovernanceProposalService,
  TeamService,
  SeatSessionService,
  NodeDecisionService,
  NodeSessionService,
  OwnerHandsService,
  OwnerVoiceService,
  OwnerDeputyService,
  OwnerChoiceService,
  OwnerLessonService,
  SessionDraftService,
  SessionAgentService,
  SessionWatchService,
  SessionLetsService,
  SessionOpenService,
  SessionModelService,
  NodeSchedulesService,
  RoomService,
  SessionResetService,
  SessionRenameService,
  SessionDeliverService,
  SessionFilesService,
  SessionHandedService,
  SetupWizardService,
  RelationProposalService,
  KnowledgeService,
  KnowledgeTreeService,
  KnowledgeTrailService,
  BindingService,
  ChangeRequestService,
  TaskCenterService,
  RemoteAllowService,
  WorkItemService,
  WorkItemMaterialService,
  WorkItemVerifyService,
  WorkItemVerifyPolicyService,
  WorkItemSpecCheckService,
  AttentionService,
  A2aPeerService,
  StateLayerService,
  BenchSweepService,
  HttpService
].map((P) => ctx.plugin(P)));

/** 便捷取用：`svc<WorkbenchService>('workbench')` */
export function svc<T>(name: string): T {
  return ctx.get(name) as unknown as T;
}
