# perf-958 独立审查与交付范围

## 范围与版本

- 需求见 [motivation](motivation.md)，方案见 [design](design.md)，前后对照和实测边界见 [M1 验证](M1/progress.md)。
- executed_base 与 effective_base 均为 de596407056989e38535f2e5a9e3de00120bcb22。收尾 fetch 核对 origin/develop 未变。
- validated_at: `a71dac5b523fe48ed10d8ea2cbab65bc0e9a5c59`
- effective_through: `a71dac5b523fe48ed10d8ea2cbab65bc0e9a5c59`，最终代码 85a96e06c。其后仅增加本报告并归档。
- 整体结论为 Approved。独立 reviewer /root/review 对首轮 d40efdc64 提出两项阻塞，复审确认均已关闭。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 空闲、补批、在途与代际 | change-code-review，独立全量审查及复审 | pass | 文件库和定时器均测，定向查询复用索引。两种空闲队列均无 SQL。覆盖错节点 ACK、超时、重启、停用及 F1。 |
| 桌面授权和身份隔离 | change-code-review，独立全量审查及复审 | pass | 只在当前会话复用授权，重读角色，过期经宿主串行轮换。账号切换中断旧等待。F2 已关闭。 |
| 实际后台旅程 | product-journey-review，独立原件核验和实测 | pass | 构建宿主与真实 IM 的登录、断线、静音、切换、Webhook 网关帧和 ACK。限流补验收到 40 秒等待指示后变更未读，离线期间 2058 ms 内角标从 2 更新到 3，无额外票据请求。节点对端模拟协议。 |
| 当前契约与生产路径 | change-code-review，独立校对 | no spec delta | 既有 gateway-relay、desktop-client 与 auth-tenancy 保证不变。只改外部投递和通知宿主重连授权，不改变 Agent 输入、任务调度、保活设置、统计与客户端协议。 |
| 回归与构建 | 主执行者实跑，独立复核 | pass | IM build、typecheck，事件源、生命周期、节点连接、团队准入、心跳、主动协调等 8 个测试文件 35 项通过。Desktop 构建、库测试 65 通过 2 默认忽略，另跑 im_auth 对真实 IM 注册登录刷新退出 1 项通过。 |

## Findings 与关闭

1. F1，CRITICAL，CONFIRMED，closed。第 51 条在旧批次停用前已排队，前 50 条不再收到 ACK。首版等到超时才发现释放。修复后有额外积压才查窗口尾部，实测 244 → 15174 → 252 ms。补入 event-delivery.test.ts。
2. F2，CRITICAL，CONFIRMED，closed。握手失败后身份查询单次 503，首版跳过整个恢复周期。改为同轮通过原刷新入口再次校验，实测 2055 → 4068 → 2025 ms。通知测试同时覆盖过期、角色、503 和 429。复审还检查了持续故障期间的校准及恢复。

## 流程收口

- 重要目标和关键设计覆盖完整，Gate 2 与独立复审均 Approved。
- 开放问题 / pending / inconclusive：无
- 最终契约与实现对齐。复审后没有行为变化。
- 无新增界面或视觉旅程，录屏不适用。未实测 Windows 设备、系统弹窗、UI 首绘、真实 Agent 唤醒或长期生产容量。
- 临时宿主及 IM 均已停止，隔离数据库与 Cargo 目标目录已回收。保留专属工作树供 Draft PR 审阅。
- 交付限 develop 的独立 Draft PR 与 CI，不合并、部署或发布。
