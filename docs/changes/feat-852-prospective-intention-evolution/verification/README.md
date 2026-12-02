# feat-852 真实环境验证素材

本目录是前瞻意图引擎（PR 本体）与 feat-852 三项增量特性（意图修订 / occurrence 去重 / 安静时段仲裁 + 忙时退避）在隔离 E2E 服务栈上的真实验证证据。完整步骤、期望与实际见 [verification-report.md](verification-report.md)。

验证环境：仓库脚本 `./scripts/e2e-up.sh` 拉起的隔离栈（IM / Gateway / Node / DSH 均为仓库真实构建），意图经真实 IM API 进入、外部事件经真实 webhook 钩子进入，状态以引擎自身 `intentions.sqlite3` 账本与审计日志核对。**模拟边界**：本机无真实模型入口，"模型如何决策"一步由 scripted-LLM stub 按确定性脚本执行；引擎、审批、投递、持久化行为全部为真实代码。

> 保存位置说明：按 [evidence 保存约束](../../../development/evidence.md)，截图与录屏默认保存在仓外、unit 内只留文字结论与定位；本目录的媒体文件是应作者明确要求随 PR 一并提交的例外，便于 reviewer 直接查看，评审时可另行裁决是否保留。

## 截图

| 文件 | 对应验证步骤 |
|---|---|
| `screenshots/01-create-intention.png` | 主人在 DM 中立意图，意图落盘为 pending（PR 本体验证步骤 1） |
| `screenshots/02-intention-surfaced.png` | 意图浮现全链路：created → updated → ready（事件触发）→ issued（唤醒被运行时接受）→ retired。见下方诚实边界 ① |
| `screenshots/03-update-effective.png` | feat-852 M1 意图修订：主人修订意图后新条件生效、旧条件不再触发 |
| `screenshots/04-occurrence-dedup.png` | feat-852 M2 occurrence 去重：同一事件重复投递只浮现一次 |
| `screenshots/05-quiet-hours-deferred.png` | feat-852 M3 安静时段仲裁：ready 意图在安静时段内不浮现，时段结束后浮现 |

## 视频

| 文件 | 内容 |
|---|---|
| `video/feat852-demo.mp4` | 约 50 秒演示：前段滚动回看四个里程碑画面，后段实时新建告警意图并投递匹配事件、在录制期内浮现并 retired。见下方诚实边界 ② |

## 诚实边界（务必先读）

1. **02 号截图是账本可视化页，不是 DM 渲染画面。** 本构建中唤醒轮次的完成文本只存在于 agent 工作轨迹、不渲染为 DM 消息，因此浮现链以引擎账本（`intentions.sqlite3`）的可视化为据，未冒充聊天界面截图。
2. **视频是静帧组装，不是连续录屏。** CDP screencast 在 Xvfb 下被合成器节流（43 秒仅 8 帧），改用每 1.5 秒一张截图（32 张 / 48.9 秒）按真实时长用 ffmpeg 组装；其中后段的新建意图浮现是在录制期内实时发生的。修订 / 去重 / 安静时段三段的动态过程以 phase 日志与账本时间线为据（见验证报告的证据对应表）。
