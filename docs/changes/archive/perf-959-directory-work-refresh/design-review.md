# 通讯录与助手工作页刷新设计审查

## Round 1

- reviewer: Codex 独立审查者 design959
- target: codex/perf-959-directory-work-refresh@7a3f7a1b9，motivation.md@f57c5fca5，基线 de5964070
- review_mode: full
- mode_reason: 首轮 Gate 2，覆盖完整方案、现状和用户目标。
- started_at: 2026-12-13T19:57:20+09:00
- completed_at: 2026-12-13T19:59:23+09:00
- duration: 123s

### Verdict

Approved · 0 CRITICAL / 0 WARNING

### Coverage 与证据

- **成本和选择**。核对隔离记录 before.log 与 apps/im-server/baseline.mjs。5 / 300 助手打开时 1 / 7 次 HTTP、15 / 619 次 SQL，输入 Agent 2 另读 7 / 40 次 HTTP、105 / 4090 次 SQL。32 项派工在 20 事件后及隐藏时各读 5 次 HTTP、136 次 SQL，末项 w32 的更新可独立观测。空闲 10.1 秒 PA 两次请求，快照累计写入从 1 到 3。对应首文档预算，有明确的重复工作；单样本不推算崩溃风险。
- **通讯录**。Web router.tsx:102-103 → ChatWorkspacePage:697、2404 → NewChatModal:19，完整账号键与逐词查询都通过 contacts-api.ts:35 追完游标。IM messaging.ts:1561 → contacts.ts:192 按授权投影后匹配，im-contacts.ts 已包含匹配字段。共享纯条件放 product-contracts、服务端独占授权和健康脱敏分工成立。完整数据可即时筛选，缺页仍可查服务端。App.tsx:17、use-membership-cache.ts:68-126、contact-updates.ts:31-65 及 providers.tsx:66-97 已提供恢复、撤权、取消旧读取、切号清理。按人目录及纯提及查询有独立路径，批读放在 visible 过滤后并跳过 namesOnly 可保留边界。
- **PA 和设备**。chat-workspace-page.tsx:468-540、690-702 已区分快照回填、有效响应、连续失败和节点更新。保留真实请求及状态事件，结构共享配合在线结果标记可排除重复写入，并保留 chat-list-cache.ts 的账号代次校验。无需涉及消息、回执、列表写入、任务图、后台重连或执行侧。
- **派工**。agent-profile-page.tsx:134、agent-detail-page.tsx:1694 共用 AgentWorkPanel。agent-work-panel.tsx:364-395 对可见定时器和普通事件处理不同，agent-work-api.ts:53 已有覆盖在途读取的就绪刷新。agent-work-delegation.tsx:72-92 的无限查询传递 until 和 after_session，服务端 work.ts:715-724 允许 24 项，work-summaries.ts:193-245 基于候选分页并补祖先。8 + 24 能覆盖样本，保留已加载页校准、失权隐藏及可见时及时重读，避免只刷新第一页。无需新增状态协议。
- **契约与交付**。核对 docs/specs/im 下 web-chat-ux.md:622-624、1033，auth-tenancy.md:156-183，agent-work.md:359-371 及 personal-agent.md、agents-nodes.md 的当前状态契约。无页大小或缓存写入频次承诺，no spec delta 成立。其他批量大小若同样达标且不损害体验也符合验收。无迁移、模型输入或工具语义变化。无新增布局与交互取舍，免原型合理。
- **M1 与专项**。单一实施组无并行写入冲突。G1 已覆盖代码、性能及真实产品旅程，隔离登录 Chromium 与真实 IM 验证搜索选择、翻页并录屏，手动恢复与受控突发、权限和资源对照互补。Web 与 Desktop 复用查询层，未修改原生分发。应区分共享代码证据、宿主实测及受控事件。该轮仅评估设计，不宣称实施后性能或体验已通过。

### 历史问题闭环

首轮，无历史问题。

### Issues

无。

### Recommendations

- R1-R1 建议将“节点一次读取成本固定”限定为当前单节点探针。baseline.mjs 未挂载 ctx.updates，实际 control-routes.ts:138-151 会逐节点调用 node-updates.ts:46 的 view，读取绑定、安装和更新记录。不影响本轮保持轮询及事件时效的决定。
- R1-R2 复测时标明 resourceUsage 为探针所在 Node 进程，RSS 是采样时点，fsRead/fsWrite 均为零不能推导磁盘无写入。PA 写入独立计数，建议与恢复时的末项可见时间一起保留。

### Author Resolutions

- R1-R1 accepted。限定 design 的单节点表述，真实 control-routes 的 updates.view 另测。保留轮询与事件决定，属事实说明修订，无实施边界变化，Gate 2 retained。
- R1-R2 accepted。报告分列 Node 进程与浏览器写入，附进程磁盘字节差，不推算系统物理写入。
