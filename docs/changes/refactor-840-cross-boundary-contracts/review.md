# refactor-840 实施审查

## 范围与版本

独立审查者使用 `change-code-review` 审查 `faa994ea9..801e09401` 的完整冻结 diff。范围取自 [需求](motivation.md) 和 [设计](design.md)，包含客户端、提供端、生成物、实际线路和默认 CI。首轮结论为阻塞。后续修正须对照以下实证逐项关闭。

## 首轮 findings

| ID | 级别 | 独立审查确认的问题 | 复验条件 |
|---|---|---|---|
| F1 | P2 | 默认 Desktop CI 没有运行遍历实际 Axum 注册的测试，静态清单能保持绿色。 | 在 macOS 和 Windows 的正常 PR job 上运行整个 Rust lib 测试。 |
| F2 | P1 | Desktop 在线升级使用自由 JSON 发版本和摘要，读取 IM 回包时为缺少的操作 ID 和状态提供默认值。 | 生产调用使用派生输入类型。合法更新能取得真实操作 ID，字段错误在解码时暴露。 |
| F3 | P1 | 真实 IM 上空 POST 能申请团队、恢复线程关注。三个要求 JSON 的 Desktop 更新操作没有读取正文。 | 直接发送不合规 HTTP 必须失败，验证状态仍保持原值；合法请求照常成功。 |
| F4 | P1 | IM 的思考段字段为 `segment`，新校验器却要求 `thinking_segment`。冻结版真实 WS 只收到 `resync_required`。 | 用实际生产/持久化报文经用户 WS 和 Web 解码器得到思考段；原生仍可读取权威快照。 |
| F5 | P1 | 真实 SingleThread 草稿过程项未携带 `seq`，新回包约束要求该字段。保存草稿后，真实历史与详情由 200 变为 500。 | 同一段实际草稿及 handoff、revalidation 均能从 WS、历史和详情读取。 |
| F6 | P2 | Unix 安装脚本独立解码 manifest，现有门禁只对命令、URL 与方法。 | 运行 IM 发布的实际脚本，接受合法 SemVer manifest，通过归档 SHA 和内置元数据检查；单边改错源提交字段必须失败。 |

首轮 F3、F4、F5 采用隔离 SQLite、真实 HTTP listener 与 WebSocket 重现。冻结版的成功浏览器准入回归仍有效，不能代替直接发送畸形请求及回放真实消息的验收。
