# bugfix-946 设计审查

## Round 1

### Metadata

- reviewer: Codex /root/catalog_design，独立审查
- target: codex/bugfix-946-catalog-model-fields @ 3c65ebc8a，incident.md 与 design.md，含尚未交付的 689a98c4a
- review_mode: full
- mode_reason: lite 因前缀误判、主动重选及原生端复现升级为 Full，首次审查完整设计。
- started_at: 2026-12-13T04:39:30+09:00
- completed_at: 2026-12-13T04:41:09+09:00
- duration: 0:01:39

### Verdict

Issues Found — 1 CRITICAL / 1 WARNING

### Coverage 与证据

- 用户要求逐项处理扫描结果。对照 refactor-945 的 M1-presence/progress.md 与 incident 的 20 条处置，模型四处组装中 name → display_name 合理，问题在后续更换 ID 时沿用旧值。其余项已有消费者判断，本轮未重跑横向测试。已合入的 #726 不在本轮改动范围。
- Web 的 app/router.tsx:129、models-page.tsx:28 与 onboarding-page.tsx:279 进入同一 ModelServicesPanel。model-service-editor.tsx:468–502 区分首次接入选择与日常可编辑框。model-select.tsx:146、176、197、239 的键入与显式选择最终都只传字符串。事件来源应在合流前区分，键盘 Enter 确认候选与点击同属显式选择。首版的等 ID 短路不能表达同项重选。
- 首轮证据目录 catalog-optional-fields/{before,after}/log 证明仅有 vision-pro 的目录下，手填 text-mini 后转发由携带四个旧值变为仅有 ID。独立现场 catalog-g1-review-54v0qtfj/probe.mts 则把 text-mini 也放入目录。before/log 与 after/log 记录同项重选由恢复 Vision Pro 变为保留 Team model，继而逐字输入 text-mini-private 后由携带 Text Mini 变为仅剩 ID。after/draft.png 上名称与两项上限为空、图片未勾选，无法从开关外观区分明确的仅文本覆盖与字段缺失，须结合请求观察。这两套数据都应保留，不能把第一套的旧录屏视为修正后证据。
- iOS 由 SettingsNodesView.swift:161 进入 ModelServicesView.swift:515–575，ID 直接绑定，菜单整行替换并保留 editorID。ModelServiceModels.swift:367–387、503–518 编码并提交。ios-payload.log 中 text-mini 携带 Vision Pro、256000、16384 及图片能力，支持修正草稿来源。其证据只到编码层。
- 设计的单次输入快照、逐字段比较及显式选择重填能覆盖三项发现。既有数据与默认值相等时按继承处理的限制已说明。Web model-services-panel.tsx:265–273 会展开行属性，临时状态须留在请求之外。IM onboarding.ts:101 转发，apps/node/src/model-setup.ts:249–263 消费字段，节点无法反推来源。复用两端原转换与提交路径、无需新增传输字段或迁移是合适的边界。
- 对照 agents-nodes.md:907–920、ios-client.md:265–267，修复沿用原入口、验证保存和失败保稿，未改变自定义服务与推理能力约定。no spec delta 合理，替换为其他能保留相同输入结果的状态管理方式也满足要求。无新视觉布局或待裁定原型，无随包 Skill、模型可读信息或部署迁移变更。共享 Desktop 页面无需重复整套实测。单个 M1 覆盖两端，未见并行冲突，审查与退出证据缺口见下。

### 历史问题闭环

首次设计审查，无历史设计 issue。lite G1 三项发现已纳入设计，实施后仍须按修订版验证。

### Issues

- **R1-C1 · CRITICAL** — design.md:42–48、54–62 只选 change-code-review。用户可见目标横跨实际设置页、IM 和转给节点的请求，G1 却没有 product-journey-review 的独立判断。现有 compare.mts 只有单目录项，无法触发中间命中或同项重选。按 change-design-reviewer 的跨组件旅程要求，在原 G1 合并该能力，写明如何在最终构建上从页面操作至核对转发，复用两组受控目录、保存原始证据并允许 reviewer 独立复核。受控节点可作为观察终点，无需厂商调用或生产写入。
- **R1-W1 · WARNING** — design.md:27–29、39、46–48、56、62 定义了键入与主动选择两种交互，并将平台一致列为验收目标，但未选 frontend-experience-review。原生端有独立的连续输入状态与菜单分支，仅检查编码与代码绑定无法判断输入后界面是否丢失覆盖、菜单能否恢复。按前端体验的验证平台与深度，在原 G1 补上该能力与有限的原生连续操作观察，例如模拟器实际编辑一行后重新选择，结合 Codable 测试判断。Web 可复用同次旅程画面，明确最终前后录屏覆盖的用户操作。无需双端复制全部矩阵或新增原型。

### Recommendations

无额外建议。

### Author Resolutions

- R1-C1 accepted。G1 加入 product-journey-review，Runbook 和 M1 明确两套目录和实际 IM 转发的独立观察。
- R1-W1 accepted。G1 加入 frontend-experience-review，补充 Web 两组录屏、原生专用模拟器手填与菜单操作、保存字段。无新增界面方向。

## Round 2

### Metadata

- reviewer: Codex /root/catalog_design，独立复审
- target: codex/bugfix-946-catalog-model-fields @ 443e2cbfd
- review_mode: closure
- mode_reason: 与 3c65ebc8a 对比仅修订 G1、原生端验证、录屏及 M1 对应证据，未改变需求、交互决定、协议、实现边界或里程碑分工。
- started_at: 2026-12-13T04:41:55+09:00
- completed_at: 2026-12-13T04:42:18+09:00
- duration: 0:00:23

### Verdict

Approved — 0 CRITICAL / 0 WARNING

### Coverage 与历史问题闭环

retained_from: Round 1。现状、设计决定、契约和职责判断仍适用，本轮核查 Author Resolutions 及验收计划。以下为设计闭环，实际产品结果留在 G1 判断。

- **R1-C1 · closed** — 作者接受并纳入 product-journey-review。design.md:46、56–58、64 明确独立审查人观察页面、IM 到受控节点的字段。核对仓外 compare.mts 与 prefix.mts:57–87，两组目录分别支持单项离开、带覆盖值的同项重选与逐字经过另一项。计划保存版本、驱动及请求，节点输入边界足以判断字段是否串入。
- **R1-W1 · closed** — 作者接受并纳入 frontend-experience-review。design.md:39、46–48、58、64 要求 Web 两组同路径原速前后对照，专用模拟器从原生模型服务入口手填、重选、再手填保存。原生画面、转发记录与编码用例分工明确，可以区分未勾选和缺字段，补足单靠编码测试无法证明的绑定行为。

### Issues

无。

### Recommendations

无。

### Author Resolutions

R2 无新问题，按双端修复与审查安排推进。
