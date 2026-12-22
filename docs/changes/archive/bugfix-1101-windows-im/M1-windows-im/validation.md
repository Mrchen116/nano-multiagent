# M1 Windows IM 定向验证

两次上游六分片 [51091637783](https://github.com/Mrchen116/nano-multiagent/actions/runs/51091637783) 和 [51112347408](https://github.com/Mrchen116/nano-multiagent/actions/runs/51112347408) 的 IM 失败按完整测试名去重。共同 20 项、仅第二轮 4 项、仅第一轮 12 项。定向复验跑完所涉 25 个文件，另验共用 server-fixture 和 channel-node-fixture 的 7 个文件。下列数字按每次运行单独统计。

| Windows 2025 运行 | 提交 | 文件 | 通过 / 全部 | 原失败并集通过 | 说明 |
|---|---|---|---|---|---|
| [独立基线](https://github.com/Mrchen116/nano-multiagent/actions/runs/51118261569) | cb1c33462 | 25 | 102 / 127 | 11 / 36 | 保留旧实现，复现权限、换行、依赖发现、清理和时序失败 |
| [第一次](https://github.com/Mrchen116/nano-multiagent/actions/runs/51119010399) | eed9493e8 | 25 | 116 / 127 | 28 / 36 | Get-Acl 模块加载失败、回执读取早于消息和多处磁盘耗时 |
| [第二次](https://github.com/Mrchen116/nano-multiagent/actions/runs/51121445394) | 46e18bf61 | 25 | 125 / 127 | 34 / 36 | 统计排空 10 秒仍有 144 项，代理限流超过 15 秒 |
| [第三次](https://github.com/Mrchen116/nano-multiagent/actions/runs/51123379182) | a854418c1 | 25 | 123 / 127 | 34 / 36 | 原两项已过，导出、租户和微信计时失败，旧接收端用例未等 Worker 就绪 |
| [第四次](https://github.com/Mrchen116/nano-multiagent/actions/runs/51124926518) | fe67db38a | 25 | 127 / 127 | 36 / 36 | 原范围无跳过 |
| [扩大范围](https://github.com/Mrchen116/nano-multiagent/actions/runs/51126446656) | 13ee3fab6 | 32 | 146 / 146 | 36 / 36 | 旧库样本修复后再次全过，无跳过，独立审查随后另复现日志路径竞争 |
| [日志竞争修正](https://github.com/Mrchen116/nano-multiagent/actions/runs/51128803688) | d9cdc1733 | 32 | 145 / 146 | 36 / 36 | 安装清单缺 source_commit 的用例超时 |
| [安装库准备修正](https://github.com/Mrchen116/nano-multiagent/actions/runs/51130645048) | 9bc356764 | 32 | 142 / 146 | 33 / 36 | 渠道入站、微信回执、千轮定位和双 Agent 恢复外层超时，首项清理还报 EPERM |
| [最终复验](https://github.com/Mrchen116/nano-multiagent/actions/runs/51132528086) | c56cd8e92 | 32 | 146 / 146 | 36 / 36 | 原失败与额外 19 项均通过，无跳过，未再出现清理错误 |

复验命令和具体文件清单见提交 c56cd8e92 的 .github/workflows/verify-1101.yml。使用 Node 24.22.1、pnpm 11.7.0、Python 3.12、锁文件、完整工作区构建、chore-1090 在 5a8b9925f 的两个 Windows helper 编译命令与 pnpm test --reporter=verbose。未修改既有 CI，057c8a2a7 仅移除此临时工作流。macOS 使用相同文件列表和 pnpm exec vitest run --maxWorkers=2 --reporter=verbose，25 文件 127 项通过。相邻 7 文件首验 18/19，微信升级用例预置了旧库，VACUUM INTO 报 output file already exists。保留已有文件交给正常迁移后 19/19，最终在 057c8a2a7 合跑 32 文件 146/146。

## 结果与证据边界

- Windows 临时目录的密钥与迁移归档直接读取 DACL。只允许当前用户、SYSTEM 和本地管理员。创建失败通过目录拒绝新增文件实测。POSIX 保留 0600。未证明任意开放共享目录的继承策略。
- Windows inbox bsdtar 3.8.9 在中文 PAX 路径报不可读文件名。Windows 用 Python UTF-8 tarfile 解压，macOS 用系统 tar，均检查归档头、长中文附件内容、原库、迁移实例启动、登录与历史。未修复 Windows 自带 tar 的兼容性，未把 Windows 包拿去启动容器。镜像工作流另验 Linux 的 Compose。
- 统计写失败使用真实磁盘 SQLite 日志路径冲突，HTTP 返回 503，暂停、正常读与重试均验证。仅饱和队列和代理配额场景用线程内存 SQLite，仍发出原来的 300 次统计和全部限流请求。检查 256 项饱和、撤回请求明确失败、清空后零投递和重新授权后一次投递。真实回环接收，无对外业务请求。
- 身份与安装按依赖逆序回收，重启读取原落盘库。旧库建表合入单次事务。路由清单改为独立内存库，保留真实 Fastify 注册。与 eed9493e8 的磁盘库结果对比，去除版本和工作树元数据后清单完全相同。外部脚本强制 CRLF 变异，缺项和误路由仍须检出。
- 工作恢复先以分会话事务准备 3205 项前缀，错误点和之后的交替事件仍逐项提交，保留真实修复脚本、跨进程恢复与完整计数。容量场景保留 40 × 50 轮与物理文件、逐批核实游标，最终实测 57.5 KiB/Agent 逻辑和 115.9 KiB/Agent 物理，未改变空间上限或 60 秒测试时限。
- 迁移 CLI 全链路测试单项上限从默认 15 秒调整到 30 秒，覆盖独立 CLI、原生权限读取、系统解压、第二次服务启动、登录与取历史。两条真实渠道场景和 1,000 轮 50 页跨进程定位从默认 15 秒调至 30 秒。双 Agent 重启恢复从 30 秒调至 60 秒，内部两段 15 秒排空与单帧等待均保留。统计线程启动按 ready 状态最多等 5 秒，跨进程只读统计查询使用 5 秒 SQLite 锁等待。未改全局测试时限、产品预算或生产实现。
