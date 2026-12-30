/** 市场自己的工具各是干什么的，按用途分成几组：「改授权」照这几组排，拍板卡、谁能做什么也照这里写人话。
 *  名单照 server/src/mcp-tools.ts 的 MCP_TOOLS（台上的那些在 bench-tool-names.ts），漏一个、多一个 scripts/grant-rows-unit.mjs 就红。
 *  每句话是「它能……」后面接的那半句，短到一行能排下几个。 */
/** byOwner：只有登录着的属主本人给得出去（server/src/routes/mcp.ts 的 ownerMustGive），「全部一起」也不带上，要单独给 */
export interface ToolGroup { readonly key: string; readonly title: string; readonly note: string; readonly says: Readonly<Record<string, string>>; readonly byOwner?: true }

/** 给会话授的：一组一行 */
export const TOOL_GROUPS: readonly ToolGroup[] = [
  { key: 'card', title: '工作台', note: '找台、开台、读写台上的变量、登记和下架', says: {
    workbench_list: '看有哪些工作台',
    workbench_summary: '看总数和在线情况',
    use_url: '取工作台的打开地址',
    workbench_vars_get: '读工作台的变量',
    workbench_check: '探一下工作台通不通',
    workbench_vars_set: '写工作台的变量',
    workbench_register: '登记新的工作台',
    workbench_update: '改工作台的设置',
    workbench_unregister: '把工作台下架',
  } },
  { key: 'app', title: '自产台收的东西', note: '人在自产台上交的表单和文件', says: {
    app_data_list: '读交上来的表单',
    app_files_list: '看交上来的文件',
    app_data_submit: '交一条表单',
    app_files_upload: '传一个文件',
    app_sync: '从仓库同步自产台',
  } },
  { key: 'sop', title: '流程', note: '一步一步照着做的流程：看记录、替人跑、上架', says: {
    sop_run_list: '看流程的执行记录',
    sop_run_get: '看一次执行做到哪了',
    sop_run_start: '开始一次执行',
    sop_run_step_save: '填执行里某一步的内容',
    sop_run_sandbox: '在隔离环境里跑一步',
    sop_run_finish: '结束一次执行',
    sop_publish: '把流程上架',
  } },
  { key: 'skill', title: '技能', note: '看版本、下载、发新版；看清单和读正文谁都能用，不用给', says: {
    skill_versions: '看技能有哪几版',
    skill_download: '下载技能',
    skill_install_plan: '看技能怎么装',
    skill_file_put: '传技能的文件',
    skill_publish: '发技能的新版',
  } },
  { key: 'change', title: '变更申请', note: '回滚、删除之前先提的申请，人批了才动', says: {
    change_requests: '看有哪些变更申请',
    change_request_create: '提一个变更申请',
  } },
  { key: 'session', title: '进会话', note: '看各节点的会话、用它自己的名字对会话说一句，或替属主盯会话与按条件加轮数。只有属主本人给得出去，「全部一起」不带它', byOwner: true, says: {
    session_list: '看有哪些会话',
    session_read: '读一个会话说了什么',
    session_watch_list: '看哪些会话在帮人盯着',
    session_say: '用自己的名字说一句',
    session_watch_note: '记下盯会话这一趟看了什么',
    session_watch_add_rounds: '替属主给帮我盯会话加 20 轮',
  } },
  { key: 'lesson', title: '属主的选择和经验', note: '读属主做过的选择，写成经验，再拿后来的选择判它准不准。只有属主本人给得出去，「全部一起」不带它', byOwner: true, says: {
    owner_choice_list: '读属主做过的选择',
    owner_lesson_list: '查属主的经验',
    owner_lesson_write: '把几次选择写成一条经验',
    owner_lesson_judge: '拿后来的选择判经验准不准',
  } },
  { key: 'design', title: '设计规范', note: '页面该怎么做的那一份', says: {
    design_standard: '读设计规范',
  } },
];

/** 不用给，会话都能用 */
export const FREE_TOOL_SAYS: Readonly<Record<string, string>> = {
  access_info: '看自己能用什么',
  access_request: '申请要用的工具',
  invoke: '调用已经登记的能力',
  result_read: '分段读很大的结果',
  skills_list: '看有哪些技能',
  skill_read: '读技能的正文',
  skill_search: '按需求找技能',
  session_draft_put: '把要属主定的事放到他首页',
  session_draft_list: '看放给属主的几件他点了没有',
  session_draft_withdraw: '收回自己放给属主的一件',
  knowledge_tree_search: '搜知识树的领域和名词',
  knowledge_tree_get: '看知识树总览或领域详情',
  knowledge_tree_write: '向知识树写词条、改词条或改领域名',
  knowledge_tree_propose_branch: '提知识树新分叉待审或查审批结果',
};

/** 给不了会话，只凭本人签的代办委托用 */
export const PROXY_TOOL_SAYS: Readonly<Record<string, string>> = {
  ask_list: '看有哪些提问等着答',
  ask_answer: '替本人答一个提问',
  work_list: '看有哪些事项',
  work_get: '看一件事项',
  work_create: '安排一件事',
};

export const MARKET_TOOL_SAYS: Readonly<Record<string, string>> = Object.assign({}, FREE_TOOL_SAYS, PROXY_TOOL_SAYS, ...TOOL_GROUPS.map((g) => g.says));
