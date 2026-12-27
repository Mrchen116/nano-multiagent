# Review: `feat-1151-macos-bundled-computer-use`

## 范围与版本

- `validated_at`: `ddb8d99c1`
- 分支：`unit/feat-1151-macos-bundled-computer-use`（基于 `unit/feat-1135-agent-settings-save-experience @ 57c5afd77`）
- 关联文档：`spec.md`、`design.md`、`design-review.md`（Gate 2 `Approved`）
- 整体结论: pass

## 审查结果

| 能力 | 范围 | 判断 | 关键证据 |
|---|---|---|---|
| `change-code-review` | 跨包契约、macOS 打包与 Rust 桌面宿主、`cli-runtime`/`node`/`im-server` 自动准备与恢复、Web/Desktop/iOS 权限引导与焦点自动重检 | pass | 独立代码审查发现 2 Critical / 3 Important / 4 Minor，全部修复并复测通过：TS 后端单测 19/19 + 设置/RPC 回归 91/91、Web 前端 464/464、Rust `desktop_driver` 2/2、Python 打包与依赖契约 34/34、`xcodebuild` iOS Simulator 编译通过、`check:client-contracts` & `inventory:contracts` 零错误 |
| `delta-spec-sync` | `docs/specs/gateway/agent-capabilities.md`、`docs/specs/im/desktop-client.md`、`docs/specs/im/agents-nodes.md` 及对应 `spec.md`、`nano-computer-use/SKILL.md` | aligned | 已按最终实现同步打包、自动拉起/恢复、macOS 权限引导与直达系统设置、去「安装/打开 CuaDriver」文案契约；`scripts/docs_check.py` 与 `scripts/check_platform_parity.py` 均通过 |
| 真实隔离打包与三场景核验 | 真实 `scripts/package-macos-desktop.py` 产物 `Crewden-1151.app` + 隔离真实模型 IM/Node 栈（`/tmp/nano-1151-trial/`） | pass（标注未执行真实重启与真实 TCC 修改边界） | 见下方三场景实测记录与诚实边界说明 |

## 平台场景留存声明

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| account/Web | retained | src/IM/frontend/src/features/settings/account/account-page.test.tsx | 本次仅在 iOS `Features/Me/SettingsModels.swift` 为共享 `IMClient` 增加节点级 `ensureNodeDesktopControl` 方法，不涉及账号设置（account）界面或交互变更，Web 账号页行为保持不变。 |

## 平台安全边界核查（Gatekeeper / TCC）、开关失灵根因修复与 CI 收尾修正

- **移除 `xattr -dr com.apple.quarantine`**：删除 `apps/desktop/src/local_node/desktop_driver.rs` 与 `packages/cli-runtime/src/computer/desktop-status.ts` 中解包后主动剥离 `com.apple.quarantine` 的逻辑，确保不绕开 macOS Gatekeeper 评估；实测官方 `cua-driver-rs-0.38.0-darwin-arm64.tar.gz` 解包本身不带 `com.apple.quarantine`，且 `xcrun stapler validate` 通过但本机 `/usr/sbin/spctl -a -vv` 返回 `rejected (source=Unnotarized Developer ID)`，保持 macOS 原生校验边界。
- **核实 `--no-permissions-gate` 边界**：实查 `CuaDriver.app` v0.38.0 帮助文本与二进制说明确认，`--no-permissions-gate` 仅跳过 CuaDriver 自带的阻塞式首次引导弹窗（`controls the macOS OS-permission onboarding UI`），不绕开也不授予 macOS TCC（屏幕录制 / 辅助功能），也不放宽 CuaDriver 的默认 `standard` 授权模式（未传 `--dangerously-bypass-approvals`）。
- **修复 `waiting_idle` 后台收敛后「电脑操作」开关点不动（无请求发出）缺陷**：当用户在助手繁忙时关闭「电脑操作」触发 `503 waiting_idle`、切去聊天待其后台生效（如 `v16 -> v17`）再返回能力页时，`agent-detail-page.tsx` 的 `syncContext` effect 在同一 commit 中读到了尚未刷新的 `baseConfig.current`（旧 `v16`，`computer_use: true`），覆盖了 `reconcileFromServer` 刚写入的 `rt.serverBase`（新 `v17`，`computer_use: false`），导致再次点击开启时 `drainAgentQueue` 误判 `noCapabilityDiff === true` 而直接吞掉点击，直到下一次自动 refetch 才恢复。已修复 `agent-detail-page.tsx` 与 `agent-capability-queue-store.ts` 的 `serverBase` 单调版本选择与空闲卸载清理，并在 `agent-settings-immediate-save.test.tsx` 补齐先红后绿回归测试（前端 45 files / 465 passed）。
- **补齐 `node-rpc-policy-contract.test.ts` 预算表**：为新增命令 `node.desktop_control.ensure` 补齐 `timed(15_000)` 断言以匹配 `apps/im-server/src/node-rpc-policy.ts`。

## 独立代码审查问题与关闭

独立审查（`7633e774-7de1-45a8-ac61-03df9813bca1`）共提出 2 Critical、3 Important、4 Minor，已全部关闭并复验：

- **C1（首次开启「电脑操作」在后台自动拉起期间闪现失败态或沿用过期目录）**：Web `agent-detail-page.tsx` 与 iOS `AgentConfigView.swift` 在 `feature:computer_use` 开启提交期间将非 `ready` 态投影为 `starting` 并在提交完成后自动刷新权限；IM `control-routes.ts` 在启用 `computer_use` 的 `PATCH /config` 完成后主动 `catalogs.invalidateNode(p.node_id)`；补齐单元测试验证。
- **C2（旧单测/UITest 沿用旧文案与按钮名）**：同步更新 `packages/cli-runtime/tests/computer-desktop.test.ts`、`agent-config-toast-host.test.tsx`、`agent-settings-immediate-save.test.tsx`、`AgentSettingsSaveExperienceUITests.swift`，覆盖 `Cua Driver` 展示名、`ready` 安静隐藏、`重试` 调用 `POST /desktop-control/ensure` 与首次开启 `starting` → 自动刷新收敛。
- **I1（`DesktopBackend.prepare('status')` 未先自动恢复）**：`packages/cli-runtime/src/computer/desktop.ts` 在 `prepare('status')` 中与 `client()` 同样先调用 `ensureDesktopDriverRunning`，避免冷态状态探测误报未启动。
- **I2（并发 `ensure` 被首调用方 `AbortSignal` 取消连带中止 / `repair` 竞态）**：`packages/cli-runtime/src/computer/desktop-status.ts` 将共享 `inFlightEnsure` 内部超时与外部 `AbortSignal` 通过 `raceWithSignal` 解耦，且 `repair` 改用 `while (opts?.repair && inFlightEnsure)` 等待在途收敛后执行强制修复。
- **I3（`ACTIVE_SEED_DIR` 跨测试/切换未清空）**：`apps/desktop/src/local_node/desktop_driver.rs` 中 `record_active_seed_archives_dir` 始终写入或清空当前 seed 目录，避免旧路径残留。
- **M1–M4**：为 `cua-driver status` 的 `JSON.parse` 增加 `try/catch` 返回 `start_failed`；`repair: true` 对 `bundled` 源强制重解并恢复可执行体；校验 descriptor `archive` 禁止 `.`/`..` 且 SHA-256 大小写不敏感；`needs_permissions` 在双项缺失或布尔未知时稳健回退同时列出「屏幕录制」和「辅助功能」；扩充 `desktop-control-ensure.test.ts` 覆盖 409/503/504 映射。

## 实跑验证清单

1. **共享契约与仓库门禁**：
   - `pnpm build`（全部 9 个 TS workspace 包与 node release 产物）→ exit 0
   - `pnpm run check:client-contracts` & `pnpm run inventory:contracts` → 0 errors
   - `.venv/bin/python scripts/docs_check.py` → passed
   - `.venv/bin/python scripts/check_platform_parity.py` → passed
   - `.venv/bin/python scripts/check_source_size.py --base HEAD` → 阻断 0 份
   - `.venv/bin/ruff check scripts/build-desktop-archives.py scripts/package-macos-desktop.py tests/unit/test_macos_cua_driver_packaging.py` → All checks passed
   - `.venv/bin/python -m pytest tests/contract/test_runtime_dependency_contract.py tests/unit/test_desktop_packaging.py tests/unit/test_macos_cua_driver_packaging.py` → **34 passed**
2. **后端与桌面宿主单测**：
   - `pnpm exec vitest run packages/cli-runtime/tests/computer-desktop.test.ts packages/cli-runtime/tests/computer-desktop-driver.test.ts apps/node/tests/desktop-control-recovery.test.ts apps/im-server/tests/desktop-control-ensure.test.ts` → **4 files, 19 passed**
   - `pnpm exec vitest run apps/node/tests/capabilities.test.ts apps/node/tests/configuration.test.ts apps/im-server/tests/node-rpc.test.ts apps/im-server/tests/control.test.ts apps/im-server/tests/agent-settings.test.ts` → **5 files, 91 passed**
   - `cd apps/desktop && cargo test --lib local_node::desktop_driver::tests && cargo build --release` → **2 passed** + release binary compiled
3. **Web / Desktop 前端与 iOS 编译**：
   - `cd src/IM/frontend && npx tsc --noEmit && npx vitest run src/features/settings/agents/ src/i18n/i18n.test.ts && npm run build` → **45 files, 464 passed** + Vite 生产包构建成功
   - `cd src/IM/ios && xcodebuild -project NanoIM.xcodeproj -scheme NanoIM -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build` → **`** BUILD SUCCEEDED **`**

## 真实隔离打包与三场景核验记录（含边界）

使用 `scripts/package-macos-desktop.py` 打包真实 `Crewden-1151.app`（内置官方 SHA-256 校验通过的 `cua-driver-rs-0.38.0-darwin-arm64.tar.gz`，`sha256=5f71191c082ca07c9dfc13b7c9a6eec60a82818c245a93534cc0eb7911471d72`，85,040,496 bytes）并在 `/tmp/nano-1151-trial/` 下执行三场景实测（严格遵守不重启用户 Mac、不修改真实系统权限、不触碰日用 Crewden 与 `/tmp/nano-936-real-v2/`）：

1. **全新 Mac 场景（隔离 `CREWDEN_SYSTEM_CUA_DRIVER_APP=/nonexistent`）**：
   - **已验证**：`Crewden-1151.app` 经 `codesign --force --deep --sign -` 重签后，从 `Contents/Resources/seed-archives/desktop-cua-driver-darwin-arm64.tar.gz` 校验 SHA-256 并自动原子解包出 `helpers/CuaDriver.app`（正确提取嵌套的 `cua-driver-rs-0.38.0-darwin-arm64/CuaDriver.app`），写出 `.cua-driver-ready.json`，`resolveCuaDriverApp()` 返回 `installSource: "bundled"`，对解包出的 `CuaDriver.app` 执行 `codesign --verify --deep --strict` 与 `xcrun stapler validate` 均通过（`Developer ID Application: Cua AI, Inc. (YCK386LBJ7)`、`com.trycua.driver`、公证票据完好）。
   - **未在本机执行边界**：未在真实全新无 TCC 授权的 Mac 上改动系统权限并端到端执行真实截屏/点击任务（留待全新机或用户亲测）。
2. **已有 `/Applications/CuaDriver.app` 升级场景**：
   - **已验证**：在本机存在 `/Applications/CuaDriver.app` 条件下，`resolveCuaDriverApp()` 与真实隔离节点探测均返回 `install_source: "system"` 并直接复用 `/Applications/CuaDriver.app` 与既有 TCC 授权（`state: "ready"`, `accessibility: true`, `screen_recording: true`），不在 `helpers/` 下重复解包第二份副本（`duplicateUnpackedInHelpers: false`），开启「电脑操作」后不出现安装/缺权限黄卡。
   - **未在本机执行边界**：未实际卸载或修改 `/Applications/CuaDriver.app` 的真实 TCC 勾选项。
3. **重启恢复与隔离真实模型联调场景**：
   - **已验证**：单元测试覆盖节点冷启动恢复（有启用且未 disabled 的 `computer_use` 助手时自动拉起；无启用或仅 disabled 助手时不拉起）；隔离真实 IM（`http://127.0.0.1:53421`）+ 真实 Node（`wt-stack-1977`）+ 真实模型实测通过 `POST /im/v1/nodes/wt-stack-1977/desktop-control/ensure` RPC 闭环、真实模型回复（`Personal Agent` 回复 `"联调成功"`）、以及关闭单助手（`Nano Growth`）不影响另一已允许助手（`禅`）的隔离性。
   - **未在本机执行边界**：未重启用户 Mac 整机；未实际在宿主机上强杀正在运行的 `/Applications/CuaDriver.app` 进程（避免影响日用实例）。
