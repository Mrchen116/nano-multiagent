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
