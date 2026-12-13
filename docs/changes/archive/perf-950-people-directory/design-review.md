# perf-950 同事目录设计审查

## Round 1

### Metadata

- reviewer target 为独立设计审查者 `/root/perf950_design`，基线 `02da0c287`，方案 `a8556ac92`。
- review_mode 为 full。mode_reason 为首次审查，覆盖设计、需求、契约与 M1。
- started_at 2026-12-13T07:07:00+09:00，completed_at 2026-12-13T07:08:11+09:00，duration 71s。

### Verdict

Issues Found，0 CRITICAL / 2 WARNING。

### Coverage 与证据

- 原话关注请求放大，并明确同事只需看到归属。核读本机 `~/.cache/nano-evidence/journeys/bugfix-949/traffic/` 的两份脚本和原始日志。60 人首批返回 50 人 100 助手，多取一人用于分页判断，411 次读取含 102 次健康查询。120 次发布共 22080 次读取，浏览器收到 120 帧，期间无额外 HTTP。30/60 人重连分别为 5285/21365 次读取。四字符间隔 130ms 触发四次查询。计数针对包围的同步方法，发布不含健康写入。设计分别治理目录、搜索、重连和广播，保留访问复核及既有消费者，范围与证据相符。
- 核对实际组装 `apps/im-server/src/server.ts:343-344,513`、`messaging.ts:1553-1555` 与 `contacts.ts:80-123`。按真人游标取候选，过滤获准助手再做 Unicode 匹配可保留未浏览结果和隐藏范围。`packages/product-contracts/src/im-contacts.ts` 的状态和健康字段可省略，限定 `im-chat-http.ts:164-177` 中 listPeople 的投影不会要求普通联系人改约。原生 Swift 中该路由只见生成契约。
- `gateway.ts:211-245,403-415,484-518` 的节点变化、单次发布、逐接收者健康裁剪和重连均是实际热点。IM 用 `identity.ts:164-177,208-221` 的项目关系及协作规则批量判定，继续由 Gateway 校验连接，复用 `agent-health.ts:119` 起的健康投影。应分别保留本人回放、同事异常回放和实时恢复帧。按事件取事实能避免权限缓存失效，未增加协议、节点职责或模型输入，无迁移。
- 前端设计核看同一证据目录上级的 `web-final/initial.png`（1366×820）。Chris 名下的 Planner 以缩进、姓名和箭头表达归属与资料入口，黄点仅叠加在头像角落。沿用现有布局、移除状态点即可，无须新原型。`people-directory-page.tsx` 的 PA 按钮、专业助手链接及真人私聊各自独立。`use-membership-cache.ts:69-120` 可分开处理恢复与状态，`contact-updates.ts` 仍负责撤权和重读。
- M1 单组覆盖共享接口和两端调用，无并行冲突。G1 选用真实浏览器连续旅程、画面录屏、SQL 对照及权限反例，适合判定搜索、归属、详情和其他入口保真。共享 Web 可代表本次展示改动，无模型或安装载体变化。本轮仅审查方案及基线证据，未验收候选实现。
- delta 保留较早主消息场景及首批、翻页、未浏览结果、空闲刷新约束。合并输入的约定允许用不同的延时或调度实现，未把具体的 250ms 固化为长期契约。另一条适用范围冲突见 R1-W1。

### 历史问题闭环

首轮，无历史问题。

### Issues

- **R1-W1**　`specs/im/web-chat-ux.md:3-11` 仅修改目录条款。`docs/specs/im/web-chat-ux.md:990-992` 的异常状态点 Requirement 仍明确要求「联系人/同事入口」显示三态。按现有增量归并后，对同一页面会有相反的验收要求。请把该 Requirement 也纳入 MODIFIED，明确一级 `/people` 例外，保留聊天联系人、选择器、设置及原有两个 Scenario。
- **R1-W2**　`design.md:62-64` 未给出候选构建、启动、健康检查和回收的可复查入口（见 `docs/development/frontend-experience.md:25`）。现有 `traffic/measure.mts:10,78` 与 `small.mts:10,75` 固定加载旧版 `web-final/dist`，并等待 120/60 个黄点。直接复用会混测旧前端或在正确移除黄点后超时，无法继续验证重连和搜索。请在 runbook 标明基线位置、候选产物与隔离运行命令或等效脚本入口，改以收到预期状态帧作为发布完成条件，独立检查同事无点、无状态触发的请求和其他入口状态。禁止读健康表的断言也需覆盖 JOIN，原脚本第 32 行仅统计特定单行查询。

### Recommendations

无额外建议。

### Author Resolutions

- R1-W1 accepted。增量覆盖聊天三态 Requirement，明确一级同事目录例外并保留原场景。
- R1-W2 accepted。Runbook 补充独立构建、回放、就绪、SQL 检查和回收入口。候选脚本等待帧并单独核对界面和请求。

## Round 2

### Metadata

- reviewer target 为独立设计审查者 `/root/perf950_design`，复审 `90f4e9ae6`。
- review_mode 为 closure。mode_reason 为仅澄清现有状态点条款的适用范围与验收方法。对比 `a8556ac92`，用户目标、架构、接口与 M1 未变，沿用 Round 1 的对应证据。
- started_at 2026-12-13T07:08:55+09:00，completed_at 2026-12-13T07:09:19+09:00，duration 24s。

### Verdict

Approved，0 CRITICAL / 0 WARNING。

### Coverage 与历史问题闭环

- **R1-W1，closed**。Author Resolution 接受并补齐异常状态 Requirement。核对 `specs/im/web-chat-ux.md:13-27`，仅一级 `/people` 排除状态点，保留聊天内联系人、选择器及设置页。两个 Scenario 与 `docs/specs/im/web-chat-ux.md:994` 起逐行对比无差异。
- **R1-W2，closed**。Author Resolution 接受并更新 Runbook 与候选脚本。核对 `design.md:64-66` 和本机 `~/.cache/nano-evidence/journeys/perf-950/`。对比旧脚本，`measure.mts`、`small.mts` 均加载候选目录下的 dist，收到 120/60 帧后另查目录请求与所有状态点，继续记录重连与搜索。三个脚本均有临时库回收，`node --check` 通过，仓根可加载 tsx。目录 SQL 禁读 nodes 和 agent_health（含 JOIN）已明确交给 M1 测试，不使用基线脚本的单行查询匹配作证明。此处通过的是验收方案，尚未运行候选产品。

### Issues

无。

### Recommendations

- **R2-R1**　`people.mts:7` 需要相对目录参数。复用候选构建时可直接运行 `node --import tsx "$E/people.mts" .`，对应 `$E/dist`。

### Author Resolutions

R2 无新问题。实际回放以脚本参数指向同一构建的证据子目录。
