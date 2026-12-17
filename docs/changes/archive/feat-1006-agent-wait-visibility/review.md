# feat-1006 主执行等待与恢复审查

## 范围与版本

- [需求](spec.md)、[方案](design.md)、[设计复审](design-review.md)、[执行证据](M1-wait-visibility/evidence/verification.md)
- executed_base 为 e8c929fe733cb07c3b2374a5d168a222eab6eabe
- 首轮服务端、节点、契约和 Web 为 f7d74c0a5cfdcdedea3eadd0ae602d1e64106399，iOS 为 04a45f03cdb532195bbc64469fd328331d62387e。
- 首次复验基线为 6fecbf893ac9b86506074fa1168dd4e7b66b6075，归档前有效至 3fac7087c。
- validated_at: 30f8bcc21e8865f35dba46d021b89b5819fa1c81
- effective_base: dc7ae86d275730150c500d5b4dad3d5cdd4b3196
- effective_through: 30f8bcc21e8865f35dba46d021b89b5819fa1c81
- 整体结论为 Approved。后端和客户端独立复验均已通过，未关闭问题为零。

## 首轮审查

两名独立审查者首轮均要求修改。客户端审查覆盖共享 Web、原生 iOS 和相关 IM delta，执行链审查覆盖 apps、packages、网关及 IM 契约和真实请求。指定场景之外不推断客户现场故障。

### 需要修订的行为

- R1-1，高。GlobalAgent 处理同一段重试时将主执行短暂标为未同步。IM 会撤下再重发私聊提示。内存数据库复现，相同修订不改状态只来回报告水位就会出现。实际 WebSocket 另抓到 4 次多余回执。704e7afeb 把已确认段的计数归并和一般追赶分开。真正的换轮、失败、断线和待处理历史仍会撤销确认。
- R1-2，中。持久摘要按模型流结束计时，长输出会多算。独立实验中首个有效输出和结算相差 125 秒。704e7afeb 用公开流记录还原首个有效输出时间，兼顾失败尝试中已有真实输出以及空流。
- R1-3，中。Web 断网时名片和工作记录展示缓存的重试和停止入口。独立 Chromium 在 390 宽度分别断网 17 和 18 秒后仍可见。704e7afeb 断网时保留历史，连接恢复后须成功重取才恢复当前状态。
- R1-4，中。iOS 发送中和失败气泡在确认消息后方显示，原处理行可能落到新气泡之后。涉及 ConversationView 的 optimisticTail 和 handlingLabel。6fecbf893 在新消息确认前抑制前一条的等待行。
- R1-5，证据缺口。首轮确认模型上下文保留了真实暂停来源，但未实际加载本次修订的随包帮助说明。修订版由真实模型读取并独立复核。

### 首轮保留的观察

审查者独立读过实际模型请求、运行日志、节点与 IM SQLite、两段 Web 操作录像、iOS 原生截图和回环测试原件。含消息归属、累计重试和跨页补传、控制来源、暂缓范围、恢复与过期确认、旧任务不会恢复、草稿、窄屏英文与只读界面。复验以变更影响范围为准。未验证客户机器、Windows 宿主或 iOS 真机。

## 复验与审查结果

| 问题 / 要求 | 能力与执行者 | 判断 | 依据 |
|---|---|---|---|
| R1-1、R1-2 执行与存储 | change-code-review，独立执行链审查 | pass | 704e7afeb 复验关闭。四文件 28 项通过。正常计数未触发私聊刷新，真实换轮仍失效，真实摘要按首个有效工具参数收口。10 与 10 万次分页后新增记录数相同。 |
| R1-3、R1-4 失联与消息归属 | change-code-review，独立客户端审查 | pass | 6fecbf893 复验关闭。断网撤下旧操作，新消息发送中、失败仍有气泡时隐藏前一条处理行。 |
| A 私聊、B 名片、C 工作记录 | product-journey-review，独立客户端审查 | pass | 真实 daily 私聊、工具后断连、恢复、原位摘要、过期确认、跨聊天停止和草稿返回。实际回执与原始录像对应。 |
| 共享界面与原生交互 | frontend-experience-review，独立客户端审查 | pass | Web 1280、768、390、360 与 iOS 模拟器。复审另将重连回包推迟 2.7 秒，回包前未重现旧操作。iOS 补验 422 保留失败气泡时旧提示消失。原生回环与共享宿主范围见证据。 |
| R1-5 控制与帮助说明 | agent-context-review，独立执行链审查 | pass | 对照真实请求、原生会话与 IM。重试未追加模型输入。停止保留真人任务来源。修订版经 skill、read 读取说明后解释停止范围，无操作副作用。 |
| Gateway 与 IM 的五份增量契约 | change-code-review，双方复审 corrected-delta | aligned | 首轮未受影响的覆盖沿用。两组独立复验均确认一致，按需求归入对应现行契约。 |

## PR 794 增量审查

- 客户端独立审查者以 change-code-review 的 patch 模式复核 dc64b92af..30f8bcc21，结论 Approved，corrected-delta 为 aligned。独立核对了 Swift 编译栈、修订归档符号和模拟器 55 项测试原件。实时等待仍只留在当前选中的聊天，清理过的消息页进入持久化路径，读取序号、错误、撤权和恢复规则不变。
- 目标分支从 dc7ae86d2 到 61f94d669 只新增 bugfix-1008 的桌面系统操作设计文档，涉及卡片采用草稿的目标写权限。该需求未修改现行输入框、聊天页加载、权限、工作记录或停止行为。组合树保留两者，未改变既有验收范围。

## 流程收口

- 设计第二轮与实施第二轮均为 Approved。同步最新 develop 仅带来 bugfix-1007 的独立文档，与受审行为无交集。
- 录屏 01-主助手重试与恢复-after.mp4 对应 704e7afeb，35.44 秒，真实 Web、Node 与模型，代理注入建连失败。无宿主专有分支。使用共享 Web、iOS 模拟器和 macOS 节点验证，未做 Windows、iOS 真机或客户现场验收。
- 已回收两个隔离 daily 实例、专用模拟器、临时代理、客户端、私有运行数据与本轮临时构建。仅保留本地脱敏证据和专用开发分支。无一次性迁移。未发布、部署或合入远端。

### 关键场景保留依据

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| people/Web | retained | src/IM/frontend/src/features/people/people-directory-page.test.tsx | im-chat-http 仅补一对一消息等待字段。联系人查询、同事目录和从成员进入助手的规则未变，核对目录与活动事件隔离用例。 |
| people/iOS | retained | src/IM/ios/UITests/LocalFirstLaunchUITests.swift | 核对 testTeamSearchCreationAndPreferences。影响仅在已进入的私聊、助手名片和工作详情，找人搜索与团队成员入口不消费 agent_wait。 |
| settings/Web | retained | src/IM/frontend/src/features/settings/agents/agent-edit.test.tsx | 随包帮助新增状态解释触发选路。更新的是工作记录查询和独立停止操作，助手设置的字段保存、返回与草稿确认未变。 |
| settings/iOS | retained | src/IM/ios/Tests/AgentContractsTests.swift | 核对 nativeKeepsDormantWorkerSettingsAcrossRuntimeChange。工作进度不进入配置读写与引擎切换，既有设置契约仍适用。 |

上述保留依据只覆盖原入口。Web 对应两文件另行复跑，iOS 两项为既有覆盖核对，未计入本单模拟器的 55 项。
