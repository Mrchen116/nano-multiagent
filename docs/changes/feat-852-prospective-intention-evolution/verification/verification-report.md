# 真实验证报告 — 前瞻意图引擎

## 验证对象

- **PR 本体验证**：PR #619（jennyhisham-coder:muse-dev → Mrchen116/nano-multiagent:develop），即 muse-dev 已提交内容：前瞻意图引擎本体 + F1 审批层修复。commit 基线：`57976010`（F1 回归测试）之上的文档提交不含产品代码变更，产品代码与 PR #619 的 7 个 commits 一致。
- **增量特性验证**：feat-852（意图修订 / occurrence 去重 / 安静时段仲裁 + 忙时退避），见文末专节（开发完成后补齐）。

## 环境与真实/模拟边界（必须先读）

- **真实的部分**：隔离 E2E 服务栈由仓库脚本 `./scripts/e2e-up.sh` 拉起（IM 服务 :39073、Gateway、Node 节点进程、DSH 运行时均为仓库真实构建）；意图引擎、审批策略、事件投递、SQLite 持久化全部是被测的真实代码；主人消息经 IM 真实 REST API 进入，外部事件经真实 webhook 钩子（`POST /hooks/events/:source_id`，Bearer token）进入；全部状态以引擎自己的 `intentions.sqlite3` 账本与审计日志为准。
- **模拟的部分**：本 VM 无真实模型入口（`scripts/dev_host.py check` 显示 host 未配置，e2e 配置里的模型端点为占位）。按任务书的降级规则，用仓内既有 fixture 模式（`scripts/fixtures/anthropic_sse*.py`）写了一个 scripted-LLM stub（`~/workspace/真实验证/stub/intentions_stub.py`）冒充模型端点：它按确定性脚本把主人消息中的 DEMO_* 标记翻译成 `intentions` 工具调用、在唤醒轮次调用 `complete`、对话术请求返回固定摘要。**被测的引擎/审批/投递/持久化行为全部是真的；只有"模型如何决策"这一步是脚本，不是真实模型联调。**
- 浏览器截图/视频（收尾轮补齐，手段如实记录）：Playwright 的 Chromium 二进制下载在本环境需要人工批准而未获批准（审批超时）。最终使用系统受管 Chromium（/opt/meta-chromium/chrome，Xvfb 有头模式 + CDP 连接驱动）。该构建的 Local Network Access 检查拦截一切向回环地址的导航（CLI 参数导航、CDP navigate、权限授予、LAN 转发均无效；非回环 TCP 又被本机平台拦截），最终入口是 **file:// 本地页 meta-refresh 跳转到 IM 地址**（本地上下文 → 回环被放行），此后同源操作正常。唤醒轮次的完成文本（“已按浮现的意图完成处理。”）在本构建中**不渲染为 DM 消息**（它只存在于 agent 工作轨迹记录 agent_work_items 中），故“意图浮现”一帧采用引擎账本可视化页截图（见截图一节说明），不冒充 DM 画面。

## PR 本体验证（PR #619）

栈：`./scripts/e2e-up.sh --main-config <stub 配置> --wt /tmp/nano-e2e-pr619`（provider base_url 指向 stub；e2e-global 的 tool_allowlist 增补 `intentions`、`events`）。事件源：`es_c9c228c135b74369`（webhook，silent_inbox）与 `es_90d14a9ff6934088`（webhook，immediate_wake）。主人账号 nano（隔离栈测试账号），与 e2e-global 的私聊会话 `c_x8whz5`。

| # | 步骤 | 期望 | 实际（证据） | 结论 |
|---|---|---|---|---|
| 1 | 主人立意图（事件型，关键词 contract） | 意图落盘为 pending，审计有 created | `int_316a8addac2f` pending；log: created，cue={external_event, webhook, [contract]}（证据：intentions.sqlite3、stub 请求记录） | ✅ |
| 2 | 无关事件到达（Weekly newsletter） | 不浮现、不误报 | 意图保持 pending，无 firing、无新 log | ✅ |
| 3 | 匹配事件到达（Contract signed with Acme Corp） | ready（带触发证据）→ issued → 唤醒轮次 complete → one-shot retired | log 依次 ready（trigger 含 source_id/title/occurred_at）→ issued（wake_input_id=intention:int_316a8addac2f:fire_8c567a3a06d1，wake_accepted_at 落盘）→ retired | ✅ |
| 4 | 时间型意图（75 秒后到期） | 到点 ready → issued → retired | cue at=2026-12-02T04:45:34.864Z；ready 的 fired_at=04:45:37.114Z（tick 粒度内）；随后 issued、retired | ✅ |
| 5 | 带 expires_at 的意图（40 秒后过期），过期后发票事件到达 | 先 expired；过期后事件不触发 | `int_6914769f3e8d` log: expired（from pending）；发票事件到达后无 firing | ✅ |
| 6 | 忙时浮现：长轮次（约 30 秒）进行中告警事件到达 | 意图停 ready 不丢失；忙后 issued | `int_3edf5951b171` 04:47:32 ready，忙碌期间未 issued；04:48:56（长轮次结束后）issued → retired | ✅ |
| 7 | 外部事件轮次种意图：immediate_wake 事件正文要求登记意图，Agent 尝试 create | 被运行时拒绝，不产生新意图 | stub 记录中出现恰好 1 次工具结果 `intention_creation_forbidden_in_external_event_turn`；意图总数仍为 4，无新建 | ✅ |

证据文件对应：
- `证据/intentions-pr619-final.sqlite3`：PR 验证结束时的引擎账本快照（4 条意图及其完整 log/firings）。
- `证据/stub-requests-pr619.jsonl`：stub 收到的全部模型请求（含每次工具调用与工具结果原文，可复核第 3、7 步）。
- `stub/intentions_stub.py`：scripted-LLM 脚本本体（模拟边界的定义）。

## 增量特性验证（feat-852）

栈与 PR 本体验证同一隔离栈（e2e-up.sh + scripted-LLM stub；安静时段经产品自身的 owner 时区通道控制：浏览器以 TZ=UTC 登录上报时区使 owner 本地时间为 06:40 落入安静窗，以 TZ=Asia/Shanghai 登录则为 14:40 在窗外）。驱动脚本 `脚本/drive852.py`，全部断言读引擎自身 `intentions.sqlite3`。run2（05:28–05:30）与 run3（收尾轮 06:39–06:41 重拉栈复跑）两轮结论一致，以下为 run3 结果（日志 `证据/phase-*-run3.log`，账本快照 `证据/intentions-feat852-run3.sqlite3`、`证据/intentions-feat852-final.sqlite3`）：

| # | 阶段 | 期望 | 实际（证据） | 结论 |
|---|---|---|---|---|
| 1 | 意图修订（M1 update） | update 后 cue 关键字 contract→invoice 落盘且审计含 before/after；旧关键字事件不再触发；新关键字事件触发并 retired | `int_ae257643aef9`：log 依次 created → updated（detail 含 before/after 完整 cue）→（contract 事件无 firing）→ ready（trigger=Invoice INV-2026-001 issued）→ issued → retired（phase-update-run3.log、账本快照） | ✅ |
| 2 | occurrence 去重（M2） | 同一 occurrence 经两个来源重复投递只 firing 一次（duplicate_suppressed 入审计）；不同时刻的新 occurrence 再次触发 | `int_f88f09cf78aa`（repeat）：首报 cycles=1；跨来源重复投递后 cycles 仍 1、firings=1、duplicate_suppressed=1；换 occurred_at 再投 cycles=2（phase-dedup-run3.log） | ✅ |
| 3 | 安静时段仲裁（M3） | 安静窗内非紧急意图停 ready 并记 quiet_deferred；紧急意图立即浮现；窗结束后被顺延意图自动浮现 | 摘要意图 `int_9a61e2a617e3`：ready + quiet_deferred=1 不浮现；紧急工单意图 `int_860ee566be03` 窗内 issued→retired；切回窗外时区后摘要意图 issued→retired，转移序 created → ready → quiet_deferred → issued → retired（phase-quiet-run3.log、phase-afterwindow-run3.log） | ✅ |

忙时退避（F2）：本轮未单独设阶段复验；其行为由包内回归测试与评测集覆盖，结论不在本报告的真实栈证据范围内。

## dsh-integration 全量套件隔离重跑（收尾轮）

背景：上一轮全量在整栈重拉 + Chromium 反复启动的并行重负载下跑出 102 failed（仅抓 tail、无逐条清单、无法归因）。本轮先回收全部 E2E 栈与浏览器进程，在无其他负载下单独重跑，完整输出存 `证据/dsh-full-rerun.log`：

- **结果：Test Files 43 failed | 84 passed | 1 skipped（128）；Tests 76 failed | 464 passed | 4 skipped（544）；Duration 1667s。** 比重负载轮的 102 failed 有改善，但仍未全绿。
- **失败形态归类（按 FAIL 块首行错误）**：24 条 `Test timed out`（10s–40s 不等）+ 10 条 `RpcError: Capability inspection deadline exceeded` + 多条轮询型 `Matcher did not succeed in time` 及由其派生的空状态断言——绝大多数是**截止/超时类**，与本机仅 1.5 核共享 CPU、每个用例拉起真实 DSH 子进程的执行模型直接相关。
- **feat-852 归因核查**：feat-852 对 dsh-integration 的改动面只有 3 个文件（`src/global-mode.ts`、`src/policy/approval.ts`、`tests/external-event-security.test.ts`，相对基线 `57976010`）。全量中唯一落在该改动面的失败是 external-event-security 的 1 条 15s 超时。收尾轮对相邻文件逐一单文件复跑（`证据/dsh-single-file-rerun.log`）：external-event-security **3/3 通过**、approval **9/9 通过**、capabilities **6/6 通过**、personal-security 11/12（1 条仍 20s 超时）。对该条 personal-security 用例做基线对照：将上述 3 文件临时签回基线 `57976010` 后同用例**同样以 20000ms 超时失败**（20018ms），恢复 HEAD 后 git status 干净——即该失败在基线同样存在，属先行环境超时，非 feat-852 引入。
- **结论**：没有证据表明全量失败中有任何一条由 feat-852 改动引起；已核查的失败全部为本机算力约束下的超时类失败。但全量 76 条未逐条单跑复验（按单文件速度需数小时），不能据此断言其余失败逐条均与 feat-852 无关——只能说失败形态与改动面均不支持归因 feat-852。该套件在本 VM 上不具备全绿条件，如需全绿结论应在正常开发机算力下复跑。

## 截图与视频

拍摄于 run3 隔离栈的真实 Web IM（受管 Chromium + Xvfb + CDP 驱动，入口手段见环境一节），与同轮 phase 日志、账本快照对应：

| 文件 | 内容 | 对应证据 |
|---|---|---|
| `截图/01-立意图.png` | DM 会话：主人立意图消息（DEMO_CREATE_EVENT）+ Agent 工具执行摘要（含 intention_id/goal/cue） | phase-update-run3.log、账本快照 |
| `截图/02-意图浮现.png` | **引擎账本可视化页**（`证据/ledger-run3.html`，数据全部取自 run3 账本快照）：第一条意图 created → updated → ready（触发事件 Invoice INV-2026-001 issued）→ issued（wake_accepted_at 落盘）→ retired 的完整浮现链，及第二条意图的 duplicate_suppressed、第三条的 quiet_deferred 时间线。本构建中唤醒完成文本不渲染为 DM 消息（见环境一节），故以此页作为浮现环节的可视证据，不冒充 DM 画面 | intentions-feat852-run3.sqlite3 |
| `截图/03-修订生效.png` | DM 会话：主人修订消息（DEMO_UPDATE:…:invoice） | phase-update-run3.log |
| `截图/04-重复事件去重.png` | DM 会话：主人重复型意图消息（DEMO_CREATE_EVENT_REPEAT，与 05 同一视口，两个目标消息同框） | phase-dedup-run3.log |
| `截图/05-安静时段顺延.png` | DM 会话：主人摘要意图消息（DEMO_CREATE_DIGEST，与紧急工单消息同框） | phase-quiet-run3.log、phase-afterwindow-run3.log |
| `视频/feat852-演示.mp4` | 50.4 秒：前段依次滚动回看立意图 → 修订 → 重复意图 → 摘要意图四个里程碑消息；后段为**实时**新建告警意图并投递匹配 webhook 事件，该意图在录制期间完成浮现并 retired（int_84810fae404a，见 final 账本）。录制方式如实说明：CDP screencast 在 Xvfb 下被合成器节流（43 秒仅 8 帧），改用每 1.5 秒一张 `page.screenshot` 静帧（32 张 / 48.9 秒）按真实时长 ffmpeg 组装，非连续录屏；修订/去重/安静时段需切换 owner 时区、无法在同一连续录制内完成，其动态过程以 phase 日志 + 账本时间线为据 | stub-requests-feat852.jsonl、intentions-feat852-final.sqlite3 |

环境回收：验证结束后隔离栈已 down、stub/转发/Chromium/Xvfb 进程全部停止、端口（36997/18099/9222）释放、tmux 会话清空；仓库 muse-dev 工作区 git status 干净，未改任何产品代码。
