# bugfix-931 Windows 文件发布、目录移交与进程清理

## 原始报告

“以上是agent告诉我的现有问题，帮我全部核实修复”。报告涉及桌面拆包更新、Agent 删除和设备移交、批处理包装的模型探测、两项离线迁移、三个 Rust 文件替换点、事件插件的 Windows 主目录简写与凭据权限。

## 现象与根因

基线 d0b9a6eb8。prepareDesktopUpdate 在暂存运行时执行 layout 后移动整个目录；Windows 原生 seed_tests 已有子文件被锁时祖先目录改名返回拒绝访问的用例。运行时在移动前写 ready，版本在移动后验证并写 ready。两处冲突只识别 POSIX errno，且版本冲突后可能给未经目标元数据校验的目录写 ready。#569 的远端种子安装修复在 Rust 入口。

removeAgent 与 recover 的 workspace、home、epoch 分区移动没有暂态占用重试；持续占用需保留可恢复状态。模型探测的三条结束路径只终止直接子进程，而 #574 的 Windows cmd/bat 启动器有后代进程。角色记忆迁移在 os.replace 后以目录 fd 调用 fsync，Dreaming 迁移复用同一实现。插件路径当前只展开正斜杠。配置、历史和安装包文件替换需检查临时非共享删除句柄，而凭据需沿父目录 DACL 核实。

主 CI 已含 Windows/macOS desktop-contracts（Windows 2025 上运行 Rust lib 和 ignored 测试），另有 Windows candidate。需为本次 Node/Python 缺口补原生覆盖。保留既有不可变发布、工作区归属校验、移交恢复和数据持久化契约。

## 本次审查安排

独立 change-code-review 对照报告逐项核对实现与回归，用原生文件与进程用例检查持锁、恢复、数据保留和平台差异。本次后台文件/进程操作以可复现的状态断言验收。
