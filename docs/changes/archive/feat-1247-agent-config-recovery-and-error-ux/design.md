# feat-1247: 助手配置异常态、删除围栏恢复、开关即时反馈与报错归因体验对齐 — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

- **共享契约与公共工具（`packages/product-contracts/`）**：
  - `src/agent-deletion.ts`、`src/im-settings-http.ts`、`src/im-gateway-inputs.ts`、`src/im-chat-frames.ts`、`src/runtime-control-rpc.ts`：删除状态视图（`has_pending_config`、`purged`、`failure_stage`）、非阻断失败清除端点（`DELETE /deletion`）、上报字段、孤儿半删上报帧（`agent.deletion.orphan_incomplete`）、注册 ACK（`known_deletion_agent_ids`）与运行时回滚 RPC（`agent.deletion.rollback`）；同步生成客户端契约产物（含 `GeneratedContracts.swift`）。
  - 跨 OS 路径归一化工具（基于驱动器/UNC 形态而不依赖宿主 `process.platform`，同时支持 Linux IM 比对 Windows 节点路径）。
- **DSH 删除集成（`packages/dsh-integration/`）**：
  - `src/agent-deletion.ts`：`SessionDeletion` 的 `history()`、`plan()`、`purge()`、`owners` 持久化表（新增 `purged` 标记）与 `rollback()`。
  - `src/dormant-deletion-owners.ts` & `src/client.ts`：不依赖 `@deepseek-ai/*` 运行时的纯文件级休眠孤儿对账辅助 `reconcileDormantDeletionOwners()`，通过 `@nano/dsh-integration/client` 导出供 `apps/node` 调用（严格遵守 `apps/node` 仅 import `@nano/dsh-integration/client` 的架构边界）。
  - `src/index.ts`：暴露 runtime RPC `agent.deletion.rollback`。
  - `src/fs-retry.ts`：扩展 Windows `renameWithRetry` 重试窗口，降低杀毒/索引器干扰下的 `purge` 偶发 `EPERM`。
- **Node 节点运行与配置/删除控制面（`apps/node/`）**：
  - `src/agent-deletion.ts`：`AgentDeletionLedger`（新增 `entries()`、`remove()`）与 `NodeAgentDeletions` 两阶段状态机（未动数据失败回滚 vs 已动数据锁定）。
  - `src/agent-lifecycle-host.ts`：将 `localWorkHub.revokeAgent` 从 `plan()` 移至 `purge()` 入口；补齐 `rollback` 回调、`finalize()` 前幂等关闭 Agent 私有目录句柄（`hostScheduler`、`cliMainRuntime` `detachHome`、`handoffStore`、`HostEventLedger`）及上报 `purged` / `failure_stage`。
  - `src/relay-session.ts`、`src/runtime-hosts.ts`、`src/runtime-partitions.ts`：在收到 `node.register` ACK 后、`runtime.start()` 之前执行孤儿围栏对账（并兼容已热运行分区的免重启解锁及 `dormant` 懒分区不误拉起 DSH）；补齐目录创建。
  - `src/agent-configuration-service.ts`：第 251 行删除围栏拒单改为带 `error_code`（`agent_deletion_cleanup_incomplete` / `agent_deletion_requested`）的结构化错误。
  - `src/configuration.ts` & `src/platform-io.ts`：`removeAgent()`、`removeDirectorySafely()`、目录补齐辅助与扩展 Windows `renameWithRetry()`（8 次退避，总计约 6.4s）。
- **IM 中心服务（`apps/im-server/`）**：
  - `src/schema.sql` & `src/db.ts`：`agent_deletions` 新增 `purged`、`failure_stage`、`auto_stopped` 三列及存量库幂等迁移（历史 `deleting`/`deleted`/`failed` 保守置 `purged=1`）。
  - `src/agent-deletion.ts`：统一阻断判断辅助 `hasBlockingAgentDeletion()`、`BLOCKING_AGENT_DELETION_SQL`、两阶段 `reportAgentDeletion()`、未动数据失败自动恢复 `agent_lifecycle`、`DELETE /deletion` 清除非阻断失败、`POST /deletion/retry` 区分非阻断重验与半删直发清理、待确认安全范围直删预检与 `ConfigOperations.serialized` 串行接入。
  - IM 全仓 `agent_deletions` 阻断查询替换：`src/control.ts`、`src/agent-lifecycle.ts`、`src/work.ts`、`src/trajectory.ts`、`src/channels.ts`、`src/event-sources.ts`、`src/personal-agent-management.ts`、`src/event-source-proposals.ts`、`src/identity.ts`、`src/gateway-registration.ts`、`src/personal-node-management.ts`、`src/identity-routes.ts`、`src/work-records.ts`、`src/personal-agent-creation.ts`。
  - `src/control.ts` & `src/control-routes.ts`：`gateway_applied` 迁移路径防倒灌安全收敛、`workspace_is_default == null` 兼容、`safeRejections` 新增删除错误码、`diffPendingConfigKeys()` 主动作 `'main_runtime'` 与抑制附带 `plugin_management`、以及 `pending_operation` 冷缓存能力基线回退。
  - `src/gateway-registration.ts` & `src/gateway.ts`：注册 ACK 下发 `known_deletion_agent_ids` 与接收 `agent.deletion.orphan_incomplete`。
- **Web / Desktop 共享前端（`src/IM/frontend/src/features/settings/agents/`）**：
  - `agent-config-errors.ts`（新增共享映射）：结构化配置错误人话映射、诊断折叠数据模型与删除跳转提示。
  - `agent-capability-queue-store.ts`、`agent-behavior-fields.tsx`、`use-agent-settings-state.ts`、`agent-detail-page.tsx`：Feature 开关（含自动化页 `cron-enabled-toggle`）Optimistic UI、同 `targetKey` 同步中反拨防回跳与晚到失败静默清理、冷缓存基线解锁、底栏主动作报错与诊断折叠。
  - `agent-config-toast-store.ts`、`agent-config-toast-host.tsx`、`runtime-verification.tsx`、`agent-deletion.tsx`：Toast 全设置页自回显抑制与主动作排序、删除预检/待确认直删提示、非阻断失败横幅（重试 + 关闭）与半删仅重试横幅。
- **原生 iOS 客户端（`src/IM/ios/NanoIM/`）**：
  - `Features/Agents/AgentCapabilityQueueStore.swift`、`AgentConfigView.swift`、`AgentLifecycleView.swift`、`RuntimeVerification.swift`、`AgentModels.swift`：同步等待态开关（含定时/工具/技能）可反拨与防回跳、结构化错误人话映射与 `DisclosureGroup` 诊断折叠、待确认直删与两阶段删除横幅/关闭操作。
  - `App/NanoIMApp.swift`：同步 `.crewdenAgentConfigUpdated` 后台通知横幅（`formatConfigChangedSummary` 主动作优先、读取 `error_code` 并经人话映射呈现、不裸露英文 `eventMessage`）。

### 既有约束

- **架构边界（`AGENTS.md` / `SPEC.md`）**：
  - `apps/node` 仅经 `@nano/dsh-integration/client` 管理执行子进程与调用无运行时依赖的公开 client 辅助（不直接 import `@nano/dsh-integration` 运行时入口）；PA / Channels / IM 不 import DSH。
  - 删除契约与 `agent_deletions` 不可在未确认停止或无 witness 时删除专用工作区；默认不勾选专用工作区。
  - 零 LLM API 节点在无 DSH 活跃 Agent 时保持 `dormant` 懒分区态；孤儿对账不得为无 DSH 活跃 Agent 的节点无故拉起 DSH 子进程。
  - 共享契约变更须重新生成客户端契约并通过 `test_client_contract_parity.py` 与 `check_platform_parity.py`。
- **安全与体验底线（`spec.md`）**：
  - 未动数据前失败必须自动回滚围栏并恢复原运行态（免重启恢复聊天与保存）；已进入破坏性清理后失败（`purged === true`）禁止恢复使用，仅引导重试完成清理。
  - `runtimeRecoveryReason(code)` 摘要文案不将未映射的原始私有异常直接拼入主标题，原始技术细节统一折叠于可展开诊断区域。

### 可复用能力

- **继续使用并扩展**：
  - `packages/cli-runtime/src/knowledge/role-document.ts` 与 `packages/dsh-integration/src/knowledge/role-document.ts` 的 `sameCanonicalPath` 思路：抽取跨 OS 路径归一化与祖先 `realpath` 回溯辅助，避免三处各自实现规则漂移。
  - `apps/node/src/platform-io.ts` 与 `packages/dsh-integration/src/fs-retry.ts` 的 `renameWithRetry`：统一扩展 Windows `EPERM`/`EBUSY`/`EACCES` 退避重试预算。
  - `agent-capability-queue-store.ts` 与 `AgentCapabilityQueueStore.swift`：在既有 FIFO 乐观投影与单调 `profile_version` 保护上增加 `itemId`、允许等待态反拨与迟到旧项精准结算。
  - `apps/im-server/src/control.ts` 的 `ConfigOperations.serialized`、`safeRejections`、`readLiveConfig`、`convergeAgentProfileFromNode`：直接复用做待确认直删串行锁、错误码放行与实时配置收敛。
  - `apps/im-server/src/db.ts` 的 `migrate()` 与 `addColumn()`：复用做 `agent_deletions` 存量库幂等升级。
- **不使用 / 不新建**：
  - 不新建独立“状态修复向导页”；全部就地集成在既有助手设置页、能力卡片与删除横幅中。
  - 不修改随包内置 Skill（经核对 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md` 与 `nano-agent-management/SKILL.md`，本次无工具 schema 或模型决策提示变更，无需 `agent-context-review`）。

### 相关历史

- `feat-1216-agent-deletion-ux-and-pa-deletion`：建立一键停止并删除流程与横幅，但保留了 `POST /deletion` 对未决配置的无条件 `409`、未区分 `purged` 两阶段，且将 `Boolean(view.operation)` 视作全页锁。
- `feat-1135`：建立能力开关即时提交队列与后台 Toast，但保留了 `waiting_idle`/`verifying` 态单开关 `disabled`、冷缓存整片锁死、Toast 仅抑制 `abilities`/`automation` 且优先取 `feature:` 标题、iOS `NanoIMApp.swift` 直接暴露英文 `eventMessage` 等缺口。
- `bugfix-1217`：完善部分设置等待提示，未触及 DSH `cwd` 字符串比对、围栏回滚与 `gateway_applied` 迁移路径收敛。

## 架构总览

```mermaid
flowchart LR
  subgraph Client["Web / Desktop / iOS"]
    UI["Settings & Abilities & Automation UI\n(Optimistic Queue + Error Formatter +\nCollapsible Diagnostics)"]
    DEL_UI["Deletion Dialog & Banner\n(Blocking vs Non-blocking +\nDismiss / Retry)"]
    TOAST["Web Toast & iOS NanoIMApp Banner\n(Main-Action Priority + Self-Echo Suppress)"]
  end

  subgraph IM["apps/im-server"]
    CTRL["control.ts & control-routes.ts\n(Non-clobber Migration Converge +\nStructured safeRejections +\nCold-Cache Baseline)"]
    IM_DEL["agent-deletion.ts + db.ts\n(serialized Safe-Scope Delete +\npurged/stage/auto_stopped +\nShared Blocking Helper)"]
    REG["gateway-registration.ts & gateway.ts\n(known_deletion_agent_ids +\norphan_incomplete)"]
  end

  subgraph Node["apps/node + dsh-integration"]
    CFG["agent-configuration-service.ts\n(Structured error_code)"]
    NDEL["NodeAgentDeletions + Ledger\n(Pre-start Orphan Reconcile +\nPre-purge Rollback + Win EPERM)"]
    DSH["SessionDeletion\n(realpath cwd Match +\nPersistent purged Flag + Rollback)"]
  end

  UI -->|"PATCH /config"| CTRL
  DEL_UI -->|"GET/POST/DELETE /deletion"| IM_DEL
  CTRL -->|"agent.config.apply"| CFG
  CTRL -->|"agent.config.updated"| TOAST
  IM_DEL -->|"agent.deletion.apply"| NDEL
  REG <-->|"known_deletion_agent_ids / orphan_incomplete"| NDEL
  NDEL -->|"plan / purge / rollback"| DSH
```

**Before vs After**：
- **Before**：DSH 与 IM 用裸字符串比对工作区路径；删除任一阶段失败均锁死节点账本、DSH 围栏、IM `agent_deletions` 与 `agent_lifecycle`；节点拒单抛裸英文 `Error`；切引擎附带移除 `plugin_management` 抢占 Web/iOS 通知主语；等待态与冷缓存锁死能力开关。
- **After**：路径比对统一跨 OS 归一化 + 祖先 `realpath` 回溯；删除按 `purged` 两阶段收口——未动数据失败自动回滚节点/DSH 围栏并按 `auto_stopped` 恢复 `agent_lifecycle`，IM 记为非阻断失败行并解锁全页、支持重试或关闭；已动数据失败锁定半删态仅允许重试清理（绕过 `stopping` 直发清理）；节点在 `runtime.start()` 前按 `known_deletion_agent_ids` 对账孤儿围栏且不误唤 `dormant` DSH；配置迁移恢复以实时节点为准绝不倒灌旧快照；待确认直删纳入 `ConfigOperations.serialized` 并强制预览核验；全端实现开关同步中随时反拨（last-write-wins）与主动作人话报错 + 折叠诊断。

## 关键决策

### 1. 跨 OS 路径归一化与防倒灌的 `gateway_applied` 迁移收敛

**结论**：
- 抽取共享纯函数 `normalizeWorkspacePathForMatch(rawPath)`（位于 `packages/product-contracts` 公共模块）：依据路径文本自身形态识别 Windows 盘符/UNC（`^[A-Za-z]:[\\/]` 或 `^\\\\`），不依赖宿主 `process.platform`，统一转换分隔符、去除多余尾斜杠并对 Windows 路径大小写折叠。
- 在 DSH `SessionDeletion`（`history` / `plan` / `purge`）中实现 `sameWorkspacePath(left, right)`：先对两端执行 `canonicalizePathWithAncestorFallback()`（目标存在时 `realpath`，断链或缺失时向上找最近存在祖先 `realpath` 再拼接剩余段），再经 `normalizeWorkspacePathForMatch` 比对。
- 在 IM `apps/im-server/src/control.ts` 的 `commit()` 中，处理 `op.operation_kind === 'create' && existing`：
  1. 兼容 `existing.workspace_is_default == null || c.workspace_is_default == null || existing.workspace_is_default === Number(c.workspace_is_default)`，消除 `node.register` 未报 `workspace_is_default` 导致的假死锁。
  2. 先校验 `existing.owner_id === op.owner_id && existing.node_id === op.node_id && existing.display_name === c.display_name`。
  3. 若归一化路径 `normalizeWorkspacePathForMatch(existing.workspace_root) !== normalizeWorkspacePathForMatch(c.workspace_root)` 且 `op.status === 'gateway_applied'`，调用 `this.dependencies.readLiveConfig(op.node_id, op.agent_id)`（归属权由 IM `existing` 与认证连接保证，不依赖 live payload 含 `owner_id`/`node_id`），验证节点实时返回 `live` 且 `normalizeWorkspacePathForMatch(live.workspace_root) === normalizeWorkspacePathForMatch(existing.workspace_root)`。
  4. **防倒灌规则**：一旦确认为已存在并完成目录迁移的 Agent（无论 `existing.registration_seed` 为 0 或 1），在事务内仅执行 `markCommitted()` 与 `UPDATE agent_profiles SET registration_seed=0, pending_create_operation_id=NULL WHERE agent_id=?`，**绝不回写旧创建回执 `c` 中的过时路径、模型或技能配置**，随后返回最新 `profileResponse(existing)`。

- **理由**：实测 `aliyun-ds-1214` 的 `existing` 已经是迁移后的新路径与现行配置，若放行 `commit()` 下方通用 `UPDATE` 会把 12 月 17 日旧回执倒灌覆盖当前助手；且 IM 跑在 Linux 而节点可跑在 Windows，路径归一化必须脱离宿主 OS。
- **拒绝备选**：在 IM 侧仅放宽 `matches` 后复用现有 `UPDATE agent_profiles`——会覆盖已迁移路径和后续用户配置。

### 2. 删除两阶段状态模型（`purged` / `failure_stage` / `auto_stopped`）与未动数据自动解锁闭环

**结论**：
- **Schema 与迁移**：`apps/im-server/src/schema.sql` 与 `apps/im-server/src/db.ts`（版本迁移 `agent-deletion-two-stage-v1`）为 `agent_deletions` 增加：
  - `purged INTEGER NOT NULL DEFAULT 0`
  - `failure_stage TEXT`（`'stop' | 'plan' | 'cleanup'`）
  - `auto_stopped INTEGER NOT NULL DEFAULT 0`
  - 存量升级对所有 `state IN ('deleting','deleted','failed')` 保守回填 `purged=1`（旧 `failed` 行 `failure_stage='cleanup'`），防止把历史半删误放回可用态。
- **IM 共享阻断查询**：在 `apps/im-server/src/agent-deletion.ts` 导出 `hasBlockingAgentDeletion(db, agentId)` 与 `BLOCKING_AGENT_DELETION_PREDICATE`（`(state != 'failed' OR purged = 1)`），统一替换全仓 18+ 处 `agent_deletions` 阻断查询（含 `control.ts`、`agent-lifecycle.ts`、`work.ts`、`trajectory.ts`、`channels.ts`、`event-sources.ts`、`personal-agent-management.ts`、`event-source-proposals.ts`、`identity.ts`、`gateway-registration.ts`、`personal-node-management.ts`、`identity-routes.ts`、`work-records.ts`、`personal-agent-creation.ts`）；已明确查 `state='deleted'` 的归档只读逻辑保持不变。
- **未动数据前失败（`purged = false`：`stop` 或 `plan` 阶段失败）**：
  - 将 `localWorkHub.revokeAgent(agentId, 'deleted')` 从 `apps/node/src/agent-lifecycle-host.ts` 的 `plan()` 移至 `purge()` 与 `finalize()` 入口。
  - DSH `SessionDeletion.owners` 表持久化 `{ revision, sessionIds, purged: boolean }`：`begin()`/`plan()` 落盘 `purged: false`；`purge()` 在移动首个文件前先落盘 `purged: true`。`rollback(agentId, revision?)` 仅在 `saved.purged === false` 时删除 `owners` 条目；对于旧版缺失 `purged` 字段的条目默认拒绝盲删（除非节点以 `!receipt.runtimePurged && !inbox.isDeletedAgent(agentId)` 显式证明未清理）。
  - `NodeAgentDeletions.run()` 在 `assertStopped` / `plan` 失败且 `!receipt.runtimePurged && !inbox.isDeletedAgent(agentId)` 时：调用 `d.rollback(intent)`（清理 DSH `owners`）+ `deletionLedger.remove(agentId)`，并上报 `agent.deletion.report({ state: 'failed', purged: false, failure_stage: 'plan', error_detail })`。
  - IM 收到 `failStoppingDeletion`（`failure_stage='stop', purged=0`）或 `reportAgentDeletion`（`state='failed', purged=false, failure_stage='plan'`）时：
    - 更新 `agent_deletions` 为 `state='failed', purged=0, failure_stage, error_detail`；
    - **生命周期恢复**：若 `auto_stopped === 1`（原运行中助手由一键删除自动触发停用），在同一事务中将 `agent_lifecycle` 推进 `revision = revision + 1, desired = 'enabled', observed = 'enabling', error_code = NULL, error_detail = NULL`，并立即调用 `lifecycles.deliver()` + `lifecycles.publish()`，使节点免重启恢复运行与聊天（包括从 `stop_unconfirmed` 解脱）；若 `auto_stopped === 0`（删除前本就手动停用），保持 `desired='disabled'` 但清除 `stop_unconfirmed` 错误态以便用户可随时手动启用或编辑。
  - **非阻断失败行清除与重试**：
    - 新增 `DELETE /im/v1/agents/:agent_id/deletion`（`settingsHttp.dismissDeletion`）：仅允许清除 `state='failed' AND purged=0` 的非阻断记录，否则返回 `409 agent_deletion_cleanup_incomplete`；
    - 用户对该助手成功执行 `PATCH /config` 或 `PUT /lifecycle` 时，自动删除已存在的 `state='failed' AND purged=0` 记录；
    - 用户对 `state='failed' AND purged=0` 点击「重试删除」（`POST /deletion/retry`）时：按当前最新 `eligibility()`、`agent_lifecycle` 与 `profile_version` 重新验证（若含 `workspace_json` 须重跑 `agent.deletion.preview` 校验 witness；若 witness 变化则清除旧失败行并返回 `409 workspace_confirmation_changed` 引导重新确认），通过后更新 `revision`、`profile_version`、`auto_stopped` 并重新下发 `stopping` 或 `waiting_node`。
    - 客户端（Web 与 iOS）的 `deleting` 编辑锁收窄为 `isBlockingDeletion(operation)`（`operation != null && (operation.state !== 'failed' || operation.purged !== false)`）。
- **已进入破坏性清理后失败（`purged = true`：`purge` / `finalize` 失败）**：
  - 节点保留 `AgentDeletionLedger`（`runtimePurged: true`）与 DSH 围栏，上报 `state='failed', purged=true, failure_stage='cleanup'`。
  - IM 保留阻断态，`POST /deletion/retry` 针对 `saved.purged === 1` 直接跳过 `stopping` 与 `agent_lifecycle.revision` 校验（节点侧 `receipt.runtimePurged === true` 本就跳过 `assertStopped`），置 `state='waiting_node'` 并沿用原 `(operation_id, revision, workspace_json)` 下发 `agent.deletion.apply`，避免 `revision` 错位卡死或 `Agent deletion scope changed`。
  - `finalize()` 调用 `configuration.removeAgent()` 前幂等关闭 Agent 私有目录句柄（`hostScheduler.purgeAgent`、`cliMainRuntime?.request('agent.deletion.purge', { ..., detachHome: true })`、`handoffStore.purgeAgent`、`hostCredentialVault.purgeAgent`、`hostDynamicMcp.closeAgent`），并同步延长 `apps/node/src/platform-io.ts` 与 `packages/dsh-integration/src/fs-retry.ts` 的 Windows `EPERM`/`EBUSY`/`EACCES` 退避重试（8 次退避，总计约 6.4s）。

### 3. 启动前孤儿围栏对账与零唤醒 `dormant` 保护

**结论**：
- IM 在 `node.register` ACK（`gateway-registration.ts`）中新增 `known_deletion_agent_ids: string[]`（该节点当前所有满足 `BLOCKING_AGENT_DELETION_PREDICATE` 的 `agent_id`）。
- 节点在 `apps/node/src/relay-session.ts` 解析 `nodeRegistrationAck` 后、**调用 `runtime.start()` 之前**执行 `reconcileOrphanDeletionFences(knownDeletionIds)`：
  1. 扫描本地 `deletionLedger.entries()` 中所有 `!receipt.complete` 且 `agentId ∉ knownDeletionIds` 的孤儿记录：
     - **未动数据（`!receipt.runtimePurged && !inbox.isDeletedAgent(agentId)`）**：立即调用 `deletionLedger.remove(agentId)`，并调用 `configuration.ensureAgentDirectories(agentId)` 补齐此前因旧 ledger 被 `NodeConfiguration.read` 跳过创建的目录；同时若 `ordinary` 分区已热运行则调 RPC `agent.deletion.rollback(agentId)` 并由随后的 `agentLifecycle.synchronize` 恢复 `agent.enable`，若 `ordinary` 处于 `dormant` 或尚未启动则直接调用 `@nano/dsh-integration/client` 导出的无运行时依赖纯文件辅助 `reconcileDormantDeletionOwners(dshHome, knownDeletionIds, canRollback)` 清理对应未 purge 的 `owners` 记录，**绝不为此拉起多余 DSH 子进程**。
     - **已动数据（`receipt.runtimePurged || inbox.isDeletedAgent(agentId)`）**：保留围栏，不恢复运行，向 IM 发送 `agent.deletion.orphan_incomplete`（携带 `node_id`、`agent_id`、`operation_id`、`revision`、可选 `workspace` 与 `error_detail`）。IM 校验 `(agent_id, node_id, owner_id)` 归属且无阻断行后，落库一条 `state='failed', purged=1, failure_stage='cleanup', auto_stopped=0`（含原 `workspace_json`）的 `agent_deletions` 记录，前端随即展示「删除清理中断 · 重试完成清理」，点击后沿 `purged=1` 路径一次性完成 `finalize()`。
  2. 额外兜底：对本地无 ledger 记录但 DSH `owners` 残留了 `purged === false` 且不在 `knownDeletionIds` 中的孤儿，也由 `reconcileDormantDeletionOwners` / 热分区 `agent.deletion.rollback` 一并清理。

### 4. 待确认期间安全范围直删（串行锁 + 强制预览 + 防止已生效配置静默丢账）

**结论**：
- `GET /im/v1/agents/:agent_id/deletion`：
  - 当检测到存在活跃 `agent_config_operations`（`pending`/`gateway_applied`/`compensating`）时：
    - 若节点在线，先尝试一次有界 `configurationOperations(ctx).recover(agent_id, owner_id)`（复用决策 1 收敛可自愈的 `gateway_applied` 迁移记录，超时或仍 `pending` 则继续评估）。
    - 若仍有活跃操作且属于 `profile.registration_seed === 1` 或 `op.operation_kind IN ('create', 'restore')` → 返回 `eligible: false, reason: 'agent_configuration_pending_unsafe'`。
    - 否则调用 `agent.deletion.preview`；若预览失败 → 返回 `eligible: false, reason: 'agent_configuration_pending_unsafe'`；若预览成功 → 返回 `eligible: true, has_pending_config: true` 及安全 `workspace` 信息。
- `POST /im/v1/agents/:agent_id/deletion`：
  - 当存在活跃未决配置操作时，整个判定、预览、让位与创建删除记录步骤包裹在 `configurationOperations(ctx).serialized(profile.agent_id, async () => ...)` 中，消除与 `recoverSettings()` / `PATCH /config` 的竞态：
    1. 先尝试有界 `recover()`；若仍存在 `registration_seed === 1` 或 `create`/`restore` 未决操作 → 拒绝 `409 agent_configuration_pending_unsafe`。
    2. 无论是否勾选删除专用工作区，均强制执行一次 `agent.deletion.preview` 校验节点可达与范围有效（若勾选工作区则额外核对 `witness`）；失败则拒绝 `409 agent_configuration_pending_unsafe`。
    3. 仅当通过上述校验后，在事务内将未决 `apply`/`compensation` 配置操作标记为 `status='rejected', error_code='agent_deletion_requested'`，同时插入 `agent_deletions`（含 `auto_stopped`）。
    4. 若该删除随后在未动数据前失败（`purged=false`），IM 触发一次最佳努力 `readLiveConfig` + `convergeAgentProfileFromNode` 与节点权威配置对齐，避免节点已落盘而 IM 误标 `rejected` 引发双端分叉。

### 5. 结构化错误码、主动作归因、全端 Optimistic UI 与交互细节

**结论**：
- **结构化错误码与主动作 `changed_keys`**：
  - 节点 `agent-configuration-service.ts:251` 检测到删除围栏时，按 `receipt.runtimePurged || inbox.isDeletedAgent(agentId)` 抛出带 `error_code: 'agent_deletion_cleanup_incomplete'` 或 `'agent_deletion_requested'` 的结构化错误；同步确保 `configuration.ts` 中工作区与能力依赖拒绝均携带稳定 `error_code`。
  - IM `control.ts` 的 `safeRejections` 新增 `'agent_deletion_requested'`、`'agent_deletion_cleanup_incomplete'`；`diffPendingConfigKeys()` 新增 `'main_runtime'`（当 `main_runtime` 变更时置首位），并在 `main_runtime` 从 `dsh` 切换至外部引擎时排除附带移除的 `'feature:plugin_management'`。
- **Web/Desktop 与 iOS 报错呈现与交互规范**：
  1. **共享错误映射**：Web 新增 `agent-config-errors.ts`、iOS 扩展 `RuntimeVerification.swift` / `AgentConfigErrors`，将结构化 `error_code` 映射为中英文人话原因与建议动作；未知 code 展示中性人话摘要（保留 `runtimeRecoveryReason("private detail")` 不直出私有细节的测试契约）并附可展开诊断信息。
  2. **折叠诊断信息**：Web 底栏报错区与能力卡片失败槽在人话摘要旁/下提供默认收起的「查看诊断信息」折叠切换按钮（`<details>` 或受控按钮），展开以只读等宽块展示 `error_code` 与服务端 `detail`；iOS 使用原生 `DisclosureGroup(L("查看诊断信息", "Diagnostic details"))`。
  3. **删除阻断跳转恢复**：当报错码为 `agent_deletion_requested` 或 `agent_deletion_cleanup_incomplete` 时，报错旁展示「查看删除状态」按钮；点击后 Web 滚动并聚焦顶部 `AgentDeletionStatus` 横幅同时刷新 `deletion` 查询，iOS 滚至设置页顶部删除状态卡并触发刷新。
  4. **非阻断删除失败横幅与底部删除卡共存**：当 `operation.state === 'failed' && operation.purged === false` 时，顶部横幅展示失败原因 +「重试删除」+「关闭提示」（调用 `DELETE /deletion`），底部 `AgentDeletionCard` 保持可见但复用「重试删除」主按钮且不重复堆叠整段状态说明；当 `purged === true` 时，横幅明确写明“删除清理中途受阻，助手已不可用”，**仅提供「重试完成清理」按钮，不提供关闭或恢复按钮**，底部删除卡隐藏重复删除入口。
  5. **后台通知抑制与主动作标题（Web + iOS `NanoIMApp.swift`）**：
     - Web `agent-config-toast-store.ts` 改为只要 `active?.agentId === item.agentId`（用户停留于该 Agent 任意设置子页）即抑制重复右上角失败浮层；
     - Web `agent-config-toast-host.tsx` 与 iOS `src/IM/ios/NanoIM/App/NanoIMApp.swift`（`formatConfigChangedSummary` 与 `.crewdenAgentConfigUpdated` 监听器）均按 `main_runtime > model > feature > tool > skill > profile` 选标题，并读取 `error_code` 经人话错误映射渲染 `detail`（绝不直接渲染裸英文 `eventMessage`）。
- **Feature 开关全链路 Optimistic UI（含冷缓存与自动化/工具/技能开关）**：
  1. **解除等待态与冷缓存锁死**：
     - Web `agent-behavior-fields.tsx` 移除 `isItemWaiting` 对开关的 `disabled` 锁定；自动化页 `cron-enabled-toggle`（`agent-detail-page.tsx:2534`）与 iOS `AgentConfigView.swift` 的 Feature/定时/工具/技能开关同步解除等待态锁定。
     - 冷缓存 + `pendingOperation` 实时目录基线：遵循 `docs/specs/im/agents-nodes.md` 既有边界，**绝不使用仅含展示摘要的 `agent_settings_snapshots` 冒充 `AgentCapabilities` 候选目录或授予能力写许可**。改为在 `apps/im-server/src/control-routes.ts` 中：节点在线且存在 `pendingOperation` 时，优先复用同一有效连接（`connection`）内存 `catalogs` 缓存（不因 `pendingOperation` 期间 `profile_version` 变化失效，或复用同连接预热的节点级能力目录）；若同连接处于真正冷缓存未命中，直接发起一次只读 `readAgentCatalog(profile)` 拉取节点实时 `live_capabilities`（只读能力目录查询不受 `config_apply_pending` 写锁阻断）并写入缓存返回；仅当节点离线或实时目录读取确实失败/超时且内存无同连接有效缓存时，才保留只读展示摘要并提供「重试刷新」。前端 `use-agent-settings-state.ts` 在节点在线且已持有有效 `live_capabilities` 时不再因 `pendingOperation` 或后台刷新置灰能力开关。
  2. **同 `targetKey` 同步中反拨（Last-Write-Wins）与晚到回执处理（Web + iOS）**：
     - 为每条队列项分配唯一 `itemId`；当同 `targetKey` 已有 `applying` / `waiting_idle` / `verifying` 项时，`enqueue` 允许追加或合并一条最新的 `queued` 项（保留在途项跟踪其真实结算，但视觉投影 `projectOptimisticCapabilityConfig` 按顺序重放所有非错误项，确保开关立刻显示用户最后一次点击）。
     - **晚到成功回执**：仅按 `itemId` 移除已结算旧项，保留更新的 `queued` 项不回跳，并立即 `drain` 提交最后选择。
     - **晚到失败回执**：若同 `targetKey` 存在更新的 `queued` 项，静默丢弃旧在途项的错误（不向用户闪烁过时红字）并直接 `drain` 最新 `queued` 项（若最新选择与服务端已确认态一致则 `noCapabilityDiff` 直接无错收口）。
     - **UI 状态槽聚合**：同 `targetKey` 同时存在在途旧项与更新 `queued` 项时，`derivedFeatureStates[key]` 以最新 `queued` 项的 `desiredEnabled` 与 `phase: "applying"`（轻量标「同步中」）为准，不展示已被覆盖旧项的 `error` 或过时提示。

## 接口与数据流

### 契约与 Schema 变更

1. **IM SQLite（`apps/im-server/src/schema.sql` & `apps/im-server/src/db.ts`）**：
   - `agent_deletions` 新增 `purged INTEGER NOT NULL DEFAULT 0`、`failure_stage TEXT`、`auto_stopped INTEGER NOT NULL DEFAULT 0`；版本迁移 `agent-deletion-two-stage-v1` 为存量 `state IN ('deleting','deleted','failed')` 行回填 `purged = 1` 及旧 `failed` 行 `failure_stage = 'cleanup'`。
2. **共享契约（`packages/product-contracts/`）**：
   - `AgentDeletionView`（`src/agent-deletion.ts` / `src/im-settings-http.ts`）：新增可选 `has_pending_config?: boolean`；`operation` 新增可选 `purged?: boolean`，`failure_stage` 扩展为 `'stop' | 'plan' | 'cleanup'`。
   - `settingsHttp.dismissDeletion`（`src/im-settings-http.ts`）：`DELETE /im/v1/agents/:agent_id/deletion`，响应 `AgentDeletionView`。
   - `agent.deletion.report`（`src/im-gateway-inputs.ts`）：新增可选 `purged?: boolean`、`failure_stage?: 'stop' | 'plan' | 'cleanup'`。
   - `agent.deletion.orphan_incomplete`（`src/im-gateway-inputs.ts` & `src/im-chat-frames.ts`）：`{ node_id, agent_id, operation_id, revision, workspace?, error_detail? }`。
   - `node.register` ACK（`src/im-chat-frames.ts`）：新增可选 `known_deletion_agent_ids?: string[]`。
   - Runtime RPC（`src/runtime-control-rpc.ts`）：新增 `agent.deletion.rollback`（输入 `{ agentId, revision?, forceUnpurged? }`，输出 `{ rolledBack: boolean }`）。
3. **跨端错误码与变更键**：
   - 新增稳定 `error_code`：`agent_deletion_requested`、`agent_deletion_cleanup_incomplete`、`agent_configuration_pending_unsafe`。
   - `changed_keys` 新增 `'main_runtime'`。

### 核心时序：两阶段删除、生命周期恢复与孤儿对账

```mermaid
sequenceDiagram
  participant User as Web / Desktop / iOS
  participant IM as apps/im-server
  participant Node as apps/node
  participant DSH as dsh-integration

  Note over Node,IM: 启动/重连对账（先于 runtime.start()）
  IM-->>Node: node.register ACK (agent_deletions + known_deletion_agent_ids)
  Node->>Node: 扫描未完成 deletionLedger 与休眠 DSH owners
  alt 孤儿且未动数据 (!runtimePurged && !inbox tombstone)
    Node->>Node: 清除 ledger & owners，补齐目录（不唤起 dormant DSH）
  else 孤儿且已动数据 (半删残留)
    Node->>IM: agent.deletion.orphan_incomplete (含 revision & workspace)
    IM->>IM: 落库 failed(purged=1, stage=cleanup)，前端展示「重试完成清理」
  end

  Note over User,DSH: 发起永久删除（含待确认配置安全直删）
  User->>IM: POST /agents/:id/deletion
  IM->>IM: ConfigOperations.serialized + 强制 preview + 安全让位 pending 配置
  IM->>Node: agent.deletion.apply (op_id, revision, workspace?)
  Node->>DSH: agent.deletion.plan (realpath cwd 归一化校验)
  alt plan 阶段失败（尚未动数据）
    Node->>DSH: agent.deletion.rollback (仅 purged=false 清除 owners)
    Node->>Node: deletionLedger.remove(agentId)
    Node->>IM: agent.deletion.report (failed, purged=false, stage=plan)
    IM->>IM: 记非阻断 failed(purged=0)；若 auto_stopped=1 则恢复 enabled 并下发
    IM-->>User: 解锁资料与聊天；横幅提示原因 + 「重试删除」/「关闭提示」
  else plan 成功，进入 purge / finalize
    Node->>DSH: agent.deletion.purge (先落盘 owners.purged=true)
    Node->>Node: finalize (关句柄 + Windows 8 次 renameWithRetry)
    alt purge/finalize 失败（如 Windows EPERM）
      Node->>IM: agent.deletion.report (failed, purged=true, stage=cleanup)
      IM-->>User: 阻断态「清理受阻，助手不可用」+ 仅「重试完成清理」（重试直发清理跳过 stopping）
    else 全部成功
      Node->>IM: agent.deletion.report (deleted, purged=true)
      IM-->>User: 已永久删除
    end
  end
```

### 核心时序：Feature 开关同步中反拨（Last-Write-Wins）

```mermaid
sequenceDiagram
  participant User as 用户
  participant Store as CapabilityQueueStore (Web & iOS)
  participant IM as IM / Node

  User->>Store: 点击开启「电脑操作」 (item#1: enabled=true)
  Store-->>User: 立刻切换为开启态
  Store->>IM: PATCH /config (v1 -> computer_use=true)
  IM-->>Store: 503 waiting_idle (op-1)
  Store-->>User: 保持开启 + 轻标「同步中/等待空闲」（开关不置灰）
  User->>Store: 不等返回，立刻再次点击关闭 (item#2: enabled=false, queued)
  Store-->>User: 立刻切换为关闭态（重放 item#1 -> item#2，槽位标「同步中」）
  alt item#1 晚到成功 (v2, computer_use=true)
    Store->>Store: 按 itemId 移除 item#1；推进 serverBase=v2；保留 item#2
    Store-->>User: 视觉保持关闭态（不回跳）
    Store->>IM: drain 发送 PATCH /config (v2 -> computer_use=false)
    IM-->>Store: 200 OK (v3, computer_use=false)
  else item#1 晚到失败
    Store->>Store: 发现更新 item#2 存在 -> 静默丢弃 item#1 报错，不闪红字
    Store->>Store: drain item#2 (与 v1 一致 -> noCapabilityDiff 无错收口)
  end
```

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `native-sync` | 改造 `src/IM/frontend/src/features/settings/agents/` 下能力队列反拨、自动化开关、冷缓存基线、结构化错误归因与诊断折叠、Toast 主动作优先与全设置页自回显抑制、删除预检/待确认直删/非阻断与半删两阶段横幅；覆盖 Vitest 组件/状态单测及隔离真实栈浏览器端到端验证与录屏（投影至 M3）。 |
| `Desktop (macOS)` | `shared` | 主窗口复用 Web 前端资源，自动继承全部设置页、删除与 Optimistic UI 交互；Node 侧由 `Node (macOS / Windows / Linux)` 覆盖。 |
| `Desktop (Windows)` | `shared` | 主窗口复用 Web 前端资源；Windows 路径大小写/符号链接归一化与 `EPERM` 句柄释放重试由 `Node (macOS / Windows / Linux)` 覆盖。 |
| `iOS` | `native-sync` | 同步改造 `src/IM/ios/NanoIM/Features/Agents/`（`AgentCapabilityQueueStore.swift`、`AgentConfigView.swift`、`AgentLifecycleView.swift`、`RuntimeVerification.swift`、`AgentModels.swift`）及 `src/IM/ios/NanoIM/App/NanoIMApp.swift`（后台结算横幅主动作标题与结构化人话报错），覆盖等待态开关可反拨与防回跳、`DisclosureGroup` 诊断折叠、待确认直删与两阶段删除横幅/关闭操作，并同步生成 `GeneratedContracts.swift` 与 Swift 单元测试（投影至 M3）。 |
| `Node (macOS / Windows / Linux)` | `native-sync` | 改造 `packages/dsh-integration/src/agent-deletion.ts` & `dormant-deletion-owners.ts` & `client.ts` & `index.ts` & `fs-retry.ts`、`apps/node/src/agent-deletion.ts` & `agent-lifecycle-host.ts` & `agent-configuration-service.ts` & `relay-session.ts` & `configuration.ts` & `platform-io.ts`，覆盖跨平台路径归一化、未动数据自动回滚、启动前孤儿对账（经 `@nano/dsh-integration/client` 清理且不唤醒 `dormant` DSH）、Windows `EPERM` 句柄释放与重试及结构化配置错误码（投影至 M1、M2）。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 组 1：代码、契约与跨端一致性审查 | M1–M3 实现是否完整兑现 `spec.md` 与 `design.md`、无围栏泄漏/误删/旧快照倒灌风险、五端契约对称且无遗漏边界；同步校对最终 delta-spec | `change-code-review`（最终收口阶段） | 核对全量 diff、后端/Node/DSH/Web/iOS 自动化测试结果、`scripts/docs-check`、`scripts/check_platform_parity.py`、`test_client_contract_parity.py` 与 `test_runtime_dependency_contract.py` |
| 组 2：真实产品跨组件旅程与前端体验审查 | 真实隔离栈（IM + Node + DSH + Web 浏览器）下：等价路径工作区真删、待确认收敛与安全直删、未动数据删除失败免重启恢复、Feature 开关同步中反拨防回跳、切 CodeAgent 失败底栏人话归因/展开诊断与无错位插件弹窗是否真实可懂可用 | `product-journey-review` + `frontend-experience-review`（最终收口阶段） | **必选隔离真实栈**（`./scripts/e2e-up.sh` 起真实 IM + Node + DSH，不降级为孤立 Vite/mock 桩），通过真实 Web 浏览器（Playwright）走通核心跨组件旅程并核查界面文案、折叠诊断与交互；Windows `EPERM` 等本机难自然触发的异常分支以自动化故障注入单测补充 |

**关键旅程录屏**: 交付 1–2 段精简 MP4 动态录屏（隔离真实栈 Playwright 录制，保存至 `~/.cache/nano-evidence/journeys/feat-1247/`，桌面视口 1440×900）：
1. 旅程 A：Feature 开关在忙碌/同步中立刻反拨不回跳 + 切 CodeAgent 失败底栏人话归因、展开诊断信息且无右上角错位插件弹窗；
2. 旅程 B：待确认配置直删确认提示 + 删除失败两阶段横幅（非阻断失败可关闭/恢复编辑 vs 半删仅重试清理）。

## 契约层增量 (delta-spec)

- `docs/specs/im/agents-nodes.md`:
  - **MODIFIED** `Agent 配置中心可读可改，版本乐观锁，新运行配置由既有聊天下一轮新回复采用`：
    - 补充 `gateway_applied` 创建操作在连接目录迁移导致路径文本变化（及 `workspace_is_default` 缺失）时，经实时节点配置核实当前工作区一致后安全收敛该笔记录并清除待认领标记，绝不以历史创建回执倒灌覆盖已迁移的现行配置；
    - 修订既有 Scenario `独立能力开关单项即时提交与忙碌等待非阻塞收敛`：将原“冷缓存时回退快照展示”更新为节点在线且存在 `pending_operation` 时优先复用同连接已缓存的 `live_capabilities`，冷缓存时发起只读实时能力目录探测获取真实 `live_capabilities`（仅在线探测失败/超时或离线时回退只读展示快照，展示快照仍不授予能力写许可）；补充独立能力开关（含自动化开关）在 `applying`/`waiting_idle`/`verifying` 期间保持可交互、允许随时反拨并按最后一次选择收敛，晚到旧成功回执不使开关回跳、被更新选择覆盖的旧失败回执静默丢弃不残留过期红字；补充配置拒单透传结构化错误码，且主运行引擎从内置切至外部引擎时 `changed_keys` 以 `main_runtime` 为首并排除系统附带关闭的 `feature:plugin_management`。
  - **MODIFIED** `已保存配置的首次展示不等待节点能力检查`：明确节点在线且存在 `pending_operation` 时优先复用同连接实时能力目录，冷缓存时发起只读实时能力探测获取 `live_capabilities` 而不整片锁死能力开关，仍严格遵守展示快照不授予能力写许可的既有边界。
  - **MODIFIED** `创建和变更主引擎前由所属电脑验证真实回复`：明确切引擎应用被拒时底栏按主动作人话说明真因与下一步（附默认收起的可展开诊断信息），停留在目标 Agent 任意设置子页时不重复弹出右上角失败浮层，离开后以主动作标题展示人话原因。
  - **MODIFIED** `所有者可以永久删除本人拥有的普通、Global 或个人助手 Agent`：更新 Scenario `停止中、等待、失败和统一重试`，区分为未动数据前失败（`purged=false`，自动解除本机围栏并按删除前运行态恢复 `agent_lifecycle` 与编辑/聊天可用性，提供「重试删除」与显式关闭提示 `DELETE /deletion`，重试须重验当前资格与工作区 witness）与已进入破坏性清理后失败（`purged=true`，保持阻断、禁止恢复、仅提供「重试完成清理」且重试跳过停止阶段直发清理）；新增待确认普通配置变更经实时预览确认安全范围后可串行免修直删（不返回 `409`）、未决创建/恢复或范围不明则前置阻断并明示助手与文件均未删除的 Scenario。
- `docs/specs/gateway/service-lifecycle.md`:
  - **MODIFIED** `Agent 永久删除只清理目标独占数据，并以持久结果确认`：更新 Scenario `中断后的重试`，补充历史会话工作区校验对 `cwd` 执行 `realpath` 祖先回退与跨 OS 大小写/分隔符/UNC 归一化；按是否进入破坏性清理两阶段落盘（未动数据失败自动回滚节点与 DSH 围栏，已进入清理或旧版无标记记录保守禁止盲回滚并允许完整重试清理含释放句柄与 Windows `EPERM` 退避重试）；节点重连收到注册 ACK（含 `known_deletion_agent_ids`）后、启动运行时前对账本地孤儿围栏（未动数据静默恢复且不唤醒 `dormant` DSH，已动数据不恢复并上报 `agent.deletion.orphan_incomplete` 含原 `workspace` 引导完成清理）。
- `docs/specs/im/ios-client.md`:
  - **MODIFIED** `原生客户端提供 Agent 停用与重新启用控制`：补充按 `agents-nodes.md` 同步呈现两阶段删除状态与待确认直删提示，未动数据删除失败不锁定启停/配置并提供重试与关闭提示，已动数据半删仅提供重试完成清理。
  - **MODIFIED** `iOS 原生客户端同步呈现 Agent 运行异常态、结构化失败提示与重试`：同步等待态能力/自动化开关可反拨防回跳、配置与能力卡片结构化人话错误映射及 `DisclosureGroup` 折叠诊断、删除阻断直达删除状态，以及后台配置结算横幅按主动作优先并隐藏裸英文异常。

## 风险与回退

- **风险 1（历史半删行误判为未动数据）**：存量库旧 `state='failed'` 行若实际已过 `purge`，迁移置 `purged=0` 会误放回可用态。
  - **缓解**：`db.ts` 迁移对历史 `state IN ('deleting','deleted','failed')` 保守置 `purged=1`；DSH `owners` 对缺失 `purged` 字段的旧记录保守拒绝盲回滚，仅当节点显式证明未 `runtimePurged` 且无 inbox 墓碑时才允许清理。
- **风险 2（断链符号链接与跨 OS 路径比对）**：Windows 路径在 Linux IM 校验或断链符号链接调用 `realpath` 抛 `ENOENT`。
  - **缓解**：路径归一化依据驱动器/UNC 语法不依赖宿主平台；`canonicalizePathWithAncestorFallback` 逐级回溯最近存在祖先再拼接剩余段。
- **风险 3（开关反拨队列竞态）**：并发反拨与晚到成功/失败回执交叉结算可能闪烁或残余红字。
  - **缓解**：每项持唯一 `itemId`，同 `targetKey` 更新 `queued` 项存在时静默忽略旧在途项失败并保持投影为最后一次点击；Web 与 iOS 均补齐对应竞态单测。
- **回退方案**：新增数据库列、契约字段与 ACK 字段均向后兼容可选/带默认值；需要时可直接 revert 本 PR，不破坏既有数据库与旧客户端兼容。

## 一次性部署迁移

无。原因：`agent_deletions` 新增列由 `apps/im-server/src/db.ts` 在 IM 启动时自动幂等迁移；旧版遗留孤儿围栏与连接目录迁移导致的 `gateway_applied` 死锁均在运行时自动对账与安全收敛，不需运维执行手工修库脚本。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 完整栈（真实 IM + Node + DSH + Web 前端） | `./scripts/e2e-down.sh` | `./scripts/e2e-up.sh` | `source .e2e-ports.env && curl -sf "$IM_URL/im/v1/health"` |

**Review 驱动方式**：
1. **必选隔离真实栈端到端旅程（组 2）**：在当前 worktree 运行 `./scripts/e2e-up.sh` 起真实 IM + Node + DSH + Web 服务，经 Playwright 真实浏览器走通核心场景并录制关键旅程 MP4 存至 `~/.cache/nano-evidence/journeys/feat-1247/`；所有依赖现场的审查收口后再运行 `./scripts/e2e-down.sh` 回收。
2. **自动化全套单测与契约门禁（组 1 + 故障注入分支）**：运行 `packages/dsh-integration`、`apps/node`、`apps/im-server`、`src/IM/frontend` Vitest（覆盖 Windows `EPERM` 模拟、断链符号链接、孤儿半删/未删对账、`gateway_applied` 迁移防倒灌、待确认直删串行竞态、开关同步中反拨晚到成功/失败）、iOS Swift 单测以及 `test_client_contract_parity.py`、`test_runtime_dependency_contract.py`、`scripts/docs-check`、`scripts/check_platform_parity.py`。

**验收前置**：无外部收费凭据或第三方账号依赖；本机已安装 Node 24、pnpm、Python 3、Playwright Chromium 与 Xcode/Swift 工具链。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1-deletion-fence-and-error-codes` | 删除路径等价、两阶段围栏恢复与结构化错误码 | 无 | A | `packages/product-contracts/src/`（及生成契约）、`packages/dsh-integration/src/agent-deletion.ts` & `dormant-deletion-owners.ts` & `client.ts` & `index.ts` & `fs-retry.ts`、`apps/node/src/agent-deletion.ts` & `agent-lifecycle-host.ts` & `agent-configuration-service.ts` & `relay-session.ts` & `configuration.ts` & `platform-io.ts`、`apps/im-server/src/schema.sql` & `db.ts` & `agent-deletion.ts` & `gateway-registration.ts` & `gateway.ts` 及全仓 18+ 处 `agent_deletions` 阻断查询 | **[reviewer]** 符号链接/大小写/分隔符等价工作区删除成功；未动数据失败自动回滚节点/DSH 围栏并按 `auto_stopped` 恢复 `agent_lifecycle`（`observed='enabling'`）且免重启恢复聊天与保存，支持重试与显式关闭；已动数据失败锁定为清理中断仅可重试（跳过 `stopping` 直发清理）；启动前孤儿围栏对账经 `@nano/dsh-integration/client` 清理且不唤起 `dormant` DSH，未动数据自动恢复、半删上报 `orphan_incomplete` 含 `workspace`；删除围栏配置拒单返回结构化 `error_code`。<br>**[worker]** 契约生成产物无漂移且通过 `test_runtime_dependency_contract.py`；新增并跑通跨 OS 路径归一化、DSH `purged` 防误回滚、启动前孤儿对账、`auto_stopped` 生命周期恢复、Windows `EPERM` 句柄释放重试与结构化错误码单测。 |
| `M2-pending-config-convergence-and-delete` | 配置待确认目录迁移自动收敛与安全范围免修直删 | `M1-deletion-fence-and-error-codes` | B | `apps/im-server/src/control.ts`、`apps/im-server/src/control-routes.ts`、`apps/im-server/src/agent-deletion.ts`、`apps/im-server/tests/` | **[reviewer]** 旧创建 `gateway_applied` 在目录迁移路径变化及 `workspace_is_default == null` 下自动收敛且绝不倒灌旧快照覆盖现有助手；待确认直删纳入 `ConfigOperations.serialized` 串行且强制预览核验，确认安全可直接删除不吐 409，范围不明前置阻断；`pending_operation` 在线优先复用同连接实时能力目录、真正冷缓存触发只读 `readAgentCatalog` 获取真实 `live_capabilities`（绝不以展示快照冒充能力写许可）；切外部引擎的 `changed_keys` 以 `main_runtime` 为首且不含附带移除的 `plugin_management`。<br>**[worker]** 新增并跑通目录迁移防倒灌收敛、串行安全直删、不安全前置拦截、同连接实时目录复用与冷缓存只读拉取、`changed_keys` 主动作排序及 IM 回归测试。 |
| `M3-optimistic-ui-and-multi-client-ux` | 全端 Feature 开关 Optimistic UI、主动作报错归因与 iOS 同步 | `M2-pending-config-convergence-and-delete` | C | `src/IM/frontend/src/features/settings/agents/`（新增 `agent-config-errors.ts`、队列、行为/自动化开关、状态 hook、详情页、报错诊断折叠、Toast、删除横幅/弹窗）及 `src/IM/ios/NanoIM/Features/Agents/`、`src/IM/ios/NanoIM/App/NanoIMApp.swift` 与对应 Web/iOS 测试 | **[reviewer]** Web/Desktop 与 iOS 均实现：Feature 与自动化开关在 `waiting_idle`/`verifying` 态随时反拨按最后选择生效且晚到成功/失败回执均不回跳不残红、慢响应标「同步中」不弹回、冷缓存/待确认不整片锁死、失败原位人话报错+折叠诊断+删除跳转；切 CodeAgent 失败底栏按主动作说人话+折叠诊断，停留设置页无重复 Toast，离开后 Web Toast 与 iOS `NanoIMApp` 横幅均以主动作人话呈现；非阻断删除失败不锁页且可重试/关闭，半删仅重试清理。<br>**[worker]** 跑通 Web 前端 Vitest、iOS Swift 编译与单测、隔离真实栈 `./scripts/e2e-up.sh` 端到端验证与关键旅程 MP4 录屏、`check_platform_parity.py`、`test_client_contract_parity.py` 与 `docs-check`。 |
