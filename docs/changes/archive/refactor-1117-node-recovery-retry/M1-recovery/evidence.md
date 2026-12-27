# M1 恢复等待与验证

受审版本 bbb38125d，执行基线 97cd4ebba。macOS Air，Node 24.22.1、pnpm 11.7.0、Python 3.12.9。按 design.md Runbook 单 worker 运行。原始本机日志和反例位于 /private/tmp/refactor-1117-evidence，临时配置与数据库不入库。

## 生产接线与反例

- 两处先在未改实现上跑受控回调，13 项通过（unchanged.log）。加内部原语及直接约束测试后 14 项通过（focused.log）。未提前执行计时回调，首次注册仍直接执行，分区按微任务准入。重复调用在 250 ms 时不会替换 1 秒期限，下一次仍是 2 秒。断言计时器不保活。
- 受控时钟驱动注册和单键恢复，均覆盖 1、2、4、8、16、30、30 秒及最终恢复。注册只重试 connected 时初始化和 Work signal 各一次。新注册已排好 1 秒重试后，旧注册在第 500 ms 失败，新等待按期执行且旧代次没有再启上传。更新期间暂停，恢复沿用退避。停止先取消未触发等待，再核对已准入的 Promise 结算后 settle 才完成。
- mutations.py 依次临时注入四种错误，每次均还原。去掉 30 秒封顶，两条业务时序测试失败（no-cap.log）。触发前不释放等待槽，四项失败（slot-retained.log）。旧注册失败跳过有效性检查，新旧代次测试发现多余等待（stale.log）。更换键代次不取消旧计时器，独立助手测试检测到残留（timer-leak.log）。还原后重新构建和运行。

## 结果与边界

| 范围 | 结果与核对点 |
|---|---|
| node.log | 6 文件 47 项通过，含上述 14 项、目标生命周期与待删、依赖恢复、进程租约、真实 Node 跨助手注册期间投递 |
| peers.log | 5 文件 50 项通过，含真实 RPC 历史帧、Channels 临时断线和撤权、PA 与 IM 的 WorkSync HTTP 分类和隔离。确认短时 403 不误隔离，持续范围拒绝及畸形记录不挡健康记录，保留连续确认。未修改这些对端 |
| recovery.log 和 recovery/ | 在独立身份、端口、数据库和工作区运行真实 IM、Node 与 DSH。中心重启、先启动已绑定节点再启动中心恢复在线，孤儿回执两次重启收敛，消息与投递记录不重复。两项通过。选取 2 项，另 24 项未跑，沿用原有受控上游与期限 |
| checks.log、build.log、contract.log | 工作区构建、类型检查、客户端与 iOS Runtime 生成契约通过。运行时依赖与测试命名大小共 18 项通过。新增生产 22 行，新增测试 147 行，既有 Relay 测试扩展至 207 行 |
| inventory.json、compare.log | inventory:contracts 通过。与 #906 实际合并树的既有库存按 Node 源码边界、方向、操作计数比较，含包引用共 761 项无增减，挂载路由和 RPC 声明不变 |

本次没有复跑或修复 #906 记录的 14 项历史失败，未把未跑项计为通过。取消测试验证原有关闭顺序下的等待清理及在途结算。真实线路回归验证恢复结果，精确退避时间由假钟断言。平台 CI 单列，本机没有运行 Windows 原生宿主。

## 集成检查

a5e8e8230 同步 #903 后，单 worker 跑 apps/node/tests 下 recovery-retry、relay-session 和 apps/im-server/tests 下 contract-inventory-native、desktop-local-inventory，共 4 文件 17 项通过（sync-test.log）。重新执行 pnpm inventory:contracts --json，各 761 项 Node 观察值、351 条挂载路由与 RPC 声明均未改变（sync-inventory.json、sync-compare.log）。本次不改 Desktop 的宿主或库存登记。
