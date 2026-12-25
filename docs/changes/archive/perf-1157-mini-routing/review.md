# perf-1157 独立审查

## 范围与版本
- executed_base / effective_base 为 b7ef7803ccc7bfe133cc230a2fcb0c8cfc04e914。同步核对 origin/develop 未前进，交集无增量。
- validated_at: 3d82a0d009d285cb00c037bf65386a3fc05886a2
- 独立审查 /root/ci_review 使用 change-code-review 全量审查至 4094bb587，修复后增量复验至上述版本。最终 Approved。

## 审查结果
| 范围 | 判断 | 证据与边界 |
|---|---|---|
| 卷与执行回收 | pass | [M1](M1-storage/evidence.md)，控制器冻结、独立进程组死亡与专用设备回收；外盘信息及模拟器故障用替身 |
| Mac 平台与结果 | pass | [M2](M2-cloud/evidence.md)，原生路径与双树检测、15/26、两组 ignored、发布依赖及独立汇总；Windows、候选和原 iOS 步骤对照保持 |
| 调度与业务预算 | pass | [M3](M3-dispatch/evidence.md)，无预算禁双槽、资源撤出和真实失败分离，回执身份及过期规则 |
| 性能 | pass | [M4](M4-evidence/evidence.md)，仅调度回放，含预测失准对照；真实吞吐与生产保护效果需授权灰度验证 |
| 产品契约 | no spec delta | 只改内部 CI 和运维，更新 testing.md，未修改客户端或模型行为 |

## Findings 与关闭
首轮发现三个高优先级问题。八个新增回归先失败。原生 TS 被当普通路径，通过保留已知敏感路径及检测提交前后系统调用解决。worker 崩溃会遗留独立进程组，通过父进程管道失联回收解决。卷消失会丢设备 ID，通过专用账户的模拟器清单确认清理解决。复审者独立复验 36 项通过，三项均关闭。

## 流程收口
- 开放问题：无
- 按现有 tooling 选择运行 Python 测试。首次遗漏 NANO_TEST_BASE_REF，默认对比 origin/main 触发跨分支新增测试长度限制，624 过、1 失败。按 CI 的 origin/develop 基线和原排除清单，修复后 633 过、2 跳过、34 排除，未修改长度门禁。Ruff、actionlint、文档及源码行数通过。
- 交付不含生产安装和切换。受审后仅整目录归档、补充验收证据与报告、规范 Verdict 标题。无产品画面或录屏。保留 PR 工作树，合入后回收。

## PR #946 运行后增量

- effective_through: 6fb4cfac8bd03f69d80ec586fafaa03fb9f232e5。基线 b7ef7803c 未变，独立 reviewer /root/ci_review 对 8c286cc37 至此版本的测试增量复审 Approved，no spec delta。
- 首轮作业 159571191033 在 470 项中 468 通过、1 跳过、1 失败。微信二维码在 120 ms 时仍处于 waiting_scan。隔离服务每个 expired 响应延迟 40 ms，复现原失败，改为有界等待后相同延迟通过。去除注入，保留重定向错误、凭据、终态，新增恰好续期三次和队列耗尽断言。Node 24.22.1 三个微信文件 10/10 通过，Channels 类型检查通过；独立复验 10/10。无产品代码变化。
