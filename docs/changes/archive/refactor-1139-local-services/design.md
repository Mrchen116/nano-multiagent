# refactor-1139 本机服务职责拆分

对齐 motivation.md

## Changelog

## 现状分析

- 涉及范围为 apps/desktop/src 下 local_node 和 local_im。后者通过前者解析运行包和执行本机管理命令。
- 既有约束包括原有 pub 与 pub(crate) 接口及平台 cfg，updater 和 notifications 保持原样。每个入口和新生产文件不超过 800 行。
- 复用 DesktopPaths、原有锁守卫、HostSharedState、desktop_http、平台命令和进程测试夹具。
- 历史提交 4511d7d71 修复 Windows 目录身份检查，a5fb83eca 涉及过期租约恢复，均保留其锁作用域与顺序。

## 架构总览

两个大文件改为两个私有模块树。入口显式导出原调用方所需名称，内部协作限 pub(super) 或更窄。按操作归属移动完整函数与测试，跨平台共用原业务编排，系统差异留在原 cfg 边界。

## 关键决策

以 Rust 模块限定依赖，避免增加抽象层。测试仍从入口下访问对应实现，保留平台条件和断言。共享测试二进制串行验证两片，分别可回退。

## 接口与数据流

- Node 管理命令与停止流程使用运行包解析。种子安装协调空间预检、归档校验解包、加锁发布及就绪指针恢复。缓存指纹、外部打开与安装器启动分别独立。保留错误分类、目录安全检查和失败回退。
- IM 入口编排启动、停止、接管。进程身份与有界终止支撑旧实例回收，启动阶段独立处理端口和健康等待，保留取消、退出与日志处理。会话引导与节点就绪等待沿用原超时和鉴权。网络协调使用 LAN 发现及 Tailscale 探测，访问策略按原路径同步。配置读写继续保护私有文件。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 桌面内部重构 | 所有场景的行为、平台条件、接口和断言是否等价 | change-code-review 实施后 | 对照 a9c3dffe0 函数体、调用点及测试，复核专属临时目录的 Cargo 输出和子进程测试 |

关键旅程录屏不适用。仅移动内部实现，无新增或变更用户旅程、界面、进程协议或交付载体。

## 契约层增量 (delta-spec)

docs/specs/im/desktop-client.md 与 auth-tenancy.md 均 no spec delta。离线、代理、权限、启动与停止结果不变。

## 风险与回退

关注跨模块可见性与 Windows 条件编译，核对平台分支并由原生 CI 补验。失败时回退对应提交。

## 一次性部署迁移

无。

## Runbook for Reviewer

无常驻服务。使用已安装 Rust 和 Node，复核 /private/tmp/nano-local-*.log 与受审提交。执行 cargo test --locked --manifest-path apps/desktop/Cargo.toml --lib，复用同一专属 target。检查原有临时目录及子进程测试结果，无需生产数据。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-node | 本机节点 | 无 | 串行一 | local_node 树与直接路径测试 | [reviewer] 离线、恢复和系统打开行为不变 [worker] 运行 local_node 测试，核对发布锁、空间、缓存、路径、安装器和原接口 |
| M2-im | 单机服务 | 无 | 串行二 | local_im 树与直接路径测试 | [reviewer] 登录、访问、接管及退出结果不变 [worker] 运行 local_im 及集成后的库测试，核对身份、健康时限、代理、鉴权、平台分支和两树行数 |

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | platform-exempt | 未改页面或浏览器接口，核对改动范围。 |
| Desktop (macOS) | native-sync | 共享 Rust 流程，运行桌面测试和 Unix 子进程夹具。 |
| Desktop (Windows) | native-sync | 同一 Rust 流程，核对目录租约、进程身份和安装调用的条件编译，Windows 原生测试由 CI 执行。 |
| iOS | platform-exempt | 未改 Swift、鉴权协议或共享数据契约，核对改动范围。 |
| Node (macOS / Windows / Linux) | platform-exempt | 未改 Node 实现或命令参数，核验原有发布锁互操作。 |
