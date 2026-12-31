# skills 目录（仓库内技能源）
| wm-report-governance | 报告治理提案、复核与激活、绑定停用和重绑。 |
| wm-reports | 编写 v2/v3 报告模板、映射数据槽、生成与回应冻结报告。 |

市场自有技能的**仓库内单一事实源**——发布链以此为准（`.agents/skills` 为本机装载面·两处同步）。

| 技能 | 用途 |
|---|---|
| wm-usage | 如何使用市场（用户视角 5 分钟）|
| wm-quickstart | 快速开始构建（builder 视角 15 分钟）|
| wm-market-guide | 深度参考（UI/UX token、自产台、坑；工具不逐个列，以 `access_info` 的目录为准，怎么找见 wm-capability-access）|
| wm-data-views | 数据视图：不写 HTML 建台——建数据集、更新数据、写视图描述、十二种组件（含依赖图、甘特图、流程图）、上限、出错怎么办。例子由 `scripts/skill-data-views-examples-test.mjs` 用真实现逐个跑（CI），代码改了技能没跟上会红 |
| wm-capability-access | 能力接入：目录 → 按名字取参数表 → 申请 → MCP / REST 调用；大结果的引用怎么取。REST 从拿令牌到传文件、取文件的完整写法在 [references/rest.md](wm-capability-access/references/rest.md)。例子由 `scripts/skill-capability-access-examples-test.mjs` 在隔离实例上逐个真跑（CI），代码改了技能没跟上会红 |
| wm-knowledge-tree | 知识树：碰到团队名词先查，旧解释过时就改，放错枝、说重了就收拢，通用概念就写，想长新枝就提请，已有的写编号就能迁进来，没批之前能撤回；说明 409、锁定、同名、已被取代、待审与「很像」的应答怎么处理。例子由 `scripts/skill-knowledge-tree-examples-test.mjs` 在隔离实例上逐个真跑（CI），代码改了技能没跟上会红 |

## 市场技能聚合（三源·`node scripts/skill-import.mjs` 幂等重跑=漂移自动升版）

| 源（环境变量覆盖） | slug 前缀 | 层 | 说明 |
|---|---|---|---|
| `~/.agents/skills`（`SKILL_SRC_A`） | `agents:` | 5 AI 原生运营 | 用户装载面 |
| `~/.dsh/skills`（`SKILL_SRC_C`） | `dsh:` | 2 开发运维 | DSH 平台技能（2026-10-30 起·WM-SKILL-SRC-LAYER-1） |
| `jf-tech-expert-agents`（`SKILL_SRC_B`） | `jf:` | 1 业务角色 | 遗产只登记不快照 |

无 frontmatter 目录跳过并记 `tmp/skill-import-report.json`；设 `DATA_DIR` 可隔离试跑（快照随 DATA_DIR 落位，不碰产库）。冒烟：`node scripts/skill-import-smoke.mjs`（隔离实例 15 判据）。

## 更新流程
1. 改本目录 → PR → 合并
2. 同步 `.agents/skills/<name>`（本机装载）
3. `node scripts/skill-import.mjs` 入市场库
