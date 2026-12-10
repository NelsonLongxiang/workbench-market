# #1108 第二步：挂 DSH 界面模块（S1 片：两套插槽的判定与桥接）

> 本文件是第二步的入口说明。第一步（换外壳）见 `cordis-client-shell-step1.md`。

## 这一片只做一件事

把「DSH 的 `ui-slots` 贡献」与「市场自研 `shell-registry` 插槽贡献」之间的关系**判定清楚并写成代码**，让两者在**同一渲染顺序**下可共存、可各自撤销。**不改任何页面行为**。

## 为什么必须先做这件事

到 `main@22872346` 为止，仓里同时存在两套插槽，且没有对接：

| | 自研 `shell-registry.ts` | DSH `ui-slots` |
|---|---|---|
| 模型 | 数据贡献：`registerSlot(slotId, { id, order, payload })` | React 组件注册：`register({ name }, Component)`，另有 `installScope` |
| 排序 | `(order, seq)` 稳定排序 | 由 DSH 侧决定 |
| 重复 | 同 id 抛 `duplicate slot contribution` | 未见同名约束 |
| 撤销 | token 保护，只少自己那一条、幂等 | 返回 disposer |
| 使用者 | E3 十一组（`ROUTE_GROUPS` + `EXTENSION_GROUP`） | `dsh-client-probe.tsx` 的隔离探针 |

`ui-conversation` 的 `dsh.client.inject` 列了 11 个必需注入包（当前只 vendor 3 个），它装进来后**必然要往插槽里注册组件**。若两套插槽的语义不先对齐，挂上去会出现重复渲染、撤销撤错、或卸载后残留——这三类问题在 E3 阶段都踩过。

## 桥接的约定（`web/src/cordis-shell/slot-bridge.ts`）

1. **命名空间隔离**：DSH 贡献一律落在 `dsh:<name>` 插槽，贡献 id 为 `dsh:<name>#<序号>`。自研插槽的既有 id 因此不会被撞（撞了会抛 duplicate）。
2. **排序沿用自研规则**：`order` 取自 DSH 侧给的权重（缺省 0），同 order 按登记顺序，由 `shell-registry` 的 `(order, seq)` 保证——这样两套贡献混在同一插槽时顺序是**确定的**，不依赖谁先注册。
3. **载荷原样搬运**：桥接不解释组件，只包一层 `{ source: 'dsh-slot', name, component }`，渲染层据 `source` 区分来源。
4. **撤销语义对齐**：返回的 disposer 只撤本批、逆序撤、重复调用幂等——与 `registerExtensionRoutes` 一致。
5. **无名贡献跳过而不报错**：DSH 模块可能给出未命名项，首屏不能因此起不来（同 `registerExtensionRoutes` 的「某一条不收，别的照常进」）。

## 长期选型未定（属主裁）

本片**不预设**长期走哪条路：

- **A（推荐）**：以 DSH `ui-slots` 为底座，自研 `shell-registry` 退化成适配层。E3 的分组语义可在适配层保住，长期只维护一套注册语义。
- **B**：两套并存 + 桥接（本片提供的能力）。不动 E3 成果，代价是双份语义要一直维护，利息随挂载模块增多增长。

选型定了之后，S2 起的片按选型调整；若选 A，本片的桥接代码会变成适配层的一部分，不会被丢弃。

## 验收（本片）

> **机器差异提示（预审 7554652196 后补）**：既有单测里有 3 条 E1 vendored-tarball 完整性检查（store / ui-slots / ui-renderer 三个 tgz 的 sha 比对），依赖**本机 `web/vendor/dsh-client/*.tgz` 在位**。tgz 不在的机器（如浅克隆或未装 vendor 产物的环境）上会见到「164 过 / 3 败」，这 3 条与 S1 无关、也不挡合入；tgz 在位时应为「166 过 / 0 败」。

- 既有 157 条单测全绿（不回归 E3 十一组）；
- 新增桥接单测覆盖：前缀隔离、按 order 稳定排序、载荷搬运、批次隔离、撤销只少自己那批、撤销幂等、再登记编号接着走、整批撤销清空、宿主销毁零残留；
- `pnpm --filter web typecheck` 通过。


## 选型落地：S2 首个提交 — 适配层迁移（已完成，2026-12-09）

属主 16:10Z 裁 **方案 A：以 DSH `ui-slots` 为底座，自研 `shell-registry` 退成适配层**。本提交已落地：

- **新增 `web/src/cordis-shell/slot-adapter.ts`**（约 90 行）：造一个以 `SlotCore` 为底座的插槽适配器，接口对齐自研 `registerSlot`/`getSlots`，消费者与 E3 测试零改动。
- **`shell-registry.ts` 接线**：`createShellHost` 内部持一个 `SlotCore`；`registerSlot`/`getSlots` 改走适配器。原 `slotsById`/`cachedSlots` 不再参与插槽状态。
- **语义保真**（E3 全绿即证，见下）：
  - 写面 `registerSlot` → `SlotCore.register`（list kind，固定 priority 缺省 0），「同 slotId+id 一律抛 duplicate」与自研原语义**完全等价**；
  - 读面 `getSlots` → `SlotCore.entriesOfSlot`（list kind 每 id 一格、各自胜出），**并列多条全量读回**；顺序按 `(priority, order)` 保插入序（`entriesOfSlot` 注释「winners keep ledger sequence」），与自研 `(order, seq)` 一致；
  - 槽声明：`SlotCore` 没有公开 `declareSlot`，适配层用 `registerFactory` 的 children 机制为任意 slotId 惰性补一条 `{ kind: 'list' }` 声明（幂等）。误用 DSH 默认 single 会静默只剩一条——所以一律 list。

为什么 `wm.layout` 等并列多条的槽**必须** list kind：DSH `single` 槽只渲染最低 priority 一条；list 才是「每个 id 一格、全量读回」的形态，匹配自研「返回全部、消费者自己挑」。

### 验证（本机实跑）

| 项 | 结果 |
|---|---|
| `pnpm --filter web typecheck` | 通过 |
| `node scripts/cordis-shell-step1-unit.mjs` | **171 过 / 0 败**（原 166 + 新增 5 条 S2 断言，E3 十一组与 S1 桥接零回归） |
| `node scripts/check-server-syntax.mjs` | **279 文件全过** |

> 机器差异提示（同 S1）：单测里 3 条 E1 vendored-tarball 完整性检查依赖本机 `web/vendor/dsh-client/*.tgz` 在位；不在位的机器为 168 过 / 3 败，与本片无关、不挡合入。

### S2 断言新增 5 条（证明底座确为 SlotCore）

- SlotCore 对未声明槽抛 `not declared`（自研缓存不抛）——底座特征；
- `registerSlot` 写面经 SlotCore 落到 `wm.layout`（list kind）；
- 同 slotId+id 一律抛 duplicate（fail-loud 语义在 SlotCore 上原样保留）；
- 并列多条全量读回（list 每 id 一格各自胜出）；
- 撤销后读面清空、释放语义不变（冻结空数组）。

### 边界

- 本提交只做适配层迁移，**不进 S2 主体**（不 vendor 新包、不挂 ui-conversation）；
- 路由面（E3 十一组的 groups 语义）未动——它们走 `registerRoute`/`ROUTE_GROUPS`，与插槽底座无关；
- tarball 是 S2 主体前的独立步骤。**口径更正（统筹 12-10 04:47Z）**：包的基线是 dsh-v0.2.2-rc.5，其 ui-conversation 注入清单只有 **9 个包**，不含 ui-session-status（0.2.3-alpha.2 才有）与 ui-responsive（现有 tag 都没有）；本机构建出 **8 个 tgz**（client-locale、ui-layout、ui-session、ui-context-menu、api-session-controller、client-file-upload、ui-settings、ui-workspace）。登记面按这 8 个 + 已 vendor 的 3 个（store/ui-slots/ui-renderer）写，不等那两个。构建由统筹会话做（方案 1），推 vendor/dsh-rc5-batch2 分支后通知取件。见 #1108 回帖与卡 wb-b83c8827。


## S2 主体先行段（conversation-ready）已交付

按路由边界「凡不 import tarball 产物的可先行；rc.5 依赖面标 TODO 不硬写」：

- **新增 `web/src/cordis-shell/conversation-datasource.ts`**（约 78 行）：把市场已有席位会话数据面（`seat-session.ts` + 服务端 `teams.ts` 路由，read/steer/queue/stop 已存在）整理成 `ui-conversation` 将来要的 `ConversationDataSource`（`readPage`/`send`/`stop` 三动作）。纯复用，无新服务端面。
- **单测 +5**（mock fetch，不发真请求）：读页映射 SessionPage→messages、steer/queue/stop 三通道走既有路由、边界断言（不 import 未 vendor 包）。
- **TODO(conversation-live) 已在文件头钉住**：包实际 props 对齐、属主代输入标识（服务端补）、stop 语义核对。

### 验证

| 项 | 结果 |
|---|---|
| `cordis-shell-step1-unit` | **176 过 / 0 败**（171 + 新 5） |
| `tsc --noEmit`（conversation-datasource） | 通过（主 checkout 代跑，文件同分支） |


### 补充（同段第二件）：ui-renderer 装载面复用 — `conversation-host.ts`

- **新增 `web/src/cordis-shell/conversation-host.ts`**（约 130 行）：从 probe 提炼的**宿主装载器**——`loadUiRendererMod()`（ModuleLoader 捕获工厂 → 白名单 6 依赖注入，与 probe 同链路但独立实现，node 可直载）→ `ctx.plugin` → `installScope('session')`（数据源进 DSH 作用域）→ root 槽挂占位视图 → `renderer.mount`。live 段只换占位视图为 ui-conversation 组件（一处替换）。
- **单测 +3**（SlotRegistry 层，node 无 DOM）：工厂捕获、installScope(session)+register(root) 通、撤销后零残留。
- **typecheck 过**（修复 3 处：`@cordis/linux`→`@deepseek-ai/cordis` 命名空间导入、`DshUiRendererTypes.UiRendererService` 类型来源、闭包内 factory 赋值的控制流窄化用 `factoryFn` 中转）。
- **测试无 DOM 口径**：`renderer.mount` 需真实容器（node 无 jsdom），SlotRegistry 层全验、mount 层由浏览器端 live 段验收——如实记口径。

全量：**179 过 / 0 败**（176+3，E3 零回归）。

剩余：tarball 6 个（等 `d-15018dbf` 裁定）→ conversation-live 段（import 与挂载）。

## 后续片（摘要，详见 #1108 回帖）

S2/S3 再 vendor 注入包 → S4 挂 `ui-conversation`（只读）→ S5 打开插话 → S6 替换自研 drawer → S7 审批与团队模块。
