# feat-835 内网 Desktop 发布与升级设计

## 现状分析

- 涉及范围。Windows 构建脚本调用 build-desktop-archives.py 生成包含下载 URL 的 descriptor 和两份归档，再把 Inno 安装包的实际大小和摘要写入 IM 平台清单。desktop-defaults.json 随安装包种子交付；服务端以 IM_NODE_RELEASE_DIR 读取平台清单。
- 既有约束。product-contracts 和 Desktop 分别验证官方 GitHub URL 或安装时显式信任的私有根与其规范版本子目录。私网 HTTP 需显式允许。外部 GitHub 发布流程与默认构建继续沿用。
- 可复用能力。Rust updater 已有进度、完整性验证与分模式更新，Inno 安装器已有停止本安装所属进程、安装后重开入口。HTTP 传输失败当前会清理途中收到的安装包。Fastify 是 IM 产品实际入口，前端 dist 受重新构建影响且缺少字节段能力。
- 相关历史。feat-799 定义私有源信任，feat-821 定义原生升级与热更新，bugfix-812 维护 Windows 覆盖安装生命周期，bugfix-825 验证 Linux 内网新装到首次回复。

## 架构与关键决定

1. Windows 构建增加显式版本目录选项。沿用 BaseUrl 作为安装时信任根，候选清单、描述符及资源链接在该根下使用现有规范 tag。原有平铺私有构建与默认官方构建保留。客户端依据现有 shell 协议代际识别需要更换原生宿主的版本；本次 Windows 原生版本推进一代，Mac 保留自己的现行代际。M2 负责 Rust 宿主、Python 构建元数据、product-contracts 及 apps/node 的受管 Desktop worker 按目标平台对齐：Windows 新代安装后同代可热更、跨代走安装器；macOS 同代仍可热更。
2. 新增 Linux 可直接运行的发布命令，接受候选目录、下载目录、IM 清单目录、受信发布基址。先校验安装包、描述符及两份归档的名称、来源、相互引用、版本和实际大小/摘要，以及候选私有 defaults 的根。文件先落在暂存区，完整校验后以不可覆盖的版本路径提供，允许相同字节重复发布。匿名通过实际 URL 验证文件后才以同目录原子替换激活平台清单。并发写入不会覆盖同一版本的不同字节；失败保留上一版及其资源，报告阶段与文件。defaults 只作为打包时的信任配置，不能从下载路由下发。
3. Linux IM 显式设置 IM_DOWNLOAD_DIR 才注册静态下载；仅在 /downloads/ 下分发规范 tag 下的 Desktop 安装包、描述符与归档。固定目录边界、拒绝符号链接逃逸，仅 GET/HEAD，通过文件流提供大小、单段 Range/206 和 416，支持 If-Range 回落到完整响应。路由不选版本、不代理外部 URL。仅配置目录不改变既有 IM_RELEASE_BASE_URL 信任或来源。
4. Rust 安装包下载以已验证目标摘要与大小识别部分文件，逐块持久化、按现有长度重新请求。短暂网络失败有界自动重试，用户主动重试可继续。只追加与目标范围和总长吻合的 206；服务器忽略 Range 返回 200 时从头写。完整性验证覆盖前缀和新收到的后缀，校验通过才原子转为可安装文件。中断保留合适的部分文件，损坏内容丢弃。保留原有取消、来源、重定向、缓存及安装器退出/重启边界。设置与用户菜单等现有入口先按 failed phase 决定失败文案与重试，再按 installer mode 展示正常下载/安装；点击失败态重试直接重试对应下载。使用现有更新面板显示进度，终态能区分传输中断、错误网页、长度或摘要不符、写文件/安装失败，给出针对该阶段的下一步。
5. 验收分两代。历史客户端按已有逻辑完成一次正常原生升级。另将带修复、尚未推进 shell 代际的候选作为已安装旧版，同一新版本触发真实原生更新；两组使用同一受信根，实际下载安装器，无手改清单、无模拟启动。恢复传输须在发布端或透明故障记录中看到客户端发起非零 Range、返回匹配 206，且有实际安装后版本与身份连续性的证据。

## Changelog

2026-11-30（M1）：实测发现服务能读取静态文件时仍可能拒绝清单。发布器在切换前让运行中的 IM 从暂存目录读取候选，沿用正式入口的版本与信任校验。私有版本化构建重建工作区和前端，避免复用旧版 worker。

2026-11-30（M2）：Windows 10 实测发现，覆盖安装器无法经用户的 runtime 目录联接启动 Node。保留原有安装前准备顺序，从本次校验过的运行环境归档临时取出 Node 与 layout.mjs 来完成版本目录准备，归档内容和已绑定电脑的路径继续沿用。

## 接口与数据流

构建机 → 管理员候选目录 → 发布命令校验并存入下载目录 → Linux IM 提供固定版本文件 → 发布命令校验实际响应 → 原子激活 IM 平台清单 → Windows Desktop 发现更新、下载、安装及重开。发布和读取分开，多文件发布以客户端可见清单的切换作为生效点。

## 五端对齐矩阵

| 端 | 方式 | 行为 |
|---|---|---|
| Web | shared | 安装页面复用 IM 当前版本链接 |
| Desktop (macOS) | shared | 继续使用当前平台清单、共享源校验；平台安装入口保持现状 |
| Desktop (Windows) | native-sync | 私有发行、原生安装包续传和升级 |
| iOS | platform-exempt | 现有 iOS 发行入口 |
| Node (macOS / Windows / Linux) | shared | Desktop 受管 worker 按目标平台代际校验；轻量 Node 独立发行 |

## 本次审查安排

独立代码审查核对最终 delta、版本选择、发布事务、权限/目录边界、续传及完整性。独立旅程审查在专属 Linux IM 和 Windows 上操作真实安装与更新入口，复核故障和旧身份恢复；本轮底层传输和发布变更沿用现有 UI，无新布局。

## 契约层增量

- [IM 安装来源与发布](specs/im/agents-nodes.md) 对应 docs/specs/im/agents-nodes.md。
- [Desktop 续传与失败](specs/im/desktop-client.md) 对应 docs/specs/im/desktop-client.md。

## 风险与回退

旧版首次过渡仍依赖旧下载器。无 Range 来源可从头下载；可从受信安装入口手工覆盖安装。管理员可将当前平台清单恢复到先前完整且仍可读的版本。公网继续使用现有 GitHub 流程。

## 一次性部署迁移

无。仅选择内置分发的部署配置专用下载目录。

## Runbook for Reviewer

隔离目录保存 IM 数据库、发布清单和 downloads；Windows 用专属虚拟机/用户。Linux 构建后以 IM_PUBLIC_URL=http://172.30.0.2:29351、IM_ALLOW_PRIVATE_HTTP=1、IM_RELEASE_BASE_URL=http://172.30.0.2:29351/downloads/、专属 IM_DB_PATH、IM_NODE_RELEASE_DIR、IM_DOWNLOAD_DIR运行 node apps/im-server/lib/main.js serve --host 0.0.0.0 --port 29351。健康检查 GET /health，结束时向本轮 IM PID 发送 TERM。公网默认在独立实例使用合法官方清单并检查安装和版本发现入口。故障测试在专用连接中止一次安装包传输，收集两次请求、校验字段、Windows 升级前后版本和正常 UI。使用专属 IM 账号登录并在 UI 绑定测试机，记录 owner、node 标识及在线状态；升级后检查同一账号与原电脑恢复在线。注入一次 200 错误网页并在实际界面查看失败提示、点击重试。证据保存在仓库外的 feat-835-private-desktop-release 目录。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-private-publication | Linux 发布与单机分发 | 无 | A | 私有构建选项、发布工具、IM 下载、部署说明 | [worker] 漏包、损坏、外部读取失败均不切换清单；Range/HEAD 验证；[reviewer] 单机实发与漏包后旧版可下载，公网默认 GitHub |
| M2-installer-transfer | Windows 安装包续传 | 无 | A | 原生安装包下载、既有进度与错误提示、Windows shell 代际 | [worker] 传输异常、恢复与错误内容校验，Windows/macOS 受管 worker 同代与跨代判定；[reviewer] 旧版正常升级、半途断网后非零续传、错误网页后可见失败提示和重试，新宿主真正启动并保有登录与绑定 |
