# feat-1206: Desktop 本机节点新建 Agent 支持原生系统目录选择窗口 — Design Review

## Round 1

### Metadata

- **Reviewer**: independent `change-design-reviewer` (subagent)
- **Target**:
  - `docs/changes/feat-1206-desktop-workspace-folder-picker/spec.md`
  - `docs/changes/feat-1206-desktop-workspace-folder-picker/design.md`
  - `docs/changes/feat-1206-desktop-workspace-folder-picker/milestones/M1/.gitkeep`
- **Worktree / Base HEAD**: `/Users/czj/Repos/nano-multiagent/.worktrees/feat-1206-desktop-workspace-folder-picker` @ `f663052a2` (`unit/feat-1206-desktop-workspace-folder-picker`)
- **`review_mode`**: `full`
- **`mode_reason`**: Gate 2 首轮完整审查，覆盖现状接地、设计决定、用户约束、契约与热更兼容性、delta-spec、前端体验与原型边界、审查安排/录屏、架构职责及 milestone 退出标准。
- **`started_at`**: `2026-12-28T02:23:07+09:00`
- **`completed_at`**: `2026-12-28T02:28:30+09:00`
- **`duration`**: `5m 23s`

### Verdict

**Issues Found** (`0 CRITICAL / 7 WARNING`, `3 Recommendations`)

整体架构方向成立：通过 `desktop-shell-protocol.json` 可选能力协商 + loopback HTTP 路由 + `DesktopUiBridge` 解耦原生弹窗，并直接复用 `useDesktopLocalNodeId()`、`objc2-app-kit` / `windows` 既有依赖以及节点侧既有 `confirm_existing_workspace` 机制，零侵入 IM/Node/iOS 核心链路，符合 `AGENTS.md` 架构红线。但在契约同步文件范围、macOS `Cargo.toml` feature、iOS `JOURNEYS` 门禁测试路径、宿主鉴权/错误响应/单飞锁生命周期、前端状态重置、delta-spec 同步与关键旅程录屏上存在 7 项会导致实施编译失败、CI 门禁报错或边界状态缺陷的 WARNING，修订闭环后即可进入实施。

### Coverage 与证据

1. **现状接地与真实入口核实**
   - **Desktop 协议与代码生成**：核实 `packages/product-contracts/src/desktop-shell-protocol.json` 当前版本为 `desktop-darwin-arm64: 8`、`desktop-win32-x64: 9`，已登记 `imageViewer`；核实 `scripts/contract-inventory/desktop-shell-protocol.ts:397-405` 与 `L501-505`——改动 `desktopBoot`（新增 `desktopShellCapabilities.directoryPicker`）必然要求双端递增 `shell_protocol`，并强制校验 `packages/product-contracts/src/node-update.ts:163-166` 的 `DESKTOP_SHELL_PROTOCOL` 与之同步（见 `R1-W1`）。实测 `scripts/render-desktop-local.ts` 的 `validator()` 可为 `z.discriminatedUnion('cancelled', ...)` 正确生成 Rust 校验函数。
   - **原生依赖与主窗口桥接**：
     - Windows：核实 `apps/desktop/Cargo.toml:55` 已开启 `Win32_UI_Shell`、`Win32_System_Com`、`Win32_UI_WindowsAndMessaging`，且本地已解析 `windows-0.62.2` 包含 `FileOpenDialog`、`IFileOpenDialog`、`FOS_PICKFOLDERS`、`SHCreateItemFromParsingName`、`SIGDN_FILESYSPATH`、`CoCreateInstance`、`CoInitializeEx`、`CoTaskMemFree`、`ERROR_CANCELLED`，`apps/desktop/src/local_node/platform.rs:76-99` 提供 `normalize_windows_verbatim_path` / `strip_windows_verbatim_prefix`、`shell.rs:47-84` 验证了独立 STA 线程 COM 模式，断言成立。
     - macOS：核实 `apps/desktop/Cargo.toml:49` 与本地已解析 `objc2-app-kit-0.3.2/src/generated/NSSavePanel.rs:411-419`——`beginSheetModalForWindow_completionHandler` 额外受 `#[cfg(all(feature = "NSApplication", feature = "block2"))]` 门控，设计遗漏 `"block2"` feature（见 `R1-W2`）。
     - 桥接类与鉴权：核实 `apps/desktop/src/notifications/ui.rs`（`DesktopUiBridge` / `NoopUiBridge`）与 `apps/desktop/src/tray.rs:94,559`（实际实现类为 `TauriUiCoordinator`，非 `design.md` 笔误的 `TauriUiBridge`）；核实 `apps/desktop/src/host_server/identity.rs:146`（`authenticate_local_session_caller`）、`apps/desktop/src/system_actions.rs:34`（私有 `Session`）、`apps/desktop/src/host_server.rs:572-593`（`checked_json_response`）与 `packages/product-contracts/src/im-http-error.ts:36`（`desktopHttpError` 要求 `detail` 必填）（见 `R1-W4`）。
   - **前端真实组装入口**：核实 `src/IM/frontend/src/desktop/use-desktop-local-agents.ts:42-63`（`useDesktopLocalNodeId()` 仅在 Desktop 且登录态启用查询，Web 不发请求，仅 `managed_online` / `managed_stopped` 返回 `node_id`）、`src/IM/frontend/src/desktop/desktop-context.ts:224-228`（`getDesktopCapability`）、`src/IM/frontend/src/desktop/desktop-api.ts:257-274`（`systemActionEpoch` / `systemAction`）、`src/IM/frontend/src/features/settings/agents/agent-create-page.tsx:259-277, 680-706, 870-957`（`workspace-create-card`、`onSubmit` 票据复用、`useEffect([selectedNodeId])`）及样式文件 `src/IM/frontend/src/styles/global.css:655-708`、`src/IM/frontend/src/features/settings/agents/agent-create.css:44-53`（见 `R1-W5`、`R1-R2`）。
2. **需求覆盖与用户约束**
   - 对照 `spec.md` 两轮澄清结论（默认态一键直弹系统目录选择器、选完可重选/恢复默认并保留可编辑兜底；原生选中已有目录原地温和提示并一次提交完成，手动改写路径后恢复既有二次确认）与三条 Requirement 下的 12 个 Scenario：主流程、取消保态、重选/恢复默认、防重复弹窗、温和提示一次提交、手改触发二次确认、失效报错保草稿、远端/Web/iOS/旧壳降级均有设计映射；其中“点击使用默认路径”与“原生选定 → 手动改写 → 切节点”两处状态转换需补齐收口（见 `R1-W5`）。
3. **架构、职责与复用判断**
   - **职责边界**：Desktop 宿主只承担只读 OS 目录选择并返回规范化绝对路径字符串，不写盘、不授予额外文件读权限；路径存在性/写权限/归属校验与 `confirm_existing_workspace` 继续由既有的 `apps/node` `agent.create` 承担，IM Server 与 `apps/node` 零协议改动；`DesktopUiBridge` 隔离 OS 窗口 API 与 Axum 处理器，可由 `NoopUiBridge` 完成确定性单测。
   - **依赖方向与复用**：严格符合 `AGENTS.md` 红线（WebView 仅经 `/desktop/v1/*` loopback 通信，无新第三方 crate 引入，充分复用 `useDesktopLocalNodeId()`、`desktopShellCapabilities`、`systemAction`、`objc2-app-kit`、`windows` 与 `confirm_existing_workspace`）。无不必要的新抽象或过设计。
4. **前端体验设计与原型边界（`frontend-experience-review` 设计模式）**
   - **原型边界核对**：改动收口在已有 `workspace-create-card` 内，复用了现有 `.im-agent-card` / `.im-input` / `.create-workspace-choice` 体系，核心交互载体是 macOS `NSOpenPanel` / Windows `IFileOpenDialog` 原生面板，静态 HTML 原型无法表达真实 OS 面板交互，跳过 `prototype.html` 符合《原型的判断范围》。
   - **界面自明性与文案层级**：默认态「选择文件夹…」直接表达动作、自定义态保留可编辑路径输入框 + 「重新选择…」 + 「使用默认路径」 + 温和提示，操作层级清晰；建议在原生选中态收起泛化手输提示 `pathHelp` 以避免文案重复（见 `R1-R2`）。
5. **Agent Context / 随包内置 Skill 核查**
   - 经检索 `packages/personal-assistant/assets/`（核查 `nano-agent-creation/SKILL.md`、`nano-agent-management/SKILL.md`、`nanoassistant-docs/references/web-im-and-agents.md` / `getting-started.md` / `troubleshooting.md`），确认本次不改动任何 Agent 工具 schema、模型可见状态、PA 对话代建逻辑或内置 Skill 文案，不纳入 `agent-context-review` 准确合理。
6. **审查安排、五端门禁、验收前置与录屏**
   - 审查编组已纳入 `change-code-review` + `frontend-experience-review`（编组 1）与真实候选 macOS `crewden-desktop` 二进制的 `product-journey-review`（编组 2），并按《桌面原生验收表》覆盖「文件选择」双端记录（Windows 无交互机显式记缺口），无必验外部凭据阻塞，Runbook 提供了隔离 IM/Node 与隔离 `crewden-desktop` 的启停与健康检查。
   - 但 `design.md` 的五端对齐矩阵填错了 `creation/iOS` 的 `JOURNEYS` 测试文件名（见 `R1-W3`），且对具有明显可见 Desktop 原生交互旅程的改动写明“关键旅程录屏：不录”（见 `R1-W7`）。
7. **Delta-spec 与 Milestone 骨架**
   - 核实 `milestones/M1/.gitkeep` 存在且无预填 tasks/progress，单 M1 拆分合理，无一次性部署迁移需求。
   - 核实 `docs/specs/im/agents-nodes.md`、`docs/specs/im/desktop-client.md` 与 `docs/specs/im/spec.md`（当前 `Desktop Client` 计数为 `30`），以及 `scripts/docs_check.py:697-704` 的计数强校验，发现 delta-spec 与 M1 文件范围遗漏 `docs/specs/im/spec.md` 且未显式收窄 `agents-nodes.md` 两条既有 Scenario 的前置条件（见 `R1-W6`）。

### 历史问题闭环

N/A（Round 1 首轮审查）。

### Issues

#### `R1-W1` [WARNING] Desktop `shell_protocol` 递增遗漏 `packages/product-contracts/src/node-update.ts`（`DESKTOP_SHELL_PROTOCOL`）及 `--ack-shell-protocol` 同步步骤

- **位置**：`design.md`「现状分析 → 涉及范围」「关键决策 #1」「接口与数据流 §1」「Milestones M1」
- **证据**：
  - `scripts/contract-inventory/desktop-shell-protocol.ts:501-505`（`compareDesktopShellProtocolTransition`）在 `desktopBoot` 变更（新增 `desktopShellCapabilities.directoryPicker`）时要求递增双端 `shell_protocol`。
  - `scripts/contract-inventory/desktop-shell-protocol.ts:397-405`（`compareDesktopShellProtocol`）强制校验 `packages/product-contracts/src/node-update.ts:163-166` 中的常量 `DESKTOP_SHELL_PROTOCOL`（当前硬编码 `'desktop-darwin-arm64': 8, 'desktop-win32-x64': 9`）与 `desktop-shell-protocol.json` 严格一致；`apps/node/src/update-worker.ts:462,604` 亦消费该常量。
  - `scripts/generate-desktop-http.ts:316-339` 仅在携带 `--ack-shell-protocol` 参数时重算并写回 `contract_fingerprint`。
  - `design.md` 涉及范围与 M1 文件范围均未列入 `packages/product-contracts/src/node-update.ts`，亦未注明使用 `pnpm exec tsx scripts/generate-desktop-http.ts --ack-shell-protocol`。
- **未修后果**：实施者按 M1 范围变更后运行代码生成或 `apps/desktop/tests/http-contracts.test.ts` 将直接报错失败。
- **建议修订**：将 `packages/product-contracts/src/node-update.ts`（`DESKTOP_SHELL_PROTOCOL` 同步递增为 `9 / 10`）纳入设计涉及范围与 M1 范围，并明确执行 `pnpm exec tsx scripts/generate-desktop-http.ts --ack-shell-protocol`。

#### `R1-W2` [WARNING] `apps/desktop/Cargo.toml` 遗漏 `objc2-app-kit` 的 `"block2"` feature，所选 `NSOpenPanel` Sheet API 无法编译

- **位置**：`design.md`「现状分析 → 可复用能力」「关键决策 #2」「风险与回退 → 风险 1」
- **证据**：
  - `design.md` 仅要求为 `objc2-app-kit` 增量开启 `NSOpenPanel` / `NSSavePanel` / `NSPanel` features，同时选定 `beginSheetModalForWindow:completionHandler:`。
  - 核查当前工作树已解析依赖 `objc2-app-kit-0.3.2/src/generated/NSSavePanel.rs:411-419`：`beginSheetModalForWindow_completionHandler` 受 `#[cfg(all(feature = "NSApplication", feature = "block2"))]` 门控。
  - 核查 `apps/desktop/Cargo.toml:49`：`objc2-app-kit` 当前 `features` 列表未启用 `"block2"`（L51 的 `objc2-web-kit` 显式启用了 `"block2"`）。
- **未修后果**：按设计修改 `Cargo.toml` 在 macOS 下调用 `beginSheetModalForWindow_completionHandler` 将直接编译失败。
- **建议修订**：在 `design.md` 明确为 `objc2-app-kit` 同步开启 `"block2"` feature（连同 `"NSOpenPanel"`, `"NSSavePanel"`, `"NSPanel"`）。

#### `R1-W3` [WARNING] 五端对齐矩阵中 `creation/iOS` 的 `JOURNEYS` 复核测试路径错误，会导致 CI `check_platform_parity.py` 失败

- **位置**：`design.md`「五端对齐矩阵 → iOS 行」
- **证据**：
  - `design.md` 写明收尾 `review.md` 的 iOS 创建页 `retained` 复核行对应 `LocalFirstLaunchUITests.swift` / `AgentContractsTests.swift`。
  - 核查 `scripts/ci_change_scope.py:253-282`：`agent-create-page.tsx` 命中的 `JOURNEYS["creation"]` 所绑定的 `ios_test` 为 `src/IM/ios/Tests/AssistantCreationRecoveryTests.swift`（并非 `LocalFirstLaunchUITests.swift` 或 `AgentContractsTests.swift`）。
  - 核查 `scripts/check_platform_parity.py:107-125`：`_journey_errors` 严格校验 `review.md` 中存在精确元组 `("creation/iOS", "src/IM/ios/Tests/AssistantCreationRecoveryTests.swift")`。
- **未修后果**：收尾按 `design.md` 填写测试路径时，CI `check_platform_parity.py` 将以 `[JOURNEY_MISSING] creation/iOS` 阻断合入。
- **建议修订**：将 `design.md` 五端对齐矩阵 iOS 行及 M1 退出标准中的对应测试路径修正为 `src/IM/ios/Tests/AssistantCreationRecoveryTests.swift`（并注明复核 `creation/iOS` 行）。

#### `R1-W4` [WARNING] 宿主目录选择接口的鉴权通路、错误信封格式、单飞锁生命周期与前端错误分流存在契约不一致

- **位置**：`design.md`「现状分析 → 可复用能力」「架构总览」「关键决策 #5」「接口与数据流 §1、§3」
- **证据**：
  1. **鉴权入口混用与私有类型引用**：`design.md` 在架构图与 §1 写 `cap cookie + Bearer + context_epoch`、`401/403：缺少有效 capability cookie 或 Bearer 鉴权失败`，但在可复用能力中同时引用了 `authenticate_local_session_caller`（`apps/desktop/src/host_server/identity.rs:146`，纯本地存储会话鉴权、在已有 session 时不请求远端 IM 也不强求 Bearer，被 `workspace_files.rs` 与 `image_viewer.rs` 采用）和 `Session::snapshot`（`apps/desktop/src/system_actions.rs:34`，为 `system_actions.rs` 私有结构体，其 `authenticate` 会向远端 `/im/v1/auth/me` 发 HTTP 请求）。另「可复用能力」中 `TauriUiBridge` 实为 `apps/desktop/src/tray.rs:94` 中的 `TauriUiCoordinator`。
  2. **错误体缺少必填 `detail` 字段会被中间件改写为 `500`**：关键决策 #5 给出 `409 { code: "directory_picker_busy" }`，但 `apps/desktop/src/host_server.rs:572-593` 的 `checked_json_response` 会用 `desktopHttpError`（`packages/product-contracts/src/im-http-error.ts:36`，`detail: z.string()` 必填、`code` 可选）校验所有 `jsonRoute` 失败响应。缺少 `detail` 字段会被改写成 `500 Invalid Desktop operation response`（可参考 `apps/desktop/src/host_server/sidebar.rs:77` 的 `json_error_with_code` 返回 `{ "code": ..., "detail": ... }`）。
  3. **单飞锁生命周期与前端错误分流未闭环**：
     - 若单飞互斥锁由 Axum handler Future 持有，WebView 在原生弹窗打开期间发生刷新/导航取消 HTTP 请求、Future 被 drop 时锁会提前释放而 OS 弹窗仍在屏幕上，造成并发双弹窗；锁应绑定到原生弹窗生命周期（在弹窗回调/STA 线程结束时释放），同时 `DesktopUiBridge::pick_directory` 应以异步 channel / `oneshot::Receiver` 回传结果避免阻塞 Tokio worker 线程。
     - 前端对 `409 directory_picker_busy`、`409 desktop_session_changed`、`401`/`403` 与 `404`/`405`/`503` 的处置未完整区分：`404`/`405` 置 `pickerUnsupported = true` 并降级手输；`503`/网络错误降级手输并展示轻量提示；`409 directory_picker_busy` 保持当前态忽略重复触发（不降级不报错）；`409 desktop_session_changed` 与 `401`/`403` 严禁降级为手输提示或绕过会话隔离。
- **未修后果**：实现阶段易出现错误响应被 `checked_json_response` 吞成 `500`、远端慢网/离线时鉴权行为分歧、页面刷新取消请求后出现双弹窗，以及会话冲突/鉴权失败被误降级为手输提示。
- **建议修订**：
  - 明确统一采用 `authenticate_local_session_caller`（零远端 IM 往返，兼容 Solo 与远端在线/缓存态）+ `body.context_epoch == epoch` 校验 + 弹窗关闭后按 `host_config` → `sessions` 全局锁序二次核验 `context_epoch`/`storage_key`/`user_id`；同步修正 `TauriUiCoordinator` 名称与 401/403 契约说明；
  - 明确所有错误响应均返回满足 `desktopHttpError` 的 `{ code, detail }` 结构；
  - 明确单飞锁由弹窗完成回调/STA 线程持有释放，`DesktopUiBridge::pick_directory` 非阻塞返回 `oneshot::Receiver`；
  - 在 §4 补全前端按状态码/错误码的完整分流表。

#### `R1-W5` [WARNING] 前端状态机在“点击使用默认路径”与“原生选定 → 手动改写 → 切节点”分支存在状态残留或泄漏风险

- **位置**：`design.md`「接口与数据流 §4」
- **证据**：
  - 核查 `src/IM/frontend/src/features/settings/agents/agent-create-page.tsx:898-909`：现有「使用默认路径」按钮仅调用 `setWorkspaceMode("default")` 而不清 `draft.workspace_root`；现有 `useEffect([selectedNodeId])`（L259-277）不重置 `workspaceMode` 或 `draft.workspace_root`。
  - `design.md` §4 仅写“若此前存在 `nativePickedWorkspacePath`，切换 `selectedNodeId` 时重置 `workspaceMode = 'default'` 和 `draft.workspace_root = null`”，但遗漏两点：
    1. 点击「使用默认路径」时未明确清空 `nativePickedWorkspacePath` 与 `pickerFallbackNotice`（可能残留旧确认路径）；
    2. 用户在本机节点先原生选定路径，随后在输入框手动编辑路径，再切换到另一台远端节点时：如果编辑时保留 `nativePickedWorkspacePath`，则用户改回原文本会隐式重获免确认语义（与 `spec.md` 边界语义不清）；如果编辑时清空 `nativePickedWorkspacePath`，则 `selectedNodeId` 切换时“此前存在 `nativePickedWorkspacePath`”条件为 `false`，本机路径仍会残留带入远端节点。
- **未修后果**：可能把本机文件系统路径误带入远端节点，或从默认态切回自定义态后残留旧的原生确认标记。
- **建议修订**：在 §4 明确：
  1. 点击「使用默认路径」与手动编辑 `#workspace-create-root` 均立即清空 `nativePickedWorkspacePath` 与 `pickerFallbackNotice`；
  2. 当 `selectedNodeId` 从一个非空节点切换到另一个节点（至少包含从本机节点切离，或更安全地对任意非空节点间切换）时，统一重置 `workspaceMode = "default"`、`draft.workspace_root = null`、`nativePickedWorkspacePath = null`、`pickerFallbackNotice = null` 及 `existingConfirmationRequired` / `existingConfirmed`（同时注意初始挂载 `"" -> defaultNodeId` 不误清空状态）。

#### `R1-W6` [WARNING] Delta-spec 遗漏 `docs/specs/im/spec.md` Requirement 计数更新，且未显式收窄 `agents-nodes.md` 两条既有 Scenario 的适用前置条件

- **位置**：`design.md`「契约层增量 (delta-spec)」「Milestones M1」
- **证据**：
  - `design.md` 为 `docs/specs/im/desktop-client.md` 新增 1 条 `### Requirement:`（30 → 31），但 delta-spec 与 M1 文件范围均未包含 `docs/specs/im/spec.md`（当前 `Canonical Areas` 表登记 `Desktop Client` 为 `30`）。核查 `scripts/docs_check.py:697-704`，计数不一致将触发 `SPEC_REQUIREMENT_COUNT` 门禁失败。
  - 核查 `docs/specs/im/agents-nodes.md:318-325`（`Scenario: 创建页显示真实默认路径并原地编辑`）与 `L336-340`（`Scenario: 自定义路径由节点校验并在已有目录前确认`）：当前条文无条件规定“点击「自定义路径」原地显示输入框”及“P 是已有目录时第一次提交不创建并明确提醒”。新增 Desktop 本机节点原生目录选择与一次提交规则后，上述既有 Scenario 的适用条件已收窄为“非本机原生目录选择场景（Web / iOS / Desktop 远端节点 / 旧壳降级）”及“手动输入或手动改写路径场景”。
- **未修后果**：交付前 `scripts/docs_check.py` 报错失败，且归并后的 `agents-nodes.md` 在同一 Requirement 内出现新旧 Scenario 字面冲突。
- **建议修订**：将 `docs/specs/im/spec.md`（更新 `Desktop Client` 计数 `30 -> 31`、Covers 摘要及 `> 对齐:`）加入 delta-spec 与 M1 文件范围，并在 `agents-nodes.md` delta 中显式声明收窄上述两条既有 Scenario 的适用前提并增补 Desktop 本机节点 Scenario。

#### `R1-W7` [WARNING] 关键旅程录屏计划写为“不录”，与本次可见 Desktop 原生交互旅程不相称

- **位置**：`design.md`「本次审查安排 → 关键旅程录屏」
- **证据**：
  - `change-design-reviewer` 规范明确规定：“按《关键旅程录屏》核对录屏计划与可见影响是否相称：有可见旅程却写不录、或无可见面却安排录屏，均作为 WARNING。”
  - 本次改动交付的核心就是面向用户的可见 Desktop 原生交互旅程（默认态一键「选择文件夹…」→ 主窗附着 macOS `NSOpenPanel` Sheet 弹出/取消/选定 → 回填路径与温和提示 → 一次提交创建成功，以及手改路径触发二次确认），`design.md` 编组 2 自身亦将其定性为 `product-journey-review` 端到端旅程验收。
  - `docs/development/journey-recording.md` 仅对“可见旅程不变”的后端/CI/重构/契约改动免录，并明确指出“Desktop（Tauri）窗口特有的行为（窗口切换、系统菜单、原生焦点）不能用浏览器录屏代替；需要时用 macOS 录屏单独录该窗口，并在说明中写明”。
- **未修后果**：交付物缺少对原生 Sheet 弹出附着、取消保态、选定回填与一次提交连续动态体验的可复核视频证据。
- **建议修订**：将「关键旅程录屏」调整为在真实 macOS 隔离 Desktop 验收现场同步录制 1 段约 20–30 秒的 macOS 窗口短录屏（覆盖默认态直弹 `NSOpenPanel` Sheet → 取消保态 → 再选定已有目录展示温和提示 → 一次提交创建成功），保存至 `~/.cache/nano-evidence/journeys/feat-1206-desktop-workspace-folder-picker/`（若受测环境无法授录屏权限，写明回退连续截图序列的明确条件）。

### Recommendations

- **`R1-R1`（路由命名与既有命名空间对齐）**：`packages/product-contracts/src/desktop-http.ts:253-254, 283-286` 中，复数 `/desktop/v1/workspaces/*` 专指多团队空间管理（`workspaces.rs`），而单数 `/desktop/v1/workspace/*` 专指 Agent 本机文件系统工作区操作（`workspace_files.rs`）。建议将新路由路径调整为 `POST /desktop/v1/workspace/pick-directory`（单数），与 `workspaceOpen` / `workspaceFileMeta` 保持命名空间一致。
- **`R1-R2`（`initial_path` 细节、CSS 落点与原生选中态文案精简）**：
  - 默认态下若用户尚未输入 Agent ID（`resolvedDefaultWorkspacePath` 为 `null`），可将 `capabilities.default_workspace_template` 去除 `/{agent_id}` 后的父目录作为 `initial_path` 传入（优先打开常用工作区根目录而非直接落 Home）；自定义态点击「重新选择…」时优先传入当前输入框的 `draft.workspace_root`，提升重选连贯性。
  - `.create-workspace-choice` 实际定义在 `src/IM/frontend/src/features/settings/agents/agent-create.css:44-53`（`.im-workspace-*` 在 `src/IM/frontend/src/styles/global.css:655-708`），实施时按现有归属就近补充样式。
  - 原生选中态（`isNativePickedPath === true`）下已展示原地温和说明，可隐藏偏手输导向的泛化 `pathHelp`（“填写文件夹在所选节点上的完整路径…”），遵循 *Let the UI speak for itself* 减少卡片内重复解释文字。
- **`R1-R3`（自动识别原生目录选择器门禁正则）**：`scripts/check_desktop_acceptance.py:51` 当前 `ACTION_PATTERNS["文件选择"]` 仅匹配浏览器 `<input type="file">` / `showOpenFilePicker` / `pick_file` / `webkitdirectory`，无法自动匹配 `NSOpenPanel` / `IFileOpenDialog` / `FOS_PICKFOLDERS` / `pick_directory`。可顺手补充正则词项，使未来触及原生目录选择器的改动自动受桌面验收门禁保护，而不必仅依赖人工声明 `桌面操作范围：文件选择`。


### Author Resolutions (Round 1)

- **`R1-W1`**: `accepted` — 已将 `packages/product-contracts/src/node-update.ts`（`DESKTOP_SHELL_PROTOCOL` 同步递增为 `9 / 10`）纳入 `design.md`「涉及范围」「已有约束」「关键决策 #1」「接口与数据流 §1」及 M1 范围，并明确使用 `pnpm exec tsx scripts/generate-desktop-http.ts --ack-shell-protocol` 同步生成 Rust 契约与指纹。
- **`R1-W2`**: `accepted` — 已在 `design.md`「可复用能力」「关键决策 #2」「风险与回退 → 风险 1」明确为 `apps/desktop/Cargo.toml` 的 `objc2-app-kit` 同步开启 `"block2"`, `"NSOpenPanel"`, `"NSSavePanel"`, `"NSPanel"` features。
- **`R1-W3`**: `accepted` — 已修正 `design.md`「已有约束」「五端对齐矩阵 → iOS 行」与 M1 退出标准，将 `creation/iOS` 的 `retained` 复核测试路径更正为 `src/IM/ios/Tests/AssistantCreationRecoveryTests.swift`。
- **`R1-W4`**: `accepted` — 已在 `design.md` 统一采用 `authenticate_local_session_caller` + 前后 `context_epoch`（按 `host_config -> sessions` 锁序）双校验、修正 `TauriUiCoordinator` 名称、明确所有错误响应统一携带 `{ code, detail }` 满足 `desktopHttpError`、明确单飞 RAII Guard 绑定 OS 弹窗真实生命周期并经非阻塞 `oneshot::Receiver` 回传，并在「接口与数据流 §4」补齐前端全状态码/错误码分流表。
- **`R1-W5`**: `accepted` — 已在 `design.md`「关键决策 #4」「接口与数据流 §4」明确点击「使用默认路径」与手动编辑 `#workspace-create-root` 均立即清空 `nativePickedWorkspacePath` 与 `pickerFallbackNotice`，且在非空节点间切换（借助 `previousNodeIdRef` 区分首次挂载）统一重置 `workspaceMode`、`draft.workspace_root` 与所有确认/降级状态，堵住“原生选定 → 手动改写 → 切节点”路径泄漏。
- **`R1-W6`**: `accepted` — 已将 `docs/specs/im/spec.md`（更新 `Desktop Client` 计数 `30 -> 31`、Covers 摘要与 `> 对齐:`）纳入 `design.md`「涉及范围」「已有约束」「契约层增量」与 M1 范围，并在 `agents-nodes.md` delta 中显式收窄两条既有 Scenario 的适用前提。
- **`R1-W7`**: `accepted` — 已更新 `design.md`「本次审查安排 → 关键旅程录屏」「Runbook for Reviewer」与 M1 退出标准，安排在 Stage 4 真实 macOS 隔离 Desktop 验收现场同步录制 20–30 秒主窗口短录屏并落盘至 `~/.cache/nano-evidence/journeys/feat-1206-desktop-workspace-folder-picker/`（无录屏权限时明确降级为连续关键帧截图序列）。
- **`R1-R1`**: `accepted` — 已将新 loopback 路由路径调整为单数 `POST /desktop/v1/workspace/pick-directory`，与 `workspace_files.rs` 命名空间一致。
- **`R1-R2`**: `accepted` — 已补充无 `agent_id` 时从 `default_workspace_template` 推导默认父目录及重选时优先传入当前路径的 `initial_path` 规则、标注 `.create-workspace-choice` 归属 `agent-create.css`，并在原生选中态隐藏冗余 `pathHelp`。
- **`R1-R3`**: `accepted` — 已将 `scripts/check_desktop_acceptance.py` `ACTION_PATTERNS["文件选择"]` 补充原生目录选择器词项纳入 `design.md` 涉及范围与 M1 范围。


## Round 2

### Metadata

- **Reviewer**: independent `change-design-reviewer` (subagent, same reviewer continuing from Round 1)
- **Target**:
  - `docs/changes/feat-1206-desktop-workspace-folder-picker/spec.md`（未改动）
  - `docs/changes/feat-1206-desktop-workspace-folder-picker/design.md`（修订版）
  - `docs/changes/feat-1206-desktop-workspace-folder-picker/milestones/M1/.gitkeep`（未改动）
- **Worktree / Base HEAD**: `/Users/czj/Repos/nano-multiagent/.worktrees/feat-1206-desktop-workspace-folder-picker` @ `f663052a2` (`unit/feat-1206-desktop-workspace-folder-picker`)
- **`review_mode`**: `delta`
- **`mode_reason`**: 需求与核心架构边界未变化；Round 1 的 7 项 WARNING 与 3 项 Recommendation 带来了有界设计修订（路由名调整为 `/desktop/v1/workspace/pick-directory`、协议同步清单扩展至 `node-update.ts`、宿主鉴权/错误体/单飞锁生命周期收口、前端状态机与错误分流表、delta-spec 与 `spec.md` 计数更新、macOS 短录屏计划及 `check_desktop_acceptance.py` 扩展），按 `delta` 模式逐项核实历史问题闭环及修订波及面，未受影响项引用 Round 1 证据。
- **`started_at`**: `2026-12-28T02:31:37+09:00`
- **`completed_at`**: `2026-12-28T02:32:30+09:00`
- **`duration`**: `53s`

### Verdict

**Approved** (`0 CRITICAL / 0 WARNING`, `1 Recommendation`)

Round 1 全部 7 项 WARNING 与 3 项 Recommendation 均已在 `design.md` 中完整、无矛盾地闭环落位，未引入新的契约冲突、遗留引用或测试回归风险，满足 Gate 2 放行进入实施的条件。

### Coverage 与证据

- **本轮变更及波及面核查**：
  1. **协议与依赖同步**（`design.md:11-12, 24, 45, 84-92, 121-122, 275, 304`）：`packages/product-contracts/src/node-update.ts`（`DESKTOP_SHELL_PROTOCOL` 同步为 `9 / 10`）与 `pnpm exec tsx scripts/generate-desktop-http.ts --ack-shell-protocol` 已纳入设计与 M1；`apps/desktop/Cargo.toml` 的 `objc2-app-kit` 已补齐 `"block2"` feature。
  2. **路由重命名一致性**（`design.md:11, 66, 84, 126, 177, 243, 268`）：全文已统一更新为单数 `POST /desktop/v1/workspace/pick-directory`，无残留 `/desktop/v1/workspaces/pick-directory`。
  3. **宿主鉴权、错误体与单飞锁契约**（`design.md:15-16, 26, 39-44, 66-67, 104-107, 141-163, 227-236`）：统一收敛到 `authenticate_local_session_caller` + 前后 `context_epoch`（按 `host_config -> sessions` 全局锁序）双校验；`TauriUiCoordinator` 命名已修正且无残留 `TauriUiBridge` 或 `Session::snapshot` 引用；所有错误响应明确携带 `{ code, detail }` 符合 `desktopHttpError` / `checked_json_response`；单飞 RAII `PickerGuard` 明确移交 OS 弹窗完成回调/STA 线程并通过非阻塞 `oneshot::Receiver` 回传；前端错误码分流表完整区分 `200`/`404`/`405`/`409 directory_picker_busy`/`409 desktop_session_changed`/`401`/`403`/`503`。
  4. **前端状态机与测试波及面**（`design.md:99-100, 206-225`）：明确点击「使用默认路径」与手动编辑 `#workspace-create-root` 均清空 `nativePickedWorkspacePath` 与 `pickerFallbackNotice`，并通过 `previousNodeIdRef` 在非空节点间切换时统一重置工作区自定义态与确认态；经核查 `src/IM/frontend/src/features/settings/agents/agent-create.test.tsx:495-550`，既有切换节点用例不依赖跨节点保留自定义路径，无测试冲突；`defaultWorkspaceParent` 正则 `[\\/]?\{agent_id\}$` 兼容 POSIX 与 Windows 模板路径；`.create-workspace-choice` 归属 `agent-create.css` 已同步入 M1 范围，原生选中态收起冗余 `pathHelp`。
  5. **Delta-spec、五端门禁与录屏计划**（`design.md:19-20, 29-31, 243-255, 261-272, 296, 304`）：`creation/iOS` 复核路径已全文更正为 `src/IM/ios/Tests/AssistantCreationRecoveryTests.swift`（无旧路径残留）；`docs/specs/im/spec.md` 计数更新（`30 -> 31`）与 `agents-nodes.md` 既有两条 Scenario 前置条件收窄均已落实；Stage 4 真实 macOS 隔离 Desktop 验收已安排 20–30 秒主窗口短录屏及无录屏权限降级方案；`scripts/check_desktop_acceptance.py` 正则扩展已纳入 M1；`python3 scripts/docs_check.py` 实跑通过。
- **未受影响项沿用（`retained_from: Round 1`）**：
  - 核心需求覆盖与 `spec.md` 澄清对齐、Windows `windows-0.62.2` COM/STA API 与 `normalize_windows_verbatim_path` 接地、`z.discriminatedUnion` Rust validator 代码生成验证、整体架构红线与职责边界、原型跳过边界判断，以及 `packages/personal-assistant/assets/` 内置 Skill 无影响结论均未变化，沿用 Round 1 证据。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-W1` | `accepted` | `design.md:11-12, 24, 84-87, 121-122, 304` 已纳入 `packages/product-contracts/src/node-update.ts`（`DESKTOP_SHELL_PROTOCOL` `9/10`）及 `--ack-shell-protocol` 步骤。 | `closed` |
| `R1-W2` | `accepted` | `design.md:45, 89-92, 275` 已明确在 `apps/desktop/Cargo.toml` 为 `objc2-app-kit` 增量开启 `"block2"`, `"NSOpenPanel"`, `"NSSavePanel"`, `"NSPanel"`。 | `closed` |
| `R1-W3` | `accepted` | `design.md:29, 245, 304` 已统一更正 `creation/iOS` 对应 `src/IM/ios/Tests/AssistantCreationRecoveryTests.swift`，全文无旧测试文件名残留。 | `closed` |
| `R1-W4` | `accepted` | `design.md:15-16, 26, 39-44, 66-67, 104-107, 141-163, 227-236` 已收口 `authenticate_local_session_caller` + 前后 `context_epoch` 校验、`TauriUiCoordinator` 名称、`{ code, detail }` 错误体、绑定弹窗生命周期的 RAII `PickerGuard` + `oneshot::Receiver` 与前端全错误码分流表。 | `closed` |
| `R1-W5` | `accepted` | `design.md:99-100, 218-224` 已明确点「使用默认路径」与手动编辑均清空 `nativePickedWorkspacePath` / `pickerFallbackNotice`，并以 `previousNodeIdRef` 在非空节点切换时统一重置工作区与确认状态。 | `closed` |
| `R1-W6` | `accepted` | `design.md:20, 31, 252, 261-266, 304` 已纳入 `docs/specs/im/spec.md`（`Desktop Client` 计数 `30 -> 31`）并在 `agents-nodes.md` delta 显式收窄两条既有 Scenario 的适用前提。 | `closed` |
| `R1-W7` | `accepted` | `design.md:243, 253, 255, 296, 304` 已纳入 Stage 4 真实 macOS 隔离 Desktop 20–30 秒主窗口短录屏计划（存 `~/.cache/nano-evidence/journeys/feat-1206-desktop-workspace-folder-picker/`）及无录屏权限降级说明。 | `closed` |

### Issues

无（`0 CRITICAL / 0 WARNING`）。

### Recommendations

- **`R2-R1`（Runbook 前端测试包名微调）**：`design.md:295` 自动化验证示例写了 `pnpm --filter @nano/im-frontend test -- ...`，而 `src/IM/frontend/package.json:2` 实际包名为 `"im-frontend"`（无 `@nano/` 前缀）。实施与验收时使用 `pnpm --dir src/IM/frontend test -- src/features/settings/agents/agent-create-workspace.test.tsx src/features/settings/agents/agent-create.test.tsx`（或 `pnpm --filter im-frontend test -- ...`）即可，不阻断设计放行。


### Author Resolutions (Round 2)

- **`R2-R1`**: `accepted` — 已将 `design.md`「Runbook for Reviewer」中冗余且包名拼写不准的 `pnpm --filter @nano/im-frontend test` 修正为 `pnpm --dir src/IM/frontend test -- src/features/settings/agents/agent-create-workspace.test.tsx src/features/settings/agents/agent-create.test.tsx`。仅一处命令文本笔误修正，无实质设计变更，Round 2 `Approved` 结论保留（`retained`）。
