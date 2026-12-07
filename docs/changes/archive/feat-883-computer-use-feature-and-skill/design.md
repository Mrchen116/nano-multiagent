# feat-883: 将电脑操作升格为独立 Feature 并理顺专属 Skill 与历史旁路 — 技术方案

> 对齐: [spec.md](spec.md)

## Changelog

<!-- 实施期发现 design 需变更并影响后续 milestone 时再追加；设计期留空 -->

## 现状分析

### 涉及范围

- **共享能力契约与运行时 RPC**：
  - `packages/product-contracts/src/capabilities.ts`：定义权威 `featureDependencies`、角色过滤 `definitionsForRole`、存量兼容解析 `effectiveCapabilityFeatures`、交互联动 `changeCapability` 与快照校验 `validateCapabilities`。当前共 7 个 Feature，尚无 `computer_use`。
  - `packages/product-contracts/src/runtime-control-rpc.ts`：定义 Node ↔ DSH 内部 `skillRoots[].audience`（当前为 `'root_only' | 'shared'`）。
- **随包内置 Skill 与产品手册**：
  - `packages/personal-assistant/assets/skills/cua-driver/`：当前随包 12 篇 500KB+ 上游 CuaDriver CLI 文档包（含 14 行 `NANO.md` 补丁）。
  - `packages/personal-assistant/src/builtin-skills.ts`：当前 `syncBuiltinSkills()` 按受众将内置 Skills 同步至 `~/.nanoassistant/builtin-skills/{root,shared,personal}/`，并通过 `pruneStaleManagedEntries()` 自动清理已移除的旧内置目录。
  - `packages/personal-assistant/assets/skills/nanoassistant-docs/references/{skills-tools-memory.md,troubleshooting.md}`：当前列出 `cua-driver` 内置 Skill，Feature 表与排障表中尚无 `computer_use` / `nano-computer-use`。
- **节点生命周期、能力目录、配置组装与安装脚本**：
  - `apps/node/src/capabilities.ts`：生成 `tools`、`skills`（含 `isDefaultOnBuiltinSkill`）与 `features` 目录投影；当前将 `computer_use` 标为 `default_on: false` 工具。
  - `apps/node/src/configuration.ts`：`sharedSkillRoots()` 注册内置目录分区至 `skillRoots`。
  - `apps/node/src/lifecycle.ts`（L550-555）：当前在 macOS 启动时主动把 `/Applications/CuaDriver.app/Contents/MacOS` 注入 `process.env.PATH`。
  - `apps/im-server/assets/install.sh`（L95）及 `apps/node/tests/installer.test.ts`：当前在 macOS 安装 `CuaDriver.app` 前检查 `packages/personal-assistant/assets/skills/cua-driver/SKILL.md`。
- **DSH 与外部 CLI 运行时**：
  - `packages/dsh-integration/src/capabilities.ts`：主 Agent 与 DSH Worker 的工具筛选（`ToolSelection`）、目录扫描（`skillCatalog`）和 Skill 过滤（`apply()` 中 `allowed(name, source)`，已有 `allowsProactiveCareSkill` / `allowsEventSourceDevSkill` 门控模式）。
  - `packages/dsh-integration/src/local-workers/cli-skills.ts`：外部 CLI Worker（Codex / Claude / Antigravity）的共享内置 Skill 扫描、`--add-dir` 收集与指令目录生成。
  - `packages/dsh-integration/src/capability-state.ts` & `agent-config.ts`：配置切换前的 `prepare()` 差集计算与即时收紧 `restrictSelection()`。
  - `packages/dsh-integration/src/computer/desktop-status.ts`：已使用绝对路径 `/Applications/CuaDriver.app/Contents/MacOS/cua-driver` 调用，不依赖 `PATH`（L25 提示文案目前仍含短命令 `cua-driver permissions grant`）。
  - `packages/dsh-integration/src/computer/host.ts`：维持单工具 `computer_use`、即时撤销 `revokeAgent` 及既有安全/审批策略。
- **IM 服务端创建、迁移、展示投影与聊天候选**：
  - `apps/im-server/src/personal-agent.ts`（L663-665）：当前创建新 PA 时遍历 `definitionsForRole(true)` 并对每个 Feature 传空 catalog `{}` 执行 `enabled: true`。结合用户决策“新建 PA 默认开启 `computer_use`、普通 Global / SingleThread 默认关闭”，须在 PA 创建时按目标节点 `catalog` 校验 `computer_use` 工具与 `nano-computer-use` Skill 是否均可用：节点支持时默认开启 `computer_use`（并联动启用工具与专属 Skill），节点尚不支持时安全跳过保持关闭而不阻断 PA 创建。
  - `apps/im-server/src/control-routes.ts`（L495-517，`migrateSkills`）：节点重连时自动把存量 `explicit_allowlist` 转为 `explicit_denylist`，若不识别存量隐式开启 `computer_use` 的老助手，会把新发布的 `nano-computer-use` 写入黑名单导致存量能力被静默关闭。
  - `apps/im-server/src/agent-settings.ts`（`configurationDisplay`）：生成设置页离线/摘要展示快照。
  - `apps/im-server/src/conversation-actions.ts`：聊天输入框 SlashPicker 可用 Skill 列表查询。
- **Web / Desktop 前端与原生 iOS 客户端**：
  - `src/IM/frontend/src/features/settings/agents/{agent-detail-page.tsx,agent-create-page.tsx,agent-behavior-fields.tsx,capability-editor.tsx,skill-source-selector.tsx}` & `src/IM/frontend/src/i18n/{zh.json,en.json}`：当前 `BrowserPairingSection(variant="agent-callout")` 挂在折叠的 Tools 列表下方；`.im-settings-features`（`agent-settings.css:44`）为两列网格；`AgentFeatureField` 当前未渲染 `feature.available === false` 不可用状态；`capability-editor.tsx:228-234` 的 `skills()` 遍历全量 `caps.skills`。
  - `src/IM/ios/NanoIM/Features/Agents/{AgentConfigView.swift,AgentModels.swift,CapabilitySelection.swift}` & `src/IM/ios/Tests/CapabilitySelectionTests.swift`：原生 SwiftUI 的 Feature 名称/副标题、能力联动、禁用计数（`disabledSkillsCount`）、提示词预览载荷（`AgentModels.swift:234-246`）与存量兼容逻辑；当前 `AgentToolsAndFeaturesView` 亦未渲染 `feature.available == false`。
  - 节点「电脑」页 `src/IM/frontend/src/features/settings/nodes/node-details.tsx` 与 `src/IM/frontend/src/desktop/desktop-local-computer-card.tsx`：承载节点级日常 Chrome 配对区（本次保持不动）。

### 既有约束

- 严禁修改跨包边界：`apps/node` 仅经 `@nano/dsh-integration/client` 接入；PA/Channels/IM 不 import DSH；共享规则由 `@nano/product-contracts/capabilities` 单一维护（见 `AGENTS.md` 与 `tests/contract/test_runtime_dependency_contract.py`）。
- 不新增或破坏既有 `CapabilityBlock.code` 共享协议枚举，保持前后端与 iOS 协议校验兼容。
- 保留节点「电脑」页既有日常 Chrome 配对条、Token 隔离、免重启与断开机制；保留现有单工具 `computer_use` 形态与审批/并发模型；不与 `feat-882`、`refactor-881` 产生耦合冲突。
- 修改随包内置 Skill 须同步产品手册并在审查阶段纳入 `agent-context-review`。

### 可复用能力

- **用**：`packages/product-contracts/src/capabilities.ts` 的 `FeatureDependency`、`changeCapability`、`validateCapabilities` 与 `effectiveCapabilityFeatures`（已有 `plugin_management` 存量兼容范式）——新增 `computer_use` 条目、存量兼容分支与 `effectiveSelectedSkills` 伴随物化辅助。
- **用**：`packages/personal-assistant/src/builtin-skills.ts` 的受众分区同步机制与 `pruneStaleManagedEntries()`——扩展独立分区 `computer/` 承载 `nano-computer-use`，自动原子清除旧 `shared/cua-driver/`，无需一次性部署迁移脚本，并从文件系统层为外部 CLI（含 Claude `--add-dir`）实现物理隔离。
- **用**：`packages/dsh-integration/src/capabilities.ts` 的 `allowsProactiveCareSkill` 门控模式——复用为 `allowsComputerUseSkill`，并统一用于 DSH `allowed()`、`skillCatalog()` 与外部 CLI `cli-skills.ts`。
- **用**：Web 端现有的 `<BrowserPairingSection variant="agent-callout" />` 组件——从折叠 Tools 区上移至 `AgentFeatureField` 下方（`.im-settings-features` 两列网格外部，横跨行为卡片全宽），无需新建 UI 组件或独立原型。
- **改**：`apps/im-server/assets/install.sh`（L95）将 macOS `CuaDriver.app` 安装触发判定从 `cua-driver/SKILL.md` 改为 `nano-computer-use/SKILL.md`；`apps/im-server/src/personal-agent.ts`（L665）创建 PA 时检查目标节点 `catalog` 是否具备 `computer_use` 必需工具与专属 Skill——具备则默认开启 `computer_use`，缺失则跳过不阻塞 PA 创建；`apps/im-server/src/control-routes.ts`（L511-514）在 `migrateSkills` 时保留存量隐式开启 `computer_use` 助手的 `nano-computer-use` 资格。
- **不用**：不新增 `CapabilityBlock.code` 枚举值，不在新建 Agent 时往 `explicit_denylist` 硬塞 `'nano-computer-use'` 脏条目，也不依赖向外部 CLI 注入 `Disabled Skills: nano-computer-use` 软禁令。

### 相关历史

- `feat-757-macos-desktop-computer-use`：最早引入 `cua-driver` 官方 Skill 包与 `PATH` 注入（走 Bash CLI）。
- `feat-798-browser-desktop-mcp`：将 Playwright MCP + CuaDriver 收口为受控单工具 `computer_use`，但未将其升格为 Feature，仅在 `cua-driver` 里补了 `NANO.md`。
- `feat-791`：建立 `plugin_management` Feature 与存量 `tool_allowlist` 零迁移兼容范式（本 unit 存量兼容直接沿用该范式）。
- `feat-882-delegation-discipline-and-worker-computer-use`（并行活动 unit）：取消 `delegate_worker` 的 `computer_request_ref` 参数并建立 Worker 零开关自动授权与并发保护；本 unit 不改其 `delegate_worker` / `ComputerHost` 授权与锁逻辑，且新 `nano-computer-use` Skill 保持对委派参数名中性，delta-spec 亦完整保留现行仍生效的委派契约，两 unit 可独立合入、互不冲突。
- `refactor-881-skill-denylist-only`（并行活动 unit）：将 Skill 模型收口为单一黑名单；本 unit 通过 Feature 门控与独立 `computer/` 目录物理隔离控制 `nano-computer-use`（不依赖白名单、也不在黑名单写入脏条目），完全兼容 `refactor-881` 前后两种状态。

## 架构总览

本变更以 `@nano/product-contracts/capabilities` 中的 `computer_use` Feature 声明与门控判定为唯一规则源，配合 `builtin-skills.ts` 独立受管分区 `computer/` 的物理隔离，贯穿「配置目录 → 客户端设置页（Web/Desktop/iOS） → IM 创建/迁移/展示/SlashPicker → DSH & 外部 CLI 运行态 → 随包内置资产与安装器」全链路。

```mermaid
flowchart LR
  PC["@nano/product-contracts/capabilities\nfeatureDependencies += computer_use\neffectiveCapabilityFeatures / effectiveSelectedSkills\nisComputerUseSkillActive(统一门控)"]

  PC --> NodeCap["apps/node/src/{capabilities,configuration}.ts\ndefault_on=false + Feature 投影 + computer/ root"]
  PC --> IM["apps/im-server\npersonal-agent / control-routes(migrateSkills)\nagent-settings / conversation-actions(SlashPicker)"]
  PC --> Web["Web / Desktop\nAgentFeatureField(含不可用态) + 全宽 BrowserPairingSection\nSkillSourceSelector & capability-editor 门控"]
  PC --> DSH["packages/dsh-integration\ncapabilities + cli-skills(按 audience 物理隔离)\ncapability-state + agent-config(仅写收紧项)"]
  PC -. "镜像逻辑" .-> iOS["iOS Native\nCapabilitySelection + AgentModels + AgentConfigView\n(含不可用态 & 禁用计数过滤)"]

  Assets["packages/personal-assistant/assets/skills/\n移除 cua-driver/ (12 篇)\n新增 nano-computer-use/SKILL.md\n更新 nanoassistant-docs"] --> Sync["builtin-skills.ts\n同步至 computer/ 分区 + 自动清理 shared/cua-driver"]
  Assets --> Installer["apps/im-server/assets/install.sh\n改查 nano-computer-use/SKILL.md 装 CuaDriver.app"]
```

- **变更前**：`computer_use` 藏在折叠 Tools 下，勾选后在 Tools 区弹 Chrome 配对卡；500KB+ `cua-driver` 文档包放在 `shared/` 默认对所有主 Agent 与 Worker 暴露；节点启动向 `PATH` 注入 `CuaDriver.app`。
- **变更后**：`computer_use` 成为一等 Feature（共享目录 `default_on: false`，普通 Global / SingleThread 助手默认关闭，新建个人助手 PA 在节点支持时默认开启），Web/Desktop 将助手内 Chrome 配对引导上移至该 Feature 网格外部下方横跨全宽、iOS 同步展示该 Feature（含不可用态标示）；随包精简 `nano-computer-use` Skill 放入独立受管分区 `computer/` 取代 `cua-driver` 并与 `computer_use` Feature 强绑定（关闭时全链路物理隔离且 0 噪音、开启时主 Agent 与全运行时 Worker 一致可见且受防误关保护）；节点不再向 `PATH` 注入 `CuaDriver.app`。

## 关键决策

### 1. `computer_use` Feature 声明、PA 默认开启 / 普通助手默认关闭与完整存量兼容闭环
**在 `featureDependencies` 新增 `computer_use`（`default_on: false`，依赖工具 `computer_use` 与 Skill `nano-computer-use`）；新建普通 Global / SingleThread 助手遵循 `default_on: false` 默认关闭；新建 PA 在目标节点 `catalog` 具备必需工具与专属 Skill 时默认开启 `computer_use`（与 PA 对 `heartbeat`/`cron_scheduling` 的既有默认策略一致，缺少能力时回退关闭不阻断创建）；存量已勾选 `computer_use` 工具的配置（含 `default_discovery`、`explicit_denylist`、`explicit_allowlist` 及重连 `migrateSkills`）全链路零迁移无感兼容。**
- **理由**：
  1. `apps/im-server/src/personal-agent.ts:663-665` 创建新 PA 时本就会显式开启 PA 的 `heartbeat` / `cron_scheduling` 等 `default_on: false` 特性，使其与普通数字员工形成清晰分层（PA 开箱全能、普通数字员工按需授权）。此处只需对 `computer_use` 补上目标节点 `catalog.tools` 与 `catalog.skills` 的可用性守卫：具备 `computer_use` 与 `nano-computer-use` 时通过 `changeCapability` 显式开启并落盘 `features.computer_use = true` + `tool_allowlist += 'computer_use'`；连到尚未升级的旧节点（缺少二者）时保持 `false`，避免写出无效配置导致创建失败。
  2. 保持 `featureDependencies` 中 `computer_use.default_on = false`，可确保：① 所有普通 Global / SingleThread 新建入口（Web / iOS / `agent-creation.ts` / `personal-agent-creation.ts`）自然默认关闭；② 存量未勾选过 `computer_use` 工具的老 PA（`features.computer_use === undefined` 且 `tool_allowlist` 无 `computer_use`）不会在升级后被静默推导出缺工具的半残 Feature 阻塞保存，而曾勾选过 `computer_use` 工具的老 PA 与普通助手自动兼容识别为开启。
  3. 针对存量已勾选 `computer_use` 工具且未保存 `features.computer_use` 的老助手（尤其是 `explicit_allowlist` 缺少新名 `nano-computer-use` 的配置），仅改 `effectiveCapabilityFeatures` 会在 4 个环节断裂，因此设计完整的伴随物化与迁移闭环：
     - **节点重连 `migrateSkills`（`apps/im-server/src/control-routes.ts:507-515`）**：转换 `explicit_allowlist → explicit_denylist` 前，若按原配置判定属于存量隐式启用 `computer_use`（`features?.computer_use === undefined` 且 `tool_allowlist?.includes('computer_use')`），迁移时排除 `'nano-computer-use'` 不写入禁用名单，避免存量助手重连后被静默关闭。
     - **`changeCapability`（TS `capabilities.ts` & iOS `CapabilitySelection.swift`）**：对称沿用 `effectiveSelectedTools` 对 `plugin_management` 的物化范式，新增 `effectiveSelectedSkills(draft, catalog)`：当草稿处于存量隐式开启 `computer_use` 态且处于 `explicit_allowlist` 时，物化 `next.features` 同步补入 `'nano-computer-use'` 到 `next.skills`（除非本次动作就是关闭 `computer_use`），确保编辑任何无关配置（如 `heartbeat`、普通工具/Skill）都不会触发 `required_by_feature` 阻断。
     - **`promptPreview` 与 UI 勾选态（Web `agent-detail-page.tsx` / `SkillSourceSelector` & iOS `AgentModels.swift` / `AgentConfigView.swift`）**：统一使用 `effectiveSelectedSkills`（或等价有效 Skill 投影）组装预览请求与 Skill 选中态，确保老配置预览不抛 `-32602` 且 `nano-computer-use` 正确呈现为已勾选。
- **拒绝备选**：编写一次性数据库/配置文件迁移脚本——仍需处理跨版本节点灰度，且已有 `plugin_management` 零迁移成熟先例。
- **风险**：若老配置既勾选 `computer_use` 工具又显式在 `explicit_denylist` 禁用 `nano-computer-use`，读取态尊重显式禁用不强拉 Feature；一旦用户显式保存 `features.computer_use`，后续严格按显式字段生效。

### 2. 独立 `computer/` 受管目录物理隔离 + 全链路统一门控（真正 0 噪音）
**在 `builtin-skills.ts` 复用现有受众分区机制增设独立受管分区 `computer/`（`~/.nanoassistant/builtin-skills/computer/nano-computer-use/SKILL.md`），并在内部 `skillRoots` 增设 `audience: 'computer_use'`；同时通过统一判定 `isComputerUseSkillActive` 驱动 DSH、外部 CLI、IM 展示/SlashPicker 与 Web/iOS 设置页显隐，且全链路对 `nano-computer-use` 强制 `source === 'builtin'`。**
- **理由**：
  1. **彻底解决 Claude `--add-dir` 与 0 噪音矛盾**：此前若放在 `shared/` 目录，Claude CLI 的 `--add-dir <shared>` 仍可原生扫描该目录，而靠 `Disabled Skills` 软禁令既在 `default_discovery`/空黑名单下不触发，又会向默认关闭 `computer_use` 的 Codex/Antigravity/Claude Worker 注入无谓提示词噪音。改为独立分区 `computer/` 后：
     - `buildCliSkillContext()` 在 `!allowsComputerUseSkill(config)` 时直接跳过 `audience === 'computer_use'` 根目录——**Claude `--add-dir` 不挂载该目录、全部外部 CLI 不扫描该目录、也无需注入任何 `Disabled Skills` 提示词噪音**，实现真正的物理隔离与全引擎 0 噪音；
     - `computer_use` 开启时，该目录自动加入外部 CLI 扫描列表与 Claude `--add-dir`；
     - DSH `skillCatalog()` 正常读取 `computer/` 分区，保证设置页与 `validateCapabilities` 始终能校验 `nano-computer-use` 可用性；
     - `skillCatalog()`、DSH `allowed()` 与外部 CLI `isSkillAllowed(config, name, source)` 均对 `nano-computer-use` 强制 `source === 'builtin'`，彻底杜绝工作区/全局同名副本遮蔽内置版本。
  2. **修复三处客户端/服务端门控漏口**：
     - `apps/im-server/src/agent-settings.ts`（`configurationDisplay`）按 `isComputerUseSkillActive` 过滤 `nano-computer-use`，离线摘要与 iOS「已报告的能力」不再误报其开启；
     - `src/IM/frontend/src/features/settings/agents/capability-editor.tsx`（`skills()`）过滤掉当前被 Feature 门控隐藏的 `nano-computer-use`，防止 `explicit_allowlist` + Feature 关闭态编辑其他 Skill 时误触发启用动作；
     - iOS `AgentConfigView.swift` 的 `disabledSkillsCount`、`AgentSkillsPickerView` 及 `uncataloged` 列表统一按 `resolvedFeatures["computer_use"] == true` 过滤 `nano-computer-use`，开关一次特性后不再误报「已禁用 1 项」。
- **拒绝备选**：将 `nano-computer-use` 留在 `shared/` 仅靠 `Disabled Skills` 软禁令兜底——无法阻断 Claude `--add-dir` 原生目录扫描且引入上下文噪音。

### 3. Web 与 iOS 补齐 `feature.available === false` 不可用展示，明确 Web 配对卡片全宽插槽与 `effectiveFeatures` 显隐判据
**Web `AgentFeatureField` 与 iOS `AgentToolsAndFeaturesView` 统一支持渲染 `feature.available === false` 的明确不可用提示并禁止开启（保留已开启时的关闭能力）；Web 端 `<BrowserPairingSection variant="agent-callout" />` 置于 `.im-settings-features` 两列网格外部下方横跨全宽，且显隐判据使用 `effectiveFeatures.computer_use === true`。**
- **理由**：
  1. 现行 Web `AgentFeatureField` 仅特殊处理 `dreaming.missing_tools`，iOS `AgentToolsAndFeaturesView` 完全忽略 `feature.available`，均无法满足 `spec.md`「节点不支持或能力不可用时的清晰反馈」。统一增加通用 `available === false` 渲染后，无论缺失必需工具还是缺失专属 Skill 均在界面明确标示不可用且阻止勾选开启（若历史配置已误开则允许取消关闭而不锁死）。
  2. `.im-settings-features`（`agent-settings.css:44`）为两列等宽网格，`<BrowserPairingSection variant="agent-callout" />` 含状态栏、说明与两步 Token 表单，必须放在 `AgentFeatureField` 网格外部紧邻下方（横跨行为卡片主内容列全宽），防止桌面端挤压变形。
  3. 显隐判据不能照搬 `HeartbeatCard` 检查原始 `draft.features?.computer_use`，必须判断 `computerUseInFeatures ? effectiveFeatures.computer_use === true : effectiveTools.includes("computer_use")`，才能确保存量已勾选 `computer_use` 工具的老助手在升级打开编辑页时（保存前 `draft.features?.computer_use` 为 `undefined`）也能立刻看到日常 Chrome 配对卡片，同时兼容尚未升级的旧版 Gateway。

### 4. 以精简一等 `nano-computer-use` 取代 `cua-driver`、更新 `install.sh` 触发点并移除 `PATH` 注入旁路
**删除 `packages/personal-assistant/assets/skills/cua-driver/`，新增 `packages/personal-assistant/assets/skills/nano-computer-use/SKILL.md`；更新 `apps/im-server/assets/install.sh:95` 检查 `nano-computer-use/SKILL.md` 触发 macOS `CuaDriver.app` 安装；删除 `apps/node/src/lifecycle.ts:550-555` 的 `PATH` 注入并更新 `desktop-status.ts:25` 权限引导文案与随包手册。**
- **理由**：彻底消除 500KB+ 过时 CLI 文档对模型的误导与旧命令行旁路，同时保障新装 macOS 节点仍正常安装 `CuaDriver.app`、`desktop-status.ts` 权限提示不依赖已移除的短命令 `PATH`（改为优先提示打开 `CuaDriver.app` 或给出完整路径 `/Applications/CuaDriver.app/Contents/MacOS/cua-driver permissions grant`）。

## 接口与数据流

### 1. 共享契约与内部 RPC 接口

- **`packages/product-contracts/src/capabilities.ts`**（iOS `CapabilitySelection.swift` 完整镜像）：
  - `featureDependencies` 新增：
    ```ts
    {key: 'computer_use', default_on: false, requires: {features: [], tools: ['computer_use'], skills: ['nano-computer-use']}}
    ```
  - `effectiveCapabilityFeatures(draft, definitions, catalog)` 新增存量兼容分支（当 `draft.features?.computer_use === undefined`）：
    - `hasTool = draft.tool_allowlist !== undefined && draft.tool_allowlist.includes('computer_use')`
    - `notExplicitlyDenied = skillMode(draft) !== 'explicit_denylist' || !draft.skills?.includes('nano-computer-use')`
    - `toolsAvailable = computerFeature.requires.tools.every(n => catalog.tools?.includes(n) ?? true)`
    - `skillsAvailable = computerFeature.requires.skills.every(n => catalog.skills?.includes(n) ?? true)`
    - `result.computer_use = hasTool && notExplicitlyDenied && toolsAvailable && skillsAvailable`
  - 新增导出辅助函数：
    - `isImplicitLegacyComputerUse(draft, definitions?, catalog?): boolean`：当 `draft.features?.computer_use === undefined` 且上述存量兼容推导为 `true` 时返回 `true`。
    - `effectiveSelectedSkills(draft, catalog?): string[] | undefined`：当 `skillMode(draft) === 'explicit_allowlist'` 且 `isImplicitLegacyComputerUse` 为 `true` 时，返回补入 `'nano-computer-use'` 后的副本（不修改原数组）；其余情况返回 `draft.skills` 原样。
    - `isComputerUseSkillActive(draft, definitions?, catalog?): boolean`：当且仅当 `effectiveCapabilityFeatures(draft, definitions, catalog).computer_use === true` 且（`isImplicitLegacyComputerUse` 或 `skillSelected(draft, 'nano-computer-use')`）时返回 `true`。
  - `changeCapability(draft, action, catalog)`：在构造 `next` 物化 `features` 时，若原草稿 `isImplicitLegacyComputerUse` 为 `true` 且本次动作不是 `{kind: 'feature', name: 'computer_use', enabled: false}`（也不是关闭 `computer_use` 工具），在 `explicit_allowlist` 下同步调用 `effectiveSelectedSkills` 物化 `'nano-computer-use'` 进 `next.skills`，防止无关编辑在 `validateCapabilities(next)` 误报 `required_by_feature`。
  - `validateCapabilities(draft, catalog)`：校验 `{kind: 'skill', name: 'nano-computer-use'}` 时，若 `isImplicitLegacyComputerUse` 为 `true` 则视 `selected` 为 `true`；显式 `features.computer_use === true` 严格执行 `skillSelected`。
- **`packages/product-contracts/src/runtime-control-rpc.ts`**：
  - `skillRoots[].audience` 扩展为 `z.enum(['root_only', 'shared', 'computer_use'])`（仅限 Node ↔ DSH 内部控制通道，不改动 HTTP / iOS 公共协议枚举）。
- **`packages/personal-assistant/src/builtin-skills.ts`**：
  - 导出 `COMPUTER_USE_BUILTIN_SKILLS: ReadonlySet<string> = new Set(['nano-computer-use'])`。
  - `SyncedBuiltinSkills` 新增 `computerDir: string` 与 `computer: string[]`；`syncBuiltinSkills()` 将 `nano-computer-use` 同步至 `<destination>/computer/` 并同步执行 `pruneStaleManagedEntries(computerDir, ...)` 与 `pruneStaleManagedEntries(sharedDir, ...)`（自动清除旧 `shared/cua-driver/`）。

### 2. 配置开关与运行时同步主流程

```mermaid
sequenceDiagram
  actor User as 用户 (Web / Desktop / iOS)
  participant UI as 设置页 (AgentFeatureField / AgentConfigView)
  participant PC as capabilities.ts / CapabilitySelection.swift
  participant IM as IM Server (agent-settings / control-routes / conversation-actions)
  participant Node as Node + DSH (capabilities / cli-skills / agent-config / ComputerHost)

  User->>UI: 开启「电脑操作」Feature 并保存
  UI->>PC: changeCapability({kind:'feature', name:'computer_use', enabled:true})
  PC-->>UI: features.computer_use=true, tool_allowlist+=computer_use, 解除 nano-computer-use 禁用
  UI-->>User: Feature 网格下方全宽呈现 BrowserPairingSection；Skill 列表展示已勾选的 nano-computer-use
  UI->>IM: PATCH Agent config
  IM->>Node: prepare + apply config
  Node->>Node: ToolSelection 启用 computer_use；allowsComputerUseSkill()=true；挂入 computer/ 分区
  Node-->>User: 主 Agent / DSH Worker / 外部 CLI Worker（含 Claude --add-dir）与 SlashPicker 均可发现 nano-computer-use

  User->>UI: 关闭「电脑操作」Feature 并保存
  UI->>PC: changeCapability({kind:'feature', name:'computer_use', enabled:false})
  PC-->>UI: features.computer_use=false, tool_allowlist-=computer_use, 禁用 nano-computer-use
  UI->>IM: PATCH Agent config
  IM->>Node: restrictSelection (立即，仅写收紧为 false 的 features 键) + apply (whenIdle)
  Node->>Node: nanoComputer.revokeAgent() 瞬时断电；allowsComputerUseSkill()=false；invalidateSkills()
  Node-->>User: 主 Agent / 全运行时 Worker（物理排除 computer/ 分区，0 噪音）与 SlashPicker 立刻隐藏工具与 nano-computer-use
```

### 3. Agent Context 设计（Consumer、Lifecycle、Before/After、Interactions、Validation）

本 unit 直接改变模型可见的内置 Skill 集合与指令内容，按 [Nano Agent Context Engineering](../../development/agent-context-engineering.md) 明确上下文契约：

- **Consumers**：
  1. **主 Agent（Global 普通 / PA / SingleThread）**：通过 DSH `FileSystemSkillProvider` 消费 `computer/nano-computer-use/SKILL.md` 的候选条目与按需加载正文，并消费 `computer_use` 工具 schema。
  2. **内置 DSH Worker**：共享 `computer/` 内置分区，受同一 `allowsComputerUseSkill(config)` 过滤。
  3. **外部 CLI Worker（Codex / Claude / Antigravity）**：通过 `buildCliSkillContext()` 消费 `skillRoots` 扫描结果生成的目录与 Claude `--add-dir`。
  4. **IM 聊天用户（SlashPicker）**：通过 `conversation-actions.ts` 获取可用 `/skill` 列表。
- **Context Lifecycle**：
  - **创建 / 启动**：`syncBuiltinSkills()` 原子写入 `~/.nanoassistant/builtin-skills/computer/nano-computer-use/SKILL.md` 并自动清理旧 `shared/cua-driver/`；新建普通助手（Global / SingleThread）默认 `features.computer_use = false`，首轮上下文即不含 `nano-computer-use`；新建个人助手（PA）在目标节点具备电脑操作能力时默认 `features.computer_use = true`，首轮上下文自动包含 `computer_use` 工具与 `nano-computer-use` Skill（用户可随时在设置页关闭）。
  - **选择与物理隔离**：
    - DSH `skillCatalog()` 正常读取 `computer/` 分区并跳过所有非 `builtin` 来源的同名 `nano-computer-use`；
    - DSH `allowed(name, source)` 对 `nano-computer-use` 强制 `source === 'builtin' && allowsComputerUseSkill(config)`；
    - 外部 CLI `buildCliSkillContext()` 直接按 `root.audience !== 'computer_use' || allowsComputerUseSkill(config)` 过滤 `skillRoots`，且 `isSkillAllowed(config, entry.name, entry.source)` 强制 `source === 'builtin' && allowsComputerUseSkill(config)`。Feature 关闭时 `computer/` 目录物理不进入任何外部 CLI 的扫描与 Claude `--add-dir`，也**不**向外部 CLI 注入 `Disabled Skills: nano-computer-use`，实现真正 0 噪音与物理不可加载。
  - **热收紧与关闭撤销**：关闭 `computer_use` 保存时，`agent-config.ts` 的 `restrictSelection(next)` **仅将 `next.features` 中收紧为 `false` 的键写入当前运行中的 `config.features`**（严禁把同次保存中新开启的其他 Feature 提前写入运行中配置），同步收紧 `toolAllowlist` 与 `skillSelection`，立即调用 `nanoComputer.revokeAgent()` 断电并调用 `Skills.invalidateSkills()` 失效目录缓存；同次保存中新增开启的 Feature 仍按既有契约等待 `whenIdle` 后在 `setConfiguration()` 中整体生效。
- **Before / After（模型可见对比）**：
  - **Feature 关闭（普通助手默认态，或手动关闭后）**：
    - *Before*：Skill 候选始终包含 `cua-driver`（描述引导调用 `cua-driver` CLI 操作原生 GUI）；节点 `PATH` 包含 `/Applications/CuaDriver.app/Contents/MacOS`。
    - *After*：主 Agent、DSH Worker、全部外部 CLI Worker 与 SlashPicker 既无 `cua-driver` 也无 `nano-computer-use`（无额外 `Disabled Skills` 提示词噪音，真正的 0 噪音 token）；无 `computer_use` 工具；节点 `PATH` 不含 `CuaDriver.app` 目录。
  - **Feature 开启（新建 PA 默认态，或手动开启后）**：
    - *Before*：Skill 候选仅见 `cua-driver`（12 篇 500KB+ 充满未开放 CLI/脚本命令，浏览器指引埋在二层 `NANO.md`）。
    - *After*：主 Agent 与全运行时 Worker 均可见精简的 `nano-computer-use`（描述同时覆盖网页浏览器与 macOS 原生桌面应用），正文与 `browser.ts`（17 动作）/ `desktop.ts`（11 动作）精确一致，提供高频动作速查表、日常/隔离浏览器规则、配对恢复 `/settings/nodes?pair_browser=1`、窗口消歧、截图回传 `send_message(local_images)` 与一次性系统剪贴板边界。
- **Interactions**：
  - 与 `nanoassistant-docs` 交互：同步更新 `references/skills-tools-memory.md`（内置 Skill 清单、受管分区说明与 Feature 依赖表）及 `references/troubleshooting.md`（新增 `computer_use` / `nano-computer-use` 排障条目），并检视其余 reference 文件确认无旧 `cua-driver` 残留。
  - 与 `feat-882` 交互：`nano-computer-use/SKILL.md` 不硬编码旧 `computer_request_ref` 参数名，也不强依赖 `feat-882` 新增文案，委派参数遵循当轮工具 schema 本身。
- **Validation**：
  - 单测与真实装配快照断言覆盖：① Feature 关闭态下（含新建普通 Global / SingleThread 助手、存量未开启助手与手动关闭后的 PA）主 Agent、DSH Worker、Codex/Claude/Antigravity 外部 CLI Worker（含 Claude `--add-dir` 与完整 `instructionsSuffix` 零 `nano-computer-use` 断言）及 SlashPicker 均不可见且不可加载 `nano-computer-use`，工作区同名目录无法遮蔽；② Feature 开启态下（含新建 PA 默认开启态）四者均可见且加载正文动作名与 `browser.ts`/`desktop.ts` 精确匹配；③ 热收紧瞬间 `restrictSelection` 仅落盘收紧项（不提前泄露同次保存中新开启的其他 Feature）、`allowsComputerUseSkill` 即刻变 `false` 且 `revokeAgent` 立即断电。

## 五端对齐矩阵

| 平台名称 | 处置方式 | 变更内容与验证投影 |
|---|---|---|
| `Web` | `shared` | `i18n/{zh,en}.json` 新增 `feature.computer_use.{label,help}` 及通用 `feature.unavailable` 文案；`agent-behavior-fields.tsx` 支持 `feature.available === false` 明确不可用提示与防误开（允许已开启时关闭）；`agent-detail-page.tsx` 与 `agent-create-page.tsx` 在 `AgentFeatureField` 的 `.im-settings-features` 两列网格**外部下方**横跨全宽渲染 `BrowserPairingSection(variant="agent-callout")`（显隐判据：`computerUseInFeatures ? effectiveFeatures.computer_use === true : effectiveTools.includes("computer_use")`，从原折叠 Tools 下移除）；`SkillSourceSelector`、`capability-editor.tsx`（`skills()`）与 `AgentPromptPreview` 均对齐 `isComputerUseSkillActive` / `effectiveSelectedSkills`；节点「电脑」页配对区不动。由前端单测、构建及 G2 真实界面体验走查验证（投影至 M1 `[reviewer]` 与 `[worker]`）。 |
| `Desktop (macOS)` | `shared` | 主窗口 WebView 共享 Web 前端实现，自动同步「电脑操作」Feature、不可用反馈与全宽就地 Chrome 配对引导；本机卡片原有日常 Chrome 配对条保持不变；本机内嵌 Node 同步移除 `CuaDriver.app` 注入 `PATH`。复用 Web 验证与 Node 生命周期单测。 |
| `Desktop (Windows)` | `shared` | 主窗口 WebView 共享 Web 前端实现，助手设置页同步呈现「电脑操作」Feature 与浏览器配对引导（桌面侧控制继续按既定规则仅限 macOS）。复用 Web 验证。 |
| `iOS` | `native-sync` | `AgentConfigView.swift` 新增 `computer_use` 中英文 Feature 标题/副标题、`AgentToolsAndFeaturesView` 渲染 `feature.available == false` 不可用说明并禁止未开态勾选（允许已开态关闭），并在 `disabledSkillsCount`、`AgentSkillsPickerView` 与 `uncataloged` 中按 `resolvedFeatures["computer_use"] == true` 过滤 `nano-computer-use`；`CapabilitySelection.swift` 镜像实现存量 `tool_allowlist` 兼容推导、`changeCapability` 伴随 Skill 物化与 `effectiveSelectedSkills`；`AgentModels.swift` 预览载荷同步使用 `effectiveSelectedSkills`；若 `packages/product-contracts` 影响 `NativeHTTPValidation.js` 同步重建。由 Swift 单测（`CapabilitySelectionTests.swift`）与 iOS 编译/测试验证（投影至 M1 `[reviewer]` 与 `[worker]`）。 |
| `Node (macOS / Windows / Linux)` | `native-sync` | `apps/node/src/capabilities.ts` 将 `nano-computer-use` 标为 `default_on: false` 并投影 `computer_use` Feature；`apps/node/src/configuration.ts` 挂入 `computer/` 受管分区（`audience: 'computer_use'`）；`apps/node/src/lifecycle.ts` 移除 macOS `PATH` 注入；`apps/im-server/assets/install.sh` 改查 `nano-computer-use/SKILL.md` 安装 `CuaDriver.app`；`apps/im-server/src/{personal-agent.ts,control-routes.ts,agent-settings.ts,conversation-actions.ts}` 完成新建 PA 在节点支持时默认开启 `computer_use`（不支持时安全跳过）、`migrateSkills` 存量兼容、离线摘要过滤与 SlashPicker 过滤；`packages/personal-assistant` 新增 `computer/` 分区并替换 `cua-driver/` 为 `nano-computer-use/SKILL.md`、更新 `nanoassistant-docs`；`packages/dsh-integration` 实现 `allowsComputerUseSkill` 门控、外部 CLI 物理目录隔离、`restrictSelection` 仅写收紧项及 `desktop-status.ts` 提示更新。由全套 Node/PA/IM/DSH 单测与集成测试验证（投影至 M1 `[worker]` 与 `[reviewer]`）。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| **G1（代码、契约与 Context 综合审查）** | 1. `computer_use` Feature 依赖、新建 PA 默认开启（含旧节点缺失能力安全跳过）与普通助手默认关闭、存量兼容全闭环（含 `migrateSkills` / `changeCapability` / `promptPreview` / UI 勾选态）、防误关保护与 TS/iOS 镜像是否完全一致无漂移？<br>2. 主 Agent、DSH Worker、外部 CLI Worker（含 Claude `--add-dir` 与 `computer/` 分区物理隔离 0 噪音）、`skillCatalog` 防工作区遮蔽、SlashPicker 与 `restrictSelection` 热收紧只降不升是否闭合，且 `nano-computer-use/SKILL.md` 正文与 `browser.ts`/`desktop.ts` 精确对齐、全仓无旧 `cua-driver` / `PATH` 旁路残留？<br>3. `install.sh` 触发点、随包手册与两份 `delta-spec` 归并内容是否完整准确？ | `change-code-review` + `agent-context-review`（M1 收口门禁） | 共享 diff、全包单测/集成测试输出、实际出站 Context / `--add-dir` / Skill 目录快照断言、iOS `swift test` 输出、以及 `docs/changes/feat-883-computer-use-feature-and-skill/specs/` 核对。 |
| **G2（前端体验与交互核验）** | Web / Desktop 助手创建与编辑页的「电脑操作」Feature 开关、不可用态清晰反馈、开启后位于两列网格下方横跨全宽的就地 Chrome 配对引导卡片（含存量老配置保存前立即可见与关闭收起过渡）、关闭必需项阻断提示、Skill 列表联动显隐，以及节点「电脑」页原有配对区无回归是否符合直觉？ | `frontend-experience-review`（M1 收口门禁） | 启动隔离本地栈或前端渲染检查真实助手创建/编辑页与电脑详情页（桌面与窄视口），结合前端组件测试与实际截图核验，不触碰生产服务。 |

## 契约层增量 (delta-spec)

- **gateway (`docs/specs/gateway/agent-capabilities.md`)**：对应增量见 [specs/gateway/agent-capabilities.md](specs/gateway/agent-capabilities.md)——更新 `可选的宿主浏览器与桌面控制`（归属 `computer_use` Feature 并完整保留现行仍生效的 Worker 引用绑定与回收契约）、`PA 内置 skill 启动自举` 主段摘要与 `内置 Computer Use Skill` Scenario（增设 `computer/` 独立托管分区以 `nano-computer-use` 取代 `cua-driver`、Feature 关闭物理隐藏且移除 `PATH` 旁路），以及 `Feature SHALL 保证完整依赖并与独立工具行为分离`（补充 `computer_use` 依赖与独立工具边界）。
- **im (`docs/specs/im/agents-nodes.md`)**：对应增量见 [specs/im/agents-nodes.md](specs/im/agents-nodes.md)——更新 `节点拥有者可通过网页引导完成日常 Chrome 配对且凭据不落中心服务`（明确替换原 Scenario 标题，将助手内配对引导由工具区移至「电脑操作」Feature 开启态下方全宽呈现，节点「电脑」页保持不变），并新增助手「电脑操作」Feature 跨端（Web/Desktop/iOS）配置、不可用标示、存量兼容与 Skill 联动展示约定。

## 风险与回退

- **风险 1（旧版 Gateway 混跑）**：IM 前端升级后连到尚未升级的旧版 Node（capabilities 尚未下发 `computer_use` Feature）。
  - **缓解**：前端显隐条件明确为 `computerUseInFeatures ? effectiveFeatures.computer_use === true : effectiveTools.includes("computer_use")`，保证新旧节点混跑与存量配置均零断档。
- **风险 2（工作区同名 `nano-computer-use` 目录试图绕过门控）**：用户在 `<workspace>/.agents/skills/nano-computer-use/` 或 `~/.agents/skills/nano-computer-use/` 放同名目录。
  - **缓解**：DSH `skillCatalog()`、`allowed()` 与外部 CLI `isSkillAllowed()` 均对 `nano-computer-use` 强制校验 `source === 'builtin'`，与 `nano-proactive-care` / `nano-event-source-development` 保持一致。
- **风险 3（与并行 unit `feat-882` / `refactor-881` 合并冲突）**：三者在 `agent-capabilities.md`、`capabilities.ts`、`control-routes.ts` 或 `skills-tools-memory.md` 可能存在邻近行编辑。
  - **缓解**：本 unit 严守最小局部 diff，不改 `delegate_worker` / `ComputerHost` 授权与锁代码、不提前删除 `explicit_allowlist` 整体逻辑，冲突仅限邻近行可机械合并。
- **回退方案**：全变更局限于声明、过滤、UI 呈现与随包静态资源，无破坏性数据库 schema 变更；回退 PR 后 Gateway 启动 `syncBuiltinSkills()` 自动还原 `shared/cua-driver/` 目录，既有配置继续有效。

## 一次性部署迁移

无。原因：① 存量已勾选 `computer_use` 工具的配置通过 `effectiveCapabilityFeatures` / `effectiveSelectedSkills` 与 `migrateSkills` 兼容分支零迁移承接；② Gateway 启动时的 `syncBuiltinSkills()` 内置 `pruneStaleManagedEntries()` 会自动原子清除 `~/.nanoassistant/builtin-skills/shared/cua-driver/` 并写入 `computer/nano-computer-use/`。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离本地 E2E 栈（IM Server + Gateway + Web IM，用于 G2 真实页面走查） | `./scripts/e2e-down.sh` | `./scripts/e2e-up.sh` | `curl -fsS http://127.0.0.1:<e2e_im_port>/health`（按 `./scripts/e2e-up.sh` 输出端口） |

**Review 驱动方式**：
- G1 审查以全仓受影响包的单元测试/集成测试、真实装配 Context / `--add-dir` / Skill 目录快照断言、`pnpm build`、iOS `swift test`、契约检查与文档检查为主要证据，无需长驻服务；
- G2 审查可在工作树内启动隔离前端/E2E 栈检查助手新建页、助手编辑页与电脑详情页（桌面与窄视口）的实际渲染与交互，完成后立即用 `./scripts/e2e-down.sh` 回收临时进程。

**验收前置**：无外部账号、生产节点或额外外部依赖；本机常规 Node/pnpm/Swift 工具链即可。

## Changelog

- **2026-12-07 (Rebase onto `origin/develop` `ac44fac3f` / `refactor-881-skill-denylist-only`)**：`origin/develop` 已将全仓 Skill 选择收口为单一 `explicit_denylist` 模型并移除 `explicit_allowlist`、`default_discovery` 与 `POST /im/v1/agents/:id/skills/migrate`。实施阶段据此移除 `effectiveSelectedSkills` 与 `migrateSkills` 历史白名单兼容分支，保留 `isImplicitLegacyComputerUse`（针对 `features.computer_use === undefined && tool_allowlist.includes('computer_use') && !skills.includes('nano-computer-use')` 的零迁移存量推导）与 `isComputerUseSkillActive`（Feature 强门控）；同时在 `packages/dsh-integration/src/local-workers/cli-skills.ts` 中对活跃核心 Skill（`nano-computer-use`）排在大量 `lark-*` 之前，避免 8 KiB 目录预算下被截断。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | `computer_use` Feature 化、专属 `nano-computer-use` Skill 物理隔离替换与五端对齐 | 无 | — | `packages/product-contracts/src/{index.ts,capabilities.ts,runtime-control-rpc.ts}`、`packages/personal-assistant/{src/builtin-skills.ts,assets/skills/{cua-driver -> nano-computer-use,nanoassistant-docs}}`、`apps/node/src/{capabilities.ts,configuration.ts,lifecycle.ts}`、`apps/im-server/{src/{personal-agent.ts,control-routes.ts,agent-settings.ts,conversation-actions.ts},assets/install.sh}`、`packages/dsh-integration/src/{capabilities.ts,capability-state.ts,agent-config.ts,computer/desktop-status.ts,local-workers/cli-skills.ts}`、`src/IM/frontend/src/{i18n,features/settings/agents/{agent-behavior-fields.tsx,agent-detail-page.tsx,agent-create-page.tsx,capability-editor.tsx,skill-source-selector.tsx}}`、`src/IM/ios/NanoIM/Features/Agents/{AgentConfigView.swift,AgentModels.swift,CapabilitySelection.swift}`、对应测试与手册/文档 | **[reviewer]** ① Web/Desktop 与 iOS 新建普通助手（Global / SingleThread）与未启用存量助手的 Features 列表均展示默认关闭的「电脑操作」，新建个人助手（PA）在节点支持时默认开启（节点缺少必需工具或 Skill 时保持关闭不阻断创建），节点缺少必需工具或 Skill 时设置页明确标示不可用并阻止开启（已开态允许关闭）；开启后自动联动启用电脑操作工具与 `nano-computer-use` Skill，Web/Desktop 在 `.im-settings-features` 两列网格下方横跨全宽就地显示日常 Chrome 配对引导卡片（节点「电脑」页既有配对区无回归），开启态单独关闭必需工具或 Skill 被阻断并给出清晰提示，关闭 Feature 后工具、Skill 与卡片一并撤回（iOS 不误报禁用计数）；② 存量已勾选 `computer_use` 工具的老配置（含默认/黑名单/历史白名单及重连 `migrateSkills` 迁移）升级后自动识别为「电脑操作」开启、保存前即可见就地配对卡片、预览与任意无关编辑不被阻塞；③ 节点刷新后不再存在内置 `cua-driver`，Feature 关闭时主助手、DSH Worker、全部外部 CLI Worker（含 Claude `--add-dir` 物理不含 `computer/` 分区且 0 噪音提示）与聊天 SlashPicker 均不可见/不可加载 `nano-computer-use`（且工作区同名目录无法遮蔽），Feature 开启时均可见并加载与实际工具动作精确一致的浏览器+桌面精简指导；④ 节点启动不再向通用命令路径注入桌面驱动目录，受控桌面操作正常，随包产品手册（含排障表）与两份 delta-spec 一致。<br>**[worker]** 上述五端改动与新增/更新单测全部通过（覆盖 `product-contracts` 存量兼容/伴随物化/门控、`im-server` 新建 PA 节点支持默认开启与缺能力安全跳过/`migrateSkills` 保活/离线摘要/SlashPicker、`dsh-integration` 主 Agent/DSH Worker/外部 CLI Worker 物理分区隔离与 `restrictSelection` 只降不升、`apps/node` capabilities/configuration/lifecycle/installer、`personal-assistant` `computer/` 分区同步与旧 `shared/cua-driver` 自动清理、Web 前端组件测试、iOS `CapabilitySelectionTests`）；`pnpm build`、iOS 测试、`pytest tests/contract/test_runtime_dependency_contract.py`、`python3 scripts/docs_check.py`（本 unit 零新增文档错误，区分仓基线既有的 5 个无关研究断链）与 `python3 scripts/check_platform_parity.py` 全部通过；完成 G1 与 G2 审查并收口 `review.md`。 |
