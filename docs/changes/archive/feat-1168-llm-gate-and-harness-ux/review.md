# feat-1168-llm-gate-and-harness-ux: Review

## 范围与版本

- 本次问题与需求/设计位置：[spec.md](spec.md)、[design.md](design.md)、[design-review.md](design-review.md)、[prototype.html](prototype.html) 及 `specs/` 下 5 份 delta-spec（已归并至 `docs/specs/{gateway,im}/`）。
- 实际 `executed_base` / `validated_at`：`f8b010ddc5b1fe5433a5813592f56a14e989592b` / `409c2024d14f11fdfd9f74720df80799083720b1`（首轮独立审查冻结于 `57fa32d562c9f3529a15256dbd028caa2d2caaae`，集中修复后于 `409c2024d14f11fdfd9f74720df80799083720b1` 完成定向复验与收口）。
- 最终 `effective_base` / `effective_through` 与保留依据：归档前同步核对 `origin/develop`（无语义冲突），归档提交仅移动 unit 目录并新增本 `review.md`，不改变已审代码与契约，全部四项独立结论有效保留。
- 整体结论：**Approved**

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 跨包代码正确性、架构边界（DSH 公开 exports、零 API `dormant` 保障、外部引擎统一审批、统一 `HostComputerGateExecutor`、`hasIndependentGuardrail` 解耦、最终 delta-spec 归并校对） | `change-code-review`，独立审查者（conversation `f27f57b0-4cf1-400b-addb-53eb48e61c19`），full + closure 复验 | pass | 审查全量 diff（`f8b010dd..409c2024`）；`test_runtime_dependency_contract.py` 16/16、`docs_check.py` 266/77、`check:client-contracts`、`cargo check` 及 6 组后端 Vitest（17/17）全绿；`CCR-01`–`CCR-03` 均在 `409c2024d` 独立关闭。 |
| 模型可见上下文（`nano-node-management` / `nano-agent-management` / `nanoassistant-docs`、外部 CLI 动态系统提示词与热切换状态同步、`collectGuardrailContext` 证据投影与 `guardrail-review` 只读审图） | `agent-context-review`，独立审查者（conversation `f27f57b0-4cf1-400b-addb-53eb48e61c19`），实现模式 + 活栈真实模型实测 | pass | 活栈实测 `pa_97f6a82d1bc9`（`codexOAuth:gpt-6.2-sol`，`c_vmc7ul`）与 `pa_3c982fddaf61`（外部 Codex CLI，`wt-feat-1168-zero-api`）：验证零 API `external_cli_self_governed` → 补配轻量 LLM API 免重启热升级后实时 `guardrail.review.input` 拦截同事提示词注入与 `guardrail.review.disclosure` 审校，以及热重启后实模重载最新 Skill 准确推荐 ACP `auto`/帮我审批与密文隔离；`ACR-01`–`ACR-02` 已关闭。 |
| 核心用户旅程（零 API 外部引擎开箱、不换引擎补配轻量 LLM API、PA 概览 `returnTo` 一键闭环、电脑详情「安全审核模型」热切换、自定义 ACP 提示、移除最后 API 降级提醒与零 API 回落） | `product-journey-review`，独立审查者（conversation `857ce4ff-b448-4818-a497-0a4ec848eb3e`），活栈浏览器实测（`1280×860` & `390×844`） | pass | 在隔离活栈 `http://127.0.0.1:49388`（双节点 `wt-feat-1168-zero-api` & `wt-feat-1168-llm-gate-and-harness-ux-32394`）端到端实操全部核心旅程并核对 32 张实测截图（`01`–`26`、`r1`–`r6`）；`F1`–`F3` 及 `F5` 在 `409c2024d` 活栈复验关闭。限制：Solo 模式与离线 `last_known` 经 `guardrail-ux.test.tsx` 单测与源码核验（隔离 E2E 运行在 Team 在线态）；Desktop 本机卡片经源码与契约检查核验。 |
| 前端信息组织、视觉层级、原型一致度、移动端适配与 iOS 原生对齐 | `frontend-experience-review`，独立审查者（conversation `857ce4ff-b448-4818-a497-0a4ec848eb3e`），活栈双端视口 + iOS Simulator 编译单测 | pass | 对照 `prototype.html` 实查 `1280×860` 与 `390×844`（7 个移动视图 `scrollWidth === 390` 无横向溢出）；Web 前端 4 组相关 Vitest（46/46）与 `npm run build` 全绿；iOS Simulator（iPhone 17 Pro）`AgentContractsTests`（27/27）+ `AssistantCreationRecoveryTests` 编译测试通过；`F2`–`F5` 及 `CCR-03` 已关闭。限制：iOS 视觉排版按 `docs/development/frontend-experience.md` 以 Swift 源码核验与 Simulator 编译单测为主。 |

### 多端旅程保留说明（Platform Parity）

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| people/Web | retained | src/IM/frontend/src/features/people/people-directory-page.test.tsx | Web PA 概览安全审核状态已在 `agent-summary-panels.tsx` 同步并通过活栈及单测验收；本次仅在 iOS `AgentsView.swift` 补齐 PA 概览 `AgentOverviewGuardrail` 挂载，未改动人员目录流程。 |

## Findings 与关闭

| ID | 级别 / 证据状态 | 位置与问题摘要 | Resolution 与独立关闭依据（`409c2024d`） |
|---|---|---|---|
| `CCR-01` | CRITICAL / confirmed | `packages/cli-runtime/src/runtime/cli-main-runtime.ts:2835`：`collectGuardrailContext()` 对非 PA Global 外部 CLI 助手错误门控 `delivery === 'participant'`，导致 `computer_use` 审核收不到 `inbox` 人类原话授权。 | 改为 `if (toolName === 'inbox' && (!isPersonal || delivery === 'participant'))` 并补齐 `Boolean(sender?.represents)` 与单测 `packages/cli-runtime/tests/computer-gate-and-guardrail.test.ts`；Group 1 在 `409c2024d` 独立复验关闭。 |
| `CCR-02` | WARNING / confirmed | `apps/node/src/configuration.ts:748`：移除最后 LLM API 时自动清空显式锁定的 `tool_approval_model`，与 `spec.md` Scenario 5 和 `docs/specs/im/agents-nodes.md:953` 占用保护规则冲突。 | 移除 `&& names.size > 0` 恢复显式指定安全审核模型的统一占用保护（需先切回自动默认再移除最后 API），同步更新 `apps/node/tests/guardrail-service.test.ts`；Group 1 独立复验关闭。 |
| `CCR-03` | WARNING / confirmed | `src/IM/ios/NanoIM/Features/Agents/AgentsView.swift` & `AgentOverview.swift`：iOS PA 概览页未直接呈现安全审核状态条/风险卡。 | 新增 `AgentOverviewGuardrail` 并挂载于 `AgentsView.swift` `AgentOverviewActivity` 下方（支持离线 `last_known` 与紧凑绿条），iOS Simulator 编译与单测通过；Group 1 & Group 2 独立复验关闭。 |
| `ACR-01` | WARNING / confirmed | `packages/cli-runtime/src/runtime/cli-main-runtime.ts:703`：`runtime.guardrail.updated` 未向已存活温态外部 CLI driver 通知审核开关变化。 | 在 `SessionSlot` 新增 `guardrailNotice`，`enabled` 翻转时向活跃外部 CLI 会话注入一次性状态切换通知（ON/OFF 双向覆盖）并补齐单测；Group 1 独立复验关闭。 |
| `ACR-02` | WARNING / confirmed | `nano-node-management/SKILL.md:43`、`web-im-and-agents.md:83`、`nano-agent-management/SKILL.md:77`：实模测试给出的 ACP 权限模式建议偏保守与产品引导相反，且残留“改审批模型”旧称。 | 明确说明 Crewden 不在外部引擎上叠加第二层工具门禁、推荐按目标引擎文档配置 `auto`/「帮我审批」模式并同步更名；Group 1 重启网关后实模复测 `c_vmc7ul`（回复 `261cb4ef`）确认模型回答完全一致，关闭。 |
| `F1` | WARNING / confirmed | `agent-summary-panels.tsx:183`：PA 概览 CTA 的 `returnTo` 缺少 `?view=overview`，从模型页回跳落入助手设置而非 PA 概览。 | 改为 `returnTo={`/settings/agents/${encodeURIComponent(config.agent_id)}?view=overview`}` 并补单测；Group 2 活栈端到端实测直达 PA 概览绿条（`r5-f1-alice-returned-direct-overview-1280.png`），关闭。 |
| `F2` | WARNING / confirmed | `node-runtime-settings-section.tsx:433, 550`：自定义 API 节点默认安全审核模型展示原始内部 `nano-<uuid>/` 前缀并截断真实模型名。 | 优先解析 `models[].display_name` / `guardrail.model_display_name` 并剥离 `nano-<uuid>/` 兜底，补单测；Group 2 在 `1280×860` 与 `390×844` 活栈复验关闭（`r1`/`r6`）。 |
| `F3` | WARNING / confirmed | `zh.json`/`en.json`、`personal-agent-privacy-note.tsx`、iOS `PersonalAssistantSetup.swift`：已创建 PA 概览与设置页复用“你仍可直接创建”创建期文案。 | 拆分创建期与已创建后管理期文案（Web `onboarding` + iOS `isCreating`）；Group 2 活栈复验 PA 概览与设置页无创建期文案（`r3`/`r4`），关闭。 |
| `F4` | WARNING / confirmed | iOS `ModelServicesView.swift` / `ModelServiceModels.swift`（自定义 API `<provider>/<id>` 未匹配 `✓ 安全审核` 角标）与 `SettingsNodesView.swift`（保留旧标签“审批模型”）。 | 解码可选 `name` 并匹配 `/` 与 `:` 双格式，同步更名 `SettingsNodesView.swift` 为「后台执行引擎与安全审核模型」；Group 2 源码与 Simulator 单测复验关闭。 |
| `F5` | INFO / confirmed | `model-services-panel.tsx:680`（提示提及“助手设置”）与 `onboarding-page.tsx`（`addingGuardrailApi` 子流程重复文案与多余页签切换）。 | 修正为「可在「电脑详情」中调整」并在 `addingGuardrailApi` 模式下隐藏冗余副标题与页签；Group 2 活栈复验关闭（`r2`）。 |

当前无存活 findings。

## 流程收口

- 重要目标和关键设计覆盖：全部 3 个核心问题（LLM Gate 节点级解耦、第三方外部引擎与 `computer_use` 统一规则、零阻力低困惑的渐进式安全告知与不换引擎补配体验）及 M1/M2 所有需求与契约已完整实现并验证。
- 开放问题 / pending / inconclusive：无。
- 最终 delta 校对：全部 5 份 delta-spec（`gateway/personal-agent.md`、`gateway/tool-approval.md`、`gateway/global-agent.md`、`im/agents-nodes.md`、`im/personal-agent.md`）已归并至 canonical `docs/specs/` 并由 `change-code-review` 核对一致。
- 版本变化后保留 / 补验的判断与依据：修复提交 `409c2024d` 之后两组独立审查者均对受影响代码、实时 LLM 对话、活栈浏览器及 iOS 编译单测完成了定向关闭复验；归档提交仅移动 unit 目录并落盘本 `review.md`，全部结论有效保留。
- 关键旅程录屏：已基于最终获批版本 `409c2024d`（Video 01 录自 `c1364f5b8`，行为与 `409c2024d` 一致；Video 02/03 已于 `409c2024d` 刷新录制并抽帧自检）保存至本机仓外路径 `~/.cache/nano-evidence/journeys/feat-1168-llm-gate-and-harness-ux/`（含 `01-zero-api-onboarding-and-guardrail-lifecycle.mp4` 60.2s、`02-pa-overview-and-models-return-loop.mp4` 34.7s、`03-daily-node-guardrail-and-real-pa-chat.mp4` 28.6s 及 `README.md` 章节说明，无密钥泄露）。
- 测试资源回收结果：已停止隔离零 API 节点（`wt-feat-1168-zero-api`）并运行 `./scripts/e2e-down.sh` 停止 `--profile daily` 隔离栈，清理 `.gateway-workspace/zero-api-node`，核实端口 `49388` 已释放且无残留进程。
- 交付范围与剩余事项：归档后推送 `unit/feat-1168-llm-gate-and-harness-ux` 并创建面向 `develop` 的 PR，保留开发 worktree 至 PR 合入后按规清理；不自动合入 PR。
