# bugfix-1082 统一 DSH 与外部 CLI 的 Dreaming Work 明细投影并修复周边展示割裂

## Relations

- Related: 问题 #8

## 原始报告

用户要求：
- 统一 DSH 与外部 CLI 的 Dreaming Work 详细记录投影，并修复周边 Work 展示割裂（问题 #8）。
- 按项目 `AGENTS.md` 默认开发流程（`change-workflow`，基于 `origin/develop` 建独立 git worktree 与 change unit，走完实现、测试、审查并提 PR 到 `develop`，PR 正文按 `.github/pull_request_template.md` 用中文撰写）。

已与用户对齐的统一方案：
1. **统一 DSH 与外部 CLI 的 Dreaming Work 明细投影**：
   - 在 DSH 侧允许 `session.work.child`（及必要时的目标查询 `session.work.targets`）合法读取归属于该 root agent 的 `dreaming-*` 维护会话事件页；
   - **严格保住不变量**：`session.work.children` 仍不暴露 `dreaming-*`，不得污染普通子执行目录、前台主会话列表，也不得自激污染下一轮 Dreaming 输入；
   - 在 `packages/personal-assistant/src/knowledge.ts` 放开 `isExternalCliMainRuntime` 限制，让 DSH 与外部 CLI 走同一套 Dreaming 明细投影（工具调用、结果、推理/正文、失败/修复反馈均幂等投影到该 Dreaming turn 下，且仅在全部页可靠落盘后才封口 `host_receipt` 与 `turn_end`）；
   - 确保 DSH 的仓库校验修复反馈（`packages/dsh-integration/src/knowledge/dreaming-agent.ts:211-214`，`channel: 'dreaming-git-status'`）在 Work 中投影为清晰可读的步骤/提示，便于回放定位“为何 3 次修复后仍未 commit”。
2. **修复设置页死链按钮**：
   - `src/IM/frontend/src/features/settings/agents/agent-work-panel.tsx:907-908` 仅在支持原生轨迹（`view?.native_trajectory_supported` / DSH）时显示 `查看 Dreaming 轨迹 ↗`，外部 CLI 不再显示该死链按钮。
3. **对齐聊天侧边栏 Work 对 Dreaming 的渲染**：
   - 检查 `src/IM/frontend/src/features/chat/artifacts/sidebar-agent-work-view.tsx`（及相关 stream/test），确保 Dreaming 卡片正确显示阶段标题（提取任务摘要/整合长期记忆等）、完整内联展开工具调用/推理/修复反馈明细，并与设置页体验一致。

## 现象 / 复现

1. DSH 主引擎触发 Dreaming（`extract` / `consolidate`）后，Work 时间线仅显示 `turn_started` + `host_receipt` + `turn_end`，缺少工具调用、结果、推理/正文以及 3 次仓库校验修复反馈，无法在 Work 中定位为何未 commit。
2. 对 DSH `dreaming-*` 会话调用 `session.work.child`（或 `session.work.targets`）会抛出 `-32004 Child has no trusted Work lineage`。
3. 设置页对所有 `dreaming` 卡片无条件渲染 `查看 Dreaming 轨迹 ↗` 按钮，外部 CLI（`native_trajectory_supported: false`）点击后进入死链/不支持页面。
4. 聊天右侧栏 Work（`sidebar-agent-work-view.tsx`）把 Dreaming 轮次当作普通工作轮次渲染，缺少阶段标题、统计信息、修复反馈清晰标注与按 `native_trajectory_supported` 门控的原生轨迹入口，且历史 Dreaming 轮次默认折叠隐藏明细。

## 根因

1. `packages/personal-assistant/src/knowledge.ts:59-80` 仅对 `isExternalCliMainRuntime(agent.mainRuntime)` 调用 `projectCliDreamingEvents` 投影 Dreaming 子会话事件，DSH 主引擎被直接跳过。
2. `packages/dsh-integration/src/descendants.ts:124-125, 217-218` 仅索引 `subagent/catalog` 内的子会话；而 `dreaming-*` 维护会话有意不进入 `subagent/catalog`，因此 `session.work.child` / `session.work.targets` 无法解析其归属并抛出 `-32004`。
3. `packages/personal-assistant/src/work-projection.ts:64-76` 忽略了 `user/message` 中 `source.kind === 'nano-system'` 且 `source.channel === 'dreaming-git-status'` 的 DSH 校验修复反馈。
4. `src/IM/frontend/src/features/settings/agents/agent-work-panel.tsx:907-908` 未检查 `view?.native_trajectory_supported` 就渲染 `查看 Dreaming 轨迹 ↗`；且 `originLabel` 未区分 `dreaming-git-status`、`host_receipt` 及 Dreaming 下的系统消息。
5. `src/IM/frontend/src/features/chat/artifacts/sidebar-agent-work-view.tsx`（及 `sidebar-agent-work-stream.ts`）未复用 Dreaming 阶段标题、元信息与轨迹门控逻辑，也未将 `dreaming-git-status` / `role === 'system'` / `host_receipt` 作为带标签的清晰反馈项内联渲染。

## 多端对齐说明

`Platform-Parity-Exempt`: 本次修复仅涉及 DSH / PA 节点投影与 Web/Desktop 共享前端 Work 视图，不改动 `packages/product-contracts` 或 IM 服务端接口；Desktop (macOS / Windows) WebView 与 Web 共享 `src/IM/frontend/src`，Node (macOS / Windows / Linux) 共享 `packages/dsh-integration` 与 `packages/personal-assistant`；iOS 原生 `AgentWorkView.swift` 不展示 Dreaming 明细卡片或原生轨迹跳转按钮，仅读取现有 `maintenance_stage` 字段。

## 本次审查安排

- 独立只读 `research` subagent 执行 `change-code-review`：逐文件核对 `origin/develop...HEAD` diff，重点确认 `dreaming-*` 不污染 `session.work.children` / `subagent/catalog` / 下一轮 Dreaming 输入、跨 root 越权仍返回 `-32004`、分页与失败暂缓封口幂等性、`dreaming-git-status` 与 `host_receipt` 不重复、`native_trajectory_supported` 门控 fail-closed 以及设置页/侧边栏展示与测试覆盖。

## 修复

- **DSH `dreaming-*` 维护会话只读授权与隔离**：
  - `packages/dsh-integration/src/knowledge/dreaming.ts`：新增 O(1) 的 `maintenanceChild(rootSessionId, childSessionId)`，校验 `dreaming-` 前缀、`run.childSessionId === childSessionId` 与 `run.rootSessionId === rootSessionId`。
  - `packages/dsh-integration/src/descendants.ts`：新增可选 `resolveMaintenance` 与独立内存缓存 `maintenanceCuts`（并在 `forget()` 中清理），在 `targets()` 与 `eventPage()` 中为归属该 `root` 且通过 `assertMaintenanceHeader`（`parentSession === root`、`origin === 'subagent'`、`inheritedEventCount === 0`）校验的 `dreaming-*` 提供按需分页读取；不写入 `edges`、`owners`、`catalogs`、`descendantDomain` 或 `subagent/catalog`，严守 `session.work.children` 隔离。
  - `packages/dsh-integration/src/index.ts`：注入 `child.startsWith('dreaming-')` 短路解析器到 `DescendantReader`，避免无关未知子 ID 阻塞等待 `nanoKnowledge`。
- **统一 DSH 与外部 CLI 的 Dreaming 明细投影**：
  - `packages/personal-assistant/src/knowledge.ts`：移除 `isExternalCliMainRuntime` 门控并重命名 `projectDreamingEvents`，让 DSH 与外部 CLI 共用同一分页幂等投影（`childSynced` 默认 `false`，仅全部页可靠落盘后才封口 `host_receipt` 与 `turn_end`）；当 `attempt.turn` 在当前页结束或到达末页时即刻发出对应 `modelRuns` 失败提示并按 `event_id` 去重，避免多轮分页时后续页省略前序轮 `modelRuns` 导致失败丢失。
  - `packages/personal-assistant/src/work-projection.ts`：将 DSH `user/message`（`source.kind === 'nano-system'` 且 `source.channel === 'dreaming-git-status'`）投影为 `role: 'system'`、`source_kind: 'dreaming-git-status'` 消息（保留 `source.messageId` 幂等键），继续忽略原始 `dreaming`/`dreaming-extraction` prompt 与重复 `dreaming-receipt`。
- **设置页死链修复与聊天右侧栏 Dreaming 体验对齐**：
  - `src/IM/frontend/src/features/settings/agents/agent-work-presenters.tsx`：抽离共享 `isDreamingTurn` 与 `dreamingTurnTitle` 辅助函数（`origin` 接受 `unknown`）。
  - `src/IM/frontend/src/features/settings/agents/agent-work-panel.tsx`：严格按 `view?.native_trajectory_supported === true`（fail-closed）门控 `查看 Dreaming 轨迹 ↗`；补充 `校验修复反馈`、`结果回执` 与 Dreaming `系统消息`/`任务输入` 标签。
  - `src/IM/frontend/src/features/chat/artifacts/sidebar-agent-work-view.tsx` & `sidebar-agent-work.css`：对齐阶段标题、状态徽标、工具/模型/token 元信息、按 `native_trajectory_supported === true` 门控轨迹链接、默认内联展开历史 Dreaming 明细、支持 `detail_deferred` 的 `校验修复反馈`/`系统消息` 卡片及 `结果回执`/`任务输入` 标签。
  - `src/IM/frontend/src/features/chat/artifacts/sidebar-agent-work-stream.ts`：实时 `turn_end` 事件同步保留 `model_id`，并在 `origin === 'dreaming'` 时按安全非负整数与枚举守卫保留 `tool_count` 与 `model_request_state`。
  - `src/IM/frontend/src/i18n/zh.json` & `en.json`：补齐 `校验修复反馈` 与 `结果回执` 词条。
- **规范同步**：同步更新 `docs/specs/im/agent-work.md` 中 Dreaming Work 统一投影、`native_trajectory_supported` 门控与右侧栏对齐描述。
- **已知边界记录（后续单跟进）**：当前 `native_trajectory_supported` 来自 `WorkView` 的当前主引擎运行时；`DSH → CLI` 热切换与纯 CLI 已严格 fail-closed 隐藏死链，但 `CLI → DSH` 热切换后的历史 CLI Dreaming 轮次仍依赖后续单按会话维度下发 `native_trajectory_supported` 细化区分。

## 验证

- **构建**：`packages/product-contracts`、`packages/channels`、`packages/cli-runtime`、`packages/dsh-integration`、`packages/personal-assistant`、`apps/node` 全部 `tsc` 编译通过（Round 1 修复后再次重编 `dsh-integration`、`personal-assistant`、`apps/node` 均退出码 0）。
- **后端单测与集成测试**：
  - `packages/dsh-integration/tests/descendants.test.ts`：5/5 通过（Round 1 修复后复跑 5/5 通过，24ms；覆盖 `session.work.children` 隔离、跨 root 拒绝、非 `subagent` / 非零 `inheritedEventCount` / live header 不匹配拒绝、冷态 witness 缓存命中/失效与 `forget()`）。
  - `packages/dsh-integration/tests/dreaming-runtime.test.ts`：6/6 通过（首次全并发运行 `bounds the full first request` 3/3 通过，其余 3 项因并发超时无并发复跑 3/3 通过，验证 warm/cold `session.work.targets` 与 `session.work.child` 可读、跨 root 拒绝、`session.work.children` 仍为空）。
  - `packages/dsh-integration/tests/dreaming-incomplete-runtime.test.ts`：12/12 通过（`rollback-after-three` 验证 `session.work.children` 为空且 `session.work.child` 返回全部 3 条 `dreaming-git-status` 修复反馈；`unread-write` 无并发复跑通过）。
  - `packages/personal-assistant/tests/knowledge.test.ts`：9/9 通过（Round 1 修复后复跑 9/9 通过，287ms；覆盖 DSH 成功/3 次修复失败/过滤原始 prompt 与重复 receipt/分页瞬时失败暂缓封口/幂等/`durable: false`/停滞分页/跨页省略前序轮 `modelRuns` 不丢失败）。
  - `packages/personal-assistant/tests/node-work-store.test.ts`：6/6 通过；`global-work-recovery.test.ts`：19/19 通过；`work-sync.test.ts`：13/13 通过。
  - `apps/node/tests/work-progress.test.ts`：1/1 通过；`local-work-direct.test.ts`：5/5 通过。
- **前端测试**：
  - 将 worktree `src/IM/frontend/node_modules/@nano/product-contracts` 指向 worktree 构建产物后，串行运行 `vitest run --no-file-parallelism src/features/settings/agents/agent-work-panel.test.tsx src/features/chat/artifacts/sidebar-agent-work.test.tsx`：**64/64 通过**（`agent-work-panel.test.tsx` 57/57，`sidebar-agent-work.test.tsx` 7/7）。
  - `tsc -b` 核对本次改动前端文件零类型错误（主仓 `src/IM/frontend/node_modules` 缺少新版 `@xterm/*` 包，仅 `sidebar-terminal-runtime.ts` 报缺包，与本单无关）。
- **契约与补丁卫生**：
  - `tests/contract/test_runtime_dependency_contract.py`：16/16 通过。
  - `git diff --check`：退出码 0。
