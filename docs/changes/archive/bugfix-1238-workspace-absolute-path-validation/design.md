# bugfix-1238: 自定义工作区绝对路径全链路校验 — 技术设计

## 整体思路

通过 **共享契约单源校验器 → Node 按本机平台权威拦截 → IM Server 跨系统预检与 422 透传 → Web 前端表单预检与文案修正** 四层闭环，彻底根治非绝对路径静默落盘到 CWD 的问题：

1. **共享校验模块（`packages/product-contracts/src/workspace-path.ts`）**：
   - 新增独立模块并由 `index.ts` 与 `package.json`（`./workspace-path`）导出：
     - `isWindowsAbsoluteWorkspacePath(raw)`：匹配 `^[A-Za-z]:[\\/]` 或 `^\\\\[^\\/\s]+\\[^\\/\s][^\\/]*(?:[\\/].*)?$`，拒绝空白、NUL 字节、`C:reports`、`\reports`、`/reports`、相对路径及 `~/reports`。
     - `isPosixAbsoluteWorkspacePath(raw)`：匹配以 `/` 开头且不含 NUL 字节的非空路径。
     - `isAbsoluteWorkspacePath(raw, platform = 'any')`：支持 `'win32'`、`'posix'`、`'any'` 三种模式。
     - `workspacePathPlatformForRuntime(runtimePlatform)`：将 `process.platform` 映射为 `'win32'` 或 `'posix'`。
   - 更新 `packages/product-contracts/src/node-rpc.ts` 中 `node.approval.resolve` 响应结构允许可选 `error_code`/`message`，并同步重新生成 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js` 保持客户端契约检查一致。
2. **Node 权威校验（`apps/node/src/`）**：
   - `configuration.ts`：`NodeConfiguration.resolve()` 在 Global 工作区不可变校验、`resolve(workspace)` 与任何 `mkdir` 之前校验显式 `candidate.workspace_root`，不合规直接抛出 `{ error_code: 'workspace_path_invalid' }`，确保零磁盘副作用并保留合法路径上的 Global 不可变检查。
   - `capability-requests.ts`：`target()` 校验显式 `workspace_root`（新助手/预览态），非法时抛出带 `error_code: 'workspace_path_invalid'` 的错误，`run()` 保留结构化 `error` / `error_code` 返回，防止 `mkdir(workspace)` 在非法路径上执行。
   - `node-command-handlers.ts`：仅在 `node.approval.resolve` 入口校验 `input.workspace_root`，非法时立即返回 `{ error_code: 'workspace_path_invalid', message }` 而不调用 `resolve()` 或 `inheritedApproval()`。
3. **IM Server 预检与 422 透传（`apps/im-server/src/`）**：
   - `control.ts`：`safeRejections` 增加 `'workspace_path_invalid'`（配合现有 `workspace_*` → HTTP 422 映射）；`ConfigOperations.insert()` 在创建流程中对显式 `workspace_root` 执行 `isAbsoluteWorkspacePath(..., 'any')` 预检，非法时于入库和派发节点前直接 `fail(422, { code: 'workspace_path_invalid', ... })`。
   - `control-routes.ts`：`nodeApproval` 与 `nodePreview` 对显式 `workspace_root` 执行 `'any'` 预检，并将节点返回的 `error_code` 统一转为 HTTP 422（同时保持 `control-routes.ts` ≤ 800 行）。
4. **Web 前端校验与文案修正（`src/IM/frontend/src/`）**：
   - `i18n/zh.json` 与 `i18n/en.json`：更新 `agents.form.workspaceCreate.pathAbsolute`，明确给出 Windows 与 macOS/Linux 绝对路径示例，删除不实的 `~/` 说明。
   - `features/settings/agents/agent-create-page.tsx`：结合 `capabilities?.desktop_permissions?.platform` 推导校验平台（已知为 `'win32'`/`'posix'`，未知回退 `'any'`）；提交自定义路径前调用 `isAbsoluteWorkspacePath`，失败时设置行内错误、聚焦 `#workspace-create-root` 且不调用创建 API；在 `workspaceMessages` 中增加 `workspace_path_invalid` 映射。

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
|---|---|---|---|
| `Web` | `native-sync` | 更新 `agent-create-page.tsx` 自定义工作区提交校验、`workspace_path_invalid` 错误映射及中英文 `pathAbsolute` 文案 | Frontend Vitest (`agent-create-workspace-path.test.tsx`, `agent-create-workspace.test.tsx`, `agent-create.test.tsx`, `cli-main-runtime.test.tsx`) + `tsc -b --noEmit` |
| `Desktop (macOS)` | `shared` | 桌面端主窗口复用同一 Web 前端包，并共享 IM Server 与 Node 权威校验；本机目录选择器返回的均为规范绝对路径 | 同 Web 前端回归测试 + Node/IM Vitest |
| `Desktop (Windows)` | `shared` | 桌面端主窗口复用同一 Web 前端包，Windows 节点权威校验阻断 `C:reports`、`\reports`、`/reports` 静默落盘到 CWD | 同 Web + Windows 本机实跑 Node/IM Vitest |
| `iOS` | `platform-exempt` | iOS 创建表单无新增必需协议字段，沿用既有工作区输入与 IM Server / Node 权威校验返回 HTTP 422 兜底；仅更新自动生成的 `NativeHTTPValidation.js` 校验包 | `check_platform_parity.py` + `generate-client-contracts.ts --check`（既有 `AssistantCreationRecoveryTests.swift` 沿用） |
| `Node (macOS / Windows / Linux)` | `native-sync` | `configuration.ts`、`capability-requests.ts`、`node-command-handlers.ts` 按本机 `process.platform` 权威拦截非绝对工作区路径并禁止 `mkdir` 副作用 | Node Vitest (`workspace-path-validation.test.ts`, `configuration.test.ts`, `node-rpc.test.ts`) |

## 本次审查安排

| 能力 | 范围与重点 |
|---|---|
| `change-code-review` | 核查共享路径校验器正则边界（Windows 盘符/UNC、POSIX、相对/驱动器相对/`~/`/NUL）、Node 零 `mkdir` 副作用与 Global 不可变路径保留顺序、IM 422 透传与源文件行数红线 |
| `product-journey-review` | 核查 `creation` 旅程 Web 端自定义路径创建体验及 iOS 端保留沿用理由与既有回归测试覆盖 |
