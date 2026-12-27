# refactor-1057-unify-external-media-staging: 统一外部通道附件暂存与原生 Nano IM 媒体存储下载管线

## Relations

- Depends on: 无
- Blocks: 无
- Related: `feat-986`, `feat-1004`, `bugfix-1044`

## 原始诉求

用户原话：

> “外部通道的和原生nano IM的聊天有必要分开两种不同的逻辑吗？”
> “对的，我觉得这个逻辑对了”

Agent 解读（已获用户确认）：外部渠道（飞书、个人微信）的入站媒体字节在节点本地 `external.sqlite3` 中只承担**同步到中心 IM 之前的在途暂存（in-flight staging）**职责；一旦入站消息完成准入（`accepted = 1`）并成功镜像到 IM Server（获得规范的 `/im/v1/conversations/...` `ChatAttachment` 附件引用），立即释放 `external.sqlite3` 中的本地二进制 `data` BLOB，仅保留轻量的 Agent 归属 `url -> uploaded` 元数据映射，后续所有 `download_attachment` 与多模态 `image()` 读取统一收敛到**同一套原生 Nano IM HTTP 鉴权流式下载与配额/权限管线**。

## 澄清记录

- Q1: 对于已完成内部 IM 影子会话镜像的外部渠道入站附件（`external:<agent>:*`），节点本地 `external.sqlite3` 是否需要长期保留另一套独立的二进制副本或独立淘汰策略？
  A: 不分开维护两套长期存储与下载逻辑。`external.sqlite3` 仅在消息尚未镜像至 IM Server（含 IM 离线自治期间）暂存媒体字节；镜像落定后立即释放本地 BLOB，统一走原生 Nano IM 附件服务流式读取与下载。

## 现状痛点

1. **双份永久持久化导致节点 SQLite 无限膨胀**：
   - 在 [`packages/personal-assistant/src/external-store.ts`](../../../../packages/personal-assistant/src/external-store.ts)（`images` 表）与 [`packages/personal-assistant/src/external.ts`](../../../../packages/personal-assistant/src/external.ts) 中，飞书与个人微信入站图片、通用文件、视频与原声语音（单文件最高 25 MiB）在上传并镜像至 IM Server（`mediaHttp.upload` 落入 IM `message_images` / `attachment_storage`，受中心 1 GiB/主人与 10 GiB/服务配额统一管理）后，`external.sqlite3` 仍永久保留完整 `images.data` 二进制 BLOB（Personal Agent 更是仅消费中心 IM 转发消息却在本地永久留存冗余副本）；出站暂存 `external:out:*` 图片在双端投递完成后亦未在主干统一清理。
2. **下载与多模态读取分叉为两套平行逻辑**：
   - [`apps/node/src/file-transfer.ts`](../../../../apps/node/src/file-transfer.ts) `downloadAttachment()` 与 [`apps/node/src/main.ts`](../../../../apps/node/src/main.ts) `downloadImage()` 按 `url.startsWith('external:')` 永久分叉：原生 IM 附件走实时 HTTP 流式鉴权下载（含 `ctx.messaging.access` 会话实时权限核验、60s 超时与 25 MiB 流式边读边算 `sha256`），而外部渠道附件即使早已镜像到 IM 影子会话，仍全量同步把 SQLite BLOB 读入 Node 内存再写盘，既重复占用内存与磁盘，也绕过了中心会话撤权/解散后的统一媒体访问控制。

## 目标状态

1. **`external.sqlite3` 纯暂存化**：
   - 入站附件（`external:<agent>:*`）在尚未完成准入或尚未镜像至 IM Server 前保留本地暂存字节以支撑离线自治与崩溃恢复；一旦关联入站消息 `accepted = 1` 且已镜像至 IM Server（`mirror` 非空且 `images.uploaded` 已记录规范 `/im/v1/conversations/...` 附件描述），立即将本地 `images.data` 释放为零字节（`blob_released = 1`），仅保留几百字节的 `(url, agent_id, media_type, file_name, uploaded)` 映射记录（存量数据库在 `flush()` 时自动渐进回收历史已镜像 BLOB）。
   - 出站暂存图片（`external:out:*`）在外部平台发送到达终态（或仅内部影子投递）且 IM 影子 `message_completed` 帧确认（`mirrored = 1`）后立即删除整行记录。
2. **读取与下载单管线收敛**：
   - `download_attachment(attachment_id)` 与多模态 `image(url, agentId)` 收到 `external:` 引用时，先在 `ExternalStore` 校验该引用严格归属当前 `agentId`；若仍处未镜像的本地暂存态则直接读取暂存字节（保持 IM 离线自治不变），若已镜像释放则解析出 `uploaded.url`（`/im/v1/conversations/<shadowId>/...`）并直接交由**同一套原生 Nano IM HTTP 鉴权流式下载与图片获取管线**执行。

## 用户侧验收标准（不变性）

重构面向节点内部媒体暂存生命周期与读取管线收敛；终端用户在飞书/微信/内置 IM 收发图文与文件，以及 Agent 在线或离线消费图片与调用 `download_attachment(attachment_id)` 的外部可观察体验保持一致（唯一可观察改善为节点本地 `external.sqlite3` 不再随历史外部附件无限增长，且撤权后的历史会话附件与原生 IM 遵循一致的中心访问控制）。

### Requirement: 已同步外部渠道附件与原生会话附件共用一致的下载与多模态读取体验

#### Scenario: 已镜像的外部渠道文件、语音与图片按原短标识下载落盘
- **GIVEN** 用户通过个人微信或飞书向某 Agent 发送合规文档、原声语音或图片，且该消息已准入并同步至内部 IM 影子会话（节点本地暂存二进制已释放）
- **WHEN** 该 Agent 调用 `download_attachment(attachment_id)` 下载该消息对应的短引用 `a_xxxxxx`（无论来自入站消息、`inbox` 或历史 `read_messages`）
- **THEN** 文件通过原生 Nano IM 鉴权流式管线下载至受控目录（`<workspace>/.nano-downloads/<attachment_id>-<sanitized_name>` 或 `<nodeHome>/downloads/<agentId>/`），返回与变更前完全一致的 `{ attachment_id, local_path, file_name, content_type, byte_size, sha256 }`，保留原始文件名/扩展名与幂等原子覆写行为。

#### Scenario: 已镜像的外部渠道图片在延迟批次或收件箱多模态读取中正常展示
- **GIVEN** 外部渠道入站图片消息已同步至内部 IM 影子会话并释放本地暂存 BLOB
- **WHEN** Global Agent 稍后读取 `inbox` 加载该图片，或 SingleThread Agent 在群背景延迟批次到期时读取该图片构造多模态模型输入
- **THEN** 节点通过映射的规范 IM 附件地址透明拉取图片字节并传入模型，Agent 对图片内容的理解与回复表现与变更前一致。

### Requirement: 中心 IM 离线或尚未同步期间外部渠道本地暂存自治保持不变

#### Scenario: IM 不可达期间外部渠道图文与附件下载继续离线工作
- **GIVEN** 中心 IM 服务暂时不可达，普通 Agent 通过飞书或个人微信收到带图片或通用文件的消息
- **WHEN** 该 Agent 在离线期间读取入站图片或调用 `download_attachment(attachment_id)`，且随后中心 IM 恢复连接完成影子会话补同步
- **THEN** 离线期间图片读取与 `download_attachment` 直接从本机暂存字节成功完成，不因中心 IM 不可达而失败；中心 IM 恢复并完成该消息镜像后，本地暂存二进制自动释放，后续再次下载无缝切换至中心 IM 流式读取。

### Requirement: 跨 Agent 附件隔离、受控目录限制与出站图片投递保持不变

#### Scenario: 越权引用与非受控 URL 仍被拒绝且不留残留文件
- **WHEN** 某 Agent 尝试用其他 Agent 的 `external:` 引用、任意外部网页 URL 或已失权的影子会话附件调用 `download_attachment` 或读取图片
- **THEN** 请求被立即拒绝且受控下载目录不残留任何半截临时文件，与变更前一致。

#### Scenario: 外部渠道出站图片双端送达与暂存清理
- **WHEN** Agent 向飞书或微信会话回复或显式发送图片，且外部平台投递与内部 IM 影子会话同步均已完成
- **THEN** 外部聊天与内部 IM 影子会话均按既有表现展示图片，且本地 `external:out:*` 出站暂存记录被清理。

## 影响范围

- `packages/personal-assistant/src/external-store.ts`：`images` 表新增向后兼容列 `blob_released` 与 `inbound_id`、部分索引 `images_unreleased`、轻量元数据/解析查询 `imageMeta()` / `attachmentSource()`、入站已镜像 BLOB 释放与存量渐进回收 `releaseMirroredInboundBlobs()`，以及出站 `deleteOutboundStagingImage()`。
- `packages/personal-assistant/src/external.ts`：入站写盘记录 `inbound_id`，在 `accept()` 与 `mirrorAdmitted()` / `flush()` 双端条件满足时即时释放入站暂存 BLOB、在出站双端收敛后删除 `external:out:*`，暴露 `resolveAttachment(url, agentId)` 供宿主区分 `staged` 与 `mirrored`。
- `apps/node/src/file-transfer.ts` 与 `apps/node/src/main.ts`：`downloadAttachment()` 与统一抽出的 `fetchAuthorizedImageBase64()` 在收到 `external:` URL 时经 `resolveAttachment()` 验权分流——`staged` 走本地暂存，`mirrored` 委托至同一原生 Nano IM HTTP 流式下载/读取实现。
- `docs/specs/gateway/routing-delivery.md`：更新 `Agent 可通过短标识下载受保护会话附件` 条款，将外部通道附件语义从“永久直接读取本地外部存储”更新为“镜像前本地在途暂存自治、镜像后释放本地字节并统一走原生 IM 实时鉴权流式读取”。

## 迁移与回滚策略

- **平滑在线升级（零停机迁移）**：`ExternalStore` 使用幂等 `ALTER TABLE images ADD COLUMN blob_released INTEGER NOT NULL DEFAULT 0` 与 `ADD COLUMN inbound_id TEXT`，保持原有 `data BLOB NOT NULL` 列约束兼容（释放时置 `data = zeroblob(0), blob_released = 1`）。既有节点升级重启后，首次 `flush()` 通过部分索引 `WHERE blob_released = 0` 自动扫描并释放历史上已满足 `accepted = 1`、`mirror` 非空且 `uploaded` 非空的存量入站附件 BLOB（对旧库 `inbound_id IS NULL` 行通过 `inbound.body` 附件 URL 关联核实），未镜像行原样保留暂存。
- **回滚策略**：若需回退代码提交，新列在旧代码中被忽略；尚未镜像的在途消息仍持有完整 `data` BLOB 不受影响，已镜像的历史消息在 Web / Desktop / iOS 影子会话及中心 IM `message_images` 中的权威原件完全未变。
