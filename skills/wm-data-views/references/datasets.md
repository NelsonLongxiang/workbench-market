# 数据集：列、值、改列、快照

## 建新表之前：先看有没有能接着用的

一个台最多 50 张表，退役的也占位置。按月份、批次、站点各建一张，几个月就占满，视图和汇总还要跟着一张张改。所以来了新需求、换了来源、要加列或换主键时，先查再建：

1. `dataset_list` 看现有的表（说明、列、主键、行数），名称相近和列相近的都看。这份清单接着用就行，改过定义再重读，不用每一轮都读。退役的不在清单里，在「数据集管理」页看得到；名称和退役的撞了，建的时候会报出来。
2. 比五样：装的是什么、一行代表什么、主键、单位和币种、口径。

| 比下来 | 怎么做 |
|---|---|
| 五样都一样，只差月份、批次或站点 | 写进那一张：用已有的那一列区分，主键里要含这一列。`dataset_upsert` 按主键写，同一批再写一次不会多出行 |
| 五样都一样，但那张表没有能区分的列 | 先加一列（可空），给原来的行补上值，再改成必填、放进主键（见「改列」） |
| 列像，但单位、币种、口径或一行代表什么不一样 | 各用各的表，把差别写进各自的 `description`。列一样不等于能合 |
| 拿不准：说明没写，没人认得 | 先不并，也不删，去问维护方 |
| 查不了：没有授予、读失败、上一次写有没有成不知道 | 先把那一次查清（`dataset_list` 只看那一张），不当成「没有」去新建 |

例：一月、二月的读数在同一张表里，靠 `month` 区分，三月来了照样往里写。

```json dataset
{ "name": "meter_readings", "title": "抄表读数", "key": ["month", "meter_id"],
  "description": "用途：看每块表每月用了多少。来源：每月的抄表单。口径：一行是一块表一个月的读数，单位千瓦时。维护方：巡检席每月更新。",
  "columns": [
    { "name": "month", "type": "text", "label": "月份" },
    { "name": "meter_id", "type": "text", "label": "表号" },
    { "name": "area", "type": "text", "label": "区域" },
    { "name": "reading", "type": "decimal", "label": "读数" }
  ] }
```

```json upsert:meter_readings
[ { "month": "2026-01", "meter_id": "M1", "area": "东区", "reading": 120.5 },
  { "month": "2026-02", "meter_id": "M1", "area": "东区", "reading": 98 } ]
```

新建的表和已有的列几乎一样时（列名和类型都对得上的占到八成，退役的也比），应答里带 `similar`（最像的 3 张：名称、主键、行数、哪几列不一样）和一句 `similar_note`。这只是提示，表已经建好：该写进那一张的就写进去，把这张空的删掉；不该并的就留着。

不用的表怎么清：先在「数据集管理」页看清楚谁在用（视图、别的表、最近有没有会话直接读过），再问维护方有没有定时任务、仓库外的程序在读写。空着的、退役的也照查，这两样都不说明没人用。确认没有再删，删前自动留快照，删错了能找回（见「快照与退回」）。

## 起名

- 数据集名、列名：小写字母开头，只含小写字母、数字、下划线，最多 48 个字符（`orders`、`unit_price`）。
- `title`、列的 `label` 是给人看的显示名，最多 64 个字符，可以是中文。
- `description` 是**数据集说明**（#1287 起服务端有这一列，MCP `dataset_define` 与 REST `PUT /api/bench-views/<台>/datasets/<名字>` 都能写，读回一致）：一段话写**用途 / 来源 / 口径 / 维护方**，最多 1000 字。**改定义时省略它 = 不改**（已写的说明保留、不涨版本）；要清空必须显式给空串。新建时不写就是空串，旧数据集不会被追溯改写。

## 列的类型和值怎么写

| 类型 | 值的写法 | 例 | 常见的错 |
|---|---|---|---|
| `text` | 文本，最多 1 万个字符 | `"东区"` | 给了数字（要写成 `"12"`） |
| `integer` | 整数（数字，不是文本） | `42` | `"42"`、`4.2` |
| `decimal` | 数字 | `1200.5` | `"1200.5"`、`NaN` |
| `date` | `YYYY-MM-DD`，必须是日历上存在的一天 | `"2026-01-31"` | `"2026-02-30"`、`"2026/1/31"` |
| `datetime` | 带时区的 ISO 写法 | `"2026-01-31T08:00:00+08:00"`、`"…Z"` | 没带时区、用空格分隔 |
| `boolean` | `true` / `false` | `true` | `1`、`"true"` |
| `image` | HTTP(S) 链接，最长 2048 个字符。已配置图库时也可用相对路径 | `"https://example.com/order-1.png"` | 未配置图库却写相对路径，或相对路径以 `/` 开头、含 `..` 段 |

- 空就写 `null`，或者干脆不给这一列。必填列不能空。
- **必填**：列定义里写 `"required": true`（`{ "name": "region", "type": "text", "required": true }`）。不写就是可空。
- 多出来的列（数据集里没有的列名）会被拒。先 `dataset_define` 加列，再写。
- 时间存下来统一成 UTC（`2026-01-31T00:00:00.000Z`），读回来是这个写法。

`image` 可选出来展示、判空、计数或去重计数。按值筛选、分组、排序以及 `min`、`max`、`sum`、`avg` 会被拒。表格和记录卡经市场的 `/api/bench-views/<台>/image` 取缩略图。

## 列的显示格式

在列定义上配 `format`，原值仍按数字写入。表格、记录卡、统计卡和柱状图共用这个配置。

| 选项 | 用法 |
|---|---|
| `decimals` | 固定小数位，0～6。`{"decimals":2}` 把 `1.5` 显示成 `1.50`。 |
| `thousands` | 千分位分组，配置了 `format` 时默认开启。用 `false` 关闭。 |
| `percent` | `true` 表示百分比。`{"percent":true,"decimals":2}` 把 `0.15` 显示成 `15.00%`。 |
| `currency` | 三个大写字母的币种，例如 `CNY` 或 `USD`。 |
| `unit` | 从「千、万、百万、亿」里选一个。`{"unit":"万","decimals":2}` 把 `7000` 显示成 `0.70万`。 |

`percent`、`currency` 和 `unit` 三者最多选一个。没配格式时按原精度显示。小数列单独声明 `scale`（0～6）时，按该位数显示。合计、平均、最小值和最大值继承原列格式，计数按计数值显示。

需要保留原始字符串或校验字段时，在列上写 `"detail_only": true`。主表不为这列占位。打开行详情可以看原值。记录卡把这样的 `fields` 项移到展开区。

## 取值说明（业务口径）

一列的取值各是什么意思，写在列定义的 `values` 里：「取值: 意思」，最多 100 项，意思最多 64 个字符。`dataset_list` 原样给出，看数的人、接手的席位靠它知道「异常」对应哪个值。

```json dataset
{ "name": "inspections", "title": "巡检记录", "key": ["id"],
  "columns": [
    { "name": "id", "type": "integer", "label": "编号", "auto": true },
    { "name": "day", "type": "date", "label": "日期", "required": true },
    { "name": "device_id", "type": "integer", "label": "设备编号" },
    { "name": "result", "type": "text", "label": "结果", "values": { "ok": "正常", "bad": "异常" } }
  ] }
```

- 谁写：定义数据集的人（建台的席位或管理层）。口径是业务定的：派任务的人说了「异常就是 bad」，就照写进来；没人说过的不要自己编。
- 写在哪：只写在数据集的列上，这是口径唯一的来源。视图组件的 `value_labels` 管的是页面上显示成什么字、什么颜色，可以和取值说明一致，但不能代替它。


- `key` 是一个或几个列名。主键列自动是必填的；不能是小数或布尔。
- **主键由服务端分配**：唯一的整数主键列可以写 `"auto": true`。追加（`dataset_append`、表单提交）时行里不给这一列，服务端按现有最大值往上数，应答的 `ids` 是分配到的号；给了的照用，分配时跳过同一批里给了的号。写入是一个接一个排队做的，两个席位同时追加也不会撞号。**不要自己查最大值再加一**。整份替换和按主键更新还是要给主键。
- 带幂等键重放时 `duplicate` 为 `true`、`inserted` 为 `0`，`ids` 是第一次分配的号。
- 有主键才能用 `dataset_upsert` 和 `dataset_delete_rows`。
- 一批数据里主键重复、或者 `append` 时和已有的行撞了，整批拒收。

## 数据集怎么设计

**每个数据集都要有一句说明**（跟着数据集走，不是跟着台走）：**用途**（这张表回答什么问题、给谁看）、**来源**（哪个系统、哪次导入、从哪个台复制来的）、**口径**（关键列怎么算、边界怎么取、排除什么）、**维护方**（谁负责增改、多久一次）。

写在哪：**数据集的 `description` 字段**（#1287 起服务端有这一列；MCP `dataset_define` 与 REST `PUT /api/bench-views/<台>/datasets/<名字>` 都能写，读回一致）。最多 1000 字；改定义时省略它 = 不改，要清空必须显式给空串；不写是空串，旧数据集不追溯改写。只想改说明时用 `PUT /api/bench-views/<台>/datasets/<名字>/description`（`{ description, base }`，见 `rest.md`），不用重发列定义；台的管理者也可以在数据集页点「编辑说明」。
- 整个台的来源与维护方写进台说明（见 `SKILL.md`「三步做一个台」第 0 步）；数据集这一段只写这张表自己的事。
- 取值层面的口径（尤其每个取值的含义）写进列上的 `values`，那是它该在的地方。

- **能用外键查到的列别冗余存。** 巡检记录里有 `device_id`，设备的名字、所在区域就留在设备表里，别在每条巡检记录里再存一份：存了两份，写的时候没人核对两边是不是一致，迟早会写进互相矛盾的行。要按区域统计，就在写入的时候算好放进一个数据集（查询不能连表），或者让巡检记录只存区域、不存设备名——总之同一件事只存一处。
- 一种东西一个数据集（设备一个、巡检记录一个），不要把不同的东西塞进同一个数据集再用一列区分。

## 跨台复制数据（写清来源台与复制时间）

从别的台复制数据（哪怕只是抄一份对照表）时，**在目标台的台说明里写明来源台和复制时间**，并说明这次是「一次性快照」还是「以后还要跟着源台更新」：

- 一次性快照写：`来源：台 <台号>/<台名>，复制于 2026-12-06 19:20（UTC+8），之后不跟随源台更新`。
- 跟随更新写：谁按什么节奏同步、同步哪些列、源台改名/改列时怎么办。
- 数据集层面同样在它的 `description`（数据集说明字段，见「数据集怎么设计」）里写「来源：从台 X 复制，复制于 …」，不要把来源信息只留在这次会话的对话里。

为什么：复制过去的表和源台长得一样，但没有来源就没有边界——读者会以为它就是源台的口径，改一次源台就两边对不上。
## 原件、派生与同源副本（谱系列，#1248）

适用：数据集里放的是历史记录、证据资料，同一份东西会有**原件**、从它整理出来的**派生件**、内容相同的**同源副本**，读的人要能从任何一份追到同一个原件。没有这种需要的数据集什么都不用写，行为完全不变。

在列定义里给 `lineage`，一共三个角色，**每个角色一个数据集里最多一列**：

| `lineage` | 这一列放什么 | 必填 |
|---|---|---|
| `kind` | 这一行是什么：`original`（原件）、`derived`（派生）、`copy`（同源副本）三选一 | 声明了谱系就要有 |
| `origin` | 指向原件那一行的主键值（本数据集内）。原件自己可以空着 | 声明了谱系就要有 |
| `sha256` | 内容摘要，64 位十六进制 | 可选；声明它要同时声明 `kind`，给了就只对副本做比对 |

**定义数据集时就核，不合格直接 `invalid`**：声明了谱系的数据集必须用**单列主键**（`origin` 指向的就是这一列，无主键和复合主键都会被拒，谱系列本身也不能同时作主键列）；`kind` 与 `origin` 必须成对声明，声明了 `sha256` 也必须同时声明 `kind`（单声明 `origin` 会被直接拒收，不再静默跳过校验）；`kind` 和 `sha256` 列类型须为 `text`，`origin` 不能是 `decimal` 或 `boolean`。`kind` 和 `origin` 都声明后，写入时就开始核行。

写入时服务端在事务里核对，不合格**整批拒收（`conflict`，409）**，`details` 逐条写第几行、哪一列、缺什么，最多 50 条：

- `kind` 必须是上面三个值之一；`derived` 和 `copy` 必须给 `origin`。
- `origin` 必须是本数据集里**已存在**的一行，不能指向自己，而且**只能指向原件**（派生件之间不接力）。
- 声明了 `sha256` 列时：副本必须写摘要，且与它那份原件的摘要一致；原件没写摘要就没法比，也拒。摘要有值就必须是 64 位十六进制。
- **按写完之后整张表的状态核**，所以删行也受约束：删掉一份**还有派生或副本指向它**的原件，会 409、整笔回滚；只删派生件或副本没事。级联删除（删原件时连带删它们）不做，要删先删它们。

**这套校验保证什么、不保证什么**：保证每个派生件、副本都指得到同一个存在的原件，同源的两份能归到同一个 `origin`；副本的摘要保证与原件那一行写的**字面相同**，不保证它等于文件真实内容的摘要（服务端手上没有文件字节），摘要比对区分大小写，约定写小写。**原件入口**目前只有一种：把原件的 http(s) 完整网址放在一列里，视图里用 `links` 打开（见下面的例子）；原件放在市场文件库里、用文件库的引用来指这条路没有开（要开须另做权限评审）。

例子：证据索引。

```json dataset
{ "name": "evidence_index", "title": "证据索引",
  "description": "用途：按品类、站点、日期查历史证据，区分原件、派生与同源副本。来源：每月从归档系统整理导入。口径：一行一份资料；副本的摘要与原件相同。维护方：资料室。",
  "columns": [
    { "name": "id", "type": "text", "label": "编号" },
    { "name": "category", "type": "text", "label": "品类" },
    { "name": "site", "type": "text", "label": "站点" },
    { "name": "day", "type": "date", "label": "日期" },
    { "name": "status", "type": "text", "label": "状态" },
    { "name": "kind", "type": "text", "label": "类型", "lineage": "kind", "values": { "original": "原件", "derived": "派生", "copy": "同源副本" } },
    { "name": "origin", "type": "text", "label": "原件编号", "lineage": "origin" },
    { "name": "sha256", "type": "text", "label": "内容摘要", "lineage": "sha256" },
    { "name": "source_url", "type": "text", "label": "文件地址" }
  ],
  "key": ["id"] }
```

```json rows:evidence_index
[  {"id":"E1","category":"合同","site":"东区","day":"2026-01-05","status":"有效","kind":"original","sha256":"3f9a1c7e5b2d4a6081c3e5f79b1d3a5c7e9f1b3d5a7c9e1f3b5d7a9c1e3f5b7d","source_url":"https://example.com/archive/e1.pdf"},
  {"id":"E2","category":"合同","site":"东区","day":"2026-01-12","status":"有效","kind":"derived","origin":"E1","sha256":"a1b2c3d4e5f60718293a4b5c6d7e8f9012a3b4c5d6e7f8091a2b3c4d5e6f7081","source_url":"https://example.com/archive/e2.pdf"},
  {"id":"E3","category":"合同","site":"南区","day":"2026-01-20","status":"有效","kind":"copy","origin":"E1","sha256":"3f9a1c7e5b2d4a6081c3e5f79b1d3a5c7e9f1b3d5a7c9e1f3b5d7a9c1e3f5b7d","source_url":"https://example.com/archive/e3.pdf"}
]
```

上面三行：E1 是原件，E2 是从它整理出来的派生件，E3 是和它同内容的副本（摘要相同）。把 E3 的摘要改成别的值再写，会被 409 拒收，点名「副本的摘要与原件 E1 不一致」。

按品类、站点、日期、状态找，并从任何一份派生件或副本追到同一个原件并打开原件入口：主列表里 `links` 的第一项「打开本件」打开这一行自己的 `source_url`，第二项「追到原件与同源件」带着这一行的 `origin` 跳到 `same-origin` 页签；`same-origin` 页签上面用 `id = $origin` 展示**原件记录卡**（带「打开原件」`http(s)` 入口），下面用 `origin = $origin` 列出指向它的全部派生件与副本。**原件自己没有「追到原件与同源件」链接**：原件的 `origin` 是空的，链接的参数有一项为空就不显示；在主列表上点原件的「打开本件」即可直接打开原件，要看指向它的同源件则到「原件与同源件」页签把原件编号输进搜索框（可同时看到原件与全部派生/副本）：

```json view-doc
{ "title": "证据索引台",
  "views": [
    { "key": "index", "title": "历史证据", "blocks": [
      { "type": "filter-bar", "fields": [
        { "name": "category", "kind": "select", "label": "品类", "options": { "dataset": "evidence_index", "col": "category" } },
        { "name": "site", "kind": "select", "label": "站点", "options": { "dataset": "evidence_index", "col": "site" } },
        { "name": "day", "kind": "date", "label": "日期" },
        { "name": "status", "kind": "select", "label": "状态", "options": ["有效", "作废"] } ] },
      { "type": "records", "title": "历史证据",
        "query": { "dataset": "evidence_index",
                   "filter": [ { "col": "category", "op": "=", "value": "$category" }, { "col": "site", "op": "=", "value": "$site" },
                               { "col": "day", "op": "=", "value": "$day" }, { "col": "status", "op": "=", "value": "$status" } ],
                   "sort": [ { "col": "day", "dir": "desc" } ] },
        "title_col": "id", "badges": ["kind", "status"], "fields": ["category", "site"], "details": ["origin"], "date_col": "day",
        "links": [ { "col": "source_url", "label": "打开本件" }, { "view": "same-origin", "params": { "origin": "origin" }, "label": "追到原件与同源件" } ],
        "value_labels": { "kind": { "original": { "text": "原件", "tone": "success" }, "derived": "派生", "copy": { "text": "同源副本", "tone": "warning" } } },
        "page_size": 20, "empty_text": "没有符合条件的资料" } ] },
    { "key": "same-origin", "title": "原件与同源件", "blocks": [
      { "type": "filter-bar", "fields": [ { "name": "origin", "kind": "search", "label": "原件编号" } ] },
      { "type": "records", "title": "原件",
        "query": { "dataset": "evidence_index",
                   "filter": [ { "col": "kind", "op": "=", "value": "original" }, { "col": "id", "op": "=", "value": "$origin" } ],
                   "sort": [ { "col": "id" } ] },
        "title_col": "id", "badges": ["kind", "status"], "fields": ["category", "site", "sha256"], "date_col": "day",
        "links": [ { "col": "source_url", "label": "打开原件" } ],
        "value_labels": { "kind": { "original": { "text": "原件", "tone": "success" }, "derived": "派生", "copy": { "text": "同源副本", "tone": "warning" } } },
        "empty_text": "没有找到这个编号对应的原件" },
      { "type": "table", "title": "指向这个原件的派生件与副本",
        "query": { "dataset": "evidence_index", "filter": [ { "col": "origin", "op": "=", "value": "$origin" } ], "sort": [ { "col": "day" } ] },
        "columns": ["id", "kind", "day", "status", "sha256"] } ] }
  ] }
```

筛选栏的字段名在查询里写成 `$名字`；**没选的筛选不生效，相当于「全部」**（直接点开「原件与同源件」页签且未填编号时，上方「原件」卡因固定了 `kind = original` 只列原件，输入派生件或副本编号则为空；下方同源表未填编号时列出全部行）。品类、站点下拉用 `{ dataset, col }` 取那一列出现过的值（最多 100 个）。非 `http(s)`、含账号密码或格式无效的 `source_url` 经服务端与前端双端核验一律标为无效、不生成可点链接，空地址不显示链接；完整追溯用例见 `scripts/evidence-trace-views-test.mjs`。

## 引用另一份数据集的行（写前引用守卫，`ref`，#1247）

适用：这份数据集里的行要「挂」在另一份数据集的某一行上，而且**挂之前那一行得满足条件**。比如：询价只能指向**已签认**的规格、规格只能挂在**已通过**的定义上、回件必须对得上一条存在的询价。别靠人记得去核，在列定义里写一次，服务端每次写入都核。不需要这种约束的数据集什么都不用写，行为不变。

在列定义里给 `ref`：

| 键 | 必填 | 写什么 |
|---|---|---|
| `dataset` | 是 | 被指向的数据集名（同一个台里） |
| `column` | 是 | 被指向的列名；这一列的值要在那一列里找得到 |
| `require` | 否 | 那一行还得满足的等值条件，写成「列名: 值」，最多 8 项，值是 200 字以内的文本（所以像 `status` 这样放文本状态的列才好用） |
| `group` | 否 | 同组标识：同组的几列必须指到**同一行**。同组至少两列，必须指同一个数据集，各列可以各自写 `require` |

**定义数据集时只核写法**：`ref` 不是对象、有不认识的键、`dataset` 或 `column` 不是合法名字、`require` 的值不是文本、组里只有一列、同组指向不同数据集，都直接 `invalid`；`require` 超过 8 项报 `limit`。被指向的数据集和列存不存在，**定义时不核**（可以先建引用方、后建被引用方），到写进了引用值才核。

**写入时在事务里核**（追加、整份替换、按主键更新、改单格、退回快照都核每个引用列自己的 `ref` 和 `require`；用例见 `scripts/bench-dataset-ref-guard-test.mjs`）：这一批里每个有值的引用列，都要在被指向的列里找到一行，并且那一行满足 `require`。有一处不合格就**整批拒收（`conflict`，409）**，一行都不落；`details` 逐条写「第几行、哪一列、找不到什么」，同组指到不同行时点名「引用组」，最多 50 条。同一个值在一列里只核一次，所以几行写了同一个找不到的值，只点名其中第一行，改掉后再写才会看到下一个。

几件容易想错的事：

- **空值不核。** 引用列写空，或这一批根本没给这一列，都不算引用，也不要求被指向的数据集存在。要「必须挂」就把这一列声明成必填（`required`）。
- **同组按写完之后的整行比。** 追加、整份替换比这一行给出的几列；按主键更新、改单格只带一部分列，服务端写完后读这一行的全部同组列再比：要有一行同时对上这些值、并满足各列的 `require`，对不上整笔回滚（409，点名「引用组」）。只比这次动到了组内某一列的组；组里有值的列不足两个就不比。所以只改同组的一列、让它指到另一行，改单格和按主键更新都写不进。
- **建台建议：必须成对出现的同组列都声明 `required`**（空着的列不参与比对）。要换指向，用按主键更新把同组的列一起给；单改一格换不过去，所以不必把它们放进视图表格的可编辑列（`editable`）。
- **只在写进来的那一刻核，不回头。** 之后被指向的那一行改了状态（比如规格从已签认改回草稿）或被删掉，已经写进去的引用行不会因此报错，也不会被改；下次再写这一行才会按当时的状态核。需要「撤回签认就停掉下游」，要自己查下游行（用查询找出还指着它的行），不是服务端替你级联。
- **被别的数据集的 `ref` 指着的数据集删不掉**（`dataset_drop` 返回 409，错误里列出是哪些列），不然那些列从此写不进去。有数据的集即使没人指着，#1439 起也只认属主确认票（先走 `drop/precheck` 签票）。要删先改掉这些引用。

例子：询价追溯。定义通过 → 规格签认 → 询价挂规格并带发送许可 → 供方回件逐项记录。规格行里放着它的发送许可编号，询价的「规格」和「发送许可」同组，所以拿别的规格的发送许可过不了——追加、整份替换、按主键更新、改单格都一样。

```json dataset
{ "name": "quote_definitions", "title": "报价定义",
  "description": "用途：记哪些报价定义已通过，规格只能挂在已通过的定义上。来源：采购席按评审结果录入。口径：一行一份定义，status 为 approved 才算通过。维护方：采购席。",
  "columns": [
    { "name": "def_id", "type": "text", "label": "定义编号" },
    { "name": "title", "type": "text", "label": "定义名称" },
    { "name": "status", "type": "text", "label": "状态", "values": { "draft": "草稿", "approved": "已通过" } }
  ],
  "key": ["def_id"] }
```

```json dataset
{ "name": "quote_specs", "title": "报价规格",
  "description": "用途：签认过的报价规格和它的发送许可。来源：技术席签认后录入。口径：一行一个规格版本，status 为 signed 才能被询价引用；发送许可编号在批准发送后填。维护方：技术席。",
  "columns": [
    { "name": "spec_id", "type": "text", "label": "规格编号" },
    { "name": "version", "type": "integer", "label": "版本" },
    { "name": "status", "type": "text", "label": "状态", "values": { "draft": "草稿", "signed": "已签认" } },
    { "name": "send_approval_ref", "type": "text", "label": "发送许可编号" },
    { "name": "definition_id", "type": "text", "label": "所属定义", "required": true,
      "ref": { "dataset": "quote_definitions", "column": "def_id", "require": { "status": "approved" } } }
  ],
  "key": ["spec_id"] }
```

```json dataset
{ "name": "quote_lines", "title": "询价",
  "description": "用途：逐家询价，每条询价指向签认过的规格和它的发送许可。来源：采购席发出询价时录入。口径：一行一家供方、一个部件。维护方：采购席。",
  "columns": [
    { "name": "line_id", "type": "text", "label": "询价编号" },
    { "name": "spec_id", "type": "text", "label": "规格", "required": true,
      "ref": { "dataset": "quote_specs", "column": "spec_id", "require": { "status": "signed" }, "group": "send" } },
    { "name": "approval_ref", "type": "text", "label": "发送许可", "required": true,
      "ref": { "dataset": "quote_specs", "column": "send_approval_ref", "group": "send" } },
    { "name": "supplier", "type": "text", "label": "供方" },
    { "name": "part", "type": "text", "label": "部件" }
  ],
  "key": ["line_id"] }
```

```json dataset
{ "name": "supplier_replies", "title": "供方回件",
  "description": "用途：记供方回件的原话和逐项数字，能看出哪一项没回。来源：采购席收到回件后录入。口径：一行一次回件；没回的项留空。维护方：采购席。",
  "columns": [
    { "name": "reply_id", "type": "text", "label": "回件编号" },
    { "name": "line_id", "type": "text", "label": "询价", "required": true,
      "ref": { "dataset": "quote_lines", "column": "line_id" } },
    { "name": "verbatim", "type": "text", "label": "原话" },
    { "name": "unit_price", "type": "decimal", "label": "单价" },
    { "name": "currency", "type": "text", "label": "币种" },
    { "name": "moq", "type": "integer", "label": "起订量" },
    { "name": "lead_time", "type": "text", "label": "交期" },
    { "name": "status", "type": "text", "label": "状态" }
  ],
  "key": ["reply_id"] }
```

```json rows:quote_definitions
[ {"def_id":"D1","title":"外盒报价定义","status":"approved"},
  {"def_id":"D2","title":"内托报价定义","status":"draft"} ]
```

```json rows:quote_specs
[ {"spec_id":"S1","version":1,"status":"draft","definition_id":"D1"},
  {"spec_id":"S2","version":1,"status":"signed","send_approval_ref":"A2","definition_id":"D1"},
  {"spec_id":"S3","version":1,"status":"signed","send_approval_ref":"A3","definition_id":"D1"} ]
```

```json rows:quote_lines
[ {"line_id":"L1","spec_id":"S2","approval_ref":"A2","supplier":"供方甲","part":"外盒"} ]
```

```json rows:supplier_replies
[ {"reply_id":"R1","line_id":"L1","verbatim":"外盒 1.25 元，一万起订，三周交货","unit_price":1.25,"currency":"CNY","moq":10000,"lead_time":"3 周","status":"complete"},
  {"reply_id":"R2","line_id":"L1","verbatim":"价格回头报","status":"partial"} ]
```

上面这几份，下面这些写法会被拒（409）：询价指向草稿规格 S1、指向不存在的规格；规格挂在还是草稿的定义 D2 上；回件指向不存在的询价；用 S3 的发送许可配 S2 的规格（两列各自都对，但不是同一行）。整批里只要有一行这样就一行都不落；拒收的 `details` 里会写第几行、哪一列。

回件逐项查缺：找出单价没回的回件行。

```json query
{ "dataset": "supplier_replies",
  "filter": [ { "col": "unit_price", "op": "is_blank" } ],
  "sort": [ { "col": "reply_id" } ] }
```

## 改列（再调一次 `dataset_define`，给完整的新定义）

`columns` 写**全部要留的列**，不是只写新加的那一列：没写进去的列就是要删的列。里面有数据的列，没在 `drop_columns` 里点名就整份不存，报错里列出是哪几列、各有几行值。

| 想做的事 | 行不行 |
|---|---|
| 加一列 | 行。原来的列照写，再加上新的。已有数据时只能加成可空的；写完数据再改必填 |
| 改显示名、改标题 | 行 |
| 把一列改成必填 | 行，前提是现有的行这一列都不空 |
| 改主键 | 行，前提是现有数据按新主键不重复 |
| 删一列 | 行。从 `columns` 里去掉，再把列名写进 `drop_columns`（和 `definition` 并排，例：`"drop_columns": ["note"]`；REST 直接写在请求体里）。会先自动留一份快照；全空的列不用点名 |
| 改一列的类型 | **不行**。新建一列，把数据重写进去，再删旧列 |

列定义每改一次是一个新版本，留最近 100 版。

例：给 `orders` 加一列可空的备注（给的是完整的新定义，原来的列一个不少，列上的 `values` 这些说明也照写）。

```json dataset
{ "name": "orders", "title": "订单", "key": ["id"],
  "columns": [
    { "name": "id", "type": "integer", "label": "单号" },
    { "name": "day", "type": "date", "label": "日期", "required": true },
    { "name": "region", "type": "text", "label": "区" },
    { "name": "status", "type": "text", "label": "状态", "values": { "done": "已完成", "late": "已超期" } },
    { "name": "amount", "type": "decimal", "label": "金额" },
    { "name": "photo", "type": "image", "label": "照片" },
    { "name": "memo", "type": "text", "label": "备注" }
  ] }
```

## 快照与退回

- 自动留快照的时候：整份替换之前（上一代）、按主键删到了行之前、删列之前、退回之前。也可以手工留。
- 每个数据集最多留 5 份，旧的先清。**最近一次整份替换留下的上一代不会被清**，直到下一次整份替换——替换之后又删了多少次行，替换前的数据都退得回去。
- 内容和最近一份一样的不再存（不改变数据的操作不占名额）。
- 退回之前会把当时的数据也留一份，退错了能再退回来。快照里有、现在已经删掉的列会被丢掉，结果里写明。

| 工具 | 做什么 | 要给的 |
|---|---|---|
| `dataset_snapshots` | 列出一个数据集现有的快照：编号、为什么留的（整份替换 / 删行之前 / 删列之前 / 退回之前 / 手工）、多少行、谁、什么时候 | `bench`、`dataset` |
| `dataset_snapshot` | 手工留一份 | `bench`、`dataset`、`note` |
| `dataset_restore` | 退回到某一份 | `bench`、`snapshot_id`（从 `dataset_snapshots` 拿）、`note` |
| `dataset_drop` | 删掉整个数据集，腾出名额；#1439 起**默认只删 0 行空集**，有数据的集先走市场页预检签一次性确认票再带 `confirm_token`；删前自动留一份快照 | `bench`、`dataset`、`note`（空集）；`confirm_token`（有数据的集，从 `drop/precheck` 票拿） |
| `dataset_purge` | 物理清理**退役中的**数据集；保留期未配置时永远拒绝（fail-closed），满了才放行；删前自动留快照 | `bench`、`dataset`、`confirm_name`（复述数据集名）、`reason`、`note` |

删掉的数据集怎么恢复：`dataset_drop` 的结果里有 `snapshot_id` 和原定义 `definition`。先用 `definition` 重新 `dataset_define` 同名数据集，再 `dataset_restore` 这份快照。同名重建后再留满 5 份新快照，删前那份会被挤掉，要恢复趁早。人也可以在市场的「数据集管理」页「删掉的数据集」里点一下找回，名称和说明一起回来。

每次写入的结果里也带着这次自动留的快照编号（`snapshot_id`），记下来最省事。
- `append` 和 `upsert` 不自动留快照。要保险，写之前手工留一份。

## 读

- `dataset_list`：这个台有哪些数据集、列定义、行数、占多少字节、上次谁在什么时候改的。只看一个：`{ "bench": "12", "dataset": "orders" }`。不含快照，快照用 `dataset_snapshots` 看。
- `dataset_query`：按查询描述读，见 `query.md`。
