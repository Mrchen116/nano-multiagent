# bugfix-963 外部引擎环境继承与内部配置隔离

> 对齐 [incident.md](incident.md) 的追加范围。已有连接恢复和记忆提交按原结论保留。

## Changelog

## 现状分析

### 涉及范围

Node 通过 lifecycle.applyGatewayEnvironment 写入节点设置及配对路径，service-path、local-admin 和 worker-models 组织发现、认证与握手。CliMainRuntime、CliWorkers、CliDreamingRunner 和 DSH local-workers/manager 通过 openCliWorker 启动。自动签名单走 cliSignature。CliProcess 是普通执行与签名共享的进程边界。

### 既有约束

Node 不依赖 DSH 内部实现。cli-runtime 保持零 DSH 依赖，dsh-integration 只使用公开入口。保持节点 PATH、单引擎私密项的目标限制和脱敏、签名及原生协议既有约束。不实例化第二套引擎。不改 UI、模型输入或工具语义。

### 可复用能力

在已有 nativeCliEnvironment 与 RuntimeClient 的恢复通路上记录实际覆盖或新增的少数键。保留 buildServicePath 和现有可执行解析、MCP、终止和签名清理。现有受控 CLI 可从子进程内检查布尔哨兵。

### 相关历史

#788 为旧版 agy 处理 SSH 登录、自动更新和 PyInstaller 解压。按用户新决定交还引擎管理，不把这些环境干预应用于任一普通引擎。D #744 的免密回环模型占位凭据仅用于内置请求。E #745 带入逐场景门禁。#747 改助手创建与内置选项，#748 改模型编辑验证；核对共享的 provider 变量、主引擎选择与探测入口，不接管其模型选择或验证策略。

## 架构总览

节点进程收到的用户环境与 gateway.environment 中的用户配置（含受管代理）合成原生启动基线。bootstrap 写入且 Desktop 禁止用户编辑的 NANO_OWNER_CONFIG_ROOT 属于内部目录。直接启动的外部进程使用该基线。DSH 启动只携带发生覆盖的旧值和新增键的缺失标志，委派外部引擎时恢复到同一基线。最后叠加指定 ACP 的显式变量。签名仅做专项隔离。节点入口之前由 OS 或启动器提供的变量视为基线，不能根据名字推断归属。

## 关键决策

1. 管理进程和探测取用户配置时不叠加内部 owner 目录，避免 Gateway 启动前丢失用户同名值。NodeConfiguration.ownerRoot 继续使用完整配置。实际服务写入内部 owner 目录和浏览器配对路径时记录原值，供直启和委派恢复，DSH 自身仍获得正确的工作流目录。显式配置的空字符串保留，缺失单独表示。Windows 覆盖按不区分大小写处理，POSIX 区分大小写。
2. RuntimeClient 构造完成启动覆盖后记录 provider、内部 .env、DSH_HOME、遥测、检查进程键和 DSH 写入的 DSH_USER_AGENT_SUFFIX 等差异，含恢复载体同名原值。只在受控 DSH 启动时读取本次差量，预加载时取走载体，存于进程内，直接启动不解析用户同名字符串。不得在 argv、工具、日志或持久化介质里写恢复值。保持 DSH 对工具的原生过滤。锁定 dsh-subprocess 0.2.2-rc.5 过滤 GIT_CONFIG_KEY_n 会遗留计数和值，沿用仅针对该组的临时处理，升级后用未补丁的真实 Bash 和 Git 验证配置完整或一致剔除，再移除临时处理。
3. 认证及模型探测移除颜色、更新和 Python 输出覆盖。自定义 ACP 的 PATH 同时用于可执行发现、执行及签名，读取已解析配置而不把秘密字典发给 IM。对显式 ACP PATH，探测实际运行前由节点按该路径解析命令。桌面发现结果、能力目录和明文缓存只使用已公开命令名作为位置提示，不带私密目录；配置指纹包含 PATH，改变搜索路径将使缓存失效，文件不存在时不沿用 ready。普通 ACP 不改 SSH、BROWSER、输出、更新或临时目录；保留独立探测 cwd、MCP 文件等产品自己创建的资源清理。Windows 批处理保留安全引用，对临时指令变量避让同名并在执行前清掉。
4. 自动签名保留临时 cwd、stdin 数据隔离、拒绝工具和会话持久化。Codex 临时 HOME、USERPROFILE 和 CODEX_HOME 仅引用原登录文件，隔离用户规则与 Skill。Claude 延用 safe mode、原生订阅登录和禁用自动记忆，移除与隔离无关的流量、嵌套环境改写。ACP 新会话不提供 MCP、文件或终端能力，拒绝权限。保留用户决定的既有协议差异。

## 接口与数据流

cli-runtime 持有外部启动环境的进程内差量及合并语义。Node 在实际注入点登记，DSH 由 integration 在启动时交接。探测与执行共用原生环境和显式覆盖优先级，CLI 主引擎、外部委派、Dreaming 与签名均通过现有驱动。无需修改 wire、产品 schema 或权限。变更仅涉及进程环境，没有模型可见字段、工具语义或提示词变化。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | platform-exempt | 无设置字段或交互修改，沿用现有节点配置 |
| Desktop (macOS) | shared | 节点探测和执行共用，实测本机受控子进程 |
| Desktop (Windows) | shared | 同一节点实现，验证环境大小写和批处理参数，交给 Windows CI 补平台检查 |
| iOS | platform-exempt | 不在设备上运行节点外部引擎，协议不变 |
| Node (macOS / Windows / Linux) | shared | Node 24 受控进程，macOS 实测及 Linux CI，Windows 平台分支验证 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 引擎环境 | 各路径是否保留用户配置且不串用内部项，内置 Git 与签名约束是否仍成立 | change-design-reviewer 在设计期，change-code-review 与 product-journey-review 在实施后同组 | 验证实际节点 CLI 本地刷新入口、真实 DSH 到外部 CLI、主引擎与签名的实际子进程哨兵，审查原始记录、边界与最终契约 |

关键旅程录屏不适用。环境差异仅存在于操作系统进程内，视频无法观察。使用受控可执行文件与脱敏证据。

## 契约层增量 (delta-spec)

[新增 Gateway 场景](specs/gateway/agent-capabilities.md)，归并计数与对齐标记。无一次性迁移。

## 风险与回退

不再替用户改变 SSH、自动更新和临时目录，外部引擎在 SSH 环境的登录选择、临时文件占用依其自身行为。保持未登录拒绝、超时和关闭处理。失败时按提交撤回本轮环境改动，保持原 Git 修复，不更改用户配置。

## Runbook for Reviewer

无常驻服务。使用本树 pnpm install --frozen-lockfile 和 pnpm --filter @nano/node... run build。用临时 owner、config、工作区、模拟 CLI 可执行文件和无真实凭据的哨兵执行 Node CLI 本地刷新，观察真实登录及模型探测进程；通过实际 DSH 执行委派并检查受控外部进程，主引擎和签名覆盖真实本地子进程。覆盖新装 owner 目录自动生成时用户同名变量存在与缺失、私密 PATH 才可找到的命令、变更路径后的可用性，检查启动结果、公开目录和磁盘缓存无私密目录。读取 .tmp/963 下同版本输出或独立复跑。检查现有 signature、local-worker、worker-models、model-connection-retry、CLI 主引擎和运行时契约。仅观测变量在进程入口是否命中，不授权外发登录或调用付费模型，不使用生产目录。终止测试子进程，清理独占目录。无需 IM 界面或真实模型决策。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-environment | 引擎环境继承 | 既有 963 修复 | 单组 | apps/node、cli-runtime、dsh-integration、相关测试与 Gateway 契约 | [reviewer] 探测与实际执行配置一致，内部项不串用，签名隔离与记忆提交保留。[worker] 子进程对照、既有回归与独立审查，归并契约及归档。 |
