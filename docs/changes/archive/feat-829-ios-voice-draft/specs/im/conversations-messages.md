## ADDED Requirements

### Requirement: IM 成员共享语音转写

IM SHALL 以运营者配置的服务凭据处理活跃账号主动提交的文件转写。归并时在包入口 Purpose 标明此语音输入职责，Agent 推理继续由节点承担。

#### Scenario: 返回个人草稿文本
- **WHEN** 已开通服务的有效个人空间或公司成员提交一段录音
- **THEN** IM 返回原语言文字，不创建聊天消息或媒体附件。成员无需配置供应商凭据。
