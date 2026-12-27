# bugfix-1166-agent-health-ssot-and-recovery: Review

## 范围与版本

- 本次问题与需求/设计位置：`docs/changes/archive/bugfix-1166-agent-health-ssot-and-recovery/incident.md`、`design.md`（Gate 2 Round 2 `Approved`）、`design-review.md`
- 实际 `executed_base` / `validated_at`：`f8b010ddc`（`origin/develop`） / `86e00a24488aaa0d88a5611bdbc842db8a897cf0`
- 最终 `effective_base` / `effective_through` 与保留依据：`f8b010ddc` / 收口提交（仅包含经 `delta-spec` 校对通过的 canonical spec 归并、本 `review.md` 与 `git mv` 归档，受审代码实现 `86e00a24488aaa0d88a5611bdbc842db8a897cf0` 零改动，全部判断有效保留）
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 1. 节点健康单一 SSOT、无 `cliDegradedAgents`/直发旁路、DSH/CLI 早恢复与防闪绿、零 Token 探针保护、退避重试与重连补发 | `change-code-review`（独立审查者 `bf164d65-e0b6-487d-98f8-a630c754467d`，`full`） | `pass` | 全量审阅 `f8b010ddc..86e00a244`（25 代码/测试文件），实跑 PA/CLI/Node/Frontend 套件全绿（46/46 + 75/75 + 16/16）、TS 构建零错误、`pytest tests/contract/test_runtime_dependency_contract.py` 17/17 通过且反向挑战精准拦截 `cliDegradedAgents` 与直发 `agent.health.report`；`xcodebuild` 实跑 iOS `AgentStatusParityTests` 9/9 通过。 |
| 2. 隔离全栈真实跨进程旅程（`Node DSH -> SQLite SSOT -> IM Server -> WebSocket -> 浏览器`）：故障异常态 → 新轮次启动无闪绿 → 首个有效输出/工具调用中途早恢复 → 双端实时收敛 | `product-journey-review`（独立审查者 `bf164d65-e0b6-487d-98f8-a630c754467d`，`full`） | `pass` | 独立核验隔离活栈 `http://127.0.0.1:50893`（`/healthz` ok）与原始 SQLite 时间线：Turn 5 启动于 `16:32:46.060Z`，首个模型输出于 `16:32:49.299Z`，Node `agent_health_outbox`（`confirmed=1`）与 IM `agent_health`（`health_epoch=15`）同在 `16:32:49.299Z` 收敛为 `healthy`，早于 `turn_end`（`16:33:15.251Z`）达 **25.95 秒**；独立审看 24s MP4 录屏与关键帧并经真实浏览器验证终态与重开名片刷新（`GET /work/activity 200 OK`）。 |
| 3. Web/Desktop 身份名片、右侧工作栏（含本机直连）与 iOS 近况页视觉与交互自洽 | `frontend-experience-review`（独立审查者 `bf164d65-e0b6-487d-98f8-a630c754467d`，`full`） | `pass` | 独立核验真实浏览器关键帧 `01`–`05`、24s 录屏及活栈截图：异常态名片与侧栏同源显示「运行异常」且无「最近调用」矛盾；首包前保持警告圆点 `is-warn` 与异常横幅无绿点闪烁；早恢复后立即切换 `is-working`、清横幅、名片显示「运行中」+ 工具行；重开名片因 `refetchOnMount: "always"` 立即同步最新态；`degraded + running + retrying` 展示「正在重试」且不泄漏 `quiet`、停用隐藏异常横幅在 Web 与 iOS 均由实跑单测验证。 |
| 4. Canonical `delta-spec` 与五端对齐一致性 | `change-code-review`（独立审查者 `bf164d65-e0b6-487d-98f8-a630c754467d`，`corrected-delta`） | `aligned` | 逐条核对 `docs/specs/gateway/global-agent.md`（L609/L630）、`docs/specs/im/web-chat-ux.md`（L973/L1153/L1295/L1335）、`docs/specs/im/ios-client.md`（L589/L732）及 `docs/specs/im/gateway-relay.md`（`no spec delta`），保留全部既有 Scenario 与兜底语义；`scripts/docs-check` 与 `scripts/check_platform_parity.py` 均通过。 |

## Findings 与关闭

无存活阻塞 findings（独立 Stage 4 审查 `0 CRITICAL / 0 WARNING`）。

- 非阻塞备注 `NB-1`：外部录屏说明 `/Users/czj/.cache/nano-evidence/journeys/bugfix-1166-agent-health-ssot-and-recovery/README.md` 中对 `05-post-turn-healthy-card.png` 的文字说明已同步更正为中途 `bash` 执行态，真实终态空闲画面已由独立审查者在隔离活栈复核通过。

## 流程收口

- 重要目标和关键设计覆盖：完整覆盖 `incident.md` 全部验收场景、`design.md` 四项关键决策与五端对齐矩阵。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：已将经审查确认的 delta 归并至 `docs/specs/gateway/global-agent.md`、`docs/specs/im/web-chat-ux.md`、`docs/specs/im/ios-client.md`，并完成 `scripts/docs-check` 与 `scripts/check_platform_parity.py` 校验。
- 版本变化后保留 / 补验的判断与依据：收口提交仅含已校对的 canonical spec 归并、本 `review.md` 与归档目录移动，未修改任何受审代码与测试，全部 Stage 4 判断有效保留。
- 关键旅程录屏（适用时）：已交付 `01-degraded-to-midturn-recovery-after.mp4`（24 秒，1280×800，桌面 Web，版本 `86e00a24488aaa0d88a5611bdbc842db8a897cf0`），保存路径 `/Users/czj/.cache/nano-evidence/journeys/bugfix-1166-agent-health-ssot-and-recovery/01-degraded-to-midturn-recovery-after.mp4`（同目录附 `README.md` 与关键帧截图 `01`–`05`）。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：独立审查完成并 `Approved` 后已执行 `./scripts/e2e-down.sh` 停止隔离 IM 与 Gateway 进程并清理 `/tmp/nano-ios-dd-bugfix-1166`；开发 worktree `/Users/czj/Repos/nano-multiagent/.worktrees/bugfix-1166-agent-health-ssot-and-recovery` 按规则在 PR 合入前保留。
- 交付范围与剩余事项：分支 `unit/bugfix-1166-agent-health-ssot-and-recovery` 推送远端并创建面向 `develop` 的 PR，等待远端 CI 与人工审阅合并。
