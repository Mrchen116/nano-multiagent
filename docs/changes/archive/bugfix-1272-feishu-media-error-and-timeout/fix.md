# bugfix-1272: 修复飞书入站图片/文件失败对称性、PA 多唤醒及外发上传超时

## Relations

- Related: [feat-1265-external-channel-files](../archive/feat-1265-external-channel-files/spec.md)（PR `#1066`，合入提交 `3a270cc34`）

## 原始报告

J 在复盘 `#1066` 飞书附件收发时引用：

> 飞书/微信传文件（#1066）：合入前未走真实外发，且代码里飞书收图片与收文件的错误处理、失败后是否多唤醒 PA、上传显式超时几处不对称，待用针对性测试确认实际影响。

J 指示：

> 那你是不是可以用主分支的代码去测一下飞书的？看下是否有问题。我记得我们有专门的飞书bot是用来测的。而且这个事情是你没做好，为什么你当时没有去测？微信的可以先跳过，先把飞书的给闭环。

## 现象 / 复现

在最新 `origin/develop`（`aa4b06ae9de30132a6d17559fa6e8caea5114223`，含 `#1066` 合并提交 `3a270cc34`）上通过隔离复现脚本（真实 Fastify IM Server + 真实 SQLite `personal_observation_event` 触发器 + 真实 `ExternalChannels` / `FeishuConnection` + 本地 loopback 模拟飞书 HTTP）逐一复现：

1. **飞书入站文件确定性失败后多唤醒 PA**：
   - 当飞书入站文件触发确定性失败（>25 MiB、0 字节或缺少 `im:resource`）时，Gateway 已通过 `reportInboundFileFailure` 直接向飞书发出中文报错，本地普通 Agent 未被调用（`receive` 调用次数为 `0`）。
   - 但随后 `flush()` 将改写后的 `[文件: huge.zip]` 占位消息镜像写入 IM 时，写入的 `provider_message_facts.scope_skipped` 为 `false`。
   - 真实 IM SQLite 触发器 `personal_observation_event` 据此生成 `1` 条 `pa_source_events (state='pending')` 并下发 PA 唤醒帧；**PA 自带飞书通道**与**被 PA 观察的普通/Global Agent 飞书通道**均复现该多唤醒现象。
2. **飞书入站图片与入站文件错误处理及跳过保护不对称**：
   - **缺 `im:resource`（99991672）**：入站文件发出 1 条确定性中文报错、撤回 THINKING 表情并标记 `accepted=1`；入站图片直接抛出 `FeishuPermissionError`，0 条用户报错、不撤表情，`inbound` 表残留 `accepted=0` 并在 `recoverAgent` 中无限退避重试。
   - **0 字节资源**：`FeishuConnection.file()` 抛出 `FeishuFileValidationError('feishu_file_empty')`；`FeishuConnection.image()` 未校验空字节，直接返回 `bytes=0` 的空 Buffer。
   - **超限大小**：`file()`（>25 MiB）抛出 `FeishuFileValidationError` 走确定性反馈；`image()`（>20 MiB）抛出普通 `Error`，不触发确定性反馈且同样滞留 `pendingAdmissions`。
   - **`scope_skipped` 跳过保护**：`owner_only` 群非主人消息中，入站文件正确跳过下载（`fileGetCalls=0`），但入站图片仍发起下载（`imageGetCalls>0`）；若拉取群历史（`contextOnly=true`）遇到图片下载失败也会直接抛错阻断入站。
3. **飞书外发上传缺少显式超时**：
   - 配置 `fileTimeoutMs=150` / `imageTimeoutMs=150` 对接本地无响应 loopback 服务端：入站下载 `conn.file()` 在 151ms 精准超时；出站 `conn.send(..., files)`（`POST /open-apis/im/v1/files`）与 `conn.send(..., images)`（`POST /open-apis/im/v1/images`）在 602ms 后仍无限挂起。

## 根因

- **原始设计意图与必须保住的不变量**（追溯自 [feat-1265](../archive/feat-1265-external-channel-files/design.md) 与 [docs/specs/gateway/external-channels.md](../../specs/gateway/external-channels.md)）：
  - `feat-1265` 在既有飞书收图能力上新增通用文件双向收发，要求：入站确定性失败须给原会话与 IM 影子同步可读提示且不死循环；两阶段外发中 Phase 1 上传失败须确定性分类为 `not-sent`（不发出任何飞书消息、清理暂存字节）；既有契约 `Scenario: 飞书群历史中的纯图片消息可作为后续上下文` 要求 `contextOnly: true` 的群历史纯图片在可正常下载时不得被无条件丢弃；`Scenario: 飞书预处理失败反馈回原对话` 要求图片/附件预处理失败均反馈原会话与影子会话。
- **问题 1 根因（`packages/personal-assistant/src/external.ts:698-736`，引入于 `3a270cc34`）**：
  - `reportInboundFileFailure` 沿用了 `accept + flush` 把占位消息镜像入 IM 的做法，但遗漏了像微信审批口令（`external.ts:426`）那样将 `row.input.metadata.scope_skipped = true` 写入入站记录，导致 `mirrorAdmitted`（`external.ts:1648`）向 IM 上报 `scope_skipped: false`，命中 `apps/im-server/src/schema.sql:682` 的 `personal_observation_event` 触发器并创建 `pa_source_events` 唤醒 PA。
- **问题 2 根因（`packages/personal-assistant/src/external.ts:505-532` 与 `packages/channels/src/feishu.ts:465-488`，历史遗留与 `3a270cc34` 仅补齐 `file` 分支导致分叉）**：
  - `feat-1265` 仅为 `part.type === 'file'` 补齐了 `skipFileDownload`、`FeishuFileValidationError`（空/超限）与 `formatDeterministicInboundFileError` + `reportInboundFileFailure`，未同步收口 `part.type === 'image'`。
  - 修复时须注意区分 `scope_skipped` 与 `contextOnly`：`scope_skipped=true` 一律跳过图片与文件下载；`contextOnly=true` 对文件保持跳过下载，对图片保留正常历史下载以保住群历史纯图片上下文不变量，但一旦 `contextOnly` 图片下载触发确定性失败则仅记录 `onError` 并静默忽略该附件，既不阻断入站也不向群聊刷报错。
- **问题 3 根因（`packages/channels/src/feishu.ts:207-208,318-354`）**：
  - `@larksuiteoapi/node-sdk@1.74.0` 默认 `defaultHttpInstance = axios.create()` 未设超时（`timeout: 0`），且 `im.v1.file.create` / `im.v1.image.create` 不透传调用级 `timeout/signal`。`FeishuConnection` 仅为入站 `downloadResource` 加了 `Promise.race` 超时，未通过自定义 `httpInstance` 包装或显式超时边界约束 Phase 1 上传，导致上传在网络黑洞下永不返回。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 代码与集成正确性 | 1) 飞书入站图片/文件确定性失败是否统一收口、不滞留 `pendingAdmissions`、不破坏 `contextOnly` 群历史正常图片、且通过 `scope_skipped=true` 阻止 PA 多唤醒（含 PA 自带通道与普通 Agent 影子通道）？<br>2) 飞书 Phase 1 图片/文件上传超时是否真正中止底层请求并以 `not-sent`（`feishu_upload_timeout`）清理暂存？<br>3) 是否未混入微信改动、未破坏现有契约或测试？ | `change-code-review` | 独立审查者核对 `packages/channels`、`packages/personal-assistant`、`apps/im-server` 测试与 diff；复核针对性单测与真实 Fastify IM + SQLite 触发器集成测试结果。注：真实飞书平台验收受限于专用测试账号用户 OAuth 尚未获本人重授权，本 PR 明确不以模拟结果冒充真实平台通过，待授权后另行在原主干 `aa4b06ae9` 与修复版上用同一合成文件对照实测。 |

**关键旅程录屏**: 不录：本 bugfix 仅涉及 Gateway 飞书渠道传输与入站失败收敛逻辑（无 Web/Desktop/iOS 前端界面改动），不涉及可视化旅程变更。

## 修复

1. **修复飞书入站失败镜像多唤醒 PA 与 PA 非主人影子群镜像受阻（`packages/personal-assistant/src/external.ts`、`external-store.ts`、`packages/product-contracts/src/im-gateway-inputs.ts`、`apps/im-server/src/gateway-agent-messages.ts`、`apps/im-server/src/schema.sql`、`src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`）**：
   - 将 `reportInboundFileFailure` 统一为 `reportInboundMediaFailure`，在 Gateway 发出确定性失败提示前写入 `row.input.metadata.scope_skipped = true`，并清理同一入站消息先前已暂存但未镜像的本地 BLOB（`deleteInboundStagingImages`）。
   - 失败提示本身不再以 `turn_start` + `message_completed` 的普通 Agent 气泡镜像到 IM，而是通过 `node.system_message` 携带受控 `system_notice: { kind: 'inbound_media_rejected', source_agent_id }` 写入影子会话：
     - IM `publishSystemMessage` 严格校验 `inbound_media_rejected` 仅允许指向该 Agent 自身经验证的外部影子会话（PA 复用 `incomingExternalSource` 鉴权、普通 Agent 校验 `external_source` + `config_agent_id` + `write`），既让 PA 群聊/非主人影子会话能正常记录预检失败提示（不触发 `403 personal_reviewed_delivery_required` 与帧滞留），又不放松其他消息的 `personal_reviewed_delivery_required` 边界；
     - IM `personal_observation_event` 触发器（`schema.sql:692`，`db.ts:46` 启动自动重建）豁免 `inbound_media_rejected`，彻底阻止 PA 自带飞书单聊/群聊及被 PA 观察的普通/Global Agent 飞书影子通道被多唤醒。
2. **统一飞书入站图片与入站文件错误处理及跳过/静默降级保护（`packages/channels/src/feishu.ts`、`index.ts`、`packages/personal-assistant/src/external.ts`）**：
   - 扩展 `FeishuFileValidationError` 支持 `feishu_image_empty` 与 `feishu_image_too_large`（`FeishuMediaValidationCode`）；`downloadResource` 对图片与文件统一校验 0 字节与上限（图片 20 MiB、文件 25 MiB）。
   - `admitInput` 对 `scope_skipped=true` 统一跳过图片与文件下载；对 `contextOnly=true` 保持文件跳过、保留群历史有效图片下载（保住 `Scenario: 飞书群历史中的纯图片消息可作为后续上下文`）；对 `contextOnly=true` 或实时到达的未 `@Bot` 群背景消息（`isGroup=true && addressed_to_agent===false`）遇到确定性下载错误时记录 `onError` 并静默降级，既不向群聊刷报错，也不吞掉同一条 Post 的文字背景。
   - 直接面向 Bot 的私聊、`@Bot` 或回复 Bot 的入站图片/文件确定性失败（缺 `im:resource`、0 字节、超限）统一走 `reportInboundMediaFailure`，发送可读中文提示、撤回 THINKING 表情、落定 `accepted=1`（不再滞留 `pendingAdmissions` 死循环）。
3. **补齐飞书 Phase 1 外发上传显式超时与请求中止（`packages/channels/src/feishu.ts`）**：
   - 通过 `AsyncLocalStorage` + `createTimedFeishuHttpInstance()` 包装 SDK `defaultHttpInstance` 并仅注入 per-call `AbortSignal`（移除与 `setTimeout` 同毫秒竞态的 Axios `timeout`），由 `callUploadResource` 与 `downloadResource` 单一持有超时定时器，约束 Phase 1 `im.v1.image.create`（内嵌图与显式图，默认 30s / `imageTimeoutMs`）与 `im.v1.file.create`（默认 60s / `fileTimeoutMs`），同时在 `callResource` / `callUploadResource` / `downloadResource` 中识别底层传输超时（`ETIMEDOUT`、`TimeoutError`、含 `timeout` 的 `ECONNABORTED`）统一归类为 `feishu_upload_timeout`（`not-sent`）或下载超时提示，且保持 Phase 2 `this.call(...)` 的 `unknown` 语义不变。
   - Phase 1 上传超时实际中止底层 HTTP 请求，并以 `RelayDeliveryError(..., 'not-sent', 'feishu_upload_timeout')` 确定性失败，确保零 Phase 2 消息发出、清理未镜像占位与暂存字节，不改变 Phase 2 `unknown` 语义。
4. **加固跳下/静默降级纯媒体镜像与 `metadata.content_parts` 同步裁剪（`packages/personal-assistant/src/external.ts`）**：
   - `admitInput` 过滤未下载附件后同步裁剪 `row.input.metadata.content_parts`（仅保留 `text` 片段及已落盘 `attachments` 中存在的媒体 URL；无剩余则删除 `content_parts`），避免群背景图文/文件降级后在 `SingleThread` 中产生误导性 `Unsupported image media type` 或 `CurrentInputImageError`。
   - 当跳过下载（`owner_only` / `contextOnly` 文件）或群背景静默降级后既无正文又无存活附件时，标记 `row.input.metadata.scope_skipped = true`；同时 `mirrorAdmitted` 对非微信纯空附件消息回退为可读占位（`[图片]` / `[文件: <name>]`），确保直连真实 IM `POST /messages` 返回 200（0 HTTP 400、0 `mirror_failed`）、PA `POST /external-incoming` 不落空白气泡且不生成误唤醒 `pa_source_events`；正常下载成功的单图/单文件仍保持 `content=""`，图文 Post 中有效文字仍保持 `scope_skipped=false`。

## 验证

- **编译、类型检查与生成契约**：全部受影响工作区包（`@nano/product-contracts`、`@nano/channels`、`@nano/personal-assistant`、`@nano/im-server`、`@nano/node` 等）`tsc` 编译通过，`generate-client-contracts.ts --check`、`generate-desktop-http.ts --check`、`docs_check.py`、`change_unit_ids.py check`、`tests/contract/test_runtime_dependency_contract.py`（17/17）均通过。
- **针对性复现与回归测试（模拟飞书 HTTP + 真实 Fastify IM Server / 真实 `app.im.gateway.handle` / 真实 SQLite 触发器 / 真实 `SingleThread` 模型输入）**：
  - `vitest run packages/channels/tests/feishu.test.ts packages/channels/tests/feishu-files.test.ts packages/personal-assistant/tests/external-channel-files.test.ts apps/im-server/tests/external-ingress.test.ts`：**4 文件 19/19 通过**，覆盖：
    - 飞书入站空图/超限图与文件错误类型对称；
    - Phase 1 文件/显式图/内嵌图上传超时中止底层请求并返回 `not-sent`（`feishu_upload_timeout`）、零 Phase 2 发送；底层先抛 `ECONNABORTED`（timeout）/ `ETIMEDOUT` 时仍稳定分类为 `feishu_upload_timeout` 与下载超时文案，且 Phase 2 `im.v1.message.create` 遇 `ETIMEDOUT` 仍保持 `unknown` 语义；
    - 飞书入站图片缺 `im:resource`/空/超限确定性反馈、撤回 THINKING、`pendingAdmissions=0`、多图半成功 BLOB 清理；
    - `scope_skipped` 零下载、`contextOnly` 群历史正常图保留与异常静默降级、未 `@Bot` 实时群背景图文/文件失败静默降级且保留文字上下文；
    - **真实 `SingleThread` 模型输入回归**（`external-channel-files.test.ts`）：群背景图文 Post（文字+失败图片）、`contextOnly` 图文（文字+跳过文件）、未 `@Bot` 单独超限文件在后续 `@Bot` 时汇入 `session.submit`，实证有效文字完整保留、零 `Unsupported image media type` / `[Image unavailable:` 占位、零 `CurrentInputImageError`；
    - 经真实 Fastify IM Server（`POST /messages` + `POST /external-incoming`）+ `checkNodeChatOperation` + `app.im.gateway.handle` + `publishSystemMessage` + SQLite `personal_observation_event` 触发器验证：
      - `pa_owner_dm`、`worker_dm_observed_by_pa`、`pa_team_group_mentioned` 三种拓扑下直面 Bot 的入站文件/图片确定性失败均产出 `0` 条 `pa_source_events`、`0` 次 PA 唤醒、`0` 报错、`0` 滞留未镜像帧，内部会话 `403` 拒绝，随后正常文件仍唤醒 PA；
      - `non_pa_real_im` 与 `pa_real_im` 两种拓扑下 `owner_only` 群纯图、`team` 未 `@Bot` 纯图/纯文件、`contextOnly` 纯文件直连真实 IM 均以 `[图片]` / `[文件: <name>]` 镜像成功（`0` HTTP 400、`0` `mirror_failed`、`0` 空白气泡、`0` `pa_source_events`、`0` 群报错），同条图文 Post 有效文字保持 `scope_skipped=false` 并裁剪 `content_parts`，正常纯图仍保持 `content=""`。
  - 扩大回归：`packages/channels/tests/`（含 `wechat.test.ts`、`wechat-inbound.test.ts`）、`packages/personal-assistant/tests/`（`external.test.ts`、`external-channel-files-diagnostics.test.ts`、`external-media-staging.test.ts`、`single-thread.test.ts`、`global-agent.test.ts`、`personal-assistant.test.ts` 等）、`apps/im-server/tests/collaboration-scope.test.ts`、`apps/im-server/tests/personal-agent.test.ts` 全部通过。
- **真实飞书平台对照验收状态（明确边界）**：
  - **基准主干 `origin/develop`（`aa4b06ae9`，含 `#1066` `3a270cc34`）已通过真实飞书闭环实测**（专用测试 Bot `测试agent` + 非 default `e2e-feishu-testagent` + 专用 1:1 私聊 `oc_3b9bdbedb101b1b9ccf6353ac68c4777` + 合成无敏感 CSV `quarterly-sales.csv`，40B，SHA-256 `860b41c803ce1aae77e2ad56b5fddfe2f0f2a1f8fc9fc103fee395d18ccab385`）：
    - 真实用户发出文件 `om_x100b7c5c21a640a4b4c1efb1397b1c2` -> `e2e` 经 `download_attachment` 读取并计算后调用 `send_message(local_files)` 发回原生飞书文件消息 `om_x100b7c5c3c62e4a0b1b7056adae0f2e`（`file_key=file_v3_0018u_5069aabd-a09c-4bf9-afa0-2d1cffdf5edg`，`sales-summary-F1066-baseline-aa4b06ae9-efd2067c.csv`）；
    - 用户侧经 `lark-cli +messages-resources-download --as user` 下载核实：42B，SHA-256 `833d915809d535c9183ab1c8b2ad14c47ae1de60da13e6c828f49999fe2d181b`，正文为 `total_q1,total_q2,grand_total\n215,385,600\n`；
    - IM 影子会话（`c_kx234t`）入站无 `[图片]` 占位且 SHA-256 与原文件一致，出站附件 SHA-256 与飞书下载文件一致、零 `local_path` 泄漏；`external.sqlite3` 入站 BLOB 已释放（`octet_length(data)=0, blob_released=1`）、出站暂存 `external:out:*` 为 0、未镜像帧为 0。
  - **修复版 `bugfix-1272`（`4a6a45465`）已用同一份合成文件通过真实飞书闭环对照实测**（同一专用测试 Bot `测试agent` + `e2e-feishu-testagent` + 专用私聊 `oc_3b9bdbedb101b1b9ccf6353ac68c4777` + 同一 `quarterly-sales.csv`，40B，SHA-256 `860b41c803ce1aae77e2ad56b5fddfe2f0f2a1f8fc9fc103fee395d18ccab385`）：
    - 真实用户发出文件 `om_x100b7c4e795fe0a0dd707e7cf2cf3b3` + 文本指令 `om_x100b7c4e7973b8a0dda7d6645a069bf` -> `e2e` 经 `download_attachment` 读取并计算后调用 `send_message(local_files)` 发回原生飞书文件消息 `om_x100b7c4e77cf38a0dd4c447f5633d01`（`file_key=file_v3_0018u_e1e90bc9-3451-408b-adcb-fd45a2369a7g`，`sales-summary-F1066-bugfix-1272-4a6a45465-646f0747.csv`）及文本回复 `om_x100b7c4e763490b0dfece269d42dafd`；
    - 用户侧经 `lark-cli +messages-resources-download --as user` 下载核实：**42B，SHA-256 `833d915809d535c9183ab1c8b2ad14c47ae1de60da13e6c828f49999fe2d181b`**（与主干基准实测逐字节一致），正文为 `total_q1,total_q2,grand_total\n215,385,600\n`；
    - IM 影子会话（`c_i391kv`）：入站消息 `a230731d343d4ce68dfb7eb9d78a8b58` 正文为空（无 `[图片]` 占位）、`message_images` 40B SHA-256 与原 CSV 完全一致；出站消息 `29573c6c949b436c99621b16bdac1fbf` 附件 `message_images` 42B SHA-256 与飞书下载文件完全一致、零 `local_path` 泄漏；`external.sqlite3` 入站 BLOB 已释放（`octet_length(data)=0, blob_released=1, uploaded=1`）、出站暂存 `external:out:*` 为 0、未镜像帧为 0；`e2e-down.sh` 正常退出且飞书监听锁已移除。
  - **实测范围边界**：真实飞书平台已完成私聊双向文件收发、下载逐字节核对与影子镜像对照（主干 `aa4b06ae9` 与修复版 `4a6a45465` 均通过）；真实飞书群聊/PA 通道及 3 处异常边界（超限/空/缺 `im:resource`/上传超时）仍由隔离自动测试与真实 IM Server + SQLite 触发器集成测试覆盖。
