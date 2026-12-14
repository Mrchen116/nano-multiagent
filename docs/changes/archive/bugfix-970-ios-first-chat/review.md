# bugfix-970 独立审查

## 范围与版本

- executed_base: `b63a7d612ae7b696d7af9ddbd549f0b8f0351c13`
- validated_at: `3d0be96dfb7c7e32837128184430a345a1bf61d7`
- effective_base: `b63a7d612`
- effective_through: `3d0be96df`
- 整体结论为 Approved。firstchat_review 独立审查 M1 全部实现与旅程。

## 审查结果

| 问题与要求 | 能力、执行者与模式 | 判断 | 决定性证据与限制 |
|---|---|---|---|
| 设置退出、完成与会话定位 | change-code-review，firstchat_review 独立 full | pass | 设置与会话共用一条路径，退出清空，完成替换设置。保留已有定位、同会话重入和账号隔离。嵌套定位与菜单按代码核对，未逐项操作。 |
| 直接完成首次交办 | product-journey-review，firstchat_review 独立复核 | pass | 对照修前直连等待 31 秒的空白页与修后组合录像、截图、原生断言、HTTP 和私聊持久结果。修后慢创建和正常创建均用已验证票据，无跳过。每组一次启动、一个绑定、一条用户消息、一条助手回复，后退一次即返回列表。 |
| 取消、配对与草稿 | product-journey-review，firstchat_review 独立复核 | pass | 中文原生用例点选后仍为零消息。组合版稍后不创建，取消切换和已用码 409 保留聊天，有效码切换后不再显示另一账号的聊天。 |
| 行为与归并 | change-code-review，firstchat_review 独立校对 | no spec delta | 符合既有首次设置与恢复、创建与第一条消息分开的约定。变更限 iOS 导航及测试。 |

## Findings 与关闭

无发现。证据为同一模拟器上四组隔离现场。使用真实 IM、Node、DSH 和受控模型，未以独立旧基线 15 秒对照推断阈值。未测试外部模型、80 秒边界、真机与发行包。

## 流程收口

- 开放问题 / pending / inconclusive：无
- 版本保留依据为目标分支仍在 b63a7d612，审查后仅回填验收文档与归档。
- 关键旅程录屏与脱敏证据在本机交付。独立审查结束后已关闭全部隔离服务、删除专属模拟器及临时运行数据。
- 交付范围为面向 develop 的 Draft PR，保留工作树。

## 首发组合复核（PR #756）

以 b63a7d612 为基线，c825f0ea4 保留原候选的九项变更及合并结果。以下沿用 [PA 代表关系](../feat-936-pa-representation-context/review.md) 和 [模型恢复](../feat-939-global-engine-recovery/review.md) 的审查依据。首次设置到私聊的导航变更未调整同事列表、搜索或名片读取。

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| people/Web | retained | src/IM/frontend/src/features/people/people-directory-page.test.tsx | PA 归属供消息接收方使用，任务重试字段供聊天提示使用。同事页仍按所选人员 ID 查看资料及所属助手。 |
| people/iOS | retained | src/IM/ios/UITests/LocalFirstLaunchUITests.swift | testTeamSearchCreationAndPreferences 覆盖团队搜索与人员入口。配对及首次私聊导航沿用现有通讯录和选人方式。 |
