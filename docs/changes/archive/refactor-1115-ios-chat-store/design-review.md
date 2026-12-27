# refactor-1115 iOS ChatStore 独立设计审查

## Round 1

### Metadata

- reviewer: /root/ios_gate2，独立 Gate 2 reviewer
- target: unit/refactor-1115-ios-chat-store@280c4315a6a6296eb303d385fd123dcb832da07f，基线 2dba889a3acbf04588cbb18d0be2c7c09cb7cf04
- review_mode: full
- mode_reason: 首轮，完整核对 motivation.md、design.md、M1-chat-ownership/.gitkeep 与产品组装、源码和验证入口。相对基线只有这三个文件。
- started_at: 2026-12-23T10:31:31+09:00
- completed_at: 2026-12-23T10:34:03+09:00
- duration: 152s

### Verdict

**Approved** · 0 CRITICAL / 0 WARNING。结论仅适用于设计。实施仍需 #882 合入和主线程通知。本轮未启动服务、构建 App、运行测试或验收视觉效果。

### Coverage 与证据

下列 Swift 路径以 src/IM/ios 为根，Store 行号指 NanoIM/Features/Chat/ChatStore.swift。

| 核对面 | 基线证据与独立判断 |
|---|---|
| R1 账号、首帧、生命周期 | NanoIM/App/NanoIMApp.swift:291–313 按 origin 与 userID 复用或替换 Store，965–991 由前台任务驱动连接、离开时刷草稿并 stop。ChatStorageController.swift:55–58、134、253 管绑定与分区。Store:263–291、490–576、837–904、1619–1675 区分读资格、完整快照推进、停流与销毁。设计保留单一装配点、原仓库与 Session，后台继续上传和已入队发送，切账号则失效并清投影。 |
| R2 阅读和可观察状态 | ConversationView.swift:206、295–325、490，ThreadView.swift:171、414、1241–1281 分别消费行身份、定位、首帧及确认序号。Store:986–1092、1883–2054、2639–2651 约束内存与磁盘接纳、定位分支、补页和清理。领域持有稳定对象，视图保留滚动意图，显式观察确认、预览和期限变化，适合保持阅读位置并隔离输入更新。 |
| R2 连接、事件和已读 | Store:1468–1584、2187–2258、2367–2419、2471–2500、2594–2627、2692–2783。单 UserStream、先处理特殊帧、清理重取写资格、日志去重、流式合批、未读修正和送达重试均有承接方。连接与业务错误分开，列表写入归会话域，回执域负责在飞修正，可避免多份详情状态互相覆盖。 |
| R3 发送、恢复、交互 | ConversationView.swift:1230、1392 与 ThreadView.swift:1371 走同步入队。Store:787–831、2987–3059、3335–3380、3524–3594、3748–3796、3900–3947、4089–4139 的关键顺序是立即释放已发送输入、后台冻结、落盘后 POST、同键收敛和重启只查询。设计区分每个 scope 的发送顺序与共享草稿写入顺序，Composer 管唯一写入链，Outbox 管队列与行身份，沿用 InteractionDraftCoordinator 和原有事务，避免恢复另建队列。 |
| R4 权限、撤销、局部失效 | Store:1020–1053、2249–2258、2517–2593、4204–4284。成员事件触发复查，临时错误保留重试，拒绝访问先遮蔽再清理；话题根失效与撤销整会话分开。设计保留只读历史、强撤权意图、清理阻断和旧结果隔离。 |
| 架构与约束 | design.md:31–91 中 Store 管跨域动作、路由和读取资格，各域随写权持有任务、取消点和投影，复用 ChatRepository、ChatAPI、TimelineMerge 与现有缓存和读写代次。禁止注入完整 Store、复制投影、堆扩展及批量转发。以职责检查和实际物理行数双重验收，原文件及新增手写生产文件目标各 ≤800 行，新测试各 <400 行，不削减注释、断言或新增门禁。 |
| delta 与迁移 | docs/specs/im/ios-client.md:43–102、103–179、194–228、230–277 及 conversations-messages.md、auth-tenancy.md 仍约束原生行为。替换领域对象名或保留少量既有绑定都能按同一外部结果验收。no spec delta 合理，无一次性迁移。旧版数据接续用隔离容器覆盖安装验证。五端仅 iOS 需 native-sync，无模型可见语义或运行时接入变化。 |
| M1 与测试收集 | 单一 M1 对应占位目录，窗口读取、连接权限、输入持久化、发送恢复四组串行提交，避免并行改写同一清理链。NanoIM.xcodeproj/project.pbxproj:19、29、292、317、356、372 与 NanoIMJourney.xcscheme 显示三组同步目录和两个测试目标。Tests/ChatExecutionCleanupTests.swift:14、76 和 ChatConnectionContinuityTests.swift:109、319 的方法属于 ChatLocalFirstTests，设计按实际 XCTest 类选取正确。 |
| 静态与构建保障 | 源码复核原有 14 处 client.get/send，scripts/contract-inventory/native.ts:94 起按接收者及路径解析，迁移前后对照 sourceFindings 有必要。scripts/check_platform_parity.py:324、349 只是自测样例。对照 ios/scripts/build.sh、ci-test.sh 与 .github/workflows/ci.yml:316–398，保留带 contract-server 全量测试和单独 Release archive。CI journey 仅跑团队搜索创建和偏好，不能代替 J1–J4。 |

### 专项设计判断

- frontend-experience-review：保留既有 SwiftUI 操作和内容关系，无待选择的布局或交互，免 HTML 原型合理。J2 阅读位置、回底及 J3 失败气泡与重试安排同条件前后录屏，能检查动态位移、重复行和后续输入。实施期仍须在原生画面独立判断，保留旧夹具失败与跳过记录。
- product-journey-review：核过 UITests/LocalFirstLaunchUITests.swift:199–291、NativeChatFixture.swift:21–31、ChatConnectionRecoveryUITests.swift:15–20、77–82 与 ThreadCacheJourneyUITests.swift:40–43、94。J1–J4 区分实际 App 与独立 IM、合成传输缓存、时序单测。使用专用 UDID、同源重启、独立结果包与服务端核对，原生证据缺失不予结案。全量和 archive 可复用同树 CI，磁盘约束不取消专项验证，禁用 Mini 和生产。录屏、凭据隔离及资源回收均有安排。

### 历史问题闭环

首轮，无历史问题或 Author Resolution。

### Issues

无。

### Recommendations

- R1-R1：在 J3 记录中区分服务未接收请求与已提交后丢回包。停监听本身只能证明客户端未取得确认。结合服务端同键记录及 Tests/ChatStateTests.swift:483 的丢回包断言分别说明实测范围。
- R1-R2：迁移 design.md:64 的补页逻辑时保留 Store:2003–2009 在桥接后独立判断 replaceWindow 的顺序，不把无锚点写成新增必要条件。可将 Tests/ChatStateTests.swift:1050 附近的 testUnanchoredGapReplacesSQLiteWindowAndPreservesOlderNeedsNetwork 与 :1101 的桥接上限用例一起前置到首组窄测。

### Author Resolutions

- R1-R1 — accepted。J3 证据分列“停监听、未获确认”和“服务已提交、回包丢失”。核对同一发送键的服务端记录，并以 ChatStateTests/testLostSendResponseRequiresExplicitRetryWithSameKeyAndNoDuplicateHistory 锁定受控故障下的重试与去重。未证明服务端提交的现场不得称为已提交丢回包。依据为 ChatStore.swift:3589–3592、3917–3926。
- R1-R2 — accepted。M1 第一组同时跑 ChatStateTests/testUnanchoredGapReplacesSQLiteWindowAndPreservesOlderNeedsNetwork 和 testAnchoredReadingPositionBridgesUpToMaxPageCapWithoutUnboundedWaterfall。原 1982–2009 行先按锚点补页，再依最新页、非空、无交集和存在更早游标判断替换。保持该顺序，不能额外要求无锚点。
- 两项均为现有行为与证据解释。受审 motivation.md、design.md 和骨架相对 280c4315a 无变更，保留本轮结论。
