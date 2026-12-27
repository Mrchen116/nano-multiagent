# bugfix-1064: 修复首次引导远端团队文案、实时流退避、自定义 API 免密与模型校验反馈问题

## Relations

- Related: feat-910-align-dsh-model-settings, feat-934-team-admission-and-access, bugfix-1063-windows-install-path-length-guard

## 原始报告

Windows 桌面端连接远端团队实测发现 5 个现象（来自会话附图记录）：

> 1. 连的是远端团队，登录后的首次使用页却写着“欢迎来到你的本机团队”和“账号已创建，本机团队已就绪”。
> 2. 登录后顶部横幅“实时更新繁忙，稍后自动重试。”从大约 8 秒一直显示到 90 秒。
> 3. API Key 留空时，界面提示“Enter an API key for this service”，而且是英文。字段下面写着“本地免密服务可留空”。代码只允许 `127.0.0.1`、`localhost` 和 `[::1]` 留空。这次地址是 `http://10.0.2.2:18082/v1`，是虚拟机访问宿主机的地址，所以被要求填密钥。
> 4. 填了占位密钥后，界面一直停在第 2 步，节点配置里没有保存模型。同一台 Windows 上直接调用模型探测后来成功了，大约 60 秒，校验进程也能就绪。最近一次界面截图里，能看到的是“服务商目录暂不可用”，之前记录到的“连接验证失败”在无障碍树里是屏幕外的，截图上没有显示出来。
> 5. “服务商目录暂不可用”一直在。IM 日志里有一次目录刷新成功，所以还不能说目录真的挂了。
> 附：网关日志里有一次 `dsh` 以 `0xC0000005` 退出，但后面校验进程可以正常就绪。

用户确认（含产品边界决策）：
- 「不涉及产品决策的问题直接修，涉及的逐个问我问题后修」
- 针对第 3 点产品决策，用户明确回应：「为啥我们连人家用什么api key也要管？」随后追问 Gemini 必填特判并拍板「去掉」→ 确认四类自定义 API 协议（OpenAI Chat Completions / OpenAI Responses / Anthropic Messages / Gemini API）统一取消强制 API Key 限制，允许免密服务留空（仅保留编辑已有带真实密钥服务换 origin 时的防泄露安全校验，并同步更新 `docs/specs/gateway/agent-capabilities.md` 与 `docs/specs/im/agents-nodes.md`）。

## 现象 / 复现

1. **远端团队首次使用页文案错误**：新初始化的远端单人团队登录进入首页时，`FirstUseWelcome` 仍写死展示「欢迎来到你的本机团队」「账号已创建，本机团队已就绪」。
2. **实时流 Upgrade 后秒断导致退避失效与 429 冷却风暴**：当 `/im/ws/user` 在 HTTP 101 Upgrade 后立即以 `1008`/`1013` 关闭（如 Origin 不匹配或并发限制）时，前端 `user-stream-runtime` 每 1 秒重复申请 `/im/v1/auth/ws-ticket`，在约 8 秒内耗尽单 session `10 次 / 60s` 限流并持久显示「实时更新繁忙，稍后自动重试。」。
3. **自定义 API 非 loopback 免密被拦截且弹出英文报错**：输入 `http://10.0.2.2:18082/v1` 等非 loopback 自定义 API 地址并留空 API Key 时，节点拒绝并返回 `code: 'invalid'` 英文消息 `Enter an API key for this service`，中文界面直接显示英文原话。
4. **桌面端模型校验报错被滚出视口且本机 DSH 故障被伪装为「连接验证失败」**：
   - 在桌面端引导第 2 步，`.onboarding-card-body` 为局部滚动区，主按钮固定在底部 `.onboarding-footer`；当校验失败返回 `connection_failed` / `invalid` / `verifier_unavailable` 等非代理错误时，错误横幅位于表单最底端且 `catalog_error` 还在其上方，既不自动滚入视口，又被顶到屏幕外不可见。
   - 新增自定义 API 执行 `verify_save` 时，节点先同步调用 `model.setup.catalog` 唤醒休眠的常驻 `ordinary` DSH（在慢 Windows 上还面临 60s RPC 超时风险），随后在调用隔离 `probeModels` 之前又先调 `model.setup.credential`；若常驻 `ordinary` 发生退出/不可用（如 `0xC0000005`），异常被 `publicError()` 兜底吞为 `connection_failed`（「连接验证失败」）。
5. **「服务商目录暂不可用」永久粘滞且「重新读取目录」无效**：一旦某次写操作触发 `model.setup.catalog` 失败，节点将实例字段 `this.catalogError` 置为 `true`；而 `status` 轮询和界面「重新读取目录」按钮（`status.refetch()`）都发 `{ action: 'status' }`，该分支永不重试 `model.setup.catalog` 也永不清零 `catalogError`，导致横幅永久停留。

## 根因

1. `src/IM/frontend/src/features/onboarding/first-use-welcome.tsx` 未区分 `useSoloWorkspaceState().isSoloInstance`，在所有单人 owner 首次进入页均写死 `firstUse.eyebrow` 与 `firstUse.accountReady`（「本机团队」）。
2. `src/IM/frontend/src/realtime/user-stream/user-stream-runtime.ts` 在 `nextSocket.onopen` 中无条件执行 `reconnectAttempt = 0`，早于收到任何服务端有效帧或稳定存活阈值（对比 `apps/desktop/src/notifications.rs` 要求 `saw_healthy_frame || elapsed >= HEALTHY_STREAM_UPTIME`）。
3. `apps/node/src/model-setup.ts` 第 364 行对新建自定义服务硬编码仅放行 `['127.0.0.1', 'localhost', '[::1]']` 留空（尽管第 431 行已对所有非 Gemini 自定义服务支持 `'nano-local-proxy'` 占位密钥）；且 `src/IM/frontend/src/features/settings/models/model-services-panel.tsx`（及 iOS `ModelServiceModels.swift`）的 `setupErrorMessage()` 漏处理 `invalid` 错误码，导致直接透传英文 `error.message`。
4. `src/IM/frontend/src/features/settings/models/model-services-panel.tsx` 仅在 `isProxyRecoverableError(error)` 为真时调用 `testError.current?.scrollIntoView`，且将 `catalog_error` 置于 `operationFeedback` 之前；`apps/node/src/model-setup.ts` 在自定义 API `verify_save` 上无必要地同步触发 `model.setup.catalog` 并在新建随机 `nano-<uuid>` 自定义服务探测前先查 `model.setup.credential`，且未将本机 DSH 运行时不可用/断连错误区分为 `verifier_unavailable`。
5. `apps/node/src/model-setup.ts` 将 `catalogError` 作为跨请求持久实例状态保存，并在不执行 `model.setup.catalog`、已正常返回静态目录 `BUILTIN_MODEL_CATALOG` 的 `status` 响应中继续回传该过期标记。

原始设计意图与修复必须保住的不变量：
- Desktop Solo 模式下的首次使用页仍保持「本机团队」语义与文案；`FirstUseWelcome` 自动跳转 Solo `/onboarding` 的逻辑不变。
- `user-stream-runtime.ts` 的 `onopen` 仍立刻恢复 `connectionStatus = null` 与 `readContinuity`，不新增多余定时器以防破坏既有单测和心跳节奏；仅延迟 `reconnectAttempt = 0` 至收到有效帧或稳定存活达到 `HEALTHY_CONNECTION_UPTIME_MS`。
- 四类自定义 API 协议统一允许免密留空；编辑已有带真实密钥服务且更换 origin 时继续要求重新输入新密钥，防止旧密钥泄露到新地址；Gemini 4 档固定推理等级校验（`minimal` / `low` / `medium` / `high`）保持不变。
- `status` / `refresh_cli` 与自定义 API 操作不唤醒休眠中的 `ordinary` DSH；`probeModels` 仍在隔离进程中验证，且 `publicError` 不泄露任何上游原始错误文本或密钥。
- Windows 上 `dsh` 原生 `0xC0000005` 崩溃原因仍待真机子进程退出码取证，不在本单臆测修改原生二进制，仅阻断其被错报为「连接验证失败」及污染 `catalog_error` 的链路。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| M1-fix | 远端团队文案分流、实时流健康帧/存活阈值退避重置、自定义 API 免密边界与 `invalid` 中文化、错误自动滚入视口、节点跳过自定义 API 冗余 `catalog`/`credential` RPC、本机运行时异常映射为 `verifier_unavailable` 及 `catalog_error` 非粘滞语义是否全部正确、无安全回归且测试覆盖充分 | change-code-review | `apps/node/tests/model-setup.test.ts`、`src/IM/frontend/src/realtime/user-stream/user-stream.test.ts`、`src/IM/frontend/src/features/onboarding/first-use-entry.test.tsx`、`src/IM/frontend/src/features/settings/models/models-page.test.tsx`、iOS `ModelServiceModels.swift` 同步核对与 `scripts/check_platform_parity.py` / `scripts/docs_check.py` |

**关键旅程录屏**: 不录：本次均为文案分流、重连退避状态机、节点校验 RPC 鲁棒性与已有错误提示滚入视口的针对性 Bugfix，无新增交互页面或流程改造。

Platform-Parity-Exempt: Desktop (macOS) 与 Desktop (Windows) 主窗口直接复用 `src/IM/frontend` 前端包，且桌面原生通知流 `apps/desktop/src/notifications.rs` 已具备 `saw_healthy_frame || elapsed >= HEALTHY_STREAM_UPTIME` 退避重置保护，无需修改 `apps/desktop/`；iOS 已同步更新 `src/IM/ios/NanoIM/Features/Me/ModelServiceModels.swift`。

## 修复

- **远端团队首次使用页文案分流**：
  - `src/IM/frontend/src/features/onboarding/first-use-welcome.tsx`：接入 `useSoloWorkspaceState()`，仅在 `isSoloInstance` 为真时显示「欢迎来到你的本机团队」「账号已创建，本机团队已就绪」；远端团队按 `user.team.name` 显示「欢迎来到 {{teamName}}」（缺失时回退「欢迎来到你的团队」）与「账号已创建，团队已就绪」。
  - `src/IM/frontend/src/i18n/zh.json`、`src/IM/frontend/src/i18n/en.json`：新增 `firstUse.remoteEyebrow`、`firstUse.remoteEyebrowNamed`、`firstUse.remoteAccountReady`。
- **实时流 Upgrade 后秒断的退避修复**：
  - `src/IM/frontend/src/realtime/user-stream/user-stream-runtime.ts`：新增 `HEALTHY_CONNECTION_UPTIME_MS = 10_000`；`nextSocket.onopen` 不再立刻将 `reconnectAttempt` 清零，仅在收到有效服务端帧（`pong` / `resync` / `event`）或连接稳定持续达到 `HEALTHY_CONNECTION_UPTIME_MS` 时才重置退避，防止握手后秒断（如 `1008`）以 1 秒间隔狂刷 `/im/v1/auth/ws-ticket` 打爆 `429` 冷却。
- **四类自定义 API 统一取消强制 API Key 限制并中文化 `invalid` 报错**：
  - `apps/node/src/model-setup.ts`、`apps/node/src/providers.ts`、`apps/node/src/solo-bridge.ts`：移除自定义 API 仅允许 `127.0.0.1` / `localhost` / `[::1]` 留空以及 `google-generative-ai` 必填 API Key 的特判（四类自定义协议均支持免密留空与 `'nano-local-proxy'` 占位，保留编辑已有带真实密钥服务换 origin 的防泄露校验）。
  - `src/IM/frontend/src/features/settings/models/model-service-editor.tsx`、`model-services-panel.tsx`、`src/IM/ios/NanoIM/Features/Me/ModelServicesView.swift`、`ModelServiceModels.swift`：移除 Web 与 iOS 的 Gemini 必填提示与客户端拦截，统一提示为「免密服务可留空」，并补齐 `error.code === 'invalid'` 全部节点校验错误的中文本地化映射。
  - `docs/specs/gateway/agent-capabilities.md`、`docs/specs/im/agents-nodes.md`：同步更新 canonical spec，取消 Gemini API 强制密钥特判。
- **桌面端校验错误可见性、避免自定义 API 误唤醒常驻 DSH 与修复 `catalog_error` 粘滞**：
  - `src/IM/frontend/src/features/settings/models/model-services-panel.tsx`：所有 `error` 与 `discoverError`（不再限于代理类错误）触发时均自动 `scrollIntoView({ block: 'nearest' })`，并将 `operationFeedback` 移至 `catalog_error` 提示上方，避免校验失败提示在桌面端引导滚动容器内被顶到视口外。
  - `apps/node/src/model-setup.ts`：
    - 将 `needsLiveDshCatalog` 收窄为仅在 `login` 或内置非自定义服务商写操作时调用 `model.setup.catalog`，并将 `catalogError` 改为单次请求作用域，避免 `status` 轮询或点击「重新读取目录」永久残留过期的「服务商目录暂不可用」横幅，同时避免自定义 API `verify_save` 同步冷启休眠中的 `ordinary` DSH。
    - 新建自定义服务（随机 `nano-<uuid>`）探测前不再调用 `model.setup.credential`，先直接走隔离 `probeModels`。
    - 新增 `requestRuntime()`，将 `model.setup.credential` / `model.setup.stage` / `login` 中本机 DSH 运行时不可用或 RPC 断连异常映射为 `verifier_unavailable`，不再被 `publicError()` 误报为「连接验证失败」。

## 验证

- `pnpm --filter @nano/node... build`：构建通过。
- `pnpm exec vitest run apps/node/tests/model-setup.test.ts`：23 passed（含新增非 loopback 自定义 API 免密、不提前唤醒 `catalog`/`credential`、本机 DSH 断连映射 `verifier_unavailable` 及 `catalog_error` 非粘滞用例）。
- `pnpm exec vitest run apps/node/tests/providers.test.ts`：3 passed。
- `npx vitest run src/realtime/user-stream/user-stream.test.ts src/features/onboarding/first-use-entry.test.tsx src/features/onboarding/onboarding-page.test.tsx src/features/settings/models/models-page.test.tsx`：4 files / 94 tests 全部通过（`user-stream` 25、`first-use-entry` 8、`onboarding-page` 35、`models-page` 26，含新增实时流秒断退避、远端/Solo 首次使用页文案、中文 `invalid` 映射与非代理错误自动滚屏断言）。
- `npx vitest run src/i18n/ src/realtime/user-stream/connection-notice.test.tsx`：5 passed。
- `npx tsc --noEmit`（`src/IM/frontend`）：通过。
- `python3 -m pytest -q tests/contract/test_runtime_dependency_contract.py`：16 passed。
- `swiftc -parse src/IM/ios/NanoIM/Features/Me/ModelServiceModels.swift`：语法解析通过。
- `python3 scripts/docs_check.py`：通过（258 maintained Markdown sources, 77 required routes）。
- `python3 scripts/check_platform_parity.py --base-ref origin/develop --head-ref HEAD`：通过（13 changed files verified against `origin/develop`）。
