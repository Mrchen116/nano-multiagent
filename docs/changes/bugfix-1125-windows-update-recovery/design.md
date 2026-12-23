# bugfix-1125 Windows 更新失败恢复
## 现状与关键决策
沿用 desktop-client.md 平滑覆盖、更新失败重试与数据保留保证，no spec delta。复用既有状态和错误，不改 UI、协议、DSH、mac 安装语义，无迁移。
## 接口与数据流
1. seed 与 OTA 共用版本发布。限定 versions 下 SHA 单段，拒绝 versions、目标和归属文件重解析点。已有完整版本复用，残缺仅凭普通目录内匹配 SHA 的发布清单认领，未知拒绝。先校验新 stage 的清单、Node 与 UI，发布锁内复查，将残缺整体改名到唯一隔离位置保留，绝不递归删除旧目标。layout 的 workspace 链接指向最终路径，故 OTA 原 verify 在移动后执行，失败留下可恢复目录，不推进指针。启动 reconcile 同样检查就绪。保留受管 runtime 链接。
2. --stop 先尝试持锁清理，否则读取当前状态和令牌转发，HTTP 成功才停止重发，超时限于剩余预算，仍须等锁。
3. Windows 校验后交回 Child，后台独立线程 wait 持有 updater 互斥权，运行中沿用 switching，失败按原目标写 failed/installer_launch_failed 并通知。宿主退出不 join，不阻碍 Setup 自行重启。仅覆盖旧宿主存活期，不新增持久状态。
## 风险与回退
保留隔离副本占磁盘，改名受阻明确失败。回退代码无需数据转换。
## Milestones
|ID|依赖/并行组|apps/desktop/src 范围|[reviewer]|[worker]|
|---|---|---|---|---|
|M1-version|无 A|local_node.rs updater.rs|残缺可恢复，陌生目录与旧数据安全|临时包验证发布、失败指针、并发与链接|
|M2-stop|无 B|lib.rs|晚到仍平滑停止|真实锁与延迟 HTTP 替身|
|M3-setup|M1 C|local_node.rs updater.rs|无重复且失败可重试|生产打开入口与延迟退出替身、校验失败|
## Runbook for Reviewer
独立代码及旅程审查核对 cargo test --lib 隔离测试与调用链。Windows CI 验原生分支，原生安装联验由委托方负责，禁止操作实际安装。无界面设计变化。

## 审查补充
- 发布与 GC 共用 desktop_home 下独立文件锁，忙时跳过 GC 或明确返回发布忙。进入 seed/OTA 准备与 GC 前先拒绝重解析的 versions，隔离位置为 desktop_home 下随机命名的直接子目录，避开 GC。回归跨一次清理检查隔离内容、有效版本与外部哨兵。
- 按委托分两阶段验收。本 PR 独立审查覆盖宿主生产入口、隔离文件、锁、HTTP 与真实子进程替身。Windows 实机产品验收由委托方统一安排，在合入前由独立 product-journey-review 复核对应 SHA 的隔离 Desktop 和 Setup 原始记录，覆盖后启动及数据保留，旧宿主仍在时录制点击、进行中防重、失败提示及重试短片；原始日志、录屏路径与版本随联验交接，不入库。缺实机证据保持实机待验，不以 CI 或替身代替。禁止本线程操作真实安装。
