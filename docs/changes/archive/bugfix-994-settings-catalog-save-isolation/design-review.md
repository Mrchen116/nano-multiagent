# Design Review: bugfix-994-settings-catalog-save-isolation

## Round 1

### Metadata

- **Reviewer**: independent-design-reviewer (`df484e07-600d-47ba-aa87-7714b534d20d`, subagent)
- **Target**: `docs/changes/bugfix-994-settings-catalog-save-isolation` (`incident.md`, `design.md`, `specs/gateway/agent-capabilities.md`, `specs/im/agents-nodes.md`, `M1-settings-catalog-save-isolation/.gitkeep`)
- **Review Mode**: `full`
- **Mode Reason**: Gate 2 initial design review (Round 1)
- **started_at**: `2026-12-16T17:17:32+09:00`
- **completed_at**: `2026-12-16T17:23:34+09:00`
- **duration**: `6m02s`

### Verdict

**Issues Found (Changes Requested)** — **5 CRITICAL / 2 WARNING**

### Coverage 与证据

- **现状断言与代码落点核验**：对照 worktree 实际源码逐一核验了 `packages/product-contracts/src/{configuration-rpc,node-rpc,runtime-control-rpc,im-gateway-inputs,runtime-notification}.ts`、`packages/dsh-integration/src/{configuration-inspector,index,client,rpc,capability-state,agent-config,capabilities,workspace-tools,extensions}.ts`、`packages/dsh-integration/src/knowledge/{runtime,files}.ts`、`@deepseek-ai/dsh` / `@deepseek-ai/dsh-app-boot` 启动 `.env` 与 `profileContext.cwd` 逻辑、`apps/node/src/{main,capability-requests,configuration}.ts`、`apps/im-server/src/{control,control-routes,agent-settings,catalog-reads,gateway,node-rpc,node-rpc-request,agent-creation}.ts`、`src/IM/frontend/src/features/settings/agents/{use-agent-settings-state,agent-detail-page,im-agent-config-api,settings-read-notice}.*`、`src/IM/ios/NanoIM/Features/Agents/{AgentConfigView,AgentCreateView}.swift` 及相关契约/回归测试。
- **架构与边界判断**：整体四项修复方向（写路径按 diff 短路、拆分记忆更新与目录失效、安全放开标准目录 `spare` 与统一 POSIX 启动预算、诚实透传超时错误码并解耦轻量设置与目录刷新）在模块职责和依赖方向上成立——不引入新服务、不违背 `AGENTS.md` / `SPEC.md` 的 DSH 接入边界与 `refactor-682` 进程隔离原则。`apps/im-server/src/node-rpc.ts:45-47` 已对非 Windows 的 `agent.config.apply` / `agent.create` 分配 45s RPC 超时（大于上调后的 28s/29s 检视期限），`apps/node/src/configuration.ts:353-387` 已在节点内存权威校验主模型、推理强度与备用模型列表（不依赖 `preview()`）。但在跨进程错误传播、`display.data` 模型目录来源、`skill_manage` 实时失效、`spare` 真实插件目录判定和 delta-spec 锚点上存在 5 处实质断口，须修订后再进入实施。
- **审查安排、原型边界与录屏核对**：
  - 本次改动不修改模型可见工具、内置 Skill 或提示词决策逻辑，不选 `agent-context-review` 判断准确；
  - 审查编组已覆盖 `change-code-review` + `product-journey-review` + `frontend-experience-review`（真实隔离栈 `./scripts/e2e-up.sh --profile daily` + Playwright Web + 独立 iOS 模拟器 + `gateway.log` 指标证据）；
  - 本次前端仅修改既有横条文案、错误提示与局部只读/保存按钮解耦，无新布局或新交互结构，跳过 `prototype.html` 符合原型判断边界；
  - 关键旅程录屏已规划为「需要录制」（Web 1280×800，30–60s，涵盖超时降级可换模型保存、自愈消条、能力保存超时诚实报错），与可见面相称；
  - 无一次性部署迁移，`deployment-prompt.md` 不适用；五端对齐矩阵 5 行完整、处置方式合规；单一 `M1` 切分与退出标准完整。

### 历史问题闭环

无（Round 1）。

### Issues

#### `R1-C1` [CRITICAL] 目录超时降级时 Web 与 iOS 均无可选模型目录与推理档位，`display.data` 无法支撑“换模型”核心场景

- **位置**：`design.md` D4 §2「模型列表来源保护」（L171）；`incident.md` 验收标准（L135–138）；`specs/im/agents-nodes.md`（L20–23）
- **证据**：
  - `design.md:171` 声称：「当 `live_capabilities === null` 但 `display.data` 存在上次确认的模型列表快照（或节点已上报模型配置）时，默认模型/备用模型下拉继续展示已知模型供切换」。
  - 核查 `apps/im-server/src/agent-settings.ts:55,96-98,124`：`configurationDisplay()` 注释明确写明 `Project configuration names and resolved selections, never the full optional catalog`，其 `display.data.models` **仅包含当前已保存的 `[default_model ?? inheritedDefaultModel, ...model_fallbacks]`**（不含节点上其他可选模型），且**不含**每模型的 `reasoning` 档位描述（`kind`/`levels`/`default`）。
  - 核查 Web `src/IM/frontend/src/features/settings/agents/im-agent-config-api.ts:672`：`live_capabilities === null` 时 `model_options` 直接取 `display?.models ?? []`，导致默认模型下拉只有当前这 1 个模型，无法切到其他模型，也无法获取目标模型的推理档位。
  - 核查 iOS `src/IM/ios/NanoIM/Features/Agents/AgentConfigView.swift:209,660,747,1205`：`value.live_capabilities == nil` 时 `capabilities` 为 `nil`，`models` 为空数组 `[]`，主模型选择器（L660）与添加备用模型按钮（L747）均写死 `.disabled(capabilities == nil || configurationDisabled)`。
- **未修后果**：打开设置页发生能力目录超时（`live_capabilities === null`）时，用户虽然解锁了表单，但 Web 下拉里没有其他模型可选、iOS 模型选择器直接置灰为空，无法兑现“目录超时降级后仍可修改并保存默认模型”的核心验收目标。
- **修订方向**：在设计中明确一个不依赖 DSH `ConfigurationInspector` 的轻量模型列表供给来源（例如 `GET /im/v1/agents/:id/settings` 在节点在线且能力目录超时时，或从节点轻量内存/setup 状态、或从 IM 已有/扩展的受控模型列表快照提供节点当前已配置模型与推理描述符，同时保持 `live_capabilities: null` 对能力区块的只读语义），并同步写清 Web（`im-agent-config-api.ts`）与 iOS（`AgentConfigView.swift`）在 `live_capabilities === null` 时的模型列表消费与切换模型时 `reasoning_effort` 的重置/校验交互。

#### `R1-C2` [CRITICAL] `InspectionError`（`catalog_timeout` / `catalog_busy`）在双跳 stdio `RpcPeer` 边界被剥离，设计未打通错误码透传链路

- **位置**：`design.md` D4 §1（L155–158）
- **证据**：
  - 保存校验的实际调用链为：`apps/node/src/main.ts:1710` (`runtime.request('configuration.prepare', ...)`) → stdio JSON-RPC → `packages/dsh-integration/src/index.ts:1029` (`preview(...)`) → L801 (`this.peer.request('configuration.inspect', ...)`) → 反向 stdio JSON-RPC → `packages/dsh-integration/src/client.ts:174-179` (`this.inspector!.inspect(...)`)。
  - 核查 `packages/dsh-integration/src/rpc.ts:207-214`：`RpcPeer` 捕获异常时仅当 `error instanceof RpcError` 才序列化 `data`（`sanitizeRpcData(error.data)`）；`InspectionError` 不是 `RpcError`，因此 `client.ts:174` 抛出的 `InspectionError('catalog_timeout' | 'catalog_busy', ...)` 在第一跳就被剥离 `code`，退化为无 `data` 的通用 `RpcError(-32000, 'Capability inspection deadline exceeded')`，第二跳回到 `apps/node/src/main.ts:1733` 时同样丢失错误码。
  - `design.md:156-158` 仅要求 `apps/node/src/main.ts` 的 `catch (error)` 识别 `InspectionError` / RPC 错误码，遗漏了 `client.ts:174`（将 `InspectionError` 包装为携带 `{ diagnostic_code: error.code }` 的 `RpcError`）与/或 `index.ts` `prepare()`（直接识别并结构化返回 `{ ready: false, error_code: 'catalog_timeout' | 'catalog_busy', message }` 或原样透传 `RpcError.data.diagnostic_code`）。
- **未修后果**：若按现方案实施，`apps/node/src/main.ts` 的 `catch` 永远拿不到 `catalog_timeout` / `catalog_busy` 错误码，运行时仍全部落回 `capability_usage_unavailable`（或迫使实现者脆弱地解析英文错误字符串）。

#### `R1-C3` [CRITICAL] `D2` 拆分 `knowledge.changed` 遗漏实际在线生效的 `skill_manage` 写入路径，且未区分全局/项目级技能范围与真实协议文件落点

- **位置**：`design.md` 现状分析（L13、L17）、D2（L125–129）、协议字段增量（L229）；`specs/gateway/agent-capabilities.md`（L26–29）
- **证据**：
  - `design.md:128` 仅要求在 `KnowledgeRuntime.review()` 中 `work.kinds.includes('skills')` 完成后调用 `onSkillsChanged?(agentId)`。
  - 核查 `packages/dsh-integration/src/knowledge/runtime.ts:241,306`：后台自动 Skill 复盘当前处于**暂停/关闭状态**（`if (['skills'].includes(kind)) return;` 且 `enabled` 仅对 `kind === 'memory'` 返回真）。当前产品中真正会在运行期创建/修改 Skill 的在线入口是 `KnowledgeRuntime.skill()`（`runtime.ts:195-204`，由 `skill_manage` 工具调用），它在 L202 调用 `invalidateSkills(...)` 后仅经 L203/L209 触发 `this.options.notify()`（即 `knowledge.changed`）。一旦 `apps/node/src/main.ts:1916` 移除 `|| method === 'knowledge.changed'`，`skill_manage` 写入新技能后将**不再触发任何目录失效通知**，IM 5 分钟缓存不会更新。
  - 核查 `packages/dsh-integration/src/knowledge/files.ts:94-95,142`：`skill_manage` 支持 `scope: 'project'`（工作区级）和 `scope: 'global'`（节点共享 `~/.agents/skills/`）。写入 `global` Skill 影响同节点所有 Agent，若只发单 Agent `agent_id` 失效，同节点其余 Agent 的设置页目录缓存会在 5 分钟内持续陈旧；反之 `project` 级变更（或共享 workspace 的 Agent）也需明确失效范围（若节点上存在共享同一 `workspace` 的多个 Agent，仅按单个 `agent_id` 失效会漏掉同工作区其他 Agent）。
  - 核查契约落点：`node.capabilities.changed` 的 Zod 输入校验定义在 `packages/product-contracts/src/im-gateway-inputs.ts:79`（`'node.capabilities.changed': z.object({model_revision:text.optional()})`），而非 `design.md:13,229` 所写的 `packages/product-contracts/src/node-rpc.ts`；且 `packages/product-contracts/src/runtime-notification.ts:19` 中 `'configuration.catalog.changed'` 当前要求 `agentId` 必填（`z.object({ agentId: id })`），若需支持节点级全局技能失效须将 `agentId` 改为可选或显式携带 `scope`。同时 `packages/dsh-integration/src/client.ts:180` 存在另一处 `configuration.catalog.changed` → `this.inspector!.invalidate()` 监听，`apps/node/src/main.ts:1067`（`node.plugins.request`）也应按 `input.agent_id` 传递精准范围。
- **未修后果**：任务中通过 `skill_manage` 新建/更新技能后，设置页最长 5 分钟看不到新技能（或全局技能仅刷新了创建者自己）；未更新 `im-gateway-inputs.ts:79` 还会导致 `agent_id` 在 IM 边界被 Zod 剥离或拒绝。

#### `R1-C4` [CRITICAL] `canUsePrewarmedSpare`（`D3`）遗漏 `config.extensions.global` 与 `agentHome/plugins/` 两类真实插件源，违反进程隔离不变量并破坏既有测试

- **位置**：`design.md` D3（L139–145）；`specs/gateway/agent-capabilities.md`（L21–24）
- **证据**：
  - `design.md:143` 将 `spare` 禁用条件描述为：`input.config.extensions` 无「workspace/agent」自定义扩展 manifest，且工作区无 `.dsh/`、`.nano-plugins/` 等目录。
  - 核查本仓实际插件挂载机制（及 `packages/dsh-integration/tests/configuration-inspection-deadlines.test.ts:60-76`、`configuration-inspection-prewarm.test.ts:69-93`）：Nano 的全部三类真实自定义插件来源是：
    1. `input.config.extensions?.global`（`apps/node/src/configuration.ts:392` 固定传入 `~/.nanoassistant/plugins/plugins.json`，在 `agent-config.ts:172-184` 挂载）——`configuration-inspection-prewarm.test.ts:83-91` 明确要求只要存在 `extensions.global`（或任意相对路径 manifest），必须禁用 `spare`（`prewarmed: false`），让插件在真实 `cwd` 下获得正确的 `ctx.profileContext.cwd` 与分层 `.env`；
    2. `input.config.extensions?.agent` / `input.config.extensions?.workspace`（`agent-config.ts:185-204`）；
    3. `join(resolveAgentHome(config, workspace), 'plugins')` 下的 Agent 私有 Cordis 插件目录（`packages/dsh-integration/src/workspace-tools.ts:160,202-206`：当存在非 `agentContextBundle` 的 bundle/layer、非空 `patches`、`localPackageNames` 或 `linkedRoots` 时，属于 owner 自定义插件；而设计提及的 `.dsh/`、`.nano-plugins/` 并非 Nano 当前挂载路径）。
  - 核查 `@deepseek-ai/dsh/lib/profile-boot-QhDEDXsF.js:308`：`spare` 启动时将 `profileContext.cwd` 固定为临时 `slot.home`，后续 `process.chdir(cwd)` 不会修改已注入的 `profileContext.cwd`。因此若带 `extensions.global` 或 `agentHome/plugins/` 自定义插件的现有助手领用了 `spare`，插件会读到错误的 `profileContext.cwd`，违背 `refactor-682` 隔离契约并打挂 `configuration-inspection-prewarm.test.ts`。
  - 另外，核查 `packages/dsh-integration/src/configuration-inspector.ts:199`：当前补充预热的条件写死为 `if (fresh && owned.generation === this.generation && !owned.abort.signal.aborted) this.prewarm();`。当非空标准工作区以 `taken = spare` 且 `fresh = false` 领用后，若不同步放宽 L199 的补充条件，首次消费后将不再自动补充 `spare`。
- **未修后果**：带全局扩展或 Agent 私有 Cordis 插件的助手误用 `spare` 破坏隔离与既有安全回归测试；普通现有助手消费一次 `spare` 后无法自动续补预热。

#### `R1-C5` [CRITICAL] 两份 delta-spec 存在 canonical 锚点不存在、丢弃既有 Scenario 及与现行条款冲突的问题

- **位置**：`docs/changes/bugfix-994-settings-catalog-save-isolation/specs/im/agents-nodes.md`（全篇）；`docs/changes/bugfix-994-settings-catalog-save-isolation/specs/gateway/agent-capabilities.md`（全篇）
- **证据**：
  1. **`specs/im/agents-nodes.md` 锚点不存在且遗漏冲突条款**：
     - 该文件在 `## MODIFIED Requirements` 下声明修改 `### Requirement: 助手设置能力目录缓存、失效与超时降级`，但核查 `docs/specs/im/agents-nodes.md` 全文，**不存在该 Requirement 标题**。
     - 与此同时，`docs/specs/im/agents-nodes.md` 中存在多条与本方案直接冲突的现行条款未被 `MODIFIED`：
       - `### Requirement: 已保存配置的首次展示不等待节点能力检查`（`docs/specs/im/agents-nodes.md:1232-1244`）：L1237 写明「保存仍要求当前能力确认成功、无读取错误与在途确认；首屏数据不授予提交资格」，L1242 写明「后台能力确认超时或失败……保存仍被阻止」——与本方案「目录超时降级时允许轻量字段直接保存」直接冲突（现行前端单测 `agent-edit.test.tsx:157-175` 也按此旧规断言）。
       - `### Requirement: 节点 runtime 能力按需向在线网关解析,不入库快照`（`docs/specs/im/agents-nodes.md:458-535`）：L527 写明「历史展示信息不能用于开启编辑」，L533 写明「构建超时或失败……settings 按既有 last-known/只读语义返回」——须与局部可编辑/轻量保存新规则对齐，避免归档后出现自相矛盾条款。
       - 新增的 `node.capabilities.changed` 精准失效与懒刷新、保存 `504 catalog_timeout` / `503 catalog_busy` 透传应分别锚定到对应现行 Requirement（或作为 `## ADDED Requirements` 声明并核对与 `注册修订与目录预热使用同一连接` L452–457 的兼容边界）。
  2. **`specs/gateway/agent-capabilities.md` 丢弃 6 个既有 Scenario 且未修订被放宽的旧句**：
     - `docs/specs/gateway/agent-capabilities.md:1289-1318` 的 `### Requirement: 临时能力检查不污染或阻塞持久执行` 现有 6 个 Scenario：`读取与校验临时能力`、`取消预热后立即创建助手`、`首次设置期间节点创建目录仍在冷启动`、`托管 Windows 电脑的冷启动进度与本地扩展`、`POSIX 父检查器退出`、`检查卡住或并发超限`。
     - 本 unit 的 delta-spec 在 `## MODIFIED Requirements` 下仅写了 4 个新 Scenario，**全部遗漏了上述 6 个仍适用的既有 Scenario**；并且原 Scenario 3（L1304）明确写着「已有助手自身的能力目录、提示词预览和实际保存校验仍受原期限约束」，原 Scenario 6（L1317）写着「保存使用新检查验证真实候选」——均须在保留原有 Scenario 的基础上精确修订其适用范围（保留其余条款完整）。
- **未修后果**：归档与 `docs_check` 失败，或覆盖合并后丢失 6 个核心进程隔离 Scenario 并在 canonical spec 中留下互相冲突的保存门禁条款。

#### `R1-W1` [WARNING] `D1` 轻量短路缺少 `CapabilityState` 并发预留检查、`knowledge` 敏感字段不完整，且 `validationOnly` 协议落点与并发去重 key 未对齐源码

- **位置**：`design.md` D1（L100–121）、协议字段增量（L231）
- **证据**：
  1. `packages/dsh-integration/src/index.ts:1062-1065` 与 `capability-state.ts:44-56`：`configuration.apply` 会检查 `this.capabilities.matches(...)`，且 `CapabilityState.prepare()` 通过 `this.reservations.get(agentId)` 阻止同一 Agent 的并发配置变更冲突（返回 `capability_busy`）。若轻量短路直接返回 `{ ready: true }` 而不检查现有 `reservation`（或不登记零目标预留），并发轻量保存会绕过 `capability_busy` 保护，且 `configuration.apply` 会因 `matches()` 返回 `false` 二次调用 `prepare()`。
  2. `requiresCapabilityPreparation`（`design.md:111`）仅列了 `knowledge?.memoryMode` 与 `knowledge?.legacyMemory`，遗漏了 `knowledge?.enabled`（`knowledge/runtime.ts:182,304`）与 `knowledge?.globalSkillRoot`（`knowledge/runtime.ts:159,253`）。
  3. `design.md:231` 写 `configuration.prepare 与内部 preview 支持 validationOnly?: boolean`。但实际 `packages/product-contracts/src/runtime-control-rpc.ts` 中，`configuration.prepare`（L98）由 Node 调用无需此字段，真正承载 `preview()` → `ConfigurationInspector` → 检查子进程的是 `configuration.inspect`（`inspectionInput` L46/L192）与 `configuration.catalog`（`catalogInput` L47/L92）；同时 `ConfigurationInspector.inspectCandidate()`（`configuration-inspector.ts:161-162`）的并发去重 `key` **必须纳入 `validationOnly`**，否则进行中的 `validationOnly` 校验（跳过 `model_reasoning` 与 `workflows`）会与并发的设置页完整 `catalog` 读取命中同一 `flight` 并污染返回结果；此外 `catalog` Zod schema（`runtime-control-rpc.ts:43`）要求 `workflows` 为必需数组（`validationOnly` 应返回 `workflows: []` 而非省略）。
- **未修后果**：高并发下可能发生 `validationOnly` 与完整 `catalog` 相互污染、Zod 校验报错或并发配置预留竞态绕过。

#### `R1-W2` [WARNING] Web 静默重拉与 `isFetching` 阻塞保存冲突、iOS 在线超时误标「离线配置摘要」及多处源码行号/文件名误差

- **位置**：`design.md` 现状分析（L19、L28）、D4 §2–3（L166–176）、五端对齐矩阵（L238、L241）
- **证据**：
  1. **Web 静默自愈期间闪断保存**：`src/IM/frontend/src/features/settings/agents/agent-detail-page.tsx:1298` (`configSaveBlocked`) 与 L1310 (`mutationFn` 内部二次守卫) 均包含 `detailQuery.isFetching`。当 D4 §3 触发 3s/8s 静默重拉且后端慢检视耗时数秒至 28s 时，`detailQuery.isFetching` 会长时间为 `true`，导致轻量保存按钮反复置灰或在点击时抛错。设计应明确：对仅含轻量字段差异的保存，`configSaveBlocked` 与 `mutationFn` 仅受 `denied`、`connectionReadOnly`、`pendingOperation`、`deleting`、`roleEditor.saving`、`versionConflict` 约束，不因后台能力目录 `detailQuery.isFetching` 阻断；且 `settings-read-notice.tsx:12` 与 `use-agent-settings-state.ts:87-89` 需同步区分 `display.error?.code === 'timeout'`。
  2. **iOS 体验对齐缺口**：
     - `src/IM/ios/NanoIM/Features/Agents/AgentConfigView.swift:460` 在 `settingsRead.source != "current"` 时硬编码分区标题为「离线配置摘要」（`Offline configuration summary`），在线超时时会误导用户；L1220 硬编码 `capabilityError = "等待节点确认配置"`，未区分 `timeout`；
     - `AgentCreateView.swift:795-806` 的 `agentError` 当前不仅缺 `catalog_timeout` / `catalog_busy`，也缺 `capability_usage_unavailable`；
     - `AgentConfigView.swift:1202` 当前未像 Web 那样先并发拉取 `GET /settings?view=saved`，若首次进入即遇能力检视超时，iOS 会白屏/loading 长达 29s 才展示配置表单。建议明确 iOS 是否补齐首屏 `view=saved` 并发读取，并明确拆分 `basicDisabled` 与 `capabilitiesDisabled`。
  3. **次要源码定位误差**：`apps/node/src/main.ts` 的 `prepare` `catch` 实际在 L1733–1739（非 L1710–1716），`knowledge.changed` 监听实际在 L1916（非 L1893）；前端多语言文件实际为 `src/IM/frontend/src/i18n/zh.json` 与 `en.json`（非 `zh-CN.ts` / `en.ts`）。
- **未修后果**：Web 在退避自动重试窗口期出现轻量保存不可点或报错；iOS 在线超时显示「离线配置摘要」且首屏等待过长。

### Recommendations

- **`R1-R1`**：在《五端对齐矩阵》的 `Node (macOS / Windows / Linux)` 行明确标注 `ConfigurationInspector.prewarm()` 当前仅启用 macOS（`configuration-inspector.ts:121`），Linux 通过 POSIX 统一启动进度预算 + 轻量短路 + 止风暴受益（或明确评估是否同步为 Linux 开放 `spare`）。
- **`R1-R2`**：在 `design.md` 的风险或 M1 退出标准中显式列出因新契约需要同步调整的既有回归测试清单（如 `src/IM/frontend/src/features/settings/agents/agent-edit.test.tsx:157-175`、`packages/dsh-integration/tests/configuration-inspection-prewarm.test.ts`、`apps/im-server/tests/personal-agent.test.ts:234-268`），避免实施期误判回归。

### Author Resolutions

- **`R1-C1`** (`accepted`): 新增零子进程纯内存 Node RPC `node.models.catalog`（复用 `apps/node/src/capabilities.ts:75-93` 投影），在 `GET /im/v1/agents/:agent_id/settings` 响应新增可选字段 `live_models`（保持 `live_capabilities: null` 与 `display.data` 语义不变），并在 Web（`im-agent-config-api.ts`、`agent-detail-page.tsx`）与 iOS（`AgentConfigView.swift`）明确消费 `live_models` 及切换模型时的 `reasoning_effort` 重置规则。修改位置：`design.md`（现状分析、架构总览、D4 §2–3、接口与数据流、五端对齐矩阵、M1）、`specs/im/agents-nodes.md`。
- **`R1-C2`** (`accepted`): 在 `packages/dsh-integration/src/client.ts:174-179` 将 `InspectionError` 包装为携带 `{ diagnostic_code: error.code }` 的 `RpcError` 以跨过第一跳 stdio `RpcPeer`；在 `packages/dsh-integration/src/index.ts` `prepare()` 直接识别并返回结构化 `{ ready: false, error_code, message }`，并在 `apps/node/src/main.ts:1733-1739` 增加 `reportError` 日志与 `diagnostic_code` 纵深识别。修改位置：`design.md`（现状分析、D4 §1、主流程 2、M1）、`specs/gateway/agent-capabilities.md`。
- **`R1-C3`** (`accepted`): 在 `KnowledgeRuntime.skill()`（在线 `skill_manage` 路径）与 `review()`（`skills` 分支）按 `project`/`global` 作用域触发 `onSkillsChanged`；修正契约落点为 `packages/product-contracts/src/im-gateway-inputs.ts:79`（`node.capabilities.changed` 新增可选 `agent_id`）与 `runtime-notification.ts:19`（`agentId` 改为可选）；同步 `client.ts:180` 与 `inspector.invalidate(scope)` 局部失效、`apps/node/src/main.ts:1067` 传 `agent_id`、`apps/im-server/src/catalog-reads.ts` 同步失效同 `workspace_root` Agent，以及 `gateway.ts` 仅在无已创建助手节点上后台预热。修改位置：`design.md`（现状分析、D2、协议字段增量、M1）、`specs/gateway/agent-capabilities.md`、`specs/im/agents-nodes.md`。
- **`R1-C4`** (`accepted`): 修订 `canUsePrewarmedSpare` 检查全部三类真实插件源（`extensions.global`/`agent`/`workspace` 与 `join(resolveAgentHome(config, workspace), 'plugins')`）及 `.env*` 文件，任一存在或 FS 异常均 fail-closed 回退原生冷启；同步更新 `configuration-inspector.ts:199` 为 `(fresh || spareEligible)` 续补 `spare`。修改位置：`design.md`（既有约束、D3、风险 2、M1）、`specs/gateway/agent-capabilities.md`。
- **`R1-C5`** (`accepted`): `specs/gateway/agent-capabilities.md` 完整保留 `临时能力检查不污染或阻塞持久执行` 既有全部 6 个 Scenario 并精准修订 POSIX 启动预算与轻量保存条款；`specs/im/agents-nodes.md` 改为精准锚定现行 `节点 runtime 能力按需向在线网关解析,不入库快照` 与 `已保存配置的首次展示不等待节点能力检查`（消除与既有条款冲突），新增 `## ADDED Requirements` 承载保存超时透传与超时自愈。修改位置：`specs/gateway/agent-capabilities.md`、`specs/im/agents-nodes.md`、`design.md`（契约层增量）。
- **`R1-W1`** (`accepted`): 新增 `CapabilityState.prepareLightweight()` 保持并发配置预留冲突检查与 `configuration.apply` `matches()` 对齐；补全 `knowledge.enabled` 与 `knowledge.globalSkillRoot` 至 `requiresCapabilityPreparation`（并加穷举字段测试）；将 `validationOnly` 准确落在 `configuration.inspect` / `configuration.catalog` 与 `ConfigurationInspector` 去重 key，并返回 `workflows: []`。修改位置：`design.md`（D1、协议字段增量、M1）。
- **`R1-W2`** (`accepted`): 明确轻量保存解除 Web `configSaveBlocked` 与 `mutationFn` 对 `!ready`/`isFetching` 的误拦截，区分 `timeout` 提示；补齐 iOS 首屏 `view=saved` 并发读取、修正 L460「离线配置摘要」与 L1220 硬编码提示、补齐 `agentError` 三类错误码；修正 `main.ts` 行号（L1733–1739 / L1916 / L1067）与 `src/IM/frontend/src/i18n/{zh,en}.json` 文件名。修改位置：`incident.md`、`design.md`（现状分析、D4 §3、五端对齐矩阵、M1）、`specs/im/agents-nodes.md`。
- **`R1-R1` & `R1-R2`** (`accepted`): 已在《五端对齐矩阵》标注 macOS `spare` 与 Linux POSIX 预算差异，并在《风险与回退》列出需按新契约同步的 4 项既有回归测试清单。

## Round 2

### Metadata

- **Reviewer**: independent-design-reviewer (`df484e07-600d-47ba-aa87-7714b534d20d`, subagent)
- **Target**: `docs/changes/bugfix-994-settings-catalog-save-isolation` (`incident.md`, `design.md`, `specs/gateway/agent-capabilities.md`, `specs/im/agents-nodes.md`, `design-review.md`)
- **Review Mode**: `delta`
- **Mode Reason**: Round 2 addresses bounded design and delta-spec revisions from Round 1 (introducing `node.models.catalog` / `live_models`, `CapabilityState.prepareLightweight`, `RpcError.data.diagnostic_code`, `KnowledgeRuntime.skill()` scoped invalidation, `canUsePrewarmedSpare` plugin checks, and rewritten canonical delta-spec anchors); unaffected architecture, review arrangement, prototype boundary, recording plan, and M1 scoping retain Round 1 evidence.
- **started_at**: `2026-12-16T17:28:39+09:00`
- **completed_at**: `2026-12-16T17:29:38+09:00`
- **duration**: `0m59s`

### Verdict

**Issues Found (Changes Requested)** — **1 CRITICAL / 1 WARNING**

### Coverage 与证据

- **本轮增量核验**：
  - 核查 `packages/dsh-integration/src/agent-context.ts:12-23`（`initializeContextProfile`）与 `workspace-tools.ts:160-163,202-206`，验证 `design.md:155` 对 `agentHome/plugins/` 的准入条件是否会让现有助手重新退化为 0% `spare` 命中；
  - 核查 `apps/node/src/capabilities.ts:50-94` 与 `packages/product-contracts/src/im-control-catalog.ts:86-89` / `im-control-http.ts:6,33`，核实 `node.models.catalog` 纯内存模型投影与 `live_models` 契约文件落点；
  - 逐条对照 `docs/specs/gateway/agent-capabilities.md:1289-1318` 与 `docs/specs/im/agents-nodes.md:458-535,1232-1244`，验证两份 delta-spec 的 canonical 锚点与全部既有 Scenario（Gateway 6 条、IM 12+2 条）完整保留且无冲突；实跑 `python3 scripts/docs_check.py` 通过（254 Markdown sources, 77 required routes）。
- **延续项（`retained_from: Round 1`）**：核心问题归因、跨包依赖红线、非 Windows 写入 RPC 45s 期限边界、审查编组与关键旅程录屏计划、跳过 `prototype.html` 判定、无一次性迁移判定均无实质变化，沿用 Round 1 证据。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核验证据 | 状态 |
|---|---|---|---|
| `R1-C1` | 新增零子进程 `node.models.catalog` 与 `live_models`，双端消费并定义 `reasoning_effort` 重置规则 | `design.md` D4 §2–3（L171–180）与 `apps/node/src/capabilities.ts:64-93` 闭合（契约文件名笔误拆为 `R2-W1`） | `closed` |
| `R1-C2` | `client.ts:174-179` 包装 `RpcError` 带 `diagnostic_code`，`index.ts` `prepare()` 直接结构化返回，`main.ts:1733-1739` 日志+兜底 | `design.md` D4 §1（L166–170）与 `packages/dsh-integration/src/rpc.ts:207-214` 闭合 | `closed` |
| `R1-C3` | `KnowledgeRuntime.skill()` / `review()` 按 `project`/`global` 触发，更新 `im-gateway-inputs.ts:79`、`runtime-notification.ts:19`、`client.ts:180`、`main.ts:1067`、`CatalogReads.invalidateAgentScope` | `design.md` D2（L128–146）与协议增量（L246–247）及 `specs/` 全部对齐源码 | `closed` |
| `R1-C4` | 检查 `extensions.{global,agent,workspace}`、`agentHome/plugins/` 与 `.env*`，并更新 `configuration-inspector.ts:199` 续补 | `extensions` 与 `.env*` 与续补已闭环，但 `design.md:155` 对 `agentHome/plugins/` 要求「纯空才放行」与 `initializeContextProfile` 冲突，转新单 `R2-C1` | `still-open`（收敛至 `R2-C1`） |
| `R1-C5` | 修正两份 delta-spec 锚点并完整保留既有 Scenario，新增 `ADDED` Requirement | `specs/gateway/agent-capabilities.md`（6 旧 + 4 新）、`specs/im/agents-nodes.md`（12+2 旧 + 2 新）全部锚定真实 canonical 标题，`docs_check.py` 全绿 | `closed` |
| `R1-W1` | 新增 `CapabilityState.prepareLightweight()`，补齐 `knowledge.enabled`/`globalSkillRoot`，`validationOnly` 落于 `inspect`/`catalog` + 去重 key 并返 `workflows: []` | `design.md` D1（L100–127）与协议增量（L248）闭合 | `closed` |
| `R1-W2` | 解除轻量保存在 `!ready`/`isFetching` 时的拦截；iOS 补首屏 `view=saved`、修 L460/L1220 与 `agentError`；修正源码行号与 `i18n/{zh,en}.json` | `design.md` 现状分析（L24, L32, L34）、D4 §3（L178–187）、五端对齐矩阵（L258, L261）闭合 | `closed` |
| `R1-R1` / `R1-R2` | 标注 macOS `spare` vs Linux POSIX 预算；列出 4 项需同步回归测试 | `design.md` 五端对齐矩阵（L262）与风险 3（L289–294）已补充 | `closed` |

### Issues

#### `R2-C1` [CRITICAL] `design.md:155` 要求 `agentHome/plugins/` 必须「纯空或不存在」才允许领用 `spare`，会导致所有现有助手在首次启动后 `spare` 命中率仍为 0%

- **位置**：`design.md` D3 第 4 条（L155）
- **证据**：
  - `design.md:155` 写明：「解析 `join(resolveAgentHome(input.config, input.cwd), 'plugins')`……若该目录不存在（`ENOENT`）或为空目录则放行；**若存在任何子项/自定义 bundle/patch/local/linked 入口（除纯空状态外）则 fail-closed 返回 `false` 走原生冷启。**」
  - 核查实际源码 `packages/dsh-integration/src/workspace-tools.ts:160-163` 与 `packages/dsh-integration/src/agent-context.ts:12-23`：任何现有助手只要启动过一次或被 `WorkspaceOwner.create()` 检视过一次，`initializeContextProfile(join(agentHome, 'plugins'))` 就会自动在该目录写入默认 `package.json`（仅含内置 `dsh.profile.bundles: ["dsh-agent-context"]` 与 `nano.agentContextDefaultInitialized: true`）以及空的 `cordis.patch.yml`（`[]`）。
  - 因此在真实环境与本地 E2E 环境中，现有助手的 `agentHome/plugins/` 目录**必然非空**（含系统自动初始化的 `package.json` / `cordis.patch.yml`）。若按 L155「除纯空状态外一律返回 `false`」实施，所有现有助手将继续 100% 跳过 `spare` 回退原生冷启，直接使本次 `spare` 优化失效；而 `specs/gateway/agent-capabilities.md:50` 的表述（「且 `agentHome/plugins/` 无自定义插件内容」）本身是正确的，仅 `design.md:155` 写死了「除纯空状态外」。
- **未修后果**：所有现有助手和本地 E2E 助手首次初始化后 `spare` 命中率仍为 0%，无法兑现 M1 退出标准第 3 条「本地干净标准工作区命中 `spare` 亚秒返回」。
- **修订方向**：将 `design.md:155` 与 `workspace-tools.ts:202-206` 对齐——当 `agentHome/plugins/` 满足以下任一条件时判定为「无自定义插件」放行 `spare`：① 目录不存在（`ENOENT`）或为空；② 通过 `loadProfileDirectory('nano', dir, anchor)` / `readProfileManifest` 核验后确认仅包含系统默认初始化的 `agentContextBundle`（`dsh-agent-context`），且 `skippedBundles` 为空、`patches` 为空、`layers` 不含 `agentContextBundle` 以外的包、`package.json` 的 `dependencies`/`dsh.profile.bundles` 不含自定义包、无 `localPackageNames` / `linkedRoots`（例如检查不存在额外本地/链接包或 `node_modules` 中的第三方扩展）。任何自定义插件条目、解析异常或文件系统错误仍一律 fail-closed 返回 `false`。

#### `R2-W1` [WARNING] `live_models` 的契约定义文件名在 `design.md` 中误写为不存在的 `control-http.ts`

- **位置**：`design.md` 现状分析（L16）、D4 §2（L176）、协议字段增量（L251）
- **证据**：核查 `packages/product-contracts/src/`，不存在 `control-http.ts`；`GET /im/v1/agents/:agent_id/settings` 的响应 schema `export const settings = z.object(...)` 实际定义在 `packages/product-contracts/src/im-control-catalog.ts:86-89`（由 `packages/product-contracts/src/im-control-http.ts:6,33` 引用）。
- **未修后果**：实现者与代码审查对照路径时易产生混淆。将三处路径修正为 `packages/product-contracts/src/im-control-catalog.ts` 即可。

### Recommendations

- **`R2-R1`**：`apps/node/src/capabilities.ts:64-67` 中，内置服务商模型（`native: true`）若未在 Node 配置显式填写 `reasoning`，其推理档位来自 DSH 目录的 `model_reasoning` fallback。`design.md:179` 已妥善定义在 `live_models` 未声明 `reasoning` 时重置为继承（`null`）并由 `configuration.apply` 权威兜底；若希望降级态连内置模型也能保留推理档位选项，节点可在内存中按 `model_revision` 缓存最近一次检视得到的 `model_reasoning` 供 `node.models.catalog` 复用（可选优化，非阻断）。

### Author Resolutions

- **`R2-C1`** (`accepted`): 修订 `design.md` D3 第 4 条，与 `workspace-tools.ts:160-163, 202-206` 及 `agent-context.ts:12-23` 对齐：允许 `agentHome/plugins/` 不存在、为空，或仅包含随包 `agentContextBundle`（`dsh-agent-context`）且无其他自定义 dependencies/bundles、空 `patches`、无 `localPackageNames`/`linkedRoots` 时放行 `spare`；遇任意非随包自定义插件、非空 `patches` 或 FS/解析异常均 fail-closed 回退原生冷启。
- **`R2-W1`** (`accepted`): 修正 `design.md` 中 3 处误写的 `packages/product-contracts/src/control-http.ts` 为真实文件 `packages/product-contracts/src/im-control-catalog.ts`（由 `im-control-http.ts` 导出）。
- **`R2-R1`** (`accepted`): 在 `design.md` D4 §2 中采纳建议，由节点按 `model_revision` 在内存缓存最近一次完整检视获得的 `model_reasoning`（模型修订变更时清空）供 `node.models.catalog` 复用，使内置模型在目录超时降级时亦保留推理档位列表。

## Round 3

### Metadata

- **Reviewer**: independent-design-reviewer (`df484e07-600d-47ba-aa87-7714b534d20d`, subagent)
- **Target**: `docs/changes/bugfix-994-settings-catalog-save-isolation` (`design.md`, `design-review.md`)
- **Review Mode**: `closure`
- **Mode Reason**: Round 3 verifies localized closure of Round 2 findings (`R2-C1`, `R2-W1`, `R2-R1`) with no architectural, boundary, delta-spec, or milestone changes; all other items retain Round 1 and Round 2 evidence.
- **started_at**: `2026-12-16T17:31:04+09:00`
- **completed_at**: `2026-12-16T17:31:23+09:00`
- **duration**: `0m19s`

### Verdict

**Approved** — **0 CRITICAL / 0 WARNING**

### Coverage 与证据

- **闭环核验**：核读修订后的 `design.md`（L16、L155、L172、L176、L251），`rg` 确认整个 unit 中无残留的 `control-http.ts` 误引用，实跑 `python3 scripts/docs_check.py` 通过（254 Markdown sources, 77 required routes）。
- **延续项（`retained_from: Round 1`, `Round 2`）**：现状分析、四项核心决策边界、双跳 RPC 错误透传、精准技能失效、两份 canonical delta-spec、五端对齐矩阵、审查编组、录屏计划与 M1 退出标准均无回退，沿用前两轮证据。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核验证据 | 状态 |
|---|---|---|---|
| `R2-C1` | 修订 `design.md` D3 第 4 条，与 `workspace-tools.ts:160-163, 202-206` 与 `agent-context.ts:12-23` 对齐 | `design.md:155` 明确允许 `agentHome/plugins/` 不存在、为空，或仅包含随包 `agentContextBundle`（`dsh-agent-context`）且无自定义 dependencies/bundles、空 `patches`、无 `localPackageNames`/`linkedRoots` 时放行 `spare`，任何自定义项或异常仍 fail-closed 回退原生冷启 | `closed` |
| `R2-W1` | 修正 3 处 `control-http.ts` 为 `im-control-catalog.ts`（经 `im-control-http.ts` 导出） | `design.md:16,176,251` 全部修正，全目录 `rg` 确认无残留误引用 | `closed` |
| `R2-R1` | 采纳按 `model_revision` 缓存最近检视 `model_reasoning` 供 `node.models.catalog` 复用 | `design.md:172` 已补充按 `model_revision` 内存缓存与修订变更清空规则，与 L179 未缓存时重置为继承（`null`）的兜底逻辑自洽 | `closed` |

### Issues

无。

### Recommendations

无。

## Round 4

### Metadata

- **Reviewer**: independent-design-reviewer (`df484e07-600d-47ba-aa87-7714b534d20d`, subagent)
- **Target**: `docs/changes/bugfix-994-settings-catalog-save-isolation` (`incident.md`, `design.md`, `specs/im/agents-nodes.md`)
- **Review Mode**: `delta`
- **Mode Reason**: User confirmed four bounded product UX refinements (`1B + 2B + 3A + 4B`) after Round 3 approval (adding `GET /settings?view=models`, moving capability-only timeout notice from top banner to in-place Capabilities section, and making retry progress copy explicit); D1–D3, dual-hop RPC error propagation, Gateway delta-spec, and overall architecture remain unchanged and retain Round 1–3 evidence.
- **started_at**: `2026-12-16T18:02:00+09:00`
- **completed_at**: `2026-12-16T18:02:59+09:00`
- **duration**: `0m59s`

### Verdict

**Issues Found (Changes Requested)** — **0 CRITICAL / 2 WARNING**

### Coverage 与证据

- **本轮增量核验**：
  - 核读修订后的 `incident.md`（Q4 与最终 Scenario）、`design.md`（涉及范围、架构总览、D4 §2–3、主流程 1、协议字段增量、五端对齐矩阵、审查编组、录屏计划、delta-spec 相对链接与 M1）、`specs/im/agents-nodes.md`；
  - 对照实际源码核实 `packages/product-contracts/src/im-http-query.ts:57`、`packages/product-contracts/src/im-control-http.ts:33,66-68`、`packages/product-contracts/src/im-control-catalog.ts:86-89`、`apps/im-server/src/control-routes.ts:490`、`src/IM/frontend/src/features/settings/agents/agent-detail-page.tsx:1772-2095`、`src/IM/ios/NanoIM/Features/Agents/AgentConfigView.swift:240-257`；
  - 确认安全与权限不变量未因 `1B + 2B + 3A + 4B` 退化：`view=saved` 保持零节点 RPC；`view=models` 仅走纯内存 `node.models.catalog` 且保持 `live_capabilities: null, ready: false`，不授予任何能力写权限，复用 `settingsProfile` / `settingsConnection` 鉴权与租户边界；页顶保留全部整页级阻塞（离线、未知、无权限、未决操作、全页不可用）；`specs/im/agents-nodes.md` canonical 锚点与既有 Scenario 完整无回归；`../../specs/...` 相对链接已修正。
- **延续项（`retained_from: Round 1`, `Round 2`, `Round 3`）**：D1–D3、`RpcError.data.diagnostic_code` 双跳透传、`canUsePrewarmedSpare` 全三类插件源与默认 `dsh-agent-context` 放行规则、`specs/gateway/agent-capabilities.md`、原型判断边界与无一次性迁移结论均未变更，沿用前三轮证据。

### 历史问题闭环

无未关闭历史问题（Round 1–3 所有问题已于 Round 3 全部闭环）。

### Issues

#### `R4-W1` [WARNING] `design.md` 的 G2/M1/D4 结论残留 Round 3「页顶超时横条/静默重拉」旧表述，且「自动化」页签原位提示覆盖存在盲区

- **位置**：`design.md` D4 结论（L164）、G2 审查编组（L281）、M1 退出标准（L325）、D4 §3 原位提示（L187–191）
- **证据**：
  1. **内部口径自相矛盾**：本轮 `1B + 4B` 已将能力目录超时从页顶横条移至能力区原位，并将静默重试改为显式「正在自动重试…」，但 `design.md:164` 仍写「为超时横条提供最多 2 次退避静默自愈」、`L281`（G2）仍写「顶部超时横条文案清晰、自动退避自愈消条」、`L325`（M1 `[reviewer]` 第 1、5 条）仍写「后台静默重拉窗口」「超时横条区分原因」。独立实施与审查按 M1/G2 核验时会与 D4 §3 / `specs/im/agents-nodes.md` 冲突。
  2. **「自动化」页签原位提示覆盖盲区**：核查 Web `src/IM/frontend/src/features/settings/agents/agent-detail-page.tsx:2032-2090`（`activeSection === "automation"`）与 iOS `src/IM/ios/NanoIM/Features/Agents/AgentConfigView.swift:255-256`（`entry == .automation`），两端的「自动化」页签同样包含依赖实时能力目录的 Feature 开关（`cron_scheduling`、`heartbeat`），能力目录超时时也会因 `capabilitiesReadOnly` / `capabilitiesDisabled` 被禁用。若原位提示仅渲染在「能力」（`abilities`）页签内，用户在超时态进入「自动化」页签将看到置灰开关却无任何原因说明与手动刷新入口。
- **未修后果**：下游审查者按 M1/G2 验收口径冲突；用户在超时态打开「自动化」页签看到无原因置灰的定时/定期检查开关。
- **修订方向**：① 同步更新 `design.md` L164、L281、L325 与 `1B + 2B + 4B` 完全一致（含验证 `view=models` 并行快出、页顶零打扰、原位显式「正在自动重试…」）；② 在 `design.md` D4 §3（及必要时 `specs/im/agents-nodes.md`）明确所有依赖实时能力目录的编辑页签（Web `abilities` / `automation`、iOS `.abilities` / `.automation`）均原位展示能力目录超时与重试提示，「助手设置」（基本资料与模型）保持零打扰。

#### `R4-W2` [WARNING] `view=models` 查询参数契约位置在 `design.md` 中误指向不存在的 `im-control-catalog.ts` `settings.query.view`

- **位置**：`design.md` D4 §2（L175）、协议字段增量（L258）
- **证据**：核查 `packages/product-contracts/src/im-control-catalog.ts:86-89`，该文件仅定义响应体 schema `export const settings = z.object(...)`，并无 `settings.query` 字段。实际源码中：
  - `GET /im/v1/agents/:agent_id/settings` 的允许查询参数 `view` 已声明在 `packages/product-contracts/src/im-http-query.ts:57`（`fields([], ['view'])`）；
  - 客户端请求构造器位于 `packages/product-contracts/src/im-control-http.ts:66-68`（当前签名为 `request(agentId: string, savedOnly: boolean)`，需扩展为支持 `view?: 'saved' | 'models'`）；
  - 服务端参数值分支/校验位于 `apps/im-server/src/control-routes.ts:490`（`query(req, controlHttp.settings.route).view`）。
- **未修后果**：实施者按 `im-control-catalog.ts` 找 `settings.query.view` 会走弯路或遗漏更新 `im-control-http.ts:66-68` 的请求签名。修正为准确文件位置（`im-control-http.ts` 请求构造 + `im-http-query.ts` 复用已有 `view` + `control-routes.ts` 路由分支/值校验 + `im-control-catalog.ts` 响应体 `live_models`）即可。

### Recommendations

无。

### Author Resolutions

- **`R4-W1`** (`accepted`): 清理 `design.md` 中 D4 结论、G2 审查编组与 M1 退出标准里残留的「顶部超时横条」「静默重拉」旧表述，统一对齐 `1B`（页顶仅整页阻塞、原位提示）与 `4B`（显式「正在自动重试…」），并在 `design.md` 与 `specs/im/agents-nodes.md` 明确 Web（`abilities` + `automation` 页签）与 iOS 对应能力/自动化入口均原位展示该超时/重试提示。
- **`R4-W2`** (`accepted`): 修正 `design.md` 中 `view=models` 的契约落点为 `packages/product-contracts/src/im-http-query.ts:57`（可选 `view` 查询参数）、`packages/product-contracts/src/im-control-http.ts:66-68`（请求构建器扩展 `view?: 'saved' | 'models'`）及 `apps/im-server/src/control-routes.ts:490`（服务端派发与校验）；`im-control-catalog.ts:86-89` 仅承担响应体 `live_models`。

## Round 5

### Metadata

- **Reviewer**: independent-design-reviewer (`df484e07-600d-47ba-aa87-7714b534d20d`, subagent)
- **Target**: `docs/changes/bugfix-994-settings-catalog-save-isolation` (`design.md`, `specs/im/agents-nodes.md`, `design-review.md`)
- **Review Mode**: `closure`
- **Mode Reason**: Round 5 verifies localized closure of Round 4 warnings (`R4-W1`, `R4-W2`) with no architectural, boundary, or requirement changes; all other items retain Round 1–4 evidence.
- **started_at**: `2026-12-16T18:04:20+09:00`
- **completed_at**: `2026-12-16T18:04:33+09:00`
- **duration**: `0m13s`

### Verdict

**Approved** — **0 CRITICAL / 0 WARNING**

### Coverage 与证据

- **闭环核验**：核读 `design.md`（L164、L175、L188–191、L258、L281、L325）与 `specs/im/agents-nodes.md`（L114–115），`rg` 确认全 unit 源码文档中零残留「顶部超时横条」「静默重拉」「`settings.query.view`」，实跑 `python3 scripts/docs_check.py` 通过（259 maintained Markdown sources, 77 required routes）。
- **延续项（`retained_from: Round 1`, `Round 2`, `Round 3`, `Round 4`）**：全部技术决策、跨进程错误透传、安全边界、双 delta-spec、五端矩阵、审查安排与录屏计划无回退，沿用前四轮证据。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核验证据 | 状态 |
|---|---|---|---|
| `R4-W1` | 清理 D4 结论、G2、M1 中残留旧表述，明确 Web（`abilities` + `automation`）与 iOS 对应能力/自动化入口原位展示提示 | `design.md` L164、L188–191、L281、L325 与 `specs/im/agents-nodes.md` L114–115 全部统一至 `1B + 2B + 4B`，`rg` 确认无残留旧表述 | `closed` |
| `R4-W2` | 修正 `view=models` 契约落点至 `im-http-query.ts:57`、`im-control-http.ts:66-68` 与 `control-routes.ts:490`，保留 `im-control-catalog.ts:86-89` 为响应体 `live_models` | `design.md` L175、L177、L258 已全部对齐实际源码落点，`rg` 确认无 `settings.query.view` 误引用 | `closed` |

### Issues

无。

### Recommendations

无。
