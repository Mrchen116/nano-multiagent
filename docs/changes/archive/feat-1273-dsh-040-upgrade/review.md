# feat-1273-dsh-040-upgrade Review

## 第二次复检

- executed_base 和 effective_base 均为 `2d16a620c7abfa790f287943cb28724518efacfb`。补充设计和 R9 评审基于 `05736070b`，独立评审 `r9design` 通过。
- validated_at 与 effective_through 为 `890630205d713d3cd8c60e8abe010ec40e134321`。后续仅归集审查材料。当前裁决为 Approved。复现、处理与平台边界详见[第二次复检与回归](M2/evidence/recheck.md)。下文的早期裁决按当时版本留档。
- 代码审查 `recheck_code` 用 patch、closure、corrected-delta。首次在 `6b628fa73` 发现服务在线收窄未校验活会话，Changes Requested。`bddee6045` 补验通过回滚、在线删除临时选档和表单行标识，仍发现旧默认值同时失效时后续请求失败，Changes Requested。`54f527b78` 核对隐式默认、明确指定档位的保护及长期契约，Approved、aligned。`a586c5af9` 将模型被占用与档位被占用的提示拆开，独立以四个助手实调两种保存方式，仅列出需要调整的两名助手，未触发试答，Approved、aligned。远端拦下配置子路径导入，`890630205` 改由既有共享包入口导入。`recheck_code` 复核函数身份相同、白名单未变并独立重跑原失败的架构检查，Approved。详见[检查记录](M2/evidence/recheck.md#远端架构检查)。
- Context 审查 `recheck_context` 独立核对真实订阅助手输入、手册工具返回、IM 消息送达及旧新请求，Approved。两次增量均检查真实出站与持久化记录。后续请求不含服务探针、命令、通知或伪造用户输入。维护任务的模型参数和预算独立。
- 产品旅程与前端审查 `recheck_journey` 独立操作桌面共享页面和窄屏、核对预算及历史、在两次增量中实际打开并刷新 IM，检查一次调整通知，Approved。最终在宽窄屏确认占用提示、助手入口、取消重开保留原值及无模型试答，Approved。iOS 限构建和模型服务契约。原轨迹、升级回滚、委派和其他未改场景保留前轮证据。

## 首次交付与前次复评的范围和版本

- 审查依据为 [需求](spec.md)、[技术方案](design.md)、[独立设计复审](design-review.md) 与 [首次部署提示](deployment-prompt.md)。第一轮方案交付后，用户授权独立二审、优化、实施与验证。设计复审至 Round 7，确认冷读无唤醒、旧连接迁移、原生分支、工作流结构化终态保护和多端范围后进入实施。
- executed_base: `aa4b06ae9de30132a6d17559fa6e8caea5114223`。首轮归档提审至 `07f01d747`。
- validated_at: `b18423a44338366c0bb94fee9dca7d95e2a5c26b`。PR #1074 反馈以整合基线 `d310670c1` 复现，经 Round 8 设计复审，实施 `e859dbf61`，增量修复 `ef46ffc6a`、`37b4843df`。该版只重新生成 iOS 运行时校验资源，逐字核实唯一变化为响应可选字段 legacy_capabilities。首轮复评提交 `501ebddf7` 后补充 `b8a40d352` 的 Windows 升级测试隔离。`07006f69a` 已通过 Windows 实跑，再以 `44beba3cc` 核对和修正异步测试的观察时点。
- effective_base: `2d16a620c7abfa790f287943cb28724518efacfb`（`origin/develop`）。同步的 #1073 仅调整聊天回执浮层和对应测试。新旧模型行为、消息回执和轨迹边界的结论均保留。
- effective_through: `44beba3cc38f61d0b31e7ac09789c93e37cc05cf`。之后仅补验收记录。
- 本次增量证据、未实测平台和其他建议取舍见[模型服务复评](M2/evidence/review-followup.md)。
- 首轮验证版本为 `f9ecbcbd09cc1934261e9c676f02f511e8867d06` 首轮整树，`aa0cd6dd8` 为产品旅程复审基线，`1f16edb25` 和 `63208b414` 为模型恢复及工具目录复验，`40afad09e` 为 Work 分页修复，`61df05e32` 为桌面测试与逐字契约核对，`f020a75743df37a83aea20429f3260ce7363dc3c` 为退出清理复验。
- 整体结论: Approved

## 前次审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 拒绝重采、任务原文恢复、审核模型热更新的异步断言 | `change-code-review`，独立 `feedback_code`，patch | pass | `07006f69a..44beba3cc`。核实审核重采、未启动输入回队及版本生效时点，精确测试真实完成状态。无新增契约变化 |
| Windows 安装回滚测试与 iOS 校验生成物 | `change-code-review`，独立 `feedback_code`，patch | pass | `37b4843df..b8a40d352`。隔离三套标记，保留断言与原时限。生成物逐字核实，无新增契约变化 |
| 官方直连迁移、档位、目录事件、取消与回滚、旧客户端 | `change-code-review`，独立 `feedback_code`，patch、closure | pass | `d310670c1..37b4843df`，复核同密钥、并发保存、空候选以及 iOS 重选 |
| 复评后长期契约与实现 | `change-code-review`，独立 `feedback_code`，corrected-delta | aligned | Gateway 与客户端三份增量条款和实现一致。生成的响应校验另由主 Agent 复验 |
| 实际回复预算、旧历史和随包手册 | `agent-context-review`，独立 `feedback_context`，增量 | pass | 逐读真实 PA 两轮模型可见输入、工具结果与送达回执，以及旧新 DSH、独立摘要和换钥后的实际请求。最后仅改变同凭据目录留存，模型输入未变 |
| 模型服务旧状态提示、只读能力、改名与重开 | `product-journey-review`，独立 `feedback_journey`，增量 | pass | 宽窄屏实际页面、保存请求及受控服务，复查 Flash、未知型号与取消。后续同密钥加型号修正有独立回归 |
| 提示位置、字段可读性与跨端差异 | `frontend-experience-review`，独立 `feedback_journey`，增量 | pass | 宽屏连续镜头和窄屏实操。iOS 依据 Swift 契约和模拟器测试，未直接观察原生编辑页视觉 |
| 包界、DSH 原生 API、工作流、交付物、旧状态、密钥与推理语义 | `change-code-review`，独立 `review_code`，full、patch、closure | pass | 固定版本、协议与产品边界核对。各项发现按下节关闭。真实桌面归档及注入失败后的恢复见 [M1 验证](M1/evidence/verification.md) |
| 系统指令、工具可见性、上下文恢复与出站载荷 | `agent-context-review`，独立 `review_context`，full 及定向复验 | pass | 独立读取真实根会话、fork、工作流子会话和回执，核对审核、摘要、工具与出站；另检查同 revision 备用路由。详见 [M1 事件定位](M1/evidence/verification.md) 与 [M2 协议对照](M2/evidence/verification.md) |
| 新建和编辑服务、助手选档、聊天切档、旧版升级、审批、派工及轨迹 | `product-journey-review`，独立 `review_journey`，真实产品旅程与跨版复核 | pass | 首次要求补齐真正的旧程序到新程序续聊，二次独立解压比对历史，核对原服务编辑、旧凭据与独立审核，详见 [M2](M2/evidence/verification.md) |
| 模型服务与轨迹在宽窄屏的呈现、入口与返回 | `frontend-experience-review`，独立 `review_journey`，现场检查与复录复核 | pass | 1440×900 与 390×844 实际页面、动作和原始请求，另独立复验 4 文件 114 项 Web 测试。iOS 有编译、场景测试与模型契约。无桌面系统交互入口变化 |
| 需求 delta 与代码、测试、最终长期契约 | `change-code-review`，独立 `review_code`，corrected-delta | aligned | 逐字比对 Gateway agent-capabilities、IM agents-nodes 与 ios-client 三份归并内容。轨迹和服务生命周期保持既有对外保证 |
| 全量运行和平台边界 | 主 Agent 自验，集成回归 | pass | 见下文的本地实测范围。Windows 专属与 Docker 镜像按 PR CI 执行，结果单独记录在对应提交的检查中 |

## Findings 与关闭

| 发现 | 触发与影响 | 修复和独立复验 |
|---|---|---|
| C1，高，出站附带额外数据 | 原生官方域钩子额外写入会话日志与本机插件清单。由回环 HTTP 原包定位 | `aa0cd6dd8` 禁用两插件并以保留官方 origin 的回归锁定。`review_context` 检查新建与旧版旅程 64 行请求，两个字段均消失 |
| C2，高，分支身份提示丢失 | DSH 改用父级 `agent-message`，旧插入点不再生效 | `aa0cd6dd8` 按可信父级送入边界。`review_context` 核对 fork 和工作流的真实任务尾部、工具、输出及根回执 |
| R1，P1，休眠 PA 与旧凭据可能不同步 | 旧官方凭据与当前受管密钥可共存。停用、换钥和跨模式导入可能复用过期值或覆盖独立记录 | `aa0cd6dd8` 分开保存路由所属记录及同步归属，`1f16edb25` 区分实际替换与导入无关服务。`review_code` 复查回滚、删除、活跃及离线分区 |
| R2，P2，手动限制和实际请求不一致 | 固定、缩减与别名值可能被上游默认能力覆盖。网页提取沿用未映射逻辑值。原有临时档位失效可使会话重启失败 | `aa0cd6dd8` 到 `1f16edb25` 统一候选与原生映射，重检临时选择。`review_code` 以同版本配置重启案例、31 项定向回归和网页提取路径核实 |
| R3，P2，升级丢失备用模型 | 同 revision 的旧路由名改变了串行化链标识。重检临时 `low` 时曾从备用 Pro 错回主 Flash | `63208b414` 重新对齐旧官方连接的链标识。`review_code` 与 `review_context` 核对 v1 存储样本启动真实 DSH 后首个流请求为备用 Pro、low |
| V1，回归，工具目录和执行声明 | 条件工具在常驻、独立目录结果间不一致。诊断预览显示未生效的退役项。两个审核夹具少了新服务 | `1f16edb25` 统一配置候选。原生工具声明及 allowlist 保持隔离。`review_context` 核对模型实包及 40 项复测，`review_code` 检查原断言保留 |
| V2，回归，Work 额外失败 | 分页恢复时，DSH 在继承边界之后补入父级 `turn/end(forked)`，原本映射成子任务失败 | `40afad09e` 仅在逻辑投影跳过该合成结束。保留真实中断、错误、成功和原始游标。`review_code` 在有断线、超长工具结果场景核对分页与单次正常结束，62 项通过 |
| V3，验证，桌面归档缺件被宿主解析掩盖 | 模拟归档缺少真实包导出和本地 Channels，删除入口后仍可能从 pnpm 工作区导入 | `330fb5fb9` 对齐归档夹具。`review_code` 核验有无 pnpm shim 两种启动方式和真实归档，未放宽损坏拒绝及并发恢复断言 |
| V4，回归，macOS 冻结的 Gateway 无法回收退出的子进程 | 已退出的独立进程组仍在进程表中，macOS 返回 `EPERM`，后续存活工具可能无法清理 | `cfd19e03d` 初版过滤僵尸行后可能漏掉同组活工具。`f020a7574` 保留所有组长的归属，只向有存活成员的组发信号，保留正常权限错误。`review_code` 独立复核确定性夹具和真实 macOS 进程树，四个测试进程全部退出 |
| 复评 F1–F4 | 旧上限丢失、档位来源混淆、活跃目录不刷新、缺字段误判 | `e859dbf61`，对比原生出站、更改服务前后、缺字段和真实目录通知，详见复评记录 |
| 复评补查 | 无关保存或登录与刷新交叉时丢候选、空候选被回填、重选型号显示默认值有误、临时验证器覆盖同凭据目录 | `ef46ffc6a` 与 `37b4843df`，四个目录场景和一次同密钥场景均先复现失败再通过，Swift 覆盖同 ID 重选 |
| 复评帮助和契约 | 手册未交代既有上限的入口，iOS 资源与共享可选字段不一致 | 补手册并由真实 PA 重读答复，重新生成原生校验资源并对比应用包内文件 |
| Windows 升级测试 | 模拟桌面异步写入时，下一场景删除相同标记会遇到共享冲突 | `b8a40d352` 按场景隔离。见 [Windows 证据](M1/evidence/verification.md#pr-复评后的-windows-安装回滚测试) |
| 异步测试 | 轮询可能跨过中间计数，配置落盘与重试先后顺序不稳定 | `44beba3cc` 改用既有审计及输入终态和可控计时器。见[复现与校对](M1/evidence/verification.md#异步验证取证与修正) |

## 关键场景保留

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| creation/Web | retained | src/IM/frontend/src/features/settings/agents/cli-main-runtime.test.tsx | 创建页继续使用节点对所选引擎上报的候选。改动落在模型服务页和内置来源，不改变 CLI 登录、选择和创建入口 |
| settings/Web | retained | src/IM/frontend/src/features/settings/agents/agent-edit.test.tsx | 编辑助手仍以所选引擎和模型的能力填充现有选档控件。受影响的服务页另有只读展示测试，真实旅程确认助手设置与聊天命令 |

## 集成自验

本轮增量在 `37b4843df` 及其仅含生成资源的补充提交上检查。Node、IM、原生接入和随包说明 11 个文件 133 项，工作流、模型策略、目录及协议 12 个文件 43 项，Web 模型 3 个文件 52 项。并行模拟器和构建时有四项超时，另有启动测试时正在变更的生成目录不一致。固定生成物后按原时限单进程重跑通过，保留原断言。模拟器 XCTest 532 项含 1 项仅真机适用，Swift Testing 133 项。最终包比对生成资源后重跑模型契约 18 项。共享契约、iOS 运行时生成检查、54 个 IM 请求挂载检查、目录生成检查与真实 IM 驱动均通过。构建、类型检查及 Python 两组 985 和 22 项通过。复看 44 秒连续镜头并核对 13 个关键时间点。

### 首轮全量基线

- 冻结安装、构建、类型检查、evals、共享契约、iOS 运行时、内置目录防漂移和 `inventory:contracts` 均通过，54 个实际 IM 请求探测均有挂载。`critical-im-client.mjs` 核对真实 IM 和 Python 驱动。
- `63208b414` 的 DSH 全套 199 个文件，798 项通过，Windows 两项按平台跳过。该次数仅记录首轮版本。退出清理增量另行复验桌面退出、独立进程组、运行时健康、监督和模型重试。
- `cfd19e03d` 的 Node、PA、共享契约、轨迹组件及 evals 共 215 文件，1,293 项通过，3 项依平台跳过。`f020a7574` 在上述基础上保留同组存活工具的清理能力。退出故障先验证外部网关会被拒绝，再在原超时和锁条件下复验受管网关。
- 按 CI 的两个 Python 集合分别跑出 985 项和 22 项通过。Web 模型、创建、编辑、轨迹 5 个文件 133 项通过。官方 API HTTP、真实订阅模型、iOS、Rust、归档升级、回滚及其证据边界分列于 M1、M2。

## 流程收口

- 重要目标覆盖见 [M1](M1/evidence/verification.md) 与 [M2](M2/evidence/verification.md)。[后续候选](deferred-opportunities.md) 保持本单范围外。
- 开放问题: 无
- 三份增量已归并，未引入额外用户配置或更换工作区、历史存储模型。确认生产首次切换的 [部署提示](deployment-prompt.md) 与已演练的启动、回滚、幂等判断一致。
- 首轮旅程取证版本 `aa0cd6dd8`。之后的更改涉及导入时凭据、手动档位、旧备用链、配置工具预览、原生 fork 的父轮次收尾、升级测试包和退出清理，不改变所录新建服务、标准四档、独立委派及父子轨迹界面。主 Agent 复看了录制结果并独立交付给 owner。
- 首轮已关闭四个隔离栈和三个模型端点，核实进程、端口和本轮临时数据清理。临时 iOS 模拟器已关机并删除。受控请求仅保留脱敏摘要，未把截图、数据库、密钥或完整会话入库。
- 复评使用的两个模型设置栈、日常模拟团队、模型回环端点和独立 iOS 模拟器均已回收。只保留必要脱敏判断和仓外旅程记录。
- 交付目标为 `develop` 的 PR。Windows 与 Docker 对应作业以远端实际结果为准。生产更新及客户端发行另行授权。
