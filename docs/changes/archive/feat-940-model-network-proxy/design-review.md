# 模型 API 网络代理引导设计审查

## Round 1

### Metadata

- reviewer: Codex /root/design_review（独立设计审查）
- target: feat-940-model-network-proxy @ 9528522e4，基线 origin/preview/desktop-solo-all-phases @ 346275498
- review_mode: full
- mode_reason: 首轮，覆盖 spec、design、增量契约和 M1-proxy 骨架
- started_at: 2026-12-12T16:32:23+09:00
- completed_at: 2026-12-12T16:34:18+09:00
- duration: 115 s

### Verdict

Approved · 0 CRITICAL / 0 WARNING

### Coverage 与证据

- **入口和错误分流**。核对 `src/IM/frontend/src/features/onboarding/onboarding-page.tsx` 的 API 入口与外置主按钮、`features/settings/models/models-page.tsx` 的节点选择和两处按 node_id 挂载的 ModelServicesPanel。其 `handleDiscover` 将结构化错误转成文字，验证路径保留 operation.error。方案在两条路径仅按 network_unreachable 引导，符合 `apps/node/src/model-setup.ts` 的 discover 与验证职责，也避免将鉴权、额度或一般请求失败误归因于代理。
- **用户草稿和恢复**。OnboardingPage 的 bindingTarget、rawStep 以及 ModelsPage 的列表首项回退均可能导致重挂载。设计要求在代理操作引发的短暂离线中保留原节点、步骤与编辑树，覆盖这两个风险。面板现有 revision 比对和 needsReview 还承担未知写入保护，保留冲突、仅解除本次短暂离线的影响是必要约束。以同一节点的新 setup status 确认可重试，用户主动验证后才判断模型连通。无需把模型密钥转入弹窗、URL 或持久化。
- **架构与权限**。核对 `desktop/desktop-api.ts`、`desktop/desktop-local-computer-card.tsx`、`apps/desktop/src/host_server.rs` 的 local_node_caller、change_local_node、handle_local_config 及 `apps/node/src/local-admin.ts` 的 inspect/config。宿主按工作区串行，节点按 owner 校验、检查在途任务和处理回滚。表单只负责选中节点匹配、展示和用户确认，复用既有桥。完整配置写入前重读并保留无关字段，处理 active_tasks_running 竞争；设计已说明两次调用间的并发边界。网页及非托管节点只指路，符合 NodesPage 仅 Desktop 挂载本机卡片的实际条件。现有 `packages/product-contracts/src/desktop-local.ts` 的地址校验只要求 HTTP(S) 与主机名，因此设计单列的凭据限制有实际必要。
- **frontend-experience-review（设计）**。独立查看 `~/.cache/nano-evidence/journeys/feat-940/before-{first,daily}[-small].png` 四张整页。首次上方已有两排切换控件，页脚紫色主按钮清晰。日常小窗首屏刚到密钥说明，密钥标签右侧仍有空白。把次要动作放在该行能在两页保持同一阅读位置，不增加卡片或占用页脚。标题带电脑名、错误就近处理、同窗说明重启与任务影响，符合 Web IM 原则。已有页面与局部示意足以确定增量，独立整页原型收益有限。设计判断通过，改后实际排版、滚动与焦点归还留待实页验收。
- **product-journey-review（设计）**。Runbook 的 Web 指路和受控桌面上下文下的真实共享页面，串接隔离 local-admin、IM、Gateway 与回环测试代理。对照 `/tmp/crewden-940/ui.py` 的桥接方式和宿主 config 后重新 inspect 的返回语义。持续录制首次失败到重试、核对重启和代理请求，再看日常新增及编辑、两种窗口和异常恢复，可以区分保存与实际连通。此次修改限共享 WebView，受控启动上下文仅能证明共享界面与隔离节点链路，不能证明原生宿主鉴权、Windows 真机或安装包表现。此轮未执行实施验收。
- **契约与交付**。`docs/specs/im/agents-nodes.md` 已承载首次与日常 API 管理，ADDED 增量与本机高级设置、原有密钥和冲突要求相容，允许等价入口实现。单一 M1-proxy 涵盖两入口、共享组件和测试，无并行交叉。五端矩阵、录屏与截图范围覆盖改动。无新模型可见能力、安装交付或一次性迁移。

### 历史问题闭环

首轮，无历史问题。

### Issues

无。

### Recommendations

- R1-R1：指路时可直接用「头像 → 节点 → 本机节点 → 高级运行设置」。`app/shell/user-menu.tsx` 使用的 `shell.userMenu.nodes` 和页面标题 `computers.title` 在中文均为「节点」，与设计里的泛称「节点管理」略有差别。

### Author Resolutions

- R1-R1 accepted。核对 user-menu.tsx 与 zh.json，指路采用「头像 → 节点 → 本机节点 → 高级运行设置」。

## Round 2

### Metadata

- reviewer: Codex /root/design_review（独立设计复审）
- target: 598913918，相对 #720 的 166361c42
- review_mode: full
- mode_reason: 用户补充首次引导的明确体验要求，影响视觉、操作和提示适用条件。重核完整目标、两入口、契约及 M1 安排。
- started_at: 2026-12-12T18:50:29+09:00
- completed_at: 2026-12-12T18:51:26+09:00
- duration: 57 s

### Verdict

Issues Found · 0 CRITICAL / 1 WARNING

### Coverage 与证据

- **frontend-experience-review（设计）**。独立查看 `~/.cache/nano-evidence/journeys/feat-940/sync/after-proxy.png` 与 `after-return.png`。旧白色浮窗盖在黑边双栏上，按钮形状、颜色和投影都与底部「验证并继续」不同。用户须先读重启影响、开关与排除项才能找到要填的地址。返回图中右侧尚需测试，左侧却已显示模型就绪。对照 `onboarding-page.tsx` 的 configured、右栏与独立页脚，`model-proxy-dialog.tsx` 的默认 Portal 和 `models.css` 的固定居中样式，修订明确沿用原右栏、标题和页脚，直填地址、折叠排除项，已启用时明示关闭，仅说明本机 Crewden 重连、草稿保留和继续验证。左侧跟随所选路径，解决原画面两处冲突。现有实页和右栏示意可指导实施；另见契约问题 R2-W1。
- **架构与保护**。沿用共享 ModelServicesPanel、同一编辑器和现有宿主接口。首次保留挂载、单独切换右栏，日常仍可使用原弹窗。重核 `model-proxy-dialog.tsx` 的 editableProxy、sameProxy、save、active_tasks_running，修订保留同一电脑、账号及托管状态校验、完整配置提交前重读、敏感值保护与单独确认。只改变呈现，不改变运行时重启、任务中断风险或手动验证的前提。网页与远端仍只指路。测试与发现继续按错误码分流。
- **product-journey-review（设计）**。M1 仍覆盖首次与日常新增编辑、失败与权限、取消、任务保护和重连重试，五端边界和既有宿主接口未变。重新录制真实隔离代理链路并核对两种尺寸的右栏、取消焦点和提交，可以覆盖本次修订。旧截图仅证明问题，不能代替新实页。受控 Windows 上下文不证明原生宿主或真机。未启动资源或复跑实施验收。

### 历史问题闭环

R1-R1 accepted，现有 `model-proxy-dialog.tsx` 的 guide 已采用「头像 → 节点 → 本机节点 → 高级运行设置」，closed。

### Issues

- **R2-W1**　`specs/im/agents-nodes.md:9-11` 的「按节点管理」仍对所有打开场景统一要求沿用本机管理的重启提示，已归并的 `docs/specs/im/agents-nodes.md:935` 同样如此。按此验收会把 `design.md:21,37` 中首次无任务时只告知本机 Crewden 自动重连、保留填写内容的实现判为缺少重启提示，旧版管理文案反而满足该条。请在增量契约区分首次普通状态与日常管理的提示要求，保留两处实际存在运行任务时的风险说明和明确确认，归并时同步已有条款。无需固化右栏样式或按钮措辞。

### Author Resolutions

- R2-W1 accepted。修订增量契约「按节点管理」以区分首次、日常与在途任务的提示。

## Round 3

### Metadata

- reviewer: Codex /root/design_review（独立设计复审）
- target: 73261a446，相对 598913918
- review_mode: closure
- mode_reason: 仅修改 R2-W1 对应的「按节点管理」条款及审查记录，其余设计、架构、场景与验收安排未变。
- retained_from: Round 2
- started_at: 2026-12-12T18:51:52+09:00
- completed_at: 2026-12-12T18:52:04+09:00
- duration: 12 s

### Verdict

Approved · 0 CRITICAL / 0 WARNING

### 历史问题闭环与证据

- **R2-W1 · closed**。Author Resolution 为 accepted。核对两版 diff 及 `specs/im/agents-nodes.md:9-11`，首次提示已明确本机 Crewden 自动重连并保留输入，日常管理说明重启影响。两处如有运行中任务都须提醒中断风险并得到明确确认才能重启。与 `design.md:21,37` 和修订后的验收场景一致，同机托管及网页只指路的边界保留。实施完成后按 M1 同步 `docs/specs/im/agents-nodes.md` 的既有条款，实际画面和旅程仍由实施审查验收。

### Issues

无。

## Round 4

### Metadata

- reviewer: Codex /root/design_review（独立设计复审）
- target: 8db3b1b78，对照 b75d62c1c
- review_mode: full
- mode_reason: 用户增加首次 CLI 接入需求，重新核对两条接入路径、状态契约、共享界面和 M1 退出条件。未变化的 API 与本机保护沿用 Round 2、3。
- started_at: 2026-12-12T19:27:25+09:00
- completed_at: 2026-12-12T19:28:47+09:00
- duration: 82 s

### Verdict

Approved · 0 CRITICAL / 0 WARNING

### Coverage 与证据

- **实际入口及职责**。核对 `onboarding-page.tsx` 的 activeStep2Tab、selectedCliEntry、rawStep、refreshCli 和 CLI 列表及空态。CLI 分支不挂载 API 面板，直接复用现有 ModelProxyDialog 和右栏容器能共用目标校验、在途确认及回滚路径，避免另建代理设置或依赖 API 草稿。日常新增编辑、API 错误分流及主动验证要求均保留，CLI 自动刷新只在本次 CLI 保存后触发。未扩展到登录操作、聊天故障或终端配置。
- **检测语义与恢复**。核对 `apps/node/src/main.ts` 的 ModelSetup 装配、`model-setup.ts` 的 refresh_cli 和 publicError、`worker-models.ts` 的 snapshot、refresh、buildWorkerRuntimeCatalog。刷新可能同时带 error 和目录快照。已登录的工具可能仍缺模型列表，探测失败也可能仅保留缓存。设计限定明确网络错误才直接归因，其余失败仅提示网络条件，安装、登录依各自原因引导，可用工具独立判断，符合现有信号。原电脑的新状态与主动刷新分开，固定电脑和步骤、阻止沿用旧结果继续、保留仍有效选择并允许失败重试，覆盖轮询与自动选首项的风险。
- **frontend-experience-review（设计）**。在 `/tmp/crewden-940-cli` 隔离栈的 /onboarding 亲自查看 CLI 页，核对 `~/.cache/nano-evidence/journeys/feat-940/cli/before.png` 和 `before-small.png`。空态标题行已有添加、刷新两项，840×680 下几乎占满，卡片内也有重复按钮。列表上方只提供一次轻量文字入口、异常提示共用它，能覆盖无可用工具与有可用工具两态。沿用既有右栏，新增入口和状态无需另做全页原型。实施后需对照紧凑宽度下的换行与主按钮、取消焦点。此次仅观察基线，独立浏览器会话已关闭，借用服务交还 owner。
- **product-journey-review（设计）**。确认隔离现场及测试 CLI、代理资源位于 `/tmp/crewden-940-cli`。真实页面、IM、Gateway 和本机管理链路配合受控 CLI 及回环代理，能观察失败到代理设置、重连和刷新结果。应以页面 refresh_cli 请求计数核对自动一次和取消零次，区分节点启动自身探测及普通状态轮询。两种视口、连续录制与重试安排充分。不据此声称真实第三方账号登录、Windows 真机或聊天成功。
- **契约与交付**。对照 `docs/specs/im/agents-nodes.md` 的 CLI 双路径、ACP 失败恢复及 API 契约，增量「首次选用本机 CLI」保留选择、恢复和权限边界。M1 同组覆盖原五场景和新增两场景，五端处置适用。无新协议、工具语义、模型输入、安装载体或一次性迁移。

### 历史问题闭环

R1-R1、R2-W1 维持 closed。增量保留按节点管理条款，首次两种路径共用任务中断风险提示及明确确认。

### Issues

无。

### Recommendations

- R4-R1：归并时可将当前只提「配置模型 API」的代理 Requirement 标题拓宽到「连接模型」，方便从 CLI 路径查到新增场景。
