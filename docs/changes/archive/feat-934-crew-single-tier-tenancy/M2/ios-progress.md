# iOS M2 进度

基线 `c24842db7`。只修改 iOS 源码、测试和本块记录；生成契约由 root 统一处理。

## 红测

`AppLocalBootstrapTests/testTeamInviteRequiresCrossServerConfirmationAndCancelPreservesTheCurrentPartition` 在旧 handler 下真实失败：邀请 URL 被忽略，待确认目标与邀请码均为 nil。证据 `/tmp/feat934-ios-m2-evidence/red.log` 与 `red.xcresult`。

## 已实施

- TeamInvite 复用 ServerOrigin 的 HTTPS/受控私网规则，拒绝 userinfo、错误路径、空或重复 invite、片段与不安全 scheme；只投影 origin/code，不转带其他查询字段。
- 未登录的服务地址和邀请输入可解析完整链接；已登录用户可通过系统交付的链接或设置内“加入其他团队”入口发起，跨服先确认，匿名预检成功才清理旧分区并切换注册。
- 认证页按四态显示；不为失效邀请显示注册表单。pending 页面只在前台轮询；rejected 提供同源邀请恢复；suspended 不提供恢复入口。
- 管理员入口来自最新 AuthUser.team，而非 ChatStore 的首次用户快照；WS 申请事件刷新账号与 sheet。sheet 使用 status=pending 游标分页，单行批准/拒绝，失败原位可重试。

## 验证与资源

原生测试已通过，专用模拟器 `DF35853D-07A6-4D38-A87B-29ED566DE68F`、构建 `/tmp/feat934-ios-m1-build`、证据 `/tmp/feat934-ios-m2-evidence/`。本轮经 root 确认可用此模拟器，没有操作 GUI 或停止现有 G3 Desktop 现场。

连续 UI 交互和最终界面观察仍由最终独立 G3 承接，不把编译/HTTP 用例等同于完整体验通过。


## 最终实施块验证

- Xcode 构建及四组窄测试 **34 tests / 0 failures**：AppLocalBootstrapTests 9、AuthPhase1Tests 9、SessionTests 14、TeamInviteTests 2。
- 真实隔离 IM 经生产 URLSession 验证：注册即 pending、管理员 approve、拒绝后有效邀请恢复 active、suspended 兑现返回 409 且不恢复、一次性邀请用尽后匿名 preview 返回 false。
- 第一轮测试仍暴露外层 pair-only handler guard 漏放 register 链接，已修复；suspended 拒绝码原测试误写为 403，核实服务契约实际 409 后纠正。没有用跳过或宽泛成功断言掩盖失败。
- `native-http-projections.ts`、`check-http-transports.py` 与 `git diff --check` 通过。
- 原始日志：`/tmp/feat934-ios-m2-evidence/test-r2.log`、`tests-r2.xcresult`；首轮日志和红测均保留于同目录。
- 不新增针对任意自托管域名的 Associated Domains entitlement；收到系统交付的 `/register?invite=` URL 时原生处理，无法被系统交付的链接仍可经认证页连接设置或已登录设置中的“加入其他团队”粘贴，这是设计声明的保底路径。
- GUI 未操作；最终 G3 仍需亲自观察注册四态、跨服取消、pending 前台轮询自动进入和审批 sheet。测试通过不能替代这部分证据。
- 本轮 contract-server 已随测试成功退出并清理自有随机端口/数据库；专用模拟器与 DerivedData 继续交由 root 复用，最终原生验收和依赖现场的 reviewer 完成后回收。
