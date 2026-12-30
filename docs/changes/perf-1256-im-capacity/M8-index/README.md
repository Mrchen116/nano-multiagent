# M8 旧库索引升级与群回执

使用 Node 24 和锁定依赖，在仓库根目录执行。脚本仅创建独立临时文件库，验证后关闭并清理，不读取部署数据。

```sh
pnpm --filter @nano/product-contracts build
pnpm --filter @nano/im-server build
node apps/im-server/bench/index-upgrade.mjs
```

## 旧库样本与观测

以当前业务库恢复 1256 之前的索引布局，撤销四个新索引及待通知表，恢复旧消息事件索引。合成 1,000 个用户、1,000 份 Agent 配置和 PA 绑定、各 50,000 条会话、历史读者、消息和逐人回执以及 1,000,000 条事件（每条消息一条创建、十八条增量和一条终态）。提前填充全文索引，模拟正常写入路径已维护搜索索引的库。仅测本次相关结构变化，未复刻更早版本的全部历史迁移。

Windows、Node 24.22.1 本机一次实测。耗时仅覆盖 openDatabase，同次打开后执行数据核验和关闭，均不计入计时。文件体积单位为字节。

| 阶段 | 打开耗时 ms | 打开后 WAL | 打开后 SHM | 关闭后主库 |
|---|---:|---:|---:|---:|
| 旧布局 | — | — | — | 251449344 |
| 首次升级 | 1497 | 2092992 | 32768 | 251920384 |
| 再次启动 | 153 | 135992 | 32768 | 251920384 |

两次均通过 SQLite quick_check 和外键检查。四个新索引、待通知表及 PA 触发器存在，旧索引已移除。通过新部分索引读到全部 50,000 条创建事件。逐行核对消息正文与回执状态，核对事件、全文索引、配置、绑定、历史读者和空待通知表的计数。

## 部署注意

上线前在可恢复备份的隔离副本上测量数据库打开时间及可用空间，结合实际存储、事件量、消息创建占比和启动健康检查时限预留升级窗口。索引构建涉及旧、新索引共存、排序临时文件和 WAL。表内数据是打开与关闭时的快照，不能当作磁盘峰值或生产上界。若导入老数据曾绕过正常消息写入，还应单独评估启动时缺失全文索引的回填成本。

## 群回执

在内存库插入 1,000 人群、一条消息、999 条待送达记录。逐人通过 ReceiptNotifications.update 更新状态，按连接统计目标 INSERT OR IGNORE 的 DatabaseSync.prepare 调用。预编译次数从 999 次降为 1 次，变更前后均有 999 条送达、1 条待通知。只复用编译语句，绑定参数、事务与发布时机保持。该数值未测量物理磁盘同步次数。

```sh
pnpm exec vitest run apps/im-server/tests/group-receipt-burst.test.ts apps/im-server/tests/message-receipt-semantics.test.ts apps/im-server/tests/im-directory-capacity.test.ts --maxWorkers=1
```
