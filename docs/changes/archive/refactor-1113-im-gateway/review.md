# refactor-1113 IM 网关独立验收

## 范围与版本

- executed_base: f37fc36b3be7afbd14012343e6e134e6771dd1c4
- validated_at: 71c9c125d2007afaa3c50786f3b7ac04e7487bb5
- effective_base: f37fc36b3be7afbd14012343e6e134e6771dd1c4
- effective_through: 71c9c125d2007afaa3c50786f3b7ac04e7487bb5
- 需求与设计见 [motivation](motivation.md)、[design](design.md)。执行证据见 [M1 验证记录](M1-gateway/validation.md)。
- 独立审查结论: Approved

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 职责、架构与入口 | change-code-review，gateway_validation，独立 full | pass | 从 server.ts 启动、后挂回调和守护检查沿两条真实路由核对。保留单一集合、连接引用、RPC 与任务写入表，七个模块分别处理连接、投影、注册和业务。确认 642 行核心和最长 538 行的新增模块。 |
| 握手、恢复、授权与资源 | change-code-review，同组独立 full | pass | 双重 Origin、一次来源扣费、先替换后旧 close、注册 ACK 与恢复顺序、过期与逐出、接收人裁剪和恢复窗口均与基线一致。对照真实 WS 及受控资源边界，区别平台时钟与实机。 |
| 任务、回执、迟到与 Work | change-code-review，同组独立 full | pass | 核对事务与后置广播、取消后迟到、失败提示合并、PA 写入与暂停、按原连接匹配的配置迟到和 WorkSync 的设备身份与游标。新增测试覆盖取消和已跳过两个分支。 |
| 双向对账及契约 | change-code-review，同组独立 full | pass | 读取基线和候选库存原件，具体操作与方向集合、路由和 RPC 不变，未登记和线路错误为空。真实分支删除负例、两条 WS 登记和现有坏样例保留，五个测试文件仅增加 205 行。no spec delta。 |
| 使用、重启与工作记录 | product-journey-review，gateway_validation，独立 full 与 closure | pass | 复核实际重连、用量与审批公开入口。独立运行同一新 Global 的创建、两轮公开回复、重启和第三轮回复，核对真实模型请求 11 条前缀及工具、角色连续性。使用本地录制模型，非外部模型实调。 |

## Findings 与关闭

代码审查无存活 findings。首轮旅程为 Blocked (Inconclusive)，作者的创建与重启证据分别来自新 Global 和既有单线程助手。独立审查者保留能力检查超时与未读 Inbox 两次原始记录，使用真实公开入口复验同一新 Global 的连续旅程后确认 closed，原代码判断 retained。原 Python 驱动的旧取票、创建和角色路径仍在仓库中，已单列原始结果及替代证据，不把旧用例标为成功。

## 流程收口

- 同步审查从 5db464017 经 46df09d70 至 f37fc36b3。#902 只改变生产隧道接管及其运维检查，不涉及 IM 网关或对端语义。e773a2605 的实现、库存与真实入口证据对本次受审树继续有效。
- IM 与 Gateway 的现行消费者保证均不变，无需合并长期契约。非 JSON 文本的错误措辞是基线既有偏差，已交主线程独立跟进。无迁移、界面、模型语义或随包技能变化，关键旅程录屏不适用。
- 实施者全量自检和独立判断分开记录。IM 1,029 项首轮通过，7 项超时，原样复测所在文件 9 项通过，见 M1 验证记录。独立审查门禁已关闭，无存活阻塞项。全仓分片及平台检查单独随 PR 跟踪。
- 真实测试由 fixture 独占，已核对本单进程退出。冷构建中断的目录按独立节点身份确认后执行 down。保留本地审查原件供交接，不入仓。保留开发 worktree 至 PR 合入或另有安排，不合入、不发布、不部署。
