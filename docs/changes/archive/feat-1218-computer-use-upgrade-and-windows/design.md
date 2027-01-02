# feat-1218: Computer Use 依赖版本升级与 Windows 桌面软件控制支持 — 技术方案

> 对齐: [spec.md](spec.md)

## Changelog

- 2026-12-28 (M1): 实测 `cua-driver 0.87.0` 二进制发现 `--foreground` 仅限默认 packed（live）模式，与 `--legacy-mcp` 互斥（组合启动直接以退出码 64 报错 `--legacy-mcp is not a live option`），而 `--legacy-mcp` 模式下各原子工具原生支持 `delivery_mode: "foreground"` 参数；因此 `DesktopBackend` 启动参数收口为 `['mcp', '--legacy-mcp']`，所有前台授权边界与单步 `delivery_mode: "foreground"` 契约不变。
- 2026-12-28 (M1): 实测发现两项升级兼容性要点：① `openMcp` 改为管道采集子进程 `stderr` 尾部并暴露 `tools` 集合；② 当升级 Mac 仍运行旧版 `0.38.0` 守护进程触发 `incompatible daemon` 时自动执行一次 `repair` 重启新守护进程；当复用用户既有旧版系统 `CuaDriver.app` 不支持 `--legacy-mcp` 或 `hover` 时平滑回退 `['mcp']` 与 `move_cursor`。
- 2026-12-28 (M1): macOS 真实模型端到端实测发现两项交互细节并已修复：① `cua-driver 0.87.0` 在 `snapshot(since:"latest")` 返回 `since_status:"no_change"` 时推进 `snapshot_id` 且拒绝旧 ID，模型仍持有上次带 `elements` 的旧 token 会触发不必要重拍；`DesktopBackend` 新增 `priorIncrementalIds` 仅在同一未重排增量链内把旧 token 透明升级为最新 `snapshot_id:row`（全量快照或 `reindexed:true` 立即清空）；② 在 `describe` 与 `nano-computer-use` 的 `run_steps` 说明中显式给出扁平 step 示例（无嵌套 `input`），消除模型首次调用重试。
- 2026-12-28 (M2): Windows 10 x64 真机实测 `cua-driver.exe 0.87.0 doctor --json` 发现 Session 0 以 `{ label: "interactive session", status: "warn", message: "running in Session 0 ..." }` 上报（而非顶层 `session_id: 0` 或 `status: "error"`），已收紧 `evaluateWindowsDoctorOutput` 对 `interactive session` / `Session 0` 探针强制 fail-closed 为 `start_failed`。
- 2026-12-28 (M2): Windows 10 x64 真机实测 `cua-driver.exe 0.87.0 list_apps` 发现部分桌面/受保护应用返回 `bundle_id: null`、`launch_path: null`（如 `msedge.exe` 等），原 `rawAppSchema` / `rawWindowSchema` / `rawElementSchema` 仅允许 `undefined` 导致整表 Zod 解析失败；已将全部可选字段升级为 `.nullable().optional()` 并补齐真实 payload 回归单测。
- 2026-12-28 (M2): Windows 10 x64 真机实测 UWP 计算器（`Microsoft.WindowsCalculator_8wekyb3d8bbwe!App`）发现其窗口由 `ApplicationFrameHost.exe` 托管（`list_windows({ app: aumid })` 返回空且像素后台点击报错 `UIA pixel click unavailable ... retry this action with delivery_mode:"foreground"`）；已在 `DesktopBackend` 补齐已校验 UWP AUMID 的安全宿主窗口匹配（同时继续封禁直接以 `ApplicationFrameHost.exe` 为目标或浏览器/终端标题），并扩展 `formatDriverActionError` 覆盖 UWP 像素不可用提示。

## 现状分析

### 涉及范围

- **桌面驱动生命周期与状态探测**：[`packages/cli-runtime/src/computer/desktop-status.ts`](../../../packages/cli-runtime/src/computer/desktop-status.ts) 当前硬编码 `process.platform !== 'darwin'` 直接返回 `unsupported`，仅解析 `/Applications/CuaDriver.app` 与 `<helpers>/CuaDriver.app`，应用校验 `verifyDesktopApp` 直接调用 macOS `/usr/bin/plutil` 读取 `Info.plist`，且非 `.app` 分支用阻塞式 `execFile(..., ['serve'])` 与 `0.38.0` 默认版本常量。
- **桌面工具协议壳**：[`packages/cli-runtime/src/computer/desktop.ts`](../../../packages/cli-runtime/src/computer/desktop.ts) 启动 `openMcp(binaryPath, ['mcp'])`，强校验 macOS `bundle_id` 正则、强制要求 `accessibility`/`screen_recording` 与 `running.length === 1`、仅开放有限动作（`list_windows`/`bind`/`snapshot`/`screenshot`/`click(element_token)`/`type`/`scroll`/`move`→`move_cursor`/`key(仅 4 个导航键)`/`read_clipboard`），`current()` 强校验 `foreground === bound.foreground`，全部写操作固定 `delivery_mode: 'background'`。
- **宿主授权、审核与剪贴板/前台门禁**：
  - 共享类型与外部 CLI 链路：[`packages/cli-runtime/src/computer/backend.ts`](../../../packages/cli-runtime/src/computer/backend.ts)、[`packages/cli-runtime/src/computer/scope.ts`](../../../packages/cli-runtime/src/computer/scope.ts)、[`packages/cli-runtime/src/computer/computer-gate-executor.ts`](../../../packages/cli-runtime/src/computer/computer-gate-executor.ts)、[`packages/cli-runtime/src/mcp/security-gate.ts`](../../../packages/cli-runtime/src/mcp/security-gate.ts)；
  - DSH 链路与审核模型：[`packages/dsh-integration/src/computer/host.ts`](../../../packages/dsh-integration/src/computer/host.ts)、[`packages/dsh-integration/src/policy/approval.ts`](../../../packages/dsh-integration/src/policy/approval.ts)、[`packages/dsh-integration/src/policy/codex-context.ts`](../../../packages/dsh-integration/src/policy/codex-context.ts)、[`packages/dsh-integration/src/guardrail-review.ts`](../../../packages/dsh-integration/src/guardrail-review.ts)。
- **内置 Skill 同步与指引**：[`packages/personal-assistant/assets/skills/nano-computer-use/SKILL.md`](../../../packages/personal-assistant/assets/skills/nano-computer-use/SKILL.md)（含 YAML frontmatter `description`）仅描述 macOS 桌面操作，[`packages/personal-assistant/src/builtin-skills.ts`](../../../packages/personal-assistant/src/builtin-skills.ts) 原样复制该目录到 `~/.nanoassistant/builtin-skills/computer/nano-computer-use/`；[`packages/personal-assistant/assets/skills/nanoassistant-docs/`](../../../packages/personal-assistant/assets/skills/nanoassistant-docs/SKILL.md) 同步核对电脑操作平台口径。
- **节点探测、重启恢复与 RPC**：[`apps/node/src/capability-requests.ts`](../../../apps/node/src/capability-requests.ts)、[`apps/node/src/node-command-handlers.ts`](../../../apps/node/src/node-command-handlers.ts)、[`apps/node/src/agent-configuration-service.ts`](../../../apps/node/src/agent-configuration-service.ts)、[`apps/node/src/desktop-control-recovery.ts`](../../../apps/node/src/desktop-control-recovery.ts) 在多处硬编码 `platform !== 'darwin'` 跳过。
- **跨端设置页与后台生效通知**：
  - Web / Desktop WebView：[`src/IM/frontend/src/features/settings/agents/agent-desktop-permissions-card.tsx`](../../../src/IM/frontend/src/features/settings/agents/agent-desktop-permissions-card.tsx)、[`agent-detail-page.tsx`](../../../src/IM/frontend/src/features/settings/agents/agent-detail-page.tsx)、[`agent-config-toast-host.tsx`](../../../src/IM/frontend/src/features/settings/agents/agent-config-toast-host.tsx) 及 `i18n/{zh,en}.json` 目前把 `perms.platform !== 'darwin'` 视作 `unsupported`，且 `starting` 文案、默认主机名与保存后乐观状态/自动复检均硬编码 Mac / `darwin`。
  - iOS：[`src/IM/ios/NanoIM/Features/Agents/AgentModels.swift`](../../../src/IM/ios/NanoIM/Features/Agents/AgentModels.swift)、[`AgentConfigView.swift`](../../../src/IM/ios/NanoIM/Features/Agents/AgentConfigView.swift) 与 [`src/IM/ios/NanoIM/App/NanoIMApp.swift`](../../../src/IM/ios/NanoIM/App/NanoIMApp.swift) 同样硬编码 `platform == "darwin"` 与 `"Mac"` / `"your Mac"`。
- **Desktop 原生宿主与打包/安装链路**：
  - [`apps/desktop/src/local_node/desktop_driver.rs`](../../../apps/desktop/src/local_node/desktop_driver.rs)、[`apps/desktop/src/local_node/archive.rs`](../../../apps/desktop/src/local_node/archive.rs) 与 [`apps/desktop/src/host_server.rs`](../../../apps/desktop/src/host_server.rs) 当前仅在 `cfg!(target_os = "macos")` 解压 `desktop-cua-driver-darwin-arm64.tar.gz`，且 `archive.rs` 仅有 `tar -xzf`；
  - [`scripts/build-desktop-archives.py`](../../../scripts/build-desktop-archives.py) 锁定 `cua-driver` `0.38.0` 且仅在 `desktop-darwin-arm64` 打包；
  - [`scripts/build-desktop-windows.ps1`](../../../scripts/build-desktop-windows.ps1) 与 [`packaging/desktop/windows/CrewdenDesktop.iss`](../../../packaging/desktop/windows/CrewdenDesktop.iss) 尚未随 `seed-archives` 打包 Windows `cua-driver`；
  - [`apps/im-server/assets/install.sh`](../../../apps/im-server/assets/install.sh) 与 [`scripts/contract-inventory/external.ts`](../../../scripts/contract-inventory/external.ts) 锁定 `cua-driver-rs-v0.38.0` URL 与 SHA-256；
  - [`packages/cli-runtime/package.json`](../../../packages/cli-runtime/package.json) 与 [`packages/dsh-integration/package.json`](../../../packages/dsh-integration/package.json) 锁定 `@playwright/mcp` `0.0.86`。

### 既有约束

- **依赖边界（`AGENTS.md` / `tests/contract/test_runtime_dependency_contract.py`）**：`packages/dsh-integration` 通过 `@nano/cli-runtime` 复用计算机后端；PA/Channels/IM 不 import DSH；禁止跨包相对路径绕过边界。
- **外部调用契约（`scripts/contract-inventory/external.ts`）**：修改 `install.sh` 或 `build-desktop-archives.py` 中的官方下载 URL 必须同步更新外联清单，否则 CI 失败。
- **上游 `cua-driver 0.87.0` 实测协议与产物事实**（已对官方 `cua-driver-rs-v0.87.0` 二进制、脚本与文档逐项核实）：
  1. 默认 `cua-driver mcp` 改为 3 个 packed 工具（`apps`/`computer`/`browser`，缺少 `check_permissions` 与 `clipboard_read`）；宿主嵌入与完整 38 工具注册表必须传 **`--legacy-mcp`**；
  2. 若允许显式单步 `delivery_mode: "foreground"`，MCP 启动参数须同时传 **`--foreground`**（默认投递仍为 `"background"`）；
  3. 原 `0.38.0` 的 `move_cursor` 已在 `0.87.0` 更名为 **`hover`**；
  4. `cua-driver permissions status` 为 **macOS 专属**；在 Windows 交互用户会话（Session 1+）中，裸 `cua-driver.exe mcp --legacy-mcp --foreground` 直接在子进程内拥有完整运行时并随 stdin 关闭退出，不依赖也不代理到常驻 `cua-driver.exe serve`；官方 `install.ps1` 默认安装路径为 `%LOCALAPPDATA%\Programs\Cua\cua-driver\bin\cua-driver.exe`（历史路径 `%LOCALAPPDATA%\Programs\trycua\cua-driver-rs\bin\cua-driver.exe`）；
  5. 官方校验产物：
     - `cua-driver-rs-0.87.0-darwin-arm64.tar.gz`：SHA-256 `41ecbd3418a905c92624c11514ace06728181fbd5d5fde3b46d3e68d311a435a`；
     - `cua-driver-rs-0.87.0-windows-x86_64-cli.zip`（18.3 MB，含 `cua-driver.exe`、`cua-driver-uia.exe`、`LICENSE`、`THIRD_PARTY_NOTICES.md`）：SHA-256 `3318de3886c23a0724a31b163daf24260e8ccce78384299cb0e58ad6ea4bd03b`；
     - `cua-driver-rs-v0.87.0/_install-rust.sh`：SHA-256 `ca37a24099afa2f0e91e9aca4e434ed7d11f183cccb1828fe22e750183005440`（`0.87.0` 新增自动 `connect`/`permissions grant`/`test`，非交互安装须显式传 `--no-modify-path --no-connect --no-test` 与 `CUA_DRIVER_NO_CONNECT=1 CUA_DRIVER_NO_TEST=1`）；
     - `cua-driver-rs-v0.87.0/libs/cua-driver/scripts/_install-common.sh`：SHA-256 `6479f2d41d70f5e72d255bcba62dd3e639abc82fe7451456e382d9a1a5711552`；
  6. Windows 没有 TCC 权限开关，普通权限下 UIA/截图/后台投递开箱即用；管理员权限进程受 UIPI 保护，普通驱动不得越权或操作 UAC 安全桌面；UWP 顶层窗口由 `ApplicationFrameHost.exe` 托管，Electron 应用常为多进程；
  7. Windows Inno Setup 子进程继承 `RedirectionGuard`，解压 `seed-archives` 须在 `CrewdenDesktop.exe` / Node 正常启动阶段执行（遵循 `bugfix-1215` 既有约束）。
- **安全与审批红线（`docs/specs/gateway/tool-approval.md`）**：禁止通过桌面控制操控浏览器或终端/IDE/脚本工具；系统剪贴板与前台接管在所有路径（含零 LLM API 外部 CLI）均绝不拉平放行；外部事件、无人值守或非主人触发一律 fail-closed。

### 可复用能力

- **`DesktopPermissions` 共享契约**（`packages/product-contracts/src/node-rpc.ts`）：已有 `platform: 'darwin' | 'win32' | 'linux' | 'other'`、`available`、`state`、`accessibility?`、`screen_recording?`、`app_name?`、`install_source?`、`message?`，**直接复用，不破坏 wire schema**。
- **`openMcp` 通用 stdio MCP 客户端**（`packages/cli-runtime/src/computer/mcp.ts`）：支持跨平台子进程 stdio JSON-RPC 与 `callStructured`，Windows 启动时附加 `windowsHide: true`，**直接复用**。
- **同表面互斥锁、Worker 自动席位绑定、DSH 与外部 CLI 双门禁框架**（`host.ts`、`approval.ts`、`computer-gate-executor.ts`、`security-gate.ts`）：通过扩展 `PreparedAction['access']` 增加 `'foreground'`，复用现有 `system_clipboard` 同级独立 fail-closed / 审核 / 人工确认架构。
- **Desktop 种子解压与锁机制**（`apps/desktop/src/local_node/{desktop_driver.rs,archive.rs}`、`packages/cli-runtime/src/computer/desktop-status.ts`）：复用锁与 `rename_with_retry` / `configure_hidden_command` / `resolve_windows_system_binary("tar.exe")`，新增 `.zip` 解压函数而不引入新第三方 Rust crate 或 npm 包。
- **Web / Desktop / iOS 权限与恢复卡片组件**（`AgentDesktopPermissionsCard` / `desktopPermissionsCard`）：复用既有卡片与一键重试 RPC（`node.desktop_control.ensure`），按 `platform` 分支渲染 macOS 与 Windows 态。

### 相关历史

- `feat-757-macos-desktop-computer-use`：确立了 macOS `cua-driver` 引入基线。
- `feat-882-delegation-discipline-and-worker-computer-use`：建立 `computer_use` Feature 门控、`nano-computer-use` 独立 `computer/` Skill 分区、Worker 自动席位与同表面互斥锁。
- `feat-1020`：建立 macOS `CuaDriver.app` 随包种子解压、静默启动、重启恢复与设置页重试卡，是本单向 Windows 推广的直接设计蓝本。
- `bugfix-1215-windows-installer-redirection-guard-upgrade`：确认 Windows 安装期子进程受 `RedirectionGuard` 限制，种子解压必须在 `CrewdenDesktop.exe` / Node 正常启动阶段完成。

## 架构总览

本单不新增独立工具名或独立 Skill 名，而是把既有的「电脑操作」纵向扩展为 **macOS Apple Silicon + Windows 10/11 x64 双平台对等架构**，并将底层依赖统一升至 `cua-driver 0.87.0` 与 `@playwright/mcp 0.0.88`。

```mermaid
flowchart LR
  subgraph Client["Web / Desktop (macOS & Win) / iOS"]
    UI["Agent 设置页、生效 Toast & 恢复卡<br/>(macOS: TCC+重试 / Win: 免TCC+异常重试)"]
  end

  subgraph Node["apps/node + packages/dsh-integration"]
    Skills["builtin-skills.ts<br/>按 OS 渲染 nano-computer-use/SKILL.md"]
    Host["ComputerHost + NanoApproval /<br/>HostComputerGateExecutor + SecurityGate"]
    Recovery["node-command-handlers &<br/>boot-recovery (darwin + win32)"]
  end

  subgraph Runtime["packages/cli-runtime/src/computer"]
    Status["desktop-status.ts<br/>跨平台解析/解压/探活 (Mac: daemon / Win: direct)"]
    Desktop["DesktopBackend (--legacy-mcp --foreground)<br/>跨平台角色校验 + 实用动作 + 热键封禁 + 增量 refs"]
    Browser["BrowserBackend<br/>(@playwright/mcp 0.0.88)"]
  end

  subgraph OS["宿主机随包/本机组件"]
    MacApp["macOS: CuaDriver.app (0.87.0)<br/>LaunchServices serve + TCC"]
    WinBin["Windows: helpers/cua-driver/cua-driver.exe (0.87.0)<br/>交互会话直连 MCP (无孤儿 serve) + UIA/SendInput"]
  end

  UI <--> Recovery
  Host --> Desktop
  Host --> Browser
  Recovery --> Status
  Desktop --> Status
  Status --> MacApp
  Status --> WinBin
```

**Before → After 关键变化**：
- **Before**：仅 macOS 支持 `desktop` 表面；`cua-driver` 锁定 `0.38.0`；动作集保守（无 `list_apps`/`launch_app`/坐标点击/右键双击/拖拽/常用按键/`run_steps`/增量快照）；Windows 节点直接返回 `unsupported`；`nano-computer-use`（含 frontmatter `description`）仅含 macOS 指引；`@playwright/mcp` 为 `0.0.86`。
- **After**：macOS `arm64` 与 Windows `x64` 双端随包内置并自动准备 `cua-driver 0.87.0`（优先复用本机已有安装）；Windows 采用官方交互会话直连 MCP 拓扑 + `doctor` 只读探活（无孤儿常驻 `serve`）；`DesktopBackend` 通过 `--legacy-mcp --foreground` 开放完整实用桌面动作集，严守角色封禁、系统热键黑名单与全链路 `access: 'foreground'` 显式主人确认门禁；`nano-computer-use` 按节点 OS 渲染含 frontmatter 与正文的当前平台专属指引；`@playwright/mcp` 升级至 `0.0.88`；五端设置页与通知准确反映 macOS 与 Windows 状态。

## 关键决策

### 1. 宿主通过 `--legacy-mcp --foreground` 对接 `cua-driver 0.87.0`，统一收紧安全壳与实用动作集
**结论**：启动 MCP 子进程时固定传入 `['mcp', '--legacy-mcp', '--foreground']`（Windows 附加 `windowsHide: true`），对外仍只暴露唯一工具 `computer_use(surface, action, input)`，在 `DesktopBackend` 中开放实用桌面动作集并关闭全部已知协议绕过口。
- **理由**：`0.87.0` 默认 `mcp` 改为 packed 3-tool（缺少 `check_permissions` 与 `clipboard_read`，且内置与 `@playwright/mcp` 冲突的 `browser` 工具）；官方明确将 `--legacy-mcp` 保留给嵌入式宿主。同时迁移已移除的 `move_cursor` → `hover`。
- **具体安全收紧**：
  - `launch_app` **不开放 `urls`、`additional_arguments`、`webkit_inspector_port`**，仅接受 `{ app }`，彻底阻断借 `urls: ["https://..."]` 绕过浏览器通道或向任意程序注入启动参数；
  - `press_key` **硬拒绝含 `+`/空格的组合键字符串**（必须用独立 `key` + `modifiers` 数组），经严格允许按键白名单与系统热键黑名单双重校验；
  - `run_steps` 采用 Nano 专属严格子集 Schema（仅允许 `click`/`type`/`scroll`/`key`/`move`，最多 16 步，**禁止**单步传入 `pid`/`window_id`/`scope`/`target`/`foreground_fallback`），由宿主统一绑定当前 `this.bound` 并固定 `foreground_fallback: false`；
  - `snapshot(since: "latest")` 与 `run_steps(observe)` 一律显式传 `tree_format: 'elements'`，按行号映射与 `snapshot_id` 刷新 `bound.refs`（遇到全量回退或重编号则整体重建），避免增量读取破坏后续元素点击校验。
- **拒绝备选**：直接透传 packed 3-tool；允许 `launch_app({ urls })` 或透传原生 `run_steps` 自由格式。

### 2. 全运行时统一的 `access: 'foreground'` 显式主人授权门禁与多轮焦点绑定策略
**结论**：在 `packages/cli-runtime/src/computer/backend.ts` 将 `PreparedAction['access']` 扩展为 `'observe' | 'review' | 'foreground' | 'system_clipboard'`；任何桌面调用（含 `click`/`type`/`drag`/`scroll`/`key` 顶层或 `run_steps` 顶层/单步）只要携带 `delivery_mode: 'foreground'`，即标记 `access: 'foreground'`，在全部三条运行时链路（DSH、外部 CLI + LLM Gate、零 LLM API 外部 CLI）均与 `system_clipboard` 同级严格门控，**绝不拉平放行**。
- **三条路径精确规则**：
  1. **外部 CLI 前置安全门（`packages/cli-runtime/src/mcp/security-gate.ts`）**：新增 `isForegroundComputerCall(args)` 识别顶层与 `run_steps` 单步 `delivery_mode === 'foreground'`；在 `external_event`、`return_to_agent` 或 `unattended`（**无视 `unattendedFallback: 'allow'`**）下直接 fail-closed 拦截；同时将 `list_apps`、`move` 加入 `READ_ONLY_COMPUTER_ACTIONS`（`scroll` 仅在非 `foreground` 时视为只读）。
  2. **外部 CLI 门禁执行器（`packages/cli-runtime/src/computer/computer-gate-executor.ts`）**：新增独立 `if (prepared.access === 'foreground')` 分支：
     - `external_event` / `return_to_agent` / `unattended` 一律 fail-closed；
     - 启用 LLM Gate 时：将携带 `foreground_takeover: true` 的 `hostObservation` 送入 `reviewComputerUse`（明确要求审核模型仅在对话包含主人明确同意前台接管时才可 `allow`），未获放行时在 `single_thread` 发起人工审批卡、在 `global`/Worker 拒绝并提示助手先向主人确认；
     - **零 LLM API 时**：绝不拉平直放！必须通过 `requestHumanApproval` 发起显式人工审批确认（提示目标应用/窗口将短暂切到前台），无审批通道时 fail-closed 拒绝。
  3. **DSH 链路（`packages/dsh-integration/src/computer/host.ts` + `policy/approval.ts` + `policy/codex-context.ts` + `guardrail-review.ts`）**：
     - `ComputerHost.prepare()` 对 `action.access === 'foreground'` 额外调用确定性前置核验 `permitsForegroundTakeover(ownerContext)`（检查当轮/保留主人消息中是否存在明确同意切前台/前台操作/置顶的授权；未检测到则立即拒绝并返回自解释提示，指引助手先征求主人确认）；
     - `approval.ts` 将 `evidence.access === 'review' || evidence.access === 'foreground'` 统一送入审核，并在 `host_observation` 携带 `foreground_takeover: true`，审核策略明确要求核验主人明确同意前台接管后方可放行（单步生效，后续步骤默认回归 `background`）。
- **多轮与单步前台下的 `DesktopBackend.current()` 焦点校验修正**：
  - 保留目标窗口存在性检查与 `(row.title ?? '') === bound.title` 防漂移校验；
  - 仅当目标应用本身位于前台（`foreground === bound.pid`）且同应用存在更高 z-order 的其他可见窗口时触发多窗焦点歧义阻断；不再因用户在其他无关工作窗口（如编辑器或 Crewden 聊天窗口回复“同意切前台”）之间切换而无故报错 `Frontmost application changed` 导致解绑；
  - 单步 `delivery_mode: 'foreground'` 投递后允许驱动恢复原前台窗口，不把单步合法切窗误判为漂移。
- **拒绝备选**：把 `foreground` 归入普通 `review`（会导致零 LLM API 节点静默绕过确认）；或保留 `foreground === bound.foreground` 强校验（会误杀合法后台操作与多轮前台确认）。

### 3. Windows 采用官方交互会话直连 MCP + 只读 `doctor` 探活，随包精简 CLI Zip 并复用系统 `tar.exe -xf`
**结论**：
- **唯一 Windows 运行拓扑（无孤儿 `serve` 守护进程）**：对齐 `cua-driver 0.87.0` 官方 Windows 交互会话模型，`DesktopBackend` 在 Windows 下直接以 `windowsHide: true` 启动 `cua-driver.exe mcp --legacy-mcp --foreground`（进程内拥有运行时，随任务结束或 stdin 关闭自动干净退出，不残留常驻进程，不阻塞 Inno Setup 覆盖安装或卸载）；macOS 继续沿用 LaunchServices `open -g -j -a CuaDriver.app --args serve --no-permissions-gate` 与 `permissions status --json`。
- **Windows 解析顺序与探活（`desktop-status.ts`）**：
  1. 路径优先级：`CREWDEN_CUA_DRIVER_APP` / `NANO_CUA_DRIVER_APP` 显式覆盖 → `CREWDEN_SYSTEM_CUA_DRIVER_EXE` → `%LOCALAPPDATA%\Programs\Cua\cua-driver\bin\cua-driver.exe`（`0.87.0` 官方 `install.ps1` 默认路径）→ `%LOCALAPPDATA%\Programs\trycua\cua-driver-rs\bin\cua-driver.exe`（旧版官方路径）→ `%LOCALAPPDATA%\cua-driver\cua-driver.exe` → `%USERPROFILE%\.local\bin\cua-driver.exe` → `PATH` 中的 `cua-driver.exe`（均标记 `installSource: 'system'`）→ `<desktop_home>/helpers/cua-driver/cua-driver.exe`（`installSource: 'bundled'`）；
  2. 校验 `cua-driver.exe` 及其同目录 `cua-driver-uia.exe` 均存在，缺失返回 `not_installed`；
  3. 以 `windowsHide: true` 执行快速只读探针 `cua-driver.exe doctor`（解析版本、会话 ID ≠ 0 与 UIA 桌面枚举可达性；若遇不支持子命令则返回可读诊断），通过即返回 `{ platform: 'win32', available: true, state: 'ready', app_name: 'Cua Driver', install_source }`，Session 0 或异常返回 `start_failed` 与具体原因；
  4. `ensureDesktopDriverRunning()` 在 Windows 下不拉起阻塞 `serve`，而是确保随包压缩包已校验解压（`repair: true` 时强制校验修复 bundled 副本而不覆盖 system 安装）并重跑 `desktopStatus()` 确认 `ready`。
- **随包分发与 `.zip` 解压机制（零新增 Rust crate / npm 依赖）**：
  - 打包产物：`scripts/build-desktop-archives.py` 在 `desktop-win32-x64` 下载并校验 `cua-driver-rs-0.87.0-windows-x86_64-cli.zip`（SHA-256 `3318de3886c23a0724a31b163daf24260e8ccce78384299cb0e58ad6ea4bd03b`），输出 `desktop-cua-driver-win32-x64.zip` 与 `desktop-cua-driver-win32-x64.json`；`scripts/build-desktop-windows.ps1` 将其复制入 `seed-archives\`，`packaging/desktop/windows/CrewdenDesktop.iss` 将该 `.zip` 以 `Flags: ignoreversion nocompression`（避免 Inno Setup 二次压缩）和 `.json` 打入 `{app}\seed-archives`；
  - Rust 解压（`apps/desktop/src/local_node/archive.rs` 新增 `extract_zip` + `desktop_driver.rs`）：复用 `resolve_windows_system_binary("tar.exe")` + `configure_hidden_command` + `normalize_windows_verbatim_path`，通过 Windows 内置 `bsdtar` 执行 `tar.exe -xf <archive_path>`（去掉 `-z`，以 `current_dir` 指向 staging 目录并在同卷传递规范化路径，兼容中文用户名与长路径），校验同目录 `cua-driver.exe` + `cua-driver-uia.exe` 后以 `rename_with_retry` / `remove_dir_all_with_retry` 原子发布到 `<desktop_home>/helpers/cua-driver/` 并写入 `.cua-driver-ready.json`（使用统一版本常量 `CUA_DRIVER_VERSION = "0.87.0"`）；
  - Node 解压（`packages/cli-runtime/src/computer/desktop-status.ts`）：Windows 同样调用 `%SystemRoot%\System32\tar.exe -xf <archive> -C <stage>`（`windowsHide: true`）配合 Windows 瞬态文件锁重试退避完成校验解压与原子落位，并统一默认版本常量为 `0.87.0`。
- **`apps/im-server/assets/install.sh` 升级路径**：保留既有官方脚本校验模式，更新为已核实 SHA-256 的 `cua-driver-rs-v0.87.0/_install-rust.sh`（`ca37a24099afa2f0e91e9aca4e434ed7d11f183cccb1828fe22e750183005440`）与 `cua-driver-rs-v0.87.0/libs/cua-driver/scripts/_install-common.sh`（`6479f2d41d70f5e72d255bcba62dd3e639abc82fe7451456e382d9a1a5711552`），调用时增加 `--no-connect --no-test` 与 `CUA_DRIVER_NO_CONNECT=1 CUA_DRIVER_NO_TEST=1` 阻止自动修改用户其他 IDE/CLI 配置；同步更新 `scripts/contract-inventory/external.ts` 与 `apps/node/tests/installer.test.ts`。

### 4. 跨平台应用标识归一化、UWP / Electron 多进程窗口归属与安全角色封禁
**结论**：
- **`list_apps` 归一化输出**：统一返回 `{ app, name, pid, running, active, platform_id_kind }`，并在返回前经跨平台角色校验过滤受限应用（不将浏览器/终端/IDE/脚本宿主或裸 `ApplicationFrameHost.exe` 暴露为可用目标）：
  - macOS：`app` 为 `bundle_id`，继续使用 `plutil` 校验 `Info.plist`；
  - Windows：`app` 为规范化小写可执行文件名（如 `notepad.exe`）或 UWP `aumid`（如 `Microsoft.WindowsCalculator_8wekyb3d8bbwe!App`），基于 `launch_path` / `executable_path` / `aumid` / `name` 做确定性 `checkWindowsDesktopRole` 校验，阻断浏览器（`chrome.exe`/`msedge.exe`/`firefox.exe`/`brave.exe`/`opera.exe`/`arc.exe`/`vivaldi.exe`/`chromium.exe` 及 Edge/Chrome AUMID）与终端/IDE/脚本宿主（`cmd.exe`/`powershell.exe`/`pwsh.exe`/`windowsterminal.exe`/`wt.exe`/`conhost.exe`/`openconsole.exe`/`wsl.exe`/`bash.exe`/`mintty.exe`/`code.exe`/`code - insiders.exe`/`cursor.exe`/`windsurf.exe`/`devenv.exe`/`idea64.exe`/`pycharm64.exe`/`zed.exe`/`wscript.exe`/`cscript.exe`/`autohotkey*.exe` 及 Windows Terminal AUMID）。
- **Windows `lookup()` / `list_windows` / `bind` 兼容多进程与 UWP**：
  - 权限检查：仅 macOS 要求 `check_permissions().accessibility === true` 与 `screen_recording === true`；Windows 不查 macOS TCC 字段，仅在遇 `background_uipi_blocked` 或驱动上报高权限隔离错误时返回清晰管理员窗口受限提示。
  - 窗口发现：macOS 沿用按 `bundle_id` 单实例/多实例 PID 过滤；Windows 先对 `app` 执行角色校验（拒绝 `applicationframehost.exe` 直接作为目标 `app`，防止借壳绕过 Edge/Terminal 黑名单），收集该 `app` 对应的全部运行中 PID（允许 Electron 多进程，不再要求 `running.length === 1`），调用 `list_windows({ app })`（利用 `0.87.0` 对进程名/AUMID/UWP `ApplicationFrameHost` 托管窗口的原生归属），并对返回窗口的宿主进程/标题再次过受限角色校验后返回 `{ app, pid, window_id, title }`；`bind` 绑定 `list_windows` 实际返回的可控窗口 `(pid, window_id)` 并在动作执行前持续校验该窗口仍存在且标题未变。

### 5. `nano-computer-use` Skill 单一确定分平台渲染方案（含 frontmatter `description`）
**结论**：收口为唯一实现——保留包内源 `packages/personal-assistant/assets/skills/nano-computer-use/SKILL.md`（保持 `packagedBuiltinSkillNames()` 与 `install.sh:357` 兼容），由 `syncBuiltinSkills(destination, { platform })` 在 staging 阶段按 `platform ?? process.platform` 渲染**包含 YAML frontmatter `description` 与正文**的最终 `SKILL.md` 写入 `~/.nanoassistant/builtin-skills/computer/nano-computer-use/SKILL.md`，不向托管目录拷入其他平台的模板或参考文件：
- `darwin`：frontmatter `description` 与正文仅描述 Chrome 浏览器 + macOS 原生应用（含 `bundle_id`、macOS 辅助功能/录屏权限、新动作集、后台优先与确认后单步前台）；
- `win32`：frontmatter `description` 与正文仅描述 Chrome 浏览器 + Windows 原生应用（明确 Windows 普通权限开箱即用、先 `list_apps` 查应用标识、后台优先、遇 `background_unavailable` 先试无障碍元素或征求主人确认后再单步 `foreground`、遇管理员窗口 UIPI 止步，零 macOS 权限/bundle_id 噪音）；
- `linux` / 其他：frontmatter `description` 与正文仅描述 Chrome 浏览器并说明当前系统不支持原生桌面窗口控制。

### 6. 五端设置页、后台通知与乐观刷新全落点对齐
**结论**：在 Web/Desktop（`agent-desktop-permissions-card.tsx`、`agent-detail-page.tsx`、`agent-config-toast-host.tsx`、`i18n/{zh,en}.json`）与 iOS（`AgentModels.swift`、`AgentConfigView.swift`、`NanoIMApp.swift`）全量消除 `darwin` / `"Mac"` 硬编码：
- 支持 `platform === 'darwin' || platform === 'win32'` 进入桌面控制状态解析、开启「电脑操作」时的乐观 `"starting"` 态以及保存确认后的自动能力复检；
- `darwin` 保留完整 `needs_permissions`（辅助功能/屏幕录制）与本机 Mac「打开系统设置」入口；
- `win32` 无 TCC 项，`ready` 静默、`starting` 显示平台中性文案（“正在自动准备桌面控制组件…” / “Preparing desktop control…”）、`start_failed`/`not_installed` 展示一键「重试」恢复卡与通知，默认兜底主机名使用平台中性词（`"这台电脑"` / `"this computer"`）而非 `"这台 Mac"` / `"your Mac"`；
- `linux` / `other` 继续归为 `unsupported` 并隐藏卡片。

### 7. 依赖升级与 Milestone 拆分为 M1 + M2
**结论**：同步升级 `cua-driver`（`0.38.0` → `0.87.0`）与 `@playwright/mcp`（`0.0.86` → `0.0.88`），拆分为 **M1（核心升级、跨平台后端/门禁/Skill/五端设置页 + Mac 真机闭环）** 与 **M2（Windows 安装包随包内置、Rust/Node 解压与 Windows 真机端到端验收）**。

## 接口与数据流

### `computer_use(surface: "desktop")` 动作契约（升级后）

| Action | `input` 参数 | `access` 级别 | 底层 `0.87.0` 工具与关键行为 |
|---|---|---|---|
| `status` | `{}` | `observe` | 查询 `desktopStatus`，macOS/Windows 必要时自动准备/恢复并返回结构化状态 |
| `describe` | `{}` | `observe` | 返回当前平台（macOS / Windows）精确动作说明与限制 |
| `list_apps` | `{}` | `observe` | 调用 `list_apps`，过滤受限角色与裸 `ApplicationFrameHost`，返回归一化 `{app, name, pid, running, active, platform_id_kind}` |
| `launch_app` | `{app}` | `review` | 先做跨平台角色黑名单校验；禁止 `urls`/`additional_arguments`/`webkit_inspector_port`；调用 `launch_app` 无激活静默启动（macOS 用 `bundle_id`/`name`，Windows 自动路由 `aumid`/`path`/`name`） |
| `list_windows` | `{app, title?}` | `observe` | 校验目标应用非受限后调用 `list_windows`（Windows 兼容多进程与 UWP 托管窗口并二次过滤受限窗口），返回 `{app, pid, window_id, title}` |
| `bind` | `{app, pid, window_id}` | `review` | 核验应用与窗口存在且非受限、记录初始标题与 PID，触发 `permitsWindow` 消歧保护 |
| `snapshot` | `{query?, since?, max_elements?}` | `observe` | 始终传 `tree_format: 'elements'`、`include_screenshot: false`；支持 `since: "latest"` 增量 diff 并按行号与新 `snapshot_id` 合并/重建 `bound.refs` |
| `screenshot` | `{max_image_dimension?}` | `observe` | 调用 `get_window_state(include_accessibility_tree: false)`，落盘 `.nano-screenshots/window-*.png` 并标记 `bound.pixels = true` |
| `click` | `{element_token \| (x, y), button?, count?, delivery_mode?}` | 默认 `review`；`foreground` 时为 `foreground` | 支持元素点击或基于最新截图的像素点击（`left`/`right`、`count: 1..2`）；默认 `background` |
| `type` | `{element_token \| (x, y), text, replace?, delivery_mode?}` | 默认 `review`；`foreground` 时为 `foreground` | `replace: true` 且有 `element_token` 时走 `set_value` 语义替换，否则走 `type_text`；支持截图像素定位输入 |
| `drag` | `{from_x, from_y, to_x, to_y, button?, delivery_mode?}` | 默认 `review`；`foreground` 时为 `foreground` | 必须先有最新窗口截图；调用 `drag` 在绑定窗口内执行拖拽 |
| `scroll` | `{direction, amount?, x?, y?, delivery_mode?}` | 默认 `observe`；`foreground` 时为 `foreground` | 后台滚动走只读观察，显式 `foreground` 走前台显式授权门禁 |
| `move` | `{x, y}` | `observe` | 必须先有最新窗口截图；调用 `0.87.0` 的 **`hover`** 移动合成光标（固定后台不挪动用户真实鼠标） |
| `key` | `{key, modifiers?, delivery_mode?}` | 后台导航键可短时复用 `observe`；其余 `review`；`foreground` 时为 `foreground` | **拒绝含 `+`/空格的 `key` 串**；白名单放行安全按键与安全编辑组合键（`cmd`/`ctrl` + `a`/`c`/`v`/`x`/`z`/`y`/`s`/`f`）；硬封禁系统级破坏/切窗/退出热键（任意 `win` 组合、`alt+tab`、`alt+f4`、`alt+esc`、`cmd+q`、`cmd+tab`、`cmd+space`、`cmd+h`、`cmd+m`、`ctrl+alt+delete`、`ctrl+shift+esc` 等） |
| `run_steps` | `{steps: [...], observe?, delivery_mode?}` | 默认 `review`；任一步或顶层 `foreground` 时为 `foreground` | 严格子集 Schema（最多 16 步，仅 `click`/`type`/`scroll`/`key`/`move`，禁止单步 `pid`/`window_id`/`scope`/`target`/`foreground_fallback`）；宿主逐项校验并强制 `foreground_fallback: false`；带 `observe` 时强制 `tree_format: 'elements'` 并刷新 `bound.refs` |
| `read_clipboard` | `{}` | `system_clipboard` | 保持既有严格单次消费、Worker fail-closed 与主人显式剪贴板意图/人工确认边界不变 |

### 核心主流程时序图（Windows 后台优先 → 遇阻确认 → 单步前台全链路门禁）

```mermaid
sequenceDiagram
  actor Owner as 主人
  participant Agent as Agent (DSH / 外部 CLI)
  participant Gate as ComputerHost+Approval /<br/>SecurityGate+GateExecutor
  participant Backend as DesktopBackend
  participant Cua as cua-driver.exe (0.87.0, direct MCP)

  Owner->>Agent: 帮我操作 Windows 上的目标应用
  Agent->>Gate: computer_use(desktop, list_apps / list_windows / bind)
  Gate->>Backend: 跨平台角色校验 + 窗口绑定 (background)
  Backend->>Cua: spawn mcp --legacy-mcp --foreground (windowsHide)
  Cua-->>Agent: 绑定成功 + snapshot(elements) / screenshot

  Agent->>Gate: click(element_token 或 x,y) [默认 background]
  Gate->>Backend: 审核通过，投递 delivery_mode="background"
  Backend->>Cua: click(..., delivery_mode="background")
  Cua-->>Backend: structured error: background_unavailable
  Backend-->>Agent: 返回明确阻断说明（不静默切前台，先试无障碍控件或征求主人确认）

  Agent->>Owner: 该窗口当前被遮挡/不支持后台点击，是否允许临时切到前台点这一步？
  Owner->>Agent: 可以，切前台点一下
  Agent->>Gate: click(..., delivery_mode="foreground")
  Gate->>Backend: prepare() -> access: "foreground"
  Gate->>Gate: DSH: 核验主人明确同意+审核 / CLI+Gate: 审核 / 零API CLI: 人工确认卡
  Gate->>Backend: 放行单步 foreground
  Backend->>Cua: click(..., delivery_mode="foreground")
  Cua-->>Backend: 短暂激活 -> SendInput -> 恢复原前台窗口
  Backend-->>Agent: 返回结果（后续步骤自动回归 background）
```

### Agent Context 设计说明（`agent-context-engineering`）

- **Consumer**：开启 `computer_use` Feature 的主 Agent（Global / PA / SingleThread）与所有授权委派的后台 Worker（内置 DSH Worker 与外部 Codex / Claude / Antigravity CLI Worker），运行于 macOS、Windows 与 Linux 节点。
- **Context Lifecycle**：
  1. Gateway 启动时由 `syncBuiltinSkills(destination, { platform })` 在 staging 阶段按当前节点 `process.platform` 渲染**含 YAML frontmatter `description` 与正文**的 `~/.nanoassistant/builtin-skills/computer/nano-computer-use/SKILL.md`（不拷入另一平台模板文件）；
  2. `computer_use` 开启时，该 Skill 索引（已含当前平台准确 `description`）与正文向主 Agent 及授权 Worker 暴露，关闭时立即隐藏；
  3. Agent 调用 `computer_use(surface="desktop", action="status" | "describe")` 时，宿主动态返回当前平台实时状态与动作说明；
  4. 遇到 `background_unavailable` 或 Windows UIPI 管理员隔离时，工具返回结构化、自解释的下一步指引（先试无障碍元素 → 若需前台须先问主人；UIPI 则如实止步报告）。
- **Before / After（模型可见内容变化）**：
  - **Before**：`nano-computer-use/SKILL.md` 的 frontmatter `description` 与正文均硬编码 `macOS`（`native macOS desktop app windows` / `macOS Accessibility` / `bundle_id`），且仅列出旧版 12 个受限动作；Windows 模型在索引阶段就会误判该 Skill 仅用于 macOS。
  - **After**：
    - macOS 节点：frontmatter `description` 与正文仅呈现 Chrome + macOS 桌面（含新动作与 macOS 权限/应用说明）；
    - Windows 节点：frontmatter `description` 与正文仅呈现 Chrome + Windows 桌面（无 macOS 权限或 `bundle_id` 噪音；说明普通权限开箱即用、`list_apps` 应用发现、后台优先、遇 `background_unavailable` 征求主人同意后单步 `foreground`、遇管理员窗口 UIPI 止步）；
    - Linux 节点：frontmatter `description` 与正文仅呈现 Chrome 浏览器并说明当前系统不支持原生桌面窗口控制。
- **Interactions**：同步更新 `packages/personal-assistant/assets/skills/nanoassistant-docs/` 中提及电脑操作仅限 macOS 或旧动作集的描述，避免手册与 `nano-computer-use` 冲突。
- **Validation**：M1/M2 验证 `syncBuiltinSkills` 对 `darwin`/`win32`/`linux` 产出的真实 `SKILL.md`（含 frontmatter `description`）洁净度，并在真实模型对话中取证加载 `nano-computer-use` 与实际发起 `computer_use(desktop)` 调用轨迹。

## 五端对齐矩阵

| 平台 | 处置方式 | 改动落点与验证投影 |
|---|---|---|
| Web | native-sync | 更新 `src/IM/frontend/src/features/settings/agents/{agent-desktop-permissions-card.tsx,agent-detail-page.tsx,agent-config-toast-host.tsx}` 与 `src/IM/frontend/src/i18n/{zh,en}.json`，支持 `win32` 与 `darwin` 双平台状态解析、乐观 `"starting"` 与保存后自动复检，泛化 `"starting"` 与默认主机名文案（无 macOS TCC 权限项与「打开系统设置」）；验证投影：M1 前端单测与真实 Web 设置页验收 |
| Desktop (macOS) | native-sync | 更新 `apps/desktop/src/local_node/desktop_driver.rs`（升级版本常量 `0.87.0`）与 `scripts/build-desktop-archives.py` 打包校验 `cua-driver-rs-0.87.0-darwin-arm64.tar.gz`，保留 `CuaDriver.app` 复用与系统设置白名单直达；WebView 设置页共享 Web；验证投影：M1 Cargo 单测 + macOS 真机实测 |
| Desktop (Windows) | native-sync | 更新 `apps/desktop/src/local_node/{archive.rs,desktop_driver.rs}`、`apps/desktop/src/host_server.rs`、`scripts/build-desktop-archives.py`、`scripts/build-desktop-windows.ps1`、`packaging/desktop/windows/CrewdenDesktop.iss`，随 `seed-archives`（`nocompression`）内置 `cua-driver-rs-0.87.0-windows-x86_64-cli.zip` 并于启动后用系统 `tar.exe -xf` 校验解压至 `helpers/cua-driver/`（优先复用本机已装 `cua-driver.exe`）；WebView 设置页共享 Web；验证投影：M2 Cargo/打包单测 + Windows 10/11 x64 真机安装与端到端实测 |
| iOS | native-sync | 更新 `src/IM/ios/NanoIM/Features/Agents/{AgentModels.swift,AgentConfigView.swift}` 与 `src/IM/ios/NanoIM/App/NanoIMApp.swift`，使 `DesktopPermissions.resolvedState`、乐观 `"starting"`、保存后复检及通知/卡片文案支持 `win32` 与 `darwin`（Windows 无 macOS 权限项，仅异常态展示恢复卡与重试按钮，默认主机名与启动中文案去 Mac 硬编码）；验证投影：M1 iOS 单元测试与视图核对 |
| Node (macOS / Windows / Linux) | native-sync | 更新 `packages/cli-runtime/src/computer/{backend.ts,desktop-status.ts,desktop.ts,computer-gate-executor.ts}`、`packages/cli-runtime/src/mcp/security-gate.ts`、`packages/dsh-integration/src/computer/host.ts`、`packages/dsh-integration/src/policy/{approval.ts,codex-context.ts}`、`packages/dsh-integration/src/guardrail-review.ts`、`packages/personal-assistant/{src/builtin-skills.ts,assets/skills/nano-computer-use/,assets/skills/nanoassistant-docs/}`、`apps/node/src/{capability-requests.ts,node-command-handlers.ts,agent-configuration-service.ts,desktop-control-recovery.ts}`、`apps/im-server/assets/install.sh`、`scripts/contract-inventory/external.ts` 及 `@playwright/mcp` `0.0.88`；Linux 桌面控制继续 `unsupported` 并保留浏览器能力；验证投影：M1 跨平台单测 + macOS 真机实测，M2 Windows 真机实测 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 1：代码、安全门禁、契约与 Context 审查 | 升级 `cua-driver 0.87.0` / `@playwright/mcp 0.0.88`、Windows 交互直连与 `doctor` 探活、全运行时（DSH / CLI+Gate / 零 LLM API CLI）`access: 'foreground'` 与 `system_clipboard` 门禁、`launch_app`/`press_key`/`run_steps`/UWP 安全护栏、分平台 `nano-computer-use`（含 frontmatter `description`）渲染与 delta-spec 是否闭合？ | `change-code-review` + `agent-context-review`（M1 与 M2 收尾审查） | 核对最终 diff、外联清单与依赖边界测试、三平台 `builtin-skills` 输出（含 frontmatter）、跨平台单测（含零 LLM API `foreground` 阻断与放行、UWP/多进程、增量 `refs`、Windows `tar.exe -xf`），以及**真实模型在隔离栈中加载 `nano-computer-use` 并发起 `computer_use(desktop)` 的原始请求/工具轨迹** |
| 编组 2：双平台真机端到端与设置页体验审查 | macOS Apple Silicon 与 Windows 10/11 x64 真机上，零手工安装自动准备、五端设置页/通知恢复体验（无 Mac 误文案）、后台无感操作、Windows 遇 `background_unavailable` 确认后单步前台及管理员窗口提示、以及日常/隔离浏览器回归是否全部真实跑通？ | `product-journey-review` + `frontend-experience-review`（M1 验 macOS + Web/iOS；M2 验 Windows 真机打包与桌面全旅程） | M1 在本机 macOS 隔离栈 + 真实 `cua-driver 0.87.0` + 真实 Chrome/原生 App 实测并核对桌面原生验收表；M2 在用户配合的真实 Windows 10/11 x64 机器上部署实测（含真实 Windows 记事本/计算器后台操作 + 被遮挡/Electron 窗口授权切前台 + UIPI 提示 + 浏览器回归），留存录屏/连续截图、原始日志与验收记录 |

**关键旅程录屏**:
- **M1（macOS 隔离现场，Desktop 桌面端默认视口）**：录制 1 段聚焦短录屏，覆盖“助手设置页桌面状态检查 → 聊天中助手经 `computer_use(desktop)` 发现并静默启动本机原生应用、后台执行多步操作并回传结果（不抢前台焦点）”。
- **M2（Windows 10/11 x64 真机，Desktop 桌面端默认视口）**：录制 1 段聚焦短录屏，覆盖“Windows 原生软件后台无感操作 → 遇被遮挡/不支持后台事件窗口时助手向主人请求确认 → 主人同意后单步切前台完成操作并恢复原窗口”。若用户提供的远程 Windows 环境因远程桌面协议/工具限制无法录制屏幕视频，须在验收记录中写明具体受限条件，并以带时间戳的连续窗口+聊天关键帧截图序列替代供审查者核验。

## 契约层增量 (delta-spec)

- `gateway` (`agent-capabilities`): [specs/gateway/agent-capabilities.md](specs/gateway/agent-capabilities.md) — 扩展 `可选的宿主浏览器与桌面控制`、`PA 内置 skill 启动自举`（按 OS 渲染 `nano-computer-use` 含 frontmatter）与 `macOS 桌面控制组件随包准备、自动拉起与重启恢复`（扩展为 macOS 与 Windows 双平台），完整保留全部既有适用 Scenario。
- `gateway` (`tool-approval`): [specs/gateway/tool-approval.md](specs/gateway/tool-approval.md) — 补充扩展桌面动作（`launch_app`、像素点击/拖拽、安全快捷键、`run_steps`）与单步 `foreground` 前台接管在全链路（含零 LLM API 节点）必须显式确认的审核契约，完整保留零 LLM API 剪贴板“或人工确认”及后台 Worker fail-closed 约束。
- `im` (`desktop-client`): [specs/im/desktop-client.md](specs/im/desktop-client.md) — 扩展桌面端随包分发桌面控制组件契约，覆盖 Windows 10/11 x64 `seed-archives` 内置与启动期 `tar.exe -xf` 校验解压（非安装器上下文）。
- `im` (`agents-nodes`): [specs/im/agents-nodes.md](specs/im/agents-nodes.md) — 扩展 `电脑操作权限引导与故障恢复`，支持 Windows 节点的就绪静默态、准备中态与故障一键重试恢复卡。

## 风险与回退

- **风险 1：`cua-driver 0.87.0` 相比 `0.38.0` 存在返回字段或错误码微调**
  - 缓解：已完成真实 `0.87.0` 二进制 `tools/list`、`--help` 与脚本核验，捕获了 `move_cursor` → `hover`、`--legacy-mcp --foreground`、`permissions` 仅限 macOS、`install.sh` 需 `--no-connect --no-test` 等关键差异；M1 在本机 macOS 用真实 `0.87.0` 执行全动作集成验证。
- **风险 2：Windows Defender / SmartScreen 或杀软对未签名 `cua-driver.exe` 拦截/文件锁定**
  - 缓解：采用 staging + `rename_with_retry` / 退避重试与 SHA-256 校验；探活失败时准确进入 `start_failed` 并在设置页提供一键重试与清晰错误信息，绝不阻塞节点或回滚助手保存；采用交互直连 MCP 模式避免孤儿常驻 `serve` 进程阻塞安装升级卸载；M2 在真实 Windows 环境实测验证。
- **风险 3：Windows `foreground` 切窗被系统 ForegroundLock 拒绝或 UWP `ApplicationFrameHost` 归属复杂**
  - 缓解：`DesktopBackend` 透传结构化拒绝说明不盲目重试；`list_windows` 严格过滤受限角色并拒绝直接以 `ApplicationFrameHost.exe` 作为目标 `app`，绑定 `list_windows` 实际返回的可控窗口 PID。
- **风险 4：`@playwright/mcp` `0.0.86` → `0.0.88` 升级引入扩展配对或 `--init-page` 回归**
  - 缓解：M1 运行全部 browser 单元/集成测试并在 macOS 真机实测 `daily` + `isolated` 模式，M2 在 Windows 真机复验；回退仅需还原 `package.json` / `pnpm-lock.yaml` 版本号。
- **回退方案**：两项依赖版本与 Windows 驱动随包逻辑均集中在独立版本常量、平台分支与 descriptor 中，出现严重阻断时可通过单次 PR 回退依赖锁定版本或关闭 Windows 平台分支，不影响 macOS 既有能力。

## 一次性部署迁移

无（新版安装包与节点升级后自动原子刷新内置 `nano-computer-use` Skill 并按需提取新版随包驱动，不涉及存量数据库或人工生产迁移）。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 栈（IM + Node + Web，macOS） | `./scripts/e2e-down.sh` | `./scripts/e2e-up.sh` | 核对 `.e2e.json` 中 IM `/health` 返回 200 且节点在线 |
| 本地 `cua-driver` 0.87.0（macOS 测试态） | `CREWDEN_CUA_DRIVER_APP` 指向隔离解压的 `0.87.0` `CuaDriver.app`；测试后可按需 `stop` 隔离实例 | 节点/宿主自动通过 `ensureDesktopDriverRunning` 静默拉起 | `<binary> permissions status --json` 返回 `daemon_running: true` |
| Windows 10/11 x64 真机 Crewden Desktop（M2） | 通过系统托盘退出 Crewden Desktop（`cua-driver.exe` 为交互直连子进程，随会话结束自动退出） | 启动安装后的 `CrewdenDesktop.exe` | IM 节点在线，`desktop_permissions.state === "ready"`，`<helpers>/cua-driver/cua-driver.exe doctor` 正常 |

**Review 驱动方式**：
- **M1**：运行窄单测与全量相关测试（`cli-runtime`、`dsh-integration`、`personal-assistant`、`node`、`frontend`、`apps/desktop` Cargo 测试、iOS 合同/队列单测、`scripts/docs-check`、`scripts/check_platform_parity.py`、外联清单与依赖边界测试），并在本机 macOS 隔离栈中用真实 `cua-driver 0.87.0`、真实 Chrome 与真实模型验证 `nano-computer-use` 加载、全动作端到端桌面/浏览器任务并录制短旅程。
- **M2**：验证 Windows 打包脚本与 `apps/desktop` Cargo 测试（含 `.zip` 解压、重试与复用），并在用户配合的真实 Windows 10/11 x64 机器上部署测试产物，端到端实测零手工安装、后台无感操作、遇 `background_unavailable` 确认切前台、管理员窗口提示及浏览器回归并留存录屏/连续截图证据。

**验收前置**：
- M1：本机 macOS 具备可用 LLM API 配置、Chrome 与 macOS 辅助功能/屏幕录制权限（及隔离解压的 `0.87.0` `CuaDriver.app`）。
- M2：用户提供的 Windows 10/11 x64 真机/远程环境（具备常规原生软件如记事本/计算器、一个被遮挡/Electron 测试窗口、一个管理员权限验证窗口，以及 Chrome 浏览器）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 依赖升级、跨平台桌面能力扩展、全链路前台门禁、分平台 Skill 与全端设置页对齐（Mac 真机闭环） | 无 | A | `packages/cli-runtime/src/computer/{backend.ts,desktop-status.ts,desktop.ts,computer-gate-executor.ts}`, `packages/cli-runtime/src/mcp/security-gate.ts`, `packages/cli-runtime/package.json`, `packages/dsh-integration/src/computer/host.ts`, `packages/dsh-integration/src/policy/{approval.ts,codex-context.ts}`, `packages/dsh-integration/src/guardrail-review.ts`, `packages/dsh-integration/package.json`, `pnpm-lock.yaml`, `packages/personal-assistant/src/builtin-skills.ts`, `packages/personal-assistant/assets/skills/{nano-computer-use,nanoassistant-docs}/`, `apps/node/src/{capability-requests.ts,node-command-handlers.ts,agent-configuration-service.ts,desktop-control-recovery.ts}`, `src/IM/frontend/src/features/settings/agents/{agent-desktop-permissions-card.tsx,agent-detail-page.tsx,agent-config-toast-host.tsx}`, `src/IM/frontend/src/i18n/{zh,en}.json`, `src/IM/ios/NanoIM/Features/Agents/{AgentModels.swift,AgentConfigView.swift}`, `src/IM/ios/NanoIM/App/NanoIMApp.swift`, `apps/im-server/assets/install.sh`, `scripts/build-desktop-archives.py`（macOS `0.87.0` 部分）, `scripts/contract-inventory/external.ts`, 及对应测试 | **[reviewer]** 1. 本机 macOS 真实 `cua-driver 0.87.0` + 真实模型端到端通过：`list_apps` 发现应用、`launch_app` 无激活启动（不含 `urls`）、`snapshot(since:"latest")`、元素与截图坐标点击/右键双击/拖拽、常用安全按键、`run_steps`、后台不抢焦点，且拒绝系统热键/组合键字符串/浏览器/终端/未授权剪贴板/未获主人同意的 `foreground`；并交付 macOS 关键旅程短录屏。<br>2. 真实模型加载 `nano-computer-use` 时，frontmatter `description` 与正文均仅呈现当前平台指引，关闭「电脑操作」立即收回。<br>3. Web / macOS Desktop / iOS 设置页与生效通知在 macOS 保留完整权限引导与自动刷新；在模拟 Windows 节点下无 `"Mac"`/`"your Mac"` 误文案、开启时进入乐观 `"starting"` 并自动复检、在 `start_failed`/`not_installed` 显示一键重试。<br>4. 日常/隔离浏览器在 `@playwright/mcp 0.0.88` 下无回归。<br>**[worker]** 1. `cua-driver` `0.87.0` SHA-256（含 `install.sh` `--no-connect --no-test` 与外联清单）测试通过，`@playwright/mcp` 升级至 `0.0.88`。<br>2. 跨平台单测覆盖：`access: 'foreground'` 在 DSH / CLI+LLM Gate / 零 LLM API CLI 三条链路的显式授权与 fail-closed、Windows `doctor` 探活与官方 `install.ps1` 路径解析、Windows 多进程/UWP/角色封禁、`since:"latest"` 与 `run_steps(observe)` `bound.refs` 更新、`builtin-skills` 三平台 frontmatter+正文渲染、以及 Web/iOS 单测全绿。<br>3. `scripts/docs-check`、`test_runtime_dependency_contract.py` 与受影响包构建全绿。 |
| M2 | Windows 桌面端随包内置驱动、双侧 `.zip` 解压与 Windows 真机端到端验收 | M1 | B | `apps/desktop/src/local_node/{archive.rs,desktop_driver.rs}`, `apps/desktop/src/host_server.rs`, `scripts/build-desktop-archives.py`（Windows `cua-driver` 打包）, `scripts/build-desktop-windows.ps1`, `packaging/desktop/windows/CrewdenDesktop.iss`, 及对应 Rust/Python/打包测试与 Windows 真机验收证据 | **[reviewer]** 1. 在真实 Windows 10/11 x64 机器上部署新版 Crewden Desktop / Node：未预装 `cua-driver` 时开启「电脑操作」零手工安装即就绪，已有本机安装（含官方 `install.ps1` 目录）时优先复用，重启后自动恢复，且无残留孤儿 `serve` 进程阻塞卸载/覆盖升级。<br>2. 真实模型在 Windows 真机完成后台无感操控原生应用（如记事本/计算器）不抢焦点不挪鼠标。<br>3. 真实 Windows 遇被遮挡或不支持后台事件的窗口时，不静默切前台，经主人确认后仅单步临时切前台并恢复原窗口；主人拒绝或遇管理员权限窗口（UIPI）时如实止步说明；交付 Windows 真机短录屏（或按受限说明交付带时间戳连续截图序列）。<br>4. Windows 真机日常/隔离浏览器在 `@playwright/mcp 0.0.88` 下无回归。<br>**[worker]** 1. `build-desktop-archives.py --platform desktop-win32-x64` 校验并产出 `desktop-cua-driver-win32-x64.{zip,json}`，`build-desktop-windows.ps1` 复制入 `seed-archives\`，`CrewdenDesktop.iss` 以 `nocompression` 完整打入安装包。<br>2. `apps/desktop` Cargo 测试与 Node `desktop-status` 测试验证 Windows `tar.exe -xf` 解压、校验 `cua-driver.exe`+`cua-driver-uia.exe`、锁/重试与既有安装复用，且 ready marker 版本常量已统一升级至 `0.87.0`。<br>3. 归档双平台真机验收证据并完成全量 CI 核验。 |
