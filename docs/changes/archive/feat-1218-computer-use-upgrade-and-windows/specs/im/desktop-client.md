# im/desktop-client.md — Delta Spec (`feat-1218`)

> 目标文件: [`docs/specs/im/desktop-client.md`](../../../../specs/im/desktop-client.md)

## MODIFIED Requirements

### Requirement: macOS 桌面端随包分发桌面控制组件与安全系统设置直达

> 归并时将原 Requirement 标题扩展为 `macOS 与 Windows 桌面端随包分发桌面控制组件与安全系统设置直达`。

#### Scenario: 双平台随包种子分发与已有本机安装复用
- **WHEN** 构建 macOS `arm64` 或 Windows 10/11 `x64` 安装包并在目标电脑启动 Crewden Desktop
- **THEN** 经 SHA-256 校验的官方桌面控制组件压缩包随 `seed-archives/` 分发（macOS 为签名公证 `CuaDriver.app` 压缩包，避免 `codesign --deep` 破坏公证签名；Windows 为精简 CLI `cua-driver.exe` 压缩包，由 `CrewdenDesktop.exe` 在非安装器子进程上下文执行解压以遵守 Windows `RedirectionGuard` 约束）；启动时在已有本机安装的电脑上优先复用原有安装不解包副本（macOS 为 `/Applications/CuaDriver.app`，Windows 为本机已装 `cua-driver.exe`），在全新电脑上以非阻塞方式加跨进程锁校验并解压至 `<desktop_home>/helpers/`（macOS 保留 Gatekeeper 扩展属性不清除 `com.apple.quarantine`），同时向受管 Node 传递种子与 helpers 目录环境变量。

#### Scenario: 本机系统设置隐私面板白名单直达
- **WHEN** 本机 macOS Desktop WebView 调用 `POST /desktop/v1/system/open-desktop-permissions`
- **THEN** 宿主校验 capability guard 后仅允许打开 `Privacy_ScreenCapture`、`Privacy_Accessibility`、`Privacy` 三个静态白名单深链，并按需静默确保桌面组件已就绪；Windows 与其他非 macOS 平台返回确定性 `unsupported_platform` 错误。
