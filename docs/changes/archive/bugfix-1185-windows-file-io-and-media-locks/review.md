# bugfix-1185: 修复 Windows 文件流未捕获错误、关闭竞态、锁重试与技能迁移半成品问题 — 审查记录

- **Change Unit**: `bugfix-1185-windows-file-io-and-media-locks` (Bugfix lite)
- **Executed Base**: `9cda078913626f8c582152f65d5eca0e7c8f5a9a`
- **Pre-Fix Reviewed HEAD**: `08affa3bdbdf82627087e26fc874ebe981eb4cfe`
- **Reviewed HEAD (`validated_at`)**: `14fcdf8b59ed840991ee2b081eaee5e84f1a6e85`
- **Reviewer**: Independent Code Reviewer (`change-code-review`, subagent `656588fd-0fbf-4cdf-8d3f-9c6c154271cb`)
- **Overall Verdict**: `Approved`

## 审查结果表

| 维度 | 判断 | 依据 |
|---|---|---|
| 正确性与根因修复 | pass | `WriteStream` 持续 `'error'` 监听与直接 `once('close')` 等待、`renameWithRetry`/`unlinkWithRetry`、`media.ts` 内层 `finally` 配额回滚、`agent-home-migration.ts` 原子暂存与 `verbatimSymlinks: true`、`evictStaleLockDir` 先改名再删 owner、`model-probe.ts` `terminateRuntimeTree`、`configuration.ts` 删除重试、`install.ts` LF 归一化与 `resolveWindowsSystemRoot` 均直指根因且无越界 |
| 需求覆盖（`fix.md`） | pass | 覆盖 `fix.md` 所列全部问题（06、09、P1-7、P2-9/10/11/12/19/20）并已回填修复与验证记录 |
| 并发与错误恢复 | pass | 错误路径下不再因 `events.once(..., 'close')` 提前 reject 导致未关句柄竞态；`evictStaleLockDir` 失败时保留 owner 元数据；临时文件 unlink 失败不阻断 DB/配额/槽位回滚 |
| 架构与依赖边界 | pass | `tests/contract/test_runtime_dependency_contract.py` 17/17 通过，`@nano/node` 与 `@nano/im-server` typecheck 全过 |
| 回归测试质量 | pass | 新增 `windows-file-io-and-migration.test.ts` 与 `windows-media-and-install.test.ts` 覆盖真实流写错、延迟 `_destroy` 关闭顺序、只读目录 `EACCES` 回滚、多段保留设备名、中断技能迁移恢复与相对软链保留、死锁驱逐失败保留 owner 及 CRLF 归一化 |
| 契约 Delta 对齐 | no spec delta | Bugfix lite 内部健壮性修复，无外部协议/契约 delta |

## 审查发现处置

- `[HIGH][F1]` `apps/node/src/file-transfer.ts:397` & `apps/im-server/src/media.ts:525`：`events.once(output, 'close').catch(() => {})` 遇 `'error'` 提前 resolve，导致清理竞态。已在 `14fcdf8b5` 替换为直接监听 `output.once('close', ...)` 的 `Promise<void>`，复验关闭（**closed**）。
- `[MEDIUM][F2]` `apps/im-server/tests/windows-media-and-install.test.ts`：缺少 `media.ts` 慢上传写错与回滚的端到端测试。已在 `14fcdf8b5` 补齐真实 `registerMediaRoutes` 隔离进程测试（含延迟 `_destroy` 与只读目录 `EACCES`），复验关闭（**closed**）。
- `[MEDIUM][F3]` `apps/node/tests/windows-file-io-and-migration.test.ts`：测试入参缺 `nodeHome`/`signal` 且直接引入 `../lib/`。已在 `14fcdf8b5` 补齐合法类型入参并改用 `node --import tsx` 直测 `../src/file-transfer.ts`，连同 5 条维护建议一并关闭（**closed**）。

## 流程收口

- **总评**: `Approved`
- **开放问题**: 无
