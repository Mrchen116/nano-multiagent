# refactor-1140 通知拆分审查

## 范围与版本
- executed_base / effective_base：a9c3dffe02d5506c811586d23cefcb83a5324e25
- validated_at / effective_through：0ea4381d212c04cd8da9c5a26d1502634304332b
- 整体结论：Approved
- 范围为 motivation 的提醒、角标、恢复、身份与导航不变性及 design 的 M1 模块边界。

## 审查结果
| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 共享行为与两端原生入口 | change-code-review，独立 review agent，full + 测试移动增量复核 | pass | 逐函数核对分类、只读、游标、去重和作用域。macOS 委托仍接同一宿主路由，Windows 保留 AUMID、协议、Toast 载荷、清理和同一图标。具名导出维持 DesktopUiBridge 等路径。 |
| 测试条件与覆盖 | change-code-review，独立 review agent，full | pass | 核对最终 Rust 日志与源码。基线 14 项通知测试全部保留，加宿主跨身份导航、配置链接安全两项共 16/16。根文件 724 行，独立测试最长 331 行。 |
| 合同与源码 | 作者自检 | pass | NANO_TEST_BASE_REF=origin/develop 下 desktop_acceptance、source_file_size_contract、client_contract_parity、test_naming_and_size_contract 共 26 项通过。源码大小阻断 0。工作区包构建后运行 pnpm inventory:contracts，核查传输归属。 |

## Findings 与关闭
无存活 findings。初次合同运行默认比较 origin/main，长文件均为 develop 已有 TS/TSX。按 CI 的实际基线复跑全组通过。Rust 测试另按 testing.md 拆出提示与超时用例，独立复核断言与条件保留。

## 桌面原生验收表
| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
|---|---|---|---|---|---|---|
| 通知 | macOS WKWebView | 缺口 | — | — | — | 隔离测试禁用系统投递，未操作通知中心预览、点击和清理 |
| 通知 | Windows WebView2 | 缺口 | — | — | — | 无 Windows 交互会话，未操作 Toast 投递、点击和清理 |
| 外链与协议 | macOS WKWebView | 缺口 | — | — | — | 测试覆盖宿主链接处理，未从操作系统触发冷启动或热点击 |
| 外链与协议 | Windows WebView2 | 缺口 | — | — | — | 无 Windows 交互会话，未通过注册协议唤起客户端 |

## 流程收口
- M1 已覆盖，独立审查 Approved，no spec delta。后续仅归档文档，沿用受审源码结论。
- 集成位置为 notifications.rs 的 spawn_notification_daemon、sync_conversations_and_cursor、run_single_session_stream，函数体保留。原回执更新与用例分别在 unread.rs 和 unread_tests.rs。未引入 #920。
- 纯内部拆分，交互不变，无关键旅程录屏。临时 Rust 目标目录已回收。保留 worktree 至合入，双端原生构建与测试由 PR CI 承接，不含发布部署。
