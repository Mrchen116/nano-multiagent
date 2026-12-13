# 原生 iOS 首发体验补齐设计审查

## Round 1

### Metadata

- reviewer: Codex 独立审查 /root/design955
- target: 83640e5411acd1a6375b8e1054ae9265913d9307，基线 de5964070，bugfix-955-ios-first-run-consistency
- review_mode: full
- mode_reason: Gate 2 首轮，核查 incident、设计、delta、M1 和原生验收安排。
- started_at: 2026-12-13T18:50:55+09:00
- completed_at: 2026-12-13T18:53:04+09:00
- duration: 129s

### Verdict

Issues Found · 0 CRITICAL / 1 WARNING

### Coverage 与证据

- 逐项对照首发审计 02 手机部分及 09–11。#734 后普通创建实际入口为 AgentsView.swift:139、SettingsNodesView.swift:185 和 NanoIMApp.swift:970 的 AgentCreateView。其 72–83 行将任意可用 CLI 计入内置就绪。PersonalAssistantSetup.swift:91–111、395–410 以任一就绪项放行且未全量校验跨电脑选择。AgentConfigView.swift:530–549 仅列可用项和当前项。统一目录选择、模型与推理强度校验，保留编辑原值、切换确认及 #734 草稿，符合三条路径。WorkerRuntimeCatalog.swift 已给出安装、登录及模型信息，ModelServiceModels.swift:617 的代理提示确需补电脑和路径。
- 架构上以原生纯逻辑连接两种既有目录，复用 AgentModels.swift:242 的切换清理，避免新建服务或重复执行探测。agent-signatures.ts:10–26、38–49 支持普通全局 dsh/claude 自动签名、手工清空及 PA 排除。953 的最终联调留到 M1。无模型可见契约、安装包或迁移变化，无需增加 Agent Context、部署或向后兼容工作。
- NanoIMApp.swift:803–814 当前按 soloMode 隐藏发现。IMAuthModels.swift:22–34 的团队投影与 identity.ts:279–299 的精简条件一致。ChatListView.swift:50 保留审批和管理权限。恢复请求与精简态的交叉见 R1-W1。
- im-usage-http.ts:5、21–25 和 usage.ts:125–153 已提供协商、团队所有者判定和管理看板。IMClient.swift:64–104 的本人写入会改变采集门禁和身份，另行编码团队写入、隔离重试和回显符合授权边界。无需与 954 共改服务。
- delta 对应 docs/specs/im/ios-client.md，按可观察结果约束，允许其他等效原生控件。归并按 design.md:28 同步限定现行 267、318、620 行的默认与隐藏条件，保留 398–402、584–594、611–630 行既有保护。M1 单组覆盖三个 incident 要求，与 953、954 代码范围无冲突。
- frontend-experience-review、product-journey-review 设计判断：沿用已有原生表单、本人统计区与审批 sheet，无新导航需要另做 HTML 原型。design.md:35–50 要求隔离 IM、真实模拟器双节点创建和编辑、团队切换及审批、授权操作、匹配截图和录像。可控目录限于节点输入，不能据此宣称真实上游推理通过。候选视觉、实际交互及请求结果待 M1，不在本轮宣称验收。

### 历史问题闭环

首轮，无历史问题。

### Issues

- **R1-W1**　design.md:20、24 的“保持已有请求的恢复语义”没有区分同键恢复与换电脑新键重建。团队邀请开启时以 team 创建 PA 并留下 pending，只有本人时关闭邀请、公开申请且无待审，再在原电脑继续。PersonalAssistantSetup.swift:34–60 仍会按原键回传绑定的 team。personal-agent.ts:625–628、647–651 对精简态显式权限先强制为 owner_only，后与绑定的 team 比较，恢复前即返回 409 collaboration_scope_conflict。直接改发私有同样冲突。请明确原键续办如何沿用服务记录、换机新建如何服从当前精简权限，并加入这一交叉回归。im-personal-http.ts:19–24 允许省略权限，同键续办可借此保留原绑定，不能对换机新键一律省略，以免私有请求在协作态被默认公开。

### Recommendations

- **R1-R1**　统计画面对照时核查团队说明能否让所有者分清团队人数等汇总与个人行为授权，并覆盖重开页面后 team_suspended 为真时的团队未保存提示及重试。usage-team.ts:27–28 在暂停时会同时返回 team_enabled=false，单看关闭外观无法判断保存状态。

### Author Resolutions

- R1-W1 accepted。personal-agent.ts 的 effectiveInputScope 在精简态重写任何显式档位，原键续办允许缺省。design.md 接口与数据流增加同键与换机区分及回归。
- R1-R1 accepted。团队暂停独立提示和重试，界面明确汇总范围与个人授权关系。

## Round 2

### Metadata

- reviewer: Codex 独立审查 /root/design955
- target: 49eafdb71a78c230b98c657dcdfc8c389c7d1f4c
- review_mode: closure
- mode_reason: 83640e541..49eafdb71 仅细化 design.md 的两项数据流并记录上一轮裁决与答复，需求、接口、范围和 M1 不变。
- retained_from: Round 1
- started_at: 2026-12-13T18:53:56+09:00
- completed_at: 2026-12-13T18:54:11+09:00
- duration: 15s

### Verdict

Approved · 0 CRITICAL / 0 WARNING

### Coverage 与历史问题闭环

- R1-W1 · Author Resolution accepted · **closed**。design.md:25 限定原节点原键续办省略协作档位。核对 personal-agent.ts:625–628、647–651、716，未传档位时不会触发冲突，继续使用原绑定。换机新键经 662–668、699–704 的新建分支，在精简态显式私有、协作态保留原私有，避免默认公开。已明确三种回归场景。
- R1-R1 · Author Resolution accepted · **closed**。design.md:26 将重开时的团队暂停、未保存提示及重试关闭和本人授权分开，并说明团队汇总不代替成员同意。与 usage-team.ts:27–44 暂停时关闭外观和保存后解除暂停的返回状态一致。
- 其余证据沿用第一轮。批准仅针对设计，真实模拟器画面、请求及连续操作仍按 M1 验收。

### Issues / Recommendations

无新增项。

### Author Resolutions

同意 R2 裁决。归档前将原有跨端范围表按 Nano 固定名称逐行展开，明确 iOS 走原生同步。无新增平台行为、依赖或验收范围，保留 R2 结论。
