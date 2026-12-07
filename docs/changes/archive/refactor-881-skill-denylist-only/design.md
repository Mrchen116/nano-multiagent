# refactor-881: 彻底清理 Skill 白名单残留并收口为单一黑名单模型 — 技术方案

> 对齐: [motivation.md](motivation.md)

## Changelog

## 现状分析

### 涉及范围

- **共享契约、路由与代码生成 (`packages/product-contracts`, `scripts/`)**：
  - `packages/product-contracts/src/index.ts:37`、`runtime-control-rpc.ts:26`、`node-rpc.ts:38`、`im-control-catalog.ts:13,25,36,65`、`configuration-rpc.ts:15,72`、`im-gateway-results.ts:112`：当前均允许三值枚举 `'default_discovery' | 'explicit_allowlist' | 'explicit_denylist'`。
  - `packages/product-contracts/src/configuration.ts:18-20`：`canonicalAgentConfiguration` 仍校验三值枚举，并在缺失 mode 时按“非空 `skills` → `explicit_allowlist`，空 → `default_discovery`”推断。
  - `packages/product-contracts/src/capabilities.ts:133-141, 201-208`：`skillMode`、`skillSelected`、`setSkill` 围绕三模式做分支切换。
  - `packages/product-contracts/src/im-settings-http.ts:39` 与 `packages/product-contracts/src/im-http-routes.ts:63`：暴露在线迁移接口 `settingsHttp.migrateSkills` 与路由 `'/im/v1/agents/:agent_id/skills/migrate': route({ POST: 'json' })`。
  - `packages/product-contracts/tests/fixtures/capabilities.json`：TS 与 iOS `CapabilitySelectionTests.swift` 共用的跨端测试向量夹具，含大量 `"explicit_allowlist"` / `"default_discovery"` 用例。
  - `scripts/generate-client-contracts.ts`：修改共享契约后必须重新运行 `pnpm exec tsx scripts/generate-client-contracts.ts` 同步生成 `src/IM/ios/NanoIM/Client/GeneratedContracts.swift`（L292 含 `skills/migrate`）与 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`（含旧路由及三值模式校验）。
- **IM 服务端 (`apps/im-server`)**：
  - `src/configuration-input.ts:69,124`：放行三值 `skills_selection_mode` 与 `parseSkillsMigration`。
  - `src/control.ts:34-35, 87-90, 139, 147, 451`：`selection()`、`gatewayCandidate()`、`profileResponse()` 仍对缺失 mode 做白名单/默认发现推断；`commit`（L451）仍写入 `c.skills_selection_mode ?? null`。
  - `src/control-routes.ts:59-67, 269-295, 448, 495-517, 597-611`：`previewInput()` 不经 `parseConfigurationInput` 且默认回退 `"explicit_allowlist"`（`jsonRouteOptions` 仅校验响应体，未校验入参）；L495-517 挂载 `settingsHttp.migrateSkills` 路由。
  - `src/agent-settings.ts:58, 87-88, 108-111, 126-132`：`configurationDisplay()` 按三模式投影 `selectedSkills` 与 `enabled`；`readSettingsSnapshot()` 在 `snapshot.profile_version === profile.profile_version` 时原样返回 `data_json`，若缓存中滞留旧模式会触发收窄后的响应体校验失败（500）。
  - `src/agent-creation.ts:249-277, 298-301, 318`：创建请求省略 `skills` 时仍走 `create_default_skills` 重试分支并拉取节点 `capabilities.skills` 物化 `default_on` 列表、留空 `skills_selection_mode`（落为 `explicit_allowlist`）。
  - `src/personal-agent-creation.ts:19-21, 55-56`：PA `agent_creation(action="options")` 仍将 `defaults` 设为 `skills_selection_mode: 'explicit_allowlist'` 并物化 `default_on` Skills，且 `fields.skills` / `fields.skills_selection_mode` / `fields.features`（`"Include required Features, tools and Skills together."`）仍沿用白名单口径。
  - `src/personal-agent.ts:664`：创建 PA 时写入 `skills_selection_mode: 'default_discovery'`。
  - `src/agent-deletion.ts:101`：墓碑清理写入 `skills_selection_mode = NULL`。
  - `src/conversation-actions.ts:164-171`：多 Agent 聊天 SlashPicker 候选解析保留三模式分支。
  - `src/gateway.ts:479-503`：`node.register` 写入 `p.agent_skills_selection_modes?.[id] ?? null` 并对首见 `agent_configurations` 调用 `canonicalAgentConfiguration()`。
  - `src/schema.sql:75` / `src/db.ts:264`：`agent_profiles.skills_selection_mode` 列定义。
- **节点、个人助手与执行运行时 (`apps/node`, `packages/personal-assistant`, `packages/dsh-integration`)**：
  - `apps/node/src/configuration.ts:55, 132, 163`：读取本地 YAML、归一化及构造 `AgentConfiguration.skillSelection`。
  - `apps/node/src/main.ts:220, 299, 421`：L220/299 在节点连接 IM 恢复后触发 `knowledge.migrateSkills()`；L421 上报 `agent_skills_selection_modes`。
  - `packages/personal-assistant/src/knowledge.ts:108-121`：维护 `migrateSkills()`（并跳过 `agent.personal`）。
  - `packages/dsh-integration/src/capabilities.ts:36-68, 236-239`：`allowsEventSourceDevSkill`、`allowsProactiveCareSkill` 与原生 provider `allowed()` 含三模式分支。
  - `packages/dsh-integration/src/capability-state.ts:69`：`prepare()` 技能撤回检测含三模式分支。
  - `packages/dsh-integration/src/agent-config.ts:233-237`：`restrictSelection()` 实时收窄含白名单交集/差集逻辑。
  - `packages/dsh-integration/src/local-workers/cli-skills.ts:48-49`（已随 `feat-880` 合入 `develop`）：`isSkillAllowed()` 仍含 `explicit_allowlist` 分支。
  - `packages/dsh-integration/src/evaluation.ts:208`、`packages/dsh-integration/src/evaluation/dolphinbench.ts:429`、`packages/dsh-integration/src/evaluation/halo.ts:309`：3 处评测 harness 均使用 `explicit_allowlist`（收窄类型后会直接编译失败）。
  - `packages/personal-assistant/assets/skills/nanoassistant-docs/references/skills-tools-memory.md:12`：残留“升级不会静默改写已有 Agent 的非空显式 skill 选择；新增可选 skill 需由用户手动开启”旧文案。
- **多端客户端与宿主 (`src/IM/frontend`, `src/IM/ios`, `apps/desktop`)**：
  - Web IM：`im-agent-config-api.ts:62,181,208,546-555,683-685,738`（含 `promptPreviewBody` 回退 `"explicit_allowlist"`）、`skill-source-selector.tsx:6,61-62,80`、`agent-detail-page.tsx:1193,1829-1830`、`capability-editor.tsx:95-96`、`slash-candidates.ts:80-90`。
  - Desktop Rust 宿主：`apps/desktop/src/host_server.rs:2311, 3153` 含有 `("POST", ["agents", _, "skills", "migrate"]) => 5` 代理超时分支及对应单测。
  - iOS：`AgentModels.swift:81,126-129,235`（含 `previewPayload`）、`AgentConfigView.swift:104,785-786`（含冲突核对面板 `?? "default_discovery"`）、`CapabilitySelection.swift:58,109,155-163,221-224` 及自动生成文件 `Client/GeneratedContracts.swift`、`Resources/NativeHTTPValidation.js`。

### 既有约束

- **架构红线（[SPEC.md](../../../SPEC.md)）**：PA / Channels / IM 不 import DSH；共享契约与依赖校验只维护在 `packages/product-contracts`，各端不得各自发明第二套模式推断。
- **范围边界（[motivation.md](motivation.md)）**：
  - `tool_allowlist` 工具白名单与 Feature 依赖机制完全不动；
  - `cli-skills.ts` 中 `skill-creator` 与 `.claude/skills/` 兼容目录发现差异不混入本 unit；
  - 不在运行时保留旧 `explicit_allowlist` 长期兼容或启动自动迁移，存量老数据由一次性部署迁移处理。
- **防静默反转安全红线**：若未执行一次性迁移的旧数据或旧调用方仍传入/存有 `explicit_allowlist`、`default_discovery`，或省略 `skills_selection_mode` 但携带非空 `skills`，系统必须显式拒绝报错（fail-fast），绝不能把旧白名单列表静默当作黑名单反转执行。

### 可复用能力

- **既有 `skills_selection_mode = 'explicit_denylist'` 字段与 `skills` 数组**：**直接沿用字段名与存储列，收窄枚举为单一值 `'explicit_denylist'`**。理由：已迁移的现网行与 `config.yaml` 无需改列、不破坏既有 `candidateFingerprint` / `agentConfigurationFingerprint`，同时保留自描述标签防止任何人或模型把 `skills` 误读为白名单。
- **既有 `packages/product-contracts/src/capabilities.ts` 的 `skillSelected` / `changeCapability` / `validateCapabilities`**：**原位化简**，移除三模式分支，保留全部 Feature ↔ Skill 依赖保护。
- **既有 `apps/im-server/src/agent-settings.ts` 离线快照与 `currentUsage(data)` 降级模式**：**直接复用**，对缓存中仍含非 `'explicit_denylist'` 模式的旧 `configuration` 快照安全降级为 `unavailable`（避免离线 500），同时在一次性迁移中主动清空旧快照。
- **既有 `packages/dsh-integration/src/evaluation/product-host.ts` 共享评测宿主模块**：**复用并新增共享纯函数** `denylistExceptBuiltinSkills(builtinSkillsRoot, allowedNames)`，供 `evaluation.ts`、`dolphinbench.ts`、`halo.ts` 三处评测入口共同调用，避免三处重复目录扫描。

### 相关历史

- `docs/changes/archive/refactor-593-skill-denylist/`：确立了 Skill 黑名单产品体验，并留下 `explicit_allowlist` / `default_discovery` 兼容层与 `migrateSkills` 在线迁移。本 unit 彻底收尾该历史包袱。
- `docs/changes/archive/feat-880-agent-home-and-worker-parity/`（PR #656，已合入 `origin/develop` `037ac8ede`）：建立了三平面目录（`~/.nanoassistant/builtin-skills/{root,shared,personal}/`、`.agents/skills/`）及外部 CLI Skill 注入 `packages/dsh-integration/src/local-workers/cli-skills.ts`。本 unit 直接基于已包含 `feat-880` 的最新 `develop` 设计，完整保留其内置托管三区与 Worker 隐藏条款，并同步清理 `cli-skills.ts` 中的 `explicit_allowlist` 分支。

## 架构总览

将 Skill 选择从“三模式枚举 + 缺失推断 + 运行时在线迁移”收口为“**单一黑名单契约 + 双层 fail-fast 防反转边界 + 一次性离线部署迁移**”。

```mermaid
flowchart LR
  subgraph Before["变更前（三模式 + 在线迁移）"]
    B1["Web / iOS / PA agent_creation / 老 YAML"] --> B2["explicit_allowlist | default_discovery | explicit_denylist<br/>缺失 mode 时按 skills 非空猜白名单"]
    B2 --> B3["Node 启动调用 POST /skills/migrate<br/>(跳过 PA)"]
    B3 --> B4["IM / Node / DSH / Desktop / Web / iOS<br/>多处重复三模式分支与死路由"]
  end

  subgraph After["变更后（单一黑名单）"]
    A1["Web / iOS / PA agent_creation / Node"] --> A2["skills = 禁用名单 ([] 即全开)<br/>skills_selection_mode = 'explicit_denylist' (唯一合法值)"]
    A2 --> A3["持久化读/注册边界严格校验 === 'explicit_denylist'<br/>写入/预览边界拒旧模式且禁非空 skills 省略 mode"]
    A3 --> A4["IM / Node / DSH / CLI / Web / iOS<br/>统一单一路径: !disabled.includes(name)"]
    M["一次性 deployment-prompt.md<br/>升级停服前将旧库/快照与 YAML 转为 explicit_denylist"] -.-> A2
  end
```

## 关键决策

### 1. 保留 `skills` 与 `skills_selection_mode` 字段名，收窄唯一合法值为 `'explicit_denylist'`，并拆分两层 fail-fast 防反转边界

- **决定**：**沿用 `skills: string[]`（语义固定为禁用名单，空数组 `[]` 表示全部发现 Skill 默认启用）与 `skills_selection_mode: 'explicit_denylist'` 字段，彻底移除 `'explicit_allowlist'` 和 `'default_discovery'` 两个合法值；并严格区分“持久化读取/注册种子边界”与“外部写入/预览输入边界”，彻底杜绝缺省/`null` mode 导致的静默黑白名单反转。**
- **两层精确边界规则**：
  1. **持久化读取与节点注册种子边界（严禁对缺失/`null` 做宽容转换）**：
     - **节点本地配置读取**（`apps/node/src/configuration.ts` 的 `NodeConfiguration.read` / `current` / `runtime`）：每条本地 Agent 配置必须显式为 `skills_selection_mode === 'explicit_denylist'`（或若 `skills` 未配置/为空且待严格检查——鉴于一次性迁移已为全部 YAML 条目写入 `skills_selection_mode: explicit_denylist`，持久化读遇到 `'explicit_allowlist'`、`'default_discovery'` 或缺省/`null` 均直接抛错提示执行 `refactor-881` 一次性迁移）。
     - **IM 数据库读取**（`apps/im-server/src/control.ts` 的 `profileResponse` / `fromProfile` 与 `apps/im-server/src/agent-settings.ts` 的 `configurationDisplay`）：读取 `agent_profiles` 时严格校验 `skills_selection_mode === 'explicit_denylist'`，遇到 `'explicit_allowlist'`、`'default_discovery'` 或 `NULL` 直接抛错（fail-fast）；所有落库路径（`control.ts:451` `commit`、`agent-deletion.ts:101` 墓碑重置、`gateway.ts` `node.register`）均显式写入 `'explicit_denylist'`。`schema.sql` / `db.ts` 保持列结构不重建表，列默认设为 `DEFAULT 'explicit_denylist'`。
     - **离线配置快照兼容保护**（`apps/im-server/src/agent-settings.ts:127`）：在 `readSettingsSnapshot()` 对 `section === 'configuration'` 增加校验（仿照 `currentUsage(data)`），若缓存快照 JSON 的 `skills_selection_mode !== 'explicit_denylist'`，返回 `unavailable` 降级，防止未及时刷新的旧缓存引发离线 `GET /settings` 500 响应校验失败。
     - **节点注册种子边界**（`apps/im-server/src/gateway.ts:479-503` `node.register`）：若帧内 `agent_skills_selection_modes?.[id]`（或 `agent_configurations?.[id].skills_selection_mode`）为旧模式，**或省略 `agent_skills_selection_modes?.[id]` 但携带非空 `agent_skills?.[id]`**，必须显式拒绝该注册（防止未升级旧节点上报非空 allowlist 被静默当黑名单落库）；仅当某首见 Agent 省略 mode 且 `agent_skills?.[id]` 未传或为空数组 `[]` 时，才以 `'explicit_denylist'` + `[]` 落库。
  2. **外部 API / RPC / 预览输入边界（`parseConfigurationInput`、`previewInput`、`canonicalAgentConfiguration`）**：
     - 一律拒绝 `'explicit_allowlist'` 与 `'default_discovery'`（HTTP 创建/编辑/提示词预览返回 `422 invalid skills_selection_mode`，RPC 与内部契约校验抛错）。
     - **防静默反转核心条款**：当输入携带**非空** `skills`（或预览接口携带非空 `skill_ids`）时，**省略或传 `null` 的 `skills_selection_mode` 同样返回 `422` / 抛错**；仅当 `skills` / `skill_ids` 未传或为空数组 `[]` 时，允许省略/`null` 并归一化为 `'explicit_denylist'`。
     - `apps/im-server/src/control-routes.ts:59-67` 的 `previewInput()`（`nodePreview` / `agentPreview` 不走 `parseConfigurationInput`）同步执行上述入参校验与 `422` 返回。
     - `AgentConfiguration.skillSelection`（`packages/product-contracts/src/index.ts` 与 `runtime-control-rpc.ts`）收窄为 `{ mode: 'explicit_denylist'; names: string[] }`。
- **拒绝备选**：
  - 删除 `skills_selection_mode` 列或重命名 `skills` → `disabled_skills`：会破坏已迁移黑名单行的 `candidateFingerprint`、触发 SQLite 重建表与全量 API 破坏性改名，且失去 `'explicit_denylist'` 自描述标签。
  - 对缺失/`null` 的 `skills_selection_mode` 无条件归一化为 `'explicit_denylist'`：一旦存在漏迁旧白名单记录或旧客户端请求，会静默将“仅允许 A”反转为“仅禁用 A”，直接违反防反转红线。

### 2. 统一所有创建与预览默认入口为 `skills: []` + `'explicit_denylist'`，彻底消除隐式白名单产出

- **决定**：**修正 IM 服务端、Web 与 iOS 中所有仍产出或回退到 `explicit_allowlist` / `default_discovery` 的创建、重试与预览入口，全部统一为 `skills: []` + `skills_selection_mode: 'explicit_denylist'`。**
- **改动落点**：
  1. `apps/im-server/src/personal-agent-creation.ts:19-21, 55-56`：PA `agent_creation(action="options")` 返回的 `defaults` 改为 `skills_selection_mode: 'explicit_denylist', skills: []`，并同步改写 `fields.skills`、`fields.skills_selection_mode` 与 `fields.features`（消除与黑名单冲突的引导文案，详见下方 Agent Context 节）。
  2. `apps/im-server/src/agent-creation.ts:249-277, 298-301, 318`：移除 `create_default_skills` 历史重试分支与省略 `skills` 时拉取 `capabilities.skills` 物化 `default_on` 列表的逻辑；当请求省略 `skills` 时直接默认 `c.skills = []`、`c.skills_selection_mode = 'explicit_denylist'`。
  3. `apps/im-server/src/personal-agent.ts:664`：PA 初始化写入 `skills: []`、`skills_selection_mode: 'explicit_denylist'`（取代 `'default_discovery'`）。
  4. `apps/im-server/src/control-routes.ts:65`、`src/IM/frontend/src/features/settings/agents/im-agent-config-api.ts:738` 与 `src/IM/ios/NanoIM/Features/Agents/AgentModels.swift:235`：提示词预览请求默认 `skills_selection_mode` 统一为 `"explicit_denylist"`。
- **理由**：与 Web/iOS 创建页保持 100% 行为一致，彻底根除“PA 对话创建或省略 skills 创建的 Agent 落入白名单模式”的隐蔽缺陷。

### 3. 下线运行时 `migrateSkills` 自动迁移链路、Desktop 代理超时分支与全栈多模式分支

- **决定**：**彻底移除 `settingsHttp.migrateSkills` 契约、`/im/v1/agents/:agent_id/skills/migrate` 路由、Desktop 代理超时分支、`KnowledgeUpdates.migrateSkills()` 调度，重新生成跨端客户端契约，并将全栈 Skill 过滤与评测夹具化简为单一黑名单逻辑。**
- **完整清理清单**：
  - **共享契约与生成物**：删除 `packages/product-contracts/src/im-settings-http.ts:39` 与 `im-http-routes.ts:63` 的 `skills/migrate` 定义；重写 `packages/product-contracts/tests/fixtures/capabilities.json` 共享向量为单一黑名单用例；运行 `pnpm exec tsx scripts/generate-client-contracts.ts` 同步更新 `src/IM/ios/NanoIM/Client/GeneratedContracts.swift` 与 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`。
  - **IM / Node / PA / Desktop**：删除 `apps/im-server/src/control-routes.ts:495-517` 路由与 `configuration-input.ts:124` 的 `parseSkillsMigration`；删除 `packages/personal-assistant/src/knowledge.ts:108-121` 的 `migrateSkills()` 与 `apps/node/src/main.ts:220, 299` 调用点；删除 `apps/desktop/src/host_server.rs:2311` 的 `("POST", ["agents", _, "skills", "migrate"]) => 5` 代理超时分支与 L3153 单测。
  - **DSH 集成与评测 harness**：
    - `packages/dsh-integration/src/capabilities.ts`、`capability-state.ts`、`agent-config.ts`、`local-workers/cli-skills.ts`：统一按 `!disabled.includes(name)` 判定；`allowsProactiveCareSkill` 移除 `explicit_allowlist` 特判；`restrictSelection` 实时收窄只需把新禁用名称并入现有禁用列表。
    - 在 `packages/dsh-integration/src/evaluation/product-host.ts` 新增共享纯函数 `denylistExceptBuiltinSkills(builtinSkillsRoot, allowedNames)`（仅扫描含 `SKILL.md` 的子目录并取补集），供 `evaluation.ts:208`、`evaluation/dolphinbench.ts:429`、`evaluation/halo.ts:309` 三处评测入口共同调用，保持各评测可见 Skill 集合完全不变。
  - **Web IM 与 iOS**：
    - Web：清理 `im-agent-config-api.ts`、`skill-source-selector.tsx`、`agent-detail-page.tsx`（含移除 `missingAllowedSkills` 死路径）、`capability-editor.tsx`、`slash-candidates.ts`。
    - iOS：清理 `AgentModels.swift`（L81、L126-129、L235）、`AgentConfigView.swift`（L104、L785-786 冲突面板）、`CapabilitySelection.swift`（L58、L109、L155-163、L221-224）。

### 4. 一次性历史数据迁移归口 `deployment-prompt.md`，不混入产品运行代码

- **决定**：**所有存量 IM 数据库（`agent_profiles` + `agent_settings_snapshots`）与节点 `config.yaml` 的旧模式转换，统一按 [deployment-prompt.md](deployment-prompt.md) 在停服升级窗口一次性执行，不在 Node 或 IM 进程启动路径新增一次性迁移代码。**
- **关键口径**：
  - 覆盖普通 Agent、PA、已删墓碑行（`agent_deletions`）与 `is_stale=1` 离线行；
  - 停服前同时核查 IM `agent_config_operations` 与各节点本地 `.dsh-runtime/<node_id>/configuration.sqlite3` 无 `pending` 在途配置操作；
  - 对所有旧模式快照（含先前已在线迁完但仍滞留旧 `skills_selection_mode` 的 `agent_settings_snapshots` 行）全量清理；
  - 备份必须落在代码仓外的受保护部署备份目录；
  - 候选集离线扫描口径严格对齐已合入的 `feat-880` 三平面目录及角色/模式过滤规则。

## 接口与数据流

### 主流程时序：创建 / 编辑 / 消费统一走单一禁用名单

```mermaid
sequenceDiagram
  participant User as Owner / PA (Web / iOS / agent_creation)
  participant IM as IM Server (control / settings / actions)
  participant Node as Node (configuration / capabilities)
  participant RT as DSH & CLI Workers (capabilities / cli-skills)

  User->>IM: 创建 Agent (省略 skills 或显式传 skills: [], mode: 'explicit_denylist')
  IM->>IM: 校验 mode === 'explicit_denylist' (拒旧模式及非空 skills 省略 mode → 422)
  IM->>Node: agent.config.apply (skills: [], skills_selection_mode: 'explicit_denylist')
  Node->>RT: configuration.apply (skillSelection: { mode: 'explicit_denylist', names: [] })
  RT-->>User: 全部已发现 Skill 默认可用；新增 Skill 即时生效

  User->>IM: 设置页取消勾选 Skill X → PATCH (skills: ['X'], mode: 'explicit_denylist')
  IM->>Node: agent.config.apply (skills: ['X'], skills_selection_mode: 'explicit_denylist')
  Node->>RT: restrictSelection / configuration.apply (并入禁用名单)
  RT-->>User: 主 Agent / DSH Worker / 外部 CLI Worker / SlashPicker 一致屏蔽 X
```

### Agent Context 影响与模型可见文案同步

本 unit 涉及两处模型可见信息变化，均保持静态模板稳定、不影响主会话 Prompt Cache 前缀：

- **Consumer**：主 PA（消费 `agent_creation(action="options")` 工具返回并构造下一轮 `action="create"`）、加载 `nanoassistant-docs` 的主 Agent，以及消费 `buildCliSkillContext` 指令后缀的外部 CLI Worker。
- **Context Lifecycle & Before/After**：
  1. **`agent_creation(action="options")` 工具返回（`apps/im-server/src/personal-agent-creation.ts:19-21, 55-56`）**：
     - **Before**：
       - `fields.skills`: `'Skill names from the target catalog.'`
       - `fields.skills_selection_mode`: `'explicit_allowlist, explicit_denylist, or default_discovery.'`
       - `fields.features`: `'Boolean settings by capabilities.features[].key. Include required Features, tools and Skills together.'`
       - `defaults`: `skills_selection_mode: 'explicit_allowlist'`, `skills: [...default_on + required]`
     - **After**：
       - `fields.skills`: `'Disabled skill names (denylist). Leave [] to enable all discovered skills; do NOT populate from capabilities.skills[].default_on—only list skills you want to disable.'`
       - `fields.skills_selection_mode`: `'Always "explicit_denylist".'`
       - `fields.features`: `'Boolean settings by capabilities.features[].key. Include required Features and tools together, and do NOT put required Skills into configuration.skills (skills is a denylist).'`
       - `defaults`: `skills_selection_mode: 'explicit_denylist'`, `skills: []`
     - **为什么必须同步改 `fields.features` 与说明 `default_on`**：在黑名单模型下，若保留 `"Include required Features, tools and Skills together."`，主 PA 在定制开启某 Feature 时会把该 Feature 必需 Skill 填入 `configuration.skills`，反而将其禁用并触发 `422 invalid_capability_dependencies`；同时 `capabilities.skills[].default_on` 对 `workspace`/`compat` Skill 仍可能返回 `false`，明示不要按 `default_on` 构造启用列表可避免模型误禁用户工作区 Skill。
  2. **随包内置手册（`packages/personal-assistant/assets/skills/nanoassistant-docs/references/skills-tools-memory.md:12`）**：
     - **Before**：`升级不会静默改写已有 Agent 的非空显式 skill 选择；新增可选 skill 需由用户手动开启。当前产品手册名为 nanoassistant-docs，关闭后 Agent 不再调用本手册。`
     - **After**：改为单一黑名单语义，并**明确保留后半句产品事实**——`Agent 的 Skill 选择采用禁用名单（黑名单）模式：新发现或随版本新增的可选 Skill 默认启用，用户明确禁用的 Skill 在升级与重启后继续保持禁用。当前产品手册名为 nanoassistant-docs，关闭后 Agent 不再调用本手册。`
  3. **外部 CLI Worker 上下文（`packages/dsh-integration/src/local-workers/cli-skills.ts`）**：移除 `explicit_allowlist` 死分支后，外部 CLI 仅基于单一禁用名单生成紧凑目录与 `Disabled Skills (...)` 声明，语义完全闭合。
  4. **关联内置 Skill 核对**：已核实 `packages/personal-assistant/assets/skills/nano-agent-creation/SKILL.md` 无 allowlist 残留；实施阶段复核 `nanoassistant-docs` 其余引用页无过时描述。
- **Interactions & Validation**：
  - 单测断言 `agent_creation(action="options")` 返回体（`configuration_fields` 与 `defaults`）及提交旧模式 / 非空 `skills` 缺省 mode 被 422 拒绝；
  - 隔离运行验证中实读主 PA 调用 `agent_creation(action="options")` 的实际工具输出，并核验随后 `action="create"` 参数构造（覆盖“沿用默认创建”与“自定义禁用某 Skill 且保留默认开启 Feature”两类场景，确认模型未误将必需 Skill 填入 `configuration.skills`）。

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `native-sync` | 清理 `src/IM/frontend/src/features/settings/agents/{im-agent-config-api,skill-source-selector,agent-detail-page,capability-editor}.*` 与 `src/IM/frontend/src/features/chat/components/slash-candidates.ts` 中全部 `explicit_allowlist` / `default_discovery` 分支，预览默认值改为 `"explicit_denylist"`；Web 单测与设置/SlashPicker 流程验证（投影至 M1 `[worker]` 与 `[reviewer]`） |
| `Desktop (macOS)` | `native-sync` | Desktop 主窗口共享 Web IM 前端；同时 Rust 宿主 `apps/desktop/src/host_server.rs:2311, 3153` 需移除已下线的 `("POST", ["agents", _, "skills", "migrate"]) => 5` 代理超时分支及对应单测并运行 `cargo test` 验证（投影至 M1 `[worker]`） |
| `Desktop (Windows)` | `native-sync` | 同上，Desktop 共享 Web IM 前端并同步移除 `apps/desktop/src/host_server.rs:2311, 3153` 死路由分支与单测，保持跨系统宿主代理代码一致（投影至 M1 `[worker]`） |
| `iOS` | `native-sync` | 同步清理 `src/IM/ios/NanoIM/Features/Agents/{AgentModels,AgentConfigView,CapabilitySelection}.swift`（含 `AgentConfigView.swift:785-786`、`AgentModels.swift:235`、`CapabilitySelection.swift:58,109`）中的旧模式分支，重新生成 `Client/GeneratedContracts.swift` 与 `Resources/NativeHTTPValidation.js`，并同步更新共享夹具 `packages/product-contracts/tests/fixtures/capabilities.json` 与 iOS Swift 单测（投影至 M1 `[worker]`） |
| `Node (macOS / Windows / Linux)` | `native-sync` | 清理 `packages/product-contracts`（含 `im-http-routes.ts`、`capabilities.json`）、`apps/im-server`（含 `previewInput` 422、`agent-creation.ts` `create_default_skills`、`agent-settings.ts` 旧快照降级、`gateway.ts` `node.register` 防反转）、`apps/node`、`packages/personal-assistant`（含 `nanoassistant-docs`）、`packages/dsh-integration`（含 `cli-skills.ts` 与 `evaluation/{evaluation,dolphinbench,halo,product-host}.ts`），完成防反转校验与一次性迁移隔离验收（投影至 M1 `[worker]` 与 `[reviewer]`） |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| **G1: 代码、契约、五端对齐与 Context 综合审查** | 全栈是否彻底移除 `explicit_allowlist`、`default_discovery`、`migrateSkills` 与 `skills/migrate`（且未误动 `tool_allowlist`）；持久化读/注册边界与写入/预览边界对旧模式及非空 `skills` 缺省 mode 是否均 fail-fast 不静默反转；`personal-agent-creation.ts` 的 `fields.{skills,skills_selection_mode,features}` 与 `nanoassistant-docs` 模型可见内容是否无歧义（含核对真实 `agent_creation(action="options")` 输出与下一轮 `action="create"` 参数）；跨端契约生成物、Desktop Rust、iOS Swift 与 delta-spec 归并是否完全闭合 | `change-code-review` + `agent-context-review`（M1 完成后合并执行一次综合审查） | 核对完整 diff、限定目录 `rg` 零残留结果、`generate-client-contracts --check`、全量 Node/IM/DSH/Web/iOS/Desktop `cargo test` 单测、`docs_check.py`、`check_platform_parity.py` 及隔离运行的 `agent_creation` 真实工具输出/调用参数记录 |
| **G2: 隔离运行旅程与一次性迁移验收** | 在隔离环境验证：① Web 创建/编辑禁用 Skill、实时 SlashPicker 与离线只读（含滞留旧快照安全降级不报 500）；② PA `agent_creation` 创建的默认 Agent 与定制禁用 Skill Agent（同步产出给 G1 的真实 `options` 工具输出与 `create` 调用参数），确认新增 Skill 默认即时可用且禁用项跨重启保留；③ 历史 `explicit_allowlist`（非空/空）、`default_discovery`、`NULL` mode、已删墓碑行与滞留旧快照的 SQLite + YAML 副本经 `deployment-prompt.md` 迁移后的开关保真、重跑幂等、中断续跑与备份回滚闭环 | `product-journey-review`（M1 完成后在同一隔离测试栈与迁移副本上一次验收） | 使用 `./scripts/e2e-up.sh` 隔离运行栈 + 临时历史 SQLite/YAML 副本执行端到端旅程与迁移/重跑/回滚演练，留存脱敏证据与 `agent_creation` 工具轨迹 |

## 契约层增量 (delta-spec)

- **`docs/specs/gateway/agent-capabilities.md`** → [specs/gateway/agent-capabilities.md](specs/gateway/agent-capabilities.md)：基于已合入 `feat-880` 的最新 canonical spec 修改 3 项 Requirements——① `PA 内置 skill 启动自举`：完整保留 `feat-880` 的 `~/.nanoassistant/builtin-skills/{root,shared,personal}` 独立托管条款与 `7 个管家类内置 Skill...` Scenario，仅移除 `explicit_allowlist` / `default_discovery` 飞书物化 allowlist 场景与缺失 mode 白名单兼容条款；② `Workspace 和全局 Skill 使用禁用名单`：移除运行时在线迁移旧模式与离线保留旧 allowlist 场景，改为单一禁用名单、一次性部署迁移与边界 fail-fast 拒载语义；③ `skill-creator 内置默认可用，无需用户选择`：清理过时的 `allowlist` 措辞并完整保留原有两段约束（含 L1076 `AND` 权限/Dreaming 边界）。
- **`docs/specs/im/agents-nodes.md`** → [specs/im/agents-nodes.md](specs/im/agents-nodes.md)：修改 3 项 Requirements——① `PA 产品说明书 skill 可默认启用和关闭`（修正 L205 旧白名单措辞“不含产品说明书的显式 skills 列表”为“已将产品说明书加入禁用名单”）；② `node.register 首见 agent 时以上报种子值落库，且不伪造创建恢复凭据（bugfix-404-M2 / bugfix-467）`（补充防反转边界：拒绝旧模式或省略 mode 却携带非空 `agent_skills` 的种子帧）；③ `配置 API 表达 Skill 禁用名单与旧选择模式`（移除旧模式兼容与在线迁移，明确 HTTP 入口返回 `422`、非 HTTP/存储边界返回明确校验错误，且全创建入口默认初始化为空禁用名单）。
- **`docs/specs/im/personal-agent.md` / `docs/specs/gateway/personal-agent.md`**：`no spec delta`，其既有 Requirement 已约定“按既有节点创建边界与能力校验创建独立 Agent”，通用 Skill 配置语义归口 `agents-nodes.md` 与 `agent-capabilities.md`。

## 风险与回退

- **风险 1：升级前漏跑一次性迁移或旧客户端/旧节点省略 mode 发送非空 `skills`**
  - **缓解**：通过决策 1 的双层 fail-fast 边界（持久化读严格要求 `=== 'explicit_denylist'`；写入/预览及 `node.register` 拒绝旧模式及非空 `skills` 缺省 mode），宁可显式报错也绝不静默反转黑白名单；离线旧快照通过 `agent-settings.ts` 安全降级为 `unavailable` 不触发 500。
- **风险 2：跨端契约生成物或 Desktop Rust 宿主漏同步导致 CI 失败**
  - **缓解**：M1 明确包含 `packages/product-contracts/src/im-http-routes.ts`、`scripts/generate-client-contracts.ts`（校验 `--check`）、`packages/product-contracts/tests/fixtures/capabilities.json` 与 `apps/desktop/src/host_server.rs`（`cargo test`）。
- **风险 3：评测 harness 编译或样本集漂移**
  - **缓解**：通过 `packages/dsh-integration/src/evaluation/product-host.ts` 共享函数 `denylistExceptBuiltinSkills` 统一改造 `evaluation.ts`、`dolphinbench.ts`、`halo.ts`，严格保持三套评测的有效 Skill 集合不变。
- **回退方案**：代码回滚可整 PR revert；生产升级前在代码仓外完整备份 IM SQLite 与各节点 `config.yaml`，异常时停服切回旧版并恢复备份文件即可完整回退。

## 一次性部署迁移

存在一次性生产历史数据迁移需求，完整操作步骤、SQL 盘点与跳过判据、节点 `configuration.sqlite3` 检查、`feat-880` 候选目录口径、幂等与回滚闭环见 [deployment-prompt.md](deployment-prompt.md)。
- **旧状态 → 目标状态**：IM 数据库 `agent_profiles` 与各节点 `OWNER_ROOT/config.yaml` 中仍处于 `explicit_allowlist`、`default_discovery` 或 `skills_selection_mode IS NULL` 的历史记录（含普通 Agent、PA、墓碑行与 `is_stale=1` 离线行），一次性转换为 `skills_selection_mode = 'explicit_denylist'` + 对应禁用名单，并全量清理 `agent_settings_snapshots` 中残余旧模式 `configuration` 快照。
- **执行时机与前提**：仅在包含 `refactor-881` 完整 M1 实现且隔离副本迁移/幂等/回滚验证通过的版本发布时，由获授权部署 Agent 在停服升级窗口内先盘点、确认无在途配置操作（含 IM 与节点 `configuration.sqlite3`）、仓外备份后再执行迁移与切换。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 栈（IM Server + Node + Web 前端） | `./scripts/e2e-down.sh` | `./scripts/e2e-up.sh` | `curl -fsS "$E2E_IM_URL/health"` 与节点在线状态检查（以 `./scripts/e2e-up.sh` 输出端口为准） |

**Review 驱动方式**:
1. 静态、契约与单测核查：运行 `pnpm exec tsx scripts/generate-client-contracts.ts --check`、受影响 TS 包 Vitest、Web 前端测试、iOS SwiftPM 测试、Desktop `cargo test`、`python3 scripts/docs_check.py`、`python3 scripts/check_platform_parity.py`，并在 `packages/ apps/ src/ packages/personal-assistant/assets/skills/` 执行 `rg "explicit_allowlist|default_discovery|migrateSkills|skills/migrate"` 核实零残留（排除历史一次性脚本 `scripts/migrate_role_memory.py` 与冻结评测 recipe `evals/spec_design_alignment/`）。
2. 隔离真实栈验证：启动 `./scripts/e2e-up.sh` 隔离栈，走通 Web 设置页禁用/启用与 SlashPicker 联动、离线旧快照安全降级、PA `agent_creation` 真实 `options` 工具返回与 `create` 调用参数（默认创建 + 定制禁用 Skill）及新增 Skill 即时生效，以及旧模式 SQLite + YAML 副本按 `deployment-prompt.md` 执行迁移/重跑幂等/备份回滚演练。验证完毕立即运行 `./scripts/e2e-down.sh` 回收临时进程与数据。

**验收前置**: 本机 Node/pnpm 环境、Rust/Cargo（Desktop `cargo test`）、Python 3（`docs_check.py`）、macOS Xcode/Swift toolchain（若在 macOS 上跑 iOS SwiftPM 单测，非 macOS 时以 CI iOS job 证据补齐）。

## Milestones

采用默认单 Milestone（M1）：本重构为跨共享契约、服务端、节点、运行时、Desktop 与双端客户端的原子模式收口，拆分层级会导致中间态契约不闭合且无法独立交付，单 M1 一步收口最清晰。

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1` | 全栈收口为单一 Skill 黑名单模型并补齐迁移与文档 | - | `A` | `packages/product-contracts`（含 `im-http-routes.ts`、`tests/fixtures/capabilities.json`）、`scripts/generate-client-contracts.ts` 生成产物、`apps/im-server`、`apps/node`、`apps/desktop/src/host_server.rs`、`packages/personal-assistant`（含 `assets/skills/nanoassistant-docs`）、`packages/dsh-integration`（含 `cli-skills.ts` 与 `evaluation/`）、`src/IM/frontend`、`src/IM/ios`、delta-specs 归并 | **`[reviewer]`**：① Web / iOS 创建与编辑 Agent 禁用 Skill、SlashPicker 即时同步、内置刷新/飞书重连保真与离线只读（含滞留旧快照安全降级不报 500）均与变更前一致；② PA `agent_creation` 真实工具输出与下一轮创建参数无黑名单反转歧义，新建默认 Agent 新增 Skill 即时可用且禁用项持久生效；③ 含非空/空 `explicit_allowlist`、`default_discovery`、`NULL`、墓碑行与旧快照的副本经 `deployment-prompt.md` 迁移后开关保真、重跑幂等、回滚可恢复；④ 未触动 `tool_allowlist` 与 Feature 依赖保护。<br>**`[worker]`**：① 在 `packages/`、`apps/`、`src/` 及 `packages/personal-assistant/assets/skills/` 下 `rg "explicit_allowlist|default_discovery|migrateSkills|skills/migrate"` 生产代码与内置手册零残留（不误报 `scripts/migrate_role_memory.py` 与 `evals/spec_design_alignment/`）；② 持久化读/注册与写入/预览两类边界对旧模式及非空 `skills` 缺省 mode 均 fail-fast 报错且有单测覆盖；③ 3 处评测 harness（`evaluation.ts`、`dolphinbench.ts`、`halo.ts`）复用 `evaluation/product-host.ts` 的 `denylistExceptBuiltinSkills` 且有效 Skill 集合不变；④ `generate-client-contracts --check`、全量受影响 TS/Web/iOS/Desktop `cargo test`、`docs_check.py`、`check_platform_parity.py` 及隔离副本迁移/幂等/回滚验证全绿并留存证据；⑤ 完成 delta-spec 归并与 `nanoassistant-docs` 同步（保留后半句关闭说明）。 |
