# feat-942 · 设计审查

## Round 1

- reviewer: Codex /root/details_design（独立）；target: ad93f176f，基线 ceab9d12c
- review_mode: full；mode_reason: Gate 2 首审
- started_at: 2026-12-12T21:17:25+09:00；completed_at: 2026-12-12T21:17:54+09:00；duration: 29s（裁决整理）
- Verdict: Issues Found，0 CRITICAL / 2 WARNING

### Coverage 与证据

- `src/IM/frontend/src/app/router.tsx:129` 实际挂载 AgentProfilePage。`agent-profile-page.tsx:35` 起只为主人请求配置；`:106` 起限制工作入口为全局且非他人 PA，其他人的公开资料沿用联系人投影。共享导航负责展示，权限、历史执行定位和删除回执留在组装页，避免另造路由或查询。
- `agents-list-page.tsx:78`、`:98` 和 `agents-rail-desktop.tsx:41` 覆盖 PA、普通列表与默认跳转；`agent-detail-page.tsx:1146` 裸路径默认配置，`:1403`、`:2103` 有立即与确认两条路径。目录明确写 overview、保留旧链接可行。分组定位沿用同一表单和角色草稿，符合统一保存边界。
- frontend-experience-review / product-journey-review 设计模式：先看身份和用途、再聊天或管理、低频操作分组符合用户目标。用户要求完成再试用，可直接以真实界面判断，无需另做静态稿。M1 单组无并行冲突；1280/390 前后画面、实操和录屏适合检查层级与恢复。未见基线画面，不宣称视觉已通过；实施前应留可打开的原图，并在交接时给出隔离栈启动、健康检查、回收入口和主人/他人测试身份来源。共用 Web 不证明 Windows 真机体验。无工具、模型输入或生产迁移变更。

### Issues

- **R1-W1** `specs/im/agents-nodes.md:3`：MODIFIED 的目标正确，但用“规则保持不变”代替了 `docs/specs/im/agents-nodes.md:836` 原正文和两个场景。替换后会丢失工作区信息、最近活动排序、标题搜索、可读 mention、进入原聊天和加载/失败重试/空结果区分。保留原文和仍适用场景，追加目录入口场景即可。
- **R1-W2** `design.md` 架构第二项及 Runbook：主人修改配置后打开工作，`agent-profile-page.tsx:108` 隐藏并保留编辑页，但 `:112` 工作页另挂没有 onSelectAgent 的侧栏，`agents-rail-desktop.tsx:46` 直接跳转会卸载草稿。只改目的地无法覆盖 spec 的离开保护。明确该侧栏切换如何复用编辑页确认，加入“改名→工作→选另一助手→取消并返回检查草稿→确认放弃到新概览”；仅覆盖本次涉及的侧栏，无需全站拦截。

历史问题闭环：首轮无。Recommendations：无。

### Author Resolutions
- R1-W1 accepted，delta 恢复现有全部场景，新增目录场景。
- R1-W2 accepted，设计末节补充工作页复用选择保护、确认框可见性与回归路径。

## Round 2

- reviewer: Codex /root/details_design；target: ad93f176f + design.md 744968af6、delta b8444bc7e（工作区）
- review_mode: closure；mode_reason: 仅恢复契约并明确工作侧栏复用路径；retained_from: Round 1，权限、产品范围、M1 与平台未变。
- started_at: 2026-12-12T21:19:01+09:00；completed_at: 2026-12-12T21:19:06+09:00；duration: 5s
- Verdict: Approved，0 CRITICAL / 0 WARNING

### Coverage 与历史问题闭环

- R1-W1 — Author Resolution: accepted，恢复全部原场景。逐行比较 delta 第 3–14 行与 `docs/specs/im/agents-nodes.md:836` 起原要求、正文及两个场景一致，目录场景独立追加。closed。
- R1-W2 — Author Resolution: accepted，工作侧栏复用选择保护。`design.md:47` 明确连接已挂载编辑器的选择方法，沿用 `agent-detail-page.tsx:1403` 的保存中保护和草稿判定；将第 2096 行确认框移至隐藏容器外，未挂载编辑器的工作深链可直接切换。已列取消保留与确认放弃两条验收路径。closed。

Issues：无。Recommendations：无。本轮仅裁决设计，实际草稿交互由 M1 验证。
