# chore-1090 Windows 持续回归方案

## Changelog

- M1 接手修订。Windows 夜间后端保留六台并行，每片固定一个 Vitest worker。详见关键决策和 M1 退出标准。接手时 PR 为 5826d2ae5，已同步 develop@a5a3a7d8e，原作者的 R1/R2 与实测记录保留。原审查线程属于另一会话，本轮交新独立 reviewer 核对增量。

## 现状分析

### 涉及范围
基线 d1040208c 的 ci.yml 在 Ubuntu 跑六片，桌面契约仅选测 Windows。ci_change_scope.py 负责路径与累计差异。新增独立 Windows workflow、tests/integration 下探针和选路回归。
### 既有约束
保留归档、原有 Ubuntu 与 PR 的并行度及所有已有检查。默认 main 不接收仅在 develop 放置的 schedule。已有每日 develop workflow_dispatch（Actions 50878625645 等）可直接挂载，不改调度者。
### 可复用能力
复用 desktop-candidate 构建步骤、Windows smoke 的 host-state 和 bootstrap、现有 IM/ws 依赖、GitHub hosted windows-2025 单次虚机。真实发布页有 Crewden-Desktop-Setup-x64.exe 和资产摘要。开发 bundle 指向编译后的 apps/node/lib、IM 和前端。
### 相关历史
bugfix-1075 升级前准入、1077 换址、1078 毒事件、1080 孤儿回合提供反例。#874–879 未合入时允许探针真实判红，保留证据，不放宽断言。

## 架构总览

CI 范围输出增补 windows_smoke，后接独立 Windows 源码 job。每日 develop dispatch 同时调用 Windows 夜间 workflow，后端矩阵和安装回归互不依赖。专属开发分支可临时用 push 入口只触发同一组 Windows jobs 取证，交付删除临时入口。

## 关键决策

- 增量选路覆盖 apps 下 IM、节点、桌面、packages 下 DSH、PA、契约和关联依赖、Windows 构建和探针自身。全量及不确定路径保守运行，其他 scope 不变。
- 只在临时根运行。脚本控制生命周期、超时、进程归属，Windows 强杀前比对本次 PID、父子链或命令行及路径。失败也执行清理，安装和系统级注入限 GitHub 临时 Windows runner。日志只上传合成场景脱敏诊断，不传配置、数据库、身份文件。
- 用真实桌面、IM、Node、执行子进程，仅模型替换为回环随机端口受控服务。源码跳过打包，夜间在有空格的临时路径静默安装当前最新稳定版（相对未发布候选的 N-1，记录 tag 和校验 SHA），实际启动写入旧 SQLite、配置、versions，再覆盖安装本次构建，检查命中新包、原身份、历史与后续回复。
- 仅新增 Windows nightly 后端在原 Ubuntu 的 `pnpm test --shard=${{ matrix.shard }}/6` 后追加 `--maxWorkers=1`。六个独立 windows-2025 作业继续并行，保留完整构建、两种原生 helper、45 分钟作业上限、fail-fast 关闭、测试原有时限和非零退出。禁止路径或标题过滤、额外跳过、失败重试和容错放行。契约测试对照 Ubuntu 原命令、矩阵、工作流入口与失败传播，PR 和 Ubuntu 不携带新参数。
- 同一提交 7923d9639、同镜像的[默认并行](https://github.com/Mrchen116/nano-multiagent/actions/runs/51132986561)与[单 worker](https://github.com/Mrchen116/nano-multiagent/actions/runs/51137476209)均跑 3,018 项，标题、分片、重复次数和 17 个跳过相同。原 21 个外层超时有 18 个通过，3 个仍超时，另有 4 个新超时。失败 32 → 16，墙钟 14:51 → 23:56，最慢作业 23:52。夜间接受这笔时间成本来减少并行争用干扰。不同托管实例各跑一次，不能把净差当作确定收益。两次均失败的用例及后续新报都要追踪。
- 真实执行分开验收。开发取证时先跑最新已合入产品的源码烟测及安装升级，暂不触发后端；未合入修复只允许在独立临时组合上取证。相关修复到位、协调就绪后再运行六片，合入基线更新后以本单最新实现和最新 develop 做最终验收。组合结果不得作为单个 PR 通过证明。留存每个作业原始结论、跳过、未处理异常及失败明细，区分同名不同失败。

## 接口与数据流

1. 独立真实 IM 随机端口，通过本机非回环私网 IPv4 和有效会话验证同源 WS 5 秒内 stream.ready、异源升级前 403，禁止 1008。独立报告，失败仍尝试 Solo。
2. debug crewden-desktop.exe --headless-host --isolated-root 临时根 --dev-repo-root 仓根，明确 CREWDEN_NODE_BIN 并构建 Windows 受管宿主。通过 bootstrap 和桌面客户端 HTTP 入口核对 Solo ready 与节点 online（源码 90 秒），model-setup status 15 秒，保存本地模型并首次查 capabilities，核实返回实时能力。创建 PA，读角色 200，发唯一消息并核对 WS 45 秒内收到目标回复。
3. Stub 确认第二轮请求已挂起才强杀对应 gateway。检查旧状态自愈、PID 更替、重新在线、第二轮曾运行且最终收口、第一轮仍在、第三轮回复。按产品允许路径触发重启。扫描宿主、IM、节点与子进程日志及探针观测，unsupported_message_type、1008、startup_stalled、未处理 -32004、重复 403、夜间异常 400 判红。限时、缺失证据均失败。
4. 夜间对安装后栈增加 IM、节点、执行子进程强杀，用隔离链路制造永久 403 和畸形记录，40 秒延迟、断连恢复和 LAN 地址切换。各故障确认到达目标并检查有界恢复与真实请求，禁止影响 runner 外部网络。自动恢复不受产品支持时按公开重启或换址入口操作，区分恢复手段。注入预期拒绝与意外重试分开。
5. 每个场景输出耗时和断言阶段，依赖失败不伪报其后步骤成功。单测覆盖选路、异常与合法对照，实跑保留 Actions 原始 job 与脱敏 artifact。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | platform-exempt | 不改界面，观察客户端协议 |
| Desktop (macOS) | platform-exempt | 保留现有契约 |
| Desktop (Windows) | platform-exempt | 只测现有源码与安装包 |
| iOS | platform-exempt | 保留原选路 |
| Node (macOS / Windows / Linux) | platform-exempt | 仅新增 Windows 回归 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| A | 能否检出假绿，是否破坏已有 CI，真实安装与跨进程恢复证据是否成立 | change-code-review + product-journey-review 实施后 | 终版 diff、Windows Actions 各 job 原始记录和诊断、测试反例，复核从真实安装器到对话恢复，不涉及模型质量 |

无界面变更，验收对象为 CI 的无头检查结果，不录屏。

## 契约层增量 (delta-spec)

no spec delta。沿用 gateway/service-lifecycle、im/agents-nodes 与 personal-agent 的现有行为，不改变产品、模型输入或随包技能。

## 风险与回退

Windows 原有测试或未合入缺陷可能判红，留下失败证据和 active unit。回退本单新增检查即可，不改原有门禁。

## 一次性部署迁移

无。

## Runbook for Reviewer

无常驻服务。前置为 hosted Windows runner、仓库只读发布资产和当前 checkout，核对 gh release view 资产、job SHA。用 gh run view RUN --log 与 gh run download RUN 检查原始证据。源码构建后 node tests/integration/windows-e2e-smoke.mjs 启动，finally 调用同根 --stop。夜间仅在全新 hosted runner 按工作流运行，检查安装摘要、前后数据和故障恢复阶段。取证入口只发往本单临时分支，核对与正式 workflow_call 的参数、步骤和版本。阶段性单独验证桌面只取原 desktop 作业，避免附带发起未协调的后端六片。交付前需验证完整 nightly 可复用工作流与 CI 正式调用条件。缺任一必要观察记录为未验。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | Windows 回归 | 无 | A | Windows 检查、选路及测试 | [reviewer] 三个 Scenario 有真实 Windows 证据且旧检查保留；[worker] 选路与反例、真实源码与 N-1 升级混沌、最新集成版本的完整 Windows 六片均通过；保留原失败和版本对照，归档后再验 PR 正常 CI |

## M1 故障与观测细则

- 保存模型前记录日志位置。此后从该节点 gateway 日志取 catalog 的 inspection.start，要求非预热、非常驻，按 refresh_id 匹配 inspection.done 成功与包含新模型的能力目录。考虑 IM 主动预取，允许预取完成同次冷检查，不把 HTTP 成功本身当冷启动。慢启动场景在内嵌 IM 入口通过隔离 NODE_OPTIONS preload 实际阻塞 40 秒，要求计时证据和之后同实例 Solo 恢复。
- 在夜间升级后的节点 WorkSync 到本地 IM 的 events 请求定向注入。固定单条 event_id 返回 scope_not_allowed 403；另一次定向破坏单条记录触发格式拒绝。禁止影响其他记录；检查目标单条隔离、403 三次短退避及有界定位、后续不同健康事件被 IM 实际确认，不能以聊天成功代替。只有注入窗口内对应故障的预期诊断从异常扫描区分，超限、后续重试和普通流程仍判红。
