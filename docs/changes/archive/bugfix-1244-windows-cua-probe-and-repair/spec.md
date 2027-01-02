# bugfix-1244: Windows CUA 驱动探活 Fail-Closed、旧系统驱动自动回退与损坏修复重解压

## 背景与问题（Audit R3-20 / R3-21）

在 Windows 桌面控制（`cua-driver 0.87.0`）的实测与审计中发现两类影响可用性与自愈能力的问题：

1. **R3-20（Windows CUA 探活 fail-open，且旧/不完整系统驱动错误掩盖可用内置 0.87.0 驱动）**：
   - `evaluateWindowsDoctorOutput()` 在遇到空输出 `""`、`{}`、`{"probes":[]}`、`{"ok":false}`（无 `error` probe）或纯文本报错时，均默认放行返回 `{ available: true, state: 'ready' }`。
   - 当系统路径存在旧版 `cua-driver.exe`（不支持 `doctor --json` 子命令）时，`desktopStatus()` 会降级执行 `--version` 且忽略版本/Session 0/同目录 `cua-driver-uia.exe` 完整性，直接判为 `ready`，导致真正执行桌面工具时才报错。
   - Node 与 Desktop 壳解析 Windows 系统候选驱动时仅检查 `cua-driver.exe` 存在，未校验同目录 `cua-driver-uia.exe`，且即使系统驱动不兼容也无条件跳过内置 0.87.0 驱动解压与回退。
2. **R3-21（随包驱动文件损坏但压缩包 SHA 标记一致时，点击重试命中短路永不重解压）**：
   - Node 与 Desktop 壳的 `.cua-driver-ready.json` 仅记录压缩包 `sha256`；一旦已解压的 `cua-driver.exe` 或 `cua-driver-uia.exe` 被截断/损坏，点击「重试」或冷启动自检会因压缩包 `sha256` 相同直接短路返回，无法自我修复。
   - `ensureDesktopDriverRunning(..., { repair: true })` 的内部超时预算（8s）与 `node.desktop_control.ensure`（10s）在 Windows 强制重新解压 zip + 探活场景下余量偏紧。

## 目标与产品决策（Decision D3）

- **探活严格 Fail-Closed**：Windows `doctor --json` 仅在返回合法 JSON 对象、非 Session 0、`ok !== false`、包含非空 `probes` 且至少有一个 `ok`/`pass`/`passed` 探针、零致命错误探针时才判定 `ready`；空输出、非法 JSON、无探针或纯文本报错一律判定 `start_failed`（并保留 Session 0 诊断）。
- **候选完整性校验与自动内置回退（Decision D3）**：
  - 未配置显式环境变量覆盖（`CREWDEN_CUA_DRIVER_APP` / `NANO_CUA_DRIVER_APP` / `CREWDEN_CUA_DRIVER_PATH`）时，Windows 系统候选必须同时具备 `cua-driver.exe` 与同目录 `cua-driver-uia.exe`。
  - 移除 `--version` 盲判 `ready` 捷径；按 `[显式覆盖?, ...完整系统候选, 内置 0.87.0]` 顺序探测：系统候选通过则复用；系统候选上报 Session 0 时立即返回 Session 0 诊断（绝不回退掩盖）；系统候选不兼容或非 Session 0 失败时自动回退（必要时解压）并探测内置 0.87.0 驱动，且 `DesktopBackend` 实际启动已验证通过的二进制。
  - 若用户显式设置了环境变量覆盖，则严格尊重该覆盖，不静默切换至内置驱动。
- **提取文件 SHA-256 校验与强制原子修复重解压**：
  - Node 与 Desktop 壳同步升级 `.cua-driver-ready.json`，在保留压缩包 `sha256` 的同时记录各核心二进制的 `files` SHA-256（兼容旧版无 `files` 标记，按过期处理并自动补齐）。
  - 非强制路径同样校验已解压文件非空且 SHA-256 一致，发现损坏即自动重解压；`repair: true`（`force: true`）无条件跳过标记短路、校验种子压缩包 SHA-256、临时目录解压并原子替换、重写完整标记，并把修复超时预算调整至 `12_000ms`（严格低于 15s RPC 上限）。
