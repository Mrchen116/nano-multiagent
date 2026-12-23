# 桌面更新器设计审查

## Round 1

- reviewer /root/design（独立 change-design-reviewer）
- target 6475620b3776e58f794748202130c51330062e9b，现状 a9c3dffe0
- review_mode full
- mode_reason 首轮，覆盖 motivation、design 与 M1 全部范围
- started_at 2026-12-24T01:12:33+09:00
- completed_at 2026-12-24T01:13:06+09:00
- duration 33s

### Verdict

Approved，0 CRITICAL / 0 WARNING

### Coverage 与证据

以下 Rust 路径均相对 apps/desktop/src，行号取自现状。

- 组装和状态。host_server.rs:470、481、515 创建唯一控制器、启动晋升和守护任务。host_server/host_control.rs:210–291 与 tray.rs:876–902 同用 updater 入口。根保留状态、快照、检查与切服，子模块沿用 HostSharedState 和既有可见性，免去复制运行记录与同步两套状态的成本。单个串行 M1 避免同时编辑同一入口。
- 检查与暂存。updater.rs:268–490 的平台协议和可信清单适合独立判定，1864–2184 留在检查侧核对代次与写回。下载复用 installer_download.rs:86、270 的写入等待与续传，暂存沿用 updater.rs:816–1049 的布局验证与发布。M1 的函数对照、原跨平台清单测试及手动检查替代挂起请求测试覆盖该边界。
- 任务与取消。updater.rs:2303–2563、2571–3140 分别有 Solo 切换与排空、共同分派和线上节点操作。保持原锁、取消通道、轮询和超时，避免两平台重复分派。scripts/contract-inventory/transport-owners.ts:37 与 apps/im-server/tests/contract-inventory-native.test.ts:15–47 绑定旧文件，迁移到真实调用处仍须检查 NODE_UPDATE 操作与行标记。
- 安装中断。updater.rs:3147–3241 包含 mac_update 准备与手动恢复、local_node 启动入口及子进程失败写回。保留原目标、阶段及上下文检查与等待线程。M1 以既有失败重试断言和双平台分支对照验证，未修改安装包、签名机制或进程协议。
- 重新打开。lib.rs:537–549、783、810 和 local_im.rs:2469–2491 消费启动恢复及清理入口。activation 管备份与回滚，gc 保留 updater.rs:1050–1419 的直接子路径、锁和保留集合，复核原启动回滚与 GC 测试。无需修改并行维护的消费者。
- docs/specs/im/desktop-client.md 受管更新场景继续适用。无外部契约、数据、模型信息、用户操作、跨组件旅程或发行载体变化，无 delta、迁移、原型、专项旅程与录屏需求。M1 的原断言、桌面测试、契约扫描、函数及每个生产文件 800 行上限核对可判断内部重组是否保真。此轮仅审查设计，不作实机升级或测试通过声明。

### 历史问题闭环、Issues 与 Recommendations

首轮无历史问题，无新增问题和建议。

### Author Resolutions

核对职责、调用与验证范围，无待处理问题。

### Retained

归档自检补齐 design.md 的五端对齐矩阵，将已有范围和 M1 的验证方式按平台列示。未改变职责、协议、实现或退出标准，保留 Round 1。
