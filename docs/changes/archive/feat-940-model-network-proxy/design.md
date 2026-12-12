# feat-940: 模型 API 网络代理引导

> 对齐: spec.md v1

## Changelog

2026-12-12 M1 用户实页复审。以 166361c42 为修订起点。首次设置的普通状态改用用户能感知的自动重连说明，取消原通用弹窗外观。保留安全确认和原流程。

2026-12-12 M1 补齐首次引导的本机 CLI 入口与保存后自动检测。用户要求见 spec.md。起点 b75d62c1c，沿用同一预览分支、PR 和单一里程碑。

## 本机 CLI 补充设计

- OnboardingPage 独立的本机 CLI 分支没有挂载 ModelServicesPanel。apps/node 的 model-setup.ts 把 refresh_cli 转发给运行工具目录刷新。worker-models.ts 的未就绪原因包括未安装、未登录和登录检测失败，模型列表也可能 unavailable。没有可靠的逐 CLI 网络诊断，不拼接原始命令输出，不把普通失败解释为代理错误。
- 复用 ModelProxyDialog、原 setupCard 与本机保存路径。CLI 页始终提供一次「配置网络代理」文字操作，位于工具列表上方，沿用 12–13px 文字、紫色强调、现有按钮和右栏。网络不可达的结构化刷新错误给出直接引导。已安装但无法完成检测或获取模型时，同一入口旁提示若网络需要代理可设置。已知安装、登录、离线错误分别指路，其他可用项目不被局部异常阻塞。不新增卡片、弹窗、API 字段或 CLI 协议。
- 打开时固定原电脑、步骤和 CLI 页。重用 Web 与非本机指路；取消恢复焦点，不刷新。保存后刷新本机缓存与电脑状态，确认原电脑在线且新 status 成功后只触发一次 refresh_cli。普通轮询不重复触发。检测期间避免切换或继续使用旧结果，不提前替换仍可用的 CLI、模型和推理选项。刷新失败单独提示，可重试，按实际检测结果决定继续，不把已保存或已登录说成网络已通。首次引导以外的聊天、终端登录与代理实现不变。
- 验收仍由同一独立编组做代码、契约、体验和旅程复验。补充 CLI 正常、无就绪项、安装/登录分流、重连与失败重试测试；隔离栈改为 /tmp/crewden-940-cli，页面以真实 IM、Gateway、local-admin 与受控 Windows 启动上下文驱动，使用独立 CLI 测试程序和本地回环代理验证探测前后差异，不使用商业账号。1344×900 录制 CLI 失败到设置、自动检测，840×680 做前后对照。无模型决策或交付载体变化，既有五端矩阵与限制沿用。

## 现状分析

首次 OnboardingPage 与 ModelsPage 均按节点挂载 ModelServicesPanel。前者把主按钮提到页脚，绑定目标离线可能退回上一步。后者默认选择列表首项。编辑状态内含未提交的密钥。当前 ModelServiceEditor 的获取模型错误只剩文本，验证则保留错误码。电脑高级设置中的 DesktopLocalComputerCard 调用本机 inspect/config，config 为完整运行设置替换，节点 local-admin 校验 owner、运行中任务，失败回滚。代理环境独立于 modelRevision。桌面首次绑定、接管、停止和远端并非等价状态。

## 架构总览

共享 API 表单按需展示同一个代理编辑器，复用 desktop-api 和 product-contracts。无需首次设置路由跳转、页面级草稿缓存或新代理协议。保留原本机高级设置。模型可见信息、内置工具及手册所述能力无变化，无迁移。

## 关键决策与接口数据流

- 常态与 network_unreachable 的验证、发现提示调用同一入口，发现保留结构化错误码。其他失败无额外归因。API 测试与获取中禁止改代理。在表单外使用 Radix 保持 Esc 取消与焦点归还，阻止提交串到 API。
- 仅 Desktop 打开时读取 inspect。当前账号 owner_id、所选 node_id、desktop_managed 与 managed_online 且运行状态匹配才可保存。网页或远端指明目标节点所在电脑的桌面端「节点管理 → 本机节点 → 高级运行设置」或请维护者处理，接管、停止、未绑定、无权限按实际状态指路。读取失败可重试。
- 启用开关、HTTP(S) 地址及 NO_PROXY 沿用配置语义，日常管理明确作用范围及重启。首次豁免管理术语，突出本机 Crewden 自动重连、保留填写内容。禁止新输入含账号密码的代理 URL，已有敏感值不明文展示。无新增凭据持久化、日志、URL 或外发，代理窗口不接收模型草稿。保存前重新 inspect，校验目标和权限，使用最新运行引擎、环境、审核模型，代理被并发改动则要求重新读取。任务在途时同窗等待或明确确认，处理服务端 active_tasks_running 竞争，仅确认时发送 confirm_restart。失败给安全反馈并保留输入。
- 保存中防重入。节点离线期间保留所选节点、引导步骤和编辑树，避免按在线优先级换节点。代理保存后清除过期网络错误，刷新本机和 IM 状态，等待同一节点 setup status 成功再允许主动测试，等待过久可手动重查，不自动提交 API。仅消除本次重启导致的临时离线提示，保留真实版本冲突或先前未确认的写入。配置失败、取消不清空原表单。

## 前端原型与体验依据

346275498 的隔离实页见 ~/.cache/nano-evidence/journeys/feat-940/before-{first,daily}[-small].png。引导已有两排选项，紧凑窗口日常表单首屏到密钥为止。舍弃新增说明卡或页脚入口，沿用现有组件无需另做原型。

    API Key                         配置网络代理
    [粘贴 API Key                              ]
    连接模型  │  网络代理
              │  [代理地址                       ]
              │  ▸ 高级设置
              │  ← 返回                 保存并返回

用户附图和 ~/.cache/nano-evidence/journeys/feat-940/sync/after-proxy.png 说明原 Portal 在 body 下丢失了引导样式。桌面引导将 Dialog 内容投到原 onboarding-card 的右栏，在当前步骤切换视图，保留外框、进度和挂载中的 API 表单，不遮盖整页。继承原页面标题、输入框、页脚、黑色胶囊与紫色投影（Solo 的 #18181b、#52525b、#5b3df5、#ffffff、#f8f7f3）。Web 只指路，日常管理沿用已有弹窗。

桌面首次引导不再要求先启用开关，直接输入 HTTP(S) 代理地址，提示来源，排除项折进「高级设置」。对已有代理，清空后明确标记关闭操作。保存提示只讲本机 Crewden 自动重新连接、草稿保留；返回后明确再次验证。网络不可达时避免要求新人理解节点，模型未验证时左侧不因 CLI 可用而显示模型已就绪。运行中任务继续明确确认。桌面引导需复验 1344×900 与 840×680 的右栏、返回焦点、取消及提交，并重录真实隔离代理链路，日常保留独立保护。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | shared | Chromium 实页指路及表单 |
| Desktop (macOS) | shared | 共享页面及既有宿主契约，隔离节点 |
| Desktop (Windows) | shared | 同一 WebView 页面，用受控 Windows 启动上下文，不宣称真机 |
| iOS | platform-exempt | 独立原生页面，无协议变化 |
| Node (macOS / Windows / Linux) | platform-exempt | 既有本机代理与重启契约未变，隔离 macOS 节点联调 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 共享表单 | 原五个场景和 CLI 补充场景、节点权限、保存边界和契约是否成立，体验是否清楚协调 | change-code-review、frontend-experience-review、product-journey-review 实施后 | 同一独立审查者核对冻结 diff、测试、真实 Web 操作和下述活栈，检查两种宽度的前后完整画面和重试结果 |

关键旅程录屏在 Chromium 1344×900 连续记录首次网络失败到配置、重连、重试。日常新增、编辑和 840×680 另用实页截图对照。

## 契约层增量 (delta-spec)

specs/im/agents-nodes.md 增加共享表单入口、节点限定及恢复保证，其他端与接口不变。

## 风险与回退

完整运行配置写入与提交之间存在既有竞争窗口，提交前复核并复用宿主串行写入。回退此界面提交即可，既有代理仍由本机高级设置管理。

## Runbook for Reviewer

使用本工作树构建 pnpm build 后，以临时空模型配置运行 ./scripts/e2e-up.sh --wt /tmp/crewden-940/run --vite --main-config /tmp/crewden-940/empty.yaml。现场已启动，从其 .e2e-ports.env 读取 UI_URL，核验登录 nano 测试用户和研发电脑在线。用 Chromium 访问 /onboarding 与 /settings/models，确认 Web 指路。桌面共享页面由 Playwright 提供受控启动上下文和宿主 HTTP 转接，调用真实隔离 local-admin inspect/config、真实 IM 与 Gateway、仅回环监听的测试代理和受控模型响应。查代理请求和重启前后状态，验证实际模型验证请求走代理。无真实账户、付费模型或原生壳要求。脚本与日志在 /tmp/crewden-940，画面同上。仅 owner 在审查收口后关闭测试代理和浏览器，运行 ./scripts/e2e-down.sh --wt /tmp/crewden-940/run，核对重启后实际 PID 和端口。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-proxy | 表单代理引导 | 无 | 单组 | frontend 的 models、onboarding、样式与相关测试 | [reviewer] 原五场景和 CLI 两场景和两种窗口交互、目标与重试证据成立。[worker] 窄测、前端构建、隔离实页和实际代理请求、截图录屏、契约同步。 |
