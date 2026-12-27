# perf-1162 设计审查

## Round 1

### Metadata

- reviewer 为 Codex /root/review1159，独立于设计与实施。target 为 prep/perf-1162-mini-release@63c005daa1087f34da255e65903a1cad3f7eb48f 的 motivation.md、M2-mini 骨架及工作区 design.md，设计 blob 为 a3a523ca61b4fe1e364356ff34199ba21ebc87ad。
- review_mode 为 full。mode_reason 为 Gate 2 首轮，覆盖完整方案，合并 product-journey-review 设计判断。
- started_at 2026-12-25T11:26:58+09:00，completed_at 2026-12-25T11:27:51+09:00，duration 0:00:53。

### Verdict

Issues Found，2 CRITICAL / 1 WARNING。当前只审设计，实物与线上验收尚未执行。保留云端默认，未授权新增账户、入网、改动生产或正式发行。

### Coverage 与证据

- 目标与入口。perf-1160 的 baseline.md 保留六次发行分母，其中 12 月 23 日有六次零步骤取消。减少 Mac 排队应同时保留已成功工作和 macOS 15 兼容性检查。node-release.yml:119-225 的 desktop、mac-15 目前并行，公证另有签名和最终验证。desktop-candidate.yml:31-139 的非 PR 分支总会启动 Mac，Windows 从 140 行单独运行。显式发行开关、保留 PR 与独立 dispatch、历史源码回云、提取同一构建及宿主实测脚本方向成立。perf-1160 与本单共改 node-release.yml，集成审查须保留 Node 并行和发布准入。
- 信任与生产。专用传输身份、仅固定源码与工作流、双向身份认证、两阶段开工、启动后结果不明阻断、受控文件集和唯一晋级均有明确意图。复用 Guard 可避免两个容量决策者。admission.py:212-255 在单任务时会提前返回，设计明确要求发行单独持续检查。现有 PR 工作流和外盘测试不能证明可在独立账户打包或传送正式候选。权限与准入如何同时兑现见 R1-C1。
- 旅程与契约。docs/specs/im/desktop-client.md:14,19,114 的最低版本、公证、升级与失败保留约定不变，no spec delta 成立。真实演练应贯通同一 SHA 和获准 ID、DMG 拷贝安装、内置 Node 与独立 IM、升级、退出和清理，公证版保留受保护签名与最终验证。已有 product-journey-review 及原始产物要求适用，故障演练限隔离环境。无新增界面或模型行为，不需原型、录屏、Agent Context 或数据迁移提示。正式发行耗时待同条件运行后报告。
- 上线条件。Tailscale 已运行无法证明已授权新端点、ACL、凭据和账户。现稿明确保持禁用，真实演练仍是启用前提。设计审查无需先开通环境，当前缺口在于未给出可独立完成的前置工作边界。

### 历史问题闭环

本单首次审查。关联 perf-1160 R1-C1 已在原单通过拆分范围关闭，本单另审实际方案。

### Issues

- R1-C1（CRITICAL，design.md:31-42）。发行端点、现有主账号调度器和专户之间的责任及权限交接未闭合。controller.py:339,482-491 中 Guard 属于唯一调度进程，admission.py 的锁和 live 都只在该进程内。另建服务直接构造 Guard 无法排斥在跑 PR，把私网监听放进当前拥有 gh 与生产数据访问权的主账号又会扩大其网络入口。另有 0700 专户目录与受信控制器读取快照之间的权限缺口，现有 worker.py:373 仅给特定文件读取权限。请确定端点运行身份、唯一准入所有者、两者受限本地交接和回收机制，明确产物如何只读交给快照进程且不授予构建方证书或生产访问权。验收应含在跑 PR、控制端重启、越权访问和临时目录清理。
- R1-C2（CRITICAL，design.md:27,38,43）。正常回云时，协调作业先决定 cloud，云 Mac 才能启动，但 15 等待的“协调 receipt”又要求成功生产者的 ID 和摘要。云端排队超过 45 分钟时，原本能独立完成的合约可能被拖至超时。若 Mini 已成功而 15 零步骤取消，下一 attempt 无本次 receipt，现稿明确要求重跑整轮，浪费成功构建及一次性入网凭据。请区分无需候选 ID 的可信回云决定与最终唯一产物证明，规定 15 如何在未启用、云端长排队和仅补跑 15 时识别原成功生产者。仅复用可核实的同 run、原生产 attempt、输入和不可变 ID，失配或来源不明阻断。补入这三种场景及上游重建换 ID 的验证。
- R1-W1（WARNING，design.md:73-83）。唯一里程碑把“专户与授权私网演练”列为实施依赖，但演练本身需要这个里程碑才提供的工作流和传输实现。当前用户授权的前置工作没有独立退出标准。请分清可先交付的离线工作和获授权后才可进行的部署、真实跨端演练与启用。例如先验证默认云端及 PR 行为不变、隔离预约与传输失败矩阵，再以实际账户和指定 ID 的 15 实物验收作为启用条件。保留完整 M2 验收，不用离线结果代替。

### Recommendations

无额外建议。

### Author Resolutions

- R1-C1 accepted。端点与容量边界明确传输身份、唯一 Dispatcher.guard、受限 Unix socket、按键流式只读交接、冷启动排空和权限验证。两种身份均待授权。
- R1-C2 accepted。唯一晋级与补跑改为 mac-route 独立上游，cloud 决定不依赖云候选，15 单独补跑可用 needs 保留的原成功输出，不再按当前 attempt 查回执。代价为 Mini 路径合约后置，记录墙钟。
- R1-W1 accepted。增加 M2-offline 骨架和可独立验证的退出标准。授权后才做真实跨端部署和实物验收，不以离线通过代替。
- 同步修正五端表行名以通过 docs-check。

## Round 2

### Metadata

- reviewer 为 Codex /root/review1159，target 为 prep/perf-1162-mini-release@63c005daa1087f34da255e65903a1cad3f7eb48f 的 motivation.md、工作区 design.md（blob b92f4f18b2b9b88349f4ecd94193889888fe1cb1）、M2-offline 与 M2-mini 两个骨架及 R1 Author Resolutions。
- review_mode 为 full。mode_reason 为信任边界、发行工作流依赖和 milestone 均有实质变化，含 product-journey-review 设计检查。
- started_at 2026-12-25T11:29:38+09:00，completed_at 2026-12-25T11:30:23+09:00，duration 0:00:45。

### Verdict

Approved，0 CRITICAL / 0 WARNING。只通过设计。可按现有授权独立实施 M2-offline。专户、入网、服务变更、签名和发行均未获本次授权。

### Coverage 与证据

- 对照 motivation.md、R1 核实的六次历史发行、node-release.yml:119-225 与 desktop-candidate.yml:31-140。源检查后独立启动 Node、Windows 和 Mac 选路。默认云端一次快速选路后并行启动候选与合约。Mini 胜出少一次云 Mac 候选排队，代价是合约排在 Mini 产包后。须分开记录两者耗时、所有取消及重跑，尚不能断言达到 30 分钟。
- controller.py:339,482-491 继续持有唯一容量状态，admission.py:212-255 的单任务提前返回在发行路径明确排除。受限控制消息与专户流式传输分开，避免扩大主账户网络入口。现有 scripts/package-macos-desktop.py:97,172-217 依赖 Git 版本、种子文件与最终 DMG 摘要，新设计保留校验所需检出和完整文件集。保留 mac-wire 合约、Windows、Node、受保护签名和最终公证验证，perf-1160 汇合处仍需实审。
- docs/specs/im/desktop-client.md:14,19,114 的系统要求、公证与升级承诺均保持，no spec delta 成立。原有产品旅程与代码审查分工足够。真实跨端、TLS、独立专户权限、同 SHA 实物在 15 安装升级及退出属于获准后的 M2-mini，离线模拟不能替代。无原型、界面录屏、模型输入审查或历史数据迁移需要。

### 历史问题闭环

- R1-C1 accepted，closed。design.md:40-42,46-50 分开 nanotransfer、nanorelease 与主控制器，明确 peer UID、有限消息、同键成功证明、快照归属、冷启动与清理。最终稿已消除主控制器读取专户 0700 目录的矛盾。
- R1-C2 accepted，closed。design.md:27,53-56,87 以 mac-route 的成功输出决定路线，未启用或云排队不再等待候选回执。仅补跑 15 时可核对原生产 attempt 与 ID，重建后重新验证，缺失与错配阻断。保留唯一晋级及失败矩阵。
- R1-W1 accepted，closed。design.md:85-96 与两个 milestone 目录分开无线上写入的独立交付和授权后实物演练。默认禁用、原 PR 和云端行为、恢复与错误拒绝都有离线退出标准。

### Issues

无。

### Recommendations

无额外建议。

### Author Resolutions

R2 无新增 finding。核对受审设计 b92f4f18b2b9b88349f4ecd94193889888fe1cb1，接受三个问题关闭。仅进入 M2-offline，实物验收和授权条件保留。

## Round 3

### Metadata

- reviewer 为 Codex /root/review1159，target 为 prep/perf-1162-mini-release@d4dfb291ada590964a02b07ee3d39717c7893524，工作区 motivation.md 和 design.md 的 blob 分别为 9af730f0d513eb99c81168c6ed24dadb389c803a 和 94b0ab46ecf692f2d8506b0782013abcbd0f5092，含两个 milestone 骨架。
- review_mode 为 full。mode_reason 为用户收窄本轮目标，取消原调度、传输与身份方案，重新审查交付入口和实物验收设计，含 product-journey-review。
- started_at 2026-12-25T11:40:25+09:00，completed_at 2026-12-25T11:41:35+09:00，duration 0:01:10。

### Verdict

Approved，0 CRITICAL / 0 WARNING。仅限修订后的 M2-offline 设计。正式包继续由 GitHub 构建，当前没有消除 Mac 排队。M2-mini 需另行设计、授权与真实验收。

### Coverage 与证据

- 用户约束与职责。取消新账户、私网端点、额外调度及注册 runner，符合本次常规 CI 前置准备。共用脚本承接 desktop-candidate.yml:31-137 的构建、打包、DMG 实测和宿主生命周期，演练脚本只负责指定 SHA 干净检出、临时目录、缓存和失败回收。演练无上传和晋级通道，不影响生产及在跑 PR。沿用同用户隔离的适用范围，不作跨身份隔离承诺。
- PR 入口。ci.yml:106-116 依赖 scripts/ci_change_scope.py:705-722 的 package_mac。实调用 candidate_packages，最初 .github/scripts/mac-candidate.sh 单独修改返回全 false。反馈后作者已在 design.md:39 改用 packaging/desktop/macos/mac-candidate.sh，实测仅 package_mac 为 true，并要求单文件回归。PR 读取合并 SHA，老发行使用工作流版本脚本，保留原开关和渠道。
- 发行与恢复。对照 node-release.yml:119-225,227-270，独立的 mac-15 合约及 Windows 作业保留。默认包按 desktop 输出取件，公证时依次经签名与最终验证的成功上游 ID 取件。空缺或过期阻断，补跑使用原生产者输出，避免从当前 attempt 反推。同一发布器保留包与源码、版本、镜像及渠道校验。与 perf-1160 共改发布工作流，集成时核对 Node 条件和验证步骤不变。
- 契约与里程碑。docs/specs/im/desktop-client.md:14,19,114 的系统、升级与公证承诺不变，no spec delta 成立，无新界面、模型信息或历史迁移。design.md:57-58,72-81 保留代码及产品旅程审查，隔离打包与 GitHub macOS 15 真实 PR 运行须核对同 SHA、DMG、种子、独立 IM、退出、升级及清理。没有实物证据时保留 active，设计通过不等于实测完成。无需新增原型或界面录屏。

### 历史问题闭环

- R1-C1 accepted，closed。R2 的专户传输设计已退出本轮，本轮没有新增监听或容量决策者。
- R1-C2 accepted，closed。云候选与 15 合约维持原独立路径，无新增等待回执，按成功上游 ID 补跑。此前 Mini 方案不再作为未来上线依据。
- R1-W1 accepted，closed。M2-offline 可在开发隔离环境和现有 GitHub PR 中完成，M2-mini 单列后续工作。R2 无遗留问题。

### Issues

无。

### Recommendations

无额外建议。

### Author Resolutions

R3 无新增 finding，接受 M2-offline 范围的独立审查。Mini 正式自动接单仍未启用，单文件 package_mac 检查纳入测试。
