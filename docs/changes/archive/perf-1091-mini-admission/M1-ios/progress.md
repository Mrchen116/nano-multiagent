# M1-ios 验证

## 历史基线

2026-12-22 UTC，按 GitHub actions/workflows/ci.yml/runs 的 head_branch 对应 pulls，截止 51075758018 的 16 条采样中剔除 #868 两条（51058331578、51062153362）。设计审查记录的 16 为原始采样数，首文档归档时已更正范围内分母，时序及设计不变。#869–879 共 14 条，按 actions/runs/{id}/jobs?filter=all 取第 1 次 attempt，配对 head 上相同 run/attempt/merge 的 Mini dispatch。

| PR | Run | Mini 作业时间 UTC | 回执 |
|---|---|---|---|
| 869 | 51059300006 | 12:38:04–12:40:51 | claimed → pass |
| 870 | 51062296219 | 12:54:14–12:56:53 | claimed → pass |
| 871 | 51062743600、51064221424 | 跳过 | 无 |
| 872 | 51065262513 | 13:08:03–13:13:06 | claimed → cloud |
| 873 | 51065836667 | 跳过 | 无 |
| 874 | 51065952089、51067135660 | 跳过 | 无 |
| 875 | 51066211416 | 13:16:20–13:21:43 | claimed → cloud |
| 876 | 51066773625 | 跳过 | 无 |
| 877 | 51069432756 | 13:30:24–13:31:10 | claimed → cloud |
| 878 | 51069462851 | 13:30:49–13:36:22 | claimed → cloud |
| 878 | 51075265295 | 13:56:14–14:01:22 | claimed → cloud (14:01:16) |
| 879 | 51075758018 | 13:58:37–13:59:32 | 无 |

#879 第二次 Mini 157741926517 沿用首次 157707949788 时间，iOS test 157741814670 另起。实查 gh run view 的 databaseId，未操作重跑。#878 末次据交接为下载超时，历史回执本身未记录具体原因，其他 cloud 不归因为 CPU。

## 受控证据

- 旧脚本执行新增 test_mini_ios_action.py 的 busy 四例均失败。改后工作流 shell 原文配合模拟 gh 和时钟验证未领取 50 秒、候补 240 秒、领取后终态与失联，跨 attempt、SHA 和 creator 信号均不采信。
- 在临时文件信箱以真正 ThreadPoolExecutor(max_workers=1) 和控制器、模拟 GitHub/时钟及 worker 信号运行。取上述 159 秒重叠，改为健康执行，前单通过，后单第 170 秒领取、失败，状态序列 claimed → busy → pass → claimed → fail。无下载完成标记时不候补。独立临时目录执行 run.sh，模拟 curl 返回 28，退出 75 且仅有 download 标记。未改下载命令、代理或沙箱。
- 7daca5921 上 python -m pytest tests/contract/test_mini_ios*.py tests/contract/test_ci_change_scope_contract.py -q 共 192 通过，按 tooling job 排除项跑 Python 492 通过、2 跳过、34 取消选择。独立审查两个新增反例先在该版本失败，修复 50b85b163 后及同步 de3cab202 后专用套件 86 通过。ruff check、ruff format --check、bash -n、文档及平台检查通过。
- 本次更改 ci.yml，按脚本选路触发全量，包括 regular、journey、archive。PR 只能验证已安装版本与新工作流的组合。没有上线、新版 Mini 墙钟数据或重跑实操。
