# bugfix-1126 Review

## 范围与版本
- validated_at: 7d79dd684，executed_base ed1212871。首轮 14a7f94f8。
- effective_base cfb8f292e，effective_through bff9754ed。结论 Approved。
- 对照 incident.md、design.md 和 gateway/service-lifecycle.md 482–500。设计 R2 通过后变基保留原文，#911 仅改变预览挂载与调度注册顺序。代码审查核对无常驻进程时使用隔离 inspector，组合树运行 fresh-workspace-catalog。收尾同步 #914 仅涉及桌面聊天历史失效重试，未改节点、删除页面、权限与回执，沿用受审证据。

## 审查结果
| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 删除、归属和重放 | change-code-review，独立 code R2 | pass | 真实 NodeStore.reset、CLI ledger、RuntimeClient 复验仅预留绑定只查询 history，重复删除成功，邻居仍可导出，损坏 JSONL 拒绝。agent-deletion-native 与 engine-deletion 覆盖历史证明、重启、双向切换及冲突 |
| 启动、按需唤醒和重连 | change-code-review，独立 code R2 | pass | 生产 hosts 与真实 RuntimeSupervisor 注入初始化失败，普通分区仅一次启动，保持 ready 和 dormant，Relay 重连未重拉。runtime-partitions、model-setup、configuration 验证模型操作、更新、后台工作和配置恢复 |
| 管理入口 | product-journey-review，独立 journey 最终重录 | pass | macOS 隔离 Chromium 1280×800，Web 经 IM 和 Relay 停用并永久删除，双端终态成功。预留绑定与写锁失败不越过清理检查点，释放后同操作重试成功。目标 Home 消失，邻居在线、六个哨兵一致。未用真实账号、模型或 Windows 实机 |
| 需求与契约 | change-code-review，独立 code | no spec delta | 现行服务生命周期保证恢复，仅内部控制 RPC 新增历史核验和停用凭据。客户端及随包模型工具无变化 |
| 实施自检 | 作者，Node 24.22.1 | pass | 相关包编译、12 文件 103 项、16 项架构检查、跨边界清单及生成客户端契约通过。合成 Node 生命周期与真实 DSH 串联，清完原生记录后注入 CLI 失败，重启重试成功，邻居可读 |
| CI 夹具与集成增量 | change-code-review，独立 code 补验 | pass | #912 只去重 WorkspaceOwner 首刷与等价路由发布，未改会话持久层和停用释放。组合树 21a04cf81 的 lifecycle、workspace-owner、原生删除 15 项通过。bff9754ed 增强恢复断言后 lifecycle 11 项通过，不重复累计 |

## Findings 与关闭
- C3，首版 CI 后端分片 4 的旧测试以空节点 PID 模拟子进程崩溃。改用临时 Relay 注册真实 DSH Agent，保留环境、崩溃和 PID 复用断言与原预算。独立复审补强恢复后 PID 必须区别于节点与旧进程，已关闭。
- C1，R1 Changes Requested。纯 CLI 在 /new 后尚无账本的新绑定误判为原生。新增只读 history，核实 header、目录、归属与空绑定，R2 独立复现关闭。
- C2，R1 普通分区可选初始化失败使带 provider 空节点不就绪。区分启动恢复和按需唤醒，失败回休眠，R2 独立故障注入关闭。
- 旧版本未完成的无分引擎凭据清单会安全报错，禁止猜测归属。原页面短暂显示等待节点恢复的提示修前已存在，未改文案。

## 流程收口
- 重要目标和关键设计覆盖：M1-fix 完成。独立设计、代码和管理旅程均通过。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对：no spec delta
- 版本变化后保留 / 补验的判断与依据：见范围与版本，归档只移动文档并记录审查。
- 关键旅程录屏：修前 3823f183c，最终 7d79dd684 正常与写锁重试片段另交 owner。
- 测试资源回收结果：五套隔离栈与临时数据已回收，保留证据与待合入工作树。
- 交付范围与剩余事项：中文 draft PR 到 develop。Windows 实机由上游联验，合入另等调度，不部署。
