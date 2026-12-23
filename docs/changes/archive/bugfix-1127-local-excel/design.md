# bugfix-1127 桌面 Excel 本地预览
## Changelog

## 现状分析
在线 Excel 已有大小、格式检查与解析器。复用桌面已下载 PDF 的二进制读取路径，不把文件系统路径交给页面。
## 接口与数据流
ArtifactContentView 在桌面为 excel 调 readDownloadedPreview。下载助手、desktop-api、product-contracts 的 attachmentPreview 同步允许 excel。Rust system_actions::preview 仅增加 16 MiB 上限，沿用来源校验、会话认证、分区回执、下载 ID、同句柄读取与 epoch 复核。413 显示 Excel 限制，其余不可用走原 authFetch，成功复用在线 blob 检查和 ExcelArtifactView。不改其他格式、缓存、系统操作或 UI 布局。
## 五端对齐矩阵
| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | platform-exempt | 无宿主，沿用在线工作簿测试 |
| Desktop (macOS) | native-sync | 宿主测试及共享面板 |
| Desktop (Windows) | native-sync | win32-x64 面板与共享宿主，实机由交接方联验 |
| iOS | platform-exempt | Swift 不消费桌面本地接口 |
| Node (macOS / Windows / Linux) | platform-exempt | 未参与桌面下载读取 |
## 本次审查安排
| 审查编组 | 必须回答的问题 | 能力与使用阶段 | 方法 |
|---|---|---|---|
| 桌面预览 | 本地是否显示单元格、无正文请求且保持隔离、失效回源及限额 | change-code-review + product-journey-review 实施后 | 独立复跑真实 React 面板和工作簿，核对 Rust 受保护读取及回归 |
关键旅程录屏在 macOS 隔离桌面宿主页面 1440×900 录修前修后同一步骤，并以请求记录联合验证。Windows 实机由交接方单独负责。
## 契约层增量 (delta-spec)
no spec delta，恢复 desktop-client.md 保存与定位受保护的聊天文件条款。
## 风险与回退
误按文本读取会截断工作簿。明确使用二进制类型，回退可整体撤销本次变更。无需迁移。
## Runbook for Reviewer
独立审查者复核 macOS 构建的桌面二进制（headless-host）服务真实前端构建产物的录屏及请求日志。用隔离测试账号从原聊天保存工作簿，正文服务返回 503 时重开卡片，核对单元格与零正文请求，移走副本后恢复在线预览。该现场验证宿主和页面，不覆盖系统窗口。另在 src/IM/frontend 运行 pnpm exec vitest run artifact-desktop-download，检查真实表格内容、503 请求计数、无效副本与超限。核对 apps/desktop 宿主测试和会话边界。Windows 联验从已下载卡片进入工作台，保持会话有效，仅中断附件正文服务并查看单元格。
## Milestones
| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-fix | 已下载 Excel | 无 | A | frontend、product-contracts、desktop | [reviewer] 独立确认桌面宿主真实旅程和前后录屏，服务异常仍展示本地内容，失效回源，超限提示正确。[worker] 真实工作簿红绿测试、宿主边界及相关回归。 |
