# M1 测试说明

## 覆盖清单与反例

按 [六片基线](https://github.com/Mrchen116/nano-multiagent/actions/runs/51091637783) 的失败文件、测试名和替身启动方式定位，共 86 项。cli-runtime 53 项，DSH 27 项，Node 6 项。其中 desktop-local-admin 只取 probes workers with candidate PATH 这一项。该文件其余 10 项未纳入此 Windows 专项，未对源文件加跳过条件。另覆盖 hot-switch-and-proactive 和上述套件中原本通过的用例。

- 直接启动。auth-probe-and-drivers 的 shell 脚本出现 spawn EFTYPE。main-engine-recovery 37 项失败，出现首次握手后预期的 wire 缺失。改用 Node 脚本及实际平台可执行入口，保留身份冲突不重开、拒绝越权、终止进程与下次恢复。
- 按名发现。local-worker-drivers 有 7 项失败，含 Worker codex not found on PATH。隔离 PATH，保留生产发现和 spawn。在本地受控后备目录放同名命令，确认原路径可触发哨兵，隔离后缺少替身得到 ENOENT，装入替身则原样接收空参数、空格、符号、中文并传播退出码 13。
- 模型探测。ESM 显式用 .mjs，CommonJS 替身按裸名安装。会话 stop 之后 close 释放工作目录。插件和委派保留真实 MCP 子进程和非所有者拒绝。POSIX 0600 与 Windows 真实 ACL 分别验证，不让秘密进入命令行。

## Windows 调查记录

每轮均为专属分支临时 push workflow，windows-2025 和 Node 24.22.1。仅运行所列文件及单个本机管理用例。下列失败保留在原始运行中。

| 运行 | 观察及后续 |
|---|---|
| [2da4329ee](https://github.com/Mrchen116/nano-multiagent/actions/runs/51099988232) | 111/117。区分 ESM 探针、会话仍占用 cwd、PowerShell 模块不可用和两项恢复超时。改为 .NET 读取实际 ACL，保留调度中即时重启被拒断言，清理前确认 prompt 到达。 |
| [d05ccabee](https://github.com/Mrchen116/nano-multiagent/actions/runs/51101604285) | 115/117。委派完成后临时文件已移除，改在结果发出前核验权限。直接启动 ACP 仍无法产生半关闭。 |
| [bfd4a61d6](https://github.com/Mrchen116/nano-multiagent/actions/runs/51102634027) | 115/117。委派收尾遇到 EBUSY，断流仍超时。 |
| [e1d255af7](https://github.com/Mrchen116/nano-multiagent/actions/runs/51103751861) | 116/117。额外独立进程实验显示 Node 关闭写端后，父进程未收到 EOF。 |
| [管道对照实验](https://github.com/Mrchen116/nano-multiagent/actions/runs/51104910089) | Python os.close(1) 能在进程存活时发出 EOF。只在 Windows 断流用例用 Python 3 转发原 Node 协议，收到专用控制行即关闭 stdout 并等待，运行时负责回收进程树。 |
| [d550831dc](https://github.com/Mrchen116/nano-multiagent/actions/runs/51105303570) | 116/117。恢复 38 项全部通过，委派清理再次 EBUSY。交还与重绑共用会话 ID 和 --resume，先移除旧捕获，再验证本次结果和进程、配置文件清理。 |
| [dc35b982f](https://github.com/Mrchen116/nano-multiagent/actions/runs/51106499670/job/157815209459) | 117/117。25 个文件 116 项，加单独的自定义 PATH 用例。委派清理再独立运行 3 次，全部通过。断流还验证首回合报 disconnected，原进程退出且第二回合成功。 |

macOS 采用 Node 24.22.1，隔离 HOME 与 PATH。d550831dc 上同范围 117 项通过，dc35b982f 复跑变动的 main-engine-recovery 与 thread-delegated-workers-cli 共 39 项通过。独立运行命令及完整 Windows 文件清单可在末次运行的 CLI fixtures 步骤复查。

本次保留全部相关业务断言。没有验证商业 CLI 登录、外部模型服务或发布安装包。未改生产代码。单次调度用例的提前关停超时发生在启动期间，测试仍检验提交后立即禁止重启，再确认 prompt 送达后清理。没有据此证明生产环境任意启动时点关停均无竞态。
