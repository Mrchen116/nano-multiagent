# bugfix-1126 混合引擎节点的永久删除和空分区启动

## 原始报告与范围
> 要按可证明的历史引擎归属做计划与清理，不能弱化 DSH 所有权/停用证明，混合历史不能仅按当前引擎判断、不能误报已清完，重试幂等，绝不碰其他 Agent、外部 CLI 账号或外部文件。
> 只有 CLI 或空节点时，保留一个 provider 触发 runtime-hosts.ts:188 lazyOrdinaryDsh=false，RuntimePartitions.start 在启动和 Relay 重连后拉起空普通 DSH。

仅恢复 gateway/service-lifecycle.md 已有保证。Windows 实机由上游联验，禁止真实删除、部署和修改依赖或 CI。

## 现象、影响与根因
3823f183c 的隔离 engines.mjs 实验中，ordinary 仅注册 regular，停用的 CLI 目标 cli 被送往该分区，计划报 Unknown ordinary product Agent。未实际删除。Node 用可用性决定两阶段路由，把汇总 ID 混入原生清单，休眠时跳过历史，吞掉 CLI 清理失败，存在漏清及误报风险。现有单引擎测试漏掉交叉组合。
留一个 provider 后，启动、回收、重连的记录为 ordinary 与 cli-main 启动、ordinary 挂起又启动。生产懒启动条件把配置存在当作实际任务。

## Requirement: 按归属安全清理
### Scenario: 删除已停用目标
- WHEN 同机有异引擎邻居或目标切换过引擎
- THEN 清除目标自有历史，保留外部账号和邻居，失败可重试且不宣告成功。

## Requirement: 按需启动
### Scenario: 只有 CLI 或无 Agent
- WHEN 有无 provider 启动或重连
- THEN 无负载时 ordinary 休眠，状态与升级可用，实际模型操作、DSH 任务与清理仍可唤醒。
