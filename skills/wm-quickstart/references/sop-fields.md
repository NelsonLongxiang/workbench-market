# SOP 步骤字段、文件清单与双层流程图

## 为一个版本声明双层流程图

在市场「流程」中，先按业务目标和交付物查找完整业务，再点右侧的工作流程看怎么做。切换到「工作流程」可以从一份在用规程反查它支撑的业务。目录、流程图和步骤页只供查阅。已有任务可从「事项」或「执行记录」继续办理。在知识树「概念与本体」下查「流程」的两个词条，了解交付与业务验收的区别。

在本台仓库的 `sop.yaml` 旁加可选的 `sop-process.json`，和步骤、变更说明一起走 PR、合入主分支、管理员 `app_sync`。这是给市场读的流程定义。业务数据、任务字段值、附件、个人信息和访问凭据都不要放进文件。没有图的台保持原样，卡片上可以「看步骤」。

给已发布且缺图的版本补说明时，市场运维可将校验过的同格式文件放在 `DATA_DIR/sop-process-maps/<slug>/v<版本号>.json`。例如 `rack-check` 第 3 版对应 `sop-process-maps/rack-check/v3.json`。先核对上架状态、版本号和该版步骤，确保图上文字可供所有有权读定义的人查阅。用临时文件写完再原子安装，保留原有文件。刷新后核对图和在途记录。撤下这份说明即可恢复。不要改台快照、重发规程或升级在途执行。规程自带的图优先，损坏时会提示核对，补图无法覆盖。换版需另行复核。

下面的例子假定本版 `sop.yaml` 已经有 `count` 和 `verify` 两步。工作节点省略标题时沿用同版步骤名。

```json
{
  "schema_version": 1,
  "goal": "让接收人拿到可核查的盘点清单",
  "catalog": {
    "business": [
      {"key":"inventory","title":"盘点与交接","area":"库房管理","output":"已核对清单","entry":"list"}
    ],
    "work": {"owner":"盘点员","output":"差异清单","entry":"verify"}
  },
  "business": [
    {"key":"list","title":"交付盘点清单","after":[],"input":"待盘范围","rule":"数量与差异都有依据","output":"已核对清单"},
    {"key":"accept","title":"接收清单","after":["list"],"input":"已核对清单","rule":"接收方确认范围完整","output":"接收意见","pending":"接收人待定"}
  ],
  "work": [
    {"key":"count","business":["list"],"after":[],"input":"待盘范围","rule":"逐项登记","output":"实盘数"},
    {"key":"verify","business":["list"],"after":["count"],"input":"账面数与实盘数","rule":"逐行核对","output":"差异清单","on_failure":"补齐缺项后重新核对"}
  ]
}
```

- `catalog` 可选。旧图按本台单列一项业务。无图的规程只列为工作流程。声明目录时，`business` 列 1 到 48 项完整业务，每项必填稳定的 `key` 和 `title`，可写领域 `area`、目标 `goal`、交付物 `output`。只有标识、名称、领域、目标和交付物一致的业务才跨台合并。跨台时建议把这些字段写全。目标缺省沿用图的目标，交付物缺省取本项末端节点的唯一产出。
- 一份规程支撑多项业务时，每项在 `nodes` 列出本图的业务节点标识，允许共享节点，合起来要覆盖全部业务节点。每项至少有一个节点得到工作步骤支撑。只有一项时可省略 `nodes`。可选的 `catalog.work` 为本台补充负责角色 `owner` 和工作结果 `output`。两侧都可写入口 `entry`，分别引用本项业务节点和本版工作步骤。
- 两层各有 1 到 48 个节点。层内 `key` 唯一，限 1 到 128 个英文字母、数字、下划线或连字符，以字母或数字开头。工作节点的 `key` 必须等于本版某一步的标识。可以略过只作说明的步骤。
- `after` 必填，只列同层直接前置节点。起点写空数组，同一前置可分出并行活动，汇合时列出所有必要前置。引用不可重复、悬空或成环。工作节点的 `business` 至少列一个业务节点，允许多对多。业务节点可以暂未关联工作步骤。
- 每个节点必填 `input`、`rule`、`output`。可选 `owner`（负责角色）、`method`（方法名）、`pending`（待确认事项）、`on_failure`（未通过时怎样处理）。根对象还可写 `note`。自填标题最多 80 个字符，其他说明每项 1 到 600 个字符，文件最多 131072 个字符。仅支持上述字段和纯文本。
- `method` 填知识树上完整的词条名。点击时按名称查现行的唯一有效词条。即使知识树有更新，步骤要遵守的规则仍以本版 `rule` 为准。入口和交付节点应写清谁派发、怎样取得任务、交给谁、留下什么回执以及谁来验收。
- 同步后在「流程图」核对版本、两层箭头和点击后显示的对应关系。点「演示此步未通过」只标记本层受影响的后续节点，不改变执行状态。图不随版本继承。若只见「看步骤」，先检查当前发布版本是否带图，再核对步骤标识。移除图导致版本体积骤降时，仍须按原有发布流程核对精简内容。

## 步骤字段

SOP 步骤正文（`sop.yaml` 各步的 `body`）里，带 `data-field="<字段名>"` 的 `input`、`textarea`、`select` 会被执行页收集和保存，按步骤存成 `{ <步骤>: { <字段>: 值 } }`。字段上写的校验属性有两处生效：执行页边填边提示，完成时服务端再按同一套规则核一遍。没写这些属性的 SOP 不受影响。

## 通用属性

| 属性 | 作用 |
|---|---|
| `data-label` | 字段的显示名，用于报错文字和读屏名称 |
| `required` | 必填 |
| `pattern` | 整体匹配的正则。`textarea` 也支持，按 `u` 标志编译 |
| `minlength` / `maxlength` | 长度 |
| `type="url\|number\|date\|month\|email"`、`min` / `max` | 类型校验，仅 `input` |
| `data-error` | 格式不符时显示的提示（必填的提示不用它） |
| `data-required-if="<字段>=<值1>\|<值2>"` | 条件必填。字段写成 `<步骤>.<字段>` 可以跨步；条件成立才必填，不成立时只核格式 |
| `data-check="<表达式>"`、`data-check-error` | 字段之间的数值关系，见下节 |

## 字段之间的数值关系

在字段上写 `data-check`，声明它和别的字段之间的关系：

```html
<input data-field="count" data-label="实际条数" type="number" data-check="count <= target">
<input data-field="overlap" data-label="交集" type="number" data-check="overlap + only = count" data-check-error="交集＋独有应等于实际条数">
```

- 表达式是「若干项相加减 比较符 若干项相加减」，只有一个比较符：`<=`、`>=`、`<`、`>`、`=`（`==` 也行）。项是数字或字段名，跨步写 `<步骤>.<字段>`。字段名里不能有 `-`（会被当成减号）。
- 控件自己为空时不核；引用的字段有空值或不是数字时也跳过。必填和数字格式交给 `required`、`type="number"` 这些已有规则。
- 违反时提示 `data-check-error`；没写就用默认文字，如「须满足 实际条数 ≤ 应取条数（现为 101 与 100）」。
- 表达式写错（比如用了 `*`、括号或两个比较符）时，当作没有这条规则，不会让整页失效。
- 执行页和服务端用的是同一份解析代码，结论一致。等号按很小的误差比较，`0.1 + 0.2 = 0.3` 成立。

## 文件清单字段

在 `textarea` 上加 `data-type="file-list"`，执行页会把它换成一个表格编辑器。每行从本记录已有的文件里选（自己上传的，或引用同一 SOP 其他记录的），并自动带出文件名、sha256、大小和类型。

```html
<textarea data-field="delivery_files" data-label="交付文件清单" data-type="file-list"
  data-roles="交付件|验证报告|归档" data-statuses="有效|作废" data-void-statuses="作废" data-min-items="1" data-max-items="50"></textarea>
```

- 值是行对象数组：`[{ file_id, name, role, source, period, status, sha256, size, mime }]`。
- `data-roles` / `data-statuses` 给出可选值；不写时就是自由文本。`data-min-items` / `data-max-items` 限制行数；`required` 表示至少要有一行。
- `data-void-statuses` 标出不算数的状态（如 `作废`）：这些行照样核结构，但不计入 `required` 和 `data-min-items`。全部行都标作废，等于没填。
- 完成时服务端逐行对照文件面核对：`file_id` 必须是本记录的文件；登记的 `sha256` 必须等于文件的实际内容；文件名必须一致。同名但内容不同的文件，或者换了文件却沿用旧登记，都会被拦下。
- agent 直接写数据时，也按这个结构写。`sha256` 取上传回执里的值，或 `GET /api/sop/runs/<id>/files` 里的值，不要自己编。

## 相关接口

- 引用已有文件，不用重传：`POST /api/sop/runs/<id>/files/refs`（见市场 README）。
- SOP 改了字段规则后，进行中的记录可以先预检，再由管理员升级到当前版本：`GET …/upgrade-preflight`，然后 `POST …/upgrade`。
