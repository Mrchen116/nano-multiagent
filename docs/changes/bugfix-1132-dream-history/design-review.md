## Round 1

- reviewer: Codex /root/design（独立）
- target: eb6595429，incident.md、design.md
- review_mode: full
- mode_reason: 首轮 Gate 2，跨 IM、PA、Desktop 和 Web。
- started_at: 2026-12-23T19:38:43+09:00
- completed_at: 2026-12-23T19:39:36+09:00
- duration: 0:00:53
- Verdict: Issues Found，2 CRITICAL / 0 WARNING

### Coverage

- 对照 agent-work.md 105–110、303，incident 已覆盖双向切换、CLI 409、DSH 回看、角色与普通 Worker。沿用当前契约、无需 delta。M1 将历史范围限制在同节点同 Agent 的退役替换链，按 seq 合并后截页，符合 work-summaries.ts:76–99 和 node-work-store.ts:1066 的排序边界。复用既有授权，在 trajectory.ts:73、215 共享执行判定合理，Desktop host_server/trajectory.rs:46 起已透传冲突。无需调整 WebSocket 或 DSH。
- M2 在 agent-work-panel.tsx:536、sidebar-agent-work-view.tsx:1898 逐行控制原有按钮，主轨迹保持独立，未新增需对齐的视觉决定，无需原型。计划覆盖 product-journey-review、前端观察和录屏，真实浏览器混合记录与查看器可验证 Web，Windows 实机由调度方负责。无模型输入变化。这里只评设计，未执行产品验收。
- M1 与 M2 依赖同一历史投影，适合按序实施。尚缺以下实际数据路径。无历史问题。

### Issues

- R1-C1 CRITICAL — design.md M1「无迁移」与 M2 在线读取。knowledge.ts:53 直接写 session_linked，再写子执行 turn_started。node-work-store.ts:249–258 仅在 child 已有时更新，缺行会直接返回，与 IM work-records.ts:499–513 注册子会话不同。节点 combined 在 :1069 内连接子会话，仅扩父范围会漏掉只有 link 的历史，新增 runtime 也不会补回旧行。请明确如何用可信既有关系恢复可读历史、如何投影新 link，及确无证据时的权限边界。用真实事件顺序、不预注册子会话的旧库和重启后在线查询验证，避免仅构造齐全的 sessions。
- R1-C2 CRITICAL — design.md M2「含 Desktop 本机」未闭合本机链路。local-node-service.ts:129–145 的 snapshot 请求 inline/full，未选 combined。sidebar-agent-work-stream.ts:924–940 本机翻页传 beforeTurn，只有 IM 分支使用 before_seq。仅改 combined 和行字段时本机仍无 Dreaming，若只改首屏会混用游标。请明确本机首屏、续页与明细如何一致取得混合数据，保留普通子会话单独分页，并将 local_direct 路径的跨页和详情加入验证，确认实际走该路径。无需为此更换现有 UI。

### Recommendations

无。

### Author Resolutions
- R1-C1 accepted，补充旧投影与仅 link 的重启回归。
- R1-C2 accepted，补充 IPC 与主续页、普通子页区分，更新矩阵。

## Round 2

- reviewer: Codex /root/design（独立）
- target: 958829c44
- review_mode: delta
- mode_reason: 补充节点旧库投影和桌面 IPC 可选游标，未改变用户目标、里程碑和授权范围。
- started_at: 2026-12-23T19:40:16+09:00
- completed_at: 2026-12-23T19:40:33+09:00
- duration: 0:00:17

### Coverage 与历史问题闭环

- R1-C1 closed。Author Resolution 接受并补充 link 回归。inbox.ts:1758–1771 可从同 root journal 取得已存链接。修订明确在节点投影创建新子行，旧库只凭同父可信维护链接和现存主、子 turn 补行，无证据不重建。与 node-work-store.ts:249、1069 的缺行条件对应，安排无预注册重启测试。无人工部署步骤。
- R1-C2 closed。Author Resolution 接受并区分 IPC 主子分页。核对 desktop-work-stream.ts:136、host_server/work.rs:233、local-bridge.ts:678–690 与 local-node-service.ts:129，修订覆盖 beforeSeq 逐层转发及首屏和续页 combined。node-work-store.ts:1075 原先固定 summary，修订要求 full 保留明细与长条目拼接，普通子页仍走 beforeTurn。本机首屏、续页、详情和转发均纳入验证，两桌面端 native-sync 与实际变更一致。
- retained_from: Round 1。IM 历史范围、运行时判定、角色与 Worker、现有按钮复用、产品旅程与录屏安排无实质变化，沿用前轮证据。未进行实现验收。

### Verdict

Approved，0 CRITICAL / 0 WARNING。

### Issues

无。

### Recommendations

无。
