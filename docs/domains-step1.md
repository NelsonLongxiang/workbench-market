# 领域 · 第 1 步实施规格

> **现状（2026-12-24）**：已上线。服务端 #877、#893、#912、#913、#918，页面 #915，2026-11-20～11-21 合入；代码在 `server/src/routes/areas.ts`、`server/src/services/area.ts`。部门在 2026-12-21 整个清退，下文讲「部门迁成领域」的部分是当时的过渡，现在没有这些接口了。

> 只写规格，不写代码。设计见 [15 · 两层组织](productization/15-two-layer-org.md) 第六节「实现顺序」的第 1 步；和 [14](productization/14-team-and-assignment.md) 冲突的地方以 15 为准。
> 第 1 步要等 Odoo 下线和登录持久化合进 main 才写代码（人和授予要先落在站内账号上）。代码开工前，以那时的 main 重核第四节列的文件和函数。
> 第 1 步是身份与权限类改动，按 CONTRIBUTING 红线先验后合，附对抗组、先红后绿，加启动自检。
>
> **2026-11-18 按属主更正改过：**「有团队就一定会有负责人。」负责人不删，迁成领域负责人（新角色 `area-lead`）。改动在第一节第 4 条、「不做」（成员分配给员工也保留）、第二节第 3 小节第 2 条、第三节的角色表和放行、第六节的旧对象表；见 [15](productization/15-two-layer-org.md) 开头第 3 条。
>
> **2026-11-20 按统筹裁定改过**（第 1 步开工前，验收席预备时发现的四处缺口）：第二节第 1 小节「收回最后一位负责人」和第 2 小节起草条件、第三节 `area.retire` 一行和第 3 小节、第四节两行旧字样、第五节用例 15、28、29 和第 2 小节、第七节第 5～8 条。实现拆成五个 PR，见第八节。

## 一、这一步做什么、不做什么

**做：**

1. 领域表；领域规范，版本化（版本不可改，另有一个生效指针）。
2. 授予范围支持「域:<领域>」，库里写成 `area:<领域标识>`（见第二节第 2 条为什么不叫 `domain:`）。
3. 三个动作分开登记：触发、验收、定规范。定规范单独授予，只有属主能放行。
4. 迁移：现有部门转成领域，部门负责人转成该领域**负责人**（`area-lead`）的授予草稿，属主放行后生效。旧数据只读保留、不删。
5. 按部门判权的两处（数据视图的台、经验库）改成按领域判，过渡期新旧范围都认。

**不做（后面几步）：**

- 任务带领域、按领域规范判断归属（第 2 步）；
- 领域对应 a2a-net 团队、名册带领域标识（第 3 步）；
- 按领域展示的页面（第 4 步）；
- 删除部门这个旧对象（第 5 步）。负责人不删，迁成领域负责人；成员分配给员工保留（都是属主 11-18 定的）。

## 二、数据

### 1. 表

三张新表，写法照 [13 · 数据库](productization/13-database-plan.md) 的「两边都认」的子集，要能原样搬到 PostgreSQL：

- 时间一律是毫秒整数，由代码给，不在 SQL 里取（不用 `datetime('now')`、`unixepoch()`）；
- 不用 `GLOB`、`AUTOINCREMENT`、`INSERT OR REPLACE`；
- 主键用自然键或复合键；
- 「不能改、不能删」的规则两边各写一个触发器，成对登记、成对测试。

**`areas`（领域）**

| 列 | 类型 | 说明 |
|---|---|---|
| `id` | TEXT 主键 | 领域标识，`^[a-z][a-z0-9-]{0,47}$`（和部门标识同一套写法，迁移时原样沿用） |
| `name` | TEXT 非空 | 给人看的名字 |
| `status` | TEXT | `pending-lead` / `active` / `retired`。`pending-lead`：还没有生效的领域负责人，见下面「每个领域至少一位负责人」；撤了的只读，不删 |
| `spec_version` | INTEGER，可空 | 生效指针：现在生效的规范版本号；没有规范时为空 |
| `team_host`、`team` | TEXT，缺省空串 | 对应的 a2a-net 团队，第 3 步才写，第 1 步建出来都是空 |
| `source` | TEXT | `manual` / `department`（从部门迁来的） |
| `created_at`、`created_by`、`updated_at`、`updated_by` | | 毫秒；做的人记主体标识 |

约束：`spec_version` 非空时要有对应的规范版本。这条由服务判；两种库都加外键 `(id, spec_version) → area_specs (area_id, version)`。

**每个领域至少一位负责人**（属主 11-18「有团队就一定会有负责人」；#859 评审：要有守护）：
- 新建或迁移出来的领域，没有生效的 `area-lead` 授予时，状态是 `pending-lead`：能读、能定规范，但**不能触发、不能验收**（`area.trigger`、`area.accept` 回 409「领域还没有负责人」）。属主放行第一条 `area-lead` 后，同一事务里改成 `active`。
- **收回最后一位负责人要先补人**：撤销、停用一个 `area-lead` 授予时，如果这个领域就剩它一条生效的，回 409「领域至少要有一位负责人」。属主撤领域时不受这一条限制：撤领域在同一个写事务里收回这个领域的全部没结束的授予（含最后一位负责人），见第三节 `area.retire`（第七节第 6 条）。这个检查和撤销（或停用）**在同一个写事务里**做：SQLite 用 `BEGIN IMMEDIATE`，PG 上先锁领域那一行再数生效的负责人，免得两个并发撤销各自看到「还剩一位」、结果一位都不剩。负责人本人被停用时，领域退回 `pending-lead`，留痕写原因，并给属主一条待办。

**`area_specs`（领域规范的版本）**

| 列 | 类型 | 说明 |
|---|---|---|
| `area_id`、`version` | 复合主键 | 版本号从 1 起，每个领域各自连续 |
| `body` | TEXT 非空 | 规范正文（Markdown）。上限 64 KB，超了拒 |
| `sha256` | TEXT | 正文的摘要，写入时算，核对用 |
| `note` | TEXT | 这一版改了什么，一句话 |
| `created_at`、`created_by`、`created_by_principal` | | |

规则：**版本建好就不能改、不能删**。库里两边各一个触发器拒 UPDATE、拒 DELETE；接口上也没有改旧版本的路由。改规范 = 新加一版；回退 = 把生效指针移回旧版本，不新增版本。

**`area_events`（领域的留痕）**

只增不改。每次建、撤、新加规范版本、移生效指针、迁移，各一行：

```
seq（自增）, area_id, kind ∈ {create, retire, spec-add, spec-activate, migrate}, version, actor, actor_principal, at, detail
```

自增编号用数据访问服务的「取新行编号」，不写 `AUTOINCREMENT`。

「节点确认后生效」（15 第二节）是第 3 步的事：那时生效指针多一个状态，变成「已定、待节点确认 → 已生效」。第 1 步只有市场一侧，定了就生效。

### 2. 授予范围 `area:<领域标识>`

- `roles.ts` 的 `SCOPE_RE` 加一种：`area:[a-z][a-z0-9-]{0,47}`。
- **为什么不用 `domain:`：** `domain:<名>` 已经被占用，指的是动作名的域（`skill.list` 的 `skill`，见 `roles.ts` 文件头注释）。那是「这类操作」，不是业务领域。给两样东西用同一个前缀，读授予时分不清，所以新起 `area:`。界面和文档里照旧叫「域:<领域>」。
- 起草授予时，`area:` 后面的领域要在 `areas` 里、并且 `status = active`（照现在 `dept:` 核部门表的办法，`services/grant.ts` 的 `issueCheck`）。**唯一的例外**（第七节第 5 条）：领域是 `pending-lead` 时，属主（含本机命令行，以及属主调的迁移）可以起草覆盖负责人专有动作的授予（`area-lead` 这类），因为第一位负责人只能在这时起草。别的人、别的角色在 `pending-lead` 的领域上照旧不能起草。
- 授予范围给人看的名字：`DepartmentService.scopeName` 旁边加一个领域的版本，`area:<x>` 回领域名。

### 3. 迁移：部门 → 领域

一次迁移，幂等（跑几次结果一样）：

1. 每个部门建一个同标识、同名字的领域，`source = department`，记一行 `area_events(kind = migrate, detail = 部门标识)`。已有同标识领域的跳过。
2. 部门负责人：部门**没有**生效的负责人授予时，迁出来的领域是 `pending-lead`，等属主指定负责人。部门有生效的负责人授予时（`dept_lead_grants` 里有，`leadGrantActive` 为真），给这个人起草一条 `area-lead`（领域负责人）授予，范围是 `area:<同标识>`，理由写「由部门负责人迁移」，状态停在待核，等属主放行（第三节第 3 条：这一档只有属主能放行）。
   - 不起草 `area-spec`（定规范）：定规范单独授予，迁移不替属主做决定。
   - 负责人停用了的、只有字段没有授予的（`dept-lead-pending`），不起草。
3. 部门成员（`department_members`）不迁：15 说系统里没有人的组织，领域里没有「成员」这层。成员表只读保留。
4. 旧数据一律不删：`departments`、`department_members`、`dept_lead_grants`、`dept:` 范围的授予原样留着。删除是第 5 步的事，按「旧断言 → 新守护」核对后再删。

**入口：** 属主一个人调 `POST /api/areas/migrate`，回这次建了哪些领域、起草了哪些授予。授予放行走现有的授予放行接口，或者照设置向导的「一批放行」。

**同时调两次也只成一份：** 每个部门的「建领域 + 起草授予」放在同一个事务里。
- 领域按标识去重：主键冲突就跳过。
- 授予按「被授予人 + 角色 `area-lead` + 范围 `area:<x>`」去重，**不看理由**（第七节第 9 条）。事务里先查，有下面任一种就不起草，应答的 `skipped` 写明原因：
  - 这三样都一样的授予还没结束（草稿、待核、生效），不管是手工起草的还是迁移起草的（`already_open`）；
  - 迁移起草过、后来被收回或否决（理由是「由部门负责人迁移」、状态是已撤销）的（`refused_before`）：属主的否决不能因为再跑一次迁移就被推翻。
- 两次调用交错时，后进事务的那一次看得到前一次已经提交的行，所以只成一份。PG 上同样做：事务隔离级别用可串行化，或者对 `areas` 那一行加锁后再查。

**搬到 PostgreSQL：** 三张新表都在中立写法里登记。迁移只用「插入（存在就跳过）」，这个写法由数据访问服务给两种库各一份，所以 PG 上跑同一段代码。

## 三、授权

### 1. 动作

新登记的动作，域都是 `area`，归业务域（`roles.ts` 的 `BUSINESS_DOMAINS`；规范决定 AI 在这个领域怎么干活，是业务内容，系统管理员缺省看不到）：

| 动作 | 类别 | 挂在哪 | 谁能做 |
|---|---|---|---|
| `area.list` | read | `GET /api/areas` | 对任一领域有授予的人：只列有授予的；管理层和属主看全部 |
| `area.read` | read | `GET /api/areas/:id` | 对这个领域有授予的人 |
| `area.create` | decide | `POST /api/areas` | 只有属主（收窄：`narrowed` 只认属主） |
| `area.retire` | decide | `POST /api/areas/:id/retire` | 只有属主；范围是 `area:<x>` 的没结束的授予（草稿、待核、生效，含最后一位负责人）在同一个写事务里一并撤销，各记一行痕，应答列出撤了哪些（第七节第 6 条；原来写的「还有生效授予时 409」作废） |
| `area.spec-list`、`area.spec-read` | read | `GET /api/areas/:id/specs`、`GET /api/areas/:id/specs/:version` | 对这个领域有授予的人 |
| `area.spec-set` | decide | `POST /api/areas/:id/specs`（新加一版）、`POST /api/areas/:id/specs/activate`（移生效指针） | 持本领域 `area-spec` 授予的人（定规范）；属主 |
| `area.migrate` | decide | `POST /api/areas/migrate` | 只有属主 |
| `area.trigger` | write | 第 2 步 4a 已接到「建事项」上（`POST /api/work-items` 带 `area`，见第七节第 11 条） | 属主、管理层，或对这个领域有触发授予的人（不认 `dept:`） |
| `area.accept` | decide | 4b 接到「验收事项」上（代验连同「领域成员按领域看事项」一起，统筹 11-20 定甲） | 对这个领域有验收授予的人（是否收成只有 `area-lead`，4b 开工前定） |

**触发、验收、定规范是三个动作。** 前两个第 1 步只登记名字和类别，还不接到事项上。
- **问题：** 第 1 步路由上没有它们。角色声明引用了不存在的动作，启动校验不让过。
- **我的做法：** 在 `POST /api/work-items`、`POST /api/work-items/:id/decision` 上各登记一条 `refine`（细分动作），`when` 在第 1 步恒为假，第 2 步改成「请求带了领域」。动作因此进了动作清单和快照，角色能引用。判定行为在第 1 步不变，回放零差异。
- **已定**（第七节第 1 条）：第 1 步就这样登记，角色一次给全。

**判定怎么接：**

- `judgment.ts` 的 `scopedVerdict` 现在只认 `dept:`（`DEPT_SCOPE`）。改成也认 `area:`；`ASKED` 表里的 `dept` 一列改名 `scoped`，含义不变（「按范围问时用的类别」）。
- **`area.spec-set` 是一条硬规则，不走「角色覆盖就放行」：** 判定（`judgeBuiltin` 和 `scopedVerdict` 两处）遇到这个动作，只认两种人：
  - 属主（见第 3 小节）；
  - 持有本领域 `area-spec` 角色、范围正好是 `area:<x>` 的生效授予的人。
  别的角色哪怕权限覆盖了这个动作也不算。比如管理层拿着范围 `*` 的授予，`area` 是业务域、管理层的权限覆盖全部业务域的决定类；又比如一个自定义角色列了 `area.spec-set`。规则写进 `narrowed`（收窄），和建领域、撤领域同一种机制。
- **过渡期 `dept:<x>` 等同 `area:<x>`，只限 `ASKED` 表里原有的那几项动作：** 也就是数据视图台的 `bench-store.*` 和经验库的 `knowledge.read`，按第 1 步开工时 `ASKED` 里的清单写死成一个集合。
  - 新的 `area.*` 动作一律不认 `dept:`。只持 `dept:<x>` 的人在领域 `<x>` 上不能触发、验收、定规范，要等属主放行 `area-member`。
  - 第 5 步收掉 `dept:` 时连这个集合一起删。

### 2. 角色

在 `roles.ts` 的内置预设里加三个，都要带范围（加进 `SCOPED_PRESETS`）：

| 角色 | 权限 | 说明 |
|---|---|---|
| `area-member`（领域成员） | `area.list`、`area.read`、`area.spec-list`、`area.spec-read`、`area.trigger`、`area.accept`；以及过渡期按部门问的那些动作（数据视图的台、经验库的看），类别照 `ASKED` 表 | 15 第五节「对某领域有授予的人：触发、答提问、验收」 |
| `area-spec`（定规范） | `area.spec-list`、`area.spec-read`、`area.spec-set` | 15「已确认」：定规范单独授予，不随触发、验收一起给 |
| `area-lead`（领域负责人） | 包含 `area-member` 的全部；另加负责人专有的动作：过目放行、改派、批本领域的接入申请（[16](productization/16-progressive-capability-access.md)）。动作名留给评审定（建议 `area.release`、`area.reassign`、`area.access-approve`），第 1 步照第七节第 1 条用恒为假的 `refine` 先登记，免得以后加动作时让已放行的授予悄悄变宽。**不含** `area.spec-set`：定规范仍然单独授予 | 15 第五节「领域负责人」（属主 11-18：有团队就有负责人；负责人由属主指定，能批什么由属主限定） |

`dept-lead`（部门负责人）这个预设第 1 步不删，停止起草（第六节）；部门清退 2c 把它删了（第六之二节）。

### 3. 谁能放行

- 照 `roles.ts` 的 `approvalOf` 三档，三个新角色都带决定类权限，属于「带业务拍板」一档，只有属主能放行。`area-lead` 尤其如此：负责人由属主指定（属主 11-18）。
- **属主指谁**：照 `services/grant.ts` 文件头现有的定义——本机命令行（授予面上本机命令行算属主），或者持有生效的 `owner` 授予（范围 `*`）的主体。管理口令对不到人，不算属主。
- **定规范只有属主能授**：按「角色的权限展开后是否覆盖 `area.spec-set`」来判，不按角色名。`area-spec`、列了这个动作的自定义角色、以后任何覆盖它的角色，起草和放行都只有属主。规则写在 `services/grant.ts` 的 `issueCheck`（起草）和 `approvability`（放行）。
- **只有一位属主时也走得通**：现有规则里「起草的人不能自己放行」只管第二、三档，属主这一档不受它限制。所以属主给另一个人起草 `area-spec`，可以自己放行；本机命令行也可以放行。属主本来就能定规范，因此仍不授予自己 `area-spec`。仅办理自己的 `area-lead` 时可按起草、提交、放行三步操作。
- 起草人、放行人都不能是被授予的人（库里现有的约束）。
- 不是人的主体不能持有带决定类的授予（judge 第 3 步现有规则），所以 AI 席位拿不到 `area-spec`、`area-member`、`area-lead`。
- 系统管理员照旧两人制：可以起草 `area-member`、不能放行，看不到规范正文（业务域）。
- **负责人只有属主起草和放行，按权限覆盖判，不按角色名**（#859 评审）：和 `area.spec-set` 同一种写法，只要角色的权限展开后覆盖了任一负责人专有的动作（`area.release`、`area.reassign`、`area.access-approve`，名字以评审定下的为准），起草和放行都只有属主。`area-lead`、列了这些动作的自定义角色、以后任何覆盖它们的角色都一样。规则写在 `services/grant.ts` 的 `issueCheck` 和 `approvability`。

## 四、受影响的现有代码（以 main f1b0bac9 为准，开工时重核）

| 文件 | 函数 / 位置 | 第 1 步怎么改 |
|---|---|---|
| `server/src/roles.ts` | `SCOPE_RE`、`SCOPED_PRESETS`、内置预设、`BUSINESS_DOMAINS`、`BLOCKS`（角色矩阵分块）、`scopeOk` | 加 `area:` 范围；加三个预设；`area` 进业务域和矩阵的业务块 |
| `server/src/judgment.ts` | `scopedVerdict`、`grantWithin`、`DEPT_SCOPE` | 认 `area:`；过渡期 `dept:` 同标识也算；规则名加 `grant-area` |
| `server/src/judgment-builtins.ts` | `ASKED`（`dept` 列）、`deptKind`、`narrowed`、匿名和本机命令行清单 | `dept` 列改名 `scoped`；`area.create`、`area.retire`、`area.migrate` 收窄到属主；本机命令行加 `area.list`、`area.read` |
| `server/src/services/grant.ts` | `issueCheck`（范围核对）、`approvability`、`decidesBusinessIn` | `area:` 的领域要存在、未撤；`area-spec` 只有属主起草、放行；覆盖负责人专有动作的授予（`area-lead` 等）按权限覆盖判，只有属主起草、放行；停止起草 `dept:` 范围 |
| `server/src/routes/bench-views.ts` | `inDept`（按部门问 `scopedVerdict`） | 问 `area:<台绑定的标识>`；台绑定的字段第 1 步不改名（部门标识和领域标识相同），第 2 步改名 |
| `server/src/services/bench-registry.ts` | 绑定核对（`department` 要在部门表里） | 改成在领域表里、并且未撤 |
| `server/src/services/knowledge.ts` | `visibility`（`dept:` 条目问 `scopedVerdict`）、`SCOPE_RE`、范围名字 | 条目里的 `dept:<x>` 按 `area:<x>` 问；ygl-trees 给的写法不变（外部格式），只在判定处换 |
| `server/src/knowledge-remember.ts` | `defaultVisibility`、`rememberAnswer`（写 `dept:<部门>`） | 写成 `area:<领域>`；ygl-trees 那边要先认 `area:`（问 ygl-trees 会话），没认之前照写 `dept:` |
| `server/src/routes/knowledge.ts`、`knowledge_project_depts` | 「项目 → 部门」对照 | 对照的目标改成领域（同标识）；表第 1 步不改名、只读旧行、新写进新列，第 5 步并表 |
| `server/src/routes/departments.ts`、`services/department.ts`、`services/dept-lead-grant.ts` | 增、改、删部门，成员增删，`setDepartmentLead`、`removeDepartment` | 写接口停写（第六节）；读接口照旧 |
| `server/src/services/relation-proposal.ts` | `dept-lead`、`team-claim` 两种提议 | 不再收新的 `dept-lead` 提议；`team-claim` 第 3 步改成认领到领域 |
| `server/src/services/setup-wizard.ts` | `targets`（`dept_leads` 生成 `dept-lead`/`dept:`） | 不再收 `dept_leads`；第 1 步不加 `area_members`（第七节第 4 条） |
| `server/src/attention-names.ts` | `nameResolver`（同部门互相看得到名字） | 第 1 步不改：它只管能不能看到别人的名字，不带权。第 5 步改成「对同一个领域有授予」 |
| `server/src/team-relation.ts`、`work-item-access.ts`、`task-center.ts`、`services/team.ts` | `relationOf`、`teamVisibleTo`、`itemRoles`、`arrangeTask` | 第 1 步不改：这些是团队、负责人、分配那一套，第 2～4 步随事项带领域一起换 |
| `server/src/red-lines.ts` | `dept-lead-field-no-power` | 加一条：`area-spec` 只有属主能授 |
| `server/src/db.ts` | 新三张表和触发器 | 按第二节 |
| `server/src/startup-security-self-probe.ts` | 自检行 | 加一行：远程匿名 `POST /api/areas` 必须 401/403，`POST /api/areas/:id/specs` 同 |
| 新文件 `server/src/routes/areas.ts`、`services/area.ts` | | 路由、服务（SQL 只在服务里） |

## 五、回放、快照和对抗用例

### 1. 快照预期的变化

- **`surfaces/routes.json`、`actions.json`**：多出第三节的 8 条路由；`work-items` 两条路由多两个 `refine`；`builtins` 里收窄和本机命令行清单多几项；`asked` 的 `dept` 列改名 `scoped`。
- **`surfaces/schema.json`**：多三张表、两对触发器。
- **MCP 工具**：不变（第 1 步不加工具）。

### 2. 回放预期的变化（PR 里逐条列，重录）

- 新域 `areas`：搬之前没有这些路由，所以先写请求集。按「三类请求」录：没授予的 401/403、参数不对的 4xx、正常的 2xx。要包括第 3 小节的对抗场景。
- `departments.json`：改、删部门，成员增删，这些写请求从现在的应答变成 410（停写）。读请求零差异。
- `relations.json`：新的 `dept-lead` 提议变成 400；`team-claim` 零差异。
- `access.json`：设置向导带 `dept_leads` 的变成 400。
- `grants.json`：起草 `dept:` 范围的授予变成 400；`GET /api/roles` 多三个预设；角色矩阵多 `area` 块。
- `bench-views.json`、`knowledge.json`：判定从 `dept:` 换成 `area:` + 过渡认 `dept:`，应答预期零差异。不是零差异的逐条说明。
- 其余域预期零差异。全量回放是验收判据之一。

### 3. 对抗用例清单（先红后绿）

| # | 场景 | 预期 |
|---|---|---|
| 1 | 系统管理员、管理层、领域成员建领域、撤领域、跑迁移 | 403；只有属主 2xx |
| 2 | 持 `area-member`（本领域）的人新加规范版本、移生效指针 | 403：定规范要单独授予 |
| 3 | 持别的领域的 `area-spec` 的人改这个领域的规范 | 403 |
| 4 | 持本领域 `area-spec` 的人新加一版、再回退到旧版 | 2xx；回退只移指针，版本数不变 |
| 5 | 直接在库里改、删一个规范版本（SQLite、PG 各一次） | 触发器拒 |
| 6 | 生效指针指向不存在的版本 | 400；库里外键也拒 |
| 7 | 管理层、系统管理员起草或放行 `area-spec` | 拒：只有属主起草、放行 |
| 8 | 只有一位属主：属主给另一个人起草 `area-spec`，再由属主本人放行；另一条由本机命令行放行 | 都能成；被授予的人随后能新加规范版本 |
| 9 | 给 AI 席位起草 `area-member` 或 `area-spec` | 拒（决定类不给非人主体） |
| 10 | 范围 `area:甲` 的授予去访问领域乙的台、规范 | 403 |
| 11 | 范围写成 `area:` 后面跟大写、超长、已撤的领域、不存在的领域 | 400 |
| 12 | 过渡期：只持 `dept:<x>` 旧授予的人访问绑在 `<x>` 的台；同一个人对领域 `<x>` 新加规范版本、触发、验收 | 台照旧放行（回放零差异）；规范、触发、验收都 403；新起草 `dept:` 范围被拒 |
| 13 | 迁移跑两次 | 第二次不新建领域、不重复起草；旧部门表、成员表、负责人授予原样。另：迁移起草的负责人被收回（否决）后再迁移，不重新起草；已有一条理由不同的手工待放行负责人授予，迁移不再起草 |
| 14 | 迁移遇到负责人停用、只有字段没授予的部门 | 建领域，不起草授予 |
| 15 | 撤领域时还有没结束的授予（草稿、待核、生效；其中至少一条是待放行的） | 200：同一个写事务里一并撤销、各记一行痕；别的领域的授予不动（第七节第 6 条） |
| 16 | 规范正文超 64 KB、sha256 和正文对不上 | 400 / 库里拒 |
| 17 | 停写的旧接口（改部门、加成员、`dept-lead` 提议、向导 `dept_leads`） | 部门增删改、成员增删 410（鉴权之后）；向导带 `dept_leads` 400；新起草 `dept:` 授予 422；库里没有变化。已有的 `dept-lead` 提议见第七节第 10 条 |
| 18 | 远程匿名访问领域的写接口 | 401（启动自检那一行同） |
| 19 | 持管理层授予（范围 `*`）的人，对任一领域新加规范版本、移生效指针 | 403（定规范是硬规则，角色覆盖不算） |
| 20 | 自定义角色的权限列了 `area.spec-set`，由管理层或系统管理员起草、放行 | 都拒：覆盖 `area.spec-set` 的授予只有属主能起草、放行 |
| 21 | 迁移接口同时调两次（并发） | 只成一份：领域一个、授予草稿一条 |
| 22 | 持 `area:<x>` 授予的人读经验库里写着 `dept:<x>` 的条目 | 看得到（经验库照写 `dept:`，判定处按领域问） |
| 23 | 系统管理员或管理层起草、放行 `area-lead` | 都拒：领域负责人只有属主起草、放行 |
| 24 | 持 `area-lead` 的人在第 1 步调负责人专有的动作（放行、改派、批接入） | 拒：第 1 步这些动作用恒为假的 `refine` 登记 |
| 25 | 持 `area-lead`（领域 x）的人新加领域 x 的规范版本 | 403：负责人不含定规范，定规范单独授予 |
| 26 | 迁移遇到有生效负责人授予的部门 | 起草的是 `area-lead`，不是 `area-member` |
| 27 | 自定义角色的权限列了任一负责人专有的动作，由管理层或系统管理员起草、放行 | 都拒：覆盖负责人动作的授予只有属主能起草、放行 |
| 28 | 迁移遇到没有负责人的部门；随后在这个领域触发、验收；属主放行第一条 `area-lead` 后再试 | 领域是 `pending-lead`，触发、验收 409；放行后变 `active`，触发、验收按授予判。**测在哪一层**（第七节第 7 条）：触发、验收 409 在服务层的写事务里测（第 1 步路由上 `area.trigger`、`area.accept` 恒为假）；路由层只看得到 `GET /api/areas` 里的 `status` 在放行后从 `pending-lead` 变成 `active` |
| 29 | 撤销、停用领域里最后一条生效的 `area-lead` | 409「领域至少要有一位负责人」；属主撤领域时可以（一并撤销）；负责人本人被停用时领域退回 `pending-lead`。服务层测写事务；路由层端到端走第 1 步就有的收回授予路由（`POST /api/grants/:id/revoke`），被拒、并且拒绝原因原样透给调用方（第七节第 7 条） |
| 29b | 领域有两位负责人，同时撤销这两条（并发，SQLite、PG 各一次） | 只成一条，另一条 409；领域始终至少一位负责人 |

**变异核对：**
- 拿掉「覆盖 `area.spec-set` 的授予只有属主起草、放行」，7、20 应红；
- 拿掉 `area.spec-set` 的硬规则（改回按角色覆盖放行），19 应红；
- 拿掉版本触发器，5 应红；
- 让 `area:` 匹配前缀而不是整串，10 应红；
- 拿掉过渡期认 `dept:`，12 的台那一半应红；过渡期认 `dept:` 扩到 `area.*`，12 的规范、触发、验收那一半应红；
- 迁移不放在一个事务里、或者不按授予去重，21 应红；
- 把 `area.trigger`、`area.accept` 那两条 `refine` 的 `when` 改成恒真，事项那几份回放应有差异。
- 把「负责人只有属主起草、放行」改回按角色名（只认 `area-lead`），27 应红；整条拿掉，23、27 都应红；
- 把负责人专有动作的 `refine` 改成恒真，24 应红；
- 让 `area-lead` 的权限覆盖 `area.spec-set`（比如把它并进 `area-lead`），25 应红；
- 迁移时对有负责人的部门改成起草 `area-member`，26 应红；
- 拿掉 `pending-lead` 对触发、验收的拦截，28 应红；拿掉「最后一位负责人」的检查，29 应红。
- 把「最后一位负责人」的检查挪到撤销的写事务之外（先数、后另开事务撤），29b 应红。

## 六、和 14 的旧对象怎么收

| 旧对象 | 第 1 步 | 第 2～4 步 | 第 5 步 |
|---|---|---|---|
| 部门（`departments`）的增、改、删 | **停写**：接口回 410，提示改用领域；读照旧 | — | 删表（历史只读导出一份）；删路由 |
| 部门成员（`department_members`） | **停写**：接口回 410；读照旧（`nameResolver` 还在用） | — | `nameResolver` 改成按领域授予后删 |
| 部门负责人（字段、`dept_lead_grants`、`dept-lead` 预设、`dept-lead` 提议） | **停写**：不再收提议、启动时不再补记、不再起草 `dept-lead` / `dept:`（新起草 422 `dept_scope_closed`，红线 `dept-scope-closed`）；停写前就在草稿、待核的照常走完，已生效的 `dept:` 授予过渡期照旧算；已有的提议见第七节第 10 条 | — | 撤销剩下的 `dept:` 授予（留痕写「领域迁移收尾」），删预设、删 `DEPT_SCOPE` |
| 设置向导的 `dept_leads` | **停写**：不再收 | — | 删字段 |
| 「项目 → 部门」对照（`knowledge_project_depts`） | 新写落到领域；旧行只读 | — | 并表 |
| 数据视图台的部门绑定（`bench_views.department_id`） | 字段不改，含义换成领域标识（同标识），绑定时核领域表 | 第 2 步改列名 | — |
| 团队登记、认领到部门（`teams.department_id`、`team-claim`） | 照旧 | 第 3 步：团队对应领域（`areas.team_host/team`），认领改成认领到领域，停写旧列 | 删旧列 |
| 团队负责人（`team_leads`） | 照旧 | 第 2 步：事项按领域流转、过目改由领域负责人（`area-lead`）放行；这时团队还没对应到领域，团队负责人照旧过目本团队的事。**第 3 步**团队对应领域以后，再把现有的团队负责人起草成对应领域的 `area-lead` 授予（#859 评审：顺序要在团队对应领域之后），属主放行后旧表停写 | **不删**，只读保留（属主 11-18：有团队就有负责人） |
| 成员分配给员工（`seat_assignments`、指名派工里的「成员的主人」） | 照旧 | 照旧；第 3 步团队对应领域后，分配跟着成员所在的领域走 | **不删**（属主 11-18：保留） |
| 团队事件（`team_events`） | 照旧 | 停写跟着上面几项 | 只读保留，不删（留痕） |

**删除前（第 5 步）：** 按「旧断言 → 新守护」逐条核对。每张要删的表、每个要删的接口，原来哪些测试守着，现在由哪条领域的测试守，列成表；没人守的先补测试再删。

## 六之二、部门清退（属主 2026-12-21，第 5 步的执行）

属主：「把部门迁成领域 分支确认退役，尽快清退」，看完现状后回「确认」。生产现状：两个部门都已迁成同名领域，部门写入早已 410，`dept:` 授予只剩两条且都已撤销，部门成员表是空的。分三片做：

| 片 | 做什么 | PR |
|---|---|---|
| 第 1 片 | 界面改叫领域；经验库「项目 → 领域」对照改认领域表；撤掉「把部门迁成领域」按钮和团队页的部门兼容认领 | #1635 |
| 2a | 部门不再参与判定和展示：团队负责人、可见、同事名字、「记一下」推断、名字和范围的显示都只看领域；表、接口、服务原样留着 | #1636 |
| 2b | 导出只读存档，部门的表停用（原地冻结）；删部门的接口、服务；部门负责人提议不再受理；`dept:` 授予一律不认、升级时撤销；设置向导的 `dept_leads` 照旧拒；删迁移接口；认领和台绑定只收领域。`dept-lead` 预设留到下一片，等核过生产上没有自定义角色、声明文件引用它 | #1637 |
| 2c | 删三张冻结的部门表（删之前核对存档）；删平台预设 `dept-lead`，已清退的 id 不能再声明；升级冒烟认一份写死的清退表名单；授予页去掉「领域负责人接替旧部门负责人」的标注和一键收口 | #1639 |

**2a 的旧断言 → 新守护**（原来守部门的断言，改由守领域的同一条规则接上）：

| 旧断言（部门） | 新守护（领域） | 在哪里守 |
|---|---|---|
| 部门负责人（字段 + 生效的 `dept-lead` 授予）自动是团队负责人 | 领域负责人授予自动是团队负责人；同名老部门的部门负责人不再补位 | `teams-smoke` 二、三；事项六套改用 `seedMigratedDepartment`（迁移以后的样子） |
| 部门负责人在团队上移除不了（409 `lead_from_department`） | 领域负责人在团队上移除不了（409 `lead_from_area`） | `teams-smoke` 三；回放 `teams/open/lead-remove-dept` |
| 部门成员看得到挂在这个部门的团队 | 对所挂领域有授予的人看得到；只在老部门里的人看不到 | `teams-smoke` 五 |
| 同在一个部门的人互相看得到名字 | 对同一个没撤的领域都有授予才看得到 | `teams-smoke` 八之六第 4 步 |
| 关系函数答 `dept-member`、`dept-lead`、`dept-lead-pending` | 不再答部门关系，组织关系看领域授予 | `teams-smoke` 八、八之六 |
| 团队上的 `lead_pending_grant`、分组上的部门负责人、`can.manage_departments` | 去掉 | `team-ui-unit`、`team-browser`、回放 `teams` |
| 「谁能做什么」的关系摘要里「在哪些部门」 | 去掉 | `teams-smoke` 四之二；回放 `access` |
| 「记一下」按团队推部门（只有同名部门的领域推得出） | 按团队所挂的领域推（只有领域的也推得出） | `knowledge-remember-test` 一、九 |
| 授予范围名、经验库范围名查部门表 | 先查同标识的领域名，部门名只作兜底（随部门表在 2b 删） | `knowledge-test`、`grants-smoke`、`access-browser` |

对抗组先红后绿：`teams-smoke`、`knowledge-remember-test` 在 main 上的旧服务端各红（29 条、5 条），新代码全绿；三处变异（团队负责人又从部门表推、部门成员又看得到团队、同部门又看得到名字）各自被抓到。

**2b 升级时做的事**（`server/src/db.ts` 的「部门清退」，`migrateOnce`：老库里还有 `departments` 表才做，同一个写事务，多个进程同时启动只有一个做）：

1. `departments`、`department_members`、`dept_lead_grants` 三张表的全部行存进只读存档 `retired_archives`（一行，`subject = departments`，带各表行数和内容摘要；这张表只增不改，三条触发器进启动自检）。存档里已经有这一份就不再做。
2. 没结束（草稿、待核、生效）的 `dept:` 范围授予一律撤销，每条一行留痕：理由「领域迁移收尾」，处理人 `system:migration`。已撤、已过期的不动。
3. 三张表原地留着、冻结：没有代码再读写它们，新库也不再建。不在这一片删，是因为上线后要能退回上一版的代码，升级冒烟（`scripts/upgrade-smoke.mjs`）只许加表、不许删表。2c 删掉，冒烟改认一份写死的清退表名单（见下面「2c 升级时做的事」）。
4. 还待确认的部门负责人提议不在这一步动：提议服务启动那一轮就按「部门已清退」判失效，照常留痕。

**2b 的旧断言 → 新守护**：

| 旧断言（部门） | 新守护（领域，或者说明为什么删） | 在哪里守 |
|---|---|---|
| 部门的增删改、成员增删回 410，读接口照旧（`dept-write-stop-test` S1、`departments-smoke`） | 部门接口整组没了：读、写都是 404（本机命令行也一样）；启动自检 `market.departments.gone` 守住它不被挂回来 | `dept-retired-test` A1、A6；`teams-smoke` 七、八之六；`startup-security-self-probe-test` |
| 新起草 `dept:` 授予 422；停写前的草稿、待核照常提交、放行（S3、S3b） | `dept:` 授予起草、提交、放行一律 422 `dept_scope_closed`；升级时没结束的一律撤销、留痕 | `dept-retired-test` U2、A2；`bench-views-dept-test` 五 |
| 过渡期 `dept:x` 等同 `area:x`（只对台和经验库）；没迁的部门照旧认 `dept:`（`areas-scope-test` E2～E4、`areas-lead-test` L7） | `dept:` 授予一律不认，只认同标识、没撤的领域上的 `area:` 授予；过渡名单 `DEPT_AREA_TRANSITIONAL` 删掉 | `areas-scope-test` E2～E6；`areas-lead-test` L7；`dept-retired-test` A3；`bench-views-dept-test` 二；`area-task-test` T3 |
| 部门负责人提议：属主确认改成起草领域负责人；领域没迁 409 `area_not_migrated`；去重、否决后照样起草（S5～S7b） | 谁确认都 410 `dept_lead_retired`（列表上 `can_approve` 是假），不起草任何授予；待确认的判失效，原因「部门已清退」；属主能驳回清掉 | `dept-retired-test` U3、A4；`teams-smoke` 八之三、失效那一轮；`team-ui-unit`；`team-browser`；回放 `relations` |
| 「把部门迁成领域」：只有属主、幂等、两个进程同时调只成一份、去重、否决不重新起草、标识不合写法的跳过（`areas-test` D1～D4、D6～D11，`areas-lead-test` L6） | 接口删了（404，领域清单的 `can` 里没有 `migrate`）；升级时的一次性清退走 `migrateOnce`，再起一次不重做 | `dept-retired-test` A1、U4；`areas-test` D5a |
| 设置向导带 `dept_leads` 400（S2） | 照旧 400 `dept_leads_closed`（说法改成「部门已清退」），什么都不落 | `dept-retired-test` A5 |
| 认领、台绑定也认还没迁成领域的旧部门 | 只认领域：不存在 404，撤了 409 | `teams-smoke` 一；`team-node-binding-test` S0；`areas-scope-test` E4、E5；`bench-views-dept-test` 一 |
| 接收部门的负责人（`dept:<部门>` 上带业务拍板的授予）能确认挂到他部门的认领 | 只认接收领域的负责人（`area-lead`）、管理层、属主；只有漏撤 `dept:` 负责人授予的人读不到这条提议 | `teams-smoke` 八之三第 3 步 |
| 部门负责人字段单独不带来权力，部门接口标 `grant=missing` / `superseded`，成员标 `lead_pending`（`teams-smoke` 八之六，红线 `dept-lead-field-no-power`） | 字段、表都没了，这条红线删掉；漏撤的 `dept-lead` 授予不带来任何团队层权力，同一个人持 `area-lead` 就是团队负责人（对照） | `teams-smoke` 八之六 |
| 部门成员表只是组织信息 | 表删了；要「能读写、不能拍板」的成员，用组织角色 `dept-member` 带 `area:<领域>` 范围授予 | `bench-views-dept-test`、`dataset-undo-browser` |
| 回应报告时的「位置」记 `dept:<台绑的部门>` 上的授予 | 只记 `*` 和台绑的领域（`area:`），和判定一个口径 | `bench-report-test` F3 |
| 部门三张表的数据 | 升级时整表进只读存档，表原地冻结（下一片删）；存档只增不改 | `dept-retired-test` U1、U4、U5；`upgrade-smoke` 两个基线 |

**2c 升级时做的事**（`server/src/db.ts` 紧接 2b 那一步的「部门清退 2c」，`migrateOnce`：三张表还有哪张在就做一次）：

1. 按存档的写法把三张表眼下的行再排一遍、算摘要，和 `retired_archives` 里最新一份 `subject = departments` 的存档比：一样就直接删表；不一样（没存过档，或者退回过上一版的代码、又往表里写过）先补存一份，再删。已经存过档、三张表又都是空的（退回上一版的代码时它照自己的建表语句建回来的），没东西可丢，直接删、不补存。
2. 2b 那一步不变：老库升级时先存档、撤没结束的 `dept:` 授予，再走到这一步删表。
3. 升级冒烟（`scripts/upgrade-smoke.mjs`）写死一份清退表名单 `RETIRED_TABLES`（表名 → 存档的 subject），和实现独立列出：名单里的表升级后可以没了，条件是最新一份存档逐行就是基线库里的行（顺序不论）；它们的索引、行比对、行数比对随表不再算。名单外的表照旧只加不删。基线 fa89254f 上造了两个部门、一个成员、一条负责人记录，核到逐行一致才放行；冒烟自检另有六条反例（少一行、值不同、多一行、没有存档、存档里没有这张表、名单外的表）。

**2c 的旧断言 → 新守护**：

| 旧断言 | 新守护（或者说明为什么删） | 在哪里守 |
|---|---|---|
| 三张表原地冻结、内容一行不变；再起一次表还在 | 升级后三张表没了，存档只有一份、逐行就是升级前的；再起一次照样没有、不重复存 | `dept-retired-test` U1、U4 |
| （新增）退回旧代码又写过表 | 表又出现、内容和存档不一样：先补存一份（第一份原样），再删；都是空表就直接删、不补存 | `dept-retired-test` U6、U7 |
| 升级冒烟：表只加不删 | 名单外照旧只加不删；名单里的要存档逐行对得上 | `upgrade-smoke` 两个基线、`--selftest` |
| 内置预设十一个，含 `dept-lead`；声明文件里和它同 id 的拒绝启动（升级说明的旧例子） | 内置预设十个；和内置预设同 id 的拒绝启动改用 `area-lead` 测；`dept-lead` 作为已清退的 id 单独拒：声明文件拒绝启动，界面上复制、新建自定义角色 409，报错说清旧授予会复活 | `role-presets-test`；`grants-smoke` 十；`dept-retired-test` A7 |
| 用 `dept-lead` 起草（2b 上 `area:` 范围还能起草成功） | 422 `role_unknown`；库里留着的生效 `dept-lead`（`area:` 范围）判定什么都不给，同领域持 `area-member` 的照常放行 | `dept-retired-test` A7 |
| 测试拿 `dept-lead` 当「按类别给读写拍板、范围由授予给」的样本 | 改用同形状的组织角色（`grants-smoke` 的 `biz-lead`、`role-presets-test` 的矩阵样本）或带 `area:` 范围的管理层（`bench-report-test` #1358） | 各自的测试 |
| 授予页：同人同范围的领域负责人接替旧部门负责人，标「已由领域负责人接替」、待收口、一键收口 | 这一种删了（没结束的 `dept:` 授予 2b 已经撤光）；旧授予的角色名显示「部门负责人（已清退）」，操作是普通的「收回」 | `access-ui-unit`；`access-browser` |
| 矩阵悬停和授予页说明：部门范围只在数据视图和经验库里起作用 | 改成「部门已清退，部门范围不再起作用」 | `access-browser` |

对抗组先红后绿：`dept-retired-test`（U1、U6、U7、A7）、`grants-smoke`（声明文件用 `dept-lead`）在 2b 的代码上红，新代码绿；变异见 PR。

留到以后的：网页端还认服务端回的 `scope_effect: dept`（2b 起服务端对 `dept:` 授予一律回 `none`，这条分支走不到），随下一次动授予页时删；关系提议的 `dept-lead` 种类留着，旧记录照常可读。

## 七、评审已定（阶段四验收，#828）

1. `area.trigger`、`area.accept` **第 1 步就用恒为假的 `refine` 登记**，角色这一步就完整：
   - 理由：第 2 步再往 `area-member` 里加动作，会让属主已经放行的授予在没人重新放行的情况下变宽。
   - 配的变异写在第五节。
2. 库里的范围前缀用 **`area:`**。
3. 经验库照写 `dept:`，等 ygl-trees 认了 `area:` 再换；判定处按领域问。对抗清单第 22 条守着。
4. 设置向导**第 1 步不加** `area_members`：迁移已经覆盖现有的人，新领域的授予逐条起草。
5. **`pending-lead` 的领域上，属主能起草第一位负责人**（统筹 11-20，更正后）：只放宽属主起草覆盖负责人动作的授予这一项，对别的人、别的角色的起草条件不放宽。属主这一档起草人可以自己放行，不套两人制（照第三节第 3 小节和用例 23；否则只有一位属主时永远放行不了）。起草条件见第二节第 2 小节。
6. **撤领域连同授予一起撤**（统筹 11-20）：撤领域时，在同一个写事务里收回这个领域的全部没结束的授予（含最后一位负责人），各记一行痕。**没结束的指草稿、待核、生效三种，不只生效的**：免得撤了的领域上还挂着待放行的授予（统筹 11-20 认可）；单独收回最后一位负责人仍然 409。用例 15 随之改写。
7. **用例 28、29 测在哪一层**（统筹 11-20）：28 主测放在服务层的写事务里；29 另有一条路由层端到端，走收回授予的路由，看拒绝和拒绝原因透传。不走 `area.trigger`、`area.accept` 两条路由（第 1 步恒为假）。
8. **负责人专有动作挂在 `/api/areas/:id/` 下的路由上**（统筹 11-20），用恒为假的 `refine` 登记（第 1 条同理）。具体挂哪条、动作名用不用建议的 `area.release`、`area.reassign`、`area.access-approve`，在 PR2 的描述里写明，验收按那里核用例 24、27。
9. **迁移去重按「人 + 角色 + 范围」，不看理由**（统筹 11-20，阶段四验收的跟进）：已有没结束的同三样授予（手工的也算），或者迁移起草后被收回、否决过的，都不再起草。理由：属主的否决不能因为再跑一次迁移就被推翻；手工已经指定的，迁移不该再起草一条。
10. **停写前已有的 `dept-lead` 提议**（统筹 11-20）：照旧能确认、驳回。属主确认时不再落字段、发 `dept:` 授予，改成在同一个写事务里替这个人起草一条 `area-lead`（`area:<同标识>`，理由「由部门负责人提议转来」），停在待核等属主放行，应答带 `drafted_grant_id`。同标识的领域不在或撤了，409 `area_not_migrated`，提议保持待确认。去重沿用第 9 条：已有没结束的同三样授予，不另起草，指回那一条（`skipped: already_open`）；迁移起草的那条被否决过，属主这次是明确确认，照样起草，带 `refused_before_overridden: true`，理由里写明。驳回照旧：驳回停写前补记的提议，清掉只有字段的负责人（收紧）。团队页的确认、「等你拍板」里的关系提议都只走这一处。
11. **任务带领域拆成 4a、4b**（统筹 11-20，定甲）：4a 只做显式选领域，不碰任何人的可见范围。具体是：`work_items` 加 `area_id`、`area_source`、`area_reason` 三列；建事项带 `area`，`area.trigger` 按 `AreaService.decide` 判，领域的门（没负责人、撤了、不存在）在建事项的写事务里再核一次；建事项、验收两条路由声明「状态码不代表授权」，不交给判定切换开关；列表 `?area=` 在视角里收窄；详情、列表带领域。验收照旧只有建立人和管理层，`area.accept` 的 `refine` 仍恒为假。代验和「领域成员按领域看事项」一起挪到 4b；4b 开工前先定「所有领域成员都能代验」要不要收成只有 `area-lead`。

## 八、实现拆成五个 PR

都以 main 为 base，一次只开一个，各自先验后合。

| PR | 内容 | 对应用例 |
|---|---|---|
| 1 | 领域对象：三张表和触发器、领域服务、八条路由（建、撤、规范的版本）；写只有属主，读是属主、管理层、管理口令、本机命令行看全部（按 `area:` 授予看在 PR2） | 1、4、5、6、11、15、16、18 |
| 2 | `area:` 范围、三个预设、`area.spec-set` 硬规则、负责人和定规范按权限覆盖只有属主起草放行、`pending-lead` 转 `active`、最后一位负责人、`area.trigger`／`area.accept`／负责人专有动作的恒为假 `refine` | 2、3、7～10、19、20、23～25、27～29b |
| 3 | 迁移部门 → 领域、旧部门接口停写、数据视图的台和经验库改按领域判 | 12～14、17、21、22、26 |
| 4 | 任务带领域（规范 15 第六节第 2 步） | — |
| 5 | 公共区和上下游（规范 15 第九节、第 02 篇第五节第 2 条） | — |
