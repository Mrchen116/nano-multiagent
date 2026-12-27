# M1 状态保护与资源回收

## 复现与反例

Windows 2025，Node 24.22.1，pnpm 11.7.0。三轮同源失败位置，按微信轮询、调度逻辑时钟、凭据 SingleThread 与 GlobalAgent 排列。

| Run | 微信 | 调度 | 凭据 |
|---|---|---|---|
| [51091637783](https://github.com/Mrchen116/nano-multiagent/actions/runs/51091637783) | 157762927202:1582 | 157762927076:4463 | 157762927455:1861、1873 |
| [51112347408](https://github.com/Mrchen116/nano-multiagent/actions/runs/51112347408) | 157835756668:2371 | 157835756603:5252 | 157835756854:2446、2458 |
| [51132986561](https://github.com/Mrchen116/nano-multiagent/actions/runs/51132986561) | 片 5:1565 | 片 6:4718 | 片 1:1553、1567 |

原 SQL 撤销探测会创建空文件，6285834ff 在 macOS 的微信文件 5/6 通过，失败于预期 ENOENT。另一次隔离 Vitest transform 只把 prepareWeChatState 改成吞错，权限准备拒绝的用例在 start 意外成功处失败。运行中的回归还会主动把旧库改为 POSIX 0644 或 Windows Everyone 只读，确认检查器能拒绝，再验证重启后权限恢复。

## Windows 定向实跑

只在本 unit 的临时 workflow 按 #882 的 build-helpers.ps1 准备两种宿主，三文件均整文件执行，无调整全局预算、跳过或外网业务请求。

- [08c450767 / 51138646499](https://github.com/Mrchen116/nano-multiagent/actions/runs/51138646499/job/157928131593) 为 13/14，三处目录删除均恢复，测试 PowerShell 加载 Get-Acl 失败。检查改为直接调用 .NET 读取 NTFS 安全描述符。
- [68d4dae72 / 51139202793](https://github.com/Mrchen116/nano-multiagent/actions/runs/51139202793/job/157930082038) 为 13/14，当前用户独占授权但三个新文件的所有者是 Administrators 组。保留原断言，SQLite 初始化后再设定并核验所有者，失败时关闭数据库且不轮询。
- [9debe24c9 / 51139749690](https://github.com/Mrchen116/nano-multiagent/actions/runs/51139749690/job/157932010438) 为 3/3 文件、14/14 项通过。微信单轮询 5714 ms，原 15 s 预算。主库、WAL、SHM 和目录的 owner 与唯一 FullControl ACE 均为当前用户，新建与旧库修复均检查。未运行 Windows 六片。

## 本地补验

Node 24.22.1、pnpm 11.7.0，离线共享 store，单 worker。macOS 未修基线与 9debe24c9 分别跑 design 的三文件命令，均 14/14。另跑微信入站与上传两文件 4/4。仅回环 HTTP，不调上游账号。

基线只构建四个包时 inventory 报其余包缺少公开入口，补建 trajectory-ui、dsh-integration、im-server、node 后通过。命名与大小单测默认按 main 比较会命中历史文件，按 PR 实际 NANO_TEST_BASE_REF=origin/develop 复核。9debe24c9 通过渠道构建、pnpm check:client-contracts、pnpm inventory:contracts（54 个具体请求，未挂载 0）、pnpm check:ios-runtime，运行时依赖、命名和大小、生成客户端契约检查共 19/19。

## 独立审查后的旧状态补验

初审在 57a9008cd 用子进程写入后直接退出，留下真实库和 WAL、SHM。三者均放宽为 0644，实际收到 getupdates 时 POSIX 仅主库恢复 0600，两个辅助文件仍为 0644。将这一场景写入同一用例，修复前微信 5/6 通过，报 expected 420 to be 384。修复后仅主库允许创建，既有 WAL、SHM 与回滚日志同步收紧，辅助文件缺失才忽略 ENOENT。重新回放至 getupdates 时三者均为 0600。

06e27b1d4 在 [Windows 2025](https://github.com/Mrchen116/nano-multiagent/actions/runs/51141150079/job/157936906302) 和 macOS 分别重新跑完原三文件，各 14/14，Windows 同样给真实残留文件加 Everyone 只读后验证恢复。渠道构建、生成契约、inventory、iOS 运行时和 19 项契约检查复跑通过。临时 workflow 已移除。
