# bugfix-1242 修复 Desktop 安装包下载后直接误报「已发起连接」的状态机缺陷

## 背景与问题（R3-02 / Decision D4）

在 Web 首次引导页（`/onboarding`）以及设置页「连接新电脑」（`NodeConnectGuide`）中，`DesktopDualInstallPicker` 负责展示 Crewden Desktop（Windows `.exe` / macOS `.dmg`）的安装与连接引导。

### 现象与根因

- `src/IM/frontend/src/desktop/desktop-install-picker.tsx` 原仅维护二态状态机 `desktopPhase: "initial" | "launched"`，缺少类似 `WindowsInstallPanel` 的中间 `"downloaded"` 态。
- 用户首次点击安装包下载按钮（Windows `.exe` 或 macOS `.dmg`）时，虽然已向父组件正确传入 `onStartDesktopOrWindows?.(false)`（表示并未拉起桌面客户端），但组件内部却立即执行 `setDesktopPhase("launched")`。
- 这导致界面立刻切换为「已在 Crewden Desktop 中发起连接 / 请在打开的桌面客户端窗口中登录并确认绑定此节点」并把主按钮换成「重新打开 Desktop」，掩盖了“需先运行安装包”的指引，误导首次安装用户在客户端尚未安装时苦等桌面窗口弹出。
- 此外，在 `"launched"` 态点击「重新下载安装包」时未回退阶段，界面仍停留在 `"launched"`；切换安装形态（`entry`）时也未重置阶段。

## 多端说明

Platform-Parity-Exempt: 仅修复 Web 引导页与设置页中 Desktop 安装包下载器的前端展示状态机（initial/downloaded/launched），不涉及共享协议、IM 服务端、Node 或 iOS 原生代码变更

## 修复方案

1. **三态展示状态机（`src/IM/frontend/src/desktop/desktop-install-picker.tsx`）**：
   - 将 `desktopPhase` 扩展为 `"initial" | "downloaded" | "launched"`，在 `updateSelection` 切换系统标签（`os`）或安装形态（`entry`）时自动重置为 `"initial"`。
   - `"initial"` 态点击安装包下载链接（`download_url`）：调用 `onStartDesktopOrWindows?.(false)` 并进入 `"downloaded"` 态。
   - `"downloaded"` 态（`aria-live="polite"`）：
     - 标题展示「安装包已开始下载」（英文：`Installer download started`），明确区分于 `"launched"` 态的「已在 Crewden Desktop 中发起连接」。
     - 正文按所选系统分别指引用户先运行 `.exe` 或打开 `.dmg` 完成安装，再回到当前页面点击下方按钮连接（macOS 下保持 `<MacInstallGuide />` 可见且可交互）。
     - 主操作为 `connect_url`（「安装完成，打开 Crewden Desktop 连接」），点击后调用 `onStartDesktopOrWindows?.(true)` 并进入 `"launched"` 态；次操作为「重新下载安装包」（`download_url`，保持 `"downloaded"` 态）。
   - `"initial"` 态直接点击「已安装，在桌面端打开」（`connect_url`）：保持原语义，调用 `onStartDesktopOrWindows?.(true)` 并直接进入 `"launched"` 态。
   - `"launched"` 态点击「重新下载安装包」：调用 `onStartDesktopOrWindows?.(false)` 并回退至 `"downloaded"` 态。
2. **回归单测（`src/IM/frontend/src/desktop/desktop-install-picker.test.tsx`）**：
   - 覆盖 Windows 下载进入 `"downloaded"` → 点击连接进入 `"launched"` → 重新下载回到 `"downloaded"` 完整路径；
   - 覆盖 macOS 下载进入 `"downloaded"` 且保留 `<MacInstallGuide />` 触发与弹窗交互；
   - 覆盖 `"initial"` 态直接点击 `connect_url` 进入 `"launched"`；
   - 覆盖切换 OS 标签与切换安装形态重置 `desktopPhase` 回 `"initial"`；
   - 覆盖英文 locale 下 `"downloaded"` 态文案。

## 验证

- 前端定向单测：`npx vitest run src/desktop/desktop-install-picker.test.tsx src/desktop/desktop-client.test.tsx src/features/onboarding/onboarding-page.test.tsx src/features/settings/nodes/nodes-page.test.tsx` — 4 个文件 66/66 全部通过。
- 前端类型检查：`npx tsc -b --noEmit`（`src/IM/frontend`）通过。
- 仓库门禁：`check_source_size.py`、`check_change_unit_archived.py`、`check_platform_parity.py` 全部通过。
