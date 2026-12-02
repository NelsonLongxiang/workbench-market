# 报告审阅看板：后端接口

属主裁定：台共享列；卡片是台×维度×事物的当前版；更正后回第一列待重看；移动独立于正式回应；新异议不自动移动。对应设计 KB 00ab0f7d66、bae51d39d0、b0f63d53c8。

## 权限与事务

四条路径均在 /api/bench-views/:bench/report-review 下（:bench 与已有路由一样支持台标识和工作台编号）。读/事件用 bench-store.report-read（read）；移动用 bench-store.report-respond（write），并同时要求 report-read；改列用台视图管理动作 bench-store.view-put（write），并同时要求 report-read。can 与接口用同一判法。未登录401，无权限403，不返回列/卡/事件；台不存在在判权后404。开关 WM_BENCH_VIEWS=off 时统一404。管理口令不能访问业务数据，沿原台路由边界。

三张新表 report_review_columns / report_review_states / report_review_events 放在每个台的独立台库，DDL 在 db.ts 的 BenchSqlKit。首次成功读板以写事务幂等建默认四列；不为看板建报告族表。原有报告、论断、回应的表、写入和接口不变。

每张卡取该台同一 dimension_id、subject 最大报告编号。移动时在同一台库写事务重查当前报告、当前显示列，再写状态和事件；没有先读后写窗口。事务带现有主库判权围栏（授权/台归属变更、到期均拒），返回前再核当前能力。列整组替换也在同一事务，事件失败整笔回滚。

## GET 基础路径

不接查询参数。200：

	{ columns: [{ id, name, position }], updated_at,
	  cards: [{ dimension_id, subject, report_id, column_id, corrected,
	    moved_at, moved_by, subject_name?, producer, producer_kind, created_at }],
	  names: { dimensions: { [id]: 标题或null }, actors: { [主体]: 名字或null } },
	  can: { move, edit_columns } }

position 从0开始。默认列 id/name：pending/待看、reviewing/审阅中、disputed/有异议、accepted/已认可。updated_at 是整组列的编辑版本（毫秒数，连续编辑即使同毫秒也递增）；卡片移动不改变列版本。

没有状态行的卡片显示第一列，corrected=false，moved_at/moved_by 为null。有状态行且其 report_id 不等于当前版时，显示第一列并 corrected=true，读不改状态/事件；moved_at/moved_by 仍是上次移动。前端用 names 和 subject_name 显示名称，不将内部键当缺失名称的替代。

## POST /moves

请求：{ dimension, subject, report_id, to_column, from_column }。编号必须为正整数，列标识沿GET提供值。

- 200：{ card: 新卡片状态 }。
- 409 stale_report：客户端 report_id 已不是当前版，带 { error, message, current }。
- 409 moved_by_other：from_column 与服务器当前显示列不同，带 { error, message, current }。
- 404：报告卡或目标列不存在。坏输入400。

同列拖放不重复写事件；更正后即使移到第一列也更新report_id并记move事件，清掉corrected。客户端冲突后先重读，不盲重试。

## PUT /columns

请求：{ expected_updated_at: GET读到的updated_at, columns: [{ id?, name }] }。整组替换，数组次序即位置；1～12列，列名trim后非空、最多12个Unicode码点、不含控制字符、不可重名；id不得重复。旧列必须带id，未给id时服务端分配新id，未出现的旧列删除。

200：{ columns, updated_at }。版本不符409：{ error: 'conflict', message, expected_updated_at: 当前版本 }，未带版本400。引用不存在旧列404；未授权403。

删列里的状态行退回新第一列，逐张记cause=column-deleted。保留原状态report_id，不把删列当成读过更正版；如有更正，corrected仍为true。只改变首列顺序时，没有状态行或corrected的卡也按新首列显示。

## GET /events

可选查询dimension、subject、limit（1～200，缺省50），坏输入400。200：{ events: [{ id, bench, dimension_id, subject, from_column, to_column, report_id, actor, at, cause }], names: { actors, dimensions } }，新的id在前。cause只有move、column-deleted；事件只追加，SQLite由触发器拒改/删/同键覆盖。没有状态移动时是空清单。

移动与列编辑推进已有 /changes 游标，供同台其它人刷新板；不新增前端轮询实现。SQLite实测；PostgreSQL DDL和查询生成使用现有方言层，尚无实际PG驱动/库验收，事件PG触发器按现有台库迁移边界处理。

## 网页

在 /use/<卡片编号>/reports，默认清单按共享审阅状态分组，组可折叠，空状态保留。可切「按事物」或「看板」；筛选和状态共用。卡片可拖到状态组，也可用「移到…」，冲突或断线后重读，不自动重发写请求。设置状态支持增删改名和调序，整组保存带读到的版本，删列先展示影响。

界面只根据 can.move / can.edit_columns 提供操作。回应统计沿用报告读接口，以最多四个在途请求在后台补齐，不延长移动或状态设置的写锁；未读到时显示未知，不当0，不纳入异议筛选。刷新或离页取消上一轮统计，旧世代结果不能覆盖当前一轮。可手动刷新重读其它人的移动与最新统计；新异议不会自动改变流程位置。移动记录使用当前状态名，已删除的状态写「已移除的状态」。

## 回归

scripts/bench-report-test.mjs 的B段覆盖首读并发、每对身份只一张当前卡、读/回应/管理分离、并发移动一胜一冲突、后半事件写入失败回滚、更正读时回首列与stale_report、同列确认、整组列校验/版本竞争/删除事件、筛选和持久重启、事件只增；既有报告套件完整跑，不改原断言口径。
