# refactor-1114 桌面宿主独立联合审查

## 范围与版本

- 覆盖 motivation.md 的 S1–S7 与 design.md 的 M1，整体结论 Approved。
- executed_base: f37fc36b3be7afbd14012343e6e134e6771dd1c4
- effective_base: f37fc36b3be7afbd14012343e6e134e6771dd1c4
- validated_at: d54c6c94f04965fee2d6b0a36bfaa79fb9c28562
- effective_through: d54c6c94f04965fee2d6b0a36bfaa79fb9c28562
- 设计时的 2dba889a3 到实施基线 5db464017 增加了 Windows source smoke、夜间升级混沌及租约测试。两者之间未改宿主和盘点源码。同步 #902 时核对其隧道路由、恢复流程与测试，仅影响生产隧道监督。本单不消费这些状态，未改代理路由策略。最终同树重跑 inventory，保留全部适用检查。
- 独立审查者为 host_acceptance。宿主二进制 SHA-256 为 a96823b74a392c767340bc7b9b19ccf97abfbc784af450912204ec79a0659137。macOS 临时应用壳装载同一二进制，仅供隔离 WKWebView 观察，无系统 URL 注册。原始证据下文路径相对于实施工作树旁的 evidence 目录，临时认证信息和数据库未入库。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 职责、接口、真实路由、授权和异常分支 | change-code-review · host_acceptance · full | pass | 从 lib.rs 两条启动路径经生成路由追至 handler、系统操作、网络与托盘。独立比较原 264 个函数及 55 个 public / crate 级符号，保留原签名和行为。根 589 行，含根的 29 个生产文件最长 647 行，30 个新测试与夹具最长 371 行。见 faithful.log。 |
| 测试迁移和 #885 时限保护 | change-code-review · host_acceptance · full | pass | reviewer/review-check、negative.log、coverage.log。45 条测试、581 处 Rust 断言、36 处 JS 断言、191 行测试注释保留。逐批核对收集、忽略项与 67 个观察的多重集合，最终逐行核查实际语句。检查和创建为 230 与 410 秒，旧路径、同名越权函数和传输误用短客户端被拒绝。 |
| S1–S3 启动、重开、团队与身份 | product-journey-review · host_acceptance · full | pass | reviewer/first.png、reopened.png、teamUrl.png、localNoRemote.png、dmReopened.png。原生首次进入，重开复用端口，接入隔离团队并连接本机，切回后原远端内容不出现，再切回短暂离线后自行恢复。深链和版本隔离结合 VM 与缓存回归。 |
| S4–S5 附件、阅读、工作台 | product-journey-review · host_acceptance · full | pass | journey/pre-send.png、sent.png，reviewer/browserReceived.png、browserDownloaded.png、both-hashes。隔离 Chromium 用受邀成员会话从网页发送，原生私聊实时收件。两份下载均与原文件散列一致，浏览器发件 71 字节，SHA-256 23a30e5b36aa67ce5ba3d470c26aa6f042f1e21211a6485eebaf016444eb0f8c。终端返回 HOST1114-509 并退出 0。断流、Range、越界和过期票据结合回归。 |
| S6–S7 节点与资产 | product-journey-review · host_acceptance · full | pass | reviewer/nodes.png、options2.png、receipt2.png、targetStatus.png。两个节点分别在线，普通助手经界面导入为私有、独立目录与空记忆。journey/receipt-updated.csv 显示创建已提交、节点已应用，操作、节点和指纹一致，生命周期启用。源无心跳计划，按 solo-bridge.ts 不发可选补丁。回滚、自启和导出另核对原回归。 |
| 最终契约校对 | change-code-review · host_acceptance · full | no spec delta | 对照 docs/specs/im/desktop-client.md 与现有调用方，桌面、Node、IM 的输入、时限、隔离、存储与恢复承诺未变。未改变模型消费或随包 Skill。 |

## 实施验证

从工作树根以 Node 24.22.1、pnpm 11.7.0、Rust debug 无调试信息、关闭增量、低并发验证。仓库依赖复用本机 store，按包串行构建与生成 Node 产物，前端使用 npm ci 和现有 build。全部落在隔离目录。

| 批次 | 提交 | 主要维护边界 |
|---|---|---|
| 1 | f2ab98323 | 测试模块、模拟服务与 VM 夹具，分开验证 IPC 和 Boot |
| 2 | bfac268b1 | 身份、会话和认证 |
| 3 | 7caacc84a | HTTP、Upgrade 和精确权限 |
| 4 | 85063471a | 缓存、静态文件和启动数据 |
| 5 | 60bb743fc | 阅读、侧栏及终端 |
| 6 | f57fe0726 | 文件、预览、IPC、轨迹和 Work |
| 7 | 5d103cc34 | 节点、克隆补偿和导出 |
| 8 | 293c25dc6 | 团队、Solo 网络、启动页及变异检查 |
| 9 | 67d3c3eae | 诊断、内部控制、启动与路由装配 |

- 逐批 cargo test --lib host_server:: 均为 59 通过、1 项按既有配置单独执行。对应 .list、.ignored、.host、.ts、.generated、.inventory 以 1、2、3、4b、5、6、7、8、9b 标识。每批 6 文件 11 项 Vitest、生成比对和盘点通过。原路由操作 91 项，含方法扩展 110 组及非法查询。静态 HTML 模板重组 35,695 字节与原始内容相同，三组固定输入一致。
- 最终 Cargo 库 159 通过，附件 9 通过，实例锁 1 通过，另跑库内 2 项同版集成及真实 IM 认证 1 项通过。见 all.cargo、attachments、real.ipc、real.auth。两条未使用函数警告来自未修改的 notifications.rs。quit.node、lifecycle.node 覆盖退出、崩溃恢复和登录时保态。
- typecheck、iOS 运行时生成与类型、仓库契约 149 项通过，见 checklist、contracts.pytest。最终同步后首次整树盘点因本机高负载主动中止，低优先级补跑通过，见 final.inventory 和 coverage.log。scope.log 确认双桌面、候选包、后端、Windows source smoke 等仍触发。原生 CI 和实际发行安装包结果按对应远端版本单列。

## 桌面原生验收表

桌面操作范围：外链与协议

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
|---|---|---|---|---|---|---|
| 外链与协议 | macOS WKWebView | 不涉及 | — | — | — | handle_deep_link_url 和 handle_open_external 保留原调用与拒绝分支，未修改系统 URL 注册和打开方式。未实测系统协议注册。 |
| 外链与协议 | Windows WebView2 | 不涉及 | — | — | — | 同一处理逻辑迁移，未修改 Windows 转交、默认应用或注册表行为。没有 Windows 实机窗口证据。 |

## Findings 与关闭

独立审查无存活 findings。实施中缓存条目和用量测试的可见性问题均在提交前恢复原调用并复跑。8.timeout.ts 记录单进程下 30 秒超时，原测试对每次 Rust 变异重建 TypeScript 程序。改为复用本次未动一侧观察，每次重扫修改侧，保留原时限及所有断言。8.focus 复验测试耗时 12.35 秒，随后整组通过。

第一次试发误用 Gateway 上传路径，服务拒绝后改用普通用户上传路径，并另从真实网页完成第二次发送。高负载下原生终端首次空白，重启终端后执行和退出正常。节点日志曾出现无对象标识的 agent_disabled，目标配置与在线状态已独立验证，未发现两者与本次移动的因果证据。验证使用合成模型服务与测试成员，未向助手发消息。

## 流程收口

- 重要目标和关键设计覆盖为 M1 九批独立构建、反例、同版集成和 S1–S7 联合审查。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对为 no spec delta。
- 受审树之后只补审查记录并归档，未改变受审生产或测试行为。
- 关键旅程录屏不适用，本次保持用户流程与呈现不变。保留原生实际观察截图。
- 双人收件原件已验后移入本轮临时目录。已停止隔离宿主、daily、模型服务及专属浏览器，核实端口释放，删除本轮临时运行数据并清理 Rust 构建产物。
- 交付为 develop 草稿 PR，保留工作树至合入。无合入、发布或部署。
