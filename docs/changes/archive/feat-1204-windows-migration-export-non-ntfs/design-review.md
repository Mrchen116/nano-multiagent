# feat-1204 Gate 2 独立设计审查记录

## Round 1
- **结论**：`Issues Found`（4 CRITICAL / 3 WARNING / 2 NOTE）
- **核心修订项**：
  - `R1-C1`：`windows-private.ts` 追踪 `$createdFile`/`$createdDir`/`$succeeded`，ACL 校验失败先 `$file.Dispose()` 再清理 0 字节文件/空目录；`publishArchiveFile` 仅在非 `EEXIST` 且新建流写失败时用 `unlinkWithRetry` 清理半成品。
  - `R1-C2`：严格收窄退出码 `50`（`EACLUNSUPPORTED`），本地 NTFS/ReFS 卷的 `UnauthorizedAccessException` 保留退出码 `5`（`EACCES`）绝不静默降级；`'archive'` 通过 `Assert-PrivateAcl` 后提前 `return`，复用 `resolveWindowsSystemRoot()`。
  - `R1-C3`：明确选用选项 A 同步递增双端 `shell_protocol`（macOS `8 -> 9`，Windows `9 -> 10`）并纳入 `node-update.ts` 与 `generated_desktop_local.rs`。
  - `R1-C4`：修正《五端对齐矩阵》第 5 行为 `Node (macOS / Windows / Linux)` 且状态 `platform-exempt`。
  - `R1-W1`：将打包、暂存与三档发布抽离至新模块 `apps/im-server/src/docker-migration-archive.ts`，严守 `check_source_size.py` 800 行上限。
  - `R1-W2`：补齐只读候选回退、`outputDir` 重叠检测、共享 `tmpdir()` UID 隔离 + `lstat` 核验 + 2h 过期清理，以及档位 1 错误码精修（去 `EISDIR` 补 `ENOSYS`）。
  - `R1-W3`：修正 Runbook Rust 测试过滤为 `docker_export`，`M1` 补入 `asset_transfer.rs` 并标注新建前端单测。

## Round 2
- **基线提交**：`9ae8be8ecd1dd41327d8d332fe1bc644728fe65f`
- **结论**：`Approved`（`0 CRITICAL / 0 WARNING`）
- **核验结果**：`R1-C1`、`R1-C2`、`R1-C3`、`R1-C4`、`R1-W1`、`R1-W2`、`R1-W3` 全部 `closed`，放行进入 `M1` 实施阶段。
