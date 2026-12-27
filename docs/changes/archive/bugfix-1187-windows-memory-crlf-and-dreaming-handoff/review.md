# bugfix-1187: 修复 Memory Git CRLF 冲突、临时读失败哈希过期、冷切 Harness 伪造 Dreaming 完成与路径健壮性问题 — 审查记录

- **Change Unit**: `bugfix-1187-windows-memory-crlf-and-dreaming-handoff` (Bugfix lite)
- **Executed Base**: `9cda078913626f8c582152f65d5eca0e7c8f5a9a`
- **Effective Base**: `1c536de853a2cde84e5493cbd73b8b78c0ddcceb`（同步合入上游 PR #975 / `bugfix-1186` 后重验通过）
- **Pre-Fix Reviewed HEAD**: `ea3df42a33c3b89d350114041f3b0f4ede86adaa`
- **Reviewed HEAD (`validated_at`)**: `f41e09e1187eb0ddfec1e7b0ad1392436f235d8b`
- **Reviewer**: Independent Code Reviewer (`change-code-review`, subagent `e3a9e55d-938f-440b-beb9-07d23b10914d`)
- **Overall Verdict**: `Approved`

## 审查结果表

| 维度 | 判断 | 依据 |
|---|---|---|
| Memory Git CRLF 固定（`memory-documents.ts`） | pass | `pinExactLineEndings()`（`core.autocrlf=false` + `.git/info/attributes` `* -text`）与 `-c core.autocrlf=false` 覆盖新仓、旧仓与环境变量配置；`memory-documents.test.ts`（18/18）与新 CRLF 回归测试全部通过 |
| 临时读失败脏状态保留（`memory-documents.ts`） | pass | `versions()` 在非 `ENOENT` 异常时将 `path` 回补 `this.dirty`，不丢失其余脏路径且不破坏 `refresh()` 语义 |
| 双向冷切 Harness Dreaming 交接（`dreaming-schedule.ts`、`cli-main-runtime.ts`、`dreaming.ts`） | pass | 冷目标 `DSH -> CLI` 与 `CLI -> DSH` 均继承真实历史周期，不再伪造当日完成；保留首日空交接、热目标 max-merge、并发冷 `importHandoff` 无丢写与持久化后再清理磁盘交接文件 |
| Windows 路径、锁重试与文件名清洗 | pass | `cli-dreaming-runner.ts`、`memory-index.ts`、`atomic-write.ts`、`event-ledger.ts`、`dreaming-sources.ts`、`pending-context.ts` 均直指根因 |
| 依赖边界与类型检查 | pass | `@nano/cli-runtime` 与 `@nano/dsh-integration` `tsc --noEmit` 0 错误，`tests/contract/test_runtime_dependency_contract.py` 17/17 通过 |
| 契约 Delta 对齐 | no spec delta | Bugfix lite 内部调度与存储修复，遵循既有 `feat-785-pa-proactivity` 补跑规格，无新契约 delta |

## 审查发现处置

- `[HIGH][F1]` `packages/dsh-integration/tests/memory-documents.test.ts:275`：因 `* -text` 覆盖了旧测试的 `git config core.autocrlf true` 转换假设导致失败。已在 `7fccf190f` 显式为该单测文件写入 `windows.md text eol=crlf` 保持原始字节校验覆盖，`memory-documents.test.ts` 18/18 通过，复验关闭（**closed**）。
- `[HIGH][F2]` `packages/dsh-integration/src/knowledge/dreaming.ts:311-318`：`importHandoff()` 在 `await this.ownerState()` 期间存在并发 TOCTOU 竞态可能丢弃 `snapshot`。已在 `7fccf190f` 改为同步判断 `this.owners.has(agentId)` 并补并发冷导入测试，复验关闭（**closed**）。
- `[MEDIUM][F3]` `packages/cli-runtime/src/knowledge/dreaming-schedule.ts:320-335`：仅含 `lastConsolidatedCycle` 的快照会留空 `lastCompletedCycle`。已在 `7fccf190f` 回退 `snapshot.lastCompletedCycle || snapshot.lastConsolidatedCycle || fallbackCycle` 并补单测，复验关闭（**closed**）。
- `[LOW][F4]` `packages/dsh-integration/src/knowledge/dreaming.ts:350-362`：`readColdHandoff()` 提前删文件。已在 `7fccf190f` 改为 `table.put()` 持久化成功后再删，复验关闭（**closed**）。

## 流程收口

- **总评**: `Approved`
- **开放问题**: 无
