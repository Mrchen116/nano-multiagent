# bugfix-1064: 修复首次引导远端团队文案、实时流退避、自定义 API 免密与模型校验反馈问题 — 独立审查记录

## 范围与版本

- 审查范围见 [fix.md](fix.md)，涵盖 `apps/node/src/model-setup.ts`、`apps/node/src/providers.ts`、`apps/node/src/solo-bridge.ts`、`apps/node/tests/model-setup.test.ts`、`src/IM/frontend/src/features/onboarding/first-use-welcome.tsx`、`src/IM/frontend/src/features/onboarding/first-use-entry.test.tsx`、`src/IM/frontend/src/i18n/zh.json`、`src/IM/frontend/src/i18n/en.json`、`src/IM/frontend/src/realtime/user-stream/user-stream-runtime.ts`、`src/IM/frontend/src/realtime/user-stream/user-stream.test.ts`、`src/IM/frontend/src/features/settings/models/model-service-editor.tsx`、`src/IM/frontend/src/features/settings/models/model-services-panel.tsx`、`src/IM/frontend/src/features/settings/models/models-page.test.tsx`、`src/IM/ios/NanoIM/Features/Me/ModelServiceModels.swift`、`src/IM/ios/NanoIM/Features/Me/ModelServicesView.swift`、`src/IM/ios/Tests/ModelServiceContractsTests.swift`、`docs/specs/gateway/agent-capabilities.md` 与 `docs/specs/im/agents-nodes.md`。
- executed_base: ea7dc5beb5740723bcdbb65bd619e447987256c8
- validated_at: 23d67aaa14bdfbb8dc1b8c585d0a9364b8fcbf84
- effective_base: ea7dc5beb5740723bcdbb65bd619e447987256c8
- effective_through: 23d67aaa14bdfbb8dc1b8c585d0a9364b8fcbf84
- 整体结论：Approved

## 审查结果

| 审查项 | 能力 | 判断 | 证据与说明 |
|---|---|---|---|
| Node（`model-setup.ts`、`providers.ts`、`solo-bridge.ts`）四类自定义 API 统一免密、跳过冗余 `catalog`/`credential` RPC、`requestRuntime()` 异常映射与请求级 `catalogError` | `change-code-review`，独立审查者 `Independent Code Reviewer (bugfix-1064)` | `pass` | R3 受审版本 `23d67aaa14bdfbb8dc1b8c585d0a9364b8fcbf84`：四类自定义协议均支持免密留空与 `'nano-local-proxy'` 占位；完整保留编辑已有真实密钥服务换 origin 防泄露校验、`discover()` 同源凭据门禁与 Gemini 4 档固定推理规则；独立复跑 `tsc --noEmit`、`model-setup.test.ts`（23 passed）、`providers.test.ts`（3 passed）、`solo-bridge-models.test.ts`（4 passed） |
| `src/IM/frontend/src/realtime/user-stream/user-stream-runtime.ts` 握手后秒断退避保护 | `change-code-review`，独立审查者 `Independent Code Reviewer (bugfix-1064)` | `retained` | R2 受审版本 `cce3e89832e23af41fc60664cec67bdaa8595f72`（未改）：仅在收到有效服务端帧或稳定存活 `>= 10s` 后重置 `reconnectAttempt`，无状态残留；`user-stream.test.ts` 25 passed |
| `first-use-welcome.tsx` 与 `zh.json` / `en.json` 远端团队文案分流 | `change-code-review`，独立审查者 `Independent Code Reviewer (bugfix-1064)` | `retained` | R1 受审版本 `40e26e501cef1cb45c265f5f571b9f79ed807ce4`（未改）：通过 `useSoloWorkspaceState().isSoloInstance` 区分 Solo 本机团队与远端团队，中英文 key 对齐；`first-use-entry.test.tsx` 8 passed、`i18n.test.ts` 3 passed |
| Web（`model-services-panel.tsx`、`model-service-editor.tsx`）与 iOS（`ModelServiceModels.swift`、`ModelServicesView.swift`）统一免密提示、错误中文化与自动滚屏 | `change-code-review`，独立审查者 `Independent Code Reviewer (bugfix-1064)` | `pass` | R3 增量受审版本 `23d67aaa1`：Web 与 iOS 同步移除 Gemini 必填拦截与特判提示（保留旧节点兼容中文化映射及 4 档推理规则），全部 `invalid` 文案逐字一致，所有 `error` / `discoverError` 自动 `scrollIntoView` 且置于 `catalog_error` 上方；独立复跑 `models-page.test.tsx`（26 passed）、`tsc --noEmit` 与 `swiftc -parse` 通过 |
| 五端对齐门禁、文档完整性与 Spec Delta 校对 | `change-code-review`，独立审查者 `Independent Code Reviewer (bugfix-1064)` | `aligned` | R3 增量受审版本 `23d67aaa1`：`docs/specs/gateway/agent-capabilities.md` 与 `docs/specs/im/agents-nodes.md` 同步更新并无残留冲突条款；独立复跑 `check_platform_parity.py`（20 changed files verified）、`docs_check.py`（257 sources, 77 routes）与 `check_change_unit_archived.py` 均通过 |

## Findings 与关闭

- **F1（Blocking，已关闭）**：R1 受审版本 `40e26e501` 的 `fix.md` 缺少 `Platform-Parity-Exempt:` 声明导致 `scripts/check_platform_parity.py` 对 `Desktop (macOS)` / `Desktop (Windows)` 报 2 项 `CLIENT_PARITY_MISSING`。`cce3e8983` 已补充声明并经 R2/R3 独立复跑门禁通过关闭。
- **F2（Low，已关闭）**：R1 指出 `model-setup.ts` 尚有 6 条推理等级及协议兜底 `invalid(...)` 文案未在 Web/iOS 映射。`cce3e8983` 已在两端同步补齐并关闭。
- **F3（Low，已关闭）**：R1 指出 `user-stream-runtime.ts` `invalidateConnection()` 重复清零 `connectedAt`/`sawHealthyFrame`。`cce3e8983` 已删除冗余两行并关闭。

## 流程收口

- 重要目标和关键设计覆盖：5 类报告问题及用户拍板的「四类自定义 API 协议（含 Gemini）统一取消强制 API Key 限制」全部完成，三轮独立审查闭合获 `Approved`。
- 开放问题 / pending / inconclusive：无。
- 最终 delta 校对：aligned（已同步更新 `docs/specs/gateway/agent-capabilities.md` 与 `docs/specs/im/agents-nodes.md`）。
- 版本变化后保留 / 补验的判断与依据：`1e2eababa..23d67aaa1` 取消 Gemini 必填 API Key 特判并同步 Node/Web/iOS/Tests/Specs；未改动的 `user-stream-runtime.ts` 与 `first-use-welcome.tsx` 保留既有有效结论，增量部分与 spec delta 在 `23d67aaa1` 经独立复验通过。
- 关键旅程录屏：不录（文案分流、退避状态机、统一自定义协议免密与已有错误滚入视口修复，无新增交互流程）。
- 测试资源回收结果：未启动后台服务或遗留隔离目录；开发 worktree `.worktrees/bugfix-1064-onboarding-model-setup-and-stream-fixes` 依规则保留至 PR 合入后清理。
- 交付范围与剩余事项：推送更新至 PR #854（目标分支 `develop`）；Windows 上 `dsh` 原生 `0xC0000005` 崩溃原因仍待真机子进程退出码取证后另行跟进。
