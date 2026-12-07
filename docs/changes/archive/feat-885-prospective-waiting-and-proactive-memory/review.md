# feat-885 实现验收与独立审查记录

- **Change Unit**：`feat-885-prospective-waiting-and-proactive-memory`
- **执行基线（`executed_base`）**：`64c70a1b4`（`origin/develop`）
- **最终验收提交（`validated_at`）**：`bb3b62d1181cf2ee7722d440ff8c8c62fe14583a`
- **实模验收模型配置**：全部 4 个 Agent（`PA · 个人助手`、`P · 产品与体验`、`E · 工程交付`、`Q · 独立质量`）统一使用 `codexOAuth:gpt-6.2-sol`（`reasoning_effort: high`），Auto Gate / 披露与工具审批统一使用 `codexOAuth:gpt-6-luna`。

---

## Round 1（冻结提交 `560b6e552525c4fb961a46a27c7978c25d08fe85`）

### G1 独立审查（`change-code-review` + `agent-context-review`）
- **结论**：`NEEDS_FIX`（1 项 Blocking，3 项 Non-Blocking；Agent Context 原始轨迹审查 `PASS`）
- **Blocking #1（CONFIRMED）**：`apps/im-server/src/task-graphs.ts:759-778` 中 `prepareWaits` 在 `schedule_id` 与 `assignee` 未变时直接短路复用 `old.wait.next_check_at`，导致在线原位改期（`schedule_update` + `task_graph apply`）后 `wait.next_check_at` 陈旧（在场景 5 PA 原始会话轨迹 `seq=1449..1500` 中复现）。
- **Non-Blocking**：
  1. `src/IM/ios/NanoIM/Features/Chat/TaskEmbeddedCardsView.swift:170-178` 聊天内嵌卡片直接拼接原始 ISO-8601 字符串。
  2. `src/IM/frontend/src/features/tasks/task-wait.tsx:139` 紧凑模式对 `external_state` 仍使用 `kindEventCue` 前缀。
  3. `apps/im-server/src/task-graphs.ts:223-227` 对非字符串非 null 的 `wait.condition` 静默置空而非报错 `invalid_arguments`。
- **Agent Context 与记忆冷热分层核查（PASS）**：
  - PA 主会话原始 DSH 轨迹（1,995 条事件）：`<active-task-checklist trigger="post-compaction">` 严格每换窗窗口最多注入 1 次（`seq=210`，带 8 位 `source_message_ids: ["2ed8a04c"]`）；`<active-task-checklist trigger="waiting-refresh">` 仅在跨本地自然日触发 2 次（`seq=1702, 1946`），同日零重复；4 次 `task-reminder` 全量透传 `wait` 元数据；`12/12` 次 `read_messages(message_id=...)` 均为无前缀 8 位十六进制短引用；0 个用户/消息/会话原始 UUID 泄漏；KV Cache 系统前缀稳定（`system/message: 1`，`request/header: 150`，系统前缀零 `<active-task-checklist` 注入）；12 次 Dreaming 会话零 `task-recovery` 混入。
  - 正式记忆库（`pa_be53fd14275d` / `daily-quality`）：`MEMORY.md` 零一次性事项泄漏，全部采用 `[触发条件] → [介入动作]` 结构，`proactivity-signals.md` 零过期 `event_cue` 污染，Q 多人作用域清晰隔离。

### G2 独立审查（`product-journey-review` + `frontend-experience-review`）
- **结论**：`PASS`（0 项 Blocking，5 项 Non-Blocking 观察）
- **8 场景独立交叉核对**（核对 SQLite `im_service.sqlite3`、DSH 轨迹、记忆仓库 Git 提交与 `.e2e-daily.json`）：
  1. **场景 1（`event_cue` 防早产 / `/compact` 跨窗恢复 / 自然过期静默收口 / 防重复 / 明确取消）**：`PASS`（`tg_6ee8a59f` `done`、`tg_8a6da0c9` `closed`「等待窗口已过，自动收口」且零负反馈污染、`tg_406e48cf` `closed`）。
  2. **场景 2（复合 `event_cue` + 兜底 `schedule_id`）**：`PASS`（提前回复 `tg_4c6a7f50` 结项并取消兜底；真超时 `tg_7d02203f` 准时提醒）。
  3. **场景 3（`human_reply` 跨 `/compact` 极简「选 A 吧」）**：`PASS`（E 精准生成 `project/hotfix_a.txt` 且未创建 `rollback_b.txt`，零催促；注：E 本轮经 `history`+`read_messages` 恢复未另建卡片，换窗清单机制已在 S1/S5 实测覆盖）。
  4. **场景 4（`external_state` 静默轮询 + 状态变更触发 + 法务草稿）**：`PASS`（`tg_0e237aaf` `done`，前一日静默，批准日即时交付并清理定时）。
  5. **场景 5（定时任务中途改期 + 旧时间静默）**：`PASS`（`tg_7656025b` 保留全部 `source_message_ids`，12/17 16:00 准时汇报并如实反馈资料缺口，12/18 15:00 零误发）。
  6. **场景 6（宏观主动备料 + 早间私聊汇报 + 冷热分离）**：`PASS`（白天群内 0 插话、`MEMORY.md` 零一次性事项、次日 09:00 准时私聊送达航班参考）。
  7. **场景 7（显式禁区 + 过期零污染 + 2 次静默「不采纳」抗噪慢校准）**：`PASS`（家庭装修群 0 建卡 0 提醒；第 1 次点击仅写 `proactivity-signals.md` `seen: 1` 未封杀，第 2 次点击晋升至 `MEMORY.md` 并清空观察池）。
  8. **场景 8（全局数字员工 Q 多人作用域隔离与私聊条件等待）**：`PASS`（Bob 私聊 `tg_ffe6721d` 严格留于私聊且零泄漏至 `#发版群`，Q `MEMORY.md` 隔离 `#发版群` 岗位职责与 Bob 私聊边界，并在 `#发版群` 对 Alice 鉴权改动给出预发风险提醒）。
- **Web / Desktop 与 iOS 跨端体验核对**：
  - Web IM（桌面 `1169×731` 与窄屏 `390×844`）：四类等待卡片均统一展示 `Waiting` 徽章并清晰区分等待类型/触发条件/截止时间；编辑 `condition` 不改动 `expires_at` 时服务端原样保留 `2026-12-28T18:00:00+08:00`；抽屉底部弱化 `Close` 一键关闭生效；零控制台错误与布局溢出。
  - iOS SwiftUI（代码与 Xcode 单测对齐验证）：`TaskModels.swift` / `TaskPresentation.swift` / `TasksView.swift` / `TaskGraphView.swift` / `TaskEditorView.swift` 完整对齐（发现内嵌卡片时间格式化建议，已在 Round 2 修复）。

---

## Round 2（修复提交 `bb3b62d1181cf2ee7722d440ff8c8c62fe14583a`）

### 修复内容
1. `apps/im-server/src/task-graphs.ts`：`prepareWaits` 对未变更 `schedule_id` 的既有 `waiting` 节点改为先在线 `inspect` 刷新 `next_check_at`，仅在离线或检查无效/临期时回退保留原已核验元数据（`preserved: true`）；`validateDocument` 拒绝非字符串 `wait.condition`。
2. `apps/im-server/tests/prospective-waiting.test.ts`：新增在线原位改期刷新、离线保留回退与非字符串 `condition` 校验回归测试。
3. `src/IM/frontend/src/features/tasks/task-wait.tsx`：修复紧凑模式 `external_state` 前缀并消除 `event_cue` 抽屉标题下重复前缀。
4. `src/IM/ios/NanoIM/Features/Chat/TaskEmbeddedCardsView.swift`：聊天内嵌等待卡片时间改用 `nanoDate(...).formatted(...)` 本地化格式。

### G1 定向复审（`560b6e552..bb3b62d11`）
- Blocking #1 与全部 3 项 Non-Blocking 均确认 `closed`。
- 3 份 delta-spec（`gateway/task-graphs.md`、`gateway/agent-capabilities.md`、`im/task-graphs.md`）确认与实现完全对齐，可合入主 spec。

### 自动化验证与隔离资源回收证据
- `pnpm build` & `npm --prefix src/IM/frontend run build`：通过
- 后端 Vitest（`apps/im-server/tests/prospective-waiting.test.ts`、`packages/personal-assistant/tests/prospective-waiting.test.ts`、`packages/dsh-integration/tests/prospective-waiting-recovery.test.ts`）：3 文件 / 7 项测试全部通过
- 前端 Vitest（`task-wait.test.tsx`、`task-focus-desk.test.tsx`、`task-editor.test.tsx`、`task-graphs.test.tsx`）：4 文件 / 31 项测试全部通过
- 原生 iOS Xcode 单元测试（`./src/IM/ios/scripts/build.sh unit-test`）：7 套件 / 53 项测试全部通过（`** TEST SUCCEEDED **`）
- `python3 scripts/check_platform_parity.py`：通过（58 个变更文件对齐校验通过）
- `./scripts/docs-check`：通过
- `pytest tests/contract/test_runtime_dependency_contract.py`：15 项架构红线测试全部通过
- 隔离环境回收：已运行 `./scripts/e2e-down.sh --wt /tmp/nano-e2e-feat885` 并删除 `/tmp/nano-e2e-feat885` 与 `/tmp/nano-ios-feat885`，核实端口 `52552` 已释放且无残留进程。

### Verdict

**Approved**（G1 `PASS` + G2 `PASS`，0 阻塞问题，允许合入主 spec、归档变更单元并提交 PR。）
