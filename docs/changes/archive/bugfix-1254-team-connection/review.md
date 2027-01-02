# bugfix-1254-team-connection 审查

## 范围与版本

- 需求范围为 incident 两项及 design M1。独立审查 code_b，executed_base 为 e5c7f5e80。
- validated_at: 393bca66c
- effective_base 为 e5c7f5e80。
- effective_through: 393bca66c
- 后续只更新规范、归档及打包和更新器两处协议测试期望，目标 develop 未推进。检查覆盖客户端准入、宿主状态证据、旧宿主和侧栏、切换器消费者。
- 结论为 **Approved**。

## 审查结果

| 问题 | 能力与执行者 | 判断 | 证据 |
|---|---|---|---|
| 连接来源、准入、跟随窗口、认证与节点状态 | change-code-review，code_b 独立 | pass | 覆盖桥接 PID、快照就绪、停机回执、团队切换、断线恢复和旧响应。修订后 11 个 Web 测试文件共 88 项通过，Rust 和协议验证见 M1-fix/progress.md。 |
| 窄栏、中英文、选中状态 | frontend-experience-review，code_b 独立 | pass | Windows WebView2 窄侧栏保留圆点和箭头，弹窗完整展示名字。英文与中文一致，绿灰绿与 UI Automation 的已连接、未连接、已连接同步。 |
| 双团队切换、无节点聊天、停止和恢复 | product-journey-review，code_b 独立 | pass | Windows 专用桌面宿主，受管节点停机后状态文件消失，开保活后 PID 更新，ready 与 connected 均为真。原页约 9 秒自动恢复在线，当前团队保持连接。 |
| 既有断线恢复场景 | code_b 独立复核 | retained | 4bba656da 的隔离 IM 断开和恢复截图序列，393bca66c 只变更弹窗后台节点复查，未改实时流与侧栏。 |
| 最终 delta | change-code-review，code_b 独立 | aligned | im/desktop-client 对当前团队和本机节点的独立语义与实现一致。 |

## Findings 与关闭

- R1-C1 确认并关闭。桥接响应不能证明执行运行时已就绪。4bba656da 核对同 PID 生命周期快照，覆盖 PID 不符和未就绪状态。
- R2-C1 确认并关闭。保活开启时初始快照早于后台启动，旧弹窗一直显示未运行。先以回归用例复现，393bca66c 限制窗口内串行复查，关窗、后续操作丢弃旧响应，独立实机重测通过。

- 远端复核发现桌面规范计数和两个打包协议断言未同步。规范计数已更新为 33，Python 打包、Rust 更新器定向用例与协议生成检查通过。code_b 独立补审核对 macOS 16 和 Windows 17，与已审契约一致，保留热更新与安装包分类测试，不改变生产行为。

## 流程收口

- 开放问题：无
- 关键旅程录屏已归集，393bca66c 的 Windows 实机双团队往返、节点停启与自动刷新。macOS 未实机运行，复用共享 Rust 与 Web，未涉及原生文件操作。
- 隔离桌面、节点、测试任务和临时数据已回收。借用的 1253 隔离 IM 由主线统一回收。
- 协议生成要求 macOS 15→16、Windows 16→17，旧宿主跨版本走安装包更新。无数据迁移。
