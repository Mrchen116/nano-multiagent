# refactor-1112 共享聊天工作区审查

## 范围与版本

- S1–S9 及 A–H，见 [不变性场景](motivation.md)、[设计](design.md) 和 [M1 验证记录](milestones/M1/validation.md)。
- executed_base 为 f37fc36b3be7afbd14012343e6e134e6771dd1c4，validated_at 为 01e1875901370f1a98823d1a89d43a407e58b8a7。
- effective_base 为 f37fc36b3，effective_through 为 01e187590。目标分支在实施期间新增 #902 隧道恢复，两个版本前端及聊天后端入口不受该运维改动影响。受审后仅归集文档证据。
- 整体结论为 Blocked (Inconclusive)。本单保持 active。独立代码审查批准，真实体验与性能复核尚有未验范围。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| A–H 职责、接口与单一权威 | change-code-review 独立 implementation_review，full | pass | 从 router、Page 到 Pane 与话题正文，跟踪访问、时间线、事件合并、滚动及草稿。无存活代码 finding，回归路径及固定扫描入口保留。 |
| 现行消费者保证 | change-code-review 独立 implementation_review，full | no spec delta | 不改变 Web、Desktop 的入口、协议、草稿持久化范围、读取权限或已读策略。 |
| S1–S4、S6、S7 断线恢复与重试、S8 浏览器 | product-journey-review、frontend-experience-review 独立 journey_review | pass | 双视口和独立双人收发、权限、失败重试与阅读边界。既有回底、偏移与深翻入口露出问题在两版均复现，保留非零退出样本，详见 M1。 |
| S5、S7 审批与配置边界、S9 真实产品操作 | product-journey-review、frontend-experience-review 独立 journey_review | inconclusive | 已复核代码作品、任务互斥、转发、搜索、附件收件及真实 PA 回复。审批、配置边界、派生、提炼与替换草稿取消有组件或集成回归，未逐项完成真实交互。 |
| 性能与重绘 | performance-review 独立 journey_review 及 Windows 端验证者 | inconclusive | 两版真实 Chromium 交错采样、独立热切配对和受控流式，未稳定复现可归因于拆分的退化。Mac 热切画面按帧核实，不能据不同终点判定回底提速。Windows 两轮键盘观察均偏慢，无法分离投递、界面绘制和自动化读取成本。 |
| 共享桌面原生入口 | product-journey-review、frontend-experience-review 独立 journey_review | inconclusive | 受审内容及缺口见原生验收表；系统文件、剪贴板及外链的最终结果尚未完整核实。 |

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
| 剪贴板 | macOS WKWebView | 缺口 | 01e187590 | 已打开选词菜单 | 未做跨应用粘贴比对 | 没有对现有系统剪贴板做替换 |
| 文件选择 | macOS WKWebView | 缺口 | 01e187590 | 打开系统文件选择器并尝试输入路径 | 尚未发送 | 文件选择器子窗口拒绝后台输入 |
| 拖放 | macOS WKWebView | 缺口 | 01e187590 | 主区与话题目标 | 未取得接收方原件 | 未操作其他应用的文件管理器窗口 |
| 文件粘贴 | macOS WKWebView | 缺口 | 01e187590 | 主区与话题目标 | 未取得接收方原件 | 未替换用户系统剪贴板 |
| 外链与协议 | macOS WKWebView | 缺口 | 01e187590 | 正文链接 | 未核实系统默认应用接收 | 测试窗口仅限隔离客户端 |
| 快捷键 | Windows WebView2 | 缺口 | 01e187590 | 实际按 Esc、Ctrl+R | 焦点返回根文档，刷新后两份草稿各自恢复 | milestones/M1/validation.md，尚未核实上翻快捷键和禁用态 |
| 右键 | Windows WebView2 | 缺口 | 01e187590 | 右击 Sample 509 | 两版均出现返回、刷新、另存为和打印 | milestones/M1/validation.md，未执行菜单命令或核实禁用态 |
| 剪贴板 | Windows WebView2 | 缺口 | 01e187590 | 消息操作 | 未做独立应用比对 | 复制合成链接后未验证跨应用粘贴结果 |
| 文件选择 | Windows WebView2 | 缺口 | 01e187590 | 附件选择入口 | 收件未核实 | 缺少从选择器至收件方的完整记录 |
| 拖放 | Windows WebView2 | 缺口 | 01e187590 | 主区与话题目标 | 收件未核实 | 未取得资源管理器至收件方的原生证据 |
| 文件粘贴 | Windows WebView2 | 缺口 | 01e187590 | 主区与话题目标 | 收件未核实 | 未取得原生剪贴板文件和收件记录 |
| 外链与协议 | Windows WebView2 | 缺口 | 01e187590 | 正文链接 | 未核实系统默认应用接收 | 缺少原生外链终点记录 |

## 补充复核

独立 journey_review 核对 Mac 进程重启、Windows 回传的原始计时和逐项观察、全量日志，并重算 Windows 五组样本。两轮候选中位数分别高 44、55ms。远端验证者查阅原始 ZIP，复核者依据回传文档，未在本地查阅 ZIP 内的原件。Windows 的刷新与菜单出现只作为局部观察。Mac 缺相同条件的基线进程重启对照。两端仍缺离线缓存与受管更新证据。补充结论仍为 Blocked (Inconclusive)。

## 流程收口

- 结构与代码独立审查通过。全量前端 248 文件 2316 例通过，历史失败及首测、补测边界见 M1。
- 开放问题为原生系统操作及部分真实产品交互未闭环。保留 active 与 Draft，暂不归档。
- 最终 delta 校对为 no spec delta，无长期契约或部署迁移。
- 录屏为受审版本的浏览器宽窄屏、Mac 单窗口翻页、回底和切换对照，媒体留在仓外。
- 已回收 Mac 的隔离 daily 进程、测试 IM、两版桌面进程、浏览器、控制服务、临时数据库、依赖和构建输出，端口释放。Windows 已退出测试宿主、回收临时工作树。保留长期 Windows 仓库、独立开发分支和脱敏验收证据。
