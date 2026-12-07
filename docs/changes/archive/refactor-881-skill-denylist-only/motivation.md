# refactor-881: 彻底清理 Skill 白名单残留并收口为单一黑名单模型

## Relations

- Related: `refactor-593-skill-denylist`, `feat-880-agent-home-and-worker-parity`

## 原始诉求

用户原话：

> “我想问，什么时候会使用explicit_allowlist？？我记得我设计中就是黑名单设计吧”
> “还记得为啥要用黑名单吗”
> “那你开个unit把这个白名单相关的问题清理干净吧。不用兼容历史老数据了，又历史老数据做一次性迁移就行。”

触发背景参考：对话 `[主 Agent 与 Worker 协作边界]` 核对 `feat-880`（PR #656）中外部 CLI Worker Skill 注入逻辑（`packages/dsh-integration/src/local-workers/cli-skills.ts`）时，暴露出 `explicit_allowlist` 仍在协议与运行时中残留，且在外部 CLI 侧未对齐限制语义；进一步排查发现产品层早已改为黑名单制，但多处代码、默认值、在线迁移接口与文档仍背着历史白名单包袱。

## 澄清记录

- Q1: 本次重构清理 Skill 白名单（不动 `tool_allowlist` 工具白名单），范围收口到哪一步？
  - 选项 A（推荐）：彻底收口为单一黑名单模型——移除 `explicit_allowlist`、语义等价的 `default_discovery` 分支以及在线 `migrateSkills` 自动迁移，统一用禁用名单（空数组即默认全部可用）；历史老数据改由本次一次性部署迁移处理，并同步修正 PA 聊天创建默认值、文档契约与内置手册。
  - 选项 B：仅移除 `explicit_allowlist`，保留 `default_discovery` 枚举、`skills_selection_mode` 多模式结构与在线 `migrateSkills` 兜底。
  A: 选择方案 A（彻底收口为单一黑名单模型）。

## 现状痛点

`refactor-593-skill-denylist` 已将产品交互确立为黑名单制（新 Skill 放入目录默认可用，只持久化用户明确关闭的禁用项），但为了兼容历史白名单配置，当前系统同时维持了 `explicit_allowlist`、`default_discovery`、`explicit_denylist` 三套模式及一套运行时在线迁移链路，导致多处行为分叉与维护负担：

1. **PA 聊天创建新 Agent 仍在产出白名单配置**：`apps/im-server/src/personal-agent-creation.ts` 在 `action="options"` 返回的 `defaults` 中仍写死 `skills_selection_mode: 'explicit_allowlist'` 并把当前 `default_on` Skill 列表物化为白名单。通过 PA 对话新建的 Agent 在下次节点重连触发迁移前处于白名单模式，新装或新复制的 Skill 默认不可用，违背 `refactor-593` 既定体验。
2. **三模式分支散落在全栈各端，持续滋生边角缺陷**：
   - `packages/product-contracts`、`apps/im-server`、`apps/node`、`packages/dsh-integration`、Web IM（`src/IM/frontend`）与原生 iOS（`src/IM/ios`）都必须反复分支处理 `explicit_allowlist` / `default_discovery` / `explicit_denylist` 以及缺失 mode 时的“非空按白名单、空按默认发现”推断。
   - 例如 `feat-880` 新增的外部 CLI Worker Skill 注入（`packages/dsh-integration/src/local-workers/cli-skills.ts`）只针对 `explicit_denylist` 注入了 `Disabled Skills` 提示词软禁令，未处理 `explicit_allowlist`，导致多模式下的运行时语义割裂。
   - 评测 harness（`packages/dsh-integration/src/evaluation.ts`）与部分旧前端/服务端默认值（如 `apps/im-server/src/control-routes.ts`、`src/IM/frontend/src/features/settings/agents/im-agent-config-api.ts`）仍默认回退到 `explicit_allowlist`。
3. **冗余的运行时在线迁移链路常驻主路径**：`apps/node/src/main.ts`、`packages/personal-assistant/src/knowledge.ts` 与 `apps/im-server/src/control-routes.ts` 维护着 `POST .../skills/migrate` 在线迁移流程（每次节点启动恢复都遍历非 PA Agent 检查模式，而 PA 自身又跳过了该迁移，形成永久特例）。
4. **现行契约文档与内置用户手册残留过时的白名单描述**：
   - `docs/specs/gateway/agent-capabilities.md` 仍保留多条飞书绑定 Agent 在 `explicit_allowlist` 与 `default_discovery` 下物化/补齐 Lark bundle 的旧场景，且写明缺失 mode 时按白名单兼容。
   - `docs/specs/im/agents-nodes.md` 仍保留“尚未迁移的 `default_discovery` / `explicit_allowlist` 按既有语义读取，认证节点上线后迁移”的兼容契约。
   - 随包内置手册 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/skills-tools-memory.md` 仍写着“升级不会静默改写已有 Agent 的非空显式 skill 选择；新增可选 skill 需由用户手动开启”，与当前“新 Skill 默认启用”的产品事实直接矛盾。

## 目标状态

1. **单一黑名单语义**：产品全栈仅保留“禁用名单”一种 Skill 选择语义——空禁用名单即默认发现并启用全部可用 Skill，非空列表表示用户明确禁用的 Skill 名称。彻底移除 `explicit_allowlist` 以及与空禁用名单语义完全等价的 `default_discovery` 分支。
2. **全入口一致**：Web 端创建/编辑、iOS 端创建/编辑、PA 聊天创建独立 Agent（`agent_creation`）、PA 自身初始化、节点静态/运行态配置、DSH 与外部 CLI Worker 均统一按禁用名单生效，不再出现任何新路径产出白名单。
3. **移除运行时长期兼容与在线迁移**：下线运行时的 `migrateSkills` 自动迁移接口与各处缺失 mode 时的历史白名单推断分支；存量环境（含历史普通 Agent 与 PA）中若仍有旧模式记录，统一通过本 unit 配套的一次性部署迁移（`deployment-prompt.md`）在升级部署时一次性转换为禁用名单。
4. **契约与内置手册同步**：更新 Gateway / IM current specs 与随包 `nanoassistant-docs`，清除过时的白名单/手动开启新 Skill 说明，使文档与单一黑名单现实一致。

## 用户侧验收标准（不变性）

**既有行为快照（回归基线）**：当前用户在 Web 或 iOS 配置页查看 Agent 的 Skills 时，勾选表示启用、取消勾选表示禁用，页面提示新 Skill 默认启用；新建 Agent 默认不禁用任何 Skill（除非用户主动取消或按 Feature 联动调整）；在 Workspace、全局或兼容目录新增/复制 Skill 后无需手工勾选即可发现和使用，而用户明确取消的 Skill 在刷新、重开设置页、重启、内置资源刷新或聊天下轮回复与 SlashPicker 中保持禁用；离线时设置页保持只读且不误判或丢弃已保存禁用项；工具白名单（`tool_allowlist`）和 Feature 依赖约束不受影响。同时，通过 PA 对话创建的独立 Agent 应与页面创建的 Agent 行为一致，默认按黑名单工作而非锁定为白名单。

### Requirement: 新建与编辑 Agent 统一按禁用名单管理 Skills

#### Scenario: 通过页面创建或编辑 Agent 并关闭部分 Skill
- **WHEN** 用户在 Web 或 iOS 创建 Agent，或在已有 Agent 的设置页取消勾选部分或全部 Skill 并保存
- **THEN** 已取消的 Skill 显示为未启用且在刷新、重新打开设置页与后续聊天中保持禁用；未被取消的 Skill 保持启用
- **AND** 若某已禁用 Skill 的文件暂时从目录移除，保存其他配置时该禁用记录不被丢弃，文件恢复后仍保持禁用
- **AND** 开启某个依赖特定 Skill 的 Feature 时，对应的必需 Skill 保持受保护无法误关；工具白名单与 Feature 开关行为与变更前一致

#### Scenario: 通过 PA 对话创建的独立 Agent 默认采用黑名单行为
- **WHEN** 主人让 PA 通过对话创建一个新的独立 Agent（采用默认能力配置）
- **THEN** 创建完成后该 Agent 默认可使用所有可用 Skill；此后在其工作区或全局目录新增或复制新 Skill 时，下一轮无需手工勾选即可直接发现并使用
- **AND** 用户后续在设置页关闭某项 Skill 时，其余已启用项与新增 Skill 仍默认可用

### Requirement: Skill 发现与禁用在主 Agent、Worker 及聊天入口一致生效

#### Scenario: 新增或导入 Skill 立即默认可用
- **GIVEN** 某 Agent 未将某新 Skill 名称列入禁用名单
- **WHEN** 用户或 Agent 在该 Agent 可访问的 Workspace 或全局 Skill 目录新增或复制一个有效 Skill
- **THEN** 无需手动去设置页勾选，也无需重启服务，主 Agent 与派发出的 Worker（含 DSH 与外部 CLI）在后续轮次均可发现并使用该 Skill

#### Scenario: 已禁用 Skill 在聊天候选与执行链路中一致排除
- **GIVEN** 用户在设置页禁用了某项或全部当前 Skill 并保存成功
- **WHEN** 用户立刻回到聊天打开斜杠命令候选（SlashPicker），或发起新一轮对话触发主 Agent 或外部 CLI Worker 执行
- **THEN** 已禁用的 Skill 立即从聊天候选中消失，且主 Agent 与 Worker 均不会加载或遵循被禁用的 Skill

### Requirement: 飞书绑定、内置 Skill 刷新与离线查看保持既有稳定性

#### Scenario: 内置 Skill 刷新与飞书绑定不覆盖用户已保存的禁用选择
- **GIVEN** 某普通 Agent 或绑定飞书渠道的 Agent 已关闭部分内置或业务 Skill
- **WHEN** 节点重启刷新随包内置 Skill、重新连接 IM，或调和飞书渠道绑定
- **THEN** 用户原先关闭的 Skill 保持禁用，未被关闭的内置与飞书 Skill 仍可正常发现，不因刷新或重连而重置或物化白名单

#### Scenario: 节点离线时只读查看保留已保存配置
- **GIVEN** 某 Agent 所在节点当前离线
- **WHEN** 用户在设置页查看该 Agent 的 Skills 配置
- **THEN** 页面保持只读并如实展示已保存的禁用状态与未知发现态，不误报错误、不自动改写或丢失已有禁用项

### Requirement: 历史存量配置经一次性迁移后开关状态保真

#### Scenario: 旧模式存量 Agent 在升级迁移后行为保真
- **GIVEN** 升级前生产或已有环境中存在尚未转换的旧模式（含白名单或默认发现）Agent 配置（含普通 Agent 与 PA）
- **WHEN** 按本次升级配套的一次性部署迁移完成数据转换并启动新版本
- **THEN** 迁移前原本处于启用和关闭状态的既有 Skill 在迁移后保持一致
- **AND** 迁移后该 Agent 彻底转入黑名单语义，后续新增或随版本新增的 Skill 默认可用，不再依赖运行时在线迁移

## 影响范围

**纳入范围：**
- 共享契约与校验：`packages/product-contracts`（配置归一化、Capability 依赖计算、Node/IM/Runtime RPC 与 HTTP schema，移除在线 `migrateSkills` 契约）
- IM 服务端：`apps/im-server`（配置存储与读写、设置读取、`personal-agent-creation.ts` 创建默认配置、`personal-agent.ts`、聊天斜杠候选、下线 `POST .../skills/migrate` 路由）
- 节点与运行时：`apps/node`、`packages/personal-assistant`、`packages/dsh-integration`（配置装配、原生 Skill provider 过滤、实时收窄 `restrictSelection`、外部 CLI Skill 上下文、评测 harness、移除 `knowledge.ts` / `main.ts` 在线 `migrateSkills` 调度）
- 多端客户端：Web IM（`src/IM/frontend`，含 Desktop 共享 WebView）与原生 iOS（`src/IM/ios`）
- 契约与随包内置手册：`docs/specs/gateway/agent-capabilities.md`、`docs/specs/im/agents-nodes.md`、`packages/personal-assistant/assets/skills/nanoassistant-docs/references/skills-tools-memory.md`（并核对 `nano-agent-creation` 等关联内置 Skill）
- 一次性部署迁移文档：`docs/changes/refactor-881-skill-denylist-only/deployment-prompt.md`（在 design 阶段产出具体方案）

**明确非目标（不纳入本 unit）：**
- **工具白名单（`tool_allowlist`）**与 Feature 依赖机制完全保持不变，不改为黑名单。
- 外部 CLI Worker 中 `skill-creator` 可见性与 `.claude/skills/` 只读兼容目录索引的发现差异属于独立的 Skill 发现对齐议题，不混入本次清理。
- 不保留运行时向后兼容旧 `explicit_allowlist` 配置的长期兜底代码。

## 迁移与回滚策略

- **一次性历史数据迁移**：不依赖运行时启动迁移代码；在 design 阶段配套编写 `deployment-prompt.md`，明确停服/备份、将现网 IM 数据库（`agent_profiles`）及节点本地配置中仍处于 `explicit_allowlist` 或 `default_discovery`（含缺失 mode）的存量记录一次性转换为纯禁用名单（老白名单按目标节点当前实际 Skill 候选求补集，老默认发现与空记录置为空禁用列表 `[]`）、以及核验与防重复执行判据。
- **行为不变保证**：迁移前已完成转换的现网黑名单 Agent 数据保持原样；迁移后老白名单 Agent 的既有启用/禁用集合与升级前等价；全链路补充单元测试、契约测试与多端一致性测试验证单一黑名单下的创建、编辑、刷新、离线只读、SlashPicker、DSH 与外部 CLI Worker 行为。
- **回滚策略**：部署迁移前必须完整备份 IM SQLite 数据库与各节点本地配置文件；若升级验证异常，可通过回切旧版本二进制并恢复升级前备份回滚，不依赖新旧版本混跑双写。
