# Review: `feat-1135-agent-settings-save-experience`

## 范围与版本

- `validated_at`: `ef776d164`
- 分支：`unit/feat-1135-agent-settings-save-experience`（基线 `origin/develop @ 19c5d8090`）
- 关联文档：`spec.md`、`prototype.html`、`design.md`、`design-review.md`（Gate 2 `Approved`）
- 整体结论: pass

## 审查结果

| 能力 | 范围 | 判断 | 关键证据 |
|---|---|---|---|
| `change-code-review` | 跨包契约、PA/Node/IM 服务端异步快返与收敛、Web/Desktop 前端与 iOS 原生实现 | pass | 独立代码审查 Round 1 发现 3 Critical / 4 Important / 2 Minor，全部修复并复测后于 Round 2 通过（`pass`）；跨包依赖边界 `pytest tests/contract/test_runtime_dependency_contract.py` 全绿；生成契约 `--check` 全部通过 |
| `frontend-experience-review` | Web/Desktop 能力管理页、顶部/侧栏布局稳定性、macOS 桌面权限分层卡、后台轻提示避让及 iOS 对应界面 | pass | 真实生产包 Playwright 验证：`saveBarCountBefore=0`、`dialogCount=0`、`availabilityCount=0`、`shiftDuringPx=0`、`toastBottomGapPx=76`（非遮挡、无底部整页保存栏、无二次确认弹窗、无垂直跳动、文案采用结果导向且桌面权限指名 `CuaDriver`）；人工目检 `waiting_idle` / `chat_toast` / `settled` 三帧实渲染截图均达标 |
| `product-journey-review` | 忙碌态单开关即时提交 → 快返 `waiting_idle` → 保留目录与权限检测 → 离开切去聊天 → 后台收敛推送结算轻提示 → 返回页确认已生效 | pass | 后端端到端集成测试（`apps/im-server/tests/agent-settings.test.ts`）与真实生产构建 Web E2E（`verify_feat1135_web.mjs`）完整跑通全链路；iOS 端完成 `xcodebuild` Simulator 全量编译与 `native-http-projections.ts` 契约投影校验（注：未在真实 iPhone/Simulator 上跑自动化 UI 交互脚本，已明确记录覆盖边界） |
| `delta-spec-sync` | `docs/specs/im/agents-nodes.md` 与 `design.md` delta-spec 核对 | aligned | `docs/specs/im/agents-nodes.md` 已按最终实现同步能力即时提交、缓存优先 pending 读取、桌面权限分层与 `?refresh=1` 实时探测契约，`scripts/docs_check.py` 通过 |

## 实跑验证清单

1. **共享契约与代码生成校验**：
   - `./node_modules/.bin/tsx scripts/generate-client-contracts.ts --check` → exit 0
   - `./node_modules/.bin/tsx scripts/generate-desktop-http.ts --check` → exit 0
   - `./node_modules/.bin/tsx scripts/generate-ios-interactive.ts --check` → exit 0
2. **后端（PA / Node / IM Server）类型检查与单测**：
   - `./node_modules/.bin/tsc -p packages/personal-assistant/tsconfig.json && ./node_modules/.bin/tsc -p apps/im-server/tsconfig.json` → exit 0
   - `./node_modules/.bin/vitest run packages/personal-assistant/tests/configuration.test.ts apps/node/tests/capabilities.test.ts apps/node/tests/configuration.test.ts apps/im-server/tests/node-rpc.test.ts apps/im-server/tests/control.test.ts apps/im-server/tests/agent-settings.test.ts` → **6 passed (6), 103 passed (103)**
3. **Web / Desktop 前端测试、生产构建与真实浏览器 E2E**：
   - `cd src/IM/frontend && ./node_modules/.bin/vitest run src/features/settings/agents/ src/app/shell/app-shell.test.tsx src/i18n/i18n.test.ts && npm run build` → **43 passed (43), 459 passed (459)**，Vite build 成功
   - 真实 Playwright E2E（隔离本地 HTTP + WS 服务，加载生产构建 `src/IM/frontend/dist/`，`desktop_permissions: { platform: "darwin", available: true, accessibility: false, screen_recording: true }`）：
     - `ok: true`
     - `saveBarCountBefore: 0`（能力管理页无底部整页保存栏）
     - `dialogCount: 0`（开启 `computer_use` 无二次确认弹窗）
     - `availabilityCount: 0`（`waiting_idle` 期间工具与技能目录保持完整，不出现不可用态）
     - `shiftDuringPx: 0`（状态切换与刷新期间零垂直跳动）
     - `refreshCalls: 1`（点击「重新检测」发出 `GET /im/v1/agents/zen-1/settings?refresh=1`）
     - `toastBottomGapPx: 76`（离开后在聊天页收到后台结算轻提示，位于输入框上方不遮挡）
     - `isCheckedAfter: true`（返回能力页后开关处于已生效开启态）
4. **iOS 原生编译与 HTTP 投影校验**：
   - `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer xcodebuild -project src/IM/ios/NanoIM.xcodeproj -scheme NanoIM -destination 'generic/platform=iOS Simulator' -derivedDataPath /tmp/nano-ios-build-feat-1135 build` → **`** BUILD SUCCEEDED **`**
   - `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer ./node_modules/.bin/tsx src/IM/ios/scripts/tests/native-http-projections.ts` → **Swift HTTP projection, program session and credential fixtures passed**
   - 覆盖边界说明：iOS 侧已通过完整 Swift 编译、`NativeHTTPValidation.js` 与 `GeneratedContracts.swift` 契约投影测试，但未执行 iOS Simulator UI 自动化点击测试。

## 问题与关闭

Round 1 独立代码审查提出 3 项 Critical、4 项 Important、2 项 Minor，全部在 `ef776d164` 关闭并通过 Round 2 复审（`pass`）：

- **C1（macOS `desktop_permissions` 状态反转与守护进程不可用）**：Web 与 iOS 改为独立判断 `accessibility === false` / `screen_recording === false`，明确区分 `available === false`（CuaDriver 服务未就绪）为琥珀警告态，并统一指名 `CuaDriver`。
- **C2（后台 `rejected` 或 `reason: "applying"` 导致前端假锁定）**：Web 与 iOS 统一追踪 `waiting_idle` 与 `applying` 两类在途态，后台 `rejected` 或 `profile_version` 未推进时解除锁定、回退草稿并原位提示失败原因。
- **C3（`gateway.ts` Channel A 与正常回复竞态）**：新增 `lastLateReplyRequestId` 严格限定仅迟到回复触发 `scheduleSettledConfigApply`，消除与正常同步回复的竞态。
- **I4（冷缓存 pending 读取描述对齐）**：`design.md` 与 `docs/specs/im/agents-nodes.md` 已与缓存优先 + 快照回退 + `?refresh=1` 实时探测的实现精确对齐。
- **I5（iOS Tools/Skills 子页状态与后台结算轻提示）**：补齐子页基于 `pendingOperation` 的状态推导、`ActiveAgentConfigScreen` 活跃页防回声守卫与 `RootTabs` 顶部非阻塞结算轻提示。
- **I6（重复挂载状态广播订阅）**：`agent-config-toast-host.tsx` 改为仅直接订阅 `agent.config.updated`。
- **I7（`localCapBusy` 期间切 tab 重置乐观开关）**：`agent-detail-page.tsx` 切 tab 时保护进行中的能力乐观态。
- **M8 / M9**：`packages/personal-assistant/src/configuration.ts` 同步预占 `executing` 并让 `recover()` 禁用快返；`commitCapabilityChange` 早退时回退乐观草稿字段。

## 流程收口

- 归档路径：`docs/changes/archive/feat-1135-agent-settings-save-experience/`
- 开放问题: 无
