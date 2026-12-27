# bugfix-1040: Node Windows PATH 合并、事件源子进程、无 Git 记忆克隆、休眠分区就绪状态与有界日志尾部读取

Platform-Parity-Exempt: Backend-only Node daemon Windows PATH/subprocess lifecycle fixes, Solo-to-Team optional git fallback, dormant ordinary partition ready-state preservation, and bounded gateway.log tail reads; no client protocol or UI changes.

## Relations

- Related: `feat-781`, `feat-977`, `feat-1030`

## 原始报告

Phase 1 代码审计（`win-node-cli` `#10` / `audit-verifier` `#13` Item 11）在 `origin/develop` (`04a90a67da432541866cde2e14cd3817442bce2d`) 发现以下 5 项节点守护进程（`apps/node`）缺陷：

1. **`NODE-2`**：Windows 上 `buildServicePath`、`buildWorkerProbeEnv`、`applyGatewayEnvironment` 与 `probeDesktopWorkers` 在配置自定义 `PATH`/`Path` 时直接覆盖环境 `Path` 而非以 `;` 合并，且未像 POSIX 一样补齐 Windows 系统目录与常用用户级 CLI 安装目录（`%APPDATA%\npm`、`%LOCALAPPDATA%\pnpm`、`%USERPROFILE%\.local\bin`、`%LOCALAPPDATA%\Programs\Antigravity\bin`、`%USERPROFILE%\.cargo\bin`）。
2. **`NODE-3`**：`solo-bridge.ts` 的 `copyCleanMemorySnapshot` 在克隆 Solo Agent 到团队时无保护调用 `execFileSync('git', ...)` 且未传 `windowsHide: true`；消费者 Windows 机器未安装 `git.exe` 时抛出未捕获 `ENOENT`（HTTP 500），安装 Git 时则会闪烁 3 次黑色控制台窗口。
3. **`NODE-4`**：`event-plugin-host.ts` 的 `LocalEventPluginRuntime` 直接 `spawn(command, args, { shell: false })` 且按大小写敏感对象展开 `process.env`，导致 Windows 上 `.cmd`/`.bat` 插件命令报 `ENOENT`、`Path`/`PATH` 双键冲突、弹出控制台窗口，且停止时 `taskkill /PID <pid> /T`（无 `/F`、无 `windowsHide`）接 `child.kill('SIGTERM')` 仅终止根进程而遗留孤儿进程树。
4. **`NODE-5`**：当节点上最后一个 DSH Agent 热切换为外部 CLI 运行时（或被删除）并触发 `runtime.reclaimDormantOrdinaryIfEmpty()` 主动回收空闲 `ordinary` DSH 分区时，`RuntimeSupervisor` 的 `onUnavailable` 回调无条件调用 `lifecycle.unavailable()`，把仍在线服务 CLI Agent 的健康节点在 `.gateway-state.json` 中永久标为 `ready: false`（并清空 `runtime_pid`）。
5. **`NODE-6`**：`local-admin.ts` 的 `readLogTail` 与 `lifecycle.ts` 的 `extractLogFailure` 每次桌面端本地轮询或启动检查都从字节 0 全量 `readFile('gateway.log', 'utf8')` 并对所有历史行执行正则脱敏，且 `extractLogFailure` 用字节数 `logStartSize` 对 UTF-16 字符串做 `.slice()`，在含中文日志时还会切错偏移丢失错误详情。

## 现象 / 复现

1. **Windows PATH 覆盖与 CLI 探测缺失**：在 Windows 节点配置 `gateway.environment.PATH` 后，`C:\Windows\System32`、`node.exe`、`powershell.exe` 等从环境 `Path` 消失；或通过 Windows 计划任务启动节点后，`%APPDATA%\npm`、`%USERPROFILE%\.local\bin` 中的 `codex.cmd`、`claude.exe`、`agy.cmd` 无法被探测到。
2. **无 Git 的 Windows 机器克隆 Solo Agent 失败**：在未安装 `git.exe` 的 Windows 机器执行 Solo Agent 克隆到团队，文件复制完成后在 `execFileSync('git', ['init', ...])` 处抛出 `ENOENT`。
3. **Windows 本地事件源插件启动与停止异常**：配置 `npx` / `.cmd` 事件源插件时启动立即报 `spawn_error (ENOENT)`；配置 `.exe` 插件时闪烁控制台；停止插件时子进程树残留。
4. **热切换最后一个 DSH Agent 到外部 CLI 后节点变成未就绪**：节点仅剩的 DSH Agent 切换至 `codex`/`claude`/`antigravity`/`acp:*` 后，`reclaimDormantOrdinaryIfEmpty()` 关闭 `ordinary` DSH 子进程，`.gateway-state.json` 变为 `ready: false`，`nano-gateway status` 与桌面本地节点状态持续显示未就绪。
5. **长稳运行后 `gateway.log` 全量读取阻塞事件循环**：`gateway.log` 累积至数十 MiB 后，每次 `inspectLocalNode` 读取整文件并对全部历史行做正则脱敏，仅返回末尾 200 行；启动前若日志含中文字符，`extractLogFailure` 按字节长度切 UTF-16 字符串导致返回空串。

## 根因

1. `service-path.ts` 初版（统一 POSIX launchd/systemd 服务 `PATH` 时）对 `platform === 'win32'` 采取了 `configuredPath ?? basePath ?? process.env.PATH ?? ''` 早退，且 `lifecycle.ts` 与 `buildWorkerProbeEnv` 用 `platform !== 'win32'` 跳过了合并逻辑；`local-admin.ts` 的 `probeDesktopWorkers` 在 `win32` 分支直接传 `candidatePath ?? process.env.PATH ?? ''` 而未使用 `effectiveSearchPath`，`splitServicePath` 也误用了宿主 `node:path` 的 `delimiter` 而非目标平台分隔符 `;`。修复必须保住的不变量：`configuredPath` 优先级最高，保留 `basePath`，补齐系统目录与实际存在的用户 CLI 目录，按 Windows 大小写不敏感去重且不向子进程泄漏 `NANO_OWNER_CONFIG_ROOT`，同时保留自定义 ACP 私有 `PATH` 不外泄绝对路径的隐私约束。
2. Crewden Desktop 仅内置 `node.exe` 与 `pnpm`，不捆绑 `git.exe`。`MemoryDocuments.open()` 设计上允许无 Git 降级（`gitReady = false`），但 `solo-bridge.ts` 的 `copyCleanMemorySnapshot` 假设宿主必有 `git` 并裸调 `execFileSync('git', ...)`。修复必须保住的不变量：有 Git 时写入干净单提交快照且不闪烁窗口；无 Git 或初始化失败时清理半成品 `.git` 并保留完整 Markdown 记忆文件与 `_index.md`。
3. `LocalEventPluginRuntime` 未使用 `@nano/cli-runtime` 已有的 `mergeCliEnvironment`、`resolveWorkerExecutable`、`spawnWindowsSafe` 与 `terminateRuntimeTree`。修复必须保住的不变量：始终 `shell: false`、有界 NDJSON 解析、指数退避重启与完整进程树清理（POSIX 先进程组 `SIGTERM` 再升级 `SIGKILL`，Windows 通过 `terminateRuntimeTree` 清理整棵进程树且隐藏窗口）。
4. `RuntimePartitions.reclaimDormantOrdinaryIfEmpty()` 在将 `ordinary.state` 置为 `'dormant'` 之前调用 `ordinary.runtime.shutdown()`，触发 `main.ts` 中 `ordinary` 分区的 `onUnavailable`。原逻辑假定 `ordinary` 停止必意味着节点不可用，但在支持零 DSH Agent / 外部 CLI 主运行时后，主动回收空闲 `ordinary` 分区时节点本身仍在线且就绪。修复必须保住的不变量：当仍有 DSH Agent 或空节点依赖活跃 `ordinary` 分区却意外崩溃时，依旧调用 `lifecycle.unavailable()`；仅当主动回收或 `ordinary` 已休眠且节点未在停机时，调用 `lifecycle.ready(process.pid)` 保持 `ready: true` 与有效 `runtime_pid`（与 `main.ts:601,2388` 及 `update-worker.ts:423` 契约一致）。
5. `readLogTail` 与 `extractLogFailure` 直接使用 `readFile(logPath, 'utf8')` 全量加载文件。修复必须保住的不变量：通过 `FileHandle.read` 仅读取有界尾部窗口（默认尾部读取，带 `query` 时限制在有界尾部扫描窗口内），截断起始偏移落在行中或多字节 UTF-8 字符中间时对齐到首个换行符之后，且在执行 `query` 过滤前先完成凭据脱敏以防 `?log_query=` 充当密码探测预言机。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| `core-review` (`@pr-reviewer-core`) | 5 项修复是否完整解决根因、保持既有安全/隐私/生命周期不变量，且跨平台单测覆盖充分 | `change-code-review` | `pnpm --filter @nano/node test`、`pnpm --filter @nano/node typecheck`、`pytest tests/contract/test_runtime_dependency_contract.py -q` |

**关键旅程录屏**: 不录：纯 Node 守护进程后台环境、子进程生命周期、状态文件与日志尾部 I/O 修复，无新增或变更前端界面交互。

## 修复

- `apps/node/src/service-path.ts`：在 `win32` 分支实现以 `;` 分隔的 `buildServicePath` 合并逻辑，按优先级串联 `configuredPath`、`basePath`、Windows 系统目录（`System32`、`SystemRoot`、`System32\Wbem`、`System32\WindowsPowerShell\v1.0`）以及磁盘上实际存在的常用用户级 CLI 安装目录（`%APPDATA%\npm`、`%LOCALAPPDATA%\pnpm`、`%USERPROFILE%\.local\bin`、`%LOCALAPPDATA%\Programs\Antigravity\bin`、`%USERPROFILE%\.cargo\bin`），按大小写不敏感去重；`buildWorkerProbeEnv` 在 `win32` 保留环境原有 `Path`/`PATH` 键大小写并剔除 `NANO_OWNER_CONFIG_ROOT`；`splitServicePath` 改为按目标平台分隔符（`win32` 用 `;`，POSIX 用 `:`）切分。
- `apps/node/src/lifecycle.ts`：`applyGatewayEnvironment` 在 `win32` 使用 `cliEnvironmentKey(process.env, "PATH")` 与 `cliSearchPath(process.env)` 写入合并后的服务 `PATH`；新增 `readRecentGatewayLogFailure(logPath, logStartByteOffset)`，基于 `FileHandle.read` 从启动前精确字节偏移 `logStartSize` 起读取有界尾部日志字节后解码并脱敏，消除全量读文件与 UTF-16 字符/字节偏移错位；导出 `shouldKeepGatewayReadyOnOrdinaryUnavailable` 辅助纯函数。
- `apps/node/src/local-admin.ts`：`probeDesktopWorkers` 在 `candidatePath` 未传或非空时于 `win32` 将合并后的 `effectiveSearchPath` 传给 `findWindowsWorker`，当调用方显式传入空字符串 `candidatePath = ''` 时尊重受限空搜索路径返回未检出（对齐 `windows-worker-launch.test.mjs` 契约）；导出并重构 `readLogTail` 为基于 `FileHandle.read` 的有界尾部窗口读取（默认 256 KiB，带 `query` 时倍增至 4 MiB 上限，窗口起点大于 0 时对齐到首个换行符以避开半行与截断的多字节 UTF-8 序列），且保持先脱敏后按 `query` 过滤的安全顺序。
- `apps/node/src/solo-bridge.ts`：导出 `copyCleanMemorySnapshot`，为全部 3 次 `execFileSync('git', ...)` 增加 `windowsHide: true`，并在 `git` 缺失或仓库初始化失败时捕获异常、清理半成品 `.git` 目录而保留完整 Markdown 记忆快照。
- `apps/node/src/event-plugin-host.ts`：导出 `prepareEventPluginSpawn`，使用 `mergeCliEnvironment` 大小写无关合并环境变量、在 `win32` 通过 `resolveWorkerExecutable` 解析 `.cmd`/`.bat`/`.exe` 命令，改用 `spawnWindowsSafe(..., { windowsHide: true })` 带代数校验异步启动插件，并在 `win32` 停止时调用 `terminateRuntimeTree` 清理整棵进程树。
- `apps/node/src/main.ts`：在主动回收空闲 `ordinary` DSH 分区（`reclaimDormantOrdinary`，涵盖热切换最后一个 DSH Agent 到外部 CLI 与删除最后一个 DSH Agent 两条路径）时标记回收状态，`ordinary` 的 `onUnavailable` 通过 `shouldKeepGatewayReadyOnOrdinaryUnavailable` 判断主动休眠时调用 `await lifecycle.ready(process.pid)` 维持节点 `ready: true` 与有效 `runtime_pid`，而在非预期崩溃时仍调用 `lifecycle.unavailable()`。
- `apps/node/tests/{service-path,event-plugin-host,node-windows-and-ready-fixes}.test.ts`：补齐 `NODE-2..6` 跨平台单元测试与回归覆盖。

## 验证

- `pnpm --filter @nano/node build && pnpm --filter @nano/node typecheck`（通过，0 错误）
- `pnpm exec vitest run apps/node/tests/service-path.test.ts apps/node/tests/event-plugin-host.test.ts apps/node/tests/node-windows-and-ready-fixes.test.ts apps/node/tests/desktop-local-admin.test.ts apps/node/tests/solo-bridge-agents.test.ts apps/node/tests/runtime-partitions.test.ts apps/node/tests/cli-main-node-bootstrap.test.ts apps/node/tests/update-process.test.ts`（全部通过，其中 `service-path` 6/6、`event-plugin-host` 3/3、`node-windows-and-ready-fixes` 4/4、`solo-bridge-agents` 2/2）
- `NANO_TEST_BASE_REF=origin/develop pytest tests/contract/test_runtime_dependency_contract.py tests/contract/test_test_naming_and_size_contract.py -q`（18 passed）
- `python3 scripts/docs_check.py` 与 `python3 scripts/check_platform_parity.py --base-ref origin/develop --head-ref unit/bugfix-1040-node-windows-path-plugins-and-partition-ready`（全部通过）
