# bugfix-1238: 设计审查记录

## Round 1

- **审查范围**：`spec.md` 与 `design.md`（覆盖审计项 R3-04）
- **核对要点**：
  1. **跨系统创建兼容性**：前端与 IM 预检在目标节点平台未知时采用 `'any'`，同时放行合法 Windows 绝对路径（`C:\reports`、`C:/reports`、`\\server\share\dir`）与 POSIX 绝对路径（`/abs/path`），避免 macOS/Linux 浏览器无法为远程 Windows 节点配置工作区；同时立即拦截 `C:reports`、`\reports`、`reports`、`./reports`、`../reports`、`~/reports`。
  2. **Node 权威防线顺序**：`NodeConfiguration.resolve()` 在 Global 不可变比较、`resolve()` 和任何 `mkdir` 之前执行本机平台绝对路径检查，确保非法路径零目录副作用，且合法路径上的 Global 不可变检查保持不变。
  3. **多端与文件行数约束**：新校验器独立置于 `packages/product-contracts/src/workspace-path.ts`，避免膨胀存量文件；`apps/im-server/src/control-routes.ts` 保持 ≤ 800 行；五端对齐矩阵覆盖完整。

### Verdict

**`Approved`** — `0 CRITICAL / 0 WARNING`，设计与 R3-04 根因分析完全一致，可直接实施与验证。
