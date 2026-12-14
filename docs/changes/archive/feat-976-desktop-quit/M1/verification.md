# 退出实测记录

macOS arm64，开发二进制，Node 25.8.2（非发布包指定版本）。隔离目录、测试身份、独立端口和本机受控 HTTP 模型。单次样本用于定位问题，不能代表用户机器分位数。未在 Windows 11 复现原现场。

| 路径 | 观察 | 边界 |
|---|---|---|
| Desktop headless → 真实 Gateway | 空闲 11.372s → 0.380s，刚就绪 11.488s → 0.348s | b1495be56 与首轮候选，沿用 node-lifecycle.mjs 夹具，通过认证 shutdown 计时，旧路径还重复停一次。启动的工具探测占住管道，旧 DSH 43ms 已退，agy 约 11.3s 才退 |
| CLI 锁目录占用 | 3.814s → 0.585s | 合成锁目录，不等同于 120s 活进程锁超时。另有启动未发布和持锁测试 |
| 两工作区并发 | 受管命令同毫秒启动，挂死的 CLI 第 8 秒强制回收，总计 8.043s | 真宿主与模拟 CLI，另一个独立目录未被调用 |
| macOS 窗口 | 关闭按钮后窗口消失，PID 存活，第二实例重新显示同一窗口，Cmd+Q 无确认退出 | 空闲按键注入至窗口列表不可见 118、127、118ms，忙时 395ms。宿主从进入处理至请求日志 3–16ms，不能代表按键到可见变化。100ms 未达 |
| 忙时原生退出 | 1.197s，模型流关闭，Gateway 和 DSH 均退出，独立 IM 存活 | bde3eb3a0。隔离 IM 发信，Global 实际执行 Inbox check/read，模型挂起后向该窗口发 Cmd+Q。CLI 重启同节点，首轮带原文、工具结果与未知操作先核实提示，未再次调用工具 |
| 强制回收 | 修前 5.377s 后 DSH 残留，修后 5.368s 两进程均退出 | 真 Gateway、DSH，向 DSH 发 SIGSTOP 后走专用 local-admin，属超时强制路径 |
| 登录轮换 | 延迟 7.5s，首轮候选 7.015s 丢令牌，最终基线 7.510s、候选 7.494s 均 200 且新令牌落盘 | 独立审查者注入 IM 响应，非真实账号 |

## 验证入口与限制

- 在 apps/desktop 运行 cargo build 和 cargo test --lib，集成后 68 通过、2 忽略。仓根 node apps/desktop/tests/quit.mjs apps/desktop/target/debug/crewden-desktop 可复现并行与卡死。
- pnpm --filter @nano/node... run build 后，pnpm exec vitest run apps/node/tests/desktop-exit.test.ts 覆盖未发布与锁竞争、独立工具组。相关生命周期四文件 23 项通过，运行时六文件 48 项通过（含真实 DSH 受控模型和长工具中断恢复）。修订后重跑退出两项通过。
- 现场原始证据保留在本机 /tmp/crew976 下的 b1、b3、b4、a1–a3、multi、native3、native4、ui3.mov、gui7、dsh6、test7、runtime/check 及 /tmp/crew976-review-auth-current.log。录屏只捕获隔离应用窗口，不能据此证明托盘入口。
- 托盘图标的 macOS 辅助功能位置落在屏幕外，未实点菜单。未操作系统关机重启，未完成 Windows 实机、原生客户端重新登录续办、真实外部模型或挂起 WebView 写入的端到端验证。关机通知最多等待 250ms，操作系统提前终止时不保证全部写入完成。

## CI 修订后复测

- 39018d452 重建 DSH 后，原生 Cmd+Q 忙时再测 1.162s，窗口消失 422ms，IM 存活、模型流中断、两进程消失、重启恢复。原始日志 /tmp/crew976/gui9。
- 同子会话审批、模型与工具恢复及三类出队来源共 6 项通过，见 /tmp/crew976/claims-green 与 /tmp/crew976-review-claims-closure.log。
- [Windows CI](https://github.com/Mrchen116/nano-multiagent/runs/151491771440) 在早期 b73f3bd17 的 PR 合成提交编译并执行原生任务回收测试，包含独立任务、陈旧 PID 与卡死 Job。未覆盖真实 Windows 桌面操作。

## macOS 原生补验（7f5badaf8，集成后 f3cc76b6f）

在同一台 Mac 以隔离账户和临时目录运行真实 Desktop 开发二进制、IM、Gateway 与 DSH。仅模型由本地 HTTP 脚本控制。计时器预先枚举窗口、构造键盘事件，从向目标 PID 发送 Cmd+Q 或选择菜单项起，轮询该 PID 的主窗口何时离开系统可见窗口列表。测得的是窗口消失时间，包含事件排队及合成，不能等同于首次反馈或物理按键延迟。

- 旧版托盘样本在选择后 1.2ms 进入回调，7.6ms 已报告原生不可见，系统窗口列表至 281.8ms 才消失。明确退出禁用 AppKit 窗口动画，关窗路径不变。测试副本只增加打开菜单触发器和时间戳，Tauri show_menu 展开应用的真实菜单，AXPress 选「打开主窗口」重现同一窗口，再选「退出 Crewden」。最终样本从选择到回调 39ms、到隐藏 42ms、到窗口列表消失 56ms，宿主 1.23s 退出。图标位于屏幕外，未覆盖物理右击。试验中另一次 AXPress 到回调耗时 348ms，不能承诺系统事件投递时限。
- 未插桩 Cmd+Q 空闲三次 69、77、56ms。忙时七次 70、71、62、80、224、130、80ms（四舍五入），5/7 达到 100ms。宿主退出 1.03–1.34s。怀疑存在事件调度影响，两个慢样本未插桩，无法精确归因。窗口可见延迟不能全部视为测量误差。
- 关窗后窗口列表为空，仍由原 Gateway 接收新消息，模型调用真实 Inbox check/read。忙时明确退出后模型断流、Gateway 和 DSH 消失，独立 IM 正常。再次启动相同 Desktop，宿主以原登录状态自动启动新 Gateway/DSH，续办读取旧工具结果，通过 send_message 向隔离会话发出单条回复。两次从客户端打开原会话，界面和 IM 记录均确认原文和一条续办回复。最新一次为 620d2f5fb 上重编的 IM，窗口 80ms，宿主 1.06s。
- 保留失败样本。journey4–6 恢复后固定采样时未找到可见窗口，截图断言失败。journey8 二十秒内未观测到续办，后续试验允许等待 45s。原因未确认，后续成功不代表重复重开稳定。无 Windows 用户机或独立可关机环境，不执行宿主机关机。
- 本机原始资料在 /tmp/crew976 下。journey1–3 对照托盘，empty10 和 journey4–10 对照无插桩应用，time.swift、runtime/deliver.py 为测试驱动，runtime/tmp899of86d/detail.png 为最终窗口，tests10 为 68 通过 2 忽略。相关实例已退出，未操作生产。旧版测试与 CI 记录保留作对照。
