# Design Review: feat-883-computer-use-feature-and-skill

## Round 1

### Metadata

- **Reviewer**: independent `change-design-reviewer` (subagent `054109b9-5419-42de-9003-60cae28583e4`)
- **Review Mode**: `full`
- **Mode Reason**: R1 首次 Gate 2 独立设计审查，覆盖首文档 `spec.md`、技术方案 `design.md`、两份 `delta-spec` 与 `milestones/M1` 骨架，并按本 unit 实际影响并入 `agent-context-review`（设计模式）与 `frontend-experience-review`（设计模式）。
- **Started At**: `2026-12-07T12:27:25+09:00`
- **Completed At**: `2026-12-07T12:41:00+09:00`
- **Duration**: ~13m 35s

### Verdict

**Issues Found** — **3 CRITICAL / 3 WARNING**（另有 4 条非阻塞 Recommendations）

---

### Coverage 与证据

本轮逐一对照仓库真实组装与执行代码核实了 `spec.md`、`design.md`、`specs/gateway/agent-capabilities.md`、`specs/im/agents-nodes.md` 及 `milestones/M1`：

1. **现状断言与真实代码入口核实**：
   - 核实 `packages/product-contracts/src/capabilities.ts`（现有 7 个 Feature、`effectiveCapabilityFeatures` 的 `plugin_management` 兼容范式、`changeCapability`、`validateCapabilities`）、`apps/node/src/capabilities.ts`（`isDefaultOnBuiltinSkill` 与 `default_on` 投影）、`apps/node/src/lifecycle.ts:551-555`（macOS `CuaDriver.app` `PATH` 注入）、`packages/dsh-integration/src/computer/{desktop-status.ts,browser.ts,desktop.ts,host.ts}`（硬编码绝对路径 `/Applications/CuaDriver.app/Contents/MacOS/cua-driver`，移除 `PATH` 注入不影响受控桌面能力）、`apps/im-server/assets/install.sh:95`（检查 `cua-driver/SKILL.md`）。
   - 核实全部真实创建/编辑/迁移/运行时装配入口：`apps/im-server/src/personal-agent.ts:663-665`、`agent-creation.ts:271-308`、`personal-agent-creation.ts:47-62`、`control-routes.ts:495-517`（`migrateSkills`，由 `apps/node/src/main.ts:301` → `packages/personal-assistant/src/knowledge.ts:108-120` 节点重连自动触发）、`agent-settings.ts:55-117`、`conversation-actions.ts:156-191`、`packages/dsh-integration/src/{capabilities.ts,agent-config.ts,capability-state.ts,index.ts,local-workers/cli-skills.ts,local-workers/manager.ts}`、`src/IM/frontend/src/features/settings/agents/{agent-create-page.tsx,agent-detail-page.tsx,agent-behavior-fields.tsx,capability-editor.tsx,skill-source-selector.tsx}`、`src/IM/frontend/src/features/settings/nodes/browser-pairing-section.tsx`、以及 iOS `src/IM/ios/NanoIM/Features/Agents/{AgentConfigView.swift,AgentsView.swift,AgentModels.swift,CapabilitySelection.swift}`。
   - **已确认缺口**：PA 创建入口 `personal-agent.ts:665` 遗漏（`R1-C1`）；存量 `explicit_allowlist` 兼容在 `migrateSkills` / `changeCapability` / `promptPreview` / UI 勾选态存在真实断裂（`R1-C2`）；Web/iOS 均未处理 `feature.available === false` 不可用展示，且 `agent-settings.ts` / `capability-editor.tsx` / iOS `disabledSkillsCount` 存在门控漏口（`R1-C3`）。

2. **架构与复用判断**：
   - **职责与依赖方向合法**：继续以 `@nano/product-contracts/capabilities` 作为 Feature 依赖、存量兼容与门控判定的唯一规则源，Web/IM/Node/DSH 统一消费、iOS 镜像维护，完全遵守 `AGENTS.md` 与 `tests/contract/test_runtime_dependency_contract.py` 跨包边界。
   - **复用策略合理**：直接复用既有 `FeatureDependency` / `changeCapability` / `validateCapabilities`、`syncBuiltinSkills()` + `pruneStaleManagedEntries()`（因此确认**无需一次性部署迁移脚本**，无 `deployment-prompt.md` 遗漏）、既有 `<BrowserPairingSection variant="agent-callout" />` 组件与单工具 `computer_use` 形态，不新增 `CapabilityBlock.code`，不与 `feat-882` / `refactor-881` 耦合。
   - **五端对齐矩阵与自动门禁核实**：实跑 `python3 scripts/check_platform_parity.py` 验证 `design.md` 矩阵格式与双向门禁均通过（Web / Desktop macOS / Desktop Windows 声明 `shared`，iOS 与 Node 声明 `native-sync` 且 M1 明确包含 `src/IM/ios/` 与 `apps/node/` 改动）。

3. **用户约束核实**：
   - 保留节点级「电脑」页日常 Chrome 配对区（`node-details.tsx` / `desktop-local-computer-card.tsx`）、保留单工具 `computer_use` 与宿主安全/审批/并发边界、不依赖 `feat-882`、清除旧 `cua-driver` 文档包与 `PATH` 旁路——设计方向与用户拍板完全一致。

4. **Agent Context 审查（`agent-context-review` 设计模式，并入本轮）**：
   - 沿 4 类 Consumer（主 Agent、DSH Worker、外部 CLI Worker、IM SlashPicker）核对了来源、选择/组装、热收紧失效与恢复链路。
   - **发现问题**：`cli-skills.ts` 的 Claude `--add-dir` 与 `Disabled Skills` 方案未收口且与「0 噪音 token」及 `spec.md`「不可加载」冲突，`cli-skills.ts:135` 现行条件对 `default_discovery`/空黑名单根本不触发；同时 `capabilities.ts` `skillCatalog()` 与 `cli-skills.ts` `isSkillAllowed()` 遗漏对 `nano-computer-use` 的 `source === 'builtin'` 同名覆盖防护（见 `R1-W1`）。
   - **实现后需观察点**（交回 M1 审查执行）：实际捕获并核对 ① Feature 关闭/开启态下主 Agent、DSH Worker、Codex/Claude/Antigravity CLI Worker 的真实出站指令与 `--add-dir` 列表；② 加载后的 `nano-computer-use/SKILL.md` 正文是否与 `browser.ts`（17 动作）/ `desktop.ts`（11 动作）精确一致且无未开放 CLI/脚本指引；③ 热收紧瞬间 `allowsComputerUseSkill` 切换与 `revokeAgent` 实效。

5. **前端体验审查（`frontend-experience-review` 设计模式，并入本轮）**：
   - **原型边界判断**：Web 复用了既有 `AgentFeatureField` 与 `<BrowserPairingSection variant="agent-callout" />` 组件，iOS 复用既有 `CrewdenToggleRow`，属于既定组件重排与单项扩展，**不需要**额外生成 `prototype.html`（未因无原型阻断）。
   - **发现问题**：① `spec.md` 要求的 `feature.available === false` 不可用清晰反馈在 Web `AgentFeatureField` 与 iOS `AgentToolsAndFeaturesView` 中均缺乏设计与呈现方案（`R1-C3`）；② Web `BrowserPairingSection` 移入 Features 区时必须明确渲染在 `.im-settings-features` 两列网格**之外**，且显隐判据必须基于 `effectiveFeatures.computer_use` 而非 `HeartbeatCard` 式的原始 `draft.features?.computer_use`，否则存量升级后的老助手会丢失配对引导卡片（`R1-W3`）。

6. **Delta-Spec 核实**：
   - Canonical targets（`docs/specs/gateway/agent-capabilities.md` 与 `docs/specs/im/agents-nodes.md`）锚定正确。
   - **发现问题**：`specs/gateway/agent-capabilities.md` 的 `MODIFIED Scenario: 按需选择` 误删了现行仍生效且本 unit 未改动的 `computer_request_ref` / `send` 回收契约，且遗漏更新同文档中列举全部 Feature 依赖的 `Requirement: Feature SHALL 保证完整依赖并与独立工具行为分离` 及 `PA 内置 skill 启动自举` 主段摘要（见 `R1-W2`）。

7. **审查编组、Milestone 与 Runbook 核实**：
   - 审查编组 G1（`change-code-review` + `agent-context-review`）与 G2（`frontend-experience-review`）按实际风险选择恰当，未过度堆砌 Gate；Runbook 使用 `./scripts/e2e-up.sh` / `./scripts/e2e-down.sh` 隔离环境，不触碰生产节点，验收前置明确且已落实。
   - M1 范围需在修完上述问题后同步补入遗漏文件（`apps/im-server/src/personal-agent.ts`、`apps/im-server/src/control-routes.ts`、`src/IM/frontend/src/features/settings/agents/{agent-behavior-fields.tsx,capability-editor.tsx}`、iOS `AgentModels.swift` 等）。

---

### 历史问题闭环

本轮为 R1，无历史问题。

---

### Issues

#### `R1-C1` [CRITICAL] 新建个人助手（PA）入口会无条件启用全部 Role Features，导致新 PA 默认开启 `computer_use`
- **位置**：`design.md`（现状分析、关键决策 1、五端对齐矩阵、Milestones M1 均未涵盖 `apps/im-server/src/personal-agent.ts`）；代码落点 `apps/im-server/src/personal-agent.ts:663-665`。
- **证据**：
  `apps/im-server/src/personal-agent.ts:663-665` 在创建新 PA 时执行：
  ```ts
  const paFeatures=definitionsForRole(true);
  let candidate={...,features:Object.fromEntries(paFeatures.map(feature=>[feature.key,false])),...};
  for(const feature of paFeatures) candidate=changeCapability(candidate,{kind:'feature',name:feature.key,enabled:true},{}).draft;
  ```
  此处遍历 `definitionsForRole(true)` 并对**每一个** Feature 强制调用 `enabled: true`，并未检查 `feature.default_on`。一旦在 `featureDependencies` 加入 `computer_use`（无 role 限制），`definitionsForRole(true)` 将包含 `computer_use`，导致所有新建 PA 自动开启 `features.computer_use = true` 并把 `computer_use` 写入 `tool_allowlist`。
- **未修后果**：直接违反 `spec.md`「新建与编辑助手默认关闭电脑操作特性」（含个人助手），新创建的 PA 会在用户未同意的情况下默认获得电脑操作工具与 `nano-computer-use` Skill。
- **修改方向**：将 `apps/im-server/src/personal-agent.ts` 纳入设计方案与 M1 范围，明确 PA 创建流程不强制开启 `computer_use`（使其保持默认关闭 `false`，同时保留 PA 对既有其他 Feature 的默认策略不回归），并在 `personal-agent.test.ts` 中增加断言。

#### `R1-C2` [CRITICAL] 存量 `explicit_allowlist` 老配置兼容链路存在三处真实断裂（`migrateSkills`、`changeCapability`、`promptPreview` / UI 勾选态）
- **位置**：`design.md`「关键决策 1」「接口与数据流 1」「Milestones M1」；代码落点：
  - `apps/im-server/src/control-routes.ts:507-515`（由 `apps/node/src/main.ts:301` → `packages/personal-assistant/src/knowledge.ts:108-120` 自动调用）
  - `packages/product-contracts/src/capabilities.ts:244-280` 与 `src/IM/ios/NanoIM/Features/Agents/CapabilitySelection.swift:143-207`
  - `src/IM/frontend/src/features/settings/agents/{agent-detail-page.tsx:173-179,skill-source-selector.tsx:61-64}` 与 `src/IM/ios/NanoIM/Features/Agents/{AgentModels.swift:234-246,AgentConfigView.swift:1212}`
- **证据**：
  针对升级前处于 `skills_selection_mode = 'explicit_allowlist'`、已勾选 `computer_use` 工具且未保存 `features.computer_use` 的存量助手（`skills` 列表中自然不含新版新增的 `'nano-computer-use'`）：
  1. **重连自动迁移静默关闭 `computer_use`**：节点上线后自动调用 `POST /im/v1/agents/:id/skills/migrate`。`control-routes.ts:511-514` 将 `catalog` 中所有不在旧 allowlist 内的 Skill（包含刚发布的 `'nano-computer-use'`）写入 `explicit_denylist`，而 `features.computer_use` 仍为 `undefined`。随后按 `design.md` L118 的 `notExplicitlyDenied` 判定，该助手的 `computer_use` Feature 会立刻被翻转为 `false`！
  2. **`changeCapability` 阻断所有无关能力编辑**：在 TS `capabilities.ts:244,259` 及 Swift `CapabilitySelection.swift:143` 中，任何 `changeCapability`（例如关闭 `heartbeat`、开关普通工具 `web_search` 或调整其他 Skill）都会先把推导出的 `features` 整体物化写入 `next.features`（于是 `next.features.computer_use` 变成显式 `true`，不再是 `undefined`），但未同步把 `'nano-computer-use'` 物化进 `next.skills`（对比 `plugin_management` 是通过 `effectiveSelectedTools` 在 L259 物化了伴随工具）。随后 `validateCapabilities(next)` 与 Swift L196 检查到 `next.features.computer_use === true`（显式态）且 `explicit_allowlist` 缺少 `'nano-computer-use'`，直接报 `required_by_feature` 拒绝本次编辑！
  3. **`promptPreview` 失败且 UI 显示自相矛盾**：Web (`agent-detail-page.tsx:174`) 与 iOS (`AgentModels.swift:237`) 发给 `prompt-preview` 的请求都发送物化后的 `features: effectiveFeatures`（显式 `computer_use: true`）搭配未补齐的 `skill_ids: draft.skills`，导致节点侧 `packages/dsh-integration/src/index.ts:704` 的 `configurationBlocks` 直接抛 `-32602 Invalid capability dependencies`；同时 `SkillSourceSelector`（L61-64）与 iOS `AgentSkillsPickerView`（L1212）直接读 `draft.skills`，会把 `nano-computer-use` 显示为未选中灰色，与开启的 `computer_use` Feature 冲突。
- **未修后果**：存量 `explicit_allowlist` 助手在节点重连迁移后丢失 `computer_use` 特性，或在编辑任意工具/Skill/预览提示词时报错阻塞，直接违反 `spec.md`「存量已勾选电脑操作工具的助手无感兼容升级」与 M1 退出标准。
- **修改方向**：
  1. 在 `apps/im-server/src/control-routes.ts` 的 `migrateSkills` 中识别存量隐式开启 `computer_use` 的助手，迁移至 `explicit_denylist` 时不将 `'nano-computer-use'` 写入禁用名单；
  2. 在 `packages/product-contracts/src/capabilities.ts` 与 `CapabilitySelection.swift` 中补齐隐式存量 `computer_use` 在 `changeCapability` 物化 `next.features` 时的对称 Skill 物化逻辑（当原草稿为隐式兼容态且动作非关闭 `computer_use` 时，在 `explicit_allowlist` 下同步补入 `'nano-computer-use'`）；
  3. Web/iOS 的 `promptPreview` 载荷与 Skill 选中态投影统一尊重隐式存量兼容有效态（或通过共享 `effectiveSelectedSkills` / `isComputerUseSkillActive` 辅助投影）。

#### `R1-C3` [CRITICAL] Web 与 iOS 缺失 `feature.available === false` 的“不可用清晰标示”设计，且 `agent-settings.ts` / `capability-editor.tsx` / iOS 禁用计数存在隐藏门控漏口
- **位置**：`design.md`「关键决策 2」「五端对齐矩阵」「Milestones M1」；代码落点：
  - `src/IM/frontend/src/features/settings/agents/agent-behavior-fields.tsx:27-55`
  - `src/IM/ios/NanoIM/Features/Agents/AgentConfigView.swift:97-104,1018-1031,1154-1168`
  - `src/IM/frontend/src/features/settings/agents/capability-editor.tsx:228-234`
  - `apps/im-server/src/agent-settings.ts:87-110`
- **证据**：
  1. **不可用状态未在界面标示**：`spec.md` L103-106 明确要求「节点目录中不具备电脑操作必需工具或专属 Skill 时，界面明确标示该特性当前不可用且不允许保存无效的开启配置」。但现行 Web `AgentFeatureField`（`agent-behavior-fields.tsx:39-51`）仅对 `key === "dreaming" && feature.missing_tools?.length` 展示不可用提示，完全忽略 `feature.available === false`；现行 iOS `AgentToolsAndFeaturesView`（`AgentConfigView.swift:1020-1031`）同样完全不读取 `feature.available`。`design.md` 未将 `agent-behavior-fields.tsx` 列入修改，也未定义 Web/iOS 对 `feature.available === false` 的展示与交互（含已有配置误开时应仍允许关闭而非锁死）。
  2. **Skill 隐藏引发的三处联动漏口**：
     - `apps/im-server/src/agent-settings.ts:87-110`（`configurationDisplay`）把 `capabilities.skills` 中不在黑名单的项全部标为 `enabled: true`，未对 `nano-computer-use` 应用 `isComputerUseSkillActive` 过滤——导致 `computer_use` 关闭时离线配置摘要与 iOS「已报告的能力」仍将其显示为「开启」。
     - `src/IM/frontend/src/features/settings/agents/capability-editor.tsx:228-234`（`skills(disabled)`）遍历完整的 `caps.skills`（包含被 `SkillSourceSelector` 隐藏的 `nano-computer-use`）。当 `explicit_allowlist` 模式的 Agent 处于 `computer_use` 关闭态时，用户切换任意其他 Skill，`disabled` 中不含隐藏的 `nano-computer-use`，而 `skillSelected(current, 'nano-computer-use')` 为 `false`，`false === false` 命中 diff 过滤，导致 `capabilityEditor.skills` 错误派发 `{kind: 'skill', name: 'nano-computer-use', enabled: true}` 并写入草稿！
     - iOS `AgentConfigView.swift:97-104`（`disabledSkillsCount`）及 `L1163-1167`（`uncataloged`）未按 `computer_use` 开关过滤 `nano-computer-use`；用户开关一次 `computer_use`（将其写入 `explicit_denylist`）后，主设置页「技能选择」磁贴会误报「已禁用 1 项」。
- **未修后果**：`spec.md` 第 4 个验收场景在 Web 与 iOS 上无法通过；离线摘要、Web `explicit_allowlist` 局部编辑和 iOS 技能禁用计数均出现错误状态。
- **修改方向**：在 `design.md` 中明确补齐：① Web `AgentFeatureField` 与 iOS `AgentToolsAndFeaturesView` 渲染 `feature.available === false` 的明确不可用提示与防误开（允许已开时关闭）交互；② `agent-settings.ts` `configurationDisplay` 使用 `isComputerUseSkillActive` 过滤 `nano-computer-use`；③ `capability-editor.tsx` 的 `skills()` 不对当前被 Feature 门控隐藏的 `nano-computer-use` 派发变更动作，且 iOS `disabledSkillsCount` 与 `AgentSkillsPickerView`（含 `uncataloged`）同步过滤 `nano-computer-use`。

#### `R1-W1` [WARNING] 外部 CLI（尤其 Claude `--add-dir`）与 `skillCatalog` 的 Context 隔离存在未收口决定与“0 噪音”自相矛盾
- **位置**：`design.md`「接口与数据流 3 — Agent Context 设计」（L167-173）、「风险与回退 — 风险 2」（L209-210）；代码落点：`packages/dsh-integration/src/local-workers/cli-skills.ts:44-51,111-143`、`packages/dsh-integration/src/capabilities.ts:167-180`、`packages/personal-assistant/src/builtin-skills.ts:130-132`。
- **证据**（`agent-context-review` 设计模式）：
  1. `design.md` L169 对 Claude `--add-dir` 仍保留二选一未收口表述（"显式列出（或过滤不传给未开启的 Worker）"）。
  2. 若将 `nano-computer-use` 放在 `shared/` 目录并靠 `Disabled Skills` 软禁令兜底：
     - 现行 `cli-skills.ts:135` 仅在 `skillSelection?.mode === 'explicit_denylist' && skillSelection.names.length > 0` 时才输出 `disabledSection`，默认新建 Agent（`default_discovery` 或空黑名单）不会触发该分支；
     - 即使改条件强行输出，所有默认关闭 `computer_use` 的外部 CLI Worker（包括不用 `--add-dir` 的 Codex 与 Antigravity）都会额外注入一条 `Disabled Skills (...): nano-computer-use` 提示词噪音，与 L173「0 噪音 token」直接矛盾；
     - 对 Claude CLI 而言，`--add-dir ~/.nanoassistant/builtin-skills/shared` 仍会把 `shared/nano-computer-use/SKILL.md` 暴露给 Claude 原生目录发现与文件读取，软禁令不能真正保证 `spec.md` L118「候选列表中不包含且不可加载」。
  3. `packages/dsh-integration/src/capabilities.ts:174-176` 的 `skillCatalog()` 按 `project → global → builtin` 优先序扫描，未对 `nano-computer-use` 施加 `provider.source !== 'builtin'` 跳过；`cli-skills.ts:44,128` 的 `isSkillAllowed()` 亦未传 `entry.source`，工作区/全局同名目录会在设置页与外部 CLI 中遮蔽内置版本，与 DSH 运行态 `allowed(name, source)` 不一致。
- **未修后果**：Claude 外部 CLI 在 Feature 关闭时仍可能原生发现/加载 `nano-computer-use`，Codex/Antigravity 默认上下文被无故注入 `Disabled Skills` 噪音；工作区同名 Skill 在目录与外部 CLI 中与 DSH 行为分裂。
- **修改方向**：
  1. 收口隔离决定：优先复用 `builtin-skills.ts` 既有的受众分目录机制（`root/`、`shared/`、`personal/`），为 Feature 门控内置 Skill 增设独立受管子目录（仅在 `allowsComputerUseSkill(config)` 为真时加入 Claude `--add-dir`，同时仍供 `skillCatalog` 校验可用性），做到真正的物理隔离与全引擎 0 噪音；若坚持留在 `shared/` 仅靠 `Disabled Skills`，则须收口为仅在 `runtime === 'claude'` 时注入、修正 `cli-skills.ts:135` 模式门控，并如实修正 L173「0 噪音」与 `spec.md`/delta-spec 的绝对表述；
  2. 明确 `capabilities.ts` `skillCatalog()` 与 `cli-skills.ts` `isSkillAllowed(config, name, source)` 均对 `nano-computer-use` 强制 `source === 'builtin'`。

#### `R1-W2` [WARNING] `specs/gateway/agent-capabilities.md` delta-spec 丢失既有生效条款且遗漏关联 Requirement，另 `restrictSelection` 热收紧写入边界需明确只降不升
- **位置**：`docs/changes/feat-883-computer-use-feature-and-skill/specs/gateway/agent-capabilities.md:8-25`（对照 `docs/specs/gateway/agent-capabilities.md:16-18,292,911-927`）；`design.md:168`（对照 `packages/dsh-integration/src/agent-config.ts:285-302`、`index.ts:929-936`）。
- **证据**：
  1. `docs/specs/gateway/agent-capabilities.md:16-18` 的 `Scenario: 按需选择` 当前包含仍生效的 `computer_request_ref` 绑定与后续 `send` 回收契约（属于 `feat-882` 范围、本 unit 明确声明为非目标）；delta-spec 的 `MODIFIED` 直接覆盖该 Scenario 并删除了该条款。
  2. `docs/specs/gateway/agent-capabilities.md:911-927` 的 `Requirement: Feature SHALL 保证完整依赖并与独立工具行为分离` 逐一枚举了全部 Feature 依赖（`intelligent_ui`、`plugin_management`、`task_graph`、`cron_scheduling`、`heartbeat`）并定义了关闭 Feature 后独立启用单工具的语义；本 unit 的 delta-spec 未覆盖该 Requirement，也未更新 `PA 内置 skill 启动自举` 主段摘要（L292 当前笼统声明随包内置 Skills 默认 `default_on`），且 delta L11-12 未区隔“关闭 Feature 自动联动关闭工具”与“随后单独勾选 `computer_use` 工具不恢复专属 Skill”。
  3. `design.md` L168 称「`restrictSelection` 同步写入收紧后的 `features`」，但 `restrictSelection` 在 `whenIdle` 之前执行；若直接将整份 `next.features` 写入当前运行中的 `config.features`，会把同一次保存中**新开启**的其他 Feature 提前泄露进未结束的轮次。
- **未修后果**：若本 unit 先于 `feat-882` 归档，将从 canonical spec 中误删现行生效的 Worker 委派契约，且 `agent-capabilities.md` 内部各 Requirement 对 `computer_use` 依赖说法不一致；`restrictSelection` 若未限定仅写收紧项（`false`），会破坏「新增能力等待空闲后整体生效」的运行契约。
- **修改方向**：
  1. 在 `specs/gateway/agent-capabilities.md` 的 `Scenario: 按需选择` 保留现行 `computer_request_ref` / `send` 回收契约，并明确关闭 Feature 与高阶独立启用 `computer_use` 工具的边界；
  2. 在同份 delta-spec 中增补 `Requirement: Feature SHALL 保证完整依赖并与独立工具行为分离` 与 `PA 内置 skill 启动自举` 主段摘要的增量更新；
  3. 在 `design.md` L168 明确 `restrictSelection` 仅同步写入收紧为 `false` 的 `features` 键（不提前应用新增开启的 Feature）。

#### `R1-W3` [WARNING] Web 端 `BrowserPairingSection` 移入 Features 区的网格插槽位置与 `effectiveFeatures` 显隐判据未写明，存在布局挤压与存量配置误隐藏风险
- **位置**：`design.md`「可复用能力」（L48）、「五端对齐矩阵（Web）」（L187）、「风险与回退 — 风险 1」（L208）；代码落点：`src/IM/frontend/src/features/settings/agents/agent-settings.css:44`、`agent-detail-page.tsx:1726-1756`、`agent-create-page.tsx:858-867`。
- **证据**（`frontend-experience-review` 设计模式）：
  1. `agent-settings.css:44` 中 `.im-settings-features` 为两列网格（`grid-template-columns: repeat(2, minmax(0, 1fr))`），而 `<BrowserPairingSection variant="agent-callout" />` 含状态栏、长说明与 2 步 Token 表单。`design.md` 未明确它必须挂在 `.im-settings-features` 网格**外部**（紧接 `AgentFeatureField` 下方横跨行为卡片第 2 列全宽），若误放入某一个 Feature 项单元格内会导致 800px+ 桌面视口严重挤压。
  2. `design.md` L48 & L208 要求沿用 `HeartbeatCard` / `CronCard` 渲染判据，但 `agent-detail-page.tsx:1756,1793` 实际判断的是原始 `draft.features?.heartbeat` / `draft.features?.cron_scheduling`。对存量已勾选 `computer_use` 工具的老配置，`draft.features?.computer_use` 为 `undefined`，只有 `effectiveFeatures.computer_use` 为 `true`；照搬 `HeartbeatCard` 会导致存量升级的助手打开编辑页时虽然开关为开、却不展示日常 Chrome 配对卡片。
- **未修后果**：存量已启用电脑操作的助手在保存前看不到就地 Chrome 配对卡片，或桌面端配对卡片被压缩进两列 Feature 网格造成视觉错乱。
- **修改方向**：在 `design.md` 明确：① `BrowserPairingSection(variant="agent-callout")` 渲染在 `.im-settings-features` 两列网格之后（横跨行为卡片第 2 列全宽，不得嵌入两列网格项内）；② 显隐条件明确为 `computerUseInFeatures ? effectiveFeatures.computer_use === true : effectiveTools.includes("computer_use")`。

---

### Recommendations（可选改进，不阻断）

- **`R1-R1`**：`packages/dsh-integration/src/computer/desktop-status.ts:25` 的权限错误提示仍包含 `run cua-driver permissions grant on the node`。移除节点 `PATH` 注入后，`cua-driver` 在未配置系统 `PATH` 的 Mac 上不能直接作为短命令运行，可按需调整文案优先提示打开 `CuaDriver.app`（或给出完整路径 `/Applications/CuaDriver.app/Contents/MacOS/cua-driver`）。
- **`R1-R2`**：`specs/im/agents-nodes.md:10` 将现行 Scenario 标题 `电脑详情与助手工具配置的就地配对引导与能力边界说明` 改为 `电脑详情与助手电脑操作特性的就地配对引导与能力边界说明`，建议在 delta-spec 中注明替换的原 Scenario 标题，避免归档时产生歧义。
- **`R1-R3`**：同步更新随包手册时，可在 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/troubleshooting.md`（L23-24 附近）补一行“看不到 `nano-computer-use` 或无法关闭 `computer_use` 工具”的排障说明，与 `proactive_planning` / `cron_scheduling` 条目风格统一。
- **`R1-R4`**：本轮运行 `python3 scripts/docs_check.py` 观察到当前仓基线存在 5 个与本 unit 无关的历史断链（均指向已缺失的 `linger-memory-and-evaluation-2026-11-27` 与 `feat-785-pa-proactivity`）；实施 M1 验证时需区分本 unit 零新增文档错误与仓基线既有断链。


### Author Resolutions (Round 1)

- **`R1-C1`**：`accepted`。核实 `apps/im-server/src/personal-agent.ts:663-665` 确实遍历 `definitionsForRole(true)` 并对所有 Feature 强制开启。已在 `design.md`（「现状分析」「可复用能力」「关键决策 1」「五端对齐矩阵」「Milestones M1」）及两份 `delta-spec` 中补齐 `personal-agent.ts` 改造，明确创建 PA 时跳过 `computer_use` 使其保持默认关闭，并保留既有 PA 其他 Feature 策略不变。
- **`R1-C2`**：`accepted`。核实存量 `explicit_allowlist` 老配置在 `control-routes.ts:507-515`（`migrateSkills`）、`capabilities.ts:244-280` / `CapabilitySelection.swift:143-207`（`changeCapability`）、`agent-detail-page.tsx:173-179` / `AgentModels.swift:234-246`（`promptPreview`）及 UI 勾选态存在三处真实断裂。已在 `design.md`（「关键决策 1」「接口与数据流 1」「五端对齐矩阵」「Milestones M1」）补齐完整闭环：① `migrateSkills` 迁移时保留存量隐式开启 `computer_use` 的 `nano-computer-use` 资格；② 新增 `effectiveSelectedSkills` 与 `isImplicitLegacyComputerUse`，在 TS 与 iOS 的 `changeCapability` 物化 `next.features` 时对称物化 `nano-computer-use`；③ Web/iOS 预览载荷与 UI 选中态统一走 `effectiveSelectedSkills`。
- **`R1-C3`**：`accepted`。核实 Web `agent-behavior-fields.tsx` 与 iOS `AgentConfigView.swift:1018-1031` 均未渲染 `feature.available === false`，且 `agent-settings.ts`、`capability-editor.tsx:228-234` 与 iOS `disabledSkillsCount`/`uncataloged` 存在三处漏口。已在 `design.md`（「关键决策 2」「关键决策 3」「五端对齐矩阵」「Milestones M1」）及 `specs/im/agents-nodes.md` 全部补齐：统一支持 `feature.available === false` 不可用标示与防误开（保留已开态关闭能力），并对 `agent-settings.ts`、`capability-editor.tsx` 与 iOS 禁用计数/未编目列表补齐 `computer_use` 门控过滤。
- **`R1-W1`**：`accepted`。核实将 `nano-computer-use` 留在 `shared/` 仅靠 `Disabled Skills` 软禁令既无法阻断 Claude `--add-dir` 原生目录扫描又违背 0 噪音承诺，且 `skillCatalog()` 与 `cli-skills.ts` 未对 `nano-computer-use` 强制 `source === 'builtin'`。已在 `design.md`（「关键决策 2」「接口与数据流 1 & 3」「五端对齐矩阵」「Milestones M1」）及 `specs/gateway/agent-capabilities.md` 收口方案：复用 `builtin-skills.ts` 受众分区增设独立托管目录 `computer/`（内部 RPC `skillRoots[].audience` 新增 `'computer_use'`），Feature 关闭时外部 CLI 物理跳过该目录实现全引擎真隔离与 0 噪音；同时全链路（`skillCatalog` / DSH `allowed` / CLI `isSkillAllowed`）对 `nano-computer-use` 强制 `source === 'builtin'`。
- **`R1-W2`**：`accepted`。核实 `specs/gateway/agent-capabilities.md` 误删了现行仍生效的 `computer_request_ref` / `send` 回收契约且遗漏 `Feature SHALL 保证完整依赖并与独立工具行为分离` 及 `PA 内置 skill 启动自举` 主段摘要，且 `restrictSelection` 不能提前泄露同次保存中新开启的 Feature。已修订 `specs/gateway/agent-capabilities.md` 完整保留既有委派契约、补齐独立工具边界与关联 Requirement / 主段摘要，并在 `design.md`（「接口与数据流 3」「Milestones M1」）明确 `restrictSelection` 仅同步写入收紧为 `false` 的 `features` 键。
- **`R1-W3`**：`accepted`。核实 `.im-settings-features` 为两列网格且存量配置保存前原始 `draft.features?.computer_use` 为 `undefined`。已在 `design.md`（「关键决策 3」「五端对齐矩阵」「风险与回退」「Milestones M1」）及 `specs/im/agents-nodes.md` 明确 `BrowserPairingSection(variant="agent-callout")` 渲染在 `.im-settings-features` 网格外部下方横跨全宽，显隐判据为 `computerUseInFeatures ? effectiveFeatures.computer_use === true : effectiveTools.includes("computer_use")`。
- **`R1-R1`**：`accepted`。已纳入 `design.md`（「关键决策 4」「Milestones M1」），同步更新 `desktop-status.ts:25` 权限提示文案，优先引导打开 `CuaDriver.app` 或给出完整路径。
- **`R1-R2`**：`accepted`。已在 `specs/im/agents-nodes.md` 明确注明替换现行 `Scenario: 电脑详情与助手工具配置的就地配对引导与能力边界说明`。
- **`R1-R3`**：`accepted`。已将 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/troubleshooting.md` 排障条目纳入 `design.md` 与 M1 范围。
- **`R1-R4`**：`accepted`。已在 `design.md` M1 `[worker]` 退出标准注明区分仓基线既有的 5 个无关研究断链。


---

## Round 2

### Metadata

- **Reviewer**: independent `change-design-reviewer` (subagent `054109b9-5419-42de-9003-60cae28583e4`)
- **Review Mode**: `delta`
- **Mode Reason**: Round 1 全部 6 项问题（3 CRITICAL / 3 WARNING）均已被修订，并引入了有界新增设计（`builtin-skills.ts` 的 `computer/` 受管分区、`skillRoots[].audience = 'computer_use'` 及 `effectiveSelectedSkills` 辅助）；需求和核心跨包边界未变，故采用 `delta` 模式核验所有历史问题闭环与新改动波及面，未受影响项引用 Round 1 证据。
- **Started At**: `2026-12-07T12:45:24+09:00`
- **Completed At**: `2026-12-07T12:46:40+09:00`
- **Duration**: ~1m 16s

### Verdict

**Approved** — **0 CRITICAL / 0 WARNING**（2 条非阻塞实现提示记入 Recommendations）

---

### Coverage 与证据

1. **本轮变更与波及范围独立核实（delta）**：
   - **独立受管分区 `computer/` 与 `audience: 'computer_use'` 链路**：核实 `packages/product-contracts/src/{index.ts:11,runtime-control-rpc.ts:26}`、`apps/node/src/configuration.ts:115-124,325`（`exclusiveWorkspace` 自动涵盖 `sharedSkillRoots(true)`）、`packages/dsh-integration/src/capabilities.ts:241-242`（DSH 仅对 worker 跳过 `root_only`，`computer_use` 分区正常注册给主 Agent 与 DSH Worker 并由 `allowed()` 实时门控，同时供 `skillCatalog()` 发现可用性）、`packages/dsh-integration/src/local-workers/cli-skills.ts:111`（外部 CLI 在 `!allowsComputerUseSkill(config)` 时物理跳过 `computer_use` 根目录，实现 Claude `--add-dir` 真物理隔离与全引擎 0 噪音）、以及 `dreaming-agent.ts:69-70` / `knowledge/runtime.ts:129,216,273` 无副作用。
   - **存量兼容与 PA 默认关闭**：核实 `apps/im-server/src/personal-agent.ts:663-665`、`control-routes.ts:507-515`（`migrateSkills`）、`packages/product-contracts/src/capabilities.ts:244-280`、`src/IM/ios/NanoIM/Features/Agents/{CapabilitySelection.swift,AgentModels.swift}` 与 Web `agent-detail-page.tsx` / `SkillSourceSelector` 的 `effectiveSelectedSkills` 伴随物化方案闭合（另附 `R2-R1` 实现注意点提示 iOS `CapabilitySelection.swift:110`）。
   - **不可用态渲染、隐藏门控与前端布局**：核实 `agent-behavior-fields.tsx`、`AgentConfigView.swift`、`agent-settings.ts`、`capability-editor.tsx` 与 `BrowserPairingSection` 在 `.im-settings-features` 两列网格外部全宽渲染及 `effectiveFeatures.computer_use` 显隐判据均已清晰闭合。
   - **Delta-spec 与五端对齐门禁**：核实两份 `delta-spec` 完整保留现行仍适用契约（含 `computer_request_ref` / `send` 回收）、补齐了 `Feature SHALL 保证完整依赖并与独立工具行为分离` 及 `PA 内置 skill 启动自举` 主段摘要；实跑 `python3 scripts/check_platform_parity.py` 验证通过。
2. **未受影响项**：
   - `retained_from: Round 1` — 整体跨包边界合法性（`AGENTS.md` / `test_runtime_dependency_contract.py`）、无需一次性部署迁移脚本（`pruneStaleManagedEntries()` 自动清理旧 `shared/cua-driver/`）、无需独立 `prototype.html`、单工具 `computer_use` 与宿主审批/并发边界、移除 `apps/node/src/lifecycle.ts` `PATH` 注入不影响 `desktop-status.ts` 绝对路径执行、以及 G1/G2 审查编组与 Runbook 隔离验证方式均未变化，沿用 Round 1 证据。

---

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted`（PA 创建跳过 `computer_use`） | `design.md` L32, L54, L89-91, L189, L216, L260 及两份 `delta-spec`（`gateway` L13, L23, L34；`im` L24）均已纳入 `personal-agent.ts` 改造与 PA 默认关闭断言。 | `closed` |
| `R1-C2` | `accepted`（补齐 `migrateSkills` + `effectiveSelectedSkills` 伴随物化 + 预览/UI 选中态） | `design.md` L33, L54, L92-95, L139-144, L212, L215-216, L260 及两份 `delta-spec` 完整闭合重连迁移、`changeCapability` 物化、`promptPreview` 与 UI 勾选态。 | `closed` |
| `R1-C3` | `accepted`（补齐 Web/iOS `available === false` 标示与三处 Skill 门控漏口） | `design.md` L34, L37-38, L107-110, L113-116, L212, L215-216, L260 与 `specs/im/agents-nodes.md` L25, L30-31 完整覆盖不可用反馈（允许已开时关闭）、`agent-settings.ts`、`capability-editor.tsx` 与 iOS `disabledSkillsCount`/`uncataloged`。 | `closed` |
| `R1-W1` | `accepted`（增设 `computer/` 独立分区物理隔离 + 全链路 `source === 'builtin'`） | `design.md` L15, L18, L22, L51, L99-106, L145-149, L189-193, L206, L234-235 与 `specs/gateway/agent-capabilities.md` L20, L24-25 已收口为 `computer/` 分区物理隔离，消除 Claude `--add-dir` 与 0 噪音矛盾，并统一 `skillCatalog`/`allowed`/`isSkillAllowed` 强制 `source === 'builtin'`。 | `closed` |
| `R1-W2` | `accepted`（保留现行委派契约、补齐关联 Requirement、限定 `restrictSelection` 只降不升） | `specs/gateway/agent-capabilities.md` L12 完整保留 `computer_request_ref` / `send` 回收契约，L14/L20/L30-43 补齐独立工具边界、主段摘要与 `Feature SHALL 保证完整依赖并与独立工具行为分离`；`design.md` L174, L194, L206, L260 明确 `restrictSelection` 仅写入收紧为 `false` 的 `features` 键。 | `closed` |
| `R1-W3` | `accepted`（明确配对卡片网格外全宽插槽与 `effectiveFeatures` 显隐判据） | `design.md` L53, L114, L117-118, L212, L233, L260 与 `specs/im/agents-nodes.md` L15 明确置于 `.im-settings-features` 两列网格外部下方横跨全宽，显隐判据为 `computerUseInFeatures ? effectiveFeatures.computer_use === true : effectiveTools.includes("computer_use")`。 | `closed` |

---

### Issues

无（`0 CRITICAL / 0 WARNING`）。

---

### Recommendations（可选实现提示，不阻断）

- **`R2-R1`**：iOS 实施 `CapabilitySelection.swift` 时注意 `changeCapabilities(_ actions:)`（`CapabilitySelection.swift:109-113`）会在调用 `changeCapability` 之前把 `explicit_allowlist` 自动转换为 `explicit_denylist`（当前 L110 写为 `let enabled = Set(skills)`）；同步改为 `Set(effectiveSelectedSkills(capabilities: capabilities, personal: personal))` 可确保存量 `explicit_allowlist` 助手在 iOS 编辑任意无关 Skill 时不会把 `nano-computer-use` 误写入黑名单。
- **`R2-R2`**：扩展 `skillRoots[].audience` 增加 `'computer_use'` 时，除 `packages/product-contracts/src/runtime-control-rpc.ts:26` 的 Zod 枚举外，一并扩展同包 `packages/product-contracts/src/index.ts:11` 中 `SkillRoot['audience']` 的 TS 联合类型（TS 编译亦会自动提示）。


### Author Resolutions (Round 2)

- **`R2-R1`**：`accepted`。作为实施期细节直接在 M1 落实于 `src/IM/ios/NanoIM/Features/Agents/CapabilitySelection.swift`（`changeCapabilities` 转换 `explicit_allowlist → explicit_denylist` 时使用 `Set(effectiveSelectedSkills(...))`），不改动已审定设计。
- **`R2-R2`**：`accepted`。作为实施期细节直接在 M1 同步更新 `packages/product-contracts/src/index.ts:11` 中 `SkillRoot['audience']` 联合类型，不改动已审定设计。


---

## Round 3

### Metadata

- **Reviewer**: independent `change-design-reviewer` (subagent `054109b9-5419-42de-9003-60cae28583e4`)
- **Review Mode**: `full`
- **Mode Reason**: 用户提出实质需求调整（新建个人助手 PA 在节点支持时默认开启 `computer_use`，普通 Global / SingleThread 助手默认关闭），同步变更了 `spec.md`、`design.md`、两份 `delta-spec` 与 M1 退出标准；按 `change-design-reviewer` 规范，涉及需求与 milestone 变更时采用 `full` 模式全面复核一致性，未受影响项引用 Round 1 / Round 2 证据。
- **Started At**: `2026-12-07T12:51:47+09:00`
- **Completed At**: `2026-12-07T12:53:40+09:00`
- **Duration**: ~1m 53s

### Verdict

**Approved** — **0 CRITICAL / 0 WARNING**（沿用 `R2-R1` 实现提示，无新增问题）

---

### Coverage 与证据

1. **需求调整与真实代码入口全面核实（PA 默认开启 / 普通助手默认关闭）**：
   - **唯一 PA 创建入口核实**：检索全仓 `apps/` 与 `src/IM/` 确认 `POST /im/v1/personal-agent`（`apps/im-server/src/personal-agent.ts:617-673`）是 Web、Desktop 与 iOS 唯一的个人助手创建入口。在 `L663-665` 保留既有 PA 显式启用循环并对 `computer_use` 增加 `catalog.tools` 含 `'computer_use'` 且 `catalog.skills` 含 `'nano-computer-use'` 的可用性守卫：
     - 升级后节点：显式落盘 `features.computer_use = true`、`tool_allowlist` 含 `'computer_use'`、`skills_selection_mode = 'default_discovery'`；`sanitizeStaticToolAllowlist` 保留 `'computer_use'`，节点 `validateCapabilities` 通过，主助手 / DSH Worker / 外部 CLI Worker / SlashPicker / Web / iOS 均开箱处于开启态且可随时在设置页关闭。
     - 未升级旧节点或缺少必需能力的测试节点：安全跳过 `computer_use`，保持 `features.computer_use = false` 且不向 `tool_allowlist` 添加 `'computer_use'`，既不阻断 PA 创建也不破坏既有 `personal-agent.test.ts:169` 等轻量 mock。
   - **共享声明保持 `default_on: false` 的全链路一致性核实**：
     - 普通 Global / SingleThread 新建入口（`apps/im-server/src/agent-creation.ts:305`、`personal-agent-creation.ts:50`、Web `agent-create-page.tsx:348-350`、iOS `CapabilitySelection.swift:212-213`）均读取 `default_on: false`，稳定默认关闭。
     - 存量未勾选过 `computer_use` 的老 PA（`features.computer_use === undefined` 且 `tool_allowlist` 不含 `'computer_use'`）由 `effectiveCapabilityFeatures` 推导为 `false`，不会静默开启缺工具的半残 Feature 导致启动或保存受阻；存量已勾选 `computer_use` 的老 PA 与普通助手自动兼容识别为开启。
     - `apps/node/src/capabilities.ts` 的 `isDefaultOnBuiltinSkill('nano-computer-use')` 保持返回 `false` 经核实无副作用（`personal-agent.ts:664` 使用 `default_discovery` 不依赖 `skill.default_on`；`agent-creation.ts` 与 `personal-agent-creation.ts` 正确排除 `nano-computer-use`）。
2. **四份文档一致性与门禁核实**：
   - 逐段核对 `spec.md`、`design.md`、`specs/gateway/agent-capabilities.md` 与 `specs/im/agents-nodes.md`，确认“新建 PA 节点支持时默认开启 / 缺失能力时保持关闭不阻塞创建、普通 Global / SingleThread 默认关闭、存量未启用保持关闭、存量已勾选无感升级为开启”在全部场景、验收标准、Context 生命周期、五端对齐矩阵、G1 审查问题与 M1 退出标准中表述完全一致，无遗留冲突句；同时已将 `R2-R2` 提及的 `packages/product-contracts/src/index.ts` 并入 M1 范围。
   - 实跑 `python3 scripts/check_platform_parity.py` 验证通过。
3. **未受影响项**：
   - `retained_from: Round 1 & Round 2` — 跨包依赖边界、独立受管分区 `computer/` + `audience: 'computer_use'` 物理隔离与 0 噪音、全链路 `source === 'builtin'` 防遮蔽、`migrateSkills` / `changeCapability` / `promptPreview` 存量 `explicit_allowlist` 伴随物化闭环、Web/iOS `feature.available === false` 不可用标示与 Skill 隐藏门控、Web `BrowserPairingSection` 网格外全宽布局与 `effectiveFeatures.computer_use` 显隐判据、`restrictSelection` 只降不升、移除 `PATH` 注入、无需一次性部署迁移脚本与独立 `prototype.html`、以及 G1/G2 与 Runbook 隔离验证均未受本轮 PA 默认态调整破坏，沿用 Round 1 与 Round 2 证据。

---

### 历史问题闭环

Round 1 全部 6 项问题已于 Round 2 全部 `closed`；本轮无新开历史问题。

---

### Issues

无（`0 CRITICAL / 0 WARNING`）。

---

### Recommendations（可选实现提示，不阻断）

- 沿用 **`R2-R1`**：iOS 实施 `CapabilitySelection.swift` 时注意同步更新 `changeCapabilities(_ actions:)`（`CapabilitySelection.swift:110`）将 `Set(skills)` 改为 `Set(effectiveSelectedSkills(capabilities: capabilities, personal: personal))`（`R2-R2` 的 `packages/product-contracts/src/index.ts` 已纳入 M1 范围）。
