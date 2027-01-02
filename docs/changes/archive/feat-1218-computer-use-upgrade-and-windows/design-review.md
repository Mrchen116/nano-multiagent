# Gate 2 Design Review — `feat-1218-computer-use-upgrade-and-windows`

## Round 1

### Metadata

- **Reviewer**: independent Gate 2 Design Reviewer (`change-design-reviewer`, subagent `023cb47b-8253-408d-afa7-d5ab079ee5e2`)
- **Review target**: `docs/changes/feat-1218-computer-use-upgrade-and-windows/`（`spec.md`、`design.md`、`specs/gateway/agent-capabilities.md`、`specs/gateway/tool-approval.md`、`specs/im/desktop-client.md`、`specs/im/agents-nodes.md`、`M1-core-upgrade-and-cross-platform/`、`M2-windows-bundle-and-dual-device-acceptance/`）
- **review_mode**: `full`
- **mode_reason**: Round 1 首次全量 Gate 2 设计审查，覆盖双平台依赖升级、跨平台协议与安全边界、Agent Context 生命周期、五端对齐、delta-spec、审查安排与 Milestone 拆分。
- **started_at**: `2026-12-28T17:45:13+09:00`
- **completed_at**: `2026-12-28T17:51:30+09:00`
- **duration**: `6m 17s`

### Verdict

**Issues Found** — `4 CRITICAL` / `5 WARNING` / `2 Recommendations`

方案的总体架构方向正确（延续单一 `computer_use(surface, action, input)` 入口、`--legacy-mcp --foreground` 嵌入、`seed-archives` 延迟解压、复用 `DesktopPermissions` 契约与既有恢复卡、M1/M2 先 Mac 后 Windows 隔离风险），但经逐项对照仓库真实产品组装入口与上游 `cua-driver 0.87.0` 二进制及文档核实，在 **Windows 驱动探活/生命周期模型**、**`delivery_mode: "foreground"` 全运行时（尤其零 LLM API 外部 CLI）显式授权门禁**、**`DesktopBackend` 跨平台协议与安全绕过防护**、**Windows `.zip` 解压与 `install.sh` 升级路径** 上存在 4 处会令下游实施直接走偏或引入安全绕过的 CRITICAL 缺口，另在五端文案/刷新落点、Skill 渲染收口与 frontmatter、delta-spec 保留条款及关键旅程录屏上存在 5 处 WARNING。需修订后复审。

### Coverage 与证据

1. **现状断言与上游 `cua-driver 0.87.0` 核实**：
   - 已对本地 scratch 产物执行 `shasum -a 256`、`tar -tzf`、`unzip -l` 与实机二进制 `--help` / `list-tools` / `describe` 核验：
     - `cua-driver-rs-0.87.0-darwin-arm64.tar.gz` SHA-256 为 `41ecbd3418a905c92624c11514ace06728181fbd5d5fde3b46d3e68d311a435a`，内含 `cua-driver-rs-0.87.0-darwin-arm64/CuaDriver.app/`（含签名目录 `_CodeSignature/` 与 `Contents/MacOS/cua-driver`），断言准确。
     - `cua-driver-rs-0.87.0-windows-x86_64-cli.zip` SHA-256 为 `3318de3886c23a0724a31b163daf24260e8ccce78384299cb0e58ad6ea4bd03b`，内含 `cua-driver.exe`、`cua-driver-uia.exe`、`LICENSE`、`THIRD_PARTY_NOTICES.md`（无多余 SDK DLL），断言准确。
     - `cua-driver 0.87.0` 实测确认：`mcp --legacy-mcp --foreground` 合法；`move_cursor` 已更名为 `hover`；`run_steps` 含 `foreground_fallback` 默认 `false`；`packages/cli-runtime/package.json` 与 `packages/dsh-integration/package.json` 现状均为 `@playwright/mcp` `0.0.86`。
     - **实测偏差**：`cua-driver permissions --help` 与 `win-cli.zip` 二进制符号表及 `WINDOWS.md` / `RUNTIME.md` 均确认 `permissions status` 为 **macOS 专属**，且 Windows 交互会话下裸 `cua-driver.exe mcp` 为进程内直接拥有运行时（不依赖外部 `serve` 守护进程），同时 `install.ps1` 官方安装位置为 `%LOCALAPPDATA%\Programs\trycua\cua-driver-rs\bin\cua-driver.exe`（见 `R1-C1`）。
2. **关键组装入口、安全边界与架构/复用判断**：
   - 已核对 `packages/cli-runtime/src/computer/{desktop-status.ts,desktop.ts,scope.ts,backend.ts,computer-gate-executor.ts,host-computer-executor.ts}`、`packages/cli-runtime/src/mcp/security-gate.ts`、`packages/dsh-integration/src/computer/host.ts`、`packages/dsh-integration/src/policy/{approval.ts,codex-context.ts}`、`packages/dsh-integration/src/guardrail-review.ts`、`apps/node/src/{capability-requests.ts,node-command-handlers.ts,agent-configuration-service.ts,desktop-control-recovery.ts}`、`apps/desktop/src/{local_node.rs,host_server.rs,local_node/desktop_driver.rs,local_node/archive.rs}`、`apps/desktop/Cargo.toml`、`scripts/{build-desktop-archives.py,build-desktop-windows.ps1,contract-inventory/external.ts}`、`packaging/desktop/windows/CrewdenDesktop.iss` 与 `apps/im-server/assets/install.sh`。
   - **架构与复用判断**：
     - 职责归属合理：桌面驱动解析/解压/状态归 `@nano/cli-runtime`（Node 侧）与 `apps/desktop/src/local_node/desktop_driver.rs`（Desktop 壳启动期），节点恢复与 RPC 归 `apps/node`，DSH 席位与并发锁归 `packages/dsh-integration`，共享 wire schema 复用 `packages/product-contracts/src/node-rpc.ts` 的 `DesktopPermissions` 无需扩字段，符合 `AGENTS.md` 架构红线。
     - 但安全门禁跨 DSH（`ComputerHost` + `NanoApproval`）与外部 CLI（`HostToolSecurityGate` + `HostComputerGateExecutor` + `guardrail.review.computer_use`）两条链存在明显不对称，方案未在 `PreparedAction` 与门禁层统一收口 `foreground` 显式授权（见 `R1-C2`）；`DesktopBackend` 对 `launch_app.urls`、`press_key` 组合串、Windows UWP `ApplicationFrameHost.exe` 与 `since: "latest"` token 缓存未收口（见 `R1-C3`）；Windows `.zip` 解压与 `install.sh` 升级产物未落定（见 `R1-C4`）。
3. **Agent Context（设计模式评估）**：
   - 已核对 `packages/personal-assistant/src/builtin-skills.ts`、`packages/personal-assistant/assets/skills/nano-computer-use/SKILL.md`、`packages/personal-assistant/assets/skills/nanoassistant-docs/references/skills-tools-memory.md` 与 `apps/im-server/assets/install.sh:357`。
   - 方向正确：保持 `nano-computer-use` 单一名与 `computer/` 独立分区，按节点 OS 输出纯净指引并在工具返回中携带 `background_unavailable` / UIPI 自解释提示。
   - **设计缺口**：Key Decision 5 对实现方式留有“静态 references 或同步时渲染 `SKILL.md`”二选一未收口，且未指出当前 `SKILL.md` 的 YAML frontmatter `description` 硬编码了 `macOS`（会在加载 Skill 前就影响 Windows 模型选路，见 `R1-W2`）。
4. **五端对齐矩阵与 Frontend Experience（设计模式评估）**：
   - 已核对 `src/IM/frontend/src/features/settings/agents/{agent-desktop-permissions-card.tsx,agent-detail-page.tsx,agent-config-toast-host.tsx}`、`src/IM/frontend/src/i18n/{zh,en}.json`、`src/IM/ios/NanoIM/Features/Agents/{AgentModels.swift,AgentConfigView.swift,AgentCapabilityQueueStore.swift}` 与 `src/IM/ios/NanoIM/App/NanoIMApp.swift`。
   - **原型判断**：本单仅复用既有桌面权限与故障恢复卡片并补齐 `win32` 分支文案，不引入新页面、新布局或新交互模型，无需额外生成 `prototype.html`。
   - **落点缺口**：方案遗漏 `NanoIMApp.swift` 及 Web/iOS 多处 `starting` 文案与默认主机名硬编码 `"Mac"` / `"your Mac"`，且 `agent-detail-page.tsx` 与 `AgentConfigView.swift` 启用乐观 `"starting"` 与保存后复检仍硬编码 `platform === "darwin"`（见 `R1-W1`）。
5. **审查安排与关键旅程录屏**：
   - 编组 1（`change-code-review` + `agent-context-review`）与编组 2（`product-journey-review` + `frontend-experience-review`）均已选齐对应专项，且明确要求真实模型在隔离栈与双平台真机实测（无静态降级），证据方法充分。
   - **录屏缺口**：本单包含 Windows/macOS 新增可见端到端用户旅程（设置页恢复卡 + 聊天中助手操作本机原生软件与前台确认交互），但 `关键旅程录屏` 写为 `不录`，与 `docs/development/journey-recording.md` 判据不相称（见 `R1-W5`）。
6. **Delta-spec 锚定与一致性**：
   - `python3 scripts/docs_check.py` 已运行通过（273 maintained Markdown sources, 77 required routes）。
   - 4 个 delta 文件均锚定正确 canonical 目标；但 `specs/gateway/agent-capabilities.md` 漏保留原 `PA 内置 skill 启动自举` 的 5 个有效 Scenario 与分区清单（见 `R1-W3`），`specs/gateway/tool-approval.md` 在零 LLM API 剪贴板条款上漏保留“或人工确认”及“后台 Worker fail-closed”（见 `R1-W4`）。
7. **一次性部署迁移与 Milestone**：
   - 无需数据库或人工迁移（`无` 结论成立）。
   - M1 → M2 串行划分合理（无并行范围冲突），但需补齐上述接线落点（如 `security-gate.ts`、`NanoIMApp.swift`、`install.sh` 明确方案与 Windows `.zip` 解压落点）并在退出标准中明确 `foreground` 在零 LLM API 与 LLM Gate 双路径的闭环验证。

### 历史问题闭环

Round 1 为首次审查，无历史遗留问题。

### Issues

#### `R1-C1` [CRITICAL] Windows `cua-driver.exe` 探活命令与进程生命周期模型和上游 `0.87.0` 契约冲突

- **具体位置**：`design.md` Key Decision 3（“启动与探活机制”与既有安装解析顺序）、`Runbook for Reviewer`
- **证据**：
  1. `design.md` Key Decision 3 写明：“Windows 下通过隐藏窗口（`CREATE_NO_WINDOW` / `windowsHide: true`）以 `cua-driver.exe serve --no-permissions-gate` 静默拉起守护进程（或由 `desktopStatus` 通过 `cua-driver.exe permissions status --json` 探活）”。
  2. 实测 `cua-driver 0.87.0` 二进制（`permissions --help`、`serve --help`、`win-cli.zip` 内 `cua-driver.exe` 符号）及官方 `WINDOWS.md` / `RUNTIME.md`：
     - `cua-driver permissions` 明确声明为 **`macOS only`**（`Inspect or raise macOS TCC permission grants (macOS only)`），并非 Windows 探活命令；
     - `cua-driver serve` 是**不会自行退出的前台常驻守护进程**，而现有 `packages/cli-runtime/src/computer/desktop-status.ts:75` 的非 `.app` 分支使用 `exec(binaryPath, ['serve', '--no-permissions-gate'], { signal, timeout: 5000 })`，若按此方式拉起必然阻塞满 5 秒后超时被杀；
     - 官方 `RUNTIME.md` 与 `WINDOWS.md:510-563` 明确说明：在 Windows 交互用户会话（Session 1+）中，裸 `cua-driver.exe mcp --legacy-mcp --foreground` **在进程内直接拥有完整运行时**，不依赖也不自动代理到 `cua-driver serve` 守护进程（仅在 Session 0 如 SSH 下才需通过 `--socket \\.\pipe\cua-driver` 连接交互会话守护进程）。若额外常驻一个脱离管理的 `cua-driver.exe serve` 进程，还会带来退出/覆盖安装/卸载时（`CrewdenDesktop.iss` `CloseApplicationsFilter=*.exe` 与 `DesktopGatewayHost.exe` 停服路径）文件锁与孤儿进程风险。
  3. 官方 `WINDOWS.md:437` 标明 Windows 官方安装脚本（`install.ps1`）默认路径为 `%LOCALAPPDATA%\Programs\trycua\cua-driver-rs\bin\cua-driver.exe`，`design.md` Key Decision 3 列举的既有安装候选路径漏掉了这一官方默认路径。
- **未修后果**：按当前设计实施 M1/M2 将导致 Windows 节点 `desktopStatus` 持续误报 `start_failed`、拉起 `serve` 必定超时失败或残留孤儿进程阻塞安装包升级卸载，且无法复用用户经官方 `install.ps1` 安装的本机组件。
- **修订要求**：
  - 明确收口 Windows 的唯一运行拓扑（推荐对齐官方交互会话直连模型：`DesktopBackend` 在交互会话中直接以 `windowsHide: true` 拉起 `cua-driver.exe mcp --legacy-mcp --foreground`；`desktopStatus` 校验 `cua-driver.exe` 与同目录 `cua-driver-uia.exe` 并通过快速只读探针如 `cua-driver.exe doctor` 或 `--version` + 校验非 Session 0 判定 `ready`/`start_failed`，不常驻无主 `serve` 守护进程；若坚持守护进程模型，则必须明确 `spawn(..., { detached: true, windowsHide: true, stdio: 'ignore' })`、`cua-driver.exe status` 探活、`mcp --socket` 接线以及 Desktop 退出/升级/卸载时的停止回收链路）；
  - 在 Windows 既有本机安装解析顺序中补入官方路径 `%LOCALAPPDATA%\Programs\trycua\cua-driver-rs\bin\cua-driver.exe`。

#### `R1-C2` [CRITICAL] `delivery_mode: "foreground"` 显式主人授权门禁在 DSH 与外部 CLI（含零 LLM API 节点）全链路未闭合

- **具体位置**：`design.md` Key Decision 2、接口与数据流、`specs/gateway/tool-approval.md`
- **证据**：
  1. `spec.md` 与 `specs/gateway/tool-approval.md` 均承诺：无论是否配置 LLM API，`delivery_mode: "foreground"` 均**不随普通写操作拉平放行**，必须核实主人已明确同意前台接管后才允许单步执行，外部事件/无人值守/非主人代办/未经同意一律 fail-closed。
  2. 核对当前代码全部 3 条执行链路，方案均未定义闭合机制：
     - **零 LLM API 外部 CLI 链路（`packages/cli-runtime/src/computer/backend.ts` + `computer-gate-executor.ts:110-250` + `packages/cli-runtime/src/mcp/security-gate.ts:218-268`）**：`PreparedAction['access']` 只有 `'observe' | 'review' | 'system_clipboard'`；`design.md` 表格把 `click`/`type`/`drag`/`key`/`run_steps`/`scroll(foreground)` 全部标为 `review`。而在 `HostComputerGateExecutor.execute()` 第 246-248 行，当 `prepared.access === 'review'` 且 `!isGuardrailEnabled()`（零 LLM API）时，会**直接执行 `prepared.run(signal)`**，跳过任何前台同意校验或人工审批卡！同时 `security-gate.ts:218-268` 只特判了 `action === 'read_clipboard'`，既未拦截 `delivery_mode: "foreground"`（含 `run_steps` 单步内嵌 `foreground`），也在 `unattendedFallback === 'allow'` 时会放行 `foreground`。
     - **LLM Gate / DSH 链路（`packages/dsh-integration/src/computer/host.ts` + `policy/approval.ts` + `guardrail-review.ts`）**：`ComputerHost.prepare()` 目前只对 `action.window` 和 `access === 'system_clipboard'` 做宿主确定性校验；`guardrail.review.computer_use` 与 `codexPolicy` 中均无针对 `delivery_mode: "foreground"` 必须核验主人显式同意前台接管的规则，方案仅泛称“宿主核实主人对话上下文包含明确前台接管授权并经 `NanoApproval` 审核通过”，未明确具体契约（例如是否新增独立 `access: 'foreground_review'` 或 `PreparedAction.foreground?: boolean`、零 LLM API 节点走人工审批卡还是确定性意图核验、DSH 与外部 CLI 是否共用同一判定标准）。
     - **窗口焦点防漂移冲突（`packages/cli-runtime/src/computer/desktop.ts:144-146`）**：现有 `DesktopBackend.current()` 在每次输入前强制校验 `foreground === bound.foreground`，否则抛出 `Frontmost application changed` 并解绑。在多轮交互（用户切换自己正在使用的窗口后再同意切前台）或单步 `foreground` 执行后系统恢复前台焦点略有偏差/延迟时，方案未说明 `bound.foreground` 校验应如何调整，否则会误杀合法的后台/前台步骤。
- **未修后果**：零 LLM API 外部 CLI 助手可直接绕过主人确认静默抢占用户前台窗口（直接违背安全契约）；DSH 与外部 CLI 门禁语义分裂；且合法单步 `foreground` 或用户正常切窗办公后操作会触发 `Frontmost application changed` 误报阻断。
- **修订要求**：
  - 在 `PreparedAction` 中显式建模前台接管边界（例如新增 `foreground?: boolean` 或独立 `access: 'foreground'`，并覆盖 `click`/`type`/`drag`/`scroll`/`key`/`run_steps` 顶层与单步字段）；
  - 明确三条路径（DSH + Auto、外部 CLI + LLM Gate、零 LLM API 外部 CLI）对 `foreground` 的统一门禁规则：外部事件 / `return_to_agent` / `unattended`（含 `unattendedFallback: 'allow'`）一律 fail-closed；有 LLM Gate 时在 `host_observation` 与审核策略中明确要求核验主人当轮/上下文已明确同意前台接管，无 LLM API 时绝不拉平放行（必须经确定性主人确认或显式人工审批卡 `requestHumanApproval` 放行，与 `system_clipboard` 同级）；
  - 明确 `DesktopBackend.current()` 对前台焦点漂移的判定边界（区分“后台模式校验目标窗口仍存在且标题未变/非同应用焦点歧义”与“用户在自己工作窗口间切换不应无故破坏后台绑定”，以及单步 `foreground` 后如何刷新绑定状态）。

#### `R1-C3` [CRITICAL] `DesktopBackend` 跨平台协议与安全护栏存在明确绕过口与 Windows 运行期断点

- **具体位置**：`design.md` Key Decision 1、Key Decision 4、接口与数据流
- **证据**（逐项对照 `packages/cli-runtime/src/computer/desktop.ts` 与实测 `cua-driver 0.87.0` `describe` schema 及 `WINDOWS.md`）：
  1. **`launch_app({ urls })` 绕过浏览器隔离红线**：`design.md` 动作表给 `launch_app` 开放了 `{app, urls?}`。按 `cua-driver 0.87.0` `WINDOWS.md:190,340` 与 `describe launch_app`，传 `urls: ["https://..."]` 会直接调起默认浏览器打开网页，违背 `spec.md` 与 `specs/gateway/agent-capabilities.md`“严禁通过桌面路径操作浏览器”红线。方案未禁止 `http:`/`https:`/协议型 URL（也未显式封禁底层 `launch_app` 的 `additional_arguments` / `webkit_inspector_port` 参数）。
  2. **`press_key` 组合字符串绕过热键黑名单，且 `run_steps` 缺少严格归一化子集约束**：实测 `cua-driver 0.87.0` `describe press_key` 支持直接把组合键写在 `key` 字段（如 `key: "alt+f4"`、`key: "cmd+q"`、`key: "win+r"` 且 `modifiers` 为空）；若只校验 `modifiers`，可直接绕过系统热键封禁。同时 `describe run_steps` 原生支持 3 种 step 形态且允许单步覆盖 `pid`/`window_id`/`scope: "desktop"`/`target: { kind: "desktop" }`/`delivery_mode: "foreground"`，方案未明确 `DesktopBackend` 必须仅接受严格白名单 schema、强制覆写每步目标为当前 `this.bound` 并逐项校验热键/token/截图前提/前台授权。
  3. **Windows `lookup()` / `screenshot` 与 UWP / 多进程应用的识别断点**：现有 `desktop.ts:109-125` 强耦合 macOS：① 无条件要求 `check_permissions().accessibility === true` 与 `screen_recording === true`（Windows 无 TCC 布尔项）；② 要求 `list_apps` 命中 `running.length === 1`（Electron 应用在 Windows 上普遍为多进程，`running.length > 1` 会直接失败）；③ `list_windows` 按 `row.pid === pid && row.layer === 0` 过滤，而在 Windows 上（`WINDOWS.md:695-740`）UWP 应用（计算器、Win11 记事本等）顶层窗口由 `ApplicationFrameHost.exe` 托管，其窗口 `pid` 与内部 UWP 进程 `pid` 不同。方案未给出 Windows 下 `list_apps` → `list_windows` → `bind` 的具体归属与防伪造角色校验流程（例如如何防止通过 `ApplicationFrameHost.exe` 绕过 Edge / Windows Terminal 的角色黑名单）。
  4. **`snapshot(since: "latest")` 与 `run_steps(observe)` 会破坏 `bound.refs` token 缓存**：现有 `desktop.ts:238` 每次 `snapshot` 都会 `bound.refs.clear()`。而 `0.87.0` `describe get_window_state` 明确规定：`since: "latest"` 只返回增量变更（`+`/`~`/`-`），且未变更行也须改用新 `snapshot_id`；`describe run_steps` 的 `observe: {}` 默认 `tree_format: "markdown"`（不返回 `elements` 数组）。若直接清空缓存或未显式传 `tree_format: "elements"`，后续 `click(element_token)` 会被 `DesktopBackend` 以 `Observe the target window again` 误拒。
- **未修后果**：存在明确的浏览器/热键安全绕过；Windows 主场景（Win11 计算器/记事本 UWP 与多进程 Electron 应用）在 `list_windows`/`bind` 阶段即告失败；增量观察与批执行后无法继续操作元素。
- **修订要求**：
  - 明确收窄 `launch_app` 输入：禁止 `additional_arguments`/`webkit_inspector_port`，并移除 `urls` 或严格限定仅允许已存在本地文件/目录路径（硬拒绝 `http:`/`https:` 及任意非本地文件 URI）；
  - 明确 `press_key` 先拒绝或规范化拆分含 `+` 的组合键字符串再过统一白名单与系统热键黑名单；明确 `run_steps` 仅接受单一严格子集 schema、禁止单步覆盖 `pid`/`window_id`/`scope`/`target`/`foreground_fallback`；
  - 明确 Windows 与 macOS 分支下的 `check_permissions` 校验逻辑、多进程/UWP（含 `ApplicationFrameHost.exe`）的 `list_apps`/`list_windows`/`bind` 归属与角色校验算法；
  - 明确 `snapshot(since: "latest")` 与 `run_steps(observe)` 的 `tree_format: "elements"` 传参与 `bound.refs` 增量合并/snapshot_id 更新策略。

#### `R1-C4` [CRITICAL] Windows 随包 `.zip` 解压落点在 Rust 与 Node 两侧均未落定，且 `install.sh` 升级至 `0.87.0` 缺少上游产物核实

- **具体位置**：`design.md` Key Decision 3、现状分析、Milestones（M1 & M2）
- **证据**：
  1. **Windows `.zip` 解压方式未指定且现有代码不可直接复用**：核对 `apps/desktop/Cargo.toml` 无任何 `zip` crate；现有 `apps/desktop/src/local_node/archive.rs:195-214` 固定调用 `tar.exe -xzf -`（`-z` 强制 gzip，对 `.zip` 直接报错）；现有 `desktop_driver.rs:175` 和 `desktop-status.ts:246` 固定调用 macOS `/usr/bin/tar -xzf`。Windows 10 1803+ / Windows 11 内置 `bsdtar`（`tar.exe -xf`）可解 `.zip`，但必须去掉 `-z` 且沿用 `archive.rs:205` 的 `current_dir` 宽字符路径兼容与 `rename_with_retry` 防杀软/文件锁策略（或显式引入纯 Rust `zip` crate）；Node 侧 `desktop-status.ts` 在 Windows 上同样需确定具体的 `.zip` 解压实现（含 `windowsHide: true` 与 Unicode 路径安全）。
  2. **`apps/im-server/assets/install.sh` 升级路径未核实上游 `0.87.0` 资产**：现有 `install.sh:360-366` 固定拉取 `cua-driver-rs-v0.38.0/_install-rust.sh` 与 `raw.githubusercontent.com/.../cua-driver-rs-v0.38.0/libs/cua-driver/scripts/_install-common.sh` 并做硬编码 SHA-256 校验（受 `scripts/contract-inventory/external.ts:67-68` CI 外联清单强制约束）。但 `0.87.0` 官方 `README.md` / `MACOS.md` 已改为 `https://cua.ai/driver/install.sh`；`design.md` 把 `install.sh` 列入 M1 范围却未核实 `cua-driver-rs-v0.87.0` 是否仍发布上述两个脚本及其 SHA-256，也未决定是否直接改为下载并校验已核实的 `cua-driver-rs-0.87.0-darwin-arm64.tar.gz`（SHA-256 `41ecbd34...`）解压安装。
- **未修后果**：M2 在 Windows 实现解压时临时引入未经评审的依赖或误用 `tar.exe -xzf` 导致解压失败/中文用户名路径乱码；M1 实施 `install.sh` 时因上游脚本路径变更或缺失哈希而阻塞外联契约 CI。
- **修订要求**：
  - 明确 `desktop_driver.rs`（Rust）与 `desktop-status.ts`（Node）在 Windows 上解压 `desktop-cua-driver-win32-x64.zip` 的具体实现机制（如复用 Windows 系统 `tar.exe -xf` + `configure_hidden_command` + 宽字符 `current_dir` + `rename_with_retry`，或明确引入的 crate/工具）、防覆盖旧运行中二进制的锁/重试策略，以及同时验证同目录 `cua-driver.exe` 与 `cua-driver-uia.exe` 完整性；
  - 明确 `apps/im-server/assets/install.sh` 升级到 `0.87.0` 的具体下载 URL 与已核实的 SHA-256（或改为直接拉取校验 `cua-driver-rs-0.87.0-darwin-arm64.tar.gz`），并同步明确 `scripts/contract-inventory/external.ts` 的精确变更项。

---

#### `R1-W1` [WARNING] 五端设置页与后台通知落点遗漏多处 macOS 硬编码（`NanoIMApp.swift`、`starting` 文案、默认主机名与启用复检条件）

- **具体位置**：`design.md` 现状分析、Key Decision 6、五端对齐矩阵、Milestones M1
- **证据**：
  - iOS 侧方案漏列 [`src/IM/ios/NanoIM/App/NanoIMApp.swift`](../../../src/IM/ios/NanoIM/App/NanoIMApp.swift#L1165-L1193)（`desktopPermissionNotice` 兜底主机名为 `L("运行电脑", "your Mac")`）；
  - Web [`src/IM/frontend/src/i18n/zh.json`](../../../src/IM/frontend/src/i18n/zh.json#L1515) / [`en.json`](../../../src/IM/frontend/src/i18n/en.json#L1523) 的 `desktopPermissionsStarting` 与 iOS [`AgentConfigView.swift`](../../../src/IM/ios/NanoIM/Features/Agents/AgentConfigView.swift#L1185-L1188) 的 `starting` 状态文案均硬编码为“正在自动准备 **Mac** 桌面控制组件…” / “Preparing **Mac** desktop control…”；
  - Web [`agent-desktop-permissions-card.tsx`](../../../src/IM/frontend/src/features/settings/agents/agent-desktop-permissions-card.tsx#L104)、[`agent-config-toast-host.tsx`](../../../src/IM/frontend/src/features/settings/agents/agent-config-toast-host.tsx#L46) 与 iOS [`AgentConfigView.swift`](../../../src/IM/ios/NanoIM/Features/Agents/AgentConfigView.swift#L1154) 兜底主机名均硬编码 `"这台 Mac"` / `"your Mac"`；
  - Web [`agent-detail-page.tsx`](../../../src/IM/frontend/src/features/settings/agents/agent-detail-page.tsx#L1447)（及 L1985）与 iOS [`AgentConfigView.swift`](../../../src/IM/ios/NanoIM/Features/Agents/AgentConfigView.swift#L1050)（及 L1691）仅在 `platform === "darwin"` 时进入乐观 `"starting"` 态并在开启 `computer_use` 后自动刷新能力状态，Windows 节点将被跳过。
- **未修后果**：Windows 用户在开启「电脑操作」或查看恢复卡片/后台生效提示时会看到“正在自动准备 Mac 桌面控制组件…”与 `"your Mac"`，且开启后不自动进入准备中态与自动刷新。
- **修订要求**：将 `NanoIMApp.swift` 补入设计落点与 M1 范围；明确按 `perms.platform` 泛化上述 `starting` 文案、默认主机名（如 `"这台电脑"` / `"this computer"`）以及 `darwin` + `win32` 双平台乐观 `"starting"` 与保存后自动复检条件。

#### `R1-W2` [WARNING] `nano-computer-use` 分平台方案留有“或”分支未收口，且遗漏 YAML frontmatter `description` 平台化

- **具体位置**：`design.md` Key Decision 5、Agent Context 设计说明
- **证据**：
  1. Key Decision 5 写了两种不同架构的“或”分支（在 `assets` 中保留通用 `SKILL.md` + `references/desktop-{macos,windows}.md`，**或**在 `syncBuiltinSkills` 同步时按 `options.platform ?? process.platform` 写入仅含当前平台指引的 `SKILL.md`），二者对模型实际可见 Context 与目录洁净度影响不同，且前者与 `specs/gateway/agent-capabilities.md`“该文件内容按当前节点操作系统精准呈现……不混入其他操作系统的无关提示”存在张力。
  2. 核对现行 [`packages/personal-assistant/assets/skills/nano-computer-use/SKILL.md`](../../../packages/personal-assistant/assets/skills/nano-computer-use/SKILL.md#L1-L4)：其 YAML frontmatter `description` 明确写着 `native macOS desktop app windows` 与 `local macOS GUI applications`。在 DSH 与外部 CLI 中，Skill 索引（`name` + `description`）在加载正文之前就会注入模型上下文；若只替换正文而不按平台渲染 frontmatter `description`，Windows 节点上的模型在索引层看到“macOS GUI applications”后会误判该 Skill 不适用于 Windows 任务。
- **未修后果**：实施选型含糊；若忽略 frontmatter `description` 平台化，Windows 真实模型可能拒绝加载 `nano-computer-use` 或误报不支持 Windows 桌面应用。
- **修订要求**：收口为单一确定方案——推荐保留包内源 `packages/personal-assistant/assets/skills/nano-computer-use/SKILL.md` 以兼容 `packagedBuiltinSkillNames()` 与 `install.sh:357`，由 `syncBuiltinSkills(destination, { platform })` 在 staging 阶段按目标平台（`darwin` / `win32` / `linux`）渲染**含 frontmatter `description` 与正文**的最终 `SKILL.md`（且不把另一平台的模板文件拷入托管目录 `~/.nanoassistant/builtin-skills/computer/nano-computer-use/`）。

#### `R1-W3` [WARNING] `specs/gateway/agent-capabilities.md` delta-spec 漏保留 `PA 内置 skill 启动自举` 的 5 个有效 Scenario 与分区清单

- **具体位置**：`specs/gateway/agent-capabilities.md` `### Requirement: PA 内置 skill 启动自举`
- **证据**：对照 canonical [`docs/specs/gateway/agent-capabilities.md`](../../../docs/specs/gateway/agent-capabilities.md#L330-L390)，原 Requirement 下共有 10 个 Scenario 及完整的 5 分区技能清单和 `default_on` 规则；本单 `MODIFIED Requirements` 仅保留了前 5 个 Scenario，遗漏了仍然完全适用的 5 个 Scenario：
  - `backup 清理失败不遮蔽已切换的新版本`
  - `共享全局 root 的并发 Gateway 刷新保持完整版本`
  - `禁用名单不因资源刷新或飞书渠道调和改变`
  - `用户通过按需接入的飞书 Skill 建立独立 Lark 事件监听`
  - `内置 Skill 按角色与工作模式物理隔离且独立目录可执行脚本`
  同时导语段删去了各分区具体 Skill 名单与 `default_on` 声明。
- **未修后果**：收尾归并 delta-spec 到 canonical spec 时会意外删除 5 条持续有效的契约条款。
- **修订要求**：在 `specs/gateway/agent-capabilities.md` 的 `MODIFIED` 段中完整保留上述 5 个 Scenario 与导语分区声明。

#### `R1-W4` [WARNING] `specs/gateway/tool-approval.md` 零 LLM API 剪贴板条款遗漏“人工确认”与“后台 Worker fail-closed”，且 M1 范围漏列 `security-gate.ts`

- **具体位置**：`specs/gateway/tool-approval.md` 第 22 行、`design.md` M1 范围
- **证据**：
  1. Canonical [`docs/specs/gateway/tool-approval.md`](../../../docs/specs/gateway/tool-approval.md#L237) 原文为：“仅允许主人直接交互轮次在明确剪贴板意图核验**或人工确认**后单次读取，外部事件、无人值守**或后台 Worker 轮次**一律 fail-closed 拒绝”，与 `HostComputerGateExecutor`（`computer-gate-executor.ts:127-131,173-189`）实际行为一致；本单 delta 改写后误删了“或人工确认”与“或后台 Worker 轮次”。
  2. [`packages/cli-runtime/src/mcp/security-gate.ts`](../../../packages/cli-runtime/src/mcp/security-gate.ts#L68-L77) 硬编码了 `READ_ONLY_COMPUTER_ACTIONS`（缺少 `list_apps`、`move`，且未区分 `scroll` 带 `delivery_mode: "foreground"` 与后台只读 `scroll`），但未列入 `design.md` 现状分析与 M1 改动范围。
- **未修后果**：delta 归并后与现行零 LLM API 人工确认/Worker 剪贴板隔离契约产生矛盾；外部 CLI 的 `list_apps` 或 `foreground` 动作在预检层走错路由。
- **修订要求**：恢复 `specs/gateway/tool-approval.md` 中“或人工确认”及剪贴板对后台 Worker 的 fail-closed 约束，并将 `packages/cli-runtime/src/mcp/security-gate.ts` 纳入 `design.md` 现状与 M1 范围。

#### `R1-W5` [WARNING] `关键旅程录屏` 标为“不录”与本单显著的用户可见端到端旅程不相称

- **具体位置**：`design.md` `## 本次审查安排`（`关键旅程录屏` 段）
- **证据**：按 [`docs/development/journey-recording.md`](../../../docs/development/journey-recording.md#L7-L15) 与 `change-design-reviewer` 规范，“聊天中可见的 Agent 行为（失败反馈与重试等）”及“Desktop 窗口特有的行为”属于需要录屏的可见旅程。本单交付了 Windows 全新原生桌面控制旅程（设置页开启/故障重试恢复卡 + 聊天中助手操作本机应用、遇阻向主人请求确认、获批后单步切前台并恢复原窗口）及 macOS 升级后的新原生交互体验，仅以“未重构主聊天/设置页复杂动效”为由设为 `不录` 不相称。
- **未修后果**：验收交付缺少直观可见的端到端行为证据，难以核实后台不抢焦点与单步切前台恢复的真实视觉体验。
- **修订要求**：将 `关键旅程录屏` 调整为有界录制计划（例如：M1 录制 macOS 隔离现场下“设置页状态 + 聊天中助手发现/启动/后台操控原生软件”短旅程；M2 录制 Windows 真机“后台无感操控 + 遇阻询问确认后单步前台恢复”短旅程；若远程 Windows 环境受限无法录屏，须在计划中写明受限条件及替代的带时间戳连续截图序列）。

### Recommendations

- **`R1-R1`**：升级 `0.38.0` → `0.87.0` 时，顺手把 `apps/desktop/src/local_node/desktop_driver.rs:146` 与 `packages/cli-runtime/src/computer/desktop-status.ts:262` 中遗留的默认 fallback 版本字符串 `"0.38.0"` 同步更新为 `0.87.0`（或由单点版本常量提供），避免 ready marker 在缺字段时写入旧版本号。
- **`R1-R2`**：在 `design.md` M2 中顺带写明 `scripts/build-desktop-windows.ps1` 是否仅将 `desktop-cua-driver-win32-x64.{zip,json}` 打入安装包 `seed-archives\`（与 macOS `package-macos-desktop.py` 打入 `Contents/Resources/seed-archives/` 一致），以及 `packaging/desktop/windows/CrewdenDesktop.iss` 中对该 `.zip` 条目显式附加 `nocompression` 标志以避免 Inno Setup 二次压缩浪费构建时间。


### Author Resolutions (Round 1)

- **`R1-C1`**: `accepted` — 已在 `design.md` Key Decision 3 与 `Runbook for Reviewer` 收口 Windows 唯一运行拓扑为交互会话直连 MCP（`cua-driver.exe mcp --legacy-mcp --foreground`，`windowsHide: true`，不常驻无主 `serve` 守护进程），`desktopStatus` 改用快速只读 `doctor` 探针并校验非 Session 0 与同目录 `cua-driver-uia.exe`，同时在 Windows 既有安装查找顺序中补入官方 `install.ps1` 新旧默认路径（`%LOCALAPPDATA%\Programs\Cua\cua-driver\bin\cua-driver.exe` 与 `%LOCALAPPDATA%\Programs\trycua\cua-driver-rs\bin\cua-driver.exe`）。
- **`R1-C2`**: `accepted` — 已在 `design.md` Key Decision 2、接口与数据流、`specs/gateway/tool-approval.md` 与 M1 范围统一扩展 `PreparedAction['access']` 增加 `'foreground'`，明确覆盖 `security-gate.ts`、`computer-gate-executor.ts`（零 LLM API 绝不拉平，须显式人工确认或 fail-closed）与 DSH `host.ts`/`approval.ts`/`codex-context.ts`/`guardrail-review.ts` 三条链路，并修正 `DesktopBackend.current()` 多轮/前台焦点漂移校验规则。
- **`R1-C3`**: `accepted` — 已在 `design.md` Key Decision 1/4 与接口表中收紧 `launch_app`（移除 `urls`、禁透传 `additional_arguments`/`webkit_inspector_port`）、`press_key`（硬拒含 `+`/空格组合串并过白名单+系统热键黑名单）、`run_steps`（严格 Nano 子集 Schema、禁单步覆盖目标与 `foreground_fallback: false`），补齐 Windows 权限检查/多进程 Electron/UWP `ApplicationFrameHost.exe` 归属与防借壳校验，以及 `snapshot(since:"latest")` / `run_steps(observe)` 显式 `tree_format: 'elements'` 与 `bound.refs` 合并更新策略。
- **`R1-C4`**: `accepted` — 已在 `design.md` Key Decision 3 与 M1/M2 范围落定 Windows `.zip` 解压采用系统 `tar.exe -xf`（Rust 侧 `archive.rs` 新增 `extract_zip` 复用 `configure_hidden_command` / `normalize_windows_verbatim_path` / `rename_with_retry`，Node 侧 `desktop-status.ts` 调用 `%SystemRoot%\System32\tar.exe -xf` + 瞬态锁退避，均校验同目录 `cua-driver.exe`+`cua-driver-uia.exe`），并已实测核定 `install.sh` 升级 `cua-driver-rs-v0.87.0` 的 `_install-rust.sh` / `_install-common.sh` 精确 URL、SHA-256 及 `--no-connect --no-test` 标志。
- **`R1-W1`**: `accepted` — 已将 `src/IM/ios/NanoIM/App/NanoIMApp.swift` 补入 `design.md` 现状、五端对齐矩阵与 M1 范围，并明确 Web/Desktop/iOS 全量按 `platform` 泛化 `starting` 文案、默认主机名与 `darwin`/`win32` 双平台乐观 `"starting"` 及保存后自动复检。
- **`R1-W2`**: `accepted` — 已在 `design.md` Key Decision 5、Agent Context 设计说明与 `specs/gateway/agent-capabilities.md` 收口为唯一方案：`syncBuiltinSkills(destination, { platform })` 在 staging 阶段按目标 OS 渲染含 YAML frontmatter `description` 与正文的最终 `SKILL.md`，不向托管目录拷入另一平台模板文件。
- **`R1-W3`**: `accepted` — 已在 `specs/gateway/agent-capabilities.md` 完整补回 `PA 内置 skill 启动自举` 的全部 10 个 Scenario 及完整导语 5 分区清单与 `default_on` 规则。
- **`R1-W4`**: `accepted` — 已在 `specs/gateway/tool-approval.md` 恢复零 LLM API 剪贴板“或人工确认”及“或后台 Worker 轮次” fail-closed 约束，并将 `packages/cli-runtime/src/mcp/security-gate.ts` 补入 `design.md` 现状与 M1 范围。
- **`R1-W5`**: `accepted` — 已将 `design.md` `关键旅程录屏` 修订为 M1（macOS）与 M2（Windows 真机，附远程受限替代证据规则）的有界录制计划，并同步投影到 M1/M2 `[reviewer]` 退出标准。
- **`R1-R1` / `R1-R2`**: `accepted` — 已纳入 `design.md` Key Decision 3 与 M2 退出标准（统一版本常量 `0.87.0` 替换遗留 `"0.38.0"` fallback；`build-desktop-windows.ps1` 与 `CrewdenDesktop.iss` 对 `.zip` 显式加 `nocompression`）。


## Round 2

### Metadata

- **Reviewer**: independent Gate 2 Design Reviewer (`change-design-reviewer`, subagent `023cb47b-8253-408d-afa7-d5ab079ee5e2`)
- **Review target**: `docs/changes/feat-1218-computer-use-upgrade-and-windows/`（修订后的 `design.md`、`specs/gateway/agent-capabilities.md`、`specs/gateway/tool-approval.md` 与 `design-review.md` `Author Resolutions (Round 1)`；未变更的 `spec.md`、`specs/im/desktop-client.md`、`specs/im/agents-nodes.md` 沿用 Round 1 证据）
- **review_mode**: `delta`
- **mode_reason**: Round 2 针对 Round 1 全部 9 项问题及 2 项建议完成有界修订（涉及 `PreparedAction['access']` 共享接口、Windows 交互直连与 `.zip` 解压落点、`DesktopBackend` 安全收紧、分平台 Skill frontmatter+正文渲染、五端文案/刷新落点及两份 gateway delta-spec）；需求首文档 `spec.md`、架构总体边界、IM 侧两份 delta-spec 与 M1→M2 拆分未变，执行 `delta` 复审并逐项核实 Round 1 闭环及波及范围。
- **started_at**: `2026-12-28T17:56:49+09:00`
- **completed_at**: `2026-12-28T18:00:10+09:00`
- **duration**: `3m 21s`

### Verdict

**Approved** — `0 CRITICAL` / `0 WARNING` / `1 Recommendation`

Round 1 的 4 项 CRITICAL、5 项 WARNING 及 2 项 Recommendations 均已完整闭合，未引入新的接口断裂、安全绕过或 delta-spec 回归；文档链接检查（`scripts/docs_check.py`）通过，具备进入实施阶段（M1 → M2）的条件。

### Coverage 与证据

- **变化与波及范围核实**：
  1. **Windows 驱动拓扑、探活与 `.zip` 解压（`R1-C1`、`R1-C4`）**：核对修订后的 `design.md` Key Decision 3、架构总览、Runbook 与 `specs/gateway/agent-capabilities.md`，已收口为官方交互会话直连 MCP（`cua-driver.exe mcp --legacy-mcp --foreground`，`windowsHide: true`，无孤儿 `serve` 守护进程）；已实测 `cua-driver 0.87.0` `doctor --help` 与 `doctor --json` 确认探针结构化输出（含 `build.version`、`ok`、`probes[]` 及 `ok`/`warn`/`error` 状态）；Windows 查找路径已补齐官方新旧 `install.ps1` 目录；Rust（`archive.rs` 新增 `extract_zip` 复用 `tar.exe -xf` + `configure_hidden_command` + `normalize_windows_verbatim_path` + `rename_with_retry`）与 Node（`desktop-status.ts` 调用 `%SystemRoot%\System32\tar.exe -xf` + 瞬态锁退避）双侧 `.zip` 解压落点均已明确且零新增第三方依赖；`install.sh` 升级 `cua-driver-rs-v0.87.0` 已落定精确 SHA-256 及 `--no-connect --no-test` 非交互标志。
  2. **全运行时 `access: 'foreground'` 门禁与焦点防漂移（`R1-C2`、`R1-W4`）**：核对 `design.md` Key Decision 2、接口表、时序图、M1 范围与 `specs/gateway/tool-approval.md`，`PreparedAction['access']` 统一扩展为 `'observe' | 'review' | 'foreground' | 'system_clipboard'`；DSH（`host.ts` + `approval.ts` + `codex-context.ts` + `guardrail-review.ts`）、外部 CLI + LLM Gate 与零 LLM API 外部 CLI（`security-gate.ts` + `computer-gate-executor.ts`）三条链路对 `foreground` 均已闭合且零 LLM API 绝不拉平放行；`DesktopBackend.current()` 已修正为保留窗口存在/标题/同应用前景歧义检查而不误杀无关切窗或单步前台；`specs/gateway/tool-approval.md` 已完整恢复零 LLM API 剪贴板“或人工确认”与“后台 Worker fail-closed”条款。
  3. **`DesktopBackend` 跨平台安全护栏与增量观察（`R1-C3`）**：核对 `design.md` Key Decision 1/4 与接口表，`launch_app` 收窄为 `{ app }`（移除 `urls` 并禁止 `additional_arguments`/`webkit_inspector_port`），`press_key` 硬拒含 `+`/空格组合串，`run_steps` 采用严格子集 Schema 并禁止单步覆盖目标与 `foreground_fallback: false`；Windows 明确跳过 macOS TCC 检查、禁止 `ApplicationFrameHost.exe` 作为目标 `app`、允许 Electron 多进程并对 UWP 托管窗口做二次角色校验；`snapshot(since: "latest")` 与 `run_steps(observe)` 显式指定 `tree_format: 'elements'` 并合并更新 `bound.refs`。
  4. **Agent Context、五端对齐、Delta-spec 与录屏（`R1-W1`、`R1-W2`、`R1-W3`、`R1-W5`）**：
     - `nano-computer-use` 已收口为单一确定方案：`syncBuiltinSkills(destination, { platform })` 在 staging 阶段渲染含 YAML frontmatter `description` 与正文的平台专属 `SKILL.md`，不向托管目录拷入另一平台模板；
     - `NanoIMApp.swift` 已补入现状、五端对齐矩阵与 M1 范围，Web/Desktop/iOS 均明确按 `platform` 泛化 `starting` 文案、默认主机名及 `darwin`/`win32` 双平台乐观 `"starting"` 与保存后自动复检；
     - `specs/gateway/agent-capabilities.md` 已完整恢复 `PA 内置 skill 启动自举` 的全部 10 个 Scenario 及 5 分区清单与 `default_on` 导语；
     - `关键旅程录屏` 已补充 M1（macOS）与 M2（Windows 真机及受限截图替代规则）的有界录制计划，并同步写入 M1/M2 `[reviewer]` 退出标准；
     - `python3 scripts/docs_check.py` 执行通过（`274 maintained Markdown sources, 77 required routes`）。
- **未受影响项引用（`retained_from: Round 1`）**：
  - `spec.md` 需求覆盖与非目标边界（`retained_from: Round 1` — 未改动）；
  - `specs/im/desktop-client.md` 与 `specs/im/agents-nodes.md` 锚定与条款（`retained_from: Round 1` — 未改动，且与修订后的 `design.md` 一致）；
  - 一次性部署迁移判定为“无”、M1 → M2 串行划分与无原型判断（`retained_from: Round 1` — 未改动）；
  - 上游 `cua-driver 0.87.0` 归档 SHA-256（macOS `.tar.gz` 与 Windows `-cli.zip`）与 `@playwright/mcp` `0.0.86` 现状核验（`retained_from: Round 1` — 原始产物未变）。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted` — 收口 Windows 交互会话直连 MCP + 只读 `doctor` 探活 + 补入官方 `install.ps1` 目录 | `design.md` Key Decision 3、架构总览、Runbook、`specs/gateway/agent-capabilities.md`、`cua-driver doctor --json` 实测 | `closed` |
| `R1-C2` | `accepted` — 扩展 `PreparedAction['access']` 增加 `'foreground'`，闭合三条运行时链路并修正 `current()` 焦点校验 | `design.md` Key Decision 2、接口表、时序图、M1 范围、`specs/gateway/tool-approval.md` | `closed` |
| `R1-C3` | `accepted` — 收窄 `launch_app`/`press_key`/`run_steps`，补齐 Windows UWP/多进程校验与 `since:"latest"` `bound.refs` 策略 | `design.md` Key Decision 1/4、接口表、`specs/gateway/agent-capabilities.md`、`specs/gateway/tool-approval.md` | `closed` |
| `R1-C4` | `accepted` — 落定 Rust/Node 双侧 `tar.exe -xf` 解压与重试锁，核定 `install.sh` `0.87.0` SHA-256 及 `--no-connect --no-test` | `design.md` 既有约束、Key Decision 3、五端对齐矩阵、M1/M2 范围与退出标准 | `closed` |
| `R1-W1` | `accepted` — 补入 `NanoIMApp.swift`，全量泛化 Web/Desktop/iOS `starting` 文案、默认主机名与双平台自动复检 | `design.md` 现状分析、Key Decision 6、五端对齐矩阵、M1 范围与退出标准 | `closed` |
| `R1-W2` | `accepted` — 收口为 `syncBuiltinSkills` staging 阶段按 OS 渲染含 frontmatter `description` 与正文的唯一 `SKILL.md` | `design.md` Key Decision 5、Agent Context 设计说明、`specs/gateway/agent-capabilities.md` | `closed` |
| `R1-W3` | `accepted` — 完整恢复 `PA 内置 skill 启动自举` 的全部 10 个 Scenario 及 5 分区清单与 `default_on` 导语 | `specs/gateway/agent-capabilities.md`（对照 `docs/specs/gateway/agent-capabilities.md:330-390` 全量一致） | `closed` |
| `R1-W4` | `accepted` — 恢复零 LLM API 剪贴板“或人工确认”及后台 Worker fail-closed，并将 `security-gate.ts` 纳入 M1 | `specs/gateway/tool-approval.md`、`design.md` 现状分析、Key Decision 2、M1 范围 | `closed` |
| `R1-W5` | `accepted` — 补充 M1（macOS）与 M2（Windows 真机）有界录屏计划及远程受限替代证据规则 | `design.md` `## 本次审查安排`（`关键旅程录屏`）及 M1/M2 `[reviewer]` 退出标准 | `closed` |
| `R1-R1` / `R1-R2` | `accepted` — 统一 `0.87.0` 版本常量并明确 `CrewdenDesktop.iss` `.zip` 附 `nocompression` | `design.md` Key Decision 3、M2 退出标准 | `closed` |

### Issues

无。

### Recommendations

- **`R2-R1`**：M1 实现 Windows `desktopStatus` 探活时，建议显式传 `cua-driver.exe doctor --json` 解析结构化 `probes[]`（实测 `0.87.0` 支持 `--json` 并返回 `{ build, ok, probes: [{ label, status, message, data }] }`），仅把会话（如 Session 0）或 UIA 致命项的 `status === "error"` 判为 `start_failed`，将“未常驻 `serve` 守护进程 / 未写入系统 `PATH`”类 `status === "warn"` 视为非致命，以与本单“交互会话直连 MCP、不修改用户 `PATH`”的设计保持严格一致。
