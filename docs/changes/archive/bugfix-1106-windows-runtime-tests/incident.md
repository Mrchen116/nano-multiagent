# bugfix-1106 Windows 实际运行时测试的环境与时序

## Relations

- Related: chore-1090、bugfix-1097、bugfix-1099、bugfix-1102

## 原始报告

交接原文「优先解决路径表示、Bash/Pwsh 覆盖和 fake timers 漏信号，验证真实隔离。#894 已处理其他 shell 场景，避免重叠。对照线程将做同输入 --maxWorkers=1 全量，不要全局加预算或放松断言。」

## 澄清记录

仅在指定六文件和本单文档内完成修复。可短期在独立分支临时工作流按 #882 的 helper 命令取证。不得重跑全量 Windows 六片、改现有 CI、跨包访问内部实现、外网调用业务、跳过或吞错。超出测试范围的真实产品问题报告协调。

## 现象与复现

[首轮](https://github.com/Mrchen116/nano-multiagent/actions/runs/51091637783)、[第二轮](https://github.com/Mrchen116/nano-multiagent/actions/runs/51112347408)、[组合](https://github.com/Mrchen116/nano-multiagent/actions/runs/51132986561) 以文件和完整标题对照。最新目标文件 27 项中 19 通过、8 失败。首轮还包含 #887 已修的三项 owner SIGKILL，不算作本次修复。

- 三轮同名六项。resident-catalog-and-swr 的挂起与两项认证刷新连续各 15 秒超时。prewarm 收到 RUNNER~1 与 runneradmin 不等。resident-catalog-isolation 断言未见 bash。global-relay-scale 在 A 子会话受阻时 B 未在 30 秒内进模型。
- 后两轮同名两项。providers 的真实 Anthropic 本地适配测试在 20 秒外层超时，configuration-inspector 的阻塞插件与二次读取场景在 15 秒外层超时。

## 影响范围

Windows 无法稳定判定目录超时、凭据隔离、模型请求和恢复隔离。尚无证据将所有超时归因于同一生产错误。

## 根因分析（RCA）

- CapabilityRequests.catalog 在 mkdir 完成后才安装 residentTimer 并发起 residentCatalog。测试立即拨快 31 秒，可能抢在定时器注册之前，挂起时 finally 未执行会污染后续依靠真实时间的 SWR。需按调用信号与独立运行验证。
- 观察插件记录原始 cwd，断言只将期望侧 realpath。常驻目录对 shell 授权前后写死 POSIX 名称，Windows 实际使用 pwsh。
- 真实 DSH 初始化、所有者插件挂载、外层恢复与四次串行 HTTP 共享各自场景外层上限。原日志仅证明超时，需分阶段取证，不把外层超时等同于 Adapter 或插件超时。
- Relay 的测试 ACK 缺少 node.heartbeat 所需 node_id。首轮 B 的 session.ensure 已返回，后两轮仅见 start，第二轮无错误，最新伴随 Heartbeat failed。缺字段不能解释全部现象，须保留真实双根并追踪阻塞点。

## 修复方向

按真实路径和平台工具验证。让计时开始依赖调用已就绪，独立验证缓存状态。分清冷启动、实际请求、超时与释放，消除测试无关负担，保留真实进程、目录、权限和并发证明。

## 用户侧验收标准

### Requirement: 目录检查和凭据分层
#### Scenario: 常驻目录、刷新与显式授权
- **WHEN** 配置已有和候选工作区，认证状态刷新或检查超时
- **THEN** 凭据仅在目标层可见，常驻 Agent 工具只在显式修改后变化，认证结果不会被过时刷新覆盖，超时不偷偷降级。

### Requirement: 适配请求和隔离恢复
#### Scenario: 慢插件和历史子会话
- **WHEN** 使用四种模型配置发送请求，检查插件卡死，或 A 的旧子会话恢复被挂起
- **THEN** 各 HTTP 请求保留各自参数，阻塞检查有界且原进程可继续读，B 在 A 释放前收到消息并进入模型，A 释放后继续恢复。

## 组合复验补充

[51150599867 分片四](https://github.com/Mrchen116/nano-multiagent/actions/runs/51150599867/job/157969774136) 复现新的 prewarm 外层 25 秒超时，执行至 25,135 ms。原日志没有说明具体阶段。保持同一 Inspector、物理工作区、相对 manifest、写入 .env 前后的凭据分层、两种 fresh 声明、三次启动、无备用进程、关闭及目录清空。分别取证三次加载和清理，保留原检查期限与整个用例的 25 秒上限。
