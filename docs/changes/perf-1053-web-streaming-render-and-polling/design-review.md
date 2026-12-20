# perf-1053: Web 聊天流式渲染记忆化、产物提取缓存与后台轮询收敛 — 设计评审

## Round 1

- **Reviewer**: `pr-reviewer-ui` (`change-design-reviewer` + `performance-review`)
- **Target**: `docs/changes/perf-1053-web-streaming-render-and-polling/{motivation.md,design.md}` @ `ed8fade7fa09aef82ef58c194d2d411045263d91`
- **review_mode**: `full`
- **mode_reason**: R1 首次独立设计评审，完整核对现状瓶颈取证、关键决策、实时状态不变量、五端对齐矩阵、审查安排与契约边界。
- **started_at**: `2026-12-20T17:36:20Z`
- **completed_at**: `2026-12-20T17:40:00Z`
- **duration**: `3m40s`

### Verdict

Approved (0 CRITICAL, 0 WARNING)

### Coverage 与证据

1. **组装落点与性能机制核实**：
   - `WEB-6`：`MessagePane` 以布尔选择器 `useSyncExternalStore` 供空会话引导判断并将完整草稿订阅下沉至 `MessagePaneComposerHost`，配合派生时间线集合 `useMemo`、`React.memo(MessageBubble)` 与 ref 稳定的回调透传，同时消除打字按键与 20–60 Hz 流式增量对历史气泡的无效重绘，且 `commit`/`sendSticker`/`uploadFiles`/`removeUpload`/`registerComposerBridge` 均经 `readDraft` 读取最新快照无闭包陈旧风险。
   - `WEB-7`：`artifact-inventory.ts` 使用 `WeakMap<Message, MessageArtifactCacheEntry>` 叠加 `(content, tool_calls, attachments, conversationId, includeDesktopWorkspace, ownerAgentId)` 引用校验，保持逆序去重语义等价且自动随消息淘汰 GC。
   - `WEB-8`：`ThreadColumn` 稳定 `pages` 与 `data` `useMemo`；独立核实 `contact-updates.ts:9` 与 `agent-status-cache.ts:185-198` 在 `contacts.changed` / `agent.status_changed` 时实时失效或将异常 PA 置为 `unavailable`（从而自动重新激活 `personalAgentRefetchInterval` 3s/5s 恢复轮询），结合 `visibilitychange` 前后台门控实现零漏刷收敛。
2. **五端矩阵、门禁与契约一致性**：
   - `## 五端对齐矩阵`（`Web: native-sync`，`Desktop (macOS)` / `Desktop (Windows): shared`，`iOS` / `Node: platform-exempt`）通过 `docs_check.py` 与 `check_platform_parity.py`；不触及 `FRONTEND_CORE_SHARED_FILES`，`check_desktop_acceptance.py` 涉及操作为无；`no spec delta` 与 `不录` 录屏判断准确。

### Issues

无（0 CRITICAL, 0 WARNING）。

### Recommendations

无。
