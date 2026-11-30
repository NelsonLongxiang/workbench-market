# #1087 旧 app-data 草稿离线批次维护

这是原 issue 第 3 条的一次性存量工具；防新增已经在 #1175 合入。工具没有 HTTP/MCP/A2A 入口，不增加在线自动到期任务。

## 范围与跳过

只处理 app-data 草稿：日志中恰有一条建立事实，其余全为 workbench-events 来源的 undispatched 备注；所指事件仍为 app-data，dispatch 必须为实际数值 0（未知类型跳过），没有投递、附件、安排请求、提问、产物或进展。
untrusted、人工或被拒的事实、派发事件、无可核来源以及其它活动迹象均跳过；演练输出 matched、最多 20 个系统事项 id 和 skipped_by_reason，不输出标题、提交人或业务正文。
已收口或已撤回的事项有新的维护历史，不会被后来的“初次存量清理”再次命中。扩大到 untrusted 或其它类别不在本工具范围内。

## 原生产授权与维护窗口

以下是操作说明，不表示开发者已获得生产执行权。必须先沿原生产授权链确认已部署防新增和本工具对应账本版本，停止全部写者，做冷备并记录备份哈希。工具不能证明授权或写者已停；数据库事务也不能代替维护窗口。不要对运行中的库执行 close/undo。
工具只打开 --db 明确给定的绝对路径，文件须已存在；不会引用全局 db.ts、自动迁移库、默认选生产库、联系 11088 或发出工作台通知。生产部署、件数和实况未读回前仍为 UNKNOWN。

```sh
node scripts/work-item-app-data-closure.mjs dry-run --db <冷备库绝对路径>
node scripts/work-item-app-data-closure.mjs close --db <停写的目标库绝对路径> --batch <唯一批次号>
node scripts/work-item-app-data-closure.mjs show --db <目标库绝对路径> --batch <同一批次号>
node scripts/work-item-app-data-closure.mjs undo --db <停写的目标库绝对路径> --batch <同一批次号>
```

dry-run/show 用 SQLite readOnly 打开，只读查询，不创建表；schema 不足时报错，不猜零件数。close/undo 要求新版本只增账本保护已就绪。执行后按批查回，并在原操作链读回事项列表；恢复写者前核对预期命中数和跳过原因。

## 事实、批次与冲突

close 追加 batch-close 系统事实，从 draft 迁到 dropped，原因固定“只通知事件，按 #1087 收口”；不伪造人员上报或放弃回执，不删除原件或修改来源。undo 只追加 batch-undo，回 draft。普通 apply(Fact) 仍拒绝这两种维护输入。
事项日志和批次回执都有库层只增不改/不删除/不替换保护；改状态仍须对应最新日志的 to_state。同批 close、undo 重跑不多写，空批次也固定最初集合，撤销后的同号不能再 close。
撤销前先核整批：每件必须仍为 dropped、最后日志恰为本次 batch-close，整行索引、来源事件、来源日志序号与附件/请求/投递计数指纹未变化。任何一件有新事实或元数据变化，整批拒绝，不尝试“尽量恢复”部分成员。
事后需要再次维护已有历史的对象时，先在原授权链给出具体范围差异；本工具不会隐式复活或反复收口它们。

## 开发验证

合成库测试入口为 node scripts/work-item-app-data-closure-test.mjs，包含正常选集、只读 DB/WAL/SHM 字节不变、内容不外露、普通事实拒绝维护、空批幂等、整批撤销冲突和账本守卫；已登记到 CI 与秒级快基线。生产执行不属于这份测试。
