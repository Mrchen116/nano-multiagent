# bugfix-844：As-built Design

本文在实现与用户验收后整理，描述已落地的设计，不另造实施前门禁。Base 为 `0dd485d4f`，验收的产品代码与回归测试为 `17908c38b`，无纳入的无关工作树修改。

## 事件所有权与发送路径

`src/IM/frontend/src/features/chat/components/message-pane.tsx` 的主聊天 `textarea` 在 `handleKeyDown` 判断 Enter 的归属。手机 Enter、仍在组合或带 `keyCode=229` 的 Enter 不被 `preventDefault`，只阻止传播给应用内的斜杠和 @mention 候选菜单，让输入法或手机键盘处理原生行为。桌面无 Shift 的重复 Enter 在候选分支前被拦截，不让按住确认键产生发送、换行或候选选择。无计时器，也不需要等一段时间才允许新的独立 Enter。

普通 Enter 仍由既有菜单规则或 `commit(draft)` 处理；聊天页的 `onSend` / `createMessage` 仍调用原消息 API。Shift+Enter 和发送按钮保留原路径。不改草稿模型、消息协议、服务端或原生壳；话题侧栏有独立输入框，本次未改。无需迁移，按提交回退即可恢复旧键盘行为。

## 证据与限制

- `message-pane.test.tsx` 增加合成键盘回归：正常组合标记、组合标记已清但仍有输入法键码、松键前重复 Enter、独立下一次发送，以及按住确认键不能改写正在编辑的 @mention 草稿。复用现有普通 Enter、Shift+Enter、手机 Enter 和点击发送的保护；不把模拟事件称为原生复现。
- 隔离测试宿主提供本提交的构建资源与空的本地测试私聊。反馈用户实测原输入法路径并确认；仅 macOS 进行本次用户复验。测试服务、预览进程及临时状态已清理，未触碰正式 Crewden。
- 如果系统把确认键报告得与普通 Enter 完全相同（例如 `isComposing=false` 且没有输入法键码），不能从该事件单独区分；本次未断言用户使用的系统事件顺序，也未引入会吞掉下一次独立 Enter 的时间窗口。

契约增量：`specs/im/web-chat-ux.md`，归并到 `docs/specs/im/web-chat-ux.md` 的已有桌面与移动交互 Requirement。
