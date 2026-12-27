# bugfix-1178: 隔离 iOS 单测语言覆写，消除并发测试中英文串味

## Relations

- Related: `65a5f209f`, `b64782d63` (feat-989)

## 原始报告

> 不管是不是你导致的，如果是CI的问题，也要解决啊
>
> 查清楚了，极大概率是已有的 iOS 测试不稳定，与 #962 的代码改动无关。
>
> 我拿到了 Mini 的真实失败日志：
> - 测试期望：Task · 任务A
> - 实际结果：任务 · 任务A
> 原因很可能是多个测试并行执行时，互相修改了全局语言设置，导致中英文混用。5 个失败断言都与这个问题有关。
>
> 建议独立修复这个测试的语言隔离问题，避免其他 PR 也被误伤。

## 现象 / 复现

- 在 PR #962（`unit/feat-1171-chat-work-capability-ux`，仅修改 Web 前端和文档，零 iOS 改动）的两次 `Mini iOS #962` 运行中均出现单测失败，失败断言集中在 `ComposerTaskLinkTests` 的 `Task · 任务A` vs `任务 · 任务A`（共 5 处中英文混用断言失败）。
- 根本触发条件：`NanoIMTests` 中 Swift Testing（`@Suite` / `@Test`）与 XCTest 并行执行期间，部分测试修改了进程全局的 `UserDefaults.standard["nano.locale"]`，导致同一时间在后台线程运行的 `ComposerTaskLinkTests` 在同一用例内两次调用 `L("任务", "Task")`（一次在 `decodeStoredDraft` / `append` 内，一次在构造 `expectedToken` 时）读到不同语言。

## 根因

1. `src/IM/ios/NanoIM/UI/CommonViews.swift:4-6` 中的 `L(_ zh:, _ en:)` 直接读取进程全局可变状态 `UserDefaults.standard.string(forKey: "nano.locale") ?? "zh"`，缺少任务级/作用域级语言覆盖能力。
2. 3 个单元测试文件为覆盖双语断言被迫直接写 `UserDefaults.standard.set(..., forKey: "nano.locale")`：
   - `src/IM/ios/Tests/AgentStatusParityTests.swift:26-36`（`XCTestCase`，`withLocale("en")` / `withLocale("zh")`）
   - `src/IM/ios/Tests/ChatIdentityCardTests.swift:169-178`（Swift Testing `@Test @MainActor`）
   - `src/IM/ios/Tests/AgentWorkParityTests.swift:106-112`（Swift Testing `@Test @MainActor`）
3. 历史修复 `65a5f209f` 曾通过给 `ChatIdentityCardTests` 与 `AgentWorkParityTests` 加 `@MainActor` 尝试串行化，但未能约束非 `@MainActor` 的并发 Swift Testing 套件（如 `ComposerTaskLinkTests`）以及 `XCTestCase`（`AgentStatusParityTests`），进程级 `UserDefaults.standard` 仍会发生跨线程语言串味。
4. **原始设计意图与不变量**：
   - 生产运行时 `L(_ zh:, _ en:)` 必须继续读取 `UserDefaults.standard.string(forKey: "nano.locale") ?? "zh"`（零行为变化）；
   - 双语单元测试必须保留精确的中英文断言（不能把双语校验删掉或放宽），但每个测试的语言覆盖必须严格隔离在当前任务/线程作用域内，绝不污染并行测试。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 代码审查 | `@TaskLocal` 语言覆盖在同步 XCTest、异步/并发 Swift Testing 与生产运行时是否语义安全；是否清零测试内所有 `UserDefaults.standard["nano.locale"]` 写操作；并发压力回归用例是否真实覆盖竞态条件 | `change-code-review` | 静态审查 + 本地 `check-http-transports.py` / `docs-check` / `check_platform_parity.py` + 远端 GitHub/Mini iOS 真机模拟器测试（本机无 Xcode，明确以远端 CI `Mini iOS` / `iOS test` 作为最终编译与运行验收证据） |

**关键旅程录屏**: 不录 — 本修复仅调整 iOS 内部本地化测试隔离机制与单元测试，无用户可见 UI 或交互变化。

## 修复

1. **`src/IM/ios/NanoIM/UI/CommonViews.swift`**：新增任务级隔离入口 `AppLocaleOverride`（`@TaskLocal static var current: String?`）与统一读取函数 `currentAppLocale()`，令 `L(_ zh:, _ en:)` 优先读取任务作用域覆盖值、生产运行时仍默认回退 `UserDefaults.standard.string(forKey: "nano.locale") ?? "zh"`（零运行时行为变化）。
2. **`src/IM/ios/NanoIM/Features/Me/SettingsCompanyView.swift` & `src/IM/ios/NanoIM/App/NanoIMApp.swift`**：`formatInviteExpiry`、`authenticate` 与 `setupTeam` 统一复用 `currentAppLocale()`，消除重复手读 `UserDefaults.standard["nano.locale"]`。
3. **清零全部单测中的直接 `UserDefaults.standard["nano.locale"]` 写操作**（保留生产路径 `AppModel.apply` 在串行 `@MainActor` `AppLocalBootstrapTests` 中的真实行为，且所有并发语言断言均受更高优先级的 `AppLocaleOverride` 保护）：
   - `src/IM/ios/Tests/AgentStatusParityTests.swift`：`withLocale` 改为 `try AppLocaleOverride.$current.withValue(locale, operation: body)`；
   - `src/IM/ios/Tests/ChatIdentityCardTests.swift`：改为 `AppLocaleOverride.$current.withValue("zh") { ... }`（不再依赖 `@MainActor` 串行化全局状态）；
   - `src/IM/ios/Tests/AgentWorkParityTests.swift`：改为 `try AppLocaleOverride.$current.withValue("en") { ... }`；
   - `src/IM/ios/Tests/ComposerTaskLinkTests.swift`：为依赖默认 `L("任务", "Task")` 的用例绑定 `AppLocaleOverride.$current.withValue("zh")`，并新增并发压力回归用例 `concurrentLocaleOverridesStayIsolated()`（24 并发任务 × 50 轮交替中英文解码 + `Task.yield()` 跨挂起点验证，防止跨任务语言串味回归）。

## 验证

- **本地静态与语法验证**：
  - `swiftc -parse -swift-version 5` 对全部 7 个修改的 Swift 文件通过（0 语法错误）；
  - `swiftc -swift-version 5 -strict-concurrency=complete -typecheck -warnings-as-errors` 与 `-swift-version 6` 核实 `AppLocaleOverride` `@TaskLocal` 同步/异步/`@MainActor`/并发 `TaskGroup` 模式零告警零错误；
  - `rg -n "nano\.locale" src/IM/ios/Tests/` 返回 0 匹配（全部单测已清零直接 `UserDefaults.standard["nano.locale"]` 写操作）；
  - `python3 src/IM/ios/scripts/check-http-transports.py`、`./scripts/docs-check`、`python3 scripts/check_source_size.py --base origin/develop`、`python3 scripts/check_platform_parity.py --base origin/develop`、`python3 scripts/check_change_unit_archived.py` 均通过。
- **远端真机模拟器编译与并发单测验证（PR CI 门禁）**：本机仅安装 CommandLineTools 无 Xcode，由 PR 远端 CI（`Mini iOS` / `iOS test`，Xcode 26.4.1）执行完整 `NanoIMTests` 与 `NanoIMJourney` 编译和并发运行验收，全绿后合入。
