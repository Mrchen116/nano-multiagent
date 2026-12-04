# bugfix-847-builtin-skill-sync: Review

## 范围与版本

- 本次问题与需求/设计位置：`docs/changes/archive/bugfix-847-builtin-skill-sync/fix.md`（Bugfix lite，无 canonical `docs/specs/` delta）
- 实际 `executed_base` / `validated_at`：`8a39fc5b1` / `02159124e`（首轮受审 `d2ae1035d`，修复后复审 `02159124e`）
- 最终 `effective_base` / `effective_through` 与保留依据：`8a39fc5b1` / 归档收尾提交（`02159124e` 之后仅含 `fix.md` 回填、`review.md` 归集与目录归档移动，未修改任何受审 Skill 正文或流程文档，原 `pass` 结论完整保留）

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 更新后的 `nanoassistant-docs`、`nano-plugin-development`、`nano-ongoing-work` 与 `origin/develop` 代码及 `docs/specs/` 一致，无旧契约/错误参数残留 | `change-code-review`（独立审查者 `e523da06-3742-4e0e-baab-a7e8ee31a93d`，full `8a39fc5b1..d2ae1035d` + closure/patch `d2ae1035d..02159124e`） | pass | 亲自通读全部修改文件并核对 `packages/product-contracts/src/capabilities.ts`、`apps/node/src/capabilities.ts`、`apps/node/src/configuration.ts`、`packages/dsh-integration/src/{global-mode,plugin-development,workspace-tools,web,index}.ts`、`apps/im-server/src/{control,gateway,chat-streaming,worker-permission-cards}.ts` 与对应 `docs/specs/`；首轮 `F1`–`F4` 于 `02159124e` 全部关闭，无存活 finding |
| 站在消费这些 Skill 的 Agent 视角，路由清晰度、工具参数指引、权限边界与专项 Skill 分工无歧义或冲突 | `agent-context-review`（同一独立审查者 `e523da06-3742-4e0e-baab-a7e8ee31a93d`，静态 Skill 正文审查模式，full + patch `d2ae1035d..02159124e`） | pass（静态范围） | 亲自通读全部修改后的 `SKILL.md` 及 `references/*.md`；确认单跳路由清晰、专项 Skill 分工明确、权限与审批边界一致。**限制**：未运行真实 LLM 消费或出站请求抓包，模糊提问下的实测路由召回与运行态缓存未验证 |
| `docs/development/change-workflow.md` 新增条款准确、无过度仪式化且链接完整；校验脚本与自举单测通过 | `change-code-review`（独立审查者）+ 主 Agent 本地运行校验 | pass | 独立核对 `change-workflow.md` 全部相对链接与锚点；`./scripts/docs-check`（246 sources / 74 routes）、`packages/personal-assistant/tests/builtin-skills.test.ts`（2/2）、`check_platform_parity.py` 与 `check_change_unit_archived.py` 均通过 |

## Findings 与关闭

- **F1**（`blocking` / `CONFIRMED`）：`packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md:54` 将 `工作模式` 列为可修改配置项，与 `work_mode` 创建后不可变契约冲突（`apps/node/src/configuration.ts:171`、`apps/im-server/src/control.ts:404`）。
  - Resolution（`02159124e`）：从可修改项中移除 `工作模式`，明确说明 `work_mode` 与 `workspace_root` 创建后固定，如需更换请新建 Agent。
  - Closure：独立审查者于 `02159124e` 复核全文确认 **closed**。
- **F2**（`blocking` / `CONFIRMED`）：`packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md:34` 保留已退役的权限卡按钮（`仅本会话允许`、`总是允许`），并漏写 `single_thread` 与 `global`/外部 CLI Worker 的审批分流边界。
  - Resolution（`02159124e`）：更新 `web-im-and-agents.md:34` 并同步对齐 `gateway-and-channels.md:50`，明确权限卡仅提供允许本次/拒绝（可附理由），聊天/飞书/微信审批适用于 `single_thread`，`global` 拦截回报主 Agent，外部 CLI Worker 升级卡仅发往主人内部 IM 私聊。
  - Closure：独立审查者于 `02159124e` 复核全文确认 **closed**。
- **F3**（`blocking` / `CONFIRMED`）：`packages/personal-assistant/assets/skills/nanoassistant-docs/references/gateway-and-channels.md:21` 仅对 `owner_only` 说明外部渠道限制，遗漏 `project` 协作范围在外部渠道同样仅服务绑定主人 1:1 私聊的规则（`docs/specs/gateway/external-channels.md:547,553-556`）。
  - Resolution（`02159124e`）：明确仅 `team` 允许飞书群聊及非绑定主人外部单聊，`project` 与 `owner_only` 均严格限于绑定主人 1:1 私聊并预拦截外发。
  - Closure：独立审查者于 `02159124e` 复核全文确认 **closed**。
- **F4**（`non-blocking` / `CONFIRMED`）：`packages/personal-assistant/assets/skills/nanoassistant-docs/references/getting-started.md:15` 仍写旧版 `Node.js 22.19+（或 24+）`，与 `package.json` `engines`（`^24.22.1 || ^26.12.1`）不符。
  - Resolution（`02159124e`）：更新为 `Node.js 24.22.1 LTS（package.json engines 为 ^24.22.1 || ^26.12.1）`。
  - Closure：独立审查者于 `02159124e` 复核确认 **closed**。

最终存活 findings：无。

## 流程收口

- 重要目标和关键设计覆盖：已补齐开发流程内置 Skill 同步要求，并对齐 3 组漂移内置 Skill；4 个本已一致的 Nano Skill 及 `nano-proactive-care` 保持未扰动。
- 开放问题 / pending / inconclusive：无阻塞开放问题；`agent-context-review` 为静态正文审查（未执行实机 LLM 消费轨迹，已在限制中明示）。
- 最终 delta 校对（适用时）：`no spec delta`（独立审查者已确认）。
- 版本变化后保留 / 补验的判断与依据：修复提交 `02159124e` 已由独立审查者完成 closure + 增量 `agent-context-review` 复验；后续仅归档收尾文档提交，未改动任何 Skill 或流程正文，结论保留有效。
- 测试资源回收结果 / 例外保留项、owner 与回收触发：本 unit 未启动后台服务进程或外部临时环境；开发 worktree `.worktrees/bugfix-847-builtin-skill-sync` 按规则在 PR 合入前保留供审查与后续修改，待 PR 合入后清理。
- 交付范围与剩余事项：推送 `unit/bugfix-847-builtin-skill-sync` 并创建指向 `develop` 的 PR，交由远端 CI 与人工审查合并。
