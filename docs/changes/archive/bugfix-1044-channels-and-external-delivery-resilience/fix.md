# bugfix-1044-channels-and-external-delivery-resilience: 外部渠道提及控制命令、影子同步隔离、飞书内联图文与通道凭据稳健性修复

## Relations

- Related: `feat-892`, `feat-986`, `feat-1004`

## 原始报告

跨平台稳定性与体验审计（`PA-5`, `PA-6`, `PA-7`, `PA-13a`, `CHAN-1`, `CHAN-2`, `CHAN-3`）：

1. **PA-5**：飞书群聊发送 `@Bot /stop`、`@Bot /new`、`@Bot /compact <关注点>` 以及内置 IM 发送 `/stop @agent`（尾随自提及）无法匹配控制命令，被作为普通对话提交给模型。
2. **PA-6**：`ExternalChannels.flush()` 中遍历 `pendingMirrors()` 调用 `mirrorInput(row)` 缺少逐行异常捕获与确定性 4xx 收口，单条影子消息镜像失败会队头阻塞整机所有 Agent 与外部渠道的入站/出站影子同步。
3. **PA-7**：飞书回复含内联 Markdown `![alt](data:image/...)` 时被无条件剥离拆成先文字后独立图片消息，丢失图文穿插顺序；飞书工具审批卡片完成后显示原始枚举值（`allow_once` / `deny`）而非中文状态。
4. **PA-13a**：`ExternalStore.image()` 在仅需元数据或已上传校验的路径（`admitInput`、`stageOutboundImage`、`flush`、`mirrorAdmitted`）同步读取完整二进制 BLOB，且出站暂存 `external:out:%` 在外部平台投递与内部 IM 影子镜像双端完成后未及时删除。
5. **CHAN-1**：`WeChatLoginCoordinator.snapshot()` 在首次读取 `confirmed` 状态时破坏性清空 `session.binding` 并删除会话，导致并发 `verify_code` 与前端 `status` 轮询或瞬时重试竞争丢失绑定信息、误报 `setup_not_found`。
6. **CHAN-2**：`FeishuConnection.image()` 流式读取图片缺少字节上限与超时中止；`parseFeishuMessage()` 遇到空对象或非标准 `post` 结构抛 `TypeError`；`renderFeishuImages()` 使用字符串替换触发 `$&` / `$'` 替换符污染正文。
7. **CHAN-3**：`ChannelKey.load()` 首次启动并发调用存在密钥覆盖竞态，Windows 重命名失败时遗留未加密 `.tmp` 私钥文件，且对 `win32` 无条件调用 POSIX `chmod(0o600)`。

## 现象 / 复现

1. **提及控制命令失效（`PA-5`）**：
   - 飞书群聊中用户发送真实提及 `@MyBot /stop`、`@MyBot /new` 或 `@MyBot /compact 保留进展` 时，`parseFeishuMessage()` 将 `@_user_1` 替换为纯文本 `@MyBot`，而 `controlText()` 仅剥离前置 Nano IM XML `<mention .../>`，导致控制命令全部落空进入模型推理；
   - 内置 IM 群聊发送 `/stop <mention type="user" target_id="<agentUserId>"/>` 时，`controlText()` 未识别 `/stop` 的尾随自提及。
2. **单条影子镜像失败冻结全节点同步（`PA-6`）**：
   - 当某条入站外部消息因目标影子会话失效（403/404）或附件被拒（413/415/422）导致 `mirrorInput(row)` 抛错时，`ExternalChannels.flush()` 在 `for (const row of this.state.pendingMirrors())` 直接中断退出，后续所有会话的 `pendingMirrors`、`pendingImReceipts` 与 `pendingFrames` 永久停滞。
3. **飞书内联图文顺序丢失与审批文案泄漏枚举（`PA-7`）**：
   - `ExternalChannels.finish()` 对微信与飞书统一剥离 `![alt](data:image/...)` 为独立 `outboundImages`，使飞书原本支持单条 `post` 内联排版的图文被拆成“纯文字 post + 多条末尾独立图片”；
   - 飞书审批卡片回调与 `resolveApproval()` 调用 `approvalStatus(decision)` 直接拼接 `审批已结束：allow_once` / `审批已结束：deny`。
4. **重复大体积 BLOB 同步拷贝与出站暂存残留（`PA-13a`）**：
   - `admitInput()` 更新 `attachment.content_type`、`stageOutboundImage()` 幂等判重，以及 `flush()` / `mirrorAdmitted()` 在 `uploaded !== null` 时仍调用 `state.image()` 读取最高 25 MiB 的 SQLite BLOB；
   - `external:out:%` 暂存图片在平台发送与 IM 影子镜像均收敛后仍永久驻留 `external.sqlite3` 的 `images` 表。
5. **微信扫码确认状态破坏性单次读取竞态（`CHAN-1`）**：
   - 用户在手机确认登录并提交 `verify_code` 期间，前端定时 `status` 轮询若先一步触发 `snapshot(session)`，会立即清除 `session.binding` 并删除会话；紧随其后的 `verify_code` 返回无 `binding` 的 `confirmed`，或重试 `status` 报错 `setup_not_found`。
6. **飞书入站媒体无界读取、空 `post` 崩溃与 `$` 替换污染（`CHAN-2`）**：
   - `FeishuConnection.image()` 对 `result.getReadableStream()` 无大小上限和超时保护；
   - `parseFeishuMessage()` 对 `message.content = "{}"` 的 `post` 消息直接访问 `post.title` 抛 `TypeError`；
   - `renderFeishuImages()` 调用 `pieces[index].replace(match[0], replacement)`，当图片 alt 或远程链接含 `$&` / `$'` / `` $` `` 时篡改消息文本。
7. **通道密钥首次并发生成与 `.tmp` 残留（`CHAN-3`）**：
   - 并发 `ChannelKey.load(path)` 均命中 `ENOENT` 时各自生成不同 X25519 密钥对并互相覆盖；`rename(temporary, path)` 抛错时未删除明文 `.tmp` 私钥文件；Windows 下执行无意义的 `chmod(path, 0o600)`。

## 根因

1. **提及命令解析与可见正文分离不足（`PA-5`）**：
   - 原始设计意图（[`docs/specs/gateway/external-channels.md`](../../../specs/gateway/external-channels.md) 与 [`docs/specs/gateway/routing-delivery.md`](../../../specs/gateway/routing-delivery.md)）：`@Bot` 既是用户可见正文（不得从 IM 影子展示或模型输入中删去），也是群聊触发与控制命令寻址信号；`/stop` 同时支持 `@agent /stop` 与 `/stop @agent`。
   - 原实现仅在 `attention.ts:controlText()` 中处理了前置 Nano IM XML `<mention/>`，未在飞书解析阶段记录已验证指向当前 Bot 的 `@<name>` 提及标记，也未处理 `/stop` 尾随自提及。
   - **必须保住的不变量**：`input.message.content` 原文必须完整保留 `@Bot`，仅在 `controlText(input)` 命令提取时基于真实平台提及元数据剥离当前目标 Agent 的自提及；未真实 `@Bot` 的纯文本伪造 `@Bot /new` 或指向其他成员的提及绝不能误触发控制命令。
2. **`flush()` 缺少逐行故障隔离与终态区分（`PA-6`）**：
   - 原始设计意图：外部平台执行与内部 IM 影子投影解耦，旧消息或单会话投影异常不得阻塞其他会话或后续输出。
   - `pendingImReceipts` 与 `pendingFrames` 均有逐条 `try/catch`，唯独 `pendingMirrors` 循环裸调 `await this.mirrorInput(row)`，且未区分瞬时网络/5xx 错误与确定性客户端 4xx 拒绝。
   - **必须保住的不变量**：瞬时网络错误、401/429/5xx 必须保留待镜像状态供后续恢复重试；确定性 4xx（403/404/413/415/422）单独标记 `mirror_failed` 退出轮询队列，且**绝不写入伪造的 `inbound.mirror` 消息 ID**（避免污染 `pa.source.admit`、`task.execution.pause`、`task_graph.command` 与 `pendingImReceipts`）。
3. **跨渠道图文提取未区分平台富文本能力（`PA-7`）**：
   - 个人微信通道不支持 Markdown 内联图片，需要剥离 `data:image/` 为独立图片附件；而飞书 `post`（及运行信息卡片）原生通过 `renderFeishuImages()` 上传图片并在单条富文本原位置渲染 `![alt](img_key)`。`finish()` 未区分平台直接用剥离后的 payload 发往飞书，破坏了飞书原有内联图文语义。
   - **必须保住的不变量**：微信继续剥离内联 `data:image/` 作为独立加密图片发送；飞书向外部平台发送时保留正文中的内联 `![alt](data:image/...)` 交由 `renderFeishuImages()` 原位上传渲染（仅显式 `local_images` 走独立图片），同时内部 IM 影子帧仍使用已暂存上传的图片附件投影（避免将 Base64 原文写入内部 IM 消息体）。
4. **存储层缺少无 BLOB 元数据查询与出站暂存回收（`PA-13a`）**：
   - `ExternalStore` 仅提供 `SELECT data, ...` 的 `image()` 接口，且缺少出站暂存 `external:out:%` 在双端结算后的回收钩子。
   - **必须保住的不变量**：离线期间或任一端尚未完成前，`external:out:%` 必须保留以支持重连补传；仅当外部平台无需发送或已进入终态（`confirmed` / `unknown`）且 IM 影子帧已确认（`mirrored = 1`）后才删除 `external:out:%`，入站 `external:<agent>:%` 附件保持不变以保障离线 `download_attachment` 可用。
5. **扫码会话采用读即销毁而非宽限期淘汰（`CHAN-1`）**：
   - `WeChatLoginCoordinator` 为避免长期驻留 `bot_token`，在首次 `snapshot()` 读取 `confirmed` 时立即销毁会话，忽略了 `verify_code` 与定时 `status` 并发读取及网络抖动重试的真实时序。
   - **必须保住的不变量**：`confirmed` 状态及 `binding` 在短宽限窗口（默认 60 秒）内保持幂等可读；宽限期届满、同 Agent 重新发起 `start`、`cancel` 或节点 `stop()` 时立即擦除内存 `binding` 并回收会话，且宽限期内的已完成会话不占用 `busy` 状态。
6. **飞书适配器边界防御遗漏（`CHAN-2`）**：
   - `FeishuConnection.image()` 直接 `for await` 拼接全部流分片；`parseFeishuMessage()` 假设 `JSON.parse` 与 `Object.values(body)[0]` 必为有效 `post` 对象；`renderFeishuImages()` 未使用函数式 replacer。
7. **密钥加载缺少同路径单飞与异常清理（`CHAN-3`）**：
   - `ChannelKey.load()` 未按规范化路径合并并发加载 Promise，也未在写盘/重命名失败时清理临时 `.tmp` 私钥文件。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| `core-review` | 1. 飞书群 `@Bot /stop`、`/stop @Bot`、`@Bot /new`、`@Bot /compact` 与 IM `/stop @agent` 是否准确识别且保留原消息 `@Bot` 正文，未提及或其他成员提及不误触发；<br>2. `ExternalChannels.flush()` 单条镜像失败是否与确定性 4xx 正确隔离且不污染 `inbound.mirror`；<br>3. 飞书内联 `data:image/` 是否保持单条富文本图文顺序且同步 IM 影子附件，审批卡状态是否本地化；<br>4. `imageMeta()` 是否消除无谓 BLOB 读取且仅在双端收敛后清理 `external:out:%`（不影响离线补传与入站附件）；<br>5. 微信扫码确认宽限期幂等读取与到期擦除、飞书图片流式大小/超时限制及空 `post`/`$` 防护、`ChannelKey.load()` 并发去重与 `.tmp` 清理是否正确完备。 | `change-code-review` | `@nano/channels` 与 `@nano/personal-assistant` 单元测试、类型检查及 CI 归档/多端门禁脚本 |

**关键旅程录屏**: 不录：本次变更均为 Node 后端渠道适配器与 `ExternalChannels` / `ExternalStore` 存储及协议边界修复，不涉及 Web / Desktop / iOS 界面布局或交互变更，由确定性单元测试与协议模拟覆盖修前失败与修后行为。

## 修复

1. **提及控制命令识别与正文保真（`PA-5`）**：
   - `packages/channels/src/feishu.ts`：`parseFeishuMessage()` 从平台已验证指向当前 `botId` 的 `mentions` 及 `post` `at` 节点收集真实提及标记 `botMentions`（支持含空格的多词 Bot 名）；
   - `packages/personal-assistant/src/external-store.ts` 与 `packages/personal-assistant/src/external.ts`：持久化 `botMentions` 并注入 `RelayInput.metadata.bot_mentions` / `sole_bot_mention`（同时保持 `input.message.content` 原文不变），入站 `/stop` / `/new` 基于 `controlText(input)` 关闭当前会话未决审批；
   - `packages/personal-assistant/src/attention.ts`：`controlText()` 补齐内置 IM `/stop <mention .../>` 尾随自提及识别，以及飞书真实 `@Bot /stop`、`/stop @Bot`、`@Bot /new`、`@Bot /compact <关注点>` 命令提取，严格校验空白边界防止前缀碰撞或未提及纯文本伪造。
2. **`ExternalChannels.flush()` 逐行故障隔离与确定性 4xx 收口（`PA-6`）**：
   - `packages/personal-assistant/src/external-store.ts`：`inbound` 表新增 `mirror_failed` 列与 `failMirrorInput()`，`pendingMirrors()` 过滤已标记失败行，保持 `inbound.mirror = NULL` 不写入伪造消息 ID；
   - `packages/personal-assistant/src/external.ts`：`flush()` 对每条 `mirrorInput(row)` 增加独立 `try/catch`，对确定性 4xx（400/403/404/410/413/415/422）标记 `mirror_failed` 并上报 `onError`、停止无限重试且不拒绝 `flush()`；对 401/429/5xx 与网络异常（含已提交后回执丢失）不中断后续健康消息的入站/出站同步（避免队头阻塞），并在当轮待处理工作完成后重新抛出首个瞬时异常（使显式等待 `recover()` / `flush()` 的调用方感知瞬时故障，后台 `void this.flush().catch(onError)` 仍单次上报）。
3. **飞书内联图文保序投递与审批卡片中文状态（`PA-7`）**：
   - `packages/personal-assistant/src/external.ts`：`finish()` 对飞书外部投递保留正文中的内联 `![alt](data:image/...)` 交由 `FeishuConnection.send()` -> `renderFeishuImages()` 在单条 `post` / 卡片中原位上传渲染（微信保持剥离为独立图片消息），同时 IM 影子帧继续使用剥离 Base64 后的暂存图片附件，并跳过代码块/行内代码中的图片示例；`approvalStatus()` 将 `allow_once` / `allow` / `allow_session` / `deny` 本地化为 `已允许` / `已拒绝`。
4. **轻量附件元数据查询与出站暂存 BLOB 回收（`PA-13a`）**：
   - `packages/personal-assistant/src/external-store.ts` 与 `packages/personal-assistant/src/external.ts`：新增无 BLOB 的 `imageMeta()` 供入站落盘判重、`content_type` 回填、出站幂等暂存及已上传附件复用；新增 `deleteOutboundStagingImage()` 在外部平台无需发送或已终态（`confirmed` / `unknown`）且 IM 影子 `message_completed` 帧已确认（`mirrored = 1`）后立即删除 `external:out:%` 暂存 BLOB，并与 `refactor-1057`（统一外部媒体暂存转 Nano IM 原生流式读取，`origin/develop@a8b1ead52`）协同在入站消息镜像至 IM 后释放已结算入站暂存 BLOB。
5. **微信扫码确认宽限期幂等读取（`CHAN-1`）**：
   - `packages/channels/src/wechat/login.ts`：`WeChatLoginCoordinator` 在 `confirmed` 后保留默认 60s 宽限窗口使并发 `verify_code` 与 `status` 轮询/重试幂等读取同一 `binding`，不影响 `failed` / `expired` 状态读取与 `busy` 判定，并在宽限期届满、重新 `start`、`cancel` 或 `stop()` 时立即擦除内存 `binding`。
6. **飞书入站图片流式限制、空 `post` 守卫与 `$` 替换防护（`CHAN-2`）**：
   - `packages/channels/src/feishu.ts`：`FeishuConnection.image()` 增加流式字节上限（默认 20 MiB）与超时（默认 30s），触发时立即 `destroy()` 流；`parseFeishuMessage()` 防御非法 JSON 与空/非对象 `post`；`renderFeishuImages()` 支持 `data:image/jpg` 并改用函数式 `() => replacement` 消除 `$&` / `$'` 替换污染。
7. **`ChannelKey.load()` 并发单飞、异常临时文件清理与 Windows `chmod` 守卫（`CHAN-3`）**：
   - `packages/channels/src/channel-credentials.ts`：按 `resolve(path)` 合并并发加载 Promise，写盘或重命名抛错时强制清理明文 `.tmp` 私钥文件，并在 `win32` 下跳过 POSIX `chmod(0o600)`。

## 验证

在独立 worktree（`unit/bugfix-1044-channels-and-external-delivery-resilience`）执行并通过：

- `pnpm --filter @nano/channels build && pnpm --filter @nano/personal-assistant build`：编译通过；
- `pnpm --filter @nano/channels typecheck && pnpm --filter @nano/personal-assistant typecheck`：类型检查零错误；
- `pnpm exec vitest run --maxWorkers=2 packages/channels/tests packages/personal-assistant/tests/session-controls.test.ts packages/personal-assistant/tests/external.test.ts packages/personal-assistant/tests/wechat-channels.test.ts packages/personal-assistant/tests/wechat-context-and-references.test.ts packages/personal-assistant/tests/wechat-delivery-and-approvals.test.ts packages/personal-assistant/tests/wechat-shadow-routing-and-stops.test.ts packages/personal-assistant/tests/single-thread.test.ts packages/personal-assistant/tests/personal-attention.test.ts`：17 个测试文件、114 项用例全部通过；
- `NANO_TEST_BASE_REF=origin/develop pytest -q tests/contract/test_runtime_dependency_contract.py tests/contract/test_test_naming_and_size_contract.py`：18 项契约测试全部通过；
- `./scripts/docs-check` 与 `python3 scripts/check_platform_parity.py --base-ref origin/develop --head-ref unit/bugfix-1044-channels-and-external-delivery-resilience`：全部通过。
