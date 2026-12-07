# Design Review Report — refactor-881-skill-denylist-only

## Round 1

### Metadata

- **reviewer_identity**: Gate 2 Independent Design Reviewer (Antigravity subagent `05ac928d-272e-4679-b0fa-8286ea19129e`)
- **reviewer_target**: `docs/changes/refactor-881-skill-denylist-only/`（`motivation.md`、`design.md`、`specs/gateway/agent-capabilities.md`、`specs/im/agents-nodes.md`、`deployment-prompt.md`、`M1/.gitkeep`）@ `HEAD a4bc316af`（`develop`，已包含 `origin/develop` `037ac8ede` 即 PR #656 `feat-880`）
- **review_mode**: `full`
- **mode_reason**: Round 1 首次 Gate 2 独立设计审查，须全量覆盖现状代码、关键决定、首文档/用户约束、canonical specs 与 delta-specs、一次性部署提示词、五端对齐矩阵、Milestone 规划、架构与复用判断，以及 `agent-context-review` 设计模式核对。
- **started_at**: `2026-12-07T09:40:06+09:00`
- **completed_at**: `2026-12-07T09:45:32+09:00`
- **duration**: `5m 26s`

### Verdict

**Issues Found** — `4 CRITICAL / 3 WARNING`

---

### Coverage 与证据

1. **首文档与用户约束对齐**：
   - 核实 `docs/changes/refactor-881-skill-denylist-only/` 目录清单，发现首文档 `motivation.md` **不存在**（尽管 `design.md:3,46` 引用了它）。此为阻断项（见 `R1-C1`）。
2. **现状分析与生产装配入口核实**：
   - 独立执行全仓 `rg` 并直读核心装配入口：`packages/product-contracts/src/{configuration,capabilities,im-settings-http,im-http-routes,im-control-catalog,configuration-rpc,im-gateway-results,node-rpc,index,runtime-control-rpc}.ts`、`apps/im-server/src/{control,control-routes,configuration-input,agent-settings,agent-creation,personal-agent-creation,personal-agent,agent-deletion,conversation-actions,gateway,schema.sql,db,json-response}.ts`、`apps/node/src/{configuration,main,capabilities,capability-requests}.ts`、`packages/personal-assistant/src/{knowledge,builtin-skills,configuration}.ts`、`packages/dsh-integration/src/{capabilities,capability-state,agent-config,evaluation,local-workers/cli-skills}.ts`、`packages/dsh-integration/src/evaluation/{dolphinbench,halo}.ts`、`apps/desktop/src/host_server.rs`、`src/IM/frontend/src/features/{settings/agents/*,chat/components/slash-candidates.ts}`、`src/IM/ios/NanoIM/{Features/Agents/*,Client/GeneratedContracts.swift,Resources/NativeHTTPValidation.js}` 与 `scripts/generate-client-contracts.ts`。
   - 发现 `design.md` 存在基于 `feat-880` 合入前的过时行号与假设，且遗漏多处必然编译失败或触发 CI 契约门禁的落点（见 `R1-C2`、`R1-C4`）。
3. **关键决定与防静默反转红线**：
   - 核对决策 1–4。决策 2（创建/预览入口统一为 `skills: []` + `'explicit_denylist'`）、决策 3（下线 `migrateSkills` 及全栈多模式分支）、决策 4（一次性离线迁移归口 `deployment-prompt.md`）方向成立。
   - **阻断缺陷**：决策 1 将“省略或 `null` 的 `skills_selection_mode` 统一归一化为 `'explicit_denylist'`”并仅对 `'explicit_allowlist' | 'default_discovery'` 抛错，在持久化读取（`config.yaml` / `agent_profiles`）与旧客户端写入（`skills` 非空但缺省 `skills_selection_mode`）上会触发**静默黑白名单反转**（见 `R1-C3`）。
4. **Delta-specs 与 Canonical Specs 核对**：
   - 直读 `docs/specs/gateway/agent-capabilities.md`（已对齐 `feat-880`）与 `docs/specs/im/agents-nodes.md`（已对齐 `feat-880`）。
   - `specs/gateway/agent-capabilities.md` 回退了 `feat-880` 已合入的 `~/.nanoassistant/builtin-skills/{root,shared,personal}` 独立托管契约并删除了 `Scenario: 7 个管家类内置 Skill 自动对所有 Worker 隐藏且独立目录可执行脚本` 以及 `skill-creator` 的第二条 `AND` 约束（见 `R1-C2`）。
   - `specs/im/agents-nodes.md` 未同步处理同文件 L205 的旧白名单措辞（“不含产品说明书的显式 skills 列表”）与 `node.register` 缺失 mode 时的防反转边界（见 `R1-W2`）。
5. **一次性部署提示词（`deployment-prompt.md`）核对**：
   - 按 `docs/changes/README.md#一次性部署提示词` 与 `.agents/skills/prod-fleet-deploy/SKILL.md` 核对：已明确区分隔离验证与生产只读核对、不要求生产写入测试、不单独授权生产操作、具备停服→备份→单事务改库→原子改 YAML→启服顺序。
   - 发现 4 项可操作性缺口：旧 `agent_settings_snapshots` 跳过判据缺可执行 SQL 且清理范围偏窄、未区分 `is_stale=1`/墓碑行与 `feat-880` 后候选目录过滤规则、未检查节点本地 `operations.db` pending receipt、备份目录路径未明确落在代码仓外（见 `R1-W1`）。
6. **原型边界与五端对齐矩阵核对**：
   - **原型边界**：本重构不新增/改动任何视觉布局或新交互控件，沿用既有黑名单勾选 UI，无待对齐的视觉/交互设计决定，不要求 `prototype.html`，无遗漏也无多余原型。
   - **五端对齐矩阵**：已按 `scripts/check_platform_parity.py` 要求列出全部 5 行，但因 `apps/desktop/src/host_server.rs:2311,3153` 实际持有 `skills/migrate` 代理超时分支与单测，将 Desktop 标记为无独立逻辑的 `shared` 与现状不符（归入 `R1-C4`）。
7. **架构、职责与复用判断**：
   - 沿用 `skills` + `skills_selection_mode: 'explicit_denylist'` 字段名并在 `packages/product-contracts` 集中收窄契约、原位化简 `capabilities.ts`、保留 `candidateFingerprint` 兼容性的方向合理，避免无谓的 SQLite 表重建与破坏性字段重命名。
   - 职责边界上：防御性校验应明确拆分为“持久化读取边界严格要求 `'explicit_denylist'`（缺省即报未迁移）”与“外部写入/预览边界拒绝旧模式且禁止非空 `skills` 省略 mode”，不可把两类边界混在同一条宽容归一化规则里；同时 3 处评测 harness（`evaluation.ts`、`dolphinbench.ts`、`halo.ts`）应复用同一个纯函数 helper 构造补集黑名单，避免三处重复目录扫描（见 `R1-R1`）。
8. **Agent Context Review（设计模式）核对**：
   - **范围与版本**：静态设计与现行源码 `a4bc316af`（尚无实现，只作设计判断，不伪造运行结论）。
   - **受影响 Consumers**：
     1. 主 PA（消费 `agent_creation(action="options")` 返回体 + `nano-agent-creation` Skill，随后调用 `agent_creation(action="create")`）；
     2. 加载 `nanoassistant-docs` 回答产品配置问题的主 Agent；
     3. 消费 `buildCliSkillContext` 指令后缀的外部 CLI Worker（`packages/dsh-integration/src/local-workers/cli-skills.ts:135-142`）。
   - **关键发现（CONFIRMED，设计期静态源码直读）**：
     - `apps/im-server/src/personal-agent-creation.ts:21` 仍向模型返回 `features: 'Boolean settings by capabilities.features[].key. Include required Features, tools and Skills together.'`；当 `skills` 改为黑名单语义后，该文案会直接引导模型把 Feature 必需 Skill 填入 `configuration.skills`（反而将其禁用导致 `422 invalid_capability_dependencies`），且返回体仍携带 `capabilities.skills[].default_on` 易与“全部发现 Skill 默认启用”冲突（见 `R1-W3`）。
     - `packages/personal-assistant/assets/skills/nano-agent-creation/SKILL.md` 全文核实无 allowlist 残留；`packages/personal-assistant/assets/skills/nanoassistant-docs/references/skills-tools-memory.md:12` 的改写方向合理（需保留末尾 `nanoassistant-docs` 关闭说明）；`cli-skills.ts` 移除 `explicit_allowlist` 后外部 CLI 的 `Disabled Skills (...)` 上下文保持纯净一致。
   - **实现后需交回观察的输入与行动**：须在隔离环境中读取主 PA 调用 `agent_creation(action="options")` 的真实 tool output 以及随后构造 `action="create"` 的模型调用参数（至少覆盖默认创建与“自定义禁用某 Skill + 保持默认 Feature 开启”两个场景），验证模型未受 `features` 描述或 `default_on` 误导（见 `R1-W3`）。
9. **Milestone 与审查安排核对**：
   - 单 Milestone（M1）原子收口合理；G1/G2 审查编组已合理合并 `change-code-review` + `agent-context-review` 与 `product-journey-review`，但需在修复上述 C1–C4、W1–W3 后补全 M1 范围（`apps/desktop`、生成脚本、`dolphinbench.ts`/`halo.ts`、`capabilities.json`）及 Agent Context 真实输入观察点。

---

### 历史问题闭环

Round 1 首次审查，无历史遗留问题（N/A）。

---

### Issues

#### `R1-C1` [CRITICAL] 首文档 `motivation.md` 缺失，无法核验需求边界且违反 Full unit 门禁

- **具体位置**：`docs/changes/refactor-881-skill-denylist-only/motivation.md`（被 `design.md:3,46` 引用）
- **证据**：目录 `docs/changes/refactor-881-skill-denylist-only/` 下仅有 `design.md`、`deployment-prompt.md`、`specs/` 与 `M1/.gitkeep`，不存在 `motivation.md`。按 `docs/development/change-workflow.md:20` 与 `change-design-reviewer` 要求，Full unit 必须具备已定稿首文档作为 Gate 2 需求对齐依据及 CI 归档闭环必需产物。
- **未修后果**：Gate 2 无法独立核对设计是否完整兑现需求及范围/非目标约束；后续实施和 PR `Change unit is archived` 门禁将直接阻断。
- **修订要求**：补回或确认已定稿的 `docs/changes/refactor-881-skill-denylist-only/motivation.md` 并纳入复审核对。

#### `R1-C2` [CRITICAL] `specs/gateway/agent-capabilities.md` delta-spec 基于 `feat-880` 之前基线，回退已合入 canonical 契约并丢弃仍适用 Scenario

- **具体位置**：
  - `docs/changes/refactor-881-skill-denylist-only/specs/gateway/agent-capabilities.md:7-10, 54-71, 106-111`
  - `design.md:37, 61, 194-195`
- **证据**：
  - `origin/develop`（`037ac8ede`）已合入 PR #656 (`feat-880-agent-home-and-worker-parity`)，当前 canonical `docs/specs/gateway/agent-capabilities.md` 已标明 `> 对齐: feat-880`。
  - Canonical `docs/specs/gateway/agent-capabilities.md:290-383` 的 `Requirement: PA 内置 skill 启动自举` 已定义独立托管目录 `~/.nanoassistant/builtin-skills/`（分 `root/` 7 项、`shared/`、`personal/`）、禁止写入 `~/.nanoassistant/skills/` 或 `~/.agents/skills/`，并包含 `#### Scenario: 7 个管家类内置 Skill 自动对所有 Worker 隐藏且独立目录可执行脚本`（L378-383）。本 unit 的 delta-spec L9 将正文回退为旧版“刷新随包内置名称的目录”并完整删掉了上述 Scenario。
  - Canonical `docs/specs/gateway/agent-capabilities.md:1071-1076` 的 `Requirement: skill-creator 内置默认可用，无需用户选择` 包含 L1076（`- **AND** 其他 Skill 选择和底层工具权限保留；禁用真实操作工具时如实说明限制，Dreaming 不获得创建能力。`），但 delta-spec L106-111 将其遗漏删除。
  - `design.md:37,61,194-195` 仍把 `feat-880` 描述为“若 `feat-880` 先合入 / 尚未合入”，与仓库当前 `HEAD` 事实不符，且多处现状行号因 `feat-880` 合入已偏移。
- **未修后果**：M1 归并 delta-spec 时将直接破坏已合入的 `feat-880` 规范，并丢失 `skill-creator` 的权限与 Dreaming 边界约束。
- **修订要求**：以当前 `HEAD` 的 `docs/specs/gateway/agent-capabilities.md` 重建 delta-spec，完整保留 `feat-880` 的 `~/.nanoassistant/builtin-skills/{root,shared,personal}` 正文条款与 `7 个管家类内置 Skill...` Scenario，补回 `skill-creator` 的 L1076 `AND` 约束，并同步更新 `design.md` 中对 `feat-880` 与 `cli-skills.ts`（已是现网文件）的表述及漂移行号。

#### `R1-C3` [CRITICAL] 决策 1 对缺省/`null` `skills_selection_mode` 的宽容归一化会在持久化读取与旧调用方路径触发静默黑白名单反转

- **具体位置**：`design.md:88-95`（涉及 `packages/product-contracts/src/configuration.ts:16-20`、`apps/node/src/configuration.ts:55,101,132`、`apps/im-server/src/control.ts:34-35,86-90,136-158`、`apps/im-server/src/agent-settings.ts:56-59`、`apps/im-server/src/gateway.ts:492,501`、`apps/im-server/src/configuration-input.ts:69`、`apps/im-server/src/control-routes.ts:65`）
- **证据**：
  - `deployment-prompt.md:11,13,30` 明确指出存量 `agent_profiles` 与 `config.yaml` 中存在 **`skills_selection_mode IS NULL`（或 YAML 缺省）且 `skills` 非空** 的旧白名单记录（现行代码在 `canonicalAgentConfiguration:20`、`control.ts:34-35`、`agent-settings.ts:58` 均将其推断为 `explicit_allowlist`）。
  - 然而 `design.md:91` 要求“省略或传 `null` 时：统一归一化为 `'explicit_denylist'`”，同时 `design.md:95` 仅对读到 `'explicit_allowlist'` 或 `'default_discovery'` 抛错，未对持久化读取到 `skills_selection_mode == null / undefined` 报错。
  - 实查生产入口：`NodeConfiguration.read()` / `current()` / `runtime()` 与 `gateway.ts:501` 直接调用 `canonicalAgentConfiguration()`；`profileResponse()` 与 `configurationDisplay()` 直接读 `agent_profiles.skills_selection_mode`。若漏迁一条 `{ agent_id: 'bot', skills: ['nano-memory'] }`（缺省 `skills_selection_mode`），按现方案不会报错，而是静默将其按 `'explicit_denylist'` 解释，把“只允许 `nano-memory`”反转为“除 `nano-memory` 外全部放开”。
  - 同理，外部 HTTP 写入（`POST /agents`、`PATCH /config`、`POST /prompt-preview`）或旧节点 `node.register` 若省略 `skills_selection_mode` 却携带非空 `skills`，静默归一化为 `'explicit_denylist'` 同样会产生静默反转。
- **未修后果**：直接突破 `design.md:50,98` 的防静默反转安全红线，一旦存在漏迁记录或旧版本客户端/节点请求，将静默放开本应受限的 Skills 并禁用原本唯一允许的 Skills。
- **修订要求**：明确区分并收紧两类边界规则：
  1. **持久化读取与节点注册种子边界**（`NodeConfiguration.read/current/runtime`、`agent_profiles` 读取、`gateway.ts` `node.register`）：严格要求 `skills_selection_mode === 'explicit_denylist'`（或当 `skills` 为空且业务允许时明确约定，但鉴于一次性迁移已将全部表行与 YAML 显式写入 `'explicit_denylist'`，持久化层遇到 `NULL`/缺省直接 fail-fast 报错最安全）。
  2. **API / RPC / 预览输入边界**（`parseConfigurationInput`、`previewInput`、`canonicalAgentConfiguration`）：拒绝 `'explicit_allowlist'` 与 `'default_discovery'`；**当 `skills` 非空时，省略或传 `null` 的 `skills_selection_mode` 同样返回 422 / 抛错**，仅在 `skills` 未传或为空数组 `[]` 时允许省略 `skills_selection_mode` 并归一化为 `'explicit_denylist'`。

#### `R1-C4` [CRITICAL] 方案遗漏多处必然受影响的生产代码、评测入口、Desktop 代理路由与跨端契约生成产物

- **具体位置**：`design.md:9-42, 110-118, 167-176, 222-224`
- **证据**（全部经源码直读核实）：
  1. **遗漏 2 处评测 harness 的 `explicit_allowlist`**：除 `packages/dsh-integration/src/evaluation.ts:208` 外，`packages/dsh-integration/src/evaluation/dolphinbench.ts:429`（`skillSelection: { mode: 'explicit_allowlist', names: ['nano-memory'] }`）与 `packages/dsh-integration/src/evaluation/halo.ts:309`（`skillSelection: { mode: 'explicit_allowlist', names: [...HALO_ALLOWED_SKILLS] }`）同样依赖三值枚举，收窄 `AgentConfiguration.skillSelection` 后会直接编译失败。
  2. **遗漏路由表、客户端契约生成产物与 Desktop 宿主代码**：
     - `packages/product-contracts/src/im-http-routes.ts:63` 声明了 `'/im/v1/agents/:agent_id/skills/migrate': route({ POST: 'json' })`，方案未列入。
     - 修改 `packages/product-contracts` 后必须运行 `pnpm exec tsx scripts/generate-client-contracts.ts` 同步更新 `src/IM/ios/NanoIM/Client/GeneratedContracts.swift`（L292 含 `skills/migrate`）与 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`（含旧路由及三值模式校验），否则 CI `--check` 失败。
     - `apps/desktop/src/host_server.rs:2311` 含有生产代码分支 `("POST", ["agents", _, "skills", "migrate"]) => 5` 及 L3153 单测；`design.md:41,172-173` 宣称 Desktop“无独立逻辑 / `shared`”与事实不符，且按 M1 退出标准 `rg` 零残留必须清理该文件并跑 Rust 测试（同时在五端对齐矩阵中同步反映 Desktop `native-sync` 与 `cargo test`）。
  3. **遗漏多处客户端/服务端消费点与共享测试向量**：
     - `packages/product-contracts/tests/fixtures/capabilities.json`（TS 与 iOS `CapabilitySelectionTests.swift` 共用的跨端契约夹具）大量用例使用 `"explicit_allowlist"` / `"default_discovery"`，需明确同步重写。
     - `src/IM/ios/NanoIM/Features/Agents/AgentConfigView.swift:785-786`（冲突核对面板硬编码 `?? "default_discovery"`）、`AgentModels.swift:235`（`previewPayload`）、`CapabilitySelection.swift:58,109`（`skillSelected`、`changeCapabilities`）均含旧模式分支但未列入。
     - `apps/im-server/src/control-routes.ts:59-67,269-295,597-611`（`nodePreview` / `agentPreview`）不经过 `parseConfigurationInput`，而 `jsonRouteOptions`（`json-response.ts:27-37`）仅校验响应体，因此 `previewInput()` 须显式校验 `skills_selection_mode`（拒绝旧模式与非空 `skill_ids` 缺省 mode 返回 422）。
     - `apps/im-server/src/control.ts:451`（`commit` 落库仍写 `c.skills_selection_mode ?? null`）与 `apps/im-server/src/agent-creation.ts:249-253,318`（`create_default_skills` 历史重试分支）需同步收口为 `'explicit_denylist'`。
- **未修后果**：实施阶段出现编译错误、CI `generate-client-contracts --check` 与 `check_platform_parity.py` 失败、Desktop 残留死路由、`prompt-preview` 边界漏校验及 iOS 冲突页残留 `"default_discovery"`。
- **修订要求**：将上述所有落点、跨端代码生成命令、`capabilities.json` 夹具、Desktop `host_server.rs` 清理与五端矩阵修正完整补入 `design.md` 与 M1 范围/退出标准。

---

#### `R1-W1` [WARNING] `deployment-prompt.md` 存在跳过判据不可执行、离线/墓碑行候选集口径缺口与节点 `operations.db` 漏检

- **具体位置**：`docs/changes/refactor-881-skill-denylist-only/deployment-prompt.md:11-48`、`design.md:56,120-127`
- **证据**：
  1. **跳过判据与快照清理不闭合**：`deployment-prompt.md:28` 把“无残余旧模式快照”列为跳过判据，但 L25-28 未给出检查 `agent_settings_snapshots` 的只读 SQL；且 L44 仅清理“被迁移 `agent_id`”的快照，未覆盖“先前已被旧版在线迁移为 `explicit_denylist`，但快照仍滞留旧 `skills_selection_mode`”的行。更进一步，核对 `apps/im-server/src/agent-settings.ts:126-132` 可知，若 `snapshot.profile_version === profile.profile_version`，`readSettingsSnapshot` 会原样吐出旧 `data_json`，在收窄 `im-control-catalog.ts:65` 后会引发 `GET /settings` 离线 500 响应校验失败。
  2. **墓碑行/离线行与 `feat-880` 候选集口径不明确**：`agent-deletion.ts:101` 曾把已删 Agent 写成 `skills_json='[]', skills_selection_mode=NULL`，`deployment-prompt.md:30-33` 未说明已删墓碑行与 `is_stale=1` 离线行如何处理（前者直接置 `'explicit_denylist'` + `'[]'`，无需查节点能力）；同时当存在 `explicit_allowlist` 需离线扫描节点目录求补集时，未写明 `feat-880` 后的完整目录优先级（`<workspace>/.agents|claude|codex/skills`、`~/.agents|claude|codex/skills`、`~/.nanoassistant/builtin-skills/{root,shared,personal}`）以及 `work_mode=single_thread`（排除 `nano-proactive-care`/`nano-event-source-development`）和普通 Agent（排除 `personal/tripai-skill`）过滤口径。
  3. **漏检节点本地 `operations.db`**：`deployment-prompt.md:29` 只检查 IM 侧 `agent_config_operations`，未检查各节点本地 `operations.db`（`packages/personal-assistant/src/configuration.ts:24,27,91-95`）是否存在 `status='pending'` 的历史 receipt；若存在旧模式 pending receipt，启服 `operations.recover()` 将重放旧模式导致失败。
  4. **备份路径规范**：L37 示例 `deploy-backups/refactor-881-<timestamp>/` 未明确要求位于代码仓外的受保护部署备份目录（需符合 `prod-fleet-deploy` 备份轮转及 `AGENTS.md` 不污染代码仓红线）。
- **未修后果**：部署 Agent 执行跳过判据或补集计算时缺乏确定口径，可能遗漏旧快照导致离线 500、算错 `single_thread`/普通 Agent 禁用名单、或被节点残留 pending receipt 阻塞启服。
- **修订要求**：在 `deployment-prompt.md` 补全 `agent_settings_snapshots` 只读检查 SQL 与全量旧快照清理、明确墓碑/`is_stale` 与 `feat-880` 候选集扫描过滤规则、补充节点 `operations.db` pending 检查及仓外备份目录要求；同时建议在 `apps/im-server/src/agent-settings.ts:127` 像 `currentUsage(data)` 一样对旧模式 `configuration` 快照安全降级为 `unavailable`。

#### `R1-W2` [WARNING] `specs/im/agents-nodes.md` delta-spec 遗漏同文件旧白名单条款，且 `node.register` 旧帧边界未同步

- **具体位置**：
  - `docs/changes/refactor-881-skill-denylist-only/specs/im/agents-nodes.md:7-28`
  - Canonical `docs/specs/im/agents-nodes.md:194-213, 380-404`
- **证据**：
  1. Canonical `docs/specs/im/agents-nodes.md:203-207`（`Requirement: PA 产品说明书 skill 可默认启用和关闭`）仍保留 `GIVEN 某 Agent 已保存不含产品说明书的显式 skills 列表`（旧白名单表述；在黑名单模型中“不含”代表启用而非关闭），与本次收口矛盾，未纳入 delta-spec 修订。
  2. Canonical `docs/specs/im/agents-nodes.md:380-404`（`Requirement: node.register 首见 agent 时以上报种子值落库`）约定了 `agent_skills` 落库，但未同步说明当未升级旧节点在 `node.register` 省略 `agent_skills_selection_modes` 且上报非空 `agent_skills` 时，IM 应如何遵守防反转红线（拒绝或显式报错，不能静默按黑名单落库）。
  3. Delta-spec `specs/im/agents-nodes.md:28` 将外部提交旧模式的响应统一写死为 `（422）`，若覆盖 `node.register` 等非 HTTP RPC 入口会过于具体；应清晰区分 HTTP 配置/预览入口返回 `422` 与 RPC/读库边界返回明确校验错误。
- **未修后果**：归并后同一 canonical spec 内将出现自相矛盾的“不含=关闭”条款，且 `node.register` 边界缺少契约约束。
- **修订要求**：在 `specs/im/agents-nodes.md` 补充对 `PA 产品说明书 skill 可默认启用和关闭`（L203-207）与 `node.register 首见 agent...` 的对应 MODIFIED 增量，并收窄 HTTP 422 与非 HTTP 校验错误的表述边界。

#### `R1-W3` [WARNING] Agent Context Review（设计模式）：`agent_creation(action="options")` 中 `features` 字段说明与黑名单语义直接冲突，且缺少实现后真实模型输入观察安排

- **具体位置**：`design.md:152-166, 179-183`；对应生产代码 `apps/im-server/src/personal-agent-creation.ts:19-21, 53-63`、`apps/node/src/capabilities.ts:94`
- **证据**（独立 `agent-context-review` 设计模式审查，证据状态：`CONFIRMED`）：
  1. **Surface**：主 PA 调用 `agent_creation(action="options")` 拿到的 `configuration_fields` 与 `capabilities.skills` JSON 工具返回。
  2. **失败条件/机制**：`design.md:158-160` 仅计划修改 `configuration_fields.skills` 与 `configuration_fields.skills_selection_mode`，但未修改紧邻的 `personal-agent-creation.ts:21`：
     ```ts
     features: 'Boolean settings by capabilities.features[].key. Include required Features, tools and Skills together.'
     ```
     站在当轮 LLM 视角，看到 `skills` 是 denylist、紧接着 `features` 又指示“把必需的 Features、tools 和 **Skills** 一并包含进来”，模型在定制 Feature 或显式构造 `configuration` 时极易把 `nano-interactive-ui` / `nano-plugin-development` 写进 `configuration.skills`——在黑名单模式下这恰好**禁用**了必需 Skill，直接触发 `422 invalid_capability_dependencies` 失败。
  3. **次生歧义**：`options` 返回的 `capabilities.skills[]` 每项仍带 `default_on: boolean`（且 `apps/node/src/capabilities.ts:94` 对 `workspace`/`compat` Skill 会给出 `default_on: false`），但黑名单模型下 `skills: []` 使全部已发现 Skill 默认启用，与 `default_on: false` 语义冲突；若暂保留 `default_on` 字段兼容前端，应在 `configuration_fields.skills` 明确说明“不要按 `capabilities.skills[].default_on` 构造启用列表，仅列入需要禁用的 Skill 名称”。
  4. **字段说明需与 `R1-C3` 一致**：`configuration_fields.skills_selection_mode` 不应写“omitted defaults to 'explicit_denylist'”误导模型在传入非空 `skills` 时省略 mode，而应直接引导始终保持 `'explicit_denylist'`。
  5. **缺少实现后模型输入观察点**：`design.md:165,181` 仅靠单测断言，未按 `agent-context-review` 设计模式要求明确实现后需在真实/隔离运行中读取主 PA 调用 `agent_creation(action="options")` 的实际工具结果与下一轮 `action="create"` 请求参数（验证默认创建与定制禁用 Skill 场景下模型理解与参数构造无反转）。
- **未修后果**：主 PA 在聊天中为复杂需求定制 Feature/Skill 创建 Agent 时，可能因自相矛盾的字段提示把必需 Skill 误填进禁用名单而反复创建失败，或误禁用户期望启用的 `workspace` Skill。
- **修订要求**：在 `design.md` 的 Agent Context 章节与 M1 改动中同步更新 `personal-agent-creation.ts:21` 的 `features` 字段说明与 `skills`/`skills_selection_mode` 说明，并在审查安排 G1/G2 中补明实现后需实读的 `agent_creation` 工具返回与下一轮模型调用输入观察点。

---

### Recommendations

- **`R1-R1`**：在 `packages/dsh-integration/src/evaluation/product-host.ts` 提取一个共享纯函数（例如 `denylistExceptBuiltinSkills(builtinSkillsRoot, allowedNames)`，仅扫描含 `SKILL.md` 的子目录），供 `evaluation.ts:208`、`evaluation/dolphinbench.ts:429` 与 `evaluation/halo.ts:309` 三处复用，避免三份重复的目录扫描与过滤逻辑。
- **`R1-R2`**：在 `design.md` 的 M1 退出标准中明确 `rg "explicit_allowlist|default_discovery|migrateSkills|skills/migrate"` 零残留核验的精确目录范围（`packages/`、`apps/`、`src/` 及 `packages/personal-assistant/assets/skills/`），注明不误报历史一次性脚本 `scripts/migrate_role_memory.py` 与冻结评测 recipe `evals/spec_design_alignment/`。
- **`R1-R3`**：在 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/skills-tools-memory.md:12` 更新文案时，明确保留后半句“当前产品手册名为 `nanoassistant-docs`，关闭后 Agent 不再调用本手册”，避免改动时误删该产品事实。


### Author Resolutions (Round 1)

- **`R1-C1` (`accepted`)**：因并发会话合入 PR #656 后对本地 `develop` 执行 `reset` + `cherry-pick`，原提交 `602adc4fa` 的 `motivation.md` 被临时丢弃。已从 Git 对象 `602adc4fa` 完整恢复 `docs/changes/refactor-881-skill-denylist-only/motivation.md`（保留原始用户原话与澄清记录）。
- **`R1-C2` (`accepted`)**：已基于当前已含 `feat-880` 的 `HEAD`（`a4bc316af`）重建 `specs/gateway/agent-capabilities.md`，完整保留 `PA 内置 skill 启动自举` 中 `~/.nanoassistant/builtin-skills/{root,shared,personal}` 独立托管条款与 `Scenario: 7 个管家类内置 Skill 自动对所有 Worker 隐藏且独立目录可执行脚本`，补回 `skill-creator` 的 L1076 `AND` 约束，并更新 `design.md` 中对 `feat-880` 与 `cli-skills.ts` 的现状与行号描述。
- **`R1-C3` (`accepted`)**：已收紧 `design.md` 决策 1 及对应 delta-spec 为两层 fail-fast 边界——① 持久化读取（`NodeConfiguration.read/current/runtime`、`agent_profiles` 读路径）严格要求 `skills_selection_mode === 'explicit_denylist'`，遇到旧模式或 `NULL`/缺省直接报错；`gateway.ts` `node.register` 拒绝旧模式及省略 mode 却携带非空 `agent_skills` 的注册种子；② 外部 API / RPC / 预览输入边界（`parseConfigurationInput`、`previewInput`、`canonicalAgentConfiguration`）拒绝旧模式且禁止非空 `skills`/`skill_ids` 省略或传 `null` mode，仅在 `skills` 未传或为空数组 `[]` 时归一化为 `'explicit_denylist'`。
- **`R1-C4` (`accepted`)**：已将遗漏落点全部补入 `design.md`（现状分析、决策 2/3、五端对齐矩阵、审查安排、Runbook 与 M1 范围/退出标准）：① `evaluation/dolphinbench.ts:429` 与 `evaluation/halo.ts:309`（统一复用 `evaluation/product-host.ts` 共享函数）；② `packages/product-contracts/src/im-http-routes.ts:63` 与 `pnpm exec tsx scripts/generate-client-contracts.ts`（同步更新 `GeneratedContracts.swift` 与 `NativeHTTPValidation.js`）；③ `apps/desktop/src/host_server.rs:2311, 3153`（五端矩阵 Desktop macOS / Windows 改为 `native-sync` 并纳入 `cargo test`）；④ `packages/product-contracts/tests/fixtures/capabilities.json`、iOS `AgentConfigView.swift:785-786`/`AgentModels.swift:235`/`CapabilitySelection.swift:58,109`、`control-routes.ts` `previewInput()` 校验、`control.ts:451` 与 `agent-creation.ts:249-253,318`。
- **`R1-W1` (`accepted`)**：已更新 `deployment-prompt.md` 与 `design.md`：① 补全 `agent_settings_snapshots` 跳过判据只读 SQL 并扩大清理范围至全部非 `'explicit_denylist'` 配置快照，同时在 `agent-settings.ts:127` 增加离线旧快照安全降级为 `unavailable` 避免 500；② 明确已删墓碑行、`is_stale=1` 离线行处理及 `feat-880` 后完整候选目录扫描与角色/模式过滤口径；③ 补充各节点本地 `operations.db` pending receipt 必检项；④ 明确备份目录须位于代码仓外受保护目录。
- **`R1-W2` (`accepted`)**：已在 `specs/im/agents-nodes.md` 补充 `PA 产品说明书 skill 可默认启用和关闭`（修正 L205 旧白名单措辞）与 `node.register 首见 agent...`（增加防反转种子边界）两项 MODIFIED Requirements，并在 `配置 API 表达 Skill 禁用名单与旧选择模式` 中明确区分 HTTP `422` 与非 HTTP RPC/存储校验错误。
- **`R1-W3` (`accepted`)**：已在 `design.md` Agent Context 章节与 M1 中同步纳入 `apps/im-server/src/personal-agent-creation.ts:19-21` 的 `fields.features`、`fields.skills`（明示不按 `capabilities.skills[].default_on` 构造）与 `fields.skills_selection_mode`（`Always "explicit_denylist".`）文案修正，并在 G1/G2 审查安排与 M1 退出标准中补明实现后实读 `agent_creation(action="options")` 真实工具输出与下一轮 `action="create"` 参数的观察点。
- **`R1-R1` / `R1-R2` / `R1-R3` (`accepted`)**：均已采纳——在 `design.md` 明确提取 `evaluation/product-host.ts` 共享函数 `denylistExceptBuiltinSkills`、限定 M1 `rg` 零残留扫描范围（排除 `scripts/migrate_role_memory.py` 与 `evals/spec_design_alignment/`），以及在 `nanoassistant-docs` 更新时明确保留后半句关闭说明。


---

## Round 2

### Metadata

- **reviewer_identity**: Gate 2 Independent Design Reviewer (Antigravity subagent `05ac928d-272e-4679-b0fa-8286ea19129e`)
- **reviewer_target**: `docs/changes/refactor-881-skill-denylist-only/`（`motivation.md`、`design.md`、`specs/gateway/agent-capabilities.md`、`specs/im/agents-nodes.md`、`deployment-prompt.md`、`M1/.gitkeep`）@ `HEAD a4bc316af`
- **review_mode**: `full`
- **mode_reason**: Round 1 时首文档 `motivation.md` 缺失导致需求/约束对齐无法核验，且本轮同时涉及核心边界收紧（决策 1 两层 fail-fast）、两个 delta-spec 实质重写/扩充、五端对齐矩阵（Desktop 调整为 `native-sync`）、`deployment-prompt.md` 与 Milestone M1 范围变更，故按 `full` 全量复审；未变化的基础代码现状事实沿用同 `HEAD a4bc316af` 的 Round 1 直读证据并补充新检查点。
- **started_at**: `2026-12-07T09:51:17+09:00`
- **completed_at**: `2026-12-07T09:52:24+09:00`
- **duration**: `1m 07s`

### Verdict

**Approved** — `0 CRITICAL / 0 WARNING`

---

### Coverage 与证据

1. **首文档与用户约束对齐（本轮首次完整核验）**：
   - 直读已恢复的 `docs/changes/refactor-881-skill-denylist-only/motivation.md`（114 行）：核对原始用户诉求、Q1 澄清选择（方案 A：彻底收口为单一黑名单模型，移除 `explicit_allowlist`、`default_discovery` 及在线 `migrateSkills`，存量由一次性部署迁移处理）、4 项用户侧验收 Requirements 与全部 3 项非目标（不动 `tool_allowlist` 与 Feature 依赖、不混入 `cli-skills.ts` 的 `skill-creator`/`.claude/skills/` 发现差异、不保留运行时长期兼容）。
   - `design.md`、两个 delta-specs 与 `deployment-prompt.md` 对 `motivation.md` 的全部目标、不变性场景与非目标边界均完整覆盖且无越界。
2. **现状分析、生产入口与五端对齐矩阵**：
   - 未受本轮改动影响的底层代码现状事实沿用 Round 1 在同 `HEAD a4bc316af` 的源码直读证据（`retained_from: Round 1`）；本轮追加核查 `apps/node/src/` 全部 `.runtime(` 调用点及 `scripts/docs_check.py:parse_platform_parity_matrix`。
   - 核验 `design.md` 现状分析、决策 2/3、五端对齐矩阵、Runbook 与 M1 已全部补齐 `evaluation/{dolphinbench,halo,product-host}.ts`、`im-http-routes.ts`、`scripts/generate-client-contracts.ts` 生成物、`apps/desktop/src/host_server.rs`（Desktop macOS / Windows 均已改为 `native-sync` 并纳入 `cargo test`）、`packages/product-contracts/tests/fixtures/capabilities.json`、iOS `AgentConfigView.swift:785-786`/`AgentModels.swift:235`/`CapabilitySelection.swift:58,109`、`previewInput()` 校验、`control.ts:451`、`agent-creation.ts:249-253,318` 与 `agent-settings.ts:127` 旧快照降级。
   - 运行 `parse_platform_parity_matrix` 验证 `design.md` 五端对齐矩阵解析零错误（`Problems: []`）。
3. **关键决定与两层防静默反转边界**：
   - `design.md:88-105` 已明确拆分：① 持久化读取（`NodeConfiguration.read/current/runtime`、`agent_profiles` 读取）严格要求 `skills_selection_mode === 'explicit_denylist'`，遇到旧模式或 `NULL`/缺省直接 fail-fast 报错；`gateway.ts` `node.register` 拒绝旧模式以及省略 mode 却携带非空 `agent_skills` 的种子帧；离线 `agent_settings_snapshots` 遇到旧模式安全降级为 `unavailable` 不触发 500。② 外部 API / RPC / 预览输入边界（`parseConfigurationInput`、`previewInput`、`canonicalAgentConfiguration`）拒绝旧模式且在 `skills`/`skill_ids` 非空时禁止省略或传 `null` mode，仅在 `skills` 未传或为空数组 `[]` 时归一化为 `'explicit_denylist'`。数据流与安全红线完全闭合。
4. **Delta-specs 与 Canonical Specs 核对**：
   - `specs/gateway/agent-capabilities.md`（119 行）与 canonical `docs/specs/gateway/agent-capabilities.md`（`feat-880` 后）逐节核对：`PA 内置 skill 启动自举` 完整保留 `~/.nanoassistant/builtin-skills/{root,shared,personal}` 独立托管三区正文与 `Scenario: 7 个管家类内置 Skill 自动对所有 Worker 隐藏且独立目录可执行脚本`；`Workspace 和全局 Skill 使用禁用名单` 对齐两层 fail-fast 边界与一次性迁移；`skill-creator 内置默认可用，无需用户选择` 完整保留 L119 `AND` 权限与 Dreaming 边界。
   - `specs/im/agents-nodes.md`（83 行）与 canonical `docs/specs/im/agents-nodes.md` 逐节核对：3 项 MODIFIED Requirements 均精确锚定 canonical 标题，同步修正了 `PA 产品说明书 skill 可默认启用和关闭` 原 L205 旧白名单表述、补充 `node.register` 防反转种子边界 Scenario，并在 `配置 API 表达 Skill 禁用名单与旧选择模式` 中清晰区分 HTTP `422` 与非 HTTP RPC/存储校验错误。
5. **一次性部署提示词（`deployment-prompt.md`）核对**：
   - 核对 99 行全文：动态路径与仓外备份目录（`$OWNER_ROOT/deploy-backups/refactor-881-<timestamp>`）、3 项只读盘点与跳过判据（含 `agent_settings_snapshots` SQL）、IM `agent_config_operations` + 节点本地 `operations.db` 双侧 pending 必检、墓碑行/`default_discovery`/`explicit_allowlist`（含 `is_stale=1` 与 `feat-880` 目录及角色/模式过滤口径）分类映射、单事务改库 + 全量旧快照清理 + 事务前双断言、原子替换 YAML、中断续跑与仓外备份回滚、以及隔离验证与生产有限只读核对边界全部闭合，符合 `docs/changes/README.md#一次性部署提示词` 与 `prod-fleet-deploy` 规范。
6. **原型边界与架构/复用判断**：
   - 原型边界沿用 Round 1 结论（无新增视觉/交互决定，无需原型，`retained_from: Round 1`）。
   - 架构与复用判断：共享契约集中收窄于 `packages/product-contracts`、三处评测 harness 统一复用 `evaluation/product-host.ts` 的 `denylistExceptBuiltinSkills`、离线旧快照复用 `agent-settings.ts` 既有 `unavailable` 降级模式，职责边界清晰且无冗余复杂度。
7. **Agent Context Review（设计模式）核对**：
   - 站在当轮主 PA 模型视角重审 `design.md:162-188` 提出的 `personal-agent-creation.ts:19-21` 文案：
     - `fields.skills` 明确黑名单语义、空数组全开，并明示不要从 `capabilities.skills[].default_on` 填充；
     - `fields.skills_selection_mode` 简化为 `Always "explicit_denylist".`；
     - `fields.features` 消除矛盾，明确区分必需 Features/tools 与不要把必需 Skill 放进 `configuration.skills`（denylist）。
   - `nanoassistant-docs/references/skills-tools-memory.md:12` 更新为单一黑名单语义且保留后半句关闭说明；`cli-skills.ts` 保持外部 CLI `Disabled Skills` 语义纯净。
   - G1/G2 与 M1 退出标准均已纳入实现后实读 `agent_creation(action="options")` 真实工具输出与下一轮 `action="create"` 参数（默认创建 + 定制禁用 Skill 场景）的观察点。

---

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-C1` | 从 Git 对象 `602adc4fa` 恢复 `motivation.md` | 直读 `docs/changes/refactor-881-skill-denylist-only/motivation.md`（114 行），完整包含原始诉求、Q1 方案 A 澄清、4 项验收标准与 3 项非目标，与 `design.md` 一致 | **closed** |
| `R1-C2` | 基于 `feat-880` 后 `HEAD` 重建 `specs/gateway/agent-capabilities.md` 与 `design.md` | 核对 `specs/gateway/agent-capabilities.md:9, 72-77, 118-119` 与 `design.md:37, 64, 208`，已完整保留 `feat-880` 三区托管、`7 个管家类内置 Skill...` Scenario 及 `skill-creator` L119 `AND` 约束 | **closed** |
| `R1-C3` | 决策 1 拆分为持久化读/注册种子与外部写入/预览两层 fail-fast 边界 | 核对 `design.md:88-105`、`specs/gateway/agent-capabilities.md:81,109` 与 `specs/im/agents-nodes.md:29,56-60,64,81-83`，持久化缺失/`NULL` mode 与非空 `skills` 省略 mode 均明确 fail-fast 拒绝 | **closed** |
| `R1-C4` | 补全遗漏生产代码、评测 harness、路由/生成脚本、Desktop Rust、iOS 与共享夹具 | 核对 `design.md:11-44, 110-128, 189-198, 234-246`，全部遗漏点已纳入方案与 M1，且 `parse_platform_parity_matrix` 解析无错误 | **closed** |
| `R1-W1` | 补全 `deployment-prompt.md` 与 `agent-settings.ts` 离线旧快照降级 | 核对 `deployment-prompt.md:7-10, 33-51, 55-76, 94-99` 与 `design.md:22, 58, 95`，4 项缺口均已闭环 | **closed** |
| `R1-W2` | 补齐 `specs/im/agents-nodes.md` 3 项 MODIFIED Requirements 并区分 HTTP 422 与非 HTTP 错误 | 核对 `specs/im/agents-nodes.md:7-83`，3 项 canonical 锚点、旧白名单修正、`node.register` 防反转与错误边界均已对齐 | **closed** |
| `R1-W3` | 同步改写 `personal-agent-creation.ts:19-21` 的 `features`/`skills`/`skills_selection_mode` 文案并补齐实现后观察点 | 核对 `design.md:162-188, 203-204, 236, 246`，文案冲突已消除且已交回真实 `agent_creation` 输入/参数观察点 | **closed** |

---

### Issues

无（`0 CRITICAL / 0 WARNING`）。

---

### Recommendations

- **`R2-R1`**：`apps/node/src/capability-requests.ts:41` 在无具体 `agent`（查询节点创建能力目录）时会以合成对象 `{ work_mode: 'global', agent_id: 'preview', workspace_root }` 调用 `configuration.runtime(...)`（未携带 `skills_selection_mode`）。建议在 M1 实施时，将持久化 YAML 缺省 `skills_selection_mode` 的严格 fail-fast 检查放在 `NodeConfiguration.read()` / `current()`（并在 `capability-requests.ts:41` 同步显式传入 `skills_selection_mode: 'explicit_denylist'`），确保节点创建页能力查询不被误拦。
