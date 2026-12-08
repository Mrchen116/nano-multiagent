# feat-873: PA 默认国内生活生态入口 Skill（纯目录分层披露与官方原生执行）— 技术方案

> 对齐: [spec.md](spec.md) v1

## Changelog

<!-- design 阶段保持空；仅实施阶段发现 design 需变更并影响后续里程碑时追加。 -->

## 现状分析

### 涉及范围

- **PA 专属随包内置 Skill 资产（`packages/personal-assistant/assets/personal-skills/`）**：
  - 新增 `nano-pa-ecosystem/SKILL.md`（极轻主目录索引，负责 frontmatter 触发范围、意图路由、五态如实披露规则、按需加载单家指引、重启静默复连顺序与旅行双源择一规则）。
  - 新增 `nano-pa-ecosystem/references/` 下的 6 份官方能力与按需接通指引（`amap.md`、`fliggy.md`、`ctrip.md`、`douyin.md`、`didi.md`、`meituan-paotui.md`），每份文档严格遵循各家官方原生接入方式（官方 MCP 经 `feat-892` 的 `external_credential` + `dynamic_mcp` 动态挂载；官方 CLI 按原生命令执行并复用 `feat-892` 受控 CLI 凭据交付或官方扫码）。
  - 新增 `nano-pa-ecosystem/scripts/ctrip-query.mjs`：极简固定官方端点（硬编码 `https://wendao-skill-prod.ctrip.com/skill/query`，零第三方依赖，仅用 Node 内置 `fetch`）的官方查询辅助脚本，用于闭合携程问道在 `feat-892` `run_cli` 下的不可变 `target_binding` 与旧本地凭证安全复用边界。
  - 移除独立重复的 `packages/personal-assistant/assets/personal-skills/tripai-skill/`。
- **PA `personal/` 根会话作用域与能力过滤（必改点）**：
  - `apps/node/src/configuration.ts`（L130）：将 `builtin-skills/personal` 从 `audience: 'shared'` 调整为 **`audience: 'root_only'`**，使 DSH Worker 与外部 CLI Worker（`packages/dsh-integration/src/capabilities.ts:248`、`local-workers/cli-skills.ts:110-112`）复用既有 `root_only` 过滤自动隐藏 `nano-pa-ecosystem`，与 `feat-892` 仅限根会话的 `external_credential` / `dynamic_mcp` 保持一致（已核实 `dreaming-agent.ts:69-81` 不受影响）；同步更新 `apps/node/tests/configuration.test.ts`。
  - `apps/node/src/capabilities.ts`（L8）：将硬编码 `if (name === 'tripai-skill') return !!agent?.personal;` 替换为 `if (name === 'nano-pa-ecosystem') return !!agent?.personal;`；同步更新 `apps/node/tests/capabilities.test.ts`。
  - `packages/personal-assistant/tests/sync-builtin-skills.test.ts`：`packages/personal-assistant/src/builtin-skills.ts:192` **已具备** `pruneStaleManagedEntries(personalDir, new Set(personal))` 自动清理过期随包目录，无需改动同步实现，但须将测试中的 `tripai-skill` 断言更新为 `nano-pa-ecosystem` 并补齐「升级时自动清除遗留 `personal/tripai-skill`」的回归测试。
- **随包产品手册同步（`packages/personal-assistant/assets/skills/nanoassistant-docs/references/skills-tools-memory.md`）**：
  - 同步更新 `personal/` 说明（从 `tripai-skill` 与 `shared` 改为 PA 根会话专属 `nano-pa-ecosystem`，与 `feat-892` 同步协同修改），明确零预装、分层披露、官方原生执行与保留 `nano-social-tools` 单链接抖音工具的边界。
- **不涉及范围**：
  - 不修改 Web / Desktop / iOS 前端或客户端代码；
  - **绝不新增或保留 `pa_ecosystem` 工具、自定义业务 adapter、`EcosystemAuthOutbox` 或 `pa_ecosystem_auth_sessions` 表**。

### 既有约束

- **强依赖 `feat-892`**：本 unit 在同一 worktree（分支 `unit/feat-892-agent-credential-handoff-and-dynamic-mcp`）的 `feat-892` 之后实施，直接依赖 `feat-892` 交付的 `external_credential`（含 `cli` `target_binding.args_prefix`）与 `dynamic_mcp` 通用底座。
- **保留既有独立能力**：`packages/dsh-integration/src/assets/social-tools.ts`（`read_douyin_video`、`download_douyin_video`）继续独立承接单条公开抖音链接元数据读取与显式下载，不被 `nano-pa-ecosystem` 中的抖音官方搜索 CLI 替换。
- **存量 PA 禁用名单升级语义**：若某存量 PA 此前在 `explicit_denylist` 中禁用了旧 `tripai-skill`，升级收敛为新名称 `nano-pa-ecosystem` 后按现行 `explicit_denylist` 规则默认开启（因新 Skill 覆盖六家零预装目录，不做旧名迁移）；PA 主人显式禁用 `nano-pa-ecosystem` 后立即生效。
- **内置 Skill 同步与 Context 约束**：须经独立 `agent-context-review` 结合真实隔离 PA 运行的出站 LLM 请求与轨迹原件，验证日常对话零加载、命中单家仅读对应 reference、重启静默复连与防误派边界。

### 可复用能力

- **复用 `feat-892` 全部底层能力**：高德官方 MCP（及滴滴官方 MCP）通过 `dynamic_mcp` + `external_credential` 动态挂载与验通；携程问道通过 `external_credential(action: "run_cli")` 绑定固定脚本安全消费 `TRIPAI_API_KEY`；飞猪 FlyAI、抖音官方 CLI、美团跑腿按官方原生 CLI + 既有终端审批执行。
- **复用现有托管同步与 `root_only` 过滤**：`packages/personal-assistant/src/builtin-skills.ts` 已具备 `pruneStaleManagedEntries(personalDir, ...)` 自动清理能力；`packages/dsh-integration/src/capabilities.ts:248` 与 `cli-skills.ts:110-112` 已具备 `audience === 'root_only'` 自动对所有 DSH / 外部 CLI Worker 隐藏能力。

### 相关历史

- `feat-708-ctrip-skill`：首次将原版携程问道 `tripai-skill` 作为 PA 专属随包 Skill 接入。本 unit 将其收敛入 `nano-pa-ecosystem` 统一目录并移除重复独立 Skill，保留原有本地有效凭证优先安全复用语义。
- `feat-873` 旧本地草案分支：此前错误包装了 `pa_ecosystem` 业务转发工具及 6 家硬编码 adapter；本设计彻底废除该方向，回归用户原意「纯目录分层披露 + 按官方原本的做法执行」。

## 架构总览

```mermaid
flowchart LR
  User["PA 主人自然语言需求"] --> Index["nano-pa-ecosystem/SKILL.md<br/>极轻主目录（personal/ · audience: root_only）"]
  Index -- "按需 read 单家指引" --> RefMCP["MCP 类官方入口<br/>高德地图 / 滴滴"]
  Index -- "按需 read 单家指引" --> RefCLI["CLI 类官方入口<br/>飞猪 / 携程（固定脚本）/ 抖音 / 美团跑腿"]

  RefMCP --> Feat892MCP["feat-892: dynamic_mcp(list/mount) + external_credential<br/>重启静默复连 / 缺 Key 弹统一卡片 → 热挂官方 MCP"]
  Feat892MCP --> NativeMCP["PA 根会话直接调用官方原生 mcp__* 工具"]

  RefCLI --> NativeCLI["PA 按官方原生 CLI 执行<br/>先只读探测环境/架构 · 免 Key 直跑 / 携程固定脚本走 feat-892 run_cli / 官方扫码"]
  NativeCLI --> Existing["既有能力保持独立<br/>nano-social-tools 单链抖音读取与下载"]
```

- **Before**：PA 仅默认带独立 `tripai-skill` 且 `personal/` 以 `audience: 'shared'` 暴露给 Worker；无统一国内生活生态目录。
- **After**：PA 根会话默认独占一个极轻 `nano-pa-ecosystem` 目录 Skill（零预装、对普通 Agent 及所有 Worker 隐藏），聊到哪家才按需读哪家指引并完全按官方原生方式执行。

## 关键决策

### 1. 将 `builtin-skills/personal` 设为 `audience: 'root_only'`，彻底对齐 `feat-892` 根会话工具边界

- **决策**：在 `apps/node/src/configuration.ts:130` 将 PA 专属 `personal/` 注册为 `audience: 'root_only'`（而非 `shared`），同时更新 `apps/node/src/capabilities.ts:8` 的硬编码名称为 `'nano-pa-ecosystem'`。
- **理由**：`feat-892` 的 `external_credential` 与 `dynamic_mcp` 严格仅限根会话；若 `personal/` 维持 `shared`，PA 派出的 DSH Worker 与外部 CLI Worker 会加载 `nano-pa-ecosystem` 并撞上自身不存在的工具，还会浪费外部 CLI Worker 的 8 KiB Skill 预算。改为 `root_only` 后复用现有过滤链一步闭环（已确认 `dreaming-agent.ts` 不受影响）。
- **拒绝备选**：保持 `shared` 仅靠 Prompt 提醒 Worker 不要调用（仍浪费 Worker 上下文预算且不可靠）。

### 2. 彻底零业务封装：Skill 仅做「轻量索引 + 单家官方原生指引」，携程通过极简固定端点脚本闭合 `feat-892` 目标绑定

- **决策**：不在 `packages/dsh-integration` 或 `apps/node` 新增任何生态业务工具或 adapter；`nano-pa-ecosystem` 由 `SKILL.md` + 6 份 `references/<provider>.md` + 1 份极简固定端点脚本 `scripts/ctrip-query.mjs` 组成：
  - **高德地图（`amap.md`）**：官方远程 Streamable HTTP MCP（`https://mcp.amap.com/mcp?key=${slot:api_key}`）。明确重启/新会话静默复连顺序：**`dynamic_mcp(list)` → 若未挂查 `external_credential(status, consumer_id="amap-mcp")` → 已配置直接 `dynamic_mcp(mount)` → 仅缺失时调用 `external_credential(request)`**。
  - **飞猪 FlyAI（`fliggy.md`）**：官方 `flyai` CLI。先做最小只读环境探测（`command -v flyai`），优先走官方免 Key 公开查询命令，预订沿用官方链接/流程；与携程按需择一。
  - **携程问道（`ctrip.md` + `scripts/ctrip-query.mjs`）**：原版携程问道无独立 CLI 二进制、需向 `https://wendao-skill-prod.ctrip.com/skill/query` 发 JSON POST。为严守 `feat-892` 防改址外泄边界（禁止裸绑定 `bash`/`curl`），随 Skill 附带极简固定端点脚本 `scripts/ctrip-query.mjs`（纯 Node 内置 `fetch`，硬编码官方 URL，禁止向 stdout/stderr 打印 token）：
    - 新接通路径：经 `feat-892` `external_credential(request, delivery_mode="cli", target_binding={ kind: "cli", command: "node", args_prefix: ["<personal-builtin-root>/nano-pa-ecosystem/scripts/ctrip-query.mjs"], delivery: "env", env_names: ["TRIPAI_API_KEY"] })` 采集 Key，并通过 `external_credential(action="run_cli")` 执行该脚本；
    - 既有本地凭证复用路径：先通过跨平台只读参数 `node <personal-builtin-root>/nano-pa-ecosystem/scripts/ctrip-query.mjs --check-local-file` 探测 `~/.config/tripai-skill/api_key` 是否非空存在（兼容 macOS / Windows / Linux，**严禁 `cat`/`read` 打印或读取文件内容进上下文**），若存在则直接调用 `node <personal-builtin-root>/nano-pa-ecosystem/scripts/ctrip-query.mjs --use-local-file --query "<问题>"` 在脚本内读取并请求官方端点，不将明文回显到 stdout/stderr。
  - **抖音官方 CLI（`douyin.md`）**：先只读探测 `uname -m` 与 `command -v douyin-open-cli`（若为 Linux arm64 立即如实报告架构不支持扫码登录/续期）；扫码前必须告知个人账号、1 天有效期、较宽权限、不保证完整逐字稿且不下载视频；单条公开视频链接明确交由既有 `nano-social-tools` 处理。
  - **滴滴（`didi.md`）**：原生形态为滴滴官方出行 MCP（来源 `https://github.com/didi/didi-ride-skill`，Streamable HTTP MCP）；**实施时须先从滴滴官方仓库核实准确 MCP 端点与认证字段后再写入 `didi.md`；若官方仓库端点或认证方式发生变更或无法静态核实，指引 PA 先查阅官方仓库最新接入说明再按实际端点调用 `feat-892` 挂载，绝不写入猜测 URL**。官方支持估价、叫车、取消等即沿用官方确认流程与既有审批边界。
  - **美团跑腿（`meituan-paotui.md`）**：官方 `MT-Paotui-For-Client` CLI（先只读探测 `pt-passport` / `run.sh`），明确仅覆盖跑腿服务、不冒充通用外卖或点评；官方支持预览与发单即沿用官方确认与支付跳转流程。

### 3. 收敛原版 `tripai-skill` 并依赖既有 `pruneStaleManagedEntries` 自动清理

- **决策**：删除 `packages/personal-assistant/assets/personal-skills/tripai-skill/`；节点启动时 `packages/personal-assistant/src/builtin-skills.ts:192` 的 `pruneStaleManagedEntries(personalDir, new Set(personal))` 自动清除升级节点残留的 `personal/tripai-skill`，并补充专门的升级清理回归测试。

## 接口与数据流

本 unit 不新增 HTTP / WS / RPC / DB 契约，完全复用 `feat-892` 的 `external_credential` / `dynamic_mcp` 与既有 Skill 同步链路：

- **文件落点**：
  - `packages/personal-assistant/assets/personal-skills/nano-pa-ecosystem/SKILL.md`
  - `packages/personal-assistant/assets/personal-skills/nano-pa-ecosystem/references/{amap,fliggy,ctrip,douyin,didi,meituan-paotui}.md`
  - `packages/personal-assistant/assets/personal-skills/nano-pa-ecosystem/scripts/ctrip-query.mjs`
  - 删除 `packages/personal-assistant/assets/personal-skills/tripai-skill/`
  - 修改 `apps/node/src/configuration.ts`、`apps/node/src/capabilities.ts`、`packages/personal-assistant/assets/skills/nanoassistant-docs/references/skills-tools-memory.md`
- **模型上下文契约与生命周期（Agent Context Engineering）**：
  - **Consumer**：仅 PA 根会话（`personal/` 改为 `audience: 'root_only'`，普通 Agent、DSH Worker 与外部 CLI Worker 均不可见）。
  - **Frontmatter 触发边界（模型未加载正文前唯一可见信息）**：
    - `name: nano-pa-ecosystem`
    - `description` 精准界定仅在以下六类国内生活/内容需求触发：高德地图（路线/周边/天气）、飞猪或携程（机酒/火车票/门票/行程）、抖音关键词搜视频与读文本、滴滴打车估价/叫车、美团跑腿；显式排除普通日常聊天、单条公开抖音视频链接（交由 `nano-social-tools`）以及非官方社区包需求。
  - **按需展开与重启静默复连闭环**：
    - 平时仅见 1 条精简目录元数据；命中某家后 `SKILL.md` 仅 6 行索引，引导模型仅 `read` 命中的单个 `references/<provider>.md`；
    - MCP 类遵循 `dynamic_mcp(list)` → `external_credential(status)` → `dynamic_mcp(mount)` → 仅缺失时 `external_credential(request)` 的重启静默复连顺序；
    - 外部通道（飞书/微信）缺 Key 时仍直接调用 `external_credential(request)`，由 `feat-892` 产出不携密 Crewden 回链，严禁让用户在聊天中发明文 Key；
    - CLI 类第一步执行最小只读环境/架构探测（`command -v`、`uname -m`），如实报告五类就绪状态，不编造已可用。
  - **Validation**：结合组 2 隔离 PA 真实模型运行的出站 LLM 请求与轨迹原件核对：① 日常对话不加载 `nano-pa-ecosystem`；② 命中高德/飞猪时仅读取单份对应 `references/*.md`（未展开其余 5 家）；③ 重启后遵循 `list → status → mount` 静默复连不重复弹卡；④ 外部通道仅返不携密回链；⑤ 非 PA Agent 与 PA Worker 均不可见该 Skill。

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
|---|---|---|---|
| `Web` | `platform-exempt` | 仅交付 PA 内置目录 Skill 资产与节点侧能力/作用域配置，不新增或修改 Web 前端界面与共享客户端契约（受保护凭据卡片由 `feat-892` 负责） | 无 |
| `Desktop (macOS)` | `platform-exempt` | 同 Web，无桌面端代码或界面变更 | 无 |
| `Desktop (Windows)` | `platform-exempt` | 同 Web，无桌面端代码或界面变更 | 无 |
| `iOS` | `platform-exempt` | 同 Web，无原生 iOS 代码或界面变更（凭据卡片由 `feat-892` 负责） | 无 |
| `Node (macOS / Windows / Linux)` | `native-sync` | `apps/node/src/configuration.ts`（`personal/` 改 `root_only`）、`apps/node/src/capabilities.ts`（默认 PA 开关改为 `nano-pa-ecosystem`）、`packages/personal-assistant/assets/personal-skills/nano-pa-ecosystem/**`（含纯 Node 跨平台脚本 `scripts/ctrip-query.mjs`），跨三系统一致 | `packages/personal-assistant` + `apps/node` 同步清理、作用域过滤与能力目录测试 + 隔离 PA 真实模型验证 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| **组 1：Skill 资产、作用域隔离与 Context 审查** | `nano-pa-ecosystem` 主目录、6 份 reference 与 `ctrip-query.mjs` 是否忠实于官方原生路径、零 `pa_ecosystem` 残留、无猜测端点、携程目标绑定与旧本地凭证防泄露闭合；`personal/` 改为 `root_only` 后 PA Worker 与普通 Agent 不可见、PA 显式禁用生效、`tripai-skill` 升级自动清理、`nano-social-tools` 保留；以及真实出站请求中是否确实做到日常零加载、单家按需展开与重启静默复连 | `change-code-review` + `agent-context-review`（合并同一独立审查者，M1 实现完成后） | 核对 diff、Skill 与脚本全文、能力/配置/同步单测、以及**组 2 隔离 PA 实测产生的出站 LLM 请求与轨迹原件** |
| **组 2：真实 PA 对话端到端生态验证** | 在与 `feat-892` 共享的隔离真实栈上，PA 能否完成：① 日常对话零打扰；② 飞猪 FlyAI 免 Key 真实公开查询（原生 CLI）；③ 高德地图经 `feat-892` 受保护卡片动态挂载官方 MCP 并自动续办返回真实天气/路线及重启后静默复连；④ 携程固定脚本受控执行与旧本地凭证存在性复用隔离测试；⑤ 未覆盖领域诚实拒答且不装非官方包，其余入口原生指引与未授权不履约边界核验 | `product-journey-review`（与 `feat-892` 组 2 复用同一隔离运行栈，M1 实现完成后） | `./scripts/e2e-up.sh` 隔离 PA 栈 + 真实模型 + 飞猪官方 CLI 免 Key 实测 + 高德官方 MCP 实测 + 携程隔离端点测试 + 轨迹与截图证据 |

## 契约层增量 (delta-spec)

- **Gateway Agent Capabilities**：[`specs/gateway/agent-capabilities.md`](specs/gateway/agent-capabilities.md) — 精确锚定 `REMOVED` 旧 `携程问道 Skill 随安装版本仅向 PA 默认提供`、`ADDED` 新 `PA 默认提供单一轻量国内生活生态入口 Skill，按需分层披露并按官方原生方式执行`，并 `MODIFIED` 同步更新 `PA 内置 skill 启动自举`（含 `personal/` 改为 `root_only` 与 `nano-pa-ecosystem`）及 Worker 对称性条款中的 `personal/` 可见性断言。

## 风险与回退

- **风险 1：第三方官方 CLI/MCP 上游命令或端点随时间变化（如滴滴官方 MCP 端点更新）**
  - 缓释：实施前核实滴滴官方仓库最新接入说明，绝不写入猜测 URL；指引显式要求 PA 如实区分五类就绪状态并以实测结果为准，后续仅更新 Markdown reference 即可维护。
- **风险 2：`personal/` 改为 `root_only` 影响既有测试与文档断言**
  - 缓释：同步更新 `apps/node/tests/configuration.test.ts`、`apps/node/tests/capabilities.test.ts`、`packages/personal-assistant/tests/sync-builtin-skills.test.ts`、`nanoassistant-docs/references/skills-tools-memory.md` 及 canonical spec 归并计数（核实 `dreaming-agent.ts` 不受影响）。
- **单 PR 双 Unit 归档配合**：交付前本 unit 与 `feat-892` 同步完整归档至 `docs/changes/archive/`（`feat-892` 与 `feat-873` 均含完整 `spec.md`、`design.md`、`design-review.md` Approved、`review.md`），并确保 `scripts/docs_check.py`、`scripts/check_platform_parity.py` 与 `scripts/check_change_unit_archived.py` 全部通过。
- **回退方案**：删除 `nano-pa-ecosystem/`、恢复 `tripai-skill/` 与 `configuration.ts`/`capabilities.ts` 两处改动即可无损回退，不影响 `feat-892` 底座。

## 一次性部署迁移

无（节点启动调用既有 `syncBuiltinSkills()` 中的 `pruneStaleManagedEntries(personalDir, ...)` 自动清理遗留 `personal/tripai-skill`，无需手工迁移）。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 栈（与 `feat-892` 共享） | `./scripts/e2e-down.sh` | `./scripts/e2e-up.sh` | `curl -sf http://127.0.0.1:<im_port>/health` 且 PA 节点在线 |

**Review 驱动方式**：
1. 自动化检查：`packages/personal-assistant/tests/sync-builtin-skills.test.ts`、`apps/node/tests/{capabilities,configuration}.test.ts`、`packages/dsh-integration` 能力过滤测试、携程固定脚本测试与 `scripts/docs_check.py`。
2. 隔离真实 PA 旅程：在 `./scripts/e2e-up.sh` 隔离栈上与 PA 真实模型对话，验证飞猪免 Key 真实查询（原生 CLI）、高德官方 MCP 动态挂载/自动续办/重启复连、日常对话零打扰（核对出站 LLM 请求）及未覆盖领域诚实提示。

**验收前置**：
- 飞猪 FlyAI 免 Key 公开查询：本机可联网访问飞猪官方 CLI / 服务。
- 高德官方 MCP 真实查询：同 `feat-892`，需用户在隔离窗口受保护卡片提供个人高德 Web 服务 Key。
- 携程/抖音/滴滴/美团跑腿：真实个人账号/扫码接入为可选真人验证项，未提供个人账号时如实记录待授权阻塞边界，不产生未授权真实履约。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1` | PA 国内生活生态纯目录 Skill、作用域收口与原 `tripai-skill` 收敛 | `feat-892/M1` | `G1` | `packages/personal-assistant/assets/personal-skills/**`、`packages/personal-assistant/assets/skills/nanoassistant-docs/**`、`packages/personal-assistant/tests/sync-builtin-skills.test.ts`、`apps/node/src/{configuration,capabilities}.ts`、`apps/node/tests/{configuration,capabilities}.test.ts`、`packages/dsh-integration/src/capabilities.ts` | **[reviewer]** 覆盖 `spec.md` 全部 Scenario：① PA 根会话默认具备单一轻量 `nano-pa-ecosystem` 目录且零预装，普通日常对话零打扰（出站请求验证未加载），非 PA Agent 与所有 PA Worker（DSH + 外部 CLI）均不可见，PA 显式禁用生效；② 原随包 `tripai-skill` 升级自动清理无重复入口，携程通过固定端点脚本安全复用 `feat-892` 受控 CLI 与既有本地凭证（严禁 `cat`/stdout 泄露）；③ 命中单家仅按需展开该家指引，高德经 `feat-892` 动态挂载官方 MCP 且支持重启静默复连，飞猪直接原生执行 `flyai` CLI，零 `pa_ecosystem` 业务转发层；④ 飞猪免 Key 与高德需 Key 两条真实代表路径端到端跑通，其余四家原生指引（无猜测端点）、抖音扫码前告知与单链 `nano-social-tools` 保留、美团跑腿边界、未覆盖领域诚实提示及未授权不履约边界均核验通过。<br>**[worker]** ① 交付 `nano-pa-ecosystem/{SKILL.md,references/*.md,scripts/ctrip-query.mjs}`，移除 `tripai-skill/`，更新 `apps/node/src/{configuration,capabilities}.ts` 与 `nanoassistant-docs`；② 跑绿 `sync-builtin-skills.test.ts`（含遗留 `tripai-skill` 清理回归）、`configuration.test.ts`、`capabilities.test.ts`、`ctrip-query.mjs` 单测及 `docs_check.py`/`check_platform_parity.py`；③ 留存飞猪免 Key 真实查询、高德动态 MCP 真实查询、日常对话/单家展开出站请求核对与未覆盖领域验证记录到 `review.md`。 |
