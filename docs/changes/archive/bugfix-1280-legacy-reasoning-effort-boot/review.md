# bugfix-1280-legacy-reasoning-effort-boot: Review

## 范围与版本

- 问题与修复记录：[fix.md](fix.md)
- `executed_base`：`7ef65066ddc48bf23fc363fd5f0055a0026a16ee`（`origin/develop`）
- `validated_at`：`4d74f717a57d5a131e288c547cb0395eb885edd8`（Round 1 `61d92c07fe06e61f8dfc460aa152369fd674baa5` → Round 2 闭环 `c4493f11a9f61731497a470e717b725a3f3797b2` → PR Review 修复与改号 `4d74f717a57d5a131e288c547cb0395eb885edd8`）
- `effective_base` / `effective_through`：`7ef65066ddc48bf23fc363fd5f0055a0026a16ee` / `4d74f717a57d5a131e288c547cb0395eb885edd8`
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 真实旧配置升级后（`minimal` 失效、`fixed` 与收窄模型残留 `reasoning_effort`）节点启动、节点级保存、设置页能力/预览与真实 DSH 分区初始化及同机健康助手对话 | `change-code-review` · 独立审查者 `87bdaa7b-a17a-440f-b1e3-a69cff0f8427` · Round 1 `full` + Round 2 `closure + patch` | `pass` | `prepareConfiguredAgents` / `cli.ts` / `local-admin.ts` / `persistNodeSettings` / `capability-requests.ts` / `runtime-hosts.ts` `pendingConfigurations` / `evaluation-archive.ts` 全部在旧配置下正常通过；真实 DSH 分区同时启动 5 名助手（含健康、旧可调失效、native `fixed`、native 收窄、custom `fixed`）与带 `effortOverrides: {}` 的 `pendingConfigurations` 重放均成功，健康助手正常完成对话。 |
| 不静默替换长期 `reasoning_effort`、不冷改写 YAML，默认 `runtime()` / `resolve()` / `persist()` / `assertModelUpdate()` / `configuration.apply` 及未修正前实际对话保持严格拒绝 | `change-code-review` · 独立审查者 `87bdaa7b-a17a-440f-b1e3-a69cff0f8427` · Round 1 `full` + Round 2 `closure + patch` | `pass` | 核对全部 19 处非测试 `.runtime(` 调用点：所有写路径与 `assertModelUpdate()`、`configuration.apply` 均保持严格校验；冷启动不改写磁盘 `config.yaml`；`ModelPolicy` 的 `agent/request` 统一按 `allowedEfforts(route, info)` 拦截，4 类失效助手发起对话时均单回合报错且 0 出站模型请求。 |
| 设置页改选合法档位或清空 `reasoning_effort: null` 就地恢复；不引入 provider 级非法 `reasoning.default` 绕过；`syncAgentRoute` 与多模式边界无误杀 | `change-code-review` · 独立审查者 `87bdaa7b-a17a-440f-b1e3-a69cff0f8427` · Round 1 `full` + Round 2 `closure + patch` | `pass` | `mappedEffort()` 保留失效值不抛错不换档，解决 `session.ensure` / `recoverRoot` / `pendingConfigurations` / `providersChanged` 崩溃；provider 级非法默认值仍由 `resolveModelReasoning()` 拒绝；实测改选 `medium` 与清空 `null` 两条恢复路径均就地生效。 |
| 新增回归测试覆盖根因并独立验证通过 | `change-code-review` · 独立审查者 `87bdaa7b-a17a-440f-b1e3-a69cff0f8427` · Round 2 `closure + patch` | `pass` | 独立在 `c4493f11a` 复跑 `legacy-reasoning-effort-boot.test.ts`、`native-catalog-recovery.test.ts`、`model-setup.test.ts`、`configuration.test.ts` 4 文件 **68/68 通过**，外加 `capabilities.test.ts`（合计 5 文件 76/76）、`pnpm typecheck` 与 `change_unit_ids.py check` 全绿。限制：本机 Windows 缺 `GatewayHost.exe` 导致 `desktop-local-admin.test.ts` 与多次重启 30s 硬编码超时的 `dsh-integration/tests/model-setup.test.ts` 第 1 项交由 PR Linux CI 全量复跑。 |
| 最终长期契约校对（`docs/specs/gateway/agent-capabilities.md`） | `change-code-review`（`corrected-delta`）· 独立审查者 `87bdaa7b-a17a-440f-b1e3-a69cff0f8427` | `no spec delta` | 既有 `docs/specs/gateway/agent-capabilities.md`（L245–287）已明确要求不静默替换且拒绝不兼容配置或运行；本次修复仅消除单助手失效放大为整节点启动崩溃的缺陷，无长期契约变化。 |

## Findings 与关闭

1. **Finding 1（`high` / `CONFIRMED`）**：`packages/dsh-integration/src/model-policy.ts:74` 的 `syncAgentRoute()` 直接调用 `nativeEffort()`，在带 `effortOverrides`（如 native `fixed` 的空表 `{}` 或手动收窄 `reasoning.levels`）的失效助手上同步抛错，导致 `session.ensure`、`recoverRoot()`、`pendingConfigurations` 重放初始化与 `providersChanged()` 失败。
   - **Resolution**（`c4493f11a`）：新增 `mappedEffort(route)`，当 `effortMap` 不包含持久化失效值时保留原值不抛错、不静默换档；同时在 `agent/request` 去掉 `if (overrides || info.reasoning)` 包装，统一与 `configuration.apply` 同口径拦截实际出站回合。
   - **独立关闭依据**：独立审查者 `87bdaa7b-a17a-440f-b1e3-a69cff0f8427` 在 `c4493f11a` 复核代码并独立实跑 4 文件 68/68 用例确认 **`closed`**。
2. **Finding 2（`medium` / `CONFIRMED`）**：`apps/node/tests/legacy-reasoning-effort-boot.test.ts` 首轮真实 DSH 分区用例仅覆盖无 `effortOverrides` 的自定义可选模型，未覆盖 native `fixed`、native 收窄、custom `fixed`、`pendingConfigurations` 重放与清空 `reasoning_effort: null` 恢复。
   - **Resolution**（`c4493f11a`）：扩展真实 DSH 分区用例同分区启动全部 5 名助手与 `pendingConfigurations` 重放，验证全部 4 类失效助手均 `session.ensure` 成功、单回合报错且 0 出站，并覆盖改选 `medium` 与清空 `null` 两条恢复路径。
   - **独立关闭依据**：独立审查者 `87bdaa7b-a17a-440f-b1e3-a69cff0f8427` 在 `c4493f11a` 独立复跑通过确认 **`closed`**。

当前存活 Findings：无。

## 流程收口

- 重要目标和关键修复覆盖：真实旧配置升级后，即便某助手保存了新版不支持的长期 `reasoning_effort`（或模型变为 `fixed` / 收窄），Node 启动、重启、`persistNodeSettings`、设置页能力探测与真实 DSH 分区初始化均正常通过，其他正常助手不受影响；受影响助手保留原值不静默替换、不冷改写 YAML、未修正前单回合零出站报错，用户在设置页修改为合法档位或清空后可就地恢复。
- 开放问题：无
- 最终 delta 校对：`no spec delta`
- 多端说明：`Platform-Parity-Exempt`（仅修改 `apps/node` 与 `packages/dsh-integration` 启动/运行隔离逻辑及 Node 测试，不涉及共享契约、IM 服务端接口或 Web/Desktop/iOS 客户端）。
- 关键旅程录屏：不适用（无 UI 交互或视觉变化，以真实 DSH 分区启动、双路径隔离与就地恢复回归测试为决定性证据）。
- 测试资源回收结果：全部测试使用临时目录并在 `finally` 中自动清理且关闭 `RuntimeClient` 子进程，无常驻服务或临时文件残留。
- 交付范围与剩余事项：归档本 unit 至 `docs/changes/archive/bugfix-1280-legacy-reasoning-effort-boot/`（为避让同日 PR #1080 占用的 `1275` 已改号为 `1280`），保留 `.worktrees/p0-reasoning-boot` 供 PR 审查与合入后清理；目标 PR base 为 `develop`，等待远端全量 CI（含 Linux 后端与 Windows 宿主测试）与维护者审阅合入。
