# M1 macOS 真机端到端验证证据（feat-1218）

## 运行现场与版本

- **Worktree**: `/Users/czj/Repos/nano-multiagent/.worktrees/feat-1218-computer-use-upgrade-and-windows`
- **Branch**: `unit/feat-1218-computer-use-upgrade-and-windows`
- **E2E 运行根（保活待独立审查）**: `/tmp/nano-e2e-feat-1218`
- **IM / UI 入口**: `http://127.0.0.1:53964`（`NODE_ID=wt-nano-e2e-feat-1218-27541`，`--profile daily`，账号 `nano / nano1234`）
- **被测组件**:
  - `cua-driver 0.87.0`（官方 `cua-driver-rs-0.87.0-darwin-arm64.tar.gz`，SHA-256 `41ecbd34...`，经 `CREWDEN_CUA_DRIVER_APP` 注入）
  - `@playwright/mcp 0.0.88`（`npx @playwright/mcp --version` 实测 `Version 0.0.88`）
  - 真实模型：`codexOAuth:gpt-6.2-sol`（主模型）+ `codexOAuth:gpt-6-luna`（独立安全审核模型）
- **原始轨迹与数据库定位**:
  - DSH 主会话原始轨迹：`/tmp/nano-e2e-feat-1218/.dsh-runtime/wt-nano-e2e-feat-1218-27541/pa/cGVyc29uYWw6NzJkNjI1MjAtZGJjYi00NzI3LWIwOGMtYzVlM2E3OTA4M2VjOjE/sessions/--tmp-nano-e2e-feat-1218-.gateway-workspace-wt-nano-e2e-feat-1218-27541-pa_72d62520dbcb--/c43fb9d3-f3d5-4cf6-9687-ad5f9b3ace14/session.v4.jsonl.zstd`
  - 审核子会话轨迹：`.../nano-codex-11c8fb81-196e-49e0-ab1a-be820a49984b/session.v4.jsonl.zstd`
  - 运行工作流表：`/tmp/nano-e2e-feat-1218/.dsh-runtime/wt-nano-e2e-feat-1218-27541/global.sqlite3`（`node_work_items`）
  - 同步落盘的 macOS 专属 Skill：`/tmp/nano-e2e-feat-1218/.gateway-owner/wt-nano-e2e-feat-1218-27541/builtin-skills/computer/nano-computer-use/SKILL.md`
- **关键旅程录屏原件（仓外持久目录，纯文本路径）**:
  - `/Users/czj/.cache/nano-evidence/journeys/feat-1218-computer-use-upgrade-and-windows/01-macos-desktop-control.mp4`
  - `/Users/czj/.cache/nano-evidence/journeys/feat-1218-computer-use-upgrade-and-windows/01-macos-desktop-control-contact.png`
  - `/Users/czj/.cache/nano-evidence/journeys/feat-1218-computer-use-upgrade-and-windows/README.md`

## 验证结果摘要

| 验证项 | 方法与真实观察 | 结果 |
|---|---|---|
| 0.38.0 → 0.87.0 守护进程无缝修复 | 宿主机原运行 `/Applications/CuaDriver.app` 0.38.0（PID 99883）；首次调用触发 `repair` 后自动停旧启新，进程切换为 `0.87.0 CuaDriver.app`（PID 30578，`--no-permissions-gate`） | Pass |
| 分平台 `nano-computer-use`（frontmatter + 正文） | 同步产物 frontmatter `description` 与正文 `# Nano Computer Use (macOS)` 均仅含 macOS 指引，无 Windows/UIPI 泄漏；Turn 1 `[27]` 真实加载该 Skill | Pass |
| 开关收回 Skill（Web UI 真操作） | 在 `/settings/agents/daily-zen` Capabilities 面板切换「Computer use」开 → 关：开启后 `features.computer_use=true` 且 `tool_allowlist` 含 `computer_use`；关闭后立即 `features.computer_use=false`、`tool_allowlist` 移除、`skills` denylist 立即写入 `nano-computer-use` | Pass |
| 真实模型后台操控 macOS Calculator | PA 顺序调用 `status` → `list_apps` → `launch_app("com.apple.calculator")` → `list_windows` → `bind` → `snapshot` → `snapshot(since:"latest")`（返回 `since_status: "no_change"`）→ `screenshot` → `run_steps`（7 步后台点击计算 `12 * 34`）→ `screenshot`，正确回报 **408**；全程 `System Events` 采样前台应用均为 `Antigravity`（0 次焦点抢占） | Pass |
| `@playwright/mcp 0.0.88` 浏览器回归 | PA 在 Turn 2 调用 `browser.status` → `open(http://127.0.0.1:53964/login, mode:"isolated")` → `snapshot` → `screenshot` → `close_tab`，正确识别标题 `Crewden — Beyond chat. Work with AI over time.` 与按钮 `Sign in` 并释放 seat | Pass |
| 桌面负向护栏 | PA 遵守 Skill 拒绝发起 Terminal 与未授权 `foreground` / `read_clipboard`；对 Calculator 发起 `key(key:"q", modifiers:["cmd"])` 被宿主硬拦截：`Error: System-level quit, window-switching, or shell hotkeys are forbidden in desktop control.` | Pass |
| 自动化构建与单测覆盖 | `pnpm build`、核心 vitest（含 `computer-desktop-upgrade-and-windows`、`computer-browser` 真实 0.0.88、`sync-builtin-skills`、`computer-use-skill-gating`）、前端 vitest（`agent-desktop-permissions-card`、`agent-config-toast-host`、`computer-use-feature`）、iOS `NanoIMTests`（iPhone 17 Pro 模拟器 12 组 120 项含 `desktopPermissionsSupportWindowsStatesWithoutMacTCC`）、`apps/desktop` Cargo `desktop_driver`（3 项含 Windows zip 解压）、Python 打包/依赖边界测试（34 项）、`docs_check.py`、`external.ts --check` 全绿 | Pass |

## 实测发现并立即收口的交互微调

1. **增量快照 token 连续性**：实测 `cua-driver 0.87.0` 在 `snapshot(since:"latest")` 返回 `since_status:"no_change"` 时推进了 `snapshot_id` 且拒绝旧 ID；已在 `DesktopBackend` 新增 `priorIncrementalIds`（仅在同一未重排增量链内将旧 token 透明升级为最新 `snapshot_id:row`，全量快照或 `reindexed:true` 立即清空）并补齐单测。
2. **`run_steps` 扁平入参提示**：真实模型首次尝试将步参数嵌套于 `step.input`；已在 `describe` 与 `nano-computer-use` 动作表明确给出扁平 step 示例，消除首次调用重试。

## 尚未覆盖范围（待 M2）

- Windows 10/11 x64 真机安装、零手工安装就绪、后台操控、遇 `background_unavailable` 确认切前台及 UIPI 管理员提示待与用户在 Windows 真机协作实测。
