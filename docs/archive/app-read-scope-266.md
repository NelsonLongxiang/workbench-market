> 状态：已归档（2026-11-20）。原因：这份设计稿的身份模型建在 Odoo 认人上（`resolveOdooViewer`、`odoo-viewer.ts`、Odoo 管理员认定），这些随 Odoo 全面下线删掉了；现在认人走站内主体和授予（[local-accounts](../local-accounts.md)、[11-identity-and-permission](../productization/11-identity-and-permission.md)）。#266 本身仍开着、待裁，要按站内主体重写方案。配套矩阵一起挪到 `docs/archive/app-read-scope-266.matrix.json`，原文的相对链接仍有效；矩阵里的 `doc` 字段是原文，未改。相关：#266、Odoo 全面下线（#823）。原位置：`docs/app-read-scope-266.md`。下面是原文，未改。
>
> **2026-12-04 接续补齐（仅文档，提案待审）**：D1 只读内部适配层已随 PR #1255（合入提交 `2fed25f5`）落入 `main`。响应 `#266` 2026-12-04 10:58Z 静态设计评审（`#issuecomment-7409438635`），文末新增 **[§10 D2+ 授权发放、撤回、失效与审计契约（站内主体版，提案）](#10-d2-授权发放撤回失效与审计契约站内主体版提案)**，按现行站内主体与授予模型逐条补齐评审必补项。§0–§9 仍保留为历史归档参考，**不作为新版授权契约**。

# #266 自产台读面：可信身份、读票据与分阶段收口（设计稿，待裁）

状态：**只是设计，未实现、未部署**。不改 `server/`、`web/`，不碰生产，不读真实数据。交属主或总工裁定，§9 列出要裁的点。
基线：main `044d18c`。实施前要按当时的 main 重新核对文中的行号。
配套测试矩阵：[`app-read-scope-266.matrix.json`](app-read-scope-266.matrix.json)。

本文延续 #266 已审过的第一章结论：「HMAC(slug) 是服务能力，不是身份」「CORS/Origin/loopback 不能当主体」「只给三条 GET 加门不等于封口」。它补上当时缺的那一环，也就是**授权真源**。理由：#309 第二阶段（`sop_run_read_grants`）和 #324（`task_source_read_grants`）已经合入 main，形成了一套现成的口径——**新鲜的 Odoo 内部会话给出主体，管理员显式授权，按对象记录，带到期和撤销**。本稿把同一套口径搬到自产台读面上，不另起 IAM，也不新建 cookie 账户体系。

---

## 0. 现状（main `044d18c` 上的代码事实）

| 位置 | 事实 |
|---|---|
| `server/src/index.ts:1278` `GET /api/apps/:slug/data` | `getApp` 后直接按 slug 分页返回全部记录，没有任何读门 |
| `:1351` `GET /api/apps/:slug/files` | 同上：返回原文件名、大小、note、下载 URL |
| `:1395` `GET /api/apps/:slug/files/:id` | 同上：直接回原件字节流。`image/*`、`pdf`、`text/*` 白名单 `inline`，其余 `attachment`，统一 `nosniff` |
| `:240` 写总门 | `GET/HEAD/OPTIONS` 一律 `next()`，读面不拦 |
| `:110–132` 按台 CORS | `Origin: null` 时比对 `X-App-Token == HMAC(slug)`，只决定发不发 ACAO；不匹配也照样 `next()`，服务端不拒 |
| `:629` `wmAppToken` | `HMAC-SHA256(key, slug)`：不含主体、期限、动作，永久有效 |
| `:2302` `serveApp`、`:1494` SOP 子页、`portal.ts:75` `/go/<id>` → `serveApp` | 把 `wmAppToken(slug)` 注入**任何人**都能打开的 HTML |
| `:3315` MCP `app_data_list` / `app_files_list` | 只看工具授权，`args.slug` 任意 |
| `web/src/components/AppDataDrawer.tsx:30` | 市场页的「数据」抽屉，同源普通 `fetch`，不带 `X-Admin-Token` |

现网补证（#266 最后一条评论）：匿名 `GET` 可以翻页列出文件、下载原件、读出全部数据。攻击链：匿名打开 `/apps/<slug>/` → 从 HTML 里取出令牌 → 带令牌也行，不带也行，都能读。

**已有可复用的部件**

| 部件 | 位置 | 用途 |
|---|---|---|
| `resolveOdooViewer(cookie)` | `odoo-viewer.ts` | 每次向 Odoo 现查：只认 `is_internal_user === true`，得到 `user:<login>` 和 `admin` 标志 |
| `odooAdminOf` / `markOdooAdmin` | `index.ts:202–221` | Odoo 管理员认定，按会话哈希缓存 30 秒 |
| `adminHeaderOk` | `index.ts:2707` | 管理员口令或 Odoo 管理员，且请求为同站 |
| `rawLoopback` + `browserMarked` | `surfaces.ts` | 本机命令行：回环直连、无浏览器标记、无反代头 |
| `runGrantActive` 的授权表口径 | `sop-read-auth.ts` | 主体、对象、`expires_at`、`revoked_at`；以最新一条未撤销记录为准 |
| `downloadAuthed` | `web/src/api.ts:82` | 同源 SPA 带头 `fetch` → Blob 下载，已经在用 |

---

## 1. 可信身份从哪来

### 1.1 身份来源与判定

| 主体 | 凭什么认 | 主体名 | 读权范围 |
|---|---|---|---|
| 本机命令行 | `rawLoopback(req) && !browserMarked(req)`（属主口径：本机命令行免口令） | `cli` | 全部台 |
| 管理员口令 | `adminHeaderOk(req)`：口令正确且同站 | `admin` | 全部台（审计记 `via=admin`） |
| Odoo 管理员 | `markOdooAdmin` → `odooAdminReqs`（#359） | `admin:<login>` | 全部台 |
| Odoo 内部员工 | `resolveOdooViewer` 现查成功，`is_internal_user === true` | `user:<login>` | **只限授权表里列出的台**（§1.2）；或者该台策略为 `internal` |
| Odoo 门户/公共账号 | 现查返回 403 | — | 无 |
| MCP 会话 | 网关已验证的 Bearer 会话 | `mcp:<会话名>` | 只限授权表里列出的台（第 3 阶段） |
| 读票据持有者 | 服务端验签、未过期，**并且签发依据此刻仍然有效** | 票据里的主体 | 票据里写的那一个台 |
| 旧 HMAC(slug) 持有者 | — | — | **无读权**。过渡期只用来给写请求放 CORS |

不能当身份的：`Origin`、`Referer`、`Host`、`X-Forwarded-*`、`Sec-Fetch-*`、IP 白名单、`created_by`、MCP 工具授权、`args.slug`、`X-User` 一类自报头。以上字段一律不进入授权判定，只用于拒绝。

### 1.2 普通业务用户：Odoo 登录态 → 「能看哪个台」

新增授权表 `app_read_grants`，字段照搬 `task_source_read_grants`：

```
app_read_grants(
  id INTEGER PK, app_slug TEXT NOT NULL, subject TEXT NOT NULL,   -- user:<login> | mcp:<会话名>
  expires_at TEXT NOT NULL,                                        -- UTC，必填；建议上限 180 天
  revoked_at TEXT NOT NULL DEFAULT '', granted_by TEXT NOT NULL, created_at TEXT NOT NULL)
app_read_settings(app_slug TEXT PK, policy TEXT NOT NULL DEFAULT 'grant',  -- 'grant' | 'internal'
  read_epoch INTEGER NOT NULL DEFAULT 0, updated_by TEXT, updated_at TEXT)
```

- **判定**：`grantActive(slug, subject)` 取该主体在该台最新一条未撤销的授权，要求未过期，语义与 `runGrantActive` 相同。
- **台策略**：`grant` 为缺省值，只放行授权表里的人。`internal` 表示「本单位任何内部员工都能看」，由管理员对单个台显式打开，用于本来就面向全员的看板。没有全站通配，也没有 `*` 主体。
- **谁来授权**：只有管理员（`adminGuard`），通过管理 API 或市场页操作。暂不引入「台属主」角色，等出现真实需求再另行设计。
- **不推权**：`created_by`、发布者、A2A 节点名、上传人都不能推出读权。这与 #309 的判据一致。
- **为什么不用 Odoo 权限组**：`get_session_info` 不返回权限组。要用权限组就得多一次 RPC，还要维护「组 → 台」的映射，复杂度高于授权表。可以作为第 3 阶段之后的可选项。

### 1.3 已知残余：同源的不可信内容

`/go/<id>/` 外站代理和 `/sop/<slug>/` 页面与市场同源，而且不在 sandbox 里（见 #288、#292）。在这些页面里跑的脚本可以带着用户的 cookie 调读接口，也能读出带票据的 `/apps/` HTML。所以只要读面接受 Odoo cookie，就存在「用户能看的数据，同源的恶意页也能看」这条残余。#309 和 #324 目前带着同样的残余。根治办法是 #291 的独立内容源，不在本 issue 的范围内。**本方案堵的是「匿名、任何能连上端口的人」这一层，不宣称已经实现同源隔离。**

---

## 2. sandbox 页面怎样合法读本台数据：读票据

### 2.1 为什么要用票据

自产台响应带 `CSP sandbox`，没有 `allow-same-origin`，页面是不透明源。它发出的 `fetch` 属于跨站请求，浏览器不会带 `SameSite=Lax/Strict` 的 cookie；`SameSite=None` 又要求 HTTPS，而现网走 http。所以页面脚本**发不出 Odoo 会话**。

但**加载页面 HTML 的那次文档请求**是同站导航（顶层打开，或者 `/use`、`/go` 里的 iframe），浏览器会带上 `session_id`。服务端就在这一刻认人、查授权，然后把一张短期票据注入页面。页面拿到票据后，照旧放进 `X-App-Token` 头调本台接口。**现有台页面基本不用改**：它们读的本来就是 `window.WM_APP_TOKEN`，只是这个值从永久的 HMAC 换成了短期票据。

### 2.2 读票据格式

```
wmr1.<base64url(payload)>.<base64url(HMAC-SHA256(readKey, "wmr1." + payload))>
payload = {"t":"read","s":"<slug>","sub":"user:<login>","via":"grant|internal|admin",
           "gid":<授权行 id，没有则 0>,"ep":<该台 read_epoch>,"iat":<秒>,"exp":<秒>}
```

- 签名密钥 `readKey` 存放在**新文件** `DATA_DIR/.wm-app-read.key`（0600），与旧的 `.wm-app-token.key` 分开。两者互不认对方签出的值。
- 票据是无状态的，不落库。每次请求都按下面的顺序验：签名 → `t === "read"` → `s === 路由 slug` → `exp` 未到 → `ep === 当前 read_epoch` → **签发依据仍然成立**：`via=grant` 时授权行 `gid` 仍有效；`via=internal` 时该台策略仍为 `internal`；`via=admin` 时只看 `exp`。
- 票据只能放在 `X-App-Token` 头里传。出现在查询串、URL userinfo 或请求体里一律不认。同名头出现多个时直接拒，不挑第一个。

### 2.3 发给谁、在哪发

| 签发点 | 条件 | 注入什么 |
|---|---|---|
| `serveApp`：`/apps/<slug>/**/*.html`，包括 `?version=N` 历史版本、冷回读、SPA 回落 | 文档请求带的 cookie 能认出主体，并且对该 slug 有读权（§1.1） | `WM_APP_TOKEN = 读票据`，`WM_APP_READ = true`，`WM_APP_TOKEN_EXP = exp` |
| 同上 | 认不出主体，或者没有读权 | `WM_APP_TOKEN = 旧 HMAC`（只用于写请求的 CORS），`WM_APP_READ = false` |
| `/go/<id>/` 映射到自产台 | 与 `serveApp` 同一套逻辑（`portal.ts:75` 本来就调它） | 同上 |
| `/sop/<slug>/` 子页 HTML（`index.ts:1494`） | 同上 | 同上 |
| 冷回读分支（`serveApp` 里的 layerfs 读取） | 现在返回的是原样文件、**不注入任何令牌**。保持不变，第 1 阶段要用测试把这一点钉住 | — |

带票据的 HTML 响应加 `Cache-Control: private, no-store` 和 `Vary: Cookie`。不带票据的 HTML 也加 `no-store`，防止共享缓存把带票据的版本发给别人。

管理员口令用户的情况：口令存放在 `sessionStorage`，文档请求带不上，所以打开台页面时拿不到票据。这部分用户看数据可以走市场页抽屉（第 1 阶段改为带口令头），或者登录 Odoo 管理员账号，或者用本机命令行。**不把管理员口令注入 sandbox 页面。**

### 2.4 有效期

| 票据 | 缺省 | 上限 | 环境变量 |
|---|---|---|---|
| 读票据（`via=grant/internal`） | 60 分钟 | 240 分钟 | `APP_READ_TICKET_TTL_MIN` |
| 读票据（`via=admin`） | 30 分钟 | 60 分钟 | `APP_READ_ADMIN_TICKET_TTL_MIN` |
| 下载票据（§3） | 10 分钟 | 30 分钟 | `APP_DL_TICKET_TTL_MIN` |

票据过期后接口返回 `401 {"error":"app_read_ticket_expired"}`，页面**重新加载自己**即可：重新加载就是一次新的文档请求，会重新认人、重新签发。**不提供「凭旧票据续期」的接口**，否则票据可以无限延长，Odoo 侧注销就失去意义。注入的脚本里附一个可选的小工具 `WM_APP_READ_RETRY()`：收到 401 且错误码是 `app_read_ticket_expired` 时，弹出提示并 `location.reload()`。

### 2.5 吊销

| 要吊销什么 | 怎么做 | 多快生效 |
|---|---|---|
| 某人对某台的读权 | `POST /api/apps/:slug/read-grants/revoke {subject}` | 下一次请求就生效（每次都查 `gid`） |
| 某台「全员可看」 | `PUT /api/apps/:slug/read-policy {"policy":"grant"}` | 下一次请求 |
| 某台已经发出的全部票据 | `POST /api/apps/:slug/read-epoch`（`read_epoch + 1`） | 下一次请求 |
| 全站所有票据 | 轮换 `.wm-app-read.key`（管理 API 或本机命令行），然后重启 | 立即 |
| Odoo 注销、员工离职、管理员被降权 | Odoo 侧操作即可 | 最迟等到 `exp`（60 或 30 分钟）。下一次加载页面时就拒发 |

票据 TTL 就是 Odoo 侧变更生效的上限。如果要做到即时生效，就得在每次 API 请求时都向 Odoo 现查，而 sandbox 页面带不出 cookie，做不到；只能靠缩短 TTL 来折中。

---

## 3. 直接下载附件的安全边界

### 3.1 问题

在 sandbox 页面里写 `<a href="/api/apps/<slug>/files/<id>">` 或 `<img src=…>`，这类请求带不了 `X-App-Token` 头；从不透明源发出的子资源请求也带不出 Lax cookie。所以必须有一个「放进 URL 也安全」的凭据。

### 3.2 下载票据

```
wmd1.<payload>.<sig>   payload = {"t":"dl","s":"<slug>","f":<file id>,"sub":…,"via":…,"gid":…,"ep":…,"exp":…}
```

- **绑定到单个文件 id**：只对 `GET/HEAD /api/apps/<s>/files/<f>` 有效。放到列表、数据接口或其他文件 id 上一律 403。读票据也不能当下载票据用，反过来同样不行（`t` 字段区分）。
- **从哪里拿**：
  1. 用读票据、cookie 或管理员调用 `GET /api/apps/:slug/files` 时，响应里每一项的 `url` 直接写成 `/api/apps/<s>/files/<id>?dl=<wmd1…>`。现有页面只要用的是 `item.url`，就不用改。
  2. 页面自己拼 URL 的，改为调 `POST /api/apps/:slug/files/:id/dl-ticket`（读票据在头里）拿票，或者改用带头 `fetch` → Blob 下载（与 `downloadAuthed` 同样的写法）。
- **使用次数（总调度于 2026-12-11 定调，适用于 #1478 的单文件下载票）**：每张票可用有限次数，缺省 20 次，签发时可指定 1 到 50 次。有效期为 10 分钟。成功通过票据形状、有效期和绑定校验时扣一次，绑定不符不扣。登录门开启时，单凭这张票下载须先通过登录门的有效性和绑定校验。用尽后再凭该票请求返回 401。登录门关闭且读守卫强制执行时返回 403。票据与计数只存进程内存，服务重启后所有已发票据作废。有限次数为浏览器断点续传、重试和 `<img>` 重复请求保留余量。
- **URL 里放票据的风险与缓解**：查询串会出现在浏览器历史、`Referer` 和日志里。缓解措施：响应加 `Referrer-Policy: no-referrer`；`endpoint-stats` 已经剥掉查询串（`endpoint-stats.ts:53`），实施时还要确认没有别的访问日志记录了完整 URL；票据只对一个文件有效，10 分钟就过期。

### 3.3 下载响应头（不管凭什么放行都一样）

| 头 | 值 | 说明 |
|---|---|---|
| `Content-Disposition` | 沿用现有逻辑：白名单 MIME 用 `inline`，二进制容器扩展名强制 `attachment`；文件名一律 `filename*=UTF-8''…` | 不改，避免回归 #215 |
| `X-Content-Type-Options` | `nosniff` | 已有 |
| `Content-Security-Policy` | `sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'` | **新增**。即使 inline 打开，也没法执行脚本或读同源内容。这是对 #309 已测「attachment+nosniff 不触发 XSS」的纵深补充 |
| `Cache-Control` | `private, no-store` | **新增** |
| `Referrer-Policy` | `no-referrer` | **新增** |
| `Vary` | `Cookie, X-Admin-Token, X-App-Token` | **新增** |

### 3.4 次序与存在性

`appReadGate` 必须排在 `getApp`、查库、`existsSync`、读文件流**之前**：

1. 没有任何凭据：返回 `401 app_read_auth_required`，不论 slug 或文件 id 存不存在，响应体都一样。
2. 有凭据但没有本台读权，或者票据是别的台的：返回 `403 app_read_denied`，响应体同样固定。
3. 通过之后，才可能出现 `404`（台不存在、文件属于别的台、已软删、磁盘上缺失），响应体统一为 `not_found`，不返回 `storage_path`。

拒绝响应不带文件名、大小、`ETag`、`Last-Modified` 或 `Content-Range`。`HEAD` 与 `GET` 走同一道门。条件请求和 Range 请求也必须先过门（现在用的是 `createReadStream().pipe()`，没有 304 或 206 短路；要是以后改用 `sendFile`，就必须保证门在它前面）。

---

## 4. 止血方案（第 1 阶段，可以先上）

### 4.1 规则

三条读路由加上 `HEAD`，统一挂 `appReadGate`。放行顺序如下，命中任意一条即放行：

1. 本机命令行（`rawLoopback && !browserMarked`）
2. `adminHeaderOk`。注意要先对这几条读路径调 `markOdooAdmin`，把它们加进 `ADMIN_IDENTITY_PATHS`
3. 有效的读票据（`wmr1`），且票据里的 slug 等于路由里的 slug
4. 有效的下载票据（`wmd1`），只用于单文件路由，且 slug 和文件 id 都匹配
5. **过渡兜底**：`APP_READ_INTERNAL_FALLBACK=1` 时，新鲜的 Odoo 内部会话（cookie）可以读**所有**台。见 §4.2 的裁定点

除此之外一律按 §3.4 返回 401 或 403。旧 HMAC 不再给读权，只继续让写请求拿到 CORS 头。MCP 两个工具第 1 阶段不动（入口已经要求网关 Bearer），在第 3 阶段收口。

开关 `APP_READ_GATE=enforce|report|off`，缺省 `enforce`：
- `report`：照旧放行，但对「本来会被拒」的请求在 `endpoint-stats` 里按 `slug × 拒绝原因` 计数，并加响应头 `X-WM-Read-Gate: would-deny`。只用于上线前的摸底，**建议不超过 48 小时**。
- `off`：只用于紧急回退，需要属主批准。

### 4.2 1-A 和 1-B 两个变体（要裁）

| | 1-A 严格 | 1-B 加内部员工兜底（推荐） |
|---|---|---|
| 匿名、任何能连上端口的人 | 拒 | 拒 |
| 管理员、Odoo 管理员、本机命令行 | 放行 | 放行 |
| 已登录 Odoo 的普通内部员工 | **拒**，等第 2 阶段授权上线 | 放行，可以读所有台 |
| Odoo 门户账号 | 拒 | 拒 |
| 影响面 | 所有非管理员读数据的页面立即坏掉 | 只有匿名读者受影响 |

推荐 **1-B**：P0 的缺口是「匿名可读」，1-B 用最小的破坏堵住它。「内部员工能看所有台」是一个已知的放宽，带**落日期限**：第 2 阶段上线后，兜底开关缺省关闭；需要全员可看的台，由管理员显式设成 `internal`。如果属主认为在内部员工之间做逐台隔离同样是 P0，就选 1-A，并把第 2 阶段并进同一个维护窗口。

### 4.3 会打断什么，怎么过渡

| 受影响的入口或用法 | 1-A | 1-B | 怎么过渡 |
|---|---|---|---|
| sandbox 台页面读自己的数据或文件（看板、文件列表），由**未登录 Odoo** 的人打开 | 坏 | 坏 | 页面显示「需要登录」。注入的 `WM_APP_READ=false` 可以让模板给出友好提示（私有台仓库同步改模板）；`report` 期按 slug 统计受影响的台，逐个通知 |
| 同上，由已登录 Odoo 的普通员工打开 | 坏 | 正常 | 1-A 要等第 2 阶段授权 |
| 页面里 `<a href=item.url>` 下载、`<img src=item.url>` | 用户有读权时正常（列表返回带 `dl` 的 URL） | 同左 | 自己拼 URL 的页面会坏，改用 `item.url` 或 Blob 下载 |
| 市场页「数据」抽屉（`AppDataDrawer`） | 只用口令的管理员会坏（普通 `fetch` 不带口令头），所以第 1 阶段一起改成带头请求；普通员工坏 | 普通员工正常 | 第 1 阶段 web 端改一处 |
| 聊天、邮件里贴的 `/api/apps/<s>/files/<id>` 裸链接 | 管理员也打不开（顶层导航不带口令头）；Odoo 管理员可以 | 已登录员工可以（顶层导航带 cookie） | 旧链接改由台页面或抽屉进入；拒绝时返回固定的说明，不跳转 |
| 远程脚本或 agent 通过 HTTP 匿名 `GET` | 坏 | 坏 | 改走 MCP（Bearer）、本机命令行或管理员口令；`report` 期先统计出这些调用方 |
| MCP `app_data_list` / `app_files_list` | 不变 | 不变 | 第 3 阶段收口 |
| 写请求（`POST data/files`）与旧页面的 CORS | 不变 | 不变 | 测试 W1、W2 钉住 |
| 仓库里的冒烟脚本（`scripts/appdata-smoke.mjs`、`appfiles-smoke.mjs`、`app-token-198-smoke.mjs` 等，约 10 个） | 匿名 GET 断言要改 | 同左 | 在第 1 阶段 PR 里改成本机命令行或带票据，并补上拒绝断言 |
| `skills/*`、`README.md` 里的「读开放」描述 | 过时 | 过时 | 第 1 阶段一起改文档 |

上线顺序：合并 → 测试机 `report` 运行 24 到 48 小时，统计按 slug 的 would-deny → 通知受影响的台、改模板 → 切 `enforce` → 灰度 → 生产。每一步都由属主另行批准。

**残余（第 1 阶段不解决）**：已经被匿名读走或缓存下来的数据收不回来；页面 HTML 里**直接写死**的业务数据仍然公开（第 3 阶段的 `html_requires_login` 处理）；§1.3 的同源残余。

---

## 5. 测试矩阵

完整矩阵见 `app-read-scope-266.matrix.json`。每一例都写明入口、身份、阶段和预期，全部为 `NOT_RUN`。测试环境：隔离的临时 `DATA_DIR`，两个合成 slug（A、B），合成记录和文件（包括软删的、磁盘上缺失的、属于 B 的 id），桩 Odoo（`WM_ODOO_URL` 指向本地夹具，返回内部、门户、管理员三种会话），随机回环端口，**不接触任何真实数据或密钥**。

入口（E）× 身份（I）的总表，「→」后面是第 2 阶段之后的结果：

| 身份 \ 入口 | E1 `GET data` | E2 `GET files` | E3 `GET/HEAD files/:id` | E5 `/apps/A/` HTML 注入 | E8 MCP 读 |
|---|---|---|---|---|---|
| I0 匿名（无 Origin、`Origin: null`、伪造 Origin、curl） | 401 | 401 | 401 | 旧 HMAC，`READ=false` | 不变 → 网关 401 |
| I1 旧 HMAC(A) | 401 | 401 | 401 | — | — |
| I2 读票据 A | 200（A） | 200，`url` 带 `dl` | 403（读票据不能当下载票据） | — | — |
| I3 读票据 A 打 B 的路由 | 403 | 403 | 403 | — | — |
| I4 读票据 A 已过期 | 401 expired | 401 expired | — | — | — |
| I5 读票据 A，`gid` 已撤销或 `read_epoch` 已变 | 403 | 403 | — | — | — |
| I6 下载票据 A/f1 | 403 | 403 | f1：200；f2：403；B/f1：403 | — | — |
| I7 Odoo 内部员工，无授权 | 1-B：200 → 403 | 同左 | 同左 | 1-B：读票据 → 旧 HMAC | — |
| I8 Odoo 内部员工，有 A 的授权 | 1-B：200 → 200（A），B：403 | 同左 | 同左 | 读票据（`via=grant`） | — |
| I9 Odoo 门户账号 | 403 | 403 | 403 | 旧 HMAC | — |
| I10 Odoo 管理员 | 200 | 200 | 200 | 读票据（`via=admin`） | — |
| I11 管理员口令，同站 | 200 | 200 | 200 | 不签发（文档请求带不上头） | — |
| I12 管理员口令 + 跨站 Origin | 403 | 403 | 403 | — | — |
| I13 本机命令行 | 200 | 200 | 200 | — | — |
| I14 回环 + `X-Forwarded-For` | 按远程处理：401 | 401 | 401 | — | — |
| I15 MCP 会话，无台授权 | — | — | — | — | 不变 → 403 |
| I16 MCP 会话，有 A 的授权 | — | — | — | — | 不变 → A 可读，B 拒 |

必测的专项：匿名「取 HTML → 取令牌 → 读数据」整条攻击链（S1）；存在与不存在的 slug、文件 id 拒绝响应完全相同（S2）；`HEAD`、Range、条件请求先过门（S3）；同名 `X-App-Token` 头出现多个、查询串里带读票据（S4）；`OPTIONS` 不返回数据、不构成授权（S5）；带票据的 HTML 加 `no-store` 和 `Vary`（S6）；下载响应头完整（S7）；日志和 endpoint-stats 里没有票据值（S8）；冷回读和 SPA 回落不注入（S9）；`/go/<id>` 和 `/sop/` 子页与 `/apps/` 行为一致（S10）；`report` 模式只计数、照旧放行（S11）；写请求和写请求的 CORS 不回归（W1、W2）；Odoo 不可达时 fail closed 返回 503，不降级为放行（S12）。

---

## 6. 分阶段 PR 与验收

| PR | 范围 | 验收判据 |
|---|---|---|
| **PR-0**（本 PR） | 只有文档：本设计和测试矩阵 | 属主或总工裁定 §9；评审席核对代码事实 |
| **PR-1 止血** | `server/`：`appReadGate`（E1–E3 + HEAD）、读票据和下载票据的签发与校验、`serveApp`、`/go`、SOP 子页按身份注入、列表 `url` 带 `dl`、§3.3 响应头、`APP_READ_GATE` 和 `APP_READ_INTERNAL_FALLBACK` 两个开关；`web/`：`AppDataDrawer` 改成带头请求，下载改用 `downloadAuthed`；冒烟脚本、skills、README 同步更新 | 矩阵里 `phase ≤ 1` 的用例全绿；S1 攻击链先红后绿（在旧 main 上红，在 PR 上绿，同一套夹具）；W1、W2 不回归；全量冒烟通过；`report` 模式能按 slug 计数 |
| **PR-2 逐台授权** | `app_read_grants`、`app_read_settings` 两张表（迁移只建表，**不自动播种**）；管理 API（列出、授权、撤销、策略、epoch）；市场页的授权管理界面；`APP_READ_INTERNAL_FALLBACK` 缺省改为 0 | 矩阵里 `phase = 2` 的用例全绿（I7、I8、I5 撤销即时生效，epoch 生效）；不存在通配主体；授权必须带到期时间；只有管理员能授权；上线前由属主按真实名单在维护窗口播种（不在公开仓库里出现名单） |
| **PR-3 收尾** | MCP `app_data_list` / `app_files_list` 按 `mcp:<会话>` 查授权；票据密钥轮换命令；可选的台级 `html_requires_login`（页面 HTML 本身要求登录，用于在 HTML 里写死数据的台）；可选的一次性下载票据 | I15、I16 绿；轮换后所有旧票据 401；`html_requires_login` 的台匿名打开只看到说明页 |
| **私有台仓库**（不在本仓库） | 模板处理 `WM_APP_READ=false`、`app_read_ticket_expired` 重新加载、下载改用 `item.url` 或 Blob | 由开发席在私有仓库内验收，公开仓库只引用 PR-1 的契约 |

每个 PR 都只开不合，属于高档（身份和授权），合并和部署需要属主分别批准。

---

## 7. 不做的事

不做全量 IAM 或 SSO（#221 另有安排）；不改写面授权（`POST data/files` 继续开放，另开议题）；不改 #309 的 run 读授权；不做同源隔离（#291）；不处理 `/go` 外站代理里的内容；不撤回已经泄露的数据；不轮换旧的 `.wm-app-token.key`（它只剩写 CORS 这一个用途，第 3 阶段再评估是否下线）。

## 8. 与先前材料的对应

- 第一章「无可信授权真源就 STOP」：真源现在是 `resolveOdooViewer` + 管理员维护的逐对象授权表，与 #309 第二阶段、#324 已合入的口径相同。**这仍然需要属主确认它可以作为自产台读面的真源**（§9 的 Q1）。
- 第一章「admin 不默认全台」：本稿改为管理员和本机命令行可读全部台，与 #309（`adminOk` 等价授权）、#324（管理员全量）以及 #359 属主口径保持一致。如果属主坚持「admin 不默认全台」，PR-1 就要去掉第 2 条放行规则，改为管理员也必须有授权行（Q3）。
- 第一章「禁止 loopback 豁免」：本稿保留本机命令行免口令，这是属主的既定口径。判定用的是 `rawLoopback && !browserMarked`，带反代头的请求按远程处理（I14），浏览器即使在服务器本机上打开也不算命令行。
- 第一章的「Blob 下载」与「另审一次性能力」：本稿默认采用「单文件绑定的短期下载票据」，Blob 作为页面自己拼 URL 时的替代方案。一次性票据留作 PR-3 的可选项（Q4）。

## 9. 待裁

1. **Q1 授权真源**：是否认可「新鲜 Odoo 内部会话 + 管理员维护的 `app_read_grants`」作为自产台读面的授权真源？
2. **Q2 止血变体**：选 1-A 还是 1-B（推荐 1-B，并带落日期限）？
3. **Q3 管理员范围**：管理员和 Odoo 管理员能否读全部台（推荐：能，并记审计）？
4. **Q4 下载**：接受「单文件绑定的短期下载票据（可以放进 URL）」吗？还是要求一次性票据，或者只允许 Blob 下载？
5. **Q5 TTL**：读票据 60 分钟、下载票据 10 分钟是否合适？
6. **Q6 上线**：是否先在测试机跑 `report` 模式 24 到 48 小时，还是直接 `enforce`？

---

## 10. D2+ 授权发放、撤回、失效与审计契约（站内主体版，提案）

> **文档状态与边界**：本节为**仅文档设计契约（提案，待非作者静态设计评审与属主裁定）**，不构成 D2+ 实施授权、运行验收或线上配置核验。
> - **代码基线**：`main@29cac506`（含已合入的 D1 首片 PR #1255 `2fed25f5`、登录门 `#386`、下载响应头加固 `#956`、列表 `no-store` `#1164`、过期查看凭证回归 `#1172`、机器附件短票 `#1080`）。
> - **与历史稿的关系**：本文 §0–§9 建在已下线的 Odoo 身份模型上，仅作历史背景保留，**不作为新版授权契约**；新版身份与权限口径以站内账号（[local-accounts](../local-accounts.md)）和主体/授予体系（[11-identity-and-permission](../productization/11-identity-and-permission.md)）为准。
> - **D1 已交边界**：`server/src/app-data-read-scope.ts`（`#1255`）仅对三条既有读面（`GET /api/apps/:slug/data`、`/files`、`/files/:id`）显式分离主体证据（`actor`）、请求目标（`target`，含仅在原守卫允许且既有 `getApp` 成功后才绑定的 `target.instance`）与既有守卫裁决（`guard`），且显式固定 `attributionOnly: true`——**D1 归属记录不授予任何读取、发行或写权限，未新增存储、路由或凭据**。

### 10.0 评审必补项逐条映射（对照 `#266` 2026-12-04 10:58Z 静态设计评审 `#issuecomment-7409438635`）

| 评审必补项 | 子要求 | 本节对应条款 |
|---|---|---|
| **1. 确切的授权真源及责任** | 由谁对规范主体、稳定台实例和具体读动作发放、审计和撤回 | [§10.1.1](#1011-唯一授权真源与四元组精确绑定)、[§10.1.2](#1012-发放审批撤回与审计责任矩阵) |
| | 请求中的台标识（`slug`）只表示目标，不能代替许可 | [§10.1.1](#1011-唯一授权真源与四元组精确绑定) |
| | 主体、实例或授权状态无法确认时，不新增放行路径（fail-closed） | [§10.1.3](#1013-不确定状态失败关闭fail-closed规则) |
| | 台重建后的旧权限处理写入契约 | [§10.1.4](#1014-台删除与同名重建后的旧权限处理契约) |
| **2. 分列可读（`canRead`）和可发行（`canIssue`）** | 分别定义决策来源和适用入口 | [§10.2.1](#1021-canread-与-canissue-决策分界与入口清单) |
| | 不以读取成功、D1 归属记录或其他用途能力自动推导发行权 | [§10.2.2](#1022-禁止自动推导红线) |
| | 派生凭据限定对象、动作、有效期 | [§10.2.3](#1023-派生凭据最小范围与结构约束) |
| | 授权撤销、账号停用、对象变更后何时停止生效及失败处理 | [§10.2.4](#1024-撤销停用对象变更生效时序与失败处理) |
| **3. 分列浏览器与机器下载、响应防护、一致性、兼容回退与验收** | 明确浏览器下载与机器下载各自的身份和受检对象 | [§10.3.1](#1031-浏览器下载与机器下载分离契约) |
| | 保留既有响应防护（`#956`、`#1164`、`#1080`、`#215`） | [§10.3.2](#1032-必须保留的既有响应防护基线) |
| | 页面入口、列表与下载在授予和撤回后的结果保持一致 | [§10.3.3](#1033-页面入口列表与下载跨入口一致性) |
| | 兼容期规则与回退责任 | [§10.3.4](#1034-兼容期与回退责任契约) |
| | 审计契约（发放/撤回/失效/使用/拒绝全链留痕） | [§10.4](#104-审计契约) |
| | 隔离合成数据验收（允许/拒绝/未知/撤回），不以 D1 单测替代 D2+ 验收 | [§10.5](#105-d2-独立验收契约隔离合成数据不以-d1-单测替代) |

---

### 10.1 授权真源、对象绑定与角色责任

#### 10.1.1 唯一授权真源与四元组精确绑定

自产台业务读面的唯一授权真源建立在站内主体与授予体系之上（复用 `principals`、`grants`、`grant_events` 同一审批与留痕纪律，并由 D2 落地**绑定稳定台实例的逐台读授权账本** `app_instance_read_grants` 及实例纪元表 `app_read_epochs`；是否复用 `grants` 表加实例约束或独立建表并受同一 `GrantService` 审批状态机管辖，在 D2 实施前由评审定案，无论哪种物理形态均须满足下述逻辑契约）。

每条生效读授权必须精确绑定四元组 `(principal_id, app_instance, action, validity)`：

1. **规范主体（`principal_id`）**：
   - 仅接受经服务端身份服务（`server/src/identity.ts`）校验通过、在 `principals` 表中存在且 `kind = 'person'`、`status = 'active'` 的规范主体 `user:<...>`（格式满足 `server/src/app-data-read-scope.ts` 的 `canonicalVerifiedPrincipal`）。
   - **禁止通配与非人混用**：禁止 `*`、`all`、部门/角色泛指直接代替授权表主体列；禁止未对接外部身份（`held`）、已停用主体（`disabled`）持有或行使有效读授权；绝不采信请求头（`Origin`、`Referer`、`Host`、`X-Forwarded-*`、`X-User`）、查询串或请求体中的自报主体。
2. **稳定台实例（`app_instance`）**：
   - 必须以三元组 `(app_id, app_created_at, slug)` 唯一锚定自产台物理实例：对应 `apps.id`（`INTEGER PRIMARY KEY AUTOINCREMENT`）、`apps.created_at` 与 `apps.slug`（与现有 `server/src/download-tickets.ts` 及 `openDownloadTicket` 的防重建绑定保持一致）。
   - **目标非许可不变式**：HTTP 路径参数 `:slug`（即 D1 的 `target.requestedSlug`）**只表示客户端请求的资源目标，绝不构成任何授权证据**。授权判定必须先由服务端把 `:slug` 解析为活跃的物理台实例（或在不泄露存在性的守卫路径下按 `(principal_id, active_app_id, active_app_created_at, slug, action)` 精确查验），未命中稳定实例绑定即拒绝。
3. **具体读动作（`action`）**：
   - 按 `server/src/routes/app-data.ts` 既有动作名精确枚举，互不隐含、互不连带：
     - `app-data.list`：`GET /api/apps/:slug/data`（业务数据列表）
     - `app-data.files`：`GET /api/apps/:slug/files`（附件元数据列表）
     - `app-data.download`：`GET/HEAD /api/apps/:slug/files/:id`（浏览器附件原件下载）
   - 发行动作（`app-read-ticket.issue`、`app-dl-ticket.issue`）单独列项，见 §10.2，不由上述读动作自动包含。
   - 写与管理动作（`app-data.submit`、`app-data.upload`、`app-data.delete`、`app-data.file-note`、`app-data.file-delete`）与本契约隔离，不因读授权自动放开。
4. **有效期与状态机（`validity`）**：
   - 每条业务读授权必须携带明确的 UTC 到期时间 `expires_at`（必填，建议默认 ≤ 90 天、硬上限 180 天；不允许无期限的常规业务读授权）、`reason`（必填）、`created_by_principal`、`approved_by_principal`、`revoked_at`、`revoked_by_principal`、`revoke_reason`。
   - 状态仅单向迁移：`draft → pending → active → revoked | expired`（`draft`/`pending` 可直接 `revoked`）；历史授权行只增状态与审计事件，**禁止原地删除或篡改主体/实例/动作/期限**。

#### 10.1.2 发放、审批、撤回与审计责任矩阵

`app-data` 在 `server/src/roles.ts` 中属于 `BUSINESS_DOMAINS`（业务域），严格遵守 [local-accounts.md](../local-accounts.md) 第 5 节的权限隔离边界：

| 职责 | 允许执行者 | 强制约束 |
|---|---|---|
| **起草与提交（`draft` / `submit`）** | 属主（有效 `owner` 授予）、对应业务范围负责人（管理层或所属领域/部门负责人）、系统管理员（`admin` 授予，用于日常新人开通准备） | 除既有 `grants` 明确允许的窄例外外，禁止自授（`created_by_principal !== principal_id`）；起草/提交本身不生效 |
| **放行生效（`approve` → `active`）** | **仅限业务侧放行人**：属主（有效 `owner` 授予）或持有对应范围业务拍板权的管理层/业务负责人 | **系统管理员（仅 `admin` 授予）严禁放行**任何自产台业务读授权；实行两人制（起草人/提交人不得自己放行，属主另有明确规则除外）；若目标主体的站内账号或外部身份绑定系系统管理员创建/7 天内重置密码/绑定，沿用 `credentials_set_by_system_admin` 拦截，放行须显式提交 `confirm_credentials: true` |
| **撤回（`revoke`）与实例纪元作废（`bump read_epoch`）** | 属主、原放行人、对应业务范围负责人；安全应急场景下允许经登记的应急通道（完整管理员/本机 CLI）执行**只收紧**的撤回或纪元递增 | 撤回必填 `revoke_reason`；立即生效（§10.2.4）；应急通道只允许收紧（撤回/作废），不得绕过业务审批发放新读权 |
| **审计查阅与复核** | 属主、授权审计/安全复核人、系统管理员（仅限不含业务正文的授权元信息与只增审计账本） | 审计记录只增不改，不含任何凭据原文、文件存储路径或业务记录内容 |

**明确禁止自动赋权的来源**（以下任一项均**不得**自动推导出自产台业务读授权）：
- 台的 `created_by`、发布者、上传人或版本提交者；
- 系统管理员（仅持 `admin` 授予，不持业务读授予）；
- 旧按台令牌 `X-App-Token`（`HMAC(slug)`）、旧登录门查看凭证 `wm_av`、提交人票据 `submitter_ticket`；
- MCP 工具授权或连接器/席位工具清单（机器读走独立 MCP 契约，见 §10.3.1，不自动成为浏览器业务人读权）；
- 市场卡片可见性、同源 `Origin`/`Referer`/`Host`、代理头或未声明例外的回环来源。

#### 10.1.3 不确定状态失败关闭（Fail-Closed）规则

以下任一状态无法由服务端明确确认时，**必须立即拒绝（fail-closed），绝不新增放行路径，绝不回落到旧能力或观测归属放行**：

| 不确定场景 | 强制行为 | 外部表现与泄露防护 |
|---|---|---|
| 匿名请求或未携带可识别凭证 | 拒绝 | 固定拒绝码（未登录走登录门 `401 login_required`，读守卫阶段固定 `403 app_read_denied` / `401`，先于查台） |
| 身份服务/登录源不可达（`IDENTITY_UNAVAILABLE`） | 拒绝，不降级放行 | 返回 `502 identity_unavailable`（与 `server/src/login-gate.ts` 一致），不签发任何票据 |
| 登录成功但主体未对接（`held`）或主体已停用（`status !== 'active'`） | 拒绝 | 页面返回等待/受限页，API 返回固定拒绝码；立即拒绝其名下所有派生凭据 |
| 目标 `:slug` 不存在、处于 `APP_DELETING`、或尚未完成发布/实例状态异常 | 拒绝 | 守卫先于对象存在性暴露：未获授权时一律返回与「无权」相同的固定拒绝响应，不泄露台或文件是否存在 |
| 授权账本读失败、事务异常、实例记录缺失或字段损坏 | 拒绝 | 失败关闭（`503` / 拒绝），记录错误审计事件（无敏感内容），不回落为「放行」或「仅告警放行」 |
| 请求出现多个同名凭据头、查询串夹带只认头的凭据、或凭据格式畸形 | 拒绝 | 直接拒（不挑第一个头、不做宽容解析） |

#### 10.1.4 台删除与同名重建后的旧权限处理契约

现行 `server/src/db.ts` 中 `apps.id` 为自增主键，`apps.created_at` 记录建台时刻；`server/src/index.ts` 的 `deleteAppCascade` 会先将 `apps.status` 置为 `APP_DELETING`，再级联删除卡片、版本、数据、附件与 `apps` 行。若之后以**同一个 `slug`** 重建新台，新台会获得全新的 `(new_app_id, new_created_at)`。契约固定以下四条刚性规则：

1. **按实例自然隔离（零复活）**：所有授权校验与派生凭据校验均以 `(app_id, app_created_at, slug)` 三元组精确比对。同名新台的 `app_id` 与 `created_at` 与旧台不同，旧台的任何历史授权行与旧派生凭据在新台上**天然零命中，永久失效**，绝不允许仅凭 `slug` 相同而继承旧权限。
2. **删台即级联撤销（删除前置事务）**：在 `deleteAppCascade` 将 `apps.status` 置为 `APP_DELETING` 的同一事务/前置步骤中，必须把绑定 `old_app_id` 的全部未终结授权（`draft`、`pending`、`active`）统一置为 `revoked`（`revoke_reason = 'app_deleted'`），并同步递增/作废该实例的 `read_epoch`，写入只增审计事件 `grant.cascade_revoke_app_delete`。
3. **半删除重试期保持关闭**：若 `deleteAppCascade` 在远端（如 LayerFS）失败而保留 `apps.status === APP_DELETING` 等待重试，所有读接口、发行入口与既有派生凭据均视为实例不可用并**继续失败关闭**，不得恢复旧授权。
4. **同名重建与备份恢复须重新审批**：同名重建的新台初始授权集为空（零读权）；即使将来引入从备份恢复旧台的运维流程，已撤销的旧授权也不得静默复活，必须经业务责任人显式重新起草与放行。

---

### 10.2 可读（`canRead`）与可发行（`canIssue`）分离及派生凭据契约

#### 10.2.1 `canRead` 与 `canIssue` 决策分界与入口清单

| 维度 | `canRead`（直接读取判定） | `canIssue`（受控派生凭据发行判定） |
|---|---|---|
| **回答的问题** | 该主体此刻能否执行目标台实例上的某个具体读动作 | 该主体此刻能否在受控入口为**自己**签发一张受限派生凭据（浏览器读票据或浏览器单文件下载票据） |
| **决策来源** | 1. 服务端已验证且 `status='active'` 的规范主体 `user:<...>` + 活跃市场会话；<br>2. 命中绑定当前稳定台实例 `(app_id, app_created_at, slug)`、覆盖目标 `action`、状态为 `active` 且未过期的授权行；<br>3. 或 §10.3.4 明确列管的应急/兼容通道 | **必须同时满足两道独立条件（逻辑 AND）**：<br>1. **独立显式发行许可**：该主体持有覆盖对应发行动作（`app-read-ticket.issue` 或 `app-dl-ticket.issue`）且绑定同一稳定台实例的生效授权（或角色策略显式授予该发行动作）；<br>2. **实时底层读权成立**：对应底层 `canRead` 在发行这一刻为真，且只允许为**本人**签发不超出本人当前动作子集的凭据（禁止代他人发行） |
| **适用入口** | - `GET /api/apps/:slug/data`（`app-data.list`）<br>- `GET /api/apps/:slug/files`（`app-data.files`）<br>- `GET/HEAD /api/apps/:slug/files/:id`（`app-data.download`） | **浏览器读票据发行点（仅当前活跃版本 `ver === active_version`）**：<br>- `GET /apps/<slug>/**/*.html`（`serveApp` → `serveAppHtml`）<br>- `GET /go/<id>/**` 映射至自产台（经 `portal` 调 `serveApp`）<br>- `GET /sop/<slug>/**/*.html` 子页（`sop-page.ts`，仅当该台启用自产台读面且满足 `canIssue`）<br>**浏览器下载票据发行点**：<br>- 已验权 `GET /api/apps/:slug/files` 为返回条目附带单文件短票（仅当主体同时满足 `canIssue(browser-dl)` 与 `app-data.download`）<br>- 显式换票端点（提案：`POST /api/apps/:slug/files/:id/browser-dl-ticket`，核同源/读票据 + 实时 `canIssue` + 文件归属） |
| **明确不发行的入口** | — | - `serveApp` 的冷回读分支（LayerFS 冷版本返回原样文件，**不注入任何读票据**）<br>- 历史版本预览（`?version=N` 且 `N !== active_version`，沿用 `serveAppHtml` `current: false` 不出票纪律）<br>- 非 HTML 静态资源、SPA 回落页、未鉴权公开路由 |

#### 10.2.2 禁止自动推导红线

1. **读权不推发行权**：`canRead == true`（某次列表或下载成功）**绝不自动推出** `canIssue == true`；同理，能拿到页面 HTML 也不推出可读或可发行。
2. **D1 归属记录不推任何权限**：`server/src/app-data-read-scope.ts` 产出的 `AppDataReadScope` 恒带 `attributionOnly: true`，只能用于观测和归属，**严禁**作为 `canRead` 或 `canIssue` 的输入凭证或放行依据。
3. **其他用途能力一律不跨界推导发行权**：
   - 旧 `X-App-Token`（`HMAC(slug)`，仅保留写面 CORS 用途）、旧无主体查看凭证 `wm_av`、提交人票据 `submitter_ticket`（仅记录提交人归属，见 `app-html.ts`）、个人令牌（`#1063`）、MCP 工具授权、仅系统管理员 `admin` 授予、管理口令，**均不得**自动推导 `canIssue`。
   - **严禁**把管理口令、市场会话 Cookie（`SESSION_COOKIE`）或个人令牌注入 sandbox 页面 HTML。

#### 10.2.3 派生凭据最小范围与结构约束

浏览器侧派生凭据仅设两类，均使用独立密钥文件（与 `.wm-app-token.key`、`.wm-login-gate.key` 物理隔离，权限 `0600`）和独立版本前缀，**严格禁止跨类互认**：

| 维度 | 浏览器读票据（`purpose = "browser-read"`） | 浏览器单文件下载票据（`purpose = "browser-dl"`） |
|---|---|---|
| **绑定对象** | 稳定台实例 `(app_id, app_created_at, slug)` | 稳定台实例 `(app_id, app_created_at, slug)` + 单个文件 `(file_id, file_sha256)` |
| **绑定动作** | 精确动作子集（仅可含 `app-data.list` / `app-data.files`，**不得直接用于单文件下载**） | 仅限 `app-data.download`（`GET/HEAD /api/apps/:slug/files/:id`），**不得用于数据或文件列表** |
| **绑定主体与源授权** | `sub`（规范主体 `user:<...>`）、`sid`（签发时的市场会话 ID）、`grant_id`（源授权行 ID）、`read_epoch`（实例纪元）、`ref`（非保密审计编号） | 同左，附加 `file_id` 与 `file_sha256` |
| **有效期（TTL）** | 建议默认 15–30 分钟，硬上限 ≤ 60 分钟（不可配置超过上限） | 建议默认 2–5 分钟，硬上限 ≤ 10 分钟（不可配置超过上限） |
| **续期规则** | **禁止拿旧票续期**；过期返回 `401 app_read_ticket_expired`，必须回到文档入口重新核验市场会话与实时授予 | **禁止拿旧票续期**；过期返回固定拒绝，必须经有效读态重新获取单文件下载票据 |
| **传递通道** | 仅限请求头（不认查询串、URL userinfo 或请求体；同名头出现多个直接拒绝） | sandbox `<a>`/`<img>` 场景允许作为单文件 URL 查询参数（带 `Referrer-Policy: no-referrer` 与 `Cache-Control: no-store`，日志与 `endpoint-stats` 剥离查询串）；同源 SPA 优先走带头 `fetch` → Blob |

#### 10.2.4 撤销、停用、对象变更生效时序与失败处理

为弥补历史稿 §2.5「等 TTL 到期才失效」的窗口缺口并对齐 [local-accounts.md](../local-accounts.md)「停用后所有入口立即不认」，D2+ 的派生凭据**绝不采用纯无状态信任**：每次使用派生凭据访问列表、下载或换票时，服务端在完成验签、`purpose`、路由参数与 `exp` 校验后，**必须现查服务端状态**（主体、会话、源授权、台实例、文件）。

| 变更事件 | 停止生效时机 | 服务端必检条件 |
|---|---|---|
| **授权撤销（`revoke`）或自然到期（`expires_at <= now`）** | **立即生效（下一次请求即拒，0 宽限窗）** | 按 `grant_id` 查授权行：非 `active` 或已过 `expires_at` 即拒；页面下次导航不再发行 |
| **账号停用（`principals/disable`）、外部身份解绑、市场会话登出、改密/重置密码** | **立即生效（下一次请求即拒，0 宽限窗）** | 核 `principals.status === 'active'` 且 `sid` 对应市场会话未注销/未过期；任一不满足即拒 |
| **实例纪元递增（`read_epoch + 1`）或读票据密钥轮换** | **立即生效（下一次请求即拒）** | `ticket.read_epoch !== current_read_epoch` 或验签失败即拒 |
| **台删除（`APP_DELETING`）、同名重建或台下架/非活跃** | **立即生效（下一次请求即拒）** | `apps` 行不存在、状态为 `deleting`/不允许读，或 `(app_id, app_created_at)` 不匹配即拒 |
| **附件软删（`deleted_at` 置位）、磁盘缺失或文件被替换** | **立即生效（下一次下载即拒）** | `fileById(fileId, slug)` 无结果、盘上文件缺失，或 `size`/`sha256`/`storage_path` 变化即拒 |

**失败处理（全部遵循 fail-closed）**：
- **发行时失败**：`serveAppHtml` / `/go` / `/sop` 在认人失败、授权查询抛错、实例不可确认或签名异常时，绝不降级签发旧免检读权，不注入读票据（`WM_APP_READ = false`），页面/接口按既有错误边界返回受限页或 `502`/`503` 并记失败审计。
- **使用时校验失败**：列表或下载请求遇到身份/授权存储异常、验签错误、凭据损坏或多头冲突时，一律拒绝，不吞异常、不降级为 `warn-allow`，响应固定带 `Cache-Control: no-store` 且不泄露凭据原文、失败细因或对象存在性。

---

### 10.3 浏览器下载与机器下载分离、响应防护、一致性与兼容回退

#### 10.3.1 浏览器下载与机器下载分离契约

浏览器下载与机器下载是两条**完全独立的身份与凭据通道**，严禁互认身份、严禁凭据串用：

| 维度 | 浏览器下载（人面） | 机器下载（MCP / Agent 面，`#1080` 既有契约延续） |
|---|---|---|
| **路由入口** | `GET/HEAD /api/apps/:slug/files/:id`（`server/src/routes/app-data.ts`） | 1. `GET /api/mcp-rest/apps/:slug/files/:id`（网关会话直下）<br>2. `GET /api/mcp-rest/downloads/:ticket`（短时下载票取件，`server/src/routes/mcp-rest.ts`） |
| **身份来源** | 服务端已核验且 `active` 的规范人主体 `user:<...>`（市场会话 Cookie，或由其经 `canIssue` 派生并绑定 `sub`+`sid`+`grant_id` 的浏览器单文件下载票据） | MCP 网关已核验的活跃会话 `(sessionId, sessionName)`，且 `sessionOwnerEnabled(row.id) === true`；短票路径仅凭 `DownloadTickets` 32 字节随机票，由 `openDownloadTicket` 回核签发会话与责任人 |
| **授权真源** | §10.1 自产台实例读授权（`action = 'app-data.download'`，绑定 `(app_id, app_created_at, slug)`） | MCP 会话的 `app_files_list@<slug>`（或经审定的显式单台工具作用域授权，见 `mcpToolAllowsApp`） |
| **受检对象** | 稳定台实例 `(app_id, app_created_at, slug)` + 精确文件 `(file_id, slug, 未软删, 盘上存在, file_sha256)`；`HEAD`/Range/条件请求先过授权门 | `DownloadTickets` 绑定的 `(slug, appId, appCreatedAt, fileId, size, sha256, storagePath)` + 同步扣次（TTL 2 分钟、默认 1 次、上限 5 次；条件请求与 Range 均先核票再扣次） |
| **互不接受清单** | **拒绝** MCP 会话 Bearer、拒绝 `/api/mcp-rest/downloads/:ticket` 机器票、拒绝个人令牌（`#1063`）、拒绝浏览器读票据（`purpose=browser-read`）直接下载 | **拒绝**浏览器市场会话 Cookie、拒绝 `wm_av`、拒绝浏览器读/下载票据、拒绝旧 `X-App-Token`、拒绝未授权跨台 `slug` |
| **拒绝语义** | 授权门先于 `getApp`/查文件：无权固定 `403 app_read_denied`（无登录态走 `401`），过门后文件不在/跨台/软删统一 `404` | 短票任意失效（不存在/过期/用尽/会话吊销/责任人停用/授权收回/台重建/文件替换）先于 `If-None-Match` 统一返回固定 `404` 并 `drop()`；直下缺作用域返回 `403` |

#### 10.3.2 必须保留的既有响应防护基线

D2+ 任何实现不得弱化以下已合入 `main` 的响应安全头与行为回归基线：

1. **列表面（`#1164`，`GET /api/apps/:slug/data`、`GET /api/apps/:slug/files`）**：
   - 成功与拒绝响应均保留 `Cache-Control: no-store`；携带主体差异（如附带按人签发的单文件下载票据）时同时输出 `Vary: Cookie`（及对应凭据头）。
2. **浏览器页面 HTML（`serveAppHtml` / `sop-page.ts`）**：
   - 保留自产台 `Content-Security-Policy: sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads`（严禁加 `allow-same-origin`）；
   - 保留 `Cache-Control: private, no-store`（无主体票据时 `no-store`）、`Referrer-Policy: no-referrer`，带主体票据时 `Vary: Cookie`。
3. **浏览器附件下载（`#956` / `#215`，`GET/HEAD /api/apps/:slug/files/:id`）**：
   - `X-Content-Type-Options: nosniff`；
   - `Cache-Control: no-store`、`Referrer-Policy: no-referrer`；
   - `Content-Disposition` 沿用「白名单 MIME（`image/(png|jpeg|webp|gif)`、`application/pdf`、`text/(plain|csv|markdown)`）且非二进制容器扩展名（`.xlsx/.xls/.docx/.doc/.zip/.rar/.7z/.gz/.tar/.bz2/.xz`）才 `inline`，其余强制 `attachment`」，文件名统一 `filename*=UTF-8''<encoded>`；
   - `Content-Security-Policy` 保留 `default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'`，除 `application/pdf` 且 `inline` 外一律带 `; sandbox`；
   - 拒绝响应严禁携带文件名、大小、`ETag`、`Last-Modified`、`Content-Range` 或 `storage_path`。
4. **机器附件下载（`#1080`，`server/src/routes/mcp-rest.ts` + `sendStoredFile`）**：
   - 保留 `Referrer-Policy: no-referrer`、`Cache-Control: no-store`（短票 `noStore: true`）、`Content-Disposition: attachment; filename*=UTF-8''...`、`X-Content-Type-Options: nosniff`、`X-Content-SHA256`、`ETag`；
   - 保留「先核票再处理 `If-None-Match` / `Range`」顺序（失效票不得回 `304`）。

#### 10.3.3 页面入口、列表与下载跨入口一致性

对同一规范主体 `user:<...>` 与同一稳定台实例 `(app_id, app_created_at, slug)`，**页面入口**（`/apps/<slug>/...`、`/go/<id>/...`、`/sop/<slug>/...`）、**数据列表**（`GET /api/apps/:slug/data`）、**文件列表**（`GET /api/apps/:slug/files`）与**浏览器下载**（`GET/HEAD /api/apps/:slug/files/:id`）必须遵循统一状态机：

| 状态变化 | 页面入口（`/apps`、`/go`、`/sop`） | 数据列表 & 文件列表 | 浏览器单文件下载（含 `HEAD`/Range） | 机器下载（MCP） |
|---|---|---|---|---|
| **授予生效（`active`）** | 仅当同时满足 `canIssue` 时在下次文档导航注入受限读票据；仅授 `canRead` 不授 `canIssue` 时不注入票据 | 对应已授动作（`list` / `files`）立即返回 `200`；未授动作仍 `403` | 仅当授予含 `app-data.download` 时放行 `200`；列表带出的单文件短票与下载校验同一 `(app_id, app_created_at, file_id, file_sha256)` | 独立由 MCP `app_files_list@<slug>` 决定，不受浏览器授予连带放开 |
| **撤回 / 到期 / 停用 / `read_epoch` 递增** | 下次打开/刷新不再签发任何票据（且因 `no-store` 不复用缓存页） | 已打开页面内存里的旧读票据在**下一次请求即 `403`/`401` 拒绝** | 旧下载链接/旧单文件短票在**下一次请求即拒绝**（含 `HEAD`/Range/条件请求），不回文件流与元信息 | 浏览器侧撤回不误伤无关 MCP 机器会话；若主体被停用且其为某 MCP 会话责任人，该机器会话下载亦随 `sessionOwnerEnabled` 立即失效 |
| **台删除 / 同名重建** | 旧实例不可访问；新同名台初始无授权，不发旧票 | 旧实例授权与旧票对新台全部失效，返回拒绝 | 旧单文件短票与旧授权全部失效，返回拒绝 | 旧机器短票因 `appId`/`appCreatedAt` 失配统一 `404` 并 `drop()` |

#### 10.3.4 兼容期与回退责任契约

1. **模式开关与过渡阶段**：
   - 保留既有 `WM_APP_DATA_READ=enforce|warn`（控制 D1 既有读守卫底线），D2 另设独立切换开关（提案：`WM_APP_READ_GRANTS_MODE=off|shadow|enforce`，默认 `off`）：
     - `off`：维持 D1 现行行为，仅用于发布前合入结构与离线验收；
     - `shadow`：并行计算新版 `canRead`/`canIssue` 并写入对比审计，**不改变外部放行结果**，用于上线前摸底受影响台与调用方；
     - `enforce`：以 §10.1–§10.2 契约为唯一生效判定，旧 `X-App-Token` 仅保留写面 CORS（不再授读权），旧无主体 `wm_av` 退出浏览器读授权（或仅对经书面登记的过渡白名单在有限窗口内受控兼容）。
2. **兼容期落日纪律**：
   - `shadow` 或任何过渡白名单兼容窗必须登记**显式截止日期**（单次不超过 7 天）；到期未获属主书面续批即视为必须收口，**严禁把兼容放宽转为永久默认**。
   - 切入 `enforce` 前，业务侧须在维护窗口完成真实授权名单播种（名单绝不进入公开仓库）并清零已知阻断项。
3. **变更与回退责任矩阵**：
   - **批准开启 `shadow`**：属主或经授权的发布负责人；
   - **批准切入 `enforce` / 关闭旧 `X-App-Token` 与无主体 `wm_av` 读放行**：**仅属主**（高档身份与权限变更，须先通过非作者评审与 §10.5 合成验收）；
   - **批准与执行紧急回退（`enforce → shadow/off`）**：属主，或紧急阻断时由指定值守发布负责人先行止血并在 24 小时内补属主书面确认与复盘；
   - **回退触发条件**：已播种授权的合法业务页面出现大面积误拒阻断、身份/授权存储持续故障导致服务不可用、或发现跨台/越权放行缺陷。
4. **回退操作底线（不可撤销的防护）**：
   - 回退仅允许关闭 D2 逐台授权门切换开关并还原对应路由接线；
   - **严禁在回退中取消或放宽既有底线防护**：`#386` 登录门、`#956` 下载响应安全头、`#1164` 列表 `no-store`、`#1172` 过期查看凭证拒绝、`#1080` 机器下载短票实时回核与 D1 只读归属分离均不得随回退失效；
   - 若因越权或异常发行触发回退，必须同步轮换 D2 读票据密钥或递增受影响台 `read_epoch`，立刻作废窗口内已签发派生凭据，并写入 `rollback` 审计事件。

---

### 10.4 审计契约

所有授权生命周期、受控发行、特权放行、拒绝、实例变更与模式切换均须写入**只增不改**的审计账本（授权生命周期复用/对齐 `grant_events` 语义，运行期发行与拒绝按有界策略落库或结构化审计日志）：

1. **必记事件类型**：
   - 授权生命周期：`grant.draft`、`grant.submit`、`grant.approve`、`grant.revoke`、`grant.expire`、`grant.cascade_revoke_app_delete`；
   - 派生凭据生命周期：`ticket.issue`（仅记非保密 `ticket_ref`）、`ticket.issue_denied`、`epoch.bump`、`key.rotate`；
   - 读取判定：`read.deny`（按主体的拒绝逐条记；匿名/伪造凭据拒绝采用类似 `server/src/index.ts` 中 `noteDownloadRejected()` 的**每分钟有界聚合**防日志放大）、`read.allow_privileged`（应急通道如管理口令/本机 CLI 读业务台数据必须逐次留痕）；
   - 运营开关：`mode.change`、`rollback`。
2. **必填审计字段**：
   `event_id`、`occurred_at`（UTC ISO-8601）、`event_type`、`actor_principal`（规范 `user:<...>`，或显式标注 `cli` / `admin-token` / `mcp:<name>` / `unknown`）、`target_principal`（如适用）、`app_id`、`app_created_at`、`slug`、`file_id`（下载类适用）、`action`、`grant_id`、`ticket_ref`（仅非保密编号）、`decision`（`allow` / `deny` / `error`）、`reason_code`、`route`。
3. **脱敏红线**：
   - 严禁在审计表、应用日志、告警输出或 `endpoint-stats` 中出现任何票据原文、会话 Cookie、管理口令、`X-App-Token`、`wm_av` 原文、磁盘 `storage_path` 或业务数据正文。

---

### 10.5 D2+ 独立验收契约（隔离合成数据，不以 D1 单测替代）

> **验收隔离声明**：已合入的 `scripts/app-data-read-scope-unit.mjs`（D1）仅验证只读内部适配层与旧守卫的行为等价、调用顺序及 `attributionOnly: true`，**绝不作为 D2+ 授权发放、发行门、撤回失效或下载一致性的验收替代**。D2+ 须交付独立的新增合成验收套件，全部用例先红后绿并交非作者评审复核。

1. **隔离合成夹具**：
   - 独立临时 `DATA_DIR` 与临时 SQLite 库，随机回环端口，**零真实业务数据、零生产配置、零真实人员或密钥**。
   - 合成主体：启用普通员工 `user:alice`（获台 A 授权）、启用普通员工 `user:bob`（无授权）、停用主体 `user:carol`、待核准未对接账号 `user:pending`、仅持 `admin` 授予的系统管理员 `user:sysadmin`、属主 `user:owner`、匿名请求方。
   - 合成对象：稳定台实例 A（`app_id=1`）、台 B（`app_id=2`）、台 A 删除后同名重建的新实例 A'（`app_id=3`, 新 `created_at`）；合成数据行与附件（正常 PNG、PDF、伪 MIME 的 `.xlsx`、软删附件、盘上缺失附件、属于台 B 的附件）。
   - 独立合成 MCP 会话：`mcp:reader-a`（仅授 `app_files_list@app-a`）、`mcp:other`（无台 A 授权）。
2. **必测验收分组**：
   - **G1 授权发放与责任边界**：系统管理员尝试自行放行业务读授予被拒（403）；自授与同人起草+放行被拒；系统管理员设密账号缺 `confirm_credentials: true` 返回 409；无 `expires_at` 或通配主体 `*` 被拒；属主/业务负责人放行后生效并写入 `grant_events`。
   - **G2 允许 / 拒绝 / 未知 / 故障（Fail-Closed）**：`alice` 在台 A 允许、台 B 拒绝；`bob`/匿名/`pending`/`sysadmin` 均拒绝；旧 `X-App-Token` 与 `attributionOnly` 记录不放行；身份源不可达返回 `502`、授权读异常 fail-closed；未授权访问不存在的 slug/file 与存在对象的拒绝响应逐字节一致（防存在性探测）。
   - **G3 `canRead` 与 `canIssue` 分离**：仅授 `canRead`（无 `canIssue`）时列表/下载按动作成立，但打开 `/apps/app-a/` 不签发读票据；`browser-read` 票据打下载路由被拒、`browser-dl` 票据打列表或其他 `file_id` 被拒；冷回读与 `?version=N` 历史版本不发行票据；过期票据返回明确过期错误且无自续期接口。
   - **G4 撤回、停用与台重建即时失效**：撤销 `alice` 授权后，其已持有且未过期的读票据与下载票据在**下一次请求即拒**；停用 `alice` 或登出其会话后**下一次请求即拒**；删除台 A 并同名重建 A' 后，旧授权行均标记 `revoked`（`app_deleted`），旧授权与旧票据打 A' 全部拒绝；附件软删或替换后旧下载票据立即拒绝。
   - **G5 浏览器与机器下载分离及响应防护回归**：浏览器 Cookie/读票/下载票打 `/api/mcp-rest/downloads/:ticket` 或 `/api/mcp-rest/apps/...` 全部被拒；MCP Bearer 与机器短票打浏览器 `/api/apps/:slug/files/:id` 全部被拒；逐项核对列表 `no-store`、HTML `sandbox`+`no-store`+`no-referrer`、浏览器下载 `nosniff`+`no-store`+`no-referrer`+`CSP`（含 PDF inline 例外与 `.xlsx` 强制 `attachment`）及机器下载失效短票带 `If-None-Match` 仍回 `404`（非 `304`）。
   - **G6 跨入口一致性与审计脱敏**：授予与撤回前后，连续核对 `/apps`、`/go`、`/sop` 页面入口 + `GET data` + `GET files` + `GET/HEAD files/:id` 四面一致；核对所有生命周期与拒绝事件落账完整，且审计表与日志零凭据原文、零 `storage_path`、零业务正文泄露。

---

### 10.6 未验证项与实施前置门

- **本轮未验证**：本 PR 仅补齐文档契约，未改动任何运行时源码，未执行 D2+ 运行时验收，未核验任何现役部署实例、生产开关状态或真实业务授权名单。
- **待裁定参数（实施前由非作者静态设计评审与属主确认）**：
  1. 物理存储选型：在现有 `grants` 表引入实例锚定列（`app_id` / `app_created_at`），还是新建 `app_instance_read_grants` 表并复用 `GrantService` 同一状态机与触发器；
  2. 默认 TTL 数值确认：浏览器读票据（建议 15–30 分钟、上限 60 分钟）与浏览器单文件下载票据（建议 2–5 分钟、上限 10 分钟）；
  3. `shadow` 摸底窗与 `enforce` 切换窗口排期（含过渡白名单是否允许及最长天数）。
- **分片实施建议（待本契约审定后再拆 PR）**：D2a（授权表、状态机、删台级联撤销与只增审计，开关默认 `off`）→ D2b（受控 `canIssue` 发行门、派生凭据与即时回核、`shadow` 比对）→ D2c（页面/列表/下载跨入口接管、独立合成验收套件与 `enforce` 切换）。
