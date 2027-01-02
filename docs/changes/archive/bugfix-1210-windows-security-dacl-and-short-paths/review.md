# Code Review: `bugfix-1210-windows-security-dacl-and-short-paths`

- **Change Unit**: `bugfix-1210-windows-security-dacl-and-short-paths` (Bugfix lite)
- **Base Ref**: `origin/develop` (`f663052a282a3b4bea09a8e47f15ea2b76f42e90`)
- **Pre-Fix Reviewed HEAD**: `ada661ce88418f95fe7c0d1021f1253bccdb5626`
- **Reviewed HEAD**: `b1805d2ab7a95b0fb067a325d37522a89434552a` (scoped down after user review to drop BUG-W06 `icacls` DACL changes)
- **Validated At**: `HEAD`
- **Reviewer**: Independent Code Reviewer (`change-code-review`, subagent `f9a0f9d8-9536-43b9-92e8-8bbfd579f12f`) + User Review Scope Reduction
- **Spec Delta**: `no spec delta`
- **Overall Verdict**: `Approved`

## Review Results

| 维度 | 审查者 | Verdict | 关键结论 |
|---|---|---|---|
| BUG-W04 凭据路径守卫 8.3 短路径展开（`packages/dsh-integration/src/credentials/guard.ts`） | Independent Code Reviewer | Approved | `resolveWithExistingAncestor()` 改用 `realpathSync.native(cursor)`，在 Windows 真机通过 `GetFinalPathNameByHandleW` 展开 8.3 短路径，覆盖已存在凭据文件与不存在兄弟临时文件；真机回归单测 `windows-short-path-guards.test.ts` 通过。 |
| BUG-W05 CC 文件审批 8.3 短路径展开（`packages/dsh-integration/src/policy/file-approval.ts`） | Independent Code Reviewer | Approved | `workspaceFileAllowed()` 与 `resolvedTarget()` 统一改用 `nativeRealpath`（与 `codexFileAllowed()` 对齐），封堵 `.gitconfig`/`AGENTS.md.bak`/`.vscode` 等保护路径的 8.3 短名绕过，同时保持普通文件在长/短工作区拼写下均放行。 |
| BUG-W07 `WindowsJobRunner.exe` 协同测试修复（`packages/cli-runtime/tests/windows-cmd-shim.test.ts`） | Independent Code Reviewer | Approved | 显式双向验证 `NANO_DISABLE_WINDOWS_JOB_RUNNER=1` 直接 `spawn(node.exe)` 与启用 `WindowsJobRunner.exe` 时经 `--spec-env NANO_JOB_RUNNER_SPEC` 传递解包后的 `node.exe` 命令，消除已编译 `WindowsJobRunner.exe` 后的 CI 回归。 |
| 范围收敛（移除 BUG-W06 `icacls` NTFS DACL） | User Review | Approved | 经用户逐项审核判定单机多用户 `icacls` DACL 收益低且引入外部进程开销，已干净回退 `windows-private-acl.ts` 及 `drivers.ts` / `lifecycle.ts` / `file-transfer.ts` 相关改动，零额外副作用。 |
| 隔离性、构建、类型与仓库门禁 | Independent Code Reviewer | Pass | 改动收敛于 4 个代码/测试文件 + 2 个归档文档，与并行分支零重叠；回归单测、`pnpm build`、`pnpm typecheck`、`pnpm inventory:contracts`、`scripts/check_source_size.py` 全部通过。 |
| 契约 Delta 对齐 | Independent Code Reviewer | no spec delta | Bugfix lite Windows 安全边界与测试回归修复，无外部产品契约变更。 |

## Findings

- 无阻塞或遗留问题（原 F1 涉及 `windows-private-acl.ts`，该模块已按用户审阅决定完整移除）。

## 流程收口

- **总评**: `Approved`
- **开放问题**: 无
