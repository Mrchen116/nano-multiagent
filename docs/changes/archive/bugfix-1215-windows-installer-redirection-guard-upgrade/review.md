# bugfix-1215: 修复 Windows 安装器覆盖升级在 RedirectionGuard 下触发 `--prepare-seed` FATAL 退出与静默无重启问题 — 独立审查记录

## 范围与版本

- 审查范围见 [fix.md](fix.md)，涵盖 `packaging/desktop/windows/CrewdenDesktop.iss`、`packaging/desktop/windows/installer-lifecycle.ps1`、`apps/desktop/src/local_node.rs`、`apps/desktop/src/local_node/publication.rs`、`apps/desktop/src/local_node/installer.rs`、`apps/desktop/src/local_node/installer_tests.rs`、`apps/desktop/src/local_node/tests.rs` 与 `tests/unit/test_desktop_packaging.py`。
- executed_base: f036f6da85d40885cb657c9a6aa5bbad88b768f1
- validated_at: eef63684f29e25458a5f3aa901a96b5780089ec2
- effective_base: f036f6da85d40885cb657c9a6aa5bbad88b768f1
- effective_through: eef63684f29e25458a5f3aa901a96b5780089ec2
- 整体结论：Approved

## 审查结果

| 审查项 | 能力 | 判断 | 证据与说明 |
|---|---|---|---|
| `packaging/desktop/windows/CrewdenDesktop.iss` 移除安装期 `--prepare-seed` 并保留安全与防并发基线 | `change-code-review`，独立审查者 `Independent Code Reviewer (bugfix-1215)` | `pass` | R1/R2 受审版本 `eef63684f29e25458a5f3aa901a96b5780089ec2`：干净移除 `PrepareToInstall` 中的 `--prepare-seed` 及废弃 `PrepareFailed` 文案，保留 Inno Setup 6.7 默认 `RedirectionGuard=yes`、`PrepareOverwriteHostArgs` 活跃更新保护及 `[InstallDelete]`/`[Files]` 策略替换；Inno Setup 6.7.3 `ISCC.exe /O-` 编译通过（0.047s） |
| `packaging/desktop/windows/installer-lifecycle.ps1` 方案 B 覆盖升级与种子失败重试烟测 | `change-code-review`，独立审查者 `Independent Code Reviewer (bugfix-1215)` | `pass` | R2 受审版本 `eef63684f29e25458a5f3aa901a96b5780089ec2`：修复 F1 后改为经 `/desktop/internal/status`（携带 `x-crewden-reload-token`）在 `try/catch` 内轮询 `seed_error`，断言 `!$failed.state.ready -and !$failed.status.ready` 且 `.desktop-active.json` 不被覆写，再经 `-UseBasicParsing` bootstrap 与 `/desktop/v1/seed/retry` 恢复就绪；PowerShell AST 解析 0 错误 |
| `apps/desktop/src/local_node/publication.rs` 缺失路径与底层 `io::Error` 诊断日志 | `change-code-review`，独立审查者 `Independent Code Reviewer (bugfix-1215)` | `pass` | R1/R2 受审版本 `eef63684f29e25458a5f3aa901a96b5780089ec2`：`ensure_staged_bundle_file` 使用 `fs::metadata` 分别校验 `node_rel_path()` 与 `ui/frontend/index.html`，保留精确路径与底层 Windows `os error N`（兼容 `classify_seed_error_for_os`），区分缺失/被拒与非普通文件；`publish_version_reports_exact_missing_file_and_os_error` 通过 |
| `apps/desktop/src/local_node/installer.rs` 与 `tests.rs` 升级助手失败恢复与句柄固定 | `change-code-review`，独立审查者 `Independent Code Reviewer (bugfix-1215)` | `pass` | R2 受审版本 `eef63684f29e25458a5f3aa901a96b5780089ec2`：修复 F2/F3 后在启动 Setup 前通过 `$null = $parent.Handle` 显式固定父进程内核句柄以杜绝 PID 复用与 `Win32Exception`，`finally` 释放 `$setup` 与 `$parent` 句柄；单测完整覆盖父进程存活、父进程在 Setup 期间被终止（`$parent.HasExited == true`）及父进程已退出（`$parent -eq $null`）三分支；`cargo test --lib local_node` 20/20、`updater` 17/17 全绿 |
| `tests/unit/test_desktop_packaging.py` 回归护栏与五端/归档门禁校对 | `change-code-review`，独立审查者 `Independent Code Reviewer (bugfix-1215)` | `aligned` | R2 受审版本 `eef63684f29e25458a5f3aa901a96b5780089ec2`：新增 `--prepare-seed`、`PrepareFailed`、`RedirectionGuard=no` 防回归断言并通过（3/3）；`check_platform_parity.py` 与 `check_change_unit_archived.py` 门禁通过；无 spec delta（与 `docs/specs/im/desktop-client.md` 一致） |

## Findings 与关闭

- **F1（Blocking，已关闭）**：R1 指出 `packaging/desktop/windows/installer-lifecycle.ps1` 轮询 `host-state.json` 的 `$s.seed_error`，但 `HostRuntimeStateFile` 不含 `seed_error` 字段会导致 Windows CI 烟测必然超时。已在 `eef63684f` 改为经 `/desktop/internal/status`（`x-crewden-reload-token`）读取 `seed_error` 并为 `Invoke-WebRequest` 补齐 `-UseBasicParsing`，R2 复核关闭。
- **F2（Medium，已关闭）**：R1 指出 PowerShell 5.1 中 `.NET Process.GetProcessById` 惰性打开句柄，若未提前读取 `.Handle` 可能在旧宿主退出后遭遇 PID 复用或未捕获 `Win32Exception`，且 `$setup` 未在 `finally` 释放。已在 `eef63684f` 通过 `$null = $parent.Handle` 显式固定句柄、包裹 `$parent.HasExited` 并在 `finally` 释放 `$setup`/`$parent`，R2 复核关闭。
- **F3（Medium，已关闭）**：R1 指出 `windows_upgrade_recovers_rolled_back_desktop_only_when_parent_host_already_exited` 未覆盖“启动时父进程存活、Setup 执行期间被停掉”的真实 `$parent.HasExited == true` 分支。已在 `eef63684f` 补充子进程存活并在假 Setup 内 `taskkill` 后非零退出的回归用例并实跑通过，R2 复核关闭。
- **F4（Low，已关闭）**：R1 指出 `fix.md` 不变量中提及助手写日志与实现不符。已在 `fix.md` 中对齐实际日志归属说明，R2 复核关闭。
- **F5（Low，已关闭）**：清理未跟踪的 `apps/desktop/gen/schemas/windows-schema.json` 并补全 `fix.md` 的 `修复` 与 `验证` 章节后归档提交。

## 流程收口

- 重要目标和关键设计覆盖：Windows Inno Setup RedirectionGuard（`ERROR_UNTRUSTED_MOUNT_POINT` / 448）导致的覆盖升级必败、发布校验吞错日志缺失及旧宿主已停后 Setup 失败静默消失三类问题全部闭环，经两轮独立审查获 `Approved`。
- 开放问题 / pending / inconclusive：无。
- 最终 delta 校对：no spec delta（沿用 `docs/specs/im/desktop-client.md` 既有 Windows 覆盖升级、启动准备页诊断重试与取消/失败不启新版契约，与 macOS 一致）。
- 版本变化后保留 / 补验的判断与依据：R2 基于最终提交 `eef63684f29e25458a5f3aa901a96b5780089ec2` 逐项复核所有 R1 Findings（F1–F4）与全量单测结果（`local_node` 20/20、`updater` 17/17、`test_desktop_packaging.py` 3/3、`ISCC.exe` 6.7.3 编译通过）。
- 关键旅程录屏：不录（Windows 安装器配置、日志诊断与升级助手修复，无新增前端交互页面）。
- 测试资源回收结果：所有临时测试目录、假 Setup/子进程与 `apps/desktop/gen/schemas/windows-schema.json` 均已清理，未残留后台进程；开发 worktree `.worktrees/bugfix-1215` 依规则保留待推送/创建 PR 及合入后清理。
- 交付范围与剩余事项：分支 `unit/bugfix-1215-windows-installer-redirection-guard-upgrade` 已在 `.worktrees/bugfix-1215` 就绪（基于 `origin/develop` `f036f6da8`），待推送并提 PR 至 `develop` 触发远端 Windows 候选用例（含 `installer-lifecycle.ps1`）验收。
