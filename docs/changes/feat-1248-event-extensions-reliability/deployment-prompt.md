# feat-1248 一次性升级与迁移提示词

> 仅在用户明确授权部署包含 `feat-1248-event-extensions-reliability` 的版本时，由部署流程按本清单执行；本文件本身不构成生产部署授权。

## 1. 变更范围与前置前提

- **旧状态**：旧版节点在 `event-sources.sqlite3` 中按动态 `report.code` 记录 `alert_state`、无跨重启单调 `observed_seq`；`event-inbox.sqlite3` 无 `poll_cursors` 表与 `scope_generation` 列；旧版运行中的 DSH / CLI 队列可能残留未消费的 `event-source-diagnostic` 诊断消息；旧版节点在 `node.register.capabilities` 中未声明 `event_source_poll_v1`；存量 `local_plugin` 可能指向用户工作区 `./event-plugins/` 下的常驻脚本。
- **目标状态**：IM 服务端与节点均已升级至包含 `feat-1248` 的版本；IM 数据库已完成幂等迁列（补齐 `agent_event_sources`、`agent_event_source_status`、`event_source_proposals` 新列并新建 `event_source_service_cards` 表）；节点数据库已完成幂等迁列（`event-sources.sqlite3` 补齐故障期 `incident_id` / `agent_notified_at` / `fallback_card_sent_at` 与 `observed_seq`；`event-inbox.sqlite3` 补齐 `scope_generation` 列并新建 `poll_cursors` 表）；重启后旧 `event-source-diagnostic` 残留排队项被按 channel 精准过滤且同批真人/业务消息无损保留；节点上报 `capabilities.event_source_poll_v1 = true`，灰度窗口内 IM 侧主动拦截未升级旧节点上的受管 `poll` 创建与下发。
- **适用范围**：托管 IM 服务端（`apps/im-server`）与已启用外部事件源的全局模式用户节点（`apps/node`）。
- **必须具备的前提**：先完成 `feat-1248` 合入后的同版 IM Server 与 Node 构建及隔离环境功能/幂等/恢复验收，再安排线上升级。
- **重复执行防重判据**：将每次部署的 `unit_id`、`commit_sha`、目标环境、备份路径与核对结果写入受保护本地部署记录；重入时先查本地部署记录与目标库 schema 版本/节点上报 `event_source_poll_v1`，若目标环境已处于同版或更高版本且已完成迁列，直接跳过备份与迁移步骤，仅做只读健康核对。

## 2. 执行时机与最小步骤

1. **升级前盘点与只读备份**（不停业务）：
   - 记录当前在线节点的活跃事件源数量、待决提案数量与受影响 Agent ID（写入受保护本地部署日志，不入仓）。
   - 对 IM 主库与目标节点 `~/.nanoassistant/` 下的 `event-sources.sqlite3`、`event-inbox.sqlite3` 做停写前副本备份。
2. **先升 IM 服务端，再停旧节点、启新节点**：
   - 升级并重启 `apps/im-server`（幂等补齐 `agent_event_sources`、`agent_event_source_status`、`event_source_proposals` 列并新建 `event_source_service_cards` 表；灰度期自动凭 `node.register.capabilities.event_source_poll_v1` 保护尚未升级的旧节点）。
   - 优雅停止旧版节点进程（确认旧 `local_plugin` 子进程组全部退出，无孤儿监听）。
   - 启动新版节点进程：启动自动执行 `event-sources.sqlite3` 与 `event-inbox.sqlite3` 幂等迁列，注册 `event_source_poll_v1: true`，并在恢复公开队列时通过 `agent.inbox.remove()` 按 `channel === 'event-source-diagnostic'` 自动过滤历史积压诊断，**零强搬存量 `./event-plugins/` 脚本、零自动改写授权或凭据**。
3. **受影响存量脚本处置**：
   - 若某存量 `local_plugin` 脚本文件完好，按既有常驻 `stream` 模式继续运行；
   - 若某存量脚本已因清理代码仓丢失，新版节点诚实标记 `paused_error` 并在空闲时触发 1 次单槽知情通知，由助手向主人发起同源修复确认卡或人话说明，**绝不静默改写**。

## 3. 隔离验证与生产有限核对

- **隔离环境必验（交付前由实施与审查完成，不留给生产）**：
  - 使用含旧版 `event-sources.sqlite3` / `event-inbox.sqlite3` 与模拟历史 `event-source-diagnostic` + 真人混队的副本数据库启动新版节点：验证两库迁列幂等（重复启动 2 次无报错）、旧诊断全部被过滤且同批真人消息完整保留、跨重启 `observed_seq` 单调递增、`poll_cursors` 与 `external_events` 同库原子提交；
  - 模拟未声明 `event_source_poll_v1` 的旧节点连入新版 IM：验证 IM 侧直接拒绝创建/确认受管 `poll` 源（返回 `409 unsupported_poll_artifact`）且不下发受管 `poll` 清单，不误按常驻脚本拉起。
- **生产环境有限只读核对（升级窗口内，最多核对 1 次，不发测试消息/不建测试监听）**：
  - 核对 IM `/healthz` 返回 `200` 且目标节点重连在线、已上报 `event_source_poll_v1: true`；
  - 只读查询节点状态与日志：确认无两库迁列报错、无 `event-source-diagnostic` 历史风暴重放、既有有效事件源数与升级前盘点一致且 `observed_seq` 正常推进；观察 5 分钟无异常重启循环即收口并写入本地部署记录。

## 4. 中断继续与失败回退

- **中断继续**：IM 与节点 SQLite 迁列及旧诊断过滤均具幂等性；若节点升级中途退出，依据本地部署记录跳过重复备份，直接重新执行启动步骤并复核日志即可。
- **失败回退**：
  - 若新节点启动迁列失败：停止新节点，从第 1 步备份恢复 `event-sources.sqlite3` / `event-inbox.sqlite3` 并回退旧版节点二进制；
  - 若升级后发现 `poll` 执行器异常：先在设置页暂停相关 `poll` 源并确认进程树回收，保留配置、受管包与 `poll_cursors` 表，切勿回滚到无防风暴限流的旧诊断排队逻辑。
