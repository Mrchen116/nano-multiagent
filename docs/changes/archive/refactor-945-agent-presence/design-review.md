# refactor-945 设计审查

## Round 1

- reviewer: Codex /root/design_review，独立设计审查
- target: develop e41423940，motivation 37cf3a5f3，design e41423940
- review_mode: full
- mode_reason: 首轮核查完整设计、当前生产入口与防遗漏目标
- started_at: 2026-12-13T03:50:06+09:00
- completed_at: 2026-12-13T03:52:25+09:00
- duration: 139s

### Verdict

Issues Found — 0 CRITICAL / 1 WARNING

### Coverage 与证据

- **现状与约束**。IM 的 `apps/im-server/src/contacts.ts:51-55` 按查看者提供健康摘要。 `packages/product-contracts/src/im-chat-http.ts:163-173,186` 允许连接与健康缺失。Web `features/chat/contacts-api.ts` 按协议解码，`features/settings/agents/public-agents.ts:4-13` 首次丢失健康。以下前端路径相对 `src/IM/frontend/src/`。
- **实际组装**。`app/router.tsx:104` → `agents-list-page.tsx:22,76` 用 listPublicAgents，`agent-create-page.tsx:466,968` 和 `agent-detail-page.tsx:1424,2037` → `agents-rail-desktop.tsx:23-25,72` 用 select，二者共用投影但查询键不同。均经 `agent-lifecycle.tsx:154-158` 到 `agent-row.tsx:7-18`。现有三秒轮询让两条链路都能从后续响应取新值。设置 WS 消费者更新的是 settings/agents 等键，不能用它的单测证明两视图恢复。按设计分别留在页面观察自动更新，保留缓存边界合理。
- **职责与数据流**。设置行统一要求 node_status、health，PA 尚无目录行时显式未知，保留设备回退。联系人直传和其他来源必传健康参数可复用 `packages/product-contracts/src/agent-health.ts:199-207`，不改变设备离线优先级、授权裁剪或 WS 缺省/清空区别。无需跨包新机制。核查 13 处生产调用及相邻消费，发现两个绕过点，见 R1-W1。全仓初筛计数沿用设计记录，未作为人工确证缺陷数。
- **验收与契约**。`docs/specs/im/web-chat-ux.md:968-975` 已覆盖设置与聊天三态、横幅和配对头像。允许其他等价投影实现，no spec delta 合理。单个 M1 无并行冲突，无数据迁移。Web 内恢复现有显示，未改交互、模型输入、安装载体或跨进程流程，无需新增原型。以受控 HTTP 和真实页面录制两条自动恢复路径，可证明前端行为，不能证明真实节点上报。G1 独立核对基线和候选原始响应与画面。CI 入口在 `scripts/ci_change_scope.py:429-431`、`.github/workflows/ci.yml:376-394`，严格 TS 包含 src，行为测试可拦固定空值。此轮未验收实现或运行远端 CI。

### 历史问题闭环

首轮，无历史问题。

### Issues

**R1-W1 — 完整业务对象仍允许静默省略影响异常显示的字段**（design.md:27-33,66）。本轮核实的是可复现的防护缺口，现行生产赋值正确。

1. `features/chat/components/message-pane.tsx:1183-1205,1348` 组装完整横幅输入。`agent-health-ui.tsx:8-24` 的 BannerAgentHealth.health 可选，删掉 result.push 中的 health 仍合法，在线异常时横幅连同管理入口消失。该路径不调用头像判断函数。
2. `features/chat/chat-workspace-page.tsx:2387-2393` 映射新群选择器行，`components/new-group-modal.tsx:7-19,119` 的 status 可选。去掉整个 status 赋值时共享函数也随之消失，选择器不显示 Agent 状态点。只收紧函数参数拦不住这种遗漏。

用前端 TypeScript Compiler API 读取 tsconfig.app.json，通过内存 CompilerHost 依次对照原文、删上述两处赋值、删赋值并收紧消费者字段。三组仅查两段生产调用位置诊断，前两组均无诊断，第三组依次报 TS2345 缺 health、TS2322 缺 status。未写源码，未将局部诊断等同全量编译。

请在同一 M1 明确上述完整消费输入如何阻止漏交，并把两处删除反例纳入验证。可要求字段存在且显式表达合法空态，也可消除重组。保留人类联系人无状态、无健康记录和补丁缺席等合法情况。无需改变任何共用判断或缓存策略。

### Recommendations

无。

### Author Resolutions

- R1-W1 accepted。已核对两个组件的输入和生产组装点，当前传值正确但均可删除。design 的关键决策和 M1 加入横幅必传 health、新群 Agent 必传 status、删除反例与人类无状态对照。无协议或交互变化。

## Round 2

- reviewer: Codex /root/design_review，独立设计复审
- target: develop fb12e9112，motivation 37cf3a5f3，design fb12e9112
- review_mode: delta
- mode_reason: R1-W1 涉及两个前端内部消费契约及其反例，M1 范围、依赖、产品要求和共享协议未变。复核新增约束、生产组装点与退出条件。
- started_at: 2026-12-13T03:52:55+09:00
- completed_at: 2026-12-13T03:53:15+09:00
- duration: 20s
- retained_from: Round 1。e41423940..fb12e9112 仅变更设计和审查记录，保留 R1 对两处设置入口、共享判定、缓存与补丁边界、平台、录屏、CI 接线及 no spec delta 的证据和判断。

### Verdict

Approved — 0 CRITICAL / 0 WARNING

### Coverage 与证据

核对 design.md:33,67 与实际代码。横幅在 message-pane.tsx:1183-1205 组装后由 agent-health-ui.tsx:8-24 按在线及异常筛选。无联系人或顶栏无记录的情况可明确归为 null。新群选择器在 chat-workspace-page.tsx:2387-2393 区分 Agent 和人类，new-group-modal.tsx:7-19,119 消费状态。要求 Agent 行交出三态值仍可保留人类无状态。两个约束均能在原消费类型和组装点实现，无需修改服务端、判断规则或事件语义。

### 历史问题闭环

**R1-W1 — closed**。Author Resolutions 接受两处遗漏风险。设计已纳入横幅必传 health、新群 Agent 必传 status、分别从上述生产组装点删除字段应出现编译错误、合法空态应继续通过。M1 已覆盖两项契约与反例。R1 内存对照支持方案可行，最终代码的编译和回归结果留待 M1 实证。

### Issues

无。

### Recommendations

无。

### Author Resolutions

R2 无新问题。已核实范围与生产调用一致，按受审版本进入实施。
