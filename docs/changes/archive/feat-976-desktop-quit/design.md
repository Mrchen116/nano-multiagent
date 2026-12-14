# feat-976 桌面退出

## Changelog

## 现状分析
desktop-client 约定关窗常驻。tray.rs 只给历史和认证十秒，local_im.rs 之后持全部锁，local_node.rs 串行调用，lifecycle.ts 写锁可等 120 秒，Windows host 另有等待。lib.rs 拦截未显式退出。

## 架构总览
单次进入退出态，立即隐藏并让事件循环继续。独立线程看守单调十秒期限，不卡在 runtime 销毁。系统终止不弹窗、不请求重复退出，尽早触发清理。保留关窗和重开语义。

## 接口与数据流
- 关闭 supervise 入口，通知 Solo 取消。每次宿主运行有独立取消文件路径，通过 CREWDEN_DESKTOP_EXIT_FILE 传给 local-admin，退出创建，旧调用在锁等待、实际启动前和就绪等待中检查。阻止迟到启动，已经 spawn 的进程按已发布身份再收尾。限制宿主直接持有的 CLI 子进程存活期。
- 历史 flush、认证轮换、各目录 stop 并行。退出专用 stop 保留 user_stopped，环境 CREWDEN_DESKTOP_EXIT_DEADLINE_MS 为 Unix 毫秒绝对期限（启动后第七秒），跳过 Desktop 锁，CLI 短等锁，竞争时只按已验证的受管配置、owner、PID 和创建时间停止，拒绝不明身份，不偷锁、不清新状态。正常 TERM 或 Windows supervisor 控制，约五秒后复核再强制回收，复用已有进程树管理。普通 CLI 不变。
- Gateway 先关入口，取消执行，保留已有持久化与中断恢复语义，不能重放外部动作。历史最迟第七秒结束，已接受的 token 轮换可用至第 8.75 秒（覆盖八秒请求与落盘），再关受管 Solo 子进程（EOF、限时 kill）和映射，记录分段耗时及失败。超时可能缺最后未落盘数据。

## 五端对齐矩阵
| 平台 | 处置方式 | 理由与验证投影 |
|---|---|---|
| Web | platform-exempt | 无浏览器协议变化 |
| Desktop (macOS) | native-sync | 原生退出与关窗验证 |
| Desktop (Windows) | native-sync | 托盘与 supervisor 停止，标明实机缺口 |
| iOS | platform-exempt | 不管理电脑进程 |
| Node (macOS / Windows / Linux) | shared | 受管退出与普通命令隔离测试 |

## 本次审查安排
| 编组 | 能力 | 阶段 | 问题与证据 |
|---|---|---|---|
| 退出 | change-code-review、product-journey-review | M1 | 实际客户端及节点进程、日志和测试核对时限、归属、恢复与契约 |

## 契约层增量 (delta-spec)
见 delta-spec.md。无新增界面或迁移。回退同版宿主与节点。

## Runbook for Reviewer
独立临时 HOME、CREWDEN_DESKTOP_HOME、NANO_INSTALL_ROOT、NANO_TEST_AUTOSTART_DIR，cargo build --manifest-path apps/desktop/Cargo.toml 后启动 target/debug/crewden-desktop，检查托盘、关窗、Cmd+Q、退出前后 PID 与日志。隔离节点以 local-admin 启停，注入长任务并重启检查中断与用户继续。原始证据见 /tmp/crew976。禁止操作生产。
## Milestones
| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 有界退出 | 无 | A | Desktop、Node、运行时及测试 | [reviewer] 关窗常驻，退出有界且可恢复，其他服务存活 [worker] 对照耗时、锁与取消回归 |

## 交接与验证细节
- detached spawn 后 CLI 保留直接子进程句柄至发布，取消时未发布由创建者回收。Windows 通过 supervisor 的受管任务及 Job 回收，启动侧与退出侧交叉检查，已发布则按身份复核停止。验收延迟发布并在退出后再采 PID，确认无迟到上线。
- 退出使用运行时进程关闭路径，禁止模拟用户 stop。沿用 gateway/global-agent.md 主及各级子会话在进程恢复后自动继续场景。interrupted 可续会话按原权限先核实未知结果，已完成动作不重放，不可续时保留历史供用户继续。显式停止、完成、失败均不重开。重启对照工具执行次数，不改模型可见通知。
- 按 journey-recording.md 同隔离现场短录屏对照关窗、重开和退出可见响应，日志另计总时长。
