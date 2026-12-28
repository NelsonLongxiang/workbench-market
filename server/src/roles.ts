/**
 * 角色声明（阶段六 6b）：角色和权限是声明，人写人审，改动走提交；谁有哪个角色是数据（授予，见 services/grant.ts）。
 *
 * 两层：
 *   · 平台的十个内置预设，写死在这里，不能被覆盖、不能改（要调整就复制成自定义角色，见 services/custom-role.ts）：
 *     owner 属主、admin 系统管理员、management 管理层、member 普通员工、guest 访客、ai-staff AI 员工，
 *     以及领域的四个（docs/domains-step1.md 第三节第 2 小节；docs/report-step1.md 第四节第 2 小节）：area-member 领域成员、area-spec 定规范、area-lead 领域负责人、
 *     area-report 定报告维度，只能带 area:<领域> 范围授予。
 *     id 沿用阶段六 6b 的（admin、member 只改了显示名或升为内置），已有的授予不用动。
 *     原来的 dept-lead 部门负责人随部门清退删了（属主 2026-12-21，docs/domains-step1.md 第六之二节）：库里留着的旧授予引用的角色不存在，
 *     判定跳过它、什么都不给（judgment.ts），起草回 422 role_unknown；领域上要拍板的人用 area-lead。
 *   · 组织角色：仓库里带一份通用的初始集合（dept-member 部门成员）；
 *     配了外部声明文件（WM_ROLES_FILE，JSON）就以它为准，初始集合不再用。外部文件放在仓库外，由部署方维护。
 *
 * 一个角色：{ id, name, includes?: [角色 id], permissions: [{ actions?: [动作], kinds?: [类别], domains?: [动作的域], scope?: 范围 }] }
 *   · id 是 ASCII（小写字母开头，字母、数字、连字符）；name 是给人看的名字。
 *   · 权限按动作列，或者按类别（read、write、decide、admin）整类给；两样可以都写。
 *   · domains 把按类别给的那部分圈在这几个动作的域里（动作名点号前面那段；MCP 工具名都算 mcp-tool 域）。
 *     域分两张清单：SYSTEM_DOMAINS（系统）和 BUSINESS_DOMAINS（业务），每个已登记动作的域都要在其中一张里，
 *     两边都不算的导出快照时报错。系统管理员只有系统域的读写——新长出来的域默认是业务，系统管理员默认看不到。
 *   · 范围通常不写，由授予给；写了的只能比授予更窄（授予时核对）。
 *
 * 范围的写法（库里和声明文件里都是 ASCII，中文只在界面和文档里）：
 *   *（全部）、domain:<名>（一个授权域，即动作名的域）、dept:<部门标识>（一个部门，标识见部门表）、area:<领域标识>（一个领域，标识见领域表；不叫 domain: 是因为 domain: 已经指动作的域）、bench:<slug>（一个台）、sop:<slug>、tool:<名>、self（仅本人创建的）、
 *   object:<不透明标识>（预留给观测层的对象或阶段范围：这里只存、只比相等，不解释含义）。
 *
 * 启动时校验，不合格拒绝启动：形状不对、id 重复、和平台角色同名（id 或名字）、includes 指向不存在的角色、
 * 角色循环包含、类别不认识、引用了不存在的动作、范围写法不对。
 */
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { ANONYMOUS_ACTIONS, askedKind, scopedKind, narrowed, SELF_DECIDED } from './judgment-builtins.ts';

export type Kind = 'read' | 'write' | 'decide' | 'admin';
export const KINDS: readonly Kind[] = ['read', 'write', 'decide', 'admin'];
export type Permission = { actions?: string[]; kinds?: Kind[]; domains?: string[]; scope?: string };
export type RoleDecl = { id: string; name: string; includes?: string[]; permissions: Permission[] };
/** 一个角色展开 includes 之后的全部权限 */
export type RoleView = RoleDecl & {
  platform: boolean; custom: boolean; closure: Permission[]; adminLevel: boolean; decides: boolean;
  /** 带业务域的写（整类给的写碰业务域，或按动作给了普通员工那几个之外的业务写）：授予要业务侧放行，见 approvalOf */
  businessWrite: boolean;
  /** 带业务域的拍板（只对自己的事拍板的不算）：授予要属主放行，见 approvalOf */
  businessDecide: boolean;
};

const ROLE_ID_RE = /^[a-z][a-z0-9-]{0,47}$/;
const ACTION_RE = /^[a-z][a-z0-9-]{0,31}\.[a-z][a-z0-9-]{0,47}$|^[a-z][a-z0-9_]{0,63}$/; // <域>.<动词>，或 MCP 工具名
const SCOPE_RE = /^(\*|self|(domain|bench|sop|tool):[\x21-\x7e]{1,128}|(dept|area):[a-z][a-z0-9-]{0,47}|object:[\x21-\x7e]{1,256})$/;

/**
 * 动作的域：系统那几块（人、角色、授予、设置、MCP 网关、工作台登记、连接、登录……）。进快照（surfaces/actions.json 的 domains），改它要过评审。
 * 不在这里的都算业务——新长出来的域默认是业务，系统管理员默认看不到
 */
export const SYSTEM_DOMAINS: readonly string[] = [
  'a2a', 'a2a-peer', 'access', 'admin', 'admin-token', 'agent-card', 'app', 'auth', 'binding', 'content', 'cookie', 'department',
  'design-token', 'grant', 'health', 'judgment', 'local-account', 'login', 'market', 'mcp', 'portal', 'principal', 'relation', 'remote-allow', 'role', 'setting', 'setup',
  'skill', 'sso', 'stats', 'team', 'type', 'vault', 'workbench',
  // 按人代办委托（#1107）：人把自己的权限托给助理，属授权类，和 grant/principal 同域
  'person-delegations',
];
/** 明确算业务的域。和 SYSTEM_DOMAINS 一起要盖住全部已登记动作的域（扩展的动作另算，都是业务） */
export const BUSINESS_DOMAINS: readonly string[] = [
  'app-data', 'attention', 'change-request', 'cockpit', 'mcp-rest', 'mcp-tool', 'sop', 'sop-run', 'summary', 'task-center', 'tasks', 'work-item', 'work-items',
  // 工作台事件（派单投递的列表、详情、放行、接单回写）：和任务中心、事项同属派活，算业务
  'workbench-event',
  // 各节点上的会话（清单、过程、对它说话）：智能体在做的业务内容，只给属主，系统管理员看不到
  'node-session',
  // 视图台的数据（数据集、视图描述、取数、表单）：台里的业务数据，系统管理员缺省看不到
  'bench-store',
  // 经验库（依据、经验、方法、检查）：公司的业务知识，系统管理员缺省看不到
  'knowledge',
  // 知识树（全团队共养的分叉领域树与年轮总账；元领域维护归管理类）
  'knowledge-tree',
  // 领域和领域规范（规范 15）：规范决定 AI 在这个领域怎么干活，是业务内容，系统管理员缺省看不到
  'area',
  // 报告的维度和模板（第 19 篇）：维度决定一份报告要回答什么，是业务内容，系统管理员缺省看不到
  'report',
];
/** 动作的域：点号前面那段；MCP 工具名（没有点）都算 mcp-tool */
export const domainOf = (action: string): string => (action.includes('.') ? action.slice(0, action.indexOf('.')) : 'mcp-tool');
/** 已登记的动作里，域两边都不算的（导出快照时用；空数组就是都分好了） */
/**
 * 这组权限碰不碰业务：按动作写的看动作的域（不在系统域清单里的都算业务，扩展和清单外新长出来的域也算）；
 * 按类别给的，没圈域就是全部域（当然含业务），圈了域的看其中有没有不在系统域清单里的。
 * 自定义角色碰了业务，建、改都要属主放行：系统管理员缺省看不到业务数据，也不能自己造一个角色把它转给别人。
 */
export function touchesBusiness(perms: readonly Permission[]): boolean {
  const system = new Set(SYSTEM_DOMAINS);
  return perms.some((p) => (p.actions ?? []).some((a) => !system.has(domainOf(a)))
    || ((p.kinds?.length ?? 0) > 0 && (p.domains === undefined || p.domains.some((d) => !system.has(d)))));
}

/**
 * 这组权限给不给业务数据：业务域的读、写、决定（按类别整类给的、或按动作点名的）。「管理」类不算——系统管理员那条不圈域的管理类
 *（台的切版本、删数据这类）不让人看到业务数据。系统管理员不能对给了业务数据的人动手、不能经手这样的授予（admin-tier.ts、services/grant.ts）
 */
export function grantsBusinessData(perms: readonly Permission[]): boolean {
  const system = new Set(SYSTEM_DOMAINS);
  return perms.some((p) => (p.actions ?? []).some((a) => !system.has(domainOf(a)))
    || ((p.kinds ?? []).some((k) => k !== 'admin') && (p.domains === undefined || p.domains.some((d) => !system.has(d)))));
}

/**
 * 这组权限带不带业务域的写：整类给的写，没圈域（就是全部域）或圈的域里有业务域；或者按动作给了业务域的写动作，
 * 普通员工那几个（提需求、补充说明）除外——普通员工、访客这类日常开人的授予不因此多一道放行。
 */
export function writesBusiness(perms: readonly Permission[], catalog: ActionCatalog): boolean {
  const system = new Set(SYSTEM_DOMAINS);
  return perms.some((p) => ((p.kinds ?? []).includes('write') && (p.domains === undefined || p.domains.some((d) => !system.has(d))))
    || (p.actions ?? []).some((a) => catalog.get(a) === 'write' && !system.has(domainOf(a)) && !MEMBER_WRITE_ACTIONS.includes(a)));
}

/**
 * 这组权限带不带业务域的拍板：整类给的决定，没圈域或圈的域里有业务域；或者按动作给了业务域的决定动作。
 * 范围是 self 的（普通员工对自己提的事验收、答复）不算。
 */
export function decidesBusiness(perms: readonly Permission[], catalog: ActionCatalog): boolean {
  const system = new Set(SYSTEM_DOMAINS);
  return perms.some((p) => p.scope !== 'self' && (((p.kinds ?? []).includes('decide') && (p.domains === undefined || p.domains.some((d) => !system.has(d))))
    || (p.actions ?? []).some((a) => catalog.get(a) === 'decide' && !system.has(domainOf(a)))));
}

/**
 * 业务侧：全公司范围的写和决定都有（权限没圈域、没圈范围）——管理层、属主是；只有系统管理员的不是。按权限认，不按角色名。
 * 调用方只拿范围是 * 的生效授予的角色来问。
 */
export function isBusinessSide(perms: readonly Permission[]): boolean {
  const open = perms.filter((p) => p.domains === undefined && (p.scope === undefined || p.scope === '*'));
  return open.some((p) => (p.kinds ?? []).includes('write')) && open.some((p) => (p.kinds ?? []).includes('decide'));
}

/**
 * 一条授予谁能放行，三档（说法给页面原样显示）：
 *   · owner：管理员级的（属主、系统管理员、带管理类的），或带业务拍板的（管理层、部门负责人，范围不论）——要属主；
 *   · business：带业务写、不带业务拍板的（部门成员、AI 员工这类）——要业务侧（管理层或属主）；
 *   · admin：只带业务读、或不碰业务的（普通员工、访客、只碰系统域的）——管理员即可，日常开人一步完成。
 * 第二、三档的放行人要是认出来的人（或本机命令行，见 services/grant.ts）；管理口令不算数。
 */
export type Approval = 'owner' | 'business' | 'admin';
export const APPROVAL_TEXT: Readonly<Record<Approval, string>> = {
  owner: '只有属主能放行', business: '要管理层或属主放行', admin: '管理员即可放行',
};
export const approvalOf = (v: Pick<RoleView, 'adminLevel' | 'businessWrite' | 'businessDecide'>): Approval =>
  (v.adminLevel || v.businessDecide ? 'owner' : v.businessWrite ? 'business' : 'admin');

export function unclassifiedDomains(actions: Iterable<string>): string[] {
  const known = new Set([...SYSTEM_DOMAINS, ...BUSINESS_DOMAINS]);
  return [...new Set([...actions].map(domainOf))].filter((d) => !known.has(d)).sort();
}

/**
 * 界面上的各大块（「谁能做什么」的角色矩阵按它分行）：每个动作的域归且只归一块，每块里的域要么全是系统的、要么全是业务的。
 * 矩阵由服务端从角色定义算（roleMatrix），前端不自己拼
 */
export const BLOCKS: readonly { key: string; name: string; domains: readonly string[] }[] = [
  { key: 'overview', name: '全景', domains: ['cockpit', 'summary'] },
  { key: 'work', name: '事项与对话', domains: ['change-request', 'sop', 'sop-run', 'task-center', 'tasks', 'work-item', 'work-items', 'workbench-event'] },
  // 各节点的会话（routes/node-sessions.ts）：只认属主的收窄动作（judgment-builtins.ts 的 NARROWED），单独一行，看得出只有属主能看、能说
  { key: 'session', name: '各节点的会话', domains: ['node-session'] },
  { key: 'attention', name: '关注', domains: ['attention'] },
  { key: 'bench-data', name: '工作台数据', domains: ['app-data', 'bench-store', 'mcp-rest', 'mcp-tool'] },
  { key: 'knowledge', name: '经验库', domains: ['knowledge', 'knowledge-tree'] },
  // 领域（规范 15）：业务域，单独一块（团队那一块全是系统域，混进去会让一块里系统、业务掺着）
  { key: 'area', name: '领域', domains: ['area', 'report'] },
  { key: 'team', name: '团队与 AI 员工', domains: ['binding', 'department', 'principal', 'relation', 'team'] },
  { key: 'access', name: '权限与角色', domains: ['access', 'admin', 'admin-token', 'grant', 'judgment', 'person-delegations', 'role', 'setup'] },
  { key: 'system', name: '系统与节点', domains: ['a2a', 'a2a-peer', 'agent-card', 'app', 'auth', 'content', 'cookie', 'design-token', 'health', 'local-account', 'login', 'market', 'mcp', 'portal', 'remote-allow', 'setting', 'skill', 'sso', 'stats', 'type', 'vault', 'workbench'] },
];
export const MATRIX_KINDS: readonly { key: Kind; name: string }[] = [
  { key: 'read', name: '看' }, { key: 'write', name: '做' }, { key: 'decide', name: '拍板' }, { key: 'admin', name: '管理' },
];
/** 格子：all 全部；scoped 范围内（范围由授予给）；some 部分动作；self 只限自己的；none 不能；na 这一块没有这一类动作 */
export type Cell = 'all' | 'scoped' | 'some' | 'self' | 'none' | 'na';
/** 范围由授予给的预设：AI 员工、访客、领域的四个（矩阵里显示「范围内」） */
export const SCOPED_PRESETS: readonly string[] = ['ai-staff', 'guest', 'area-member', 'area-spec', 'area-lead', 'area-report'];

/** 领域的四个预设：只能带 area:<领域> 范围授予（services/grant.ts 核） */
export const AREA_PRESETS: readonly string[] = ['area-member', 'area-spec', 'area-lead', 'area-report'];
/** 定规范（硬规则：只认属主和持本领域 area-spec 授予的人，见 judgment.ts 的 areaVerdict） */
export const AREA_SPEC_ACTION = 'area.spec-set';
/** 定报告维度（建维度、发模板、复核、移指针、撤；docs/report-step1.md 第四节）：和定规范同一种硬规则，只认属主和持本领域 area-report 授予的人 */
export const REPORT_DIMENSION_SET = 'report.dimension-set';
/**
 * 硬规则动作 → 只认的角色：领域范围上，只有角色正好是这个的授予算数，别的角色哪怕权限覆盖了也不算（judgment.ts 的 areaVerdict）。
 * 和 judgment-builtins.ts 的 NARROWED 里这两个动作的 scopedHolder 是同一份口径
 */
export const AREA_HARD_HOLDERS: Readonly<Record<string, string>> = { [AREA_SPEC_ACTION]: 'area-spec', [REPORT_DIMENSION_SET]: 'area-report' };
/** 动作按领域判（judgment.ts 的 areaVerdict，范围 area:<领域>）的域：领域本身，和属于领域的报告维度。矩阵和 scripts/role-matrix-judgment-test.mjs 共用这一份 */
export const AREA_VERDICT_DOMAINS: readonly string[] = ['area', 'report'];
/**
 * 领域负责人专有的动作（docs/domains-step1.md 第三节第 2 小节、第七节第 8 条）：过目放行、改派、批本领域的接入申请。
 * 第 1 步用恒为假的 refine 挂在 POST /api/areas/:id/retire 上登记（routes/areas.ts），先让角色能引用，路由上还走不到
 */
export const AREA_LEAD_ACTIONS: readonly string[] = ['area.release', 'area.reassign', 'area.access-approve'];
/** 过渡期按部门问的动作（judgment-builtins.ts 的 ASKED）：area-member 一并带上，第 1 步 PR3 起数据视图的台、经验库按领域问时生效 */
const AREA_MEMBER_TRANSITIONAL: readonly string[] = [
  'bench-store.bench-list', 'bench-store.bench-create', 'bench-store.dataset-define', 'bench-store.dataset-list', 'bench-store.rows-write', 'bench-store.query',
  'bench-store.form-submit', 'bench-store.render', 'bench-store.snapshot-list', 'bench-store.snapshot-take', 'bench-store.snapshot-restore', 'bench-store.view-get',
  'bench-store.view-put', 'bench-store.view-versions', 'bench-store.view-diff', 'bench-store.view-rollback', 'bench-store.log-list', 'bench-store.mcp-list',
  'bench-store.mcp-grant', 'bench-store.mcp-decide', 'knowledge.read',
  // 报告（报告第 1 步 PR B）：绑模板、生成、读
  'bench-store.report-bind', 'bench-store.report-generate', 'bench-store.report-read', 'bench-store.report-respond',
];
/**
 * 这组权限覆不覆盖定规范（含定报告维度）、负责人专有的动作（按权限覆盖判，不按角色名）：带 area: 范围时，起草、放行都只有属主。
 * 定报告维度和定规范同类（模板决定 AI 在这个维度上怎么交代），算进 spec
 */
export function coversAreaPower(closure: readonly Permission[]): { spec: boolean; lead: boolean } {
  const hit = (a: string) => { const r = permits(closure, a, 'decide'); return r.covers || r.scoped; };
  return { spec: hit(AREA_SPEC_ACTION) || hit(REPORT_DIMENSION_SET), lead: AREA_LEAD_ACTIONS.some(hit) };
}

/** 一个角色（展开之后的权限）覆不覆盖这个动作：统一判定（judgment.ts）和矩阵共用这一处。只有范围不写或 * 的权限算覆盖 */
export function permits(closure: readonly Permission[], action: string, kind: Kind): { covers: boolean; scoped: boolean } {
  let scoped = false;
  for (const p of closure) {
    // 按类别给的，写了 domains 就只算这几个域里的动作
    const hit = ((p.kinds ?? []).includes(kind) && (!p.domains || p.domains.includes(domainOf(action)))) || (p.actions ?? []).includes(action);
    if (!hit) continue;
    if (p.scope === undefined || p.scope === '*') return { covers: true, scoped: false };
    scoped = true;
  }
  return { covers: false, scoped };
}

/**
 * 一个角色在各大块 × 四类上的格子。从统一判定的同一套规则推，不另写一份（只管角色带来的能力）：
 *   · 每一格看这一块里登记成这一类的动作，逐个问「这个角色的授予能不能让判定放行」：
 *       问判定用的类别照 judgment-builtins.ts 的 ASKED（数据视图的台读也按「写」问）；覆盖与否用 permits（和 judge 同一处）；
 *   · 授予的范围由部门给的角色（部门负责人、AI 员工、访客这几个预设，和组织角色）：judge 只认范围「全部」的授予，
 *     所以只在按范围问的动作（ASKED 里 scoped 不是 null）上算「范围内」，别的动作上不算；
 *   · 「只限自己的」：范围 self 的权限 judge 不认，只在按关系对自己的事拍板的那几个动作（SELF_DECIDED）上算；
 *   · 匿名也能做的底（ANONYMOUS_ACTIONS）：判定里登录的人都能做，每个角色都算放行；
 *     只认「是人」的收窄动作：任何启用的人都能做，能授予人的角色都算放行（只授予非人的 AI 员工不算）；只认属主的收窄动作只在属主那一行算。
 * 格子：全部动作都放行 all；部分 some；只在授予的范围内 scoped；只限自己的 self；都不行 none；这一块没有这一类（计入的）动作 na
 */
export function roleMatrix(role: { id: string; closure: readonly Permission[]; platform?: boolean; custom?: boolean }, catalog: ActionCatalog): Record<string, Record<Kind, Cell>> {
  const byDept = SCOPED_PRESETS.includes(role.id) || (role.platform === false && role.custom === false);
  const selfPerm = (kind: Kind, action: string) => role.closure.some((p) => p.scope === 'self' && (p.kinds ?? []).includes(kind) && (!p.domains || p.domains.includes(domainOf(action))));
  const out: Record<string, Record<Kind, Cell>> = {};
  for (const b of BLOCKS) {
    const row = {} as Record<Kind, Cell>;
    for (const k of KINDS) {
      let n = 0, full = 0, scoped = 0, self = 0;
      for (const [a, declared] of catalog) {
        if (declared !== k || !b.domains.includes(domainOf(a))) continue;
        n++;
        const narrow = narrowed(a);
        if (narrow) {
          if ((narrow.only.includes('person') && !NON_PERSON_ONLY_ROLES.includes(role.id)) || (narrow.only.includes('owner') && role.id === 'owner')) full++;
          // 收窄动作另认的「持本领域这个角色」（定规范认 area-spec）：在那个角色那一行算「范围内」
          else if (narrow.scopedHolder === role.id) scoped++;
          continue;
        }
        if (ANONYMOUS_ACTIONS.includes(a)) { full++; continue; }
        if (byDept) {
          // 范围由授予给的角色（领域的预设、组织角色、部门负责人、AI 员工、访客）：部门清退以后范围只剩 area:<领域> 这一种。
          // 领域自己的动作按 areaVerdict（范围正好是 area:<领域>、权限覆盖就认，定规范这类硬规则在上面 narrowed 那一段）；
          // 数据视图的台、经验库那些按范围问的动作，scopedVerdict 认 area:<领域>，按 ASKED 的 scoped 类别算。
          // 原来组织角色带的是 dept:<部门>，领域的动作不认 dept:，所以只数台和经验库；改带 area: 之后领域那一块也要数，矩阵才和判定一致
          const sk = scopedKind(a);
          if (AREA_VERDICT_DOMAINS.includes(domainOf(a)) ? permits(role.closure, a, k).covers : sk !== null && permits(role.closure, a, sk).covers) scoped++;
          continue;
        }
        const ak = askedKind(a, k);
        if (permits(role.closure, a, ak).covers) full++;
        else if (SELF_DECIDED.includes(a) && selfPerm(ak, a)) self++;
      }
      row[k] = n === 0 ? 'na' : full === n ? 'all' : full > 0 ? 'some' : scoped > 0 ? 'scoped' : self > 0 ? 'self' : 'none';
    }
    out[b.key] = row;
  }
  return out;
}

/** 卡片上的四句白话：能看什么、能做什么、能拍什么板、不能做什么（从格子生成） */
export function matrixSummary(cells: Record<string, Record<Kind, Cell>>): { see: string; do: string; decide: string; cannot: string } {
  const WORD: Record<Cell, string> = { all: '全部', scoped: '范围内', some: '部分', self: '只限自己的', none: '', na: '' };
  const has = (c: Cell) => c !== 'none' && c !== 'na';
  const line = (k: Kind) => {
    const parts = BLOCKS.filter((b) => has(cells[b.key][k])).map((b) => `${b.name}（${WORD[cells[b.key][k]]}）`);
    return parts.length ? parts.join('、') : '无';
  };
  const cannot = MATRIX_KINDS.filter((k) => BLOCKS.every((b) => !has(cells[b.key][k.key]))).map((k) => k.name);
  const noBlocks = BLOCKS.filter((b) => MATRIX_KINDS.every((k) => !has(cells[b.key][k.key]))).map((b) => b.name);
  return {
    see: `能看：${line('read')}`,
    do: `能做：${line('write')}；能管：${line('admin')}`,
    decide: `能拍板：${line('decide')}`,
    cannot: [cannot.length ? `一律不能${cannot.join('、')}` : '', noBlocks.length ? `碰不到${noBlocks.join('、')}` : ''].filter(Boolean).join('；') || '没有整块碰不到的',
  };
}

/** 普通员工能写的：提需求、补充说明——开建 run、保存一步、完成、交附件，往台里提交数据和文件 */
export const MEMBER_WRITE_ACTIONS: readonly string[] = [
  'app-data.submit', 'app-data.upload', 'knowledge-tree.branch-create', 'knowledge-tree.knowledge-write', 'sop-run.file-refs', 'sop-run.file-upload', 'sop-run.finish', 'sop-run.save', 'sop-run.start',
];

/**
 * 平台的内置预设（十个）：不能被外部声明覆盖，不能改，只能复制成自定义角色。
 * 这些定义在阶段六切换（6d）之前不生效：放不放行照旧由各处的旧守卫决定，判定只算结论、和旧的比
 */
export const PLATFORM_ROLES: readonly RoleDecl[] = [
  { id: 'owner', name: '属主', permissions: [{ kinds: ['read', 'write', 'decide', 'admin'] }] },
  // 系统管理员：系统域的读写管；各处的「管理」类动作（台的切版本、删数据这类）也给；业务数据的读写没有；不拍业务的板
  { id: 'admin', name: '系统管理员', permissions: [{ kinds: ['read', 'write', 'admin'], domains: [...SYSTEM_DOMAINS] }, { kinds: ['admin'] }] },
  // 管理层：全公司的读、写、决定；不管系统
  // 驾驶舱的建、改、删是「管理」类（别的读写角色不会顺带拿到），只在这里点名给管理层（统筹 2026-11-12；cockpit-access.ts）
  { id: 'management', name: '管理层', permissions: [{ kinds: ['read', 'write', 'decide'] }, { actions: ['cockpit.create', 'cockpit.update', 'cockpit.delete'] }] },
  // 普通员工：看；写只给提需求、补充说明那几个；决定只给自己的事（验收、答复自己提的）
  { id: 'member', name: '普通员工', permissions: [{ kinds: ['read'] }, { actions: [...MEMBER_WRITE_ACTIONS] }, { kinds: ['decide'], scope: 'self' }] },
  // 访客只靠点名的资源范围授予，而且授予必须有期限（services/grant.ts）
  { id: 'guest', name: '访客', permissions: [] },
  // AI 员工：只授予非人主体（席位），读写范围由授予给（责任范围）；决定类永远不给（决定只认人）
  { id: 'ai-staff', name: 'AI 员工', permissions: [{ kinds: ['read', 'write'] }] },
  // 领域（规范 15 第五节）：对某领域有授予的人在这个领域触发、验收；定规范单独授予；负责人另加过目放行、改派、批接入，不含定规范。
  // 三个都只能带 area:<领域> 范围；带决定类，只有属主放行，不授予非人主体
  { id: 'area-member', name: '领域成员', permissions: [{ actions: ['area.list', 'area.read', 'area.spec-list', 'area.spec-read', 'area.trigger', 'area.accept', ...AREA_MEMBER_TRANSITIONAL] }] },
  { id: 'area-spec', name: '定规范', permissions: [{ actions: ['area.spec-list', 'area.spec-read', AREA_SPEC_ACTION] }] },
  { id: 'area-lead', name: '领域负责人', includes: ['area-member'], permissions: [{ actions: [...AREA_LEAD_ACTIONS] }] },
  // 定报告维度（docs/report-step1.md 第四节第 2 小节）：和定规范一样单独授予，不随领域负责人一起给（属主 2026-11-21）
  { id: 'area-report', name: '定报告维度', permissions: [{ actions: ['report.dimension-list', 'report.dimension-read', REPORT_DIMENSION_SET] }] },
];

/** 只能授予非人主体的预设、只能授予人的预设 */
export const NON_PERSON_ONLY_ROLES: readonly string[] = ['ai-staff'];
/** 访客：授予必须有期限 */
export const EXPIRY_REQUIRED_ROLES: readonly string[] = ['guest'];

/** 通用的组织角色初始集合（名字通用，不含业务）。部门是哪个，由授予的范围（dept:<部门标识>）给；部门标识就是部门表里的标识 */
export const INITIAL_ORG_ROLES: readonly RoleDecl[] = [
  { id: 'dept-member', name: '部门成员', permissions: [{ kinds: ['read', 'write'] }] },
];

/** 范围的写法对不对 */
export const scopeOk = (s: unknown): s is string => typeof s === 'string' && SCOPE_RE.test(s);

/** 权限里的范围 inner 是否在授予的范围 outer 之内（不写、self 总在之内；其余只有 * 包含一切，别的只认相等） */
export function scopeWithin(inner: string | undefined, outer: string): boolean {
  return inner === undefined || inner === 'self' || outer === '*' || inner === outer;
}

/** 动作清单：动作名到类别。校验「引用了不存在的动作」和判断管理员级、决定类时用 */
export type ActionCatalog = Map<string, Kind>;

function fail(msg: string): never { throw new Error(`角色声明：${msg}`); }

export function checkShape(raw: unknown, where: string): RoleDecl {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(`${where} 不是对象`);
  const r = raw as Record<string, unknown>;
  for (const k of Object.keys(r)) if (!['id', 'name', 'includes', 'permissions'].includes(k)) fail(`${where} 有不认识的键 ${k}`);
  if (typeof r.id !== 'string' || !ROLE_ID_RE.test(r.id)) fail(`${where} 的 id「${String(r.id)}」不对：小写字母开头，字母、数字、连字符`);
  const id = r.id;
  if (typeof r.name !== 'string' || !r.name.trim() || r.name.length > 64 || /[\x00-\x1f\x7f]/.test(r.name)) fail(`${id} 的 name 要是 1～64 个字符的文字`);
  if (r.includes !== undefined && (!Array.isArray(r.includes) || r.includes.some((x) => typeof x !== 'string' || !ROLE_ID_RE.test(x)))) fail(`${id} 的 includes 要是角色 id 的数组`);
  if (!Array.isArray(r.permissions)) fail(`${id} 的 permissions 要是数组`);
  const permissions = (r.permissions as unknown[]).map((p, i) => {
    if (!p || typeof p !== 'object' || Array.isArray(p)) fail(`${id} 的第 ${i + 1} 条权限不是对象`);
    const q = p as Record<string, unknown>;
    for (const k of Object.keys(q)) if (!['actions', 'kinds', 'domains', 'scope'].includes(k)) fail(`${id} 的第 ${i + 1} 条权限有不认识的键 ${k}`);
    if (q.domains !== undefined && (!Array.isArray(q.domains) || q.domains.length === 0 || q.domains.some((d) => typeof d !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(d)))) fail(`${id} 的第 ${i + 1} 条权限的 domains 要是动作域的数组`);
    if (q.domains !== undefined && !(q.kinds as unknown[] | undefined)?.length) fail(`${id} 的第 ${i + 1} 条权限写了 domains，要和 kinds 一起用（圈的是按类别给的那部分）`);
    if (q.actions !== undefined && (!Array.isArray(q.actions) || q.actions.some((a) => typeof a !== 'string' || !ACTION_RE.test(a)))) fail(`${id} 的第 ${i + 1} 条权限的 actions 写法不对`);
    if (q.kinds !== undefined && (!Array.isArray(q.kinds) || q.kinds.some((k) => !(KINDS as readonly unknown[]).includes(k)))) fail(`${id} 的第 ${i + 1} 条权限的 kinds 只能是 ${KINDS.join('、')}`);
    if (!(q.actions as unknown[] | undefined)?.length && !(q.kinds as unknown[] | undefined)?.length) fail(`${id} 的第 ${i + 1} 条权限既没有 actions 也没有 kinds`);
    if (q.scope !== undefined && !scopeOk(q.scope)) fail(`${id} 的第 ${i + 1} 条权限的范围「${String(q.scope)}」写法不对`);
    return { ...(q.actions ? { actions: [...q.actions as string[]] } : {}), ...(q.kinds ? { kinds: [...q.kinds as Kind[]] } : {}), ...(q.domains ? { domains: [...q.domains as string[]] } : {}), ...(q.scope !== undefined ? { scope: q.scope as string } : {}) };
  });
  return { id, name: r.name, ...(r.includes ? { includes: [...r.includes as string[]] } : {}), permissions };
}

/** 读外部声明文件：{ "roles": [ … ] }。路径要绝对，文件要在、要是合法 JSON */
export function readRolesFile(path: string): unknown[] {
  if (!isAbsolute(path)) fail(`WM_ROLES_FILE 要是绝对路径：${path}`);
  if (!existsSync(path)) fail(`WM_ROLES_FILE 指向的文件不存在：${path}`);
  let doc: unknown;
  try { doc = JSON.parse(readFileSync(path, 'utf8')); } catch (e) { fail(`WM_ROLES_FILE 不是合法的 JSON：${(e as Error).message}`); }
  if (!doc || typeof doc !== 'object' || !Array.isArray((doc as { roles?: unknown }).roles)) fail('声明文件要是 { "roles": [ … ] }');
  for (const k of Object.keys(doc as object)) if (k !== 'roles') fail(`声明文件有不认识的键 ${k}`);
  return (doc as { roles: unknown[] }).roles;
}

/**
 * 已清退的内置预设 id：库里可能还留着引用它们的旧授予（判定跳过、什么都不给）。谁都不能再用这个 id 声明角色——
 * 声明文件、自定义角色都不行，否则那些旧授予会凭空带上新角色的权限。
 */
export const RETIRED_ROLE_IDS: ReadonlyMap<string, string> = new Map([
  ['dept-lead', '部门负责人随部门清退删了（属主 2026-12-21，docs/domains-step1.md 第六之二节）'],
]);
export function retiredRoleText(id: string): string | null {
  const why = RETIRED_ROLE_IDS.get(id);
  return why ? `角色 id ${id} 已经清退：${why}。库里可能还留着引用它的旧授予，重新声明会让这些旧授予带上新角色的权限。改法：换一个 id` : null;
}

/**
 * 校验并展开：平台角色 + 组织角色（外部的，或者初始集合）。任何一处不合格就抛错（调用方拒绝启动）。
 * catalog 给了就核对引用的动作都在里面，并据此判断管理员级、决定类（按动作的类别）。
 */
export function buildRoles(orgRaw: readonly unknown[], catalog: ActionCatalog, customIds: ReadonlySet<string> = new Set()): Map<string, RoleView> {
  const platform = PLATFORM_ROLES.map((r) => checkShape(r, `平台角色 ${r.id}`));
  const org = orgRaw.map((r, i) => checkShape(r, `第 ${i + 1} 个组织角色`));
  const platformIds = new Set(platform.map((r) => r.id)), platformNames = new Set(platform.map((r) => r.name));
  const all = new Map<string, RoleDecl>();
  for (const r of platform) all.set(r.id, r);
  for (const r of org) {
    if (platformIds.has(r.id) || platformNames.has(r.name)) {
      fail(`组织角色 ${r.id}（${r.name}）和平台内置预设同名（内置预设的 id：${[...platformIds].join('、')}；名字：${[...platformNames].join('、')}），平台的预设不能被覆盖。`
        + `改法：在声明文件（WM_ROLES_FILE）里把这个角色改个 id 和名字，或者删掉它改用内置预设（存量授予引用的是 id，改了 id 要同时迁授予）`);
    }
    const retired = retiredRoleText(r.id);
    if (retired) fail(retired);
    if (all.has(r.id)) fail(`角色 id 重复：${r.id}`);
    all.set(r.id, r);
  }
  for (const r of all.values()) {
    for (const inc of r.includes ?? []) if (!all.has(inc)) fail(`${r.id} 包含的角色 ${inc} 不存在`);
    for (const p of r.permissions) for (const a of p.actions ?? []) if (!catalog.has(a)) fail(`${r.id} 引用的动作 ${a} 不存在`);
  }
  // 展开 includes，顺带查循环
  const closures = new Map<string, Permission[]>();
  const visiting = new Set<string>();
  const expand = (id: string, path: string[]): Permission[] => {
    const done = closures.get(id);
    if (done) return done;
    if (visiting.has(id)) fail(`角色循环包含：${[...path, id].join(' → ')}`);
    visiting.add(id);
    const r = all.get(id)!;
    const out = [...r.permissions];
    for (const inc of r.includes ?? []) out.push(...expand(inc, [...path, id]));
    visiting.delete(id);
    closures.set(id, out);
    return out;
  };
  const views = new Map<string, RoleView>();
  for (const r of all.values()) {
    const closure = expand(r.id, []);
    const kindsIn = new Set<Kind>();
    for (const p of closure) { for (const k of p.kinds ?? []) kindsIn.add(k); for (const a of p.actions ?? []) { const k = catalog.get(a); if (k) kindsIn.add(k); } }
    views.set(r.id, { ...r, platform: platformIds.has(r.id), custom: customIds.has(r.id), closure, adminLevel: r.id === 'owner' || r.id === 'admin' || kindsIn.has('admin'), decides: kindsIn.has('decide'), businessWrite: writesBusiness(closure, catalog), businessDecide: decidesBusiness(closure, catalog) });
  }
  return views;
}

/** 启动时读配置：WM_ROLES_FILE 设了就读外部文件，没设用初始集合。只读这一次 */
export function orgRolesFromConfig(env: NodeJS.ProcessEnv = process.env): { source: 'file' | 'initial'; roles: readonly unknown[] } {
  const path = env.WM_ROLES_FILE;
  if (path === undefined || path === '') return { source: 'initial', roles: INITIAL_ORG_ROLES };
  return { source: 'file', roles: readRolesFile(path) };
}
