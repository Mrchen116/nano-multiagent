# feat-1201: 自定义 ACP 引擎保存前实时探测与无损编辑 — 技术设计

## 整体思路

统一收口节点端两条自定义 ACP 引擎保存写路径（运行中守护进程 `apps/node/src/worker-catalog-service.ts::applyNodeAcpWorkerUpsert` 与离线直写 `apps/node/src/local-admin.ts::upsertLocalNodeAcpWorker`），在真正落盘 `config.yaml` 与 `acp-worker-secrets.json` 之前，按以下决策树执行**无副作用前置校验与探测**：

1. **输入合法性前置校验**：调用 `normalizeCustomAcpWorkerUpsert(runtimeId, input)`，非法配置直接抛出 `invalid_acp_worker`（422），不写盘。
2. **草稿保存（`skip_probe === true`）**：保持既有契约（禁止 `enable: true`），直接落盘并调用 `recordDraftProbe()`。
3. **免探活更新判定（`shouldSkipAcpSaveProbe`）**：
   - 仅当目标 `runtimeId` 已存在于 `configuration.configuredAcpWorkers()`，且启动/连接参数完全未变（`body.command === existing.command`、`args` 逐项一致、`(body.mode ?? undefined) === (existing.mode ?? undefined)`、`!(body.env_updates && body.env_updates.length > 0)`），且**并非**将当前未启用的引擎新切为启用（`!(body.enable === true && !currentlyEnabled)`）时，判定免探活（覆盖「仅修改 `display_name`」与「仅禁用引擎且未改启动参数」）。
   - 动作：跳过实时连接探测，直接调用 `configuration.upsertAcpWorker()` 原子更新配置，并通过 `WorkerModelCatalogManager.syncAfterMetadataEdit()` 刷新内存快照与展示名（不拉起外部 ACP 进程）。
4. **先探后写（新建非草稿 / 修改连接启动参数 / 新启用已禁用引擎）**：
   - 在线路径按 `runtimeId` 串行排队（防同一引擎在 30s 探活窗口内发生并发覆写竞态）；
   - 落盘前调用 `probeAcpWorkerDraft()`（利用内存中的 `existingLaunches` 合并增量 `env_updates`，零副作用、不修改 `config.yaml` / `acp-worker-secrets.json` / 缓存文件），并记录本次探测所对应候选配置的 `probedFingerprint`；
   - 若 `!probe.available`：直接抛出 `{ error_code: 'acp_worker_probe_failed', message: probe.detail }`，**绝不落盘、不污染原配置与密文**；
   - 若 `probe.available === true`：
     - 在线路径在落盘前二次复检 `options.updating()`（若 30s 探活期间节点已进入升级状态，直接抛出 `node_updating` / 409 拒绝写盘）；
     - 执行 `configuration.upsertAcpWorker()` 原子落盘；
     - 比对 `acpWorkerConfigFingerprint(applied.launchConfig) === probedFingerprint`：一致时调用 `WorkerModelCatalogManager.recordVerifiedProbe(applied.runtimeId, applied.launchConfig, probe)` 直接落盘本次已验探测结果（避免重复拉起第二次 ACP 进程）；若因极端外部变更导致指纹不一致，安全回退执行 `workerModelCatalog.refresh(undefined, [applied.runtimeId])`；
     - 扇出全部活跃运行分区并通知 IM。

## 关键决策与接口细节

1. **共享前置判定、安全 `recordVerifiedProbe()` 与并发防护（`apps/node/src/worker-models.ts`、`apps/node/src/worker-catalog-service.ts`、`apps/node/src/local-admin.ts`）**
   - 新增纯函数 `shouldSkipAcpSaveProbe(existing, currentlyEnabled, body)`，供 `worker-catalog-service.ts` 与 `local-admin.ts` 共享，保证在线与离线写路径判定完全一致。
   - `WorkerModelCatalogManager.recordVerifiedProbe(runtime, launch, probe)` 严格对齐 `refresh()` 与 `recordDraftProbe()` 语义：
     1. 入口校验 `probe.available && (probe.outcome === 'ready' || probe.outcome === 'no_models')`，否则抛错拒绝写入伪就绪缓存；
     2. 调用 `await this.ensureLoaded()` 与 `this.bumpCustomGeneration(runtime)`（使早先在途旧 `refresh()` 无法覆盖本次新缓存）；
     3. 调用 `const probes = await this.probeExecutables(); this.lastProbes = probes;`（仅本地路径解析，不拉起外部 ACP 进程，确保新建引擎或刚修好 `command`/私有 `PATH` 的引擎在 `buildWorkerRuntimeCatalog` 中存在对应 `probe` 记录，绝不误判为 `not_installed`）；
     4. 计算 `config_fingerprint = acpWorkerConfigFingerprint(launch)` 与掩码后 `resolved_path`（与 `probeExecutables` 一致：优先 `probe.resolved_path ?? currentProbe?.resolved_path ?? null`），写入 `CachedWorkerModelEntry`（`resolved_path`、`default_model`、`models`、`available_modes`、`default_mode`、`checked_at`、`config_fingerprint`、`probe_outcome: probe.outcome`、与 `refresh()` 一致脱敏的 `probe_detail`）；
     5. 按 `refresh()` 同口径维护内存状态：`probe.outcome === 'ready'` 时 `this.fresh.add(runtime)`，`'no_models'` 时 `this.fresh.delete(runtime)`，两者均执行 `this.failed.delete(runtime)`；
     6. `await this.persist()` 后返回 `this.snapshot(probes)`。
   - `WorkerModelCatalogManager.syncAfterMetadataEdit()`：调用 `await this.ensureLoaded(); const probes = await this.probeExecutables(); this.lastProbes = probes; return this.snapshot(probes);`，在不触发外部 ACP 探活的前提下，使更新后的 `display_name` 和 `enabled` 状态立即反映在目录快照中。
   - 在线 `worker-catalog-service.ts` 维护按 `runtimeId` 分桶的串行队列 `acpUpsertQueues: Map<string, Promise<unknown>>`，并在 `probeAcpWorkerDraft()` 返回后、写盘前复检 `options.updating()`，落盘后核对 `probedFingerprint === acpWorkerConfigFingerprint(applied.launchConfig)`，不一致时回退 `refresh(undefined, [applied.runtimeId])`。
   - 离线 `local-admin.ts::upsertLocalNodeAcpWorker` 复用同一 `shouldSkipAcpSaveProbe` / `probeAcpWorkerDraft` / `recordVerifiedProbe` / `syncAfterMetadataEdit` 流程，并透传 `input.proberDeps` 以支持确定性单测。

2. **统一 `422 acp_worker_probe_failed` 错误码透传**
   - `apps/node/src/local-admin.ts::mapAcpBridgeErrorStatus(code)`：将 `acp_worker_probe_failed` 映射为 `422`。
   - `apps/im-server/src/node-control-helpers.ts::upsertNodeAcpWorker`：将 `code === 'acp_worker_probe_failed'` 映射为 `422`（附节点已脱敏的 `message`）。
   - `apps/node/src/solo-bridge.ts:1472`：顺手修正 `prepareSoloAgentClone` 克隆 Solo 自定义 ACP 引擎时的传参缺陷——将静默被忽略的 `env: launch.env` 修正为 `env_updates: Object.entries(launch.env).map(([key, value]) => ({ key, value }))`，确保带私有 `PATH` 或凭据环境变量的同机可用 Solo ACP 引擎在先探后写下克隆成功。

3. **前端无损编辑弹窗与全部 3 个调用点闭合**
   - `src/IM/frontend/src/features/settings/nodes/custom-acp-worker-modal.tsx`：
     - 新增可选回调 `onClearError?: () => void`，并在以下时机调用以清除父级传入的粘滞 `errorMessage`（同时清除本地 `localError` 与 `saveFailureDetail`）：用户修改任意表单字段、点击「重新探测（`runProbe`）」、以及新建 Step 2 点击「← 上一步修改连接」；
     - 精确判定前端 `isDisplayNameOnlyEdit`：基于规范化后的 `validated.command`、`validated.args`（经 `parseLiteralArgs`）、`trimmedMode`（与 `editingItem.acp?.mode ?? ''` 比对）且 `validated.envUpdates.length === 0`；当编辑态仅修改显示名保存成功时，即使 `catalogItem.available === false` 也正常关闭弹窗；
     - 新建 Step 2 若保存遭遇 422 探测失败（`!isEdit && createStep === 2 && Boolean(topErrorText)`），在错误横幅提供显式「暂不验证，先保存配置」草稿兜底按钮（走 `skip_probe: true, enable: false, draft_probe_outcome: 'handshake_failed', draft_probe_detail: topErrorText`），用户可原地重试、一键返回 Step 1 修改连接、显式存为草稿或点「取消」离开；
     - 修正旧的 `saveFailureDetail` 兜底提示，不再误导用户称探测失败的配置已保存。
   - `src/IM/frontend/src/features/settings/nodes/custom-acp-env-fields.tsx`：在 `AcpTopBanners` 的 `topErrorText` 错误横幅支持可选草稿兜底按钮（供新建 Step 2 保存 422 失败使用）。
   - 3 个调用点全部接线闭合：
     - `src/IM/frontend/src/features/settings/nodes/node-runtime-settings-section.tsx`：传入 `onClearError={() => setAcpModalError(null)}`，并在编辑离线/草稿引擎仅改名成功时同样显示「已更新显示名称」顶部反馈；
     - `src/IM/frontend/src/desktop/desktop-local-node-detail-sections.tsx`：传入 `onClearError={() => setAcpModalError(null)}`；
     - `src/IM/frontend/src/features/onboarding/onboarding-page.tsx`：传入 `onClearError={() => setAcpModalError(null)}`，并将 `saveAcpWorker.onError` 改为使用 `getAgentConfigRequestDetail(err)` 提取干净的脱敏失败原因，不再暴露原始 HTTP URL/状态码串。

4. **随包内置 Skill 同步与模型可见上下文变化（Context Lifecycle & Before/After）**
   - **Consumer**：PA 主 Agent 按需加载内置 Skill `packages/personal-assistant/assets/personal-skills/nano-node-management/SKILL.md` 并调用 `node_management(action="upsert_acp_worker")`。
   - **Before**：`nano-node-management/SKILL.md:44` 仅写「调用 `upsert_acp_worker` 始终会执行实时探活并在返回 `catalog_item.acp` 中附带最新发现的 `available_modes` / `default_mode`」，且此前后端探测失败也会把坏配置落盘并返回 200（`available: false`）。
   - **After**：同步更新 `nano-node-management/SKILL.md:44`：明确告知 PA ① 非草稿 `upsert_acp_worker` 改为**先探后写**，实时探测失败会直接返回 `422 acp_worker_probe_failed` 且**不会修改或破坏既有配置与密文**，PA 应如实向主人说明原因并协助修正后重试，不得谎称已保存；② 若仅修改已有自定义 ACP 的显示名称（未改命令/参数/模式/环境变量且未新启用），节点跳过探活直接生效。
   - **Validation**：通过 `apps/im-server/tests/personal-node-management.test.ts` 验证 PA 调用 `upsert_acp_worker` 收到节点 `acp_worker_probe_failed` 时返回结构化 422 失败且无写入，并在 Gate 4 经独立 `agent-context-review` 核查 Skill 文本与工具返回契约一致性。

## 五端对齐矩阵

| 端 | 处置状态 | 说明 |
|---|---|---|
| `Web` | `native-sync` | 更新 `custom-acp-worker-modal.tsx`、`custom-acp-env-fields.tsx`、`node-runtime-settings-section.tsx`、`onboarding-page.tsx` 与单测，闭合 422 留页保表单、错误清除、Step 2 草稿兜底与仅改名顺滑关闭 |
| `Desktop (macOS)` | `shared` | 共享 `desktop-local-node-detail-sections.tsx`、`CustomAcpWorkerModal` 与 Node 本地管理面（`local-admin.ts` / `worker-catalog-service.ts`），无需修改 `apps/desktop/` Tauri 壳代码 |
| `Desktop (Windows)` | `shared` | 共享 `desktop-local-node-detail-sections.tsx`、`CustomAcpWorkerModal` 与 Node 本地管理面，无需修改 `apps/desktop/` Tauri 壳代码 |
| `iOS` | `platform-exempt` | iOS 客户端不提供本机节点管理与自定义 ACP 引擎配置弹窗（注：`onboarding-page.tsx` 命中 `creation` 旅程路径，Gate 4 `review.md` 将保留 `creation/iOS` 复核记录） |
| `Node (macOS / Windows / Linux)` | `native-sync` | 更新 `worker-models.ts`、`worker-catalog-service.ts`、`local-admin.ts`、`solo-bridge.ts` 与 `apps/im-server/src/node-control-helpers.ts`，实现先探后写、复用已验探测结果、并发隔离与免探改名 |

## 契约层增量 (delta-spec)

- `docs/specs/gateway/agent-capabilities.md`（锚点：`### Requirement: 节点支持在线与本地管理自定义 ACP v1 执行引擎、密文隔离与零 Token 探测`）：
  - **MODIFIED `#### Scenario: 在线新增或编辑本地自定义 ACP 引擎、密文隔离并免重启生效`**：
    - 补充在线控制面与本机离线管理面统一执行**保存前实时探测原子性保证**：非草稿保存（新建启用、改动 `command`/`args`/`mode`/环境变量或新启用已禁用引擎）时，节点先在内存合并密文执行零 Token 实时探测，探测失败直接返回 `422 acp_worker_probe_failed` 与脱敏详情，**绝不覆写既有 `config.yaml`/密文或新增不可用条目**；探测通过后原子落盘并复用本次已验探测结果刷新目录缓存（同引擎并发写按 `runtimeId` 串行且落盘前复检 `updating()`，指纹变更时安全回退重探）；编辑已有引擎若仅修改 `display_name`（或仅禁用且未改启动参数）则跳过实时探测直接生效。
    - 显式收窄既有末条不可用态子句的适用范围：原「若找不到命令、握手失败、超时或未登录，则标记不可用（`ready_for_main = false`）并在常规快照中保留分类原因与终端登录引导」仅适用于 `skip_probe: true` 草稿暂存以及后续刷新/运行时探测，不适用于非草稿保存期探测失败（后者直接拒写返 422）。
    - 保留既有 `env_keys`、三态密文、`available_modes`/`default_mode`、只读 `probe`、草稿 `skip_probe: true` 与 PA 禁 `skip_probe` 规则不变。

- `docs/specs/im/personal-agent.md`（锚点：`#### Scenario: 按主人原始指令执行节点日常运维修改`）：同步将 PA `upsert_acp_worker` 的“始终执行实时探活”更新为沿用节点先探后写（失败返 `422 acp_worker_probe_failed` 不写盘、工具错误码 `acp_worker_probe_failed`）与仅改名/仅禁用免探，保留禁止 `skip_probe` 规则。
- `docs/specs/im/agents-nodes.md`（锚点：`#### Scenario: Web 节点详情抽屉与首次引导在线新增、编辑与删除本地自定义 ACP 引擎`）：同步更新弹窗在 422 探活失败时的无损留页保表单、错误横幅清除、Step 2 草稿兜底与仅改名（含离线/草稿态）顺滑关闭契约。

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 1：先探后写原子性、跨进程真实产品旅程与 PA Context 审查 | 1. 在线（`worker-catalog-service.ts`）与离线（`local-admin.ts`）双路径是否在探测失败时零修改 `config.yaml`、`acp-worker-secrets.json` 与模型缓存并返回 `422 acp_worker_probe_failed` + 脱敏详情；`recordVerifiedProbe()` 是否刷新 `lastProbes`、`bumpCustomGeneration`、区分 `ready`/`no_models` 且防 30s 并发/升级竞态；`solo-bridge.ts` 是否以 `env_updates` 正确克隆带环境变量的 Solo ACP；<br>2. 真实隔离产品栈（`./scripts/e2e-up.sh` 启动 IM Server + Node + Web 前端）中，用户通过浏览器操作真实 `CustomAcpWorkerModal`：编辑已有可用 ACP 引擎改错参数点「保存修改」→ 422 报错留页保表单 → 修改清除旧错或点「取消」后原引擎完好可用；新建 Step 2 失败可退回或存草稿；编辑仅改显示名直接关闭弹窗并生效；<br>3. `nano-node-management/SKILL.md` 与 PA `upsert_acp_worker` 422 返回契约是否一致且能让模型准确理解「探测失败未落盘、不会覆盖旧配置」。 | `change-code-review` + `product-journey-review` + `agent-context-review`（Gate 4） | 核查完整 git diff、`docs/specs/gateway/agent-capabilities.md` 归并、Node/IM/Frontend Vitest，以及保留在临时证据目录中的 `./scripts/e2e-up.sh` 真实隔离栈 Playwright 旅程实测日志、截图与关键旅程录屏；同时审查 `nano-node-management/SKILL.md` 与 PA `personal-node-management.test.ts` 422 响应结构。 |

**关键旅程录屏**: 需要录制（Gate 4 在最终受审版本使用 Playwright 在 `./scripts/e2e-up.sh` 隔离 Web 桌面视口 `1440×900` 录制并自看核验）。覆盖旅程：① 编辑已有可用自定义 ACP 引擎改错参数 → 点「保存修改」触发 422 报错留页保表单 → 点「取消」确认原引擎完好可用；② 编辑已有自定义 ACP 引擎仅修改显示名称 → 点「保存修改」立即关闭弹窗并更新名称。录屏随最终回复交付，不提交仓库。

## 风险与回退

- **风险 1**：既有测试如果依赖 `upsertLocalNodeAcpWorker` / `applyNodeAcpWorkerUpsert` 在不可用命令下也能落盘，需核对并区分草稿测试（`skip_probe: true`）与先探后写拒写断言。
- **风险 2**：`onboarding-page.tsx` 触发 `check_platform_parity.py` 的 `JOURNEYS["creation"]` 门禁，须在 Gate 4 `review.md` 填写 `creation/iOS` `retained` 复核表（引用 `src/IM/ios/Tests/AssistantCreationRecoveryTests.swift`）。
- **回退**：改动集中在 Node 保存编排、IM 422 状态映射、弹窗错误状态管理与内置 Skill 文案，无持久化格式变更，可整包安全回退。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 全栈（IM + Node + Web） | `./scripts/e2e-down.sh` | `./scripts/e2e-up.sh` | 检查输出中的 IM/Frontend URL 返回 `200` 且节点在线 |

- 后端验证：`pnpm exec vitest run apps/node/tests/custom-acp-workers.test.ts apps/node/tests/solo-bridge-agents.test.ts apps/im-server/tests/node-runtime-settings.test.ts apps/im-server/tests/personal-node-management.test.ts`
- 前端验证：`pnpm --dir src/IM/frontend exec vitest run src/features/settings/nodes/custom-acp-worker.test.tsx`

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1` | 自定义 ACP 引擎先探后写、仅改名免探、前端无损弹窗与 PA Skill 同步 | — | A | `apps/node/src/worker-models.ts`、`apps/node/src/worker-catalog-service.ts`、`apps/node/src/local-admin.ts`、`apps/node/src/solo-bridge.ts`、`apps/im-server/src/node-control-helpers.ts`、`packages/personal-assistant/assets/personal-skills/nano-node-management/SKILL.md`、`src/IM/frontend/src/features/settings/nodes/custom-acp-worker-modal.tsx`、`src/IM/frontend/src/features/settings/nodes/custom-acp-env-fields.tsx`、`src/IM/frontend/src/features/settings/nodes/node-runtime-settings-section.tsx`、`src/IM/frontend/src/desktop/desktop-local-node-detail-sections.tsx`、`src/IM/frontend/src/features/onboarding/onboarding-page.tsx`、`apps/node/tests/custom-acp-workers.test.ts`、`apps/im-server/tests/node-runtime-settings.test.ts`、`apps/im-server/tests/personal-node-management.test.ts`、`src/IM/frontend/src/features/settings/nodes/custom-acp-worker.test.tsx`、`docs/specs/gateway/agent-capabilities.md` | `[reviewer]` 1) 真实隔离栈与双路径单测证实编辑改错参数返 `422 acp_worker_probe_failed`、原 `config.yaml`/密文/缓存完好无损、弹窗留页保表单且改输入/重探/返回即清旧错；2) 新建非草稿失败不写盘，Step 2 422 失败可返回或显式存草稿，`OnboardingPage` 展示干净失败详情；3) 探测通过后 `recordVerifiedProbe` 刷新 `lastProbes` 并仅探测一次；4) 仅改名/仅禁用跳过探测直接生效并关闭弹窗；5) `nano-node-management/SKILL.md` 与 422 契约一致；`[worker]` Node/IM/Frontend Vitest、typecheck、真实隔离旅程与录屏、`docs-check`、`check_platform_parity.py`、`contract-inventory` 全绿且独立审查 `Approved` |
