# refactor-1112 共享聊天面板与工作区技术方案

对齐 [motivation.md](motivation.md) 的 S1–S9。当前只交付设计。#882 合入并收到主线程实施指令后，先核对当时 origin/develop 与下列证据的差异，再记录实施前基线。

## Changelog

## 现状分析

### 涉及范围

以下路径相对 src/IM/frontend/src/features/chat，行号锚定 2dba889a3。app/router.tsx:41 懒加载 ChatWorkspacePage。Page 指 chat-workspace-page.tsx，Pane 指 components/message-pane.tsx。Page:2721 按会话 ID 挂载 Pane。Desktop 通过 apps/desktop/src/local_node.rs 的 resolve_active_ui_bundle 选择共享前端，浏览器直接加载 IM 静态产物。

| 当前入口 | 责任交织与具体代价 |
|---|---|
| Page:173–373、1113–1314、1423–1955 | 同时处理历史覆盖、跨会话事件、失权清退、来源定位。普通旧页与未读话题跳转分别写 cursor，最新页刷新还要保留已分页内容。 |
| Page:450–1112、1315–1422、1957–3202 | 身份查询、草稿替换、发送、群管理、提炼与侧栏布局互相捕获，移动副作用可能让旧操作作用于新会话。 |
| Pane:414–578、1182–1931 | DOM 位置、阅读计数、回底动画、历史锚点与本地已读恢复共用一组引用，布局阶段的执行顺序影响最终位置。 |
| Pane:588–1181、1933–2996、3202–3306 | 菜单、复制反馈、人物卡、话题与输入宿主共处，输入订阅或每次新建的回调可能刷新全部历史。 |
| Pane:2997–3201、3307–4477 | 气泡、引用预览、系统消息、回执、Markdown、提及、普通文本与交互卡混排，主区与话题共用部分渲染。 |

### 既有约束

只动上述两入口、同域新模块和相应测试。保留路由、数据格式、CSS 布局与可访问名称。无 Rust、服务端、契约、模型输入、内置技能或 CI 变更。按职责收口两个原文件和新增手写生产文件，目标各 ≤800 物理行，每个新增测试文件严格 <400 行。保留注释、正常格式、断言、现有测试及 CI 选路。禁止拆成编号片段、通用杂项、大转发层或把代码压进其他超限文件。

### 可复用能力

- 复用 chat-stream-reducer.ts 的事件解码与时间线合并。工作区 reducer 只负责组合动作。沿用 chat-read-cache.ts、use-membership-cache.ts、desktop-history-view.tsx、reading-timeline.ts 和当前 Query 键，不新增镜像缓存。
- 保留 composer-draft-store.ts、optimistic-send-store.ts 和现有 outbox。ThreadColumn、ToolCallsPanel、AvatarIdentities、streaming-markdown-blocks.ts 继续承担既有职责，不扩充其范围。
- 保留公共导出及测试注入入口。页面直接从消息导航模块导入共享操作，内部组件只依赖领域类型，避免经 Pane 反向导入。Vite 对 interactive-card.tsx 的特殊构建逻辑和懒加载恢复边界保持原位。

### 相关历史

bugfix-1079 修正了在途历史回拽、误拉和动态高度漂移。bugfix-1083 以主区引用 ID 选择订阅、头像按身份通知和代码块共享测量消除翻页放大。两者的修复记录与旧测试作为回归依据，历史耗时不当成本轮基线。

## 架构总览

Page 组织路由、访问与页面区块。Pane 组织当前会话的主区、话题和输入焦点。下图箭头表示调用或数据投影方向。用户命令经有限的领域回调返回各自拥有者。

~~~mermaid
flowchart TD
  Page --> Visit[访问资格和恢复]
  Page --> Timeline[历史与实时时间线]
  Page --> Locate[来源与上下文窗口]
  Page --> Rails[侧栏 群管理 提炼 任务与作品]
  Visit --> Timeline
  Timeline --> Locate
  Locate --> Pane
  Pane --> Scroll[滚动与阅读]
  Pane --> Rows[主时间线]
  Pane --> Compose[主输入与发送]
  Pane --> Thread[既有话题栏]
  Rows --> Bubble[气泡与正文]
  Pane --> Actions[菜单和复制]
  Locate --> Nav[消息定位事件与高亮]
  Bubble --> Nav
~~~

## 关键决策

1. **保留两个装配入口，按行为连续提交。** 一个 M1，串行完成下表。每步搬迁生产接线并验证对应场景，避免一次性替换 7,679 行。共享入口和会话生命周期存在顺序依赖，无独立并行写入面。
2. **每种状态只有一个拥有者。** 当前会话由路由和访问资格裁决，实时内容由工作区 reducer 投影，旧页请求归历史控制，DOM 锚点归滚动控制。上下文是独立区间，不能把实时尾部拼接到它。输入沿用现有仓库，保留受限子树订阅。
3. **新接口按消费点收窄。** 保留 Pane 入口调用兼容，左侧工具直接由对应页面区块消费。气泡只取单条消息、必要标量和稳定动作。禁止把全部页面状态经 Context、整包 props、hook 返回值或透传展开传播。沿用数据变化时才更新的引用，不用忽略实质字段的 memo 比较器。
4. **保持原有视觉和交互。** 没有待选择的画面或控件方案，直接用原版真实产品作对照，无新增原型。

## 接口与数据流

### 连续提交与模块边界

模块为职责建议，按下列接口组合，避免每个函数单独建文件。所列验证是每段完成时的最窄范围，最终再做全量。

| 段 | 实施落点与公开能力 | 逐段验收 |
|---|---|---|
| A 正文与气泡 | components 下 message-bubble 组合消息框、回执、话题入口和菜单触发，message-contents 按发送者和内容分派，message-markdown 管流式块与代码展示，message-inline-content 管人类消息、提及及链接。主区和话题复用原有正文分派。 | S5，消息、引用、交互卡和流式渲染测试 |
| B 主区投影与身份 | message-timeline 复用时间分隔、配置边界、乐观尾项和话题摘要。人物身份模块拥有资料卡定位与提及动作。头像和引用可用性按下文订阅。 | S5，memo、头像、引用过程和渲染计数 |
| C 滚动与导航 | useMessageScroll 持有状态、布局恢复和监听器，提取独立的手势判定、几何与锚点运算。阅读边界只消费跟随资格和目标 ID。message-navigation 提供定位通知、高亮和清除，供 Page、Pane 与气泡直接调用。 | S1–S4，回底、引用跳转、阅读和窄屏焦点 |
| D 交互与输入 | useMessageActions 控制菜单、复制尝试、转发与反馈归属，既有 components/message-actions.tsx 继续展示按钮和手势。主输入宿主订阅草稿并协调上传、发送、重编。Pane 保留 thread/root 切换、焦点归还、桌面重载前保存与相应布局。 | S2、S5–S7，草稿、乐观发送、引用与附件 |
| E 工作区时间线 | workspace-timeline 提取 Page 的 reducer、mergeMessageWithExisting 及审批合并。useChatHistory 管普通旧页请求、已纳入的旧 ID 和游标，供未读定位提交旧页。 | S1、S3、S7，旧页并发、消息合并、回执与配置边界 |
| F 访问和恢复 | useChatVisit 管访问判断、撤权和本地预览。实时订阅单独接入既有用户流，向同一时间线提交事件。会话生命周期统一协调清理 revision 与请求终止。 | S4、S6–S8，离线、撤权、迟到、切号与桌面恢复 |
| G 来源与定位 | useChatLocation 解析来源、未读根和双向上下文，向页面交付当前展示区间、提示、翻页及返回动作，复用 C、E。 | S3–S4，来源缺失、连续定位、话题与双向翻页 |
| H 页面其余区块 | 将群设置与成员操作、联系人和助手派生状态、提炼流程、任务栏与作品布局、侧栏和草稿冲突各归对应功能。Page 保留路由、窗口组织及共享资格传递，保持既有 Shell 和会话 key。 | S6–S9，全工作区集成与全量验收 |

### 阅读与导航的顺序

~~~mermaid
sequenceDiagram
  participant P as 主消息列表
  participant S as 滚动控制
  participant H as 历史控制
  participant T as 时间线
  P->>S: 用户上翻接近顶部
  S->>H: 请求上一页
  H-->>S: 加载开始
  S->>S: 布局阶段捕获可见行与偏移
  opt 用户回底或本人新消息要求跟随
    S->>S: 作废旧锚点并切换滚动意图
  end
  H->>T: 提交仍属于当前访问的旧页
  T-->>P: 头部插入内容
  P->>S: 加载完成的布局阶段
  S->>S: 先校验并恢复有效锚点 再按当前意图决定贴底
~~~

- 保持唯一 scrollStateRef。following 在高度变化时贴底，browsing 仅非向下且距顶不超过 min(600px, 可滚距离的三分之一) 时常规拉取。短屏补拉、返回旧位置补拉保留各自条件。程序写入仅在实际位移时登记，钳位和 content-visibility 高度变化不能误吞真实上翻或触发连拉。
- 距底 80px 的跟随判定与 200px 按钮阈值分开。短程 ≤1.5 屏平滑 jumping，scrollend 或 700ms 校正，远程直接贴底。滚轮、累计单指手势、滚动条或中键、非输入与非交互控件上翻键、显式定位可以打断。跳转中的未看计数成功归零，打断则归入浏览提示。
- 保留加载边沿捕获、恢复和 skipNextAutoScroll 的布局顺序。回底、换会话和本人发送跟随使旧 anchorEpoch 失效。提交发送意图与本人尾项变化配对，发送失败撤销挂起意图。保留桌面定位、返回阅读记录和显式定位优先级。卸载或换会话清掉监听、计时器及 RAF。
- 搜索、引用、正文、乐观引用和未读定位在滚动前发出 nano:chat-navigate-message。窄屏关话题先归还焦点，仅目标在视口上方时先通知，再沿用 nearest 滚动。保留 chat-pane-messages、chat-pane-message-list、data-message-id、thread root 与正文选择器的 DOM 归属。
- Page 用原 canTrackLiveReading 判断是否提供阅读记录和回调。Pane 仅在可见、following 且未被窄屏话题遮挡时上报主区，沿用 RAF 合并和 ID 去重。私聊优先 directReadThroughId，其余向后找非 relay 消息。非成员不写，话题沿用原回执与未读聚合。

### 访问、并发与恢复

- 路由向访问层提供账号、会话和定位意图。保持详情授权、首次访问、带锚点复核、桌面本地文字预览和在线活动会话的分界。展示权限不授予写入权限。显式拒绝或成员移除沿用清退入口，取消请求、清除相应缓存与阅读记录。瞬时失败保留已加载界面。重连、前后台和浏览器网络事件仍分别处理。
- 普通历史每页 50 条，保留会话与 cursor 去重、取消及清理版本校验。未读根定位保留独立跳转取消、最多 20 页、双 RAF 后定位与原结果分类。二者只共用已获准旧页的 ID 记录、prepend 和游标提交，不合并请求或改变各自资格检查。旧请求完成不能释放另一会话的加载状态。
- 来源详情、消息详情与上下文继续按现有访问身份及清理版本验证。显式定位按目标和 location.key 区分访问，around/before/after 用原无限查询。仅同 ID 内容可由实时消息校正，丢弃集合过滤消息及所锚定边界。区分首次缺失、续页缺失、被拒和暂时失败，返回最新时保留实时区间。
- 保持单一用户流订阅及原回调刷新方式，切换不重订阅放大。重置最新页前 flush 批量 delta，只有普通刷新保留已翻旧页，同时处理在途实时 ID、discard 与 reconcile，并保留 token、终态、审批、后台返回和配置边界。非当前会话也要更新对应读取缓存。清理或退出按原时序取消、清空并防迟到写回。

- 流恢复可能漏收 discard。保留 Page:1773–1789 的 onRecovery 顺序，重置话题刷新并取可见锚点，经 E 的历史控制清空旧 ID 保留资格，应用恢复快照的清理版本，后台刷新侧栏成员资格，移除当前会话的上下文查询，再等待当前会话权限复核，刷新话题、预览和命令。权限复核成功再刷新消息，暂时失败不卸载已加载正文和草稿，明确拒绝则清退。E/F 用同一旧页数据分别验证普通刷新仍可读、断线漏撤回后成功恢复不复活，以及暂时失败后再次恢复。

### 输入和渲染隔离

- 沿用按账号与会话隔离的 composerStoreFor、readingPositionStoreFor，主区和话题按原键订阅。保留 draftSeed 消费、上传去重与重试、替换确认期间的并发编辑、取消和失权处理。菜单和复制沿用会话代次、操作令牌及计时器，迟到反馈不能覆盖新操作。
- 桌面热重载的会话级监听及卸载清理留在 components/message-pane.tsx（原 681–686）。在 Desktop 直接监听 desktopWindowEvents.reload，调用 persistDesktopComposerDrafts 保存当前仓库。apps/im-server/tests/window-bridge-inventory.test.ts 只复制固定入口集，因此 D 段必须从仓根运行 pnpm exec vitest run apps/im-server/tests/window-bridge-inventory.test.ts，保留真实 provider 与原断言。S6 另外验证主区及话题有未提交草稿时触发桌面重载，核对保存、重开与换会话后的监听清理。
- 主列表内部沿用稳定 AvailableMessageIdsStore 和 layout 通知，ReplyProcessRow 只订阅相关 ID 掩码，ThreadColumn 保持独立。头像按身份原地通知。气泡的稳定动作读取最新目标，历史消息和未变化参与者保持引用。代码块共享 ResizeObserver，禁止逐块挂载同步测高。保留 Markdown 已完成块缓存、围栏解析、外链路由和作品提取缓存。

## 五端对齐矩阵

| 平台 | 处置方式 | 影响与验证投影 |
|---|---|---|
| Web | shared | Chromium 真实 IM 宽窄屏验证 S1–S9、性能与请求时序。 |
| Desktop (macOS) | shared | 同一前端产物，WKWebView 原生复核滚动、恢复、交互与性能，核验系统输入。 |
| Desktop (Windows) | shared | 同一前端产物，WebView2 复核相同旅程及平台输入，分别留证。 |
| iOS | platform-exempt | SwiftUI 聊天不导入这两个 React 入口，未改 iOS 交互包、协议与共享向量，核对最终路径及依赖。 |
| Node (macOS / Windows / Linux) | platform-exempt | 不修改节点、事件及发送协议，核对客户端请求和最终 diff。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 结构与实现 | S1–S9 的状态、调用链和测试是否完整，是否制造新的透传和重复权威 | change-design-reviewer 设计阶段，change-code-review 实施后独立审查 | 从 router 追至 Page、Pane、主区和话题，核对各段 diff、最终源码、物理行数、断言及扫描覆盖，复核竞态与计数测试确能抓住退化。 |
| 真实体验与性能 | 阅读、发送、恢复、系统交互及耗时是否保持 | frontend-experience-review、product-journey-review、performance-review，设计期检查方案，实施后同组独立实测 | 复用同一轮隔离 IM、受审客户端、版本清单与原始测量。真实 UI 操作至另一账号收件和重开确认，记录平台差异；结果与证据定位写 review.md。 |

**关键旅程录屏**：原有界面与流程不变，不另做功能演示。为判断瞬时回弹与切换残影，同场录 S1–S2、S6 短前后对照，Web 1280×800、390×844，桌面两端使用相同可用窗口并记实际尺寸。性能采样另轮关闭录屏。按 [录屏规范](../../../development/journey-recording.md) 仓外保存脱敏画面。

## 契约层增量 (delta-spec)

- IM：no spec delta。[聊天体验](../../../specs/im/web-chat-ux.md) 的分页、恢复、草稿、定位、Markdown 和事件连续性，[会话与消息](../../../specs/im/conversations-messages.md) 的权限、已读与话题，以及[桌面客户端](../../../specs/im/desktop-client.md) 的本地已读文字与身份隔离保证均不变。内部状态划分不增加消费者承诺。

## 风险与回退

将 layout effect 拆到子组件可能改变执行先后，将稳定动作重新包装可能引发整页刷新，宿主的已激活 UI 还可能掩盖实际测试版本。通过同层布局控制、计数测试与资产核验分别排除。发生偏差时暂停后续提交，定位首个异常段并逆依赖回退，复跑相应旅程和全量检查。既有缺陷单独报告，不在重构中改变产品语义。

## 一次性部署迁移

无。

## Runbook for Reviewer

本单只构建前端静态产物，无变更的常驻服务。以下为实施阶段的隔离验收入口，不接生产、Mini 或其他任务实例。

### 前置和启动

- 已核实本机固定 Node 24.22.1、主仓 Python 虚拟环境、Chrome 与 Crewden.app 可执行文件存在。先将固定 Node 和主仓虚拟环境加入 PATH，运行 python3 scripts/dev_host.py check，核对 pnpm 11.7.0、Playwright Chromium、测试模型和 daily 资源。使用独立依赖与构建目录。Windows 使用主线程协调的空闲交互机、同版本宿主和 WebView2，实施前检查会话、输入与隔离路径，未确认独占时不占用 #882 现场。
- 对实施前基线和最终候选分别构建，记录 SHA、dist 入口和资源哈希、宿主版本。沿用同一套脱敏数据生成方法、账号角色、窗口、浏览器和宿主版本。不能沿用已有桌面配置，已激活 UI 或 seed 的优先级可能高于开发目录。核对窗口实际加载的资源与本轮 dist 一致，错版样本作废。

~~~bash
pnpm install --frozen-lockfile
pnpm build
npm --prefix src/IM/frontend ci
npm --prefix src/IM/frontend run build
WT_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/chat-1112.XXXXXX")"
trap './scripts/e2e-down.sh --wt "$WT_ROOT"' EXIT
export IM_OFFICIAL_RELEASE_FALLBACK=0
./scripts/e2e-up.sh --profile daily --wt "$WT_ROOT"
source "$WT_ROOT/.e2e-ports.env"
curl -fsS "$IM_URL/health" >/dev/null
"$DESKTOP_BIN" --isolated-root "$WT_ROOT/desktop-test" --im-origin "$IM_URL" --dev-repo-root "$PWD"
~~~

浏览器打开 UI_URL。DESKTOP_BIN 指向对应平台真实宿主，Mac 取 app 内 Contents/MacOS/crewden-desktop，Windows 用真实 exe 与同样的三个参数、独立本地目录和该机对应的构建目录。隔离 IM 仅监听宿主回环，在获分配的 Windows 交互机上通过已有授权 SSH 通道将独立回环端口转发到测试宿主 127.0.0.1 的 IM_PORT，先从 Windows 核对转发地址的 /health，再将该回环 URL 用作 --im-origin，结束时关闭本轮转发，不对局域网开放监听。桌面重开仅复用同版本同场景根。若借用现场，启动方保持 shell 存活，所有独立观察结束后退出客户端、关浏览器、执行 ./scripts/e2e-down.sh --wt "$WT_ROOT"，核对端口释放并清理独占数据。按[运行隔离](../../../development/worktree-runtime.md)保留必要证据。

### 真实旅程与对照

1. 隔离双账号准备长群聊（至少 500 条，含代码、图片、头像、引用及话题），另有短私聊、空会话及只读入口。按 S1–S4 观察上翻两页、近远回底、上翻中断、补拉中发送、定位与返回。记录首行 ID/偏移、尾距、请求次数和另一会话的未读。用单独延迟旧页的诊断样本重现竞态，正常网络也必须走完整旅程。
2. S5–S9 先真实发送、另一账号收件，再切换草稿、外部消息追加、断网重连、桌面重开已读主区与话题、撤权与切号。用现有 daily 助手真实回复观察流式正文，记录组设置、只读、任务、作品、提炼和派生入口的结果。浏览器宽窄屏走全组，原生两端复查共享滚动、读写、导航、恢复和受影响系统入口。按[桌面原生验收表](../../../development/frontend-experience.md)逐项核对快捷键、右键、剪贴板、外链与实际受影响附件操作。文件收件可用已包含候选 UI 的宿主运行 node apps/desktop/tests/file-journey.mjs "$DESKTOP_BIN" "$PDF_SAMPLE" "$DOCX_SAMPLE"。核实接收方文件与归属。
3. 同平台前后交替，冷开以全新客户端首次可见目标消息为止，热切换从点击到目标正文可见，翻页按发起到首行稳定，打字按输入到可见字符，流式按增量到正文更新。分开记录网络和渲染，每项每版本至少 10 次有效观察，列原始样本、样本数、中位数、P95 和最大值。Chromium trace 比较超过 50ms 的主线程任务、布局和绘制，桌面按可用原生工具或逐帧录像记录交互延迟与抖动，明确精度。分离录屏观察和无录屏计时，不把助手生成耗时计作渲染。不得用 Chromium 内核测试代替桌面。若同平台中位数、尾部或长任务恶化，复测相同输入并用 trace 或渲染次数定位，可重复归因于拆分的退化须修复。
4. 保留原有性能断言。50 条旧气泡前插 10 条并追加 1 条，未变旧项零额外渲染，保留头像计数并用测试侧正文渲染计数独立观察旧消息 ID，避免仅靠头像缓存掩盖旧正文重建；引用可用性变化只更新关联行，头像只通知变化项；代码块挂载无逐块同步测高，打字与增量不重建历史正文。将真实与受控观察分开。缺平台或无法确认版本时写明缺口、资源原因和待补范围，通知主线程，不能宣称该端通过。

### 机器回归

在 src/IM/frontend 先执行 npm run test -- src/features/chat/components/message-pane.test.tsx src/features/chat/components/message-list-render-perf.test.tsx src/features/chat/components/message-pane-memo.test.tsx src/features/chat/streaming-render-and-polling.test.tsx，工作区逐段再执行 npm run test -- src/features/chat。新增用例优先覆盖跨段竞态与订阅隔离，按领域分文件，不复制已有断言。完整复跑 .github/workflows/ci.yml 的 frontend，包括共享契约构建、npm audit --audit-level=critical、npx tsc -b、npx vite build、npx tsx tests/team-membership.browser.ts 及 npm run test（含 pretest）。

仓根复核 pnpm inventory:contracts、./scripts/docs-check、python3 scripts/check_platform_parity.py --base-ref origin/develop、python3 scripts/check_desktop_acceptance.py --base-ref origin/develop、git diff --check origin/develop...HEAD 及 tests/contract 下 test_ci_change_scope_contract.py、test_desktop_acceptance.py、test_test_naming_and_size_contract.py。普通聊天路径不保证触发 Desktop job。检查最终文件路径、头像源码扫描、懒加载入口、CSS 与 DOM 选择器以及脚本未自动识别的系统动作。保留原有 CI 范围和门禁。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 共享聊天两入口按职责拆分 | #882 合入且获正式实施指令 | 串行 A–H | 上述 Page、Pane、同域新模块及对应测试 | [reviewer] S1–S9 按 Runbook 复核，浏览器与共享桌面真实交互、性能和前后画面有可追溯对照，缺口逐端披露。[worker] 每段可构建、窄测和最终全量检查通过，含普通刷新与流恢复差异、固定窗口桥契约、重载草稿及正文计数，状态和订阅唯一，行数与测试约束逐文件对账，不削弱 CI。独立审查调用链、职责、测试质量和性能，无可归因的行为或性能退化。 |
