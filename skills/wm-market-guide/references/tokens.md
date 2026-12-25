# 市场 UI/UX Token 详表

只列名字和用处。取值看 `/design/tokens@1.css`（`<head>` 里引入它，颜色写成 `var(--wm-color-<名字>)`）或仓库根 `DESIGN.md`。

## 颜色
| 用在哪 | 名字 |
|---|---|
| 主按钮、链接、选中 | `primary`，悬停和按下 `primary-hover`，上面的字 `on-primary`，选中那一行的浅底 `primary-subtle` |
| 正文、标题 | `text` |
| 说明文字、图标、没填时的提示 | `text-secondary` |
| 停用的 | `text-disabled`（对白底 2.56:1，写不了要人看的字） |
| 页面底、卡片底 | `page`、`surface` |
| 线 | `border`，要重一点的 `border-strong` |
| 表头、悬停的那一行 | `table-header-bg`、`row-hover` |
| 办成了、要跟进、出错、待复核 | `success`、`warning`、`danger`、`info` 画图标和边；写字用 `success-text`、`warning-text`、`danger-text`，待复核用 `info`；浅底用各自的 `-bg` |
| 不分状态的灰标签 | 字 `neutral`，底 `neutral-bg` |
| 键盘焦点的框 | `focus` |

## 字、间距、圆角
字体 `--wm-font-sans`，等宽 `--wm-font-mono`；间距 `--wm-space-1` 到 `--wm-space-8`；圆角 `--wm-radius-sm`、`--wm-radius-md`、`--wm-radius-lg`。

## 组件类
.wm-cockpit-grid · .wm-panel/-head/-grip/-actions/-body · .wm-sider-collapse · .wm-num/.wm-mono · .wm-stat-label · .wm-use-bar/.wm-use-frame/.wm-use-wrap
