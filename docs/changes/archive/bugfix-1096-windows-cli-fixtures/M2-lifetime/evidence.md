# M2 退出事件与目录持有者

## 对照实验

- [039654a49 原代码实跑](https://github.com/Mrchen116/nano-multiagent/actions/runs/51111960925/job/157834375726)。在 windows-2025 跟踪真实子进程。自然运行第三轮 PID 8148 已 ESRCH、exitCode=null，16ms 后仍写 session/prompt，此后才分发退出通知。控制实验在分发前观察 PID 5152 退出，第二轮结果为 write EPIPE。没有改变 CLI 接收或回复内容。
- [c66f3ea40 原代码关闭屏障](https://github.com/Mrchen116/nano-multiagent/actions/runs/51112716969/job/157837044752)。仅在测试宿主将实际 taskkill 延迟到调用方拿到结果。cmd.exe 5228 与 Node 7796 都存活，记录的工作目录就是删除失败的批次目录。rmSync 抛 EPERM。此对照证明具体交错足以致错，未估算线上发生率。
- 本机在旧实现上新增两个阻塞 close 的真实进程用例，分别停在握手和成功返回之后。POSIX 允许删除进程仍在使用的目录，故两项均在确认 PID 存活后、检查目录仍存在时失败。

## 修复与复验

CliProcess 仅在即将复用或关闭时检查退出事实。原来驱动在 OS 已退出而 Node 通知尚未分发时仍会被复用。现在复用前按已有恢复逻辑重新绑定，不重试已发送的请求，不跳过最后的协议帧。测试核对旧 PID 消失、替换进程、两个输入各一次及第二次请求内容。缺少 session/resume 能力的引擎可能经历恢复探测再重建，进程总数不等于请求次数。

Dreaming 在 onSpawn 登记本批目录使用者，握手完成前已可追踪。关闭正常完成即释放登记。结算时若仍有使用者，共享同一关闭结果并异步完成删除，迟到的 finally 不重复删除，异步失败显式记录。同步删除失败仍传播。没有延长现有看门狗或关闭时限。关闭屏障同时核验回执与 busy 释放、父子 PID、目录存在与最终删除、唯一账本结果。

- [98fc83879 Windows 主运行及附加复验](https://github.com/Mrchen116/nano-multiagent/actions/runs/51114120054/job/157841977448)。Node 24.22.1、Python 3.12、windows-2025。原 117 项全部通过，新增两项也通过。执行 25 个完整文件 118 项和 desktop-local-admin 的单独 PATH 场景。该文件另 10 项不属于本专项。三轮额外复测，每轮 1 项委派、空闲退出、两项原 Dreaming 场景和两项新增屏障，共 18/18。
- 同一运行的 Compare gated taskkill after fix 步骤单独复现早先的关闭屏障。释放时 7436 和 6580 均存活。taskkill 返回成功，7436 已 ESRCH，随后才删除目录。断言在本步骤退出前确认两个 PID 均消失、目录不存在。三个混装目录哨兵均通过。定向工作流交付前移除。
- macOS 隔离 HOME 和 PATH，两个新增用例和两个原恢复场景 4/4，25 个完整文件及单独 PATH 场景共 119/119。另测 windows-ipc-spawn-and-vault、custom-acp-main-runtime 共 15/15。CLI 编译、类型检查、生成客户端契约与 inventory 通过，实际 IM 请求 54 条，未挂载 0。

## 组合补验与显式资源空闲

- [组合 51132986561](https://github.com/Mrchen116/nano-multiagent/actions/runs/51132986561/job/157908357876) 使用 #889 的 317ede3cb。一个用例在 whenIdle 后仍探测到子 PID，另一个在测试夹具清理 nano-cli-dream-handshake-* 时 EPERM。与前文运行时删除 stageRoot 的 EPERM 路径不同。[单 worker 对照](https://github.com/Mrchen116/nano-multiagent/actions/runs/51137476209) 同一输入这两项通过。没有据此放弃进程和清理断言。
- 本地以真实 CLI 和受控关闭屏障验证。原实现的握手、正常完成和关闭失败三种情形都在释放屏障前误报空闲。76b95282c 在每个 agent 内登记在途清理，whenIdle 在原结算后收齐它们，失败向等待者报告并保留日志。时钟按原规则等待 whenSettled。双助手实测 A 保持关闭屏障时 B 仍产生预期账本结果。人工注入关闭错误的用例期望看到一次受控错误，确认实际进程已退出并回收该用例留下的目录。原 PID 断言仍为 whenIdle 后直接探测，握手测试也在清理自己的目录前显式等待。不改变运行、看门狗或测试时限。
- [补验 0672c1e4b](https://github.com/Mrchen116/nano-multiagent/actions/runs/51150674541/job/157970028189) 基于 develop 4616ce6ce。在 windows-2025 运行原 117 项和 3 项屏障场景，共 120/120。额外三轮各 8 项，共 24/24。独立延迟 taskkill 时，回执已返回，父 PID 9740 和子 PID 10032 都在运行，工作目录存在，显式等待未完成。释放后观察到 taskkill 成功和目录移除，whenIdle 返回后两个 PID 均已消失。检查批处理启动器的只读独占打开，屏障前后均成功。不能认定原夹具 EPERM 是该脚本长期被占用，仍未直接捕获当时的具体句柄。能确认的是此前夹具在进程树关闭尚未完成时即可进入销毁。
- macOS 76b95282c 原 117 项加屏障 3 项全部通过，watchdog 和 host-scheduler 窄测 13/13。同步最新基线后，逻辑时钟、CLI 主契约与 watchdog 18/18，另测自定义 PATH 1/1。#892 同文件的 Windows 管理测试时限与代理回滚修正原样保留，#891 逻辑时钟通道与此次运行时结算分层，#881、#894、#897 未修改本单进程生命周期。未重跑组合六片。

## 独立复验发现的快速失败与文件读写竞争

- 34752224f 复现了另一种顺序。真实关闭 Promise 快速拒绝时，已从运行中开始等待的调用方读到空集合，尽管日志显示关闭失败。新增用例在旧实现得到 undefined，修复后在提交批次时登记贯穿回执和关闭的同一结果。回执之前、之后进入的等待者都能观察到该次关闭失败。与受控关闭失败有关的预期错误日志有对应断言。
- [7c843b29c 验证](https://github.com/Mrchen116/nano-multiagent/actions/runs/51152629505/job/157976875154) 主套件 121 项通过，但额外复跑中委派交还停在 running。实际日志是 dsh-storage-json 在写完成态时 rename 临时文件至 worker.json 报 EPERM。此时测试在轮询打开同一文件。原生对照表明保留读句柄足以令同款替换报 EPERM，关闭后立即成功。未证明历史失败时唯一的持锁者。测试改为逐轮先确认 CLI 已退出且 MCP 文件已释放，再读一次持久化结果，保留原有完成、身份与交还断言，额外拒绝上报投递失败日志。不改 DSH 实现。
- [49791e21d 最终 Windows 定向复验](https://github.com/Mrchen116/nano-multiagent/actions/runs/51153851546/job/157981141855) 25 个文件 120 项，加自定义 PATH 场景 1 项，共 121/121。三轮额外运行每轮 1 项委派和 8 项进程回归，27/27。真实 taskkill 屏障下再次确认两 PID 9720、4056 及目录释放，空闲未提前完成，启动器可独占打开。macOS 5a16868d9 同范围 121/121，d278e55b5 单独复验变动的委派用例通过。CLI 类型检查、生成契约与 54 条 IM 请求清单通过。
