# feat-873: PA 默认国内生活生态入口 Skill（纯目录分层披露与官方原生执行）— 技术方案

> 对齐: [spec.md](spec.md) v1

## Changelog

<!-- design 阶段保持空；仅实施阶段发现 design 需变更并影响后续里程碑时追加。 -->

## 现状分析

### 涉及范围

- **PA 专属随包内置 Skill 资产（`packages/personal-assistant/assets/personal-skills/`）**：
  - 新增 `nano-pa-ecosystem/SKILL.md`（极轻主目录索引，负责意图路由、五态如实披露规则、按需加载单家指引与旅行双源择一规则）。
  - 新增 `nano-pa-ecosystem/references/` 下的 6 份官方能力与按需接通指引（`amap.md`、`fliggy.md`、`ctrip.md`、`douyin.md`、`didi.md`、`meituan-paotui.md`），每份文档均严格遵循各家官方原生接入方式（官方 MCP 经 `feat-892` 的 `external_credential` + `dynamic_mcp` 动态挂载；官方 CLI 经原生命令执行并按需复用 `feat-892` 受控凭据交付或官方扫码）。
  - 移除独立重复的 `packages/personal-assistant/assets/personal-skills/tripai-skill/`（将其原版能力与已有本地凭证复用指引收敛进 `nano-pa-ecosystem/references/ctrip.md`）。
- **内置 Skill 同步与能力过滤（`packages/personal-assistant/src/builtin-skills.ts`、`apps/node/src/capabilities.ts`、`packages/dsh-integration/src/capabilities.ts`）**：
  - 确保 `nano-pa-ecosystem` 仅位于 `personal/` 随包内置 Skill 目录、默认仅对 PA 开启、非 PA Agent 不可默认启用，且完整尊重用户在 PA 配置中的显式禁用名单（denylist）。
- **随包产品手册同步（`packages/personal-assistant/assets/skills/nanoassistant-docs/references/skills-tools-memory.md`）**：
  - 同步说明 PA 默认携带的 `nano-pa-ecosystem` 目录 Skill（替换旧 `tripai-skill` 描述），明确零预装、分层披露、官方原生执行与保留 `nano-social-tools` 单链接抖音工具的边界。
- **不涉及范围**：
  - 不修改 Web / Desktop / iOS 前端或客户端代码；
  - **绝不新增或保留 `pa_ecosystem` 工具、自定义业务 adapter、`EcosystemAuthOutbox` 或 `pa_ecosystem_auth_sessions` 表**。

### 既有约束

- **强依赖 `feat-892`**：本 unit 在同一 worktree 的 `feat-892` 之后实施，直接依赖 `feat-892` 交付的 `external_credential` 与 `dynamic_mcp` 通用基础设施完成需 Key 的官方 MCP 动态挂载（高德、滴滴）与受控 CLI 凭据交付（携程）。
- **保留既有独立能力**：`packages/dsh-integration/src/assets/social-tools.ts`（`read_douyin_video`、`download_douyin_video`）继续独立承接单条公开抖音链接元数据读取与显式下载，不被 `nano-pa-ecosystem` 中的抖音官方搜索 CLI 替换。
- **内置 Skill 同步与 Context 约束**：遵循 `docs/development/change-workflow.md` 的「随包内置 Skill 同步」和 `docs/development/agent-context-engineering.md`，须经独立 `agent-context-review` 验证主目录 token 体量克制、分层披露有效、不会误导模型调用不存在的工具或编造已就绪状态。

### 可复用能力

- **复用 `feat-892` 全部底层能力**：高德官方 MCP、滴滴官方 MCP 等直接通过 `dynamic_mcp` + `external_credential` 挂载和验通；携程问道等需 Key 的官方接口/CLI 直接复用 `external_credential` 受控交付（并先检测复用本机既有有效凭证）；飞猪 FlyAI、抖音官方 CLI、美团跑腿直接由 PA 走官方 CLI + 既有终端工具审批执行。
- **复用现有 PA 专属 Skill 分发机制**：`packages/personal-assistant/src/builtin-skills.ts` 已具备 `assets/personal-skills/` → `personal/` 目录同步机制，`apps/node/src/capabilities.ts` 与 `packages/dsh-integration/src/capabilities.ts` 已具备 PA 默认开启与显式禁用名单（`explicit_denylist`）过滤，可直接复用。

### 相关历史

- `feat-708-ctrip-skill`：首次将原版携程问道 `tripai-skill` 作为 PA 专属随包 Skill 接入。本 unit 将其收敛入 `nano-pa-ecosystem` 统一目录并移除重复独立 Skill，保留原有本地有效凭证优先复用语义。
- `feat-873` 旧本地草案分支：此前错误包装了 `pa_ecosystem` 业务转发工具及 6 家硬编码 adapter；本设计彻底废除该方向，回归用户原意「纯目录分层披露 + 按官方原本的做法执行」。

## 架构总览

```mermaid
flowchart LR
  User["PA 主人自然语言需求"] --> Index["nano-pa-ecosystem/SKILL.md<br/>极轻主目录（默认仅 PA 可见）"]
  Index -- "按需 read 单家指引" --> RefMCP["MCP 类官方入口<br/>高德地图 / 滴滴"]
  Index -- "按需 read 单家指引" --> RefCLI["CLI 类官方入口<br/>飞猪 / 携程 / 抖音 / 美团跑腿"]

  RefMCP --> Feat892MCP["feat-892: external_credential + dynamic_mcp<br/>缺 Key 弹统一卡片 → 热挂官方 MCP"]
  Feat892MCP --> NativeMCP["PA 直接调用官方原生 mcp__* 工具"]

  RefCLI --> NativeCLI["PA 按官方原生 CLI 执行<br/>免 Key 直跑 / 缺 Key 复用 feat-892 卡片 / 官方扫码"]
  NativeCLI --> Existing["既有能力保持独立<br/>nano-social-tools 单链抖音读取与下载"]
```

- **Before**：PA 仅默认带独立的 `tripai-skill`，无统一国内生活生态目录；若要使用高德/飞猪/抖音/滴滴/美团需用户手动找文档、配 Key 或预装一堆工具。
- **After**：PA 默认只携带一个极轻的 `nano-pa-ecosystem` 目录 Skill（零预装、零常驻第三方工具 schema），聊到哪家才按需读哪家指引并走官方原生 MCP/CLI 执行。

## 关键决策

### 1. 彻底零业务封装：Skill 仅做「轻量索引 + 单家官方操作手册」，全部执行走官方原生协议

- **决策**：不在 `packages/dsh-integration` 或 `apps/node` 新增任何生态专用工具、业务 adapter 或状态机；`nano-pa-ecosystem` 完全以 `SKILL.md` + 6 个独立 `references/<provider>.md` 文件组成。
- **理由**：彻底消除 Nano 替第三方维护操作名/参数的负担，上游官方 MCP 或 CLI 新增能力时 PA 立刻原生可用；同时把默认注入 PA 的上下文体量压到最低。
- **拒绝备选**：为 6 家各写 TypeScript adapter 并挂在 `pa_ecosystem` 下（已被用户在 2026-12-08 明确否决）。

### 2. 六家官方入口全部按官方原生路径分类指引，诚实标注就绪五态与前提限制

- **决策**：每份 `references/<provider>.md` 统一采用精炼结构：适用场景、原生形态（官方 MCP / 官方 CLI）、前置检查（优先复用本机已有有效凭证/组件）、缺失接通步骤（MCP 调 `feat-892` 的 `external_credential` + `dynamic_mcp`；CLI 按官方命令安装与执行，需 Key 调 `feat-892` 受控交付，需扫码按官方登录并事先告知限制）、官方下单/确认边界（遵循官方实际能力与既有审批，不额外造交易流程）。
  - **高德地图（`amap.md`）**：官方 Streamable HTTP MCP（`https://mcp.amap.com/mcp?key=${slot:api_key}`），通过 `feat-892` 动态挂载后直接调用高德原生工具（天气、路线、周边等）。
  - **飞猪 FlyAI（`fliggy.md`）**：官方 `flyai` CLI，优先走官方免 Key 公开查询命令，预订沿用官方链接/流程；与携程按需择一。
  - **携程问道（`ctrip.md`）**：收敛原 `tripai-skill`，优先检测复用节点已有有效个人携程凭证（如本机已有原版配置），缺失时走 `feat-892` 受控 CLI 凭据卡片交付，遵循携程官方接口/脚本与返回入口；与飞猪按需择一。
  - **抖音官方 CLI（`douyin.md`）**：官方 `douyin-open-cli` 关键词视频检索与官方文本/原链读取；明确扫码前必告事项（个人账号、1 天有效期、Linux arm64 不支持扫码、默认权限偏宽、不保证完整逐字稿且不下载视频），明确单条公开链接仍交既有 `nano-social-tools`。
  - **滴滴（`didi.md`）**：按滴滴官方 `didi-ride-skill` / 官方 MCP 指引接通与执行，复用 `feat-892` 动态 MCP 与统一凭据卡片；官方支持估价与叫车即沿用官方确认流程。
  - **美团跑腿（`meituan-paotui.md`）**：按美团跑腿官方 `MT-Paotui-For-Client` CLI 与账号授权指引执行，明确仅覆盖跑腿、不冒充通用外卖或点评；官方支持预览/发单即沿用官方确认与支付跳转。
- **理由**：把每家真实约束（而非理想化假设）直接写进按需加载的 reference，避免模型把未授权入口吹嘘成已可用，也避免平时对话被长篇说明污染。

### 3. 收敛原版 `tripai-skill` 并保持向后平滑：删除重复随包 Skill，保留本机既有有效携程凭证复用

- **决策**：从 `packages/personal-assistant/assets/personal-skills/` 移除独立 `tripai-skill/` 目录，在 `nano-pa-ecosystem/references/ctrip.md` 中承接其全部官方能力，并明确指导 PA 首次命中携程时优先检查节点是否已存在有效旧版个人携程凭证（只读检查是否存在有效凭证状态，不将明文回显到聊天/上下文）。
- **理由**：满足 `spec.md` 中「默认 PA 不同时暴露重复冲突的多套携程入口，且优先复用已有有效凭证」的要求，且同步清理 `builtin-skills.ts` 同步目标中的旧随包条目，防止残留过期文件。

## 接口与数据流

本 unit 不新增 HTTP / WS / RPC / DB 契约，完全复用既有 Skill 同步链路与 `feat-892` 的 `external_credential` / `dynamic_mcp` 契约：

- **文件落点**：
  - `packages/personal-assistant/assets/personal-skills/nano-pa-ecosystem/SKILL.md`
  - `packages/personal-assistant/assets/personal-skills/nano-pa-ecosystem/references/{amap,fliggy,ctrip,douyin,didi,meituan-paotui}.md`
  - 删除 `packages/personal-assistant/assets/personal-skills/tripai-skill/`（同步清理 `syncBuiltinSkills` 对 `personal/` 目标目录的陈旧随包目录清理，确保升级节点不残留重复 `tripai-skill`）。
- **模型上下文影响与生命周期（Agent Context Engineering）**：
  - **Consumer**：仅 PA 根会话默认启用（`personal/` 目录，不暴露给普通 Agent，也不在日常非生活对话中展开子指引）。
  - **Context Lifecycle**：
    - 常驻目录体量：`SKILL.md` 保持精简（仅 1 行简述 + 6 行能力索引表 + 核心规则），平时只占目录摘要；
    - 按需展开：仅当用户请求命中某一家时，模型通过 `read` 加载对应的单个 `references/<provider>.md`；
    - 反漂移规则：明确在 `SKILL.md` 中要求模型如实区分五类就绪状态、严禁编造已接通、严禁引导用户在聊天里粘贴明文 Key、严禁替用户安装非官方社区包，并提醒 PA 根会话直接调用 `external_credential` / `dynamic_mcp`（不要把需要根凭据/动态 MCP 的任务误派给没有这两个工具的子 Worker）。
  - **Validation**：通过隔离 PA 真实模型测试验证：① 日常对话不触发加载；② 命中高德时仅读 `amap.md` 并调用 `feat-892` 动态挂载高德官方 MCP；③ 命中飞猪时仅读 `fliggy.md` 并直接跑官方 `flyai` CLI 返回真实公开结果；④ 普通 Agent 能力目录中不默认包含 `nano-pa-ecosystem`；⑤ 显式禁用后不再触发。

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
|---|---|---|---|
| `Web` | `platform-exempt` | 仅交付 PA 内置目录 Skill 资产与节点侧能力目录归属，不新增或修改 Web 前端界面与共享客户端契约（受保护凭据卡片由 `feat-892` 负责） | 无 |
| `Desktop (macOS)` | `platform-exempt` | 同 Web，无桌面端代码或界面变更 | 无 |
| `Desktop (Windows)` | `platform-exempt` | 同 Web，无桌面端代码或界面变更 | 无 |
| `iOS` | `platform-exempt` | 同 Web，无原生 iOS 代码或界面变更（凭据卡片由 `feat-892` 负责） | 无 |
| `Node (macOS / Windows / Linux)` | `native-sync` | `packages/personal-assistant/assets/personal-skills/nano-pa-ecosystem/**`、`packages/personal-assistant/src/builtin-skills.ts`、`apps/node/src/capabilities.ts` 确保 `nano-pa-ecosystem` 仅默认同步并暴露给 PA、自动清理被收敛的旧随包 `tripai-skill`，跨三系统一致 | `packages/personal-assistant` + `apps/node` 能力过滤与内置 Skill 同步测试 + 隔离 PA 真实模型验证 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| **组 1：Skill 资产、能力隔离与 Context 审查** | `nano-pa-ecosystem` 主目录与 6 份 reference 是否忠实于官方原生路径、无任何残留 `pa_ecosystem` 引用、token 体量克制、五态如实披露与防误派规则清晰；`tripai-skill` 是否干净收敛；非 PA 默认不启用、PA 显式禁用生效、`nano-social-tools` 独立保留；`nanoassistant-docs` 是否同步更新 | `change-code-review` + `agent-context-review`（合并同一独立审查者，M1 实现完成后） | 核对 diff、Skill 全文、能力目录与同步单测、以及 `docs_check.py` |
| **组 2：真实 PA 对话端到端生态验证** | 在与 `feat-892` 共享的隔离真实栈上，PA 能否完成：① 日常对话零打扰；② 飞猪 FlyAI 免 Key 真实公开查询（原生 CLI）；③ 高德地图经 `feat-892` 受保护卡片动态挂载官方 MCP 并自动续办返回真实天气/路线；④ 未覆盖领域（如通用外卖/社区 12306）诚实拒答且不装非官方包；⑤ 其余四家（携程/抖音/滴滴/美团跑腿）分层披露指引、既有权限/阻塞提示准确且不产生未授权真实履约 | `product-journey-review`（可与 `feat-892` 组 2 复用同一隔离运行栈，M1 实现完成后） | 复用 `./scripts/e2e-up.sh` 隔离 PA 栈 + 真实模型 + 飞猪官方 CLI 免 Key 实测 + 高德官方 MCP 实测 + 对话轨迹与截图证据 |

## 契约层增量 (delta-spec)

- **Gateway Agent Capabilities**：[`specs/gateway/agent-capabilities.md`](specs/gateway/agent-capabilities.md) — 将原「携程问道 Skill 随安装版本仅向 PA 默认提供」演进收敛为「PA 默认提供轻量国内生活生态入口 Skill（`nano-pa-ecosystem`），按需分层披露并按官方原生路径执行（复用 `feat-892` 通用凭据与动态 MCP），非 PA 不默认启用，保留 `nano-social-tools` 独立单链接职责」。

## 风险与回退

- **风险 1：第三方官方 CLI/MCP 上游命令或端点随时间变化**
  - 缓释：所有指引均显式要求 PA 如实区分五类就绪状态、以实际调用结果为准而非盲信文档，且只修改 Markdown reference 即可快速迭代，无需改动运行代码。
- **风险 2：节点升级后旧 `personal/tripai-skill` 目录残留导致 PA 同时看到两套携程入口**
  - 缓释：`syncBuiltinSkills()` 在同步 `personal/` 托管目录时清理已退役的随包 Skill 目录（仅限托管清单内、不碰用户自建 Skill），并用单测覆盖升级场景。
- **回退方案**：删除 `nano-pa-ecosystem/` 并恢复 `tripai-skill/` 即可无损回退，不影响 `feat-892` 底层基础设施。

## 一次性部署迁移

无（`syncBuiltinSkills()` 在节点启动时自动同步托管随包目录并清理已收敛的旧随包 `tripai-skill`，无需手工部署迁移）。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 栈（与 `feat-892` 共享） | `./scripts/e2e-down.sh` | `./scripts/e2e-up.sh` | `curl -sf http://127.0.0.1:<im_port>/health` 且 PA 节点在线 |

**Review 驱动方式**：
1. 自动化检查：`packages/personal-assistant`、`apps/node`、`packages/dsh-integration` 的 Skill 同步与能力隔离测试 + `scripts/docs_check.py`。
2. 隔离真实 PA 旅程：在 `./scripts/e2e-up.sh` 隔离栈上与 PA 真实模型对话，验证飞猪免 Key 真实查询（原生 CLI）、高德官方 MCP 动态挂载与自动续办、日常对话零打扰及未覆盖领域诚实提示。

**验收前置**：
- 飞猪 FlyAI 免 Key 公开查询：本机可联网访问飞猪官方 CLI / 服务。
- 高德官方 MCP 真实查询：同 `feat-892`，需用户在隔离窗口受保护卡片提供个人高德 Web 服务 Key。
- 携程/抖音/滴滴/美团跑腿：真实个人账号/扫码接入为可选真人验证项，未提供个人账号时如实记录待授权阻塞边界，不产生未授权真实履约。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1` | PA 国内生活生态纯目录 Skill 与原 `tripai-skill` 收敛 | `feat-892/M1` | `G1` | `packages/personal-assistant/assets/personal-skills/**`、`packages/personal-assistant/assets/skills/nanoassistant-docs/**`、`packages/personal-assistant/src/builtin-skills.ts`、`apps/node/src/capabilities.ts`、`packages/dsh-integration/src/capabilities.ts` | **[reviewer]** 覆盖 `spec.md` 全部 Scenario：① PA 默认具备单一轻量 `nano-pa-ecosystem` 目录且零预装，普通日常对话零打扰，非 PA Agent 不默认启用，PA 显式禁用生效；② 原随包 `tripai-skill` 干净收敛无重复入口，已有有效携程本地凭证可优先复用；③ 命中单家仅按需展开该家指引，高德经 `feat-892` 动态挂载官方 MCP、飞猪直接原生执行 `flyai` CLI，无任何 `pa_ecosystem` 业务转发层；④ 飞猪免 Key 与高德需 Key 两条真实代表路径端到端跑通，其余四家原生指引、抖音扫码前置告知、单链 `nano-social-tools` 保留、美团跑腿边界、未覆盖领域诚实提示及未授权不履约边界均核验通过。<br>**[worker]** ① 交付 `nano-pa-ecosystem/SKILL.md` 及 6 份 `references/*.md`，移除 `tripai-skill/` 并同步 `nanoassistant-docs`；② 补齐内置 Skill 同步升级清理测试、PA/非 PA 能力目录测试、显式禁用测试；③ 留存飞猪免 Key 真实查询、高德动态 MCP 真实查询与日常对话/未覆盖领域验证记录到 `review.md`。 |
