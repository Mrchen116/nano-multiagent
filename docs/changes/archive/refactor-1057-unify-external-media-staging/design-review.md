# refactor-1057-unify-external-media-staging: 统一外部通道附件暂存与原生 Nano IM 媒体存储下载管线 — 设计评审

## Round 1

- **Reviewer**: `pr-reviewer-ui` (`change-design-reviewer`)
- **Target**: `docs/changes/refactor-1057-unify-external-media-staging/{motivation.md,design.md,specs/gateway/routing-delivery.md}` @ `e700d2d8e042d7559b055db058f1ce40c7ef6a97`
- **review_mode**: `full`
- **mode_reason**: R1 首次独立设计评审，完整核对产品组装入口、暂存释放状态机、PA 与普通 Agent 双时序闭环、跨 Agent 安全隔离、并行分支兼容性、五端对齐矩阵、审查安排及 delta-spec。
- **started_at**: `2026-12-21T09:11:15+09:00`
- **completed_at**: `2026-12-21T09:16:30+09:00`
- **duration**: `5m15s`

### Verdict

Approved (0 CRITICAL, 0 WARNING)

### Coverage 与证据

1. **产品组装入口与跨模块数据流核实**：对照 `apps/node/src/main.ts:1325-1334, 1497`、`apps/node/src/file-transfer.ts:14, 187-332`、`packages/personal-assistant/src/external.ts:251-263, 461-502, 505-548, 893-930, 958-964, 1089-1255`、`packages/personal-assistant/src/external-store.ts:74, 85, 204-212`、`packages/product-contracts/src/im-media-http.ts:49-54, 78-84` 以及中心 `apps/im-server/src/media.ts:106-140, 389-519` 与 `apps/im-server/src/messaging.ts:305-340` 逐处核实：`mediaHttp.upload` 返回的 `/im/v1/conversations/<shadowId>/attachments/<id>` 与 `NATIVE_ATTACHMENT_URL_RE`、`setMediaDownloadAgent` 及 `ctx.messaging.access(..., "read")`（同时覆盖 Personal Agent `sourceAllowed` 与普通/全局 Agent 飞书/微信影子会话鉴权）完全闭环；`evals/` 不挂载 `ExternalChannels` 或 `file-transfer.ts`，依赖方向符合 `SPEC.md` 边界。
2. **准入/镜像双时序、存量库迁移与并行变更对齐**：释放充要条件 `url NOT LIKE 'external:out:%' AND blob_released = 0 AND uploaded IS NOT NULL` 叠加所属 `inbound` 行 `accepted = 1 AND mirror IS NOT NULL AND mirror != ''`，严格覆盖非 PA（先 `accept` 后 `flush -> mirrorInput`）与 PA（`admitInput` 内先 `mirrorInput` 后 `accept`）两种顺序，且出站 `external:out:*` 仅在外部发送终态（或无外发）与影子 `message_completed` 帧 `mirrored = 1` 双端收敛后删除，不存在过早释放竞争窗口；`zeroblob(0)` + `blob_released` + `inbound_id` 兼容存量 `data BLOB NOT NULL` 约束，且 `imageMeta(url, agentId)` / `deleteOutboundStagingImage(url, agentId)` 命名与在途 `bugfix-1044`（PR #832）保持一致。
3. **跨 Agent 隔离、五端对齐矩阵、审查安排与 delta-spec**：`ExternalChannels.resolveAttachment(url, agentId)` 先按 `(url, agentId)` 校验归属再区分 `staged` 与 `mirrored`，防止跨 Agent 探测中心 URL；`## 五端对齐矩阵`（`Node (macOS / Windows / Linux): native-sync`，四客户端 `platform-exempt`）通过 `check_platform_parity.py`；方案不改变模型可见工具 schema、提示词或客户端界面，审查安排选择 `change-code-review` 且设置 `关键旅程录屏: 不录` 恰当；`specs/gateway/routing-delivery.md` 准确锚定 `Agent 可通过短标识下载受保护会话附件`（Requirement 数保持 27 不变，`external-channels.md` 无冲突条款），259 份受管 Markdown 通过 `docs_check.py`。

### 历史问题闭环

无（R1 首轮评审）。

### Issues

无（0 CRITICAL, 0 WARNING）。

### Recommendations

- **`R1-R1`（可选防御性不变量提示，不阻断）**：M1 实现时，建议让保留的原始字节读取接口 `ExternalStore.image(url, agentId)`（以及 `ExternalChannels.image` / `ExternalChannels.attachment`，若保留供离线单测直接调用）显式要求 `blob_released = 0`（对已释放行返回 `undefined` 或抛出明确错误提示改走 `resolveAttachment`），并在 `ExternalChannels.receiveNew` / `admitInput` 的幂等存在性与 `mediaType` 探测处改用无 BLOB 的 `imageMeta(url, agentId)`，从根源上杜绝任何调用方误把已释放的 `zeroblob(0)` 当作 0 字节合法媒体读取或上传。

### Author Resolutions

- **`R1-R1`**：已采纳。M1 实现中 `ExternalStore.image(url, agentId)` 对 `blob_released = 1` 的已释放行显式抛出错误拒绝作为原始暂存字节读取，强制已镜像附件统一经 `attachmentRecord()` / `resolveAttachment()` 走中心规范 URL 流式读取；同时 `ExternalChannels` 在 `receiveNew`、`admitInput`、`stageOutboundImage`、`flush` 与 `mirrorAdmitted` 的幂等存在性及 `mediaType`/`uploaded` 检查处全部切换为无 BLOB 的 `imageMeta(url, agentId)`。
