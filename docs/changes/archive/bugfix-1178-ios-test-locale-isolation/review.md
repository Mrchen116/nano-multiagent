# bugfix-1178: 隔离 iOS 单测语言覆写，消除并发测试中英文串味 — 审查记录

- **Change Unit**: `bugfix-1178-ios-test-locale-isolation` (Bugfix lite)
- **Reviewed HEAD**: `8f6c7df1897ce537d43e71c5e7e1d907b0a3efb3`（含后续采纳 2 项低危建议的收尾提交）
- **Overall Verdict**: `Approved`

## 审查结果表

| 维度 | 判断 | 依据 |
|---|---|---|
| 代码正确性与并发安全 | pass | `AppLocaleOverride`（`@TaskLocal static var current: String?`）与 `currentAppLocale()` 隔离测试语言覆盖，零生产行为回归；Swift 6.3.3 `swiftc -parse -swift-version 5` 与 `-strict-concurrency=complete -warnings-as-errors` 均零错误零告警 |
| 测试覆盖与竞态清理 | pass | `src/IM/ios/Tests/` 中 3 处 `UserDefaults.standard["nano.locale"]` 全局写操作已全部替换为 `AppLocaleOverride.$current.withValue(...)`（0 残留）；`ComposerTaskLinkTests` 绑定任务级语言并新增 24 并发任务 × 50 轮（含 `Task.yield()`）压力回归测试 |
| Spec Delta 校对 | no spec delta | Bugfix lite 仅调整内部测试语言隔离辅助函数与单元测试，无对外产品行为或契约变化 |
| 本地与远端验收门禁 | pass | `check-http-transports.py`、`docs-check`、`check_source_size.py`、`check_platform_parity.py`、`check_change_unit_archived.py` 均通过；本机无 Xcode，远端 PR CI（`Mini iOS` / `iOS test`，Xcode 26.4.1）作为最终真机模拟器编译与并发运行门禁 |

## 审查发现处置

- `[LOW]` `NanoIMApp.swift:648,684`（`authenticate` / `setupTeam` 直接读 `UserDefaults.standard["nano.locale"]`）：已统一收口至 `currentAppLocale()`。
- `[LOW]` `ComposerTaskLinkTests.concurrentLocaleOverridesStayIsolated()` 增加 `await Task.yield()` 覆盖跨挂起点 `TaskLocal` 传播：已采纳补齐。
- `[LOW]` `AppLocalBootstrapTests`（串行 `@MainActor XCTestCase`）通过真实 `AppModel.apply` 间接写 `UserDefaults.standard["nano.locale"]`：已在 `fix.md` 明确范围边界，且所有并发语言断言均受更高优先级 `AppLocaleOverride` 保护，不触发串味。

## 流程收口

- **总评**: `Approved`
- **开放问题**: 无
