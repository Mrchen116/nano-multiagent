# IM Web Chat UX Specification (delta for bugfix-842)

## MODIFIED Requirements

### Requirement: Agent 消息保留普通换行并支持 Markdown

Web IM SHALL 显示 Agent 正文中的普通换行和段落分隔，同时保留 Markdown 格式；实时消息与历史消息使用同一规则。

#### Scenario: 普通多行正文保持分行
- **WHEN** Agent 消息的同一段落含普通换行，例如 `你可以找我：` 后逐行列出 `•` 条目
- **THEN** 每次换行均在聊天正文中显示，不折叠为同一行；空行仍分隔段落。

#### Scenario: Markdown 与换行共同显示
- **WHEN** Agent 消息同时包含普通换行和 Markdown
- **THEN** 标题、强调、链接、列表、引用、表格、代码块和 mention 按既有规则显示，显式 Markdown 换行不会重复成空行，代码块内容与缩进保持原样。

#### Scenario: 已识别的浏览器版本不兼容导致聊天无法打开
- **WHEN** 用户打开聊天或聊天深链，浏览器因缺少 Markdown 渲染所需的语法触发已识别的兼容性错误
- **THEN** 聊天区使用当前界面语言说明浏览器版本过低，并给出适用的更新版本或换用浏览器的办法
- **AND** 用户仍可通过工作区导航或「返回聊天列表」入口离开提示页，提示不展示错误堆栈。
