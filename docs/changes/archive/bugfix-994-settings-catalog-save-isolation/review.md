# bugfix-994-settings-catalog-save-isolation: Review

## 范围与版本

- 本次问题与需求/设计位置：[incident.md](incident.md)、[design.md](design.md)、[specs/gateway/agent-capabilities.md](specs/gateway/agent-capabilities.md)、[specs/im/agents-nodes.md](specs/im/agents-nodes.md)
- 实际 `executed_base` / `validated_at`：`e6a6335e4c3a9e9f0d96689eba1202ac34a428ee` / `bdeb9a4535e9e3f758411005edd6ea7f60756b0e`
- 最终 `effective_base` / `effective_through` 与保留依据：`502acbe2283e4d49815889fcb2822a9099500369` / `4ba7b1d8f8d1598cd094e047d4d387f38ea33fc7`（交付前合入 `origin/develop` 上新增的 `feat-989-unified-agent-status` 与 `refactor-991-desktop-history`；在 `apps/im-server/src/control-routes.ts` 保留双方字段 `health`/`lifecycle_*`/`runtime_unavailable`/`settingsNodeState` 与 `live_models`，重新生成 `NativeHTTPValidation.js` 并通过 `check:client-contracts`，在 `AgentConfigView.swift` 的 `applyFastSnapshot` 补齐 `nodeState = value.node?.state` 以保护 `feat-989` 统一状态徽标，在 `agent-status-ws-consumer.ts` 恢复纯 `online` 重连事件对旧连接请求的取消与缓存失效同时保留 `feat-989` 对 `health`/`lifecycle`/`runtime_unavailable` 的就地补丁；合入后复跑 `apps/im-server` 62/62 与前端 `agent-edit` + `agent-status-unification` + `agent-health-ui` 70/70 全绿，原有 G1/G2 审查结论在组合树上保持有效）
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| G1：轻量保存短路与 `prepareLightweight`、技能精准失效与止风暴、`canUsePrewarmedSpare` 安全边界、双跳错误码透传、`node.models.catalog`/`live_models` 与五端 delta-spec/契约一致性 | `change-code-review`（独立 subagent `868da7e5-e4b7-41af-9945-40e7abf25c0e`，Round 1 `cd58fbd30` → Round 2 closure `bdeb9a453`） | `pass` | `packages/dsh-integration/src/capability-state.ts` 29 键穷举分类与 fail-closed；`configuration-inspector.ts` 覆盖全部 3 类插件源、`workspace..cwd` `.env*` 与畸形 `dsh.profile`；`KnowledgeRuntime.skill()`/`memory()` 回调分离；双跳 `RpcError.data.diagnostic_code` 透传闭合；双份 delta-spec 均为 `aligned`；独立执行 `check:client-contracts`、`docs_check.py`、`check_platform_parity.py`、`check-http-transports.py`、`tsc --noEmit`、`agent-edit.test.tsx`（56/56）、`bugfix-994` 后端套件（10/10）、`tests/contract/`（22/22）全部通过。 |
| G2：真实隔离 E2E 栈产品旅程（目录超时降级态下零页顶报错秒级换模型且 0 检视派生、能力/自动化原位 3s/8s 重试→耗尽停手→手动刷新恢复、504 `catalog_timeout` 诚实提示、`gateway.log` `prewarmed: true` 命中与零 `preview` 风暴、独立 iOS 模拟器真包实测） | `product-journey-review`（独立 subagent `6e1cfda7-c36d-453d-bfdb-e1226c99ef70`，Round 1 `cd58fbd30` → Round 2 delta/closure `bdeb9a453`） | `pass` | 在保活隔离栈（`http://127.0.0.1:50265` → `http://127.0.0.1:58324`）独立实测：`view=models` 7–19ms，目录超时降级态下 Web 1440px/390px 与 iOS 均零页顶横条并完成真实 `PATCH /config` 200（`gateway.log` 确认 0 次 `ConfigurationInspector` 派生）；能力/自动化原位 2 次退避重试（`+3017ms`、`+8018ms`）后停手并切换为「节点较忙，能力目录刷新超时（当前展示上次确认结果），请稍后点击刷新」，放行后点击「刷新状态」消条解锁；`504 catalog_timeout` 诚实提示并保留草稿；未探测 `live_models` 下 `main-runtime` 禁用且轻量保存成功；`gateway.log` 累计 31 次 `inspection.start` 中 `prewarmed: true` 命中 24 次、`spare.ready` 续补 13 次、0 次后台 `preview` 风暴；独立 iOS 模拟器（`4F5E1EDC-E3E1-4172-8455-5B5CC8BE687C`）真包完成全链路实测与 `bdeb9a453` 重装抽验（`CapabilitySelectionTests` 8/8、`NanoIMTests` 88/88 通过）。 |
| G2：Web 桌面端 1440px / 窄屏 390px 与 iOS 真包前端视觉与交互体验 | `frontend-experience-review`（独立 subagent `6e1cfda7-c36d-453d-bfdb-e1226c99ef70`，Round 1 `cd58fbd30` → Round 2 delta/closure `bdeb9a453`） | `pass` | 1440px 与 390px 窄屏均无横向溢出（`scrollWidth === clientWidth === 390`）；基本资料与模型区零页顶打扰横条（1B）；原位提示条重试态、耗尽态与手动刷新操作状态真实一致、对比度清晰且与下方卡片保持 `12px`（`mb-3`）间距；iOS 设置页未再误标「离线配置摘要」，模型下拉、2×2 能力灰态保护与 504 错误条层级清楚。 |
| 集成检查：合入 `origin/develop`（`502acbe22`，含 `feat-989` 与 `refactor-991`） | `change-merge`（主 Agent 于 `4ba7b1d8f` 完成双方保证核对与组合回归） | `pass` | 解决 `control-routes.ts` 与 `NativeHTTPValidation.js` 两处冲突并补齐 `AgentConfigView.swift` 快速快照 `nodeState` 同步与 `agent-status-ws-consumer.ts` 纯在线重连失效保护；组合运行 `apps/im-server`（62/62）、前端（70/70）、`check:client-contracts` 与 `tests/contract/`（134/134）全绿。 |

## Findings 与关闭

无存活阻塞 findings（全部 Round 1 阻塞与警示项已在 `bdeb9a453` 关闭并由对应独立审查者复验确认）：

- **G1-F1**（`CRITICAL` | `confirmed` | `closed`）：节点重启后未探测 `reasoning` 的 `live_models` 在 Web 端误判 stale 并阻断轻量保存。修复：`model-reasoning-field.tsx`、`agent-model-field.tsx`、`agent-detail-page.tsx` 引入 `allowUnprobed` / `reasoningProbed`（`detailQuery.data?.liveCapabilities === true`），并补 `agent-edit.test.tsx` 回归单测；G1 与 G2 均在 `bdeb9a453` 独立复验关闭。
- **G2-1**（`High` | `confirmed` | `closed`）：Web 能力/自动化页签在 2 次自动重试耗尽后 `timeoutRetryScheduled` 未清零，导致文案停留在「正在自动重试…」。修复：`use-agent-settings-state.ts` 在 `timeoutRetryCount >= 2` 及定时器触发前清零 `timeoutRetryScheduled`，并补 fake-timers 单测；G1 代码核验及 G2 在 1440px/390px 活栈实测均确认关闭。
- **G1-F2**（`WARNING` | `confirmed` | `closed`）：Web 目录未确认期间未禁用 `main-runtime` 选择器。修复：`AgentModelField` 新增 `mainRuntimeDisabled={capabilitiesReadOnly}` 并补单测；G1 与 G2 独立复验关闭。
- **G1-F3**（`WARNING` | `confirmed` | `closed`）：`control-routes.ts` 迟到/失效响应未清空预读的 `liveModels`。修复：收紧预读条件并在失效与新操作分支显式置 `liveModels = null`；G1 独立复验关闭。
- **G1-F4**（`WARNING` | `confirmed` | `closed`）：Web 双读失败页顶未上浮、iOS 后台超时丢文案与非结构化 `Task` 取消问题。修复：Web 补齐 `allLiveReadsFailed`；iOS `AgentConfigView.swift` 改用 `modelCapabilities?.platform_default_model`、后台超时保留提示、`load()` 改用结构化 `withTaskGroup`；G1 独立复验关闭且 `NanoIMTests` 88/88 通过。
- **G1-F5**（`WARNING` | `confirmed` | `closed`）：`canUsePrewarmedSpare` 父目录 `.env*` / 畸形 `dsh.profile` 防护与 `KnowledgeRuntime` 技能失效单测缺口。修复：新增 `envScanDirectories(cwd, workspace)` 与非对象/非数组 fail-closed，并在 `bugfix-994-settings-save-isolation.test.ts` 补齐全部单测（7/7 通过）；G1 独立复验关闭。
- **G2-2**（`Low` | `confirmed` | `closed`）：Web 原位提示条与下方内容间距为 0px。修复：增加 `mb-3`（12px）；G2 在 1440px/390px 实测 `visualGapPx === 12` 确认关闭。
- **G2-3**（`Low` | 非阻塞备注）：iOS 自动重试进行态复用红底 `CrewdenFeedbackBanner`，文案与操作清晰，保留为后续可选视觉润色，不阻塞本次交付。

## 流程收口

- 重要目标和关键设计覆盖：已完整覆盖 `incident.md` 全部根因与 `design.md` 经用户确认的 `1B + 2B + 3A + 4B` 方案（轻量保存短路 + `prepareLightweight`、双跳错误码透传、`node.models.catalog` + `live_models`、精准技能失效与止风暴、macOS 标准工作区 `spare` 复用与续补、POSIX 20s 统一启动预算、Web/Desktop/iOS 页顶降噪与原位 2 次退避自愈）。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：已将 `specs/gateway/agent-capabilities.md` 与 `specs/im/agents-nodes.md` 全部 `MODIFIED` / `ADDED` 条款归并至权威 `docs/specs/gateway/agent-capabilities.md` 与 `docs/specs/im/agents-nodes.md`，`docs_check.py` 与 `check_platform_parity.py` 通过。
- 版本变化后保留 / 补验的判断与依据：`bdeb9a453` 经 G1/G2 独立复验全绿；合入 `origin/develop`（`502acbe22`）至 `4ba7b1d8f` 的冲突与交互修复均已完成组合单测、契约校验与构建验证，既有 G1/G2 审查结论有效沿用。
- 关键旅程录屏（适用时）：已在 `bdeb9a453` 隔离 E2E 栈录制 Web 1280×800 关键旅程视频 `/Users/czj/.gemini/antigravity/brain/f543644d-6fca-44a2-b577-54882c33ad53/scratch/bugfix-994-evidence/bugfix-994-web-journey-1280x800.webm`（29.56s，2.0MB，覆盖零横条轻量换模型秒级保存、能力/自动化原位重试→2 次耗尽停手→手动刷新恢复、以及 504 诚实超时报错），存于本地 scratch 目录随最终回复交付，不入库。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：已通过 `./scripts/e2e-down.sh` 停止全部隔离 E2E 进程，已关闭并删除临时 iOS 模拟器 `4F5E1EDC-E3E1-4172-8455-5B5CC8BE687C`（`Nano-bugfix-994`）并清理 `/tmp/nano-ios-build-bugfix-994`；开发 worktree `/Users/czj/Repos/nano-multiagent/.worktrees/bugfix-994-settings-catalog-save-isolation` 按 PR 合入后清理规则保留至 PR 合入。
- 交付范围与剩余事项：分支 `unit/bugfix-994-settings-catalog-save-isolation` 提交归档后推送远端并创建目标为 `develop` 的 PR，等待用户评审与授权合入。
