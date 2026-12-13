# feat-939-global-engine-recovery Review

## 范围与版本

- 针对 [需求 A–H](spec.md) 和 [设计及 P0 补充](design.md)，含先验证后切换、故障中恢复、卡片终态及跨端交互。
- executed_base 为 346275498，初审 validated_at 为 9045f0919，集成复审 914be3400。最终 effective_base 为 a7445c067，M1 产品代码为 e085b5e65，测试补验至 6b1e26c91，用户实看后新增 M2 审查范围 298ebaee6..31b70afdd。
- M2 受审版本 `31b70afdd`。
- effective_base: `b63a7d612ae7b696d7af9ddbd549f0b8f0351c13`
- effective_through: `36ceba57d`
- 整体结论 Approved。此结论为工程与专项审查，用户仅确认方案，尚未亲自验收产品。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| A–E 故障隔离、重试归属与后台保护 | change-code-review 独立 code_review，差异审查及真实运行复验 | pass | 3f0ec35ea 实测两端混合输入均拒绝中断，原定时输入正常完成。450 ms 截止后拒绝交接并保留同一排队 ID。3b121289c 复查会话占用与能力占用分离。 |
| F–H 候选校验与应用 | change-code-review 独立 code_review，含 e085b5e65 窄复审 | pass | 验证凭据按配置一次消费，核对拒绝与待确认路径。真实 409 不再引用旧模型，复核 Web 回归及 iOS 冲突处理。 |
| 交接上下文和原请求 | agent-context-review 独立 code_review，原始模型请求与轨迹 | pass | 真实 ACP 转内置 b96cbc39… 第 15 项将限定范围的历史与当前 Inbox 分开，第 19–23 项只读当前交办，27–31 项发送一次并确认，36 完成。 |
| A–E 原任务与健康的不同结果 | product-journey-review 独立 journey，真实浏览器和本机节点 | pass | ACP 崩溃、重试拒停、再发两条消息、设置重连，收到新回复后旧卡仍显示中断，手动重试后才显示成功，Work 有独立记录。 |
| F–H 当前与候选、失败和撤销 | frontend-experience-review、product-journey-review 独立 journey | pass | Web 1280×850 和 390×844，握手后拒绝、延迟放行已验证响应、超时改选、拒绝无效凭据、真实 409、创建预告、原配置实际回复。独立核看 PA iOS 连续截图与测试结果。 |
| 平台与回归 | 主实施者自检和独立复核 | pass | [M1 证据](milestones/M1-recovery/progress.md)。Desktop 共用 Web 视图，未启动两端原生壳。iOS 26.4 模拟器验收重连，未单独操作并发冲突。其他系统按共享实现和契约核对。 |
| 当前行为与镜像 | change-code-review 独立 code_review，corrected delta | aligned | 限定同源凭据沿用，区分 Global 有界交接与 SingleThread 既有等待。4 份镜像归并到 gateway、im。 |
| 桌面单人模式首次创建 | change-code-review 独立 code_review，6b1e26c91 测试复查 | pass | 首轮远端 Web 仅此旧夹具未模拟验证接口。补齐后验证打开免试答、创建只试答一次且提交对应票据，保留首次创建次数和 owner_only 断言。Solo 与 onboarding 回归 39/39。 |
| I 聊天视觉与恢复 | frontend-experience-review、product-journey-review 独立 journey | pass | 对照用户原图和真实 1280×850、390×844 Web，顶部无横幅。单聊居中短句，直接重试，菜单与诊断按需展开，支持 Escape 和外部收起。合成多人/脱敏投影和真实重试录像确认原任务结局。iOS 真实模拟器菜单可进入工作与设置。 |
| J 保存反馈和核对 | frontend-experience-review、product-journey-review 独立 journey | pass | 两标签页 200/409，底部一处反馈。核对后保留名称、描述和技能，或放弃并载入。iOS 见 M2 记录。 |
| I–J 代码与契约 | change-code-review 独立 code_review | pass | Web d229c4b58 和 a5c378e58 分别关闭能力差异、固定与跟随默认的遗漏。真实模拟器及单测覆盖原生产品路径。 |
| M2 随包产品手册 | agent-context-review 独立 code_review | pass | 个人助手 c7d47896… 事件 39–43 读用户问题，47–51 加载手册入口，55–63 读取两份实际操作指南，67–71 私聊答复并确认，76 完成。新入口和中断防重提示可用，无代操作。 |

## Findings 与关闭

1. P1，CLI 与 DSH 仅按部分输入判断可中断，可能误停后台主轮。6d894d01c 增加保护后混合输入仍能复现。3f0ec35ea 保护整轮含 Codex 追加输入，复跑混合场景确认拒绝且继续执行。
2. P1，DSH 合并通知后早期重试失去归属。6d894d01c 传回被合并的通知 ID 并逐项结算，真实 Inbox 红绿和独立复跑 7/7 关闭。
3. P1，旧轮不响应取消时已撤下排队唤醒。6d894d01c 在超时拒绝时恢复原输入，独立释放旧请求后确认原通知进入后续请求。
4. P1，另一处已换模型时旧窗口拒绝提交却声称旧模型继续生效。e085b5e65 两端引导核对最新值，独立反向切换再现真实版本冲突，提示与重新加载一致。
5. 实测修正。目录超时时重连可用性由在线状态决定。忙时能力请求误报 500，3b121289c 去除非法会话占用，真实忙时能力查询和重连均为 200。交接提示限定历史，避免留存旧提醒。均经对应专项复查。

6. M2 用户实看指出横幅和失败卡喧宾夺主，设置同一冲突重复提示。0a1cd0515、fee3423a1 改为消息内轻提示与单一保存区。独立视觉复审覆盖整页和连续操作。
7. M2 P1，初版核对漏了权限和后台设置，固定选择与跟随默认会显示相同模型。Web d229c4b58、a5c378e58 与 iOS 31b70afdd 补上，代码复审确认。原生核对区展开后按钮不在屏内、Web 拒绝提示为英文的两项 P2 经 31b70afdd、14535ee68 修复和独立实测关闭。

## 流程收口

- 重要目标和关键设计覆盖 A–J。边界为隔离实测和回归，未推断内网首发原因。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对 aligned。M2 镜像覆盖 web-chat-ux、ios-client、agents-nodes。
- 版本变化后保留依据为 6d894d01c 真实上下文及 PA 截图，同步预览分支后复跑后端和 Web。914be3400 录制，后续混合轮、能力请求分别实测，e085b5e65 重录并发拒绝。随后仅改 Solo 测试及归档，M1 运行边界证据保留。M2 的 I–J 以前端复验和手册真实请求替代旧展示结论，见 [M2 验收](milestones/M2-feedback/progress.md)。
- 关键旅程录屏为 01 自定义 ACP 切换、02 设置重连与旧卡结算（914be3400）、03 并发编辑应用被拒（Web e085b5e65）。M2 更新为 01 轻量重试与重连（0a1cd0515）、02 设置核对（d229c4b58）。其后默认标注和占用拒绝文案不影响两段已录操作。
- 测试资源已回收，M1 三个隔离栈、M2 独立 daily 栈和受控 API 监听已关闭，独立模拟器已删除。保留仓外验收证据及未合入的开发 worktree。
- M2 当时交付范围为指向 preview/desktop-solo-all-phases 的草稿 PR，无合并与部署。

## M3 关键场景复核

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| people/Web | retained | src/IM/frontend/src/features/people/people-directory-page.test.tsx | im-chat-http 仅给失败提示增加可选的 retry_interrupted，不改变同事搜索、名片与入口。 |
| people/iOS | retained | src/IM/ios/UITests/LocalFirstLaunchUITests.swift | testTeamSearchCreationAndPreferences 覆盖通讯录与创建。原生仅在聊天故障提示消费中断字段，同事目录与资料读取协议未变。 |

## M3 新版集成与补验

- 接手原 Draft #721，原 head f11677712，双方共同基线 a7445c067。先组合 develop 08ef872ab，后续核对 #747 实际合入点 058358ec4 和 #748 4c939d33a 的增量。比较范围包含原预览归并后新增的权限、签名、创建目录、免密模型、统计、通讯录、聊天投影与五端门禁。#719 与 #746 不进入产品树。
- 独立 integrate 在 8257f0613 首审提出四项修改。在 94f0eb19d 仍复现存量模型 high 试答实际未发推理档。6f11b7424 改为逐模型传递，230a8ec23 复核通过。journeys 在真实 PA 输入发现旧弹窗说明，6c7480c2b 修正并复验。最新原生测试等待时间变化在 5b65caa47 复核。
- 旧 M1、M2 记录限其当时版本。M3 改用新版名册和配置，合并保留签名模式与配置回执、显式模型和差量验证、主轮占用与权限，不以新消息成功覆盖旧卡。#746 的 78b75a0e 在临时导出的 CLI 组合中保留原生环境合并、路径脱敏与本单的取消信号和进程回调，解决两处源码冲突后 45 项通过。此为局部兼容检查，不代表合入或完整发布组合。

| 问题 / 要求 | 能力与执行者 | 判断 | 原始证据与边界 |
|---|---|---|---|
| 创建、设置、签名、试答复用和额度 | change-code-review · integrate | pass | 真实回环 high 一次，同档创建无新请求，low 不复用。503 首项停止。PA 目录未就绪时禁止误测内置，失败提供重读和连接入口。创建和切换直接验证，主动重连仍确认中断。 |
| 用户已有 ChatGPT 登录 | change-code-review · integrate | pass | Codex CLI 0.177.3 真实回复。独立拒读普通与链接指令，登录路径可读，父进程原文件不变。macOS 有全局指令时仅验证进程加限制，其他平台无法隔离时仍走风险提示。 |
| 当前帮助与实际操作 | agent-context-review · journeys | pass | 隔离 PA aee5a387 第二轮 seq 75 读取，76、79 收到新版正文，83、84 回答并送达。普通切换额外零次确认，保留单会话、扩权与例外确认。 |
| Web、桌面、错误与并发保存 | product-journey-review、frontend-experience-review · journeys | pass | M3 下 create.log、switch.log、desktop.log、phone-compare.png。一次 Codex 验证后一次带票创建 201。ACP 拒绝和取消不提交，成功一次 PATCH。另一客户端先写后，本页 409 保留草稿。桌面为 Rust headless-host 与 Chromium。 |
| 服务配置与旧轮恢复 | product-journey-review · journeys | pass | requests.log 新增两项、改名、换一个 ID、换密钥、换地址分别 2/0/1/2/2。service.log 中 403 仅请求 deny。3f2eb8bc seq 27–28 新回复未覆盖旧中断，39–48 主动重试才读旧请求。遵从新指令未补发周报，仅证明回执独立。 |
| iOS 原生交互 | product-journey-review、frontend-experience-review · journeys | pass | iPhone 17 Pro 模拟器 26.4.1 新建 Global 与 PA 重连实测。atlas205e73 一条携票 applied 创建记录，只能核实提交次数。重连进度可取消，结果说明下次消息再连接。未测真机、主动点取消或原生并发冲突。 |
| 合同与镜像 | change-code-review · integrate | aligned | #747 新增具体内置模型，#748 改名免测、实际差量与 403 定位，首次新增风险与编辑首错阻断分开。 |

证据保留在本机 ~/.cache/nano-evidence/journeys/feat-939/M3/。实际内置和 Codex 已通过，Claude Code 网络不可达、Antigravity 连接失败，未记为真实通过。初始 7 秒目录启动多次超时，录像现场只在临时进程中将 Nano 目录 worker/node/RPC 预算调为 30/31/32 秒，模型和恢复期限未改。首次 ACP 切换成功后目录刷新曾失败，web-reloaded.png 复核重载后正确。独立节点试答及受控 API 计数使用原始时限。不代表打包 WebView、Windows 实机或生产性能。隔离 IM、节点、桌面宿主、模拟器均已回收。保留开发工作树和 Draft，不合入、不部署。

### M3 交付核对

- 实际同步 develop b63a7d612 后的候选为 36ceba57d。#748 的 4c939d33a 至真实合入点只增加 964 的审查记录，组合树无产品变化。#747 与 #748 的具体模型依赖保护补测分别在节点和 Web 通过。#745 的 people 两端 retained 依据见上表。签名与创建变化保留 #738、#739。
- 构建 IM、节点和依赖、Web、Rust 宿主、原生模拟器。Web 设置和通讯录 42 项、PA 16 项及新版模型引用测试通过。节点编辑和探测 27 项通过，串行 CLI 恢复 22 项通过。高负载时 DSH model-setup 两项原始目录时限超时，保留本地限制，由 PR 的跨包分片复验。原生两条旅程已独立审查，完整原生套件依赖远端 CI。
- 交付为面向 develop 的原 Draft #721。用户未授权合入、发布或部署。
