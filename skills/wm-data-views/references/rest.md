# REST 入口

页面和脚本用的入口，都在 `/api/bench-views` 下面，用登录账号（cookie）进；MCP 会话的令牌进不了这些地址，会话用的是同名的 MCP 工具。部署方设了 `WM_BENCH_VIEWS=on` 才开；关着的时候每一条都回 404（`bench_views_off`）。

## 谁进得来

| 来的是谁 | 结果 |
|---|---|
| 有管理层授予（范围「全部」）的登录账号 | 所有台，读、写、拍板都行 |
| 在台所绑的领域上有已放行授予的人（范围 `area:<领域>`：领域成员、领域负责人，或带这个范围的组织角色） | 这个领域的台：读、写按授予的角色给；拍板（批 MCP 授予、把新台登记到本领域）要带拍板的授予 |
| 别的领域的人 | 403：读也不行（看不出台存不存在） |
| 只有普通员工授予的登录账号、没有授予的人 | 403。驾驶舱里的视图面板显示「你看不到这个台的数据」 |
| 没登录 | 401 |
| 管理口令、系统管理员 | 403：台里是业务数据，看不了、也改不了 |
| 带跨站标记的请求 | 403 |

几条要知道的：

- 台没绑领域时，只有管理层进得来。
- 光是被设成团队负责人、在团队里，进不来：要有放行过的授予。授予还在待放行时也进不来。
- 部门已经清退（2026-12）：部门范围（`dept:`）的授予一律不认，台和授予都按领域（`area:`）判。
- 细到团队的台：同领域的人里，只有这个团队的负责人、成员的主人，和有领域拍板授予的人写得了。
- 台的清单只列你进得去的台；一个都没有就是 403。

## 地址

`<台>` 是台的标识，`<集>` 是数据集的名字。请求体和工具的参数同名；应答就是工具的结果。

| 做什么 | 方法和地址 | 对应的工具 |
|---|---|---|
| 列出台 | `GET /api/bench-views`；加 `?include=views` 时每个台多带 `views:[{key, title}]`（打不开的台、还没有视图的是空的，库读不到的是 `null`） | — |
| 登记一个台 | `POST /api/bench-views`，`{ slug, title, department?, team_host?, team? }`（字段名沿用 `department`，填领域标识；管理层可以不绑；别的人只能登记到自己有拍板授予的领域） | — |
| 改绑、解绑 | `PUT /api/bench-views/<台>/binding`，`{ department, team_host?, team?, note? }`（`department` 填领域标识，给空串是解绑；只有管理层。领域变了，这个台上批给 MCP 会话的授予会全部收回、没定的申请驳回，应答里给出各有几条） | — |
| 对应市场登记的台 | `PUT /api/bench-views/<台>/workbench`，`{ workbench_id, note? }`（`workbench_id` 是登记的台号，给 `null` 是去掉对应；只有管理层。一个登记的台最多对应一个视图台，已被占的回 409。登记新台时 `POST /api/bench-views` 也可以带 `workbench_id`）。清单里每个台带 `workbench_id`，没对应的是 `null` | — |
| 视图台页面的入口（页面菜单用） | `GET /api/bench-views/<台>/entry`（`<台>` 也可以写卡片编号）：回 `{ bench, version, title, default_view, views:[{key, title}] }`；读不到、不存在、没有视图描述的一律同一个 404 | — |
| 列出数据集 | `GET /api/bench-views/<台>/datasets` | `dataset_list`（写 `dataset` 只看一个） |
| 建、改数据集 | `PUT /api/bench-views/<台>/datasets/<集>`，请求体是定义（不用再写 `name`） | `dataset_define` |
| 只改数据集说明 | `PUT /api/bench-views/<台>/datasets/<集>/description`，`{ description, base }`（`base` 是你读到的定义版本号，版本变了回 409、不覆盖；列、主键和数据不动；和改定义同一个权限；个人令牌不能用） | — |
| 写行 | `POST /api/bench-views/<台>/datasets/<集>/rows?op=replace`（或 `upsert`、`append`、`delete`），**请求体就是行的数组**（`delete` 时是主键的数组）。整份替换时确实整列都空的列，在地址里点名：`&empty_columns=a,b` | `dataset_replace` 等四个 |
| 查询 | `POST /api/bench-views/<台>/query`，`{ query, params }` | `dataset_query` |
| 列出快照 | `GET /api/bench-views/<台>/datasets/<集>/snapshots` | `dataset_snapshots` |
| 手工留快照 | `POST /api/bench-views/<台>/datasets/<集>/snapshots`，`{ note }` | `dataset_snapshot` |
| 退回快照 | `POST /api/bench-views/<台>/restore`，`{ snapshot_id, note }` | `dataset_restore` |
| 删除数据集（属主签票） | `POST /api/bench-views/<台>/datasets/<集>/drop/precheck`（#1439：属主/管理层专用，签发一张绑当前行数的一次性确认票，给 MCP `dataset_drop` 的 `confirm_token` 用） | `dataset_drop`（有数据的集） |
| 删除数据集 | `DELETE /api/bench-views/<台>/datasets/<集>`（`?note=` 可选；要管理层授予，和退役同一档；#1439 起**默认只删 0 行空集**，有数据的集须先用上面的 precheck 票）。删前自动留快照，应答带 `snapshot_id` 和原定义 `definition`；被视图、报告绑定或别的数据集的列 `ref` 引用时 409，公共区的不删 | `dataset_drop` |
| 物理清理退役数据集 | `DELETE /api/bench-views/<台>/datasets/<集>/retired`，`{ confirm_name, reason }`（`reason` 必填，记入持久回执和变更记录；`?note=` 可选；要管理层授予，暂与删除同档）。只对退役态放行；保留期 `WM_RETIRE_PURGE_AFTER_MS` 未配置时永远拒绝（fail-closed）；删前自动留快照，应答带 `snapshot_id` 和原定义 `definition` | `dataset_purge` |
| 读视图描述 | `GET /api/bench-views/<台>/view`（`?version=<n>` 读指定的一版） | `view_get` |
| 存视图描述 | `PUT /api/bench-views/<台>/view`，`{ doc, base, note }` | `view_put` |
| 版本清单 | `GET /api/bench-views/<台>/view/versions` | `view_versions` |
| 两版的差异 | `GET /api/bench-views/<台>/view/diff?a=<n>&b=<n>` | `view_diff` |
| 回退 | `POST /api/bench-views/<台>/view/rollback`，`{ to, base, note }` | `view_rollback` |
| 取数（页面用） | `GET /api/bench-views/<台>/render?view=<键>&p.<筛选项>=<值>` | — |
| 提交表单（页面用） | `POST /api/bench-views/<台>/form`，`{ view, block, version, values }` | — |
| 留痕 | `GET /api/bench-views/<台>/log` | — |
| 看这个台上的 MCP 授予和申请 | `GET /api/bench-views/<台>/mcp-grants` | — |
| 批准或驳回一条申请 | `POST /api/bench-views/<台>/mcp-requests/<编号>`，`{ approve, note }` | — |
| 整份改一个会话在这个台上的工具 | `PUT /api/bench-views/<台>/mcp-grants`，`{ session, tools, note }`（`tools` 给空数组就是全收回） | — |

几条规矩：

- **幂等键走请求头** `Idempotency-Key`（写行、提交表单）。
- **一句说明写在地址里** `&note=…`（写行）：这次写的是什么、从哪来，「数据集管理」页的「最近写入」里看得到。
- **编号要写成数字**：请求体里的 `snapshot_id`、`base`、`to`、`block`、`version` 写成文字（`"1"`）会被拒；查询串里的 `version`、`a`、`b` 写错了也会被拒，不会当成没写。
- **大的写入**：写行的那一条不经市场的 JSON 解析，请求体原样递给台库：整份替换最大 32 MB，追加、更新、删行最大 16 MB（见 `limits.md`）。别的地址的请求体是普通 JSON，不要往里塞大数据。
- 出错的应答是 `{ error, message, details }`，`error` 就是 SKILL.md「出错了怎么办」那张表里的代号；另有 `bench_not_found`（台没登记）、`bench_views_forbidden`、`bench_views_admin_token_denied`、`bench_views_cross_origin_denied`、`login_required`。
