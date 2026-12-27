# bugfix-1180: 修复 Antigravity ACP 降级启动误报、审批期追问竞态与中途退出的错误诊断

## Relations

- Related: `feat-788-agy-worker-runtime`, `feat-927-acp-worker-runtimes`, `feat-1168-llm-gate-and-harness-ux`

## 原始报告

> （复盘 MacBook Air 生产环境 Antigravity Worker 故障记录与用户讨论原话）
> - 查清 `agy` 偶发不返回 `auto` 的原因：「那你查呀」
> - 「[本机网络（可选排查）] 这个不用考虑，不用修，因为用户也可能会有这种情况呀，网络波动是很正常的。OK，你整体分析的没啥问题，那你开个Unit去修吧。」
> - 「[按目前这个设计，你的话会先排着，等你把卡片点掉（允许或拒绝）才送进去（保证卡片不会被无意取消，状态最稳）。] 我可以接受，毕竟这是AGUI的设计，我们尊重它。」

## 澄清记录

- Q1: 本机网络/代理瞬时 `EOF` 是否纳入修复范围？
  A: 用户明确表示不修本机网络——网络波动对任何用户都很正常，由 Nano 侧容错处理。
- Q2: 当 Worker 弹着授权卡片尚未点击，用户又在聊天里补发新消息时，是否接受先排队等待卡片点击（允许/拒绝）后再送入？
  A: 用户明确同意：“我可以接受，毕竟这是AGUI的设计，我们尊重它。”

## 现象 / 复现

在 MacBook Air 生产运行中，Antigravity (`agy acp --process-per-session`) Worker 暴露出三类现象：

1. **网络波动导致启动降级，Worker 0-turn 致命失败并给出误导报错**：
   - 实例：`worker-bb17cf165062171acade7c18f4851fc6`（2026-12-24 `21:39:05+09` 创建，`21:39:21+09` 失败，`turnCount: 0`），报错：`Antigravity CLI does not offer auto permission mode`。
   - 同期 `agy` 日志（`acp-worker-20261224_213905-39067.log`）证实：本地 OAuth 成功，但 `loadCodeAssist` / `fetchAdminControls` / `availableModels` / `listExperiments` 全部遭遇瞬时网络 `EOF`（`Failed to refresh experiments after sign-in; customizations may be missing until the next sign-in`）；`agy` 未拒绝 `session/new`，而是返回了残缺的成功响应（仅 1 条 slash command vs 正常 77 条、0 个模型 vs 正常 23 个、缺失 `auto` 权限模式）。12/20–12/26 共 665 份 `acp-worker` 日志中有 29 次（约 4.4%）在启动期命中此类 `EOF`。
2. **等待权限审批期间收到追问/宿主提醒，Worker 崩溃且话题委派被收回**：
   - 实例：`worker-698bd757ea834e62c04dda2e0175a053`（2026-12-24 `01:00:35+09` – `01:00:51+09`）。
   - 现场时序（`acp-worker-20261224_005848-38388.log`）：`01:00:35.726` `agy` 发出 `session/request_permission`（`run_command`），Nano 节点审批门禁正在异步评审（耗时 ~16s）；`01:00:47.965` 话题委派 2 分钟兜底提醒（`[Host fallback notice]`）触发 `cli.send(text)`，立即发出第二条 `session/prompt`；`agy` 直接拒绝并返回 `Can't add this prompt to session ...: the running prompt is waiting for a permission or question answer; answer it or send session/cancel, then send this prompt again`；随后 `01:00:51.774` 权限决策返回，但该拒绝错误覆盖了整轮结果，导致 Worker 标记为 `failed` 并强行释放话题委派。
3. **轮次未结束前收到外部 `SIGTERM` 优雅退出（退出码 0），错误文案不够清晰**：
   - 实例：`worker-9337c474a445ccdff7256fecdf19af8c` 与 `worker-de048b892cedd9e37602bb97a8a0cb73`（2026-12-25 `14:10:32+09` 同一秒两进程同时收到 `SIGTERM`，`acp-front` 记录 `Received signal terminated, shutting down` 并以退出码 `0` 退出）。
   - 核实历史：`de048b89` 当时仍停在未完成的 `run_command` 中，`9337c474` 的 `session/prompt` 亦未返回终局响应，二者均**不是**正常完成任务；`cli-process.ts` 仅报 `agy exited (0)`，易被误解为“退出码 0 却被误判失败”。

## 根因

1. **降级启动缺少识别与重启重试**（`packages/cli-runtime/src/drivers/acp-driver.ts:619-625`）：
   - `feat-788-agy-worker-runtime` 确立的核心安全不变量是：Antigravity 必须以 `auto` 模式运行，绝不可静默回退 `default`（否则非白名单工具行为不可控或死锁）。
   - 但当前实现仅在单次 `session/new` / `session/resume` 后做 `!availableModes?.some(e => e?.id === mode)` 判定：
     - 既未区分「`availableModes` 为空/缺失（启动降级）」与「CLI 明确返回了不含 `auto` 的完整模式列表」，报错也隐藏了实际 `availableModes`；
     - 又因为 `agy` 一旦启动期 `loadCodeAssist`/`listExperiments` 失败，**当前子进程会一直留在降级态**，但驱动没有关闭该降级子进程并短暂退避重拉，导致任何瞬时网络抖动直接造成 0-turn 死亡。
2. **ACP 审批等待态下并发发送 `session/prompt` 违反协议约束且污染主轮次状态**（`packages/cli-runtime/src/drivers/acp-driver.ts:242-286, 313-431, 720-758`）：
   - `feat-788` / `feat-927` 在 `acp-driver.ts` 支持了运行中 steer（追加 `session/prompt`），但未追踪当前尚未回复的 `session/request_permission` 请求集合。
   - 只要在等待节点 LLM Gate 评审或用户点卡期间有新消息进入（2 分钟 fallback notice、话题新用户消息、父 Agent `send`），`cli.send()` 就会立即发出 `session/prompt`；触碰 `agy` 服务端硬限制后，`settlePrompt` 以更高的 `rpcId` 将 `stats.outcome` 覆写为 `failed`，直接击穿正在运行的主 prompt。
   - 约束与不变量：
     - `cli.send()` 在审批等待期**绝不能同步阻塞等待审批**（否则会长时间占住 `LocalWorkers.runRootCommand` 根锁并触发 `deliverThreadMessage` 30 秒超时）；
     - 必须保持 `feat-788` 对普通 steer 失败（非权限/问题等待报错）立即按原行为失败的不变量；
     - `stop()` / `close()` 必须立即清空待发队列与重试定时器，绝不在停机后补发消息。
3. **中途意外退出（code 0）诊断信息缺上下文**（`packages/cli-runtime/src/drivers/acp-driver.ts` / `packages/cli-runtime/src/drivers/cli-process.ts`）：
   - 当子进程在活跃轮次未收到 `session/prompt` 响应前意外以退出码 `0` 退出（例如外部 `SIGTERM` 触发优雅退出）时，**必须维持 `failed` 状态（绝不能误标为 `completed`）**；但 `acp-driver.ts` `proc.onExit` 直接透传 `agy exited (0)`，缺少“在当前轮次完成前进程已退出”的语义说明。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 代码审查 | (1) Antigravity 降级启动重启重试是否有界、是否可靠关闭旧降级子进程并保住非降级/未登录/取消时立即失败及不回退 `default` 的不变量；(2) 审批期非阻塞队列 + `waiting for a permission or question answer` 竞态兜底是否在允许、拒绝、多轮审批、立即结束、并发追问及 `stop()`/`close()` 下不死锁、不丢消息、不污染主轮次且不吞普通 RPC 错误；(3) 中途 `exited (0)` 是否维持 `failed` 不变量并输出清晰诊断；(4) `acp-driver.ts` 及拆分模块是否满足单文件行数限制与测试覆盖 | `change-code-review` | 独立代码审查 + `packages/cli-runtime` 与 `packages/dsh-integration` Vitest 回归/新增单测 + `docs-check` / `check_source_size.py` / `check_platform_parity.py` / `check_change_unit_archived.py` |

**关键旅程录屏**: 不录 — 本修复仅调整底层 ACP CLI 子进程驱动的启动重试、审批期 prompt 排队与意外退出诊断，无前端/客户端界面或交互视觉变更。

## 修复

- 提交记录：`e3f29a654`（核心修复与首轮回归测试）、`9d89284e5`（独立代码审查 F1–F4 收口与并发边界回归测试）。
- **`packages/cli-runtime/src/drivers/acp-driver.ts` & `packages/cli-runtime/src/drivers/acp-driver-helpers.ts`**：
  1. **Antigravity 降级启动有界重启重试与明确诊断**：在 `runAcpV1Worker` 中，当 `isAntigravity && mode` 且 `session/new` / `session/resume` / `session/load` 返回的 `availableModes` 缺失目标模式（如网络瞬时 `EOF` 导致 `agy` 启动降级）时，抛出内部哨兵 `AntigravityDegradedStartupError`，先可靠关闭降级子进程，再按 `[200ms, 400ms]` 退避重拉最多共 3 次（`AbortSignal` 取消立即中止）；未登录等认证错、RPC 错、非 Antigravity 驱动或验证探测均 1 次即失败；耗尽重试后报错明确列出实际 `availableModes` 与重试次数，保住绝不静默回退 `default` 的不变量。
  2. **审批等待期非阻塞 FIFO 队列 + 竞态兜底**：
     - 追踪当前未写回执的 `session/request_permission` 请求集合 `pendingPermissionIds`，权限回执通过 `proc.write` 真正落入 stdin 后再移出并唤醒刷新。
     - 只要存在待批权限、正在刷新队列或队列/重试定时器非空，`cli.send()` 立即分配单调序号 `seq` 并以非阻塞方式入队返回 `undefined`（不阻塞 `LocalWorkers.runRootCommand` 根锁与 30s 超时）；审批回执完成后按 FIFO 顺序刷出。
     - 防竞态兜底：若 `agy` 仍返回 `waiting for a permission or question answer`，绝不污染当前活跃轮次的 `stats.outcome` 或 token 统计，而是按 `seq` 升序放回队头并做 `[150, 300, 600, 1200]ms` 有界退避重试；若主 prompt 仍在运行且短退避耗尽，标记 `parked` 静默等待后续权限结束或当前 prompt 结算后立即解泊重发（含拒绝审批导致原 prompt 立刻 `cancelled` 时继续无缝派发已排队的追问）；普通非权限类 steer 错误保持原行为立即失败。
     - `stop()` / `close()` / `proc.onExit` 立即清空待发队列与定时器；当 `stop()` 命中 `events.active && inFlightPrompts === 0`（处于退避等待窗口）时立即刷出草稿并以 `interrupted` 结束轮次，避免等待 60s 超时。
  3. **轮次未结束前 `exited (0)` 诊断清晰化**：通过 `formatAcpUnexpectedExitError` 匹配裸 `exited (0)` 及带 stderr 的 `exited (0): ...`，保持 `state = 'failed'` 不变（绝不误标 `completed`），补充 `(process exited before completing the active turn; it may have been terminated externally)` 说明。
  4. **单文件行数治理**：拆分纯辅助逻辑与统计构造至 `acp-driver-helpers.ts`（366 行），`acp-driver.ts` 保持 796 行（< 800 行上限）。
- **`packages/cli-runtime/tests/acp-driver-startup-and-exit.test.ts` & `packages/cli-runtime/tests/acp-driver-permission-queue.test.ts`**（按行为拆分为两个 <400 行测试文件）：新增 9 项回归测试，覆盖降级 `session/new` 与 `session/resume` 重试、耗尽诊断、认证错不重试、`AbortSignal` 中止退避、审批期非阻塞 FIFO 入队（允许与拒绝取消原 prompt 两种分支）、瞬时权限等待报错不污染主轮次并保持连续双追问 FIFO 顺序、审批等待期与退避窗口调用 `stop()` 立即中断、以及裸/带 stderr 的中途 `exited (0)` 失败诊断。

## 验证

- **红测复现**：先编写复现用例并在修复前运行，复现启动缺 `auto` 0-turn 报错、审批等待期并发发 `session/prompt` 击穿主轮次、以及中途 `exited (0)` 缺少上下文诊断。
- **构建、类型与定向/回归测试**：
  - `pnpm --filter @nano/dsh-integration... build`、`pnpm --filter @nano/cli-runtime typecheck`、`pnpm --filter @nano/dsh-integration typecheck` 全部通过；
  - `pnpm vitest run packages/cli-runtime/tests/acp-driver-startup-and-exit.test.ts packages/cli-runtime/tests/acp-driver-permission-queue.test.ts`：2 文件 9/9 通过；
  - `pnpm vitest run packages/cli-runtime/tests/main-engine-recovery.test.ts packages/dsh-integration/tests/local-worker-antigravity.test.ts packages/dsh-integration/tests/local-worker-permissions.test.ts packages/dsh-integration/tests/external-worker-approval.test.ts packages/dsh-integration/tests/local-worker-conformance.test.ts`：49/49 通过（合计 7 文件 58/58 通过）。
- **仓库门禁检查**：
  - `python3 scripts/check_source_size.py --base origin/develop`：0 阻断（`acp-driver.ts` 796 行，`acp-driver-helpers.ts` 366 行）；
  - `NANO_TEST_BASE_REF=origin/develop python3 -m pytest tests/contract/test_test_naming_and_size_contract.py tests/contract/test_runtime_dependency_contract.py`：全部通过；
  - `python3 scripts/check_platform_parity.py --base origin/develop`、`./scripts/docs-check`、`python3 scripts/check_change_unit_archived.py --base-ref origin/develop --head-ref unit/bugfix-1180-agy-acp-startup-and-permission-queue`、`git diff --check` 全部通过。
