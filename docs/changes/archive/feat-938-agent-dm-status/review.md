# feat-938 Review

## 范围与版本

- executed_base: d88e1b320（origin/preview/desktop-solo-all-phases）
- validated_at: 13564faf2
- effective_through: 13564faf2
- 独立审查者 dm_review（GPT-6.3 Astra，high）全量审查至 e810c50d2，修复后复核 e810c50d2..13564faf2。受审代码、测试与契约均为已提交内容。临时隔离驱动和截图不进入提交。
- 整体结论：Approved（代码与 Web 体验）。用户验收单独记录。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 接收与处理、其他会话 | change-code-review，dm_review 独立全量与补丁 | pass | relay-recovery、work-http-contract、work-summaries、work-message-focus 共 12 项。完整来源匹配当前消息与运行轮次，送达、已读和错会话均未触发思考。 |
| 连发、失败、回复、断线 | change-code-review，dm_review 独立复核 | pass | 独立 SQL 与 Web 函数验证旧轮回复不覆盖新消息。Web 组件、消息归并和聊天集成 134 项通过。 |
| 四句文案、头像、单行、保留对勾 | frontend-experience-review，dm_review 独立核对画面、连续操作和日志 | pass | 隔离 IM、Chromium 148.0.7778.96、1160×760 和 390×844。PA 与 Global 同版登录并连发，故意保留旧 pending，受控回执和 Work 驱动。失败卡保留，群聊无新增状态，Global 断开后撤下思考，重连恢复。 |
| SwiftUI | 主线程自检，模拟器与契约 | pass | 初版 XCTest 353 项中 1 项设备保护检查按模拟器条件跳过，零失败，另有 Swift Testing 62 项通过。补丁后重新构建，通过专用 iPhone 17 Pro / iOS 26.4 上的 LocalFirstLaunchUITests.testPrimeFromRealServer，英文界面真实登录并核对 Global 头像、双勾、接收提示和思考行。 |
| 处理状态增量 | change-code-review，dm_review 独立复核 | aligned | specs/im/conversations-messages.md 与最新接收提示、终态和私聊范围一致。 |

## Findings 与关闭

- P1，首版 Web personal-agent-collaboration.tsx 与 Swift ConversationView.swift 收到任意无引用回复即隐藏提示。上一轮迟到的回复可能盖住新请求。13564faf2 改为按实际发布的会话和轮次收口，引用回复按消息 ID 处理。独立复核确认关闭。
- P2，首版节点断开后仍可能显示思考。13564faf2 改为仅保留已知的接收提示。隔离连接断开与重连截图、两端代码经复核确认关闭。
- 用户选择将“已接收”改为“消息已接收，等待处理…”，同一补丁已落实。

## 流程收口

- 最终 delta 校对：aligned。验证覆盖上述场景与 IM 构建、类型、客户端生成契约、Web 构建和平台对齐。
- 证据边界：真实客户端和 IM，节点输入为受控事件，未接入真实模型。桌面宿主和 iOS 真机未实测。画面证据随线程交付。
- 用户验收：用户查看 PA 与 Global 新版截图后确认“我已查看，验收通过”。仅文档归并与归档，受审代码无变化。
- 开放问题：无
- 交付范围：向 preview/desktop-solo-all-phases 提交草稿 PR，不合并、不部署。
- 测试回收：已关闭临时浏览器与隔离 IM，检查监听端口释放，删除本次模拟器，独立构建目录及临时驱动已移至废纸篓。开发 worktree 留至 PR 合入。
