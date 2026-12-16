# feat-985 局域网换址审查

## 范围与版本

- [需求](spec.md) S1–S6、[设计](design.md)、[原型](prototype.html) 和本目录 specs 增量。执行基线 executed_base 为 303b7ace4，集成 effective_base 为 f7aae9bb1。代码首审 validated_at 为 0d8fa2236，集成复核见下。
- effective_through: 34edcb1c3
- 总体 Approved。按用户指定的单 Mac 双实例模拟范围关闭，归并四份增量。没有实机跨端或生产部署结论。
- 本机证据目录为 ~/.cache/nano-evidence/journeys/feat-985-lan-address-update/。地址与身份均为测试数据。Node 25.8.2 超出仓库声明的 24/26 范围。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 服务端编号、Desktop、受管节点与 iOS 分区、契约 | change-code-review，独立 code985，full + closure | pass | 680c37c31 Approved，五项 findings 均关闭。编号只防误认，不能防仿冒。 |
| 最终 delta | change-code-review，独立 code985 | aligned | specs/im 与 specs/gateway 对照真实消费者，最终按原增量归并。 |
| S1 / S6 入口、双方解释与转发 | frontend-experience-review，独立 journey985，增量 | pass | 820×620 真实组件受控回放，1130×760 实际宿主和完整前端无申请分支，iOS 英文填入态截图。只对已观察画面裁决。 |
| S1–S6 跨设备恢复 | product-journey-review，独立 journey985 | inconclusive | User-Waived: 用户确认“模拟吧，ios不用测了。”实际多机和 iOS 追加测试免除，单机验证另列。初审未见真实成员从断线、错服、取消到恢复已有聊天、待发记录与节点的连续操作。缺 macOS / Windows 实际包和 iPhone 实际网络旅程。 |
| 单机换址、收发和节点状态 | product-journey-review + frontend-experience-review，独立 journey985 | pass | 34edcb1c3，single-mac/replay.log、replay.py、live/ 原始视频及截图，详见下方模拟记录。 |
| 目标分支集成 | change-code-review，独立 integration | pass | f7aae9bb1 与本分支在草稿存储及聊天操作交汇。d23283b31 首轮发现登录失败清理其他团队草稿，34edcb1c3 修复后回归 12 文件 193 项、独立隔离验证 3 项通过。 |

## Findings 与关闭

1. F1 轨迹、工作区和附件直接鉴权漏核编号。补独立核对，避免沿用缓存的授权判断。
2. F2 上一代请求/响应可能在换址后生效。HTTP 发出、响应体、WS 与本机轨迹转发受代际取消保护，票据签发及使用、附件授权和本地打开复核代际。742bb85b9 补迟到授权测试，603ba8498 取消整条转发，680c37c31 丢弃旧 socket，避免关闭时冲出旧帧。独立内存背压对照支持最后一项修订。
3. F3 编号核对与实际通信路径不一致。已绑定内网的 Desktop 与原生会话、节点使用对应局域网直接连接配置，未对企业网络做扫描或测试。
4. F4 旧 inspect 可写回地址。限定由锁内监督命令投影，测试覆盖停机配置及迟到 inspect。
5. F5 确认空闲后可能再接单。复用节点更新时的接单暂停逻辑，持有本机 IPC 到停机，取消时释放；测试覆盖忙碌拒绝、空闲获取和断开释放。

初审 0d8fa2236 为 Changes Requested。00ed16f2a 关闭 F1/F3/F4/F5，F2 经后续修订在 680c37c31 独立关闭。旧连接不迁移，历史 HTTP 信任边界保持。

## 关联旅程

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| creation/Web | retained | src/IM/frontend/src/features/settings/agents/cli-main-runtime.test.tsx | 只在绑定的 Desktop 工作区显示换址操作，不改变浏览器创建助手与运行环境选择。 |
| usage/Web | retained | src/IM/frontend/src/features/usage/usage.test.tsx | 仅对受管 LAN 的本机上游请求补身份核对，普通 Web 统计授权和使用记录入口不变。 |
| account/Web | retained | src/IM/frontend/src/features/settings/account/account-page.test.tsx | 浏览器不接管 Desktop 的工作区地址，修改账户与会话退出语义保持。 |

## 流程收口

- 04-host-final.mp4、host-real-detail.png 和 replay-live.py 对应 00ed16f2a。隔离宿主、实际 IM 与 Chromium 完整前端，使用预置地址基线、合成新网卡 IP、回环监听和测试成员，禁用受管节点。观察实际剪贴板和确认后 pending 为 false。后续轨迹转发及 iOS 传输代码归位不影响此操作。
- 01-desktop-owner.mp4、02-desktop-member.mp4 和 replay-components.cjs 为组件与模拟本地接口、模拟聊天区。ios-update.png 为注入测试会话的原生界面。不能替代跨设备实测。
- 按用户确认的范围补验单机 Desktop 旅程，下面记录实际模拟与限制。
- 开放问题：无

## 最终自测与集成检查

- 第一轮目标 origin/develop 为 303b7ace4，HEAD 没有缺少的上游提交。R1 最终覆盖 680c37c31；R2 后续只改本地轨迹换址取消和 iOS 传输代码所在文件，未改变被观察的界面，保留原判定和缺口。
- Desktop cargo test --offline --lib 串行 76 项通过。另以同版 Node、Web、IM 构建产物单独执行 2 项 ignored 集成测试均通过。记录 985full-final 和 985extra6。
- IM Solo 服务端 3 文件 6 项通过。Node 和 Channels 扩展回归首次在高负载下遇到锁恢复超时和登录轮询状态断言失败。保留断言等模拟器退出后重跑 15 文件共 72 项通过，未证明首次失败只有负载原因。见 985green2、985node-serial。
- Desktop 前端 8 组 54 项及 Web 关联 3 组 47 项通过。见 985uitest3.log、985parity-tests。前端生产构建、类型检查、生成契约检查、iOS 传输所有权与接口清单通过。
- iOS 模拟器初次未提供 IM 服务跳过 1 项。最终使用 scripts/tests/contract-server.ts 和隔离 IM 重跑，SessionTests、AppLocalBootstrapTests、ChatConnectionContinuityTests、AuthPhase1Tests 共 44 项全部通过，无跳过。见 985ios-fixture。此轮补验不替代真机换址。
- 资源已回收。测试用 Desktop、IM、浏览器与临时网关均结束，专用模拟器已删除。本机保留回放脚本与证据。

## 单机模拟与集成复核

- 在 34edcb1c3 重新构建前端，Desktop 与 680c37c31 的 IM、Node、Channels 业务源码一致。两个独立的 Desktop 宿主进程与 Chromium 页面在 1190×800 下操作。使用临时 Rust 依赖副本和 Node 进程内传输映射，将合成内网地址转至回环，IM 仅监听本机。宿主侧不启用节点，成员侧启动真实受管节点。未改系统网络或扫描企业内网。
- 宿主重启模拟 .10 → .22 → .44，同一数据库，不同监听端口。首次无提醒，第一次复制通知后确认处理，第二次复制并按 Esc 仍保留提醒。成员断线可读写，取消延迟核对，独立错服只收到不带凭据的编号请求，改贴完整通知后恢复。宿主收到断线期间续写的草稿，原历史与新消息可见。节点编号相同，进程重启且已连接。主动停机后二次换址，地址已更新，成员重启仍保持停机并收到新消息。
- 证据 single-mac 下 replay.log、01 至 14 截图、owner.mp4 与 member.mp4。实际网卡事件、Windows 与多机不在本次模拟范围。闪断、忙碌保护和待发隔离依赖针对性测试，未在本轮双实例旅程重演。取消使用延迟返回的错误编号。
- 集成在既有代码复核基础上覆盖 feat-988 与提及交互。新加的退出清理按团队隔离，复验其他团队登录刷新失败、同用户编号跨团队退出及浏览器退出。后续仅归档文档。
