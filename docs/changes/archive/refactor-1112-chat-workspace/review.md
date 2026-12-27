# refactor-1112 共享聊天工作区审查

## 范围与版本

- S1–S9 及 A–H，见 [不变性场景](motivation.md)、[设计](design.md) 和 [M1 验证记录](milestones/M1/validation.md)。
- executed_base: `f37fc36b3be7afbd14012343e6e134e6771dd1c4`
- validated_at: `01e1875901370f1a98823d1a89d43a407e58b8a7`
- effective_base: `eaeff601a457164456e6f17545aeaef71d735584`
- effective_through: `44363e2e4fa1286654ddf34f90254f03d8a49e1c`
- 自首轮验收后仅同步目标分支和补充文档。首轮及集成树的前端和产品契约源码完全相同。各轮宿主、IM 与 Node 的区别见 M1。
- 整体结论为 Approved。独立代码、真实旅程、性能和集成审查均批准本次共享重构。Windows 新宿主未复测，旧宿主操作及跨进程拖放边界保留在表中。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| A–H 职责、接口与单一权威 | change-code-review 独立 implementation_review，full | pass | 从 router、Page 到 Pane 与话题正文，跟踪访问、时间线、事件合并、滚动及草稿。无存活代码 finding，回归路径及固定扫描入口保留。 |
| 现行消费者保证 | change-code-review 独立 implementation_review，full | pass | no spec delta。不改变 Web、Desktop 的入口、协议、草稿持久化范围、读取权限或已读策略。 |
| S1–S4、S6、S7 断线恢复与重试、S8 浏览器 | product-journey-review、frontend-experience-review 独立 journey_review | pass | 双视口和独立双人收发、权限、失败重试与阅读边界。既有回底、偏移与深翻入口露出问题在两版均复现，保留非零退出样本，详见 M1。 |
| S5、S7 审批与配置边界、S9 真实产品操作 | product-journey-review、frontend-experience-review 独立 journey_review | pass | 复验代码作品、任务互斥、转发、搜索、附件收件、真实 PA 回复。追加真实 Chromium 和 IM 的分界、批准一次、刷新、派生、提炼入口保持隐藏和替换草稿取消。工具与派生内核为测试节点回执。 |
| 性能与重绘 | performance-review 独立 journey_review 及 Windows 端验证者 | pass | 未发现可归因于拆分的稳定退化。Chromium 同机交错采样、热切配对和受控流式，Mac 热切画面逐帧核验。Windows 在首测偏慢后补 120 个逐键对照，分离渲染进程输入、帧回调与辅助功能读回。异终点回底、双 RAF 均不能证明像素呈现提速。 |
| 共享桌面原生入口 | product-journey-review、frontend-experience-review 独立 journey_review | pass | 两端原有受信宿主和共享前端对照，最新同源 Mac 宿主联合实测。仅对本次改动所及的共享交互作出结论。各系统操作与版本限制详见下表。 |
| 新宿主、新 IM、实际 Node 与候选前端 | change-code-review 独立 implementation_review 及 journey_review | pass | 原生双区收件、受管重载、在途重启去重与私群撤权进入同一隔离环境。原始断言失败与同 ID 收敛时间详见 M1。 |

## Findings 与关闭

- 代码审查未发现确认的本单新增缺陷。初次工作区回执失败、饱和时独立复跑超时及其后的结果均单列在 M1，不修改既有断言、超时、选路或跳过条件。
- Chromium 单次上翻、无新消息切回偏移及跨多页未读话题入口局部遮挡均在基线重放。本单不改变产品策略，另行调查这些已有问题。
- Mac 高负载下出现空白帧、输入前缀与回底按钮重现。降低负载并复核同一起点后没有稳定复现。该证据不能证明成因或宣称修复。

## 桌面原生验收

按当前版本登记。9c6c426e 使用与其桌面源码完全相同的 #903 Mac CI 二进制和本次候选前端。Windows 行中的旧观察均指 01e187590 前端及官方 2.12.0 宿主，不能证明 #903 新宿主实测通过。详见 [版本和操作证据](milestones/M1/validation.md)。

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
|---|---|---|---|---|---|---|
| 快捷键 | macOS WKWebView | 实测 | 9c6c426e | 右击消息，按 Esc | 退出原生菜单，选词操作可继续 | milestones/M1/validation.md 和 joint/mac/extra/esc-word.png |
| 右键 | macOS WKWebView | 实测 | 9c6c426e | 话题右键选词 handbook，执行 Quote | 仅引用所选单词，清除后未发送 | milestones/M1/validation.md 和 joint/mac/extra/word-thread.png |
| 剪贴板 | macOS WKWebView | 实测 | 9c6c426e | 整条与选词分别复制到空白编辑器 | 整条包含完整链接，选词仅 handbook | milestones/M1/validation.md 和 joint/mac/extra-copy/README.md |
| 文件选择 | macOS WKWebView | 实测 | 9c6c426e | 两处取消后选择主区 PDF 和话题文档 | 仅目标待发，收件两条，下载字节一致 | milestones/M1/validation.md 和 joint/extra-picked.json |
| 拖放 | macOS WKWebView | 实测 | 9c6c426e | Finder 分别拖入主区、话题和只读群两区 | 可写收件各一份，字节一致，只读无跳转或新增文件 | milestones/M1/validation.md 和 joint/mac/receiver-phase.log |
| 文件粘贴 | macOS WKWebView | 实测 | 9c6c426e | 两处粘贴各自文件及只读尝试 | 文件各收一份，字节一致，只读无新增 | milestones/M1/validation.md 和 joint/extra-receipts.json |
| 外链与协议 | macOS WKWebView | 实测 | 9c6c426e | 消息链接普通打开和 Cmd 点击 | 工作台与系统浏览器分别收到同一路径 | milestones/M1/validation.md 和 joint/extra-links.log |
| 快捷键 | Windows WebView2 | 缺口 | 01e187590 | PageUp、Esc、Ctrl+R | 旧宿主观察。首条 471 到 461，菜单关闭，双草稿恢复，关话题后焦点回到原消息 | 新宿主未复测。milestones/M1/validation.md 和 historyPageUp.txt |
| 右键 | Windows WebView2 | 缺口 | 01e187590 | 右键执行回复，直接按 z | 旧宿主观察。出现整条消息预览，z 追加至主区，选区持续性未证实 | 新宿主未复测。milestones/M1/validation.md 和 Windows-907-Focused.zip 内 reply.jpeg |
| 剪贴板 | Windows WebView2 | 缺口 | 01e187590 | 整条、选区、合成链接及独立代码块按钮复制 | 旧宿主观察。空白编辑器比对成功，独立代码块不含围栏 | 新宿主未复测。milestones/M1/validation.md 和 Windows-907-Focused.zip 内 editor-check.jpeg |
| 文件选择 | Windows WebView2 | 缺口 | 01e187590 | 选择器取消，随后主区 PDF、话题文档 | 旧宿主观察。取消不增加附件，核对接收人下载与摘要 | 新宿主未复测。milestones/M1/validation.md 与 plain907-files.jsonl |
| 拖放 | Windows WebView2 | 缺口 | 01e187590 | 从 Explorer 尝试拖入聊天 | 旧宿主观察。未取得目标窗口的文件及收件记录 | 新宿主未复测。工具拒绝跨进程拖放，目标落点超出源窗口边界 |
| 文件粘贴 | Windows WebView2 | 缺口 | 01e187590 | 主区与话题 Ctrl+V | 旧宿主观察。保留误粘旧内容及 401，重测收件各一份，归属与摘要一致 | 新宿主未复测。milestones/M1/validation.md 与 plain908-files.jsonl |
| 外链与协议 | Windows WebView2 | 缺口 | 01e187590 | 单击人类链接，右键外开 Markdown 链接 | 旧宿主观察。工作台与系统浏览器分别收到目标回环请求 | 新宿主未复测。milestones/M1/validation.md 与 plain908-network.jsonl |

## 补充复核

- “实测”仅覆盖表内入口。邮件协议、无处理器及剪贴板被拒时的反馈未测。原生验收保留首轮失败和追加记录，见 [逐端样本与边界](milestones/M1/validation.md)。
- 独立 journey_review 复算 Windows 首轮输入，候选两个中位数分别增加 44 和 55ms。追加 120 个有效样本分离投递、辅助功能读回和渲染进程回调。翻页后双 RAF 中位 51.3 → 41.15ms，刷新后 30 → 29.75ms，刷新 P95 42.4 → 44.2ms。不能将初始差异归因于拆分。远端验证者直接查阅 ZIP，复核者依据逐键回传和文件索引，未直接读取包内截图。
- 两端均核验离线已读主区和话题及受管本地重载后的主区和话题草稿。重载未涉及下载更新。Mac 退出后联网重开，两版均保留账号且原文可读，未发送草稿为空。候选从离线冷启动自动重连后，新输入的两份草稿均保留。Windows 缺重连后自动登录证据。
- 两版取消 PA 草稿替换后焦点均在页面主体，审批等待文字均有低对比度。候选实测窄屏没有欢迎页，切换后原草稿仍在。真实 PA 回复仅观察到完成事件，多段更新采用受控节点。

## 集成增量

目标分支推进至 4919df5ab。独立 implementation_review 在 1476bd47c 与 4919df5ab 的合成树 0d28f1a87910e2dcf6dba3e392847ec278bb88f9 复核。前端与 01e187590 同树，IM 和 Node 源码与 97cd4ebba 相同，Desktop 与 iOS 与 4919df5ab 相同。产品契约和共用资源无差异。iOS 的 #905 只触及独立原生聊天实现和相应记录。#903 的代理、用户流、身份与会话、阅读缓存、重载、文件处理函数除模块可见性外原文一致，生成路由未变。静态审查未发现组合缺陷。

随后合并目标分支得到 9c6c426e，与组合树的源码一致。独立核对 #903 CI 产物源提交和压缩包摘要。新宿主加载与受审前端相同的脚本，在新 IM 与实际新 Node 上完成受管重载、文件收件、在途回复重连及撤权重入。先前组合问题已关闭。首轮助手正常送达未触发中断，第二轮在已接受且尚未生成回复时重启，初次检查读到 sent，依据同一消息唯一完成回执复核，完整时序见 M1。

独立 implementation_review 与 journey_review 更正先前把每种系统输入方式都视为本单双端必验的判断。本单必须在双端原生环境验证共享滚动、读写、恢复和实际受影响的交互。两端均已使用对应前端进行原生对照。Windows 拖放机制没有改动，原计划没有另设 Explorer 跨进程投递为独立验收结果。按[验收范围](../../../development/frontend-experience.md)和[合入检查](../../../development/change-workflow.md)披露 Windows 当前版本和拖放证据缺口。依据为原设计、实际调用链和用户可观察结果，脚本仅校验记录。

最后同步 #908 至 44363e2e4。原生组合运行和录像对应 9c6c426e，后续变更只收拢 Node 注册和运行时恢复的代次重试定时器。独立 implementation_review 核对 Node 的原重连证据、最新增量、14 项定向测试及其他端同树范围，确认无新增问题。另以新 Node 重启 IM 并复核原消息、回执、撤权读取，无须重复提交助手请求。

## 流程收口

- 全量前端 248 文件 2316 例通过，组合树 125 项窄测、10 项静态契约与 113 项 Python 契约通过。执行记录、失败样本和复验边界见 M1。
- 开放问题 / pending / inconclusive：无
- 合入时保留 Windows 版本差异、未成功的系统拖放和未录制连续画面的说明。未改变原有产品范围，无长期契约或部署迁移，最终 delta 校对为 no spec delta。
- 仓外保留 01e187590 及基线的浏览器宽窄屏、Mac 原生翻页、回底、切换片段和 9c6c426e 的原生收件及回复重连过程。Windows 仅留实机截图、辅助功能及逐键数据，不能判断帧间闪动。
- 测试宿主、IM 和 Node 已停止，核对专用端口释放，仓外保存脱敏证据。等待草稿 PR 审查，未合入或部署。
