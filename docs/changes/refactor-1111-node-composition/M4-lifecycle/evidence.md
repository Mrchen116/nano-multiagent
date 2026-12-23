# M4 配置、生命周期及本机入口

基于 c05ab2ebb。配置服务负责启动时的能力验证和配置投影、主根恢复与持久操作。生命周期宿主连接各引擎停启证明和删除账本。本机服务在每次读取时检查 owner、删除状态和 Global 归属。目录预热及 CLI 整理定时器跟随各自领域，main 保留启动时机、统一更新屏障和计时器清理。

- 本机 IPC 新测试用真实 socket 反复读取同一助手，依次改变 ledger、Inbox，核对其他助手、非 Global 与外部 owner 对照。单独去掉 ledger 检查时返回了旧 session-a，测试在第 4 次调用失败。恢复后新建三文件共 6 项通过。原件为 /private/tmp/refactor-1111-evidence/m4-red.log 和 m4-pre-test.log。
- Runbook 第四组加真实入口、生命周期和新增测试，单 worker 12 文件 80 项通过，见 m4-test.log。生命周期开关、过期 PID、空节点、更新、桌面管理、本机 Work、IM 真实回执和注册期间的跨目标投递均执行。前面各组的文件有重叠，不累加作唯一测试总数。
- 用 TypeScript 语法树比较非 import 字符串值，原 380 种只减少了 typeof 检查的 undefined，脱敏器现在是必传依赖。新增三个类型索引键。协议文本与历史提示未变，见 literals.log。该比较仅作辅助，不代替产品与契约验证。
- inventory:contracts --json 通过，Node 非包导出多重集仍为 323 项。main 767 行，新增手写生产文件最大 575 行，新增测试 26 / 146 / 71 行。
