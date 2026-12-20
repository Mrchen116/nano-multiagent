# perf-1053: Web 聊天流式渲染记忆化、产物提取缓存与后台轮询收敛

## Relations

- Depends on: 无
- Blocks: 无
- Related: 客户端性能审计 `WEB-6`、`WEB-7`、`WEB-8`（iOS 原生端对应优化由独立单元 `perf-1051` 承接）

## 原始诉求

> 修复 Web IM 与 Desktop WebView 三项高频渲染与轮询开销（`WEB-6`、`WEB-7`、`WEB-8`）：
> 1. `WEB-6`：`MessagePane` 顶层订阅 `useComposerDraft` 且派生时间线集合未记忆化、`MessageBubble` 未使用 `React.memo` 并接收内联对象/闭包属性，导致输入框每次按键和每次流式 token 增量都重渲染全会话所有历史消息气泡；
> 2. `WEB-7`：`extractConversationArtifacts` 在每次流式 token 增量时全量重扫整个会话历史 Markdown（`FILE_URL_RE`）与工具调用路径（`O(K * S)`）；
> 3. `WEB-8`：`ThreadColumn` 未记忆化 `data.items`，每次话题草稿按键都触发 `reconcileConfirmedMessages`；同时 `personal-agent-entry.tsx`、`chat-workspace-page.tsx` 与 `models-page.tsx` 在设置已完成或后台隐藏标签页中持续每 3–5 秒固定轮询 `/im/v1/personal-agent` 或 `/im/v1/onboarding`。

## 澄清记录

- Q1: 本次性能优化是否改变聊天时间线分组、引用跳转、快捷 `@` 提及、工作台产物去重顺序、话题回复分页或个人助手/模型页的异常恢复行为？
  A: 不改变任何用户可见功能与交互语义；所有优化必须保持消息展示、草稿输入、产物列表逆序去重、WebSocket 实时状态同步以及创建中/异常时的快速恢复轮询完全一致。

## 现状痛点

基于 `origin/develop`（`773e252c16f0a97f12421c27328f0bc380b24c0d`，Node v24.22.1，macOS arm64）取证与基准测量：

1. **按键与流式增量触发全会话气泡重渲染（`WEB-6`）**：
   - `src/IM/frontend/src/features/chat/components/message-pane.tsx` 在顶层调用 `useComposerDraft(composerSnapshots, conversation.id)`，且每次渲染无缓存计算 `timelineTimeDividers`、`topics`、`missingRoots`、`anchoredMessageIds`、`submittedMessages`、`replacedIds` 并在 `rows.map` 内重复执行 `formatHM`；`MessageBubble` 未包裹 `React.memo` 且接收每次新建的 `avatar`、`threadEntry`、`onQuickMentionSender`、`onInteractionSend`、`historyProcess` 等引用。
   - 在 40 条消息的会话中，输入框连续输入 12 个字符会触发 **480 次** `MessageBubble` 渲染与 **12 次** `timelineTimeDividers` 全量扫描；末尾流式消息连续到达 15 次 token 增量会触发 **600 次** `MessageBubble` 渲染（39 条已定稿历史消息被无意义重绘 585 次）。
2. **流式增量期间全量重扫历史产物（`WEB-7`）**：
   - `src/IM/frontend/src/features/chat/chat-workspace-page.tsx` 在每次流式 `text_delta` / `thinking_delta` 更新 `displayedTimeline` 数组引用时重新调用 `extractConversationArtifacts`（`artifact-inventory.ts`），对全部历史消息重复执行 `FILE_URL_RE` 正则扫描、`extractToolPaths` 与 `canonicalArtifactKey`。
   - 在 60 条历史消息（每条含 1 个附件、1 个 `file://` 链接与 1 个工具路径，共 180 项历史产物）加 1 条流式消息的会话中，25 次 token 增量会触发 **4,525 次**产物键归一化与提取扫描（即便文件工作台处于关闭状态）。
3. **话题草稿按键重跑乐观对账与静置/后台固定轮询（`WEB-8`）**：
   - `src/IM/frontend/src/features/chat/components/thread-column.tsx` 通过未记忆化 IIFE 计算 `data`，每次渲染生成新 `data.items` 数组，导致话题输入框每输入 1 个字符都触发 `useEffect` 执行 `reconcileConfirmedMessages`（14 次按键触发 **14 次**对账）。
   - `personal-agent-entry.tsx`（每 3s，20 次/分钟）与 `chat-workspace-page.tsx`（每 5s，12 次/分钟）在个人助手已处于 `active` 正常态或无创建任务时仍永久轮询 `/im/v1/personal-agent`（且 `personal-agent-entry.tsx` 未按 `document.visibilityState` 门控后台标签页）；`models-page.tsx` 在标签页隐藏（`visibilityState !== 'visible'`）时仍每 3s（20 次/分钟）轮询 `/im/v1/onboarding`。

## 目标状态

1. **`WEB-6`**：将主输入框草稿状态订阅下沉至独立子组件 `MessagePaneComposerHost`（空会话引导仅订阅布尔选择器），记忆化派生时间线集合并包裹 `React.memo(MessageBubble)` + 稳定属性引用：40 条消息会话中输入 12 次字符触发 **0 次** `MessageBubble` 重渲染与 **0 次** `timelineTimeDividers` 重算；15 次流式 token 增量仅重渲染末尾 1 条流式消息（**15 次** vs 基线 **600 次**，历史消息 **0 次**重渲染）。
2. **`WEB-7`**：在 `artifact-inventory.ts` 中按 `Message` 对象与内容字段缓存单条消息的提取结果（`WeakMap<Message, MessageArtifactCacheEntry>`），并在 `chat-workspace-page.tsx` 稳定 `localAgentIds` 与 `displayConversation?.id` 依赖：同口径 60 条历史消息 + 25 次流式 token 增量期间，历史消息重复提取降为 **0 次**（总 `canonicalArtifactKey` 调用从 **4,525 次**降至 **25 次**）。
3. **`WEB-8`**：稳定 `ThreadColumn` 的历史分页数组与 `data` `useMemo`，使话题输入按键期间 `reconcileConfirmedMessages` 触发 **0 次**；`usePersonalAgentEntry` 与 `ChatWorkspacePage` 在个人助手已激活健康或无创建进行中时将空闲轮询降至 **0 次/分钟**（仅在 `creation` 进行中、`binding.status` 为 `pending`/`unavailable` 或请求出错且页面可见时保持 3s/5s 快速恢复轮询，日常状态变更由既有 WebSocket `contacts.changed` / `agent.status_changed` 与变更失效驱动）；`ModelsPage` 在 `document.visibilityState !== 'visible'` 时停止 3s 轮询（**0 次/分钟**），切回前台自动恢复。

## 用户侧验收标准（不变性）

现在用户在 Web IM 与桌面客户端中进行日常聊天、观看 Agent 流式回复、输入草稿、查看会话文件工作台、在话题侧栏回复，以及在助手目录与模型设置页查看个人助手与电脑连接状态；优化后所有可见交互与实时更新行为均与变更前保持一致，且长会话输入与流式输出明显更顺滑、后台静置无多余请求。

### Requirement: 主会话草稿输入与流式消息展示保持一致

#### Scenario: 长会话中输入草稿与接收流式回复
- **GIVEN** 用户打开一个包含多条历史消息、时间分隔线、引用回复、群快捷 `@` 发送者按钮与话题入口的会话
- **WHEN** 用户在底部输入框连续输入文本、添加/移除待发附件，或 Agent 正在高频推送流式回复增量
- **THEN** 输入框草稿即时响应、流式回复逐帧刷新，历史消息气泡的头像名片触发、快捷 `@`、引用跳转、消息菜单与话题展开状态与变更前一致

### Requirement: 会话文件与产物清单逆序去重保持一致

#### Scenario: 流式输出与工具调用新增文件链接
- **GIVEN** 会话历史与当前流式消息中包含 IM 附件、本地工作区 `file://` 链接与工具调用文件路径
- **WHEN** 流式消息持续追加内容或完成新工具调用
- **THEN** 会话文件工作台展示的产物集合、按最新出现优先的逆序排列以及跨消息同键去重结果与变更前一致

### Requirement: 话题侧栏输入及个人助手与电脑状态感知保持一致

#### Scenario: 话题侧栏草稿输入与新回复对账
- **GIVEN** 用户在已打开的话题侧栏中输入草稿并发送或接收新回复
- **WHEN** 用户连续编辑话题输入框文本，随后新回复到达或乐观发送确认
- **THEN** 草稿编辑流畅不丢失，新回复到达时乐观消息正常消重合并，与变更前一致

#### Scenario: 个人助手创建恢复、状态更新与模型页前后台切换
- **GIVEN** 用户访问聊天页、助手列表/远程访问页或模型设置页
- **WHEN** 个人助手处于创建中、`pending`/`unavailable` 或请求失败后恢复，或用户在后台隐藏标签页与前台可见态之间切换
- **THEN** 创建中与异常态在前台按原 3s/5s 周期自动轮询收敛，正常态通过实时事件与操作刷新即时反映变化，隐藏标签页切回前台后正常恢复状态同步，与变更前一致

## 影响范围

- `src/IM/frontend/src/features/chat/components/message-pane.tsx`
- `src/IM/frontend/src/features/chat/artifacts/artifact-inventory.ts`
- `src/IM/frontend/src/features/chat/chat-workspace-page.tsx`
- `src/IM/frontend/src/features/chat/components/thread-column.tsx`
- `src/IM/frontend/src/features/settings/agents/personal-agent-entry.tsx`
- `src/IM/frontend/src/features/settings/models/models-page.tsx`
- `src/IM/frontend/src/features/chat/streaming-render-and-polling.test.tsx`

不触及 `packages/product-contracts`、`apps/im-server`、`apps/desktop`、`apps/node` 或 `src/IM/ios`。

## 迁移与回滚策略

纯 Web 前端组件渲染记忆化、内存 `WeakMap` 缓存与 TanStack Query `refetchInterval` 条件收敛，无持久化存储格式或服务端 API 变更；如发现任何边缘状态刷新遗漏，可直接回滚本单元提交。
