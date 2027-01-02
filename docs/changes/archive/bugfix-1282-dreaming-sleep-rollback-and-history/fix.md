# bugfix-1282: dreaming-sleep-rollback-and-history

## Relations

- Covers: `OPT-01`（Dreaming 期间 macOS 休眠防护、异常中止回滚、`SessionHandleClosedError` 竞态修复、Antigravity `session/new` 启动超时重试）、`OPT-03`（Dreaming `conversations` 线程目标白名单归一化、跳过无用 `extract` manifest 与过期/孤儿运行目录清理）、`OPT-10`（Dreaming `edit` 前先 `read` 提示词强化，消除 `FS_NOT_OBSERVED`）。
- Related change ID: `docs/changes/ids/1282.md`

## 原始报告

来源：生产节点日志与轨迹审计（`OPT-01` / `OPT-03` / `OPT-10`）。

1. **Dreaming 夜间执行期间宿主机休眠导致中断与脏仓库残留（`OPT-01`）**：
   - macOS 节点在夜间自动 Dreaming 期间进入空闲休眠，造成上游 LLM 流断连与非正常中止。
   - Dreaming consolidate 轮次异常中止后，工作树残留多个已改/未跟踪的临时文件（例如 8 个未提交文件），导致运行落为 `partial` 并污染后续重试。
   - Dreaming 结束后 `options.notify()` 与 `handle.dispose()` 竞态，导致 Work/轨迹观察者在读取刚关闭的 session 时触发 `SessionHandleClosedError: flush on a closed handle` 并向调用方抛出 `RpcError`。
   - Antigravity CLI 在冷启动或高负载时 `session/new` 偶发超过 60s 握手超时，直接失败而未做清理重试。
2. **Dreaming 历史查询误拒线程目标与运行目录膨胀（`OPT-03`）**：
   - Dreaming 调用 `conversations` 工具读取合法线程目标（如 `c_680dfd:3f80300d`）时，尽管基础会话 `c_680dfd` 已在批次允许目录内，仍因未剥离 `:threadId` 后缀而抛出 `Conversation is outside this batch source directory.`。
   - 每次 `extract` 阶段均在 `maintenance/dreaming/<runId>/` 写入无用的 27B `{"versions":{},"legacy":[]}` `manifest.json`，且 `recover()` 超过 7 天后只删子路径而不删整个目录，造成历史目录长期堆积。
3. **Dreaming `edit` 高频 `FS_NOT_OBSERVED` 报错（`OPT-10`）**：
   - 95.7% 的 DSH `edit` 工具错误为 `FS_NOT_OBSERVED`，主要因为 `MEMORY.md`、`knowledge/proactivity-signals.md`、`knowledge/proactivity-policy.md` 已预先注入用户提示词，模型误以为无需再在当前会话调用 `read` 即可直接 `edit`。

## 现象 / 复现

1. **macOS 空闲休眠与异常中止残留**：
   - 在 macOS 上执行长时间 Dreaming 时，运行时未持有系统空闲休眠抑制（`caffeinate`），系统空闲即休眠；当 `runDreamingAgent` 在 `end?.type !== 'turn/end' || end.data.reason.kind !== 'completed'` 或流超时/中止退出时，未调用 `library.rollbackBatch(start)`，直接离开 `try` 块，致使记忆仓库遗留未提交修改与新增未跟踪文件。
2. **句柄关闭竞态**：
   - `dreaming.ts` 在完成/失败路径中先调用 `saveRun()`（触发 `options.notify()`）和 `publish()`（再次触发 `options.notify()`），随后才执行 `await this.disposeHandle(work)`；`DescendantReader.eventPage()` 与 `observe()` 对 `sessions.flush()` 抛出的 `SessionHandleClosedError` 未捕获降级，直接向上抛出错误。
3. **Antigravity `session/new` 握手超时**：
   - `acp-driver.ts` 的 `request('session/new', ...)` 复用 60s 默认超时且无子进程清理后重试机制。
4. **`conversations` 线程目标被拒 & 目录堆积**：
   - `memory-source-view.ts` 在提取允许列表时对非 `external:` 目标剥离 `:threadId`，而 `dreaming-history.ts` 校验 `allowedConversations().includes(args.target)` 时未做对称归一化。
   - `dreaming.ts` `prepare()` 对 `stage === 'extract'` 仍执行 `mkdir` 和写入空 `manifest.json`；`recover()` 过期清理仅删除子目录名列表，保留 `manifest.json` 与空目录，也不清理 `maintenance/dreaming/` 下的孤儿历史目录。
5. **Dreaming 提示词缺少当前会话 `read` 显式提醒**：
   - `dreaming-prompts.ts` 仅写 “Before changing an existing page, read it in full”，未明确说明即便页面内容已出现在 prompt 中或经历 context rollover 后，仍须在当前会话显式调用 `read` 工具才能 `edit`。

## 根因

### 原始设计意图与不变量

- **原子提交与失败无脏副作用**：自统一私仓 Git 宿主原子提交架构（`feat-1199`）起，Dreaming 模型只编辑 Markdown 文件、禁止运行 `git`，由宿主在全部校验通过后调用 `commitPendingChanges()` 与 `syncMemoryIndex()` 原子提交。此前仅在 3 次修复反馈耗尽（`feedback === 3`）时调用 `library.rollbackBatch(start)`，遗漏了轮次异常中止/超时路径；同时必须保留「轮次已完成、进入宿主提交阶段后失败或已有已落盘 receipt」时的 `partial` 语义与崩溃恢复 `recover()` 语义，不得误回滚已确认或新启动批次的数据。
- **活句柄与冷持久化的无缝切换**：`DescendantReader` 的核心不变量是「不越过未 flush 的活事件推进游标」。当活句柄因并发 `dispose()` 抛出 `SessionHandleClosedError` 时，该会话已进入关闭/落盘态，正确行为是回退到冷持久化观测路径（`sessionPersistence` / `sessionQuery`）重新认证已落盘切面；而 `flush()` 返回 `false`（真无持久化屏障）仍必须严格 fail-closed 抛 `RpcError(-32005)`。
- **批次会话范围最小权限**：允许目录以基础会话 ID（非 `external:` 剥离 `:threadId`）为准；线程目标 `base:threadId` 属于对应基础会话且必须原样透传给 `memory.conversations`，同时禁止通过冒号绕过未授权会话或 `external:` 目标。
- **进程生命周期零泄漏**：任何辅助子进程（macOS `caffeinate`）和重试的 ACP 子进程在正常结束、异常抛错、取消信号与 `stop()` 退出时必须全部释放，不得遗留孤儿进程。

### 具体根因拆解

1. `packages/cli-runtime` 与 `packages/dsh-integration` 缺少 macOS 休眠抑制辅助器，Dreaming 定时 tick 亦未观测宿主机休眠时钟跳变。
2. `packages/dsh-integration/src/knowledge/dreaming-agent.ts` 仅在 `feedback === 3` 分支执行 `rollbackBatch(start)`，未在 `catch` 路径为异常中止/未完成轮次回滚未提交改动。
3. `packages/dsh-integration/src/descendants.ts` 未识别 `SessionHandleClosedError` 并回退冷持久化；`packages/dsh-integration/src/knowledge/dreaming.ts` 在 `disposeHandle` 前就通过 `saveRun` / `publish` 唤醒了等待方。
4. `packages/cli-runtime/src/drivers/acp-driver.ts` 与 `cli-process.ts` 未给 `session/new` 提供独立的 90s 超时与 1 次子进程清理重连重试。
5. `packages/dsh-integration/src/knowledge/dreaming-history.ts` 校验 `args.target` 时未复用 `memory-source-view.ts` 的 `:threadId` 基础会话归一化规则。
6. `packages/dsh-integration/src/knowledge/dreaming.ts` 与 `dreaming-agent.ts` 在 `extract` 阶段仍创建目录与读写空 `manifest.json`；`recover()` 过期清理未删除整个 `run.directory` 且缺少对 `maintenance/dreaming/` 孤儿目录的清扫。
7. `packages/cli-runtime/src/knowledge/dreaming-prompts.ts` 对「先调 `read` 再调 `edit`（含已注入 prompt 的页面与 rollover 后）」未给出足够明确的当前会话工具级提醒。

## 本次审查安排

- 本 unit 为 Bugfix lite，不修改跨包架构红线或外部协议。
- 实施完成后交由独立 reviewer subagent 审查 diff、不变量、边界条件与回归测试覆盖，再按结论决定归档与提 PR。

## 修复

1. **macOS 空闲休眠抑制与时钟跳变检测（`OPT-01` Part 1）**：
   - 新增 `packages/cli-runtime/src/knowledge/sleep-inhibitor.ts` 并从 `@nano/cli-runtime` 导出 `createMacOsSleepInhibitor`、`detectSleepJump`、`SleepInhibitor`：
     - 引用计数管理 `/usr/bin/caffeinate -i -w <pid>`（`stdio: 'ignore'`、`unref()`、绑定 `process.once('exit')` 兜底，最后持有者释放或 `dispose()` 时 `SIGTERM` 退出）；非 macOS、二进制缺失或 spawn 报错时安全降级为无操作；全部依赖可注入单测。
   - 在 `packages/dsh-integration/src/knowledge/dreaming.ts` 与 `packages/cli-runtime/src/knowledge/cli-dreaming-runner.ts` 活动期持有 `sleepInhibitor` 并在所有退出路径（正常、失败、取消、超时强收口、`stop()` / `dispose()` / `effect` 销毁）释放；`sleep-inhibitor.ts` 为释放回调增加 `generation` 代际保护，避免 `dispose()` 后旧持有者延迟释放误杀新断言；`apps/node/src/main.ts` 关停链路接线调用 `cliDreamingRunner.dispose()`；在 `Dreaming` 1s 调度 tick 与 `apps/node/src/runtime-product-bridge.ts` 60s `startDreamingWatch` 中通过 `detectSleepJump` 记录宿主机休眠跳变日志。
2. **异常中止与超时回滚未提交工作树（`OPT-01` Part 2）**：
   - 修改 `packages/cli-runtime/src/knowledge/memory-documents.ts`：`batchStart()`（串行化）对进入本轮前已存在的未提交修改、已删除已跟踪文件与预存未跟踪文件通过 `git hash-object -w --no-filters --stdin` 记录精确字节 `dirtySnapshot`，`rollbackBatch(start)` 回滚时清理本轮新增未跟踪文件、刷回 `start.head` 并精确恢复 `dirtySnapshot`，既保留先前 `partial` 或手动编辑不丢失，也防止 `observeBatch` 误判状态。
   - 修改 `packages/dsh-integration/src/knowledge/dreaming-agent.ts` 与 `dreaming.ts`：追踪 `consolidationTurnStarted`（在 `handle.agent.followup(...)` 发起前才置为 `true`）、`commitStarted`、`rolledBack` 并向 `Active` 注册幂等回滚回调 `registerRollback`；在正常 `catch` 路径以及 1 小时超时 `forceSettle()`（在 `releaseLocks()` 之前执行有界回滚）均回滚未提交改动，同时在 `followup` 启动前失败、进入 `commitPendingChanges()` 后或已有已保存 `receipts` 时保留原有 `partial` 语义。
3. **消除 `SessionHandleClosedError` 竞态（`OPT-01` Part 3）**：
   - 修改 `packages/dsh-integration/src/descendants.ts`：在 `confirm()`、`eventPage()`（维护子会话与普通子会话活读及二次冷切）和 `observe()`（前/后 `flush`）捕获 `SessionHandleClosedError`（同时校验 `instanceof`、`name` 与 `on a closed handle` 文案），优雅降级至冷持久化路径（`sessionPersistence` / `sessionQuery`）；真实未 flush（返回 `false`）仍严格抛 `RpcError(-32005)`。
   - 修改 `packages/dsh-integration/src/knowledge/dreaming.ts`：`saveRun(run, notify = true)` 在紧邻 `publish()` 的终态落盘时传入 `notify = false`，并在非超时 `publish()` 中于 `options.notify()` 之前完成 flush、`finishMaintenance` 与 `disposeHandle`。
4. **Antigravity `session/new` 启动超时韧性（`OPT-01` Part 4）**：
   - 修改 `packages/cli-runtime/src/drivers/cli-process.ts`、`acp-driver-helpers.ts`、`acp-driver.ts`、`drivers.ts`，并拆出独立握手模块 `packages/cli-runtime/src/drivers/acp-session-setup.ts`（使 `acp-driver.ts` 保持 <= 800 行）：`acknowledged()` 超时抛出类型化 `CliAckTimeoutError`；交互式会话保持默认 `60_000ms` 超时与 `0` 次重试（避免前台聊天卡死白等）；后台 `CliDreamingRunner` 显式传入 `ACP_DREAMING_SESSION_NEW_TIMEOUT_MS = 90_000` 与 `ACP_DREAMING_SESSION_NEW_MAX_RETRIES = 1`，在 `session/new` 触发瞬态超时且调用方未取消时干净关闭子进程并重试 1 次。
5. **Dreaming `conversations` 线程目标白名单归一化（`OPT-03` Part 1）**：
   - 在 `packages/dsh-integration/src/knowledge/memory-source-view.ts` 抽出并导出 `normalizeConversationTarget(target)` 供 `sourceConversations` 与 `packages/dsh-integration/src/knowledge/dreaming-history.ts` 共用，允许合法基础会话下的 `:threadId` 目标（如 `c_680dfd:3f80300d`）通过校验并原样透传，继续拒绝未授权基础会话与非法 `external:` 目标。
6. **停止写无用 `extract` manifest 并清理过期/孤儿运行目录（`OPT-03` Part 2）**：
   - 修改 `packages/dsh-integration/src/knowledge/dreaming.ts`（`prepare()` 在 `stage === 'extract'` 直接返回）与 `dreaming-agent.ts`（`extraction` 时不读取 `manifest.json`）。
   - 在 `dreaming.ts` 新增 `pruneDreamingDirectories(agentHomes, retired)`（`canonicalDirKey` 在目标路径 `ENOENT` 时递归解析最近存在祖先的 `realpath` 并做 Windows 大小写归一；跳过 `retired` agent 的过期目录；删除每个条目前实时重检 `active` 与 `runs` 消除并发 `prepare()` TOCTOU），并在 `recover(retired)` 与 consolidate 完成后调用。
7. **Dreaming 提示词 `read`-before-`edit` 强化（`OPT-10`）**：
   - 修改 `packages/cli-runtime/src/knowledge/dreaming-prompts.ts`，在 `Editing discipline & hard-anchor protection` 中明确提醒：修改已有页面前必须在当前会话显式调用 `read` 工具（包括内容已在 prompt 预注入的 `MEMORY.md`、`knowledge/proactivity-signals.md`、`knowledge/proactivity-policy.md` 以及 context rollover 之后），再执行局部 `edit`。

## 验证

- **全量构建与类型检查**：
  - `pnpm build` → 全部 9 个工作区包及 Node release 构建通过。
  - `pnpm typecheck` → 全部 9 个工作区包 + `evals` + `scripts/contract-inventory` 通过。
- **架构红线与源码/测试门禁检查**：
  - `python3 scripts/check_source_size.py` → **阻断 0 份**（`acp-driver.ts` 拆出 `acp-session-setup.ts` 后降至 <= 800 行）。
  - `NANO_TEST_BASE_REF=origin/develop .venv/bin/python -m pytest tests/contract/test_test_naming_and_size_contract.py tests/contract/test_runtime_dependency_contract.py -q` → **19 passed**。
  - `python3 scripts/change_unit_ids.py check && python3 scripts/docs_check.py` → 全部通过。
- **新增与更新的回归测试**：
  - `packages/cli-runtime/tests/sleep-inhibitor.test.ts`：覆盖 macOS `caffeinate` 引用计数申请/释放/销毁零泄漏、`dispose()` 后 `generation` 代际防误杀、非 macOS / 二进制缺失 / spawn 错误安全降级、休眠跳变检测及三类角色 Dreaming prompt `read`-before-`edit` 提示。
  - `packages/cli-runtime/tests/acp-driver-startup-and-exit.test.ts`：覆盖交互式默认 `60s / 0` 重试与 Dreaming 专用 `90s / 1` 重试常量、类型化 `CliAckTimeoutError` 识别（含 `redact` 改写消息场景）、1 次子进程清理重连成功、耗尽重试抛出原 `CliAckTimeoutError` 以及 caller abort 不重试。
  - `packages/cli-runtime/tests/cli-dreaming-sleep-and-rollback.test.ts`：覆盖 `MemoryDocuments.rollbackBatch(start)` 保留预存已跟踪修改（含 CRLF）、已删除已跟踪文件与预存未跟踪文件并清理本轮新增未跟踪文件；以及 `CliDreamingRunner` 跨成功、报错、取消、超时与 `dispose()` 的 `SleepInhibitor` 生命周期。
  - `packages/dsh-integration/tests/dreaming-timeout-rollback-and-prune.test.ts`：覆盖预存 `MEMORY.md` 未提交修改在本轮合并中途失败后的完整保留与 `failed` 状态、1 小时超时 `forceSettle()` 在 `releaseLocks()` 前完成有界回滚，以及 `pruneDreamingDirectories` 的 `retired` 跳过、`ENOENT` 父目录 symlink `realpath` 归一与并发 `active` 目录保护。
  - `packages/dsh-integration/tests/descendants.test.ts`：覆盖 `eventPage()`（维护子会话与普通子会话）及 `catalog()` / `observe()` 在 `SessionHandleClosedError` 下回退冷持久化。
  - `packages/dsh-integration/tests/dreaming-history.test.ts`：覆盖 `allowed:3f80300d` 线程目标放行透传、`foreign:3f80300d` 与 `external:allowed:3f80300d` 拒绝。
  - `packages/dsh-integration/tests/dreaming-sleep-and-cleanup.test.ts`：覆盖 `Dreaming` 跨成功/失败/停止的 sleep inhibitor 生命周期、`dispose` 先于 `notify()` 时序、异常中止回滚多个脏/未跟踪文件、提交阶段失败保留 `partial` 语义、`followup` 启动前失败不误回滚已有脏编辑、`extract` 不写 `manifest.json`、以及 `recover()` 在普通路径与符号链接 `config.agentHome` 场景下保留活跃/非终态/未过期目录并整目录清理 >7d 过期目录与孤儿目录。
  - `packages/dsh-integration/tests/dreaming-incomplete-runtime.test.ts`：更新 `model-error` 与 `cancelled` 断言，验证异常中止后 `MEMORY.md` 恢复原状、`git status --porcelain` 干净且状态为 `failed`。
- **相关 Vitest 套件全量回归**：
  - `packages/dsh-integration`（17 个相关测试文件：`descendants`, `dreaming-history`, `dreaming-recovery`, `dreaming-sleep-and-cleanup`, `dreaming-timeout-watchdog`, `dreaming-timeout-watchdog-settlement`, `dreaming-incomplete-runtime`, `dreaming-runtime`, `dreaming-task-runtime`, `dreaming-scheduling`, `dreaming-prelaunch-and-handoff`, `dreaming-boundary-resilience`, `dreaming-cycle-runtime`, `dreaming-bash-runtime`, `dreaming-ordinary-summary-runtime`, `memory-source-boundary`, `memory-sources`）→ **17 files / 101 tests passed**（复查补测后 7 个受影响核心文件 **7 files / 42 tests passed**）。
  - `packages/cli-runtime`（9 个相关测试文件：`sleep-inhibitor`, `acp-driver-startup-and-exit`, `acp-driver-permission-queue`, `cli-process-close-retry`, `cli-dreaming-schedule-and-retry`, `cli-dreaming-timeout-watchdog`, `cli-dreaming-wake-and-prelaunch`, `cli-dreaming-sources`, `private-git-and-host-commit`）→ **9 files / 45 tests passed**。
