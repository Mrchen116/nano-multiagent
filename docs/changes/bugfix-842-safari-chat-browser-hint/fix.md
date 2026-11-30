# bugfix-842 旧版 Safari 打开聊天时提示更新浏览器

## 原始报告

> 用户哪怕自己想用，点pa 的chat，遇到这个。先看这个

截图中的 Safari 在打开 PA 聊天时显示 `Invalid regular expression: invalid group specifier name` 和应用堆栈。

> 我觉得至少要让用户知道是他的浏览器版本太低的问题就可以了。

## 现象 / 复现

浏览器打开带 Markdown 内容的聊天时，页面由 React Router 渲染通用异常。用户看不到浏览器版本要求，也无法从堆栈判断下一步。目标是为已确认的兼容性失败显示简短的中英文提示，说明如何更新或换用浏览器。

## 根因

线上前端脚本 `index-DNlFo8T6.js` 的 `vW` 对应 `mdast-util-gfm-autolink-literal` 的 Markdown 自动链接转换。当前锁定的 `2.0.1` 在转换时构造包含 RegExp lookbehind 的表达式，Safari 16.4 之前的版本不支持。React Router 使用默认异常页展示了该异常。用户的具体 Safari 版本未确认。

现有 [聊天契约](../../specs/im/web-chat-ux.md) 保留 Markdown 渲染。本次给已确认的失败增加提示，适用入口为网页聊天和聊天深链。

## 本次审查安排

用聊天路由回归检查浏览器兼容性提示、正常聊天及其他错误。独立代码审查核对异常匹配、提示作用域和现行契约。

Platform-Parity-Exempt: macOS 和 Windows Desktop 共享 Web 异常页。原生 iOS 有独立消息渲染，Node 不渲染聊天页面。
