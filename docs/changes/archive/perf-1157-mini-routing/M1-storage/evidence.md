# M1 验证

1609aedf1 建立独立账户、卷检查、构建入口和断租保护。3d82a0d00 增加父进程死亡回收和外盘不可用时的独立模拟器清理。

- test_mini_worker_storage 在临时目录模拟卷身份、只读、容量、缺盘和工具链失败。Darwin sandbox-exec 实跑允许的子目录及拒绝的控制文件，plist 与 Bash 校验通过。本机 Xcode 26.4.1、macOS SDK 26.4 可选。
- test_mini_lease_integration 启动两个独立进程组，验证生产异常退出与过期租约失败。另用独立本地续租进程冻结并保留原请求，约 14.7 秒后 sleep 收到 SIGTERM，输出 fail 且进程组消失。SIGKILL 父进程与模拟器替身覆盖崩溃、掉盘及重试设备回收。
- 未对生产盘写入。工具替身不证明 Mini 的实际 Xcode、Rust 构建性能，正式安装、原生重复负载和生产观察按部署提示另验。
