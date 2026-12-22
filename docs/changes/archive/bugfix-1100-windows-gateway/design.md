# bugfix-1100 Windows Gateway 版本布局与真实启动验证

对齐 [incident](incident.md)。

## Changelog

2026-12-23 (M2) 根据 51132986561 扩大范围至两文件全部测试。M1 的五例限定以及对锁与安装测试的排除仅为首轮边界。追加 M2 处理两例不同根因，在原 PR 保留 M1 证据。

## 现状分析

### 涉及范围

apps/node/tests 下 lifecycle.test.ts 四处后台启动、device-pairing.test.ts 的 CLI pair 及必要测试 helper。M1 处理五个原始失败和直接反例，M2 覆盖同文件的两个追加故障。

### 既有约束

生产代码、版本校验、PID 和 birth、启动与恢复时限、原断言及现有 CI 不放宽。不跑 Windows 全量分片、安装下载或真实外部服务。合法布局仍出现生产异常则保留失败，按证据修订设计再实施。

### 可复用能力

windows-host.test.mjs 的 versions/SHA、runtime/node.exe、.ready 及宿主形态，node-updater.test.ts 的 win32-x64 清单与元数据。标准宿主由 windows-platform.ts 按模块路径选择。GatewayHost.cs 的 SelectedPackage 和 Serve 负责选版及 Job Object，管理命令经真实计划任务和控制管道。Desktop 宿主可从源码根运行，切换宿主会改变测试目标。

### 相关历史

feat-781 定义独立 Windows 节点，feat-790 区分桌面和独立入口。bugfix-1084 要求区分活实例和可回收的旧状态，保留该用例全部状态分类。

## 架构总览

临时 home → 版本目录内的真实 CLI → 同目录标准宿主 → 仅对应 config 的登录关闭型计划任务 → 包内 node.exe 和前台 CLI → 原生 DSH 或本地 IM。直接前台配对仍走源码 CLI。

## 关键决策

- 每例单独建版本目录，用一致的测试清单、元数据、SHA、.ready、编译产物和当前 Node。共享已锁定的只读依赖路径，避免复制整套依赖。不下载包、不向源码根补哨兵。配置与 owner 归属写入隔离目录，禁用自启。
- 保留 POSIX 原环境检查。Windows 由真实 DSH 进程回报自己的 PID 和配置标记，与状态对照。计划任务不继承 CLI 环境，故障只在两个隔离副本的前台启动模块注入缺失依赖或崩溃脚本，保持真实 CLI、宿主、日志提取、时限与脱敏链路。
- 反例直接驱动编译的宿主 serve，错误激活 SHA 与不匹配的 .ready 应分别被拒。真实后台节点核对版本、实际可执行路径、配置与实例，保留重复启动拒绝和运行时重启。退出时先正常 stop，失败也按独占宿主绝对路径精确回收本例计划任务，再删目录。禁止按通配符清理任务或进程。

### M2 安装转发与生命周期锁

- 以 Git for Windows 附带的 Bash 运行原 install.sh，工作目录为临时 home。通过 shell 自身定位目录并完成 MSYS 路径转换，避免盘符冒号、反斜杠和含空格解释器的 shebang。POSIX 仍使用系统 Bash。用明确的本地 curl 和 npm 函数接管网络入口，仅允许原清单和归档 URL，保留真实 tar、摘要校验、解压、执行安装脚本以及一次精确 argv 断言。独立验证不存在真实下载回退。
- 复用 M1 的隔离标准版本与 windows-host.test.mjs 的真实 serve 边界。Windows 哨兵由标准宿主启动并按 stdin stop 响应，POSIX 保留真实 SIGTERM。以哨兵自身 PID 与真实 birth 写入原状态。停机节奏保留忽略、600 ms 和 1400 ms。第一段在确认持锁后强杀，第二段核对 stop 成功、原串行耗时及停机状态，第三段保留旧锁与四个 CLI 并发回收。不得让测试自行删锁、预先终止活哨兵或把控制失败当作停机。仅在异常或测试结束时回收本例进程。
- 启动失败要能看到进程错误或 stderr。反向诊断原生 /bin/bash 启动结果和旧哨兵的 stop 退出状态、PID 与存活状态。保留整例和业务时限。若出现真实产品故障，先交接证据、复核范围。

## 接口与数据流

测试 helper 准备专用 CLI 路径和清理动作，非 Windows 复用原入口。版本记录由 loadNodeRelease 和 claimGateway 读取，状态与本地 IM 分别证明身份和上线。错配场景只在真实锁内恢复，原有同配置错误出生时间和异配置拒绝逻辑不变。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | platform-exempt | 不改网页入口 |
| Desktop (macOS) | platform-exempt | 不改桌面应用 |
| Desktop (Windows) | platform-exempt | 仅测试独立 GatewayHost，未改 DesktopGatewayHost |
| iOS | platform-exempt | 无移动接口变化 |
| Node (macOS / Windows / Linux) | shared | Windows 标准宿主实跑，macOS 原路径窄测，Linux 经 PR 后端测试 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 后台启动 | 是否实际经过标准宿主并保留五例保证、两类拒绝与清场 | change-code-review，实施后独立验收 | 核对基线、冻结 diff、Windows 计划任务和真实进程测试日志、macOS 原路径及门禁 |
| 追加两例 | 安装脚本与进程锁是否仍经过真实入口，测试有无联网、残留或断言退化 | change-code-review，同一独立审查者实施后复核 | 两文件完整 Windows 与本地日志、基线与拒绝反例、代码及宿主边界 |

不录关键旅程。只修既有测试夹具，未改变产品交互、模型信息、安装产物或实际用户旅程。

## 契约层增量 (delta-spec)

no spec delta。保留 docs/specs/gateway/service-lifecycle.md 的独立后台、前台、状态归属与登录服务契约。无随包 Skill 变化。

## 风险与回退

Windows 计划任务运行环境及短路径别名可能影响定位，核对实际路径与真实目标 PID。测试清场不能替代退出断言。可回退测试改动。未覆盖正式安装器、真实下载更新和外部账号。

## 一次性部署迁移

无。

## Runbook for Reviewer

无常驻服务。Node 24.22.1 和锁定 pnpm 构建 @nano/node 与 @nano/im-server 依赖。windows-2025 临时分支工作流按现有桌面 CI 编译两个宿主到 lib 和 src。用 pnpm exec vitest run --reporter=verbose 在上述两文件以正向完整场景名选中五例及身份反例，单独临时根、本地 IM 和自有任务，复核无残留。macOS 窄测原路径。原始日志在对应 Actions 运行和本地证据目录。交付撤下临时工作流。

M2 重跑 apps/node/tests/device-pairing.test.ts 和 apps/node/tests/lifecycle.test.ts 全文件，不传标题过滤，不改变默认并发。Git for Windows 在托管镜像提供，检查 Bash 及本地桩。临时验证仅指向本单专用取证引用，与 PR HEAD 分离，不触发旧 PR 检查取消。交付时 PR diff 不留工作流。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | Gateway 身份与启动 | 无 | A | 两个测试及 helper | [reviewer] 两个 Requirement 有独立实证，校验与原断言未削弱；[worker] 保留五项基线失败、Windows 原生定向日志、身份反例、进程清场、macOS 对照与门禁 |
| M2 | 安装与锁 | M1 | B | 同两测试和必要 helper | [reviewer] 两个追加场景达到原结果，首轮保证未退化；[worker] 原生反例及两文件完整实跑、清场、门禁 |
