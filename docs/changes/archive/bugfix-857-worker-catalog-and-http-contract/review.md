# bugfix-857-worker-catalog-and-http-contract: Review

## 范围与版本

- **本次问题与需求/设计位置**：[incident.md](incident.md)、[design.md](design.md)（Gate 2 R2 `Approved`）、[specs/im/agents-nodes.md](specs/im/agents-nodes.md)、[specs/im/desktop-client.md](specs/im/desktop-client.md)、[specs/gateway/agent-capabilities.md](specs/gateway/agent-capabilities.md)
- **实际 `executed_base` / `validated_at`**：
  - `executed_base`：`0a1274e16f99265892ab6228379cad73d40203dc`（`origin/develop`）
  - G1 首轮审查：`6e9ffbcf3a07fcd65f5af838c648e444d3a2b793` → G1 增量复审关闭通过：`a55b362fb18515238285d7a7461744dd48160da5`
  - G2 隔离真栈审查通过：`a2d30bb8ec5f65b49d651bae43ee6949e8070a3d`
- **最终 `effective_base` / `effective_through` 与保留依据**：
  - `effective_base`：`0a1274e16f99265892ab6228379cad73d40203dc`
  - `effective_through`：`4194d5a3482e8f406b6711a243b9dcbe80d19aac`（较 `a55b362fb` 仅合入对 G2 2 项非阻塞 `WARNING` 的定向修复：`worker-policy-field.tsx`、`worker-policy-field.test.tsx`、`AgentWorkerPolicyView.swift`，未改变任何后端、契约或节点逻辑，经 `worker-policy-field.test.tsx` 8/8、`im-frontend` 构建及 Xcode Simulator 构建验证后保留 G1/G2 既有通过结论）

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| G1-1：IM HTTP 12 条原 `optional-json` 路由收口为严格 `json`、8 条补齐 `z.object({})`、全端同步且服务端无空 `Content-Type` 后门 | `change-code-review`（独立子代理 `1084b050`，全量 + `patch/closure` 复审） | **pass** | `im-http-routes.ts`、`im-json-operation.ts`、`im-http-wire.ts`、`native-http-validation.ts`、`server.ts` 及 8 条操作均收口；`http-post-contract.test.ts` 真实 TCP socket 证实 `Transfer-Encoding: chunked` 与 `Content-Length: 0` 空 POST 返回 415、`application/json` `{}` 通过；`pnpm check:client-contracts` 与 `pnpm inventory:contracts`（`missingJsonBodies: []`）均退出 0；首轮发现的 `F1` 单测已修复并复审关闭。 |
| G1-2：POSIX 统一服务 `PATH`、`local.workers.snapshot` 与 `restart_required`、启动自愈变更广播（含 IM `agentCatalog` 同连接有界重试）、穿透 `persist()` 的测试写护栏 | `change-code-review`（独立子代理 `1084b050`，全量 + `patch/closure` 复审） | **pass** | `service-path.ts` 覆盖 `launchd`、`applyGatewayEnvironment`、`probeDesktopWorkers` 与 `main.ts`/`local-admin.ts`；`local.workers.snapshot` 零阻塞返回只读快照，`annotateRestartRequiredWorkers` 覆盖 `inspect` 与在线 `refresh`；`notifyImCapabilitiesChanged()` 避免误杀在途 `inspector`，`a2d30bb8e` 补齐 `controlHttp.agentCatalog` 同连接有界重试一次（`catalog-reads.test.ts` 17/17）；`TestHomeWriteGuardError` 在 `persist()` 同步入口与 `writeWorkerModelsCache()` 均生效。 |
| G1-3：Web / Desktop 生成产物 / iOS 完全同步与四态纯选择 UI | `change-code-review`（独立子代理 `1084b050`，全量 + `patch/closure` 复审） | **pass** | `pnpm check:client-contracts` 通过，`GeneratedContracts.swift`、`NativeHTTPValidation.js`、`generated_desktop_http.rs`、`generated_desktop_local.rs` 完整同步；Web `worker-policy-field.tsx` 与 iOS `AgentWorkerPolicyView.swift` 彻底移除手填输入框；`F2`、`F3` 已修复关闭。 |
| G1-4：3 份 delta-spec 与现行 `docs/specs/` 对齐可归并 | `change-code-review`（独立子代理 `1084b050`，`corrected-delta`） | **pass (`aligned`)** | `specs/im/agents-nodes.md`、`specs/im/desktop-client.md`、`specs/gateway/agent-capabilities.md`（显式 `RENAMED` + `MODIFIED`）均精确锚定 canonical Requirement 并保留全部适用 Scenario；`./scripts/docs-check` 通过（249 份文档，75 条必查路由）。 |
| G2-Q1：隔离真栈双页一致 + 点击「刷新可用模型」返回 200 无 415 | `product-journey-review` + `frontend-experience-review`（独立子代理 `61575d1e`，真实 Chromium + 隔离栈） | **pass** | 真实登录隔离栈 `http://127.0.0.1:58824` 验证节点详情页与 `e2e-global` 配置页 4 个引擎（含 `~/.local/bin/agy`）状态与模型完全一致；点击两处刷新均发送 `POST .../workers/refresh`（`content-type: application/json`，body `{}`）返回 `200`；原始 socket 发送 `Transfer-Encoding: chunked` 无头空 POST 返回 `415`；Console/Page errors = 0。 |
| G2-Q2：启动缓存自愈 + IM 缓存失效 + 隔离 `~/.local/bin` 发现 | `product-journey-review`（独立子代理 `61575d1e`，隔离 IM + Node 进程） | **pass** | 最小 `PATH=/usr/bin:/bin` + 临时 `fake-home/.local/bin/agy`（2.5s 探测延迟）+ 脏 `worker-models-cache.json`（全部 `gpt-5.4`）启动验证：冷读 255ms 非阻塞秒回缓存且已发现 `fake-home/.local/bin/agy`；约 3s 后台自愈完成后磁盘缓存原子覆写为真实目录，并借 `node.capabilities.changed` 失效 IM 缓存，紧接着读取立即返回更新后模型列表。 |
| G2-Q3：Agent 配置页 4 态纯选择 UI 与交互体验 | `product-journey-review` + `frontend-experience-review`（独立子代理 `61575d1e`，逐态截图实查） | **pass** | 实测并逐态审阅截图覆盖：模型可用、模型不可得（原位原因 + 刷新 CTA + 禁用白名单单选）、无目录 + 历史失效默认模型（警告芯片 + 一键恢复默认）、有目录 + 历史失效项（清理/移除）；全页 4 态 DOM `<input type="text">` 均为 0，视觉层次与反馈清晰；针对 G2 报告的 2 项非阻塞 `WARNING`（`W1`/`W2`）已在 `4194d5a34` 修复并补测。 |

## Findings 与关闭

| ID | 来源 | 严重度 / 状态 | 位置与问题摘要 | 处置与关闭证据 |
|---|---|---|---|---|
| `G1-F1` | G1 首轮 | `MAJOR` / **Closed** | `src/IM/frontend/src/features/settings/agents/im-agent-config-api.test.ts:425-435` 仍断言 `reconnectAgentChannel` / `retryAgentChannelRemoval` 无 body / 无 `content-type`，导致测试失败。 | `a55b362fb` 更新为断言两项 POST 动作发 `"{}"` + `application/json`、`deleteAgentChannel` 保持无 body；`src/features/settings/` + `desktop-workspace.test.tsx` 48/48 files（399/399 tests）通过，G1 复审关闭。 |
| `G1-F2` | G1 首轮 | `MINOR` / **Closed** | `src/IM/frontend/src/desktop/desktop-local-computer-card.tsx:167-177` 编辑 `PATH` 触发预览后再手动改回原值时未清掉临时 `liveWorkers` 预览。 | `a55b362fb` 在 `candidatePath === savedPath` 时调用 `setLiveWorkers(null)` 并增加 `cancelled` 清理，恢复展示运行中 Gateway 快照；G1 复审关闭。 |
| `G1-F3` | G1 首轮 | `LOW` / **Closed** | `src/IM/ios/NanoIM/Features/Agents/AgentModels.swift:214` 白名单空校验文案残留“或添加 / add”措辞。 | `a55b362fb` 同步清理为“请至少选择 1 个允许模型 / select at least one allowed model”；G1 复审关闭。 |
| `G2-W1` | G2 | `WARNING` / **Closed** | `src/IM/frontend/src/features/settings/agents/worker-policy-field.tsx:556-564`（及 iOS `AgentWorkerPolicyView.swift:438`）在白名单模式下，若历史 `default_model` 不在 `allowed_models` 中，下拉框未将其追加为显式选项，导致视觉回落显示「跟随引擎默认」且选回默认不触发 `onChange`。 | `4194d5a34` 在 Web 与 iOS 同步将不在候选集内的已保存 `default_model` 显式置入下拉选项（区分不在目录/不在白名单），并在 `worker-policy-field.test.tsx` 新增回归用例验证（8/8 通过，Web 与 iOS 均构建通过）。 |
| `G2-W2` | G2 | `WARNING` / **Closed** | `src/IM/frontend/src/features/settings/agents/worker-policy-field.tsx:544-545` 引擎行不可得副标题残留“未填写模型时 / omitting model”旧措辞。 | `4194d5a34` 改为“暂无法列出模型（常规任务仍可使用引擎默认模型） / Model list unavailable (routine tasks still use engine default)”。 |

无存活 findings（0 CRITICAL / 0 MAJOR / 0 MINOR）。

## 流程收口

- **重要目标和关键设计覆盖**：全部 4 项故障目标（统一 POSIX 服务 `PATH` 与运行中桥接快照/`restart_required`、修复未隔离测试污染并引入写护栏 + 启动后台自愈变更广播、收口 12 条 IM HTTP 路由为严格 JSON 且无服务端空头兼容、Web/iOS 彻底移除模型 ID 手填框改为纯探测列表选择）均已完整实现并经独立 G1/G2 验收。
- **开放问题 / pending / inconclusive**：无。
- **最终 delta 校对**：G1 判定 3 份 delta-spec `aligned`，已归并至 `docs/specs/im/agents-nodes.md`、`docs/specs/im/desktop-client.md`、`docs/specs/gateway/agent-capabilities.md` 并同步更新三份文档 `> 对齐: bugfix-857`。
- **版本变化后保留 / 补验的判断与依据**：
  - `6e9ffbcf3 → a55b362fb`（`a2d30bb8e` IM `agentCatalog` 竞态修复 + `a55b362fb` G1 F1–F3 修复）：已由独立 G1 执行 `patch/closure` 增量复审并通过（`Approved`）。
  - `a55b362fb → 4194d5a34`（仅修复 G2 2 项非阻塞前端/iOS `WARNING`）：经 `worker-policy-field.test.tsx` 8/8、前端构建与 iOS Simulator 构建实证验证，影响面限于单文件选项渲染与文案，保留 G1/G2 既有通过结论。
- **测试资源回收结果**：已执行 `./scripts/e2e-down.sh --wt /Users/czj/Repos/nano-multiagent/.worktrees/bugfix-857-worker-catalog-and-http-contract`（输出 `STOPPED`），G2 自建临时隔离进程已全部退出，worktree 临时 sqlite `-shm`/`-wal` 文件已清理，宿主机 `/Users/czj/.nanoassistant` 与主仓 `/Users/czj/Repos/nano-multiagent` 全程未触碰。
- **交付范围与剩余事项**：归档至 `docs/changes/archive/bugfix-857-worker-catalog-and-http-contract/`，推送分支 `unit/bugfix-857-worker-catalog-and-http-contract` 并创建指向 `develop` 的 PR（不自动合入；按仓库规范保留开发 worktree 至 PR 合入后清理）。
