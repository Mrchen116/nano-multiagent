# bugfix-1197-windows-cmd-shim-unwrapping

## 1. 背景与问题

在 Windows 上，通过 `npm install -g` 或 `pnpm` 安装的 CLI（如 `codex.cmd`、`claude.cmd`、`lark-cli.cmd` 或自定义 ACP `.cmd` shim）以 `.cmd` 批处理包装器暴露。

当前 [cli-process.ts](file:///Users/czj/Repos/nano-multiagent/packages/cli-runtime/src/drivers/cli-process.ts) 中的 `buildWindowsSafeSpawnSpec()` 对所有 `.cmd`/`.bat` 一律走 `buildSafeWindowsBatchSpawn()`（通过 `cmd.exe /d /v:off /s /c` 启动）。为了防范 `cmd.exe` 的引号逃逸与命令注入，`buildSafeWindowsBatchSpawn()` 严格拒绝包含 `"`、`\r`、`\n`、`\0` 的参数，导致：

- 任意通过标准 npm/pnpm `.cmd` shim 安装的 CLI 只要接收 JSON 参数（含 `"`）或多行提示词参数（含 `\n`），就会直接抛出 `Invalid Windows batch worker argument`；
- 经 `cmd.exe` 中转还额外多出一层批处理外壳进程。

按用户拍板（**DEC-03a 方案 B**，参考 Orca `windows-cmd-shim-resolution.ts`）：仅对**精确匹配标准 npm/pnpm 模板且目标文件经安全校验存在**的 `.cmd` shim 做白名单解包，直接 `spawn(node.exe, [script.js, ...args])` 或 `spawn(target.exe, args)` 绕过 `cmd.exe`；其余任意未知 `.cmd`/`.bat` 仍严格保持 `buildSafeWindowsBatchSpawn()` 的拒绝边界。

## 2. 根因修复方案

1. **新增严格白名单解包模块 `packages/cli-runtime/src/drivers/windows-cmd-shim.ts`**：
   - `parseWindowsCmdShim(contents)`：限制最大读取体积（64 KiB），去除 BOM 与空白行后仅精确匹配 4 类标准模板：
     - 现代 npm `cmd-shim`（`%_prog%` 选择同目录 `node.exe` 或 `PATH` 中的 `node`）；
     - 经典 npm / pnpm 双分支 `node` shim（要求两分支脚本路径完全一致，支持字面量 `NODE_PATH` 前置且禁止 `%` 变量展开）；
     - npm / pnpm 直调原生可执行文件 shim（目标后缀仅限 `.exe` / `.com`，禁止 `.cmd`/`.bat`/无后缀）。
   - 路径安全校验：拒绝含 `[%^&|<>":\r\n\0]`、绝对路径或盘符相对路径（如 `D:evil.js`、ADS `a.js:zone`）的目标；校验目标文件真实存在且为普通文件。
   - 解释器解析：优先选择 shim 同目录的 `node.exe`，否则按 `env.PATH`（大小写无关）与 `PATHEXT` 顺序查找，遇到首个匹配项即停止且仅接受 `.exe`（绝不跳过 `node.com` / `node.cmd`）。
   - 缓存与开关：按 `(path, mtimeMs, size)` 缓存解析结果以防升级后陈旧；支持 `NANO_DISABLE_CMD_SHIM_RESOLUTION=1` 显式退回 `cmd.exe`。
2. **接入 `buildWindowsSafeSpawnSpec()`、`CliProcess` 与 DSH `prepareControlledCliSpawn()`（`packages/cli-runtime/src/drivers/cli-process.ts`、`packages/dsh-integration/src/credentials/cli-runner.ts`）**：
   - 当 `platform === 'win32'` 且目标为 `.cmd` 时，优先调用 `resolveWindowsCmdShim(executable, env)`；
   - 解包成功时直接返回 `{ command: resolved.program, args: [...resolved.prefixArgs, ...args], env: resolved.env ?? env, windowsVerbatimArguments: false }`，且 `CliProcess` 直接透传 `spec.windowsVerbatimArguments`（允许安全透传含 `"`、`\r`、`\n`、JSON 等任意非 NUL 参数，零 `cmd.exe` 中间层）；
   - `prepareControlledCliSpawn()` 复用 `resolveWindowsCmdShim(resolvedCommand, searchEnv)`，仅将字面量 `nodePathPrefix` 合入隔离后的 `normalizedChildEnv`（绝不向受控子进程泄露 `baseEnv` 凭据）；
   - 未命中白名单或解析失败时无缝回退到 `buildSafeWindowsBatchSpawn()` / `cmd.exe` 守卫，保持对未知 `.cmd`/`.bat` 的严格安全边界。

## 3. 验证计划

- 新增 `packages/cli-runtime/tests/windows-cmd-shim.test.ts`：覆盖现代 npm、传统 npm、带 `NODE_PATH` 的 pnpm、原生 `.exe` shim 解析与拒绝恶意/自定义 `.cmd`、安全路径拦截、`PATHEXT` 优先级（`node.com` 阻止回落 `node.exe`）、`NANO_DISABLE_CMD_SHIM_RESOLUTION` 开关，以及 `buildWindowsSafeSpawnSpec` 解包后安全透传 JSON/引号/多行参数与未知 `.cmd` 仍拒绝 `"`/`\r`/`\n`。
- 回归既有测试：`packages/cli-runtime/tests/auth-probe-and-drivers.test.ts`、`packages/cli-runtime/tests/windows-ipc-spawn-and-vault.test.ts`、`packages/dsh-integration/tests/custom-acp-worker.test.ts`、`apps/node/tests/windows-host-wire.test.mjs`。
- 仓库门禁：`check_source_size.py`、`docs-check`、`test_runtime_dependency_contract.py`、`test_test_naming_and_size_contract.py`、`check_change_unit_archived.py`。
