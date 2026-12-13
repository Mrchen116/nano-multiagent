# bugfix-960 首发安装与分发技术方案

对齐 [incident](incident.md)。

## Changelog

2026-12-14 M1 候选实测补充免密本地模型首聊。原件为隔离候选的 details.png、http.log 与模型日志。其余决策保留。

## 现状分析

### 涉及范围
Desktop 的 Rust 预设与宿主 HTML、共享 Web 连接文案、IM 导出、根 Compose、Docker 和桌面发行工作流及安装说明。

### 既有约束
保持默认本机、私有地址安全分类、邀请确认、Mac 两种渠道和 #737 的授权隔离。仅限新装，无模型输入、工具、协议或随包 Skill 变化。

### 可复用能力
复用 docker-im 的手动版本构建与 PR smoke、node-release 的显式版本和提交、现有分包校验和匿名校验。沿用现有界面，仅替换地址，无新布局或原型。

### 相关历史
bugfix-811 区分 Mac 测试、未公证与已公证。bugfix-954 处理统计发行及覆盖安装。审计 13 按当前实现验证，不改发行政策。

## 架构总览

先由获授权的维护者使用 docker-im 在选定提交构建同版本公开镜像。node-release 校验该镜像后把固定引用传递给两端打包和发布器。发行新装 Compose 和两端桌面导出均消费此引用，不依赖 tag 推送能否触发另一个工作流。

## 关键决策

- Docker 工作流写 OCI source、revision 和 version 标签，版本为去掉 v 的版本号；PR 只构建本地候选。正式发行从固定官方 GHCR 仓库按 X.Y.Z 匿名读取多架构索引，计算 SHA-256，按摘要用 skopeo inspect 核对 linux/amd64 和 linux/arm64 的实际配置及三个标签。缺失或错误则阻止发行。标签是受信仓库内的构建元数据，不提供独立签名证明。
- 发布时附上已固定镜像的 docker-compose.yml，复用现有匿名校验。源码模板要求显式 CREWDEN_IM_IMAGE；中英文 README 与运维统一指向同次发行，保留显式镜像和内网配置。既有 IM 官方清单在线发现策略不变。
- 桌面归档内的 .nano-release.json 随实际应用版本携带固定引用，发布前同时检查两端真实 app 归档的提交、版本、镜像与外部清单。IM 从当前包读取引用，生成的初始化和服务两处默认相同；源码或未绑定的本地候选要求显式指定，迁移指南和复制命令旁的中英文条件提示说明「自建包未绑定镜像时，先在目标服务器导出 CREWDEN_IM_IMAGE」，不新增协议或配置界面。镜像不会启用统计或改变接收方。

- 新装免密回环模型复用 model.setup.stage 已写入的本地占位记录。保存时和后续构造运行配置时都避免让 apiKeyEnv 遮蔽该记录。已有手写配置未标记 credential_stored 时仍沿用启动环境占位，已保存的免密配置显式为 false，真实密钥仍走原路径。保持 Gemini 必填、原接入范围和用户侧无密钥语义。模型收到的消息与工具集合不变，不修改 DSH。

## 接口与数据流

docker-im → GHCR 版本 → node-release source 校验 → workflow_call 传递镜像摘要到 desktop-candidate → build-desktop-archives → 桌面内置 IM 导出。发布器将同一引用代入根 Compose，与安装器一起验证。Rust 复用官方地址常量，宿主与 Web 示例保持一致；不覆盖已选远端，不向官网发探测请求。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | shared | 共享 Desktop UI 地址示例和官网入口核对 |
| Desktop (macOS) | native-sync | 候选 DMG、隔离启动与真实导出 |
| Desktop (Windows) | native-sync | 共用 Rust 及归档，Windows CI 安装启动 |
| iOS | platform-exempt | 官方地址已一致，入口沿用有效 HTTPS 配置，无原生改动 |
| Node (macOS / Windows / Linux) | shared | 三端共用模型保存和路由，检查免密回环首聊与必填密钥回归 |

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 分发 | 地址是否一致，发行能否拒绝错包，用户实际导出与新装是否固定同一来源，原统计行为是否保留 | change-code-review + product-journey-review 实施后 | 独立读取原件、实包导出、安装入口、浏览器和测试，见 Runbook。Docker 和 Windows 平台用 Draft PR 验证，交付前复查日志。 |

关键旅程录屏：Mac 候选共享 Web 面 1440×900，记录首次进入与连接入口或导出，无布局变更无需前后对照。

## 契约层增量 (delta-spec)

docs/specs/im/desktop-client.md 在本机团队与导出场景补充官方远端缺省及双服务默认固定同次发行镜像、显式覆盖。docs/specs/im/agents-nodes.md 在显式发布场景补充两架构同版同源与固定摘要 Compose。认证、统计、gateway/agent-capabilities no spec delta。恢复已验证模型可立即使用的保证。

## 风险与回退

若镜像尚未就绪，先停止发布，核对来源后重建对应候选；旧版本保持原状。私有或开发构建须告知目标镜像。正式镜像、Apple 凭据、干净 Windows 真机与 iOS 实际下载隔离为上线前检查，不以 PR 代替。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| Mac 候选 | dist/desktop/Crewden.app/Contents/MacOS/crewden-desktop --isolated-root "$PWD/.e2e-960/iso" --stop | bash .e2e-960/host.sh | .e2e-960/iso/desktop/host-state.json |
| 隔离接收 IM | kill "$(cat .e2e-960/im.pid)" | bash .e2e-960/im.sh | curl -f http://127.0.0.1:19601/health |

验收前置为本工作树 Node 24、Rust、Python 3.12、dmgbuild 和浏览器。仅使用隔离目录与回环。原件在 .e2e-960/evidence。新装用本机 MLX 模型（bash .e2e-960/model.sh，127.0.0.1:19602/v1，kill 服务 PID 停止）验证免密连接、首聊与停接收端；复核真实模型记录及 UI，补测新建、保存后投影和 Gemini。真实打包时使用明确标注的测试摘要，检查实际迁移 tar 和新装 Compose，验证错误来源、缺架构及缺配置，绝不发布。经候选 bootstrap 进入本机团队，检查地址、首聊和授权回流，受控模型与真实上游分开记录。检查隔离官网有无 iOS 配置及统计跳转。Windows 与 Docker 本机无执行环境，PR 运行安装器 smoke、标准及迁移 Compose 真实启动、登录和统计。先用测试摘要解析两种 Compose 的 config --images，再显式覆盖本地镜像启动，分开记录未实测的正式 GHCR 拉取与签名等条件。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-distribution | 安装到分发 | 无 | 单组 | Desktop、Web、Node 模型、IM 导出、发行工作流和说明 | [reviewer] 免密回环模型验证后可直接首聊，远端缺省一致，导出和新装同源，错误候选阻断，平台和授权边界如实呈现。[worker] 窄测、实包隔离验收、平台 CI 和证据归档。 |
