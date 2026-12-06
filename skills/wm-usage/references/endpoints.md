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
| 技能（市场里的分类） | /market?k=技能 |
| 单个技能 | /market/skill/<标识> |
| 表单提交 | POST /api/apps/<slug>/data |
| 文件上传 | POST /api/apps/<slug>/files (multipart: file+note) |
| 文件列表 | GET /api/apps/<slug>/files |
| 文件下载 | GET /api/apps/<slug>/files/<id> |
| 数据列表 | GET /api/apps/<slug>/data |
