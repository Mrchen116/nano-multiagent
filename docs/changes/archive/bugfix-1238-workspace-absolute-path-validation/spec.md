# bugfix-1238: 自定义工作区绝对路径全链路校验（覆盖审计项 R3-04）

## 问题背景

创建助手选择自定义工作区路径（或通过 IM / Node RPC 传入显式 `workspace_root`）时，现有链路缺少严格绝对路径校验：

1. **Web 前端**：`agent-create-page.tsx` 提交自定义工作区时仅检查非空，未校验路径格式；国际化文案 `agents.form.workspaceCreate.pathAbsolute` 虽已存在但未被使用，且错误宣称支持 `~/`（Node 实际并不展开 `~/`）。
2. **IM Server**：`apps/im-server/src/control.ts` 与 `control-routes.ts` 直接透传显式 `workspace_root`，且 `safeRejections` 未包含 `workspace_path_invalid`。
3. **Node 端**：`NodeConfiguration.resolve()` 在 Global 不可变工作区比较之前直接调用 `resolve(workspace)` 并执行 `mkdir`，导致 Windows 驱动器相对路径（如 `C:reports`）、缺盘符根相对路径（如 `\reports`、`/reports`）、普通相对路径（`reports`、`./reports`、`../reports`）以及未展开的 `~/reports` 被静默解析到 Node 进程当前工作目录并创建意外目录；`capability-requests.ts` 与 `node.approval.resolve` 也存在相同缺口。

## 目标行为

1. **跨端共享绝对路径规则（`@nano/product-contracts`）**：
   - Windows 绝对路径仅接受带盘符根路径（`C:\reports`、`C:/reports`、`C:\`）与含完整主机名与共享名的 UNC 路径（`\\server\share`、`\\server\share\dir`），显式拒绝 `C:reports`、`\reports`、`/reports`、`reports`、`~/reports`、不完整 UNC、空白字符串及含 NUL 字节的路径。
   - POSIX 绝对路径仅接受以 `/` 开头且不含 NUL 字节的路径。
   - 跨端预检模式 `'any'` 同时接受合法 Windows 与 POSIX 绝对路径（支持 macOS/Linux 浏览器向远程 Windows 节点创建助手，以及反向跨系统创建），同时在入口即拦截 `C:reports`、`\reports`、相对路径及 `~/reports`。
2. **Node 权威校验**：
   - `NodeConfiguration.resolve()` 在 Global 不可变路径比较、`path.resolve()` 与任何 `mkdir` 之前，按本机 `process.platform` 校验显式 `workspace_root`，非法时抛出 `error_code: 'workspace_path_invalid'`，零目录创建副作用，且对合法绝对路径保持原有 Global 不可变工作区保护。
   - `CapabilityRequests`（目录探测与 Prompt 预览）与 `node.approval.resolve` 同样按本机平台校验显式 `workspace_root`，拒绝非法路径并避免静默 `mkdir` / `resolve`。
3. **IM Server 预检与错误透传**：
   - `ConfigOperations` 与 `control-routes.ts`（创建、审批规则解析、Prompt 预览）对显式 `workspace_root` 执行 `'any'` 预检，非法时立即返回 HTTP 422 `{ code: 'workspace_path_invalid' }` 且不写入操作记录或派发节点请求。
   - `safeRejections` 收录 `workspace_path_invalid`，当目标节点因跨系统平台不匹配拒绝请求时，IM 干净返回 HTTP 422 `{ code: 'workspace_path_invalid' }`。
4. **Web 前端实时校验与准确文案**：
   - 更新中英文 `agents.form.workspaceCreate.pathAbsolute` 文案，给出 Windows（`C:\reports`、`\\server\share\dir`）与 macOS/Linux（`/path/to/dir`）示例，移除不实的 `~/` 说明。
   - 提交自定义工作区前按所选节点平台（若 `desktop_permissions.platform` 已知则精确按 `'win32'` / `'posix'`，否则按 `'any'`）校验，非法时展示行内错误、聚焦输入框并阻止请求；同时将服务端 `workspace_path_invalid` 映射为同一本地化行内提示。
