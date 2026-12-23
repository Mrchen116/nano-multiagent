# bugfix-1132 Dreaming 历史复核

## 范围与版本

- executed_base / effective_base 为 40a79bf56。
- validated_at: 62fa74dcb
- effective_through: 62fa74dcb
- 后续仅本单报告与归档移动。
- 独立审查 /root/review 覆盖 40a79bf56..02469616e，含 iOS 校验生成物。补审 02469616e..62fa74dcb。
- 整体结论 Approved

## 审查结果

| 问题 / 要求 | 能力与执行者 | 判断 | 证据与限制 |
|---|---|---|---|
| M1 历史链、退役边界与权限 | change-code-review 独立 full | pass | cli-main-runtime 双向、work-edge-relay 节点 RPC、desktop-trajectory-auth 与 e2e/work-summaries 的 Worker 断言。作者后端合计 49 项。 |
| M2 两处入口 | product-journey-review 与 frontend-experience-review 独立 Chromium 1440×950 | pass | 设置与聊天名片进入 Work，CLI 正文可读，唯一 DSH 入口展示 write、bash 与宿主回执。隔离 IM 合成数据、真实进程与查看器，模型为本地夹具。侧栏重建后复验。 |
| 本机混合翻页与热切换 | change-code-review 独立 patch 与 closure | pass | 作者 local-node-service 从旧库重启经 IPC 读第二页及明细。独立 SQLite 与实际 hook 配模拟 journal 双向 2/2。作者前端三文件 69 项。Windows 实机由调度方负责。 |
| 契约 | 独立代码审查 | no spec delta | agent-work.md 105–110、303 已规定逐条轨迹和切换历史。可选字段与 IPC 生成物已同步，未改 Swift 交互。 |

## Findings 与关闭

R1-C1 首轮发现已打开的本机侧栏切换后只剩新主。62fa74dcb 在主替换与维护开始时重新取授权快照，仅将已确认的维护回合后续事件写回主列表，过滤维护目录。独立双向复验通过，已关闭。原始结果保存在审查现场 nano1132-review.fgsMtoOk/live/closure.log。

## 流程收口

- 开放问题：无
- 结论 Approved
- 执行了相关 TypeScript 构建、前端构建、生成契约与跨边界清单检查。未在本机打包桌面端。隔离浏览器录屏 01-Dreaming-after.mp4 对应 62fa74dcb。
