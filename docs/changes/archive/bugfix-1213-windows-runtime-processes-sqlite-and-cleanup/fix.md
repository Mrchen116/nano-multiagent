# bugfix-1213-windows-runtime-processes-sqlite-and-cleanup

## 1. 背景与问题

在 Windows 真机运行环境中，多处子进程生命周期、批处理转义、SQLite 并发锁、系统命令路径解析及文件句柄释放存在隐性缺口，容易导致参数粘连、孤儿子进程残留、`SQLITE_BUSY`、环境 `PATH` 劫持或删除/迁移目录时触发 `EBUSY` / 误报 404：

1. **BUG-W21（自定义 `.cmd`/`.bat` 尾部反斜杠转义与错误提示）**：`packages/dsh-integration/src/credentials/cli-runner.ts` 中对非标准 `.cmd`/`.bat` 的回退路径未对尾部 `\` 双写，导致形如 `D:\` 的路径在 `CommandLineToArgvW` 解析时吞掉闭合引号并与下一参数合并；拒绝引号/换行时的报错缺少可操作指引。
2. **BUG-W22（浏览器 MCP 子进程树残留与 `release()` 锁竞争）**：`packages/cli-runtime/src/computer/mcp.ts` 关闭时仅调用 `client.close()` / `transport.close()`，未在 Windows 上先终止子进程树，可能遗留孤儿 `chrome.exe`；`packages/cli-runtime/src/computer/browser.ts` 的 `release()` 未容忍 Chrome 延迟释放 `lockfile` 导致的瞬态 `EBUSY`/`EPERM`/`EACCES`/`ENOTEMPTY`。
3. **BUG-W23（Windows 孤儿子进程树）**：
   - `packages/dsh-integration/src/client.ts` 在 `shutdown()`、启动失败 `catch` 与 RPC 断连回调中仅调用裸 `process.kill('SIGTERM')`；
   - `packages/dsh-integration/src/mcp/dynamic-mcp.ts` 在 Windows 上卸载/释放 stdio MCP 挂载时未先终止子进程树；
   - `apps/node/src/model-probe.ts` 在 `abort()` 中先对父进程执行 `SIGKILL`，导致 `finally` 中的 `terminateRuntimeTree(pid)` 无法再找到已脱离父节点的孙进程，且 deadline 过期与异步 `taskkill` 间存在竞态。
4. **BUG-W24（SQLite WAL 缺失 `busy_timeout`）**：`@nano/cli-runtime` 中 4 个 SQLite WAL 数据库（`HostCredentialVault`、`HostEventLedger` 读写与只读连接、`RuntimeHandoffStore`、`HostScheduler`）均未设置 `PRAGMA busy_timeout = 5000;`。
5. **BUG-W25（裸 `'powershell.exe'` 依赖 `PATH`）**：`packages/dsh-integration/src/configuration-inspector.ts` 与 `packages/cli-runtime/src/computer/browser-connection.ts` 直接调用裸 `'powershell.exe'`（后者还缺少超时上限）。
6. **BUG-W26（`MemoryDocuments.close()` 递归 watcher 未等待关闭）**：`packages/cli-runtime/src/knowledge/memory-documents.ts` 的 `close()` 同步调用 `watcher.close()` 后立即返回，在 Windows 上紧随其后的目录删除或迁移可能命中 `EBUSY`。
7. **BUG-W30（Windows 8.3 短路径绕过、热点文件锁重试与静态资源大小写匹配）**：
   - `packages/cli-runtime/src/computer/browser.ts` 的 `uploadFile` 仅调用 `fs.promises.realpath`，在 Windows 上不展开 8.3 短路径，存在绕过 `NANO_BROWSER_PAIRING_FILE` 私有目录校验的风险；
   - `packages/dsh-integration/src/agent-deletion.ts`、`packages/cli-runtime/src/computer/browser-connection.ts`（`recordCheck`）与 `packages/cli-runtime/src/credentials/host-credential-vault.ts`（`purgeAgent`）缺少针对 Windows 瞬态文件锁的重试；
   - `apps/im-server/src/static-range.ts` 的 `resolveSafeFile` 在 Windows 上严格区分大小写比对 `realpath(candidate) !== candidate`，导致仅文件名大小写不同时误返回 404。

## 2. 根因修复方案

1. **BUG-W21（`packages/dsh-integration/src/credentials/cli-runner.ts`）**：
   - 非标准 `.cmd`/`.bat` 回退路径在加引号前双写尾部反斜杠（`value.replace(/(\\+)$/, '$1$1')`）；
   - 将拒绝 `"` / 换行 / NUL 的报错升级为可操作提示，引导用户配置原生 `.exe` 或标准 npm/pnpm CLI shim。
2. **BUG-W22（`packages/cli-runtime/src/computer/mcp.ts`、`packages/cli-runtime/src/computer/browser.ts`）**：
   - `openMcp` 在 Windows 上启动失败回滚与 `close()` 前先调用 `terminateRuntimeTree(transport.pid)` 清理整个子进程树；
   - `BrowserBackend.release()` 清理 `this.dir` 时启用 `maxRetries: 6, retryDelay: 100` 并在 Windows 上容忍 `EBUSY`/`EPERM`/`EACCES`/`ENOTEMPTY`。
3. **BUG-W23（`packages/dsh-integration/src/client.ts`、`packages/dsh-integration/src/mcp/dynamic-mcp.ts`、`apps/node/src/model-probe.ts`）**：
   - `RuntimeClient` 断连回调、`shutdown()` 与 `RuntimeSupervisor.launch()` 失败回滚在 Windows 上优先调用 `terminateRuntimeTree(pid)`（失败再退回 `SIGTERM`）；
   - `DynamicMcpService` 在 Windows 上为 `mcp_stdio` 通过轻量子进程桥记录根 PID 文件，在 `disposeAllLive`、`startLiveMount` 失败/替换、`unmount`、`purgeAgent`、`probeWithValues` 清理及 preset 作用域卸载时，先执行 `terminateRuntimeTree(pid)` 再释放 `mcpFiber` 并清理 PID 文件；
   - `probeModels` 将中断与收尾统一为单次幂等的 `terminateRuntimeTree(pid)`（失败退回 `SIGKILL`），并在 RPC 返回后补查 `expiredPhase` 消除异步 `taskkill` 竞态。
4. **BUG-W24（`host-credential-vault.ts`、`event-ledger.ts`、`handoff-store.ts`、`host-scheduler.ts`）**：
   - 为全部 4 个 `@nano/cli-runtime` SQLite WAL 数据库（含 `HostEventLedger.deletionSessionIds` 只读连接）添加 `PRAGMA busy_timeout = 5000;`。
5. **BUG-W25（`configuration-inspector.ts`、`browser-connection.ts`）**：
   - 将裸 `'powershell.exe'` 替换为 `join(process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')`，并在 `browser-connection.ts` 补齐 `timeout: 10_000`。
6. **BUG-W26（`packages/cli-runtime/src/knowledge/memory-documents.ts`）**：
   - `MemoryDocuments.close()` 显式监听并等待递归 `fs.watch` 的 `'close'` 事件（带 250ms 安全超时），并在 Windows 上追加 25ms 句柄排空等待后再 `await this.tail`。
7. **BUG-W30（`browser.ts`、`agent-deletion.ts`、`browser-connection.ts`、`host-credential-vault.ts`、`static-range.ts`）**：
   - `browser.ts` 新增并复用 `resolveBrowserUploadFile`，在 Windows 上通过 `realpath.native` 规范化路径（去除 `\\?\` 前缀并统一大小写），阻断 8.3 短路径绕过；
   - `agent-deletion.ts` 改用 `renameWithRetry` 与 `WINDOWS_RM_RETRY_OPTIONS`；`browser-connection.ts` 的 `recordCheck` 增加 Windows 锁冲突重试 rename 与 `rm` 重试；`host-credential-vault.ts` 的 `purgeAgent` 为 `rmSync` 增加 `maxRetries`/`retryDelay` 及 Windows `EBUSY`/`EPERM`/`EACCES` 退避重试；
   - `apps/im-server/src/static-range.ts` 的 `resolveSafeFile` 在 Windows 上按大小写无关比对规范化路径（仍严格拒绝任何符号链接重定向）。

## 3. 验证记录

Platform-Parity-Exempt: `apps/im-server/src/static-range.ts` 仅修复 Windows 大小写不敏感磁盘上的服务端静态文件安全路径比对，不涉及 Web / Desktop (macOS) / Desktop (Windows) / iOS 任何客户端交互或跨端协议变更。

- 回归测试：
  - `packages/dsh-integration/tests/windows-controlled-cli-shim.test.ts`（尾部反斜杠转义、可操作拒绝提示、Windows stdio MCP 进程树清理）
  - `packages/cli-runtime/tests/windows-runtime-sqlite-and-cleanup.test.ts`（4 个 SQLite WAL 库 `PRAGMA busy_timeout = 5000`、`resolveBrowserUploadFile` 8.3 短路径拦截、`MemoryDocuments.close()` 立即删除无 `EBUSY`、`recordCheck` 原子更新）
  - `apps/im-server/tests/windows-static-and-error-logging.test.ts`（`resolveSafeFile` Windows 大小写无关匹配与符号链接拦截）
  - 既有套件：`windows-cli-mcp-and-browser.test.ts`、`host-services.test.ts`、`host-scheduler.test.ts`、`windows-cli-runner-and-workflows.test.ts`、`credentials-and-dynamic-mcp.test.ts`、`model-probe.test.ts`、`supervisor.test.ts`、`memory-documents.test.ts`、`agent-deletion-native.test.ts`、`configuration-inspector-recovery.test.ts`
- 构建与门禁：`pnpm build`、`pnpm typecheck`、`python scripts/check_source_size.py`（阻断 0 份）、`pytest tests/contract/test_runtime_dependency_contract.py -q`（17 passed）。
