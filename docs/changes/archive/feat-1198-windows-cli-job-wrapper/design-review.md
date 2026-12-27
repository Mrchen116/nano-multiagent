# Design Review: `feat-1198-windows-cli-job-wrapper`

## Round 1

- **Reviewer**: independent subagent (`change-design-reviewer`, conversation `4fe07a63-054a-49c1-903d-f1837f9fc6c2`)
- **Review Target**: `docs/changes/feat-1198-windows-cli-job-wrapper/{spec.md,design.md}` @ worktree `unit/feat-1198-windows-cli-job-wrapper` (`HEAD 66c80c9f565ebaa7b1aef7ac21b531fa60d7e0bb`)
- **review_mode**: `full`
- **mode_reason**: 首次 Gate 2 独立设计审查，须对现状断言、Win32 Job Object 设计、跨包架构边界、打包与 CI 真实组装链路、`no spec delta` 判断、milestone 与审查安排做全量核验。
- **started_at**: `2026-12-27T12:49:31Z`
- **completed_at**: `2026-12-27T12:54:40Z`
- **duration**: `5m09s`

### Verdict

**`Changes Requested`** — **5 CRITICAL / 4 WARNING**（另含 4 条非阻塞 Recommendations）

### Issues

- `R1-C1` [CRITICAL]: `design.md` 缺失强制章节 `## 五端对齐矩阵`，会直接阻断 `docs-check` 与五端门禁。
- `R1-C2` [CRITICAL]: PR Windows CI 链路未闭合——没有 PR 触发的 Windows job 真正运行 `WindowsJobRunner.exe` 孤儿孙进程集成测试，且 `windows-worker-launch.test.mjs` 位于编译之前；引用了不存在的 `windows-latest`。
- `R1-C3` [CRITICAL]: Win32 三路回收存在 `TerminateJobObject` 异步竞态与父进程 PID 复用漏洞，未显式约束 `hJob`/`hParent` 不可继承，且 Sweep 3 同步断言与 Win32 语义不符。
- `R1-C4` [CRITICAL]: `CliProcess` 接线遗漏 `batch ||` 导致 `windowsVerbatimArguments` 错误透传，且将打断现有测试 `packages/cli-runtime/tests/windows-ipc-spawn-and-vault.test.ts`。
- `R1-C5` [CRITICAL]: 审查安排（§4）涉及两套 Windows 真实安装包交付载体，漏选真实交付载体验证且降级为本地静态复核。
- `R1-W1` [WARNING]: `--env-var` vs `--spec-env` 命名矛盾，未明确大小写无关碰撞检查与 `\0` 字符拒绝。
- `R1-W2` [WARNING]: `lpApplicationName` 对无扩展名绝对路径会触发 `CreateProcessW` 失败，且未注明 `lpCommandLine` 须用可变 `StringBuilder`。
- `R1-W3` [WARNING]: 两套 Windows 归档脚本对 `WindowsJobRunner.exe` 的显式强校验与单测覆盖落点不完整。
- `R1-W4` [WARNING]: `CliProcess.close()` 5500ms 预算与 `WindowsJobRunner.exe` drain 上限、stdout 零污染与 32 位退出码透传约束未收口。
- Recommendations: `R1-R1` (`layout.mjs` verify), `R1-R2` (`spawnWindowsSafe` 显式边界), `R1-R3` (`test_windows_packaging_pipeline.py` 禁单字符 `.Split`), `R1-R4` (`src/WindowsJobRunner.exe` `.gitignore`)。

### Author Resolutions (Round 1)

- `R1-C1` — **accepted**: 已在 `design.md` 补齐规范 `## 五端对齐矩阵`（精确 5 行，`Desktop (Windows)`=`native-sync`，`Node (macOS / Windows / Linux)`=`shared`，其余三端=`platform-exempt`）。
- `R1-C2` — **accepted**: 已在 `design.md` §2 决策 1 & 5、§3 `M1`、§4 明确：① `ci.yml`（`windows-2025`）、`build-windows-installer.ps1`、`build-desktop-windows.ps1`、`build-helpers.ps1` 均独立以 `/target:exe` 编译 `WindowsJobRunner.exe` 到 `packages/cli-runtime/lib/`；② `ci.yml` 紧随编译步骤增加不受 `package_node != 'true'` 跳过的真机测试 `node --test tests/integration/windows-job-runner.test.mjs`，并将 `windows-worker-launch.test.mjs` 移至编译后（同步调整 `windows-candidate.yml`）；③ 修正 runner 名称为 `windows-2025` / `windows-2022`。
- `R1-C3` — **accepted**: 已在 `design.md` §2 决策 3 补齐：① `CreateProcessW` 之前以 `0x101000` 打开不可继承 `hParent` 并用 `WaitForSingleObject(..., 0) == 258` + `GetProcessTimes` 防 PID 复用；② 显式声明 `hJob` / `hParent` 均 `bInheritHandle = false`；③ Sweep 1/2 引入 `TerminateAndDrainJob` 轮询 `QueryInformationJobObject(hJob, 1)` 至 `ActiveProcesses == 0`（上限 `3000ms`）；④ 如实刻画 Sweep 3 为内核 `KILL_ON_JOB_CLOSE` 异步清扫 + 等待 `closed.promise`。
- `R1-C4` — **accepted**: 已在 `design.md` §2 决策 4 与 §3 `M1` 明确移除 `cli-process.ts` 中的 `batch ||`，并纳入 `packages/cli-runtime/tests/windows-ipc-spawn-and-vault.test.ts` 同步适配。
- `R1-C5` — **accepted**: 已在 `design.md` §4 纳入 `product-journey-review`（交付载体与 Windows 实机 CI 验证），要求通过 `layout.mjs` 落盘校验与 GitHub Actions `windows-2025` / `windows-2022` 真实运行结果收口。
- `R1-W1` — **accepted**: 已统一固定参数名 `--spec-env <key>`，明确大小写无关查重与 `\0` 拒绝校验。
- `R1-W2` — **accepted**: 已明确仅在 `Path.IsPathRooted(application) && File.Exists(application)` 时传 `lpApplicationName`，否则传 `null`，且 P/Invoke 使用可变 `StringBuilder`。
- `R1-W3` — **accepted**: 已明确 `build-desktop-archives.py` 与 `build-windows-archives.py`（抽取 `attach_windows_helpers`）均做显式 `is_file()` 强校验与覆盖写入，并在 `tests/unit/test_desktop_packaging.py` 补全双路阻断单测。
- `R1-W4` — **accepted**: 已明确 drain 上限 `<= 3000ms`、严禁写 `stdout`、32 位退出码 `unchecked((int)exitCode)` 原样透传。
- `R1-R1`–`R1-R4` — **accepted**: 全部采纳并纳入 `design.md` 与 `M1`（`layout.mjs` verify、`spawnWindowsSafe` 边界声明、C# 禁单字符 `.Split`、`.gitignore` 忽略 `packages/cli-runtime/src/WindowsJobRunner.exe`）。


## Round 2

- **Reviewer**: independent subagent (`change-design-reviewer`, conversation `4fe07a63-054a-49c1-903d-f1837f9fc6c2`)
- **Review Target**: `docs/changes/feat-1198-windows-cli-job-wrapper/{spec.md,design.md,design-review.md}` @ worktree `unit/feat-1198-windows-cli-job-wrapper` (`HEAD 66c80c9f565ebaa7b1aef7ac21b531fa60d7e0bb`)
- **review_mode**: `closure`
- **started_at**: `2026-12-27T12:57:07Z`
- **completed_at**: `2026-12-27T12:58:10Z`
- **duration**: `1m03s`

### Verdict

**`Approved`** — **0 CRITICAL / 0 WARNING**

- All Round 1 issues (`R1-C1`–`R1-C5`, `R1-W1`–`R1-W4`, `R1-R1`–`R1-R4`) verified **closed** (`parse_platform_parity_matrix` 0 problems, local links valid, Direction 1 parity verified, Win32 & CI gaps closed). Ready for `M1` implementation.
