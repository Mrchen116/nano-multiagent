# perf-1227-desktop-read-history-caching: Review

## 范围与版本

- 问题与修复记录：[fix.md](fix.md)
- executed_base：`origin/develop`（`b569c5311`）
- validated_at：`f06b34ac8`（初审 `d935c5ec7`，修复远端 CI `message-scroll-geometry.test.tsx` 重复消息 ID 耦合后于 `f06b34ac8` 复验）
- effective_base / effective_through：`origin/develop`（`b569c5311`） / `f06b34ac8`
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 前端视口采集去重（`desktop-history-view.tsx`）与失败项恢复/重试、内容更新、离线 `touch` 契约 | 工程审查 + Vitest 单测（`f06b34ac8`） | `pass` | `message-scroll-geometry.test.tsx`、`desktop-history-recovery.test.tsx`、`desktop-history-caching.test.tsx`、`desktop-read-history.test.tsx` 共 41/41 通过；20 次滚动仅触发 1 次 `verify` / 1 次 `read` / 1 次 `touch`，离屏失败项不误重放且重新滚入可重试，内容更新与删除事件实时生效 |
| 会话级缓存去重与无目录变化 `touch` 跳过多余 `refresh()`（`desktop-history-session.ts`） | 工程审查 + Vitest + `npm run build`（`f06b34ac8`） | `pass` | 跨会话切回已缓存会话跳过重复远端 `verify()`；顶部会话无变化 `touch` 跳过多余 `state()`，非顶部会话仍触发 `state()` 刷新；关联 chat 测试 15/15 通过且 `tsc -b && vite build` 通过 |
| Rust `Store` 内存目录索引缓存与 `Read`/`Touch` 幂等 no-op 短路（`apps/desktop/src/read_history.rs`） | 工程审查 + `cargo test --lib read_history`（`d935c5ec7`） | `pass` | 16/16 Rust 单测通过；20 次重复 `Read`/`Touch` 命中 no-op（`file_writes` 与磁盘 mtime 不变），20 会话下 20 次 `state()` 零额外目录重扫；等长正文修改、标题变更、跨会话/会话内 LRU 刷新、32MB 预算、旧文件名迁移、崩溃恢复与撤权清除全部通过 |
| 多端豁免与门禁合规（`Platform-Parity-Exempt`、测试文件 ≤400 行、归档与源码规模校验） | CI 门禁脚本本地复跑（`f06b34ac8`） | `pass` | 新增测试文件分别为 332 行与 286 行（≤400 行）；`check_change_unit_archived.py`、`check_platform_parity.py`、`check_source_size.py`（阻断 0 份）全部通过；`fix.md` 与 PR 声明非占位 `Platform-Parity-Exempt` |
| Canonical spec 一致性校对 | 架构与规格核对（`f06b34ac8`） | `no spec delta` | 本次为桌面端离线阅读历史缓存内部去重与磁盘 IO 性能优化，不改变对外 HTTP/WS 协议、淘汰配额或撤权语义 |

## Findings 与关闭

- **远端 CI 回归项关闭（`message-scroll-geometry.test.tsx`，`f06b34ac8`）**：原测试 `Probe` 的 `save-seen` 按钮连续 3 次点击固定传入同一消息 ID `["m_live"]`，依赖修复前 `DesktopHistorySession.seen()` 对已缓存同 ID 重复写盘的旧缺陷来触发 mock 宿主的 `evictIdOnNextRead = "m1"`；去重生效后第 2、3 次同 ID 调用被正确跳过，导致模拟淘汰未执行。已改为每次点击生成递增的新消息 ID（`m_live_1`/`m_live_2`/`m_live_3`），与真实新消息触发宿主淘汰一致；全套 4 个文件 41/41 通过、`npm run build` 通过。

- **审查过程中已关闭的边界核查**：
  - 在途 `Promise` 离屏后失败时：在 `settle("failed")` 检查元素是否仍可见，离屏则清理 `admissions` 记录，避免卡在 `"failed"` 导致后续重新滚入无法重试，同时保证 `recover()` 不误重放。
  - 写入失败或外部文件系统变更时：Rust `Store` 在任何磁盘变更前先失效 `IndexCache`，并在 `recover()` / `read()` 旧文件名回退 / `entries()` `NotFound` 路径确保索引自动重建，避免缓存与磁盘漂移。
  - `write(Action::Read)` 写盘后仅将实际保留在 `state.conversations` 中的消息写入 `admitted`，防止超大/被拒消息长期滞留内存去重表。
- **当前存活 Findings**：无。

## 流程收口

- 重要目标和关键修复覆盖：彻底消除桌面端反复滚动历史触发的重复远端校验、重复 `state()` 轮询与 Rust 全量目录重扫/磁盘全文件重写刷盘，同时保持所有 LRU、预算、恢复与撤权语义不变。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：`no spec delta`
- 测试资源回收结果：已清理构建生成的临时文件 `apps/desktop/gen/schemas/windows-schema.json`，worktree 仅包含本任务目标文件与归档文档；未修改主仓、未合入 PR。
- 交付范围与剩余事项：分支 `unit/perf-1227-desktop-read-history-caching` 归档至 `docs/changes/archive/perf-1227-desktop-read-history-caching/`，推送远端并创建指向 `develop` 的中文 PR 等待审阅与合入。
