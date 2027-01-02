# Review: feat-1216-agent-deletion-ux-and-pa-deletion

## 整体结论

- 最终结论: Approved
- validated_at: bae7767fca660d9cd6bf847ee179d56aa50ac34b
- executed_base: f99394e576cf5573bcdbd2b01cbefa74b4f53122
- effective_base: f99394e576cf5573bcdbd2b01cbefa74b4f53122
- effective_through: bae7767fca660d9cd6bf847ee179d56aa50ac34b

## 范围与版本

- Change Unit: `feat-1216-agent-deletion-ux-and-pa-deletion`
- 分支: `unit/feat-1216-agent-deletion-ux-and-pa-deletion`
- 独立审查编组:
  - 编组 1（`change-code-review` + `agent-context-review`）：独立审查者 `d99e238a-54df-4a9f-97fb-f43eb0ee070a`（R1 提出 F1–F4，R2 closure 复审 `bae7767fc` 裁决 `Approved`）
  - 编组 2（`product-journey-review` + `frontend-experience-review`）：独立审查者 `3b34e1c4-e2bd-40af-ae9f-beb3d907926d`（R1 提出 G2-1/G2-2/G2-4 及非阻塞 G2-3，R2 closure 复审 `bae7767fc` 裁决 `Approved`）

## 审查结果

| 审查项 / Scenario / 能力 | 能力 / 执行者 | 判断 | 依据与证据位置 |
|---|---|---|---|
| 代码正确性、契约对齐与架构红线 | `change-code-review`（编组 1） | pass | IM 单事务先停后删编排、`pending` PA 门禁、`retryDeletion` 与重连能力位过滤、PA 全表外键顺序清理（含 `pa_reply_drafts`/未引用 `pa_operations`/`is_pinned=0`/保留 `pa_delegated_messages`）、Node PA 1:1 独占分区 `shutdown()` 卸载与 `disposePartition`、`pa_deletion_v1` 协商、`packages/dsh-integration` 零越权改动均通过；`pnpm inventory:contracts`（0 错误）、`pnpm check:client-contracts`、`pnpm typecheck`、`pytest tests/contract/test_runtime_dependency_contract.py`（17/17）、IM/Node Vitest（22/22）、前端 Vitest（68/68）、iOS `AgentStatusParityTests`（10/10）与 `AssistantCreationRecoveryTests`（15/15）全过。 |
| 随包文档与 Skills 真实模型可见上下文 | `agent-context-review`（编组 1） | retained | R1 在隔离活栈 `http://127.0.0.1:54765` 对在线 PA `pa_fdb77e44d139`（`c_dmhfn0`，模型 `codexOAuth:gpt-6.2-sol`，主会话 `69ca12d4-1921-4632-b7ef-3ddd47eec119`）实发 2 轮真实交互并通读 `session.v4.jsonl.zstd` 全部 84 条原生记录与节点磁盘 3 份 `builtin-skills/` 文件，确认模型准确指引「管理 ▾ → 删除助手」与设置页底部「删除助手」、准确说明原私聊取消置顶转只读与重建为全新 PA、且严格拒绝代删与迁移；R1→R2 间 `packages/personal-assistant` 零变更，结论有效沿用。 |
| 真实隔离栈端到端删除与 PA 重建旅程 | `product-journey-review`（编组 2） | pass | 在隔离 `--profile daily` 活栈（`http://127.0.0.1:54765`）通过真实 Chromium（`1440×900` 与 `410×840`）完成全部主链路与复审闭环：运行中取消保留草稿、一步停删普通/Global 助手（`daily-zen`、`daily-growth`、以及 `?view=work` 子页 `daily-family`）且同节点其他助手正常、停用后立即删除简洁流程（G2-1）、节点短暂停止后离线可见原因与恢复在线（G2-2）、PA 删除后原私聊 `c_q5ak8h` 取消置顶转只读历史并恢复聊天/助手双侧「创建个人助手」入口及重建全新 PA `c_dmhfn0`。 |
| 界面自明性、原型 `P1–P4` 对齐与窄屏体验 | `frontend-experience-review`（编组 2） | pass | 实机宽屏（`1440×900`）与窄屏（`410×840`，`scrollWidth === innerWidth === 410`）逐项兑现 `prototype.html` `P1–P4`：运行中极简「管理 ▾ → 删除助手」、已停用「启用 + 删除助手」、设置页底部柔和常规边框「删除助手」卡片与中性目录锚点（无“危险操作”字样、全域统一按钮名「删除助手」）、页内连续进度无跳白且无横幅叠显、离线原因左对齐、`设备在线` 单行不折行、全流程 `pageerrors: 0`。 |
| Delta-Spec 校对（`agents-nodes.md`、`personal-agent.md`、`service-lifecycle.md`） | `change-code-review`（编组 1） | aligned | R2 关闭 F1 后 3 份 delta-spec 与实现、测试及既有 canonical 契约完全一致，`docs/specs/gateway/personal-agent.md` 确认 `no spec delta`。 |
| Scenario: 运行中的普通、Global 与个人助手均显示明确删除入口 | 编组 1 + 编组 2 | pass | Web/Desktop 全管理子页页头与设置页底部、iOS `AgentConfigView` / `PersonalAgentManagementView` 均常驻带文字「删除助手」。 |
| Scenario: 电脑离线或版本不支持时保留入口并说明原因 | 编组 1 + 编组 2 | pass | IM `node_offline` / `node_upgrade_required` + 活栈停节点实测与单测证实入口可见禁用并就地展示明确中文/英文原因。 |
| Scenario: 非所有者与 Agent 自身不可见也不可操作 | 编组 1 | pass | 服务端 `authorized` 对非所有者与 `agent:*`（同 `owner_id`）均返回 403 `agent_owner_required`，非所有者 UI 不渲染删除入口，`agent-deletion-ux-and-pa.test.ts` 已锁回归。 |
| Scenario: 对运行中的 Agent 一键发起停止并永久删除 | 编组 1 + 编组 2 | pass | 单事务停删编排与真实活栈 `daily-zen` / `daily-growth` / `daily-family`（含 `?view=work`）实测一步确认后页内进度直至返回列表，同节点其他 Agent 不受影响。 |
| Scenario: 取消删除不产生副作用 | 编组 2 | pass | 活栈实测编辑草稿后打开删除弹窗点取消，原运行状态与未保存草稿完整保留。 |
| Scenario: 已停用 Agent 的删除流程保持简洁 | 编组 2 | pass | R2 实测 `daily-family` 停用后 250ms 内立即点击「删除助手」，底部卡片与弹窗即时收敛为已停用简洁文案与最新 `revision`。 |
| Scenario: 配置错误或运行异常的在线 Agent 仍可删除 | 编组 1 | pass | `agent-deletion-ux-and-pa.test.ts` 验证 `agent.deletion.preview` 超时/失败不阻塞 `GET/POST /deletion`，前端 `live_capabilities: null` 不阻塞删除入口。 |
| Scenario: 停止或清理中途断网或失败时状态真实且可原地重试 | 编组 1 | pass | IM 单测覆盖停止失败/清理失败及 `/deletion/retry` 沿用原确认范围恢复，前端 `feat-1216-deletion-ux.test.tsx` 覆盖 `failure_stage: stop/cleanup` 横幅与原地重试提交。 |
| Scenario: 确认并永久删除个人助手 | 编组 1 + 编组 2 | pass | IM 全表外键清理 + Node PA 1:1 独占分区卸载回收 + 活栈核实旧 PA 分区目录物理清除、重连不复活。 |
| Scenario: 删除个人助手后保留原私聊为只读历史并恢复创建入口 | 编组 1 + 编组 2 | pass | 活栈核实原 PA 私聊 `c_q5ak8h` `is_pinned: false`、保留消息与只读副文案，助手列表与聊天列表双恢复「创建个人助手」。 |
| Scenario: 删除后重新创建全新个人助手不串用旧状态 | 编组 1 + 编组 2 | pass | 活栈从助手列表重建全新 PA `pa_fdb77e44d139` / `c_dmhfn0`，独立置顶且可正常对话，旧历史隔离不串用。 |
| Scenario: Web、桌面端与原生 iOS 对齐核心删除体验 | 编组 1 + 编组 2 | pass | Web/Desktop 共享实现经实机宽窄屏验证；iOS 原生同步实现与 `AgentStatusParityTests`（10/10）及全量 `build.sh test` 通过。 |

### 跨端对齐核验

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| creation/iOS | retained | src/IM/ios/Tests/AssistantCreationRecoveryTests.swift | Web 端仅修复 `PersonalAgentDialog` 异步节点 prop 初始态竞态；iOS `PersonalAssistantSetup.swift:148-240` 在视图内异步拉取 `onboarding` 节点，无此竞态且 `AssistantCreationRecoveryTests` 15/15 通过，沿用既有 iOS 创建实现。 |

## 历史问题与关闭

| ID | 提出方 | 严重度 | 状态 | 处置与关闭依据 |
|---|---|---|---|---|
| F1 | 编组 1 | High | closed | `agent-profile-page.tsx` 修复 `?view=work` 所有者管理态追踪、完成态回跳 `/settings/agents` 与缓存清理，并消除与生命周期横幅叠显（提交 `bae7767fc`；编组 1 单测与编组 2 活栈 `daily-family?view=work` 415ms 实测均关闭）。 |
| F2 | 编组 1 | High | closed | 基于 `origin/develop`（`f99394e57`）整理分支提交历史，彻底移除 2 个误混入的 `feat-1217-chat-deletion` 提交，编组 1 核实 0 个 1217 文件残留。 |
| F3 | 编组 1 | Medium | closed | 在 `agent-deletion-ux-and-pa.test.ts`、`feat-1216-deletion-ux.test.tsx` 与 `AgentStatusParityTests.swift` 补齐 `agent:*` 403、preview 超时不阻塞、`failure_stage` 重试、`G2-1`、`?view=work` 及 iOS `AgentDeletionSnapshot` 解码回归测试并全部跑通（提交 `bae7767fc`）。 |
| F4 | 编组 1 | Low | closed | 已在本报告审查结果表补录 `creation/iOS | retained` 依据并通过 `check_platform_parity.py`。 |
| G2-1 | 编组 2 | Major | closed | `agent-lifecycle.tsx` 与 `agent-deletion.tsx` 在启停成功、`agent.lifecycle.changed`、`contacts.changed` 及打开删除弹窗时即时失效/重拉删除资格，编组 2 在 `daily-family` 停用→删除与重新启用→删除双向实测确认关闭（提交 `bae7767fc`）。 |
| G2-2 | 编组 2 | Minor | closed | `agent-settings.css` 为离线菜单禁用按钮与原因文案补充 `text-align: left`，编组 2 离线实测确认折行左对齐（提交 `bae7767fc`）。 |
| G2-4 | 编组 2 | Minor | closed | `useAgentDeletion` 订阅 `contacts.changed` 并将活跃操作轮询收紧至 `1000ms`，编组 2 实测 `?view=work` 删后 415ms 平滑返回列表，无 `?` 头像滞留（提交 `bae7767fc`）。 |

- 非阻塞既有观察项（范围外记录）：`G2-3`（已删除原 PA 私聊保留只读提示时下方输入栏仍沿用既有已删直聊展示方式，非本单回归，后续可独立优化）。

## 流程收口

- 开放问题: 无
- 关键旅程录屏: `~/.cache/nano-evidence/journeys/feat-1216-agent-deletion-ux-and-pa-deletion/01-agent-and-pa-deletion.mp4`（关键帧总览 `01-agent-and-pa-deletion-contact.png`，说明 `README.md`；录制于 `a2f25cb17`，经编组 2 在 `bae7767fc` 复审确认主链路兼容有效，不提交入仓）
- 隔离现场与临时资源回收: 已执行 `./scripts/e2e-down.sh`，并清理 `.gateway-config.yaml.deletions.sqlite3*`、`/tmp/nano-ios-build*` 与 `/tmp/feat-1216-review-g2`。
