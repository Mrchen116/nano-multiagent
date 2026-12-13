# iOS M2 实施

- [x] 严格解析邀请 origin/code；跨服确认前不发请求、不清理当前分区，确认后先匿名预检。
- [x] 认证页邀请有效/失效、公开申请、仅限邀请四态；服务地址接受邀请链接。
- [x] pending 在前台立即读取并每 5 秒刷新；rejected 同源有效邀请恢复；suspended 仅退出。
- [x] 聊天列表管理员待审批入口；sheet 批准/拒绝、行内错误、游标加载更多与成员管理入口。
- [x] 原生构建与窄测试、真实 HTTP admission 回归（34 tests / 0 failures）。
- [ ] 最终独立 G3 原生画面/连续操作观察。

## 测试策略

扩展已有 AppLocalBootstrapTests、AuthPhase1Tests、SessionTests，保护跨服取消保留分区、状态变更准入、匿名预检、分页请求编码及真实拒绝后兑现邀请。新增 TeamInviteTests 保护邀请码/完整 URL 的解析与原生 origin 安全边界；此边界不同于已有 origin-only 配对验证，因此独立命名文件。所有用例均在原生公开 Session/客户端或 AppModel seam 观察，不新造测试 API。
