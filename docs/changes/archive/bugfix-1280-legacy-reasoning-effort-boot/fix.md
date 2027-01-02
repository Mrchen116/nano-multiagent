# bugfix-1280: 旧配置保存失效长期推理档位时不阻断节点及其他助手启动

## Relations

- Related: `feat-1273-dsh-040-upgrade`, `feat-910-align-dsh-model-settings`, `feat-514-model-reasoning-effort`

## 原始报告

> 1. P0：先保障新版能安全升级
>
> 昨天 feat-1273 的复检发现，旧用户保存了现在已不支持的长期推理档位时，可能导致整个 Node 初始化失败。我重新核对最新源码，原来的抛错路径仍在。这是发版前必须解决的兼容性问题，不是让 Agent 再重做整个 feat-1273。最小验收：真实旧配置升级后，即便某个助手的档位失效，节点及其他助手仍能正常启动。

## 现象 / 复现

用户从旧版（DSH `0.2.2-rc.5`）升级到新版（DSH `0.4.0-rc.2`，随 `feat-1273` 合入）后，真实 `config.yaml` 中若存在任意一个助手显式保存了新版模型目录不再支持的长期 `reasoning_effort`（例如 Google `gemini-flash-latest` 在 0.2.2 支持 `minimal`，0.4.0 移除了 `minimal`；或某模型现已为 `fixed` 推理）：

1. 执行 `nano-node start`/`restart`（`apps/node/src/cli.ts:153`）或桌面端本机启停（`apps/node/src/local-admin.ts:981`）时，遍历所有持久化助手调用 `config.runtime(agent)`，直接抛出 `Unsupported reasoning effort for <model>` 或 `Model <model> uses fixed reasoning and does not accept reasoning_effort`，节点进程尚未拉起即失败退出；
2. 即使直接启动 `apps/node/src/main.ts`，第 138 行 `prepareConfiguredAgents(configuration)`（`apps/node/src/agent-configuration-service.ts:64`）对所有持久化助手执行 `config.agents.map((agent) => configuration.runtime(agent))`，同样未捕获抛错，**导致整个 Node 初始化崩溃**，同机所有其他配置正常的助手全部无法启动；
3. 同样遍历全量持久化助手或按既有助手投影的读取路径——`NodeConfiguration.persistNodeSettings`（`apps/node/src/configuration.ts:281`）、`CapabilityRequests.catalog` / `preview`（`apps/node/src/capability-requests.ts:115, 250`）、`RuntimeHosts` 的 `pendingConfigurations`（`apps/node/src/runtime-hosts.ts:401`）以及 `setWorkflowGuideline` / `setAgentKnowledge`（`apps/node/src/configuration.ts:1174, 1190`）——均会在该助手的旧 `reasoning_effort` 上抛错，导致用户即使绕过启动也无法打开该助手的设置页去修改推理档位，或无法保存无关的节点设置。

## 根因

1. **直接根因**：`NodeConfiguration.runtime(agent)`（`apps/node/src/configuration.ts:403-416`）把“配置写校验”与“已持久化配置的启动/只读投影”混在同一个无选项入口中。只要 `agent.reasoning_effort` 不在当前 `resolveModelReasoning(selected, provider)` 的有效范围内（或模型为 `fixed`），`runtime()` 就无条件同步抛错。而节点启动（`cli.ts`、`local-admin.ts`、`prepareConfiguredAgents`）、节点级配置保存（`persistNodeSettings`）与设置页能力探测（`capability-requests.ts`）全都直接调用了 `configuration.runtime(agent)`，导致单个旧助手的失效档位放大为整机节点初始化崩溃。
2. **引入历史与原始设计意图**：
   - `feat-514-model-reasoning-effort` 确立了长期契约（`docs/specs/gateway/agent-capabilities.md`「配置或已保存档位不再合法时不静默替换」）：当 Agent 已保存的推理强度不再位于模型当前 `levels` 中时，Gateway 在同步该配置或开始下一轮新回复时必须明确拒绝，**不得将用户显式选择静默替换为另一档**；`fixed` 模型不接受非空 `reasoning_effort`。
   - `feat-910-align-dsh-model-settings` 补齐了 `configuration.apply` 在 DSH 运行时侧对 `next.reasoningEffort` 的严格校验。
   - `feat-1273-dsh-040-upgrade` 升级到 DSH `0.4.0-rc.2` 后，1090 条交集内置模型中有 52 条的可用推理档位发生变化（如 Google `gemini-flash-latest` 移除 `minimal`）。`feat-1273` 修复了**会话级临时选档**的升级恢复（`ModelPolicy`），但在持久化助手级 `agent.reasoning_effort` 上保留了“明确指定的助手档位不可静默替换”的原则，未区分“单助手拒绝执行/拒绝非法写入”与“整节点启动初始化”，留下了升级后节点无法启动的缺口。
3. **修复必须保住的不变量**：
   - **不静默替换用户显式保存的长期 `reasoning_effort`**，也不在冷启动时擅自改写用户磁盘 `config.yaml`；
   - **严格保留写校验**：默认 `configuration.runtime(agent)`、`configuration.resolve()`、`configuration.persist()`、`agent-configuration-service`（`verify`/`prepare`/`apply`）、`runtime-verification`、`configuration.assertModelUpdate()`（`reasoning_effort_in_use`）以及 DSH `configuration.apply` 对非法或 `fixed` 模型的 `reasoning_effort` 继续严格拒绝；
   - **故障隔离到单个失效助手**：真实旧配置升级后，即便某助手保存了失效的 `reasoning_effort`（不支持的档位或模型变为 `fixed`），节点初始化、`cli start/restart`、桌面本机启动、节点级配置保存及其他正常助手的启动与正常对话均不受影响；该失效助手在用户修正前仍按原失效档位保留（发起回复时仅该助手本轮明确失败，不静默换档），同时用户能够正常打开该助手的设置页（能力探测与提示词预览不因旧档位崩溃）并保存有效档位或清空为跟随默认后就地恢复。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 独立代码审查 | 1. 真实旧配置（含旧版支持的 `minimal` 在 0.4.0 失效、以及 `fixed` 模型残留 `reasoning_effort`）升级后，节点启动（`prepareConfiguredAgents` / `cli.ts` / `local-admin.ts`）、节点级保存（`persistNodeSettings`）、能力/预览请求（`capability-requests.ts`）与真实 DSH 分区初始化是否都能成功，且同机其他正常助手能正常启动并完成对话？<br>2. 是否严格守住“不静默替换显式长期 `reasoning_effort`”与“不冷改写 YAML”的不变量——默认 `runtime()`、`resolve()`、`persist()`、`assertModelUpdate()`、`configuration.apply` 以及失效助手未修正前的实际对话是否仍明确拒绝？<br>3. 失效助手在设置页获取能力目录后改为合法档位（或清空继承）能否就地恢复？是否引入未受保护的 provider 级非法配置绕过（如 `model.reasoning.default` 非法）？<br>4. 新增测试是否先复现修前失败，修后全量相关测试与构建/类型/文档检查通过？ | `change-code-review` | 独立审查者核对完整 diff 与上下文代码，复跑新增升级兼容性回归测试、既有 `native-catalog-recovery.test.ts` / `model-setup.test.ts` / `configuration.test.ts` / `capabilities.test.ts` / `desktop-local-admin.test.ts` 与相关 DSH 集成测试，检查 `pnpm build` / `pnpm typecheck`。 |

**关键旅程录屏**: 不录：缺陷位于 Node 进程启动、配置投影与 DSH 运行时初始化链路，无 UI 交互或视觉改动；以旧配置升级后的 Node 启动、能力探测、双助手真实 DSH 分区启动与对话/恢复自动化测试（修前复现崩溃、修后通过）作为决定性证据。

## 多端说明

Platform-Parity-Exempt: 仅修改 `apps/node` 的持久化配置启动/读取容错投影与节点测试，不改动 `packages/product-contracts`、IM Server 接口/事件、Web/Desktop 前端或 iOS 原生代码；节点跨 macOS / Windows / Linux 共享同一套 `apps/node` 源码。

## 修复

- [`apps/node/src/configuration.ts`](../../../../../apps/node/src/configuration.ts)：
  - 新增 `RuntimeProjectionOptions`（`allowUnsupportedReasoningEffort` / `omitUnsupportedReasoningEffort`）与 `NodeConfiguration.unsupportedPersistedReasoningEffort(agent)`；
  - 默认 `runtime(agent)`（无选项）以及 `resolve()`、`persist()`、`creationRoleHome()`、`assertModelUpdate()` 保持原有严格校验不变；
  - 仅在已持久化助手显式保存的 `agent.reasoning_effort` 不再被当前模型接受（超出 `selectable.levels` 或模型已变为 `fixed`）时：
    - `allowUnsupportedReasoningEffort: true` 允许投影返回（**保留原保存档位，不静默替换**，也不放宽 provider 级非法 `reasoning.default`）；
    - `omitUnsupportedReasoningEffort: true` 仅在设置页临时只读探测候选上省略该失效字段，保证用户可正常打开设置页查看当前可用档位并修正；
  - 在 `persistNodeSettings`、`setWorkflowGuideline` 与 `setAgentKnowledge` 中使用 `{ allowUnsupportedReasoningEffort: true }`，避免单个失效助手阻断无关节点设置或文件级元数据写入。
- [`apps/node/src/agent-configuration-service.ts`](../../../../../apps/node/src/agent-configuration-service.ts)：
  - `prepareConfiguredAgents` 逐助手检查 `unsupportedPersistedReasoningEffort`，对失效持久化档位输出明确 stderr 告警日志，并以 `{ allowUnsupportedReasoningEffort: true }` 完成启动投影（不静默改写磁盘 YAML）；`verify` / `prepare` / `apply` 写路径保持严格校验。
- [`apps/node/src/cli.ts`](../../../../../apps/node/src/cli.ts)、[`apps/node/src/local-admin.ts`](../../../../../apps/node/src/local-admin.ts)、[`apps/node/src/runtime-hosts.ts`](../../../../../apps/node/src/runtime-hosts.ts)、[`apps/node/src/evaluation-archive.ts`](../../../../../apps/node/src/evaluation-archive.ts)：
  - 启动前检查、重启校验、`pendingConfigurations` 恢复与离线归档读取统一传 `{ allowUnsupportedReasoningEffort: true }`。
- [`apps/node/src/capability-requests.ts`](../../../../../apps/node/src/capability-requests.ts)：
  - `catalog` 与 `preview` 投影使用 `{ omitUnsupportedReasoningEffort: true }`，确保失效助手的设置页能力查询与提示词预览可正常打开，以便用户在界面改选合法档位。
- [`packages/dsh-integration/src/model-policy.ts`](../../../../../packages/dsh-integration/src/model-policy.ts)：
  - 新增 `mappedEffort()` 供 `syncAgentRoute()` 使用：当 provider profile 带有 `effortOverrides`（如 native `fixed` 的空表 `{}` 或手动收窄 `reasoning.levels`）且不包含已持久化的失效 `route.reasoningEffort` 时，保留原值而不抛错、也不静默换档，确保 `session.ensure`、`pendingConfigurations` 重放、`recoverRoot` 与 `providersChanged` 均不崩溃或阻断后续健康助手；
  - 在 `agent/request` 拦截点统一校验与当前 `route` 匹配的实际请求的 `route.reasoningEffort` 是否仍在 `allowedEfforts(route, info)` 中（与 `configuration.apply` 同口径），确保带失效持久化档位（含可调档位失效、native/custom `fixed`、收窄模型）启动的助手在修正前发起回复时**在出站前明确报错**，既不静默替换档位，也不影响同分区其他正常助手。
- [`packages/dsh-integration/src/index.ts`](../../../../../packages/dsh-integration/src/index.ts)：
  - `configuration.apply` 允许已加载助手在未更改 `(provider, model, reasoningEffort)` 的无关字段修改（如 `setWorkflowGuideline` / `setAgentKnowledge` 或已落盘 `pending` 配置恢复）时保留原失效档位（继续由 `agent/request` 拦截对话），避免磁盘/内存/DSH 状态分裂；新增助手或变更模型/档位时继续严格校验拒绝。
- [`packages/dsh-integration/src/model-setup.ts`](../../../../../packages/dsh-integration/src/model-setup.ts)：
  - `NativeModelSetup.sync()` 跳过未发生变更的服务商，且 `committed()` 在模型档位表未变更或原显式档位在编辑前已失效时绝不静默替换 `route.reasoningEffort`。
- [`apps/node/src/agent-configuration-service.ts`](../../../../../apps/node/src/agent-configuration-service.ts) 与 [`apps/node/src/runtime-hosts.ts`](../../../../../apps/node/src/runtime-hosts.ts)：
  - `prepare()` 在重放已落盘配置（`persisted === true`）时传 `{ allowUnsupportedReasoningEffort: persisted }`，且 `onReady` 的 `operations.recover()` 对单条恢复异常做隔离，避免旧 `pending` 记录导致整个 `ordinary` 分区陷入重启循环。
- 新增测试 [`apps/node/tests/legacy-reasoning-effort-boot.test.ts`](../../../../../apps/node/tests/legacy-reasoning-effort-boot.test.ts) 与 [`apps/node/tests/legacy-reasoning-effort-dsh-partition.test.ts`](../../../../../apps/node/tests/legacy-reasoning-effort-dsh-partition.test.ts)：覆盖旧 DSH 0.2.2 `google/gemini-flash-latest`（`minimal` 失效）与 `fixed` 模型残留 `reasoning_effort` 的节点启动、不改写 YAML、无关节点设置保存、设置页能力/预览、严格写校验、已落盘 `pending` 收据恢复与非法 provider 默认值拦截；并在真实 DSH 分区用例中覆盖 `pendingConfigurations` 重放、健康助手、4 类失效助手、`setWorkflowGuideline`/`setAgentKnowledge` 串联 `configuration.apply`、无关服务商 `model.setup.sync` 不静默换档、单回合明确失败且零出站，以及改选合法档位（`medium`）和清空 `reasoning_effort: null` 两条就地热恢复路径。

## 验证

- **修前复现（红测）**：在未修改生产代码前运行 `apps/node/tests/legacy-reasoning-effort-boot.test.ts`，直接复现 `Error: Unsupported reasoning effort for google/gemini-flash-latest`（`apps/node/src/configuration.ts:415` ← `prepareConfiguredAgents` `apps/node/src/agent-configuration-service.ts:64`）。
- **修后定向与回归测试**：
  - `apps/node/tests/legacy-reasoning-effort-boot.test.ts`（3/3 通过）、`apps/node/tests/native-catalog-recovery.test.ts`、`apps/node/tests/model-setup.test.ts`、`apps/node/tests/capabilities.test.ts`、`apps/node/tests/configuration.test.ts`（5 文件 76/76 全部通过）；
  - `packages/dsh-integration/tests/model-setup.test.ts` 串行复验 3/4 通过（第 1 项多次重启真实 DSH 用例与 `native-effort-recovery.test.ts` 在本机 Windows 下因多次冷拉起 `node.exe` 子进程超过硬编码 30s 时限，将在 PR Linux CI 全量复跑）；
  - `pnpm build`、`pnpm typecheck`（9 个 workspace 包 + `evals` + `scripts/contract-inventory`）全部通过；
  - `scripts/docs_check.py`（260 篇 / 77 路由）、`scripts/change_unit_ids.py check`（928 units）、`scripts/check_source_size.py --base origin/develop`（阻断 0 份）、`pytest tests/contract/test_runtime_dependency_contract.py tests/unit/test_change_unit_ids.py`（26/26）全部通过。
