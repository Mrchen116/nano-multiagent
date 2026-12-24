# 网关状态、插件清单和卡片导航的独立审查

独立审查者 flakes_review。executed_base 与 effective_base 为 6ed3f9fde0246d76a14df24e272b807b38eb0ab3，集成候选树 6dc856cd41efd574ef15ab6affc633166e6fae71，目标无增量。归档仅同步审查材料。

validated_at: f3c8edac862535786018d7d2292bc2a949894cd3

Approved。findings 为空。

| 问题 | 能力及执行者 | 判断 | 证据 |
|---|---|---|---|
| 是否保持真实插件隔离 | change-code-review，独立审查 | pass | 核对 350 毫秒阻塞时的目录扫描和 parity 测试，另验损坏正式清单、符号链接、非空补丁与未完成临时文件。 |
| 发布失败与关闭是否保留顺序和所有权 | change-code-review，独立审查 | pass | 对照 LaunchAgent 的两次状态落盘序列，另验 unavailable、最后一写失败、关闭及迟到 ready。 |
| 是否保留原失败条件 | change-code-review，独立审查 | pass | 导航阻塞负例仍超时，300 次检查均处于加载。保留原始 CI 分片、超时、热路径、卡片高度和只读断言。历史 CI 的精确延误来源仍未知。 |
| 卡片点击是否保留内容并交付原生 | frontend-experience-review，独立审查 | pass | 复核 393 pt 的前后连续录像及测试观察标签。原具名链接位置、文字和下划线不变。修后保留卡片、原生仅收到一次正确地址，沙箱和原生校验保留。 |
| 与现行契约一致 | 独立契约校对 | no spec delta | 维持 agent-capabilities、service-lifecycle 和 ios-client 已有约定。 |

作者验证含 macOS 登录的关键路径 26/26，Node 与 DSH 41/41，依赖契约 16/16，契约清点、iOS 运行时及客户端契约检查通过。iOS 全套 XCTest 493 项中真机文件保护跳过 1 项，零失败，Swift Testing 114 项通过，IM 外层契约通过。未实测 Windows 登录、真机、物理点按命中和目标聊天页。

## 流程收口

- 开放问题：无
- 本机 2026-12-24-flakes 留存受控实验、失败及通过日志。卡片前后对照片段对应 6ed3f9fde 和 f3c8edac8，模拟器内由测试触发真实渲染的锚点并记录原生接收。
