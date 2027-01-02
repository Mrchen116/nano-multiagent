# feat-1259 配置与返回路径审查

## 范围与版本

- 对照 [原始需求与七个验收场景](spec.md)、[设计与五端矩阵](design.md)、[设计审查](design-review.md) 和六份同名增量。覆盖创建和维护助手、修改共用模型、工具依赖、任务、聊天及转发。
- executed_base 47604671d（#1025 由他人合入）。代码首轮 validated_at 1d38469f7。集成复审和两段 Web 实录 validated_at 33505fe1a。后续多功能依赖复核 9395934d5、3136f421c。
- effective_base: `44700255f`
- effective_through: `aed7f03088eb06c3b3437bf736c7d9051f43c552`
- 整体结论：Approved

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 持久化、权限和既有会话使用的模型是否一致 | change-code-review，独立 code_review，完整读写链和修复复审 | pass | model-setup、runtime-partitions、onboarding 同时检查应用、恢复及镜像。DSH 子进程在同一会话、同 revision 下从 test 改为 next，未改内部名。见 [M1 证据](M1-models/evidence/model-edit.md) |
| 编辑多人共用的模型、确认替代 | product-journey-review，独立 journey_review 复核现场、录屏和上游记录 | pass | 三位助手在用 atlas-v2。改成 atlas-v3 后在原会话发消息，再指定 atlas-mini 替代、移除原项并发消息。回环请求分别在 11:04:43 和 11:04:51 命中对应模型，重开配置为 local/atlas-mini。拒绝试答后另加模型的窄屏实测保留原三人绑定 |
| 指定电脑上补齐模型、引擎和不同用途 | frontend-experience-review、product-journey-review，独立 journey_review，实际浏览器 | pass | 独立现场 03–49、62–69，个人助手、审核和后台保留原草稿与允许范围。外部引擎沿用运行条件指引。没有进行真实订阅登录 |
| 移除引擎与工具依赖 | change-code-review、frontend-experience-review，独立代码与实操 | pass | custom-acp-worker.test.tsx 覆盖显式后台引用和删除前检查。工具锁定对照 59–61、70–75，复验 独立现场 85–90（1440×844）和 91–96（390×844），两个名称均能直接定位，插件路径同样生效。没有停止真实任务或卸载插件 |
| 记任务、创建聊天及转发 | product-journey-review，独立 journey_review，实际浏览器和原片 | pass | 390×844 无可写聊天，搜索空后创建助手，403 后保留原模型并另加模型，确认后才记下待办。桌面多步切换及转发取消未发送。message-references 覆盖权限，task-focus-desk 覆盖草稿 |
| iOS 原生设置及返回现场 | frontend-experience-review、product-journey-review，独立 journey_review 复核原始模拟器截图和 XCTest 结果 | pass | live04 同一目标电脑编辑日常主力，预览三人、电脑默认和自动审核。放弃后原值不变，选择快速模型返回私有助手，私有范围保留。live05 复验团队范围，ui07 使用同版原生应用连接先前空态栈，逐层取消恢复名称、搜索、标题、焦点，无创建。 |
| 共享界面及跨包约束 | 主 Agent 自检和独立代码复核 | pass | 两桌面端复用同一 WebView，未改原生系统操作。pnpm typecheck、check:client-contracts、inventory:contracts、check:ios-runtime、前端构建通过。54 个 IM 请求探测无未挂载项。未实测 Mac 和 Windows 原生宿主及 Linux 节点 |
| 最终 delta 核对 | change-code-review，独立 code_review，逐条比对，主 Agent 归并 | aligned | gateway/agent-capabilities 和 im 下 agents-nodes、personal-agent、task-graphs、web-chat-ux、ios-client 共七条要求。保留 #1054 密封字段与 #1046 命名，iOS 不含自定义 ACP 管理入口 |

## Findings 与关闭

- Gate 2 首轮两项严重、四项警告。缩小到现有引擎管理入口，梳理真实会话的解析和广播、休眠策略、镜像增量、布局与验收前提。独立 gate2 第二轮 Approved，详见设计审查。
- 代码首轮要求修改。个人运行分区断开使恢复再次失败、后续状态覆盖替换回执使镜像漏更新、iOS 聊天搜索在未拥有电脑时仍提供创建。主 Agent 在 e3ad63b31 修复，离线子进程从恢复配置启动，已更新的助手随节点后续状态核对，创建前检查拥有范围。ACP 文案与各端已有管理能力在 33505fe1a 对齐。独立 code_review 集成复审确认关闭。
- 回归先见 3 失败、81 通过。合入密封凭据后本机构建未刷新，旧包缺少 sealSecret，重建工作区后 node-secrets 连同节点模型、运行分区、IM onboarding、DSH 模型和空闲保护共 6 文件 92 项通过。已运行任务不被中断，忙时修改实际路由需稍后重试。
- Web 首次 17 文件 221 项中 217 通过、4 项在 5 秒超时。原设置串行重跑 models-page 与 agent-detail-page 两文件，77 项全过。增加多依赖用例后，首轮 221/222，重启助手测试在 5 秒超时。两文件复跑 42/44，单独跑两例 1/2，重启用例仍超时。e2bd67351 将反复全页搜索的按钮限定在打开的管理弹窗中，保留原流程、断言和默认超时。两文件 44/44，最终同一命令覆盖 17 文件 222/222。关键 IM 客户端集成和架构等 22 项检查通过。
- 体验复核发现 task_graph 被任务图和主动筹划同时使用时，泛化提示没有指名，鼠标定位没有可见标记。新增测试先失败，9395934d5 将每项依赖列为按钮，聚焦卡片显示描边，原功能保持开启。proactive-planning-toggle 5 项通过。独立复验还发现第二次打开时提示越界。3136f421c 改为每次用含操作按钮的完整尺寸定位，补连续两次操作及无写入断言。独立 journey_review 复核三次点击均在屏内、选定卡片有 2px 紫色轮廓、开关未改。独立 code_review 核对代码、iOS 夹具和七条归并结果，裁决保持 Approved。
- iOS 首次编译与模拟器启动受本机资源限制。验证发现将新字段混入既有密封向量会破坏原断言，恢复原向量、另设独立测试，live02 与 live05 的 XCTest 4 项、Swift Testing 62 项通过。调整原生自动化定位和滚动，覆盖底栏遮挡与不同模型排序，保留业务结果断言。iOS 转发、PA、后台、审核、工具依赖和替代提交未做原生实操。
- 随包帮助核对问题为「创建助手时缺模型，能在这台电脑上补吗？」核对 nanoassistant-docs 的 web-im-and-agents、nano-agent-management 与 nano-node-management。原有模型接入、登录和简短试答说明仍适用，新增快捷入口保留设置原路径，PA 无新增改密钥或删除权限。实操从主模型进入该电脑设置，返回后选用，故未改随包说明或工具输入。
- 非阻塞观察：更改试用模型标识后，上次 403 仍指名旧标识，直至再次提交。实测可以继续保存，新模型返回成功。

- 仓库检查另记：同步 develop 的 789376dd7 后，docs-check 唯一报错为 #1046 和 #1052 已归档的两个 bugfix-1252 撞号。用 git ls-tree 对照确认二者同在目标分支，均非本单产物。同步 #1060 后 docs-check 通过（259 篇、77 条路由），沿用维护者对 #1052 的编号处理，检查规则不变。

- 远端前端全套首次 2748/2750，agent-features-panel 的英文原名和两秒淡出两个断言失败。本地同文件 11/13 复现。aed7f0308 保留原断言，恢复原文回退及两秒计时，新增键盘聚焦保持与离开淡出断言。两文件 18/18、扩大到 18 文件 235/235 通过，前端类型检查和构建通过。独立 code_review 与 journey_review 定向复审均 Approved。实测中英文、1440×844 与 390×844，无操作约 2.02 秒淡出，悬停 2.8 秒或聚焦 2.7 秒后仍可定位，离开后约 2.06 秒淡出，开关未变。记录于仓外 independent/final，其余录屏与原生路径未改。

## 流程收口

- 重要目标和关键设计覆盖见上表及五端矩阵，编辑在用资源、处理依赖及保留草稿均有对应复核。
- 开放问题：无
- 最终 delta 校对：六份已归并，原有凭据、权限、试答及主引擎交接边界保留。
- 版本变化后保留依据：#1054 和 #1046 后重建集成栈、重新生成客户端校验，补验密封凭据和运行状态。后续功能定位仅涉及 Web 的依赖提示及描边，与两段录屏交互无交集。同步 #1052 的桌面侧栏边界变更，与本单无共改文件，不改变选模型或任务返回路径。#1055 与本单均修改 local-workers/manager.ts，主 Agent 核对其指令与查询未覆盖模型目录更新，重建 cli-runtime、dsh-integration 后运行 model-setup、update-barrier-native、thread-delegated-workers、delegation-context-discipline 和 global-child-tools 共 20 项均通过，pnpm typecheck 通过。
- 关键旅程录屏：33505fe1a 的首次记任务并补齐助手与模型，以及编辑三位助手共用模型两段，原速 76.5 秒，单独交付。无付费上游调用。
- 测试资源回收：四个独立现场及补验栈已停，测试上游已退出。已核对 50245、50959、54922、54923、55424、59939、60874 端口释放及专用模拟器删除，已保留非敏感截图与测试摘要。
- 交付范围：提交至 develop 的 PR。保留本单工作树供后续合入方核实和清理。不含部署、安装包或生产操作。
