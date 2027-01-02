# bugfix-1281 一次性部署提示词（生产 SQLite `auto_vacuum=INCREMENTAL` 切换与历史空间回收）

此文件保存一次性历史整理要求，**不单独授权操作生产**。仅当用户明确要求部署包含 `bugfix-1281` 的版本时，由部署流程按 [prod-fleet-deploy](../../../.agents/skills/prod-fleet-deploy/SKILL.md) 发现并遵循；执行前先确认目标版本已合入并完成隔离验证。

## 旧状态、目标状态与适用范围

- **旧状态**：
  - 既有生产库在建库时处于 SQLite 默认 `PRAGMA auto_vacuum = 0 (NONE)`，即使新代码在连接打开时执行 `PRAGMA auto_vacuum = INCREMENTAL;` 与 `PRAGMA journal_size_limit = 67108864;`，SQLite 规范规定**既有库的 `auto_vacuum` 模式只有在执行一次完整 `VACUUM` 后才会生效**。
  - 历史积累的空闲页（freelist，约 ~2.95 GB）与巨型 WAL（约 ~906 MB）不会仅靠进程重启自动归还操作系统，且未切换为 `auto_vacuum = 2` 前，后续在线 `PRAGMA incremental_vacuum(1000)` 仅为无操作。
- **目标状态**：
  - 所有既有生产 SQLite 数据库切换为 `PRAGMA auto_vacuum = 2 (INCREMENTAL)`，完成一次性 `VACUUM` 回收历史 freelist 与 WAL，随后由 `bugfix-1281` 新版本在运行期持续通过 `journal_size_limit=64 MiB`、增量真空与非阻塞 `wal_checkpoint(TRUNCATE)` 保持稳态体积受控。
- **适用对象范围**：
  - 生产 IM 服务数据库：`im_service.sqlite3`（以及关联 `-wal` / `-shm`）。
  - 生产各节点（Mac / Mini 等）运行数据目录下的 `global.sqlite3` 与 `node.sqlite3`（以及各自 `-wal` / `-shm`）。
- **必须保留的数据与无关配置**：
  - 完整保留全部业务表数据、用户凭据、节点绑定、`journal_seq`/`journal_floor`/`through` 水位、`message-images`/`uploads`/`user-avatars` 媒体目录及所有本机配置文件；**严禁**手工 `DELETE` 业务行或直接删除未 checkpoint 的 `-wal` 文件。

## 执行顺序与停启关系

> **前提检查**：
> 1. **数据卷可用空间**须至少大于待处理单库当前主文件 + WAL 体积之和的 **2.2 倍**（`VACUUM` 需要临时重写整份库文件 + 备份副本）。若空间不足，须先将备份写入独立卷或扩容后再操作。
> 2. **SQLite 临时目录空间（`SQLITE_TMPDIR`）**：Linux / Docker 环境下 `VACUUM` 默认在 `/tmp`（常见小容量 `tmpfs`）写入临时库，容易因 `/tmp` 满触发 `SQLITE_FULL`（`database or disk is full`）。执行 `VACUUM` 前务必显式指定 `SQLITE_TMPDIR` 到剩余空间充足的数据盘目录（例如 `dirname "<db_path>"`）。

1. **防重检核（避免重复执行）**：
   - 先查阅受保护的本地部署记录，并对目标库以只读方式检查 `PRAGMA auto_vacuum;`：
     ```bash
     sqlite3 "file:<db_path>?mode=ro" "PRAGMA auto_vacuum; PRAGMA freelist_count; PRAGMA page_count;"
     ```
   - 若部署记录已登记本 unit 完成且 `auto_vacuum = 2`、`freelist_count` 处于正常低位，则跳过该库，不重复停服 `VACUUM`。
2. **先部署新版本代码并按服务边界停止写进程（切勿在 `VACUUM` 前提前启动新版本）**：
   - 按 `prod-fleet-deploy` 维护窗口分别停止对应服务（IM 侧停 `im-server`，节点侧停 `nano-node`），确认无任何残留进程持有目标 SQLite 文件句柄（`lsof <db_path>` 输出为空）。**严禁在服务仍在写入或两份进程并发打开时执行离线 `VACUUM`**，也不要在面对数百 MB 历史 WAL 时先启动新版本再停服。
3. **先落盘一次性冷备份**：
   - 停服确认无写入后，将主库及同目录 `-wal`/`-shm` 完整备份到受保护本地备份目录（保留时间戳与来源标识），并在备份副本上核对 `sqlite3 <backup_db> "PRAGMA integrity_check;"` 返回 `ok`。
4. **单次停服内执行离线 `auto_vacuum=INCREMENTAL` 切换与 `VACUUM`**：
   - 在停服且备份完成后，为 `sqlite3` 指定大盘临时目录 `SQLITE_TMPDIR`，对每个目标库依次执行：
     ```bash
     SQLITE_TMPDIR="$(dirname "<db_path>")" sqlite3 "<db_path>" "
       PRAGMA busy_timeout = 30000;
       PRAGMA wal_checkpoint(TRUNCATE);
       PRAGMA auto_vacuum = INCREMENTAL;
       VACUUM;
       PRAGMA journal_mode = WAL;
       PRAGMA journal_size_limit = 67108864;
       PRAGMA integrity_check;
     "
     ```
   - 说明：
     1. `SQLITE_TMPDIR="$(dirname "<db_path>")"` 将 `VACUUM` 临时文件定向到数据盘，避免 `/tmp` 小分区触发 `SQLITE_FULL`；
     2. `PRAGMA wal_checkpoint(TRUNCATE)` 先把历史 `-wal` 全部合入主库并清空 WAL；
     3. `PRAGMA auto_vacuum = INCREMENTAL; VACUUM;` 一次性重建页面、回收既有 ~2.95 GB freelist 并将数据库头永久切换为 `auto_vacuum = 2`；
     4. `PRAGMA journal_mode = WAL; PRAGMA journal_size_limit = 67108864;` 恢复 WAL 模式与 64 MiB 上界；
     5. `PRAGMA integrity_check;` 立即校验页结构完整性。
5. **启动新版本服务**：
   - 离线 `VACUUM` 与 `integrity_check` 全部返回 `ok` 后，启动包含 `bugfix-1281` 的 `im-server` 与各 `nano-node`。启动时新版本会自动：
     - 删除退役僵尸表（IM：`usage_metrics` / `usage_receipts`；Node：`usage_reports`）；
     - 创建 `pa_operations_compaction` 部分索引并完成断点可续的 `journal.observed_at` 回填校验；
     - 解除 `global.sqlite3` `journal` 遗留 `work_redacted` 清理死锁与 Mini `node.sqlite3` 陈旧 `unknown` 发布清理死锁；
     - 在后续周期维护与节流回收中通过 `PRAGMA incremental_vacuum(1000)` + 非阻塞 `wal_checkpoint(TRUNCATE)` 持续归还新产生的空闲页。

## 验证方法与完成判据

- **隔离环境验证（已在交付前完成，不在生产重复写式回归）**：
  - 详见 [fix.md](./fix.md#验证)：已在隔离临时目录验证新库 `auto_vacuum=2` / `journal_size_limit=64 MiB`、旧库 `usage_*` 僵尸表幂等删除、>5,400 行分块迁移回填、遗留 `work_redacted` 与陈旧 `unknown` 发布清理恢复、并发读不阻塞与 WAL 归零截断。
- **正式环境有限只读核对（默认只读，不发测试消息/不做写入式功能回归）**：
  1. **结构与模式判据**（每个目标库）：
     ```bash
     sqlite3 "file:<db_path>?mode=ro" "
       PRAGMA auto_vacuum;
       PRAGMA journal_mode;
       PRAGMA freelist_count;
       PRAGMA quick_check;
     "
     ```
     完成判据：`auto_vacuum` 为 `2`、`journal_mode` 为 `wal`、`quick_check` 为 `ok`、`-wal` 体积显著缩小且远低于 64 MiB、主库文件体积相对备份前显著回落。
  2. **清理恢复只读观察**（上线后观察 1~2 个定时清理周期，约 10~20 分钟）：
     - IM `im_service.sqlite3`：`sqlite_master` 中不再存在 `usage_metrics` / `usage_receipts`；服务日志无启动错误或 SQLite 报错。
     - Node `global.sqlite3`：`metadata` 中 `journal_floor` 在存在过期已 ACK 日志时开始推进，不再永久卡在历史 `work_redacted` 位置。
     - Mini `node.sqlite3`：`runtime_events` 行数随新回合完成而回落，不再永久滞留；`sqlite_master` 中不再存在 `usage_reports`。
  3. **停止条件**：任一步 `integrity_check` / `quick_check` 非 `ok`、出现 SQLite 锁死/损坏报错或服务启动失败，立即停止后续节点操作并执行失败恢复。

## 中断继续与失败恢复

- **中断后继续**：
  - 本操作按单库独立执行。若在处理第 N 个库前中断（或 `VACUUM` 因磁盘不足中途失败，SQLite 会自动回滚临时文件而不破坏原库），按上述只读命令检查 `PRAGMA auto_vacuum`：已返回 `2` 且 `quick_check=ok` 的库跳过，未切换的库确认空间充足后重新执行即可。
- **失败恢复**：
  - 若 `integrity_check` 失败或新版本启动异常：
    1. 立即停止对应新版本服务；
    2. 保留现场受损副本供取证，从第 3 步同一时间点备份完整恢复原 `<db_path>`（连同对应 `-wal` / `-shm`，切勿混用不同时间点的 `-wal`）；
    3. 回滚到部署前记录的旧版本二进制并启动恢复可用性，将环境、版本、备份路径与核对结果写入受保护的本地部署记录（不把生产数据或秘密写回本 change unit）。
