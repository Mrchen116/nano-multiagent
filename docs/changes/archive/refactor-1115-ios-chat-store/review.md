# refactor-1115 iOS 聊天状态与操作职责审查

## 范围与版本

- 需求见 [R1–R4](motivation.md)，验收见 [M1、J1–J4 与五端矩阵](design.md)。仅调整 iOS 现有操作与状态归属，协议、数据格式、鉴权和交互要求不变。
- 设计基线 2dba889a3，独立审查见 [Gate 2](design-review.md)。实施前同步 5db464017，后续同步 f37fc36b3，后者无 iOS 差异。原生升级对照使用 f37fc36b3be7。
- validated_at: 144ba0f48b11a15470e056320e3bf62de06f65e6
- effective_through: 144ba0f48b11a15470e056320e3bf62de06f65e6
- executed_base: f37fc36b3be7afbd14012343e6e134e6771dd1c4
- effective_base: cd157412f43a723c7ddb0f248e3f489d78af4afa
- 9d31b0813 同步 #904，独立复核新增网关模块及按接收方过滤的用户流，客户端契约不变。局部清理、提醒及后续切换用更新后的网关重新验证。
- 生产逻辑最终版 d4c6fcb5c。首轮窄测与 regular 在 ae6724d5b 执行。首轮真模拟器的 App 为 ac534872de66，最后重编 UI 用例使用 793683f7a。第二轮同一设备对比基线 App f37fc36b3be7 和候选 App 1aae40e8a8c6。期间本单只改 UI 测试。实际 Xcode 收集和执行见 build、extra-build、extra2-build、extra3-build、extra4-build 及同名用例日志。生产目录与上述候选一致。
- 整体结论 **Approved**，范围为 iOS 聊天重构的行为等价性。首轮门禁因专项证据不足保留 active，见 [首轮归档门禁记录](https://github.com/Mrchen116/nano-multiagent/actions/runs/51236512854/job/158262317506)。第二轮按真实观测复审。公开群和高卡片的基线偏差单列，未修改产品行为或断言。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| R1–R4 单一写入方、并发边界、调用与测试 | change-code-review，独立 ios_code_review，全量后增量 | pass | d4c6fcb5c 复审，延续至 144ba0f48。账号级 ChatStore 负责选择、投影代际和重置，读取窗口、话题、连接、访问、草稿、待发按职责隔离。逐笔确认、草稿与待发写入顺序、观察隔离和跨账号旧回复见下表。 |
| 原有断言和 Xcode 收集 | 实施者，构建与模拟器 | pass | build9、build11，narrow9 共 149 成功。regular9 的 XCTest 489 项中 488 成功、1 项原有真机文件保护跳过，另 Swift Testing 114 成功。窄测与全量有重叠。原测试函数与断言保留。 |
| API、生成物及 inventory | 实施者，静态扫描与契约 | pass | check:client-contracts、check:ios-runtime、check-http-transports.py、pnpm build、pnpm typecheck、inventory:contracts，54 个具体 IM 请求，0 未挂载。原文件 14 条 native 调用的操作、符号、角色、边界与拆后按重数一致。client_contract_parity、native_avatar_boundary、ci_change_scope_contract 共 121 通过。 |
| 现有客户端语义 | 实施者，契约核对 | no spec delta | 不变更 Web、桌面、服务端、存储格式或共享契约。公开群离线列表发现见 F4，未修改现行规范来适配现象。 |
| J1–J4 原生交互等价性 | product-journey-review，独立 ios_journey，审阅原始录像、截图、运行日志与服务记录 | pass | 复核升级、私密撤权、跨账号、查询和发送、标读偏好、消息清理与提醒。六条新发消息与两条重试各确认一次。公开群列表偏差在两版同现。 |
| J1–J4 原生布局、滚动及断线行为 | frontend-experience-review，独立 ios_journey，逐帧、时间与几何采样 | retained | 两版稳定三帧、旧页在飞点回底、实际双面故障观测、长断恢复与话题内存和冷启动。高卡片两版均未满足三帧，未发现本次新增错位。具体限制见下文。 |

## 可复核证据

第二轮原件、复现场景和主机操作见 [M1 验证索引](M1-chat-ownership/validation.md)。以下为首轮记录，存于执行机的独立目录 nano-1115-evidence，以下标识对应同名 .log 和原生 .xcresult。视频目录见流程收口。主机为 Xcode 实际 iPhone 17 Pro 模拟器，iOS 26.4.1，402 × 874，UDID 43A4A110-1662-4FE8-8FB5-09647A5F7DF5。使用隔离 IM、SQLite 和合成账号。除专门指出的 DEBUG 话题夹具外，原生聊天均接入同一 127.0.0.1:64097 服务。未使用用户账号、线上服务或 Mini。

| 场景 | 操作与结果 | 记录 |
|---|---|---|
| R1 升级 | 基线在线读、断网冷启动、独立草稿写入，旧版失败气泡已实际显示。保留应用容器覆盖安装候选，离线重开，再联网显式重试。初次定位失败不记绿。 | base-installed、baseRead、baseOffline、baseSend、baseDraft、candidate-installed、upgradeOffline、retry11、afterRetry13 |
| R2、R4 访问 | 空会话停止加载。初次管理请求失败，重新登录隔离操作者。第一次群组默认公开，服务端允许只读。另建明确 private 的群，改名保留原正文，移出后正文、列表项消失，离线重启仍不可见，另一会话保留。 | empty11、rename11、rename12、revoked11、rename13、revoked13 |
| R3 待发和去重 | 旧版待发在手动重试前服务端计数 0，重试后 1。再次断网冷启动看到送达勾和独立新草稿。候选另在空会话离线发送、继续输入、重开并点 Retry。两个动作键分别只产生一条 completed 记录。 | before-live、after-retry、afterRetry13、sendB、retryB、retry-ids |
| R1–R4 乱序及单一所有者 | ChatConfirmationOrderTests 覆盖先 HTTP 后回声及同域单消费，ChatDraftWriteOrderTests 覆盖写失败与话题分区，ChatReadOwnershipTests 覆盖旧窗口、观察依赖及访客复查，ChatWindowOwnershipTests 覆盖清理与位置代际。另以实际窗口逻辑做隔离反例，将版本推进改为仅判断正值，旧版清理可错误清空新窗口，原判断保留新窗口。 | narrow9、regular9、probe、final-lines、routes-final、inventory7、pytest |
| J2 长历史 | 两个各 300 条的 Markdown 会话，数据摘要 6ff62ac058be67cfd6e360d39418eb17479786c0e55b507901c2c103783876c3。向历史滚动六次、返回六次，298–300 → 278–280 → 298–300，回底按钮按位置出现和消失，输入框保留。该操作无法证明跨页。 | receipts/history.json、gestures13 |
| J2 断连、恢复 | 主机在 ready 信号后停止独占监听，按 3 秒和 12 秒计时再启动，释放确认到启动进程间隔为 2.665 秒和 11.839 秒。仅代表主机动作，无法证明客户端恢复耗时。 | short13、long13、各自的 -host.log 与 receipts/listen-* |

## Findings 与关闭

- F1，已关。e0ed9eac4 首审指出大部分操作仍挂在 Store 扩展。8f80d99f9 引入窄操作接口，实际会话更新、发送、话题读取、媒体与已读转交领域操作。复审核对从原生视图到写入方的调用链。ChatStore 4304 → 420 行，新增 15 个生产文件，最长 ChatOutbox 742 行。新增测试 5 个，最长 89 行，未向其他超限文件加量。
- F2，已关。8f80d99f9 仍有多处直接更新访问状态，且发送在跨 await 后可能持有旧数组下标。d4c6fcb5c 统一由 ChatAccessRecovery 写入，异步后按发送代际、取消状态与键重新查找。独立复审通过。
- F3，定位与初始登录已补验。prime9、baseprime10、history9、baseSend 等早期结果保留。真实 AX 中可选正文为 TextView，Retry 继承气泡标识。ac534872d、793683f7a 修改查询，联合匹配按钮类型、父气泡前缀和精确动作名，未删除原有断言。升级路径用已登录容器的实际阅读、离线重启、写入和恢复独立取证，未将失败的全新登录流程计入通过。第二轮 baseprimeB 在新设备真实登录、读列表和正文通过，签出经 Me 验证身份，再到 Settings 确认。新用例的选区菜单和系统选图定位经实际 AX 与画面纠正，保留 quote1、replies1、photo1、photo2、basevisitorprime 失败。
- F4，公开群基线差异已定位。rename12 / revoked11 首次发现。基线 ChatStore 和当前 ChatAccessRecovery 对 200 都持久化访客详情，ChatRepository 的离线读取及 ChatListView 的成员过滤语义未改。第二轮每个账号只有两个会话，basevisitorB / nextvisitorB 均转只读，basevisitorOffline / nextvisitorOffline 均仍列出已退出公开群及预览。原失败保留。与 conversations-messages.md 的已加入列表要求有差距，建议独立处理。私密撤权另行通过。
- F5，长历史和重连已补验。history10、history11、basehistory13 在首次入场未满足三帧，后两次各只有一个 y=691 可见样本。long13 重开仅一个 y=690.33 样本。第二轮原时限和断言下两版均完整通过。独立的高卡片样本未满足同一三帧要求，两树均可复现。最终末标位置相同，未观察到新退化。该高卡片场景的详情返回及前台切换未执行，不能用普通聊天通过替代。
- F6，短故障同条件对照已补验。首轮 short13 确有可见 Connection unavailable，缺完整双面故障区间记录，原因未确定。第二轮首次候选缺故障期会话采样。随后按相同监听器及同一触发条件复测两版，两版都有列表及会话的完整实测样本，无提示、旧状态或布局位移。保留原始失败。
- F7，话题缓存已补验。thread13 录像可见根气泡但原 StaticText 查询失败。d1a6c4f7b 仅调整正文定位，保留 47 处断言调用、时间和几何要求。第二轮 threadB 真 App、SQLite、DEBUG 合成传输的全旅程通过。真实 IM 的话题搜索与连续发送由 replies1b 覆盖。
- 环境和编译记录。首轮 inventory 缺构建依赖，完整 build 后重跑。构建迭代修正附件断言迁移和两处访问重试调用，模拟器启动中断后恢复。保留 build4、narrow5、build7、build8、inventory 等失败。Xcode 在部分失败后额外报告诊断收集缺 simctl，保留实际测试失败和现有结果包。

## 流程收口

- 重要目标和关键设计覆盖见上。实施者操作真实 App，独立审查者核对原件。已提交后丢回包、撤权后的晚到更新用 regular9 确定性用例，真实停服仅证明未获确认。受控删除验证生产事件进入客户端后的行为，未运行真实 Agent。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对与保留依据见版本、静态扫描及契约行。无本次引入的存活问题。F4、F5 的基线偏差不在本次行为等价重构内改变。未改 current spec、存储格式、CI 或门禁。
- 关键旅程录屏按约定保留本机单元证据目录及两个阶段的原始 Xcode 结果包。未上传原件。
- 资源回收见各轮 cleanup。两次均按进程归属和专用 UDID 回收，仅保留工作树及证据。未操作生产或 Mini。
- 交付范围为 develop 的草稿 PR。独立审查结论限上述受审树，Release archive 和其余 PR 作业由归档后的同树 CI 执行，状态以 PR 实际运行结果为准。没有合入、发布或部署。
