# feat-1177: Design Review

## Round 1

### Metadata

- **Reviewer**: independent subagent (`change-design-reviewer`, conversation `2fd6c65d-5fad-4a35-a3da-075d5fbf1e47`)
- **Target**: `docs/changes/feat-1177-custom-acp-connect-and-mode-discovery/` (`spec.md`, `design.md`, `prototype.html`, `milestones/M1/.gitkeep`)
- **review_mode**: `full`
- **mode_reason**: Gate 2 首轮完整独立设计审查。
- **started_at**: `2026-12-26T19:49:27+09:00`
- **completed_at**: `2026-12-26T19:56:26+09:00`
- **duration**: `6m59s`

### Verdict

**Issues Found** — `2 CRITICAL / 5 WARNING / 2 Recommendations`

### Coverage 与证据

- **现状与真实生产入口核实**：已逐一核对以下真实生产代码（非仅测例），确认大部分改动落点准确，同时暴露多处未闭合接缝：
  - 共享契约与代码生成：`packages/product-contracts/src/worker-runtimes.ts`、`node-rpc.ts`、`im-control-http.ts`、`im-http-routes.ts`、`desktop-local-wire.ts`、`desktop-http.ts`、`im-gateway-results.ts`，以及 `scripts/generate-desktop-http.ts`、`scripts/render-desktop-local.ts`、`scripts/generate-client-contracts.ts`。确认 `render-desktop-local.ts` 已支持 `maxLength`、`enum` 及 `^acp:[a-z0-9][a-z0-9._-]{0,63}$` 正则；但 `design.md` 漏列 `scripts/generate-desktop-http.ts` 与 `apps/desktop/src/generated_desktop_local.rs`（见 `R1-W1`）。
  - Node 节点：`apps/node/src/worker-models.ts`、`configuration.ts`、`worker-catalog-service.ts`、`node-command-handlers.ts`、`local-admin.ts`、`local-admin-cli.ts`、`local-bridge.ts`、`local-node-service.ts`、`local-connection.ts`、`model-setup.ts`。确认 Desktop 停机与在线两路径经 `catalogToDesktopProbeItems` 均透传 `item.acp`，Onboarding 经 `model-setup.ts` 的 `main_runtimes` 透传 `WorkerRuntimeCatalogItem`；但发现 `WorkerModelCatalogManager.observe()` 会抹掉 `available_modes` / `default_mode`、`skip_probe` 在多处手工映射点会被丢弃且未封口节点不变量（`R1-C1`），以及 `local-admin.ts` 桥接超时 18s < 30s ACP 探测预算（`R1-W1`）。
  - IM 服务端与 PA：`apps/im-server/src/node-control-helpers.ts`、`control-routes.ts`、`node-rpc-policy.ts`、`personal-node-management.ts`；`packages/dsh-integration/src/personal-security.ts`；`packages/cli-runtime/src/mcp/host-gateway.ts`；`packages/personal-assistant/assets/personal-skills/nano-node-management/SKILL.md`。发现 PA `node_management` 工具通过 `JSON.stringify(result)` 直接消费 `acp.available_modes` / `acp.default_mode` 且 `acp_worker` 允许 `additionalProperties: true` 透传 `upsertNodeAcpWorker`（`R1-C2`）。
  - Desktop 宿主与共享前端：`apps/desktop/src/host_server/node_admin.rs`、`apps/desktop/src/local_node.rs`；`src/IM/frontend/src/features/settings/nodes/custom-acp-worker-modal.tsx`、`node-runtime-settings-section.tsx`、`src/IM/frontend/src/desktop/desktop-local-computer-card.tsx`、`src/IM/frontend/src/features/onboarding/onboarding-page.tsx`。确认三入口当前均在 `upsert` 返回后无条件关窗，且弹窗 `useEffect([open, editingItem])` 会在 `editingItem` 更新时清空表单与错误态（`R1-W2`）。
  - 验收固件：`packages/dsh-integration/tests/fixtures/fake-acp-v1-worker.mjs`。发现 Runbook 误写 `--fail-auth`（实际为 `--auth-error`）且固件未支持模式 `description`（`R1-W4`）。
- **需求覆盖与关键决定**：`spec.md` 3 组 Requirement / 7 个 Scenario 的用户交互主线（新建两阶段、无模式不露空下拉与 `--flag` 防呆、失败留窗与暂存降级、编辑态缓存直选/失效修复/脏配置重探、列表行模式标签）在设计主线中均有对应落点，但 `skip_probe` 安全不变量与 `observe()` 缓存持久化未闭合（`R1-C1`），三入口保存失败留窗交接协议未定义（`R1-W2`）。
- **架构判断（职责、依赖方向、抽象与复用）**：
  - 依赖方向符合 `AGENTS.md` 红线：无跨包相对路径绕过，PA/IM/前端不 import DSH，只读探活由 `apps/node` 承载、IM/Desktop 宿主仅做鉴权与路由转发。
  - 将 `available_modes` / `default_mode` 挂在 `item.acp`（`CustomAcpWorkerMetadata`）下而非顶层合理，避免污染内置引擎结构并保持向前兼容。
  - 复用 `probeAcpV1Models`、`extractAcpV1ModelsAndModes`、`CLI_PROBE_REQUEST_TIMEOUT_MS`、`SecretRedactionRegistry` / `scrubProbeText` 及共享 `CustomAcpWorkerModal` 均合理；新增独立只读 `probe` 通道而非复写 `upsert` 落盘，避免脏配置先写盘污染节点列表，新增复杂度与收益相称。
- **五端对齐矩阵与 CI 门禁**：使用 `scripts/docs_check.py:parse_platform_parity_matrix` 校验 `## 五端对齐矩阵` 结构合法（5 行精确匹配、处置值合法、理由非空，`0 problems`）。但按 `scripts/ci_change_scope.py` 与 `scripts/check_platform_parity.py`，本次改动文件会触发 `creation` 与 `settings` 关键场景校验，需提前在设计与 M1 中落实 `creation/iOS` 与 `settings/iOS` 的 `retained` 核验与测试覆盖（`R1-W5`）。
- **前端原型独立操作**：使用 Playwright 无头 Chromium 独立加载并实操 `prototype.html`（1360×920 桌面与 390px 窄屏，0 console/page error），完整走通「抽屉点击 `+ 添加本地 ACP 引擎` → 填表 → `测试并连接` → 选 `auto` → `保存并启用` → 抽屉列表实时出现 `模式: Auto (auto)`」、「场景 3 未登录失败留窗 → `暂不验证，先保存配置` → 标为不可用草稿」、「场景 5 失效模式标红展开富下拉改选 → 保存恢复」、「场景 4 启动配置脏态 + 切换 `标出本次新增` 开关不重置表单、不挤动布局」及 390px 窄屏弹窗底栏完整可见。同时目视核查了作者代表性截图（`10-real-nodes-drawer.png` 至 `13-real-mobile-drawer.png`、`02`、`04`、`05`、`06`）。原型整体清晰还原了 Crewden `/settings/nodes` 与 456px 抽屉上下文，满足决策明确、环境真实、变化可辨、交互完整、场景可控五项标准（仅 `timeout` 演示项缺失，记 `R1-R1`）。
- **审查安排、录屏与 Milestone**：发现漏选 `agent-context-review`（`R1-C2`）、录屏计划误写「不录」（`R1-W3`）、Runbook 固件参数有误且缺模式描述覆盖（`R1-W4`）、delta-spec canonical Requirement 锚点与 `check_platform_parity` 门禁未补齐（`R1-W5`）。单 M1 拆分合理，无不必要横切，`milestones/M1/.gitkeep` 符合骨架约定；无一次性部署迁移需求。

### 历史问题闭环

无（Round 1 首轮审查）。

### Issues

#### `R1-C1` [CRITICAL]: `skip_probe: true` 草稿保存与 `WorkerModelCatalogManager.observe()` 存在数据流与不变量缺口

- **具体位置**：`design.md` §关键决策 4、§接口与数据流 1 & 4、§现状分析
- **证据**：
  1. `apps/node/src/worker-models.ts:1596-1632`（`WorkerModelCatalogManager.observe`）在真实 Worker 握手后重建 `CachedWorkerModelEntry` 覆盖 `this.cache.runtimes[runtime]`，目前仅写 `resolved_path` / `default_model` / `models` / `checked_at` / `config_fingerprint` / `probe_outcome`。`design.md` 未要求 `observe()` 保留既有 `available_modes` / `default_mode`（在 `config_fingerprint` 未变时）或同步接收观测到的模式，也未在 §接口与数据流 4 说明 `refresh()`（`worker-models.ts:1572-1580`）的对应写入点。
  2. `packages/product-contracts/src/worker-runtimes.ts:241-325`（`normalizeCustomAcpWorkerUpsert`）以及 `apps/node/src/node-command-handlers.ts:152-160`、`apps/node/src/local-bridge.ts:435-443`、`apps/node/src/local-admin-cli.ts:56-65` 均手工逐字段组装 `{ display_name, command, args, mode, env_updates, enable }`，未闭合 `skip_probe` / `draft_probe_outcome` / `draft_probe_detail` 的透传与校验。
  3. `apps/node/src/configuration.ts:914` 在新建且未传 `enable` 时默认 `shouldEnable = true`；`apps/node/src/worker-catalog-service.ts:231`（在线）与 `apps/node/src/local-admin.ts:793`（Desktop 停机回退）均无条件调用 `workerModelCatalog.refresh(undefined, [applied.runtimeId])`。方案未规定节点侧硬不变量：
     - `skip_probe: true` 时必须由 `normalizeCustomAcpWorkerUpsert` / 节点强制 `enable = false`（或对 `skip_probe: true && enable: true` 返回 422 拒绝）；
     - 缺省 `draft_probe_outcome` 时必须强制写入非就绪失败态（如 `'handshake_failed'`），防止空缓存落入 `worker-models.ts:1143-1148` 的冷态分支误判为 `available: true, ready_for_main: true`；
     - 在线 `applyNodeAcpWorkerUpsert` 与停机 `upsertLocalNodeAcpWorker` 在 `skip_probe: true` 时跳过 `refresh()`，改为经 `WorkerModelCatalogManager` 写入带最新 `config_fingerprint` 与 `probe_outcome` 的草稿缓存并落盘；
     - 对客户端传入的 `draft_probe_detail` 执行节点侧脱敏（`scrubProbeText`，包含本次合并的密文值）或按 `draft_probe_outcome` 生成受控文案，禁止将未脱敏的客户端自由文本直接持久化进缓存。
- **未修后果**：首次真实派工即静默擦除持久化的 `available_modes` / `default_mode`，令编辑态模式选择器退化为空；同时 `skip_probe` 参数在任一映射点丢失将导致暂存草稿仍卡死 30s 探活，或未携带 `enable: false` / `draft_probe_outcome` 的调用绕过门禁使未验证引擎被启用并冒充可用。

#### `R1-C2` [CRITICAL]: PA `node_management` 新增模型可读返回字段且透传 `acp_worker`，但审查安排漏选 `agent-context-review` 且遗漏 `personal-skills/nano-node-management` 与 PA `skip_probe` 边界

- **具体位置**：`design.md` §既有约束（L40）、§本次审查安排（L300-305）、§契约层增量（L322）
- **证据**：
  1. `packages/product-contracts/src/im-gateway-results.ts:355` 的 `nodeManagementWorkerRuntime` 直接复用 `customAcpWorkerMetadataSchema`，且 `packages/dsh-integration/src/personal-security.ts:753` 对 `node_management` 采用 `render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }]` 直接进入 PA 模型上下文。`design.md` L40 自身也声明「`get` / `upsert_acp_worker` 将自动携带新的可选 `acp.available_modes` / `acp.default_mode` 元数据供 PA 准确参考」。
  2. `packages/dsh-integration/src/personal-security.ts:747` 与 `packages/cli-runtime/src/mcp/host-gateway.ts:518` 对 `node_management.acp_worker` 均声明 `additionalProperties: true`，且 `apps/im-server/src/personal-node-management.ts:276` 将 `args.acp_worker` 原样转发给 `upsertNodeAcpWorker`。若不在 `personal-node-management.ts` 显式拒绝或剥离 `skip_probe` / `draft_probe_*`，PA 写路径将意外获得无文档声明的草稿跳过探活能力。
  3. `design.md` L322 仅核对 `packages/personal-assistant/assets/skills/`，漏掉了实际位于 `packages/personal-assistant/assets/personal-skills/nano-node-management/SKILL.md` 的 PA 节点管理专属 Skill（其 L27 仅列举 `acp.command`/`args`/`mode`/`env_keys`，L38-45 说明 `upsert_acp_worker` 契约）。
  4. 按 `change-design-reviewer` 规范：凡方案新增/修改工具返回状态字段或模型可读状态，须在 `design.md` 明确 Consumer / Context 边界（含 `available_modes` 数量与单条描述长度上限对 PA 上下文体积的约束、是否同步 `nano-node-management/SKILL.md` 及 PA 拒绝 `skip_probe`）并在 `## 本次审查安排` 纳入 `agent-context-review`（可并入编组 1，且验证方法须覆盖实际 `node_management` 渲染输出与 Skill 一致性，不降级为纯静态读码）。
- **未修后果**：PA 模型上下文收到未经评估与审查的新增字段，与 `nano-node-management` Skill 描述脱节，且 PA 端 `upsert_acp_worker` 意外暴露 `skip_probe` 旁路。

#### `R1-W1` [WARNING]: Desktop 本机桥接超时预算（18s vs 30s ACP 探活）与超时误回退，以及漏列 `generated_desktop_local.rs` / `scripts/generate-desktop-http.ts`

- **具体位置**：`design.md` §现状分析（L12-23）、§接口与数据流 2、§五端对齐矩阵
- **证据**：
  1. `apps/node/src/worker-models.ts:39` 定义 `DEFAULT_ACP_MODEL_PROBE_TIMEOUT_MS = 30_000`（对应 `docs/specs/gateway/agent-capabilities.md` 30 秒冷启动预算）；但 `apps/node/src/local-admin.ts:536` 的 `requestBridgeUpsertAcpWorker` 仅使用 `timeoutMs = 18_000`，超时后 resolve `null`，导致 `upsertLocalNodeAcpWorker`（`:756-778`）把在线桥接超时误判为守护进程未运行，静默落入停机分支二次写盘并二次启动 ACP 子进程。
  2. 方案未定义新 `requestBridgeProbeAcpWorker`（及同步修正 `requestBridgeUpsertAcpWorker`）的桥接超时预算（需高于 30s，如 38–40s，并保持在 `apps/desktop/src/local_node.rs:293` 默认 45s `local_admin_runtime_timeout_for_os` 内或为 `AcpWorkerProbe`/`AcpWorkerUpsert` 设独立预算），也未区分「socket 连接失败（守护进程不可达）」与「桥接请求超时（不回退二次直探）」。
  3. §涉及范围漏列 `scripts/generate-desktop-http.ts`（`handlers` 为 `satisfies Record<DesktopHttpOperation, string>`，新增 `localProbeAcpWorker` 必须同步登记）与生成的 `apps/desktop/src/generated_desktop_local.rs`（`LocalAdminCommand::AcpWorkerProbe` 枚举与 Rust 输入/输出校验器）；此外 `probeAcpWorkerDraft` 在存在私有 `PATH` 时应明确复用 `probeDesktopWorkers`（`local-admin.ts:96`）的 `resolved_path` 掩码语义，避免经探活结果泄露私有 `PATH` 绝对路径。
- **未修后果**：Desktop 在线模式下 20–30s 冷启动 ACP 探活或保存会提前超时并触发重复直探/双写；实施漏改生成脚本或漏交 `generated_desktop_local.rs` 会触发契约校验失败。

#### `R1-W2` [WARNING]: `CustomAcpWorkerModal` 与三入口的「保存探活失败留窗」状态交接契约未闭合

- **具体位置**：`design.md` §接口与数据流、§前端原型（现有 UX grounding）
- **证据**：
  1. 现有三处调用方 `node-runtime-settings-section.tsx:222`、`desktop-local-computer-card.tsx:325`、`onboarding-page.tsx:232` 均在 `upsert` 请求 200 返回后直接 `setAcpModalOpen(false)`。
  2. `custom-acp-worker-modal.tsx:68-97` 的 `useEffect([open, editingItem])` 在 `editingItem` 变更时会整表重置 `displayName`、`command`、`argsText`、`mode`、`newEnvRows` 与 `localError`。
  3. 按 `spec.md` 场景 4.2，编辑态跳过「重新探测」直接保存且新探活返回 `available === false` 时，配置已落盘，父组件需要更新引擎列表缓存，同时弹窗必须保持打开并立即展示最新错误与最新 `res.catalog_item.acp.available_modes` 供当场改选。方案未定义新的 `CustomAcpWorkerModalProps`（`onProbe` 签名、`onSubmit` 返回 `Promise<WorkerRuntimeCatalogItem>` 由弹窗决定关闭或留窗刷新 `availableModes`/`defaultMode`）以及规避 `useEffect([open, editingItem])` 重置现场的机制。
- **未修后果**：下游实施若仅改为条件关闭并更新 `editingItem`，会触发 `useEffect` 清空报错与未提交表单，或导致三入口行为不一致（尤其 Onboarding 容易漏改 `setAcpModalOpen(false)`）。

#### `R1-W3` [WARNING]: 关键旅程录屏设为「不录」，与 `journey-recording.md` 及本 unit 的可见影响不符

- **具体位置**：`design.md` §本次审查安排（L306）
- **证据**：
  - `docs/development/journey-recording.md` 明确将「新入口、面板、设置或向导（历史样例含 `feat-910 模型设置`）」归入「关键旅程」录屏范畴，仅对可见旅程不变的内部重构、后端/契约/评测/CI 豁免为「不录」。
  - `change-design-reviewer` 明确规定「有可见旅程却写不录、或无可见面却安排录屏，均作为 WARNING」。
  - 本 unit 重写了自定义 ACP 新建两阶段连接向导（含探测加载、能力回执、模式单选卡片、失败留窗与暂存降级）、编辑态富下拉与失效模式修复及列表行模式标签，影响 Web 节点抽屉、Desktop 本机卡片与 Onboarding 三个用户可见入口，静态截图难以完整呈现两阶段切换、探活过渡与失败留窗恢复。
- **未修后果**：交付缺少符合规范的动态旅程录屏证据；建议安排 1 段聚焦 Web 隔离栈（`1280×800`）的连续录屏，覆盖「新建两阶段探测选模式启用 → 未登录失败留窗暂存 → 编辑态失效模式一步修复与列表标签更新」，归档至 `~/.cache/nano-evidence/journeys/feat-1177/`。

#### `R1-W4` [WARNING]: `Runbook for Reviewer` 固件参数名错误且缺少模式 `description` 覆盖

- **具体位置**：`design.md` §Runbook for Reviewer（L336）、§Milestones M1 范围
- **证据**：
  1. `packages/dsh-integration/tests/fixtures/fake-acp-v1-worker.mjs:10,30` 的实际未登录参数是 `--auth-error`（不是 Runbook 写的 `--fail-auth`），传入 `--fail-auth` 会被忽略。
  2. 该固件 L142 固定返回 `availableModes: availableModes.map((m) => ({ id: m, name: m }))`，不含不同于 `id` 的 `name` 或 `description`，无法按 Runbook 在真实隔离栈中验证 `spec.md` 场景 1/4 及原型 `must-match` 要求的模式名称与说明文字渲染；同时 M1 `范围` 未列入 `packages/dsh-integration/tests/fixtures/`。
- **未修后果**：下游 reviewer 按 Runbook 无法复现未登录分支，也无法在真实隔离栈中验证带 `name`/`description` 的模式卡片与富下拉渲染。

#### `R1-W5` [WARNING]: delta-spec 未精确锚定 IM canonical Requirement 与既有 Scenario 保留边界，且漏掉 CI 关键场景复核（`creation/iOS`、`settings/iOS`）

- **具体位置**：`design.md` §契约层增量（L310-322）、§五端对齐矩阵、§Milestones M1
- **证据**：
  1. §契约层增量对 `docs/specs/im/agents-nodes.md` 与 `docs/specs/im/desktop-client.md` 仅泛写「扩展…自定义 ACP 引擎管理条款」，未锚定精确 canonical Requirement 名称：`agents-nodes.md` 的 `节点拥有者可在 Web 节点详情在线管理后台执行引擎与工具审批模型并免重启生效` 与 `无 LLM API 的新用户可通过本机已就绪外部 CLI 或本地自定义 ACP v1 引擎完成首次引导并自由切换路径`；`desktop-client.md` 的 `Desktop 提供本机节点运行状态、运行日志与本机专属配置的图形化管理`；也未声明 `MODIFIED` 下仍适用的既有 Scenario 保留（含 `gateway/agent-capabilities.md` 的 `ACP 慢启动与检测超时有可恢复的结果`、主引擎占用删除拦截、Desktop 热更新/重启边界与 Onboarding 双页签）。
  2. 按 `scripts/ci_change_scope.py:216-269` 与 `scripts/check_platform_parity.py:103-119`，修改 `worker-runtimes.ts`、`im-control-http.ts`、`control-routes.ts`、`onboarding-page.tsx`、`im-agent-config-api.ts` 会同时触发 `creation` 与 `settings` 关键场景校验。因 `iOS` 为 `platform-exempt`，CI 强制要求在 `review.md` 的关键场景复核表补充 `creation/iOS`（`src/IM/ios/Tests/AssistantCreationRecoveryTests.swift`）与 `settings/iOS`（`src/IM/ios/Tests/AgentContractsTests.swift`）两行 `retained` 记录，并由审查者核对对应测试通过。当前 `design.md` 仅提及 `AgentContractsTests`，漏列 `AssistantCreationRecoveryTests` 与 `check_platform_parity.py` 门禁投影。
- **未修后果**：归并 `docs/specs/` 时易漏改 Onboarding 或误伤既有 Scenario；PR 提交后会在 `check_platform_parity.py` 因 `[JOURNEY_MISSING] creation/iOS` / `settings/iOS` 阻断返工。

### Recommendations

- **`R1-R1`**：在 `prototype.html` 演示顶栏补齐 `探活:超时`（`timeout`）模拟选项与 `buildSimulatedProbe` 分支（当前 `renderProbeFailureBanner` 已有 `timeout` 文案，顶栏与模拟器缺对应分支），并将 `design.md` §原型走查 中的截图索引补充到最新的真实抽屉截图 `10-real-nodes-drawer.png`–`13-real-mobile-drawer.png`。
- **`R1-R2`**：明确 `probeAcpWorkerDraft` 收到不存在或已被删除的 `runtime_id` 时按无既有密文平滑探测（不误报 404）；并在前端 `CustomAcpWorkerModal` 对在途只读探活接入取消/代次守卫，防止用户在慢探活中途关闭或切换编辑目标后过期回执污染新弹窗状态。

### Author Resolutions (Round 1)

- **`R1-C1`**: `accepted` — 在 `design.md` v2（§关键决策 1/3、§接口与数据流 1/4）补齐：`WorkerModelCatalogManager.observe()` 在 `config_fingerprint` 匹配时保留既有 `available_modes` / `default_mode`；`normalizeCustomAcpWorkerUpsert` 与 `node-command-handlers.ts` / `local-bridge.ts` / `local-admin-cli.ts` 完整校验并透传 `skip_probe` / `draft_probe_outcome` / `draft_probe_detail`；节点侧强制 `skip_probe: true && enable === true` 422 拒绝、省略 `enable` 强制 `false`、跳过 `refresh()` 改经 `recordDraftProbe()` 写入脱敏非就绪态（默认 `'handshake_failed'`，`available: false, ready_for_main: false`）。
- **`R1-C2`**: `accepted` — 在 `design.md` v2（§接口与数据流 4「PA Context 边界」、§本次审查安排、§契约层增量、M1）明确 PA `node_management` 消费有界 `available_modes`（≤32 项、描述 ≤240 字符）与 `default_mode`，在 `apps/im-server/src/personal-node-management.ts` 显式拒绝 `skip_probe` / `draft_probe_*`，同步更新 `packages/personal-assistant/assets/personal-skills/nano-node-management/SKILL.md`，并将 `agent-context-review` 并入编组 1 以真实渲染输出核验。
- **`R1-W1`**: `accepted` — 在 `design.md` v2（§涉及范围、§关键决策 2、§接口与数据流 2、§五端对齐矩阵）补齐 `scripts/generate-desktop-http.ts` 与 `apps/desktop/src/generated_desktop_local.rs`；将 Desktop 桥接 `probe` / `upsert` 超时统一提至 `40_000ms`（Rust 宿主 `local_node.rs` ≥ 48s），区分 `timeout` / `unreachable` 与 `!live`，节点在线时严禁静默回退写盘；明确 `probeAcpWorkerDraft` 复用私有 `PATH` 掩码规则。同时按用户拍板将强关联的自定义 ACP 运行态热更新闭环（`CliMainRuntime` / `LocalCliWorkers` / DSH `LocalWorkers` 忙闲温和重建 + `fanOutWorkerCatalog` 分区 `onReady` 补发）一并纳入 `spec.md` v2 与 `design.md` v2。
- **`R1-W2`**: `accepted` — 在 `design.md` v2（§关键决策 5）闭合 `CustomAcpWorkerModalProps`（`onProbe` 含 `AbortSignal` 与代次守卫、`onSubmit` 返回 `Promise<WorkerRuntimeCatalogItem>`，由弹窗按 `available === true || skip_probe === true` 决定关闭或留窗刷新 `availableModes`/`defaultMode`）及规避 `useEffect([open, editingItem])` 重置现场的机制。
- **`R1-W3`**: `accepted` — 在 `design.md` v2（§本次审查安排、M1）将关键旅程录屏改为录制 1 段聚焦 Web 隔离栈（`1280×800`）的连续录屏，保存至 `~/.cache/nano-evidence/journeys/feat-1177/`。
- **`R1-W4`**: `accepted` — 在 `design.md` v2（§涉及范围、§Runbook for Reviewer、M1）将固件参数修正为 `--auth-error`，并纳入扩展 `packages/dsh-integration/tests/fixtures/fake-acp-v1-worker.mjs` 支持 `--modes-json`（含 `name`/`description`/`currentModeId`）。
- **`R1-W5`**: `accepted` — 在 `design.md` v2（§契约层增量、§五端对齐矩阵、§本次审查安排、M1）精确锚定 `gateway/agent-capabilities.md`、`im/agents-nodes.md`、`im/desktop-client.md`、`im/personal-agent.md` 的 canonical Requirement 与既有 Scenario 保留条款，并补齐 `creation/iOS`（`AssistantCreationRecoveryTests.swift`）与 `settings/iOS`（`AgentContractsTests.swift`）的 `retained` 门禁投影。
- **`R1-R1`**: `accepted` — 在 `prototype.html` 顶栏补齐 `探活:超时`（`timeout`）模拟选项与分支，并在 `design.md` §原型走查补全最新 `10-real-nodes-drawer.png`–`13-real-mobile-drawer.png` 截图索引。
- **`R1-R2`**: `accepted` — 在 `design.md` v2（§接口与数据流 2、§关键决策 5）明确未知/已删 `runtime_id` 探活平滑降级为无既有密文（不报 404），以及前端在途探活的 `AbortController` 与代次守卫。


## Round 2

### Metadata

- **Reviewer**: independent subagent (`change-design-reviewer`, conversation `2fd6c65d-5fad-4a35-a3da-075d5fbf1e47`)
- **Target**: `docs/changes/feat-1177-custom-acp-connect-and-mode-discovery/` (`spec.md` v2, `design.md` v2, `prototype.html`, `milestones/M1/.gitkeep`)
- **review_mode**: `full`
- **mode_reason**: 本轮不仅修复了 Round 1 全部问题，还将用户拍板并入的自定义 ACP 运行态热更新需求（问题 12）写入 `spec.md` v2 与 `design.md` v2，涉及需求、核心运行时边界（`cli-main-runtime.ts`、`cli-workers.ts`、`dsh-integration/src/local-workers/manager.ts`、`runtime-hosts.ts`）及 Milestone M1 范围变更，按规范执行 `full` 审查；未受影响的原型主体场景复用 Round 1 证据。
- **started_at**: `2026-12-26T20:08:48+09:00`
- **completed_at**: `2026-12-26T20:10:08+09:00`
- **duration**: `1m20s`

### Verdict

**Approved** — `0 CRITICAL / 0 WARNING / 1 Recommendation`

### Coverage 与证据

- **Round 1 历史问题全量核实**：逐条对照 `design.md` v2、`spec.md` v2 与 `prototype.html` 核验全部 2 CRITICAL / 5 WARNING / 2 Recommendations 均已闭环（见下方闭环表）。
- **新增范围（问题 12：自定义 ACP 配置运行态热更新闭环）真实生产入口核实**：
  - `packages/cli-runtime/src/runtime/cli-main-runtime.ts`：已核实 `setAcpWorkers`（L282）、`registerAgent`（L371）、`runtime.workers.catalog.updated`（L665）、`finishTurnToIdleOrNext`（L1852-1864）与 `detachDriver`（L2512）。`finishTurnToIdleOrNext` 已具备完整的 `sessionRow?.configDirty` → `detachDriver` 收尾链路，且队列中的下一回合在 L1907 会等待 `slot.closing` 后再按最新 `resolveAcpLaunch` 启动；方案复用 `ledger.setConfigDirty` 处理忙会话、对 `idle_warm` 立即 `detachDriver` 并置 `hibernated`，与现有实现完全契合。
  - `packages/cli-runtime/src/runtime/cli-workers.ts`：已核实 `ManagedWorkerHandle`、`closeWorkerRuntime`（L152）、`finish`（L180）、`ensureWorkerDriver`（L214）与 `openWorkerRuntime`（L370）。记录 `acpLaunchSignature` 并新增 `syncAcpLaunches()`（空闲立即关闭、运行中标 `configDirty` 于 `finish()` 释放）接口闭合。
  - `packages/dsh-integration/src/local-workers/manager.ts`：已核实 `setWorkerCatalog`（L368）、`activate`（L1218-1255）与 `onEnd` `finally`（L1554）。在 `Active` 记录 `acpSignature` / `configDirty` 并在 `setWorkerCatalog` 与 `activate` 复用分支前比对，可彻底消除空闲/续派沿用旧启动配置的问题且不强杀在途轮次。
  - `apps/node/src/worker-catalog-service.ts` 与 `apps/node/src/runtime-hosts.ts`：已核实 `fanOutWorkerCatalog`（L101）、分区 `initialize`（L355）与 `onReady`（L398）。通过单调 `catalogRevision` + 每分区 `partitionSyncedRevision` + 失败有界重试 + `onReady` 滞后补发，解决未就绪分区漏推与吞错问题。
  - `apps/node/src/local-admin.ts` 与 `apps/desktop/src/local_node.rs`：已核实 `requestBridgeUpsertAcpWorker`（L536）与 `local_admin_runtime_timeout_for_os`（L281）。桥接超时提至 40s、Rust 宿主预算 ≥48s，且 `live === true` 时区分 `timeout`/`unreachable` 明确报错而不静默回退写盘，消除“界面可用但在线节点仍跑旧配置”的根因。
  - 共享纯函数 `acpLaunchSignature` 置于 `packages/product-contracts/src/worker-runtimes.ts`（无 `node:crypto` 依赖），同时服务 `cli-runtime` 与 `dsh-integration`，架构边界清晰、无跨包越界。
- **需求覆盖、delta-spec、五端矩阵与门禁**：`spec.md` v2 全部 4 组 Requirement / 10 个 Scenario 均在 `design.md` v2 与 M1 退出标准完整覆盖；delta-spec 精确锚定 `gateway/agent-capabilities.md`、`im/agents-nodes.md`（双 Requirement）、`im/desktop-client.md` 与 `im/personal-agent.md` 并保留既有 Scenario；`docs_check.py` 本地链接与 `parse_platform_parity_matrix` 校验全部 0 问题；`creation/iOS` 与 `settings/iOS` 的 `retained` 门禁已投影至五端矩阵、编组 1、Runbook 与 M1。
- **前端原型复查**：未变主体场景保留 Round 1 Playwright 实测与截图核查证据（`retained_from: Round 1`）；本轮另经 Playwright 独立实操验证 `prototype.html` 新增的 `[data-outcome="timeout"]` 分支，确认点击「测试并连接」后 0 console/page error，正确置顶展示 `连接探测超时（>30s）` 诊断条并露出「暂不验证，先保存配置」次级按钮。
- **审查安排与录屏**：编组 1（`change-code-review` + `agent-context-review`）与编组 2（`product-journey-review` + `frontend-experience-review`）覆盖全部风险面且共用隔离现场无重复拆组；关键旅程录屏已落实为 Web 隔离栈（`1280×800`）1 段连续录屏并归档至 `~/.cache/nano-evidence/journeys/feat-1177/`。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted` | `design.md` v2 §关键决策 1/3、§接口与数据流 1/4 明确 `observe()` 按 `config_fingerprint` 保留 `available_modes`/`default_mode`、`refresh()` 三分支持久化、4 处手工映射透传 `skip_probe`/`draft_probe_*`，以及节点硬不变量（`skip_probe && enable===true` 422 拒绝、省略 `enable` 强制 `false`、跳过 `refresh()` 改走 `recordDraftProbe()` 写脱敏非就绪态） | `closed` |
| `R1-C2` | `accepted` | `design.md` v2 §接口与数据流 4 补全 PA Context 边界（≤32 模式、≤240 字符描述上限），`personal-node-management.ts` 显式 422 拒绝 `skip_probe`/`draft_probe_*`，纳入 `packages/personal-assistant/assets/personal-skills/nano-node-management/SKILL.md` 同步，并在编组 1 纳入 `agent-context-review` 与真实渲染 JSON 核验 | `closed` |
| `R1-W1` | `accepted` | `design.md` v2 §涉及范围补列 `scripts/generate-desktop-http.ts` 与 `apps/desktop/src/generated_desktop_local.rs`；§接口与数据流 2 对齐 40s 桥接 / ≥48s Rust 超时且 `live === true` 禁静默回退写盘；§接口与数据流 4 明确 `probeAcpWorkerDraft` 私有 `PATH` 掩码 | `closed` |
| `R1-W2` | `accepted` | `design.md` v2 §关键决策 5 明确 `CustomAcpWorkerModalProps`（`onProbe` 含 `AbortSignal`、`onSubmit` 返回 `Promise<WorkerRuntimeCatalogItem>`，由弹窗按 `available === true \|\| skip_probe === true` 决定关闭或留窗更新）并约束初始化 `useEffect` 仅监听 `open` 跃迁或 `runtime` ID 切换 | `closed` |
| `R1-W3` | `accepted` | `design.md` v2 §本次审查安排与 M1 已改为录制 1 段 Web 隔离栈（`1280×800`）连续关键旅程录屏并归档至 `~/.cache/nano-evidence/journeys/feat-1177/` | `closed` |
| `R1-W4` | `accepted` | `design.md` v2 §Runbook for Reviewer 已修正为 `--auth-error`，并纳入扩展 `packages/dsh-integration/tests/fixtures/fake-acp-v1-worker.mjs`（`--modes-json`）及 M1 范围 | `closed` |
| `R1-W5` | `accepted` | `design.md` v2 §契约层增量精确锚定 4 份 canonical spec 的具体 Requirement 与既有 Scenario 保留条款；§五端对齐矩阵、编组 1、Runbook 与 M1 补齐 `creation/iOS`（`AssistantCreationRecoveryTests.swift`）与 `settings/iOS`（`AgentContractsTests.swift`）`retained` 门禁 | `closed` |
| `R1-R1` | `accepted` | Playwright 实测 `prototype.html` `[data-outcome="timeout"]` 正常渲染超时提示与暂存按钮（0 报错）；`design.md` §原型走查已补充 `10-real-nodes-drawer.png`–`13-real-mobile-drawer.png` 截图索引 | `closed` |
| `R1-R2` | `accepted` | `design.md` v2 §接口与数据流 2 与 §关键决策 5 已明确未知/已删 `runtime_id` 按无既有密文平滑探测（不报 404）以及前端探活 `AbortController` + 代次守卫 | `closed` |

### Issues

无。

### Recommendations

- **`R2-R1`**：在 `packages/dsh-integration/src/local-workers/manager.ts` 与 `packages/cli-runtime/src/runtime/cli-workers.ts` 实施配置指纹比对时，建议仅在目标自定义 ACP 引擎仍存在且配置发生修改（`nextLaunch !== undefined && nextSig !== live.acpSignature`）时执行空闲关闭 / 忙标 `configDirty`；若该引擎是被**删除**（`nextLaunch === undefined`），则保持既有运行中 Worker 不被提前失效，与 `docs/specs/gateway/agent-capabilities.md`「删除自定义 ACP 引擎不强杀正在运行的既有 Worker，继续按原会话完成汇报、接收补充或停止」保持严格一致。
