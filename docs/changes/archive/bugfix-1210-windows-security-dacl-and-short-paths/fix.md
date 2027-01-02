# bugfix-1210-windows-security-dacl-and-short-paths

## 1. 背景与问题

在 Windows 真机（启用 8.3 短文件名的 NTFS 卷，以及编译出 `WindowsJobRunner.exe` 的 Windows CI 环境）上存在 3 类安全与回归缺陷（注：原草案中的多用户 `icacls.exe` NTFS DACL 加固项 `BUG-W06` 经产品评审确认无需引入，已从本 unit 范围移除）：

1. **BUG-W04（凭据路径守卫 8.3 短路径绕过）**：`packages/dsh-integration/src/credentials/guard.ts` 的 `resolveWithExistingAncestor()` 使用 `realpathSync(cursor)`，在 Windows 上不会调用 `GetFinalPathNameByHandleW` 展开 8.3 短路径（如 `C:\Users\ADMINI~1\...\CREDEN~1.YAM`），导致 `.credentials.yaml`、`channel-credentials-v1.pem` 与 `acp-worker-secrets.json` 可被 8.3 别名绕过。
2. **BUG-W05（CC 文件审批 8.3 短路径绕过）**：`packages/dsh-integration/src/policy/file-approval.ts` 的 `workspaceFileAllowed()` 仍使用非 native `realpath`，而未像 `codexFileAllowed()` 一样使用 `nativeRealpath`，导致 CC 模式下保护文件与目录（如 `.gitconfig` -> `GITCON~1`、`AGENTS.md.bak` -> `AGENTS~1.BAK`、`.vscode` -> `VSCODE~1`）可被 8.3 短名绕过。
3. **BUG-W07（PR #988 与 #986 合入回归）**：当 `tests/integration/windows/build-helpers.ps1` 编译出 `WindowsJobRunner.exe` 后，`CliProcess` 会用 `WindowsJobRunner.exe` 包装已解包的 `.cmd` shim 启动规格；`packages/cli-runtime/tests/windows-cmd-shim.test.ts` 原测试硬编码期望直接 `spawn(node.exe)`，导致在已编译 `WindowsJobRunner.exe` 的 Windows CI 上必挂。

## 2. 根因修复方案

1. **展开 Windows 8.3 短路径（BUG-W04 & BUG-W05）**：
   - `packages/dsh-integration/src/credentials/guard.ts`：`resolveWithExistingAncestor()` 改用 `realpathSync.native(cursor)`，确保已存在文件与不存在兄弟路径的现有祖先均通过 Win32 `GetFinalPathNameByHandleW` 规范化展开后再做受保护凭据匹配。
   - `packages/dsh-integration/src/policy/file-approval.ts`：`workspaceFileAllowed()` 与 `resolvedTarget()` 统一改用 `nativeRealpath`（与 `codexFileAllowed()` 一致），封堵 CC 模式下的 8.3 短名绕过。
2. **修复 `windows-cmd-shim.test.ts` 与 `WindowsJobRunner.exe` 协同验证（BUG-W07）**：
   - 更新 `packages/cli-runtime/tests/windows-cmd-shim.test.ts` 中 `CliProcess` 用例，显式同时验证两种模式：
     - `NANO_DISABLE_WINDOWS_JOB_RUNNER=1` 时直接 `spawn(node.exe, [cli.js, ...args])` 且 `windowsVerbatimArguments: false`；
     - 启用 `WindowsJobRunner` 时 `spawn(WindowsJobRunner.exe, ['--spec-env', 'NANO_JOB_RUNNER_SPEC'])` 且环境载荷中的 `application` / `commandLine` 为已解包的 `node.exe` 命令而非 `cmd.exe`。

## 3. 验证计划

- 单元测试与回归测试：
  - 新增 `packages/dsh-integration/tests/windows-short-path-guards.test.ts`（覆盖 BUG-W04 与 BUG-W05 真机 NTFS 8.3 短路径拦截）；
  - 回归 `packages/dsh-integration/tests/local-worker-computer.test.ts`、`packages/cli-runtime/tests/windows-cmd-shim.test.ts`、`packages/cli-runtime/tests/windows-job-runner.test.ts`。
- 构建与仓库门禁：`pnpm build`、`pnpm typecheck`、`pnpm inventory:contracts`、`scripts/check_source_size.py`、`tests/contract/test_runtime_dependency_contract.py`。
