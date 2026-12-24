# perf-1157：Mac CI 分流与双并发

## Changelog

## 现状分析
基线 3b1dc2538。scripts/mini_ios/controller.py 与 worker.py 通过单 request、单 out、单锁和 commit status 交接，既有 iOS 协议 v2，worker.sb 禁止 /Volumes，HOME 同时承载控制锁和构建。现有 03:17 北京时间 launchd 派发 develop 全量，默认分支 main。参考 perf-1016、perf-1089、bugfix-811。15 是默认 DSH 原生模块的真实兼容性基线，候选不覆盖两组 ignored。保留所有步骤及范围，普通 PR 的 15 契约频率调整见首文档。

## 架构总览与关键决策
保持 GitHub 为最终裁决者。先交付可回滚开关，部署证据前默认现状。只在现有 owner 同仓 develop PR、验证 actor/triggering actor、工作流 ID/path、单 PR、head、merge SHA、run/attempt 和活跃 job 后本地执行。变更可信 CI 代码或策略的 PR 自身不走新增本地路径。非 PR、其他作者、信任不足直接转云。保留 Windows 原矩阵检查，Linux、Docker、候选包与签名不迁。不开 VM。

## 接口与数据流
1. 存储与运行。保留内盘控制根、HOME、锁、模板和状态。外盘可选，由受信配置指定 NanoCI UUID，固定挂载点，启用所有权，按任务分目录。每次准备前、执行中监测卷身份、可写性与容量，挂载点下不自动建卷根。沙箱仅允许自己的工作与构建缓存目录，拒绝生产用户、控制目录、其他卷和生产端口。每槽独立低权限身份、HOME、进程组、锁、临时路径、可写缓存和 nonce。iOS 继续使用 -jobs 2、独立模拟器与 regular/journey。桌面使用独立账户，Cargo 编译/测试线程各上限 2，固定 Node 24.22.1、pnpm 11.7.0，记录 Rust stable、系统与 SDK。Archive 使用隔离的第三任务目录与身份，仅独占，严格沿用 26/Xcode 26.4.1 和 archive 脚本。工作失败与超时阻断，下载等已知设施中断单列。
2. 云端。普通 PR 桌面契约在策略开启后改 GitHub 26，按适用范围完整保留匹配 IM、Node、前端、条件 platform conformance、普通 cargo 和两组 ignored。可复用同一受测脚本，验证命令清单及条件。保留 15 风险路径和旧策略，原生、系统 API、IPC、WebView、原生依赖及锁、种子、打包、工作流与路由变更额外执行 15，未知风险按高风险。保留候选独立入口及全量语义。既有 develop dispatch 夜间显式跑 15 和 26，Windows nightly 不变。正式 Mac 发布锁定 commit，额外跑 15 契约，发布前成功才放行。监测用独立于 Mini 的 GitHub 定时巡检（需安装到默认分支），北京 04:00 检查触发，06:00 检查完成及两项成功，失败/缺失以失败运行告警。按 SHA、日期和事件去重；缺跑由维护者补派，零步骤仅补缺项。开启 B 要求最近一天有可信 15 全量绿证据，失败、过期或查不到自动回到逐 PR 15。保留已有 required checks，切换前核实名称与规则，不能靠 skipped 或派单成功冒充结果。
3. 协议。保留 iOS 兼容路径。新增桌面和归档按独立 job 及任务名区分，桌面携带是否需要平台检查，取受信远端 job 参数。共享调度器串行准入，以任务+run+attempt+merge 绑定 GitHub context、head 及可信 creator，worker 用单次随机 nonce 独立请求、停止、心跳及回执，无跨槽写权限。PR 更新撤回、补跑重新绑定。接单前无效或无接单转等价云端，接单后失联/未知结果/测试失败/超时阻断。资源中断须确认进程组撤出、无已知失败才允许同 SHA 转云一次。保留原检查结论与历史。分槽开关默认关闭，云端和 Mini 均需显式启用。
4. 双并发。单槽优先 iOS，第二槽只允许 iOS+桌面，Archive 不候补。每类最多一个等待，沿用 iOS 220 秒候补，桌面默认 60 秒，结合已运行时间与测得服务时长预测释放，仅当预计等待小于云端等待收益才扩到最多 220 秒，GitHub 端 busy 总窗口 240 秒，无法评估不长等。与固定窗口回放比较，不以接单数判定提速。单槽保留现有 idle 25%、内盘 >32 GiB、压力正常、两条健康探针及运行中 25 GiB、CPU <10% 持续 90 秒保护。外盘准入 >50、退出 ≤25 GiB。第二槽需受信实时生产预算，60 秒 CPU 平均空闲 ≥55%、内外盘 >40/100 GiB、无换出增长、非 CI 峰值加两任务峰值和至少 2 GiB 余量不超过物理内存，Gateway 在线、无维护、无持续积压、同负载延迟达标。每 5 秒监测；生产异常、失去关键监测或内存压力即全部撤出。双槽 CPU 空闲 <15% 持续 15 秒、换出增长、内外盘降至 32/50 GiB 或连续两个 60 秒窗口 P95 劣化 >10% 或积压增长先撤新增槽，未恢复则全退，冷却 10 分钟后单跑，反复触发锁单。生产指标由受信侧读取现有监控导出的带采集时间的预算快照，缺失/无效/过期严禁双开，禁止用常量健康代替。无生产指标来源时只交付禁用的双槽能力与离线验收，补齐接线前不启用。
5. 观察。按作业与平台统计云端首轮等待、未获机、关键路径、补跑、转云与生产保护原因。保留 7 天分母。26 排队消失则保留云端；若仍为瓶颈且实测同版本覆盖与生产安全达标才启用。归档另评估。

## 五端对齐矩阵
| 平台 | 处置方式 | 理由与验证投影 |
|---|---|---|
| Web | platform-exempt | 不改前端，保留前端 CI |
| Desktop (macOS) | platform-exempt | 仅 CI 调度，原生测试清单与 DMG 门禁对照 |
| Desktop (Windows) | platform-exempt | 独立 Windows 全部步骤与原条件核对 |
| iOS | platform-exempt | 不改客户端，核对 regular、journey、archive |
| Node (macOS / Windows / Linux) | platform-exempt | 无节点行为变更，保留平台检查 |

## 本次审查安排
| 编组 | 能力 | 阶段及问题 | 证据 |
|---|---|---|---|
| CI | change-design-reviewer / change-code-review | 设计与最终独立审查，授权、失败、平台、资源、回退、回放 | 下述 Runbook |
无客户端、模型或新发行载体变化，无关键用户旅程录屏。

## 契约层增量 (delta-spec)
无产品 spec delta。更新开发测试说明和 Mini 操作说明。

## 风险与回退
参见 [部署提示](deployment-prompt.md)。云端失败保留失败，禁用新增功能不绕开检查。

## Runbook for Reviewer
比对基线 job 命令与范围、发布依赖及真实 Actions 结果；用隔离进程、临时卷路径和记录的真实到达时间验证两槽准入/抢占、串单、迟到、取消、无响应和资源退出。验证真实 shell、plist、工作流表达式及契约，独立审查回放分母。云端 26 与 Mini 同 SHA、故障注入、生产高峰采样及七天效果是上线条件，禁止将隔离验证写成生产验收。

## Milestones
| ID | 依赖 | 并行组 | 范围 | 退出 |
|---|---|---|---|---|
| M1-storage | 无 | A | Worker、沙箱、构建 | [reviewer] 故障不污染内盘 [worker] 卷身份和独立执行验证 |
| M2-cloud | 无 | A | Actions、范围与每日巡检 | [reviewer] 15 与 26 覆盖 [worker] 原步骤对照和失败门禁 |
| M3-dispatch | 无 | A | controller、预算、候补 | [reviewer] 不串单且生产优先 [worker] 并发、失联、资源退出 |
| M4-evidence | M1～3 | B | 集成、回放与文档 | [reviewer] 说明实际边界 [worker] 回放、契约、回退验证 |

## 跨模块执行协议（R1 补充）
- 单一受信控制器。iOS 沿用原目录与 context。desktop、archive 各自使用 /Users/Shared/nano-{desktop,archive}-live；每个根中的 request.json 含 nonce、sha、journey（桌面复用该布尔值表示需 platform 检查，归档 false）。本轮升级后的三 Worker 均要求同根 lease-<nonce>（受信控制器独占写的 Unix 秒）。独立监护每 5 秒完成健康和适用预算检查后原子续租；线程异常、冻结、关键监测失败不续租。Worker 在启动前和运行中独立检查，超 15 秒或无效立即停止，独立看门狗在控制器冻结、请求仍在时也要于最后续租后 20 秒内发终止信号并清理，未确认中断返回 fail。恢复须通过旧进程组已清理、请求撤销和新鲜 ready，禁止控制器重启把在途任务当空闲。成套升级，先停接单排空，不混用旧 worker。演练冻结、陈旧租约和残留进程。
- 新 GitHub job 名为 Mini desktop #<PR> <mergeSHA> <true|false> 或 Mini archive #<PR> <mergeSHA> false。status context 为 Mini dispatch <run>/<attempt>/<mergeSHA>/<desktop|archive>。沿用 claimed/pass/fail/cloud:*，桌面 busy:<N> 明确绝对候补窗口（从 job started_at 起 60～220 秒）。控制器发出后不能延长，到期禁止领取，仍有效则立刻发 cloud:busy-timeout。GitHub 以同一时间基准独立截止，容纳在途回执与一次查询最多 20 秒，240 仅用于最长窗口加余量。临界期无可确认回执阻断，claimed 只等最终结果，严禁超时当作成功。覆盖默认与延长窗口、过期和已认领。回放报告本地等待和转云轮询开销。既有 iOS 协议保持。
