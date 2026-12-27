# POSIX 租约恢复设计独立审查

## Round 1

### Metadata

- reviewer: Codex /root/design1110（独立审查）
- target: unit/bugfix-1110-posix-lease-witness @ 11e3ea3f547be1eb7f8a9bda571bb0770cd5b697，基线 2dba889a3，incident v1 与 design M1
- review_mode: full
- mode_reason: 首轮审查，核对故障证据、实际装配、时间和进程身份边界及验收范围。
- started_at: 2026-12-23T01:27:48Z
- completed_at: 2026-12-23T01:28:31+00:00
- duration: 43s

### Verdict

Approved · 0 CRITICAL / 0 WARNING

### Coverage 与证据

- **原始故障**。[Ubuntu 作业](https://github.com/Mrchen116/nano-multiagent/actions/runs/51197964051/job/158136502953) 原始转储 `158136502953.txt` 第 17、146、1087–1091、1185–1195、1212 行确认目标版本、4 例中仅 POSIX 失败、1570 ms 时第 158 行 initialize 抛出 catalog_cleanup_failed。第 857 行统一转换异常，历史日志缺进程和文件时间，不能断定当次必由时钟差造成。旧测试 136–158 行仅以墙钟推算，未核对最终文件和第二个 PID，足以确认测试前提存在缺口。
- **实际职责**。`apps/node/src/main.ts` 305–310、1010–1012 将同一个 Inspector 用于有 DSH 工作时的启动恢复和 CapabilityRequests，后者在 `capability-requests.ts` 169、205 调用 inspect。身份判定属于 integration 内部，沿用编译后的 client、真实目录和子进程，避免增加生产时钟接口或在 Node 复制恢复策略。
- **安全与判据**。`packages/dsh-integration/src/configuration-inspector.ts` 828–854、910–915、944–957 检查实际文件、命令标记、C locale 的整秒启动时间和同组非僵尸进程。无标记且时间相等应拒绝，严格晚于两个文件时间且无其他成员才可回收。预探测只用于选择启动时机，本机 Darwin 已核实用 `LC_ALL=C sh -c 'exec ps -p "$$" -o lstart='` 可读自身整秒时间。设计要求再次核对目标 PID 与最终文件时间，探测失败显式报错。第 261–263 行缓存首次结果，使用两个 Inspector 避免残留失败干扰正例。
- **约束与反例**。同一真实无关 PID 先验证拒绝、留存及存活，再验证清理、计数及存活，最后执行真实目录检查和释放。改成 >= 会让等号反例意外回收，可证伪。保留原测试 159–165 行断言和 15 秒上限、fixture 的 7 秒检查时限。只清理自身子进程并等待退出，无恢复重试或生产放宽。
- **契约、平台及里程碑**。`docs/specs/gateway/agent-capabilities.md` 1296、1301 的未确认保留与后续回收不变，no spec delta。测试也可用另一种有界方式确定进程实际出生条件，不改变契约。M1 文件范围独立，审查安排覆盖同一进程正反例、Linux 与 macOS 原始取证及回归，既有 Windows 分支不变。无界面、工具语义、模型输入、交付载体或迁移变化，无需原型、录屏或专项旅程。Linux 旧夹具对照、反向验证和最终产品路径测试均待实施验收，本轮仅判断设计。

### 历史问题闭环

首轮，无历史问题。

### Issues

无。

### Recommendations

无。
