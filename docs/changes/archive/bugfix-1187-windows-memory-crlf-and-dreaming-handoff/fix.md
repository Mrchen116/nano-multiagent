# bugfix-1187: 修复 Memory Git CRLF 冲突、临时读失败哈希过期、冷切 Harness 伪造 Dreaming 完成与路径健壮性问题

## Relations

- Related: `bugfix-1104-windows-dreaming`, `feat-785-pa-proactivity`

## 原始报告

> 汇总自外部报告（W-21、08、16）与全仓 Windows 扫描（P1-9(cli-dreaming)、P1-10、P2-13(atomic-write)、P2-16(memory-index)、P2-17(event-ledger)、P3-4(dreaming-sources)、P3-5(pending-context)）：
> - W-21 / P1-10：Windows 默认 `core.autocrlf=true` 下，`MemoryDocuments` 未固定仓库级及命令级 `core.autocrlf=false`，导致 `observeBatch()` 原始字节哈希与 `git show` blob 不一致（`versionRecorded: false`）触发最多三轮额外 LLM 修复，`rollbackBatch` / `git status` 误判脏树。
> - 08：`MemoryDocuments.versions()` 先 `this.dirty.delete(path)` 再读文件，遇临时 `EBUSY` 读失败后未重新标脏，后续查询永久返回旧哈希。
> - 16：睡眠错过 03:00 Dreaming 后首次切换 Harness（DSH↔CLI），冷目标先用 `cycleSlotKey(now)` 伪造当晚已完成周期再与来源做 `max merge`，导致跳过合盖补跑并提前把 `nightlyStatus.completed` 标为 `true`。
> - P1-9 / P2-13 / P2-16 / P2-17 / P3-4 / P3-5：`cli-dreaming-runner.ts` `finally` 无重试 `rmSync`、`atomic-write.ts` 缺 Windows `rename` 锁重试、`memory-index.ts` 大小写敏感 `real === abs`、`event-ledger.ts` `exportTranscript` 未清洗 Windows 非法字符 `:`、`dreaming-sources.ts` 附件名仅按 `/` 拆分、`pending-context.ts` 保护路径大小写敏感。

## 现象 / 复现

1. **CRLF 破坏 Memory 版本验收**：在 `core.autocrlf=true` 环境中向记忆库写入 CRLF Markdown 并经 Git 提交后，`git status` 干净但 `observeBatch()` 返回 `saved: true, versionRecorded: false`；`recordVersion()` 写入 CRLF blob 后 `git status` 持续报 `M <file>`。
2. **临时读失败令哈希永久过时**：文件变更触发 watcher 标脏后，若首次 `versions()` 读该文件抛 `EBUSY`，错误返回后 `dirty` 已被删；即使锁释放，后续 `versions()` 仍返回旧哈希。
3. **冷切 Harness 伪造当晚 Dreaming 完成**：04:00 UTC 醒来（来源 `lastCompletedCycle=12/25`、`lastSuccessAutomatic=12/25 03:05`），首次切换到从未跑过 Dreaming 的目标引擎（CLI 或 DSH），目标导出 `lastCompletedCycle=12/26` 且 `nightlyStatus.completed=true`，下次调度推迟至 `12/27 03:00`。
4. **Windows 路径与锁清理问题**：大写子目录（如 `Entities/`）漏入 `_index.md`；`exportTranscript('global:agent-1')` 在 Windows 含 `:` 字符触发非法路径/ADS；`atomicWrite` / `stageRoot` 清理遇 Defender 锁失败；Windows 附件路径整串泄露进 Dreaming 摘要；`pending-context` 大小写不同的保护路径被误清。

## 根因

1. `MemoryDocuments`（`packages/cli-runtime/src/knowledge/memory-documents.ts`）未在 `command()` 与 `open()`（新仓 + 既有旧仓）固定 `core.autocrlf=false` 与 `.git/info/attributes`（`* -text`），受宿主全局或环境变量 Git 配置污染。
2. `MemoryDocuments.versions()` 在 I/O 读取前移除 `this.dirty` 标记，非 `ENOENT` 异常未回补脏集合。
3. `cli-main-runtime.ts`（`importDreamingHandoff`）与 `dreaming.ts`（`owner()`/`importHandoff`）把无持久化状态的冷目标引擎当成第 0 天新建 Agent，先合成 `lastCompletedCycle = cycleSlotKey(now)` 再执行 `laterDateKey` 合并，破坏了 `feat-785-pa-proactivity/spec.md:47` 的合盖补跑不变量。
4. `memory-index.ts`、`atomic-write.ts`、`cli-dreaming-runner.ts`、`event-ledger.ts`、`dreaming-sources.ts`、`pending-context.ts` 分别缺少 Windows 大小写归一、瞬时锁重试、非法文件名清洗或反斜杠分隔处理。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 代码与回归审查 | Git `core.autocrlf=false` 与 `* -text` 固定、临时读失败脏标记保留、双向冷切 Harness 不伪造当晚完成（同时保留全新 Agent 首日初始化、热目标 max-merge 与并发安全不变量）以及路径/锁修补是否正确 | `change-code-review` | 冻结提交 diff + `cli-runtime` & `dsh-integration` 新增与既有单测 |

**关键旅程录屏**: 不录（纯记忆库、Dreaming 调度与账本底层修复，无 UI 改动）。

## 修复

- 提交：`ea3df42a3`、`7fccf190f`
- `packages/cli-runtime/src/knowledge/memory-documents.ts`：
  - 新增 `pinExactLineEndings()`：在新建与打开既有可写记忆仓时设置仓库级 `core.autocrlf=false` 并写入 `.git/info/attributes` 的 `* -text`，同时所有 `git` 命令附带 `-c core.autocrlf=false`，彻底隔离 Windows 全局/环境变量 `core.autocrlf=true`；
  - `versions()` 遇非 `ENOENT` 读错误（如 `EBUSY`）时将 `path` 重新写回 `this.dirty`，确保锁释放后下次查询即时更新哈希。
- `packages/cli-runtime/src/knowledge/dreaming-schedule.ts`、`packages/cli-runtime/src/runtime/cli-main-runtime.ts`、`packages/dsh-integration/src/knowledge/dreaming.ts`：
  - 合并上游 `origin/develop`（PR #975 / `bugfix-1186`）已落地的 `combineDreamingHandoffs` + `resolveInitialDreamingCycles` 实现，保留冷切 Harness 不伪造当日完成、持久化后再清理磁盘交接文件与首日/热切不变量，并在本仓回归测试中保持完整覆盖。
- `packages/cli-runtime/src/knowledge/cli-dreaming-runner.ts`、`memory-index.ts`、`atomic-write.ts`、`packages/cli-runtime/src/ledger/event-ledger.ts`、`dreaming-sources.ts`、`pending-context.ts`：
  - `cli-dreaming-runner.ts` `removeStage` 加 `maxRetries: 6, retryDelay: 50` 容忍退出句柄释放延迟；
  - `memory-index.ts` 改用 `sameCanonicalPath(real, abs)` 修复 Windows 目录大小写漏索引；
  - `atomic-write.ts` 增加 Windows `rename` 瞬时锁重试与 `.tmp` 重试清理；
  - `event-ledger.ts` `exportTranscript()` 清洗 Windows 非法字符与保留设备名；
  - `dreaming-sources.ts` `summarizeAttachments()` 同时按 `/` 与 `\` 拆分路径；
  - `pending-context.ts` `InboxMediaStaging.cleanup()` 在 `win32` 上对 `protectedPaths` 做大小写归一化。

## 验证

- **新增回归测试**：
  - `packages/cli-runtime/tests/windows-memory-crlf-and-handoff.test.ts`（4 tests）：在 `GIT_CONFIG_COUNT=1 core.autocrlf=true` 环境下验证新旧记忆仓 CRLF 提交与回滚 `versionRecorded: true` / `repositoryIssues: []`；`chmod 0o000` 临时读失败后释放锁 `versions()` 立即返回新哈希；CLI 冷切 `importDreamingHandoff` 与 `lastConsolidatedCycle`-only 不伪造当日完成；`exportTranscript('global:agent-1' / 'CON')` 与 Windows 路径附件摘要清洗。
  - `packages/dsh-integration/tests/windows-cold-dreaming-handoff.test.ts`（1 test，4 场景）：覆盖 DSH 冷目标 `importHandoff`、磁盘 `dreaming-handoff.json`、热目标 `max`-merge 保留以及并发冷 `Promise.all([importHandoff, importHandoff])`。
- **既有回归与类型/契约校验**：
  - `packages/dsh-integration/tests/memory-documents.test.ts`（18/18）、`dreaming-prelaunch-and-handoff.test.ts`（3/3）、`packages/cli-runtime/tests/windows-memory-and-realpath.test.ts`（3/3）、`apps/node/tests/dreaming-hotswitch-handoff.test.ts`（2/2）及 8 组关联 Dreaming/Memory 回归测试全部通过；
  - `@nano/cli-runtime` & `@nano/dsh-integration` build + typecheck、`scripts/check_source_size.py`（阻断 0 份）、`test_test_naming_and_size_contract.py`、`test_runtime_dependency_contract.py`（17/17）、`scripts/docs-check`、`scripts/check_change_unit_archived.py` 全部通过。
