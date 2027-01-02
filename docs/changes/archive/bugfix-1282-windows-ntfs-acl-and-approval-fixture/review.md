# bugfix-1282-windows-ntfs-acl-and-approval-fixture: Review

## 范围与版本

- 本次问题与需求/设计位置：`docs/changes/archive/bugfix-1282-windows-ntfs-acl-and-approval-fixture/fix.md`
- 实际 `executed_base` / `validated_at`：`8f013da7588854c0e7a53f30f634b2d4fce7799b` / `839a23789632510dd6f36a1b0c8b3ea1a4d85f8c`
- 最终 `effective_base` / `effective_through` 与保留依据：`8f013da7588854c0e7a53f30f634b2d4fce7799b` / `839a23789632510dd6f36a1b0c8b3ea1a4d85f8c`（归档提交仅回填 `fix.md`、新增本 `review.md` 并将目录移至 `archive/`，无产品或测试代码增量，沿用独立审查在 `839a23789632510dd6f36a1b0c8b3ea1a4d85f8c` 的最终结论）
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| Windows NTFS ACL 原子硬化是否做到零 TOCTOU、清除继承与显式非所有者 ACE、拒绝符号链接/junction/根目录、兼容特殊字符且符合跨包依赖红线 | `change-code-review`，独立子代理 `b68ed50b-4dc2-4b7b-bb08-e4e9c2d21f2e`，full + closure/patch 复审 | pass | 独立在 Windows NTFS 实测 `icacls /restore` SDDL 原子替换：覆盖中文/空格/`()`/`&`/`%TEMP%`/`;`/`,` 路径、非继承父目录 Default-DACL（剥离 `Administrators`/`SYSTEM`/`LogonSessionId`）、已有目录显式 `Everyone:(OI)(CI)(R)` 与子文件传播、拒绝 `C:\` 与符号链接/NTFS junction、缺失目标以 exit 2 fail-closed；核对全部 5 处调用点零 TOCTOU 与临时文件清理、`windows-acl.test.ts`（3/3）及 `test_runtime_dependency_contract.py` 边界测试（16/17）。限制：未在 Linux/macOS 宿主实跑，非 Windows no-op 路径由单测与源码核对 |
| `apps/node/src/file-transfer.ts` 的 `assertSafeLocalMediaPath` 是否拦住全部 Windows 管道/设备/verbatim/UNC 遍历向量且不误伤正常路径 | `change-code-review`，独立子代理 `b68ed50b-4dc2-4b7b-bb08-e4e9c2d21f2e`，full + closure/patch 复审 | pass | 独立在活体 Windows 命名管道（`net.createServer()`）实测：首轮发现的 8 个 `\\?\` / `//?/` 点段遍历绕过加上 `\\localhost\share\..\pipe\...` 与 `C:\temp\foo\..\CON` 全部在 `open()` 前拦截，正常盘符/UNC/verbatim 长路径与普通相对父段均放行；`file-transfer.test.ts`（4/4）通过 |
| Windows `shutdown` RPC 释放 `LocalWorkers.dispose()` 与 `codex-file-approval` 重启夹具修复是否安全、幂等且未削弱断言 | `change-code-review`，独立子代理 `b68ed50b-4dc2-4b7b-bb08-e4e9c2d21f2e`，full + closure/patch 复审 | pass | 核对 `LocalWorkers.dispose()` 幂等缓存与 `Promise.allSettled` 容错、`shutdown` RPC 调用顺序、`CliProcess.terminate()` 等待 `onCleanup` 删除 `mcp.json`，以及 `alreadyExecuted` 检查 `message.id + '-action'` 不影响新提交断言；独立实跑 `thread-delegated-workers-cli.test.ts`（1/1）与 `codex-file-approval.test.ts`（3/3）全部通过 |

## Findings 与关闭

- **F1（Blocking / High，CONFIRMED）**：`apps/node/src/file-transfer.ts:38-89` — 首轮独立审查在活体 Windows 命名管道上复现了 8 个 `\\?\` / `//?/` 点段遍历绕过路径（如 `\\?\C:\..\pipe\<name>`、`\\?\UNC\localhost\share\..\pipe\<name>`），绕过前缀检查后直接打开活体命名管道。
  - **Resolution**：提交 `839a23789` 新增 `checkWindowsCandidatePath()` 对原始与 `win32.normalize` 路径双检，明确拒绝 verbatim `\\?\` / `//?/` 与 UNC 路径中的 `.` / `..` 段，并在 `apps/node/tests/file-transfer.test.ts` 补齐 10 组回归用例。
  - **独立关闭依据**：独立审查者在 `839a23789` 上对活体命名管道复测全部 10 组攻击向量均在 `open()` 前拦截且正常路径放行，`file-transfer.test.ts` 4/4 通过，标记 F1 为 `closed`。
- **F2（Blocking / Medium，CONFIRMED）**：`packages/cli-runtime/src/windows-acl.ts:106-213` — 首轮 `icacls /inheritance:r /grant:r *<SID>` 仅移除继承 ACE，在非继承父目录（Windows Default DACL 写入显式 `Administrators`/`SYSTEM`/`LogonSessionId`）或已有目录存在显式 `Everyone` ACE 时会残留非所有者权限。
  - **Resolution**：提交 `839a23789` 改为单次原子 `icacls <parentDir> /restore <sddlFile>`（UTF-16LE 带 BOM 的 `D:P(A;OICI;FA;;;<SID>)` / `D:P(A;;FA;;;<SID>)`），SDDL 文件写入每进程首次硬化为仅当前用户可读写的私有 scratch 目录并随用随删，在 `packages/cli-runtime/tests/windows-acl.test.ts` 补齐两条活体 Windows 回归。
  - **独立关闭依据**：独立审查者在 `839a23789` 上实测非继承父目录 Default-DACL、已有目录显式 `Everyone` ACE 及子文件传播、特殊字符与 fail-closed 行为全部符合仅当前用户 `FullControl` 不变量，`windows-acl.test.ts` 3/3 通过，标记 F2 为 `closed`。
- **F3（Blocking / Medium，CONFIRMED）**：`packages/personal-assistant/src/external.ts:670,719` — 同源的外部通道出站媒体 `open()` 在当前 `origin/develop` 基线上仍无 Windows 管道守卫。
  - **Resolution**：提交 `839a23789` 在 `fix.md` 明确说明 `external.ts` 已在并行待合入 PR #1092（`bugfix-1281-windows-compat-and-tests`）修复，本 unit 故意不重复修改以避免跨 PR 冲突。
  - **独立关闭依据**：独立审查者核对 `fix.md` 范围界定与并行 PR 归属，标记 F3 为 `closed`。
- **非阻塞维护建议**：`packages/dsh-integration/src/local-workers/manager.ts:404` `LocalWorkers.dispose()` 改用 `Promise.allSettled` 避免单个 worker 关停超时跳过 `this.domain.close()`，已在 `839a23789` 采纳并复核。

## 流程收口

- 重要目标和关键设计覆盖：Windows NTFS 私有 ACL 零 TOCTOU 硬化、`file-transfer.ts` Windows 管道/设备路径守卫、Windows `shutdown` RPC 外部 CLI worker `mcp.json` 清理修复、以及 `codex-file-approval` 重启夹具修复均已覆盖并验证通过。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：no spec delta（不改变用户可见协议或跨端交互契约，仅修补 Windows 安全边界、关停清理与测试夹具）。
- 版本变化后保留 / 补验的判断与依据：首轮审查 `4dde01ee5` 后经一轮闭环提交 `839a23789`，F1/F2/F3 均已由独立审查者实测关闭，未改动文件沿用 `4dde01ee5` 独立与全量回归证据，并在归档前复跑全量 `pnpm typecheck` 与全部仓库脚本门禁。
- 关键旅程录屏（适用时）：不适用；本 unit 不涉及任何前端/桌面可见界面改动。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：临时编译的 `GatewayHost.exe` 等辅助二进制已删除，无残留测试进程或临时目录；开发 worktree `.worktrees/bugfix-1282-windows-ntfs-acl-and-approval-fixture` 按规则保留至 PR 合入后清理（owner: 后续合并/收尾 Agent，触发条件: PR 合入 `develop`）。
- 交付范围与剩余事项：分支 `unit/bugfix-1282-windows-ntfs-acl-and-approval-fixture` 归档完成后推送远端并向 `develop` 发起 PR；上游 DSH 0.4.0-rc.2 Windows 启动耗时已按用户指令单建 Issue #1093 留档，不在本 unit 范围。
