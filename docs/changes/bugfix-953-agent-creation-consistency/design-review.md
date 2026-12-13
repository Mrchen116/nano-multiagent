# bugfix-953 设计审查

## Round 1

- reviewer target 为 Codex 独立 reviewer `/root/design953`，工作树 `codex/bugfix-953-agent-creation-consistency`，HEAD `1ec85c90e`。审查 incident、未提交 design（SHA-256 前缀 `6142a21d6eca`）、IM delta（`62c790bbea48`）及 M1 骨架。
- review_mode 为 full，mode_reason 为首次 Gate 2，覆盖审计 02、07、08 与 10 的 Web 部分。
- started_at 为 2026-12-13T18:52:01+09:00，completed_at 为 2026-12-13T18:54:45+09:00，duration 为 164s。

### Verdict

Issues Found，0 CRITICAL / 1 WARNING。

### Coverage 与证据

- **引擎与恢复**。手动新建经 `apps/im-server/src/control-routes.ts:415`，PA 代建经 `personal-agent-creation.ts:44-116`，桌面经 `apps/desktop/src/host_server.rs:2902-2922`，合流到 `agent-creation.ts:236-307`。首次 PA 另走 `personal-agent.ts:616-732`，先确认或恢复旧操作，再对新请求读目录。普通目录用 models.name 与 worker_runtimes，首次向导用 models.model 与 main_runtimes（`apps/node/src/model-setup.ts:173-198`）。共享纯选择逻辑、IM 核验授权与受理时机、Node 核验本机配置和探测的职责合理。当前 Node 找不到 API 服务商会抛错，外部目录项缺失却可跳过判断（`configuration.ts:352-354,501-519`）。设计涵盖纯订阅、API、混合、无模型列表的就绪 ACP、无引擎、换机及过期选择。保留原收据和签名意图比较可避免重试时另选引擎。未引入第二套运行时或新的缓存。
- **签名与克隆**。`apps/node/src/solo-bridge.ts:1484-1515,1567-1611` 保留源引擎和映射，组装简述与 ROLE。`apps/im-server/src/agent-signatures.ts:10-49` 当前把有介绍而无模式的资料判作 legacy，且 manual 会读取 description。设计第 3 项区分明确手写和默认仅手填，因此对于含简述的 Codex/ACP 新建，公开值必须为空，不能直接把携带私有描述的候选改成 manual 保存。DSH/Claude 可沿用隔离生成、空 ROLE、迟到保护和 PA 排除。以 IM 事务处理默认意图比各入口自行补模式更可靠，符合 `docs/specs/im/agents-nodes.md:1507-1512`。现有历史资料无需迁移。
- **Agent Context**。核对 `packages/dsh-integration/src/personal-security.ts:674-704`、`packages/cli-runtime/src/mcp/host-gateway.ts:424-461`、`packages/personal-assistant/src/personal-assistant.ts:450-464`、创建/管理 Skill、IM options 及 `personal-agent-management.ts:169-190,270-275,750-786`。模型从 options 取得目标与相容默认，空推荐应指导先配置或主动换机。切换先查 get 的目录、目标和版本，再带原消息引用更新。旧 Skill 的固定 dsh、内置工具漏列 main_runtime 与帮助文案需按设计同步。审批锁见 `control.ts:470-482`。实施审查须亲读真实 PA 输入、加载后的指导、选项与结果后的下一请求并比对落盘，尤其核对切换时模型和推理省略的语义。授权、版本和失败分支可配受控节点补证。未扩大强制确认、单线程创建、统计或原生 iOS 范围。
- **前端体验与旅程**。亲阅本工作树 `.e2e-953/before/{empty,solo,team}.png`（1440×900，实际 Web 页面、受控节点、模拟桌面上下文）。空电脑仍有可点的固定创建按钮，工作环境处于首屏下方。精简与开团队的本机向导均显示两个称呼输入框，缺少范围选择。与 `agent-create-page.tsx:329-354` 和 `onboarding-page.tsx:242-260,282-309,827-855` 一致。原有范围控件可复用，保留本机称呼、开启团队时显示范围与外部引擎风险、空电脑提示恢复即可，无须新原型。依据 `docs/specs/im/auth-tenancy.md:426` 和 `desktop-client.md:264` 区分精简与宿主类型。实际改后视觉、操作和模型效果留给实施审查。
- **范围、delta 与 M1**。单一 milestone 覆盖跨包共用语义，五端矩阵说明与 954/955 边界。现有录屏和同状态截图计划、真实模型私聊与真实 IM 受控矩阵适合本次页面和模型变化。无宿主安装包、协议迁移或部署任务。IM 新建与签名 delta 允许不同入口共用同一后台或各自挑选后统一校验，未限定内部实现。代管另有明确保留承诺，见 R1-W1。

### 历史问题闭环

首次审查，无历史问题。

### Issues

- **R1-W1 · PA 切换引擎时未传字段的契约相互冲突。** `design.md:16,38-41` 决定切换时清除未指定的旧模型与推理，当前 delta 仅新增创建场景。`docs/specs/im/personal-agent.md:151-167` 对同一切换明确承诺“仅更新显式提供的常规配置项，保留未提及字段不变”。例如主人只要求从 DSH 切到 Codex，PA 提交仅含 main_runtime 的 changes，按旧承诺会继续带入 API 模型及其推理档位，可能被目标拒绝。按设计清理又会违反现行契约。请在 `specs/im/personal-agent.md` 对相应 Requirement 做 MODIFIED，保留查询与越权等场景，限定真正跨引擎切换的模型与推理重置例外，显式相容值按请求使用、非法拒绝，同引擎局部修改保持未传值。也可改为调用方显式传清空值并使设计和模型指引一致。用只改主引擎与同引擎仅改名两种请求核对差异。

### Recommendations

- **R1-R1**。在 runbook 链接现有基线画面和隔离入口，注明首次创建使用无 PA 账号，daily 已绑定 PA 用于对话。用双配置准备出的实际 create_payload 经真实 IM 创建入口核对签名及拒绝结果，能覆盖克隆两侧字段交接。

### Author Resolutions

- R1-W1 accepted。新增 specs/im/personal-agent.md，完整保留原查询与越权场景，仅对实际切换引擎声明重置默认模型和推理的例外，在设计契约段引用。实施验证分别覆盖只切引擎与同引擎改名。
- R1-R1 accepted。Runbook 补充无 PA 账号、基线图与克隆真实载荷的核对路径。

## Round 2

- reviewer target 为 Codex 独立 reviewer `/root/design953`，HEAD `1ec85c90e`，design 与新增 personal-agent delta 的 SHA-256 前缀分别为 `ccbf0a981d78`、`c7f465cf8f04`。
- review_mode 为 closure，mode_reason 为修订仅消歧 R1 既定的跨引擎行为并补充 Runbook。retained_from: Round 1，incident、创建 delta、技术决策及 M1 均无变化。
- started_at 为 2026-12-13T18:55:22+09:00，completed_at 为 2026-12-13T18:55:42+09:00，duration 为 20s。

### Verdict

Approved，0 CRITICAL / 0 WARNING。

### Coverage 与历史问题闭环

- **R1-W1 closed**。作者接受并补充 MODIFIED。逐行比较 `docs/specs/im/personal-agent.md:151-167` 与 `specs/im/personal-agent.md:3-19`，仅更新场景的一行变化。与 `design.md:16,40` 一致，只改名保留未传字段，真正切换才重置未指定的旧模型与推理，显式相容值按请求采用，非法配置仍拒绝。列表与详情查询、授权、并发及离线保护均保留。作者已安排验证只改引擎和同引擎改名。
- **R1-R1 closed**。作者接受并在 `design.md:59` 区分无 PA 隔离账号与 daily 私聊账号，给出可访问的 `.e2e-953/browser.mjs` 和 `.e2e-953/before/`，明确以双配置真实生成的 create_payload 进入 IM 核对。此轮只验设计闭环，实际运行效果留待实施审查。

### Issues

无。

### Recommendations

无。

## Round 3

- reviewer target 为 Codex 独立 reviewer `/root/design953`，分支 `codex/bugfix-953-agent-creation-consistency`，HEAD `b5e2d605d`。incident、未提交 design、agents-nodes delta 的 SHA-256 前缀依次为 `3e3934da81b4`、`667eee7f3487`、`8caf841347ed`。
- review_mode 为 full，mode_reason 为用户补充了全引擎签名要求，改变生成资格和外部工具边界，新增依赖 M1 的 M2。按 incident 末节覆盖早期仅手填限制。
- started_at 为 2026-12-13T20:06:14+09:00，completed_at 为 2026-12-13T20:08:06+09:00，duration 为 112s。

### Verdict

Approved，0 CRITICAL / 0 WARNING。

### Coverage 与证据

- **M1 及用户边界**。与 `b58132f62` 对比，变更集中于本 unit。复核 `agent-creation.ts:224-235,276-311`、`personal-agent-creation.ts:51-70`、`personal-agent-management.ts:750-784,813` 和 `onboarding-page.tsx:74,297,859`，M1 的目标节点推荐、显式模式、引擎切换、恢复、单人及团队范围仍成立。M2 不改审批锁、单线程新建限制、PA 范围确认或统计，原生 iOS 交 955，未引入旧版迁移。
- **签名状态与契约**。两项 MODIFIED 正确对应 `docs/specs/im/agents-nodes.md:1507-1523`，保留原引擎推荐、恢复、签名可见范围和旧介绍保护。设计第 72–73 行覆盖创建、改名、ROLE 变更、空角色、显式重启、跨引擎手写及清空。M1 的 `apps/im-server/src/agent-signatures.ts:10-49,58-98` 有创建及心跳引擎限制，`control.ts:144` 另有写入限制，三处均在调整范围。复用签名记录，手写才取获准公开的内容，联系人仍由 `contacts.ts:13-20` 读签名。按数据来源区分自动单行 1–30 个 Unicode 字符、明显密钥检查及手写最多 80 字，允许英文、项目名称及术语。delta 未指定进程实现，允许满足同一隔离和权限约束的不同驱动。
- **真实组装与架构**。`apps/node/src/main.ts:715-719,1033` 将 IM 摘要请求接到 `AgentSignatures.generate`，复查前后 ROLE 摘要、资格和配置版本，按 agentId 经 `runtime-partitions.ts:457-519` 分发。DSH 复用 `packages/dsh-integration/src/index.ts:901-915` 的无工具直接请求。外部入口 `cli-main-runtime.ts:724-729` 和 `drivers/signature.ts:19-36` 现只支持有 API Key 的 Claude。原普通驱动 `drivers.ts:810-838` 启用 Antigravity auto，`acp-driver.ts:551-610` 可挂载 MCP 和复用会话。设计复用 CliProcess 与已有启动配置，另走最小无授权请求，避免继承这些行为。Node 负责角色和内容验证，IM 负责可见性、意图及落库，CLI 协议留在 cli-runtime，符合 SPEC.md 的分区边界，不需新增服务或模型。
- **Agent Context 与权限**。核对确认的 Prompt 与 `apps/node/src/agent-signatures.ts:6-30,83-97`。原中文、专名、复述过滤与新要求不相容，改成原文控制段加名字和 ROLE 数据、取最终文本符合要求。临时目录、stdin、独立登录请求与无工具通道可避免复用主会话。核对本机帮助记录 `.e2e-953/signatures/claude-help` 的 safe-mode 仍保留认证及内置工具，需按方案另关工具和 MCP。codex-exec 的 ephemeral、ignore-user-config、ignore-rules 各有独立作用，不能仅凭开关判定隔离。ACP 未提供通用工具关闭能力时，用户允许用提示约束并拒绝可观察工具或权限请求，禁止自动授权。第三方内部行为仍为显式限制。
- **体验和验收**。亲阅 M1 基线 `.e2e-953/comparison/after/codex.png` 和 `claude.png`，相同的角色与签名区域仅 Claude 有 AI 入口。复用 `agent-signature-field.tsx` 与新建、详情编辑的现有控件可消除差异，交互已明确，无须另做原型。M2 约定在同一状态比较新建与设置并录屏。按设计第 78–82 行，实施后独立核对真实 Web 到主模型结果、手写、清空、换引擎与迟到结果，以及模型所见 Prompt、PA 选项与指引、授权拒绝和进程清理。真实本地模型、真实 CLI 接回环、模拟订阅认证、Antigravity 未登录与自定义 ACP 子进程的证据边界清楚。模拟登录不能证明线上订阅成功。本轮不执行产品验收，不使用生产账号和私人资料。

### 历史问题闭环

- R1-W1 保持 closed。作者补充的 personal-agent delta 与 R2 哈希相同，`personal-agent-management.ts:750-759` 仅在切换时重置模型及推理，M2 不改变此分支。
- R1-R1 保持 closed。M1 的 Runbook 仍区分首次账号、已绑定 PA 和克隆实际载荷。M2 另交接生成证据，不沿用旧生成结果。

### Issues

无。

### Recommendations

- **R3-R1**。在临时 HOME 的用户指令和记忆中各放不同的虚构标识，核对真实出站请求里只有虚构名字与 ROLE 对应的数据。这样可以区分成功关闭加载与空目录本来就没有材料。

## Round 4

- reviewer target 为 Codex 独立 reviewer `/root/design953`，HEAD `79510439f`。未提交 design、agents-nodes delta 的 SHA-256 前缀分别为 `e618fa83515a`、`cfdeb586f1f1`。
- review_mode 为 delta，mode_reason 为 M3 增量仅涉及 Web 与 Desktop 共享的 PA 提示、语言及恢复展示。retained_from: Round 3，M1 选择与权限、M2 签名契约和执行路径均未改。
- started_at 为 2026-12-13T23:32:12+09:00，completed_at 为 2026-12-13T23:33:15+09:00，duration 为 63s。

### Verdict

Issues Found，0 CRITICAL / 1 WARNING。

### Coverage 与证据

- **权限与措辞**。对照 `docs/specs/im/auth-tenancy.md:158-179`、`docs/specs/gateway/personal-agent.md:97-101,207` 及 `packages/personal-assistant/src/personal-assistant.ts:39-41,496-502,771-777,831-837`，非 dsh 判断包含自定义 ACP。团队公开时回复同事、私有时转给自己名下团队公开或项目级助手，均无额外披露检查。原权限边界仍在。共享正文区分范围、建议 LLM API、详情讲来信及转发、不强制确认符合本轮要求。中英文应同时替换 `src/IM/frontend/src/i18n/{zh,en}.json` 的旧术语，实际双语等价留待验收。
- **入口与恢复**。亲阅 `.e2e-953/comparison/after/{solo,team,dialog}.png` 的既有入口，精简命名和聊天恢复没有提醒，团队文案集中在范围框内。对照 `onboarding-page.tsx:256-265,293-323,859-901`、`personal-agent-dialog.tsx:24-34`、`agent-detail-page.tsx:1809-1817` 及 `agent-behavior-fields.tsx:127-164`，将提醒从范围框的显隐条件分离、沿用当前选择与请求范围可解决遗漏，不必改变默认值或确认流程。IM `personal-agent.ts:50-55` 可回填 dsh 占位，`im-personal-http.ts:17` 允许缺少创建引擎。恢复时按原节点判断、未确认只作条件说明，不让预判结果改写提交或替换重试键。只读展示沿用已有 setup 与选择规则足够。
- **安装提示及验收**。当前 `onboarding-page.tsx:691-746,787-791` 已区分卡片状态和全局安装引导，全局引导已按无就绪项判断。设计保留不可选原因、无就绪恢复与 ACP 编辑重试，避免就绪时多余指引。局部共享文案和可键盘展开的详情已有明确决定，无需另建原型。真实 IM 加受控回执、Web 实际操作和同状态截图录屏适合本增量，未改变模型输入或运行载体。M3 不涉及 iOS、统计或一次性迁移。

### 历史问题闭环

R1-W1、R1-R1 维持 closed。R3-R1 为签名测试可选建议，M3 不影响该分支。

### Issues

- **R4-W1 · 修改提示时删去了私聊真实回复的既有保证。** 对比 `docs/specs/im/agents-nodes.md:1439` 和本单元 `specs/im/agents-nodes.md:31`，原有“进入私聊获得真实回复”缩减为“进入私聊”。无 API 用户创建成功、能打开私聊却不能收到回复，以后可能被该条误判为符合契约。请保留主人发出首条消息后能收到真实回复的结果，不要求自动发送第一条消息。M3 只改提示，不需要因此重跑无关模型验收。

### Recommendations

- **R4-R1**。私有态正文可把“对外分享”具体为“转发给你其他助手的内容”，避免与旁边的“不对外发言”产生歧义，英文同步采用相同受众。

### R4 作者处理

R4-W1 接受。首次引导的 delta 已恢复「发出首条消息可获得真实回复」的既有保证。M3 不改变模型调用或首条消息链路，本轮实测范围仍为创建前的提醒和配置回执。

R4-R1 接受。私有提示改为提醒转发给自己其他助手的内容，详情点明团队公开及项目级，保持中英指代一致。

## Round 5

- reviewer target 为 Codex 独立 reviewer `/root/design953`，HEAD `79510439f`。design 与 agents-nodes delta 的 SHA-256 前缀为 `5c525c635ebb`、`91179a8d5f79`。
- review_mode 为 closure，mode_reason 为作者只恢复原有首次私聊保证并明确私有态提示的转发对象。retained_from: Round 4，其余入口、运行时行为与验收边界未改。
- started_at 为 2026-12-13T23:33:49+09:00，completed_at 为 2026-12-13T23:34:01+09:00，duration 为 12s。

### Verdict

Approved，0 CRITICAL / 0 WARNING。

### Coverage 与历史问题闭环

- **R4-W1 closed**。作者接受。复核本单元 `specs/im/agents-nodes.md:31` 对照 `docs/specs/im/agents-nodes.md:1439`，现已保留无 API 用户进入私聊、发出首条消息后获得真实回复的保证，不引入自动发信。
- **R4-R1 closed**。作者接受。`design.md:86-87` 现将私有态提示的接收方明确为本人名下其他助手，详情说明团队公开与项目级转发，符合权限边界。中英实际显示留待实施验收。

### Issues

无。

### Recommendations

无。
