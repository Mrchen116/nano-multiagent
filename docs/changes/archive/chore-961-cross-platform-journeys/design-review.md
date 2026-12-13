# chore-961 设计审查

## Round 1

- reviewer 为独立 Gate 2 reviewer `/root/design`，target 为 `codex/chore-961-cross-platform-journeys@e49d03ca76e0b3610fb3e5359e75e7df4b449218` 的 motivation、design 与 M1-journeys 骨架。
- review_mode 为 full，mode_reason 为首次独立审查，覆盖审计第 12 项及完整设计。
- started_at 为 2026-12-14T00:55:21+09:00，completed_at 为 2026-12-14T00:57:17+09:00，duration 为 116s。
- Verdict 为 **Approved**，0 CRITICAL，0 WARNING。

### Coverage 与证据

- 历史样本与现状吻合。`docs/changes/archive/feat-951-people-profiles/design.md` 五端矩阵明确只生成 iOS HTTP 契约。`scripts/check_platform_parity.py` 现有 Web 前缀含共享契约，iOS 前缀含全部原生目录，第二方向可被整体豁免。核对 `82e605000` 的一阶合入历史，#737–743 均已包含，当前原生 `Features/People/PeopleView.swift` 和 `PeopleAPI.swift` 已消费找人能力。回放历史遗漏和验证修正后客户端可以分开判断。
- 设计第 1、2 点将场景对账提前到豁免之前，关键入口由 `scripts/ci_change_scope.py` 统一维护，平台检查复用映射，避免双份执行清单。验算另一种合法实现，服务端修复、两端沿用已有处理时，按场景和端填入 retained、已有的对应可执行测试与理由，矩阵说明保留边界，再执行测试即可。无需为通过门禁改客户端。原有五端声明与 native-sync 义务仍适用。三处 unit 正则当前均缺 chore，补齐指定编号能沿用归档与文档门禁。
- 验证落点可用。`.github/workflows/ci.yml` 的 frontend 已安装 Chromium 并执行 `team-membership.browser.ts` 与 Vitest。iOS 的 `scripts/build.sh test` 仅运行 NanoIM，另有 NanoIMJourney 绑定 NanoIMUITests。现有 `contract-server.ts` 能以临时库启动真实 IM 并观察请求。设计第 3 点可在相同 job 运行选定 UI 测试，由监听器佐证执行。找人、创建草稿和授权撤回有真实客户端投影。引擎选择和编辑可利用 `AssistantCreationRecoveryTests.swift`、`cli-main-runtime.test.tsx`、`agent-edit.test.tsx` 与 IM 测试。普通聊天与开发文档不需要新增模拟器旅程。
- PA 代建及说明核对可落在 `apps/im-server/tests/personal-agent-{creation,management}.test.ts` 及 `packages/dsh-integration/tests/agent-management-context.test.ts` 中。后者能观察实际发给测试模型的工具和消息，结合 #738 涉及的管理 Skill、创建 Skill、产品手册和 IM 的引擎切换结果，可验证字段与使用约束。随包帮助需走业务入口判断，不能被通用 Markdown 过滤提前跳过。
- no spec delta 合理。对照 `docs/specs/im/ios-client.md` 第 611–644 行以及 agents-nodes、personal-agent、usage-telemetry，复用既有产品行为，变化限于开发门禁、测试与维护说明。没有新 UI、模型输入、用户旅程或交付载体，单一代码审查结合 Git 回放、浏览器、真实 IM 与模拟器证据足以判断门禁是否生效。无需新增原型、产品录屏、迁移或产品专项。仅全新隔离数据，止于 Draft PR，发行流程不变。
- M1-journeys 唯一里程碑，依赖及文件归属无冲突。退出标准覆盖反例、合法保留、按影响选路及实际执行。此轮仅评估方案可行性，具体 CI 结果、客户端执行和历史回放留待实施验证。

### 历史问题闭环

首次审查，无历史问题。

### Issues

无。

### Recommendations

- R1-R1　落实第 3 点的设置保存失败验证时，建议选一个原生保存未获确认的具体样本，核对草稿和未成功状态。`AgentContractsTests.swift:142–146` 仅验证错误分类，`AgentConfigView.swift:1099–1133` 才决定保存结果。记录证据时区分保存结果、错误分类和统计授权的撤回验证。

### Author Resolutions

R1-R1 accepted。用账号资料首次 PATCH 拒绝、原稿重试并由 IM 确认的具体样本验证保存反馈，助手配置冲突与重置另由现有业务测试覆盖。
