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

## 后续片（摘要，详见 #1108 回帖）

S2/S3 再 vendor 注入包 → S4 挂 `ui-conversation`（只读）→ S5 打开插话 → S6 替换自研 drawer → S7 审批与团队模块。
