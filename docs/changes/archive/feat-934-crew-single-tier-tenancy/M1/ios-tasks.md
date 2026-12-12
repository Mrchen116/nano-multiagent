# iOS M1 实施块

- [x] 单一成员准入与 team_role/team 共享投影，移除个人空间准入与独立 join 调用。
- [x] 原生首次初始化支持团队名称；邀请始终传入注册、邮箱验证码与 OAuth。
- [x] 基础 pending/rejected/suspended 状态页；单人团队精简不遮蔽公开申请/留存 pending。
- [x] 团队名称/公开申请设置和团队术语，更新相关 DTO、fixture 与测试。
- [x] 共享合同生成后的 Xcode 编译与窄原生测试。
- [x] 真实画面与连续操作由后续 M1/M2 现场及独立 G3 验收承接。

## 测试策略

扩展既有 `SessionTests`、`AuthPhase1Tests`、`AppLocalBootstrapTests`，分别保护成员状态准入、程序认证序列化、配对跨服与本地分区隔离；不保留“个人空间始终启用”退役行为。原生 HTTP fixture 改用真实首次初始化，并通过公开注册得到 pending，审批后再用受保护媒体。`native-http-projections.ts` 同步新字段，避免旧 fixture 掩盖契约漂移。

M2 的 5 秒轮询、聊天内审批 sheet、拒绝后兑现邀请和粘贴/深链邀请不在本实施块内，后续继续实现并一起验收。
