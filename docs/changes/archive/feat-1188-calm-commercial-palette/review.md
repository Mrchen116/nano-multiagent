# feat-1188-calm-commercial-palette: Review

## 范围与版本

- 本次问题与需求/设计位置：应用内（Web、macOS/Windows Desktop、iOS 浅色与深色）消除“满屏深紫”，拆分浅紫（`tint`）、米黄（`hero` / `butter`）、炭黑墨色（`action`）与深品牌紫（`brand`）四类角色并统一设置中心及 Agent 设置/工作页强调层级、补齐产品视觉规范与契约守护测试；见 `spec.md`、`design.md`、`design-review.md`、`prototype.html` 与 `specs/im/agents-nodes.md`。
- 实际 `executed_base` / `validated_at`：`1c536de853a2cde84e5493cbd73b8b78c0ddcceb` / `f837dadd19b0a6031a881277752dd39f9b16547b`（Round 1 `pre_fix_head` 为 `59925b55873732efe2012e505c3ae9454d9244b8`）。
- 最终 `effective_base` / `effective_through` 与保留依据：`437bd3def`（`origin/develop`） / `19e486e74`；在 `fdd9660d5` 后完成暖米黄主 CTA 与浅紫表面精细化调优（`84a40a9ab`），并按 `change-merge` 同步 `origin/develop`（`437bd3def`，含 `feat-1221`、`bugfix-1220`、`feat-1216`、`feat-1217`、`feat-1208`、`bugfix-1200`），同步清理上游新增的 14 处遗留 `--im-accent` 与 `desktop.css` 空间切换弹窗 9 处深紫字面量、柔和 `/pair` 与弹窗聚焦光晕（`3ed6bd17b`、`aaf8d49b5`、`19e486e74`）；经独立集成代码与前端体验复审通过（`Approved`），无存活 findings。
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| Gate 2 技术方案、原型与五端对齐审查 | `change-design-reviewer`（独立设计审查者，Round 1–3） | `pass` | `design-review.md` Round 3 `Approved`（`0 CRITICAL / 0 WARNING`），覆盖品牌标识白名单、守护规则精度、iOS 深色开关 `ToggleOn`、Desktop 启动页与应用内去官网硬投影/点阵。 |
| Group 1 Q1：Web / Desktop / iOS 颜色角色迁移完整性与语义准确性（`action` / `tint` / `hero` / `brand` / `toggleOn`） | `change-code-review`（独立代码审查者，Round 1 full + Round 2 closure/delta） | `pass` | `global.css` 语义 token 与 `@theme` 完整定义，`im-accent` 清零；`startup_page.rs` 仅改内联 CSS（`cargo check` 通过）；iOS 6 个 colorset、`Tab*Selected.svg`、`CrewdenFormKit` 与全 App `\bToggle(` 显式 `.tint(NanoTheme.toggleOn)` 逐处核对通过。 |
| Group 1 Q2 & Q3：豁免外深紫/官网装饰清零及两份契约守护测试有效性 | `change-code-review`（独立代码审查者，Round 2 closure/delta） | `pass` | `test_web_palette_contract.py`（31 passed）与 `test_ios_palette_contract.py`（26 passed）及独立 `/tmp` 反向注入实测可拦截 `#6b43d8`、`#5b4df5` 电光紫、`0 1px 0 #4b2a9d` 按压唇、Tailwind 内置 `purple`/`violet` 类、越界品牌色、硬偏移投影、点阵、`Color.purple` 与错误 Toggle tint。 |
| Group 1 Q4 & Q5：官网零回归、产品规范与 `agents-nodes.md` delta-spec 校对 | `change-code-review`（独立代码审查者，Round 1–2） | `aligned` | `features/home/product-entry.css` 作用域收窄至 `.public-home.product-entry`，官网 3 套 Vitest 与实拍无变化；`docs/product/web-im-principles.md`、`AGENTS.md` 与 `./scripts/docs-check` 通过；`specs/im/agents-nodes.md` 与 canonical `docs/specs/im/agents-nodes.md` 及实现完全对齐，其余 `docs/specs/im/*` 为 `no spec delta`。 |
| Group 2 主界面、品牌识别、设置中心全分区、Desktop 本机节点与 Agent 设置/工作页真实体验 | `frontend-experience-review`（独立前端体验审查者，Round 1 full + Round 2 closure/delta） | `pass` | 在隔离 `--profile daily` 活栈上经 Playwright（`1280×800`、`900×640`、`390×844`，含 Desktop 本机节点与 Solo owner 上下文及真实 `mouse.down()` 按压交互）逐页实操核验：浅紫侧栏与选中底温暖安静，每区块 `<= 1` 个实心主按钮，米黄 hero 严格受控，受控工具浅紫锁定态、停用后深墨色「启用」与各状态语义色清晰易读；证据位于 `~/.cache/nano-evidence/feat-1188-m1/` 与 `~/.cache/nano-evidence/feat-1188-stage4-review/`。 |
| Group 2 跨端一致性、macOS Desktop 原生启动页与 iOS 浅色/深色实机模拟器体验 | `frontend-experience-review`（独立前端体验审查者，Round 1–2） | `pass` | macOS Desktop 原生 WKWebView（`macos-desktop-startup.png`、`macos-desktop-onboarding.png`）与 iOS 模拟器真浅色/真深色（`~/.cache/nano-evidence/feat-1188-m2/01..11` 及 `feat-1188-stage4-review/28..31`）与 Web 呈现同一四角色体系；iOS 深色 `ToggleOn`（`#9c93c4`）在助手设置、能力、自动化及聊天详情置顶/免打扰上开/关两态一眼可辨；Windows WebView2 无本机交互会话按设计记为环境缺口（共用同一 `startup_page.rs` 与前端产物）。 |
| 同步 `origin/develop`（`437bd3def`）及暖米黄主 CTA 调优后的集成代码与活栈复审 | `change-code-review` + `change-merge`（`subagent:b65fb5cf-b168-4c4c-a6b6-bd71767670f1`）与 `frontend-experience-review`（`subagent:8e390e8d-8d41-47dc-a2c0-2965f4d55b64`） · `patch/delta` + Round 2 `closure` | `pass` | 独立核实 `fdd9660d5..19e486e74` 完整保留 `feat-1221`、`bugfix-1220`、`feat-1216`、`feat-1217`、`feat-1208`、`bugfix-1200` 业务语义，全仓 `--im-accent` 为 `0`，`test_web_palette_contract.py` + `test_ios_palette_contract.py`（57 passed）全绿；活栈双视口（`1280×800` & `900×640`）实测 `/login`、`/join`、`/pair`（倾斜故事卡片 `-3°`/`+2°` 与单层柔和聚焦光晕）及 `/settings/company` 三模式加入策略卡协调无溢出（证据 `~/.cache/nano-evidence/feat-1207-stage4-delta-ux/`）。 |

### 五端关键场景复核

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| people/Web | retained | src/IM/frontend/src/features/people/people-directory-page.test.tsx | iOS `AgentsView.swift` 仅将智能体概览「发消息」改为 `.crewdenHeroFull`；Web 同事目录交互与契约未变，样式已通过 `people-directory.css` 与 `global.css` 同步迁移至新配色，`people-directory-page.test.tsx` 实跑通过。 |
| creation/iOS | retained | src/IM/ios/Tests/AssistantCreationRecoveryTests.swift | Web `agent-create-page.tsx` 仅将一处内联 SVG 描边从 `--im-accent` 迁至 `--im-action`；iOS `AgentCreateView.swift` 创建与恢复流程未变，自动通过 `NanoTheme` / `CrewdenFormKit` 继承新墨色主按钮、浅紫底与 `toggleOn` 开关，`AssistantCreationRecoveryTests.swift` 通过。 |
| usage/Web | retained | src/IM/frontend/src/features/usage/usage.test.tsx | iOS `UsageConsentSection.swift` 仅显式补充 `.tint(NanoTheme.toggleOn)`；Web `usage-consent.tsx` 交互未变且 `usage.css` 已同步迁移至 `--im-action`，`usage.test.tsx` 实跑通过。 |
| account/Web | retained | src/IM/frontend/src/features/settings/account/account-page.test.tsx | iOS `MeView.swift` 仅将头像相机角标前景改为 `NanoTheme.accentForeground` 以适配深色模式；Web `account-page.tsx` 交互未变且 `settings-surfaces.css` / `global.css` 已同步迁移全部配色 token，`account-page.test.tsx`（11/11）实跑通过。 |

### 桌面系统操作范围说明

- 本单仅修改 `apps/desktop/src/host_server/startup_page.rs` 的内联 CSS 色值与共享前端样式，未触及任何桌面原生系统交互（拖放、文件粘贴/选择/保存、剪贴板、系统确认、外链、快捷键、右键、视频全屏、通知、托盘）；`python3 scripts/check_desktop_acceptance.py --base-ref origin/develop` 自动核验涉及系统操作为 `无`。
- 已在隔离 macOS `crewden-desktop` 实测原生启动页与引导页渲染（`~/.cache/nano-evidence/feat-1188-m1/macos-desktop-startup.png`、`macos-desktop-onboarding.png`）；Windows WebView2 启动页与 macOS 共用同一 `startup_page.rs` 静态 HTML/CSS，因当前 macOS 开发机无 Windows 交互会话记为视觉环境缺口。

## Findings 与关闭

1. **`R1-F1`（`WARNING`，`confirmed`，Group 1 Finding 1 & Group 2 Finding 2）—— `onboarding.css:200` 与 `models.css:228-229` 残留 `:active` 深紫按压唇**：
   - 位置与影响：`.onboarding-primary:active:not(:disabled)` 与 `.model-subscription-submit:active:not(:disabled)` 残留 `transform: translateY(2px); box-shadow: 0 1px 0 #4b2a9d/#48289b`，点击炭黑按钮时闪现 1px 不透明深紫底唇。
   - 修复与独立关闭：在 `f837dadd1` 统一改为 `transform: translateY(1px); box-shadow: none;`；Group 1 代码复核及 Group 2 Playwright `mouse.down()` 实按截图（`r2-02-onboarding-active-press-1280.png`、`r2-03-models-sub-active-press-1280.png`）独立确认 **`closed`**。
2. **`R1-F2`（`WARNING`，`confirmed`，Group 2 Finding 1）—— Solo owner `/settings/remote-access` 与 `/pair` 残留 `#5b4df5` 高饱和电光紫及同区块双实心主按钮**：
   - 位置与影响：`remote-access-page.tsx` 的受邀注册框边框、移动端返回链接以及 `pair-redeem-page.tsx:253` iOS 跳转链接使用 `#5b4df5`（`H=245°, S=89.4%, L=63.1%`），且旧版第 3 步同卡并列两个炭黑实心主按钮。
   - 修复与独立关闭：在 `f837dadd1` 将上述紫色边框/链接改为 `--im-tint-border` + `--im-tint-surface` 及带下划线 `--im-action`，为内嵌 `<TeamSettingsCard embedded />` 降级次按钮（后续同步 `origin/develop` `feat-1181` 后对应区块亦已迁入统一 `SoloTeamInviteDialog` 并完成新配色对齐），同时清理 `task-graphs.css:422` `#8a5cf6`；Group 1 与 Group 2 在 `1280×800`、`900×640`、`390×844` 独立实测确认 **`closed`**。
3. **`R1-F3`（`WARNING` + `SUGGESTION`，`confirmed`，Group 1 Finding 2 & 3、Group 2 Finding 1.3）—— `test_web_palette_contract.py` 对 1px 零模糊按压唇、亮电光紫及 Tailwind 内置紫工具类的夹缝加固**：
   - 修复与独立关闭：在 `f837dadd1` 迁移 `agent-event-sources-panel.tsx` 与 `event-source-proposal-card.tsx` 的 Tailwind `purple` 类至 `--im-tint*` + `--im-text`，在 `test_web_palette_contract.py` 保留非 `inset` 零模糊 `>=1px` 偏移 `box-shadow` 供深紫检查、覆盖 `244.9°–300°` 亮电光紫（`S>=60%, L<=70%`）并新增 `TW_PURPLE_UTIL_RE` 与反向用例（31 passed，并在同步 `feat-1181` 时实战拦截全部上游遗留紫色）；Group 1 独立 `/tmp` 反向注入验证确认 **`closed`**。
4. **`R1-F4`（`SUGGESTION`，Group 2 Finding 3）—— M1 证据目录截图命名与 Solo owner 覆盖**：
   - 修复与独立关闭：刷新 Solo owner `remote-access-*` 与 `pair-redeem-1280x800.png`，清理误命名重复文件并同步 `milestones/M1/evidence.md`；Group 2 Round 2 确认 **`closed`**。

无存活 findings。

## 流程收口

- 重要目标和关键设计覆盖：`spec.md` 全部 6 项 Requirements / 10 个 Scenarios、`design.md` 全部 8 项关键决策、五端对齐矩阵与原型方案 C `must-match` 均已实现并经独立审查验证通过。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对：`specs/im/agents-nodes.md` 已逐句核对并归并至 `docs/specs/im/agents-nodes.md`（更新 `> 对齐: feat-1188`）；其余包与规范文件无契约增量。
- 版本变化后保留 / 补验的判断与依据：从 `validated_at`（`f837dadd1`）经 `84a40a9ab` 暖米黄主 CTA 调优并同步 `origin/develop`（`437bd3def`）至 `19e486e74`，全仓 `--im-accent` 保持清零，上游新增 `desktop.css` 空间切换弹窗与 `/pair` 聚焦光晕同步迁移对齐，并经独立代码与前端体验复审通过（`Approved`）；iOS 与 macOS Desktop 启动页未引入语义回退，既有实测结论有效保留。
- 关键旅程录屏：已交付 `~/.cache/nano-evidence/journeys/feat-1188-calm-commercial-palette/01-settings-and-agent-palette-1280x800.mp4`（`1280×800`，中文界面，覆盖登录主界面 → 设置中心各分区 → 节点列表与连接节点弹窗 → 节点详情 → Agent 能力受控工具锁定态与助手设置修改保存；同步修正未改变所录页面的交互与静止配色）。
- 测试资源回收结果：隔离 E2E 栈 `/tmp/nano-e2e-feat-1188` 已执行 `e2e-down.sh` 并删除目录、核实端口 `52476` 已释放；本轮新建模拟器 `nano-feat-1188`（`BF615F5F-E680-48BD-B1B1-59B51EAE3EE9`）已 `shutdown` 并 `delete`；`/tmp/nano-ios-feat-1188*` 与 `/tmp/f1188-*` 临时构建目录已清理；无例外保留运行资源。
- 交付范围与剩余事项：unit 归档至 `docs/changes/archive/feat-1188-calm-commercial-palette/`，推送分支 `unit/feat-1188-calm-commercial-palette` 并向 `develop` 创建 PR；保留开发 worktree `.worktrees/feat-1188-calm-commercial-palette` 待 PR 合入后按规则清理。
