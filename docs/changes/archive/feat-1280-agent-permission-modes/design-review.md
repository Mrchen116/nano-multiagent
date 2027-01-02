# feat-1280-agent-permission-modes: Design Review

## Round 1

- **Reviewed HEAD**: `06578fb85e98ecd27b3988e3c83ae524af56856c`
- **Reviewer**: Independent `Gate 2 Design Reviewer feat-1280` (`full`)

### Verdict

**`Changes Requested`** (`5 CRITICAL` / `4 WARNING` / `3 INFO`)

### Findings Summary

- `R1-C1` [CRITICAL]: DSH Global/PA `ask` 审批卡闭环链路存在四处未闭合断点与非主人混入风险（`approval.ts` `inbox` 通道混载非主人/旁观、`dsh-integration/src/index.ts:756` 硬拒 `mode === 'global'` 且未传 `isMainAgent: true`、`worker-approvals.ts:90` 将 DSH 错标为 `codex`、`chat.ts:81` / `chat-codec.ts:82` 硬拒 `runtime: 'dsh'`）。
- `R1-C2` [CRITICAL]: DSH `localFullAuto` 遗漏外部事件/无人值守本地工具前置拦截、未界定 `full-auto` 下 `policy.enabled = true`、`setConfiguration` 未刷新 `ctx.permissionPresets`、以及 `index.ts:1404` `whenIdle` 阻塞模型与 `200 OK + mode_apply_timing: 'next_turn'` 协议冲突。
- `R1-C3` [CRITICAL]: 全引擎统一节点级默认模式缺少内置引擎存储（`gateway.runtime_default_modes`）、RPC/HTTP/Desktop 桥接、`NodeRuntimeEngineRow` 控件、跟随默认 Agent 热传播与 `pa-coverage.ts` 权限登记。
- `R1-C4` [CRITICAL]: IM 无现成消息级 `owner_only` 过滤机制，缺少“仅写已存在主人 1:1 私聊、不入 `relay_tasks`、不增未读、不覆写预览、防御性 viewer owner 门禁、`chatSystemNoticeSchema` 与跨端 WS 实时同步”闭环设计。
- `R1-C5` [CRITICAL]: 既有 `control.ts:855-862` `approval_mode_locked` 硬锁与指纹兼容未处理；PA 确认卡实际经 `managementNeedsApproval` → `crewden(action="request", operation="agent.update")` 路由；`agent_creation` 传非默认 `runtime_mode` 与 `pa.update` 自改权限边界未闭合。
- `R1-W1` [WARNING]: 高频核心界面（私聊顶栏桌面/窄屏、审批卡底部、节点引擎行、升权确认弹窗）缺少现状 UX 基线与布局层级契约。
- `R1-W2` [WARNING]: `agent-context-review`（设计模式）发现误写 `agent_creation(action="inspect")`（实际为 `action="options"`）、遗漏 `web-im-and-agents.md` 手册同步、缺少模型可见输出/错误样例及非主人隐私规则。
- `R1-W3` [WARNING]: `CliMainRuntime.registerAgent` `revision` 误休眠陷阱、挂起审批字段名 `pendingApprovals`、旧版 Claude/Codex CLI 模式支持探测与保存期校验、Codex 5 档 `approvalsReviewer` 映射及两处错误现状文件路径。
- `R1-W4` [WARNING]: Delta-spec 缺少对冲突 canonical Requirement（`agents-nodes.md` 锁定条款与 `tool-approval.md` 规则/熔断/`computer_use` 条款）的精确 `MODIFIED` 锚点及 Runbook 真实模型凭据/JOURNEYS 落地说明。
- `R1-R1` / `R1-R2` / `R1-R3` [INFO]: 建议将 M1 拆分为 `M1a` + `M1b`、由 Node 统一计算 `risk_tier`、明确跨端 WS 实时同步胶囊。

### Author Resolutions

- `R1-C1`: **accepted** — 在 `design.md` 决策 4 完整闭合全部 4 段链路：① 以 `this.sources.humanInputs(agent, { personal, participantInboxOnly: true })` 严格限定仅主人直连交互轮次返回 `'interactive'`，排除纯非主人群聊/PA 旁观/外部事件/无人值守；② 细化 `dsh-integration/src/index.ts:756` 放行条件并透传 `isMainAgent: true`、`runtime: 'dsh'`；③ `worker-approvals.ts:90` 读取 `agentCfg?.mainRuntime ?? 'dsh'` 不再错标 `'codex'`；④ 扩展 `chat.ts:81`、`chat-codec.ts:82` 与 Web/iOS 权限卡允许 `isMainAgent: true` 的 `runtime: 'dsh'`。
- `R1-C2`: **accepted** — 在 `design.md` 决策 3 & 4 明确：① `localFullAuto` 前强制检查 `!this.isExternalEventTurn(agent)` 及无人值守保护，且 `full-auto` 保持 `policy.enabled = true`；② `approval.attach` 纳入 `localFullAuto` 并在 `setConfiguration` 同步刷新 `permissionPresets`；③ 引入每 turn 冻结 `turnApproval` 快照并对纯 `runtime_mode` 变更豁免 `whenIdle`，扩展 `ConfigurationOperations.result()` 透传 `mode_apply_timing: 'immediate' | 'next_turn'`。
- `R1-C3`: **accepted** — 在 `design.md` 决策 2、§接口与数据流 1、§UX 基线表补全 `gateway.runtime_default_modes`、`node.runtime_settings.update` / IM HTTP / `desktop-local-wire.ts` / `local-admin`、`NodeRuntimeEngineRow` 统一默认模式控件、向跟随默认 Agent 的热传播机制及 `pa-coverage.ts`（`owner H`）登记。
- `R1-C4`: **accepted** — 在 `design.md` 决策 5 & §接口与数据流 1 明确仅写入已存在的主人 1:1 私聊、跳过 `relay_tasks`、不增未读、不覆写预览、在 `message-records.ts` / `gateway-user-events.ts` 加显式 viewer owner 防御门禁、扩展 `chatSystemNoticeSchema` + `NativeHTTPValidation.js` 并经 `agent.config.updated` / `node.capabilities.updated` 实时同步胶囊。
- `R1-C5`: **accepted** — 在 `design.md` 决策 2 & 5 明确替换 `control.ts:855-862` `lockApproval`、保持 `runtime_mode == null` 指纹兼容、补齐 `managementNeedsApproval` → `crewden(action="request", operation="agent.update")`、`pa-create-agent.ts` 非空 `runtime_mode` 强制确认卡、`pa.profile` 只读与 `pa.update` 禁改自身权限（`owner H`）及 `pa-coverage.ts` 登记。
- `R1-W1`: **accepted** — 在 `design.md` 增补《现有 UX 基线与增量布局契约》表（覆盖桌面/窄屏顶栏、审批卡底部、升权确认弹窗、节点引擎行与 iOS 原生入口）并投影至 `M1b` / `M2` 退出标准。
- `R1-W2`: **accepted** — 修正为 `agent_creation(action="options")`、将 `web-im-and-agents.md` 与 `agentOperationGuide` 纳入同步清单，并在 §接口与数据流·3 补充模型可见 JSON 样例、错误恢复样例与非主人隐私隔离规则。
- `R1-W3`: **accepted** — 在 `design.md` 现状分析 & 决策 1/2/3 明确 `registerAgent` 与 `revision` 差分处理、使用正确字段名 `pendingApprovals`、补充 Claude/Codex 探测期支持列表校验、列出 Codex 5 档完整映射表、收口跨引擎重置规则并修正错误文件路径。
- `R1-W4`: **accepted** — 在 `design.md` §契约层增量中按精确 canonical Requirement 名称标明 `MODIFIED` / `ADDED` 与保留不变量，并在 Runbook 诚实声明当前开发机 LLM 凭据状态及 `JOURNEYS`（`agent_creation`/`agent_settings`）覆盖投影。
- `R1-R1` / `R1-R2` / `R1-R3`: **accepted** — 将 Milestone 拆分为 `M1a` / `M1b` / `M2` 并同步更新骨架目录；由 Node 统一计算并下发 `risk_tier`；明确经用户 WS 实时刷新已打开私聊胶囊。

## Round 2

- **Reviewed HEAD**: `f850ddb3cb3b550668c9893e9b6db3244c50388c`
- **Reviewer**: Independent `Gate 2 Design Reviewer feat-1280` (`full`)

### Verdict

**`Changes Requested`** (`1 CRITICAL` / `1 WARNING` / `1 INFO`)

### Findings Summary

- Round 1 `R1-C3`, `R1-C4`, `R1-C5`, `R1-W1`–`R1-W4`, `R1-R1`–`R1-R3` 全部 `closed`。
- `R2-C1` [CRITICAL]: 决策 4 统一使用 `participantInboxOnly: true` + `sender.is_owner === true` 对非 PA 普通 Global DSH 助手 100% 失效（因 `inbox.ts:1378, 1429-1434` 仅为 `personal === true` 填充 `delivery` 与 `is_owner`）。
- `R2-W1` [WARNING]: DSH 纯 `runtime_mode` 豁免 `whenIdle` 时不可在运行中直接调用完整 `setConfiguration()`（会销毁并重建 `scope.skills`），应新增对等于 `applyRevisionOnly` 的轻量 `applyApprovalOnly(next)` 路径。
- `R2-R1` [INFO]: `design.md` 现状分析中 `system-notice-message.tsx` 文件当前不存在（实际逻辑在 `system-notice.ts` / `message-bubble.tsx`）。

### Author Resolutions

- `R2-C1`: **accepted** — 在 `design.md` 决策 4 明确区分 PA（`personal: true, participantInboxOnly: true` + `sender.is_owner === true && !pa_agent_id`）与非 PA Global（`personal: false` + `sender.type === 'user' && !pa_agent_id` 且 `sender.id` 匹配 `boundOwnerOf` / `binding.ownerId` / `binding.ownerRef`）。
- `R2-W1`: **accepted** — 在 `design.md` 决策 3 与时序图新增 `agent-config.ts` 的轻量 `applyApprovalOnly(next)` 路径：豁免 `whenIdle` 时仅原地更新 `config.approval` 与 `config.revision`，绝不销毁 `scope.skills` 或重跑 `mountDelegation`/`setFeatures`，空闲立即刷新 `permissionPresets`，运行中留待下一轮 `turn/start` 刷新。
- `R2-R1`: **accepted** — 修正 `design.md` 现状分析与决策 5 中的路径为 `message-bubble.tsx` 与 `system-notice.ts`。

## Round 3

- **Reviewed HEAD**: `8b9ebe72ca17bdf4c1f5d135b465045f958e23d2`
- **Reviewer**: Independent `Gate 2 Design Reviewer feat-1280` (`closure`)

### Verdict

**`Approved`** (`0 CRITICAL` / `0 WARNING` / `0 INFO`)

### Closure Summary

- `R2-C1`: **closed** — 决策 4 正确区分 PA（`personal: true, participantInboxOnly: true` + `sender.is_owner === true && !pa_agent_id`）与非 PA Global（`personal: false` + `sender.type === 'user' && !pa_agent_id` 匹配绑定主人），纯非主人与旁观轮次保持 `return_to_agent`。
- `R2-W1`: **closed** — 决策 3 与时序图补齐 `agent-config.ts` 轻量 `applyApprovalOnly(next)` 路径，豁免 `whenIdle` 时仅更新 `config.approval` 与 `config.revision`，绝不销毁 `scope.skills` 或重跑 `mountDelegation`/`setFeatures`，空闲立刷 `permissionPresets`，运行中留待下轮 `turn/start` 刷新。
- `R2-R1`: **closed** — 前端路径已修正为 `message-bubble.tsx` 与 `system-notice.ts`。
- 全部 Round 1 / Round 2 项均已关闭，机械校验（`change_unit_ids.py check`、`parse_platform_parity_matrix`、`docs_check.py`）通过，具备进入 `M1a` → `M1b` / `M2` 实施条件。
