# REST 接口：从拿令牌到取文件

给写脚本的 agent 和别的系统用：能发 HTTP 就能调，不用懂 MCP。这里的地址和 MCP 是同一批工具、同一个会话令牌、同一套授权和审计。

标了 `sh rest:名字` 的例子由 `scripts/skill-capability-access-examples-test.mjs` 在隔离实例上逐个真跑。先设好三个变量：`MARKET` 是市场地址（如 `https://market.example`），`TOKEN` 是会话令牌，`SLUG` 是自产台的标识。再定义一个函数，后面的例子都用它：

```sh rest:setup
api() { curl --fail-with-body -sS -H "Authorization: Bearer $TOKEN" "$@"; }
```

## 一、令牌从哪来

| 你是 | 怎么拿 | 多久 |
|---|---|---|
| 脚本、agent、别的系统 | 请管理员在市场的「MCP 网关」页（`/mcp-gateways`）建一个会话，把令牌交给你。令牌只显示一次，市场只存摘要，丢了就重建 | 一直有效，直到管理员吊销 |
| 入了 A2A 网、所在团队在报名册的席位 | 宿主用节点签名去换（`POST /api/a2a/seat-token`），替你带着令牌调用，你自己不经手。节点没报名册就换不到，走上一行 | 1 小时，到期重换 |
| 属主自己的终端 | 不走这套：用个人令牌和 `wm user`，见 `wm-usage` | 1～90 天 |

- 令牌放进权限 0600 的文件或环境变量，不写进脚本、日志、回执和网址。
- 页面自己用的那些接口（别的 `/api/…`）要登录账号，拿会话令牌去调回 `401 login_required`。要的东西都在下面第五节的表里。

## 二、三步走通

**1. 看自己现在能调什么。** 应答是 OpenAPI 3.1，只列这个会话能调的，每个工具的参数表都在里面，也能直接导进认 OpenAPI 的平台：

```sh rest:openapi
api "$MARKET/openapi.json" -o openapi.json
```

**2. 没有的去申请。** 新会话只有免授权的几个工具。能申请的全部工具在 `access_info` 的目录里；写清用途，等批：

```sh rest:access_request
api -H 'Content-Type: application/json' "$MARKET/api/mcp-rest/tools/access_request" \
  -d '{"tools":["workbench_summary"],"reason":"统计市场里有多少台在线，给周报用"}'
```

应答里的 `request.ref` 是这条申请的编号，设成 `REF`，用它查批了没有。`request.status` 变成 `approved` 就能直接调，不用换令牌；是 `rejected`（原因在 `note`）或 `expired`（72 小时没人处理，要用就重新申请）就别再等：

```sh rest:request_status
api -H 'Content-Type: application/json' "$MARKET/api/mcp-rest/tools/access_info" -d "{\"ref\":\"$REF\"}"
```

**3. 调。** 请求体就是工具的参数，应答就是结果：

```sh rest:workbench_summary
api -H 'Content-Type: application/json' "$MARKET/api/mcp-rest/tools/workbench_summary" -d '{}'
```

## 三、查数据、写数据

数据视图台用工具，授予按台申请（写成 `dataset_query@bench:台的标识`，由台的管理层批）。手上已经有哪些台，看 `access_info` 带 `{"tool":"dataset_query"}` 时应答里的 `granted_benches`。查询的写法见技能 `wm-data-views` 的 `references/query.md`：

```sh rest:dataset_query
api -H 'Content-Type: application/json' "$MARKET/api/mcp-rest/tools/dataset_query" \
  -d '{"bench":"demo","query":{"dataset":"orders","filter":[{"col":"day","op":">=","value":"2026-01-02"}],"limit":50}}'
```

写行换成 `dataset_upsert`、`dataset_append`，授予另外申请。参数表同样用 `access_info` 按名字取，没批的工具也取得到。

自产台收到的提交直接读。应答里 `has_more` 是 `true` 时，带上 `before_id=<next_before_id>` 取下一页：

```sh rest:submissions
api "$MARKET/api/mcp-rest/apps/$SLUG/data?limit=50"
```

**结果太大时**（超过 64 KB）应答里没有数据，只有 `result_ref`。把 `result_ref.url` 设成 `RESULT_URL`，一次取完，15 分钟内有效；`result_ref.sha256` 可以拿来核对：

```sh rest:result
api "$RESULT_URL" -o result.json
```

有令牌就别用 `result_read` 一段段读：那是给不能发 HTTP 的客户端准备的，一份大结果要调好多次。

**用 Python 写**，下面这段够用，只要标准库。结果太大时它自己再取一次；没成就把状态码、原因和下一步一起报出来：

```python rest:python
import json, os, urllib.error, urllib.request

def call(tool, **args):
    out = fetch(os.environ['MARKET'] + '/api/mcp-rest/tools/' + tool, args)
    big = isinstance(out, dict) and out.get('result_ref')
    return fetch(big['url']) if big else out

def fetch(url, args=None):
    body = None if args is None else json.dumps(args).encode()
    head = {'Authorization': 'Bearer ' + os.environ['TOKEN'], 'Content-Type': 'application/json'}
    try:
        with urllib.request.urlopen(urllib.request.Request(url, body, head), timeout=60) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        raise RuntimeError(f'{e.code} {e.read().decode()}') from None

print(call('dataset_query', bench='demo', query={'dataset': 'orders', 'limit': 50}))
```

## 四、传文件、取文件

上传：请求体就是文件内容，不超过 100 MB。带上 sha256，对不上就不保存；应答里 `integrity` 是 `sha256-verified` 就是完整存好了，不用再下载回来核对：

```sh rest:upload
api -T report.csv -H "X-Content-SHA256: $(openssl dgst -sha256 -r report.csv | cut -d' ' -f1)" \
  "$MARKET/api/mcp-rest/apps/$SLUG/files/report.csv?note=weekly"
```

应答里的 `url` 是脚本用的下载地址；`download_url` 要登录账号，是给人在浏览器里点的。

列出来，最新的在前：

```sh rest:files
api "$MARKET/api/mcp-rest/apps/$SLUG/files?limit=20"
```

下载：`FILE_ID` 是上传应答或列表里的 `id`。中途断了，把同一条再跑一遍，会接着下。已经下完再跑会回 416（curl 退出码 22），当成功就行：

```sh rest:download
api -C - -o copy.csv "$MARKET/api/mcp-rest/apps/$SLUG/files/$FILE_ID"
```

**手上没有令牌的程序**也能传，用一次性的票。有令牌的一方替它申请，说清是哪个文件：

```sh rest:upload_ticket
api -H 'Content-Type: application/json' "$MARKET/api/mcp-rest/tools/app_files_upload" -d "{\"slug\":\"$SLUG\",\"name\":\"report.csv\",
  \"size\":$(wc -c < report.csv),\"sha256\":\"$(openssl dgst -sha256 -r report.csv | cut -d' ' -f1)\"}"
```

把应答里的 `upload_url` 设成 `UPLOAD_URL` 交给它，10 分钟、只能用一次：

```sh rest:upload_by_ticket
curl --fail-with-body -sS -T report.csv "$UPLOAD_URL"
```

取文件同理：调 `app_files_list` 时带 `{"slug":"…","ticket_for_id":文件编号}`，应答里的 `download_url` 不用令牌就能取，2 分钟、默认一次。票就是凭据，不写进日志和回执。

## 五、全部地址

| 方法和地址 | 要的授权 | 做什么 |
|---|---|---|
| `GET /openapi.json` | 令牌有效就行 | 接口说明，只列这个会话能调的 |
| `GET /api/mcp-rest/openapi.json` | 同上 | 同一份 |
| `POST /api/mcp-rest/tools/<工具名>` | 那个工具 | 调一个工具 |
| `POST /api/mcp-rest/capabilities/<能力名>` | 领域接入 | 调一个领域能力；参数从 `access_info` 按 `capability` 取 |
| `GET /api/mcp-rest/results/<编号>` | 原来那个工具 | 取大结果 |
| `PUT /api/mcp-rest/apps/<台>/files/<文件名>` | `app_files_upload` | 上传，请求体是文件内容 |
| `POST /api/mcp-rest/apps/<台>/files` | `app_files_upload` | 表单上传：字段 `file`，可带 `note`、`sha256` |
| `GET /api/mcp-rest/apps/<台>/files` | `app_files_list` | 列文件，带剩余配额 |
| `GET /api/mcp-rest/apps/<台>/files/<编号>` | `app_files_list` | 下载，认 `Range` 和 `ETag` |
| `GET /api/mcp-rest/apps/<台>/data` | `app_data_list` | 读自产台收到的提交 |
| `POST /api/mcp-rest/benches/<台>/images` | `image_ingest`，按台 | 图片入库：字段 `file`、`sha256`，不超过 5 MB |
| `GET /api/mcp-rest/sop/runs/<编号>` | `sop_run_get` | 读一次流程执行；填的内容另要这次执行的读授权 |
| `GET /api/mcp-rest/sop/runs/<编号>/files` | `sop_run_get` 加读授权 | 列附件 |
| `GET /api/mcp-rest/sop/runs/<编号>/files/<附件编号>` | `sop_run_get` 加读授权 | 下载附件 |
| `PUT /api/mcp-rest/uploads/<票>` | 票本身 | 用票上传 |
| `GET /api/mcp-rest/downloads/<票>` | 票本身 | 用票下载 |

## 六、没成的时候

应答是 `{ "error": "…" }`，常带 `hint` 说下一步：

| 状态 | 意思 | 怎么办 |
|---|---|---|
| 400 | 参数不对，或者文件的 sha256 对不上；违反台的数据契约时逐条列在 `violations` | 照提示改了再发 |
| 401 | 没带令牌，或者令牌无效、过期、被吊销 | 找管理员要新的；席位请宿主重换 |
| 403 | 这个会话没有这项授权；文件类接口在 `required_tool` 里写着缺哪个工具 | 用 `access_request` 申请 |
| 404 | 工具、台、文件、结果或票不存在，也可能是过期了；地址或方法写错了时，`hint` 里写着工具怎么调 | 先用 `access_info` 或列表核对名字，地址对着第五节的表 |
| 409 | 台正在删除 | 换个台，或者问台的管理者 |
| 413 | 文件超过 100 MB、比申请票时说的大，或者台的文件数满了 | 拆小，或者请管理者清理 |
| 415 | 文件内容和扩展名对不上，或者是可执行文件；调工具时，参数不是 UTF-8，或者在网页里调没写明 `Content-Type: application/json` | 改对扩展名，内容是文本就用 `.txt`、`.csv`；参数用 UTF-8 的 JSON |
| 416 | `Range` 超出文件，多半是已经下完了 | 当成功，不用再下 |
| 429 | 太密了：每个会话每小时最多 10 条申请，手上最多 20 张没用的票 | 先把票用掉，或者等一会儿 |
| 连接被拒，或者 503 且 `error` 是 `startup_security_check_pending` | 市场正在上线，一天几次，每次不到一分钟 | 隔 10 秒再试，两分钟还不行再报给人。被拒的请求没有送到，写操作也能原样重发 |
| 发出去了，没等到应答就断了 | 多半也是上线，市场会先把手上的请求答完，但不保证 | 读操作直接重来；写操作先读回有没有写进去，再决定要不要重发 |
| 502、别的 503 | 市场或它后面的上游暂时不可用 | 过一会儿再试 |
