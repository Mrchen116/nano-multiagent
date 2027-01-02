# bugfix-1282: Windows NTFS 私有文件 ACL 收紧、媒体路径守卫与审批重启夹具修复

## Relations

- Related: `bugfix-1281-windows-compat-and-tests`, `bugfix-1210-windows-security-dacl-and-short-paths`, `feat-1265-external-channel-files`, `feat-1273-dsh-040-upgrade`
- Tracking (out of scope): Issue #1093（DSH 0.4.0-rc.2 上游 Windows 启动耗时瓶颈）

## 原始报告

> 最新的develop分支还没有在Windows上验证过，你要不要帮我去验证验证，看一下有哪些潜在的问题。我担心有一些Windows不兼容的问题。因为这两天合入了很大的代码修改。
>
> 上游瓶颈我们就不做了。你提个issue，然后加个comments。这样后面我就知道了。然后剩下的收口以及开Unit你去做吧。我要睡觉了

**Agent 范围解读**：完成 Windows 兼容性第二批中属于本仓的问题（上游 DSH 启动性能瓶颈已建 Issue #1093 留档，不在本 unit 修改）：
1. Windows 私有文件/目录的 NTFS DACL 收紧（防止 `%TEMP%`、`%LOCALAPPDATA%` 或未硬化目录中的继承 ACE 将敏感凭据/配置/下载附件暴露给 `CodexSandboxUsers` 等本地沙箱/其他用户）；
2. `apps/node/src/file-transfer.ts` 的 `readLocalMedia` 补齐 Windows 命名管道/设备路径前置校验；
3. 修复 `packages/dsh-integration/tests/codex-file-approval.test.ts` 重启后测试夹具重放旧用户动作的竞态缺陷。

## 现象 / 复现

在安装了 Codex Windows Sandbox 的 Windows x64（Node `v24.22.1`，pnpm `11.7.0`）上验证 `develop`（`8f013da75`）：

1. **Windows 私有文件与临时凭据继承 `CodexSandboxUsers` 等非授权 ACE**：
   - `icacls %LOCALAPPDATA%` 显示继承 `CodexSandboxUsers:(I)(OI)(CI)(RX)`；`icacls %TEMP%` 显示 `CodexSandboxUsers:(OI)(CI)(M)` 及另外两个沙箱 SID 的 `(OI)(CI)(M)` 权限。
   - 运行 `apps/node/tests/solo-bridge-models.test.ts`（`expectPrivateFile(inactiveCredPath / teamCredFile / teamConfigPath)`）、`apps/node/tests/file-transfer.test.ts`（`expectPrivateFile(extSaved.local_path)`）、`packages/dsh-integration/tests/thread-delegated-workers-cli.test.ts` 与 `local-worker-computer.test.ts`（`expectPrivateWindowsFile(mcp.json)`）均因检测到上述额外 Allow SID 而失败。
   - 同步核查发现 `packages/cli-runtime/src/credentials/host-credential-vault.ts`（`credentialsDir`、`vault.key`、`<hash>.enc.json`、`grants.sqlite3` 及 `%LOCALAPPDATA%\NanoAssistant\cred-tmp\...` 临时凭据文件）与 `packages/dsh-integration/src/credentials/cli-runner.ts`（临时凭据文件）同样仅依赖 POSIX `mode: 0o600 / 0o700`，在 Windows 上全部暴露给继承的 `CodexSandboxUsers`。
2. **`apps/node/src/file-transfer.ts:96` 在 Windows 缺少管道/设备路径守卫**：
   - `readLocalMedia()` 使用 `open(path, constants.O_RDONLY | constants.O_NONBLOCK)`，但在 Windows Node 24 下 `constants.O_NONBLOCK === undefined`，传入 `\\.\pipe\...` 或保留 DOS 设备名时会在 `stat()` 前阻塞 libuv 线程池。
3. **Windows `RuntimeClient.shutdown()` 退出前未释放外部 CLI worker 导致 `mcp.json` 凭据临时文件泄漏**：
   - `packages/dsh-integration/tests/thread-delegated-workers-cli.test.ts` 在通过 `expectPrivateWindowsFile(mcp.json)` 之后，在末尾 `await client.shutdown(); await closedWorker(turn3Cap);` 稳定失败（`existsSync(config) === true`）：`packages/dsh-integration/src/index.ts` 的 `shutdown` RPC 未调用 `workers.dispose()`，Windows 下 `RuntimeClient.shutdown()` 紧接着执行 `terminateRuntimeTree(pid)`（`taskkill /t /f`），绕过 Cordis `ctx.effect` 清理回调，导致含 `NANO_WORKER_THREAD_KEY` / `NANO_HOST_MCP_KEY` 的临时 `mcp.json` 永久残留在 `%TEMP%`。
4. **`packages/dsh-integration/tests/codex-file-approval.test.ts` 在 Windows 上稳定多出 4 次 `review-after` 并偶发 `skipped.txt ENOENT`（且 Test 1 在 Windows 双冷启动下超时）**：
   - 单跑 `pnpm exec vitest run packages/dsh-integration/tests/codex-file-approval.test.ts -t "uses current approval in both directions" --maxWorkers=1` 稳定失败：收到 8 条审核记录（`['review-before' x2, 'review-after' x6]`）而非预期的 4 条，且在分片负载下偶发 `ENOENT: skipped.txt`；Test 1 包含两次独立 DSH 启动与 `pwsh` 调用，30s 预算在 Windows 上触发超时。

## 根因

1. **Node.js `mode: 0o600 / 0o700` 在 Windows 上不设置 NTFS DACL（跨多个历史 unit 累积：`bugfix-1210` 仅通过 `GatewayHost.exe private-directory` 覆盖了受管连接目录，`channel-credentials.ts` 仅覆盖了 X25519 私钥）**：
   - libuv 在 Windows 上仅将 mode 的写位映射到 DOS 只读属性，完全不修改 NTFS 权限；新文件/目录直接继承父目录（`%TEMP%`、`%LOCALAPPDATA%`、用户工作区等）的 DACL。
   - **原始设计意图与不变量**：
     - 凡是以 `0o600` / `0o700` 意图创建的敏感配置文件（`atomicPrivate`、`config.yaml`、`.credentials.yaml`、`acp-worker-secrets.json`）、外部 CLI 临时 `--mcp-config` / `prompt.txt`、主机凭据保险库与临时凭据文件、以及受管下载附件，在 Windows 上必须与 POSIX `0o600`/`0o700` 语义对等：仅当前用户可读写（断继承，且不得跟随符号链接/重解析点），并且在**任何敏感字节写入磁盘之前**就完成 ACL 收紧（零 TOCTOU 暴露窗口），同时不能把 `cli-runtime` 反向耦合到 `apps/node` 或 `GatewayHost.exe`（需满足 `tests/contract/test_runtime_dependency_contract.py`）。
   - **实现约束**：使用 Windows 原生 `%SystemRoot%\System32\whoami.exe`（进程内缓存一次当前用户 SID）+ `%SystemRoot%\System32\icacls.exe <parentDir> /restore <sddlFile>`（`~25ms`，避免 PowerShell `.NET` 冷启 500ms+ 开销），置于 `@nano/cli-runtime` 供 `cli-runtime`、`dsh-integration`、`apps/node` 共用；先 `lstat` 拒绝符号链接/重解析点与根目录，再用 UTF-16LE SDDL（目录 `D:P(A;OICI;FA;;;<SID>)`、文件 `D:P(A;;FA;;;<SID>)`）单次原子替换整个 DACL，同时清除所有继承 ACE 与既有/Default-DACL 显式非所有者 ACE 且不产生临时继承暴露窗口（SDDL 临时文件写在每进程首次硬化为仅当前用户可读写的私有 scratch 目录中并在 `finally`/进程退出时清理）。对临时目录（`nano-claude-mcp-*`、`nano-cred-cli-*`、`credentials/`）在写入敏感文件前先硬化目录；对任意父目录下的原子私有文件（`atomicPrivate`、`writePrivateAtomic`、`downloadAttachment`）先以独占方式创建空临时文件、硬化文件 ACL 后再写入内容并原子重命名（NTFS 同卷重命名保留受保护 DACL）。
2. **`file-transfer.ts` 缺少 Windows 设备/管道前置校验（与 `feat-1265` / `external.ts` 同源缺口；`packages/personal-assistant/src/external.ts` 已在并行待合入的 PR #1092 `bugfix-1281-windows-compat-and-tests` 中单独修复，本 unit 故意不重复修改 `external.ts` 以避免跨 PR 冲突）**：
   - `readLocalMedia()` 假设 `O_NONBLOCK` 可阻断特殊文件打开；在 Windows 上需在 `open()` 前对原始路径及 `win32.normalize` 规范化路径同时拦截设备前缀（`\\.\`、混合斜杠变体）、非白名单 `\\?\` 命名空间与含 `.`/`..` 遍历段的 verbatim 路径、UNC `pipe`/`mailslot` 共享（含重复分隔符）及 DOS 保留设备基名，同时不误伤常规盘符、Unicode/空格路径、常规 UNC 文件与 `\\?\<Drive>:\` 长路径。
3. **`shutdown` RPC 遗漏 `LocalWorkers.dispose()`（与 Windows `terminateRuntimeTree` 强杀交互）**：
   - POSIX 上 `RuntimeClient.shutdown()` 在 `shutdown` RPC 后发送 `SIGTERM`，Cordis 会执行 `ctx.effect` 清理从而关闭外部 CLI worker 并删除 `mcp.json`；但 Windows 上 `RuntimeClient.shutdown()` 直接调用 `terminateRuntimeTree` 强杀进程树，未先在 `shutdown` RPC 中幂等调用 `workers.dispose()`，同时 `drivers.ts` 的 `rm(directory)` 未配置重试以应对 Windows 退出瞬间句柄释放延迟。
   - **原始设计意图与不变量**：`RuntimeClient.shutdown()` 返回前必须已关闭热驻留/活跃外部 CLI worker 并清理所有临时 `mcp.json`/`prompt.txt` 凭据文件，`dispose()` 幂等不与 Cordis `ctx.effect` 重复冲突。
4. **`codex-file-approval.test.ts` 重启唤醒与内存 `seen` 集合交互缺陷**：
   - 子 worker 完成一轮（`turn/end`）后会向 `root` 排入完成通知；测试在 `turn/end` 出现后立即 `client.shutdown()`，`root` 的唤醒尚未消费。下一轮 `start()` 启动新 DSH 进程时，`root` 醒来消费该完成通知；但测试夹具在新进程中的 `const seen = new Set()` 为空，`findLast(role === 'user' && 'FIXTURE_ACTION:')` 重新命中了上一条用户消息，重复下发 `delegate_worker(send)`，从而重放 `blocked-again.txt`（触发 `review-after` ×2 并与随后的 `new-revision` 触发 `assertCurrent()` `ContextRebuild` 再 ×2）以及在 Phase 4 重放 `still-blocked.txt` 提前消耗第 4 次 `turn/end`。
   - **原始设计意图与不变量**：测试夹具应对每条带 `FIXTURE_ACTION:` 的用户消息**至多执行一次**对应工具调用（跨进程重启同样幂等），不得改变任何真实审批/子 worker 行为。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 代码与安全正确性审查 | 1) `@nano/cli-runtime` 的 Windows ACL 硬化是否在所有目标路径做到零 TOCTOU（先断继承后写明文）、拒绝符号链接、兼容空格/Unicode 路径且无跨包边界违规；2) `file-transfer.ts` 路径守卫是否拦住全部 Windows 管道/设备绕过向量且不误伤正常路径；3) `codex-file-approval.test.ts` 夹具修复是否保持测试原断言强度 | `change-code-review` | 独立审查者审阅冻结 diff、核对依赖契约与全量 Windows ACL/管道/审批实测结果 |

**关键旅程录屏**: 不录；本次均为底层 NTFS ACL 安全硬化、本地文件打开守卫与测试夹具修复，不涉及任何前端/桌面可见界面改动。

## 修复

- Commit `4dde01ee5` (`fix(bugfix-1282/M1-fix): harden Windows private NTFS ACLs, media path guard, shutdown cleanup, and approval fixture`) 与审查闭环提交 `839a23789` (`fix(bugfix-1282): address code review findings with atomic SDDL restore and verbatim/UNC dot-segment guard`)：
  - **跨包 Windows NTFS 私有 ACL 原子硬化**（`packages/cli-runtime/src/windows-acl.ts` 及其导出 `packages/cli-runtime/src/index.ts`）：新增 `protectWindowsPrivateDirectory{,Sync}` 与 `protectWindowsPrivateFile{,Sync}`，通过 `%SystemRoot%\System32\whoami.exe`（进程内缓存当前用户 SID）与 `%SystemRoot%\System32\icacls.exe <parentDir> /restore <sddlFile>`（UTF-16LE 带 BOM 的 `D:P(A;OICI;FA;;;<SID>)` / `D:P(A;;FA;;;<SID>)`）单次原子替换整个 DACL，同时清除所有继承 ACE 与既有/Default-DACL 显式非所有者 ACE 且不产生临时继承暴露窗口；拒绝符号链接/NTFS junction、文件系统根目录、控制字符与错误文件类型，SDDL 临时文件写在每进程首次硬化为仅当前用户可读写的私有 scratch 目录并在 `finally`/进程退出时清理；在 `packages/cli-runtime/tests/windows-acl.test.ts` 新增跨平台单测与 Windows 真实 NTFS 回归（含空格/中文、`non-inheritable` 父目录 Default-DACL、已有目录显式 `Everyone` ACE、同卷原子重命名与 `HostCredentialVault`）。
  - **全链路接入零 TOCTOU 私有写入**：
    - `packages/cli-runtime/src/drivers/drivers.ts`：在创建 `mcp.json`/`prompt.txt` 前硬化 `nano-claude-mcp-*` 临时目录，并为目录清理补齐 Windows `rm(..., { maxRetries: 4, retryDelay: 25 })`。
    - `packages/cli-runtime/src/credentials/host-credential-vault.ts`：在 `ensurePrivateDir`、原子写入 `writePrivateAtomic`（先空文件硬化再写入并重命名）与 `nano-cred-cli-*` 临时凭据目录接入硬化。
    - `packages/dsh-integration/src/credentials/cli-runner.ts`：在写入 `credential` 文件前硬化 `nano-cred-cli-*` 临时目录。
    - `apps/node/src/lifecycle.ts`：`atomicPrivate()` 在 Windows 上先独占创建空临时文件并硬化 ACL，再写入内容、落盘并原子重命名（同时在失败时清理临时文件），覆盖 `solo-bridge.ts`（`.credentials.yaml`）、`configuration.ts`（`config.yaml` / `acp-worker-secrets.json`）及全部私有状态文件。
    - `apps/node/src/file-transfer.ts`：`downloadAttachment()` 离线与在线流式下载均先独占创建空临时文件并硬化 ACL 后再写入并重命名；新增并接入 `assertSafeLocalMediaPath()` 在 `readLocalMedia()` 的 `open()` 前拦截 Windows 设备前缀、非白名单与含 `.`/`..` 遍历段的 `\\?\` verbatim 路径、UNC `pipe`/`mailslot` 及含 `.`/`..` 的 UNC 路径与 DOS 保留设备名，并改用 `constants.O_RDONLY | (constants.O_NONBLOCK ?? 0)`；在 `apps/node/tests/file-transfer.test.ts` 新增 23 组拦截与放行回归用例及在线流式下载 `expectPrivateFile` 断言。
  - **Windows `shutdown` RPC 释放外部 CLI worker**（`packages/dsh-integration/src/local-workers/manager.ts`、`packages/dsh-integration/src/index.ts`）：抽取幂等 `LocalWorkers.dispose()`（`Promise.allSettled` 关闭所有活跃/热驻留 worker 并删除临时 `mcp.json`/`prompt.txt` 后关闭 storage domain），在 `shutdown` RPC 返回前主动调用，防止 Windows `RuntimeClient.shutdown()` 随后的 `terminateRuntimeTree` 跳过 Cordis `ctx.effect` 清理导致 `mcp.json` 泄漏。
  - **重启审批测试夹具防重放**（`packages/dsh-integration/tests/codex-file-approval.test.ts`、`packages/dsh-integration/tests/thread-delegated-workers-cli.test.ts`）：在夹具中同时检查 `options.messages` 是否已存在 `message.id + '-action'` 的历史 `tool-call`，避免跨进程重启后消费子 worker 完成通知时重复派发旧动作；同步将 Test 1 Windows 双冷启动预算调整为 `60_000` 并修复 `thread-delegated-workers-cli.test.ts` 失败诊断拼接时 `summary` 为 `undefined` 触发的 `TypeError`。

## 验证

在 Windows x64（worktree `c:\Repos\nano-multiagent\.worktrees\bugfix-1282-windows-ntfs-acl-and-approval-fixture`，Node `v24.22.1`，pnpm `11.7.0`，Python `3.12.10`）完成以下验证：

1. **构建、类型、契约与静态门禁**：
   - `pnpm build`（9/9 workspace 包）、`pnpm typecheck`（9/9 包 + `evals` + `contract-inventory`）全部通过。
   - `pnpm check:client-contracts`、`pnpm check:ios-runtime`、`pnpm inventory:contracts`（55/55 PA 测试，267/267 IM 操作，0 错误）全部通过。
   - `python scripts/docs_check.py`、`python scripts/change_unit_ids.py check`、`python scripts/check_source_size.py`（0 阻断）、`git diff --check` 全部通过。
   - `pytest tests/contract/test_runtime_dependency_contract.py`：16/17 边界与 DSH 公开导出测试通过（1 项无关失败为超长 worktree 路径命中 Windows 260 字符 MAX_PATH）。
2. **Windows NTFS ACL、媒体路径守卫与关停清理定向回归**：
   - `packages/cli-runtime/tests/windows-acl.test.ts`（3/3，含 `%TEMP%` 中文空格路径、Default-DACL 显式 ACE、已有目录 `Everyone` ACE、原子重命名与 `HostCredentialVault`）：通过。
   - `apps/node/tests/file-transfer.test.ts`（4/4，含在线/离线 `expectPrivateFile` 与 23 组 Windows 管道/设备/verbatim/UNC 遍历向量）：通过。
   - `apps/node/tests/solo-bridge-models.test.ts`（含 3 处 `expectPrivateFile`）、`apps/node/tests/bootstrap.test.ts`（3/3，配合编译后的 `GatewayHost.exe`）、`packages/dsh-integration/tests/local-worker-computer.test.ts`（`expectPrivateWindowsFile`）、`packages/dsh-integration/tests/credentials-cli-and-guard.test.ts`（5/5）：全部通过。
   - `packages/dsh-integration/tests/thread-delegated-workers-cli.test.ts`（1/1，含 `expectPrivateWindowsFile(mcp.json)` 与 `client.shutdown()` 后 `mcp.json` 彻底删除）：通过。
3. **重启审批测试回归**：
   - `packages/dsh-integration/tests/codex-file-approval.test.ts`：3/3 全部通过（此前 100% 稳定复现 8 次 `review-after` 失败，现稳定为预期的 4 次审核记录且 `skipped.txt` 正常写入）。
