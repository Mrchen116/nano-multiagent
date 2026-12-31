# feat-1259 独立设计审查

## Round 1

- reviewer 为 Codex `/root/gate2`，独立于作者。target 为 `f8ffed2e7`（父提交 `47604671d`）的 spec.md、送审工作树 design.md 和 M1–M4 骨架。
- review_mode 为 full，mode_reason 为首次送审，覆盖所有用户场景、架构与跨端接线、契约增量和验收安排。
- started_at 为 2026-12-31T10:22:42+09:00，completed_at 为 2026-12-31T10:25:31+09:00，duration 为 169 秒。
- **Verdict — Issues Found，2 CRITICAL / 4 WARNING。** 本轮为设计判断，未验收未实施功能。

### Coverage 与证据

- 首文档覆盖共享模型维护、选择处补配、助手 / 任务 / 聊天衔接及依赖保护。单层返回、按用途明确使用、身份与节点隔离、用户最终确认的方向符合原话。沿用 #1025 品牌卡和即时开关合理。无生产迁移或发布需求。
- 从 Web 真实入口静态核对 `agent-create-page.tsx:966`、`agent-detail-page.tsx:2358`、`personal-agent-dialog.tsx:37–76`、`node-details.tsx:217` 和 `models-page.tsx:78`。聊天页 `chat-workspace-page.tsx:748` 挂载 NewChatModal，任务页 `task-focus-desk.tsx:156–176` 有独立缓存且可自动选首项。返回应明确选中最新合法目标，权限失效时避免既有首项回退代替重新选择。iOS 对应 `AgentCreateView.swift:236`、`PersonalAssistantSetup.swift:468` 已有部分模型入口，`TasksView.swift:64–69` 同样有首项回退，`MessageReferences.swift:736–815` 要求目标仍在可见列表。可复用创建、权限、现有原生子页，不必引入全局草稿存储。
- 体验设计观察使用借用的隔离 Web `127.0.0.1:50245`，Chromium 中文 1440×900。亲自从智能体目录进入创建、查看工作环境与个人助手弹窗，从模型列表进入编辑，访问任务空态。观察结果见 R1-W3。浏览器已关，无业务写入、无服务操作。基线只用于判断现有容器与增量，未观察新实现或原生运行效果。
- `apps/im-server/src/onboarding.ts:32–47,80–108` 过滤输入输出，经 `apps/node/src/node-command-handlers.ts:293` 到 `model-setup.ts:339–347,380–384,506–531`。旧实现按上游 ID 查内部名，引用保护在 `configuration.ts:772–821`。节点拥有映射、版本和串行写，IM 负责授权与镜像，客户端显示影响并收集决定，职责合适。保持内部名和允许显式映射可分别覆盖改 ID 与移除，无需另建运行时。
- M1–M4 骨架齐全，各自只有 .gitkeep。M1/M2 在 configuration.ts 分方法串行集成可行。原生依赖 M1 接口，任务和聊天依赖创建成功回调。实施前应按下列问题补全跨模块行为及其负责里程碑。录屏选择覆盖了补配与记任务，建议把共享模型编辑纳入确定的必录路径，见 R1-W4。

### 历史问题闭环

无，首轮。

### Issues

**R1-C1 · PA 删除工具缺少上下文审查和真实模型旅程。** design.md:15,32,56–63,83。CONFIRMED，`node_management.delete_acp_worker` 与设置页通过 `apps/im-server/src/personal-node-management.ts:305–310`、`node-control-helpers.ts:459–493` 到 `apps/node/src/worker-catalog-service.ts:570` 和同一 `configuration.ts:1077–1090`。新增显式后台占用拒绝会改变工具结果。当前 `packages/personal-assistant/assets/personal-skills/nano-node-management/SKILL.md:48–50` 和 `docs/specs/im/personal-agent.md:188–190` 只说明主引擎占用和最后一项。未知错误还会落到 502，复用主引擎错误会指导主人改错地方。明确可区分的占用反馈、IM 和本机桥接映射、随包指引与责任人。加入 agent-context-review 并把该路径纳入 product-journey-review。实施后从隔离真实 PA 私聊明确要求删除仅被后台占用的测试引擎，核对真实模型所见 Skill、工具结果后下一请求、用户答复和原配置保留，确保不擅自改助手。可控 HTTP 探针仅覆盖模型服务验证。

**R1-C2 · 既有广播不能使已运行助手更新主备模型。** design.md:37–40,61,82。`configuration.ts:393–428` 把内部名解析成上游 ID 存入 Agent 运行配置，保留原名改 ID 时 Agent 原配置指纹可不变。`runtime-partitions.ts:530–562` 和 `packages/dsh-integration/src/model-setup.ts:191–195` 更新服务及凭据，`worker-catalog-service.ts:632–636` 与 `packages/dsh-integration/src/index.ts:2012–2026` 更新目录与审核，均未据此重新应用主备路由。IM 的 `gateway-registration.ts:305–332` 失效目录，配置镜像另在重连或 `control-routes.ts:483–497` 主动 live 读取时收敛。设计需确定谁按候选配置重新投影受影响助手、如何使在途轮次保留原配置且后续轮次使用新 ID、应用失败和提交失败的处理，以及替换引用后如何触发镜像收敛和旧编辑拒绝。给 M1 明确退出证据，覆盖已存在会话保存后下一次真实调用、显式替换后不重连重读、失败可继续用原项。仅观察试答命中新 ID 不能证明原助手改用它。

**R1-W1 · 缺少可核对的 delta-spec。** design.md:65–68 仅列文件名，unit 无 `specs/`。依 `docs/specs/CONTRIBUTING.md` 补镜像增量，MODIFIED 保留完整同名 Requirement 及仍生效场景。例如 `gateway/agent-capabilities.md:571–596` 明确拒绝引用移除，`im/agents-nodes.md:962–965` 允许纯外部引擎在确认降级后移除末个 API。需区分有映射例外、显式审核锁定、自动审核与仅系统默认、无可替代目标、旧端拒绝，避免“全部有 usage 必须替换”反而堵住原有合法路径。同时补 ACP、PA 和前端受影响保证，保留 `web-chat-ux.md:1169–1173` 可见目标、权限与指针转发语义。无须将特定弹窗形式写成契约。

**R1-W2 · 后台占用的适用条件未闭合。** design.md:32,38–39。按 `gateway/agent-capabilities.md:1550`，Native 架构保留休眠的 worker_policy，切回 Super 时重新校验。`configuration.ts:455,777` 区分该状态，`agent-detail-page.tsx:2383` 在 Native 下隐藏编辑入口。若把所有显式策略算作占用，将阻止删除且无法在现有页面处理。明确生效与仅保留的策略各自如何预览、阻止或修正，跨模型、ACP、Web、iOS 和节点保持一致。建议沿用当前生效范围及切回校验，不要迫使用户切换执行架构才能处理休眠项。

**R1-W3 · 关键增量的交互决定缺少可复核依据。** design.md:31–33,42–44,83–85。基线中新建助手页“默认模型”同一行已有“备用 未设置”和“推理强度”，个人助手弹窗只有一列且底部已有隐私说明与提交。模型编辑是带固定底栏的独立长表单，8 个模型折叠展示。任务空态的“暂无可写会话”与标题、多步和提交在同一行。原文引用的旧示意和实物没有展示多模型影响与替代的阅读、确认顺序，也没有确定如何从任务经创建助手和补配逐层返回、取消到哪层、何时保留独立保存结果。请链接适用基线和已评审材料，补最小可观察的关键增量或复用可操作示意，写清上述层级、失败分支及原生返回语义，明确 M2/M3 创建成功与取消的交接。无需重做整套页面或制作 iOS HTML。

**R1-W4 · 验收前置未落实。** design.md:61–63,74–76。按 `docs/development/frontend-experience.md` 的实施验收前置，补上可复用的起停、构建、健康检查和平台驱动入口。当前借用栈有 3 个助手、8 个模型、无可写聊天，未配置个人助手。列明如何在隔离环境取得可控的共享主备 / 审核引用、仅后台占用的 ACP、真实 PA 身份和原生模拟器，以及验收后清理归属。共享编辑是原始痛点，明确构造可录制数据，避免“有真实共享配置时”这一条件使主路径漏验。

### Recommendations

无额外建议。

### Author Resolutions

- R1-C1 accepted，删除保护对 PA 共用路径有影响。调整为管理界面预检显式后台，不修改共用删除协议、节点命令与 PA 工具语义，见关键决策。主引擎强保护照旧。
- R1-C2 accepted，见提交与实际使用，补运行分区、镜像收敛、失败恢复与 M1 判据。
- R1-W1 accepted，补六个镜像 delta，保留最后 API 和转发权限。
- R1-W2 accepted，Native 休眠引用不阻塞，切回重验。
- R1-W3 accepted，补关键交互走查及 M2/M3 归属。
- R1-W4 accepted，补 Runbook、资源及必录路径。

## Round 2

### Metadata

- reviewer 为 Codex `/root/gate2`。target 为 `f8ffed2e7`、R2 冻结的 design.md、六份镜像 delta 与 M1–M4 骨架。
- review_mode 为 full，mode_reason 为新增完整 delta、调整共用删除命令的影响范围、跨包模型生效路径和里程碑职责，需要重新核对整条链路。
- started_at 为 2026-12-31T10:27:06+09:00，completed_at 为 2026-12-31T10:28:13+09:00，duration 为 67 秒。

### Verdict

**Approved — 0 CRITICAL / 0 WARNING**。仅通过设计。未运行新实现，未验收真实路由更新、平台界面或录屏。

### Coverage 与历史问题闭环

- **R1-C1 closed**。作者将显式后台预检限定于管理界面。复核 design.md:32,44,109 及 im/agents-nodes 增量，管理界面读取当前有权管理的助手，未读全或仍有生效占用就保留旧引擎，逐项移交后重读。R1 确认的 PA、节点和本机删除共用路径保持原语义，模型不可见这一步客户端预检，无新增工具或模型输入契约，当前范围无需 PA 工具专项。注意并发变更依旧沿用撤销与失效提示，界面预检不构成节点事务保护。该边界符合本单管理流程目标。
- **R1-C2 closed**。作者增加提交与实际使用及 M1 退出条件。复核 design.md:37–46,104 与 `apps/node/src/runtime-partitions.ts:530–558`、`packages/dsh-integration/src/index.ts:1327–1400`、`apps/im-server/src/control-routes.ts:483–497`、`control.ts:329–357`。配置投影由节点串行队列负责，DSH integration 承担分区内生效，IM 通过 live 读与既有镜像合并收敛。按解析后路由更新、重置备用粘性，保留在途快照或拒绝不安全切换，应用或落盘失败恢复分区、服务与凭据，提交后读取失败提示重读。这涵盖内部名未变而目标 ID 改变、显式迁移和旧页版本冲突。M1 要求同一会话下一请求、失败后原路由及无需重连的 IM 重读，足以区分独立试答与实际生效。
- **R1-W1 closed**。逐份按同名 Requirement 提取 canonical 全文并做差异比对，六份 delta 均保留原 Scenario。网关和 IM 对显式替代收窄旧拦截条件，保留无映射保护、最后 API 确认与原生目标权限。保留仅自动审核的末个 API 可在确认后移除这一反例，允许同页或子页完成补配。任务、PA、iOS 和转发的增量保持了草稿、身份和最终确认。
- **R1-W2 closed**。design.md:44 和 gateway/agent-capabilities 增量维持 Native 休眠策略，只有生效的 Super 策略进入后台占用，切回时重验。与 `configuration.ts:455,777` 及隐藏后台设置的 Native 界面一致。
- **R1-W3 closed**。首文档和实物基线未变，保留 R1 的 1440×900 观察。另在 Chromium 同视口独立打开引用的 feat-1207 原型，进入模型与助手页，切换标注、选中 Codex、切换零 API、重置并关闭。旧原型只作既有品牌选择层级参照。design.md:54–59 给出了主选与备用入口、单栏 PA 返回、多行替换与唯一主操作，以及从任务逐层退回、失败重试和取消的结果。M3 持有创建导航，M2 调整工作环境，M4 依据原生导航做对应验证。足以指导实施，新增能力的实际可用性和视觉密度仍由最终宽窄屏与模拟器验收。
- **R1-W4 closed**。design.md:71–78,89–107 增补隔离起停与健康入口、可控上游、共享主备和审核、拒绝样例、原生驱动及清理归属，必录在用编辑与补配、记任务。核对 `scripts/e2e-up.sh:125,453–456` 支持指定配置和 IM URL。主路径经真实客户端、IM、节点与运行时，受控目录适合补充后台占用分支。此处核对验收可执行性，未重启现场或试调用上游。

### Issues

无。

### Recommendations

**R2-R1**。M2 实施时同时核对 `src/IM/frontend/src/features/settings/nodes/node-detail-page.tsx:292–307` 的两个分支。本机 `desktop-local-node-detail-sections.tsx:468` 与远端 `node-runtime-settings-section.tsx:640` 有独立确认删除处理，可以在这两个既有提交点共用 UI 预检。iOS 当前 `NodeRuntimeSettingsView.swift:74–115` 是开放开关，按已有入口验收时应区分关闭和删除。

### Author Resolutions

R2 未发现需修订的实质问题。执行时两处删除入口共用预检，现有主选删除保护不变。
