# bugfix-842 旧版 Safari 打开聊天时提示更新浏览器

## 原始报告

> 用户哪怕自己想用，点pa 的chat，遇到这个。先看这个

截图中的 Safari 在打开 PA 聊天时显示 `Invalid regular expression: invalid group specifier name` 和应用堆栈。

> 我觉得至少要让用户知道是他的浏览器版本太低的问题就可以了。

## 现象 / 复现

浏览器打开带 Markdown 内容的聊天时，页面由 React Router 渲染通用异常。用户看不到浏览器版本要求，也无法从堆栈判断下一步。目标是为已确认的兼容性失败显示简短的中英文提示，说明如何更新或换用浏览器。

## 根因

线上前端脚本 `index-DNlFo8T6.js` 的 `vW` 对应 `mdast-util-gfm-autolink-literal` 的 Markdown 自动链接转换。当前锁定的 `2.0.1` 在转换时构造包含 RegExp lookbehind 的表达式，Safari 16.4 之前的版本不支持。React Router 使用默认异常页展示了该异常。用户的具体 Safari 版本未确认。

现有 [聊天契约](../../../specs/im/web-chat-ux.md) 保留 Markdown 渲染。本次给已确认的失败增加提示，适用入口为网页聊天和聊天深链。

## 本次审查安排

用聊天路由回归检查浏览器兼容性提示、正常聊天及其他错误。独立代码审查核对异常匹配、提示作用域和现行契约。

Platform-Parity-Exempt: macOS 和 Windows Desktop 共享 Web 异常页。原生 iOS 有独立消息渲染，Node 不渲染聊天页面。

## 修复

聊天首页和聊天深链使用路由错误边界。边界匹配从旧浏览器收到的正则 `SyntaxError`，通过功能探测核实浏览器确实缺少 lookbehind 后，显示本地化浏览器更新建议。移动端聊天深链提供返回聊天列表的链接。其他故障继续交由现有错误处理。

## 验证

- 修前两个聊天入口的提示回归失败。移动端返回用例在补链接前复现失败，修后能实际点击返回。
- 构建产物与隔离 IM 经 Playwright WebKit 验证。模拟浏览器拒绝 lookbehind，真实聊天 Markdown 邮箱正则触发升级提示，桌面导航仍可用，手机深链可返回聊天列表。相同消息在现代 WebKit 中正常显示，邮箱链接可用。
- 浏览器兼容异常为模拟，复用现代 WebKit 执行实际应用。没有实体旧 Safari 验收。
- 同步 `5ec563bde` 后，聊天工作区、路由和 i18n 共 92 项测试通过，Web 构建通过。
- 用户查看中文版桌面截图，确认显示效果并授权合入。
