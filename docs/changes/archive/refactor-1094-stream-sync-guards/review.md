# refactor-1094 用户流、Work 同步与配置检查审查

## 范围与版本

- 审查 motivation.md 和 design.md 的 M1，基线与 executed_base 为 2e93250814f7647ff0500e0afd9cf27f99cd66ff。
- /root/review 独立全量审查 77190bc8d，提出 F1，修订后按 patch/closure 复核。
- validated_at: e4316b56f5643e069c0285cdd858f73ee5a5603c
- effective_base 为 2e9325081，effective_through 为 e4316b56f。交付前 fetch 目标无增量，之后仅报告和归档。
- 整体结论为 Approved。

## 审查结果

原始日志在本机 /private/tmp/nano-1094-evidence，独立复现位于 /private/tmp/nano-1094-review.za6n4Q。使用 Node 24.22.1、pnpm 11.7.0 与 Swift 6.3.3。批次间有重复，不合计。

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 用户流与撤权 | change-code-review /root/review full | pass | e2e.log 的 IM 与 PA 六文件 62/62，含真实 WS 和 tenancy 撤权。web-final.log 用户流 47/47。保留 1008 累进、1013 冷却、4009 挤出、未知静默重试与准入。节点 WS 和轨迹仍独立。 |
| 原生关闭分类 | change-code-review /root/review full | pass | swift-check.py 取生成枚举和真实分类函数、精简 APIError 结构执行 Swift，swift.log 中 1013→503、4009→409，其他含 1008 原错透传，另验 429、取消优先。swift-negative.log 新增枚举漏分支编译失败。未本地实跑完整 iOS 或 Windows 桌面。 |
| Work 上传隔离和重试 | change-code-review /root/review full + closure | pass | F1 已关闭。pair-narrow.log 28/28，pair-e2e.log 25/25，覆盖 GET 403 不隔离、分片和批次宽限、单条复核、撤权、真实工作记录恢复、未知与错配。独立 registration.log 2/2。 |
| 配置检查预算 | change-code-review /root/review full | pass | phase.log 四文件首轮 32/33，慢初始化约 2.7 秒超时，未确定现场原因。保留预算与断言，deadline-final.log 单文件串行 14/14，含 3.2 秒慢初始化、挂起触发 startup_limit、插件、worker 与请求期限。其余三文件含 resident、清理与预热均通过。 |
| 漏项与非法组合 | 实施者注入反例，/root/review 复核 | pass | baseline-inspector.log、baseline-sync.log 原实现容许误用。negative-final.log 和 pair-negative.log 记录 TS2322/2353 拦初始化错误原因和静默参数，TS2345 拦非法关闭码、错误名与状态错配，TS1360/2741 拦 Web 和 PA 漏项。invalid-pair.log 将 403 改为普通 retry，分类断言如期失败。未拦绕过声明直接使用底层 socket 或通用 fail 的新路径。 |
| 生成与架构 | 实施者自检，/root/review 核对 | pass | pnpm typecheck、前端 tsc -b、pnpm check:client-contracts、pnpm check:ios-runtime、pnpm inventory:contracts 通过，54 条 HTTP 探测无未挂载项。pair-python.log 29/29，按 CI 指定 NANO_TEST_BASE_REF=origin/develop。首次缺少此变量误对比 main，旧大文件触发检查。 |
| 消费者保证 | change-code-review /root/review full + closure | no spec delta | 现有授权、所有线值与失败恢复不变。无新工具或模型语义、部署迁移、随包 Skill 或桌面系统操作。 |

## 关键场景复核

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| people/Web | retained | src/IM/frontend/src/features/people/people-directory-page.test.tsx | im-chat-http.ts 仅重导出关闭码，联系人查询和名片未变。独立核对分页、跨页搜索与撤权，people.log 7/7。 |
| people/iOS | retained | src/IM/ios/UITests/LocalFirstLaunchUITests.swift | 关闭分类不影响 People API 和个人主页。独立核对 testTeamSearchCreationAndPreferences 搜 Taylor、点选结果和查看主页。原生旅程由 PR CI 运行。 |

## Findings 与关闭

F1（中，已关闭）。首版忽略 work-records.ts 的两个 404 scope_not_allowed 发出点。独立 Fastify 请求在 404.log 证明父会话缺失可触发。e4316b56f 按 status 与 detail 声明，404 显式重试，仅 403 进入原宽限判断，解码 400 也接入统一入口。审查者复跑 404-closure.log，两条路径 HTTP 状态和动作不同，游标都为零，无存活问题。

实施自检另修复 close(1008) 多传 undefined，保留原撤权断言。新增 Web 测试初版误判静默期，改验首秒不打扰及按时重连。原始 e2e-first.log、web-first.log 保留。

## 流程收口

- 重要目标和关键设计覆盖：M1 全部覆盖，编译负例与运行行为分别核对。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对：no spec delta
- 版本变化后保留依据：补丁仅涉及 WorkSync 及其原生生成验证包，复跑上传、类型、契约和 inventory。用户流与 Inspector 证据沿用。
- 关键旅程录屏：内部分类重构无新交互，不适用。
- 测试资源回收：隔离服务和子进程由 fixture 关闭。保留审查日志和 PR 工作区供维护者复核，合入后由接手者回收。
- 交付范围：仅 develop 草稿 PR。远端 CI 另查，未合入或部署。
