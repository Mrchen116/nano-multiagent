# feat-986 任务通过聊天投递的实施审查

## 范围与版本

- 一个 M1 覆盖 [需求](spec.md)、[方案](design.md) 与 [离线切换](deployment-prompt.md)。Gate 2 见 [设计复审](design-review.md)。
- 初次 executed_base 为 `303b7ace4`。首次集成前为 `1f062c4eb`，当时基线为 `e755ad534`，集成树为 `f68f9afa9`。实现依次冻结于 R1 `505887593`、R2 `bc7674168`、R3 `8b7e2f656` 和 R4 `b4a3767c0`。R5 中文文案增量为 `ed3c7e078`，定向修订为 `a8a394f19`。追加两项通知规则受审于 `e2458837d`。撤权补验后版本为 `3f83ff192`。
- 受审版本：`3946a5aa21c710458c9a606af8a7699d2d2feff0`（含 HALO 投递与逻辑时钟修订）。至 `313ccff83` 仅涉及文档、归档和 F11 测试修订。
- effective_base: `f7aae9bb1763dd90e9225e03baca3d15f90be08e`（#773）。`313ccff83` 同步后为 `8ad55df86`，合并三处 IM 规范并核对双方条款。
- effective_through: `4144297cb37c90af43d926ec0d9f8c9c60a0eec5`（F12 修订）。
- 独立代码审查在 R4 Approved，R8 增量复审 Approved。已确认的实现缺陷均已复验关闭。2026-12-16 用户明确允许剩余验收延期至合入 develop 后、上线前。本次仅授权在 CI 通过后合入，不含部署。

## 审查结果

| 要求 | 能力、执行者与范围 | 判断 | 决定性证据与限制 |
|---|---|---|---|
| 实施、契约与部署提示 | change-code-review，gate_backend，R1 至 R4 | pass | 两轮 Changes Requested 后集中修订。R4 以真实短游标验证暂缓、续读、恢复及冻结后新到消息隔离，35 项 Inbox 测试通过。最终受影响 delta aligned。 |
| J1 可信来源与审核 | agent-context-review 和 product-journey-review，gate_backend，R2 | pass | 真实私聊任务 tg_7b8f15b9，PA 自建无回流，批准原件 0d44ba22 读一次，查询现状再交付。合成群内逐字仿写 96df9648 仍进入审核，真正原件 29cfd577 仅作历史背景。群内 PA 自领 tg_3fc78535 无提及、自收件、违规或屏蔽。fixture986 为后置的旧误判演示记录。 |
| J2 提及、改派与非提及 | product-journey-review，gate_backend，R2 至 R4 | pass | tg_3ed41853 从禅改派 Nano Growth，原负责人查 rev3 后停手，接手者交付完成。C 首条普通动态 03:57:11.552 UTC，04:07:11.601 开轮，五条未读零提及，查询 rev4 后未重复交付。另测 Global 创建 tg_37c92477 并交给 SingleThread，原消息 f9e0b72d 只向后者投递，前者主动回查可见。 |
| 两种接收方式和外发审批 | agent-context-review，gate_backend，R3 至 R4 | pass | 实读 1797394218670-27849 的绑定群聊、1797394283828-27849 的历史回查和 1797394181014-27849 的审批输入。系统动态保留操作者及变更，无虚构发送人。审批明确只作证据。 |
| J3 断线改派与恢复 | product-journey-review，gate_backend，R4 | pass | 节点停止后在同一图 tg_17006ac2 建立、暂缓、改派、恢复，共八次待投。1797394360044-39351 中 Global 顺序读四条，查当前责任后没有执行。1797394353406-39351 中 SingleThread 在同一群接收，查 rev4 后只交付一次 472d1c53 并完成 rev5。 |
| J2 忙时改派 | product-journey-review 与 agent-context-review，gate_backend | pass | A 的 24 秒工具执行中在 05:34:39.559 UTC 改派。B 同时接手，A 工具正常结束后下一请求 1797399303560 收到提醒，读改派、查 rev2 后不再执行。群里仅 B 交付 05a4e46c 并完成 rev3。 |
| J2 话题关注和退订 | product-journey-review 与 agent-context-review，gate_backend | pass | 未关注与退订后的无提及动态均未投。关注后的改名 109f5fe4 排原始十分钟截止，因其后普通回复 433a0de1 提前合批。重新提及 e8b132a0 恢复关注，1797399432745 只把它列为新消息，旧动态仅作合法话题背景。交付在原话题内。 |
| J3 撤权和重新入群 | change-code-review、product-journey-review 与 agent-context-review，gate_backend，R8 | pass | F9 复验群 c_skxccu。未读待办 0ccf6fb3 撤销后无摄入，1797399848117 只收到最小撤权提示。1797399861258 中任务、历史、Inbox 均拒绝访问。重新加入后 1797399885902 只读到新动态和真人提及，随后查到 rev2。旧标题未进模型。 |
| J3 停止后定时到期 | product-journey-review 与 agent-context-review，gate_backend | pass | 私聊真人授权定时，任务关联 schedule 后进入 waiting。/stop 中断在途轮次，原轮回执标为失败，暂停成功且只确认一次。05:37:17 UTC 的 1797399437109 请求在定时消息前保留可信停止记录，1797399445731 查到 rev3 paused，最终 NO_REPLY，无交付或自动恢复。 |
| Web 输入与系统行集成 | change-code-review，gate_client，集成审查 | pass | 上游 bugfix-987 修改提及输入和候选过滤。组合树的主线和话题仍按目标 ID 发送，系统动态独立解析完整成员，定位、名片和交互限制不变。Web 构建与 8 文件 287 项测试通过。主执行者另在真实浏览器打开四条原消息，均定位到目标行。 |
| J2、J3 其他场景 | product-journey-review 与 agent-context-review，gate_backend | inconclusive | 外部 CLI 主引擎、低增量跨夜整理、全量旧版升级仍缺完整验证。上述真实观察不覆盖所有 PA 旁观组合、首次自领后失权跨重启或已排队定时先于停止的全部时序。User-Waived: 用户同意上述未覆盖组合、外部引擎、夜间记忆及迁移演练延期到上线前补验。 |
| J4 定位与任务链接 | frontend-experience-review 和 product-journey-review，gate_client，R1、R2 | pass | 真实 Web 1440×900 和 390×844 均定位后打开任务详情。独立 macOS 测试壳重复点击定位到 480c3f98 的创建行，未误选后两次更新，打开 tg_7b8f15b9/n1。iOS 小屏模拟器话题定位、长按、名片和任务入口有观察证据。 |
| J4 其他平台与边界 | frontend-experience-review 和 product-journey-review，gate_client | inconclusive | 无 Windows 客户端环境。iOS 主线和失权、深分页、同名操作者、普通消息操作对照、非法 Agent 回复缺完整实测。macOS 真壳未保留前后连续录像。跨端 CI 结果单列，不能替代这些实测。User-Waived: 用户同意 Windows、iOS 及所列客户端边界延期至上线前复核。 |
| 新建、开工和改派文案 | frontend-experience-review，gate_client 与 change-code-review，gate_backend，R5 | pass | Web 1440 和 390 像素实测三句均完整显示。新旧通知去掉时间和图 ID 后结构一致，真实提及数依次为 0、1、2。已实点改派行任务链接。原有平台和旅程缺口不变。 |
| 换拍板人和退回待办 | change-code-review、agent-context-review、product-journey-review，gate_backend，增量 | pass | 复核 b65d74a42..e2458837d。原件 fa4a7231 仅提及新拍板人，旧人仅作变更前事实。17266747 提及原负责人，高优收取一次。亲读 1797396166874-50831 及后续请求，离线派工和退回同批入站，模型查 rev2 后未执行、未发言。独立窄测 83 项通过，最终增量契约 aligned。 |
| 两项提醒的聊天呈现 | frontend-experience-review，gate_client，增量 | pass | 对照 Web 1440 与 390 像素实测画面及原件，拍板人和原负责人提醒准确，任务链接和换行正常。 |
| HALO 历史任务投递与时间 | change-code-review，gate_backend，CI 修订复审 | pass | 复核 68609b3e5..3946a5aa2。自建提议无回流，真人关闭只送一次聊天原件，权限同步仅保留索引。评测各组件使用相同的模拟拍板时间。独立复跑两项 HALO 合同测试。完整模型评测未执行。 |
| #773 聊天体验与任务动态 | change-code-review，gate_client，集成复审 | pass | Web 与 iOS 输入、草稿、系统行及话题入口交集已复核。F12 修后 Approved。Web 构建与 11 文件 320 项通过。本轮 iOS 为源码审查，未重做浏览器实测。 |

## 关键场景复核

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| people/Web | retained | src/IM/frontend/src/features/people/people-directory-page.test.tsx | im-chat-http 只扩充系统动态的任务字段。通讯录的按需分页、跨页搜索和选中成员后查看助手仍用既有成员接口，未变更人员检索或名片导航。 |
| people/iOS | retained | src/IM/ios/UITests/LocalFirstLaunchUITests.swift | 聊天动态按操作者 ID 打开名片，未修改原生同事列表、查找和主页入口。已核对 testTeamSearchCreationAndPreferences 对姓名搜索、选中成员和打开主页的断言。 |
| settings/Web | retained | src/IM/frontend/src/features/settings/agents/agent-edit.test.tsx | personal-security 只调整系统来源和收件说明。助手编辑页的草稿、能力检查及切页保留规则不变，未修改配置读写。 |
| settings/iOS | retained | src/IM/ios/Tests/AgentContractsTests.swift | PA 收件说明不改变原生助手设置的配置字段和功能分组。已核对 configurationSeparatesSchedulesAndCountsOnlyVisibleOptions 及配置冲突时保留未编辑字段的断言。 |

gate_client 对照受审差异和四个测试文件独立复核，四行均可沿用。Web 两文件重跑 60 项通过。iOS 本轮仅核对上述测试断言，未重跑这两项原生旅程。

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
| F9 P1 | 最小撤权提示与普通 Relay 使用同一原 ID，早到的跳过回执或晚到的会话清理会误取消提示 | R8 控制仅回执，收窄权限时保留最小撤权投影。两种顺序先复现失败，修后独立复测均通过。实测 f33850c9 在下一次合法输入时只摄入一次，无额外唤醒、旧正文或标题，增量契约 aligned。 |
| F10 | 原 HALO 用例仍从权限同步查任务正文，实际通知使用墙钟，直接推进 IM 时间后 PA 仍在旧时刻执行 | 修正评测聊天投递，并在建卡及拍板前推进全部时钟。113 项测试、评测类型、Python 格式与五端检查通过，独立复审关闭。 |
| F11 | CI 随机测试连续收紧 PA 和 Global 权限时，旧测试调用漏传操作者，导致 SQLite 写入失败 | 用种子 `-1903837115` 复现。核对生产入口已传入操作者和通知回调，补齐三个测试调用并固定连续切换用例。主人留群时 PA 保留旁观资格，仅 Global 失权，撤权记录指向实际操作者。两文件 11 项通过，含同一种子扩至 200 组随机序列。 |
| F12 | 定位已加载的系统动态后，普通新消息未计数，回到底部也无法持续跟随 | 在组合树复现。区分独立历史窗口与实时定位，仅统计实时收到的普通消息，回底后恢复跟随。历史窗口保持退出入口且不计入加载内容。两文件 128 项通过，扩大回归见上表。 |

## 流程收口

- 本轮同步未改上游之外的前端代码。撤权修订只影响 Global 控制回执和撤权时的消息筛选。既有忙时改派、话题和停止定时实测不依赖变化的撤权路径，沿用原判。修订后 PA 类型检查及 17 文件 232 项回归通过。合成数据的运行摘录、定位录屏及测试结果保存在本机 Nano Evidence 的 journeys/feat-986-daily/final/additional。

- 追加两条规则的主执行者验证覆盖 17 文件 230 项、三包类型检查、客户端契约、iOS runtime 和 16 项依赖检查。关联截图 events1440.png、events390.png、真实输入摘录 inbox.jsonl、提醒和执行记录见本机证据根 final/decisions。隔离环境已回收。退回待办按聊天提及处理，不全局打断或强制终止在途工具。指派能力和批准按钮按用户选择保持原样，原有未验项见下方上线前清单。

- R5 主执行者复测 IM 类型与 7 文件 39 项。新通知采用动作句，旧消息正文不回写。截图与链接实测见同一证据根的 final/wording。追加隔离栈已回收。

- 代码、Agent 角色及权限边界的已确认缺陷均已关闭。R3、R4 没有客户端增量。R4 仅影响暂缓整页的游标，正常投递和客户端既有观察继续有效。
- 主执行者自检包括 R3 的类型、客户端契约、iOS runtime、契约清单、16 项依赖检查及 94 文件 679 项测试。R4 补跑 PA 类型和 9 文件 151 项。Web 8 文件 182 项及 iOS testTaskNoticeJourney 通过，各组覆盖重叠，不合并计数。
- R4 补测真人 HTTP 引用系统消息与以其创建话题均返回 422。第二次重启观察约 35 秒，原四条均维持已读，未新增模型请求或交付，后续两条普通优先级未读保留。这一小段由主执行者观察。
- 离线切换在隔离库副本上 dry-run、apply 各报 4 条，verify 和重复 apply 均为零。未运行生产迁移。
- 证据根为本机 Nano Evidence 的 journeys/feat-986-daily/final 和 journeys/feat-986-j4/current-im。前者含 daily、mixed、offline 的合成数据摘录、actual-context.json、checks 和 pa.mp4、group.mp4、j4/{wide,small}.mp4。后者含对照 before-real、after-real、话题和 ios-task.mp4。原请求名称仅用于关联当次独立实读，回收隔离现场后仅留合成摘录。录屏仅展示对应操作，不替代运行核查。
- 开放问题：User-Waived: 用户同意下列未验场景不阻塞开发分支合入，仍须在上线前补验。该决定不豁免失败的自动化检查，也不代表这些场景已通过。
- 隔离客户端、IM 和节点均已停止，临时数据已回收。长期行为已归并。PR #774 以最终提交的检查结果为准。

## 上线前补验清单

- [ ] 用代表性的旧版备份完整走一遍[切换和回退](deployment-prompt.md)。逐项核验已读不重投、未读不丢失、暂停和撤权不被重启覆盖。
- [ ] 验证外部 CLI 主引擎、低增量跨夜记忆整理及完整 HALO 场景，确保真人拍板不被漏记或重复整合。
- [ ] 验证 PA 旁观与话题关注组合、自领后失权跨重启，以及停止前已排队的定时输入。
- [ ] 补齐 Windows 客户端实测、iOS 主线与失权、macOS 对照录像、深分页、同名成员、普通消息操作对照与 Agent 非法回复验证。
