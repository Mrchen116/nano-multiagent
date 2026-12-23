# bugfix-1127 已下载 Excel 预览审查

## 范围与版本
- executed_base / effective_base 为 ed1212871，validated_at: 60a25ce5a。独立审查结论 Approved。
- 构建对应 bff449def。与受审版本之间仅同步 #911 的 DSH 节点目录和工具顺序，不参与桌面附件请求或解析。最后仅补报告和归档。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 已下载工作簿、失效回源、超限与隔离 | change-code-review，独立 reviewer review，全量 | pass | 独立复跑 artifact-desktop-download 9/9，含 win32-x64 真实工作簿与 409、413。核对 Rust attachment_transfer 9/9 及 HTTP 契约 5/5，沿用服务、账号、来源路径、下载回执、会话与同句柄检查。 |
| 原聊天保存后打开、移走后恢复 | product-journey-review，独立 reviewer review，全量 | pass | 核对 macOS 隔离桌面二进制 headless-host 的 Chromium 录屏及请求日志。修前正文 GET 503 失败，修后本地 200，正文 GET 0，显示 Orchid 和 1127。移走后本地 409、正文 GET 200 一次，恢复单元格并撤下已下载标记。三份工作簿摘要一致。未覆盖原生窗口。 |
| 解析与既有格式 | 作者自测 | pass | 前端修前三个新增用例均未调用本地预览，宿主原实现拒绝 excel 返回 400。修后面板和 rich viewers 共 15/15，含伪装文件与解析预算。前端类型检查与构建通过。 |

## Findings 与关闭
无存活 findings。

## 流程收口
- 开放问题：无
- no spec delta，恢复 desktop-client.md 保存与定位受保护的聊天文件。无部署迁移。
- 短录屏与原始日志位于本轮本地 xlsx1127-evidence 的 before、after 文件，分别为 3823f183c 基线和修后页面。Windows 实机由交接方单独联验。
- 两个隔离宿主和临时 IM 已停止。保留证据与开发工作树等待合入。

## 桌面原生验收

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
| --- | --- | --- | --- | --- | --- | --- |
| 文件保存 | macOS WKWebView | 缺口 | — | — | — | 改动仅消费已保存副本，隔离宿主以无窗口模式运行。Chromium 录屏验证了保存、预览及失效恢复，未覆盖 WKWebView 原生窗口。 |
| 文件保存 | Windows WebView2 | 缺口 | — | — | — | 本机为 macOS，仅验证 win32-x64 启动上下文中的预览。保存后的 Windows 原生窗口联验由交接方另行执行。 |
