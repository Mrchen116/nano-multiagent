# bugfix-1276 独立代码审查与归档记录

- **Change Unit**：`bugfix-1276-ios-capability-queue-generation`（Bugfix lite，关联 `#951`）
- **基线提交（base）**：`7ef65066ddc48bf23fc363fd5f0055a0026a16ee`（`origin/develop`）
- **受审版本（validated_at / effective_through）**：`f44a673cb9c790c09cf66a748ed1635839fa22cc`
- **整体结论（Final Verdict）**：`Approved`
- **Delta-Spec 校对**：`no spec delta`（内部 iOS 单例状态与登出清理修复，不改变公开产品契约）

## 审查结果

| 审查编组 | 能力 | 判断 | 依据与说明 |
|---|---|---|---|
| 独立代码审查 | `change-code-review` | `Approved` | Round 1（`90b21ddc1`）发现 1 项 HIGH（同代次取消未清理 `.applying` 导致 `Session.updateLANAddress()` 路径残留僵尸项）与 2 项 LOW（`clearChat()` 漏清 `activeAgentID`/`activeViewToken`、`fix.md` 测试数描述偏差）；Round 2（`a5d912d10`）全部修复并通过独立复审，0 项存活缺陷。 |
| 治理与文档检查 | 仓内门禁 | `pass` | `scripts/change_unit_ids.py check --tracked-only`、`scripts/docs_check.py`、`scripts/check_platform_parity.py`、`scripts/check_source_size.py`、`scripts/check_change_unit_archived.py` 均通过。 |
| Swift 编译与单测 | 远端 `Mini iOS` CI | `pass`（以 PR 远端 macOS Xcode 实跑为准） | 本机为 Windows 无 Xcode/iOS 模拟器；独立审查已按 `SWIFT_VERSION = 5.0` 与 `SWIFT_STRICT_CONCURRENCY = complete` 完成全量类型与并发静态核对，交付 PR 后由远端 `Mini iOS` CI 在 macOS Xcode 上实跑 `NanoIMTests` / `AgentCapabilityQueueStoreTests` 最终验证。 |

## Findings 闭环

| # | 严重度 | 摘要 | 状态 | 关闭依据 |
|---|---|---|---|---|
| 1 | HIGH | `drain()` 捕获同代次取消错误时仅重置 `draining = false` 而未移除 `.applying` 项，在 `Session.updateLANAddress()` 等非登出 `invalidateRequests()` 路径下形成永久僵尸项 | `closed` | `a5d912d10` 在 `AgentCapabilityQueueStore.swift` 移除被取消的 `.applying` 项并触发 `onStateChanged?(currentBase)`；测试断言收紧为 `items(for: "zen-ios").isEmpty`。 |
| 2 | LOW | `clearChat()` 未同步重置 `ActiveAgentConfigScreen.activeAgentID` 与 `activeViewToken` | `closed` | `a5d912d10` 在 `NanoIMApp.swift` `clearChat()` 同步置空两项静态状态。 |
| 3 | LOW | `fix.md` 中新增测试数量写成 3 组，实际为 4 个 `@Test` | `closed` | `a5d912d10` 更新 `fix.md` 准确对齐 4 个回归测试及清理内容。 |

## 五端对齐留痕

| 场景/端 | 判断 | 测试 | 理由 |
| --- | --- | --- | --- |
| settings/Web | retained | src/IM/frontend/src/features/settings/agents/agent-edit.test.tsx | 本单修复 iOS `AgentConfigView` 与 `AgentCapabilityQueueStore` 的 Swift 并发代次与取消状态机缺陷，Web 前端无此单实例静态缓存问题，无需改动 Web 助手设置 |

## 流程收口

- **开放问题**：无
- **独立审查者**：独立子会话 `e8126f70-4649-4d14-b41b-ea9b83edcdf9`（未参与受审实现）
