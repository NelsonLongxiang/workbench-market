# #1087 旧 app-data 草稿离线批次维护

这是原 issue 第 3 条的一次性存量工具；防新增已经在 #1175 合入。工具没有 HTTP/MCP/A2A 入口，不增加在线自动到期任务。

## 范围与跳过

只处理 app-data 草稿：日志中恰有一条建立事实，其余全为 workbench-events 来源的 undispatched 备注；所指事件仍为 app-data，dispatch 必须为实际数值 0（未知类型跳过），没有投递、附件、安排请求、提问、产物或进展。
untrusted、人工或被拒的事实、派发事件、无可核来源以及其它活动迹象均跳过；演练输出 matched、最多 20 个系统事项 id 和 skipped_by_reason，不输出标题、提交人或业务正文。
已收口或已撤回的事项有新的维护历史，不会被后来的“初次存量清理”再次命中。已验证提交方的草稿不在本工具范围内。

## 选择器口径（`--scope`）

`notify-only` 是默认口径，即上面一节：只有 undispatched 备注，没有任何投递。

`notify-unverified` 要显式写出，是另一类互斥的草稿：只通知、提交方未验证，所以从未被采信。四条都要满足，缺一条就不选：

- 日志恰好一条建立事实，其余全是 workbench-events 的备注，undispatched 与 untrusted 两种都在，没有别的；
- 来源事件仍是 app-data，`submitter_kind = unverified`，dispatch 为实际数值 0；
- 没有附件、安排请求；投递只允许全部为 dead（到过对方或还在重试的不算）；
- 回执结论为空、没有进展。记一条备注时 `receipt_at` 也会被写上时间而结论仍为空，这种只有时间戳的不算活动。

注意这句话的适用范围：对**未验证**提交方（`submitter_kind = unverified`）的事件，`server/src/services/work-item.ts` L541 会把送达、决定、回执等**所有**事实都折成一条 `note: untrusted`，日志里不再留下分门别类的事实。所以「日志形态已经排除了任何回执事实」只对**已验证**的提交方成立；在 `notify-unverified` 这一档，真正起作用的门是**投递状态**（全部 dead 才算从未送达，任何 sent/pending/held/cancelled 的投递、以及带 `sent_at` 或 `decision` 的投递都算活投递），日志形态只起补充作用。#1087 收口所依据的 A 类判据用的正是投递状态，不依赖这句日志形态，所以这条口径更正不影响收口结论。

两类的跳过原因分开计数：`untrusted_note`、`no_untrusted_note`、`verified_submitter`、`unknown_submitter`、`live_delivery`。dry-run 的输出带 `scope`，清单也带 `scope`；带清单 close 时以清单的口径为准，命令行另给 `--scope` 则两者必须一致。两类的原因文字不同（“只通知且提交方未验证的事件，按 #1087 收口”），`show` 能看出来。撤销不分口径，机制相同。

## 原生产授权与维护窗口

以下是操作说明，不表示开发者已获得生产执行权。必须先沿原生产授权链确认已部署防新增和本工具对应账本版本，停止全部写者，做冷备并记录备份哈希。工具不能证明授权或写者已停；数据库事务也不能代替维护窗口。不要对运行中的库执行 close/undo。
工具只打开 --db 明确给定的绝对路径，文件须已存在；不会引用全局 db.ts、自动迁移库、默认选生产库、联系 11088 或发出工作台通知。生产部署、件数和实况未读回前仍为 UNKNOWN。

```sh
node scripts/work-item-app-data-closure.mjs dry-run --db <冷备库绝对路径> [--scope notify-only|notify-unverified]
node scripts/work-item-app-data-closure.mjs manifest --db <冷备库绝对路径> --out <收口清单绝对路径> [--scope notify-only|notify-unverified]
node scripts/work-item-app-data-closure.mjs verify-manifest --db <停写后的目标库快照绝对路径> --manifest <收口清单绝对路径>
node scripts/work-item-app-data-closure.mjs close --db <停写的目标库绝对路径> --batch <唯一批次号> [--manifest <收口清单绝对路径>] [--scope notify-only|notify-unverified]
node scripts/work-item-app-data-closure.mjs show --db <目标库绝对路径> --batch <同一批次号>
node scripts/work-item-app-data-closure.mjs undo-check --db <目标库绝对路径> --batch <同一批次号>
node scripts/work-item-app-data-closure.mjs undo --db <停写的目标库绝对路径> --batch <同一批次号>
```

dry-run/show/undo-check 用 SQLite readOnly 打开，只读查询，不创建表。`undo-check` 是 undo 的只读预检：逐件核对仍是 dropped、最新日志是本批次的 batch-close、指纹未变，并看批次账本保护是否就绪；有冲突时列出事项 id 与原因、退出码 1，不写任何东西。dry-run 在同一只读事务内先核下文七张普通表及实际查询依赖的列名、类型，再查选集；即使事项表为空，缺表或缺列也报 `NOT_RUN`，不输出命中数。工具检查不能替代来源回执和运行前的目录核验；不能用部署/迁移标签、退出码或输出形状代替。close/undo 要求新版本只增账本保护已就绪。执行后按批查回，并在原操作链读回事项列表；恢复写者前核对预期命中数和跳过原因。

## 只读演练设计（不执行收口）

1. **固定输入。** 由获准保管方交一致的离线只读副本及来源回执：捕获 UTC、目标身份、实际部署构件与迁移版本、主库及必要侧文件的完整清单、大小与 SHA256。dry-run 仅接受保管方确认完整的单文件快照：发现 `-wal`、`-shm` 或 `-journal` 即拒绝，工具不处理这些文件，也不能仅凭侧文件缺席证明快照完整。不得把有未合入 WAL 的主文件单独当完整快照。不打开在线库、不从默认路径选库、不为演练修库或做迁移。副本、工具版本、只读挂载或来源任一项无法确认，记 **NOT_RUN**。
2. **先核实际 schema。** 对同一只读副本用 `sqlite_master`、`table_info`、`foreign_key_list` 和 `index_list` 等只读目录查询，逐项核验工具实际依赖的七张表：`work_items`、`work_item_log`、`workbench_events`、`workbench_event_log`、`work_item_attachments`、`work_item_requests`、`workbench_event_deliveries`。核对每张表存在，以及候选、历史、来源、关联查询用到的列名和类型齐全（含 `work_items.source_kind/state/event_id/source_ref` 和 `task_ids/open_asks/evidence/outputs/receipt_outcome/receipt_at/progress_summary/progress_at` 等活动元数据列）；同时确认 `work_item_log.rejected` 等被读取的列存在。任一表或列缺失、类型不符、查询失败或结果无法解读，记 **NOT_RUN** 并停止，不继续 dry-run。核验结果写入回执；不能用部署版本、迁移标签、CLI 退出 0 或输出形状代替。
3. **仅运行上文的 dry-run。** schema 核验通过后，在隔离环境只读打开这份副本，记录输入清单指纹、工具源码提交、UTC、真实退出码、命中件数和跳过原因计数。工具以 SQLite immutable 模式避免生成侧文件，只有前后主文件 SHA256 一致、无侧文件才输出选集；这要求副本始终离线且不被替换。回执仍应独立记录前后主文件及侧文件的存在性和 SHA256；副本变化、退出非零或输出不完整时，保留失败记录，不能写成零命中。正式回执只出聚合，至多 20 个系统事项 ID 的样本只留在获准的内部核对材料中；不回传标题、提交人、业务正文或凭据。
4. **复核判据。** 开发侧的合成对照须同时含正例（只通知草稿）和排除例（未验证备注、已派发、人工活动、来源或标记无法核实），用于证明选集谓词；它不是存量副本的件数证明。存量副本本身允许合法零命中，也允许某一类跳过计数缺席，不能为凑齐对照而放宽选集或补造数据。零命中只有在实际 schema 核验、输入及输出全部通过时才成立。`dry-run` 输出的 `sample_ids` 是截断样本，不能证明完整选集；正式变更必须使用下文 `manifest` 生成同一可信快照上的完整候选清单与 `candidate_set_sha256` 回执，不能把“件数相同”当“对象相同”。
5. **收口清单生成与漂移闸门（不动生产）。**
   - 在保管方交付的离线只读单文件快照上执行：
     ```sh
     node scripts/work-item-app-data-closure.mjs manifest --db <冷备快照绝对路径> --out <收口清单绝对路径>
     ```
   - `manifest` 与 `dry-run` 复用同一条 `immutable=1` 只读打开、无侧文件校验、前后主文件 SHA256 一致性与七表 schema 闸门；若目标 `--out` 文件已存在则拒绝覆盖（`wx`），避免误改已冻结的审核清单。
   - 清单文件（`version: "app-data-closure-manifest/1"`）仅包含：`snapshot`（主文件 `sha256` 与字节数）、`matched`、按系统事项 `id` 严格递增排列的完整 `{ id, pre_close_hash }[]`、`candidate_set_sha256`（完整选集与每件前态哈希的 SHA256）、`skipped_by_reason` 以及结构化两级回退方案 `rollback_plan`；不含任何事项标题、提交人、业务正文、内网地址或本地路径。
   - 维护窗停写并再次核验时，先执行只读核对（或直接在 `close` 传入 `--manifest`）：
     ```sh
     node scripts/work-item-app-data-closure.mjs verify-manifest --db <停写快照绝对路径> --manifest <收口清单绝对路径>
     node scripts/work-item-app-data-closure.mjs close --db <停写目标库绝对路径> --batch <唯一批次号> --manifest <收口清单绝对路径>
     ```
   - `verify-manifest` 会先核清单自身版本、排序、去重与 `candidate_set_sha256` 完整性，再对照离线库现算候选集与每件 `pre_close_hash`，精确报出 `added_ids`、`removed_ids`、`changed_ids`；只要有任何漂移即返回非零退出码。
   - `close --manifest` 在同一个 `BEGIN` 事务内执行与 `verify-manifest` 相同的全量核验，只要候选集合新增、消失或任一件状态/来源哈希变化（即便件数恰好相同），整批拒绝并零写入。重复以同批次号重跑时，会核对原批次落账的对象集合与首次收口绑定的 `candidate_set_sha256` 摘要；若对象集合不一致、相同 ID 但前态指纹不同，或原批次首次收口未绑定清单摘要，均拒绝并零写入，不会将未核同的清单标为已验证。
   - 未获原生产授权前，只做到离线副本的 `dry-run` / `manifest` / `verify-manifest` 为止，不执行 `close`、`undo` 或任何生产写入。

## 两级回退方案

执行收口前必须同时固化以下两级回退路径（清单 `rollback_plan` 字段同步携带）：

1. **首选回退：同库只增整批撤销（`undo`）**
   - 适用条件：收口批次内所有事项在收口后均未发生新事实、元数据修改或来源事件变化。
   - 步骤：
     1. 确认全部写者已停止，目标库无活跃写连接和未合入侧文件；
     2. 运行 `show --db <目标库绝对路径> --batch <批次号>` 核对批次状态为 `closed` 且件数与清单一致；
     3. 运行 `undo --db <停写目标库绝对路径> --batch <批次号>`，工具在事务内先全员校验每件仍为 `dropped`、最新日志为本次 `batch-close` 且 `closed_hash` 未变，再只增追加 `batch-undo`（`dropped -> draft`）与撤销回执；
     4. 再次运行 `show` 确认状态变为 `undone`，并抽核事项与日志顺序后，经授权恢复写者。
   - 原子性保证：只要任一件出现事后活动或指纹漂移，`undo` 整批拒绝且零写入，绝不做“部分恢复”。
2. **兜底回退：当窗冷备整库回滚（`cold-backup-restore`）**
   - 适用条件：首选 `undo` 因事后活动/漂移整批拒绝，或维护窗内出现宿主/文件异常无法继续时启用。
   - 步骤：
     1. 保持全部写者停止，禁止在未完成核验前启动服务；
     2. 核对维护窗前冷备主文件的 SHA256 与清单 `snapshot.sha256` 及保管方回执一致；
     3. 移走当前目标库及残留 `-wal` / `-shm` / `-journal` 侧文件，将冷备单文件原位恢复为目标库；
     4. 对恢复后的单文件执行 `verify-manifest`（或 `dry-run`），确认候选集与 `candidate_set_sha256` 回到收口前一致状态；
     5. 留存故障与恢复回执，经原生产授权确认后再恢复写者。

开发侧用合成库覆盖正例与排除例；合成结果不是现存件数，也不是生产演练已完成。正文第 4 条的 SOP 运行和历史批次不进入此选集。反例提示：只有空 `work_items` 而缺历史、来源或关联表的残缺库，在未含 schema 闸门的旧工具中可能返回退出 0 和 `matched: 0`；新版会拒绝，旧输出不得采信。

## 事实、批次与冲突

close 追加 batch-close 系统事实，从 draft 迁到 dropped，原因固定“只通知事件，按 #1087 收口”；不伪造人员上报或放弃回执，不删除原件或修改来源。undo 只追加 batch-undo，回 draft。普通 apply(Fact) 仍拒绝这两种维护输入。
事项日志和批次回执都有库层只增不改/不删除/不替换保护；改状态仍须对应最新日志的 to_state。同批 close、undo 重跑不多写，空批次也固定最初集合，撤销后的同号不能再 close。
撤销前先核整批：每件必须仍为 dropped、最后日志恰为本次 batch-close，整行索引、来源事件、来源日志序号与附件/请求/投递计数指纹未变化。任何一件有新事实或元数据变化，整批拒绝，不尝试“尽量恢复”部分成员。
事后需要再次维护已有历史的对象时，先在原授权链给出具体范围差异；本工具不会隐式复活或反复收口它们。

## 开发验证

合成库测试入口为 node scripts/work-item-app-data-closure-test.mjs，包含正常选集、只读 DB/WAL/SHM 字节不变、内容不外露、普通事实拒绝维护、空批幂等、整批撤销冲突和账本守卫；已登记到 CI 与秒级快基线。生产执行不属于这份测试。

评审的非阻断变异里，两条不再单独补测并在此注明理由：`close_seq` 比较（M15）与后面「最后一条日志恰为本次 batch-close」的事实名检查基本等价，去掉前者仍会被后者挡下；`undo` 拒绝 `scope` 参数（M21）只有库函数层面才有意义，CLI 的 undo 本来就不接受 `--scope`。其余存活变异（默认口径的 `receipt_at`、清单口径与原因的一致性、undo-check 的账本就绪）都已在这份测试里补了对应断言。
