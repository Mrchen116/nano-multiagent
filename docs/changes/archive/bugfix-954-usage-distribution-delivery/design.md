# bugfix-954 使用统计发行与回流闭环

> 对齐: incident.md

## Changelog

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

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | shared | 既有授权与管理员看板，协议不变 |
| Desktop (macOS) | native-sync | 实包启动与受管 IM |
| Desktop (Windows) | native-sync | 官方和私有候选覆盖安装检查 |
| iOS | platform-exempt | 不更改客户端协议、状态或原生页面 |
| Node (macOS / Windows / Linux) | platform-exempt | 不修改节点生命周期、协议和信任来源 |

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 发行回流 | 配置是否送达、来源和授权是否独立，指标能否回流且故障隔离 | change-code-review + product-journey-review 实施后 | 受审 diff、真实 Mac 候选、回环 IM、浏览器看板、HTTP 记录及窄测，见 Runbook。Windows 安装和 Docker 实跑另按可用平台列证据，缺口明示 |

关键旅程录屏：Mac 候选 Desktop Web 面 1440×900，连续展示安装统计说明、同意和撤回。既有 UI 不改版，录启用后流程，另保留未配置与已配置同状态截图和管理员看板截图。

## 契约层增量 (delta-spec)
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

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 发行到看板 | 无 | 单组 | workflows、打包与检查、Desktop、IM、Compose 及 Docker smoke、测试和文档 | [reviewer] 两端发行选择有效、官方无私有来源，授权独立，代理隔离及五类指标回流，弱网不阻断业务。[worker] 正反例、候选与受管 IM 实测、导出验证、限速测试及证据。 |
