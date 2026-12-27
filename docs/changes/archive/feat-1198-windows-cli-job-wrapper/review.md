# feat-1198: Windows 外部 CLI Worker Job Object 进程树回收 — 独立审查与收口记录

- **Change Unit**: `feat-1198-windows-cli-job-wrapper`
- **Branch**: `unit/feat-1198-windows-cli-job-wrapper`
- **Executed Base**: `66c80c9f5`
- **Validated At**: `1604d18840257a3ad7126b92d5c4f8a384e3771c`
- **Reviewed HEAD**: `1604d18840257a3ad7126b92d5c4f8a384e3771c`
- **Overall Verdict**: `Approved`
- **Spec Delta**: `no spec delta`（`aligned`，`docs/specs/gateway/global-agent.md` 已规定外部 CLI Worker 进程树彻底回收）

## 审查结果

| 审查编组 / 能力 | 审查者 | 范围与版本 | 判断 | 关键证据与说明 |
|---|---|---|---|---|
| 编组 1：`change-code-review`（代码架构、Win32 安全与打包接线） | Independent Code Reviewer (`f0acc718-f58e-4295-807b-6e6ef3154d02`) | Full (`66c80c9f5..0b6fd311e`) + Round 2 Closure (`0b6fd311e..1604d1884`) | `pass` | 核验 `WindowsJobRunner.cs` C# 5.0 语法、x64 结构体对齐、启动前父进程防 PID 复用、`CREATE_SUSPENDED` → `AssignProcessToJobObject` (`KILL_ON_JOB_CLOSE`, 无 `BREAKAWAY_OK`) → `ResumeThread`、零 stdout 污染、32 位退出码透传与 3000ms 有界 drain；核验 `windows-job-runner.ts` / `cli-process.ts`；Round 1 发现 F1（`desktop-update-publication.test.ts` 模拟包缺 `WindowsJobRunner.exe`）与集成测试 `finally` 清理加固均于 `1604d1884` 关闭，0 存活缺陷。 |
| 编组 1：`product-journey-review`（双端 Windows 打包载体与真机 CI 闭环） | Independent Code Reviewer (`f0acc718-f58e-4295-807b-6e6ef3154d02`) + 打包/合约自动化验证 | `1604d18840257a3ad7126b92d5c4f8a384e3771c` | `pass` | 本地核验 `build-desktop-archives.py`、`build-windows-archives.py`、`packaging/desktop/layout.mjs`、`packaging/windows/layout.mjs`、`test_desktop_packaging.py` + `test_windows_packaging_pipeline.py`（20/20 passed）、`desktop-update-publication.test.ts`（4 passed / 1 Windows-only skipped）及 CI 作用域触发（`desktop`, `package_win`, `package_node`, `windows_smoke`）；本机为 macOS 无法本地执行 Windows `csc.exe`/Win32 进程树，实机编译、`tests/integration/windows-job-runner.test.mjs` 三路孤儿孙进程回收与解包 `layout.mjs verify` 由 PR GitHub Actions `windows-2025` / `windows-2022` 自动门禁执行。 |

## Findings 与修复闭环

- **F1 (`HIGH`, `CONFIRMED` → `closed`)**：`apps/node/tests/desktop-update-publication.test.ts:69-79` 构造的模拟 `app` 归档未包含 `packages/cli-runtime/lib/WindowsJobRunner.exe`，会导致 Windows CI 运行 `layout.mjs verify` 失败。已在 `1604d1884` 补齐 `'packages/cli-runtime/lib/WindowsJobRunner.exe': 'MZ'`，并通过 Vitest 复验与独立审查者 Round 2 关闭。
- **Non-blocking note (`closed`)**：`tests/integration/windows-job-runner.test.mjs` 已在 `finally` 中兜底终止未退出测试子进程 `runner3` / `parentProc`。

## 本地验证证据

- `pnpm --filter @nano/product-contracts --filter @nano/cli-runtime --filter @nano/channels run build`：passed
- `pnpm exec vitest run packages/cli-runtime/tests/windows-job-runner.test.ts packages/cli-runtime/tests/windows-ipc-spawn-and-vault.test.ts packages/cli-runtime/tests/auth-probe-and-drivers.test.ts apps/node/tests/desktop-update-publication.test.ts`：27 passed, 1 skipped (Windows-only)
- `node --test tests/integration/windows-job-runner.test.mjs`：load/syntax passed（2 skipped on macOS，Windows CI 实机运行）
- `pytest -q tests/unit/test_desktop_packaging.py tests/unit/test_windows_packaging_pipeline.py`：20 passed
- `python3 scripts/check_source_size.py --base origin/develop`：0 blocking
- `./scripts/docs-check`：passed
- `NANO_TEST_BASE_REF=origin/develop pytest tests/contract/test_test_naming_and_size_contract.py tests/contract/test_runtime_dependency_contract.py -q`：19 passed
- `python3 scripts/check_platform_parity.py --base-ref origin/develop`：passed

## 收口

- **最终裁决**：`Approved`
- **未关闭问题**：无
- **关键旅程录屏**：不适用（纯 Windows 底层进程树回收加固，无 UI/可见界面变化）
