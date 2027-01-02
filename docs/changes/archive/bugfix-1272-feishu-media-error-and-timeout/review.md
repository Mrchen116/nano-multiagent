# bugfix-1272: Review

## 范围与版本

- 本次问题与需求/设计位置：[fix.md](fix.md)（关联 [feat-1265-external-channel-files](../feat-1265-external-channel-files/spec.md)、[docs/specs/gateway/external-channels.md](../../../specs/gateway/external-channels.md)）
- 实际 `executed_base` / `validated_at`：`aa4b06ae9de30132a6d17559fa6e8caea5114223` / `02e8cc6c8`
- 最终 `effective_base` / `effective_through` 与保留依据：`2d16a620c7abfa790f287943cb28724518efacfb` / `02e8cc6c8`（PR `#1076` 合入前经外部 Agent Review 提出 3 项问题并独立核实成立后，提交 `02e8cc6c8` 修复并补齐真实 Fastify IM + 真实 `SingleThread` + 底层传输超时回归；随后经独立审查者 `c2cccc7a` 对 `264480c9a..02e8cc6c8` 全量核验并复跑 10 个测试文件 51/51 通过，给出 `Approved`）
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 1. 飞书入站图片/文件确定性失败统一收口、不滞留 `pendingAdmissions`、清理半成功多图暂存 BLOB、保住 `contextOnly` 群历史正常图、静默降级未 `@Bot` 群背景、跳过 `scope_skipped`，且通过 `scope_skipped=true` + 非唤醒 `inbound_media_rejected` 系统提示阻止 PA 多唤醒（含 PA 单聊/群聊及普通 Agent 影子通道） | `change-code-review` · 独立审查者 `480cfb75` · `full` + `patch`/`closure`（3 轮） | pass | 经独立审查核验 `packages/channels/src/feishu.ts`、`packages/personal-assistant/src/external.ts`、`external-store.ts`、`packages/product-contracts/src/im-gateway-inputs.ts`、`apps/im-server/src/gateway-agent-messages.ts`、`apps/im-server/src/schema.sql:692` 及真实 `app.im.gateway.handle` 集成测试（`apps/im-server/tests/external-ingress.test.ts` 覆盖 `pa_owner_dm`、`worker_dm_observed_by_pa`、`pa_team_group_mentioned` 三种拓扑：0 `pa_source_events`、0 PA 唤醒、0 错误、0 滞留帧，内部会话 403 拒绝）；Web/iOS 对 `inbound_media_rejected` 回退展示 `content` 一致。 |
| 2. 飞书 Phase 1 图片/文件上传显式超时与底层 HTTP 请求中止，不污染并发普通 SDK 调用、无 unhandled rejection、返回确定性 `not-sent`（`feishu_upload_timeout`）并清理暂存、不破坏 Phase 2 `unknown` 语义 | `change-code-review` · 独立审查者 `480cfb75` · `full` | pass | 独立核对 `@larksuiteoapi/node-sdk@1.74.0` 与 `axios@1.20.0`：`createTimedFeishuHttpInstance()` + `AsyncLocalStorage` 隔离并发调用、`AbortController` 经 `req.on('close')` 实证中止 `/open-apis/im/v1/files` 与 `/open-apis/im/v1/images`、`packages/channels/tests/feishu-files.test.ts` 3/3 通过；`unref` 定时器竞态经实测反证排除（`REFUTED`）。 |
| 3. 范围限定在飞书侧（未混入微信或无关改动）、契约生成与全量隔离自动测试通过 | `change-code-review` · 独立审查者 `480cfb75` · `closure` | pass | 独立复跑及累计测试全绿：定向 4 文件 15/15、`packages/channels/tests/` 全量、`packages/personal-assistant/tests/` 80/80 文件（616/616，含 `external-channel-files-diagnostics.test.ts`）、`packages/product-contracts/tests/` 27/27 文件（138/138）、`apps/im-server/tests/` 相关套件（`collaboration-scope.test.ts`、`personal-agent.test.ts`、`external-ingress.test.ts`），以及 `generate-client-contracts.ts --check`、`generate-desktop-http.ts --check`、`docs_check.py`、`check_platform_parity.py`、`test_runtime_dependency_contract.py`（17/17）。 |
| 4. PR `#1076` 复审加固：跳过/群背景静默降级纯媒体直连真实 IM（零 400 / 零空白气泡 / 零 PA 误唤醒）、`metadata.content_parts` 同步裁剪（`SingleThread` 无误导性图片报错）、以及单定时器 + 底层传输超时分类（保持 Phase 2 `unknown` 语义） | `change-code-review` · 独立审查者 `c2cccc7a` · `patch`/`closure`（`264480c9a..02e8cc6c8`） | pass | 独立审查核验 `external.ts:500-595,1675-1700,1927-1931`、`feishu.ts:24-62,525-668`、`single-thread.ts:643-715`、`messaging.ts:883-896,1374-1375` 并独立运行 10 个测试文件 51/51 全绿（含 `external-ingress.test.ts` 7/7 真实 Fastify IM + SQLite、`external-channel-files.test.ts` 4/4 含真实 `SingleThread`、`feishu-files.test.ts` 4/4 含 `ECONNABORTED`/`ETIMEDOUT`、`wechat.test.ts`/`wechat-inbound.test.ts` 10/10 回归），结论 `Approved`，0 阻塞问题。 |
| 5. 最终契约校对 | `change-code-review` · 独立审查者 `480cfb75` & `c2cccc7a` · `full` + `patch` | no spec delta | 对照既有长青契约 `docs/specs/gateway/external-channels.md`（`Scenario: 飞书预处理失败反馈回原对话`、`Scenario: 飞书群历史中的纯图片消息可作为后续上下文`、`Scenario: 群聊中普通群消息先作为背景`）无新增或变更 spec delta。 |

## Findings 与关闭

- **F1（High / Confirmed）**：`packages/personal-assistant/src/external.ts:711-754` & `apps/im-server/tests/external-ingress.test.ts:107-116` — 普通/Global Agent 飞书影子通道报错回复经 `message_completed` 仍会唤醒 PA，且初版测试 mock 了 `relay.request`。
  - **Resolution (`7386f6386`)**：改为经 `node.system_message` 写入 `system_notice: { kind: 'inbound_media_rejected', source_agent_id }`，并在 `apps/im-server/src/schema.sql:692` 的 `personal_observation_event` 触发器中豁免；测试直连真实 `checkNodeChatOperation` + `app.im.gateway.handle`。
  - **独立关闭依据 (`480cfb75`, `7386f6386`)**：`closed` — 三种拓扑实测 0 `pa_source_events`、0 PA 唤醒、正常文件仍可唤醒 PA。
- **F2（High / Confirmed）**：`packages/personal-assistant/src/external.ts:500-544` — `team` 群聊未 `@Bot` 的实时普通群图片/文件失败会向群内刷错并丢失同条 Post 文字背景。
  - **Resolution (`7386f6386`)**：将 `contextOnly || (row.message.isGroup && row.input.metadata.addressed_to_agent === false)` 统一归入 `backgroundGroupMessage` 静默降级并保留文字正文；补充回归测试。
  - **独立关闭依据 (`480cfb75`, `7386f6386`)**：`closed` — `external-channel-files.test.ts` 未 `@Bot` 实时群图文 Post 与群文件回归通过。
- **F3（Medium / Confirmed）**：`packages/personal-assistant/src/external.ts:731-754` — PA 自带飞书群聊/非主人影子会话报错被 `requirePersonalConversation` 以 `403 personal_reviewed_delivery_required` 拒绝并致帧滞留。
  - **Resolution (`7386f6386`)**：`publishSystemMessage` 对 `inbound_media_rejected` 复用 `s.incomingExternalSource`（PA）或 `external_source && config_agent_id` + `write`（普通 Agent）严格鉴权，保留非外部会话 403 拒绝。
  - **独立关闭依据 (`480cfb75`, `7386f6386`)**：`closed` — `pa_team_group_mentioned` 拓扑 0 报错、0 滞留帧、影子落盘 `system_notice`、`owner-pa-chat` 仍 403 拒绝。
- **F4（High / Confirmed）**：`packages/personal-assistant/tests/external-channel-files-diagnostics.test.ts:285-327` — 既有诊断回归测试未同步适配 `node.system_message` 导致失败。
  - **Resolution (`4a6a45465`)**：更新该用例 `relay.request` 与断言校验 `node.system_message` 及 `inbound_media_rejected` payload。
  - **独立关闭依据 (`480cfb75`, `4a6a45465`)**：`closed` — 独立复跑 4/4 通过，全量 `packages/personal-assistant/tests/` 80/80 文件 616/616 通过。
- **F5（High / Confirmed — PR `#1076` 外部复审发现）**：`packages/personal-assistant/src/external.ts:504-557,1652-1657` & `apps/im-server/src/messaging.ts:884-896,1372-1375` — 单独图片/文件在跳过下载（`owner_only` / `contextOnly`）或群背景静默降级后 `content=""` 且 `attachments=[]`，`mirrorAdmitted` 仅在 `parts.length > 1` 时生成占位符；直连真实 IM 时非 PA 路径报 HTTP 400 并记 `mirror_failed`，PA 路径落空白气泡并误触发 `pa_source_events` 唤醒。此前 `external-channel-files.test.ts` 使用 stub `im` 回调掩盖了真实 IM 校验。
  - **Resolution (`02e8cc6c8`)**：`admitInput` 在跳过/降级后无正文且无存活附件时置 `scope_skipped=true`；`mirrorAdmitted` 对非微信空附件消息回退 `summarizeExternalMediaPlaceholders(parts)` 生成 `[图片]` / `[文件: <name>]`（正常下载成功的纯图/纯文件仍保持 `content=""`，多段 Post 有效文字保持 `scope_skipped=false`）；在 `apps/im-server/tests/external-ingress.test.ts` 新增直连真实 Fastify IM + SQLite 的 `non_pa_real_im` / `pa_real_im` 回归矩阵。
  - **独立关闭依据 (`c2cccc7a`, `02e8cc6c8`)**：`closed` — `external-ingress.test.ts` 7/7 通过，实证 0 HTTP 400、0 `mirror_failed`、0 空白气泡、0 `pa_source_events`。
- **F6（Medium / Confirmed — PR `#1076` 外部复审发现）**：`packages/personal-assistant/src/external.ts:384-388,552-557` & `packages/personal-assistant/src/single-thread.ts:643-644,705-712` — `admitInput` 过滤未下载 `attachments` 后未同步裁剪 `metadata.content_parts`，导致 `SingleThread` 后续拼装模型输入时因找不到对应附件产生误导性 `[Image unavailable: ... (Unsupported image media type)]` 或 `CurrentInputImageError`。
  - **Resolution (`02e8cc6c8`)**：`admitInput` 基于存活 `attachments` 的 URL 集合同步裁剪 `metadata.content_parts`（空则删除），并在 `packages/personal-assistant/tests/external-channel-files.test.ts` 新增 `ExternalChannels -> SingleThread` 真实模型输入回归测试。
  - **独立关闭依据 (`c2cccc7a`, `02e8cc6c8`)**：`closed` — `external-channel-files.test.ts` 4/4 与 `single-thread.test.ts` 29/29 通过，实证有效群文字完整送入模型、零 `Unsupported image media type` 占位。
- **F7（Low / Confirmed — PR `#1076` 外部复审发现）**：`packages/channels/src/feishu.ts:34-42,515-611` — `createTimedFeishuHttpInstance()` 同时注入相同 `timeoutMs` 的 Axios `timeout` 与 `setTimeout` 存在轻微竞态，底层先报 `ECONNABORTED`/`ETIMEDOUT` 时可能将 Phase 1 上传超时误分类为 `feishu_upload_failed` 或丢失下载超时提示。
  - **Resolution (`02e8cc6c8`)**：移除 Axios 重复 `timeout` 仅保留 `AbortSignal` 单一定时器归属，并在 `callResource` / `callUploadResource` / `downloadResource` 中将 `ETIMEDOUT` / `TimeoutError` / timeout 型 `ECONNABORTED` 统一分类为 `feishu_upload_timeout`（`not-sent`）与下载超时提示，保持 Phase 2 `this.call(...)` 的 `unknown` 语义；在 `packages/channels/tests/feishu-files.test.ts` 新增对应单测。
  - **独立关闭依据 (`c2cccc7a`, `02e8cc6c8`)**：`closed` — `feishu-files.test.ts` 4/4 通过。
- **当前存活 findings**：无。

## 流程收口

- 重要目标和关键设计覆盖：已覆盖飞书入站图片/文件错误处理与跳过保护对称、PA 多唤醒抑制（含 PA 单聊/群聊及普通 Agent 影子通道）以及 Phase 1 图片/文件上传显式超时中止；严格限定飞书侧，未混入微信或其他事项。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：no spec delta
- 版本变化后保留 / 补验的判断与依据：`02e8cc6c8` 修复 PR `#1076` 外部复审 F5–F7 并经独立审查者 `c2cccc7a` 给出 `Approved`（`effective_through: 02e8cc6c8`）；随后仅更新归档文档 `fix.md` / `review.md`，未改动任何产品或测试代码。
- 关键旅程录屏（适用时）：不适用：本 bugfix 仅涉及 Gateway 飞书渠道与 IM 服务端内部系统提示过滤，无 Web/Desktop/iOS 前端界面改动。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：本轮全部 `/tmp/nano-e2e-feishu-*` 临时运行目录、测试进程与飞书监听锁均已通过 `e2e-down.sh` 停止并回收，临时对照 worktree `.worktrees/verify-feishu-1066` 已移除；按规保留开发 worktree `.worktrees/bugfix-1272-feishu-media-error-and-timeout` 供 PR 审查与合入后清理。
- 交付范围与剩余事项：已完成主干 `aa4b06ae9` 与修复版 `4a6a45465` 的真实飞书私聊双向文件收发、下载逐字节核对及影子镜像对照实测，并完成 PR `#1076` 复审 F5–F7 修复、真实 IM + 真实 `SingleThread` + 底层传输超时回归、独立审查 `Approved` 与归档更新（未合入、未部署；微信不在本单范围）。
