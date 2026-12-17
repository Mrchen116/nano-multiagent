# Gate 4 Review — feat-989-unified-agent-status

## 范围与版本

- **Change Unit**: `feat-989-unified-agent-status`
- **Branch**: `unit/feat-989-unified-agent-status`
- **Reviewed HEAD**: `4d80041b5072347683cfc09ffd4b3e678a6daddd`（独立 Gate 4 审查冻结提交 `33d33501a1838e3d8c9326f2e6c31064a32a7387`；Warning 修复提交 `e42142de4`；基线同步合并提交 `4d80041b5`）
- **Target Base**: `021213f74bdc2ed933baa5bbb5559a1ff1324628`（`origin/develop`，包含已归档的 `feat-986-task-notices-inbox` 与 `feat-988-multiplatform-chat-ux-polish`）
- **Overall Verdict**: `Approved`

## 审查结果

| 编组 | 审查能力 | 判断 | 核心证据与结论摘要 |
|---|---|---|---|
| G1 | `change-code-review` | `pass` | 单一状态优先级契约（`deleted > disabled > stopping > offline > degraded > online`）、跨端 12 条黄金测试向量及 iOS tracked symlink、代码生成产物（Swift / Rust / JS）、IM 服务端全 6 组出口投影与重连回放、Web/Desktop 与 iOS 全页面收口、静态防回归守卫均已完整闭环；Gate 4 提出的一处次级缓存/聊天气泡同 revision 竞态 Warning 已在 `e42142de4` 补齐。 |
| G1 | `frontend-experience-review` | `pass` | 实看 Web 桌面视口（`00-agent-detail-online.png` 至 `07-people-dot-free.png`）与 iOS 独立模拟器（`ios-01-agents-online.png` 至 `ios-07-agent-overview-reenabled.png`）真机/浏览器实拍画面：停用/停用中绿点立即熄灭、已停用统一中性灰标签、宿主机连通性独立标注「设备在线」、WorkPulse/工作行切中性灰「已停用」、`/people` 保持无圆点、无同屏矛盾或误导用色。 |
| G1 | `product-journey-review` | `pass` | 在隔离 E2E 栈上完成 Web 真实浏览器与 iOS 独立模拟器端到端旅程验证：在线健康 → 顶栏刹车停用 → 详情/侧栏/聊天列表/聊天顶栏/统一身份名片/新建群聊同步熄灭绿点并展示中性灰「已停用」 → 停用期间发消息不出现「等待对方接收…」 → 一键重新启用后全页面无刷新恢复绿点；已保存 1440×900 Web 旅程录屏（`feat-989-web-status-journey.mp4`）。 |
| G1 | `delta-spec` 校对 | `aligned` | `specs/im/agents-nodes.md`、`specs/im/web-chat-ux.md`、`specs/im/ios-client.md` 共 7 条 `MODIFIED` Requirement 标题与既有规范完全一致、保留全部既有条款，并与最终实现严格一致。 |

## 问题与关闭

- **[WARNING · 已关闭]** 次级实时监听器同 revision 乱序保护（`src/IM/frontend/src/features/chat/agent-status-cache.ts`、`src/IM/ios/NanoIM/Features/Agents/AgentLifecycleView.swift` `AgentLifecycleChatNotice`）：原实现仅按 `revision` 比较且 `public-agents` / `chat-work-activity` 未拦 `disabled -> stopping` 回退。已在 `e42142de4` 统一按 `(revision, applied_revision, confirmed_at)` 单调比较并在次级缓存补齐防回退守卫。
- **[CRITICAL]** 无。

## 集成检查（同步 `origin/develop`）

- **目标基线增量**：自原分叉点 `e755ad534` 到 `021213f74` 期间合入了 `feat-986-task-notices-inbox` 与 `feat-988-multiplatform-chat-ux-polish`。
- **冲突与业务交集核对**：
  - `apps/im-server/src/work.ts`：保留 `origin/develop` 的 `projectFailureNoticeForPeerAgent` 导入与本 unit 的 `readAgentStatusSignals` 统一投影。
  - `src/IM/frontend/src/features/chat/{chat-workspace-page.tsx,components/conversation-sidebar.tsx,components/personal-agent-entry.tsx}`：同时保留 `feat-988` 的 `[草稿]` 预览、右键置顶/静音/标为已读与 `Cmd+K` 键盘高亮，以及 `feat-989` 的统一 `displayStatus` / `disabled` / `agentDisabled` 状态呈现与实时缓存联动。
  - `src/IM/ios/NanoIM/Features/Chat/ChatListView.swift`：同时保留 `feat-988` 的 `ChatRowActions(..., markRead: markAllRead)` 与 `feat-989` 的 `personalDisplayStatus(...)` 统一状态渲染。
  - `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`：合并后重新执行 `pnpm --filter @nano/product-contracts build && pnpm exec tsx scripts/generate-client-contracts.ts` 全量生成，与 Swift/Rust 契约完全一致。
  - `docs/specs/im/{agents-nodes,web-chat-ux,ios-client,spec}.md`：基于合并后的最新规范归并本 unit 的 7 条 `MODIFIED` Requirement，保留 `feat-986` / `feat-988` 全部新增条款。
- **合并后补验**：
  - `@nano/product-contracts` build & test、`@nano/im-server` build & 53 项核心测试、`pytest tests/contract/test_client_contract_parity.py`（11/11）全绿。
  - Web `tsc -b --noEmit` 与 Vitest（涵盖 `feat-988` 草稿/侧栏导航回归与 `feat-989` 状态统一/生命周期/WS 缓存单测）全绿。
  - iOS `AgentStatusParityTests`（含共享黄金向量与同 revision 竞态保护）全绿。
  - Desktop `cargo check` 通过。

## 流程收口

- **最终结论**: `Approved`
- **开放问题**: 无
- **增量归并**: 已将 `specs/im/{agents-nodes,web-chat-ux,ios-client}.md` 归并至 `docs/specs/im/`，并归档至 `docs/changes/archive/feat-989-unified-agent-status/`。
