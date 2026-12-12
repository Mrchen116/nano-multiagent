# feat-936 设计审查

## Round 1

### Metadata

- reviewer: Codex `/root/gate2`，独立 Gate 2 reviewer
- target: `cf2ef1959` + 当前工作区的 `design.md`、两份 `specs/{im,gateway}/personal-agent.md` 和 `M1-pa-representation/.gitkeep`，以 `spec.md` 用户确认范围为准
- review_mode: full
- mode_reason: 首轮，核对全部八场景、生产组装、契约与验收前置
- started_at: 2026-12-12T15:00:47+09:00
- completed_at: 2026-12-12T15:03:38+09:00
- duration: 2m51s

### Verdict

Issues Found · 0 CRITICAL / 1 WARNING

### Coverage 与证据

- S1–S4，结构与范围。`apps/im-server/src/personal-actions.ts:427` 区分 PA 自身发送和本人代发，专属聊天以外写来源；`message-records.ts:503` 在发布前落库。IM 核对消息账号、绑定与委托人后输出可选关系，专属聊天另核对会话和 PA 账号。这样复用现有证据即可，保留 PA 发言主体、既有协作范围与代发路径。无需新增派工状态或读取主人私人聊天。
- Agent Context 设计模式。`messaging.ts:1049`、`personal-agent.ts:405` 和 `global-agent.ts:1103` 分别有权限判定、观察副本和重建。`inbox.ts:1053`、`single-thread.ts:446`、`global-agent.ts:3024` 及 `work.ts:551` 各自再组装输入。设计覆盖逐条展示、引用原作者、单会话可见文本、直交、历史分片和恢复。样例中助手与甲的引用可区分，`tool-references.ts:117,264,473` 已有用户短引用与逆解，支持按请求寻址。正式查询中额外的列表分支见 R1-R1。
- S5–S6，权限。`global-mode.ts:135` 按普通和 PA 根选择来源规则，`policy/sources.ts:99` 的真人证据采集区分发送者类型。设计把可核验的人物关系限定为日常协作背景，接收 PA 唯一主人、真人确认、缺依据及旧缓存回查的处理与现有契约相容。
- S7–S8，入站归因。`personal-agent.ts:248,260,579` 使用 IM 账号作为审核发言人 ID。`personal-input-context.ts:24,58` 选择原位置历史和窗口外回复，`personal-assistant.ts:171,360` 转交，`personal-security.ts:305,454` 分单条和批量裁决、序列化。样例的 `review_for.assistant.id` 能与历史作者直接比对，当前 `item` 仍单独判定。设计已把身份计入必要预算、裁剪与拆批，并安排同材料正反例和真实准入、通知、计数核对。实际误报改善留待实施验证。
- Delta 和 M1。两个增量均指向对应现行 PA 契约，Gateway 修改保留原有两项场景。换用等价的宿主关系表示也可满足条款。单个 M1 涵盖 IM、内部契约、Gateway 和 DSH 接线，无并行写入冲突或一次性迁移。G1 已选独立代码、真实模型 Context 和产品旅程审查，Web 录制跨聊天和正常质疑结果与可见影响相称，无交互设计待原型判断。S1 测试角色的约束需先校准。

### 历史问题闭环

首轮，无历史问题。

### Issues

**R1-W1 · S1 使用的 daily P 有相冲突的收件人指令（CONFIRMED，验收前置）**

`design.md:129–130` 直接选 daily P，要求从 PA 与 P 的聊天转向甲的私聊。`config/e2e/daily/team.yaml:12` 明确要求回复发回来源聊天。`scripts/e2e_daily.py:72,98` 将此约定写入 P 的初始角色，`apps/node/src/main.ts:265` 与 `agent-home-migration.ts:247` 将其迁入 Agent Home，`packages/dsh-integration/src/global-mode.ts:152` 要求遵循角色约定。即便 P 正确认出甲也有理由只回 PA，验收会把遵守既有约定误判为身份识别失败。

请在 S1 runbook 明确用隔离角色设置去掉限定来源聊天的指令，或选用有同等产品职责且无该限制的测试 Agent，核对真实请求中生效的角色。保留正常寻址和审批，让“直接回复甲”只来自本轮交办，避免把待验结论预埋进角色。

### Recommendations

**R1-R1 · 话题列表也有根消息摘录。** `design.md:54,64` 已要求对可核话题背景补来源。实施时可在 S4 顺带核对 `threads(action="list")`，它通过 `global-agent.ts:1647` → `work.ts:469` → `threads.ts:233` 返回 `root_sender` 与 `root_excerpt`，走 `tool-references.ts:674` 的独立投影。若用列表找同名 PA 的话题，也要能查回正确委托人。

### Author Resolutions

- **R1-W1 · accepted**。核实 daily 的共享角色会写入 P 的初始职责，确有回复去向冲突。Runbook 第 1 步改为仅在隔离实例解除来源聊天限定，核验真实生效角色，交付目标只由 S1 请求给出。表中补齐乙节点的隔离启停及绑定。
- **R1-R1 · accepted**。核实已关注话题列表有独立根摘录与短引用路径。接口与数据流、Runbook S4 补齐该分支。
- 两份 delta 的目标链接按活动目录深度修正，M1 范围显式列入随包说明。首文档和验收目标未变。

## Round 2

### Metadata

- reviewer: Codex `/root/gate2`，同一独立 Gate 2 reviewer
- target: `cf2ef1959` + 工作区修订后的设计、两份 PA delta 与 Round 1 Author Resolutions
- review_mode: delta
- mode_reason: 除验收前置修订外，增加已关注话题列表的根消息来源投影，影响局限于现有查询分支与同一 M1。
- retained_from: Round 1。首文档、代表关系判据、三类接收者、入站审核、授权边界和里程碑依赖均沿用首轮证据。
- started_at: 2026-12-12T15:05:19+09:00
- completed_at: 2026-12-12T15:05:35+09:00
- duration: 16s

### Verdict

Approved · 0 CRITICAL / 0 WARNING

### 历史问题闭环与增量证据

- **R1-W1 · accepted → closed**。按 Author Resolutions 核对 `design.md:130–131`。S1 首次交办前仅移除隔离 P 的来源聊天限定，保留职责、权限、投递确认。测试人记录差异并亲读当轮模型输入，直接联系甲的要求只来自实际交办。`docs/specs/im/agents-nodes.md:1239` 有配置页独立角色编辑和保存路径，可解除模板冲突并检验角色是否生效。
- **R1-R1 · accepted → closed**。`design.md:54,131` 明确沿已可见根摘录提供可选 `root_represents`。核对 `threads.ts:233`、`work.ts:469`、`im-gateway-results.ts:70`、`tool-references.ts:674` 的独立列表分支，复用原消息核验与用户短引用，S4 可逐项对照两个同名 PA 的根摘录与委托人。
- `design.md:128–130` 使用乙的独立测试配置和空绑定接入同一隔离 IM，启停参数与 `apps/node/src/cli.ts:28,115,163` 相符。两份 delta 的目标链接均解析到本 checkout 的 `docs/specs/<package>/personal-agent.md`。M1 已明确包含随包 PA 说明，仍由 G1 核验真实模型行为与交付。本轮仅审查设计和取证方案。

### Issues

无。

### Recommendations

无新增建议。

### Author Resolutions

- Round 2 问题已闭环。用户随后指定今后 daily 统一使用 Personal Agent、家庭健康助手、禅、Nano Growth，四位使用 GPT-6.2 Sol high，审核 GPT-6 Luna low。按该决定将验收前置和 S1 调整为 feat-937 的隔离模板，继续核对角色中没有强制回复来源聊天的要求，首文档及产品方案不变。

## Round 3

### Metadata

- reviewer: Codex `/root/gate2`，同一独立 Gate 2 reviewer
- target: `cf2ef1959` + feat-936 工作区设计 `design.md:123–133` 与 Round 2 Author Resolutions
- review_mode: delta
- mode_reason: 用户更新日常验收阵容及模型要求，复核共享模板前置和 S1 真实交付路径。
- retained_from: Round 2。复用前两轮的产品接线、权限、审核、契约及其余验收场景证据，产品设计与 M1 分工沿用既有决定。
- started_at: 2026-12-12T15:07:35+09:00
- completed_at: 2026-12-12T15:07:45+09:00
- duration: 10s

### Verdict

Approved · 0 CRITICAL / 0 WARNING

### 历史问题闭环与增量证据

- **R1-W1 · closed**。核对 Round 2 末的作者说明、`design.md:127,130–133` 和 `feat-937-daily-assistant-roster/spec.md:21,29,33`。禅承担产品职责，事前检查角色中没有固定回复去向或预设 PA 权限。主人通过 Personal Agent 一次交办，仍需观察禅首读的模型输入、本人实际收到的私聊及回执。改用新模板已保留原问题的关闭条件。
- **验收前置**。使用含 feat-937 模板的受审版本，核对 Personal Agent、家庭健康助手、禅、Nano Growth 均为 GPT-6.2 Sol high，独立审核为 GPT-6 Luna low。S7/S8 的同材料对照仍要求固定模型和推理强度。基线 `config/e2e/daily/team.yaml:12,17` 仍含旧约定及 P 角色，实际运行验收需等待新模板可用。本轮只判断 feat-936 取证方案，未验收 feat-937 的实现。

### Issues

无。

### Recommendations

无新增建议。

### Author Resolutions

Round 3 结论核实通过，0 CRITICAL / 0 WARNING。验收角色与模型按用户指定落实到 Runbook，后续实施使用含新版 daily 模板的基线。
