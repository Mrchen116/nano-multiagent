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

## 修复

- 296d06db9 在提交前订阅 root 会话，只在收到同一 inputId 的 user/message 及后续 turn/end 后才查一次 session.lookup。5 秒仅用于识别缺失的结束事件，文件及各测试总时限不变。普通错误除终态和一次 normal 重试外，另断言实际 HTTP 请求恰好两次。Dreaming 继续使用原生 Bash 和 Git，取消与普通失败均校验父轮次完成。
- 7b9d222cf 修正首轮审查发现的原生 CLI 环境回归。RuntimeClient 在计算环境恢复数据前，将整组 Git 索引变量标为不传给 DSH 工具。原生 CLI 使用已有恢复通路获得启动进程原值。恢复数据改用 DSH 会从工具环境剔除的 DSH_ 前缀。其他 Git 环境、磁盘配置、重试、记忆验收策略不变，无迁移。
- 扩展原有连接恢复和 local-worker-drivers 两处回归。前者注入有效临时组，实际 Bash 校验恢复变量不可见后执行提交。后者覆盖节点单独重设计数，原生环境中运行 Git 应能读到完整原值。

## 验证

受审代码 7b9d222cf。使用 pnpm 11.7.0 与 Node 24.22.1。工作树下 .tmp/963/ 保留本次脱敏测试记录。基线对照见 baseline-git.log、baseline-502.log。首版回归与复验见 reviewer-git-layering.log 和 reviewer-closure.log。

| 场景 | 观察 |
|---|---|
| model-connection-retry.test.ts，普通 502 两次各延迟 575 ms | final-recovery.log，6/6。用进程级临时 HTTP 探针仅延后 upstream_http_error 的响应结束。关闭连接及挂起连接后，三层原轮次均完成，已交付工具结果各一份，未完成的工具不执行。缺结束标志与普通 502 各两次请求后 error。 |
| Dreaming 断网、取消、服务失败 | 同次真实子进程中，首次断网前已提交。第一轮第二步退避 5、10 秒，恢复后 completed。取消为 aborted，普通服务失败为 error，父轮次均完成。每次重试时用 git log、git show 和 git status 核对 recovery.md，始终只有一次相关提交、一行内容且仓库干净。 |
| 原生 CLI 与工具 | final-cli.log，local-worker-drivers.test.ts 9/9。独立探针覆盖宿主有组、同时有节点局部覆盖和仅节点有组。工具无残留，原生 CLI 仅恢复宿主组。 |
| 架构 | pnpm --filter @nano/dsh-integration... run build 通过，final-contracts.log，test_runtime_dependency_contract.py 16/16。 |

模型响应由本机 HTTP 桩控制，未接入真实外部模型，未实机合盖、部署、制作或发布首发包。没有改变用户可见协议或长期行为契约。

## M1-fix 的 PR 验证补充

[首轮 CI 后端第 1 分片](https://github.com/Mrchen116/nano-multiagent/actions/runs/49137280527/job/151153948176) 在 cli-dreaming-and-rehydration.test.ts:250 读到 idle_warm。ad74c8f63 引入的测试固定等待 150 ms。60 ms 仅触发休眠，hibernateSession 仍需等待驱动、网关关闭和清理完成，之后才写 hibernated。仅在测试命令内把子进程回收用的 ps 延后 160 ms，可复现同一断言（hibernate-ps-red.log）。无法确认该次 runner 慢在哪一步。独立增量审查核对测试是否等到实际休眠，再模拟底层会话丢失并验证重建，禁止变更产品计时和重建策略。

bd60c35ef 使用 Vitest 默认有界 expect.poll 观察 hibernated，保留 60 ms 的休眠触发、会话消失、重建通知与重建结果校验。正常与 ps 延迟 160 ms 的两轮各 2/2 通过，见 hibernate-normal.log 与 hibernate-ps-green.log。另在 7b9d222cf 的扩展验证中，Dreaming、runtime-profile 和 model-fallback-network 共 17 项通过（final-related.log），包括首轮高负载下超过原时限的记忆用例。

## 重新激活 · 引擎环境继承

在 #746 内将原修复升为 Full，保留以上 M1-fix 的根因、验证和既有独立审查。追加范围在合入 D/E 后的 develop eb6b60473 上交付。

### 用户原话

> 我觉得是DSH原本怎么做，我们内置引擎就怎么做，不额外多做。接入外界的agent引擎，则是不干预外界引擎。除非我们自己有想植入的环境变量倒是可以加，但是不用减少原本的。

### 澄清与范围

已确认处理 Codex、Claude Code、Antigravity、自定义 ACP 的探测、主引擎、委派和自动签名，保留节点与引擎显式配置优先级、内置 Git 临时修复及签名隔离。只关心新安装，不新增设置入口，不改变引擎实现、重连或权限策略。仅交付同一 Draft PR。

### 现象与根因

在已交付的 8a2758d6e 中，cli-environment.ts 既按前缀清掉用户变量，又没把最终写入的 DSH_HOME 等纳入恢复。Gateway 初始化还会覆盖同名浏览器配对变量。原生 CLI 直接启动和从内置主引擎委派因此不同。ACP 驱动对所有引擎套用 #788 的 Antigravity 登录与临时目录策略，认证、模型探测另设颜色、更新等选项。签名还有独立的会话隔离。已有测试反而要求抹掉用户变量，遗漏同名覆盖。影响是用户的登录、代理、脚本和临时目录设置可能失效，未确认具体生产事故。

### Requirement: 内置工具和外部引擎按各自启动边界工作

#### Scenario: 原生配置与临时变量同名
- **WHEN** 用户在节点启动前设置普通、SSH、浏览器、Git 及 NANO_、DSH_ 变量，并通过节点及单引擎配置覆盖部分值
- **THEN** 外部引擎各入口读到对应优先级的值，不会继承无关引擎、内置模型和节点内部临时值。内置工具延续 DSH 原生行为及已证实的 Git 修复。

#### Scenario: 自动签名
- **WHEN** 在同一节点生成自动签名
- **THEN** 仍能使用原生登录，隔离主会话和工具，结束后清理签名工作区，任务不需要覆盖的用户变量保持可用。

### 实施和验收

- fb14029ab 保留启动基线，仅在节点注入内部 owner、浏览器路径和 DSH 启动时记录增改项。DSH 预加载阶段取走差量。外部启动按来源和显式覆盖恢复，认证、模型探测、主引擎、工作委派、整理、签名共用。废止原 ACP 驱动的通用环境干预。保留签名临时目录、登录与工具限制。
- 4382c3f28 修正 Windows 同名键及私密多目录命令的错误诊断。be7d5dd68 在折叠空白前先对原值脱敏。归并 [Gateway 规范](../../../specs/gateway/agent-capabilities.md#requirement-节点按引擎和任务保留原生启动环境)，同步 area 计数。无需迁移。
- 同一工作树 .tmp/963/ 保存脱敏回执和可复跑的 entry-check.sh.log、compare-check.sh.log。Node 24.22.1、pnpm 11.7.0。原版 env-before.log 有 7 项失败，env-entry-before.log 显示 6 个子进程继承内部目录，单引擎专属命令未找到。补丁后 env-patch-entry.log 两组本地刷新各启动 7 个实际受控进程，均符合优先级，公开结果与缓存没有私密路径。隔离进程中对完整合成环境做摘要比对，同名值存在与缺失两组，直启和委派均无增删或值差异。
- env-patch-tests.log 在 4382c3f28 运行 18 文件 98 项通过。最后仅诊断脱敏顺序和回归调整，env-whitespace-green.log 在 be7d5dd68 重跑 3 文件 12 项通过。独立失败对照见 [review.md](review.md)。本机使用回环模型和真实受控 CLI 子进程，未动生产配置，未调用外部订阅账号。
