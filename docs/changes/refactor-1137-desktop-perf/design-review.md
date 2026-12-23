# 桌面基准独立设计审查

## Round 1

### Metadata

- reviewer: Codex /root/design
- target: refactor-1137-desktop-perf @ 4cb4d2a0d，motivation、design 与 M1/.gitkeep
- review_mode: full
- mode_reason: 首轮独立 Gate 2，覆盖全部决定和证据安排
- started_at: 2026-12-24T01:13:29+09:00
- completed_at: 2026-12-24T01:14:16+09:00
- duration: 47s

### Verdict

Approved，0 CRITICAL / 0 WARNING

### Coverage 与证据

- 实际宿主 apps/desktop/src/lib.rs:709–777 在分派 headless 前按解析后的路径处理实例锁和 stop，并以 NoopUiBridge 启动宿主。config.rs:416–428 的隔离分支单独分配桌面、Nano、自启动且关闭旧连接发现。设计用独立目录、白名单环境、随包运行时、同根退出重启，适合测服务可用，不覆盖首窗。
- tests/integration/windows-e2e-smoke.mjs:24–195 持有就绪、刷新、节点、角色、绑定五字段、历史和回合 SQL。共享会话负责这些业务断言，旧入口保留开发和安装模式、预算、故障恢复及 nightly。windows/probes.mjs:24–63、87 起已有鉴权 pong、WS 与按随机输入驱动 inbox 和 send_message 的本地桩，可原地扩展收帧时间。手动入口只负责编排与报告，避免维护两套桌面流程。
- 两段各三轮覆盖首次与连续、原用户重开、历史和唯一性。单调计时分开 WS、历史读回与回合完成，能区分传输、持久化可见和下轮可发。保留条件、来源、失败与部分样本，脱敏回收和同机比较符合约束。手动执行无需调整工作流或引入跨机器阈值。
- docs/specs/im/desktop-client.md 产品行为不变，无 delta、一次性迁移、模型语义或视觉改动，无需原型与录屏。M1 串行无并行冲突。按 product-journey-review 设计模式核对，要求由独立 reviewer 读取指定 Mac CI 包的真实 CLI 六轮原始结果与控制台，另验失败和旧入口合同。桩只替代外部推理。Windows 实测由负责人安排，本轮不据 Mac 推断 Windows 结果。

### 历史问题闭环与 Issues

首次审查，无历史项，无阻断问题。

### Recommendations

- R1-R1 原验收记录第 23 行综合候选连续四次为 0.627–0.641 秒，建议修正 motivation 下界并注明旧首启含解包，避免与新样本直接混比。
- R1-R2 scripts/ci_change_scope.py:931 以 tests/integration/windows 前缀选择 Windows smoke。共享会话沿用该目录可保持后续单独修改时的覆盖，手动 CLI 可独立放置。

### Author Resolutions

R1-R1 accepted，按原表更正历史数字并注明解包。R1-R2 accepted，共享会话放入 windows/。补列五端矩阵，仅重述既有验证范围，设计与验收未变，retained R1。

### Author Resolutions 补充

实施审查 W1 accepted，Windows 计划任务不受隔离目录完整约束，增加一次性 Windows Sandbox 前置与普通账号拒绝。请求复核影响。

## Round 2

### Metadata

- reviewer: Codex /root/design
- target: refactor-1137-desktop-perf @ 448898d87，Windows 隔离修订及 Author Resolutions
- review_mode: delta
- mode_reason: 仅收紧 Windows 手动基准的运行前置与回收说明，共享旅程和 M1 不变
- started_at: 2026-12-24T01:21:40+09:00
- completed_at: 2026-12-24T01:22:01+09:00
- duration: 21s

### Verdict

Approved，0 CRITICAL / 0 WARNING

### Coverage 与证据

- retained_from: Round 1。六轮测量、身份、Mac 实包证据、原有 smoke/nightly 和无产品 delta 的判断不变。Windows 运行前置按本轮修订执行。
- apps/node/src/lifecycle.ts:1043–1049 调用 Windows start。packaging/desktop/windows/DesktopGatewayHost.cs:172–191、414–434 显示关闭登录自启动仍会注册并运行交互用户任务，stop 不删除任务。仅隔离目录和父进程环境无法覆盖该系统写入。
- Windows 手动基准必须在新建且无私人配置或凭据的 Windows Sandbox 内运行，候选放在沙盒本地。普通账号在启动前拒绝，账号名检查仅防误操作。导出报告后成功和失败均须销毁沙盒，脚本自身的清理结果不证明任务已回收。此方案保留原包及统一 CLI，不需改产品或操作日常系统。比较限定同机同沙盒条件，不能直接套用旧实机数据。实机执行仍由负责人安排。

### 历史问题闭环与 Issues

- R1-R1 accepted，motivation 已更正为 0.627–0.641 秒且注明含解包，closed。
- R1-R2 accepted，tests/integration/windows/desktop.mjs 位于既有选路范围，closed。
- 实施审查 W1 accepted，隔离与回收前置在设计层面 closed。实际拒绝和报告仍由代码复审验证。无新增问题。

## Round 3

### Metadata

- reviewer: Codex /root/design
- target: refactor-1137-desktop-perf @ 941606e1f，motivation 追加需求与 design M1 托管 Windows 增量
- review_mode: delta
- mode_reason: Windows 增加一个受限执行环境和独立手动入口，原基准、产品与其他平台范围不变
- started_at: 2026-12-24T01:29:13+09:00
- completed_at: 2026-12-24T01:30:00+09:00
- duration: 47s

### Verdict

Approved，0 CRITICAL / 0 WARNING

### Coverage 与证据

- retained_from: Round 1、Round 2。六轮与隔离要求、Mac 实包、无产品变更和旧工作流保留。R2 仅 Sandbox 的限制按新授权扩展到一次性 GitHub 托管 VM。其余 Windows 环境仍拒绝。仅新增测试交付路径，无产品 delta、前端或模型语义变化。
- 独立只读核对 GitHub API。成功的 PR run 51335556564 下未过期的 artifact 17665376568 名为 desktop-win32-x64-0e1e2b987f486d64128a4706e418cb9b6a1e0653，ZIP 摘要 b744dd5eb6f235df3fa234467687be1e4bc86d08ffd7bcd46d2fc62d5615ea9f。该合并提交的第二父提交为 run head 3baf070c9。该 head 下 ci.yml:84–88 传入 github.sha，desktop-candidate.yml:147、215 按此 checkout 并命名。来源链与锁定清单一致。
- 清单以完整 SHA 查找固定产物，在静默安装前核验 ZIP、manifest 及安装包，可复用 packaging/desktop/windows/smoke.ps1:7–19 的大小、摘要和静默参数。托管机限定、只读授权、下载步骤隔离凭据、仅上传 JSON 与销毁 VM 覆盖安装和计划任务残留。环境标记仅用于防误用，受信任的托管调度与清单才是实际前置。
- 常规入口仅 workflow_dispatch。专用临时分支的限定 push 不匹配 ci.yml:7–8 的主干分支和 docker-im.yml 的版本标签。仅更换触发器、锁定同一输入、核对验证提交及 run 再精确删分支，符合一次性授权。保持原有选路和运行中检查。
- 按 product-journey-review 核对新增实测计划，M1 独立复审须读取托管 run、真实指定候选的原始六轮 JSON、报告来源与拒绝路径证据。临时 push 证明同份步骤执行，不能证明默认分支已注册手动入口。托管样本仅限相同采样条件分析。

### 历史问题闭环与 Issues

R2 记录的问题保持关闭。无新增问题。

## Round 4

### Metadata

- reviewer: Codex /root/design
- target: refactor-1137-desktop-perf @ 928ac9971，持久入口修订与 M1 R4
- review_mode: delta
- mode_reason: 替换托管入口的产物选择、下载和校验，保留运行环境、安装接口与六轮旅程
- started_at: 2026-12-24T02:35:00+09:00
- completed_at: 2026-12-24T02:35:36+09:00
- duration: 36s

### Verdict

Approved，0 CRITICAL / 0 WARNING

### Coverage 与证据

- retained_from: Round 1、Round 2 和 Round 3 的宿主隔离、六轮观测、普通账号拒绝和手动执行约束。R4 取代 R3 的固定快照，历史 PR 产物仅作运行段证据。稳定发行协议内的新版本无需改 YAML。无产品 delta、部署或原选路变更。
- 独立只读核验本仓 releases/tags/v2.12.0 与 git/ref/tags/v2.12.0。正式发行的 target_commitish 和轻量标签都指向 ea7dc5beb5740723bcdbb65bd619e447987256c8，发布和目标资产上传者均为 github-actions[bot]。按 ID 917099776 读取 manifest，实算 SHA256 与发行记录相符，版本 2.12.0、平台 desktop-win32-x64、源码一致。清单的安装包摘要及 102693933 字节大小与发行资产 917097823 元数据一致。本轮未下载或运行安装包。
- node-release.yml 发布并保留相应平台清单。新入口仅在本仓指定分支从固定 GitHub API 根据版本、完整 SHA 和同一发行资产 ID 下载，先校验主体、来源和两份文件摘要，再交付既有安装段。无需候选清单或用户 URL，令牌限下载步骤，无新增 PR 作业。
- 按 product-journey-review 核对证据边界。成功的托管 push run 51382442866 对应 b1d32045f，比较该提交和审查基线的 desktop-benchmark.yml，安装及六轮执行段一致。M1 代码复审须再核对 R4 实现保留该段，检查真实正式版下载校验和无效来源、版本或摘要拒绝。旧 run 仅覆盖共用安装运行段，不代表稳定发行已经实跑或默认分支已注册入口。

### 历史问题闭环与 Issues

历史项保持关闭，无新增问题。
