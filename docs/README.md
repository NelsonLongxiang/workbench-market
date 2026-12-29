# workbench-market · 文档

本目录是项目的唯一事实来源。结构照 PM-OA 项目模板（`project-templates/oa-project/docs`，模板提交 `124e0924`），2026-12-18 起迁移。属主定的范围是规范、文档结构和开发顺序按模板做，Cordis 架构和现有技术栈不变。先读 01 定任务，从 05 取派工提示词，用 04 评审交互，按 09 记录验收，进度写 12。

| 顺序 | 文档 | 用途 |
|---|---|---|
| 1 | [产品与需求](01-产品与需求.md) | 为什么做、角色与岗位任务、首验范围、非目标 |
| 2 | [架构设计](02-架构设计.md) | Cordis 上下文、分层、目录、入口三步、数据与写入边界 |
| 3 | [开发运行时](03-开发运行时.md) | Node、pnpm、启动与停止、自检、预发、升级冒烟、发版与交接 |
| 4 | [界面与交互设计](04-界面与交互设计.md) | 岗位任务、两种布局取舍、设计 token、反馈与恢复 |
| 5 | [AGENT 引导提示词](05-AGENT引导提示词.md) | 调查、设计评审、退回重做、接入开发、独立复核 |
| 6 | [测试与验证](09-测试与验证.md) | 工程门禁、浏览器回归、人工验收矩阵、判词与证据 |
| 7 | [路线图与进度](12-路线图与进度规划.md) | 里程碑、放行条件、模板迁移进度 |
| 8 | [最小 RSI 演化循环](13-最小RSI演化循环.md) | 稳定后怎么小步演化、什么时候停 |

本仓的约定文件是仓库根的 [CONTRIBUTING.md](../CONTRIBUTING.md)，承担模板里 AGENTS.md 的角色。`.gitignore` 忽略 AGENTS.md 这个名字，原因见[约束系统](productization/09-constraint-system.md)的闸一。红线、东西写在哪、集成分支、提交前检查、开发顺序和操作边界都写在 CONTRIBUTING.md。功能、环境变量和命令清单见 [README](../README.md)。

## 明细附录

- 市场「流程」的[业务流程与工作流程](01-产品与需求.md#在执行前看懂一项流程)、[双层图配置示例](../skills/wm-quickstart/references/sop-fields.md#为一个版本声明双层流程图)、[浏览器验收](09-测试与验证.md#92-浏览器自动化)。

迁移前的文档保留原位，作为各章引用的明细，内容只在一处维护：章节写结论和规则，附录写逐条口径、契约与历史。其他会话、派单和代码注释仍按原路径引用它们，改名或移动前先查引用方。

| 附录 | 归属章节 | 内容 |
|---|---|---|
| [产品化阶段 0](productization/README.md) 的 01、02、15～20 | 01、04 | 产品定义、概念模型、两层组织、渐进开放、席位认人、观察者、报告协议、json-render 借用 |
| 产品化 03、05 | 04 | 驾驶舱 v2 与信息架构、Token v2 |
| 产品化 06、07、08、10、11、13 | 02 | A2A 融合契约与适配层、技术路线、边界与规范、身份与权限、数据库规划 |
| 产品化 09 | 03、09 | 约束系统：路线清单、三道闸、体检表 |
| 产品化 12 | 12 | 实现计划。第零节是各次上线和在做的线 |
| [DESIGN.md](../DESIGN.md)、[页面模式](../design-system/workbench-market/PATTERNS.md) | 04 | 设计 token 的唯一事实源，菜单、骨架、列表、看板等页面模式 |
| [Cordis 客户端外壳第一步](cordis-client-shell-step1.md)、[第二步](cordis-client-shell-step2.md) | 02、04、09 | #1108：浏览器侧 Cordis 根、页面零差异验收与回退 |
| [数据视图](data-views.md)、[给前端的说明](bench-view-frontend.md)、[数据面语义](datastore-and-semantics.md)、[数据集退役围栏](dataset-lifecycle-fence.md) | 01、02、04 | 数据视图、台数据层、数据集生命周期 |
| [报告第 1 步](report-step1.md)、[报告治理](report-governance-capability.md)、[审阅看板](report-review-board.md)、[模板 P0](report-template-p0.md) | 01、02、04 | 报告的规格、接口与试验 |
| [等你拍板·按模板走第一遍](attention-first-pass.md) | 01、04、09、12 | 第一个按模板完整走一遍的页面：现状调查、首验任务、两种布局取舍、验收与切片 |
| [前端交互与产品形态·第一轮研究](ux-product-form.md) | 01、04、09、12 | 生产真实走查的九处卡点、模板的产品形态、三条首验任务、五种页面原型、全景与事项两种布局取舍、用色规则与切片 |
| [图片第 1 步](image-step1.md)、[任务图第 1 步](task-graph-step1.md)、[领域第 1 步](domains-step1.md) | 01、04 | 专题设计稿与实施规格 |
| [工作台事件](workbench-events.md)、[统一待办读取](tasks-read-authority-324.md) | 02 | 事件层、投递与待办的读取范围 |
| [站内账号](local-accounts.md)、[认证中心登录（OIDC）](oidc-login.md)、[席位换令牌](seat-token-exchange.md)、[属主个人令牌](owner-personal-tokens.md)、[URL 登记准入](r3-url-allowlist-design.md)、[判定切换存量差异](judgment-legacy-differences.md) | 02 | 身份、令牌、准入与判定的明细 |
| [启动安全自检](startup-security-self-probe.md)、[升级说明](upgrade-notes.md)、[ADMIN-TOKEN-SETUP.md](../ADMIN-TOKEN-SETUP.md) | 03、09 | 自检表、升级与管理口令 |
| [Docker 与 LayerFS 部署](docker-layerfs-integrated-deployment.md)、[LayerFS 契约 v0](layerfs-service-contract-v0.md)、[v1](layerfs-service-contract-v1.md)、[异机备份与恢复](layerfs-offhost-backup-recovery.md)，以及 `ops-` 开头的三篇排障 | 03 | 部署、文件服务与运维排障 |
| [任务目标的语义验收](task-goal-verify-design.md)、[云端外部复核者](collab-cloud-reviewers.md) | 09 | 接 ygl verify 的验收设计、非作者复核的协作链路与判词写法 |
| [归档](archive/README.md) | 全部 | 已归档或被取代的文档。原位置的一行占位指向这里 |

## 使用约定

- 文档与代码同一提交更新。改了页面、接口或口径，同一个 PR 改对应章节或附录。
- 新写的设计与规范按本目录的章节结构写。附录里已有的逐条口径不搬家，章节里用链接引用。附录并入章节按[归档规则](archive/README.md)做，不首选删除。
- 站内链接用相对路径。改动链接后逐条点开核对，坏链当轮修好。站内链接检查进 CI 是迁移的下一步，见 [12](12-路线图与进度规划.md)。
- 本仓是公开仓。业务场景、真实数据、指标基线、节点与内网信息放在私有仓库，不进 docs。
