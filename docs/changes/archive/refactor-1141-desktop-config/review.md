# refactor-1141 Review

## 范围与版本

- M1 配置拆分与宿主发布测试。executed_base 和 effective_base 为 a9c3dffe02d5506c811586d23cefcb83a5324e25。
- validated_at 和 effective_through 为 387c4afc22e72706349dca902c975127783db627。后续仅添加记录与归档。
- 整体结论 Approved。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 入口与数据兼容 | change-code-review 独立 review full | pass | 50 个顶层入口与权限一致，逐块比对生产定义，来源、迁移、默认值、Serde、原子写与日志未变。bridge 复用 paths 处理 Windows 路径。 |
| 跨端停止 | change-code-review 独立 review full | pass | lib.rs 185–217、705–726 未动，两端共享停止入口，保留 Unix flock 和 Windows share_mode。独立复跑最终二进制精确用例通过。确认 stale 再发布 live，放行 403 后下一请求必须为 live，接受后静默、持锁未结束、释放后正常。 |
| 回归 | change-code-review 独立 review full | pass | 九项配置测试保留全部断言，仅调整默认值测试路径构造与黄金向量相对路径。复核全测及慢发布原始日志。 |
| 契约 | change-code-review 独立 review full | no spec delta | docs/specs/im/desktop-client.md 的消费者保证未变。 |
| 验证 | 实施者自检 | pass | config.rs 216 行，子模块最大 526 行，源码检查零阻断。lib.rs 存量超限仅夹具新增 11 行。原 163 项库测试按名称核对，配置测试归入各模块。 |

macOS 执行 cargo test --locked --manifest-path apps/desktop/Cargo.toml -- --test-threads=2。首次库测 159 通过，2 项缺少 proper-lockfile 和 DSH 依赖失败，2 忽略。复用已有依赖后完整重跑 161 + 9 + 1 通过，0 失败，3 项原有忽略由匹配构建 CI 执行。测试副本在写 live 前延迟 250ms，基线重复 stale，新版 1.21s 通过。原用例另复跑三次均通过。本地证据目录 nano-config-1224-evidence 中保留 control.diff、control、slow.diff、verified、full、final、repeat、API、compare。

## 桌面原生验收

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
|---|---|---|---|---|---|---|
| 外链与协议 | macOS WKWebView | 不涉及 | 387c4afc2 | 无 | 未操作客户端 | 深链纯解析移到 config/origin.rs，协议注册、系统唤起与导航未变。 |
| 外链与协议 | Windows WebView2 | 不涉及 | 387c4afc2 | 无 | 未操作客户端 | 共享解析定义原样移动，Windows 系统交互未改动。 |

## Findings 与关闭

独立审查无 findings。首轮依赖缺失通过完整重跑关闭。

## 流程收口

- 重要目标和设计覆盖 M1，设计与代码独立审查均 Approved。
- 开放问题：无
- 最终校对 no spec delta。归档未改变实现，保留受审证据。
- 关键旅程录屏不适用，内部重构与夹具同步不改变用户操作。
- 已回收专用 Cargo 产物和临时依赖链接，无常驻服务。
- 交付 Draft PR，保留 worktree 至合入。Windows 原生测试在远端 CI 核对。
