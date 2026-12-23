# bugfix-1110 POSIX 复用 PID 租约回归

## Relations

- Related: bugfix-975、bugfix-1099

## 原始报告

「处理多次真实出现的同一 POSIX Inspector PID 复用租约失败（最新 develop push 51197964051 的 158136502953，#880 等早有同错，configuration-inspector-recovery.test.ts:158 → src/configuration-inspector.ts:857）。」

## 澄清记录

保留真实 PID、原时限与断言，不改生产身份校验、主分支 CI 或线上环境，不盲等或忽略错误。

## 现象与复现

[Ubuntu 24.04 后端 1/6](https://github.com/Mrchen116/nano-multiagent/actions/runs/51197964051/job/158136502953) 在 2dba889a3 上运行 POSIX 用例 1570 ms 后失败。ConfigurationInspector.initialize 拒绝清理，回到原测试 158 行。原始日志未打印进程出生时间和租约实际时间，不能追溯该次差值。

## 影响范围

反复出现的测试失败影响合入判断。没有证据表明生产应放行身份不明的活进程。

## 根因分析（RCA）

原测试以回拨 mtime 和固定等待 1500 ms 推断第二个进程足够新。生产对比的是 ps 输出的整秒 lstart 与实际文件 birthtimeMs、mtimeMs 的最大值。文件时间可含毫秒，进程报告的整秒与当前墙钟不同步。回拨 mtime 无法保证改变 birthtime。两者没有建立可验证的严格先后关系。生产还会检查命令标记和存活组成员，原栈仅表明恢复失败。

## 修复方向

先证明实际时间关系再调用恢复。分别验证无法区分与确定复用两种状态，在真实 Linux 和 macOS 检查正常进程存活、临时目录及后续目录检查。

### Requirement: 只回收能够确认失主的临时目录

#### Scenario: 无标记进程与租约边界相等
- **WHEN** 活进程的出生时间等于租约时间
- **THEN** 恢复明确拒绝、保留租约和目录，进程存活。

#### Scenario: 严格更新的无关进程
- **WHEN** 同一无标记进程已证实晚于租约且组内没有其他成员
- **THEN** 恢复只清理过期目录，进程存活，后续真实目录检查成功且临时目录释放。
