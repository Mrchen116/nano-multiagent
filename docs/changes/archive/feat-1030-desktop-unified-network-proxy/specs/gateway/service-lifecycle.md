## MODIFIED Requirements

### Requirement: macOS Gateway 的登录自启意图和稳定运行环境由本地配置拥有

`gateway.autostart` 选择 Gateway 是否在当前 macOS 用户登录后自动运行，缺省值为
`true`；`gateway.environment` 提供手工后台运行和登录自启共同使用的稳定运行环境。
配置变更只在下一次有效启动或 `restart` 时应用，显式 `--foreground` 不修改登录服务。

#### Scenario: 缺省配置默认开启登录自启
- **GIVEN** macOS Gateway 配置没有写 `gateway.autostart`
- **WHEN** 运维者在 Gateway 已停止时执行默认启动，或执行 `restart`
- **THEN** Gateway 在当前用户的登录服务下运行，启动结果明确显示登录自启和意外退出恢复已启用

#### Scenario: 显式开启登录自启
- **GIVEN** macOS Gateway 配置设置 `gateway.autostart: true`
- **WHEN** 运维者在 Gateway 已停止时执行默认启动，或执行 `restart`
- **THEN** Gateway 在当前用户的登录服务下运行，启动结果明确显示登录自启和意外退出恢复已启用

#### Scenario: 显式关闭登录自启
- **GIVEN** macOS Gateway 配置设置 `gateway.autostart: false`
- **WHEN** 运维者在 Gateway 已停止时执行默认启动，或执行 `restart`
- **THEN** 当前 Gateway 仍以普通后台方式运行，启动结果明确显示登录自启已关闭
- **AND** 当前用户下一次登录时不会因此配置自行启动 Gateway

#### Scenario: 登录自启关闭未完整应用时不虚报成功
- **GIVEN** macOS Gateway 配置设置 `gateway.autostart: false`
- **WHEN** 运维者执行有效的默认启动或 `restart`，但原登录服务无法停止或其持久定义无法删除
- **THEN** 命令返回非零且不显示登录自启已关闭
- **AND** 产品不启动可能与旧登录服务竞争的普通后台 Gateway

#### Scenario: 只编辑配置不改变当前运行方式
- **WHEN** 运维者修改 `gateway.autostart`，但尚未在停止状态执行默认启动或执行 `restart`
- **THEN** 当前 Gateway 的运行方式保持不变，产品不把尚未应用的配置显示为已生效

#### Scenario: 配置环境在两种后台模式中保持一致
- **GIVEN** 配置提供一个或多个 `gateway.environment` 字符串键值
- **WHEN** Gateway 经普通后台模式或 macOS 登录服务启动
- **THEN** Gateway 运行时及其子进程都使用这些配置值，且配置值优先于同名的启动进程环境
- **AND** 登录服务定义和启动反馈不复制或显示这些配置值
- **AND** 本次显式 CLI 控制优先于同名配置环境，不能被配置静默取消
- **AND** 未显式配置 `PATH` 时，macOS 登录服务仍可发现系统目录及 Homebrew 常用目录中的命令

#### Scenario: 持久代理配置作用于真实网络客户端
- **GIVEN** 无头节点（非 Desktop 宿主托管）通过 `gateway.environment` 显式启用 `NODE_USE_ENV_PROXY=1` 并提供 HTTP/HTTPS 代理及 NO_PROXY
- **WHEN** Gateway 应用配置后发出 HTTP、原生 fetch 或通道 WebSocket 请求
- **THEN** 公网请求使用配置的代理，包括配置应用前已经初始化的原生客户端
- **AND** NO_PROXY 匹配的本机/内网请求直连，工具子进程继承同一环境
- **AND** 配置代理不可用时请求明确失败，不静默降级公网直连

### Requirement: Desktop 受管节点按单实例接管已有配置并复用已下载运行环境

#### Scenario: 平滑接管同一 IM 连接的已有后台节点配置
- **GIVEN** 本机对应 IM 连接目录下已存在由命令行脚本或 Windows 轻量后台安装器建立的节点配置、凭据与工作区
- **WHEN** Crewden Desktop 在同一用户权限下接管该连接配置并启动本机节点
- **THEN** 在同一配置级生命周期锁下先正常停用旧的独立后台启动入口，再以受管版本启动唯一节点实例，完整保留原 `node_id`、设备凭据、模型配置与工作区目录，不出现双实例竞争

#### Scenario: 纯业务与应用界面更新复用既有运行环境缓存
- **GIVEN** 本机已存在校验通过的受管运行环境缓存，且 IM 指定的新 Desktop 版本继续引用相同运行环境摘要
- **WHEN** 用户执行 Desktop 受管更新
- **THEN** 更新过程直接复用本地已有运行环境缓存，仅下载并校验发生变化的应用或桌面壳归档及版本描述元数据

#### Scenario: 本机配置原子更新与启动失败回退
- **WHEN** 本机管理入口提交一级委派 Worker 框架、运行环境变量、专用自动审批模型变更（以及无头节点的代理变更）
- **THEN** 节点先完成完整配置与模型引用校验再原子写入；若需要重启且新进程未能在超时内完成初始化与运行时就绪，自动恢复更新前已验证可用的配置并重新拉起原可用实例，向调用方返回明确失败原因

#### Scenario: Desktop 受管节点统一接入宿主本地动态代理并在异常重启或早起后自动对齐代次
- **GIVEN** 节点由 Crewden Desktop 托管运行（macOS 经受管启动环境注入，Windows 经托管宿主读取本机受保护运行时代理描述文件）
- **WHEN** Gateway 或受管更新 Worker 应用环境并发起公网 IM HTTP/WS、模型请求、自动更新、`web_fetch`/`web_search`、托管外部渠道或派生本机 CLI 子进程请求
- **THEN** 受管节点优先采用宿主提供的本地动态代理入口并忽略遗留 `config.yaml` 中的旧托管代理键，使桌面端切换系统代理、手动代理（含 SOCKS5 与 Basic 认证）或直连模式时免重启热生效，修改非代理节点设置亦不因遗留代理键被误触发重启，且真实上游代理密码不暴露在节点或子进程环境中
- **AND** 若桌面宿主异常退出后以新代次重启，或 Windows 登录计划任务早于桌面宿主启动，托管监督与启动路径检测到运行中节点的代理代次不匹配后自动执行一次平滑重启以重新挂接当前活跃本地代理入口
