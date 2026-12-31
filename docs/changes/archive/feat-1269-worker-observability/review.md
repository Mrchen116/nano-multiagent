# 直属 Worker 查看能力审查

## 范围与版本

- validated_at: 705521f8fc5558c6fa6c37947e5702629f7dc2b3
- effective_base: 3a270cc340ed6f5068f1b95de316a6151c4243f3
- executed_base: 5c9826a5b08018ed3bb7a20da59153163fbdca79
- pre_fix_head: e5ff3dacc4b1cddcba922cde079a778a4635292e
- worker_patch_gate 对 54f50c4ad、b00fd576b、a704ce2d4 到 705521f8f 的实际变化独立复审和验收，最终 Approved。详见 [M1 修订与证据](M1-inspection/progress.md)。
- 原 PR 受审版本: 0f3de5cc07c162db118666e36050d0e51ef57599
- 原 PR 基线: 44700255fe66e436b6ac992f1ae1b238a4b95892
- obs_design 设计复审通过。obs_gate 独立初审后在原 PR 受审版本复审，结论 Approved。真实试用的 65bf8e462 与受审版本在产品实现上相同。详见 [M1 验收](M1-inspection/progress.md)。
- 后续 develop 至 cd9e16cf6 仅涉及桌面端口和微信扫码设置及其归档，路径与产品职责无交叉，预合并无冲突。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| PR 增量 F1–F5 与三项建议 | change-code-review，worker_patch_gate，patch / closure | pass | 三路终局、旧数据和新写入、游标、授权等待、异常回执均有回归。独立复验 110 项。 |
| 证据消费及交付 | agent-context-review、product-journey-review，worker_patch_gate，增量 | pass | 亲读新会话的指令、工具声明、返回、账本、原始执行和 IM，首次命令行答复即正确，追加任务按原记录返回失败行。 |
| 上游集成 | change-code-review，worker_patch_gate，增量 | pass | 5c9826a5b 的交接范围与读取归属相互独立。3a270cc34 组合树 d617a1ec7 上核验 PA 与非 PA、Worker 启停、工具允许与拒绝 8 种组合。附件变更只调整消息工具，不改变读取权限。 |
| 修订后 corrected-delta | worker_patch_gate，独立 | aligned | 既有条款与归并契约覆盖修订，不放宽 S1–S5。 |
| S1、S2 最近交办和等待 | change-code-review，obs_gate 独立 | pass | 核对 DSH 原生、DSH 托管 CLI 和 CLI 主引擎三路。延迟错误保留旧轮次，运行中不沿用上次结果。依据有效的待批、待答和依赖信号，未知不猜测。 |
| S3、S4 证据和增量 | change-code-review，obs_gate 独立 | pass | 稳定定位，按需读有界命令、输出及可用的计划或改动。原位结算沿用记录身份，检查点绑定归属和视图，淘汰明确提示。游标消费由机制测试覆盖。 |
| S5 只读隔离 | change-code-review，obs_gate 独立 | pass | 归属与角色门禁保留。写入及旧记录投影均排除内部管理活动。保留直属 Worker 主动汇报，无法对任意业务文本做语义隔离。 |
| 工具发现、用法和消费 | agent-context-review，obs_gate 独立 | pass | 核对实际注入、摘要、按 ID 调用和到达模型的证据。收到明确结果不例行重读，用户主动追问可定向核实。 |
| 追问与复用 | product-journey-review，obs_gate 独立 | pass | 亲读 Codex 主子真实 IM 巡检与音响追问，确认各执行一次、进展一次摘要、报错与执行器一致，结果送达。DSH 是真实运行时配受控模型。 |
| corrected-delta | obs_gate 独立复核 | aligned | [契约增量](specs/gateway/global-agent.md) 归并至 gateway/global-agent.md 原有条款。保持 Super 直属只读，不改变派发、验收、授权与交付。 |

## Findings 与关闭

- S5，High，closed。初审复现 Task、invoke_subagent、define_subagent、spawn_subagent、dispatch_agent 漏出。65bf8e462 复用原生识别规则，新增与已存历史均覆盖，独立复验通过。
- S1，High，closed。初审发现托管 CLI 的延迟失败与系统补充消息可能混入后续交办。65bf8e462 保留原轮次，区分话题输入、父级交办与系统通知，无法确认时返回 unknown。独立复验通过。

### #1062 外审与增量复验

- F1 High，closed。同轮同文在原条目结算并推进增量，进度汇报不吞掉真正的结束答复。无业务输出时不将已知 CLI 回执充当结果。
- F2 High，closed。完整文字先清洗再限长，标明脱敏与存储截断。旧格式读取保守遮蔽截断词或未闭合的私钥段，不改写原库。
- F3 Medium，closed。无时钟的 SQLite 历史从现有留存量恢复淘汰边界。原位结算和首次物化均覆盖。
- F4 Medium，closed。托管插件审批调用进入等待计数，拒绝后立即解除，未改变审批决定。
- F5 Medium，closed。线程终局、启动与发送失败写入可定位记录，已记录的同轮错误去重。未进入新轮次的发送失败不错误继承旧轮次。
- 三项建议已处理。仅当同文或明确简短结束语时，结果定位复用同轮报告。进度和实质答复仍分别可读。pwsh 与 bash 同步识别非零标记，精确退出码仍取执行器记录。关闭进程时清理活动轮次。
- 增量复审发现的旧存量、进度遮蔽终局、无输出回执和工具字段误读均已由 worker_patch_gate 独立验证关闭。未新增协议、权限或部署迁移。

## 随包内置 Skill 同步

用户追问「刚才音响检查具体报什么错，退出码是多少？」已在 nano-ongoing-work 中允许定向核对用户要求的证据，并保留克制读取规则。实测从原条目答复，无重复执行。nanoassistant-docs 的 skills-tools-memory.md 已将此工具限定在 Super，用户入口和权限不变，无需改动。五端使用原有消息协议，见[设计矩阵](design.md)。

## 流程收口

- 开放问题 / pending / inconclusive：无
- 最终结论：Approved
