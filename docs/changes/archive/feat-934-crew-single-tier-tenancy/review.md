# feat-934: 独立审查与交付记录

## 范围与版本

- 范围：一个 IM 服务一个团队、准入/对象隐私、迁移、Web/Desktop/iOS 加入体验与随包手册；按 design 的 G1/G2/G3 编组。
- executed_base: `d88e1b320`；目标分支 `preview/desktop-solo-all-phases`，2026-12-12 已重新 fetch 确认未前移。
- M1 validated_at: G1 `f174a81be`，G2 `54b4f6acf`，G3最终真实包 `ac303c3d8`；实际版本差异与补验见 [M1 review](M1/review.md)。M1 已 Approved。
- M2 validated_at: G1 `70a5de139`（代码）/`ef829c0c6`（最终delta和15份规范预归并）；G2 `3910ae2bd`，三份随包参考手册已实际投影并独立问答闭环；G3 最终 `70a5de139` 真包持续运行16分13秒后新申请通知/点击通过；代码后续仅文档收口。
- 整体结论：**Approved**。实施、独立代码、Context、真实产品旅程与前端体验均已收口；15份canonical与独立审查预览逐字节一致。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| M1 单层权限、迁移、准入与跨团队功能 | change-code-review；feat934_m1_code_review；独立 full+closure | pass | f174a81be 无存活 findings，模型导入修复/部署顺序已复核；详见 M1 review |
| M1 默认范围与随包手册实际可见内容 | agent-context-review；feat934_m1_context_review；独立 full+closure | pass | DSH实际手册读取+回复；Solo Codex CLI真实创建owner_only；详见 M1 review |
| M1 指定真实旅程与全端体验 | product-journey-review + frontend-experience-review；feat934_m1_journey_review；独立 full+closure | pass | 真实 macOS 包、共享Web、iOS模拟器与Docker原始CI；ac303c3d8模型导入复验成功 |
| M2 加入体验代码、契约与最终delta | change-code-review；feat934_m1_code_review；独立 full+closure | pass | 70a5de139 代码与ef829c0c6 delta无存活findings；认证127/127，tray3/notification7；15份规范归并逐字节匹配独立审查预览 |
| M2 随包加入指引实际可见与理解 | agent-context-review；feat934_m1_context_review；独立 delta+closure | pass | 3910ae2bd真实DSH读取及产品回复，已登录iPhone导航缺项关闭；原始证据/tmp/feat934-context-evidence/m2/ |
| M2 加入/等待/审批/恢复与原型对照 | product-journey-review + frontend-experience-review；feat934_m1_journey_review；独立 full+closure | pass | 1280/390、真实Web/Desktop/iOS通过；用户授权preview通知后实测显示/点击/去重通过，70a5de139同PID自然驻留16分13秒后新申请通知及点击审批通过 |

## Findings 与关闭

M1 历史问题与完整关闭证据保存在 [M1 review](M1/review.md)，无存活项。M2 G1/G2/G3 已关闭下列问题；无存活阻塞项。

- G1-M2-01：OAuth 授权期间邀请失效/需要邀请的返回码遗漏，已导向 /join 对应状态，先红后绿回归。
- G1-M2-02：显式空邀请码被误当公开申请，现区分参数缺省与空值，空/全空白进入失效邀请页。
- G1-M2-03：访客缓存的旧加入策略未刷新，现 Join/Register 挂载重验；Register 在可能触发旧策略跳转时等待本次读取，stale closed/setup 两用例均覆盖。G1 5fd125855 定向关闭。
- G1-M2-04：iOS 确认弹窗消失后异步读取空 pending，现捕获 presenting 的邀请值；模拟绑定清空的原生回归10/10，真实HTTP9/9。实际按钮由G3观察。
- G3-M2-01：/join 直接导航和刷新返回404，现纳入服务端SPA入口，直接/join及失效变体回归4/4。活共享实例已刷新，等待G3亲验关闭。
- G2-M2-01：真实PA未说出已登录iPhone可达入口，手册改为“我→设置（齿轮）→加入其他团队”，明确确认/匿名预检/切服及退出旧会话边界。reviewer亲读第12轮seq390/392、request394及回复a112bbe0990144088f8302cad40f8853，最终Approved；原件见m2/closure-index.json。
- 契约校正：保留company_membership_required wire名、明确待审批分页、本人内部群默认私密但非强制、单人本机PA默认私有；15份增量已由G1判aligned。
- G3-M2-01 已由真实浏览器复验关闭，/join可直接进入和刷新。
- G3-M2-02：真实窗口已失焦或最小化，但宿主仍沿用focused缓存导致通知被抑制。edc7987b4改为读取Tauri实际visible/minimized/focused；G1审读锁与线程边界并复跑9项，G3真包验证失焦false、最小化visible/focused均false，焦点问题关闭。
- G3-M2-03（环境授权待验）：正式Crewden与测试包同bundle并行时，usernoted记录已投递但legacy回调来源冲突。未动正式实例；复制测试包，仅改变独立bundle标识/显示名与adhoc签名，Resources5份逐hash一致、去签名MachO SHA256一致。独立Crewden Review934真实新申请已触发系统首次通知授权提示。按cua-driver SKILL规则7“User/system permission prompts belong to the user or trusted host.”未代点权限；root已向用户请求处理。不能将权限提示本身算作申请通知与点击验收通过。

## 回归与运行边界

- 完整运行时1531项首轮1480通过/49失败/2既有跳过；49项对照复跑当前7通过/42失败、干净preview基线5通过/44失败，当前42失败全部基线共有，当前独有0。独立G1已读原始JSON，不修改无关产品或弱化断言。详见 [基线对照](M2/regression-baseline.md)，不能宣称全仓CI全绿。
- Python工具318、Node架构/契约21、Web全量1728及后续认证127、Rust全部library项与显式HTTP/Node集成、iOS34及后续10+9、生成契约、build/typecheck、ruff、平台检查均有通过证据。Windows可执行/DACL专项在macOS按既有条件跳过2项，本轮未运行Windows实机，不把此项记为通过。
- 最终真实Docker CI [48820355920](https://github.com/Mrchen116/nano-multiagent/actions/runs/48820355920) 在edc7987b4成功；原始job150107206106记录ALL DOCKER RUNTIME SMOKE TESTS PASSED，空白初始化与导出迁移真实容器通过，仅validation_only，无镜像发布。
- G3完整报告 `/Users/czj/.cache/nano-evidence/journeys/feat-934-m2-g3/README.md`；单人仅owner开启公开申请、有pending后关闭申请仍可审批、跨源确认、Web/iOS分页、真实iOS邀请切服与自动进入均已亲看。

## 流程收口

- 重要目标和关键设计覆盖：M1/M2 全部完成，G1/G2/G3 Approved。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对：15份delta已归并canonical，23新增/44修改/14移除；独立G1 Approved且实际文件逐字节匹配受审预览，docs_check通过。
- 版本变化后保留 / 补验：按真实 diff 判定，见每项记录；不以提交号改变机械重跑全部。
- 关键旅程录屏：M2目录下 `01-desktop-invite.mp4`（120秒）、`02-public-application.mp4`（101秒，双视角明确独立时间线）、`03-reject-recover.mp4`（91秒），均正常速度、完整解码并已自看关键帧；M1原始视频保留。
- 测试资源：全部依赖现场的观察已完成，由root回收本轮daily栈、独立preview与专属模拟器；正式Crewden与其他任务现场不在回收范围。回收结果另记交付收口。
- 交付范围：完成 unit 后提交到用户指定 preview 目标的 draft PR，等待必需CI；不自动合并，不部署生产。worktree在PR合入前保留。

## 通知补验进展（用户授权后）

- 用户明确回复“我允许”后，仅开启独立 Crewden Review 934 的通知权限；正式 Crewden 未修改。真实新申请已弹出系统通知，点击进入聊天审批，处理其他申请未重复通知同一申请。
- 长时间常驻发现 pending 快照沿用启动时 access token；`70a5de139` 复用现有串行刷新机制，在 admission 快照读取前更新凭据。真实HTTP回归先红后绿7/7，G1已独立Approved；没有改变WS会话或新增刷新循环。
- 最新安装包构建与DMG打包成功（DMG SHA256 `7bfc7ddc8445a3d38cb8d79b05266abe3354274742c7b826333743f6fa31f44c`）。G3于01:41:31 JST在独立身份下确认最终包，保持原会话自然等待15分钟后复验。
- G1已独立核对最终15份canonical预归并：23新增、44修改、14移除，Requirement归类、Purpose、索引和链接均通过；工作树规范尚未归并。

## 最终通知闭环与证据有效性

- G3在2026-12-12 01:57:25 JST实际提交m2_after_idle，距离同PID87392的启动时间16分13秒；原生banner立即出现，真实鼠标点击进入Join requests浮层54项。原件为G3目录下native-after-idle-banner/approvals截图及native-after-idle-delivery-click.log。
- 提交前应用自然刷新过shared会话（01:56:17），提交后快照刷新时间01:57:25；没有人工重启、切服、注入token或改时钟。此观察证明超过15分钟的真实产品会话仍可通知，不宣称期间绝无内部重连/刷新；过期token路径由先红后绿的真实HTTP7/7回归另行覆盖。
- G3历史通知权限等待、焦点与令牌缺陷均已关闭。此前视频记录的邀请、申请和拒绝恢复行为未受最后Rust通知修复影响，沿用其真实录像；最终通知另有新包实测。
- 基线共有42项运行时失败仍单独列于M2/regression-baseline.md，不纳入本unit已修复成果，也不宣称全仓CI全绿。Windows2项在macOS跳过，未作Windows实机通过声明。
- 原始测试结果119份保存于 `/Users/czj/.cache/nano-evidence/tests/feat-934/`；Context证据另存 `/Users/czj/.cache/nano-evidence/context/feat-934/`（未收录auth.json）；迁移、iOS及早期G3原件保存在 `/Users/czj/.cache/nano-evidence/raw/`。原临时路径在清理后不再作为活运行入口。

## 交付收口

- canonical 15文件与独立受审预览逐字节一致；归档后文档检查248个维护源/76路由通过，平台对齐252个变更文件通过，完整归档校验通过。
- 全部产品观察完成后，通过内部shutdown停止独立Desktop及其管理的Node/本机IM，通过e2e-down停止daily栈。已核实本任务进程退出，专属模拟器DF35853D-07A6-4D38-A87B-29ED566DE68F关闭并删除。
- 已删除本轮独立preview安装、临时Desktop/模拟器构建、隔离runtime/config/凭据与原始临时采集目录；必要证据保存在上述仓外长期位置。正式/Applications/Crewden.app PID50137仍在运行，未操作其他任务模拟器。
- 最终DMG保留于 `/Users/czj/.cache/nano-evidence/packages/feat-934/Crewden-Desktop-arm64.dmg`，仅为本次验收产物。开发worktree保留供未合入PR审查：`/Users/czj/.codex/worktrees/feat-934/nano-multiagent`。
- PR目标为preview/desktop-solo-all-phases，草稿，不自动合并或部署；远端检查状态以PR当前记录为准。

## 首轮远端CI补正

- Draft PR [716](https://github.com/Mrchen116/nano-multiagent/pull/716)，首轮ad635c358的归档、文档/平台/Python、类型/契约、前端、macOS和Windows wire contracts以及Docker均通过。
- Desktop完整集成测试暴露遗漏：attachment_transfer的模拟登录用户缺少本unit新增的必需team_role，登录返回502。仅补team_role=member，不修改产品或断言；本地先红3/4、修复后4/4。独立G1亲读契约和diff并另跑4/4，Approved，保留既有delta/G2/G3。
- 首轮后端4个分片共18个失败逐项命中已记录的基线共有失败；Windows安装候选4个失败来自既有desktop-update-publication夹具仍声明shell_protocol=3，而原preview和当前契约均要求Windows=6，涉及代码/fixture本unit无diff。Windows原生worker启动5/5通过。不同平台失败数不冒充本机42项统计。
- CI原件保留于GitHub run48831630756、48831629988、48831630040；Docker run48831629993成功。本次夹具补正推送后以PR最新head的检查结果为准，不把先前结果写成最终CI全绿。

## 第二轮远端CI补正

- 90ff39ec0的macOS候选完整通过，Rust library61项、附件4项及显式真实IM/Node检查通过；Windows wire contracts通过，实际安装、DSH就绪、开关自启和崩溃恢复smoke通过。
- iOS全量363个XCTest（1既有skip）只有旧英文标签断言失败，另62个Swift Testing全部通过。同步InAppIMLinkTests的精确预期Company members→Team members，与已验收产品和设计一致；独立G1静态closure Approved，不改变产品或删除断言，下一轮全量CI验证。
- Windows installer-lifecycle创建独立空库后仍走register，按新契约返回invite_required；改走setup初始化首位owner，沿用payload/宿主cookie与后续绑定、覆写、卸载全部断言。独立G1核对空库、setup契约、宿主会话桥和原始失败后Approved；真实Windows补验以PR最新候选job为准。
- iOS archive首轮未获分配runner而取消，GitHub annotation明确macOS arm64容量不足；不是产品构建失败。已按单job重试，后续推送以最新检查为准。

## PR 716 桌面体验补验

- 受审增量从 `069405275` 开始。用户看过录像后确认，邀请应直接显示目标并一次确认，登录后用两个清晰选项解释直接聊天和在本机运行助手，已成功连接的同团队、同账号、同电脑再次登录不重复询问。
- G1 独立代码审查 `feat934_m1_code_review` Approved，独立复跑6套件67项。修改后的 Desktop 规范与增量一致。首次注册、OAuth 新用户与审批后进入 Desktop 聊天界面。保留 Web 首次设置、明确绑定返回地址及受限账号等待流程。模型输入、手册操作路径与权限未变化，保留既有 G2。
- 实际退出再登录发现登录成功后又退回登录页。账号切换会重新挂载路由，上一次退出标记仍在。现先在当前历史条目消费该标记并保留返回路径。回归测试先红后绿，认证门禁16项通过。前端全量192个文件1743项通过，类型检查与生产构建通过。
- 实测用两个临时 IM、隔离 Rust Desktop 宿主和 Chromium 打开当前构建。松林设计选择直接聊天，无本机连接请求。粘贴青禾工作室的邀请，点一次继续后到注册页；注册成功直接显示选择。选择运行助手后切回、退出再登录、在节点管理手动停止后再登录均直接进入聊天，宿主分别报告 managed_online、managed_online、managed_stopped。换成另一个账号时显示归属保护，未执行转移。整条链仅一次连接请求。
- 原件位于 `/Users/czj/.cache/nano-evidence/journeys/feat-934-choice/`，包括 02-invite、04-choice、05-compact、07-return、08-signin、08-stopped-signin、09-protected 和 feat934-choice-live.log。本次验证针对共享桌面界面和真实宿主，未重测原生通知或重做安装包验收。
- G3 独立复验 `feat934_m1_journey_review` Approved。另起隔离宿主与两个临时 IM，在 1100×760、920×640 下亲验邀请与两项选择。切回、重登及停止后重登三次均未观察到欢迎卡闪现；聊天未触发连接，只有选运行助手时连接一次，换账号有归属保护。复验原件位于 `/Users/czj/.cache/nano-evidence/journeys/feat-934-choice-review/`。
- 单独录屏期间曾出现实时更新自动重试提示，未阻止加入、连接和重登。此轮只验证上述引导与绑定状态，不据此推断长连接稳定性。

## PR 716 团队切换器补验

- 受审增量从 `aa42f6800` 开始。非当前团队统一显示「切换」，当前团队标注身份。地址与管理收进每行的「⋯」。未连接节点不显示后台开关，只有非当前远端团队提供「从这台电脑移除」。
- G1 独立复审 `feat934_m1_code_review` Approved。已修正两处表述，移除提示说明需重新登录且保留团队成员资格与数据，不承诺清除所有缓存。实际清理宿主会话与已读消息副本，仍可能保留聊天摘要。关闭后台保持在线时，当前团队的节点在切走时停止。随包手册、Desktop 规范及增量同步校对，本次未重新运行模型问答。
- G3 独立复验 `feat934_m1_journey_review` Approved。两个临时 IM、隔离 Rust Desktop 宿主和 Chromium 复验切换、当前团队保护、开关、无节点状态、取消移除、确认移除，原账号仍可登录且成员状态 active。最终提示收窄后作者再次实测通过。未改宿主移除逻辑。
- 定向测试先红后绿，切换器4项通过，桌面、认证及引导共240项通过，生产构建和文档检查通过。920×640 与 1200×800 画面及日志保存在 `/Users/czj/.cache/nano-evidence/journeys/feat-934-switch/` 和 `/Users/czj/.cache/nano-evidence/journeys/feat-934-switch-review/`，最终文案见 wide/13-confirm.png。快速连续切换时曾观察到 ws-ticket 返回429及自动重试提示，未阻塞操作；本轮未调整限流。隔离现场已回收。

## PR 716 · 邀请人和团队切换增量

- 范围 `7051e20f5..2c2d53920`，集成基线 `d88e1b320`。设计增量由 invite_delta_design 审查，见 design-review.md Round 5。
- G1 独立代码与契约复核 invite_delta_code **Approved**。校验通过才查创建者显示名，无效、过期、撤销、用尽时均无邀请人字段。预检不计次，缺名字保留单行。Web、Desktop、iOS 与归并契约一致，保留本机、当前团队和保活限制。
- G3 独立体验复核 invite_delta_ui **Approved**。实测 Web 1280 / 390 和隔离 Rust 宿主，复核打包主窗口截图。两团队间双向切换后身份正确，已绑定团队无重复欢迎，绑定后保活可切换。移除前可返回，绑定团队另提示停止本机助手，确认移除非绑定团队后原账号可登录、成员身份仍有效。
- 作者用打包 macOS 主窗口（独立 bundle ID、移除 URL handler 后重新签名，宿主记录 UI 版本 `2c2d53920`）从登录页和切换器分别打开两份邀请、注册、切换、取消移除。注册页显示对应创建者王磊、林遥，技术信息移到表单底部。快速连续操作触发 `ws-ticket` 429 和实时更新重试提示，修订前另有相同记录，本轮未处理。
- 定向测试先红后绿。服务端 5 项和前端 241 项通过，iOS XCTest 363 项含 1 既有跳过、0 失败，Swift Testing 62 项通过，未验收 iOS 画面。生成契约、生产构建、文档、平台对齐及归档检查通过。
- 原件在 `/Users/czj/.cache/nano-evidence/journeys/feat-934-inviter/`（native-*.png 为主窗口、web-*.png 为注册页、invite-team.mp4 为隔离桌面宿主与 Chrome 的直接聊天旅程）及 `/Users/czj/.cache/nano-evidence/journeys/feat-934-invite-ui-review.TIYy9H4n/`（独立复跑）。

## PR 716 · 合入前 CI 复验

- 增量 `b85628cfa..25abf23b8`，目标基线 `d88e1b320`。原始远端失败与修复说明见 [M2 运行时回归对照](M2/regression-baseline.md#pr-716-合入前的-ci-修订)。
- 独立审查 ci716_review，Approved，无未决问题。桌面测试随实现归属迁移，保留全部 8 项。发布样例仍覆盖损坏恢复、并发和文件锁。CLI 精确检查第四参数，MCP 沿用实际执行入口和鉴权、撤销断言。未改生产逻辑、工作流或既有平台条件。
- 作者与独立审查者分别移除 NODE_PATH 后复跑 6 文件，29 通过，1 项仅 Windows 运行。原件在 `/Users/czj/.cache/nano-evidence/tests/feat-934/pr716-ci/`。Windows 执行结果及全量矩阵以本次提交的远端检查为准。
