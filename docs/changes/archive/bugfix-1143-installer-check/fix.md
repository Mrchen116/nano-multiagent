# bugfix-1143 自动检查打断桌面安装

## Relations

关联 #929 的 Windows 安装路径测试，遵循 docs/specs/im/desktop-client.md 的安装核验与重试契约。

## 现象与复现

Windows 作业 158753481681、158819576124 在 install-location.ps1:101 失败。已有探针在 a9c3dffe0 与 34c4eca13 上复现。安装包已就绪，用户点击安装，在后台校验期间对同一服务自动检查同一目标，打开报 Update target changed。

## 根因

open_installer_with 取得 task_lock，释放状态表锁后执行阻塞校验。检查入口仍能在状态表中将 installer_ready 改成 checking，导致启动前复核失败。通用启动分支还需与 macOS 自动替换一样拒绝已退出的宿主。

## 本次审查安排

M1-fix 由独立 change-code-review 对照受控并发红绿测试、现有真实本地 HTTP 入口和更新器回归检查互斥范围、启动复核、失败重试、换服退出与手动覆盖挂起检查。无界面变化，竞态由内部同步点观察，不录屏。不涉及发布、迁移或新契约。

## 修复

在同一状态表锁内读取就绪目标并按服务登记 task_lock 守卫的弱引用。检查在进入 checking 前观察守卫，安装期间直接返回当前快照。调用方与阻塞线程持有守卫直到失败发布或启动完成，Windows 子进程沿用原等待路径。弱引用不延长锁寿命。保留安装前文件、服务、上下文代次、阶段与清单复核。两条启动路径均检查退出起点与宿主关闭信号。

## 验证

- 在 executes_pure_chat_hot_switch_foreign_owner_isolation_installer_download_and_startup_rollback 中通过通道暂停校验线程，同源检查执行一次 poll 后恢复真实文件校验。2b6935980 加测试失败于 Update target changed，39c73a51b 通过。保留 HTTP、安装失败、文件丢失与重试断言，新增换服往返及退出拒绝。
- macOS 本地隔离 Cargo 运行 updater::，16 通过、1 需构建 IM。首次桌面测试缺 proper-lockfile 和 DSH 导致两项失败。按锁文件安装依赖并构建同版 IM 与 Node 后补跑，含原先忽略的配套服务测试。系统安装由测试开关抑制。未对真实设备执行安装或发布。
