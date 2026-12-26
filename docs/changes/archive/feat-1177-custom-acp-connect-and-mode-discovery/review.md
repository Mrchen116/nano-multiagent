# feat-1177-custom-acp-connect-and-mode-discovery: Review

## 范围与版本

- 本次问题与需求/设计位置：[spec.md](spec.md)、[design.md](design.md)、[prototype.html](prototype.html)（Gate 2 设计审查结论见 [design-review.md](design-review.md)）
- 实际 `executed_base` / `validated_at`：`505dd6a5e2d5695dbc54a401fde55b99f7ed4820` / `286c57996e02ea79c0c6f0afd841afcd8cbd87ec`
- 最终 `effective_base` / `effective_through` 与保留依据：`8f4592922`（同步 `origin/develop` PR #963 `feat-1173-intranet-headless-node-install` 后）/ 本次合并提交（与 `feat-1173` 仅 5 个文件存在接触：`docs/specs/im/agents-nodes.md`、`im-http-routes.ts`、`node-update.ts`、`onboarding-page.tsx` 与生成产物 `NativeHTTPValidation.js`；双方业务域完全正交——`feat-1173` 覆盖内网无头节点安装包与 Step 0 连接电脑，`feat-1177` 覆盖 Step 1 自定义 ACP 先连后配、模式发现与运行时热更新；仅重新生成 `NativeHTTPValidation.js` 并补跑全量构建、契约校验、前后端单测与仓库门禁均通过，已审代码/上下文/旅程结论全量有效保留）
- 整体结论：**`Approved`**

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 代码正确性、契约生成、密文隔离、`skip_probe` 不变量、Desktop 40s/55s 桥接不静默回退、全运行时 ACP 指纹温和热更新与分区 `onReady` 补发 | `change-code-review` · 独立审查者（Group 1，`bead4e1f`）· 冻结提交全量 diff + 独立跑测 | `pass`（Approved，`0 CRITICAL / 0 WARNING / 2 NOTE`；delta-spec `aligned`） | `pnpm --filter @nano/product-contracts build && pnpm run check:client-contracts` PASS；Node/CLI-Runtime/DSH-Integration/IM/Frontend 专项测试全部 PASS（后端 33/33、前端 11/11）；`cargo check` Desktop PASS；`pytest tests/contract/test_runtime_dependency_contract.py` 17/17 PASS；`./scripts/docs-check` PASS |
| PA `node_management` 真实渲染输出（`available_modes` / `default_mode` 有界透出、零密钥泄露、拒绝 `skip_probe`）与内置 `nano-node-management/SKILL.md` 一致性 | `agent-context-review` · 独立审查者（Group 1，`bead4e1f`）· 活栈真实模型端到端观测 | `pass`（Approved，`0 CRITICAL / 0 WARNING`） | 独立核验活栈 `http://127.0.0.1:59991` `/im/v1/agents/pa_f3d743ace2b2/work`（session `bbd7509e-9d03-4655-8cc1-e81ba0601e1f` turn 1 `tool:call_5ba741be379f41f2931d9803d60bb071`）与 `/im/v1/conversations/c_rvlq57/messages` 真实 PA LLM 回复，及原始证据 `/Users/czj/.cache/nano-evidence/journeys/feat-1177/pa-context-evidence.json`；核对 `apps/im-server/src/personal-node-management.ts:281-292` 与 `SKILL.md` 一致 |
| 真实 Web 隔离栈全旅程（新建两阶段连接与多模式/无模式、`--flag` 防呆、探测失败留窗与未登录/超时草稿暂存、编辑单页富下拉修复失效模式、列表模式标签、免重启热更新） | `product-journey-review` · 独立审查者（Group 2，`ef2d84e5`）· 活栈 Playwright Chromium 交互实测 | `pass`（Approved） | 独立在活栈 `http://127.0.0.1:59991` 实测全部 Create/Failure/Edit/Hot-Reload 旅程（含 35s 真实超时触发与 109ms 暂存草稿、编辑 `acp:kimi-local-acp` 由 `default -> plan` 后同助手 `hotreload-acp-my4cphz7` 免重启下回合直接产出 `mode=plan`），0 page error / 0 feature console error；独立截图见 `ef2d84e5/scratch/screenshots/02..24` |
| 原型对齐契约全部 5 项 `must-match`（桌面 `1280×800` 与手机 `375×812`、456px 抽屉密度、编辑单页无 Tab、失效模式无重复红胶囊） | `frontend-experience-review` · 独立审查者（Group 2，`ef2d84e5`）· 活栈真机视觉走查 | `pass`（Approved，`0 CRITICAL / 1 non-blocking WARNING / 3 NOTE`） | 独立走查 Desktop `1280×800` 与 Mobile `375×812` 全部 7 个状态（`docScrollWidth === 375`，0 水平溢出），目视核对 `/Users/czj/.cache/nano-evidence/journeys/feat-1177/screenshots/`（9 张）与自采 20 张实景截图，逐项兑现 `design.md` 原型对齐契约 |
| iOS 平台豁免与既有受影响旅程回归（`creation/iOS`、`settings/iOS`） | 编排者 + Group 1 独立审查者双端复核 · 真实 Xcode iOS Simulator | `pass` | `xcodebuild -project src/IM/ios/NanoIM.xcodeproj -scheme NanoIM -destination 'platform=iOS Simulator,id=1CE31893-672F-495A-B2B5-3ACF39A7A257' -only-testing:NanoIMTests/AssistantCreationRecoveryTests -only-testing:NanoIMTests/AgentContractsTests test` — `** TEST SUCCEEDED **`（全量通过） |

### 关键场景复核表

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| creation/iOS | retained | `src/IM/ios/Tests/AssistantCreationRecoveryTests.swift` | iOS 不提供本地自定义 ACP 引擎新增/编辑表单（`platform-exempt`）；`acp.available_modes` / `acp.default_mode` 为可选增量字段，已重新生成 `GeneratedContracts.swift` 与 `NativeHTTPValidation.js` 并由编排者及独立审查者在 iOS Simulator 实跑 `AssistantCreationRecoveryTests` 全量通过 |
| settings/iOS | retained | `src/IM/ios/Tests/AgentContractsTests.swift` | iOS 节点运行设置只读消费目录项，兼容可选增量字段 `acp.available_modes` / `acp.default_mode`，`WorkerRuntimeCatalog.swift` 保持无破坏解码，已由编排者及独立审查者在 iOS Simulator 实跑 `AgentContractsTests`（27/27）全量通过 |

## Findings 与关闭

本次两组独立审查均给出 **`Approved`**，无阻塞性 `CRITICAL` findings；以下为保留记录的非阻塞项（不影响交付目标与验收标准）：

1. **`F-1` (`[WARNING]`, `confirmed`, non-blocking)** — 编辑态直接点击「保存修改」触发探活失败留窗后，底部仍短暂保留「启动配置已修改，建议重新探测」黄色提示条
   - **位置**：`src/IM/frontend/src/features/settings/nodes/custom-acp-worker-modal.tsx:444-466`
   - **影响与处置**：仅出现在修改启动参数且跳过「重新探测」直接保存导致模式失效的边缘恢复路径，不阻断用户立即在富下拉中选择已刷新的合法模式并再次保存；记录为非阻塞后续可优化项。
2. **`F-2` (`[NOTE]`, `confirmed`, non-blocking)** — Zod 契约数组未加 `.max(MAX_CUSTOM_ACP_MODES)`（Node 产端与 IM 归一化层均已强制上限 32 条，实因 `scripts/render-desktop-local.ts` 不支持 `maxItems` 生成器限制而改由运行时裁剪）。
3. **`F-3` (`[NOTE]`, `confirmed`, non-blocking)** — `CliMainRuntime` `LiveSessionSlot.acpLaunchSignature` 使用内存 JSON 指纹而非 SHA-256（从未落盘或外露，后续可统一改为哈希）。
4. **`F-4` (`[NOTE]`, `confirmed`, non-blocking)** — 创建完成后立即再次点开新建弹窗存在 1 帧状态重置微闪，以及富下拉「跟随引擎默认」与引擎自报 `id="default"` 共用 `data-testid="acp-mode-option-default"`（纯测试选择器卫生，无用户可见影响）。

## 流程收口

- 重要目标和关键设计覆盖：完整覆盖 Issue #11（新建两阶段连接测试、能力回执、原样英文模式卡片/无描述单行降级、0 模式折叠覆盖+`--flag`防呆、探活失败置顶留窗与未登录/超时安全暂存、编辑单页表单+富下拉、列表行轻量模式标签）与 Issue #12（Desktop 在线 40s/55s 桥接不静默回退写盘、分区扇出代际追踪与 `onReady` 补发、`CliMainRuntime` / `LocalCliWorkers` / DSH `LocalWorkers` 按配置指纹温和热更新且不中断删除引擎与在途任务），以及 PA `node_management` 真实上下文同步与拒绝 `skip_probe`。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对：已将 `design.md` §契约层增量合并回 `docs/specs/gateway/agent-capabilities.md`、`docs/specs/im/agents-nodes.md`、`docs/specs/im/desktop-client.md` 与 `docs/specs/im/personal-agent.md`，并同步更新内置 `nano-node-management/SKILL.md` 与 `web-im-and-agents.md`。
- 版本变化后保留 / 补验的判断与依据：`286c57996e02ea79c0c6f0afd841afcd8cbd87ec` 后完成文档归并、归档并同步 `origin/develop`（`8f4592922`，`feat-1173` 内网离线无头节点安装），重新生成 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`；随后根据远端 CI 反馈补齐 4 处既有契约测试与编辑态权限提示一致化（`test_desktop_packaging.py` 与 `apps/desktop/src/updater/tests.rs` 对齐 `shell_protocol` 8/9、`node-rpc-policy-contract.test.ts` 补录 `node.acp_workers.probe` 超时策略、`custom-acp-worker-modal.tsx` 编辑态恢复 `acp-mode-auto-hint` 提示条并更新 `guardrail-models-nodes.test.tsx`）。上述变动均为纯测试断言同步与既有提示条恢复，不改变已审功能语义，已本地全量补跑构建、契约校验、前后端与 Rust/Python 测试及仓库门禁全部通过，保留既有审查结论。Desktop Windows 宿主已通过 Rust 共享路由与超时单测（`cargo test --lib local_node` 11/11）、跨平台契约校验与共享前端组件测试验证。
- 关键旅程录屏：已交付 1 段最终受审版本 `286c57996` 的 Web 1280×800 连续关键旅程录屏至 `~/.cache/nano-evidence/journeys/feat-1177/journey-web-1280x800.webm`（覆盖新建两阶段探测选模式启用 → 无模式 `--flag` 防呆 → 未登录失败留窗暂存草稿 → 编辑态单页富下拉修复失效模式与列表标签更新），配套代表性截图见 `~/.cache/nano-evidence/journeys/feat-1177/screenshots/`，PA 实测与热更新原始证据见 `~/.cache/nano-evidence/journeys/feat-1177/pa-context-evidence.json`。
- 测试资源回收结果：已执行 `./scripts/e2e-down.sh` 回收隔离 IM/Gateway 进程与运行期文件，清理未追踪的 `.gateway-config.yaml.deletions.sqlite3-*`，零残留进程；独立审查者临时 DerivedData 已清理；开发 worktree 按本仓规则保留至 PR 合入后清理。
- 交付范围与剩余事项：无阻塞剩余事项，待提交归档并开启指向 `develop` 的 PR。
