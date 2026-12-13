# perf-956 任务读取审查

## 范围与版本

- 目标见 [motivation.md](motivation.md)，完整范围与五端矩阵见 [design.md](design.md)。数据与边界见 [前后测量](M1-task-reads/evidence/measurements.md)。
- executed_base: de596407056989e38535f2e5a9e3de00120bcb22
- validated_at: e46fa81ce63bf953d0a6763f459637d8db7b47a5
- 首轮独立审查 /root/review956，f60098701；修订后由同一审查者复核相关差异。
- effective_base: de596407056989e38535f2e5a9e3de00120bcb22
- effective_through: e46fa81ce63bf953d0a6763f459637d8db7b47a5，之后为测量补记、报告及归档。

整体结论为 Approved。

## 审查结果

| 问题 / 要求 | 能力与执行者 | 判断 | 决定性证据与限制 |
|---|---|---|---|
| 授权、计数、排序、游标、运行观察 | change-code-review，review956 独立 full | pass | 同一事务按会话检查，按原比较语义选页，鉴权在运行观察之前。IM 任务回归含拒绝、重开和在途 RPC。 |
| 十卡与任务页、完整登录和恢复 | product-journey-review，review956 独立 full | pass | Chromium 生产构建，十卡静置 60 秒实收 200 → 20，真实用户流在线单变更 1/1，1001 图 17031 → 63 SQL。 |
| 手机首次打开、转后台、改派 | product-journey-review，review956 独立 full | pass | 独立模拟器 App 与 IM 记录。首次详情读取 2 → 1，前后台和离线标签实测，旧版等待断言限制见 M1。 |
| 失败与撤权后切换 | change-code-review + product-journey-review，review956 独立 closure | pass | 最新正式 Web + 隔离 IM，503 后保留原任务、收起及重试，重试成功显示已完结。撤权后收起，即便普通读取延迟 1.1 秒，私有条目始终零条，另一群任务仍然可见。R1-1 和 R1-2 均已关闭。 |
| 实现和长期契约 | change-code-review，review956 独立 | no spec delta | IM、Gateway 及 iOS 可见信息、访问条件与执行语义不变，不引入迁移。 |

## Findings 与关闭

- R1-1，P1。首次展开后失权，收起时普通焦点缓存可能重新显示私有任务。e46fa81ce 让同筛选只保留一份首屏快照，访问变更清理未激活缓存，并保留追加页失效机制。
- R1-2，P2。首次展开读取 503 会丢失当前行动和收起入口。e46fa81ce 在原查询刷新完整分区，保留已核实内容和重试入口。两项合入 task-panorama 回归。

## 流程收口

- 重要目标和关键设计覆盖：四个用户场景及 M1 性能边界。未独立运行桌面宿主、真机、真实在线节点或多用户未读与回执矩阵。未对生产服务施压。
- 最终 delta 校对：no spec delta，保留当前契约。
- 版本变化后保留依据：末次业务变更只调整 Web 焦点快照和测试；IM、iOS 与卡片合批路径未改，复用原始运行记录。复跑最新 Web 应用与成员旅程。
- 关键旅程录屏：无界面或操作流程变化，性能对照以原始请求和界面观察记录验收。
- 交付范围：独立 Draft PR 到 develop，保留工作树，不含合入、部署或发布。
- 集成检查：远端 develop 仍为 de5964070，无目标分支增量。检查用户流真实系统通知、卡片与任务入口、IM 读权限与 PA 来源约束及节点状态请求；没有写入语义、工具或节点协议变化。
- 回收结果：探针与测试服务已退出，专用模拟器和 DerivedData 已清理。按用户要求保留工作树供 PR 审查。
- 开放问题 / pending / inconclusive：无
