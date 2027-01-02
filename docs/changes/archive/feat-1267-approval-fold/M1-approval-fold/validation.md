# M1 验证记录

前端版本 73c493b50，集成上游话题与阅读书签后的受审版本 4979348bb。沿用范围见 [审查记录](../review.md)。本机证据根目录为 ~/.codex/visualizations/2026/12/31/01a2ca58-fbf1-76f0-8ddc-be8883ed6443/impl/，下文文件名均相对此处。截图、运行凭据、日志和临时数据未进入 Git。

## 真实逐项决策

在隔离 daily 主人私聊中向禅交办整理交付资料，打开话题侧栏，依次允许写入 check_release.py、README.md、CHANGELOG.md，拒绝 publish.md 并填写「先保留草稿，暂不发布。」。前端使用生产构建，IM、Node、DSH 真实运行，模型响应由本机固定返回。测试 ACP 仅在收到本次允许后写入隔离目录。

- A、B。before.png、step0.png 至 step3.png、journey-closed.png、journey-group.png 记录旧版、逐项允许及回查。上游同步前重录对应 zen-final.json，四条消息各自经历创建、请求、提交、确认、完成。四项回执与文件存在性依次为允许并存在三次、拒绝且不存在一次。
- B。独立审查 gate-ui/delta/ 下的 failed.png、submitted.png、step3.png 和 check.json 记录网络失败与重试、提交待确认和真实拒绝结果。独立浏览器控制一次发送失败及终态交付时间。
- C。gate-ui/anchor/live.log 中翻历史时新增消息前后旧行位置不变。gate-ui/final/ 下 390、1368 两组 c_fldjasjump、collapse、repeat2、later 画面复核同一引用重复回查。repeat-before.log 和 repeat-after.log 记录浏览器滚动过程。修后窄屏两次目标纵坐标均为 356.30，宽屏均为 377.30。跨页见 gate-ui/1368-c_50asgejump.png。

## 回放与范围

- C、D、E。通过独立测试节点向隔离 IM 写入带有真实消息身份的历史样本，包含连续 30、65 项和 15 条操作范围样本。fixture/replay.json 给出字段与原消息 ID，独立审查的 gate-ui/ 下 scope、tech、boundary、five 和 delta 下同名截图可交叉核对。未运行样本命令。Antigravity、Claude Code、Codex 与自定义 ACP 采集边界见 [设计](../design.md)。
- 浏览器中文 1368×840、英文 390×844，另查中等宽度。主聊天内核对逐项菜单、刷新、长路径、同名不同派工、历史与五终态。macOS 和 Windows 共享组件，无宿主交互修改。未在原生宿主实测。跨设备重复提交走组件与代码接线验证。

## 自动检查

- 在 src/IM/frontend 运行 npm run build。TypeScript 与 Vite 生产构建通过，存在构建体积警告。npm audit --audit-level=critical 无严重级别项，依赖树报告 8 高、5 中、4 低。本单未改依赖。
- red2.log 的 4 项失败在修订后复跑通过，fix-tests.log 为 183 项。滚动回归修前 red-anchor.log 失败，修后 green-anchor.log 为 159 项通过。较早的全量 full-final.log 跨越修订，包含相同滚动回归失败，单独保留，最终以冻结版本的独立全量结果为准。
- 73c493b50 的 npm run test -- --maxWorkers=4 结果见 frozen-full.log，323 文件、2761 项通过。Chromium + IM 成员流程通过，见 frozen-membership.log。
- 组合树 4979348bb 重新运行审批、阅读锚点、打开话题与消息面板测试，共 161 项通过。新用例在浏览历史时连续收到两项同一派工的已允许记录，核对两组之间只出现一条书签。见 combined2.log 和生产构建 combined2-build.log。
- 4979348bb 运行 npm run test -- --maxWorkers=5，324 文件、2768 项通过，见 combined-full.log。重新运行 tests/team-membership.browser.ts，Chromium 与 IM 验证通过，见 combined-membership.log。
- 在新建的隔离 daily 环境中用组合版本生产构建复核侧栏打开时逐条审批。首次启动测试节点返回配置仍在确认，检查节点在线后从配置同步阶段继续并完成初始化。combined/precheck.json 再次核对四份回执与文件，三份存在，被拒绝的一份不存在。combined/ux/ 下 390 和 1368 的 c_1r1as0 截图为独立复验，收起再点第 18 项仍完整可见。

## PR #1069 二次反馈 · F

新增证据与上文 impl/ 同级，位于 handoff/。原 PR 3ff1acee1 上的 before.log 记录同一轮操作，从 2012 ms 的已提交到 2027 ms 的临时文字预览，再到 2043 ms 的下一项按钮。约 31 ms 内用户没有可辨的决定反馈。

- red.log 记录修改前 5 个失败，覆盖三种动作、远端确认及 HTTP 先到。ceeae013a 的 dev.log、growth-verify.json 和 ux/ 为真实日常测试节点的独立审批与核验，原位反馈约 630 ms。双击、慢 POST、延迟浏览器接收真实终态、拒绝失败重试及刷新均有记录。窄屏复验时已打开的话题独占页面，重新进入原聊天完成同一轮后两项。
- mixed3.log 在 390 宽的隔离浏览器通过协议测试节点逐项回放两份同名 README、run_command 与 archive_lookup。保留打开的技术详情，命令等待阶段没有提前提示允许。早先脚本的轮询未捕获短暂反馈，另一次等待脚本被页面内容安全策略拒绝。保留原日志，改用浏览器可见元素和逐帧观察核对。测试节点仅处理审批帧，未执行命令或查询。
- red-order.log 复现 F6、F7。并发换项修订 3f1ab2eb1 的 order.log 覆盖 6 个文件 198 项。burst.log 为生产构建的同源并发回放，第 2 项确认后的 620 ms 内没有可点按钮，之后第 3 项命令和第 4 项查询按顺序显示，逐帧检查无临时预览。该次实操与文件回执见 video2.log 和 verified-burst.json，独立体验证据见 ux/。
- 3f1ab2eb1 的 324 个文件、2777 项测试与 Chromium 成员流程通过。ux/closure/sequence.json 复现下一项先到时按钮曾提前出现约 45 ms。red-delay.log 两项修前失败，2f5df2e2d 的 order2.log 六文件 200 项通过。独立审查 ux/delay2/ 验证确认期间的可见范围及超时后保留后项。
- 最终构建 release.log，真实审批主旅程 video3.log、verified.json。额外回放起初仅延迟浏览器 WS，无法排除其他回读，未作为慢确认依据。controlled.log 改由隔离测试节点在后项已发出后分别延迟 720 ms、2300 ms 返回前项终态。前者确认停留约 620 ms 再换项，后者约 1.5 秒后展示后项，迟到的结果不再收回按钮。仅回放，无命令执行。

## PR #1069 外部评审第 1、3 条

受审增量 ff03a3974..d0939108a，证据在与 impl/ 同级的 review13/。不变的权限、读写、回查和工具范围契约沿用原验证。

- red.log 在修改前复现首条回复缺头像、预览打断交接及预览越过分界。green.log 中审批时间线 22 项通过。覆盖单卡、折叠和展开、后续普通消息连续分组、相邻预览、不同派工及普通消息、时间和未读分界。
- 生产构建的禅私聊中，原位确认后按顺序显示后续申请。video.log 和 reply.png 显示结果回复头像，计算样式 margin-top 为 0，桌面间距 10 px。verified.json 核对逐项事件、ACP 回执及隔离文件。ux/desktop.png、ux/group-closed.png、ux/verify.json 为独立复验，含 390 宽度与连续两条普通回复。
- 隔离协议回放中，浏览器暂扣命令的 permission.request，待查询申请已投递再释放。burst.log 记录反馈期间按钮数为 0，随后第 3、4 项按顺序出现。独立回放见 ux/burst.log。只回放审批消息，未执行命令和查询。
