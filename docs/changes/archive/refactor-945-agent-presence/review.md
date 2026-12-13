# refactor-945 完整输入与 Agent 三态回归

## 范围与版本

- G1 full 独立审查，执行者 code_review。目标见 [motivation](motivation.md) 与 [design](design.md)。
- executed_base: 6ef665a0a
- validated_at: 9ab21c9e9
- 实施差异为 a0497820c..9ab21c9e9。
- effective_base: 6ef665a0a
- effective_through: 9ab21c9e9
- 交付前 fetch 核实目标分支无新增提交，后续仅报告归档和相对链接调整。
- 整体结论: Approved

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 设置目录和宽屏侧栏 | change-code-review，code_review 独立 full | pass | 核实两条查询到 publicAgentsFromContacts 和行组件，复核隔离 IM、Chromium 驱动、原始日志与截图。相同在线异常输入修前两处绿，修后橙黄、恢复绿、离线灰。电脑在线点仍绿。测试库控制状态，未验证真实节点上报。 |
| 联系人、横幅、选择器和补丁 | change-code-review，code_review 独立 full | pass | 复核消费者、PA 空态及权限。既有双头像与设备判断不变。agent-health-ui.test.tsx 验证缺字段保留、显式空值清除。 |
| 类型与反例 | change-code-review，code_review 独立 full | pass | tsc -p tsconfig.app.json --noEmit 通过。独立重放 [五处遗漏](M1-presence/progress.md)，均有预期诊断。旧代码和固定 null 都使两个实际视图用例失败。独立核实共享契约、设置文件分别触发 frontend job。 |
| 审计与行为契约 | change-code-review，code_review 独立 full | no spec delta | [现行三态契约](../../../specs/im/web-chat-ux.md) 已覆盖设置与自动恢复。检查 20 处候选的分类及覆盖边界，未将机械扫描当成完整证明。 |
| 扩大回归 | 主执行者，本地自检 | pass | Node 24.22.1。pnpm build、inventory:contracts、check:client-contracts，Web tsc -b 与 vite build 通过。相关 Web 11 文件 89 例及聊天集成等 4 文件 252 例通过，健康上报与契约 4 文件 18 例通过。People 到公开资料在隔离浏览器均为异常黄点。 |

## Findings 与关闭

无存活 findings。设计阶段 R1-W1 已在 R2 关闭，实施验证见 M1。没有更改网络协议、模型上下文或产品随包技能。

## 流程收口

- 重要目标和关键设计覆盖：完整快照、合法缺省、恢复、设备优先级、横幅和选择器输入、编译与行为反例均有对应证据。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对：no spec delta。9ab21c9e9 后仅归档，受审实现及测试未变。
- 关键旅程录屏：Web 1366×820，6ef665a0a 与 9ab21c9e9 原速对照，仓外证据目录 journeys/refactor-945 的 before-profile、after-profile，随本地交付提供。初次新建页探索因无真实 Gateway 显示节点配置不可用，正式使用同事公开资料页验证同一宽屏组件。
- 测试资源回收：隔离浏览器、IM、临时数据库随每次驱动退出关闭清除。保留录屏与审查材料，开发 worktree 由本任务保留至合入后清理。
- 交付范围：本地提交。未跑全部套件、远端 CI、独立桌面宿主或原生 iOS，未验证模型故障及 WebSocket 实际发送。
