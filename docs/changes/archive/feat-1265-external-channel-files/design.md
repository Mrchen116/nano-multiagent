# feat-1265: 飞书双向通用文件附件、飞书群聊显式发图与个人微信出站通用文件 — 技术方案

> 对齐: [spec.md](spec.md) v1 · 基线 `origin/develop@cea46e45e`

## Changelog

## 现状分析

### 涉及范围

- **`packages/channels/src/feishu.ts`**（及 `index.ts`、共享文件名清理工具、测试）：当前入站 `parseFeishuMessage()` 仅解析 `text`、`image`、`post`，未解析 `message_type === 'file'`；`FeishuConnection` 仅实现 `image()` 下载，未实现通用文件流式下载；出站 `send()` 仅支持 `post`/`interactive` 与 `im.v1.image.create`（`msg_type: 'image'`），未接 `im.v1.file.create` + `msg_type: 'file'`；错误包装统一吞掉开放平台错误码，未识别缺失 `im:resource` 权限（含流式 4xx 响应体中的 `99991672`）与结构化诊断上报。
- **`packages/channels/src/wechat/{outbound,connection,inbound,index}.ts`**（及 `scripts/e2e-wechat-twin.mjs`、测试）：`ilink.ts` 已定义 `WeChatUploadMediaType.FILE = 3`、`WeChatItemType.FILE = 4` 与 `file_item`，入站 `inbound.ts` 已支持 ≤25 MiB 通用文件；出站 `outbound.ts` 与 `connection.ts` 当前仅支持 `uploadWeChatOutboundImage` 与 `image_item`，未实现通用文件加密上传与 `file_item` 发送。
- **`packages/personal-assistant/src/{external,external-store,global-agent,personal-assistant,managed-channels,runtime-assembly}.ts`**：
  - `global-agent.ts` 与 `personal-assistant.ts` 的 `allowsExternalImages` 将外部本地媒体限定为私聊（`direct` / `:dm:`）且拒绝 `local_files`（`!filePaths?.length`），同时 `global-agent.ts:2146` 的 `reviewTargets` 排除了飞书群聊，导致飞书群聊显式发图/发文件缺少过时草稿复核；
  - `external.ts` 的 `stageOutboundImage`、`publishAdmitted` 与 `flush` 仅支持出站光栅图片（`mediaHttp.uploadImage`），`publishAdmitted` 在 catch 中将所有发送异常无条件降级为 `unknown`，`admitInput` 仅下载入站 `image` 而不下载飞书入站 `file` 且在 `scope_skipped` 前即拉取媒体；
  - `managed-channels.ts` 的 `ManagedStatusReport` 仅上报基础连接态（`checks: []`），未透传 provider 诊断检查项，且 `onReady`/`onReconnected` 字符串 `'ready'` 会直接写 `diagnostics_state: 'ok', checks: []`；
  - `runtime-assembly.ts` 注入了 `stageExternalImage`，尚未注入可选的 `stageExternalFile`。
- **`apps/node/src/{main,channel-host,file-transfer}.ts`**：需在 `assemblePersonalAssistantRuntime` 注入可选 `stageExternalFile`，在 `ExternalChannels` 注入受控的 IM 附件字节拉取器 `fetchAttachmentBytes`（供 PA 经独立审核后的非主人飞书私聊按冻结 SHA-256 拉取已审核字节及 `internalShadowOnly` 跨会话补传），并在 `channel-host.ts` 转发飞书结构化状态上报。
- **`apps/im-server/src/personal-actions.ts`** 与 **`packages/product-contracts/src/{im-gateway-inputs,im-gateway-results}.ts`**：
  - `personal-actions.ts:233-236` 的 `pa.action.status` 对 `external_source` 会话硬返 `422 native_screenshot_destination_required`，未支持非主人飞书单聊写权限预检；
  - `personal-actions.ts:316` 对非主人外部单聊（`args.transport && !isOwnerExternalTransport`）存在一刀切 `409 external_attachment_adapter_unavailable`；需允许经 `owner_dm` 暂存的可审阅 UTF-8 文本（≤256 KiB）与静态光栅图片进入独立披露审核，同时对外部通道上的 `content_review === 'unreadable'` 二进制文件保持 fail-closed（`409 attachment_content_review_unavailable`）；外部群聊维持 `409 external_group_audience_unavailable` 不变；
  - `pa.action.complete`（及 `im-gateway-inputs.ts` / `im-gateway-results.ts`）需扩展支持 `'not_sent'` 终态，以准确收口 Phase 1 上传阶段确定未发出的 PA 外部投递。
- **`packages/dsh-integration/src/{global-mode,message-arguments}.ts`**、**`packages/cli-runtime/src/mcp/host-gateway.ts`** 与 **`packages/personal-assistant/assets/skills/nanoassistant-docs/references/{gateway-and-channels,troubleshooting}.md`**：同步 DSH 与外部 CLI 双主引擎的 `send_message` / `download_attachment` 工具描述与随包文档，消除“仅限 Nano IM / Crewden IM”的过时限定并补充飞书 `im:resource` 与微信出站文件说明。

### 既有约束

- **架构红线（`AGENTS.md`、`SPEC.md`、`test_runtime_dependency_contract.py`）**：`packages/personal-assistant` 仅依赖 `@nano/channels` 与 `@nano/product-contracts`，不直接 import DSH；跨包共享契约放 `@nano/product-contracts`；真实 IM HTTP 二进制传输留在 `apps/node`。
- **Web / iOS 通道诊断强契约**：`packages/product-contracts/src/im-channel-http.ts:14-15`、Web（`im-agent-config-api.ts:274-282` / `agent-channels-panel.tsx:65-70`）与 iOS（`AgentChannelModels.swift:62-64`）均要求 `checks[]` 元素严格满足 `{ check_id, state, effect, remediation, required: { accepted_scope_sets: string[][], recommended_scopes: string[] } }`（`required` 为非可选嵌套对象）。
- **安全与权限底线**：
  - 协作范围：`project` / `owner_only` 仅允许绑定主人外部单聊，飞书群与非主人外部私聊在发送与写入影子前被前置拦截；`scope_skipped` 与 `contextOnly` 入站消息绝不向外部群/非主人私聊回发失败提示；
  - PA 外发门禁：绑定主人飞书/微信单聊直发（≤25 MiB），非主人飞书私聊仅允许可审阅 UTF-8 文本（≤256 KiB）与静态光栅图片经独立披露审核后按冻结哈希投递、不可审阅二进制 fail-closed 拦截，飞书群聊维持禁止 PA 外发；`local_path` 仅用于服务端审核证据，绝不写入 `ExternalStore.frames` 或任何公开影子消息；
  - 凭据守卫（`dsh-integration/src/credentials/guard.ts`）、私有证据审批拦截（`dsh-integration/src/policy/approval.ts`）与公开过程路径脱敏（`presentation.ts`）保持生效；
  - WebSocket 帧边界：`apps/im-server/src/server.ts:630` 限制 **Node → IM 入站** WS 帧 `maxPayload = 2 MiB`（`pa.action.prepare` / `pa.action.commit` / `agent.message` 上行仅传 URL 与轻量元数据，绝不上传 base64）；IM → Node 下行受节点 `ws` 默认 100 MiB 上限约束（沿用既有 `project(op)` 图片审核行为），且 `pa.action.commit` 下行仅传轻量 `attachment_snapshots` 元数据，字节由节点走受控 HTTP 拉取；
  - 绝不向日志、报错或用户消息泄漏飞书 `appSecret`、微信 `botToken` 或本机绝对路径。
- **暂存单管线与配额一致（`refactor-1057`、`feat-786`）**：单文件上限统一 `25 MiB`（光栅图 `≤ 10 MiB` 且 `≤ 4096×4096` 并验魔数）、拒绝 0 字节、单条发送合计 `≤ 5` 附件；`external.sqlite3` 仅做在途暂存，入站镜像落定后释放本地 BLOB，出站双端收敛后整行删除。
- **离线评测底座兼容（`change-workflow.md`）**：`PersonalAssistantRuntimeOptions.stageExternalFile` 保持可选（`stageExternalFile?: AttachmentUploader`），离线 `evals/` 宿主（`dolphinbench`、`halo`、`owner-chat-product`、`pa-eval-rig`）无需外部通道文件暂存，默认省略即可继续通过 `test_evaluation_worker_wire.py` 与既有编译/单测。

### 可复用能力

- **用**：
  - `ExternalStore`（`external-store.ts`）的 `images` 暂存表、`releaseInboundBlobsForInbound`、`deleteOutboundStagingImage`、`sweepSettledImages` 与 `resolveAttachment`：原生支持任意 `media_type` 与 `file_name` 的入站/出站暂存与释放，直接复用于通用文件。
  - `apps/node/src/file-transfer.ts` 的 `downloadAttachment` 与 `mediaHttp.uploadFile` / `mediaHttp.upload`：已支持 25 MiB 通用文件流式上传下载、`sha256` 校验、受控 `.nano-downloads/` 落盘与 `staged`/`mirrored` 双态解析，飞书入站文件零改造接入 `download_attachment(a_xxxxxx)`。
  - `packages/product-contracts` 的 `isRasterImageMime`、`nativeAttachmentMimeType` 与 `apps/im-server/src/channels.ts` + Web/iOS `diagnostics_state` / `checks` 渲染能力：直接复用，无需前端或 iOS 代码改动。
  - `packages/channels/src/wechat/{crypto,ilink}.ts` 的 AES-128-ECB 加密、`getWeChatUploadUrl`、`sendWeChatItem`、`WeChatUploadMediaType.FILE` / `WeChatItemType.FILE` 以及 `inbound.ts` 的跨平台文件名清理函数（抽为 `@nano/channels` 内部共享工具复用于飞书入站）。
- **改**：`FeishuConnection` / `parseFeishuMessage`、`WeChatConnection` / `outbound.ts`、`ExternalChannels` / `ExternalStore`、`GlobalAgent`、`PersonalAssistant`、`ManagedChannels`、`runtime-assembly.ts`、`apps/node/{main,channel-host,file-transfer}.ts`、`apps/im-server/src/personal-actions.ts`、`packages/product-contracts/src/im-gateway-{inputs,results}.ts`、`packages/dsh-integration/src/{global-mode,message-arguments}.ts`、`packages/cli-runtime/src/mcp/host-gateway.ts`、`nanoassistant-docs` 与 `scripts/e2e-wechat-twin.mjs`。
- **不用**：不引入新的 SQLite 表、不新增外部通道专用发送工具、不改 Web/Desktop/iOS 前端代码、不经 WebSocket `pa.action.commit` 传递文件 base64 负载。

### 相关历史

- `feat-786-generic-file-attachments` 建立了原生 IM 25 MiB 通用文件上传、安全下载头、`send_message(local_files)`、`download_attachment(a_xxxxxx)` 及 PA 严格 UTF-8 文本披露审阅，当时将外部通道划为非目标。
- `feat-794-wechat-channel` 接入了微信入站 25 MiB 文件与外部私聊图片暂存出站（`allowsExternalImages`、`stageOutboundImage`），并在 Stage 4 将飞书私聊图片纳入同一特例路径，未覆及飞书群聊与双通道通用文件出站。
- `refactor-1057-unify-external-media-staging` 将外部入站暂存收敛为镜像后自动释放 BLOB 并统一回源原生 IM 流式下载管线，同时规范了 `external:out:*` 双端收敛后的删除清理。

## 架构总览

```mermaid
flowchart LR
  subgraph Agents["Agent 层 (DSH / 外部 CLI 主引擎: Global / PA / SingleThread)"]
    SM["send_message(local_images / local_files)"]
    DA["download_attachment(a_xxxxxx)"]
  end

  subgraph PA["@nano/personal-assistant"]
    GA["GlobalAgent / PersonalAssistant\n目标资格 · 协作范围 · 飞书群复核 · PA 主人/非主人分流"]
    EXT["ExternalChannels + ExternalStore\n入站下载/失败回执 · 出站暂存 · Phase1 not-sent 清理 · 影子补同步与释放"]
    MC["ManagedChannels\n透传结构化 diagnostics/checks"]
  end

  subgraph CH["@nano/channels"]
    FS["FeishuConnection\n入站 file 下载 · 两阶段 file/image 发送 · im:resource 运行期诊断"]
    WX["WeChatConnection\n已有入站 file · 两阶段 AES-ECB file_item 上传发送"]
  end

  subgraph IM["apps/im-server + apps/node"]
    FT["apps/node file-transfer.ts\n统一流式下载 · 冻结 SHA-256 字节 HTTP 拉取"]
    ACT["personal-actions.ts\nstatus 预检 · 主人外部直发 · 非主人可审阅文本/图 · 二进制拦截 · complete not_sent"]
    MED["media.ts\n25 MiB 影子附件权威存储"]
  end

  SM --> GA --> EXT
  EXT --> FS
  EXT --> WX
  EXT <--> ACT
  EXT --> MED
  FS --> EXT
  WX --> EXT
  DA --> FT --> EXT
  FT --> MED
```

- **Before**：`local_files` 在 `GlobalAgent` / `PersonalAssistant` 入口被非原生会话校验拦下；`local_images` 仅允许外部私聊且 `GlobalAgent` 遗漏飞书群聊 `reviewTargets` 复核；飞书通道只收发图片不收发通用文件；微信通道能收文件但只能发图片；PA 非主人外部私聊带附件在 `pa.action.status` 与 `pa.action.prepare` 被硬拒绝；`ExternalChannels.publishAdmitted` 把所有发送异常一概写成 `unknown`；DSH 与外部 CLI 工具描述均保留“仅限 Crewden IM”过时表述。
- **After**：飞书私聊与团队公开群聊支持通用文件（≤25 MiB）双向收发及显式发图（含飞书群 `held_for_revalidation` 复核），微信本人私聊补齐通用文件出站；全链路复用 `send_message(local_files / local_images)`、`download_attachment(a_xxxxxx)` 与 `ExternalStore` 暂存释放机制；两阶段上传严格区分 Phase 1 `not-sent` 与 Phase 2 `unknown`；PA 严守主人直发 / 非主人可审阅文本与图片审核（无 `local_path` 泄露、崩溃可恢复影子补传） / 不可审阅二进制 fail-closed / 外部群禁止四重边界；飞书缺失 `im:resource` 保持基础连接并按 Web/iOS 强契约上报 `limited` 诊断且跨重连保留；双主引擎工具描述与 `nanoassistant-docs` 同步一致。

## 关键决策

1. **外部出站复用统一 `send_message(local_images / local_files)` 与 `ExternalStore` 分命名空间暂存，飞书群聊纳入过时草稿复核，并统一光栅图校验规则。**
   - **理由**：符合“外部会话当成正常会话使用”的体验目标，共享路径校验、凭据守卫、私有审批拦截、过程脱敏、`attachments → local_images → local_files` 槽位顺序（合计 ≤5）和 `receipt_of` 幂等回执。
   - **键空间与发送路由**：
     - `stageOutboundImage` 继续使用 `external:out:${operationId}:${index}`（进入 `images[]`，作为飞书/微信原生图片发送，影子同步走 `mediaHttp.uploadImage`）；
     - `stageOutboundFile` 使用独立键 `external:out:${operationId}:file:${index}`（进入 `files[]`，作为飞书/微信原生文件消息发送，保留原文件名与字节；影子同步走 `mediaHttp.uploadFile`，`file=1`），彻底避免同条消息同时传 `local_images` 与 `local_files` 时的 SQLite 主键碰撞；
     - 当 `local_files` 传入光栅图扩展名文件（如 `.png`/`.jpg`/`.webp`/`.gif`）时，`stageOutboundFile` 按与中心 IM `media.ts:498,563` 一致的规则校验：魔数匹配且 `≤ 10 MiB`、静态宽高 `≤ 4096×4096`（不匹配或超限在暂存阶段即拒绝并返回明确错误），防止发送成功但影子镜像永久 413/415。
   - **飞书群聊过时草稿复核**：将 `GlobalAgent.send()`（`global-agent.ts:2146`）的 `reviewTargets` 扩展为 `info?.type === 'direct' || (info?.type === 'group' && (info.channel === 'web' || info.channel === 'feishu'))`，确保飞书群在暂存本地图片/文件前后出现未读消息时与原生群一致触发 `held_for_revalidation`。

2. **飞书与微信出站均采用「Phase 1 全量上传（失败确定 `not-sent`）→ Phase 2 依次发送（失败记 `unknown`）」两阶段状态机，收口 `ExternalChannels` 与 `pa.action.complete`。**
   - **理由**：飞书与微信协议中正文和媒体是独立消息。Phase 1 在发起任何聊天消息前完成全部媒体校验与上传（含微信 `context_token` 检查、飞书 `im.v1.image.create` / `im.v1.file.create`、微信 `getWeChatUploadUrl` + AES-128-ECB CDN `POST`）。
   - **错误分层与状态机闭环**：
     - **Phase 1 失败**（未发送任何聊天消息）：`FeishuConnection.send` / `WeChatConnection.send` 抛出 `RelayDeliveryError(safeMessage, 'not-sent', code)`（含 `FeishuPermissionError` 等确定未发错误）。`ExternalChannels.publishAdmitted()` 捕获 `delivery === 'not-sent'` 后：**不写入 `unknown` 影子失败气泡**，调用 `ExternalStore.discardUnmirroredOutput(output.id)` 清理未镜像的 `turn_start` 帧与 `outputs` 占位（并清理本次 `external:out:*` 暂存），直接向上透传 `RelayDeliveryError(..., 'not-sent')` 给 `GlobalAgent` / `PersonalAssistant` 返回明确 `status: 'not_sent'` 与可操作原因；PA 路径若已调用 `pa.action.commit` 进入 `'sending'`，则调用 `pa.action.complete({ state: 'not_sent' })`（同步扩展 `im-gateway-inputs.ts`、`im-gateway-results.ts` 与 `personal-actions.ts:complete()`）将 `pa_operations` 收口为 `'not_sent'`，不锁死在 `'unknown'`。
     - **Phase 2 失败**（首条正文/媒体发送已发起之后）：抛出普通异常，`publishAdmitted()` 将 `output` 标记为 `'unknown'`，在影子会话记录未知状态且不盲目自动重发，交由 `receipt_of` 查询恢复。每条消息携带基于 `operationId` 与序号的确定性幂等键（飞书 `uuid = sha256(opId:file:idx)`、微信 `client_id`）。
   - **平台格式映射**：
     - 飞书 `im.v1.file.create` 的 `file_type`：`.opus→opus`、`.mp4→mp4`、`.pdf→pdf`、`.doc/.docx→doc`、`.xls/.xlsx→xls`、`.ppt/.pptx→ppt`，其余一律 `stream`；
     - 微信 `uploadWeChatOutboundFile`：`media_type = WeChatUploadMediaType.FILE (3)`（`1 B .. 25 MiB`）、随机 16 字节 AES-128-ECB 加密上传 CDN，随后 `sendWeChatItem` 发 `type: WeChatItemType.FILE (4)`、`file_item: { media: { encrypt_query_param, aes_key, encrypt_type: 1 }, file_name, md5: rawMd5, len: String(rawsize) }`，并在 `quote-store` 记录 `[文件: <file_name>]`。

3. **飞书入站通用文件采用有界流式下载、跨平台文件名清理、`scope_skipped`/`contextOnly` 静默隔离与确定性失败持久化回执。**
   - **理由**：`parseFeishuMessage()` 新增 `message_type === 'file'`，复用 `@nano/channels` 内部共享跨平台文件名清理工具（提取自 `wechat/inbound.ts`，含 Windows 保留名与路径穿越防护）净化 `file_name`；`FeishuConnection.file(messageId, key)` 调用 `im.v1.messageResource.get({ params: { type: 'file' } })`，强制流式上限 `25 MiB`、超时 `60s`、拒绝 0 字节，并安全解析 Lark SDK 流式 4xx 响应体（有界读取 ≤16 KiB 提取开放平台 `{ code, msg }`，剥离全部凭据/请求头）以识别 `99991672` / `im:resource` 缺失。
   - **MIME 归一化与大光栅图文件兼容**：响应非通用 `content-type` 优先，否则按 `nativeAttachmentMimeType(extname(fileName))` 归一；若入站 `message_type === 'file'` 归为光栅图 MIME 但字节超过 `10 MiB` 或魔数不匹配，降级为 `application/octet-stream`（保留原始文件名），保证作为 ≤25 MiB 通用可下载文件正常入库与镜像，不触发 IM 413 或多模态读图崩溃。
   - **`scope_skipped` / `contextOnly` 边界与离线可恢复错误回执**：在 `ExternalChannels.admitInput()` 中，若 `row.input.metadata.scope_skipped === true` 或 `row.message.contextOnly === true`，跳过文件下载且**绝不向外部会话发送错误提示**；对正常触达消息的确定性文件预处理失败（>25 MiB、0 字节、`FeishuPermissionError`），通过 `ExternalStore` 持久输出（`prepare` + `publish` + `frame`）向原飞书会话与影子会话（离线时入 outbox、重连自动补同步）返回可读中文失败原因，并将该条入站标记 `accepted = 1` 防止无限重放循环；瞬时网络错误保持未准入状态以便退避重试。
   - **影子投影**：`external.ts:mirrorAdmitted` 对多 part 飞书消息显式区分 `part.type === 'file'`（映射为 `[文件: ${part.fileName}]`）与 `part.type === 'image'`（`[图片]`）；单文件入站保持空正文 + 附件芯片，不插 `[图片]` 占位词。

4. **PA 外部单聊按「绑定主人直发 / 非主人独立审核并崩溃可恢复影子补传 / 外部群硬拦截」闭合全链路，杜绝 `local_path` 泄露与错误误判。**
   - **分流与预检**：
     - `PersonalAssistant.send()` 在 `deliveryTarget.startsWith('external:')` 时，通过 `queryConversation(binding, { action: 'info', target: deliveryTarget })` 权威读取 `owner_recipient`：
       - `owner_recipient === true`（绑定主人飞书/微信单聊）：经 `stageExternalImage` / `stageExternalFile` 本地暂存 → `pa.action.prepare` 命中 `isOwnerExternalTransport` 返回 `{ owner_private: true }` → 直接发送任意 ≤25 MiB 合规文件；
       - `owner_recipient !== true`（`team` 档位非主人飞书单聊）：先调用 `pa.action.status({ request_key: operationId, conversation_id: shadowId, prepare_screenshot: !!paths?.length, prepare_attachment: true })` 做写权限预检（改造 `apps/im-server/src/personal-actions.ts:233-236`：对外部群聊返回 `409 external_group_audience_unavailable`，对外部单聊按 `transport` 语义核验 `requireWritableScope` 与 `sourceAllowed('write')`），再经 `uploadScreenshot` / `uploadAttachment`（`includeLocalPath: true`）暂存到 `config.personal!.conversationId`（`owner_dm`）。
   - **审核门禁与错误返回协议**：
     - `apps/im-server/src/personal-actions.ts:prepare()` 移除对非主人外部附件的一刀切 `external_attachment_adapter_unavailable`；在 `freezePublication` 后，若 `args.transport && !isOwnerExternalTransport` 且任意快照含 `content_review === 'unreadable'`，立即 `409 attachment_content_review_unavailable` fail-closed 拦截；可审阅 UTF-8 文本（≤256 KiB）与静态光栅图片正常走独立披露审核。
     - `PersonalAssistant.external()` 遇到审核 `deny`/`needs_owner`/`unavailable` 或 `prepare` 403/409/422 拒绝时，抛出携带确定状态与原因的结构化 `RelayDeliveryError(..., 'not-sent', ...)`（附带 verdict `status` / `reason` / `guidance`），`PersonalAssistant.send()` 按确定非发送态（`held` / `rejected`）收口并返回 `{ status: 'deny' | 'needs_owner' | 'unavailable' | 'not_sent', ... }`，绝不误判为 `unknownScreenshotReceipt`。
   - **零 `local_path` 泄露与崩溃可恢复 `<owner_dm> → shadowId` 投递**：
     - `ExternalChannels` 仅将含 `local_path` 的原始附件数组传给 `personalDelivery(...)` 供 `pa.action.prepare` 生成审核证据；在写入 `ExternalStore.frames` 与影子消息前，通过 `stripLocalPath()` 强制剥离所有 `local_path` 字段；
     - `ExternalDelivery.dispatch(text, card?, verifiedAttachments?)` 接收 `pa.action.commit` 返回的冻结 `attachment_snapshots`（仅轻量元数据与 `sha256`，不经 WS 传大文件 base64）；在调用 `connection.send()` 前，通过宿主注入的 `fetchAttachmentBytes(url, agentId)` 走受控 HTTP 拉取字节并校验 `sha256 === snapshot.sha256`，随后立即将验证字节写入 `ExternalStore` 暂存键 `external:out:${output.operationId}:verified:${idx}`（或 `:file:` 区分类型）并将待同步 `message_completed` 帧的附件 URL 指向该暂存键——这样即使节点在飞书发出后、影子同步前崩溃，重启后 `flush()` 仍可从本地暂存幂等补传至 `shadowId` 并最终删除暂存；
     - 当 `internalShadowOnly === true`（由内部 IM 影子会话触发）且附件 URL 指向其他会话（如 `owner_dm`）时，`flush()` 通过 `fetchAttachmentBytes` 拉取并补传至 `chat.shadowId`，同样不保留 `local_path`。
   - **飞书群聊**：PA 侧继续在 `personal-assistant.ts`（仅允许 `:dm:`）和 `personal-actions.ts:transport()`（`409 external_group_audience_unavailable`）双层拦截。

5. **飞书 `im:resource` 采用运行期触发式诊断，严格对齐 Web/iOS `required` 嵌套强契约并跨 WS 重连持久合并。**
   - **理由**：当前飞书适配器无启动期权限列表 probe API，因此本 unit 采用**运行期触发式诊断**（实际上传/下载消息资源时遭遇开放平台 `99991672` 或 `im:resource` 权限拒绝时立即触发，后续任一次消息资源上传或下载成功后自动恢复为 `ok`）。
   - **契约与文案标准**：严格遵循 `packages/product-contracts/src/im-channel-http.ts:14-15`、Web 与 iOS 强类型结构：
     ```ts
     {
       check_id: 'feishu.resource_access',
       state: 'missing',
       effect: '无法在飞书收发图片或文件附件，基础文字消息不受影响。',
       remediation: '请在飞书开放平台为该应用授予 im:resource（获取与上传图片或文件资源）权限并重新发布应用版本。',
       required: {
         recommended_scopes: ['im:resource'],
         accepted_scope_sets: [['im:resource']],
       },
     }
     ```
   - **跨重连不冲刷**：`FeishuConnection` 维护实例级 `resourceScopeMissing` 状态，统一经 `emitStatus(state)` 上报结构化 `FeishuStatusReport`；`onReady` / `onReconnected` 均经 `emitStatus('ready')` 合并当前诊断态（缺失时保持 `connection_state: 'connected'` + `diagnostics_state: 'limited'` + `[resourceCheck]`），直到实际资源操作成功或配置代次重建新实例才清除回 `diagnostics_state: 'ok', checks: []`。`ManagedChannels.status()` 透传 `diagnosticsState` 与 `checks`，不因字符串 `'ready'` 清空已有结构化诊断。

## 接口与数据流

### 主流程时序图（飞书/微信双向文件收发与 PA 审核分流）

```mermaid
sequenceDiagram
  participant User as 飞书 / 微信用户
  participant Ch as FeishuConnection / WeChatConnection
  participant Ext as ExternalChannels / ExternalStore
  participant Agent as Global / PA / SingleThread
  participant IM as IM Server (media / personal-actions)

  Note over User,IM: 1. 飞书入站通用文件（微信入站已具备）
  User->>Ch: 发送通用文件 (msg_type="file")
  Ch->>Ext: receive(FeishuMessage{parts:[{type:"file",key,fileName}]})
  alt scope_skipped 或 contextOnly
    Ext-->>Ext: 跳过文件下载，绝不向外部会话回发失败提示
  else 正常触达消息
    Ext->>Ch: connection.file(messageId, key) (流式 ≤25MiB, 60s)
    alt 确定性失败 (超限 / 0字节 / 缺 im:resource)
      Ext->>Ch: 发送可读失败提示到原会话 (im:resource 同步上报 limited 诊断)
      Ext->>IM: 经持久 outbox 同步相同失败提示到影子会话
    else 下载成功
      Ext->>Ext: saveImage(external:agent:..., bytes, mime, fileName, inboundId)
      Ext->>Agent: 入站消息含短引用 a_xxxxxx
      Ext->>IM: mirrorAdmitted -> POST /im/v1/uploads + 写入影子消息 -> 释放本地 BLOB
      Agent->>Ext: download_attachment(a_xxxxxx) (未镜像读暂存 / 已镜像走 IM 流式下载)
    end
  end

  Note over User,IM: 2. 飞书（私聊/群聊）与微信（本人私聊）出站通用文件与图片
  Agent->>Ext: send_message(target, text, local_files / local_images)
  alt 普通 / Global / PA 主人外部单聊
    Ext->>Ext: stageOutboundFile/Image -> external:out:op:(file:)idx
    Ext->>Ch: Phase 1 全量上传 (失败确定 not-sent 并清理未镜像占位)
    Ch->>User: Phase 2 发送正文 + 原生图片/文件消息 (失败记 unknown)
    Ext->>IM: flush() -> uploadFile/uploadImage 到 shadowId -> 删除 external:out:*
  else PA 非主人飞书私聊 (team)
    Agent->>IM: pa.action.status 预检 -> 上传至 owner_dm -> pa.action.prepare
    alt 不可审阅二进制 (unreadable) 或审核 deny/needs_owner
      IM-->>Agent: 确定性拒绝 (not-sent / deny / needs_owner，不误报 unknown)
    else 可审阅 UTF-8 文本 ≤256KiB 或静态光栅图审核 allow
      IM-->>Agent: pa.action.commit -> 轻量 attachment_snapshots (含 sha256)
      Ext->>IM: HTTP fetchAttachmentBytes 拉取并校验 sha256 -> 落暂存(剥离 local_path)
      Ext->>Ch: Phase 1 全量上传 (失败调 pa.action.complete(not_sent)) -> Phase 2 发送飞书
      Ext->>IM: flush() -> 从暂存补传至 shadowId -> 删除暂存
    end
  end
```

### 关键模块接口变更

1. **`packages/channels/src/{feishu,file-name,index}.ts`**：
   - 新增内部共享跨平台文件名清理 `sanitizeExternalFileName`（供飞书入站与微信入站复用，消除双份实现）。
   - `FeishuMessage['parts']` 扩展 `| { type: 'file'; key: string; fileName: string }`；导出 `FEISHU_FILE_MAX_BYTES = 25 * 1024 * 1024`、`FEISHU_FILE_TIMEOUT_MS = 60_000`、`FeishuPermissionError`、`FeishuOutboundFile`、`FeishuStatusReport`、`resolveFeishuFileType(fileName, mediaType)`。
   - `FeishuConnection.file(messageId, key)`：流式下载 `im.v1.messageResource.get({ params: { type: 'file' } })`，校验非空且 ≤25 MiB、60s 超时；有界解析流式/对象 4xx 错误体检测 `99991672` / `im:resource` 并上报嵌套 `required` 结构的 `limited` 诊断（跨重连保留，成功后自动清除）。
   - `FeishuConnection.send(chatId, text, operationId, card?, images?, files?)`：Phase 1 上传全部 `images` 与 `files`（失败抛 `RelayDeliveryError(..., 'not-sent', ...)`），Phase 2 发送正文/卡片、`msg_type: 'image'` 与 `msg_type: 'file'`（确定性 `uuid`）。
2. **`packages/channels/src/wechat/{outbound,connection,inbound,index}.ts`** 与 **`scripts/e2e-wechat-twin.mjs`**：
   - 新增 `WECHAT_MAX_FILE_BYTES = 25 * 1024 * 1024`、`WeChatOutboundFile` 与 `uploadWeChatOutboundFile`（`media_type: WeChatUploadMediaType.FILE = 3`，返回 `UploadedWeChatMedia & { rawMd5: string }`）。
   - `WeChatConnection.send(chatId, text, operationId, _card?, images?, files?)`：Phase 1 校验 `context_token` 并加密上传全部 `images` 与 `files`（失败抛 `RelayDeliveryError(..., 'not-sent', ...)`），Phase 2 发送文本分段、`image_item` 与 `file_item` 并写入 `quote-store`。
   - `scripts/e2e-wechat-twin.mjs` 的 `/ilink/bot/getuploadurl` 记录并校验 `media_type` 与 `rawfilemd5`，在 `/__admin/state` 暴露上传媒体元信息供端到端核对。
3. **`packages/personal-assistant/src/{external,external-store,global-agent,personal-assistant,managed-channels,runtime-assembly}.ts`**：
   - `ExternalStore.discardUnmirroredOutput(outputId)`：在 Phase 1 确定性 `not-sent` 时清理未镜像的 `turn_start` 帧与 `outputs` 记录，防止影子会话出现空 assistant 气泡。
   - `ExternalChannels.stageOutboundFile(input)`：校验绝对路径、普通文件、1 B .. 25 MiB（若为光栅图 MIME 则同步校验魔数、≤10 MiB、≤4096×4096），存入 `external:out:${operationId}:file:${index}`。
   - `ExternalChannels` 新增可选 `fetchAttachmentBytes?(url: string, agentId: string): Promise<{ data: Buffer; mediaType: string; fileName?: string }>`；`ExternalDelivery.dispatch` 扩展可选 `verifiedAttachments`；`ExternalChannels` 写入 `frames` 前强制剥离 `local_path`。
   - `GlobalAgent` 放开飞书（私聊/群聊）与微信（私聊）的 `local_images` / `local_files`，并将飞书群聊加入 `reviewTargets`；`PersonalAssistant` 按 `owner_recipient` 分流主人直发与非主人审核并准确透传 `deny`/`needs_owner`/`not_sent` 终态；`PersonalAssistantRuntimeOptions` 新增可选 `stageExternalFile?: AttachmentUploader`（对 `evals/` 离线评测底座保持可选零破坏）。
   - `ManagedStatusReport` 扩展可选 `diagnosticsState?: 'ok' | 'limited' | 'unknown'` 与 `checks?: Record<string, unknown>[]` 并由 `ManagedChannels.status()` 透传。
4. **`apps/node/src/{main,channel-host,file-transfer}.ts`**：
   - `file-transfer.ts` 导出 `fetchAuthorizedAttachmentBytes(config, { url, agentId, signal? })`（复用同源校验、Bearer 鉴权、60s 超时与 25 MiB 硬上限）；`main.ts` 注入 `stageExternalFile`，`channel-host.ts` 注入 `fetchAttachmentBytes` 并兼容飞书结构化 `FeishuStatusReport` 日志输出。
5. **`apps/im-server/src/personal-actions.ts`** 与 **`packages/product-contracts/src/im-gateway-{inputs,results}.ts`**：
   - `pa.action.status` 放行外部单聊写权限预检（继续拒绝外部群 `409 external_group_audience_unavailable`）；
   - `pa.action.prepare` 允许非主人外部单聊携带可审阅 UTF-8 文本（≤256 KiB）与静态光栅图片进入独立披露审核，对外部通道上 `content_review === 'unreadable'` 附件返回 `409 attachment_content_review_unavailable`；
   - `pa.action.complete` 扩展接受 `'not_sent'` 终态（同步更新 `im-gateway-inputs.ts` 与 `im-gateway-results.ts`）。

### Agent Context 影响说明（DSH 与外部 CLI 双主引擎对齐）

- **Consumer**：内置 DSH 根主 Agent（Global / PA / SingleThread）与外部 CLI 根主 Agent（Codex / Claude Code / Antigravity / 自定义 ACP，通过 `packages/cli-runtime/src/mcp/host-gateway.ts` 暴露 `send_message` 与 `download_attachment`）；子 Agent 保持禁用 `download_attachment` 与 `local_files` 隔离。
- **Context Lifecycle（Before → After）**：
  - **Before**：
    - `packages/dsh-integration/src/global-mode.ts`（`sendDescription` 与 `download_attachment` 描述）及 `message-arguments.ts`（`local_images` / `local_files`）表述为仅面向 Nano IM / Crewden IM；
    - `packages/cli-runtime/src/mcp/host-gateway.ts:230-256` 的 `send_message` 缺失 `local_images` / `local_files` 外部通道说明与体积/数量上限描述，`download_attachment` 未涵盖飞书/微信入站附件；
    - `packages/personal-assistant/assets/skills/nanoassistant-docs/references/{gateway-and-channels,troubleshooting}.md` 未记录飞书双向文件、飞书 `im:resource` 与微信出站文件。
  - **After**：
    - 同步更新 DSH（`global-mode.ts`、`message-arguments.ts`）与外部 CLI MCP 网关（`host-gateway.ts`）的 `send_message`、`local_images`、`local_files`、`download_attachment` 描述，准确说明支持可写 Crewden IM 以及已授权飞书（私聊/群聊）与个人微信（绑定主人私聊）会话与统一上限（文件 ≤25 MiB、图片 ≤10 MiB、合计 ≤5）；
    - 同步更新 `nanoassistant-docs/references/{gateway-and-channels,troubleshooting}.md`；核对 `nano-ongoing-work/SKILL.md` 无“仅限 Crewden IM”限制，无需重复改动；
    - 飞书入站通用文件沿用 `a_xxxxxx`（≤8 字符）与 `[Attachment: <name> (<mime>), attachment_id=...]` 投影，不引入 `[图片]` 误占位；不修改 `personal-security.ts` 静态前缀与 `fork-prefix-provider` 缓存锚点。
- **Validation**：除单元测试与双主引擎工具 schema/前缀测试外，在隔离节点上用**代表性真实模型**完成端到端交互验证（见下方 G2 审查安排）。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | platform-exempt | 无前端 HTTP API、组件或交互变更；`product-contracts` 仅调整节点↔服务端内部 WS 帧 `pa.action.complete`；Web 影子会话消费标准 `/im/v1/conversations/...` 附件 URL，通道设置页按既有 `required: { recommended_scopes, accepted_scope_sets }` 强契约渲染 `feishu.resource_access` |
| Desktop (macOS) | platform-exempt | 主窗口 WebView 共享 Web，桌面原生宿主无变更 |
| Desktop (Windows) | platform-exempt | 同上 |
| iOS | platform-exempt | 无客户端 HTTP/WS 协议或原生界面变更；iOS 影子会话消费中心 IM 标准附件 URL，`AgentChannelModels.swift` 按既有非可选 `required` 结构解码 `feishu.resource_access` |
| Node (macOS / Windows / Linux) | native-sync | `@nano/channels`、`@nano/personal-assistant`、`@nano/dsh-integration`、`@nano/cli-runtime`、`@nano/product-contracts`、`apps/node` 与 `apps/im-server` 完整实现飞书双向文件、飞书群聊显式发图、微信出站文件、PA 外部附件审核分流与 `im:resource` 运行期诊断 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| G1 代码正确性、隔离全栈端到端旅程、安全边界与契约一致性 | 1. 飞书私聊与 `team` 群聊双向收发文件（≤25 MiB）+ 群聊 `local_images`（含 `held_for_revalidation`）、触发源路由（IM 影子不回写）、离线自治与镜像后 BLOB 释放、`scope_skipped`/`contextOnly` 静默隔离、确定性入站错误回执与 `im:resource` 运行期 `limited` 诊断（严格匹配 Web/iOS `required` 嵌套结构且跨重连保留）是否端到端闭环；<br>2. 个人微信本人私聊出站通用文件（AES-128-ECB CDN + `file_item` + `media_type=3`、`≤25 MiB`、Phase 1 缺 `context_token`/超限 `not-sent`、影子同步与仅本人边界）是否在本地可控 HTTP twin 上真实走通；<br>3. 协作范围（`project`/`owner_only` 前置拦截）、PA 主人外部直发 / 非主人飞书私聊可审阅文本与图片独立披露审核（含 `pa.action.status` 预检、SHA-256 校验、零 `local_path` 泄露、崩溃可恢复补传与 `pa.action.complete(not_sent)`）/ 非主人外部二进制 fail-closed / PA 飞书群禁止、凭据守卫、私有审批拦截与 `receipt_of` 幂等是否零退化；<br>4. canonical `docs/specs/gateway/{external-channels,routing-delivery,personal-agent}.md` 归并、五端对齐与全仓门禁是否一致。 | `change-code-review` + `product-journey-review`（真实 IM Server + Gateway Node + 本地可控飞书/微信 HTTP twin 隔离全栈），实施后 | 审查最终 diff、隔离全栈端到端测试与运行产物（真实 IM Server HTTP/WS + Gateway Node + `scripts/e2e-wechat-twin.mjs` + 本地可控飞书 HTTP twin，覆盖入站文件→`download_attachment`→`send_message(local_files)`→外部平台收包与影子会话核验；遵守严禁向真实外部联系人发测试文件的边界）、全部单测/集成测试、`pnpm typecheck`、契约 pytest 与 `./scripts/docs-check` / `check_platform_parity.py` |
| G2 双主引擎模型可见 Context、随包 Skill 与代表性真实模型交互验证 | 1. DSH（`global-mode.ts` / `message-arguments.ts`）与外部 CLI MCP 网关（`host-gateway.ts`）的 `send_message` / `download_attachment` 工具说明及 `nanoassistant-docs` 随包文档是否准确对齐且无前缀缓存退化；<br>2. 飞书入站通用文件在真实模型上下文中是否稳定呈现 `a_xxxxxx` 且不出现 `[图片]` 占位；<br>3. 代表性真实模型在飞书/微信会话收到文件并要求整理后回发成品文件时，是否能基于当轮可见 Context 自主调用 `download_attachment(a_xxxxxx)` 读取原件并调用 `send_message(local_files=[...])` 直接发回原会话（而不误以为外部会话不支持附件或错误改走 `lark-cli`），且回答符合事实。 | `agent-context-review`（含代表性真实模型端到端交互取证），实施后 | 在隔离测试现场结合本机可用真实 LLM API（或明确记录环境无可用 API 时的真实受限条件与替代）执行真实模型轮次，保留原始 LLM 请求/响应日志与 DSH 会话轨迹 JSONL 定位交由独立审查者亲读核验，并结合双主引擎工具 schema、前缀缓存测试与 `nanoassistant-docs` diff 审查 |

**关键旅程录屏**: 不录：本次变更不涉及 Web / Desktop / iOS 界面布局、样式或客户端交互改动（影子会话沿用既有附件芯片展示，通道诊断沿用既有渲染组件），核心变化位于节点外部通道适配器、媒体暂存管线、PA 服务端审核门禁与双主引擎模型工具说明。

## 契约层增量 (delta-spec)

- Gateway External Channels：[specs/gateway/external-channels.md](specs/gateway/external-channels.md) 修改 `### Requirement: 飞书富文本与图片在飞书、内部 IM 和模型输入间保持语义`、`### Requirement: 飞书权限诊断只依据可信租户授权并允许降级`（明确运行期触发式 `im:resource` 诊断与重连保留）与 `### Requirement: 个人微信 channel 扫码连接、仅本人准入与富内容收发`。
- Gateway Routing and Delivery：[specs/gateway/routing-delivery.md](specs/gateway/routing-delivery.md) 修改 `### Requirement: 当前会话的 Agent 图片与文件回复具有统一交付语义`。
- Gateway Personal Agent：[specs/gateway/personal-agent.md](specs/gateway/personal-agent.md) 修改 `### Requirement: 披露审核实际消费待发图片与可审阅文本附件`。
- IM Conversations & Messages（`docs/specs/im/conversations-messages.md`）：`no spec delta`，中心 IM 25 MiB 通用文件上传、配额、安全下载头与鉴权语义零改动。

## 风险与回退

- **风险 1（两阶段发送中途失败导致残缺正文或锁死状态）**：Phase 1 上传全部媒体失败直接返回 `not-sent` 并清理未镜像 `turn_start` 帧与暂存（PA 侧经 `pa.action.complete(not_sent)` 收口）；仅 Phase 2 已发起发送后异常才标记 `unknown` 并交由 `receipt_of` 查询恢复。
- **风险 2（PA 非主人外部私聊附件 TOCTOU、路径泄露或 WS 帧超限）**：`local_path` 在进入 `ExternalStore.frames` 与影子消息前强制剥离；`pa.action.commit` 仅回传轻量 `attachment_snapshots` 元数据（含 `sha256`），节点走受控 HTTP `fetchAuthorizedAttachmentBytes` 拉取字节、校验 `sha256` 后落本地暂存再发往飞书，崩溃后 `flush()` 仍可从暂存补传至 `shadowId`；Node → IM 上行 WS 帧仅携带轻量 URL/元数据，不受服务端 2 MiB `maxPayload` 限制（IM → Node `pa.action.prepare` 图片审核沿用既有机制，客户端 `ws` 默认 100 MiB 上限）。
- **风险 3（飞书入站损坏/超大/缺权限文件或非团队群消息）**：`scope_skipped`/`contextOnly` 直接跳过下载且不向外部发错；正常触达消息的确定性失败经持久 outbox 双向反馈后完结，不产生重启重试死循环；大光栅图文件（>10 MiB）入站归一为 `application/octet-stream` 防止镜像 413。
- **回退**：全部改动位于独立分支 `unit/feat-1265-external-channel-files`，无破坏性数据库 schema 迁移，可直接整分支回退。

## 一次性部署迁移

无。复用现有 `ExternalStore.images`、中心 `message_images` 与 `agent_channel_status` 结构，无需停机迁移或一次性部署脚本。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离全栈 IM Server + Gateway Node（端到端验证） | `./scripts/e2e-down.sh --wt <worktree-runtime>` | `./scripts/e2e-up.sh --profile daily --wt <worktree-runtime>` | `curl -fsS http://127.0.0.1:<im_port>/healthz` |
| 本机微信 iLink + CDN 测试桩（`scripts/e2e-wechat-twin.mjs`） | 随测试进程退出或 `kill <pid>` | `node scripts/e2e-wechat-twin.mjs --port 0 --state <tmp>/wechat-twin.json` | `curl -fsS http://127.0.0.1:<twin_port>/__admin/health` |

**Review 驱动方式**：在 worktree `.worktrees/feat-1265-external-channel-files` 内核对最终 diff、实际产品组装接线、双主引擎工具说明/随包文档、真实模型交互原始日志/轨迹以及以下构建与测试：
1. 构建受影响包：`pnpm --filter @nano/product-contracts build && pnpm --filter @nano/channels build && pnpm --filter @nano/personal-assistant build && pnpm --filter @nano/dsh-integration build && pnpm --filter @nano/cli-runtime build && pnpm --filter @nano/node build && pnpm --filter @nano/im-server build`
2. 单元、通道 wire 与真实 IM/Node 集成测试：运行 `packages/channels/tests/{feishu,feishu-wire,wechat,wechat-upload-wire}.test.ts`、`packages/personal-assistant/tests/{external,external-media-staging,wechat-delivery-and-approvals,wechat-shadow-routing-and-stops,global-agent,personal-assistant}.test.ts`、`apps/node/tests/file-transfer.test.ts`、`apps/im-server/tests/{personal-disclosure,pa-disclosure-and-unreadable-attachments}.test.ts`、`packages/dsh-integration/tests/{capabilities,fork-prefix-provider}.test.ts`、`packages/cli-runtime/tests/` 相关测试，以及覆盖飞书+微信双向文件闭环的隔离全栈/本地 twin 端到端测试。
3. 代表性真实模型上下文交互验证：执行真实模型端到端轮次（飞书/微信入站文件 → 模型调用 `download_attachment` → 模型调用 `send_message(local_files)` 发回原会话），交接脱敏后的原始 LLM 请求日志与 DSH 会话轨迹 JSONL 供 G2 审查者亲读核验。
4. 全仓检查：`pnpm typecheck`、`NANO_TEST_BASE_REF=origin/develop pytest -q tests/contract/test_runtime_dependency_contract.py tests/contract/test_test_naming_and_size_contract.py tests/contract/test_evaluation_worker_wire.py`、`./scripts/docs-check`、`python3 scripts/check_platform_parity.py --base-ref origin/develop --head-ref unit/feat-1265-external-channel-files`。

**验收前置**：严禁无授权向真实飞书/微信外部联系人发测试文件（全部通道传输由本地可控 HTTP twin 与真实 IM Server / Node 验证）；真实模型上下文验证需本机有效 LLM API 配置（执行前检查本机配置并记录实测模型与日志路径）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-external-channel-files | 飞书双向文件、飞书群聊显式发图、微信出站文件与安全边界闭环 | 无 | A（单项） | `packages/channels/src/{feishu,file-name,index,wechat/{outbound,connection,inbound,index}}.ts`、`packages/personal-assistant/src/{external,external-store,global-agent,personal-assistant,managed-channels,runtime-assembly}.ts`、`packages/product-contracts/src/im-gateway-{inputs,results}.ts`、`apps/node/src/{main,channel-host,file-transfer}.ts`、`apps/im-server/src/personal-actions.ts`、`packages/dsh-integration/src/{global-mode,message-arguments}.ts`、`packages/cli-runtime/src/mcp/host-gateway.ts`、`packages/personal-assistant/assets/skills/nanoassistant-docs/references/{gateway-and-channels,troubleshooting}.md`、`scripts/e2e-wechat-twin.mjs`、对应单测/集成/全栈 twin 测试与 `docs/specs/gateway/{external-channels,routing-delivery,personal-agent}.md` | **[reviewer]** ① 飞书私聊（普通/Global/PA 主人）与 `team` 飞书群聊（普通/Global）均支持 ≤25 MiB 通用文件双向收发与群聊显式发图（含 `held_for_revalidation` 复核），飞书入站文件经 `download_attachment(a_xxxxxx)` 逐字节下载且镜像后释放本地 BLOB，IM 离线期间普通/Global 收发不阻塞、恢复后补同步不重发，触发源为内部 IM 影子会话时不回写飞书，`scope_skipped`/`contextOnly` 静默不发错，确定性入站失败经持久 outbox 双向反馈，缺 `im:resource` 保持基础连接并按 Web/iOS `required` 嵌套契约上报 `limited` 诊断且跨重连保留；② 个人微信本人私聊在真实本地 HTTP twin 上走通出站 ≤25 MiB 通用文件（`media_type=3` + AES-128-ECB CDN + `file_item`）与影子同步，缺 `context_token`/超限在 Phase 1 确定返回 `not-sent` 不写影子失败气泡，非本人与影子触发边界严格生效；③ `project`/`owner_only` 非主人外部发送前置拦截、PA 主人外部私聊任意合规文件直发、PA 非主人飞书私聊经 `pa.action.status` 预检、独立披露审核、SHA-256 校验（零 `local_path` 泄露、崩溃可恢复影子补传、Phase 1 `not_sent` 收口）放行可审阅 UTF-8 文本与静态光栅图且对不可审阅二进制 fail-closed、PA 飞书群维持拦截、凭据守卫/私有审批/路径脱敏/`receipt_of` 全数生效；④ DSH 与外部 CLI 双主引擎工具描述、`nanoassistant-docs` 随包文档、前缀缓存稳定及代表性真实模型端到端交互轨迹经独立 `agent-context-review` 核实一致。<br>**[worker]** 上述全部包构建、单测、本地 HTTP 飞书/微信 twin 与真实 IM/Node 集成测试、代表性真实模型端到端验证、`pnpm typecheck`、契约 `pytest`、`./scripts/docs-check`、`check_platform_parity.py` 全绿；完成 G1/G2 独立审查并零遗留闭环、归并 delta-spec、归档 unit 且通过 `check_change_unit_archived.py`。 |
