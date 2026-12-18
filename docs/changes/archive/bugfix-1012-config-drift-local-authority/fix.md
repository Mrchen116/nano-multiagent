# bugfix-1012-config-drift-local-authority: 消除双端配置指纹漂移并以节点本地 config.yaml 为权威收敛 IM 镜像

## Relations

- Related: `bugfix-467-register-seed-agent-config`、`feat-676-role-memory-dreaming`、`feat-932-cli-main-agent-runtimes`、`bugfix-994-settings-catalog-save-isolation`

## 原始报告

> 12. [P2] 能力设置保存频繁 409（整配置指纹乐观并发，无关变更也冲突） 现象：agent 能力页点保存报红字"保存前配置已发生变化…409: Node configuration no longer matches the expected previous state"，须刷新配置重新选择再重试。

用户确认：
> "不是最终以本地为主吗"

确认结论：Node 本地 `config.yaml` 是配置权威真值（与 `SPEC.md` 及 `apps/node/src/configuration.ts` 一致），IM 持有配置操作账本（`agent_config_operations`）与非密钥投影镜像（`agent_profiles`），不另设独立“IM 期望版本”压过本地权威配置。

## 现象 / 复现

1. **重启后 `features.dreaming` 单边注入导致必现 409**：
   - `config.yaml` 中某 Agent 的 `features` 未显式写入 `dreaming`（如 `{}` 或仅含其他开关），IM `agent_profiles.features_json` 同样不含 `dreaming`。
   - Node 重启调用 `NodeConfiguration.read()` 后，内存中 `agent.features` 被单边注入 `dreaming: true`，`configuration.current(agentId)` 与 `agentConfigurationFingerprint(current)` 随之变化。
   - 用户在能力页保存配置时，IM 基于 `agent_profiles` 计算的 `expected_previous_fingerprint` 不含 `dreaming: true`，与 Node 侧指纹不等，必现 `409 operation_conflict`（`Node configuration no longer matches the expected previous state`）。
2. **首次注册播种漏字段导致首存即 409**：
   - 本地 `config.yaml` 配置了非默认 `main_runtime`（如 `claude-code`）、`execution_mode: 'native'` 或自定义 `worker_policy` 的 Agent 首次 `node.register` 时，IM 仅播种旧字段集合，漏写 `main_runtime`、`execution_mode`、`worker_policy_json`，导致 IM 镜像与 Node 出生即分叉，首次保存必现 409。
3. **漂移后无本地权威收敛路径，形成 409 死循环**：
   - 一旦 IM 镜像与本地 `config.yaml` 出现任何漂移（本地编辑、升级/迁移、历史漏播种、预修复期磁盘已有 `dreaming: true`），`node.register` 重连仅在 `!existed` 时写镜像，`GET /im/v1/agents/:id/config?source=live` 排除 `workspace_root`/`features`/`heartbeat_json`/`work_mode` 且不回写 `agent_profiles`，`PATCH /config` 遇到 `operation_conflict` 后刷新 `/settings` 仍读到旧 `agent_profiles`，导致反复 409。
4. **409 报错缺少可诊断字段线索**：
   - `packages/personal-assistant/src/configuration.ts` 拒绝 `operation_conflict` 时只返回固定文本 `Node configuration no longer matches the expected previous state`，不记录也不提示哪些规范字段存在差异，线上排障难以定位漂移源。

## 根因

### 1. 原始设计意图与必须保住的不变量

- **Dreaming 默认开启与双端规范配置（`feat-676-role-memory-dreaming`，引入提交 `5d5697d46`）**：
  - 原始意图：新文档记忆默认启用自动 Dreaming，且不受已退休的 `memory_curation: false` / `skill_creation: false` 影响；`NodeConfiguration.runtime()` 已在运行态默认 `{ dreaming: true, ...canonical.features }`。
  - 为什么错能进来：`NodeConfiguration.read()`（`apps/node/src/configuration.ts:155`）额外把 `dreaming: true` 注入回内存中的 `agent.features`，使 `configuration.current()`（供指纹比较的规范视图）单边偏离 `config.yaml` 与 IM `storedFeatures()`。
  - **必须保住的不变量**：`NodeConfiguration.runtime()` 对缺省 `dreaming` 仍默认 `true`、显式 `dreaming: false` 仍关闭、退休键 `memory_curation`/`skill_creation` 仍被剥离；既有的 `agentConfigurationFingerprint` / `candidateFingerprint` 哈希公式不变，保证 SQLite 中已有 pending receipt 哈希完全兼容。
- **首次注册播种与本地权威镜像（`bugfix-467-register-seed-agent-config`、`9336eb393`、`feat-932-cli-main-agent-runtimes`）**：
  - 原始意图：`bugfix-467` 确立了“注册即播种本地真值，不制造空壳”；后续 TS 架构中 Node 已不再在重连时从 IM 拉取配置覆盖 `config.yaml`，而是以本地 `config.yaml` 为权威，由 `agent_config_operations`（write-ahead receipt）协调 IM 发起的变更。
  - 为什么错能进来：`gateway.ts:635` 的首次播种 SQL 停留在早期字段集，新增 `main_runtime`、`execution_mode`、`worker_policy_json` 时漏同步；`gateway.ts:631` 与 `control-work.test.ts:51` 沿用了旧 Python 时期“重连不得覆盖 IM 期望版本”的假设；`control-routes.ts:464-475` 沿用了旧 `source=live` 排除列表且只拼响应不收敛 `agent_profiles`。
  - **必须保住的不变量**：
    1. 存在活动配置操作（`agent_config_operations.status IN ('pending','gateway_applied','compensating')`）、创建播种（`registration_seed = 1` / `pending_create_operation_id IS NOT NULL`）或删除进行中（`agent_deletions`）时，重连与 `source=live` **绝不**覆盖 `agent_profiles` 或推进 `profile_version`，确保 `ops.recover` 完整恢复原操作。
    2. 收敛**绝不**覆盖 IM 自有权威字段（`owner_id`、`space_id`、`node_id`、`description`、`avatar_variant`、`workspace_is_default`、`registration_seed`、`pending_create_operation_id`、`personal_agent_bindings`）及不可变的 `work_mode`；`live` 负载省略的字段不把持久值清空。
    3. 当本地配置与 IM 镜像指纹一致时，重连与 `source=live` **不写库、不递增 `profile_version`**，避免无漂移重连干扰正在编辑的页面。
    4. 当检测到真实漂移并收敛时，递增 `profile_version`，使过期打开页能通过乐观锁识别变化而非静默覆盖；`PATCH /config` 遇到 `operation_conflict` 时仍返回 409（不自动覆盖用户草稿），同时尽力从 Node 同步最新镜像以便用户刷新后一次重试成功。
- **409 冲突可诊断性（`packages/personal-assistant/src/configuration.ts:84-86`）**：
  - **必须保住的不变量**：诊断信息与错误消息仅包含安全、非密钥的规范字段名（如 `features.dreaming`、`main_runtime`、`display_name`），绝不泄露字段值、密钥、提示词正文或内部凭证。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 代码正确性与不变量审查 | 双端指纹是否对称且保持历史 receipt 兼容；首次注册播种字段是否完整；重连 / `source=live` / `operation_conflict` 收敛是否严格守住 pending op 与 IM 自有字段不变量；409 诊断是否零密钥泄露 | `change-code-review` | 针对性 TDD 回归单测 + `@nano/personal-assistant`、`@nano/im-server`、`@nano/node` 全量包测试 + `git diff --check` |

**Platform-Parity-Exempt**: 纯 Node / PA / IM 后端配置同步与冲突诊断修复，不改动 HTTP 契约 schema、Web 前端或 iOS 客户端代码。

**关键旅程录屏**: 不录：纯后端配置指纹对称性与本地权威收敛修复，无可见 UI 变更，由双端单元与集成测试直接覆盖复现与修复验证。

## 修复

1. **消除 `NodeConfiguration.read()` 的 `features.dreaming` 单边注入（`apps/node/src/configuration.ts`）**：
   - 将 `NodeConfiguration.read()` 中的 `agent.features = { dreaming: true, ...canonicalAgentConfiguration(agent).features }` 改为 `agent.features = canonicalAgentConfiguration(agent).features`，仅剥离已退休的 `memory_curation`/`skill_creation`，不再向规范配置与指纹视图单边注入 `dreaming: true`。
   - `NodeConfiguration.runtime()` 保持 `{ dreaming: true, ...canonical.features }`，运行态默认 Dreaming 开启与显式 `dreaming: false` 语义不变；`agentConfigurationFingerprint` / `candidateFingerprint` 哈希公式不变，保持历史 pending receipt 兼容。
2. **补全首次 `node.register` 播种字段（`apps/im-server/src/gateway.ts`）**：
   - `!existed && p.agent_configurations?.[id]` 的首次播种 SQL 补齐 `main_runtime`、`execution_mode`、`worker_policy_json` 及 `workspace_root = COALESCE(?, workspace_root)`，避免非默认主引擎 / `native` 模式 / 自定义 `worker_policy` Agent 首存即 409。
3. **建立本地权威 IM 镜像收敛（`apps/im-server/src/control.ts`、`apps/im-server/src/configuration-assembly.ts`、`apps/im-server/src/gateway.ts`、`apps/im-server/src/control-routes.ts`）**：
   - 新增公共函数 `convergeAgentProfileFromNode(db, profile, incoming, options?)`：仅在无活动配置操作（`status IN ('pending','gateway_applied','compensating')`）、无在途创建播种（`registration_seed` / `pending_create_operation_id`）且无删除进行中时，将 `incoming` 中显式出现的规范字段合并并规范化后与 `fromProfile(profile)` 比对指纹；指纹一致时不写库不递增版本；指纹不同时在 `WHERE agent_id=? AND profile_version=?` 乐观 CAS 保护下更新镜像并递增 `profile_version`，同时严格保留 `owner_id`、`space_id`、`node_id`、`description`、`avatar_variant`、`workspace_is_default`、`personal_agent_bindings` 身份列（`binding_id`/`owner_id`/`node_id`/`node_epoch`/`conversation_id`/`request_key`/`status`）及不可变 `work_mode`，省略字段不覆盖持久值。
   - 抽取事务内共享投影辅助函数 `syncMirroredIdentityAndTitleProjectionsInTx`，在 `ConfigOperations.commit()` 与 `convergeAgentProfileFromNode()` 中统一同步 `users.display_name`、`personal_agent_bindings.display_name`、`pa_binding_scopes.collaboration_scope` 以及非自定义会话标题（`WHERE title_is_custom=0` 的 PA 主对话标题与 `<prevName> · ` 前缀外部渠道对话标题）。
   - 在三个入口接入本地权威收敛：
     - `node.register` 干净重连（`existed && !operation && p.agent_configurations?.[id]`）；并将已由 `scopeTransitions` 处理过的 Agent 从 `gateway.ts` 尾部 `revokeLostTaskContextAccess` 的 `before` 集合排除，避免重连收窄 `collaboration_scope` 时产生双倍 `task_context_revocations` 记录和重复撤销系统消息；
     - `GET /im/v1/agents/:id/config?source=live`（在 `ops.recover` 之后合并含 `features`、`heartbeat_json`、`workspace_root`、`main_runtime`、`execution_mode`、`worker_policy` 在内的全部规范字段并回写镜像）；
     - `ConfigOperations.resolve()` 收到 `operation_conflict` 拒绝后，保持返回 409 不自动覆盖用户草稿，同时通过 `readLiveConfig` 尽力拉取 `agent.config.get` 收敛 IM 镜像，使前端刷新 `/settings` 后一次重试即可成功。
4. **409 冲突可诊断字段输出（`packages/personal-assistant/src/configuration.ts`、`packages/personal-assistant/src/index.ts`、`apps/node/src/main.ts`）**：
   - 新增 `diffCanonicalConfigurationFields(current, candidate)`（导出于 `@nano/personal-assistant`）与可选 `onConflict` 回调：仅提取安全非密钥的规范字段名（将布尔 feature 细化为 `features.<key>`，绝不输出任何值或密钥），写入 `operation_conflict` 拒绝消息；先持久化拒绝 receipt，再在 `try { ... } catch {}` 中尽力调用 `onConflict` 记录 Node `stderr` 结构化诊断日志，确保诊断回调异常绝不阻断冲突回执落盘。

## 验证

- **TDD 红转绿 + Gate 4 审查回归补齐**：覆盖 4 类根因及 Gate 4 审查提出的 3 项发现（重连收窄 `collaboration_scope` 单次撤销、PA 名称/范围与非自定义会话标题投影同步、`onConflict` 抛错保护）。
- **构建与类型检查**：
  - `pnpm --filter @nano/product-contracts build` — 通过
  - `pnpm --filter @nano/personal-assistant build` — 通过
  - `pnpm --filter @nano/im-server build` — 通过
  - `pnpm --filter @nano/node build` — 通过
- **架构依赖红线**：
  - `pytest tests/contract/test_runtime_dependency_contract.py` — 16/16 passed
- **新增/更新回归测试**：
  - `apps/node/tests/document-memory-configuration.test.ts`（3/3 passed）：验证 `NodeConfiguration.read()` 不注入 `dreaming: true` 到 `current().features` 与指纹，同时 `runtime().features.dreaming` 仍为 `true`。
  - `packages/personal-assistant/tests/configuration.test.ts`（10/10 passed）：验证 `operation_conflict` 输出非密钥差异字段名（含 `features.dreaming`、`main_runtime` 等）、不泄露字段值，且 `onConflict` 抛错时仍可靠持久化拒绝回执。
  - `apps/im-server/tests/config-drift-local-authority.test.ts`（9/9 passed）：覆盖首次播种（`main_runtime`/`execution_mode`/`worker_policy`）、干净重连收敛与无漂移不升版本、IM 自有元数据保护、`pending`/`gateway_applied`/`registration_seed` 保护、`GET /config?source=live` 完整收敛与省略字段保护、`operation_conflict` 后刷新一次重试成功、重连收窄 `collaboration_scope` 仅产生 1 条 `task_context_revocations` 与 1 条可见撤销消息、以及 PA 本地改名与收窄范围同步投影且不破坏绑定身份和自定义标题。
  - `apps/im-server/tests/e2e/control-work.test.ts`（5/5 passed）：对齐本地权威重连与 `source=live` 收敛契约。
- **全量包测试**：
  - `pnpm exec vitest run packages/personal-assistant/tests` — 62/62 files passed, 490/490 tests passed
  - `pnpm exec vitest run apps/node/tests` — 48 passed + 1 skipped；受主机并发负载影响的重型 DSH 进程测试 `global-relay-scale.test.ts` 串行复跑 2/2 passed（`runtime-fs-recovery.test.ts` 在本仓首轮验证 3/3 passed，后续在高负载下出现既有 DSH 启动时序抖动 `DSH runtime unavailable`，与本变更无关）
  - `pnpm exec vitest run apps/im-server/tests` — 165/165 可运行文件全过（首轮 162 passed + 3 例主机高负载 15s 超时文件 `control-work.test.ts`、`user-avatar.test.ts`、`work-message-focus.test.ts` 串行复跑 10/10 全过，合计 900/900 tests passed；其余 3 个前端集成契约测试因独立 worktree 未安装 `src/IM/frontend/node_modules` 缺少 `zustand` 无法导入，已核对本变更未修改 HTTP 契约）
- **格式检查**：`git diff --check` 无输出通过。
