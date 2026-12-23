# M3 宿主与产品接线

- 从 66e64b5d9 继续。实际执行分区仍由 RuntimePartitions 构造，RuntimeSupervisor 与 CLI 各自负责进程，独立恢复按 generation 和 Agent 分开。宿主工具及交接共用原实例。PA 在 main 直接装配，任务和主动协调器取自返回值，clockOnly、计划、各分区推进及心跳顺序保持。原有评测入口与共享装配无需变化。
- 反例 check-pa.py 在独立临时树写入嵌套的 apps/node/src/sub/host.ts。原检查放过裸 GlobalAgent，扩展扫描后拒绝并报告第 1 行。使用共享装配且注释包含同名构造时通过。原评测宿主正向断言原样执行，test_evaluation_worker_wire.py 6 项通过。
- Runbook 第三组加 relay-session、node-rpc-release 和 global-relay-scale，单 worker 12 文件 92 项通过。包括真实分区、CLI 整理看门狗和跨助手屏障、计划工具、停用删除、模型依赖和在线回执。证据在 /private/tmp/refactor-1111-evidence 的 m3-pa-before.log、m3-pa-after.log、m3-pa-test.log、m3-build.log、m3-test.log 及 m3.json。
- 库存检查通过，Node 的非包导出边界、方向和操作多重集保持 323 项。
