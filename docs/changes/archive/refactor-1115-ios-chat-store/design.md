# refactor-1115: iOS 原生聊天状态与操作职责 — 技术方案

> 对齐 [motivation.md](motivation.md) v1，基线 develop@2dba889a3。仅 Gate 2，实施另待主线程通知。

## Changelog

## 现状分析

### 涉及范围

路径相对 src/IM/ios/NanoIM。App/NanoIMApp.swift:297 装配账号级 ChatStore，RootTabs 在 965 行按 scenePhase 和 connectionRevision 驱动 run，离开前台时 flushDrafts、stop。Features/Chat/ChatStorageController.swift:55 把分区与首帧 seed 交给这个实例。ConversationView.swift:206、490、1230 分别消费乐观尾部、观察行身份、同步入队。ThreadView.swift:171、414、453、1241 分别读内存首帧、消费确认、随权限或版本刷新并接上磁盘与在线窗口。

改动集中在 Features/Chat/ChatStore.swift 与同目录新增领域类型。允许对上述调用处及 ChatListView、InteractiveRuntime、ChatMessageSearch 做必要的等价成员路径替换。保留跨页面使用的 ComposeRequest、PendingThreadTarget、消息定位和绑定语义。测试在 src/IM/ios/Tests、UITests。NanoIM.xcodeproj 的三个 PBXFileSystemSynchronizedRootGroup 已分别映射到 NanoIM、NanoIMTests、NanoIMUITests，新增文件由对应目录收集。用编译日志、实际运行的测试标识和数量查漏。

### 既有约束

按 [iOS 当前契约](../../../specs/im/ios-client.md)、[会话与消息](../../../specs/im/conversations-messages.md) 和 [授权](../../../specs/im/auth-tenancy.md) 验收。原生只经现有 IMClient、Session、UserStream 访问 IM，不引入 DSH 依赖或新传输。保留本地库与降级交接、线程隔离和账号绑定。拆分后原文件与新增手写生产文件各以 ≤800 物理行为目标，单个新测试文件 <400 行。逐文件统计并复查职责，不改 CI 规则或扫描范围。

### 可复用能力

- ChatStorageController 管分区开关、清理重试和降级，ChatRepository 管 SQLite 事务、快照写上下文和持久投影。沿用 ChatAttemptPersistence、SendAttemptStore、Session 的文件锁、代次和迁移，禁止领域组件另开数据库。
- ChatPhases 的连续性判断、Client/UserStream 的握手及接收、ChatAPI 的请求编码保持原位。继续使用 TimelineMerge、ThreadReplyWindow、ChatScrollCoordinator 与 ChatScrollPolicy，原生视图持有滚动意图。
- InteractionDraftCoordinator 管卡片编辑和离开时的清理，LocalMediaImageStore 管临时图片。保持原模型、卡片序列化、幂等键及服务端消费时机。不新增模型可见内容、通知、引导或 Context 生命周期。

### 相关历史

feat-714 确立本地先读与分区，feat-874 引入乐观队列，bugfix-998 保护话题首帧，perf-1051 限制桥接页数和流式重读，bugfix-1075 与 8fd8babd5 区分握手、被替换及退避。30f8bcc21 曾分离 applyNetworkPage 修复 Release 编译器崩溃，保留临时等待提取与页面落库边界，设备 archive 必验。

LocalFirstLaunchUITests.swift:361–419、695–702 的部分旧夹具期望失败正文仍在输入框。ConversationView:1230 → ChatStore:3037–3055 现在立即清空正文，失败操作在 OptimisticSendRow。按当前契约先采集同版本基线，保留旧断言和原始结果，另用原生失败气泡旅程验证持久性与重试。若发现原有失败，列出适用场景和基线差异，不能改判通过、隐藏失败或变产品迁就夹具。

## 架构总览

现在一个类同时保存视图投影、执行异步操作并管理每个任务的有效期。拆后仍由账号级 Store 构造和销毁全部领域，组件名表达职责，可随代码惯例调整。箭头代表调用和结果返回的边界。

```text
NanoIMApp → ChatStore ← ChatStorageController
SwiftUI  → 选择、路由、账号生命周期及需要多个领域的用户操作
             ├─ 连接与事件 → 读取补正、权限复查、发送确认
             ├─ 会话权限 → 主时间线、话题窗口、引用预览、已读
             └─ 输入与附件 → 排队和发送 ← 待发恢复
                          ↘ 同一草稿和待发写入序列
各域的外部 IO → 现有 IMClient / UserStream / ChatRepository / Session
```

## 关键决策

**一个账号一组稳定对象。** Store 保持 @MainActor @Observable 和原构造注入点。各领域在 MainActor 上持有自己的任务和可变状态，只对确实被 SwiftUI 读取的状态使用 Observation。按字段观察，保留计时器、在飞集合等 @ObservationIgnored 语义。观察连接期限、预览失效、话题确认须有原来的显式唤醒。不得把草稿输入变成整个时间线的依赖。

**随写入权一起迁移。** 对于单域操作，消费方直接读稳定子对象或调用其方法。Store 留下跨域动作与必要的视图绑定，避免复制投影或批量生成同名包装方法。原来由视图直接写入的 selectedID、messageLocation、pendingThreadTarget、openThreadRoot 仍归 Store，选中变化同步撤掉等待、取消旧话题刷新、leave/resume 卡片。对需从不同入口更新的状态统一走所属域的写方法。保留现有测试注入缝，禁止用大量 internal 可写属性替代 private 或把 Store 作为万能参数注入各域。

**异步结果按原条件接纳。** 直接注入已有 client 和必要的窄依赖。跨域通过有业务含义的操作或值返回，跨域异步任务在真正写入方复核资格。长寿命任务弱捕获所属对象，显式 stop/reset 取消与释放，保留需要等待前任结束的顺序。不新建事件总线、第二份缓存真相或全局串行队列。

## 接口与数据流

### 账号、读取及清理

- Store 统一持有当前分区引用和读取代次。保留 readRequest / isCurrent 的操作边界（原 242–291）。读前冻结 epoch、projectionRevision、discardReadRevision、repository 身份和 writeContext，取得上下文时再校验。正常读在跨 await 返回和发布前校验取消、身份与上下文。权威快照自身会推进上下文，按 applySnapshot 原有的 owner、仓库、丢弃和清理版本检查接纳新一代，不能拿旧上下文拒绝自己的提交。按 ChatReadScope 与 sequence 判定错误与恢复提示先后。
- stop 失效连接 epoch，撤销监听、补正、计时和派生刷新，按原仓库交接未刷游标，串接 stream.stop。后台不撤销在飞上传、已入队发送和草稿刷写。resetProjection 额外轮换 sendEpoch、interactionEpoch 和投影代次，分别清掉各域任务、私有状态、身份映射、缓存与通知。切换分区由 controller 负责关闭、清理、重新绑定，普通重连不得模拟退出。
- ChatConversationSync 独占列表、详情、已删除身份归一化及偏好操作归属。bind → applySeed 首先展示本地列表，保留正在编辑的草稿。ready 下完整 sync 经 repository.applySnapshot 后投影，普通列表不作同等撤权判定。保留 degraded 的 reconcileNetwork 分支及列表外访客详情复查。偏好与全部已读重试只消费自身失败，保留 listError 替换时撤销旧重试的语义。
- ChatAccessRecovery 拥有 checkingAccess、revokedChats 和有界恢复。成员事件先遮蔽再查详情，成功重新投影，暂时失败保留重试，凭据失效走原账号终态。详情拒绝时 Store 协调先隐藏、使旧读失效，再清会话的草稿、卡片账本、队列、媒体、窗口和预览，按 revokeAccess 意图落库或降级交接。只读或解散保留阅读，按 discardPending 清发送和草稿。清理落盘失败保持阻断，重试先落实清理再允许 seed。话题根缺失只撤对应窗口，引用丢失复核详情；按路由和错误码分类，不能用全局 404 处理。

### 阅读、话题及回执

- ChatTimelineReader 拥有 timelines、before、olderNeedsNetwork、读点、discarded 和单调 executionCleanupRevision。loadChat 先读本地，同版本下按 TimelineMerge 合并。无锚点且最新非空页与旧窗口无交集、有更早游标时替换窗口，按需上翻；有锚点最多再补 5 页。跨清理版本先持久化清理边界、终止旧页并补正；仅仍有效的读点触发恢复。agent_wait 不入库，只在当前选择的最新读显示。定位分别返回 live、独立 history 上下文或 thread 根，切换目标拒绝旧回包。稀疏确认和凭据卡片更新复用页面接纳，不能冒充一次完整历史加载。
- ChatThreadCache 管 16 个内存窗口、权限代次、根与回复过滤。ThreadView 保留显示中的分页窗口，进入时同步读内存，随后读磁盘和在线页；只有合格最新窗口保存最多 15 条，短 fromCursor 刷新和历史页不覆盖。落库后复核权限与清理版本再填内存，删除、撤权、换库同步失效。ChatMessagePreviewCache 按会话和消息去重，每批 20、有效期 60 秒，复核 viewer 与 epoch，保留失效通知。
- ChatReadReceipts 管在飞话题已读修正、服务端边界、送达批次及失败重试。请求开始登记 sequence，conversation.read 回写对应未完成读的剩余数，主时间线和话题摘要都按修正发布。全部已读取服务端主线与话题尾部，过滤 relay，每批最多并发 4 个话题，只有确认后更新边界。送达批次最多 100 个，失败可独立续试。共享详情写入不覆盖刚复查的访问结果。

### 连接、流与提醒

ChatConnectionCoordinator 只编排同一个 UserStream。run 等前次 stop，重试降级存储，载入 seed 和待发，校验账号，取 /sync 并应用快照，设置 notificationFloor。前台内容补正与 socket 接入互不阻塞，握手完成才上线。保留 Retry-After、指数退避、stream_replaced 前台至少 30 秒、后台暂停以及终态登出。连接状态、内容阶段、各读取错误和业务失败分开处理；保持单个连续性期限唤醒，切换选择或离线清掉实时等待。

ChatEventProcessor 按原 consume 顺序分类并交给所属域。先处理成员、重同步、联系人、用户身份、团队、Agent/节点、任务、偏好和无游标回执等特殊帧。执行清理即使上下文过期也按当前所有者重新取得写资格，旧错误不得降级新库。一般日志帧按递增游标去重；丢弃推进读代次并清可见内容，本人回声按客户端键确认。保留通知 floor、去重键、免打扰、提及、当前话题、观察者和提醒目标判断。纯流式增量无 hint 时已加载列表免重读，250ms 合批刷新当前聊天与游标，后续持久事件或停止时收束；普通事件原样交仓库。话题保留首尾刷新与 60ms 节流。将联系人状态投影及其请求归属随联系人更新移动，保持原有健康状态来源。

### 输入、排队与恢复

| 负责方 | 状态与入口 | 交接约束 |
|---|---|---|
| ChatComposerDrafts | 主聊天和话题正文、回复、任务引用、表情、脏标记、草稿队列 | 保留 threadDraftKey 的单冒号与资源 scope 的双冒号。seed 不覆盖本地编辑。普通草稿 flush 与卡片 flush(id) 分开，后者仍由 InteractionDraftCoordinator 负责。 |
| ChatAttachmentUploads | 照片任务、已上传资源、通用附件重试与取消 | 同一照片复用在飞任务，失败保留成功的同批资源。仅发文字保留附件，撤权或 reset 取消并清临时媒体，晚到上传不恢复旧草稿。 |
| ChatOutbox | 乐观项、交互 pending、pendingRevision、排队顺序、visualKey、话题确认及其序号 | pending 仅为主聊天首条投影，保留现有测试写入口的等价语义并防递归；启动时 pendingCount 可先来自 seed，载入后按实际队列和交互项计算。所有增删和确认在此汇合。 |
| ChatSendPipeline | 每个 scope 的 drain、每个键的冻结持久化任务、DM 屏障、失败分类 | 以会话与可选话题根分队列，同 scope FIFO 跳过失败项。快照取值后每次跨异步边界按原 sendEpoch、键、账号和权限复核，不能依赖旧数组下标。 |
| ChatAttemptRecovery | 读取、收养、核对、显式重试、交互提交及待发持久化 | 重用原 sessionRevision、命名空间与存储选路。只通过 Outbox 变更队列，和 Composer 共享唯一写入顺序。 |

1. Store 的发送动作同步检查权限与上传状态；取输入快照，分配原幂等键与单调时间，追加气泡并只释放已发送内容，贴纸保留文字。需要时同步建立 DM 屏障，离开不能抢先丢卡片。后台并行准备各项，上传完成才冻结 requestBody；无冻结体的照片失败留在内存。
2. Composer 持有唯一 draftWriteTail。普通草稿排队与冻结记录消费草稿使用同一条链，先 flush，再将 upsertPending 接到前任之后，在 MainActor 发布新 tail 后才等待完成。旧批次不可覆盖新编辑。ready 用原仓库事务，degraded 按 Session reserve/save stamp；持久化失败不 POST，不给旧请求换新身份。
3. drain 等对应准备完成，再按原条件保存卡片、提交冻结体。已 POST 的重试先 lookup；已有回执直接确认，查询失败不重复发。保持 409 回执核对、422 卡片重试、只读、根删除、引用或资源丢失的独立处置。成功、失败、取消或删除均按原键释放屏障。群聊保留显式提交语义。
4. HTTP、本人 WS 回声和历史页确认复用原收敛逻辑。删除已解决的待发，稳定行键，主聊天走带清理代次的稀疏写入。话题按消息去重，HTTP 晚于 WS 仍更新序号，ThreadView 原样消费并清空。无关会话和后续编辑不受影响。
5. 重启按原顺序恢复，旧 pendingRevision 不得覆盖新增或已处理项；保留在飞和未冻结的照片失败。恢复仅查询，交互回复也沿用原命名空间 lookup 与原始 POST 键，只有明确提交或重试可发。撤权、登出和失败清理阻断恢复。相关控制任务的 owner 和取消点与状态一起移动。

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
|---|---|---|---|
| Web | platform-exempt | 原生状态组织，不改 Web 和共享消息协议 | 共享契约生成检查及 inventory |
| Desktop (macOS) | platform-exempt | 不改宿主、提醒或 WebView | 平台检查和共享契约 |
| Desktop (Windows) | platform-exempt | 不改 Windows 宿主或安装行为 | 保持已有 CI 触发与断言 |
| iOS | native-sync | SwiftUI 观察、IM 读写、离线缓存及重连 | NanoIMTests、原生专项旅程和 Release archive |
| Node (macOS / Windows / Linux) | platform-exempt | 无节点、模型输入或运行时协议变化 | 共享契约及出站请求对照 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 状态和契约 | R1–R4 的状态能否定位到唯一写入方，是否保留在飞请求、顺序、隔离及扫描覆盖 | change-design-reviewer 设计期，change-code-review 实施后独立审查 | 从实际 App 装配追到仓库、Session、WS 和回执，核对逐领域 diff、竞态测试、前后 inventory、物理行数、XCTest 与 archive 原始结果 |
| 原生用户旅程 | R1–R4 在真实设备模拟器和隔离 IM 中是否仍能完成，界面会否跳动、泄漏或重复送达 | frontend-experience-review、product-journey-review 设计期核方案，实施后同一独立审查者实测 | 共享同一 SHA、专用 UDID、服务和脱敏样本，按下文 J1–J4 操作实际 NanoIM.app，核对原生画面、服务端确认与离线重启。记录于 review.md，证据按 Nano Evidence 留在仓外 |

**关键旅程录屏**：没有新界面、交互决策或布局变化，免 HTML 原型。为复核动态连续性，在 iPhone 17 Pro 竖屏同一版本现场录 J2 翻页回底、J3 失败重启与重试短片，按原生入口核对前后同条件结果，闪烁和位置变化用前后视频对照。按 [录屏约定](../../../development/journey-recording.md) 使用专用 UDID，避开登录凭据。

## 契约层增量 (delta-spec)

- IM：no spec delta。docs/specs/im/ios-client.md 的本地优先、阅读连续性、分区撤权、交互回复、持久恢复与提醒，conversations-messages.md 和 auth-tenancy.md 的投递、幂等和授权保证均不变。只调整同一客户端内组织，保留所有消费者可观察结果和 wire 格式。

## 风险与回退

风险集中在异步重入、观察通知丢失或过宽、清理被晚到写入撤销、静态调用漏扫和仅 Release 失败。每个领域连同实际调用、清理和测试一起提交；保留基线与候选的失败现场，按依赖逆序回退，复测同样本。不得删除用户数据、放宽门禁或照搬旧界面断言更改交互。

## 一次性部署迁移

无。沿用原 schema、文件格式、分区键和已有升级行为，无生产操作。

## Runbook for Reviewer

### 环境及常驻服务

变更自身无常驻服务。以下仅供实施阶段验证。核对受审 SHA、构建内版本、工作树、UDID、测试发现列表和进程归属。先运行 `python3 scripts/dev_host.py check`、`df -h .`、`xcodebuild -version`、`xcrun simctl list runtimes`。Node 24.22.1、pnpm 11.7.0、完整 Xcode 26.4.1 与 iOS 26.4，锁定 SwiftPM（GRDB 7.12.0、swift-markdown 0.8.0、swift-cmark 0.9.0）。设计时本机约 20 GiB 可用，不能假设能容纳全套构建。全量与 archive 优先复用正常 PR CI 同树证据；专项使用有足够空间的隔离 Mac 或独占构建卷与专用模拟器，串行复用本轮 DerivedData。无空间或运行时则报告原生验证缺口，不能以静态检查结案。不得操作 Mini、生产或修改分流。

普通单测由 build.sh 自管随机端口临时 IM。J1–J4 使用 [隔离运行规则](../../../development/worktree-runtime.md) 的单独 IM 方式。仅需合成用户互聊、群聊和历史样本，不触发付费模型。先在仓根设置 REPO 指向当前 checkout、RUN 指向本轮新建私有临时目录、PORT 为已核空闲的 49152 以上回环端口、IM_URL 为对应 http://127.0.0.1 地址。仅在本轮 shell 中生成并导出随机 IM_JWT_SECRET，重连时保持目录、密钥与端口不变。

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 本轮 IM | 核验 PID、启动时间、cwd、监听后在该前台终端 Ctrl+C，或对已核实 PID 执行 `kill -TERM "$IM_PID"` | `(cd "$RUN" && IM_DB_PATH="$RUN/im.sqlite3" IM_UPLOAD_DIR="$RUN/uploads" IM_PUBLIC_URL="$IM_URL" exec node "$REPO/apps/im-server/lib/main.js" serve --host 127.0.0.1 --port "$PORT")` | `curl -fsS "$IM_URL/health"`，同时核对监听进程 |

用当前 IM 的公开注册、审批、建群、发消息和话题操作准备独立测试双方、唯一标题、可识别正文、空聊天、可移除成员群与多页历史；只在本轮实例使用合成凭据。验证前核对账号、会话归属及样本数量。不得靠写库、内部 RPC 或 mock 代替用户操作。卡片保存与流式乱序用现有确定性测试覆盖；如验收涉及真实 Agent 卡片，按 [iOS README](../../../../src/IM/ios/README.md) 的专用真实卡片流程和 daily 隔离栈核实来源与 relay，先落实模型授权，缺失单列。

### 构建与检查

```bash
pnpm install --frozen-lockfile
npm --prefix src/IM/frontend ci
pnpm build
pnpm typecheck
pnpm check:client-contracts
pnpm inventory:contracts
pnpm check:ios-runtime
python3 src/IM/ios/scripts/check-http-transports.py
python3 -m pytest -q tests/contract/test_client_contract_parity.py tests/contract/test_native_avatar_boundary.py tests/contract/test_ci_change_scope_contract.py
./scripts/docs-check
python3 scripts/check_platform_parity.py --base-ref origin/develop
```

对比两树 `pnpm exec tsx scripts/contract-inventory/index.ts --json` 的 sourceFindings。原 ChatStore 有 14 处直接 client.get/send 调用，按操作、路径、方法及调用点追踪迁移，复核 native.ts:94 对接收者名称和相邻路径声明的识别。合并同类调用须证明调用者与路径仍被覆盖，不能让动态路径或重命名吞掉记录。不改传输白名单、生成协议、共享向量和穷尽检查。现有测试行数脚本不收集 Swift，手工核对实际文件物理行与新测试 <400。

```bash
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
export NANO_IOS_BUILD_ROOT="$(mktemp -d "$RUN/ios.XXXXXX")"
export NANO_IOS_SIMULATOR_ID="$(xcrun simctl create NanoChatStore1115 com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro com.apple.CoreSimulator.SimRuntime.iOS-26-4)"
./src/IM/ios/scripts/build.sh unit-test
./src/IM/ios/scripts/build.sh archive
```

上面全量命令可分别由同树 CI 的 regular 与 archive 满足。CI 自动选择的 journey 仅检查团队创建与偏好，不能代替下述旅程。每个提交先用已备齐 Web 资源的专属构建跑相应 XCTest，再跑全量带 contract-server 的 unit-test；不把直接 Xcode 的 fixture 跳过算作完成。窄测和专项示例：

```bash
export NANO_IOS_JOURNEY=true
./src/IM/ios/scripts/build.sh ci-build
xcodebuild test-without-building -project src/IM/ios/NanoIM.xcodeproj -scheme NanoIMJourney \
  -derivedDataPath "$NANO_IOS_BUILD_ROOT" -destination "platform=iOS Simulator,id=$NANO_IOS_SIMULATOR_ID" \
  -only-testing:NanoIMTests/ChatStateTests/testPureStreamingDeltasSkipConversationListRefetchAndCoalesceSQLiteCursorWrites
xcodebuild test-without-building -project src/IM/ios/NanoIM.xcodeproj -scheme NanoIMJourney \
  -derivedDataPath "$NANO_IOS_BUILD_ROOT" -destination "platform=iOS Simulator,id=$NANO_IOS_SIMULATOR_ID" \
  -parallel-testing-enabled NO -only-testing:NanoIMUITests/ThreadCacheJourneyUITests/testFullAppThreadCacheJourneys
```

### 原生证据

话题缓存上述旅程为真 App + SQLite、合成传输，单独标注。真实 IM 专项按 README 将 NanoIMJourney_*.xctestrun 复制到同目录，权限 0600，在副本 NanoIMUITests.EnvironmentVariables 注入 NANO_UI_ORIGIN、NANO_UI_USERNAME、NANO_UI_PASSWORD、NANO_UI_CHAT_TITLE、NANO_UI_MESSAGE 等对应合成输入。指定每次独立的 RESULT 和完整 CASE 标识，例如：

```bash
xcodebuild test-without-building -xctestrun "$COPY" -destination "platform=iOS Simulator,id=$NANO_IOS_SIMULATOR_ID" \
  -parallel-testing-enabled NO -only-testing:"NanoIMUITests/$CASE" -resultBundlePath "$RESULT"
```

- J1（R1、R4）从干净专用设备执行 LocalFirstLaunchUITests/testPrimeFromRealServer，停止专属 IM 后同设备同构建执行 testOfflineRelaunchReadsListAndTimeline。恢复同源，核对空会话、成员改名、移除和再次离线不可见，退出切换账号。升级接续另由基线 App 在隔离分区留下草稿、待发与历史，保留容器覆盖安装候选，核对原内容与身份，禁止用新缓存冒充。
- J2（R2）实际 SwiftUI 打开话题、上下翻页、进详情返回、旧页在飞回底、搜索定位话题、标读及偏好失败重试。用 ChatReadingContinuityUITests 所需的 NativeChatFixture 冻结两组各 300 条 markdown、tall-card 样本，绑定 NANO_UI_CONTINUITY_FIXTURE_JSON、标题、头尾标记及数据摘要；按具体 case 注入 NANO_UI_EARLIER_RACE_TITLE 和 NANO_UI_PAGINATION_*。在同一服务配合 ChatConnectionRecoveryUITests 的 short / long 输入各做一次指定监听的 3 秒、12 秒中断。无自动夹具时由独立审查者操作真实多页会话、局部断连、恢复，记录实际覆盖与缺项，未跑的 case 不记通过。
- J3（R3）从主聊天及话题实际连续发送、引用、选图、贴纸、继续编辑；断开专属 IM 制造未知结果，检查失败气泡、重启后先核对、显式重试和服务端唯一确认。用独立原生旅程覆盖当前 optimistic.retry 标识与原正文，核对新草稿不被覆盖。原有旧夹具按现状分析处理。
- J4（R2–R4）实际检查切换前后台、未读和提醒、撤权后迟到回复、只读与局部删除。并用下列 XCTest 锁定网络乱序、交互卡片保存、恢复与清理的具体分支，不能单凭屏幕推断请求次数或写入顺序。

共享记录按 SHA、UDID、样本、操作、观察、请求结果和失败/跳过分列。完成或失败后均停自建服务并确认监听释放，执行 `xcrun simctl shutdown "$NANO_IOS_SIMULATOR_ID"` 和 `xcrun simctl delete "$NANO_IOS_SIMULATOR_ID"`，只清本轮专属构建、临时凭据与运行目录。按 [证据约定](../../../development/evidence.md) 保留脱敏结果，不提交录屏、日志、数据库或签名信息。

## Milestones

同一 Store 和清理链路不能并行改写。采用一个集成交付目标，按以下四组连续提交，每组同步迁移对应调用、取消和验证，保持可编译。首轮先记录原生及契约基线。

1. 窗口与历史读取。跑 ChatStateTests 的 testAnchoredReadingPositionBridgesUpToMaxPageCapWithoutUnboundedWaterfall、testLocatorOpensSearchAndWorkLinksInTheReplyThread，ChatLocalFirstTests 的 testHeldOlderPageCannotRestoreExecutionAfterCleanupEvent，及 ChatRepositoryTests、ChatScrollPolicyTests、ThreadReplyWindowTests、ThreadViewCacheRenderingTests。
2. 会话、权限、连接、事件与回执。跑 ChatLocalFirstTests（含连接、握手、偏好和执行清理扩展）的 testSelectedReadAndSocketReadinessDoNotWaitForEachOther、testMembershipCheckFailureDecidesNothing，ChatStateTests 的流式游标及晚到已读用例，ChatConnectionContinuityTests、ChatStorageControllerTests。补观察期限、旧 owner 及无关写入隔离断言。
3. 输入、附件与写入顺序。跑 ChatLocalFirstTests/testSendWaitsForOlderMultiConversationFlushBeforeMovingDraftToPending、ChatStateTests/testUploadCompletesWhenRealtimeStopsForBackground、InteractionDraftLifecycleTests 和 InteractionDraftFieldsTests，验证卡片及普通草稿互不覆盖。
4. 队列、冻结、恢复、交互回复与账号重置收口。跑 OptimisticSendTests、SendRecoveryTests、ChatAttemptPersistenceTests，特别是首个 POST 挂起仍持久化后续发送、本人回声先到、退出后迟到结果；补相反确认顺序和观察通知回归，最终全量验证。所有新增测试按领域独立放置，不能往既有长文件追加。

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 账号级聊天职责分离 | #882 合入及主线程实施通知 | 串行 A | Features/Chat/ChatStore.swift、同域生产类型、必要原生接线及 Tests、UITests | [reviewer] 逐项核对 R1–R4 和 J1–J4 的原生结果、前后连续性与服务端证据，独立审查调用链、状态所有权、异常和测试质量。[worker] 四组提交的领域回归、观察隔离、升级读取、实际 Xcode 收集、全量原生测试、Release archive、静态覆盖对照和本仓适用 CI 通过；核对每个文件行数及职责，保留失败记录，回收现场。 |
