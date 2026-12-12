# gateway/agent-capabilities.md (delta for feat-948)

## ADDED Requirements

### Requirement: 外部主引擎能依据实际输入发起整理并判读宿主结果

#### Scenario: 主人同日再次要求整理
- **WHEN** 外部主引擎用有效的主人请求引用发起新的显式整理
- **THEN** 当日自动整理不阻挡新请求。整理能取得该主体实际读取的消息及来源，不能把外部陈述作为主人指令。拒绝、未完成与实际写入须能区分。

#### Scenario: 工具调用失败
- **WHEN** 外部主引擎使用 Nano 宿主工具并提交可判定无效的任务图参数
- **THEN** 模型可见对应字段约束和可修正的错误，确定未执行的参数错误与写入结果未知可区分。
