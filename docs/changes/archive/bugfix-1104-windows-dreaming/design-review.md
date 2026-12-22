# Windows DSH 记忆回归设计审查

## Round 1

### Metadata

- reviewer: Codex /root/gate，独立 Gate 2 reviewer
- target: unit/bugfix-1104-windows-dreaming@f2fe297cf04b22959f186bfbbc50ff3357d3e28b，基线 c8498c97b，incident.md 与 design.md
- review_mode: full
- mode_reason: R1 首次设计审查，覆盖整个 M1-windows
- started_at: 2026-12-23T02:13:49+09:00
- completed_at: 2026-12-23T02:15:08+09:00
- duration: 79s

### Verdict

Approved

0 CRITICAL / 0 WARNING

### Coverage 与证据

- **原始失败**。逐项核对 /tmp/w1090-evidence 下两轮原始日志及 common、new、not-reported 三份 TSV。范围内 51091637783 报 16 条，51112347408 报 15 条，交集 13、并集 18。首轮 157762927076.txt:4533–4535 的两条真实整理超时和 157762927202.txt:2361 的重跑失败仍在复验范围。第二轮增加 157835756796.txt:3022 的清理 EBUSY 和 :3094 的绑定超时。M1 将全部 21 个匹配的 .test.ts 文件纳入 Windows 定向复验，不能用未再报告替代通过。
- **生产组装与职责**。apps/node/src/main.ts:625,756 由 prepareProfile 与 RuntimeSupervisor 启动运行时，packages/dsh-integration/src/client.ts:61–84 写入 base 与 integration 配置。src/index.ts:392 注册 KnowledgeRuntime，src/knowledge/runtime.ts:81 创建 Dreaming，dreaming.ts:1078 调用 runDreamingAgent。已装 dsh-base/cordis.patch.yml:249–257,281–287 在 Windows 选 pwsh 与对应 sandbox；dreaming-agent.ts:109–141 将整合 cwd 指向正式仓并单独注册禁后台、禁超时转后台的 NativeBash。分开核对两种 schema，复用真实工具执行和 Git，能覆盖 157835756796.txt:2987–2990 的错误查找和慢命令根本没启动的假通过风险。测试输入、计时和观察点归本包测试负责，无须向客户端、共享审批或 DSH 引入平台适配。
- **批次和权限**。第二轮 157835756668.txt:2975–3064 包含五项修复或回滚异常，157835756603.txt:5287,5326 涉及容量与主动性，157835757967.txt:1973 起显示索引文本逐行差异。局部固定确定性对照的 Git 配置、独立保留真实换行转换反例，核对原始字节、提交、三次反馈和进度，能区分工具失败、仓库不合法和合法修复。前台写保护、观察池隔离与绑定审批保留。角色消息的路径与链接应按各自载体核对，见 R1-R1。
- **生命周期**。dreaming.ts:543–668 先注册工作，再由定时器触发中止和强制结算。等待实际阶段就绪后推进计时并释放迟到工作，可避开真实 Git 与毫秒期限竞争，仍经过生产超时、部分保存、锁释放和重跑路径。pa-representation-bindings.test.ts:80–86 传入的 match/steps 行经 standardProfilePatch 仅写入配置，未安装本地流处理器。显式本地响应、完成态和关停检查可在不访问业务外网的情况下检验两次 ensure 与 reviewer 输入。
- **契约与验证边界**。docs/specs/gateway/agent-capabilities.md:1049,1165–1175 的同窗快照、独立写者、前台命令生命周期与 Git 防丢规则保持有效。即使用跨平台 Node 文件操作替换平台命令，只要真实维护工具、提交和拒绝路径仍受验证，就符合这两条 Scenario。无产品 delta、迁移、模型输入决策、用户界面或安装包变化，五端矩阵仅 Node 适用，无需原型、录屏和产品专项。M1 的独立代码审查、反例及合法对照、本机窄测、Windows 全范围日志和 Linux CI 分工合理。临时 workflow 只用于本分支并在交付时移除，不改变既有门禁。若定向复现确认独立产品问题，应按设计另行协调。本轮未执行实现验收。

### 历史问题闭环

首轮，无历史 issue。

### Issues

无。

### Recommendations

- R1-R1（可选）。第二轮 157835756854.txt:2402 起的请求中，preferences.md 出现在 Windows 绝对路径，首页仍为原窗口快照。建议在 memory-runtime.test.ts:82 定位 learn-0 的实际工具回执，核对平台路径和读取内容。验证新写入的 Markdown 链接时，可在换窗后直接核对首页正文，避免历史参数命中造成误判。

### Author Resolutions

R1-R1 accepted。工具返回的原生绝对路径和新窗口 Markdown 正文分别断言，避免从旧工具参数取得假阳性。
