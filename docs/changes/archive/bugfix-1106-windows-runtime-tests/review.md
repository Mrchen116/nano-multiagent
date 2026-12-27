# Windows 运行时隔离与时钟复核

## 首轮范围与版本

- M1 仅指定六个测试和本单。事故三轮、范围、五端矩阵、断言与退出标准见 [incident](incident.md) 和 [design](design.md)。
- 初始基线为 720d2fcb80c7558c064a6827b598bde8630ad2df。
- executed_base: 2c7be55fa66bd7d7116d5c46a245c68bcd59a15b
- validated_at: a9a87283704b0272d2f9b06d10800429e3f5e7fc
- effective_base 为 2c7be55fa，effective_through 为 a9a87283704b0272d2f9b06d10800429e3f5e7fc。同步 #891 和 #894 后基线为 2c7be55fa66bd7d7116d5c46a245c68bcd59a15b。#891 的控制通道只用于评测，真实 Node 未设置 E2E 逻辑时钟，c24930593 重建并验证 2 项 Relay 与 3 项逻辑时钟。#894 对工作区插件错误识别、授权和测试的平台 shell 有交集，重建 integration 后按实际组合版本核查。

- 整体结论为 Approved。独立审查者 /root/audit1106 执行 change-code-review full、组合审查与最终契约校对。

## 审查结果

| 审查项 | 证据与边界 | 判断 |
|---|---|---|
| 原始样本 | 组合 [51132986561](https://github.com/Mrchen116/nano-multiagent/actions/runs/51132986561) 六文件合计 19 过、8 败。临时诊断 [51138564642](https://github.com/Mrchen116/nano-multiagent/actions/runs/51138564642) 因本机发现诊断钩子未正确声明依赖在构建时取消，未计入。修正诊断后 [51139005409](https://github.com/Mrchen116/nano-multiagent/actions/runs/51139005409/job/157929392273) 仅四文件 19 过、4 败，非完整基线。[单 worker 同输入](https://github.com/Mrchen116/nano-multiagent/actions/runs/51137476209) 20 过、7 败，其中 6 项重叠，Relay 失败转到恢复 A 且有心跳错误。原 provider 和阻塞插件通过，新增聊天超时。 | pass |
| 常驻与 SWR | 诊断中拨快 31 秒前后探针调用均为 0。两项后续 SWR 均检测到假时钟。现在等待异步 mkdir 后真实探针信号，平台时限末毫秒前仍无回复，届满必须明确超时且不回退。afterEach 恢复，100 ms、单飞、落盘、代次与实时断言均保留。 | pass |
| 工作区和授权 | 原始 cwd 与真实目录的长短名差异按物理路径复核。三组凭据分层照验。初始无两种 shell，并发后 live 集合不变，授权后仅出现平台相符的一种。内存反例分别让时钟提前走完、路径指向父目录、移除授权，三例都命中对应断言。 | pass |
| 真实进程与请求 | 诊断中首个 provider 会话准备结束在 14.18 秒，四次完成在 16.15 秒内。Inspector 初始化 3.32 秒，插件拒绝在总时钟 8.42 秒。原两项外层失败未在此复现，不能断言唯一原因。将环境准备分别放入有界的 20、15 秒钩子，允许总墙钟增加。四次真实回环 HTTP、终态和关闭仍受 20 秒限制，阻塞检查、清理、重读与同 PID 仍受 15 秒限制，保留进入证据、5 秒预算与 6.5 秒拒绝断言。 | pass |
| 拒绝清理时仍可聊天 | [同输入单 worker](https://github.com/Mrchen116/nano-multiagent/actions/runs/51137476209) 分片 3 在原 312 行超出 15 秒。保留启动前冲突租约和同一 Inspector，将真实运行时初始化置于独立 15 秒 setup。两次 catalog_cleanup_failed 夹住真实会话创建、提交和 5 秒内成功终态，合计仍限 15 秒。独立用内存转换在准备和首个拒绝后分别注入 9 秒和 6.2 秒延迟，旧写法 15.02 秒超时，拆分后 16.35 秒完整执行。此对照只证明各自有界时总和会超时，不断言历史失败的具体卡点。 | pass |
| 跨根恢复 | 按 perf-752 的 50 个配置、两根实际接单验证。心跳确认补 node_id，模型仅回环。冷启动保留 45 秒，[第一次六文件定向](https://github.com/Mrchen116/nano-multiagent/actions/runs/51141596241/job/157938471870) 26 过、1 败，主动查 50 个工作区插件目录在第 150 秒超时。[第二次定向](https://github.com/Mrchen116/nano-multiagent/actions/runs/51143764389/job/157946013300) 仍 26 过、1 败，改为仅用公开 plugins.manage 核对首尾两根，24.88 秒进入、157.298 秒返回。原 150 秒外层已失败，A 受阻、B 入模到 A 恢复随后完成。保留原 45 秒冷初始化和 10 秒历史证据，独立限制种子与冷启动、真实工作区准备各 150 秒。用例本身仍限 150 秒，累计墙钟可增加。确认无历史正文读取或阻塞后，A 旧子会话受阻时 B 须在 30 秒内进入模型并有回执，释放 A 后 30 秒内恢复，再查来源、读取次数和零错误。 | pass |
| 整体复验 | [Windows 2025](https://github.com/Mrchen116/nano-multiagent/actions/runs/51146028052/job/157953844225) dd7a0e57b 与 macOS 各六文件 27/27。按文件与原全名仅去除 4 个新增 describe 前缀，19 项原通过与 8 项原失败全部匹配，无缺失、无新增。Windows 工作区加载 125.71 秒，B 从投递到入模检查通过并开始释放 A 为 2.601 秒，整项 154.624 秒。相邻能力与文件审批 9/9。额外将 B 的 ensure 置于 A 释放之后，原 30 秒入模断言在 A 受阻时失败。 | pass |
| 门禁与最终契约 | check:client-contracts、两包 src typecheck、18 项架构与命名检查通过。首次 inventory 缺 trajectory-ui 和 dsh-trajectory-viewer 构建入口，补建后 54 条 IM 探测均已挂载。额外将 6 个测试纳入同 TS 配置与基线比对，Relay 现有两条、常驻目录现有三条诊断内容一致，增量为零。无生产、生成、契约及 CI 变更。 | no spec delta |

## Findings 与关闭

无未关闭 findings。审查时曾怀疑按生产配置推进时钟会跟随错误预算。独立审查者另复跑 resident-catalog-and-swr 和 packages/product-contracts/tests/inspection-timeouts.test.ts 共 6/6，后者明确固定 Windows 30 秒、POSIX 15 秒，前者验证实际到期毫秒与不回退。预算漂移会由契约测试独立拒绝，疑虑已排除。

冷加载风险独立保留。Windows 诊断补齐心跳后，B 的 session.ensure 仍花 27.116 秒，30 秒时已接受却未见入模。本机采样在 WorkspaceOwner.refresh 的包解析和文件访问集中。未先确认工作区时，同一次额外本机对照中，A 开始前第三根投递到入模约 7.2 秒，A 挂起时 B 约 6.9 秒。新用例核对的是工作区已加载时的跨根恢复隔离，不能证明 Windows 冷加载同时首次投递也能在 30 秒完成。该性能风险已报告，未改产品，不据此推断 Windows 全量并行通过。


## 组合复验后的补审

- executed_base: a5a3a7d8e65e51cc1fca13397e588da4de965391
- validated_at: 5b6416189fe60eae5cac048d21b276cb24a76643
- effective_base 为 a5a3a7d8e，effective_through 为 5b6416189。旧审查对应 2c7be55fa..a9a872837。本单增量更改 prewarm、Relay、Provider 和说明。#892 是其他 Node 文件用例，#897 的微信状态权限不在 WebRelayConnection 或凭据检查调用链，#885 的桌面 HTTP 不改变检查契约。已同步、重建并重做生成、inventory 和组合六文件。
- [Windows 组合](https://github.com/Mrchen116/nano-multiagent/actions/runs/51150599867/job/157969774136) 的 prewarm 凭据用例在 25,135 ms 超时，其余 26 项通过。原日志不能确定卡住的单一步骤。[旧写法分段记录](https://github.com/Mrchen116/nano-multiagent/actions/runs/51161204259/job/158006653210) 在另一个独立 runner 未重现超时，3/3 通过。三次检查连同标记核对分别约 4.62、4.38、4.51 秒，关闭与确认清空约 65 ms。原生工作区一致，继承凭据一致，项目凭据从缺失到两次均正确。
- 首次相对 manifest 和无项目凭据验证仍独立完成。写入同一工作区的 .env 后，无提示和 fresh 提示的检查互不依赖。非空目录会令 fresh 判定为 false，若共享相同配置会触发请求合并。为每个分支提供独立的同逻辑插件、manifest 和标记，使用同一 Inspector 的两个原生槽位。保留三次启动、无备用进程、原 25 秒整例、关闭与目录回收，不把任何 inspect 移到计时之外。
- 本机内存反例每次 inspect 前均增加 7.3 秒受控等待。原串行 25.179 秒触发超时，改后 17.869 秒通过。故意共用同一 manifest 后只启动两次，三次启动断言拒绝。仅让 fresh 插件隐去项目凭据也被对应标记断言拒绝。该受控等待只验证串行累加风险，不推断历史机器各阶段负载。
- [修订 prewarm 后的六文件](https://github.com/Mrchen116/nano-multiagent/actions/runs/51161343810/job/158007134033) 退出失败。prewarm 用例在 18.545 秒内完成三次标记验证和清理。另两项前置准备失败，Relay 的工作区检查在 150 秒超时，Provider 的 20 秒初始化和会话准备钩子超时，业务用例未执行。合计 25 通过、1 失败、1 因前置失败未执行。
- 改为逐批核对全部 50 个真实工作区对应的物理路径。两批各 25 个，分别限 150 秒。原来的 45 秒冷初始化、接单试验的 150 秒和各 30 秒断言均保留。Provider 将真实启动与独立会话准备分开，各限 20 秒，四个会话并发准备，四次 HTTP 仍严格顺序执行，业务用例仍限 20 秒。前置保护分开后总墙钟可以更长。跨根错误等待反例复验仍失败。
- [最终 Windows 2025](https://github.com/Mrchen116/nano-multiagent/actions/runs/51163744831/job/158015449013) 的 6e7dd513a 与 5b6416189 仅相差临时取证工作流，该文件不进 PR。Windows 与 macOS 都是六文件 27/27，与基线逐项对齐。prewarm 从进入到清理完成 16.186 秒，其中两个 .env 结果在第 16.087 和 16.088 秒验证。Relay 的两次工作区核对 54.526 和 78.072 秒，B 发帧到通过入模检查并开始释放 A 为 0.837 秒。Provider 启动 2.976 秒，准备会话 12.475 秒，四次请求和终态 0.556 秒。保留首次总冷加载风险。新版本未重复跑全六片。
- /root/audit1106 独立执行 change-code-review patch 与组合审查。审查者复跑 Provider 与 prewarm 两个完整文件，6/6 通过。复核真实请求、准备时限、反例、无备用进程和最后回收，未发现断言削弱。Approved，无存活 findings，no spec delta。

| 审查项 | 证据与范围 | 判断 |
|---|---|---|
| 组合补审 | 3ed470adb 到 5b6416189 中本单三个测试文件与同步增量。沿用未变的首轮判断。 | pass |
| 版本与门禁 | 核实受审树和 Windows 临时取证树差异，重验生成、inventory、两包类型与 18 项架构及测试规范检查。测试类型诊断无增量。 | pass |

## 流程收口

- 重要目标和关键设计覆盖见上表。独立审查核对真实调用、版本、三轮基线和单 worker 对照、Windows 与本机日志、反例及组合边界。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对：no spec delta
- 版本变化后保留依据：首轮 dd7a0e57b 到 a9a872837 仅删除临时工作流。补审 5b6416189 后只有本单文档与归档。最终以组合复验后的补审为准。
- 关键旅程录屏：无用户界面和产品操作变化，不适用。
- 测试资源回收：Windows 作业检查独立 TEMP 的 nano-* 目录无残留。fixture 回收临时目录与子进程，开发 worktree 保留至合入。
- 交付范围：develop 草稿 PR。未运行 Windows 全六片，未合入、发布或部署。
