# feat-852 设计审查记录

## Round 1

审查者：change-design-reviewer（独立审查，未参与被审设计撰写）
审查对象：spec.md、design.md、specs/gateway/global-agent.md（delta-spec）
核对代码：intentions.ts、intention-engine.ts、proactive-coordinator.ts、global-mode.ts、policy/approval.ts、event-inbox.ts、docs/specs/gateway/global-agent.md（canonical 基线）、docs/development/prospective-intentions.md

### Findings

- [CRITICAL] F1 — spec.md 本体不完整、正式需求与验收标准缺失（spec.md 第 39–40 行 / 全文末尾）：文件在「用户场景」第 1 条中途截断，最后一行字面为 `...[truncated 5339 chars]`，其后应有的 Requirements / Scenarios / 验收标准章节在已提交版本中不存在。因此「spec 每条 Requirement 是否被 design 覆盖」无法逐条核查，design 标注的「对齐: spec.md v1」也没有完整依据；design 与 delta 中引用的修订 / 去重 / 安静时段细则只能与澄清记录 Q1–Q4 和原始需求比对，不能替代缺失的 spec 正文。须先补全并重新提交 spec，再复审覆盖关系。

- [WARNING] F2 — delta 的「标题实质相同」承诺超出 design 的确定性能力（delta-spec 第 2 条 Requirement；design.md D2 与「风险与回退」；spec.md Q3）：delta 以 MUST 承诺「标题实质相同且发生时间相同」只浮现一次，但 D2 的指纹只是归一化标题（大小写 / 空白 / 标点折叠，明确不做语义近似），改写措辞的同事件报道（如标题换同义表述）必然漏检。契约口吻与实现能力不一致：须把 delta 的判定口径收窄为「归一化后标题相同」，或在 spec 中明确「实质相同」仅指归一化等价并接受漏检边界。

- [WARNING] F3 — occurrence 指纹的 occurred_at 口径未闭合，两种现实情况会使去重失效（design.md D2；event-inbox.ts 第 19、128 行）：其一，design 只说 occurred_at「归一化为 ISO」，未规定归一化方法——不同来源对同一时刻的表示（时区偏移、秒 / 毫秒精度）经字符串或简单格式化后仍可能不等，指纹即不命中；应明确先解析为时刻值（如 epoch ms 或 UTC ISO）再入指纹。其二，事件模型的 occurred_at 为可选输入，缺省时 ingest 以投递时刻填充，跨来源重复报道在该情形下 occurred_at 必然不同，去重目标场景恰好落空；design 未说明此情形的处置（接受漏检 / 改用其他信号），M2 退出标准也未覆盖。

- [WARNING] F4 — 安静时段顺延与到期（expire）的 precedence 未定义（design.md D3；delta-spec 第 3 条 Requirement；intentions.ts expireDue 与 intention-engine.ts tick / onExternalEvent 路径）：ready 意图在安静时段被顺延期间若到达 expires_at，既有 tick 会先 expireDue 将其置 expired，永远不会在 08:00 后浮现，与 delta「SHALL 在时段结束后浮现」冲突。design 对此只字未提，须明确裁决（到期优先、顺延意图豁免到期、二选一）并同步 delta 与 M3 退出标准。

- [WARNING] F5 — 安静门在 surface() 内的作用粒度与既有批量上限的交互未说明，urgent 可能被饿死（design.md D3；intention-engine.ts surface() 第 242–245 行）：现状 surface() 先 `ready().slice(0, MAX_SURFACE_PER_PASS=5)` 再逐个提交。design 只说在 surface()「入口」加门，未区分整趟跳过还是逐意图跳过；若逐意图跳过在切片之后执行，安静时段内排在前 5 的非 urgent ready 意图会长期占位，其后的 urgent 意图整夜得不到浮现机会。须写明门是逐意图 continue 且切片 / 排序须保证 urgent 不被顺延意图挡住。

- [WARNING] F6 — 修订 ready 意图与在途 surface() 的竞态未处理（design.md D1 与「接口与数据流」Store 段；intention-engine.ts surface() / tool()）：surface() 是异步在途流程（lookup → submit → markIssued），而 update 经工具同步直达 store、不走 engine 的 per-agent enqueue 串行链。修订删除未接受 firing 并回 pending 的同一时刻，在途 surface 可能刚被接受并 markIssued，使意图以旧条件 issued、与账本上的新条件不一致。D1 只论证了「issued 后不可改」的语义，未论证 ready 修订与 in-flight 提交的原子性；须给出串行化或对账方案（如 update 同样经 enqueue、或 markIssued 前复核 firing 仍有效）。

- [WARNING] F7 — urgent 字段的里程碑归属自相矛盾，且 M1 范围漏列实际执行层（design.md「接口与数据流」、M1-update 与 M3-quiet-backoff 两行）：接口段规定 update 入参含 urgent、修订审计 detail 含 urgent，即 M1 的 store.update 已依赖 urgent 列；但 M3 范围又写「intentions.ts（urgent 贯通）」，同一字段横跨两个串行里程碑、交付边界不清。另外 intentions 工具的实际动作分发在 intention-engine.ts 的 tool() 与 intentionView()（update 动作、urgent 视图字段都须在此实现），M1 范围只写「intentions 工具 update 动作」未点名该文件，易漏改。须在 M1 明确 urgent 列与 engine tool() 的归属，M3 只保留安静门对 urgent 的消费。

- [WARNING] F8 — 忙时退避与既有重试路径的交互、安静跳过的记录方式均未闭合（design.md D3、D4；intention-engine.ts surfaceAgent() 与 tick()）：退避为内存态 per-intention 下次尝试时间，但 surface() 另有 surfaceAgent() 空闲重试入口——退避窗口内空闲事件到达时是穿透还是继续等，未说明（M3 退出标准只说「空闲后仍被接受」，无法核查延迟上界）；退避意图在 surface 循环中是跳过还是挡住后续意图亦未说明。另 D3「跳过并记录跳过节奏」含糊：若每次 tick（5 秒）跳过都写 intention_log，整夜将产生数千条审计噪声；若不落盘，「记录」指什么须写明。退避本身不落盘的理由（调度节奏而非账本事实、重启回基数无正确性损失）成立，此点无异议。

- [INFO] F9 — 安静门单点覆盖三条浮现路径的论证经代码核实成立（design.md D3；intention-engine.ts）：tick → evaluateAgent、onExternalEvent、surfaceAgent（忙后空闲）三条路径确实都汇合到唯一的 private surface()，单点加门不漏路径；事件 / 时间 / 忙后三类浮现均受同一门约束。此决策闭合且与现状一致。

- [INFO] F10 — 修订状态约束与代码生命周期一致（design.md D1；intentions.ts 第 16 行状态枚举）：pending / ready 可改、issued 与 retired / cancelled / expired 拒绝，与既有状态机语义吻合；ready 修订作废未接受 firing 的方向正确（竞态问题见 F6）。urgent 例外只认主人显式标记、引擎与模型无权推断，与 spec Q2 一致；update 与 create 同守卫 / 同审批（D5）经核对 global-mode.ts 执行期守卫（仅 create，约第 305–319 行）与 approval.ts intentions 分支（第 192–201 行）现状属实，扩展模式成立。

- [INFO] F11 — design 必备结构齐全（design.md）：五端对齐矩阵平台行恰为 Web / Desktop (macOS) / Desktop (Windows) / iOS / Node (macOS / Windows / Linux) 五行且处置均为 shared；Milestones 表含 ID / 依赖 / 并行组 / 范围列，退出标准分 [reviewer] / [worker] 两轨且多为可核查断言（评测集 L2 编号转 L1、typecheck、具体浮现行为）；Runbook for Reviewer、契约层增量、Context 影响（Consumer / Lifecycle / Before-After / Interactions / Validation）均在。唯 Changelog 一节为空，建议补一行初始记录。

- [INFO] F12 — delta-spec 口吻与场景质量合格，但有两处 Requirement 无对应 Scenario（delta-spec 全文）：三条 ADDED Requirement 均用 SHALL / MUST / MUST NOT 契约口吻，与 spec Q1–Q4 及 design D1–D3 的实质内容一致（F2 的口径问题除外）；Scenario 均为用户可观察行为（浮现 / 不浮现 / 被拒绝 / 历史记录）。但「修订 ready 作废待浮现」与「修订取消 urgent 后恢复顺延」只出现在 Requirement 正文、无 Scenario（design 的 M1 / M3 退出标准有覆盖），建议补齐以便归并后 canonical 可独立验收。

- [INFO] F13 — 现状分析两处引用与代码不符（design.md「现状分析」）：其一，NodeStore.ownerTimezone 实际在 packages/personal-assistant/src/store.ts 第 294 行（getter），不是 apps/node/src/store.ts；引擎经 IntentionEngineOptions.store 本就持有同一 NodeStore，结论（引擎可拿到主人时区）不受影响，但路径须更正。其二，proactive-coordinator.ts 第 237 行的 quietHours 是协调器 tick 闭包内的内联局部变量，并非已抽出的「谓词」；design 后文已安排导出 helper，故仅属措辞高估可复用程度，建议改为「内联判定」。

- [INFO] F14 — 里程碑串行安排可接受但依赖理由未写明（design.md Milestones 表）：M1 → M2 → M3 同组 G-A 全串行。三者同改 intentions.ts / intention-engine.ts，串行可避免同文件冲突，作为保守安排合理；但 M2（去重）在逻辑上不依赖 M1（修订），表内未注明串行是文件冲突驱动而非语义依赖，后续排期易误读。建议在表注或 M2 依赖列补一句理由。退出标准本身可核查性无问题（见 F11）。

- [INFO] F15 — 范围无蔓延（design.md 全文 vs spec.md 原始需求与 Q1–Q4）：三项能力与附带 F2 退避均在任务书范围内（F2 为任务书明示「可顺带」，design 已注明处理）；引擎本体契约未登 canonical 一事如实记录并划为后续事项，未借机扩大范围。此点通过。

结论：Changes Requested

## Round 2

审查者：change-design-reviewer（独立复审，未参与被审设计撰写，亦未参与 Round 1 后的修订）
审查对象：spec.md、design.md（v2）、specs/gateway/global-agent.md（delta-spec），均以 commit bd50f3de 提交树为准，对照该 commit 的实际 diff 逐条核查，不以 Changelog 自述为准
核对代码：以 bd50f3de 提交树（HEAD）的 intentions.ts、intention-engine.ts、proactive-coordinator.ts、global-mode.ts、policy/approval.ts、store.ts、event-inbox.ts 为准（工作区另有未提交的实现中改动，不属本轮审查范围，未采用）

### Round 1 Findings 闭合判定

- F1 — 已闭合。spec.md 已补全重写（bd50f3de，+114 行）：用户场景 4 条完整、Requirements 1–4 均有 SHALL/MUST 条款与 Scenario、末尾有 [reviewer]/[worker] 验收标准；与 design D1–D5、delta 三条 Requirement、Milestones 退出标准的覆盖关系现可逐条核查且一致（D1↔Req 1、D2↔Req 2、D3↔Req 3、D4↔Req 4、D5↔Req 1 守卫条款；M3 同时承载 Req 3 与 Req 4）。
- F2 — 已闭合。delta 去重 Requirement 已把口径收窄为「标题经归一化（大小写、空白、标点折叠）后相同，且发生时间解析为同一时刻值」，并明示改写措辞不在承诺内；spec Q3 与 Requirement 2 边界条款、design D2 三处口径一致，不再有「实质相同」的超能力承诺。
- F3 — 已闭合。design D2 明确 occurred_at 先经 Date.parse 解析为 epoch ms 再入指纹；缺省填充情形经 spec Q6 裁决为接受漏检的已知边界，spec Requirement 2 与 delta 均同步写入。代码核实：event-inbox.ts 第 19 行 occurred_at 为可选输入、第 128 行缺省以投递时刻填充，与 design 所述一致（精度表述的残余问题见 F17）。
- F4 — 已闭合。三处裁决一致：spec Q5「到期优先」+ Requirement 3 条款与「顺延期间到期则不再浮现」Scenario、delta 同款条款与 Scenario、design D3 precedence 段与 M3 退出标准均已落。代码核实：HEAD 的 expireDue 覆盖 pending/ready（intentions.ts 第 481 行），且在 tick 路径（intention-engine.ts 第 221 行）与事件路径（第 121 行）都先于 surface() 执行，裁决有现成执行顺序支撑。
- F5 — 已闭合。design D3 门粒度段明确：逐意图 continue 跳过、MAX_SURFACE_PER_PASS 只计实际提交尝试、ready 列表浮现时 urgent 排前；spec Requirement 3 已把「逐意图、非紧急不得挡住紧急」升为 MUST，M3 退出标准含「urgent 不被排队在前的顺延意图挡住」。代码核实：现状 surface() 第 245 行确为先 slice(0, 5) 再逐个提交，design 所述改造点对准该结构。
- F6 — 已闭合（设计层面）。design D1 新增三层竞态处置：SQLite 写事务串行、markIssued 落盘前复核意图仍为 ready 且 firing 仍存在且未被接受、已接受的旧唤醒由唤醒文本既有规则与 complete 的「非 issued 拒绝」兜底，并明示残余边界（已接受旧唤醒可能出现一次）为可接受噪声。代码核实：HEAD 的 complete() 确以 state==='issued' 为唯一放行条件（intentions.ts 第 453 行），第三层属实；第二层的 firing 复核严于 HEAD 现状 markIssued（现仅查 state==='ready'），属本 unit 须新实现的承诺，其落点未在「接口与数据流」与 M1 退出标准中单列，Stage 4 须专项核查（见 F18）。
- F7 — 已闭合。design「接口与数据流」Store 段与 M1 范围已明确 urgent 列、create/update 入参、intentionView 字段、engine tool() 的 update 动作分发全部归 M1；M3 范围改写为「消费 M1 已贯通的 urgent」，不再列 urgent 贯通，交付边界不再横跨。
- F8 — 已闭合。design D4 交互段明确：退避在 surface() 单点检查、三条入口（含 surfaceAgent 忙后空闲重试）退避窗口内均不穿透、退避跳过逐意图 continue 不挡他人；安静跳过的记录方式已定为每个 firing 首次顺延写一条 quiet_deferred log（内存集合去重），不再有每 tick 落盘的噪声风险。spec Requirement 4 同步声明退避适用于全部浮现入口。
- F9 — 保持通过（Round 1 已判定成立，本轮无回归）。代码复核：tick→evaluateAgent、onExternalEvent、surfaceAgent 三条路径仍汇合到唯一 private surface()（HEAD 第 231、134、141 行）。
- F10 — 保持通过（Round 1 已判定成立，本轮无回归）。修订状态约束与 HEAD 状态枚举（intentions.ts 第 16 行）一致；update 同守卫/同审批已写入 spec Requirement 1 与 design D5，代码核实 global-mode.ts 执行期守卫（第 309–320 行，现仅 create）与 approval.ts intentions 分支（第 192–201 行，现仅 create）的扩展模式属实。
- F11 — 已闭合。design Changelog 已补 v1/v2 两行修订记录；其余结构项 Round 1 已确认齐全，本轮无缺失。
- F12 — 已闭合。delta 已补齐两条缺失 Scenario：「修订 ready 意图作废其待浮现」与「修订取消紧急标记后恢复顺延」，另增「顺延期间到期的意图不再浮现」；delta 三条 Requirement 现均有对应 Scenario，归并后 canonical 可独立验收。
- F13 — 已闭合。design 现状分析两处已更正：ownerTimezone 改为 packages/personal-assistant/src/store.ts 第 294 行（代码核实：该 getter 属实，apps/node/src/store.ts 不存在此符号），且引擎经 IntentionEngineOptions.store 持同一 NodeStore 属实；proactive-coordinator.ts 改述为 tickAgent 闭包内内联局部判定（代码核实：第 237 行 quietHours 为局部变量、resolveEffectiveTimeZone 已导出、zonedParts 未导出，均属实），并新增 isQuietHoursAt helper 的导出安排。仅「可复用能力」段仍残留「quietHours 谓词」旧措辞，见 F18。
- F14 — 已闭合。Milestones 表后已加串行说明：全串行为同文件冲突驱动而非语义依赖，并点明 M2 不依赖 M1、M3 对 urgent 的消费依赖 M1 字段贯通。
- F15 — 保持通过（Round 1 已判定成立，本轮无回归）。v2 修订未引入任务书外范围；spec 新增 Requirement 4（忙时退避）对应任务书明示「可顺带」的 F2，未登 delta 与 design「契约层增量」所述 delta 只登记三条 Requirement 一致，不构成蔓延。

### 新发现

- [INFO] F16 — M3 范围漏列 quiet_deferred 的 store 落点：D4 与「接口与数据流」要求 surface() 首次顺延时写一条 quiet_deferred 审计 log，但 HEAD 的 appendLog 为 IntentionStore 私有方法，引擎无法直接写 log，须在 intentions.ts 新增 store 方法；M3 范围只列 proactive-coordinator.ts 与 intention-engine.ts，未列 intentions.ts。风险低（同包内顺手可达），建议 M3 开工时把 intentions.ts（quiet_deferred log 方法）补入范围，避免按表交付时漏改。
- [INFO] F17 — 指纹精度表述仍略超能力：spec Q6 与 design D2 称 epoch ms 归一可覆盖「秒/毫秒精度」差异，但 Date.parse 对被截断到秒的时间戳（如 …T10:00:00Z）与带毫秒的时间戳（…T10:00:00.500Z）给出不同 epoch ms，若一来源截断精度、二来源保留毫秒，去重仍不命中。此为 F3 主口径（解析为时刻值）闭合后的残余边界，建议在 spec Requirement 2 已知边界中补一句「来源间时间戳精度不一致（截断）亦可能漏检」，或把 D2/Q6 的例子收窄为「同一时刻的不同字符串表示」。不阻塞实施。
- [INFO] F18 — 两处残余措辞/落点未同步：其一，design 抬头仍为「对齐: spec.md v1」，spec.md 本身无版本号标记，v2 修订后该对齐标注无法核验，建议改为日期或 commit 锚点；其二，「可复用能力」段仍称 ProactiveCoordinator 有「quietHours 谓词」，与现状分析已更正的「内联局部判定、尚未抽成谓词」不一致，建议随手改齐。另 F6 第二层的 markIssued firing 复核未写入「接口与数据流」Store 段与 M1 退出标准，建议 Stage 4 代码审查时以 D1 原文为准专项核查该复核与「修订后新 firing 已 ready 时旧在途 markIssued 不得误置 issued」的回归测试。

结论：Approved

理由：Round 1 的 CRITICAL（F1）与全部 WARNING（F2–F8）均已在 spec/design/delta 三份文件本体中真正闭合，且关键代码事实（expireDue 执行顺序、surface() 切片结构、complete 的 issued 守卫、ownerTimezone 位置、quietHours 内联判定、occurred_at 可选与缺省填充、守卫与审批分支现状）逐项核实属实；INFO 项 F11–F14 已处理，F9/F10/F15 保持通过。新发现 F16–F18 均为 INFO 级残余（范围表漏列、边界表述、措辞同步），不改变契约口径与实施可行性，不阻塞进入实施；建议在 M3 开工与 Stage 4 审查时按 F16/F18 清单核查。
