# bugfix-992: Web 与 Mobile Web 聊天输入、话题菜单、侧栏排序与阅读体验回归专修

## Relations

- Related: `bugfix-987-web-composer-mention`, `feat-988-multiplatform-chat-ux-polish`, `bugfix-990-im-sync-unread-correctness`

## 原始报告

- 用户请求：
  - 「然后再看看是不是有一些周边还出现bug的，成体系的检查下我的IM」
  - 「符合商业IM的常识，或者直接是bug的东西不用对齐。ABC三批中哪些要对齐的，跟我对齐」
  - 「进只读态直接清空草稿。」
  - 「问题1，我觉得不需要这么细，误出现没太大问题，按回车为啥会把@张小明 删掉？这才是问题」
  - 「你的任务是把ABC全部做完」

## 澄清记录

- Q1: 群聊先 `@` 了人再输入 `/` 并选中某 Agent 专属命令时，前缀怎么处理？
  A: 永远只替换 `/...` 这一段，绝不删掉前面已打的 `@`（例如 `@张小明 `）。若选中的命令目标 Agent 已在前导 `@` 里则直接补 `/cmd `；若不在前导 `@` 里则在 `/` 位置补 `@目标Agent /cmd `（如 `@张小明 @Coder /effort `）。
- Q2: 会话变成只读（`can_write === false` 或已解散）后，旧草稿如何处理？
  A: 进入只读态直接清空该会话草稿（不留假 `[草稿]` 提示；恢复可写时允许重新撰写）。
- Q3: 体检发现的高频 P3 体验缺陷是否一并纳入？
  A: 均属明确 Bug 或商业 IM 双端常识，一并纳入修复。

## 现象与复现

在最新 `origin/develop` 上，Web / Desktop / Mobile Web 存在以下经源码确认的 P1/P2/P3 缺陷：

### P1 严重 Bug（3 项）
1. **`SlashPicker` 在任意在线 Agent 会话重复渲染两份 `/stop`、`/new`、`/compact`**
   - 节点 `apps/node/src/capabilities.ts:137-143` 上报这 3 条内建命令并经服务端透传，`filterSlashCandidates` 又硬编码前置 3 条且未按 `name` 去重，导致面板出现中英双份重复项。
2. **Mobile Web 打开话题栏（`ThreadColumn`）后，长按消息菜单及复制/转发提示完全不可见且吞掉下一次点击**
   - `ContextMenu`、`copyNotice`、`forwardBanner` 与 `ForwardMessageModal` 挂在 `<AttachmentDropzone className="chat-pane-main">` 内部；移动端打开话题时 `.chat-pane--with-thread > .chat-pane-main { display: none; }` 隐藏了含 `position: fixed` 在内的全部后代，而全局 `mousedown` 仍 `e.preventDefault()` 吞点击。
3. **右键/长按消息点「回复」或「回复话题」后，焦点被抢回消息气泡，无法直接键盘打字**
   - `message-pane.tsx:554` 的 `closeActionSurface` 对 `"branch"` 也执行 `rAF(() => trigger.focus())`，且 `onOpenThread` 误调 `dismissActionSurface()`，执行晚于输入框聚焦而把焦点抢回气泡。

### P2 功能与体验 Bug（7 项）
4. **群聊 `/` 补全覆盖前导 `@`、词中补全残留词尾、`@Agent /stop` 需按两次回车、`@AgentA /` 未过滤其他 Agent 的 Skill 与命令**
   - `chat-composer.tsx:314` 将 `replaceStart = 0` 直接抹除 `@张小明 `；`matchSlashTrigger` 只截断到 `safeCursor` 导致 `/ef|fort high` 变成 `/effort fort high`；`directControlCommand` 未兼容前导 `@mention`；`filterSlashCandidates` 仅对带 `targetAgentId` 的 `/effort` 做了 `leadingAgentId` 过滤。
5. **Web 多标签页草稿互相覆盖清空，且会话进入只读态未主动清空草稿**
   - `composer-draft-store.ts` 将所有会话打包写入单个 `localStorage` key 且写入前不与最新存储合并、无 `storage` 跨标签监听；会话进入只读态（`can_write === false` / `dissolved_at`）后未清空草稿。
6. **侧栏收新消息重排忽略 `is_pinned` 置顶排序、普通置顶会话缺置顶图标、`Cmd+K` 中 PA 仍可右键置顶**
   - `use-global-message-toast.ts:173-178` 排序忽略 `is_pinned` 且 `NaN` 比较不传递；`conversation-sidebar.tsx:133` 未给置顶普通会话渲染置顶图标（iOS 已有 `pin.fill`）；`conversation-sidebar.tsx:525, 618` 在搜索态传固定 `allowPin`，未对个人助手禁用置顶。
7. **侧栏搜索 `useEffect` 误依赖未使用的 `directory`，每 ≤30s 重置搜索结果与分页**
   - `conversation-sidebar.tsx:262` 将 `directory` 列入依赖，联系人轮询或状态变化触发重建。
8. **历史上下文模式（`showContext`）「回到底部」胶囊在片尾消失；平滑滚动被打断后状态卡死且过早标已读**
   - `message-pane.tsx:1759` 漏判 `Boolean(onExitContext)`；`scrollToLatestBottom` 在平滑滚动开始前就提前置 `nearBottomRef = true` 并调 `reportReadBoundary()`，且缺少 `scrollend`/超时兜底导致中途打断后永久卡死。
9. **窄视口（375px 或开话题栏）底部 `ThreadUnreadJumpPill` 与「回到底部」胶囊碰撞遮挡**
   - `.chat-thread-jump-group` 缺少 `min-width: 0; overflow: hidden` 与省略截断，窄视口下未做纵向堆叠避让。

### P3 高频打磨项（7 项）
10. **`ThreadUnreadJumpPill` 关闭记忆仅存数量不记话题 ID**，旧未读读完后再来新未读话题被永久隐藏（`thread-unread-jump-pill.tsx:29, 116-152`）。
11. **失败消息「重新编辑」冲突检测遗漏 `replyTo`**，静默覆盖当前已挂引用回复（`optimistic-send-bubble.tsx:278-280`）。
12. **中文界面时间硬编码英文 `"Yesterday"`**（`conversation-preview.ts:36`）。
13. **开关话题栏/任务侧栏不重算折行 textarea 高度**（`composer-controls.tsx:38-49` 缺少 `ResizeObserver`）。
14. **`SlashPicker` 外包流内 `div` 插入 flex 行导致弹出/收起输入框水平抖动 6.4px**（`chat-composer.tsx:540`）。
15. **点击搜索清空 `×` 或筛选 Tab 失焦导致 `Escape` 无法退出 `Cmd+K`**（`conversation-sidebar.tsx:512, 544`）。
16. **离线 IndexedDB 会话列表缓存 >200 条截断丢失置顶会话**（`chat-list-cache.ts:50-57`）。

## 影响范围

- **影响端**：Web 浏览器（桌面 + Mobile Web 375px）与复用 WebView 的 Desktop（macOS / Windows）。
- **与 iOS 关系**：iOS 原生同类/专属问题由独立批次 C 处理；本 unit 不改后端契约或 iOS 原生代码。

## 根因分析（RCA）

见上述各项对应精确文件与行号；核心共性为：多处新功能（`bugfix-987` / `feat-988`）在真实多端/窄视口/多标签/移动话题栏/跨组件缓存组合场景缺少边界闭环与统一状态守卫。

## 修复方向

单 Milestone（`M1-web-mobile-ux-fixes`）全量修复上述 16 项缺陷，补齐对应单元测试与隔离实栈真实浏览器（桌面 `1440×900` + 移动 `390×844`）旅程验收与录屏。

## 验收标准

### Requirement: Web / Desktop 输入栏 Slash 与失败重编行为准确无破坏
#### Scenario: 在线 Agent 会话中 `/stop`、`/new`、`/compact` 去重且不破坏前导 `@` 或词尾
- **GIVEN** 群聊或私聊接入了上报内建命令的在线 Agent
- **WHEN** 用户输入 `/`、`@张小明 /eff`、光标置于 `/ef|fort high` 中间选 `/effort`，或输入 `@AgentA /`、`@AgentA /stop`
- **THEN** `/stop`、`/new`、`/compact` 仅各出现一次；选中某 Agent 命令时不删掉 `@张小明 `，若目标 Agent 不在前导 `@` 中则在 `/` 处插入 `@目标Agent /cmd `，已在则仅补 `/cmd `；词中补全替换整个 token 不留 `fort`；`@AgentA /` 仅显示该 Agent 支持的命令与 Skill；`@AgentA /stop` 单次 Enter 即发送；`SlashPicker` 弹出/收起不引起输入框水平抖动；开关话题栏自动重算输入框高度

#### Scenario: 失败消息「重新编辑」检出 `replyTo` 冲突
- **GIVEN** 输入框正文字段为空但已挂一条引用回复 `replyTo`
- **WHEN** 用户点击失败消息的「重新编辑」
- **THEN** 弹出覆盖冲突确认弹窗，不静默丢弃原引用

### Requirement: Mobile Web 话题栏菜单可见且右键/长按回复焦点落入输入框
#### Scenario: 移动端打开话题栏后长按菜单与复制/转发提示完整可见
- **GIVEN** `390×844` 移动端视口已打开某消息的话题栏（`.chat-pane-main` 隐藏）
- **WHEN** 用户在话题栏长按消息打开操作菜单，或执行复制/转发
- **THEN** 操作菜单、复制提示与转发提示均正常可见可点，不吞掉点击

#### Scenario: 右键/长按点击「回复」或「回复话题」后焦点直达输入框
- **GIVEN** 用户在主聊天或话题栏通过右键/长按菜单点击「回复」或「回复话题」
- **WHEN** 菜单关闭
- **THEN** 焦点停留在对应主输入框或话题输入框，用户可直接键盘打字不被抢回气泡

### Requirement: Web 草稿多标签安全合并、只读态清空，侧栏置顶/搜索/时间展示一致
#### Scenario: 多标签页编辑不同会话草稿互不覆盖，会话进入只读态清空草稿
- **GIVEN** 同账号在 Tab A 与 Tab B 分别编辑会话 1 与会话 2 草稿，或某带草稿的会话转为只读（`can_write === false` 或已解散）
- **WHEN** Tab A 写入/发送草稿并触发 `storage` 事件，或会话状态更新为只读
- **THEN** Tab B 的会话 2 草稿不被覆盖清空且跨标签同步；进入只读态的会话草稿被清空、侧栏不再展示 `[草稿]`

#### Scenario: 侧栏置顶排序与图标、PA 禁止置顶、搜索防重置与本地化时间
- **GIVEN** 侧栏存在置顶普通会话、个人助手与活跃 `Cmd+K` 搜索结果
- **WHEN** 非置顶会话收到新消息、联系人轮询刷新、点击搜索清空 `×` 或切筛选 Tab，或离线缓存超过 200 条
- **THEN** 置顶普通会话始终排在非置顶会话上方并带置顶图标；`Cmd+K` 搜索中的个人助手右键不出现置顶项；联系人轮询不重置搜索结果与分页；点 `×` 或切 Tab 后输入框保持焦点可按 `Escape` 退出；中文界面昨天显示「昨天」而非 `"Yesterday"`；离线截断优先保留置顶会话

### Requirement: 历史上下文回底、平滑滚动打断恢复与窄屏底部胶囊互不遮挡
#### Scenario: 历史上下文片尾保留回底胶囊、平滑滚动被打断可恢复、未读话题胶囊按 ID 记忆且窄屏不重叠
- **GIVEN** 用户处于历史上下文模式（`onExitContext` 存在）、或上滑后点「回到底部」并在中途打断滚动、或在 375px 窄屏同时出现底部未读话题胶囊与回底胶囊、或关闭旧未读话题后再来新未读话题
- **WHEN** 相应滚动或新消息事件发生
- **THEN** 历史上下文片尾始终可点击「回到底部」退出上下文；平滑滚动仅在到达底部（或结束后核实位置）才置位近底与上报已读，中途打断不会卡死；窄屏下底部两胶囊纵向避让或截断互不遮挡；新到达的不同 `root_message_id` 未读话题正常重新弹出跳转胶囊
