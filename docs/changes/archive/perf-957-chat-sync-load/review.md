# perf-957 聊天同步与回执审查

## 范围与版本

- 原始需求、验收及影响范围见 motivation.md，方案与五端边界见 design.md。Gate 2 末轮 R4 Approved。
- executed_base: de596407056989e38535f2e5a9e3de00120bcb22
- validated_at: 45cfec299
- effective_base: de596407056989e38535f2e5a9e3de00120bcb22
- effective_through: 45cfec299
- 交付前核实远端 develop 没有增量。此后仅归集证据和归档。
- 整体结论为 Approved。独立审查者 /root/review 承接同组代码、权限与产品旅程，复核实测原件及模拟器截图，独立重跑真实宿主回归。结果与边界见 [M1-sync 实测](M1-sync/measurements.md)。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 列表、历史与权限 | change-code-review，/root/review，full | pass | 请求内批读后沿用访问判定，历史禁写、观察、私有与项目隔离、清理修订、普通与摘要消息页、发送方回执及分页边界均覆盖。11 组响应排除随机联系人修订后摘要一致。 |
| 角标、跨端已读和重放 | change-code-review + product-journey-review，/root/review，full + closure | pass | 实际编译宿主登录 IM，正常 20 回执额外同步从 20 降至 0。B-R1 的在线与重放反例复验关闭。未测系统托盘绘制。 |
| 聊天、话题、非聊天页提醒、切回及断线 | product-journey-review，/root/review，full | pass | 完整 Chromium 冷暖对照、双会话送达已读和撤权旅程，Web 同根在途尾读、双根已读与旧响应测试。未改变普通消息抢先刷新。 |
| 原生话题、首读、尾批和权限 | product-journey-review + change-code-review，/root/review，full + 低负载补验 | pass | 真实 App 运行记录与 12 张状态截图，追加六轮交替验证，实测根详情和未读各 20 降至 10。模拟器资源数据与真机边界见实测。 |
| 跨端现行契约、集成和随包资产 | change-code-review，/root/review，full | no spec delta | 既有可选提示无新增通知资格，Gateway 与旧客户端边界不变。现行权限和未读条款足以约束此次实现。未改模型、工具、随包 Skill、节点调度或任务图语义。 |
| 本地检查 | 主实施者，自检 | pass | IM 定向 18 文件 98 项，修后 5 文件 19 项。桌面库 66 通过、2 项专用联调默认忽略。Web 类型与 125 项测试，iOS 41 项测试。串行 workspace build、契约生成检查、inventory、iOS runtime、IM 类型、架构及客户端契约 17 项、Chromium 成员旅程通过。初次依赖未完整构建的缺项在补齐后重跑。全平台 CI 另由 PR 执行。 |
| perf-958 组合兼容与回执回退 | change-code-review + product-journey-review，/root/review，patch + 集成 | pass | 5de4ed59b..45cfec299 只改 notifications.rs。两版真实宿主均通过，受控 401 的授权轮换和后续复用符合 perf-958，no spec delta。 |

## Findings 与关闭

- B-R1，High，CONFIRMED。首次 full 返回 Changes Requested。解散群的历史参与记录仍有未读，迟到回执曾使桌面角标从 0 变 1。首次独立审查与实施者均以真实 HTTP / WS 重现。
- accepted。797553d2c 在接收者批读核对解散状态，回执不再汇总解散群，保留历史和确认。notification-parity.test.ts 覆盖实时及混合重放。独立 closure 重跑解散后确认、断线后迟到回执与活跃群新消息，分别保持 0 和 1，未多发同步。复审 Approved，无存活问题。

### B-R2 组合构建与回执回退

- CONFIRMED，旧版 5de4ed59b 与 perf-958 的 70a888528 均基于 de5964070。git merge-tree 自动生成 7ad257299，但编译复现 E0308。额外的回执回退调用传入不可变令牌，与另一单元的 401 轮换需要可变令牌冲突。
- accepted。45cfec299 仅在共用同步分支内优先处理有效增量，其余回执与成员变化复用既有同步调用。两方向 git merge-tree --write-tree 都得到 8dc6f8a3b86459864a6ab8c5dc5a75649fa90635，未合入 perf-958 提交。仅取该树相关包的临时快照做组合验证，未修改其他单元。
- 独立 patch 复审 Approved。单独和组合均构建通过，cargo test --locked --lib 各 66 项通过、2 项默认忽略，含 8 项通知测试。另跑两版 im_auth 对真实 IM，组合 IM 5 文件 21 项均通过。独立重跑两套 macOS 无窗口宿主与回环 IM，20 个有效回执零额外同步，重复游标无效，无提示、错会话和缺计数各同步一次。解散后迟到确认维持 0，重连只计活跃群 1 条。组合版受控注入 401 后仅轮换一次、重试一次，下一帧回退复用新授权。未等待令牌自然过期，未做 Windows 本机验证。

## 流程收口

- 重要目标和关键设计覆盖见上表与实测。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对为 no spec delta。
- 两次复审以 44a66d2aa..797553d2c 和 5de4ed59b..45cfec299 为修订范围，未涉及的实现与测试结论保留。归档与文字归集不改变运行行为。
- 关键旅程录屏不适用。既有旅程与界面不变，以真实操作、请求与原生截图核对结果。
- 隔离回环服务、浏览器和专用模拟器按本轮标识回收，未操作用户服务。保留开发工作树至 PR 审阅。
- 仅交付 develop 的独立 Draft PR，远端检查结果随交付报告。不合并、部署或发布。
