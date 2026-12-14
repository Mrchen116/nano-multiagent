# 设计审查

## Round 1

- reviewer: Codex /root/design，target: 063181261baa2d36568a7ccd9cc809b7d81cefc6
- review_mode: full，mode_reason: 首轮独立审查
- started_at: 2026-12-14T15:48:26+09:00
- completed_at: 2026-12-14T15:49:23+09:00，duration: 57 s
- Verdict: Issues Found，1 CRITICAL / 2 WARNING

### Coverage

- 对照现场原文第 2、5 项和 incident。drivers.ts:860,878 共用 runAcpV1Worker，acp-driver.ts:558–590 仅 load 合并请求 ID。统一缺省响应、保留显式冲突和仅方法缺失回退，可保留新建与上下文边界。没有改变工具、提示或模型输入选择，无需 Agent Context 专项或界面原型。
- apps/node/src/main.ts:420,459,1414,2061 的共享 Inbox 与 WorkSync 说明单行会影响其他 Agent。global-agent.ts:280–330 普通注册和运行时切换语义不同。store.ts:72 的主键可补 JSON，inbox.ts:1462–1480 的唯一 event_id 与连续 seq 需共同保留，work-sync.ts:126–152 还要校验中心水位。复用 codec 和独立离线修复比在线跳过更符合 im/agent-work.md:251–260 的无遗漏要求。
- work-records.ts:185–210 仅允许明确切换或 PA 恢复。保留 409，限定原主证据、快照无后续写入和冲突停机，符合保护历史要求。deployment-prompt 已覆盖备份、停启、限定修改、重试与五分钟只读核对，验收需包括 409 后快照可还原与有新增工作拒绝还原。未执行现场操作。
- M1 单组无并行冲突，范围与故障链相符。审查证据与契约缺口如下。无历史问题。

### Issues

- R1-C1 CRITICAL — design「本次审查安排」「Runbook for Reviewer」与 M1。仅驱动、SQLite 和同步测试不能证明真实聊天休眠后续聊仍记得前轮，也无法证明另一 Agent 的工作可见且状态恢复。按 product-journey-review 规划隔离的真实 IM 聊天 → ACP 休眠 → 追问前轮信息，以及注入已知坏行 → 离线修复 → 重启 → 两个 Agent Work 历史和状态核对。保留真实模型与入口证据，指定独立验收者可访问的环境或原件。受控测试补充精确 ID、3205→3228、重放与冲突分支。无须扩大为 Windows 安装包改造。
- R1-W1 WARNING — design「契约层增量」声明更新 gateway/global-agent，提交中缺少 specs/gateway/global-agent.md。incident 的 Scenario 不会归入 canonical。按 docs/specs/CONTRIBUTING.md 补目标 delta，或明确已有条款足以覆盖的 no spec delta 依据。限定恢复保障于仍可恢复的原会话，保留 global-agent.md:674 明确丢失或不支持时的有说明重建例外。
- R1-W2 WARNING — design「无录屏」。原文包含聊天第二轮异常、Work 空白与状态转圈，存在可见缺陷。按关键旅程录屏约定指定平台、视口、修前与修后同操作短对照，复用隔离验收现场即可。

### Recommendations

无。

### Author Resolutions
- R1-C1 accepted，补独立旅程观察、真实 IM 用户入口、原生驱动休眠证据和内网引擎限制。未改变模型能力。
- R1-W1 accepted，明确已有条款与例外。
- R1-W2 accepted，记录现场可用时的对照流程和本机客观限制。

## Round 2

- reviewer: Codex /root/design，target: 3e2b620776acd64bd6274d8e35786247a6d822d2
- review_mode: closure，mode_reason: 仅修订契约依据、审查与证据安排，技术路径和 M1 责任未变。
- started_at: 2026-12-14T15:50:27+09:00
- completed_at: 2026-12-14T15:50:53+09:00，duration: 26 s

### Verdict

Approved，0 CRITICAL / 0 WARNING。裁决仅适用于设计。

### Coverage 与历史问题闭环

- R1-C1 closed。Author Resolution 已落实至审查编组和「旅程证据」。product-journey-review 独立核验真实 IM 用户 Work API、节点 HTTP 同步、两 Agent 状态与 409 前后历史，具备原始输出和重建计划。协议测试经真实 CLI runtime 休眠和持久 ACP 对端验证同一上下文。私有 CodeAgentCLI 不可得时只支持协议结论，真实模型私聊需按随机口令方案另证，不得把测试对端称为现场引擎。
- R1-W1 closed。Author Resolution 明确 no spec delta，与 gateway/global-agent.md:674 的重建例外、im/agent-work.md:251–260 的恢复保证一致。无新的外部重置语义。
- R1-W2 closed。Author Resolution 已列 Desktop 1440×900 同一私聊与 Work 前后对照。内网私聊缺引擎时记录限制并留协议原件。独立 Work 后端补传沿用既有查看方式，按 docs/development/journey-recording.md 后端投递修复范围核验用户接口，结果不能外推为已实测 Desktop 弹层或画面。

### Issues

无。

### Recommendations

无。
