# 生产源码门禁验证记录

受审提交 `3c26f0ebf`，基线 `fdeb3d335`。#909 实际合入树 `c4935f84c` 与 Gate 2 预演一致。以下均为本地结果，原始记录在本机临时目录 `/tmp/chore-1120/`，未提交日志。

## 加入检查前后

- 在隔离工作树将六个入口的内容换成 `5db464017` 的版本。旧命名和测试尺寸检查两项都通过。随后新增 401 行 Python 测试，旧检查失败。移走该探针后再运行本次命令，返回 1 并列出全部六处位置。见 old-six.txt、old-contract.log、legacy-reject.log、old-six-rejected.log。
- CI 还没接线时，新套件的工作流断言失败。接线后新增 11 项与原 2 项共 13 项通过。使用临时仓创建真实 merge、工作树新增、暂存、复制、改名和删除，覆盖四种事件、无末尾换行、CRLF、单 CR、生成物、内嵌测试、不可读源码和缺失基线。见 prewire.log、green-final.log。
- 在临时副本分别去掉事件基线、去掉固定接入树、将 push 改成自身对比、跳过 generated_ 前缀，各自的回归测试均失败。见 mutant-*.log。随后恢复临时副本，核对无未提交差异。
- 按 ci.yml 原 tooling 命令执行 pytest，519 通过、2 按既有条件跳过、34 按原配置排除。Ruff 和文档检查通过。见 tooling.log。

## 合并树与开销

由 `fdeb3d335` 和 `3c26f0ebf` 合成本地提交 `35a16f832`，内容与后者相同。注入对应的 PR 事件、检出 SHA 和基线，执行 `python3 scripts/check_source_size.py --report-all`。单次墙钟 0.23 秒，Git trace 有 3 次 rev-parse、3 次 ls-tree、2 次 cat-file --batch，无历史回放。旧 main 首次接入模拟使用 `2a35f1559` 与含门禁的候选树，四份增量存量仅提示。推送基线为自身时返回 2。见 refs、PR.log、time.log、git.trace、initial-main.log、changed.log、self.log。单次耗时不代表托管 CI 或排队时间。

## 末轮盘点

从 Git 树另行批量统计并逐路径核对 --report-all。按 LF、CRLF、CR 计物理行，末行无换行也计入，注释、空行和生产文件中的测试块计入。四种后缀 2274 份，排除非生产目录与工具 804 份、生产目录中的独立测试与夹具 298 份、确切生成物 8 份。手写生产代码为 1164 份、385933 行。存量 110 份，新增超限 0。见 stats.log。

| 后缀 | 文件 | 物理行 | ≤800 | 801–1200 | 1201–2000 | >2000 |
|---|---:|---:|---:|---:|---:|---:|
| .ts | 690 | 207437 | 634 | 33 | 16 | 7 |
| .tsx | 268 | 80209 | 248 | 11 | 6 | 3 |
| .rs | 57 | 41396 | 42 | 3 | 8 | 4 |
| .swift | 149 | 56891 | 130 | 11 | 6 | 2 |
| 合计 | 1164 | 385933 | 1054 | 58 | 36 | 16 |

六入口 host_server、gateway、Node main、chat-workspace-page、message-pane、ChatStore 分别为 589、642、768、669、740、420 行。#909 新增 69 行与 67 行两份生产源码，原超限四项仍为存量。超限领域分布及治理顺序见设计。本 PR 与基线的 apps、packages、packaging、src 树对象完全一致。发布脚本、工作流和产品契约均未修改，见 production-before、production-after。
