# feat-1198: Windows 外部 CLI Worker Job Object 进程树回收

## 1. 背景与原始需求

- **来源**：Windows 全面缺陷审计与外部缺陷汇总 `W-20`（`DEC-02`），用户已明确拍板采用 **档位 1（独立极简 Job Object Wrapper `.exe`）**。
- **用户原话决策**：
  - 「档位一吧」（对应方案：随 Windows 发布包附带独立极简 Job Object Wrapper `.exe`，以 `CREATE_SUSPENDED` 启动目标子进程 → 挂入 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` Job Object → `ResumeThread` → 透传 stdio 与退出码，关闭或 Node 崩溃时由 OS 内核彻底清空整棵进程树）。
- **现有问题**：
  - 在 macOS/Linux 上，`packages/cli-runtime/src/drivers/cli-process.ts` 以独立进程组（`detached: true`）拉起外部 CLI Worker（Codex / Claude Code / Antigravity / 自定义 ACP），退出或取消时按 `-pid` 终止整组进程，即使直属父 CLI 已先退出，其拉起的孙进程仍会被彻底回收。
  - 在 Windows 上，缺少 POSIX 进程组语义，当前仅在 `!this.exited` 时调用 `taskkill.exe /pid <pid> /t /f`。一旦外部 CLI 主进程崩溃、异常先退或宿主机 Node 进程意外退出，其拉起的后台子进程（MCP Server、dev server、构建/搜索工具等）将脱离父进程树变为孤儿进程，`taskkill /t` 无法定位或回收。

## 2. 目标与范围

### 目标（In Scope）
1. 在 `packaging/windows-host/WindowsJobRunner.cs` 提供零第三方依赖的极简 Windows Job Object 包装器（使用 Windows 内置 `.NET Framework 4.x csc.exe` 编译为 `WindowsJobRunner.exe`）。
2. 在 `packages/cli-runtime` 中封装 `WindowsJobRunner.exe` 解析与启动契约，使 Windows 上经 `CliProcess` 启动的外部 CLI Worker 默认在 `CREATE_SUSPENDED` 阶段即被挂入独立 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK` Job Object（对齐 Orca / Codex：普通子进程与 MCP 留在 Job 内，显式以 `CREATE_BREAKAWAY_FROM_JOB` 启动的独立桌面应用/安装器可正常脱离）。
3. 区分正常退出与异常/强制终止路径（对齐 Orca `release()` 与 macOS/Linux 语义）：
   - 外部 CLI **正常退出（`exitCode == 0`）** → `WindowsJobRunner.exe` 清除 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` 后安全释放 Job，不误杀用户让 CLI 打开的应用或后台预览服务；
   - 外部 CLI **异常退出（`exitCode != 0`）** → `WindowsJobRunner.exe` 立即调用 `TerminateJobObject` 清空所有存活孤儿孙进程，并以主进程真实退出码退出；
   - `CliProcess.close()` / 超时 / 取消终止 → 终止 `WindowsJobRunner.exe`（及 `taskkill /t /f`），内核通过 `KILL_ON_JOB_CLOSE` 立即清空整棵进程树；
   - 宿主 Node 进程崩溃/被强杀 → `WindowsJobRunner.exe` 监听父进程句柄信号并立即调用 `TerminateJobObject` 清空整棵进程树后自退。
4. 将 `WindowsJobRunner.exe` 纳入 Windows CI、独立 Windows 安装包（`build-windows-installer.ps1` / `build-windows-archives.py`）和 Windows 桌面端安装包（`build-desktop-windows.ps1` / `build-desktop-archives.py`）编译与归档流水线。

### 非目标（Out of Scope）
- 不修改 macOS / Linux 的 POSIX 进程组回收逻辑。
- 不引入原生 C++ N-API `.node` 模块或 `koffi` 依赖到 `packages/cli-runtime`。
- 不改变 `GatewayHost.exe` / `DesktopGatewayHost.exe` 的本地控制面协议。

## 3. 验收标准（Requirements & Scenarios）

### Requirement 1：外部 CLI 子进程零竞态纳入 Windows Job Object
- **Scenario 1.1（正常启动与 stdio 透传）**：
  - WHEN 在 Windows 上存在已编译的 `packages/cli-runtime/lib/WindowsJobRunner.exe` 且 `CliProcess` 启动外部 CLI（原生 `.exe`、解包后的 `node.exe` 或 `cmd.exe` 批处理回退）
  - THEN `CliProcess` 通过 `WindowsJobRunner.exe` 启动目标进程，后者以 `CREATE_SUSPENDED` 创建并在 `ResumeThread` 之前调用 `AssignProcessToJobObject` 挂入 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK` Job Object；标准输入/输出/错误句柄直通继承，目标进程环境变量中不包含 `NANO_JOB_RUNNER_SPEC` 内部传递变量。

### Requirement 2：主进程退出、主动关闭与宿主崩溃三类场景彻底清扫孤儿孙进程
- **Scenario 2.1（主 CLI 异常退出清扫孤儿孙；正常退出 0 安全释放不误杀）**：
  - WHEN 被包裹的外部 CLI 启动了一个后台孙进程随后主 CLI 以非零退出码异常退出
  - THEN `WindowsJobRunner.exe` 捕获主 CLI 退出码后立即调用 `TerminateJobObject` 终止所有存活孙进程，并以主 CLI 的真实退出码退出，不留下任何孤儿孙进程或挂起 stdio 管道；
  - WHEN 主 CLI 以退出码 `0` 正常完成退出
  - THEN `WindowsJobRunner.exe` 清除 `KILL_ON_JOB_CLOSE` 后释放 Job 并返回 `0`，不误杀用户主动让 CLI 打开的应用或服务（与 Orca `release()` 及 macOS/Linux 语义一致）。
- **Scenario 2.2（`CliProcess.close()` 主动关闭或超时）**：
  - WHEN `CliProcess.close()` 在外部 CLI 仍在运行（或刚退出瞬间）触发终止
  - THEN `WindowsJobRunner.exe` 被终止并触发 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`，整个 Job 内所有子孙进程被 OS 内核清空。
- **Scenario 2.3（宿主 Node 进程异常终止）**：
  - WHEN 持有 `CliProcess` 的父 Node 进程被强制结束
  - THEN `WindowsJobRunner.exe` 监听到父进程句柄退出信号并立即 `TerminateJobObject` 清扫整棵子孙进程树后退出。

### Requirement 3：本地开发无编译产物时的受控降级与发包完整性
- **Scenario 3.1（开发环境降级）**：
  - WHEN 在未编译 `WindowsJobRunner.exe` 的开发态运行（或显式设置 `NANO_DISABLE_WINDOWS_JOB_RUNNER=1`）
  - THEN `CliProcess` 保持现有直接启动 + `taskkill /t /f` 回退路径，不阻断本地源码开发。
- **Scenario 3.2（Windows 发布归档强制包含）**：
  - WHEN 执行 `scripts/build-windows-archives.py` 或 `scripts/build-desktop-archives.py --platform desktop-win32-x64`
  - THEN 归档必须包含 `packages/cli-runtime/lib/WindowsJobRunner.exe`，缺失时直接报错阻断发布。
