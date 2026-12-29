# 常用端点（用户面）

| 动作 | 端点 |
|---|---|
| 首页（全景） | / |
| 工作台市场 | /market |
| 使用台 | /use/<id> |
| 统一门户 | /go/<id>/ |
| 驾驶舱 | /cockpit |
| 我的团队与席位（本人） | GET /api/teams/mine（本人被标记为个人助理的生效席位带 `assistant: true`） |
| 标记/取消个人助理席位 | POST /api/teams/assistant（和分配席位同一权限；只对已认领团队里已分配的席位；`WM_ASSISTANT_SEAT_MARK=off` 时 404） |
| 事项目标验收（只读） | GET /api/work-items/<id>/verify（看不到事项时 404，未登录 401；编号格式不对 400、跨源 403、身份源不可用 502） |
| 事项验收元审计（M7，只读） | GET /api/work-items/verify-audit（未登录 401；非管理层 403；管理层或管理口令可读。自动采纳策略开着时审计三类不变量：自动 done 有当前绑定且核过的 PASS、自动打回只认 FAIL 且同事项 ≤3、P0/P1 无自动事实；只读不修） |
| 技能（市场里的分类） | /market?k=技能 |
| 单个技能 | /market/skill/<标识> |
| 表单提交 | POST /api/apps/<slug>/data |
| 文件上传 | POST /api/apps/<slug>/files (multipart: file+note) |
| 文件列表 | GET /api/apps/<slug>/files |
| 文件下载 | GET /api/apps/<slug>/files/<id> |
| 数据列表 | GET /api/apps/<slug>/data |
| 知识树页面 | /knowledge-tree |
| 知识树总账与结构（需登录） | GET /api/knowledge-tree/{state,tree,rings,meta,preview}（未登录 401，跨站 403，经统一判定判权） |
| 知识树共养写入、撤回与 5 分钟内自助恢复（成员/管理员） | POST /api/knowledge-tree/{branches,knowledge}、POST /api/knowledge-tree/{domains,knowledge}/<id>/{withdraw,restore}（普通成员 5 分钟内可恢复本人刚撤回的记录） |
| 知识树元领域维护与超期恢复（管理员） | PUT /api/knowledge-tree/meta、POST /api/knowledge-tree/{domains,knowledge}/<id>/restore（管理员不限时恢复任意撤回记录） |
| 知识树只读 MCP 工具（免申请，登记会话持有效令牌即可用） | `/mcp` 与 `/api/mcp-rest/tools/{knowledge_tree_search,knowledge_tree_get}`（`category: read`、`exempt: true`，仅返回生效记录与显示名，单次 ≤ 64 KB） |
