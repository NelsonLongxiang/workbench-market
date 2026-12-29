---
name: workbench-market
version: 1.5.0
description: 工作台 design token 标准——市场前端、SOP 执行页与自产台共用的唯一事实源；1.1.0 起取值跟 PM-OA 项目模板，1.5.0 起市场前端另有一套深色
colors:
  # 品牌（1.1.0 起跟 PM-OA 项目模板：青绿主色、石板蓝灰正文，属主 2026-12-19）
  primary: "#007466"          # 主按钮、链接、选中态；白字 5.69:1、page 底 5.25:1
  primary-hover: "#005D53"    # 主按钮悬停与按下；白字 7.80:1
  on-primary: "#FFFFFF"
  primary-subtle: "#EAF8F4"   # 选中行/浅底强调；primary 文字其上 5.21:1、text-secondary 其上 5.03:1
  # 文字（只许用这三档写字）
  text: "#192E44"             # 正文/标题；白底 13.86:1、page 底 12.77:1
  text-secondary: "#576B80"   # 次级说明；白底 5.50:1、page 底 5.07:1
  text-disabled: "#94A3B8"    # 仅禁用态与占位符（豁免 WCAG 1.4.3，不得写有效信息）
  # 面与线
  page: "#F3F6F9"             # 页面底
  surface: "#FFFFFF"          # 卡片、表格、抽屉、弹窗
  raised: "{colors.surface}"  # 浮在它们上面的：下拉、气泡卡、日历、提示；浅色和 surface 同色，深色再亮一档
  border: "#DCE5EA"           # 默认分隔线/卡片边
  border-strong: "#CBD8E0"    # 输入框边、次要按钮边（非文字，仅作线）
  focus: "#1379B8"            # 键盘焦点框，3px 实线；白底 4.71:1（非文字）
  # 清单（1.3.0 起跟模板的 .columns 与 .item）
  table-header-bg: "#F7F9FB"  # 表头底；text-secondary 其上 5.21:1
  row-hover: "#F6F9FB"        # 行与汇总卡片悬停；text 其上 13.10:1、primary 其上 5.38:1
  # 状态（*-text 写字，*-bg 浅底条/标签，主值用于图标/边/实心按钮）：对应模板的已完成、要跟进、出错、待复核
  success: "#076F60"          # 实心按钮白字 6.08:1
  success-text: "#076F60"     # success-bg 其上 5.43:1
  success-bg: "#E4F6EF"
  warning: "#AC4416"          # 模板「要跟进」：图标与字同色；白底 5.85:1
  warning-text: "#AC4416"     # warning-bg 其上 5.25:1
  warning-bg: "#FFF0E5"
  danger: "#AE321F"           # 实心按钮白字 6.41:1
  danger-text: "#AE321F"      # danger-bg 其上 5.64:1
  danger-bg: "#FDEDEA"
  info: "#325DA3"             # 模板「待复核」：信息提示与图标；info-bg 其上 5.73:1
  info-bg: "#EAF1FE"
  neutral: "#52637C"          # 模板「全部」：不分状态的灰标签写字；neutral-bg 其上 5.38:1、白底 6.11:1
  neutral-bg: "#ECF1F7"
  # 侧栏导航（属主 12-19「工作台市场 需要的是左侧边栏菜单和目录」：白底侧栏，与模板的白色页眉同色；选中项浅青绿底、青绿字）
  nav-bg: "{colors.surface}"
  nav-text: "{colors.text-secondary}"           # nav-bg（白）上 5.50:1
  nav-text-active: "{colors.primary}"           # nav-bg（白）上 5.69:1、选中浅底上 5.21:1
  nav-item-active-bg: "{colors.primary-subtle}"
# 深色（1.5.0）：名字和上面的 colors、elevation 一样，只换值；没写的照上面的引用走（nav-*）。
# 模板没有深色，这一套由浅色推出来：绿、橙、红、蓝的色相不变，只调深浅；底和字用中性深灰，不用纯黑纯白。
# 只给市场前端用。打印、登录页、SOP 执行页、自产台照旧浅色。下面写的对比度由 scripts/design-tokens-smoke.mjs 逐对重算
dark:
  colors:
    primary: "#4FC3B0"          # 卡片上 7.73:1、下拉上 6.92:1；按钮上写深字 on-primary 8.24:1
    primary-hover: "#72D8C6"    # 深色里悬停往亮处走
    on-primary: "#051C18"       # 亮绿、亮橙、亮红的底上都写这个深色
    primary-subtle: "#183731"
    text: "#E5E8EC"             # 页面底 14.84:1、卡片 13.52:1
    text-secondary: "#A6ADB7"   # 卡片 7.34:1、下拉 6.58:1、行悬停 6.14:1
    text-disabled: "#6F757D"
    page: "#151517"
    surface: "#1E1E22"
    raised: "#27272B"
    border: "#323338"
    border-strong: "#4A4B53"
    focus: "#51A6E6"            # 下拉上 5.63:1
    table-header-bg: "#242428"
    row-hover: "#2C2C31"
    success: "#51C3AD"
    success-text: "#51C3AD"     # success-bg 其上 5.99:1
    success-bg: "#1A372E"
    warning: "#F19D6E"
    warning-text: "#F19D6E"     # warning-bg 其上 5.98:1
    warning-bg: "#482B1C"
    danger: "#F58477"
    danger-text: "#F58477"      # danger-bg 其上 5.42:1
    danger-bg: "#4B231F"
    info: "#8BB2F1"             # info-bg 其上 6.02:1
    info-bg: "#21314F"
    neutral: "#A6B2C5"          # neutral-bg 其上 5.83:1
    neutral-bg: "#30343B"
  elevation:
    "0": none
    "1": "0 2px 4px rgba(0, 0, 0, 0.24)"
    "2": "0 4px 12px rgba(0, 0, 0, 0.45)"
    "3": "0 18px 80px rgba(0, 0, 0, 0.65)"
typography:
  family-sans: "'Segoe UI', 'Microsoft YaHei', system-ui, sans-serif"   # 模板字体：Windows 用 Segoe UI 与微软雅黑，其余系统落到 system-ui
  family-mono: "'Cascadia Mono', 'Cascadia Code', Consolas, 'Courier New', monospace"
  caption:  { fontSize: 12px, lineHeight: 20px, fontWeight: 400 }   # 辅助说明、表格次列
  caption-strong: { fontSize: 12px, lineHeight: 20px, fontWeight: 600 }   # 状态标签（模板 12px 加粗）
  body-sm:  { fontSize: 13px, lineHeight: 20px, fontWeight: 400 }   # 页面说明、输入框、次要描述（模板 13px）
  control:  { fontSize: 13px, lineHeight: 20px, fontWeight: 600 }   # 按钮（模板 13px 加粗）
  body:     { fontSize: 14px, lineHeight: 22px, fontWeight: 400 }   # 正文与表格（模板 14px，行高约 1.55）
  body-strong: { fontSize: 14px, lineHeight: 22px, fontWeight: 600 }
  subtitle: { fontSize: 16px, lineHeight: 24px, fontWeight: 600 }   # 卡片标题、抽屉标题（模板面板标题 16px）
  title:    { fontSize: 25px, lineHeight: 34px, fontWeight: 700 }   # 页面大标题（模板 25px）
  display:  { fontSize: 27px, lineHeight: 32px, fontWeight: 700 }   # 统计大数（模板 27px，配 tabular-nums）
  stat-label: { fontSize: 12px, lineHeight: 20px, fontWeight: 600, letterSpacing: 0.05em, textTransform: uppercase }
spacing:
  # 4px 栅格；只许用这些值
  "1": 4px
  "2": 8px
  "3": 12px
  "4": 16px
  "5": 20px    # 卡片内边距（模板）
  "6": 24px
  "8": 32px
  "12": 48px
rounded:
  sm: 5px      # 状态标签、徽标（模板）
  md: 7px      # 按钮、输入框（模板，= antd borderRadius）
  lg: 12px     # 卡片、弹窗、抽屉（模板）
  full: 9999px # 头像、状态点
elevation:
  "0": none
  "1": "0 2px 4px rgba(25, 54, 86, 0.024)"   # 卡片静态（模板）
  "2": "0 4px 12px rgba(25, 46, 68, 0.10)"   # 卡片悬停、下拉
  "3": "0 18px 80px rgba(10, 29, 54, 0.20)"  # 弹窗（模板）
motion:
  fast: 140ms
  base: 200ms
  easing: ease
components:
  button-primary:   { backgroundColor: "{colors.primary}", textColor: "{colors.on-primary}", rounded: "{rounded.md}", height: 36px, padding: "0 12px", typography: "{typography.control}" }
  button-danger:    { backgroundColor: "{colors.danger}", textColor: "{colors.on-primary}", rounded: "{rounded.md}", height: 36px, padding: "0 12px", typography: "{typography.control}" }
  button-small:     { rounded: "{rounded.md}", height: 32px, padding: "0 8px", typography: "{typography.control}" }   # 表格、工具条里的小号按钮、下拉、输入框、页码：鼠标目标不小于 32×32
  input:            { backgroundColor: "{colors.surface}", textColor: "{colors.text}", rounded: "{rounded.md}", height: 36px, padding: "0 12px", typography: "{typography.body-sm}" }
  card:             { backgroundColor: "{colors.surface}", textColor: "{colors.text}", rounded: "{rounded.lg}", padding: "{spacing.5}" }
  tag-success:      { backgroundColor: "{colors.success-bg}", textColor: "{colors.success-text}", rounded: "{rounded.sm}", typography: "{typography.caption-strong}" }
  tag-warning:      { backgroundColor: "{colors.warning-bg}", textColor: "{colors.warning-text}", rounded: "{rounded.sm}", typography: "{typography.caption-strong}" }
  tag-danger:       { backgroundColor: "{colors.danger-bg}", textColor: "{colors.danger-text}", rounded: "{rounded.sm}", typography: "{typography.caption-strong}" }
---

# 工作台 Design Token 标准

## Overview

本文件是工作台视觉的**唯一事实源**。三类页面都从这里取值：

| 面 | 怎么拿到 token | 现状 |
|---|---|---|
| 市场前端（`web/`，antd 5） | `ConfigProvider` 的 theme token 由本文件映射；自写样式用 `--wm-*` CSS 变量 | 主题只配了 6 项；`style={{…}}` 213 处、散落色值 46 种 |
| SOP 执行页（`server/src/sop-runner.ts` 服务端渲染） | 页内注入同一份 `--wm-*` 变量 | 自带 11 个硬编码色 |
| 自产台（他人开发、经市场门户打开） | 链接市场提供的 `tokens.css`，只用 `--wm-*` 变量名 | 无约定，各台自定 |

裁定（属主 2026-11-01，同日定稿 v1.0.0）：覆盖以上三面；**只写规范、CI 不拦**，靠评审把关。当时定的「只做浅色」2026-12-25 起改了，见下面的 1.5.0。

**1.1.0（属主 2026-12-19：「整体风格和样式都需要跟模版保持一致」）**：取值改跟 PM-OA 项目模板——青绿主色 `#007466`、石板蓝灰正文、`Segoe UI`／微软雅黑、卡片圆角 12、按钮和输入框 36 高、键盘焦点 3px 蓝框。只改值、新增几项 token（`primary-hover`、`focus`、`caption-strong`、`body-sm`、`control`、`spacing.5`），没有改名删名，所以仍是 1.x，自产台引用的 `tokens@1.css` 照常可用。外壳与页面版式（页眉、页面大标题、灰底上的白卡片、计数格、清单加详情）另按模板分步改，见 `docs/04-界面与交互设计.md`。

**1.2.0（属主 2026-12-19 选外壳 B）**：外壳照模板改成顶部白色页眉，`nav-bg` 由引用 `page` 改为引用 `surface`（白）；`nav-text` 在白底上 5.50:1，选中字 5.69:1。只改这一项的取值，名字都不变。精确版本的 `tokens@1.1.0.css` 内容不能变，所以升版；`tokens@1.css` 照常可用。

**1.3.0（属主 2026-12-19「整体风格和样式都需要跟模版保持一致」，组件第一片）**：清单与标签跟模板。新增四个模板色：`table-header-bg`、`row-hover`（模板的表头和悬停），`neutral`、`neutral-bg`（模板「全部」那档，用于不分状态的灰标签）。表头 12px 次要色，卡片表头 52 高、带 elevation 1 的极淡阴影，状态标签去边框。只加不改名。

**1.4.0（属主 2026-12-24 的 OA 产品设计规范：只做桌面端、只用鼠标就能走完）**：新增 `button-small`，小号按钮、下拉、页码统一 32 高（原来 27）。只加不改名。鼠标目标的规则见 Components，整份规范见 `docs/04-界面与交互设计.md` 的 4.6。

**1.5.0（2026-12-25，按需求加深色）**：市场前端多一套深色，侧栏底部三个按钮「浅色 / 深色 / 跟随系统」一点就换，默认浅色，记在这台电脑的浏览器里。front matter 的 `dark` 一组和浅色同名、只换值，所以样式和组件不用分两份写。新增一个名字 `raised`（下拉、气泡卡、日历、提示的底），浅色里和 `surface` 同色。浅色的取值一个没动。打印一律浅色；SOP 执行页、登录页、自产台暂时只有浅色；嵌在市场里的外站页面自己有深色的跟着深，没有的照旧白底。

agent 经市场 MCP 工具 `design_standard` 直接读取本标准（`part=tokens` 取结构化 token，`section` 按标题取章节），读的就是本文件与 PATTERNS.md 的现行版本。

菜单与目录、页面骨架、SOP 交付空间、任务清单与列表、数据看板的规则见 [`design-system/workbench-market/PATTERNS.md`](design-system/workbench-market/PATTERNS.md)。内容区和侧栏同一套深浅，侧栏导航用 `nav-*` token。12-19 外壳一度照模板改成顶部页眉（#1606），属主当天定「工作台市场 需要的是左侧边栏菜单和目录」，改回左侧栏：白底，内容区仍照模板。

风格基调 1.1.0 起跟 PM-OA 项目模板（卡片式、青绿强调、清单加详情）；离线字体决定（零 webfont）沿用 `design-system/workbench-market/MASTER.md`。MASTER.md 中与本文件冲突的部分（深色底配色表、`.btn-*`/`.card` 示例 CSS、营销页 Page Pattern、GSAP 滚动动效）以本文件为准。

## Colors

- **写字只许用 `text` / `text-secondary`**，以及状态色的 `*-text`。`text-disabled` 只给禁用态和占位符。
- 状态色分三档：主值（图标、边、实心按钮底）/ `*-text`（写字）/ `*-bg`（浅底提示条、标签）。写字一律用 `*-text`。
- 1.1.0 状态四类对应模板：已完成 `success`、要跟进 `warning`（模板的橙褐色，主值与 `warning-text` 同值）、出错 `danger`、待复核 `info`（蓝，不再等于主色；链接仍跟主色走）。
- 状态标签前带模板的 14px 图标（组件第二片，样式表实现，不改令牌）：已完成画圆圈勾，要跟进和出错画三角，进行中和待复核画钟；图标跟着字色走。自带图标的标签不再加。
- 键盘焦点统一 3px `focus` 实线框（模板），按钮的框向里收；不用主色画焦点。
- 所有写字组合都已算过对比度，见 front matter 注释；新增组合必须 ≥ 4.5:1（大字 ≥ 3:1）。浅色、深色都要够，两套由 `scripts/design-tokens-smoke.mjs` 一起算。
- 深色不另写样式：用 `--wm-*` 变量的自己会换。非取色值不可的地方（antd 主题、图表的画布）用 `web/src/theme.ts` 的 `useTokens()`，不要在模块顶上把 `DESIGN_TOKENS.colors` 记成常量，那样换了深色它不动。
- 卡片、弹窗、抽屉是 `surface`，浮在它们上面的下拉、气泡卡、日历、提示是 `raised`，分别用，深色里才分得出层次（弹窗和抽屉下面压着遮罩，不用再亮一档）。

## Typography

- 1.1.0 共 9 档（跟模板）：caption 12 / caption-strong 12·600（状态标签）/ body-sm 13（页面说明、输入框、次要描述）/ control 13·600（按钮）/ body 14 / body-strong 14·600 / subtitle 16 / title 25·700（页面大标题）/ display 27·700（统计大数），外加统计标签 `stat-label`。
- 字体照模板：`'Segoe UI', 'Microsoft YaHei', system-ui, sans-serif`，零 webfont。
- **11px 不再使用**（→12）；13px 只用于 `body-sm` 与 `control`（模板的用法），别处按层级选 12 或 14。
- 机器值（URL、端口、路径、ID、令牌前缀）用 `family-mono`；统计数字、表格数字加 `font-variant-numeric: tabular-nums`。
- 中文不加 letter-spacing；`stat-label` 的 0.05em 只对拉丁字母生效。

## Layout

- 间距只走 4px 栅格：4 / 8 / 12 / 16 / 20 / 24 / 32 / 48（token 名 `spacing.1`…`spacing.12`，数字 = 4px 的倍数；20 是 1.1.0 照模板加的）。原 MASTER 的 2px 档取消。
- 卡片内边距 20、卡片间距 16（模板的 20 与 18，后者取栅格内的 16）；表单项纵向间距 16。
- 页面铺满主区，左右边距 24，不设最大宽度（2026-12-25 起；模板的 1104 和 1344 两档上限不再用）。一行太长读着累的自己限宽：长文 960、报告正文 880、设置表单 480。
- 优先用 antd 的 `Space` / `Flex` 的 `gap` 与 `Row gutter`，而不是逐个写 margin。

## Elevation

三档：`1` 卡片静态，`2` 悬停和下拉，`3` 弹窗。不叠加、不自造阴影。深色里阴影看不出来，浮层靠 `raised` 的底和 `border-strong` 的一道细边分开。

## Shapes

圆角四档（1.1.0 跟模板）：sm 5（状态标签、徽标）/ md 7（按钮、输入框，= antd borderRadius）/ lg 12（卡片、弹窗、抽屉）/ full（圆点、头像）。

## Components

- **按钮**：一个区域最多一个 primary；危险操作用 `danger`，不用红色 primary。高度统一 36、13px 加粗、不带投影（模板），小号 32（`button-small`）；悬停颜色加深到 `primary-hover`。
- **鼠标目标**：能点的都不小于 32×32（1.4.0）。图标、文字链接、勾选框看上去可以小，点得中的范围撑到 32：上下补内边距，再用一样多的负外边距收回来，版面不动。`pnpm run test:ui` 逐页量。
- **平时就看得见**：按钮、清除、关闭不等鼠标移上去才出现；表格能横着滚时，操作列钉在右边。悬停只放补充说明。
- **状态标签**：用 `tag-success` / `tag-warning` / `tag-danger`，不手写 `color`/`background`；字 12px 加粗（`caption-strong`），圆角 5。`StatusBadge` 组件是唯一入口。
- **卡片**：`surface` 底 + `border` 边 + `elevation.1`，悬停升到 `elevation.2`，边框不变色。
- **空态、加载、错误**：统一用 antd `Empty` / `Spin` / `Result`，文字用 `text-secondary`。

### CSS 变量契约（给 SOP 执行页与自产台）

变量名 = `--wm-` + 分组 + 名，例如：

```css
--wm-color-primary  --wm-color-text-secondary  --wm-color-danger-bg
--wm-font-sans      --wm-font-size-body        --wm-line-height-body
--wm-space-3        --wm-radius-lg             --wm-shadow-2
--wm-motion-base
```

- **名字稳定、值可变**：小版本只改值；改名或删名要升主版本，并保留旧名一个版本做别名。
- 市场以固定路径提供 `tokens.css`（带版本号），自产台 `<link>` 引入后只用变量，不抄色值。
- 自产台可以加自己的品牌色，但正文、状态、面与线必须用 `--wm-*`，保证在门户里打开时观感一致。

## Do's and Don'ts

| Do | Don't |
|---|---|
| 用 `--wm-*` 变量或 antd theme token | 在 `.tsx` 里写 `#xxxxxx`、`rgba(…)` |
| 间距用 4px 栅格值，优先 `gap` | `margin: 7px`、`fontSize: 13` 这类栅格外数值 |
| 写字用 `text` / `text-secondary` / `*-text` | 用 `text-disabled`（#94A3B8）写有效信息 |
| 状态用 `StatusBadge` / tag 组件 | 每页各写一套红绿黄 |
| 机器值用等宽字体 | 引入 webfont 或外链字体 |
| 尊重 `prefers-reduced-motion` | 位移动画、滚动触发动效 |

## 知识树正面画布专用色

知识树「正面看」画布（`web/src/pages/knowledge/FrontTreeCanvas.tsx`）描绘天空、日月星、云朵、雨雪、远山、草地、泥土、树皮、根系与树叶。画内天空与景色按模拟时间与天气在白昼、朝晚霞与深夜间平滑过渡（与市场浅色/深色主题解耦），除树叶主绿取自模板令牌 `colors.primary`（白昼 `#007466` / 深夜 `#4FC3B0`）外，以下画内场景色**只准在这张画布里用**，不得用于其它页面或界面控件；工具条、左上数字卡片与下拉控件仍严格走 `--wm-*` 主题令牌。

| 角色 | 白昼 | 深夜 | 用途 |
|---|---|---|---|
| 天空渐变 | `#9FD0DB` → `#D6EBDF` → `#FCEDC8` | `#061820` → `#113339` → `#2D5C4D` | 画布背景天空（随昼夜、朝晚霞 `#6F87B5`/`#E39A7A`/`#FFB067` 与阴云 `#B3C0C5`/`#1A262C` 过渡） |
| 太阳 / 月亮 | `#FFFAE3`（霞光向 `#FFB25E` 过渡） | `#F3EFD2` | 日月弧线天体 |
| 云朵 / 雨丝 / 积雪 | `#FFFFFF` → `#8C9AA3` / `#5F7F95` / `#F4F8FA` | `#33454F` / `#A9C3D4` / `#B3C5CF` | 天气层飘云、雨丝与覆雪提亮 |
| 远山 | `#A3CAB0` / `#7BB092` | `#173F3E` / `#0F302E` | 地平线两层远景山影（下雪向 `#F2F6F8`/`#8FA3AD` 过渡） |
| 草地 | `#579760` | `#1D4A36` | 地平线草带（下雪向 `#F7FAFB`/`#A9BAC3` 过渡） |
| 泥土渐变 | `#6D4C35` → `#3E2A1D` | `#2A1D15` → `#120D0A` | 地下根系背景 |
| 树皮（暗 / 主 / 亮） | `#432C1F` / `#71503A` / `#AB8059` | `#35261D` / `#6B4E38` / `#A98159` | 树干与已写枝条立体明暗 |
| 光枝（未写枝位） | `#8D7B63` | `#8A7A66` | 尚未写入领域的浅色细枝架子 |
| 根系（暗 / 亮） | `#9A7048` / `#DDB588` | `#6E4F38` / `#C79A6D` | 地下二分根系与六大元领域主根 |
| 树叶阶梯（基于主绿展开） | `#07503D` → `primary` → `#34935A` → `#6FB453` → `#BBD965` | `#0D4437` → `#17634C` → `#2C8A65` → `primary` → `#A9E2A1` | 已写领域的叶片受光层次（下雪按受雪权重渐变覆白） |
| 年轮切面（木芯 / 纹线） | `#ECC995` / `#8A5A33` | `#C49A6C` / `#8A5A33` | 右侧树干年轮剖面 |
| 参照人影 | `#28433A` | `#DFEADF` | 树下固定身高参照 |

## 落地（不在本文件，另开 issue 分步做）

1. 由本文件生成 `web/src/tokens.css` 与 antd theme 映射，替换 `main.tsx` 里的手写 6 项。
2. SOP 执行页改用 `--wm-*` 变量，去掉 11 个硬编码色。
3. 市场提供带版本号的 `tokens.css` 给自产台，README 写明引入方式。
4. 按页迁移 213 处内联样式与 46 种散落色值（Sops / McpGateways / Cockpit / Dashboard 最多）。
5. 本标准按属主裁定**不进 CI 门禁**；评审时对照上表 Do's and Don'ts。
