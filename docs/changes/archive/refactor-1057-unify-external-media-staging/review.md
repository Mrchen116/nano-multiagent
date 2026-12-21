# refactor-1057-unify-external-media-staging: Review

## 范围与版本

- 本次问题与需求/设计位置：`docs/changes/archive/refactor-1057-unify-external-media-staging/{motivation.md,design.md,design-review.md,specs/gateway/routing-delivery.md}`
- 实际 `executed_base` / `validated_at`：`773e252c16f0a97f12421c27328f0bc380b24c0d` / `93ec9f503cd99dc68eb73ac321989dd39b52b97a`
- 最终 `effective_base` / `effective_through` 与保留依据：`773e252c16f0a97f12421c27328f0bc380b24c0d` / `93ec9f503cd99dc68eb73ac321989dd39b52b97a`（受审提交之后仅新增本审查记录并归档至 `docs/changes/archive/`，无任何生产或测试代码改动，独立审查证据完整沿用）
- 整体结论：`Approved`

## 审查结果

| 审查项 / 编组 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| G1 暂存释放状态机、双端时序与跨 Agent 安全隔离审查 | `change-code-review`（`pr-reviewer-ui`，独立审查，full） | `pass` | 受审版本 `93ec9f503cd99dc68eb73ac321989dd39b52b97a`：`ExternalStore` 与 `ExternalChannels` 在 `inbound.accepted = 1 && inbound.mirror != ''` 且 `uploaded` 含合法 `/im/v1/conversations/...` URL 时将 `images.data` 置为 `zeroblob(0)`（`blob_released = 1`），同时覆盖普通/Global Agent（先准入后镜像）与 PA（先镜像后准入）两种顺序及旧库 `inbound_id IS NULL` 存量渐进回收，出站 `external:out:*` 在外发终态与影子帧 `mirrored = 1` 双端收敛后删除；`resolveAttachment(url, agentId)` 先按 `agent_id` 验权拒绝跨 Agent 访问，再分流 `staged`（保离线自治）与 `mirrored`（汇入 `apps/node/src/file-transfer.ts` 统一原生 IM HTTP 鉴权流式下载与图片读取管线，含 10 MiB/25 MiB 限额、60s 超时、文件名净化、`sha256` 与中心 403/404 撤权透传），`R1-R1` 防零字节误读已落实；`external-media-staging.test.ts`、`file-transfer.test.ts` 与契约单测（24/24）全部通过 |
| 长期契约增量核对（`corrected-delta`: `docs/specs/gateway/routing-delivery.md`） | `change-code-review`（`pr-reviewer-ui`，独立审查，full） | `aligned` | `docs/specs/gateway/routing-delivery.md` 已与审批通过的 `specs/gateway/routing-delivery.md` 精确归并（更新 `> 对齐: refactor-1057`，Requirement 数保持 27 不变），准确刻画外部通道入站附件“镜像前本地在途暂存支撑离线自治、镜像后释放本地字节并经规范 IM 地址统一走实时鉴权流式读取”的消费者保证；`docs_check.py`（260 份文档）与 `check_platform_parity.py` 全部通过 |

## Findings 与关闭

无存活 findings（0 CRITICAL, 0 WARNING）。Gate 2 `R1-R1` 防御性建议（`ExternalStore.image` 拒绝读取已释放行并全面使用 `imageMeta`）已在 M1 实现中采纳并由独立代码审查核实通过。

## 流程收口

- 重要目标和关键设计覆盖：`motivation.md` 全部不变性场景与 `design.md` 关键决策（入站暂存释放、PA/普通 Agent 双时序、旧库渐进回收、出站 `external:out:*` 删除、`resolveAttachment` 归属隔离、原生 IM HTTP 流式下载与图片获取单管线收敛及契约归并）均已完整实现并经独立审查核实。
- 开放问题：无
- 最终 delta 校对：`aligned`（`docs/specs/gateway/routing-delivery.md` 已完成归并并通过 `./scripts/docs-check` 校验）。
- 版本变化后保留 / 补验的判断与依据：受审提交 `93ec9f503cd99dc68eb73ac321989dd39b52b97a` 之后仅完成归档文档提交，无任何源码或测试修改，原独立验证结论完整沿用。
- 关键旅程录屏：不适用（Node 守护进程内部媒体暂存回收与原生 IM 流式读取管线重构，客户端界面与模型可见工具返回结构无变化）。
- 测试资源回收结果：单测临时目录与本地临时 HTTP 服务均已在测试结束时自动关闭并清理；worktree `.worktrees/refactor-1057-unify-external-media-staging` 按规范保留待 PR 合入后清理。
- 交付范围与剩余事项：本变更单元全部范围已完成收口，无遗留事项。
