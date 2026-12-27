# bugfix-1125 Windows 安装与更新恢复审查

## 范围与版本
- validated_at: 4511d7d71
- effective_through: c58e48183
- executed_base / effective_base 为 ed1212871，初次 validated_at 为 293af7855，复核版本为 c0aa4d138。
- 从 3823f183c 同步到 ed1212871 的上游变化只涉及 DSH 目录配置、测试和归档，与宿主更新文件、停止握手及安装流程无交集。
- 委托范围到草稿 PR 和适用 CI，实机录屏、Win10 隔离根复验和合入由委托方另行安排。

## 作者验证
使用 macOS 隔离根、临时包、真实文件锁及本地 HTTP 测试。原实现遇未知同名目录误报成功，状态延迟后没有发出请求。首轮实现跨进程清理误删 Node 临时目录，四个安装进度界面测试均失败。
- apps/desktop 下 cargo test --locked --lib，独立工作树首次缺少 DSH 测试依赖，复用已有包后复跑，最终 161 通过、2 项按仓库配置忽略。seed 11 项含空目录、错误目录、归属匹配、清理互斥以及 Node proper-lockfile 占锁；停机覆盖状态晚到 350ms、旧令牌遭拒与成功后仅等待解锁；更新器覆盖延迟子进程退出 4 和重试。
- src/IM/frontend 下 Vitest 运行 desktop-update-entry-points 和 desktop-update-capsule，补齐依赖后 18 通过。覆盖设置、菜单、宽窄入口，不作为实机体验验收。
- 补齐独立树的终端类型依赖后，前端 tsc -p tsconfig.app.json 通过。额外验证 Node 进程退出遗留锁、过期后其他版本清理、原 SHA 恢复。macOS 由 Node 释放过期锁，Windows 拒删句柄的实际运行留给原生 CI。

## 审查结果
| 问题 | 能力与执行者 | 判断 | 依据及限制 |
|---|---|---|---|
| 版本发布与指针 | change-code-review 独立 review，完整及增量 | pass | c0aa4d138 串行准备与收尾，空槽、受管残缺和跨进程锁；4511d7d71 按句柄复核 Windows 过期锁 |
| 延迟停止 | 独立 review 复跑宿主旅程 | pass | 293af7855 真实锁和 HTTP 替身，重读令牌并等锁释放 |
| Setup 防重与退出 | 独立 review 复跑宿主旅程与渲染 | pass | 延迟子进程和现有重试路径，四入口渲染 18 项通过 |
| 产品保证 | 独立 review 契约校对 | no spec delta | 沿用 desktop-client.md 平滑覆盖、失败重试和保留数据要求 |

## Findings 与关闭
- R1 初审要求修正。Node 与 Desktop 未共享发布锁、安装收尾锁外重读、安装中误用热切换说明均在 c0aa4d138 修复并由独立审查者关闭。
- R2 复现 Node 非正常退出遗留锁阻止同 SHA 修复和其他清理。a5fb83eca 补回归与过期处理，顺序恢复通过。R3 复现按路径删除可能误删新锁，4511d7d71 改按句柄处理，独立复核 Approved。
- 设计复核及处理见 design-review.md。未修改 CI、DSH、测试预算或既有断言。

## 流程收口
- 整体结论：Approved
- 开放问题：无
- validated_at 为 4511d7d71，effective_base 为 48df81c24，effective_through 为 c58e48183。同步新增的聊天历史重试仅改变历史读取与恢复，不动更新入口、安装与停机，保留原判定。后续只归档。
- 独立实机旅程与录屏按委托方指定另行在合入前进行，当前没有 Windows 安装验收结论。临时运行数据已清理，保留 PR 工作树至合入。

## 原生构建补验
PR #917 首轮 Windows 编译在 updater.rs 的安装闭包触发 E0277/E0308。a477d4495 显式声明返回 Result<(), String>，独立 review 定向复核 Approved。此处仅补足条件编译后的类型信息，不更改校验、互斥、退出监测或失败通知，保留以上行为判定，Windows 构建及运行按新提交重验。
