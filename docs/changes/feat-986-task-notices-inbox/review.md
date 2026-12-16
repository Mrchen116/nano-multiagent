# feat-986 任务通过聊天投递的实施审查

## 范围与版本

- 一个 M1 覆盖 [需求](spec.md)、[方案](design.md) 与 [离线切换](deployment-prompt.md)。Gate 2 见 [设计复审](design-review.md)。
- executed_base 与 effective_base 均为 `303b7ace4`，复取 origin/develop 后未变。实现依次冻结于 R1 `505887593`、R2 `bc7674168`、R3 `8b7e2f656` 和 R4 `b4a3767c0`。R5 中文文案增量为 `ed3c7e078`，定向修订为 `a8a394f19`。追加两项通知规则的 validated_at 与 effective_through 均为 `e2458837df4ae34b74f94a270cfdb527dd90fa2b`。报告提交只更新本记录。
- 独立代码审查在 R4 Approved。整体为 **Blocked (Inconclusive)**。仍保留 active unit，未归并 canonical spec、未上线。

## 审查结果

| 要求 | 能力、执行者与范围 | 判断 | 决定性证据与限制 |
|---|---|---|---|
| 实施、契约与部署提示 | change-code-review，gate_backend，R1 至 R4 | pass | 两轮 Changes Requested 后集中修订。R4 以真实短游标验证暂缓、续读、恢复及冻结后新到消息隔离，35 项 Inbox 测试通过。最终受影响 delta aligned。 |
| J1 可信来源与审核 | agent-context-review 和 product-journey-review，gate_backend，R2 | pass | 真实私聊任务 tg_7b8f15b9，PA 自建无回流，批准原件 0d44ba22 读一次，查询现状再交付。合成群内逐字仿写 96df9648 仍进入审核，真正原件 29cfd577 仅作历史背景。群内 PA 自领 tg_3fc78535 无提及、自收件、违规或屏蔽。fixture986 为后置的旧误判演示记录。 |
| J2 提及、改派与非提及 | product-journey-review，gate_backend，R2 至 R4 | pass | tg_3ed41853 从禅改派 Nano Growth，原负责人查 rev3 后停手，接手者交付完成。C 首条普通动态 03:57:11.552 UTC，04:07:11.601 开轮，五条未读零提及，查询 rev4 后未重复交付。另测 Global 创建 tg_37c92477 并交给 SingleThread，原消息 f9e0b72d 只向后者投递，前者主动回查可见。 |
| 两种接收方式和外发审批 | agent-context-review，gate_backend，R3 至 R4 | pass | 实读 1797394218670-27849 的绑定群聊、1797394283828-27849 的历史回查和 1797394181014-27849 的审批输入。系统动态保留操作者及变更，无虚构发送人。审批明确只作证据。 |
| J3 断线改派与恢复 | product-journey-review，gate_backend，R4 | pass | 节点停止后在同一图 tg_17006ac2 建立、暂缓、改派、恢复，共八次待投。1797394360044-39351 中 Global 顺序读四条，查当前责任后没有执行。1797394353406-39351 中 SingleThread 在同一群接收，查 rev4 后只交付一次 472d1c53 并完成 rev5。 |
| J2、J3 其他场景 | product-journey-review 与 agent-context-review，gate_backend | inconclusive | 真实外部 CLI 主引擎、长工具忙碌、各类话题关注、撤权恢复、停止与定时组合、低增量跨夜整理器输入及全量旧版升级演练仍缺覆盖。受控测试与离线副本不能代替这些旅程。 |
| J4 定位与任务链接 | frontend-experience-review 和 product-journey-review，gate_client，R1、R2 | pass | 真实 Web 1440×900 和 390×844 均定位后打开任务详情。独立 macOS 测试壳重复点击定位到 480c3f98 的创建行，未误选后两次更新，打开 tg_7b8f15b9/n1。iOS 小屏模拟器话题定位、长按、名片和任务入口有观察证据。 |
| J4 其他平台与边界 | frontend-experience-review 和 product-journey-review，gate_client | inconclusive | 无 Windows 客户端环境。iOS 主线和失权、深分页、同名操作者、普通消息操作对照、非法 Agent 回复缺完整实测。macOS 真壳未保留前后连续录像。未做三系统 CI。 |
| 新建、开工和改派文案 | frontend-experience-review，gate_client 与 change-code-review，gate_backend，R5 | pass | Web 1440 和 390 像素实测三句均完整显示。新旧通知去掉时间和图 ID 后结构一致，真实提及数依次为 0、1、2。已实点改派行任务链接。原有平台和旅程缺口不变。 |
| 换拍板人和退回待办 | change-code-review、agent-context-review、product-journey-review，gate_backend，增量 | pass | 复核 b65d74a42..e2458837d。原件 fa4a7231 仅提及新拍板人，旧人仅作变更前事实。17266747 提及原负责人，高优收取一次。亲读 1797396166874-50831 及后续请求，离线派工和退回同批入站，模型查 rev2 后未执行、未发言。独立窄测 83 项通过，最终增量契约 aligned。 |
| 两项提醒的聊天呈现 | frontend-experience-review，gate_client，增量 | pass | 对照 Web 1440 与 390 像素实测画面及原件，拍板人和原负责人提醒准确，任务链接和换行正常。 |

## Findings 与关闭

| 编号 | 复现与影响 | 修订与独立关闭依据 |
|---|---|---|
| F1 P1 | R1 真实模型 Inbox 结果缺 content，触发工具校验失败后回查历史 | R2 补空内容数组并按真实工具契约验证。真实 PA 与 Global 直接读成功。 |
| F2 P1 | 旧索引外收件丢失，历史提及未还原 | R2 合并旧待投证据，从可信事件和原提及恢复。独立旧形状样本重排两条，verify 新增零。 |
| F3 P1 | 资格查询失败挡住同页普通聊天。R2 缓存重试及跳页仍有缺口，R3 整页暂缓时丢续页 | R3 重建当前可读片段并保留冻结切面，R4 修正 limit=1 首次结果整页暂缓时的续页，独立短游标测试关闭。 |
| F4 P2 | 主动回查后的整理核销遗漏 query_reads | R2 按原消息和实际摄入合并两条读取证据，独立核实已读路径。跨夜真实观察另列。 |
| F5 P1 | SingleThread 混批撤掉触发项会丢普通消息原截止，静默暂停可能被单独调度 | R3 保留组批前的截止和静默状态，撤权及服务故障的两项受控复现通过。 |
| F6 P2 | 真人改标题也会越过低增量拍板门槛 | R3 对已读与待整理使用相同的真人提议决定判据。改名、普通完结、自收起及暂存、删除对照通过。 |
| F7 P2 | 审批模型将结构化系统动态渲染为空白 unknown | R3 独立核实真实审批模型收到来源、操作者、图节点和变化，仍与真人授权区分。 |
| F8 | R5 有明确拍板人的自领和未分配提议初稿显示相同 | 定向修订明确自领者，未变更提及。独立复审 Approved，增量契约 aligned。 |

## 流程收口

- 追加两条规则的主执行者验证覆盖 17 文件 230 项、三包类型检查、客户端契约、iOS runtime 和 16 项依赖检查。关联截图 events1440.png、events390.png、真实输入摘录 inbox.jsonl、提醒和执行记录见本机证据根 final/decisions。隔离环境已回收。退回待办按聊天提及处理，不全局打断或强制终止在途工具。指派能力和批准按钮按用户选择保持原样，原有未验项仍未关闭。

- R5 主执行者复测 IM 类型与 7 文件 39 项。新通知采用动作句，旧消息正文不回写。截图与链接实测见同一证据根的 final/wording。追加隔离栈已回收。

- 代码、Agent 角色及权限边界的已确认缺陷均已关闭。R3、R4 没有客户端增量。R4 仅影响暂缓整页的游标，正常投递和客户端既有观察继续有效。
- 主执行者自检包括 R3 的类型、客户端契约、iOS runtime、契约清单、16 项依赖检查及 94 文件 679 项测试。R4 补跑 PA 类型和 9 文件 151 项。Web 8 文件 182 项及 iOS testTaskNoticeJourney 通过，各组覆盖重叠，不合并计数。
- R4 补测真人 HTTP 引用系统消息与以其创建话题均返回 422。第二次重启观察约 35 秒，原四条均维持已读，未新增模型请求或交付，后续两条普通优先级未读保留。这一小段由主执行者观察。
- 离线切换在隔离库副本上 dry-run、apply 各报 4 条，verify 和重复 apply 均为零。未运行生产迁移。
- 证据根为本机 Nano Evidence 的 journeys/feat-986-daily/final 和 journeys/feat-986-j4/current-im。前者含 daily、mixed、offline 的合成数据摘录、actual-context.json、checks 和 pa.mp4、group.mp4、j4/{wide,small}.mp4。后者含对照 before-real、after-real、话题和 ios-task.mp4。原请求名称仅用于关联当次独立实读，回收隔离现场后仅留合成摘录。录屏仅展示对应操作，不替代运行核查。
- 开放问题为表中 inconclusive 场景。保留开发分支与 worktree，等待补验。隔离桌面壳和四个临时栈均已停止，端口关闭。无 PR、合入或部署。
