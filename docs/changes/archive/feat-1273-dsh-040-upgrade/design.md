# feat-1273: 升级 DSH 0.4.0-rc.2 内核并修正 DeepSeek 原生直连与内置模型目录 — 技术方案

> 对齐: [spec.md](spec.md)

## Changelog

独立实现审查根据实际会话、出站包和冷启动复现校准了下列实现细节。原需求和交付范围保持不变。

- 官方连接禁用 `session-log-deepseek` 和 `plugin-package-inventory-deepseek`。压缩前的原始事件和插件清单不进入额外遥测字段。两项检查以官方 origin 经回环截获的最终请求为准。
- DSH 合并了 Cordis 检查工具。Crewden 通过只读 `cordisInspect` 注册表保持列举与查询两项独立权限。原生 fork 的第一个父级 `agent-message` 携带内部身份与交付边界。已完成的同轮步骤进入分支，创建分支的未完成批次留在父会话。
- 官方连接的固定档和手工映射在节点的服务配置中保留。节点将限制独立传给 integration，选择和验证使用同一映射，官方目录继续由原生适配器提供。受信任分区快照分开保留受管 ref 和旧记录，PA 本机只额外记录曾同步的槽位归属，让休眠时错过删除的分区下次启动可以清理。
- DSH 浏览器包可同时注册主模块和命名分块。契约盘点在所属包内解析这些分块，并检查真实工厂导出、原生网页工具查找和调用。轨迹内下钻时阅读区自适应剩余高度。

### PR #1074 第二次复检（M1、M2，05736070b）

两份外部复检观察同一提交。本节补正上一轮将用户回复预算也设成只读的决定，并将会话与目录升级保护推广到内置服务。保留原有两个 milestone 和部署恢复边界，先在隔离旧版、新版安装中复核。

**来源与迁移。** pinned 0.2.2-rc.5 和 0.4.0-rc.2 公开适配器实测有 1090 个交集条目，其中 52 个含旧可调档位的条目有增减。冻结此次旧版差异对应的提供商、型号与旧探测档位，以及原 DeepSeek Flash 兼容形状，只用来识别没有默认值、映射及其他手填能力的历史原样记录。该数据不能提供现行档位。只有旧内置官方服务能匹配原 DeepSeek 记录。代理、自定义和新直连不套用旧身份。手填与历史自动记录完全同形时无法还原意图，冷读不改磁盘，在能力显示中标明已采用当前目录，允许通过明确默认或映射消歧。用户确认保存该服务（包括改名）时移除匹配的旧探测声明。取消或回滚不转换旧记录。Solo 导入在改名或合并同型号前按来源识别，不让探测值覆盖目标。

新内置探测与手填 `reasoning` 分开。重验仅刷新自动值，使用 DSH 版本作为有效期。交集中的已知旧能力在状态、Agent API、委派及运行配置处统一按当前事实解析。手写范围与可用范围取交集，固定和有效别名按原语义保留。仅默认值不生成范围限制。新的非法 Agent 设置仍拒绝，已明确手填且不可执行的限制不擅自放宽。旧版自动记录和临时选择允许恢复，不全库改写用户 YAML 或重置会话。服务提交和受信任分区同步时也要重验已在内存中的会话。尚未提交的草稿和回滚不改变原选择。若保存映射将移除助手显式指定的档位，节点在试答或落盘前返回受影响助手，客户端引导修改推理强度，保留助手设置入口。对服务原来推导的默认档位，提交后按新范围刷新已失效的默认值，再重验临时选择，避免退回同一失效档。自定义 API 编辑行按唯一档位标识关联选择器，删除前一行不应清空后一行仍有效的值。

**会话与维护任务。** 0.2.2 实发 Gemini Flash MINIMAL 后，原树在相同 revision 的 0.4.0 实际返回 UNSUPPORTED_REASONING_EFFORT。ModelPolicy 在各提供商的会话恢复和实际配置变化时，用有效路由、显式限制和适配器可用档校验临时选择，包括粘性备用。仍可用则保留，失效则回到有效默认，把修正写回原会话。复用逻辑回合与现有模型通知通路，在单聊或全局 Work 展示一次调整原因与结果。变更不伪造真人输入，不把通知注入提示。Dreaming 按它自身配置的 provider、model 和产品档位使用同一个原生映射，避免借用父会话的临时选择或备用路由，保留维护任务独立预算。

**官方直连回复上限。** 服务状态声明支持独立编辑，模型 `reply_limit` 表示实际保存的用户值，沿用本地 `max_tokens` 存储。旧客户端的硬能力原值或原生回显仍可接受，不能借此清除或设置用户限制。编辑协议缺省保留、显式 null 清除、正整数设置。IM 过滤、密封路径、Node 和客户端保持一致。其他来源不接受该新参数。上限仅改变本地回复预算，不触发换钥、模型试答或历史重写。真实主路由、备用和子会话遵守原生、调用方与已设上限中最小值，不影响系统摘要。DSH 会把已记录的请求参数作为下一步提案。调高或取消限制时，不把上一轮的限制误作新的调用方预算。已认证空目录或下线型号不回填原生事实，不能用能力值猜测已设上限。已配置的实际预算仍可查看和清除。

**体验、契约与验收。** Web/桌面与 iOS 均在原「模型能力」的原生只读数据下给出一个数字输入和恢复默认入口。用户未动的行不回写，切换 ID 不串预算。老节点或旧 IM 缺失写入能力时不提供不可生效的编辑。保留普通代理编辑。此为沿用既有行控件的交互，原生能力与参数取舍见本节。修正 gateway/agent-capabilities、im/agents-nodes、im/ios-client 及随包帮助，使用原三组独立审查。代码审查按增量核对新旧配置、Solo、版本、字段、变更范围和长期契约。Context 审查读取真实手册问答及受控旧新请求、Dreaming 实际参数，不改变原工具或权限。旅程审查在隔离 IM/Node 上核对官方预算 512→1024→恢复默认、重开与代理，桌面与窄屏，交付录屏。iOS 模拟器编解码验证，实际旧 DSH 历史在同目录升级，核对有效/失效会话、通知、真实出站、终态、再次冷启动。发布、降级和生产操作不随本次复检执行。

### PR #1074 复评增量（M2）

复评基线 `07f01d747`，整合 `origin/develop@2d16a620c` 后在 `d310670c1` 复现。#1073 只调整聊天回执浮层的横向约束与同场景测试，不影响模型配置、凭据或轨迹。原 M1 及其他未改判断保留。按原授权在同一 PR 修正已承诺的真实能力、配置保真和旧节点兼容，不扩大产品范围。下面的取舍优先于初稿中通用编辑和保存探测结果的描述。

1. **官方能力事实与用户限制**。官方 API Key 路由的目录由固定 DSH 提供。其 `models` 配置一经替换便不再追踪官方列表。Web、桌面与 iOS 对该来源的上下文、最大输出、图片能力显示目录事实，未返回则显示未知。只提交 ID、显示名，不回写硬能力。Node 只兼容旧客户端回显的原值或目录值，拒绝伪造修改，不静默吃掉请求。自定义 API 及同名旧代理保留编辑。旧版配置的上下文和模态不改写，无法按旧指定执行时在已保存服务上明确提示当前按官方能力执行及自定义 API 恢复入口，不能把旧值当当前能力。原 `max_tokens` 继续作为对话输出上限，经官方 profile 传递，在原生 Agent 请求准备时取已设限制、调用自身限制及原生上限中较小者，覆盖主助手、分支及备用路由。模型硬上限与已生效的较小对话预算分开表述。验证探针、摘要、安全审核沿用独立预算，不把对话上限冒充压缩阈值。用本机 HTTP 观察真实对话和摘要，检查压缩仍使用 DSH 原生上下文与已选档位。
2. **推理来源**。自动探测只提供目录和验证事实，官方新配置不再填入手写 `reasoning`。旧 `deepseek` 确认是官方直连时，旧版 pi-ai 不带显式默认、匹配其历史自动探测结果的声明沿用既有兼容规则，不能据此推断新服务的人工意图。旧格式无法区分完全同形的手工声明，写明歧义及通过显式默认或映射消歧的方法。显式 default、固定、别名、非历史缩窄和合法会话选择优先。通过同一解析得到保存、状态、Agent 与委派的有效值和约束。新官方 Pro、Flash 均须验证热应用与从 YAML 重读等价。
3. **目录所有权**。保留随包快照供冷读，不让状态轮询发起运行时请求。DSH `llm/models-updated` 仅由普通运行时通知节点重读当前官方 provider，通知不带密钥和候选。不新增计时器。节点以现有模型 revision 与刷新顺序隔离过期结果，草稿、取消、回滚和其他 PA 分区不能发布未提交候选。换钥、删除要隔离旧清单。更新失败保留上次有效值。其他服务使用随包目录，订阅登录按提供商限定读取。已有服务改名不等待官方列表。验证时挂起真实依赖边界、释放迟到回复，另在原生适配器的受控 /models 端点观察 A → B 和事件传播。
4. **缺字段**。沿用 optional 协议，字段缺失或不可解析时展示“暂未获取推理档位”，仅对明确的 selectable 或 fixed 展示档位或固定状态。只读元数据不回传。沿用现有列表行和展开内容，无新的多级操作或视觉决策。旧 Node 未标识直连时按原来源处理，不凭模型 ID 猜测。同步随包帮助。
5. **契约与验收**。对 `docs/specs/gateway/agent-capabilities.md` 中内置目录推理、官方直连和受保护的模型修改，及 `docs/specs/im/{agents-nodes,ios-client}.md` 日常新增编辑、创建与模型服务补上述约束。沿用原三组独立审查，按增量核验代码、请求与产品旅程。新增浏览器录屏聚焦编辑与只读行为，验证旧节点和桌面、窄屏，共享界面不改变桌面系统交互。iOS 验证编解码、组装和模拟器。原录屏的轨迹路径、历史和真实委派保留。滚动升级不改原始历史或批量重写凭据，按部署提示区分写入前恢复与已发生新写入的保留方案。

### Windows 升级回滚验证补充

[复评提交的 Windows 实跑](https://github.com/Mrchen116/nano-multiagent/actions/runs/53126000567/job/164511732214)在两个场景交界处删除回滚桌面的启动标记，遇到共享冲突。启动助手只等待安装器退出，随后异步拉起恢复后的桌面。标记已经可见时，测试脚本可能仍持有写句柄。三个父进程状态各用独立启动标记，不再删除上一步的文件来重置测试。保留退出码、存活时不重开、两种已退出情形必须重开的断言和原超时。只调整升级验收用的模拟桌面，安装器、打包和用户行为不变。

### DSH 恢复和授权验证补充

[后端分片实跑](https://github.com/Mrchen116/nano-multiagent/actions/runs/53127608999/job/164516740852)暴露两处断言会短暂经过预期数值后继续增长。先在旧断言前等待已有审计同步点或回合完成复现。对拒绝审核，等到写审计的暂停点，逐条核实仅对同一调用重采一次并保持撤权有效。对 Task 同步失败，DSH 0.4 会将尚未进入步骤的真人输入放回队首。下一条独立真人输入到达后两条分别运行。按输入终态核对各轮身份、任务原文唯一性和重启后的历史。保留停用时零出站、原有权限及无重复副作用的判断，不改变产品执行逻辑。

[节点审核模型热更新用例](https://github.com/Mrchen116/nano-multiagent/actions/runs/53127608999/job/164516740848)还依赖配置落盘是否快于 40 毫秒。使用可控计时器分别推进到更新前、重试到期和被新版本取代之后，保持真实持久化、分区发送与版本裁决，核对每次投递的模型和次数。

## 现状分析

### 涉及范围

- **根仓、锁文件、镜像与 Node `24.22.3` 基线**：
  - `package.json`、`pnpm-workspace.yaml`、`pnpm-lock.yaml`、`Dockerfile`、`.github/workflows/*.yml`、`README.md`、`README.zh-CN.md`：当前锁定 `@deepseek-ai/dsh@0.2.2-rc.5`、`@deepseek-ai/dsh-subprocess-local@0.2.2-rc.5`、`engines.node: "^24.22.1 || ^26.12.1"`、`ARG NODE_VERSION=24.22.1`。
  - 桌面打包与多端脚本：`scripts/build-desktop-archives.py`、`scripts/desktop_archive_graph.py`、`scripts/mini_ios/{run.sh,rehearse-release.sh}`、`packaging/desktop/macos/{mac-candidate.sh,smoke.sh}`、`packaging/desktop/windows/{DesktopGatewayHost.cs,smoke.ps1}`、`apps/desktop/src/local_node/{bundle.rs,seed.rs,tests.rs}`、`tests/contract/test_mini_{release,worker_storage}.py`、`tests/integration/test_e2e_ui.py`。
- **DSH 集成层（`packages/dsh-integration/`）与离线评测宿主（`evals/`）**：
  - `packages/dsh-integration/{package.json,cordis.patch.yml}`：70+ `@deepseek-ai/dsh-*` 依赖锁定 `0.2.2-rc.5`，Cordis `~4.1.0`，Schemastery `~3.19.0`，`dsh-agent-context` 锁定 `v0.3.0-rc.12`。
  - 破坏性 API 适配点：`ctx.tools.resolve()` 移除（`src/prompt-assembly.ts`、`src/computer/host.ts`、`tests/personal-security.test.ts`）；`ctx.tools.schemas()` 在 `0.4.0` 由 `ctx.tools.getAll()` 替代，涉及 9 个生产文件共 19 处调用（`src/{agent-config.ts,capabilities.ts,evaluation/control.ts,index.ts,knowledge/dreaming-agent.ts,local-workers/manager.ts,mcp/dynamic-mcp.ts,policy/codex.ts,workspace-tools.ts}`）及 3 个测试文件；`ctx.agents.create()` 拒绝 `seed`/`isSeeded`（`src/owned-sessions.ts`、`src/policy/review-session.ts`）；`ptc-runtime` 移除 `executionMode: per-call` 且 `scoped-repl` 拒绝顶层 `return`（`cordis.patch.yml`、`src/workflow/guest.ts`）；`dsh-session` / `dsh-session-store` 拆分（`src/evaluation/{halo-runtime,history,dolphinbench-runtime}.ts`）；`MessageSourceMap` 迁至 `@deepseek-ai/dsh-llm/types`（`src/{input-source,model-fallback,index}.ts`、`src/workflow/tool.ts`、`src/knowledge/document-memory.ts`）；`dsh-tool-executor-ptc` 更名 `dsh-tool-registry-ptc`（`src/policy/{retained-instructions,sources}.ts`、`tests/capabilities.test.ts`）；`src/compaction.ts`；`src/index.ts` 返回硬编码版本 `'0.2.2-rc.5'`。
  - 模型接入、配置检查与联网搜索：`src/{model-setup.ts,client.ts,configuration-inspector.ts,web.ts,index.ts}` 当前仅挂接/枚举 `llm-pi-ai`，过滤掉了 DSH 原生 `llm-deepseek`（`deepseek-official`）直连模块，且含过时 `openai-codex` 手工模型补丁。
  - 离线评测宿主：`evals/{global_agent_redteam/redteam-stub-plugin.mjs,pa_owner_boundary/worker-stub-plugin.mjs,context_handoff/README.md}` 及 `evals/tsconfig.json`。
- **跨包契约、IM 透传与静态目录（`packages/product-contracts/`、`apps/im-server/`、`scripts/`）**：
  - `packages/product-contracts/src/builtin-model-catalog.ts`（16,847 行）为手工镜像自 `pi-ai@1.6.0` 的静态目录，无生成脚本，`packages/dsh-integration/tests/builtin-model-catalog-drift.test.ts` 仅做宽泛数量检查。
  - `packages/product-contracts/src/{node-rpc.ts,im-onboarding-http.ts,runtime-control-rpc.ts,trajectory.ts}` 与 `apps/im-server/src/onboarding.ts`：`node.setup` 响应与 IM `setupStatus()` 白名单未放行只读 `reasoning`；`runtime-control-rpc.ts` 未声明 `deepseek` 与受管 `refs`（`apps/node/src/runtime-partitions.ts:270` 强校验会剥离未声明字段）；`trajectory.ts:3` 硬编码 `TRAJECTORY_VERSION = '0.2.2-rc.5'`。
- **Node 控制面（`apps/node/src/`）**：
  - `{providers.ts,model-setup.ts,model-probe.ts,configuration.ts,capabilities.ts,capability-requests.ts,guardrail-service.ts,worker-models.ts,runtime-hosts.ts,runtime-partitions.ts,solo-bridge.ts,evaluation-archive.ts,main.ts}`。
  - 当前全部 `native` 服务商无差别写入 `llm-pi-ai.providers` 且凭据固定存 `records['llm-pi-ai/<provider>']`；`resolveModelReasoning` 与 `defaultReasoning` 各自为政导致界面虚报 `high` 而实际 `pi-ai` 关闭思考；`model-setup.ts` 对内置模型不投影只读 `reasoning`，且强校验 `catalog.some(...)` 会阻止编辑被隐藏/过滤的存量内置服务商。
- **轨迹查看器（`packages/trajectory-ui/` & `packages/dsh-trajectory-viewer/`）**：
  - 锁定 `0.2.2-rc.5` 与 React `18.3.1`；`packages/trajectory-ui/patches/` 维护 6 个精确坐标 unified diff；`packages/dsh-trajectory-viewer/{build.mjs,src/boot.jsx}` 硬编码 `'0.2.2-rc.5'`；`0.4.0-rc.2` 客户端插件已全面升级至 React 19（`^19.3.1`）。
- **多端模型服务页、内置说明书与仓内文档**：
  - Web/Desktop 共享界面：`src/IM/frontend/src/features/settings/models/{compact-model-row.tsx,model-services-list-view.tsx,model-service-editor.tsx,model-services-panel.tsx}`。
  - iOS 原生界面：`src/IM/ios/NanoIM/Features/Me/{ModelServiceModels.swift,ModelServicesView.swift}`。
  - 随包内置 Skills：`packages/personal-assistant/assets/skills/nanoassistant-docs/references/{web-im-and-agents.md,getting-started.md}`、`packages/personal-assistant/assets/skills/nano-plugin-development/`。
  - 架构与技能基线引用：`SPEC.md:9`、`.agents/skills/verify-context-cache-prefix/SKILL.md:59`。

### 既有约束

- **架构红线（`AGENTS.md` / `SPEC.md` / `tests/contract/test_runtime_dependency_contract.py`）**：
  - 主执行运行时仅由 `packages/dsh-integration` 通过已声明的 DSH 公开 exports 接入，不得 fork/patch DSH 运行时或 private import；`packages/trajectory-ui` 6 个补丁文件维持 `materialize-fork.mjs` 精确哈希校验例外。
  - `apps/node` 仅通过 `@nano/dsh-integration/client` 与 stdio RPC 通信；PA / Channels / IM 不得 import DSH。
- **凭据安全与权限边界**：
  - API Key 严禁回显或落入 IM 数据库/非敏感投影；DSH `0.4.0-rc.2` 中 `credentials` 启动校验失败即以 exit code 1 退出，`.credentials.yaml` 必须保持 `0600` 与合法结构。
  - 既有单工作区安全审批、受保护凭据文件守卫（`nodeCredentialsDir`）、动态 MCP 按 Agent 隔离与 JSONL 会话存储保持不变。
- **已确认的产品边界（`spec.md` Q1–Q4）**：
  - 以 DSH `0.4.0-rc.2` 作为内置直连目录的唯一上游，不逐厂另建目录、不升至 `0.4.1-alpha.1` 或未发布主线。
  - DeepSeek 官方 API Key 直连接回 DSH 原生 `llm-deepseek`（`deepseek-official`）模块；自定义 API 与外部 CLI 引擎边界互不混同。
  - 会话全文搜索、辅助模型多槽位、多目录工作区（`session-environment`）、实验性会话自动续跑、DSH 自带电脑操作/连接器账号与 DeepSeek 账号登录路线本次全部保持关闭，留待 [deferred-opportunities.md](deferred-opportunities.md) 独立推进。

### 可复用能力

- **复用 `dsh-base@0.4.0-rc.2` 内置的 `llm-deepseek` + `deepseek-auth`**：上游已完整实现 Anthropic Messages 协议、官方 `/models` 动态目录缓存（`createModelListingCache`）、`off/low/high/max` 四档推理及默认 `high` 强度、`systemPromptUpdate: 'in-history'` 与 `toolUpdate: 'addition-only'` 缓存优化，直接通过 `ctx.llm` / `ctx.credentials` 公开接口接入，不自建 DeepSeek 协议适配器。
- **复用 DSH 的公开服务商目录和模型解析结果**：上游已修正无显式档位时 `defaultEffort: 'off'` 与真实发包对齐，并在可配置服务商列表提供 `nativeAuth: { env, oauth }` 与 `baseURLEnv` 供过滤坏入口，直接复用。
- **复用 `packages/dsh-trajectory-viewer` 的独立 iframe 隔离架构**：轨迹查看器自带独立打包的 React 与静态模块表，React 19 升级天然收敛在 `@nano/trajectory-ui` 与 `@nano/dsh-trajectory-viewer` 内部，不影响 `src/IM/frontend` 的 React 19.2.4。
- **复用 `packages/dsh-integration/src/model-setup.ts` 的 `NativeModelSetup` 事务模型与 `model-probe-runtime.ts` 一次性验证器**：扩展其同时编排 `llm-pi-ai` 与 `llm-deepseek`（含回滚、快照同步与推理探测），不另起第二套模型设置 RPC。
- **复用 `packages/product-contracts/src/node-rpc.ts:276` 既有的 `reasoning` 判别联合 Schema**：将其复用至 `node.setup` 输出与 `apps/im-server/src/onboarding.ts` 透传，避免重复造模型推理类型。

### 相关历史

- `feat-787-dsh-022-upgrade`（`docs/changes/archive/feat-787-dsh-022-upgrade/`）：上次 DSH 升级至 `0.2.2-rc.5` 的完整蓝图，确立了轨迹 UI fork 补丁重基线、`ALTERNATE_CLI_PACKAGES` 同步、`dsh-agent-context` 同步升级与全链路验证基线。本次沿用其升级纪律，并补齐其遗留的 `llm-deepseek` 过滤缺口与静态目录防漂移缺口。

## 实施时核实的公开接口

- M1 冻结安装预检还确认 request-error 已改为 request-finish，只有 error 分支参与原重试/压缩/审核。工具声明用 ToolStep 与真实步骤同源。MCP 每个隔离凭据作用域通过公开 McpClientHost 探测、挂载和读状态。轨迹历史按原游标调用 events。保留既有安全和重试测试。
- 主 Web 实际锁定 React 19.2.4，轨迹 iframe 独立固定 19.3.1。主前端依赖保持原样。

## 二审补充范围

- 配套库以实际消费的 `v0.3.0-rc.12` 为基线，维护独立兼容预发行包。M1 先验证独立包，集成锁定该 tarball。M1 同步替换两处已撤出的 `recordKeyFor` 根导出。无相互依赖的准备和验证允许并行，按 M1、M2 顺序验收。
- 恢复边界覆盖 `history.ts` 中的快照、分支覆盖、冻结 Worker 和 `model-policy.ts` 中同 revision 的 sticky 路由。在已确认的旧官方 profile 存在时，把旧路由规范化后再用于注册校验和发起下一轮，保留历史事件与真实尝试记录。增加旧格式夹具验证恢复、fork 和备用链，避免把旧代理认成官方。
- 矩阵与里程碑中提到的旧 deepseek 均指官方端点。旧代理使用原协议，不触及官方 ref。兼容旧版是保留原服务引用，回退新建或修改过的配置须恢复同一备份。一次性 Node 迁移、真实模型观察与发行载体纳入 M1/M2 验收范围。

## 架构总览

升级后，Crewden 的模型路由、内置目录与运行时分层形成两条清晰、互补的 DSH 公开通道，同时保持自定义 API 与外部 CLI 引擎独立边界：

```mermaid
flowchart LR
  subgraph Clients["客户端（Web / Desktop 共享 · iOS 原生）"]
    ModelsUI["模型服务页\n内置模型只读推理档位 + 切换提示\n自定义 API 保持手动编辑"]
    AgentUI["助手设置 / /effort\n展示默认档位 === 实际发包档位"]
  end

  subgraph IM["apps/im-server + product-contracts"]
    Contracts["node-rpc / im-onboarding-http / runtime-control-rpc\n放行只读 reasoning 与目录属性"]
  end

  subgraph Node["apps/node（控制面单一事实源）"]
    Catalog["BUILTIN_MODEL_CATALOG\n(脚本由 DSH 0.4.0-rc.2 确定性生成)"]
    Setup["ModelSetup / NodeConfig / Capabilities / Guardrail / SoloBridge\neffectiveDshProvider() 兼容老 deepseek -> deepseek-official\nresolveModelReasoning() === defaultReasoning()"]
  end

  subgraph DSH["packages/dsh-integration + DSH 0.4.0-rc.2"]
    NativeSetup["NativeModelSetup + ModelProbeRuntime + Inspector"]
    DSAdapter["llm-deepseek (deepseek-official)\nrefs.DEEPSEEK_API_KEY + 官方 /models\noff/low/high/max · 默认 high"]
    PiAi["llm-pi-ai (其余内置 + 自定义 API)\nrecords['llm-pi-ai/<provider>']\npi-ai@1.12.0 · resolveModelInfo"]
    Core["DSH 0.4.0-rc.2 核心\ndsh-session-store / sessionData / tools.getAll\nscoped-repl + IIFE / dsh-agent-context 0.4.x"]
  end

  ModelsUI <--> Contracts
  AgentUI <--> Contracts
  Contracts <--> Setup
  Catalog --> Setup
  Setup <--> NativeSetup
  NativeSetup --> DSAdapter
  NativeSetup --> PiAi
  NativeSetup --> Core
```

- **Before**：
  - DSH 锁定 `0.2.2-rc.5`（`pi-ai@1.6.0`），Node `24.22.1`，`dsh-agent-context@0.3.0-rc.12`，轨迹查看器 React 18。
  - `NativeModelSetup` 与 `prepareModelProbeProfile` 只接入 `llm-pi-ai`，过滤掉了 DSH 原生 `llm-deepseek`，DeepSeek 官方直连被迫走 `pi-ai` 通用适配器（`deepseek-v4-pro` 缺 `low`、默认未传档位时 `pi-ai` 关闭思考而 UI 虚报 `high`）。
  - `BUILTIN_MODEL_CATALOG` 无生成脚本、无严格漂移校验，且含过时 `openai-codex` 手工模型补丁。
  - `node.setup` 契约与 IM 路由未透传内置模型只读推理字段，模型服务页仅自定义 API 渲染推理区。
- **After**：
  - 全仓 DSH 运行时及客户端升级至 `0.4.0-rc.2`（Cordis `~4.3.0`、Schemastery `~3.21.0`、Node `^24.22.3 || >=26.13.1`），同步发布/锁定兼容版 `dsh-agent-context`（`0.4.0-rc.x`）与 React 19 隔离轨迹查看器，全链路 Node 交付载体统一对齐 `24.22.3`。
  - DeepSeek 官方直连（新建 `deepseek-official` 与存量使用官方端点的内置 `deepseek`）统一路由至 DSH 原生 `llm-deepseek`（`@deepseek-ai/dsh-llm-deepseek-api-key` + `deepseek-auth`），通过 `refs.DEEPSEEK_API_KEY` 鉴权，自动同步官方 `/models`，支持 `off/low/high/max` 四档且默认 `high`，覆盖对话、备用链、安全审核、DSH Worker、`/effort`、独立 PA 分区与 Solo→Team 导入，存量老节点无须用户重配。
  - `BUILTIN_MODEL_CATALOG` 改为脚本直接从已锁定 DSH `0.4.0-rc.2`（`llm-deepseek` + `llm-pi-ai`）确定性生成（含每个内置模型的静态推理能力兜底，过滤不适用单 API Key 表单的坏入口，保留存量已配置服务商编辑权，移除过时 `openai-codex` 补丁），由严格等价测试防漂移。
  - `resolveModelReasoning` 与 `defaultReasoning` 共享同一默认值契约（带 `provider` 语境），消除任意内置或自定义模型的“界面显示与实际请求割裂”；`node-rpc` / `im-onboarding-http` / `apps/im-server/src/onboarding.ts` 完整透传只读 `reasoning`，Web/Desktop 与 iOS 模型服务页为内置模型呈现只读推理档位与切换入口提示。

## 关键决策

### 1. 专项锁定 `@deepseek-ai/dsh@0.4.0-rc.2`、全链路 Node `24.22.3` 与配套 `dsh-agent-context` 兼容版

**全仓 DSH 包统一升级并精确锁定至 `0.4.0-rc.2`（含 Cordis `~4.3.0`、Schemastery `~3.21.0`），最低 Node 与全平台交付载体统一升级至 `24.22.3`（`^24.22.3 || >=26.13.1`），并先于仓内依赖安装完成 `Mrchen116/dsh-agent-context` 兼容 `0.4.0-rc.2` 的新版 Release 发布与锁定。**

- **理由**：`0.4.0-rc.2` 是 npm `latest` 公开发布候选版，完整包含新版模型目录、DeepSeek 原生认证分层（`dsh-deepseek-auth`）、`impliedReasoningLevel`、压缩保推理档位、Fork 子代理上下文、新建文件 `0644`、`bash`/`pwsh` 省略 `description` 等目标红利；`dsh-agent-context@0.3.0-rc.12` 强依赖 `0.2.2-rc.5`、`tools.resolve`、`@deepseek-ai/dsh-session` 与 `@deepseek-ai/dsh-llm` 扩展，必须同步升级并在 `packages/dsh-integration/package.json` 锁定新 release tarball。
- **Node `24.22.3` 全链路同步清单**：
  - 根配置与容器：`package.json`（`engines.node`）、`Dockerfile:3`（`ARG NODE_VERSION=24.22.3`）、`.github/workflows/*.yml`、`README.md`、`README.zh-CN.md`、`packages/personal-assistant/assets/skills/nanoassistant-docs/references/getting-started.md:27`、`evals/context_handoff/README.md:52`。
  - 桌面打包与原生壳：`scripts/build-desktop-archives.py`（`NODE_VERSION = "24.22.3"`）、`packaging/desktop/macos/{mac-candidate.sh,smoke.sh}`、`packaging/desktop/windows/{DesktopGatewayHost.cs,smoke.ps1}`、`apps/desktop/src/local_node/{bundle.rs,seed.rs,tests.rs}`（同时将 `bundle.rs` 与 `DesktopGatewayHost.cs` 的开发期 `.cache/desktop-archives/node-v24.*` 路径收敛为单一常量或前缀匹配，减少后续小版本升级改点）。
  - 联调与契约测试：`scripts/mini_ios/{run.sh,rehearse-release.sh}`、`tests/contract/test_mini_{release,worker_storage}.py`、`tests/integration/test_e2e_ui.py`。
- **拒绝备选**：不升级至 `0.4.1-alpha.1` 或 git 主线快照（违反 Q3 决定）；不在 Crewden 内联 `dsh-agent-context` 源码（保持独立受控外部包边界）。
- **前置门禁**：M1 执行顺序明确为 **Step 0：发布并验证 `Mrchen116/dsh-agent-context` `0.4.0-rc.2` 兼容 Release tarball** → **Step 1：升级 Crewden 依赖与锁文件**。同时核实 `dsh-subprocess@0.4.0-rc.2` 是否仍需 `client.ts:148` 的 `GIT_CONFIG_*` 清理兼容，若上游已修复则移除并补测试，否则更新注释保留。

### 2. `cordis.patch.yml` 精确收敛 `dsh-base@0.4.0-rc.2` 插件面，零新增冲突产品入口

**同步清理 `dsh-base@0.4.0-rc.2` 移除的旧行，复用上游新增的 `agent-preset-registry`、`deepseek-auth`、`session-data-persisted`、`working-directory-context`、`tool-registry-native`，并显式禁用所有本次不开放的可选内核插件（特别包含 `session-environment` 以严守单工作区边界）。**

- **精确差异清单（`packages/dsh-integration/cordis.patch.yml`）**：
  - **删除过时覆盖/插入**：移除 `ptc-runtime` 的 `executionMode: per-call` 配置行；移除已不存在的 `tool-working-directory`、`tool-workflow`、`workflow-ptc` 禁用行；移除已删除包 `nano-cordis-inspect-host`（`@deepseek-ai/dsh-tool-cordis/host`，由 `nano-cordis-host-runner` 自动注册 Host inspect providers）；移除重复插入的 `nano-agent-presets`，改为覆盖 `dsh-base` 内置行 `id: agent-preset-registry`（`disabled: false`，`config: { default: nano-unconfigured }`）。
  - **新增显式禁用（`disabled: true`）**：`session-search-sqlite`、`auxiliary-model`、`auxiliary-model-session-title`、`auxiliary-model-timeline-report`、`auxiliary-model-translation`、`auxiliary-model-auto-review`、`session-environment`、`cli-account`、`upstream-skills`、`llm-deepseek-account`、`deepseek-account`。
  - **保持既有禁用与配置**：`agent-team`、`tool-agent-team`、`web-search-deepseek`、`web-deepseek-api`、`compaction-basic`、`session-projection-cache`、`session-title-llm`、`skill-filesystem`、`tool-plugin-manager`、`session-telemetry-otel` 维持 `disabled: true`；`tool-fs`（`applyPatch: true`）、`tool-subagent-control`（`interrupt: true`）、`tool-web`（`fetch: false, searchTimeoutMs: 60000`）维持现状。
- **理由**：`dsh-base@0.4.0-rc.2` 中 `session-environment` 在检测到 `workspace` 服务（`nano-workspace`）时会把附加目录变为可写且对模型可见，必须显式禁用以守住单工作区审批边界；其余禁用项直接兑现 Q4 边界并避免无用后台索引/模型调用。
- **拒绝备选**：不保留空跑的 `auxiliary-model` 或 `session-search-sqlite` 行。

### 3. 原生 DeepSeek 路由、凭据和事务

- 在 Node 的 `providers.ts` 判断路由。对内置 `deepseek-official`、原内置 `deepseek` 的官方默认地址或已知官方 API 地址使用 `effectiveDshProvider` 映射到 `deepseek-official`。要求 HTTPS、官方 origin、无 URL 凭据。旧配置显式覆盖第三方端点的保留 pi-ai 路径和原凭据；其他自定义模型绝不按名称或模型 ID 猜测路由。新官方直连固定官方地址，界面不提供改址入口，后端拒绝非官方覆盖。转发服务使用已有「自定义 API」。旧代理不得在编辑时隐式切换到直连。
- 存量保留服务引用和模型名。映射覆盖主/备用、安全审核、Worker、PA、能力反查、验证、配置预览及 Solo→Team。在对外服务投影中保留可寻址的 provider，source 表明实际目录；新建按规范路由去重；过滤仅约束新增，已有服务仍可编辑、删除。客户端不自行猜测某个旧地址是否官方。
- 沿用 `providers` 传送已配置路由和已选模型 ID。integration 只在写入 `llm-pi-ai` 的补丁和运行中配置时剥离 `deepseek-official`，包括快照恢复、检查器和评测。复用 base 自带的 `llm-deepseek`；一次性探测器也挂载认证和协议依赖。**绝不将已选模型覆写到官方插件 models**，否则 DSH 判为自定义目录并关闭官方列表同步。
- 沿用可信 stdio 的 `providerSnapshot.records` 和 `model.setup.credential/restore`。integration 把官方 API Key 的存储映射到 `credentialRef('DEEPSEEK_API_KEY')`，其他项用公开 `credentialKey('llm-pi-ai', provider)`。只同步配置所属的文件凭据，旧官方配置在 profile 中携带仅供 integration 读取的旧来源标识，写入 DSH 设置前剥离。不扩大到任意 refs，不持久化进程环境变量。旧内置官方服务在缺少文件 ref 时才从旧 `llm-pi-ai/deepseek` API Key 桥接，保留已有 ref，旧代理不得参与。避免新服务或删除后从残留记录复活。仅管理当前连接的凭据，官方搜索不得拿代理密钥。
- 旧官方服务保留兼容记录，显式换钥、移除同时更新或清除其旧记录。stage 前保存受影响的文件值，失败与取消逐项恢复（含旧记录、缺失状态）；仅当旧记录属于该官方服务时才操作它。不得误删同时存在的同名代理记录。PA 及 Solo→Team 按同样规则合并，保留其他凭据。只测变动模型，变更密钥重测全部，不能跨源复用。新增、换钥失败、删除后冷启动、跨分区及代理同存均做回归。

### 4. 从锁定包生成内置目录并跟踪鉴权后变化

- 生成器由 integration 承担 DSH 接入。用隔离的无密钥环境，通过公开目录 `ctx.llm.listConfigurableProviders()`、`discoverModels` 和已注册模型的 `resolveModelInfo` 读取实际可用模型、上限、模态和默认推理。必要的目录路由只在生成进程注册。DeepSeek 静态条目取公开 `resolveAdapterOptions({}).models`，无须调用私有模块。生成 `packages/product-contracts/src/builtin-model-catalog.ts` 并在测试中全量深比对，移除旧 Codex 手补模型。不得由 Node、contracts 或根脚本直接 import DSH。
- API Key 候选要求支持此表单。排除重复 deepseek、无单 Key 认证的服务、强依赖区域/租户/额外地址的网关与需要专用登录的 GitHub Copilot。保留同时支持 Key 与 OAuth 的 OpenAI、Anthropic 等。openai-codex 仅走原设备授权入口。由锁文件固定实际 pi-ai 版本，独立正例守护核心入口，零 API 节点只读生成结果，不拉起 DSH。
- 运行时复用生成目录；只在用户显式验证、提交或已有活跃分区刷新时通过 `model.setup.catalog` 取得当前认证的官方候选与能力。状态查询只读当前配置代次已取得的脱敏候选快照或生成目录，即使已保存 API 也不得唤醒或等候休眠分区。活跃分区可利用 DSH 列表更新通知刷新。换钥或移除时失效，旧异步结果不得污染新代次。保留 `model-setup-cold-status.test.ts` 的已配 DeepSeek、纯 CLI、零 RPC 断言。认证、换钥、移除后下一次状态查询必须反映当前视图，不永久缓存鉴权前结果；只合并可选目录，不自动选中或重写已保存模型。根据 DSH 认证状态和失败信号使用其内置/上次成功列表或生成目录。保留官方 origin，用隔离测试进程的 HTTP 拦截返回一个生成目录没有的新型号，经真实 DSH 列表和模型解析、保存后重开编辑器验证新增模型、失败恢复、撤去凭据以及贯穿 Node/IM 的返回。

### 5. 统一默认推理档位单一事实源（带 `provider` 语境），全链路透传并在 Web / Desktop / iOS 模型服务页只读展示

**修正 `apps/node/src/providers.ts` 使 `resolveModelReasoning` 与 `defaultReasoning` 接收可选 `provider` 语境并严格共享同一默认值契约；打通 `node-rpc` → `im-onboarding-http` → `apps/im-server/src/onboarding.ts` → Web/Desktop & iOS 模型服务页的只读 `reasoning` 透传，统一双端中文档位译名。**

- **推理能力与默认值**：统一 `resolveModelReasoning`、`defaultReasoning`、`supportedReasoningLevels` 的 provider 语境。旧版验证会把探测结果写进 `model.reasoning`。无来源标记时，原官方内置型号的旧标准档位组合（包括 Pro 的 off/high/max）按历史探测值处理，非标准的显式覆盖仍保留。对内置官方 DeepSeek 两个型号，用当前 DSH 目录替换旧探测档位，缺缓存时使用生成目录。明确的助手档位优先，非法档位继续明确拒绝；手工固定、显式映射与自定义配置不当作旧探测缓存。保留普通服务有效的显式默认值，无显式覆盖时优先采用 DSH 模型默认值。其余可调模型有 off 时默认 off，若不含 off 且无默认值，选择合法档位并显式下发。无可调能力的模型保持 fixed 或未声明；自定义 API 未设置时不合成档位。用旧 Pro 缺 low 的已保存配置回归登录、冷启动、能力刷新、默认 high 和四档切换，再检查未配置推理的代理不会被覆盖。

- **缓存注入与模型服务页只读展示（增量设计，不需单独原型）**：
  - **缓存共享闭合**：`CapabilityRequests` 暴露只读方法 `getModelReasoningCache()`（按当前 `modelRevision` 校对，过期返回 `undefined`）；`apps/node/src/main.ts` 构造 `ModelSetup` 时注入 `getCachedModelReasoning` 回调，使 `ModelSetup.handle('status')` 始终遵循 `显式覆盖（排除旧探测值）> 当前 model_reasoning > 生成目录` 三级顺序生成只读 `reasoning`。
  - **跨层透传契约**：`packages/product-contracts/src/node-rpc.ts` 在 `setup` 输出的 `services[].models[]` 与 `catalog[].models[]` 复用既有 `readonlyModelReasoning` Schema（仅响应输出，不改 `setupInput` / `sealedModel` 严格入参）；`packages/product-contracts/src/im-onboarding-http.ts` 自动继承类型；`apps/im-server/src/onboarding.ts` 的 `setupStatus()` 白名单同步校验并透传 `reasoning`。
  - **Web / Desktop（共享）**：
    - `compact-model-row.tsx`：在 `!custom` 行的「模型能力」展开区展示只读推理块（复用 `.model-reasoning` / `.model-hint`）：可调模型显示支持档位与默认标注（如 `关闭 / 低 / 高（默认）/ 最高`）及提示「内置模型推理档位由模型目录决定，请在「助手设置」或对话 `/effort` 中切换」；`fixed` 显示「固定（由模型自动控制）」；不支持可调推理显示「不支持可调档位」。
    - `model-services-list-view.tsx`：在已连接服务展开的模型列表中，为具备可调推理的内置模型附带紧凑只读摘要标签，不挤压模型名、ID 与 `✓ 安全审核` 徽章。
    - `model-service-editor.tsx`：`KNOWN_PROVIDER_BRAND_NAMES` 补充 `'deepseek-official': 'DeepSeek'`，且按 Node 投影的 source 查找目录模型，官方直连隐藏改址控件，存量代理保留原地址和编辑权。
  - **iOS（原生同步）**：
    - `ModelServiceModels.swift`：为 `ModelServiceModel` 与 `ModelServiceCatalog.Model` 增加可选只读 `reasoning` 解码结构（缺省兼容旧节点）；核对并统一 `reasoningLevelLabel` 中 `off` / `max` 与 Web 助手设置页及模型服务页的中文译名（统一为「关闭」/「最高」等既有主产品术语，避免双端一处叫「最大」一处叫「最高」）。
    - `ModelServicesView.swift`：在服务列表模型行及非自定义模型编辑器能力区同步展示本地化只读推理档位与切换提示，并在 `availableCatalog` 与目录查表中使用与 Web 相同的 source 及改址规则。
  - **不做独立原型的依据**：本次前端改动属于已有「模型服务列表行」与「模型能力折叠面板」内的单行只读信息补充，不新增页面、不改布局骨架或交互流程，遵循 [Nano 前端体验与验收](../../../development/frontend-experience.md) 直接以设计条款指导实施，并在真实 Web/Desktop 浏览器与 iOS 编译/单测中完整验收。

### 6. DSH `0.4.0-rc.2` 核心运行时破坏性 API 迁移策略

**逐项按 `0.4.0-rc.2` 官方公开 API 完成零行为漂移迁移，覆盖全部 19 处 `tools.schemas` 调用、全部轨迹版本常量、离线评测宿主与顶层 `return` Workflow 兼容。**

| 破坏性变更 | 受影响位置 | 迁移方案 |
|---|---|---|
| `ctx.tools.resolve()` 移除 | `packages/dsh-integration/src/{prompt-assembly.ts,computer/host.ts}`、`tests/personal-security.test.ts`、`dsh-agent-context` | `prompt-assembly.ts` 直接调用 `ctx.systemPrompt.assemble({ ...assembleContextFor(agent, signal), modelSelection })`；`computer/host.ts` 调用 `root.ctx.tools.execute({ agent: root, signal: boundSignal, calls: [...] })`（不传 `toolSet`）。 |
| `ctx.tools.schemas()` 迁至 `ctx.tools.getAll()` | 9 个生产文件共 19 处调用：`packages/dsh-integration/src/{agent-config.ts,capabilities.ts,evaluation/control.ts,index.ts,knowledge/dreaming-agent.ts,local-workers/manager.ts,mcp/dynamic-mcp.ts,policy/codex.ts,workspace-tools.ts}` + 3 个测试文件 | 全部迁移至 `ctx.tools.getAll(scope)`；在仅需纯 schema 字段处（如 `policy/codex.ts:176` 发给审核员的 `action.schema`）显式投影 `{ name, description, parameters }`，不泄漏可执行函数引用。 |
| `ctx.agents.create()` 拒绝 `seed` / `isSeeded` | `packages/dsh-integration/src/{owned-sessions.ts,policy/review-session.ts}` | 改为先通过 `ctx.sessionData.create(sessionId, meta, { seed, inheritedEventCount })`（或 `buildForkCreation`）构造可写 `SessionData`，再调用 `ctx.agents.createFromData(data, { agentOptions, setup })`。 |
| `dsh-workflow` 整包停止发布 | `workflow/{engine,state,catalog,tool}.ts` | npm 固定版本返回 404。保留仓内现有 `NanoWorkflowEngine`，直接注册为公开 Cordis Service，运行记录、结果和请求只定义产品已有字段，维持既有通知和日志。上游同时移除子执行 outputSchema。仅显式传 schema 的 Workflow 子执行在创建作用域挂载 structured_output，调用公开 JSON Schema 校验和 concludeTurn，在子作用域保留必须用此工具交付的指引。每次子执行尝试仅采纳第一份通过最终 tools/result 的提交，tools.guard 禁止同批后续调用（含写操作）或覆写。嵌套调用还须其外层成功。无效提交可在后续修正，缺失或无效不能回落为未校验文本。用受控样本覆盖错误、同批、无 schema 和父子隔离，并用 daily 真实模型完成一条带 schema 的 Workflow，观察请求、工具与最终值。脚本仍由 DSH PTC 执行，子执行仍用原生 subagent；不复制上游引擎、不混装旧 DSH。以既有 Workflow 套件和真实活动/恢复路径核对。 |
| `ptc-runtime` 移除 `executionMode: per-call`（仅 `scoped-repl`） | `packages/dsh-integration/{cordis.patch.yml,src/workflow/guest.ts,src/workflow/engine.ts}` | 删除 `executionMode: per-call`；`workflowProgram(script, args)` 将 `${script}` 包裹在 `await (async () => {\n${script}\n})();` 中作为末尾表达式求值，100% 保持存量含顶层 `return` 的 Workflow 脚本与测试语义；`engine.ts` 继续省略 `stateOwner` 保持每次运行隔离上下文。 |
| `dsh-session` / `dsh-session-store` 拆分 | `packages/dsh-integration/{package.json,src/evaluation/{halo-runtime,history,dolphinbench-runtime}.ts}`、`evals/` | 新增 `@deepseek-ai/dsh-session-store@0.4.0-rc.2` 与 `@deepseek-ai/dsh-session-data@0.4.0-rc.2` 依赖；评估宿主中 `Session` 等运行时值改从 `@deepseek-ai/dsh-session-store` 导入，同步核查 `evals/{global_agent_redteam/redteam-stub-plugin.mjs,pa_owner_boundary/worker-stub-plugin.mjs}` 与 `tsc -p evals/tsconfig.json`。 |
| `MessageSourceMap` 迁至 `@deepseek-ai/dsh-llm/types` | `packages/dsh-integration/src/{input-source,model-fallback,index,workflow/tool,knowledge/document-memory}.ts` 及测试、`dsh-agent-context` | 全部 `declare module '@deepseek-ai/dsh-llm'` 中的 `MessageSourceMap` 扩展迁移至 `declare module '@deepseek-ai/dsh-llm/types'`。 |
| `dsh-tool-executor-ptc` 更名 `dsh-tool-registry-ptc` | `packages/dsh-integration/{package.json,src/policy/{retained-instructions,sources}.ts,tests/capabilities.test.ts}`、`packages/trajectory-ui/package.json` | 统一替换为 `@deepseek-ai/dsh-tool-registry-ptc@0.4.0-rc.2`（保留 `./types` 与 `./client` exports）。 |
| `dsh-compaction-basic` 变化 | `packages/dsh-integration/src/compaction.ts` | 核对 `BasicCompactionConfig` / `maxOverflowRetries` 与新 `retainTail: false` 默认值兼容性，保留 `compactFocused` 焦点总结与 preset 委托守卫，验证压缩后自动延续当前推理档位。 |
| 版本常量与 Desktop 打包裁剪表 | `packages/product-contracts/src/trajectory.ts:3`、`packages/dsh-trajectory-viewer/{build.mjs:10,src/boot.jsx:75}`、`packages/dsh-integration/src/index.ts:870`、`SPEC.md:9`、`.agents/skills/verify-context-cache-prefix/SKILL.md:59`、4 个轨迹测试、`scripts/desktop_archive_graph.py` | 版本常量全部同步至 `'0.4.0-rc.2'`（`build.mjs` / `boot.jsx` 与 `TRAJECTORY_VERSION` 保持单一值一致）；同步 `ALTERNATE_CLI_PACKAGES` 移除已退役的 4 个旧包并补齐 `0.4.0-rc.2` 新增 alternate CLI / experimental 包。 |

### 7. 轨迹查看器（`@nano/trajectory-ui` + `@nano/dsh-trajectory-viewer`）隔离升级至 React 19 与 `0.4.0-rc.2`

**将 `@nano/trajectory-ui` 与 `@nano/dsh-trajectory-viewer` 的 DSH 依赖升级至 `0.4.0-rc.2`，React 升级至 `19.3.x`（严格隔离在轨迹查看器包与独立 iframe 内，不牵连 `src/IM/frontend` React 19.2.4），按 `0.4.0-rc.2` 重基线 6 个 unified diff 补丁并同步 `upstream.json`、`TRAJECTORY_VERSION`、`build.mjs` 与 `boot.jsx`。**

- **理由**：DSH `0.4.0-rc.2` 全部 `@deepseek-ai/dsh-client-ui-*` 包已升级至 React 19，而 `packages/dsh-trajectory-viewer` 在沙箱 iframe 内自带完整 `staticModules`，React 19 升级零外溢至主前端。
- **拒绝备选**：不顺带升级 `src/IM/frontend`。

## 接口与数据流

### 核心交互流程（新配 DeepSeek 官方直连 & 存量老节点平滑衔接）

```mermaid
sequenceDiagram
  participant UI as Web/Desktop/iOS UI
  participant IM as apps/im-server (onboarding.ts)
  participant Node as apps/node (ModelSetup / NodeConfig)
  participant Probe as Disposable ModelProbeRuntime
  participant Live as Live DSH 0.4.0-rc.2 Runtime
  participant DS as DeepSeek Official API

  Note over UI,DS: 场景 A：新建 DeepSeek 官方直连
  UI->>IM: POST /im/v1/nodes/:id/setup {action:"status"}
  IM->>Node: node.setup.request
  Node-->>IM: catalog 含 deepseek-official + services[].models[].reasoning (只读)
  IM-->>UI: setupStatus 白名单透传 reasoning
  UI->>IM: verify_save (source="deepseek-official", api_key)
  IM->>Node: node.setup.request (sealed)
  Node->>Probe: prepareModelProbeProfile (含 deepseek-auth + llm-deepseek) + model.setup.test
  Probe->>Probe: ctx.credentials.set(DEEPSEEK_API_KEY, key)
  Probe->>DS: Anthropic Messages 试答 + /models 列表
  DS-->>Probe: READY + 官方可用模型
  Probe->>Probe: resolveModelReasoningInfo("deepseek-official", model) -> off/low/high/max, default=high
  Probe-->>Node: resolved_models
  Node->>Live: model.setup.stage (官方路由，受管文件凭据)
  Node-->>UI: 保存成功；模型服务页显示只读档位；助手设置默认“高”

  Note over UI,DS: 场景 B：存量老节点（config.yaml 保留 provider=deepseek）升级启动
  Node->>Node: effectiveDshProvider(deepseek, native=true) -> "deepseek-official"
  Node->>Live: initialize(providers) [普通分区 & PA 分区经 runtime-control-rpc 同步]
  Live->>Live: 仅原内置官方路由，若 refs.DEEPSEEK_API_KEY 为空且 records['llm-pi-ai/deepseek'] 存在 -> 幂等写入 refs.DEEPSEEK_API_KEY
  Live->>Live: llm-pi-ai 仅接收非 DeepSeek providers；llm-deepseek 接管 deepseek-official
  Live->>DS: 历史会话、备用链、安全审核与 Worker 均以 deepseek-official 运行，未选档位默认 high
```

### 跨层契约与模块接口增量清单

1. 生成目录只含可公开的模型属性和可选推理元数据。复用现有 `kind: selectable | fixed` 输出类型，贯通 `node-rpc`、`im-onboarding-http` 和 IM 白名单，保留旧节点缺省语义；输入和密封负载不回传只读字段。
2. `runtime-control-rpc` 的 `model.setup.catalog` 保留上下文窗口、输出上限、模态、推理信息。已选官方模型仅通过已有 providers 传送，存储适配由 integration 负责，不新增通用凭据读写面。事务恢复如需区分旧记录，快照仅传与该条路由对应的必要值。
3. 配置、检查器、探测器、运行中更新、分区与离线归档共享同一份 provider 投影，Node 通过 `@nano/dsh-integration/client` 取得 profile 补丁。模型引用与上游路由名分离。Agent 的能力、Worker 和默认调用复用同一选择结果。

### Agent Context Engineering 影响与验证

本 unit 涉及模型可见上下文、工具声明装配、上下文压缩与内置随包 Skill 更新，按 [Agent Context Engineering](../../../development/agent-context-engineering.md) 明确影响与验证：

- **Consumer**：全部 DSH 主 Agent（Global / PA / SingleThread）、子 Agent、Workflow 子执行、独立安全审核员（`review-session.ts`），以及按需加载 `nanoassistant-docs` / `nano-plugin-development` 的 Agent。
- **Context Lifecycle & Before/After**：
  - **系统提示与工具声明（`prompt-assembly.ts` / `dsh-tools` / `dsh-base`）**：Before 通过 `ctx.tools.resolve` 与 `ctx.tools.schemas` 获取声明；After 全面迁移至 `0.4.0` `ctx.tools` 根注册表与 `ctx.tools.getAll`，`dsh-base` 以 `working-directory-context` 替代旧 `tool-working-directory`、显式禁用 `session-environment`（防止多目录路径渗入模型上下文）；`tool-bash`/`tool-pwsh` 执行层兼容省略 `description`。模型看到的声明仍可能要求提供描述。
  - **上下文压缩与无摘要换窗（`compaction.ts` & `dsh-agent-context`）**：`dsh-agent-context` 升级至兼容 `0.4.0-rc.2` 版本，保持 `notes`/`history`/`new_context`/`get_context_remaining` 四个固定工具语义、位置与静态提示词前缀不变；`BasicCompactionEngine` 压缩后延续当前会话推理档位。
  - **DeepSeek 原生直连请求语义**：Before 走 `llm-pi-ai` 时未选档位默认发 `thinking: disabled`；After 走 `llm-deepseek` 默认 `thinking: enabled, effort: high`，并在 `deepseek-flash` 上启用 `systemPromptUpdate: 'in-history'` 与 `toolUpdate: 'addition-only'` 保护 KV Cache 前缀。
  - **随包内置 Skills 同步**：更新 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md`（内置模型只读推理档位展示与 DeepSeek 四档默认行为）及 `getting-started.md`（Node `24.22.3`）；核对 `packages/personal-assistant/assets/skills/nano-plugin-development/` 中引用的 DSH API 与 `dsh-agent-context` 描述，确保与 `0.4.0-rc.2` 一致并通过 `sync-builtin-skills.test.ts`。
- **Interactions**：与 `verify-context-cache-prefix` 前缀稳定性、独立安全审核员（`review-session.ts` 迁至 `sessionData` + `createFromData` 后的只读上下文隔离）以及 `subagent_fork` 继承当前轮次上下文协同工作；禁用 `session-search-sqlite`、`auxiliary-model*`、`session-environment` 确保零未授权工具或提示词泄漏。
- **Validation**：投影至 M1/M2 退出标准与 `agent-context-review` 审查编组——运行提示词装配/压缩/安全审核/随包 Skill 同步单测、`verify-context-cache-prefix`、以及通过受控本地 Mock 上游抓取验证 DeepSeek 原生直连与 `llm-pi-ai` 的实际出站 HTTP 请求体。

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
|---|---|---|---|
| `Web` | `native-sync` | `src/IM/frontend/src/features/settings/models/`（`compact-model-row.tsx`、`model-services-list-view.tsx`、`model-service-editor.tsx`、`model-services-panel.tsx`）新增内置模型只读推理档位与切换提示、补充 `deepseek-official` 品牌名与存量 `deepseek` 目录兼容，并适配同步后的 `packages/dsh-trajectory-viewer` React 19 iframe；`web-im-and-agents.md` 命中 `settings` Journey 门禁，核实助手设置页 `retained` 并在 `review.md` 登记 `agent-edit.test.tsx`。 | M2：Vitest 前端单测（`models-page.test.tsx`、`agent-edit.test.tsx` 等）+ `pnpm check:client-contracts` + 隔离真栈 Playwright 真实浏览器走查与录屏（模型服务页 + 助手设置页 + Agent Work 轨迹查看器）。 |
| `Desktop (macOS)` | `native-sync` | 界面共享 `src/IM/frontend` 与轨迹查看器；原生壳 `apps/desktop/src/local_node/{bundle.rs,seed.rs,tests.rs}`、打包脚本 `scripts/{build-desktop-archives.py,desktop_archive_graph.py}` 与 `packaging/desktop/macos/{mac-candidate.sh,smoke.sh}` 同步升级内置 Node 至 `24.22.3` 并更新 DSH `0.4.0-rc.2` 打包依赖裁剪表。 | M1/M2：`cargo test`（`apps/desktop`）+ `tests/unit/test_desktop_packaging.py` + `tests/contract/test_runtime_dependency_contract.py` + `tests/contract/test_trajectory_fork_materialization.py`。 |
| `Desktop (Windows)` | `native-sync` | 界面共享 `src/IM/frontend` 与轨迹查看器；原生壳 `apps/desktop/src/local_node/{bundle.rs,tests.rs}` 与 `packaging/desktop/windows/{DesktopGatewayHost.cs,smoke.ps1}` 同步升级内置 Node 至 `24.22.3`，Windows `pwsh` 兼容由 Node/DSH 公共层承接。 | M1/M2：`cargo test`（`apps/desktop`）+ `tests/unit/test_desktop_packaging.py` + `windows-cli-runner-and-workflows.test.ts` + CI Windows smoke 校验。 |
| `iOS` | `native-sync` | `src/IM/ios/NanoIM/Features/Me/{ModelServiceModels.swift,ModelServicesView.swift}` 同步解码内置模型只读 `reasoning`、展示只读推理档位与切换提示、统一档位中文译名，并在 `availableCatalog` 与编辑器目录查找中兼容 `deepseek-official` 与存量 `deepseek`；核实 `settings/iOS`（`AgentConfigView.swift`）为 `retained` 并在 `review.md` 登记 `AgentContractsTests.swift`。 | M2：iOS 编译与契约/单测（`src/IM/ios/scripts/ci-test.sh`，含 `AgentContractsTests.swift` 及模型服务只读字段解码/旧节点兼容测试）。 |
| `Node (macOS / Windows / Linux)` | `native-sync` | `apps/node/src/{providers.ts,model-setup.ts,model-probe.ts,configuration.ts,capabilities.ts,capability-requests.ts,guardrail-service.ts,worker-models.ts,runtime-hosts.ts,runtime-partitions.ts,solo-bridge.ts,evaluation-archive.ts,main.ts}`、`packages/dsh-integration/`、`packages/product-contracts/` 与 `apps/im-server/src/onboarding.ts` 完成 DSH `0.4.0-rc.2` 升级、DeepSeek 原生直连与全控制面存量兼容、默认推理一致性及静态目录防漂移。 | M1/M2：`packages/dsh-integration`、`apps/node`、`apps/im-server`、`packages/product-contracts` 全量受影响 Vitest 测试 + `pnpm check:client-contracts` + `python3 scripts/check_platform_parity.py` + 隔离真栈实测。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| **编组 1：架构、契约与代码正确性审查** | DSH `0.4.0-rc.2` 全部破坏性 API 迁移（含 19 处 `tools.schemas`）、Node `24.22.3` 全交付载体同步、`cordis.patch.yml` 禁用收敛、`product-contracts` / `onboarding.ts` / `runtime-control-rpc.ts` 契约闭环、`deepseek-official` 原生直连与全控制面存量 `deepseek` 兼容、`BUILTIN_MODEL_CATALOG` 生成与坏入口过滤、React 19 轨迹 fork 重基线、离线评测宿主与 Desktop 打包图是否完整无遗漏且不破坏架构红线？ | `change-code-review`（M1 与 M2 终检） | 审查完整 `git diff`、delta-spec 与自动化证据：`pnpm typecheck`、`pnpm build`、`pnpm check:client-contracts`、`tsc -p evals/tsconfig.json --noEmit`、`cargo test`、`tests/contract/test_runtime_dependency_contract.py`、`tests/contract/test_trajectory_fork_materialization.py`、`tests/unit/test_desktop_packaging.py`、`python3 scripts/check_platform_parity.py`、`builtin-model-catalog-drift.test.ts`、`sync-builtin-skills.test.ts`、`packages/dsh-integration` / `apps/node` / `apps/im-server` 与 iOS 测试结果。 |
| **编组 2：模型上下文、出站请求与缓存前缀审查** | 升级至 `0.4.0-rc.2` + `dsh-agent-context@0.4.x` 后，模型实际可见的系统提示词、工具清单、压缩保推理档位、`subagent_fork` 上下文、禁用插件隔离（无 `session-environment` / `session-search-sqlite` 泄漏）、随包 Skills 准确性，以及 DeepSeek 原生直连与 `llm-pi-ai` 默认推理档位的**真实出站 HTTP 请求体**是否与界面声明 100% 一致且不破坏提示缓存前缀？ | `agent-context-review`（M2 终检，真实模型交互另见 Runbook，抓包复用编组 3 隔离真栈） | 使用隔离真栈 + 受控本地 Mock Anthropic/OpenAI 上游抓包核验实际发出的 HTTP 请求（DeepSeek 默认 `high`、切换 `off/low/high/max`、`llm-pi-ai` 默认与显式档位）；执行 `verify-context-cache-prefix` 校验 Global/PA/子 Agent 提示词前缀稳定性；抽检 `prompt-assembly` 快照与 `nanoassistant-docs` / `nano-plugin-development` 文案。 |
| **编组 3：多端模型配置体验与完整用户旅程审查** | 终端用户在真实隔离栈中能否清晰完成：① 新节点添加 DeepSeek 官方直连、查看模型服务页只读推理档位、在助手设置与 `/effort` 中切换四档且默认行为一致；② 存量 `deepseek` 老节点升级后无感恢复对话、保留 `/effort`、安全审核正常并支持编辑该服务；③ 浏览更新后的内置目录无坏入口且自定义 API/外部 CLI 互不混同；④ 在 Agent Work 中正常打开活跃与历史执行轨迹（React 19 同步后无白屏/错乱）？ | `frontend-experience-review` + `product-journey-review`（M2 终检，复用同一隔离真栈） | 通过 `./scripts/e2e-up.sh` 启动隔离 IM + Node + DSH `0.4.0-rc.2` 真栈 + 受控本地 Mock DeepSeek/OpenAI 端点（不发起付费实调），在真实 Web 浏览器（桌面 `1440×900` 与窄屏 `390×844`）操作完整用户旅程并检查画面/交互/轨迹 iframe，复用 iOS 编译与单测结果核对双端一致性，核验 Runbook 的真实交付载体。 |

**关键旅程录屏**: **需要交付录屏**。录制平台与视口：Web（桌面 `1440×900`），针对真实隔离真栈（通过 `DEEPSEEK_BASE_URL` 接入受控本地 Mock DeepSeek 端点）录制一条连续旅程（无需前后对照，重点验证目标能力闭环）：① 模型服务页浏览已同步内置目录 → 添加内置 DeepSeek 服务并验证保存 → 查看内置模型只读推理档位与切换入口提示；② 助手设置页查看 DeepSeek 默认推理档位（高）与四档选项（关闭/低/高/最高）并切换；③ 聊天发起对话及 `/effort` 切换并在 Agent Work 中打开原生执行轨迹验证渲染与父子范围导航正常。录屏按仓库规则留在 `~/.cache/nano-evidence/journeys/feat-1273-dsh-040-upgrade/`，不提交、不放进 PR；审查仅记观察和版本。

## 契约层增量 (delta-spec)

- `gateway`（`docs/specs/gateway/agent-capabilities.md`）：
  - **更新 Requirement `每模型推理能力由 Gateway 配置声明并安全上报`**：
    - *保留既有 Scenario*：`配置新增或调整模型档位后 IM 无需发布即可使用`、`fixed 模型不接受独立推理强度`、`配置或已保存档位不再合法时不静默替换`。
    - *更新 Scenario `内置服务商模型自动继承 DSH 目录推理能力` 并新增 Scenario `DeepSeek 官方直连走 DSH 原生模块且默认推理档位与实际请求一致`*：明确 ① DeepSeek 官方 API Key 直连由 DSH 原生 `llm-deepseek`（`deepseek-official`）承接，支持 `off/low/high/max` 四档且默认高强度（`high`），并平滑兼容升级前已保存 `native: true, name: 'deepseek'` 的存量节点（含主对话、备用链、安全审核、DSH Worker、`/effort` 与独立 PA 分区）；② 对任意内置或自定义可调推理模型，未显式指定 `reasoning_effort` 时，Gateway 上报给客户端展示的默认档位与实际发往模型的推理行为严格一致；③ 静态内置目录与锁定 DSH 版本确定性同步并过滤不适用单 API Key 表单的服务商（不影响存量已配置服务商）。
  - **更新 Requirement `由节点验证并持久化模型连接` / `模型服务修改经验证后持久生效`**：
    - *保留既有 Scenario*：全部既有验证、密封、按变化测试、依赖保护与防跨源凭据 Scenario 保持不变。
    - *补充 Scenario 条款*：模型状态与目录投影提供只读推理档位，官方连接鉴权后反映当前候选但不擅自添加模型。旧官方服务继续可用，代理凭据按来源隔离，换钥失败可恢复，移除服务清理所属凭据，Solo→Team 可识别原服务。
- `im`（`docs/specs/im/agents-nodes.md`）：
  - **更新 Requirement `API 接入与日常模型服务管理共用电脑上下文`**：
    - *保留既有 Scenario*：`局域网团队分批升级节点凭据保护`、`首次 API 接入`、`编辑模型服务的验证反馈`、`未完成保存保留草稿`、`依赖保护`。
    - *更新 Scenario `日常新增和编辑`*：补充在 Web / Desktop 模型服务页对内置服务商模型以只读方式展示支持的推理档位与切换入口提示，官方直连地址固定，旧代理保留既有编辑。新增服务商目录过滤不适用单 API Key 表单的服务商并按规范映射兼容存量 `deepseek` 编辑，自定义 API 与外部 CLI 边界保持独立。
- `im`（`docs/specs/im/ios-client.md`）：
  - **更新 Scenario `创建与模型服务`（`docs/specs/im/ios-client.md:280`）**：补充 iOS 原生模型服务列表与编辑页对内置服务商模型同步以只读方式展示支持的推理档位与切换入口提示，并与 Web 统一档位中文译名及存量 `deepseek` 兼容。
- `im`（`docs/specs/im/agent-work.md`）：`no spec delta`（轨迹查看器同步至 DSH `0.4.0-rc.2` 与 React 19 保持既有全部用户可观察行为不变）。
- `gateway`（`docs/specs/gateway/service-lifecycle.md`）：`no spec delta`（Node 最低版本基线与锁文件属于工程构建约束，不改变现有生命周期对外消费者保证）。

## 风险与回退

- **风险 1：`dsh-agent-context` 外部包协同升级延迟或 API 细微漂移**
  - *缓解*：作为 M1 Step 0 先行发布兼容 `0.4.0-rc.2` 的 Release tarball（核对 `tools.getAll`、`dsh-session-store`、`@deepseek-ai/dsh-llm/types`），并在 Crewden 隔离单测中运行 `agent-context-default.test.ts` 与 `verify-context-cache-prefix`。
- **风险 2：存量节点 `deepseek` 配置与凭据在普通分区 / PA 分区 / Solo→Team 导入 / 安全审核中的边界遗漏**
  - *缓解*：全部控制面统一走官方路由判断与 profile 拆分，且 `runtime-control-rpc.ts` 通过已有受管快照传递，不透传任意 refs；M2 编写覆盖「老节点冷启动读取旧 `records['llm-pi-ai/deepseek']` 并发起对话/保留 `/effort`/运行安全审核」「PA 独立分区同步」「编辑存量 `deepseek` 与禁止重复添加 `deepseek-official`」「Solo→Team 导入归并」「移除老 `deepseek` 双清理」的全链路自动化测试。
- **风险 3：`scoped-repl` 下 Workflow 脚本语义边缘差异**
  - *缓解*：`workflowProgram` 使用 `await (async () => { ... })();` 精准还原 `per-call` 函数体语义，M1 跑通全部 6 个 `workflow-*.test.ts` 与 PA `workflows.test.ts` 套件验证。
- **风险 4：`@nano/trajectory-ui` 6 个 fork patch 重基线与 React 19 运行时兼容**
  - *缓解*：逐文件比对 `0.2.2-rc.5 → 0.4.0-rc.2` 上游源码重基线 patch，更新 `TRAJECTORY_VERSION` / `build.mjs` / `boot.jsx`，跑 `materialize-fork.mjs`、`test_trajectory_fork_materialization.py` 并在隔离真栈真实浏览器打开 Agent Work 实测。
- **风险 5：Node.js `24.22.3` 全交付载体不一致**
  - *缓解*：统一更新 `package.json`、`Dockerfile`、CI、`scripts/build-desktop-archives.py`、`apps/desktop/src/local_node/*`、`packaging/desktop/*`、`scripts/mini_ios/*` 与随包文档，并通过 `cargo test`、`test_desktop_packaging.py` 与契约测试门禁拦截遗漏。
- **回退方案**：
  - 所有变更严格限定在 `unit/feat-1273-dsh-040-upgrade` 独立分支与 PR，合并前零影响主干；
  - 不改存量服务引用，回退时按部署提示词恢复旧版程序、配置与匹配的凭据快照。

## 一次性部署迁移

首次部署含该升级的源码节点必须先核对 Node，见 [部署提示词](deployment-prompt.md)。Desktop 与容器自带运行时。存量模型由正常读写路径兼容，不执行离线用户数据改写。

## Runbook for Reviewer

- **真实交互**：另起 daily 隔离实例，复用项目现有订阅测试路由及合成任务，取证真实模型收到的指令、工具、随包 Skill、调用结果后的继续请求、fork 当轮上下文和最后交付；不接个人付费 API。受控上游只用于可重复的请求字段、出错场景、升级和浏览器流程。观察者可访问活栈和脱敏原始材料，全部收口再回收。
- **交付载体**：用实装的 24.22.3 冻结安装、打包并从实际产物启动，核对进程、依赖裁剪和功能。参照 desktop-candidate 的安装与 DSH smoke 以及 docker-im 的镜像构建、容器启动和轨迹资源检查；不得发布安装器或镜像。隔离副本重演旧版切换、幂等复检和恢复。运行 macOS 归档 / 原生冒烟和 Windows CI 相应作业，检查 Dockerfile 与镜像实际构建条件，按最终结果逐项记录环境限制。不得用源码断言代替载体实测。

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 全栈（IM Server + Web 前端 + Node/Gateway + DSH `0.4.0-rc.2`） | `./scripts/e2e-down.sh`（工作树根目录执行） | `pnpm install --frozen-lockfile && pnpm build && ./scripts/e2e-up.sh` | `curl -sf http://127.0.0.1:<im_port>/healthz`（具体隔离端口见 `e2e-up.sh` 输出状态文件）且目标节点状态为 `online` |
| 受控本地 Mock 上游（DeepSeek Messages + OpenAI 兼容端点） | 随验收脚本退出清理（`Ctrl+C` 或停止进程） | 启动本 unit 验收夹具的本机回环 HTTP Mock 服务（记录实际出站请求头与请求体 `thinking` / `output_config.effort` / `reasoning_effort`），并在启动隔离节点环境变量中注入 `DEEPSEEK_BASE_URL=http://127.0.0.1:<mock_port>`（`dsh-llm-deepseek@0.4.0-rc.2` 原生支持从可信启动环境读取 `DEEPSEEK_BASE_URL` 覆盖官方默认地址，同时保持 `DEFAULT_MODELS` 与四档默认 `high` 行为不变；官方列表拉取与刷新按 §4 保持官方 origin 并在隔离进程拦截 HTTP 到编辑器验证，全程零公网付费调用） | `curl -sf http://127.0.0.1:<mock_port>/health` 返回 `200` |

**Review 驱动方式**:
- **M1 验收**：在工作树内执行 `pnpm typecheck && pnpm build`、`tsc -p evals/tsconfig.json --noEmit`、`cargo test`（`apps/desktop`）、Python 契约/打包单测、`packages/dsh-integration` 全量 Vitest 回归、`sync-builtin-skills.test.ts` 与 `verify-context-cache-prefix`。
- **M2 验收**：通过 `./scripts/e2e-up.sh` 拉起隔离真栈并配合 `DEEPSEEK_BASE_URL` 本地 Mock 上游，在真实浏览器（Playwright / 桌面 `1440×900` + 窄屏 `390×844`）沿真实产品入口操作模型服务页、助手设置页、聊天 `/effort` 与 Agent Work 轨迹查看器，核验 Mock 上游捕获的实际出站请求体与界面默认档位一致，运行 `pnpm check:client-contracts`、`python3 scripts/check_platform_parity.py`、`verify-context-cache-prefix` 与 `src/IM/ios/scripts/ci-test.sh`。验收结束后执行 `./scripts/e2e-down.sh` 回收全部临时进程与端口。

**验收前置**:
- **仓外先决条件**：`Mrchen116/dsh-agent-context` 兼容 `0.4.0-rc.2` 的 Release tarball 已发布并可在 npm/GitHub Release 拉取（M1 Step 0 完成）。
- **本机环境**：Node.js `^24.22.3 || >=26.13.1`（运行 `node -v` 核验）、`pnpm`、Rust `cargo`（校验 `apps/desktop`）及 macOS Xcode（`xcodebuild -version`，执行 iOS 单测）。无需真实付费 LLM API Key（严禁无授权发起付费调用）。

## Milestones

> 拆分依据：M1 与 M2 属于可独立分阶段验证的两条正交架构变化——M1 纯粹完成 DSH `0.2.2-rc.5 → 0.4.0-rc.2` 内核、伴随包、轨迹查看器、离线评测宿主与全平台 Node `24.22.3` 打包基线升级并建立零退化绿线；M2 在已验证稳定的 `0.4.0-rc.2` 底座上实施 DeepSeek 原生直连、跨层契约透传、静态目录生成器、默认推理一致性修复与多端只读展示。拆分可彻底隔离“上游内核破坏性变更问题”与“业务模型配置改动问题”，降低单轮调试与审查复杂度。

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | DSH `0.4.0-rc.2` 内核、`dsh-agent-context`、轨迹查看器与 Node `24.22.3` 打包基线升级 | 无 | A | 仓外先决：`Mrchen116/dsh-agent-context` 发布 `0.4.0-rc.2` 兼容 Release；仓内：`package.json`、`pnpm-workspace.yaml`、`pnpm-lock.yaml`、`Dockerfile`、`.github/workflows/*.yml`、`README*.md`、`SPEC.md`、`.agents/skills/verify-context-cache-prefix/SKILL.md`、`scripts/{build-desktop-archives.py,desktop_archive_graph.py,mini_ios/*}`、`apps/desktop/src/local_node/{bundle.rs,seed.rs,tests.rs}`、`packaging/desktop/{macos,windows}/*`、`packages/product-contracts/src/trajectory.ts`、`packages/dsh-integration/`（依赖、`cordis.patch.yml`、19 处 `tools.schemas→getAll`、`prompt-assembly.ts`、`computer/host.ts`、`owned-sessions.ts`、`policy/*`、`workflow/guest.ts`、`evaluation/*`、`compaction.ts`、`index.ts`、`client.ts` 及测试夹具）、`packages/trajectory-ui/`（6 补丁重基线、React 19、`upstream.json`）、`packages/dsh-trajectory-viewer/`（React 19、`build.mjs`、`boot.jsx`）、`evals/{global_agent_redteam/redteam-stub-plugin.mjs,pa_owner_boundary/worker-stub-plugin.mjs,context_handoff/README.md}`、`packages/personal-assistant/assets/skills/{nanoassistant-docs/references/getting-started.md,nano-plugin-development/*}`、`tests/{contract/test_mini_*,integration/test_e2e_ui.py}` | `[reviewer]` 既有助手对话、分支（fork）、备用模型切换、Workflow 脚本、上下文压缩（保留推理档位）、`subagent_fork` 上下文继承、单工作区审批与轨迹查看器功能零退化，暂不开放的 `0.4.0-rc.2` 插件无一暴露给用户或模型。<br>`[worker]` ① `dsh-agent-context` 发布兼容 `0.4.0-rc.2` 版本并锁定；② `pnpm typecheck && pnpm build && pnpm check:client-contracts` 与 `tsc -p evals/tsconfig.json --noEmit` 全仓通过；③ `cargo test`（`apps/desktop`）、`tests/contract/test_runtime_dependency_contract.py`、`tests/contract/test_trajectory_fork_materialization.py`、`tests/unit/test_desktop_packaging.py`、`tests/contract/test_mini_*.py` 与 `packages/personal-assistant/tests/sync-builtin-skills.test.ts` 全部通过；④ `packages/dsh-integration` 全量 Vitest（含全部 6 个 `workflow-*.test.ts` 与 PA `workflows.test.ts`、`agent-context-default.test.ts`、`compaction`、`owned-sessions`、`policy` 与离线评估测试）全绿；⑤ `verify-context-cache-prefix` 通过，证明升级后根/子 Agent 提示词前缀稳定。 |
| M2 | DeepSeek 原生直连（`llm-deepseek`）、跨层契约透传、内置目录自动同步、默认推理一致性与五端展示 | M1 | B | `scripts/generate-builtin-model-catalog.mjs`、`packages/product-contracts/src/{builtin-model-catalog.ts,node-rpc.ts,im-onboarding-http.ts,runtime-control-rpc.ts}`、`apps/im-server/src/onboarding.ts`、`packages/dsh-integration/src/{model-setup.ts,client.ts,configuration-inspector.ts,web.ts,index.ts}`、`packages/dsh-integration/tests/builtin-model-catalog-drift.test.ts`、`apps/node/src/{providers.ts,model-setup.ts,model-probe.ts,configuration.ts,capabilities.ts,capability-requests.ts,guardrail-service.ts,worker-models.ts,runtime-hosts.ts,runtime-partitions.ts,solo-bridge.ts,evaluation-archive.ts,main.ts}`、`src/IM/frontend/src/features/settings/models/{compact-model-row.tsx,model-services-list-view.tsx,model-service-editor.tsx,model-services-panel.tsx}`、`src/IM/ios/NanoIM/Features/Me/{ModelServiceModels.swift,ModelServicesView.swift}`、`packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md`、delta-spec 归并文件（`gateway/agent-capabilities.md`、`im/agents-nodes.md`、`im/ios-client.md`） | `[reviewer]` ① 新配 DeepSeek 官方直连自动同步官方模型，轻快版与旗舰版均支持关闭/低/高/最高四档，未手动指定时助手设置显示“高”且真实出站请求启用思考并采用 `high`，切换四档后下一轮请求实时生效；② 存量 `native: true, name: 'deepseek'` 老节点升级后无须重配即可恢复对话、保留 `/effort`、安全审核与独立 PA 分区及 Solo→Team 导入正常、可编辑原服务且禁止重复新增 `deepseek-official`，移除时彻底清理双份凭据；③ 零 API 与运行中节点的内置服务商目录均与 DSH `0.4.0-rc.2` 完全一致、过滤掉不适用单 API Key 表单的坏入口（存量已配置服务商仍可编辑），自定义 API 与外部 CLI 边界清晰不混同；④ Web/Desktop 与 iOS 模型服务页对内置模型只读展示支持档位与切换提示（术语一致），助手设置对任意内置/自定义可调模型的默认档位与真实出站请求 100% 一致；⑤ 隔离真栈中 Agent Work 活跃/历史轨迹（React 19）完整可用，关键旅程录屏交付完备。<br>`[worker]` ① `generate-builtin-model-catalog.mjs` 可确定性复现 `builtin-model-catalog.ts` 且强化后的 `builtin-model-catalog-drift.test.ts` 精确比对零漂移；② `apps/node`、`packages/dsh-integration`、`apps/im-server`、`src/IM/frontend`、`src/IM/ios` 相关单测/编译全绿（覆盖存量 `deepseek` 全控制面兼容、PA 分区 `runtime-partitions.ts` 同步、Solo→Team 归并导入、受控 Mock 出站请求头/体断言、过滤坏入口与只读 UI 渲染）；③ `pnpm check:client-contracts`、`python3 scripts/check_platform_parity.py`（并在 `review.md` 记录 `settings/Web` 与 `settings/iOS` `retained` 核查及 `agent-edit.test.tsx` / `AgentContractsTests.swift` 证据）与 `sync-builtin-skills.test.ts` 全绿；④ 隔离真栈端到端实测截图、关键旅程录屏与 `review.md` / delta-spec 完整落盘，并执行 `./scripts/e2e-down.sh` 回收资源。 |
