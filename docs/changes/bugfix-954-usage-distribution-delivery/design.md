# bugfix-954 使用统计发行与回流闭环

> 对齐: incident.md

## Changelog

M2 用户明确以一次选择代替各自开关。下述 M2 决策覆盖 M1 的独立授权交互、验证与录屏安排。保留独立统计主体、接收方和权限隔离。

## 现状分析

### 涉及范围
node-release.yml 调用 desktop-candidate.yml，两端打包最终都调用 build-desktop-archives.py。Windows installer-lifecycle 同时检查候选目录和安装后两份配置。标准 docker-compose.yml 和 docker-migration-export.ts 没有统计变量。usage.ts 以 req.ip 限速。

### 既有约束
遵守 im/usage-telemetry 授权、异步队列、匿名字段与留存。发行输入不改版本、签名、更新信任或下载来源校验。无模型输入、随包 Skill 或离线评测变化。

### 可复用能力
沿用 defaults、宿主 usage.rs、local_im.rs 管道、IM worker、下载路由和管理员看板。抽取 identity-routes 的精确受信 peer 判定供接收端共用，Fastify trustProxy 保持关闭。

### 相关历史
feat-935 已建立独立授权和快照指标。本次验证实际发行组合，修复发现的同链路断点。

## 架构总览

正式选择 → 复用候选工作流 → 两端打包 → seed 配置 → 宿主和受管 IM → 现有 ingest → 管理员看板。独立 IM 通过部署环境选择发送或接收角色。

## 关键决策

- 正式发布要求选择 enabled 或 disabled。启用使用仓库变量 CREWDEN_USAGE_RECEIVER_URL、CREWDEN_USAGE_WRITE_TOKEN，渠道 official。写入令牌可从包中提取，必须是独立可公开的写入值。PR 仅使用保留测试域名与假值，普通手工候选默认关闭。关闭不继承正式配置。对选定提交检查实际候选元数据，防止旧脚本忽略参数。保留 Mac 公证和发布资产校验。
- 统一验证精确 ingest 路径、地址与令牌成对、可写入 HTTP 头的令牌及渠道。定制包沿用显式私网 HTTP 开关与独立私有来源配置。官方候选仅允许预期四个统计字段，Windows 覆盖安装后 seed/home 均须与候选完全一致，原私有策略检查和 Node 信任检查保留。
- 两种 Compose 透传 IM_USAGE_RECEIVER_URL、IM_USAGE_CHANNEL、IM_USAGE_TOKEN、IM_USAGE_ALLOW_PRIVATE_HTTP、IM_USAGE_ACCEPT_TOKEN、IM_TRUSTED_PROXY，默认禁用，导出只写占位符。IM 发送地址缺写入令牌时不开放发送授权，接收令牌独立控制下载计数。部署者只信任专用、覆盖客户端头的代理，public-server 沿用本地 Tunnel 配置。
- 维持鉴权后每来源每分钟 60 次和全局来源表上限。共用出口 NAT 仍按同一来源计，不用可自行构造的主体标识分桶。无效、重复、未受信头回到直连地址。

## 接口与数据流
沿用 HTTP schema 和现有授权 UI。安装选择随安装目录和接收方，在本机创建或切换团队时保留；受管 IM 仅接收明确配置与本机授权，账号和团队仍各自申请。验证关闭、重新选择及弱网时的待发处理，不对聊天路径增加同步网络。

## M2 一次知情选择

### 界面和授权语义

基线 d2494b2ca（原件见 .e2e-954/evidence 的 before 和上轮授权录屏）。保留现有 settings-card 和引导操作区，单个「帮助改进 Crewden」后紧邻「了解详情」。所有者选择前说明「还会分享你创建的团队的成员人数等匿名汇总，不含名单，也不会替成员开启个人统计。」普通成员、管理员省略该提示。详情列明个人或安装范围、接收方、90 天、关闭和已发送边界，默认折叠。预选、跳过、创建按钮不变。现有组件简化，交互已明确，直接按真实前后画面验收，无需新原型。无新增模型信息。

### 服务端单次提交

沿用 GET/PATCH /im/v1/usage/consent 和现有 enabled、receiver、policy_version 1，扩展 Accept 仍为 application/json; usage=2。团队字段只读，移除单独团队变更入口，旧 scope 请求拒绝。既有 Swift 生成文件无需变化。校验活动身份和开启接收方，IM 从 teamRole 判断 owner，成员或普通管理员只改本人。一次 worker 消息、同一统计库事务保存个人与本人所建团队；提交成功才发新样本，失败回滚。关闭先暂停并中止相关在途、清待发，即使队列满也不丢暂停；失败保留暂停和可重试状态。启动、GET、采样、登录或切换不补授团队权限。原个人同意仍仅个人；原仅团队同意不作为个人同意，关闭孤立队伍授权。接收方变化失效清理，保留匿名及成员筛选。

### 桌面和部分失败

安装目录和本人 IM 仍是不同持久化位置。桌面一次显式选择写宿主，只有已核实且展示过说明的当前所有者、接收方和安装一致时才向 IM 提交一次本人选择；受邀成员的安装选择不新开远端账号。无需第二条团队 PATCH。没有安装配置时不以连接地址推导，仍可管理已明确配置的 IM 账号。切换不重问或补授权。一个开关反映当前可管理的授权并集，历史仅个人和未包含的汇总明确提示，不能显示已包含。已有本人授权即使与安装不一致也能关闭，详情区分实际接收方。不能跨身份写其他团队。关闭时同步停本机与当前已授权本人及汇总；即使前台切到受邀团队，本机受管 IM 也通过现有宿主管道收到撤回本机关联授权的信号，重启不恢复已撤回授权。

同一次操作冻结本人、接收方和桌面上下文。设置写入等待各目标确认，关停先暂停本客户端并尝试两处，失败不宣称全部成功，显示重试；开启失败不得自动重试新的接收方。首次流程异步提交，统计失败不阻塞创建或聊天，未确认在设置可重试。仅在用户明确提交时扩大范围。若原个人已同意且团队未开启，设置如实说明现有范围，需重新开启才能纳入。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | native-sync | 首次与设置单开关、授权失败重试及看板 |
| Desktop (macOS) | native-sync | 实包启动与受管 IM |
| Desktop (Windows) | native-sync | 官方和私有候选覆盖安装检查 |
| iOS | platform-exempt | 955 负责原生页面，复用现有本人接口与响应，不修改其文件 |
| Node (macOS / Windows / Linux) | platform-exempt | 不修改节点生命周期、协议和信任来源 |

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 发行回流 | 配置是否送达、来源和授权是否独立，指标能否回流且故障隔离 | change-code-review + product-journey-review 实施后 | 受审 diff、真实 Mac 候选、回环 IM、浏览器看板、HTTP 记录及窄测，见 Runbook。Windows 安装和 Docker 实跑另按可用平台列证据，缺口明示 |
| 单开关 | 选择前能否理解、仅有一个开关、所有者与成员边界、失败隔离与真实人数 | change-code-review + product-journey-review + frontend-experience-review 实施后同组 | Mac 实包和 Web 活栈，核对不同角色、撤回、失败和接收端汇总；.e2e-954/evidence 原件与测试 |

关键旅程录屏：Mac 候选 Desktop Web 面 1440×900，连续展示安装统计说明、同意和撤回。M2 另录单开关操作，提供同状态引导和设置前后截图及看板。

## 契约层增量 (delta-spec)

M2 覆盖原「安装、团队和账号指标独立授权与汇总」，见本单元同一 delta 和以上选择规则；同步运维说明。
specs/im/usage-telemetry.md 增加发行配置和受信代理保证，归并至 docs/specs/im/usage-telemetry.md。现有授权与指标不变。

## 风险与回退
关闭发行配置重建或撤去对应部署变量。令牌非业务秘密，限制写入作用域；不在本次触发正式发布。未取得生产值时只用隔离配置。

## 一次性部署迁移
无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 本地接收 IM | kill "$(cat .e2e-954/im.pid)" | bash .e2e-954/im.sh | curl -fsS http://127.0.0.1:19541/im/v1/public/install |
| 候选宿主与受管 IM | dist/desktop/Crewden.app/Contents/MacOS/crewden-desktop --isolated-root "$PWD/.e2e-954/iso" --stop | bash .e2e-954/host.sh | .e2e-954/iso/desktop/host-state.json 的 ready 与 context |

验收前置：Air Node 24.22.1、Python 3.12、cargo、dmgbuild、浏览器，现场脚本和原件在忽略目录 .e2e-954，仅使用隔离数据。本机无 Windows 与 Docker daemon，由 Windows PR CI 执行安装。扩展 .github/workflows/docker-im.yml 现有 smoke，在标准和实际导出的两套 Compose 启动本次镜像，显式传测试令牌和容器内回环地址，检查初始未授权、团队授权并轮询管理员汇总验证收发；导出归档不得混入统计库或原令牌。使用本分支 validation_only 或 PR 检查，不推镜像。以 Actions 的 run、job 日志复核，CI 未完成时明确标待验，失败跟进修复。

Review 驱动方式：从打包目录与内置 seed 核对来源，在已启动的真实候选中经 bootstrap 进入授权路径，核实受管 IM、断开接收端后恢复及管理员 /settings/usage。结合独立 IM 账号与团队授权、下载请求、代理与撤回回归测试。仅用隔离回环，不连接生产。

M2 复核同一个本地接收端，新增独立团队 Web IM（bash .e2e-954/team.sh，停止 kill "$(cat .e2e-954/team.pid)"，19542/health）。使用真实所有者和受邀成员、已授权与未授权、新装及重启，核对个人、安装与成员数。浏览器桌面 1440×900 和窄幅检查；中断保存、接收变化、停用、本人已开及未授权成员由受控网络与窄测共同覆盖。切换前后确认没有自动授予，旧选择的副本仅用于验证不扩权。CI 的两套 Docker 容器改为单次本人提交，验证回流。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 发行到看板 | 无 | 单组 | workflows、打包与检查、Desktop、IM、Compose 及 Docker smoke、测试和文档 | [reviewer] 两端发行选择有效、官方无私有来源，授权独立，代理隔离及五类指标回流，弱网不阻断业务。[worker] 正反例、候选与受管 IM 实测、导出验证、限速测试及证据。 |
| M2 | 单一授权 | M1 | 单组 | IM、Web、Desktop、Docker 验证、统计契约 | [reviewer] 选择前说明明确，只有一个开关，不扩权、可撤回，所有者真实人数与权限边界可核。[worker] 事务失败与重试、既有授权、受邀与失效、弱网、接收变化回归，真实浏览器和候选画面与数据。 |
