/**
 * 内置身份（阶段六 6c）：不是人、不是主体表里的行，权限按动作逐条列出。列的就是旧守卫今天实际放行的那些，
 * 切换（6d）对外零差异；旧行为里不合理的地方登记在 docs/judgment-legacy-differences.md，以后单独立项改。
 * 这份清单进快照（surfaces/actions.json 的 builtins），改它要过评审。列的动作都要在动作清单里：快照导出时核对，对不上导出失败（CI 红）。
 *
 * 认身份的先后（judgment-compare.ts）：有效的管理口令 → 登录认出来的主体 → 本机命令行（回环直连、没有浏览器标记）
 * → 本机页面（回环直连、带浏览器标记）→ 匿名。
 */

import type { Kind } from './roles.ts';

export type BuiltinName = 'admin-token' | 'local-cli' | 'local-page' | 'anonymous';
export type BuiltinIdentity = {
  name: BuiltinName;
  /** 给人看的名字 */
  label: string;
  /** 照哪几个角色的权限算（只有管理口令：系统管理员加管理层，就是今天口令能做的——系统和业务的读写管；决定类另见 actsForOwner） */
  roles?: readonly string[];
  /** 另外逐条列出的动作 */
  actions: readonly string[];
  /** 「口令持有人代属主行事」：这些决定类动作照旧放行，留痕里标明经口令或经本机（存量差异清单 D） */
  actsForOwner: readonly string[];
};

/**
 * 匿名今天能做的（登录门关着时开放的读面、匿名提交面）。本机页面由它推出来；登录认出来的主体判不过时也按它兜底
 * （今天匿名能做的，登录的人当然也能做，见 judgment.ts 的「匿名的底」）
 */
export const ANONYMOUS_ACTIONS: readonly string[] = [
  'admin-token.state',
  'admin.whoami',
  'agent-card.read',
  // 台数据与附件的三个读（app-data.list、files、download）不列：放不放行看台令牌，路由声明了「状态码不代表授权」（#548）
  'app-data.submit',
  'app-data.upload',
  'app.list',
  'app.page',
  'app.read',
  'attention.read',
  'auth.me', // 回答「你是谁」：没认出也是 200（登录门四条，阶段三搬进 routes/login-gate.ts）
  'cockpit.list',
  'cockpit.read',
  'cookie.list',
  'design-token.read',
  'health.page-stall', // 网页自己报各页卡顿：只收固定页名和毫秒数（登录门开着时它在前面先挡）
  'health.read',
  'health.ready',
  'login.form', // 登录方式的站内表单页：给还没登录的人看，凭核心签的 state（state 不对 400）
  'login.page', // 登录页本来就是给还没登录的人看的
  'market.export',
  'market.oa-switcher', // OA 共享切换器的同源只读代理：和外壳一样谁来都给（登录门开着时它在前面先挡）
  'market.page', // 页面兜底：谁来都回同一个前端外壳（登录门开着时它在前面先挡）
  'portal.use', // 门户 /go/：今天谁来都代理（登录门开着时它在前面先挡），台自己的登录和凭据由台和门户的注入管
  'setting.read',
  'skill.list',
  'skill.role-packs',
  'sop-run.active',
  'sop-run.file-download',
  'sop-run.file-refs',
  'sop-run.file-upload',
  'sop-run.files',
  // 保存一步、完成（sop-run.save、finish）不列：放不放行看 run 的写凭据，路由声明了「状态码不代表授权」（#554）
  'sop-run.list',
  'sop-run.read',
  'sop-run.start',
  'sop-run.upgrade-preflight',
  'sop.list',
  'sop.timeline',
  'stats.read',
  'summary.read',
  'task-center.list',
  'task-center.policy',
  'task-center.template',
  'type.list',
  'workbench.list',
  'workbench.read',
];

export const BUILTINS: readonly BuiltinIdentity[] = [
  {
    // 管理口令照系统管理员加管理层算（系统和业务的读、写、管理类，就是今天口令能做的）；决定类里今天能做的六个登记为「代属主行事」（存量差异清单 D）
    name: 'admin-token', label: '管理口令（应急管理员）', roles: ['admin', 'management'],
    actions: [],
    actsForOwner: [
      'attention.answer',
      'change-request.approve',
      'change-request.reject',
      'mcp.access-approve',
      'mcp.access-reject',
      // 事项的「全部」视角、看任何一件的详情：管理层的拍板类动作；管理口令今天看得到全部，照搬登记成代属主行事
      'work-items.view-all',
      // 事项验收的 M7 元审计（管理层读，审计全库事实）：管理口令今天能读（路由按 adminGuard/holdsManagementGrant 判），登记成代属主行事
      'work-items.verify-audit',
    ],
  },
  {
    // 本机命令行：过写请求总门的普通写、开放读面、主体与授予的管理面；各路由自己的管理门不认它的照样不列（存量差异清单 A2）
    name: 'local-cli', label: '本机命令行',
    actions: [
      'admin-token.first-set',
      'admin-token.state',
      'admin.whoami',
      'agent-card.read',
      'app-data.download',
      'app-data.files',
      'app-data.list',
      'app-data.submit',
      'app-data.upload',
      'app.delete',
      'app.list',
      'app.page',
      'app.read',
      'app.rollback',
      'app.sync',
      // 领域：本机命令行在这里算属主，读写都能做（docs/domains-step1.md 第三节）
      'area.create',
      'area.list',
      'area.read',
      'area.retire',
      'area.spec-list',
      'area.spec-read',
      'area.spec-set',
      'attention.read',
      'auth.me',
      'cockpit.create',
      'cockpit.delete',
      'cockpit.list',
      'cockpit.read',
      'cockpit.update',
      'cookie.create',
      'cookie.delete',
      'cookie.list',
      'access.non-human',
      'access.red-lines',
      'principal.access',
      // 报告的维度和模板：本机命令行在这里算属主（docs/report-step1.md 第四节）
      'report.dimension-list',
      'report.dimension-read',
      'report.dimension-set',
      'setup.wizard-approve',
      'setup.wizard-read',
      'setup.wizard-run',
      'relation.proposal-approve',
      'relation.proposal-list',
      'relation.proposal-reject',
      'team.area-add',
      'team.area-primary',
      'team.area-remove',
      'team.assign',
      'team.claim',
      'team.lead-add',
      'team.lead-remove',
      'team.list',
      'team.mine',
      'team.reassign',
      'team.release',
      'team.unassign',
      'design-token.read',
      'grant.approve',
      'grant.create',
      'grant.list',
      'grant.read',
      'grant.revoke',
      'grant.revoke-migration',
      'grant.submit',
      'health.page-stall',
      'health.read',
      'health.ready',
      'judgment.report',
      // 经验库的同步状态：运维信息、不带条目内容，属主在本机看（没接入时原因只在这里）
      'knowledge.sync-status',
      // 知识树：本机命令行可视作属主，读写与元领域维护均可做
      'knowledge-tree.branch-create',
      'knowledge-tree.knowledge-write',
      'knowledge-tree.meta-manage',
      'knowledge-tree.read',
      'login.begin',
      'login.form',
      'local-account.approve',
      'local-account.create',
      'local-account.list',
      'local-account.reject',
      'local-account.reset-password',
      'local-account.unlock',
      'login.page',
      'market.export',
      'market.oa-switcher',
      'market.page',
      'portal.use',
      'principal.bind',
      'principal.bind-batch',
      'principal.disable',
      'principal.list',
      'principal.list-pending',
      'principal.reconcile',
      'principal.restore',
      'principal.unbind',
      'role.approve',
      'role.copy',
      'role.delete',
      'role.export',
      'role.list',
      'role.matrix',
      'role.update',
      'setting.read',
      'setting.update',
      'skill.download',
      'skill.export',
      'skill.file',
      'skill.list',
      'skill.role-packs',
      'skill.verify',
      'skill.versions',
      'sop-run.active',
      'sop-run.assign',
      'sop-run.file-download',
      'sop-run.file-refs',
      'sop-run.file-upload',
      'sop-run.files',
      'sop-run.finish',
      'sop-run.list',
      'sop-run.read',
      'sop-run.save',
      'sop-run.start',
      'sop-run.upgrade',
      'sop-run.upgrade-preflight',
      'sop-run.void',
      'sop.deprecate',
      'sop.list',
      'sop.publish',
      'sop.timeline',
      'stats.read',
      'summary.read',
      'task-center.list',
      'task-center.policy',
      'task-center.read',
      'task-center.template',
      'type.create',
      'type.delete',
      'type.list',
      'type.update',
      'workbench.check',
      'workbench.check-all',
      'workbench.delete',
      'workbench.list',
      'workbench.read',
      // 工作台变量：本机命令行五条都能做（读写任意台、看留痕，常量的兜底维护也只认它）
      'workbench.vars-audit',
      'workbench.vars-delete',
      'workbench.vars-list',
      'workbench.vars-read',
      'workbench.vars-set',
    ],
    actsForOwner: [],
  },
  {
    // 本机页面：匿名能做的它都能做（回环直连的浏览器不比远程的少），另加还没设过口令时的首次设置（存量差异清单 C 的例外）。
    // 由匿名的清单推出来，不另抄一份，防两份漂移
    name: 'local-page', label: '本机页面（回环直连的浏览器）',
    actions: [...new Set([...ANONYMOUS_ACTIONS, 'admin-token.first-set'])].sort(),
    actsForOwner: [],
  },
  {
    // 匿名：登录门关着时今天开放的读面和匿名提交面（登录门开着时它在判定之前先挡，存量差异清单 C）
    name: 'anonymous', label: '匿名（登录门关着时）',
    actions: ANONYMOUS_ACTIONS,
    actsForOwner: [],
  },
];

export const builtin = (name: BuiltinName): BuiltinIdentity => BUILTINS.find((b) => b.name === name)!;

/**
 * 比角色和清单更严的动作：只有列出的这几种身份能做，别的哪怕有覆盖它的授予（比如迁移出来的 admin）、照管理员角色算，也拒绝。
 * owner 是有范围 * 的属主授予的主体；person 是任何启用的人（主体的 kind 是 person；停用的在第一步就拒了）；其余是内置身份的名字。
 * 进快照（surfaces/actions.json 的 builtins.narrowed）
 */
/** scopedHolder：另外认持有这个角色、范围正好是对象所在领域（area:<领域>）的授予的人——judge 不知道请求落在哪个领域，不认它；由路由按对象判（routes/areas.ts） */
export type NarrowedAction = { action: string; only: readonly ('owner' | 'person' | BuiltinName)[]; scopedHolder?: string; why: string };
export const NARROWED: readonly NarrowedAction[] = [
  { action: 'content.observation', only: ['admin-token'], why: '门户观测状态今天只认管理口令，身份来源的管理员、本机命令行都不认（存量差异清单 E）' },
  { action: 'grant.revoke-migration', only: ['owner', 'local-cli'], why: '整批撤销迁移出来的授予只有属主能做（本机命令行在授予管理面上算属主），比管理员严' },
  { action: 'setup.wizard-approve', only: ['owner', 'local-cli'], why: '首次安装向导这一批只有属主能放行（本机命令行在授予管理面上算属主），比管理员严' },
  { action: 'role.approve', only: ['owner', 'local-cli'], why: '带管理类或决定类权限的自定义角色只有属主能放行（本机命令行在授予管理面上算属主），比管理员严' },
  { action: 'local-account.change-own-password', only: ['person'], why: '改自己的站内账号密码只认人：任何启用的人都能改自己的（路由只认登录着的本人、要原密码，不靠角色给写权限）；管理口令、本机命令行、席位都不是人，一律不能（管理员重置走 local-account.reset-password）' },
  { action: 'area.create', only: ['owner', 'local-cli'], why: '建领域只有属主（本机命令行在这里算属主）；管理层、系统管理员、管理口令都不行（docs/domains-step1.md 第三节）' },
  { action: 'area.retire', only: ['owner', 'local-cli'], why: '撤领域只有属主（本机命令行在这里算属主）；管理层、系统管理员、管理口令都不行（docs/domains-step1.md 第三节）' },
  { action: 'area.spec-set', only: ['owner', 'local-cli'], scopedHolder: 'area-spec', why: '定规范是硬规则，角色覆盖不算：只认属主（本机命令行在这里算属主），和持本领域 area-spec 授予（范围正好是 area:<领域>）的人；后者由路由按对象判' },
  { action: 'report.dimension-set', only: ['owner', 'local-cli'], scopedHolder: 'area-report', why: '定报告维度（建维度、发模板、复核、移指针、撤）是硬规则，角色覆盖不算：只认属主（本机命令行在这里算属主），和持本领域 area-report 授予（范围正好是 area:<领域>）的人；跨领域的维度只认属主；后者由路由按对象判（docs/report-step1.md 第四节）' },
  { action: 'work-items.create', only: ['person'], why: '「安排一件事」只认人：建立人就是提需求的本人。任何启用的人都能安排（不靠角色给写权限）；管理口令、本机命令行、席位都不是人，一律不能' },
  // 各节点的会话（services/node-sessions.ts 里还按登录的本人再判一次）：看内容、说话、停当前轮，只给属主本人
  { action: 'node-session.list', only: ['owner'], why: '各节点上有哪些会话只给属主看：会话里是各处的业务内容，管理层、系统管理员也看不到；管理口令、本机命令行都不是属主本人' },
  { action: 'node-session.held', only: ['owner'], why: '他从这个浏览器说的、还没进去的几句在哪些会话里，只给属主本人看，理由同上' },
  { action: 'node-session.machines', only: ['owner'], why: '各台机器的 CPU、内存与 DSH 服务水位和会话清单属同一属主面，只给属主本人看' },
  { action: 'node-session.schedules', only: ['owner'], why: '各台机器上设了哪些定时只给属主本人看：标题、送进哪个会话，写的都是各处的业务' },
  { action: 'node-session.read', only: ['owner'], why: '一个会话的最近过程只给属主看，理由同上' },
  { action: 'node-session.write', only: ['owner'], why: '对会话说一句、停它的当前轮只有属主能做：话是以属主本人或者他代办人的名义送到节点上的' },
  { action: 'node-session.image-upload', only: ['owner'], why: '给会话发图只有属主本人能做：图不落市场库，直接转给节点' },
  { action: 'node-session.draft-list', only: ['owner'], why: '智能体替属主拟好、等他发的话只给属主本人看' },
  { action: 'node-session.draft-decide', only: ['owner'], why: '草稿用不用只有属主本人能定；发出去走的是「对会话说一句」那一条' },
  { action: 'node-session.says', only: ['owner'], why: '智能体用自己的名字对会话说过哪些话，只给属主本人看：话里是各处的业务内容' },
  { action: 'node-session.open-list', only: ['owner'], why: '能在哪开会话只给属主本人看：里面有各台电脑的文件夹，和关掉的会话叫什么，那可能就是他说过的话' },
  { action: 'node-session.open', only: ['owner'], why: '开会话、把关掉的接着用只有属主本人能做：开出来的会话能在那台电脑上改文件、跑命令，节点上写的是他本人开的' },
  { action: 'node-session.permit', only: ['owner'], why: '会话停下来问的只有属主本人能答：动手前问的那一步批了，它就在那台电脑上照做；让他选的几题，答案写进会话，就是他选的' },
  { action: 'mcp.grants-update-sessions', only: ['owner'], why: '进会话的工具（看清单、读、说一句）和读他的选择、写他的经验的工具，只有登录着的属主本人给得出去：别的管理员、管理口令自己也看不了，不能先给出去再借它的令牌看' },
  { action: 'mcp.access-approve-sessions', only: ['owner'], why: '批准申请和直接给是同一条规矩：进会话的，和读他的选择、写他的经验的工具，只有登录着的属主本人批得了' },
  { action: 'node-session.model-look', only: ['owner'], why: '一个会话用哪个模型、能换成哪几个只给属主本人看' },
  { action: 'node-session.model', only: ['owner'], why: '换模型只有属主本人能做：换了从下一次请求起就用新的，也成了那台给新会话用的默认' },
  { action: 'node-session.reset-look', only: ['owner'], why: '一个会话能不能重置、会动到什么只给属主本人看：里面有它的目标，和没放回去的话' },
  { action: 'node-session.reset', only: ['owner'], why: '重置会话只有属主本人能做：它的记录清空，只剩最近几轮的交接；智能体、替他说话的都没有这个口子' },
  { action: 'node-session.rename', only: ['owner'], why: '改会话名字只有属主本人能做：改了同步到那台电脑上的对应程序，节点上写的是他本人改的' },
  { action: 'node-session.watch', only: ['owner'], why: '开关会话「帮我盯」只有属主本人能做，智能体只能读名单、写看过记录、按条件替属主加轮数' },
  { action: 'node-session.watch-rounds', only: ['owner'], why: '查看「帮我盯」替属主加轮数的留痕只给属主本人看' },
  { action: 'node-session.lets', only: ['owner'], why: '让哪个智能体能对他电脑上的窗口说话，只有属主本人定；智能体自己打不开，别的管理层也不行' },
  // 聊天室（services/rooms.ts）：房里说的都是各处的业务，话是以属主本人的名义说的。拉同事进来是以后的事，到时候按成员判
  { action: 'node-session.room-list', only: ['owner'], why: '有哪几间房、谁在里面、哪几件等着他、最后说的是哪一句，只给属主本人看' },
  { action: 'node-session.room-read', only: ['owner'], why: '房里说过的话只给属主本人看：里面有他和各个会话说的，和它们互相交的活' },
  { action: 'node-session.room-write', only: ['owner'], why: '在房里说话、撤回、再送一遍只有属主本人能做：话以他本人的名义送进那个会话' },
  { action: 'node-session.file-list', only: ['owner'], why: '会话那台电脑上的文件只给属主本人看：是各处的业务材料，管理层、系统管理员也看不到；管理口令、本机命令行都不是属主本人' },
  { action: 'node-session.file-read', only: ['owner'], why: '一个文件的内容只给属主本人看，理由同上' },
  { action: 'node-session.pair', only: ['owner'], why: '给节点配「属主本人的话」「他亲手办的几样」「看会话的文件」，续看会话那一份，都只有属主本人能做：配的是谁，节点以后就把谁当成本人；管理口令、本机命令行都不是属主本人' },
  // 从属主的选择里总结出来的经验（services/owner-lessons.ts）
  { action: 'knowledge.lessons', only: ['owner'], why: '从属主的选择里总结出来的经验只给他本人看：每一条都带着他选了什么、写了什么；管理口令、本机命令行都不是属主本人' },
  { action: 'knowledge.lesson-remove', only: ['owner'], why: '删掉一条经验、放回来只有属主本人能做：删过的那一类智能体不能再写' },
  // #1107 B-3 第三片：按人代办委托——签、列、撤都只认签的人本人（登录会话认出的启用的人）。
  // 委托是把本人的权限托给别人，口令、命令行、席位令牌谁来的都不算「本人」；列、撤也只看自己的（撤销只认签的人）。
  { action: 'person-delegations.list', only: ['person'], why: '代办委托的清单只认人：只列登录着的本人自己的委托。管理口令、本机命令行、席位都不是人，一律不能' },
  { action: 'person-delegations.issue', only: ['person'], why: '签代办委托只认人：委托是本人把自己的权限托给自己标了的助理，签的人就是本人。管理口令、本机命令行、席位都不是人，一律不能' },
  { action: 'person-delegations.revoke', only: ['person'], why: '撤代办委托只认人：只有签的人撤得了自己的。管理口令、本机命令行、席位都不是人，一律不能' },
];
export const narrowed = (action: string): NarrowedAction | undefined => NARROWED.find((n) => n.action === action);

/** 启动时核对：列的动作都在动作清单里。返回不在的（空数组就是都在） */
export function unknownBuiltinActions(known: (action: string) => boolean): string[] {
  const out: string[] = [];
  for (const b of BUILTINS) for (const a of [...b.actions, ...b.actsForOwner]) if (!known(a)) out.push(`${b.name}: ${a}`);
  for (const n of NARROWED) if (!known(n.action)) out.push(`narrowed: ${n.action}`);
  for (const a of Object.keys(ASKED)) if (!known(a)) out.push(`asked: ${a}`);
  for (const a of SELF_DECIDED) if (!known(a)) out.push(`self-decided: ${a}`);
  return out;
}

/**
 * 问统一判定时用的类别，和路由登记的类别不一样的动作；以及哪些动作还按部门问（scopedVerdict）。
 *   global：问 judge 时用的类别（全公司那一档）；scoped：按部门、领域问 scopedVerdict 时用的类别，null 是不按范围问（第 1 步 PR3b 从 dept 改名）。
 * 路由（数据视图的台、经验库）放行时照这里取类别；scopedVerdict 只认 scoped 不是 null 的动作、而且类别要对得上；
 * 「谁能做什么」的矩阵也照这里推（roles.ts 的 roleMatrix）——三处用同一份，矩阵和判定不会各说各的。
 * 不在这里的动作：问 judge 用登记的类别，不按部门问。进快照（surfaces/actions.json 的 builtins.asked），改它要过评审
 */
export const ASKED: Readonly<Record<string, { global: Kind; scoped: Kind | null }>> = {
  // 数据视图的台：读和写是同一道门，都按「能不能写」问（普通员工的预设带着全部业务域的「看」，按「看」放行等于全公司可读）；
  // 登记、批 MCP 授予、批申请按部门问「拍板」；改绑、关联只有全公司那一档
  'bench-store.bench-list': { global: 'write', scoped: 'write' },
  'bench-store.bench-create': { global: 'write', scoped: 'decide' },
  'bench-store.bench-bind': { global: 'decide', scoped: null },
  'bench-store.bench-link': { global: 'write', scoped: null },
  'bench-store.dataset-define': { global: 'write', scoped: 'write' },
  'bench-store.dataset-list': { global: 'write', scoped: 'write' },
  'bench-store.rows-write': { global: 'write', scoped: 'write' },
  'bench-store.query': { global: 'write', scoped: 'write' },
  'bench-store.form-submit': { global: 'write', scoped: 'write' },
  'bench-store.render': { global: 'write', scoped: 'write' },
  'bench-store.snapshot-list': { global: 'write', scoped: 'write' },
  'bench-store.snapshot-take': { global: 'write', scoped: 'write' },
  'bench-store.snapshot-restore': { global: 'write', scoped: 'write' },
  'bench-store.view-get': { global: 'write', scoped: 'write' },
  'bench-store.view-put': { global: 'write', scoped: 'write' },
  'bench-store.view-versions': { global: 'write', scoped: 'write' },
  'bench-store.view-diff': { global: 'write', scoped: 'write' },
  'bench-store.view-rollback': { global: 'write', scoped: 'write' },
  'bench-store.log-list': { global: 'write', scoped: 'write' },
  'bench-store.mcp-list': { global: 'write', scoped: 'write' },
  'bench-store.mcp-grant': { global: 'decide', scoped: 'decide' },
  'bench-store.mcp-decide': { global: 'decide', scoped: 'decide' },
  // 报告（docs/report-step1.md 第四节；报告第 1 步 PR B）：绑模板、生成、读，和视图描述、取数同一档
  'bench-store.report-bind': { global: 'write', scoped: 'write' },
  'bench-store.report-bind-stop': { global: 'decide', scoped: null },
  // 数据集退役与恢复（#1015 首版）：只认范围「全部」的专用动作授权，不收窄到部门、领域；预检和确认、恢复各判各的
  'bench-store.dataset-lifecycle-precheck': { global: 'decide', scoped: null },
  'bench-store.dataset-retire': { global: 'decide', scoped: null },
  'bench-store.dataset-restore': { global: 'decide', scoped: null },
  // #1358 删除数据集（删前自动快照）：和退役、恢复同一档，只认范围「全部」的拍板授予（管理层）。删比退役更重（删表），
  // 不能比退役放得更宽；issue 里的「台管理员」先由管理层担任，要放给领域拍板人另由统筹或属主定（#1359 评审 7484248072 必改 1）
  'bench-store.dataset-drop': { global: 'decide', scoped: null },
  // #1015 物理清理（只清退役态）：先沿用与 drop/retire 同档（范围「全部」的拍板授予）；放不放给台管理员是口径，待属主定（通道在未配置保留期时本来就 fail-closed）
  'bench-store.dataset-retire-purge': { global: 'decide', scoped: null },
  'bench-store.report-generate': { global: 'write', scoped: 'write' },
  'bench-store.report-read': { global: 'write', scoped: 'write' },
  'bench-store.report-respond': { global: 'write', scoped: 'write' },
  // 验收一次性票据（#1582）：两个独立于 form-submit 的动作，按范围问，这样自定义角色能单独授到 bench:<台>；
  // 「仅提交」和「验收」是两个动作，可以分给不同的人（自己提交的不能自己验收）。整组在 WM_ACCEPT_TICKETS 后面，缺省关
  'bench-store.accept-request': { global: 'write', scoped: 'write' },
  'bench-store.accept-decide': { global: 'decide', scoped: 'decide' },
  // 经验库：部门级的条目按这个部门问「看」（services/knowledge.ts 的 visibility）
  'knowledge.read': { global: 'read', scoped: 'read' },
};
/** 问 judge 用的类别：登记了就用登记的，没登记用路由的类别 */
export const askedKind = (action: string, declared: Kind): Kind => ASKED[action]?.global ?? declared;
/** 按部门问 scopedVerdict 用的类别；不按部门问的动作是 null */
export const scopedKind = (action: string): Kind | null => ASKED[action]?.scoped ?? null;

/**
 * 按关系对自己的事拍板的动作：不经授予，路由按「是不是建立人、是不是写信的那个人」判（routes/work-items.ts）。
 * 矩阵里普通员工「拍板·只限自己的」只算这几个（普通员工预设那条范围 self 的决定类权限就是在说它们）；别的动作上那条权限不起作用。
 * 进快照，改它要过评审
 */
export const SELF_DECIDED: readonly string[] = ['work-items.accept', 'work-items.asks-answer'];

/**
 * 「暂不切」（阶段六 6d）：判定切换的开关里写了这个域，这几个动作仍然按旧守卫。每条写原因；
 * 进快照（surfaces/actions.json 的 builtins.notSwitched），改它要过评审。现在一条都没有。
 */
export const NOT_SWITCHED: readonly { action: string; why: string }[] = [];

/**
 * 有副作用的读（阶段六 6d）：GET、HEAD 上类别是读或管理的动作，处理函数却会写东西或外呼。判定切换时按写的口径在处理之前拒，不走「让旧处理函数照跑」的读路径。
 * 进快照（surfaces/actions.json 的 builtins.readWithSideEffects），新增的读接口有副作用的要登记在这里。
 */
export const READ_WITH_SIDE_EFFECTS: readonly { action: string; why: string }[] = [
  { action: 'bench-store.report-read', why: '审阅看板首次读取时在台库初始化默认列（不改报告正文）；报告清单与详情本身仍只读' },
  { action: 'app.page', why: '冷版本经 LayerFS 服务回读文件（外呼）' },
  { action: 'grant.list', why: '列之前先把到期的授予标成过期（写）' },
  { action: 'judgment.report', why: '读报告之前先把攒着的比对记录写进比对库' },
  { action: 'sop-run.files', why: '列文件时给还没算过的文件懒补 sha256 并写回' },
];
