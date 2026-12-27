# M1 设置与命令

基线 5db464017，合入本分支后为 00b4e5300。Gate 2 后上游仅涉及本单之外的改动，入口和扫描器未变。执行环境为 macOS Air，Node 24.22.1、pnpm 11.7.0、Python 3.12.9。本地原件在 /private/tmp/refactor-1111-evidence 下，均不入库。

- 基线从同一工作树用锁文件离线复用 968 个包，pnpm build 和 inventory:contracts --json 输出为 build.log、base.json。前端 npm ci 离线安装，见 frontend.log。
- 命令表与目录接入后，按 Runbook 首组加 worker-models-bridge、global-relay-scale，单 worker 11 文件 96 项通过（m1-test.log）。对照 IM node-rpc-policy.ts 与 node-rpc.ts，配置 get 与角色读取在 Windows 均有 60 秒且断连拒绝。配置读取忽略调用方取消，迟到缓存只接受匹配连接、请求和响应类型。角色读取允许取消，在未命中配置超时记录时可吸收迟到回复。计时和迟到由 node-rpc*.test.ts 覆盖，取消及断连策略另按分支核查，未声称逐组合实机测试。node-rpc-release 使用当前两端及冻结历史帧。
- 反例 negative.cjs 仅在编译器内存移除角色 handler，唯一诊断为 NodeHandlers 缺少 node.agent.role.request（m1-negative.log）。真实构建保留 39 个静态键。node-rpc.test.ts 保留 ACK 屏障。
- 换行后的 Relay 调用在旧扫描器中丢失 node.capabilities.changed（m1-before-scanner.json）。relay-inventory.test.ts 对换行和注释两例期望两个发送点，旧扫描器得到空数组（m1-red.log）。改为检查调用接收者语法，保留非 Relay 反例。复核正式扫描与 IM inventory 测试及运行设置、ACP，共 4 文件 12 项通过（m1-green.log），与前组有重叠。CI 仍由全量库存核查和后端分片收集。
- m1.json 与 base.json 对照，apps/node/src 非 package-export 的边界、方向、操作多重集均为 323 项，无增减。公开导出另由 inventory 检查。
