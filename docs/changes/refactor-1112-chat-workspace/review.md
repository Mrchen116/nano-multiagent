# refactor-1112 共享聊天工作区审查

## 范围与版本

- S1–S9 及 A–H，见 [不变性场景](motivation.md)、[设计](design.md) 和 [M1 验证记录](milestones/M1/validation.md)。
- executed_base 为 f37fc36b3be7afbd14012343e6e134e6771dd1c4，validated_at 为 01e1875901370f1a98823d1a89d43a407e58b8a7。
- effective_base 为 97cd4ebba，effective_through 为 1476bd47c。实施期间的 #902 不改变聊天入口。追加验证期间合入 #904、#906，前端、宿主和产品契约与 01e187590 完全一致。新网关上的宽窄屏交互和生成契约检查单独复验。
- 整体结论为 Blocked (Inconclusive)。本单保持 active。独立代码审查批准，Windows 实际系统交互仍有未验入口。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| A–H 职责、接口与单一权威 | change-code-review 独立 implementation_review，full | pass | 从 router、Page 到 Pane 与话题正文，跟踪访问、时间线、事件合并、滚动及草稿。无存活代码 finding，回归路径及固定扫描入口保留。 |
| 现行消费者保证 | change-code-review 独立 implementation_review，full | no spec delta | 不改变 Web、Desktop 的入口、协议、草稿持久化范围、读取权限或已读策略。 |
| S1–S4、S6、S7 断线恢复与重试、S8 浏览器 | product-journey-review、frontend-experience-review 独立 journey_review | pass | 双视口和独立双人收发、权限、失败重试与阅读边界。既有回底、偏移与深翻入口露出问题在两版均复现，保留非零退出样本，详见 M1。 |
| S5、S7 审批与配置边界、S9 真实产品操作 | product-journey-review、frontend-experience-review 独立 journey_review | pass（已测路径） | 复验代码作品、任务互斥、转发、搜索、附件收件、真实 PA 回复。追加真实 Chromium 和 IM 的分界、批准一次、刷新、派生、提炼入口保持隐藏和替换草稿取消。工具与派生内核为测试节点回执。 |
| 性能与重绘 | performance-review 独立 journey_review 及 Windows 端验证者 | 未发现可归因于拆分的稳定退化 | Chromium 同机交错采样、热切配对和受控流式，Mac 热切画面逐帧核验。Windows 在首测偏慢后补 120 个逐键对照，分离渲染进程输入、帧回调与辅助功能读回。异终点回底、双 RAF 均不能证明像素呈现提速。 |
| 共享桌面原生入口 | product-journey-review、frontend-experience-review 独立 journey_review | inconclusive | 已单列两端收件、系统操作、离线缓存与受管重载。Windows 跨窗口拖放仍无原生终点。 |

## Findings 与关闭

- 代码审查未发现确认的本单新增缺陷。初次工作区回执失败、饱和时独立复跑超时及其后的结果均单列在 M1，不修改既有断言、超时、选路或跳过条件。
- Chromium 单次上翻、无新消息切回偏移及跨多页未读话题入口局部遮挡均在基线重放。本单不改变产品策略，另行调查这些已有问题。
- Mac 高负载下出现空白帧、输入前缀与回底按钮重现。降低负载并复核同一起点后没有稳定复现。该证据不能证明成因或宣称修复。

## 桌面原生验收

仅对受影响入口作出判断。原生操作及补录的范围、宿主版本、窗口尺寸、采样和限制见 [M1 验证记录](milestones/M1/validation.md)。

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
|---|---|---|---|---|---|---|
| 快捷键 | macOS WKWebView | 实测 | 01e187590 | 按 Esc 和 PageUp | 菜单关闭，气泡恢复焦点框，消息区向上滚动 | milestones/M1/validation.md 和原生重启复测 |
| 右键 | macOS WKWebView | 实测 | 01e187590 | 对第 540 条中的 should 右击并引用 | 引用只含所选单词，原草稿保留 | milestones/M1/validation.md 和原生右键选词截图 |
| 剪贴板 | macOS WKWebView | 实测 | 01e187590 | 选词、整条、代码块和消息链接分别复制粘贴 | 独立文本编辑器逐字一致 | milestones/M1/validation.md 与 mac-ops/word、whole、code、link |
| 文件选择 | macOS WKWebView | 实测 | 01e187590 | 系统取消后再选主区 PDF 和话题文档 | 仅目标待发，收件两条，下载字节一致 | milestones/M1/validation.md 与 mac-ops/select-topic.json |
| 拖放 | macOS WKWebView | 实测 | 01e187590 | Finder 分别拖入主区、话题、只读群 | 可写收件各一份，字节一致，只读无跳转或新增文件 | milestones/M1/validation.md 与 mac-ops/drag.json |
| 文件粘贴 | macOS WKWebView | 实测 | 01e187590 | 两处粘贴文件、截图、文本及只读尝试 | 文件各收一份，字节一致，截图和文本均唯一，只读无新增 | milestones/M1/validation.md 与 mac-ops/paste.json |
| 外链与协议 | macOS WKWebView | 实测 | 01e187590 | 人类与助手两条回环链接，普通打开和 Cmd 点击 | 工作台与系统浏览器均收到两条目标 | milestones/M1/validation.md 与 link-log.jsonl |
| 快捷键 | Windows WebView2 | 实测 | 01e187590 | PageUp、Esc、Ctrl+R | 首条 471 到 461，菜单关闭，双草稿恢复，关话题后焦点回到原消息 | milestones/M1/validation.md 和 historyPageUp.txt |
| 右键 | Windows WebView2 | 实测 | 01e187590 | 右键执行回复，直接按 z | 出现整条消息预览，z 追加至主区，选区持续性未证实 | milestones/M1/validation.md 和 Windows-907-Focused.zip 内 reply.jpeg |
| 剪贴板 | Windows WebView2 | 实测 | 01e187590 | 整条、选区、合成链接及独立代码块按钮复制 | 空白编辑器比对成功，独立代码块不含围栏 | milestones/M1/validation.md 和 Windows-907-Focused.zip 内 editor-check.jpeg |
| 文件选择 | Windows WebView2 | 实测 | 01e187590 | 选择器取消，随后主区 PDF、话题文档 | 取消不增加附件，核对接收人下载与摘要 | milestones/M1/validation.md 与 plain907-files.jsonl |
| 拖放 | Windows WebView2 | 缺口 | 01e187590 | 从 Explorer 尝试拖入聊天 | 未取得目标窗口的文件及收件记录 | 工具拒绝跨进程拖放，目标落点超出源窗口边界 |
| 文件粘贴 | Windows WebView2 | 实测 | 01e187590 | 主区与话题 Ctrl+V | 保留误粘旧内容及 401，重测收件各一份，归属与摘要一致 | milestones/M1/validation.md 与 plain908-files.jsonl |
| 外链与协议 | Windows WebView2 | 实测 | 01e187590 | 单击人类链接，右键外开 Markdown 链接 | 工作台与系统浏览器分别收到目标回环请求 | milestones/M1/validation.md 与 plain908-network.jsonl |

## 补充复核

- “实测”仅覆盖表内入口。邮件协议、无处理器及剪贴板被拒时的反馈未测。原生验收保留首轮失败和追加记录，见 [逐端样本与边界](milestones/M1/validation.md)。
- 独立 journey_review 复算 Windows 首轮输入，候选两个中位数分别增加 44 和 55ms。追加 120 个有效样本分离投递、辅助功能读回和渲染进程回调。翻页后双 RAF 中位 51.3 → 41.15ms，刷新后 30 → 29.75ms，刷新 P95 42.4 → 44.2ms。不能将初始差异归因于拆分。远端验证者直接查阅 ZIP，复核者依据逐键回传和文件索引，未直接读取包内截图。
- 两端均核验离线已读主区和话题及受管本地重载后的主区和话题草稿。重载未涉及下载更新。Mac 退出后联网重开，两版均保留账号且原文可读，未发送草稿为空。候选从离线冷启动自动重连后，新输入的两份草稿均保留。Windows 缺重连后自动登录证据。
- 两版取消 PA 草稿替换后焦点均在页面主体，审批等待文字均有低对比度。候选实测窄屏没有欢迎页，切换后原草稿仍在。真实 PA 回复仅观察到完成事件，多段更新采用受控节点。

## 集成增量

主分支推进至 4919df5ab。独立 implementation_review 在 1476bd47c 与 4919df5ab 的合成树 0d28f1a87910e2dcf6dba3e392847ec278bb88f9 复核。前端与 01e187590 同树，IM 和 Node 源码与 97cd4ebba 相同，Desktop 与 iOS 与 4919df5ab 相同。产品契约和共用资源无差异。iOS 的 #905 只触及独立原生聊天实现和相应记录。#903 的代理、用户流、身份与会话、阅读缓存、重载、文件处理函数除模块可见性外原文一致，生成路由未变。静态审查未发现组合缺陷。

现有两端原生实测的受信宿主均为 2.12.0，未运行 #903 重新编译的宿主。#903 的独立验收使用新宿主及此前 IM 和 Node，其 Rust 产物已回收。#907 新网关补验使用受控节点。缺少新宿主、新 IM 和实际新 Node 同场的恢复、撤权、文件与重载组合验证。本草稿保留已执行的版本记录及后续增量，待有可用同源宿主和隔离运行资源后复核组合结果。

## 流程收口

- 结构与代码独立审查通过。全量前端 248 文件 2316 例通过，历史失败及首测、补测边界见 M1。
- 开放问题为上表的 Windows 拖放及最新组合的实机验证。保留 active 与 Draft，暂不归档。
- 最终 delta 校对为 no spec delta，无长期契约或部署迁移。
- 录屏为受审版本的浏览器宽窄屏、Mac 单窗口翻页、回底和切换对照，媒体留在仓外。
- 已回收 Mac 的隔离 daily 进程、测试 IM、两版桌面进程、浏览器、控制服务、临时数据库、依赖和构建输出，端口释放。Windows 已退出测试宿主、回收临时工作树。保留长期 Windows 仓库、独立开发分支和脱敏验收证据。
