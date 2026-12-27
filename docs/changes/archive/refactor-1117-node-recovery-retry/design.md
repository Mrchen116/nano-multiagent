# refactor-1117 · Node 就绪恢复的有界重试设计

> 对齐 [motivation.md](motivation.md) v1，执行基线 97cd4ebba。

## Changelog

## 现状分析

### 涉及范围

Node 的 main.ts 先绑定运行时与 Relay 的回调，再启动连接。relay-session.ts 在某次注册 ready 时立即恢复，失败后在同一注册上再次尝试，持有初始快照已生效的标志。runtime-recovery.ts 收到来自注册、分区或模型依赖的恢复请求后，按键和代次保留一次恢复记录，在微任务中准入。两处均用不阻止进程退出的单次定时器，1 秒起步、逐次翻倍至 30 秒。等待上限和单个任务的排队数量有界，重试总次数不设限。

### 既有约束

仅更改 apps/node/src/{relay-session,runtime-recovery,recovery-retry}.ts 及 apps/node/tests 的相关用例。遵守 SPEC.md 和运行时依赖契约。保留包出口、协议、诊断、独立路由、存储与关闭顺序。手写生产文件目标 ≤800 行，新增测试各 <400 行，不改 CI 及超时。

### 可复用能力

- 保留现有 NodeAgentLifecycle、startWorkWithPendingDeletions、RuntimePartitions、admitted 和恢复任务集合。复用 Node 的 setTimeout、clearTimeout 与 unref。现有 event-plugin-host 以进程崩溃和可配置间隔表为单位，platform-io 的文件重命名有固定预算，均不适合这两个等待点。
- Channels 负责带抖动的网络退避、鉴权撤销、能力不足、ACK 和未发或结果未知的结算。PA 的 WorkSync 负责 HTTP 错误分类、Retry-After、短宽限、二分确认与隔离、暂停和连续游标，不能以连接恢复清除暂停或伪造确认。保持非 LAN 瞬断下 HTTP 和实时进度的既有差异。Rust/iOS 监督和 DSH 崩溃预算均不介入。

### 相关历史

#906 拆出了两处 Node 恢复，#904 调整 IM 注册与回执归属，#869 保留待删协调和 403 处置。原有“统一熔断”建议会误把暂时无法恢复当作永久失败。保持各自的故障判断和执行入口，只合并相同的等待机制。

## 架构总览

一个 RecoveryRetry 实例只对应一代注册或一个恢复键的一代。实例拥有下一次等待长度和可选的一个定时器。没有全局注册表、额外队列、共享可变单例或业务错误分类。原登记表仍在 runtime-recovery，当前注册仍由 Relay 判定。

## 关键决策

1. **共享等待与取消。** 单独共享数值仍需两个调用点自行保存、释放和 unref 计时器。两处等待、去重和取消规则相同，可同时收拢。保持业务层已有的立即执行、微任务、错误上报和多次 await 间有效性检查。
2. **隔离每个代次。** 同一实例待触发时重复安排只保留第一个等待，不消耗退避。下次等待为 1、2、4、8、16、30、30… 秒。新代次用新实例重置为 1 秒。超时前释放等待槽以允许本次失败继续安排，成功后由调用方停止安排。
3. **只取消等待。** cancel 清除计时器，不接管已受理的异步任务。当前性仍由业务所有者判断。停机先置 stopping，再 cancelRecovery、cancelTimers，断连和关闭运行时，维持原时点调用 settle 等待已受理的恢复。不能把注册恢复塞进 admitted 或为更新暂停整条注册初始化。

## 接口与数据流

- recovery-retry.ts 提供内部类 RecoveryRetry。schedule(run) 安排单次非保活回调，仅新建等待时推进退避。cancel() 可重复调用，释放待执行回调。无自启动、异常消费或 Promise 重试循环。
- relay-session.ts 每次状态变化先取消上次等待。ready 且存在 registration 时创建本次私有实例，首轮仍 await recover()。保留 stopping、ready 和注册对象检查，以及 initialized、预热分区快照和 lifecycleSync。先同步生命周期并启动运行时，再按待删条件允许 Work，已初始化后 connected(true) 失败重试不重新触发上传。只在同一有效注册失败后通过本地实例 schedule，旧异步回调不借用新代次计时器。
- runtime-recovery.ts 在 ReadyRecovery 项内持有私有实例，换代先取消旧等待，同键同代含已完成项继续去重。run 在执行前及失败后检查当前性与 Map 项身份。更新期间记录 resume 而不排新计时器，解除时原时点续跑，沿用已有退避。保留 admitted、finally 移除在途任务与 Promise.allSettled。按 Agent、分区、注册和模型依赖的业务恢复顺序不变。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | platform-exempt | 原节点在线和消息接口不变，由真实 IM 重连观察 |
| Desktop (macOS) | platform-exempt | 沿用本机宿主退出与更新屏障，核对关停及非保活计时器 |
| Desktop (Windows) | platform-exempt | 原监督管道与关闭顺序不变，沿用平台 CI |
| iOS | platform-exempt | 无系统任务、协议或展示变更，核对客户端契约 |
| Node (macOS / Windows / Linux) | shared | 共用 Node 原生计时器与生产装配，受控时序和实际 IM 进程回归 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| Node 恢复 | 调度边界是否最小，是否仍有多个等待、旧代次重开上传、更新和停机绕行、误伤健康记录 | 独立 change-design-reviewer 设计审查。实施后同组 change-code-review 和 product-journey-review | 从 main 的真实生产挂载追两类恢复，核查间隔、隔离和反例，读取受审树实际 IM、Node 和 DSH 运行原件。见 Runbook 与 M1-recovery 的验收索引 |

不录关键旅程。内部等待机制重构，无界面、操作或成功失败语义改变。无原型需求。用户入口和跨进程恢复仍要实际执行。

## 契约层增量 (delta-spec)

- docs/specs/gateway/service-lifecycle.md 与 relay-protocol.md 为 no spec delta。暂时中断可恢复、撤权终止、投递与生命周期边界不变。
- docs/specs/im/gateway-relay.md 与 agent-work.md 为 no spec delta。回执、权限、待删及记录上传语义不变。无模型信息选择、注入时点、工具定义、随包技能或共享 PA/评测装配变化。

## 风险与回退

以两个调用点的原生回调测试验证首次时点、取消与恢复。通过临时错误变体确认测试确实拒绝超上限、跨代或无法继续安排的实现。发现偏差整体回退单一实现提交，再跑同一批次。预先记录的 #906 关键套件 14 项基线失败继续保留，不能将其算作通过。

## 一次性部署迁移

无。

## Runbook for Reviewer

使用独立工作树，执行 python3 scripts/dev_host.py check。使用 Node 24.22.1、pnpm 11.7.0、Python 3.11+ 与项目开发虚拟环境。限制并行，复用锁定依赖。验收用测试临时仓、动态回环端口、独立身份与 SQLite，受控 provider，无生产、外部渠道或付费操作。无需要手工常驻的服务。真实 IM + Gateway 由下列命令的 fixture 按 scripts/e2e-up.sh 和 scripts/e2e-down.sh 隔离起停，保留原始运行目录与日志至独立审查结束，核对 PID、端口回收。

```bash
pnpm install --frozen-lockfile
npm --prefix src/IM/frontend ci
pnpm build
pnpm exec vitest run --maxWorkers=1 apps/node/tests/{recovery-retry,relay-session,agent-lifecycle,personal-runtime-recovery,lifecycle,global-relay-scale}.test.ts
pnpm exec vitest run --maxWorkers=1 packages/channels/tests/web-relay.test.ts packages/personal-assistant/tests/work-sync*.test.ts apps/im-server/tests/e2e/{work-registration-recovery,node-rpc-release}.test.ts
scripts/e2e-critical.sh -k 'gateway_recovers or orphan_receipt'
pnpm typecheck
pnpm inventory:contracts --json
pnpm check:client-contracts
pnpm check:ios-runtime
GITHUB_BASE_REF=develop python -m pytest -q tests/contract/test_{runtime_dependency_contract,test_naming_and_size_contract}.py
```

计时测量使用假钟和真实回调，精确推进到每次期限前后，观察独立键、首次微任务、更新暂停后恢复、换代和停机，包含在途任务延后拒绝。对照已有 Channels 撤权与长期重连、WorkSync 持续和瞬时 403、畸形记录、正常 ACK 与同批健康记录。真实线路覆盖 IM 重启、Gateway 先启动以及孤儿回执重启收敛。远端运行适用的完整 CI，明确与本机实测的边界。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-recovery | 一代恢复只拥有一个等待 | 无 | 1 | Node recovery-retry、relay-session、runtime-recovery 与相应测试 | [reviewer] 短断后电脑和已受理工作恢复，助手独立，停止、撤权和记录隔离语义保留。[worker] 两处等待采用同一最小原语，首轮时点、封顶后成功、去重、代次隔离、更新和停止顺序通过测试及反例验证。保留实际 IM 与 Node 重新注册、回执和库存证据。 |
