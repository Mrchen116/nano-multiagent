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

## Round 4

### Metadata

- reviewer: Codex `/root/gate2`（接续线程新 reviewer，独立设计复审）
- target: `e99645379`，对照 `08ef872ab` 与原归档 `d1adbe1dd`
- review_mode: full
- mode_reason: 新增两轮交付要求，基线已纳入外部主引擎及出站授权调整，重新检查来源、工具与验收链。
- started_at: 2026-12-14T03:16:58+09:00
- completed_at: 2026-12-14T03:18:14+09:00
- duration: 76s

### Verdict

Approved · 0 CRITICAL / 0 WARNING

### Coverage 与证据

- 现状与职责。按接续节更新设计前文的旧基线与私聊指引。IM 的 `pa-principal.ts:13–36` 可用原消息账号、委托和绑定核实主人，引用另查原 ID。沿用 `personal-agent.ts:243,420,593` 的审核与观察、`work.ts:555–615` 的历史、`threads.ts:209–246` 的逐项归属。Gateway 保留实际 sender 和独立 principal，复用 `tool-references.ts:264–269,474–483` 的短引用和逆解，IM `messaging.ts:828,1409` 执行寻址及权限。无须新路由、代发权限或迁移。
- agent-context-review 设计模式。现有 `policy/sources.ts:10` 含直接联系和禁止重问的动作要求，接续决定明确删除。普通委托按职责和权限判断，不能将真人授权、本人代发、接收 PA 主人的同意混同。核验真实请求时分别检查 `global-mode.ts:318–319` 两个工具分支和外部主引擎独立工具投影。工具说明给出可用 ID 和无需既有会话的条件，保留原受众及审核限制。单会话与直交仍受其各自工具范围限制。入站 `personal-security.ts:307,483–566` 的单条与批量均有审核方身份和预算落点，S7/S8 可分别判别正常质疑和冒充。
- 两份 delta 指向对应 canonical PA 文档。对照 develop 的 Gateway 输入审核条款，连续、批量、卡片、超限与恢复场景保留。新增条款约束可见语义和主动联系能力，允许不同措辞及合规的请求处理方式，不把联系动作固化到身份提示。
- product-journey-review 设计模式。M1/G1 沿用同一实施范围与独立审查，接续节追加 S9。双方各三套空历史真实 Web 栈，等 PA 带回意见再发第二句，核对发送者、私聊成员、内容、审核、重试与原速录像，足以排除只转达及复用旧私聊。首次直接要求另测。S1–S8 逐项比版本，受提示或审核变化影响的证据须补测。无新界面决策，无需原型。本轮未执行运行验收。

### 历史问题闭环

- R1-W1 · accepted → closed。按 Round 2、3 作者处理，核对 `config/e2e/daily/team.yaml:3–28` 与 develop 无差异，禅有产品职责，无强制来源回复或预设认可指令。保留默认模板，核实实发模型与推理强度。
- R1-R1 · accepted → closed。核对 `threads.ts:246` 与 `tool-references.ts:692` 的列表根摘录、S4 的同名追问与恢复验证。

### Issues

无。

### Recommendations

R4-R1 · 接续节已要求覆盖外部工具。实施时可把 `packages/cli-runtime/src/mcp/host-gateway.ts:213–218` 单列为核对点，`runtime/cli-main-runtime.ts:35,1767` 使用独立 MCP 注册，需在此同步主动联系说明。勿改变仅供内部回报的 worker 同名工具。

### Author Resolutions

接受 Round 4 结论。外部主引擎独立 MCP 工具描述与来源说明同步，保留其主人授权条件。

## Round 5

### Metadata

- reviewer: Codex `/root/gate2`，接续线程同一独立 reviewer
- target: `9f53f2e8a`，附核 `bf885d5bb`、`c228180c8`、`c408dcdda`
- review_mode: delta
- mode_reason: S9 暴露 PA 会话查询把观察者误示为参与者，变化限于既有 list/info 字段、说明与 M1 复测，核查同时涉及的受众选择和出站审核。
- retained_from: Round 4。接收方代表关系、引用与线程、入站、S1–S8 及 S9 原始输入和交付判据未变。
- started_at: 2026-12-14T03:44:01+09:00
- completed_at: 2026-12-14T03:45:10+09:00
- duration: 69s

### Verdict

Approved · 0 CRITICAL / 0 WARNING

### Coverage 与证据

- agent-context-review 设计模式，CONFIRMED。亲读 `/private/tmp/pa936-719` 下 final1 PA 会话 `7b7cd499…` 的 session.v4.jsonl.zstd 及 `wire/1797187374808-7ebusu.json`。Sol 收到 S9 第一句，工具已说明主动私聊。第 5、7 项返回同一私群，仅列主人和三名专业助手，均给出 is_member=true、can_write=true，详情另有 owner_can_read=true。随后 PA 读群、向群提及禅，第 11 项报 destination_not_accessible。可确认权限信息错误及误投尝试，尚未证明校正后必然选对人。
- `personal-agent.ts:87–99`、`work.ts:255–268,404–422,516–536` 会按主人视角取得观察来源；`messaging.ts:255–260` 已从参与表给出实际成员。复用当前页成员账号判别 PA，参与时保留其真实写状态，观察时两标志为假。查询层负责模型投影，原来源可读判定、主人链接、代发、目标访问控制继续独立。Gateway delta 与既有 owner_can_read 条款相容，未规定额外查询或新协议。
- `personal-assistant.ts:567,853–867` 的自身发送走 create，`work.ts:275–288` 和 `messaging.ts:1417–1449` 对明确 user 地址按账号取人，保留范围拒绝；代发仍走原路径。`personal-security.ts:350–357,404–410` 区分 PA 当前转达对象和后续行动对象，保留主人选定对象、群受众、下游可见性与材料限制。两项修订符合原设计。
- M1 双向回归及 G1 真实 Web 复测可对照上述输入、实际审核与收件人。保留误投失败，核对未加入群、已参与会话，以及发至专业助手后由其联系正确主人。沿用原录屏和独立产品旅程审查，未改模板或界面。本轮未验收修后行为。

### 历史问题闭环

R4-R1 · accepted → closed。核对 `packages/cli-runtime/src/mcp/host-gateway.ts:214` 已同步无需已有会话的 user 寻址说明，保持外部引擎独立注册。实际请求由 G1 核实。

### Issues

无。

### Recommendations

无新增建议。

### Author Resolutions

接受 Round 5。用已加载成员区分观察与参与，保持读和代发权限，逐轮确认带回观点后再发送第二句。
