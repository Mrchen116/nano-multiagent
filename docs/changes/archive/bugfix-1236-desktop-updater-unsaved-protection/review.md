# bugfix-1236 独立代码与验证审查记录

## 范围与版本

- Reviewer: Independent Code Reviewer (Adversarial Review, fresh context)
- Reviewed HEAD: `f6d5cc75103ddb4ad9db4b65960e0a481c83aca0`
- Validated At: `f6d5cc75103ddb4ad9db4b65960e0a481c83aca0`
- Base: `origin/develop` (`4b4e800b0`)
- 范围见 [spec.md](spec.md) 与 [design.md](design.md)，覆盖审计项 R3-08、R3-19 及产品决策 D2。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据与限制 |
|---|---|---|---|
| R3-08 + D2：全量易失性本地附件（`queued` / `uploading` / `failed`）跨路由阻断后台重载 | Independent Code Reviewer，逐行核查与复测 | pass | 核实 `composer-draft-store.ts` 全部 7 条变更/清理路径均触发 `notifyVolatileUploadListeners()`，且退出登录 `forgetComposerUser` 会清空并恢复 `false`；`useHasDesktopUnsavedForm` 聚合表单脏源与易失上传，跨路由切换保持保护直至进入 `ready` 或清理。 |
| R3-08：6 处设置/任务表单保护与关闭无泄漏校验 | Independent Code Reviewer，逐行核查与复测 | pass | 逐一核实 `DesktopNetworkProxyDialog`（关闭时卸载编辑器）、`CustomAcpWorkerModal`（`if (!input.open) return false`）、`ChannelDialog`（条件挂载卸载）、`TaskEditor`（按 `target` 卸载且 `expiresDirty` 覆盖清空操作）、`NodeRuntimeSettingsSection` 与 `AccountSecurityCard`（按内联表单显隐条件关闭）均无关闭后 `useDesktopUnsavedForm(true)` 泄漏，且不持久化任何代理密码。 |
| R3-19：单飞注意力协调器、引用计数、退避重试与隐藏 `keepalive` | Independent Code Reviewer，对抗审查并修复 | pass | 核实 `DesktopRouteAttentionLayout` 与 `AppShell` 共用 `attentionMountedCount` 引用计数、单飞有序性及隐藏 `keepalive` 与在途请求竞态安全；独立审查发现并在 `f6d5cc751` 中修复最后实例卸载时若存在悬空在途请求会导致重挂载死锁的边界问题，并补齐双挂载/部分卸载/在途卸载重挂载回归用例。 |
| 静态类型、前端回归与工程门禁 | Independent Code Reviewer，自动门禁核验 | pass | `src/IM/frontend` `tsc -b --noEmit` 0 错误；`desktop-unsaved-protection.test.tsx`、`desktop-updater.test.tsx`、`desktop-network-proxy-dialog.test.tsx` 全部通过；`check_source_size.py` 0 阻断，`check_change_unit_archived.py` 与 `check_platform_parity.py` 通过。 |

## Findings 与关闭

1. **已修复（Medium）**：`src/IM/frontend/src/desktop/use-desktop-unsaved-form.tsx` 中 `useDesktopAttentionReporter` 在 `attentionMountedCount` 归零时未递增 `attentionReconcilerEpoch` 并重置 `attentionInFlight = false`，若旧挂载树卸载时存在未决的 `/desktop/v1/attention` 请求，后续重挂载会被遗留的 `attentionInFlight = true` 阻塞。已在 `f6d5cc751` 中于归零清理路径同步推进 epoch 与重置在途标记，并在 `desktop-unsaved-protection.test.tsx` 新增双挂载/部分卸载与悬空卸载重挂载回归测试通过。

## 流程收口

- 总评: Approved
- 开放问题: 无
- 归档状态: 已完成独立对抗代码审查与门禁核验，`spec.md`、`design.md`、`design-review.md`、`review.md` 齐全。
