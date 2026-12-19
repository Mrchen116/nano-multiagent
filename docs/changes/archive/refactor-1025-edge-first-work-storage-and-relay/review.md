# 实施与独立评审总结：`refactor-1025-edge-first-work-storage-and-relay`

- **受审版本（Reviewed HEAD）**：`7404b20a0`（基于 `origin/develop` `5b20eeaa4`）
- **Delta-Spec 核对**：`aligned`（已归并至 [docs/specs/im/agent-work.md](../../../specs/im/agent-work.md)，共 22 条需求，同步更新 [docs/specs/im/spec.md](../../../specs/im/spec.md) 与五端客户端契约生成产物）

## 独立评审结果汇总

| 评审专项 | 对应能力 | 轮次 | 判断（Verdict） | 发现统计 | 核心核验依据 |
|---|---|---|---|---|---|
| 代码、架构、契约与容量评审 | `change-code-review` | Round 2 | PASS | `0 CRITICAL / 0 WARNING` | 逐项闭环 Round 1 `C1`–`C6`、`W1`–`W4`；独立复跑 `docs_check.py`、`check_platform_parity.py`、核心与 E2E Vitest（44/44）及 4,000 Agent 逻辑/物理容量基准 |
| 真实隔离栈端到端旅程评审 | `product-journey-review` | Round 2 | PASS | `0 CRITICAL / 0 WARNING` | 独立查验 18.52s H.264 录像与 6 张互异关键帧（在线 16 KB 详情、顶部 32 KiB 截断提示、>20 轮深历史翻页、断节点离线骨架兜底、重连节点免刷新实时恢复） |
| 多端体验、文案与交互评审 | `frontend-experience-review` | Round 2 | PASS | `0 CRITICAL / 0 WARNING` | 独立核验 Web/iOS 双语参数化提示、截断提示置顶与间距样式、Web/iOS 离线→在线自动重拉逻辑与前端单测（`agent-work-offline-hints` 4/4、`presenters` 9/9、`panel` 56/56） |

## 4,000 Agent 稳态容量实测结果

在 `apps/im-server/tests/work-ring-buffer.test.ts` 中模拟真实多条目轮次（每轮包含 `turn_started` + 24 KiB `tool_end` + 含中文长正文与 `reasoning_content` 的 `assistant_message` + `message_sent` + `turn_end`，40 个 Agent × 50 轮跨越 7 天），并在 `PRAGMA wal_checkpoint(TRUNCATE); VACUUM;` 后分别核验逻辑字节与物理 SQLite 磁盘增量：

- **逻辑稳态占用**：**`56.3 KB / Agent`** → 外推 4,000 Agent = **`219.8 MB`**（严格低于 `<= 60 KB / Agent` / `<= 240 MB` 预算）
- **物理 SQLite 增量占用（含全部 B-Tree 与二级索引）**：**`114.6 KB / Agent`** → 外推 4,000 Agent = **`447.7 MB`**（远低于单台普通 Linux 服务器 1 GB 红线，较改造前全量轨迹入库下降 >98%）
- **每 Agent 主会话在 IM 侧最大保留轮数**：严格 `<= 20` 轮（保护活跃轮次、未回复私聊锚点与最新上下文用量轮次），永久微索引（回复锚点、累计用量、派工拓扑与子执行链接）跨淘汰完全保留。

## 真实隔离环境端到端旅程证据（5 段完整旅程）

- **录制环境**：Worktree 隔离 E2E 栈（`./scripts/e2e-up.sh --profile daily`，真 IM Server + 真 Node Gateway + Chromium Playwright）
- **视频证据**：`~/.cache/nano-evidence/journeys/refactor-1025/01-edge-first-online-to-offline.mp4`（H.264 `1440×900`，`18.52s`，463 帧）
- **配套清单**：`~/.cache/nano-evidence/journeys/refactor-1025/01-edge-first-online-to-offline.md`
- **6 张关键帧验证**：
  1. `01-online-work-list.png`：节点在线时展示 25 轮工作记录（`detail_source="node"`），状态栏显示“设备在线 · 助手 · 空闲”。
  2. `02-online-full-tool-detail.png`：展开第 25 轮工具调用，实时经由网关代理从节点拉取完整 16 KB 工具输出（`node-prod-1..7` 完整可见）。
  3. `03-online-truncation-hint.png`：展开第 24 轮（原始 48+ KB 输出触发节点 32 KiB 写前保护），在“结果”顶部直接显示 `内容已截断（原大小 68 KB）`，无需滚动即可看到。
  4. `04-online-deep-history.png`：在连续时间轴上翻页突破 IM 20 轮环形窗口，直接加载并展示第 5/4/3 轮直至第 1 轮历史（DOM 共 25 轮）。
  5. `05-offline-skeleton-hint.png`：仅停止隔离节点进程（保持 IM 在线），刷新进入冷离线态，无缝回退到 IM 20 轮轻量骨架并在第 25 轮显示温和提示“节点当前离线，仅展示轻量预览；节点上线后可查看完整内容”，无报错横幅、无死循环加载。
  6. `06-recovered-online-live.png`：重启节点进程且**不刷新浏览器页面**，页面感知 `offline -> online` 后自动失效离线缓存，第 25 轮离线提示消失并实时恢复完整 16 KB 节点输出。

## 评审轮次闭环记录

### Round 1 发现与修复（均已在 Round 2 独立复审验证关闭）
- **代码/架构/容量（6 CRITICAL + 4 WARNING）**：
  - `C1`：`viewOnline()` 固定路由到主会话所属节点，防止跨节点历史 `message_id` 错路由。
  - `C2`：`NodeWorkStore` 将 `delta` 下界钳位到 `0`，杜绝日志轮转或备份恢复时出现负 `canonical_seq`。
  - `C3`：`sqlite.ts` `writeTransaction` 支持 `SAVEPOINT` 可重入，`InboxStore.append()` 原子提交日志、去重与本地投影。
  - `C4 + W3`：`work-payload-bounds.ts` 保留 `detail.native_view`、`work_facts`（最多 8 条）、`title`、`payload.error`、`source_worker_id`、有界安全阀字段及 UTF-8/代理对安全预览截断。
  - `C5`：`work_sync_identities` 增加 `was_skeleton` 字段，保证骨架转分片全量重试幂等成功且继续 `409` 拦截篡改。
  - `C6`：修正 `docs/specs/im/spec.md` 条目计数、`replyTurn()` 锚点优先逻辑、非 `work_edge_relay` 旧节点兼容保护及 32 KiB E2E 断言。
  - `W1`：`pruneAgentRingBuffer()` 淘汰前补齐会话摘要字段；`slimLegacyBatch()` 分批瘦身存量超大条目。
  - `W2`：`fitTurnsWithinBudget()` 在 `timeline=combined` 1 MiB 截断时准确输出数字 `seq` 游标及 `next_turn_id`/`next_turn_seq`。
  - `W4`：4,000 Agent 基准升级为多条目真实负载并同时校验逻辑字节与物理 SQLite 文件增量。
- **产品旅程与多端 UX（3 CRITICAL + 3 WARNING）**：
  - `J1`：补全 5 段完整旅程录像、6 张互异关键帧截图与配套清单。
  - `J2`：Web（`agent-work-panel.tsx`）与 iOS（`AgentWorkView.swift`）均实现离线→在线实时自动重拉完整详情。
  - `J3`：中英文截断提示统一参数化（英文 ASCII 括号，中文全角括号），补齐双语单测。
  - `J4`：iOS `agentVisibleWorkItems` 保留离线省略/截断的空体条目，思考提示统一放入 `DisclosureGroup` 并补齐单测。
  - `J5 + J6`：Web 截断提示上移至工具结果顶部，补充 `.im-work-omission-hint` 样式间距。
- **Round 2 INFO 顺手清理**：同步补齐 `slimLegacyBatch()` SQL 豁免列表中的 `recording_degraded` / `model_fallback`，并对齐 `motivation.md` 与 `design.md` 中旧节点兼容表述。

## 自动化验证清单

- `pnpm build && pnpm typecheck`：PASS
- `pnpm run check:client-contracts && pnpm run inventory:contracts`：PASS
- Workspace Vitest（16 个文件，含全部 9 个 `apps/im-server/tests/e2e/work-*.test.ts` 与容量基准）：**75/75 PASS**
- Web 前端构建与 Vitest（`src/IM/frontend`）：**41/41 文件、447/447 用例 PASS**（含中英文截断与离线→在线恢复单测）
- Desktop Rust 单测（`apps/desktop`: `cargo test --lib`）：**85/85 PASS**
- Python 契约套件（`GITHUB_BASE_REF=develop pytest tests/contract/`）：**300/300 PASS**
- `python3 scripts/docs_check.py`：**PASS**（251 篇 Markdown、77 条必需路由）
- `python3 scripts/check_platform_parity.py --base-ref origin/develop`：**PASS**
- iOS 契约与多端核对：已更新 `AgentWorkModels.swift`、`AgentWorkView.swift` 与 `AgentWorkParityTests.swift`（本机无真机/模拟器运行环境，已完成静态与代码级对齐验证）。
