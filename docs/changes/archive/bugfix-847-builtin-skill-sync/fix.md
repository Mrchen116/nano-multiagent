# bugfix-847: 补齐开发流程的内置 Skill 同步要求并更新漂移的随包 Nano Skills

## Relations

- Related: `feat-614`, `feat-759`, `feat-791`, `feat-794`, `feat-796`, `feat-805`, `feat-817`, `feat-822`

## 原始报告

- 用户原话（2026-12-01）：
  > 我们现在的开发流程中，是不是遗漏了更新内置skill。 [Image: image.png; ref=image_45d5cbd0-4dfc-458e-9516-b3e58232fdb7] 这几个nano的skill是否和现在一致？
- 附件说明：截图展示 Agent Skill 列表中的 7 个 Nano 随包 Skill：`nano-agent-creation`、`nano-interactive-ui`、`nano-memory`、`nano-ongoing-work`、`nano-plugin-development`、`nano-role-agreement`、`nanoassistant-docs`。
- 补充确认（用户原话）：
  - 对「`tsx scripts/generate-interactive-ui.ts --check` 接入 CI」提出疑问后，确认该检查已位于 `src/IM/frontend/package.json` 的 `pretest`（`check:interactive-assets`），`nano-interactive-ui` 已有自动防漂移保障；对其余结论与方案表示认同：
  > 其他都认同。
  > 开一个unit，都做了吧

## 现象 / 复现

对照最新 `origin/develop`（`8a39fc5b1`）的实现与 `docs/specs/` 逐一核对 `packages/personal-assistant/assets/skills/` 中的 Nano 随包 Skills 及 `docs/development/change-workflow.md`，发现以下不一致：

1. **开发流程缺口**：`docs/development/change-workflow.md` 仅要求在设计阶段核对 `docs/specs/`、五端对齐矩阵和部署迁移，未要求在改动用户/Agent 可见工具、Feature 依赖、配置模型、渠道或工作模式时同步核对 `packages/personal-assistant/assets/skills/`。
2. **`nanoassistant-docs` 严重过时**（仅 `skills-tools-memory.md` 在 `feat-791` 中改过插件两行，其余 8 份 reference 停留在 2026-10-12 ~ 10-25）：
   - `references/skills-tools-memory.md` 仍教授已下线的旧 `memory` 工具及其 `user`/`memory` 双目标（`apps/node/src/capabilities.ts` 已过滤 `memory` 工具，默认已切换为 `document` 文档记忆 + `Dreaming` + `memory_maintenance`）；仍称启用 cron 只需选 `schedule_create`（实际 `cron_scheduling` 强制依赖全部 6 个 `schedule_*` 工具且被 `task_graph` 依赖）；工具清单停留在 `subagent`/`subagent_fork`/`workflow`，缺失 `delegate_worker`、`read_worker`、`task_graph`、`agent_creation`、`memory_maintenance`、`download_attachment`、`apply_patch`、`computer_use` 等。
   - `references/web-im-and-agents.md` 仍称 Agent 可配置 `system/custom prompt`（现行已统一为 `.nanoassistant/ROLE.md`，PA 不提供 `custom_prompt`）；仍称不同 owner 资源完全隔离（未覆盖团队/项目/私有三档协作范围 `team`/`project`/`owner_only`）；缺失 PA、Global vs SingleThread 工作模式、聊天内创建 Agent、交互式卡片与任务图/Work 视图，以及 iOS/macOS/Windows 客户端入口。
   - `references/gateway-and-channels.md` 仅覆盖飞书渠道，未覆盖已实现的个人微信渠道（`wechat:<agent_id>`）。
   - `references/automation.md` 仅对比 Heartbeat 与 Cron，完全缺失现行默认开启的 `proactive_planning`（两阶段主动筹划与 `proposed` 卡、`nano-proactive-care`）、`Dreaming` 夜间记忆整合以及 `task_graph` 事件驱动 `doing` 唤醒。
   - `references/overview.md`、`references/getting-started.md`、`references/troubleshooting.md` 停留在旧单租户 Web IM + Heartbeat/Cron 叙事，缺少桌面端零命令行接入、PA/数字员工分工、角色约定与新能力排障条目。
3. **`nano-plugin-development` 漏更只读检查工具**（停留在 2026-10-21）：
   - `feat-791` 已新增 `cordis_inspect_list` 与 `cordis_inspect_query`，将其纳入 `plugin_management` Feature 依赖（`packages/product-contracts/src/capabilities.ts`）并在 `packages/dsh-integration/src/plugin-development.ts` 的 `service` 主题说明中提及；但 `nano-plugin-development/SKILL.md` 仍写 "`describe_api` substitutes for DSH's broad Host/Client inspection tools in Nano"，全目录未提及 `cordis_inspect_list` / `cordis_inspect_query`。
4. **`nano-ongoing-work` 存在两处小缺口**：
   - `delegate_worker` 已支持 `action="stop"` 及（在开启 `computer_use` 时）`computer_request_ref` 参数（`packages/dsh-integration/src/global-mode.ts`），但 `SKILL.md` 仅提及 `start`/`send`；
   - 材料交付段落仅提及 `send_message(local_files=[...])`，未并列说明本地图片投递 `local_images`。

> 其余 4 个 Nano 内置 Skill（`nano-agent-creation`、`nano-interactive-ui`、`nano-memory`、`nano-role-agreement`）以及未出现在 `single_thread` 截图中的 `nano-proactive-care`，核实与最新 `origin/develop` 一致，本 unit 不改写它们。

## 根因

1. **流程根因**：本仓已有 `docs/specs/` delta-spec 规范与前端 `check:interactive-assets`（专门覆盖 `nano-interactive-ui` 生成物），但对于纯手工维护的随包产品 Skills（尤其是跨领域汇总手册 `nanoassistant-docs` 和跨 unit 演进的专项 Skill），`docs/development/change-workflow.md` 与 `change-*` 流程未设定设计与收尾阶段的同步检查点。
2. **引入历史与必须保住的不变量**：
   - `nanoassistant-docs`（最早可追溯至 `a3a842f21`）：定位为「回答当前安装版 Nano Personal Assistant 产品用法、配置或能力边界的按需路由手册」；**不变量**：① 保持 `SKILL.md` 轻量路由表 + 分主题 `references/*.md` 按需加载结构，不堆砌源码/内部实现细节；② 区分“产品规则”与“现场状态”，不编造未核实的运行事实；③ 不替代专项操作 Skill（如 `nano-plugin-development`、`nano-memory`、`nano-ongoing-work`、`nano-proactive-care`、`nano-role-agreement`、`nano-agent-creation`、`nano-interactive-ui`），只在手册层准确说明产品边界并正确指向对应 Skill。
   - `nano-plugin-development`（`feat-614`，`7befe5a79`）：源自 DSH `cordis-plugin-development`；**不变量**：① `describe_api` 仍是查找已安装公开 API 声明与 README 的入口，不引入未受支持的 Host 编辑或 DSH Web UI / MCP 承诺；② 新增 `cordis_inspect_list` / `cordis_inspect_query` 说明时须准确界定其为**只读**宿主服务/事件/配置 Schema 与工具契约检查能力，受静态工具选择和根会话/显式 `subagent_fork` 范围约束，不改变插件可信本地代码与 `restart-required` 语义。
   - `nano-ongoing-work`（`6903405c8`，经 `feat-667`/`feat-785`/`feat-817` 演进）：**不变量**：① 保持简洁可执行的根 Agent / Worker 边界，不退回冗余汇报或平行 Markdown 任务台账；② 补充 `delegate_worker(action="stop")`、`computer_request_ref` 与 `local_images` 时须严格对齐 `packages/dsh-integration/src/global-mode.ts` 实际参数与授权边界。
   - `docs/development/change-workflow.md`：**不变量**：遵循单源维护原则，清晰定义触发条件与检查时机，不引入机械重复的仪式性模板。

## 本次审查安排

本次改动不涉及运行时代码、协议、数据库或 canonical `docs/specs/` 契约变更，核心风险在于：① 更新后的内置 Skill 作为模型当轮实际可见的 Context，语义是否清晰、无旧概念残留、与真实工具/Feature/契约一致；② 流程规范与仓库链接完整性是否合规。

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| G1（独立代码与 Context 审查） | 1) 更新后的 `nanoassistant-docs`、`nano-plugin-development`、`nano-ongoing-work` 是否与 `origin/develop` 真实代码与 `docs/specs/` 一致、无旧契约/错误参数残留？<br>2) 站在消费这些 Skill 的 Agent 视角，路由清晰度、工具参数指引、权限边界与专项 Skill 分工是否无歧义或冗余冲突？<br>3) `docs/development/change-workflow.md` 新增条款是否准确、无过度仪式化且链接有效？ | `change-code-review` + `agent-context-review`（合并由同一未参与实现的独立审查者执行） | 审冻结提交完整 diff；审查者亲自通读修改后的 `SKILL.md` 及相关 `references/*.md` 全文并对照 `apps/node/src/capabilities.ts`、`packages/product-contracts/src/capabilities.ts`、`packages/dsh-integration/src/global-mode.ts`、`packages/dsh-integration/src/plugin-development.ts` 与相关 `docs/specs/`；结合 `./scripts/docs-check`、内置 Skill 打包/自举单测与 `check_change_unit_archived.py` 结果。 |

## 修复

- `934b24deb`：建立 `bugfix-847-builtin-skill-sync` 首文档并在 `docs/development/change-workflow.md` 补充 `### 随包内置 Skill 同步` 与收尾核对要求（覆盖触发条件、专项 Skill、`nanoassistant-docs`、前端 `check:interactive-assets` 自动生成的 `nano-interactive-ui` 及 `agent-context-review` 归属）。
- `d2ae1035d`：对齐 3 组漂移的随包内置 Skills 至当前 `origin/develop` 契约与实现：
  - `nano-plugin-development/SKILL.md`、`references/services-events.md`：补充只读宿主检查工具 `cordis_inspect_list` / `cordis_inspect_query`（随 `plugin_management` 联动或单独启用，受根会话/显式 `subagent_fork` 范围约束）并更新客户端列表。
  - `nano-ongoing-work/SKILL.md`：补充 `delegate_worker(action="stop", worker_id)`、启用 `computer_use` 时的 `computer_request_ref` 参数，以及本地图片投递参数 `send_message(local_images=[...])`。
  - `nanoassistant-docs/SKILL.md` 及 `references/{overview,getting-started,web-im-and-agents,skills-tools-memory,gateway-and-channels,automation,troubleshooting}.md`：移除已下线的旧 `memory` 工具与 `custom_prompt`，补齐文档记忆 + Dreaming + `memory_maintenance`、`.nanoassistant/ROLE.md`、Desktop/iOS 客户端、个人/公司空间与 `team`/`project`/`owner_only` 三档协作范围、PA 与 `global`/`single_thread` 模式、Feature 依赖矩阵、Web 搜索 provider 优先级、个人微信外部渠道、Proactive Planning / Task Graph 主动机制以及对应排障条目。
- `02159124e`：修复 G1 独立审查发现的 `F1`–`F4`（明确 `work_mode` 创建后不可修改；修正权限卡仅保留允许本次/拒绝及 `single_thread` / `global` / 外部 CLI Worker 审批边界；明确 `project` 与 `owner_only` 在外部渠道均仅限绑定主人 1:1 私聊；同步 `getting-started.md` 的 Node.js 24.22.1 LTS 要求）。

## 验证

- 文档完整性与路由校验：`./scripts/docs-check` 通过（`246 maintained Markdown sources, 74 required routes`，覆盖归档后最终态再次复跑）。
- 内置 Skill 自举/刷新单测：`pnpm exec vitest run packages/personal-assistant/tests/builtin-skills.test.ts` 通过（2/2）。
- 平台对齐检查：`python3 scripts/check_platform_parity.py --base-ref origin/develop --head-ref unit/bugfix-847-builtin-skill-sync --head-sha HEAD` 通过。
- 归档检查：`python3 scripts/check_change_unit_archived.py --head-ref unit/bugfix-847-builtin-skill-sync` 通过。
- 独立代码 + Context 审查（G1）：独立审查者通读全部修改后的 `SKILL.md` 与 `references/*.md` 并逐项核对代码与 `docs/specs/`，首轮发现 `F1`–`F4`；于 `02159124e` 全部修复并经独立复验关闭，`pass`（详见 `review.md`）。
