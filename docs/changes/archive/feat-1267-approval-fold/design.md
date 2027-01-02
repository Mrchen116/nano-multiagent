# feat-1267: 独立审批的紧凑摘要与逐项回查 — 技术方案

> 对齐 [spec.md](spec.md) v3 · [交互原型](prototype.html) · 基线 origin/develop@e3c0bf186

## Changelog

### #1069 交互修订 · S8

- 原录屏约 00:34.7 和 00:39.2。worker-permission-cards.ts 先发布创建消息再发布 permission.request，chat-stream-reducer 在两帧之间只有审批预览。当前允许即被归组，后续按钮可在相同位置出现。补充原型见本机 ~/.codex/visualizations/2026/12/31/01a2ca58-fbf1-76f0-8ddc-be8883ed6443/feedback/approval-feedback.html。该原型的时序沿用，按钮区的文件名按用户最新意见删去，摘要沿用数量与来源。既有 prototype.html 对同一处过渡以本节为准。
- M1 内补充 F。仅本页主人点击的主时间线独立申请进入反馈期，用原消息与请求身份记录。点击立即锁定，短提交保留按下状态，等待时间长时明确提交中，submitted 等待设备确认。仅依据 HTTP 或事件确认的真实结果，原标题、范围与当前展开内容留在原位，按钮区改为本地化状态与图标约 620 ms。允许只写「已允许」，不复述操作对象。拒绝显示「已拒绝 · 未执行」，失败可重试，失效、取消、超时遵循原终态。反馈结束恢复已有历史投影。历史、别处确认或刷新不主动播放。
- 在 approval-timeline 的展示层临时阻止该条提前归组，连续同源按现有身份与分隔判定，在当前加载的连续段内标明「第 N 项」，不虚构总数。原来就在场的其他申请仍可操作。只在反馈交接时短暂暂缓紧随新申请及其过渡预览，时间有界、直接定位优先。不得丢弃普通消息或按文本生成操作。新卡轻微入场，减少动态效果时靠文字和序号。无需改变 REST、WS 数据、执行权限或读写记录。
- F / S8 沿用 M1 双轨。作者用组件测试覆盖快慢确认、重投、同名、命令、未知工具、序号分界、拒绝与错误，以及隔离浏览器真实连续操作。独立 change-code-review 检查时序、契约和旧行为，frontend-experience-review 与 product-journey-review 在同一现场核对点击处反馈、连点和下一项。重录受影响的真实决策片段，保留旧版、历史与多引擎回放的未变证据。无迁移或模型输入变化。

## 现状分析

### 涉及范围

用户的 Desktop 截图里，主聊约 666 CSS px 宽。三条已允许记录各有外气泡、同一句来源、动作标题、目标框、跨行路径和查看详情。按钮已经消失，但聊天上下文仍被挤出屏幕。截图取自本轮附件，未操作用户真实会话。

- `packages/personal-assistant/src/worker-approvals.ts` 的 open/publish 区分 Worker 与主引擎，后者使用会话 ID 并带 isMainAgent。独立 Worker 的 workerId 表示派工来源，可以多次接收指令，不能据此声称工具执行完成或统计出具体几项业务任务。
- `apps/im-server/src/worker-permission-cards.ts` 的 create 按请求创建独立私聊消息，重投返回同一消息。不是单卡内部的长列表。summary 历史由 `message-records.ts` 保留 Worker 信息，`packages/product-contracts/src/im-chat-http.ts` 保留 worker、agent_id 和审批字段，不保证返回 run_id。
- `src/IM/frontend/src/features/chat/components/` 中，message-pane.tsx 排列时间线及分隔，message-bubble.tsx / message-frame.tsx 持有单条定位与消息操作，message-contents.tsx 判定独立卡并隐藏替代正文。permission-card.tsx 的终态仍渲染标题及目标。仅改卡片 padding 会留下每条消息的外壳和间距。

首版将一条演示用布尔值单列为脱敏参数，第二版又假设能得到原文和替换文本。核查驱动及实际审批消息后，两者均退出本次原型。permission-card.tsx 的 formatToolInput 格式化的是收到的 tool_input。此字段在外部引擎审批中经常只是操作摘要。

- `packages/cli-runtime/src/drivers/drivers.ts` 的 actionTarget 筛选目标、命令、工作目录、原因等字段，排除正文与补丁。Codex 和 Claude Code 的请求有不同摘要。acp-driver.ts 组合工具更新与权限请求，按 kind、title、input 及可选 locations 生成摘要。无足够依据的请求可能在驱动内终止，聊天里没有对应人工卡。
- CLI 主引擎和 CLI 派工在 cli-main-runtime.ts 的 handleCliNativePermission 消费 action.summary。DSH 路径由 dsh-integration/src/policy/approval.ts 转交 action.summary，经 dsh-integration/src/index.ts 的 askWorkerOwner 发送 safeSummary。PA 将它放入 tool_input。外层 locations 可能也被单独传递。前端无法从路径还原文件内容。
- `packages/product-contracts/src/permission-presentation.ts` 的 presentPermissionRequest 已按类型与工具名解析标题、状态及单个关键目标。实测回放的 Codex item/fileChange/requestApproval 返回 generic_tool 和空 target，item/commandExecution/requestApproval 也为 generic_tool；ACP 执行命令时 target 可能选取 toolSummary。只使用短预览会漏掉多文件或真正的命令。

### 既有约束

遵循 [审批卡契约](../../../specs/im/tool-timeline.md) 的五类结果、旧卡、拒绝说明和脱敏要求，以及 [主聊天体验](../../../specs/im/web-chat-ux.md) 的定位与阅读连续性。只改 Web 主时间线视图，不改变消息实体、权限判断、既有传输和模型所见信息。随包 Skill 无需修改，现有逐项批准与拒绝语义和入口不变。

### 可复用能力

复用 presentPermissionRequest、formatWorkerRuntimeName、原详情及 i18n，使用 terminalOutcome 区分状态。沿用 workspace-timeline 的 REST/WS 合并和 chat-stream-reducer 的 request_id 更新。复用原 MessageBubble 的单项操作与主聊滚动，不在服务端汇总或拼接正文。

### 相关历史

[feat-1208](../feat-1208-permission-approval-card-ux/design.md) 已统一终态和单线程内嵌卡边界。保留它的逐条审批、有效期、五种结果和脱敏约束。仅 Web 私聊主时间线将待决与已处理申请对齐为同一套阅读顺序。

## 架构总览

在 MessagePane 已排序且带分隔信息的 rows 上一次线性扫描，给符合条件的行附加临时展示信息。独立终态显示一行。同一来源连续允许的首行承载摘要，展开时逐条恢复原消息对应的紧凑行。单项仍用原 message.id 和 request_id，数量按当前加载到且连续可见的独立请求计。无新 API、缓存表或后台状态。单个 M1 交付整个交互。

## 关键决策

1. **同一派工按同一 Worker 的连续片段理解。** 必须同会话、同发送者、同非空 agent_id、同非空 worker.workerId、同 runtime 和 label，且非 isMainAgent。运行时或标题相同不足以判同源。连续主引擎请求、来源缺失的旧卡均只收成单项。摘要只声称「已允许 N 项操作」。
2. **审批时完整，确认后降为记录。** 收起态去掉外层大气泡、常驻路径框和重复来源。薄边浅底，结果图标配文字，次要信息弱化，尾部箭头表示整行可点。单项一步到详情，多项先查看清单。拒绝说明默认一行，长说明从详情看全。拒绝、超时、取消、失效保留准确文案和「未执行」。无批量操作。
3. **保持原来正在看的内容。** 摘要默认合上，用户展开过的组在追加时保持展开。定位某项主动揭示，切换会话或刷新回默认。折叠不改已读数据、顺序、引用与操作对象。

4. **同一种操作共用一种排版。** 标题和状态、来源、操作范围、技术详情、逐项决策顺序固定。派工与执行引擎分行，长列表内组头保留结果和来源。操作范围按记录中能确定的动作呈现。同一个引擎可出现多种操作，不按品牌分支；扩展工具也不要求为每个名称做一张卡。
5. **明确缺失的信息。** 只知道路径时明确无法预览改动。把操作说明和实际命令分开，所有已知文件可见。技术详情供核对收到的审批摘要，不声称是原工具调用或执行结果。不改审批链路、采集范围、脱敏策略和模型输入，不从本地文件、日志或模型重建缺失内容。

## 接口与数据流

- 从 MessageContents 抽出共用独立卡判断。在主聊天渲染点显式开启紧凑外观，避免影响 Work、ThreadColumn 和单线程过程。只聚合单条纯独立审批消息，且 status=resolved、terminalOutcome=allow_once。带话题入口、引用、附件、其他卡片、可见过程或额外内容的行保留原消息布局，多个请求不跨消息归组。text 历史、配置分隔、时间、首未读、普通消息、其他来源和所有非候选行都截断，分隔后的首项可以开始新组。先分段再渲染，不按时间猜测同源。
- 输出按 message.id 索引的组首、成员顺序与短摘要。无额外空行，组头不套用第一条的右键操作。展开后每个成员仍走自身消息操作、时间与目标。详情使用原结构化数据：文件仅在摘要取末段，命令等用现有人话动作和截断目标，无目标只写动作。长路径与参数可换行，保留原有来源、原因、工具名和脱敏参数。中英文沿用语义键，键盘 Enter/Space、aria-expanded、可见焦点和结果播报可用。
- **详情同源。** 在 Web 主聊天内共用展示逻辑。派工显示 worker.label，引擎显示其运行时的展示名，主引擎不冒称派工；未提供的信息不拼出假身份。沿用 presentPermissionRequest 的目标和上下文原因。文件位置独立于工具参数，若都有但不一致，分别标出申请位置与参数路径，不替用户选定或把一份改动套给另一条路径；多目标无法一一匹配时不强行关联。
- **局部展示转换。** 复用 presentPermissionRequest 的类别、状态、上下文原因及标题；在 Web 私聊主栏用一个纯函数从同一请求补足操作范围，不修改公共预览文案。优先遵循明确的动作类别。只对未识别的已知协议方法作有依据的补充，item/fileChange/requestApproval 与 applyPatchApproval 读取 files，item/commandExecution/requestApproval 与 execCommandApproval 读取 command。未匹配时保留原类别。严禁仅凭 path 推断写入、仅凭 title 推断命令、按 runtime 选择布局。
- **文件。** 保留已知读、写、改、删、移动等动作，使用完整 locations、摘要内位置、files 或已知路径键。仅相同位置去重，保序，路径不一致展示两种来源。多文件给数量和各路径；只知道涉及变更时用「变更」，不推测是新增或删除。写入和变更仅有路径时提示审批摘要未包含正文或改动。拒绝时仍能核对当时的范围。
- **命令。** 从实际摘要（可在 input 子对象中）分别读取说明、cwd 和命令文本。完整显示已有命令，长行可折行；如仅有参数数组，按参数列出，避免拼成似是而非的可执行文本。toolSummary、reason 等说明不能替代 CommandLine 或 command。重复值只呈现一次，缺少实际命令时直说未提供。说明保留来源语言。可执行内容始终按文本转义。
- **其他。** 保留已有网络、消息、电脑等专用动作语义与关键对象。无已知类别时用可读标题或工具名和可确认的资源，不能把未知操作描述成已知类型。默认不展示原始 JSON。缺少目标时不造目标。
- **技术详情。** 按需展开工具名、适用的派工 ID、独立位置（如有且未随摘要出现）和原 tool_input 的整体脱敏记录，保留嵌套结构与已有字段。没有输入时不填造参数。长组超过十项时末尾也可收起，焦点回组头。

- 决策仍由 PermissionCard 逐条处理，保留禁用、失效和只读校验。发送中、submitted、未确认、失败都不能按用户刚点的按钮计数。明确失败保留说明与重试入口。HTTP 已确认 resolved 时卡片先原位收紧，聚合由时间线确认数据驱动（permission.resolved 或重新读取历史）。HTTP 先到且 WS 未达时通过原消息刷新入口对账，不能一直等下一次进聊天。重复事件只替换原请求。确认拒绝保留说明，非允许始终单列。
- 展开选择用会话内消息 ID 表达，合组或前插历史后按成员归属恢复；单项转组时正在查看的详情继续显示。折叠后焦点回摘要。用组首与成员 ID 映射保留滚动锚点，避免插入空白隐藏行。关闭时阅读位置指向成员则按组首恢复，底部阅读进度按组尾的原消息处理，不把组首当最后一条。仅在用户跟底时跟随下一项，翻历史时以原可见行补偿高度变化。覆盖 use-message-scroll 及其已读观察路径。
- `use-chat-location.tsx` 的 locatorMessageId 已经由 chat-workspace-page 传入 focusMessageId。定位目标首次渲染时同步揭示所属组与目标项，按组头高度给定位和键盘焦点留位，确保能同时辨认结果、来源、目标和已有操作范围。组头过长时压缩次要文字且可展开查阅。保留原 chat-message-<id> 和 data-message-id 后再滚动。MessageBubble 的引用、原地跳转及其他直接查 DOM 的主聊入口先经同一揭示动作，提交 DOM 后复用原有滚动和高亮；不要把用户之后的收起操作反复覆盖。

## 前端原型

[prototype.html](prototype.html) 离线打开。选择「文件操作」「执行命令」「扩展工具」后切样本或点「并排对比」，通过技术详情核对摘要。「连续审批」重现截图三项、再批一项、长列表、分隔与未放行。原卡片对照、模拟时效、失败注入、定位、重置、标注、并排对比及来源说明只属于评审环境。周边聊天为静态示意，不执行任何操作。

### 样本与证据边界

| 入口 | 数据来源 | 可验证事实 |
|---|---|---|
| Antigravity 三个文件、一条命令 | 2026-12-31 按截图同一派工、文件和引擎匹配，仅读取有关 IM 独立审批结构。该 Agent 的 15 条中 9 条文件、6 条命令。原型用 3 条文件和另一个派工的 1 条命令，替换用户目录、标识、分支和命令标题等值 | write_file 与 edit_file 的 input 仅有 Path。run_command 的 input 为 CommandLine 与 toolSummary。没有从原文件补充正文。历史已允许，原型重放为待决 |
| Claude Code 写入和命令 | 2.1.332，本地固定模型响应，隔离 CLI 工作目录。真实 CLI 发出 Write、Bash，实际 openCliWorker 取得 action.summary，受控桥接到 WorkerApprovals，均拒绝且未执行 | Write 仅有 file_path 和 reason，Bash 为 command 和 reason。保留原字段，工作路径脱敏。并非线上聊天 |
| Codex 多文件、命令 | 本机 0.177.3 使用本地模型返回 pwd 请求，自动审核没有放行，无人工卡。两个示例另用测试进程按 local-worker-permissions.test.ts 的绑定帧形态回放到仓库驱动 | 由真实驱动提取 files 和 reason，或 command、cwd 和 reason。没有把协议回放标作 CLI 实发或用户历史 |
| 自定义 ACP 删除与通用查询 | 测试进程通过 session/request_permission 驱动仓库 runAcpV1Worker，一例用未知名加 delete 和独立 locations，另一例用 other 加资源名 | 展示动作可识别与无法归类两种情况。另测 Kimi Code 0.42.0 的 Write 和 Bash，本机测试模型下均因缺少驱动可识别的目标或工具参数被拒，无人工卡。样例不是 Kimi 请求 |

采集脚本、脱敏回放与截图位于本机 `~/.codex/visualizations/2026/12/31/01a2ca58-fbf1-76f0-8ddc-be8883ed6443/v3/`。native.mjs、bash-cli.mjs 为本机采集，replay.mjs、fixture.cjs 和 replay.json 为协议回放，data.json 是原型使用的十份脱敏记录。驱动和 PA 源码取自本次设计基线；本地测试用受控通知和 relay 替身截取 PA 输出，未发真实 IM 消息。界面文案、派工身份、历史时间、过期与交互结果模拟，30 项为重复样本。原始线上记录不落仓。

### 现有 UX grounding

| 当前产品入口 | 画面与操作基线 | 沿用或改善的体验及原因 | 本次设计 |
|---|---|---|---|
| /chat/ 私聊主栏，右侧话题打开 | spec 引用的用户原图，三卡占满可读区；原型「原卡片」复现，不代替产品实测 | 复用 global.css 的米黄主按钮、消息气泡、浅紫选中、绿色允许和 480px 审批宽度；保留待决完整目标 | 对齐消息正文左沿，结果只用紧凑行，文件名先于长路径 |
| 同一聊天窄栏 | 原组件小屏宽度随容器，原图仅有桌面 | 保留目标核对和按钮，不压缩状态文字 | 短目标可省略，详情换行；展开清单共用聊天滚动 |

### 原型对齐契约

| 原型区域 / 状态 | 对齐级别 | 产品入口 | 必验 viewport / 状态 | 下游验收投影 |
|---|---|---|---|---|
| A 单项、3/30 项默认一行，带结果和箭头，清单再到详情，无重复大壳 | must-match | 私聊主栏及刷新 | 1368×840 话题打开、390×844，长路径 | M1 A |
| B 逐项允许后更新计数、拒绝说明、未执行单列、失败恢复和分隔 | must-match | 同上 | 1100×720 和 390×844，待决与五终态 | M1 B |
| C 展开读详情、直接定位组内成员时同屏辨认结果和来源、收起恢复阅读 | must-match | 搜索或引用回主栏 | 1368×840、390×844，长组 | M1 C |
| D 来源可辨，按需查看脱敏审批摘要，缺少正文时明确提示 | must-match | 主聊待决与终态 | 1368×840、390×844，普通与嵌套输入 | M1 D |
| E 统一卡片按动作呈现多文件、命令与说明、独立位置及未知资源，保留可验证范围 | must-match | 同上 | 1368×840、390×844，多来源、长命令、未知工具 | M1 E |
| 具体图标、时间格式、窄屏次要文字截断 | may-adapt | MessageFrame | 按产品主题及语言调整，不隐藏结果 | M1 A |
| 外层演示栏、原卡片切换、静态两侧栏及模拟事件 | out-of-scope | 真实客户端沿用已有导航、时间和真实事件 | 不新增演示控件 | N/A |

### 原型走查

第三版在 Chromium 的 1368×840、1100×720、390×844 实操，全部十个样本展开技术详情，逐份解析展示的 JSON 与 data.json 核对，标注切换不收起明细。对比文件申请时多文件逐条可辨，命令正文和说明分开呈现，窄屏长命令可折行。桌面 3/30 项折后均为 40px，窄屏 44px。重试保留拒绝说明，允许后 2 项变 3 项，拒绝单列。定位第 18 项可见来源和结果，滚到底收起后焦点回摘要。

同一 v3 目录见 files1368.png、cmds1368.png、tech390.png、delete390.png、other390.png、locate390.png、denied390.png 和 expanded1368.png。前两版红绿预览及合成参数均不再用于验收。真实产品滚动、逐条决策、消息定位和多语言仍待 M1 验证。

## 五端对齐矩阵

| 平台名称 | 处置方式 | 验证投影 |
|---|---|---|
| Web | shared | 主时间线宽窄屏实际操作 A/B/C/D/E |
| Desktop (macOS) | shared | WebView 同一聊天组件，Web 同宽双栏复核，无原生改动 |
| Desktop (Windows) | shared | 复用同一 UI，Web 另测反斜杠路径，无宿主行为改动 |
| iOS | platform-exempt | 只调 Web 主聊布局，原生独立卡、消息结构与状态不变 |
| Node (macOS / Windows / Linux) | platform-exempt | 不改审批生产、权限与执行 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 设计 | 现有消息能否判同源并保留定位，收起后能否扫读、核对 | change-design-reviewer + frontend-experience-review，Gate 2 | 本目录、原型实操和上列接线，记录 design-review.md |
| 代码与契约 | 分组、原始消息身份、确认时序、已读和其他卡片是否安全 | change-code-review，实施后 | diff、窄测、契约归并及组内定位与阅读回归记录 |
| 体验与旅程 | A/B/C/D/E 在真实聊天是否成立，逐条批准和结果是否一致 | frontend-experience-review + product-journey-review，实施后 | 同一隔离 Web IM 与真实审批链路、截图、录屏及跨刷新记录，汇入 review.md |

**关键旅程录屏**　实施后录一条最终 Web 1368×840，原版与新版本同场景对照，真实私聊待决到连续允许、展开回查，另含一次拒绝单列。窄屏补截图。无模型输入或行为引导变动。

## 契约层增量 (delta-spec)

[IM tool-timeline 增量](specs/im/tool-timeline.md) 修改独立审批条款，原有五终态与历史保证保留，增加 Web/Desktop 同源摘要、单项揭示、跨引擎范围辨认和摘要保真。归并至 docs/specs/im/tool-timeline.md，Requirement 数量不变。

## 风险与回退

误合并会掩盖待处理动作；跨分界、来源不全与非纯卡均不聚合。成员折叠后可能丢定位，按 C 做真实跳转与阅读回归。可回退展示改动并恢复逐卡渲染，原消息始终完整。

## 一次性部署迁移

无。

## Runbook for Reviewer

设计期无常驻服务。实施期只用本 unit 的独立 worktree，真实验收复用存活且版本匹配的现场。

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 IM、Web 和 Node | `./scripts/e2e-down.sh` | `pnpm -r --if-present build && ./scripts/e2e-up.sh --profile daily` | `source .e2e-ports.env && curl -fsS "$IM_URL/health" && curl -fsS "$UI_URL/" >/dev/null`，核对 .e2e-daily.json 和节点在线 |

**Review 驱动方式**　主人登录 UI_URL，打开禅的真实私聊与侧栏话题。让同一 Worker 连续请求三个不同的隔离测试文件操作，每次只点允许本次；下一次输入说明并拒绝。D/E 通过隔离 IM 补充上表已采集或回放的请求结构，核对多文件、长命令、仅有位置、嵌套、空值和位置冲突，逐字段对照 IM 已脱敏数据与用户界面，明确回放来源。未触发人工审批的请求不伪造卡片。核实原始消息 ID、处理结果、刷新保真与文件副作用，回查第二项，打开历史再定位成员。测试文件限独立临时目录。参照 apps/im-server/tests/e2e/worker-permission-cards.test.ts 的帧序列在隔离 IM 补种长组、旧卡、时间分隔、异常终态与不同 Worker，真实前端操作；明确提交失败用测试浏览器一次性阻断发送，恢复后重试。分别检查跟底与翻历史、中文及英文、开关右栏。收集者交接实际入口、版本和证据，最后一位审查者完成后回收。

**验收前置**　实施现场按 [daily 运行指引](../../../development/worktree-runtime.md) 检查登录、禅及可用外部 Worker；可用隔离自定义 ACP 进程按标准权限请求驱动真实 Worker→Node→IM→浏览器和回执，工作目录外的目标仅指向同一隔离临时根内测试文件。无生产数据、真实对外消息或新增付费订阅依赖。预检首个待决请求和回执，缺真实过程须记录阻塞，原型和补种不能替代。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | approval-fold | 无 | A | src/IM/frontend/src/features/chat 下主聊天列表、气泡、审批、定位和滚动相关组件与测试，styles/global.css、i18n 中英文，IM tool-timeline 归并 | [reviewer] A 单项、3/30 项、刷新和详情密度对应 S1/S2；B 决策、分隔和未放行对应 S3/S4；C 定位、收起、跟底和翻历史对应 S2/S4；D 对齐 S5，来源和摘要可信；E 对齐 S6/S7，多文件、命令与未知工具跨引擎可读，未交付审批时不造卡。核对原型五项与实际画面并独立操作。[worker] 对 A/B/C/D/E 各存真实截图或录屏与对照结论；覆盖同名不同源、主引擎、旧数据、多请求、分隔、确认乱序与去重、详情取值保真、无内容与不匹配位置、只读、原消息菜单、定位、已读、分页锚点及非目标回归；执行前端相关 Vitest、pnpm --dir src/IM/frontend build、./scripts/docs-check 并归并契约。 |
