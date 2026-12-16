# bugfix-998 · 阶段审查记录（未归档 — 真实认证旅程门禁受阻）

> **当前状态**：`Blocked`（代码实现、独立代码审查与零凭据原生单测/视图测试全部通过；真实认证后的隔离模拟器导航旅程因配对码操作被用户明确拒绝而未完成，按流程门禁不代签、不归档、不提 PR，全部进展完整保留于独立分支 `unit/bugfix-998-ios-thread-cache-rendering`）。

## 范围与版本

- **Change Unit**：`bugfix-998-ios-thread-cache-rendering`（保留于 `docs/changes/`，未归档）
- **基线**：`origin/develop` (`6da7a9427`)
- **改动范围**：仅 `src/IM/ios/`（5 个生产 Swift 文件 + 2 个既有测试文件 + 1 个新增零凭据视图渲染测试文件）与本 unit 文档；未修改 Desktop、Web、`apps/im-server`、`packages/product-contracts/`。
- **凭据排除声明**：所有源码、测试、临时目录与本记录均不包含任何一次性配对码、真实登录令牌或会话材料。

## 审查结果

| 审查编组 | 能力 | 判断 | 范围与证据说明 |
| --- | --- | --- | --- |
| 代码与架构一致 | `change-code-review` | **Passed（Round 2 Approved）** | 独立审查员 Round 1 发现 0 CRITICAL / 2 WARNING（W1 `ChatStore.readThreadPage` 内存写入早于 `staleWrite` 栅栏、W2 在线瞬态错误永久抑制 Retry 与在途重连漏刷）与 I1/I3；全部修复并补齐单测后 Round 2 复审 **Approved（0 CRITICAL / 0 WARNING）**。 |
| 零凭据原生视图渲染 | `frontend-experience-review` | **Partial（仅覆盖零凭据视图渲染）** | 在 iOS 模拟器宿主内以 `UIHostingController(rootView: NavigationStack { ThreadView(...) })` + 合成内存 `ThreadViewStubTransport` + 真实 GRDB `v13` 实测 6 项核心状态并逐帧核查渲染快照：无缓存稳定加载（含 `.localOnly` 不提前闪空）、内存 LRU 首绘与零副作用、冷启动磁盘 `v13` 富消息首绘与 `UIScrollView` 身份不销毁、离线冷静只读无红条且切回 `.online` 自动补刷、无缓存离线先加载后转空提示、在线瞬态失败保留 Retry 与延迟重连补刷。**未覆盖真实配对登录后的端到端导航壳层与手势滚动。** |
| 真实认证后产品旅程 | `product-journey-review` | **Blocked（受配对码拒绝阻塞）** | 真实认证后的完整用户旅程（从 `Chats` → 会话页 → 点击 `TopicEntryButton` 进话题 → 返回重进 → 真实杀进程冷启动重开 → 真实 IM 服务断网重连及用户拖拽滚动保持阅读位置）需要配对码登录，该操作已被明确拒绝且不再尝试替代登录，故此门禁**未通过、不代签**。 |

## 自动化验证证据

1. **全量 `NanoIMTests`（iOS 26.4 隔离模拟器，零真实凭据）**：
   - XCTest：**431 executed, 2 skipped (live contract server), 0 failures**（含 `ChatRepositoryTests` 52 tests、`ChatLocalFirstTests` 61 tests、`ThreadReplyWindowTests` 3 tests、`ThreadViewCacheRenderingTests` 6 tests）。
   - Swift Testing：**86 tests in 9 suites, 0 failures**。
   - 合计：**517 tests executed, 0 failures**。
2. **静态与文档检查**：
   - `python3 src/IM/ios/scripts/check-http-transports.py`：通过（exit 0）。
   - `python3 scripts/docs_check.py`：通过（254 maintained Markdown sources, 77 required routes）。
   - `python3 scripts/check_platform_parity.py --base origin/develop`：提交后复核通过。

## 未验证项与待用户决策

以下行为在当前允许范围内**尚未经过真实认证后的端到端验证**：
1. 真实配对登录态下，从主聊天 `TopicEntryButton` 进入/退出/再进入 `ThreadView` 的导航动画与完整首屏时序；
2. 真实 App 进程终止并冷重启（而非同进程重建新 `ChatStore` 实例）后，通过已登录会话读取 `v13` 磁盘缓存与真实 `WKWebView` OpenUI 卡片原位替换的完整画面；
3. 真实手指拖拽上滑触发 `onScrollPhaseChange`（`followsTail = false`）期间，真实 IM 服务返回最新分页时的像素级滚动位置保持；
4. 真实 IM WebSocket 断线退避与恢复重连链路下的离线读缓存到在线原位升级。

## 流程收口

- **整体结论**：`Blocked`（等待用户确认：是否接受以零凭据原生测试 + 代码审查作为替代验收并放行归档提 PR，或由用户在已有已登录模拟器/真机环境自行验收上述未验证项）。
- **开放问题**：真实认证后 `product-journey-review` 门禁受阻（1 项，不代签）。
