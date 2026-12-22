# Windows Gateway 版本布局设计审查

## Round 1

### Metadata

- reviewer: gateway_design（独立 Gate 2）
- target: unit/bugfix-1100-windows-gateway@6b9fcffca，基线 origin/develop@4dad9a8f8，incident.md 和 design.md
- review_mode: full
- mode_reason: 首轮覆盖全部需求、架构、验证与 M1
- started_at: 2026-12-23T01:34:43+09:00
- completed_at: 2026-12-23T01:35:47+09:00
- duration: 64s

### Verdict

Approved

0 CRITICAL / 0 WARNING。此轮结论仅覆盖设计。Windows 运行与实施后的独立验收留在 M1。

### Coverage 与证据

- **失败归属**。核对运行 51091637783 的原始日志，157762927021.txt 行 961–978、1008–1031 的单实例、快速失败、代理脱敏、异配置恢复，以及 157762927167.txt 行 949–951 的配对后台启动，均出现相同的发布身份异常。前者行 988 的锁竞争和后者行 955 的安装脚本失败分别处理，定向运行范围与五个失败相符。
- **组装与职责**。apps/node/src/cli.ts 的后台命令经 lifecycle.ts:1043–1052 调用 windows-platform.ts:39–51 选出的宿主。packaging/windows-host/GatewayHost.cs:90–115、201–219、258–313 通过当前用户的计划任务运行 serve，独立检查版本名与 .ready 后才创建进程。关闭登录触发仍可按需启动。packaging/desktop/windows/DesktopGatewayHost.cs:545–584 另有源码入口。选用标准宿主和每例独立目录，复用 windows-host.test.mjs 的目录形态并使用真实 CLI，保留生产职责。不能移植该宿主测试中的模拟子进程充当 DSH。release.ts:63–85 另核对清单及元数据，结合 claimGateway 发布的身份及实际进程路径能区分源码误启动。
- **合法启动与停止**。lifecycle.test.ts 的环境、重复启动、强杀后 ready 转换、新运行时 PID、stop 后退出以及错误 birth 保护都有对应证据。main.ts:84–87 与 packages/dsh-integration/src/client.ts:131–167 支持将配置标记传给实际子进程并核对 PID。异配置场景保留只读分类、持锁清理、拒绝接管和原状态留存。device-pairing.test.ts:143–283 分别核对默认前台配置与指定后台配置在本地 IM 的在线节点。bootstrap.ts:32 将 owner 及自启选择写入配置，适用于计划任务。按本例宿主路径回收注册与正常停止断言分开，清理不会替代退出证据。
- **错误可辨认**。通过独立宿主 serve 分别触发非法激活 SHA 和合法 SHA 下的错误 .ready，能区分选版失败与启动失败。隔离副本在前台模块注入故障，保持 cli.ts 的真实调度和 lifecycle.ts 的日志提取、脱敏与退出判断。原快速失败小于 8 秒及指定缺失模块、代理认证与凭据脱敏断言仍适用。合法布局若继续失败，设计已要求保留反例并重新分析产品路径。
- **契约与验收**。docs/specs/gateway/service-lifecycle.md 行 124–163 的独立后台、停止与身份规则继续成立。仅调整测试，其他能提供同等真实进程证据的夹具也符合要求。无 spec delta、生成接口、内置 Skill、用户交互、交付包或迁移变化。五端矩阵的 Node 跨平台对照及其余端豁免合理，无需原型、录屏或额外专项。M1 单组覆盖两个 Requirement，独立代码审查结合真实 windows-2025 定向日志、macOS 对照和 PR 门禁足以判断本范围，不能据此推断安装器或完整 Windows 六片通过。临时工作流只用于本分支，交付时移除。

### 历史问题闭环

首轮，无历史问题。

### Issues

无。

### Recommendations

R1-R1 在 Windows 证据中分别记录错误 SHA 和错误 .ready 对应的宿主报错，便于排除共同的路径错误导致两例同时非零退出。

### Author Resolutions

R1-R1 accepted。分别断言两个错误的原文并在证据中记录，确保共同的宿主执行失败不能误判。设计无变化。

## Round 2

### Metadata

- reviewer: gateway_design（独立 Gate 2）
- target: unit/bugfix-1100-windows-gateway@8d919b457，核对 45da0b32d 归档后重新打开的 incident.md、design.md 与 M1 实施边界
- review_mode: full
- mode_reason: 用户追加安装转发和锁恢复两项要求，新增 M2，Windows 验收范围扩至两个完整文件
- started_at: 2026-12-23T03:34:41+09:00
- completed_at: 2026-12-23T03:35:33+09:00
- duration: 52s

### Verdict

Approved

0 CRITICAL / 0 WARNING。此轮批准扩大范围后的设计。两项新增故障的原生诊断、修复实跑和独立验收仍属 M2。

### Coverage 与证据

- **范围与现状**。核对 51132986561 的 report.md 行 28–29 及对应原件。2.txt 行 1044–1059 是 status 为 null，4.txt 行 1179–1200 是活锁等待后仍见 RUNNING pid=8740 ready=true。两个报错都不足以单独证明具体原因。设计补取 Bash 启动错误、旧 stop 退出结果及哨兵存活证据，能验证归因，避免把真实产品异常当成夹具问题。
- **M1 保证**。45da0b32d 到本轮冻结版本仅重开文档。复核 gateway-release-fixture.ts、lifecycle.test.ts 行 133–250、314–346、607–629、637–762 及 device-pairing.test.ts 行 144–287。独立宿主按版本目录选包，继续核验 SHA、.ready、进程路径、配置、birth 和真实 DSH 环境，验证重复启动、运行时切换、崩溃原因与脱敏、拒绝错误身份和本地 IM 前后台上线。M2 的哨兵仅在专属隔离副本使用，不能替代 M1 的真实节点或污染共享依赖。两文件重跑能核对交叉影响。
- **M2 安装转发**。device-pairing.test.ts 行 289–348 直接执行 /bin/bash，PATH 与转发桩均带 POSIX 假设。apps/im-server/assets/install.sh 行 10–25、68–110、131–138 的网络入口为 curl 及缺少 pnpm 时的 npm。用同一 Bash 环境中的本地函数拒绝未知请求，沿用测试私有 pnpm 文件和实际 Node，能在真实摘要、归档解包和参数分支上验证一次精确 pair 调用。Git Bash 仅提供运行测试的 shell，不引出新的 Windows 正式安装支持。原生失败诊断可用无网络动作的 Bash 启动探针。
- **M2 死锁、活锁和并发回收**。apps/node/src/lifecycle.ts 行 450–520、846–851、897–932 负责进程身份、加锁和停止。Windows 将 PID 与 birth 交给 GatewayHost.cs 行 90–100、242–249、258–313、370–389，宿主通过控制管道校验后才向子进程写入 stop。旧普通 Node 哨兵没有该管道。独立 serve 和真实子进程可复用此边界，不需修改宿主、锁代码或生产停机时限。lifecycle.test.ts 行 348–496 的持锁强杀后小于 4 秒恢复、600 ms 延迟下至少 350 ms 串行等待和 NOT RUNNING、1400 ms 延迟下四路回收均能保留，另核对 stop 成功。原 40 秒整例上限不变，清理发生在断言后或失败路径。
- **架构与契约**。锁语义仍遵循 docs/specs/gateway/service-lifecycle.md 行 145–163。安装转发不改变既有用户命令、交付物、配置或模型可见行为。实现仅涉及两个测试及必要 helper，无 spec delta、生成契约、迁移或随包 Skill 变化。五端矩阵继续按 Node 三平台复核，其他端豁免成立，无原型或录屏需求。实际原脚本与编译宿主的隔离测试配合独立代码审查足以判断本次测试修复。
- **验收与边界**。M2 依赖 M1，覆盖同一文件的实施顺序明确。以 windows-2025 两文件默认并发、不按标题过滤、无跳过的完整日志核对全部原例，另核对本地对照、网络入口拒绝反例、进程与任务清场以及对应受审版本。旧五例日志不可替代全文件实跑。临时工作流仅服务本单，交付移除。无须运行全部六片或访问外部服务。

### 历史问题闭环

R1-R1，Author Resolution 为 accepted。verifyReleaseGuard 分别核对两条不同的错误消息，M1 的 review.md 已对应记录。closed。

### Issues

无。

### Recommendations

R2-R1 复用 windows-host.test.mjs 的 serve 时沿用本例配置的 30 秒停机宽限，避免照搬示例中的 250 ms 造成强杀早于哨兵的 600/1400 ms 延迟退出。直接启动的宿主可在各阶段分别记录退出结果，避免仅凭计划任务清场判断退出。

### Author Resolutions

R2-R1 accepted。沿用原 30 秒宽限，直接启动的宿主与停止命令分别等待退出，记录失败信息。设计无额外变更。
