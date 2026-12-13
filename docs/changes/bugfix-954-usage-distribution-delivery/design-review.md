# 使用统计发行与回流闭环设计审查

## Round 1

### Metadata

- reviewer: Codex /root/design，独立 Gate 2
- target: 4afc0d4f5e743d05f27956ae8b5070a6225efa85，基线 de5964070
- review_mode: full
- mode_reason: 首轮，覆盖 incident、design、IM delta 和 M1 骨架。
- started_at: 2026-12-13T18:50:38+09:00
- completed_at: 2026-12-13T18:52:15+09:00
- duration: 97s

### Verdict

Issues Found · 1 CRITICAL / 1 WARNING

### Coverage 与证据

- 对照首发审计 03、04、13 统计部分与派工，范围限于新发行、配置与回流。未引入旧包适配、iOS 页面、生产改动或一次性迁移。M1 单组覆盖交付和服务路径，未与助手配置或原生界面并行任务争用职责。
- 正式入口 `.github/workflows/node-release.yml` 的 source、desktop、publish 与 `desktop-candidate.yml` 的两个打包 job 证实缺少发行选择。Mac 的 `scripts/package-macos-desktop.py:140-190` 与 Windows 的 `scripts/build-desktop-windows.ps1:99-138` 汇入同一归档脚本。由归档脚本校验字段、发行端验证选定提交产物，符合职责。Windows 安装器 `CrewdenDesktop.iss:37-47` 分别清理并复制 seed 与 home，生命周期脚本 48、99–107 行目前一律拒绝 defaults。精确比较两份配置并保留独立 Node 来源检查能解决冲突。
- `apps/desktop/src/host_server.rs:590,673` 先同步 seed，再载入安装选择。`usage.rs:186-205,253-312` 按接收方核对授权并后台重试，`local_im.rs:1627-1635` 清理继承配置。`apps/im-server/src/usage.ts:63-105`、`usage-worker.ts:34-81` 与 `usage-team.ts:15-49` 已区分宿主、账号、所有者。复用现有授权与队列可行，聊天路径无需同步网络。实包、断开与恢复、授权变化、五类指标与管理员看板留给实施后产品旅程验证。
- `apps/im-server/src/main.ts:100-110` 的 public-server 固定本地 Tunnel 对端，`server.ts:279,328-342,507` 关闭全局代理信任并独立装配收发和下载。抽取 `identity-routes.ts:150-156` 的精确对端和单 IP 判断替换 `usage.ts:150` 的直连键符合信任边界。同一 NAT 共用来源额度的限制已明确。
- delta 锚定 `docs/specs/im/usage-telemetry.md`，只增加发行与来源保证，原授权、故障隔离和指标场景仍适用。改用其他配置注入方式或等效的来源处理实现也能满足该契约。无模型输入或新增界面设计决定，无需 Agent Context 审查或新原型。已按 product-journey-review 核对实际载体和恢复证据，见下列问题。本轮未做实施验收。

### 历史问题闭环

首轮无历史问题。

### Issues

- **R1-C1 · CRITICAL** — `design.md:49,69-71,77` 对没有本地 Docker 的情况仅安排导出 YAML 和环境映射验证，遗漏可用的真实容器旅程。`.github/workflows/docker-im.yml:115-125,171-205,336-365` 的 PR smoke 已会加载本次镜像、启动标准 Compose、导出并启动第二套 Compose。仅验证映射或沿用默认关闭的启动检查，无法发现变量已传入却未生效、导出后仍沿用来源授权等问题。请将两种 Compose 在本地或现有 CI 使用本次镜像和隔离测试值的可观察统计结果列为验收证据，例如通过真实同意状态和鉴权接收请求核实收发角色并核查导出隔离。明确如何复核原始记录和区分待 CI 项，不需发布镜像或外联。
- **R1-W1 · WARNING** — `design.md:51` 依据页面源码不变决定不录，但 `src/IM/frontend/src/features/usage/usage-consent.tsx:91-100,133-149` 表明启用发行配置会让安装者首次看到预选项、详情与可操作的设置开关。首发用户由无法选择变为可选择，单张看板截图无法展示本人选择与撤回。请安排一条启用配置候选的简短授权旅程，注明平台、视口及是否作前后对照。可复用同一验收现场，按派工保留实际变化页面同状态截图。

### Recommendations

- **R1-R1** — 对 IM 单独配置接收 URL 但未给写入令牌的情况，建议明确按设计第 28 行的成对校验关闭发送能力。`usage.ts:29-34,92` 当前仅凭接收地址就可能显示可用，`usage-worker.ts:56,79` 会携带空令牌请求。保留独立接收角色。

### Author Resolutions

- R1-C1 accepted。docker-im.yml 已具备两套 Compose 实跑环境，Runbook 和 M1 补入镜像授权与回环收发验证、导出隔离与 CI 原件复核。
- R1-W1 accepted。发行配置改变开关可用性，审查安排补充 Mac 候选授权和撤回录屏及同状态截图。
- R1-R1 accepted。IM 发送侧缺少令牌时禁用，独立接收侧仍可工作，见关键决策。

## Round 2

### Metadata

- reviewer: Codex /root/design，独立 Gate 2
- target: 1562374707de1c48a901967f23ef6d33c22c11f9
- review_mode: delta
- mode_reason: 缺令牌时的发送侧决定和真实容器验证方案有局部变化。M1 补充现有 Compose 范围的验证载体，单组边界、依赖、退出标准和共享接口不变。
- started_at: 2026-12-13T18:52:54+09:00
- completed_at: 2026-12-13T18:53:18+09:00
- duration: 24s

### Verdict

Approved · 0 CRITICAL / 0 WARNING

### Coverage 与证据

- retained_from: Round 1。核对 4afc0d4f5 至 156237470 的差异，仅涉及设计四处和审查记录。首发范围、授权与指标契约、代理信任、两端发行和来源校验维持原判断。
- 本轮复核真实容器的收发路径、导出隔离、录屏与发送缺参处理。以下为方案可执行性判定，容器、候选和看板实测仍须由实施与产品旅程审查给出结果。

### 历史问题闭环

- **R1-C1 · closed** — 作者接受并补充两套容器实测。`design.md:69,77` 要求标准和导出 Compose 使用同一受审镜像、隔离令牌和容器内回环，验证未授权、所有者授权到管理员汇总，检查导出内容并复核 Actions 日志。`.github/workflows/docker-im.yml:102-122,165-172,204-211,350-355,367-372` 已有不推镜像的入口、两套镜像选择和所有者身份。`usage.ts:111-113,125-153` 配合显式私网许可支持回环和扩展统计接口，`usage-worker.ts:47-59,93-96` 在团队授权后立即触发采样上报，足以通过轮询验证。
- **R1-W1 · closed** — 作者接受。`design.md:51` 明确 Mac 候选 Web 面、1440×900、说明与同意至撤回连续录屏，辅以同状态开关对照和看板截图，覆盖首次可见的授权交互。
- **R1-R1 · closed** — 作者采纳。`design.md:29` 明确发送地址缺写入令牌时不开放发送授权，独立接收令牌仍负责下载计数，与 `server.ts:328-342,507` 的收发配置分工一致。

### Issues

无。

### Recommendations

无新增建议。

## Round 3

### Metadata

- reviewer: Codex /root/design，独立 Gate 2
- target: 13900786e4c87cd2e3e69be0dce68411cb60a77b，M2 基线 d2494b2ca
- review_mode: full
- mode_reason: 用户改变授权范围，并新增 M2。重新审查整个授权旅程、共享契约和跨进程失败边界。M1 不涉及授权的发行、代理和校验决定未变。
- started_at: 2026-12-13T23:37:54+09:00
- completed_at: 2026-12-13T23:39:35+09:00
- duration: 101s

### Verdict

Issues Found · 1 CRITICAL / 2 WARNING

### Coverage 与证据

- 用户明确一次选择包含本人创建 IM 的人数等汇总，不代成员同意。M2 以选择前告知、首次预选仅提交生效、跳过不授权、切换不补授和单开关取代 M1 分开操作。安装、本人账号和匿名团队数据仍分别统计。M1 的下载、来源校验、限流和发行输入无变更，无模型输入或一次性部署迁移。
- 体验设计审查实际查看上轮 Mac 1440×900 的 `after.png` 与 `after-welcome.png`。账号页基线可见本机、团队两个选项，`usage-consent.tsx:58-78` 在账号已开等状态还会显示第三项。引导在创建按钮旁已有一行预选和详情。保留组件、放置一个选择且不把所有者告知藏入详情，能减少重复决策。无需新原型。需处理不适用的告知，见 R3-W1。窄幅、操作反馈及中英文画面留给实施后审查。
- 服务端 `identity.ts:506-510` 以有效身份及初始管理员 ID 判断所有者。请求核对接收方、用 worker 的同一统计库事务覆盖 `usage-store.ts:47-57` 和 `usage-team.ts:28-47` 的写入，提交后才发样本，符合职责。旧本人记录不推断团队汇总，停用和取消不扩大权限。Web 的 `usage-api.ts:32-42` 在请求时读取当前身份，设计明确要求冻结操作时的上下文及重试目标。无理由新增跨包访问或旁路改统计库。
- `im-usage-http.ts:5-6,21-24,61` 对应现有版本、扩展 Accept 和可选团队字段。已核对 955 分支 c62ad560d 的 design.md:75-81，同步计划移除原生独立团队写入，使用单次本人提交并联合验证。954 不修改原生 UI，最终须按实际共享 schema 核对生成校验产物。旧端本人开关不足以证明所有者已阅读新范围，不沿用 M1 的独立授权验收结论。
- M2 单组串接 M1，已选产品旅程与体验审查，使用 Mac 实包、Web 独立团队、浏览器与 Docker 单次授权、看板和故障证据。审查安排含录屏、同状态前后截图。归档恢复未改变 M1 发行证据的来源，新增授权路径必须重新验证。本轮仅审设计。

### 历史问题闭环

R1-C1、R1-W1、R1-R1 的作者处置经 Round 2 关闭。M2 在原容器与录屏计划上增加单开关验证，未撤销既有要求，维持 closed。

### Issues

- **R3-C1 · CRITICAL** — `design.md:49-51` 要求切到受邀团队后靠现有宿主管道撤回本机关联的本人和汇总授权、等待确认并保证重启不恢复。关闭后台保活时切换会在 `host_server.rs:1990-2009` 停掉本机 IM。`usage.rs:165-173` 无进程时直接跳过，有进程也只单向写入且忽略写入结果。`main.ts:155-159` 将 off 和普通 EOF 都交给 setDesktop，`usage-worker.ts:20-24,33-45` 只冻结和清理 desktop: 主体。新方案通过本人 PATCH 另存的账号与团队授权并无关联或撤回确认依据。用户可能看到关闭成功，重启后仍发送本人或团队样本。需明确安装决定如何关联本机授权、运行中失败如何确认或重试、子进程已停如何持久传递撤回并在重启采样前生效，区分正常退出和明确撤回。验收覆盖开启后切至受邀团队、保活开关两种状态下撤回、重启及一次撤回写入失败。
- **R3-W1 · WARNING** — `design.md:41,49` 和 delta:23-27 对所有者均承诺“还会分享你创建的团队”，但桌面安装与当前所有者 IM 的接收方不同时，按同一设计只允许开启安装。此时选择前文案会错误承诺团队也已纳入，关闭再开依旧不可能纳入。请按本次实际可授权范围选择提示，说明不同接收方时谁会开启或仅可撤回。无需额外开关。补一项接收方不一致的所有者状态核对。
- **R3-W2 · WARNING** — delta:17-31 的 MODIFIED 标题与 `docs/specs/im/usage-telemetry.md:40` 不同，按同名替换规则无法直接归并。现行第 61、63 行还分别承诺撤回不影响独立账号、所有者另行开启。应明确移除原条目并新增改名条目或使用同名完整替换，并指定同步修订相冲突的口径，保留成员隔离、安装与团队分开上报的有效约束。M1 已归并的发行条目勿重复追加。

### Recommendations

- **R3-R1** — 若从共享请求 schema 删除 scope 字段，核对 `scripts/generate-client-contracts.ts:297` 生成的 NativeHTTPValidation.js 并交接 955 联合验收。该文件与 Swift 路由生成文件职责不同。

### Author Resolutions

- R3-C1 accepted。M2 新增「受管 IM 的授权期和撤回」及验证范围，绑定同一安装授权期，区分停机、保活及 EOF，冻结后再恢复或清理。
- R3-W1 accepted。界面段与 delta 补充接收方不一致时的实际告知及只撤回边界。
- R3-W2 accepted。明确删除原独立授权条目、增加新条目，同步口径文本；发行条目不重加。
- R3-R1 accepted。955 沿用原生请求，不新增字段；已有旧 scope 在 IM 边界拒绝，核实生成产物。

## Round 4

### Metadata

- reviewer: Codex /root/design，独立 Gate 2
- target: ac0f5cd598d9e170b357775666f873c2b859705f
- review_mode: delta
- mode_reason: 新增受管本机 IM 的授权期关联与撤回决定，连带核对告知条件、停机重启、失败重试、验收及契约归并。共享本人选择语义和 M2 分工未变。
- started_at: 2026-12-13T23:40:51+09:00
- completed_at: 2026-12-13T23:41:23+09:00
- duration: 32s

### Verdict

Approved · 0 CRITICAL / 0 WARNING

### Coverage 与证据

- retained_from: Round 3。核对 13900786e 至 ac0f5cd59，变更限于设计、统计 delta 和上轮记录。保留首次预选与跳过、单次 IM 事务、所有者身份判定、成员隔离、955 原生边界、实包与前端审查安排等未变化项的设计判断。
- 本轮核对 `apps/desktop/src/host_server.rs:4151-4173` 的请求转发入口与 `apps/im-server/src/usage-team.ts:17-26` 的统计库基线。仅本机联动标记不构成授权，IM 仍需核实已确认的安装授权、本人所有权和接收方。安装授权期仅供本机核对，不进入匿名团队上报。以下结论限于设计，尚未验收实施结果。

### 历史问题闭环

- **R3-C1 · closed** — 作者接受。`design.md:53-57,100` 以 `usage.rs:186-200,350-389` 已有的持久决定和随机授权期关联本机记录。切换导致停机时，撤回落盘使旧期失效，重启先冻结，收到 off 或不同期后清理，普通 EOF 只退出。运行中先取消与冻结，写管道、落盘或清理失败均有重试边界，不拿管道发送结果代替当前账号 PATCH 确认。已安排保活和未保活、再次启动与撤回写失败验证。
- **R3-W1 · closed** — 作者接受。`design.md:41,49,100` 和 delta:29-33 按本次实际范围提示。接收方不同的所有者只开启安装，有旧授权时另告知撤回影响。受邀成员不展示所有者说明。已加入不同接收方核对。
- **R3-W2 · closed** — 作者接受。delta:17-37 的 REMOVED 精确匹配 current:40，ADDED 完整保留团队与安装分别上报场景。`design.md:80` 指定同步更新 current:61,63 的授权边界，并排除重复归并 M1 发行条目。
- **R3-R1 · closed** — 作者采纳。原生仍用现有请求，旧 scope 在 IM 拒绝，生成产物留待联合核验。954 无需修改 955 页面。

### Issues

无。

### Recommendations

无新增建议。
