# feat-948 设计审查

## Round 1

- reviewer 为独立审查者 `/root/design948`，target 为 `codex/feat-948-cli-main-parity@a5cd134be87b413d139774a1b50289902e297dce`，对照 `origin/preview/desktop-solo-all-phases@ed3b3e789`。
- review_mode 为 full。mode_reason 为 Gate 2 首轮，覆盖 spec、design、两份 delta 与 M1–M5 骨架。
- started_at 为 2026-12-13T06:10:30+09:00，completed_at 为 2026-12-13T06:12:16+09:00，duration 为 106 秒。
- **Verdict 为 Issues Found，1 CRITICAL / 2 WARNING。**

### Coverage 与证据

- 对照 spec 第 9–23、42–49 行。分支从指定 preview 切出，冻结差异仅含该 unit。保留 DSH 主路径及其外部 Worker，覆盖共用外部主引擎，主测 Codex 同模型 high，最多 8 路。M5 的真实双栈交付、模型与用量对照符合目标，未据小样本推断引擎整体强弱。
- 直接查阅基线实验 `pa-engine-ab-preview-ed3b3e789-RDygO9`。在 `dream-input.json` 中，实际主人要求见 inbox 结果，两次提取均未获得更正。四份 `{cdsh,xcodex,ccodex,xdsh}-C1.json` 的已送达回复随记忆文件切换。节点 `apps/node/src/main.ts:394–402` 经 `cli-main-runtime.ts:354–367` 使用 `event-ledger.ts:511–537` 的会话摘要。M1 单独选取有来源的材料可避免扩大恢复摘要，需处理 R1-C1。
- `Codex-task-graph.txt` 和 `mcp/host-gateway.ts:261–270` 仅列 action、target。`bcodex-evidence.json:937,1050,1084` 分别显示缺请求键、版本及变更说明错误。M2 复用产品契约做派发前校验，保留未知写入语义，职责合适。M3 应从 `runtime/cli-main-runtime.ts:1657–1750` 实际组装观察工具、指引和恢复后状态。CLI 专属 builder 和 Host MCP 足以承载，不需要修改 DSH 导出或共用驱动。
- `bcodex-outgoing.json:80,90,100,130` 出现四次本人发信。`personal-assistant.ts:553–561` 由所选工具确定身份并保留目标约束。M4 在 M2/M3 后收口工具和指引，授权含义交原生模型，符合现行 `gateway/personal-agent.md:59–71,97–100`。M5 应看收件端实际身份、外来者冒称授权、未送达及明确授权成功。
- 两项 ADDED 分别归入 gateway 能力与 PA，保留既有自动开关、单会话引用、来源控制和原生自律要求。改用按动作给出可查询字段、采用不同批次存储也能满足 delta，未锁定实现。骨架均仅有 .gitkeep。未涉及一次性迁移、客户端协议或待判断的界面设计，无需部署提示词或原型。
- 以 agent-context-review 和 product-journey-review 设计模式核对。已安排真实 IM、Work、CLI 原生轨迹、DSH 和落盘证据，现场保留至审查。实施后需亲读首次请求、工具回执后的下一轮、整理提取输入及冷读结果，核实工具参数来源与后续选择。本轮未做新实现验收。

### 历史问题闭环

首轮，无历史问题。

### Issues

**R1-C1 · CRITICAL · design.md 第 37、47、95 行，M1 未接通当前来源资格与提交时的复核。** 设计要求过滤排除和撤回，同时沿用现有发布校验。历史成功读取只能证明当时有权。实际 `global-agent.ts:924–936` 将完整资格同步给 `cli-main-runtime.ts:420–432,844–853` 缓存的 MemoryDocuments。`cli-dreaming-runner.ts:233,254,427–455` 另开实例，发布检查 Git HEAD，apply 未传 generation。`memory-documents.ts:128–136,253–268,826` 表明 pending 是实例状态，资格变化可独立于记忆 Git HEAD。按现有流程，读取后被排除的聊天仍可能进入提取，整理中被撤销的材料也可能写回，违反 `gateway/personal-agent.md:317–330`。请明确取材和发布如何共享当前权威资格、同步未完成或期间资格变化时如何停止采用与保留重试范围。M1 补已读后排除及整理途中撤销两条验证。可复用现有来源同步与代际检查。

**R1-W1 · WARNING · design.md 第 38、47、92–97 行，M1 与 M2 共用的手动整理接口未收口。** `host-gateway.ts:78,341–350,724–727` 只允许并传递 action，`cli-main-runtime.ts:1709–1716` 只消费 action。M1 要核实请求，M2 拥有 Host 定义，两项无依赖且缺少共同的回调约定，任一独立完成都可能丢掉必需引用或无法编译。请把这段接线与测试归到一项，或明确双方共享的参数、校验归属和先后。给一个可见样例即可，例如从 participant 的 inbox 消息 id 取得短引用并用于 run，不能只凭 `sender.is_owner` 把 observer 中的主人谈话认成交办。参见 `host-gateway.ts:887–909` 与 `gateway/personal-agent.md:33–41`。

**R1-W2 · WARNING · design.md 第 65 行，缺少可见身份旅程录屏。** 普通委托由本人变为助手发出，测试收件人在聊天中看到的发件人和会话随之改变。按 `docs/development/journey-recording.md` 的聊天可见行为约定，补一条最终版隔离 Web 旅程，注明视口及是否做前后对照，展示主人委托和收件端实际身份即可。后台记忆、用量与工具状态仍以原始证据核验。

### Recommendations

无额外建议。

### Author Resolutions

- R1-C1 accepted。核对了 Global 同步和 MemoryDocuments.apply 的代际参数，设计「接口与数据流」和 M1 增加共用实例与撤权回归。
- R1-W1 accepted。明确 M1 独占整理接线，M2 处理通用反馈；补 participant 短引用与 observer 负例。
- R1-W2 accepted。按聊天可见行为补充 Web 录屏，覆盖 M4–M5。

## Round 2

- reviewer 为独立审查者 `/root/design948`，target 为 `codex/feat-948-cli-main-parity@bad9ee52699efe65f8416c0d62f77f59450a4440`。
- review_mode 为 delta。mode_reason 为新增 CLI 内部的来源复核方案及整理接口分工，并调整同一旅程的证据要求。对比 `a5cd134be..bad9ee526`，三处修订未改变用户目标、跨包契约、里程碑划分或依赖。
- started_at 为 2026-12-13T06:12:57+09:00，completed_at 为 2026-12-13T06:13:24+09:00，duration 为 27 秒。
- **Verdict 为 Approved，0 CRITICAL / 0 WARNING。**

### Coverage 与证据

- retained_from: Round 1。差异仅有设计与审查记录，保留原始配对事实、用户约束、运行时分区、M3 上下文、两项 gateway delta、骨架及迁移判断。未变更共用 Worker 或 DSH 入口。
- 本轮沿 M1 自动与手动整理两条路径检查来源状态、模型可见引用及 M2 接口分工。沿 M4 至 M5 检查聊天发件人如何验收。设计第 65、86–90 行仍要求同一隔离现场真实双引擎轨迹、IM、Work 与文件，足以承接 Agent Context 和产品旅程实施审查。本轮结论仅适用于设计。

### 历史问题闭环

- **R1-C1 · closed**。作者接受共用实例及撤权回归。设计第 49、97 行明确从当前同步快照选取合格会话，待同步不采用历史授权，按取材代际复核发布，失效中止且不推进进度。核对 `cli-main-runtime.ts:420–432,844–853` 和 `memory-documents.ts:253–268,816–826`，共用缓存对象与传入 generation 能让发布看到同步状态与资格变化。M1 同时验证已读后排除及发布前撤权。
- **R1-W1 · closed**。作者将整理声明、校验与派发交给 M1。设计第 38、47、97–98 行对齐 `host-gateway.ts:78,341–350,724–727` 至 `cli-main-runtime.ts:1709–1716` 的两端，明确 action、signal 与 request_ref 的传递。participant 中真人消息的短引用可见，PA 另限主人，observer 等不获资格。M2 只审计该工具并处理通用反馈，专属回调归属唯一。
- **R1-W2 · closed**。作者补录屏计划。设计第 67、100–101 行在 M5 留存最终版 Web 1440×900 从主人交办到测试收件端确认助手身份的旅程。无布局改版，无需前后视觉对比，后台另查轨迹与回执。

### Issues

无未关闭或新增问题。

### Recommendations

无额外建议。
