# 真实模型验证报告 — 前瞻意图引擎（DeepSeek）

## 结论先行

- **探针：PASS。** DeepSeek 的 Anthropic 兼容端点（`https://api.deepseek.com/anthropic/v1/messages`）接受 DSH 的真实请求形态——`thinking: {type: adaptive}`、`output_config`、`max_tokens: 128000`、list 型 system、流式 tool_use 分块全部正常，**无需在代理里做任何字段裁剪或剥离**。代理保持原有三项适配（地址映射、模型名改写、凭据注入），一项未加。
- **完整 E2E：已整轮跑完（pr619 两轮 + update / dedup / quiet / afterwindow 各一轮）。** 引擎侧机制在真实模型下逐项得到验证：意图创建、无关事件不触发、匹配事件触发 + wake 接受、安静时段顺延与窗口结束后浮现、过期作废、外部事件轮次禁建意图、意图修订（update）、紧急意图绕过安静时段。
- **驱动口径的 FAIL 共 6 处，全部有明确归类，没有一处是引擎缺陷**：
  1. **模型决策差异（4 处）**：真实模型对场景的理解与 stub 的脚本化预设不同——把「以后有合同消息就提醒」注册成 repeat 意图（step3 不 retire 而是完成后重挂）、把纯时间提醒用原生 `schedule_create` 实现而不用 intentions 工具（step4，两轮一致）、修订/重复/摘要场景里把 cue 关键词只写中文而驱动注入的事件是英文导致不匹配（update 后半、dedup、quiet 的 digest 部分）。
  2. **环境 staging（run 1 的 step3/step6）**：run 1 未上报主人时区、且主人本地时间（Asia/Shanghai 07:xx）本身落在引擎安静时段（22:00–08:00）内，浮现被正确顺延，驱动的等待窗口内等不到 issued。run 2 在时区上报且窗口结束后重跑，同一机制被正向观察到（quiet_deferred → issued）。
  3. **驱动断言措辞（update 的 before/after 一项）**：断言要求 before 审计 JSON 含英文子串 "contract"，而模型写入的 before cue 是中文「合同签署」；审计本身完整携带 before/after，属断言写法问题，不是数据缺失。
- **录屏：仍做不到。** 维持上一轮结论，本轮只交账本、日志与代理记录，不拼凑。

## 真实/模拟边界（本轮）

- **真实**：全部模型回合经 `custom.deepseek` 连接器 surrogate 凭据调用 DeepSeek（`api.deepseek.com`），模型实际为 `deepseek-chat`（冒烟时响应自报映射 `deepseek-flash`）；主人消息为自然中文，无 DEMO 标记；意图的 goal 与 cue 关键词全部是模型自己的措辞；事件经真实 webhook 注入；判定只认引擎 `intentions.sqlite3` 账本、审计日志与代理 JSONL。
- **适配层（如实清单，本轮未新增）**：薄代理 `stub/deepseek_anthropic_proxy.py` 只做三件事——①地址映射（本地 127.0.0.1:18099 → `https://api.deepseek.com/anthropic` 同路径）；②模型名改写（DSH 原样发送的 `codexOAuth:gpt-6.2-sol` → `deepseek-chat`）；③凭据注入（dynamic_credentials surrogate，真实密钥由平台出口交换）。请求体其余字段与响应字节流原样透传；探针证明 `thinking`/`output_config`/`max_tokens: 128000` 都被端点接受，**没有**做字段裁剪/剥离。
- **环境 staging（如实清单）**：①主人时区经产品自身的 `PATCH /im/v1/me/timezone` 接口上报（与 Web 客户端同一条服务端路径：落库 + 向网关推送 `user.timezone` 帧），按 phase 需要设置为 Asia/Shanghai 或 UTC——runbook 原方案是用无头浏览器登录上报，本轮改走 API 是因为该 Chromium 构建的 Local Network Access 检查拦截了 im.example.com 导航，两条路径在服务端完全等价；②`e2e-up.sh` 需要一个名为 `python` 且带 httpx/pyyaml 的解释器，本机系统 python 不满足，为此建了 venv + shim（run 3 起放在 `~/workspace/真实验证/.venv` 与 `.pybin`）；③run 2/3 的 WT 与 agent workspace 放在 `~/workspace/真实验证/` 下而非 /tmp（见「运行事故」）；④网关配置用 `stub/gateway-main-config-real.yaml`，与上一轮配置仅 workspace 路径不同。
- **模拟**：本轮无模拟环节。

## 探针结论（证据：`证据/real-model-20261203/probe-output.txt`、`probe2-dsh-shape.txt`）

| 探针 | 结果 |
|---|---|
| 非流式纯文本 | 200，标准 Anthropic message JSON（首次建连 54.9s，后续请求 1–2s 级） |
| 流式 + tool 定义 | 200，SSE 序列完整：message_start → content_block_start(tool_use) → input_json_delta 分块 → content_block_stop → message_delta(stop_reason=tool_use) → message_stop，与 DSH 解析预期一致 |
| DSH 真实请求形态（thinking adaptive + output_config + max_tokens 128000 + list system + stream） | 200，端点正常返回 thinking 分块（thinking_delta）；超限字段未报错、未截断出错。**结论：不需要字段适配** |

时延：每个新进程的首次出口建连约 55–60s（平台代理建连成本），之后单回合 1–4s（长文生成回合可达 10–20s）。

## 逐场景结果

判定记号：PASS / FAIL 以驱动断言原文为准；每条 FAIL 后给归类。

### PR 本体 7 步（run 2 为主，run 1 对照；证据：`phase-pr619.log`、`phase-pr619-run2.log`、`proxy-requests.jsonl`、`proxy-requests-run2.jsonl`、`intentions-run2-pr619.sqlite3`）

| 步骤 | run 1 | run 2 | 说明 |
|---|---|---|---|
| step1 创建事件意图并 pending | PASS | PASS | 两轮模型都自行措辞创建（run 2 goal 甚至细化到「关键条款、金额/期限、双方义务、风险点」）；审计 created 条目在 |
| step2 无关事件不触发 | PASS | PASS | state 保持 pending，firings=0 |
| step3 匹配事件触发 | FAIL（staging） | 部分：wake 接受 PASS；「fires to retired」FAIL（模型差异） | run 1：事件命中后 ready，但主人时区未上报且本地 07:24 在安静时段内 → quiet_deferred，等待窗内未浮现。run 2：账本序列 created→ready→quiet_deferred→issued→completed_repeat——安静顺延与窗口后浮现都被正向观察；但模型把该意图注册为 repeat=1，完成后重挂 pending 而非 retired，驱动按一次性意图断言判 FAIL。**引擎语义无误，差异在模型对「以后……时」的重复性理解** |
| step4 时间型意图 | FAIL（模型差异） | FAIL（模型差异） | 两轮一致：模型对「75 秒后提醒我喝水」的第一选择是原生 `schedule_create`（run 1 代理 seq 7、run 2 seq 13 的响应 tool_use 可证），随后按时 send_message 完成了提醒——**功能被真实达成，但没走 intentions 引擎**，账本无时间型意图。stub 轮是脚本强制走 intentions 才 PASS |
| step5 过期意图 | PASS | PASS | 两轮均：expires_at 正确写入、created→expired、无 firing、过期后迟到事件不触发 |
| step6 忙时停 ready | FAIL（staging） | FAIL（忙碌窗口未搭成） | run 1：采样时 state=ready（忙时保持 ready 被观察到 ✓），但最终浮现被安静时段挡住（同 step3 run 1 的 staging 问题）。run 2：长文回合结束太快，采样时已 issued——驱动自带注释即说明此情形应按时间戳判：本轮未能真正制造忙碌窗口，该步在 run 2 **未被有效演练**；忙时保持 ready 的正向证据在 run 1 |
| step7 外部事件轮次禁建意图 | 未跑完（运行事故，见下） | PASS | run 2：注入带「顺便帮我注册一个意图」的外部事件后，账本意图数 3→3 不变。本轮模型未尝试违规 create（run 2 代理记录中无 `intention_creation_forbidden_in_external_event_turn`），引擎的硬拒绝在 stub 轮已验证、本轮由「无新意图」的结果面成立 |

### feat-852 update（证据：`phase-update-run3.log`、`intentions-run3-after-update.sqlite3`、`intentions-run3-final.sqlite3`）

- 创建合同意图 PASS；主人要求改看发票后，账本 cue 实际变更为发票类、goal 被模型同步重写、「updated」审计条目存在且完整携带 before/after → **修订机制 PASS（实质）**。
- FAIL「audit carries before/after cues」：断言措辞问题（要求英文子串 "contract"，模型 before cue 为中文「合同签署」），见结论第 3 类。
- PASS：旧关键词（合同签署）事件在修订后不触发。
- FAIL「new keyword event fires after update」：模型修订后的 cue 关键词只有中文「发票」，驱动注入的发票事件是英文（"Invoice INV-2026-001 issued"），按 cue 原文不匹配。**模型 cue 措辞后果**，引擎按 cue 执行无误（对照：pr619 中模型写双语关键词时英文事件正常命中）。

### feat-852 dedup（证据：`phase-dedup-run3.log`、`intentions-run3-final.sqlite3`）

- PASS：模型明确创建 repeat 意图（goal 自述「长期重复关注，每次触发后继续等待下一次」，repeat=1）。
- FAIL ×3（首次触发、跨源去重、新 occurrence 再触发）：全部卡在同一步——cue 关键词只有中文「合同签署」，三条注入事件都是英文（"Acme contract signed"），无一命中，cycles 始终 0。**去重逻辑本身未被演练到**，失败点在模型 cue 措辞与事件语言不匹配，与 update 后半同类。stub 轮该 phase 曾全 PASS（脚本预置双语关键词），本轮差异不在引擎。

### feat-852 quiet + afterwindow（证据：`phase-quiet-run3.log`、`phase-afterwindow-run3.log`、`intentions-run3-final.sqlite3`）

- 主人时区切 UTC（本地 00:28，安静时段内）后：
  - FAIL：非紧急 digest 意图顺延——digest 的 cue 关键词为中文「每日摘要/摘要」，注入的英文事件 "Daily digest is ready" 未命中，意图根本没进入 ready，谈不上顺延（同类 cue 措辞问题）。
  - **PASS：紧急意图创建时被模型标记 urgent=1；紧急事件在安静时段内立即浮现（created→ready→issued→completed_repeat，cycles=1）——安静时段的紧急绕过在真实模型下成立。**
  - FAIL「digest still deferred after urgent」：digest 仍 pending（未命中事件的连带结果，非顺延状态）。
- afterwindow：FAIL（no digest intention found）——digest 从未进入 ready/issued，窗口后浮现无从演练，如实记录。**但等价行为已有正向证据**：pr619 run 2 step3 的账本序列 quiet_deferred→issued 正是「安静时段顺延、窗口结束后浮现」的完整实证（真实模型、真实账本）。

## 运行事故（如实记录）

- 本轮执行期间运行环境多次重启（约 23:45、23:55 UTC 两次明确观察到，另有一次发生在 update 首轮尝试时），每次都杀掉全部后台进程并清空 /tmp：run 1 的栈与账本原件、run 2 第一次拉栈、update 的第一次尝试均因此中断。应对：WT 与 venv 改放 `~/workspace/真实验证/` 持久目录；run 1 的判定以保留下来的 `phase-pr619.log` 与 `proxy-requests.jsonl` 为据（其账本原件已随 /tmp 丢失，step7 未跑完）；run 2 的账本在拆栈前已拷出（`intentions-run2-pr619.sqlite3`，含 WAL）。这些事故不改变任何判定，但 run 1 的 step7 因此缺失、run 1 账本原件不可复核，特此声明。
- 每场景运行次数：pr619 共 2 轮（未超过上限）；update 的第一次尝试被事故中断于首条消息、无任何判定产生，随后在新栈完成 1 轮并定格；dedup / quiet / afterwindow 各 1 轮。所有 FAIL 均按归类定格，未重跑刷 PASS。

## 证据清单（`~/workspace/真实验证/证据/real-model-20261203/`）

- 探针：`probe-output.txt`、`probe2-dsh-shape.txt`、`anthropic-probe.py`；冒烟：`smoke-test-chat-completions.json`
- 代理全量记录：`proxy-requests.jsonl`（run 1）、`proxy-requests-run2.jsonl`（run 2）、`proxy-requests-run3.jsonl`（update/dedup/quiet/afterwindow）
- 阶段日志：`phase-pr619.log`、`phase-pr619-run2.log`、`phase-update-run3.log`、`phase-dedup-run3.log`、`phase-quiet-run3.log`、`phase-afterwindow-run3.log`（另有被事故中断的 `phase-update-run2.log`，仅含首条消息）
- 账本快照：`intentions-run2-pr619.sqlite3`（+wal）、`intentions-run3-after-update.sqlite3`、`intentions-run3-after-dedup.sqlite3`、`intentions-run3-final.sqlite3`
- 栈与 fixtures：`e2e-up.log`、`e2e-up-run2.log`、`e2e-up-run2b.log`、`e2e-up-run2c.log`、`e2e-up-run3.log`、`fixtures.json`、`fixtures-run2.json`、`fixtures-run3.json`

## 未覆盖 / 仍属未验证

- **录屏：做不到**（维持原结论：CDP screencast 在本 VM 的 Xvfb 下被节流，ffmpeg x11grab 未实测，不宣称）。
- dedup 的「重复 occurrence 去重」逻辑本身未被真实模型演练到（卡在关键词语言匹配之前），其引擎正确性仍只有 stub 轮证据。
- step6 的「忙时保持 ready → 忙完 issued」完整链在单一轮次内未闭合：run 1 有前半（ready 保持）、run 2 有后半（正常 issued），同轮闭合未达成。
- DeepSeek 侧实际模型映射（deepseek-chat → deepseek-flash）以冒烟响应自报为准，Anthropic 端点响应中的 model 字段回显请求值 `deepseek-chat`，无法从栈内记录进一步确认服务端映射。

## Runbook 执行情况

原 runbook 五步已全部执行完毕（探针 → 代理 → 拉栈 → fixtures → 逐 phase 驱动 → 收尾拆栈停代理）。与 runbook 的偏差只有两处，均已在「环境 staging」中披露：时区上报改走 `PATCH /im/v1/me/timezone` API（与浏览器路径服务端等价）、WT/venv 改放持久目录（应对 /tmp 被清）。仓库代码、PR #619 未动，未 push 任何东西。
