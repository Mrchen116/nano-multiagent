# feat-985 局域网换址审查

## 范围与版本

- [需求](spec.md) S1–S6、[设计](design.md)、[原型](prototype.html) 和本目录 specs 增量。执行基线 executed_base 与 effective_base 均为 303b7ace4。代码首审 validated_at 为 0d8fa2236，最终 effective_through 为 680c37c31。
- 总体为 Blocked (Inconclusive)。代码通过复审，跨设备产品旅程证据不全。保留 active，未覆盖 current spec，不宣称发布可用。
- 本机证据目录为 ~/.cache/nano-evidence/journeys/feat-985-lan-address-update/。地址与身份均为测试数据。Node 25.8.2 超出仓库声明的 24/26 范围。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 服务端编号、Desktop、受管节点与 iOS 分区、契约 | change-code-review，独立 code985，full + closure | pass | 680c37c31 Approved，五项 findings 均关闭。编号只防误认，不能防仿冒。 |
| 最终 delta | change-code-review，独立 code985 | aligned | specs/im 与 specs/gateway 对照真实消费者，正式归并须等待验收。 |
| S1 / S6 入口、双方解释与转发 | frontend-experience-review，独立 journey985，增量 | pass | 820×620 真实组件受控回放，1130×760 实际宿主和完整前端无申请分支，iOS 英文填入态截图。只对已观察画面裁决。 |
| S1–S6 跨设备恢复 | product-journey-review，独立 journey985 | inconclusive | Blocked (Inconclusive)。未见真实成员从断线、错服、取消到恢复已有聊天、待发记录与节点的连续操作。缺 macOS / Windows 实际包和 iPhone 实际网络旅程。 |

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
- 仍需在隔离网络验证多次实际地址变化、闪断、手动停止和运行中的节点、原生端输入与恢复。按设计与独立裁决暂不归档或提交 PR。

## 最终自测与集成检查

- 目标 origin/develop 在收尾仍为 303b7ace4，HEAD 没有缺少的上游提交。R1 最终覆盖 680c37c31；R2 后续只改本地轨迹换址取消和 iOS 传输代码所在文件，未改变被观察的界面，保留原判定和缺口。
- Desktop cargo test --offline --lib 串行 76 项通过。另以同版 Node、Web、IM 构建产物单独执行 2 项 ignored 集成测试均通过。记录 985full-final 和 985extra6。
- IM Solo 服务端 3 文件 6 项通过。Node 和 Channels 扩展回归首次在高负载下遇到锁恢复超时和登录轮询状态断言失败。保留断言等模拟器退出后重跑 15 文件共 72 项通过，未证明首次失败只有负载原因。见 985green2、985node-serial。
- Desktop 前端 8 组 54 项及 Web 关联 3 组 47 项通过。见 985uitest3.log、985parity-tests。前端生产构建、类型检查、生成契约检查、iOS 传输所有权与接口清单通过。
- iOS 模拟器初次未提供 IM 服务跳过 1 项。最终使用 scripts/tests/contract-server.ts 和隔离 IM 重跑，SessionTests、AppLocalBootstrapTests、ChatConnectionContinuityTests、AuthPhase1Tests 共 44 项全部通过，无跳过。见 985ios-fixture。此轮补验不替代真机换址。
- 资源已回收。测试用 Desktop、IM、浏览器与临时网关均结束，专用模拟器已删除。保留开发 worktree、可复现脚本与本机证据，待跨设备实测完成后再收口。
