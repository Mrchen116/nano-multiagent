# iOS M1 进度

基于 `af9e16b9b`，仅修改 iOS 源码、测试和本块记录；共享生成文件由主 Agent 统一生成。

已完成代码：`AuthUser.accountEnabled` 只接受 active；团队管理依赖 `team_role`，新增 `team` 投影及五条件单人精简；认证页读取服务端团队名、首次建团队带 `team_name`，邀请码在注册/邮箱/OAuth一致保留。基础状态页明确区分待审批、拒绝和停用，停用仅允许退出。团队成员页增加团队名称/公开申请设置；不再调用独立 join。

已完成静态验证：Swift parser 检查改动文件、`check-http-transports.py`、`git diff --check`。

环境：`DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`，Xcode 26.4.1（17E202），iOS 26.4 可用；现有 iPhone 17 Pro 处于 Shutdown，不直接借用个人模拟器。等待共享合同生成后创建本轮专用模拟器并以独立构建根执行窄测试。

## 原生验证结果

- `npm --prefix src/IM/frontend run build:ios-ui` 通过；`native-http-projections.ts` 通过。
- Xcode 首轮发现 RootTabs 自定义初始化器未同步新 `soloMode` 参数，补齐后第二轮通过。
- 在专用 iPhone 17 Pro 模拟器 `DF35853D-07A6-4D38-A87B-29ED566DE68F`（iOS 26.4）经隔离 `contract-server.ts` 执行 `SessionTests` 14、`AuthPhase1Tests` 8、`AppLocalBootstrapTests` 7，共 **29 tests / 0 failures**。
- 测试通过真实程序会话请求验证注册即 pending、管理员批准、上传/下载以及停用后旧会话失效；另验证原生 setup 带团队名、OAuth pending 不启用产品、团队精简与配对跨服/本地分区恢复。
- 原始证据：`/tmp/feat934-ios-m1-evidence/test-r2.log`、`/tmp/feat934-ios-m1-evidence/tests-r2.xcresult`。首次编译失败保留于同目录 `test.log`/`tests.xcresult`。
- 构建目录：`/tmp/feat934-ios-m1-build`。专用模拟器与构建目录交给 root 作为本 unit 后续 M2/G3 原生验证资源，回收触发为最终原生验证和依赖现场的 reviewer 完成；不占用原有个人模拟器。contract-server 已随 XCTest 命令正常退出并执行自有服务/数据清理。

当前没有真实 iOS 画面/连续操作证据，不能宣称 frontend-experience-review 或完整产品旅程通过；这些观察仍由后续现场承接。未修改生产数据。
