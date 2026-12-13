# feat-935 审查与交付记录

总评：Approved。已实现本人明确同意后的第一版使用统计，统计失败不阻塞业务；所选独立代码、产品旅程与前端体验审查均收口。

## 范围与版本

- validated_at: `da7ce683f`
- executed_base: `d88e1b3202c899818dcf5af59def2253b293f450`
- 分支：`codex/feat-935-product-usage-telemetry`；用户指定 PR base：`preview/desktop-solo-all-phases`。
- 受审代码含 Web、IM、共享契约、Desktop 发行与 iOS；后续 canonical 文档、归档和新增公开 product-contracts 导入登记不改变运行行为。
- 未部署、未自动合并；主仓既有修改未动。

## 独立审查

| 能力 | 执行者 | 判断 | 决定性证据 |
|---|---|---|---|
| change-code-review / corrected-delta | `/root/usage_code_review` | pass | 首轮与复审实际发现已关闭；最终 `da6dbce6f..da7ce683f` 返回 Approved / aligned，无存活 finding。独立 SQLite/worker 探针核对去重、代际、公开首响、失败类别、大数值和公平发送 |
| product-journey-review | `/root/usage_journey_review` | pass | 真实 Web 操作、实际模型聊天、503 与正常补传；独立读取 Desktop 宿主及最终 iOS xcresult，最终 Approved |
| frontend-experience-review | `/root/usage_journey_review` | pass | 1100×760 / 390×844 真实界面与原生截图：主要操作未被同意项抢占，范围、接收方、失败与未观测状态可辨识 |

首轮真实问题及闭环：

- 饱和队列可能丢暂停指令：专用 suspend 控制不占普通事件配额，真实 worker＋本地接收端回归证明暂停后不再发。
- 跨代晚到结果和 owner/initiator 混淆：从发起/开始保留原授权，完成时核当前代际；本人请求成功不依赖 Agent owner 同意，工具和子执行也不跨代。
- 普通执行与通知混算：使用正式执行结果和稳定 run_id；取消、失败类别与消息投递分开，模型切换提示不算新执行，Global 首响只认公开发布。
- 内网 HTTP 无 randomUUID：复用既有安全随机 UUID 生成器。
- 版本/平台、活跃去重、大数值和公平补传：发行版本归一化、节点正式安装信息、分钟桶并集、汇总独立数值范围、sent_at 排序。
- iOS 开启失败重试方向与跨账号暂停：保留原选择，按账号重置门控，Session 原子核对预期账号和冻结令牌；最终真实代理日志为开启拒绝→开启成功→关闭成功。

## Scenario 验收

| spec Scenario | 判断 | 证据与边界 |
|---|---|---|
| 首次使用与拒绝 | pass | 独立用户 journey935review 默认未勾选，仍可进入配置与聊天 |
| 同意与升级 | pass | 新用户默认关闭、明确开启后刷新保留；缺记录默认关闭及无历史回填由存储/API 测试覆盖 |
| 撤回与接收方变更 | pass | Web/native 撤回刷新、outbox 清空；接收方变化使旧授权失效的真实 SQLite 重开测试 |
| 关闭设置保存失败 | pass | 只读目录导致真实 SQLite 写入失败，本次暂停且返回未保存；恢复权限后重试成功。网络失败文案不声称远端已关闭 |
| 独立个人使用 | pass | 独立 Rust 宿主和受管 solo IM 无远端登录，明确发行接收方，同意后接收端见真实统计 |
| 团队与内网分发 | pass | 本人权限、独立用户及不同渠道记录，发行 URL/私网开关/令牌测试，LAN UUID 回归；无企业生产操作 |
| 断网、慢网与不可用接收方 | pass | 真实 POST 503 期间模型对话 9.0s 完成，无统计弹窗；恢复后正常节奏入站；短超时、后台线程及认证隔离的代码/针对性验证 |
| 存储异常与长期失败 | pass | 实际不可写目录、worker 退出和队列饱和测试；硬容量/保留期与丢弃策略独立代码核对 |
| 管理员看板 | pass | 真实数据、空筛选、宽窄屏、非管理员拒绝；无权限读取业务的统计凭据测试 |
| 诚实口径与最小数据 | pass | 真实一次成功对应 1 请求/1 完成/7578ms；失败恢复后累计 2 完成/16582ms；成熟留存、当前快照、跨平台分钟桶及私密字段测试 |
| 固定类别偏好与主动反馈 | pass | 固定白名单投影、真实主动反馈入站、不附带对话；自定义内容未进入投影的测试 |

## 验证记录

- Node 24.22.1；`pnpm build` 基线通过，受影响产品契约/PA/IM 重建通过，workspace typecheck 通过。
- 后端授权、缓存、传输、指标与普通 Agent 回归：最终 `/tmp/feat935-final-quality-tests.log`，43 passed；此前相关 onboarding / download 回归 31 passed。
- Web 新增/回归：统计 9、账号 7、引导 33 均通过；最终前端 build 通过。原始 `/tmp/feat935-web-fixes-tests.log`、`/tmp/feat935-web-final-build.log`。
- Desktop：发行 Python 8、Rust 配置 4 与 boot 版本注入 1 通过；真实 Rust 宿主原始 `/tmp/feat935-desktop-runtime/verification.json`、`receiver-summary.json`、`revoked.json`。
- iOS：最终门控/实际 Session/IMClient 切账号/401 回归 5/5，`/tmp/feat935-ios-bound-tests.xcresult`；最终受控失败真实 UI 1/1，`/tmp/feat935-ios-bound-retry-journey.xcresult`；代理 `/tmp/feat935-runtime/ios-retry.log` 最后三条为 true(503)、true(200)、false(200)。
- 架构依赖、契约库存、生成契约、文档与归档检查按最终交付提交执行；新入口仅增加既有公开 product-contracts exports 的明确登记，不放宽 DSH 边界。
- PR CI 收尾：修正依赖登记换行格式；Windows 安装包检查暴露目标分支已有更新测试仍写死 shell protocol 3，而当前 Windows 为 6。仅将该夹具改为引用既有 `DESKTOP_SHELL_PROTOCOL` 常量，本地 publication 回归 4 passed / 1 Windows-only skipped（`/tmp/feat935-ci-publication-local.log`），不改运行时或已验收交互。
- 全量 CI 另暴露目标分支重构遗留夹具：CLI onEnd 缺少已有 usage 参数，Desktop mock 指向迁移前重导出，MCP 子进程启动了重导出文件，聊天卡片把完整输出断言在摘要，ready CLI 引导假定仍停留连接页。冻结 `08189f64a` 仅对齐这些测试的现有契约；先复现 `/tmp/feat935-ci-local-worker-before.log`，后端 27 passed `/tmp/feat935-ci-fixtures-after.log`、前端 13 passed `/tmp/feat935-ci-web-fixture.log`、架构测试 `/tmp/feat935-ci-fixture-architecture.log`。不改产品实现、不删除安全或原始结果断言。
- CI 增量独立审查在 `08189f64a` 返回 Changes Requested：publication 夹具缺少当前 layout 检查需要的 fastify/sharp，先前通过借用了宿主模块，不能作为隔离通过证据。`139182076` 在出版测试归档内补齐最小模块，不改生产原生依赖 smoke；Node 24.22.1 + `env -u NODE_PATH node node_modules/vitest/vitest.mjs run apps/node/tests/desktop-update-publication.test.ts` 得 4 passed / 1 Windows-only skipped，`/tmp/feat935-ci-publication-isolated.log` 为替代证据。
- 同一独立代码审查者对 `139182076` closure 返回 **Approved** 并关闭上述 finding；亲自无 NODE_PATH 复跑 4 passed / 1 skipped，确认生产校验及并发、锁、损坏恢复断言未放宽。其余 CI 测试增量沿用其独立通过结论，既有运行时与产品旅程证据继续有效。
- 首轮隔离栈能力探测出现 7s 超时；保留 `/tmp/feat935-runtime/gateway-initial.log`，未扩大本任务修复。重新建立完整隔离栈后就绪，真实聊天及接收证据成立。

## 原始旅程产物

- `/tmp/feat935-journey-review.mp4`：真实首次选择、同意、反馈与撤回，116.4s。
- `/tmp/feat935-fault-journey-review.mp4`：接收端 503 时真实模型聊天，34.72s。
- `/tmp/feat935-review-*.png`：独立 Web 宽窄屏/状态截图。
- `/tmp/feat935-ios-bound-retry-shots/`：最终原生默认关闭、保存失败、重试成功、撤回四张截图。
- `/tmp/feat935-runtime/chat-result.json`：实际单线程回复；receiver 及 sender SQLite 中对应 revision 13→22 正常补传，未调用内部 flush。

## 边界

iOS 是模拟器；账号切换是实际 Session/IMClient 配合受控 HTTP transport 的回归，不冒充双账号 UI 端到端。Desktop 验证实际 Rust 个人宿主与受管 IM，不声称 DMG 安装验收；Windows 无真机观察，共享实现与打包参数已核对，Windows 编译由 PR CI 验证。未宣称精确真人数、零资源消耗、全量无损统计或用户满意度；所有统计只代表获准且成功上报的样本。

## 流程收口

| 项目 | 判断 | 说明 |
|---|---|---|
| Gate 2 | pass | Round 2 Approved，0 CRITICAL / 0 WARNING |
| 代码与契约 | pass | 独立最终 Approved / aligned |
| 产品旅程与体验 | pass | 独立最终 Approved，必要观察已闭环 |
| canonical 与归档 | aligned | 已将用户保证归并至 IM area 文档，详细口径仅在 usage-telemetry 维护 |

开放问题：无。

交付保留开发 worktree 供 PR 审查；已回收本轮源 IM/Node、接收端、故障代理和专用模拟器；停止后统计快照保留于 `/tmp/feat935-evidence/sender-usage.sqlite` 与 `receiver-usage.sqlite`，关键录屏另复制到本聊天 visualizations/feat935。临时构建缓存待本轮 CI 完成回收，owner 为本任务。不自动合并或部署。

## PR 反馈修订验收

先前默认关闭的截图与旅程描述仅对应旧版。增量 85df19b9d..f1b4fb328 独立代码与体验复核 Approved。实际引导组件使用受控数据，桌面布局 1100×760 与窄屏 390×844 均检查预选、详情、取消及明确确认。欢迎页无复选框。取消后普通创建没有授权 PATCH；确认后模拟授权 503，个人助手创建 POST 仍发出。账号设置折叠详情，保存失败可重试。此次预览未重复验证创建落库。前端相关 62 项通过，独立复跑 17 项通过。仅 Web/Desktop 引导和账号设置变更，iOS 仍按实际选择显示。

后续按用户要求将创建按钮固定为“创建个人助手”，替代上文的双重动作文案。预勾选保留，用户即使未主动操作复选框，点击创建也会提交开启请求。取消勾选后不提交。真实组件受控预览复核 1100×760 与 390×844 的展开、切换与创建，相关测试 55 项及前端类型检查通过。

## 同步 preview a7445c067

合并提交 c513da03c，原 PR 5417536f4。原统计接口夹具 8 项因缺少邀请失败，改用所有者初始化与真实邀请。新版有效成员、团队管理角色、前台活跃时团队状态及私聊提交事件对齐。独立代码复核 Approved，临时 SQLite 验证新事件 3 条、回执 1 条，重放均不增加，历史终态仍刷新回执且不计统计。独立后端 45 项、前端 17 项与生成检查通过。作者验证后端 36+53 项、前端 63 项、Python 24 项、工作区与 Web 构建、生成契约、接口库存、文档、归档及平台一致性通过。此次未在本地重跑 iOS 模拟器或原生桌面安装。

## 业务复核修正验收

基线 a7445c067，修正前 829eb3e52，冻结 c1b381fb1，隐私复验 1a09b48ac。原私聊探针复跑使用真实 IM、HTTP 与 WebSocket，受控节点依次发送 Inbox 完整读取、公开回复、成功和失败终态。首次成功 1，执行完成 1、失败 1，未回复对照不算首次成功。三名成员同意后停用一人，重启实际 IM，正常定时器 30.8 秒后向本地 HTTP 接收端发送 1 批、2 名有效成员，停用人待发 0。官网以受控 GitHub 发布清单验证 IM 302 目标和计数，私网实测文件起始与续传，未访问生产。看板 1100/390 宽度使用真实组件与受控汇总验证，模型配置另列。旧阶段截图不再代表本次口径。

- 证据 /tmp/935sync-biz2.log 37 项，/tmp/935sync-biz-other.log 11 项，/tmp/935sync-biz-ui.log 20 项。初次并发红测还出现超时，串行复跑通过。IM、Web 构建、类型、文档、平台、归档、接口库存通过。
- 独立审查 c1b381fb1 Changes Requested：停用未授权者会写一条关闭记录。红测 /tmp/935sync-inactive-red.log。改用只清除既有授权的 revoke 后 /tmp/935sync-biz-revoke.log 21 项通过（包含前述重跑）。独立 1a09b48ac closure Approved，接收端未授权成员停用前后记录均为零，已授权成员 consent/outgoing/seen 均清空。另验证三人在途批次中断后只重传余下两人，仍保持冷却。
- 最终自动发送 /tmp/935sync-biz-team-final.log，原私聊探针 /tmp/935sync-biz-after.log。测试服务与浏览器已回收，原生平台本轮未做真机验证。

## 安装与团队增量验收

本次沿用 feat-935 和 PR #715，基线 a7445c067，增量起点 508b384ff。设计 Gate 2 Round 5 Approved。受审实现 2b3f15d45，接口和分母修正 db5f64b78，发送隔离 71240d156。未改生产配置，无数据库部署迁移。

- 真实 macOS debug 无界面宿主、受管 IM 和独立远端 IM，隔离 HOME，Gateway 已停用。启动未选择、拒绝跨重启、接受、重新开启换 ID、更换接收方、只读目录保活撤回、重试均核验。仅保存地址不新增。进入远端后为 2 个，切回本机并移除远端后，当前 1、累计 2、近七天 2、切换 2，远端未自动授予账号权限。证据 /tmp/feat935-host-evidence 下 real.log、switch.log、usage、all、ignored，Rust 70 项加单独运行 3 项，桌面契约 3 项。Windows 无真机复验。
- Chromium 与真实宿主、IM 及回环接收验证选择、设置开启与撤回。真实浏览器看板通过 HTTP 重放本次 Rust 生成的匿名安装快照，真实 IM 首次 1 人，两个邀请注册后成员 3，新增与成功加入 2。390 宽度无横向溢出。/tmp/935sync-host-centered.log、/tmp/935sync-dash-v2.log。录屏首次脚本未先操作已有接入选择层，补齐后跑通，后续协议变化重录并居中设置。模型连接和受邀双路径用真实组件、受控接口验证，并非真实模型或公网邀请联调。
- 独立 product-journey-review / frontend-experience-review 对 2b3f15d45 和 db5f64b78 closure 均 Approved。宽 1180/420 下模型连接失败和跳过未提交，成功和拒绝只提交一次，已决定或无接收方均无二次提示。独立实操只读目录暂停与重试、团队开关持久化及筛选。真实接口加入 5 次本机执行后账号、留存分母为零，再加一个账号两日样本后 D1/D7 均 1/1。证据 /tmp/935-reviewer-ui 下 browser.log、extra/extra.log、real.log、switch.log、closure/review.log。
- 独立代码复核发现本机助手执行进入账号分母、旧客户端严格解码拒绝扩展字段。db5f64b78 将本机执行限于用量和执行指标，扩展字段由新版显式请求。旧版接收端拒绝新字段影响混合批次的回归先红 /tmp/935-legacy-red.log，71240d156 改为两批各自退避，共用 50 条预算。最终 /tmp/935sync-fix2.log 26 项通过，503 为预期写盘失败案例。
- Web 首轮 96 项及协议后相关 65 项、生产构建、IM 类型与构建、接口库存、生成校验、文档/平台/归档通过。证据 /tmp/935-install-tests.log、/tmp/935sync-fix1web.log、/tmp/935sync-fix1types.log、/tmp/935sync-fix-expanded.log、/tmp/935sync-docs3.log。未重复本次不涉及的模型联调与 iOS 真机流程。
- 独立 change-code-review 最终裁决 Approved，corrected-delta aligned，3 项已关闭。508b384ff 的 iOS validator 实测旧投影通过。真实 worker 对旧版校验器分两批，账号 200、本机执行 422，互不阻塞。
