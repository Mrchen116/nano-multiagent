# feat-984 Windows 桌面端安装位置

> 对齐: spec.md

## Changelog

## 现状分析

### 涉及范围

v2.8.0 和 develop 的 packaging/desktop/windows/CrewdenDesktop.iss 均隐藏目录页。默认程序在 LocalAppData 下 CrewdenDesktop/bin。apps/desktop/src/config.rs 的 DesktopPaths 独立选择桌面主目录、用户目录下 .nanoassistant 和 WebView 目录。tray.rs 没有显式指定 WebView2 数据位置。DesktopGatewayHost.cs 在任务计划程序下启动，卸载另行定位连接。

### 既有约束

保留 desktop-client.md 的接管、覆盖和退出语义。Windows 受管运行环境使用 junction，限定自选路径为支持权限与 junction 的本地 NTFS 专用目录。现有独立节点安装器、macOS 与全局环境变量不改。

### 可复用能力

复用同一 AppId、Inno 原生目录页与上次目录记录、DesktopPaths、bootstrap.ts 以连接目录生成 ownerRoot 和 workspace_base 的逻辑。local_im、local_node 和更新器已从这些路径派生数据库、工作区、版本和缓存。保留命令行隔离根和显式环境覆盖的优先级。

### 相关历史

bugfix-812 的安装前停机、私有包覆盖和按归属卸载，以及 feat-974 的静默升级仍须成立。仅用新版路径推断布局会误判旧版 /DIR 安装。

## 架构总览

以安装器记录的当前用户自选数据根为依据。默认位置、无记录的既有安装保留原布局。桌面程序、临时准备种子的 exe 和计划任务均无需继承安装器的进程环境。单一 M1 贯通首装、重开和维护。

## 关键决策

- 首装用 Inno 标准选择页，推荐位置不变，中文和英文说明哪些内容跟随。现有安装复用原目录并跳过选择，维护时拒绝用 /DIR 改址。无需另做视觉原型。
- 自选时在所选目录内使用 data/desktop、data/nano、data/webview。安装器在写文件前检查可写性、卷和目录归属，保护私有数据，失败可返回重选。不得改写任意已有公共目录权限。卸载保留数据。
- 对已绑定的独立节点保留原配置与工作区。仅在自选布局且无显式节点根时，对远端服务按连接散列优先使用新位置已有配置，否则复用原位置同服务配置。新连接、本机团队、附件和默认工作区落入新位置，旧节点的工作区留在原处。

## 接口与数据流

1. Inno 读取当前用户同 AppId 的卸载记录和产品布局记录，区分新装、自选升级和旧布局升级。在 HKCU 的产品专用键下仅为自选安装保存数据根。卸载完成才清理本次布局登记。安装器 DesktopHome 同步用于预设写入、准备和卸载，升级时临时 exe 可读取原登记。
2. Rust 在非隔离的 Windows 启动中读取同一登记，按 显式环境、登记、历史默认 的顺序确定各根。读取异常须报错。把 WebView 目录传给 Tauri 主窗口，现有本机 IM 与 local-admin 子进程继续接收路径。C# 计划任务使用当前布局，卸载按布局定位 connections，保留任务和版本归属判断。Rust 给旧连接传显式 --config，保留新 NANO_INSTALL_ROOT，apps/node/src/solo-bridge.ts 在桌面管理下优先从该根找本机团队。更新、退出、清理与卸载遍历连接时仅纳入本次桌面接管的旧远端连接，排除旧本机团队、独立节点和其他布局。
3. 既有静默覆盖和重启入口不传新路径，按先前安装目录工作。仅程序、种子和注册项归卸载器管理，不递归移除数据。无模型输入语义、工具、提示或随包 Skill 变化。

## 五端对齐矩阵

| 平台 | 处置方式 | 理由与验证投影 |
|---|---|---|
| Web | platform-exempt | 不经过安装向导，Web 资源无变化 |
| Desktop (macOS) | platform-exempt | 仅 Windows 启用新位置，Rust 测试保护原逻辑 |
| Desktop (Windows) | native-sync | 真实候选包选择位置、启动、覆盖与卸载 |
| iOS | platform-exempt | 不使用 Windows 本机路径 |
| Node (macOS / Windows / Linux) | native-sync | 仅桌面接管旧节点时调整本机来源查找，独立 CLI 不变，测试旧连接与新本机根共存 |

## 本次审查安排

| 编组 | 能力 | 阶段与问题 | 证据 |
|---|---|---|---|
| 安装生命周期 | change-code-review、product-journey-review、frontend-experience-review | 实施后独立核对路径、旧数据、实际安装和维护 | 同一提交的候选包、Windows runner 日志、安装向导采集和路径断言 |

原生向导使用标准控件，审查现场确认选择页文字能说明数据去向和已有节点保留，错误提示可读且能返回改选。录制首次选择自定义位置至进入安装的短旅程，使用临时 Windows runner 原生桌面分辨率，无需改前对照。若无交互桌面或录制设施，记录限制并保留向导截图或控件证据以及真实安装日志。

## 契约层增量 (delta-spec)

specs/im/desktop-client.md 新增安装位置与数据保留要求。既有接管和升级约束不变。

## 风险与回退

不写系统全局环境，不迁移数据。升级失败保留原路径登记和数据。旧版不认识新位置，不能直接降级自选安装，修复应在识别同一布局的版本上前向交付。无一次性部署迁移。

## Runbook for Reviewer

无独立常驻服务。在 disposable Windows x64 GitHub runner 按 desktop-candidate.yml 构建真实安装包。先执行 packaging/desktop/windows/smoke.ps1 覆盖默认安装，清理该测试安装后运行自定义目录用例，检查目录页、无效目录、所选盘启动、本机数据和版本落点、无 /DIR 的覆盖、卸载保留。以无目录环境变量和无隔离参数的真实窗口启动，核对 WebView2、数据库、运行包和新工作区。模拟旧版同 AppId 无布局登记的安装后覆盖，核对程序与数据原位。从自选安装应用内更新入口使用受控版本源与真实安装包，检查静默覆盖后自动重开的路径、数据与进程，并对照登录、节点、工作区。已有独立节点自选安装时核对原身份、工作区与新数据落点及重启复用。执行 installer-lifecycle.ps1 的真实计划任务、退出和独立节点保护检查。按使用场景隔离环境，测试不得连接用户账号。共享原始日志和可见证据。缺失原生运行证据不得以源码测试替代。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-install | 首装到升级 | 无 | 单组 | packaging/desktop/windows、apps/desktop、apps/node、生成契约、测试与契约 | [reviewer] spec 五场景和原节点保护通过。[worker] Rust 与打包测试、新旧布局和真实 Windows 安装生命周期证据可核对。 |
