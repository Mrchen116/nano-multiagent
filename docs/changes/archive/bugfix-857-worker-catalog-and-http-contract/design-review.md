# Design Review — bugfix-857-worker-catalog-and-http-contract

## Round 1

- **reviewer**: Antigravity (`change-design-reviewer` subagent, `502925b9-b93d-4f54-94c8-ff92b7d93012`)
- **target**: `docs/changes/bugfix-857-worker-catalog-and-http-contract/{incident.md,design.md,specs/im/agents-nodes.md,specs/im/desktop-client.md,specs/gateway/agent-capabilities.md,milestones/M1-worker-catalog-and-http-contract/.gitkeep}`
- **review_mode**: `full`
- **mode_reason**: Gate 2 首轮（R1）独立设计审查，完整核实 `design.md`、三份 delta-spec、M1 退出标准及 Runbook 与 worktree 真实代码及现行 `docs/specs/` 契约的一致性。
- **started_at**: `2026-12-03T16:17:37+09:00`
- **completed_at**: `2026-12-03T16:26:00+09:00`
- **duration**: `8m23s`

### Verdict

**Issues Found** — `4 CRITICAL` / `2 WARNING` / `3 Recommendations`

---

### Coverage 与证据

1. **现状与真实组装入口核实**：
   - **IM HTTP 契约与反代 415 链路**：核实 `packages/product-contracts/src/im-http-routes.ts` 确存在 12 条 `POST: 'optional-json'` 路由；`im-control-http.ts`（`refreshWorkers`）、`im-channel-http.ts`（`reconnect`、`retryRemoval`）、`im-event-source-http.ts`（`rotate`、`retry`、`oauthStart`、`confirm`、`cancel`）确为 8 条未传 `bodySchema` 的操作；`im-chat-http.ts`（`wsTicket`、`joinConversation`）与 `im-identity-http.ts`（`createMemberResetLink`、`revokeInvite`）以及 iOS 全部发端（`IMClient.swift`、`UserStream.swift`、`SettingsModels.swift`、`ChatMessageView.swift`、`ConversationView.swift`、`AgentChannelsView.swift`）和 Desktop Rust（`generated_desktop_http.rs` `WS_TICKET: Endpoint<true>`、`host_server.rs` `handle_im_auth_logout`）均已发 JSON `{}`；`apps/im-server/src/server.ts`（L174-184）与全部 12 条 route handler（`control-routes.ts`、`channels.ts`、`event-sources.ts`、`event-source-proposals.ts`、`identity-routes.ts`）均不依赖空 body；`scripts/contract-inventory/typescript.ts`（L289）在路由改为 `'json'` 后会自动将这 12 条纳入 `missing-json-body` 静态检查。
   - **Desktop 代码生成产物与本地卡片链路**：核实 `package.json`（L12）的 `check:client-contracts` 同时校验 `scripts/generate-client-contracts.ts --check` 与 `scripts/generate-desktop-http.ts --check`；`scripts/generate-desktop-http.ts`（L224）+ `scripts/render-desktop-local.ts` 会将 `desktop-local-wire.ts` 中的 `worker` schema 编译至 `apps/desktop/src/generated_desktop_http.rs` 与 `apps/desktop/src/generated_desktop_local.rs`（见 `R1-C4`）。同时核实 `desktop-local-computer-card.tsx`（L164-172、L189-199）与 `local-admin.ts`（L292-300）在编辑/刷新时会覆写运行中快照（见 `R1-C4`）。
   - **Node 服务 PATH、桥接、启动自愈与测试护栏**：核实 `apps/node/src/main.ts` 真实组装顺序（`applyGatewayEnvironment` → `providerProfiles` → `workerModelCatalog` → `RuntimeSupervisor` → `localBridge` → 启动预热 → `relay.start()`）及 `packages/dsh-integration/src/client.ts`（L130）+ `local-workers/cli-environment.ts` + `cli-process.ts`（L42）对 `process.env.PATH` 的继承链路成立；但发现 `main.ts`（L94-99、L1211-1214）中 `refreshWorkerCatalogAndBroadcast(false)` 与“目录变化时广播 `node.capabilities.changed`”直接矛盾（见 `R1-C3`），`worker-models.ts`（L729-732）的 `persist()` 用 `.catch(() => {})` 吞掉了写护栏异常（见 `R1-C2`），以及 `local-admin.ts`（L310）离线刷新漏修 `probeEnv` PATH 覆写（见 `R1-W2`）。
   - **Web / iOS 纯选择 UI**：核实 `worker-policy-field.tsx`（L552-562、L627-694、L845-933）与 `AgentWorkerPolicyView.swift`（L209-220、L338-556），确认两处手填框移除目标明确，但存在 Web“无目录 + 历史 `default_model`”分支判定冲突与 iOS 二级页缺少刷新透传和失效 `default_model` 展示通路（见 `R1-W2`）。
2. **关键决定与用户约束核实**：
   - 用户明确拒绝在 IM 服务端保留旧版客户端空 `Content-Type` 兼容解析器，要求彻底移除所有手填模型 ID 输入框；`design.md` 均完整遵循。
   - 必须保住的不变量（常规读取零阻塞秒回、节点单写者原子持久化、常规派发省略模型参数、免重启热更新、SingleThread 与主会话 Prompt Cache Prefix 不变）在架构方向上均获保留。
   - 一次性部署迁移写“无”符合事实（无 DB 迁移，重启自愈在修复 `R1-C3` 后即可自动修复旧缓存）。
3. **架构职责、依赖方向与复用判断**：
   - 依赖边界符合 `AGENTS.md` / `SPEC.md`：PA / Channels / IM 均不 import DSH，跨边界 HTTP 与本地桥接契约继续单一收口在 `packages/product-contracts`。
   - 抽出 `apps/node/src/service-path.ts` 供 `lifecycle.ts` 与 `local-admin.ts` 共用，消除了两处硬编码 `DEFAULT_SERVICE_PATH` 的职责分裂，同时让 `dsh-integration` 继续仅通过继承进程 `PATH` 工作，没有跨包耦合。
   - 复用 `LocalNodeBridge` 增加只读 `local.workers.snapshot`、复用 `WorkerModelCatalogManager` 单飞机制而非另起轮询定时器，复杂度克制、维护代价低。
   - 不改动仅运行于 `127.0.0.1` Axum 的 `desktop-http.ts` 本地路由以控制改动面（`handle_im_auth_logout` / `handle_im_auth_refresh` 发往上游 IM 已由 Rust 序列化完整 JSON body），取舍合理。
4. **delta-spec 与现行规范对照**：
   - `./scripts/docs-check` 当前通过（244 份文档，75 条必查路由），但 `docs-check` 不校验 active change delta-spec 的 canonical Requirement 标题匹配与 Scenario 保留。人工逐条核对 `docs/specs/im/agents-nodes.md`、`docs/specs/im/desktop-client.md`、`docs/specs/gateway/agent-capabilities.md` 后，发现三份 delta-spec 均存在 canonical target 错配或仍适用 Scenario 丢失（见 `R1-C1`）。
   - `docs/specs/im/ios-client.md` 标注 `no spec delta` 经核对成立（L354 明确共享业务校验规则引用 `agents-nodes.md`）。
5. **审查安排、前端体验设计模式与 Milestone / Runbook 核实**：
   - 审查编组（G1 `change-code-review`；G2 `product-journey-review` + `frontend-experience-review` 共享隔离栈）覆盖全部四类问题且平台深度选择符合 `docs/development/frontend-experience.md`（iOS 为既有表单删减与契约同步，无需模拟器）。
   - 按 `frontend-experience-review` 原型边界判断：本次属于在既有配置抽屉内移除手填框并替换为明确不可用原因/刷新入口/历史失效项提示，无新页面布局或复杂新交互路径，**不需要生成 `prototype.html`**（不阻断）。
   - 单 Milestone（M1）划分合理，但 M1 范围缺少 `apps/desktop/src/` 生成产物（见 `R1-C4`），且 Runbook 中的构建与 `./scripts/e2e-up.sh` 启动命令在当前仓库中不可直接执行（见 `R1-W1`）。

---

### 历史问题闭环

N/A（首轮 R1 审查）。

---

### Issues

#### `R1-C1` [CRITICAL] 三份 delta-spec 存在 canonical Requirement 锚点错配与仍适用 Scenario 遗漏
- **位置**：
  - `docs/changes/bugfix-857-worker-catalog-and-http-contract/specs/im/desktop-client.md` (L5, L9-L13)
  - `docs/changes/bugfix-857-worker-catalog-and-http-contract/specs/gateway/agent-capabilities.md` (L5, L9-L19)
  - `docs/changes/bugfix-857-worker-catalog-and-http-contract/specs/im/agents-nodes.md` (L24-L37)
- **证据**：
  1. `specs/im/desktop-client.md` 在 `## MODIFIED Requirements` 下声明了 `### Requirement: 桌面客户端在本机单窗内向已登录用户托管这台电脑并支持本地轨迹查看`，但 `docs/specs/im/desktop-client.md` 中**不存在该标题**。现行 spec 中承载「这台电脑」高级运行设置与外部执行引擎探测的 canonical Requirement 位于 `docs/specs/im/desktop-client.md` L155：`### Requirement: Desktop 提供本机节点运行状态、运行日志与本机专属配置的图形化管理`。该 Requirement 原有 4 条 Scenario（`图形化查看本机节点状态与运行日志`、`图形化修改本机代理、多执行引擎开放与模型刷新、环境变量与安全审核模型并区分热更新与平滑重启生效`、`在「这台电脑」引导配对与断开日常 Chrome`、`本机配置校验失败或重启未就绪时保留原可用状态`），delta 仅保留改写了其中 1 条，漏掉了其余 3 条仍适用的 Scenario。
  2. `specs/gateway/agent-capabilities.md` 在 `## MODIFIED Requirements` 下声明了 `### Requirement: 节点支持多选开放可用执行引擎并零 Token 动态发现与缓存模型`，但 `docs/specs/gateway/agent-capabilities.md` 中**不存在该标题**。现行 canonical 标题位于 `docs/specs/gateway/agent-capabilities.md` L1386：`### Requirement: 节点多选开放后台执行引擎，并支持零 Token 动态发现、缓存刷新与手动兜底`。由于本次废弃了“手动兜底”，如改名须按 delta 规则显式声明 `RENAMED` 或锚定原 canonical 标题。
  3. `specs/im/agents-nodes.md`（L24-L37）修改 `### Requirement: 节点拥有者可在 Web 节点详情在线管理后台执行引擎与工具审批模型并免重启生效`（对应 canonical `docs/specs/im/agents-nodes.md` L1305-L1320），但遗漏了仍适用的第二个 Scenario `Desktop 本机电脑卡片区分免重启热更新与需重启的底层环境修改`（L1315-L1320），且首条 Scenario 遗漏了“清除审批模型覆盖后可顺利删除原被占用的模型”这一既有保证。
- **未修后果**：归并 delta-spec 时无法匹配 canonical 锚点，或直接替换后静默删除本机运行日志、Chrome 配对、配置失败回滚、Desktop 热更新区分及审批模型占用解除等现行契约。

#### `R1-C2` [CRITICAL] 测试期生产缓存写护栏会被 `WorkerModelCatalogManager.persist()` 吞掉，无法阻断未隔离测试
- **位置**：
  - `docs/changes/bugfix-857-worker-catalog-and-http-contract/design.md` (L104, L163-L165, L261 M1 `[worker] 3`)
  - 对照代码：`apps/node/src/worker-models.ts` (L724-L733)
- **证据**：
  - `incident.md` L137 要求：“本机真实用户目录下的模型缓存文件不被测试改写，且任何未隔离用户配置根目录的写入测试都会直接失败阻断”。
  - `design.md` L164 仅要求在 `writeWorkerModelsCache(ownerRoot, cache)` 中于 `process.env.VITEST` 且 `ownerRoot` 指向 `~/.nanoassistant` 时抛错。
  - 实际运行路径 `WorkerModelCatalogManager.persist()`（`apps/node/src/worker-models.ts` L729-L732）为：
    ```ts
    this.writeChain = this.writeChain
      .then(() => writeWorkerModelsCache(this.ownerRoot(), snapshot))
      .catch(() => {});
    ```
  - 包括本次肇事用例 `worker-models-bridge.test.ts` 在内的所有 `refreshLocalNodeWorkers()` / `WorkerModelCatalogManager.refresh()` / `observe()` 测试，都会经过 `persist()`；`.catch(() => {})` 会把 `writeWorkerModelsCache` 抛出的护栏异常静默吞掉，导致未隔离测试依然通过而非失败阻断。
- **未修后果**：实施者按 `design.md` 仅修改 `writeWorkerModelsCache` 后，经 `WorkerModelCatalogManager` 写入真实用户目录的未隔离测试不会失败，无法兑现 `incident.md` 的阻断验收标准。需在设计中明确护栏错误（或 `persist()` 入口校验）穿透 `persist()` 而不被常规 I/O `.catch(() => {})` 吞没（同时保证普通 I/O 失败仍不毒化 `writeChain`）。

#### `R1-C3` [CRITICAL] 启动后台自愈刷新设计自相矛盾：`refreshWorkerCatalogAndBroadcast(false)` 不会广播 `node.capabilities.changed`
- **位置**：
  - `docs/changes/bugfix-857-worker-catalog-and-http-contract/design.md` (L160-L162, L192)
  - 对照代码：`apps/node/src/main.ts` (L94-L99, L718-L723, L1211-L1215)
- **证据**：
  - `design.md` L162 写明：“仍通过现有单飞 `refreshWorkerCatalogAndBroadcast(false)` 异步执行：冷启立即可读旧缓存；探测成功后原子覆盖缓存并仅在目录变化时广播 `node.capabilities.changed`”。
  - 核查 `apps/node/src/main.ts` L94-L99 真实代码：`refreshWorkerCatalogAndBroadcast(notifyCatalogChanged = false)` 仅在 `notifyCatalogChanged === true` 时调用 `publishCatalogChange()`，且当前无目录 diff 判断。传 `false` 永远不会广播 `node.capabilities.changed`。
  - 启动时 `workerModelCatalog.snapshot().then(...)` 与 `relay.start()` 并发执行（L1211-L1215）：一旦 `relay` 先连上 IM，IM 首次预热或页面读取会拿到旧的脏缓存（如 `gpt-5.4`）并缓存最长 5 分钟；1–2 秒后后台探测刷新完真实模型，若不按“目录相对启动快照实际发生变化”触发 `publishCatalogChange()`，IM 侧缓存不会被失效，Node/Agent 页面仍持续显示旧模型。
- **未修后果**：节点重启后旧/脏缓存无法及时同步至 IM 与前端界面，在 IM 5 分钟能力缓存窗口内仍复现旧模型滞留。

#### `R1-C4` [CRITICAL] Desktop Rust 契约生成产物遗漏，且 Desktop 本机卡片在编辑态/刷新态会覆写运行中节点快照与 `restart_required`
- **位置**：
  - `docs/changes/bugfix-857-worker-catalog-and-http-contract/design.md` (L15, L140, L150-L155, L176-L177, L210-L211, L250, L261)
  - 对照代码：`package.json` (L12)、`scripts/generate-desktop-http.ts` (L224-L229)、`apps/desktop/src/generated_desktop_http.rs` (L340-L353)、`apps/desktop/src/generated_desktop_local.rs`、`src/IM/frontend/src/desktop/desktop-local-computer-card.tsx` (L164-L172, L189-L199)、`apps/node/src/local-admin.ts` (L292-L300)
- **证据**：
  1. **缺少 Desktop Rust 契约重新生成**：`design.md` L151 在 `packages/product-contracts/src/desktop-local-wire.ts` 的 `worker` schema 新增 `restart_required: bool.optional()`。仓库 `pnpm check:client-contracts`（`package.json` L12）同时执行 `scripts/generate-client-contracts.ts --check` 与 `scripts/generate-desktop-http.ts --check`。后者会把 `worker` schema 编译到 `apps/desktop/src/generated_desktop_http.rs`（`valid_local_inspect_reply` / `valid_local_probe_workers_reply` / `valid_local_refresh_workers_reply`）及 `apps/desktop/src/generated_desktop_local.rs`。但 `design.md` 全文及 M1 范围/退出标准均未包含 `scripts/generate-desktop-http.ts` 与 `apps/desktop/src/` 产物更新。
  2. **Desktop 卡片编辑态覆写运行中快照**：`desktop-local-computer-card.tsx` L164-L172 的 `useEffect` 监听 `[candidatePath, dirty, inspect]`，只要用户改动任一表单项（例如勾选引擎或修改审批模型，`dirty === true`），即使根本未修改 `PATH`，300ms 后也会调用 `probeDesktopWorkers(candidatePath)` 并 `setLiveWorkers(res.workers)`，直接用 Desktop 子进程裸探针覆盖运行中 Gateway 的快照，瞬间丢失 `restart_required: true` 提示和已发现模型摘要，重新制造与 Agent 页状态打架（应仅在 `candidatePath` 相对已保存 `PATH` 实际变化时，才预览新 `PATH` 的探针结果，或清晰区分“保存重启后的预览”与“当前运行中状态”）。
  3. **Desktop 卡片点击刷新丢失 `restart_required`**：`local-admin.ts` L292-L300 的 `refreshLocalNodeWorkers()` 在 `live === true` 委托旧 Gateway 刷新后直接返回 `catalogToDesktopProbeItems(delegated)`，未复用与 `inspectConfiguredLocalNode` 一致的本机可执行交叉对比；而 `desktop-local-computer-card.tsx` L193-L197 直接以 `res.workers` 覆盖卡片状态，导致在需重启态点击「刷新可用模型」后 `restart_required` 提示消失。
- **未修后果**：`pnpm check:client-contracts` 校验失败；且 Desktop 本机卡片在勾选配置或点击刷新后，运行中节点真相源与“需重启节点”提示立即被破坏。

#### `R1-W1` [WARNING] Runbook 构建命令与隔离栈启动参数与仓库真实脚本不符
- **位置**：
  - `docs/changes/bugfix-857-worker-catalog-and-http-contract/design.md` (L247, L251)
  - 对照代码：`scripts/e2e-up.sh` (L122-L136)、`src/IM/frontend/package.json` (L2)、`pnpm-workspace.yaml` (L1-L3)、`docs/development/frontend-experience.md` (L25)
- **证据**：
  1. `design.md` L247 给出启动命令 `./scripts/e2e-up.sh --node-id bugfix-857-node`，但 `scripts/e2e-up.sh`（L122-L136）不支持 `--node-id` 选项，执行会立即退出（`unknown arg: --node-id`，exit 2）。应使用项目标准隔离启动方式（如 `./scripts/e2e-up.sh --profile daily` 或 `./scripts/e2e-up.sh`）。
  2. `design.md` L247 给出前置构建命令含 `pnpm --filter @nano/im-frontend build`，但 `src/IM/frontend` 不在 `pnpm-workspace.yaml`（仅含 `apps/*` 与 `packages/*`）中，且其包名为 `im-frontend` 而非 `@nano/im-frontend`，该命令会匹配 0 个包而静默跳过前端构建（真实命令应为 `pnpm --dir src/IM/frontend build` 或 `npm --prefix src/IM/frontend run build`）。
- **未修后果**：实施者或 G2 审查者按 Runbook 执行将直接报错，或误用陈旧的 `src/IM/frontend/dist/` 产物做界面验收。

#### `R1-W2` [WARNING] 离线刷新 `probeEnv` PATH 覆写遗漏，以及纯选择 UI 的两个边界分支未闭合
- **位置**：
  - `docs/changes/bugfix-857-worker-catalog-and-http-contract/design.md` (L149, L170-L175)
  - 对照代码：`apps/node/src/local-admin.ts` (L310)、`src/IM/frontend/src/features/settings/agents/worker-policy-field.tsx` (L552-L561, L627-L694)、`src/IM/ios/NanoIM/Features/Agents/AgentWorkerPolicyView.swift` (L209-L220, L338-L435)
- **证据**：
  1. **`local-admin.ts` 离线刷新 `probeEnv` 遗漏**：`design.md` L149 修复了 `main.ts` L73 的 `probeEnv` PATH 覆写问题，但漏掉了 `apps/node/src/local-admin.ts` L310（节点停机时 `refreshLocalNodeWorkers()` 离线回退构造 `WorkerModelCatalogManager` 同样使用 `() => ({ ...process.env, ...(environment ?? {}) })`），配置了自定义 `PATH` 时离线刷新仍会丢掉系统目录与 `~/.local/bin`。
  2. **Web“无探测目录 + 已有历史 `default_model`”分支条件冲突**：`design.md` L171-L172 分别以 `selectableDefaultOptions.length > 0` 和“无可用探测模型（含存在历史 `default_model` 时展示一键清除失效提示条）”区分两套 UI。在当前 `worker-policy-field.tsx` L552-L561 中，只要存在历史 `default_model`，`savedCustomDefault` 非空会使 `selectableDefaultOptions.length === 1 > 0`，从而落入第一分支而非“无可用探测模型”分支，导致不可用原因与原位刷新按钮缺失。设计应明确以**实时探测目录非空**（`models.length > 0`）作为是否渲染常规模型下拉选择器的判定条件。
  3. **iOS 二级模型设置页缺少刷新透传与历史失效 `default_model` 标签**：`AgentWorkerRuntimeModelsView`（`AgentWorkerPolicyView.swift` L338-L346）目前仅接收静态 `entry: WorkerRuntimeCatalogItem?`，未接收刷新动作/状态绑定，无法在无目录态于原位提供「刷新可用模型」按钮并原地更新；且在 `!isRestricted` 的 `Picker`（L401-L419）中未包含不在 `discoveredModels` 内的历史 `default_model` 选项，SwiftUI `Picker` 遇到未注册 tag 会显示空白。设计应明确为该二级视图补齐刷新回调、实时目录读取及历史失效项清理入口。
- **未修后果**：自定义 `PATH` 下停机刷新失效；Web 与 iOS 在“无目录 + 历史失效默认模型”这一明确验收态下无法完整兑现原位原因说明、原位刷新与历史项清理。

---

### Recommendations

- **`R1-R1`（现状描述微调与测试同步清单）**：`design.md` L138 提到需更新 `im-chat-http.ts` / `type-tests/im-chat-http.ts` 使 `joinConversation` 必传 `body: {}`，经核实这三处（含 `src/IM/frontend/src/features/chat/chat-api.ts` L302）当前**已要求并发送 `body: {}`**，无需再改；建议把说明聚焦到实际受影响的存量测试清理（`packages/product-contracts/tests/im-http-routes.test.ts`、`apps/im-server/tests/event-sources.test.ts`、`auth-email-recovery.test.ts`、`user-avatar.test.ts`、`contract-inventory-typescript.test.ts` 及 `packages/product-contracts/src/native-http-validation.ts` 的无 body 注释/回退分支，且 `scripts/generate-client-contracts.ts` 会同步再生 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`）。
- **`R1-R2`（启动预热移除 `item.enabled` 过滤的意图说明）**：`design.md` L160-L161 将启动后台预热条件从仅预热 `item.enabled` 扩大为全部已安装可用的外部 CLI（与 `WorkerModelCatalogManager.refresh()` 行为一致），建议在关键决策 #4 中补一句说明（让节点页在勾选开放前即可见真实模型、且单引擎异步超时隔离），避免实施或代码审查误判为无意变更。
- **`R1-R3`（纯选择 UI 残留文案与空目录切白名单体验）**：实施 `worker-policy-field.tsx` 时，顺手清理 `validateWorkerPolicyDraft`（L164）中残留的“请至少选择**或添加** 1 个允许模型”措辞；当实时探测目录为空且当前无历史白名单项时，建议直接禁用「收紧为指定白名单」单选项（或展示清晰禁用提示），避免用户切入后陷入“无模型可勾选且空数组拦截保存”的死胡同。

### Author Resolutions (Round 1)

- **`R1-C1`**: `accepted` — 已修正三份 delta-spec：
  1. `specs/im/desktop-client.md` 锚定 canonical `Desktop 提供本机节点运行状态、运行日志与本机专属配置的图形化管理` 并完整保留全部 4 条 Scenario；
  2. `specs/gateway/agent-capabilities.md` 显式增加 `RENAMED Requirements`（从原 `节点多选开放后台执行引擎，并支持零 Token 动态发现、缓存刷新与手动兜底` 重命名为 `节点多选开放后台执行引擎，并支持零 Token 动态发现与缓存自愈刷新`）并更新全部 Scenario；
  3. `specs/im/agents-nodes.md` 第二个 Requirement 补回 `Desktop 本机电脑卡片区分免重启热更新与需重启的底层环境修改` Scenario 与“清除审批模型覆盖后可顺利删除原被占用的模型”保证。
- **`R1-C2`**: `accepted` — 在 `design.md` §关键决策 #4、§接口与数据流 #3 与 M1 `[worker] 3` 明确：新增 `assertSafeWorkerCacheOwnerRoot(ownerRoot)`，在 `WorkerModelCatalogManager.persist()` 同步入口（`writeChain.then(...).catch(() => {})` 之前）与 `writeWorkerModelsCache()` 同时执行校验，保证护栏错误穿透 `persist()` 直接阻断未隔离测试，同时保留普通 I/O 错误不毒化 `writeChain`。
- **`R1-C3`**: `accepted` — 在 `design.md` §关键决策 #4、§接口与数据流 #3/#5 与 M1 `[worker] 3` 明确：`refreshWorkerCatalogAndBroadcast` 支持 `'always' | 'if-changed' | 'never'`，启动后台预热使用 `'if-changed'`，比对刷新前后目录快照并在发生变化时主动调用 `publishCatalogChange()` 失效 IM 能力缓存。
- **`R1-C4`**: `accepted` — 在 `design.md` §现状分析、§关键决策 #3、§接口与数据流 #1/#2/#4、§五端对齐矩阵及 M1 范围/`[worker]` 补全：
  1. 纳入 `scripts/generate-desktop-http.ts` 与生成产物 `apps/desktop/src/generated_desktop_http.rs`、`generated_desktop_local.rs`（以及 `NativeHTTPValidation.js`）并经 `pnpm check:client-contracts` 校验；
  2. `desktop-local-computer-card.tsx` 仅在 `candidatePath !== savedPath` 时触发新 `PATH` 探针预览，不再在任意 `dirty` 态覆写运行中节点快照；
  3. `local-admin.ts` 抽出 `annotateRestartRequiredWorkers` 供 `inspectConfiguredLocalNode` 与在线委托 `refreshLocalNodeWorkers` 共用。
- **`R1-W1`**: `accepted` — 已修正 `design.md` `## Runbook for Reviewer`：前端构建改为 `pnpm --dir src/IM/frontend build`，隔离栈启动改为 `./scripts/e2e-up.sh`（或 `--profile daily`）并配 `source .e2e-ports.env` 健康检查。
- **`R1-W2`**: `accepted` — 在 `design.md` §接口与数据流 #2/#4、§关键决策 #2/#5 与 M1 `[worker]` 补全：
  1. 抽出 `buildWorkerProbeEnv` 同时覆写修复 `main.ts` 与 `local-admin.ts` 离线回退刷新的 `probeEnv`；
  2. Web `worker-policy-field.tsx` 明确以 `models.length > 0` 判定默认模型选择器与无目录态，确保“无目录 + 历史 `default_model`”同时显示原因、原位刷新按钮与历史项清除入口；
  3. iOS `AgentWorkerRuntimeModelsView` 升级为读取实时 `capabilities`、透传 `onRefreshWorkers`/`refreshing`/`refreshError`，并补齐 `!isRestricted` 下历史失效 `default_model` 选项与无目录清除入口。
- **`R1-R1`**: `accepted` — 已在 `design.md` §现状分析与 §接口与数据流 #1 修正 `joinConversation` 已发 `body: {}` 的事实描述，并列出受影响存量测试文件及 `native-http-validation.ts` / `NativeHTTPValidation.js` 更新。
- **`R1-R2`**: `accepted` — 已在 `design.md` §关键决策 #4 明确说明启动预热覆盖全部本机可用外部 CLI（含未勾选开放项）的意图与隔离边界。
- **`R1-R3`**: `accepted` — 已在 `design.md` §接口与数据流 #4 纳入 `validateWorkerPolicyDraft` 文案清理及 `models.length === 0 && !isRestricted` 时禁用「收紧为指定白名单」单选项以避免空列表死胡同。


---

## Round 2

- **reviewer**: Antigravity (`change-design-reviewer` subagent, `502925b9-b93d-4f54-94c8-ff92b7d93012`)
- **target**: `docs/changes/bugfix-857-worker-catalog-and-http-contract/{design.md,specs/im/agents-nodes.md,specs/im/desktop-client.md,specs/gateway/agent-capabilities.md}`
- **review_mode**: `delta`
- **mode_reason**: `incident.md` 与核心架构边界未变；R1 后修订集中在有界设计补强（`assertSafeWorkerCacheOwnerRoot` 穿透 `persist()`、`refreshWorkerCatalogAndBroadcast` 的 `'if-changed'` 广播、`generate-desktop-http.ts` 与 Desktop 卡片/在线刷新闭环、`buildWorkerProbeEnv`、Web/iOS 纯选择 UI 边界及 Runbook 修正）与 3 份 delta-spec 的 canonical 锚点及 Scenario 补齐，适用 `delta` 模式核验所有历史问题闭环与新增设计条文的波及范围。
- **started_at**: `2026-12-03T16:31:26+09:00`
- **completed_at**: `2026-12-03T16:32:31+09:00`
- **duration**: `1m05s`

### Verdict

**Approved** — `0 CRITICAL` / `0 WARNING` / `0 Recommendations`

---

### Coverage 与证据

- **未受影响部分**：`retained_from: Round 1` — `incident.md` 需求与用户约束、IM 12 条 `optional-json` → `json` 路由与全端发端审计、`AGENTS.md`/`SPEC.md` 架构红线、Context/Prompt Cache/内置 Skill 无影响判断、一次性部署迁移（无）、审查编组（G1/G2）及免原型判断均未发生变化，沿用 Round 1 核查证据。
- **本轮变化与波及范围核实**：
  1. **3 份 delta-spec 锚点与 Scenario 完整性**：逐条比对 `docs/specs/im/desktop-client.md`（L155-173）、`docs/specs/gateway/agent-capabilities.md`（L1386-1402）与 `docs/specs/im/agents-nodes.md`（L1286-1321），确认 canonical 标题与 `RENAMED` 声明均精确对齐，所有仍适用 Scenario 已完整保留；`./scripts/docs-check` 执行通过（244 份文档，75 条必查路由）。
  2. **测试期写护栏调用链**：核对 `apps/node/src/worker-models.ts`（L766-818），确认在 `WorkerModelCatalogManager.persist()` 同步入口（`writeChain.then(...).catch(() => {})` 之前）调用 `assertSafeWorkerCacheOwnerRoot(this.ownerRoot())` 后，`refresh()`（L777）与 `observe()`（L817）均无外层吞错，异常可稳定穿透并阻断未隔离测试，同时保留普通写盘 I/O 失败不毒化 `writeChain`。
  3. **启动自愈变更广播**：核对 `design.md`（L169-173、L209），`refreshWorkerCatalogAndBroadcast('if-changed')` 对比刷新前后规范化目录并在发生变化时触发 `publishCatalogChange()`，兼顾 `relay.start()` 先/后就绪两种时序，消除 IM 5 分钟能力缓存滞留脏模型的窗口。
  4. **Desktop 契约产物与卡片/刷新链路**：核对 `design.md`（L15、L29-30、L99-102、L145-148、L164-165、L188-190、L227-228、L278），`scripts/generate-desktop-http.ts` 与 `apps/desktop/src/{generated_desktop_http.rs,generated_desktop_local.rs}` 已纳入 M1 范围及 `pnpm check:client-contracts` 校验；`annotateRestartRequiredWorkers` 覆盖在线 `inspect` 与委托 `refresh`；卡片仅在 `dirty && candidatePath !== savedPath` 时触发新 `PATH` 预览。
  5. **离线刷新 `probeEnv` 与 Web/iOS 纯选择 UI**：核对 `design.md`（L156、L181-193），`buildWorkerProbeEnv` 同时覆盖 `main.ts` 与 `local-admin.ts` 离线回退；Web 以 `models.length > 0` 驱动默认模型选择器分支并覆盖“无目录 + 历史 `default_model`”态、空目录禁用切白名单及清理残留文案；iOS `AgentWorkerRuntimeModelsView` 补齐实时目录读取、刷新透传及 `!isRestricted` 下历史失效 `default_model` 展示/清除。
  6. **Runbook 可执行性**：核对 `scripts/e2e-up.sh`（L122-136、L450）、`pnpm-workspace.yaml` 与 `src/IM/frontend/package.json`，确认 `pnpm --dir src/IM/frontend build`、`./scripts/e2e-up.sh`（及 `--profile daily`）与 `source .e2e-ports.env && curl -fsS "http://127.0.0.1:${IM_PORT}/im/v1/public/install"` 均与仓库真实脚本一致。

---

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted` — 修正 3 份 delta-spec 的 canonical 锚点、显式 `RENAMED` 并补回遗漏 Scenario | 核对 `specs/im/desktop-client.md`（锚定 L155 完整 4 Scenario）、`specs/gateway/agent-capabilities.md`（`RENAMED` 精确匹配 L1386）、`specs/im/agents-nodes.md`（保留审批模型占用解除与 Desktop 热更新区分 Scenario），`./scripts/docs-check` 通过 | `closed` |
| `R1-C2` | `accepted` — `assertSafeWorkerCacheOwnerRoot` 在 `persist()` 同步入口与 `writeWorkerModelsCache()` 同时执行 | 核对 `design.md` L175-176、M1 `[worker] 3` 及 `apps/node/src/worker-models.ts` L766-818 调用链，异常可穿透 `refresh()`/`observe()` 阻断未隔离测试 | `closed` |
| `R1-C3` | `accepted` — `refreshWorkerCatalogAndBroadcast` 支持 `'always' \| 'if-changed' \| 'never'`，启动预热用 `'if-changed'` | 核对 `design.md` L107、L169-173、L209、M1 `[reviewer] 2` & `[worker] 3`，目录变更时主动调用 `publishCatalogChange()` 失效 IM 缓存 | `closed` |
| `R1-C4` | `accepted` — 纳入 `generate-desktop-http.ts` 与 Rust 生成产物；`inspect`/`refresh` 共用 `annotateRestartRequiredWorkers`；卡片仅 `candidatePath !== savedPath` 预览 | 核对 `design.md` L15、L29-30、L99-101、L145-148、L164-165、L189-190、L227-228、L278，契约生成与运行态快照链路闭合 | `closed` |
| `R1-W1` | `accepted` — 修正 Runbook 前端构建命令与 `./scripts/e2e-up.sh` 启动及健康检查命令 | 核对 `design.md` L264 与 `scripts/e2e-up.sh` L122-136/L450、`pnpm-workspace.yaml`、`src/IM/frontend/package.json`，命令均可直接执行 | `closed` |
| `R1-W2` | `accepted` — `buildWorkerProbeEnv` 覆盖 `local-admin.ts`；Web 以 `models.length > 0` 判分支；iOS 二级页补齐实时目录与刷新透传及失效项展示 | 核对 `design.md` L156、L181-184、L191-193、L226-230、L278，三处缺口均已闭合 | `closed` |

> 注：`R1-R1`、`R1-R2`、`R1-R3` 三条建议亦已由作者全部采纳并准确落地至 `design.md`（L13、L106、L142-143、L147、L186-187）。

---

### Issues

无（`0 CRITICAL` / `0 WARNING`）。

---

### Recommendations

无。
