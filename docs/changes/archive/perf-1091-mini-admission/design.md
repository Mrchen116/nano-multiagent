# perf-1091 Mini iOS 有界候补

对应 motivation.md v1。

## Changelog

## 现状分析

### 涉及范围
ci.yml 的 ios-mini 轮询本人 commit status，ios-test 消费路由。scripts/mini_ios/controller.py 空闲才轮询，execute 同步阻塞，领取要求 job 年龄 <35 秒，Action 在 50 秒后放弃。worker.py 单实例执行 run.sh，退出 75 或资源保护统一为 cloud。
### 既有约束
保留 owner 同仓、workflow、PR、head、merge、attempt 与 job 复核，独立账号、沙箱、低优先级、两路编译、CPU/内存/磁盘/生产探针及现有超时。禁止下载策略变化或部署。
### 可复用能力
复用原 nonce 文件信箱、current、services_ok 与只读 statuses 等待。run.sh 现有 mark 阶段额外写工作目录，阶段只用于诊断和决定是否值得等，绝不决定通过或回退。
### 相关历史
沿用 perf-1016 的信任边界及后续输入缓存。#879 的并发仅提供时序，#878 实际未成功获取源码。

## 架构总览

单个执行线程独占原 execute（含生产保护和结果上报），主循环继续发现候选。只存一张内存候补票，按 started_at、job id 从可见的合格作业选最老者，保留至领取、失效或到期。保留最近 30 runs 的发现范围。空闲时优先复核候补，再接新单。主循环异常不得中断正在执行的保护。

## 关键决策

- **健康且下载已完成才等。** worker 在当前 nonce 下通过活动资源检查且 CPU 未过忙时写忙时间戳。控制器要求新鲜（≤15 秒）、未停止、生产健康、执行未结束。旧 worker、离线、下载卡住或无票都沿用短窗口。票已发出后若失去健康或结束后迟迟未 ready，给 30 秒交接宽限，然后主动通知走云端。控制器断开受总上限约束。
- **版本协商限于新步骤。** job 名称不改，旧控制器仍可领取。仅含新等待步骤的任务可收到 busy 和细分 cloud 原因。旧 Action 只接旧三类终态和短窗口。新 worker 仍写原 nonce 终态，原因另存白名单旁路，旧回执仍可识别。
- **显式重跑上游。** [GitHub job 重跑](https://docs.github.com/en/rest/actions/workflow-runs#re-run-a-job-from-a-workflow-run)包含依赖该 job 的下游。输出说明与 testing.md 指向 gh run rerun --job 的 Mini databaseId，限定已排查的环境故障，重核 attempt、merge 与下游，不自动重跑或清除失败。--failed 不保证重跑成功的上游。

## 接口与数据流

新调度只在作业年龄 <35 秒时发 busy 或首次 claimed，候补只在 <220 秒时可转 claimed。复核 current、ready、services_ok 后临发再检查年龄。按现有 run/attempt/merge 上下文查询 owner 回执，busy 将等待线从 50 提到 240 秒（轮询有尾差），截止读失败阻断，claim 后只认可信终态，失联失败。job 26 分钟涵盖等待、19 分钟执行及通信余量。明确 cloud 才允许执行期回退，worker 保护时复核已退出结果，fail 不能靠原因改写。原因区分 admission、资源/生产保护、下载、安装、解析、启动等，旧信号标记未知；不上传原始日志。候补与发现失败不能重试已领取任务，过期、取消、换版不复用票。

## 五端对齐矩阵

| 平台 | 处置方式 | 理由与验证投影 |
|---|---|---|
| Web | platform-exempt | 仅 CI 调度，无 Web 改动 |
| Desktop (macOS) | platform-exempt | 桌面测试不变 |
| Desktop (Windows) | platform-exempt | Windows 流程不变 |
| iOS | platform-exempt | 仅测试地点与等待，核对原测试命令 |
| Node (macOS / Windows / Linux) | platform-exempt | 无运行时修改 |

## 本次审查安排

| 编组 | 问题 | 能力 | 证据 |
|---|---|---|---|
| 调度 | 时限、身份、保护、失败和重跑是否可信 | change-code-review 实施后 | 独立复核历史 jobs/status、受控控制器与实际 workflow 脚本、worker 保护反例、CI 接线 |

无产品界面、模型信息、交付载体或用户旅程变化，不录屏。

## 契约层增量 (delta-spec)

no spec delta，仅更新 testing.md 开发约定，无产品契约或随包技能变化。

## 风险与回退

额外 GitHub API 请求限于健康执行且有空位，沿用 seen 去重。旧版本无增益，失败时保留原开关。候补跨控制器重启不恢复，等待有界。

## 一次性部署迁移

无。未来另行授权后才在空闲期更新可信安装件。

## Runbook for Reviewer

不启停线上常驻服务。隔离执行 python -m pytest tests/contract/test_mini_ios*.py tests/contract/test_ci_change_scope_contract.py，实际 Action shell 使用合成 gh 与时钟，结合历史 GitHub jobs/status 或留存 JSON。需要 bash、jq 和 Python 测试环境。归档后由本分支 PR 观察现有线上版本兼容性，不以线上安装新版本为本次目标。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-ios | 调度 | 无 | 单组 | mini_ios、ci.yml 调度、专用测试、testing.md | [reviewer] 对照 motivation 全场景与失败保真 [worker] 回放历史、159 秒健康与下载对照、过期/抢占/旧版/保护/失联/终态反例、静态检查 |
