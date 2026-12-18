# 设计审查

## Round 1

### Metadata

- reviewer target: `/root/design1008`
- review_mode: full
- mode_reason: 首轮独立审查，覆盖受审的首文档、staged design、delta-spec、骨架与产品组装链路。
- base: `390694678c442bdeaa585edc503d49b111ca5ef5`
- started_at: `2026-12-17T22:24:00+09:00`
- completed_at: `2026-12-17T22:28:21+09:00`
- duration: 约 4 分钟

### Verdict

Issues Found · 3 CRITICAL / 3 WARNING

### Coverage 与证据

- **草稿与界面设计。** `chat-workspace-page.tsx:2143–2154,2464,2537` 确认卡片与 PA 小任务共享目标会话的草稿入口。`interactive-card.tsx:96–109` 在调用前保存交互草稿并核查可交互性。应用内弹框适合放在共享入口，保留卡片流程，同时确保只有明确确认才写入目标草稿。设计中的取消焦点、Esc、展示目标、快照重验和独立发送已表达必要体验决定，无需另做原型。下载反馈需要回到操作所在界面可见，尤其是视频、预览和卡片图标场景，实施后需要画面走查。
- **下载和协议落点。** `attachment-link.tsx:39–54`、`attachment-preview-modal.tsx:424–451` 证实卡片和预览只观察到读取完成及触发保存，原视频下载复用 `AttachmentLink`。`message-image.tsx:13–42` 已对两个受保护资源路由做严格归一化。Rust 层负责持有下载目录、完成提交和系统打开动作合适，IM 继续鉴定资源读取资格。`tray.rs:389–429` 的产品主窗口拒绝 `mailto:`，额外的聊天专用入口可保留普通外链与 HTML 沙箱边界。没有一次性数据迁移，也没有模型可见状态或运行时工具变更。
- **复制、粘贴与平台。** `remote-access-page.tsx:237–244,339,543,554,597,615,763` 和 `solo-docker-export-dialog.tsx:364–374` 对应全部复制入口。`chat-composer.tsx:952–953` 复用 `use-attachment-upload.ts:49–62` 的事件取值与上传逻辑，现有 Web 测试有构造 PDF 粘贴夹具（`message-pane.test.tsx:1621`）。用 Finder 及资源管理器查实际输入的顺序合理，在证实缺口前无需增加系统剪贴板读取权限。矩阵对 Web、iOS 和 Node 的判定与组装入口一致。Windows 构建、合同测试和打包可以补足工程验证，产品实测仍按用户要求逐项记录缺口。
- **审查编组、骨架与主线范围。** 已选择产品旅程与前端体验专项，并有 1280×840 macOS 录屏条目。设计阶段没有执行产品 UAT。四个里程碑骨架只有 `.gitkeep`。拖放修复仍属 bugfix-1007，本单的流程门禁会覆盖以后同类原生变更。

### Issues

#### R1-C1 · 保存的原始资源、权限和完整性接口未定

`design.md:19` 把正文来源留为“复用已登记传输或经本地受保护代理”，也未说明验证长度依赖的字段。`host_server.rs:4349–4413,4502–4507` 的通用代理需要 capability，转发调用方授权并沿用团队 epoch。独立的保存 POST 不会自动继承这套授权和中断语义。真实 `media.ts:106–140` 两条原文件路由先做 IM 访问检查，再直接发送 `createReadStream`，这里没有显式设置 `Content-Length`。有的预览分支还持有缓存 Blob，旧路径会跳过新的原文件读取（`attachment-preview-modal.tsx:424–429`）。按现在的描述实现，正常分块响应可能全部被拒绝，也可能将缺少可信长度的短流提交为完整文件。

请选定一条权威的产品路径并闭合接口。写清受保护原文件 ID 与已验证会话如何绑定，正文完整性来自哪里，以及取消、会话失效和提交在哪一侧裁定。对正常无长度头的响应作出明确决定。设计应保证预览缓存或 tokenized 播放流不会代替用户所下载的原文件，并交代现有外部预览链接继续走浏览器或纳入何种可追踪范围。无需提供实现级状态图。

#### R1-C2 · 原生实测 Runbook 无法到达复制入口，也缺候选桌面包运行路径

`design.md:41,53–60` 选择 product-journey-review，唯一写出的入口是 `cargo build` 后运行 debug 主程序，再以 `--im-origin` 连接 `identity-im-fixture.mjs`。`host_server.rs:6684` 的测试确认该参数初始化 Remote 模式。默认 fixture 只启动普通 IM，未建立用户或双人会话（`identity-im-fixture.mjs:4–31`）。`solo-mode.ts:10–22` 与 `remote-access-page.tsx:274–280,882–904` 表明远程访问页需要 Solo 所有者，导出入口要求桌面宿主 Solo。这条路径无法验收用户指定的配对和导出复制。调试宿主可用于开发定位，真实桌面交付物的验收入口也应可运行。

请交接同一受审版本的候选包或 `Crewden.app` 生成及隔离运行入口。分别说明怎样建立可操作的双人聊天（包含话题、只读、卡片和故障附件）和可用的隔离 Solo 所有者工作区（包含可复制的配对、邀请与导出命令）。故障可由隔离 fixture 制造，动作仍应从实际主窗口和系统输入发起。Windows 缺 GUI 时保留逐项缺口，候选包和 CI 继续作为工程证据。

#### R1-C3 · 系统打开结果和下载安全标记缺少平台落点

`design.md:18–19,67` 承诺邮件无默认处理器可恢复、文件打开失败可反馈，并保留系统安全标记。`local_node.rs:1520–1556,1564–1609` 已有助手仅检查命令调用或进程创建，macOS 两处均忽略子进程的非零退出状态，Windows 仅等待 `spawn`。同时，新宿主直写下载目录绕过了现有 WebView 保存链。设计尚未说明这条自写链如何取得隔离标记，以及失败后是否还显示直接打开。直接复用现有助手，会把系统拒绝当成成功。直写后无标记仍提供打开，也可能放宽系统对下载文件的限制。

请明确两个平台可依赖的系统返回值及最小文件安全策略。成功反馈以系统接受打开请求为界，失败回到当前操作可恢复。下载文件沿用系统适用的来源安全标记，或明确无法保障时只提供文件管理器定位。可执行、脚本和关联可启动类型的规则由宿主执行，前端仅投影能力。保持通用 http(s) 与沙箱策略独立。

#### R1-W1 · Delta 缺归并操作和正确的既有条款锚点

`specs/im/desktop-client.md` 仅有 `### Requirement`，缺 `ADDED` 或 `MODIFIED` 归并段。保存已在 `docs/specs/im/desktop-client.md:117–152` 覆盖断流、大文本预览、HTML 安全响应和视频 Range。应明确保存反馈的归并方式，保留现有适用场景。既有草稿契约位于 `docs/specs/im/conversations-messages.md:780–795`，其中写权限、取消、未发送和与明确提交区分均适用。请用它锚定共享 UI 变化，必要时由客户端 spec 补充应用内明确确认。粘贴 `docs/specs/im/web-chat-ux.md:566–590` 已承诺真实系统文件和截图的行为，实测发现偏差才修改相应实现或适用条款。

#### R1-W2 · 并行里程碑缺邮箱接口交接，消息与预览的链接边界需明确

M1 的邮箱 UI 调用 M2 持有的产品合同、Rust route 和 generated 客户端，而 `design.md:64–69` 标二者无依赖并把邮箱端到端退出条件放给 M1。聊天正文 `message-pane.tsx:2939–2941` 与 `interactive-card.tsx:195–198` 另有独立 system 链接支路，人类消息的 Markdown 过滤在 `message-pane.tsx:3071–3077`。请界定本单覆盖的既有聊天链接表面，再写明唯一绑定和联调归属。可以把狭窄的邮箱组件、宿主和端到端测试放同一里程碑，或固定共享接口并把联调退出条件放到依赖二者的 M4。保持普通外链、HTML 沙箱和未承诺的自动识别行为边界。

#### R1-W3 · 门禁的证据来源和持久回归缺明确退出项

`design.md:21,68–69` 已有两端状态和证据字段。现有 `ci.yml:17–30,78–107` 可接 PR 归档检查或 tooling step，当前 `desktop-contracts` 和 `frontend` 不会提供原生系统输入到最终结果的配对证据。设计没有指定当前 PR 的哪份记录供检查读取、何时验证归档报告，M3 只列判定脚本正反例。M4 也未指出后续可重复运行的产品回归入口，容易让本单留下录屏和格式检查后就结束。

请选定一个现有的 PR/CI 检查入口和一份持久证据位置。说明可从 diff 确定的影响项如何合并显式申报，以及 CI 校验完结构后由 reviewer 核对真实输入与结果。至少交付一个可复用的本机 Desktop 回归入口，写明能自动化的原生关键段和须人工完成的动作。两个平台各行缺失或用 Web、mock、构建代充实测应有负例，明确写出的 GUI 缺口依用户要求保留。

### Author Resolutions

- R1-C1 accepted。桌面接口与验收细节明确鉴权、内部代理、完整流、无长度边界、取消与提交裁定。
- R1-C2 accepted。补充同版 .app、隔离 Remote 双人环境与 Solo 本机所有者的运行入口和边界。
- R1-C3 accepted。明确系统调用结果、安全标记和只定位降级。
- R1-W1 accepted。桌面增量为 ADDED，既有断流与安全约束保留。共享会话条款按 MODIFIED 归并。
- R1-W2 accepted。明确 M1 组件与 M2 接口绑定，M4 承接联调。
- R1-W3 accepted。指定 PR tooling 与 review.md，补持续原生输入或真实收件结果校验。

## Round 2

### Metadata

- reviewer target: `/root/design1008`
- review_mode: delta
- mode_reason: 下载认证及保存协议、平台系统副作用、产品验收 Runbook 和契约归并均有变动。检查修订和其产品入口，保留第 1 轮未受影响的草稿、粘贴入口与架构职责判断。
- retained_from: Round 1
- base: `390694678c442bdeaa585edc503d49b111ca5ef5`
- started_at: `2026-12-17T22:30:03+09:00`
- completed_at: `2026-12-17T22:31:15+09:00`
- duration: 约 1 分钟

### Verdict

Issues Found · 2 CRITICAL / 0 WARNING

### Coverage 与历史问题闭环

| Issue | Author Resolution | 本轮证据 | 判定 |
|---|---|---|---|
| R1-C1 | accepted | `design.md:74` 指定两个原文件资源类型、HTTP 200 完整流、分块无长度的行为、三条操作接口及取消裁定。授权与代理会话快照仍缺共享边界。 | still-open |
| R1-C2 | accepted | `design.md:77–78` 已有同版 `.app` 打包或组装要求、隔离 Remote 双人 fixture 与真实 Solo 所有者的启动方式。关闭 LAN 后无法生成若干待验证复制值。 | still-open |
| R1-C3 | accepted | `design.md:75` 指定 macOS 命令退出结果、Windows ShellExecuteW 及平台下载标记，缺标记或类型不适合时宿主仅允许定位。实施验收仍需观察真实系统反馈。 | closed |
| R1-W1 | accepted | 桌面 delta 明确 ADDED，共享聊天 delta 明确 MODIFIED 且完整保留原三条 Scenario。已有桌面预览、HTML、Range 及 Web 粘贴条款与新增承诺无冲突。 | closed |
| R1-W2 | accepted | `design.md:66–69,73` 明确 M2 拥有生成合同和 `openDesktopMail`，M1 负责两种现有渲染面，M4 联调。普通用户消息原有过滤和沙箱边界明确。 | closed |
| R1-W3 | accepted | `design.md:76` 指定 tooling PR 检查、关联 unit 的 `review.md`、高置信 diff 与显式申报、人工审查原始证据和可重复系统输入/文件校验。计划保留 Windows 缺口。 | closed |

### Issues

#### R1-C1 still-open · 授权对象与原文件代理需要使用同一上下文

`design.md:19,74` 指定调用 `handle_im_http_proxy`，通过 `authenticate_caller` 绑定用户与 epoch。现有 `authenticate_caller` 构造的 `VerifiedAuthIdentity` 只返回 `owner_id` 而未保留实际 `user_id`（`host_server.rs:62,853–911`）。通用代理再次自行从当前配置取 origin、storage key 和 epoch，再将原始 Authorization 转发（`host_server.rs:4380–4413`）。切服位于两次配置读取之间时，直接串接既有助手会让旧团队凭据被送往新团队，即使最后拒绝落盘也无法撤销这次转发。

请明确三条操作绑定实际当前用户身份，原文件获取复用代理的请求和传输逻辑，用同一个已鉴权、已快照的 origin、storage key 与 epoch 发起 GET 并控制终止。可以沿用现有 `handle_workspace_open` 在异步身份检查前取快照、检查后重新验证 epoch 的分工（`host_server.rs:3234–3247`），并将已验证快照交给发送侧，不需要新增代理服务。

#### R1-C2 still-open · Solo 验收配置会遮蔽配对和邀请复制

`design.md:77` 要求 Solo 关闭 LAN、禁用真实公网，同段要求在产品里生成测试配对和邀请。`local_im.rs:942–951` 显示没有 LAN 或有效 Tailscale Serve 后，`active_share_origin` 为 `None`。`remote-access-page.tsx:90–101,121–128,268–271,470–495` 以此值决定地址复制、生成配对及邀请链接入口。即便候选 `.app` 进入正确 Solo 工作区，也只可验收未开启时的提示或独立导出复制，用户指定的地址、配对、命令、唤醒和邀请路径仍不可达。

请写出能通过主窗口正常生成本地测试分享地址的受控网络条件和清理步骤，例如在隔离私网按授权临时开启 LAN。没有相应网络条件时应将这些具体操作记作缺口。候选包运行写入主 Runbook，去掉或明确标记前面只用于诊断的 debug 运行表。标准打包脚本在 `--skip-dmg` 时只生成种子（`scripts/package-macos-desktop.py:114–158`），如采用当前的独立 `.app` 组装方案，需要随实施交付实际入口和受审版本校验，也可直接使用已有完整打包入口。

### Author Resolutions

- R1-C1 accepted。固定 origin/key/epoch/user_id 快照贯穿认证、读取与提交，传输复用 im_proxy_request，不重新读目标地址。
- R1-C2 accepted。主表改用同版打包 .app。补充受控 LAN 条件和清理，无隔离网络时显式标注六项原生缺口并以受控组件测，单独验收可达的导出入口。

## Round 3

### Metadata

- reviewer target: `/root/design1008`
- review_mode: closure
- mode_reason: 修订限于上一轮未关闭的认证/发送上下文及候选应用和 Solo 验收条件。
- retained_from: Round 1（未变动的产品入口、职责和平台范围）、Round 2（R1-C3 与 R1-W1 至 W3 的关闭判断）
- base: `390694678c442bdeaa585edc503d49b111ca5ef5`
- started_at: `2026-12-17T22:32:14+09:00`
- completed_at: `2026-12-17T22:32:42+09:00`
- duration: 约 30 秒

### Verdict

Approved · 0 CRITICAL / 0 WARNING

### Coverage 与历史问题闭环

| Issue | Author Resolution | 本轮证据 | 判定 |
|---|---|---|---|
| R1-C1 | accepted | `design.md:19,74` 移除了直接调用会重新读取目的地的完整代理 handler。三动作检查客户端 epoch 和 capability，固定宿主 runtime origin、storage key、当前登录实际 user ID 与 epoch。用固定目的地的身份验证保留并对照实际 user ID，取原文件复用 `im_proxy_request` 的请求/网络路径，切换终止，提交前持锁复核。核对 `host_server.rs:62–65,4124–4135,4380–4387`，新增设计弥补了旧验证只返回 owner 与通用代理另取目的地两处缺口。 | closed |
| R1-C2 | accepted | `design.md:57–60,77–80` 主验收入口为同版 `.app`，Remote 使用双人 fixture，Solo 在独立根目录以本机所有者运行。核对 `$T/bundle.py` 确实从 seed 输出复制四项资源与已构建 Rust 宿主，独立检查基线 `.app` 的 `codesign --verify --deep` 通过，平台描述的 `source_commit` 是 `390694678c442bdeaa585edc503d49b111ca5ef5`。隔离 fixture 有真实 IM 的双账号与聊天初始化。`local_im.rs:942–951` 与受控 LAN 前置一致，Runbook 核实实际分享地址后才生成测试值，并关闭邀请和 LAN、检查回环监听及清理。在现有未确认隔离网络的情况下，六项分别记原生缺口，Solo 导出仍有可运行入口。 | closed |

### Evidence boundary

本轮检查的是设计、基线包的静态签名和版本元数据及真实入口的可达条件。实施后须对同版候选包执行操作并保存结果。Windows GUI 和需受控私网的复制场景缺口应在交付时继续逐项注明。

## Round 4

### Metadata

- reviewer target: `/root/design1008`
- review_mode: delta
- mode_reason: PR #795 因用户纠正撤销原下载体验验收。本轮仅审查后台生命周期、反馈、客户端契约与新增验收；下载宿主、权限校验和其他系统操作的既有判断可保留。
- retained_from: Round 3
- base: `b41ea2670b39cfaf8a8e1c351835d9bd208c13f8`
- started_at: `2026-12-18T01:22:28+09:00`
- completed_at: `2026-12-18T01:23:30+09:00`
- duration: 约 1 分钟

### Verdict

Issues Found · 0 CRITICAL / 2 WARNING

### Coverage 与证据

- **基线及方案落点。** `desktop-download.tsx:72–95,175–190` 独立核实下载状态归于每个入口，卸载主动取消，处理中的 `Dialog` 会铺遮罩。卡片与原视频共用 `AttachmentLink`，预览另调用同一 hook。`router.tsx:102–103` 和媒体对话框各有独立生命周期。`design.md:85–87` 让当前登录上下文持有操作、入口仅投影状态，可覆盖切聊天、滚动、关闭预览或视频而继续下载。`user-stream-runtime.ts:297` 已广播带 conversation ID 的失权事件，对应任务可定向清理。当前宿主的保存令牌及取消裁定可复用。
- **交互取舍。** 下载控制只在起点显示进行中和取消，主界面不额外弹窗或遮罩。结果用低打扰的提示，成功短暂保留，失败可恢复。这些决定与用户对输入连续性的要求一致。两端沿用同一交互语义，无需单独画完整原型，实际反馈位置和焦点是否稳定由实施后原生录屏及操作判断。
- **验收及归并。** `design.md:41–43,88` 仍选定代码、前端体验和产品旅程，明确在同版原生桌面用延迟的文件响应验证真实发送与未发送草稿，核对本地字节和完成提示。`review.md` 所列 d477ba437 的落盘验收可作基线，不能证明修订后的输入连续性。PR 相对 develop 的基线新增 `桌面系统操作反馈真实结果`，ADDED 段继续适用，邮件与剪贴板 Scenario 保留。两个警告仅涉及新增契约的表述和界面投影。

### Issues

#### R4-W1 · 现有预览模态打开时，短暂提示须可见且可操作

`design.md:87–88` 同时规定成功提示数秒消退、有定位或打开入口、已有预览保持打开，但验证只明确「关闭预览后继续」。`attachment-preview-modal.tsx:469–475` 与 `message-video.tsx:455–465` 均使用 Radix 模态对话框。如果共享提示直接挂在外层，模态的焦点和交互限制会让其按钮无法在预览内操作，提示还可能在关闭预览前消失。

请写清同一结果在主界面和仍打开的预览何处呈现。可以让仍可见的预览投影同一结果，关闭时由主窗口接续显示。底线是提示可见、动作可达、不会重复显示或自己改变当前焦点。原生验收补一条保留预览直到完成并操作定位的分支，保留现有关闭预览和切聊天的分支。

#### R4-W2 · 来源聊天和当前登录上下文需要分开表述

`specs/im/desktop-client.md:7–8` 一边允许切换聊天后继续下载，一边规定仅允许操作「当前会话本次保存的文件」。`design.md:47` 也只写「当前会话」。按聊天会话理解时，用户切到新聊天便不能定位后台刚存完的旧聊天文件，与 `design.md:85–87` 描述的同一登录上下文结果相冲突。

请将授权写为本次由同一登录上下文发起的受限保存，且来源聊天权限仍然有效。这样可保留跨聊天定位，同时在退出、切账号、切团队或来源失权时废弃结果和权限。

### Author Resolutions

- R4-W1 accepted。Radix 限制外部交互，设计修订要求在预览或视频内承载同一结果，并实测保留预览直到完成与提前关闭两个分支。
- R4-W2 accepted。设计风险段和 delta 明确登录上下文与来源聊天失权的不同边界，普通聊天切换保留定位。

## Round 5

### Metadata

- reviewer target: `/root/design1008`
- review_mode: closure
- mode_reason: 变更限于预览里的完成提示与实测分支，以及下载结果的登录和来源权限边界。
- retained_from: Round 4（后台任务、状态反馈与原生验收范围）、Round 3（既有宿主及其他系统操作）
- base: `f7c962a15b1e1301f9af714f250f6a103c0a3e41`
- started_at: `2026-12-18T01:24:14+09:00`
- completed_at: `2026-12-18T01:24:36+09:00`
- duration: 约 20 秒

### Verdict

Approved · 0 CRITICAL / 0 WARNING

### Coverage 与历史问题闭环

| Issue | Author Resolution | 本轮证据 | 判定 |
|---|---|---|---|
| R4-W1 | accepted | `design.md:87–88` 指定预览及视频放大的对话框内部承载同一提示，关闭后由应用外层接续显示，保持现有焦点，不重复提示。`attachment-preview-modal.tsx:469–475` 与 `message-video.tsx:455–465` 的 Radix Content 提供相应挂载位置。M4 新增保持预览直至完成并从中操作定位的原生分支，同时保留提前关闭、切聊天、继续输入和实际发送。 | closed |
| R4-W2 | accepted | `design.md:47,85–86` 与 `specs/im/desktop-client.md:6–8` 统一约束，同一登录上下文可以在切换聊天后获得结果，来源失权时清除对应任务和操作入口。`user-stream-runtime.ts:297` 广播来源聊天 ID，已有宿主凭据继续校验会话与文件身份（`system_actions.rs:439–467`）。来源权限处置不依赖选中的聊天。 | closed |

### Evidence boundary

本轮核对修订设计、现有产品入口和拟执行的验证。切换聊天后的输入、定位及两种预览分支仍须以实施后的同版原生客户端证据验收，并逐项记录平台缺口。

## Round 6

### Metadata

- reviewer target: `/root/design1008`
- review_mode: delta
- mode_reason: 用户再次调整下载反馈的位置，并新增跨重启保存记录、真实进度和原附件交互。仅复核变化涉及的接口、状态、体验和验收，不重审其余系统操作。
- retained_from: Round 5（同一团队和账号、来源失权、既有预览操作）、Round 3（保存来源与受限系统操作）
- base: `d56d664bea3cffef001fd8d16c95a504c54ddbbd`
- started_at: `2026-12-18T01:52:58+09:00`
- completed_at: `2026-12-18T01:54:00+09:00`
- duration: 约 1 分钟

### Verdict

Issues Found · 1 CRITICAL / 1 WARNING

### Coverage 与证据

- **原附件反馈。** `incident.md:13–25,50–53` 保留用户要求原附件就地显示及原位打开、不阻塞背景传输、跨重启保留的决定。`design.md:85–90` 取消共享浮层，以当前附件为进度、结果、失败和本地操作的承载点，继续支持原预览或视频播放。当前浮层确由 `providers.tsx:119` 组装，`desktop-download.tsx:149–169` Portal 到预览或 document.body。`attachment-chip.tsx:135–170` 已有独立预览和下载入口，文件预览和原视频各有自己的操作区，适合直接投影该资源状态。已选定卡片主点击、右侧定位及右键动作，实施后在真实密度和键盘焦点下验证即可。
- **跨团队隔离及状态查询。** `design.md:86,88–89` 用团队、用户、资源标识分区本地记录，当前前端任务跟随登录上下文，既有会话失效事件可清除晚到任务；前端仅提交受保护资源标识，文件路径由宿主从已保存记录生成。`messaging.ts:717–733` 的正常跨聊天发送会授权并将转发附件归一为目标资源，按资源键投影能区分不同附件。delta 与新需求吻合，仍保留背景传输、定位、关闭预览不取消和已知安全限制。
- **验收。** `design.md:91` 明确以同版真实原生桌面在慢传输中发送、切聊天与输入，再验原位完成、预览分支、退出重启后打开定位、文件移走和账号隔离，继承第 5 轮原生证据标准。此前浮层的任何录屏都只能作为对照。

### Issues

#### R6-C1 · 重启后查询结果到文件操作的接口尚未闭合

`design.md:19,74` 仍规定 `attachmentAction` 接受 `download_id`，`design.md:88–89` 的记录写明实际文件名及系统文件身份，`attachmentStatus` 仅称返回“已保存结果”。现 `system_actions.rs:253–270,381–404,439–467` 依赖进程内 `Receipt` 的随机 ID、当前 Session、`Instant` 和 `same_file::Handle`；重启后集合为空，原 Handle 也不能从记录反序列化。按现描述可以显示「已下载」，却没有明确途径拿到能跨重启恢复的本地操作凭据并解析到相同文件。

请明确 `attachmentStatus` 如何从持久条目返回可用于 `attachmentAction` 的凭据，及后者如何在当前团队、账号与运行 epoch 下解析它。沿用原 DTO 即可说明状态返回同形的 `{download_id,file_name,path,can_open}`，凭据对应持久条目或在状态查询时重发。说明可持久比较的系统身份来源，例如 macOS 的设备与 inode、Windows 的卷和文件 ID。继续用已保存的合法文件名与下载目录组合，无需新增确认或面向前端的本地路径权限。

#### R6-W1 · 文件已保存而记录写入失败时，产品结果需区分

当前宿主在 `system_actions.rs:247–271` 先提交文件，再创建内存结果。修订后增加客户端私有目录的独立写入，`design.md:89` 的「写入不完整不报成功」未说明是哪一次写入，也没有定义文件已提交但记录保存失败时用户会看到什么。两个位置可以有不同的权限或空间状态。若套用现有「文件未保存」重试，实际文件已存在，用户可能无意制造重名副本。若直接报持久成功，重启后入口会消失。

请写明先后顺序及最小恢复路径。文件已落盘而本地记录未写成时，告知实际文件已保存和位置，并提示记录暂未保留，保留用户文件。无需为两个目录加入事务或自动再次下载。

### Author Resolutions

- R6-C1 accepted。设计末段补全持久凭据的生成、按当前团队账号恢复和操作时验证的链路，并写明两端文件身份来源。
- R6-W1 accepted。设计末段区分文件已提交与索引写入失败，保留本次操作和准确路径提示，不自动重复保存。

## Round 7

### Metadata

- reviewer target: `/root/design1008`
- review_mode: closure
- mode_reason: 修订限于持久查询与本地操作的接口，以及文件与记录两种写入结果的反馈。
- retained_from: Round 6（原附件交互、持久范围及原生验收），Round 3（会话验证和受限系统调用）
- base: `110758a7cf34e62429067201702cd59c8de32640`
- started_at: `2026-12-18T01:54:34+09:00`
- completed_at: `2026-12-18T01:54:51+09:00`
- duration: 约 20 秒

### Verdict

Approved · 0 CRITICAL / 0 WARNING

### Coverage 与历史问题闭环

| Issue | Author Resolution | 本轮证据 | 判定 |
|---|---|---|---|
| R6-C1 | accepted | `design.md:88,92` 指定团队及账号分区的资源摘要查询、返回的 `download_id` 与文件信息，以及 `attachmentAction` 按资源摘要查找并匹配完整标识。每次保存的随机标识可使旧结果与后一次保存区分，macOS 设备与 inode、Windows 卷及文件 ID 可在重启后复核。当前 `system_actions.rs:439–467` 的入口仍在宿主验证当前会话、文件身份与打开限制，新的持久查询可替换对内存限定 `Receipt` 的查找。 | closed |
| R6-W1 | accepted | `design.md:92` 明确只有成功落盘才有实际位置，随后记录写入失败时仍保留本次运行的打开操作与准确路径，原附件处提示重启后可在下载目录查找。现有 `system_actions.rs:253–270` 在文件提交后可构建进程内凭据，能承接此临时回退并保留实际文件。 | closed |

### Evidence boundary

本轮关闭设计问题。实现后须验证原附件操作、退出重启后恢复，以及记录写入失败时的实际落盘与反馈。未实测平台按原约定报告缺口。

## Round 8

### Metadata

- reviewer target: `/root/design1008`
- review_mode: delta
- mode_reason: 新增已下载文件的默认端内预览和宿主读文件接口，复核来源选择、HTML 沙箱、契约和新增原生验收。保留原位下载进度、持久凭据和显式系统操作的既有判断。
- retained_from: Round 7（跨重启保存记录与绑定）、Round 6（原附件下载状态）
- base: `ca042372f695788143e8b7fc0a9740938fb01fa9`
- started_at: `2026-12-18T11:37:11+09:00`
- completed_at: `2026-12-18T11:38:20+09:00`
- duration: 约 1 分钟

### Verdict

Issues Found · 1 CRITICAL / 2 WARNING

### Coverage 与证据

- **用户旅程与当前落点。** `incident.md` 保留用户避免默认跳出 IM、优先使用已下载副本的决定。`attachment-chip.tsx:221–247` 证实现有桌面卡片优先系统打开，文件预览弹层已经存在。`design.md:96–97` 将主点击和右键预览统一，还保留显式系统打开和定位，以及不支持预览时的信息入口。现有组件与交互已足以承载，无需另做原型。后续以同版原生 App 观察从卡片进入、关闭和从工具栏显式打开。
- **宿主读取路径。** `system_actions.rs:460–489,571–595` 已有按团队、用户、资源摘要和精确 `download_id` 解析保存记录并核对实际文件身份的链路。让只读预览复用此链路，从已验证的文件句柄读取并限制大小，可避免新增前端任意路径访问。普通 Web 与图片、视频原有播放入口按设计继续沿用。
- **验收分工和证据边界。** `design.md:99` 保留独立代码、体验与产品旅程核查，要求同版真实原生应用阻断源文件后仍预览、验证右键与丢失副本的恢复，保存操作录像和网络证据。当前计划验证无需从 IM 取得附件字节，尚未计划在整段 IM 连接不可用时也能建立身份，因此产品实测应区别这两种条件。

### Issues

#### R8-C1 · HTML 的 URL 桥与响应安全策略无法直接继承到 srcDoc

`design.md:98` 指定用 `srcDoc` 加载本地 HTML，并复用 CSP 和桥。现有父层由 `html-preview-bridge.ts:243–249` 给 iframe URL 添加 `bridge_nonce` 与 `bridge_parent_origin`，服务端静态脚本在 `apps/im-server/src/html-preview-bridge.ts:125–138` 从 `window.location.search` 读取，缺少参数就不连接。`srcDoc` 没有这两个 URL 参数。同样，`apps/im-server/src/media.ts:211–223` 将 CSP 等隔离规则发在 iframe 的 HTTP 响应头上。原始字节经 fetch 后赋值给 `srcDoc` 时没有继承该响应头。只移动共享常量会让本地 HTML 的链接失效，并失去既有网页内容策略的落点。

请确定可执行的本地 HTML 加载路径。采用 `srcDoc` 时，说明如何在附件内容之前应用产品控制的 CSP 和注入每帧 nonce/父来源，保留实际 iframe 的 opaque-origin sandbox 与父层校验，明确源码模式读同次本地内容。也可采用仍由受限宿主页面输出必要响应头的等价路径。补真实桌面证据判据，预览中的合法外链可经原路径显式打开，附件内容无法访问 IM 父窗口或凭据。

#### R8-W1 · 恢复记录期间立即点击可能被冻结为在线预览

`design.md:97–98` 规定本地优先，并在打开时冻结来源。`desktop-download.tsx:210–231` 在组件挂载后异步排队查询已下载凭据，`file=null` 同时表示尚未查完及明确无副本。若照当前选择，重启后刚看到消息就点开时可能直接走线上，用户等待网络或看到预览失败，随后查到本地也不会生效。

请将冻结点放在本地是否可用已判明之后。可以复用加载中的本地状态查询，或者让预览动作直接先尝试宿主本地解析，明确无副本后再走既有在线路径。验收加一条刚重启或刚回到聊天即点击，同时阻断附件回源。已有预览送出下载后仍保持打开时来源。

#### R8-W2 · 本地字节保证应与现有图片和视频入口区分

delta 的同一 Scenario 从卡片、预览弹窗或视频下载开始，随后承诺「点击已下载文件默认在应用内从已保存副本预览」。`design.md:96,98` 只为文档弹层类型提供本地读取，明确保留图片和视频当前取流。当前 `attachment-chip.tsx:113–138` 将它们交给独立的图像和视频入口，若把契约现文应用到视频，设计没有交付相应本地取流。请标明文档预览使用本地副本，并说明图片、视频的本轮适用范围，避免后续验收一边要求本地播放一边排除其观察。

### Author Resolutions

- R8-C1 accepted。设计末段明确 srcDoc 的 CSP、sandbox、受控脚本参数、同一原文与外链验证。
- R8-W1 accepted。无已知凭据时先查 attachmentStatus，确认来源后才冻结，并验证早点击。
- R8-W2 accepted。delta 限定文档卡片本地读取，图片和视频保留原取流行为。

## Round 9

### Metadata

- reviewer target: `/root/design1008`
- review_mode: closure
- mode_reason: 修订限于本地 HTML 的 CSP 与外链桥、预览来源选择时序，以及两类媒体入口的契约范围。
- retained_from: Round 8（卡片与预览交互、宿主读取和产品验收分工）
- base: `85e31a5b593cfae2a1361cac5ddbde70ebb65988`
- started_at: `2026-12-18T11:39:18+09:00`
- completed_at: `2026-12-18T11:39:37+09:00`
- duration: 约 20 秒

### Verdict

Approved · 0 CRITICAL / 0 WARNING

### Coverage 与历史问题闭环

| Issue | Author Resolution | 本轮证据 | 判定 |
|---|---|---|---|
| R8-C1 | accepted | `design.md:101` 明确受控 meta CSP 和桥先于附件字节，iframe 属性提供 sandbox，父层把同一 nonce 与父来源传给本地桥，线上保留 URL 参数和响应头。核对 `html-preview-frame.tsx:104–114` 与 `html-preview-bridge.ts:180–223,243–249`，既有 sandbox 和父层来源、nonce、文档 epoch 与链接校验可用于本地形态。设计同时指定源码复用同次本地读取，原生验收覆盖脚本隔离与受控外链。 | closed |
| R8-W1 | accepted | `design.md:100` 明确等待已下载记录的查询才决定并冻结来源，覆盖 `desktop-download.tsx:210–231` 查找尚未完成时没有凭据的真实时序。重启后立即点击的验收保持身份服务可用并阻断原始附件请求，能区分本地命中和提前回源。 | closed |
| R8-W2 | accepted | `specs/im/desktop-client.md:5–8` 将从已保存副本预览限定于文档卡片，图片和视频沿用既有播放方式，与 `design.md:96` 和 `attachment-chip.tsx:113–138` 的入口分工一致。 | closed |

### Evidence boundary

本轮只批准设计。实际文件源、原生预览行为及本地 HTML 的隔离和外链仍需按同版候选客户端验证，记录各端缺口。
