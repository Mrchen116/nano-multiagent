# bugfix-1189: 修复 ACP 模型目录代际覆盖、Windows `.cmd`/MCP 入口与环境遮蔽、Browser 锁及后台弹窗问题 — 审查记录

- **Change Unit**: `bugfix-1189-windows-cli-mcp-and-worker-catalog` (Bugfix lite)
- **Executed Base**: `1c536de853a2cde84e5493cbd73b8b78c0ddcceb`
- **Pre-Fix Reviewed HEAD**: `39d59947876037567f3d8977d289770079043d3d`
- **Reviewed HEAD (`validated_at`)**: `9bd60bc49ac714ad968092f024605df7db63e1ee`
- **Reviewer**: Independent Code Reviewer (`change-code-review`, subagent `b0ff4a29-fa9d-4e24-bda3-7aa05cbbe1ed`)
- **Overall Verdict**: `Approved`

## 审查结果表

| 维度 | 判断 | 依据 |
|---|---|---|
| ACP 模型目录指纹与代际围栏（`worker-models.ts`、`manager.ts`、`runtime-notification.ts`） | pass | 按 `(runtime, fingerprint)` 单飞、`ensureAuthProbed` 后重载 `acpLaunches`、单调 `customGeneration` 配合 `loadAcpLaunches()` 校验及 `observe()` 指纹核验，彻底消除旧配置覆写新配置与 `removeRuntime()` 复活竞态 |
| Windows `.cmd` 解析、尾部 `\` 转义与探测错误分类 | pass | `findWindowsWorker` 先命中 `.exe`/`.cmd`/`.bat`，`buildSafeWindowsBatchSpawn` 双倍转义尾部 `\`，`probeAcpV1Models`/`refresh`/`probeAcpWorkerDraft` 统一归类同步抛错为 `handshake_failed` |
| 独立 MCP 入口、环境变量与孙进程树回收 | pass | `report-bridge.ts` 与 `host-mcp-stdio.ts` 保持零运行时相对依赖并改用 `realpathSync.native`；18 个 Windows 默认继承键全部大写归一；`closeMcpClientAndTree` 在 `win32` 先杀进程树再 `client.close()` |
| Browser 锁容忍、签名、凭据库与 Node 宿主 | pass | `browser-connection.ts`/`browser.ts`、`signature.ts`/`verify-reply.ts`/`host-credential-vault.ts`、`release.ts`/`browser-pairing.ts`/`channel-host.ts` 均直指根因且无回归 |
| 依赖边界与类型检查 | pass | 4 个受影响包 build/typecheck 全绿，`check_source_size.py` 0 阻断，`test_runtime_dependency_contract.py` & `test_test_naming_and_size_contract.py` 19/19 通过 |
| 契约 Delta 对齐 | no spec delta | `runtime.workers.models.observed` 仅新增可选内部 RPC 字段 `configFingerprint`，无外部协议或用户侧行为契约破坏 |

## 审查发现处置

- `[HIGH][F1]` `packages/cli-runtime/src/credentials/host-dynamic-mcp.ts:144-153`：`closeMcpClientAndTree` 在 `client.close()` 之后才调 `terminateRuntimeTree(pid)`，Windows 上 `cmd.exe` 先被杀会导致孙进程脱链且有 PID 复用风险。已在 `9bd60bc49` 改为 `win32` 先执行 `terminateRuntimeTree(pid)` 再 `client.close()` 并补确定性顺序单测，闭环复审确认 **closed**。
- `[HIGH][F2]` `apps/node/src/worker-models.ts:1620-1630`：慢 `refreshA` 穿过 `ensureAuthProbed` 后会用旧指纹覆写 `customGeneration` 导致新 `refreshB` 结果被丢弃，且 `removeRuntime()`/`recordDraftProbe()` 未推进代际。已在 `9bd60bc49` 改为单调数字 `customGeneration` 并在 `ensureAuthProbed` 后重载 `acpLaunches` 校验，补齐慢 auth 抢跑与 `removeRuntime()` 回归测试，闭环复审确认 **closed**。
- `[HIGH][F3]` `report-bridge.ts`、`host-mcp-stdio.ts`、`worker-executable.ts`：`realpathSync` 不展开 Windows 8.3 短路径且未测真实入口守卫。已在 `9bd60bc49` 删除未用副本、改用 `realpathSync.native` + `\\?\` 剥离并补齐真实入口与符号链接裸 `node` 进程回归测试，闭环复审确认 **closed**。
- `[LOW][F4]` `packages/cli-runtime/src/credentials/host-dynamic-mcp.ts:64-80`：漏列 `PROGRAMDATA`、`PROGRAMFILES(X86)`、`PROGRAMW6432`。已在 `9bd60bc49` 补齐 18 个全部默认继承键并补单测，闭环复审确认 **closed**。

## 流程收口

- **总评**: `Approved`
- **开放问题**: 无
