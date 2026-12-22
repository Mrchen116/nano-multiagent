# 微信状态权限与测试回收设计审查

## Round 1

- reviewer: Codex /root/design，独立于设计作者
- target: 099d9a9dd3be7a3d4d8fc6d77e72402106ea7965 的 incident、design 和 M1-state
- review_mode: full
- mode_reason: Gate 2 首次审查
- started_at: 2026-12-22T18:35:34Z
- completed_at: 2026-12-22T18:36:56+00:00
- duration: 82 s
- Verdict: Issues Found，0 CRITICAL / 2 WARNING

### Coverage

- 核实 [51132986561](https://github.com/Mrchen116/nano-multiagent/actions/runs/51132986561) 的四条失败。片 5 第 1565 行仅证明 mode 读到 0666，无法判定 NTFS 权限。片 6 第 4718 行与片 1 第 1553、1567 行均在删除临时目录时 EPERM。cli-main-contracts.test.ts:275 和 credential-wakeup.test.ts:17 起的夹具持有未关闭的 SQLite。HostScheduler.stop 负责关闭其库，SingleThread、GlobalAgent 的 stop 是异步的，NodeStore 和 InboxStore 各自提供 close。持有者在失败路径也依次执行停机、关闭及立即删除符合职责。业务断言和删除错误均须保留。
- apps/node/src/main.ts:763、1390–1415、1488–1492 将专用 wechat-state 传给真实连接、清除及撤销探测。managed-channels.ts:286–290、323–329 已能处理启动失败并等待 stop。Channels 在首次打开前保护文件，复用现有管理器和清理路径是恰当的。apps/node/src/platform-io.ts:113 位于上层，两个 GatewayHost 的 PrivateDirectory 只处理目录，不能单独清除已有库的显式 ACE。包内调用系统 ACL 接口可避免新增宿主协议和反向依赖。
- docs/specs/gateway/external-channels.md:433、470–479、571 已要求单轮询、停机、受保护的绑定缓存和清除。改用等效的原生 ACL 实现也能满足现有条款，无需限定实现、修改契约或安排一次性迁移。五端矩阵覆盖共享 Node 路径，无 UI、模型输入、跨组件旅程或安装包交付变化，无需原型、录屏或对应专项。
- M1-state 单组覆盖四项归属。POSIX 与 Windows 真实文件、回环服务、三文件全量及 CI 门禁适合本次范围。尚未实施，本轮不承诺任何运行结果。

### 历史问题闭环

首次审查，无历史问题。

### Issues

- **R1-W1**　design.md:18、58 的“无效状态根”无法验证权限设置失败时停止启动。即便恢复 connection.ts:169 的吞错逻辑，目录无效时 mkdir 或 SQLite 自身仍会拒绝打开，测试照样通过。应在可创建数据库的有效临时目录中令权限准备明确失败，例如在测试中仅使权限准备函数拒绝。断言 start 拒绝、没有新库、回环端没有轮询，保留真实 ACL 和 mode 的成功路径检查。
- **R1-W2**　design.md:14、18 仅规定比对访问规则与当前 SID，未说明旧目录或旧库的所有者不同怎么办。[Windows 对象所有者](https://learn.microsoft.com/en-us/windows/win32/secauthz/owner-of-a-new-object) 默认可修改 DACL。如果旧对象归另一用户，单独清除显式 ACE 后该用户仍能恢复访问，现有验收却会放行。应明确所有者处理，至少在无法确认当前用户独占时拒绝使用该旧状态，Windows 验收独立检查所有者与有效 ACE。无需为此新建系统账户。

### Recommendations

- **R1-R1**　撤销探测补一个“主库不存在时不创建主库”的断言。apps/node/src/main.ts:1491 会枚举缓存通道，可能先于该通道启动。[SQLite WAL 只读说明](https://www.sqlite.org/wal.html#read_only_databases) 允许已有 WAL 模式数据库的只读连接创建辅助文件，避免将此断言外推成既有数据库完全没有文件操作。

### Author Resolutions

- R1-W1 accepted。有效目录才可区分权限失败与普通 IO 错误，接口与数据流改为仅拒绝权限准备步骤，独立核对无新库及请求。
- R1-W2 accepted。架构总览与验收加入所有者检查，不能只看 ACE，不能设定则拒绝使用。
- R1-R1 accepted。新增缺库的只读探测检查，仅对主库不存在作断言。
