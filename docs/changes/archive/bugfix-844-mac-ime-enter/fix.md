# bugfix-844：桌面聊天的输入法确认键不发送消息

## 原始报告与澄清

> mac desktop版本，这个情况下按回车直接发出去了。这不对吧

> 我发现了，好像是输入法里面输入英文的话，就会有这个问题。如果是输中文就没有这个问题。

截图底部显示输入法仍在组字且候选框可见。这里是**中文输入法保持启用时输入并确认英文**，不是切换到英文键盘。当前主聊天输入框的回车发送能力应保留；用于输入法确认的这一次回车只上屏，松键后再次独立按回车才发送一次。中文选字、Shift+Enter 换行和发送箭头保持原行为。

用户选择快速开发：“对的，按仓库快修模式修，提pr。”

## 现象与根因

桌面客户端复用 Web IM 主聊天输入框。补丁前该输入框仅凭键盘事件的 `isComposing` 判断回车是否属于输入法；当按键报告 `isComposing=false` 但仍带输入法标记时，会按普通回车发出草稿。合成回归证实 `Enter/isComposing=false/keyCode=229` 会被旧代码拦截默认行为并进入发送分支。[MDN](https://developer.mozilla.org/en-US/docs/Web/API/Element/keydown_event#keydown_events_with_ime) 记录了组合结束事件可能先于同一按键的 `keydown`；未取得报告环境的原生事件序列。

## 修复与验收

实际修复提交：`17908c38b`。行为、边界见 [as-built design](design.md)，检查与证据见 [review](review.md)。

用户在 `17908c38b` 的独立 Crewden 预览中，用原输入法亲测已说明的「首次回车只上屏，松键后再次按键发送」路径，回复：“测完了，ok”，随后要求：“关掉测试服务，提pr”。用户未逐项报告其他手势；这些交互由自动化回归保护，不作为用户逐项验收记录。

Platform-Parity-Exempt: Web 与 macOS/Windows Desktop 共用主聊天输入框；原生 iOS 不走此键盘处理器；Node 不渲染聊天输入框。未改消息协议、服务端或原生壳。
