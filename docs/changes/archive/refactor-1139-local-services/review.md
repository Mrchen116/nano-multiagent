# refactor-1139 本机服务拆分审查

## 范围与版本

- executed_base 为 a9c3dffe02d5506c811586d23cefcb83a5324e25。
- 初审 bc77f0f506a5933e02cf66a0a52ab8a66fadb242，复审核对节点就绪等待和补充测试。
- validated_at 与 effective_through 均为 da497e744bc935c8e48ba0b80ab2bc8767012a64。实际测试源码 c01a25819353fc93402d25a8a5e8050fb7f732e7，此后只改编号、文档矩阵与归档。effective_base 同执行基线。
- 审查范围见 motivation.md 和 design.md 的 M1-node 与 M2-im。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| M1 离线安装、资源访问 | change-code-review，独立 review 初审 full | pass | 4b212261d 将资源校验、解包、发布、缓存、安装器及外部打开拆开，核对原函数、发布锁、路径防护、权限及可见性。local_node 9 项通过，含真实 proper-lockfile 竞争和中断恢复。 |
| M2 接管、网络与启动 | change-code-review，独立 review 初审 full | pass | 身份验证、有界终止、代理、访问策略与会话鉴权保持。新增等待健康期间取消和真实子进程回收断言。节点等待的职责遗漏单列 R1。 |
| R1 节点等待及最终契约 | change-code-review，独立 review closure + delta | pass | da497e744 复核 readiness::wait_for_node 与入口回收，保留 60 秒默认上限、轮询、取消、原错误与停止顺序。IM 9 项通过，no spec delta。 |
| 集成验证 | 作者执行，独立 review 核对原始日志 | pass | macOS 162 库测试、9 附件、1 实例锁通过。3 项默认忽略，需同版构建产物。 |

## Findings 与关闭

R1（中，confirmed）初审在 local_im.rs 原 387–438 行发现入口仍读取网关文件并轮询。接受并在 c01a25819 搬至 readiness.rs，入口保留先停止节点再停止 IM 的顺序。复审确认已关闭。新增测试覆盖连接确认且缺状态文件、未连接取消、就绪且已连接。无存活问题。

## 验证与限制

- 基线缺少 proper-lockfile，补 NODE_PATH 后 local_ 24 项通过，1 项默认忽略。未更改断言。
- 首轮完整库测试 159 项通过，2 项失败，2 项默认忽略。缺少 DSH 依赖，另一次 Solo 引导返回与夹具格式不同的拒绝响应，来源未确认。复用已有依赖后，同一二进制定向复跑两项均通过。修订前后两次完整测试均通过。
- 最终执行 cargo test --locked --manifest-path apps/desktop/Cargo.toml -- --test-threads=2，含 Solo LAN、Tailscale 夹具及真实 DSH 代理。原始日志 nano-local-final2.log、nano-local-im3.log。Windows 原生矩阵、IM 登录、Node 管道与真实更新请求由 CI 补验。

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
|---|---|---|---|---|---|---|
| 外链与协议 | macOS WKWebView | 不涉及 | c01a25819 | 未触发 | 无交互变化 | local_node/shell.rs 原函数完整迁移，未改系统调用和协议过滤，未做原生点击。 |
| 外链与协议 | Windows WebView2 | 不涉及 | c01a25819 | 未触发 | 无交互变化 | local_node/shell.rs 保留 ShellExecuteW 和原参数，未改系统交互，未做原生点击。 |

## 流程收口

- 整体结论为 Approved。设计与实施审查已收口，无开放 finding。
- 两入口分别为 487、600 行，新生产文件最大 368 行。相邻源码测试、updater、notifications、公共契约及 CI 未改。
- 仅调整内部归属，无新交互旅程或录屏要求，无迁移。归档只改文档，保留受审结论。
- 已回收专属 Rust target 和依赖链接。独立 worktree 保留到合入，交付止于 Draft PR 和 CI，无发布部署。
