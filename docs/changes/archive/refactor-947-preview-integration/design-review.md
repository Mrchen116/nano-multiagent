# refactor-947 设计审查

## Round 1

### Metadata

- reviewer: Codex /root/preview_design（独立审查）
- target: f6017c0f9，preview ed3b3e789，develop f36daa72e，merge-base 6ef665a0a，预合并树 86b614001754b39d284d6c56fc993265458935aa
- review_mode: full
- mode_reason: 首轮，核对全部设计与双亲实际入口。
- started_at: 2026-12-13T05:36:05+09:00
- completed_at: 2026-12-13T05:37:47+09:00
- duration: 102s

### Verdict

Issues Found · 0 CRITICAL / 3 WARNING

### Coverage 与证据

- 需求与现状。核实共同基线和两个方向的提交史，预合并有 14 个含冲突标记的文件。单向保留 preview 历史、独立记录存量问题符合原话。设计 §架构总览、§Runbook、M1 合起来覆盖按用户影响追溯、反例和 CI 接线，明确区分全仓机械扫描与人工核实范围。审计应沿用 develop 带入的 potato-engineering 对合法对照、消除点和剩余边界的要求。
- 权限和架构。预合并树 apps/im-server/src/messaging.ts:438–450 的预览分支查询含历史读者，四个绑定值要与批量 conversationRows 保留在一起。:576 的同主人组群默认私密与项目群变更捕获可同时保留。contacts.ts:27–56、203–220 已有按主人、项目关系和健康信息裁剪的实现，复用这条读取路径可避免 Web 或 Swift 各自重算权限。contact-changes.ts:32–34 仍按 personal_space_enabled 选人，实施时按关键决策 1 落到 auth-tenancy.md 的有效成员条件。缺口见 R1-W1。
- 产品旅程与前端设计。设置 agents-list-page.tsx:24 和 agents-rail-desktop.tsx:24 共享按账号隔离的联系人查询，use-membership-cache.ts 消费状态和团队事件，iOS ChatStore.swift:1457–1464 同时更新会话身份和目录。model-service-editor.tsx 的厂商名格式化与 catalogFields/manualFields 可并存。保留原有入口与布局，无须新原型。G1 选用 product-journey-review、frontend-experience-review 合适，无新增模型可读信息、宿主交付或一次性部署迁移。这里只判断验证方案，未验实际画面或运行结果。
- delta 与里程碑。develop 对 docs/specs 的实际增量仅 web-chat-ux.md 两项非成员提及场景，需与 preview 原有单团队条款一起保留。945、946 恢复既有契约，未提出新场景。集成本身 no spec delta 合理，也允许基于重新读取授权目录达到同样的撤权结果。M1 单组无并行写冲突，审查前置与可见变化留证待补。

### 历史问题闭环

首轮，无历史问题。

### Issues

- **R1-W1** · design.md:29–35、59。统一写成“写入前后比较”没有覆盖 preview 独有的入队和团队设置路径。预合并树 identity-routes.ts:416、508、673、980 仍调用已无定义的 broadcastContactDirectoryChange。contact-changes.ts:19–46 要求同步写入前已知身份，且差异为空就不发。identity.ts:708–790 的受邀注册在异步哈希后才分配 ID，:2737 起的邀请开关只改设置，联系人行可以完全不变。简单删除旧调用或一律在提交后抓差异，会使在线普通成员收不到新增联系人，另一设备也可能保留旧的单人模式。请区分已知成员变更、注册或 OAuth 新增、兑换邀请及仅改团队设置，说明如何通知相应查看者、如何跨断线恢复，并为“受邀直接加入”和“仅切换邀请开关”各给出可验证结果。可复用既有目录失效与团队事件。
- **R1-W2** · design.md:41–51、57–65。Runbook 只列检查目标，缺少隔离启动、就绪、回收入口，测试身份、状态变化来源和新旧证据适用范围也未说明。#726 的受控联系人响应不能单独证明 #725 的在途旧请求和实时事件在合成树继续生效。请引用可执行的隔离流程，指定宽屏真实设置页及事件驱动、普通成员与管理员的验证入口，说明哪些未改路径复用旧证据，哪些在合成版本重看。模型表单有实际冲突，至少通过该版本真实表单检查手填、显式改值和代理的保存结果。
- **R1-W3** · design.md:47–51。未给出关键旅程录屏计划。相对 preview 的列表与侧栏状态错误属于可见修复，旧版视频不能展示此次合成后的连续变化。请在 G1 指明平台、宽屏视口和同一步骤的修前、修后短对照，覆盖黄、绿、灰且无须手动刷新的过程，可与 R1-W2 同场取证。

### Recommendations

无额外建议。

### Author Resolutions

- R1-W1 accepted。接口与数据流区分已知身份写入、异步新身份和仅开关变化，保留全量失效和断线版本，限定有效成员。
- R1-W2 accepted。Runbook 补隔离 IM、账号、真实 Web 与 Gateway、恢复与失效边界。
- R1-W3 accepted。G1 补预览原版与候选的同路径双视图录屏。

## Round 2

### Metadata

- reviewer: Codex /root/preview_design（独立复审）
- target: 1818055ec，双亲、共同基线及预合并树同 Round 1
- review_mode: delta
- mode_reason: 通知路径新增按写入类型选择差量或全量失效的决定，复核它对权限、恢复及验收的影响。用户约束、契约与 M1 边界未变。
- started_at: 2026-12-13T05:38:35+09:00
- completed_at: 2026-12-13T05:39:13+09:00
- duration: 38s

### Verdict

Approved · 0 CRITICAL / 0 WARNING

### Coverage 与证据

- retained_from: Round 1。核对 f6017c0f9 至 1818055ec，设计只改动接口与数据流、G1 和 Runbook。原有合入方向、审计范围、批量查询、组群策略、客户端职责、无额外契约增量及单组里程碑判断继续适用。
- 复审沿预合并树核对服务端接收人、联系人版本、客户端对差量和失效的分流、非主人共享助手入口及录屏计划。以下关闭的是设计缺口，运行结果由 M1 独立验证。

### 历史问题闭环

- **R1-W1 · closed**。Author Resolution 区分已知身份、异步新增与邀请开关。design.md §接口与数据流 现在要求按有效成员投递，已知成员在事务前后比较，注册与 OAuth 新同事以及邀请开关使用无数据的目录失效，另行保留管理员通知。预合并树 gateway.ts:480–482 能处理同步到订阅间的版本变化，use-membership-cache.ts:118–135 区分差量与失效并在后者重取本人状态，ChatStore.swift:1457–1464 也会重读。该方案可覆盖没有联系人行差异的邀请开关，普通成员无需获得管理事件。
- **R1-W2 · closed**。Author Resolution 补充独立 SQLite、临时端口、真实 IM 与候选 Web、启动脚本留存、就绪及回收条件。agent-health.ts:189–210 按协作资格选择接收人，gateway.ts:211–245 提供在线健康及离线事件，agent-profile-page.tsx:115 挂载非主人可见的宽屏侧栏。Alex 查看 Chris 的共享助手可同时检验投影与实时更新。Runbook 明确旧请求、换号、团队订阅和合并交界的调用与最终 UI 复验。该范围包括冲突的 model-service-editor.tsx 目录转手填与显式改值。model-services-panel.tsx:366、504 另行提供代理入口，代理保存由独立弹窗负责，未变部分可沿用旧证据。
- **R1-W3 · closed**。Author Resolution 在 G1 指定原预览版与最终候选采用同一 Chromium 1366×820 视口。Runbook 指定列表和宽屏详情各连续观察异常、恢复及离线，全程不手动刷新，能够形成短对照。

### Issues

无。

### Recommendations

无。

### Author Resolutions

R2 无新增问题，保留全部审查结论。
