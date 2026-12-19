# 设计及验收

单个 changes 作业保留归档步骤、完整 checkout、上次成功基线与影响面分流，先归档后选路。保留独立 tooling、主干十提交全检、每日、未知路径全量和原有所有下游条件。仓库无必须保留的旧作业名。

仅同仓 develop PR 的普通 src/IM/ios/Tests/*.swift 及 docs/changes 下 Markdown 允许进入复用判断，至少一项 Swift 单测变化。仅可复用 pnpm typecheck。信任根为固定仓库 ci.yml 的 develop push，核实实际 Typecheck 步骤和 backend-checks 作业成功；不信任 PR 缓存或 PR 自报状态。用该运行的 GitHub artifact 名记录输入指纹（排除上述普通文件后完整 Git 树含路径、模式和对象，构建环境镜像、架构、Node、pnpm、TypeScript 版本，锁定文件和配置）。凭证只在主干执行完类型检查后生成，不执行下载内容。比对合并树，复用须有可追溯运行 ID，查不到、过期或异常一律实跑。所有 build、静态契约和测试仍执行。非 PR 一律不复用。

Mini 仍从固定 SHA 干净解包。只复用已成功构建的 iOS 源码时间信息与既有 DerivedData，按真实内容同步未变输入，考虑资源目录、权限和链接，新增/改名/同尺寸内容变化不得沿用旧时间，删除不残留。Xcode、依赖锁、工程、构建环境或缓存状态不可信时清理重建。失败、取消或中断不能成为有效命中。限定独立 nanoci 沙箱，控制器与信箱不接收缓存数据，不扩大凭据或网络范围，不降资源保护，不复用模拟器数据。记录阶段耗时。以受信安装件在空闲时部署，保留回滚副本。

## 本次审查安排
| 编组 | 能力 | 阶段 | 问题与证据 |
|---|---|---|---|
| 调度 | change-code-review | 实施后 | 信任来源、归档阻断、增量正确性、退路，合同与真实 GitHub 结果 |

## Milestones
| ID | 依赖 | 并行组 | 文件范围 | 退出标准 |
|---|---|---|---|---|
| M1-ci | 无 | 一组 | workflows/ci、scripts、tests/contract、testing | [worker] 冷热、同尺错误与删除、凭证反例、主 PR 与真实单测探针 PR [reviewer] 审查覆盖不变 |

主 PR 必跑全量。合入后同单元单独临时 PR 仅在现有 Swift 测试中加入无行为变化注释，验证真实高频路径，记录结果后关闭，不合入探针。没有产品行为、发行包、模型契约或 UI 变化，no spec delta，无产品录屏或数据迁移。
## 五端对齐矩阵
| 平台 | 处置方式 | 理由与验证投影 |
|---|---|---|
| Web | platform-exempt | 测试不变 |
| Desktop (macOS) | platform-exempt | 打包不变 |
| Desktop (Windows) | platform-exempt | 打包不变 |
| iOS | platform-exempt | CI 执行优化，原生目标不变 |
| Node (macOS / Windows / Linux) | platform-exempt | 无产品修改 |
