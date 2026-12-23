> 状态：已归档（2026-12-24）。原因：页面和来源随 #1094 删除，用途由全景的「等你拍板」承接；第一节的线上收尾也做完了，2026-12-24 读生产核过，那张卡片是停用状态。要撤回停用，步骤仍看下面第一节第 4 条，脚本是 `scripts/ops/retire-owner-pending-card.mjs`。相关：#1094。原位置：`docs/owner-pending-board.md`。下面是原文，未改。

# 待属主看板（`/owner-pending`）——已退役（#1094）

> **现状**：页面、「关注」里的 `owner-pending` 来源和它的答法都已删除。`/owner-pending` 和它下面的地址跳回全景（`/`）的「等你拍板」；扩展照样拿不到这个路径。下文第一节是线上收尾步骤，其余是退役前的说明，留作历史。
>
> 退役理由：用途已全部由全景的「等你拍板」承接；页面的信任根是 Odoo 历史登录（#823、#841 已下线）加 `mcp:owner-board` 会话，留着只会让人以为还有第二个入口。

## 线上收尾（生产动作，由运维席执行，本仓改动不做）

代码合入、上线之后，库里那张地址为本站 `/owner-pending` 的外部台卡片和它的变量还在，只是没有页面和来源再读它。按顺序：

1. **只读预检并确认目标卡片 id**：只读打开库，校验来源（绝对 URL 卡片须带 `--origin <本站 http(s) origin>`）与外部台类型（`type='web'`），确认待停用 `card_id`、启用状态与变量条数（不输出任何变量内容）：
   ```bash
   node scripts/ops/retire-owner-pending-card.mjs --db <DATA_DIR>/workbench-market.db --origin <https://本站> --json
   ```
2. **只读导出保全、校验快照并停用卡片（不删行）**：必须显式传入第 1 步确认的 `--card-id <id>` 与全新归档路径（严禁覆盖原始保全）。脚本按以下顺序执行：
   1) 以不可覆盖方式写出 `0600` 原始保全归档 JSON 与伴生 `.sha256`，并回读归档正文与 `.sha256` 双方校验一致；
   2) **先**以不可覆盖方式落盘预提交回执 `<归档>.receipt.json`（状态 `pending-commit`，即「已准备、待提交」）；
   3) 进入 `BEGIN IMMEDIATE` 写事务，复核卡片与变量快照未变后条件更新 `enabled=0`（校验 `changes=1`），并在**同一事务内**把本次 `operation_id` 的提交归属证据写入库内 `ops_retire_journal`（含 `card_id`、`before_updated_at`、`after_updated_at`、`snapshot_sha256`、`vars_sha256`、`archive_sha256`）；
   4) 事务 `COMMIT` 成功后，将 `<归档>.receipt.json` 原子升级为已提交状态（`committed`，补写 `after_updated_at`）。
   **保全顺序与存放纪律**：归档 JSON、伴生 `.sha256`、操作回执 `<归档>.receipt.json` 与库内 `ops_retire_journal` 记录四者**缺一不可、均须保留**；归档、摘要与回执放进私有仓库或运维归档区，内容不进公开仓、issue 和 PR，公开处只贴命令返回的 `operation_id`、`card_id`、`vars_count` 与 `archive_sha256`：
   ```bash
   node scripts/ops/retire-owner-pending-card.mjs --db <DATA_DIR>/workbench-market.db --apply --card-id <id> --origin <https://本站> --archive <私有归档目录>/owner-pending-archive.json --json
   ```
3. **核对**：主页和市场上看不到这张卡片（且健康探测不再对 `/owner-pending` 超时报警）；打开 `/owner-pending` 落到全景；「关注」接口的 `sources` 里没有 `owner-pending`。
4. **按回执撤回与状态处置（先恢复卡片，再决定是否降版）**：
   - **顺序要求（严禁先降版）**：回滚脚本强依赖本版本对 `pending-commit` 回执与库内 `ops_retire_journal` 的校验逻辑。如需撤回，**必须先使用支持该记录格式的本版本脚本完成卡片恢复并确认生效，再决定是否回滚代码版本**；切勿先降版导致无法核对 `pending-commit` 回执或 `ops_retire_journal`。
   - **三类状态核对顺序**（均依次校验：归档与 `.sha256` 一致 → 回执 `operation_id`/`card_id` 与归档一致 → 库内 `ops_retire_journal` 未曾回滚且提交归属匹配 → 停用后卡片与变量未变）：
     - **已提交（`committed`）**：回执已升级完成，脚本核对归档、`.sha256`、回执、库内 `ops_retire_journal` 与当前库 `after_updated_at` 及变量摘要一致后，同事务恢复 `enabled=1` 并写入 `rolled_back_at` 防重放。
     - **已准备（`pending-commit`，回执升级未完成）**：若写事务提交前后进程中断导致回执停留在 `pending-commit`，先用本版本脚本按回执执行回滚核验；脚本仅在库内 `ops_retire_journal` 存在与本次 `operation_id` 完全匹配的同事务提交记录（含 `before_updated_at`、`after_updated_at`、三项摘要、身份字段及未回滚标记）且当前库状态一致时，才恢复 `enabled=1` 并写入 `rolled_back_at`。
     - **提交结果待对账（缺证或不匹配）**：若库内缺少本次 `operation_id` 的 `ops_retire_journal` 提交证据、记录字段与回执不符、已回滚过、摘要被篡改或停用后卡片/变量已被他人修改，脚本将直接报「待对账」或拒绝错误并**保持库内原态不动**。遇到此类报错时，**维持原态并交获准运维席人工对账处置，严禁通过重试停用或手动 SQL 启用去消除报错**。
   ```bash
   node scripts/ops/retire-owner-pending-card.mjs --db <DATA_DIR>/workbench-market.db --rollback --card-id <id> --origin <https://本站> --receipt <私有归档目录>/owner-pending-archive.json.receipt.json --json
   ```

以下为退役前的说明。

---

全机唯一一张「等属主决定或动手」的清单。属主回来时只看这一处，在页面上直接答复。

服务端不新增接口，全部用现成的工作台变量（#336）和常量的作者锁（#450）。页面在市场主站、和主站同源，不是沙箱自产台。

## 数据放在哪

数据放在一张专用外部台卡片的变量里。这张卡片的地址填本站的 `/owner-pending`，页面按这个路径找它；没登记，或登记了不止一张，页面都会报出来，不会去猜。外部台的变量只有管理员（口令或 Odoo 管理员）和获授权的 MCP 会话能读，台令牌和匿名请求都读不到。

| 键 | 谁写 | 内容 |
|---|---|---|
| `config.owner` | 属主本人的 Odoo 登录（第一次打开页面时登记） | `{owner_login, writers: ["mcp:<会话名>"]}` |
| `item.<NN>` | 登记身份（`writers` 中的会话） | `{question, checked, waiting_for, first_raised, last_change, source, status?: "withdrawn", history_answer?: {summary, date}}` |
| `answer.<NN>` | 属主本人的 Odoo 登录 | `{summary, date}` |

三类键都是**常量**。常量记作者，作者只认个人身份 `mcp:` 或 `odoo:`，只有作者本人能带 `override` 和 `reason` 修订。管理员口令、台令牌和别的会话都改不了。

页面只采信作者对得上的记录：
- `config.owner` 的作者必须正是 `odoo:<owner_login>`。
- `item.*` 的作者必须在 `writers` 里。
- `answer.*` 的作者必须是 `odoo:<owner_login>`。

对不上的一律列进「来源不符」并点名作者，不当作事项，也不当作答复。

状态有四种，排序依次是：
- **待办**；
- **历史答复**：迁移时由登记身份写进 `history_answer`，未经本页属主确认，标签和属主答复分开；
- **已答复**：有属主本人的 `answer.<NN>`；
- **撤回**：登记身份写了 `status: "withdrawn"`。行里会显示撤回者和 `withdraw_reason`。

**信任根**：页面顶部醒目显示「本看板属主：odoo:&lt;login&gt; · 登记身份：…」。服务端并不知道谁是真属主，`config.owner` 谁先登记就归谁。所以如果顶部显示的不是属主本人，本看板就作废：要在部署机本机用命令行清理 `config.owner`，再由属主重新登记。上线步骤因此要求属主当场建卡、当场登记，中间不留空窗。

## 答复的效力

页面上作者验证为属主的 `answer.<NN>`，可以当作属主对该事项的答复。但如果是生产或不可逆动作的授权，仍要在授权登记表里引用这条答复登记一笔，才能生效。页面顶部有一行提示。

属主答复时，页面只带浏览器的 Odoo 会话，**不带管理员口令**。口令是共享身份，用它写出来的常量没有作者，页面不认。

## 上线步骤

1. **建登记身份**（属主）：
   - 在「MCP 网关」页新建会话，名字定下来就别改，例如 `owner-board`。
   - 只授权三个工具：`workbench_vars_get`、`workbench_vars_set`、`workbench_list`。
   - 令牌只显示一次。属主本人把它写进登记方所在机器的 MCP 客户端配置，作为 `Authorization: Bearer` 请求头，配置文件权限设成 `0600`。
   - 任何代理都不读、不打印、不复制这个令牌；它不进仓库、文档或日志。
2. **建看板台并当场登记**（属主本人，连续完成，中间不留空窗）：
   - 用 Odoo 管理员账号登录市场，新建一张外部台卡片，类型 `web`，地址填 `<本站地址>/owner-pending`。
   - 紧接着打开 `/owner-pending`，点「我是属主，登记」，登记身份填第 1 步的会话名，例如 `mcp:owner-board`。
3. **核对信任根**：
   - 页面顶部显示的属主应是属主本人的登录名。
   - 用 `GET /api/workbenches/<看板台 id>/vars/config.owner/audit`（管理员）核对：`create` 那一行的 `actor` 应为 `odoo:<属主>`。
   - 两者有一项不对，就按上面「信任根」一节作废并重来。
4. **迁入事项**（登记身份）：
   - 用 `workbench_vars_set` 把事项逐条写成 `item.<NN>`（`kind: "const"`）。
   - 已经答复过的事项，在 item 里写 `history_answer`。
   - 撤回时带 `override`、期望 `revision` 和 `reason`，把 `status` 改成 `withdrawn`，并写 `withdraw_reason`。
5. 把看板台 id 告诉负责每天审计抽查的一方。

## 令牌吊销与轮换（属主执行）

- **吊销**：在「MCP 网关」页对该会话点「吊销」，令牌立即失效，审计行保留。
- **轮换**（例如怀疑令牌外泄，或定期更换）：
  1. 会话名不能重复，所以在「MCP 网关」页新建一个会话，例如 `owner-board-2`，授权同样的三个工具，令牌写进客户端配置后删掉旧令牌。
  2. 属主用 Odoo 管理员账号打开看板页，点顶部的「修订登记身份」，把 `mcp:owner-board-2` 加进列表后保存。页面带 `override`、当前 `revision` 和 `reason` 修订 `config.owner`，写完会回读核对。只有属主本人能改，别的管理员和口令都改不了。
  3. 确认新会话写入正常后，在「MCP 网关」页吊销旧会话。旧会话吊销后可以留在列表里：它写过的事项照常采信，它也写不进新内容。只有怀疑旧令牌泄露、要作废它写过的内容时，才从列表里去掉；去掉后它写过的事项会列为「来源不符」，需要用新会话重新登记。
  4. 新会话改不了旧会话写的事项（常量只有作者能改）。要修订旧事项时，有两个办法：用新编号重新登记、旧事项标撤回；或者在部署机本机用命令行把作者移交给新会话（REST `PUT …/vars/item.<NN>` 带 `owner`，只有本机命令行可以）。

## 已知限制

- MCP 授权还不能限定到单个台（#452）：登记身份能改所有台的**非常量**变量，常量不受影响。缓解办法：只授上面三个工具，登记身份只写本看板台的 `item.*`，每天按审计抽查 `mcp:<会话名>` 的全部写入。#452 做完后，马上把授权收紧成 `工具@看板台`。
- `config.owner` 谁先登记就归谁：服务端不知道谁是真属主。缓解办法是属主当场建卡、当场登记，并核对审计；抢先登记在页面顶部看得出来。冒烟 B7 覆盖了这种情况。
- 键可能被抢占：其他 Odoo 管理员，或获授权的会话，可能抢先建 `answer.<NN>` 或 `item.<NN>`。页面会把它列为「来源不符」并点名作者，属主在这个编号上写不进去，回 409。清理要在部署机本机用命令行带 `override` 和 `reason` 删除，删除会记审计。
- 审计：`GET /api/workbenches/<id>/vars/<key>/audit`，管理员可读，记录操作人、revision 和值的 sha256。
