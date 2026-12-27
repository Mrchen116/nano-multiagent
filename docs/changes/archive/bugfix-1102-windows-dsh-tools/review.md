# bugfix-1102 Windows DSH 目录、插件与文件审批

## 范围与版本

- executed_base: `c8498c97bbd232bb15beb999bc81c227f8f8c54b`
- validated_at: `2e365c0312d4aaad4aa0ac720c7614a6baf48b12`
- 依据 [incident](incident.md) 与 [design](design.md) 的 M1。实际修改两个 DSH 入口和 12 个测试，评测可见性作为第 13 个文件原样验收。

## 证据链

[首次六片](https://github.com/Mrchen116/nano-multiagent/actions/runs/51091637783) 与[第二次六片](https://github.com/Mrchen116/nano-multiagent/actions/runs/51112347408) 按测试全名匹配。指定范围第二次共 24 项失败，23 项重复，新增同子会话重启 1 项。下列均使用 windows-2025，只在本分支临时取证，未运行整套六片。

| 运行及版本 | 覆盖 | 观察 |
|---|---|---|
| [本分支首轮](https://github.com/Mrchen116/nano-multiagent/actions/runs/51120637556/job/157865004248) 26496cc09 | 13 文件，2 workers | 62/65，退出 1。普通写入被判 classifier_block。相同 AGENTS.md 同时从 DSH_HOME 和项目根加载。评测控制通道中断。 |
| [短名对照](https://github.com/Mrchen116/nano-multiagent/actions/runs/51121633663/job/157868503427) 6445e33bb + #891 | 4 文件含相邻 apply-patch-approval | 16/16。原 CC 对短名绑定和完整有效目录的普通相对文件误拒，修复后可写，越界与保护路径前后均拒绝。真实下游拒绝和链接验证通过。 |
| [默认并发](https://github.com/Mrchen116/nano-multiagent/actions/runs/51122812222/job/157872642546) 958156a4f + #891 | 13 文件 | 原 24/24，整体 64/65，退出 1。私有 PA 单次启动场景达到 15s 上限。多工作区启动加恢复实测 46.0s，四次子会话启动 42.2s，模型策略两次启动最长 30.1s。 |
| [完整复验](https://github.com/Mrchen116/nano-multiagent/actions/runs/51124987444/job/157880269235) b86953907 + #891 | 默认并发，组合树 73c0073f0 | 13 文件 65/65。按原始全名逐项匹配 24/24，另 41/41。 |
| [独立冷启动压力复验](https://github.com/Mrchen116/nano-multiagent/actions/runs/51125162889/job/157880884865) 9ef0d5964 | 不组合，默认并发，3 文件 | 12/13，退出 1。多工作区首次启动 29.3s，第二次启动尚未完成即到 50s。PA 启动 6659ms、建立会话 8941ms、查询 26ms、清理 61ms。模型策略最高 33.3s，子会话重启 59.1s。 |
| [冷启动再测](https://github.com/Mrchen116/nano-multiagent/actions/runs/51126710760/job/157886312469) 2f242e463 | 不组合，默认并发，3 文件 | 12/13，退出 1。多工作区完成，model-policy 进入 legacy 前在插件仍 applying 时结束轮询。 |
| [三文件末次复验](https://github.com/Mrchen116/nano-multiagent/actions/runs/51127657724/job/157889634063) 78f1b307a | 不组合，默认并发，3 文件 | 13/13。PA 启动 4127ms、会话 5306ms、查询 17ms、清理 40ms。覆盖 65 项通过后所有变更的文件，不将补测叠加到原分母。 |

组合均只在 Windows 临时工作区合成 [#891](https://github.com/Mrchen116/nano-multiagent/pull/891) 的 `b0885ac58`，解决评测控制通道，独立 PR 不包含该代码。原沙箱仍验证 HALO、DolphinBench、Memory answer 的实际请求隐藏 external_credential 和 dynamic_mcp，另验生产固定工具存在。未验证全量 Windows 分片、生产节点或外部模型。

## 审查结果

| 问题 | 能力与执行者 | 判断 | 证据与限制 |
|---|---|---|---|
| S1 工具目录和空选择 | change-code-review 独立 review | pass | 按平台断言唯一的 pwsh 或 bash，Global 和 PA 真实执行、核对输出，子会话 wire 与 perf 目录保留原有工具和预算。Windows ACL Skill 核对来源和 provider。 |
| S2 审批 | change-code-review 独立 review | pass | 短名对照见上。保留绑定根、有效目录和真实目标检查，跨盘绝对 relative 结果拒绝。两个指令域分开建文件，分别恰好一次，保留拒绝重采样、沙箱、子会话更新和下游拒绝。本机独立复跑 CC、补丁和插件 3 文件 5/5。 |
| S3 诊断与重试 | agent-context-review 独立 review | pass | 亲读 26496cc09 的 interaction 1–4.request.json、对应 reply、install/retry.events.json 与 probe.mjs。独立模型通过本机 llm/stream 文件桥读取原始请求，调用 plugin_manager，识别 echo/tool.mjs:1:7 的模板错误。夹具修复源后重试，模型区分 restart-required 与已激活。重启真实使用由 workspace-tools 另验。既有 warnings 与 diagnostic 重复栈仍存在。 |
| S3 请求、恢复和沙箱 | change-code-review 独立 review | pass | 保留三种实际 HTTP 换窗与 Skill 整文、四种 effort/Skill 组合、插件错误和恢复、受控评测与生产工具隔离。 |
| 实施者本机 | macOS Node 24.22.1 | pass | 13 文件 65/65，另验改动的三个文件。编译、类型检查、生成客户端与 iOS runtime、inventory（54 条请求无遗漏）、Python 架构和命名等 23 项、五端检查和文档通过。 |
| 最终契约 | change-code-review 独立 review | no spec delta | gateway/tool-approval 与 agent-capabilities 已覆盖。工具参数、随包 Skill、权限策略、协议、离线装配和交付载体不变。 |

## Findings 与关闭

首轮 2dc4d562e 独立审查要求修改。

- R1-1 盘根与 UNC 共享根出现双分隔符。b86953907 保留单个原生分隔符，由子路径解析目录 URL。Node 24 以 win32 和 posix 对比 Windows 盘根、UNC 根、POSIX 根及两种带空格路径的真实编码，旧版本漏匹配，修复后全部匹配。未在盘根或真实网络共享执行安装。原模型实验涉及的带空格路径生成相同前缀，保留四轮原件，完整插件恢复用例重新通过。
- R1-2 PA 首次运行超时。分段采集见上，并移除该测试清理时的错误抑制。Windows 仅按实测调整 PA 单次、多个工作区两次、子会话四次与模型策略两次启动的测试外层预算（30/75/80/45 秒）。重启流程、子会话 8 秒期限和工具权限断言保持不变。model-policy 切换 legacy 时仅 Windows 将后台插件的默认轮询限时改为 5 秒，并在 pending 消失后校验无错误与插件禁用状态。其他平台、生产时间和 CI 配置不变。

独立 review 在 2e365c031 上复核前缀失败反例、真实模型轮次所用前缀等价性、七次运行中的相关日志和范围，独立复跑最终三个文件 13/13，R1-1、R1-2 均已关闭。最终结论 Approved。

## 流程收口

- 目标覆盖：S1–S3 与 M1 均已核对。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对：no spec delta
- effective_base: `c65bf39fe45e6076bab12c3e5c589668012b622c`
- effective_through: `61b6cc64498cce228f7e35ea8fb965e69485ebaf`
- 版本有效性：完整复验之后只有三文件测试增量，已单独复验。末次复验至受审提交只移除临时工作流。同步 develop 的 #888 只改 configuration-inspection-deadlines 测试与其归档，无生产、接口或本次测试交集。归档调整文档链接不改变受审方案。
- 交付与范围：无 UI 变化，免录屏。现有 CI 选路覆盖 repo_contracts、backend_tests 和 desktop。未合入或部署。保留 PR worktree，临时实例已回收。
