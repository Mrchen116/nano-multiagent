# bugfix-1106 Windows 运行时隔离与真实时钟回归

对齐 incident.md v1

## Changelog

## 现状分析

### 涉及范围
apps/node/tests 的 resident-catalog-and-swr、providers、global-relay-scale，packages/dsh-integration/tests 的 configuration-inspection-prewarm、resident-catalog-isolation、configuration-inspector。只改对应 test.ts 与本单材料。

### 既有约束
基线 720d2fcb8。真实 RuntimeClient、WS、PA、DSH 子进程和本地 HTTP 继续运行。使用已有公开 exports，不改依赖、产品默认值、其他任务或现行 CI。

### 可复用能力
沿用临时 home、回环端口、Vitest、已有真实目录与受控认证探针。按 #882 build-helpers.ps1 原命令编译 GatewayHost 和 DesktopGatewayHost，临时工作流限定本分支 push、contents read、独占 runner 与临时目录。最后移除，仅保留远端运行与证据定位。

### 相关历史
#887 已修复 SIGKILL 路径和回收；#888 的独立初始化期限文件不改。#894 用平台工具名校验，保持同一语义，仅处理这里的常驻目录。

## 架构总览
测试显式区分环境、就绪、被测操作和释放。按原始观察做断言；先在 Windows 定向取证不明确的故障，按实际阶段修订夹具，不用放宽等待代替诊断。

## 关键决策
- **实际身份。** 对插件读到的 cwd 和期望路径均做 realpath，仍严格比较凭据和值缺失，不能只比 basename。Windows 期望 pwsh，其他平台 bash。对 live 初始禁用、并发取样后不变及明确授权后可用采用相同的 shell 身份，检查不泄漏另一种。
- **明确时钟起点。** 在假时间启动前准备配置。用挂起探针进入的信号确定 resident 定时器已经安装，以平台实际预算验证届满前未回、到期明确失败且未调用后备。确保 afterEach 可恢复真实时钟。两项 SWR 验证真实文件缓存、100 ms 返回、单飞和代次，不能只测 mock 次数。
- **保留业务时限。** 用阶段日志区分 Provider 冷初始化、四个会话、实际回环 HTTP、终态与 shutdown。可将无关默认能力初始化从夹具排除或将独立冷启动置于有界 setup，保留同一个真实运行时、四种实际报文与原 20 秒操作上限。Inspector 先有真实执行进程，保留 5 秒检查、6.5 秒拒绝和回收、同 PID 二次读取以及 15 秒操作保护。冷启动若独立准备也须有界，不挪动被测操作。优先消除无关负担。
- **区分 Relay 相关性。** 修正本地服务的心跳确认并观察注册、A 被卡、B 入模和 A 恢复。保留 50 个 Agent、真实历史、30 秒 B 上限、阻塞期间子会话零读取、真实回执和单次读取。核查并排除冷建无关资源和夹具阻塞；如证据指向独立的产品串行或性能问题，不扩大范围或以桩替换，保留 active 报告。
- **反例。** 重放未注册时推进假时钟，或在内存还原错误条件。对路径、工具及阻塞检查做至少一个合法对照与真实错误拒绝，记录历史原始失败和复验分母。Windows 按完整文件执行，不按失败是否消失推断通过。

## 接口与数据流
测试 → 公开 client / PA / channels，或同包生产入口 → 真实子进程、回环 WS 与 HTTP、隔离文件 → 原始终态、内容、身份与耗时断言。无新共享 API。证据只记录合成数据与阶段，不输出真实凭据。

## 五端对齐矩阵

| 平台 | 处置方式 | 影响与验证投影 |
|---|---|---|
| Web | platform-exempt | 无前端或接口变更 |
| Desktop (macOS) | platform-exempt | 不改宿主，底层 POSIX 在本机验 |
| Desktop (Windows) | platform-exempt | 不改宿主，Windows 编译原 helper 并定向验证 |
| iOS | platform-exempt | 无移动实现或共享协议变化 |
| Node (macOS / Windows / Linux) | shared | 同一组运行时测试，本机串行、Windows 定向，Linux 由后端 CI |

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 测试与原始结果 | 是否保留真实输入、隔离和原断言，能否拒绝旧错，未掩盖产品问题 | change-code-review 实施后 | 逐项核对三轮基线、回环与子进程、反例、原始 Windows 运行 SHA 和最终测试 blob、生成契约及适用门禁 |

只调整现有测试，无新增产品旅程、模型输入、随包 Skill、UI 或安装产品，不录屏。

## 契约层增量 (delta-spec)
gateway/agent-capabilities、global-agent 与 relay-protocol 均 no spec delta。常驻隔离、凭据、工具选择和恢复顺序不变。

## 风险与回退
专属定向运行与六片资源竞争不同，不外推全仓。保留失败和未实测范围。回退本单测试即可。

## 一次性部署迁移
无。

## Runbook for Reviewer
无常驻服务。Node 24.22.1，pnpm 11.7.0 冻结安装，构建 @nano/node... 与 @nano/im-server... 后运行 pnpm exec vitest run --maxWorkers=1 --reporter=verbose 及上述六文件。只访问本地模拟服务，fixture 管理生命周期，无需真实业务身份。原始证据 /private/tmp/nano-1106-evidence，三轮源见 incident。

## Milestones
| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 运行时测试 | 无 | A | 上述六文件及临时取证 | [reviewer] 凭据、工具、计时、请求、恢复与隔离不变；[worker] 三轮对照，Windows 与本机完整六文件通过，反例生效，核对生产接线、临时工作流删除、inventory 与归档 |
