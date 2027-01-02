# feat-1257 设计审查

## Round 1

- reviewer target 为 Codex /root/inspection_gate，独立审查 7ec885224 工作树中的 spec.md 与 design.md。
- review_mode 为 full。mode_reason 为首次审查，覆盖 S1–S4、累计交付与 M1 全部范围。
- started_at 2026-12-31T00:46:36+08:00，completed_at 2026-12-31T00:47:53+08:00，duration 77 秒。

### Verdict

**Approved**，0 CRITICAL / 0 WARNING。

### Coverage 与证据

- 用户约束与基线。git log 确认 7ec885224 的父提交为 #1049 的 f9e252024 和 develop 的 08aa15476。方案以这一组合提交为基础，只交付累计 PR，M1 保留话题时序及授权测试。审查时工作树为 detached HEAD，创建新分支和 PR 属于后续交付。其他同名工具按同角色、模式、开关比较并留清单，未扩大实际修复范围。
- 现状与架构。apps/node/src/runtime-hosts.ts:232 创建 CliMainRuntime，cli-main-runtime.ts:2537 组装 LocalCliWorkers，host-gateway.ts:450、1028 仅声明 worker_id 并转交 read。cli-worker-persistence.ts:196 只能返回名册和简报，cli-worker-work.ts:166 将消息保留为子事件，完整 detail 送入变更流。DSH 的 global-mode.ts:320 通过 inspector.ts 执行三层查看。dsh-integration 已依赖 cli-runtime，公共导出复用无 DSH 依赖的解析和分页，绑定及日志访问仍由各宿主管理。单独保留有限历史能独立于 Work 确认恢复，不引入 CLI 私有文件读取、第二套循环或部署迁移。
- Agent Context 设计检查。S1 可从 list 的 worker_id 转向 summary，未知用量不补零。S2 核查命令时用 read 的 activity 视图，依靠 item_id 和 next_text_offset 续读，常规回复沿用不轮询指导。S3 热冷都从同一根的事实取材，旧记录标明缺失。S4 在输出前校验归属，保留 Native 与子级隔离，凭据及图片过滤覆盖兼容参数，回报不新增权限。实施时需亲读真实模型工具声明、调用、返回及后续请求，核对追问用真实依据答复且未重跑任务。
- 契约与验收。gateway/global-agent.md:341 起已规定以上分层、归属、预算、重启及克制读取，agent-capabilities.md:1697 限定 Native。no spec delta 成立，存储策略不固化为新契约。M1 串行覆盖共享实现、两侧测试及清单，无并行冲突。产品旅程按隔离 IM → 真实 Codex 主模型 → 派工与追问 → IM 回答核实，结合 SQLite 重开、权限反例和 ACP 夹具。ACP 夹具只证明归一化分支。既有聊天文本入口与操作不变，模型工具选择及返回须通过轨迹判断，免原型、录屏合适。此轮仅审查方案，未作运行验收。

### 历史问题闭环

首轮，无历史问题。

### Issues

无。

### Recommendations

- R1-R1 建议把默认模型变更纳入冷读回归。cli-workers.ts:478–524 从 runtimeFingerprint 获取 resolvedModel，而 cli-worker-persistence.ts:106–132 只写 requestedModel。按 gateway/global-agent.md:589 保留实际模型及指定推理强度，重开 SQLite 后核对摘要，避免用新的默认配置推算旧值。

### Author Resolutions

- R1-R1 accepted。M1 按原契约核实解析模型和推理强度快照，覆盖配置变更后的重开查询。
