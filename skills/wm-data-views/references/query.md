# 查询描述

不写 SQL，给一份 JSON。组件里的 `query` 和 `dataset_query` 用的是同一种写法。

```json query
{ "dataset": "orders",
  "filter": [ { "col": "day", "op": ">=", "value": "2026-01-01" }, { "col": "region", "op": "in", "values": ["东区", "南区"] } ],
  "group": ["region"],
  "measures": [ { "as": "n", "fn": "count" }, { "as": "total", "fn": "sum", "col": "amount", "label": "金额" } ],
  "sort": [ { "col": "total", "dir": "desc" } ],
  "limit": 50 }
```

## 全部的键

| 键 | 说明 |
|---|---|
| `dataset` | 必填。数据集名 |
| `select` | 明细查询取哪些列；不给就是全部列。有 `group` 或 `measures` 时不能写 |
| `filter` | 筛选条件的数组，各条之间是「并且」。最多 20 条 |
| `group` | 按哪些列分组。一项写列名，或写[分段](#分段按边界切按序号排) |
| `measures` | 聚合：`{ "as": 别名, "fn": 函数, "col": 列, "label": 显示名, "where": 条件, "format": 显示格式 }`。`as`、`fn` 必填。最多 12 个。`where` 见[条件度量](#条件度量只算满足条件的行)。`format` 写法同[列的显示格式](datasets.md#列的显示格式)（如 `{ "decimals": 1 }`），写了就盖过从原列沿用的格式；不写时合计、平均、最小、最大沿用原列，计数不沿用 |
| `sort` | `{ "col": 列, "dir": "asc" 或 "desc" }`，`dir` 不写是 `asc`。最多 8 项。聚合查询只能按输出列（分组列和别名）排；不写 `sort` 时，聚合按分组列升序、明细按写入的先后 |
| `limit` | 1～5000，不给是 200 |
| `offset` | 跳过多少行 |
| `current_only` | 只用于公共区的数据集（带来源列的）：`true` 时每条更正链只取最新那行。更正链不分叉：写的时候只能更正链头（还没被更正过的那行），更正已经被更正过的行会被拒。那种数据集还能读来源列 `_area`、`_task`、`_batch`、`_grant`、`_upstream`、`_supersedes` 和行号 `_row`（选、筛、排序都行），它们由服务端填，写不进去 |

列名写错了，报错的 `details` 里会列出这个数据集有哪些列、什么类型，照着改；比较符写错了也会列出能用的。写了上面没有的键会被拒，报错里会列出这一处能用的键（比如 `filter` 的一条只认 `col`、`op`、`value`、`values`；`measures` 的一项只认 `as`、`fn`、`col`、`label`、`where`、`format`）。

没有连表，没有子查询，没有自己写的表达式。要两个数据集的数放在一起，就在写入的时候算好放进一个数据集。

## 筛选的比较符

| `op` | 意思 | 备注 |
|---|---|---|
| `=`、`!=`、`>`、`>=`、`<`、`<=` | 比大小 | 值的写法要和列的类型一致（日期列给 `"2026-01-01"`）。数字、日期等列写 `!= ""` 等于 `not_null`（填了的）；`= ""` 不认，查没填用下面的 `is_blank` |
| `in` | 在这几个值里 | 用 `values` 给数组，1～200 个 |
| `is_null`、`not_null` | 空 / 不空 | 不用给值。只认真正的空：文本列写进去的 `""` 是一个值，`is_null` 查不到 |
| `is_blank` | 没填 | 不用给值。NULL，或者文本列里是空串、只有空格换行（含全角空格）。数字、日期等列写不进空串，等同 `is_null`。**查缺用它**：`{ "col": "lead_time", "op": "is_blank" }` |
| `contains` | 文本里包含（区分大小写） | 只用于文本列 |
| `prefix` | 以它开头 | 文本列、日期列、时间列。**按月筛日期就用它**：`{ "col": "day", "op": "prefix", "value": "2026-01" }` |

## 聚合函数

`count`（不给 `col` 就是数行数，等于 `COUNT(*)`；给了 `col` 是数这一列不为空的行）、`count_distinct`（数不同的值）、`sum`、`avg`、`min`、`max`。`sum` 和 `avg` 只用于数字列。

## 条件度量：只算满足条件的行

度量带 `where`，就只对满足这些条件的行算；写法和 `filter` 一样（同样的比较符，也能写 `$参数`，参数没给时那一条不生效）。一个查询里可以同时出「总数」和「好的有几个」，**写入方不用再先算好放进宽表**：

```json query
{ "dataset": "orders", "group": ["region"], "measures": [
  { "as": "n", "fn": "count", "label": "订单数" },
  { "as": "late", "fn": "count", "where": [ { "col": "status", "op": "=", "value": "late" } ], "label": "超期单" },
  { "as": "late_amount", "fn": "sum", "col": "amount", "where": [ { "col": "status", "op": "=", "value": "late" } ], "label": "超期金额" }
] }
```

没有满足条件的行时，计数是 0，求和、平均、最小、最大是空。

**查一张表每列缺多少，一次问完。** 一列写一个度量，一次最多 12 列；列更多就分几次，不要一列查一次。`is_blank` 哪种类型的列都能用，不用按类型换写法：

```json query
{ "dataset": "orders", "measures": [
  { "as": "n", "fn": "count" },
  { "as": "no_region", "fn": "count", "where": [ { "col": "region", "op": "is_blank" } ] },
  { "as": "no_amount", "fn": "count", "where": [ { "col": "amount", "op": "is_blank" } ] },
  { "as": "no_day", "fn": "count", "where": [ { "col": "day", "op": "is_blank" } ] }
] }
```

## 分段：按边界切，按序号排

`group` 的一项写成 `{ "col": 列, "as": 别名, "bucket": [边界…], "labels": [说法…], "label": 显示名 }`，就把整数列或小数列按边界切成几段来分组。**分段和序号不用写入方先算。**

```json query
{ "dataset": "orders", "group": [ { "col": "amount", "as": "band", "bucket": [100, 500, 1000], "labels": ["小单", "中单", "大单", "特大单"], "label": "金额段" } ], "measures": [ { "as": "n", "fn": "count" } ] }
```

- 边界 1～20 个，严格递增；段是「小于第 1 个」「第 k 个到第 k+1 个（含下不含上）」「大于等于最后一个」。
- `labels` 不写就按边界生成（`<100`、`100–500`、`≥1000` 这样）；写的话个数是边界数加 1。
- 输出两列：`as`（这一段的说法）和 `<as>_order`（序号，从 0 起）。空值单独一组，两列都是空，排在最后。
- 不写 `sort` 时按序号排；`sort` 写说法列 `as` 也是按序号排。柱状图横轴用 `as` 列就是排好序的。
- 只用于整数列、小数列。跨数据集的数仍然不连表，照旧由写入方合进来。

## `$参数`：跟着筛选栏变

值写成 `"$名字"`，就是取这个视图筛选栏里叫这个名字的字段现在的值：

```json query
{ "dataset": "orders", "filter": [ { "col": "day", "op": "prefix", "value": "$month" } ], "measures": [ { "as": "v", "fn": "sum", "col": "amount" } ] }
```

- 那个字段没填（人选了「全部」），这一条筛选就不生效。
- 参数名必须在同一个视图的筛选栏里声明过，否则保存视图时被拒。
- 筛选栏的值都是文本，拿去比数字列、布尔列时会自动转；转不了（比如拿月份去比日期的 `>=`）这个组件会显示出错，别的组件照常。

## 系统数据集：本台的报告清单 `_reports`

台上出过的每一份正式报告，自动是只读数据集 `_reports` 的一行，**不用再另建、手填一份报告清单**。列：`id`（报告编号）、`dimension`（维度）、`subject`（事物）、`layer`（层：事物标识冒号前的前缀，如 `entry`、`ptype`、`item`）、`conclusion`（这份报告 `conclusion` 类论断的正文，多条用「；」连起来）、`next_step`（下一步：`next-step` 类论断的正文，取法同结论；维度模板没声明这一类时为空）、`producer_kind`（人还是 AI）、`created_at`（生成时间，毫秒）、`superseded_by`（被哪一份更正了；链头为空）。
```json
{ "dataset": "_reports", "filter": [ { "col": "superseded_by", "op": "is_null" }, { "col": "layer", "op": "=", "value": "item" } ], "select": ["id", "subject", "conclusion"], "sort": [ { "col": "id", "dir": "desc" } ] }
```

- 只在视图的组件里能用，并且看页面的人要有读本台报告的权限；没有的，这个组件显示「没有权限」、不给行也不给条数，同一页的别的组件照常。
- `dataset_query`、数据集清单、报告绑定里都没有它；不能做表单、写不进去。试算的报告不进清单。
- 原来手填的报告清单数据集，改用它之后可以撤掉；手填的「下一步」要等维度模板声明了 `next-step` 类论断（照原样走模板复核）再撤。
- `conclusion`、`next_step` 每列最多合并前 20 条论断（按论断键的序号）；某一份报告同一类超过 20 条时，列末标「……（共 N 条）」，全文看报告本身。

## 结果

`{ dataset, columns: [{ name, type, label, role }], rows: [{…}], truncated }`。`truncated` 为真表示数据不止这些（到了 `limit`）。一次取回的内容（各格字符数相加）超过 800 万会被拒：少取几列，或者把 `limit` 调小。

## 业务口径去哪查

「异常」「完成」这类说法对应数据里的哪个值，看 `dataset_list` 里列的 `values`（取值说明，比如 `{ "ok": "正常", "bad": "异常" }`）。没写取值说明的，问派任务的人或台的管理层，不要自己定一个口径；定了口径的，请建台的人把它写进列的 `values`（见 datasets.md）。视图里组件的 `value_labels` 只管页面上怎么显示，不是口径的来源。
