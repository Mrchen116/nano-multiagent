# bugfix-1143 自动检查打断桌面安装

## Relations

关联 #929 的 Windows 安装路径测试，遵循 docs/specs/im/desktop-client.md 的安装核验与重试契约。

## 现象与复现

Windows 作业 158753481681、158819349931 在 install-location.ps1:101 失败。已有探针在 a9c3dffe0 与 34c4eca13 上复现。安装包已就绪，用户点击安装，在后台校验期间对同一服务自动检查同一目标，打开报 Update target changed。

## 根因

open_installer_with 取得 task_lock，释放状态表锁后执行阻塞校验。检查入口仍能在状态表中将 installer_ready 改成 checking，导致启动前复核失败。通用启动分支还需与 macOS 自动替换一样拒绝已退出的宿主。

## 本次审查安排

M1-fix 由独立 change-code-review 对照受控并发红绿测试、现有真实本地 HTTP 入口和更新器回归检查互斥范围、启动复核、失败重试、换服退出与手动覆盖挂起检查。无界面变化，竞态由内部同步点观察，不录屏。不涉及发布、迁移或新契约。
