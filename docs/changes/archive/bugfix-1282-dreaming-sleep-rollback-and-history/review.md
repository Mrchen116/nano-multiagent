# bugfix-1282-dreaming-sleep-rollback-and-history 独立审查报告

- **受审版本**：`cdaf14a9ddcf9ff61dbbf74be0c479cd3695f9db`（初审 `a164e9d94`，基线 `origin/develop` `8f013da75`）
- **审查范围**：`packages/cli-runtime/src/{index.ts,knowledge/{sleep-inhibitor,cli-dreaming-runner,dreaming-prompts}.ts,drivers/{cli-process,acp-driver-helpers,acp-driver,drivers}.ts}`、`packages/dsh-integration/src/{descendants.ts,knowledge/{memory-source-view,dreaming-history,dreaming-agent,dreaming}.ts}` 及配套测试与 `fix.md`
- **整体结论**：Approved

## 审查结果

| 审查维度 | 判断 | 证据与说明 |
|---|---|---|
| macOS 防休眠断言与异常回滚 | pass | `createMacOsSleepInhibitor()` 引用计数、幂等释放、`unref()`、`exit` 清理与 `SIGTERM` 均无进程泄漏（实测 0 残留 `caffeinate`）；复审确认 `consolidationTurnStarted` 守卫使 `followup` 前失败不再误清既有 `partial` 脏编辑，而 `followup` 中断能干净回滚工作树 |
| `SessionHandleClosedError` 冷读兜底与 `publish` 顺序 | pass | `descendants.ts` 捕获关句柄异常回落冷持久化，同时保留 `flush() === false` 严格 fail-closed（`RpcError(-32005)`）；`dreaming.ts` 非超时路径先 `flush + dispose` 再 `notify()`，超时路径保持 `forceSettle` 所有权不变量 |
| Antigravity `session/new` 重试与话题/目录清理 | pass | `ACP_SESSION_NEW_TIMEOUT_MS=90_000` 并允许 1 次干净重启重试且响应 caller abort；`normalizeConversationTarget` 正确放行合法 `:threadId` 拒绝越界与 `external:`；复审确认 `canonicalDirKey()` 用 `realpath` + Windows 小写归一，彻底避免 symlink `agentHome` 误删活跃/近期目录；`extract` 不再写 27B 空壳 manifest |
| Dreaming 预读提示与代码契约 | pass | `dreaming-prompts.ts` 以简洁正向语气补强 `read`-before-`edit`；`test_runtime_dependency_contract.py`（17 passed）与 `test_source_file_size_contract.py`（12 passed）全绿 |
| 规范与 Delta 校对 | no spec delta | 属于 Dreaming 后台运行时容错、工作树清理与内部工具边界修复，未改变产品对外契约 |

## 历史问题闭环

1. **Finding 1（`dreaming.ts` `pruneDreamingDirectories` 未规范化 symlink 路径导致误删近期/活跃目录）**：`closed` — 已新增 `canonicalDirKey()`（`realpath` + Windows 大小写归一）并补充 symlink `config.agentHome` 回归测试。
2. **Finding 2（`dreaming-agent.ts` 在 `input()` 前置失败时误回滚前次 `partial` 脏编辑）**：`closed` — 已补充 `consolidationTurnStarted` 守卫并在 `dreaming-sleep-and-cleanup.test.ts` 验证。
3. **PR #1090 v2 复审修复（Blocking-1、Major-1~4、Minor-1~3）**：`closed` — 已拆出 `acp-session-setup.ts` 使 `acp-driver.ts <= 800` 行并通过 `check_source_size.py`；`batchStart()`/`rollbackBatch()` 精确快照并恢复本轮前预存脏文件与删除态；`forceSettle()` 在 `releaseLocks()` 前执行有界回滚；补齐 `CliDreamingRunner.dispose()`、`apps/node` 关停接线、60s watch 睡眠跳变日志与单测；将 ACP `session/new` 90s + 1 次重试收敛到 `CliDreamingRunner` 并以 `CliAckTimeoutError` 替代字符串匹配；补齐 `SleepInhibitor` 代际号与 `pruneDreamingDirectories` 的 `retired`/TOCTOU/`ENOENT` 父目录 `realpath` 保护。

## 流程收口

- **最终结论**：Approved
- **开放问题**：无
- **验证状态**：`pnpm build && pnpm typecheck`、`python3 scripts/check_source_size.py`（阻断 0 份）、合约测试（19 passed）、`change_unit_ids.py`、`docs_check.py` 及相关 Vitest 套件全部通过
