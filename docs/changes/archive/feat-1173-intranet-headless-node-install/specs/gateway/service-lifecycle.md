# Delta Spec: Gateway Service Lifecycle (`docs/specs/gateway/service-lifecycle.md`)

> Target: `docs/specs/gateway/service-lifecycle.md`

## MODIFIED Requirements

### Requirement: 电脑端可在模型与助手为空时上线设置

安装器连接已有 IM，自动准备当前用户目录中的运行依赖与私有配置，不要求部署 IM 或手写 YAML。节点绑定后可在未配模型、未建 Agent 时保持出站连接并接收设置操作；重复安装保留配置与数据。

#### Scenario: 空节点
- **WHEN** 用户首次安装并确认绑定
- **THEN** 无需预先配置模型即可在页面看见电脑并开始配置；不会伪造已可执行的助手。

#### Scenario: 重复与失败
- **WHEN** 安装重跑或下载/依赖步骤失败
- **THEN** 保留现有节点和数据，显示继续/恢复方法，不切换到未准备好的版本。

#### Scenario: macOS 安装准备 Computer Use
- **WHEN** 用户通过官方在线安装入口安装带有 Computer Use Skill 的 macOS 版本
- **THEN** 安装器准备官方 CuaDriver CLI，已有官方 CuaDriver 应用时复用
- **AND** Agent 的 Shell 可调用该 CLI，屏幕录制与辅助功能权限仍由 macOS 管理
- **WHEN** 用户在私有离线源模式下安装 macOS 自包含后台节点
- **THEN** 安装器给出明确提示并跳过公网 CuaDriver 下载，不阻断节点启动与设备绑定

#### Scenario: 零外网无预装运行时环境完成自包含 Unix Headless 首次安装
- **GIVEN** 目标机器为受支持的 Unix 平台（Linux x64 / Linux arm64 / macOS arm64 / macOS x64），无公网访问权限且未预装 Node.js / pnpm，而内网 IM 私有软件源已发布该平台的自包含离线安装包
- **WHEN** 用户执行内网 IM 提供的一键后台节点安装命令
- **THEN** 安装器自动识别本机系统与架构，仅从内网 IM 与受信私有源下载并校验自包含运行时与应用归档，完成装配并启动向该内网 IM 的设备绑定，全程不访问任何公网地址
- **AND** 若当前私有软件源未发布本机系统与架构的离线包，安装器清晰提示缺失平台与当前已发布平台列表并安全退出，不回退公网，也不破坏既有安装

### Requirement: 受管电脑按一次明确授权安全切换固定版本

#### Scenario: 准备和切换
- **WHEN** 用户发起该电脑更新（包含通过私有离线源安装的四平台自包含 Unix Headless 节点）
- **THEN** 电脑仅从官方源或安装时持久化的受信私有发布源下载并校验服务指定版本（私有源安装的离线节点严格拒绝指向公网的未受信更新源），离线自包含节点在零外网环境下复用已缓存的同哈希运行时并完成装配验证，完整准备成功且现有任务安全结束后才切换；关闭网页不取消已授权更新。

#### Scenario: 失败与数据保留
- **WHEN** 更新失败或用户在切换前取消
- **THEN** 保留身份、模型、助手、聊天和文件；下载失败不停止旧程序，新程序启动失败尝试恢复原版本，恢复结果如实可见。

#### Scenario: 新旧安装与重复运行
- **WHEN** 首次安装，或旧用户按一次性指引升级，或用户重复执行安装入口
- **THEN** 受管安装具备后续按钮更新能力，不重建现有身份和配置；相同版本复用，版本切换不因旧进程在线被误报成功。
