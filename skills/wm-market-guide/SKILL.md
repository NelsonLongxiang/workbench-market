---
name: wm-market-guide
version: 1.6.0
description: 工作台市场（workbench-market）使用指南——agent 经 MCP 面板操作市场与可视化界面（驾驶舱/门户/交付空间/市场的「技能」分类）的完整实践：工具选型、UI/UX token 规范、可视化组件模式、常见坑。当需要通过 MCP 操作工作台、发布自产台、跑 SOP、管技能、搭驾驶舱或排查门户 iframe/代理问题时加载。
---

# 工作台市场使用指南（MCP 面板 × 可视化）

工作台市场 = 单进程 Express+React 应用：/api/* REST · /mcp MCP StreamableHTTP（POST 收 JSON-RPC；GET 给已登录会话挂一条 SSE 流，授予变更即推 `notifications/tools/list_changed`，#1454）· 其余路径托管前端 SPA。

## 一、两条操作面（先选面）

| 面 | 入口 | 适用 |
|---|---|---|
| MCP 面板（推荐给 agent）| /mcp（StreamableHTTP·会话令牌）| 有哪些工具以 `access_info` 的目录为准·幂等·结构化回执；同一个令牌也能走 REST（`/api/mcp-rest`）；授予一变，GET /mcp 挂着流的客户端会收到 tools/list_changed，重新拉 tools/list 即可，不支持的客户端重连 |
| REST | /api/* | 浏览器/脚本直调·部分需要 admin 口令 |

鉴权边界（踩坑过）：远程（非回环）写面走 adminGuard（X-Admin-Token）；loopback 免。本地开发从本机回环地址访问即免口令；远程调用需带令牌。MCP 工具没有能直接删除/回滚的——那两类走 change_requests 人审门（见 §四）。

## 二、怎么找工具（不在这里列清单）

工具的名字和个数会变，这里不逐个列。找、申请、调用的完整做法在技能 `wm-capability-access`，要点：

- `tools/list` 只有你现在能调的；完整目录调 `access_info`，默认只给索引（名字、一行说明、类别 read / write / admin、批没批）。
- 要哪个工具的参数表，按名字取：`access_info {tool: "工具名"}`。
- 没批的用 `access_request` 申请，写清用途；只要一张台就写 `工具@台号`。数据视图的工具必须限定到台，见 `wm-data-views`。
- 结果太大时应答只给引用（`result_ref`），按引用去取。
- MCP 工具没有能直接删除、回滚的：那两类走人审门（`change_request_create` 提请求，人经 REST 批准后才执行，见第四节）。

技能三源聚合（导入器 `scripts/skill-import.mjs` 幂等重跑=漂移升版）：`agents:`（~/.agents/skills·层5）· `dsh:`（~/.dsh/skills·层2 开发运维·2026-10-30 起）· `jf:`（业务角色层·legacy 仅展示）。

## 三、自产台可视化（delivery space 模式·实战验证）

agent 交付件的标准组合（在自产台上实测）：
1. 文件通道：POST /api/apps/:slug/files（multer·单文件 ≤100MB）——2026-10-27 起支持 note 字段（列表返 note/created_by/created_at·PATCH 可更新）+软删（deleted_at 隐+原行留审计）
2. 数据通道：app_data_list（表单/登记记录）·三态说明（缺口/留空/待确认）
3. 变量通道：看板值与定稿常量走 `/api/workbenches/:id/vars`（MCP `workbench_vars_get/set`）——**可视化数据不得写死在页面里**，见 wm-quickstart 的 references/data-layer.md。读写一个台之前先读它的常量 `AGENTS.md`（本台的读写约定，见 wm-quickstart 的 references/workbench-agents.md）
4. 资源路径：页面图/文件引用加 base href="/go/<id>/" 或全用 /go/<id>/ 前缀（门户 iframe 内的相对路径坑）
5. 回铃：表单提交→绑定的 agent 收推送（绑定在 /api/bindings 上，方向 notify；由管理员配）——不再轮询

## 四、发布纪律（血泪）

- 版本号不用自己算：改动合进台仓库的 main 后由管理员 `app_sync`，市场拉 main 的头出下一个版本并记下 commit；同步应答带 `served_version`（同步前在线的版本），要核对就拿它和本次的 diff 比
- 发布门禁（S1 三闸+，`app_sync` 照样执行）：空 content 拒、体积骤降>50% 拒（force 可越）、div 配对拒；另有最多 64 个文件、单台合计 ≤100MB、只收 UTF-8 文本
- 删除/回滚=人审：MCP 只能提 change_requests；人批准才执行
- changelog 归档：version 记录含 changelog 列

## 五、UI/UX token 规范（市场同源）

色值、字号、间距以仓库根 `DESIGN.md` 为唯一事实源（生成 `web/src/tokens.css` 的 `--wm-*` 变量与 `design-tokens.ts`）。自产台在 `<head>` 里引入 `<link rel="stylesheet" href="/design/tokens@1.css">`，颜色只写变量，不抄色值：模板换色时变量跟着换，抄下来的不会。哪个用在哪见 `references/tokens.md`

CSS 类体系（index.css，`.wm-*` 前缀）：驾驶舱 .wm-cockpit-grid+.wm-panel（白底 flex 列）、面板头 .wm-panel-head+.wm-panel-grip（拖拽柄）、侧栏 .wm-sider-collapse、数字 .wm-num/.wm-mono（等宽）、使用条 .wm-use-bar/.wm-use-frame、统计标签 .wm-stat-label

颜色怎么用：主按钮、链接、选中用 `primary`；写字只用 `text`、`text-secondary` 和状态色的 `*-text`，说明文字、图标、没填时的提示也用 `text-secondary`；`text-disabled` 只给停用的。字对底色 4.5:1 以上，大字和图标 3:1 以上

UX 硬规（OA 产品设计规范，属主 2026-12-24，全文在仓库 `docs/04-界面与交互设计.md` 的 4.6）：只为桌面网页设计，1366×768 和浏览器放大到 125% 都好用；从打开到办完只用鼠标，3 到 5 下以内；打字换成选择（日期、人、原因都给现成的点）；鼠标点得中的范围不小于 32×32；一个区域一个主按钮；要紧的操作一直看得见，不藏进悬停；宽表格在自己的容器里横向滚动；点错了能撤回；错误写在那一项旁边并带 role="alert"；没有内容时写一句话和下一步。

## 六、可视化组件模式（驾驶舱面板）

- 面板=react-grid-layout 项（可拖拽·layout_config 存 panel 数组）
- 数据卡：统计卡（label+num+trend，标签用 .wm-stat-label）/ .wm-num 等宽数字（财务/预算场景）
- 状态色：up 用 `success` · down 用 `danger` · 未知用 `neutral`；旁边都有字，不只靠颜色
- 图表：antd/echarts 内置主题；配色从 `primary` 往浅里取，不用彩虹色
- iframe 台（/go/<id>/）：注入 base 或标准绝对前缀（§三.3）

## 七、常见坑（实测）

1. 门户 iframe 白屏：目标 SPA 的绝对路径资产（/assets/*）未被 /go/ 前缀改写→市场根 404。市场侧已三层修（HTML/JS 字面/Vite helper）；自建台用相对路径+base。
2. REST 403 vs MCP 成功：远程写需 X-Admin-Token；README 有鉴权表。
3. 技能安装：skill_install_plan 只出计划（expected sha256+命令），不自动落盘——由人/agent 执行安装。
4. legacy 技能（jf:* versions:0）：仅展示不可装。
5. 上传 500：先确认 multipart 有 file 字段；服务端已统一 400（缺 file）/413（超限）。
6. 删台：人审批准后五步 cascade（市场行→服务 project/volume→物化目录→备份）——不可逆。

## 八、快速上手（三条）

1. 看市场：workbench_summary → workbench_list → use_url（取门户地址）
2. 建台：在台的仓库里改、合进 main → 管理员 app_sync 出新版本；看数类的台先读 `wm-data-views`，不用写页面
3. 跑 SOP：sop_run_start → step_save ×N → sandbox（真执行）→ finish

## 九、品味闭环（taste__* 五工具，2026-10-30 起）

上游 dsh-taste-loop 插件聚合进市场 MCP 面，会话 grants 含对应工具即可用（工具未见=grants 缺授权，找管理席加，每请求直读即时生效）。

- `taste__rules` 查规则与提案状态；`taste__case` 生成确定性案例 ID；`taste__record` 记品味判断；`taste__queue` 看待仲裁/结算看板；`taste__update` 自助规则生命周期
- 快速工作流：判断已有规则 → 直接 record；要立新规则 → 先 taste__case 生成 case → update propose（市场会话经网关密钥已可信，可提案/背书）→ record 记作者判断 → 等其他两个不同 session 盲审（blind）后 endorse 同向 → 域内 effective
- 背书他人提案：**只看 blind 视图**（勿先看非盲 list，会污染独立性）；不认同就回绝，不凑数
- 通道区分：品味判断走 taste__record（记进 ygl-trees kb 不算品味登记）；纯 HTTP 自报身份不能提案/背书
- 详细指南（本地 DSH 会话可载入技能 `taste-loop-guide`；远程 agent 直接读 `taste__update` 工具描述，已内嵌完整工作流）

## 十、数据视图（新台默认走这条）

**工作台以数据视图为主**（属主 2026-11-13 定）：HTML 页面可以有，但不是主要的呈现形式。看数、对数、报表、看板、明细表、台账、简单提报都走数据视图：数据进台自己的数据集，页面由一份视图描述驱动，市场的组件来画，可以挂进驾驶舱；人从市场打开卡片就进视图台页面（`/use/<卡片编号>`）。

- 全部用法在技能 `wm-data-views`：建数据集、四种写入怎么选、查询描述、十二种组件（含依赖图、甘特图、流程图）、上限、出错怎么办，以及现在做到哪一步、权限怎么拿。
- 和自产台（第三节）怎么选：默认数据视图；只有页面有自己的交互流程（多步向导、拖拽编排、画布、富文本编辑）、或要直接调别的系统，数据视图做不到时，才写自产台。拿不准先按数据视图做。
- 数据视图的入口由部署方的开关控制，缺省开着（部署方可设 `off` 关）；关着时这条路用不了，技能里写了入口没开时怎么先把数据集和视图描述验对。
