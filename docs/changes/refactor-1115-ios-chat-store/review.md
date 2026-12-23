# refactor-1115 iOS 聊天状态与操作职责审查

## 范围与版本

- 需求见 [R1–R4](motivation.md)，验收见 [M1、J1–J4 与五端矩阵](design.md)。仅调整 iOS 现有操作与状态归属，协议、数据格式、鉴权和交互要求不变。
- 设计基线 2dba889a3，独立审查见 [Gate 2](design-review.md)。实施前同步 5db464017，后续同步 f37fc36b3，后者无 iOS 差异。原生升级对照使用 f37fc36b3be7。
- executed_base / effective_base 为 f37fc36b3。生产逻辑最终版 d4c6fcb5c，原生旅程 validated_at 为 793683f7a，代码审查 effective_through 为 d1a6c4f7b。最后一次仅调整话题 UI 测试正文查询，Swift 类型检查通过，未重跑 App。regular 和窄测基于 ae6724d5b 所对应的代码与单测。后续 ac534872d 和 793683f7a 仅改 UITests，真模拟器运行时 App 版本 ac534872de66，最后一次重新编译 UI 测试用例使用 793683f7a。产物版本与源码差异均已核对。
- 整体结论 **Blocked (Inconclusive)**。不归档。保留原断言、原始失败和未执行范围。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| R1–R4 单一写入方、并发边界、调用与测试 | change-code-review，独立 ios_code_review，全量后增量 | pass | d4c6fcb5c 复审，延续至 d1a6c4f7b。账号级 ChatStore 负责选择、投影代际和重置，读取窗口、话题、连接、访问、草稿、待发按职责隔离。逐笔确认、草稿与待发写入顺序、观察隔离和跨账号旧回复见下表。 |
| 原有断言和 Xcode 收集 | 实施者，构建与模拟器 | pass | build9、build11，narrow9 共 149 成功。regular9 的 XCTest 489 项中 488 成功、1 项原有真机文件保护跳过，另 Swift Testing 114 成功。窄测与全量有重叠。原测试函数与断言保留。 |
| API、生成物及 inventory | 实施者，静态扫描与契约 | pass | check:client-contracts、check:ios-runtime、check-http-transports.py、pnpm build、pnpm typecheck、inventory:contracts，54 个具体 IM 请求，0 未挂载。原文件 14 条 native 调用的操作、符号、角色、边界与拆后按重数一致。client_contract_parity、native_avatar_boundary、ci_change_scope_contract 共 121 通过。 |
| 现有客户端语义 | 实施者，契约核对 | no spec delta | 不变更 Web、桌面、服务端、存储格式或共享契约。公开群离线列表发现见 F4，未修改现行规范来适配现象。 |
| J1–J4 真实交互能否完成 | product-journey-review，独立 ios_journey，审阅原始录像、截图、运行日志与服务记录 | inconclusive | 同一设备连续升级、显式重试和私密撤权成立。短故障反馈可见，跨账号、话题缓存等旅程未闭合。 |
| J1–J4 原生加载、滚动位置和反馈稳定性 | frontend-experience-review，独立 ios_journey，逐帧与几何采样 | inconclusive | 12 次手势往返成立。稳定尾部、故障和话题旅程见 F5–F7。 |
| Xcode Release archive 与全量 CI | 实施者，交付门禁 | pending | 未完成。保持 active，不申请豁免。 |

### 可复核证据

原始记录存于执行机的独立目录 nano-1115-evidence，以下标识对应同名 .log 和原生 .xcresult。视频目录见流程收口。主机为 Xcode 实际 iPhone 17 Pro 模拟器，iOS 26.4.1，402 × 874，UDID 43A4A110-1662-4FE8-8FB5-09647A5F7DF5。使用隔离 IM、SQLite 和合成账号。除专门指出的 DEBUG 话题夹具外，原生聊天均接入同一 127.0.0.1:64097 服务。未使用用户账号、线上服务或 Mini。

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
- F3，定位问题已部分核实。prime9、baseprime10、history9、baseSend 等早期结果保留。真实 AX 中可选正文为 TextView，Retry 继承气泡标识。ac534872d、793683f7a 修改查询，联合匹配按钮类型、父气泡前缀和精确动作名，未删除原有断言。升级路径用已登录容器的实际阅读、离线重启、写入和恢复独立取证，未将失败的全新登录流程计入通过。
- F4，既有公开群投影差异，保留跟踪。rename12 和 revoked11 显示公开群移出后可只读，离线仍有列表行。基线 ChatStore 的 verifyAccess 与当前 ChatAccessRecovery 对 200 同样持久化访客详情，ChatRepository 的离线读取及 ChatListView 的成员过滤未改。独立审查按代码对照判断既有，与 conversations-messages.md 已加入列表要求有差距。未复现基线公开群 UI，未借本单更改权限或产品。
- F5，阻塞。history10、history11、basehistory13 的无操作入场未满足稳定三帧，后两次各只有 y=691 的可见帧，基线和候选一致。long13 断连前采样三帧，反馈出现时 288–290 和输入框位置不变，回列表后反馈消失。重新进入只取得一个 y=690.33 的可见尾部样本。保持原 3 秒时限与三帧要求。
- F6，阻塞。short13 在会话中确实显示 Connection unavailable，未通过短故障静默要求。录屏 0959AEB9 第 30–33 秒可见，正文未跳动。缺双面完整故障区间采样、实时就绪时间和同故障基线。需用同一故障脚本对照两版并关联握手、读取完成与提示时间才能判定原因。
- F7，阻塞。thread13 为实际 App + SQLite + DEBUG 合成传输。录像 77EBE5CD 在 8.5 秒可见话题根气泡和加载提示，原 StaticText 查询失败，无该帧完整 AX 树。d1a6c4f7b 仅将正文改用已有消息标签查询，保留 47 处断言调用、时间和几何要求。独立增量审查通过，uicheck 仅为两文件 Swift 类型检查。冷启动、缓存与后续几何仍须重跑。
- 环境和编译记录。首轮 inventory 缺构建依赖，完整 build 后重跑。构建迭代修正附件断言迁移和两处访问重试调用，模拟器启动中断后恢复。保留 build4、narrow5、build7、build8、inventory 等失败。Xcode 在部分失败后额外报告诊断收集缺 simctl，保留实际测试失败和现有结果包。

## 流程收口

- 重要目标和关键设计覆盖见上。实施者执行原生操作，独立 reviewer 核对原件，未单独重放整套操作。
- 开放问题 / pending / inconclusive：F4–F7。J1 换账号，J2 跨页在飞回底、高卡片、详情返回、搜索话题、标读与偏好失败重试，J3 主会话及话题连续发送、引用、选图与贴纸，J4 前后台、未读提醒、局部删除与迟到回复，缺完整原生对照。确定性测试不能替代这些操作。
- 最终 delta 校对与保留依据见版本、静态扫描及契约行。未改 current spec、数据库、CI 或门禁。
- 关键旅程录屏按仓库约定留在本机单元证据目录，保留失败与对照版本。未上传原件。
- 测试资源回收见 cleanup。专用监听已释放，按 UDID 删除本轮设备。已删除专用构建、数据库、凭据、生成资源和依赖。保留分支、worktree 和脱敏证据。
- 交付为 draft。待具备独立原生资源后按设计补验、归因并复审。通过后再归档并执行完整 PR 门禁与 Release archive。
