# feat-1255 评测设计审查

## Round 1

- reviewer: Codex /root/gi_design（独立审查）
- target: feat-1255-global-behavior/spec.md、design.md，评测设计
- review_mode: full
- mode_reason: 首轮，核对需求、两端实际入口、判定依据及 M1 交付范围。
- started_at: 2026-12-30T01:01:29+08:00
- completed_at: 2026-12-30T01:02:05+08:00
- duration: 36s
- Verdict: Approved（0 CRITICAL / 0 WARNING）

### Coverage 与证据

- 现状与版本。核对 git diff e5c7f5e80..a1e0cedf8，产品差异集中于 Global 交互指导、根和话题执行者的接线及 nano-ongoing-work。evals/agent_coordination/start.sh:24-43 取 DSH 文本构造变体，无法覆盖这组变化。分别运行原版产品、在 evals 下独立保存控制材料合理，复用现有产品入口及 evals/README.md 的默认配置、版本账本和报告约定，无需新运行时。
- Agent Context 设计审查。B 版 DSH 从 agent-config.ts:383 进入 global-mode.ts:196，Codex 从 cli-main-runtime.ts:2632 进入 prompt-builder.ts:101。两者均按模式和委派条件组合指导。核对 global-interaction.ts、cli-workers.ts:582、local-workers/manager.ts:220，话题执行者也承担公开沟通。新身份和独立工作区隔离旧上下文，真实请求可检查角色、当轮工具、已确认或静默要求以及更正后下一步。实施时须读代表性原始请求和动作，含实际触发的话题交接。
- 用户约束与旅程。spec 的十二类自然请求按两版本、两引擎、两模式首轮共 96 个样本，固定 gpt-6.2-sol high。公开会话、实质动作、后续输入、投递回执和业务文件可共同判断首响与结果。按格保留失败与差异，未触发的交接不能当作已验证，合成错误材料只证明对该材料的判断。设计允许复跑和通用修复后同题复测，未解决退化按 spec 阻止提 PR。
- 契约与反例。对照 docs/specs/gateway/global-agent.md:262-291，轻量操作可以一步完成，静默任务可以只交付文件，Native 可以自行组织复核。按任务规模、授权和实际证据判断，不把固定措辞或指定 Worker 作为通用成功条件。既有保证不变，no spec delta 成立。自动评测没有新增客户端交互或部署迁移，无原型、录屏及迁移提示词需求。
- M1 单组无并行冲突。真实模型请求与公开结果分别支持 Context 和旅程审查。此结论限于评测方案，未判定产品是否退化。若后续提出改变现有契约或扩展运行时的修复，应先复核设计范围。

### 历史问题闭环

首轮，无历史问题。

### Issues

无。

### Recommendations

- R1-R1 冻结语料时一并记录每题的预告适用条件、后续消息触发点和关键差异复跑次数，避免在看到结果后调整判法。实质工作前告知只适用于需预告的任务。
