# bugfix-1261 独立版启动避让已有通配监听

## Relations

- Related: feat-921-desktop-local-solo-workspace、bugfix-1061-desktop-solo-startup-timeout、feat-1252-node-credential-privacy

## 原始报告

> ok，先合入，然后再修这两个问题

本单处理 #1054 验收中发现的第二个问题。macOS 独立版 headless host 启动时已有 Node 服务占用通配地址，出现 `invalid solo bootstrap secret`。原安装包改用空闲端口即可启动。微信问题单独跟进。

## 现象 / 复现

在 macOS 的隔离环境中让合成 Node HTTP 服务使用系统分配的高位端口，分别监听 IPv4 通配、双栈通配、IPv4 回环。设置独立版首选端口为该端口。在应用启动完成前已有服务可以响应健康检查，桌面端可能错误地向它初始化本地账号。不能向占位服务发送任何初始化凭据。

在 `322271cd3` 基线单独复用选端口的 Rust 绑定调用，发现前两种监听下 `127.0.0.1` 探测均成功，第三种监听下 `0.0.0.0` 探测也成功。禁用地址复用后相同组合均报告地址被占用。全程不访问用户的实际监听服务。

## 根因

- `apps/desktop/src/local_im/startup.rs` 用标准库 TCP 监听成功推断端口空闲。macOS 上允许地址复用的通配和具体地址可以同时绑定，探测成功不保证桌面端通过回环访问的正是自己的子进程。探测结束和实际启动之间也可能有其他进程先绑定。
- `readiness.rs` 在子进程尚未完成监听时便可接受任意 HTTP 2xx。进程还活着只证明它尚未退出，已有服务的成功响应会跳过冲突重试，提前写回地址并调用 `bootstrap.rs`。旧测试覆盖了慢启动、超时、取消和退出，未覆盖另一个服务更早响应。
- `ddc5c8fcd` 引入独立版时已采用上述探测与健康判断，`6464964fd` 拆分模块时延续。按 [原设计](../feat-921-desktop-local-solo-workspace/design.md) 与 [桌面契约](../../../specs/im/desktop-client.md)，被占用时应自动换端口，保留本机身份、会话和绑定，维持本机与局域网的监听边界、取消、超时及冲突重试。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 本机启动 | 已有监听或启动抢占时能否自动恢复，且不把凭据交给占位服务？原监听范围、启动等待与生命周期是否保留？ | change-code-review | 审查选址和就绪路径，核对合成监听、Node 子进程测试与隔离 headless host 实测 |

**关键旅程录屏**：本单修复宿主进程启动，无界面改动。用真实 headless host、端口归属、请求记录和工作区就绪状态验证，窗口录屏无法显示初始化请求的归属。

## 修复

- `3719720b2` 使用不复用地址、不开始监听的 IPv4 套接字检查候选端口。保持首选端口、候选段与系统分配的顺序。每次启动从子进程日志的新写入位置开始，等待 IM 在成功监听后输出当前端口，再检查 HTTP 健康和进程存活。上次启动的就绪和地址占用记录均不参与新判断。
- `8b87d2de1` 处理独立审查发现的 macOS 局域网竞争。系统允许通配和更具体的回环监听共用端口，回环请求优先到具体地址。宿主确认通配监听后，在健康检查前后都尝试复用并绑定精确回环地址，不开始监听。若已有具体监听阻止此操作，宿主只停止自己的子进程并继续换端口。
- `beca3ff3f` 将选址和启动测试归入 `local_im/startup/tests.rs`，保留全部断言。`7c6545f52` 根据 Windows CI 的复现，在 Windows 上依次检查通配与回环地址。两次探测均不启用地址复用，局域网启动时也单独检查具体的回环地址。依据见 [微软 Winsock 的同用户绑定行为](https://learn.microsoft.com/en-us/windows/win32/winsock/using-so-reuseaddr-and-so-exclusiveaddruse)。
- 不改变网络协议和监听范围。沿用 [IM 启动入口](../../../../apps/im-server/src/main.ts) 自 `ebd3411e4` 起在 `app.listen` 成功后输出的 `IM listening on <port>`。更改该输出时须同步检查桌面启动。这里处理启动阶段的误连，不承诺能防止本机进程在启动完成后主动替换监听。

## 验证

- macOS 的隔离 Rust 复现中，旧逻辑选择了已被占用的 57618。修复后用 `cargo test --locked --offline --manifest-path apps/desktop/Cargo.toml --lib -- local_im:: host_server::tests::solo_network:: host_server::tests::workspace_switch:: --test-threads=1` 运行相关测试，15 项通过。保留原慢启动、取消、超时、退出与工作区断言，并验证过期日志、误响应、地址占用重试与 LAN 抢占。
- 在隔离目录启动实际 macOS headless host 和本地 IM、Node。双栈占位 62156 时换到回环 18013，回环占位 62236 且启用 LAN 时换到通配 18014，空闲首选 62311 保留。三次的本地用户与节点身份一致，节点已连接，配置地址与进入就绪状态的 IM 一致。
- 另一次用临时入口脚本在宿主预检结束、实际 IM 模块加载前暂停，独立进程绑定 127.0.0.1 的临时端口 62048，然后继续加载。IM 确实成功监听通配 62048，宿主结束首个自有进程，重试通配 18012 成功。所有受测占位服务均被保留，收到零连接、零 HTTP 请求、零初始化凭据。
- [首次 CI](https://github.com/Mrchen116/nano-multiagent/actions/runs/52884062164) 中 Rust 测试文件 894 行超出 800 行，两个 Windows 作业也出现同一通配地址冲突断言失败，各 282 通过、1 失败、2 忽略。拆分后 macOS 相关用例再次 15/15，源码规模检查阻断 0 项。[第二轮 Windows 桌面契约](https://github.com/Mrchen116/nano-multiagent/actions/runs/52885580410/job/163725066756) 和 [Windows 宿主](https://github.com/Mrchen116/nano-multiagent/actions/runs/52885580410/job/163725066784) 均通过，两个作业的 Rust 库测试分别为 283 通过、0 失败、2 忽略。
- 本机只验证源代码构建的 macOS 宿主。未在本地运行 Windows、签名安装包或真实 Tailscale 服务。未访问用户的实际监听服务。
