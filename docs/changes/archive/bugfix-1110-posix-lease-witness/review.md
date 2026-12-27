# POSIX 复用 PID 租约独立验收

## 范围与版本

- executed_base: 2dba889a3acbf04588cbb18d0be2c7c09cb7cf04
- validated_at: 7c85ad6d3450b2ae34a55e8fca841b75ea4950a3
- effective_base 为 2dba889a3，effective_through 为 7c85ad6d3。Linux 取证版本 41fd4c1c8 到受审版本只删除本分支临时取证工作流。交付只再改本单材料。
- 独立审查者 /root/audit1110 执行 change-code-review full 与最终契约校对，Approved。复核 origin/develop 未新增增量。

## 审查结果

| 要求 | 能力与执行者 | 判断 | 证据与限制 |
|---|---|---|---|
| 原始失败和对照 | change-code-review 独立核验 | pass | [develop 后端分片](https://github.com/Mrchen116/nano-multiagent/actions/runs/51197964051/job/158136502953) 在 1570 ms 失败。#880 旧日志同一测试行在 1560 ms 失败。原版本本机单次通过。用旧测试只将最终 mtime 设为所测真实 PID 的 lstart，复现同一 857 行 catalog_cleanup_failed。证明旧夹具条件不充分，历史作业未记录确切时间差。 |
| 时间边界和存活 | 真实进程与物理文件 | pass | [Ubuntu 24.04 原始作业](https://github.com/Mrchen116/nano-multiagent/actions/runs/51218953808/job/158203937556) 与 macOS 各完整两文件 18/18。原 15 秒时限保留。额外 Linux 记录中，PID 3063，无标记、没有其余组员，lstart 为 1797989491000 ms，文件出生为 1797989490524.1191 ms。mtime 等于 lstart 时拒绝且保留原 id 和 pid，回拨到 1797989490000 后仅回收失主目录。两次进程存活，真实目录检查和最终清空均通过。 |
| 反例 | 实施者与独立审查 | pass | 在内存中只把比较改为大于等于，Ubuntu PID 3156 和本机分别在应拒绝却返回成功的断言失败。诊断运行与故意失败的变异实验均不计入 18 项正例，真实 PID 由测试创建，通过给租约写入该 PID 模拟复用，未强制内核复用 PID。 |
| 生产接线和最终契约 | 独立 full | no spec delta | 生产的进程组核对、无法确认时保留和拒绝、恢复后的真实检查均不变。未触及 Windows CIM。无产品或模型信息变化。 |
| 本地门禁 | 实施者 | pass | 生成契约、inventory（54 项 IM 探测均挂载）、integration 源码类型、架构和命名 18 项通过。 |

## Findings 与关闭

无未关闭 findings。审查者另以 Node 24.22.1、pnpm 11.7.0 在 macOS 隔离 TMPDIR 单 worker 复跑 POSIX 1/1，核验无检查目录残留。历史作业缺少时间信息，旧夹具等号失败仅为受控对照。

## 流程收口

- 重要目标与关键设计见表。没有重试被测恢复操作或扩大产品时限。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对：no spec delta
- 版本变化后保留依据：只改本单归档，测试及运行代码逐字一致。
- 关键旅程录屏：测试夹具变更，无用户操作或 UI 变更，不适用。
- 资源：仅终止夹具自行启动的子进程并等待关闭。Linux 独立临时目录核对无检查目录残留。保留原始证据和开发工作区至合入。
- 交付范围：develop 草稿 PR，无合入、部署或发版。
