# Windows 更新失败恢复设计审查

## Round 1

- reviewer target 为 /root/design，独立审查 195ca59aa 的 incident.md 与 design.md
- review_mode 为 full，mode_reason 为首次 Gate 2
- started_at 2026-12-23T17:13:25+09:00
- completed_at 2026-12-23T17:14:15+09:00，duration 50s
- Verdict 为 Issues Found，2 CRITICAL / 1 WARNING

### Coverage 与证据

- desktop-client.md 的 Windows 平滑覆盖与安装包更新场景已要求保留旧数据、校验和失败恢复。三个里程碑恢复既有保证，无需修改 canonical spec，无一次性迁移。复用既有更新控件，无新界面取舍或模型输入，不需原型。
- M1 从 host_server.rs:326 启动协调、host_server/startup.rs:132 安装 seed 到 local_node.rs:1103、1228 和 updater.rs:889，确认先落目录后写标记与存在即丢 stage 的组合。共用版本判断与发布职责合适，GC 的影响见 R1-C1。
- M2 从 lib.rs:752 进入 acquire_instance_or_forward，原 707–719 仅转发一次，190–215 忽略响应。复用锁、令牌与截止时间，区分确认与释放锁，延迟替身覆盖实际停机入口可行。
- M3 从 host_server/host_control.rs:277 到 updater.rs:3140、local_node.rs:1986–2050，确认 Windows 已有可等待的 Child。启动器继续持有校验职责，updater 负责状态及互斥，独立线程避免阻塞退出。updater.rs:1950、2601 分别保护 switching 与 installer_ 失败重试。M3 串行接续 M1，M2 文件独立。未改变 mac 安装、CI 或 DSH 边界。

### Issues

- R1-C1 · design.md 接口与数据流 1、M1。未界定隔离位置及发布与清理的互斥。lib.rs:776、803 启动 GC，updater.rs:1163、1345–1359 对 versions 下未保留的目录递归清理，隔离副本若仅在同级改名，下次清理仍会被删除。versions 本身为 junction 时，直接枚举还会清理外部目录。请明确隔离副本避开清理范围，验证 versions 安全后才允许枚举、写入或早返回复用，并说明清理与 seed 发布如何避免竞争。用临时目录跨一次真实清理验证隔离副本、外部哨兵与有效版本保留。
- R1-C2 · Runbook for Reviewer。已提到旅程审查和委托方实机，但交给独立 reviewer 的证据仅有 cargo test 与调用链。请明确 product-journey-review 复核委托方隔离 Windows 上受审版本的真实 Desktop 与 Setup 原始证据，包含覆盖后启动及数据保留、旧宿主仍在时进行中防重、失败可见与重试，界定替身验证和实机观察各自范围。缺失必验实机证据时保留待验，不用 CI 替代。无需本线程操作真实安装。
- R1-W1 · Runbook for Reviewer。desktop-update-pill.tsx:183、desktop-update-presentation.tsx:148 会呈现切换与失败，用户可见行为有变化。请安排委托方同次隔离联验录制短片，展示点击、进行中、失败及重试，并给出原件交接方式。

### 历史问题与建议

首轮无历史问题，无额外建议。

### Author Resolutions
R1-C1 accepted，GC 的确递归删除 versions 下未保留目录，设计补充隔离范围、锁和清理测试。
R1-C2、R1-W1 accepted，补充分阶段验收、独立联验职责及录屏交接，按委托方指定边界执行。

## Round 2

- reviewer target 为 /root/design，22eda84e6
- review_mode 为 delta，mode_reason 为补充 GC 与发布协作和分阶段验收，未调整场景及里程碑
- started_at 2026-12-23T17:14:58+09:00
- completed_at 2026-12-23T17:15:11+09:00，duration 13s

### Verdict

Approved，0 CRITICAL / 0 WARNING。仅批准设计，实机旅程仍待验。

### Coverage 与历史问题闭环

retained_from: Round 1。对照 195ca59aa，仅 design.md 审查补充与报告变更，原契约、M2 停机、M3 子进程职责和依赖顺序沿用首轮证据。

- R1-C1 closed。作者采纳隔离和互斥要求。补充第 1 条把隔离目录移出 updater.rs:1345–1359 的 versions 清理范围，发布和 GC 共用文件锁，准备与清理前拒绝重解析根，约定跨清理保留验证。
- R1-C2 closed。作者采纳分阶段验收。补充第 2 条限定本线程推进至 draft PR 与 CI，合入前独立审查受审 SHA 的真实 Windows 产物记录和数据保留结果，替身验证不能关闭实机缺口。
- R1-W1 closed。作者采纳录屏交接。补充第 2 条覆盖点击、进行中防重、失败与重试，随原始日志和版本交接短片路径。

### Issues 与 Recommendations

无新增问题或建议。

## Round 3

- reviewer target 为 /root/design，727dd7cc4
- review_mode 为 delta，mode_reason 为新增五端矩阵、与 Node 已有发布协议适配及桌面提示纠偏
- started_at 2026-12-23T17:25:38+09:00
- completed_at 2026-12-23T17:26:20+09:00，duration 42s

### Verdict

Issues Found，1 CRITICAL / 0 WARNING。

### Coverage 与历史问题闭环

retained_from: Round 2。M2、契约、隔离副本与实机交接不变，R1-C2、R1-W1 保持关闭。R1-C1 的宿主内部互斥仍成立，新增跨进程协作见下。

五端矩阵对照 change-workflow.md:52–64，Desktop 两端原生同步，浏览器、iOS 未消费此入口，节点沿用已有协议无需改客户端。desktop-update-pill.tsx:183–195 对 switching 承诺任务不中断和可取消，安装器不提供该保证。四处按安装模式修正提示，沿用既有操作与错误状态，无新布局或交互需原型。渲染测试验证分支，Windows 录屏仍须复核用户可见反馈，未作视觉验收。

### Issues

- R3-C1 · 实施复核 M1。只跳过锁和同 SHA 版本不能保护 Node 正在发布的目录。apps/node/src/update-worker.ts:360–384 持锁创建无 SHA 的 .version-stage-* 和 .app-extract-*，updater.rs 的 versions 清理会把它们当作未保留目录。请明确 GC 排除这些在用临时目录，并验证持锁跨 GC 保留。另需明确长时间发布期间的锁所有权。Node 使用 proper-lockfile 默认按 mtime 超过 10 秒回收锁（本机依赖 lib/lockfile.js:67–89、208），同名目录本身不足以互斥。请注明如何确保受支持平台活锁不被回收，例如 Windows 句柄拒绝删除，其他平台维护租约或等效保护。

### Recommendations

无。

### Author Resolutions
R3-C1 accepted。635261527 增补存活语义和 Node 临时目录保护。另据委托方实机补证，设计明确普通空目录恢复边界。

## Round 4

- reviewer target 为 /root/design，5e8df1ae9
- review_mode 为 delta，mode_reason 为 R3-C1 闭环及 M1 同一故障新增普通空目录恢复条件
- started_at 2026-12-23T17:26:46+09:00
- completed_at 2026-12-23T17:26:59+09:00，duration 13s

### Verdict

Approved，0 CRITICAL / 0 WARNING。判定仅限设计。

### Coverage 与历史问题闭环

retained_from: Round 3。五端处置、M2、M3、契约与实机验收安排不变。首轮已关闭项未受影响。

- R3-C1 closed。作者采纳，635261527 补充 Windows 句柄拒删、Unix 持续刷新 mtime，覆盖 Node 的 10 秒过期机制。GC 见锁跳过整轮，排除 update-worker.ts:369–372 两类无 SHA 的临时目录，逐 SHA 清理前也竞争同一把锁，避免扫描后与发布并发。M1 并发测试应按这些边界核实。
- 5e8df1ae9 的 incident 补充为委托方在 409d87fdd 上观察的 Win10 故障，未独立运行。普通空目录无清单，原认领规则会拒绝恢复。设计末段限定已校验包对应的 64 位 SHA 直属普通目录，在锁内确认空后移出保留，沿用新 stage 校验及不推进失败指针约束。非空陌生目录和 junction 未纳入例外。该分支复用既有里程碑，无需新增契约。委托方仍需复验同一空目录条件下的 Solo 启动及版本就绪。

### Issues 与 Recommendations

无新增问题或建议。

## Round 5

- reviewer target 为 /root/design，9b0add656
- review_mode 为 delta，mode_reason 为 M1 异常终止后遗留锁的恢复条件与 GC 退让范围变化
- started_at 2026-12-23T17:31:05+09:00
- completed_at 2026-12-23T17:31:18+09:00，duration 13s

### Verdict

Approved，0 CRITICAL / 0 WARNING。仅批准设计。

### Coverage 与历史问题闭环

retained_from: Round 4。原有有效发布、空目录恢复、停机、安装与旅程安排不变，R3-C1 活锁保护仍适用。

apps/node/src/update-worker.ts:360–364 对版本锁未覆盖 stale 参数。核对本机 proper-lockfile/lib/lockfile.js:47–95、208，按 mtime 严格早于当前时间减 10000 毫秒判过期，非递归移除后重新争锁。设计末段把该例外限定于版本根直属合法 SHA 的普通空锁目录，链接、非空、未过期均不回收，重新取得锁才可发布。GC 遇活动租约退让，遗留锁及同 SHA 版本交由发布方处理，不再阻塞无关清理。与原 M1 并发和隔离测试边界一致。异常退出复现来自代码审查交接，本轮未重跑进程实验。

### Issues 与 Recommendations

无新增问题或建议。

## Round 6

- reviewer target 为 /root/design，2c8581cfe
- review_mode 为 delta，mode_reason 为代码审查复现同名锁替换，只复核 M1 接手锁对象的边界
- started_at 2026-12-23T17:33:36+09:00
- completed_at 2026-12-23T17:33:59+09:00，duration 23s

### Verdict

Issues Found，0 CRITICAL / 1 WARNING。

### Coverage 与历史问题闭环

retained_from: Round 5。其余场景及过期阈值未变。R5 对齐了 Node 的过期规则，未考虑检查后同名锁替换。Windows 新方案使用拒绝删除共享的句柄，在同一句柄上重新判定普通目录、过期及删除，能避免按旧观察删除新锁。实测交错来自代码审查交接，本轮未复跑。

### Issues

- R6-W1 · 锁接手补充的 macOS 分支。交换空目录虽保持名称存在，交换期间新持有者按路径看到的是另一份 mtime。本机 proper-lockfile/lib/mtime-precision.js:5–31 在取得锁时按路径探测 mtime，lib/lockfile.js:112–140 续约时按路径比较，发现不同会报 ECOMPROMISED，默认回调抛错。若同名新锁正在探测，交换期间读到替身时间，复原后下次续约仍会失败。请避免在 macOS 临时替换 Node 已取得的锁。按本次 Windows 范围可只在 Windows 接手过期锁，macOS 保持已有锁时返回忙，由原 Node 协议回收。

### Recommendations

无。

### Author Resolutions
R6-W1 accepted。取消交换方案，仅 Windows 按句柄接手。macOS 已有过期租约由原 Node 发布入口处理。

## Round 7

- reviewer target 为 /root/design，b4a86b8b8
- review_mode 为 closure，mode_reason 为仅核对 R6-W1 的平台边界修订
- started_at 2026-12-23T17:34:18+09:00
- completed_at 2026-12-23T17:34:27+09:00，duration 9s

### Verdict

Approved，0 CRITICAL / 0 WARNING。仅批准设计。

### 历史问题闭环

R6-W1 closed。作者采纳。与 2c8581cfe 对照，锁接手补充明确 macOS 遇已存在锁即失败，交由 Node 原机制处理，取消目录交换，避免干扰持有者按路径探测与续约。Windows 保留按同一拒绝删除共享的句柄复核年龄与关闭时删除，未扩大接手范围。其余证据沿用 Round 6。
