# 其余边界的验证记录

- Desktop HTTP 的 Rust 路由和 WebView 调用使用生成的操作名。独立扫描将 Rust router 与产品声明双向比较。macOS 用 Rust 真实客户端与 IM 运行了程序会话。执行细节见 `apps/desktop/tests/im_auth.rs`。
- 本机管理的 8 个 CLI 子命令及 5 个 IPC 方法使用共享的实参/回包约束。已通过 macOS Unix socket 和真实 Node 子进程验证检查状态、资源访问、运行中止与错误返回。实际消费或处理缺项、额外子命令会产生具名错误。Windows 命名管道已配置为 CI 运行，仍需 Windows runner 的结果。
- Rust 返回的 WebView HTML 由生产 Web 读取器验证，覆盖注入 key 与数据。窗口、事件、脚本和外部适配器在各自完成双端验收后记录。
