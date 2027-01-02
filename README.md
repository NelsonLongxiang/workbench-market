# workbench-market · 工作台市场

管理 Web 工作台的轻量框架：把散落在各端口的 AI 工具/服务（Ollama、OpenAI 兼容 API、Gradio、Streamlit、Jupyter、MCP SSE、普通 Web 应用…）注册到一处，集中查看在线状态、健康巡检、分类标签检索，并以内嵌全屏页直达使用。

- **后端**：Express 4 + `node:sqlite`（Node 24 内置，零原生依赖，单文件 SQLite）
- **前端**：React 18 + antd 5 + @ant-design/pro-components + react-grid-layout（可拖拽仪表盘）+ react-markdown
- **形态**：单进程、单端口（默认 9800），`/api/*` 提供 REST，其余路径托管前端构建产物

设计与规范从[文档索引](docs/README.md)读起：2026-12-18 起按 PM-OA 项目模板的八章组织（产品与需求、架构、运行时、界面与交互、派工提示词、测试与验证、路线图、RSI 循环），Cordis 架构不变。开发顺序与常驻约定见 [CONTRIBUTING.md](CONTRIBUTING.md)。

> **产品化（阶段 0，草稿）**：定位、概念模型、驾驶舱 v2、与 DSH GUI 的关系、Token v2、A2A × superagent 融合契约与适配层重构方案，见 [docs/productization/](docs/productization/README.md)。

当前路线和已上线批次见 [实现计划](docs/productization/12-implementation-plan.md)。数据视图和图片列见 [数据视图](docs/data-views.md)，报告模板复核及属主本人发版与激活的豁免见 [报告第 1 步](docs/report-step1.md)。第十二次候选的 json-render 和模板 v3 进展以 [#1071](https://github.com/NelsonLongxiang/workbench-market/pull/1071) 为准。

## 快速开始

```bash
pnpm install          # pnpm workspace：server + web
pnpm dev              # 并行起 server(9800, watch) 与 web(5173, 代理 /api)
pnpm build            # 构建前端 → web/dist，由 server 同端口托管
pnpm start            # 生产模式（只跑 server，访问 http://127.0.0.1:9800）
pnpm run doctor       # 开工前自检（要带 run：pnpm 自带同名的 doctor 命令）：Node 版本（基线见 .node-version）、node:sqlite、pnpm 版本、锁文件、依赖；另报数据目录、端口、Playwright
pnpm run verify       # 提交前门禁：pnpm check 加路线体检的自检与 --strict
pnpm run test:ui      # 桌面两档视口（1366×768、125% 缩放）逐页查横向溢出、脚本错误、没画完、鼠标点得中的范围、字看不看得清，并截图到 tmp/test-ui/；--route /attention 只看几页
node scripts/gen-design-tokens.mjs   # 改了 DESIGN.md 的 token 后重新生成 web/src/tokens.css、tokens-dark.css 与 design-tokens.ts（--check 只比对）
node scripts/gen-view-doc-schema.mjs # 改了视图契约（bench-views.ts / bench-mcp-tools.ts）后重新生成技能 wm-data-views 的 references/view-doc-schema.json（--check 只比对）
node scripts/tech-route-check.mjs    # 路线体检：结构数字对照 tech-route.json 里的基线（预算与红线超了会失败；--selftest 自检）
node scripts/report-template-p0-browser.mjs  # 报告模板 P0 合成试排（不接生产；范围与可选 PDF 内容核对见 docs/report-template-p0.md）
node scripts/surface-snapshot.mjs     # 对外面的快照：改了路由、MCP 工具或表结构后，加 --write 重新生成
node scripts/route-replay-test.mjs    # 路由录制回放：对同一组请求重放，状态码、响应头和响应体要和录下来的一样（有意改了行为加 --record 重录）
node scripts/volume-copy.mjs          # 上线冷备的两趟拷贝：停机前先拷一份，停下之后只补改过的，摘要就绪之后再算（用法见 docs/ops-88-b-path-switch.md「冷备」）
node scripts/hold-checkpoint.mjs      # 上线停机之前占住大库：新写的都留在 -wal 里，停机补差不用重读主文件（在 workbench 容器里跑，用法同上一条）
node scripts/upgrade-smoke.mjs        # 升级冒烟：线上发布分支的库换成本检出的代码启动、再退回去，全程合成数据（--base 换基线）
A2A_UPSTREAM_DIR=<上游检出> node scripts/contract-upstream-test.mjs  # 契约联调：上游 a2a-net 的 superagent 宿主当对端（夹具 scripts/contract/market-superagent.spec.ts，拷进上游 tests/mesh/ 跑；只听回环、临时目录、合成数据；NODE_ENV=production 或设了 DATA_DIR 拒绝运行；CI 的 upstream-contract job）
```

浏览器回归（`scripts/*-browser.mjs` 等）要用 Python Playwright，版本与 CI 一致。一般交给 CI 或共用测试环境跑。解释器由 `scripts/python-bin.mjs` 统一选取，顺序是：`PYTHON` 环境变量 → 仓库根的 `.venv` → 系统 `python3`，不用在命令前手写解释器路径。想在自己机器上跑的话（可选），建一次 `.venv` 即可：

```bash
python3 -m venv .venv && .venv/bin/python -m pip install playwright==1.57.0
```

环境变量（14 面）：
- `PORT`（默认 9800）
- `WM_LOGIN_GATE`（全站登录门·`enforce`=没有身份什么都访问不到：页面 302 `/login`、API 401；缺省/`off`=行为不变；其它值拒绝启动；见 [ADMIN-TOKEN-SETUP.md](ADMIN-TOKEN-SETUP.md)「全站登录门」）
- `WM_CONTROL_PORT`（可选的独立管理端口·缺省不开·见「信任模型」）
- `DATA_DIR`（SQLite 数据目录·默认 `server/data`）
- `ADMIN_TOKEN`（控制面口令·可设置页改）
- `MCP_GATEWAY`（#284 起**缺省开**：未设/空/`on`=会话令牌网关；只有显式 `off` 且 `NODE_ENV=development/test` 才允许关闭并启动告警；生产/未设/空/未知运行模式配 off 由启动自检拒绝，其它网关值也拒绝启动）
- `REDIS_URL`（共用状态层：SOP 执行实例和台的热数据·可选·缺省读 `DATA_DIR/redis.url`·无则直写 SQLite）
- `WM_VARS_STORE`（工作台的常量、变量存在哪：`main` 缺省，只用主库；`shadow` 主库是真源、同时写一份卡片的台库；`bench` 卡片的台库是真源、尽力写回主库留作回退。对外应答三档一样。`bench` 档配了 Redis 时，键名以 `hot.` 开头的变量（高频变量）先写 Redis、30 秒落一次台库，起名 `hot.` 就表示接受最多丢 30 秒；Redis 不通而这张卡片还有没落盘的写入时，这类变量回 503 可重试。填错拒绝启动。上线时保持 `main`，另两档等生产演练和属主批准，见 docs/data-views.md 第十三节）
- `WM_APP_DATA_STORE`（台的提交记录和附件的元数据存在哪：`main` 缺省，只用主库；`shadow` 照旧读主库、写主库之后原样抄一份进卡片的台库；`bench` 读卡片的台库、写照旧先写主库（id 由主库发）再抄进台库。附件字节不搬。对外应答三档一样。填错拒绝启动。上线时保持 `main`，见 docs/data-views.md 第十三节第 6 条）
- `MARKET_TEAM`（A2A team 默认 `market`；名片的 team、会话句柄 `<MARKET_TEAM>/<node8>` 和工作台事件出站的 caller_session 都用它）
- `MARKET_PUBLIC_URL`（对外基址·A2A 卡片与 MCP `skill_download` 下载链接用；生产建议设成 https 地址——没设时下载链接取请求主机，主机名不规范就不签发）。HTTPS 反代后的数据视图接口也使用这个地址的来源：配置须为不含账号口令的 HTTP(S) URL，反代须保留与之匹配的公共 Host 和浏览器 Origin（非默认端口也须一致）。来源例外限于已注册的业务面，按原规则核个人登录和台授权。未设或无法解析时仅使用原有的来源判断。 当该地址为 HTTPS 时，关系确认与驳回、报告维度激活、报告治理确认与驳回、领域规范激活和领域接入审批也接入该来源。要求真实业务监听端口、精确公共 Host 与 Origin、站内启用本人及原有对象授权。控制监听端口拒绝该公共地址。
- `MARKET_ALIAS_URLS`（经入口网关访问业务面的别名地址·缺省空：逗号分隔的 https 站点地址，不带路径、查询、账号口令，别的写法拒绝启动。浏览器从别名来的请求——Origin 和 Host 都正好对上同一个别名——在业务面算本站来源，和直连同一个口径；管理端口不认。只管来源判断，链接、回调、A2A 名片照旧按 `MARKET_PUBLIC_URL`。用途：内网统一入口网关保留原始 Host 和 Origin 转进来的访问（比如 OA 切换器登记的本地域名）。配了别名，启动自检多一行 `market.alias.foreign-origin`）
- `OA_APPS_REGISTRY_URL`（OA 共享切换器的集中注册表地址·缺省不接：给了不带账号口令的 http(s) 地址，`/oa-apps.json`、`/oa-switcher.css`、`/oa-switcher.js`、`/oa-app-center.html`、`/oa-app-center.js`、`/app-center` 六条路径同源代理到它所在的站点（注册表就是这个地址本身），左侧栏品牌行出现切换入口；别的值拒绝启动。这六条登录门放行（只读，GET/HEAD，完整路径逐条写死）：转出来的是公共端本来就匿名公开的东西，OA 那边按匿名取这几条验收。没给时样式、脚本回一段说明注释、注册表和应用中心回 404。开了它就等于让那个站点的脚本在本站同源运行，只填部署方自己维护的集中公共端。公共端用内部证书时，容器里在启动 Node 之前设好 `NODE_EXTRA_CA_CERTS`（证书的绝对路径，事后补设无效）；本地域名靠 mDNS 解析不稳时，容器 hosts 里固定一行公共端的地址）
- `A2A_API_KEY`/`A2A_STATE_URL`（A2A 外部面）
- `WM_BENCH_VIEWS`（数据视图的入口·缺省 `on`（未设即开；不需要时设 `off`，`/api/bench-views` 下的每条路由都直接回 404）：开着时开放给有管理层授予（范围「全部」）的登录账号，和在台所绑的领域上有已放行授予（area:）的人；只有普通员工授予的人读也不行，管理口令看不了台里的数据；其它值拒绝启动；见 [docs/data-views.md](docs/data-views.md)）
- `WM_ACCEPT_TICKETS`（验收一次性票据的开关·#1582·缺省 `off`：未设或设 `off` 时，签票 `POST /api/bench-views/:bench/accept-tickets` 和认票 `POST /api/bench-views/:bench/accept-redeem` 都直接回 404，网页 `/accept-handoff` 拿不到票；设 `on` 才开，其它值拒绝启动。用之前业务方要在台里建两个数据集：`accept_rounds`（主键 `round`，整数、`auto`——轮次号由市场发；列 `subject` 单号、`row` 行号、`version` 版本、`fingerprint` 指纹、`status` 状态、`submitted_by` 提交人）和 `accept_records`（主键 `round`，列 `fingerprint`、`view`、`version`、`kind`、`decision`、`reason`）。`accept_rounds` 不靠普通写入建行：提交待验时市场发下一个整数轮次号并写入，提交人不需要普通写入权；同一张单更早还在待验的轮次置为 `superseded`，只有 `pending` 的轮次能下结论。只能按当前生效的视图版本签票（`request` 的 `item.version` 也须等于票面版本，防预伪造轮次），提交待验与下结论都在同一写事务里复核当前生效视图版本，签票后视图升版旧票即失效（`view_version_stale`）；下结论在同一写事务里核轮次状态、指纹、版本，并拒「自己提交自己验收」（`self_decision_forbidden`）。结论只认 `verify`（通过）和 `return`（退回，须填原因）。给台关联一张指向已发布托管应用的卡片（同源回跳用）；回跳到独立来源的应用另见 `WM_ACCEPT_RETURN_ORIGINS`。一次最多 50 项（items 走 GET 查询串）。开不开由属主定）
- `WM_ACCEPT_RETURN_ORIGINS`（验收回跳认的外部来源白名单·#1582·缺省空：逗号分隔的 origin，如 `http://shop.example.com:3230,https://shop.example.com`；空就只认同源的托管应用路径。`return` 是绝对地址时，origin 须与其中一项完全相同才回跳（协议、主机、端口都算，不认子域）；不带路径、账号口令、查询串和片段，非 http(s) 或带路径的值拒绝启动。只影响回跳地址，不开 `WM_ACCEPT_TICKETS` 时两条路由照样 404。两种 `return` 都先 `new URL` 规范化再核路径边界：拒绝 ASCII 控制字符、反斜杠、编码点段/斜杠/反斜杠（`%2e`/`%2f`/`%5c`）、路径内 `//` 和 `.`/`..` 段；同源相对地址的托管应用前缀以 `/` 结尾核边界。签票成功应答返回规范化后的 `return`，回跳页只跳这个地址，签票被拒一律停在市场的错误页）
- `WM_IMAGE_GALLERY_BASE`（图片的图库前缀·可不设；形如 `http://127.0.0.1:8090/`，要是 http(s)、以 `/` 结尾、不带账号口令和查询串，不合法拒绝启动。数据集的图片列里可以写图库内的相对路径，代取时拼在这个前缀后面；不设时只认完整的 http(s) 链接。浏览器不访问图库：图片一律经 `/api/bench-views/<台>/image` 由市场代取，判权同取数（能看这个台或能读它的报告）；不跟随跳转，单张 5 MB、10 秒、同时 8 个；只转出 PNG、JPEG、WebP、GIF；完整链接指向本机或内网地址时不取，图库那台主机除外。图库不要凭据，按属主决定只绑本机回环；见 [docs/image-step1.md](docs/image-step1.md)）
- `WM_IMAGE_GALLERY_UPLOAD_BASE`（图片入库上传前缀·可不设·#1114；规则同 `WM_IMAGE_GALLERY_BASE`，须为 http(s) 且以 `/` 结尾、不带账号口令和查询串，不合法拒绝启动；未设时复用 `WM_IMAGE_GALLERY_BASE`。仅由市场服务端在 `image_ingest` 校验通过后执行 `PUT <前缀><relative_path>` 转存图库，再经 `WM_IMAGE_GALLERY_BASE` 回读校验 sha256）
- `WM_IMAGE_GALLERY_UPLOAD_TOKEN`（图片入库上传凭据·可不设·#1114；若本机图库上传接口需要 Bearer 凭据，仅由服务端附在 `PUT` 请求头中，不暴露给调用方、日志、错误信息与浏览器）
- `WM_IMAGE_INGEST_HOURLY_MAX`（图片入库按台限流·缺省 `120`·#1114；只收 `1`～`10000` 的整数，否则拒绝启动；单台每小时成功入库达上限返回 429）
- `WM_MCP_RESULT_LIMITS`（只给测试用：大结果给引用的阈值和期限，写成 `inline=<字节>,ttl=<毫秒>`；只在 `NODE_ENV=test` 时认，别的环境设了就拒绝启动。生产上固定是 64 KB、15 分钟）
- `WM_TEST_SCHEMA_PAUSE_MS`（只给测试用：主库启动装视图时，在「核对定义」「删」「建」之间各停这么多毫秒；缺列补列（`addColumnIfMissing`）、只做一次的迁移（`migrateOnce`）在「事务里再核一次」和「补」之间也停这么久，0～5000，用来把多进程同时启动的竞态窗口撑大，见 `scripts/db-startup-race-test.mjs`；只在 `NODE_ENV=test` 时认，别的环境设了就拒绝启动。生产上不设，恒为 0）
- `WM_TEST_SCHEMA_BARRIER`（只给测试用：写成 `<名字>@<进程数>@<绝对路径的目录>`，主库启动迁移走到标着这个名字的地方（现在只有 `teams`，那四张表的补列加回填）时，在目录里留一个以进程号为名的空文件，等目录里凑够这么多个再一起往下，最多等 10 秒；目录要写绝对路径、不能带 `..`、要已经存在，按软链展开以后的真实路径要是 `DATA_DIR` 下面的子目录（不能是 `DATA_DIR` 本身；不认系统临时目录；`DATA_DIR` 自己是 `/` 或只有一层的根也不收），不满足的读配置时就拒绝启动；多个进程同时启动时用来让它们一起进同一段迁移，见 `scripts/db-startup-race-test.mjs`；只在 `NODE_ENV=test` 时认，别的环境设了就拒绝启动。生产上不设）
- `WM_BENCH_REQUEST_TTL_HOURS`（会话的权限申请没人处理的总期限，申请 MCP 工具和申请数据视图的台都按它，缺省 `72`，1～720 小时：到期还没定的申请标成「失效：没有人处理」，申请的会话查状态时看得到，「等你拍板」里那条一起消失，过期再批回 409，还要用就重新申请；写错的台标识也是这个结局，不透露台存不存在。不合法拒绝启动）
- `WM_OUTBOUND`（对外断开·预发用·缺省 `on`；`off`=这个进程一个字节都不往外发：TCP、TLS、DNS、UDP 在发出前被拦下并计数，不许起子进程和 Worker，工作台事件投递和回执 outbox 整轮跳过（在途的保持 pending、不加 attempts、不判死），启动时的豁免面变更通知不发，库里的巡检间隔、MCP 上游、沙箱桥一律按关处理，check-all 拒绝探活；只放行本进程自己在听的回环端口。启动自检多一行「对外已断开」，`/api/health` 和 `/api/health/ready` 带 `outbound`，页面顶上有横幅。只能经环境变量打开；其它值拒绝启动。拿生产数据的副本做预发时用，见下方「预发：对外断开」）
- `WM_A2A_DIRECT_SIG`（`POST /a2a/direct` 入站签名·缺省 `accept`=签名可选：带了 OriginClaim Sig2 就验，取卡或验签这一步验不过（没登记取卡地址、取不到卡、卡上身份不对、签名对不上卡）按未签名走绑定准入——不比不带签名更宽也不更严，格式、时间戳、受众、身份不符、重放照旧 401；`require`=没签名或验不过一律 401；`off`=不验；`WM_LOGIN_GATE=enforce` 时强制 `require`；其它值拒绝启动。公钥只从调用方绑定上登记的 `notify_url` 取卡，不跟随重定向）
- `WM_A2A_DIRECT_SIG_BODY`（缺省 `accept`；`require`=只认同时签了 body 摘要的 `X-WM-Body-Sha256`/`X-WM-Body-Sig`，现有 DSH 节点只发 Sig2，打开前对端要先升级；其它值拒绝启动）
- `WM_A2A_CARD_COOLDOWN_S`（`/a2a/direct` 入站验签取卡的冷却秒数·缺省 30·只收 1～3600 的整数，否则拒绝启动；验签失败触发的重取卡按登记地址在冷却期内只发一次，对方换钥匙冷却过后生效）
- `WM_A2A_FOLLOWUP_RATE_10MIN`（席位跟进每个对端 10 分钟内存正文的条数上限·缺省 300·只收 1～100000 的整数，否则拒绝启动；超出的不存正文、只计数，结清回执照回）
- `A2A_ORIGIN_CLAIM_UNBOUND`（v1 未绑定调用方签名兼容窗：`off`=停发 `X-A2A-Caller-Sig`，缺省继续发；v1 不绑路由，未升级对端上可被剥 Sig2 重放，全舰队升级后应设 `off`）
- `WM_A2A_MEMBER_PROVENANCE`（缺省 `on`：市场名片声明 `canvasMemberProvenance`——a2a-net 0.8 起，对钉了公钥的画布成员只往声明了它的宿主转发，不声明则席位的回执到不了市场；声明即承诺：名片只列本节点自己服务、互不重复的句柄 `market/<8 hex>`，发给它们的消息只在本节点投递、查无或有歧义一律 404，句柄只由本节点密钥签发；`off`=不声明，名片与之前完全相同；其它值拒绝启动）
- `WM_A2A_PROGRESS_RECEIPTS`（缺省 `on`：市场名片声明 `progressReceipts`——宿主只给声明了它的调用方发进展回执 `progress-<task>-<n>`；市场收下后只记录、给事项页做「正在处理」提示和子项，不结清原派工、不推事项状态；`off`=不声明，宿主不发进展；其它值拒绝启动）
- `WM_A2A_TEAM_ROSTER`（缺省 `on`：市场名片声明 `teamRoster`——a2a-net next/0.8 的宿主只给声明了它的画布远端成员推团队名册 `[A2A roster]`，市场照规矩收（投递过的宿主，或已登记 active 且钉住公钥的宿主；仍须 Sig3、固定公钥及节点指纹验证）；`off` 时不声明、入站名册一律不收；其它值拒绝启动）
- `WM_A2A_DIRECTED_SEATS`（缺省 `on`：市场名片声明 `directedSeats`——宿主只认声明了它的远端成员发来的指名派工行；「安排一件事」带 `seat_id` 时派工正文第一行写指名（对端宿主没声明就退回整队派发并留痕）；`off` 时不声明，带 `seat_id` 的安排 400；其它值拒绝启动）
- `WM_PROPOSAL_ROSTER_GONE_HOURS`（缺省 `24`：关系的提议指向的团队，在节点照常报名册的情况下连续不在名册超过这么多小时，提议才失效；短暂掉出又回来的不收，节点整个停推的只走总期限；1～720 的整数，别的值拒绝启动）
- `WM_PROPOSAL_TTL_DAYS`（缺省 `14`：关系的提议（团队负责人、团队认领）超过这么多天没人处理就失效，目标不在了的也失效（部门负责人提议随部门清退一律失效）；每小时收一轮，失效的在提议人那里留 7 天；1～365 的整数，别的值拒绝启动）
- `WM_ROSTER_STALE_MINUTES`（缺省 `60`：某个节点的团队名册超过这么多分钟没更新，就在管理员的「等你拍板」里列出来；1～10080 的整数，别的值拒绝启动）
- `WM_ASSISTANT_SEAT_MARK`（缺省 `on`：#1107 首片个人助理席位标记回滚开关；设为 `off` 时 `POST /api/teams/assistant` 直接回 404、`GET /api/teams/mine` 不返回 `assistant` 标记，既有分配与在途事项不受影响；仅接受 `on` 或 `off`，别的值拒绝启动）
- `WM_ROW_IMAGE_RETENTION`（#1456 行级前像保留最近多少次写入：未设置 = `5000`（与写入记录 `bs_writes` 同一清旧口径）；`off` = 不记前像；其余须为 1～5000 的整数，否则拒绝启动。追加、按主键更新和页面改单格会把被改行的旧值记进台库的 `bs_row_images`（附加的表：开库不建，第一次记前像时才建，不升结构版本），挂在本次 `bs_writes.id` 上，写入记录清旧时前像一起清；单批前像合计超过 2 MiB 的那一次不记（写入照常）。本片只记不退：撤销接口与页面入口在后片；整份替换和按主键删行不记（它们本来就留整表快照）；[docs/data-views.md](docs/data-views.md) 第十四节）
- `WM_SESSION_MODEL_PROVIDERS`（会话页换模型时放行哪几家·缺省空：节点有哪几家就列哪几家；逗号分隔的供应方编号，写了的只列这几家，直接来要别家的回 403 `session_model_provider`，不往节点发。会话现在用的不在里面也照实写）
- `WM_LESSON_RED_WORDS`（写属主的经验时，还有哪些名字算业务系统·缺省空：逗号分隔，写部署方自己的系统叫什么。经验里、或者它凭的那几次选择里出现了这些名字，只把推荐排到前面，仍由属主本人点。付款、外发、删除、授权、登录这些字面服务端自己认，不用写）
- `WM_SESSION_SPEAKER`（会话页上「某某可以对他说话」的开关给哪一个智能体用·缺省空：没有这个开关，别的电脑上开着的窗口照旧只收属主本人亲手说的话；写 `POST /api/mcp/sessions` 登记的名字，只认一个，它要有 `session_say` 的授予，登记或授予收回了开关就跟着没有）
- `WM_RETIRE_PURGE_AFTER_MS`（#1015 退役态数据集物理清理通道的保留期·毫秒·**待属主裁定**：缺省**未设置 = 通道永远拒绝**（fail-closed，物理清理停用）；设了正整数后，退役满该时长的数据集才能经 `DELETE /api/bench-views/:bench/datasets/:name/retired` 或 MCP `dataset_purge` 清理，且要复述数据集名（`confirm_name`）并写清理理由；非正整数按未设置处理；[docs/data-views.md](docs/data-views.md) 第十四节）
- `WM_WORK_ITEM_STUCK_HOURS`（缺省 `24`：一件事项在已转交、已接单、在做、在等、卡住这几步里，最后一次变动超过这么多小时，就冒给事项交给的团队的负责人，团队没有负责人时冒给管理层，进「等你拍板」的「停太久的事项」；只按自然时间算；不算进角标，`/api/attention` 的 `counts.stuck_count` 单独数；1～720 的整数，别的值拒绝启动）
- `WM_WORK_ITEM_VERIFY_MATERIAL`（缺省 `off`，只认 `on` / `off`。打开后只为新安排的事项在后台把目标与交付要求冻结到 `WM_WORK_ITEM_VERIFY_HOME` 指的验收专用工作区，事项详情在原有读权限下返回 `item.material_id`。缺 CLI、没配工作区或库时等接入，失败有上限地重交；事项照常建立和人工验收）
- `WM_WORK_ITEM_VERIFY_HOME`（目标验收专用的 ygl 工作区，绝对路径，先在里面 `ygl-trees db init`；不能和服务端自己的 `YGL_HOME` 是同一个目录。冻结材料交到这里，判据来源也在这里核。里面有各事项的目标原文，谁能读这个目录或挂到它上面的 ygl 服务由部署方决定。以前交进别处的材料在这里重交一次）
- `WM_WORK_ITEM_VERIFY_CONFIRMERS`（能确认事项判据的人，逗号分隔的 `user:…`；缺省只认持有属主授予的人。挂候选的是事项交给的团队的负责人，不能确认自己挂的。两个入口只认按会话认出的人，管理口令、本机命令行不算；远程浏览器的写请求仍要过写总门）
- `WM_WORK_ITEM_VERIFY_AUTO_POLICY`（缺省 `off`，只认 `on` / `off`。#941 分片 3c 的自动采纳策略：打开后，机器预检出 PASS 且归档核过、事项是 P2/P3 且绑定仍是当前版 → 自动验收（经 `items.apply` 落一条 verify 事实，事项 done）；FAIL 且归档核过 → 自动打回，同一事项最多 3 次，第 4 次起转人工；P0/P1、NEEDS-MATERIAL、ERROR、未核归档、旧绑定一律只留证据不动事项。配套 `GET /api/work-items/verify-audit`（M7 元验证，只读审计三类不变量，管理层可读））
- `LAYERFS_SERVICE_URL`/`LAYERFS_SERVICE_TOKEN`（LayerFS·缺一即禁用）
- `LAYERFS_SERVICE_TOKEN_FILE`（LayerFS 令牌文件·设了就以文件为准，不回落到库里或环境变量里的令牌；内容不足 32 字节拒绝启动）
- `AI_GATEWAY_API_KEY`（`skill_search` 评估模型令牌·缺=工具报错不降级）
- `EVAL_GATEWAY_URL`（评估网关覆盖·验证器/代理用）
- `SANDBOX_BRIDGE_URL`/`SANDBOX_BRIDGE_TOKEN`（sandbox 派发）
- `PUBLISH_LOCK_MS`（发布锁窗口·测试可调）
- `SOP_READ_CAP_TTL_DAYS`（SOP run 只读能力有效期·缺省 30 天·非数字回落缺省）
- `WM_GITHUB_TOKEN`（自产台/SOP 台来源仓库读令牌·可选·私有仓库用）
- `WM_GITHUB_API`（GitHub API 基址·只给测试替身用）
- `WM_APP_FILES_MAX`（单台文件数上限·浏览器上传与 MCP 上传共用·缺省 2000）
- `WM_APP_FILES_STALE_DAYS`（台文件多少天没被下载算久未使用·只打标记不删·正整数·缺省 90）
- `A2A_EVICT_COOLDOWN_MS`（台驱逐冷却窗·缺省 24h·测试可调）
- `A2A_OUTBOX_BACKOFF_SCALE`（A2A 回执 outbox 退避倍率·测试可调）
- `WM_REGISTER_URL_ALLOWLIST`（#258 公网登记精确许可·JSON 字符串数组·缺省 `[]`=公网一律 403 `url_not_allowlisted`·坏项/通配/硬拒/私网条目拒绝启动·见 docs/r3-url-allowlist-design.md）
- `ALLOW_PUBLIC_NET`（#258 起**不再放行任何公网登记**，`1` 只在启动时告警）（网关开时 `/mcp` 启用会话令牌网关——**生产已开：所有 /mcp 调用须 `Authorization: Bearer <会话令牌>`**·会话经 `POST /api/mcp/sessions` 创建+`PUT …/grants` 授权）
- `LAYERFS_SERVICE_URL`/`LAYERFS_SERVICE_TOKEN`（LayerFS 服务面·两者任一缺失则 LayerFS 集成整个禁用=降级直写）
- `WM_SKILL_SHADOW_EVERY_MS`（技能影子副本定时补推的周期·毫秒·缺省 600000（10 分钟）·`0` 不补推·其余须 200～86400000 的整数，填错拒绝启动；第一轮在起来之后 min(周期, 2 分钟)）、`WM_SKILL_SHADOW_BATCH`（每轮最多推几个版本·缺省 20·1～500）：补推各技能当前版本里没有 commit_id、不是 skipped 的（导入器写的版本、推失败的、重建漏掉的），推完读回摘要一致才记 succeeded，见 server/src/skill-shadow.ts
- 已下线、只告警的变量（Odoo 认人和业务台中继 2026-11-17 下线）：`WM_ODOO_URL`、`WM_ODOO_ORIGINS`、`WM_ODOO_BROWSER_URL`、`WM_ODOO_LOGIN_PROXY`、`LC_ODOO_URL`；内容查看面（只能凭 Odoo 会话认人，随之下线）的 `WM_CONTENT_PORT`、`WM_CONTENT_IP`、`WM_CONTENT_MARKET_ORIGIN`、`WM_CONTENT_ODOO_ORIGIN`、`WM_CONTENT_TARGETS`。还设着时启动逐个打一行「已下线、忽略」，不拒绝启动（`server/src/retired-env.ts`）；门户对任何上游都剥掉浏览器带来的 `session_id`
- `WM_SESSION_IDLE_DAYS`（市场会话的滑动窗口，天·缺省 30·范围 1～3650·这么久没来过才掉，来过就顺延，满一天续一次·不合法拒绝启动）
- `WM_SESSION_MAX_DAYS`（市场会话的绝对上限，天·缺省 365·范围 1～3650·从登录算起怎么续也不超过它·不能小于 `WM_SESSION_IDLE_DAYS`·不合法拒绝启动）
- `WM_SESSION_TTL_MIN`（已弃用，兼容一个版本：分钟·范围 15～10080；两个新变量都没设时当绝对上限、不续期，和以前一样；和新变量一起设时被忽略；设着就打一行弃用警告；单独设时启动自检多一行 warn `market.login-session.persistence`（登录持久化未生效）·不合法拒绝启动）
- `WM_APP_DATA_READ`（台数据与附件的读守卫·缺省 `enforce`：`GET /api/apps/<台>/data`、`/files`、`/files/<id>` 要本台的台令牌、管理员（同源）或本机命令行，下载另认本台页面的查看凭证，都不满足 403；`warn`＝上线过渡用，照旧放行，只按路由和调用方类别计数留痕（日志 `source: app-data-read`；进程启动以来的累计次数在带管理口令读 `/api/health` 的 `guard_would_deny.app_data_read` 里，按路由模板 × 调用方类别，不带主体和台名、run 号），过渡完设回 `enforce`；其它值拒绝启动）
- `WM_APP_READ_GRANTS_MODE`（逐台读授权账本的对照开关·缺省 `off`：设 `shadow` 时，读守卫和三条发行入口——属主个人令牌、席位换票、附件下载票——另问一遍 `canRead` / `canIssue`，按「入口 × 现行结果 × 账本结果 × 原因」计数打日志，**不改变任何放行结果**；账本现在没有持久化来源，看到的是「按账本会被拒」的分布。别的值（含还没实现的 `enforce`）拒绝启动。开 `shadow` 按设计稿 §10.3.4 要属主或发布负责人批准并登记截止日期，单次不超过 7 天）
- `WM_SOP_RUN_WRITE`（SOP run 的写守卫·缺省 `enforce`：保存一步 `PUT /api/sop/runs/<id>`、完成 `POST …/finish` 要这个 run 的上传令牌 `X-Run-Upload-Token`（run 还在执行）、管理员（同源）或本机命令行，都不满足 403，不分登录门开没开；`warn`＝上线过渡用，照旧放行，只按路由和调用方类别计数留痕（日志 `source: sop-run-write`；进程启动以来的累计次数在带管理口令读 `/api/health` 的 `guard_would_deny.sop_run_write` 里，按路由模板 × 调用方类别，不带主体和台名、run 号），过渡完设回 `enforce`；其它值拒绝启动）
- `WM_ROLES_FILE`（组织角色的外部声明文件·绝对路径·JSON `{"roles":[…]}`·设了就以它为准，不设用仓库里的通用初始集合·平台内置角色不能被覆盖，同名、循环包含、引用不存在的动作、范围写法不对都拒绝启动）
- `WM_JUDGMENT_COMPARE`（判定的并行比对·`on` 打开·缺省 `off`·别的值拒绝启动·打开时每个请求应答结束之后算新判定、和旧守卫的结论比，不改应答，并给第一次见到的人迁移 `member`、身份来源说是管理员的再迁移 `admin`（来源记 migration；不自动迁 `management`，管理层由属主单独授，见遗留差异 L6）·CI 和出报告用的实例里开；判定切换（6d）的第 0 步起生产也打开观察，见 [docs/judgment-legacy-differences.md](docs/judgment-legacy-differences.md)）
- `WM_JUDGMENT_COMPARE_OUT`（比对打开时每比一次追加一行 JSON 的文件·绝对路径·可选·给出报告的脚本汇总）
- `WM_JUDGMENT_ENFORCE`（判定切换的开关·缺省空＝一个域都不切、行为不变·写域名列表（逗号分隔）或 `all`·要和 `WM_JUDGMENT_COMPARE=on` 一起开·写法不对、域没有登记的动作都拒绝启动·切了的域在路由处理之前由新判定说放不放行，拒绝回 403 `judgment_denied`（转提议是 `judgment_ask`），记进比对库的 `judgment_enforced`；放行的照旧交给原来的处理函数，旧守卫再判一遍做反向比对·声明了状态码不代表授权的路由、没报动作的存量路由、「暂不切」清单里的动作不受影响·回退：去掉这个域、重启）
- `WM_FEISHU_LOGIN`（`on`=打开飞书登录·缺省关）
- `WM_LOCAL_LOGIN`（站内账号的「账号密码」登录·缺省 `on`（不设就开）；`off` 关掉，登录页不再出现这个方式，`/login/local/*` 回 404；其它值拒绝启动；见「站内账号」与 [docs/local-accounts.md](docs/local-accounts.md)）
- `WM_LOCAL_SIGNUP`（站内账号的自己注册·缺省 `off`（不设就关）：没有注册入口，提交注册回 404；`approval` 打开：表单页有「注册新账号」，注册的账号要管理员核准才进得去；其它值拒绝启动；没有「注册即可用」的模式；启动日志写明当下的值）
- `WM_LOCAL_SIGNUP_PENDING_MAX`（自己注册、等核准的账号全站最多几个·缺省 `50`，1～10000 的整数，别的值拒绝启动；到了就暂停注册、回 503，管理员的「等你拍板」里提示）
- `WM_FEISHU_AUTHORIZE_URL` / `WM_FEISHU_TOKEN_URL` / `WM_FEISHU_USERINFO_URL`（飞书授权页、换令牌、取用户信息的地址·缺省取飞书开放平台文档里的·只收 https）
- `WM_FEISHU_TENANT_TOKEN_URL` / `WM_FEISHU_CONTACT_USER_URL`（对账用：取 tenant_access_token、按 union_id 查人的地址·缺省同上）
- `WM_FEISHU_VAULT_ENTRY`（飞书应用凭证在凭据库里的条目名·缺省 `feishu-login`：username 是 App ID、password 是 App Secret）
- `WM_FEISHU_TENANT_KEY`（可选·只认这个租户的人）
- `WM_FEISHU_AUTO_BIND_EMAIL`（`on`=没对到主体的人按飞书企业邮箱自动对到已有主体·缺省关·打开时必须配 `WM_FEISHU_TENANT_KEY`，否则拒绝启动）；见「主体」一节
- `WM_OIDC_LOGIN`（`on`=打开认证中心登录（OIDC 依赖方）·缺省关·打开时必须配 `WM_OIDC_ISSUER`、`WM_OIDC_CLIENT_ID`、`WM_OIDC_TENANT_KEY`，否则拒绝启动）
- `WM_OIDC_ISSUER`（认证中心的 issuer·只收 https（本机回环的 http 只给测试用）·发现文档是它去掉末尾斜杠再接 `/.well-known/openid-configuration`，文档里的 `issuer` 和 ID 令牌的 `iss` 都必须和它一字不差）
- `WM_OIDC_CLIENT_ID`（市场在认证中心登记的客户端标识）
- `WM_OIDC_VAULT_ENTRY`（可选·客户端密钥在凭据库里的条目名：username 必须等于 `WM_OIDC_CLIENT_ID`、password 是密钥，按 `client_secret_basic` 发；不配就是公开客户端，只靠 PKCE）
- `WM_OIDC_TENANT_KEY`（只认这个租户的人：声明里的 `tenant_key` 必须相等）
- `WM_OIDC_CALLBACK_ORIGIN`（可选·回调回到哪个站点，只写站点、不带路径·必须是 `MARKET_PUBLIC_URL` 或 `MARKET_ALIAS_URLS` 里的站点，否则这种登录方式不可用（503）·缺省按 `MARKET_PUBLIC_URL`）
- `WM_OIDC_LABEL`（可选·登录页按钮上的字·缺省「用认证中心登录」·最多 24 个字）
- `WM_OIDC_STATUS_URL`（可选·认证中心的人员状态复核接口，按 `principal_key` 查·只收 https（本机回环的 http 只给测试用）·配了才每天对账，复核令牌放在凭据库 `WM_OIDC_VAULT_ENTRY` 那一条的自定义字段 `status_token`，所以配它就必须配 `WM_OIDC_VAULT_ENTRY`，否则拒绝启动）
- `WM_TRUSTED_PROXIES`（可信反代·逗号分隔的 IP/CIDR·缺省不设，只认回环·这些对端写入的 `X-Real-IP`/`X-Forwarded-For` 最右项才算来源 IP，用于登录门限频与审计、账号密码登录按来源限额；不在列表里的对端直连带来的这两个头一律不认；非法项拒绝启动·只写反代在市场眼里的那一个地址，尽量不写网段：写进去的每个地址都能自报来源。容器部署时反代经 docker 网桥进来、要写网桥网关的话，发布的端口必须只让反代连得到（比如只绑在宿主机回环上）——docker 的用户态端口转发会让所有直连都显示成网关，直连者自带的 `X-Real-IP` 就会被采信，按来源的限额换个头就绕过去了·启动自检 `login.trusted-proxies`：列表里有网段（不止一个地址）时 `warn` 并列出来）
- `WM_DATA_CENTER_URL`（构建参数，不是运行时变量：镜像构建时传给 Dockerfile.market，由 web/vite.config.ts 编进前端；给了 http(s) 地址，左上角出现「工作台 / 数据中心」切换，「数据中心」跳到这个地址；不给就不显示）
- `WM_EXTENSIONS_DIR`（扩展挂载点·绝对路径·缺省不加载任何扩展·见「扩展」）
- `WM_EXTENSION_ROUTES`（扩展路由没报动作时怎么办·缺省 `warn`：照旧能跑，启动日志逐条点名并计数；`enforce`：有没报动作的扩展路由就拒绝启动，阶段六切换判定时打开；其它值拒绝启动·见「扩展」）
- `YGL_MAX_PROJECTS`（统一待办读 ygl-trees 的 active 项目数上限·缺省 200·超出部分在 `degraded_projects` 报 cap-exceeded）
- `WM_YGL_CLI`（ygl-trees 入口文件 `dist/bundle/bin.cjs` 的绝对路径·可选·不设时照旧在 node 同目录、PNPM_HOME、APPDATA/npm 下找·相对路径拒绝启动·统一待办、经验库、MCP 上游都经它找入口。市场镜像（`deploy/Dockerfile.market`）已装好 ygl-trees（版本按 `deploy/ygl-trees` 的锁文件），并把它设成 `/opt/ygl/node_modules/ygl-trees/dist/bundle/bin.cjs`；部署方要用别处的就照旧设这个变量改指）
- `WM_KNOWLEDGE_SYNC_MINUTES`（经验库从 ygl-trees 同步目录的间隔·分钟·缺省 10·`0` 不同步·不是 0～1440 的整数拒绝启动·同步等启动自检通过才开始。上线后要确认它不是 `0`，否则经验库只显示已经同步过的；也要确认挂上的库源不是空卷，否则同样不会同步）
- `YGL_HOME`（ygl-trees 工作区目录·绝对路径·可选·经验库（`library list` 四类：claim 依据、note 经验、skill 方法、check 检查）和统一待办从这里读；不设或目录不在时，经验库显示「未接入」、统一待办不读 ygl。市场镜像里缺省 `/var/lib/ygl`（挂载点；镜像不带工作区）：部署方把正式工作区挂到这里（卷来源在 `deploy/docker-compose.yml` 的 market 服务里改），目录里要有 `ygl-trees.db`、要可写。启动时有一行 `[knowledge] 经验库接入：…` 报入口、库源（有没有库文件、能不能写）和同步周期，缺哪样 warn 点名。MCP 上游的 `ygl_home` 不能和它是同一个目录）
- `YGL_PROJECT`（ygl-trees 上游子进程的项目上下文·可选·仅当某项 MCP 上游配了 `ygl_project` 时由市场设成子进程的环境变量，值是上游配置里的项目名；不设或上游没配时，子进程不带这个变量）。ygl-trees 的项目解析顺序是**显式参数 > `YGL_PROJECT` > 会话键 > 全局键**：钉住之后，同一前缀下某个来客 `project use` 改的会话当前项目不会再影响别的来客；单次调用显式带的项目参数照样优先（那是这次调用自己的，不是共享状态）。格式按实现校验：去首尾空白后非空、≤100 字、不含控制字符（中文与 `--` 照常允许）。
- `WM_KNOWLEDGE_WRITE_RETRY_SECONDS`（「记成经验」写 ygl-trees 没写上时的重试间隔·秒·缺省 60·按次数翻倍、封顶 6 小时·`0` 不自动重试·不是 0～3600 的整数拒绝启动）
- `YGL_TOTAL_BUDGET_MS`（ygl-trees 源总预算·缺省 8000·超预算未读的报 budget-exhausted；两项非整数或越界都回落缺省）。
- `WM_PORTAL_OBSERVE`（显式1才记录被动聚合，管理员读`/api/content/observation`；coverageVerified仍false），见[装配说明（已归档）](docs/archive/content-foundations-integration-296.md)。设置键：`run_upload_require_token`（`1`=SOP run 文件上传要令牌·缺省关=旧直传语义）。。凭据库：`WM_VAULT_PATH`（库文件·缺省 `DATA_DIR/vault/default.json`；指向 `$DSH_HOME/vault/default.json` 即与 DSH 插件共用——插件开着时同时写会丢更新）
- `DSH_VAULT_PASSWORD_FILE`（主密码文件·**设了就以文件为准**：管理员访问凭据库时按需自动解锁、不闲置上锁、页面不再要主密码；每次开库现读、只去掉末尾一个换行；读不到或为空回 503，不回落到环境变量·文件建议 0600、只挂给 market 容器）
- `DSH_VAULT_PASSWORD`（主密码·同上效果、与插件同名，但会出现在 `docker inspect`，生产优先用文件；两者都不设则在页面输入，只存进程内存）——**服务端持有主密码时凭据库只在凭据库专用域名 `WM_VAULT_HOST`（或控制面）开放，主域名一律 403 `vault_control_only`**：主域名跑着 `/go/` 外站与 SOP 正文，同源脚本可借管理员的登录会话静默读走全库；专用域名是另一个源，那些脚本改不了 Host、也读不到跨源响应。`WM_VAULT_HOST`（凭据库专用域名·只填主机名，如 `vault.example.com`·按请求 Host 精确比较、不分大小写、不看端口·带协议/端口/路径拒绝启动·管理员在主域名打开凭据库页时照它给一个「去凭据库」的按钮，没配就写明为什么看不到）上与控制面同一道围栏：`/go`、`/sop`、`/apps`、`/mcp`、`/openapi.json`、`/api/mcp-rest/`、`/a2a/` 一律 404，禁止被嵌；反代须原样转发 Host（nginx `proxy_set_header Host $host`）；登录会话按域名分开，在专用域名上要用口令或在该域名 `/login` 登录。代价是「专用域名上的管理员身份 = 能读全部凭据」，服务器被攻破时库也随之暴露。`WM_VAULT_SERVER_PASSWORD_ON_MAIN`（只接受 `accept-same-origin-risk` 或不设，其它值拒绝启动）：设了就让服务端持有主密码时凭据库**在主域名也开放**，不需要专用域名或控制面。**残余风险（属主接受后才设）：管理员登着的时候，经 `/go/` 代理的外站页面或带脚本的 SOP 正文，能不声不响地读走全部凭据明文，不需要主密码，也不受闲置上锁的限制**；不设时保持只在专用域名/控制面开放
- `WM_VAULT_IDLE_MIN`（页面解锁后闲置自动上锁分钟数·缺省 15·`0` 不自动锁）。设置键：`run_upload_require_token`（`1`=SOP run 文件上传要令牌·缺省关=旧直传语义）。

## 启动安全自检（#326）

市场/控制面监听后先运行固定匿名回环自检，完成前 HTTP 和 WebSocket 业务入口均关闭；`GET /api/health` 返回 503，`self_probe.passed=false/at=null`。完整的行以 `server/src/startup-security-self-probe.ts` 里的表为准（事项、驾驶舱、经验库、团队改派、工作台变量、数据视图等远程匿名拒绝行都在那里，每行带注释），下面只摘几行。固定行里：
- 一行管主体管理面：远程匿名 GET `/api/principals` 必须被拒（登录门关着 403，开着由登录门先拦 401）；
- 一行管登录回调：远程匿名拿编出来的 state 打 `/login/feishu/callback` 必须 400（不跳转、不发会话）；
- 一行管失效通知：远程匿名、不带签名向 `/login/feishu/events` 发事件必须 401；
- 一行进程内检查 `market.portal.sso-state-cookie`：使用门户实际的 SSO state cookie 选项，核 HttpOnly、SameSite=Lax、仅当前台路径、无 Domain 和 HTTPS 必须 Secure；不访问账号或上游，失败拒绝启动；
- 一行管授予管理面：远程匿名 GET `/api/grants` 必须 401（L19 起授予的读对登录的人放开，没登录就是 401，登录门开不开都一样）；
- 一行管台数据的读：远程匿名不带台令牌 GET `/api/apps/<台>/data` 必须被拒（登录门关着 403，开着由登录门先拦 401；`WM_APP_DATA_READ=warn` 时这一行不跑）；
- 一行管写 run：远程匿名不带 run 的写凭据 PUT `/api/sop/runs/<编出来的号>` 必须被拒（登录门关着 403，开着由登录门先拦 401；`WM_SOP_RUN_WRITE=warn` 时这一行不跑）；
- 另有一行进程内的自检管设置的出口（`settings.no-secret-values`，不发请求）：启动时拿真实的设置跑一遍两级出口，凭据类的值漏进任何一级就拒绝启动（只记键名）；
- `WM_OUTBOUND=off` 时另加一行「对外已断开」：真的去连一个不可路由的地址（192.0.2.1），确认在连之前就被闸拦下；闸没装上就拒绝启动；
- 一行管导出真值：远程匿名带 `reveal=1` 导出必须被拒（登录门关着 403，开着由登录门先拦 401）。`WM_LOGIN_GATE=enforce` 时另加五行：远程匿名 GET `/`、`/apps/<台>/` 必须 302 到登录页、`/api/apps` 必须 401（浏览器写那一行改为期望登录门的 401），外加远程无签名 `POST /a2a/direct` 必须 401，远程匿名 GET `/oa-apps.json.map` 必须 401（OA 切换器那六条放行没越界）。强制行通过后才开放业务并启动后台巡检，health 可回读逐行结果。任一强制行失败或超时只关闭本进程监听并非零退出，不杀宿主或父进程；

测试环境（`NODE_ENV=test`）里自检等得久一点：单条请求 8 秒（生产 1.5 秒）、等监听 60 秒（生产 10 秒）。判定一条不变，应答不对照样拒绝启动；这只是为了 CI 机器忙时不因「超时」「面没在听」误拒。测试起隔离实例时，用 `scripts/lib/self-probe-env.mjs` 分清环境问题和真失败：环境问题有限次重试，用完了在报错里写明「环境问题」；真失败立刻报。

只有 `NODE_ENV=development/test` 的显式 `MCP_GATEWAY=off` 才把两条 MCP 行变成 warning，生产/未设/空/未知模式配 off 两行均 fail 并拒绝启动；控制面关闭则对应行 skip，不能视为完整认证验证。

自检只使用固定 127.0.0.1、实际监听端口和固定路径，不发送 Cookie、Bearer 或管理员口令。拒绝写探针使用空的非法 name/url，并以无 Origin 的 400 校验对照证明不落业务库；自检审计只标 `source=self-probe` 的状态/行名，不存请求或响应正文，也不计入采纳流量。**后续安全修复必须往自检表增加对应行及正反测试**，不能仅凭配置值宣称生效。详见 [启动自检契约](docs/startup-security-self-probe.md)。本功能不替代 #309/#324 等各自的授权修复或现网上线验收。


## 上线前确认

- 至少一个主体持有管理层授予（管理口令读 `GET /api/health`，`work_items.management_grant_holders` 不是 0）。团队没有负责人时，只有他们能代办放行等过目的事项；一个都没有时，那些事项没人放得了（存量差异清单 L21）。
- Odoo 下线预检（只读，第五次上线的准入）：`node scripts/ops/odoo-offboard-preflight.mjs --db <库文件>`（`--json` 给机器读）。只报人数，按「Odoo 下线后这个人还进不进得来」算（能用站内账号登录 = 人启用、绑着站内身份、站内账号还在，三项共用）：只靠 Odoo 登录的人；落在站内账号上的完整管理员（`owner`、范围 `*`、生效中）；只靠 Odoo 才用得上的待办读权（项目读权、运行读权）；作者仍是 `odoo:<登录名>`、对不回启用的人的工作台常量，以及属主待办看板的配置能不能对回（只数主库，`WM_VARS_STORE=bench` 时要另查）。没有这样的完整管理员、有这样的读权、有只靠 Odoo 的人、有对不回的常量，都算红（退出码 1），红了不上线；属主确认那些人不再需要登录的，带 `--accept-odoo-only=<人数>`（给了就必须和实际人数严格相等，实际 0 人时给别的数也红；写法不对、重复给是用法错误）。测试：`scripts/odoo-offboard-preflight-test.mjs`。

## 升级冒烟

每次上线前跑一遍 `node scripts/upgrade-smoke.mjs`，看「线上那个版本的库，换成这份代码启动」会发生什么。CI 里是单独的一个 job（`upgrade-smoke`）。

- **基线**：缺省是发布分支 `origin/release/prod-hotfix-1`（本地没有就先 fetch）；要换就带 `--base <标签、分支或提交>`（完整提交号本地没有时按提交号去取）。CI 跑两条：发布分支（第一次上线的起点）和 `fa89254f`（第二次上线的起点）。基线的代码解到 `tmp/` 下的临时目录，依赖和本检出相同就共用，不同就在那里另装。
- **数据**：先用基线的代码起一个空实例、经它自己的接口建凭据库，再用它自己的库模块灌一份合成数据（工作台、驾驶舱、自产台和它们的文件、台数据、技能、SOP 录入、任务、各种投递状态的工作台事件、变更申请、MCP 会话、工作台变量）。只写基线库里有的列，换个基线一般不用改灌数据的部分。
- **查什么**：本检出的代码在这份库上启动两次——能起来、启动自检全过；原有工作台、事件读得出来，凭据库照原主密码解得开；表结构只加不改（不删表、不删列、不改列定义；基线的索引、触发器、视图都还在、定义逐字相同），原有各表行数不变少，原有的行逐行逐列没被改（基线自己每次启动都会改的列先量出来、不算，输出里列出是哪几列；唯一写死的例外是回填版本确实升了时，回填进度表 `work_item_backfill` 的 version、phase、cursor 跟着变，版本没升时这三列变了、别的表的同名列变了照样算改了，`--selftest` 自检这个口径）；回填只给可派发且来源已验证的事件新建事项，只通知或未验证事件保留原事件/日志，已有事项原样保留；第二次启动表结构逐字节相同、各表行数相同、事项数不变。然后基线的代码在升级后的库上启动：自检全过，能读，能写（新建工作台、提交台数据、开录入），凭据库解得开。最后本检出再启动一次：自检全过，回滚期间新增事件按同一投影规则处理，旧代码已经建出的事项保留。事项回填若改成后台跑，脚本会等 /api/health 报完成再看库。
- **隔离**：实例只听 127.0.0.1 的空闲端口；主目录、临时目录和几个工具的配置目录都指到临时目录；环境变量只给命令搜索路径、端口、数据目录和一个合成的管理员口令，不读本机配置、不连任何外部系统。跑完删掉临时目录（`--keep` 保留，排查用）。
- **换代码**：`--head <目录>` 把「要验的代码」换成另一个目录（那个目录要装好依赖），比如拿一份故意改坏的拷贝看它是不是真的会红。
- 每条检查都无条件执行：前提不成立（比如基线上凭据库没建成）就记一条不过，不会悄悄跳过；末尾再核对一遍检查条数。判据只看库里的数和接口的应答，不看日志的写法。
- 退出码：0 全过；1 有检查不过；2 准备阶段出错（取不到基线、装不上依赖、灌不进数据）。

它不覆盖：真实数据的量和形状（大库的回填耗时要另外量）、部署方的扩展目录、登录提供方（飞书等）和生产环境变量。

## 预发：对外断开

拿生产数据的副本起一个预发实例时，副本里的台地址、通知绑定、投递目标、对端都是生产的真实地址。不断开，它会拿着生产的数据去给真实的对端发消息。设 `WM_OUTBOUND=off` 启动：

- 闸在最底下（`server/src/outbound-gate.ts`，入口文件第一个引入）：TCP / TLS 在 `net.Socket.connect` 这一层拦（fetch、http、http2、反代、Redis 客户端都经过它），DNS 拦 `dns.lookup` 和各种 resolve，UDP 拦 `dgram` 的 send / connect，子进程和 Worker 一律不许起。只放行本进程自己在听的回环端口（启动自检要连自己）。
- 拦不到的：本进程以外的东西（宿主机上别的进程）、原生扩展自己开的套接字、直接调内部绑定（本仓都没有）。所以部署侧仍建议把预发容器放在没有出口路由的内部网络里，作为第二道。
- 会定时往外发的 worker（工作台事件投递、回执 outbox）在关着时整轮跳过：不发、不加 attempts、不判死，在途的保持 pending，开关打开以后原样接着投。启动时的豁免面变更通知不发。库里随副本带来的巡检间隔、MCP 上游、沙箱桥一律按关处理；check-all 返回 503。
- 看得见：启动自检多一行「对外已断开」；`/api/health`、`/api/health/ready` 带 `outbound: { mode: 'off' }`（带管理口令时再给各类被拦的次数和最近 20 个目标）；页面每一页顶上有红色横幅。
- 验证：`node scripts/outbound-off-test.mjs`（CI 里跑）。一个只记账的假网络，库里和环境里所有对外地址都指向它，各触发点走一遍，断言它收到 0 个连接；对照组不开开关重跑，必须收到连接。
- 副本里带着生产的签名密钥（`a2a-key.pem`、`.wm-submitter-ticket.key`）和有效会话：预发实例的地址不要对外开放，预发结束后连数据目录一起删掉。

## 功能

| 功能 | 说明 |
| --- | --- |
| 工作台 CRUD | 名称/URL/类型/图标/分类/标签/排序/Markdown 描述；一键复制为副本（全字段预填）快速创建变体；删除只解除注册、不影响外部服务——但卡片有台库时会连带删掉台库（数据集、视图、常量变量），台库里有数据要管理层并确认、删前备份 30 天（见 docs/data-views.md 第十三节） |
| 绑定统一（联合评审①·S5 同批） | 一张 `bindings` 表=台×agent 关系：direction(admits=入站准入[可直投/上卡]/notify=出站推送[提交回执]/both=显式双授)——**授权独立**：授推送不隐含授派单；POST 缺 direction 即 400（无默认）；旧双面 `/api/(sops|apps)/:slug/bindings` 已 410+Location 过渡指向 `/api/bindings`；消费点四处（直投准入/上卡/提交推送/P3 回执）按方向过滤；旧两表保留一版作回滚锚。双形态分工：SOP 台=多步流程（run 生命周期·mode 分层）；自产台=表单+看板（哑存储+推送）——kind 差异在 run 语义，不在绑定治理 |
| 发布门禁·预览·元数据（S1/S2/S6） | 发布三闸：空 content 拒（v16 事故锚）/对前版体积骤降>50% 拒（`force:true` 显式越门=合法瘦身通道）/HTML div 开闭配对失衡拒；`?version=N` 历史版本预览槽（`X-App-Version` 头明示所服务版本）；republish 缺省元数据继承现值（title/description/created_by/code），`enabled=false` 仅下架市场列表——API/数据面不受影响（如需彻底下线走台 deprecate） |
| 类型系统 | 每类型定义探测语义（方法/路径/期望状态码，留空=任意响应即在线）+ 默认端口；内置 9 种（web/openai-api/ollama/gradio/streamlit/jupyter/mcp-sse/docs/market-app），可自定义 |
| 健康检测 | 单测/全部检测（并发限流、超时控制）、后台定时巡检（间隔可配，0=关闭） |
| 技能页 | `/market/skill/<标识>`：名字、说明、正文、历次版本。正文缺省是 `SKILL.md`，有几份文件时能换着看，看的是哪份写在地址里（`?file=references/rest.md`），可以直接发给别人；正文里的图片和 HTML 不取、不执行。「MCP 网关」页建会话时，把讲 REST 接口的那一页和令牌一起给 |
| 市场里找数据视图 | `/market` 的搜索框也按名字找各台里的数据视图，排在卡片上面，点了直接打开那一份；只列自己打得开的台里的（`GET /api/bench-views?include=views`） |
| 数据视图的长表 | 多于 31 行的先画 20 行，在页码旁边换成 50、100、200。换过的记在本机浏览器里（`wm.rows`：哪个台、哪份视图、第几块、几行），退出登录清掉，服务端不存 |
| 全景首页 | `/`：标题下面一行是问候和一句总结。市场属主看到的是一张单子「要你动手」：在等他的会话、智能体请他办的事（`session_draft_put` 写了 `title` 的）、节点上等他点「允许」的配对、等他拍板的，都在这一张里，一件一条：一个会话挂着几件就是几条，名字前面写它此刻在不在干活；有期限的在前，其余新来的在前，先摆八件，还有几件写明、点一下看全；总结句、单子标题、侧栏角标是同一个数。能当场办的当场办：点了回答先从单子上拿走，留五秒撤回，再当他本人的话发进那个会话；办不了的带到那一处。会话收尾时问他的，写明了「回『…』就办」的给那几个回答，只写了自己建议哪样的给「按你推荐的做」；要他亲手办的（到哪台点什么、登录、重启，写明「归你」的）给「我弄好了」，办完点它，会话收到就去核；一张单子列了几件（编着号的、带横杠的）、每件各有建议的，一件一个按钮，有一件说不清怎么回的、件数和题头写的对不上的就都不给；列着的几件里，会话另外记着、单子上已经有自己一张的那几件不再列一遍；说得长的先点「看它说的全文」才有按钮，几件各有回答的先选上、再一次「发出」。发出去的话前面带着答的是哪一件。它还问了别的、没写怎么回的，只给「去回话」。问了就在，答了才撤：它后来到点办了别的、别的会话又叫它做了别的，没答的那件都还留着，写着它那时怎么说的；一个会话最多摆三件，更早的写明还有几件。单子上只摆今天的和写着期限的：昨天以前问他的（半天以内的都算今天的）、没写期限的收成最下面一行「早先没答的 N 件」，不算进件数，点开才列、在原处就能答，旁边的「都不用管了」一下全收起来，八秒内能撤回；不答它就停在那里动不了的，一直摆着。别的会话替他答了的，挪到下面「别的会话替你答了」，写明是谁、怎么答的、答的是哪一件，他点「知道了」或者进去看过才收。下面是说完了他还没看的会话，最多五个，一行一个，点了直接到那个会话。哪些上单子、怎么排在 `web/src/todo-view.ts`，会话怎么分和会话页是同一份（`web/src/use-sessions.ts`、`web/src/sessions-view.ts`），在这里列出来不算看过；有机器没读到，写明是哪台，不说「没有」。别的人没有这一块，也不去问节点，看到的是「等你拍板」：最急的三件当场能办，下面是最近用过的三个台。都没有：最近用过的那个台排在最前，带主按钮「接着用」，下面再列六个；一个台都没开过的，给「去工作台市场，选一个台」。最近用过的只记在本机浏览器里，按登录的人分。原来的总览 `/overview`（统计卡、数据卡、可拖拽卡片墙）已在 2026-11-12 #646 删除；按状态筛工作台用管理页的深链 `/market/manage?status=up\|down\|unknown` |
| 使用页 | `/use/:id` 全屏内嵌（经 `/go/:id/` 统一门户同源代理，禁嵌站也能嵌）+ 顶部状态条 + 新窗口逃生 |
| 任务驾驶舱 | `/cockpit` 把常用 2-4 个工作台拼成一屏分屏视图（iframe 面板可拖拽/缩放/刷新/单独移除），布局存服务端自动保存；按场景建多个驾驶舱一键切换——从「收藏夹」到「驾驶舱」 |
| 统一门户 | `/go/<id>/` 反向代理全部工作台到 9800 同域：一个端口号直达所有台、同源消灭 CORS、自动剥除上游 `X-Frame-Options`/`CSP` 禁嵌头（实测 DENY 站点经代理可嵌）；支持 WebSocket 升级（Jupyter/MCP）与 3xx Location 前缀改写——从「登记簿」到「统一入口」 |
| 凭据注入 | 工作台可配置 Bearer/Basic 凭据，经 `/go/` 门户访问时代理自动注入 `Authorization` 头：token 不必再明文拼进 url（token-in-url 会泄漏进上游访问日志/Referer）；url 自带一次性 token query 而请求未带时自动补全，已持认证 cookie 则不补（防重签死循环）；凭据值在详情抽屉脱敏展示 |
| 待属主看板（已退役，#1094） | `/owner-pending` 不再是页面，旧链接跳回全景的「等你拍板」；「关注」里也没有这个来源了。它的信任根是已下线的 Odoo 登录，待答复的事已汇进「等你拍板」。线上那张看板卡片已停用，保全与撤回步骤见 [docs/archive/owner-pending-board.md](docs/archive/owner-pending-board.md) |
| 凭据库（融合 dsh-vault） | `/vault`（**要管理员**：口令或站内管理员）：加密保存账号/邮箱/手机/密码/TOTP/SSH/API Key/Secret/OAuth 令牌/银行卡——存储层原样复用 [dsh-vault](https://github.com/Ox0400/dsh-vault) v1.10.75（scrypt + AES-256-GCM，磁盘无明文，文件格式与写锁协议与 DSH 插件一致）；缺省库文件在 `DATA_DIR/vault/default.json`。`WM_VAULT_PATH` 可指向 DSH 插件那份 `$DSH_HOME/vault/default.json` 共用，但**上游插件进程常驻一份内存库、写盘前不重读文件，DSH 会话开着时两边同时写会互相覆盖（丢更新）**，页面会显著提示——只在一边写；检索/列表/回收站/安全体检只给无密摘要（自定义字段只给键名），完整密钥只在单条详情显式读取并记审计；动态验证码倒计时、强密码/口令短语生成与强度评估、弱密码/复用/未开 2FA/http 站点/到期轮换体检、软删→回收站→永久删除两步；**新建库主密码门槛**：至少 12 个字符、不能全是数字、不能命中常见口令表（SecLists 前 1 万条 + 变形）、强度不能为「弱」，不过就拒且不落盘（阈值在 `server/src/vault-policy/policy.ts`）；已有库照常解锁，主密码低于标准只提示建议更换；**读写都要管理员口令**，业务面一律 403；主密码只在进程内存，闲置由定时器主动上锁（取验证码不算活动）；解锁/上锁/重开串行，连错 5 次冷却 30s；外部改动自动重开、不删别的进程持有的写锁（写锁被占回 503） |
| 台生成器 | **来源只认 GitHub 仓库 main 分支**（属主 2026-11-02 收敛：非挂载类工作台即自产台与 SOP 台，见下「来源：GitHub main」）：把台的文件合进仓库 main，调 `POST /api/apps/<slug>/sync` 或 MCP `app_sync`，市场拉 main 头静态托管在 `/apps/<slug>/`，**发布即自动入册**（类型 market-app、探测短路=服务活着即在线），门户/驾驶舱/市场全链立即可用；**全版本快照**——同 slug 重发 = 新版本，`activate` 一键回滚任意历史版本——从「台的管理者」到「台的生产者」 |
| SOP 台 | 台生成器的 `kind:'sop'` 分流：`sop.yaml`（标题/编号/步骤，步骤 body 内嵌 HTML）发布为 SOP 台，`/sop/:slug/` 服务端渲染零构建执行页（步骤卡 + data-field 自动收集 + 800ms 防抖保存 + localStorage 缓冲 + 刷新恢复 run）；**状态机 draft→published→deprecated**（changelog 必填，draft 不入册防半成品上架）；执行数据**分层持久化**——状态层 Redis（HSET 热态 + 活跃索引，写路径 ~ms 级；不可达自动降级直写 SQLite；#442：没有进程内缓冲时，读热态出错一律 503 稍后重试，Redis 未连上时完成与升级也 503、等恢复，免得丢掉只在 Redis 里的已确认填写；#448：run 有只在 Redis、尚未落盘的已确认写入时 `sop_runs.hot_pending=1`，Redis 未连上期间该 run 的保存与备注也 503，任何一次落盘后自动清零。**人工处置**：Redis 里那份数据已确认永久丢失（被清空或换了实例）且等不到恢复时，运维确认后对该 run 执行 `UPDATE sop_runs SET hot_pending = 0 WHERE id = <run id>`——等于接受丢失那笔写入，之后按降级直写 SQLite）+ 持久层 SQLite（sop_runs 表为真源：开 run 钉版本、真实30s定时checkpoint（停写也落盘）、同run串行保存/finish，全量沉淀；Redis 条目 1h 平滑淘汰） |
| MCP 生产通道 | `/mcp` StreamableHTTP（POST 无服务端会话状态；GET 只给已登录会话挂一条工具表变更通知流；零依赖手写 JSON-RPC 2.0）：AI 会话/任意 MCP 客户端直连市场，**本地工具**（清单见 `surfaces/mcp-tools.json`；+ 上游聚合；其中数据视图的 `dataset_*`/`view_*`/`report_*` 等工具都限定到台，见 [docs/data-views.md](docs/data-views.md)）——**免授权**的七个（任何已认证会话都能调，`tools/list` 始终列出；匿名、无效令牌、已吊销照样 401）：权限自助 2、`result_read`（分段读本会话的大结果，读时按原工具再判一次授权）、`invoke`（调用领域能力，决定类只提交待人确认的提案）和读技能 3（`skills_list`、`skill_search`、`skill_read`，技能里没有业务数据，新来的席位不用等人批就能自学）。权限自助：`access_info`（会话名、已授权工具、完整工具目录——本地 + 上游，每项带 `category`=read/write/admin、`granted` 和参数表 `input_schema`，没批的工具也看得到参数名——以及本会话提过的申请与状态；申请编号带类别前缀：通用申请 `mcp-N`、台的申请 `bench-N`，时刻统一成 ISO；带 `{ref}` 只回这一条，别的会话的和不存在的同一句；缺工具时先调它）/ `access_request`（`{tools, reason}` 申请授权：工具须在目录里、reason 必填 ≤500 字、同组待批去重、每会话每小时 ≤10 条；管理员在「MCP 网关」页「权限申请」批准 = 并入现有 grants，立即生效、同事务记审计；会话不能自己批，已吊销会话不能批；应答的 `next` 写清批了之后怎么知道：调 `access_info {ref}` 看状态）；**授权限定到单个台**（#452）：grants 与申请都可写 `工具@台id`（目前 `workbench_vars_get` / `workbench_vars_set` / `workbench_check`（按台时禁 `all:true`） / `workbench_update` / `workbench_unregister` / `use_url` 按 `id` 参数核台；`app_data_list` / `app_files_list` / `app_data_submit` / `app_files_upload` 按严格规范 `slug` 找这个自产台的市场卡片 `/apps/<slug>/` 核台；`app_sync` / `change_request_create`（按台时仅允许 `kind:"app"`，拒绝 `kind:"skill"`）按严格规范 `slug` 找自产台 `/apps/<slug>/` 或 SOP 台 `/sop/<slug>/` 卡片核台；`sop_publish` / `sop_run_start` / `sop_run_list`（按台时必传规范 `slug`）按严格规范 `slug` 找 SOP 台 `/sop/<slug>/` 卡片核台；`sop_run_step_save` / `sop_run_get` / `sop_run_sandbox` / `sop_run_finish` 按严格正整数 `run_id` 反查所属 SOP 台 `/sop/<slug>/` 卡片核台；`app_files_upload@台` 同时覆盖 MCP base64、上传票签发与 `PUT /api/mcp-rest/uploads/:ticket` 核销、REST 原始字节与 multipart 上传，且台外在读流/落盘前即拒；`sop_run_get@台` 同时覆盖 MCP、REST `/api/mcp-rest/sop/runs/:id` 与附件 `/files(/:fileId)` 且不放松 `#309` run 级读授权；没登记卡片的台只有全局授权能用；申请里自产台、SOP 台也可以写 `工具@台的标识`，服务端换成台号再记，换不到和台号不存在同一句），只对该台生效——调用前核对目标台，按台授权只放开工具层的台范围，数据契约、幂等、删除中拒写等工具自己的规则照旧，台外与未授权同应答（MCP `-32601`、REST 403）并记审计 `not granted: workbench scope`；不带 `@` 的仍是全局授权；台不存在或工具不支持按台时 400，已持有的台被删除后下次保存从 grants 剔除（`dropped` 列明），申请批准前台被删则整单 409；这依赖台 id 自增不复用——**从备份恢复库或 `sqlite_sequence` 被重置时，先清理各会话 grants 里的 `工具@台`**；`access_info` 目录项带 `granted_workbenches`（限定到的台）与 `scopable`；生产 6：`workbench_list`（找台）/`workbench_summary`（总览）/`workbench_check`（探测）/`use_url`（取 `/go/<id>/` 门户入口）/`app_sync`（**从 GitHub main 重拉已登记来源的自产台与 SOP 台**；`app_publish` 与草稿三工具已随来源收敛移除）/`sop_publish`（SOP 上架·`app_activate` 已移出 MCP·回滚走变更申请）；变更申请 2：`change_request_create` / `change_requests`（回滚/删除统一评审门·REST approve 需 managed 口令+reviewed_by）；执行数据 6：`sop_run_start` / `sop_run_step_save`（直接更新持久化执行数据，与 Runner/REST 同链）/ `sop_run_get` / `sop_run_list`（`limit` 缺省 50·最大 200 + `offset` 翻页）/ `sop_run_finish` / `sop_run_sandbox`（VM sandbox 派发·LayerFS commit 交付）；技能 8：读正文 = `skill_read`（**免授权**：缺省读当前版本的 `SKILL.md`，`path` 读这一版里别的文件；只认快照里列得出的普通文件，路径穿越、绝对路径、快照外的符号链接和没有这个文件同一句；二进制和超过 256KB 的只给大小和摘要）；技能名可以写短名字（去掉来源前缀，技能正文里一般这样写）：`skill_read`、`skill_download` 按短名字找，正好一个就用它，几个来源都有同名的报错并列出完整名字；`skills_list`、`skill_search` 每项带 `slug`（完整名字）和 `short_name`，`skills_list` 每项还带一句 `description`（SKILL.md frontmatter 里的）。上传/发版/更新 = `skill_file_put`（**一次一个文件**，不收压缩包；文本原文、二进制 `encoding:"base64"`；单文件 ≤10MB；内容寻址暂存 24h；推荐带 `sha256`：不符拒收、不暂存，应答带 `integrity` 与 `next`，不需要取回核对）→ `skill_publish`（`files` 只列 `{path, sha256}` 引用暂存，一次成版：slug 不存在建技能发 v1，已存在发 N+1；缺文件点名 400；同技能同内容 409；审计人记调用会话；这两个是 admin 类需授权）；获取 = `skill_download`（签发 10 分钟下载票据 `GET /api/skills/dl/<票号>`，URL 不带会话令牌，单票至多下载 5 次，库里只存票号的 sha256，响应带 `Referrer-Policy: no-referrer`；同一版本的包逐字节可重现，应答带 `package_sha256`、`verify_script_sha256`、`tree_digest`，`install_command` 把三者写进命令：先核对整包哈希再解压，核对脚本哈希再执行，脚本再核对清单指纹，任何一步不符都停且不动已装版本；包里有符号链接、硬链接、设备文件，或清单里有绝对路径、`..` 段、目录名与包不一致，整包拒绝；`.tar.gz` 顶层目录为 slug 的 `:` 换成 `.`，内含清单 `.wm-skill.json` 与市场固定模板的校验脚本 `.wm-skill-verify.mjs`：`--install` 先校验包，再把 `~/.workbench-market/skills/<目录>` 旧版本移进 `.backups/`（每技能至多 3 个）后整体换上；不带参数运行列出本地被改的文件）。**迁移**：`skill_manifest`、`skill_file_get` 只在 #460 开发过程中出现过、未随任何版本发布，获取技能一律用 `skill_download`；`skill_publish` 不收内联 content，文件先逐个经 `skill_file_put` 上传/ `skills_list`（`active_version`＝市场当前版本即回滚指针；`current_version`＝本机钉装记录里的版本，两者不是一回事） / `skill_versions`（版本链·`active` 标市场当前版本） / `skill_install_plan`（钉装计划+expected digest·缺省取 `active_version`）——技能回滚（`POST /api/skills/:slug/activate` 或变更申请批准）只把 `active_version` 指针移到已有版本、不新增版本，不带版本号的取装/导出/下载/安装计划随之取它，发布新版恢复跟随最新；发布先写临时目录再整体改名，撞上库里没有的同名版本目录（旧回滚失败留下的）先挪进 `skill-snapshots/<slug>/.orphans/` 并打日志 / `skill_search`（**语义搜**：需求→jev 评估模型打分·P(true)>0.7 严格·≤3 降序·不可用报错不降级；技能库是空的时不调模型，直说还没有导入技能，和「有技能但没有够格的」分开说；实例上没配评估模型（没有 `AI_GATEWAY_API_KEY`）时退回关键词匹配——按标题、短名字、描述里出现的词，连写的中文按两字一组，应答带 `match: "keyword"`、每项带 `keyword_hits` 不带 `confidence`；配了模型但调不通照旧报错不降级）；注册 CRUD 3：`workbench_register`（agent 自主登记外部台）/ `workbench_update` / `workbench_unregister`（凭据字段一律拒绝，人工配置）；台数据 4：`app_data_list`（读自产台表单提交数据）/ `app_data_submit`（写一条表单数据：与 `POST /api/apps/:slug/data` 同一写入核心——1MB 上限、台的数据契约校验，违约返回 400 与逐条 `violations`；可带 `idempotency_key` 重试不重复写）/ `app_files_list`（读文件提交列表，含下载 url）/ `app_files_upload`（base64 上传附件）——**只走 MCP 的 agent 也能登记台数据、上传附件**；**上传票（先申请、再直传）**：`skill_file_put` 不带 `content`、`app_files_upload` 不带 `content_base64`，只给 `size` 与 `sha256`（必带，台文件另带 `slug`、`name`），返回 `upload_url` 与现成的 curl 命令——有 shell 的 agent 把原始字节 `PUT /api/mcp-rest/uploads/<票>`，字节不经模型、不进 JSON-RPC；票本身就是凭据（不用会话令牌），只能用一次（失败也作废）、10 分钟过期、每会话同时至多 20 张，只在内存里（重启即作废）；发票照旧要那个工具的授权，用票时再核发票的会话没吊销、授权还在（否则 403）；字节数必须正好是 `size`（超出就停，413）、sha256 必须对上（400），不对什么都不留；应答和原工具一样，技能文件随后照常在 `skill_publish` 里按 sha256 引用。超过几十 KB 的文件别再放进 base64（要由模型逐字抄写，长了会抄错、占上下文）；工作台变量 2：`workbench_vars_get` / `workbench_vars_set`（#336：按 workbench id 隔离的看板变量与常量，revision 乐观锁；常量由作者本人带 `override` 与 `reason` 修订，见下「工作台变量与常量」）；设计标准 1：`design_standard`（只读取 `DESIGN.md` token 与 `PATTERNS.md` 页面模式·`part`=tokens/guide/patterns/all·`section` 按标题过滤·带版本与源文件 sha256——agent 做台/页面前先取）；**上游聚合**（#20 P2）：`settings.mcp_upstreams` 配外部 MCP（如 taste-mcp），其工具以 `<prefix>__<tool>`（如 `taste__rules`）并入同一 /mcp 面，上游工具的类别按其 `annotations.readOnlyHint` 判（明说只读才算 read，否则按 write），上游不可达自动降级不影响本地 34 工具；网关会话存在时以 `X-Market-Client: mcp/<会话名>` 透传调用方身份（上游据此判 judge 身份）。**ygl-trees 上游**（#474）：`PUT /api/mcp/upstreams` 里写 `{prefix, kind:"ygl-trees", ygl_home:"<团队工作区绝对路径>", enabled?, allowed_tools?}`，**默认关闭**（省略 `enabled` 时保存为 `false`，在 `GET /api/mcp/upstreams` 可见但不启子进程、不进 `/mcp` 工具面，需显式 `enabled: true` 开启）且**只读先行**（省略 `allowed_tools` 时默认 `["read"]`，库里历史未带 `allowed_tools` 的旧配置行读侧同样默认 `["read"]`，仅暴露 `<prefix>__read`；按需可显式放开 `read`/`write`/`verify`/`doctor`/`trees` 子集，不在白名单内的工具在 `tools/list` 与 `tools/call` 均 fail-closed）。`trees` 是 ygl-trees 的单一入口，读写动作混在一个工具名下，经市场**只读**：只在子进程的 `tools/list` 带了认得的分发元数据（`_meta["ygl-trees/dispatch"]`，契约 `ygl-trees/1`、未知动作一律拒）时才进目录、归 read，调用时只放行 `help` 和 ygl-trees 路由到旧 `read` 的动作，写动作、旧 `verify`/`doctor` 动作、未知动作一律 `-32601`；写仍走 `<prefix>__write`。`<prefix>__trees` 与 `<prefix>__read` 同样支持**按台授权**（`<prefix>__trees@<台id>`），仅放行上述四条按 `scope` 过滤的读路由且校验 `args.params.scope === "bench:<台id>"`，`help`、未按 `scope` 过滤的读路由、顶层 `scope` 及跨台一律 fail-closed 拒掉。市场自己启动服务端已装的 `ygl-trees mcp`（stdio，与统一待办同一个入口），`read` 归 read、其余按 write；配置里不能写命令、参数或环境变量。`<prefix>__read` 支持**按台授权**（`<prefix>__read@<台id>`），调用时仅放行 ygl-trees 实际按 `scope` 过滤的四条读路由（`kb/search`、`kb/list`、`skill/list`、`library/list`）且校验 `args.scope === "bench:<台id>"`，其余未按 `scope` 过滤的读路由（如 `kb/show`、`library/show`、`db/timeline`、`research/*` 等）以及跨台/缺 `scope`/非规范写法一律 fail-closed 拒掉（`-32601` / 403）。工作区须是已存在的目录、先 `ygl-trees db init` 过，且不能是服务端自己的 `YGL_HOME`。子进程只拿系统变量，不继承市场的口令和密钥，`HOME` 指向工作区，`YGL_VERIFY_ALLOW_CMD` 显式置空（verify 的 command 型检查一律判 ERROR）；一个前缀一个子进程、调用串行，超时就杀掉、下次重启。团队用法：每个团队一个市场会话令牌，只读会话按台授 `<prefix>__read@<台id>`——市场从 REST 页面操作升级为 agent 可编程；已实测接入 DSH（dsh-mcp-connector，工具以 `mcp__workbench-market__*` 注入会话） |
| 台数据查看 | 工作台详情（market-app）→「查看提交数据」Drawer：表单数据行（JSON 折叠/提交者/时间）+ 文件（类型/大小/下载）+ 游标加载更多——数据落库后在 UI 直接可查 |
| 工作台变量与常量 | `/api/workbenches/:id/vars`（#336）：每个登记台（自产台、SOP 台、外部 Web 台、Odoo 台）按 workbench id 各有一份隔离的键值空间，供看板读写——`GET …/vars`（列举·`prefix` 过滤）、`GET/PUT/DELETE …/vars/:key`；值是任意 JSON（≤64KB，每台 ≤512 键）；**乐观锁**：每次写 revision +1，改/删已存在的键必须带 `If-Match` 或 `revision`，缺 428、不符 409，响应都带 `current_revision` 与当前值；`kind:'const'` 写入后不能直接改、删，**谁写的谁维护**：新建时记作者 `owner`（只认个人身份 `mcp:<会话名>` / `user:<主体>`；Odoo 下线前记下的 `odoo:<登录名>` 照旧当作者，主体名下保留着这条历史 Odoo 身份的人就是他），作者本人带 `override` 与 `reason` 可修订、删除（REST 或 MCP `workbench_vars_set`）；口令管理员、站内管理员不因此就能动别人的常量；作者缺失或要移交（`owner` 字段）只由部署机本机命令行兜底；按台令牌注入在页面里、人人可得，不能新建常量（`const_create_forbidden`）。审计表只记值的 sha256，操作者落到 `mcp:`/`user:`/`admin-token`/`cli`（旧记录里还有 `odoo:`）（`GET …/vars/:key/audit` 管理员读）。**读写口径**：本机命令行与管理员（口令或站内管理员）可读写任意台；自产台、SOP 台页面凭本台 `X-App-Token` 只能读写本台（沙箱 `Origin: null` 有 CORS）；外部台没有按台令牌，只有管理员能读写；匿名一律 403。**先判权再看台在不在**：匿名、非管理员页面、别台的令牌问一个不存在的台，和问存在的台同一句 403，只有本机命令行和管理员看得到 404；台号只认十进制正整数（`0x2`、`02` 回 400）。缺省（`WM_VARS_STORE=main`）只存主库 SQLite，写返回即落库，不经 Redis；`shadow`、`bench` 档另存进卡片的台库，`bench` 档配了 Redis 时 `hot.` 开头的键先写 Redis、30 秒落盘（见上方环境变量说明与 docs/data-views.md 第十三节）。删台时变量随台删除、审计保留 |
| SOP 管理页 | `/sops`：SOP 台的消费与管理面——状态徽章可视化状态机（draft/published/deprecated，色值经对比度审计）、版本链与 changelog、**run 记录 Drawer**（直查分层持久化的执行数据：运行中/已完成、步骤数、逐步骤填报数据展开）、页面上架/废弃操作、执行入口直达 Runner；演示 SOP（demo-rack-sop）常驻可点击体验 |
| 备份迁移 | 全量 JSON 导出 / 导入（合并或替换模式） |

## REST API（节选）

```
GET/POST         /api/workbenches          列表（q/type/category/status 过滤）/ 新增
GET/PUT/DELETE   /api/workbenches/:id
POST             /api/workbenches/:id/check     立即探测并回写状态
POST             /api/check-all                 并发检测全部启用项
GET              /api/summary                   总数/在线/离线/平均延迟/分类聚合
GET/POST         /api/types                     类型列表/新增（key 唯一）
PUT/DELETE       /api/types/:id                 web 内置类型禁删禁改语义；被使用禁删(409)
GET/PUT          /api/settings                  设置（巡检间隔/超时/并发、开关、上游、对端）：管理员（同源）读到全部，凭据类的值只说有没有；别人只读到巡检参数和开关
GET/POST         /api/cockpits                  驾驶舱列表/新增
GET/PUT/DELETE   /api/cockpits/:id              驾驶舱详情/改名与面板布局/删除（面板引用校验：工作台不存在或重复引用 → 400）
ANY              /go/:id/*                      统一门户反向代理（剥禁嵌头/Cookie 域改写/WS 升级/凭据注入；id 不存在 → 404）
GET              /api/apps                      自产台列表（POST 直接传文件发布已关闭 → 410，task-center 内置元台除外）
POST             /api/apps/:slug/sync           从 GitHub 仓库 main 头同步一版（body: {source_repo?, source_path?, title?, kind?, code?, description?, changelog?, force?}；首次须带 source_repo；同 commit 重拉 unchanged:true；入册即用）
GET              /api/apps/:slug                详情 + 全版本链
POST             /api/apps/:slug/activate       版本回滚 {version}
DELETE           /api/apps/:slug                删除（文件树 + 版本链 + 市场注册一起清）
GET              /apps/:slug/*                  自产台静态托管（当前生效版本；无扩展名深链回退 index.html）
GET              /sop/:slug/*                   SOP Runner 执行页（published；draft → 403；只打开不建 run，第一次保存/上传/完成才建）
GET              /api/sops                      SOP 台列表（含状态与版本）
POST             /api/sops/:slug/publish        draft/deprecated → published（首次入册）
POST             /api/sops/:slug/deprecate      published → deprecated（市场行停用）
POST             /api/sop/runs                  开 run（钉 sop_version；Redis 初始化）
GET              /api/sop/runs/active           活跃 run（Redis 快路径，miss 回落 SQLite）
GET/PUT          /api/sop/runs/:id              run 详情 / 步骤保存（{stepKey, value}；Redis 热写 + 30s checkpoint）
POST             /api/sop/runs/:id/finish       归档（热态全量沉淀 SQLite，Redis 条目 1h 淘汰）
GET              /api/sop/runs/:id/upgrade-preflight  进行中的 run 升级到当前 SOP 版本前的预检：旧/新规则各核一遍，列新增、失效字段和没处放的数据（要 run 读授权）
POST             /api/sop/runs/:id/upgrade      升级到当前版本（管理员或本机命令行，reason 必填，可带 expected_version）；已填数据原样保留，未落盘缓冲一并写回，审计入 sop_run_upgrade_audit
POST             /api/sop/runs/:id/void         作废一次没办成的执行（管理员或本机命令行，reason 必填，≤200 字）：状态 expired，之后只读；已填内容（含未落盘的）和附件都留着，谁、何时、为什么记进 sop_run_closure_events，GET /api/sop/runs/:id 的 closure 和 GET /api/sops/:slug/timeline 的 closure_events 读得到。撤销：停机后 `node scripts/sop-run-closure.mjs undo --db <库> --batch <closure_events 里的批次号>`
POST             /api/sop/runs/:id/files        上传交付文件（multipart：file，可选 created_by、sha256）；可带期望的 sha256（请求头 X-Content-SHA256 或表单字段 sha256，两处都带须一致），不符 400、不保存；应答带 sha256、integrity（sha256-verified / unverified）和 next，不需要下载回读
POST             /api/sop/runs/:id/files/refs   引用已有文件（分批，单次 ≤200 条）：items=[{run_id,file_id,read_capability} | {sha256}]，只限同一 SOP；按 run/文件引用要带源 run 读凭证（管理员免），按 sha256 只限管理员；逐条回 linked/duplicate/failed+原因；引用与源共用存储、不占上传配额（20 个/200MB），另限 2000 条；GET …/files 回 quota
POST             /mcp                           MCP StreamableHTTP（initialize/tools/list/tools/call；工具清单见 surfaces/mcp-tools.json，数据视图的那些入口开着时才有；GET：有效会话令牌挂 SSE，工具表变了写 tools/list_changed，无令牌 401，网关关或通知流已满 405；DELETE → 405）
GET              /openapi.json                  MCP 工具的 OpenAPI 3.1 文档（同 /api/mcp-rest/openapi.json；只列本会话可调用的工具；会话令牌必带）
POST             /api/mcp-rest/tools/:name      按 REST 调一个 MCP 工具：请求体 = 工具参数（JSON；脚本发来的不看 Content-Type，网页发来的要写明 application/json），返回工具结果 JSON；超过 64 KB 只回引用（会话令牌必带；见「MCP 工具的 REST / OpenAPI 开放」）
GET              /api/mcp-rest/results/:id      拿引用取大结果：只给建它的会话，按原工具再判一次授权（别的会话、过期、不存在都 404；授权没了 403）
PUT              /api/mcp-rest/apps/:slug/files/:name  原始字节上传（流式落盘 ≤100MB，返回 id/sha256/mime/url；需 app_files_upload）
POST             /api/mcp-rest/apps/:slug/files        multipart 上传（字段 file + note/created_by；需 app_files_upload）
GET              /api/mcp-rest/apps/:slug/files        列文件（分页 + quota；需 app_files_list）
GET              /api/mcp-rest/apps/:slug/files/:id    二进制下载（Range / ETag=sha256；需 app_files_list）
GET              /api/mcp-rest/apps/:slug/data         读台数据（分页；需 app_data_list）
GET              /api/mcp-rest/sop/runs/:id[/files[/:fileId]]  SOP run 元数据 / 附件列表 / 附件下载（需 sop_run_get；附件另需 run 读授权）
POST             /api/apps/:slug/data            自产台数据写入（JSON ≤1MB；按台的 data-contract.json 校验（必填/枚举/格式/条件规则 when 可带 require·equals·pattern/数组对象 items 可带自己的 when），违约 400+violations；契约规则合计 ≤500 条，超出时发布/同步即拒；{data, idempotency_key} 信封或 Idempotency-Key 头幂等（键按提交方隔开：台页面的提交是一方，每个 MCP 会话各是一方；页面里认不出是谁的匿名提交，重复和 409 时不回那条的编号和时间）——沙箱台页（源为 null）预检只放行 content-type、x-app-token，只能用信封；台页 iframe 同源 fetch 直通）
PUT              /api/mcp/sessions/:id/grants    整体替换会话授权；有增减时记审计（action=grants_update），与改授权同一事务（管理员）
GET              /api/mcp/access-requests        MCP 权限申请列表（?status=pending|approved|rejected；管理员。到期没人处理的算在 rejected 里，status 给 expired、处理人是 system）
POST             /api/mcp/access-requests/:id/approve  批准：工具并入会话 grants（并集）+ 审计，同一事务；已吊销会话 409（管理员）
POST             /api/mcp/access-requests/:id/reject   驳回：grants 不变，记审计（管理员）
GET              /api/apps/:slug/data            自产台数据列表（游标分页 ?limit=&before_id=）
POST             /api/apps/:slug/files           自产台文件提交（multipart 任意类型 ≤100MB；超限 413）
GET              /api/apps/:slug/files           文件列表（游标分页）
GET              /api/apps/:slug/files/:id       文件下载（content-type + nosniff；非白名单强制 attachment；强 ETag=sha256、单段 Range）
GET              /api/vault/status              凭据库状态（库文件/是否解锁）——/api/vault/* 读写全部要管理员（口令或站内管理员）·浏览器须同源·no-store
POST             /api/vault/unlock|lock         解锁（{password}·连错 5 次冷却 30s·库不存在=新建，过主密码门槛，不过回 400 vault_weak_master + reasons）/ 上锁；未解锁时数据接口回 423
POST             /api/vault/master-check        新建库主密码实时校验（{ok, reasons, strength}·与 unlock 同一门槛）
GET/POST         /api/vault/entries             无密摘要列表（q/kind/tag）/ 新增
GET/PUT/DELETE   /api/vault/entries/:id         完整条目（含密钥·记审计）/ 更新（空串=清除）/ 移入回收站
GET              /api/vault/entries/:id/totp    当前动态验证码 + 剩余秒数
GET              /api/vault/trash · POST …/:id/restore · DELETE /api/vault/trash/:id   回收站 / 恢复 / 永久删除（只对回收站内条目）
POST             /api/vault/generate|strength   生成密码或口令短语 / 强度评估（POST，密码不进 URL）
GET              /api/vault/health|history      安全体检（复用项不回明文）/ 活动记录（新→旧 200 条）
GET              /api/export                    全量导出（缺省掩码；?reveal=1 取真值要完整管理员：口令、管理员登录或 owner 授予，浏览器来的要同源，否则 403；只持 admin 授予的系统管理员也 403）
POST             /api/import?mode=merge|replace 导入
GET              /api/health                    存活：版本与运行时长（配了 LayerFS 时回缓存的上次就绪结果；带 `redis` 只读 PING 探活项；`a2a` 块：入站签名开关的生效值、名片有效期、幂等窗口、出站积压与回执时长、拒收计数——只有计数，查无 SOP 与没有绑定并成 `not-found` 一个桶，计数进程内、重启清零；`page_stalls`：各页打开和停留时主线程卡多久，全景和会话页还有等了多久才看得到内容，会话页另给清单几时读齐、每个会话停在哪几时看清，读法见 docs/09 的 9.4）
POST             /api/health/page-stalls        网页自己报各页卡顿（登录的人打开哪一页就报哪一页；只收固定页名和毫秒数，不落库、不记是谁）
GET              /api/health/ready              就绪：含 `redis` 只读 PING 探活项与 LayerFS 探测（结果缓存 10 秒），LayerFS 不健康 503
```

`GET /api/health` 与 `GET /api/health/ready` 的 Redis 依赖项（#1257）：`redis` 返回固定白名单对象 `{ ok, configured, latencyMs, error }`——使用现有连接做一次带超时的只读 `PING`（默认 1000ms，不另建连接、不等重连），不含任何连接串、主机地址或凭据。未配置时返回 `{ ok: false, configured: false, latencyMs: null, error: "unconfigured" }`；连通且返回 `PONG` 时 `ok: true`、`latencyMs` 为毫秒数、`error: null`；不可达、超时或认证失败时 `ok: false`，`error` 仅返回脱敏枚举（`auth_error` / `timeout` / `connection_error` / `ping_error`）。`GET /api/health` 另保留 `redis_configured` 与 `redis_last_error`（最近一次脱敏错误 `{ kind, at }`，恢复后保留为历史）。**就绪判定策略**：Redis 在本服务中是可选状态热层（SQLite 为持久真源，Redis 未配置或不可达时自动降级直落 SQLite），因此 Redis 不通**不改变** HTTP 状态码、顶层 `ok` 或 LayerFS 的 503 就绪判据；上线前若需强校验 Redis 认证与连通，直接断言两接口的 `redis.ok === true`。

### A2A P3 回执（评审席 network/a2a-receipt）

派单 run 完成时向**绑定上人填的 `callback_url`** 投递回执（`[A2A receipt] task <id>` + 上游 `receipt.ts` 信封，outcome=completed、幂等键 `run-<id>-finished`）；被作废的投 outcome=abandoned、幂等键 `run-<id>-voided`，话里带作废的原因。一个 run 只回执一次，撤销作废收不回已经发出的；
自报 callback 与绑定不一致 → 不投递且 `receipt=rejected:callback-mismatch`；人自己开的 run 不回执。outbox 退避 1m/5m/15m/1h、5 次后 dead（`A2A_OUTBOX_BACKOFF_SCALE` 可加速）；`GET /api/sop/runs/:id` 返回 `receipt`（none/pending/sent/dead/rejected:*）。

### 在会话页查看和回复 Codex 与 Pi Web

Claude Code 和 Antigravity（agy）已经在生产使用。Codex 和 Pi Web 也走同一条 `user report`、同一份机器清单、同一个「会话」页。市场属主可按机器、来源、名字组合筛选，来源可以同时选几种，清空来源即可回到原清单。左侧看状态、时间和最近答复，点开后在右侧核对双方原话、翻看更早的内容。

**已有电脑接入时，只改原命令。** 打开「会话 → 接入外部会话」，选节点，查看四种来源各自的清单和最近联系。面板不会读取电脑上的启动配置，勾选只更新示例。用上报机器的 `a2a-net --help` 确认支持 `--sources` 后，在原启动命令里添加或替换一处参数，保留已有的 `--home`、`--interval`、`--name`、`--skip`、`--say` 和 `--open` 等选项。然后重启原上报程序。

```text
--sources "claude-code,antigravity,codex,pi-web"
```

不改原命令时仍然只有 Claude Code 和 agy。只加 Codex 可写 `--sources "claude-code,antigravity,codex"`。显式指定的是完整来源列表。同一台电脑、同一用户目录向同一节点的新清单会整份替换旧清单，不要另开第二个进程。使用 `--open` 要保留两个原来源。回退时恢复原参数，等下一次成功上报后刷新清单。直接停进程会留下最近一次清单。

**首次接入新电脑。** 在面板展开「首次接入新电脑」。已有 `session.report` 委托可跳过配对。已有其他用途的委托时，打开单独的终端，按示例第一行为上报程序指定独立配置目录，避免覆盖原配对。已有上报委托且要继续使用时，跳过前两行。下面的 PowerShell 示例在已构建、支持 `--sources` 的 `dsh-open-a2a-net` 目录运行。替换节点地址并在节点端核对配对码。新版已安装时可把 `node cli/a2a.mjs` 换成 `a2a-net`。

```powershell
$env:A2A_CLI_HOME = Join-Path $HOME '.a2a-session-report'
node cli/a2a.mjs user pair --home "<节点地址>" --scope session.report
node cli/a2a.mjs user report --home "<节点地址>" --sources "claude-code,antigravity,codex,pi-web" --interval 30
```

**在 Windows 上启用本人发话**

在支持 `--send-to` 的上报程序中，把下面的参数加到已有命令，保留原来的 `--interval` 和 `--sources`。只填需要发送且已经上报的来源。仅加 `--sources` 时，Codex 和 Pi Web 保持只读。原有的终端代打设置继续用于未选中的 Claude Code 和 agy。

```text
--send-to "claude-code,codex,pi-web"
```

启用 Codex 时，在运行上报程序的 PowerShell 窗口中先设置 `$env:A2A_CODEX_BIN`，填入可信且支持 `queue` 的 `codex.exe` 绝对路径。这个设置只供本机上报程序使用。通过 Microsoft Store 安装的 Codex 可用以下命令定位可执行文件。

```powershell
$app = Get-AppxPackage -Name OpenAI.Codex | Sort-Object Version -Descending | Select-Object -First 1
$env:A2A_CODEX_BIN = Join-Path $app.InstallLocation 'app\resources\codex.exe'
& $env:A2A_CODEX_BIN queue --help
```

市场属主的浏览器通过原有的 `session.owner-voice` 配对发送。上报程序只需要 `session.report`。首次发送请核对网页和 Windows 弹窗上的四位短码。确认一致后点「允许」，停留在页面等待原请求重试。只有在本人独用的浏览器上授权。

- Claude Code 用运行中的原会话收件箱。处于确认界面、关闭或拒收时，先在客户端处理。
- Codex 按会话编号加入队列。未运行的会话可能要下次打开才处理。入队时文字会短暂出现在本机进程参数中，请勿发送密钥。
- Pi Web 需要本机回环地址上的服务可用。空闲时直接接收，忙时在本轮后处理。
- 只发文字。以 `/` 或 `!` 开头的命令请在原客户端操作。没有确认回执时，先核对原会话，避免重复发送。

移除 `--send-to` 并重启同一个上报程序可关掉这项能力。

**权限与排查。** 上报会把标题、状态、时间、最近回复和等待事项交给所选节点。只有市场属主能打开网页的「会话」。已经单独授权的市场 MCP 智能体也可以通过 `session_list`、`session_read` 按权限查询。请先核对接收节点和现有授权。原有窗口的代打、待答、受管会话仍按原权限运行，Codex 和 Pi Web 仅传双方可见的文字，未开启发送的会话只读。市场不能停止这两个来源的会话或在其中开窗。每个新增来源最多报 32 条，优先列出活跃会话。单份清单最多 200 条，压缩前不超过 2 MiB。上报程序先保留原有窗口、受管会话和开窗信息，再轮流加入 Codex 和 Pi Web。容量不够时，终端会提示省略了多少条索引会话。归档后下一次成功上报会撤下。若只显示清单，检查上报程序是否持续运行，省略 `--interval` 只能报一次。节点收到同一来源的重号会话时，新增来源只显示各自摘要。

查询业务规则另走市场 MCP 网关。查看会话不会把正文发送给 `dsh-taste-loop`，也不会授予记录判断或背书的权限。三个项目的分工和后续安排见[会话与品味闭环](docs/productization/12-implementation-plan.md#会话与品味闭环)。

### A2A 节点（单进程，经上游官方子路径）

市场自己就是 A2A 网上的一个节点，跑在同一个进程、同一个端口（9800）里，不另起宿主。
协议的线格式不在市场里重写，全部调上游 `@nelsonlongxiang/dsh-open-a2a-net` 的官方子路径（版本以 `package.json` 为准）：

| 子路径 | 用来做什么 |
|---|---|
| `/card` | 名片签名与验签（`signCard`/`verifyCard`），入站验签和对端登记表也用它 |
| `/receipt` | 回执信封的编解码（`formatReceipt`/`parseReceipt`） |
| `/transport-caps` | 单条消息的大小上限（`MAX_ROUTE_BODY_BYTES`） |
| `/a2a-client` | 出站：`A2aClient` 取对端名片、带 OriginClaim 信封投递 |

市场这边的面：

| 面 | 位置 |
|---|---|
| 名片 `/.well-known/agent-card.json` | `server/src/routes/agent-card.ts`；密钥首启生成在 `DATA_DIR/a2a-key.pem`，团队名取 `MARKET_TEAM`，句柄 `<MARKET_TEAM>/<node8>` |
| 入站 `POST /a2a/direct` | `server/src/routes/a2a-direct.ts`：回执分流、入站签名（`WM_A2A_DIRECT_SIG`）、绑定准入、幂等 |
| 出站管理面 `GET /api/a2a/state`、`POST /api/a2a/send` | `server/src/routes/a2a-outbound.ts`，只给管理员；send 只发给对端登记表里状态为 active 的对端 |
| 对端登记表 `/api/a2a/peers` | `server/src/routes/a2a-peers.ts`，登记时验签并钉住公钥 |
| 团队名册 `GET /api/a2a/teams` | `server/src/routes/a2a-roster.ts` |
| 团队席位会话 `/api/teams/seat-session` | GET 带 `host, team, seat, seat_id` 和可选的 `before, limit, chars`，返回两边说的话 `events`，从旧到新；还有更早的就带 `next`，拿它当下一页的 `before`。POST 带同样的席位键、每次操作的 `request_id` 和 `action` 取 `steer`、`queue` 或 `stop`，前两项另传 `text`。本人或团队负责人凭同源登录会话调用。看的人是市场属主时应答多一项 `voice`，他亲手发的话带 `own`，见下面「属主本人的话」。 |
| 对端会话配对 `POST /api/teams/seat-session/pair` | 市场属主传 `{action:"start", peer_id}` 取得短码和配对句柄。节点属主确认短码后，市场属主传 `{action:"poll", handle}`，市场领取并保存限定范围的委托。需要服务端凭据库已解锁。 |
| 会话页 `/api/node-sessions`、`/api/node-sessions/messages` | 只给市场属主，凭同源登录会话调用（管理口令、个人令牌、本机命令行都不行），用上面那份配对。`GET /api/node-sessions` 列登记着的节点、它的网页地址和接没接通，每个节点带 `voice`：这台认不认他本人的话。带 `node` 时列这个节点上的会话，一个节点一个请求；A2A-NET 0.8.32 以上的，应答的 `clicks` 是等他在那台自己的页面上点「允许」的配对（谁、短码、要什么权限、到几时、那台自己的路径），没有这一项的是那台还说不出来。那台的名片上写着 A2A-NET 0.8.30 以上的，应答带 `direct`：它的网页认得「直接打开某个会话」的地址，窗口右上角「在 DSH 打开」就带上会话编号，更早的只开首页。0.8.31 以上的，行上的 `goal` 写着它的目标走到哪（`id` 是哪一个目标，`state`、`why`、`rounds`、`maxRounds`，没有目标是 `null`；立的是什么目标不写在行上；断线、那台重启停下的，宿主到点自己接，几时接、接了几次在 `pickup` 里，写明时刻，不请他处理；没事可做、自己歇一会儿的，0.8.37 起也写在那里，页面写「歇着」和几点再看），没入网、目标没做完的会话列在 `outside` 里。上一轮断了的，行上的 `failed` 是 DSH 的错误代号，宿主的原话不给。停在它自己窗口弹窗上的（`state` 是 `stopped`、`why` 是 `dialog`），节点没说问的是什么也算「等你」，写明到哪台、找哪个窗口；别的机器报来的，五分钟没报过归「断了」。窗口里弹着让不让做的框、挂满十分钟没人点的，行上带 `dialog_since`（几时弹出来的，A2A-NET 0.8.48 起，Claude Code 的窗口才有）：弹框的可能是它后台的帮手、它自己还在干活，签照写「在干活」，后面写「有个框等你点，已经 12 分钟」，一样排进「等你」、摆上首页。签只说会话自己此刻怎样，几件等他定另放一个小标「2 件等你定」：`waiting` 里的、停在弹窗上的、智能体放的，各算一件，窗口最上面一件一张；不答它就动不了的，签上才写「停着等你」。`waiting` 里那台给了编号和选项的（`key`、`questions`、等到几时 `until`；DSH 的 0.8.31 起，Claude Code 窗口的 0.8.38 起，Codex 的 0.8.39 起），在首页和窗口里点了就真的答上，见下面「批它要做的一步」一行；有一题认不全的整次不给，页面照旧只写去哪答。目标在转的，问的只是「要不要接着做」，下一轮它自己就接着做，不算在等他。别家的会话（Claude Code、Antigravity、Codex、Pi Web）照那台报上来的 `can` 办：只有 `read` 的不摆输入框，一点开就写明在这里只能看、去哪台的哪一个里说；清单可以只看一台机器的，或者只看一家的。从网页上开的，动手前停下来问的几步写在 `permits` 里，见下面「在网页上开新会话」一行。`GET …/messages` 带 `node, session` 和可选的 `before, after, limit, chars, skip, steps`，读最近过程：`events` 一件事一条，从旧到新，说的话、它想的、调了什么工具、工具回了什么；还有更早的就带 `next`，拿它当下一页的 `before`；以「更早的内容在备份里」开头的一条是那台放的（记录裁短过、备份又找不到），窗口里自己占一行，不和别的提示折在一起；一段话一次最多给 4,000 字，更长的带 `cut` 和全长 `total`，`skip` 是从第几个字接着给，和 `before`（那一件的 `seq` 加一）、`limit=1` 一起用。两边说的话，窗口照这个自己读全（`web/src/whole-words.ts`）：先看得到开头，底下写着后面还有多少字，读齐了整条换上；眼前露着的先读，往前翻出来的、新说的也读；读不成的隔一阵自己再试，试过几回还不成就写明还有多少字没读到，点「再试一次」马上接着读；一段自己读到 20 万字先停，再往后由他点。工具的输入输出照旧只有开头。`steps=none` 只要说的话，每句后面又做了几步写在它的 `steps` 里。`after` 是手上最新的那一件的 `seq`，只要它以后的几件（A2A-NET 0.8.32 起，没有新的一次几百个字节）：中间隔着一整页的、更早的版本，照旧给一整页；那边的记录换过、那一件不在了的带 `anew`。`now` 是读的那一刻它在做什么，比清单新。节点还是 A2A-NET 0.8.28 以前的，只有说的话。节点说了能看的，别家的会话（编号写着是哪一家，如 `claude-code:…`）也这样读。`POST …/messages` 带 `node, session, request_id` 和 `action`（`steer`、`queue`、`stop`），前两项另传 `text`。没叫醒的会话答 409 `not-live`，话没送到，那台说了为什么的带 `why`：`memory`、`excluded`、`loading`、`reset`、`failed`（A2A-NET 0.8.30 起，席位会话也这样答）。看到哪一刻、哪一刻以前在等他的不用管了、几时没叫醒它、钉了哪几个、「当前任务」收没收起，按登录的人记在本机浏览器里（`wm.sessions`），不记说过的话，服务端不存。问过他、他还没答的几件另记一份（`wm.asks`），也只有编号和时刻，刷新以后照着编号一件一件读回来。从这里说出去、还没在会话里看到的几句另记一份（`wm.unseen`，也只在这个浏览器里，`web/src/unseen.ts`）：看到了就抹掉，最多留半天，退出登录整份清掉。所以刷新、换个会话再回来，那几句照样列着；打进在忙的窗口的，写「已加入队列」。它歇下来一分钟、说了也有两分钟，记录里还是没有的，写「可能没收下」，点一下放回输入框。点了发送、没送到的那一句，为什么也记一份（`wm.tried`，`web/src/last-try.ts`，一个会话最近的一句，最多 20 个会话）：字由官方输入框自己留着，刷新了、换个标签页打开，上面还写着几点、为什么；改了字就不写，送到了、清空了就抹掉，退出登录整份清掉。没收到准信的不说没送到，先在会话里找：有了写「已经送到了」，没有写「还没看到」，九分钟以内再点一次用的还是原来的编号，那台认得出是同一句。刚说完的半分钟里两秒读一次，看它接没接。停下来的会话，清单再读它最近说过的 20 句（`steps=none&chars=4000`；在后台看别的会话最多四条同时在路上，切到别的标签页就停），照它收尾那几句分：在问人、让人选的进「等你」，直到他回过话，写了 `建议改成：` 的旁边给「就按这个」「改」；动过的会话再从上次看到的地方往后看（带 `after`，头一次看三天内的；停下来了马上看，一直在干活的几分钟看一次），所以那 20 句里已经翻不到的，没答就还在；他在那个会话里说了一句、它自己写明不用他定了，才撤。他在别的电脑的窗口里打给程序的命令（`/model`、`!ls`）不算对它说的话：不算答了，也不算一句没人答的，折成一行写着打了什么（来历写 `command`，A2A-NET 0.8.49 起由那台写明）。别的会话替他答了的，要写明「你 几点几分 问的」又说清定了什么才认，认不准的照旧留给他（`web/src/owner-asks.ts`）；定时的例行回报、写明没有变化的收成一行；拿不准的留在「说完了你还没看」。怎么认只写在 `server/src/closing-words.ts` 一处，聊天室也照它。别的机器报上来的会话（行上写着几时报的 `machine.seen_at`）内容要从那台机器现传，线路慢的时候几个一起取会把线占满：不为分在哪去取，往后看也一次只看一个。清单带着它最后说的整段（最多 2,000 字）和它在等什么，就照这些分；点开只取最近一页（先要 40 件、每段 2,000 字，看得到了再接着读全），取来以前和那台没应答的时候，窗口里先摆它最后说的那句；清单上看得出它又动了，才再取一次，只要新的几件。会话停下来让他选一个的（DSH 的 `ask_user_question`）排在「等你」最前，写着还剩几分钟；题目和选项摆在输入框上面，点一个写成一句放进输入框，他点「发出」才送，按「现在插话」送。这时它停在那次调用里，过了时间才读得到；没人答、它自己往下做了的，留到他看过。题目从它那次调用的参数里认，一个词一个词地读，不执行，拼出来的题目照实说读不出来（`web/src/asked-view.ts`）。为这个，在干活、记录停了十秒以上的会话也读一页（连着每一步）；他上次看过以后动过的，清单摆好以后再往前翻至多三页，同时两个。开头用括号写明不是本人的话（`（…非属主本人）`）是代转的，没人答不算他在等。会话可以在自己的回复里写它的「当前任务」：单独一行 `【当前任务】`，下面一行一件，各以 `做成什么样：`、`做到哪：`、`下一步：`、`能动什么：` 开头，停下等人时再加一行 `建议改成：`。最新的一份摆在窗口最上面，写明几点写的，话里收成一行，清单上那一句也不重复它；「改」「就按这个」只把话放进输入框，他点「发出」才送。写在代码框、引用里的，名目后面没有话的，别人发给它的，都当普通的字。没写的会话和原来一样。没有目标的会话，闲着的、在干活的，常用的话后面都有「一直做下去」：在输入框的位置上写一句要的结果，先替他填好一句（上次的目标、它自己写的「做成什么样」、把手上这件做完），后面固定接一句几时停下等他，点「设上，开始做」就送一条 `/goal …`，那台当场办，以后一轮接一轮自己做。目标的原话和第几轮摆在输入框上面那一条里，旁边能停、能恢复、能改（`/goal edit …`）；不要了（`/goal clear`）的，8 秒里能撤回。原话，A2A-NET 0.8.49 起那台写在最新一页的 `now.goal` 里（`{ id?, objective, cut? }`，停下的、做完了的也有，只给属主本人的会话页），照它的写，不往前翻，也不问；清单后来读到的已经是另一个 `id`，旧的那句就不写，马上再读一页。更早的节点说不出来：从它的记录里读，手上这一段没有的再往前翻三页，还没有就只写走到哪；点「改」时用他这一下问 DSH 的会话一声 `/goal`，它当场答出现在的原话，睡着的先叫醒，不开工，也不进对话。那台说不出原话的，问到的、在这里立的改的，还有写了一半的，记在本机浏览器里（`wm.goals`，`web/src/goal-book.ts`），换了一个目标（`id` 对不上）就不算，退出登录整份清掉。给谁、先填哪一句、对那台说哪几条，只写在 `web/src/session-goal.ts` 一处。别的电脑上的窗口，行上的 `can` 写着 `goal` 的也有，一次最多自己接 20 轮。立目标只认属主本人亲手点，所以把他的话当代办的那台，点一下是复制好这条命令、打开它自己的 DSH。目标走到哪、上一轮怎么断的（模型断了、限流、额度用完、凭据不能用、上下文满了……），清单和窗口都写明：按停了、停着的目标给「恢复目标」；它自己说做不下去的也给，写明先答它缺什么；轮数用完的，窗口的点一下就加 20 轮，DSH 的请它自己加，也能改了从第 1 轮重新数。他打的字、点了放进输入框再发的话，都原样送到，不换成别的，也不替他多办一件事：「接着做」「继续」只做这一轮，停着的目标照旧停着，要它接着转就点上面那几个按钮，或者自己打 `/goal resume`。只有「先别动，等我看完」会先办一件：先按停目标、再说这一句（只说一句的话，它答完马上开下一轮）；办成没有写在输入框上面，那台说现在办不了的，那句话照样送到。模型的凭据或者模型本身用不了的，这几样都不给。早先的节点说不出目标走到哪，照记录认有没有没做完的。没入网、目标没做完的收成一行，在这里看不了、说不了话，点了去那台的 DSH。叫不醒的会话多半是那台内存装不下：输入框上面照实写，写的字还在，上面几样也不给。在那台的 DSH 里打开它不看内存，装不下整台会停，所以它再动过以前，「在 DSH 打开」点了先问一句，由他定。 |
| 属主本人的话 `POST /api/node-sessions/pair` | 市场属主登录后亲手打、亲手点「发出」的话，到节点算他本人说的，不再写成代办。单独一份委托，动作范围只有 `session.owner-voice`，和上面那份互不影响，能单独吊销；节点要 A2A-NET 0.8.29 以上。配对传 `{use:"voice", action:"start", node}`，节点属主确认短码后再传 `{use:"voice", action:"poll", handle}`；谁配的只认谁。读会话的应答带 `voice`：`true` 是这台认，发话时带上 `own: true` 和浏览器的时区 `time_zone`；`false` 是没配或者不认了，页面在输入框上面先写明，照旧按代办发。带 `own` 的每一句，服务端都核是不是启用的市场属主本人的登录、是不是从市场页面来的；别的登录人、管理口令、个人令牌、本机命令行带了一律拒。节点不认时这句不发，回 409 `owner_voice_refused`，不悄悄改成代办；节点收下了却没说算不算本人的，回 502 `owner_voice_unconfirmed`。本人说的 `/goal …` 由节点当场办，应答是 `delivered: "command"` 加 `done` 和 `result`；没带 `own` 的 `/goal …` 到了节点只是一句普通话、动不了目标，所以一个字都不发，回 409 `owner_voice_by_hand`，席位会话也一样。页面认得出脚本自己触发的点击，那样的按代办发；拿着他的登录、用真的鼠标事件去点的程序，或者自己带着 `own` 调接口的程序，服务端分不出来。 |
| 往别的电脑上开着的窗口里说话、停下它 `POST /api/node-sessions/messages` | Claude Code、Antigravity 开在另一台电脑上的，那台的程序能替他打字（A2A-NET 0.8.32 起）：行上的 `can` 里有 `say`，会话页就有输入框，说一句就打进它自己的窗口，和他坐在那台前面打的一样。没有的写明为什么（`mute`：`off` 那台没开「替你打字」，`window` 不在能代打的窗口里，`exited` 窗口关掉了（会话页写「没开着」和几点关的，收在清单最后一段，写明到哪台重新打开；几点关的取节点给的 `closedAt`，0.8.48 起，那台没看见它关的就没有），`access` 那台 Mac 的「终端」这会儿不收字，多半是屏幕上有个框在等人点（0.8.37 起），`dialog` 窗口里弹着一道题或者一个要点的框（0.8.41 起））。`exited`、`off` 的行上 `can` 里还带 `recall` 的（0.8.48 起），是他有话排着没送进去：那一行摆进「等你」，在窗口里看得到、撤得回，说过一天还没送成那台就不送了。它没在干活、话却三分钟还没进去的，行上带 `stuck: {since, why}`（0.8.49 起）：`draft` 窗口的输入框里有没发出去的字，`dialog` 弹着框或停在别的画面，`closed` 窗口关了，`off` 那台停了「替你打字」，`access` 那台没给打字的权限；一样摆进「等你」、摆上首页，写明卡在哪、去那边做什么。读最新一页时，`queued` 里那几句各带 `why`，同一套词，多一个 `busy`：在等这一轮完，不算卡住。它在忙的时候能不能插话、能不能停，看 `can` 里有没有 `steer`、`queue`、`stop`（0.8.41 起，几家都一样）：前两样都有的让他选「排在后面」「现在插话」，只有一样的写明几时读到；空着的窗口不管他上次选的哪样，都当场打进去（当排着送的，那台要等窗口的输入框里没有字，框里摆着的灰字建议也会算成没发完的字）；缺的在 `cannot` 里写着为什么（`no-entry` 那个程序没留入口，`no-server` 那个 Codex 没接共用的后台服务，`older` 那台的程序是旧版，其余和 `mute` 同义），停不了的，手上有一轮可停的时候写着去哪停。他选的那种做不到时，那台照做得到的送，页面按回执说：`steered` 已经读到，`queued` 看 `until`，`step` 手上这一步完了读，`turn` 这一轮完了读，`click` 那个窗口先扣着、要人在那边点收。行上带 `as_peer` 的（节点写着 `delivery: "native"` 的 Claude Code），话走的是会话之间的管道，那边当成别的会话说的，算不了他的点头，输入框边上和首页的回答旁边都写明；那台改成在窗口里替他打字以后，这一项和这句话一起没了。只收市场属主本人亲手发的，走上面那份委托，别的一律回 403 `owner_voice_by_hand`；重置没有。几个人共用的浏览器也登录着他的账号，光看登录分不出是不是他，所以头一次从一个浏览器说，那台电脑上弹一个框，写着浏览器的名字和四位短码：市场回 409 `browser-asks` 带 `confirm`，页面写出短码，每三秒用同一个 `request_id` 原样再问，他点了「允许」这句自己送进去，最多等五分钟，也可以点「不等了」。他点了不允许的，回 403 `browser-refused`。「哪个浏览器」的编号由服务端随机生成，放在页面脚本读不到的 cookie（`wm_browser`）里；交给节点的是按登录的人另算的一个，两个都不写进页面、应答和日志：拿到它就能冒充他说话。没打进去的回 409 `window`，`why` 写明是哪一种（弹着一道题、有他打了一半的字、停在别的画面……）；没收到答复的，页面用同一个编号再送，那台认得出是同一句，不会打两遍。它停在自己窗口的一道题上时，打字答不了那一题，照旧要去那个窗口里点。弹的是让不让做的框时（0.8.48 起），`can` 里照样有 `say`、`steer`、`queue`，`cannot.stop` 是 `dialog`：说的话那台先留着，照他挑的先后送：「现在插话」的（回执是 `queued`、`until: "step"`）框一点掉就送进去，「排在后面」的还要等它这一轮完；要停下它也得先点掉那个框。这几句一直写在输入框上面。`action: "stop"` 停下手上这一轮，用的是看会话、停会话那份配对，不弹「允许」。看到那边真停了才回 `stopped: true`，`command` 写正在跑的命令一起停了（`ended`）还是留在后台跑（`goes-on`），`resumed: true` 是前面排着的话它马上接着看了；`stopped: false` 是没有一轮可停，`why: "helpers"` 是它自己停着、在等后台的帮手。没停成的回 409 `window` 或者 `no-stop`，带 `why`，什么都没按；503 `stop-unconfirmed` 是按了、没看到它停，要再停就换一个编号；没收到答复的用同一个编号再问，不会按第二下。 |
| 排着的话自己送 `/api/node-sessions/held`、`/api/node-sessions/messages` | 他从会话页对窗口（Claude Code、Antigravity，行上 `can` 有 `steer` 和 `recall` 的）说的话，它忙着的时候排着；它空下来了由市场送进去，不用他动手。市场开着哪一页都在办（`web/src/courier.ts`，挂在外壳上，只在市场属主登录着时转）：约十秒问一次 `GET …/held`，一个会话一次送一句，先说的先送；一页都没开着、或者浏览器让标签页睡了，就没有人送，下次打开接着。`held` 只列他从这个浏览器说过、该送的几句的编号，不去问节点。送一句是 `POST …/messages {action: "deliver", node, session, said, request_id}`：先撤回，那台确认撤掉了，再看一眼它还空着，才当场打进去；又忙起来了的放回去照旧排着，不插话；窗口不收字的也放回去，写明卡在哪、要他做什么；那台自己说得出卡在哪的（`queued` 里的 `why`，0.8.49 起）不去撤，撤了再排，它等了多久又从头数起；那台整个不收字的（停了「替你打字」）不去撤，留在它自己的队里，撤出来就放不回去了。请求里只有编号，字取服务端自己记着的那一份，一字不改；会话、编号、他当时用的浏览器绑在一起，换一样都不送。一句只送成一次：撤回没收到准信的不送，下一趟用同一个编号再问；打进去没收到准信的，用同一个编号再问一次，还没有就停在「说不准」，以后都不再打；两个页面同时来、服务中途断了，也一样。带图的、隔了 12 小时的、他撤过的、停过那一轮的（页面上停的，或者在窗口里打断的）、换了浏览器的不自动送，写明为什么，他点了「还要」（`own: true`）才送，带图的要撤回来重发；他在那个窗口里亲手又说过一遍的收掉。应答的 `put`：`in` 进去了，`back` 放回去了，`gone` 那台已经没有这一句，`twice` 他自己说过了，`unsure` 说不准，`kept` 没送、`why` 是为什么。空着的窗口收到 `action: "queue"` 的，服务端也当场打进去；前面还排着他的话，就排在后面。每一句的结果记一行账（`session_recall_audit` 的 `result`，`auto:` 开头是自动送的，`hand:` 是他点的），不写原话，也不写浏览器编号。启动自检有一行 `market.node-sessions.deliver-bound`：拿一句假的真走一遍，换了会话、那一句的编号、浏览器、人的，一个请求都不许发，都没换的要去问；对不上不启动。权限和说一句的一样，只有市场属主本人 |
| 聊天室 `/api/node-sessions/rooms`、`/api/node-sessions/rooms/says` | 一间房就是网络上的一个队，名单只有节点那一份，市场不另建。只给市场属主，凭同源登录会话调用；地址放在 `/api/node-sessions` 下面，因为认「哪个浏览器」的 cookie 只跟着这一段路径回来。`GET …/rooms?node=` 列一台上的房：`chief` 是负责人（头一次在房里说话的那位属主），`members` 照加进队的先后，带 `session` 的知道是哪个会话、说得进话，没有的是那台还没报上来；`asks` 是还等着他定的几件，只有编号和时刻；`last` 是最后一句。名单先问那台的 `GET /__dsh_a2a/user/teams`（A2A-NET 0.8.49 起），没有的从它的完整名片里取，两样都没有的回 `old: true`。`GET …/rooms/says?node=&team=` 读一间：头一回给最近 200 句，`since` 只要上回以后变过的，`before` 往前翻；他说的每一句带 `trip`：还没进去的卡在哪、几时看到的、几时做完、没成是为什么。读的时候顺带看那几个会话有没有新的：由房里的话起头的那几轮，收尾记成回执，半路回的头一句也记；它们在别处聊的不取。他在会话页停下其中一个（`POST …/stop`），市场先看一眼那边的记录走到哪，停成了，那时正做着的一轮就记成没做完，它半路说的不算回执。队里互相说的要那台给得出来（`GET /__dsh_a2a/user/team`），给不出的带 `ledger: false`。`POST …/rooms/says` 有三样：`{action: "say", to, text, re?, aside?, request_id, own: true}` 对一位说一句，`re` 是答它哪一次收尾，`aside` 是单独聊的；走「属主本人的话」那条路直接送进那个会话，能插话就插话，不经过队、也不叫醒别的几位；`{action: "recall", said}` 收回还没进去的一句；`{action: "again", said}` 拿原来的编号再送没送到的一句，不会多出一句。一次只说给一位。房里说过的存在市场的库里，留 90 天，像密码、令牌的一段先遮住；没有自己跑的定时器，页面开着才读。没送到的由开着的页面替他送，规矩和上面「排着的话自己送」一样，`GET …/held` 里列在 `rooms`。带 `own` 的都核是不是启用的市场属主本人的登录、是不是从市场页面来的；别的登录人、管理口令、个人令牌、智能体一律拒。 |
| 在网页上开新会话、接着用关掉的、批它要做的一步 `/api/node-sessions/open`、`/api/node-sessions/permits` | 会话页右上角「开一个新会话」（`/sessions?new=1`）：点选在哪开、哪个文件夹（DSH 上是哪个工作区、哪个角色）、要不要「跳过权限」（勾上，改文件、跑命令就不每步都问；先不勾，Antigravity 先勾着；它问的选择题照旧等他答），写第一句话，也可以不写；一下开好并发出，到它的窗口。能开在哪由各节点说（A2A-NET 0.8.34 起；别的电脑要先让那台的上报程序带上 `--open`），打开这一页时 `GET …/open?node=` 问一次，不轮询，开不了的几台写明为什么。`POST …/open {node, request_id, own: true}` 另带开的是什么：别的电脑上的 Claude Code、Antigravity 是 `machine, home, harness, folder, asks_first`；节点自己的 DSH 是 `harness: "dsh", workspace, preset`；最近关掉的接着用（0.8.35 起）是 `machine, home, session, asks_first`。接着用的那几个同样能勾「跳过权限」，写成 `asks_first: false`；这样开着的，清单那一行和窗口标题上一直写着「跳过权限」。应答 `{ok, id}`，带 `joined: false` 的是那台 DSH 开成了、没接进网络，在这里说不了话。文件夹、工作区放不放行由节点核，市场照它列的原样还回去。只认市场属主本人在页面上亲手点的，走上面那份委托，别的回 403 `owner_voice_by_hand`；头一次从一个浏览器办，那台同样弹框对短码。一个 `request_id` 只开一个：答复丢了、走开又回来的，拿原来的编号再问，不会开出两个。选到哪、写到哪记在本机浏览器里（`wm.open`，`web/src/open-draft.ts`），没开成、刷新都还在，按登录的人分，退出登录清掉。从网页上开的会话没有自己的窗口，动手前问的那一步在市场里答：它那一行带着 `asks_first`（问不问）、`folder`、`permits`（几步：命令、要改的内容原样，太长只给了一部分的带 `cut`，和能怎么答），`POST …/permits {node, session, key, option, request_id, own: true}` 答一步，已经过去的回 409 `gone`。页面上看不见的、会把字倒过来的字符写成编号：批的就是看到的。它停下来让他选的几题走同一个地址：`POST …/permits {node, session, key, answers, request_id, own: true}`，`answers` 一题一项 `{id, selected: [选项的原文], custom?}`，一次交齐，`selected` 空着又没有 `custom` 的是跳过；DSH 自己的会话只收这一种。答上了回 `taken: true`；问了没停手、正忙着的回 `taken: false, delivered: "queued"`，写了 `until: "turn"` 的是手上这一轮完了才看到。页面点一下先留五秒撤回，快到点的马上交；选到一半的只留在这一页的内存里。命令、文件内容、文件夹、关掉的会话叫什么，不进市场的库和日志，也不给智能体的 `session_list`，那里只写等属主批几步。 |
| 换模型和思考等级 `/api/node-sessions/model` | 节点自己的 DSH 会话，「发出」旁边写着它在用哪个模型、想到哪一档，点开就能换，菜单是 DSH 官方的组件（A2A-NET 0.8.30 起）；别的电脑上开着的 Claude Code 见下一行，再别家的只写着在用哪个，悬停写着去哪里换。`GET …/model?node=&session=` 回 `{ok, current?, models: [{provider, id, name, efforts, defaultEffort?}], missed?}`：没有 `current` 的是还没选过，跟着那台的默认；只列 `WM_SESSION_MODEL_PROVIDERS` 放行的那几家，一个都没列出来的，`missed` 写着那台说没应答的是哪几家。`POST …/model {node, session, provider, model, effort?, request_id, own: true}` 换一个，应答的 `current` 是那台换完以后读回来的，页面只写它；没放行的那几家回 403 `session_model_provider`，不往节点发。换了从它下一次请求起生效，在干活的也算，那台以后新开的会话也用它，页面照实写。只点了模型的，思考等级不跟着变，那个模型没有这一档才用它自己的默认。一个 `request_id` 只换一次，答复丢了的拿原来的编号再问。看和换都只认市场属主本人，走他亲手办事的那一份委托（`session.owner-voice`、`session.model`、`session.reset` 三样，管一年，能单独吊销）。还没开通的，旁边写着「开通换模型」：点了用 `POST /api/node-sessions/pair {use: "hands", action: "start", node}` 向那台要，应答带要对的短码 `code` 和那台自己的页面地址 `url`，他在那一页上点「允许」，市场拿 `{use: "hands", action: "poll", handle}` 去领，领到就开通。同一趟里还要两样：看会话文件夹里的文件（`use: "files"`，范围 `session.files`），和看会话的那一份（`use: "sessions"`，两个月内到期的、以前配的没记几时到期的才要，续到一年）。`GET /api/node-sessions` 的每个节点写着 `hands`、`files` 开通了没有，`until` 是看会话那份管到几时。十分钟没点就作废；要得太勤、那台上等着点的满了回 429；那台版本旧、给不出的回 409 `owner_hands_node_version`；在那台上收回了的回 409 `owner_hands_refused`，页面又回到「开通换模型」。 |
| 给别的电脑上开着的窗口换模型 `/api/node-sessions/model` | 开在另一台电脑上的 Claude Code，「发出」旁边的写法、点法和上一行一样（A2A-NET 0.8.49 起，行上的 `can` 里有 `model`）：由那台的程序替他在窗口里选，清单是那个程序自己的几个模型，`WM_SESSION_MODEL_PROVIDERS` 不管这里。还换不了的，按钮照样写着在用哪个，点开写为什么（`cannot.model`：`older` 要等那台升级，`dialog` 先答了窗口里那道题）和现在就要换该去哪（它自己的窗口里打 `/model`）。`GET` 的 `current` 多一个 `name`，带着是哪一版，没有 `effort` 的是那台还没说在用哪一档，写「默认」；`touches` 是换了还动到什么（`new` 那台以后新开的会话，`open` 别的开着的窗口，空的就只有这一个），点之前连同「换模型的话，下一句会把整段对话重新读一遍，慢一些、多用额度」写在菜单里。`POST` 的应答多一个 `was`；它在忙的时候还有 `from`（模型从手上的下一步起用新的，思考等级最晚从下一轮起）。只收市场属主本人亲手点的，走他本人说话的那一份委托；头一次从这个浏览器去换，和说话一样回 409 `browser-asks`，在那台电脑上点了「允许」自己换好。没换成的：409 `window` 带 `why`（那个窗口这会儿动不了）；409 `no-model` 带 `why`（换不了，同 `cannot.model`）；503 `model-unconfirmed` 键按了、没读回来，页面不说换了也不说没换，马上再问一遍；那台还没升级的回 409 `session_model_node_version`，不算那份委托收回了。 |
| 原地重置 `/api/node-sessions/reset` | 节点自己的 DSH 会话，标题栏上有「重置」（A2A-NET 0.8.30 起）：清空它的记录，编号和名字不变，最近几轮写成一份交接留给它，原来的全文在那台上另存一份。点了先看，不动它：`GET …/reset?node=&session=` 回 `{ok, can: true, turns, messages?, keeps?, queued, schedules, goal?, model?, permission?, plan?, stopped?, last?}`，小窗照它写清空几轮、留给它什么、哪几样照旧；现在不能重置的回 `{ok, can: false, code, why?, said?, last?}`，写明为什么、怎么办。挂着在用的定时、那台的 A2A-NET 又没到 0.8.49 的，那台每次都停在核对定时那一步，再点也一样：看的时候回 `code: "schedules"`、写明挂着几个，点了回 409 `session_reset_schedules`，不往那台送；它在干活的时候那台不说有没有定时，先问一声那台的定时清单，免得他停下这一轮才发现还是重置不了。升级了自己放开。`POST …/reset {node, session, queue?: "keep"|"drop", request_id, own: true}` 开始，当场只回一个编号 `operation`。有话排着没读的，要说清放回去还是撤掉，两样各有一个按钮；没说的那台不做，回 409 `queued`。办到哪一步看 `last.step`：`words` 收起排着的话、`log` 清空记录、`back` 放回去、`done`、`failed`，页面一秒看一次，最多三分钟；关掉小窗、换一个会话，那台照样办完。没放回去的几样在 `last.missing` 里，能再说一遍的点一下放进输入框，由他自己发。备份的那个会话核对过、又删掉了的（`last.backup_deleted`，0.8.49 起），写明全文在那台重置插件自己的文件夹里。一个 `request_id` 只重置一次，答复丢了的拿原来的编号再问。没办成的写明那台说的为什么，它写的「请重试」不照搬；和上一次卡在同一处的，给他「在 DSH 打开」。在干活的先停下这一轮；它问过、还没答的，小窗里先说一声：清空以后不再列。看和做都只认市场属主本人，走换模型那一份委托里的 `session.reset`，没开通的点了先开通；那台版本旧的回 409 `session_reset_node_version`。目标写的什么、没放回去的是哪句话，只在答复里给他，不进市场的库和日志。 |
| 会话改名 `/api/node-sessions/rename` | 会话标题旁出现「改名」只在这一行 `can` 含 `rename` 时显示（老版本节点不显示，也不摆灰按钮）；点开就地改，回车或点「保存」提交，Esc 或点「取消」保留旧名。`POST /api/node-sessions/rename {node, session, name, request_id, own: true}` 只认登录着的市场属主本人同源页面亲手点（匿名 401、非属主/只读/跨站/非 `own: true` 403；走属主本人的 `owner-voice` / `owner-hands` 委托，别的电脑上的会话自动附浏览器标识）；名字去控制字符与两头空格，空或超 100 字回 400 `name_invalid`；同一 `request_id` 重复送只改一次。应答 `{ok, id, name, shows: "now"|"reopen", replayed?}` 以节点实际存下的 `name` 为准，立即同步刷新窗口标题、左侧清单与首页卡片；`shows: "reopen"` 时提示「那边的窗口要重开才看得到新名」；改失败保留旧名并写清原因；审计日志不记新名字原文。 |
| 看会话写着的文件 `/api/node-sessions/files`、`/api/node-sessions/file` | 会话的回话里写着的文件（链接、反引号里、光写着的名字、贴着的图），点一下在右边打开看：清单上那一行的 `can` 里有 `files` 的才点得开（A2A-NET 0.8.39 起；别的电脑上报来的会话 0.8.40 起，那台的上报程序带上 `--files`）。图、排好版的 md、网页、Excel 和 csv、PDF、代码由 DSH 官方的文件预览画（`@deepseek-ai/dsh-client-ui-sidebar-documentpreview`），Word、PPT 还看不了；只能看，没有下载。它用 DSH 的交付工具交出来的（0.8.40 起节点会报 `deliverables/presented`），那一轮下面一张一张摆成官方的交付卡片（`@deepseek-ai/dsh-client-ui-deliverables`），点了也在右边打开；回话里只写了名字的，认成它这一轮写过、交出来的那一个。挤成一行的 JSON 排开了看，一行超过两万字的截短，都写明。`GET …/files?node=&session=&path=&at=` 先问是什么：文件回 `{ok, kind: "file", path, folder, bytes, at, type, full, version, sealed?}`，文件夹回 `entries`；`GET …/file?…` 给字节。`path` 照会话写的原样递，`at` 是写着它、交出它的那一条的 `seq`：落在哪、给不给看由节点照那一条定。一次最多看 20 MiB，取得慢的写着取到多少，没取全的当没取成。两份委托都只能看，各管一年，各自能单独吊销：平常是 `use: "files"`（范围 `session.files`），只有会话文件夹里的；文件夹外面、它在回话里亲手交给他的，头一次点到才另要 `use: "handed"`（范围 `session.files`、`session.handed`），要法同上面的「开通换模型」。只认市场属主本人登录，管理口令、个人令牌、智能体令牌、本机命令行都不行，也没有配给别人的地方；名字像密钥、口令的回 403 `sealed`。内容不进市场的库、缓存和日志，日志只记谁、几时、哪台、哪个会话、哪个路径。文件是会话写的，不可信：接口一律按附件给；网页画在两层隔离框里（不加 `allow-same-origin` 与顶层跳转），拿不到市场的登录和存着的东西、换不走市场这一页；联网的图、脚本、样式、字体、媒体、取数、嵌页和交表单都放开，点外链在新标签页打开，页内 `#锚点` 照旧在框里跳，指向旁边文件的相对链接在右边打开；市场是 https 时网页里的 http 内容由浏览器拦截并写明提示；旁边的样式和脚本带得上；md 里站外的图不取，写成一句。没看成的写明为什么，旁边给一个能点的。 |
| 智能体替属主拟好的话 `/api/node-sessions/drafts` | 登记过的智能体都能用自己的 MCP 令牌调 `session_draft_put {session, text}`，不用申请，把拟好的一句放给某个会话；`session` 写命令行里看到的编号就行，在哪台市场自己找，找不到的写明哪几台没应答；市场属主打开那个会话就在输入框里看到，上面写着是谁拟的，可以改，点一次「发出」才送到节点，按他本人说的算。谁拟的照令牌认，自报的名字不看。它只能放、用 `session_draft_list` 看自己放的怎样了（发没发、改没改过、算不算他本人说的）、用 `session_draft_withdraw` 收回自己放的，没有替他发的工具。`GET /api/node-sessions/drafts` 列在等他发的，`POST /api/node-sessions/drafts {id, action}` 是不用了（`drop`）和点错了要回来（`back`），两样都只给登录着的市场属主，管理口令、个人令牌、智能体令牌、本机命令行都不行。发出去走上面的 `POST …/messages`，带上 `draft`：先占住再送，两处同时点只发一次，没送成就放回去等他再点；已经收回、过期、发过的回 409 `session_draft_gone`，这一下不发。看不见的字符（零宽、换方向这类）一律不收，他看到的就是发出去的。写了 `title` 的是一件请他办的事，进他首页的「要你动手」，一个会话同时最多两件（409 `session_draft_session_full`）：`advice` 推荐哪样（必填，没写回 400 `session_draft_advice_required`，让它自己先想一遍）、`why` 为什么、`by` 几点前（带时区，过了自己收起）、`link` 去哪点或者 `steps` 怎么做、`answers` 最多三个能点的回答（按钮写 `label`，点了发 `text`；`text` 和 `answers` 只能给一样，都不给就是一个「办好了」）。他点了第几个走 `POST /api/node-sessions/drafts {id, action:"pick", answer, request_id}`，也可以带 `own` 和 `time_zone`：发的是放的时候存下的那一句，不认请求里的字，先占住再送；末尾另起一行写着「（首页卡片，某某放的，本人点的）」，收话的会话看得出这句是谁拟的，`GET` 给页面的 `text` 就是会发的整句，已经带着这一行；不是亲手点的、那台不认他本人的话的，没有「本人点的」；那个会话在市场里说不了话的，答复记在这一份上，回 `delivered: "kept"`，放的人用 `session_draft_list` 读 `picked`。三天没发的过期（写了 `by` 的照 `by`），再过三天正文清掉。收回了的草稿，他没动过就从输入框里拿走，改过就留着；放着哪一份记在本机浏览器里（`wm.draft.<会话编号>`）。 |
| 智能体用自己的名字进会话 `session_list` / `session_read` / `session_say` | 三个 MCP 工具：看各节点上有哪些会话、停在哪、在等什么（三天没动过的只写有几个，用 `find` 找得到）；一页一页读一个会话；对它说一句，睡着的叫醒，在干活的现在插进去（写 `how: "queue"` 才排在它这一轮后面）。一次应答最多装 56 KB，装不下的留给下一页，会话里的话不在市场留底。一页里每条最多四千字，写着 `cut` 的把它的 `seq` 写上再读一次，给的是这一条的全文（最多六万字；一次装不下的带 `next`，写进 `from` 接着读）。**只有登录着的市场属主给得出去**，系统管理员、管理口令、本机命令行都不行（回 403 `owner_gives_session_tools`），收回谁都可以。是谁照令牌认，登记或授予在等节点的时候被收回的，内容不交出去、话不再发。说的话在节点上记成代办，写「<名字>（智能体）」，从不算属主本人说的；改目标的 `/goal` 回 409 `owner_voice_by_hand`，停会话、重置、换模型、看文件、答选择题都没有工具；别的机器报来的会话只能看（409 `session_say_mute`），属主本人给它打开了「某某可以对他说话」的除外，见下一行。名字是登记时写的 `display_name`（`POST /api/mcp/sessions`，24 字以内，不写就用会话名；草稿上也写它）。一个登记十分钟最多说 30 句（429 `session_say_too_many`）。每一句先记一笔再发，属主用 `GET /api/node-sessions/says` 看谁几时对哪个会话说了什么、送到没有（`before` 往前翻，一次 100 条，原话留 30 天）。没等到节点答复的回 `session_say_unknown`，照原样再说一遍不会送两遍。认得出样子的令牌、私钥、密码给智能体时遮住；写法认不出来的遮不住，所以只给信得过的登记。 |
| 让一个智能体对别的电脑上的窗口说话 `POST /api/node-sessions/lets` | 别的电脑上开着的 Claude Code、Antigravity，只收市场属主本人亲手说的话。部署写了 `WM_SESSION_SPEAKER`，会话页每个这样的窗口标题栏上就有「让某某对他说话」，默认关，按会话一个一个开（A2A-NET 0.8.49 起，行上的 `can` 里有 `lets`；开不了的照样看得见，点了写为什么，`cannot.lets`：`older` 要等那台升级，`off` 那台停了「替你打字」，`lost` 那台断了，`ambiguous` 会话号重了，`window`、`exited`、`access` 是那个窗口这会儿打不进字，`no-entry` 是那个程序不从外面收话）。`{node, session, on, request_id, own: true}` 只收他在页面上亲手点的，管理口令、个人令牌、智能体都不行；头一次从这个浏览器开，和往窗口说话一样要去那台点「允许」（409 `browser-asks` 带短码，页面自己接着问）。已经开着的又点一次「开」，什么都不动，它排着的几句不丢。开着的，指定的那个智能体用 `session_say` 说得进去，别的登记名照旧 409 `session_say_mute`，没开的 409 `session_say_shut`。两道门都开着才算：市场记一行（`session_lets`，只有编号、谁开的、几时开的），那台自己也记着，说话时用的就是他开它的那一份授权，写明说话的是那个智能体、不带他的浏览器。那台在最前面固定接一行，写明是谁发来的、不是属主本人说的；会话页把这一行收起来，记录里写「某某（智能体）」，排着的写「某某发来的」。它只能说话、撤回自己排着的那几句（`session_say` 带 `recall`）；「/」「!」开头的命令不送（422 `session_say_command`）；那台没接的，给它的是一句中文：为什么、接下来怎么办，看不出收下没有的回 `session_say_unknown`；要点「允许」的框、答题、停、换模型、重置、改名照旧只认他本人。关：市场这道当场就关，再叫那台一起关、把排着的撤下来，应答写着撤下几句、几句来不及，几台电脑都报着它、只有一台没应答的也写。没跟着关的写 `late`：`machine` 有一台电脑没应答，它一连上先关再办别的；`lapsed` 开它用的那份授权已经收回，那台自己关、自己撤；`node` 是别的。市场下次读到它的清单，那台还开着就再去关一次，这会儿行上写着那台还没跟着关。说话时那台答没开着的（在那边关了，或者他换过、收回了授权），市场这道也当场关上，页面上不再写着开着。应答的清单里 `lets` 是那个智能体的名字，行上的 `lets: {on, at?}` 是开着没有。开关、每一句都进日志，不带原话 |
| 一台机器上设了哪些定时 `GET /api/node-sessions/schedules?node=<节点>` | 只给市场属主本人，管理口令、个人令牌、智能体都看不到。走他本人说话的那一份委托（没开通的 409 `owner_voice_refused`），问的是那台的 `GET /__dsh_a2a/user/schedules`（A2A-NET 0.8.37 起，再早的 409 `node_schedules_node_version`）。回 `{now, total, unread?, schedules}`，每条写标题、在用还是停着（`status`：active、paused、ended）、是不是正在跑（`running`）、多久一次（`rule`）、送进哪个会话（`target`、`session`、`session_name`，那个会话收起来了的有 `archived`）、下次上次几时（`next_at`、`last_at`、`last_due`）、几时动过（`updated_at`）。时刻都是毫秒，`now` 是那台自己的钟，晚没晚照它算。定时要说的那段话不给。一次最多两百条，没列全的看 `total`；写法那台或者市场看不懂的有几条，写在 `unread`。那台没装定时、装的版本不对 501 `no-schedules`（`why`：absent、version），这次没读成 502 `schedules-failed`。只看，没有开关：停、开、改，照旧去那台的 DSH |
| 智能体总结属主的经验 `owner_choice_list` / `owner_lesson_list` / `owner_lesson_write` / `owner_lesson_judge` | 四个 MCP 工具，**只有登录着的市场属主给得出去**（和进会话的工具同一条规矩），是哪位属主给的，读到、写进的就是谁的；给的人不再是属主，立刻用不了（403 `owner_lesson_giver`）。`owner_choice_list` 从旧到新读他做过的选择，看不出取舍的写明为什么（点了推荐的、跳过的、点了不用的）。`owner_lesson_write` 把几次选择写成一条：什么情况、怎么办、哪种事、碰哪类东西、在取舍什么；出处至少两次、是两件不同的事，每次写凭哪一句，那一句要原样出自他选的那一项或者他写的字（409 `owner_lesson_quote`）。刚写成是试用；`owner_lesson_judge` 拿他后来的选择判，两件别的事一致转正式，有一次不一样就停用，停用了只收前提更窄的一条；试用的两周没碰上先收起来。碰到写业务系统、对外发送、花钱、删除、授权、登录的，只把推荐排到前面，仍由他本人点。`owner_lesson_list` 给的每一条都带 `how`：正式的照做，写系统、外发、花钱、删除、授权除外；他当下说的话优先。智能体自己改不了档位，他删掉过的那一类不能再写。 |
| 经验库「我的经验」 `GET /api/knowledge/lessons`、`POST /api/knowledge/lessons/:id` | 只给登录着的市场属主本人（管理口令、令牌、跨站、别的人 403，没登录 401）。每一条写着在哪一档、现在怎么用、出自哪几次选择、后来几次一致，点得到「我的选择」里的原件。`{ "removed": true }` 删掉一条，`{ "removed": false }` 放回来，放回来还是原来那一档。没有改内容、改档位的口子。 |
| 市场页确认节点决策卡 `POST /api/a2a/decision-cards/decide` | 只认本人的同源登录（管理口令、系统管理员、个人令牌、本机命令行都不行）：市场属主确认总工、观察者的卡；任何启用的人确认自己助理提的卡——卡投给了他、来源席位此刻仍分给他并标着他的助理才算，`WM_ASSISTANT_SEAT_MARK=off` 时这条路关闭。请求体 `{key_fingerprint, team, card_id, rev, option, note?}`，前四项取自「关注」条目的 `detail.confirm`（节点配了决卡委托、且看的人能确认这张卡才有）。市场现读节点上的卡，版本和内容对得上才发「选这一项」；定没定以节点推回来的为准。没收到节点结果回 502 `node_decision_unconfirmed`，到节点上核对，不要直接重试。 |
| 决卡委托配对 `POST /api/a2a/decision-cards/pair` | 用法同上面的会话配对（`start` 带 `peer_id`，节点属主确认短码后 `poll` 带 `handle`）。另一份委托，动作范围只有 `team.read`、`decision.decide`，和席位会话那份互不影响。没配的节点照旧到节点上拍板。 |

名片上声明的能力（`canvasMemberProvenance`、`progressReceipts`、`teamRoster`、`directedSeats`）各有一个开关，见上方环境变量。
要让 superagent 团队接市场派的工，节点侧怎么配（把市场加成团队画布的远端成员等）以上游的
[superagent-market-team.md](https://github.com/NelsonLongxiang/dsh-open-a2a-net/blob/main/docs/ops/superagent-market-team.md) 为准。

冒烟：`node scripts/a2a-smoke.mjs`（裁判是上游的 `verifyCard`，取上游检出的 `src/card.ts`，缺省找同级目录的 dsh-open-a2a-net，CI 里钉了提交）；
契约联调见上方「快速开始」里的 `contract-upstream-test.mjs`。

> 沿革：2026-10-23 曾有一版「peer 宿主」（打开开关时另起一个上游 Cordis 宿主、经桥接脚本收发，另占两个端口），
> 同日由 `b41fff7` 改成现在的单进程官方子路径做法，那一版的桥接脚本、`/api/a2a/peer*` 路由和相关环境变量都已删除。

### 信任模型与远程写面（主人裁定 A，2026-10-23）

**管理员**（属主 2026-11-02 裁定，撤销 #292 M1「管理写只认控制面」）：满足任一即为管理员——
- **管理员口令**：请求头 `X-Admin-Token`。`设置` 页，或侧栏底部自己名字里的「管理员口令」输入（口令只存本标签页 `sessionStorage`，离开页面即清）；库存**加盐**哈希 `salt$sha256(salt+口令)`，settings/导出出口一律剔除该键。优先级：启动环境 `ADMIN_TOKEN` > 页面设置值 > 无。首次设置限本机（CLI 或本机同源页面）或站内管理员；改/清要带当前口令或站内管理员。
- **站内管理员登录**：登录的人持有生效的 owner 授予（属主，完整的管理员）或 admin 授予（系统管理员，只在非业务域算管理员）即为管理员，不需另输口令；每次请求现查授予，收回、过期、停用下一个请求就不算。身份来源自己说「是管理员」一律不算（Odoo 认人 2026-11-17 已下线）。
- 浏览器发来的管理写（带 `Origin` 或 `Sec-Fetch-Site`）在业务面即可做，但必须同源：跨源 `Origin` 或 `Sec-Fetch-Site: cross-site` 一律 403（市场会话 cookie 是环境凭据，防跨站借用）。
- 持口令时使用页/驾驶舱不内嵌 `/go/`、离开市场页面即抹掉口令（#292 M4 止血保留）。
- **可选独立管理端口**：`WM_CONTROL_PORT` 显式给端口才开（缺省不开）；开了时它不提供 `/go/`、`/sop/`、`/apps/`、`/mcp`、`/openapi.json`、`/api/mcp-rest/*`、`/a2a/*`（404），响应带 `frame-ancestors 'none'` 与 `X-Frame-Options: DENY`，管理写规则与业务面相同。
- 本机 CLI（回环直连、**不带** `Origin`/`Sec-Fetch-Site`、**没有** `X-Forwarded-For`/`Forwarded`/`X-Real-IP`）照旧免口令；逐路由自带 `adminGuard` 的写接口仍要口令。同机反代转进来的请求按远程处理。Node 自带 `fetch` 只发 `sec-fetch-mode`，按 CLI 算。
- web dev（vite 5173）：**默认关闭**；只有显式开启（`pnpm dev` 自带的 `--dev-origin` 启动参数，或 `WM_DEV_ORIGIN=1`）时，Origin 为本机 dev 源且本机直连的请求视同同源（仍要口令）。生产 `pnpm start` / 容器不开。
- **远程节点**（非 loopback）：写请求只放 `/mcp`、`/api/mcp-rest/tools/<name>` 与 `/api/mcp-rest/apps/<slug>/files[/<name>]`（路由内凭会话令牌鉴权）、`.well-known/agent-card.json`、`/a2a/direct`，以及**自产台数据/文件面**（`POST /api/apps/<slug>/data`、`/files`）——应用层写与发布面同口径（远程浏览器提交表单不会被 403）。
- 管理写（`/api/mcp/*` 会话令牌、SOP 绑定、工作台 CRUD 等）一律要管理员（口令或站内管理员），否则 403。

**门户按台访问范围**（仅外部工作台）：`access=all` 沿用登录门既有要求；`admin` 只许本机CLI、有效管理员口令/口令登录或经现有身份服务核定的管理员；`listed` 另许名单里的人。`access_logins` 写 `user:<主体>`（不带前缀的按 `user:` 算），按市场会话认出的主体匹配；Odoo 下线前登记的 `odoo:<登录名>` 项照旧按查看人主体名下保留的历史 Odoo 身份去对，不凭同名猜测，新写入不再收 `odoo:`（新建台拒收，改台只许保留原有的）。HTTP 与 WebSocket 在解析上游、注入凭据之前共用同一判定；拒绝403（WS断开）且上游零命中。自产台/SOP仍有直接入口，只许all，不能把此门当台数据的actor-scope。

带Bearer/Basic、Cookie池或敏感URL查询参数的外部台未显式给范围时默认admin。升级加列的一次原子迁移会把存量带凭据外部台收紧到admin（日志只列台号）；原来能打开的普通用户可能被拒。部署前须由管理员审存量台清单、确认迁移影响、按需在市场页面配置名单；本PR和测试不授权运行生产迁移或放宽真实访问。显式all视为管理员选择；清掉凭据不会自动放宽。新建/更新与策略写入同事务，失败整体回滚。

MCP仍拒auth、cookie_set_id、access、access_logins写入，带凭据台不能经MCP改地址；同一地址和纯元数据更新保留。导入整批预检访问范围后同事务写，非法名单不跳过、不降级成all。新增启动行`market.workbench-access-validate`核非法范围先于URL准入被400拒绝；校验变异后准入403也不算通过。

**主体**：登录认出的人要对到一个主体上才算数。主体是「谁」的那一张表（`principals`），五类——人 `user:<名>`、席位 `seat:<名>`、台 `app:<slug>`、系统 `system:<名>`、外部节点 `node:<团队>`；不是人的主体必须有责任人。现在只有「人」在用，其余四类只建好了结构。
- **外部身份**（`principal_identities`）挂在主体上：提供方 + 对方的用户标识唯一，一个主体可以有多个。现有登录认出一个人时，第一次见到就建一个 `user:<登录名>` 和一条外部身份，之后都是同一个主体。留痕里的旧写法 `odoo:<登录名>` 就是这条外部身份（提供方 `odoo`、标识是登录名），历史记录不用改。
- **等待页**：登录门开着时，登录是成功的（提供方认出了人）、却停用了或还没对到主体的人要页面，给一张「等管理员处理」的页（403），写明登录成功了、要管理员处理，不送回登录页；停用和没对到是同一页、逐字节相同，不透露是哪一种；页上不带任何数据，接口照旧 401。没通过提供方认证的照旧跳登录页。登录方式的回调（飞书、认证中心）里被拦的也是这一页，但站上还有别的登录方式时，只说「这种方式进不来」，并照按钮上的字指回他平常用的那一种（比如「账号密码」），带一个「回到登录页」的按钮：第一次点「用认证中心登录」的人多半有站内账号，那一种照常能用。写什么只看站上配了哪几种登录方式，和来的是谁无关。
- **停用**是本地动作：停用一个主体，所有认人的入口立即不认它——登录门、`/api/auth/viewer`、管理员认定、统一待办读权、SOP 运行读授权、交给扩展的认人；恢复之后立即照常。提供方的回答可以缓存（管理员认定和登录门各 30 秒），主体停没停用每次现查，不进缓存。共用数据目录的多个实例同样立即生效，重启不丢。
- 标识已经被别的主体占着、这个外部身份却没绑定：不自动认领（那等于让一个外来账号顶替已有的主体），登录不认，要管理员处理。不管经哪个登录提供方，这样被拦的人都进待对接清单（`GET /api/principals/pending`，「关注」的待对接来源也看得到）：只记提供方、对方的用户标识、显示名、邮箱、为什么在清单上和最近一次来的时间，同一个人反复来只有一条，再来时没带邮箱、显示名就留着原来的，保留 30 天；停用的不进（那不是待对接）。原因有两种：`unbound`（对不到主体，管理员对接一次）；`bound-to-non-person`（这条外部身份绑在席位、节点这类非人主体上，不能拿来登录，对接会 409，要先解绑那条外部身份；「关注」里这一条不给对接的答法）。「占着」按规范化之后的值比，规范化用 Unicode 的 NFKC_Casefold（完整大小写折叠加 NFKC，去掉零宽一类的默认可忽略字符；不用土耳其语规则）：只差大小写（含 ß、ẞ、SS）、全角半角、连字、夹零宽字符的写法算撞上，同样不认、不另建（表上按规范化值建了唯一约束）；只拒不并，原值照存。`scripts/principal-fold-test.mjs` 在全部码位上对照 Unicode 的派生属性核对它。
- **管理接口**（都要管理员：本机 CLI、口令或站内管理员）：`GET /api/principals` 列出全部主体和各自的外部身份；`POST /api/principals/disable`、`POST /api/principals/restore`，请求体 `{"id":"user:<名>","reason":"…"}`，行上记下最近一次是谁、什么时候、为什么。管理员不能停用自己。口令和本机 CLI 不是主体，停不掉，留作应急。
- **对一次外部身份**（都要管理员）：`POST /api/principals/bind` 请求体 `{"provider":"…","external_id":"…","principal":"user:<名>","create":false,"reason":"…"}`，把一条外部身份绑到一个启用的人身上，`create: true` 时目标不存在就新建这个人；`POST /api/principals/unbind` 请求体 `{"provider":"…","external_id":"…"}`。已经绑在别处的（含等价写法）不能直接改绑，要先解绑；管理员不能动自己名下的绑定。变体写法先登录、把本人挡在外面的：先解绑旧写法，再把新写法绑到原来的主体上。每次绑定、解绑写一行日志。**历史 Odoo 身份只读**：`provider` 是 `odoo` 的新绑定，`bind`、`bind-batch` 一律 400（`reason: retired`），登录时也不会自动建；库里已有的照旧用于对回旧记录，可以解绑（清理用，留痕带 `retired: true`），解掉之后绑不回任何人。
- **规范化依赖 Node 自带的 Unicode 数据**：已经分配的字符，折叠和规范化的结果按 Unicode 的稳定性承诺不会变；换 Node 版本时只有新分配的字符可能变。库里存的规范化值不重算，所以换版本不会让启动撞唯一约束；极少数情形下（登录名里有新分配的字符），撞名检查会多拦或漏拦一次。
- **市场自己的会话**：用飞书等「登录方式」登录之后，发一个市场会话（cookie `wm_session`，库里只存哈希）。**一次登录持续保持**：cookie 是持久的（Max-Age，HttpOnly、SameSite=Lax、Path=/、不带 Domain，https 时带 Secure），滑动续期——带着会话来的 `/api/` 请求离上次续期满一天就顺延到「现在 + `WM_SESSION_IDLE_DAYS`」并重发 cookie（同一个值），不超过登录时定下的绝对上限 `WM_SESSION_MAX_DAYS`；页面和静态文件的应答不续；浏览器标着是别的站点发来的（`Sec-Fetch-Site` 是 cross-site、same-site）不续。会话只存随机值的哈希，没有按启动生成的密钥，重启、重建容器、重新部署之后照样有效。续期只续还算数的会话，失效的续不回来。`POST /api/auth/logout` 注销即失效；改密码（本人改、管理员重置）之后这个账号的会话一律注销；收回授予下一个请求就没有那份权限（授予每次现查）；主体停用立即失效（认人时连着主体状态查），停用时这个人的会话全部注销，恢复之后要重新登录。请求同时带着市场会话和登录方式自己的凭据时按市场会话算；两边认出的不是同一个人时留一行痕（`source: identity`、`event: session-mismatch`，两边各认成谁），同一对会话只记一次。会话登录的人不是管理员（角色和授予在阶段六）。
- **站内账号**（`WM_LOCAL_LOGIN`，缺省开；设计见 [docs/local-accounts.md](docs/local-accounts.md)）：用户名加密码，不依赖任何外部系统。登录方式名 `local`，登录页显示「账号密码」：`GET /login/local?next=<站内地址>` 发起，送到本站的表单页 `/login/local/form?state=…`（表单只在一次真正发起的登录里出现；不许内嵌、不缓存、只许提交回本站，跨站提交 403），用户名和密码对了发一个一次性码（60 秒、用一次、绑着这次的 state）去回调，之后和别的方式一样对主体、发市场会话。密码只存 scrypt 的结果（加盐、带参数）；没这个人和密码不对同一句提示、同样耗时；连续输错 5 次锁 15 分钟，同一来源一分钟输错 10 次先歇一分钟（429）。**管理**（都要管理员）：`GET /api/local-accounts` 列出（不含任何密码材料，带对应主体和状态）；`POST /api/local-accounts` `{username, display_name}` 建人——建账号、新建主体 `user:<用户名>` 并绑上外部身份 `local/<用户名>`，应答里给一次临时密码；`POST /api/local-accounts/<用户名>/reset-password` 重置成新的临时密码；`POST …/unlock` 解锁。临时密码登录时先出改密码的一步，改好才进。**自己注册**（`WM_LOCAL_SIGNUP`，缺省 `off`，设 `approval` 打开）：表单页 `?view=signup` 出注册页，提交只建站内账号、不建主体，之后登录只给等待页（进待对接清单）；用户名占着（已有账号、已有同名的人）同一句「这个用户名不能用」；同一来源一小时最多试 5 次；等核准的到了上限（`WM_LOCAL_SIGNUP_PENDING_MAX`）注册暂停、回 503。这种账号只能经核准新建一个人，`/api/principals/bind`、`bind-batch` 不收（409 `self-signup`），待对接清单里带 `self_signup: true`。列表里这种账号 `pending: true`；`POST /api/local-accounts/<用户名>/approve` 核准（新建主体 `user:<用户名>` 并对接），`POST …/reject` 拒绝（删掉还没对接的账号；已对接的回 409，要停用走停用）。停用、恢复用 `/api/principals/disable`、`restore`。**本人**：`POST /api/local-accounts/_self/password` `{current, next}` 改自己的密码。**页面**：「谁能做什么」（`/access?tab=accounts`）的「账号」页签，管理员（含系统管理员）在这里核准、拒绝注册，建人（临时密码只显示一次）、重置密码、解锁、停用和恢复（要写理由）；不是管理员的打开只看到一句说明，不去请求。站内账号登录的人在用户卡里有「改密码」（`/api/auth/me` 带 `local_account: true` 时才出现）：填原密码和两次新密码，改好后这个账号的会话全部注销，回登录页用新密码再登。重置、改密码之后这个账号已有的市场会话一律注销。**站内管理员**：持有生效中的、范围是 `*` 的 `owner` 或 `admin` 授予的人就是管理员（不论用哪种方式登录）——`owner` 是完整的管理员；`admin` 是系统管理员，只在非业务域的管理接口上算管理员，看不到业务数据（事项、待办、关注、工作台数据等，见 `roles.ts` 的 `BUSINESS_DOMAINS`），whoami 另带 `system_only: true`；每次认人都现查授予，收回、过期、主体停用，下一个请求就不再是管理员。`/api/admin/whoami` 对这种管理员回 `via: "grant"`、`login` 是主体标识，留痕记主体（`user:<名>`）。任命走 `/api/grants`（`admin` 授予由属主放行）；第一个管理员用管理口令或本机命令行建账号并授予。
- **属主个人令牌**。按台与作用域签发，可用 `wm user` 从终端调用已有业务接口（含 `view get/versions/diff/rollback`、`datasets list`）。签发、使用和撤销见 [个人令牌](docs/owner-personal-tokens.md)。
- **飞书登录**（`WM_FEISHU_LOGIN=on`）：标准授权码流程，`GET /login/feishu?next=<站内地址>` 发起，回调 `/login/feishu/callback`。回调地址按 `MARKET_PUBLIC_URL` 拼，要和飞书应用里登记的一致。`state` 一次性、绑在发起它的浏览器上、10 分钟有效、按来源限额；`next` 只收站内路径。飞书应用的标识和密钥从凭据库里的一条（`WM_FEISHU_VAULT_ENTRY`）取，要部署方配了服务端主密码（`DSH_VAULT_PASSWORD_FILE`）才能无人值守读；库锁着时飞书登录回 503。认人用 union_id。还没对到主体的飞书身份：不自动建主体，停在「等管理员处理」，列进 `GET /api/principals/pending`，管理员用 `POST /api/principals/bind` 对一次，第一批上线可以用 `POST /api/principals/bind-batch`（请求体 `{"items":[{"provider","external_id","principal","create"}…],"reason"}`，一次最多 500 条，逐条给结果）。待对接清单只放对方的用户标识、显示名、企业邮箱和最近一次来的时间，30 天没再来的清掉；等待页对停用的和没对到主体的一模一样，不透露有没有这个人。打开 `WM_FEISHU_AUTO_BIND_EMAIL` 时，飞书企业邮箱和身份来源的登录名（按规范化之后）恰好对上一个启用的人、而且那个人还没有别的飞书身份，才自动绑，每次自动绑定留一行痕。
- **离职即时失效**：飞书事件订阅的请求地址填 `<MARKET_PUBLIC_URL>/login/feishu/events`，订阅「员工离职」`contact.user.deleted_v3` 和「员工信息被修改」`contact.user.updated_v3`，并配 Encrypt Key。Encrypt Key、Verification Token 放在凭据库同一条（`WM_FEISHU_VAULT_ENTRY`）的自定义字段 `encrypt_key`、`verification_token` 里。照飞书文档验签（时间戳 5 分钟内、`X-Lark-Signature`）、解密、核对 Token 和 App ID；验不过 401。同一个事件号只处理一次（多实例共用、保留 7 天）；记事件号和停用在同一个事务里，停用出错事件号一起撤回，飞书重推时照常处理。处理出错只回固定的 503（`event_unavailable`），内部原因只进日志。离职、被修改成离职、冻结、退出的人：停用他绑着的主体，每个入口立即不认，会话一并注销；还没对到主体的从待对接清单里删掉。配了租户时别的租户的事件不处理。
- **每日对账**：每天一次把绑在启用的人身上的飞书身份交给飞书查（`tenant_access_token` 加按 union_id 查人），状态明确说离职、冻结、退出的才停用；飞书出错、查不到的一个也不停用，只计数留痕。管理员可以手动跑一次：`POST /api/principals/reconcile`，请求体 `{"flow":"feishu"}`。**补不上的情形**：飞书那边直接删掉的人，如果「员工离职」事件也丢了，按 union_id 查回来是「不存在」，对账按查不清处理、不停用，每天留痕里的 `unknown` 会一直算上他。`unknown` 不为 0 就要人工复核：留痕的 `unknown_ids` 列出查不清的 union_id（最多 100 个），对着飞书通讯录核对，确认离开了由管理员手动停用（`POST /api/principals/disable`）。
- **认证中心登录（OIDC 依赖方）**（`WM_OIDC_LOGIN=on`）：`GET /login/oidc?next=<站内地址>` 发起，回调 `/login/oidc/callback`。授权码流程加 PKCE（S256），带 nonce；用 `code_verifier` 换 ID 令牌，按发现文档里的 JWKS 验签（只认 RS256、ES256），核 `iss`、`aud`（多个受众时 `azp` 必须是本客户端）、`exp`、`iat`（十分钟内）、`nonce`、`sub`；scope 要 `openid profile email`。人员主键是 `tenant_key:union_id`：ID 令牌里没有就去 userinfo 取，那边的 `sub` 必须一致；ID 令牌里没有名字时也取一次 userinfo 拿显示名和邮箱（只用 `sub` 一致的回答，取不到照常登录），只用来在待对接清单里认人；租户不符的只进待对接清单、不发会话。认证中心只登记了经入口网关的域名时，配 `WM_OIDC_CALLBACK_ORIGIN`：从别的站点发起的登录先跳到这个站点再发起（`state` 的 cookie 才落在回调那边），带 `hop` 到了还对不上就停在 400，不来回跳。`code_verifier` 和 `nonce` 按 `state` 用进程里的随机密钥算出，不另存：服务重启后正在进行的登录要重来。**停用推送**：认证中心把推送地址配成 `<回调站点>/login/oidc/events`。请求头 `X-OA-Event-Id`、`X-OA-Timestamp`（Unix 秒，和本机差 5 分钟以内）、`X-OA-Signature: v1=hex(HMAC-SHA256(events_secret, `${timestamp}.${原始请求体}`))`；请求体的 `id` 要等于请求头的事件号，只认 `type=user.disabled`，`principal_key` 必须等于 `tenant_key:union_id`。验过签就停用绑着这条外部身份的主体、注销他的会话，同一个事件号只处理一次；别的租户、别的事件类型回 200 不处理；验签不过 401；`events_secret` 放在凭据库那一条的自定义字段里，没有就回 503。**每日对账**：配了 `WM_OIDC_STATUS_URL` 才有，按 `principal_key` 逐个查，`found` 且 `active=false` 或 `banned=true` 才停用，`found:false` 和出错都按查不清、不停用；管理员可以手动跑：`POST /api/principals/reconcile`，请求体 `{"flow":"oidc"}`。对抗组 `node scripts/oidc-login-smoke.mjs`（本机假认证中心 `scripts/oidc-fake.mjs`）。
- **角色与授予**（阶段六 6b 建的结构，6b 这一步本身不改变任何人能做什么；之后 6d 的 `WM_JUDGMENT_ENFORCE` 打开的域按授予判，数据视图、经验库、事项、授予的放行等域也在自己的路由里认授予，见 [docs/judgment-legacy-differences.md](docs/judgment-legacy-differences.md) 的 L13、L19～L21）：角色是声明——平台的十个内置预设（`owner` 属主＝全部；`admin` 系统管理员＝系统域的读写管、各处的管理类，**默认不看业务数据**；`management` 管理层＝全公司的读写决定、不管系统；`member` 普通员工＝读、提需求那几个写、只限自己的事的决定；`guest` 访客＝空、授予必须有期限；`ai-staff` AI 员工＝读写、只授予非人主体、决定类永远无效；领域的四个只能带 `area:<领域>` 范围：`area-member` 领域成员＝看领域和规范、触发、验收，`area-spec` 定规范＝看规范、定规范，`area-lead` 领域负责人＝领域成员的全部加过目放行、改派、批接入，不含定规范；`area-report` 定报告维度＝看报告维度、定报告维度（建维度、发模板、复核、移生效指针、撤），和定规范一样单独授予（[docs/report-step1.md](docs/report-step1.md)）。带 `area:` 范围、覆盖定规范（含定报告维度）或负责人动作的授予只有属主起草、放行；领域还没有负责人（pending-lead）时只许属主起草负责人，放行第一位负责人后领域变 active，见 [docs/domains-step1.md](docs/domains-step1.md)），组织角色用仓库里的通用初始集合（`dept-member` 部门成员＝读写），或者 `WM_ROLES_FILE` 指的外部声明文件。内置预设不能被覆盖、不能改，只能复制成自定义角色；原来的 `dept-lead` 部门负责人随部门清退删了，库里留着的旧授予判定时跳过、什么都不给，起草回 422 `role_unknown`；预设的定义在阶段六切换之前不生效（放不放行照旧由各处的旧守卫决定）。权限按动作或按类别写，类别可以用 `domains` 圈在几个动作的域里；域分「系统」「业务」两张清单（`server/src/roles.ts`，进快照），每个已登记动作的域都要在其中一张，清单外新长出来的域算业务。范围通常不写、由授予给（`*`、`domain:`（授权域）、`dept:`（部门，标识要在部门表里）、`bench:`、`sop:`、`tool:`、`self`，另预留 `object:` 只存只比相等）。授予是数据：`/api/grants` 起草→提交→放行→撤销，状态只能往前走、每步留痕；不能给自己授予；管理员级的只有属主（本机命令行，或持有生效的 `owner` 授予的人）能放行；不是人的主体要有在职的责任人；决定类权限不给不是人的主体；到期自动失效。
- **自定义角色**（存库，校验和声明文件同一套）：`POST /api/roles/:id/copy {id, name}` 从任一角色复制；`PUT /api/roles/:id {name?, permissions}` 改（应答里 `affected_grants` 列出会影响的授予）；`DELETE /api/roles/:id`（有授予在用 409）；`POST /api/roles/:id/approve` 属主放行；`GET /api/roles/export` 导出成声明文件的格式。带来管理类或决定类权限的建和改要属主放行：口令管理员建的先 `pending`（放行前不能授予），改的先记成 `proposed`（放行前生效的定义不动）。从 AI 员工复制出来的不许带决定类。不能和内置预设、声明文件里的重名；声明文件后来用了同一个 id 或名字的，重启后以声明文件为准。每次建、提议、改、放行、删都留痕。都要管理员，放行只认属主。`GET /api/roles/matrix` 给「谁能做什么」的角色矩阵：角色 × 七大块（全景、事项与对话、关注、工作台数据、团队与 AI 员工、权限与角色、系统与节点，`roles.ts` 的 `BLOCKS`，每个动作的域归且只归一块）× 看/做/拍板/管理，格子取值 `all`（全部）、`scoped`（范围内）、`some`（部分动作）、`self`（只限自己的）、`none`（不能）、`na`（这一块没有这一类动作），另带卡片用的四句白话；服务端从角色定义算，前端不拼。`/api/auth/me` 认出了人时另带 `principal`、`display_name`、`roles`（当前生效授予的角色键、中文名、范围、是不是预设、来源 manual/migration、放行人）；口令、本机命令行、没登录时 `principal` 为 null、`roles` 为空。升级要注意的见 [docs/upgrade-notes.md](docs/upgrade-notes.md)。
- **判定与并行比对**（阶段六 6c，比对本身不改变任何人能做什么；切换见环境变量 `WM_JUDGMENT_ENFORCE`）：
  - 判定是 Cordis 事件 `judgment/judge`，按 bail 派发。内置监听器照六步判：主体停用→拒；动作没声明→拒；决定类而做的不是人→先问人；有覆盖的授予→允许，席位还要责任人也有；其余→拒。企业规则是另外的插件，挂在它前面。
  - 管理口令、本机命令行、本机页面、匿名是内置身份（`server/src/judgment-builtins.ts`）：权限按动作逐条列出，列的就是旧守卫今天放行的那些，进 `surfaces/actions.json` 的快照。管理口令另照管理员角色算，五个决定类动作登记为「代属主行事」。本机页面由匿名的清单推出来；登录认出来的人判不过时按匿名的清单兜底（匿名能做的，登录的人也能做）；少数比管理员更严的动作单独收窄（只有列出的身份能做）。
  - 旧行为里不合理的地方登记在 [docs/judgment-legacy-differences.md](docs/judgment-legacy-differences.md)，以后单独改。
  - 路由可以声明「状态码不代表授权」（`statusNotVerdict`，写原因）和按请求细分的动作（`refine`，比如带 `reveal=1` 的导出、任务中心台的发布），都进快照。
  - `WM_JUDGMENT_COMPARE=on` 时，每个请求应答结束之后算新结论，和旧守卫的结论比：
    - 401/403 是拒、2xx/3xx 是允许、404 不判、其余记「不确定」；
    - 声明了状态码不代表授权的不比；
    - 带跨站或别的站标记又被拒的记「被完整性门拦下」：同源门在判定之外、之前，切换时原样保留；
    - 只比报了动作的路由。
  - 比对记录：
    - 不一致按路由模式、身份类别、两边结论、命中规则合并计数，最多 1000 种；
    - 不记请求体、查询串、凭据和路径里的 id；
    - 记账攒批，应答之后异步写进单独的库文件 `judgment-compare.db`（不和业务库抢锁），写失败只计数；
    - 判定出错只计数，不影响应答。
  - 结果看 `GET /api/judgment/compare`。`scripts/judgment-compare-report.mjs` 把回放和 CI 脚本在比对打开时跑一遍，按域×原因出报告，另有按域×结果的汇总；`--from <比对输出.jsonl>` 不跑脚本，只汇总已有的比对输出（`WM_JUDGMENT_COMPARE_OUT` 的文件）；`--snapshot <GET /api/judgment/compare 的应答.json>` 拿接口里攒着的合计出同一张按域的表，再给 `--since <更早的一份>` 就只算两份之间新增的——生产上用这个，不用开 `WM_JUDGMENT_COMPARE_OUT`（那个文件每比一次加一行、不轮转），单测 `scripts/judgment-compare-snapshot-test.mjs` 核两条路出的数相同。零不一致的门槛有两道，都在 CI 里：`scripts/judgment-compare-zero-test.mjs` 跑全量回放；`scripts/judgment-compare-sweep-test.mjs` 让六种身份把每条 GET 打一遍、写面挑代表。
  - 迁移出来的授予来源记 migration：`GET /api/grants?source=migration` 列出，`POST /api/grants/revoke-migration`（只有属主）整批撤销。迁移只给 `member` 和（身份来源说是管理员的）`admin`，不给 `management`：`scripts/judgment-migration-test.mjs` 守住管理员被迁之后团队分配仍 403、认领仍走提议、数据视图仍进不去。
- 管不到的：按 run 发的读凭据、自产台查看凭证是不记名的，各有各的期限和吊销，不随主体停用失效；已经建立的 WebSocket 连接不会被掐断，新的请求和新的连接立即拒绝。停用是按登录名对的：身份来源那边把登录名改了，就是另一个人。
- **读要凭据**：`GET /api/apps/<slug>/data`、`/files`、`/files/<id>` 要本台的台令牌（`X-App-Token`，服务端出台页面时注入）、管理员（口令或管理员登录，同源）或本机命令行；沙箱页的下载链接和图片带不了头，认登录门签给本台页面的查看凭证（`wm_av`）。不满足一律 403，先于查台。远程 agent 读台数据走 MCP（`app_data_list`、`app_files_list`，可按台授权）。设计上，能打开某个台页面的人就能读这个台的数据（台令牌在页面里）；「谁能打开哪个台」和按人读另行设计。

## 设计 token（给 SOP 执行页与自产台）

唯一事实源是仓库根的 `DESIGN.md`。`node scripts/gen-design-tokens.mjs` 生成 `web/src/tokens.css`，即 `--wm-*` 变量。市场前端、SOP 执行页、自产台用的都是这一份。市场前端另有深色一套（`tokens-dark.css`，左下角切换），执行页和自产台只有浅色。

- **自产台**：在页面 `<head>` 里引入 `<link rel="stylesheet" href="/design/tokens@1.css">`。经市场门户（`/apps/<slug>/`、`/go/<id>/`）打开时是同源的。正文、状态、面与线只用 `--wm-*` 变量，不抄色值；可以另加自己的品牌色。完整示例见 [docs/examples/self-built-tokens.html](docs/examples/self-built-tokens.html)。
- **路径与契约**（DESIGN.md「CSS 变量契约」：**名字稳定、值可变**）：
  - `/design/tokens@<主版本>.css`（现为 `@1`）：推荐用这个。主版本内只改值、不改名，响应 `no-cache`，值更新后自动生效。
  - `/design/tokens@<完整版本>.css`（现为 `@1.0.0`）：精确钉版本，内容不变，可长期缓存。
  - 其他版本一律 404。改名或删名要升主版本，并保留旧名一个版本做别名。
- **SOP 执行页**（`/sop/<slug>/`）：服务端把同一份变量内联进页面，不另发请求。页面样式只用变量，顶栏用 `nav-*`（现在是白底：和市场侧栏同一组变量）。
- agent 可以经 MCP 工具 `design_standard` 读取 token 与页面模式。

## 目录

```
server/src/      （一个文件一行，按文件名排序；新文件只插一行）
  a2a-direct-sig.ts（/a2a/direct 入站签名校验：只从登记地址取卡·防重放·WM_A2A_DIRECT_SIG）
  a2a.ts（卡片/绑定/direct 准入）
  a2a/errors.ts（A2A 拒收原因表：错误码 → 中文原因与处理办法·公开计数的桶，对外同答的原因并桶）
  a2a/health.ts（`/api/health` 的 `a2a` 块：开关生效值、名片有效期、幂等窗口、出站积压、拒收计数·只出计数不出团队与地址·读数缓存 5 秒）
  a2a/peer-card.ts（对端名片：按投递的根地址取名片、上游 verifyCard 验签；投递时记下对端是谁、回执到达时用同一张名片验签名·不跟随重定向、5 秒、64 KiB）
  a2a/receipt-inbound.ts（席位的 A2A 回执入站：`/a2a/direct` 在签名校验和准入之前的窄分流——正文是回执、任务号是我们发出的、签名方是当初投递到的那台宿主，三条都成立才采信并写事件日志，事项照常推进；否则照原路，应答不变）
  a2a/decision-card-inbound.ts（团队的决策卡入站（观察者落地 T8）：`/a2a/direct` 上和回执、名册并列的窄分流——正文以 `[A2A decision-card] v1` 开头才走；只认绑定正文的 Sig3、对端登记表里钉住的公钥，卡上的团队要在签名宿主此刻有效的名册里；不合格的明确拒（401/403/400），不回落原路）
  a2a/reply-outbound.ts（市场回给团队的消息：人的答复与对席位消息的回复作为同一 context 的新任务发回；收下跟进后在 receipt-<跟进任务号> 上回结清回执（只用跟进的任务号，发不出去一直重试）；复用事件投递的发送函数、退避与签名）
  a2a/roster-stats.ts（团队名册入站的结果计数：收下、过期、不认、撞键、来源不是投递过的宿主、验签不过、名片没声明、超长、首行格式不对，各自的次数和最近一次的时间；给 health 的 `a2a.roster`，只出计数和时间、不出对端标识，进程内、重启清零）
  app-data-contract.ts（自产台数据契约：必填/枚举/格式/条件规则（含条件格式）/数组对象逐元素，POST 数据时服务端权威校验）
  app-data-read-scope.ts（#266 D1 首片：自产台列表与附件读取的只读内部 actor-scope 适配层，显式分离主体证据、请求目标与既有守卫裁决，原守卫允许且既有 getApp 成功后才关联稳定台实例，不改现行权限与外部响应）
  app-dl-tickets.ts（#266 §3.2 单文件下载票：页面侧发票/验票/用尽/过期，绑台与文件，与 MCP 的 download-tickets 是两件事）
  issuance-read-scope.ts（#266 D1b 首片：三条既有令牌/票据发行入口——属主个人令牌、席位换票与 MCP 附件短时下载票——的只读内部归属层，显式分离主体证据、目标与既有裁决，恒带 attributionOnly: true 且不记录凭据原文或磁盘路径，不改现行权限与外部响应）
  app-read-grants.ts（#266 D2a 纯内部层：自产台读面四元组只增授权账本、canRead/canIssue 纯判定函数与只增审计账本，显式拒绝 D1/D1b attributionOnly 归属记录并隔离读写发行与同名重建实例，不接路由、不改现行权限与外部响应）
  app-read-grants-shadow.ts（#266 把 canRead/canIssue 接进读守卫与三条发行入口的对照层，开关 WM_APP_READ_GRANTS_MODE，只计数不裁决）
  app-html.ts（出自产台页面 HTML：注入按台令牌，认得出的人在当前上架版本上再注入提交人票据；出票抛错页面照常不带票据，别的出错回到原样页面并计数）
  seat-messages.ts（事项对话里的席位消息：跟进不进「关注」，在事项页列出、带未读数；看过标已读、回复作为同一 context 的新任务发回）
  cockpit-access.ts（谁能建、改、删驾驶舱：本机命令行和管理员照旧；登录的人交给判定，管理层的预设点名了 cockpit.create / update / delete；写路由、读应答的 can.edit、/api/auth/me 的 can.create_cockpit 都问这一处）
  attention-answers.ts（「关注」各来源的答法：转给原路由的换算表——路径固定、id 核形状后编码、请求体只取这种答法要的字段；席位提问的答复、事项的验收和退回直接实现）
  attention-forward.ts（进程内把答复转给原路由：全局中间件和原路由的守卫照走，身份头原样、来源地址照抄，应答原样交回）
  attention-names.ts（「关注」条目的显示名 waiting_for_name、creator_name：在汇总那一层统一补，只给看的人本来就看得到的人的名字——管理员、本人、管理层、同在一个没撤的领域里的；别的给 null，席位、对端这些非人键给 null，MCP 会话给类型加名字）
  attention-providers.ts（「关注」的各个提供方：各来源用旧接口自己的守卫判可见性，只读地取数；阶段三搬完再挪回各域。报告治理的请求也是一个来源，谁看得到和确认入口同一处判）
  ask-mcp-tools.ts（上面两个 MCP 工具的声明）
  delegated-asks.ts（#1107 助理凭本人的代办委托（ask:answer）替本人回答团队的提问：MCP 的 ask_list、ask_answer 只给席位换来的会话，不能授给会话也不能申请；只认本人建的事、本人当下能答的；提问来自助理自己所在团队或认不出团队的不让代答；记在本人名下带 via: assistant；放行、验收、退回不在这里）
  delegated-tools.ts（#1107 只凭本人签的代办委托能用的 MCP 工具的总闸：回答提问、看事项进度；不看会话授予，不能授给会话也不能申请；启动自检在这里）
  delegated-work.ts（#1107 助理凭委托（work:read）看本人安排的事：MCP 的 work_list、work_get，只读；只认本人建的事，本人当负责人或持管理层授予看得到的别人的事不开给助理）
  delegated-create.ts（#1107 问二：work_create 凭当前有效的 work:create 委托代建事项，沿用本人权限和幂等。事项标记助理代建，待过目时创建人可经独立的 withdraw 路由撤回。）
  work-mcp-tools.ts（上面两个 MCP 工具的声明）
  session-draft-mcp-tools.ts（放给市场属主、等他点的三个 MCP 工具的声明，登记过的智能体都能用：放、看自己放的、收回；规则在 services/session-drafts.ts）
  session-agent-mcp-tools.ts（智能体用自己的名字看各节点的会话、对会话说一句、看「帮我盯」名单、写看过记录与按条件替属主加轮数的六个 MCP 工具的声明；规则在 services/session-agents.ts 与 services/session-watches.ts）
  owner-lesson-mcp-tools.ts（读属主的选择、写他的经验、拿后来的选择判、查经验的四个 MCP 工具的声明，连「哪种事」「碰哪类东西」的固定说法；规则在 services/owner-lessons.ts）
  attention-via.ts（「关注」卡片经 answer_via 直接调来源路由时也记进「关注」的答复账：请求体带 from_attention、这一条此刻在这个人的「关注」里、动作成功才补记一行，记不上只告警不回滚；同样接受 remember，判定和写入与答复入口同一处·别处直接调的照旧不记账）
  bench-retention-triggers.ts（#994 路线 B：清旧表的改写守卫，SQLite 触发器与 PostgreSQL 函数加触发器成对生成，开台库时执行；已守 bs_dataset_versions、bs_view_versions、bs_snapshot_rows、bs_changes、bs_writes 整行与 bs_snapshots 除 reason 外各列，这六张表另拒用同一个键覆盖式插入，删除不拦；口径 docs/data-views.md §14）
  bench-card-delete.ts（删一张卡片时连带它的台库：台库里有数据时要持管理层授予（或本机命令行）并带 confirm_bench_data，只有管理口令、系统管理员身份、MCP 会话的一律 409，409 只给规模·删前备份进 bench-stores/.deleted/ 留 30 天·台的登记、授予、卡片在一个事务里删，之后删库文件、清 Redis 键，清不掉的由清扫补）
  bench-mcp-tools.ts（数据视图的 MCP 工具定义：纯数据，十五个工具的名字、说明、类别和参数；都必须限定到台，授予和执行在 services/bench-mcp.ts）
  bench-query.ts（数据视图的查询描述：台的作者和 agent 不写 SQL，只给筛选、分组、聚合、排序、行数上限；这里核对并翻成参数化语句·名字只认白名单且必须已定义·值全走参数·见 docs/data-views.md）
  session-sources.ts（会话页和服务端共用的上报来源、名称、默认选择和只读限制）
  task-lines.ts（会话在自己回复里写的「当前任务」怎么认、怎么从话里拿掉：清单那一句和会话页窗口共用这一份·纯函数、不引任何模块，浏览器按相对路径引它、构建时打进包里）
  value-format.ts（#1085 + #1095 数字显示格式：报告冻结时的 $format、统计卡 format 和数据视图列的 format 共用这一个实现·纯函数、不引任何模块，浏览器按相对路径引它、构建时打进包里·没配格式的数原样写、只加千分位）
  bench-views.ts（数据视图的视图描述：保存前核对组件类型、键、引用的数据集和列、查询、筛选栏参数；两个版本之间的差异·第一批八种组件）
  bench-view-binding-compat.ts（兼容保存的纯判断：只比较绑定槽使用的查询、参数和列，持久块 key 唯一时保留移动后的逻辑位置；事务续版在 bench-store-core.ts）
  bench-table.ts（原生表格上下文校验与 CSV 编码：完整匹配导出、版本修订和公式形文本转义）
  bench-image.ts（图片代取：格子里的链接还原成地址〔图库相对路径拼 WM_IMAGE_GALLERY_BASE〕·完整链接指向本机、内网时不取〔图库主机除外〕，解析一次就钉住地址·只发 GET、不带读者的请求头、不跟随跳转、5 MB、10 秒、同时 8 个·只转出四种位图·进程内缓存 5 分钟；判权在路由里先做）
  bench-bindings.ts（视图显式引用本台常量变量的纯校验与数值解析；不执行表达式、不读库、不枚举空间）
  config.ts（配置的落点：模块自己的 Config，defineConfig 声明认哪些环境变量、怎么解析，启动时取一次；服务类插件写成 static Config，由 Cordis 装插件时校验）
  admin-token-env.ts（启动环境给的管理口令 ADMIN_TOKEN：启动时取一次、全进程只认这一份；对外只给有没有、常量时间比对、登录门指纹三样，口令本身不出模块。index.ts 的口令校验、a2a.ts、管理口令路由都经它）
  admin-tier.ts（系统管理员的边界：认管理员时标出「这次只是系统管理员」（只持 admin 授予），各管理接口据此收紧——不能对业务侧的人（持 owner 或给业务数据的授予）重置密码、绑定解绑、停用恢复、收回授予，要属主或完整的管理员；见 docs/local-accounts.md 第 5 节）
  context.ts（服务容器）
  db-busy.ts（库被别的连接锁着写时最多等多久：DB_BUSY_TIMEOUT_MS = 5000。市场主库、判定比对库用它，台库每次读写取它和那一次时限中较小的；部署切换时新旧进程短暂重叠写不直接报 database is locked，超过上限照样报错。多个进程同时写同一个库仍不支持）
  db.ts（schema+迁移）
  db-schema-injected.ts（只为调用方传入的 SQLite 连接建表，不导入或打开主库）
  design-standard.ts（MCP design_standard 工具的 design token 标准只读读取）
  design-tokens-css.ts（DESIGN.md 生成的 tokens.css 服务端出口）
  page-stalls.ts（各页卡顿：网页自己报来的，每页每段留最近 20 次，给 /api/health 的 `page_stalls`；进程内、重启清零，旧版网页报来的只数个数）
  endpoint-stats.ts（端点数，和其中回了 5xx 的次数；按天，只有次数）
  endpoint-key.ts（端点计数的键：按路由模板记，路径参数写成占位，票、一次性编号、用户名都不进统计；只有 slug 和工具名在请求成功时保留原值；门户一律记成 /go/:id；旧行读的时候按同一条规则合并）
  errors.ts（错误类型）
  eval.ts（#178 jev 评估客户端）
  extensions.ts（扩展挂载点·WM_EXTENSIONS_DIR）
  file-sniff.ts（上传按内容识别类型：签名为准、扩展名与内容不符或可执行文件拒收）
  github-source.ts（GitHub main 分支来源拉取：commits/trees/blobs 三段取内容·版本记 commit sha）
  health.ts（探测）
  http.ts  HTTP 服务（Cordis 服务 http）：持有 Express 应用；域模块经它注册路由，每条报上动作名和类别，注册可撤销
  identity.ts（身份契约：核心只经它认人·Cordis 服务 `identity` 认人与 whoami·`/api/auth/viewer`（没登录 401 带登录入口；一种登录方式也没有时 503）·交给扩展的 `ctx.identity.resolveViewer` 同一个口径（`resolveCaller`：有登录方式、没登录时回 401「未登录」）·提供方认出的人要对到主体上才算数，主体停用即不认）
  index.ts（REST+静态+巡检装配）
  judgment-builtins.ts（内置身份：管理口令、本机命令行、本机页面、匿名，权限按动作逐条列出，进快照·问判定用的类别和按部门问的动作（ASKED）、按关系对自己的事拍板的动作（SELF_DECIDED）：路由放行、scopedVerdict、「谁能做什么」的矩阵都照这两张表）
  knowledge-remember.ts（经验库第 2 步「记成经验」：「关注」的答复带 remember、POST /api/knowledge/remember 都走这一处·只有答这一条的人、持有对经验库拍板的授予才能记·范围缺省取事项所在团队挂的领域，推不出只给管理层·回写 ygl-trees 的 kb，写不上进待写队列后台重试，不挡答复）
  knowledge-tree-math.ts（知识树无上限深度计数与质数/年轮引擎：S_d = 12·3^d + 55·2^d + 17 与 Meissel-Lehmer 精确 π(S)）
  knowledge-tree-guard.ts（知识树写前守卫：口令/令牌/密钥文本检测与智能体显示名格式化，无内部编号外泄）
  knowledge-tree-links.ts（知识树词条之间的几样关系：已被哪条取代、另见、别名怎么存怎么读，取代它的那条撤回了怎么算，互相取代、重名怎么挡；纯函数）
  knowledge-tree-diff.ts（知识树两条解释逐字对：哪几个字不一样，数量连量词单列出来，新提的词条和树上哪条最像；纯函数）
  knowledge-tree-mcp-tools.ts（知识树 MCP 工具声明 `knowledge_tree_search` / `knowledge_tree_get` / `knowledge_tree_write` / `knowledge_tree_propose_branch`：纯数据、零运行时依赖）
  knowledge-tree-mcp-dispatch.ts（知识树 MCP 工具分发：复走 `KnowledgeTreeService` 与统一判定、版本乐观锁与幂等、60 次/小时限流、锁定与待审隔离、64 KB 分页与迭代成环保护；每读一次往流水里记一行，`i_am` 是它自己报的名字，只进流水、不参与判定）
  judgment-compare.ts（判定的并行比对：WM_JUDGMENT_COMPARE 打开时比新旧结论、记不一致）
  team-relation.ts（「这个人或席位，对这个领域、团队、席位是什么关系」：team-lead、seat-owner、team-seat、router，另带显示用的名字（部门清退后不再答 dept-member、dept-lead）；过目、安排、事项详情、数据视图「谁能改这个台」共用）
  judgment-enforce.ts（判定切换的开关 WM_JUDGMENT_ENFORCE：读开关、核域、在切了的域里路由处理之前先判；「暂不切」清单在 judgment-builtins.ts）
  judgment-read-deny.ts（判定切换的读路：新判定拒也让旧处理函数照跑，在应答头发出去那一刻看状态码，旧的要放行才换成拒绝；不依赖服务，单独测）
  red-lines.ts（红线清单：越不过去的规则，每条写明在哪儿管着、哪个对抗组盯着；scripts/red-lines-test.mjs 核对每条都有带 [red-line:<id>] 的对抗例）
  judgment.ts（判定：Cordis 事件 `judgment/judge`，内置监听器照六步判·scopedVerdict 按领域判资源范围 dept:<x>、area:<x>（dept:<x> 是台和经验条目沿用的写法）：只认领域 x（在、没撤）上的 area:<x> 授予，领域撤了或不在都不认，dept: 授予一律不认（部门清退）；areaVerdict 是领域自己的动作）
  grant-scope-view.ts（授予范围的展示口径：scope_name（领域名；dept: 范围取同标识的领域名，取不到是 null）和 scope_effect（all / area / dept / none），给授予列表、单条、/api/auth/me、以某人的身份看用；只用于展示，不参与放行）
  skill-shadow.ts（技能影子副本：推一版（migrate-layerfs 和补推共用，推完读回摘要一致才记 succeeded）、定时补推（挂在根上下文上随之停·对外断开时整轮跳过、不记失败·LayerFS 没配置不做·连不上这一轮停下、日志只在通断变化时打·异常的版本退避·二进制记 skipped））
  login-gate.ts（全站登录门 WM_LOGIN_GATE：enforce 时页面 302 登录、API 401）
  login-page-shell.ts（登录这一路上小页面的外壳：账号密码的表单页、走不通时的说明页、等管理员处理的页、台打不开时框里的说明页共用；和登录门同一套样式，设计令牌的当前值写在这里，单测核对）
  mcp-tool-list-bus.ts（在线会话的工具表通知：GET /mcp 挂上的流登记在这里，授予一变就写 notifications/tools/list_changed；只在内存，满了不再挂。上线把它的工具表换了的，重新挂上流时也写。都等这个登记歇了三秒再写，免得打断正在跑的程序，至多等一分钟）
  mcp-tools.ts（MCP 工具注册表）
  mcp-scope.ts（#452 单台授权 工具@台 共用严格解析与目标台判定：parseGrant / strictScopedSlug / resolveScopedTarget）
  mcp-transport-registry.ts（#1462 一条 MCP 连接自己的标识与 initialize 时自报的 clientInfo：transportIdOf / rememberClientInfo / clientInfoOf；只在内存、有时效，认不出连接时留空不冒充会话身份；agentOf / clientOf 取请求头和自报名字里能用的那一段）
  capabilities.ts（领域能力声明、目录与入参校验）
  routes/capabilities.ts（用同一会话授权链调用领域能力的 REST 入口）
  mcp-result-limits.ts（大结果给引用的阈值和期限：生产固定 64 KB、15 分钟；WM_MCP_RESULT_LIMITS 只在 NODE_ENV=test 时认，别的环境设了拒绝启动；分段读一段多长、同一份只记一次）
  owner-browser.ts（市场属主往别的电脑上开着的窗口里说话时，报给那台的「哪个浏览器」：编号随机生成、只放在页面脚本读不到的 cookie 里，交给节点的按人另算；名字照浏览器标识里认得的几种写，加来访地址）
  owner-page.ts（只给市场属主的会话页和聊天室，接口共用的：认人、核参数、认「亲手点的」、报上是哪个浏览器）
  room-rounds.ts（聊天室：他从一间房里说的一句，在那个会话的记录里走到哪了；不是从这间房起头的一轮，收尾不往外给）
  room-asks.ts（聊天室里还有哪几件在等负责人定：照房里的收尾和他的回答从早到晚数一遍）
  closing-words.ts（一个会话收尾那几句是在问人、还是没有要看的，他那句话答了哪一件；会话清单、全景、聊天室共用，网页按相对路径引它）
  session-words.ts（会话记录里的一条说了什么、算不算一句答话，读记录的几处共用）
  outbound-gate.ts（对外断开 WM_OUTBOUND=off 的闸：在 net.Socket.connect、DNS、UDP、子进程这几层拦下一切出站并计数；index.ts 第一个引入它）
  web-assets.ts（前端构建产物 /assets/ 怎么发给浏览器：文件名带内容指纹，留一年、不用再回来问；脚本和样式压缩了传，压一次留在内存里）
  path-inside.ts（路径落点判断，只此一处：规范化后等于根、或以「根加分隔符」开头才算在根里；/apps/ 静态托管、/go/ 转自产台、/sop/ 附件都用它）
  portal-forward-headers.ts（门户转发前去掉市场自身的认证信息：口令、令牌、凭据头和市场的会话 cookie 的清单，HTTP 与 WebSocket 握手共用，启动自检一行）
  portal-observation.ts（无敏感原文的被动计数）
  portal.ts（/go/ 反代·白屏五层+登录态）
  portal-access.ts（门户按台访问范围 all/admin/listed、凭据默认收紧、HTTP/WS同判与审计）
  portal-failure.ts（连不上台时按错误码给状态码和一句人话；纯函数，不带登记的地址和报错原文）
  skill-snap-path.ts（技能快照的磁盘相对路径，只此一处：`skill-snapshots/<encodeURIComponent(全 slug)>/v<n>`；服务端发布和 scripts/skill-import.mjs、scripts/skill-upload-one.mjs 写快照都用它，snapshot_path 存这个相对形，跨源同名技能各有各的目录，#183、#810）
  upload-tickets.ts（MCP 上传票：先申请、再直传——票只存 sha256、只能用一次、10 分钟过期、每会话 20 张、全局 1000 张，只在内存里；发票在 skill_file_put / app_files_upload 不带内容时，用票在 PUT /api/mcp-rest/uploads/<票>）
  download-tickets.ts（MCP 附件短时下载票：app_files_list 带 ticket_for_id 申请——只读、只绑一份文件和发票的会话，票只存 sha256、2 分钟过期、默认 1 次最多 5 次、每会话 20 张、全局 1000 张，只在内存里；用票在 GET /api/mcp-rest/downloads/<票>，用票时再核会话、授权、台和文件）
  accept-tickets.ts（验收一次性票据，#1582：外部托管应用里一次点击提交待验或下验收结论，以签票本人身份写入，而不是应用会话；签票在市场页同源加登录，先核本人有没有对应动作的权限，只认当前生效的视图版本（升版后旧版回 409），可选带托管应用预登记的 state（1～128 位字母数字_-，原样写进票并随应答返回，回跳时带回 state= 供应用核，防打开即签票的 CSRF），返回 { ticket, expiresAt, return, state? }，32 字节随机串只存 sha256、5 分钟有效、只能用一次，绑台（标识+登记时刻）、视图版本、kind 和每一项的内容。两种票的项形状不同，提交和结论真正分开：提交待验的项是 { subject 单号, row 行号, version 版本, fingerprint 指纹 }，不带轮次号；下结论的项是 { round 市场发过的轮次号, fingerprint, decision, reason? }。网页 /accept-handoff 登录后自动签票并回跳，一次最多 50 项（超了回 items_limit）；return 是同源相对地址时须在台关联卡片登记的应用路径下，是绝对地址时 origin 须在 WM_ACCEPT_RETURN_ORIGINS 白名单里；签票被拒时同源回跳带 ?accept_error=<码>，外来源被拒不跳到没核过的地址。认票由托管应用服务端凭票调用、不登录，逐项再核权限和轮次状态：request 由市场发下一个整数轮次号、写进 accept_rounds 并绑定单号/行号/版本/指纹，同一张单更早的待验轮次置为 superseded，结果逐项回新轮次号，不占结论位；decide 在 decideRound 的同一个写事务里核：只认 pending 的轮次（superseded 的拒、已结论的回 already_decided、没提交过的回 not_requested）、轮次指纹和视图版本对得上、签票后视图未升版（view_version_stale）、且不是提交人自己验收（self_decision_forbidden），都过才写 accept_records（主键轮次号，同一轮并发只成功一次），写入人记签票本人；逐项结果带 index，成功 { round, ok: true, at }，失败 { round?, ok: false, error }。每人 10 张、全局 500 张，只在内存里；整组在 WM_ACCEPT_TICKETS 后面，缺省关）
dataset-drop-tickets.ts（删除数据集的一次性确认票，#1439 §2：市场页预检发、删除时用一次；只存 sha256、5 分钟过期、绑台（标识+登记时刻）、数据集、签发那一刻的行数、上下文摘要和签发人，绑定不符不消耗票，每签发人 10 张、全局 500 张，只在内存里；页面兑付须签发人本人，MCP 会话凭票兑付并把签发人记进变更记录）
  dataset-retire-tickets.ts（数据集退役、恢复的短期确认票，#1015 首版：预检发、确认用一次；只存 sha256、5 分钟过期、绑动作、账号、台、数据集和当时的整套上下文摘要，每账号最多 10 张、全局 500 张，只在内存里；应答丢失后可按操作号经只读 GET /api/bench-views/:bench/dataset-operations/:operationId 查历史回执，不烧票也不改 POST 一票一次 409 契约）
  time-limit.ts（给只看不写的同步核对限时，到点从外面打断：台的数据契约、流程模板里别人写的 pattern 用它，写得太慢的算违约，不卡住整个市场；启动自检核一遍真的打得断）
  upload-file-name.ts（上传文件名的统一规则：台文件的 base64、上传票、REST 原始字节、两个 multipart 入口、工作项附件、SOP 运行文件共用，技能包路径和台与 SOP 源码发布的路径逐段用；拒路径分隔符、控制字符、DEL、方向控制符）
  redis.ts（Redis 连接和 SOP 执行实例的热态：连接只有这一条；SOP 的读写经共用状态层的 sop 句柄，只碰 wm:sop: 开头的键）
  request-person.ts  这个请求是哪个人：只经身份服务认请求带的登录凭据（登录提供方的会话或市场会话），主体须是启用的人；认不出就是没有，调用方照常放行（任务中心建录入、发布用）
  roles.ts（角色声明：平台四个内置角色 owner/admin/member/guest，组织角色初始集合 dept-member（带 area: 范围授予）或外部声明文件·启动时校验，不合格拒绝启动·「谁能做什么」的矩阵从统一判定的同一套规则推（permits 和判定共用））
  root-context.ts（全进程唯一的 Cordis 根上下文·不开数据库）
  settings-view.ts（设置读出去的样子：管理员看全部、凭据类的值只说有没有；别人只看巡检参数和开关；导出用管理员那一级）
  sop-field-channel.ts（字段/上传/人工完成通道候选）
  sop-field-finish.ts（未挂载人工完成路由）
  sop-field-rules.ts（SOP 字段规则：从步骤 HTML 读 required/pattern/长度/类型、条件必填 data-required-if、字段间数值关系 data-check 与文件清单 data-type="file-list"，完成时服务端校验，文件清单另按文件面实际 hash 逐行核）
  sop-field-save.ts（未挂载字段保存路由）
  sop-field-upload.ts（未挂载惰性文件上传路由）
  sop-process.ts（同版流程图的格式校验、层内依赖和分列）
  sop-read-auth.ts（#309 run 私有读授权：读能力 + 主体 grant）
  sop-readonly-assembly.ts（冻结清单与run装配）
  sop-readonly-channel.ts（只读隔离字段通道）
  sop-run-access.ts（run授权、能力与revision事务）
  sop-runner.ts（SOP 执行页）
  sop-runner.ts（执行页）
  sop-state-checkpoints.ts（#337 热写检查点：逐 run 串行与 SQLite 落盘期限）
  sop-types.ts（SOP 类型）
  retired-env.ts（已下线的环境变量：Odoo 那几个还设着时启动只告警、忽略；内容查看面设了也不启动）
  session-policy.ts（市场会话的期限：`WM_SESSION_IDLE_DAYS` / `WM_SESSION_MAX_DAYS`，旧的 `WM_SESSION_TTL_MIN` 兼容并警告·发、续 `wm_session` 用同一套 cookie 属性·`/api/` 请求上的滑动续期中间件）
  startup-gate-hold.ts（服务进程最先引入：拉上启动闸）
  startup-gate.ts（启动闸：后台任务——事项回填——等启动自检通过再开始；没拉闸的进程照旧马上开始）
  startup-security-self-probe.ts（#326 启动匿名安全面自检与门闩）
  submitter-ticket.ts  提交人票据：出台页面 HTML 时给认得出的启用的人一张票据（服务端密钥签名，绑主体、台、两小时，不续期），台页面提交时放在信封的 submitter_ticket 里带回，验过才在这个台的提交上记下这个人；别的入口一律不认；启动自检失败就关掉（不出、不认）
  surfaces.ts（#292 M1 业务面/控制面多端口监听·按 localPort 判面·浏览器标记与回环判定；停机时等正在办的请求答完，最多 5 秒）
  task-center.ts（任务中心元台种子+收件发布）
  tasks-read-access.ts（#324 待办身份与来源授权）
  tasks.ts（定时任务）
  upload-integrity.ts（上传应答的核对结果：调用方带了期望的 sha256 / size 且对上才会存，应答写明 integrity 与 next，agent 不必下载回读；MCP 上传与 REST 上传共用）
  url-admission.ts（#258 R3 业务 URL 登记准入单核·WM_REGISTER_URL_ALLOWLIST）
  knowledge-startup.ts（经验库接入的启动自检行：ygl-trees 入口、YGL_HOME 与 ygl-trees.db、同步周期，缺哪样 warn 点名，#894）
  ygl-cli.ts（调 ygl-trees 的命令行：找入口（WM_YGL_CLI 或几处安装目录）、无 shell 调用、按 --json 契约读结果；统一待办、经验库、MCP 上游共用）
  vault-api.ts（凭据库 REST 面：17 条路由经 HTTP 服务注册，报动作 vault.*（管理类）；除状态外声明面门——服务端持有主密码时只在控制面或凭据库专用域名开放）
  vault/（dsh-vault 存储层引入件·见其 README）
  work-item-access.ts（事项上的四种人 itemRoles（建立人、成员的主人、负责人、管理层，成员的主人按团队服务的分配段和 inSegment（左闭右开，列表 seats 视角同一个口径，席位按（节点, seat_id）或（节点, 团队, 句柄）完整的键认），负责人按 relationOf，管理层按 work-items.view-all 这个拍板类动作认）和看得到的范围 canSee、列表的视角 viewScopes（mine、seats、team、all）；事项上这个人能做什么、是不是轮到他：canOf、turnOf、creatorOf，事项详情和「关注」共用；每一项和对应动作接口同一处判断（放行 canRelease、releaseRole（负责人；团队没有负责人时管理层代办；建立人勾了先过目由建立人放）、对话写入和验收 writerVerdict、回复 replyableMessages、提问 pendingAsksOfEvent））
  workbench-events.ts（工作台事件层 v1：人提交→事件→团队接单→决定回写）
  workbench-vars.ts（#336 工作台变量与常量：按台隔离、revision 乐观锁、常量保护）
server/src/login-providers/  登录提供方插件（身份的具体实现只放这里，核心不引用）：index.ts（清单：这个部署装哪些提供方） feishu/index.ts（飞书登录方式：授权码流程，向 `identity` 登记一个登录方式，凭证从凭据库取） local/index.ts（账号密码登录方式：站内表单、一次性码，账号经 `localAccounts` 服务核对）
server/src/services/  app·app-data·sop·skill·sandbox·cockpit·workbench·cookie·setting·mcp（域服务）；其余一个文件一行，按文件名排序：
  portal-observation-store.ts（注入库中门户观察的计数和汇总）
  sop-read-grants.ts（SOP 运行读能力摘要与主体授权查询）
  sop-run-access-store.ts（注入库中 SOP 运行访问记录、写门配置和事务）
  workbench-events-store.ts（工作台事件、投递和事件日志的存取）
  a2a-followups.ts（席位发来的消息（跟进）的登记：收下、按投递与对端计数、事项对话里的未读、看过、回复）
  a2a-handles.ts（市场 A2A 会话句柄 `market/<node8>` 的唯一性：生成时避开已占用的，存量撞车的不上卡、入站失败关闭）
  a2a-idempotency.ts（`/a2a/direct` 幂等登记：task_id → 指纹 sha256，30 分钟窗口，落库，重启后同一 task_id 仍判 replay / conflict；只存摘要不存原文）
  a2a-peers.ts（对端登记表：Cordis 服务 `a2aPeers`·一个节点一行·登记时取名片验签钉住公钥·公钥变了改成 key_changed 等管理员确认、不自动接受·停用是粘住的、只有管理员重新启用能解·canDeliver 供投递查（调用方阶段七接上，接上前对投递、入站没有效果）·按对端算健康·升级回填从现有绑定和投递建对端行）
  a2a-decision-cards.ts（团队的决策卡：信封的形状、落库（按 rev 只收更大的，decided/dropped 是终态、之后再来「建立」不复活）、团队在不在签名宿主名册里、给「关注」列出还在等的卡（a2a-decisions，只给属主和本机命令行））
  a2a-receipts.ts（回执入站的登记：我们发出的任务号 → 事件、投递、对端；采信过的回执按任务号去重；签名只认一次）
  a2a-roster.ts（团队名册：每台宿主一行、席位按「节点 + 团队 + 句柄」一行，以新替旧；入库时算出变化（新团队、新成员、成员消失、团队消失、换总工）记进 a2a_roster_changes；在办和排队数来自节点名册，旧节点的在办数显示「未上报」；只当信息）
  a2a-replies.ts（市场回给团队的消息的发送状态：答复、来信回复、跟进回执；时间由代码生成后写入）
  seat-tokens.ts（席位用节点签名换 1 小时的 MCP 令牌（设计和给节点侧的格式见 [docs/seat-token-exchange.md](docs/seat-token-exchange.md)）：按钉住的节点公钥验签（指纹 = 名册的 host）、核节点 active 和名册里的席位、签名只认一次；令牌只存 sha256、不续期，每次调用复核席位和节点；每个席位一个长期的授权主体（mcp_sessions 一行），grants 和按台批的授予挂在它上面，跨令牌轮换保留）
  a2a-stats.ts（A2A 出站积压的聚合读数：两张出站表按状态计数、最老待发、最近回执时长）
  area.ts（领域：Cordis 服务 `areas`·领域、领域规范的版本（建好不能改、不能删，改规范 = 新加一版、回退 = 移生效指针）、留痕·新建的是 pending-lead·撤领域时同一个写事务里一并撤销 area:<标识> 的没结束的授予（草稿、待核、生效）·撤了只读不删；docs/domains-step1.md·负责人：生效的负责人没有了（收回、到期、本人停用）就退回 pending-lead、有了就回 active，留痕 lead-active / lead-missing·收回最后一位负责人回 409（撤领域除外）·workGate：pending-lead 时不能触发、验收·migrateDepartments：每个部门一个写事务，建同标识领域（source=department），给有生效负责人授予的部门起草 area-lead（待核），旧表不删）
  area-access.ts（第 16 篇第 2 步的领域接入服务：属主按负责人授予设置动作上限，审批事务核当前领域、归属及回避，领域审批单独留痕）
  bench-image-ingest.ts（#1114 图片入库服务：核对 PNG/JPEG/WebP、大小与像素、真解码与 sha256 后经本机图库接口转存并回读核验，按 sha256 幂等返回 relative_path、记审计并按台限流）
  bench-report-review-store.ts（报告审阅看板的三张台库附加表：当前报告、流程移动、列设置CAS和只增事件同一事务；四接口见 docs/report-review-board.md）
  bench-report-subject.ts（报告清单与审阅看板共用的事物显示名提取，原口径不变）
  bench-report.ts（台上的报告：绑定、生成并冻结、清单、读、回应，路由和 MCP 的 report_* 工具都走这一处；维度属于某个领域时只有绑在这个领域的台能用；产出方、回应者由调用方身份定，席位和 MCP 会话记 AI；回应者的位置按回应时生效的授予记；「未处理的反驳」只算人的回应链的链头，报告被更正之后不再算）
  report-compile.ts（报告的编排：第二版或第三版模板 + 台的绑定 + 台库按绑定取回的数 + 输入 + 论断 → 冻结的报告；纯函数，不碰库。由 P0 的技术试验（web/src/report-template/p0.ts）改写：来源（视图版本、视图描述的 sha256、行数）由台库填，不收调用方给的；取不完、列类型不合就拒，不出半份报告；论断的类别、条数照模板，依据指的行要在这份报告里；图像保持既有链接与冻结摘要约束）
  report-body-v3.ts（校验模板第三版平铺正文及白名单指令，冻结时用已校验的数据求值）
  report-dimension.ts（报告的维度和模板：Cordis 服务 `reportDimensions`·维度属于一个领域或跨领域；模板版本建好不能改、不能删、不修剪，发版不自动生效；和上一版比出 layout / criteria，判据类（criteria，第一版也算）要作者以外的人复核过才能移成生效；撤了只读；每步一行留痕；定报告维度只认属主和持本领域 area-report 授予的人，跨领域的只有属主，见 [docs/report-step1.md](docs/report-step1.md)）
  report-governance-proposal.ts（报告治理提案账本，同事务审计、确认状态与操作号）
  services/report-governance.ts（报告提案和站内确认编排）
  services/bench-access.ts（台级授权的共享判定）
  services/request-ttl.ts（权限申请没人处理的总期限和「失效」的说法，申请 MCP 工具和申请台共用）
  routes/report-governance.ts（报告治理的会话和站内入口）
  routes/owner-personal-tokens.ts（属主签发、撤销个人令牌；业务请求按精确动作与台限制）
  services/owner-personal-tokens.ts（个人令牌摘要、期限和使用记录）
  services/person-delegations.ts（#1107 B-3 按人代办委托：本人签给自己助理席位的委托台账；签发核席位与「不超过本人」，读时现判，只增留痕；市场不为它另发令牌）
  services/delegated-bench.ts（#1107 席位凭代办委托读台：席位换来的 MCP 会话除直接授予外，还认本人签给它的委托——只认读：dataset_list、dataset_query、view_get、view_versions、view_diff；每次现判席位仍是本人的助理、委托没撤没过期、本人当下权限盖得住、台在委托里；WM_ASSISTANT_SEAT_MARK=off 时关闭）
  services/non-human-access.ts（#1093 非人主体只读聚合：AI 员工 MCP 会话、台级 MCP 工具授权、外部 A2A 节点与非人主体登记，不露凭据）
  services/db-audit-metadata.ts（审计触发器枚举的注入式入口，在线自检与离线维护共用）
  services/bench-report-guards.ts（台库报告族只增守护的合同清单与只读核账，#994：清单从 benchStoreReportSchema 同一份语句取出，SQLite 与 PostgreSQL 各 15 条；SQLite 同步只读系统目录表，PostgreSQL 异步只读 pg_catalog 核触发器启用态、定义、同 schema 函数体与唯一索引有效性，不建表、不补、不修；六张有清旧职责的表不在清单里）
  services/sop-run-closure.ts（SOP 运行没办成就收掉：当场作废一条，旧运行的只读演练、批次收口，撤销；同一本只增的账）
  services/work-item-app-data-closure.ts（#1087 旧 app-data 草稿只读演练、只增批次收口与受限撤销；见 docs/app-data-closure.md）
  services/owner-member-closure.ts（#1093 属主被 owner 完全覆盖的多余迁移 member 收口清单、干跑、只增撤销与可逆回退，不动生产）
  attention-sources.ts（「关注」要用、来源里还没有现成函数的只读查询：席位未答的提问）
  bench-mcp.ts（数据视图的 MCP 工具：授予按「会话 × 台 × 工具」记在自己的表里，不放进会话的 grants·申请由会话提、台的管理层批·读也按台限定·执行时把台库的方法对到工具名上）
  bench-card-health.ts（#1086 卡片地址是市场自己的数据视图台页面 /use/<台> 时健康巡检怎么记：认相对地址和本站已知来源的 /use/<台>·已对应到台的卡片按台算在线、不探测，没对应的记「待对应」并写下一步，不判离线·纯函数，不碰库）
  bench-dataset-reads.ts（谁直接查过数据视图的哪张表：只记最近一次和次数，不记查了什么；攒在内存里、一分钟写一次库，表在 db.ts；「数据集管理」页和删除、退役前的提醒用）
  bench-registry.ts（视图台的登记：主库里只记有这个台、叫什么、谁建的、绑到哪个部门和团队·登记过的台才有库，没登记的标识一律当作不存在·改绑留痕·卡片 id 为主、台标识为别名：入口写卡片 id 或台标识都认（resolveBenchRef），只给 workbench_id 就开出 wb-<卡片 id>·纯数字标识不许登记·删卡片时登记和授予一起删（removeCardBench）·绑定的标识要是没撤的领域（部门清退后只认领域），撤了的领域拒）
  oa-switcher.ts（OA 共享切换器的同源代理：注册表地址取 OA_APPS_REGISTRY_URL·30 秒内直接给缓存、过期先给旧的后台重取·从没取到过时样式脚本最多等 3 秒、先回说明注释·失败后 30 秒内不再去取·给浏览器的一律 no-store、nosniff，内容类型按路径定死·不带请求里的 Cookie、授权头、查询串去上游）
  bench-store.ts（台库对市场进程的接口：读写不在市场进程里跑，这里只排队、转发给工作线程、看时限、线程出事时收拾·台按标识固定分到几条道上（一道一个线程，默认核数减一、至多 4）·大写入（按体量估，不按行数）全局一次一件、做完换线程·读 3 秒写 15 秒，时限加宽限过了还不停才强行终止线程并另起·排队有上限·接口全异步·还没有对外入口，不判权限）
  bench-store-core.ts（台库的逻辑本体，在工作线程里跑：每个视图台一份自己的库，在数据目录 `bench-stores/` 下·数据集与列定义的版本·整份替换、追加、按主键更新和删行（逐行校验、幂等键、上限）·快照与退回·视图描述的版本、生效指针、并发保存不覆盖、回退只移指针·变更与写入记录只存摘要·视图取数（一次取齐各组件的数据）和表单提交·三道数据量上限·时间由调用方给、一个台的读写排成一队·到时限自己停下并回滚·运行时不引用 `db.ts`，建表语句由调用方递进来）
  bench-store-worker.ts（台库的工作线程入口：一次做一件事，只认登记过的操作名和消息格式，回话带上这件事提交了的变更）
  bench-render.ts（已判权视图的取数组装：仅将描述中显式选择的本台数值键交给现有变量服务读取，保留三档存储与热变量语义，返回所用 revision）
  bench-sweep.ts（台库的清扫：Cordis 服务 `benchSweep`·起来 1 分钟后一次、之后每天一次、随根上下文停·没有登记的库文件先备份再删·.deleted/ 里过了 30 天的备份删掉·Redis 里卡片已不在的台的键清掉）
  app-file-stale.ts（台文件久未使用的标记：Cordis 服务 `appFileStale`·起来 1 分钟后一次、之后每天一次、随根上下文停·只写 `stale_since` 一列元数据，不挪不删文件·没被台数据行 `file_ids` 引用的才标，查引用出错整轮不标）
  attention.ts（「关注」：Cordis 服务 `attention`·各来源注册提供方、可撤销·汇总当前这个人的条目和各类条数）
  binding.ts（A2A 人工绑定）
  endpoint-stats-store.ts（端点命中、出错计数的存取；表在 db.ts，计数口径在 endpoint-stats.ts）
  layerfs-shadow.ts（LayerFS 影子发布结果持久化：只回写 commit_id 为空的版本行，失败标记后可重试）
  read-grants.ts（待办读授权的存取：ygl-trees 项目授权与 SOP 运行读授权的运行号）
  change-request.ts（人审变更请求；detailOf 给审核卡片看内容所需的最少字段：版本从几到几、目标版本说明、删除连带几个版本几个文件、不可恢复）
  custom-role.ts（自定义角色：Cordis 服务 `customRoles`·从内置预设复制、改、删、属主放行、导出·每步留痕·带来管理类或决定类权限的要属主放行）
  team.ts（团队与分配：Cordis 服务 `teams`·团队登记（认领、挂领域）、负责人（另外指定的加所挂领域的负责人）、成员分配（起止时间、同一席位只有一条生效、按时间点查那时归谁）·键和节点名册一致·认领、负责人、分配记下节点的根地址和完整指纹（peer_root、key_fingerprint），用时和名册、对端登记核对，对不上的不算数（状态 node-changed，「等你拍板」的团队归属给管理层列出来）·状态读的时候推·每步留痕 team_events）
  seat-sessions.ts（团队席位会话：对端限有效节点和当前完整指纹，属主配对后将限范围委托交给服务端凭据库。登录人按分配和负责人关系核权，通过 sdk/user 翻页（只有两边说的话）、插话、排队和停止，日志只留人、目标、动作及状态）
  node-sessions.ts（会话页：各节点上有哪些会话、看最近过程、说一句、停当前轮。只有启用的市场属主能用，用席位会话那份配对，每次等过节点再核一遍人和节点；内容不入库、不进日志，没办成的一下，日志里写是哪一种，只写代号）
  machine-stats.ts（会话页「机器」面板：清洗并按 machine.id 合并节点随会话清单捎带的 CPU、内存、DSH 宿主水位和会话 memory，落库 machine_stats_samples 保留 7 天过期清扫，按近 24 小时走势返回给市场属主）
  session-page.ts（节点给的会话一页：照认得的字段重写一遍再交出去，有一处对不上就整页不要；0.8.28 以前的节点只给说的话，换成同样的写法；智能体替属主说的写明是谁，宿主加在前面的说明单独放）
  conversation-work-decisions.ts（在本人助理会话输入 /放行 wi_ID、/验收 wi_ID 或 /退回 wi_ID： 理由，按当前事项权限执行，每条原话和处理结果一同记账。放行回执给出 /撤回放行 <指令编号>，约 30 秒内且投递尚未开始可恢复待放行。验收及退回沿用已有事项状态迁移。）
  owner-voice.ts（属主本人的话：他登录后亲手发的，用单独一份委托送，写明是他本人。每句都核人、核页面来源、核节点；配对的人不是他、节点不认、节点没说清的，都不算本人说的。用那份委托的都从这里走，每次发之前再核一遍）
  owner-deputy.ts（属主授权的代办发话：单独一份 session.owner-deputy 委托，供「帮我盯」轮数用完、有新成果时替属主加 20 轮使用）
  owner-hands.ts（属主亲手办的几样一份委托：本人的话、换模型、重置，他在那台点一次「允许」就齐，管一年、能单独收回；看会话、替人说话那一份不并进来）
  session-model.ts（一个会话用哪个模型、想多深：看有哪几个能换、换一个，只认他本人亲手点的；放行哪几家由部署定）
  node-schedules.ts（各台机器上设了哪些定时：在用还是停着、上次下次几时、送进哪个会话。只看，没有开关；定时要说的那段话不往外递，页面打开着才问，不入库）
  rooms.ts（聊天室：名单取节点那一份，他说的一句一行，记着走到哪了；读的时候接着上次看到的往后看那几个会话，只记由房里的话起头的那几轮；从会话窗口里撤回来的一句，说它的那间房里也跟着收掉。只给启用的市场属主，送话走他本人的那条路，同一个编号只进去一次）
  session-deliver.ts（排着的话，那个窗口空下来了替他送进去：先撤回、核它还空着再打，一句只送成一次；会话、编号、他当时的浏览器绑死，拿不准的停下不再送）
  session-reset.ts（原地重置一个会话：看会动到什么、开始，只认他本人亲手点的；办到哪一步由那台记着，会话里的内容不入库、不进日志）
  session-files.ts（看会话的文件：单独一份委托，只能看，能单独收回；文件夹外面、会话亲手交给他的，另要更大的一份。一个路径是什么、一个文件的字节，边收边给，不入库、不进日志，一律按附件给）
  session-images.ts（会话页发图的纯校验与原始字节读取：只认 PNG/JPEG/WebP 文件头、单张上限 5 MiB、每条最多 4 张与 32 位十六进制图号，不信文件名和请求头，不落库不写盘）
  session-open.ts（从网页上开会话、把关掉的接着用、批它动手前问的一步：能开在哪由节点说，只认他本人亲手点的；文件夹、名字只交给他的页面，不入库、不进日志）
  session-drafts.ts（智能体替属主拟好、等他点「发出」的话：谁拟的照令牌认，只能放、看、收回自己放的；属主点了才送，先占住再送，没送成放回去；三天过期，正文过后清掉，发没发、改没改过一直留着）
  session-agents.ts（智能体带着自己的令牌看会话清单、读一个会话、对它说一句：在节点上记成代办、写它自己的名字，每一句先记一笔再发，像令牌密码的一截遮住）
  session-watches.ts（会话「帮我盯」：按节点＋会话全号一行，只有属主本人能开关，登记过的智能体只能读名单、写看过记录、按条件替属主加轮数，关掉以后写入和加轮均被拒）
  session-lets.ts（别的电脑上的窗口「某某可以对他说话」：只认部署指定的一个登记名，只有属主本人亲手点得开；市场和那台各有一道门，关掉当场就算，那台没跟上的读清单时再去关）
  node-delegate.ts（市场向节点配对、取用限定范围属主委托的公用部分：钉住对端、名片复核、配对、凭据库条目、带代办人的节点客户端；每种用途一份范围和一条凭据）
  node-decisions.ts（市场页确认节点决策卡：只认市场属主，发给节点前重判；市场的卡和节点现卡逐项对得上才发，只发选一个选项；同一张卡并发只放一个，没收到结果不重发）
  team-binding-sql.ts（团队归属绑节点的核对条件 boundSql：只有 SQL 文本、不引任何服务，team.ts 和 bench-registry.ts 共用）
  relation-proposal.ts（关系的提议：Cordis 服务 `relationProposals`·团队负责人只有属主能确认，团队认领到领域要管理层或接收领域的负责人确认·部门负责人提议随部门清退不再受理（确认 410，待确认的失效，属主能驳回）·提议期间关系不存在、不带来权限·确认接口和页面的 can_approve 共用 confirmRefusal）
  setup-wizard.ts（首次安装向导：Cordis 服务 `setupWizard`·按形态（small / standard）生成一批草稿授予、可重复跑、属主一次放行·「向导建的」记在 setup_wizard_runs / setup_wizard_grants，读的时候推出来源 wizard）
  grant.ts（授予：Cordis 服务 `grants`·草稿→待核→生效→撤销或过期只能往前走·不能给自己授予·管理员级只有属主能放行·决定类只给人·到期自动失效·每步留痕）
  judgment-compare.ts（判定比对的记账：Cordis 服务 `judgmentCompare`·按路由计数·不一致合并计数、有上限）
  knowledge.ts（经验库：Cordis 服务 `knowledge`·从 ygl-trees 的 library 出口（契约 ygl-library/1）按类增量同步目录、每天全量对账·正文按需取·给页面的键是带本库密钥的 HMAC，不露 ygl-trees 的 id·谁能看哪条按授予逐条判·有项目、没给范围的条目按「项目 → 领域」对照当领域级，对不上的只给管理层）
  owner-choices.ts（经验库「我的选择」自动留底：Cordis 服务 `ownerChoices`·收会话页选择题、智能体请定的带 todo 卡片、「关注」答复卡三处办成的选择·写前过遮密钥、双击重放按唯一键只留一条、留底失败不挡原操作、启动时幂等补录历史 attention_answers 与未清空的 todo 草稿·仅返回登录本人自己的记录·留存期限暂不设上限）
  owner-lessons.ts（从属主的选择里总结出来的经验：Cordis 服务 `ownerLessons`·出处两件不同的事、凭的那句是他说的·试用、正式、停用、收起来由服务端定·要他本人点的只把推荐排到前面·他删掉的那一类不再收）
  knowledge-tree.ts（知识树：Cordis 服务 `knowledgeTree`·独占台库 `knowledge-tree`·系统维护元领域骨架、全团队共养分叉审批与名词解释、提请时把已有的词条迁进来、提请人读回首批和撤回、乐观锁修改留底与回退、词条挪枝与「已被哪条取代」和别名、管理员锁定、按全树最大深度破层串行推进年轮；办成的每一步记进流水，以前的照树上的时间补）
  knowledge-trail.ts（知识树的流水：Cordis 服务 `knowledgeTrail`·读和写在同一条线上，一行一个动作：几点、谁、哪一家、碰到哪几片哪几根枝·搜的原话不记·登记认出来的名字和自己报的分开写·一分钟里反复看同一处合成一行·留 90 天·记不上不挡读写）
  local-account.ts（站内账号：Cordis 服务 `localAccounts`·scrypt 密码、输错锁定、临时密码、登录用的一次性码）
  login-session.ts（市场会话与登录 state：Cordis 服务 `loginSessions`·滑动续期加绝对上限（`renewSession`，满一天续一次、注销和过期的续不回来）·注销与停用即失效·state 一次性并绑浏览器·由市场维持的登录提供方会话把提供方凭据加密存放，注销、到期、停用时清掉）
  principal.ts（主体与外部身份：Cordis 服务 `principals`·把登录认出的人对到主体·停用与恢复）
  remote-allow.ts（远程写豁免面的快照）
  state-layer.ts（共用状态层：Cordis 服务 `state`·Redis 可选、没有就以 SQLite 为准·台的键 `wm:bench:<台 id>:…` 由 benchKey() 拼·删台按前缀清·随根上下文断开·别的域经 stateDomain(<域>) 拿句柄（现在只有 sop），只许碰 wm:<域>: 开头的键）
  submission-counts.ts（「人提需求」的提交计数：只记通道、有没有登录凭据、认没认出人，按天累计次数，不存内容；提交人票据验得过、验不过的次数）
  task-center.ts（任务中心：任务、事件、总开关、状态迁移）
  work-item.ts（事项与事项日志：Cordis 服务 `workItems`·按迁移表推进状态的唯一入口 `apply`·日志只增不改；听 workbench-events 每写一行事件日志发的 `workbench-event/logged`，在来源的事务里用保存点推进事项，出错不影响来源、按事实种类计数；`backfill()` 从事件表和事件日志补建存量事项，可重跑；只通知（dispatch:false）或未验证来源不新建事项，事件与来源日志保留；已有事项继续按事实追踪，不删除或重置；建事项时记下交给方式（handoff：team / own-seat / lead-directed，存量是 team）、等谁过目（review_by）和指名的席位（directed_seat_id，只认 seatId），都从事件层 recorded 那一行取；建事项时标题取任务中心的任务标题（取不到退到来源坐标）、派给取投递的目标团队，存量里还是自动缺省值的启动时补上；建立人主体 `creator_principal` 只取发布时经身份服务认出、来源已验证的人，认不出就空着，「是不是他的」只认它（`isCreator`），`created_by` 只用于显示（认出提需求人时就是他的主体，认不出才用事件上自填的名字；不拿发布人顶替））
  work-item-material.ts（新事项目标冻结：开关缺省关，建事项事务登记待办，异步 ygl verify submit 到验收专用工作区；核正文摘要后只存材料编号）
  work-item-spec-check.ts（#941 分片 2c-1：Cordis 服务 `workItemSpecCheck`，在验收专用工作区用 ygl verify trace / export 核判据候选的来源，核过才待确认）
  work-item-verify-model.ts（#941 第 2a 步：目标验收绑定的纯类型定义与只读状态归约、非作者确认校验）
  work-item-verify.ts（#941：Cordis 服务 `workItemVerify`，聚合目标材料、判据绑定/确认与有界 run 引用；登记候选和非作者确认，不改事项状态）
  work-item-verify-bench.ts（#941：验收台归属与按台授权）
  work-item-verify-policy.ts（#941 分片 3c：自动采纳策略 `workItemVerifyPolicy`——P2/P3 PASS 自动验收、FAIL 自动打回同事项 ≤3、P0/P1 与未核归档从不自动，全部经 items.apply；M7 元验证只读审计）
  work-item-attachments.ts（「安排一件事」的附件：只存引用（名字、类型、大小、sha256、落盘路径）；上传、挂到那一次的事件上（只能挂本人上传、还没挂出去的，每件最多 5 个）、按事件列出）
server/src/routes/    按域分的路由模块，各带一个注册函数（一个文件一行，按文件名排序）：
  a2a-direct.ts（A2A 入站 /a2a/direct：POST 收对端投递（回执分流、入站签名、绑定准入），GET 一律 404）
  a2a-outbound.ts（A2A 出站的两条管理面：/api/a2a/state 本节点 A2A 身份概况、/api/a2a/send 以市场身份发一条消息；都只给管理员，send 只发给对端登记表里 active 的对端，发往登记的根地址）
  a2a-peers.ts（对端登记表 /api/a2a/peers：列出和健康、登记、刷新名片、确认新公钥、停用、重新启用，只有管理员能用）
  admin-token.ts（管理口令 /api/admin/whoami、/api/admin-token）
  agent-card.ts（A2A 签名卡片 /.well-known/agent-card.json）
  app-data.ts（自产台的数据与文件 /api/apps/:slug/data、/files：提交、列表、软删，上传、改备注、下载；提交和上传是匿名提交面，不经写总门）
  apps-static.ts（自产台静态托管 GET /apps/<slug>/…：只是注册那一行，处理函数 serveApp（活跃版本或 ?version、CSP sandbox、注入本台令牌、LayerFS 冷回读）门户也用，留在 index.ts）
  apps.ts（自产台与 SOP 台的登记和生命周期 /api/apps：列表、单个台、task-center 直接发布、从 GitHub 同步、迁进 LayerFS、回滚、删台；台的数据与文件另成一域）
  attention.ts（「关注」的读 /api/attention：当前这个人在各个来源里等他处理的条目和条数。席位的提问全库直接查还没答的（不按最近多少个事件截断，和事项的 can/turn、列表的 decide 同一个口径），按提问先后分批取、按看得到的过滤，每人最多列 1000 条，他看得到的超了时这个来源的 sources 带 more: true）
  auth-viewer.ts（登录探测 /api/auth/viewer）
  bindings.ts（A2A 人工绑定 /api/bindings 和退役的旧面）
  change-requests.ts（人审变更请求 /api/change-requests：列表、批准、拒绝；批准、拒绝的判断和执行收在 changeRequestReview 一处，「关注」的审核卡片当场批也调它，审核人取认出来的管理员、不通过要写理由）
  cockpits.ts（驾驶舱 /api/cockpits：写不经写请求总门，处理之前问 cockpit-access.ts；读应答带 can.edit，不带建立人）
  content-observation.ts（门户观测状态 /api/content/observation）
  cookies.ts（Cookie 池 /api/cookies）
  areas.ts（领域 /api/areas：属主、管理层、管理口令、本机命令行看全部，别人看持有 area:<领域> 授予的那些、单条 404；建、撤只有属主；定规范只认属主和持本领域 area-spec 的人（这两条不经管理员门、路由内认人）；规范的版本清单和单版；列表带 can（建、指定负责人，只有属主为真），单条带 leads）
  area-access.ts（领域接入审批：登录的属主设置动作上限，本领域负责人或属主查看申请并批准或驳回，写入核同源）
  report-dimensions.ts（报告的维度和模板 /api/report-dimensions：登录的人都能读；建维度、发模板、复核、移生效指针、撤是「定报告维度」，只认属主（本机命令行算属主）和持本领域 area-report 授予的人，跨领域的维度只有属主，别的角色覆盖了也不算；不经管理员门，路由内认人、核同源、按对象判，见 [docs/report-step1.md](docs/report-step1.md)）
  teams.ts（团队与分配 /api/teams：团队页（领域 → 团队 → 成员，按看的人的可见范围在服务端裁好）、「我的 AI 员工」；管理员认领、退回、指定和移除负责人；负责人分配、收回、改派成员（改派一个事务里收回并分给另一个人；状态码不代表授权）；团队的变更记录、某人各段分配的历史（按关系裁：管理员、管理层看全部，负责人看自己的团队，本人看自己的；读不到的按不存在回））
  access.ts（角色预设 ②：以某人的身份看 /api/principals/:id/access（管理员看任何人、登录的人看自己，带 action 给判定结论）、红线清单 /api/access/red-lines、首次安装向导 /api/setup/wizard（管理员跑，属主放行））
  design-tokens.ts（设计 token 固定路径 /design/tokens@<版本>.css）
  oa-switcher.ts（OA 共享切换器与应用中心的 6 条同源只读路由：/oa-apps.json、/oa-switcher.css、/oa-switcher.js、/oa-app-center.html、/oa-app-center.js、/app-center·跟登录门走·处理在 services/oa-switcher.ts）
  export-import.ts（导出与导入 /api/export、/api/import）
  grants.ts（角色与授予的管理接口 /api/roles、/api/grants：起草、提交、放行、撤销）
  health.ts（健康与就绪 /api/health、/api/health/ready：只回缓存的 LayerFS 结果、配了 LayerFS 才探；带 A2A 的开关、计数和时长；公开）
  login-events.ts（离职即时失效：/login/<方式>/events 失效通知、每日对账）
  login-flows.ts（登录方式 /login/<方式> 与回调：state、next、对到主体、发市场会话）
  login-gate.ts（登录门的四条路由：登录页 /login、口令登录、登出、我是谁 /api/auth/me；登录 cookie、限频、同源判断、认人留在 server/src/login-gate.ts，经参数传进来）
  mcp-protocol.ts（MCP 协议入口 /mcp：POST 收 JSON-RPC；GET 给已登录会话挂 SSE，授予变更、上线换了工具时写 notifications/tools/list_changed（#1452）；DELETE 回 405；认证是 MCP 会话令牌）
  mcp-rest.ts（MCP 内嵌的 REST /api/mcp-rest、/openapi.json：OpenAPI 文档、工具调用、台文件上传（原始字节、multipart）列表下载（Range、ETag）、台数据、SOP run 与附件；认证是 MCP 会话令牌，授权映射到工具 grants）
  mcp.ts（MCP 网关控制面 /api/mcp：上游、会话、授权、工具目录、调用记录（最近的、没办成的归堆）、权限申请的批准与驳回）
  portal.ts（门户 /go/<台号>/…：一条 ALL 正则路由、报动作 portal.use；前置准备和代理两个处理函数在 server/src/portal.ts 的 createPortal，原样）
  local-accounts.ts（站内账号的管理 /api/local-accounts：列出、建人、重置密码、解锁，只有管理员能用；本人改密码）
  principals.ts（主体管理 /api/principals：列出、停用、恢复、对一次外部身份、待对接清单，只有管理员能用）
  principals.ts（主体管理 /api/principals：列出、停用、恢复，只有管理员能用）
  remote-allow.ts（远程写豁免面的变更 /api/remote-allow/diff）
  settings.ts（设置 /api/settings）
  skills.ts（技能市场 /api/skills：发布、版本、导出、取正文、下载、钉装与校验、回滚、删除、迁移，和 /api/admin/rebuild-wm-skills）
  sop-page.ts（SOP 执行页 /sop/<slug>/：执行页和附件）
  spa-fallback.ts（页面兜底：前端构建目录在时，不是 /api/、/assets/、/health 开头的 GET 回注入过的 index.html，带扩展名的文件不兜底；注入的 sendSurfaceIndex、前面的静态托管和最后的 404 留在 index.ts）
  sop-run-access.ts（SOP run 的私有读授权管理 /api/sop/runs/:id/read-grants、/read-caps：授权、撤销、重签读能力、撤销全部读能力，只给管理员）
  sop-run-control.ts（SOP run 的开建、指派与进行中列表 /api/sop/runs、/assign、/active；开 run 是公开入口，task-center 的录入经身份服务认出提需求的人）
  sop-run-files.ts（SOP run 的交付文件 /api/sop/runs/:id/files：上传、列表、下载、引用已有文件；上传是公开入口，读要本 run 的读能力或管理员）
  sop-run-lifecycle.ts（SOP run 的列表、读、写一步、完成、作废、升级预检、升级 /api/sop/runs、/:id、/finish、/void、/upgrade-preflight、/upgrade；写一步和完成是公开入口，读要读能力或管理员，作废、升级要管理员或本机命令行；「等你拍板」里待验收派单 run 的当场验收经导出的 sopRunAcceptance：不靠上传令牌的那两条（管理员、本机命令行）和完成接口同一处，执行就是完成接口那一个）
  sops.ts（SOP 台 /api/sops：列表、发布、废弃，和定义、治理时间线）
  stats.ts（端点命中统计 /api/stats）
  summary.ts（首页总览 /api/summary）
  task-center.ts（任务中心 /api/task-center：任务、总开关、模板、任务锁、撤回、派发开关。录入发布 POST /api/task-center/tasks 和按编号发布已退役（404），任务只经「安排一件事」POST /api/work-items 建；存量的录入任务照旧能读、撤回、开关）
  tasks.ts（统一待办 /api/tasks 与 ygl 项目读授权的授予、撤销）
  bench-views.ts（数据视图的入口 /api/bench-views：台的登记、数据集、四种写入、查询、快照、视图描述与版本、取数、表单·在 `WM_BENCH_VIEWS` 开关后面，缺省开、可设 off 关·先拒管理口令再问判定，放行两档：管理层（范围「全部」，读写都按「能不能写」问判定）；或者台绑了领域、这个人在这个领域上有已放行的 area: 授予（scopedVerdict，关系只收窄不放行））
  knowledge.ts（经验库 /api/knowledge：列表、详情、同步状态（含记成经验的待写、放弃条数）、补记成经验 POST /api/knowledge/remember·跨站和管理口令 403、没登录 401·条目按范围判：全公司认业务的看，dept:<x> 的条目认领域 x 上的 area: 授予，其余只给管理层·看不到的和不存在的同一个 404·「项目 → 领域」对照 /api/knowledge/project-depts 只有管理层、属主看和改，每次改记一行）
  owner-choices.ts（经验库「我的选择」/api/knowledge/choices 与 /api/knowledge/choices/:id：挂在 /api/knowledge/:key 之前，按名字、会话、来源、提问方、类别筛选与游标翻页·只认同源登录本人，管理口令、智能体令牌、个人令牌、跨站一律 403，未登录和命令行 401，别人的记录 404·留存期限暂不设上限）
  owner-lessons.ts（经验库「我的经验」/api/knowledge/lessons：只给市场属主本人，看全部、删掉一条、放回来）
  knowledge-tree.ts（知识树 /api/knowledge-tree：总账、树、年轮、元领域池、分叉预览、管理员直建分叉、提交/审批/撤回待审分叉、补写/修改词条与领域名、把词条挪到别的枝、标「已被哪条取代」与别名、锁定/解锁、修改留底与退回、维护元领域、看流水（管得了元领域的人）、网页上点开一处记一行·跨站 403、没登录 401、全部经统一判定判权、判定出错 503）
  types.ts（类型管理 /api/types）
  relations.ts（关系的提议 /api/relations/proposals：列表（每条带 can_approve）、确认、驳回；确认人大多不是管理员，写请求总门放行这两条，路由内认人）
  seat-token.ts（席位换令牌 POST /api/a2a/seat-token：节点宿主用节点私钥签，换一张 1 小时的 MCP 令牌，只放宿主内存、代成员调用；拒的一律同一个 401，按来源和按席位限频；不往外发请求，不认 X-Team-Seat）
  a2a-roster.ts（团队名册的读 GET /api/a2a/teams：登录即可读，只有席位信息（团队、席位名、角色、在岗、在办和排队数来自节点名册，旧节点的在办数显示「未上报」），不含事项内容；名册只当信息，判定一律不看它）
  node-sessions.ts（会话页的二十四条接口：GET /api/node-sessions、GET /api/node-sessions/machines（各台机器采样与 24 小时走势）、GET /api/node-sessions/schedules（一台上设了哪些定时）、GET /api/node-sessions/held（他排着的话有哪几句该送了）、GET 和 POST /api/node-sessions/messages、POST /api/node-sessions/images（发图）、GET 和 POST /api/node-sessions/drafts、GET /api/node-sessions/says、GET 和 POST /api/node-sessions/open、POST /api/node-sessions/permits（批一步、答几题）、GET 和 POST /api/node-sessions/model、GET 和 POST /api/node-sessions/reset（原地重置）、POST /api/node-sessions/rename（改名）、POST /api/node-sessions/watch 和 GET /api/node-sessions/watch-rounds（帮我盯）、POST /api/node-sessions/lets（让智能体对这个窗口说话）、GET /api/node-sessions/files 和 /file（看文件）、POST /api/node-sessions/pair。认人、核同源在这里，判属主在服务里）
  rooms.ts（聊天室的三条接口：GET /api/node-sessions/rooms（一台上有哪几间房）、GET 和 POST /api/node-sessions/rooms/says（一间房里说过的；说一句、收回、再送一次）。规则在 services/rooms.ts）
  node-decisions.ts（市场页确认节点决策卡 POST /api/a2a/decision-cards/decide 与决卡委托配对 …/pair：认人、核同源在这里，判属主和对卡在服务里）
  work-items.ts（「安排一件事」POST /api/work-items（页面上的入口 2026-12-23 收起了，接口照旧）：会话登录的启用的人直接建一件事项，建立人是本人，可带 cockpit_id 记下是从哪个驾驶舱安排的（只在安排那一刻记，之后不改，只是标签不给权限；列表 ?cockpit=<id> 在视角里收窄，不存在的驾驶舱回空列表），派给绑在任务中心上的团队（GET /api/work-items/teams 列出），缺省先过目，幂等键按人，限流和员工直派开关在设置里（arrange_rate_per_minute、arrange_rate_per_day、staff_direct_dispatch），规则在 task-center.ts 的 arrangeTask。事项列表 /api/work-items：按 state、object、phase 筛，按更新时间倒序游标翻页，带可见范围里按状态的计数和每件的最后一条进展；可见范围和详情同一个判断，看不到的不出现也不计数。各视角 views.<视角> 带 available、count，可用的视角另带 decide：这个视角里轮到看的人、能当场办的件数（work-item-access.ts 的 decidesNow，和「关注」里事项来源的 mine、答法同一处判，侧栏角标数的就是这些）。事项的读 /api/work-items/:id：事项和它的日志，事项页的时间线照着渲染；管理员看全部、登录的人只看自己建立的。建立人验收、退回 POST /api/work-items/:id/decision：不经管理门（写请求总门只对这一条子路径放行），经身份服务认人、主体须是启用的人、同源，事项服务判是不是建立人和能不能由建立人答，只收验收、退回，只对等验收的事项；建立人只认事项上的建立人主体，空着的只有管理员能看、能处理。放行 POST /api/work-items/:id/release：同样不经管理门（写请求总门只对这一条子路径放行），由事项交给的团队的负责人放，团队没有负责人时管理层代办（事件日志、事项日志记 acting_for = team-lead），建立人勾了先过目的由建立人本人放；放过的再来一次回 duplicate，不再放；「关注」里过目条目的 answer_via 指向它。管理员的 POST /api/workbench-events/:id/release 不变）
  work-item-attachments.ts（「安排一件事」的附件：PUT /api/work-items/attachments/:name 登录的人传原始字节（X-Content-SHA256 核对、100MB 上限）；GET /api/work-items/:id/attachments/:aid 看得到这件事项的人才拿得到；GET /api/workbench-events/:id/attachments/:aid 接单节点凭回执令牌取件；读不到的一律 404）
  workbenches.ts（工作台 /api/workbenches、/api/check-all）
  workbench-vars.ts（工作台变量与常量的五条路由 /api/workbenches/:id/vars：列表、读、留痕、写、删；查台和判权的外壳、读写规则留在 server/src/workbench-vars.ts，经参数传进来）
web/src/        pages/（Home/Market/Sops/Types/Settings/UseEntry/UseWorkbench/BenchPage/BenchReports/BenchMcp/BenchMcpRequests/BenchDatasets/Cockpit/McpGateways/Skills/SopSpace/SopRunDetail/Vault/Attention/Sessions/Rooms/WorkItem/WorkItems，子目录 market/access/knowledge/team/dev/bench-datasets（bench-datasets：ClearDatasets.tsx 一次删多个的对话框，DroppedDatasets.tsx「删掉的数据集」清单和找回）） bench-mcp-view.ts（台的 MCP 授权页 /bench-mcp/<台> 和 MCP 网关页「台上的申请」的状态、读写、授予从哪来、驳回检查、错误说法，纯函数） dataset-lifecycle-view.ts（数据集管理页 /bench-datasets/<台> 的应答整形、阻断说法、理由检查、凭据剩余、错误说法，以及「编辑说明」#1287 的提示插入、超长检查和冲突说法，纯函数） reasons.ts 与 components/ReasonPick.tsx（要给理由的地方：现成的说法点一下就算写好，要说别的再补一句；各处用哪一组说法收在 reasons.ts）、Parts.tsx（一次只看一块：一排写着数的按钮，点哪个下面显示哪个，选的是哪块记在地址里；长表格一页十条，页码的写法收在 paging.ts）、BarMenu.tsx（台页顶栏右边的「管理」：改名、对应卡片、数据集管理、MCP 授权、详情收进一个单击打开的菜单）、BindPerson.tsx（把外部账号对到人：从名单里点，名单里没有才新建）、pages/mcp/McpSessionNewDialog.tsx（网关的新建会话：点是什么程序，名字跟着填好） clear-datasets.ts（一次删多个：一个一个预检、带票删，什么时候留着、什么时候停，纯函数） report-page-view.ts（报告详情的地址、并排选择、回应链与显示，纯函数） report-review-view.ts（报告审阅状态应答、列名检查、统计与筛选，纯函数） components/ReportReviewList.tsx（报告清单按状态或事物分组、共享状态看板、移动与列设置） bench-blocks/draw-steps.ts（数据视图分几步画、没变的块沿用旧对象、占位多高，纯函数） bench-blocks/use-tick.ts（页面开着不动时，相对时间和甘特图的「今天」自己往前走） work-items-view.ts（事项列表的分组、计数、行说明，纯函数） sop-binding-view.ts 与 components/SopBindings.tsx（SOP 列表「给智能体用」：从名册里选给哪个团队、哪个智能体，只能看还是能执行；已经给的写名字，能收回） home-view.ts（全景首页的行、格子、总结句，纯函数） todo-view.ts（市场属主首页那一张单子「要你动手」：哪些上单子、怎么排、写什么话，纯函数）、todo-send.ts（点了回答以后：先从单子上拿走，留几秒撤回，再发；没发成的放回来）与 components/TodoList.tsx（画出来，会话窗口最上面也用它）、Pick.tsx（点一下选上、再点取消的一格）、Sign.tsx（会话的状态签，和「几件等你定」的小标） owner-asks.ts（会话用平常的话问过他、他还没答的几件：一句一句往后看，问了就在、答了才撤，别的会话替他答了的另列，纯函数）、use-asks.ts（在后台替它读记录：同时两个，别的电脑上的一次一个；只记编号和时刻）与 components/AskCard.tsx（窗口最上面的一件：它那时说的、能点的回答、「不用管了」） courier.ts（排着的话替他送：多久来问一次、一句一句地送、没送成的隔多久再试；挂在外壳上，开着哪一页都在办） renew.ts（标签页开着不刷新，市场上了新版它自己换过去：只有全景和「会话」两页，几时看、几时换、什么时候先不换） schedule-view.ts（各台机器上设了哪些定时：多久跑一次照 DSH 的说法写、几时算晚、哪几条要提醒他、在用的停着的怎么摆，纯函数）、use-schedules.ts（打开就读一遍、五分钟再读，哪台慢不拖住别的，没读成的留着上次的）与 pages/sessions/SchedulePanel.tsx（会话页右边「定时」那一格）、components/HomeTimers.tsx（全景上要看一眼的几条） rooms-store.ts（聊天室手上的东西：各台的房、开着的一间说过的话、写了一半的字，几时读、怎么送、点错了怎么收回；换一页还在）、rooms-api.ts（它的接口，没成的写成哪一句）、room-says.ts（服务端的一行行变成一句句）、room-view.ts（走到哪了写什么、还能点什么、怎么摆开）、room-members.ts（房里的一位写成什么、说不了话的为什么），都不碰画面，与 use-rooms.ts、pages/Rooms.tsx、components/RoomFlow.tsx（说过的一句，和它下面的状态、回答，以前单独聊的那一张）、RoomSession.tsx（右边那一栏：选中那一位的真实会话，和「会话」页是同一块窗口；翻到房里说起的那一轮；看不到的写明为什么）、SessionPane.tsx（一个会话的整块窗口：标题栏、等他定的、对话、发话框，停、撤回、答题、换模型、点开文件都在里面，「会话」页和聊天室用同一份；窄的那种，不常用的收进「更多」）、SessionWindow.tsx（它里面读的那一半：消息、正在做什么、排着的话）、use-session-desk.tsx（这块窗口外面要记的：看没看过、正开着哪个文件、重置和开通的小窗，两页共用）、PaneEdge.tsx（两栏中间那条能拖的边，旁边看文件也用它） whole-words.ts（长话读全：哪些要接着读、一段段怎么拼、同时问几段、没读成的隔多久再试、写在底下的几个字；不碰页面） session-line.ts（会话清单上的一行写什么，每一样都是字、数或记号，纯函数）与 components/SessionLine.tsx（照它比，没变的那一行不重画） session-lets.ts（「某某可以对他说话」：有没有这个开关、开不了的为什么、开和关怎么说）与 components/LetsSwitch.tsx（标题栏上那一个，和「那台还没跟着关」的一行） session-open.ts（开新会话：能开在哪几处、没开成怎么说、一个编号只开一个）、open-draft.ts（选到哪写到哪，只记在这个浏览器里）、permit-view.ts（它动手前问的那一步写什么、几个回答怎么排）与 components/OpenSession.tsx、PermitCard.tsx、ByHand.tsx（只认亲手点的一下：正在办、对短码、为什么没成） session-model.ts（一个会话用哪个模型：有哪些能换、没换成怎么说）与 cordis-shell/seat-conversation/models.ts（交给官方换模型组件的目录、换、「现在用的」三样） session-reset.ts（原地重置一个会话：会动到什么、为什么现在不能、看着它办完、没办成怎么说）与 components/ResetSession.tsx（它的小窗） session-rename.ts（给会话改名：去空格与控制字、100 字上限、同请求号重试与失败原因映射） open-hands.ts（开通换模型、看文件：要他点哪几样、要到哪了，小窗关了也接着问）与 components/OpenHands.tsx file-words.ts（它说的话里哪些字写的是文件、路径怎么接，纯函数）、file-view.ts（字节变成字、一页一页给、网页关进隔离框，纯函数）、session-file.ts（问那台是什么、一块一块取、没给怎么说、交给官方预览的读法）与 components/FilePane.tsx（右边那一块：拖宽窄、全屏、返回）、cordis-shell/file-host.ts（把官方的文件预览装进来）、FileParts.tsx（md 的正文、旁边的图、网页外面的框）、dsh-plugins.ts（执行上游插件的一处，对话和看文件共用）、seat-conversation/stay-put.ts（旁边开关、拖宽窄、长话补全，眼前那句留在原处） work-item-view.ts（事项详情页的提示、进展、结果解析，纯函数） components/（Shell.tsx 外壳：侧栏与主区卡片；WmPage.tsx 页面骨架：顶栏与内容区） admin-token.ts（统一口令注入）
                components/HostDecisionConfirm.tsx（团队决策卡在「等你拍板」卡片上的市场确认入口：选一项、可补一句、再确认一次）
deploy/         Dockerfile.market（多阶段·非 root·HEALTHCHECK） docker-compose.yml（回环默认·LayerFS 必需·layerfs-p0 测试替身走 profile） docker-compose.control.yml（可选管理端口·回环） layerfs-svc.mjs
docs/           layerfs-service-contract-v0/v1.md（LayerFS 服务契约） data-views.md（数据视图：模块化渲染组件、每台一份数据、经 MCP 更新；设计稿起步，各步进度见文内第十、十三节）
data/           SQLite 数据文件（git 忽略）
```

`server/src/mcp-stdio-upstream.ts`（#474）：`settings.mcp_upstreams` 里 `kind` 为 `ygl-trees` 的上游不走 HTTP，由市场启动 `ygl-trees mcp`（stdio）子进程，工作区取该项的 `ygl_home`。子进程只拿运行必需的系统变量，不继承市场的口令和令牌；它的 `YGL_SESSION` 由市场设成 `market-<前缀>`；上游若配了 `ygl_project`，市场把它设成子进程的 `YGL_PROJECT`（`ygl_project?` 是该类上游的可选字段，形状 `{prefix, kind: "ygl-trees", ygl_home, ygl_project?, enabled?, allowed_tools?, toolCallTimeoutMs?}`），不配则不设。

结构上的约定（新东西该写在哪）见仓库根的 `CONTRIBUTING.md`。`node scripts/tech-route-check.mjs` 把这些约定量成数字，对照 `tech-route.json` 里的基线；CI 每次把体检表写进摘要页。预算档的检查比基线多了、红线档的检查高于目标，CI 就失败；清单相对 main 放宽了预算档、红线档（基线调大、红线目标放宽、档位调低）而那条规则没写 `loosen_reason`（一句话、带 PR 号），CI 也失败；其余只报告。每项现在是哪一档，以 `tech-route.json` 为准。

路由正在按域从 `server/src/index.ts` 搬进 `server/src/routes/<域>.ts`，终点是 `index.ts` 只做装配。域模块导出一个注册函数，`index.ts` 在这组路由原来的位置调用它，所以挂载顺序不变。注册经 HTTP 服务（`server/src/http.ts`）：路由还是挂在同一个 Express 应用上，处理函数原样传入；每次注册都能撤销，由插件注册的随插件卸载一起撤销（`scripts/http-service-test.mjs`）。搬一个域是纯移动，下面的路由快照和录制回放都必须零差异。

周期任务的定时器挂在上下文的 effect 上：在 `root.effect(() => { …; return () => clearInterval(t); }, '名字')` 里建，返回清掉它的函数，上下文卸载时一起停。`scripts/timers-unload-test.mjs` 起一个最小实例、卸载根上下文，核对 `index.ts` 之外的周期定时器一个不剩、进程自己退出。体检的「裸的 setInterval」只数代码里不在 `.effect(` 括号里的调用（注释、字符串、模板正文里的浏览器脚本不算），按文件记预算。

经 HTTP 服务注册的每条路由都要报上动作：`http.post('/api/x', { action: 'x.create', kind: 'admin' }, handler)`。动作名写成 `<域>.<动词>`，类别四种：`read` 读、`write` 写、`decide` 决定、`admin` 管理。没报、形状不对、同一个动作报了两种类别，都注册不上（启动失败）。这一步只登记，不判定，每条路由原有的守卫不变。还直接挂在 Express 上的存量路由没有动作，搬进域模块时补；体检的「没报动作的路由」按文件记预算，只减不增；它是正则计数，另有一条红线拿它和动作快照里「未登记」的条数对账，换个写法绕开计数（比如经 `expressApp()` 或先存进变量再挂）两边就对不上，直接失败。扩展目录给扩展的仍是 Express 应用本身，扩展的路由也不带动作。

对外的面有四份快照，放在 `surfaces/`：路由（带挂载顺序）、动作（`actions.json`：和路由一行对一行，「方法 路径 -> 动作 类别」，存量记「未登记」；MCP 工具沿用工具自己的类别）、MCP 工具、表结构，由 `scripts/surface-snapshot.mjs` 从一个隔离实例里导出。动作清单和路由对不上，导出直接报错。改了面就加 `--write` 重新生成，把快照和代码一起提交。

快照管的是「有哪些路由、按什么顺序」，应答对不对由录制回放管。`surfaces/replay/<域>.json` 里是一组请求和录下来的应答：状态码、响应头、响应体。`scripts/route-replay-test.mjs` 按场景各起一个隔离实例，对同一组请求重放，有一处不一样就失败。搬路由之前先录，搬完重放必须零差异。有意改了行为，就加 `--record` 重录，把录制和代码一起提交。

每次都不一样的东西不比：`Date`、`Connection`、`Keep-Alive` 三个头不录；时间里的数字换成占位，写法留着（所以时间的写法变了看得出来）；按内容算出来的 ETag 只留长度。值每次都变的响应头只遮那几个字节，在请求上用 `vary` 点名：`$location: ['port', 'query:state']` 把跳转地址（`Location` 头和写进正文的地址）里回环地址后面的端口换成占位（分「市场端口」和「别的端口」，回调地址写死成别的端口看得出来）、点名的查询参数的值换成只留长度的占位，主机、路径、别的参数照比；`$cookies: { 名字: ['value', 'max-age'] }` 把这个 cookie 的值换成只留长度的占位、`Max-Age` 按分钟四舍五入（差一秒不报，期限改了照样报），cookie 的名字和 `Path`、`HttpOnly`、`SameSite`、`Secure` 等属性照比。不许为了会变的内容整段不比（`compare: 'status'` 只给借别的域布置现场的请求用）。

应答里由「现在」算出来的数（还有几天过期、今天是哪一天）每次也不一样。这样的场景在请求集里写一个 `clock`（ISO 时刻），实例的时钟就从那一刻开始走（`scripts/replay-clock-preload.mjs`，只在测试环境可用），这些数才能录下来比。数据库自己取的时间不受影响。应答体里每个实例随机生成的值（密钥、签名），在那条请求上写 `vary`：点名的字段换成占位，只留类型和长度；由「现在」算出来、带毫秒的数也可以点名，往下取整再比。`vary` 之后签名只比长度，所以签名卡片的请求另写 `verify: "a2a-card"`：换占位之前先用卡片里的公钥验签名，验的结果录下来比。要认人的路由，场景写 `fixtures: ["identity-fake"]`，登录提供方换成假的（`scripts/identity-fake-provider.mjs`，只在测试环境可用），不访问外部系统。要从 GitHub 同步或要碰 LayerFS 的路由，场景写 `fixtures: ["github-fake"]`、`["layerfs-fake"]`：进程里起一个只听回环地址的假服务，同步和影子发布指过去（`scripts/github-fake-preload.mjs` 预先放好几个仓库，`scripts/layerfs-fake-preload.mjs` 的 commit 号按内容算），都只在测试环境可用。统一待办的路由写 `fixtures: ["tasks-fake"]`：ygl-trees 的工作区和命令行调用、A2A 状态端点、三个扩展来源都换成假的（`scripts/tasks-fake-preload.mjs`，命令行调用在进程里截下，不起子进程），只在测试环境可用。要录页面兜底这一层（前端外壳、静态托管、最后的 404）的场景写 `fixtures: ["web-dist-stub"]`：进程里 `web/dist` 之下的路径改读一个内容固定的占位目录（`scripts/web-dist-stub-preload.mjs`，真的构建产物不碰），本机有没有构建、CI 有没有构建，录下来都一样；只在测试环境可用。经 HTTP 建不出来的磁盘前提（比如台已经物化好的版本目录），场景写 `seed_files`：`{ path, content }`，路径是数据目录下的相对路径，不许 `..`、绝对路径和隐藏段。

每条路由都要有未授权、参数非法、正常三类请求。类别按录下来的应答核对：未授权是 401 或 403，参数非法是其余的 4xx，正常是 2xx 或 3xx；请求上标的类别和应答对不上，脚本就失败。确实没有某一类的路由（比如不读任何参数，就没有会被拒的输入），在请求集的 `exempt` 里写明理由，并指给一条打在这条路由上、照常应答的请求。

设计 token 以根目录 [`DESIGN.md`](DESIGN.md) 为唯一事实源；`design-system/workbench-market/MASTER.md` 只保留风格基调（Minimalism & Swiss）与字体决定，其中的配色表已作废。


> **验证资产为本地产物不入库**（隐私治理·监督席处置单）：`evidence/`、`verify/`、`tmp/` 已 gitignore——E2E 摘要/判据冻结包/运行截图属本机生成物，fresh clone 后先跑一轮 E2E 再 make-submission（摘要门 fail-closed 即本义）。冻结报告另存 `~/.ygl-trees/verify/archives/`（zip 可携带）。**既有克隆合并 untrack 批后须恢复本地验证资产**（untrack=索引删除语义·合并即删工作树文件·全机验证链静默断）：`git checkout <untrack 前 SHA> -- evidence verify && git restore --staged evidence verify`——文件回工作树·不回流索引·gitignore 罩住。**净克隆自举**（#95 修正）：`verify/material.md`/`candidates.json`/`reviews.json` 三件套由 `node scripts/gen-verifier.mjs` 从**单一事实源再生成**（生成器自建 `verify/` 目录·净克隆一条命令重建 175 判据）。干净克隆跑验证链步骤：`node scripts/gen-verifier.mjs` → 跑一轮 E2E 产 `evidence/e2e-summary.json`（摘要门 fail-closed 即本义）→ `node scripts/make-submission.mjs --source-db <绝对库路径> --target-mode isolated --isolated-root <合成数据根>` → `ygl-trees verify submit/prepare/run`。


### 文件面 URL 语义（#164 P1②）

| 面 | 语义 |
|---|---|
| `POST /api/apps/:slug/files` | multipart 上传（`file` 字段·≤100MB）；可带 `note`/`created_by` 表单字段 |
| `POST /mcp` `app_files_upload` | **MCP 侧上传**：`{slug,name,content_base64,size?,sha256?,mime?,note?,created_by?}`——同表同链（app_files+落盘）。有的 MCP 客户端会把过长参数截短（常见截在 64KB），所以 base64 严格校验、带了 `size`/`sha256` 不符即拒收不落库、恰好 65536 字符又没带时按疑似截断拒收；大文件优先用 REST 原始字节上传。成功应答带 `integrity`（带了 sha256 且对上为 `sha256-verified`，只带 size 为 `size-verified`，都没带为 `unverified`）和给 agent 的 `next`：应答的 `sha256` 是服务端对已保存字节算的，与本地一致即完整，不需要下载回读 |
| `GET /api/apps/:slug/files` | 列表（倒序游标）：`id/original_name/mime/size/note/created_by/created_at/last_download_at/download_count/stale_since/url`·软删行不返·`?stale=true` 只列已标记久未使用的 |
| `GET /api/apps/:slug/files/:id` | 下载：`Content-Disposition` 白名单 mime inline（png/jpeg/webp/gif/pdf/plain/csv/markdown），其余 attachment·`nosniff`·强 `ETag`=sha256、单段 `Range`（`If-None-Match` 命中 304） |
| `PATCH /api/apps/:slug/files/:id` | 更新 `note`（≤500 字） |
| `DELETE /api/apps/:slug/files/:id` | 软删（`deleted_at` 置位·原行留审计·列表隐藏） |

下载热度（#1587）：浏览器、MCP REST 和下载票统一更新 `last_download_at`（ISO 时间，尚无下载为空串）及 `download_count`。同一下载票的续传只增加一次次数。直接下载的客户端可为每次下载生成一个 UUID，在各段请求中复用 `X-Download-Chain` 请求头；按台、文件、内容版本去重，在当前进程中保留十分钟，最多一万条链。未携带链标识的请求分别计数。304、416、HEAD 不增加次数。票的使用限次仍按每次请求扣除。

久未使用的标记（#1587）：每天一次的后台任务（起来一分钟后先跑一次）把「最后下载时间，或没下载过的文件的起算日，早于 `WM_APP_FILES_STALE_DAYS` 天」且没被引用的文件写上 `stale_since`（ISO 打标时间，空 = 不陈旧）。起算日是加这一列那天的上线日，只记一次；文件比那天晚上传的，从它自己的上传时间算。标记只是元数据：不挪、不删文件，不影响下载；文件再被下载时立即清空。列表和 `app_files_list` 每项带 `stale_since`，带 `stale=true`（工具参数 `stale: true`）只列这些。

每周属主清单在 UTC 自然周（周一开始）的首次成功巡检后生成，保存于部署机的私有数据目录 `DATA_DIR/reports/app-file-stale/YYYY-MM-DD.json`。包含台 slug、文件 ID、文件名、字节数、最后下载时间、上传人、打标时间及未覆盖引用来源。部署机维护者取阅并交给属主。同一周重启不覆盖已生成清单，下一周按当时标记重新取数。清单只供人工复核，删除仍走既有人工确认流程。

引用排除只认台数据行里的 `file_ids`（仓内唯一结构化指向台文件的引用）。工单事件、知识库条目、视图里没有指向台文件的引用字段，这三处查不到，每轮任务都把它们列在 `uncovered_sources` 里——宁可少标，不误标。查引用时只要出一处错，这一轮整体不标。

### 来源：GitHub main（属主 2026-11-02）

非挂载类工作台（`market-app` 自产台与 `kind=sop` 的 SOP 台）**只接受 GitHub 仓库 main 分支**；挂载类（按 URL 登记、经 `/go/` 门户打开的外部台）不受影响。

- **两种仓库组织都行**：每台一个独立仓库（`source_repo: "owner/repo"`），或集中仓库每台一个目录（再加 `source_path: "apps/<slug>"`）。`https://github.com/owner/repo(.git)` 会规范化成 `owner/repo`。
- **分支写死 main**，不收分支参数。市场拉 main 头 commit → 递归列该目录文件 → 逐个取内容；版本记下 `source_commit`，changelog 缺省 `[github] <repo>[/<path>]@main <短 sha>`。
- **谁能同步**：首次登记或改来源只走 REST `POST /api/apps/<slug>/sync`（本机 CLI 或管理员）；已登记的台可由 MCP `app_sync` 重拉（不收来源参数）。main 头与活跃版同 commit 时不出新版。
- **发布门禁照旧**：空文件、体积骤降 >50%（`force:true` 可越）、HTML div 失衡一律 400；60s 同 slug 发布锁照旧。
- **关闭的入口**：`POST /api/apps` 直接传 `files` / `patch` → 410；MCP `app_publish`、`app_draft_open/edit/submit` 移除。`task-center` 内置元台仍只走管理员人工面。
- **收敛前直接发布的旧台**：历史版本照常可回滚；要出新版先由管理员带 `source_repo` 绑定一次。
- 环境变量：`WM_GITHUB_TOKEN`（可选·读私有仓库）、`WM_GITHUB_API`（只给测试指向本机替身·缺省 `https://api.github.com`）。生产需能出网访问 api.github.com。测试替身见 `scripts/github-fixture.mjs`，判据见 `scripts/github-source-smoke.mjs`。

## 数据面语义（#164 P2）

发布元数据（未传=继承·显式空串=清空）·`enabled`（仅列表可见性）·SOP 步骤字段（保存时哑存储；`sop.yaml` 里声明了校验属性的，完成时服务端校验）——详见 [docs/datastore-and-semantics.md](docs/datastore-and-semantics.md)。

## 脚本目标必须显式（#341）

脚本不从仓库 server/data、用户技能目录或任何默认服务地址推断目标。缺少目标/模式时，在网络、数据库或目标目录访问前非零退出；**127.0.0.1:9800 同样不是安全缺省**。生产模式额外要求命令行 `--ack-production-target`，技术确认不代替实际维护授权。服务器自身正常 DATA_DIR 默认不在此脚本整改范围。

- 历史快照冒烟（当前 33 个，名单以 `scripts/explicit-data-target-inventory.json` 的 `snapshotScripts` 为准；#341 时是 39 个，之后几份门户冒烟改成空库隔离移出了名单）：`node scripts/<name>-smoke.mjs --source-data <绝对源数据目录> --target-mode isolated --isolated-root <专用合成根>`。库源与 apps/skill-snapshots/uploads 都从同一显式目录取；源目录不缺省，不能把生产库简单称为 isolated。
- 打包：`node scripts/make-submission.mjs --source-db <绝对库路径> --target-mode isolated --isolated-root <专用合成根>`。只从指定库产生快照，库缺失报错，不再默默跳过或取仓内库。构建/材料仍从脚本所在检出取。
- 多源导入：显式 DATA_DIR、SKILL_SRC_A/B/C（或 --data-dir/--source-a/b/c）以及模式/隔离根；未配置的可选源需显式指向自己准备的空目录。`--dry-run`/`--selftest`也不能扫描默认个人目录；dry-run不导入context，不创建数据库/快照。
- 单技能：显式 DATA_DIR、SKILL_SRC（或 --data-dir/--source-dir）；快照与库共用显式DATA_DIR，不再固定写入仓内 skill-snapshots。
- 服务层冒烟：`--data-dir <绝对库目录>` 与模式/隔离根必须先校验，再动态导入context；不允许顶层导入隐式建库。
- 监督：sup-audit必须给 `--api http://127.0.0.1:<测试端口> --summary <绝对摘要路径>`；sup-live必须给 `--api ... --log-file <绝对日志路径>`。都要显式模式，拒重定向。没有 `--restart-task <精确名称>` 时只报健康不点火；点火只准显式production+确认，不创建/修改计划任务。
- 隔离模式要求绝对目标位于显式 --isolated-root 下，递归拒源树内及其祖先链接/junction穿越（含数据库文件和被复制的子目录），拒当前检出的server/data与个人.dsh/.ygl-trees；它不能证明整个目录没有业务数据。生产路径不能伪装成隔离源。URL还必须显式端口/规范host，isolated拒9800/9801/3080、非回环、URL凭据/query/fragment/path。

合成跑器只向子进程显式传 SCRIPT_SOURCE_DATA_DIR、SCRIPT_SOURCE_DB、SCRIPT_TARGET_MODE=isolated、SCRIPT_ISOLATED_ROOT；这些没有代码缺省值。手动操作优先命令行参数，生产确认旗标不从环境继承。不向服务端注入这些脚本参数以改变其运行行为。

这些快照冒烟的自启实例必须经子进程独立IPC报告监听端口后才发HTTP；子进程未成功绑定或退出时拒请求，不以任意端口200当自有服务。本地接口测试只从本机网卡枚举地址，不继承LAN_IP；同测试端口的非本机host在底层fetch之前拒绝。本次亦收口appdata与skill-smoke这两项遗漏。此防意外碰撞，不是对恶意本机端口重绑定的原子证明。

验证：`node scripts/explicit-data-targets-test.mjs`拦截所有负例网络/子进程/SQLite/目录访问，正向仅合成目录；原脚本不拿真实服务试。`scripts/explicit-data-target-inventory.json`固定本次清单。冻结包/已有验证报告不就地改写，旧命令需显式传参后重新运行新报告。

## 开发验证器

v69.2 仅更新判据65的源码结构口径（继v69.1追加GoFrame遮蔽与属性值副作用拒绝，并明示数据流限度）：M4 将 iframe 构造移到 GoFrame，提取器检查使用页到 GoFrame 的受限顶层 return／const 绑定结构，并保留 raw URL、删除组件调用、不经门户、遮蔽与死 return 必红反例；需新材料重新 submit/prepare，不覆盖旧 v68 的174/1报告。175编号不变，结构检查不替代运行时E2E。见 [迁移说明](docs/archive/verifier-v69-portal-chain.md)。

基于 ygl-trees verify 管线（M13 spec validator）的闭集判定器 v69.2：**175 条判据**五十四维覆盖——数据域完整性（9：types/workbenches 全部数值与枚举列域）、种子与配置（6：类型数 ≥9、内置 web、ollama/streamlit 探测路径钉、巡检三键、工作台非空）、提交物结构（20：清单/源码/构建产物/脚本/自举档案/设计规范/证据资产）、**颜色可见性**（18：经对比度审计的色值钉位，如次级文字 #5A6577=5.9:1、焦点环 rgba(5,150,105,.6)、深底状态文字 rgba(255,255,255,.85)）、**E2E 行为证据**（3：用例规模（≥25 含驾驶舱/统一门户/自产台/凭据注入/WS 握手/SOP 台/MCP 生产通道/SOP 管理页/运行时批用例）、全绿、时间戳，源自 e2e_test.py 落盘的 evidence/e2e-summary.json）、**渲染层对比度探针**（2：E2E 内置 Playwright 实测 DOM 前景/背景配对——深底状态文字曾实测 1.18:1 不可见，此维度在行为层抓住同类回归，9 处目标全 ≥4.5:1 且 fail-closed）、**任务驾驶舱**（3：驾驶舱名称域完整、Cockpit.tsx 在位、/api/cockpits 路由钉位）、**统一门户**（4：代理中间件与禁嵌头剥离逻辑在位、代理依赖声明、使用页 iframe 走 /go/ 同源代理）、**台生成器**（5：自产台 slug 域完整、market-app 内置类型在位、发布路由与版本链表钉位、演示自产台常驻）、**凭据注入**（3：服务端注入头钉位、表单凭据字段钉位、E2E 注入行为断言钉位——认证类工作台凭据不再明文拼 url）、**WS 升级**（2：upgrade 事件挂载与握手 Origin 改写钉位——upgrade 不流经 Express 中间件链且不触发 proxyReq 钩子，缺位时 HTTP 通而 WS 死（DSH 台「重新连接中」的实测根因），E2E 以 socket 级 101 握手断言钉住行为）、**SOP 台**（5：运行真源表 sop_runs 与 Redis 状态层模块 runStateSave 钉位、Runner 服务端渲染与运行 API 钉位、E2E 行为断言钉位——状态层 Redis 热态 + 持久层 SQLite 真源的分层治理，Redis 不可达自动降级直写）、**MCP 生产通道**（4：/mcp 端点与工具注册表钉位、JSON-RPC -32601 协议合规锚点、E2E 行为断言钉位——AI 会话直连市场的 agent 原生供给面）、**SOP 管理页**（4：Sops.tsx 在位与 SOP_STATUS 状态语义表钉位、/sops 路由钉位、演示 SOP 常驻钉位——状态徽章可视化状态机 + run 记录直查分层持久化数据）、**凭据面防泄露**（2：maskSensitiveQuery 掩码函数与掩码回传保护钉位——REST/MCP 无认证出口对 url query 敏感参数与 auth.value 统一脱敏，代理侧 DB 直读不受影响）、**安全批整改**（2：auth.value+MCP 脱敏、CORS 白名单、draft 403 瘦身——外部评审 #1/#2/#3/#11）、**门户 Location 改写**（2：proxyRes 的 goWid 备份钉位与行为断言——3xx 跳转改写回 /go/ 前缀内，评审 #4）、**安全批双锚**（3：CORS/MCP 协议/draft 403 三面源码+行为双锚——防「代码在而行为回归」）、**运行时批整改**（4：巡检重挂/删台清注册/导入 replace 语义钉位 + 组 19 断言探针——评审 #5-10）、**A2A 网络接入 P1**（4：上游一致卡片签名/绑定口令/节点短 id/裁判冒烟——GH #17 只读暴露）、**Agent 执行数据面**（3：run 持久化同链核心 + MCP sop_run_* 五工具 + 人机同链断言）、**导出脱敏**（3：默认 maskForApi + 导入掩码跳过 + 行为断言——compliance 二期首项）、**注册 CRUD MCP 化**（3：REST 同链核心/凭据硬拒绝/行为断言——agent 自主登记外部台）、**破坏性测试隔离**（1：导入 replace 永不碰活库——84 事故根治）。内容与 JSON 在 CLI 闭集不可直接判定，经三张提取表桥接：`verifier_text_facts`（色值与源码事实钉位）、`verifier_e2e_summary`（E2E 摘要）、`verifier_contrast_checks`（渲染对比度实测），由 make-submission.mjs 打包时从当前源码/证据重新提取写入快照。typecheck/lint/build 不在闭集内，由开发流程自行执行。

```bash
# 0) 再生成三件套（单一事实源 175 单元表 → verify/material.md + candidates.json + reviews.json）
node scripts/gen-verifier.mjs

# 1) 生成判定面：活库快照（含色值/E2E/对比度提取表）+ 封装提交物（幂等，干净克隆自愈——tmp/ 不存在时自动创建；E2E 判据依赖 evidence/e2e-summary.json，未跑 E2E 则 fail-closed）
node scripts/make-submission.mjs --source-db /absolute/test-data/workbench-market.db --target-mode isolated --isolated-root /absolute/test-data

# 2) 构造期（材料 → 候选 → 盲审 → 三重门 → 冻结 spec；材料/候选/盲审改动后需重新 submit；file 判据需 --attach 提交物 tar）
ygl-trees verify submit --title "workbench-market 开发验证器 v68" --text verify/material.md --attach tmp/submission-v16.tar.gz
ygl-trees verify prepare <material-id> --candidates verify/candidates.json --reviews verify/reviews.json --db tmp/verify-snap.sqlite

# 3) 执行期（可重复跑；--submission 指向封装提交物而非仓库根——file 型全仓扫描在 pnpm 联接点上不可行）
ygl-trees verify run <spec-id> --db tmp/verify-snap.sqlite --submission tmp/submission

# 4) 判定报告可视化（多 run 对照，单文件 HTML）
node scripts/verify-report.mjs <run1.json> [run2.json ...]
```

基线：`run_62af35289857cabe` 175/175 PASS（spec_049eae7969a2，2026-10-27）；初版基线 `run_766e0c923b514232` 58/58 PASS（spec_24a0b30d47d1，2026-10-20）。红测四条：`run_8b5fa9dcc555773c`（删 ollama+README）V10/V12/V16 精确 FAIL；`run_45ce9306eb05a210`（源码改 #5A6577）V37 精确 FAIL；`run_79cacaa31cd69a45`（E2E 13/14 + 轴色漂移）V49/V53 精确 FAIL；`run_aa92adf654b5964a`（篡改对比度记录为 1.18:1）V56 精确 FAIL——DOM 探针 → 摘要 → 提取表 → 判据的 fail-closed 链路实证。判据源文件在本地的 `verify/`（本机生成、不入库，见上文「验证资产为本地产物不入库」）：material.md（冻结材料原文）、candidates.json（VU 候选 + checker）、reviews.json（三问盲审结论）；175 单元表由 [scripts/gen-verifier.mjs](scripts/gen-verifier.mjs) 单一事实源生成。

## 统一待办（omni-inbox）

任务聚合（只读，勾销回原系统）：`GET /api/tasks` 返回任务信封 `{id,source,title,status,due,link,project}` 与源元数据。**#324：匿名查询前401；新鲜内部会话只读明确获授权的来源/对象，管理者凭有效口令读取；取消聚合共享缓存，响应 private/no-store。**
- **ygl-trees 源**：只使用显式绝对 `YGL_HOME` 且已有的工作区；管理员枚举 active 项目，普通内部用户只查询单独批准、工作区绑定且未过期/撤销的精确项目，无授权不启动 CLI。
- **market 源**：running SOP run 与已发布任务；普通用户只读有既有 run 读权的 run/intake 任务，SQL 层按范围查询，不按 started_by 推权。
- **A2A 源**：仅管理员、配置启用时查询；普通内部用户默认无权。来源故障只出稳定脱敏错误码。显式项目授权/撤权接口与测试边界见 [读取权限契约](docs/tasks-read-authority-324.md)。
- **扩展来源**：`WM_EXTENSIONS_DIR` 里的扩展可经 `ctx.tasks.addSource` 注册来源（带显示名与颜色），按查看人现取；失败降级为稳定码 `<来源键>_source_unavailable`，不透传原始错误，不阻塞其它来源。
UI：原来的 `/tasks` 页、总览待办聚合卡和驾驶舱的「统一待办」卡已在 2026-11-13 #664 退役（驾驶舱里存着的 `kind=tasks` 面板数据不动，页面不再画）；接口 `GET /api/tasks` 照旧。

## 扩展

公开仓库只带通用能力；部署方的私有功能（页面、接口、待办来源）放在仓库外，经 `WM_EXTENSIONS_DIR` 挂进来。不设就什么都不加载。

- 目录形状：`<WM_EXTENSIONS_DIR>/<扩展名>/`，扩展名 `[a-z0-9-]`。`server.ts`（或 `.mjs`/`.js`）导出 `register(ctx)`，启动时调用一次；`web/index.tsx` 默认导出 `{ name, routes, nav, marketOnly }`，**构建期**由 `web/vite-extensions.mjs` 并入前端（`WM_EXTENSIONS_DIR` 要在 `pnpm --filter web build` 时也设上）。
- 出错不静默：目录不存在、不是绝对路径、子目录两种入口都没有、模块加载失败、没导出 `register`、`register` 抛错，服务端都**拒绝启动**并点名扩展与原因；前端构建同样失败。
- `ctx`（`server/src/extensions.ts`，`apiVersion` 1）：`app`/`wrap` 挂路由（在身份与写门之后、SPA 回落之前）；`adminGuard`（口令或站内管理员）；`identity.resolveViewer`/`identity.loginUrl`（认市场会话、给站内登录页地址）；`odoo.*` 已弃用（Odoo 2026-11-17 下线，留一版兼容壳：`url` 回空串、`sessionOf` 回 null、`addReturnPath` 不做事，`resolveViewer`/`loginUrl` 转给 `identity`，首次调用告警一次，下一版删）；`tasks.addSource`；`remoteWrite.allowExact`（业务写面：远程浏览器 POST 该精确路径不经管理写门、由扩展自己判身份，只收 `/api/<非宿主命名空间>/…`，进 S3 豁免面快照）。
- 前端扩展从 `@wm/host` 取宿主组件（`WmPage`、`loginHref`）；`react`、`antd` 等按宿主的一份解析。`loginHref(login_url, 当前页)` 给出站内登录页的地址，整页跳过去、登录完回到当前页。Odoo 下线（2026-11-17）前的 `odooLoginHref`、`useOdooPopupLogin`、`ODOO_SESSION_CONFIRMED` 保留一个版本：都改成整页跳站内登录页（不再弹窗、不再派发事件），第一次用时在控制台告警一次，下个版本删除。
- 镜像：`deploy/Dockerfile.market` 有一个空的 `wm-extensions` 阶段，部署方用同名构建上下文覆盖它（compose `build.additional_contexts`），并传构建参数 `WM_EXTENSIONS_DIR=/opt/wm-extensions`；运行时同样设 `WM_EXTENSIONS_DIR`。
- **路由报动作**：新写的路由用 `ctx.routes.add(method, path, { action, kind, who, statusNotVerdict? }, handler)`，经 HTTP 服务注册，和核心路由一样报动作。
  - 动作名 `<扩展名>.<动词>`（只有一个点，动词里分段用连字符，比如 `lifecycle.board-read`）。
  - 扩展名（也是动作前缀和路径首段）不能和核心动作的域、核心路径的首段重名：`api`、前端页面的首段（和 `web/src/App.tsx` 对得上）、内容面和资源的首段写在 `server/src/extensions.ts` 的保留名单里；核心路由栈里的首段（含直接挂在 Express 上的）在全部路由注册完之后自动收集再核一次。撞上了拒绝启动——否则扩展会抢走比它晚挂的核心路由。
  - 路径只能在 `/api/<扩展名>/…` 或 `/<扩展名>/…` 下，只收字符串。
  - 类别和方法要对得上：POST、PUT、PATCH、DELETE 不能报 `read`。处理函数实际写不写库没法在注册时看出来，报窄只有方法这一道检查，其余靠评审。
  - `who`（谁能调）只能从市场已有的口径里选：`anonymous`（登录门关着时匿名也能调）、`member`（登录认出来的人）、`admin`、`owner`；管理类只能给 `admin`/`owner`，`anonymous` 只能配 `read`/`write`。判定（阶段六）照它算，扩展不改核心的内置清单。
  - 不合格都在注册时抛错，拒绝启动并点名扩展。旧扩展按 `ctx.routes` 有没有来判断能不能用（`apiVersion` 不变）。
- **中间件**：用 `ctx.routes.use(path, { purpose }, handler)`，路径在自己的命名空间下，写明用途（进扩展的面）。
- **直接挂的**：经 `ctx.app`（或别处拿到的 Express 应用）挂的路由、中间件、子路由器照旧能跑，但每个扩展 `register` 前后对比路由栈，没报的逐条点名（日志 `source: extensions`、`event: route-undeclared`；中间件和子路由器记 `middleware-added`，子路由器里面的路由看不见，整层算没报）并合计。`WM_EXTENSION_ROUTES=enforce` 时只要有没报的层（路由、中间件、子路由器都算：中间件一样能直接应答）就拒绝启动（阶段六切换判定时打开）。`register` 之后才挂的点不出来。
- **扩展的面**：`node scripts/surface-snapshot.mjs --extensions <扩展目录> [--out <文件>]` 带扩展起实例，只导出扩展那一节（报了动作的路由和没报的），缺省打到标准输出；不写 `surfaces/`、不进核心快照和体检预算，部署方放进自己的私有仓库。
- 冒烟：`node scripts/extensions-smoke.mjs`、`node scripts/extension-routes-smoke.mjs`。

## 鉴权边界与代理相对路径（#132 ⑨⑩）

### REST vs MCP 鉴权差异表

| 面 | 写操作 | 读操作 |
|---|---|---|
| REST `/api/apps`（发布） | 直接发布已关闭（`POST /api/apps` 回 410，`task-center` 元台除外，要管理员）；出新版走 `POST /api/apps/:slug/sync`（管理员或本机命令行） | 开放（GET） |
| REST `/api/apps/:slug/data`、`/files` | 提交、上传开放（台的匿名提交面）；删、改备注要管理员 | 本台的台令牌、管理员（同源）或本机命令行；下载另认本台页面的查看凭证（`WM_APP_DATA_READ`） |
| REST `/api/sop/runs`（开建） | 开放：开建的人在应答里拿到这个 run 的上传令牌和读凭证 | — |
| REST `/api/sop/runs/:id`（保存一步）、`…/finish`（完成） | **这个 run 的 `X-Run-Upload-Token`**（run 还在执行）、管理员（同源）或本机命令行，先于查 run，不满足 403（`WM_SOP_RUN_WRITE`）；执行页自己带上；换了浏览器、本地没存令牌的旧 run 只能管理员处理 | — |
| REST `/api/sop/runs/:id/void`（作废）、`…/upgrade`（升级） | 管理员（同源）或本机命令行；上传令牌不行 | — |
| REST `/api/sop/runs/:id/files`、`…/files/refs` | **run-scoped `X-Run-Upload-Token`**（启动响应/派单回执取）或管理员口令；refs 另逐条核源 run 读凭证 | 列附件、下载要这个 run 的读凭证（`X-Run-Read-Capability`）、主体的 run 读授权或管理员（#309 第二段） |
| MCP REST `/openapi.json`、`/api/mcp-rest/*` | 与 `/mcp` 同一套：只认 `Authorization: Bearer <会话令牌>`，不走浏览器登录与管理口令 | 同左 |
| MCP `/mcp` | 无独立口令——网关模式下按会话 `grants` 工具白名单授权（`Authorization: Bearer <token>`）；`access_info` / `access_request` 和读技能的 `skills_list` / `skill_search` / `skill_read` 免授权（仍要有效的会话令牌），缺权限的会话据此看目录、提申请、自学 | 同左 |
| 管理面（settings/mcp sessions） | `X-Admin-Token` 必带 | 部分开放（脱敏） |

**推荐路径**：agent 侧一律走 MCP（授权白名单可审计）；人工作业走 REST+口令；远程台面发布用 T1 豁免清单内的业务写面。

### MCP 工具的 REST / OpenAPI 开放

MCP 自带一套 REST：不说 MCP 协议的客户端（普通脚本、按 OpenAPI 导入工具的平台），以及要传大文件的 agent，用**同一个会话令牌**（`Authorization: Bearer <会话令牌>`）按 REST 调用。认证、授权、审计和 `/mcp` 共用同一条链，不走浏览器登录和管理口令。给调用方看的写法（令牌从哪来、逐步的例子、状态码）在技能 [REST 接口](skills/wm-capability-access/references/rest.md)，例子在 CI 里真跑；这一节讲实现。

- **入口告诉 agent**：MCP `initialize` 结果和 `access_info` 都带 `openapi_url`、`rest_base`（设了 `MARKET_PUBLIC_URL` 就用它当基址）。`app_files_upload` / `app_files_list` 的描述里也写了大文件改走 REST。
- **文档**：`GET /openapi.json`（或 `/api/mcp-rest/openapi.json`）返回 OpenAPI 3.1，分两部分：
  - 文件与资源接口：二进制请求体和响应写的是 `application/octet-stream` / `multipart/form-data`，`x-requires-tool` 标出对应的工具授权。
  - 工具映射：每个工具一个 `POST /api/mcp-rest/tools/{name}`，`operationId` 是工具名，`requestBody` 是工具的 `inputSchema`，`x-category` 标 read/write/admin。

  文档**只列当前会话能调用的接口**（`x-granted`）；匿名或无效令牌返回 401。授权变了要重新拉一次文档。

**文件与资源**（授权映射到现有工具，不另设权限）：

| 接口 | 需要的工具授权 | 说明 |
|---|---|---|
| `PUT {rest_base}/apps/{slug}/files/{文件名}` | `app_files_upload` | 请求体就是文件的原始字节，边收边落盘，不整包读进内存，单文件 ≤100MB；可带 `?note=&created_by=`（`created_by` 缺省为 `mcp:<会话名>`）；推荐带请求头 `X-Content-SHA256`（期望的 sha256），不符 400、不保存 |
| `POST {rest_base}/apps/{slug}/files` | `app_files_upload` | multipart：字段 `file`，可选 `note`、`created_by`、`sha256`（期望的 sha256，也可放请求头 `X-Content-SHA256`，两处都带须一致） |
| `GET {rest_base}/apps/{slug}/files` | `app_files_list` | 列文件，倒序分页（`limit`、`before_id`），带 `quota`；每项含 `last_download_at` / `download_count` |
| `GET {rest_base}/apps/{slug}/files/{id}` | `app_files_list` | 二进制下载 |
| `GET {rest_base}/downloads/{票}` | 不用会话令牌，票本身是凭据 | 附件短时下载票的取件：票由 `app_files_list` 带 `ticket_for_id`（文件 id）申请，只读、只绑那一份文件和发票的会话，2 分钟、默认 1 次（`max_uses` 最多 5，Range 和条件请求各算一次）；用票时再核会话、授权、台和文件，对不上一律同一句 404；`revoke_ticket` 提前撤销 |
| `GET {rest_base}/apps/{slug}/data` | `app_data_list` | 读台数据（分页） |
| `GET {rest_base}/sop/runs/{id}` | `sop_run_get` | 结果与 sop_run_get 相同；没有 run 读授权时只返回元数据 |
| `GET {rest_base}/sop/runs/{id}/files[/{fileId}]` | `sop_run_get` + 该 run 的读授权 | 附件列表与下载 |

- 上传和浏览器上传走同一套入库核心：按内容识别类型（扩展名与内容不符、或是可执行文件返回 415），并检查台文件数配额。返回 `id`、`sha256`、`mime`、`size`、`url`（REST 下载地址）、`download_url`（台页面用的下载地址）、`integrity`（`sha256-verified` / `unverified`）和 `next`；`sha256` 是对已保存字节算的，与本地一致即完整，不需要下载回读。
- 下载：响应头 `ETag` 和 `X-Content-SHA256` 都是文件的 sha256（上传时存进 `app_files.sha256`；早先没存的文件第一次下载时算一次并写回）；`If-None-Match` 命中返回 304；单段 `Range`（`bytes=a-b` / `a-` / `-n`）返回 206，越界返回 416；`If-Range` 不符时回整份。安全头沿用现有下载：`Content-Disposition: attachment`、`X-Content-Type-Options: nosniff`。

```bash
curl -s -X PUT "$REST_BASE/apps/$SLUG/files/report.pdf" \
  -H "Authorization: Bearer $MCP_SESSION_TOKEN" -H 'Content-Type: application/octet-stream' --data-binary @report.pdf
```

```bash
curl -s -H "Authorization: Bearer $MCP_SESSION_TOKEN" -H 'Range: bytes=0-1048575' -o part.bin "$REST_BASE/apps/$SLUG/files/42"
```

**工具调用**：`POST {rest_base}/tools/{name}`，请求体就是工具参数（JSON 对象，可省略，即空参数）。

```bash
curl -s -X POST "$REST_BASE/tools/workbench_summary" \
  -H "Authorization: Bearer $MCP_SESSION_TOKEN" -H 'Content-Type: application/json' -d '{}'
```

| 状态码 | 含义 |
|---|---|
| 200 / 201 / 206 | 成功：工具结果 JSON（本地工具返回业务对象，与 `/mcp` 的 text content 解析后相同；上游工具返回其 MCP 结果 `{content}`）、上传结果、Range 片段 |
| 400 | 参数错误；违反台数据契约时带逐条 `violations` |
| 401 | 缺少或无效的会话令牌 |
| 403 | 会话未获授权；响应里 `hint` 提示调 `access_info` 查看、用 `access_request` 申请，`required_tool` 给出需要的工具 |
| 404 | 工具或资源不存在 |
| 413 | 文件超过 100MB 或台文件数已满；JSON 请求体上限：带有效会话 140MB，其余 4MB（与 `/mcp` 同口径） |
| 415 | 文件内容与扩展名不符，或是可执行文件 |
| 416 | Range 越界 |
| 502 | 上游工具失败或不可达 |

- **审计**：每次调用都记进 `mcp_calls`，`channel` 列区分 `rest` 和 `mcp`（「MCP 网关」页「调用记录」里的「渠道」列）。没办成的在「调用记录」最上面按会话、工具、原因归成一行，次数多的在前（`GET /api/mcp/failures?hours=`，1～168 小时，不写是 24）。只有一处合并着记：同一个来源（会话、渠道、席位、令牌、地址、客户端、连接都一样）用 `result_read` 分许多段读同一份结果，只记第一次；没读成的每次都记。文件接口的 method 记为 `rest/file_upload`、`rest/file_download` 等。
- **大结果给引用**（渐进开放第 5 步）：工具结果（紧凑 JSON）超过 64 KB 时（老客户端点名要的整份目录 `access_info {full: true}` 除外），`/mcp` 的 `tools/call` 和 `POST /api/mcp-rest/tools/<name>` 都只回 `{result_ref: {id, url, sha256, bytes, expires_at}, summary, how_to_fetch}`，原结果存进 `mcp_result_refs` 15 分钟（每个会话最多留 20 份）。`dataset_list` 的摘要里带上全部数据集的名字，照名字再要一个（写 `dataset`），定义直接在应答里，不用取整份。
  - 手上有会话令牌、能发 HTTP 的：`GET /api/mcp-rest/results/<id>`，原样拿到那份 JSON，`X-Content-Sha256` 对得上；
  - 别的：免授权工具 `result_read {id, offset, length}` 分段读，一段缺省 32768 字符；在代码里读的把 `length` 写大，最多 1048576；
  - 两条路都只认建它的会话（别的会话的和不存在的同一句），都按原工具再判一次授权（授权收回了就取不到），都记进 `mcp_calls`（取引用 method 记 `results/get`、tool 记原工具名）；
  - 文件、台数据、SOP run 这些资源接口照旧整份返回，不套引用。
- **与 `/mcp` 的差异**：`/mcp` 对未授权的工具按「不存在」应答；REST 分开返回 403 和 404，方便脚本区分（工具目录本来就能经 `access_info` 看到）。

### 代理相对路径标准式（iframe / 统一门户 `/go/<id>/`）

被测台在 iframe 内的**同源相对请求**要以**页面自身路径**为基准：

- 推荐：脚本/api 调用用**相对路径**（`api/x` 而非 `/api/x`）或显式拼 `location.pathname` 基；
- 或注入 `<base href="/go/<id>/">`（市场门户不做注入·台自持）；
- **禁止**在 bundle 里硬编码根绝对路径（`/assets/...`）——门户代理只改写 HTML 属性与 Vite assetsURL helper，任意自拼的根绝对路径会逃逸前缀（白屏三层修的直接教训，见 PR#128-#130）。

## Docker 部署（#147）

### 快速起

标准栈是市场 + LayerFS 一起起（2026-11-03 `cd64b37` 起 LayerFS 必需，缺配置直接失败、不降级）。起之前要准备两样东西：

1. LayerFS 的源码 context：用 `deploy/build-layerfs.sh <LayerFS 源码检出> <新目录>` 按固定提交导出，下面命令里的 LAYERFS_CONTEXT 指过去；
2. 服务令牌文件：放在仓库外、只给容器读，内容不少于 32 字节，下面命令里的 LAYERFS_TOKEN_FILE 指过去（Compose 以 secret 挂进两个容器，不走环境变量）。

```bash
WM_BUILD_SHA="$(git rev-parse HEAD)" LAYERFS_CONTEXT=<上一步的目录> LAYERFS_TOKEN_FILE=<令牌文件> docker compose -f deploy/docker-compose.yml up -d --build
# 打开 http://127.0.0.1:9800（基文件默认仅回环绑定——安全默认）
```

LayerFS 的两个变量缺一个，Compose 解析就报错。市场镜像构建须传实际构建检出的完整提交 SHA，可选传入发布批次；参数详见下方部署指南。构建阶段用 `gen-build-info.mjs` 生成 `build-info.json`，`build-info.ts` 在启动时读取一次。设置 → 关于与 `/api/health` 使用同一份标识：`version` 为 12 位短 SHA，另带构建时间 `built_at` 和可选 `release_batch`；直接启动源码、未生成文件时为 `dev`。运行时无需设置这两个构建参数。部署要求与发布前检查见 [docs/docker-layerfs-integrated-deployment.md](docs/docker-layerfs-integrated-deployment.md)。

构建要求：Node 镜像内需要有网（npm registry）。内网/离线请换镜像站：
```bash
docker build -f deploy/Dockerfile.market --build-arg WM_BUILD_SHA="$(git rev-parse HEAD)" --build-arg NPM_REGISTRY=https://registry.npmmirror.com/ -t market .
```

### 网络模式（重要）

基文件用的是 bridge 网络：market 在缺省网络上发布 `127.0.0.1:9800`，另接一个 `internal` 的 `layerfs-private` 网络和 LayerFS 通信（LayerFS 不发布任何宿主端口）。所以容器里的 `127.0.0.1` 不是宿主：

| 要探的服务 | 容器内怎么写地址 | 说明 |
|---|---|---|
| 宿主上的服务 | `http://host.docker.internal:PORT` | 基文件没有配，要在覆盖层里给 market 加 `extra_hosts: ["host.docker.internal:host-gateway"]`；WSL 下 ufw FORWARD 可能仍阻 |
| 别的机器上的服务 | 宿主能到的内网地址 | 注册表单里填容器能到的地址，不要填 127.0.0.1 |

> 2026-11-03 之前基文件用 `network_mode: host`，那时容器里 `127.0.0.1` 就是宿主；改成必需 LayerFS 和私有网络后不再是。

### 对外暴露端口（覆盖层 `!override`）

基文件端口是 `127.0.0.1:9800:9800`（仅本机）。要对外：
```yaml
# docker-compose.override.yml
services:
  market:
    ports: !override
      - "0.0.0.0:9800:9800"
```
> 直接写 `ports:` 会与基文件**合并**（追加两条→address already in use），必须 `!override`。

**管理端口**：缺省只监听 `PORT`（9800），管理写在业务面凭口令或站内管理员完成，不需要另开端口。显式设 `WM_CONTROL_PORT` 才多开一个独立管理端口，绑不上时只告警、业务面照常。Compose 下用覆盖文件 `deploy/docker-compose.control.yml` 打开：它设 `WM_CONTROL_PORT=9801`、只映射到宿主回环 `127.0.0.1:9801`，并把探活改成两个面一起看。

### 探活与数据

- **探活端点**：`/api/health` 是存活（只看本进程，不对外发请求），`/api/health/ready` 是就绪（配了 LayerFS 时探测它，结果缓存 10 秒，不健康 503）；镜像与 Compose 的 HEALTHCHECK 用就绪端点。`/health` 不再被 SPA 兜底成 HTML
- **重启策略**：Compose 里 market 与 layerfs 都是 `restart: unless-stopped`，宿主重启后自动拉起
- 数据卷：`market-data` → `/data`（SQLite WAL·停容器前 SIGTERM 自动 checkpoint）
- 备份：`docker compose exec market node -e "require('node:sqlite').DatabaseSync" 2>/dev/null || true`——推荐宿主侧 `sqlite3 /var/lib/docker/volumes/.../_data/workbench-market.db ".backup /tmp/bak.db"` 或经 API `GET /api/export`
- 升级：`git pull && docker compose up -d --build`（数据卷不受影响）
- 恢复：停容器→替换卷内 db 文件→起（WAL 残留自动回放）

### layerfs 服务（必需）

- 标准栈里 market 依赖 layerfs 健康后才起；layerfs 只在 `internal` 网络上，不发布宿主端口
- 令牌从 secret 文件读（`LAYERFS_SERVICE_TOKEN_FILE=/run/secrets/layerfs_service_token`），不足 32 字节 → **拒启**（fail-fast）
- 该服务挂 `/var/run/docker.sock` = 等同宿主 root 权限——仅可信环境启用；market 自己拿不到 Docker socket
- `layerfs-p0` 是测试用的替身（`--profile layerfs-p0`），只映射到宿主回环 `127.0.0.1:18067`，不要在生产起
