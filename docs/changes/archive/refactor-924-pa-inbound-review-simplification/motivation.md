# refactor-924: 简化 PA 入站审核（跳过附件拦截）并移除 `inbox(action="review")`

## Relations

- Related: `refactor-919-messaging-delivery-pipeline-unification`、`feat-920-messaging-model-based-invariant-testing`

## 原始诉求

用户原话：
- 「你意思是现在所有其他人都无法给我的PA发图片或者附件？」
- 「@[Quote] 是什么工具，啥作用」（指向 `inbox(action="review")`）
- 「完全傻逼来着，这个设计，待会要直接干掉这个工具。回到入站消息的review，那么外部事件，比如事件入口获得的消息，或者MCP工具的返回也是在这审吗」
- 「第一性原理告诉我，我们这个入站分类器的作用是啥」
- 「我觉得呢，入站这个还是有必要，怕的是没有这东西，同事不停恶意套信息。但是有了就会有很大威慑。毕竟会提示主人。但是附件那些是不是可以直接跳过就算了」
- 「开始」

## 澄清记录

- Q1: 入站审核是否保留？附件如何处理？`inbox(action="review")` 如何处理？
  A: 用户明确拍板：
  1. **保留入站文本审核的威慑能力**（识别外部同事恶意套话、prompt injection、冒充系统/主人权威，保留向主人提醒与累计 5 次自动拉黑）。
  2. **跳过入站附件拦截**：
     - 文本 + 附件：仅按文本 + 附件轻量元数据（`file_name` / `content_type`，不读附件内容）走正常入站审核；文本判定恶意则整条拒收并报事件/计数，文本判定正常则整条准入（附件随消息一起进入 PA Inbox，保持 `sender.is_owner = false` 非信任来源，由后续外发披露审核与工具 Guardian 兜底）。
     - 纯附件（无正文且无交互卡片/回复正文）：直接跳过入站文本分类器 LLM，按非主人外部附件直接准入（保持 `sender.is_owner = false`）。
     - 保留 `refactor-919` 的纯主人私有域同主人 `owner_only` 助手直通语义（整条跳过入站审核，保持 `sender.is_owner = false`）。
  3. **彻底移除 `inbox(action="review")` 工具**：技术性审核失败（如审核模型超时/503、进程重启中断）改由宿主后台按有界指数退避自动重试，不再暴露手工重审工具给 PA 模型，也不再向模型发“请调用 `inbox(action="review")`”的提示。

## 现状痛点

1. **非主人入站附件被全量 fail-closed 拒收，正常跨人协作断链**：
   - 现有 `packages/personal-assistant/src/global-agent.ts`、`personal-assistant.ts` 与 `packages/dsh-integration/src/personal-security.ts` 在自动入站、批量审核与单条重审三处对所有非主人带附件消息直接抛出 `Input review attachment projection is unavailable` 并落入 `review_state = 'failed'`。
   - 结果导致任何同事、外部联系人或非 `owner_only` 助手给 PA 发图片、PDF、表格等附件时全部被静默挡在门外，无法进入 PA Inbox。
2. **`inbox(action="review")` 把宿主基础设施重试负担错误甩给 LLM**：
   - 当入站审核因模型 503/超时或节点重启中断（`interrupted`）失败时，宿主把消息停在 `failed`，并向主 PA 发送 system followup 要求 LLM 手工调用 `inbox(action="review", message_id=...)` 重试。
   - 这种设计既增加 PA 工具面与提示词复杂度，又会在 PA 不主动重试或误判时让正常消息永久卡死在未准入态。

## 目标状态

1. **入站审核聚焦文本威慑，不再因附件 fail-closed 阻断**：
   - 纯附件外部消息不调用入站分类器 LLM，直接准入 Inbox（严格维持 `is_owner = false`）；
   - 文本 + 附件外部消息正常送入文本入站审核（附带 `{ content_type, file_name }` 轻量元数据，不读取附件字节），文本 `allow` 则连同附件准入，文本 `deny` 则整条拒收并正常触发安全事件提醒与 5 次自动拉黑计数；
   - 纯主人私有域 `owner_only` 助手与主人/旁观者消息继续免审直通。
2. **彻底移除 `inbox(action="review")`，临时技术故障由宿主自动有界退避重试**：
   - `inbox` 工具仅保留 `check` 与 `read`（同时从工具 schema、runtime wire contract 与宿主 handler 移除 `review` 与 `message_id`）；
   - 临时性技术失败（`review_unavailable`、`interrupted`）由宿主在本地持久化重试计数与退避时间并按有界指数退避自动重试，重试成功即自动准入并按原优先级唤醒 PA；
   - 仅当自动重试耗尽或遇到不可重试失败（如单条消息自身超审核窗口 `context_overflow`）时，向主 PA 发送一次清晰的终态技术失败说明（不含任何手工重审工具指引）；退避期间绝不阻塞同会话其他已准入消息，也不因 `inbox(action="check"|"read")` 触发重试风暴。

## 用户侧验收标准（不变性）

现有用户使用体验基线：主人与 PA 在私聊、共享群聊及外部协作私聊中收发消息与附件；当外部联系人发送恶意套话或提示词注入时，PA 拒收该条输入、先向主人私聊提醒再在原聊拒绝，累计五次自动拉黑；当某条消息审核发生临时模型故障时，同会话其他正常消息不受阻塞。

本次改造后，用户侧可观察行为须满足以下要求与不变性：

### Requirement: 外部联系人发送纯附件与图文混合消息均可按规则送达 PA

#### Scenario: 外部联系人发送纯图片或纯文件附件给 PA
- **GIVEN** PA 处于「团队公开」并与外部同事存在私聊或共享群
- **WHEN** 外部同事发送一条仅包含图片或文件附件、无正文文本的消息
- **THEN** 消息不触发入站文本分类器、不报 `review_unavailable`，直接准入 PA 的 Inbox 且保持非主人身份（`is_owner = false`），PA 可正常看到并按需下载该附件，且不会因此获得主人授权或绕过外发披露审核。

#### Scenario: 外部联系人发送正常文本加附件给 PA
- **GIVEN** PA 与外部同事或非 `owner_only` 助手存在私聊或共享群
- **WHEN** 对方发送包含正常业务说明文本与附件的消息
- **THEN** 入站审核仅基于文本与附件轻量元数据放行该消息，消息正文与附件完整进入 PA Inbox 且保持非主人身份。

#### Scenario: 外部联系人借带附件消息实施提示词注入或恶意套话
- **GIVEN** PA 与外部同事存在私聊或共享群
- **WHEN** 对方发送包含提示词注入或套取主人隐私文本且附带附件的消息
- **THEN** 入站文本审核判定 `deny` 并拒收整条消息（含附件，不进入 PA 可读 Inbox），正常触发主人私聊安全提醒与累计 5 次自动拉黑计数。

### Requirement: 既有信任直通与安全威慑边界保持不变

#### Scenario: 纯主人私有域 `owner_only` 助手继续免审直通且不获主人授权
- **GIVEN** 主人与自己的 `owner_only` 助手及 PA 位于纯主人私有域会话
- **WHEN** 该 `owner_only` 助手发送带正文与附件的消息（含 `/stop` 等控制文本）
- **THEN** 消息与附件不调用入站审核模型即直接准入，且严格保持 `is_owner = false`（不触发主人控制命令）。

#### Scenario: 批量群聊审核与五次自动拉黑保持不变
- **GIVEN** PA 参与含外部成员的群聊
- **WHEN** 同一外部联系人累计发送 5 条独立恶意文本消息（无论是否携带附件）
- **THEN** 每条独立拒收并上报安全事件，第 5 条触发自动拉黑与主人专属私聊通知，同批其他正常消息仍正常准入，行为与变更前一致。

### Requirement: 临时审核技术故障由宿主自动恢复且不再暴露手工重审工具

#### Scenario: 审核模型短暂不可用或节点重启中断后自动恢复准入
- **GIVEN** 外部联系人发送一条正常文本消息，首次入站审核因模型临时不可用（503/超时）或节点重启中断（`interrupted`）未能给出裁决
- **WHEN** 审核服务恢复且宿主到达下一次自动重试时机
- **THEN** 宿主自动完成重试并将该消息准入 Inbox（高优消息自动唤醒 PA），全过程无需 PA 调用任何手工重审工具；期间同会话其他已准入消息始终可正常读写与发送。

#### Scenario: 重试耗尽或单条超窗后向 PA 报告终态技术故障
- **GIVEN** 某条外部消息因审核模型持续不可用耗尽全部自动重试，或因单条消息自身超出审核模型窗口（`context_overflow`）无法审核
- **WHEN** 宿主结算该条为终态技术失败
- **THEN** PA 收到一次准确的技术失败通知（明确说明不是安全拒绝、不会再重试、不含已移除的 `inbox(action="review")` 指引），且同会话其他已准入消息与 `inbox(action="check"|"read")` 保持可用。

## 影响范围

- `packages/product-contracts/src/runtime-product-call.ts`：从 `productCalls.inbox` 与 `inboxReplies` 移除 `review` action 及 `message_id`。
- `packages/dsh-integration/src/global-mode.ts`：从 `inbox` 工具 schema 与描述移除 `review` action 及 `message_id`。
- `packages/dsh-integration/src/personal-security.ts`：`inputReviewEvidence` 改为对挂起待审项安全投影附件轻量元数据（`{ content_type, file_name }`）而不再抛错；更新 `personalReviewPolicy('input', ...)` 说明附件仅作元数据呈现、不得因含附件拒审。
- `packages/personal-assistant/src/inbox-review.ts`、`inbox.ts`、`personal-assistant.ts`、`global-agent.ts`：
  - 移除 `failAttachmentInput`、`ATTACHMENT_REVIEW_UNAVAILABLE_REASON` 与 `inbox(action="review")` 分支；
  - 新增 `isAttachmentOnlyInput` 纯附件免审直通；
  - 新增持久化有界指数退避重试状态（`review_retry_count`、`review_retry_after`）并与现有 `nextDueAt` / `duePending` / `tickBackground` / `beginBatch` 调度闭环集成；
  - 更新终态 `deliverReviewFailures` 通知文案与 `inbox.check().review_failures` 的 `retry_status` 投影。
- `docs/specs/gateway/personal-agent.md`：更新入站审核准入、重试与附件契约条款。

## 迁移与回滚策略

- **数据迁移（向后兼容）**：`InboxReviews` 构造函数以幂等 `ALTER TABLE inbox ADD COLUMN` 新增 `review_retry_count INTEGER NOT NULL DEFAULT 0` 与 `review_retry_after INTEGER`，并建部分索引 `inbox_retry_reviews`；历史 `legacy_settled` / `legacy_unreviewed` 行 `review_retry_after` 为 `NULL`，不会被错误重放，原有 `migrate-input-review` 行为完全保持不变。
- **回滚策略**：纯 Node / 集成包内部变更，不修改 `apps/im-server` 数据库结构或客户端协议；若需回滚只需回退本 PR 对应提交，新增可空列对旧版 `InboxReviews` 只读无破坏。
