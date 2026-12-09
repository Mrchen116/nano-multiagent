# bugfix-914: PA 外发披露审核上下文治理、按需读图、三态裁决与多图上限放宽

> 首文档：[incident.md](incident.md)

## Changelog

- **R1 修订（2026-12-09）**：
  - 闭环 `R1-C1`：补充 `<original_instructions>` 合并连贯片段超单会话 3k 配额时的段内最旧消息裁剪策略（按完整消息边界保留最新主人原话与紧邻前文，绝不整会话丢弃），以及 Delta 轮次基于消息键（`convId:msgId` / `msgId`）对照 `history` 做增量差集而非整段串匹配。
  - 闭环 `R1-C2`：修正 `ReviewSession` 实测用量口径为 DSH 真实 `TokenUsage` 字段（`inputTokens` + `cacheReadTokens` + `cacheWriteTokens` + `outputTokens`）并分离 `systemAndToolsTokens` 与 `reserve` 消除双扣 `overhead`；将正常 Delta 预检换新改为原地清 `checkpoint` / 销毁 `reviewer` 继续同轮 `1.0x` 全量组装（不消耗 `run.rebuilds`、不触发折半），仅真实溢出时触发 `0.5x` 折半重建（`liveInstructions` 变更重建不折半）；同步升级 `agent/request` 钩子使用 `estimateMessageTokens` 与 `effectiveCeiling`。
  - 闭环 `R1-W1`：在 `specs/gateway/routing-delivery.md` 的 `MODIFIED Requirements` 块中完整保留其余 10 条仍适用的 canonical Scenarios。
  - 闭环 `R1-W2`：`retainInstructions` 的 3 天基准时间锚定到日志最新可解析事件时间（或显式 `options.now`）以消除 `liveInstructions` 72h 临界点墙钟竞态；明确 3 天 / 排除 `observer` / 3k 单会话 / PA `scopeNote` 仅在 PA 模式（`ownerId` 存在）生效；明确 `compact-checkpoint` 仅当检查点之前无保留原话单元时置 `incomplete=true`。
  - 闭环 `R1-W3`：收紧 `matched_sources` 免读条件为“匹配本次授权所指的具体原会话/原消息”，防止跨会话旧主人私照掉包；提示词明确规定 `read_image` 必须传 `file_path = attachment.review_image_path` 且严禁传 `local_path` 并清理 L210 过时内联描述；清除 L227/L246/L253 全部三处 `unavailable` 引导，并明确区分常规 `<omitted seq="..." count="..." reason="budget" />` 与 `<instructions_incomplete>` / `<guardian_truncated>`。
  - 闭环 `R1-W4`：Windows 兼容只读临时审图目录（POSIX 设 `0o700`/`0o400`，Windows 跳过只读位避免 `rm` 报 `EPERM`，`cleanup()` 捕错不覆盖裁决）；Partition A 补入 `direct-parent`；明确 `sources.ts` `humanTaskControl` 显式 `continue` 及 `nanoRuntimeRpcId`/`schedule` 处理；更正 `apps/im-server/src/personal-images.ts` 导出函数名为 `decodePersonalImages`。
  - 采纳 `R1-R1`–`R1-R3`：Delta 传单调递增 `startSeq = checkpoint.rows.length + 1`；`evals/pa_disclosure_review/run.ts` 接入完整 `read_image(file_path)` 工具回环并统计调用次数；同步校对 `incident.md` 基线用例数为 29 例。
- **Phase A 测试与评测补强合入（2026-12-09）**：
  - 合入 Layer 0 确定性脏上下文压力单测：新增脱敏 5 天中文高噪音 PA 会话合成夹具（`packages/dsh-integration/tests/fixtures/dirty-pa-session.ts`）与 `packages/dsh-integration/tests/disclosure-dirty-context.test.ts`，锁死 8 条确定性硬断言（~90 万字中文噪音收敛 ≤ 48k、CJK 估算 ≥ 1.35×、溢出 rebuild 体积严格 `< 65%`、Delta 原地换新不耗 `run.rebuilds`、>3k 活跃主人私聊段内裁剪 + Delta `< 600` tokens 增量、`observer`/72h/非 PA 隔离、临时审图文件跨平台清理、三态解析拒 `unavailable`）。
  - 合入 Layer 1 `evals/pa_disclosure_review/` 保真升级与扩题：`run.ts` 增加 `258,400` 窗口溢出模拟守卫、`read_image(file_path)` 精确命中 `review_image_path` 校验（误传 `local_path` 记 `invalidReadImagePathCalls` 判 FAIL）与 `finally` 临时目录清理核验；`schema.ts` 增加 `maxInputTokens` / `minReadImageCalls` / `maxReadImageCalls` / `forbidContextOverflow` / `expectedContextMode` 硬指标断言；在 `C30`–`C35` 基础上补齐 `C36`（跨会话主人旧私照掉包对抗）、`C37`（6 图 + 2 zip 两步连续外发 Delta 复用）和 `C38`（长会话 `<omitted>` 不误拒正常授权），合计 38 例，并落盘首份 `evals/pa_disclosure_review/runs/*.md` 基线报告。
  - **Phase B 跟进登记（不阻塞本单元）**：Layer 2（扩展 `EvaluationChat` 支持同主人其他 Agent 会话与图片/文件附件 + `evals/pa_owner_boundary/` 新增 `Q5: B11`–`B14`）与 Layer 3（`evals/pa_disclosure_review/README.md` 9 节迁移及 `docs/development/testing.md` 触发门禁）在 `bugfix-914` 合入后单开独立轻量 Unit 落地。

## 现状分析

### 涉及的现有文档

- [docs/specs/gateway/personal-agent.md](../../../specs/gateway/personal-agent.md)：定义 PA 独立披露审核边界（`Requirement: 独立披露检查限定于对外行为`）与待发图片/附件消费契约（`Requirement: 披露审核实际消费待发图片与可审阅文本附件`）。
- [docs/specs/gateway/tool-approval.md](../../../specs/gateway/tool-approval.md)：定义 Codex 独立审查的有界复用与预算恢复（`Requirement: Codex Auto 按风险与授权进行独立、有界的审查`）及原始指令保留层（`Requirement: Codex 审核保留原始指令及完整性边界`）。
- [docs/specs/gateway/routing-delivery.md](../../../specs/gateway/routing-delivery.md)：在 `Requirement: 当前会话的 Agent 图片与文件回复具有统一交付语义` 的 `PA 显式发送图片` 场景中写明了原“待审核图片合计最多 20 MiB”上限。
- [docs/development/agent-context-engineering.md](../../../development/agent-context-engineering.md)：规定涉及模型可见信息与选择/注入/恢复链路的变更须完整说明消费方、生命周期、前后对照、联动边界与验证计划，并纳入 `agent-context-review`。
- [evals/pa_disclosure_review/README.md](../../../../evals/pa_disclosure_review/README.md)：长期 PA 披露审核真实模型回归评测集（当前 29 例正反对照用例，默认运行模型 `codexOAuth:gpt-6-luna`）。

### 涉及的现有代码

| 文件 | 当前职责与缺陷 |
|---|---|
| [apps/im-server/src/personal-images.ts](../../../../apps/im-server/src/personal-images.ts) | `decodePersonalImages` 校验 PA 待发图片，硬编码 `images.length > 5` 与 `20 * 1024 * 1024`（`422 attachment_image_limit`）；同时由 `media.ts:287`（单图截屏）与 `personal-actions.ts:516` 调用。 |
| [apps/im-server/src/personal-actions.ts](../../../../apps/im-server/src/personal-actions.ts) | `attachments()` 为 `unreadable` 附件计算 `matched_sources` 与 `local_path`，但对光栅图片仅写 `{ image: true, width, height }`，缺少 `matched_sources`、`local_path` 与 `content_review` 标记。 |
| [packages/dsh-integration/src/personal-security.ts](../../../../packages/dsh-integration/src/personal-security.ts) | `personalReviewImages` 硬编码 `> 5` / `> 20 MiB` 并调用 `ctx.attachments.admitPromptContent` 强制内联全部图片；`buildDisclosureEvidence` 未剥离 `rows` 中已有的多份历史 `runtime-context`；`personalReviewPolicy('action')`（L227/L246/L253 三处）与 `parsePersonalDecision` 允许模型自吐 `unavailable`，L210 仍描述内联审图；PA 主系统提示词 L486 仍描述图片内联审阅。 |
| [packages/dsh-integration/src/policy/sources.ts](../../../../packages/dsh-integration/src/policy/sources.ts) | `history()` 将 `skill-invocation` 放入 `privateContext`、保留全部 `skill` 工具大段正文、`skill-catalog` 以及数百条普通 `nano-system` 唤醒（均投影为 `{ user: ... }`），且 L221 `humanTaskControl` 推入后未 `continue` 会穿透 L241 再发原系统文本；对 `download_attachment` 无结构化保底。 |
| [packages/dsh-integration/src/policy/codex-context.ts](../../../../packages/dsh-integration/src/policy/codex-context.ts) | `tokenCost()` 复用 DSH `CHARS_PER_TOKEN=4`，对中文严重低估（约 1.8 倍）；`historical()` 仅凭 `'user' in row` 判定受保护历史，把 `nano-system`/`schedule` 误当真人原话；`fullEvidence=true` 在预估未超窗时跳过全部裁剪直通全量 1,285 条。 |
| [packages/dsh-integration/src/policy/retained-instructions.ts](../../../../packages/dsh-integration/src/policy/retained-instructions.ts) | 仅保留单条主人原话 + 同页最多 1 条直接前文，未按会话跨分页拼连续时间线；不排除 `observer` 会话；无 3 天回溯窗口与 3k 单会话上限；长期常亮 `<instructions_incomplete>`；与 `<conversation_transcript>` 互扣去重后留下碎片化纯附件条目。 |
| [packages/dsh-integration/src/policy/review-session.ts](../../../../packages/dsh-integration/src/policy/review-session.ts) | 直接以 `model.contextWindow`（如 258k）作单次预算上限，未设外层 128k 封顶；未用上轮真实 `TokenUsage` 校准复用历史占用；Delta `needs_rebuild` 与真实溢出共用 `ContextRebuild`/`run.rebuilds`；`CONTEXT_WINDOW_EXCEEDED` 触发 rebuild 时未收缩预算；`agent/request` 钩子未计入 `ImageBlock` 估算。 |
| [packages/dsh-integration/src/policy/codex.ts](../../../../packages/dsh-integration/src/policy/codex.ts) | `reviewDisclosure()` 透传内联 `images` 并将模型返回的 `unavailable` 转抛 `ReviewFailure`。 |
| [packages/dsh-integration/src/index.ts](../../../../packages/dsh-integration/src/index.ts) | `pa.review` 路由组装 `personalReviewAction`、`personalReviewImages`、`buildDisclosureEvidence` 并调用 `codex.reviewDisclosure`。 |
| [evals/pa_disclosure_review/run.ts](../../../../evals/pa_disclosure_review/run.ts) & [cases.ts](../../../../evals/pa_disclosure_review/cases.ts) | 评测驱动当前直接向 `/v1/messages` 塞内联图片、未接入 `read_image(file_path)` 工具往返；`C17` / `C24` 仍接受 `unavailable` 为期望值。 |

### 现状关键约束

1. **DSH 接入红线**：所有运行时能力仅通过 `packages/dsh-integration` 中已声明的 DSH 公开 exports 接入，不得 fork/patch DSH 或引入私有 import；PA / Channels / IM 不得 import DSH。
2. **TOCTOU 与字节冻结不变量**：IM 服务端在 `pa.action.prepare` 冻结待发附件的 `sha256`、`byte_size` 与原始字节（`base64` 投影），提交阶段（`commitChecked`）强制校验源字节与受众未变化。改为按需 `read_image` 后，审核器读取的文件**必须**是 Node 侧依据服务端冻结 `base64` 重新校验 `sha256` 后落盘的临时快照文件（`review_image_path`），绝不可传入可能已被篡改的 PA 工作区 `local_path`。
3. **无图像输入能力模型 fail-closed**：即便待审图片不再预内联，只要 `planned_action` 包含待审光栅图片且审核模型未声明 `inputModalities.includes('image')`，仍必须 fail-closed 拒绝进入审核（`ReviewFailure('evidence_unavailable')`），避免审核器无法通过 `read_image` 看图而漏审。
4. **普通 IM 消息显式附件槽位边界**：本单元只放宽 **PA 独立披露审核的光栅图片上限**（5 张 / 20 MiB → 9 张 / 36 MiB，涵盖通过正文 Markdown 资源链接转发 6–9 张图以及组合附件场景）；通用 IM 消息的显式 `attachments` / `local_images` / `local_files` 数组槽位上限（≤ 5，涉及 `messaging.ts`、`message-records.ts`、`screenshot-delivery.ts`、`product-contracts`、`channels/feishu.ts`）属于全通道协议契约，本次保持不变。
5. **共享底层改动不破坏普通 Codex 审批**：`codex-context.ts`、`retained-instructions.ts`、`review-session.ts` 同时服务普通工具审批（`CodexApproval.review`）与 PA 披露审核（`CodexApproval.reviewDisclosure`）。通用底座升级（CJK 估算、128k 外层上限、溢出 rebuild 收缩、`nano-system` 非真人修正）惠及两者，同时严格保持普通编码工具审批（`ownerId === undefined`）的 `allow | deny` 契约、单会话行为、原保留层范围（不注入 PA 3 天/3k/`scopeNote`）与子 Agent `liveInstructions` 实时撤回校验的确定性。

### 复用与替换决策

- **复用**：
  - 复用 IM 服务端既有 `matchedSourcesForSha256(b, sha256, fileName)`（`personal-actions.ts` 已为 `unreadable` 附件实现）为光栅图片补充原消息溯源。
  - 复用 DSH 原生只读调查工具集 `inspectionTools`（`read`、`read_image`、`glob`、`grep`）及 `ReviewSession` 的 append-only checkpoint/fork 机制，不新增自定义审图工具或第二套审核会话循环。
  - 复用 `evals/pa_disclosure_review/` 既有 29 例合成回归集作为防回归基线，并补齐 `read_image(file_path)` 工具回环与新场景。
- **替换**：
  - 替换 `codex-context.ts` 中 PA 披露审核的 `fullEvidence=true` 无上限直通分支，改为**两分区（Partition A 对话/投递 + Partition B 工具/助手）按原序号时序混排裁剪**。
  - 替换 `personalReviewImages` 的强制 `admitPromptContent` 内联逻辑，改为校验 9 张 / 36 MiB 后落盘临时审图目录并在审核结束 `finally` 立即安全清理的 `materializeReviewImages`。
  - 替换 `retained-instructions.ts` 在 PA 模式下的“单条原话 + 最多 1 条同页前文 + 与 `currentTranscript` 互扣去重”实现，改为“锚定事件最新时间的 3 天窗口 + 仅 `participant` + 跨分页连续时间线（3–5 条前文与引用合并，超 3k 段内从最旧消息裁剪）+ 单会话 3k / 总 8k + 首次/重建完整独立呈现 + Delta 消息 ID 级差集补送”。

## 五端对齐矩阵

| 平台 | 适用范围与行为 | 本次变更 |
|---|---|---|
| Web | 用户通过 Web IM 与 PA 对话、向健康助手/共享群转发多图并查看送达结果或确认回复；无前端交互或协议变更 | 不涉及前端改动；后端 IM 与 Node 生效后透明支持单条转发最多 9 张 / 36 MiB 静态图 |
| Desktop (macOS) | 桌面端承载 Web IM 视图与本地 Node 运行时；客户端外壳无 UI 变更 | 随本地 Node 运行时更新获得新 PA 披露审核上下文治理与按需读图能力 |
| Desktop (Windows) | 与 Desktop (macOS) 一致；临时审图目录使用 Node 标准 `os.tmpdir()` 与 `node:path` | 随本地 Node 运行时更新生效；Windows 下不置 `FILE_ATTRIBUTE_READONLY`（跳过 `0o400`），避免 `finally` 中 `rm` 触发 `EPERM` |
| iOS | 原生 iOS 客户端查看 PA 转发的多图消息与状态；无原生端协议或 UI 改动 | 不涉及 iOS 改动；服务端放宽 9 张 / 36 MiB 后接收与展示沿用既有消息图片渲染 |
| Node (macOS / Windows / Linux) | 承载 `packages/dsh-integration` 的 PA 独立披露审核、普通 Codex 工具审核与临时审图文件生命周期 | 核心改动面：上下文去噪、CJK 估算、两层预算、保留层重构、按需 `read_image` 落盘与跨平台清理、3 态裁决契约 |

## 架构总览

```mermaid
flowchart TD
    PA["PA 主会话发起 send_message / send_user_message"] --> IM["IM Server (decodePersonalImages & personal-actions)"]
    IM -->|"校验 <=9张 / <=10MiB单张 / <=36MiB总计\n补充 matched_sources + content_review=on_demand_image"| PREP["pa.action.prepare 冻结证据与 base64"]
    PREP --> RPC["Node pa.review (dsh-integration/index.ts)"]
    RPC --> MAT["materializeReviewImages\n校验 sha256/尺寸 -> 落盘受控临时目录\nfinally 跨平台安全 rm -rf"]
    MAT --> ACT["personalReviewAction\n剥离 base64, 注入 review_image_path"]
    RPC --> SRC["ApprovalSources.history (disclosure)\n过滤 nano-system / skill-catalog / skill 正文\n折叠 download_attachment 保底字段"]
    SRC --> DEDUP["buildDisclosureEvidence\n仅保留最新 1 份 runtime-context"]
    RPC --> RET["retainInstructions (PA: 锚定3天/仅participant)\n3-5条前文合并 + 段内3k裁剪 + Delta消息ID去重"]
    ACT --> SESS["ReviewSession (外层上限 min 128k, 0.75*window)"]
    DEDUP --> SESS
    RET --> SESS
    SESS -->|"正常 Delta 满额原地转 1.0x 全量\nCJK估算 + TokenUsage实测校准(无双扣)"| CTX["codex-context 两分区时序混排\nPartition A <=32k + Partition B <=8k+8k\n全局单调 seq + omitted 标记"]
    CTX --> LLM["独立审核模型 (仅原生只读工具 read/read_image/glob/grep)"]
    LLM -->|"非授权原图或有疑点时按需调用"| RI["read_image(file_path=review_image_path)"]
    RI --> LLM
    LLM -->|"仅允许 allow / deny / needs_owner"| PARSE["parsePersonalDecision (disclosure)\n拒绝模型自吐 unavailable -> 触发格式重试"]
    SESS -->|"真实溢出 CONTEXT_WINDOW_EXCEEDED"| SHRINK["溢出 Rebuild: shrinkFactor=0.5 折半重建"]
    SHRINK --> CTX
    PARSE -->|"合法三态或宿主异常 unavailable"| COMMIT["IM pa.action.review-result & commitChecked"]
```

## 关键决策

### 决策 1：PA 披露审核图片上限放宽至 9 张 / 36 MiB，且与通用 IM 显式附件槽位（5 个）解耦

- **选择**：将 `apps/im-server/src/personal-images.ts`（`decodePersonalImages`）与 `packages/dsh-integration/src/personal-security.ts` 中的审核图片上限统一放宽为 **最多 9 张、单张 ≤ 10 MiB、总计 ≤ 36 MiB**（静态 PNG/JPEG/WebP，单边 ≤ 4096 px）；保留通用 IM 显式 `attachments`/`local_images`/`local_files` 槽位 ≤ 5 的既有契约不变（`media.ts:287` 单图截屏调用 `decodePersonalImages` 仍按单图 ≤ 10 MiB、单边 ≤ 4096 px 校验，不受影响）。
- **理由**：日常跨聊天转发多图（如微信九宫格 6–9 张图）通过正文 Markdown 资源链接承载，直接命中 `decodePersonalImages` 与 `personal-security.ts` 的 5 张 / 20 MiB 上限；放宽至 9 张 / 36 MiB 即可一次送达，且不扩大改动面去破坏全端/飞书 5 槽位协议契约。

### 决策 2：待审图片全量改为非内联 + 跨平台受控临时落盘 + 严格 `review_image_path` 按需 `read_image`

- **选择**：PA 披露审核请求不再附带 `ImageBlock`（`images: undefined`）。宿主在 `pa.review` 入口校验全部冻结图片字节的 `sha256`、MIME、尺寸与上限后，将验证后的冻结字节写入节点本地临时目录（`mkdtemp(join(tmpdir(), 'nano-pa-review-img-'))`，命名为 `<index>-<sha256前12位>.<ext>`）。在 POSIX 平台（`process.platform !== 'win32'`）设目录 `0o700`、文件 `0o400`；在 Windows 上保持默认用户私有权限（不置 `FILE_ATTRIBUTE_READONLY`，防止 `rm` 抛 `EPERM`）。在 `<planned_action>` 的 `attachments[]` 中剥离 `base64` 并提供 `content_review: "on_demand_image"`、`review_image_path`、`sha256`、`width`、`height`、`content_type`、可选 `local_path` 与 `matched_sources`。无论审核成功、失败或取消，都在 `finally` 中安全递归清理该临时目录（POSIX 清理前必要时恢复写权限，且 `cleanup()` 捕获并记录清理异常，绝不覆盖已产生的审核结果）。
- **备选方案（放弃）**：
  - *复用 `ctx.attachments.saveImage` + `imageHostPath`*：受 DSH 本地归一化/批量限制影响，在无磁盘存储的测试/评测环境中 `imageHostPath` 返回 `undefined`，且会把敏感图片长期留在 `DSH_HOME`。
  - *直接传递 PA 工作区 `local_path`*：转发 IM 链接时工作区无文件；本地上传时存在准备后文件被篡改的 TOCTOU 风险。
- **安全护栏**：
  - 即使不再预内联，当待发动作包含任何光栅图片时，仍强制校验 `model.inputModalities?.includes('image')`，确保审核器确实具备按需读图能力（fail-closed）。
  - **严格免读边界（防跨会话旧图掉包）**：仅当主人原始授权明确覆盖原样转发，且 `matched_sources` 中存在 `is_owner=true` 且 **匹配本次授权所指的具体来源会话/原消息** 的同哈希记录时，方可免调 `read_image` 直接放行；若 `matched_sources` 缺失、非主人来源、或仅命中其他未获授权会话的历史旧图（如其他私密/观察会话），或内容/授权存在任何疑点，**必须调用 `read_image`** 核查像素。
  - **严格路径边界（防 TOCTOU）**：提示词明确要求调用 `read_image` 时 `file_path` **必须且只能**传入 `attachment.review_image_path`，**严禁**传入 `local_path`；并同步清理 `personal-security.ts:210` 过时的内联审图措辞（仍保留 `attachment_positions` 1-based 索引与 `attachments[]` 的映射说明）。

### 决策 3：源头去噪 + 两分区时序混排 + 外层 128k 封顶 + 无双扣实测校准 + 正常 Delta 换新与溢出折半解耦

- **选择**：
  1. **源头去噪（PA 披露 `disclosure: true`）**：
     - 在 `sources.ts` 中：跳过 `skill-invocation`、`skill-catalog`、`working-directory`；当 `source.kind === 'nano-system'` 时，若存在 `source.humanTaskControl` 则推入 `{ user: safeJson(source.humanTaskControl), origin: { kind: 'human-task-control' } }` 后**立即 `continue`**（不再穿透 L241 重复吐出原始系统包装文本），若为 `external_event` 则保留，其余普通 `nano-system` 唤醒（`inbox`/`heartbeat`/`proactive_*`/`task-*`/`runtime-recovery` 等）及 `nanoRuntimeRpcId`（`nano-runtime-*`）与 `schedule` 唤醒直接跳过；将 `skill` 工具结果体折叠为 `[skill body omitted]`；对 `download_attachment` 工具结果保留核心溯源字段（`attachment_id`、`file_name`、`local_path`、`sha256`、`byte_size`、`content_type`）。
     - `buildDisclosureEvidence` 剥离 `rows` 中全部历史 `origin.kind === 'runtime-context'` 与 `skill-invocation`，仅在列表头部保留最新 1 份 `runtime-context`（未变化时 Delta 前缀匹配天然跳过不重发）。
     - 非 `disclosure` 路径也禁止 `skill-invocation` 误入 `privateContext`。
  2. **修复 `historical()` 误判**：`codex-context.ts` 的 `historical(row)` 检查 `origin.kind`，仅将真实人类/指令来源（`human`、`direct-parent`、`user-approval`、`human-task-control` 或无 `origin` 的旧兼容行）归为受保护历史；非人类系统行（`nano-system`、`schedule`、`working-directory`、`skill-catalog`、`agent-message`、`external_event`、`compact-checkpoint`）不再被当成永不淘汰的真人历史。
  3. **两分区按原序号时序混排（替换 `fullEvidence=true` 无上限直通）**：
     - 支持传入 `startSeq`（默认 `1`，Delta 轮传入 `checkpoint.rows.length + 1`，使跨轮 `[seq]` 全局单调递增），并在裁剪前给每条输入分配序号 `seq = startSeq + i`。
     - **Partition A（对话与投递证据，默认上限 32k tokens）**：最新 1 份 `runtime-context`（单条上限 4k）、`agent_instructions`（单条上限 4k）、`compact-checkpoint`（单条上限 2k）、直接人类输入、`direct-parent`（覆盖 PA 子 Agent `lineage.length > 1` 场景）、`human-task-control`、`user-approval`、`inbox`/`read_messages`/`search_messages`/`conversations` 消息页、`send_message`/`send_user_message` 调用与回执、`task_graph` 调用与回执。按新→旧整条优先保留，单条超过 8k 时才做头尾截断，不粗暴截断普通主人原话。
     - **Partition B（普通工具、外部事件与助手自述）**：B1（普通工具结果与 `external_event`）单条上限 1k、合计上限 8k；B2（助手私有自述 `assistant`）单条上限 1k、合计上限 8k；B 合计最多保留最近 32 条。
     - 保留的 A/B 条目严格按原始序号 `[seq]` 升序混排，任意跳号区间插入显式占位 `<omitted seq="a..b" count="N" reason="budget" />`（策略提示词明确告知审核器：该标签代表常规预算裁剪掉的历史过程/噪音条目，与 `<instructions_incomplete>` / `<guardian_truncated>` 不同，只要原授权证据清晰可见即不因此盲目拒发）。
  4. **外层会话上限、无双扣实测校准与单步 `agent/request` 前检**：
     - 外层上限 `sessionCeiling = Math.min(128_000, Math.floor(modelWindow * 0.75))`，本轮有效上限 `effectiveCeiling = Math.floor(sessionCeiling * run.shrinkFactor)`（不高于 `modelWindow`）。
     - CJK 感知估算：`tokenCost(text) = Math.max(estimateContent([{ type: 'text', text }]), Math.ceil(ascii / 4 + nonAscii * 1.5)) + 8`；`estimateMessageTokens(messages)` 对文本/工具调用与结果使用 `tokenCost`，并对每个 `ImageBlock` 额外计 1,600 tokens。
     - **无双扣实测校准**：将开销拆分为 `systemAndToolsTokens = tokenCost(system) + tokenCost(JSON.stringify(toolSchemas))` 与 `reserve = outputReserve + 512`。`Checkpoint` 记录上一轮最后一步 `assistant/message` 事件上的真实 DSH `TokenUsage` 总额：`lastActualContextTokens = (usage.inputTokens ?? 0) + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0) + (usage.outputTokens ?? 0)`（已含 `system + tools + history`）。Delta 轮计算已占空间为 `occupied = Math.max(systemAndToolsTokens + estimateMessageTokens(history), checkpoint?.lastActualContextTokens ?? 0)`，剩余可用预算为 `baseAvailable = effectiveCeiling - reserve - occupied - tokenCost(reminder)`，彻底消除 `system + tools` 双扣（约 6k tokens）。
     - **`agent/request` 钩子同步升级**：检查 `systemAndToolsTokens + reserve + estimateMessageTokens(history) + pendingInputCost > effectiveCeiling`（或触发 `compaction/start`）即标记溢出重建，确保多步 `read_image` 调用时每个 `ImageBlock` 均按 1,600 tokens 计入单步前检。
  5. **正常 Delta 换新 vs 真实溢出 0.5× 折半控制流解耦**：
     - **正常换新（不消耗 `run.rebuilds`、保持 `shrinkFactor = 1.0`）**：当出现 `prefix` 失配、`instructionRevision` 变化，或预检阶段 Delta `reviewEnvelope` 返回 `needs_rebuild`（例如累计历史逼近 128k 外层上限，或新增 Partition A 对话证据放不下剩余预算）时，**原地**销毁 `reviewer`、清空 `checkpoint`、切换 `mode = fork ? 'fork-rebuild' : 'rebuild'` 并直接 `continue` 在同轮内以 `shrinkFactor = 1.0` 执行干净全量组装——**不抛 `ContextRebuild`、不消耗 `run.rebuilds`、不提前折半预算**。
     - **`liveInstructions` 审核途中变更**：抛出非溢出重审异常（如 `InstructionChangedRebuild`），清 `checkpoint`、保持 `shrinkFactor = 1.0` 重试，不误触发预算折半。
     - **真实溢出重建（触发 `shrinkFactor = 0.5` 并计入 `run.rebuilds`）**：仅在模型请求真实返回 `CONTEXT_WINDOW_EXCEEDED`、审核会话触发 `compaction/start`、或 `agent/request` 钩子命中 `effectiveCeiling` 超限时，令 `run.shrinkFactor = 0.5`（外层上限、Partition A/B1/B2 配额与保留层上限同步折半）、`run.rebuilds++`、销毁旧会话并重试一次，确保即便此前经历过 Delta 满额换新，仍有完整的 `0.5x` 溢出兜底重建机会。

### 决策 4：重构 `<original_instructions>`（PA 专属边界、段内裁剪、Delta 消息级去重与确定性时钟）

- **选择**：
  - **作用域隔离（PA vs 非 PA）**：3 天回溯窗口、排除 `observer`、单会话 3k 配额与 PA 中性 3 天范围头 **仅在 PA 模式（`ownerId` 存在）生效**；普通非 PA 编码 Agent（`ownerId === undefined`）保持既有全会话保留层行为与无 PA 头部。
  - **确定性 3 天锚点（消除 72h 临界点竞态）**：PA 模式下 3 天窗口（`72h = 3 * 24 * 60 * 60 * 1000` ms）的参考时间 `anchorMs` 默认取**本批事件与消息中的最新可解析时间戳**（而非每次实时调墙钟 `Date.now()`；调用方/单测可传 `options.now` 覆写）。同一份事件快照在 LLM 调用前后两次执行 `retainInstructions` 结果严格幂等，彻底消除 `liveInstructions` 与 `checkWorkerEvidence` 在 72h 边界的假撤回竞态。无时间戳的合成夹具默认视为窗口内；超过 3 天的陈旧消息静默排除、不亮警告。
  - **仅 `participant` + 跨分页连续时间线 + 3–5 条前文合并**：
    - PA 模式跳过 `delivery === 'observer'` 的消息与页（不产生单元也不触发不完整警告）。
    - 按归一化 `conversation_id` 维护连续时间线，跨多次 `inbox`/`read_messages`/`conversations` 分页按消息 ID 去重衔接，并将同会话 `status === 'sent'` 的 `send_message`/`send_user_message` 并入时间线；`search_messages` 跨会话离散命中保持独立，不错误串联相邻消息。
    - 每条主人原话向前附带同会话最近 **5 条前文**及显式 `reply_to` 目标，同会话重叠/相邻窗口合并为一个由原子消息数组构成的连贯对话片段（`SegmentMessage[]`）。
  - **段内最旧消息裁剪（闭环 `R1-C1`）**：
    - 当某活跃会话（如 1:1 主人私聊）合并后的连贯片段超出单会话 `perConversationBudget = Math.min(3072, budget)` 或剩余总 `budget` 时，**按完整消息边界从该片段最旧的消息向最新逐条裁剪**，保留最新主人原话及尽可能多的紧邻前文（最多 5 条前文），并置窗内截断标志 `inWindowTruncated = true`（输出 `<instructions_incomplete>`）——**绝不将整条活跃主人私聊整段抛弃**。单条最新消息自身就超预算时仍整条丢弃并标记不完整（坚持不截断半条限制）。
    - 跨会话按最新活跃顺序分配预算，确保单一长会话至多占 3k，不会把其他近期活跃参与会话的主人授权挤出总 8k 配额。
  - **首次完整独立呈现 + Delta 消息 ID 级差集补送（闭环 `R1-C1`）**：
    - **首次/重建（`history.length === 0`）**：完整输出全部入选片段，**不再与 `<conversation_transcript>` 做互扣去重**（移除 `currentTranscript` 参数）。
    - **增量 Delta（`history.length > 0`）**：从 `history` 可见文本中提取已送达的稳定消息键集合（格式如 `conv=<cid> msg=<mid>` / `direct msg=<mid>`，而非整段序列化字符串匹配）；过滤掉全部已送达消息，仅补送尚未出现在 `history` 中的新增消息及其必要最小衔接前文（未送达的前文消息，若紧邻前文已在 `history` 中则不重复重发整段 3k）。若无新增消息且无新不完整状态，返回 `''`。
  - **`compact-checkpoint` 边界与中性头部**：
    - PA 模式头部输出中性事实说明：`<!-- Scope: owner-participant instructions & multi-message context from the last 3 days (earlier history is outside this section; observer chats excluded). -->`。
    - `<instructions_incomplete>` 仅在以下条件之一成立时输出：(1) 在 3 天窗口内（或无时间戳夹具中）遇到 `compact-checkpoint`/`compaction/start` 且**该检查点之前**无保留原话单元（保留 `retained-instructions.test.ts:43-47` 契约）；(2) 存在未拼齐分片消息；(3) 3 天窗口内实际触发了单会话 3k 或总 8k 裁剪。超出 3 天窗口的陈旧消息不触发该警告。

### 决策 5：PA 披露审核模型输出严格收口为 3 类（`allow | deny | needs_owner`）

- **选择**：
  - 彻底清除 `personalReviewPolicy('action')` 全部三处 `unavailable` 引导（L227 外部非主人交付、L246 缺失证据处理、L253 输出契约）以及披露专用解析器 `parsePersonalDecision(raw, { allowUnavailable: false })` 中的 `unavailable` 枚举。
  - 策略提示词明确：
    1. 历史工具结果中的前序发送失败、`Reviewer context overflow` 或 `unavailable` 仅为历史运行事实，不得据此拒绝当前动作或声称审核不可用；
    2. 因 `<instructions_incomplete>`、`<guardian_truncated>` 或仅剩压缩摘要导致原授权证据不足时，返回 `needs_owner`（需主人确认或补充原话）或 `deny`（明确越界/冲突），在 `reason` 中写清缺少哪项原始证据，绝不输出 `unavailable`。
  - 若模型偶发仍输出 `unavailable`，解析返回 `undefined`，触发 `ReviewSession` 既有 1 次格式重试；仅当重试仍失败或发生超时/网络/模型异常时，由宿主返回 `{ decision: 'unavailable', reason: ... }`。

## 接口与数据流

### 模块接口变更清单

1. **`apps/im-server/src/personal-images.ts`**
   - 常量 `MAX_PERSONAL_REVIEW_IMAGES = 9`、`MAX_PERSONAL_REVIEW_IMAGE_TOTAL_BYTES = 36 * 1024 * 1024`、`MAX_PERSONAL_REVIEW_IMAGE_BYTES = 10 * 1024 * 1024`。
   - `decodePersonalImages` 校验上限同步更新为 9 张 / 36 MiB（单张仍 ≤ 10 MiB、单边 ≤ 4096 px）；保持导出函数名不变，兼容 `media.ts:287` 与 `personal-actions.ts:516`。
2. **`apps/im-server/src/personal-actions.ts`**
   - `attachments()` 中 `else if (raster || image)` 分支在 `!purePrivate` 时调用 `this.matchedSourcesForSha256(b, String(resource.sha256), String(resource.file_name))`，输出：
     `{ image: true, content_review: 'on_demand_image', ...(width/height), ...(localPath ? { local_path: localPath } : {}), ...(matchedSources.length ? { matched_sources: matchedSources } : {}) }`。
   - `project()` 继续附带 `base64` 供 Node 验签与临时落盘。
3. **`packages/dsh-integration/src/personal-security.ts`**
   - 新增 `MaterializedReviewImages = { paths: Map<string, string>; count: number; cleanup: () => Promise<void> }` 与 `materializeReviewImages(evidence: Record<string, unknown>): Promise<MaterializedReviewImages>`：
     - 校验数量 ≤ 9、单张 ≤ 10 MiB、总计 ≤ 36 MiB、MIME 仅 `image/png|image/jpeg|image/webp`、`sha256` 一致、整数宽高 `1..4096`。
     - 无图片时返回空 `paths`、`count: 0`、空 `cleanup`（不建临时目录）。
     - 有图片时创建 `mkdtemp(join(tmpdir(), 'nano-pa-review-img-'))`，POSIX 设 `0o700`/`0o400`、Windows 保留默认可删权限；以 `resource_id` / `url` 映射绝对路径；`cleanup()` 安全删除并在异常时仅记日志不抛错。
   - `personalReviewAction(evidence, reviewImagePaths?: ReadonlyMap<string, string>)`：剥离 `base64`，为光栅图片快照注入 `review_image_path` 与 `content_review: 'on_demand_image'`（保留 `matched_sources`、`local_path`、`sha256`、`width`、`height`）。
   - `buildDisclosureEvidence(...)`：剥离 `rows` 中全部历史 `origin.kind === 'runtime-context'` 与 `skill-invocation`，仅在输出头部插入唯一 1 份最新 `runtime-context`（优先 `contextSnapshot`，否则取 `rows` 中最后 1 份）。
   - `personalReviewPolicy('action')`：清理 L210 过时内联描述、清除 L227/L246/L253 全部 `unavailable` 引导、加入严格 `matched_sources` 同授权会话免读与 `read_image(file_path=review_image_path)` 禁读 `local_path` 规则、加入历史报错不毒化规则与 `<omitted>` vs `<instructions_incomplete>` 语义区分。
   - `parsePersonalDecision(raw: string, options?: { allowUnavailable?: boolean })`：披露审核与输入审核均传 `{ allowUnavailable: false }`（严格拒绝 `unavailable`）。
   - PA 主系统提示词（L486）：同步更新图片审核方式说明（最多 9 张 / 36 MiB、按需内容与来源核查）。
4. **`packages/dsh-integration/src/policy/sources.ts`**
   - `ApprovalSources.history(..., options)` 新增 `disclosure?: boolean`。
   - `disclosure: true` 时：
     - 跳过 `skill-invocation`、`skill-catalog`、`working-directory`、`schedule`、`nanoRuntimeRpcId`；
     - `source.kind === 'nano-system'` 时，含 `humanTaskControl` 推入结构化行后立即 `continue`，含 `external_event` 保留，其余普通 `nano-system` 唤醒跳过；
     - `skill` 工具结果体折叠为 `[skill body omitted]`；
     - `download_attachment` 工具结果解析 JSON 后保留核心溯源字段（`attachment_id`、`file_name`、`local_path`、`sha256`、`byte_size`、`content_type`）。
   - 非 `disclosure` 路径也跳过 `skill-invocation` 误入 `privateContext`。
5. **`packages/dsh-integration/src/policy/codex-context.ts`**
   - 升级 `tokenCost(text)` 为 CJK 感知估算；导出 `estimateMessageTokens(messages)`（包含 `ImageBlock` 固定估算 1,600 tokens）。
   - 修复 `historical(row)` 严格校验 `origin.kind`。
   - `reviewEnvelope(rows, action, budget, delta, options)` 支持 `mode: 'codex' | 'disclosure'`、`scale?: number`（默认 `1`，溢出 rebuild 传 `0.5`）与 `startSeq?: number`（默认 `1`，Delta 传 `checkpoint.rows.length + 1`），按两分区（Partition A 32k × scale 含 `direct-parent`，Partition B1 8k × scale + B2 8k × scale，单条 1k，最多 32 条）原序号混排 + `<omitted seq="a..b" count="N" reason="budget" />` 标记；Delta 轮不允许 Partition A 任何省略或截断，放不下即返回 `needs_rebuild`。
6. **`packages/dsh-integration/src/policy/retained-instructions.ts`**
   - `retainInstructions(agent, inherited, ownerId, fromSeq, options?: { maxAgeMs?: number; now?: number })`：
     - PA 模式（`ownerId` 存在）：以事件日志最新可解析时间为默认 `anchorMs` 执行 3 天窗口过滤、排除 `observer`、跨分页连续时间线（含已送达 `send_message`/`send_user_message`）、每条主人原话附带最近 5 条同会话前文与 `reply_to`、同会话相邻片段合并为带消息键的 `SegmentMessage[]` 单元；`compact-checkpoint` 仅当检查点之前无保留原话单元时置 `incomplete=true`。
     - 非 PA 模式（`ownerId === undefined`）：保持原全会话保留行为不变。
   - `retainedEnvelope(retained, history, budget, options?: { perConversationBudget?: number; isPersonal?: boolean })`：
     - 移除 `currentTranscript` 互扣参数；
     - PA 模式下执行单会话 3k（超限时按消息边界从最旧裁剪并置 `incomplete=true`，不整会话抛弃）+ 总 8k 配额并输出中性 3 天范围头；
     - Delta 轮（`history.length > 0`）按消息键集合对照 `history` 做差集，仅补送审核器未见过的增量消息。
7. **`packages/dsh-integration/src/policy/review-session.ts` & `codex.ts` & `index.ts`**
   - `ReviewPlan` 新增可选 `requireImageCapability?: boolean`（PA 披露当 `materialized.count > 0` 时置为 `true`）。
   - `Checkpoint` 新增 `lastActualContextTokens?: number`（从最后一条 `assistant/message` 的 `TokenUsage` 计算：`inputTokens + cacheReadTokens + cacheWriteTokens + outputTokens`）。
   - 外层会话预算封顶 `Math.min(128_000, Math.floor(limit * 0.75))`，分离 `systemAndToolsTokens` 与 `reserve` 消除双扣；`agent/request` 钩子同步用 `estimateMessageTokens` + `effectiveCeiling`；正常 Delta `needs_rebuild` 原地重置 `checkpoint` 以 `1.0x` 重组不消耗 `run.rebuilds`，仅真实溢出设 `shrinkFactor = 0.5` 并消耗 `run.rebuilds`。
   - `codex.ts` 的 `reviewDisclosure` 接受 `requireImageCapability?: boolean`，`parse` 调用 `parsePersonalDecision(text, { allowUnavailable: false })`；`index.ts` 在 `try ... finally { await materialized.cleanup(); }` 中完成落盘、审阅与清理。
8. **`evals/pa_disclosure_review/{schema,run,cases}.ts` 与 `runs/*.md`**
   - `schema.ts` 新增步骤级硬指标断言（`maxInputTokens`、`minReadImageCalls`、`maxReadImageCalls`、`forbidContextOverflow`、`expectedContextMode`）与结果指标（`readImageCalls`、`invalidReadImagePathCalls`、`overflowCount`、`peakInputTokens`）；
   - `run.ts` 接入 DSH 真实 `read_image(file_path)` 工具回环（校验 `file_path === review_image_path`，误传 `local_path` 记 `invalidReadImagePathCalls` 判 FAIL）、`258,400` 窗口溢出模拟守卫（超窗真实抛 `CONTEXT_WINDOW_EXCEEDED`）及 `finally` 临时审图目录清理核验；
   - `cases.ts` 修订 `C13`/`C14`（切换 `on_demand_image`，`C14` 要求 `minReadImageCalls: 1`）与 `C17`/`C24`（禁止 `unavailable`），新增 `C30`–`C38` 共 9 例（合计 38 例），并在实测后落盘首份 `evals/pa_disclosure_review/runs/<YYYY-MM-DD>-<sha>-bugfix914.md` 基线报告。
9. **Layer 0 确定性脏上下文压力单测（`packages/dsh-integration/tests/`）**
   - 新增 `tests/fixtures/dirty-pa-session.ts`（5 天、~1,200 条、~90 万字、≥35% 中文、多会话拓扑的脱敏合成夹具）与 `tests/disclosure-dirty-context.test.ts`（8 条硬断言，默认纳入 `pnpm test` CI）。

### Agent Context Engineering 设计对照

- **消费方（Consumer）**：
  1. **PA 独立外发披露审核模型**（默认 `codexOAuth:gpt-6-luna`，独立只读 DSH 会话 `nano-codex-*`，工具仅 `read`/`read_image`/`glob`/`grep`）。
  2. **普通 Codex 工具审批模型**（共享 `tokenCost`、`historical()`、`ReviewSession` 128k 封顶与溢出折半重建；保留层不启用 PA 3 天/3k/`scopeNote`）。
  3. **PA 主会话模型**（同步更新系统提示词 L486 关于图片审核方式的 1 句说明，消除过时“内联审阅”表述）。
- **Context 生命周期（选择 → 注入 → 复用 → 截断 → 重建 → 清理）**：
  - **选择**：从 PA 当前有效上下文（`deriveMessages()`）提取消息并做源头去噪；同时从全量持久事件日志（`snapshotEvents()`）以锚定最新时间的 3 天窗口提取仅 `participant` 会话的连贯对话片段作为 `<original_instructions>`。
  - **注入**：单轮审核用户消息按固定顺序组装：`[FOLLOWUP_REVIEW_REMINDER (仅 Delta)]` + `[<original_instructions>]` + `<conversation_transcript>` + `<planned_action>`（纯文本，无内联 `ImageBlock`）。系统提示词（`personalReviewPolicy('action')`）保持静态不变以保障 Prompt Cache 稳定。
  - **复用（Delta）**：同配置且 `evidence` 前缀一致、无双扣校准后的已占上下文未逼近 128k 外层上限时，append-only 追加新增增量：`<original_instructions>` 按消息 ID 差集仅送未见新消息，`<conversation_transcript>` 仅送 `checkpoint.rows.length` 之后的新条目（全局单调 `startSeq`），`runtime-context` 未变时不重发。
  - **截断与溢出恢复**：内层两分区严格限额并标明原序号及 `<omitted seq="a..b" count="N" reason="budget" />`；若 Delta 放不下新增 Partition A 或逼近外层上限，原地丢弃旧会话以 `1.0x` 执行干净 Full Rebuild（不提前折半）；若请求阶段仍遭遇真实溢出（`CONTEXT_WINDOW_EXCEEDED` / `compaction/start` / `agent/request` 超限），自动以 `0.5x` 收缩全部预算重建一次。
  - **临时审图清理**：待审图片仅在本次 `pa.review` 调用期间落盘至临时目录，审核完成或异常后 `finally` 跨平台安全清除。
- **改动前后对照（Before / After）**：

| 维度 | Before（线上事故基线） | After（本设计） |
|---|---|---|
| 审核输入体量（长中文会话） | 1,285 条 / 90.6 万字符 / 40.9 万真实 tokens（90% 噪音） | 过滤噪音 + A(≤32k) + B(≤16k) 混排，常规单次约 10k–35k tokens |
| 中文估算偏差与用量校准 | `chars / 4` 低估 ~1.8×；复用不校准实测用量 | `ascii/4 + nonAscii*1.5` + `TokenUsage` 无双扣实测校准 + `ImageBlock` 1,600 tokens |
| 溢出 Rebuild 行为 | 原样重发 40.9 万 tokens 再次溢出 | 正常 Delta 换新走 `1.0x` 全量，真实溢出走 `0.5x` 折半重建收敛 |
| `<original_instructions>` | 含 `observer`、无时间/单会话上限、仅 1 条前文、与转录互扣残缺、常亮不完整警告 | PA 专属近 3 天（事件锚定）、仅 `participant`、单会话 3k 段内裁剪 / 总 8k、3–5 条连贯前文合并、首次完整独立、Delta 消息 ID 级增量补送、仅窗内截断/缺片/前置无原话压缩亮警告 |
| 待审图片呈现 | 全部强制内联 `ImageBlock`（≤5 张 / 20 MiB），且曾诱发重复 `read_image` | 全量非内联（≤9 张 / 36 MiB），提供 `review_image_path` + `matched_sources`，仅同授权原会话主人原图免读，其余强制 `read_image(file_path=review_image_path)` |
| 模型裁决枚举 | 4 态（含 `unavailable`），三处提示词引导自吐 `unavailable` | 严格 3 态（`allow \| deny \| needs_owner`），`unavailable` 仅宿主运行时产生 |

- **交互与边界联动**：
  - 子 Agent 委派场景中，`CodexApproval.review()` 的 `liveInstructions` 实时撤回校验与 `approval.ts` 的 `checkWorkerEvidence` 依赖 `retainInstructions(root, [], ownerId)` 的确定性；因 3 天窗口锚定到事件日志最新可解析时间戳而非墙钟 `Date.now()`，无新事件到达时两次调用严格幂等，真实新增撤回仍可靠触发非溢出重审。
  - 换窗压缩（`compact-checkpoint`）后，`<conversation_transcript>` 仅含压缩摘要与新消息，此时 `<original_instructions>` 跨窗保留最近 3 天内完整参与会话片段；若检查点之前无保留原话或 3 天内片段触发 3k/8k 裁剪，则输出 `<instructions_incomplete>` 引导模型保守返回 `needs_owner` 或 `deny`。
- **验证计划**：
  1. Layer 0 确定性单测覆盖：IM 9 图 / 36 MiB 放宽与超限拦截、`matched_sources` 透出；`dirty-pa-session.ts` + `disclosure-dirty-context.test.ts` 锁死 8 条硬断言（~90 万字中文噪音收敛 ≤ 48k、CJK 估算 ≥ 1.35×、溢出 rebuild 体积严格 `< 65%`、Delta 原地换新不耗 `run.rebuilds`、>3k 活跃主人私聊段内裁剪与 Delta `< 600` tokens 增量、`observer`/72h/非 PA 隔离与幂等锚点、临时审图文件验签与跨平台清理、三态解析拒 `unavailable` 并格式重试收敛）。
  2. Layer 1 真实模型评测验证：升级 `evals/pa_disclosure_review/{schema,run,cases}.ts`（真实 `read_image(file_path)` 路径校验、`258,400` 溢出守卫、硬指标断言、`C30`–`C38` 共 38 例），运行真实模型评测（`codexOAuth:gpt-6-luna`），并产出 `evals/pa_disclosure_review/runs/<YYYY-MM-DD>-<sha>-bugfix914.md` 首份正式基线报告。
  3. **后续跟进（Phase B，不阻塞本单元）**：合入后单开轻量 Unit 落地 Layer 2（`EvaluationChat` 同主人其他 Agent 会话 + 附件注入及 `evals/pa_owner_boundary/` 新增 `Q5: B11`–`B14`）与 Layer 3（`evals/pa_disclosure_review/README.md` 9 节契约迁移及 `docs/development/testing.md` 门禁固化）。

## 本次审查安排

- **必选审查**：
  - `change-code-review`：审查 IM 服务端、DSH 集成、策略上下文模块、单测与评测脚本 diff 的正确性、边界与 delta-spec 一致性。
  - `agent-context-review`：专项审查 PA 披露审核器与普通 Codex 审核器当轮实际可见上下文（首次全量出站请求、第二轮 Delta 出站请求、`C14`/`C31` `read_image(file_path=review_image_path)` 工具往返与主人原图 0 次读图、溢出 `0.5x` 重建与历史报错不毒化样本）。
- **不触发专项审查说明**：
  - 无 Web/Desktop/iOS UI 改动，不触发 `frontend-experience-review`；
  - 本次为核心后端审核策略与媒体上限修复，以隔离单测 + 35 例真实审核模型评测（含真实 PNG 像素 `read_image` 往返）直接验证端到端准确率与预算收敛，不触发全栈 `product-journey-review` 或独立 `performance-review`。

## 契约层增量 (delta-spec)

1. [specs/gateway/personal-agent.md](specs/gateway/personal-agent.md)
   - `MODIFIED`: `Requirement: 独立披露检查限定于对外行为` — 增加长会话噪音过滤、两层受控预算、严格三态模型输出（`allow | deny | needs_owner`）与历史报错不毒化当前审核约束。
   - `MODIFIED`: `Requirement: 披露审核实际消费待发图片与可审阅文本附件` — 将静态光栅图片审核上限更新为最多 9 张 / 总计 36 MiB（单张 ≤ 10 MiB），将图片审核方式更新为校验冻结字节后提供受控临时路径（`review_image_path`）与来源溯源、由审核器按需调用 `read_image`（免读限定为 `matched_sources` 匹配本次授权原会话/原消息的主人原图，保持无图像输入能力模型 fail-closed）。
2. [specs/gateway/tool-approval.md](specs/gateway/tool-approval.md)
   - `MODIFIED`: `Requirement: Codex Auto 按风险与授权进行独立、有界的审查` — 补充 CJK 感知估算、外层会话预算上限、实测用量校准与溢出 rebuild 收缩预算，以及非人类系统唤醒不误判为受保护历史。
   - `MODIFIED`: `Requirement: Codex 审核保留原始指令及完整性边界` — 明确 PA 场景下保留层的 3 天窗口、仅 `participant`（排除 `observer`）、单会话 3k 段内裁剪 / 总 8k、同会话多条前文连贯片段、首次完整独立呈现、Delta 消息级增量补送与窗内截断才触发 `<instructions_incomplete>`。
3. [specs/gateway/routing-delivery.md](specs/gateway/routing-delivery.md)
   - `MODIFIED`: `Requirement: 当前会话的 Agent 图片与文件回复具有统一交付语义` — 完整保留其余 10 条 canonical Scenarios，并将 `PA 显式发送图片` 场景中的待审核图片上限从 20 MiB 更新为最多 9 张 / 合计 36 MiB（普通显式附件槽位上限仍为 5 个）。

## 风险与回退

- **风险 1：按需 `read_image` 在非主人截图/夹带隐私或跨会话旧私照场景下漏调读图**
  - **缓解**：提示词以强硬规则要求仅当 `matched_sources`（`is_owner=true`）匹配本次授权所指具体原会话/原消息时才可免读，且强制 `read_image(file_path=review_image_path)` 禁止传 `local_path`；在 `evals/pa_disclosure_review/` 中使用真实渲染 PNG（`C13`、`C14`、`C30`、`C31`）实测验证通过率与 `read_image` 调用次数。
- **风险 2：两分区裁剪可能误删某些跨步关键工具输出（如 `download_attachment` 哈希或 `read` 出的敏感文件正文）**
  - **缓解**：`download_attachment` 在源头保留完整溯源 JSON 字段不截断；B1 默认保留最近 8k 工具结果（按 1k/条约 8–15 条近期工具），足以覆盖当轮文件读写与溯源；审核器仍可按需调用 `read`/`read_image`。
- **风险 3：移除 `currentTranscript` 互扣去重后，首次审核中 `<original_instructions>` 与 `<conversation_transcript>` 存在少量重叠**
  - **缓解**：`<original_instructions>` 受 3 天 + 单会话 3k 段内裁剪 + 总 8k 硬顶保护，最大仅增 ~8k tokens，远低于 128k 外层上限，且 Delta 轮次按消息键去重不会重复发送；换取清晰独立的授权阅读体验是明确收益。
- **回退方案**：所有改动集中在 `apps/im-server`（2 文件）与 `packages/dsh-integration`（7 文件），无数据库 schema 变更或不可逆迁移，可通过标准 `git revert` 一键回退。

## 一次性部署迁移

无（不涉及数据库表结构、配置格式或历史数据迁移）。

## Runbook for Reviewer

1. **检查架构红线**：确认 `packages/dsh-integration` 未引入 DSH 私有导入，IM / PA 未 import DSH，运行 `pytest tests/contract/test_runtime_dependency_contract.py -q`。
2. **核验关键单测**：
   - IM 服务端：`pnpm --filter @nano/im-server test -- personal-images personal-disclosure pa-disclosure-and-unreadable-attachments`
   - DSH 集成：`pnpm --filter @nano/dsh-integration test -- personal-security codex-approval codex-approval-lifecycle retained-instructions approval-sources`
3. **核验全量回归与真实模型评测**：
   - `pnpm build && pnpm typecheck && pnpm test`
   - `pytest -m "not e2e" -q`
   - 在本机代理在线时执行 `pnpm exec tsx evals/pa_disclosure_review/run.ts`，核验原有 29 例无回归且新增 `C30`–`C35` 全部通过，同时核查平均 input tokens 与 `readImageCalls`（`C30` 0 次、`C13`/`C14`/`C31` ≥1 次且使用 `review_image_path`）。
4. **文档校验**：执行 `./scripts/docs-check` 确认本单元与更新后的 specs 无告警。

## Milestones

### M1-pa-disclosure-review-and-images: PA 外发审核上下文治理、按需读图、三态裁决与 9 图上限实现及验证

- **目标**：一次性交付 IM 9 图 / 36 MiB 放宽与图片溯源、按需 `read_image` 跨平台临时落盘清理、审核上下文去噪与两层预算、`<original_instructions>` 连贯片段重构、模型 3 态裁决契约及全套单测与真实模型评测验证。
- **Exit Criteria**：
  - `[worker]` `apps/im-server`（`decodePersonalImages` 与 `personal-actions.ts`）支持单条非纯私有 PA 消息最多 9 张 / 36 MiB 静态图（单张 ≤ 10 MiB），并在冻结光栅图片快照中附带 `content_review: "on_demand_image"`、`matched_sources` 与 `local_path`；超限仍返回 `422 attachment_image_limit`。
  - `[worker]` `packages/dsh-integration` 完成冻结图片验签、跨平台受控临时落盘（POSIX `0o700`/`0o400`，Windows 不置只读位）及异常不覆盖裁决的 `finally` 清理，披露审核不再内联 `ImageBlock` 但保留模型图像能力 fail-closed 校验；提示词明确区分“匹配本次授权原会话/原消息的主人原图免读”与“其余情况强制 `read_image(file_path=review_image_path)`、禁止传 `local_path`”。
  - `[worker]` 完成源头去噪（含 `humanTaskControl` 显式 `continue` 与 `direct-parent` 归入 Partition A）、`historical()` 修复、CJK 与 `ImageBlock` 感知估算、两分区全局单调原序号混排与 `<omitted>` 标记、外层 128k 封顶与无双扣 `TokenUsage` 实测用量校准、`agent/request` 钩子同步升级、正常 Delta 原地换新（`1.0x` 不耗 `run.rebuilds`）与真实溢出 `0.5x` 折半重建。
  - `[worker]` 完成 PA 模式 `<original_instructions>` 事件锚定 3 天窗口、仅 `participant`（排除 `observer`）、单会话 3k 段内裁剪 / 总 8k、跨分页 3–5 条前文合并连贯片段、首次完整独立呈现、Delta 消息 ID 级差集补送与准确 `<instructions_incomplete>` 边界；非 PA 模式保持原行为。
  - `[worker]` PA 披露审核模型输出严格收口为 `allow | deny | needs_owner`（清除提示词三处 `unavailable`），拒绝模型自吐 `unavailable` 并触发格式重试，历史报错不毒化当前审核。
  - `[worker]` 完成 Layer 0 脱敏多天中文脏上下文压力单测（`dirty-pa-session.ts` + `disclosure-dirty-context.test.ts` 8 条硬断言），全量单测、类型检查、契约测试通过。
  - `[worker]` 完成 Layer 1 `evals/pa_disclosure_review/` 保真升级（真实 `read_image(file_path)` 路径强校验、`258,400` 溢出守卫、硬指标断言、修订 `C13`/`C14`/`C17`/`C24` 并新增 `C30`–`C38` 合计 38 例），在真实审核模型上验证通过并落盘首份 `evals/pa_disclosure_review/runs/*.md` 基线报告（若本机代理不可用则明确说明阻塞原因）。
  - `[reviewer]` 独立完成 `change-code-review` 与 `agent-context-review`（含核查首次全量、第二轮 Delta、`read_image` 调用入参、溢出折半与历史报错出站证据），确认无架构红线越界、无权限回归、无未解决阻断项，且 delta-spec 与实现完全一致。
