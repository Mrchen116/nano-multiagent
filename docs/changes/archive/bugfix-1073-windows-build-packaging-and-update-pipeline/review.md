# bugfix-1073-windows-build-packaging-and-update-pipeline: Review

## 范围与版本

- 变更单元文档：[fix.md](fix.md)
- Reviewed HEAD：`d99425e577adc1954d4b24f85b0204d34b63421b`（Round 1 `2ac433a950055a877ced3b885e6b2365aa9dfbe4` → Round 2 closure `d99425e577adc1954d4b24f85b0204d34b63421b`，基于 `origin/develop`）
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| A5 / B12 / B13 / Grok §16 / Q6 全部实现正确性、调用方一致性、C# 5 / Inno Setup 兼容性与回归测试 | `change-code-review`（独立 `research` subagent `fadfe446-bf9b-47b7-bb1d-7b6415cb387d`，Round 1 `2ac433a95` → Round 2 closure `d99425e57`） | `pass` | `apps/im-server/package.json` 跨平台复制 `lib/schema.sql` 构建通过；`resolveTarBin` 与 `build-windows-installer.ps1` 统一解析 `System32\tar.exe`；`publish-desktop-release.py` `replace_with_retry` 指数退避重试覆盖 `PermissionError`；`update-worker.ts` 切换流式 `sha256File` 与 `curl` 超时保护并与 `Package.cs` `PrepareMutexTimeout`（5 min < 15 min）对齐且完成安全旧产物清理；`desktop_archive_graph.py` 支持 `\\?\` 扩展路径与 `onerror`/`os.stat` 显式报错；全部 C# 与生成器消除单字符 `.Split('x')` 且 `generate-client-contracts.ts --check` 通过；`Crewden.iss` 与 `Launcher.cs` 完成锁序保护、窗口关闭、计划任务删除与 junction 安全卸载且保留 `.nanoassistant` 与 Desktop 接管连接；`src/IM/frontend/package.json` 未修改。限制：本机为 macOS，Windows 原生 `csc.exe`/`ISCC.exe` 编译与真实 Windows 卸载/长路径/文件锁运行态需在 Windows CI runner 上实测验证。 |
| 契约与规格变更校对（Delta Spec） | `change-code-review`（独立 `research` subagent `fadfe446-bf9b-47b7-bb1d-7b6415cb387d`） | `no spec delta` | 仅涉及构建脚本、打包器、更新流水线及 Windows 独立安装器卸载加固，不涉及共享业务契约或五端产品交互规格变化。 |

## Findings 与关闭

无存活阻塞或未关闭 findings（Round 1 发现的 3 项问题均已在 `d99425e57` 修复并由同一独立审查者复验关闭）：

- **F1**（`HIGH` | `CONFIRMED` | `closed`）：`packaging/windows/Launcher.cs` `Uninstall()` 原先在获取 `PrepareMutexName()` 前就停止网关并删除快捷方式和协议注册表项，且未先关闭 `%LOCALAPPDATA%\Crewden\installers\<hash>\Crewden.exe` 窗口，若并发更新或文件锁导致卸载中止会残留半卸载状态。修复：改为先获取 `PrepareMutexName()` 并检查无运行中的 `-Update` 任务，先调用 `CloseInstalledLaunchers()` 关闭安装目录下的 `Crewden.exe` 窗口，最后在停止网关、删除计划任务与清理安装目录全部成功后才移除 `Crewden.lnk` 与 `HKCU\Software\Classes\crewden`；已补充顺序断言单测并经 closure 复验关闭。
- **F2**（`MEDIUM` | `CONFIRMED` | `closed`）：`packaging/windows/Launcher.cs` `Uninstall()` 仅执行 `autostart-off` 与 `stop`，会遗留指向已删除 `GatewayHost.exe` 的 `Crewden-Gateway-<hash>` Windows 计划任务。修复：新增 `GatewayTaskKey()` 与 `DeleteScheduledTask()`（对齐 `GatewayHost.cs` 与 `DesktopGatewayHost.cs`），卸载时删除对应独立连接的 `Crewden-Gateway-<hash>` 与 `-Update` 计划任务；已补充单测并经 closure 复验关闭。
- **F3**（`LOW` | `CONFIRMED` | `closed`）：`packaging/windows/Launcher.cs` `Main()` 扩展 `unattended` 后导致 `else if (args.Length == 3 && unattended)` 误将 3 参数的 `uninstall` 路由到 `prepare`。修复：显式收窄为 `else if (args.Length == 3 && args[0] == "prepare")`；已补充单测并经 closure 复验关闭。

## 验证记录

- `pnpm exec tsx scripts/generate-client-contracts.ts --check`：通过
- `pnpm --filter @nano/im-server... build && pnpm --filter @nano/node... build`：通过（确认生成 `apps/im-server/lib/schema.sql`）
- `python3 -m pytest -q tests/unit/test_desktop_packaging.py tests/unit/test_desktop_release_publication.py tests/unit/test_windows_packaging_pipeline.py tests/contract/test_client_contract_parity.py`：全部通过
- `node --test tests/integration/release-im-image.test.mjs`：4/4 通过
- `pnpm exec vitest run apps/node/tests/update-worker-pipeline.test.ts apps/node/tests/node-release.test.ts apps/node/tests/node-updater.test.ts apps/node/tests/update-process.test.ts apps/node/tests/desktop-update-publication.test.ts`：5/5 文件通过（35 passed，1 Windows-only skipped）

## 流程收口

- 重要目标和关键设计覆盖：已完整覆盖 A5、B12、B13、Grok §16 `.Split` 与 Q6 `Crewden.iss` 独立安装器卸载全部 5 项范围，且严格未触碰 `src/IM/frontend/package.json`。
- 开放问题：无
- 最终 delta 校对：无 spec delta（`no spec delta`）。
- 交付范围与剩余事项：执行 5 项仓库门禁检查通过后，推送分支 `unit/bugfix-1073-windows-build-packaging-and-update-pipeline` 并创建目标为 `develop` 的 PR（不合入、不删除 worktree）。
