# 963 设计独立审查

## Round 1

### Metadata

- reviewer target — 独立 reviewer /root/env_design，codex/bugfix-963-model-recovery-verification，54156b03b，对照 origin/develop eb6b60473。
- review_mode — full
- mode_reason — 原 Bugfix lite 重新激活并扩到全引擎启动环境，首次 Gate 2。范围为 incident.md 追加节、design.md、Gateway delta 和产品组装路径。既有 M1-fix 证据只用于核对保留条件。
- started_at — 2026-12-14T02:53:24+09:00
- completed_at — 2026-12-14T02:55:12+09:00
- duration — 108 s

### Verdict

Issues Found，2 CRITICAL / 0 WARNING。

### Coverage 与证据

- 现状与需求。apps/node/src/main.ts:76-93、290-292、587 区分节点设置、探测和内置 provider/.env。packages/cli-runtime/src/runtime/cli-main-runtime.ts:729、1755，cli-workers.ts:268，knowledge/cli-dreaming-runner.ts:137 和 packages/dsh-integration/src/local-workers/manager.ts:1364 覆盖签名、主引擎、两类委派和整理。drivers/cli-environment.ts 现按前缀删用户值，acp-driver.ts:137-150 还会覆盖 SSH、浏览器、颜色、更新及临时目录。移除这些覆盖符合用户要求。启动基线归属有 R1-C1。
- 架构与决定。沿用 cli-runtime 的共享进程边界，Node 掌握注入来源，integration 在 RuntimeClient 最终组装时交接差量，避免为四种引擎分别维护过滤器或复制整份环境。client.ts:138-151 和锁定 DSH 的 profile-boot 中 DSH_USER_AGENT_SUFFIX 赋值支持纳入晚写键。只在受控启动时消费差量、工具看不到载体、保留既有 Git 临时例外及上游修复后的移除判据均合理。启动器进入节点之前的环境按设计视作节点输入。signature.ts:14-26、98-149 的原生登录、临时目录、无工具及新会话各有保留方案。
- 契约。Gateway agent-capabilities 是正确归属。三条 ADDED 不要求特定传输格式，换用其他受控短期差量传递亦可满足。原有自定义 ACP 私密配置、认证就绪态和整理契约继续生效。新增 PATH 查找与既有保密约束的交集见 R1-C2。
- 交付与验证。M1-environment 单组覆盖共享入口和归并，无竞写、迁移、原型或录屏需要。无模型决策、工具协议或交互改变。按 product-journey-review 判断，真实 Node 本地刷新、实际 DSH 委派和真实外部进程接收哨兵能观察本次结果。还需把下列两处产品出口纳入判据。设计审查未运行产品验收，Windows 分支须待适用 CI 和运行证据核验。

### 历史问题闭环

首次 Gate 2，无历史设计审查问题。

### Issues

- **R1-C1 · CRITICAL** — design.md 架构总览、关键决策 1 和 2 将整个 gateway.environment 归为原生设置。apps/node/src/bootstrap.ts:32 全新安装自动写入 NANO_OWNER_CONFIG_ROOT，packages/product-contracts/src/desktop-local.ts:19-23、182-195 明确隐藏并禁止用户在通用表编辑。lifecycle.ts:530-553 会覆盖原值，cli.ts:211 甚至可能在管理进程拉起 Gateway 前写入，service-path.ts:101-115 探测还会重新合并。按当前设计会把内部目录传给外部进程并丢失用户原同名值。请明确自动生成项与用户设置的分界，保留节点自身目录定位，覆盖管理进程、直探和委派的恢复时点。用新安装配置验证宿主缺失与同名已有两种情况，单引擎显式设置仍优先。
- **R1-C2 · CRITICAL** — design.md 关键决策 3、Runbook 只规定不发送秘密字典，未处理自定义 ACP 显式 PATH 解析后的明文出口。用单目录私密 PATH 和裸命令时，local-admin.ts:87-96 会把该值嵌入 resolved_path、detail。worker-models.ts:1127、1153、1416 分别用于能力目录和磁盘缓存。仅脱敏探测错误仍会将私密值交给控制面或写入明文缓存，违反 docs/specs/gateway/agent-capabilities.md:1491-1497。请界定内部真实路径与对外、落盘投影，在不影响命令执行和缓存失效判定的前提下，验证仅私密 PATH 可找到目标且探测响应、能力目录及缓存不含该值。

### Recommendations

无额外建议。

### Author Resolutions

- R1-C1 accepted。bootstrap 自动生成的 owner 目录有独立配置读取方。在架构总览、决策 1 与验收中明确管理、探测不写入，服务注入时保留原值。
- R1-C2 accepted。决策 3、验收及 delta 增加私密搜索路径的本机解析、公开投影和缓存失效边界。真实 CLI 刷新已复现原版找不到仅私密路径中的命令。
