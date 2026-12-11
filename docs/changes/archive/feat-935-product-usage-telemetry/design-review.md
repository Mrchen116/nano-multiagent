# feat-935 Design Review

## Round 1

### Metadata

- reviewer: Codex independent reviewer `/root/telemetry_design_review`
- target: `codex/feat-935-product-usage-telemetry` @ `f36e52d9c`
- baseline / PR target: `origin/preview/desktop-solo-all-phases`（用户指定）
- review_mode: full
- mode_reason: 首轮 Gate 2，覆盖完整需求、技术方案、契约增量与验收安排。
- started_at: 2026-12-11T23:41:00+09:00（近似，首个工具未记录时钟）
- completed_at: 2026-12-11T23:46:55+09:00
- duration: 约 6 分钟

### Verdict

**Issues Found — 1 CRITICAL / 3 WARNING。** 当前不能进入实施。前端设计证据子项为 **Blocked (Inconclusive)**，原因见 R1-W3；这不是对尚未实现产品提前要求验收。

### Coverage 与证据

- 已读取本 checkout `AGENTS.md`、`docs/README.md`、unit `spec.md`/`design.md`、`docs/specs/CONTRIBUTING.md`，核对 IM 的认证、Desktop 和 iOS current 契约相关场景。checkout 初始干净，HEAD 与派发一致。
- 同意：设计明确默认关闭、本人/空间/接收方边界、同意后随机身份、升级不追溯、旧接收方缓存不发给新接收方。这些满足首文档方向；撤回在持久化故障下的保证尚不成立，见 R1-C1。
- 业务隔离：固定字段投影、非阻塞有界消息、独立 worker/SQLite、超时退避、限量补传、直接退出，是适合当前目标的责任分配；不需要引入第三方遥测 SDK、额外 Agent Loop 或原始轨迹读取。后台分析与 IM 业务写库隔离的设计可接受。实现仍需以真实网络及磁盘故障验证承诺。
- 实际来源：`apps/im-server/src/desktop-downloads.ts:15-36` 确有 GET/HEAD、安装包/更新包白名单及 immutable 分发；下载请求汇总与个人同意后观测分开是正确口径。`work.ts:127-132` 通过 records.append 接入；`work-records.ts:253-309` 有 journal 游标、重放判断且明确限定 `work_mode='global'`。单线程另走 `chat-streaming.ts:29-149`，有 turn_start、message_completed、tool_call_completed 等，但不能直接套用 Work journal 的去重与结果语义，见 R1-W1。
- 统计准确性：安装不冒充真人、后台不计人的活跃、UTC、成熟 D1/D7、快照 revision 去重和私密字段白名单方向合理。不要求无限补传或跨服务真人归并。现有字典尚不足以指导全部执行路径的统一计数。
- 产品组装：shared OnboardingPage 具备 solo 分支、ModelServicesPanel 和 OnboardingWelcome，account 页面是既有设置入口；设计认识到不能只在 Welcome 放开关。current Desktop 契约还要求标准窗口首次引导一屏可操作。新增同意说明及全新看板的内容关系缺少可评审表达，见 R1-W3。
- delta：列出的 canonical targets 合理，新增 usage-telemetry area 可避免多处重复维护；但当前仅有目的地列表，没有可归并条款，见 R1-W2。无法据此完成 MODIFIED 旧 Scenario 保留及替代实现误判检查。
- milestone / 验收：单一 M1 无并行冲突；已选择独立 code review、product-journey-review、frontend-experience-review，真实独立接收 IM、Web/Desktop 用户入口、故障代理、SQLite 对账、录屏与 iOS 截图足以作为执行框架。当前没有模型可见语义变化，不要求 agent-context-review。Windows 能力限制被明确保留，不应宣称全平台实测。无生产迁移、生产部署或历史回填，故不要求 deployment-prompt。
- 本轮只做设计审查和静态事实核实，没有运行产品或测试，未声称真实 UI 或统计效果已验证。

### 历史问题闭环

首轮，无历史问题。

### Issues

#### R1-C1 — 撤回持久化失败后的重启 fail-closed 承诺没有可行机制

- 位置：`design.md:40,73-75`；spec「撤回与接收方变更」「存储异常与长期失败」。
- 证据：方案先持久保存 enabled，撤回时允许写入失败，却要求下次启动不恢复旧 enabled，并只给出“tombstone 或原子状态写法”。在目录/磁盘持续不可写时，tombstone 也无法写入；原子替换失败会保留原先有效的 enabled。重启后读取成功不等于知道曾发生未落盘撤回。
- 后果：实现若直接按现有文字落地，用户关闭统计后重启仍可能继续发送，违背核心同意边界；仅增加测试不能补全这个机制。
- 必要修订：选定能解释“旧 enabled 已持久化→撤回所有写入失败→异常退出→恢复可读后重启”的具体状态协议，说明其所需持久化前提；若无法保证必须诚实收窄保证并回到需求边界裁决。把此失败序列加入明确验收，不只使用成功写 tombstone 的测试。

#### R1-W1 — 全 Agent 指标承诺与已明确的数据源/归属尚未闭合

- 位置：`design.md:62-71`。
- 证据：唯一明确的工具/模型/去重路径是 Work；实际 `work-records.ts:282-289` 拒绝非 global profile。文中要求单线程覆盖，但没有选定其公开入口及与 Work 的互斥范围。现有 `chat-streaming.ts` 的消息完成、工具完成与 run/turn 并非同一对象；同时团队协作中 Agent owner 与发起用户可以不同，设计只说“获准 owner”却把漏斗称为“用户发起”。
- 后果：实施者容易把消息完成当任务成功、Global 聊天投影与 Work 双计、漏掉单线程能力，或在 owner/发起用户之间产生不一致分母。这会直接影响本次批准的冷启动指标。
- 必要修订：补一张有界来源/归属表，明确 Global、单线程、worker 的公开入口、唯一任务单位、去重键与 owner/initiator 的选择；指出公开事实无法表达的指标如何标为未观测，而不是要求扩展运行时。无需逐行实现设计。

#### R1-W2 — delta-spec 只有目标清单，未形成可审查的行为增量

- 位置：`design.md:102-107`；unit 当前没有 `specs/`。
- 证据：本仓 `docs/specs/CONTRIBUTING.md` 要求 delta 放在 unit 下镜像 canonical target；现有四项只列文件及主题，未提供 Requirement/Scenario。
- 后果：实施者只能自行决定长期保证，审查无法判断是否保留现有 Desktop 引导、账号权限和 iOS 设置语义，也无法验证最终归并是否忠实于冻结设计。
- 必要修订：形成最小可归并 delta，新增公共 telemetry 契约，其他区域只补端特有保证或必要引用；修改现有 Requirement 时保留仍适用 Scenario。不要把队列实现细节全部冻结为用户契约。

#### R1-W3 — 同意卡片与新看板的关键界面决定尚未充分表达

- 位置：`design.md:38,52,85,95-100`。
- 证据：免原型理由仅覆盖“现有设置卡片、开关”，但看板是新信息页面；缺管理员入口、指标分组/阅读顺序、分组筛选与空态/不可用呈现。引导需容纳范围、用途、接收方和保留期，当前 Desktop 契约 `desktop-client.md:184-192` 要求标准窗口免整页滚动完成，方案没有卡片在 shared/solo 步骤中的位置及空间关系，亦无基线画面或可核实截图。
- 后果：这些决定被推到实施者临时发挥，可能挤压首次配置主操作，或让管理员无法区分观测设备、主体与活跃分母。不能凭“复用样式”批准整体体验。
- 必要修订：补入口、阅读/操作顺序和关键状态；为需要看画面判断的 Web 引导增量及看板提供最小呈现与可打开证据（不要求全站原型）。iOS 可继续沿用原生设置书面设计并在实施后实测，不强制 HTML 原型。当前前端设计证据结论为 Blocked (Inconclusive)。

### Recommendations

无额外建议；以上均限于已批准范围，不新增功能、平台或审查 Gate。

### Author Resolutions

- R1-C1 accepted：移除不可能在所有持久化失败下实现的跨重启成功承诺，按普通设置保存语义处理。当前运行立即暂停；持久化成功才显示“已关闭”，失败明确告知未保存、重试和重启前提。spec 加入保存失败场景。这是对错误状态的诚实表达，不改变“同意后采集、正常上报失败不打断工作”的用户要求。
- R1-W1 accepted：design 增加执行来源与归属表，明确 Work Global、单线程 chat-streaming、worker、人的正式发送和 Agent 控制面；按路径互斥，消息/轮次/子执行不混算，无法关联的结果不伪造漏斗。
- R1-W2 accepted：新增四份镜像 delta，以新公共契约为唯一详细说明，既有端契约追加 Requirement 而不替换原有 Scenario。
- R1-W3 accepted：补局部可打开 prototype、引导卡片位置、管理员入口、看板阅读顺序及空态/失败/分母，下面补实际渲染证据；不以原型代替实施验收。

## Round 2

### Metadata

- reviewer: Codex independent reviewer `/root/telemetry_design_review`（与 R1 相同）
- target: `codex/feat-935-product-usage-telemetry` @ `249e62779`
- baseline / PR target: `origin/preview/desktop-solo-all-phases`
- review_mode: full
- mode_reason: 撤回失败的需求语义有实际调整，同时新增四份 delta 和前端原型；不是仅补文字，因此重新核对完整 spec/design 与来源链，沿用未变的代码基线证据。
- started_at: 2026-12-11T23:51:28+09:00（首个时钟记录）
- completed_at: 2026-12-11T23:56:58+09:00
- duration: 约 5.5 分钟

### Verdict

**Approved — 0 CRITICAL / 0 WARNING。** R1 四项全部关闭，可进入实施。前端结论仅指本次局部设计可指导实施，不代表实际产品、iOS 或 Desktop 真机已通过体验验收。

### Coverage 与证据

- 重新读取完整 spec/design、Author Resolutions、四份 `specs/im/` delta 和 prototype，核对本次 diff。目的、范围、用户指定基线、默认关闭及不阻断业务未改变。
- 同意与撤回：新增失败场景把“当前运行立即暂停”和“持久化成功后跨重启关闭”分开；主动保存失败明确可见，不会因后台上传失败自动弹窗。这是可兑现的普通设置失败语义，不再假设全部写失败时仍可保存 tombstone。
- 统计来源：新增表分别定义 Global/PA 的 session/turn、单线程 message、worker session/call、人的已提交 message；排除 Global 聊天镜像双计，owner 执行用量与 initiator 漏斗分开，无法关联时标未观测。复核 `chat-streaming.ts:29-54` 的 receive→apply/turn_start 和 `messaging.ts:851-853` 的 send 入口，来源真实存在。表中 `applyStreamEvent` 是不精确的函数称呼，实际为 receive→apply，但文件、事实及路径唯一，不会造成设计分叉，不升级为阻断。
- 失败隔离、资源限额、发行配置、固定字段和统计鉴权沿用 R1 已核实的架构判断（retained_from: Round 1）；这些部分未变。IM worker 负责汇总与网络，产品入口只投影；不引入新的运行时、SDK 或跨包私有依赖，职责适当。
- delta：四份文件采用 ADDED Requirements，新增公共 telemetry 保证，Desktop/auth/iOS 仅补特有行为及引用，不覆写既有 Scenario。检查同样满足目的的替代实现（有界队列使用不同存储形式、不同内部批量策略）不会被这些行为条款误判。公共契约明确未同意不采集、失败隔离、成熟留存与隐私边界；归并时领域入口同步仍由原 design/M1 约束。
- 前端：独立 `feat935-review` Playwright 会话访问作者提供的 localhost 原型。观察 1100×760 引导默认与展开说明、看板首屏，390×844 看板正常与空态，并操作账号设置失败演示。引导主配置按钮明显、同意选项独立默认关闭，展开后接收方和期限可读且主按钮仍在视口；宽屏看板三项不同单位并列且各有解释，窄屏转单列，筛选自然换行；空态直接说明需同意并成功上报，不伪装为零。设计明确真实入口、三组阅读顺序、请求失败与空态区分以及 must-match；足以关闭前轮设计证据缺口。
- milestone / 验收：M1 继续要求真实独立接收端、Web/Desktop 用户入口、同意/关闭/重试/重启、网络/worker/磁盘故障以及数据对账，原型未替代这些方法；iOS 与 Windows 限制仍明确。无需新增能力或 Gate；无生产操作及迁移。

### 历史问题闭环

| Issue | Author Resolution | 本轮闭环证据 | 状态 |
|---|---|---|---|
| R1-C1 | 不承诺全部写失败仍跨重启成功；即时暂停与保存成功分开 | spec 新增“关闭设置保存失败”；design 同意恢复段明确失败状态、重试、恢复后重启验证；不假报成功 | closed |
| R1-W1 | 增加按路径互斥的执行来源与归属 | 来源表及其后口径段明确 owner/initiator、Global/单线程/worker 和缺事实时未观测；实际代码入口复核 | closed |
| R1-W2 | 新增四份镜像 delta | ADDED 保留现存 Scenario，公共/平台职责划分清楚，未锁定无关内部实现 | closed |
| R1-W3 | 补局部原型、入口、信息关系、关键状态与证据 | 本轮独立浏览器画面与操作，设计末 must-match 和 M1 对应，见下列原始证据 | closed |

### 本轮原型证据

均为当前 worktree 下本地文件，不提交图片；原型包含模拟数据，不是产品验收证据。

- `.playwright-cli/page-2026-12-11T14-51-46-145Z.png`：1100×760 引导默认。
- `.playwright-cli/page-2026-12-11T14-52-02-382Z.png`：展开范围、接收方与期限。
- `.playwright-cli/page-2026-12-11T14-52-13-137Z.png`：宽屏看板。
- `.playwright-cli/page-2026-12-11T14-52-30-072Z.png`：390×844 看板。
- `.playwright-cli/page-2026-12-11T14-52-49-741Z.png`：窄屏空态。

### Issues

无。

### Recommendations

- R2-R1：后续编辑顺手删除关键决策第 2 项遗留的“无需单独原型”，与已补的局部原型保持文字一致；并将来源表 `applyStreamEvent` 称呼改为实际 `ChatStreaming.receive→apply`。两处均不改变已明确的设计，不需因此追加审查轮次。

补充原型观察：`.playwright-cli/page-2026-12-11T14-56-24-662Z.png` 为 390×844 保存失败态；提示明确区分当前暂停与未保存，重试按钮就地可见，没有遮住账号设置主内容。

资源回收：本轮独立浏览器会话 `feat935-review` 已关闭；未关闭作者原型服务或作者浏览器。只修改本报告，未提交。
