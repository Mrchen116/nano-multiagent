# bugfix-1056-codex-cross-platform-runtime-verify: 允许 Windows 与 Linux 在存在全局 AGENTS.md 时直接执行 Codex 只读连通性探测

## Relations

- Related: `feat-932-cli-main-agent-runtimes`, `feat-948-cli-main-parity`

## 原始报告

跨平台审查发现 `packages/cli-runtime/src/drivers/drivers.ts:199-215` 在 Codex 主引擎连通性探测（`options.verification: true`，由 `verifyCliReply` 发起）中，只要检测到 `~/.codex/AGENTS.md` 或 `AGENTS.override.md` 存在且当前系统不是具备 `/usr/bin/sandbox-exec` 的 macOS（例如 Windows 或 Linux），便在启动前直接抛出 `{ code: 'unsupported' }`（`Cannot isolate global Codex instructions`），导致 Windows 与 Linux 上凡配置了全局 `~/.codex/AGENTS.md` 的用户无法完成真实的 Codex 登录态与模型连通性验证，只能降级为“无法验证，是否强制保存”。

产品决策记录（`CLI-10` Product Decision #1）：
- 用户原话：`"第一个决策，我没理解为啥要临时建，探测本身不就发个“hi”之类的吗，本身不会对agents.md造成影响吧"` -> 拍板选择 **`"选项1"`**：
  - 在 Windows 与 Linux（或任何缺少 `/usr/bin/sandbox-exec` 的环境）不再因存在 `~/.codex/AGENTS.md` 或 `AGENTS.override.md` 而抛出 `{ code: 'unsupported' }`，直接复用现有的只读、无工具、禁用全部 MCP、`ephemeral: true` 的探测会话配置启动 `codex app-server --listen stdio://` 完成真实回复验证；
  - 在 macOS（`darwin` 且存在 `/usr/bin/sandbox-exec`）保留原有的 `sandbox-exec` 屏蔽读取全局 `AGENTS.md` / `AGENTS.override.md` 优化；
  - 保留 `verify-reply.ts:50` 对旧版缺少 `config/read` RPC（`drivers.ts:456` 返回 `-32601`）抛出 `{ code: 'unsupported' }` 的兜底语义。

Platform-Parity-Exempt: Backend-only @nano/cli-runtime Codex verification launch behavior on Windows and Linux; no client protocol, contract, or UI surface changes.

## 现象 / 复现

- 在 Windows 或 Linux 节点上，只要用户本机 `~/.codex/AGENTS.md`（或 `AGENTS.override.md`）存在，在设置页选择或切换 Codex 主引擎触发连通性测试（`node.runtime.verify` -> `verifyCliReply`）时，节点根本不会启动 Codex 验证登录与模型可用性，而是立即返回 `unsupported`（界面提示无法隔离验证并要求强制跳过）。

## 根因

- **原始设计意图与不变量**：`verifyCliReply` 通过一次性临时空目录、`ephemeral: true`、`sandbox: 'read-only'`、`approvalPolicy: 'never'`、`baseInstructions` / `developerInstructions` 强制仅回复 `READY`、以及通过 `config/read` 显式禁用全部本地 MCP 服务器与全部内置工具/插件/记忆/网页搜索（`drivers.ts:451-474`），确保探测过程不写文件、不调工具、不修改任何用户配置或全局 `AGENTS.md`。
- **缺陷原因**：早期实现为了防止超长或特殊全局 `~/.codex/AGENTS.md` 干扰 `READY` 简短回复，在 macOS 上引入了 `/usr/bin/sandbox-exec` 拦截读取这两个文件的额外加固，但对非 `darwin` 平台采取了过度保守的直接报错 `{ code: 'unsupported' }`，误伤了所有拥有 `~/.codex/AGENTS.md` 的 Windows 与 Linux 用户。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| `code-review`（`@pr-reviewer-ui`） | 1. Windows 与 Linux（及无 `/usr/bin/sandbox-exec` 环境）在存在 `AGENTS.md` / `AGENTS.override.md` 时，是否不再抛出 `unsupported` 而是直接以完整只读/无工具/禁用 MCP/`ephemeral: true` 配置完成 Codex 连通性探测，且不触碰原 `AGENTS*.md` 文件？<br>2. macOS 具备 `/usr/bin/sandbox-exec` 时是否仍保留 `sandbox-exec` 屏蔽读取优化，且 `verify-reply.ts:50` 对旧版 Codex `config/read` `-32601` 的 `unsupported` 映射保持完好？<br>3. 修改后的 `main-engine-recovery.test.ts` 与在途 PR #833（`unit/bugfix-1052-cli-runtime-degraded-reap-workers-and-rrule`）执行 `git merge-tree --write-tree` 是否零冲突？ | `change-code-review` | `packages/cli-runtime/tests/main-engine-recovery.test.ts`、全量 `@nano/cli-runtime` 单测与 `typecheck`、契约单测及 `git merge-tree --write-tree` 校验 |

**关键旅程录屏**: 不录：纯后端 `@nano/cli-runtime` Codex 探测子进程启动参数跨平台修复，无界面改动。

## 修复

- **`packages/cli-runtime/src/drivers/drivers.ts`**：
  - 抽离并导出 `resolveCodexVerificationLaunch(executable, runtimeEnv, host)`：仅在 `platform === 'darwin'` 且存在 `/usr/bin/sandbox-exec`、同时 `CODEX_HOME`（或 `~/.codex`）下存在 `AGENTS.md` / `AGENTS.override.md` 时使用 `sandbox-exec` 包装屏蔽这两个文件的读取；在 Windows、Linux 或缺少 `sandbox-exec` 的主机上不再抛 `{ code: 'unsupported' }`，直接返回 `{ executable, args: ['app-server', '--listen', 'stdio://'] }`，交由后续 `config/read` 与 `thread/start` 的只读/无工具/禁用 MCP/`ephemeral: true` 配置完成真实探测。
  - 保留 `drivers.ts` 中 `config/read` 返回 `-32601` 时抛 `{ code: 'unsupported' }` 以及 `verify-reply.ts:50` 的错误映射不变。
- **`packages/cli-runtime/tests/main-engine-recovery.test.ts`**：
  - 更新全局 Codex 指令探测测试：同时在任意宿主操作系统上验证 `resolveCodexVerificationLaunch` 的 `darwin`（含/不含 `sandbox-exec`、含/不含 `AGENTS.md`）与 `win32`/`linux` 直连参数分支，并通过端到端 `f.verify()` 子进程同时验证 macOS `sandbox-exec` 路径与非 `darwin` 直连只读/禁用 MCP/无工具探测路径。

## 验证

- `pnpm --filter @nano/cli-runtime build && pnpm --filter @nano/cli-runtime typecheck`：通过（0 错误）。
- `pnpm exec vitest run --maxWorkers=2 packages/cli-runtime/tests`：20 个测试文件全部通过（含 `main-engine-recovery.test.ts` 38/38 通过）。
- `NANO_TEST_BASE_REF=origin/develop pytest -q tests/contract/test_runtime_dependency_contract.py tests/contract/test_test_naming_and_size_contract.py`：18 passed。
- `git merge-tree --write-tree unit/bugfix-1052-cli-runtime-degraded-reap-workers-and-rrule HEAD`：退出码 0（零冲突）。
- `python3 scripts/check_platform_parity.py --base-ref origin/develop --head-ref unit/bugfix-1056-codex-cross-platform-runtime-verify` 与 `./scripts/docs-check`：通过。
