# Review: `feat-1135-agent-settings-save-experience`

## 范围与版本

- `validated_at`: `c3e50156d`
- `effective_through`: `c3e50156d`
- 分支：`unit/feat-1135-agent-settings-save-experience`（含 Round 4/5 队列与收敛修复，已通过独立代码审查 `Pass`）
- 关联文档：`spec.md`、`prototype.html`、`design.md`、`design-review.md`（Gate 2 `Approved`）
- 整体结论: pass

## 审查结果

| 能力 | 范围 | 判断 | 关键证据 |
|---|---|---|---|
| `change-code-review` | 跨包契约、PA/Node/IM 服务端异步快返与收敛、Web/Desktop 前端与 iOS 原生实现 | pass | 独立代码审查 Round 1 发现 3 Critical / 4 Important / 2 Minor，全部修复并复测后于 Round 2 通过（`pass`）；同步 `origin/develop` 后重跑契约生成 `--check`、跨包依赖边界 `pytest tests/contract/test_runtime_dependency_contract.py`（16/16）、后端 103/103、前端 459/459 全绿 |
| `frontend-experience-review` | Web/Desktop 与 iOS 能力管理页、顶部/侧栏布局稳定性、macOS 桌面权限分层卡、后台轻提示避让 | pass | Web 生产包 Playwright 验证：`saveBarCountBefore=0`、`dialogCount=0`、`availabilityCount=0`、`shiftDuringPx=0`、`toastBottomGapPx=76`；iOS 原生在真实 `iPhone 17 Pro (iOS 26.4)` 模拟器运行 `AgentSettingsSaveExperienceUITests` 并目检 7 帧实机渲染截图（含发现并修复后台轻提示显示原始 `agent_id` 与多余项数问题，复测截图显示「禅 · Mac mini · 电脑操作已生效」） |
| `product-journey-review` | 忙碌态单开关即时提交 → 快返 `waiting_idle` → 保留目录并进入工具子页 → 无阻断返回切去聊天 → 后台收敛推送结算轻提示 → 返回页确认已生效与权限重新检测 | pass | Web 端通过生产构建 Playwright 全链路验收；iOS 端在隔离环境下以真实 `NanoIM` 客户端 + 真实本地 `apps/im-server` + 模拟 `Mac mini` 节点跑通 `AgentSettingsSaveExperienceUITests` 全 7 步交互验收（`exitCode=0, applyCalls=1, refreshQueries=1, settled=true`）与 `NanoIMTests` 36/36 单元测试；全程未触及日用真机、真实配置或系统权限 |
| `delta-spec-sync` | `docs/specs/im/agents-nodes.md` 与 `design.md` delta-spec 核对 | aligned | `docs/specs/im/agents-nodes.md` 已按最终实现同步能力即时提交、缓存优先 pending 读取、桌面权限分层与 `?refresh=1` 实时探测契约，`scripts/docs_check.py` 通过 |

## 实跑验证清单

1. **共享契约与代码生成校验**：
   - `./node_modules/.bin/tsx scripts/generate-client-contracts.ts --check` → exit 0
   - `./node_modules/.bin/tsx scripts/generate-desktop-http.ts --check` → exit 0
   - `./node_modules/.bin/tsx scripts/generate-ios-interactive.ts --check` → exit 0
   - `src/IM/ios/scripts/check-http-transports.py` → exit 0
   - `pytest tests/contract/test_runtime_dependency_contract.py` → **16 passed**
2. **后端（PA / Node / IM Server）类型检查与单测（合入 `origin/develop` 后复跑）**：
   - `./node_modules/.bin/tsc -p packages/product-contracts/tsconfig.json && ./node_modules/.bin/tsc -p packages/personal-assistant/tsconfig.json && ./node_modules/.bin/tsc -p apps/im-server/tsconfig.json` → exit 0
   - `./node_modules/.bin/vitest run packages/personal-assistant/tests/configuration.test.ts apps/node/tests/capabilities.test.ts apps/node/tests/configuration.test.ts apps/im-server/tests/node-rpc.test.ts apps/im-server/tests/control.test.ts apps/im-server/tests/agent-settings.test.ts` → **6 passed (6), 103 passed (103)**
3. **Web / Desktop 前端测试、生产构建与真实浏览器 E2E（合入 `origin/develop` 后复跑）**：
   - `cd src/IM/frontend && ./node_modules/.bin/vitest run src/features/settings/agents/ src/app/shell/app-shell.test.tsx src/i18n/i18n.test.ts` → **43 passed (43), 459 passed (459)**
   - 真实 Playwright E2E（隔离本地 HTTP + WS 服务加载生产构建 `src/IM/frontend/dist/`，`desktop_permissions: { platform: "darwin", available: true, accessibility: false, screen_recording: true }`）：`ok: true`, `saveBarCountBefore: 0`, `dialogCount: 0`, `availabilityCount: 0`, `shiftDuringPx: 0`, `refreshCalls: 1`, `toastTopPx: 68`, `toastBottomGapPx: 714`（浮层位于顶栏下方、远离底部输入区）；双场景实测并截图确认：
     - 缺权限态 `computer_use` 后台结算呈现琥珀提示「`禅 已允许「电脑操作」` / `还需在 MacBook-Air 上为 CuaDriver 开启系统权限（辅助功能）`」（明确区分已允许与系统权限就绪，且仅在需用户赴该电脑处理时指明电脑名）；
     - 普通能力（`Dreaming · 自动整理记忆`）后台结算呈现绿色提示「`禅 的「Dreaming · 自动整理记忆」已生效`」（不含设备名）。
4. **iOS 原生单元测试、契约投影与真实模拟器交互验收**：
   - `xcodebuild ... -scheme NanoIM -destination 'platform=iOS Simulator,id=1CE31893-672F-495A-B2B5-3ACF39A7A257' -only-testing:NanoIMTests/AgentContractsTests -only-testing:NanoIMTests/CapabilitySelectionTests -only-testing:NanoIMTests/AgentStatusParityTests test` → **`** TEST SUCCEEDED **`（36/36 passed）**
   - `./node_modules/.bin/tsx src/IM/ios/scripts/tests/native-http-projections.ts` → **passed**
   - 真实 iOS 模拟器端到端交互验收（`iPhone 17 Pro / iOS 26.4` 模拟器运行 `NanoIMJourney` scheme 下 `NanoIMUITests/AgentSettingsSaveExperienceUITests/testImmediateCapabilityWaitingIdleAndSettlementJourney`）：
     - **真实执行部分**：真实编译运行的 `NanoIM` iOS 客户端点击操作、真实导航栈与 SwiftUI 状态流转、真实本地隔离 `apps/im-server`（独立临时 SQLite 与 HTTP/WS 服务）。
     - **模拟数据部分**：隔离 IM 背后的在线节点 `mac-mini-sim` 由测试夹具合成，按序模拟 `agent.config.apply` 快返 `pending (reason: "waiting_idle")`、后台发送 `agent.config.apply.result (applied)`、以及 `desktop_permissions.accessibility` 从 `false` 变为 `true`。
     - **实测结果**：`** TEST SUCCEEDED **`（58.518s，`applyCalls=2, catalogCalls=3, refreshQueries=1, settled=true`）。已实测并截图确认：
       1. 能力页初始加载无底部「保存」栏，工具（13/14）、技能（2/2）目录正常展示；
       2. 点击开启「电脑操作」无二次确认弹窗，立即出现行内 `等待生效 · 当前回复结束后生效，可先离开`；
       3. **等待期间工具/技能目录保持完整（14/14、3/3，未出现「目录未就绪」/ `Catalog unavailable`）**，且可在等待期直接进入「工具」子页查看全部 14 项工具并返回；
       4. **等待期间可直接点返回离开能力页（无未保存弹窗阻断）并切到「聊天」页**；
       5. **缺系统权限时的后台结算提示**：`computer_use` 后台结算经真实 WebSocket 推送 `agent.config.updated` 后，聊天页底栏上方（不遮挡顶栏「新建聊天」按钮、搜索栏与底部 TabBar，`frame.intersects` 均为 `false`）弹出琥珀色提示「`禅 · 已允许电脑操作` / `还需在 Mac mini 上为 CuaDriver 开启系统权限（辅助功能）`」，不把已允许混淆为本机权限已就绪；
       6. 返回能力页确认开关已落稳开启，分层展示「本机桌面权限」缺项卡（指名 `Mac mini` 与 `CuaDriver` 辅助功能）；点击「重新检测」发出真实 `GET /im/v1/agents/sim%2Dzen/settings?refresh=1` 后刷新为绿色「本机桌面权限已就绪」；
       7. **普通能力成功提示去设备名**：随后开启「自动整理记忆」进入 `waiting_idle` 并返回聊天页结算，底栏上方弹出绿色提示「`禅 · 记忆整理已生效`」，断言整条提示不含 `Mac mini` 设备名且不与主要操作重叠。
   - 同步在 `iPhone 17 Pro / iOS 26.4` 模拟器复跑 CI 同款 `LocalFirstLaunchUITests/testTeamSearchCreationAndPreferences`（`contract-server.ts` 驱动真实隔离 IM）→ **`** TEST SUCCEEDED **`**（`NanoIMJourney + IM: search, Codex creation, failed save, retry and owner consent on/off passed`）。

## 问题与关闭

Round 1 独立代码审查提出 3 项 Critical、4 项 Important、2 项 Minor，全部关闭并通过 Round 2 复审（`pass`）；后续补充 iOS 模拟器真实交互验收与远端 CI 核验时额外发现并修复 4 项问题：

- **CI-1（`Session.swift` 802 行超 800 行源码门禁）**：将纯 HTTP 错误解包职责拆出为 `src/IM/ios/NanoIM/Client/SessionErrorDecoding.swift`，`scripts/check_source_size.py` 通过（阻断 0 份）。
- **CI-2（`apps/node/src/main.ts` 未登记 websocket 传输）**：将 `agent.config.apply.result` 上报收口至既有 websocket 所有者 `apps/node/src/relay-session.ts`（`reportConfigApplyResult`），跨边界契约门禁 `inventory:contracts` 零错误通过。
- **CI-3（新建助手触发多余 `agent.config.updated` 轻提示且 `xmark` 标签与弹窗「Close」冲突）**：`apps/im-server/src/control.ts` 仅对非 `create` 操作广播 `agent.config.updated`；iOS 顶层提示关闭按钮添加独立可访问性标签 `关闭提示 / Dismiss notice`，且 `AgentConfigView` 全部入口抑制本页自回声。
- **CI-4（同步 `save()` 遭遇 `agent_busy` 时被后台 WS 刷新清空 `self.error`）**：`AgentConfigView.swift` 在无在途待生效操作时忽略同步拒绝带来的 WS 刷新，并对后台刷新传入 `preserveError: true`，避免擦除同步保存错误；修复后本地模拟器和 `apps/im-server` 单测均通过。

- **C1（macOS `desktop_permissions` 状态反转与守护进程不可用）**：Web 与 iOS 改为独立判断 `accessibility === false` / `screen_recording === false`，明确区分 `available === false`（CuaDriver 服务未就绪）为琥珀警告态，并统一指名 `CuaDriver`。
- **C2（后台 `rejected` 或 `reason: "applying"` 导致前端假锁定）**：Web 与 iOS 统一追踪 `waiting_idle` 与 `applying` 两类在途态，后台 `rejected` 或 `profile_version` 未推进时解除锁定、回退草稿并原位提示失败原因。
- **C3（`gateway.ts` Channel A 与正常回复竞态）**：新增 `lastLateReplyRequestId` 严格限定仅迟到回复触发 `scheduleSettledConfigApply`，消除与正常同步回复的竞态。
- **I4（冷缓存 pending 读取描述对齐）**：`design.md` 与 `docs/specs/im/agents-nodes.md` 已与缓存优先 + 快照回退 + `?refresh=1` 实时探测的实现精确对齐。
- **I5（iOS Tools/Skills 子页状态与后台结算轻提示）**：补齐子页基于 `pendingOperation` 的状态推导、`ActiveAgentConfigScreen` 活跃页防回声守卫与 `RootTabs` 顶部非阻塞结算轻提示；并在模拟器截图验收中进一步优化名称缓存与特性摘要，使其与 Web 一致显示友好助手名与特性名。
- **I6（重复挂载状态广播订阅）**：`agent-config-toast-host.tsx` 改为仅直接订阅 `agent.config.updated`。
- **I7（`localCapBusy` 期间切 tab 重置乐观开关）**：`agent-detail-page.tsx` 切 tab 时保护进行中的能力乐观态。
- **M8 / M9**：`packages/personal-assistant/src/configuration.ts` 同步预占 `executing` 并让 `recover()` 禁用快返；`commitCapabilityChange` 早退时回退乐观草稿字段。

## Round 4 真机实测体验修订（消除同页卡片闪动与排队锁死）

- 针对用户真实试用反馈（切换「电脑操作」时同页其他能力卡片短暂变灰并闪出「等待当前更改生效后可继续调整」），将 Web/Desktop 与 iOS 统一升级为「系统排队、不让用户排队」模型：
  - **去掉同页兄弟卡片锁定与提示行**：删除 `lockedBySibling` / `waitCurrentChange` 逻辑与文案；同页其他互不依赖的能力开关全程保持可点击、不变灰、不加字、不挪位。
  - **每助手后台 FIFO 队列（Web `agent-capability-queue-store.ts` + iOS `capQueue`）**：连续快速拨动多个互不依赖开关（如先开「电脑操作」、40ms 后紧接着关「自动整理记忆」）由系统按序串行提交；即使离开去聊天也能在后台自动继续排空。
  - **安静快提交 + 零闪动收敛**：常规快速生效（`< 1500ms`）不闪「生效中」或「✓ 已生效」；修复真实节点下 `onConfirmed` 清空 `pendingOperation` 后短时丢失 `liveCapabilities` 导致的 47px 顶部横幅闪动与短暂只读，以及 `serverPendingOp (reason: "applying")` 穿透本地安静窗口的问题；仅真实 `waiting_idle`、`verifying`（网络断连后主动核对而非误报失败）或单项 `error`（仅回退该项并给 `重试/取消`）在对应项原位提示。
- **验证证据**：
  - Web 前端单测（含新增 `agent-capability-queue.test.tsx`）与 `tsc -b && vite build` 全绿；`dist/assets/` 确认零残留「等待当前更改」文案。
  - iOS `NanoIM` 模拟器编译 `** BUILD SUCCEEDED **`。
  - 真实隔离模型与节点端到端实测（真实 IM + 真实 Node/DSH + 真实模型 `codexOAuth:gpt-6.2-sol`，15ms 采样无头 Playwright 连续拨动「电脑操作」→40ms→「自动整理记忆」及连续恢复）：`real_llm_reply="936新版联调就绪"`、`Tool errors: 0`、`sawLockoutText=false`、`sawSiblingDisabled=false`、`sawApplyingOrDonePill=false`、`maxDreamingShiftPx=0.5`、两次连续切换均真实落盘（`v20` / `v22`）。
  - 仓库门禁：`check_source_size.py`（阻断 0 份）、`check_platform_parity.py`、`docs_check.py`、`tests/contract/test_test_naming_and_size_contract.py` & `test_runtime_dependency_contract.py`（18 passed）全绿。

## Round 5 独立增量复审与队列可靠性闭环（`c3e50156d`）

- 针对 Round 4（`35ac2e9ef` + `d5b80726d`）补做独立增量代码审查，发现并闭环以下 Web 与 iOS 队列缺陷，复审结论 **`Pass`**（0 Blocking / 0 Important）：
  1. **消除非本项 `503 config_apply_pending` 无限重试风暴（Web & iOS）**：`agent-capability-queue-store.ts` 与 `AgentCapabilityQueueStore.swift` 新增 `blockedByForeignPending` 锁，遇到他项挂起时暂停排空（仅 1 次 `PATCH`），待服务端清除 `pending_operation` 后自动恢复。
  2. **iOS 队列升格为应用级后台 Store**：抽出 `AgentCapabilityQueueStore.swift`（`AgentConfigView.swift` 净缩减约 99 行），离开设置页去聊天时经 `viewToken` 隔离卸载回调但保留队列与后台排空；`NanoIMApp.swift` 在 `agent.config.updated` 与 `chat.connection == .online` 自动重连/回前台时触发后台核对与继续排空，并在 `clearChat()` 登出/切号时调用 `resetAll()`。
  3. **单调 `profile_version` 保护与准确 `.verifying` / `.waitingIdle` 核对（Web & iOS）**：双端对在途队列和后台提交实施单调基线保护（不破坏新开页面的独立初始化，并忽略严格旧版本快照防止误杀 `waiting_idle`）；iOS `.verifying` 现正确在 `pending_operation != nil` 时转为 `.waitingIdle`，并统一使用 `effectiveFeatures` / `effectiveSelectedTools` / `isComputerUseSkillActive` 核对默认开启特性；双端 `waiting_idle` 收敛均严格校验 `configMatchesItem`，不再因无关版本递增误判生效。
  4. **其他收口**：补齐 `use-agent-settings-state.ts` 的 `query.isFetching` 依赖、Web `AgentConfigToastHost` 断连恢复 `onRecovery` 与去重请求、Web `onConfirmed` 取消在途查询、iOS `changeCapabilities` 关闭能力前 `GET /capability-usage` 串行化与离页取消，以及同项二次切换收敛后清理残留 `error` 徽标。
- **验证证据（`@ c3e50156d`）**：
  - Web 前端全量设置测试 `vitest run src/features/settings/agents/ src/app/shell/app-shell.test.tsx src/i18n/i18n.test.ts`（46 个测试文件，含新增 `agent-capability-queue-resilience.test.ts` 3/3）全部通过，`tsc -b && vite build` 通过。
  - iOS 真实模拟器（`iPhone 17 Pro / iOS 26.4`）`xcodebuild test`：`AgentCapabilityQueueStoreTests`（4/4，覆盖他项 503 暂停恢复、离页后台排空、`.verifying -> .waitingIdle` 与默认开启特性核对、堆叠视图 `viewToken` 保护及旧版本快照忽略）、`AgentContractsTests`、`CapabilitySelectionTests`、`AgentStatusParityTests` 共 **40/40 passed**（`** TEST SUCCEEDED **`）。
  - 仓库门禁：`check_source_size.py --base origin/develop`（阻断 0 份）、`check-http-transports.py`、`check_platform_parity.py --base-ref origin/develop`、`docs_check.py`、`check_change_unit_archived.py` 与 `GITHUB_BASE_REF=develop pytest tests/contract/{test_test_naming_and_size_contract,test_runtime_dependency_contract}.py`（18/18）全部通过。

## 流程收口

- 归档路径：`docs/changes/archive/feat-1135-agent-settings-save-experience/`
- 开放问题: 无
