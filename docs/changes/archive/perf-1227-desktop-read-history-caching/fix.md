# perf-1227 桌面端阅读历史缓存反复滚动去重与磁盘索引优化

## Relations

- Related: refactor-991-desktop-history

## 原始报告

- 性能审计项 **R2-P07**：桌面端在同一聊天窗口内反复上下滚动阅读历史消息（含长回复与离线本地缓存消息）时，持续触发重复的远端历史校验请求（`reconcileReadHistory`）、本地历史状态查询以及桌面端 Rust `.chat` 全文件扫描、重写与 `sync_all()` 刷盘。

## 现象 / 复现

- **在线消息反复滚动**：在同一会话内将一条长消息滚出视口再滚回视口 20 次，累计触发 21 次远端 `verify()`（`reconcileReadHistory`）+ 21 次本地 `write(action: "read")` + 22 次 `reader.state()`。
- **离线本地消息反复滚动**：带有 `data-history-local` 的本地历史消息每次滚出再滚入都会重复触发 `session.touch(...)` 与 `reader.state()` 刷新。
- **Rust 本地存储写放大与目录重扫**：每次 `Store::state()` / `Store::apply_ready()` 都会 `read_dir` 并重开全部（最多 20 个）`.chat` 文件读取 header；每次 `Action::Read` 或 `Action::Touch` 即使目标会话已是最新、内容与 `seen` 相对顺序均未变化，仍递增 `clock` 并全量重写临时文件、调用 `file.sync_all()` 与原子重命名。

## 根因

1. `src/IM/frontend/src/features/chat/desktop-history-view.tsx` 的 `IntersectionObserver` 在元素离开视口时无条件执行 `admissions.delete(id)` 与 `touched.delete(id)`，误清除了已完成（`"done"`）和在途 `Promise` 的记录，导致每次重新进入视口都被当作全新未采集消息处理。
2. `src/IM/frontend/src/features/chat/desktop-history-session.ts` 的 `saveVisible()` 未按已缓存目录与本会话内容指纹过滤未变化的消息；`write()` 在 `finally` 中对无目录摘要变化的 `Action::Touch` 仍无条件触发全量 `refresh()`。
3. `apps/desktop/src/read_history.rs` 的 `Store` 缺少内存目录索引缓存，且 `apply_ready()` 对幂等的 `Action::Read` 与 `Action::Touch` 缺少 no-op 短路判断，导致无实质状态变化时仍反复扫目录、读全量正文并全文件重写刷盘。

## 多端说明

Platform-Parity-Exempt: 仅优化桌面端（macOS/Windows）本地离线阅读历史缓存去重与 Rust 磁盘索引性能，Web 浏览器端与原生 iOS 不使用 DesktopHistoryProvider/read_history 本地文件缓存

## 本次审查安排

- 独立代码自查与回归核验：核对 `origin/develop...HEAD` 完整 diff、前端视口去重/失败恢复/内容更新/撤权边界、Rust 内存索引失效与 `Read`/`Touch` 幂等短路条件（32MB / 20 chats / 50 rows / LRU 顺序 / 崩溃恢复），并运行全套 Rust `read_history` 与前端 `desktop-history*` / 关联测试及仓库门禁。

## 修复

- **前端视口与会话去重（`src/IM/frontend/src/features/chat/desktop-history-view.tsx`, `src/IM/frontend/src/features/chat/desktop-history-session.ts`）**：
  - 元素离开视口时仅清理失败态（`admissions.get(id) === "failed"`），保留 `"done"`、`"retired"`、在途 `Promise` 与 `touched` 集合直至当前 visit 结束/会话切换/撤权；在途请求若在离屏后失败则从 `admissions` 清除，确保“失败项离屏后 `recover()` 不误重放，重新滚入可重试”的契约保持 100% 一致。
  - 为已采纳消息记录文本指纹并在 `MutationObserver` 中感知已采纳可见消息的文本变更；在 `DesktopHistorySession` 中维护按会话粒度的 `admitted` 指纹表（随 `publish`/`invalidate`/`stop`/`reconcile` 精确裁剪和清理），对已在缓存目录且标题与内容未变化的在线消息跳过重复 `verify()` 与 `read` 写盘（跨会话切回非顶部会话仅轻量 `touch` 更新 LRU），同时保证消息更新、删除事件与断网恢复时仍完整同步与撤权。
  - `write()` 针对顶部会话的 `Action::Touch` 在 `generation`、`bytes` 均未变化且远离 32MB 淘汰边界时跳过多余的 `refresh()` 往返；非顶部会话、字节/代际变化或写失败时仍执行 `refresh()`。
- **Rust 本地存储索引与幂等短路（`apps/desktop/src/read_history.rs`）**：
  - 为 `Store` 增加轻量内存目录索引缓存 `IndexCache`（缓存排序后的 `.chat` `Snapshot` 元数据、`total_size`、`max_clock` 及目录 `dir_modified`），在 `recover` / `erase` / 写入前 / 外部文件变更 / IO 异常时精确失效或重建，写入成功后原地刷新，避免 `state()` 与 `apply_ready()` 每次重扫全部 `.chat` 文件。
  - 为 `Action::Touch` 增加幂等 no-op 短路：仅当目标会话为规范文件名、严格为最近会话且目标消息 `seen` 相对顺序未变时直接返回，免除正文读取、文件重写与 `sync_all()`，完整保留跨会话与会话内 LRU 刷新语义。
  - 为 `Action::Read` 增加幂等 no-op 短路：当目标会话为规范文件名、严格为最近会话、标题/角色/revision 未变、所有有效消息已存在且元数据/正文及 `seen` 相对顺序均一致（或无有效消息）时直接返回，免除全量读写与 `sync_all()`；内容编辑（含等长字节替换）、标题变更、角色/revision 变化与撤权删除仍正常落盘与刷盘。
- **回归测试（`src/IM/frontend/src/features/chat/desktop-history-caching.test.tsx`, `apps/desktop/src/read_history_caching_tests.rs`）**：
  - 新增前端 4 组与 Rust 3 组回归用例（单文件均 ≤ 400 行），覆盖 20 次滚出滚入去重、离线 `touch` 去重与跳过多余 `state()`、失败项离屏恢复与重新滚入重试、内容更新/跨会话切换/删除事件、Rust 幂等 no-op 零重写校验、20 会话内存索引零重扫以及等长正文编辑/LRU 刷新/撤权持久化。

## 验证

- Rust 定向测试：`cargo test --lib read_history`（含 `read_history::tests::*`、`read_history::caching_tests::*`、`host_server::tests::history::*`、`solo_recovery`）16/16 通过。
- 前端定向测试：`npx vitest run src/features/chat/desktop-history-recovery.test.tsx src/features/chat/desktop-history-caching.test.tsx src/features/chat/desktop-read-history.test.tsx` 3 个文件 36/36 通过。
- 前端关联回归：`npx vitest run src/features/chat/conversation-hide.test.tsx src/features/chat/components/scroll-anchoring-regression.test.tsx src/features/navigation/in-app-im-link-integration.test.tsx` 3 个文件 15/15 通过。
- 前端类型检查：`npx tsc -b` 通过（0 errors）。
- 仓库门禁：`python scripts/docs_check.py`、`python scripts/check_change_unit_archived.py --base origin/develop`、`python scripts/check_platform_parity.py --base origin/develop` 全部通过。
