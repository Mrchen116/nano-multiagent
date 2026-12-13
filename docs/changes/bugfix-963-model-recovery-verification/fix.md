# bugfix-963 模型异常收尾与记忆提交恢复

## Relations

- Related: bugfix-755, bugfix-767, feat-759

## 原始报告

> develop 82e605000 的 GitHub run 49130296820 attempt 1 job 151136323291 model-connection-retry.test.ts:183 stalled 最后普通异常未及时读到终态，原 SHA 重跑通过。另在本机 Node24 单跑文件 Dreaming 行322连续三次 failed 非 completed，隔离事件看见 memory git commit exit 128 末尾 line config（调查环境传递，勿打印秘密或修改全局 git），/tmp/crewden-82e605-retry.log。分开定因，核查实际用户和测试的差异，验证失败/重连不重复、任务能收尾和记忆正常。证据确定后最小修复，不直接放宽超时掩盖。无需接管 #721 或改变产品策略。若只属测试或环境也如实说明。

## 现象 / 复现

在 82e605000、macOS、Node 24.22.1、隔离工作区和真实 DSH 子进程上运行 model-connection-retry.test.ts，模型为回环 HTTP 服务。

1. [原 CI](https://github.com/Mrchen116/nano-multiagent/actions/runs/49130296820/job/151136323291) 的 stalled 场景读到 undefined。给普通 upstream_http_error 的两次响应各延后 575 ms，两次请求均已发出，稳定触发同一行断言。原日志不足以区分当时是缺少结束标志、普通 502 还是具体耗时来源。
2. 给启动进程注入一组有效的 GIT_CONFIG_COUNT、GIT_CONFIG_KEY_0、GIT_CONFIG_VALUE_0（仅 nano.fixture 测试项）。工具报告 missing config key GIT_CONFIG_KEY_0，记忆整理 failed。移除整组，重连前已可查到 recovery 提交。并行实验下，干净组另一次在等待取消场景的子请求出现时触发第 328 行超时。

## 根因

- 9b9d789dc6 的测试在 session.submit 接纳后即用 Vitest 默认 1 秒轮询整个普通失败流程。排队、两次真实 HTTP、重试、持久化都占用这 1 秒。取消场景同样把子请求启动当作短时间内必然完成。原 CI 同 SHA 重跑通过，只能确认测试存在时间假设，无法反推线上任务丢失。
- d92c05e1b 覆盖了 Dreaming 原步骤重连。RuntimeClient 将启动环境传给 DSH，锁定版 dsh-subprocess 0.2.2-rc.5 的 scrubbedParentEnv 按名称过滤 KEY，留下计数和值。Git 解析残缺配置退出 128，连 git add 都无法完成。直接运行完整配置的 Git 正常。这个条件在注入临时 Git 配置的启动环境中可触发，普通干净安装没有这组变量时不触发。没有证据表明用户的生产进程带有这些变量。
- [Gateway 契约](../../specs/gateway/agent-capabilities.md#scenario-模型连接恢复后继续原轮次) 与 #755、#767 要求保留原轮次、已完成工具和取消能力，普通错误仍有界。#759 要求 Agent 自己提交、宿主验收记忆仓。保持这些语义，不动 DSH 上游、模型策略、全局 Git 或用户数据。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| M1-fix | Git 配置组是否完整隔离，普通错误是否确实收尾，重连、取消与记忆提交是否仍不重复，契约是否一致 | change-code-review | 独立复查启动边界与真实 DSH 测试，复核延迟 502、配置对照、回退和记忆持久化 |

**关键旅程录屏** 本次故障在进程环境与测试时序，界面无可复现的独立步骤。使用 RPC、工具事件和 Git 记录。
