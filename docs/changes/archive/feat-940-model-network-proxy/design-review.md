# 模型 API 网络代理引导设计审查

## Round 1

### Metadata

- reviewer: Codex /root/design_review（独立设计审查）
- target: feat-940-model-network-proxy @ 9528522e4，基线 origin/preview/desktop-solo-all-phases @ 346275498
- review_mode: full
- mode_reason: 首轮，覆盖 spec、design、增量契约和 M1-proxy 骨架
- started_at: 2026-12-12T16:32:23+09:00
- completed_at: 2026-12-12T16:34:18+09:00
- duration: 115 s

### Verdict

Approved · 0 CRITICAL / 0 WARNING

### Coverage 与证据

- **入口和错误分流**。核对 `src/IM/frontend/src/features/onboarding/onboarding-page.tsx` 的 API 入口与外置主按钮、`features/settings/models/models-page.tsx` 的节点选择和两处按 node_id 挂载的 ModelServicesPanel。其 `handleDiscover` 将结构化错误转成文字，验证路径保留 operation.error。方案在两条路径仅按 network_unreachable 引导，符合 `apps/node/src/model-setup.ts` 的 discover 与验证职责，也避免将鉴权、额度或一般请求失败误归因于代理。
- **用户草稿和恢复**。OnboardingPage 的 bindingTarget、rawStep 以及 ModelsPage 的列表首项回退均可能导致重挂载。设计要求在代理操作引发的短暂离线中保留原节点、步骤与编辑树，覆盖这两个风险。面板现有 revision 比对和 needsReview 还承担未知写入保护，保留冲突、仅解除本次短暂离线的影响是必要约束。以同一节点的新 setup status 确认可重试，用户主动验证后才判断模型连通。无需把模型密钥转入弹窗、URL 或持久化。
- **架构与权限**。核对 `desktop/desktop-api.ts`、`desktop/desktop-local-computer-card.tsx`、`apps/desktop/src/host_server.rs` 的 local_node_caller、change_local_node、handle_local_config 及 `apps/node/src/local-admin.ts` 的 inspect/config。宿主按工作区串行，节点按 owner 校验、检查在途任务和处理回滚。表单只负责选中节点匹配、展示和用户确认，复用既有桥。完整配置写入前重读并保留无关字段，处理 active_tasks_running 竞争；设计已说明两次调用间的并发边界。网页及非托管节点只指路，符合 NodesPage 仅 Desktop 挂载本机卡片的实际条件。现有 `packages/product-contracts/src/desktop-local.ts` 的地址校验只要求 HTTP(S) 与主机名，因此设计单列的凭据限制有实际必要。
- **frontend-experience-review（设计）**。独立查看 `~/.cache/nano-evidence/journeys/feat-940/before-{first,daily}[-small].png` 四张整页。首次上方已有两排切换控件，页脚紫色主按钮清晰。日常小窗首屏刚到密钥说明，密钥标签右侧仍有空白。把次要动作放在该行能在两页保持同一阅读位置，不增加卡片或占用页脚。标题带电脑名、错误就近处理、同窗说明重启与任务影响，符合 Web IM 原则。已有页面与局部示意足以确定增量，独立整页原型收益有限。设计判断通过，改后实际排版、滚动与焦点归还留待实页验收。
- **product-journey-review（设计）**。Runbook 的 Web 指路和受控桌面上下文下的真实共享页面，串接隔离 local-admin、IM、Gateway 与回环测试代理。对照 `/tmp/crewden-940/ui.py` 的桥接方式和宿主 config 后重新 inspect 的返回语义。持续录制首次失败到重试、核对重启和代理请求，再看日常新增及编辑、两种窗口和异常恢复，可以区分保存与实际连通。此次修改限共享 WebView，受控启动上下文仅能证明共享界面与隔离节点链路，不能证明原生宿主鉴权、Windows 真机或安装包表现。此轮未执行实施验收。
- **契约与交付**。`docs/specs/im/agents-nodes.md` 已承载首次与日常 API 管理，ADDED 增量与本机高级设置、原有密钥和冲突要求相容，允许等价入口实现。单一 M1-proxy 涵盖两入口、共享组件和测试，无并行交叉。五端矩阵、录屏与截图范围覆盖改动。无新模型可见能力、安装交付或一次性迁移。

### 历史问题闭环

首轮，无历史问题。

### Issues

无。

### Recommendations

- R1-R1：指路时可直接用「头像 → 节点 → 本机节点 → 高级运行设置」。`app/shell/user-menu.tsx` 使用的 `shell.userMenu.nodes` 和页面标题 `computers.title` 在中文均为「节点」，与设计里的泛称「节点管理」略有差别。

### Author Resolutions

- R1-R1 accepted。核对 user-menu.tsx 与 zh.json，指路采用「头像 → 节点 → 本机节点 → 高级运行设置」。
