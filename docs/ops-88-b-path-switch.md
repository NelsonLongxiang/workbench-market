# 生产宿主运维：workbench 换镜像走 B 路（create → compare → start）与回滚

> 脱敏：公开仓口径。主机地址、端口、项目名、容器实名与配置文件路径一律用占位，不写内网地址、主机名、凭证；占位对照见下表。

| 占位 | 含义 |
| --- | --- |
| `<宿主>` | 运行容器的宿主机（本文不写地址） |
| `<workbench 容器>` `<lifecycle 容器>` `<web 容器>` | 三个业务容器 |
| `<LC 项目名>` | compose 项目名 |
| `<部署目录>` | 部署目录 |
| `<配置目录>` | 仓库外配置目录（令牌 env 文件所在） |
| `<令牌文件>` | 含 `WM_GITHUB_TOKEN=` 的 env 文件 |
| `<市场地址>` | 市场对外地址（含端口） |
| `<网络 A>` `<网络 B>` `<网络 C>` | 容器接入的三张 docker 网络 |
| `<CID>` | 当窗实际容器 ID（不写死） |
| `<数据卷>` | workbench 的数据卷 |
| `<暂存目录>` | 冷备用的副本，和冷备在同一块盘上，一直留着 |

## 适用与相邻条目

- **换镜像上线（workbench 单服务）、需要「启动前闸」的切换**：走本条 B 路。不要用 `compose up` 动 workbench——同项目 + 硬依赖 + 带标签的历史副本 + 手工创建的名字占位会把 layerfs 和回滚容器一起卷进计划；`compose stop` 也会打偏（报 0 但现役容器仍 running）。判据与只读核对见 [ops-88-compose-up-cascade.md](ops-88-compose-up-cascade.md)。
- **只改配置、加服务、不换镜像**：仍用现有 compose 入口；只把 workbench 当普通服务看时先 `--dry-run` 确认计划里只有 workbench。
- **容器内访问宿主发布端口超时**：见 [ops-88-redis-same-bridge-nat.md](ops-88-redis-same-bridge-nat.md)；B 路验收里的 `/api/health` 状态层（Redis）项依赖容器内用服务名访问，两条互为关联。

## 前置（任一项不满足就不执行首次 stop）

1. 三个 CID 从当窗实值取（`docker inspect`）；只换 workbench 时 lifecycle/web 可以不停，但回滚仍需它们的 CID。
2. 候选镜像已可见：`docker image inspect <候选镜像>` 成功。
3. 令牌文件非空且含 `WM_GITHUB_TOKEN=` 行：只查存在性与长度，不打印值。
4. 静默闸以 `docker inspect <CID> --format '{{.State.Status}}'` 的 `exited` 为准，不看 `compose stop` 的退出码。
5. 入口链工具可执行、状态目录可写。
6. 热拷贝两趟都退出 0（见「冷备」）。

## 序列（参数化，不手抄 CID）

```bash
# 只换 workbench（lifecycle/web 不动）
b-path-switch.sh preflight --candidate-image <候选镜像> --env-file <配置目录>/<令牌文件> \
  --workbench-cid <workbench CID> [--replace workbench] --state-dir <状态目录>
b-path-switch.sh switch    (同参数) [--workbench-name <workbench 容器>] \
  [--networks "<网络 A> <网络 B> <网络 C>"] [--base-url <市场地址>]
b-path-switch.sh rollback  --workbench-cid <workbench CID> [--lc-cid <CID> --web-cid <CID>] --state-dir <状态目录>
```

1. T0 落盘 → `docker stop` 目标 → 轮询 `inspect` 至 `exited` → `POST-STOP-PASS` → **补差**（见「冷备」；退出码不是 0 就把旧容器原样启动，这一批不上）。
   旧容器收到停止信号后，把正在办的请求答完（最多等 5 秒，挂着的通知流和 WebSocket 不等），把攒着的进度和计数落库，关好库再退出：一般一两秒，退出码 0，日志最后一行是「已落库、关库，用了 N 毫秒」。花到 8 秒、退出码 1，说明库没关好：不影响上线（重新打开时会补上），但要报出来。
2. 入口链 `preflight --originals <实际停的 CID>`（只停 workbench 就只传它；对未停容器传与会 die 3——这是入口链的退出码，不是 `b-path-switch.sh` 的 rc2）。
3. workbench 改名为 `<workbench 容器>-old-<UTC>`，三网 disconnect（停态保留原 CID）。
4. 派生 `docker create` 参数：从原容器 `docker inspect` 复刻 Config/HostConfig，只换镜像；旧 `WM_GITHUB_TOKEN` 剔除，新值只经 `--env-file` 交给 `docker create`（不进 argv、不进日志）。
5. `entry-chain.sh compare --original <CID> --candidate <新 CID> --candidate-image <候选镜像>`；非 0 即停，候选保持未启动。
6. `entry-chain.sh start --candidate <新 CID>`，守 T0+720；rc124 不重发。
7. 验收（下节）通过后，`--replace all` 时依次 start 回 lifecycle/web。

## 冷备：停下之前先拷一份，停下之后只补改过的

停机的时间几乎都花在冷备上：第五十次上线停 82 秒，打包 29 秒、算摘要 13 秒、逐字节比对 35 秒，换容器本身 4 秒；数据卷每天还在长。所以分三段做，停机里只剩补差这一段：第五十一次上线停 37 秒，其中补差 21.6 秒、旧容器退出 9 秒；第五十二次停 33 秒，其中补差 15 秒、旧容器退出 9 秒、换容器到就绪 9 秒；第五十三次加了「占住」，停 5 秒，其中补差 0.9 秒、旧容器退出 1 秒、换容器到就绪 3 秒；第五十四次停 4 秒，第五十五、五十六次各停 5 秒，第五十七次停 23 秒，多出的 18 秒在新容器启动里，那一版给调用记录加了索引，占在第一次启动建索引上：第五十八次没有新索引，同一段只用 1.3 秒，停 6 秒；第五十九次停 5 秒，第六十次停 6 秒，第六十一次停 5 秒，第六十二到六十五次各停 5 秒，第六十六次停 4 秒，第六十七次停 5 秒，第六十八次停 5 秒。大表加索引的那一批，停机要多留这一段。补差慢在要把几个大库整个重读一遍，它们真正变的只有几 MB，所以停机前再加一步「占住」，让新写的都留在 `-wal` 里。脚本是 `scripts/volume-copy.mjs` 和 `scripts/hold-checkpoint.mjs`，候选镜像里就有。

```bash
copy() { docker run --rm --user 0 --network none --memory 512m --memory-swap 512m -v <数据卷>:/from:ro -v <暂存目录>:/stage <候选镜像> \
  node /app/scripts/volume-copy.mjs --from /from --stage /stage "$@"; }

copy                  # 停机前：服务照常跑。第一趟拷全部（以后每批只拷上一批之后改过的）
docker exec <workbench 容器> node /app/scripts/hold-checkpoint.mjs --data /data > hold.json &   # 占住：几个大库的主文件从这时起不再变
for i in $(seq 50); do [ -s hold.json ] && break; sleep 0.2; done; cat hold.json                # 没占住也照常往下走，只是补差慢
copy                  # 第二趟：补上第一趟期间改过的，和占住时并进主文件的
# … docker stop，等到 exited …
copy --final          # 停机中：只补两趟之间改过的，再把两边整个走一遍。退出码 0 才算冷备成了
# … 换容器、启动、就绪、验收 1～3 …
# … 从第一次就绪起等满 3 分钟 …
copy --manifest       # 给停机那趟拷过的文件补上摘要，写出整份清单（不看数据卷）
(cd <暂存目录>/data && sudo sha256sum -c --quiet ../manifest.sha256)   # 把整份副本核一遍，再对着它打包、算摘要、比对，都不占停机
sudo tar -C <暂存目录>/data --checkpoint=2000 --checkpoint-action=exec='sleep 0.1' -cf wm-data-cold-<UTC>.tar .   # 每写 20 MB 歇 0.1 秒
```

- 就绪以后才做的这几步和服务抢同一块盘。最重的一份数据视图平时 1.1 秒，盘被占住时会超过 3 秒的时限：第五十三次一就绪就打包，它有一分半取不出来；第五十四次等了 3 分钟，只在刚起来和打包那 30 秒里各超时一次。所以先等 3 分钟，让刚起来的服务把数据读进内存；打包时每写 20 MB 歇一下，多花约 20 秒。
- 拷贝、核摘要、打包都要把四个多 GB 过一遍，会占掉服务留在内存里的数据的位置：第五十九次起来两分多钟时，最重的两份视图各超时一次。第六十次起每条命令给 512 MB 的内存上限，读过的页只在自己那一格里换：`docker run` 带 `--memory 512m --memory-swap 512m`，主机上直接跑的前面加 `systemd-run --user --scope -q -p MemoryMax=512M`。用时没有变长；那一批起来以后连开六轮都没有超时。同一批还改了读台库的方式，两样各起多大作用没有分开量。

- 标准输出一行 JSON：`files`、`bytes` 是整份副本有多少；`copied_files`、`copied_bytes` 是这一趟改过、要和源对着比的有多少，`written_bytes` 是其中真写了多少，`largest` 列最大的五个（路径、大小、写了多少）；`ms` 是花了多久。`files`、`bytes` 要和上一批差得不多。
- `copy --final` 退出 0 说明：源在这一趟里没有变过，副本的路径、大小、权限、属主和源一样，改过的文件每个字节都和源比过。没改过的不重拷：inode、大小、mtime、ctime 都和上一趟记的一样才算没改过，ctime 改不回去。
- 停机那趟不算摘要：生产机上算摘要比对着比还慢。`copy --manifest` 之后才有 `manifest.sha256`，停机那趟没重拷的文件也在里面，用的是拷它们时从源算出来的摘要；从冷备恢复出来的卷也用它核。补差之后副本被动过，它就不写，并点出是哪个文件。
- 暂存目录会收成 0700：副本里有主库和密钥文件。硬链接拷成几份一样的文件，扩展属性和 ACL 不带。
- 占住（`hold-checkpoint.mjs`）：给每个 16 MB 以上、正开着的库开一个只读事务，再做一次 checkpoint。之后服务照常读写，新写的都在 `-wal` 里，主文件一个字节都不动，`copy --final` 就不用重读它。输出一行 JSON，`held` 是占住了哪几个。它在 workbench 容器里跑，容器一停就跟着没了；没停成的话，十分钟后自己放开。看它有没有起作用，看 `copy --final` 的 `largest`：里面不该再有大库的主文件。
- 所以冷备里大库旁边会带着一个几 MB 的 `-wal`，停机前最后几笔写在里面。恢复时整个目录一起放回去，不要只拿主文件。
- 停机前那两趟不成（退出 1，比如盘满、名字不是 UTF-8）：服务没停，照原来的办法做冷备，或者修好再来。
- 它只在暂存目录里删东西，而且那里要么是空的、要么是它自己建的；数据卷以只读方式挂进去。
- 数据卷名写错时 docker 会建一个空卷，脚本看到源里一个文件都没有就退出 1，不会把副本清掉。

### 从冷备恢复

第五十二次上线之后，拿那一批的冷备包实际恢复过一次：在同一台机器上解到新目录，起一个不接网络的临时容器（`--network none` 和 `WM_OUTBOUND=off` 两道都要，里面是生产数据），核完就删。

| 步骤 | 用时 |
| --- | --- |
| 解包（4.3 GB） | 24 秒 |
| 对着 `manifest.sha256` 核摘要 | 12 秒 |
| `docker run` | 1.5 秒 |
| 逐个核 28 个库：打得开、完整 | 35 秒 |

市场起得来，启动自检全过，数据都在。`/api/health/ready` 回 503：隔离网络里连不上 LayerFS，它不健康时市场就不报就绪，正文里 `layerfs` 写着状态。真要恢复，先把 LayerFS 起好。

冷备包里没有、恢复时还要用的：镜像（能从提交重新构建），workbench 容器的环境配置和挂载，凭据库主密码文件，内部 CA，LayerFS 的令牌和服务，外置的知识库目录。这几样要和冷备包一起，有一份放在别的机器上。

还没有验证过的：在另一台机器上恢复，LayerFS 和 Redis 自己的恢复。

## 失败分支

| 分支 | 表现 | 处置 |
| --- | --- | --- |
| preflight 拒（`b-path-switch.sh`） | 目标容器仍 running / 令牌文件缺行或为空 / 镜像不可见 / 入口链不可执行 | 先修前置，工具不停未授权的容器；`b-path-switch.sh` 退出 2；入口链自己拒绝时退出 3（如对未停容器传 `--originals`） |
| 停机后补差不成（`copy --final` 退出 1） | 停机时间里源还在变，或副本和源对不上 | 把旧容器原样启动，这一批不上；留下那一行 JSON 再查 |
| 占不住（`hold.json` 是空的，或者 `ok` 是 `false`） | 停机后补差要多花十几秒 | 照常往下走，冷备一样对；把那一行贴出来再查 |
| compare 失败（入口链退出码） | rc1，候选未启动 | 整改候选参数或镜像；重跑或直接 rollback |
| start 超时（入口链退出码） | rc124，不重发 | 直接 rollback，别反复 start |
| 验收 1～3 不过 | rc1 | 先取证（health/日志/令牌长度），再 rollback |
| 验收 4、5 不过 | 照实报 | 不回滚：私有源和技能都写在数据卷里，退容器退不掉它们，只会多停一次机 |

## 回滚

`b-path-switch.sh rollback`：停新容器 → workbench 原名改回 → 三网 connect 回原 CID → 按 workbench、lifecycle、web 顺序 start 原 CID。**没停的容器跳过**（`--replace workbench` 时 lifecycle/web 一直 running，不要对它们再执行 start）。不删任何容器或镜像，不动其它容器。

## 验收

分两组。**1～3 说的是容器自己好不好**，任一条不过就回滚。**4、5 等 1～3 全过之后单独做**，写的是数据卷：不过就停手照实报，容器留着。第四十九次上线把技能导入放进了回滚闸，导入成功了，脚本读结果时出错，容器白退一次、多停 91 秒。

1. `/api/health` 200 且含状态层（Redis）项；
2. 容器内 `WM_GITHUB_TOKEN` 长度>0（只打印长度）；
3. `/api/health/ready` 200；
4. 私有源同步一次（取带 `source_repo` 的 app 再 sync，回读 commit/version；无此类 app 记 NOT_RUN）；
5. **本批改动的技能导入生产并读回版本号**（第十八次漏了这步，2026-12-07 补设）：
   先列本批改动的技能：`git diff --name-only <上次上线提交> <本次提交> -- skills/`（多个用逗号一起传 `--only`）；
   **逐个核对生产版本（第十九次 wm-usage 漏项补设，2026-12-09）**：清单里每个技能都要单独过一遍下面的 dry-run 并读回，全部 `same`（或按检查点读完）才算上线完成，缺一个就不算；
   边界外也要核：清单以提交区间为界，但技能内容可能在窗口外变更而生产库还没跟上（第十九次 wm-usage：#1389 在第十八次补导之后 2.5 小时合入，落在第十九次镜像里却没再导）——对每个清单技能跑 dry-run 报 `changed` 的，一律按下面流程补导，不以「不在本批 diff 里」为由跳过；
   改动面里没有技能时记 NOT_RUN 之前，仍要对上一次上线清单里的每个技能跑一遍 dry-run 确认 `same`，防止同样的窗口外漂移；
   镜像切换后跑 `SKILL_SRC_A=/app/skills SKILL_SRC_B=/app SKILL_SRC_C=/app/skills node /app/scripts/skill-import.mjs --only agents:<本批改动的技能> --target-mode production --ack-production-target --data-dir /data`；
   先 `--dry-run` 拿 state 指纹，正式导入带 `--expect-state <指纹>`（前态不符自动拒导，退出 4）；
   两种都是标准输出只有一行 JSON，按整段解析；加载应用带出来的启动日志在标准错误里，和结果分开存；成没成先看退出码（0 才是成）；
   dry-run 报 `same` 的 = 内容已在库，不导、不加版本，检查点记「已在库」而非「+1」；
   **检查点：读回版本号**——报 `changed` 的技能 `skill_versions` 最新行应比导入前 +1，且市场面 `skills_list` 的 `active_version` 与之一致；
   报 `missing` 的技能（首次导入）读回应是第 1 版，同样与 `active_version` 一致；
   读回不符就停手报，不重试不覆盖——例外：该技能做过回滚（`active_version` 被钉在旧版）时市场面不会跟到新版，是否重钉由属主裁定，导入本身已完成；


## 工具位置与验证

- 工具在运维仓 `producer/scripts/`：`b-path-switch.sh`（preflight／switch／rollback／status）、`b-path-derive-argv.py`、`entry-chain.sh`（与入口链比较器同目录）。
- 干跑：假 docker＋假入口链＋假市场端，16 项覆盖两条正常路径、preflight 拒 running（rc2）、compare 失败（rc1，候选不启动）、start 超时（rc124）、回滚（rc0）与「日志/argv 无令牌值」，原生退出 0。
- **NOT_RUN**：真实窗口未在本条目重跑（干跑不连接 Engine、不碰生产）；真实宿主上的静默闸与验收以窗口记录为准。

## 备注

- 这条把「序列」与「当窗实值」分开：CID、镜像、名字、网络全部从参数取，换一次上线只需换参数。
- 与另外两条同目录：compose 什么时候还能用、什么时候必须走 B 路、以及 B 路验收里状态层为什么必须用服务名。
