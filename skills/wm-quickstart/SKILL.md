---
name: wm-quickstart
version: 1.5.3
description: 工作台市场·快速开始构建——builder/agent 视角 15 分钟从零建台：新台默认走数据视图（不写 HTML，见 wm-data-views），登记外部工作台、发布自产台（台的仓库 main + app_sync）、文件/数据双通道、交付空间模式、发布纪律（仓库 PR → main → app_sync）、三闸。当需要「在市场上建一个台」「发布页面/交付物」「自产台怎么上线」时加载。
---

# 工作台市场·快速开始构建（builder 15 分钟）

## 先选路和确认能做什么

先从 `/market` 找到已有工作台。已有台优先读它的视图和数据定义。操作席位用 `access_info` 查询工具与能力目录，取详情确认参数、所需作用域和授权入口，再申请相应权限。按台的授予和目录申请方法见 [wm-capability-access](../wm-capability-access/SKILL.md)。

### 新台默认用数据视图

**新建一个台，默认走数据视图**（属主 2026-11-13 定：工作台以数据视图为主，HTML 页面可以有，但不是主要的呈现形式）。只有数据视图确实做不到时才写 HTML。

| 要做的台 | 走哪条路 |
|---|---|
| 看数、对数、报表、看板、明细表、台账、简单提报（填一行就提交） | **路线一：数据视图**（默认） |
| 已经有一个现成的外部系统，只是挂进市场 | 路线二：登记现成服务 |
| 数据视图做不到：页面有自己的交互流程（多步向导、拖拽编排、画布、富文本编辑），或者页面要直接调别的系统 | 路线三：自产台（写 HTML） |

拿不准的先按路线一做：数据进数据集、写一份视图描述，做出来不够用再说。不要因为「写 HTML 更熟」就走路线三。

## 路线一：数据视图（默认，不写 HTML）
把数据放进台自己的数据集，写一份视图描述（一份 JSON，说页面上放哪些组件、各自读什么），页面由市场的组件画出来（统计卡、表格、柱线饼、进度、筛选栏、表单），还能挂进驾驶舱。不写 HTML、不写 SQL。
- 怎么做、怎么拿到权限、一个从零到能打开页面的完整例子：技能 `wm-data-views`（先读它）。
- 做好以后，人从市场打开这张卡片，就进视图台页面（`/use/<卡片编号>`）。

台需要生成报告时，先核报告维度的生效模板，再由有权人把模板的数据槽绑定到本台视图。读报告用卡片的「报告」入口 `/use/<卡片编号>/reports`，可附 `?report=<报告编号>`。需停用或重绑，见 [wm-report-governance](../wm-report-governance/SKILL.md)。

有属主权限并获准在终端操作时，可以从设置签发有限作用域的个人令牌，用 `wm user` 导入 0600 文件。签发、导入和撤销步骤见 [wm-usage](../wm-usage/SKILL.md#属主从终端使用个人令牌)。

## 建台清单（第一件事：写台说明）

走哪条路线都按这个顺序做。台说明和数据集说明是接手的人（和下一个会话）唯一能看到「替谁解决什么、数据从哪来、坏了找谁」的地方，列名和取值说明表达不了这些。

1. **写台说明**，四件事：**用途**（给谁用、解决什么问题）、**数据来源**（采集 / 导入 / 从别的台复制 / 人工录入）、**谁维护**、**更新方式**。写在台卡片的 `description`：新登记时直接带上（`workbench_register` / `POST /api/workbenches`），已有卡片用 `workbench_update { id, description }`。
2. **读回台说明**：这两个工具的返回里带 `description`，看四件事都在（`workbench_list` 不返回说明，别拿它核）。还没有卡片、或没有改卡片的权限时，把写好的这几句交给建卡、管卡的人填。
3. **每个数据集写说明**：`dataset_define` 的定义里带 `description`，一段话写**用途、来源、口径、维护方**（最多 1000 字；写法和跨台复制的写法见 [数据集参考](../wm-data-views/references/datasets.md)）。
4. **读回数据集说明**：`dataset_list` 返回每个数据集的 `description`。是空串的，照现有的标题、列、主键原样再 `dataset_define` 一次，加上 `description`。

哪里会拦：网页建台表单在新建（含复制）时「用途（说明）」必填；接口和 MCP 当前不拦（`POST /api/workbenches` 不带 `description` 仍回 201、存空串），存量台不追溯。缺说明的台（空串、纯空格都算）在市场列表和详情页标黄显示「待补说明」，不阻断任何操作。所以走接口建台的会话要自己做完第 1、2 步。

## 路线二：登记现成服务（1 分钟）
MCP `workbench_register({name, url, type:'web', description})` → 自动探活入册 → /use/<id> 即用。`description` 按上面「建台清单」第 1 步写。

## 路线三：自产台（写 HTML，数据视图做不到时）
自产台、SOP 台的内容只从 GitHub 仓库的 main 来（属主 2026-11-02 定），市场不再收直接上传的页面文件，也没有「直接发布」的工具：
1. 在这个台登记的仓库里改，提 PR，合进 main（SOP 台的步骤在仓库里的 `sop.yaml`，带 changelog）。
2. 由管理员调 MCP `app_sync`（管理类工具）：市场拉 main 的头生成新版本，记下 commit。同 slug 每同步一次是一个新版本快照。
3. 页面在 `/apps/<slug>/`。
4. 页面里要展示的数，照样不写死在页面里（见下面「数据层规范」）；只是把数摆出来的部分，考虑拆成一个数据视图挂在旁边。

## 数据层规范（硬规）
**严禁把可视化数据写死在台页面里**：不写数据字面量，不内嵌 JSON 快照，不读台目录里的静态 `.json`。看板值、小型索引放工作台变量，定稿的值放工作台常量，明细记录放本台数据面，文件放本台文件面，页面在运行时读取。读不到要明说「没读到」，不显示成 0。细则与迁移步骤见 references/data-layer.md。

## 台的读写约定（先读再动）
每个台在工作台空间里放一个常量 `AGENTS.md`，写清本台的数据放在哪、谁写什么、怎么写。读写一个台的变量、数据面、文件面之前先读它：`workbench_vars_get { id: <台号>, key: "AGENTS.md" }`，返回 404 时先问属主。内容节与修订流程见 references/workbench-agents.md。
- `id` 是市场登记的**数字台号**；只接了 MCP 的席位，申请写 `workbench_vars_get@<台号>`。席位自己查不到台号（`workbench_list` 一般不批给席位）：**台号向派任务的人要**，和台的标识一起要。
- 数据视图的台（路线一）不用 `AGENTS.md`：数据集、列的取值说明（业务口径）、视图都能用数据视图自己的工具读到，见 `wm-data-views` 的「接手一个已有的台」。

## 交付空间模式（数据+文件双通道·实战验证）
1. 页面表单 → /api/apps/<slug>/data（哑存储任意 JSON）
2. 文件上传 → /api/apps/<slug>/files（≤100MB/个+note 可改）
3. agent 找已有的数据和文件 → MCP app_data_list / app_files_list（验证刚上传的文件用不着它们：上传时带 sha256，应答自带核对结果，不必列文件或下载回读）。要把某一份文件交给只管取件的工具时，不要给它会话令牌：app_files_list 带 `ticket_for_id` 申请一张短时下载票（细节见 references/write-read.md）
4. 页面引用资源用相对路径或 /go/<id>/ 前缀（iframe 代理坑）

## 发布纪律
1. 改动走台的仓库：PR → 合进 main → 管理员 `app_sync`。不要想办法绕开仓库直接改线上页面。
2. 删除、回滚走 `change_request_create` 提人审（MCP 只能提，人批了才执行）。
3. 变更写 changelog（SOP 台必须）。

## 快查
- 工具全景/鉴权/坑：`wm-market-guide`（深度参考）
- 判据：写读全链见 references/write-read.md
- 数据层规范（数据放哪、怎么读、读不到怎么办）：references/data-layer.md
- 台的读写约定（常量 AGENTS.md）：references/workbench-agents.md
- [SOP 步骤字段、文件清单与业务流程和工作流程的双层图](references/sop-fields.md)


## sandbox 运行约束（#170 P11 / #198）

自产台页面在 `/apps/<slug>/` 下带 `CSP: sandbox`（**不助 allow-same-origin**）= 不透明源。后果：

- `localStorage/sessionStorage/IndexedDB` 抛 `SecurityError`——**不要用浏览器存储承载状态**（try/catch 降级）
- `self.origin === "null"`；跨源请求带 `Origin: null`、**无 Referer**
- `window.open` 弹窗继承 sandbox；`postMessage` 目标源只能 `'*'`，接收方用 `e.source === opener` 防冒充
- 下载（`allow-downloads`）正常

**交付空间模式（#198 恢复）**：页面调本台数据/文件接口需带注入的按台令牌——

```html
<meta name="wm-app-token" content="…">   <!-- 平台自动注入 -->
<script>window.WM_APP_TOKEN</script>     <!-- 也可读 -->
```

```js
fetch('/api/apps/<slug>/data', { headers: { 'X-App-Token': window.WM_APP_TOKEN } })
```

令牌与 slug 绑定、不可跨台复用；不带令牌的 `Origin: null` 请求会被浏览器侧拒绝。

平台同时注入 `window.WM_APP_SLUG`（本台 slug）和 `window.WM_WORKBENCH_ID`（本台在市场里的卡片编号，没登记卡片时为 `null`）。读写工作台变量用后者：`/api/workbenches/${window.WM_WORKBENCH_ID}/vars/<key>`，同样带 `X-App-Token`；不要在页面里写死编号，台重新登记后编号会变。

## 单文件打包三步（推荐）

1. **环境注入不分叉源码**：页面读可选 `window.XX_ENV`（根路径/外链/内联资产），仓库内直开用默认值
2. **内联打包**：样式与脚本按原加载顺序内联进 `index.html`；校验脚本无 `</script`、样式无 `</style`；独立页（弹窗报告）作第二个文件
3. **本地预跑门禁 → 发布后冒烟**：空文件/div 配对/≤64 文件/单台合计 ≤100MB/路径合法，不通过不合进 main；发布后 CDP 冒烟（数据量/样式/图片/弹窗 postMessage/无脚本异常·`/apps/<slug>/`、`/go/<id>/`、`file://` 各一遍）

> 发布门禁细节：div 配对按**正则计数整个 .html**（内联 JS 模板串里的 `<div` 也算）；v1 只收 UTF-8 文本——图片用 base64 `data:` URI 内联（体积 ×1.33，计入单台 100MB 总量）。这些门禁在 `app_sync` 从仓库 main 拉内容时照样执行：最多 64 个文件、单台合计 ≤100MB、空文件拒收、HTML 的 div 开闭要配对、比前一版体积骤降一半以上拒收（确是有意精简时带 `force`）。
