# 数据视图：给前端开发者的说明

写视图台页面、驾驶舱里的视图面板、或者别的要画数据视图的页面时看这一份。设计和规矩在 [data-views.md](data-views.md)；给 agent 的用法在技能 `skills/wm-data-views`。

分工：接口和组件 `web/src/bench-blocks/` 归数据视图支线；页面（打开卡片先问入口的 `web/src/pages/UseEntry.tsx`、视图台页面本身 `web/src/pages/BenchPage.tsx`、驾驶舱的 `components/cockpit/BenchView*.tsx`）归前端。页面要让组件做它现在做不到的事，找数据视图支线改组件，不在页面里另写一份。

> **现行图片列**：用受台读取权限保护的 `GET /api/bench-views/<台>/image?u=<地址>`。按视图取图要沿用渲染的 `view`、`version`、`p.*`，服务端核对视图中确有该图片。相对路径按图库配置解析。报告取图传 `report=<报告编号>`，服务端以报告读取权限和冻结正文中的图片引用为准，图片变动返回 `409 image_changed`。**第十二次候选** [#1061](https://github.com/NelsonLongxiang/workbench-market/pull/1061) 的 json-render 壳只传允许的组件名和原始块索引，数据、权限和回调由 React context 传递，服务端接口及视图格式保持原契约。

## 一、打开一张卡片（`/use/<卡片编号>`）

1. **先问入口**：`GET /api/bench-views/<卡片编号>/entry`，前端用 `web/src/api.ts` 的 `getBenchEntry(cardId)`。
2. **200**：这张卡片是视图台，并且这个人读得到，进视图台页面。应答形状：

   ```json
   { "bench": { "slug": "wb-12", "title": "设备台", "workbench_id": 12 },
     "version": 3, "title": "视图描述里的标题", "default_view": "board",
     "views": [{ "key": "board", "title": "看板" }, { "key": "detail", "title": "明细" }] }
   ```

   - 顶栏菜单用 `views`，按顺序排，显示 `title`；默认打开 `default_view`（就是第一份）。
   - 页面标题用顶层的 `title`，台名是 `bench.title`。
3. **404 `{"error":"bench_not_found"}`**：照原来的方式打开卡片（卡片的 url）。读不到的、不存在的、卡片没开台库的、台还没有视图描述的，都是同一个 404，应答逐字一样，页面不要去区分。这样「打开」不会绕过原来的判定，也看不出某张卡片背后有没有台。
4. **401**：没登录，走登录。**403**：只带了管理口令（台里是业务数据，管理口令看不到），或者跨站。
5. **5xx、断网**：显示「这会儿打不开，稍后再试」，带「再试一次」，**不要退回原来的打开方式**（台库忙或者坏了时，退回去会把故障藏起来）。能走到 5xx 的只有本来就读得到这个台的人，所以 404 和 5xx 的差别不露任何信息。

## 二、视图台页面上要调的接口

路径里的台都可以写卡片编号，也可以写 `bench.slug`；页面统一用卡片编号。

| 要做的 | 接口 | 说明 |
|---|---|---|
| 取一份视图的数据 | `GET /api/bench-views/<卡片编号>/render?view=<键>&p.<字段>=<值>` | `getBenchView`。不给 `view` 就是第一份。筛选栏的值经 `p.<字段>` 给，只收文本 |
| 表单提交 | `POST /api/bench-views/<卡片编号>/form`，请求体 `{ view, block, version, values }` | `submitBenchForm`。`version` 是页面拿到的版本（入口里的 `version`）；版本变了会拒，提示刷新 |
| 改表格的一格 | `POST /api/bench-views/<卡片编号>/table/cell`，请求体 `{ table, cell: { key, column, value, expect } }` | `updateBenchTableCell`。`table` 原样回传这一块的 `table_context`，`key` 给齐主键列，`expect` 是这一格原来的值。应答里的 `value` 是真正存下的值。权限和交表单一样 |
| 视图描述全文（一般用不到） | `GET /api/bench-views/<卡片编号>/view` | `getBenchViewDoc`。`render` 已经按块给好了 |

`render` 应答里：

- `blocks` 和视图描述里的块一一对应，每块多了 `data`（`columns`、`rows`、`truncated`）或者 `error`（`code`、`message`）。
- **表格块的列 `label` 可能是空串**：视图描述没给说明名的旧版本才会这样（新存的视图保存时就要求每列都有说明名）。组件写「第 N 列」，不拿列名（键名）当表头。
- **写了 `editable` 的表格块**也带 `can_submit`，列上多带 `key`、`auto`、`required`、`values`：页面靠它们认出是哪一行、先拦一道明显不对的值。真正的校验和授权在服务端。
- **表单块带 `can_submit`**：`false` 时那一块的按钮不可点，旁边写「你的账号不能在这个台上填表。要填的话，请管理层为你开通这个台的权限。」（`FORM_DENIED`）。
- `filters`：这份视图认哪些筛选项（名字、类型、显示名）。驾驶舱顶上那一排的值按名字传进来，认的就生效。
- 常量变量引用在服务端按保存的视图解析，前端不另调变量 API。成功块带 `var_revisions`（只含本块显式引用键的 revision）；`value` 已转换成 `data` 中的数值列，`total` 和着色阈值已转成数字，继续用同一套组件。缺键/类型错/热层不可用是块错误，不假零。同一键一次取数只读一次，不承诺不同键之间的跨存储快照。

入口只给菜单要的最少信息，不给块和查询。卡片清单（`/api/workbenches`）**没有**「是不是视图台」的字段：加了就会让读不到的人看出哪张卡片背后有台。所以打开时先问入口，404 就照原来打开。

## 三、组件（`web/src/bench-blocks/`）

只依赖设计 token，不依赖外壳；视图台页面和驾驶舱共用。导出见 `index.ts`。

### 整份视图：`BenchView`

拿一次 `render` 的应答画整份视图。

| 属性 | 说明 |
|---|---|
| `result` | `render` 的应答（`ViewResult`），没取到时 `null` |
| `loading` | 正在取 |
| `onParams(params)` | 筛选栏的值变了：用新的值重新取 `render` |
| `onSubmit(blockIndex, values)` | 表单提交：调 `submitBenchForm`，失败就抛 `{ code, message }` |
| `onEdited()` | 人在表格里改了一格、存上了，或者发现数据已经变了：在后台重新取 `render` |
| `formDisabledReason` | 给了，所有表单都不可点（比如驾驶舱里一律不能交）；没给时按块的 `can_submit` |
| `frame` | `card`（缺省，单独成页）/ `none`（拼进驾驶舱面板，块不带外框） |
| `dense` | 表格用紧凑的行高（拼进面板里用） |
| `hideFilters` | 不画视图自己的筛选栏（筛选由外面管，值照样经 `render` 传进来） |

块的宽度：视图描述里写了 `span` 的照写的（12 栏网格里占 3、4、6、12 栏）；没写的按类型取，一行里只剩它一个就撑满这一行；一行没放满时，剩下的栏数平分给这一行里没写 `span` 的统计卡、进度卡（三张各 4 栏、两张各 6 栏，平分后落不到 4、6、12 上就不分），右边缘和面板对齐（`layoutSpans`）。

**大视图怎么画**（`draw-steps.ts`）。有的视图三十来张表、每张两百行，一口气画完浏览器要停住几秒。所以：

- 首屏先画，其余一步约 800 格地补，每一步都让得开点击和滚动。没画到的块先占位：标题、锚点都在，高度按行数估，滚动条、目录和带 `#` 的链接不跳；等超过 0.6 秒，占位处写「这一块还在加载」。整份不到 800 格的视图一次画完，和以前一样。
- 没画完时网格带 `aria-busy="true"`；这时打印会先一次补齐。
- 取回新结果时逐处比对，没变的块沿用上一次的对象、不重画。所以交给块的参数要稳：函数、对象不要每次渲染都新建一个，会变的只给用得着它的那类块（见 `jr/registry.tsx`）。
- 不重画以后，「3 分钟前」这类按现在算的显示要自己走：块里用 `use-tick.ts`。

**在表格里直接改一格**（#1285，`EditableCell.tsx`、`web/src/bench-cell-edit.ts`）。视图描述的表格块写 `editable: [列名]`，能交这个台表单的人双击就能改；表头的铅笔标出哪些列能改。

- **开始**：双击；或者先点一下选中，再按 Enter、F2，方向键换格。数字列选中后可以直接打字；文字列不行，拼音输入法的第一个字母会漏进格子。
- **存**：Enter 或点别处（多行文字按 Ctrl／⌘＋Enter）。Tab 存完接着改下一格，到行尾接下一行，Shift＋Tab 往回。下拉、日期选中就存，手打的日期点别处也存。
- **不存**：Esc；值没变；填得不合要求的留在输入框里，旁边说原因。
- **看到什么就改什么**：格子里显示成百分数、带「万」的，输入框也是那个写法，存回去换算好。
- **存没存上**：输入框一关先显示新值、字变淡，存上了绿一下。没存上退回原来的值，旁边写「没存上：……」和原因，断网的带「再试一次」；那一行没了、人翻了页，就在页面顶上说。没权限、登录过期的，整张表退回只读。
- **存完**在后台取一次新数据，合计跟着变，连着改几格时等最后一格存完才取。表按这一列排序的，改完这一行会换位置。取新数据不打断正在打的字。
- **和别人撞上**：这一格没被动过就存，别处同时在写不影响；被人改过就不覆盖，显示最新的值，请人再改一次。
- **不能改的**：主键、自增列；认不出是哪一行的（汇总、两行同一个主键）；公共区和系统数据集。写错地方的 `editable`，保存视图时就拒，并说清为什么。
- 真浏览器加真实例的回归是 `scripts/bench-cell-edit-browser.mjs`。

### 单个块

每个块都接 `BlockFrameProps`：`title`、`span`、`extra`（右上角的操作）、`asOf` / `staleAfterMs`（数据截至）、`loading`、`error` / `errorMessage`、`empty`（空的时候说什么，说清为什么空、下一步能做什么）、`data`、`frame`。四态（加载、空、出错、超限）由外框统一画，块自己只画有数据的样子。空的块只占一行：一句话跟在标题后面，不画图、不留白；放不下就换到下一行，空的统计卡和有数的一样高。说法按查询的条件定（`blocks-view.ts` 的 `emptyText`）：没有起作用的条件说「还没有数据」，视图里写死的条件说「没有符合条件的数据」，筛选栏里选了的在起作用就请人换一个再看；记录卡写了 `empty_text` 的照写。

| 块 | 自己的属性 |
|---|---|
| `StatBlock` 统计卡 | `value`（取哪一列，第一行）、`unit`、`delta`（环比）、`toneRules`（按值着色）、`onClick` |
| `ProgressBlock` 进度 | `value`、`total`（一列，或者写死的正数）、`unit` |
| `TableBlock` 表格 | `columns`（显示哪些列、什么次序）、`pageSize`、`statusText`（取值 → 说法和颜色）、`rowActions`、`onRowClick`、`dense`、`edit`（哪些列能改、行怎么编号、格子怎么画，由 `NativeTable` 给）。表头只用列的 `label`，没有就写「第 N 列」（`tableHead`） |
| `BarBlock` / `LineBlock` 柱、线 | `x`、`y`（一个或几个数值列）、`series`；柱多 `stacked`、`horizontal`、`toneRules`；线多 `area` |
| `PieBlock` 饼 | `label`、`value`、`donut`、`onSelect` |
| `FilterBar` 筛选栏 | `fields`、`value`、`onChange` |
| `FormBlock` 表单 | `fields`、`submitLabel`、`onSubmit`（失败抛 `{ code, message }`）、`disabledReason` |

纯函数（数字的写法、格子按什么画、图表的系列、宽度、表头）在 `blocks-view.ts` 和 `chart-option.ts`，单测在 `scripts/bench-blocks-ui-unit.mjs`；改了它们先跑这个。

## 四、规矩

- **人和席位**照 `web/src/people.ts` 的规则显示，不直接显示主体标识。
- **状态代号不直接给人看**：表格的 `value_labels` 把取值换成说法；没配说法的取值显示成灰色小字的原文（一眼看得出「这个还没配」）。
- **读不到不是没有数据**：出错、没权限、超限都要说清是哪一种，不显示成 0 或空表。
- **只看桌面宽屏**：验收按 1440×900；不做手机视角。
- 页面上的真实表头、空态、出错态由前端的浏览器回归核（`bench-page-browser`、`bench-cell-edit-browser`）。
