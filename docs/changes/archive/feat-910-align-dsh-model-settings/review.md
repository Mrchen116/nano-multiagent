# feat-910-align-dsh-model-settings: Review

## 范围与版本

- 本次问题与需求/设计位置：[spec.md](spec.md)、[design.md](design.md)、[design-review.md](design-review.md) 及 3 份 delta-spec（[gateway/agent-capabilities](specs/gateway/agent-capabilities.md)、[im/agents-nodes](specs/im/agents-nodes.md)、[im/ios-client](specs/im/ios-client.md)）。
- 实际 `executed_base` / `validated_at`：`266c2f1e45938c9aa249788d5e20529f2659127a` / `b11d3f4922925300baec403d983f33e3adbfe2e4`（Round 1 受审提交 `cbf7886cf503501508bdd5d7a0b3891b55603935`，Round 2 修复提交 `b11d3f4922925300baec403d983f33e3adbfe2e4`）。
- 最终 `effective_base` / `effective_through` 与保留依据：`266c2f1e45938c9aa249788d5e20529f2659127a` / `b11d3f4922925300baec403d983f33e3adbfe2e4`；Round 2 仅修改 3 个前端文件（`model-service-editor.tsx`、`model-services-panel.tsx`、`models-page.test.tsx`，`+82/-14`），未改动任何后端、契约、iOS 或 delta-spec 文件，因此 Round 1 后端、iOS、架构与 delta-spec 结论沿用有效，前端与 Web 实时交互已完成独立关闭复验。
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 跨包契约、DSH 集成、Node、IM 与 Web/iOS 对 `spec.md` 与 `design.md` 覆盖度 | `change-code-review`（独立审查者 `bdba3eb1`，Round 1 full `cbf7886cf` + Round 2 `patch/delta` `b11d3f492`） | `pass` | 独立运行 `pnpm typecheck`、`pnpm check:client-contracts`、`pnpm inventory:contracts`（4136 observations / 0 errors）、`vitest`（`product-contracts` 64 passed、`model-setup`/`capabilities`/`onboarding` 37 passed、`standalone-model-retry`/`worker-models`/`configuration` 26 passed、`frontend` 18 passed）与 `check_platform_parity.py`（42 files passed）。 |
| 架构红线、凭据脱敏、`discover` 同源门禁、Gemini 强制密钥与既有配置兼容 | `change-code-review`（独立审查者 `bdba3eb1`，Round 1 `cbf7886cf` → Round 2 `retained`） | `retained` | `test_runtime_dependency_contract.py`（15/15 passed）与 diff import 审计确认零 DSH private import；`rpc.ts` / `model-setup.ts` / `onboarding.ts` 闭集脱敏白名单、`discover` 同源校验、Gemini 新建与编辑强制密钥且禁用 `'nano-local-proxy'`、旧手写 `reasoning`/`fixed` 与内置模型原生映射保留均有单测验证；Round 2 未触及后端代码，沿用有效。 |
| `onboarding.ts`、`worker-models.ts`、`configuration.apply`、`NativeHTTPValidation.js` 与 3 份 delta-spec 闭环 | `change-code-review`（独立审查者 `bdba3eb1`，Round 1 `corrected-delta` `cbf7886cf` → Round 2 `retained`） | `aligned` | `native-http-projections.ts`、`check-http-transports.py`、`./scripts/docs-check`（253 sources / 75 routes）与 Xcode `build-for-testing` 均通过（作者另在 iOS Simulator 运行 `NanoIMTests/ModelServiceContractsTests` 6/6 passed）；3 份 delta-spec 与 canonical spec 锚点及最终实现逐条一致。限度：按 `design.md` §本次审查安排，iOS 仅做编译、单测与契约投影验收，未启动模拟器做真机 UX 体验。 |
| 真实 Web 入口完整用户旅程（4 协议、Anthropic `/v1` 防错、Gemini 接入、获取可用模型、逐模型推理等级、助手配置与 `/effort`、6 类脱敏失败诊断） | `product-journey-review`（独立审查者 `e8dad732`，Round 1 full `cbf7886cf` + Round 2 `closure` `b11d3f492`） | `pass` | 在隔离活栈 `http://127.0.0.1:63242` + 本地 Mock 上游 `http://127.0.0.1:63153` 经真实 Chromium 独立走查全链路：4 协议动态 placeholder、Anthropic `/v1` 提醒与 HTML 401 脱敏诊断、Gemini 强制密钥与四档固定值、`/models` 搜索/当前全选/Escape/手填保留合并、内置服务商无自定义推理编辑器、助手配置页（中英文 `off`/`minimal`/`low`/`medium`/`high`、`fixed`、`不可配置`）与真实对话 `/effort` 菜单与切换、6 条上游故障路由零原文/密钥泄露；Round 2 复验 `[F-01]` 闭环通过。限度：不宣称 iOS 模拟器体验，`firstRun` 与内置目录继承由单测与集成测试覆盖。 |
| 模型能力折叠区、推理等级表格、获取模型弹层与诊断横幅在桌面 (`1280x900`) 与窄屏 (`390x844`) 下的视觉与连续交互体验 | `frontend-experience-review`（独立审查者 `e8dad732`，Round 1 full `cbf7886cf` + Round 2 `closure` `b11d3f492`） | `pass` | 独立实测并逐张审阅 24+ 张桌面与 `390px` 窄屏截图（`scrollWidth === innerWidth` 零横向溢出、窄屏紧凑两行推理网格与弹层堆叠清晰）；Round 2 实测并审阅新截图确认 `[F-01]` 键入自定义参数值时 `<details>` 保持展开与焦点连续、`[F-02]` 编辑/切协议即清过期校验告警、`[F-03]` 切 Gemini 后支持显式一键重置固定值且不静默篡改输入。 |

## Findings 与关闭

无存活 blocking findings。历史问题与非阻塞记录如下：

1. **`[F-01]`（Blocking，confirmed — 已关闭）**
   - **位置**：`src/IM/frontend/src/features/settings/models/model-service-editor.tsx`（Round 1 `cbf7886cf`）
   - **触发条件与影响**：`<details open={Boolean(reasoningErr) || undefined}>` 在清空非 `off` 推理档位 `API 参数值` 触发行内报错后，键入首个字符清除 `reasoningErr` 时导致 React 移除 DOM `open` 属性，整个「模型能力」折叠区中途收起并踢出输入焦点。
   - **Resolution**：在 `b11d3f4922925300baec403d983f33e3adbfe2e4` 中改为非受控 `ModelCapabilitiesDetails`（`useRef<HTMLDetailsElement>` + 仅在 `forceOpen` 为真时设置 `detailsRef.current.open = true`），并在 `models-page.test.tsx` 补充自动化回归测试。
   - **独立关闭依据**：`e8dad732` 在 `b11d3f492` 实时 Chromium 中验证清空 `low` 参数值并逐字输入 `budget_low`、`off`-only 点击「＋ 添加档位」及手工折叠/展开均稳定保持展开与焦点；`bdba3eb1` 复审 diff 并运行前端单测 18/18 通过。

2. **`[F-02]`（Minor，confirmed — 已关闭）**
   - **位置**：`src/IM/frontend/src/features/settings/models/model-services-panel.tsx`（Round 1 `cbf7886cf`）
   - **触发条件与影响**：客户端表单提交报错（如 Gemini 缺密钥或仅剩 `off` 档位）在用户修改草稿或切换协议后仍残留于表单底部。
   - **Resolution**：在 `b11d3f492` 的 `onChange` 中清理 `error?.code === 'invalid'`（保留 `conflict`/`in_use`/上游诊断提示）。
   - **独立关闭依据**：`e8dad732` 实测修改草稿与切换协议后表单级 `invalid` 告警即时清除；`bdba3eb1` 代码复审通过。

3. **`[F-03]`（Minor，confirmed — 已关闭）**
   - **位置**：`src/IM/frontend/src/features/settings/models/model-service-editor.tsx`（Round 1 `cbf7886cf`）
   - **触发条件与影响**：从其他协议带自定义参数值切换至 `Gemini API` 后，输入框按固定值规则禁用，需删行重加才能恢复固定参数值。
   - **Resolution**：在 `b11d3f492` 中保留不静默删改原则，同时在 Gemini 校验报错行内提供「重置为 Gemini 固定值 / Reset to Gemini fixed values」一键恢复按钮。
   - **独立关闭依据**：`e8dad732` 实测并审阅 `1280x900` 与 `390x844` 截图确认不静默修改、一键重置后清空错误且保留非 Gemini 行供显式处理；`bdba3eb1` 代码复审通过。

4. **`NOTE-2`（Non-blocking，confirmed — 已关闭）**
   - **位置**：`src/IM/frontend/src/features/settings/models/models-page.test.tsx`（Round 1 `cbf7886cf`）
   - **Resolution & 关闭依据**：`b11d3f492` 移除冗余 mock 并补全 UI 关闭推理等级发送 `reasoning_efforts: null` 的完整断言；`bdba3eb1` 确认关闭。

5. **`NOTE-1`（Non-blocking，confirmed — 保留为设计说明）**
   - **位置**：`packages/dsh-integration/src/standalone-model-retry.ts:108-122`
   - **说明**：验证阶段将 `normal` 重试收敛为 `maxRetries <= 1`、`initialDelayMs <= 500ms`、`maxDelayMs <= 1000ms`（`always` 转为 `maxRetries: 0`），既兼容既有单次瞬时重试测试，又确保明确上游错误在 ~1s 内返回而不拖成 75s 超时；`bdba3eb1` 确认无阻塞风险。

## 流程收口

- 重要目标和关键设计覆盖：`spec.md` 全部 5 项核心目标（自定义模型推理等级编辑、内置目录推理能力自动继承、4 协议及地址引导与 Anthropic `/v1` 提醒、同源保护的只读 `/models` 发现、脱敏闭集验证诊断）与五端对齐矩阵全部实现并闭合。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：3 份 delta-spec 已由 `bdba3eb1` 在 `corrected-delta` 核对一致（`aligned`），并已并入 `docs/specs/gateway/agent-capabilities.md`、`docs/specs/im/agents-nodes.md` 与 `docs/specs/im/ios-client.md`。
- 版本变化后保留 / 补验的判断与依据：Round 2 提交 `b11d3f492` 仅改动 3 个前端文件，未触及后端/契约/iOS/delta-spec；Web 交互体验由 `e8dad732` 在活栈实测关闭，前端代码与测试由 `bdba3eb1` 复审通过，其余已审维度按 `validation.md` 保留有效。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：在全部独立审查收口后，已执行 `./scripts/e2e-down.sh --wt /tmp/nano-e2e-feat-910`、停止本轮 mock LLM 上游进程，删除 `/tmp/nano-e2e-feat-910`、`/tmp/feat-910-review-shots` 与 `/tmp/nano-ios-build-feat-910`，并核实端口 `63242` 与 `63153` 已释放。开发 worktree `/Users/czj/Repos/nano-multiagent/.worktrees/feat-910-align-dsh-model-settings` 按规范保留至 PR 合入后由合并或接手任务清理。
- 交付范围与剩余事项：归档本 unit、推送分支 `unit/feat-910-align-dsh-model-settings` 并创建目标为 `develop` 的 PR，待人工审阅合入；不自动合入 PR。
