# Gate 2 独立设计审查

## Round 1

### Metadata

- reviewer 为 Codex 独立审查线程 `/root/design`，使用 change-design-reviewer。
- target 为 `unit/bugfix-1103-windows-node-files@7a23b32549da2b5795310541a8379252cbb5a69e` 的 incident.md 与 design.md，基线 `c8498c97b`。
- review_mode 为 full。mode_reason 为首次审查，覆盖全部方案及与 #889 的共享文件边界。
- started_at 为 2026-12-23T02:13:20+09:00，completed_at 为 2026-12-23T02:14:49+09:00，duration 为 89 秒。

### Verdict

Approved

0 CRITICAL / 0 WARNING。此结论仅覆盖设计，Windows 实跑、反例及实现验收留在 M1。

### Coverage 与证据

对照两轮 Windows 记录的 common.tsv、new.tsv 与 [第二轮原始日志](https://github.com/Mrchen116/nano-multiagent/actions/runs/51112347408)，九文件共有 16 项重复失败和 1 项新增失败。以下为第二轮 job 与行号。两个管理用例跨版本有变动，不能直接把旧日志当作当前基线上的完整复现。

- **安装与迁移**。157835756668 的 2258、2282、2294、2313–2315、2333–2336 显示 JSON 路径转义、缺少 stderr 和空退出状态。apps/im-server/src/install.ts:208 实际读取同一 assets/install.sh，脚本执行运行时分段提取、校验清单和包摘要、安装及 setup。保留 POSIX 测试，Windows 通过 Git Bash 执行同一模板并在本地拦截下载，可以分辨启动失败与预期坏包错误。核对下载次数、旧版和配置、失败不进 setup 与可重试，不能仅检查非零退出。apps/node/src/main.ts:315 调用 migrateAgentHomes，解析 JSON 对照完整 module 能保留迁移路径与幂等检查。
- **配置、附件、凭据**。157835757967:1801、157835756854:2224、2282、2301 的 438/384 和 54/0 对应不同 POSIX 掩码。cli.ts:77、bootstrap.ts:17、local-connection.ts:37–44 区分受管连接与显式路径。main.ts:1523、2227 分别接入下载与在线模型导入，file-transfer.ts:342、382 和 solo-bridge.ts:203、1714 涉及实际落盘。沿用 windows-host-wire.test.mjs 的身份与 ACL 观测方式，分别检查受管连接仅当前用户、普通临时目录文件无额外普通主体权限及用户读写能力，保留原 POSIX 掩码和真实加宽授权反例。共享父目录不在结论内。若实际权限不合格，按设计升级协调。
- **服务路径与管理**。157835756796:1848 及 157835756058:1688、1701 分别显示盘符路径、超时与子进程记录缺失。service-path.ts:65 已支持 platform/exists，保留真实目录探测和独立 Windows PATH 断言即可，无需新产品抽象。local-admin.ts:1386–1412 实际先更新环境，再重启，出错后恢复文件和环境并重新启动。lifecycle.ts:899–902、1046 的 Windows stop/start 是合适的测试隔离点。保留真实身份校验、进程退出及子进程继承记录，同时覆盖跨 owner 拒绝、链接越界和脚本打开拒绝。CLI 与自启归 #889，组合运行记录两个版本，避免把局部通过算作整文件通过。
- **真实占用与恢复**。157835757967:1820、1911 只能证明 15 秒超时。cli.ts:163 和 main.ts:2159 分别进入绑定和删除，configuration.ts:655 起在每次移动前复核独占性，platform-io.ts:renameWithRetry 只对特定系统错误有限重试。按设计先定位锁握手、实际移动及释放耗时，保留持锁失败、旧历史、单次提交、预约冲突、部分移出后的恢复和磁盘终态。禁止整套放宽时限或跳过原生用例。
- **架构与交付**。M1 串行修改 Node 测试及本包辅助，复用现有宿主、安装模板与服务路径接口。五端中 Node 需要双平台验证，其他端无产品差异。gateway/service-lifecycle、gateway/agent-capabilities、im/agents-nodes 均为 no spec delta。不同的离线命令替身只要执行同一安装逻辑且保留失败区分，仍满足需求。本单没有修改实际交付载体、跨组件产品旅程、模型输入、UI 或生产迁移，不要求新增旅程或上下文专项、原型和录屏。独立代码审查、Windows 九文件原始结果、POSIX 对照及适用门禁与范围相称，分支临时 workflow 须在交付前移除。

### 历史问题闭环

首次审查，无历史项。

### Issues

无。

### Recommendations

- R1-R1 若修改共享 windows-file-lock.ts，建议额外定向运行 desktop-update-publication.test.ts:147 起的 Windows 持锁用例。它也依赖 holdFile 的释放语义。单列这项回归，不改变九文件分母或改动该文件。
- R1-R2 在代理用例的禁用场景也显式核对预期回滚错误，避免现有 desktop-local-admin.test.ts 中的空 catch 隐去其他失败。区分主动崩溃日志和未到达探针的启动错误。

### Author Resolutions
- R1-R1 accepted，若调整共享锁辅助，补验 desktop-update-publication 指定场景。
- R1-R2 accepted，禁用代理也断言 restart_rolled_back 和子进程结果。
