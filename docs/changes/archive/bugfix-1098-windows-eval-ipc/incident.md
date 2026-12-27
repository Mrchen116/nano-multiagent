# bugfix-1098 Windows 离线评测控制与 Worker 启动失败

## Relations

- Related: [Windows 全量后端第一次带原生 helper 的运行](https://github.com/Mrchen116/nano-multiagent/actions/runs/51091637783)

## 原始报告

“注意不要削弱CI的保障”。交接要求“修你已定位的 Windows 评测 IPC、逻辑时钟和 Python 启动 19 类用例”“隔离与可靠清理，保留现有安全和真实往返保证”。

## 现象与复现

运行 ba55d3c04，Windows 2025、Node 24.22.1、Python 3.12，已构建真实 GatewayHost。按 Vitest 的失败用例逐项归并：

| 分片 | 相关用例 |
|---|---|
| 1 | pa-eval-rig 2 个 EPIPE。另一个原有超时不算在 19 内 |
| 2 | logical-clock 监听失败，dolphinbench-approval 和 eval-sandbox-tool-visibility 各 1 个断流 |
| 3 | dolphinbench-evaluation 3、evaluation-halo-rollover 1、halo-runtime-e2e 1、evaluation-worker-wire 2 |
| 4 | prospective/service 的 schedule.delete 1 |
| 6 | evaluation-runtime 6 |

## 影响范围

离线评测可能在运行前中断。控制面用于内部评测和显式启用的 E2E 时钟。没有证据表明生产对话或评分逻辑有问题。仅修这些入口与必要客户端，不改其余专项、常驻 CI、生产配置或发布流程。

## 根因分析（RCA）

分片 3 job 157762927069 的控制端监听普通文件路径报 EACCES，客户端 ENOENT，分片 6 job 157762927076 的 memory 控制端同样报 EACCES。逻辑时钟把 Unix 路径传给 Windows 的 Node net，Python 还按 AF_UNIX 连接。其余 RPC 断流需逐名复测确认。两项 Python 真实 Worker 在 Popen 直接启动 pnpm 时 WinError 2，相关超时及回收分支还依赖 Unix select 与进程组。

## 修复方向

绑定与连接使用相同平台地址和隔离身份，错误要能定位并回收。Python 直接启动受控的本仓 TypeScript 评测服务，保留真实 stdio。

### Requirement: 各评测实例仅接受本实例控制
#### Scenario: 并行、错误接入与关闭
- **WHEN** 运行 Memory、HALO、DolphinBench 和共享 PA rig，并发接入或关闭
- **THEN** 正确控制端完成真实 RPC，错误身份不能派发，退出释放监听及连接。保留历史、预算、工具隔离与回滚断言。

### Requirement: 逻辑时钟受限且跨语言可用
#### Scenario: 读写与拒绝
- **WHEN** 隔离节点明确启用控制，Node 与 Python 在同一地址调用
- **THEN** 状态一致，拒绝倒退，按序推进与等待空闲。公网模式拒绝启动，未配置不启用。退出清除自有入口。

### Requirement: 评测 Worker 可靠启动和停止
#### Scenario: 标准流往返
- **WHEN** Python 调用真实 HALO 和 DolphinBench 服务或等候超时
- **THEN** 成功请求的编号、响应内容与原协议一致，超时和关闭不会无限等待或遗留本次进程。
