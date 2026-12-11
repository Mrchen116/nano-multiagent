# feat-928-pa-agent-presence: Review

## 范围与版本

- 本次问题与需求/设计位置：`docs/changes/feat-928-pa-agent-presence/spec.md`、`design.md`、`specs/im/personal-agent.md`、`specs/gateway/personal-agent.md`。审查范围是相对 `origin/develop` 的实现 diff：`apps/im-server/src/personal-agent-management.ts`、`apps/im-server/tests/personal-agent-management.test.ts`、`packages/product-contracts/src/im-gateway-results.ts`、`packages/dsh-integration/src/personal-security.ts`、`packages/dsh-integration/tests/agent-management-context.test.ts`、`packages/personal-assistant/assets/personal-skills/nano-agent-management/SKILL.md`、`packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md`。
- 身份：独立实施审查。审查者未编写这份实现。能力：`change-code-review`、`agent-context-review`（实施模式）、`product-journey-review`（实施模式）。
- 实际 `executed_base` / `validated_at`：`d0b9a6eb882025154ed9bfe2bbfad2afa517a361`（与 `origin/develop` 的 merge-base，短号 `d0b9a6eb8`） / `3ca64de5a35d83dca62e5ed3bf9710f532bcd140`（短号 `3ca64de5a`）。分支 `unit/feat-928-pa-agent-presence`，工作目录 `/agent/repos/nano-multiagent`。审查时 `git status` 干净。
- 最终 `effective_base` / `effective_through` 与保留依据：`11b42a713105071f795702e9d1873eb53c7d8c88`（2026-12-11 的 `origin/develop`，与 PR 无冲突合并） / `b2281de2fcd7448bb414bc9cca24cec23909138f`。`3ca64de5a` 之后只有 unit 文档与生成的客户端契约快照（`src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`）两次提交，产品代码不变，代码结论保留。真实模型与 Web 旅程补验直接在 `b2281de2f` 上进行。
- 整体结论：**Approved**

代码审查没有存活缺陷。2026-12-11 在 Air 的 daily 隔离现场补完了真实模型回合与 Web 主人私聊旅程，`agent-context-review` 与 `product-journey-review` 均为 pass。

## 审查结果

| 能力 | 判断 | 证据 |
|---|---|---|
| 代码：`presence` 用 `nodes.status`，缺失当 offline，不用 `settingsConnection` | pass | `managedAgentPresence` 把空串和非字符串收成 `offline`，再调用 `resolveAgentPresenceStatus`（`apps/im-server/src/personal-agent-management.ts` 362–376）。`list` 取 `COALESCE(n.status, 'offline')`，`get` 取 `COALESCE(status, 'offline')`（587–610、630、654–659）。`resolveAgentPresenceStatus` 对非 `online` 返回 `offline`，仅 `online` 且 `health.state === 'degraded'` 返回 `degraded`（`packages/product-contracts/src/agent-health.ts` 199–207）。联系人与发送回执同样用 `COALESCE(n.status,'offline')`（`apps/im-server/src/contacts.ts` 14，`apps/im-server/src/agent-health.ts` 255）。测试：`nodes.status='offline'` 且 socket 仍在时 `presence` 为 `offline`；`nodes.status='online'` 且没有 socket 时 `presence` 为 `online`（`apps/im-server/tests/personal-agent-management.test.ts` 221–248、257–264）。 |
| 代码：离线盖过仍留着的 degraded，且不带 `failure_category` | pass | `presence !== 'degraded'` 时只返回 `{ presence }`（`personal-agent-management.ts` 370）。契约 `superRefine` 拒绝 online/offline 携带类别（`packages/product-contracts/src/im-gateway-results.ts` 173–181）。测试把 `offline-degraded` 写成 `nodes.status='offline'` 且健康行 `degraded`/`auth_failed`，断言 list 与 get 的 `presence` 为 `offline` 且没有 `failure_category`，并断言给该结果补上类别后 `checkGatewayReply` 拒绝。 |
| 代码：degraded 带合法类别，空类别落到 `execution_failed` | pass | 类别在 `AGENT_FAILURE_CATEGORIES` 内才原样返回，否则为 `execution_failed`（`personal-agent-management.ts` 371–374）。空串和 `null` 都走这条回退。测试 `degraded-live` 断言 `rate_limited`；`degraded-blank` 写入 `failure_category=null` 并断言 `execution_failed`。`f.call` 对真实 handler 结果跑 `checkGatewayReply`，所以空类别回退后的回执也被契约接受。审查者另用同一 `checkGatewayReply` 探测：degraded 缺类别、空字符串类别、非法类别均抛 `Invalid IM receipt ... failure_category`；`auth_failed` 与 `execution_failed` 通过。 |
| 代码：契约拒绝 `failed_model`、`detail`、轮次、次数、失败时间，且测试断言这些内容缺席；`default_model` 仍返回 | pass | list 项与 get 的 `node` 用 `z.never().optional()` 声明这五个键（`im-gateway-results.ts` 159–172、183–198、256）。审查者对 list 与 get 的 `node` 逐个注入这五个键，`checkGatewayReply` 全部在对应路径拒绝。实现只展开 `presence` 与可选 `failure_category`，不复制健康行。测试用与 `default_model` 不同的 `presence-leak-model`、`presence-leak-detail sk-secret`、`presence-leak-turn` 写入健康行，断言 list/get 的 JSON 不含这些标记，list JSON 也不含键名 `failed_model`、`last_failure_turn_id`；并断言给 degraded 项加上 `failed_model` 后契约拒绝。`default_model` 仍在 list 对象上（616 行），degraded 项断言仍为 `gpt-5`，get 的 `agent.default_model` 同为 `gpt-5`。次数与失败时间没有单独的 `not.toContain` 行；它们若出现在 list 项或 get 的 `node` 上，`f.call` 里的契约校验会先失败。节点侧 `references.result` 不投影 `agent_management`，原样返回 IM 的 `payload.result`（`packages/personal-assistant/src/tool-references.ts` 36–42、610–611；`packages/personal-assistant/src/personal-assistant.ts` 70–76、457–467）。 |
| 代码：`node_online` / `node.online` 仍表示实时连接 | pass | 两处仍是 `Boolean(settingsConnection(...))`（609、657 行）。`settingsConnection` 要求当前 gateway socket `readyState === 1` 且绑定有效（`apps/im-server/src/agent-settings.ts` 24–29）。测试同时覆盖两种短暂不一致：记录离线但 socket 仍在时 `node_online: true`；记录在线但未挂 socket 时 `node_online: false`。既有离线 get 只删 socket、不改 `nodes.status`，断言 `node.online === false` 且 `presence === 'online'`，与设计中的记录口径一致。 |
| 代码：feat-730 未改 | pass | `git diff --name-only d0b9a6eb8..3ca64de5a` 只有本 unit 的 13 个路径。`git diff --stat d0b9a6eb8..3ca64de5a -- docs/changes/feat-730-message-replies` 为空。`apps/im-server/src` 只改了 `personal-agent-management.ts`。`update` / `get_role` / `update_role` 的结果形状未改。 |
| 模型可见信息与真实模型理解（`agent-context-review`，实施，独立） | pass | 补验（HEAD `b2281de2f`，daily 现场，PA 模型 `codexOAuth:gpt-6.2-sol`）：从 PA 原生 session（`.dsh-runtime/<node>/pa/<owner>/sessions/.../9d33856c-1327-453a-ab91-23989a847d1e/session.v4.jsonl.zstd`，即 Work 轨迹的模型可见历史）解压后亲读。`agent_management` list 的工具结果是本次真实 IM 返回的正文：`daily-product` 为 `node_online:true, presence:"online"`，无类别；`daily-engineering` 为 `presence:"degraded", failure_category:"auth_failed"`；`daily-quality` 为 `node_name:"离线工作室", node_online:false, presence:"offline"`，无类别；各项仍带 `default_model:"codexOAuth:gpt-6.2-sol"`。整段历史中 `failed_model`、`last_failure_turn_id`、`consecutive_failures`、`last_failure_at`、`leak-marker`、`sk-zz9`、`upstream 401` 出现次数均为 0。工具说明正文（“list and get include presence … offline omits failure_category …”）与 `nano-agent-management` Skill 均进入该历史。模型回复按 Skill 转述，见下一行。本机 LLM_PROXY `session/` 本轮没有新写入（codexOAuth 未经代理），因此以原生 session 历史为请求证据。原补验前的静态阅读：工具说明、Skill 与手册的静态正文和设计一致：常驻说明写明三态、离线不带类别、degraded 的六值、不得把 degraded 说成单纯在线、不得补充模型名/原文/轮次，`node_online` 只表示此刻能否读写（`packages/dsh-integration/src/personal-security.ts` 666）。Skill 六句中文与 `desensitizedFailureReason` 一致（`packages/product-contracts/src/agent-health.ts` 174–187；`packages/personal-assistant/assets/personal-skills/nano-agent-management/SKILL.md` 21–37）。手册一句改为三态（`packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md` 60）。这些静态阅读不能当作实施通过。本机没有 `~/.config/nano-multiagent/dev-host.json`，没有 `llm_logs`，没有可亲读的真实 provider 请求或模型回复。`agent-management-context.test.ts` 的出站请求来自夹具 provider；其中 `product.call` 的 list/get 是手写桩，list 项没有 `presence`（83–98 行）。该测试只证明工具说明和 Skill 正文进入夹具请求，按设计不能代替真实模型。 |
| 主人 Web 私聊三态旅程与录屏（`product-journey-review`，实施，独立） | pass | 补验：`./scripts/e2e-up.sh --profile daily --wt .worktrees/feat-928-pa-agent-presence`，主人 `nano` 在 1440×900 Web 的 PA 私聊提问。现场增量仅在本副本：新增 `nodes` 行 `fake-offline-studio`（status `offline`，别名“离线工作室”）并把 `daily-quality` 挂到其下；为 E 写入 degraded `auth_failed`、为 Q 写入 degraded `rate_limited`，失败模型名/原文/轮次用 `leak-marker-*` 标记，与 `default_model` 不同。People 页头像：P 绿、E 琥珀、Q 灰。PA 回复：P“目前在线”；E“目前运行异常。运行电脑仍在线，但最近一轮处理失败：模型凭据失效或无权限”；Q“目前离线，它的运行电脑「离线工作室」不在线”，不带失败类别；混合列表一次同时给出在线 / 运行异常（带类别）/ 离线三种。回复不含标记字符串或模型名。录屏一次重新提问三名助手，结论相同。旁见（不属本 unit，未改动）：设置页 Agents 列表仍把 E 显示为绿点，与 People 页不同，属于 feat-926 呈现面的既有行为。原始阻塞记录：设计要求用 `./scripts/e2e-up.sh --profile daily` 起隔离现场，在 Web 主人私聊分别询问健康在线、记录离线但仍留 degraded、记录在线且 degraded，并做一次混合列表，同时留下 1440×900 录屏。审查时没有 `dev-host.json`、没有模型凭据、没有 `.e2e-daily.json`，也没有本次审查可观察的 Web 私聊。没有启动 `e2e-up.sh`。夹具测试和源码不能代替这条旅程。 |

## Findings 与关闭

无存活 findings。

代码审查未发现缺实现、契约偏离或关键路径错误。原先两行 inconclusive 已在 daily 现场补验为 pass。

最终 delta 校对：`aligned`。两份 delta 与实现一致：`presence` 跟随 `nodes.status`（缺失为离线），离线不附类别，在线且 degraded 只附合法类别，失败记录的模型名、原文、轮次、次数和失败时间不进入结果，常规配置里的默认模型仍返回，实时连接布尔保持原义。`update` 场景对应的结果形状没有被这次 diff 改写。

## 流程收口

- 总评：Approved。
- 重要目标和关键设计覆盖：查看结果的三态合并、脱敏键、实时连接布尔、工具说明与 Skill/手册文案、feat-730 边界，已按上表用源码、夹具和契约探测核对；主人从 Web 私聊得到与界面一致的三态说明，真实 IM 结果经节点进入模型可见历史，已在 daily 现场核实。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对：aligned，见上；两份 delta 已并入 `docs/specs/gateway/personal-agent.md` 与 `docs/specs/im/personal-agent.md`。
- 版本变化后保留 / 补验的判断与依据：`3ca64de5a` → `b2281de2f` 只增加 unit 文档与生成的客户端契约快照，代码结论 retained；Context 与旅程在 `b2281de2f` 上补验。
- 关键旅程录屏：已交付 `01-pa-presence-three-states.mp4`（1:44，1440×900，未加速，版本 `b2281de2f`），本机路径 ~/.cache/nano-evidence/journeys/feat-928-pa-agent-presence/，同目录 README 记录章节与现场增量。
- 测试资源回收结果：daily 栈已 `./scripts/e2e-down.sh` 停止，tmux 会话已结束；运行数据随 worktree 清理。
- 交付范围与剩余事项：无。

## 亲自看过的测试输出与文件

亲自重跑：

```text
pnpm exec vitest run apps/im-server/tests/personal-agent-management.test.ts packages/dsh-integration/tests/agent-management-context.test.ts
```

结果（2026-12-11，vitest 4.1.11，工作目录 `/agent/repos/nano-multiagent`，HEAD `3ca64de5a`）：

```text
Test Files  2 passed (2)
     Tests  7 passed (7)
  Duration  13.04s
```

亲自用 `@nano/product-contracts/im-chat-http` 的 `checkGatewayReply` 探测 `pa.agent.management` 的 list 与 get：合法 online / offline / degraded 通过；离线或在线带类别、degraded 缺类别、空类别、非法类别被拒绝；`failed_model`、`detail`、`last_failure_turn_id`、`consecutive_failures`、`last_failure_at` 在 list 项和 get 的 `node` 上均被拒绝。

补验（2026-12-11，Air，HEAD `b2281de2f`）：`pnpm exec vitest run apps/im-server/tests/personal-agent-management.test.ts packages/dsh-integration/tests/agent-management-context.test.ts packages/product-contracts` 21 个文件、84 个测试通过；`git diff --check origin/develop...HEAD` 通过。

亲自读过：上述实现与测试 diff、`resolveAgentPresenceStatus`、`settingsConnection`、`readAgentHealth`、contacts / 发送回执的 `nodes.status` 查询、`checkGatewayReply` 与 channels 对原始 frame 的放行、`manageAgent` 到 `payload.result` 的返回、`ToolReferences.result` 对 `agent_management` 的原样返回、两份 delta、Skill、工具说明和手册相关段落。现场核对：`~/.config/nano-multiagent/dev-host.json` 不存在，仓库根没有 `.e2e-daily.json`。
