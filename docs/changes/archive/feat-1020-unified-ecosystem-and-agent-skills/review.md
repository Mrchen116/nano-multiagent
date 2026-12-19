# feat-1020-unified-ecosystem-and-agent-skills: Review

## 范围与版本

- 本次问题与需求/设计位置：[spec.md](spec.md)、[design.md](design.md)、[design-review.md](design-review.md)、[specs/gateway/agent-capabilities.md](specs/gateway/agent-capabilities.md)
- 实际 `executed_base` / `validated_at`：`e1eeb4ff8` / `81d50613b`
- 最终 `effective_base` / `effective_through` 与保留依据：`e1eeb4ff8` / `81d50613b`（`origin/develop` 未前进；Round 1/2 在 `1bdf7a99f` 验收的运行时、隔离与多端基线保持有效，PR 后按用户补充确认 Q5/Q6 扩展的主动推荐闭环、飞书直连官方仓库全套安装与未收录服务开放寻源变更已在 `81d50613b` 完成全量 4 组零剧透 `codexOAuth:gpt-6.2-sol` + `codexOAuth:gpt-6-luna` 真模型实测与 Round 3 独立增量复审通过）
- 整体结论：Approved

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 代码实现正确性、需求覆盖、边界隔离与回归防护（全量 diff + `21a50a75e..1bdf7a99f` + `461493eac..81d50613b`） | `change-code-review`（独立 Gate 4 Reviewer，Round 1 `full` + Round 2 `closure` + Round 3 `delta`） | pass | 全量改动与 Round 3 10 文件增量（`SKILL.md`、`references/{lark,douyin,fliggy,meituan-paotui}.md`、`spec.md` Q5/Q6、delta/canonical spec 及回归单测）逐项复核无遗留缺陷；`pnpm build`、6 个核心 Vitest（30/30）、前端核心 Vitest（27/27）、Python 契约测试（27/27）与 `scripts/docs_check.py` 全绿。 |
| 初始上下文减负、DSH/CLI 防截断、零剧透真模型触发与 KV Cache 稳定性 | `agent-context-review`（独立 Gate 4 Reviewer，Round 1 `full` + Round 2 `closure` + Round 3 `delta`） | pass | 4 组 DSH wire 抓包实测初始上下文下降 `1,416–1,530` tokens（`cl100k`）/ `1,111–1,228` tokens（`o200k`），技能目录 `38→10`（Global）/ `41→13`（PA）；更新后 `nano-ecosystem` frontmatter `description` 共 302 字符（< DSH 500 字符上限）、7 大生态位于前 156 字符（< 外部 CLI 160 字符裁切上限）；`codexOAuth:gpt-6.2-sol` + `codexOAuth:gpt-6-luna` 62 步真模型抓包与 `deepseek:deepseek-v4-flash` 11 步对照全绿。 |
| 端到端产品旅程（含 Q5/Q6 零剧透 4 组真模型旅程与 13 项 `spec.md` Scenario） | `product-journey-review`（独立 Gate 4 Reviewer，Round 1 `full` + Round 2 `closure` + Round 3 `delta`） | pass | `codexOAuth:gpt-6.2-sol` + `codexOAuth:gpt-6-luna` 4 组零剧透实测全通过：① 飞书 Turn 1 主动推荐装全套私有 Skills 并询确认 → Turn 2 用户仅回「需要，帮我接上吧」即由 Worker 浅克隆 `https://github.com/larksuite/cli.git` 落位全部 **25 个官方 `lark-*` Skills**（0 破损软链、`git status == ""`、`~/.agents/skills/` 未改、`feishuCaps=25`、兄弟 `otherCaps=0`）→ Turn 3 同会话零重启并行调用 `lark-calendar`/`lark-doc`/`lark-meeting`/`lark-shared` → Turn 4 新会话直调 `lark-base`；② 抖音零剧透主动推荐并完整披露 4 项限制（0 提前安装）；③ 日常编码问答 0 次触发 `nano-ecosystem`；④ 美团外卖明确区分跑腿≠外卖、0 私装并主动询问是否上网查替代方案。 |
| 最终 delta-spec 与实现及 canonical spec 一致性校对 | `corrected-delta`（独立 Gate 4 Reviewer，Round 3 `delta`） | aligned | 归档 `specs/gateway/agent-capabilities.md` 与 canonical `docs/specs/gateway/agent-capabilities.md` 与 `spec.md` Q5/Q6 及 `81d50613b` 已验证实现逐字一致。 |

### 关键场景复核

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| creation/Web | retained | src/IM/frontend/src/features/settings/agents/cli-main-runtime.test.tsx | 本次仅将 `nano-agent-creation` 内置 Skill 文件从 `assets/skills/` 迁移至 `assets/personal-skills/`（仍仅面向 PA 根会话提供），未改动 Web 助手创建交互、字段契约或提交流程；已在当前分支独立复跑 `cli-main-runtime.test.tsx` 全量通过。 |
| creation/iOS | retained | src/IM/ios/Tests/AssistantCreationRecoveryTests.swift | 本次仅调整节点侧内置 Skill 托管分区并保持 `creation` 跨端 HTTP/WS 协议与创建表单契约零变更，未修改 `src/IM/ios/` 实现；既有 iOS 助手创建与恢复测试契约保持有效。 |

## Findings 与关闭

Round 1 独立审查发现 4 项问题（`1 CRITICAL / 2 WARNING / 1 INFO`），已在 `1bdf7a99f` 全部修复并经 Round 2 独立关闭；PR 后真模型全套安装实测进一步暴露 `npx -y skills add larksuite/cli` 经第三方 `skills.sh` 时误报高危扫描阻断安装的问题，已在 `81d50613b` 改为直连官方仓库 `git clone --depth 1 https://github.com/larksuite/cli.git` 并经 Round 3 独立复审确认 **0** 存活 findings。

| ID | 级别 | 位置与问题 | 修复提交与独立关闭依据 |
|---|---|---|---|
| F1 | CRITICAL | `packages/personal-assistant/assets/skills/nano-ecosystem/SKILL.md:3` frontmatter `description` 超过 DSH 500 字符及外部 CLI 160 字符截断上限，导致首轮目录丢失飞书等生态关键词 | `1bdf7a99f` 收紧并前置 7 生态，补充 DSH/CLI 双端防截断回归单测；`81d50613b` 同步开放寻源描述后仍保持 302 总长 / 156 字符前段，Round 2 & 3 独立确认 `closed`。 |
| F2 | WARNING | 首轮真模型实测记录 `responsePreview` 截断工具调用细节，且缺少纯日常问答零误触对照 | `1bdf7a99f` 补齐完整 SSE `toolUses` 三对照；`81d50613b` 进一步升级为 `codexOAuth:gpt-6.2-sol` + `codexOAuth:gpt-6-luna` 62 步 4 组零剧透真模型全链路实测，Round 2 & 3 独立确认 `closed`。 |
| F3 | WARNING | `apps/node/src/configuration.ts` 中 `NodeConfiguration.read()` / `write()` 未同步预建 `agentHome/skills/` 目录 | `1bdf7a99f` 恢复 `read()` / `write()` 预建并隔离测试 `NANO_OWNER_CONFIG_ROOT`，16/16 通过，Round 2 独立确认 `closed`。 |
| F4 | INFO | `packages/dsh-integration/src/capability-state.ts` 中 `CAPABILITY_SENSITIVE_FIELDS` 缺少 `sharedToolsRoot` | `1bdf7a99f` 补入 `'sharedToolsRoot'`，`bugfix-994-settings-save-isolation.test.ts` 7/7 通过，Round 2 独立确认 `closed`。 |

- 存活 findings：无（0 CRITICAL / 0 WARNING / 0 INFO）

## 流程收口

- 重要目标和关键设计覆盖：已覆盖全部 4 组原始目标与 Q5/Q6 补充决策（全生态主动推荐闭环、飞书直连官方仓库默认装齐私有 `lark-*`、未收录服务不私装且主动询问帮找方案、三层隔离落点与内置 Skill 5 分区物理隔离）。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对：aligned（已与 canonical `docs/specs/gateway/agent-capabilities.md` 同步一致）
- 版本变化后保留 / 补验的判断与依据：`origin/develop` 仍为 `e1eeb4ff8`；未受 `461493eac..81d50613b` 影响的验证面沿用 Round 1/2 证据，受影响的指引、单测与全部 4 组零剧透真模型旅程均已在 `81d50613b` 重新构建并复验通过。
- 关键旅程录屏：不适用（本次不涉及 Web/Desktop/iOS 前端布局、视觉或交互流改动）
- 测试资源回收结果：本轮单元测试、DSH wire 抓包与 62 步 `gpt-6.2-sol` + `gpt-6-luna` 真模型实测均在隔离临时目录运行，退出后已自动清理，无残留节点进程或端口占用；保留独立开发 worktree `/Users/czj/Repos/nano-multiagent-wt-feat-1020`（分支 `unit/feat-1020-unified-ecosystem-and-agent-skills`），待 PR #808 合并后按规则清理。
- 交付范围与剩余事项：推送 `81d50613b` 及本 `review.md` 更新至 PR #808，等待合并后按规则回收 worktree。
