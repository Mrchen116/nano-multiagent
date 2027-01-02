# feat-1265-external-channel-files: Review

## 范围与版本

- 本次问题与需求/设计位置：`docs/changes/archive/feat-1265-external-channel-files/spec.md`、`docs/changes/archive/feat-1265-external-channel-files/design.md`、`docs/changes/archive/feat-1265-external-channel-files/design-review.md`、`docs/changes/archive/feat-1265-external-channel-files/specs/gateway/{external-channels,routing-delivery,personal-agent}.md`
- 实际 `executed_base` / `validated_at`：`cea46e45e092780cc7040d65062be6cc317fa48a` / `d7714e82a62aef52bb2c045d37abb062e35719a5`（Round 1 `pre_fix_head=2c8d3d02653c5b20c72d8bd08ecb2b92437ebd23`，Round 2 修复与复验冻结提交 `d7714e82a62aef52bb2c045d37abb062e35719a5`）
- 最终 `effective_base` / `effective_through` 与保留依据：`5c9826a5b08018ed3bb7a20da59153163fbdca79` / `HEAD`（`change-merge` 合入前同步最新 `origin/develop` 含 `bugfix-1263`、`d7e56dae4` CI 基线修复与 `feat-1264` 编号登记机制，零文件/业务交集；并按 `feat-1264` 新规补齐 `docs/changes/ids/1265.md` 唯一登记文件；远端 CI 收尾拆分 `apps/node/src/node-shutdown.ts`、同步生成 `NativeHTTPValidation.js` 并登记 `im.v1.file.create`，不改变任何已审外部通道、PA 或 Context 行为语义）
- 整体结论：Approved

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 全量实现 diff、协议边界、错误语义与回归测试 | `change-code-review`（独立审查者 G1，Round 1 full `2c8d3d026` -> Round 2 closure/patch `d7714e82a`） | pass | 核查全部 7 个 workspace 包改动与回归测试；`tsc --noEmit`、合同 pytest（25 passed）、新增 6 个测试文件与 15+ 回归测试全绿；Round 1 `G1-F1..F5` 全部独立验证 `closed` |
| 外部通道文件收发全栈产品旅程（飞书双向文件/群图/诊断、微信出站文件与影子同步、PA 边界） | `product-journey-review`（独立审查者 G1，Round 2 实栈核验 `d7714e82a`） | pass | 独立实测隔离 `--profile daily` IM（`127.0.0.1:59896`）+ 真实 Gateway Node + 本地 `scripts/e2e-wechat-twin.mjs`（`127.0.0.1:59833`）：`daily-zen` 经真实 `codexOAuth:gpt-6.2-sol` 完成自然语言入站 `quarterly-metrics.csv` -> `download_attachment` -> 出站 `total.csv`（`media_type=3`、`rawfilemd5` 校验通过、`file_item` 送达）、IM 影子会话 `c_xmhzuc` HTTP 下载逐字节一致（`total\n300\n`）且 `external.sqlite3` 入站 BLOB 释放与出站暂存清理已核实；飞书 loopback HTTP 双向文件/诊断（`feishu-files.test.ts`）与 PA 外发/拦截（`pa-external-channel-files.test.ts`）实跑通过。客观边界：按主人授权红线未向真实外部飞书/微信联系人发测试文件 |
| 最终 delta-spec 与 canonical specs 及实现一致 | `change-code-review` / `corrected-delta`（独立审查者 G1，Round 2 `d7714e82a`） | aligned | 3 份 delta-spec 与 `docs/specs/gateway/{external-channels,routing-delivery,personal-agent}.md` 逐字对齐，`./scripts/docs-check` 通过，Round 1 两项实现偏差（`G1-F1`、`G1-F2`）已修复闭合 |
| Agent 模型可见工具 Schema、PA Prompt、Skill 文档与真实模型自主调用 | `agent-context-review`（独立审查者 G2，Round 1 full `2c8d3d026` -> Round 2 closure/live `d7714e82a`） | pass | 独立解压核查两份真实 `codexOAuth:gpt-6.2-sol` DSH v4 轨迹：`daily-zen`（`7f60d6ce-0a54-4b89-89ef-d5eedc38d70b`）在无工具名提示的微信自然语言请求下自主调用 `download_attachment(a_a8b563)` 与 `send_message(target="f_978a94", local_files=[...])`，公共卡片仅展示 `file_count: 1` 无 `local_path` 泄漏；PA（`b91a1945-4865-482f-a105-46b40a0fc47c`）收到 PA 专属 `send_message` Schema 与更新后 `personal-security.ts` 并准确回答非主人飞书私聊 PDF 与飞书群禁发边界；DSH 与 External CLI (`host-gateway.ts`) Schema 与 `nanoassistant-docs` 对齐，`G2-CTX-01..03` 全部 `closed`；`fork-prefix-provider.test.ts` 与 `perf-1026-tool-schema-budget.test.ts` 通过 |

### 多端对齐保留声明

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| settings/Web | retained | src/IM/frontend/src/features/settings/agents/agent-edit.test.tsx | 本次仅更新 `packages/dsh-integration/src/personal-security.ts` 的 PA 系统提示词及后端飞书 `im:resource` 诊断载荷（严格复用既有 Web `required` 嵌套契约），未修改 Web 设置页面或前端代码。 |
| settings/iOS | retained | src/IM/ios/Tests/AgentContractsTests.swift | 本次未修改 iOS 端代码；飞书 `im:resource` 诊断检查项严格对齐既有 iOS `AgentChannelDiagnosticCheck` 非可选 `required` 字段契约。 |

## Findings 与关闭

所有 Round 1 发现项均已由作者在 `d7714e82a62aef52bb2c045d37abb062e35719a5` 修复并经独立审查者 Round 2 核验关闭，当前无存活 findings：

- **`G1-F1`（CRITICAL / CONFIRMED -> closed）**：`packages/personal-assistant/src/personal-assistant.ts:724-771`。原 PA 外部私聊前置校验与附件暂存位于发后 `unknown` 捕获块内，0 字节/超限或 `pa.action.status` 失败会被误记为 `unknown`。修复：将发前校验/预检/暂存移出 post-dispatch `try/catch`，发前失败直接记 `rejected` 并返回真实错误；新增 0 字节回归测试（`pa-external-channel-files.test.ts`），G1 Round 2 确认 `closed`。
- **`G1-F2`（CRITICAL / CONFIRMED -> closed）**：`packages/personal-assistant/src/external.ts:729,1081,1192,1206,1325`。原 PA 首次收到飞书超限/无权限入站文件时，系统失败提示误走 `personalDelivery` 导致因缺 `shadowId` 或披露审核被丢弃。修复：`reportInboundFileFailure` 显式传 `{ bypassPersonalReview: true }` 直发飞书并入队影子镜像；新增回归测试（`external-channel-files-diagnostics.test.ts`），G1 Round 2 确认 `closed`。
- **`G1-F3`（WARNING / CONFIRMED -> closed）**：`packages/personal-assistant/src/external.ts:1257-1320`。原非主人 PA 外部发送在 Phase 1 确定性 `not-sent` 时未清理 `external:out:*:verified:*` 暂存 BLOB。修复：在 `publishAdmitted` 追踪 `verifiedStagingUrls` 并在拉取失败或 Phase 1 `not-sent` 时立即删除；新增回归测试（`pa-external-channel-files.test.ts`），G1 Round 2 确认 `closed`。
- **`G1-F4`（WARNING / CONFIRMED -> closed）**：`packages/personal-assistant/src/personal-assistant.ts:984-1000`、`packages/personal-assistant/src/external.ts:52-60,1274-1282`。原 `conversation.query` 瞬时缺失 `owner_recipient` 而服务端判为 `owner_private` 时会丢弃已传至 `owner_dm` 的 `/im/v1/` 附件。修复：透传 `ownerPrivateFallback: true` 由 `publishAdmitted` 拉取并发送，非主人路径保持强制 `sha256` 核验；新增回归测试，G1 Round 2 确认 `closed`。
- **`G1-F5`（WARNING / CONFIRMED -> closed）**：`packages/personal-assistant/src/global-agent.ts:2236`。原 `GlobalAgent.send()` 仅在 `hasLocalMedia` 时处理 Phase 1 `not-sent`，纯文本缺 `context_token` 等失败仍落 `unknown`。修复：去掉 `hasLocalMedia &&` 限制，所有 Phase 1 `not-sent` 统一结算 `rejected` 并返回 `status: 'not_sent'`；新增回归测试，G1 Round 2 确认 `closed`。
- **`G1-F6`（WARNING / CONFIRMED -> closed）**：Round 1 活栈仅覆及原生 Web IM。修复：在隔离 `--profile daily` 活栈接入本地 `e2e-wechat-twin.mjs` 完成真实模型微信双向文件与影子镜像端到端实测，G1 Round 2 独立检查活栈状态与数据库确认 `closed`。
- **`G2-CTX-01`（WARNING / CONFIRMED -> closed）**：`packages/dsh-integration/src/{message-arguments,global-mode,personal-security}.ts`、`packages/cli-runtime/src/mcp/host-gateway.ts`。修复：拆分 PA 与非 PA 的 `send_message` / `local_images` / `local_files` 描述与 PA 系统提示词，准确声明 PA 仅支持外部 1:1 私聊、非主人飞书私聊仅允许可审阅 UTF-8 文本（≤256 KiB）与静态光栅图、不支持飞书群；非 PA Global Schema 保持字节不变。G2 Round 2 通过实时 PA 轨迹 `b91a1945` 确认 `closed`。
- **`G2-CTX-02`（WARNING / CONFIRMED -> closed）**：`packages/personal-assistant/src/{personal-assistant,global-agent}.ts`。修复：替换过时的 `'Local attachments require a writable Crewden IM conversation'` 报错文案，按 PA 与 Global 真实外部通道边界返回准确说明。G2 Round 2 确认 `closed`。
- **`G2-CTX-03`（RECOMMENDATION / CONFIRMED -> closed）**：`packages/personal-assistant/src/personal-assistant.ts:801-806`。修复：将外部 PA `attachment_content_review_unavailable` 映射为包含允许类型与替代方案的可行动提示。G2 Round 2 确认 `closed`。

## 流程收口

- 重要目标和关键设计覆盖：飞书私聊与团队公开群聊双向通用文件及群图、飞书 `im:resource` 运行期诊断与重连保持、微信绑定本人私聊出站文件与影子同步、PA 主人单聊直通/非主人飞书私聊可审阅外发与二进制 fail-closed/群聊禁发、`internal_shadow_only` 与协作范围门禁、DSH/External CLI 工具说明与 `nanoassistant-docs` 均已实现并验证。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：aligned（`docs/specs/gateway/{external-channels,routing-delivery,personal-agent}.md` 与 change unit delta-specs 完全对齐）
- 版本变化后保留 / 补验的判断与依据：Round 2 对 `2c8d3d026..d7714e82a` 全部修复补跑单测、合同测试、docs-check 与 live WeChat twin + PA 实栈验证；`settings/Web` 与 `settings/iOS` 未改前端代码，保留既有平台基线。
- 关键旅程录屏（适用时）：不适用（本变更不新增或修改前端 UI 页面；核心验证为后端协议、真实模型轨迹与 WeChat Twin/IM API 端到端数据链路）。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：已通过 `scripts/e2e-down.sh` 停止并删除 `/tmp/nano-e2e-feat-1265` 与 `/tmp/nano-e2e-feat-1265-v2` 隔离栈，并终止本地 `e2e-wechat-twin.mjs` 进程（`RECYCLED_OK`）；按 `AGENTS.md` 规则保留开发 worktree `.worktrees/feat-1265-external-channel-files` 待 PR 合入后由合并或接手 Agent 清理。
- 交付范围与剩余事项：归档 `docs/changes/archive/feat-1265-external-channel-files/`，推送分支 `unit/feat-1265-external-channel-files` 并提交面向 `develop` 的 PR；不触碰真实外部联系人或生产配置，不代为合入 PR。
