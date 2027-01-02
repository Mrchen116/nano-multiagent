# feat-1206: Desktop 本机节点新建 Agent 支持原生系统目录选择窗口 — 技术方案

> 对齐: [spec.md](spec.md)

## Changelog

- 2026-12-28 (M1): 变基至最新 `origin/develop`（`32d57427c`，其中 `feat-1204` 已占用 macOS `9` / Windows `10`），本单 `shell_protocol` 同步调整为 macOS `9 -> 10`、Windows `10 -> 11`，其余设计与接口保持不变。
- 2026-12-28 (M1): 真机 macOS 端到端实测发现 `packages/personal-assistant` → `apps/node` 的 `ConfigurationOperations` / `NodeConfiguration.resolve` 未消费 `confirm_existing_workspace`，导致手动输入已有目录时无法实际触发 `workspace_confirmation_required`；已在 `packages/personal-assistant/src/configuration.ts`、`apps/node/src/agent-configuration-service.ts` 与 `apps/node/src/configuration.ts` 补齐该既有契约校验，并将五端对齐矩阵 `Node` 行更新为 `native-sync`。

## 现状分析

### 涉及范围

- `packages/product-contracts/src/desktop-shell-protocol.json`、`node-update.ts`、`desktop-local-wire.ts`、`desktop-http.ts`：声明新的 Desktop 宿主可选能力 `directoryPicker`、同步递增双端 `shell_protocol`（`desktop-shell-protocol.json` 与 `node-update.ts` 中 `DESKTOP_SHELL_PROTOCOL` 同步更新为 macOS `9` / Windows `10`）、新增 loopback 路由 `workspacePickDirectory`（`POST /desktop/v1/workspace/pick-directory`）及其请求/响应 Zod schema。
- `scripts/generate-desktop-http.ts` 与生成的 `apps/desktop/src/generated_desktop_http.rs`、`apps/desktop/src/generated_desktop_local.rs`：经 `pnpm exec tsx scripts/generate-desktop-http.ts --ack-shell-protocol` 同步桌面端路由常量、请求/响应校验器、`CURRENT_DESKTOP_SHELL_PROTOCOL` 与 `contract_fingerprint`。
- `apps/desktop/Cargo.toml`、`apps/desktop/src/host_server.rs`、`apps/desktop/src/host_server/boot_context.rs`、`apps/desktop/src/host_server/workspace_files.rs`（或同目录独立模块 `directory_picker.rs`）、`apps/desktop/src/notifications/ui.rs`、`apps/desktop/src/tray.rs`、`apps/desktop/src/directory_picker.rs`（原生平台实现）：
  - 宿主在 boot context 注入 `capabilities.directoryPicker: true`；
  - 宿主提供经 `authenticate_local_session_caller` + `context_epoch` + 单飞锁守卫的目录选择 loopback endpoint；
  - 通过 `DesktopUiBridge::pick_directory`（在 `TauriUiCoordinator` 中实现）在 macOS 主线程调用 `NSOpenPanel`（Sheet 挂载主窗口，支持新建文件夹）、在 Windows STA 线程调用 COM `IFileOpenDialog`（`FOS_PICKFOLDERS`，挂载主窗口 `HWND`）。
- `src/IM/frontend/src/desktop/desktop-api.ts`、`src/IM/frontend/src/features/settings/agents/agent-create-page.tsx`、`src/IM/frontend/src/features/settings/agents/agent-create.css`、`src/IM/frontend/src/styles/global.css`、`src/IM/frontend/src/i18n/zh.json`、`src/IM/frontend/src/i18n/en.json`：
  - 封装 `pickDesktopDirectory` 客户端调用；
  - 在 `AgentCreatePage` 结合 `isDesktopClient()`、`getDesktopCapability("directoryPicker")` 与既有 `useDesktopLocalNodeId()` 精确判断“Desktop 本机节点”模式，落地一键直弹、重选、恢复默认、可编辑兜底、原生选中已有目录的原地温和提示与一次提交确认、节点切换重置与旧壳/失败降级。
- `scripts/check_desktop_acceptance.py`：在 `ACTION_PATTERNS["文件选择"]` 补充原生目录选择器词项（`NSOpenPanel|IFileOpenDialog|FOS_PICKFOLDERS|pick_director`），确保后续涉及原生目录选择器的改动自动受桌面验收门禁保护。
- `docs/specs/im/agents-nodes.md`、`docs/specs/im/desktop-client.md`、`docs/specs/im/spec.md`：交付归档时按下方 delta-spec 同步长期契约与 Requirement 计数。

### 既有约束

- 架构红线（`AGENTS.md`）：Desktop 主窗口 WebView 仅通过本地 loopback HTTP（`/desktop/v1/*`）与宿主通信，不直接暴露任意本地文件读写权限，不绕过 IM/Node 的 `agent.create` 校验链路。
- 热更新兼容契约（`scripts/contract-inventory/desktop-shell-protocol.ts`）：新增 `desktopBoot` 能力字段与 Desktop 宿主路由必须同步更新 `packages/product-contracts/src/desktop-shell-protocol.json`（登记 `optional_capabilities` 并递增双端 `shell_protocol`）与 `packages/product-contracts/src/node-update.ts` 中的 `DESKTOP_SHELL_PROTOCOL`，并通过 `pnpm exec tsx scripts/generate-desktop-http.ts --ack-shell-protocol` 重新生成 Rust 契约与 `contract_fingerprint`。
- 系统操作与响应校验约束（`apps/desktop/src/host_server.rs`、`apps/desktop/src/host_server/identity.rs`、`packages/product-contracts/src/im-http-error.ts`）：
  - `checked_json_response` 强制所有 `jsonRoute` 非 2xx 响应符合 `desktopHttpError`（`detail: string` 必填、`code?: string` 可选），因此所有错误必须通过带 `{ code, detail }` 的错误辅助函数返回，避免被改写为 `500`；
  - 须校验 capability cookie、当前本地存储会话与 `context_epoch`，确保登出或切换团队后不把过期会话的弹窗结果回写。
- 关键旅程与五端检查约束（`scripts/ci_change_scope.py`、`scripts/check_platform_parity.py`、`scripts/check_desktop_acceptance.py`）：
  - `agent-create-page.tsx` 命中 `JOURNEYS["creation"]`，PR 归档 `review.md` 需补齐 `creation/iOS` 的 `retained` 复核行并对应 `src/IM/ios/Tests/AssistantCreationRecoveryTests.swift`；
  - 涉及桌面原生 `文件选择` 系统交互，需按《桌面原生验收表》分别记录 macOS WKWebView 与 Windows WebView2 的实测或明确缺口。
- 文档计数强校验（`scripts/docs_check.py`）：向 `docs/specs/im/desktop-client.md` 新增 `### Requirement:` 时，必须同步更新 `docs/specs/im/spec.md` 中的 `Desktop Client` 计数（`30 -> 31`）与 Covers 摘要。
- `AgentCreatePage` 表单契约：自定义路径仍由节点侧执行最终规范化与可用性校验；`confirm_existing_workspace` 是既有 `POST /im/v1/nodes/{node_id}/agents` 请求字段，IM 与 Node 无需新增协议字段。

### 可复用能力

- **本机节点识别**（复用）：`useDesktopLocalNodeId()`（`src/IM/frontend/src/desktop/use-desktop-local-agents.ts`）已基于 `inspectDesktopLocalNode()` 查询当前 Desktop 托管本机节点的 `node_id`（仅在 `managed_online` / `managed_stopped` 时返回非空，Web 与未绑定主机不发请求并返回 `null`）。直接复用。
- **可选能力协商**（复用）：`desktopShellCapabilities` + `boot_context.rs` + `getDesktopCapability(...)` 已为 `imageViewer` 跑通完整能力探测与旧壳降级闭环。直接按同一模式新增 `directoryPicker`。
- **本地会话鉴权与错误响应**（复用）：
  - 后端复用 `authenticate_local_session_caller(&state, &headers)`（`apps/desktop/src/host_server/identity.rs`，纯本地校验 capability cookie 与已存储会话，零远端 IM 往返，与 `workspace_files.rs` / `image_viewer.rs` 保持一致）配合 `body.context_epoch` 校验与按 `host_config -> sessions` 全局锁序的弹窗后二次核验；
  - 错误体统一复用 `{ code, detail }` 结构（同 `apps/desktop/src/host_server/sidebar.rs` 的 `json_error_with_code`）；
  - 前端复用 `systemAction` / `systemActionEpoch`（`src/IM/frontend/src/desktop/desktop-api.ts`）。
- **原生 UI 主线程桥接与平台依赖**（复用）：
  - `DesktopUiBridge`（`apps/desktop/src/notifications/ui.rs`）+ `TauriUiCoordinator`（`apps/desktop/src/tray.rs`）+ `NoopUiBridge` 已提供主窗口句柄访问、主线程调度与测试替身；
  - macOS 已有 `objc2` 0.6 + `objc2-app-kit` 0.3 + `objc2-foundation` 0.3 + `block2` 0.6，在 `apps/desktop/Cargo.toml` 为 `objc2-app-kit` 增量开启 `"block2"`, `"NSOpenPanel"`, `"NSSavePanel"`, `"NSPanel"` features 即可编译调用 `NSOpenPanel::beginSheetModalForWindow_completionHandler`；
  - Windows 已有 `windows` 0.62（已启 `Win32_UI_Shell`、`Win32_System_Com`、`Win32_UI_WindowsAndMessaging`）与 `normalize_windows_verbatim_path`（`apps/desktop/src/local_node/platform.rs`），无需引入新 crate。
- **已有目录确认机制**（复用）：`POST /im/v1/nodes/{node_id}/agents` 已支持 `confirm_existing_workspace: boolean`，Node 侧在 `confirm_existing_workspace === true` 时允许直接绑定已有目录且不覆盖文件，在 `false` 时返回 `workspace_confirmation_required`。完全复用，零服务端改动。

### 相关历史

- `imageViewer` 可选能力与 `desktop-shell-protocol.json` 演进：确立了“新桌面原生能力登记 `optional_capabilities` + 递增双端 `shell_protocol` + 同步 `node-update.ts` + 前端按 capability 探测并在缺失/404/405 时降级”的标准范式。
- `feat-1203` / `feat-1205` 等近期桌面单元：确立了 `apps/desktop` 复用现有 `objc2-app-kit` / `windows` crate 与 `DesktopUiBridge` 可测抽象的工程习惯，并验证了桌面原生验收表的双端证据规范。

## 架构总览

```mermaid
flowchart LR
  subgraph Frontend["src/IM/frontend (AgentCreatePage)"]
    Detect["isDesktopClient() &&<br/>getDesktopCapability('directoryPicker') &&<br/>selectedNodeId === localNodeId"]
    UI["工作区卡片<br/>默认态: 选择文件夹…<br/>自定义态: 路径输入 + 重新选择… + 恢复默认<br/>原生选中态: 温和提示 + 自动确认"]
    Detect --> UI
  end

  subgraph DesktopHost["apps/desktop (Loopback Host)"]
    Boot["boot_context.rs<br/>capabilities.directoryPicker = true"]
    Route["POST /desktop/v1/workspace/pick-directory<br/>authenticate_local_session_caller + context_epoch + 单飞锁"]
    Bridge["DesktopUiBridge::pick_directory<br/>(TauriUiCoordinator, 非阻塞 oneshot)"]
    Mac["macOS: NSOpenPanel<br/>(Sheet on main NSWindow,<br/>canCreateDirectories=true)"]
    Win["Windows: IFileOpenDialog<br/>(STA thread, FOS_PICKFOLDERS,<br/>owner HWND)"]
    Route --> Bridge
    Bridge --> Mac
    Bridge --> Win
  end

  subgraph IMNode["IM Server + Local Node (unchanged)"]
    Create["POST /im/v1/nodes/:nodeId/agents<br/>workspace_root + confirm_existing_workspace"]
  end

  Boot -. "window.__CREWDEN_DESKTOP__" .-> Detect
  UI -- "pickDesktopDirectory(initial_path)" --> Route
  Route -- "{ ok, cancelled, path }" --> UI
  UI -- "创建 Agent" --> Create
```

**Before**：所有端（Web、iOS、Desktop 本机节点、Desktop 远端节点）在新建 Agent 时统一点击「自定义路径」展开文本输入框，手动键入或粘贴绝对路径，指向已有目录时还需经历一次提交拦截后再勾选确认并二次提交。

**After**：Web、iOS 与 Desktop 远端节点（及旧版 Desktop 壳）保持既有字符串输入完全不变；Desktop 选中当前本机节点时，工作区卡片默认态直接提供「选择文件夹…」一键呼出操作系统原生目录选择窗口，选定后回填绝对路径、保留可编辑输入框与「重新选择… / 使用默认路径」、原地显示温和提示并在未手动改写路径时一次提交完成创建。

## 关键决策

1. **通过 `desktop-shell-protocol.json` 新增 `directoryPicker` 可选能力与 `POST /desktop/v1/workspace/pick-directory` 接口，同步递增 `desktop-shell-protocol.json` 与 `node-update.ts` 双端 `shell_protocol`（macOS 8→9，Windows 9→10）。**
   - 理由：Desktop 支持 UI 热更新，新版前端可能运行在尚未安装新原生壳的旧版客户端上；沿用 `imageViewer` 的三态 capability 协商 + 404/405 兜底降级可保证零破坏兼容；路由使用单数 `/desktop/v1/workspace/*` 与 `workspace_files.rs` 保持同一 Agent 文件系统命名空间（区分复数 `/desktop/v1/workspaces/*` 的多团队空间管理）。
   - 拒绝备选：直接调用 Tauri JS `invoke` / `tauri-plugin-dialog`（主窗口加载 loopback HTTP 页面且严格经契约化 `/desktop/v1/*` 通信，不开放全局 Tauri IPC，且需新增插件依赖）。
   - 风险：需确保同步更新 `packages/product-contracts/src/node-update.ts`（`DESKTOP_SHELL_PROTOCOL`），并执行 `pnpm exec tsx scripts/generate-desktop-http.ts --ack-shell-protocol` 通过 `http-contracts.test.ts` 校验。

2. **原生目录选择器直接复用现有 `objc2-app-kit`（macOS `NSOpenPanel`，增量开启 `"block2"`, `"NSOpenPanel"`, `"NSSavePanel"`, `"NSPanel"` features）与 `windows` crate（Windows `IFileOpenDialog` + `FOS_PICKFOLDERS`），零新增第三方 Rust crate。**
   - 理由：`apps/desktop/Cargo.toml` 已锁定 `objc2-app-kit` 0.3.2、`block2` 0.6 与 `windows` 0.62.2；直接调用系统 API 可精细控制 macOS Sheet 挂载到主窗口、`canCreateDirectories = true`、初始目录定位与 Windows STA 线程 + 主窗口 `HWND` 属主，避免主线程卡死或弹窗沉底，同时保持依赖面最小。
   - 拒绝备选：引入 `rfd`（额外拉入重复的 Objective-C / Win32 绑定）；调用 `osascript` / PowerShell 子进程（无法以 Sheet 附着主窗口且在 Windows 下易被策略拦截）。
   - 风险：macOS `NSOpenPanel::beginSheetModalForWindow_completionHandler` 受 `objc2-app-kit` 的 `block2` feature 门控，必须在 `Cargo.toml` 显式开启；面板对象在主线程创建并在 completion block 结束前安全持有；Windows COM 在独立 STA 线程执行 `CoInitializeEx` / `CoUninitialize` 并用 `normalize_windows_verbatim_path` 去除 `\\?\` 前缀。

3. **仅当 `isDesktopClient() && getDesktopCapability("directoryPicker") === true && Boolean(selectedNodeId) && selectedNodeId === localNodeId` 时启用原生目录选择器。**
   - 理由：本地操作系统目录选择器只能浏览运行 Desktop 应用这台机器的文件系统；若目标是远端节点，弹出本机弹窗只会选出无效路径。复用 `useDesktopLocalNodeId()` 在 Solo 与 Remote 模式下均可准确识别本机绑定节点。
   - 拒绝备选：允许在所有节点上显示「浏览」按钮（极易把本机路径误填给远端机器）。
   - 风险：`useDesktopLocalNodeId()` 首次查询存在短暂异步窗口；加载完成前显示普通「自定义路径」，加载确认命中本机节点后平滑切换为「选择文件夹…」，且若用户已切入自定义态则自动补现「重新选择…」按钮，不丢失已有输入。

4. **前端以精确路径匹配（`nativePickedWorkspacePath`）区分“原生亲手选定”与“手动改写”，决定原地温和提示与 `confirm_existing_workspace`，不改动 IM / Node 协议。**
   - 理由：用户通过原生窗口选定目录 `P` 时，记录 `nativePickedWorkspacePath = P`。只要仍处于本机节点自定义态且 `normalized.workspace_root === nativePickedWorkspacePath`，即显示原地温和提示（同时收起泛化手输引导 `pathHelp` 减少重复文案）并在创建请求中直接携带 `confirm_existing_workspace: true`，一次提交成功。一旦用户手动编辑输入框文本或点击「使用默认路径」，立即清空 `nativePickedWorkspacePath`：温和提示消失，`confirm_existing_workspace` 回归 `false`，若指向另一已有目录仍由 Node 返回 `workspace_confirmation_required` 触发二次勾选确认。
   - 拒绝备选：新增服务端字段区分“来自原生选择器”（增加跨端协议复杂度且无额外安全收益）。
   - 风险：若原生选定目录在提交前被外部删除或失去权限，Node 仍照常返回对应错误码，前端展示本地化错误并保留草稿。

5. **宿主鉴权统一采用 `authenticate_local_session_caller` + `context_epoch` 前后双校验，单飞锁绑定原生弹窗真实生命周期，并通过 `DesktopUiBridge::pick_directory` 非阻塞返回 `oneshot::Receiver`。**
   - 理由：`authenticate_local_session_caller` 零远端 IM 往返，与 `workspace_files.rs` / `image_viewer.rs` 完全一致，兼容 Solo 与远端在线/缓存态；单飞锁（`Arc<AtomicBool>` 封装为 RAII Guard）移入 macOS completion block 或 Windows STA 线程，确保即使 WebView 在弹窗打开期间刷新/导航取消 HTTP Future，锁也不会提前释放导致并发双弹窗；弹窗关闭后宿主按 `host_config -> sessions` 全局锁序二次核验 `context_epoch`、`storage_key` 与 `user_id`，不一致则返回 `409 { code: "desktop_session_changed", detail: ... }`。
   - 拒绝备选：由 Axum handler Future 持有互斥锁（HTTP 连接断开会提前释放锁造成重入双弹窗）；在 Tokio 线程上同步阻塞等待 OS 弹窗（会饿死异步运行时线程）。
   - 风险：必须保证任何异常路径（主线程派发失败、STA 线程异常、无主窗口）都能释放单飞 RAII Guard，避免宿主永久卡在 `directory_picker_busy`。

6. **不制作独立 HTML 原型；不改动随包内置 Skill。**
   - 理由：前端改动收口在已有工作区卡片内，完全复用 `.im-agent-card` / `.im-input` / `.im-btn` / `.create-workspace-choice`（位于 `agent-create.css`）与 `.im-workspace-*`（位于 `global.css`）视觉体系，核心差异在于系统原生目录选择弹窗本身，静态 HTML 原型无法表达真实 OS 面板交互；同时经核查 `packages/personal-assistant/assets/skills/`，本次不涉及工具 schema、模型可见状态、Prompt 或 PA 代建流程，不涉及 `agent-context-review`。

## 接口与数据流

### 1. Desktop 可选能力与 HTTP 契约

- `packages/product-contracts/src/desktop-shell-protocol.json`：
  - `platforms["desktop-darwin-arm64"].shell_protocol`: `8 -> 9`
  - `platforms["desktop-win32-x64"].shell_protocol`: `9 -> 10`
  - `optional_capabilities.directoryPicker`:
    - `operations`: `["workspacePickDirectory"]`
    - `min_shell_protocol`: `{ "desktop-darwin-arm64": 9, "desktop-win32-x64": 10 }`
    - `fallback`: `"keep manual custom path text input in AgentCreatePage when host lacks directoryPicker capability or returns 404/405/unavailable"`
- `packages/product-contracts/src/node-update.ts`：
  - `DESKTOP_SHELL_PROTOCOL` 同步更新为 `'desktop-darwin-arm64': 9, 'desktop-win32-x64': 10`。
- `packages/product-contracts/src/desktop-local-wire.ts`：
  - `desktopShellCapabilities` 增加 `directoryPicker: bool.optional()`。
- `packages/product-contracts/src/desktop-http.ts`：
  - 新增路由 `workspacePickDirectory: jsonRoute('POST', '/desktop/v1/workspace/pick-directory', 'json', desktopPickDirectoryReply)`
  - 请求体 `Bodies["workspacePickDirectory"]`:
    ```ts
    {
      context_epoch: number;
      initial_path?: string | null;
      title?: string | null;
    }
    ```
  - 响应体 `desktopPickDirectoryReply`:
    ```ts
    z.discriminatedUnion('cancelled', [
      z.object({ ok: z.literal(true), cancelled: z.literal(false), path: z.string().min(1) }),
      z.object({ ok: z.literal(true), cancelled: z.literal(true), path: z.null() }),
    ])
    ```
  - 失败响应（全部使用 `{ code, detail }` 以通过 `checked_json_response` 的 `desktopHttpError` 校验）：
    - `401` / `403`：缺少有效 capability cookie 或本地已存储会话鉴权失败（由 `authenticate_local_session_caller` 返回）；
    - `409` `{ code: "desktop_session_changed", detail: "..." }`：打开前或打开期间 `context_epoch` / `storage_key` / `user_id` 发生变化；
    - `409` `{ code: "directory_picker_busy", detail: "..." }`：已有一个原生目录选择窗口处于打开状态；
    - `503` `{ code: "directory_picker_unavailable", detail: "..." }`：无法获取主窗口/桌面 UI 环境或原生面板唤起失败。

### 2. 宿主初始目录解析、单飞守卫与安全边界

- **初始目录解析**（纯本地只读，不创建任何磁盘目录）：
  1. 若 `initial_path` 非空且以 `~/` 或 `~` 开头，展开为当前 OS 用户主目录；
  2. 从该路径本身开始逐级向上查找**第一个真实存在的目录**（若路径指向普通文件则取其父目录，最多回溯至文件系统根）；
  3. 若无有效存在祖先目录或未传 `initial_path`，回退到 `dirs::home_dir()`；
  4. 将最终存在目录传给 macOS `NSOpenPanel.setDirectoryURL` 或 Windows `IFileOpenDialog::SetFolder`；
  5. 用户确认后，对返回路径执行 `normalize_windows_verbatim_path` 归一化并以 UTF-8 字符串返回（不修改磁盘、不授予额外文件读权限）。
- **单飞锁与 `DesktopUiBridge` 接口**：
  - `HostSharedState` 维护 `directory_picker_active: Arc<AtomicBool>`；
  - 请求进入时通过 `compare_exchange(false, true, ...)` 抢占，失败直接返回 `409 directory_picker_busy`；抢占成功后构造 RAII `PickerGuard(Arc<AtomicBool>)` 并在 `Drop` 时复位 `false`；
  - `DesktopUiBridge::pick_directory(&self, initial_dir: Option<PathBuf>, title: Option<String>, guard: PickerGuard) -> oneshot::Receiver<Result<Option<PathBuf>, String>>`：
    - `TauriUiCoordinator` 将 `guard` 移入 macOS Sheet completion handler（或主线程回退分支）与 Windows STA 线程闭包，确保在用户真正确认/取消弹窗后才释放锁；
    - `NoopUiBridge` 可配置预设返回结果（选中路径 / 取消 / 失败 / 延迟触发）并随完成释放 `guard`，供 Rust 集成测试完整覆盖并发占用、取消、选中、会话漂移与降级路径。

### 3. 主流程时序

```mermaid
sequenceDiagram
  actor User
  participant Page as AgentCreatePage (WebView)
  participant Host as Desktop Host (Axum)
  participant OS as macOS NSOpenPanel /<br/>Windows IFileOpenDialog
  participant IM as IM + Local Node

  User->>Page: 默认态点击「选择文件夹…」
  Page->>Page: pickingDirectory = true
  Page->>Host: POST /desktop/v1/workspace/pick-directory<br/>{ context_epoch, initial_path }
  Host->>Host: authenticate_local_session_caller +<br/>校验 epoch + 抢占单飞锁 PickerGuard
  Host->>OS: 主线程 / STA 线程打开原生目录选择窗口（持有 Guard）
  alt 用户选中目录 P
    OS-->>Host: Some(P) 并释放 Guard
    Host->>Host: 二次校验 host_config -> sessions 一致性
    Host-->>Page: 200 { ok: true, cancelled: false, path: P }
    Page->>Page: workspaceMode = "custom"<br/>draft.workspace_root = P<br/>nativePickedWorkspacePath = P<br/>显示温和提示，pickingDirectory = false
    User->>Page: 点击「创建 Agent」
    Page->>IM: POST /im/v1/nodes/{localNodeId}/agents<br/>{ workspace_root: P, confirm_existing_workspace: true }
    IM-->>Page: 201 AgentProfile (一次创建成功)
  else 用户取消
    OS-->>Host: None 并释放 Guard
    Host-->>Page: 200 { ok: true, cancelled: true, path: null }
    Page->>Page: 保持原状态不变，pickingDirectory = false
  else 旧壳 404/405 或 503 不可用
    Host-->>Page: 404 / 405 / 503 { code, detail }
    Page->>Page: 切入自定义文本输入态（503 附轻量降级提示），pickingDirectory = false
  end
```

### 4. 前端状态机、错误分流与边界处理

- **判定条件**：
  - `localNodeId = useDesktopLocalNodeId()`
  - `isLocalDesktopNode = isDesktopClient() && Boolean(selectedNodeId) && selectedNodeId === localNodeId`
  - `canUseLocalFolderPicker = isLocalDesktopNode && getDesktopCapability("directoryPicker") === true && !pickerUnsupported`
- **`initial_path` 计算**：
  - `defaultWorkspaceParent = capabilities?.default_workspace_template?.replace(/[\\/]?\{agent_id\}$/, "") || null`
  - 默认态点击「选择文件夹…」：传入 `resolvedDefaultWorkspacePath ?? defaultWorkspaceParent ?? undefined`；
  - 自定义态点击「重新选择…」：传入 `draft.workspace_root?.trim() || resolvedDefaultWorkspacePath || defaultWorkspaceParent || undefined`。
- **核心状态与转换**：
  - `workspaceMode: "default" | "custom"`
  - `nativePickedWorkspacePath: string | null`
  - `pickingDirectory: boolean`
  - `pickerUnsupported: boolean`
  - `pickerFallbackNotice: string | null`
  - `isNativePickedPath = canUseLocalFolderPicker && workspaceMode === "custom" && Boolean(nativePickedWorkspacePath) && normalized.workspace_root === nativePickedWorkspacePath`
  - **点击「使用默认路径」**：置 `workspaceMode = "default"`、`nativePickedWorkspacePath = null`、`pickerFallbackNotice = null`，并调用 `resetWorkspaceFeedback()`；
  - **手动编辑 `#workspace-create-root`**：立即置 `nativePickedWorkspacePath = null`、`pickerFallbackNotice = null` 并调用 `resetWorkspaceFeedback()`（确保手动改写后即使改回原字符串也不会隐式恢复免确认）；
  - **原生选中态文案**：`isNativePickedPath === true` 时显示原地温和提示（不覆盖已有文件、助手后续可读写此目录内文件），并隐藏偏手输导向的泛化 `pathHelp` 避免重复解释；
  - **提交确认字段**：`confirm_existing_workspace: isNativePickedPath || (workspaceMode === "custom" && existingConfirmationRequired && existingConfirmed)`；
  - **切换 `selectedNodeId`**：使用 `previousNodeIdRef` 区分“首次挂载解析默认节点（`"" -> defaultNodeId`）”与“用户从非空节点 A 切换到节点 B（`prev && prev !== selectedNodeId`）”。在非空节点间切换时，统一重置 `workspaceMode = "default"`、`draft.workspace_root = null`、`nativePickedWorkspacePath = null`、`pickerFallbackNotice = null`、`existingConfirmationRequired = false`、`existingConfirmed = false`，避免本机目录路径在“原生选定 → 手动改写 → 切至远端节点”等任意路径下泄漏到另一台电脑；
  - **异步竞态防护**：使用递增 `pickerRequestIdRef`（在发起选择、切换节点或组件卸载时自增），仅当返回时 ID 仍匹配才写入状态。
- **前端错误码分流表**：

| 宿主返回 / 异常 | 前端处置 |
|---|---|
| `200 { cancelled: false, path }` | 进入 `"custom"` 态，写入 `draft.workspace_root = path`、`nativePickedWorkspacePath = path`，清空错误与降级提示，置 `isDirty = true` |
| `200 { cancelled: true, path: null }` | 保持当前状态不变，无错误提示，`isDirty` 不变 |
| `404` / `405` | 置 `pickerUnsupported = true`；若从默认态触发则无缝切入 `"custom"` 文本输入态并预填 `resolvedDefaultWorkspacePath ?? ""`，不显示报错 |
| `409` `code === "directory_picker_busy"` | 保持当前状态忽略重复触发，不报错、不降级 |
| `409` `code === "desktop_session_changed"` 或 `401` / `403` | 静默丢弃过期请求结果，不切换 `"custom"` 态、不展示手输降级提示，交由既有会话/鉴权流程处理 |
| `503` `code === "directory_picker_unavailable"` 或其他网络/运行错误 | 若从默认态触发则切入 `"custom"` 文本输入态（预填 `resolvedDefaultWorkspacePath ?? ""`），展示简短 `pickerFallbackNotice` 提示用户可直接手动输入路径 |

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `native-sync` | 共享 `src/IM/frontend/src/features/settings/agents/agent-create-page.tsx`；通过 `isDesktopClient()` 门控严格保持 Web 原有「自定义路径」字符串输入、默认路径预填与已有目录二次确认不变，由既有及新增 Vitest 套件与前端构建验证。 |
| `Desktop (macOS)` | `native-sync` | 在 `apps/desktop` 落地 `NSOpenPanel`（Sheet 附着主窗口、支持面板内新建文件夹）、`/desktop/v1/workspace/pick-directory` 与 `capabilities.directoryPicker = true`，并在共享前端接入本机节点一键直弹、重选、温和提示一次提交及切换节点重置；由 Rust 单测/集成测 + macOS WKWebView 真机原生验收与窗口短录屏验证。 |
| `Desktop (Windows)` | `native-sync` | 在 `apps/desktop` 同步落地 COM `IFileOpenDialog`（`FOS_PICKFOLDERS`、独立 STA 线程、主窗口 `HWND` 属主与 verbatim 路径归一化）、同一 loopback 路由与 `capabilities.directoryPicker = true`，并共享前端逻辑；Windows 编译与单测由 CI Windows job 验证，原生交互实测若本机无 Windows 会话则在 `review.md` 明确登记缺口。 |
| `iOS` | `platform-exempt` | iOS 原生客户端不运行本机节点且无本机项目目录文件系统，用户已明确确认 iOS 维持现有字符串路径输入设计；因改动触及 `JOURNEYS["creation"]` 的 `agent-create-page.tsx`，收尾 `review.md` 按规则补充 `creation/iOS` 的 `retained` 复核行，对应 `src/IM/ios/Tests/AssistantCreationRecoveryTests.swift`。 |
| `Node (macOS / Windows / Linux)` | `native-sync` | 补齐 `apps/node/src/configuration.ts` 与 `agent-configuration-service.ts` 对 `confirm_existing_workspace` 的真实校验（未确认已有目录返回 `workspace_confirmation_required`，非目录返回 `workspace_target_not_directory`），使原生选中一次提交与手动改写触发二次确认在真实运行链路闭环生效，由 `apps/node/tests/configuration.test.ts` 与真机端到端验收验证。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 1：代码契约与前端交互体验审查 | 1) `desktop-shell-protocol.json`、`node-update.ts`、`desktop-http.ts`、`generated_desktop_*.rs`、macOS/Windows 原生实现、单飞锁生命周期与会话隔离是否正确闭合无泄漏？<br>2) `AgentCreatePage` 在 Desktop 本机节点、Desktop 远端节点、Web、旧壳降级、手动改写路径与切换节点下的视觉层次、文案清晰度与交互状态是否符合商业桌面产品体验且不回归既有测试？<br>3) delta-spec、`docs/specs/im/spec.md` 计数、`creation/iOS` 复核行、五端矩阵与桌面原生验收表是否齐备？ | `change-code-review` + `frontend-experience-review`（Stage 4 合并执行） | 1) `git diff` + 契约生成一致性与 Rust/前端单测结果（`http-contracts.test.ts`、`agent-create-workspace.test.tsx`、`agent-create.test.tsx`、`cargo test`）；<br>2) 在真实 macOS Desktop 隔离窗口核查并截屏默认态、原生选中态（温和提示 + 路径输入 + 重选/默认按钮 + 精简文案）、手动改写后二次确认态与远端节点/Web 对照；<br>3) 校验 `scripts/docs_check.py`、`scripts/check_platform_parity.py`、`scripts/check_desktop_acceptance.py`。 |
| 编组 2：Desktop 原生目录选择端到端旅程验收 | 在真实 macOS Crewden Desktop 原生窗口中，能否从默认态一键弹起系统 `NSOpenPanel` Sheet（含新建文件夹与取消）、选定本机已有目录后一次创建成功、手动改写路径触发二次确认、切换节点自动重置，且不影响现有本机节点创建流程？ | `product-journey-review`（Stage 4 真实 Desktop 原生验收） | 构建候选 `crewden-desktop` 二进制并在隔离 `--isolated-root` + 隔离 IM/Node 现场启动真实 macOS WKWebView 窗口，按《桌面原生验收表》的「文件选择」逐项执行并留存构建 SHA、系统操作记录、窗口短录屏与关键帧截图；Windows WebView2 若无可用交互会话则在验收表显式记录缺口与原因。 |

**关键旅程录屏**: 在 Stage 4 真实 macOS 隔离 Desktop 验收现场同步录制 1 段约 20–30 秒的 macOS 主窗口短录屏（按 `docs/development/journey-recording.md` 的 Desktop 原生窗口录制要求，覆盖：默认态点击「选择文件夹…」→ `NSOpenPanel` Sheet 附着弹出并取消保态 → 再次打开并选定本机已有目录展示温和提示 → 一次点击「创建 Agent」成功落盘进入助手），原件及 `README.md` 保存至 `~/.cache/nano-evidence/journeys/feat-1206-desktop-workspace-folder-picker/`（如受测 macOS 会话缺少屏幕录制权限，则在 `review.md` 说明原因并降级为同现场连续关键帧截图序列）。

## 契约层增量 (delta-spec)

- **IM Agent 创建与工作区契约**（`docs/specs/im/agents-nodes.md`，锚点 `### Requirement: Agent 创建必须挂在已绑定且在线的节点下,workspace_root 仅在创建时由节点确定`）：
  - **MODIFIED**（显式收窄两条既有 Scenario 的适用前提，并增补 Desktop 本机节点规则与 Scenario）：
    - 既有 `Scenario: 创建页显示真实默认路径并原地编辑` 前置条件收窄为「非本机原生目录选择场景（Web、iOS、Desktop 选中远端节点，或不支持原生目录选择的旧版 Desktop 壳）」；
    - 既有 `Scenario: 自定义路径由节点校验并在已有目录前确认` 中“P 是已有目录时第一次提交不创建并明确提醒”明确适用于「手动输入或手动改写后的自定义路径」；
    - 增补 Desktop 本机节点规则与 Scenario：在 Crewden Desktop 且目标节点为本机节点、宿主声明 `directoryPicker` 能力时，工作区默认态提供「选择文件夹…」一键呼出系统原生目录选择窗口（取消保持默认态）；选定后进入自定义态并回填规范化绝对路径，保留可编辑输入框与「重新选择…」「使用默认路径」；原生选定路径未被用户手动改写前原地展示温和提示并一次提交完成创建，用户手动改写后恢复既有二次确认；切换目标节点时重置自定义工作区为目标节点默认工作区。
- **Desktop 客户端宿主能力契约**（`docs/specs/im/desktop-client.md`，新增 Requirement，并同步更新 `docs/specs/im/spec.md` 中 `Desktop Client` 的 Requirement 计数 `30 -> 31`、Covers 摘要与 `> 对齐:`）：
  - **ADDED** `### Requirement: Desktop 为本机节点新建 Agent 提供原生系统目录选择窗口及旧壳兼容降级`：
    - Desktop 宿主在 boot context 声明 `capabilities.directoryPicker: true`，并提供受 `authenticate_local_session_caller` 与 `context_epoch` 前后双校验保护的 `POST /desktop/v1/workspace/pick-directory` 接口；
    - macOS 通过主窗口附着的 `NSOpenPanel`（仅选目录、支持面板内新建文件夹），Windows 通过 STA 线程主窗口模态 `IFileOpenDialog`（`FOS_PICKFOLDERS` 并归一化 verbatim 路径）执行目录选择，起始位置解析至传入 `initial_path` 最近存在的目录或用户主目录；
    - 宿主维护绑定弹窗真实生命周期的单飞互斥锁避免重复弹窗（并发返回 `409 directory_picker_busy`），错误体均包含 `{ code, detail }`；
    - 不支持该能力的旧版 Desktop 壳或弹窗唤起失败时，前端自动降级为手动输入路径，不阻断创建流程。

## 风险与回退

- **风险 1：macOS `NSOpenPanel` 主线程/Sheet 生命周期管理不当导致崩溃或窗口焦点异常。**
  - 缓解：在 `apps/desktop/Cargo.toml` 为 `objc2-app-kit` 开启 `"block2"`, `"NSOpenPanel"`, `"NSSavePanel"`, `"NSPanel"`；严格通过 `app.run_on_main_thread` 调度，`beginSheetModalForWindow_completionHandler` 的 completion block 内读取选中 URL、释放单飞 Guard 并经 `oneshot::Sender` 回传结果；若主窗口不存在则安全回退 `runModal`，并在 macOS 真实二进制上手工实测确认/取消/新建文件夹/关闭窗口路径。
- **风险 2：Windows COM 线程模型冲突（主线程/Tokio 线程池为 MTA 导致 `IFileOpenDialog` 初始化失败）。**
  - 缓解：遵循 `apps/desktop/src/local_node/shell.rs` 已验证模式，在短生命周期专用 `std::thread::spawn` STA 线程内执行 `CoInitializeEx(COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE)` 与 `CoUninitialize`，读取 `IShellItem::GetDisplayName(SIGDN_FILESYSPATH)` 并统一调用 `normalize_windows_verbatim_path`，结束时释放单飞 Guard。
- **风险 3：旧版 Desktop 原生壳运行新版热更前端 UI 时调用新接口 404，或切换团队/登出时弹窗尚未关闭。**
  - 缓解：前端先读 `getDesktopCapability("directoryPicker") === true`；意外遇到 404/405 自动置 `pickerUnsupported = true` 无缝降级手输；会话切换/登出时由宿主二次核验 `context_epoch`/`storage_key`/`user_id` 返回 `409 desktop_session_changed`，前端静默忽略过期结果不污染新会话表单。
- **回退方案**：单 PR 内聚合在 `desktop-shell-protocol.json`、`apps/desktop` 与 `AgentCreatePage` 的独立能力开关后，必要时可直接 revert 整个 commit 或在 `boot_context.rs` 将 `directoryPicker` 置 `false` 立即恢复纯文本输入，无持久化数据迁移成本。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E IM + Node（真实创建联调） | `./scripts/e2e-down.sh`（在 worktree 根执行，所有依赖现场的审查者收口后再停） | `pnpm --filter "@nano/im-server..." -r --if-present build && ./scripts/e2e-up.sh --profile daily` | 检查 `.e2e-daily.json` 内 `im_url` `/health` 返回 200 且本机节点在线 |
| 候选 Crewden Desktop（macOS 真机原生窗口） | 关闭隔离桌面进程（`Cmd+Q` 或 `kill` 该隔离 PID） | `cargo build --manifest-path apps/desktop/Cargo.toml --bin crewden-desktop` 后以 `--isolated-root <tmp-dir>` 启动连接隔离 IM | 主窗口加载新建 Agent 页，控制台确认 `window.__CREWDEN_DESKTOP__.capabilities.directoryPicker === true` |

**Review 驱动方式**：
1. 自动化验证：运行契约同步检查（`pnpm --filter @nano/product-contracts test`、`apps/desktop/tests/http-contracts.test.ts`）、Rust 测试（`cargo test --manifest-path apps/desktop/Cargo.toml`）、前端单测（`pnpm --dir src/IM/frontend test -- src/features/settings/agents/agent-create-workspace.test.tsx src/features/settings/agents/agent-create.test.tsx`）以及仓库门禁脚本（`python3 scripts/docs_check.py`、`python3 scripts/check_platform_parity.py --base-ref origin/develop`、`python3 scripts/check_desktop_acceptance.py --base-ref origin/develop`）。
2. 真实桌面原生验收与录屏：在 macOS 隔离 `crewden-desktop` 主窗口进入本机节点新建 Agent 页，依次操作「选择文件夹…」→ 系统面板取消 → 再次点击并选定已有目录（核对温和提示 + 可编辑输入框 + 隐藏冗余 `pathHelp` + 一次提交创建成功，同步录制 20–30s 窗口短录屏）→ 新开创建页选定目录后手动改写为另一已有目录（核对触发二次确认）→ 切至远端节点或对比 Web（核对自动重置与保持纯文本输入）。

**验收前置**：无外部第三方凭据依赖；macOS 真机原生窗口验收需在本机具备图形桌面会话（可直接使用当前 macOS 开发机）；Windows 原生窗口实测若无可用 Windows 交互机则在《桌面原生验收表》明确标注缺口。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | Desktop 原生目录选择契约、宿主实现与新建 Agent 前端接入 | 无 | G1 | `packages/product-contracts/src/desktop-shell-protocol.json`, `packages/product-contracts/src/node-update.ts`, `packages/product-contracts/src/desktop-local-wire.ts`, `packages/product-contracts/src/desktop-http.ts`, `scripts/generate-desktop-http.ts`, `scripts/check_desktop_acceptance.py`, `apps/desktop/Cargo.toml`, `apps/desktop/src/**`, `src/IM/frontend/src/desktop/desktop-api.ts`, `src/IM/frontend/src/features/settings/agents/agent-create-page.tsx`, `src/IM/frontend/src/features/settings/agents/agent-create.css`, `src/IM/frontend/src/features/settings/agents/agent-create-workspace.test.tsx`, `src/IM/frontend/src/styles/global.css`, `src/IM/frontend/src/i18n/{zh,en}.json`, `docs/specs/im/{agents-nodes,desktop-client,spec}.md` | `[reviewer]` 在真实 macOS Desktop 窗口中验证：本机节点新建 Agent 默认态点击「选择文件夹…」直接呼出原生 `NSOpenPanel` Sheet（取消留默认态、选中回填路径并保留可编辑与重选/恢复默认）、原地显示温和提示（且不展示冗余手输提示）并一次创建成功、手动改写为另一已有目录仍触发二次确认、切换节点自动重置为默认态且远端/Web/旧壳均维持原字符串输入；按《桌面原生验收表》完成「文件选择」记录、留存约 20–30s macOS 窗口短录屏（或明确无录屏权限时的连续截图证据），并在 `review.md` 补齐 `creation/iOS` 的 `retained` 复核行（对应 `src/IM/ios/Tests/AssistantCreationRecoveryTests.swift`）。<br>`[worker]` 1) 同步更新 `desktop-shell-protocol.json`、`node-update.ts`（`DESKTOP_SHELL_PROTOCOL`）并运行 `pnpm exec tsx scripts/generate-desktop-http.ts --ack-shell-protocol`，`http-contracts.test.ts` 与 `product-contracts` 测试全绿；2) `cargo test --manifest-path apps/desktop/Cargo.toml` 覆盖 `workspacePickDirectory` 的 `authenticate_local_session_caller` 鉴权、前后 `context_epoch` 校验、`{ code, detail }` 错误信封、跨取消单飞锁释放、初始路径解析、选中/取消/`NoopUiBridge` 及 Windows 条件编译语法无误；3) `agent-create-workspace.test.tsx` 与 `agent-create.test.tsx` 新增覆盖本机直弹、取消、重选、恢复默认、温和提示一次提交、手改清空原生确认并触发二次确认、节点切换（含先原生选再手改后切节点）自动重置、以及 `404/405`、`409 directory_picker_busy`、`409 desktop_session_changed`、`503` 与远端/Web 降级并全绿；4) 同步 `docs/specs/im/{agents-nodes,desktop-client,spec}.md`（含 `Desktop Client` 计数 `30 -> 31`）与 `scripts/check_desktop_acceptance.py`，运行 `docs_check.py`、`check_platform_parity.py`、`check_desktop_acceptance.py` 与前端 build/typecheck 通过，并保存 macOS 真机原生验收证据与窗口短录屏。 |
