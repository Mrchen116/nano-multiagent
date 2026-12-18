# Mini iOS 直接调度
## 取舍
公开仓不注册自托管 Runner，不向 Actions 注入 Mini 密钥或开放端口。受信控制器通过现有 gh 在 Mini 主账号轮询本仓 CI 的运行元数据，不下载或执行 PR 代码。独立 nanoci 账号无管理或生产凭据，只有它获取按合并 SHA 固定的公开归档并测试。仅限用户本人控制的同仓代码，普通账号不是 VM，不能防止本人提交的恶意依赖；不接其他来源。

## 路由与结果
CI 在 changes 后仅对本人同仓 PR 运行 Ubuntu 等待作业，不 checkout，权限只读。作业名称包含编号、合并 SHA、journey 位。控制器独立核对 CI workflow、pull_request 事件、actor 和 triggering_actor、PR 作者均为 45305047，仓库及来源 ID 均为 1157761512，打开状态、当前 head、base develop、当前 merge_commit_sha 和 job/run attempt。新版本、重跑、取消结果不串用。通过所有者 GitHub commit status 向 head 发回领取及最终结论，关联 run、attempt 和 merge，等待方按创建者 ID 校验。领取为独立调度回执，不作测试通过依据。无接单约 45 秒、资源保护中止或未开始的环境故障走原云端。已接单后超时未确认结果阻断，重跑可关开关走云；测试失败直接阻断。云端和本机任一成功均可满足原 iOS 测试要求。仓库变量控制启用，关掉恢复原路径。
## Mini
固定可信安装件和本地文件信箱，指令仅可信控制器可写，结果文件不解析命令，仅接收本次随机标识与枚举。单进程每次一个工作目录、独立模拟器和临时 IM，复用锁定依赖缓存及 DerivedData。沿用原 ci-build、regular 和按需 journey。限制 Xcode 并行与调度优先级，延后 boot。检查磁盘、CPU 负载与内存压力，保留至少 25 GiB 目标；运行中看门狗跟踪资源和超时，终止进程组并回收模拟器、源码与工作数据。生产家目录对构建进程禁读写，隔离环境变量，禁止访问生产服务，保护 github 凭据。独立账号有一次性管理员安装步骤。对照本机实际 GitHub 运行结果、负载和生产健康，无法覆盖处明确说明。
## 五端对齐矩阵
| 平台 | 处置方式 | 理由与验证投影 |
|---|---|---|
| Web | platform-exempt | 前端 CI 路由不变 |
| Desktop (macOS) | platform-exempt | 原生检查保持托管 |
| Desktop (Windows) | platform-exempt | Windows 不变 |
| iOS | platform-exempt | 测试执行位置变化，产品无变化 |
| Node (macOS / Windows / Linux) | platform-exempt | 无运行时修改 |
## 本次审查安排
| 编组 | 能力 | 阶段 | 问题与证据 |
|---|---|---|---|
| 调度 | change-code-review | 实施后 | 认证、结果、资源与故障转移，分支用例与 workflow 接线，归档后真实 PR 验证 |
## Milestones
| ID | 依赖 | 并行组 | 文件 | 退出 |
|---|---|---|---|---|
| M1-ios | 无 | 单组 | CI、scripts、测试、testing.md | [reviewer] 可信分流与不漏测 [worker] 合同测试、Mini 预检、真实 PR |
仅开发 CI，no spec delta。无产品录屏、数据迁移或正式发行变化。

## 上线修正
用户要求过载后自动恢复。worker 由 launchd 系统服务以 nanoci 身份启动并保持单实例，静态 plist 仅安装时需要管理员批准，不改变 sudoers。控制器由主账号登录会话 LaunchAgent 维持。资源拒绝只结束当前构建，异常退出后重启不重复执行同一 nonce，也不将失联标绿。FileVault 解锁和主账号登录仍为重启后完整恢复前提。

## 模拟器初始化
50278962515 原生启动迁移持续超过日常 CPU 阈值，guard 先报告 cpu 后被 execution PermissionError 覆盖。空闲时仅用系统工具创建一次未运行任何仓库代码的 26.4 模拟器，完成启动后关机。每任务克隆独立副本，回收策略不变。初始化最多 120 秒、连续高 CPU 40 秒；磁盘和内存条件同前，失败不循环重试。日常任务仍是五次 CPU 采样。进程组结束后补发信号被拒不应覆盖已有结论，必须确认直接子进程退出。

## 用生产响应判断实际影响
50281049911 已执行 55 个测试并通过，CPU 满载触发托管回退。生产健康采样均正常。用户明确要求避免反复误杀。控制器独立检查本机 IM 与 Bridge（地址由主账号配置），开始前不可用拒接，执行中两次连续超时或非 200 通知停止。执行账号仍无法访问生产端口。整机 CPU 空闲低于 10% 连续 90 秒硬保护，磁盘、内存、低优先级、单并发和 17 分钟超时不变，模板仍 40 秒。
