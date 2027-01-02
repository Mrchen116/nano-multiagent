# Nano 开发流程

通用生命周期、实施方式、角色、门禁和收尾见 [dev-workflow-skills 的 Change Workflow](https://github.com/Mrchen116/dev-workflow-skills/blob/main/docs/development/change-workflow.md)。Nano 默认用 `change-orchestrator-simple` 实施已完成事前对齐的 Full/Bugfix lite。用户点名 `$change-orchestrator` 时使用原流程。快速开发由用户明确选择并经用户亲自验收后，用 `change-fast-close` 收尾。

## 什么时候不建 unit

本仓对 [通用流程的小修判据](https://github.com/Mrchen116/dev-workflow-skills/blob/main/docs/development/change-workflow.md#什么时候不建-unit) 作如下显式收紧与覆盖：

- **通用小修判据不授予 Agent 自行跳过权**：凡涉及代码、产品行为、UI、契约、脚本或评测的变更，本仓默认一律建立 change unit 并按流程推进；是否免建 unit 或改走快速开发须由用户明确提出。
- **纯文档免建 unit**：仅修改 `docs/` 或 `*.md`（排除随包运行资产 `packages/*/assets/`、`apps/*/assets/`）的纯文档与研究笔记 PR，可直接提交，不要求 change unit。
- **极窄代码小修豁免**：仅在用户明确指示（或开源贡献者提交极窄修复）且同时满足下方 [PR 归档与产物门禁](#pr-归档与产物门禁) 全部机械阈值时，才允许非 `unit/` 分支免建 unit。

## PR 归档与产物门禁

本仓对**所有 PR** 执行两层秒级快速检查，面向项目维护者与所有开源贡献者统一执行：

- 独立 workflow [`.github/workflows/change-unit-id-registry.yml`](../../.github/workflows/change-unit-id-registry.yml) 的 `Change unit ID registry` job（无 `paths` 过滤、无跳过条件，浅克隆运行 `python3 scripts/change_unit_ids.py check --tracked-only`），与 `ci.yml` 并行校验全局 Change Unit 数字编号登记 1 对 1（`docs/changes/ids/<num>.md` 与 active / archive / retired 目录按全局递增数字严格一一对应，阻止漏登记、孤立登记、同 type/跨 type 重复编号或冲突手动解错留双目录；启用前已归档的 13 组跨 type 历史共享数字以冻结条目保留）；
- `CI` 的 `Change unit is archived` job（[`scripts/check_change_unit_archived.py`](../../scripts/check_change_unit_archived.py)）同样前置执行上述登记 1 对 1 校验（避免缺登记的 PR 继续启动重型构建），并对**所有修改代码的 PR** 校验归档闭环产物或极窄豁免。

- **仓库外 GitHub 分支保护前提**：仓库内脚本与 Git `add/add` 冲突负责定义并验证编号唯一性；要使该检查在合入 `develop` 时不可跳过且在切换窗口机械淘汰旧 PR 上的同名旧绿灯，还需仓库管理员在 GitHub `develop` 分支保护或 Ruleset 中开启：① 要求通过 PR 合入（禁止直接 `git push`）；② 将独立新身份 **`Change unit ID registry`** 与 **`Change unit is archived`** 均设为必过状态检查（Required Status Check），且**不勾选** `Require branches to be up to date before merging`（避免无关 PR 被迫反复重跑全量 CI）；③ 勾选 `Do not allow bypassing the above settings`（约束管理员）。该配置仅绝对看护编号唯一与归档门禁，不等同于全量 CI 在最新合并组合上重跑；由于历史开放 PR 从未产生过 `Change unit ID registry` 检查，启用后所有旧 PR 将被 GitHub 机械阻断，直到其一次性同步 `develop`、补齐对应 `docs/changes/ids/<num>.md` 并推送新提交（点击旧 Run 的 Re-run 无法伪造该新检查）。

1. **常规代码 PR（必须走 change unit）**：
   - 分支名使用 `unit/<type>-<num>-<slug>`（兼容 `codex/<type>-<num>-<slug>`，其中 `<type>` 为 `feat` / `bugfix` / `refactor` / `perf` / `chore`），且唯一归档目录位于 `docs/changes/archive/<type>-<num>[-<slug>]/`。
   - 归档目录须包含对应路径的最小闭环产物（均须非空）：
     - **Full（事前设计）**：首文档（`spec.md` / `incident.md` / `motivation.md`）+ `design.md` + `design-review.md`（末轮 `## Round` 的 `### Verdict` 明确为 `Approved`）+ `review.md`。
     - **Bugfix lite**：`fix.md` + `review.md`。
     - **Fast-close（事后补 unit）**：首文档 + 首部标明 `As-built Design` / `事后形成` 的 `design.md` + `review.md`。
   - `review.md` 除须非空外，还由 `scripts/check_change_unit_archived.py` 执行结构化闭环校验：
     1. 声明非占位受审版本（`validated_at` / `effective_through` / `Reviewed HEAD` / `受审版本`）；
     2. 顶层导语、范围与版本、结论段及 `## 流程收口` 中的总评取值不含阻塞裁决（`Changes Requested` / `Issues Found` / `Rejected` / `Blocked (Inconclusive)` / `Not Approved`）；
     3. 包含带判断列（`判断` / `Verdict` / `结果` / `Status`）的结构化审查结果表，每行须为正向闭环值（`pass` / `retained` / `aligned` / `no spec delta`），不得残留未豁免的 `fail` / `pending` / `inconclusive` / `partial` / `delta-mismatch` / `implementation-mismatch` 或空白格；`## 流程收口` 的开放问题行须整值闭环（如 `无`）；例外豁免须在同行或收口对应行显式标注非占位 `User-Waived: <具体理由>`；
     4. Full unit 若在 `design.md` 的 `## 本次审查安排` 表格能力列选择了 `product-journey-review`、`frontend-experience-review` 或 `agent-context-review`，`review.md` 审查结果表须显式覆盖对应专项。
2. **极窄机械豁免（仅限非 `unit/` 分支的极小代码改动）**：
   - 须**同时满足**以下 5 项条件，任一项超限均须改建 change unit：
     1. PR 正文或提交说明中（非 HTML 注释内）显式声明 `No-Unit-Reason: <非空具体理由>`；
     2. 变更的非纯文档代码文件数 `<= 2`；
     3. 变更代码文件的总增删行数 `<= 30`（二进制文件不可豁免）；
     4. 未新增功能代码文件（允许新增测试文件，但计入上述文件数与行数上限）；
     5. 未触及 `packages/product-contracts/`。

## 开发基线与 PR 目标

当前处于 skill 流程试验期：默认开发基线为最新 `origin/develop`，集成分支与 PR base 均为 `develop`，适用于首文档、设计、实施、快速开发收尾及后续任务，无需用户逐次重申。首文档与设计默认只提交本 unit 产物到 `develop`；实施分支从该基线建立，收尾同步该分支。创建 PR 时显式设置 base（CLI 使用 `--base develop`），不能依赖 GitHub 默认分支。

用户对具体任务另有明确基线或交付安排时优先遵循；暂不 PR 或尚待试验时保留相应边界。只有用户明确通知试验结束并要求恢复时，才统一将本规则及各入口的默认值改回 `main`；不因单个任务完成、CI 全绿或会话结束自动恢复。目标分支不构成自动合并或部署授权。

## PR 合入检查

收尾同步和合入前执行 [change-merge](https://github.com/Mrchen116/dev-workflow-skills/blob/main/skills/change-merge/SKILL.md#集成检查)。按变化的业务事实从 `docs/specs/` 和相关 change unit 追到实际读写路径，按影响核对 IM、节点、PA、模型工具及各客户端。共享类型未变也要检查状态含义、权限、默认值和失败恢复是否一致。

例如修改 Agent 在线状态时，用“电脑已连接，但 Agent 最近一轮处理失败”同时核对界面、发送回执和主 PA 查询。若某个入口仅表达电脑连接状态，应核实契约和呈现是否清楚区分这两个概念。

## 阶段 2：设计

从 [当前包契约](../specs/README.md) 核对行为并按 [Nano 契约约定](../specs/CONTRIBUTING.md) 组织 delta。界面和原型按 [Nano 前端体验与验收](frontend-experience.md) 对齐平台与资源。有一次性部署迁移时按 [Nano 迁移提示词](../changes/README.md#一次性部署提示词) 记录设计。

### 用户操作与主 PA

新增、改变或撤回一项真人操作时，按最终影响说明主 PA 能否代办。可委托时写清可自主使用、须明确交办、须本人逐项确认的条件，复用原业务操作并保留实际执行者。涉及个人凭据、独立裁决或纯客户端本机操作时，说明保留给本人的理由及入口。只改字段、选项、本机桥接或入口可见性也要核对。

更新[操作清单](../../scripts/contract-inventory/pa-coverage.ts)和受影响的产品手册。用同样的身份、权限和初始条件核对真人与 PA 的实际结果，记录有意差异、拒绝和撤权后的表现。运行 `pnpm inventory:contracts` 检查登记、引擎入口、调用分派和测试位置。实际办理结果须另附验证证据。

### 五端对齐矩阵

所有新建 Full unit 的 `design.md` 必须包含二级标题 `## 五端对齐矩阵`，逐行明确以下 5 个平台的处置方式与验证投影（由 `scripts/docs_check.py` 与 `scripts/check_platform_parity.py` 自动核验）：

| 平台名称（精确匹配） | 允许的 `处置方式` | 适用条件 |
|---|---|---|
| `Web` | `shared` \| `native-sync` \| `platform-exempt` | `src/IM/frontend` 浏览器端体验与协议消费 |
| `Desktop (macOS)` | `shared` \| `native-sync` \| `platform-exempt` | 主窗口 WebView 共享时填 `shared`；涉及原生宿主/通知/托盘/自动更新/本地 IPC 时填 `native-sync` |
| `Desktop (Windows)` | `shared` \| `native-sync` \| `platform-exempt` | 同上，涉及 Windows 命名管道、路径、安装器或自启动差异时填 `native-sync` |
| `iOS` | `shared` \| `native-sync` \| `platform-exempt` | 原生 SwiftUI 客户端非 WebView 复用，凡触及用户可见协议/状态/提醒须 `native-sync` 或给出明确 `platform-exempt` 边界理由 |
| `Node (macOS / Windows / Linux)` | `shared` \| `native-sync` \| `platform-exempt` | `apps/node` 跨三系统运行与 CLI 生命周期；Linux 沿用后台 Node + Web IM 边界 |

PR 触及共享契约（`packages/product-contracts`）、共享向量（`src/IM/shared`）、`apps/im-server` 客户端接口/事件或 `src/IM/frontend/src` 时，各受影响端须同步修改或由关联 unit 的《五端对齐矩阵》声明 `shared` / `platform-exempt`；符合“不建 unit”的小修或 Bugfix lite 若无需多端同步，须在提交说明或 PR 正文中声明 `Platform-Parity-Exempt: <具体理由>`。

Web 的 `native-sync` 需要前端源码，iOS 需要原生 Swift 源码。仅改共享契约、生成契约或测试不能满足该声明。

#### 关键场景复核

[CI 选路](../../scripts/ci_change_scope.py) 的 `JOURNEYS` 列出找人、创建与引擎、使用统计、助手设置、账号保存的关键入口。新增或搬迁入口时同步更新。命中后，五端检查逐场景核对 Web 和 iOS，整单豁免、矩阵说明、修改其他页面都不能代替这一步。若某端已有实现仍适用，在本单 `review.md` 补下表，每个未改端按检查提示填一行，由审查者核实理由与测试覆盖。下例仅适用于确实只改桌面分栏的变更。

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| people/iOS | retained | src/IM/ios/UITests/LocalFirstLaunchUITests.swift | 仅调整桌面分栏，原生单栏仍按姓名搜索并打开同事主页，已核对 testTeamSearchCreationAndPreferences |

CI 仍运行 Web 组件、Chromium 和 iOS 测试。创建与助手设置还触发后端测试，核对 PA 代建、主引擎与审批边界、实际模型请求中的工具说明、随包 Skill 和帮助。普通文档或聊天列表 PR 不新增原生旅程。既有全量选路沿用全量。路径和断言仅覆盖已登记场景，审查者仍须判断新语义和帮助是否一致。

[原生旅程](../../src/IM/ios/UITests/LocalFirstLaunchUITests.swift) 用独立模拟器和临时 IM。按 iOS 开发说明安装依赖，指定全新模拟器的 `NANO_IOS_SIMULATOR_ID` 和独占的 `NANO_IOS_BUILD_ROOT` 后执行 `./src/IM/ios/scripts/build.sh journey`。用例通过界面找人、向仅提供 Codex 的合成节点提交创建、重试保存、开启并撤回统计，IM 核对实际请求和保存结果。首个资料保存注入 503，统计不发往正式接收方。节点目录和回执受控，代建与更多引擎组合由业务测试另验，不代表实机、真实订阅或发行通过。

### 随包内置 Skill 同步

产品随包内置 Skills 分布在 [PA 专属目录](../../packages/personal-assistant/assets/personal-skills/) 和 [`packages/personal-assistant/assets/skills/`](../../packages/personal-assistant/assets/skills/)，属于模型与用户可见的产品契约面。设计阶段须识别本次改动是否影响随包内置 Skills，收尾前完成同步并在审查中核对：

- **必须核对的触发条件**：变更新增、重命名、移除或改变了产品名称、角色称谓、操作入口、用户/Agent 可见的工具参数、Feature 依赖、配置项、工作模式、协作/权限边界、外部渠道或主动机制。
- **核对范围**：
  - 对应专项 Skill（如 `nano-agent-creation`、`nano-memory`、`nano-ongoing-work`、`nano-plugin-development`、`nano-proactive-care`、`nano-role-agreement`、`nano-computer-use` 等）是否与最新工具 schema、运行边界及提示分工一致；
  - 跨功能产品手册 [`nanoassistant-docs`](../../packages/personal-assistant/assets/skills/nanoassistant-docs/SKILL.md) 及其受影响 `references/*.md` 是否需要同步，避免保留已下线概念或过时配置指引；
  - 由前端 OpenUI 目录生成的 `nano-interactive-ui` 须改源并重新生成。先运行 `pnpm exec tsx scripts/generate-interactive-ui.ts`。若共享目录产物变化，再运行 `pnpm exec tsx scripts/generate-ios-interactive.ts`，同时核对前端 `check:interactive-assets` 与仓库根 `pnpm check:ios-runtime`。不手改生成产物。
- **交付证据**：触发上述条件时，在 unit 审查结果中记录一个受影响的用户问题、当前实现或契约依据、已更新的输入和验证结果。若无需改动，指出已有文本如何覆盖。沿主引擎（DSH 与外部 CLI）、工具说明、Skill 发现描述和按需读取的正文核对，区分产品名和技术标识。涉及生成或分平台内容时检查同步到临时目录的实际版本。回归入口见 [随包同步测试](../../packages/personal-assistant/tests/sync-builtin-skills.test.ts)。
- **审查归属**：涉及随包内置 Skill 内容修改时，按 [Nano Agent Context Engineering](agent-context-engineering.md) 在本次审查安排中纳入 `agent-context-review`（可与代码审查合并）。

### 离线评测底座同步

为避免生产接线演进后离线评测宿主静默漂移，仅在变更触及核心 PA 运行时装配（[`runtime-assembly.ts`](../../packages/personal-assistant/src/runtime-assembly.ts)、[`apps/node/src/main.ts`](../../apps/node/src/main.ts) 的 PA/任务/主动/时钟宿主钩子）、离线 IM 底座（[`apps/im-server/src/evaluation.ts`](../../apps/im-server/src/evaluation.ts)）或 `packages/dsh-integration/src/evaluation/` 时核对：

- **共享优先**：新增跨宿主 PA 生命周期、时钟或任务钩子时，优先落入 `assemblePersonalAssistantRuntime`，让生产节点与离线评测底座默认继承，不各自手抄核心组装；
- **宿主与文档核对**：若改动涉及宿主侧适配差异或离线评测桥接，同步核对受影响的 `evals/` 宿主（如 `evals/halo/service.ts`、`evals/dolphinbench/service.ts`、`evals/owner-chat-product.ts`），并更新对应评测 `README.md` 的接线说明（已采用 9 节契约的套件同步 §5/§9，legacy 套件同步既有接线章节）；
- **自动防旁路**：[`test_evaluation_worker_wire.py`](../../tests/contract/test_evaluation_worker_wire.py) 自动校验生产节点与 `evals/` 非测试宿主均经共享装配入口组装 PA，不增加额外人工矩阵或豁免样板。

## 阶段 4：selected validation gates

按 [通用审查阶段](https://github.com/Mrchen116/dev-workflow-skills/blob/main/docs/development/change-workflow.md#阶段-4selected-validation-gates) 和本次风险选择证据。涉及真实产品时遵循 [运行隔离和回收](worktree-runtime.md)。需要真实团队旅程时，复用 [固定日常验收模板](worktree-runtime.md#固定日常验收模板) 的 Personal Agent、家庭健康助手、禅和 Nano Growth 阵容，通过 `--profile daily` 按需求独立起栈。给审查者交接版本、活着的运行入口、`.e2e-daily.json`、`.dsh-runtime` 原始产物路径和本次场景增量；**在所有依赖该现场或运行产物的独立审查者完成观察并收口前，禁止提前执行 `e2e-down.sh` 或删除隔离目录**。个人外部账号、收费凭据或真实交易限制仅豁免对应上游实调，不得把官方文档核对、安装步骤、CLI `--help`/参数核验或本地隔离端到端路径打包豁免。

涉及桌面系统交互时，审查者按[桌面原生验收表](frontend-experience.md#桌面原生验收表)对照最终 diff、两端产品和原始证据，检查漏报、误判与未实测范围。将未覆盖项带到 PR 与合入检查，CI 只校验记录。

适用 [关键旅程录屏](https://github.com/Mrchen116/dev-workflow-skills/blob/main/docs/development/change-workflow.md#关键旅程录屏) 时，在同一隔离现场按 [Nano 录屏入口](journey-recording.md) 录制，录完再执行 `e2e-down.sh`。

## 收尾

本地 CI 以 [当前 CI 工作流](../../.github/workflows/ci.yml) 为准，按实际 job 命令执行。涉及受影响产品面时确认已按 [随包内置 Skill 同步](#随包内置-skill-同步) 完成更新。创建 PR（含 GitHub 网页与 CLI/Agent 提交）统一按 [PR 中文描述模板](../../.github/pull_request_template.md) 填写，包含 Change Unit 编号与名称（或豁免说明），并用中文与用户侧语言分点简述变化。PR 的独立 job `Change unit is archived` 与轻量 tooling 并行，成功后才启动范围判断、后端测试和原生构建，对所有修改代码的 PR 校验归档闭环产物或极窄豁免边界。CI 和 [文档检查](../../scripts/docs-check) 都在 Nano checkout 内运行。远端 CI 结束后交棒给人审查和合并。

### PR 合入后的 worktree 清理

本规则适用于常规实施、快速开发及后续合并/部署会话，以 PR 合入事件触发，不等待用户停止聊天：

- PR 已创建但未合入时，保留该任务的开发 worktree 供审查和修改；CI 全绿、unit 文档归档或本轮回复结束都不触发删除。验证结束按 [测试资源回收](worktree-runtime.md#测试资源回收) 回收临时资源；例外保留须记录 owner 和回收触发。资源回收不等于移除 worktree。milestone 临时现场仍按原流程在集成后由 worker 清理。
- 获授权执行 PR 合并的 Agent 在确认远端已合入后，接手该任务的开发 worktree 清理，在本轮结束前完成；后续会话处理同一任务时若发现 PR 已合入而目录仍在，也补做清理，包括此前归档失败的遗留现场。不因本规则自行合并 PR。
- 清理前核实具体路径与 PR 的对应关系、提交已保存且变更已合入、无其他未提交工作或活进程，并保留必要的本地测试证据。仅移除该任务的开发 worktree，保留生产 `prod-main`、研究基线和其他任务现场；运行数据与进程核对见 [worktree-runtime](worktree-runtime.md)。
- Codex 管理的 worktree 优先使用 `archive_worktree`；普通 Git worktree 使用 `git worktree remove`。随后核实目录与 Git worktree 登记确实已移除，不以调用工具成功或聊天归档代替。用户要求继续保留、检查不满足或清理失败时，报告路径、具体原因和下次清理触发；最终回复明确本任务 worktree 已清理或仍保留。
