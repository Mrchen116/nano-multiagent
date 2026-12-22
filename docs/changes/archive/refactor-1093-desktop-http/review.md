# refactor-1093 桌面 HTTP 时限审查

## 范围与版本

- executed_base / effective_base 为 `2e93250814f7647ff0500e0afd9cf27f99cd66ff`。
- validated_at: b92291a07f413ec54a9760491ffefd0b4456ec34
- effective_through: b92291a07f413ec54a9760491ffefd0b4456ec34
- 独立审查者 review 对 17 个文件完整差异和通知验收表执行 M1 联合审查。整体结论 Approved。交付前重新获取 develop，目标未推进，核对固定和动态创建、鉴权、代理、节点配置及通知调用方，后续只有审查记录和归档。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 请求生成、时限和静态护栏 | change-code-review · review 独立 full | pass | 从 desktop-http.ts 经生成的 Endpoint.build 到 KeyedUpdate、认证和固定请求，复核坏版本及变异诊断、实际请求、盘点、CI 选路。直接语法扫描的限制见实施验证。 |
| 创建、补丁、代理及传输 | change-code-review · review 独立 full | pass | 对照 agent-creation.ts、control.ts、node-rpc.ts 与 host_server.rs 的创建和回执恢复。lan.rs、network_proxy/mod.rs、system_actions.rs 保持直连、broker、分块读取、取消。可选补丁超时由宿主返回 heartbeat_synced=false，界面没有单独的未同步提示。 |
| 慢回执下从其他团队导入 | product-journey-review · review 独立 full | pass | 亲自核验桌面二进制 SHA-256 157c40ec6ea89d970c0a26e1dfe45f10469e8fa24ee3aba4477052658d12d19e、前后关键帧和原始日志。经受审宿主页面打开文档校对助手，确认目标节点在线，档案版本从 1 变为 2。未实测完整 410 秒。 |
| 需求、设计与长期契约 | change-code-review · review 独立 full | no spec delta | 复核 desktop-client.md 与五端矩阵。仅修正现有导入回执等待，不变更协议、模型信息、随包技能或系统通知交互。 |

## 实施验证

- 版本 b92291a07，Node 24.22.1，macOS arm64。pnpm typecheck、pnpm check:client-contracts、pnpm inventory:contracts 通过，盘点覆盖 1,281 个文件及 351 对 IM 方法和路径。Vitest 桌面、原生盘点和检查预算 10 项，Python runtime dependency 与 client contract parity 27 项通过。
- 基线固定创建请求的 timeout() 为 None。新断言核对生成的 request、encoded、with_id 和带类型的节点操作，创建为 410 秒、可选补丁为 15 秒。Rust 库 159 项通过，另跑两个依赖同版构建的库测试和真实 IM 注册、登录、刷新、退出测试，3 项通过。16 秒回环实测覆盖初始、重建后和 LAN 的默认客户端。保留真实挂起鉴权、通知重试路径、更新轮询、克隆失败清理和流式代理测试。
- 在内存中删除 health 第三参和给 sync 传 socket，分别收到 TS2554、TS2345。原 inventory 轮询误用长客户端时未报错。修复后向桌面源码目录放置临时反例，pnpm inventory:contracts 退出 1 并指向越界调用及仅设置 connect_timeout 的两行。移除样例，验证工作区无残留。静态检查覆盖直接构造与常用导入写法，不推断宏展开和跨函数数据流。
- 由真实 IM 和节点处理，向宿主交付 POST 创建回执前额外延迟 155 秒。基线 2e9325081 已创建助手，但桌面在 150.005 秒断开，导入报 503。受审版本在 164.132 秒收到 201，后续 PATCH 用时 405 ms，页面显示成功，刷新进入目标助手详情；IM 与节点各只有一条对应记录。首次试跑模型校验 409，补齐隔离回环模型服务后使用相同条件完成前后对照。未调个人模型、生产或 Mini。
- 共享契约与盘点路径触发完整检查，ci.yml 的 backend-checks 执行生成比对和盘点，backend-tests 收集 apps/desktop/tests，desktop-contracts 执行两系统 Rust 测试。未改工作流、断言范围或跳过条件。远程结果以 PR 为准。

## 桌面原生验收表

桌面操作范围：通知

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
|---|---|---|---|---|---|---|
| 通知 | macOS WKWebView | 不涉及 | — | — | — | notifications.rs 仅切换 HTTP 构造入口，成员和票据 8 秒、同步与会话 10 秒不变。系统通知授权、投递、点击唤起与未读逻辑没有变化，未实测系统通知。 |
| 通知 | Windows WebView2 | 不涉及 | — | — | — | 同一请求层迁移，401 重试仍按原时限重新构造。未改 Windows toast、激活或托盘链路，未实测系统通知。 |

## Findings 与关闭

无存活 findings。桌面记录检查在填写通知表前提示缺项，补录后独立审查者复跑通过。

## 流程收口

- 重要目标和关键设计覆盖：M1 创建与短等待、代理传输、生成与静态防漏、真实导入回执已覆盖。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对：no spec delta。
- 版本变化后保留依据：受审版本之后只有本记录及目录归档，沿用代码与旅程证据。
- 关键旅程录屏：基线及受审版各一段，随本地交付提供。观察 macOS 桌面宿主 Web 面，未外推至 Tauri 原生窗口、Windows 实机或安装包。
- 测试资源回收：独立审查后停止两组隔离服务与受管节点，确认端口释放，移除临时配置、数据库和工作区。
- 交付范围：仅向 develop 提交草稿 PR，保留 worktree 待审查，不合入、发布或部署。
