# .88 排障：`compose up workbench` 为何连带回滚容器与 layerfs

> 脱敏：用占位符代替主机地址与容器实名（`<LC 项目名>`、`<workbench 容器>`、`<layerfs 容器>`、`<回滚容器>`）。

## 现象

在部署目录执行 `node tools/workbench-compose.cjs up -d workbench`（或等价的 `docker compose ... up -d workbench`）时，计划里出现：

- `<回滚容器 A>` Stopped → Removing → Removed
- `<回滚容器 B>` Recreate → Recreated
- `<layerfs 容器>` Stopping → Stopped → Removing → Removed
- `<layerfs 回滚容器>` Starting → Started，随后 Error；最后 `dependency failed to start: … exited (137)`，退出码非 0。

也就是说：只想动 workbench，却把 layerfs 和两个历史回滚容器一起卷进了计划。

## 判据（三个条件同时成立才会出现）

1. **同一 compose 项目**：入口固定传两份文件——基础 `docker-compose.yml`（自带 `name: <LC 项目名>`，含 lcos、webui）与 workbench 叠加 `docker-compose.workbench.yml`（含 workbench、layerfs）。两份合起来是**一个项目、四个服务**；`up workbench` 仍在该项目内做协调。
2. **workbench 硬依赖 layerfs**：叠加文件里 `workbench.depends_on.layerfs.condition: service_healthy`（默认 `required: true`）。所以即使只点名 workbench，layerfs 也在协调范围内。
3. **历史回滚容器仍带着 compose 标签**：容器改名**不会**改标签，旧的 workbench/layerfs 副本仍带 `com.docker.compose.project=<LC 项目名>`、`com.docker.compose.service=workbench|layerfs` 与旧的 `com.docker.compose.config-hash`。同时**现役 workbench 容器是手工创建的**（没有 `config-hash` 标签，但名字正好是 compose 期望的名字）。compose 因此把带标签的回滚副本当成该服务的受管实例：对回滚副本做 stop/remove/recreate；对 layerfs 则出现「名字匹配的现役容器被删、带标签的回滚副本被启动」，回滚副本起来即失败（137），报 `dependency failed`。

补充证据：加 `--no-deps` 时不再碰 layerfs，但仍会 Removed/Recreated 两个 workbench 回滚副本，并新建一个带 ID 前缀的 workbench 容器（名字与现役容器冲突，端口也会冲突）。

## 定位步骤（只读）

1. 确认项目与服务表：
   ```bash
   cd <部署目录>
   docker compose --project-directory . --env-file .env \
     --env-file ~/.config/yuanguang-lifecycle-os/workbench-github.env \
     --env-file ~/.config/yuanguang-lifecycle-os/workbench-ai-gateway.env \
     -f docker-compose.yml -f docker-compose.workbench.yml config --services
   # 期望看到 lcos webui workbench layerfs 四个
   ```
2. 看依赖：`grep -n -A2 "depends_on" docker-compose.workbench.yml`，确认 `workbench → layerfs: service_healthy`。
3. 看三个容器的标签：`docker inspect <容器> --format '{{index .Config.Labels "com.docker.compose.project"}}/{{index .Config.Labels "com.docker.compose.service"}}/{{index .Config.Labels "com.docker.compose.config-hash"}}'`，重点确认回滚副本带 service 标签、现役 workbench 不带 config-hash。
4. **只读**看计划（不会真执行）：
   ```bash
   docker compose --project-directory . --env-file .env \
     --env-file ~/.config/yuanguang-lifecycle-os/workbench-github.env \
     --env-file ~/.config/yuanguang-lifecycle-os/workbench-ai-gateway.env \
     -f docker-compose.yml -f docker-compose.workbench.yml \
     --dry-run up -d workbench
   ```
   计划里出现回滚容器或 layerfs，即命中本条。

## 正解

- **不要用 `compose up` 动 workbench**：只要回滚副本还在且仍带 compose 标签、现役容器又是手工创建的名字占位，`up` 就无法限定在 workbench 一个服务上。
- 需要重建 workbench 时走**手工序列**：从旧容器 `docker inspect` 生成参数 → 改新名字 `docker create`（环境变量按需要注入，令牌从仓库外的 env 文件取，只注入不打印）→ 与旧容器 `compare` → 停旧、改回原名、联网、`start`。回滚路径同上述反序。
- 如果坚持用 compose：先经授权把两个已退出的历史回滚容器处理掉（它们仍是回滚点，删不删由属主定），再用 `up -d --no-deps workbench`；否则至少先 `--dry-run` 确认计划里只有 workbench。

## 验证

1. `--dry-run up -d workbench` 的计划只出现 workbench（无回滚容器、无 layerfs）；
2. 真执行后：`docker inspect` 看目标容器状态 running，`/api/health` 200；
3. 旧容器与回滚容器保持原状（未被删除或重建）。

## 备注

- 本条的根因不是 `depends_on` 一处，而是「同项目 + 硬依赖 + 带标签的历史副本 + 手工创建的名字占位」四者叠加；缺一个都不一定会连带。
- `--no-deps` 只能挡掉 layerfs，挡不住对回滚副本的 Recreate，也不能解决名字冲突，不能当作「安全的小改」。


## 补充：为什么 `compose stop workbench` 报成功但容器还在跑

同一个「标签与名字错配」也会让 `stop` 打偏：`--dry-run stop workbench` 的计划是**停两个带 `service=workbench` 标签的历史回滚副本**，不是现役的 `<workbench 容器>`（它手工创建、没有 `config-hash`，名字又被自己占着）。所以 stop 返回 0、计划里也确实「停了容器」，现役 workbench 却仍在 running——报成功不等于停到了目标。

复核方法（只读）：

```bash
docker compose --project-directory . --env-file .env \
  --env-file ~/.config/yuanguang-lifecycle-os/workbench-github.env \
  --env-file ~/.config/yuanguang-lifecycle-os/workbench-ai-gateway.env \
  -f docker-compose.yml -f docker-compose.workbench.yml \
  --dry-run stop workbench
```

计划里出现回滚副本而不是现役容器，即命中；此时「停了没有」只能以 `docker inspect <workbench 容器>` 的状态为准。
