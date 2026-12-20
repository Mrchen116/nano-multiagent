# bugfix-1034-cli-runtime-windows-ipc-spawn-and-vault: 修复 Windows 下 CLI 运行时命名管道桥接、隐藏控制台、受控凭据命令解析、进程树回收与 Codex 签名参数转义

## Relations

- Related: `feat-778-local-worker-runtimes`, `bugfix-813-windows-worker-launch`, `feat-892-agent-credential-handoff-and-dynamic-mcp`, `feat-932-cli-main-agent-runtimes`, `feat-948-cli-main-parity`, `bugfix-953-agent-creation-consistency`

## 原始报告

Windows 端到端代码审计（`CLI-1`、`CLI-3a`、`CLI-4`、`CLI-5`、`CLI-6`）发现 `@nano/cli-runtime` 在 Windows 节点上存在 5 类系统性问题：

1. **`CLI-1`**：`workerReportBridge()` 在 Windows 上仍监听临时目录文件套接字 `join(dir, 'report.sock')`，而非 Windows Named Pipe（`\\.\pipe\nano-worker-<uuid>`），导致所有委派外部 CLI Worker 启动即报 `listen EACCES: permission denied ... report.sock`。
2. **`CLI-3a`**：`CliProcess`、`spawnWindowsSafe` 与 `browser-connection.ts` 调用 PowerShell 检查日常 Chrome 版本时未显式设置 `windowsHide: true`，在无控制台宿主（`DesktopGatewayHost.exe` `CREATE_NO_WINDOW`）下每次对话、探测或配对都会弹出闪烁的终端窗口。
3. **`CLI-4`**：`HostCredentialVault.runControlledCli` 在 Windows 上未先通过 `resolveWorkerExecutable` 解析裸命令对应的 `.cmd`/`.bat` 垫片就直接传入 `spawnWindowsSafe`，导致 `az`、`gcloud`、`npx`、`pnpm`、`lark-cli` 等批处理命令报 `ENOENT`；同时 `HostCredentialVault` 与 `HostDynamicMcpProxy` 直接拷贝 `process.env` 普通对象并大小写敏感赋值，在 Windows 上产生重复的 `Path` / `PATH` 等环境变量键。
4. **`CLI-5`**：`process-tree.ts` 与 `cli-process.ts` 读取 `SystemRoot` 时区分大小写且缺少 `'C:\\Windows'` 兜底；当子进程在超时/取消瞬间已自行退出时，`taskkill.exe /pid <pid> /t /f` 返回退出码 128（进程不存在）导致 `terminateRuntimeTree` 与 `CliProcess.close()` 抛出未处理异常，而非像 POSIX `ESRCH` 一样幂等成功。
5. **`CLI-6`**：`cliSignature()` 为 Codex 生成公开签名时，传入未加 TOML 引号转义的 `-c model_instructions_file=${instructions}`，Windows 路径中的 `:` 与 `\` 破坏 Codex TOML 解析；且 `codexHome()` 在 Windows 上对 `auth.json` 硬链接 `link()` 仅捕获 `ENOENT`，当用户目录与 `%TEMP%` 跨盘符（如 `D:` 与 `C:`）时因 `EXDEV` 失败，导致签名静默降级为 `{ error: 'unavailable' }`。

Platform-Parity-Exempt: Backend-only @nano/cli-runtime Windows Named Pipe IPC, hidden subprocess spawning, credential vault/MCP env merging, process-tree teardown race handling, and Codex signature CLI path quoting; no client protocol, contract, or UI surface changes.

## 现象 / 复现

- **委派 Worker 启动失败（`CLI-1`）**：在 Windows 节点上由主 Agent 调用 `delegate_worker` 启动任意外部 CLI Worker（`codex` / `claude` / `antigravity` / `acp:*`），`workerReportBridge()` 调用 `net.Server.listen('C:\\...\\nano-w-xxx\\report.sock')` 立即以 `EACCES` 失败。
- **控制台黑框闪烁（`CLI-3a`）**：Windows 桌面客户端后台节点每次启动外部 CLI 子进程或通过 `powershell.exe` 检查日常 Chrome 版本时，桌面上闪现子进程控制台窗口。
- **受控凭据 CLI `.cmd` 报 `ENOENT` 及环境变量重键（`CLI-4`）**：在外部 CLI 主引擎下执行绑定了 `external_credential`（`kind: 'cli'`）的 `.cmd`/`.bat` 工具（如 `lark-cli`、`npx`）直接报 `spawn <cmd> ENOENT`；当凭据或动态 stdio MCP 覆盖 `PATH` 时，子进程环境同时出现 `Path` 与 `PATH`。
- **并发退出导致关闭抛错（`CLI-5`）**：在 Windows 上取消或关闭刚退出的 CLI 子进程时，`taskkill.exe` 因目标 PID 已消失报错，导致 `terminateRuntimeTree` / `CliProcess.close()` reject；若环境变量键名为 `SYSTEMROOT` 或 `systemroot`，`process.env.SystemRoot` 取值为 `undefined`。
- **Windows 下 Codex 自动签名恒失败（`CLI-6`）**：主引擎设为 `codex` 时，`node.agent.signature.request` 因 `-c model_instructions_file=C:\...` TOML 解析失败（以及跨盘符 `link()` 抛 `EXDEV`）始终返回不可用。

## 根因

1. **`CLI-1`（源自 `feat-778-local-worker-runtimes`，扩展于 `feat-880` / `feat-907`）**：
   - **原始设计意图与不变量**：`workerReportBridge` 通过本地私有流套接字向 Worker 子进程暴露 `nano-parent` / `nano-computer` / `nano-tools` / `nano-thread` 四个零外部依赖 stdio MCP 桥（文件必须保持**零运行时相对路径 import**，因为会被裸 `node` 直接作为 MCP 子进程执行）。
   - **缺陷原因**：后续 `HostMcpGateway`（`feat-932`）已按 `process.platform === 'win32'` 分支使用 `\\.\pipe\nano-host-<uuid>`，但早期的 `workerReportBridge` 未同步支持 Windows Named Pipe。
2. **`CLI-3a`（源自 `feat-778` / `feat-882`）**：
   - **原始设计意图与不变量**：后台受管子进程必须无界面静默运行且禁用 `shell: true`。
   - **缺陷原因**：Node.js `child_process.spawn` / `execFile` 默认 `windowsHide: false`，`CliProcess`、`spawnWindowsSafe` 与 `browser-connection.ts` 的 PowerShell 探测遗漏了 `windowsHide: true`。
3. **`CLI-4`（源自 `feat-948-cli-main-parity` / `feat-892`）**：
   - **原始设计意图与不变量**：`HostCredentialVault.runControlledCli` 必须先对原始 `input.command` 与 `input.args` 执行 `assertCliInvocationMatchesBinding` 校验授权边界，绝不使用 `shell: true`，并对输出做 64 KiB 截断与密钥精确脱敏；`HostDynamicMcpProxy` 通过 `@modelcontextprotocol/client` 启动受管 stdio MCP。
   - **缺陷原因**：`buildWindowsSafeSpawnSpec` 仅在可执行文件名已带 `.cmd`/`.bat` 后缀时才包装 `cmd.exe /d /v:off /s /c`。`runControlledCli` 跳过了 `resolveWorkerExecutable` 裸命令后缀解析；且两处均使用 `{ ...process.env }` 普通对象直接按下标写环境变量，破坏了 Windows 大小写不敏感的环境变量语义。
4. **`CLI-5`（源自 `feat-778` / `bugfix-813-windows-worker-launch`）**：
   - **原始设计意图与不变量**：`terminateRuntimeTree` 必须连同孙进程树一并强杀清理，且像 POSIX 信号遇到 `ESRCH` 一样对“进程已退出”保持幂等。
   - **缺陷原因**：Windows 分支直接读取 `process.env.SystemRoot!` / `env.SystemRoot`（未做大小写无关查找与 `'C:\\Windows'` 兜底），且未在 `taskkill.exe` 报错时检查目标 `pid` 是否已退出（`ESRCH` / `child.exitCode !== null`）。
5. **`CLI-6`（源自 `bugfix-953-agent-creation-consistency`）**：
   - **原始设计意图与不变量**：`cliSignature` 在隔离临时目录中禁用工具、记忆、规则和全局 `AGENTS.md`，仅把最小登录凭据暴露给单轮无副作用模型请求，并在 `finally` 中彻底删除临时目录。
   - **缺陷原因**：`-c model_instructions_file=${instructions}` 在 POSIX 路径下偶然落入 Codex CLI 的 TOML 解析失败回退分支或不含反斜杠转义，但在 Windows 下反斜杠与盘符触发 TOML 字符串转义错误（同时还须兼顾 `.cmd` 批处理入口禁止参数含双引号 `"` 的约束：非批处理用 `JSON.stringify(instructions)`，`.cmd`/`.bat` 批处理用 TOML 字面量单引号字符串 `'...'`）；`codexHome` 的 `link(auth, target)` 未对跨卷 `EXDEV` 回退 `copyFile(auth, target)`。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| `core-review`（`@pr-reviewer-core`） | 1. 5 项 Windows 修复是否完整消除根因且未破坏既有 POSIX/安全边界（如 `report-bridge.ts` 零运行时相对 import、`assertCliInvocationMatchesBinding` 先校验原始命令、临时凭据目录 `finally` 清理、`.cmd` 批处理无 `"` 注入风险）？<br>2. 跨平台单测是否覆盖 Windows Named Pipe 端点、大小写不敏感环境变量合并、`.cmd` 解析、已退出进程 `taskkill` 容错、Codex TOML 路径转义与 `EXDEV` 回退？ | `change-code-review` | `packages/cli-runtime/tests/windows-ipc-spawn-and-vault.test.ts` 及 `@nano/cli-runtime` 全量单测、`typecheck`、架构依赖契约测试 |

**关键旅程录屏**: 不录：纯后端 `@nano/cli-runtime` 子进程/IPC/凭据底层跨平台修复，无前端或原生客户端界面变化。

## 修复

- **`packages/cli-runtime/src/drivers/report-bridge.ts`（`CLI-1`）**：新增 `resolveWorkerReportEndpoint()`，在 `win32` 平台使用命名管道 `\\.\pipe\nano-worker-<uuid>`（无需创建 `.sock` 临时目录），POSIX 维持 `mkdtemp` + `report.sock`，并保持全文件零运行时相对 import，继续支持裸 `node` 直接作为 stdio MCP 子进程启动。
- **`packages/cli-runtime/src/drivers/cli-process.ts` & `packages/cli-runtime/src/computer/browser-connection.ts`（`CLI-3a`）**：为 `spawnWindowsSafe`、`CliProcess` 构造器及 Windows 日常 Chrome 版本检测的 `powershell.exe` `execFile` 补齐 `windowsHide: true`，消除无控制台宿主下的闪烁黑框。
- **`packages/cli-runtime/src/credentials/host-credential-vault.ts` & `packages/cli-runtime/src/credentials/host-dynamic-mcp.ts`（`CLI-4`）**：
  - 新增 `buildControlledCliEnvironment()` 与 `buildDynamicMcpStdioEnv()`，通过 `mergeCliEnvironment` 按目标系统大小写语义合并环境与凭据变量，杜绝 Windows 下出现重复 `Path` / `PATH` 键；
  - `HostCredentialVault.runControlledCli` 先对原始 `input.command` 执行 `assertCliInvocationMatchesBinding` 授权校验，再在 `win32` 下通过 `resolveControlledCliExecutable`（`resolveWorkerExecutable`）解析裸命令的 `.cmd`/`.bat`/`.exe` 入口后交由 `spawnWindowsSafe` 安全包装执行。
- **`packages/cli-runtime/src/drivers/process-tree.ts` & `packages/cli-runtime/src/drivers/cli-process.ts`（`CLI-5`）**：新增大小写不敏感的 `resolveWindowsSystemRoot()`（带 `'C:\\Windows'` 兜底）并用于 `buildWindowsSafeSpawnSpec` 与 `terminateRuntimeTree`；在 `terminateRuntimeTree` 与 `CliProcess.terminate()` 中捕获 `taskkill.exe` 错误后通过 `isProcessExited(pid)` / `child.exitCode` 判断进程是否已并发退出，已退出时幂等返回。
- **`packages/cli-runtime/src/drivers/signature.ts`（`CLI-6`）**：新增 `formatCodexModelInstructionsOverride()`，非批处理可执行文件使用 `JSON.stringify(instructionsPath)` 进行 TOML 转义，Windows `.cmd`/`.bat` 批处理入口使用不含双引号的 TOML 单引号字面量字符串（避免触发 `buildSafeWindowsBatchSpawn` 双引号拒绝）；新增 `stageCodexSignatureAuth()` 在 Windows `link()` 跨盘符报 `EXDEV` 时回退 `copyFile(auth, target)`（在 `finally` 中随临时根目录一并清理）。
- **`packages/cli-runtime/tests/windows-ipc-spawn-and-vault.test.ts`**：新增覆盖 `CLI-1`、`CLI-3a`、`CLI-4`、`CLI-5`、`CLI-6` 的 11 项跨平台回归单测。

## 验证

- `pnpm exec vitest run packages/cli-runtime/tests`：21 个测试文件、179 项测试全部通过（含新增 `windows-ipc-spawn-and-vault.test.ts` 11/11 通过，`signature.test.ts` 11/11 通过，`host-services.test.ts` 5/5 通过，`auth-probe-and-drivers.test.ts` 8/8 通过）。
- `pnpm --filter @nano/cli-runtime typecheck`：通过（0 错误）。
- `pytest tests/contract/test_runtime_dependency_contract.py -q`：16 passed。
- `python3 scripts/check_platform_parity.py --base-ref origin/develop --head-ref unit/bugfix-1034-cli-runtime-windows-ipc-spawn-and-vault`：通过。
