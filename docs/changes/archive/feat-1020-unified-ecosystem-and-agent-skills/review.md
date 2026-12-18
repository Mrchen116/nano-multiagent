# feat-1020-unified-ecosystem-and-agent-skills: Review

## 范围与版本

- 本次问题与需求/设计位置：[spec.md](spec.md)、[design.md](design.md)、[design-review.md](design-review.md)、[specs/gateway/agent-capabilities.md](specs/gateway/agent-capabilities.md)
- 实际 `executed_base` / `validated_at`：`e1eeb4ff8` / `1bdf7a99f`
- 最终 `effective_base` / `effective_through` 与保留依据：`e1eeb4ff8` / `1bdf7a99f`（`origin/develop` 未前进，Round 1 验证面在无代码变动的区域由 Round 2 增量复审沿用，修复项 `F1`–`F4` 及刷新后的 DSH wire 抓包与真模型三对照实测均在 `1bdf7a99f` 独立复核通过）
- 整体结论：Approved

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 代码实现正确性、需求覆盖、边界隔离与回归防护（全量 diff + `21a50a75e..1bdf7a99f` 补丁闭环） | `change-code-review`（独立 Gate 4 Reviewer，Round 1 `full` + Round 2 `closure` / `patch`） | pass | 533 文件全量改动与 `1bdf7a99f` 补丁逐项复核无遗留缺陷；`pnpm build`（含 `build-node-release.mjs`）PASS；6 个核心 Vitest 套件（30/30）、18 套件全量回归、Python 契约测试（27/27）、前端 Vitest（32/32）与 `scripts/docs_check.py` 均通过。 |
| 初始上下文减负、DSH/CLI 防截断、三对照真模型触发与 KV Cache 稳定性 | `agent-context-review`（独立 Gate 4 Reviewer，Round 1 `full` + Round 2 `closure`） | pass | 基于 `1bdf7a99f` 真实 DSH wire 抓包实测 4 组变体初始上下文下降 `1,416–1,530` tokens（`cl100k`）/ `1,111–1,228` tokens（`o200k`），技能目录条目由 `38→10`（Global）与 `41→13`（PA）；`nano-ecosystem` 条目 `lineLen=319`、`truncated=false`，7 生态前置在 150 字符内，外部 CLI 160 字符裁切不丢失任何生态；真模型 `deepseek:deepseek-v4-flash` 11 次 HTTP 200 实测验证 `real-daily` 零误触、`real-unsupported`（美团外卖）诚实拒绝、`real-feishu` 仅读 `references/lark.md` + 只读探测并准确引用注入绝对路径，全链路 KV cache 命中。 |
| 端到端产品旅程与 13 项 `spec.md` Scenario 覆盖（1.1–1.3、2.1–2.4、3.1–3.3、4.1–4.3） | `product-journey-review`（独立 Gate 4 Reviewer，Round 1 `full` + Round 2 `closure`） | pass | 全部 13 项场景通过：Global/PA 统一发现 `nano-ecosystem` 且 Worker/`single_thread` 隐藏、旧名 `nano-pa-ecosystem` 禁用归一化、27 个随包 `lark-*` 删除与启动自动清理、三层安装落点与 `agentHome/skills/` 跨 Agent 隔离及删除清理、`sharedToolsRoot` 共享工具目录、老节点 `lark-cli` 与存量携程凭证平滑兼容、`nano-agent-creation` 移入 `personal/` 与 `conversation-skill-distiller` 独立 `single-thread/` 物理隔离。 |
| 最终 delta-spec 与实现及 canonical spec 一致性校对 | `corrected-delta`（独立 Gate 4 Reviewer，Round 2 `closure`） | aligned | `specs/gateway/agent-capabilities.md` 中 `REMOVED` / `ADDED` / `MODIFIED` 条款与 `docs/specs/gateway/agent-capabilities.md` 及 `1bdf7a99f` 已验证实现完全一致。 |

### 关键场景复核

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| creation/Web | retained | src/IM/frontend/src/features/settings/agents/cli-main-runtime.test.tsx | 本次仅将 `nano-agent-creation` 内置 Skill 文件从 `assets/skills/` 迁移至 `assets/personal-skills/`（仍仅面向 PA 根会话提供），未改动 Web 助手创建交互、字段契约或提交流程；已在当前分支独立复跑 `cli-main-runtime.test.tsx` 全量通过。 |
| creation/iOS | retained | src/IM/ios/Tests/AssistantCreationRecoveryTests.swift | 本次仅调整节点侧内置 Skill 托管分区并保持 `creation` 跨端 HTTP/WS 协议与创建表单契约零变更，未修改 `src/IM/ios/` 实现；既有 iOS 助手创建与恢复测试契约保持有效。 |

## Findings 与关闭

Round 1 独立审查发现 4 项问题（`1 CRITICAL / 2 WARNING / 1 INFO`），已全部在 `1bdf7a99f` 修复并由同一独立 Gate 4 Reviewer 在 Round 2 逐项独立核验关闭，当前存活 findings 为 **0**。

| ID | 级别 | 位置与问题 | 修复提交与独立关闭依据 |
|---|---|---|---|
| F1 | CRITICAL | `packages/personal-assistant/assets/skills/nano-ecosystem/SKILL.md:3` frontmatter `description` 超过 DSH 500 字符及外部 CLI 160 字符截断上限，导致首轮目录丢失飞书等生态关键词 | `1bdf7a99f` 将 `description` 收紧至 300 字符并将全部 7 个生态前置在前 150 字符内；补充 DSH 与外部 CLI 双端防截断单测并复跑刷新后的 4 组 `captured_after/*.json`（`lineLen=319`, `truncated=false`），Round 2 独立确认 `closed`。 |
| F2 | WARNING | 首轮真模型实测记录 `responsePreview` 截断工具调用细节，且缺少纯日常问答零误触对照 | `1bdf7a99f` 复测脚本完整解析 SSE `toolUses` / `incomingToolResults` 并补齐 `real-daily` / `real-unsupported` / `real-feishu` 三对照 11 次真模型调用，Round 2 独立审阅完整 393 行 JSON 轨迹确认 `closed`。 |
| F3 | WARNING | `apps/node/src/configuration.ts` 中 `NodeConfiguration.read()` / `write()` 未同步预建 `agentHome/skills/` 目录 | `1bdf7a99f` 恢复 `read()`（按 `!deletions.has(agent.agent_id)` 保护）与 `write()` 对 `agentSkillsDir` 的 `mkdir(..., { recursive: true })` 预建，并在 `apps/node/tests/configuration.test.ts` 隔离 `NANO_OWNER_CONFIG_ROOT`；16/16 用例通过，Round 2 独立确认 `closed`。 |
| F4 | INFO | `packages/dsh-integration/src/capability-state.ts` 中 `CAPABILITY_SENSITIVE_FIELDS` 缺少 `sharedToolsRoot` | `1bdf7a99f` 补入 `'sharedToolsRoot'`，`bugfix-994-settings-save-isolation.test.ts` 7/7 通过，Round 2 独立确认 `closed`。 |

- 存活 findings：无（0 CRITICAL / 0 WARNING / 0 INFO）

## 流程收口

- 重要目标和关键设计覆盖：已覆盖全部 4 组目标（统一 `nano-ecosystem` 入口与旧名兼容、移除 27 个随包 `lark-*` 与按需安装、三层隔离落点与 `agentHome/skills/` + `sharedToolsRoot`、内置 Skill 5 分区物理隔离）及全部 13 项 `spec.md` Scenario。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对：aligned（已核对 `specs/gateway/agent-capabilities.md` 并准备归并至 `docs/specs/gateway/agent-capabilities.md`）
- 版本变化后保留 / 补验的判断与依据：`origin/develop` 仍为 `e1eeb4ff8`；未受 `21a50a75e..1bdf7a99f` 影响的验证面沿用 Round 1 证据，受影响路径与真模型/抓包上下文均已在 `1bdf7a99f` 重新构建并复验通过。
- 关键旅程录屏：不适用（本次不涉及 Web/Desktop/iOS 前端布局、视觉或交互流改动）
- 测试资源回收结果：本轮单元测试、DSH wire 抓包与真模型对照均在隔离临时目录运行，退出后已自动清理，无残留节点进程或端口占用；保留独立开发 worktree `/Users/czj/Repos/nano-multiagent-wt-feat-1020`（分支 `unit/feat-1020-unified-ecosystem-and-agent-skills`），待 PR 合并后按规则清理。
- 交付范围与剩余事项：完成 canonical spec 归并、归档至 `docs/changes/archive/feat-1020-unified-ecosystem-and-agent-skills/`、通过本地全量归档与多端门禁脚本，随后推送分支并向 `develop` 提 PR。
