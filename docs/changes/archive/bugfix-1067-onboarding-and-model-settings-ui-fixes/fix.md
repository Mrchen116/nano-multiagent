# bugfix-1067: 修复模型设置切换标签与异步探测竞态、引导页复用 Solo 模型标签页错位及绑定确认页远端团队文案

## Relations

- Related: bugfix-1064-onboarding-model-setup-and-stream-fixes, bugfix-1065-node-dsh-lifecycle-and-bridge-fixes

Platform-Parity-Exempt: Desktop (macOS / Windows) 直接复用 `src/IM/frontend` 构建产物，本次已同步修复 Web/Desktop 与 iOS (`ModelServiceModels.swift`) 双端异步 `discover` 竞态；其余两项（首次引导页与浏览器设备绑定确认页）为 Web/Desktop 专属流程，iOS 无对应页面。

## 原始报告

基于最新 `develop`（`7ce7b2c6f`）的系统性缺陷审计，定位到 4 个确切、无产品决策争议的引导与模型设置 UI 缺陷：

1. `src/IM/frontend/src/features/settings/models/model-services-panel.tsx:212,587`：首次连接模型页在 ChatGPT 订阅标签点击「登录 ChatGPT 账号」后切回「使用 API 服务」标签，未重置 `subscriptionFeedback`（亦未在 `save()` 时重置），导致 API 表单下方误渲染「继续在浏览器完成 ChatGPT 授权」等订阅反馈，并掩盖 API 自身的测试与报错提示。
2. `src/IM/frontend/src/features/settings/models/model-services-panel.tsx:340-379` 与 `src/IM/ios/NanoIM/Features/Me/ModelServiceModels.swift:458-527`：自定义 API 的异步 `discover`（「获取可用模型」）缺少请求代次（generation）与取消保护，在探测在途时关闭编辑器、切换其他服务或切回官方预设服务商，迟到的响应仍会弹出候选模型弹窗或覆盖新草稿的 `discoverError`。
3. `src/IM/frontend/src/features/onboarding/onboarding-page.tsx:106`：`handleReuseSoloModels()` 复用本机团队模型后调用 `modelConnected()`，但未调用 `setStep2Tab('api')`；当节点同时存在可用 CLI 引擎且用户停留在 CLI 标签点击复用按钮时，步骤 2 仍停留在 CLI 标签，未切到刚导入的 API 模型服务状态。
4. `src/IM/frontend/src/features/chat/bind-confirm-page.tsx:63` 与 `src/IM/frontend/src/i18n/{zh,en}.json`：浏览器设备绑定确认页无条件使用「本机团队 / local crew」文案（含连接远端团队节点与设备转交说明），在远端团队场景与当前工作区不符。

## 现象 / 复现

- 首次配置模型时点一次 ChatGPT 订阅登录后切回「使用 API 服务」→ API 表单下方继续显示订阅反馈，不再显示 API 报错/进度。
- 点击「获取可用模型」后立即点返回或切换为官方服务商 → 数秒后弹窗或错误提示错挂到新视图。
- 引导页第 2 步在 CLI 标签下点「复用本机团队模型」→ 导入成功后仍显示 CLI 标签。
- 远端团队打开 `/bind/confirm` → 描述仍写「此节点会连接到你的本机团队」。

## 根因

1. 切换回 API 标签按钮只调用了 `setAccessMethod('api')`，漏掉清理 `subscriptionFeedback` / `error` / `notice`，`save()` 也未清理 `subscriptionFeedback`。
2. Web `handleDiscover` 与 iOS `ModelServicesState.discover()` 均未绑定递增代次号及 `draft.source === 'custom'` 写回守卫，iOS 亦未持有并取消 `discoverTask`。
3. `handleReuseSoloModels()` 遗漏 `setStep2Tab('api')`。
4. `BindConfirmPage` 未读取 `useSoloWorkspaceState().isSoloInstance` 区分本机团队与远端团队，且 `onboarding.transferHistory` 将私人助手归属硬编码为「本机团队 / local crew」。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| M1-fix | 订阅反馈重置、Web/iOS 异步 `discover` 代次与取消守卫、`handleReuseSoloModels` 切换 API 标签、以及 `BindConfirmPage` 远端/本机团队文案区分是否准确且不破坏现有契约 | change-code-review | frontend `tsc -b` + vitest (`models-page.test.tsx` / `onboarding-page.test.tsx` / `bind-confirm-page.test.tsx`)、iOS `swiftc -parse` |

**关键旅程录屏**: 不录：4 项均为明确的状态重置、异步竞态守卫与文案条件分支修复，不改变页面布局或视觉设计。

## 修复

1. **首次连接模型切换回 API 标签与 `save()` 入口重置订阅反馈**：
   - `src/IM/frontend/src/features/settings/models/model-services-panel.tsx`：点击「使用 API 服务」标签时同步清理 `subscriptionFeedback`、`error`、`notice`；将 `setSubscriptionFeedback(false)` 上移至 `save()` 入口守卫之后、所有客户端校验早退之前，避免非首次连接下校验错误被渲染到 ChatGPT 订阅区。
2. **Web 与 iOS 异步 `discover` 代次与取消保护**：
   - `src/IM/frontend/src/features/settings/models/model-services-panel.tsx`：新增单调递增的 `discoverRequestId` ref 与 `draftSourceRef`；在 `resetFeedback()`、草稿切换 `source` 以及节点变更/卸载时递增代次号并复位 `discovering` / `discoveredModels`，`handleDiscover()` 写回结果、报错与结束态前均校验代次号与 `draftSourceRef.current === 'custom'`。
   - `src/IM/ios/NanoIM/Features/Me/ModelServiceModels.swift`、`src/IM/ios/NanoIM/Features/Me/ModelServicesView.swift`：新增 `discoverGeneration`、`discoverTask` 与 `cancelDiscovery()`，在 `open()`、`closeEditor()`、`clearFeedback()`、`draft.source` 变更（`didSet`）及视图 `.onDisappear` 时取消在途任务并递增代次号，`discover()` 内写回 `discoveredModels`/`discoverError`/`discovering` 前校验代次号与 `draft?.source == "custom"`。
3. **引导页一键复用 Solo 模型时同步切回 API 标签**：
   - `src/IM/frontend/src/features/onboarding/onboarding-page.tsx`：在 `handleReuseSoloModels()` 导入成功并刷新查询后调用 `setStep2Tab('api')`，再进入 `modelConnected()`，避免在 CLI 标签触发复用后步骤 2 状态错位。
4. **设备绑定确认页区分远端团队与本机团队文案**：
   - `src/IM/frontend/src/features/chat/bind-confirm-page.tsx`、`src/IM/frontend/src/i18n/zh.json`、`src/IM/frontend/src/i18n/en.json`：读取 `useSoloWorkspaceState().isSoloInstance`，本机团队使用 `onboarding.bindDescription`，远端团队使用新增 `onboarding.bindDescriptionTeam`；同步将 `onboarding.transferHistory` 中私人助手归属修正为「私有空间 / private space」。

## 验证

- `pnpm --filter @nano/product-contracts build`：编译通过。
- `cd src/IM/frontend && npx tsc -b`：零类型错误。
- `cd src/IM/frontend && npx vitest run src/features/settings/models/models-page.test.tsx src/features/onboarding/onboarding-page.test.tsx src/features/chat/bind-confirm-page.test.tsx src/desktop/__tests__/desktop-solo-bridge-and-export.test.tsx`：4 个测试文件、70 个用例全部通过（覆盖首次连接切 API 标签与非首次连接 `save()` 校验早退清订阅反馈、关闭编辑器及切换 `source` 拦截过期 `discover` 响应、引导页在 CLI 标签下复用 Solo 模型后切回 API 标签、以及远端/本机团队绑定与转交文案回归测试）。
- `swiftc -parse src/IM/ios/NanoIM/Features/Me/ModelServiceModels.swift src/IM/ios/NanoIM/Features/Me/ModelServicesView.swift src/IM/ios/Tests/ModelServiceContractsTests.swift`：Swift 语法解析通过（含关闭编辑器与切换 `draft` source 双分支取消在途 `discover` 测试）。
