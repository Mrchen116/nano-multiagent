# feat-1198: Windows 外部 CLI Worker Job Object 进程树回收 — 技术方案

> 对齐: [spec.md](spec.md)

## Changelog

## 1. 现状分析与约束

- **当前实现**：[packages/cli-runtime/src/drivers/cli-process.ts](../../../packages/cli-runtime/src/drivers/cli-process.ts) 通过 `buildWindowsSafeSpawnSpec()` 构造目标命令并直接 `spawn()`（其中 `CliProcess` 构造函数 L116 当前为 `windowsVerbatimArguments: batch || spec.windowsVerbatimArguments`）；关闭时在 `!this.exited` 分支调用 `terminateRuntimeTree(pid)`（Windows 上为 `taskkill.exe /pid <pid> /t /f`），超时硬预算为 `5_500ms`（L276）。
- **既有 Win32 复用基线**：[packaging/windows-host/GatewayHost.cs](../../../packaging/windows-host/GatewayHost.cs) 已验证 `.NET Framework 4.x csc.exe`（C# 5.0）下 x64 `JOBOBJECT_BASIC_LIMIT_INFORMATION`（64B）、`JOBOBJECT_EXTENDED_LIMIT_INFORMATION`（144B）、`JOBOBJECT_BASIC_ACCOUNTING_INFORMATION` 轮询 `ActiveProcesses == 0`、`OpenProcess(0x101000, false, pid)` + `GetProcessTimes` 防 PID 复用、以及 `CreateProcessW` 使用 `StringBuilder` 传 `lpCommandLine`。同时 `tests/unit/test_windows_packaging_pipeline.py` 会扫描 `packaging/**/*.cs` 禁止单字符 `.Split('...')` 重载。
- **架构红线**：
  - `packages/cli-runtime` 严禁依赖 `@deepseek-ai/*`、PA、Channels、IM 或 `apps/node`。
  - Windows C# 辅助程序统一使用 Windows 内置 `.NET Framework 4.x` `csc.exe`（C# 5.0 语法兼容，零外部 NuGet 依赖，`/platform:x64 /optimize+ /codepage:65001`）。
  - 不更改 `GatewayHost.exe` / `DesktopGatewayHost.exe` 契约，不触碰 `packages/product-contracts` 或前端/iOS 界面。
  - **显式范围边界**：`spawnWindowsSafe()`（供 `worker-models.ts` / `auth-probe.ts` / `event-plugin-host.ts` / `host-credential-vault.ts` / `social-tools.ts` 使用的短生命周期辅助命令）本次有意保持直启，不经 `WindowsJobRunner.exe` 包装；仅长生命周期/外部 CLI 进程树宿主 `CliProcess` 接入 `WindowsJobRunner.exe`。
- **Spec Delta 判断**：`no spec delta`（`docs/specs/gateway/global-agent.md` 已规定热 Worker 淘汰/超时经进程树清理彻底回收全部子进程；本改动属于 Windows 内部进程树回收可靠性加固，不改变对外产品 API、工具协议、模型可见上下文或用户可见界面，无需关键旅程录屏）。

## 2. 总体架构与关键设计

```mermaid
flowchart LR
  Node["CliProcess (Node.js)"] -->|"spawn(WindowsJobRunner.exe --spec-env <key>)"| Runner["WindowsJobRunner.exe\n(.NET 4.x, /target:exe)"]
  Runner -->|"0. OpenProcess(hParent, 0x101000) + GetProcessTimes check\n1. CreateJobObjectW (non-inheritable, KILL_ON_JOB_CLOSE | BREAKAWAY_OK)\n2. CreateProcessW (CREATE_SUSPENDED, bInheritHandles=true)\n3. AssignProcessToJobObject\n4. ResumeThread"| Child["CLI Worker\n(codex / claude / node / cmd)"]
  Child -->|"inherits Job Object automatically"| Grand["Grandchildren\n(MCP / dev servers / tools)"]
  Runner -->|"WaitForMultipleObjects([hChild, hParent])"| Watch{"Exit trigger"}
  Watch -->|"hChild exited"| Sweep1["GetExitCodeProcess\nexit==0 -> ReleaseJob() (clear KILL_ON_JOB_CLOSE)\nexit!=0 -> TerminateJobObject + drain (<=3s)\nexit(unchecked((int)code))"]
  Watch -->|"hParent died"| Sweep2["TerminateJobObject\npoll ActiveProcesses==0 (<=3s)\nexit(1)"]
  Node -->|"CliProcess.close() kills Runner"| Sweep3["OS kernel closes hJob\nKILL_ON_JOB_CLOSE sweeps Job\n+ wait closed.promise"]
```

### 关键设计决策

1. **产物定位在 `packages/cli-runtime/lib/WindowsJobRunner.exe`**
   - 源码：`packaging/windows-host/WindowsJobRunner.cs`（纯 C# 5.0 + P/Invoke `kernel32.dll` + `System.Web.Extensions.dll` `JavaScriptSerializer` 解析 JSON，不使用任何 C# 6+ 语法或单字符 `.Split('...')` 重载）。
   - 编译参数：**独立使用 `/target:exe`**（切勿复用含 `/target:winexe` 的 `$refs`），引用 `/nologo /platform:x64 /optimize+ /codepage:65001 /r:System.Web.Extensions.dll`。
   - 编译输出：CI 与构建脚本先确保 `packages\cli-runtime\lib` 目录存在，输出到 `packages/cli-runtime/lib/WindowsJobRunner.exe` 并同步复制到 `dist/windows-build/WindowsJobRunner.exe` 与 `dist/desktop-windows-build/WindowsJobRunner.exe`；`tests/integration/windows/build-helpers.ps1` 同步复制到 `packages/cli-runtime/src/WindowsJobRunner.exe` 供 Vitest 源码态使用（并在 `.gitignore` 忽略 `packages/cli-runtime/src/WindowsJobRunner.exe` 防本地脏工作树）。
   - 定位解析：在 `packages/cli-runtime/src/drivers/windows-job-runner.ts` 中通过 `fileURLToPath(new URL('../WindowsJobRunner.exe', import.meta.url))` 查找（并支持 `NANO_WINDOWS_JOB_RUNNER_PATH` 测试覆盖和 `NANO_DISABLE_WINDOWS_JOB_RUNNER=1` 禁用开关），绝不反向引用 `apps/node`。

2. **通过唯一命令行参数 `--spec-env <key>` 与一次性环境变量传递参数，零二次转义失真**
   - Node 侧 `windows-job-runner.ts` 首先校验 `spec.command` 与 `spec.args` 不含 NUL 字符（`\0`，含 `\0` 直接抛 `Invalid Windows worker argument`），再按 `spec.windowsVerbatimArguments` 拼装精确 Win32 `commandLine`：
     - `windowsVerbatimArguments === true`（`cmd.exe` 回退）：`${quoteWin32Argument(command)} ${args.join(' ')}`
     - `windowsVerbatimArguments === false`（原生 `.exe` 或解包后的 `node.exe`）：`[command, ...args].map(quoteWin32Argument).join(' ')`
   - 选取唯一空闲环境变量名（默认 `NANO_JOB_RUNNER_SPEC`，按**大小写无关** `name.toUpperCase()` 集合判重，碰撞则追加 `_`），写入 JSON `{ "application": string | null, "commandLine": string, "parentPid": number }`，并固定以 `['--spec-env', key]` 启动 `WindowsJobRunner.exe`（`windowsVerbatimArguments: false`）。
   - `WindowsJobRunner.exe` 解析 `--spec-env <key>` 读取 JSON 后立即调用 `Environment.SetEnvironmentVariable(key, null)` 清除该变量，再以 `lpEnvironment = IntPtr.Zero` 调用 `CreateProcessW`，确保子进程继承完整、零污染的环境变量块与工作目录。
   - **`lpApplicationName` 与 `StringBuilder` 约束**：仅当 `application` 非空且 `Path.IsPathRooted(application) && File.Exists(application)` 时传给 `lpApplicationName`（避免无扩展名绝对路径如 `C:\Tools\node` 触发 `ERROR_FILE_NOT_FOUND`），否则传 `null` 由 `CreateProcessW` 解析已加引号的 `lpCommandLine[0]`；P/Invoke 必须以可变 `StringBuilder` 传递 `lpCommandLine`。

3. **零拷贝 stdio 继承、防父 PID 复用与三路有界回收**
   - **严禁向 `stdout` 写入任何字节**：`CliProcess` 将 `stdout` 解析为 NDJSON 协议流，wrapper 自身任何致命错误只写 UTF-8 `stderr`，绝不污染 `stdout`。
   - **启动前父进程身份核验（防 PID 复用）**：在 `CreateProcessW` **之前**以 `0x101000`（`SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION`、`bInheritHandle = false`）打开 `hParent`，校验：
     1. `OpenProcess` 成功且 `WaitForSingleObject(hParent, 0) == WAIT_TIMEOUT (258)`；
     2. `GetProcessTimes(hParent).creationTime <= GetProcessTimes(GetCurrentProcess()).creationTime`（确保 `parentPid` 未在 CLR 启动窗口被 Windows 复用给新进程）。
     任一校验失败立即 fail-closed 退出 `1`，不创建子进程。
   - **不可继承 Job Object + 零竞态挂载**：
     - `CreateJobObjectW(IntPtr.Zero, null)`（默认安全属性，`bInheritHandle = false`，确保子进程绝不继承 Job 句柄）；
     - 设置 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK`（`0x2000 | 0x0800`，对齐 Orca / Codex：普通子工具与 MCP 留在 Job 内，显式传 `CREATE_BREAKAWAY_FROM_JOB` 的桌面程序/安装器允许脱离）；
     - 读取自身 `STD_INPUT_HANDLE` / `STD_OUTPUT_HANDLE` / `STD_ERROR_HANDLE` 写入 `STARTUPINFO`（`STARTF_USESTDHANDLES`），以 `bInheritHandles = true`、`dwCreationFlags = CREATE_SUSPENDED | CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT` 调用 `CreateProcessW`；
     - 在 `ResumeThread(pi.hThread)` 之前调用 `AssignProcessToJobObject(hJob, pi.hProcess)`；失败则立即 `TerminateProcess(pi.hProcess, 1)` 并返回非零错误码（fail-closed）。
   - **三路回收与有界 drain**：
     - 辅助方法 `TerminateAndDrainJob(hJob, exitCode, maxWaitMs = 3000)`：调用 `TerminateJobObject(hJob, exitCode)`，随后循环调用 `QueryInformationJobObject(hJob, 1 /* JobObjectBasicAccountingInformation */, out accounting)` 直到 `accounting.ActiveProcesses == 0` 或达到 `3000ms` 上限（匹配 `CliProcess.close()` 的 `5_500ms` 预算）。
     - **Sweep 1（主 CLI 先退出）**：`WaitForMultipleObjects([pi.hProcess, hParent], false, INFINITE)` 返回 `0` → `GetExitCodeProcess(pi.hProcess, out exitCode)` → 若 `exitCode == 0` 则调用 `ReleaseJob(hJob)`（清除 `KILL_ON_JOB_CLOSE` 对齐 Orca `release()` 与 macOS/Linux，不误杀用户主动打开的应用/服务）并返回 `0`；若 `exitCode != 0` 则 `TerminateAndDrainJob(hJob, exitCode, 3000)` 并原样透传 32 位退出码。
     - **Sweep 2（宿主 Node 崩溃）**：返回 `1`（`hParent` 信号）→ `TerminateAndDrainJob(hJob, 1, 3000)` → 关闭句柄 → 返回 `1`。
     - **Sweep 3（`CliProcess.close()` 主动关闭）**：Node 终止 `WindowsJobRunner.exe`（触发 OS 内核关闭 `hJob` 并通过 `KILL_ON_JOB_CLOSE` 异步清扫整棵 Job 内所有子孙进程），并等待 `this.closed.promise`（确认管道关闭与 wrapper 退出）；不夸大为绝对同步，与 Win32 内核语义一致。

4. **`CliProcess` 接线与现有单测兼容**
   - 新增 `packages/cli-runtime/src/drivers/windows-job-runner.ts`：导出 `quoteWin32Argument`、`formatWindowsCommandLine`、`resolveWindowsJobRunnerPath`、`wrapWithWindowsJobRunner`。
   - 修改 `packages/cli-runtime/src/drivers/cli-process.ts`：
     - `CliProcess` 构造函数在 `buildWindowsSafeSpawnSpec()` 之后调用 `wrapWithWindowsJobRunner(spec, { platform: process.platform, parentPid: process.pid })`；
     - **移除 `batch ||` 覆盖**，严格传 `windowsVerbatimArguments: wrapped.windowsVerbatimArguments`（防止包装 `.cmd`/`.bat` 或原生 `.exe` 时向 `WindowsJobRunner.exe` 误传 `windowsVerbatimArguments: true`）。
   - 同步更新 `packages/cli-runtime/tests/windows-ipc-spawn-and-vault.test.ts`：在验证 `windowsHide: true` 的 `CliProcess` 用例中通过 `NANO_DISABLE_WINDOWS_JOB_RUNNER=1` 或兼容断言，避免 Windows CI 在 `src/` 存在 `WindowsJobRunner.exe` 时产生假失败。

5. **打包、布局校验与 Windows PR CI 闭环**
   - **两套归档脚本强校验**：
     - `scripts/build-desktop-archives.py`（`attach_platform_runtime_and_host`）：新增对 `root / "dist/desktop-windows-build/WindowsJobRunner.exe"` 的 `is_file()` 强校验并显式写入 `app["packages/cli-runtime/lib/WindowsJobRunner.exe"]`。
     - `scripts/build-windows-archives.py`：抽取 `attach_windows_helpers(app, build_dir)` 显式校验 `GatewayHost.exe` 与 `WindowsJobRunner.exe` 存在并写入 `app["packages/cli-runtime/lib/WindowsJobRunner.exe"]`（防止混入陈旧 `lib/` 文件）。
     - `packaging/windows/layout.mjs` & `packaging/desktop/layout.mjs`：在 `verify` 中增加 `process.platform === 'win32'` 下对 `packages/cli-runtime/lib/WindowsJobRunner.exe` 的存在性校验，使两套 `smoke.ps1` 自动验真解包产物。
   - **构建与 CI 顺序闭环**：
     - `.github/workflows/ci.yml`（`desktop-contracts`，`windows-2025`）：在 `Build the Windows process identity helpers` 中独立以 `/target:exe` 编译 `WindowsJobRunner.cs` 到 `packages\cli-runtime\lib\WindowsJobRunner.exe`（并复制到 `dist/windows-build/` 与 `dist/desktop-windows-build/`）；紧随其后新增**不受 `package_node != 'true'` 跳过**的实机测试步骤 `node --test tests/integration/windows-job-runner.test.mjs`（真机验证 Sweep 1 主退扫孤儿孙、Sweep 2 宿主强杀扫孤儿孙、Sweep 3 主动 kill wrapper 扫孤儿孙、32 位退出码透传与 `NANO_JOB_RUNNER_SPEC` 环境变量清除）；将 `Exercise desktop-discovered CLI workers` 移至编译步骤之后以便其在 `WindowsJobRunner.exe` 就绪状态下运行。
     - `scripts/build-windows-installer.ps1`、`scripts/build-desktop-windows.ps1`、`tests/integration/windows/build-helpers.ps1`：均以 `/target:exe` 编译 `WindowsJobRunner.exe` 并运行 `tests/integration/windows-job-runner.test.mjs`；调整 `.github/workflows/windows-candidate.yml` 使 `windows-worker-launch.test.mjs` 在编译完成后执行。
     - `tests/unit/test_desktop_packaging.py`：同步更新 `attach_platform_runtime_and_host` 单测并新增 `build-windows-archives.py` 缺失 `WindowsJobRunner.exe` 阻断单测。

## 五端对齐矩阵

| 平台 | 处置方式 | 变更内容与验证投影 |
|---|---|---|
| `Web` | `platform-exempt` | 纯 Windows 进程树宿主回收能力，无 Web 前端改动 |
| `Desktop (macOS)` | `platform-exempt` | macOS 继续使用既有 POSIX 进程组回收，不打包 `.exe` |
| `Desktop (Windows)` | `native-sync` | 随 `build-desktop-windows.ps1`、`build-desktop-archives.py` 与 `packaging/desktop/layout.mjs` 编译、归档并校验 `packages/cli-runtime/lib/WindowsJobRunner.exe`，在 Windows 桌面端托管节点中自动启用 Job Object 回收 |
| `iOS` | `platform-exempt` | iOS 客户端不运行本机外部 CLI Worker |
| `Node (macOS / Windows / Linux)` | `shared` | 通过 `@nano/cli-runtime` 共享 `WindowsJobRunner.exe` 封装与 `CliProcess` 接线，并随独立 Windows 安装包（`build-windows-installer.ps1`、`build-windows-archives.py`、`packaging/windows/layout.mjs`）编译交付；Unix 节点保持 POSIX 进程组不变 |

## 3. Milestones

| ID | 依赖 | 并行组 | 文件范围 | 退出标准 |
|---|---|---|---|---|
| `M1` | — | A | `packaging/windows-host/WindowsJobRunner.cs`、`packages/cli-runtime/src/drivers/windows-job-runner.ts`、`packages/cli-runtime/src/drivers/cli-process.ts`、`packages/cli-runtime/src/index.ts`、`packages/cli-runtime/tests/windows-job-runner.test.ts`、`packages/cli-runtime/tests/windows-ipc-spawn-and-vault.test.ts`、`tests/integration/windows-job-runner.test.mjs`、`tests/integration/windows/build-helpers.ps1`、`packaging/windows/layout.mjs`、`packaging/desktop/layout.mjs`、`scripts/build-windows-archives.py`、`scripts/build-desktop-archives.py`、`scripts/build-desktop-windows.ps1`、`scripts/build-windows-installer.ps1`、`.github/workflows/ci.yml`、`.github/workflows/windows-candidate.yml`、`tests/unit/test_desktop_packaging.py`、`.gitignore` | `[worker]` C# 5.0 规范与 `test_windows_packaging_pipeline.py` 通过、TS 编译与 Vitest 单测通过、`test_desktop_packaging.py` 覆盖双归档缺失阻断通过、实机 Windows 孤儿孙进程三路回收集成测试（`tests/integration/windows-job-runner.test.mjs`）已接入 PR CI（`windows-2025`）与候选包流水线；`[reviewer]` 代码、Win32 契约与双端 Windows 安装包交付链路审查 `Approved` |

## 4. 本次审查安排

| 审查编组 | 必须回答的问题 | 能力与阶段 | 证据方法 |
|---|---|---|---|
| 编组 1：代码架构、Win32 安全与 Windows 双包交付审查 | 1. `WindowsJobRunner.cs` 是否严格符合 C# 5.0 / `.NET 4.x` 语法、x64 结构体对齐、启动前父进程身份防复用、不可继承 Job 句柄、零竞态 `CREATE_SUSPENDED` → `AssignProcessToJobObject` → `ResumeThread`、stdout 零污染、`ActiveProcesses == 0` 有界 drain 与 32 位退出码透传；<br>2. `windows-job-runner.ts` 的引号/尾反斜杠转义、`\0` 拒绝、大小写无关 `--spec-env` 查重、`CliProcess` 移除 `batch ||` 覆盖及回退逻辑是否正确；<br>3. 两套 Windows 真实安装包归档（`build-windows-archives.py` + `build-desktop-archives.py`）、`layout.mjs` 落盘校验、CI 编译顺序与实机孤儿孙进程集成测试（`desktop-contracts (windows-2025)` + `windows-candidate (windows-2022)` + `desktop-candidate`）是否闭合。 | `change-code-review` + `product-journey-review`（交付载体与 Windows 实机 CI 验证，Gate 4） | 本地核查完整 git diff、TS/Vitest 单测、`test_desktop_packaging.py`、`test_windows_packaging_pipeline.py` 与合约门禁；由于本机为 macOS，真实 Windows `csc.exe` 编译、解包后 `layout.mjs` 落盘核验及 `tests/integration/windows-job-runner.test.mjs` 三路真机孤儿孙进程回收以 GitHub Actions `windows-2025` / `windows-2022` 实际运行结果为最终交付实证（PR 创建后核实 CI 通过或记录环境边界）。 |
