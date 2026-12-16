# bugfix-993: iOS 原生聊天发件箱、滚动、提及/Slash、话题草稿与多端一致性专修

## Relations

- Related: `bugfix-987-web-composer-mention`, `feat-988-multiplatform-chat-ux-polish`, `bugfix-990-im-sync-unread-correctness`, `bugfix-992-web-mobile-chat-ux-fixes`

## 原始报告

- 用户请求：
  - 「然后再看看是不是有一些周边还出现bug的，成体系的检查下我的IM」
  - 「符合商业IM的常识，或者直接是bug的东西不用对齐。ABC三批中哪些要对齐的，跟我对齐」
  - 「进只读态直接清空草稿。」
  - 「问题1，我觉得不需要这么细，误出现没太大问题，按回车为啥会把@张小明 删掉？这才是问题」
  - 「细枝末节问题，你来定吧」
  - 「你的任务是把ABC全部做完」

## 澄清记录

- Q1: 群聊 `@` 前缀接 `/` 选中某 Agent 专属命令时怎么处理？
  A: 与 Web 统一：永远只替换 `/...` 这一段，绝不删掉前面已打的 `@`；若目标 Agent 已在前导 `@` 中则直接补 `/cmd `，不在则在 `/` 处补 `@目标Agent /cmd `（使用可读显示名而非机器 `@agent_id`）。
- Q2: 会话进入只读态（`can_write == false` 或 `dissolved_at != nil`）后如何处理已有草稿？
  A: 与 Web 统一：进入只读态直接清空该会话草稿（含文字、图片、文件附件与引用）。
- Q3: 话题附件/引用保留范围与高频 P3 是否一并纳入？
  A: 将话题待发图片/文件/引用从 View `@State` 迁至 `ChatStore`（App 运行期切换不丢，不改 SQLite schema）；顺手一并修复高频 P3 体验对齐项（可读名插入、断网内建命令兜底、纯真人私聊不弹空面板、回底按钮新消息数、消息跳转高亮闪烁、搜索态不被 `[草稿]` 遮挡命中正文、`soloMode` 隐藏「同事」筛选）。

## 现象与复现

### P1 严重 Bug（3 项）
1. **遗留 `guard pending[id] == nil` 在存在乐观/失败主消息时锁死文件上传，并可能永久锁死发送按钮**
   - `ChatStore.swift:585-596` 的 `syncLegacyPending` 把任何主聊天乐观/失败消息写入 `pending[id]`；`addUpload` / `removeUpload` / `retryUpload`（L2182-2196）仍守卫 `guard pending[id] == nil`，导致发完或发失败一条消息后无法再选/删/重传文件，且 `ConversationView.swift:637` 的 `.disabled(!uploads.isEmpty)` 可能把发送按钮锁死。
2. **`optimisticRow` 未注册滚动几何标记，`atBottom` 永久为 `false` 导致「回到底部」按钮卡死**
   - `ConversationView.swift:260-262, 677-697` 未对 `optimisticRow` 挂 `ChatScrollGeometryMarker` / `rowChanged`，而 L331 把 `optimisticTail.map(\.key)` 加入了 `orderedMessageIDs`，导致 `ChatScrollCoordinator` 判定尾部不可见、`atBottom` 永久为 `false`、`LatestMessagesButton` 长期悬停在屏幕右下角。
3. **群聊非 Agent 或多 `@` 前缀接 `/` 命令（如 `@张小明 /eff`、`@Plan @Plan Two /eff`）丢目标 Agent**
   - `ChatText.swift:326` 只要 `hasLeadingMention == true` 就设 `commandAgentPrefix = nil`，导致选某 Agent 命令后插入裸 `/effort`，服务端无法路由到目标 Agent；同时 `filterCommandChoices` L335 插入的是机器 `@agent_id` 而非可读显示名。

### P2 功能与一致性 Bug（7 项）
4. **`ChatText.wire()` 右边界正则漏掉中文 CJK 且不支持全角 `＠`**
   - `ChatText.swift:72` 正则 `(?=\s|$|[\p{P}\p{S}])` 拒绝中文 `\p{L}`（例如 `@Coder帮我看看` 不会解析成 `<mention>`），与 L71 注释自相矛盾；且 L72、L152、L166 仅匹配半角 `@`，不支持全角 `＠`。
5. **iOS `personalRow` 仍暴露「置顶 / 取消置顶」**
   - `ChatListView.swift:145-147, 405-442` 对 `personalRow` 使用同一个 `ChatRowActions`，未按 Web `PersonalAgentEntry` 去掉 PA 的置顶/取消置顶入口。
6. **`ChatStore.markConversationAllRead` 静默吞错、长循环复用同一 `ReadRequest` 且不刷新缓存 `timelines[id]` 的 `thread?.unread_count`**
   - `ChatStore.swift:2006-2075` 发生网络错时静默不提示，复用单次 `ReadRequest` 在并发快照到达后可能中途静默中止，且未同步清零已缓存主时间线根消息上的 `thread?.unread_count`。
7. **`ThreadView` 话题附件/引用丢失、多文件上传首个失败即中断且顶部 Retry 误刷话题、只读会话进话题不标已读**
   - `ThreadView.swift:109-114` 的 `draftPhotos`/`uploadedFiles`/`quote` 仅存 `@State`，退出话题再进即丢；多文件上传遇首个失败即 `break` 且复用页面 `error` 导致点顶部「重试」误触发刷新话题而非重试上传；只读会话（`can_write == false`）进话题跳过 `markRead`。
8. **`persistAttempt` 异步写库可能清空新打草稿，且话题发送可跨作用域清主聊天草稿**
   - `ChatStore.swift:3169-3176` 未检查 `attempt.threadRootMessageID == nil`，且只按内容相等清主草稿，话题发送刚好与主草稿同文案时直接误清主聊天草稿。
9. **会话进入只读态（`can_write == false` 或 `dissolved_at != nil`）残留无法清除的草稿与 `[草稿]` 徽标**
   - `ChatStore.swift:1142-1144, 1193-1195` 只 `discardConversationAttempts` 未清空该会话草稿（文字、图片、文件与引用）。
10. **实时态（`history == nil && location == nil`）点击 `LatestMessagesButton` 无条件调用 `store.loadChat(conversationID)`，离线滚回底部反而触发报错**
    - `ConversationView.swift:311-320` 未区分历史定位模式与普通实时模式，离线滚底直接弹出加载失败提示。

### P3 高频体验对齐项（6 项）
11. **iOS `/` 补全体验对齐 Web**：群聊插入可读显示名 `@DisplayName /cmd`（并保持 `wire()` 解析回正确 `<mention>`）、断网/无能力响应时兜底内建 `/stop` `/new` `/compact`、跨 Agent 相同 `skill_key` 去重合并、纯真人私聊不弹空白命令面板、词中 `/` 替换完整 token。
12. **`LatestMessagesButton` 补新消息计数（`↓ N 条新消息`）**，对齐 Web。
13. **主聊天搜索/引用/深链跳转目标消息补高亮闪烁**（对齐 Web 与 `ThreadView`）。
14. **`ChatListView` 搜索态优先展示命中正文不被 `[草稿]` 盖住，且 `soloMode` 隐藏「同事」筛选芯片**。
15. **语音转写非自动消失错误横幅补充手动关闭按钮，且输入/发送时自动清除**。
16. **`resetProjection()` 同步清空 `openThreadRoot`；`startQuietPreupload`/`addUpload`/`retryUpload` 对齐 `addDraftPhoto` 接受 `inspectedConversation?.id == id`**。

## 影响范围

- **影响端**：仅 `src/IM/ios/NanoIM/` 原生 SwiftUI 客户端及其单元测试 `src/IM/ios/Tests/`（不改后端、共享契约或 Web）。

## 根因分析（RCA）

见上述精确源码位置；多处历史遗留（`pending` 守卫、`optimisticRow` 滚动标记、话题 `@State` 临时存储）在 0ms 乐观发送与话题能力演进后未同步收口。

## 修复方向

单 Milestone（`M1-ios-chat-core-parity`）一次性完成全部 16 项 iOS 修复，并在 iPhone 真模拟器通过 `./src/IM/ios/scripts/build.sh unit-test` 全量验证。

## 验收标准

### Requirement: iOS 发件箱与主时间线滚动状态在乐观/失败消息下保持可用与准确
#### Scenario: 存在乐观或失败消息时不阻塞附件上传与发送，且「回到底部」不卡死
- **GIVEN** 主聊天尾部存在正在发送或发送失败的乐观气泡
- **WHEN** 用户添加/删除/重试文件附件，或停留在消息流底部
- **THEN** 文件上传/删除/重试均正常执行不锁死发送按钮；`optimisticRow` 参与滚动几何标记，位于底部时 `atBottom == true` 且「回到底部」按钮自动隐藏；离线实时态点击「回到底部」仅滚回底部不触发 `loadChat` 报错

### Requirement: iOS `@mention` 与 `/` 补全行为与 Web 对齐
#### Scenario: 中文与全角 `＠` 正确转码，群聊 `/` 保留前导 `@` 并补全可读目标名
- **GIVEN** 用户在群聊输入 `@Coder帮我看看`、`＠Coder 你好`、`@张小明 /eff`、`@Plan @Plan Two /eff` 或在断网/纯真人私聊输入 `/`
- **WHEN** `ChatText.wire()` 转码或 `ChatText.completion()` / `filterCommandChoices()` 执行补全
- **THEN** 中文紧随与全角 `＠` 均正确转为 `<mention>`；选中某 Agent 命令时保留前导 `@张小明 ` 并在 `/` 处补 `@Coder /effort`（可读显示名），若目标 Agent 已在前导 `@` 中则仅补 `/effort`；断网提供内建 `/stop` `/new` `/compact` 兜底；跨 Agent 同 `skill_key` 去重；纯真人私聊不弹空白命令面板

### Requirement: iOS 列表、已读、只读草稿与话题体验与 Web 一致
#### Scenario: 个人助手无置顶、只读态清空草稿、搜索不被 `[草稿]` 遮挡、话题附件切换不丢且标已读完整
- **GIVEN** iOS 用户在列表操作个人助手、会话进入只读态、搜索聊天记录、右键/左滑「标为已读」，或在话题中选好图片/文件/引用后退出再进
- **WHEN** 触发上述各操作
- **THEN** `personalRow` 不显示置顶/取消置顶；只读会话（`can_write == false` 或已解散）立即清空草稿；列表搜索态优先显示命中摘要且 `soloMode` 隐藏「同事」芯片；`markConversationAllRead` 同步清零缓存根消息 `thread?.unread_count` 且失败给出明确反馈；话题待发图片/文件/引用在 App 运行期退出再进不丢失，多文件上传单条失败独立重试不中断其他文件；话题发送绝不误清主聊天草稿；只读会话进话题仍可上报已读；「回到底部」显示新消息计数且主聊天跳转高亮目标消息；语音错误横幅可关闭
