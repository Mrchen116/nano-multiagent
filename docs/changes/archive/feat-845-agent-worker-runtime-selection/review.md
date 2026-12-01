# feat-845-agent-worker-runtime-selection: Review

## 范围与版本

- **本次问题与需求/设计位置**：
  - 需求规格：[spec.md](spec.md)
  - 技术与体验设计：[design.md](design.md)（含 §4 Agent Context Engineering、五端对齐矩阵、原型对齐契约与审查安排）
  - 实施与验收证据：[M1 evidence](milestones/M1-node-workers-and-dynamic-dispatch/evidence/summary.md)、[M2 evidence](milestones/M2-agent-worker-policy-ui/evidence/summary.md)
- **实际 `executed_base` / `validated_at`**：
  - `executed_base`：`abbc203ce7b054471fa729a7b5b68406e37c8728`（`merge-base origin/develop HEAD`）
  - R1 `validated_at`：`31192d2e9bc67bbee9bbd07dcd93c3f83bbeb3f9`
  - R2 `validated_at`：`ddc8905107ceb6c4b965ab3a8d06eada65bc6352`
  - R3 `validated_at`：`273887ef09d444a24122556628e30dbf48764cbb`
- **最终 `effective_base` / `effective_through` 与保留依据**：
  - `effective_base`：`abbc203ce7b054471fa729a7b5b68406e37c8728`
  - `effective_through`：`273887ef09d444a24122556628e30dbf48764cbb`（其后仅含本 `review.md`、7 份已审 delta-spec 归并入 `docs/specs/` 与 unit 归档提交，无业务代码变更）
  - 保留依据：R2→R3 增量仅涉及 `worker-inspection.test.ts` 断言同步、`policy.ts` 停用默认引擎早退加固与 `AgentWorkerPolicyView.swift` Level 1 `statusLine` 与 Level 2 对齐（3 文件 `+16/-8`），已由独立 R3 复验关闭 `change-code-review` 与 `agent-context-review`；`product-journey-review` 与 `frontend-experience-review` 在 R2 已 `pass` 且 R3 无失效改动，沿用 R2 通过结论。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 共享契约、节点多选与唯一写者缓存、Desktop Rust 桥接、IM 控制面、DSH 冻结路由、iOS 同步及 7 份 delta-spec 一致性 | `change-code-review` · 独立子代理（R1 `a0ea9768` / R2 `43406d58` / R3 `8ec6fc97`）· 只读 diff + 实跑单测 + 契约核对 | **pass** | R1 发现 F1–F4；R2 确认 F1–F4 全部关闭且 7/7 delta-spec 对齐，并定位新回归 `R2-N1`（`worker-inspection.test.ts:328`）；R3 独立验证 `worker-inspection.test.ts`（3/3）、`local-worker-policy.test.ts`（7/7）全绿及 `R2-N2` 关闭，零存活 findings。限制：R3 未重跑 iOS Simulator（沿用 R2 后实跑通过的 `AgentContractsTests` 14/14 及代码核对）。 |
| Global/PA 模型可见信息（静态工具 schema、`nano-global-mode` 指引、非前缀 `runtime-context`、12 模型截断、结构化拒绝 JSON、`read_worker`/终局唤醒模型可见性、静态缓存前缀不变性） | `agent-context-review` · 独立子代理（R1 `9431350d` / R2 `a70ed41b` / R3 `8ec6fc97`）· 实读代码、单测与真实运行轨迹 `live_context_trace.json` | **pass** | 直接核验实跑会话 `87674d95-76cf-49f2-912a-7d72e4ddabc8` seq 11 `<system-reminder>`、5 次 `delegate_worker` 调用/返回、98.4% 缓存命中与子会话 0 次注入；R2 关闭 `AC-W1`/`AC-W2`/`AC-W3`/`AC-I1`；R3 独立验证 `AC-R2-1`（`worker-inspection.test.ts` 3/3）与 `AC-R2-2`（`policy.ts:371-395` 早退顺序与零可用引擎回退行），静态 `systemPrompt + tools` 前缀保持不变。 |
| 节点开放与零 Token 探测刷新 → Agent 定制持久化 → 4 场景真实派发（默认省略 / 显式外部引擎 / 指定允许模型 / 越权拒绝不兜底）→ 缩减不强杀与 `pinnedModelRoute` 跨 revision 重启恢复 | `product-journey-review` · 独立子代理（R1 `9431350d` / R2 `a70ed41b`）· 实栈 4 场景实证 + 真实 DSH 运行时重启回归测试 | **pass**（R3 `retained`） | R2 确认 `PJ-W1`（真实 Work API 3 条完成记录且无第 4 条兜底）、`PJ-W2`（`local-worker-dispatch-runtime.test.ts:441-514` 实测 `configuration.apply` 变更 `revision: 2` + `model: third-model` + 缩减 `workerPolicy` 并冷重启，既有冻结 DSH Worker 保持 `alt-model` 且无 Nano 内存工具，新 `start codex` 被拒）、`PJ-W3` 全部关闭；R3 未触碰旅程主链，沿用 R2 通过结论。 |
| Desktop「这台电脑」多选/刷新/零勾选阻断与 Agent 设置页默认收起、两级展开、三类异常态（节点停用/探测未就绪/节点离线）、SingleThread 隐藏与 1280px/390px 体验 | `frontend-experience-review` · 独立子代理（R1 `be7a2226` / R2 `7674f5cb`）· 实审 `01`–`07` + `09`–`13` 真实浏览器截图 + 前端/iOS 代码与单测 | **pass**（R3 `retained`） | R2 独立目视核验全部 5 张新增 1280×900 生产构建截图（`09`–`13`）及代码变更，确认 `FE-W1`–`FE-W5`、`FE-I1`–`FE-I4` 及离线中性标签全部关闭；R3 仅微调 iOS Level 1 `statusLine` 使其与 Level 2 一致，无 Web 体验回退，沿用 R2 通过结论。限制：iOS 属 `may-adapt`，以 Swift 代码与 Simulator 契约单测（14/14）核验，未另拍模拟器画面。 |

## Findings 与关闭

| ID | 位置与触发条件 | 影响与严重度 / 证据状态 | Resolution（主 Agent 修复） | 独立关闭依据与版本 |
|---|---|---|---|---|
| `F1` | `apps/im-server/src/agent-creation.ts:266-284`：创建 Global/PA Agent 时构建 `ConfigurationCandidate` 遗漏 `worker_policy` | **CRITICAL / confirmed**：创建页定制的 `worker_policy` 被静默丢弃 | 在 `createAgent()` 补传 `worker_policy: b.worker_policy ?? null`，并在 `apps/im-server/tests/worker-policy.test.ts` 新增 Global 创建持久化与 `single_thread` 创建 422 拦截单测 | R2 `43406d58` 在 `ddc890510` 独立复审代码并实跑 `worker-policy.test.ts`（2/2）确认 **closed** |
| `F2` | `packages/dsh-integration/src/knowledge/{runtime.ts:153,dreaming.ts:239}`：以 `modelRouteFrozen` 判定 workflow 子代理时未排除 `pinnedWorkerModel` | **CRITICAL / confirmed**：指定模型的 DSH Worker 误获 Nano memory 工具并被纳入 Dreaming | 两处均收紧为 `modelRouteFrozen && !pinnedWorkerModel`，并在 `local-worker-dispatch-runtime.test.ts` 验证冻结模型 DSH Worker 无 `memory`/`memory_maintenance` 工具 | R2 `43406d58` 与 `a70ed41b` 在 `ddc890510` 实跑 `local-worker-dispatch-runtime.test.ts`（2/2）与 `memory-source-boundary.test.ts` 确认 **closed** |
| `F3` / `AC-W1` / `PJ-W3` | `policy.ts:135,285,379`、`worker-policy-field.tsx`、`AgentModels.swift:216`、`AgentWorkerPolicyView.swift:340`：Agent 自身基础模型与节点平台默认不同时，DSH 默认模型仍取节点默认且返回裸模型名 | **WARNING / confirmed**：上下文、拒绝清单与前后端白名单校验口径不一致 | `policy.ts` 新增 `effectiveDshBaseModel()` 优先解析 Agent 自身注册模型名；Web 传递 `agentDefaultModel`；iOS 校验与抽屉优先取 `draft.default_model`；全端补齐回归测试 | R2 `43406d58` / `a70ed41b` 在 `ddc890510` 复审并实跑通过，确认 **closed** |
| `AC-W2` | `inspector.ts:132`、`manager.ts:705`、`index.ts:184`：终局唤醒尾标缺少 `model=` | **WARNING / confirmed**：CLI 握手解析出真实模型后主 Agent 在唤醒通知中不可见 | 扩展 `WorkerUsageSnapshot.model` 与 `formatWorkerUsage()` 输出 `model=<id>`，CLI `turn-end` 与 DSH `dshUsage` 全链路透传 | R2 `a70ed41b` 在 `ddc890510` 确认生产实现关闭；连带测试回归见 `R2-N1` |
| `AC-W3` | `policy.ts:365-372`：配置默认引擎已被节点停用时，动态上下文仍引导默认省略 `runtime` | **WARNING / confirmed**：触发可避免的首轮越权拒绝 | 检测 `configuredDefaultDisabled` 并改为显式提示“默认引擎已被节点停用，请显式传可用引擎” | R2 `a70ed41b` 在 `ddc890510` 实跑 `local-worker-policy.test.ts`（7/7）确认 **closed** |
| `PJ-W1` | 真实 E2E 脚本文本未按 Work API 真实字段 `other_executions` 记录 3 条 Worker | **WARNING / confirmed（证据缺口）**：证据文档缺少实测 Work API 佐证 | 核实实测 `GET /im/v1/agents/daily-engineering/work` 的 `other_executions` 3 条记录（0 兜底）并写入 `M1/evidence/summary.md` | R2 `a70ed41b` 交叉核对 `live_context_trace.json`、`real_llm_4scenarios_result.json` 与 `M1/evidence/summary.md` 确认 **closed** |
| `PJ-W2` | 缩减配置不强杀既有 Worker 与 `pinnedModelRoute` 跨 revision 重启保持缺少自动化验证 | **WARNING / confirmed（验证缺口）**：核心恢复承诺未实际执行 | 在 `local-worker-dispatch-runtime.test.ts` 补齐 `configuration.apply`（`revision: 2` + 切主模型 + 缩减 `workerPolicy`）+ 全进程重启后 `send` 续跑保持 `alt-model` 且新 `start codex` 被拒的集成测试 | R2 `a70ed41b` 与 `43406d58` 在 `ddc890510` 实跑通过确认 **closed** |
| `FE-W1` / `FE-W2` | `desktop-local-computer-card.tsx` / `desktop.css`：多选卡片缺明确复选框视觉标识；未安装 CLI 误显“仍可使用该引擎默认模型” | **WARNING / confirmed**：多选语义弱且未安装文案矛盾 | 新增 `.local-worker-check` 复选框及选中描边；`!available` 分支改为“安装后自动探测可用模型”；补单测与 `09`/`10` 截图 | R2 `7674f5cb` 目视核验 `09`/`10` 截图与代码单测确认 **closed** |
| `FE-W3` / `FE-W4` | `worker-policy-field.tsx`、`agent-create-page.tsx:733`：手输模型 ID 按 `Enter` 误提交外层表单且 Create `onSubmit` 漏判 `workerPolicyError`；超目录默认覆盖模型在 `<select>` 不可见 | **WARNING / confirmed**：键盘添加模型误提交、已保存覆盖值不可见 | 拦截手输框 `Enter` 添加白名单、Create `onSubmit` 增补 `Boolean(workerPolicyError)`、`<select>` 保留已保存超目录 `default_model`；补单测验证 | R2 `7674f5cb` 核验代码与 `worker-policy-field.test.tsx`（6/6）确认 **closed** |
| `FE-W5` | `AgentWorkerPolicyView.swift:179-221`：`Form` 单元格内混排 `Toggle`、`Button` 与 `NavigationLink` | **WARNING / plausible**：SwiftUI 表单行点击命中与箭头对齐风险 | 将 `NavigationLink` 拆为 `Section` 内独立子行，带自定义状态徽章 | R2 `7674f5cb` 代码复核确认 **closed** |
| `R2-N1` / `AC-R2-1` | `packages/dsh-integration/tests/worker-inspection.test.ts:328`：R2 为 `formatWorkerUsage` 新增 `model=` 前缀导致旧断言失败 | **WARNING（blocking）/ confirmed**：破坏 `packages/dsh-integration` 测试套件 | 同步 `worker-inspection.test.ts:331` 断言为 `[Worker usage: model=deepseek-flash, turns=1, tokens=57]` 并补充 `formatWorkerUsage({ model })` 单元测试 | R3 `8ec6fc97` 在 `273887ef0` 实跑 `worker-inspection.test.ts`（3/3）确认 **closed** |
| `AC-R2-2` / `R2-N2` / `F4` / `AC-I1` / `FE-I1..4` | 非阻断项：`policy.ts` 停用默认引擎早退加固、iOS L1 `statusLine` 与 L2 `dsh` 默认对齐、`specs/gateway/agent-capabilities.md:7` 刷新广播措辞精确化、拒绝清单默认模型置顶、未勾选行弱化、去重失效提示、离线中性标签、证据文案修订 | **INFO / confirmed** | 全部同步修正并补拍 `11`–`13` 真实渲染截图 | R2（`43406d58` / `a70ed41b` / `7674f5cb`）与 R3（`8ec6fc97`）逐项确认 **closed** |

**当前存活 Findings**：0（所有 `CRITICAL`、`WARNING` 与可落地 `INFO` 均已独立关闭）。

## 流程收口

- **重要目标和关键设计覆盖**：节点多引擎开放与向后兼容、三类外部 CLI 零 Token 探测与唯一写者磁盘缓存、独立单飞刷新、Global/PA 渐进披露多端配置（Web/Desktop/iOS）与 SingleThread 隐藏、动态引擎/模型派发、静态 Prompt Cache Prefix 保护、结构化拒绝 JSON（无静默降级）、缩减不强杀运行中 Worker 及 DSH 冻结模型路由跨 revision 重启保持均已实现并验证覆盖。
- **开放问题 / pending / inconclusive**：无。
- **最终 delta 校对**：7 份 delta-spec（`gateway/{global-agent,agent-capabilities,spec}.md` 与 `im/{desktop-client,agents-nodes,ios-client,spec}.md`）已由独立代码审查确认与最终实现 100% 对齐并归并入 `docs/specs/`。
- **版本变化后保留 / 补验的判断与依据**：R1 (`31192d2e9`) → R2 (`ddc890510`) 经三组独立复验；R2 → R3 (`273887ef0`) 仅改 3 文件（`+16/-8`），由独立 R3 复验关闭 `change-code-review` 与 `agent-context-review`，`product-journey-review` 与 `frontend-experience-review` 沿用 R2 通过结论。
- **测试资源回收结果**：隔离 E2E 全栈已通过 `./scripts/e2e-down.sh` 回收并确认零残留进程/PID；iOS 临时编译目录 `/tmp/nano-ios-build-feat845*` 已清理；浏览器截图与脱敏追踪均存于仓外 scratch 目录，未入库。
- **交付范围与剩余事项**：归并 7 份契约文档、归档 unit 至 `docs/changes/archive/feat-845-agent-worker-runtime-selection/`、执行本地 CI 等价校验并推送分支提交 PR（目标 `develop`），保留开发 worktree 等待 PR 合入后再清理。
