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
