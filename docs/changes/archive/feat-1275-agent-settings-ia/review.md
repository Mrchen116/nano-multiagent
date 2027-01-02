# feat-1275: Review

## 范围与版本

- 本次问题与需求/设计位置：[spec.md](spec.md)、[design.md](design.md)、[design-review.md](design-review.md)、[specs/im/agents-nodes.md](specs/im/agents-nodes.md)
- 实际 `executed_base` / `validated_at`：`executed_base = 7ef65066d`（`origin/develop`），`validated_at = b09af386b`（Group 1 初审 `e5a5131f6` + 增量闭环 `b09af386b`；Group 2 活栈实测 `e5a5131f6`，`b09af386b` 仅含 Group 1 缺陷修复与 Group 2 所提两项非阻断文案/触屏悬停润色，未改变已验布局与交互行为）
- 最终 `effective_base` / `effective_through` 与保留依据：`effective_base = 7ef65066d`（`origin/develop` 无新增上游提交），`effective_through = b09af386b`（另含本次归档与 canonical spec 归并提交，无产品代码增量）
- 整体结论（`Approved` / `Changes Requested` / `Blocked (Inconclusive)`）：**`Approved`**

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| `Group 1`：专注设置头、`AgentProfilePage` ↔ `AgentDetailPage` `returnView` 贯通、`useBlocker` 草稿守卫、单层导航 `jumpTarget` 与跨 768px 外部连接草稿保持、目录 `toolbarActions` 与未过滤自有助手设备名消歧、中文称呼统一与仓库门禁 | `change-code-review` · Independent Stage 4 Code & Context Reviewer (`subagent:68aa0fc8-d6ea-43d9-a6f8-a3e4105fb48c`) · Round 1 `full` (`e5a5131f6`) + Round 2 `delta` (`b09af386b`) | `pass` | 核实 `7ef65066d..b09af386b` 全部代码与测试改动；关闭 Finding 1（`agent-directory.tsx:50` 排除同事 PA 混入 `showDevice` 计算并补单测）与 `pendingGroupRef` 激活态对齐；独立执行 `tsc -b`、Vitest 关联回归（`e5a5131f6` 全量 58 组 549 项通过，`b09af386b` 增量 5 组 63 项 + 作者全量 58 组 549 项通过）、`check_source_size.py`（阻断 0 份）、`./scripts/docs-check`、`test_web_palette_contract.py` + `test_runtime_dependency_contract.py`（48/48 通过）。 |
| `Group 1`：最终契约层增量校对（`specs/im/agents-nodes.md` vs `docs/specs/im/agents-nodes.md`） | `change-code-review` · Independent Stage 4 Code & Context Reviewer (`subagent:68aa0fc8-d6ea-43d9-a6f8-a3e4105fb48c`) · `corrected-delta` (`b09af386b`) | `pass` | 核实 `specs/im/agents-nodes.md` 完整保留既有条款并精准覆盖专注设置视图与目录按需设备名/称呼契约，与 `b09af386b` 最终实现完全一致（`aligned`），无需额外修正即可归并。 |
| `Group 1`：随包内置手册术语同步审查（`packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md:91`） | `agent-context-review` · Independent Stage 4 Code & Context Reviewer (`subagent:68aa0fc8-d6ea-43d9-a6f8-a3e4105fb48c`) · 静态 Context 审查 (`e5a5131f6`，`b09af386b` 未变动) | `pass` | 核实仅变更按需参考文档中 1 处界面名称（`智能体页顶部` → `助手页顶部`），与前端主导航重命名一致；周围管理/停用/删除入口描述仍与 `FocusedAgentSettingsHeader` 及底部删除卡片相符；未改动工具 Schema、运行时状态字段、`SKILL.md` 路由或决策策略，无需真实模型重放，无语义漂移。 |
| `Group 2`：桌面端（`1280×800`）、中窄屏（`900×800` / `780×800`）与手机端（`390×844` / `360×740`）目录页、专注设置旅程、未保存离开守卫、停用态双按钮换行与配色纪律实测 | `frontend-experience-review` · Independent Stage 4 Frontend Experience Reviewer (`subagent:b355e8c3-ecc0-4fa1-bed7-3c6ea500ca2b`) · 活栈多视口实测 (`e5a5131f6`) | `pass` | 在隔离 `--profile daily` 活栈（`http://127.0.0.1:53873`）用 Playwright Chromium 独立驱动 5 个视口并对照基线 `B1-1.png`～`B1-3.png`：1）桌面目录 `960px` 工具条与列表逐像素对齐、单设备隐藏节点名、临时同名立即显设备名且搜索无闪烁；2）从「禅」工作页入设置呈 `44px` 单行专注头与 `168px` 单层侧栏，未保存拦截覆盖返回/切外部连接/切左栏/发消息，保存后切外部连接再跳回模型并直返工作页；3）`390×844` 正常态顶栏+胶囊条总高 `108px`（原 `238px`）、首屏露表单、`外部连接` 自动滚入视口，停用双按钮安全两行折行零溢出（`390/390`）；零控制台报错（独立实拍 26 张截图与 `audit-report.json`）。 |

### 五端关键场景复核

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| people/iOS | retained | `src/IM/ios/UITests/LocalFirstLaunchUITests.swift` | 本单仅重塑 Web/Desktop 共享助手目录页工具条布局、单设备设备名去重与中文「助手」文案，不改动后端联系人 API 或跨端人员/助手数据契约；原生 iOS 目录与首启流程保持不变，已核对 `LocalFirstLaunchUITests.swift` 存在且未受影响。 |
| settings/iOS | retained | `src/IM/ios/Tests/AgentContractsTests.swift` | 本单仅重构 Web/Desktop 共享助手设置页的专注顶栏与单层导航，不改动 `/im/v1/agents/*` 配置字段、乐观锁或外部连接契约；原生 iOS 已使用单栏 `NavigationStack` 推入式设置页，不存在 Web 桌面 6 层导航或 390px 四行顶栏挤压，已核对 `AgentContractsTests.swift` 存在且未受影响。 |

## Findings 与关闭

- **`G1-1`**（`src/IM/frontend/src/features/settings/agents/agent-directory.tsx:50` · `WARNING` / `CONFIRMED`）：Round 1 `e5a5131f6` 中计算自有助手设备名消歧集合时使用了 `mine(agent) || agent.role === "personal"`，会将团队中其他成员的公开个人助手一并计入重名/跨设备判定，导致单设备用户在团队中存在同名同事 PA 时误显示重复节点名。**Resolution**（`b09af386b`）：收紧为 `if (mine(agent))`，并在 `agent-settings-ia.test.tsx` 增加含同名跨设备同事 PA 的单设备回归用例。**独立关闭依据**：`Group 1` Round 2 (`68aa0fc8-d6ea-43d9-a6f8-a3e4105fb48c`) 复查 diff 与测试后确认关闭（`closed` @ `b09af386b`）。
- **非阻断润色已同步收口**（`b09af386b`）：1）`agent-detail-navigation.tsx` 增加 `pendingGroupRef` 避免高视口下从外部连接跳回配置分组时 `activeGroup` 瞬时回弹；2）`agent-details.css` 将 `.agent-focused-return:hover` 与 `.agent-focused-chat:hover:not(:disabled)` 包裹在 `@media (hover: hover)` 内消除移动端点击后粘滞悬停底色；3）`zh.json:987, 1185-1186, 1596` 残余设置提示中的 `"Agent"` 统一为 `"助手"`。
- 当前无存活 findings。

## 流程收口

- 重要目标和关键设计覆盖：[spec.md](spec.md) 全部需求与场景、[design.md](design.md) 7 项关键决策、五端对齐矩阵及 `M1` 全部退出标准均已兑现并通过独立审查。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：`aligned`（经 `Group 1` 核验后将 `specs/im/agents-nodes.md` 归并至 `docs/specs/im/agents-nodes.md`）。
- 版本变化后保留 / 补验的判断与依据：`e5a5131f6..b09af386b` 由 `Group 1` 独立复验闭环并执行全量关联 Vitest（58 组 549 项）、`tsc -b`、`vite build`、`check_source_size.py` 与配色/架构契约测试（48 项）全绿；`Group 2` 在 `e5a5131f6` 的 5 视口活栈验收结论对 `b09af386b` 有效保留（增量仅修正同事 PA 计数、分组高亮保持与 Group 2 建议的两项文案/悬停细节）。
- 关键旅程录屏（适用时）：已在 `--profile daily` 隔离活栈（`e5a5131f6`）按桌面 `1280×800` 与手机 `390×844` 分别录制并完成逐帧自检，原件与章节说明保存于 `/Users/czj/.gemini/antigravity/brain/89d65e85-9ba4-4193-92b3-e04899d7f0a6/evidence/`（`b1-desktop-journey.mp4`、`b1-mobile-journey.mp4`、`README.md` 及 8 张实拍 PNG 与 `metrics.json`）。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：全部独立审查完成后已执行 `./scripts/e2e-down.sh` 停止隔离 IM/Gateway 服务并核实无残留进程；开发 worktree `.worktrees/feat-1275-agent-settings-ia` 按规则保留至 PR 合入后清理。
- 交付范围与剩余事项：归档至 `docs/changes/archive/feat-1275-agent-settings-ia/`，推送分支 `unit/feat-1275-agent-settings-ia` 并创建面向 `develop` 的 PR，待用户审阅与远端 CI 通过后合入。
