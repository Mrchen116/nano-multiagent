# IM Web Chat UX Specification (delta for bugfix-844)

## MODIFIED Requirements

### Requirement: Web IM 桌面与移动端在聊天页保持一致的滚动与交互体验

桌面浏览器与移动浏览器进入同一聊天页，均具备分页加载、composer自动增高、正文可选择、整条复制和eligible fork能力。输入快捷键符合设备输入方式：桌面Enter发送、Shift+Enter换行；手机键盘换行、点击发送箭头发送，候选点击选择。

#### Scenario: 在桌面主聊天输入框用回车确认输入法组字
- **WHEN** 用户在桌面浏览器或 Crewden Desktop 的主聊天输入框按 Enter 确认仍在组字的输入法内容（包括在中文输入法下输入英文）
- **THEN** 确认键由输入法处理，确认后的文字保留在草稿中，不发送消息；松键前的键盘重复不视作新的发送或应用候选选择
- **AND** 松键后下一次独立 Enter 遵循既有发送及应用候选规则；Shift+Enter 和发送箭头行为不变

#### Scenario: 在手机端向上滚动加载历史
- **WHEN** 终端用户在移动设备上打开同一聊天并向上滚动
- **THEN** 同样触发加载更早消息,且阅读位置保持稳定

#### Scenario: 在手机端长按 Agent 回复 fork
- **GIVEN** 当前消息是符合既有 fork 资格的 Agent 回复
- **WHEN** 终端用户在移动设备上长按该消息的普通区域并选择“从此处分支”
- **THEN** 触发既有 fork 流程并给出明确反馈
- **AND** 长按该消息正文仍保留系统文本选择能力

#### Scenario: desktop 与 mobile 使用同一消息动作资格
- **WHEN** 同一条消息分别显示在 desktop toolbar/context menu 与 mobile context menu
- **THEN** 整条复制和 fork 的出现、enabled、disabled 与 in-flight 状态一致
