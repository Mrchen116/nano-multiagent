# Delta: IM Specification

> Target: `docs/specs/im/spec.md`
> Change Unit: `feat-854`

## MODIFIED Canonical Areas

归并 `feat-854` 时，更新 `docs/specs/im/spec.md` 中 `Canonical Areas` 表的对应两行（其他 area 保持不变）：

| Area | Covers | Requirements |
|---|---|---|
| [Auth and Tenancy](auth-tenancy.md) | Crewden 官网（含多端客户端智能下载入口）与能力驱动认证入口、持久 JWT 会话、Google/GitHub 登录与安全关联、邮箱密码注册验证与找回、注册策略与邀请码、公司准入与停用、认证限流、成员可见性、资源管理归属、Agent 与 PA 多档协作权限统一矩阵、真人自定义图片头像管理与受保护读取、账号安全设置与系统策略预设 | 22 |
| [iOS Client](ios-client.md) | 原生业务与权限、第三方登录与邮箱验证/找回及账号安全同步、通用交互与私人状态、本地聊天首绘与离线阅读、按账号和服务隔离（含真人受保护头像仅内存缓存）、未确认发送迁移、持久发送恢复与退出隔离、媒体与提醒、安装维护、聊天阅读连续性与 Agent 停用、首次交办与助手团队公开/项目级/私有权限设置、Global/PA 后台执行引擎与模型设置同步、设备详情在线管理后台执行引擎与工具审批模型、原生个人资料头像选图裁剪与移除、引用定位、话题未读区分与定位、原生 Work 与助手管理、全局 Agent 事件源管理与聊天提案降级卡 | 24 |
