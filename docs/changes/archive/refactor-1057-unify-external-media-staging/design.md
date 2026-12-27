# refactor-1057-unify-external-media-staging: 统一外部通道附件暂存与原生 Nano IM 媒体存储下载管线 — 技术方案

> 对齐: [motivation.md](motivation.md) v1 · 基线 `origin/develop@773e252c1`

## Changelog

## 现状分析

### 涉及范围

- [`packages/personal-assistant/src/external-store.ts`](../../../../packages/personal-assistant/src/external-store.ts)：管理节点本地 `external.sqlite3`，其中 `images(url PRIMARY KEY, agent_id, data BLOB NOT NULL, media_type, uploaded, file_name)` 同时存放外部渠道入站媒体（`external:<agentId>:...`）与出站图片暂存（`external:out:...`），当前无任何 BLOB 释放或回收生命周期。
- [`packages/personal-assistant/src/external.ts`](../../../../packages/personal-assistant/src/external.ts)：`ExternalChannels` 负责入站媒体暂存（`receiveNew`、`admitInput`）、向中心 IM 上传与创建影子会话消息（`mirrorAdmitted`）、出站图文发送与影子帧同步（`stageOutboundImage`、`publishAdmitted`、`flush`），并向宿主提供 `image()` 与 `attachment()` 查询。
- [`apps/node/src/file-transfer.ts`](../../../../apps/node/src/file-transfer.ts) 与 [`apps/node/src/main.ts`](../../../../apps/node/src/main.ts)：`file-transfer.ts:downloadAttachment` 实现 `download_attachment(attachment_id)` 落盘（L222-258 为独立的 `external:` 本地 Buffer 分支，L260-332 为原生 Nano IM `/im/v1/conversations/...` HTTP 流式下载管线）；`main.ts:downloadImage`（L1326-1335）向 `SingleThread` 与 `GlobalAgent` 提供多模态图片的 Base64 读取，L1327 对 `external:` 永久走本地 SQLite `external.image()`。
- [`evals/`](../../../../evals/)：全量检索确认所有评测宿主均不挂载 `ExternalChannels` 或 `file-transfer.ts`，`test_evaluation_worker_wire.py` 零受影响。

### 既有约束

- **架构依赖边界**（[`SPEC.md`](../../../../SPEC.md)、[`test_runtime_dependency_contract.py`](../../../../tests/contract/test_runtime_dependency_contract.py)）：`apps/node` 负责真实 IM HTTP 传输（`fetchImHttp`、`setMediaDownloadAgent`、`authorizeLan`）；`packages/personal-assistant` 仅依赖 `@nano/channels` 与 `@nano/product-contracts`，不在 `ExternalStore` 内直接持有宿主 `authorizeLan` 或 `gateway_access_token` 流式下载句柄。
- **离线自治与重放幂等**（[`docs/specs/gateway/external-channels.md`](../../../specs/gateway/external-channels.md)）：普通 Agent 在中心 IM 离线期间收到外部渠道图文/文件时，必须能从本机暂存正常完成多模态读取与 `download_attachment`，且重连补镜像时必须仍有完整字节可供 `mediaHttp.upload` 上传。
- **跨 Agent 安全隔离与短引用稳定**（[`docs/specs/gateway/routing-delivery.md`](../../../specs/gateway/routing-delivery.md)）：`NodeStore.toolReferences` 与 `inbox.sqlite3` 已将入站附件 `a_xxxxxx` 短引用绑定到 `external:<agentId>:...` 标识；本地 BLOB 释放后，旧短引用仍须能先按 `agentId` 校验归属，再透明解析到规范 `/im/v1/conversations/<shadowId>/...` URL，严禁允许 Agent B 借 `external:<agentA>:...` 越权解析或绕过中心 IM `ctx.messaging.access` 会话权限校验。
- **SQLite 存量库向后兼容**：既有节点磁盘上的 `external.sqlite3` 中 `images.data` 定义为 `BLOB NOT NULL`；SQLite `ALTER TABLE` 不支持原地移除 `NOT NULL`，释放字节必须保持列非空约束合法。

### 可复用能力

- **用**：[`apps/im-server/src/media.ts`](../../../../apps/im-server/src/media.ts)（L106-138, L389-519）与 [`apps/im-server/src/collaboration.ts`](../../../../apps/im-server/src/collaboration.ts)（L68-85 `isFeishuBoundOwnerShadow` 已同时覆盖飞书与微信影子会话权限）：`mirrorAdmitted` 调用 `mediaHttp.upload` 成功后，`uploaded` JSON 即包含规范的 `/im/v1/conversations/<shadowId>/attachments/<id>`（及 `content_type`、`file_name`），中心 `GET` 路由已完整支持 Gateway Bearer 鉴权、`?agent_id=` 实时会话权限核验、`Content-Disposition` 原始文件名返回与流式读取。
- **改**：`ExternalStore`（新增暂存释放状态与渐进回收）、`ExternalChannels`（暴露二态 `resolveAttachment` 并在准入+镜像收敛时释放暂存）、`apps/node/src/file-transfer.ts` 与 `apps/node/src/main.ts`（将已镜像 `external:` 引用统一汇入原生 IM 流式下载与图片获取管线）。
- **不用**：不引入本地 TTL/LRU 双缓存淘汰器，不在 `packages/personal-assistant` 内复制第二套 `fetchImHttp` 下载客户端，也不做破坏 `a_xxxxxx -> external:...` 既有持久引用的 URL 重写迁移。

### 相关历史

- `feat-986` 建立 `download_attachment(attachment_id)` 原生 IM 流式下载管线；`feat-1004` 接入个人微信多模态附件时在 `file-transfer.ts` 增加了永久读取 `external.sqlite3` 的旁路分支。
- 并行变更单元 `bugfix-1044`（PR #832）在 `ExternalStore` 中引入了无 BLOB 查询 `imageMeta(url, agentId)` 与出站清理 `deleteOutboundStagingImage(url, agentId)`。本方案在 `ExternalStore` 中采用**完全一致的方法命名与参数签名**，确保两单合入时语义与代码边界自然对齐。

## 架构总览

```mermaid
flowchart LR
  subgraph Node["Node (packages/personal-assistant + apps/node)"]
    IN["飞书 / 微信入站媒体"] --> STAGE["ExternalStore images<br/>在途暂存 (blob_released=0, data= raw bytes)"]
    STAGE -- "1. mirrorAdmitted 上传并落定<br/>accepted=1 & mirror!=null & uploaded!=null" --> REL["释放本地字节<br/>data=zeroblob(0), blob_released=1<br/>仅保留 url -> uploaded 映射"]
    READ["Agent 调用 download_attachment / image()"] --> RESOLVE["ExternalChannels.resolveAttachment(url, agentId)<br/>先核验 agent_id 归属"]
    RESOLVE -- "staged (未镜像 / IM 离线)" --> STAGE
    RESOLVE -- "mirrored (已释放本地 BLOB)" --> NATIVE["file-transfer.ts 统一原生 IM 管线<br/>fetchImHttp(/im/v1/conversations/... ?agent_id=)"]
  end
  STAGE -- "mediaHttp.upload" --> IM["IM Server media.ts<br/>唯一长期权威存储 & 配额 / access 鉴权"]
  NATIVE -- "实时鉴权流式读取" --> IM
```

- **Before**：外部入站媒体写入 `external.sqlite3` 后永久驻留，`download_attachment` 与 `downloadImage` 遇到 `external:` 永远读本地 SQLite 全量 BLOB，与原生 IM 流式管线长期分叉。
- **After**：`external.sqlite3` 仅在入站消息未完成准入+IM 镜像（或出站图片未完成平台+影子双端收敛）前暂存二进制；一旦镜像落定立即将 `images.data` 清零释放，所有后续读取经 `agentId` 归属校验后解析为 `uploaded.url`，100% 复用原生 Nano IM HTTP 鉴权流式管线。

## 关键决策

1. **采用 `data = zeroblob(0)` + `blob_released INTEGER NOT NULL DEFAULT 0` + `inbound_id TEXT` 实现零破坏 SQLite 暂存释放与存量库渐进回收。**
   - **理由**：直接兼容磁盘既有 `data BLOB NOT NULL` 表结构而无需重建表；`zeroblob(0)`（空二进制 `X''`）将 SQLite 溢出页立即归还 freelist 供后续暂存复用，且显式 `blob_released = 1` 标志避免与任何异常空字节混淆；附加部分索引 `CREATE INDEX IF NOT EXISTS images_unreleased ON images(blob_released) WHERE blob_released = 0` 使稳态回收仅扫描在途未释放的极少数行（`O(在途附件数)`，稳态为 0 行）。
   - **释放充要条件**：仅当 `url NOT LIKE 'external:out:%'`、`blob_released = 0`、`uploaded IS NOT NULL`（且含合法 `/im/v1/conversations/...` URL），并且所属 `inbound` 行同时满足 `accepted = 1 AND mirror IS NOT NULL AND mirror != ''` 时才释放 `data`。该条件同时覆盖非 PA 顺序（先 `receive` + `accept(id)`，后 `flush` -> `mirrorInput`）与 PA 顺序（`admitInput` 内先 `mirrorInput`，后 `accept(id)`）：无论哪一步后完成，在 `accept(id)` 与 `mirrorInput` / `flush()` 处触发释放均保证本地准入与中心上传均已不再需要本地原始字节。
   - **存量库兼容**：新写入行显式记录 `inbound_id = eventId`；存量升级库中 `inbound_id IS NULL` 的历史未释放行，在 `flush()` 首次扫过 `WHERE blob_released = 0 AND uploaded IS NOT NULL` 时通过 `inbound.body` 的 `$.input.message.attachments[*].url` 关联核实 `accepted = 1 AND mirror != ''` 后一次性释放并退出部分索引。

2. **出站暂存图片 `external:out:*` 在外部平台终态与 IM 影子 `message_completed` 帧双端收敛后整行删除。**
   - **理由**：出站 `external:out:*` 的 `url` 不会作为入站历史 `attachment_id` 暴露给模型（影子会话 `message_completed` 帧镜像时已将附件替换为中心返回的规范 `ChatAttachment`）。当所属 `ExternalOutput` 无需外发（`!output.reply`）或已达外发终态（`confirmed` / `unknown`），且携带该附件的影子 `message_completed` 帧已 `mirrored = 1` 时，整行 `DELETE FROM images WHERE url = ? AND agent_id = ?` 最彻底。

3. **`ExternalChannels.resolveAttachment(url, agentId)` 作为唯一归属校验与二态分流出口，禁止跨 Agent 借映射表探测中心 URL。**
   - **理由**：返回判别联合 `{ source: 'staged'; data: Buffer; mediaType: string; fileName?: string } | { source: 'mirrored'; canonicalUrl: string; mediaType: string; fileName?: string }`。第一步固定查询 `WHERE url = ? AND agent_id = ?`：若不匹配（含其他 Agent 的 `external:<other>:...` 或未知 URL），立即抛出既有错误 `'Image is outside the authenticated external input'`，绝不泄漏 `canonicalUrl`；若 `blob_released = 0` 返回 `'staged'` 支撑离线自治；若 `blob_released = 1` 解析并校验 `uploaded.url` 匹配 `/im/v1/conversations/...` 后返回 `'mirrored'`。

4. **在 `apps/node/src/file-transfer.ts` 收敛 `downloadAttachment` 与 `fetchAuthorizedImageBase64`，消除两处 `external:` 平行读取逻辑。**
   - **理由**：`downloadAttachment` 在 `input.url.startsWith('external:')` 且解析结果为 `source: 'mirrored'` 时，将目标 URL 替换为 `resolved.canonicalUrl`（保留 `input.fileName ?? resolved.fileName` 作为无 `Content-Disposition` 时的文件名兜底），直接落入下方同一段原生 Nano IM `fetchImHttp` 流式下载、25 MiB 上限、60s 超时、`sha256` 校验与原子重命名逻辑；同时将 `apps/node/src/main.ts:downloadImage` 抽为 `file-transfer.ts:fetchAuthorizedImageBase64`，对 `staged` 返回本地 `data.toString('base64')`，对 `mirrored` 与原生 `/im/v1/conversations/...` 共用完全相同的同源校验、`setMediaDownloadAgent`、`authorizeLan` 与 `fetchImHttp` 读取路径。
   - **无模型 Context 影响**：`download_attachment(attachment_id)` 的工具定义、入参、返回值结构、短引用 `a_xxxxxx` 生命周期、多模态图片消息块以及所有系统提示词/内置 Skill 均零改动。

## 接口与数据流

```mermaid
sequenceDiagram
  participant Ch as 飞书 / 微信通道
  participant Ext as ExternalChannels / ExternalStore
  participant Agent as SingleThread / GlobalAgent
  participant FT as apps/node file-transfer.ts
  participant IM as IM Server media.ts

  Ch->>Ext: 入站含媒体消息
  Ext->>Ext: saveImage(url, agentId, bytes, mime, fileName, inboundId)<br/>blob_released = 0
  alt IM 离线或尚未完成镜像
    Agent->>FT: download_attachment / fetchAuthorizedImageBase64("external:...")
    FT->>Ext: resolveAttachment(url, agentId)
    Ext-->>FT: { source: "staged", data, mediaType, fileName }
    FT-->>Agent: 直接从本地暂存落盘 / 返回 Base64
  end
  Ext->>IM: mirrorAdmitted -> POST /im/v1/uploads + 写入影子消息
  IM-->>Ext: uploaded { url: "/im/v1/conversations/<shadowId>/attachments/<id>" } & mirrorId
  Ext->>Ext: accepted=1 & mirror!=null & uploaded!=null<br/>=> data=zeroblob(0), blob_released=1
  Agent->>FT: download_attachment / fetchAuthorizedImageBase64("external:...")
  FT->>Ext: resolveAttachment(url, agentId) (校验 agent_id 归属)
  Ext-->>FT: { source: "mirrored", canonicalUrl: uploaded.url, mediaType, fileName }
  FT->>IM: GET /im/v1/conversations/<shadowId>/attachments/<id>?agent_id=<agentId>
  IM-->>FT: 实时核验会话权限 + 流式返回原始字节与 Content-Disposition
  FT-->>Agent: 统一流式限额落盘 / 返回 Base64
```

### 关键接口签名

1. **`packages/personal-assistant/src/external-store.ts`**：
   - `export type ExternalAttachmentRecord = { source: 'staged'; data: Buffer; mediaType: string; uploaded: string | null; fileName?: string } | { source: 'mirrored'; mediaType: string; uploaded: string; fileName?: string };`
   - `imageMeta(url: string, agentId: string): { mediaType: string; uploaded: string | null; blobReleased: boolean; fileName?: string } | undefined`
   - `attachmentRecord(url: string, agentId: string): ExternalAttachmentRecord | undefined`
   - `saveImage(url: string, agentId: string, data: Buffer, mediaType: string, fileName?: string, inboundId?: string): void`
   - `releaseInboundBlobsForInbound(inboundId: string): number`（当指定 `inbound` 行已 `accepted = 1` 且 `mirror` 非空时，释放其关联且 `uploaded` 已具备规范 IM URL 的入站 `images.data`）
   - `sweepSettledImages(): number`（幂等释放所有已满足准入+镜像条件的存量/在途入站 `images.data`，并删除所属 `outputs` 已终态且对应 `frames` 已 `mirrored = 1` 的 `external:out:%` 行）
   - `deleteOutboundStagingImage(url: string, agentId: string): void`

2. **`packages/personal-assistant/src/external.ts`**：
   - `export type ResolvedExternalAttachment = { source: 'staged'; data: Buffer; mediaType: string; fileName?: string } | { source: 'mirrored'; canonicalUrl: string; mediaType: string; fileName?: string };`
   - `resolveAttachment(url: string, agentId: string): ResolvedExternalAttachment`

3. **`apps/node/src/file-transfer.ts`（并由 `apps/node/src/main.ts` 接线）**：
   - `downloadAttachment(config, input)`：`config.resolveExternalAttachment` 支持返回 `ResolvedExternalAttachment`（兼容旧测试直接返回 `{ data, mediaType, fileName }` 的形态）；当返回 `source: 'mirrored'` 时复用原生 IM HTTP 流式下载分支。
   - `fetchAuthorizedImageBase64(config, input: { url: string; agentId: string; signal?: AbortSignal }): Promise<string>`：统一处理 `external:`（`staged` / `mirrored`）与原生 `/im/v1/conversations/...` 图片 Base64 获取，供 `apps/node/src/main.ts:downloadImage` 直接委托调用。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | platform-exempt | 无前端协议、组件或交互变更；Web 影子会话始终消费中心 IM 标准 `/im/v1/conversations/...` 附件 URL |
| Desktop (macOS) | platform-exempt | 主窗口 WebView 共享 Web，桌面原生宿主无变更 |
| Desktop (Windows) | platform-exempt | 同上 |
| iOS | platform-exempt | 无客户端 HTTP/WS 协议或原生界面变更；iOS 影子会话始终消费中心 IM 标准附件 URL |
| Node (macOS / Windows / Linux) | native-sync | `packages/personal-assistant`（`external-store.ts`、`external.ts`）在镜像落定后释放本地 SQLite 暂存 BLOB 并解析规范 IM URL，`apps/node`（`file-transfer.ts`、`main.ts`）统一通过原生 IM HTTP 流式管线执行附件下载与多模态图片读取 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| G1 实现、安全边界与契约一致性 | 1. 入站附件在离线/未镜像前是否保持本地暂存可读（覆盖普通 Agent 与 PA 两种准入/镜像先后顺序），在 `accepted = 1` 且镜像落定后是否立即将 `external.sqlite3` 中 `octet_length(data)` 释放为 `0`（含旧库无 `inbound_id` 存量行渐进回收），以及出站 `external:out:*` 是否在双端收敛后删除；<br>2. 释放本地 BLOB 后，`download_attachment` 与多模态图片读取是否经 `agentId` 归属校验后透明委托至同一套原生 Nano IM HTTP 流式管线（含 25 MiB 上限、文件名净化/扩展名回退、`sha256` 一致性及中心 403/404 撤权拦截），跨 Agent `external:<other-agent>:*` 是否严格拒绝；<br>3. `docs/specs/gateway/routing-delivery.md` 归并结果是否与实现及 `docs-check` / `check_platform_parity.py` 门禁完全一致。 | `change-code-review`，实施后 | 审查最终 diff、`packages/personal-assistant/tests/external.test.ts` 与 `apps/node/tests/file-transfer.test.ts`（含真实本地 HTTP 服务流式传输、SQLite `octet_length(data)` 断言、离线->在线镜像切换与越权拒绝测试）、全仓 `pnpm typecheck`、契约测试与文档/五端门禁输出（不改变模型可见工具 schema/提示词，无 Context 变更） |

**关键旅程录屏**: 不录：本次重构仅统一 Node 守护进程内部媒体暂存释放与原生 IM 流式读取管线，Web / Desktop / iOS 界面及模型可见工具输入输出均无变化，由确定性 SQLite 存储状态断言与真实本地 HTTP 流式服务测试验证。

## 契约层增量 (delta-spec)

- Gateway Routing and Delivery：[specs/gateway/routing-delivery.md](specs/gateway/routing-delivery.md) 修改 `### Requirement: Agent 可通过短标识下载受保护会话附件`（对应 [`docs/specs/gateway/routing-delivery.md`](../../../specs/gateway/routing-delivery.md) L601-613，Requirement 总数保持 27 不变），明确外部通道已验权入站附件在镜像至中心 IM 前由节点本地暂存支撑离线读取与下载，镜像完成后释放节点本地暂存字节并通过映射的规范 IM 附件地址统一走中心 IM 实时鉴权流式下载管线。
- Gateway External Channels（[`docs/specs/gateway/external-channels.md`](../../../specs/gateway/external-channels.md)）：`no spec delta`，外部渠道离线对话自治、影子会话同步及受控附件来源约束均保持不变。
- IM Conversations & Messages：[`docs/specs/im/conversations-messages.md`](../../../specs/im/conversations-messages.md) `no spec delta`，中心 IM 附件上传、配额与鉴权读取接口零改动。

## 风险与回退

- **准入与镜像并发时序导致过早释放 BLOB**：若在 `mediaHttp.upload` 刚成功但影子消息或本地 `accept(id)` 尚未落定前就清空 `data`，一旦崩溃重试或离线回退可能找不到暂存字节。通过严格要求 `inbound.accepted = 1 AND inbound.mirror IS NOT NULL AND inbound.mirror != '' AND images.uploaded IS NOT NULL` 四项同库事实全部成立后才置 `blob_released = 1`，彻底消除过早释放窗口。
- **中心 IM 在镜像完成后临时断网时读取历史附件**：这是单权威存储架构的预期语义——镜像前保离线自治，镜像后与所有原生 Nano IM 会话附件一样以中心 IM 为唯一权威媒体源（若中心暂时不可达或会话已撤权，`download_attachment` / `image()` 返回明确的 HTTP/连接错误而非静默吞错）。
- **回退**：直接还原提交即可；新增的 `blob_released` 与 `inbound_id` 列对旧版本无副作用，中心 IM 已保存全部已镜像附件的完整原件。

## 一次性部署迁移

无。节点重启或运行中首次触发 `ExternalChannels.flush()` 时自动渐进释放存量 `external.sqlite3` 中已同步完成的入站 BLOB，无需人工停机脚本或一次性部署提示词。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 无常驻服务（节点库与本地 HTTP 流式测试） | 不适用 | 不适用 | 不适用 |

**Review 驱动方式**：在 worktree 内审查源码与契约归并 diff，直接执行：
1. `pnpm --filter @nano/product-contracts build && pnpm --filter @nano/channels build && pnpm --filter @nano/personal-assistant build && pnpm --filter @nano/node build`
2. `pnpm exec vitest run --maxWorkers=2 packages/personal-assistant/tests/external.test.ts packages/personal-assistant/tests/wechat-context-and-references.test.ts packages/personal-assistant/tests/wechat-delivery-and-approvals.test.ts apps/node/tests/file-transfer.test.ts`
3. `pnpm typecheck`
4. `NANO_TEST_BASE_REF=origin/develop pytest -q tests/contract/test_runtime_dependency_contract.py tests/contract/test_test_naming_and_size_contract.py tests/contract/test_evaluation_worker_wire.py`
5. `./scripts/docs-check && python3 scripts/check_platform_parity.py --base-ref origin/develop --head-ref unit/refactor-1057-unify-external-media-staging`

**验收前置**：无。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 统一外部通道附件暂存回收与原生 IM 流式读取管线 | 无 | G1（单项） | `packages/personal-assistant/src/{external-store.ts,external.ts}`、`apps/node/src/{file-transfer.ts,main.ts}`、对应单元测试及 `docs/specs/gateway/routing-delivery.md` 契约归并 | [reviewer] 满足 `motivation.md` 全部不变性场景：未镜像/IM 离线期间外部渠道入站图文与 `download_attachment` 本地暂存正常可用；准入并镜像至 IM 后本地暂存二进制自动释放，后续 `download_attachment` 与多模态图片读取统一通过原生 IM 鉴权流式管线完成且结果、文件名、`sha256` 及越权拒绝行为完全一致。[worker] `ExternalStore` 向后兼容列与存量渐进回收落地（实测镜像后 SQLite `octet_length(data) === 0` 且 `external:out:*` 双端收敛后删除）；`file-transfer.ts` 与 `main.ts` 复用单一原生 IM 流式下载/读取路径；新增与既有 `@nano/personal-assistant`、`@nano/node` 单测、全仓 `pnpm typecheck`、契约 pytest、`./scripts/docs-check` 与 `check_platform_parity.py` 全部通过，delta-spec 完成归并 |
