# feat-942 独立审查与试用交接

- validated_at: ec5384d53
- effective_base: ceab9d12c
- effective_through: a3cde452d
- 原分支 preview/desktop-solo-all-phases 在收尾 fetch 时无增量。实现冻结 127bba1c0，后续仅补测试调用及明确契约。用户要求完成后再对齐，保留 active unit 与专属工作区，不创建 PR。

| 能力 | 判断 | 证据 |
|---|---|---|
| change-code-review | pass | 独立复核至 a3cde452d。修正外部引擎 ID 被当成默认模型及会话测试漏接回调。受控 Codex 模型目录 gpt-5.5 在概览和配置一致，另覆盖默认未知、明确指定。 |
| corrected-delta | aligned | agents-nodes 和 personal-agent 保留原会话权限、搜索与失败规则，补齐 PA 目录入口、原聊天直达及离开确认范围。 |
| agent-context-review | pass | M2 复审至 3845398dc 核对签名输入隔离、拒答与重试，M4–M5 复核创建与代管技能。自动生成仍受模型输出限制，见下文。
| frontend-experience-review | pass | 浏览器 1280 和 390，对比同一测试助手的前后画面。窄屏折叠管理入口，访客有管理者联系入口且无管理表单。 |
| product-journey-review | pass | 真实隔离 IM、Gateway、Vite，目录→概览→配置→工作切换与取消，确认退出重进仍见原名。窄屏两条返回旧版丢草稿，补确认与工作页未保存入口后复验。另实测普通助手修改名字与介绍，PATCH 200，刷新后仍有效。 |

## 验证与边界

- 工作区 pnpm build，前端 tsc -b 与 vite build，Agent、个人助手、路由 42 文件 394 项通过。/tmp/942-closure-final-{build,test}.log。构建有既有大包提示。
- /tmp/942-{desktop,mobile-final,save}.log 及本对话交付的桌面、窄屏录屏。自测录制后因返回确认修正重录两端。独立复验目录 feat942-independent-ux/127bba1c0。受邀成员只查公开信息。未发送消息，关联会话跳转使用组件测试。离线与 PA 用回归测试。未运行原生客户端或真实模型生成。
- 改动仅影响网页及桌面共享前端。使用原有 API 和设置含义，不修改模型输入及内置技能。工作记录与事件源专用深链仍按原流程。已停止测试服务，保留截图和录屏。

## 流程收口

开放问题：无

用户已验收并授权归并契约、提交 PR 及合入预览分支。

## M2 · 个性签名

执行基线 ceab9d12c，M1 沿用上文。M2 首审 8ab803646..553ecd72e，补丁 553ecd72e..6ff68fb51。沿用同一 worktree。试用阶段保持 active，未提交 PR。

### 首轮独立结论

- change-code-review（m2code） Changes Requested。旧介绍按已有手写内容处理，维持私有，主人可选择转签名。IM 事务、配置版本和 PA 分支正确。发现慢响应关联失效、未支持引擎仍有生成操作、单行校验不一致。
- agent-context-review（m2context） Changes Requested。真实内置主模型在已有普通会话后仅收到签名规则与名字、ROLE，无工具、聊天或记忆，已有轨迹哈希不变。Claude Code 2.1.332 通过兼容协议调用 GPT‑6.2 Sol，CLI 自带身份与计费元数据。未实测 Anthropic 托管模型。正常拒答触发空文本重试，受控输出可带出短代号。
- frontend-experience-review 和 product-journey-review（m2ux） Approved，限首轮 Web 与共享 UI。1280、390、320 实测手填、长度限制、清空、私聊及头像、访客资料和管理深链权限、个人助手、单线程。高负载下现有节点能力检查约 7.2 秒超时，三次 503 时草稿都保留，英文错误提示仍在；负载下降后重试成功，恢复自动生成并由访客确认。图片 /tmp/942-ux-m2，录屏 m2-ux-553ecd72e/01-signature.mp4。

### 修正及验证

- RPC 在 10.25 秒后丢失关联。3b8fabc85 给中转和 IM 同一个 60 秒截止时间，增加 30 秒模拟响应回归。外部仅对具备隔离调用的引擎显示自动入口。Claude 裸模式仍需环境 API key。cef95b349 统一单行签名校验。
- 旧提示要求无公开信息时输出空文本，模型层实测连续 6 次请求。3b8fabc85 使用 SKIP，拒绝结果保留原签名，同一输入不自动重试。6ff68fb51 对明确标注的短中文代号、姓名增加过滤，受控测试先复现后通过。规则不能保证识别所有未标注专名。
- 主人实测 daily-product 的 ROLE 从产品变成园艺后得到阳台种植签名，profile_version 仍为 2。手填后恢复原 ROLE，受邀成员所见仍为手写值，配置请求 404。清空后签名消失，切回 AI 后 9.5 秒的脚本等待先超时，随后心跳生成产品用途签名。PA 联系人无签名。仅隔离环境，未向聊天发送消息。
- 553ecd72e 的 IM 和公共契约 171 文件 848 项通过。Web 首轮 10 文件 262 项及字段拆分后 4 文件 94 项通过。补丁的 Web 两文件 54 项及 tsc -b、Node/CLI/IM 与中转聚焦测试、客户端生成检查通过。/tmp/942-im-final、/tmp/942-testb、/tmp/942-patchtest、/tmp/942-fixcheck、/tmp/942-final-build、/tmp/942-unicode、/tmp/942-safe2。仅 macOS + Chromium 现场，未实测 Windows、Linux、桌面壳、原生 iOS 或群内真实消息头像。

### 补验

- m2code 首次复审用本机 WebSocket 让回复等待 10.25 秒，修复前关联丢失，修复后快慢回复均保持原 ID。m2context 实测跳过时上游只请求一次，三个相同摘要仅一次调用。两人复测发现常用 Markdown 标签还能绕过短名称检查，m2code 另指出在切换到不支持的引擎后，旧自动选择可能干扰延迟确认。3845398dc 清理 Markdown 标记并在草稿层取消无效选择。m2code 与 m2context 最终 Approved。复测普通标签、Markdown 标题、加粗、代码和“为：”形式，安全对照仍可用。旧会话稳态哈希前后一致，原件 /tmp/feat942-context.yxjSwCje/logs/raw/openai_codex/ 的 02-42-55_537、02-43-51_361、02-43-58_711。连续复用 10 字的普通职责也可能被拒，保留手填和重试。
- m2ux 复核 553ecd72e..6ff68fb51 Approved。实测内置及 Claude 显示生成入口，Codex、Antigravity、单线程仅手填，390 宽度手填草稿保留。复验用隔离副本构建后的产品契约；旧试用工作区的未重建 lib 缺新字段，直接在那里跑有两项失败，保留原服务未替换产物。
- 3845398dc 对应隔离构建业务源码逐文件比对，最终 Node 4 项、Web 54 项及各自类型检查通过，见 /tmp/942-closure2。客户端构建有大包提示。
- m2ux 3845398dc 定向补验 Approved。Chromium 加载 index-DXph_pl0.js，创建页切换 Codex，配置页切换 Antigravity，再回到内置引擎，手写草稿保留，自动生成意图取消。/tmp/942-ux-m2/closure/。

M2 无未关闭审查项。保留独立试用服务等待用户对齐，未归并现行契约。

### M2 问号说明

8b8ac1130..050d7b45e。m2ux 合并代码和体验复审 Approved。创建和配置的签名说明默认收起，悬停、点击固定、键盘和 390 触摸均已实测。P3 斜移易消失，050d7b45e 加入移出缓冲，独立复验斜向移动后停留 520 ms 可用，移出关闭。55 项测试和构建通过。/tmp/942-help-check2、/tmp/942-ux-m2/help/closure/。

### M2 当前计划

050d7b45e..07421cf47。m2ux 独立代码与体验复核 Approved。1280、390 宽度见 /tmp/942-ux-m2/plans/。真实概览空态与配置开关，模拟响应覆盖运行、暂停、结束、历史快照与取消保护。没有删除真实计划。91 项组件测试和构建通过。

### M2 智能体分组

07421cf47..fbad221b3。m2ux 合并代码与体验复核 Approved。实际试用页有一个本人 PA 和三个普通智能体，列表、详情和创建侧栏分组一致。模拟其他成员的 PA 和普通智能体，检查 1280 与 390 宽度下的归属、查找与恢复。未写业务数据。88 项组件测试、类型检查、构建、文档与平台检查通过。/tmp/942-ux-m2/groups/、/tmp/942-group-tests。试用栈仍运行，未发 PR。

## M3 按用户任务重组详情

基线 ceab9d12c，主变更 341aa8e92..bb67d33c2，补丁 eede5fb3c。M1/M2 未改变的权限、模型与恢复边界沿用。产品核实表见 design.md 的 M3；入口和事实边界见对应 delta。
- 实地证据：试用 55715 的普通 Global 助手，16 个只读接口逐项核实，配置目录当时有 86 个技能，其中受电脑操作开关联动的专项技能在未开启时隐藏；工作状态与分派计数单独核对。没有推断完整业务任务数量、交付或学习历史。
- 隔离站 62511，Chromium 1280/390 穿行四个分区与独立设置。真实 daily-engineering 修改角色、交互卡片和定期检查，往返概览再从自动化提交，PUT 和 PATCH 均 200，重载核实。角色和配置是两次提交，保留既有部分成功语义。受邀账号打开 automation 仅得资料及获准的工作入口，不发主人查询。签名、搜索、旧事件授权回跳参数和工作定位由浏览器复核；OAuth 错误和未找到消息用构造参数，不代表外部认证或真实交付。
- /tmp/942-m3-{save-log,deep,record,small,checks,guard,guardgreen}。独立 UI 证据在本轮临时目录及交付的画面。首轮 46 个文件 432 项通过。版本冲突测试先复现再修正。仅 Chromium 实景，未对原生端或外部供应商做实机联调。

### 审查收口

- change-code-review（m2code）首轮 Changes Requested，R-M3-C1：角色在其他位置变化时，自动化保存可覆盖未核对的正文，受控请求独立复现。eede5fb3c 以 checkSettings 同时禁止跨页按钮和表单提交，回到设置允许核对后主动保存；红绿验收及独立复审 Approved。
- frontend-experience-review、product-journey-review（m2ux）Approved 至 eede5fb3c。1280/390/320 验证主人和访客入口、旧链接、工作定位、私聊返回、草稿保护、组合保存证据及角色版本冲突。单线程和等待授权、同步中使用受控响应，非真实单线程实机。移动端返回核对角色需向下滚动。独立原件 /tmp/942-ux-m3/。
- 最终 46 文件 433 项通过，类型与前端构建通过，有既有体积提示，见 /tmp/942-m3-finaltests、/tmp/942-m3-finalbuild。55715 仅替换可访问的试用前端静态产物并复验，保存操作用独立站，已停止 62511。最终录屏 feat942/m3/tryout.mp4。无未关闭阻塞，维持 active，未推送、未合入。

## M4 审批策略与 M5 单线程新建

基线 ceab9d12c，本轮范围 c39bb59a2..8c45f037f。设计审查见 design-review.md 的 R8–R11。保留历史审批值、已有单线程、已受理操作恢复和外部运行时边界。无数据迁移。

- change-code-review（m2code）M4 首轮 Changes Requested。4d1b01d9f 去除 Web 延迟回执比较和 iOS 编辑草稿里的只读审批字段，169b5fcb9 去除桌面克隆创建与定期检查补写中的来源审批策略。复审 Approved。
- M5 首轮 Changes Requested。旧能力回归仍通过公开入口新建单线程，8c45f037f 在该测试文件内开启保留的模式，独立新建测试保持产品默认关闭。复审 Approved。IM 与 Node 11 文件 67 项通过，含写入前拒绝、已有助手编辑、历史请求重放、PA 与桌面导入。日志 /tmp/942-im-extra。
- 53662 隔离 daily 整栈实测，POST 单线程返回 422 single_thread_creation_disabled，POST 与 PATCH 指定 CC 返回 422 approval_mode_locked，重读 daily-product 仍为 codex。原 55715 仅更新前端，未重启。Chromium 在两站实测新建和普通设置，在 55715 另核对既有个人助手，均无审批控件或审批查询，新建无模式选择。首次 55715 等待角色框超时，重新加载完成后通过。前端与 IM、Node、product-contracts 构建、生成客户端一致性、文档和平台检查通过。
- agent-context-review 与 product-journey-review（m2context）Approved。53662 合成会话 c_qoorrc 真实 GPT‑6.2 Sol 加载创建与代管 Skill，options 无 approval_mode、只开放 global。创建 DSH 全局助手未提交审批字段，持久值 codex。改名并切到 CC 时实际仅提交改名，节点和 IM 均保持 codex。再明确仅请求单线程时模型说明暂不可用且未代建，创建表仍仅一条。原始轨迹 /tmp/feat942-m4-pa.3fCLonUr/pa-f97fc899-session.v4.jsonl.zstd 第 19–63、95–111、129–151 行，服务端拒绝证据来自独立 API。
- Web 设置与桌面导入 40 文件 385 项通过（/tmp/942-m5-finaltests）。iOS 五份修改按 b93d0a493 核对，iPhone 17 Pro 模拟器 iOS 26.4 编译通过，AgentContractsTests 与 ManagementParityTests 共 22 项通过，含 approvalIsNeverPartOfEditablePayload（/tmp/942-m4-ios-final.log）。未做原生 UI 点击、真机或实际桌面跨空间导入。
- frontend-experience-review 与 product-journey-review（m2ux）Approved。Chromium 1280/390 创建、普通助手与 PA 配置均通过，PA 首次确认失败，刷新恢复。独立画面 /tmp/942-ux-m45.Y0T03I/。保留 53662 供整栈试用。单元继续 active，未推送或合入。

## M6 从新建到详情

基线 ceab9d12c，范围 1213a3d7b..e4dad4d57。设计 R12–R13。Web 和桌面共用创建页，未调整原生端。原表单在 1280 宽度的正文滚动高度 2604，角色在工作区后；同站新版默认 1637。复用概览封面、设置卡片，角色与协作范围先于工作环境，默认收起能力区。生成 ID 是本地建议，可修改，冲突仍由服务端判定。

- 新建回归先红后绿，覆盖头像、生成和编辑 ID、展开能力、待确认禁止修改。早期浏览器发现预览用了个人头像轮廓，在 36dc6ff92 改为普通助手画像并断言 data-avatar。真实 53662 创建 agent-12526641 → 私聊 c_o04gc4 → 菜单打开设置 → 概览，预览和最终均为 agent-9。首轮录制误以为菜单直接打开概览，按实际入口重录。原始 /tmp/942-m6f1280b，20 秒录屏 feat942/m6/create.mp4 已抽帧核对。录屏后仅变更待确认失败分支，不影响录制路径。
- 503 待确认后断网的原失败 /tmp/942-redretry，修复 /tmp/942-greenretry。e4dad4d57 Chromium 390 受控请求 503 → 浏览器中断 → 手动重新确认 → 409，三次 URL 和正文相同，断网期间锁定，明确冲突后可编辑。/tmp/942-m6retry.log。真实网络未断开。
- /tmp/942-m6-final-tests 39 文件 383 项通过，/tmp/942-m6-final-build 类型检查和构建通过，保留已有体积告警。55715 只更新静态前端，1280/390/320 在真实创建页核对头像、ID、角色、能力折叠和宽度；未写入该站助手。53662 保留隔离试用站和合成样本供用户复核。未操作原生桌面壳。
- change-code-review（m2code）36dc6ff92 首轮 Changes Requested，断网后错误解锁由 e4dad4d57 修复，独立复现并验证目标与三次请求正文不变，Approved。frontend-experience-review、product-journey-review（m2ux）Approved。390 实际创建私有助手 agent-2ee10e28 后进入私聊和详情，核对名字、角色、签名、头像、协作范围及技能选择。1280 与 320 另核草稿，独立复核待确认故障。原件 /tmp/942-ux-m6.UiordF/。
- 非阻塞文案问题已在 ea50a958e 关闭。提示复用打开聊天按钮译文。再跑新建与详情 50 项及构建通过。390 创建 agent-fa9a627a，浏览器仅中断首次私聊请求，详情提示与按钮名称一致，点按成功恢复到 c_5en8mw，见 /tmp/942-fallback.log。两站静态入口 index-CFpILe3_.js 一致。保留 active 供试用，未集成最新上游，未推送或合入。

## M7 显示名与 ID

基线 ceab9d12c，范围 8d8662b07..4c4016052。设计 R14。覆盖 Web 和桌面共用页面，不改原生 iOS 或 IM。由当前名字生成，手动编辑含清空后永久接管本次草稿，创建后不改。轻量字典有多音字歧义，不支持或分块失败可手填。
- change-code-review（m2code）Approved 至 4c4016052。首轮两项发现已关闭。窄屏没有桌面侧栏时合并当前用户已有通讯录和助手列表缓存，无额外查重请求。自动生成主体取前 64 字符，为路径和数字后缀留空间。手填不改原协议。/tmp/942-m7cache-{red,green} 与 /tmp/942-m7last。
- /tmp/942-m7vite 构建成功，原主 JS gzip 684.87 kB，现 685.55 kB，另有 3.88 kB 的按需拼音分块 index-Cft9OWSZ.js。TypeScript、文档与平台检查通过。原有打包体积提醒保留。55715 与 53662 均已加载 index-P7mXZHcB.js。55715 仅验草稿，输入英文未加载拼音，首次输入中文才请求分块。受控延迟加载期间旧 ID 清空，提交未发 POST，手改后晚到结果不覆盖，见 /tmp/942-m7slow.log。
- 53662 初次等节点就绪 60 秒超时，重跑先填身份、提交前等节点。390 宽真实创建西瓜笔记，预览目录包含 xiguabiji，POST 使用 xiguabiji 并进入私聊 c_m217bz。1280 宽改名、聚焦、手改和清空均通过。/tmp/942-m7createb、/tmp/942-m7editb、/tmp/942-m7live1280。录屏 feat942/m7/id.mp4 已抽帧核对。
- frontend-experience-review / product-journey-review（m2ux）Approved。1280/390 已知重名建议 daily-quality-2、手动接管、焦点提示、模拟分块延迟和 409 均通过，无自动重发。证据 /tmp/942-ux-m7.EnvGY4/。未单独运行桌面宿主。
- 早期扩围 397/399，聊天根路由和编辑页找不到预期控件。中间复跑两文件通过，长名新增断言与当时已加载的旧实现不匹配。最终冻结版串行运行路由、编辑和三个创建测试文件，90/90 通过（/tmp/942-m7stable）。未重跑全部 40 文件。保留 active 和隔离试用站，未推送或合入。

- M7 文案 0c5a9d82b 独立复核 Approved，两条路由共用。构建通过，55715 实测「名字 *」「例如，小麦、旅行搭子」「请填写名字」，输入小麦仍得 xiaomai。见 /tmp/942-name-{before,after,build}。

## M8 配置说明减负

基线 ceab9d12c，范围 43e879d83..88361ff17。设计 R15 沿用工作区、引擎与权限矩阵。Global 实际 cwd 来自 packages/personal-assistant/src/global-agent.ts，工作区创建后不可更换见 apps/node/src/configuration.ts。说明区分普通全局、PA 和既有单线程的 Work 可见范围，移除无关提醒频率。不改权限与保存行为。
- change-code-review（m2code）Approved。首批 37/38，工作区准备失败的英文断言仍匹配旧版，88361ff17 更新后 5 文件 38/38，含模型建议、原生外部引擎提示、后台引擎、自定义 ACP 与工作区测试。新建全局助手用例初次超时，单独重跑通过。tsc -b、前端构建与 diff check 通过。见 /tmp/942-m8final、/tmp/942-m8recheck、/tmp/942-m8ts、/tmp/942-m8build。
- frontend-experience-review 与 product-journey-review（m2ux）Approved。53662 真实 Chromium 1280 与 390，首次能力读取 504，重试成功。实看工作区说明、路径修改/恢复、后台任务展开与收起、三档协作权限及推荐值随选择变化。主验收同站截图 feat942/m8/policy-1280-workspace.png，日志 /tmp/942-m8policy。没有实际创建、修改引擎配置或运行原生客户端。两个试用站均保留供用户查看。
- 55715 同一构建 index-DjX5dYlo.js，节点读取先返回 504，重试后 200，核对工作区、引擎展开收起及路径草稿。见 /tmp/942-m8last。节点读取超时原因未改动，未合入。

### M8 角色与两类引擎的说明
- f0d42e90e..71622071f。change-code-review（m2code）Approved。普通助手外部引擎权限说明区分外部工具与聊天中由 Crewden 执行的高风险操作，中英文措辞复核关闭。PA 原风险说明与单线程不显示后台的限制保持不变。/tmp/942-m9red、/tmp/942-m9final 4 文件 70 项通过，类型检查通过。最后仅调英文语序，重建通过，见 /tmp/942-m9build3。
- frontend-experience-review 与 product-journey-review（m2ux）对首版说明 Approved，53662 实测窄屏角色、对话和分派示例及展开收起。55715 实测 1280/390。之后为避免手机末行孤字缩短分派示例，调整浏览器断言后按最终版 390 复验，展开与收起各一处说明，无横向溢出。证据 /tmp/942-m9checked 和 feat942/m9/checked-390-*.png。不提交创建，不涉及引擎切换或权限行为。

### M8 选择后台引擎与角色留空
- change-code-review（m2code）复核 8288f78ea..5f29a5590 Approved。global-mode.ts 的派工指引支持复杂任务示例，未测量用户实际 Token 占比，也未承诺套餐抵扣。5526cb43a 仅缩短中文主引擎提示以适配窄屏。最终 4 文件 70 项通过、构建通过（/tmp/942-m10final、/tmp/942-m10build-final）。55715 Chromium 1280/390 新建页检查角色约定、两处引擎提示及展开和收起，截图 feat942/m10/final-*。未提交创建或变更引擎与计费。

## M9 本页编辑和离开确认
- 基线 ceab9d12c，范围 d326b8cbd..e63a03357，覆盖 M1/M3 的跨页保留与一起提交。设计 R16–R19。原 55715 PA 390 宽度复现能力→自动化与直接底栏聊天均不确认，组件基线三项失败。/tmp/942-navbefore、/tmp/942-navred。
- React Router 数据路由覆盖站内地址与 view 变化，私聊创建先确认，浏览器关闭刷新保留原生提示能力。页内定位和还原后的编辑不拦截。保留已保存配置和版本基线、同页能力依赖与角色部分成功语义。针对模型、工具同时失效保留就地处理能力依赖的路径；放弃或切页使迟到的使用检查失效。即时操作及专用连接/插件弹窗维持现有边界。
- change-code-review（m2code）首轮 Changes Requested，确认失败时已知 pending 提示与清空活跃时段后空对象误报，两项先复现，e63a03357 复审 Approved。/tmp/942-navred2、/tmp/942-navgreen2。最终 39 文件 395 项通过，含浏览器历史、beforeunload 事件、移动导航、同页保存与组合目录修复。/tmp/942-navverified、/tmp/942-navbuild。文档、平台检查与 diff check 通过。
- 53662 Chromium 1280/390 验证取消、放弃、二级统计、页头聊天、底部与桌面导航、切助手及还原不提示。首次实操发现隐式默认值和工具顺序导致误判，已修复并复跑。/tmp/942-navf1280、/tmp/942-navf390。55715 PA 最终静态版本 index-D8_2v6He.js 在 390 录制能力编辑→切自动化取消→底栏聊天放弃→返回核实原值，feat942/m9-nav/navigation.mp4 已抽帧自查。55715 未保存编辑，53662 保留试用。未在原生 iOS 或桌面壳实测，未改服务端、未推送或合入。
- frontend-experience-review 与 product-journey-review（m2ux）Approved。53662 daily-quality 实际推理强度高→中→高，两次 200，回读仅版本和时间改变，未带入之前放弃的配置。宽窄屏、浏览器返回、Esc、二级切换实测通过，另以受控响应核待确认、保存中与活跃时段。/tmp/942-ux-m9.qIbQ0w/audit.json。最终 tsc -b 通过。

## M10 能力卡片
- 范围 72eceaedc..73e7b1c83，设计 R20。change-code-review（m2code）Approved 至 af0ce2361，首轮发现整卡点击样式可能命中旧节点的定期检查标题。将样式限定在能力卡片标签，独立 Chromium 旧结构对照已确认恢复。后续仅修正记忆说明的旧文本测试。运行能力、开关名称、依赖和权限未改变。
- frontend-experience-review、product-journey-review（m2ux）Approved。53662 桌面与模拟触屏核验个人、普通全局、新建及英文。开关、卡片空白和文案切换一次，问号悬停、点击、触屏、键盘查看与关闭不改值，恢复后无草稿。独立证据 /tmp/942-ux-m10.wmbYeR/。55715 的 1280 宽截图六项同为 72px，原 94/133px。390 宽检查浮层不出屏。录屏 feat942/m10/planning.mp4 已抽帧核对。未保存配置，未跑原生客户端。
- /tmp/942-fred、/tmp/942-fgreen 定向回归先红后绿。类型检查、最终构建及 diff check 通过。扩围首次 395/398，旧英文记忆说明断言已改用开关的可访问描述，另两项等待页面和恢复连接未通过，随后两份文件单跑 33/33 和 4/4 通过，未再全组重跑。见 /tmp/942-ffinal、/tmp/942-fdetail、/tmp/942-fnode。保留试用环境及 active 单元，未推送或合入。

### M10 六项能力文案复核（6d2ac4ce3..9324beb29）

- 核对 product-contracts 的 featureDependencies、dsh-integration 的 agent-config、features/intelligent-ui、features/task-graphs、capabilities、knowledge/dreaming、personal-assistant 的 task-execution 与 proactive-coordinator，以及 gateway 下个人和全局助手筹划规则。卡片为回复偏好，插件管理影响助手工具可用性，电脑操作联动工具和技能，任务图承担持续跟踪与事件唤醒，主动筹划按角色准备建议，自动整理独立于已保存记忆的使用。关闭能力通常撤回直接依赖，共用或可独立启用的工具遵循原有规则。
- 仅共用 Web 中英文摘要。首轮英文记忆描述把继续使用收窄为读取，已有无障碍断言发现偏差，恢复 use 后复测。Vitest 4.1.11 的 proactive-planning-toggle、computer-use-feature、agent-detail-page 共 40 项通过，agent-create 三个文件 35 项通过。Vite 构建通过。55715 浏览器实测中文个人 1280、普通全局 390、英文个人 1280，中文检查问号、关闭及无保存退出；原图在 feat942/m10-copy。未改运行逻辑，未重跑模型任务或夜间调度，无新增操作旅程。
- 独立增量代码与体验审查 Approved，另核实英文 390px，未发现阻塞项。

### M11 可选 Chrome 连接（54cacad87..bb985750c）

- 独立体验审查 Approved，核对修改前后 1280px 与 390px 中英文截图，受控节点响应实测安装、管理与确认。独立代码与 delta 审查初次 Changes Requested，桌面本机及多台在线时深链误选本机，本机检查较晚时可触发两个入口。两个新增回归在旧实现分别复现。bb985750c 等归属和列表就绪后统一选择，按在线 ID 去重，保留明确目标，复审 Approved / aligned。
- Vitest 4.1.11 运行 web-browser-pairing、desktop-client、agent-create、agent-detail-page、computer-use-feature、nodes-page 共 10 文件 103 项通过。tsc -b、Vite build 和 git diff --check 通过。试用服务 55715 实测新建、个人助手详情、电脑深链、关闭返回。feat942/m11/chrome.mp4 为实际打开和取消，controlled 前缀为受控节点响应；未对真实 Chrome 安装扩展、写入密钥或断开。桌面本机传输用测试替身，未启动原生桌面客户端。保留原试用现场供用户查看。

### M12 连接、编辑与自动化（ce2a927b5..274af24de）
- 55715 原试用入口复现设置及实时票据成功，随后用户流 1013，约 30 秒冷却。当前 IM gateway 对同一用户有 5 条并发用户流上限，53662 隔离环境同账号前五页均通过，第六页关闭码 1013，仅一条提示，释放一个测试页后 30 秒自动恢复且操作可用。未提高上限或绕过重试。另查本次试用网关 140 次能力检查记录含 57 次 worker_limit 超时（初始化 20、目录 37），独立于实时连接，未改运行预算。具体慢因未定。
- 初测复现常驻保存栏、重复按钮和限流倒计时。更新干净状态预期后，Vitest 4.1.11 运行 App、connection-notice、agent-event-sources-panel、agent-edit、agent-features-panel、proactive-planning-toggle、agent-create、agent-detail-page、agent-detail-loading-shell、agent-channels-panel 共 148 项通过，tsc -b、Vite build、git diff --check 通过。Web 390、1280 验证编辑还原、离开拦截、自动化与添加来源，创建页检查 ID 提示并输入小麦得到 xiaomai。原图与操作录屏见本地 feat942/m12，未实际发消息、保存配置或接入第三方。原试用服务由用户继续体验，临时浏览器已回收。
- 独立代码与契约审查 Approved / aligned，独立体验审查 Approved。概览仅核实工作摘要数据字段与刷新频率，未增加入口或调整内容。

### M13 日常页面逐页体验（6d18f9773..dc20e0ad5）

- 对照同一试用账号的旧版与新版，390×844、1280×844 共 24 个场景 46 组并排图。移动端「我」与桌面个人菜单各自按实际入口取景。试用服务 53662 采集，55715 已提供相同新版资源。等待授权与分派标题使用受控 work/activity 数据，角色读取中断模拟读取后断连，均在对照册标注。其余基于真实试用内容，不改真实助手和账号，不发消息。模型服务呈现已配置数量，没有推测实际用量。
- 产物在本地 feat942/M13，Crewden-Compare.html 内嵌全部截图，验证切换、放大、窄屏和 92 个图片位置载入。Crewden-Compare.pdf 验证 46 页及横竖尺寸，Crewden-Walkthrough.mp4 自看工作入口、技能查找、插件和外部连接。Web 窄屏不等于原生 iOS。保留原试用服务和工作树供用户验收，已关闭本轮自动化浏览器。
- 先复现概览跳转区、分派标题缺失和创建路径显示，再验证工作切换、技能依赖、路径提交及原有编辑和恢复保护。刷新本地 product-contracts 产物后前端 tsc -b、Vite 7.3.6 构建、git diff --check 通过。Vitest 4.1.11 复跑 agents、account、models、nodes、people、me、user-menu、task-focus-desk、conversation-sidebar 和 chat-workspace.integration，54 文件 584 项通过。任务与聊天其余专项另测，未跑全仓。
- 独立体验复核 Approved。独立代码和契约审查发现创建测试需先展开技能、路径预填触发动作与 delta 不符，dc20e0ad5 修订，原失败文件 4 项及上述测试集全绿，复审 Approved / aligned。尚未归档、推送或合入。

### M14 主人概览（2e5931e19..0de7261fd）

- 首测复现签名仍在大封面与个人助手重复头像。Vitest 4.1.11 共 6 文件 126 项通过，tsc -b、Vite build、diff --check 通过。独立代码与体验复核 Approved / aligned。
- 实测 1280 和 390 宽度的已保存签名、空闲、个人助手与模拟授权及分派，320 宽度受控长签名 Enter 展开、空格收起，切到工作签名消失，新建页插画保留。仅调整展示，不改变操作流程。保留试用服务与工作树供用户查看。
- 同名替换 feat942/M13/Crewden-Compare.pdf 和交互 HTML，M14 留存旧版和新截图。原 46 页逐页以相同参数渲染比较，仅第 1–6 页变化，第 7–46 页一致。交互册 24 组、92 个图片位置均通过加载及切换检查。

### M15–18 工作视图、技能与工具、默认路径及头像（5af7e8d85..d681331cc）

- 四项先以旧版复现，针对性回归通过。Agent 39 文件 400 项、账号 8 项通过，Vite build、tsc -b、git diff --check 通过。M15–17 与 M18 分别完成独立代码、前端体验复核，均 Approved。头像单入口在宽窄屏均适用。
- 320px 核对三视图切换，390px 与 1280px 实测工作、技能和工具筛选、默认路径跟随 ID、手改 ID 后改名、自定义预填与恢复。账号页分别点击头像与 Enter 选图、进入裁剪、Esc 取消，焦点回到头像。没有上传或保存真实资料，上传、移除及昵称草稿由组件测试覆盖。
- 原链接更新对照册与交互 HTML。M15 目录保存上次原件及本轮截图。46 页同参数渲染比较仅 7–12、19–20、37–38 改变，24 组 92 个图片位置均可加载。

### M19 发消息与聊天菜单（c874a76c0..d067ac23e）

- 来源和执行权限均要求本人 single_thread。Web 和桌面关闭加号和会话右键入口，继续测试旧流程。两项新预期先失败，随后相关 5 文件 200 项通过，Vite 构建通过。类型检查发现测试覆盖常量时字面量过窄，显式声明 boolean 后 tsc -b 通过。代码与体验独立复核均 Approved。
- 320、390、1280 宽度核对气泡与发消息，无代发。实测加号菜单及右键事件未被拦截。外部连接由设置进入，复核时使用其直接地址。更新原 Compare PDF 与 HTML，M19 保留旧版。46 页逐页对比仅 1–16、21–26、33–34 有变化，92 个图片位置正常加载。

## 预览分支交付
- effective_base: 1c90031dc
- effective_through: 9dc6ec356
- 两个 unit 共用同一分支，合并预览增量后完成权限与交互复核。自动签名按获准的协作范围展示，主人可手填或清空。规则过滤并不保证消除所有专名，受控候选中有短姓名通过，产品确认维持自动发布及现有团队工作权限。
- 对齐创建页头像预览、Solo 审批字段与电脑名称、同事主页入口。前端 5 文件 67 项通过，隔离 Chromium 与 IM 验证注册、审批、同事与助手可见性、停用撤权。归并同事、签名、工作和设置契约，保留预览分支的新管理与代理约定。
- 独立复核 e78f315e0..9dc6ec356 通过，最终 corrected-delta aligned。
