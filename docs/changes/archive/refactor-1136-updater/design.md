# refactor-1136 桌面更新职责分离 — 技术方案

对齐 motivation.md

## Changelog

## 现状分析
### 涉及范围
apps/desktop/src/updater.rs 同时持有 DesktopUpdaterController、检查代次、下载与应用流程及内联测试。
### 既有约束
保持 updater 外部路径与可见性，生产文件各不超过 800 行。只同步直接绑定路径的 native HTTP 清单和契约测试，保持操作与校验强度。
### 可复用能力
沿用 installer_download 的续传、等待写入结束和错误分类，local_node 的校验、发布锁及 launch_platform_installer。共享 HostSharedState。
### 相关历史
perf-1049 已调整更新 I/O，保留阻塞操作调度位置与等待顺序。

## 架构总览
从单文件改为 updater 根持有状态、快照、切服和检查决策。子模块按操作边界拆分，测试由 tests.rs 加载，激活回滚与检查轮询按场景进入子模块，保留函数名与断言。
- release 校验可信配置、清单和目标协议。download 管理 HTTP 重定向和制品下载，staging 解包与原子发布，gc 独立计算保留集合。
- activation 管理 UI 启动、晋升备份和回滚。apply 统一分派及取消，solo 负责暂停、排空与切换，online 负责令牌、节点请求与轮询，installer 负责打开安装器及失败恢复。

## 关键决策
父模块只显式导出已公开入口，内部协作限于 updater，保留测试对私有实现的访问。按平台选择清单与既有系统入口，避免复制业务流程。保持函数体与锁顺序，避免移动职责同时改变时序。

## 接口与数据流
check_for_updates 取得 origin 和 generation，调用清单判定和暂存，沿用完成时的代次检查。apply_desktop_update_internal 依据原目标和模式分派，共用原运行记录与取消信号，轮询沿用原退避。启动按原指针和备份处理成功或回滚，清理沿用版本锁、直接子路径限制与保留集。无新增存储。

## Spec
no spec delta。docs/specs/im/desktop-client.md 的受管更新场景、HTTP 契约、安装与重启保证不变。

## Review Runbook
单组独立 change-code-review 对照基线函数、可见性、两个平台分支、任务保护和所有失败路径，复核 M1 记录的 cargo test 原始输出及路径绑定契约。使用本机 Rust 和现有测试临时目录，无常驻服务。纯内部移动，未引入交付载体、跨进程旅程或交互变化，无需录屏。

## Milestones
| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 拆分更新流程 | 无 | 串行 | updater.rs、updater/、直接引用路径的清单及测试 | [reviewer] 逐项核对 motivation 四场景行为不变。[worker] 原断言及桌面测试、契约扫描、函数对照与行数检查，保留签名摘要、路径、取消、超时、重试、任务保护、GC 与回滚证据。 |

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
|---|---|---|---|
| Web | platform-exempt | 未改浏览器界面与协议消费 | 契约扫描 |
| Desktop (macOS) | native-sync | 共用桌面更新器，沿用 mac_update | M1 桌面测试与签名拒绝路径 |
| Desktop (Windows) | native-sync | 共用桌面更新器，沿用 local_node 安装入口 | M1 平台判定、路径断言与适用原生 CI |
| iOS | platform-exempt | 不调用桌面更新器，无共享事件改变 | 契约扫描 |
| Node (macOS / Windows / Linux) | platform-exempt | CLI、节点运行时与请求格式不变 | 原生 HTTP 定位与隔离 IM 请求 |
