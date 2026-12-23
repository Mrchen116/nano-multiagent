# M4 配置、生命周期及本机入口

基于 c05ab2ebb。配置服务负责启动时的能力验证和配置投影、主根恢复与持久操作。生命周期宿主连接各引擎停启证明和删除账本。本机服务在每次读取时检查 owner、删除状态和 Global 归属。目录预热及 CLI 整理定时器跟随各自领域，main 保留启动时机、统一更新屏障和计时器清理。

- 本机 IPC 新测试用真实 socket 反复读取同一助手，依次改变 ledger、Inbox，核对其他助手、非 Global 与外部 owner 对照。单独去掉 ledger 检查时返回了旧 session-a，测试在第 4 次调用失败。恢复后新建三文件共 6 项通过。原件为 /private/tmp/refactor-1111-evidence/m4-red.log 和 m4-pre-test.log。
- Runbook 第四组加真实入口、生命周期和新增测试，单 worker 12 文件 80 项通过，见 m4-test.log。生命周期开关、过期 PID、空节点、更新、桌面管理、本机 Work、IM 真实回执和注册期间的跨目标投递均执行。前面各组的文件有重叠，不累加作唯一测试总数。
- 用 TypeScript 语法树比较非 import 字符串值，原 380 种只减少了 typeof 检查的 undefined，脱敏器现在是必传依赖。新增三个类型索引键。协议文本与历史提示未变，见 literals.log。该比较仅作辅助，不代替产品与契约验证。
- inventory:contracts --json 通过，Node 非包导出多重集仍为 323 项。main 766 行，新增手写生产文件最大 575 行，新增测试 26 / 146 / 71 行。

## 最终受控验收

本节对应 0a8fcd743，原件与执行脚本存放在本机受限目录 /private/tmp/refactor-1111-evidence。最终版本 wc -l 为 main.ts 766 行，11 个新生产模块 205–575 行，三个测试为 26、146、71 行。各组复用用例，不能累加为唯一通过总数。

- final-build.log 的 pnpm build 对应受审 SHA。typecheck.log、check:client-contracts.log、check:ios-runtime.log 为根命令结果，contracts.log 的运行时依赖、共享 PA、测试命名与大小共 24 项通过。逐项比较 base.json 与 m4.json，323 个非包导出观察值按边界、方向与操作计数一致。包引用新增 Channels 已公开的 WebRelayOptions 和 ProtocolFrame 两个类型，无引用缺失，Node 公开出口不变。
- 独立 daily 启动记录 daily.log、daily-status.log。主 PID 69651 与 DSH 69668，就绪后由独立验收者通过公开 IM 操作，详见 review.md。未调用生产或收费渠道。
- 首次 critical.log 在首例 fixture 准备期间超时，当时尚未留下 IM 启动产物。重新核验 UI 资源后，critical-2.log 和 critical-config.log 在高负载下再次超时，执行 down 清理，见 cleanup-timeout.log。超时本身不作为业务分类。未调整测试期限。待内存压力恢复，独占临时目录，以 serial.sh 分三组串行运行 scripts/e2e-critical.sh，26 个互斥用例 ID 共 11 通过、14 失败、1 原有 macOS LaunchAgent 手动开关跳过。
- critical-recovery.log 中 IM 重启、先起 Gateway 和孤儿回执修复 2/2 通过。critical-config-attachment.log 中附件通过、配置与分支两项失败。critical-remaining.log 中其余 21 项为 8 通过、12 失败、1 跳过。失败保留，未更改测试、断言、退出码或 CI。
- 基线对照使用独立本地副本 f37fc36b3，验证 apps/node/src/main.ts 与最初原件一致。第一次复用依赖软链接导致 UI 构建准备失败（base-setup-failed.log），未计入业务对照。改用相同锁文件和本地 pnpm store 离线独立安装，单独编译未改的 Node，其他未变依赖使用相同版本的构建。baseline-sha、baseline-install.log、baseline-build.log、base-ui.log、baseline-filter、base-cases.log 记录复跑。仅选择候选失败的 14 项，全部复现。same.py 对照测试名、栈帧位置和首条错误摘要，归一化端口、节点 ID，省去超时最后一次动态探测内容，见 end-to-end-compare.log。这证明现象在基线上也存在，不能据此声称各失败路径已功能通过。

| 同一失败位置 | 数量 | 观测边界 |
|---|---:|---|
| 历史角色预览 | 1 | 两端预览均含当前 ROLE 正文，与旧断言相反 |
| 获取用户 WebSocket 票据 | 7 | 分支、两种人工审批、停止、三种审批模型用例的无请求体 POST 均为 415，未进入后续业务断言 |
| 创建助手 | 2 | 创建与群聊寻址路径在创建时均返回 422 |
| 群发重读 | 1 | 选择模型校验均未通过，409 |
| 定时提醒、Global 子任务、心跳 | 3 | 在各自相同等待点超时。没有据此推断三者共因 |

### 额外连续旅程

独立于上述 26 项另跑 test_public_continuity.py。两棵树分别以自己的真实 IM、Node、DSH 和本地 recording provider 运行，见 public-base.log 和 public-candidate.log。两端无请求体获取 WS 票据均为 415，按 Web 的 src/IM/frontend/src/realtime/user-stream/index.ts 发送 JSON 空对象均为 200。收到真实 WebSocket 消息完成事件。首次和修改后预览都含当时角色，修改后无旧角色。连续四轮实际模型请求的用户标记分别为 [1]、[1,2]、[1,3]、[1,2,4]。后两轮分别是从首轮分支及回到原聊天，原聊天没有混入分支。角色按首轮旧、其余新，read 工具按关闭、开启、关闭、开启，逐项断言两版均通过。这些结果不计入原套件通过数。

本机不替代 Windows 真机与跨系统 CI。为遵守共享主机的串行资源限制，本地分阶段执行风险相关测试，全量后端交 PR 六分片验证。#882 的 PR 入口运行 Windows source smoke，Windows 全量六片和升级混沌属于另行触发的 nightly。
