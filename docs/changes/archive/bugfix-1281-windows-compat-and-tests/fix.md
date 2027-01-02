# bugfix-1281: Windows 生产兼容性与跨平台测试回归修复

## Relations

- Related: `feat-1274-pa-operation-parity`, `feat-1273-dsh-040-upgrade`, `bugfix-1270-local-node-detail-bootstrap`, `feat-1265-external-channel-files`

## 原始报告

> 最新的develop分支还没有在Windows上验证过，你要不要帮我去验证验证，看一下有哪些潜在的问题。我担心有一些Windows不兼容的问题。因为这两天合入了很大的代码修改。
>
> 这些问题都是一些直接可以修复的问题，是吗？有没有涉及到需要做产品决策的？就需要定用户体验呢之类的。
>
> 我看错了，应该是先走第一批跟第三批

**Agent 范围解读**：按用户指令本次修复第一批（P0/P1 生产代码确定性 Windows 缺陷）与第三批（P2 Windows 测试、Python 工具链与轻微编译告警）。第二批（`atomicPrivate`/临时凭据 Windows NTFS ACL 收紧，以及 DSH 0.4.0 Windows 冷启动耗时与 `codex-file-approval` 性能/时序专项）不在本 unit 范围，留待后续独立 unit 跟进。

## 现象 / 复现

在 Windows x64（Node `v24.22.1`，pnpm `11.7.0`，Python `3.12.10`）上验证 `develop`（`7ef65066d` / `8f013da75`）暴露以下确定性问题：

1. **P0-1 Windows Shell 工具 `'pwsh'` 遗漏于审批与自动放行禁止名单**：
   - `apps/im-server/src/personal-agent-management.ts` 的 `sensitiveTools` 仅含 `'bash'` 而不含 `'pwsh'`，导致 `managementNeedsApproval()`、`planAgentCreation()` 与 `PersonalAgentCreation` 在 Windows 节点给 Agent 增配 `'pwsh'` 时跳过强制 owner 审批。
   - `packages/dsh-integration/src/policy/approval.ts` 的 `alwaysAllowTools` 禁止名单同样仅含 `'bash'` 而漏 `'pwsh'`，导致 `alwaysAllowTools` 含 `'pwsh'` 时直接 `allow('safe_tool')` 绕过分类器审查。
2. **P0-2 `CliProcess.close()` 与 `WindowsJobRunner.exe` 并发关闭竞态超时并泄漏孤儿进程**：
   - 运行 `pnpm exec vitest run packages/cli-runtime/tests/windows-ipc-spawn-and-vault.test.ts -t "closes CliProcess cleanly"` 稳定超时失败（`Timed out waiting for CLI process to close`）。
   - 脱离 Vitest 连续 5 次执行 `new CliProcess(process.execPath, ['-e', 'process.exit(0)'], tmpdir(), { closeTimeoutMs: 2500 }).close()`，4/5 次超时并遗留 4 个持有继承 `stdout`/`stderr` 管道的 `node.exe` 挂起子进程。
3. **P1-2 `stageOutboundImage` / `stageOutboundFile` 在 Windows 上缺少非阻塞打开保护**：
   - `packages/personal-assistant/src/external.ts` 使用 `constants.O_RDONLY | constants.O_NONBLOCK`，但在 Windows Node 24 下 `constants.O_NONBLOCK === undefined`，无法阻止 `\\.\pipe\...` 或保留设备路径在 `stat()` 前阻塞 libuv 线程池。
4. **P1-4 `apps/desktop/src/local_node/stop_receipts.rs` 使用原始 `PathBuf` 作为 `HashSet` 键**：
   - Windows 上不同大小写、分隔符或 `\\?\` 路径前缀会导致 `forget()` / `confirmed()` 失配。
5. **P2 Windows 测试与工具链确定性失败**：
   - `packages/dsh-integration/tests/deepseek-official.test.ts:83` 无平台判断直接断言 `stat().mode & 0o777 === 0o600`（Windows 固定返回 `0o666` / `438`）。
   - 4 个 TS 测试硬编码调用 `python3`（在 Windows 命中 Microsoft Store stub 退出码 `9009`）：`packages/personal-assistant/tests/global-work-recovery.test.ts:303`、`packages/personal-assistant/tests/inbox.test.ts:377`、`apps/node/tests/logical-clock.test.ts:136`、`packages/dsh-integration/tests/evaluation-worker-wire.test.ts:31,66`。
   - `packages/cli-runtime/tests/cli-dreaming-schedule-and-retry.test.ts` 将带 `#!/usr/bin/env node` 的 `.mjs` 文件直接传给 `spawn`（Windows 无法直接执行，2/2 失败）。
   - `apps/node/tests/device-pairing.test.ts:352` 在 Windows 运行 `assets/install.sh`（报错 `Use macOS, Linux, or WSL on Windows.`）；`packages/cli-runtime/tests/computer-desktop.test.ts` 4 个 macOS 用例未传/守卫平台导致在 Windows 失败。
   - `packages/dsh-integration/tests/windows-security-guards-and-paths.test.ts:221` 调用 `applyHaloRuntime` 触发 `listenForEvaluationControl` 异步未捕获拒绝（`Missing evaluation pipe credential`），令 Vitest 报 Unhandled Rejection 退出非零。
   - Python 测试套件：9 个 POSIX 专属测试文件顶层裸导入 `fcntl`/`pwd` 中断 `pytest` 收集；`tests/unit/test_desktop_packaging.py:86-97` 对 Windows pnpm NTFS junction 未 `resolve()` 导致 `MODULE_NOT_FOUND`；`tests/contract/test_client_contract_parity.py:118` 直接执行 `["pnpm", ...]` 报 `FileNotFoundError`；`tests/contract/test_ios_palette_contract.py:243-265` 缺 `encoding="utf-8"` 在默认中文 Windows（`PYTHONUTF8=0` / `gbk`）下 `UnicodeDecodeError`；`tests/e2e/critical_paths/_wire_check.py:19` 的 `httpx.post` 未设 `trust_env=False` 在系统代理下访问 `127.0.0.1` 返回 `502`；`tests/contract/test_ci_change_scope_contract.py:344` 无缓存重复 `os.stat` 遍历在 Windows 上触发 pytest timeout。
   - Rust Windows 编译存在 1 条无害 `unused import` 告警（`apps/desktop/src/local_node.rs:17`）。

## 根因

1. **Windows Shell 工具名 `'pwsh'` 遗漏（回归来源：`efd9ca0d6` / `4d5145b9b` / `3fe427701`，关联 `feat-1274` 与 `feat-995`）**：
   - 仓库其他 DSH 守卫（`document-memory.ts`、`harness-handoff.ts`、`local-workers/inspector.ts`、`tool-presentation.ts`）均同时列出了 `'bash'` 与 `'pwsh'`，但 `personal-agent-management.ts` 与 `approval.ts` 新增/维护受限工具列表时只写了 `'bash'`。
   - **原始设计意图与不变量**：任意可直接在宿主机执行命令的壳工具在 PA 代管/代建时必须强制 owner 审批，且在 `NanoApproval` 中永不得因 `alwaysAllowTools` 被静默放行；macOS/Linux（`'bash'`）和 Windows（`'pwsh'`）语义必须完全对等。
2. **`WindowsJobRunner.exe` 与 `taskkill /t /f` 的创建/入 Job 窗口竞态（引入 commit：`0b6fd311e` / `2a20333d1`）**：
   - `WindowsJobRunner.cs` 在 `CreateProcess(..., CREATE_SUSPENDED, inheritHandles: true)` 与 `AssignProcessToJobObject(hJob, hChildProcess)` 之间存在未入 Job 窗口。外部 `CliProcess.close()` 调用 `taskkill /pid <runnerPid> /t /f` 时，若 `WindowsJobRunner.exe` 在 `taskkill` 枚举进程树之后才创建子进程并在 `AssignProcessToJobObject` 之前被强杀，子进程既不在 Job 内也不会被 `taskkill` 杀掉，且保持挂起态持续占用继承的标准管道，导致父进程永远等不到 `close` 事件。
   - **原始设计意图与不变量**：`WindowsJobRunner.exe` 必须在子进程启动并受控于 `KILL_ON_JOB_CLOSE` Job Object 时确保异常退出/父进程强杀零孤儿进程泄漏，同时保持正常退出码 `0` 时 `ReleaseJob` 不误杀子进程有意拉起的独立后台/GUI 应用；`CliProcess.close()` 无论与子进程启动或退出如何并发，都必须可靠收敛。
   - **根治思路**：在 `WindowsJobRunner.cs` 中先将 `WindowsJobRunner.exe` 自身（或通过嵌套 Job）在 `CreateProcess` **之前**就与带 `KILL_ON_JOB_CLOSE` 的 Job 绑定，或者利用 Windows 8+ 嵌套 Job：在 `CreateProcess` **之前**用 `AssignProcessToJobObject(hJob, GetCurrentProcess())` 让 `WindowsJobRunner.exe` 自身先进入 `hJob`（不带 `CREATE_BREAKAWAY_FROM_JOB`），于是内核保证 `CreateProcess` 创建的子进程**原子地、从出生第一刻起就属于同一个 `hJob`**（无需任何 `CreateProcess` -> `AssignProcessToJobObject` 窗口！），且进程干净退出 `0` 时照常调用 `ReleaseJob(hJob)` 清除 `KILL_ON_JOB_CLOSE` 标志，保留原不变量！同时在 `CliProcess.close()` 处确认 `terminateRuntimeTree` 与 `WindowsJobRunner` 配合彻底消除挂起孤儿。
3. **`external.ts` Windows 命名管道/保留设备路径保护缺失（引入 commit：`2c8d3d026`，`feat-1265`）**：
   - POSIX 依靠 `O_NONBLOCK` 防止 `open()` 在 FIFO/设备节点上卡死；Windows Node 无 `O_NONBLOCK`，需在 `open()` 前显式拒绝 Win32 设备前缀（`\\.\`、`\\?\pipe\`、`//./` 等）及 DOS 保留设备基名（`CON`/`PRN`/`AUX`/`NUL`/`COM1-9`/`LPT1-9`），同时保留正常本地路径与 UNC 共享文件路径支持。
4. **`stop_receipts.rs` 路径键未规范化（引入 commit：`9b9cac19b`，`bugfix-1270`）**：
   - Windows 路径大小写不敏感且可能带 `\\?\` 前缀或 `/` 与 `\` 混用，应在模块内部对 key 做跨平台规范化（Windows 上剥离 verbatim 前缀、统一反斜杠并转小写），保持外部签名与非 Windows 行为不变。
5. **Windows 测试与工具链跨平台缺口**：
   - 均为 Linux/macOS 环境下编写测试时忽略 Windows 差异（POSIX mode bits、`python3` Store alias、`.mjs` shebang、`install.sh`/macOS bundle ID、无 guard 的 `fcntl`/`pwd`、NTFS junction 未 `resolve()`、`pnpm.CMD`、默认 GBK 编码、系统代理 `trust_env`、无缓存重复 `os.stat`）。修复时严格遵守 [docs/development/testing.md](../../development/testing.md) 不削弱原有断言与回归覆盖。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 代码与跨平台正确性审查 | Batch 1 四个生产修复是否保住全部原始不变量（`pwsh` 审批与非自动放行、`WindowsJobRunner` 零竞态且保留 exit 0 release、`external.ts` 不误伤正常 Windows 路径、`stop_receipts` 键一致性），以及 Batch 3 测试/脚本修复是否未削弱任何跨平台回归保护？ | `change-code-review` | 独立审查者核对冻结 diff、Windows 实测验证输出、C# 宿主编译与 Vitest/pytest/Cargo 回归结果 |

**关键旅程录屏**: 不录；本次均为后端安全校验、Win32 进程树包装器、底层文件路径守卫与测试/脚本修复，不涉及任何前端/桌面可见界面改动。

## 修复

- Commit `8807006a0` (`fix(bugfix-1281/M1-fix): guard Windows pwsh approval, JobRunner startup race, pipe paths, and stop receipts`)：
  - `apps/im-server/src/personal-agent-management.ts`：在 `sensitiveTools` 中补齐 `'pwsh'`（覆盖 `managementNeedsApproval`、`pa-create-agent.ts`、`personal-agent-creation.ts`），并在 `apps/im-server/tests/personal-agent-management.test.ts` 新增回归测试。
  - `packages/dsh-integration/src/policy/approval.ts`：在 `NanoApproval` 的 `alwaysAllowTools` 禁止名单中补齐 `'pwsh'`，并在 `packages/dsh-integration/tests/windows-security-guards-and-paths.test.ts` 新增回归测试（同时修复该文件 `applyHaloRuntime` 的 `NANO_EVAL_PIPE_TOKEN` 异步未捕获拒绝）。
  - `packaging/windows-host/WindowsJobRunner.cs`：在 `CreateProcess` 之前创建并绑定临时嵌套 `hStartupJob`（`KILL_ON_JOB_CLOSE | BREAKAWAY_OK`）到 runner 自身，使 `CREATE_SUSPENDED` 子进程从出生起原子继承 Job 管控；待子进程绑定到仅含子树的 `hJob` 后立即 `ReleaseJob(hStartupJob)` + `CloseHandle(hStartupJob)`，消除 `taskkill /t /f` 并发关停时的挂起孤儿窗口，并保持正常退出码 `0` 时 `ReleaseJob(hJob)` 与异常退出时 `TerminateAndDrainJob(hJob)` 的全部原不变量。
  - `packages/personal-assistant/src/external.ts`：新增并接入 `assertSafeLocalOutboundPath()`，在 `stageOutboundImage` 与 `stageOutboundFile` 的 `open()` 前拦截 Windows 设备命名空间（含混合斜杠）、非白名单 `\\?\` 命名空间、UNC `pipe`/`mailslot` 共享（含重复分隔符）与保留 DOS 设备名（`CON`/`PRN`/`AUX`/`NUL`/`COM1-9`/`LPT1-9`），并改用 `constants.O_RDONLY | (constants.O_NONBLOCK ?? 0)`；在 `packages/personal-assistant/tests/external.test.ts` 新增覆盖正常本地/UNC/长路径与全部拦截向量的回归测试（含审查闭环提交 `f94bc8941`、`429fec977`）。
  - `apps/desktop/src/local_node/stop_receipts.rs` 与 `apps/desktop/src/local_node.rs`：复用 `strip_windows_verbatim_prefix` 新增 Windows 路径规范化键（剥离大小写无关 `\\?\` 与 `\\?\UNC\`、统一分隔符、转小写）及单测（含 `f94bc8941`）；将 `publish_seed_runtime` 导出收窄为 `#[cfg(all(windows, test))]` 消除非测试构建告警。
- Commit `dc6bb0373` (`test(bugfix-1281/M1-fix): fix Windows compatibility across TS and Python test suites`)：
  - `packages/dsh-integration/tests/deepseek-official.test.ts`：为 `0o600` POSIX 模式断言加 `process.platform !== 'win32'` 守卫。
  - `packages/personal-assistant/tests/global-work-recovery.test.ts`、`packages/personal-assistant/tests/inbox.test.ts`、`apps/node/tests/logical-clock.test.ts`、`packages/dsh-integration/tests/evaluation-worker-wire.test.ts`：按平台选择 `python` / `python3`，避开 Windows Store `python3` alias stub（exit `9009`）。
  - `packages/cli-runtime/tests/cli-dreaming-schedule-and-retry.test.ts`：Windows 下生成标准 npm `.cmd` shim 包装假 codex `.mjs`，并为多子进程用例补充 Windows 60s 超时预算。
  - `apps/node/tests/device-pairing.test.ts` 与 `packages/cli-runtime/tests/computer-desktop.test.ts`：分别在 Git Bash 测试桩中提供 `uname()` 模拟并在 macOS 测试中显式传入 `{ platform: 'darwin' }`，保留全部断言覆盖。
  - 9 个 POSIX 专属 Python 测试文件（`tests/contract/test_mini_*.py` 7 个、`tests/integration/test_e2e_preview.py`、`tests/unit/test_dolphinbench_runner.py`）：按 `docs/development/testing.md` §5 在顶层补充 `pytest.importorskip("fcntl"|"pwd")`；`tests/unit/test_desktop_packaging.py` 对 pnpm NTFS junction 改用 `.resolve()`；`tests/contract/test_client_contract_parity.py` 使用 `shutil.which("pnpm") or "pnpm"`；`tests/contract/test_ios_palette_contract.py`、`tests/contract/test_release_parallel.py`、`tests/contract/test_ci_change_scope_contract.py`、`tests/contract/test_mini_candidate.py` 补齐 `encoding="utf-8"`；`tests/contract/test_ci_change_scope_contract.py` 增加相对导入与直接依赖缓存消除 Windows `os.stat` 超时；`tests/e2e/critical_paths/_wire_check.py` 与 `_im_client.py` 对回环地址关闭 `httpx` 系统代理（`trust_env=False`）。

- Commit `66c76e9c8` (`fix(bugfix-1281): check startup job release error and add Windows JobRunner race regressions`)：
  - `packaging/windows-host/WindowsJobRunner.cs`：响应 PR #1092 独立 review，在 `AssignProcessToJobObject(hJob, hChildProcess)` 之后显式校验 `SetInformationJobObject(hStartupJob, ...)` 解除 `KILL_ON_JOB_CLOSE` 的返回值；失败时先 `TerminateAndDrainJob(hJob, 1, JOB_DRAIN_TIMEOUT_MS)` 并抛出带 Win32 错误码的 `Win32Exception`，确保 stderr 诊断在 `finally` 关闭句柄前落盘。
  - `tests/integration/windows-job-runner.test.mjs`：新增两条 Windows 原生持续回归用例（自动针对 CI 新编译的 `packages/cli-runtime/lib/WindowsJobRunner.exe` 运行）：15 次交错 `0–50ms` 启动/关停竞态回归（断言 `CliProcess.close()` 无超时且无残留子 PID），以及外层嵌套 `KILL_ON_JOB_CLOSE` Job 拓扑回归（模拟 `GatewayHost.exe`，同时验证正常退出码 `0` 保留有意拉起的脱离孙进程与强杀外层 Job 回收整棵进程树并关闭 stdio 管道）。

## 验证

在 Windows x64（worktree `c:\Repos\nano-multiagent\.worktrees\bugfix-1281-windows-compat-and-tests`，Node `v24.22.1`，pnpm `11.7.0`，Python `3.12.10`）执行并全部通过：

1. **构建、类型、契约与静态门禁**：
   - `pnpm build`、`pnpm typecheck`、`pnpm check:client-contracts`、`pnpm check:ios-runtime`、`pnpm inventory:contracts`（267/267 IM 操作、0 边界错误）全部通过。
   - `./tests/integration/windows/build-helpers.ps1` 编译 `GatewayHost.exe`、`DesktopGatewayHost.exe`、`WindowsJobRunner.exe` 通过。
   - `python scripts/docs_check.py`（260 Markdown、77 路由）、`python scripts/change_unit_ids.py check`（928 unit）、`python scripts/check_source_size.py`（0 阻断）、`git diff --check` 全部通过。
2. **P0-2 `WindowsJobRunner.exe` 并发关停压测与原生回归**：
   - 修前：连续 5 次 `new CliProcess(process.execPath, ['-e', 'process.exit(0)'], tmpdir(), { closeTimeoutMs: 2500 }).close()` 4/5 超时并泄漏 4 个挂起 `node.exe`。
   - 修后：连续 15 次压测 `STRESS_RESULT: 15 runs, fails=0`，`packages/cli-runtime/tests/windows-ipc-spawn-and-vault.test.ts` 12/12 通过；基于新版 `WindowsJobRunner.exe` 运行 `node --test tests/integration/windows-job-runner.test.mjs` **5/5 通过（7.6s）**（含 Sweep 1/2/3、Clean Exit 0、15 次启动/关停竞态、嵌套外层 Job 拓扑）。
3. **Rust Desktop**：
   - `cargo test --locked --manifest-path apps/desktop/Cargo.toml stop_receipts` 编译 0 lib warning，2/2 通过（含新增 Windows 大小写/分隔符/verbatim 规范化单测）。
4. **Vitest 定向回归**：
   - 10 份套件（`personal-agent-management`、`windows-security-guards-and-paths`、`external`、`global-work-recovery`、`inbox`、`logical-clock`、`windows-ipc-spawn-and-vault`、`cli-dreaming-schedule-and-retry`、`computer-desktop`、`evaluation-worker-wire`）：**126 passed, 0 failed**。
   - `apps/node/tests/device-pairing.test.ts -t "forwards --pairing-code"`：**1 passed**。
5. **Python 定向回归（强制 `PYTHONUTF8=0` / 默认中文 GBK 编码，且不设置 `NO_PROXY`）**：
   - `pytest` 运行 `test_ios_palette_contract.py`、`test_ci_change_scope_contract.py`、`test_client_contract_parity.py::test_generated_client_contracts_are_fresh_and_complete`、`test_desktop_packaging.py::test_build_graph_closes_multi_version_hoists_and_dsh_web_zod_edge` 及 9 个 POSIX 守卫测试：**140 passed, 9 skipped, 0 failed, 0 errors**。
   - `node tests/integration/critical-im-client.mjs`（有 Windows 系统代理、未设 `NO_PROXY`）：通过（exit 0）。
