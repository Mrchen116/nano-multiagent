# feat-835 设计审查

## Round 1

| 项 | 记录 |
|---|---|
| Reviewer | 独立 reviewer，gate835 |
| Target | 68a553093 产品基线，3fa9d21ae 首文档，以及当前 worktree 的 design、两份 delta 和 milestone |
| Review mode | full，首次 Gate 2 |
| Started / completed | 2026-11-30T15:34:02+09:00 / 2026-11-30T15:36:36+09:00 |
| Duration | 2 分 34 秒 |
| Verdict | Issues Found，0 CRITICAL / 4 WARNING |

### Coverage

- **一键完整发布。** Windows 脚本打包后才将实际 exe 的大小和摘要写入对外清单，归档脚本同时生成 descriptor、两份归档和安装信任配置。候选先校验、固定版本路径不可覆盖、匿名复读成功才替换 IM 清单，足以支持漏包后旧版继续服务及补齐后重发。公网脚本已有匿名下载、校验、原子提升的独立路径。发布选择由管理员负责，静态路由只提供文件，职责清楚。
- **单机内网与公网。** 真实入口 main.ts 调用 createServer，server.ts 用同一 releaseDirectory 注册 install、onboarding 和 node-update。install.ts 从各平台清单生成材料。Rust 客户端由当前 IM 读平台清单，再校验官方固定 tag 或安装时已信任的根及其规范子目录。内置分发显式启用、默认模式沿用官方清单，方案可复用这条路径，无需在线上安排测试写入或一次性迁移。
- **Windows 升级。** Rust classify_target_release 以协议代际分流热更新与安装器，安装器路径验证完摘要后交给现有启动入口。采用历史客户端的正常升级与带续传能力的旧候选的中断升级，可以分别证明兼容性与续传。按半程断开、实际非零 Range / 匹配 206、最终宿主版本及登录和绑定核实结果，具备可判别性。客户端展示失败的证据缺口见 W2。
- **契约及实施衔接。** 两份 delta 对应现有 canonical 文档，MODIFIED 保留原有五个场景。独立文件服务器和可选同机下载均能满足现有入口，下载实现未锁死为特定库。现有发布路径适用范围见 W4。M1 与 M2 可并行开发，端到端退出须汇合两个成果；涉及共用构建元数据的代际分工见 W1。
- **体验设计及证据范围。** 现有 Desktop 面板包含进度、下载、取消和安装操作，所需设计判断是各终态与重试行为。无需为本次传输变更新建视觉原型。此轮是设计审查，未运行 Linux/Windows 实机旅程，未作产品验收。

### Issues

- **R1-W1 · Windows 代际没有覆盖受管更新的另一个生产消费者。** 设计第 12、30、57–58 行将 Node 列为豁免，并让两个 milestone 分别负责构建选项和代际。实际由 apps/node/src/update-worker.ts:181、212、376 在受管 Desktop 的远端更新路径上用同一 TypeScript 常量校验 Windows 和 macOS。若只改 Rust 和 Python，刚升到新代的 Windows 可在 IM 看见同代热更新，执行时却报 Incompatible target；直接提升共享常量会影响 Mac。明确按目标平台解析代际并对齐宿主、构建元数据和受管 Desktop worker，指定负责方、两端同代及跨代验证。
- **R1-W2 · 既有主要更新面板会遮住安装包失败。** Rust 下载失败保留 installer mode，同时设 failed phase（updater.rs:1908 附近）。设置卡和用户菜单分别在 desktop-client-update-card.tsx:177、desktop-update-pill.tsx:715 先处理 installer，后处理 failed，可能将失败显示为普通可升级。当前 worker 退出只写“错误内容校验”，旅程只验证可恢复的断网，均可在错误网页或损坏包无法显示阶段与恢复动作时通过。请明确失败态优先及用户实际点击重试后的行为，并为受影响的真实入口安排一个错误响应的界面/交互验证。可沿用现有布局。
- **R1-W3 · 隔离 Linux 启动缺必需的服务地址。** Runbook 列出监听地址和发布基址，缺少 IM_PUBLIC_URL。apps/im-server/src/server.ts:47–52 在该变量缺失时直接退出。补齐 Windows 可访问的 IM origin、对应的私网开关和下载根，明确如何用专属账号建立并核对升级前后的登录和绑定。lib/main.js 与 /health 均为有效入口。
- **R1-W4 · 新发布条款覆盖了范围外的已有私有发布方式。** agents-nodes delta 的“管理员发布一组私有 Desktop 文件”包含 Mac 私有发行和原有平铺流程（macOS 脚本同样支持 --base-url）。该条件会要求这些既有路径也执行整组在线验证与清单切换，而首文档交付 Windows 私有发行工具，设计保留原有平铺。将新场景前提收窄到本次的 Windows 完整发布入口，同时保留对共享来源信任及公网默认的约束。

### 历史问题闭环与建议

首次审查，无历史问题，无附加建议。

### Author resolutions after Round 1

- R1-W1 在架构、五端矩阵与 M2 加入按目标平台代际选择的受管 worker，以及同代/跨代验证。
- R1-W2 明确失败态优先、直接重试和错误网页的真实界面验收。
- R1-W3 补齐 Linux 的实际入口、服务地址、私网开关、专属账号绑定和恢复检查。
- R1-W4 将发布事务限定到本次 Windows 完整发布工具。

## Round 2

| 项 | 记录 |
|---|---|
| Reviewer | 独立 reviewer，gate835 |
| Target | 2770f5969，当前 design、agents-nodes delta 与 M2 退出标准 |
| Review mode | closure，四处修订均对应上轮问题，发布事务、下载协议与用户需求无实质变更 |
| Started / completed | 2026-11-30T15:37:57+09:00 / 2026-11-30T15:38:16+09:00 |
| Duration | 19 秒 |
| Verdict | Approved，0 CRITICAL / 0 WARNING |

### 历史问题闭环

| Issue | Author resolution 与核查结果 | 状态 |
|---|---|---|
| R1-W1 | 设计决定 1、五端矩阵和 M2 已将 Rust 宿主、Python 构建元数据、product-contracts 与受管 Desktop worker 交给同一 milestone 按目标平台对齐。worker 的三处代际判断均在该边界内。验收要求 Windows/macOS 各自同代、跨代判定。 | closed |
| R1-W2 | 设计决定 4 要求设置与菜单先展示 failed，再处理正常 installer 模式；失败态重试对应下载。Runbook 增加真实 200 错误网页、观察提示、点击重试，M2 reviewer 退出标准包含该旅程。 | closed |
| R1-W3 | Runbook 的服务 origin、私网开关、下载根和监听端口一致，入口使用包实际产出的 lib/main.js 及 /health。验收从专属账号绑定起步，升级后比对 owner、node 标识和在线状态。 | closed |
| R1-W4 | agents-nodes delta 将整组发布的前提限定为 Windows Desktop 完整发布入口。既有 Mac 或平铺私有安装继续受原有版本与信任规则约束，官方默认入口仍指向服务选定的 GitHub 版本。 | closed |

retained_from: Round 1。已比较基线变动，Round 1 核查的 IM 服务、更新宿主、受管 worker、构建元数据与更新面板在两基线间无差异。产品端漏包、断线续传与旧版升级均须按 M1/M2 执行后取得实测证据。本轮无新增问题或建议。
