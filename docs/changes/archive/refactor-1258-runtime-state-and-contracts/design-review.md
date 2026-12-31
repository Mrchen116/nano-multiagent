# Gate 2 Design Review — refactor-1258

## Round 1

### Verdict

Needs Revision（`3 CRITICAL / 2 WARNING / 1 NOTE`）

### Findings

1. **[CRITICAL] `DesktopLocalConfigInput` 变更触发 Desktop 壳协议门禁与旧壳热更新兼容性缺口**：需同步提升双端 `DESKTOP_SHELL_PROTOCOL`（macOS `16 → 17`、Windows `17 → 18`）与 `--ack-shell-protocol` 刷新指纹，并明确旧壳升级/回退全量载荷兼容策略。
2. **[CRITICAL] Rust 宿主 `runtime_settings_converged()` 与 `eligible_fast_path` 局部 PATCH 漏项**：`runtime_settings_converged` 需按请求实际存在的字段局部比对；`eligible_fast_path` 需排除单传旧字段 `worker_runtime`；空 `{}` 策略与 `local_bridge_fast_path.rs:390` 旧测试更新需明确。
3. **[CRITICAL] Node `local-admin.ts` 局部合并遗漏 `environment` 与 `worker_runtimes` 缺省保护**：`mergeDesktopEnvironment` 省略 `userEnvironment` 会崩溃或清空用户变量；省略 `worker_runtimes` 会重置为 `['dsh']`；`requestBridgeUpdateRuntimeSettings` 与收敛检查需仅透传变更字段。
4. **[WARNING] `useInstantRuntimeController` 遗漏 `503 runtime_settings_bridge_receipt_lost` 及跨字段/草稿边界**：需将 `503 receipt_lost` 纳入不确定错误，明确按字段独立状态槽、跨字段核销/锁策略及 Desktop `draftOverride ?? pendingOverride ?? queryData` 三层派生边界。
5. **[WARNING] `DEVICE_BINDING_ERROR_CODES` 抛出点未闭合且 iOS 生成路径描述失实**：需闭合全部 5 个常量到 `identity.ts` 全部对应抛出点，注册 `DeviceBindingErrorCodeContract` 到 `CLIENT_CONTRACT_ENUM_SPECS`，且 `bind-confirm-page.tsx` 复用 `readWireError`。
6. **[NOTE] Runbook 补充 `pnpm --filter @nano/product-contracts test/typecheck` 并在实施期守住 800 行源码门禁。**

### Resolution (Author)

已逐项修订 `design.md`：
- 补齐双端 `DESKTOP_SHELL_PROTOCOL`（`16→17` / `17→18`）+ `--ack-shell-protocol` 与前端 `getDesktopShellProtocol()` 旧壳全量兜底；
- 补齐 `config` 非空 `.refine(...)`、Rust `eligible_fast_path` 排除单 `worker_runtime`、`Option<Value>` 透传、`runtime_settings_converged` 局部比对与 `local_bridge_fast_path.rs` 更新方案；
- 补齐 `mergeDesktopEnvironment` 可选 `userEnvironment` 保留策略与 `local-admin.ts` 全字段 `!== undefined` 局部合并和桥接局部透传；
- 补齐 `useInstantRuntimeController` 的 `503 runtime_settings_bridge_receipt_lost` 分类、按字段独立槽位、跨字段核销/旧壳锁策略、三层派生与作用域重置边界；
- 补齐全部 5 个 `DEVICE_BINDING_ERROR_CODES` 抛出点、`CLIENT_CONTRACT_ENUM_SPECS` 注册（生成至 Swift/Rust）与 `readWireError` 复用；
- 补齐 Runbook 的 `@nano/product-contracts` `typecheck` & `test` 步骤。

## Round 2

### Verdict

Needs Revision（`0 CRITICAL / 1 WARNING / 1 NOTE`）

### Findings

1. **[WARNING] Zod `.refine(...)` 不会下沉至 Rust `generated_desktop_local.rs` 的 `admin_config_input`，`handle_local_config` 不会直接拦截空对象 `{}`**：需在 Rust `handle_local_config` 显式校验 5 个可配置字段至少存在其一，并在 `local_bridge_fast_path.rs` 中显式断言宿主校验拒绝错误文本。
2. **[NOTE] `local-admin.ts` 桥接局部透传需以 `worker_runtimes !== undefined || worker_runtime !== undefined` 判定，兼容旧单字段 `worker_runtime` 回落 CLI 路径。**

### Resolution (Author)

已在 `design.md` §接口与数据流 1（第 2、3 点）补充 Rust `handle_local_config` 显式非空字段校验、`local_bridge_fast_path.rs` 精确拒绝文本断言，以及 `local-admin.ts` 对单字段 `worker_runtime` 透传归一化 `worker_runtimes` 的规则。

## Round 3

### Verdict

Approved（`0 CRITICAL / 0 WARNING / 0 NOTE`）

### Findings

无。Round 1 与 Round 2 的全部问题均已准确闭环，满足 Gate 2 放行条件。
