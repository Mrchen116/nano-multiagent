# feat-1218-computer-use-upgrade-and-windows: Review

## 范围与版本

- **本次问题与需求/设计位置**：
  - 需求规格：[`spec.md`](spec.md)
  - 技术设计（Gate 2 Round 1 `Approved`）：[`design.md`](design.md) / [`design-review.md`](design-review.md)
  - 4 份增量规范：[`specs/gateway/agent-capabilities.md`](specs/gateway/agent-capabilities.md)、[`specs/gateway/tool-approval.md`](specs/gateway/tool-approval.md)、[`specs/im/desktop-client.md`](specs/im/desktop-client.md)、[`specs/im/agents-nodes.md`](specs/im/agents-nodes.md)
  - 实机验收证据：[`M1-core-upgrade-and-cross-platform/evidence/macos-real-e2e.md`](M1-core-upgrade-and-cross-platform/evidence/macos-real-e2e.md)、[`M2-windows-bundle-and-dual-device-acceptance/evidence/windows-real-e2e.md`](M2-windows-bundle-and-dual-device-acceptance/evidence/windows-real-e2e.md)
- `executed_base`: `f99394e57`（`origin/develop` 初次执行基线）
- `validated_at`: `d83c30d602e45f0367ac640eb73a2719c80085ad`（Stage 4 Round 2 独立复审收口 SHA；Round 1 为 `ba20b1a2d`）
- `effective_base`: `11e49b4a0`（同步最新 `origin/develop`）
- `effective_through`: `e38533309`（含 `origin/develop` 同步与 `feat-1208` `HostApprovalDecision` 语义对齐）
  - 合并审计结论（`change-merge`）：`f99394e57..11e49b4a0` 共推进 5 个 PR（`feat-1208`、`bugfix-1217`、`feat-1216`、`feat-1217`、`bugfix-1218`），自动合并无文本冲突；经逐文件业务语义核查，识别出 `feat-1208` 在 `packages/cli-runtime/src/computer/computer-gate-executor.ts` 将 `requestHumanApproval` 升级为 `normalizeHostApprovalDecision` + `timed-out` + `requestReason` 结构化返回。已在合入提交 `e38533309` 中将本单新增的 `prepared.access === 'foreground'` 两个人工确认分支同步对齐 `feat-1208` 契约并补充单测覆盖（`{ outcome: 'allowed-once' | 'timed-out' }`、`requestReason`、`input.surface`/`input.action`），`pnpm build`、后端 29/29、前端 8/8、Python 契约与打包 34/34 全部通过；其余 8 个重叠文件改动（`feat-1216` 删除 UX、`bugfix-1217`/`1218` 节点控制面稳定性）与本单桌面控制升级业务语义正交无冲突，Round 2 独立审查结论完整保留。
- **整体结论**：**`Approved`**

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 代码正确性、跨平台依赖升级、安全硬边界与 4 份 Delta-Spec 校对 | `change-code-review` + `agent-context-review` · 独立审查组 Group 1（subagent `ea08fb14-775f-4810-84a8-e4476ea37833`，未参与实现）· Round 1 (`ba20b1a2d`) → Round 2 复审 (`d83c30d60`) | **`pass`**（`Approved`） | 全部 4 份 delta-spec 判定 `aligned`；Round 1 发现的 4 项 CRITICAL 与 2 项 WARNING 全部独立复核关闭；独立运行 backend vitest 25/25、frontend vitest 5/5、`cargo test desktop_driver` 3/3、pytest 34/34、`docs-check`、`inventory:contracts` 均通过；确认 `nano-computer-use/SKILL.md` 按 OS 精准渲染、无跨平台泄露、禁用即撤回且 live macOS 副本已同步至 `0529df4e3`。 |
| macOS Apple Silicon 与 Windows 10/11 x64 双平台真机端到端旅程验证 | `product-journey-review` · 独立审查组 Group 2（subagent `d678547c-5784-4e67-aec9-3bd5b38b0752`，未参与实现）· Round 1 (`ba20b1a2d`) → Round 2 复审 (`d83c30d60`) | **`pass`**（`Approved`） | 独立核查 macOS M1（`0.38.0 -> 0.87.0` 自动升级、后台无感计算器 `12 * 34 = 408`、`front_samples: ["Antigravity"]`、`@playwright/mcp 0.0.88` 隔离浏览器、`Cmd+Q` 拦截、开关关闭撤回 Skill）与 Windows M2（冷启动零手工解压、`cua-driver.exe` 0 残留、Session 0 fail-closed、W1 后台记事本灰标题栏、W2 Turn 8 `background_unavailable` 停步询问 → Turn 9 `proactive_review` 无人值守继续拒切前台 → Turn 10 自然口语同意后单步前台点击并回归后台拍图、W4 隔离浏览器与 `Alt+F4` 拦截）。已知限制如实记录：远端 Windows 为内置 `Administrator`（`FilterAdministratorToken=0`，High Mandatory Level），UIPI 跨完整性拒绝由单测覆盖；浏览器实机覆盖 `isolated` 轨；Windows 打包验证覆盖 Node 解压 + `cargo test desktop_driver`（真机 `tar.exe -xf` 2/2 通过），未执行完整 Inno Setup GUI 安装卸载。 |
| 五端设置页（Web / Desktop / iOS）权限与恢复体验及文案一致性 | `frontend-experience-review` · 独立审查组 Group 2（subagent `d678547c-5784-4e67-aec9-3bd5b38b0752`，未参与实现）· Round 1 (`ba20b1a2d`) → Round 2 复审 (`d83c30d60`) | **`pass`**（`Approved`） | 在活栈 `http://127.0.0.1:53964` 经 Playwright 桌面 `1440×900` 与移动 `390×844` 中英双语实测：Windows `ready` 就绪静默态无 Mac 误文案；Windows `start_failed` 展示 `待恢复` / `Needs recovery` + `桌面控制组件暂未启动` + `重试`（不误报 `需本机授权` / `Permission needed`）；macOS `needs_permissions` 保留 `需本机授权` / `Permission needed` + `需要 Mac 系统权限`；Web（8/8）与 iOS（`AgentCapabilityQueueStoreTests` 5/5、`NanoIMTests` 120/120）对齐一致。 |
| 关键旅程录屏与 README 章节核验 | `product-journey-review` · 独立审查组 Group 2（subagent `d678547c-5784-4e67-aec9-3bd5b38b0752`）· Round 2 (`d83c30d60`) | **`pass`**（`Approved`） | 核实 `01-macos-desktop-control.mp4`（`01:14`）与重录后的 `02-windows-desktop-control.mp4`（`01:16`，`1440×900` H.264）及关键帧拼图：`02` 拼图第 2 格清晰呈现 Windows `Capabilities`（4.5s 停留、零 Mac 误文案）、第 3 格呈现 Turn A `background_unavailable` 停步询问、第 4–12 格呈现 Turn B 自然口语同意 → 单步前台执行并回传真机 UWP 计算器截图；`README.md` 章节与原始 DB 时间戳一致。 |

### 五端对齐与保留项核对（Platform Parity）

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| creation/Web | retained | src/IM/frontend/src/features/settings/agents/cli-main-runtime.test.tsx | 本单仅变更已有 Agent 详情页 `Capabilities` 的桌面权限/恢复态文案与徽标拆分，未改变 Web 端新建 Agent 流程或表单契约，既有创建行为完整保留。 |
| settings/Web & Desktop | pass | src/IM/frontend/src/features/settings/agents/agent-desktop-permissions-card.test.tsx | 支持 `win32` 桌面控制状态、`needs_permissions` 与 `needs_recovery` 徽标拆分及平台中性就绪/准备文案。 |
| settings/iOS | pass | src/IM/ios/Tests/AgentCapabilityQueueStoreTests.swift | 同步支持 `win32` 平台判断、`needsPermissionBadge` vs `needsRecoveryBadge` 拆分及非 Mac 主机中性文案。 |
| desktop-shell/macOS & Windows | pass | tests/unit/test_desktop_packaging.py | 双平台随包 `seed-archives/` 分发与非安装器上下文校验解压，macOS 保留 Gatekeeper 扩展属性，Windows 使用内置 `tar.exe -xf` 并校验双可执行文件。 |

## Findings 与关闭

- **R1-F1（`CRITICAL` → `closed`）**：`apps/desktop/src/host_server.rs:530` 保留了 `#[cfg(target_os = "macos")]`，导致 Windows `CrewdenDesktop.exe` 启动不会调用 `ensure_bundled_cua_driver_extracted`。
  - **Resolution**：提交 `0529df4e3` 改为 `#[cfg(any(target_os = "macos", target_os = "windows"))]`；已在 macOS（3/3）与真实 Windows 10 x64 `x86_64-pc-windows-msvc`（2/2，零错误零新增警告）验证编译与单测通过；Group 1 于 `d83c30d60` 独立复核关闭。
- **R1-F2（`CRITICAL` → `closed`）**：`packages/cli-runtime/src/computer/desktop.ts` 的 `run_steps` 未解包 0.87.0 嵌套 `observation.state`，且 `.catch(() => null)` 后回退二次调用 `client.call('run_steps')` 会在出错时重复执行整批动作。
  - **Resolution**：提交 `0529df4e3` 在 `mcp.ts` 新增单次调用 `callWithStructured`，`desktop.ts` 改为严格单次调用并解包 `rawObs.state ?? rawObs ?? structured`；补充回归单测验证单次调用与嵌套状态追踪；Group 1 于 `d83c30d60` 独立复核关闭。
- **R1-F3（`CRITICAL` → `closed`）**：`packages/cli-runtime/src/computer/scope.ts` 的 `permitsForegroundTakeover` 允许确认动词可选导致拒绝/提问句误判，且不接受助手提问后的自然短回复（如「可以」「Yes, go ahead」）。
  - **Resolution**：提交 `0529df4e3` 收紧中英文允许/拒绝/疑问匹配规则，新增 `assistantAskedForegroundConsent` 与 `ComputerHost.recentAssistantAskedForeground`；单测与 Windows 真机 Round 2（Turn 8 停步提问 → Turn 9 `proactive_review` 拦截 → Turn 10 自然口语放行）验证通过；Group 1 于 `d83c30d60` 独立复核关闭。
- **R1-F4（`CRITICAL` → `closed`）**：macOS `launch_app` 传入应用显示名（如 `Safari`、`Terminal`、`iTerm`、`Xcode`、`Script Editor`）可绕过角色拦截。
  - **Resolution**：提交 `0529df4e3` 在 `desktop-status.ts` 新增 `checkMacDesktopNameRole` 并在 `desktop.ts` `launch_app` 强制校验；补充回归单测；Group 1 于 `d83c30d60` 独立复核关闭。
- **R1-F5（`WARNING` → `closed`）**：`DesktopBackend.current()` 在后台输入前仍校验无关 `expectedForeground`，导致用户切换其他无关应用时意外解绑后台窗口。
  - **Resolution**：提交 `0529df4e3` 移除后台输入对无关前台应用的解绑校验，保留窗口存在性、标题一致与同应用焦点冲突校验；补充回归单测；Group 1 于 `d83c30d60` 独立复核关闭。
- **R1-F6（`WARNING` → `closed`）**：Web 与 iOS 在 Windows `start_failed`/`not_installed` 时将 `Computer use` 特性行徽标误标为 `需本机授权` / `Permission needed`，且未用文案 `desktopPermissionsReady` 仍写 Mac。
  - **Resolution**：提交 `0529df4e3` 将 `需本机授权` / `Permission needed` 严格限定于 `needs_permissions`，为 `start_failed`/`not_installed` 新增 `待恢复` / `Needs recovery` 徽标，并将 `desktopPermissionsReady` 泛化为平台中性文案；Web 8/8、iOS 5/5 与活栈双端中英截图验证通过；Group 2 于 `d83c30d60` 独立复核关闭。
- **R1-F7（`WARNING` → `closed`）**：Round 1 的 `02-windows-desktop-control.mp4` 存在提前发送同意与 W4 重叠，且 `Capabilities` 停留仅约 1 秒未清晰落入关键帧拼图。
  - **Resolution**：提交 `d83c30d60` 基于 SQLite `relay_tasks` 与 `agent_work_active_turns` 权威收口同步重跑干净两轮 W2，延长 `Capabilities` 停留至 4.5 秒并重录 `02-windows-desktop-control.mp4`（`01:16`）与关键帧拼图、更新 `README.md` 与 `windows-real-e2e.md`；Group 2 于 `d83c30d60` 独立复核关闭。
- **R1-F6-parity（`WARNING` → `closed`）**：`scripts/check_platform_parity.py` 要求本 `review.md` 显式声明 `creation/Web | retained`。已在上方《五端对齐与保留项核对》补齐并将通过脚本验证。
- **当前存活 Findings**：**无（0 项）**。

## 流程收口

- **重要目标和关键设计覆盖**：`cua-driver` `0.38.0 -> 0.87.0`、`@playwright/mcp` `0.0.86 -> 0.0.88`、macOS Apple Silicon + Windows 10/11 x64 双平台零手工安装与自动恢复、默认后台优先 + 显式确认单步前台硬门禁（覆盖 DSH / 外部 CLI+LLM Gate / 零 LLM API 三类运行时）、实用动作安全壳、按 OS 渲染且开关联动撤回的 `nano-computer-use` Skill、五端设置页对齐及双平台真机端到端验收均已完整覆盖。
- **开放问题 / pending / inconclusive**：无。
- **最终 delta 校对**：Group 1 已核验全部 4 份 delta-spec 为 `aligned`，现已全部归并至 canonical `docs/specs/`（`docs/specs/gateway/agent-capabilities.md`、`docs/specs/gateway/tool-approval.md`、`docs/specs/im/desktop-client.md`、`docs/specs/im/agents-nodes.md`）。
- **版本变化后保留 / 补验的判断与依据**：在合入最新 `origin/develop`（`11e49b4a0`）后，已针对 `feat-1208` 的 `HostApprovalDecision` 契约补齐 `computer-gate-executor.ts` 前台确认分支对齐与单测验证，并通过全量工作区构建与契约测试。
- **关键旅程录屏**：已交付 2 段双平台真机关键旅程录屏及关键帧拼图、章节索引（仓外持久目录 `/Users/czj/.cache/nano-evidence/journeys/feat-1218-computer-use-upgrade-and-windows/`，不写入 PR 正文）：
  - `01-macos-desktop-control.mp4`（`01:14`，M1 macOS 真机后台计算器与静默就绪态）
  - `02-windows-desktop-control.mp4`（`01:16`，M2 Windows 10 x64 真机 Capabilities 就绪静默态、Turn A `background_unavailable` 停步询问与 Turn B 自然口语单步前台执行并回归后台截屏，录制版本 `0529df4e3`）
- **测试资源回收结果**：已全部回收并核实（均在两位独立审查者关闭 `Approved` 后执行）：
  - macOS 隔离 E2E 栈：`./scripts/e2e-down.sh --wt /tmp/nano-e2e-feat-1218` 已停止并删除 `/tmp/nano-e2e-feat-1218` 与 `/tmp/feat-1218-r2.bundle`，确认零残留进程（`MAC_E2E_CLEAN`）。
  - SSH 反向隧道：后台任务 `task-1205` 已终止。
  - Windows 10 x64 临时现场：计划任务 `NanoFeat1218WinNode` 已停止并注销（`WIN_TASK_EXISTS=False`），测试进程与 `cua-driver.exe` 零残留（`WIN_CUA_PROCS=0`），`C:\Temp\feat-1218-wt`、`C:\Temp\feat-1218-runtime`、`C:\Temp\feat-1218-stage` 全部清空（`WIN_TEMP_REMAINING=`），`C:\Repos\nano-multiagent` 已执行 `git worktree prune` 并保持 `develop` 干净无脏改动；宿主机个人配置与注册表未触碰。
  - 仓外关键旅程录屏目录 `~/.cache/nano-evidence/journeys/feat-1218-computer-use-upgrade-and-windows/` 完整保留供用户回看。
- **交付范围与剩余事项**：归档至 `docs/changes/archive/feat-1218-computer-use-upgrade-and-windows/`，运行全套本地交付门禁后推送分支 `unit/feat-1218-computer-use-upgrade-and-windows` 并创建指向 `develop` 的 PR；开发 worktree 按项目规则保留至 PR 合入后清理，不自动 merge。
