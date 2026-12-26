# feat-1170-settings-center-and-team-ia: Review

## 范围与版本

- 本次问题与需求/设计位置：[spec.md](spec.md)、[design.md](design.md)、[design-review.md](design-review.md)、[prototype.html](prototype.html) 及 6 份 delta-spec（[specs/im/](specs/im/)）
- 实际 `executed_base` / `validated_at`：`186277d2cbce480f39c05adeb51e3286ab5b5f4f`（`origin/develop`） / `cde0275e2a6a3639751129e4e1af074f4330d04c`（首轮 `b6c0ac4bd`，修复后冻结提交 `cde0275e2`）
- 最终 `effective_base` / `effective_through` 与保留依据：`186277d2cbce480f39c05adeb51e3286ab5b5f4f` / 当前 `HEAD`（`cde0275e2` 通过全部独立审查后，按用户首轮体验反馈追加窄范围打磨：将「AI 模型与 API」简化为「模型」、头像菜单新增「节点」直达入口、账号页零节点提示条补齐图标与 18px 间距、去掉 768–1023px 顶部水平导航条改为全桌面保持左侧栏并适配 900×640 成员表格、以及 Web/Desktop 统一默认「跟随系统」语言并提供三选一下拉；受影响 12 份前端测试 109/109、Rust 托盘测试 4/4、Chromium 实测 1280×800 与 900×640 截图及全部 5 项本地 CI 门禁均已复验通过）
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 后端 `summary_available` 解耦与契约、桌面托盘/更新胶囊对齐、设置中心路由与权限守卫、双端假策略退役与 iOS 同步、800 行源码门禁及 6 份最终 delta-spec 校对 | `change-code-review`（独立审查者 `Stage 4 Code & Context Reviewer (feat-1170)`，Round 1 full `@ b6c0ac4bd` + Round 2 closure/patch `@ cde0275e2`） | pass | `pnpm run check:client-contracts` 通过；`apps/im-server/tests/usage-http.test.ts` 22/22 通过；隔离现场 `:19170`（无集中接收端）与 `:19171`（`IM_USAGE_ACCEPT_TOKEN` 纯接收端）直调 `/im/v1/usage/consent` 实测一致；`cargo test --manifest-path apps/desktop/Cargo.toml tray` 4/4 通过；iOS `xcodebuild test`（iPhone 17 Pro 模拟器）`InAppIMLinkTests` 9/9 + `UsageTelemetryTests` 9/9 通过（另作者全量 iOS 118/118 与前端全量测试通过）；补丁后 5 份前端受影响套件 24/24、`check_source_size.py` 0 阻断、`docs-check` 通过；6 份 delta-spec 全部 `aligned`。 |
| 随包产品文档（`nanoassistant-docs`）模型可见内容自洽性与导航路径准确性 | `agent-context-review`（独立审查者 `Stage 4 Code & Context Reviewer (feat-1170)`，Round 1 full `@ b6c0ac4bd` + Round 2 closure/patch `@ cde0275e2`） | pass | 亲自通读 `SKILL.md` 及修改后的 `references/getting-started.md`、`references/web-im-and-agents.md` 全文；F4（“同一页面”回指断裂）与 N2（旧段落残留“电脑”）在 `cde0275e2` 已全部修复，明确指向 `[多设备与远程](/settings/remote-access)` 与「节点」。本次仅更新静态参考手册文案，不涉及 `SKILL.md` 行为规则、工具契约或运行时 Context 注入变动，静态审读足以闭合。 |
| 瘦身头像菜单与激活环、三段响应式设置中心（`1280×800` / `960×720` / `390×844`）、全角色与接收端门控视觉层级、「节点」全站命名统一与桌面壳特有元素体验 | `frontend-experience-review`（独立审查者 `Stage 4 UX & Journey Reviewer (feat-1170)`，full `@ cde0275e2`） | pass | 真实无头 Chromium 访问 `:19170` 与 `:19171` 并逐张肉眼审看 20+ 张实机截图（`scratch/reviewer-shots/1170/*.png`）：头像菜单精简无大更新卡与孤立红点、进入设置呈紫色激活环、`960×720` 顶部导航清晰折为两行零裁切且成员表零横向溢出、`390×844` `/me` 完整保留身份卡与 `EN \| 中` 切换、「存储容量」无 6 假字段且无“下方预设”文案、`/settings/agents` 无侧栏侵入；Desktop 壳注入实测放宽 `78px` 团队药丸、「通用与桌面」次级代理按钮弹窗、更新浮层抑制与本机节点只读代理摘要均达标。 |
| 管理员 / 普通成员 / 自托管 / 集中接收端 / 移动返回及桌面代理与更新浮层联动完整用户旅程 | `product-journey-review`（独立审查者 `Stage 4 UX & Journey Reviewer (feat-1170)`，full `@ cde0275e2`） | pass | 真实 Web IM 实测覆盖 `:19171` `admin2`（非所有者管理员全 7 页 + 智能体退出）、`:19170` `owner`（自托管隐藏统计且直访 `/settings/usage` 零 summary 请求）、`:19170` `member`（隐藏团队管理且直访 `/settings/policies` & `/settings/usage` 零敏感请求）、`960×720` 与 `390×844` 往返 `/me`；Desktop 壳注入结合真实 `:19171` IM API 实测代理弹窗与更新浮层跨页联动。 |

### 平台旅程保留说明

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| settings/Web | retained | src/IM/frontend/src/features/settings/agents/agent-edit.test.tsx | 本单未修改智能体编辑逻辑（显式不侵入 `/settings/agents*`），仅同步随包文档导航说明，且已在 `cde0275e2` 实跑 `agent-edit.test.tsx` 56/56 全部通过。 |
| settings/iOS | retained | src/IM/ios/Tests/AgentContractsTests.swift | 本单未修改 iOS 智能体契约与编辑流程，既有 Swift 契约测试已在本轮全量 118/118 单元测试中实跑通过。 |

## Findings 与关闭

| ID | 能力与严重度 | 证据状态 | 位置与问题 | Resolution 与独立关闭依据 |
|---|---|---|---|---|
| `F1` | `change-code-review` / `WARNING` | `CONFIRMED` | `src/IM/frontend/src/features/usage/usage-page.tsx:16-40`：前置 `/im/v1/usage/consent` 请求失败时落入看板分支永久停在加载态且无重试入口。 | 已在 `cde0275e2` 增加 `consent.query.isError` 告警分支（`data-testid="usage-consent-error"` + 重试按钮调用 `consent.query.refetch()`）与 `usage-page.test.tsx` 503 回归用例；独立复审者实跑 6/6 通过并确认 **closed**。 |
| `F2` | `change-code-review` / `WARNING` | `CONFIRMED` | `src/IM/frontend/src/i18n/{zh,en}.json:534,541`：「存储容量」页卡片副标题与失败提示残留已退役的“下方预设”文案。 | 已在 `cde0275e2` 改为纯附件存储占用与稍后重试文案；独立复审者及真实浏览器截图（`07-settings-storage-1280.png`、`11-admin2-policies-storage-1280.png`）核验 **closed**。 |
| `F3` | `change-code-review` / `WARNING` | `CONFIRMED` | `src/IM/frontend/src/i18n/{zh,en}.json`：节点加载/失败提示、`account.linked.summary_*`、`computers.confirmBinding` 及 `nodeUpdate.*` 残留“电脑 / computer”。 | 已在 `cde0275e2` 全部中英文统一为「节点 / node」；独立复审者逐项核对 **closed**。 |
| `F4` | `agent-context-review` / `WARNING` | `CONFIRMED` | `packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md:13-15`：插入新条目导致“同一页面”回指断裂，易误导模型将 Docker 迁移包入口答成「设置 → 通用与桌面」。 | 已在 `cde0275e2` 调整条目顺序并显式写明「在 `[多设备与远程](/settings/remote-access)` 可导出…Docker 迁移包」，同时统一 75–85 行旧段落“电脑”为“节点”（N2）；独立复审者通读确认 **closed**。 |

所有阻塞与警告 findings 均已关闭，无存活 findings（编组 2 另有 3 条非阻塞 `NOTE`：侧栏文案与页内 H1 轻微差异、6 字中文团队名在 `78px` 药丸内截断、既有页面嵌套 `<main>` 地标，均不阻断交付）。

## 流程收口

- 重要目标和关键设计覆盖：已覆盖全部 7 项需求目标（头像菜单瘦身与激活环、统一设置中心三段响应式、通用与桌面整合及跨入口更新对齐、节点命名统一与去冲突抽屉/双保存、Web & iOS 双端假策略退役为管理员专属存储容量并修复 iOS 非管理员空页与邀请死链/Solo 去重、`summary_available` 解耦门控产品使用统计、移动端 `/me` 完整保留）。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：6 份 delta-spec（`agents-nodes`、`auth-tenancy`、`desktop-client`、`ios-client`、`usage-telemetry`、`web-chat-ux`）均已由独立代码审查者校对为 `aligned`，并归并至 `docs/specs/im/`。
- 版本变化后保留 / 补验的判断与依据：修复提交 `cde0275e2` 仅改动 6 个前端/文档文件，未触及后端 `im-server`、`product-contracts`、Desktop `tray.rs` 与 iOS Swift 源码，首轮后端/Rust/iOS 独立验证证据沿用有效；受影响前端测试、文档检查、源码行数检查、编组 1 复审及编组 2 真实浏览器全量走查均在 `cde0275e2` 完成。
- 关键旅程录屏（适用时）：已交付 4 段 MP4 录屏与说明（版本 `cde0275e2`，保存于 `~/.cache/nano-evidence/journeys/feat-1170-settings-center-and-team-ia/`：`01-desktop-settings-center-1280x800.mp4`、`02-selfhosted-and-member-gating-1280x800.mp4`、`03-medium-960x720-settings-tabs.mp4`、`04-mobile-390x844-me-and-back.mp4` 及 `README.md`），均已抽取关键帧自看核实。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：本轮隔离 IM 服务 `:19170`、`19171` 已停止并确认端口释放，临时目录 `/tmp/nano-stage4-1170` 与 `/tmp/nano-ios-build-1170` 已删除；开发 worktree `.worktrees/feat-1170-settings-center-and-team-ia` 按规范在 PR 审阅期保留，由合入者或后续接手 Agent 在 PR 合入后清理。
- 交付范围与剩余事项：归档本 unit 并推送分支 `unit/feat-1170-settings-center-and-team-ia`，创建目标为 `develop` 的 PR，不自动 merge。
