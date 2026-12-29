# feat-1250 主人观察全局助手私聊

## 范围与版本

Approved

- validated_at: 8beb20b23f871d8c74a31eee14a4dc7f8f26423e
- executed_base: 0e13530f98770ebd31f0fcdff454166bff6d3538
- 独立审查者 review 核对完整 8 文件 diff、隔离 daily 活栈与原始证据。交付前同步时 develop 仍为上述基线。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 历史、身份与只读边界 | change-code-review，review 独立全量 | pass | conversation-access.ts 动态判断，global-direct-observation.test.ts 先红后绿。原参与人可写，观察人发送、上传、删除和无关人读取均 404。外部、单线程与 stale 排除。独立核对 PA 来源中无此会话。 |
| 真实回查与中断 | product-journey-review，review 独立 Web 复核 | pass | 旧服务 c_cfy6tn 未列出且 404，同库升级读到 079fd611219048ae95f1f26ebaee99b7 及回复。独立检查全部及 AI 协作搜索各 2 条、助手 0 条、未读 0。作者实点确认停止返回 200 stopped，审查者查原始画面且独立回读主执行 idle、最新轮 interrupted、上一轮 completed。 |
| 分类与侧栏 | frontend-experience-review，review 独立操作 | pass | Web 1440×900 双头像与只读提示，林晨 ↔ 禅打开 TXT，头像名片进入工作记录，两个标签来回切换，观察态无发言建议。原生桌面宿主与 iOS 未实测。 |
| 契约与联动 | change-code-review，review | aligned | IM auth-tenancy、conversations-messages、web-chat-ux、ios-client 一致。iOS ChatModels、ChatListView、ThreadView、ChatEventProcessor 沿用观察分类与静默。随包技能及 nanoassistant-docs 无相反指引，无模型工具变化。 |

## Findings 与关闭

独立结论 Approved，无遗留发现。作者 Web 自测发现只读工作流仍建议左侧发言，补观察态测试复现并修正。IM 窄回归 63 项，扩大到 22 文件 108 项（包含窄回归），Web sidebar-agent-work 10 项通过。pnpm build、IM typecheck、Web 构建和文档检查通过。本地 Node v25.8.2 有引擎版本警告。未实测原生后台通知、设备交接或生产。

## 流程收口

- 重要目标和关键设计覆盖：历史与增量、只读和干预三场景均通过。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对：aligned
- 版本变化后保留 / 补验的判断与依据：受审后仅归档，保留全部判断。
- 关键旅程录屏：8beb20b23 Web 历史、预览与停止同一旅程，原速 33 秒，按秒抽帧复核。
- 测试资源回收结果：浏览器关闭，e2e-down 完成，55774 无监听，临时运行数据与凭据已移到废纸篓。
- 交付范围与剩余事项：PR 到 develop，保留开发 worktree，不含合入与部署。
