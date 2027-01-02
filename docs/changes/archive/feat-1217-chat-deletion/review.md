# feat-1217-chat-deletion: Review

## 范围与版本

- 本次问题与需求/设计位置：[spec.md](spec.md)、[design.md](design.md)、[design-review.md](design-review.md)、[prototype.html](prototype.html)
- 实际 `executed_base` / `validated_at`：`f99394e576cf5573bcdbd2b01cbefa74b4f53122`（`origin/develop` 基线）/ `39b733128e38de5e524c826803dc4de6dc104278`（全量 Stage 4 三编组独立审查冻结提交）
- 最终 `effective_base` / `effective_through` 与保留依据：`d5cb2300c4d7f9131626c3e57ac22fb9bbc208b7`（同步后 `origin/develop`）/ `1d9a7277577abdb3df5020be509ee0b86788ce73`。同步 `origin/develop` 纳入 PR #1004（`bugfix-1217`）、PR #996（`feat-1208` 权限审批卡自然语言与终态审计）及 PR #1005（`feat-1216` Agent 一步停删与 PA 永久删除）：已核对 `messaging.ts`（同时保留 `isHidden` 与 `viewerLocale`）、`notification-projector.ts`（隐藏抑制早于权限请求事件）以及 `feat-1216` PA 删除 × `feat-1217` 移出列表的业务交集（PA 删除清除 `personal_agent_bindings`、取消置顶并刷新 Web/Desktop/iOS 缓存后，前 PA 只读历史私聊立即解锁移出，新 PA 仍受 `403` 保护）；合并后已重新生成并校验 `pnpm check:client-contracts`、重建 `apps/im-server` 与 `src/IM/frontend`、复跑 `feat-1217` + `feat-1216` 后端与前端联合回归（后端 4 组 11/11 通过、前端 5 组 59/59 通过），并在 `1d9a72775` 上实测通过 macOS 桌面端原生右键移出、Dock 角标清零与对端新消息重现恢复角标；其余已通过的编组 1/2/3 结论均有效沿用（`retained`）。
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 编组 1：代码契约、后端安全边界（`conversation_user_hidden`、不伪造 `message_receipts`、运行中隐藏终态补算未读、隐藏态角标压制、`work.ts`/`personal-agent.ts` 隔离、历史 `DELETE` 全量共享直聊与 PA 护栏）、多端静态一致性与最终 delta-spec 归并校对 | `change-code-review`（独立审查子代理 `755cb9f9`，首审 `f7a967e1e` + 闭环复审 `39b733128`） | `pass` | 首审检出阻塞项 `[F1]`（iOS `ChatInfoView` 对旧/已删除 PA 门控），于 `39b733128` 修复并独立关闭；`docs/specs/im/{conversations-messages,web-chat-ux,desktop-client,ios-client,spec}.md` 计数与契约 `aligned`；`docs_check.py`、`check_source_size.py`（阻断 0 份）、`check:client-contracts`、`product-contracts`、`im-server`（209 文件 1093 用例）、`desktop` Rust（243 用例）、`frontend` chat（137 文件）与 `iOS` XCTest 均通过。 |
| 编组 2：Web 双账号端到端旅程、原型 `must-match` 对齐、移动端 `390×844` 长按、多标签收敛与 macOS Desktop 原生右键/角标实测 | `product-journey-review` + `frontend-experience-review`（独立审查子代理 `cfc11668`，活栈 `http://127.0.0.1:57387` + 隔离 `crewden-desktop` `pid=99295` 于 `f7a967e1e` 实测通过；`1d9a72775` 复验 macOS 桌面端通过，`retained`） | `pass` | 独立驱动 Playwright（`1440×900` 双标签 + `390×844` 触屏长按）与 SQLite 核验：私聊/群聊/AI 协作观察会话一键移出无弹窗、轻提示、活跃 PA 保护（含 403）、不删对方记录且未读 `message_receipts.status=1` 未伪造、群设置抽屉关闭并退回 `/chat`、搜索重开不插回且可写发消息自动重现、离线禁用与 500 失败保留；macOS Desktop 真机右键移出无 `savedOnlyChats` 回弹且 Dock `StatusLabel` 清零为 `kCFNULL`、对端新消息重现恢复 `"1"`（Windows 缺口见下表诚实登记）。 |
| 编组 3：iOS 模拟器原生 trailing 左滑（`allowsFullSwipe: false`）、活跃 PA 保护、`ChatInfoView` 一键移出自动退回、AI 协作观察会话、搜索内存只读回看、冷启动防闪回与新消息实时重现 | `product-journey-review` + `frontend-experience-review`（独立审查子代理 `2c81906b`，独占模拟器 `NanoIM-feat-1217` `FECBEDFF-D1A1-42D5-BE1D-9F5CB6983045` 于 `39b733128` 实测） | `pass` | 独立实操并逐张核验 15 张模拟器截图与本地 `chat.sqlite`：活跃 PA 固定行与详情均无移出入口；非 PA 全幅左滑不误删且红「移出」居最右、单击无弹窗移出；「禅」与「AI 协作」观察会话 `ChatInfoView` 单击「移出列表」自动退回；冷重启后 `conversations` 与 `revoked_conversations` 均无残留且无闪回；搜索重开走内存只读且详情隐藏置顶与移出；对端新消息实时重现且历史完整；`xcodebuild` `ChatConversationHideTests` + `ChatLocalFirstTests` 3/3 通过。 |

## 平台一致性保留声明

本次变更因在 `packages/product-contracts/src/im-chat-http.ts` 新增 `Conversation.is_hidden`、`reconciledHistory.is_hidden` 与 `chatHttp.hideConversation` 而命中 `people` 变更作用域，未改动通讯录目录（`people`）的任何接口、页面或行为，相关端到端测试保留有效：

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| people/Web | retained | `src/IM/frontend/src/features/people/people-directory-page.test.tsx` | `im-chat-http.ts` 仅新增聊天列表隐藏契约字段与端点，未修改通讯录目录接口、过滤逻辑或页面渲染。 |
| people/iOS | retained | `src/IM/ios/UITests/LocalFirstLaunchUITests.swift` | 仅扩展聊天隐藏协议与 `ChatListView`/`ChatInfoView`，未修改 iOS 通讯录目录与启动流程。 |

## 桌面原生验收表

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
|---|---|---|---|---|---|---|
| 右键 | macOS WKWebView | 实测 | `1d9a72775` | 在隔离 `crewden-desktop` 主窗口会话行触发原生右键菜单操作（`AXShowMenu` / 鼠标右键），并点击弹出菜单底部红色 `Remove from list` | 弹出含 `Pin / Mute / Mark as read / Remove from list` 的菜单；点击后无确认弹窗，目标会话立即从侧栏消失且持续停留无离线历史目录回弹 | `~/.cache/nano-evidence/journeys/feat-1217-chat-deletion/desktop-sync-1d9a72775/01-right-click-menu.png`、`02-after-remove-badge-cleared.png` 及独立审查留证 `desktop/05-desktop-context-menu.png` |
| 右键 | Windows WebView2 | 缺口 | `1d9a72775` | 本机为 macOS，无可用 Windows 桌面宿主机 | 无法在真实 Windows 桌面窗口执行原生右键交互实测，需在 Windows 宿主机补验 | 当前验证环境无 Windows 宿主机，需在 Windows 机器补测 `crewden-desktop` 侧栏右键与离线目录收敛 |
| 通知 | macOS WKWebView | 实测 | `1d9a72775` | 对端发送新消息使隔离 `crewden-desktop` 产生未读，随后通过菜单将未读会话移出列表，并以 `lsappinfo info -only StatusLabel` 核对角标变化与对端再发消息恢复角标 | 收到新消息后 macOS Dock `StatusLabel` 显示 `"1"`；移出全部未读会话后 Dock `StatusLabel` 清零为 `kCFNULL`、托盘提示恢复无未读，对端再次发消息后会话重现且 Dock `StatusLabel` 恢复 `"1"` | `~/.cache/nano-evidence/journeys/feat-1217-chat-deletion/desktop-sync-1d9a72775/02-after-remove-badge-cleared.png` 及编组 2 独立审查报告 `desktop_report.json`（注：未签名本地调试进程无系统通知中心横幅授权，横幅撤回逻辑已由 `apps/desktop/src/notifications/dismiss_stream_tests.rs` 覆盖） |
| 通知 | Windows WebView2 | 缺口 | `1d9a72775` | 本机为 macOS，无可用 Windows 桌面宿主机 | 无法在真实 Windows 任务栏与系统通知中心实测 `conversation.hidden` 触发的角标清零与横幅撤回 | 当前验证环境无 Windows 宿主机，`apps/desktop/src/notifications.rs` 与 `unread.rs` 的 Windows 路径需在 Windows 机器补测 |

## Findings 与关闭

- **[F1]（blocking，confirmed，已关闭）**：
  - 位置：`src/IM/ios/NanoIM/Features/Chat/{ChatInfoView,ConversationView,ChatListView}.swift`
  - 现象与原因：`ChatInfoView.canRemoveFromList` 在 `personalLoaded == true` 后仍无条件判断 `knownPersonalConversationID == chat.id`，且 `ConversationView`/`ChatListView` 的预加载兜底未过滤 `peerAgent?.is_deleted != true`，导致旧或已删除 PA 只读私聊在详情页无法展示「移出列表」。
  - Resolution：于提交 `39b733128` 改为 `(!personalLoaded && knownPersonalConversationID == chat.id)` 并在两处预加载兜底补齐 `peerAgent?.is_deleted != true`，同时在 `ChatConversationHideTests.swift` 补充回归断言。
  - 独立关闭依据：编组 1（`755cb9f9`）复审 `f7a967e1e..39b733128` 确认关闭，编组 3（`2c81906b`）于 `39b733128` 独立执行 XCTest（3/3 通过）并实测 iOS 模拟器通过。
- **[F2]（non-blocking，confirmed，不阻断）**：Web `use-chat-list.ts` 在 PA 处于 `pending` 创建态时将 `personalBinding` 置空，导致极短创建窗口若直达会话可能显示入口并由后端 `403 personal_assistant_chat_protected` 拦截；后续可按需改为读取 `rawPersonalBinding`。
- **[F4]（non-blocking，confirmed，不阻断）**：`relay_watchdog_timeout`（`server.ts:944`）与 `agent_disabled` 强制中断（`agent-lifecycle.ts:135`）不经流式终态结算，不自动唤醒隐藏会话；正常回复完成/失败及外部影子终态均按契约唤醒并补算未读。
- **非阻塞体验记录（编组 2 / 编组 3）**：① 跨端在右键菜单打开期间先隐藏再重现同一会话时，旧 `contextMenu` 局部态可能重现（低概率多端竞态，不阻断）；② iOS「AI 协作」单动作行未在未左滑态暴露自定义 AX 动作名称，但左滑及 `ChatInfoView` 均正常工作。

## 流程收口

- 重要目标和关键设计覆盖：全站统一无弹窗一键「移出列表」（IM Server + `@nano/product-contracts` + Web/Desktop 前端 + Desktop Rust 通知/角标守护 + Native iOS）与既有 `DELETE` 共享直聊/PA 护栏均已完整实现并获三组独立审查通过。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：`aligned`（`docs/specs/im/{conversations-messages,web-chat-ux,desktop-client,ios-client,spec}.md` 均已归并且通过 `docs_check.py`）
- 版本变化后保留 / 补验的判断与依据：`f7a967e1e..39b733128` 仅改 4 个 iOS 文件，由编组 1 闭环复审 + 编组 3 全量实测；同步 `origin/develop`（`0fcb8c25b` -> `c8acff934` -> `d5cb2300c`，最终合并提交 `1d9a72775`）已完成 `feat-1208` 与 `feat-1216`（PA 删除 × 移出列表）业务交集核对，重新生成 `NativeHTTPValidation.js` 并通过契约校验、后端与前端联合回归、生产构建及 `1d9a72775` macOS Desktop 原生右键、Dock 角标清零与对端新消息恢复角标复验，其余已审结论均有效 `retained`。
- 关键旅程录屏（适用时）：已交付 1 段 `32.8s` Web 关键旅程录屏（`1440×900`，原速 1×，含 6 帧拼图与章节说明），保存于 `~/.cache/nano-evidence/journeys/feat-1217-chat-deletion/web-remove-from-list-journey.mp4` 及同目录 `README.md`（已自看关键帧确认无敏感信息、操作与结果清晰）。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：隔离 E2E 栈（`/tmp/nano-e2e-feat-1217`，端口 `57387`）已由 `e2e-down.sh` 停止并删除、临时 macOS `crewden-desktop`（`pid=99295` 及复验进程）已退出并删除临时目录、独占模拟器 `NanoIM-feat-1217`（`FECBEDFF-D1A1-42D5-BE1D-9F5CB6983045`）已关闭并 `simctl delete` 删除、`/tmp/nano-ios-build-feat-1217` 已清理。开发 worktree `.worktrees/feat-1217-chat-deletion` 按合入后清理规则保留至 PR 合入后由合入者或后续接手 Agent 清理。
- 交付范围与剩余事项：归档本 unit、推送 `unit/feat-1217-chat-deletion` 并创建面向 `develop` 的 PR（不自动合入）；剩余事项为在 Windows 宿主机补验 `Windows WebView2` 的右键与通知表现。
