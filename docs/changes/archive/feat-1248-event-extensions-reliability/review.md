# Review & Verification — feat-1248-event-extensions-reliability

- **Change Unit**：`feat-1248-event-extensions-reliability`
- **Reviewed HEAD**：`010f00149aa159975cbb6b17c3cb53a8e7708f60`（三组 Gate 4 Round 2 独立审查冻结提交）
- **effective_base**：`fe55f589a27eaf6eb3e480c3fef5b7e63d5ce4ef`（`origin/develop`）
- **effective_through**：`aa8f0e3f7ac37e482d6885eb71ca2558fc04fa3c`（合入 `origin/develop` 后集成提交，含 `apps/node/src/channel-host.ts` 绑定收口）
- **最终结论**：Approved

## 审查结果

| 阶段 / 编组 | 能力 / 角色 | 判断 | 关键说明 |
|---|---|---|---|
| **Gate 2** | `change-design-reviewer`（Round 2） | Approved | `0 CRITICAL / 0 WARNING`，详见同目录 `design-review.md` |
| **Gate 4 · 组 1** | `product-journey-review` + `frontend-experience-review`（Round 2） | Approved | Round 1 的 2 项阻断缺陷（受管 `poll` `Edit` 弹窗与缺失 `pollIntervalLabel`、普通提案卡丢 `说明`/重复 `名称`）与 3 项共阻断证据缺口（实时 `EventSourceServiceCard` 暂停→原位恢复、pending 确认卡 CTA、离线只读横幅与原生 iOS 模拟器实跑+录屏）全部闭环；在实跑中额外发现并修复了 `apps/im-server/src/gateway.ts` 遗漏 `event_source.service_card.upsert` 分发的真实生产缺陷（`06729b601`） |
| **Gate 4 · 组 2** | `agent-context-review`（Round 2） | Approved | Round 1 的 5 项上下文与安全门禁缺陷全部闭环（CLI `events(stage)` 诊断轮放行与 Codex 同轮 steer 染污、恢复清 `coverage_gap`、`SKILL.md` 文档化 `NANO_EVENT_DRY_RUN=1` 与工具 schema 对齐、`GlobalAgent` `acted`/`degraded` 语义）；亲读 Round 2 真实 DSH 会话（`gpt-6.2-sol` + `gpt-6-luna`）确认单次 `stage` 即通过且恢复后 `coverage_gap: null`，0 残留问题 |
| **Gate 4 · 组 3** | `change-code-review`（Round 2） | Approved | `aligned`；Round 1 的 11 项代码/架构缺陷（公平唤醒每事件 `woken_at` 标记、休眠/启动清 `last_fail_tick_at`、`fault_repair` 严限 `local_plugin`、内置 Skill 同步、孤儿包 GC 接入、`evals/pa-eval-rig.ts` await `reconcile`、`deployment-prompt.md` 表清单修正等）与 `gateway.ts` 分发修复全部验证通过，实现与 `delta-spec` 完全一致，0 遗留问题 |

## 目标分支集成检查（`origin/develop` `fe55f589a`）

- **同步范围**：从旧共同基线 `061cb7f36` 同步至 `origin/develop` `fe55f589a27eaf6eb3e480c3fef5b7e63d5ce4ef`（72 个上游提交，含 `feat-1245` Desktop OAuth 中继、`feat-1247` Agent 删除栅栏恢复与错误体验、`refactor-1246` Tiptap 输入框、`bugfix-1249` CSS 作用域门禁、`feat-1250` 全局私聊只读回查）。
- **交集与冲突处置**：
  1. `apps/im-server/src/db.ts`：保留双方全部幂等迁移（`event-extensions-reliability-v1` 与 `desktop-oauth-client-v1`）。
  2. `apps/im-server/src/event-sources.ts` & `event-source-proposals.ts`：完整保留 `feat-1247` 的 `agent_deletions` 恢复谓词 `AND (state!='failed' OR purged=1)` 与 `feat-1248` 的全部可靠性和同源修复不变量。
  3. `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`：通过 `npx tsx scripts/generate-client-contracts.ts` 重新生成以融合双方契约。
  4. `apps/node/src/main.ts`：将 `stageLocalPlugin` 绑定收口至同职责的 `apps/node/src/channel-host.ts`，保持 `main.ts` ≤ 800 行。
- **组合后补验**：6 个 TS 包与 `src/IM/frontend` 全部零错编译；后端/契约/集成单测 35/35 全绿（含 `feat-1247-config-recovery-and-deletion.test.ts` 与 `perf-1026-tool-schema-budget.test.ts`）；前端单测 22/22 全绿（含 `css-scope-contract.test.ts`、`agent-event-sources-panel.test.tsx`、`feat-1247-optimistic-and-errors.test.tsx`）；iOS HTTP 契约校验通过；三组 Gate 4 结论均保持有效。

## 跨端覆盖与留守场景说明

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| people/Web | retained | `src/IM/frontend/src/features/people/people-directory-page.test.tsx` | 本单仅改动全局模式 Agent 详情页外部事件源管理组件与聊天提案/兜底服务卡，不涉及同事通讯录与人员目录场景 |
| people/iOS | retained | `src/IM/ios/UITests/LocalFirstLaunchUITests.swift` | 本单仅改动 iOS `AgentEventSourcesView`、`ChatMessageView` 与事件流处理，不涉及同事通讯录与人员目录场景 |

## 真实端到端验证与自动化测试

### 1. 隔离真模型端到端实测（Round 1 + Round 2）
- **运行栈**：同 commit 隔离 `e2e-up.sh --profile daily`（IM Server + Web 前端 + Node Gateway + 真实 DSH 模型 `codexOAuth:gpt-6.2-sol` / `codexOAuth:gpt-6-luna` + 本地可控 Mock 上游）。
- **核心旅程全绿**：
  1. **纯大白话建监听**：用户仅发自然语言委托，真实模型加载新版 `nano-event-source-development` Skill，自主编写轻量单次 `poll.mjs`（使用 `NANO_EVENT_DRY_RUN=1`，零 workspace 代码污染），经 1 次 `events(action="stage")` 零凭据样本试跑并产出受管不可变 SHA-256 包，发出 3 行人话摘要确认卡（`类型 / 检查频率 / 说明`）；确认后真实交付新条目 `v2.5.0`。
  2. **Workspace 清空存活与在线编辑**：清空用户 workspace 后监听照常交付 `v2.6.0`；在 Web 设置页通过 `··· -> Edit` 修改轮询间隔 `15s -> 20s`（HTTP 200），保留不可变包摘要与 `runtime/entry_filename`。
  3. **真实报错自主处置**：注入上游 schema 变更（`items -> entries`），触发单次故障知情唤醒；真实模型先查 `events(sources)`、定位根因并试跑修复版（保留已编辑的 20s 间隔），直发 1 张同源修复更新确认卡；确认后恢复 `health_phase: "healthy"`、`coverage_gap: null` 并交付补收条目 `v2.8.0`。另验 HTTP 401 授权失效由 Agent 发出清晰人话私聊并附可点击 `[事件源设置页]` 站内链接；HTTP 503 瞬态重连呈现「网络重连中」且 0 内联重试按钮、0px 浮层 Toast 位移、390px 0px 横向溢出。
  4. **静音兜底服务卡原位更新与离线只读**：通过真实节点 SQLite `outbox -> WS -> IM Server` 链路验证 `EventSourceServiceCard`（`paused_error / llm_unavailable` -> 同 `card_id` & `message_id` 原位更新为 `healthy / recovered`，无重复消息、不入 Agent Inbox、零「大模型」内部词）；真实停机节点网关验证 `node_online: false` 下离线只读横幅与写操作全部禁用，重启后恢复在线。
  5. **原生 iOS 模拟器真机级实跑**：在 iPhone 17 Pro 模拟器实连隔离 IM 跑通 `NanoIMUITests/EventSourcesParityUITests/testEventSourceCardsAndSettingsParity`（21s 通过），实测私聊普通确认卡、同源修复更新卡、静音兜底服务卡与深链直达原生「外部事件源」单栏降噪视图。

### 2. 自动化测试与静态门禁
- **后端与契约测试**：
  - `packages/personal-assistant/tests/event-source-incidents.test.ts`（3/3，含 90 分钟 44 次交替错码 0 唤醒、单次故障回滚、公平配额防低序误吞、25 条重叠分页幂等去重）
  - `packages/personal-assistant/tests/event-sources.test.ts`（11/11）
  - `apps/node/tests/event-plugin-poll.test.ts`（3/3）与 `apps/node/tests/event-plugin-host.test.ts`（3/3）
  - `apps/im-server/tests/event-sources-reliability.test.ts`（2/2，覆盖 `event_source_poll_v1` 能力门禁、单调 `observed_seq`、并发 CAS、`fault_repair` 不变量与完整 `Gateway.handle()` 服务卡分发）与 `apps/im-server/tests/event-sources.test.ts`（3/3）
  - `packages/dsh-integration/tests/event-source-security-gates.test.ts`（1/1）与 `packages/cli-runtime/tests/event-source-security-gates.test.ts`（1/1）
  - `packages/dsh-integration/tests/perf-1026-tool-schema-budget.test.ts`（1/1，`events`=850 ≤ 900，`propose_event_source`=1410 ≤ 1500）
- **前端与 iOS**：
  - `src/IM/frontend/src/features/settings/agents/agent-event-sources-panel.test.tsx`（9/9）+ `npm --prefix src/IM/frontend run build`
  - `src/IM/ios/scripts/check-http-transports.py`、`src/IM/ios/scripts/tests/native-http-projections.ts`、`NanoIMTests/AgentContractsTests`（27/27）、`NanoIMUITests/EventSourcesParityUITests`（1/1）
- **工具与评测底座**：`evals/pa-eval-rig.ts` 已切换为临时 SQLite 真 `ManagedEventSources` 并确保 `reconcile` 完成后返回。

### 3. 本地留存证据与关键旅程录屏（未提交入仓）
- 录屏目录：`~/.cache/nano-evidence/journeys/feat-1248-event-extensions-reliability/`
  - `01-desktop-setup-and-repair-journey.mp4`（Web Desktop 1280×800：自然语言建源、确认生效、故障同源修复与设置页交互）
  - `02-mobile-390-responsive-cards.mp4`（Mobile 390×844：响应式卡片堆叠、单栏设置页与 0px 横向溢出）
  - `03-desktop-transient-reconnecting.mp4`（Web Desktop 1280×800：瞬态 503 重连状态无内联按钮与 0px 位移 Toast）
  - `04-ios-simulator-parity.mp4`（iPhone 17 Pro 模拟器：原生私聊提案/修复/兜底服务卡与深链「外部事件源」视图）
- Round 2 截图集：`~/.cache/nano-evidence/journeys/feat-1248-event-extensions-reliability/screenshots-r2/`（16 张，覆盖桌面/390px/iOS 全部关键状态与离线只读横幅）。

## 已知透明覆盖边界（非阻断）

1. 真实模型端到端轨迹在 **DSH 主引擎**（`codexOAuth:gpt-6.2-sol` + `codexOAuth:gpt-6-luna`）完成两轮全链路实跑并逐行核对原始出站请求；外部 CLI 主引擎（Codex / Claude Code / Antigravity）共享同一 Skill、诊断信封与工具载荷，其 CLI 宿主门禁与同轮 steer 染污由定向单元测试（`packages/cli-runtime/tests/event-source-security-gates.test.ts`）与代码审查覆盖，未在隔离环境另起外部 CLI 实模联调。
2. Desktop (macOS / Windows) 本单不修改 `apps/desktop/` Rust 宿主源码（五端矩阵标为 `shared`），共享已实测的 `src/IM/frontend` 构建产物与既有通知/OAuth 宿主能力。
3. 英文界面下服务端生成的普通提案 `summary_items` 键名沿用中文（`类型 / 检查频率 / 说明`），属非阻断国际化细节。
