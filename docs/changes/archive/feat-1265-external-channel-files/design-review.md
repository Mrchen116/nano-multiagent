# Design Review: feat-1265-external-channel-files

## Round 1

- **Reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer` + `agent-context-review` design mode)
- **Target**: `docs/changes/feat-1265-external-channel-files/{spec.md,design.md,specs/gateway/{external-channels,routing-delivery,personal-agent}.md}`
- **Baseline**: `origin/develop@cea46e45e` (`.worktrees/feat-1265-external-channel-files`)
- **review_mode**: `full`
- **mode_reason**: Round 1 初审，完整覆盖现状断言、关键设计决策、用户与安全约束、五端对齐矩阵、Agent Context 影响、审查安排、delta-spec 与 Milestone 退出标准。
- **started_at**: `2026-12-31T12:34:00+09:00`
- **completed_at**: `2026-12-31T12:41:00+09:00`
- **duration**: `7m`

### Verdict

**Issues Found (Changes Requested)** — `4 CRITICAL / 4 WARNING`（外加 2 条可选 Recommendation）

方案的总体方向（复用统一 `send_message(local_images / local_files)`、`download_attachment(a_xxxxxx)`、`ExternalStore` 暂存与镜像释放管线、两阶段先上传后发送、PA 三路安全分流与微信 `file_item` 协议）契合现有架构，不引入新 SQLite 表或第二套发送工具，依赖方向符合 `AGENTS.md` 与 `SPEC.md` 红线。但在从实际产品组装入口与受影响源码逐项核实后，发现 4 个会导致下游直接走偏、前端/iOS 崩溃、安全边界漏口或实施审查被阻断的 CRITICAL 问题，以及 4 个需在设计阶段收口的 WARNING 问题，需修订后进入复审。

### Coverage 与证据

1. **现状断言核实（从产品组装入口起）**：
   - `apps/node/src/main.ts:340-366` → `createChannelHost()`（`apps/node/src/channel-host.ts:47-146`）→ `assemblePersonalAssistantRuntime()`（`packages/personal-assistant/src/runtime-assembly.ts:132-160`）：已核实 `stageExternalImage` 当前经 `main.ts:350` 注入 `runtime-assembly.ts` → `GlobalAgent` → `PersonalAssistant`，而 `ExternalChannels` 尚无 `stageOutboundFile` 与 `fetchAttachmentBytes` 注入。
   - `packages/channels/src/feishu.ts`：已核实 `parseFeishuMessage()` 仅支持 `text`/`image`/`post`、`FeishuConnection` 无 `file()` 下载与 `im.v1.file.create` 发送、`call()` 吞掉 SDK 异常、且当前并无启动期飞书权限 probe（与 `design.md` 及 `spec.md` 中“通道权限诊断”的现状落差见 `R1-C1`）。
   - `packages/channels/src/wechat/{ilink,inbound,outbound,connection}.ts` 与 `scripts/e2e-wechat-twin.mjs`：已核实 `ilink.ts` 已定义 `WeChatUploadMediaType.FILE = 3` / `WeChatItemType.FILE = 4` / `file_item`，`inbound.ts` 已支持 ≤25 MiB 通用文件，`outbound.ts` 与 `connection.ts` 仅支持图片上传与 `image_item`。
   - `packages/personal-assistant/src/{external,external-store,global-agent,personal-assistant,managed-channels}.ts`：已核实 `allowsExternalImages` 拦截非私聊和 `local_files`、`ExternalStore.images` 已具备 `file_name` / `blob_released` / `inbound_id` 与释放回收机制；同时发现 `publishAdmitted()`、`flush()`、`personal.external()`、`personal.send()`、`GlobalAgent.send()` `reviewTargets` 及 `ManagedChannels.status()` 存在未闭合断点（详见 `R1-C1`、`R1-C2`、`R1-C3`、`R1-W1`、`R1-W2`）。
   - `apps/im-server/src/{personal-actions,media,channels,server}.ts`：已核实 `personal-actions.ts:316` 一刀切拒绝 `args.transport && args.attachments?.length`、第 233-236 行 `pa.action.status` 拒绝 `external_source`、`server.ts:630` WS `maxPayload = 2 MiB`、`personal-actions.ts:622` `project()` 对图片仍内联 WS base64、`media.ts:498` 与 `packages/product-contracts/src/attachment-media.ts:193-196` 对光栅图按 10 MiB 上限并校验魔数。
   - Web / iOS 消费端：`src/IM/frontend/src/features/settings/agents/{im-agent-config-api.ts,agent-channels-panel.tsx,channel-provider-registry.ts}` 与 `src/IM/ios/NanoIM/Features/Agents/{AgentChannelModels.swift,AgentChannelsView.swift}` 均要求诊断 check 使用嵌套 `required: { recommended_scopes, accepted_scope_sets }`（见 `R1-C1`）。

2. **架构与职责判断**：
   - **依赖方向**：提案保持 `apps/node` 负责真实 IM HTTP 二进制传输（`file-transfer.ts`），`@nano/personal-assistant` 仅依赖 `@nano/channels` 和 `@nano/product-contracts`，`@nano/channels` 与 `@nano/im-server` 不反向越界，符合 `test_runtime_dependency_contract.py` 红线。
   - **职责归属与复用对比**：复用 `ExternalStore.images` 暂存与释放、复用 `send_message(local_images / local_files)` 与 `download_attachment(a_xxxxxx)`、复用 `mediaHttp.uploadFile` 与 `im-server` 诊断存储，避免新表/新工具/前端新接口，整体抽象克制合理；唯一需要补强的抽象边界是「Phase 1 确定性 `not-sent` vs Phase 2 `unknown` 错误分层」（`R1-C3`）与「PA 非主人外部附件冻结快照传递与影子补传解耦」（`R1-C2`），避免在 `ExternalChannels` 和 `PersonalAssistant` 之间塞入隐式状态或泄露 `local_path`。
   - **一次性部署迁移**：无数据库破坏性变更，复用既有表结构，确无需 `deployment-prompt.md`。
   - **原型与录屏判断**：本次不改动 Web / Desktop / iOS 界面布局、样式或客户端交互，无待对齐的视觉/交互设计决定，不需要 `prototype.html`，关键旅程录屏填「不录」与可见影响相称。

3. **Agent Context 审查（设计模式）**：
   - **Consumer**：内置 DSH 引擎（Global / PA / SingleThread 根 Agent）以及外部 CLI 主引擎（Codex / Claude / Antigravity / ACP，通过 `packages/cli-runtime/src/mcp/host-gateway.ts` 消费 `send_message` / `download_attachment`）。子 Agent 保持禁用 `download_attachment` / `local_files`。
   - **检查结论**：
     - 飞书入站文件沿用 `a_xxxxxx` 短引用与 `[Attachment: <name> (<mime>), attachment_id=...]` 投影（已核实 `packages/personal-assistant/src/tool-references.ts:138-142` 已支持 `external:<agentId>:` 非出站键，且 `single-thread.ts:655-672` 对非光栅附件输出可操作提示），无前缀缓存破坏风险。
     - 但设计遗漏了外部 CLI 主引擎工具说明（`packages/cli-runtime/src/mcp/host-gateway.ts:241-256`）及 DSH `download_attachment` 描述中“Crewden IM”的过时限定（`R1-W3`）。
     - 实施后必须由独立 `agent-context-review` 在代表性真实模型上直接观察实际出站 LLM 请求中的工具说明、入站文件投影、随包 `nanoassistant-docs` 加载及模型的真实调用决策（不能仅凭单元测试或序列化断言放行，见 `R1-C4`）。

4. **Delta-Spec 核对**：
   - `specs/gateway/external-channels.md`、`specs/gateway/routing-delivery.md`、`specs/gateway/personal-agent.md` 全部 5 处 `MODIFIED Requirements` 标题与 canonical `docs/specs/gateway/*.md` 精确锚定，原有 Scenarios 均完整保留，无误伤旧语义的条款；但 `design.md` 的技术实现尚未闭合其中 3 项契约承诺（飞书诊断契约 `R1-C1`、PA 写权限预检与非公开路径脱敏 `R1-C2`、飞书群过时草稿复核 `R1-W2`）。

5. **Milestone 退出标准核对**：
   - 单一 Milestone `M1-external-channel-files` 范围清晰、无并行冲突；退出标准需在修复 `R1-C4` 后同步补入代表性真实模型 `agent-context-review` 证据与隔离全栈 `product-journey-review` 验证入口。

### 历史问题闭环

Round 1 为首轮审查，无历史问题。

### Issues

#### `R1-C1` [CRITICAL] 飞书 `im:resource` 诊断 check 结构与 Web / iOS 强契约冲突，且 WS 重连会覆盖诊断状态

- **位置**：`design.md`「关键决策 5」「接口与数据流」「五端对齐矩阵」；`spec.md` 第 4 条验收标准；`specs/gateway/external-channels.md`（飞书权限诊断 Requirement）
- **证据**：
  1. `design.md` 关键决策 5 将诊断项定义为扁平结构：`checks: [{ check_id: 'feishu.resource_access', state: 'missing', effect, remediation, recommended_scopes: ['im:resource'], accepted_scope_sets: [['im:resource']] }]`。
  2. 实际 Web 消费端 `src/IM/frontend/src/features/settings/agents/im-agent-config-api.ts:274-282` 与 `agent-channels-panel.tsx:65-70` 要求 `recommended_scopes` 与 `accepted_scope_sets` 嵌套在 `required` 对象内（`check.required.recommended_scopes.length`）；iOS 消费端 `src/IM/ios/NanoIM/Features/Agents/AgentChannelModels.swift:62-64` 将 `required: Required` 设为非可选 `Codable` 属性。
  3. `packages/personal-assistant/src/managed-channels.ts:375-391` 在收到字符串状态（如 `FeishuConnection` 的 `onReady` / `onReconnected` 回调 `options.status?.('ready')`）时固定写出 `diagnostics_state: 'ok', checks: []`，会把已上报的 `limited` 与 `feishu.resource_access` 检查项直接冲刷清空。
  4. 现状 `packages/channels/src/feishu.ts` 中并无启动期飞书权限 probe，而 `spec.md` 与 `specs/gateway/external-channels.md` 均写到“当节点运行通道权限诊断，或用户/Agent 在飞书收发文件触发平台权限拒绝”；设计未收口二者关系及状态持久/合并策略。
- **未修后果**：实现后 Web 通道诊断面板在渲染 `feishu.resource_access` 时会直接抛出 `TypeError` 崩溃，iOS 通道设置页 JSON 解码失败（直接打破五端对齐矩阵 `Web/iOS: platform-exempt` 的前提），且一次 WS 重连就会让缺失 `im:resource` 的诊断静默消失。
- **修订要求**：
  - 将 `checks` 项修正为与 Web/iOS 完全一致的 `{ check_id, state, required: { recommended_scopes: ['im:resource'], accepted_scope_sets: [['im:resource']] }, effect, remediation }`；
  - 在 `FeishuConnection`（或 `ManagedChannels`）中维护当前生效的诊断检查集合，`onReady`/`onReconnected` 合并已有诊断状态而不冲刷未恢复的 `limited` 项，直到资源上传/下载实际成功（或配置代次切换）才清除回 `ok`；
  - 明确是否仅采用运行期触发式诊断（并对齐 `spec.md` / delta-spec 措辞），或给出具体的启动期 probe 机制。

#### `R1-C2` [CRITICAL] PA 非主人飞书单聊发送本地文件/图片的端到端协议与接线多处未闭合，且存在 `local_path` 泄露与 WS 2 MiB 风险

- **位置**：`design.md`「关键决策 4」「接口与数据流 3/4/5」「风险 2」；`specs/gateway/personal-agent.md`
- **证据**：
  1. **`pa.action.status` 写权限预检硬拒绝外部会话**：`apps/im-server/src/personal-actions.ts:233-236` 在 `prepare_screenshot || prepare_attachment` 时不仅调用 `this.destination(b, id, { representation: 'self' })`（未带 `transport`），还显式执行 `if (one(this.db, 'SELECT external_source FROM conversations WHERE id=?', id)?.external_source) fail(422, 'native_screenshot_destination_required')`。设计未覆盖 `pa.action.status` 改造，也未说明非主人飞书单聊在暂存到 `owner_dm` 之前如何完成写权限预检。
  2. **`personal-assistant.ts` 缺少 `owner_recipient` 判定且拒绝/拦截会被误报 `unknown`**：`packages/personal-assistant/src/personal-assistant.ts:707-755` 处理 `deliveryTarget.startsWith('external:')` 时当前未查询 `owner_recipient` 区分主人/非主人分流；并且 `personal.external()`（933-956 行）在独立审核返回 `deny`/`needs_owner` 或 `pa.action.prepare` 返回 `409 attachment_content_review_unavailable` 时抛出普通 `Error`，落入 `personal.send()`（753-772 行）`catch` 后会被记为 `inbox.settlePublication(operationId, 'unknown')` 并向模型返回 `unknownScreenshotReceipt()`，把确定拦截误报成“发送结果未知、需查 `receipt_of`”。
  3. **`ExternalDelivery.dispatch` 签名、`flush()` 影子补传与 `local_path` 脱敏未闭合**：
     - `ExternalDelivery.dispatch(text, card?)`（`packages/personal-assistant/src/external.ts:57`）未接收 `pa.action.commit` 返回的冻结 `attachment_snapshots`；`publishAdmitted()`（`external.ts:1084-1091`）仅读取 `external:` 键。
     - `ExternalChannels.flush()`（`external.ts:1217-1222`）遇到非 `external:` URL 时直接原样写入 `shadowId` 消息，既不会把 `<owner_dm>` 暂存附件复制补传至 `shadowId`（且若节点在飞书发完后、影子同步前崩溃，内存字节丢失后无法仅靠内存恢复），又会把 `personal-assistant.ts` 通过 `includeLocalPath: true` 附带在 `ChatAttachment.local_path` 上的**本机绝对路径**（`packages/product-contracts/src/chat.ts:13` 保留该字段）原样写入 `frames` 和 IM 影子消息，直接违反 `spec.md` 与 `specs/gateway/personal-agent.md`“落库公开消息时不向接收方暴露该路径”的安全红线。
  4. **WS `maxPayload = 2 MiB` 仍会卡死 `pa.action.prepare` 静态图片**：`apps/im-server/src/server.ts:630` 固定 `maxPayload: 2 * 1024 * 1024`，但 `apps/im-server/src/personal-actions.ts:622` 的 `project()` 在 `pa.action.prepare` 响应中仍对所有 `row.image` 内联完整 `base64`（`personal-security.ts:166` 也依赖该字段）。`design.md` 风险 2 仅处理了 `pa.action.commit`，却未交代 >1.5 MiB 静态光栅图在 `pa.action.prepare` 阶段即会超过 2 MiB WS 帧上限的问题。
- **未修后果**：PA 非主人飞书私聊带可审阅文件/图片无法按设计工作；被门禁拦截的二进制文件会向 PA 误报 `unknown`；审核通过后的宿主机绝对路径会泄露进影子会话持久化消息；大于 ~1.5 MiB 的图片在 `pa.action.prepare` 即断连失败。
- **修订要求**：
  - 明确非主人飞书单聊的写权限预检路径（修改 `pa.action.status` 放行已验证的非群外部单聊或说明等价前置校验）；
  - 明确 `personal-assistant.ts` 如何解析 `owner_recipient` 分流（绑定主人本地暂存直发 vs 非主人 `owner_dm` 暂存审核），并修正 `personal.external()` → `personal.send()` 的错误返回协议，使 `deny`/`needs_owner`/`attachment_content_review_unavailable` 确定返回对应终态而非 `unknownScreenshotReceipt`；
  - 扩展 `ExternalDelivery.dispatch` 接收冻结 `attachment_snapshots`，在写入 `ExternalStore.frames` 与影子会话前强制剥离 `local_path`，并设计崩溃可恢复的 `<owner_dm> → shadowId` 冻结 SHA-256 拉取与补传机制（含 `internalShadowOnly` 分支的正确处理）；
  - 明确交代或解决 `pa.action.prepare` 对 `row.image` 内联 WS base64 与 2 MiB `maxPayload` 的冲突（例如改为节点按冻结 `sha256` 走 HTTP 拉取，或明确该既有约束并对齐测试与文档）。

#### `R1-C3` [CRITICAL] 两阶段出站 Phase 1 确定性失败（`not-sent`）与 `ExternalChannels.publishAdmitted` / `pa.action.complete` 状态机未闭合

- **位置**：`design.md`「关键决策 2」「风险 1」「接口与数据流 1/2/3」
- **证据**：
  1. `design.md` 关键决策 2 明确承诺：Phase 1 上传全部图片/文件（或校验微信 `context_token`）失败时，以确定性 `not-sent` 明确反馈原因，且不发出残缺消息。
  2. 但实际 `packages/personal-assistant/src/external.ts:1093-1102` 在调用 `connection.send(...)` 前即执行 `this.state.settle(output.id, 'sending')`，且 `catch` 块无条件把任何错误改写为 `this.state.settle(output.id, 'unknown')` 并抛出 `RelayDeliveryError(..., 'unknown')`；随后 `finish()`（`external.ts:1007-1017`）在影子会话写入失败占位消息“飞书/微信发送结果未知，未自动重发”。
  3. 在 PA 路径中，`personal.external()`（`personal-assistant.ts:942-955`）先调用 `pa.action.commit` 将 `pa_operations.state` 设为 `'sending'`，若 Phase 1 上传失败（如缺 `im:resource`），`pa.action.complete`（`apps/im-server/src/personal-actions.ts:683`）只接受 `'confirmed' | 'unknown'`，无法记录确定性未发送状态。
- **未修后果**：缺 `im:resource`、微信缺 `context_token` 或上传 4xx 均会被错误降级为 `unknown`、污染影子会话气泡，并导致助手被困在 `receipt_of` 查询而无法修正重发。
- **修订要求**：
  - 定义 `FeishuConnection.send` / `WeChatConnection.send` 的结构化错误区分（Phase 1 抛出确定性 `not-sent` 错误，如 `RelayDeliveryError(..., 'not-sent')` 或可判定的 `FeishuPermissionError` / pre-dispatch error；仅在 Phase 2 发起首条消息发送后才视为 `unknown`）；
  - 明确 `ExternalChannels.publishAdmitted()` 仅在进入 Phase 2 或捕获非 `not-sent` 错误时才转入 `unknown`（Phase 1 `not-sent` 不写 `unknown` 影子气泡、不锁死原 `outputs` 状态或明确标记可终结的 `not-sent` 并把真实原因透传回 `GlobalAgent`/`PersonalAssistant`）；
  - 同步收口 PA 非主人外部发送在 Phase 1 失败时 `pa.action.complete` 与 `personal.external()` 的状态语义（如允许 `not_sent` 终态或将 Phase 1 预检/上传前移至不可逆 `commit` 之前）。

#### `R1-C4` [CRITICAL] 审查安排将 `agent-context-review` 与 `product-journey-review` 证据方法降级为纯单测/受控桩/静态核对

- **位置**：`design.md`「本次审查安排」「Runbook for Reviewer」「Milestones 退出标准」
- **证据**：
  1. 本次改动直接修改了模型可见工具语义（`send_message` 及 `local_images`/`local_files` 描述与外部通道错误反馈）与随包行为引导 Skill（`nanoassistant-docs/references/{gateway-and-channels,troubleshooting}.md`），并改变跨组件用户旅程（飞书/微信入站文件 → `download_attachment` → `send_message(local_files)` → 外部通道 + 影子会话）。
  2. 依据 `change-design-reviewer` 与 `agent-context-review` 强制规范：凡涉及修改工具语义、模型可读状态/通知或行为引导 Skill，审查安排不得把 `agent-context-review` 证据降级为纯静态读码、单测、受控桩或序列化投影，实施审查必须取得**代表性真实模型的端到端交互证据**（亲自核查真实出站 LLM 请求中的工具描述/入站投影/Skill 内容及模型实际调用行为）。
  3. 当前 `design.md` G2 仅列“核对实际工具目录序列化输出、`SingleThread`/`GlobalAgent` 真实入站消息投影...与 `packages/dsh-integration` 测试与随包文档变更”，完全缺少代表性真实模型交互观察；G1 的 `product-journey-review` 与 Runbook 也只列出 `vitest` 与单独的 `e2e-wechat-twin.mjs`，缺少隔离全栈（真实 IM Server + Gateway Node + 可控本地飞书/微信 twin）的端到端运行与验证步骤。
- **未修后果**：实施阶段独立审查会因缺乏真实模型上下文交互证据而被 `agent-context-review` 直接阻断为 `Blocked (Inconclusive)`，且无法实证模型在飞书/微信对话中确实会优先调用 `send_message(local_files)` 与 `download_attachment` 而非拒绝或错误改走 `lark-cli`。
- **修订要求**：
  - 在 G2（`agent-context-review`）明确纳入代表性真实模型的端到端交互验证方案（说明隔离节点 + 真实 LLM provider 场景、需亲读的实际 LLM 请求日志 / 轨迹 locator、以及验证模型在飞书/微信收到文件并要求回发成品文件时的真实工具选择与回答，同时遵守不向真实外部联系人发测试文件的边界，使用本地可控飞书/微信 twin）；
  - 在 G1（`product-journey-review`）与 `Runbook for Reviewer` 补充隔离全栈（真实 IM Server + Gateway Node + 本地可控飞书/微信 HTTP twin）的启停、健康检查与跨组件用户旅程驱动方式。

---

#### `R1-W1` [WARNING] 飞书入站文件与出站 `local_files` 的边界处理未收口（`scope_skipped`/`contextOnly`、光栅图 10 MiB/4096×4096 校验、多 part 占位与 SDK 流式错误体）

- **位置**：`design.md`「关键决策 1/3」「接口与数据流 1/3」
- **证据**：
  1. **协作范围与群历史静默边界**：`packages/personal-assistant/src/external.ts:442-459` 在检查 `scope_skipped` 前即下载媒体。若 `owner_only`/`project` 助手在飞书群或非主人私聊收到超限/缺权限文件，或 `history()` 补拉产生 `contextOnly: true` 的文件消息，若按关键决策 3 向飞书原会话回发可读失败提示，会违反非团队公开不向外部群/非主人发消息的边界或对历史消息刷屏报错；同时，确定性失败提示同步影子会话应走 `ExternalStore` 持久 outbox 以兼容 IM 离线。
  2. **通过通用文件通道收发光栅图（如 `.png`）的限额与格式错配**：
     - 入站：若用户通过飞书 `message_type === 'file'` 发送 15 MiB `.png`，经 `nativeAttachmentMimeType('.png')` 归一为 `image/png` 后，IM 服务端 `apps/im-server/src/media.ts:498`（`resolveAttachmentUploadByteLimit`）会按 `MAX_IMAGE_BYTES`（10 MiB）返回 413，`SingleThread` / `inbox` 调用 `fetchAuthorizedImageBase64` 也会因 >10 MiB 报错；
     - 出站：`stageOutboundFile` 仅写了光栅图 ≤10 MiB，未包含 `≤ 4096×4096` 与魔数校验（`media.ts:563` 对 `IMAGES.has(mime)` 校验魔数，不匹配会 415 导致影子镜像永久失败）；同时 `publishAdmitted()` 拆分 `images` 与 `files` 的规则（特别是经 `local_files` 传入 `.png` 究竟按飞书/微信原生 `file` 还是 `image` 发送）未明确。
  3. **多 part 影子投影与 SDK 流式错误体**：`external.ts:1277-1281` 当前对多 part 飞书消息把所有非 `text` part 替换为 `'[图片]'`，需显式区分 `file`；`@larksuiteoapi/node-sdk` 的 `im.v1.messageResource.get` 使用 `responseType: 'stream'`，HTTP 4xx 返回 `99991672` 时 `error.response.data` 可能为 `Readable` 流而非 JSON 对象，需明确有界读取解析错误码且剥离凭据。
- **未修后果**：非团队公开助手在飞书群越界回发报错；以文件形式收发 >10 MiB `.png` 时镜像 413 或读图失败；`im:resource` 下载被拒时无法识别 `99991672`。
- **修订要求**：在关键决策 1/3 中明确上述 3 项边界规则（`scope_skipped`/`contextOnly` 禁止向外部会话回发失败提示且跳过不必要下载；光栅图经 `local_files` 或飞书入站 `file` 通道的统一限额/尺寸/魔数与 `images` vs `files` 路由规则；SDK 流式 4xx 响应体有界错误码提取与多 part `file` 投影）。

#### `R1-W2` [WARNING] 飞书群聊显式发图/发文件缺少 `GlobalAgent.send()` 过时草稿复核（`reviewTargets` 遗漏飞书群）

- **位置**：`design.md`「现状分析」「接口与数据流 3」；`specs/gateway/routing-delivery.md`（Scenario `Agent 向已有聊天显式发送图片或通用文件`）
- **证据**：
  - `specs/gateway/routing-delivery.md` 将“已知过时的群候选不准备外发资源；资源准备后提交前再次复核，过时草稿不公开”扩展覆盖到「团队公开」飞书群聊。
  - 实际 `packages/personal-assistant/src/global-agent.ts:2146-2147` 仍写为 `info?.type === 'direct' || info?.type === 'group' && info.channel === 'web'`，完全排除了 `info?.type === 'group' && info.channel === 'feishu'`。`design.md` 未计划更新此处。
- **未修后果**：飞书群聊在暂存本地图片/文件前后出现未读新消息时不会触发 `held_for_revalidation`，直接偏离 delta-spec。
- **修订要求**：在 `design.md` 明确将飞书群聊（`info?.type === 'group' && info?.channel === 'feishu'`）纳入 `GlobalAgent.send()` 的 `reviewTargets` 复核范围，并纳入测试覆盖。

#### `R1-W3` [WARNING] Agent Context 双引擎未对齐：漏改外部 CLI 主引擎 `send_message` 描述与 `download_attachment` 过时描述

- **位置**：`design.md`「Agent Context 影响说明」「Milestones 范围」
- **证据**：
  1. `docs/development/change-workflow.md`「随包内置 Skill 同步」要求同时沿 DSH 与外部 CLI 双主引擎核对工具说明与随包文档。
  2. `packages/cli-runtime/src/mcp/host-gateway.ts:241-256` 面向 Codex / Claude / Antigravity / ACP 主引擎暴露的 `send_message` 中，`local_images` 与 `local_files` 均缺少字段描述及外部通道支持与体积/数量上限说明。
  3. `packages/dsh-integration/src/global-mode.ts:227` 的 `download_attachment` 描述仍限定为 `"Download an authorized Crewden IM file or image attachment..."`，未涵盖飞书/微信入站附件。
- **未修后果**：外部 CLI 主引擎助手在飞书/微信会话中缺少 `local_files`/`local_images` 外部通道使用与限额指引；DSH 助手收到飞书入站文件时 `download_attachment` 描述与实际行为不一致。
- **修订要求**：将 `packages/cli-runtime/src/mcp/host-gateway.ts`（`send_message` 与 `download_attachment` 描述）和 `packages/dsh-integration/src/global-mode.ts`（`download_attachment` 描述）纳入变更范围与 G2 `agent-context-review` 核对范围，并确认 `nano-ongoing-work` / `builtin-skills.ts` 无需额外改动或同步更新。

#### `R1-W4` [WARNING] 飞书 `feishu.resource_access` 用户可见诊断文案及 `runtime-assembly.ts` 离线评测兼容性核对未在方案正文收口

- **位置**：`design.md`「关键决策 5」「五端对齐矩阵」「接口与数据流 3」
- **证据**：
  1. Web（`channel-provider-registry.ts:134-139`）与 iOS（`AgentChannelsView.swift:134`）仅对 `feishu.receive_group_message` 提供了内置本地化覆写，其余 `check_id` 直接原样展示节点上报的 `effect` 和 `remediation`。方案在 `Web/iOS: platform-exempt` 前提下未约定 `feishu.resource_access` 的具体面向用户的 `effect`/`remediation` 文案标准。
  2. 方案修改了共享 PA 装配入口 `packages/personal-assistant/src/runtime-assembly.ts`（注入 `stageExternalFile`）与 `apps/node/src/main.ts`，按 `docs/development/change-workflow.md`「离线评测底座同步」需在设计正文显式确认新增端口保持可选、不破坏 `evals/`（`dolphinbench`/`halo`/`pa-eval-rig`/`owner-chat-product`）继承与 `test_evaluation_worker_wire.py`。
- **未修后果**：前端通道页可能直接显示生硬或不一致的诊断文本；下游若误将 `stageExternalFile` 设为必填会破坏离线评测构建。
- **修订要求**：在 `design.md` 明确 `feishu.resource_access` 的清晰可读 `effect`/`remediation` 文案，并补记 `runtime-assembly.ts` 可选端口对 `evals/` 宿主的无影响核对结论。

### Recommendations

- **`R1-R1`**：扩展 `scripts/e2e-wechat-twin.mjs` 的 `/ilink/bot/getuploadurl` 桩记录并校验 `media_type`（`FILE = 3` vs `IMAGE = 1`）与 `rawfilemd5`，使本地 HTTP 端到端测试能真正抓出 `media_type` 或加解密错配。
- **`R1-R2`**：飞书入站 `parseFeishuMessage()` 处理外部 `file_name` 时，建议复用 `packages/channels/src/wechat/inbound.ts:27` 已验证的跨平台文件名清理逻辑（含 Windows 保留设备名防护），抽到 `@nano/channels` 内部共享工具函数以避免双份维护。


### Author Resolutions

- `R1-C1`: **accepted** — 已修订 `design.md` 关键决策 5、现状分析、接口与数据流 1/3、五端对齐矩阵及 `specs/gateway/external-channels.md`：将 `feishu.resource_access` check 严格对齐 Web/iOS 非可选嵌套 `required: { recommended_scopes: ['im:resource'], accepted_scope_sets: [['im:resource']] }` 强契约，在 `FeishuConnection` 维护实例级 `resourceScopeMissing` 并在 `onReady`/`onReconnected` 合并保留 `limited` 诊断直至资源收发成功或实例重建，同时明确采用运行期触发式诊断。
- `R1-C2`: **accepted** — 已修订 `design.md` 关键决策 4、现状分析、接口与数据流 3/4/5 与风险 2：补齐 `pa.action.status` 对外部单聊的写权限预检放行（继续拒绝外部群）；明确 `PersonalAssistant.send()` 通过 `queryConversation(info)` 读取 `owner_recipient` 分流；明确 `PersonalAssistant.external()` 将审核拒绝/`409 attachment_content_review_unavailable` 作为确定性 `not-sent`（携带 verdict 状态）透传，杜绝误报 `unknownScreenshotReceipt`；明确 `ExternalChannels` 写入 `frames` 前剥离 `local_path`、扩展 `ExternalDelivery.dispatch` 接收冻结 `attachment_snapshots` 并在发送前按 `sha256` 拉取验证字节落盘 `ExternalStore` 以支持崩溃可恢复的 `<owner_dm> → shadowId` 与 `internalShadowOnly` 影子补传；显式澄清服务端 `maxPayload = 2 MiB` 仅作用于 Node → IM 上行帧而 `commit` 不传 base64。
- `R1-C3`: **accepted** — 已修订 `design.md` 关键决策 2、接口与数据流 1/2/3/5 与风险 1：定义 Phase 1 全量上传失败抛 `RelayDeliveryError(..., 'not-sent', ...)`、`ExternalChannels.publishAdmitted()` 对 `not-sent` 清理未镜像 `turn_start` 帧（`ExternalStore.discardUnmirroredOutput`）且不写影子 `unknown` 气泡；同步扩展 `pa.action.complete`（`im-gateway-inputs.ts`、`im-gateway-results.ts`、`personal-actions.ts`）接受 `'not_sent'` 终态。
- `R1-C4`: **accepted** — 已修订 `design.md` 本次审查安排（G1/G2）、Runbook for Reviewer 与 Milestones 退出标准：G1 与 Runbook 补齐隔离全栈（真实 IM Server + Gateway Node + 本地可控飞书/微信 HTTP twin）启停、健康检查与跨组件验证入口；G2 补齐代表性真实模型端到端交互验证与原始 LLM 请求/轨迹交接方法。
- `R1-W1`: **accepted** — 已修订 `design.md` 关键决策 1/3 与接口与数据流：明确 `scope_skipped`/`contextOnly` 跳过下载且禁发外部错误提示；确定性入站失败经 `ExternalStore` 持久 outbox 双向反馈；统一光栅图经 `local_files` 校验（≤10 MiB、≤4096×4096、魔数）与入站 >10 MiB 光栅图文件降级 `application/octet-stream` 策略；多 part 投影显式区分 `file` 与 `image`；Lark SDK 流式 4xx 响应体有界（≤16 KiB）解析错误码。
- `R1-W2`: **accepted** — 已修订 `design.md` 关键决策 1、现状分析与 Milestones：将 `info?.type === 'group' && info?.channel === 'feishu'` 纳入 `GlobalAgent.send()` 的 `reviewTargets` 复核范围。
- `R1-W3`: **accepted** — 已修订 `design.md` 现状分析、Agent Context 影响说明与 Milestones：纳入 `packages/cli-runtime/src/mcp/host-gateway.ts`（`send_message` 与 `download_attachment` 描述）与 `packages/dsh-integration/src/global-mode.ts`（`download_attachment` 描述），并核对 `nano-ongoing-work/SKILL.md` 无需改动。
- `R1-W4`: **accepted** — 已修订 `design.md` 关键决策 5 与既有约束：明确 `feishu.resource_access` 面向用户的 `effect`/`remediation` 文案标准，并显式记录 `runtime-assembly.ts` 新增 `stageExternalFile` 可选端口对 `evals/` 离线评测底座零破坏。
- `R1-R1`: **accepted** — 已纳入 `design.md` 接口与数据流 2：`scripts/e2e-wechat-twin.mjs` `/ilink/bot/getuploadurl` 记录并校验 `media_type` 与 `rawfilemd5`。
- `R1-R2`: **accepted** — 已纳入 `design.md` 接口与数据流 1：在 `@nano/channels` 提取共享跨平台文件名清理工具 `sanitizeExternalFileName`，供飞书与微信入站共用。


## Round 2

- **Reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer` + `agent-context-review` design mode)
- **Target**: `docs/changes/feat-1265-external-channel-files/{design.md,specs/gateway/external-channels.md}`（及 Round 1 冻结未变文档）
- **Baseline**: `origin/develop@cea46e45e` (`.worktrees/feat-1265-external-channel-files`)
- **review_mode**: `delta`
- **mode_reason**: 本轮修订为针对 Round 1 全部 4 CRITICAL / 4 WARNING / 2 Recommendation 的有界设计收口（含新增 `pa.action.complete(not_sent)` 内部 WS 契约、`ExternalStore.discardUnmirroredOutput`、`packages/cli-runtime/src/mcp/host-gateway.ts` 工具说明同步、飞书诊断强契约结构与重连保留、隔离全栈与代表性真实模型验证方案）；`spec.md`、`specs/gateway/routing-delivery.md`、`specs/gateway/personal-agent.md`、核心架构依赖边界、五端免改前提与一次性部署迁移判断均未发生结构性变更，因此采用 `delta` 复审全部修订与波及范围，未受影响项引用 Round 1 证据。
- **started_at**: `2026-12-31T12:43:02+09:00`
- **completed_at**: `2026-12-31T12:44:00+09:00`
- **duration**: `1m`

### Verdict

**Approved** — `0 CRITICAL / 0 WARNING`

全部 Round 1 阻断项与告警项均已在 `design.md` 与 `specs/gateway/external-channels.md` 中完整收口并经对应源码与契约核实无冲突；方案接口闭合、安全边界严密、双主引擎 Agent Context 对齐、审查安排与 Runbook 具备完整可执行的隔离全栈与代表性真实模型取证路径，可进入 Milestone 1 实施阶段。

### Coverage 与证据

1. **本轮变化与波及范围核实**：
   - **飞书运行期 `im:resource` 诊断与重连合并**：核对 `design.md` 关键决策 5 与 `packages/product-contracts/src/im-channel-http.ts:14-15`、`src/IM/frontend/src/features/settings/agents/im-agent-config-api.ts:274-282`、`src/IM/ios/NanoIM/Features/Agents/AgentChannelModels.swift:62-64`，确认 `feishu.resource_access` 检查项已严格采用嵌套 `required: { recommended_scopes: ['im:resource'], accepted_scope_sets: [['im:resource']] }` 并定义了清晰中文 `effect`/`remediation` 文案；`FeishuConnection` 实例级 `resourceScopeMissing` 经 `emitStatus('ready')` 跨 `onReady`/`onReconnected` 保留直至成功或实例重建，与 `specs/gateway/external-channels.md` Scenario 5 严格一致。
   - **PA 非主人飞书单聊与 `pa.action.complete(not_sent)` 内部 WS 契约**：核对 `packages/product-contracts/src/im-gateway-inputs.ts:72`、`packages/product-contracts/src/im-gateway-results.ts:76` 与 `apps/im-server/src/personal-actions.ts:233-236,320-325,652-689`：`pa.action.complete` 扩展 `'not_sent'` 仅影响 Node ↔ IM Server 内部 WS 帧（不涉及任何 Web/Desktop/iOS 客户端 HTTP/WS 接口，五端对齐矩阵 `Web/Desktop/iOS: platform-exempt` 继续成立）；`pa.action.prepare()` 在 `previous.state === 'not_sent'` 时可自然走刷新分支而不锁死；`apps/im-server/src/server.ts:630` 的 `maxPayload: 2 * 1024 * 1024` 经实证仅作用于 Node → IM 上行 WS 帧，客户端 `ws` 无 2 MiB 截断。
   - **`ExternalChannels` 崩溃可恢复影子补传与 `local_path` 脱敏**：核对 `design.md` 关键决策 4 与接口 3：`local_path` 仅送 `pa.action.prepare` 审核证据、入 `ExternalStore.frames` 与影子消息前经 `stripLocalPath()` 强制剥离；冻结 `attachment_snapshots` 经 `fetchAuthorizedAttachmentBytes` 核验 `sha256` 后落 `ExternalStore` 暂存并统一由 `flush()` 幂等补传至 `shadowId`（含 `internalShadowOnly` 跨会话分支），崩溃可恢复且无本机路径泄露。
   - **两阶段出站与入站边界**：Phase 1 失败抛 `RelayDeliveryError(..., 'not-sent', ...)` 并由 `ExternalStore.discardUnmirroredOutput()` 清理未镜像 `turn_start` 帧与暂存；`scope_skipped`/`contextOnly` 跳过下载且禁发外部报错；入站 >10 MiB 或魔数不匹配光栅图文件降级 `application/octet-stream` 避免 IM 413；出站 `local_files` 光栅图校验魔数/≤10 MiB/≤4096×4096；`GlobalAgent.send()` `reviewTargets` 纳入飞书群聊。
   - **双主引擎 Agent Context 与审查安排 / Runbook**：`packages/cli-runtime/src/mcp/host-gateway.ts` 与 `packages/dsh-integration/src/global-mode.ts`（`send_message` 与 `download_attachment`）全部纳入变更与 G2 审查范围；G1 补充真实 IM Server + Gateway Node + 本地可控飞书/微信 HTTP twin 隔离全栈驱动（已核实 `apps/im-server/src/server.ts:795` 暴露 `serviceHttp.healthz` `/healthz`）；G2 明确纳入代表性真实模型端到端交互与原始 LLM 日志 / DSH 轨迹 JSONL 交接核验。
2. **沿用 Round 1 证据的未变范围（`retained_from: Round 1`）**：
   - `spec.md`、`specs/gateway/routing-delivery.md`、`specs/gateway/personal-agent.md` 内容无改动，锚点与 Scenario 兼容性结论沿用 Round 1；
   - 跨包依赖方向（`AGENTS.md` / `SPEC.md` / `test_runtime_dependency_contract.py`）、`ExternalStore.images` 复用、无一次性部署迁移、无原型需求与「不录」关键旅程录屏判断均未变化，沿用 Round 1 结论。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-C1` | accepted — 对齐 Web/iOS 嵌套 `required` 结构、实例级 `resourceScopeMissing` 跨重连合并、明确运行期触发式诊断 | `design.md` 既有约束/关键决策 5/接口 1&3、`specs/gateway/external-channels.md` Scenario 5 与 `im-channel-http.ts:14-15`、`im-agent-config-api.ts:274-282`、`AgentChannelModels.swift:62-64` 完全一致 | `closed` |
| `R1-C2` | accepted — 补齐 `pa.action.status` 外部单聊预检、`owner_recipient` 分流、确定性审核拒绝透传、`stripLocalPath` 与崩溃可恢复暂存补传、澄清 WS `maxPayload` 方向 | `design.md` 现状分析/既有约束/关键决策 4/接口 3-5/风险 2 完整闭合；已核对 `personal-actions.ts` 与 `server.ts:630` 源码边界一致 | `closed` |
| `R1-C3` | accepted — 定义 Phase 1 `RelayDeliveryError(..., 'not-sent')`、`ExternalStore.discardUnmirroredOutput` 与 `pa.action.complete(not_sent)` 扩展 | `design.md` 关键决策 2/接口 1-3&5/风险 1 已闭合；已核对 `im-gateway-inputs.ts:72`、`im-gateway-results.ts:76` 与 `personal-actions.ts:322,680` 兼容 | `closed` |
| `R1-C4` | accepted — G1/Runbook 补齐隔离全栈启停与双 twin 验证，G2 补齐代表性真实模型端到端交互与原始日志/轨迹亲读核验 | `design.md` 本次审查安排（G1/G2）、Runbook for Reviewer（已核实 `/healthz` 路由存在）与 Milestones 退出标准均已补全 | `closed` |
| `R1-W1` | accepted — `scope_skipped`/`contextOnly` 跳过下载禁发错、持久 outbox 失败提示、光栅图收发限额/降级与魔数校验、多 part 区分 `file`、SDK 流式 4xx ≤16 KiB 有界解析 | `design.md` 关键决策 1/3、时序图与接口 1/3 逐项明确收口 | `closed` |
| `R1-W2` | accepted — `GlobalAgent.send()` `reviewTargets` 纳入飞书群聊 | `design.md` 现状分析、关键决策 1、接口 3、G1 与 Milestones 均已同步纳入 | `closed` |
| `R1-W3` | accepted — 纳入 `packages/cli-runtime/src/mcp/host-gateway.ts` 与 DSH `download_attachment` 描述，核对 `nano-ongoing-work/SKILL.md` | `design.md` 现状分析、Agent Context 影响说明、五端对齐矩阵、G2、Runbook 与 Milestones 均已对齐双主引擎 | `closed` |
| `R1-W4` | accepted — 明确 `feishu.resource_access` 中文 `effect`/`remediation` 文案与 `runtime-assembly.ts` 可选 `stageExternalFile` 对 `evals/` 零破坏 | `design.md` 既有约束、关键决策 5 与接口 3 已明确记录 | `closed` |
| `R1-R1` | accepted — `e2e-wechat-twin.mjs` 记录并校验 `media_type` 与 `rawfilemd5` | `design.md` 接口与数据流 2 已纳入 | `closed` |
| `R1-R2` | accepted — `@nano/channels` 提取共享 `sanitizeExternalFileName` | `design.md` 现状分析、可复用能力、关键决策 3 与接口 1 已纳入 | `closed` |

### Issues

无。

### Recommendations

无。
