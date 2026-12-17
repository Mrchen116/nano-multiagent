# feat-1003 话题持续承接与原执行者恢复直连审查

## 范围与版本

- [需求](spec.md)两条 Requirement 及六个场景，[设计](design.md) M1 涵盖两个主引擎、运行时、模型上下文、PA 路由与契约。设计独立复审见 [Round 2](design-review.md#round-2)。
- executed_base 为 423fd0205，首轮 validated_at 为 e41ea8802。合入 develop 的来源消息定位变更后，增量 executed_base 为 1fbadf51e。
- validated_at: d9a2aa403ecb86798f371e3826a7892b4829a7db
- effective_base 为 1fbadf51e，effective_through 为 d9a2aa403。至 35f381dd5 仅归并契约、整理审查证据及归档。后续同步见文末。
- 整体结论: Approved

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 一轮结束后仍能接话 | product-journey-review，journey 独立全量及增量 | pass | 初轮 daily Web Growth 话题 c_ixi6xd:78565751 首次追问后直接收到 7d8d97a5，主线另答 a3e57b39。最终版 c_9q9q70:6e29e2b6 询问地点后保持 active，继续接收地点。 |
| 适合时交还 | agent-context-review，code_context 独立全量及增量 | pass | daily 根 69e5722d 的 seq 28–36、40–46 加载 nano-ongoing-work 与 nanoassistant-docs 及其 skills-tools-memory 资料，回复 3cab5214。核对两套提示和实际工具，按事项需要判断，无阶段清单。最终版 Growth 两次均正常交还。 |
| 原话题接续 | product-journey-review，journey 独立复核作者录屏对应现场及自跑 Family | pass | d9a2aa403 的 Growth 两次绑定同一 worker-c5936ec…，恢复后直接追问年龄，de329b10 保留青竹书屋二楼，seq 95 再次交还。Family 话题 7870ac4c 原 worker-bedb46b9… 再接后交付蓝厅稿。 |
| 普通续派与主动收回 | product-journey-review，journey 独立全量 | pass | e41ea8802 的 Growth 话题 e00cf3c3，根 seq 283/284 普通 send 后根仍能发 5b581d8d，指定原话题后由原执行者发 aff70fab，根 seq 352/353 收回后回复 7124759a。 |
| 拒绝越界、忙碌、未读、权限变化与失败恢复 | change-code-review，code_context 独立全量及增量 | pass | thread-delegations-routing、thread-delegated-workers 及 CLI 测试覆盖拒绝、回滚、写锁和工具边界。PA 限主人私聊。独立 CLI 主引擎不能满足必需的非本人出站审批时拒绝恢复，DSH 根托管外部 Worker 沿用原审批。权限分支为定向测试。 |
| 停止和未答回流 | product-journey-review，journey 独立增量 | pass | d9a2aa403 的 Family 根 60d3ace5… seq 61/62、75、80/81、102/103，第二次绑定以 stop_command 结束。两条未答 c9cc359d、85b0aae4 按序回流，根在 f130e499 复述橙色手环和九点签到，未重复交付。首轮根 seq 218/219 核实停止后恢复被拒。 |
| 两套主引擎与工具生命周期 | agent-context-review 与 change-code-review，code_context 独立增量 | pass | 167027510 根 be1c8b21… seq 44、54、62、82 与执行者 3469a664… seq 62–96 见四项工具恢复和再次交还。CLI 经本地受控 ACP 进程验证 MCP 回执、交还撤权及下一轮输入，未用个人外部账号。 |
| develop 增量与平台 | code_context、journey 独立增量 | pass | source.target 仍可操作原话题。最终 Family 根 seq 81 的来源链接在独立 Web 页打开后定位到对应停止确认。未单测 Work 面板点击入口。Node 共享 TypeScript，无新增客户端交互。 |
| 定向回归 | 作者自检 | pass | d9a2aa403 上 Vitest 26 文件 207 例通过，含 IM 话题。Python 依赖、轨迹、客户端、打包和测试规范检查 23 例通过，规范检查按目标分支 develop 比对。pnpm typecheck 通过。合并树另通过 check:client-contracts、inventory:contracts、check:ios-runtime。独立前端两文件 38 例另计。 |

## Findings 与关闭

初轮代码审查 Changes Requested。两项均由原审查者复核关闭。

- P1，PA 话题路由跨绑定迟到。旧附件完成、旧投递失败和旧结束通知可能污染同一对话题与 Worker 的新绑定。cd4e8dcb0 以绑定创建时间隔离。167027510 又复现等待 session.ensure 时交还，消息随后入队却无人收到。d9a2aa403 将待答入队及停止释放前移到首次异步等待前。code_context 复跑会话等待、附件准备及投递失败三条回归，并验证取消和 /stop 各只触发一次停止，journey 补验真实未答回流。已关闭。
- P2，独立 CLI 主引擎交还时尚未结算末轮。cd4e8dcb0 立即撤销话题桥权限，待轮末发送一次含结果、轮次、用量与缺失标记的报告。code_context 核对受控 ACP 过程和管理器用量断言，d9a2aa403 上 PA 与 CLI 三文件 45 例通过。已关闭。既有 DSH 主引擎用量时序未改。

## 流程收口

- 两项目标的判断依据、身份连续性、最小权限、失败与回流已覆盖。无待定问题或未关闭发现。
- 最终 delta 校对为 aligned。首轮保留普通后台与主动收回观察。合入上游后复核来源链接，最后一次宿主时序变化后重跑真实直连、交还、停止与根接手。提示与工具装配未变，保留此前实际加载证据。
- 最终版关键旅程见本机证据目录 nano-evidence/journeys/feat-1003-thread-worker-rebind 的 01-thread-rebind.mp4、02-root-takeover.png 与 README.md。合成身份、真实模型，Web 1440×900 原速约两分钟。
- 两套独占 daily 栈均经 e2e-down 停止，确认四个服务进程退出且 59437、62941 无监听，已清理临时运行数据。
- 原审查阶段完成本地验证。未做跨平台实机或生产部署。

## 交还时机的补充实验

[交还时机配对实验与反例](milestones/M1/evidence/handback-timing.md) 比较 1fbadf51e 与 35f381dd5。内置 Worker 在 12 次应继续合作的测试中，提前交还从 5 次降至 0 次。旧版 5 次均以 waiting 交还，无法据此断言外部 CLI 对 done 的判断已改善。48 次指引回放单列，包含新版在明确由用户接手时保留话题的反例。

## 合入前集成复核

- 原审查后 develop 从 1fbadf51e 推进至 645da22fd，新增 PA 节点管理及 IM 视频收发。组合树 7291d51ad，文档修正至 83b90cc5f。integration_1003 独立执行 change-code-review 增量审查，结论 Approved，契约 aligned。
- 恢复只挂载四项话题工具。DSH、CLI 和宿主的 PA 根身份校验仍限制节点管理。视频仍按非图片附件下载，不向 Worker 提供额外流播放权限。迟到投递、停止和回流沿用绑定代次检查。
- Global 契约保留双方规则。内置工具说明合并时漏掉原句主语，已恢复并独立复核。去掉本次新增三句后，该文件与 645da22fd 全文一致。
- 组合树通过各包构建、类型检查、32 个文件 248 项定向测试及 23 项 Python 检查。工具说明修正后又单跑内置 Skill 同步测试 2 项，通过且不重复计数。未重跑外部 CLI 真实账号或视频实机旅程。
