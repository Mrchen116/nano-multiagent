# bugfix-1095 Windows 发布更新测试审查

## 范围与版本

- 依据 [incident](incident.md) 与 [design](design.md) 的 M1，核对发布、下载、进程切换及回滚。只修改三个测试和两个测试辅助文件。
- executed_base: `2e93250814f7647ff0500e0afd9cf27f99cd66ff`。
- validated_at: `bf11b5e22beef8d8d6e5b666b80932a35e5f86bc`。Windows 验证提交 `5b3a5731fd1c87c23e4d0e9a6171fdebec82ba4e` 至此仅删除临时工作流，测试与产品源码无差异。基线同步后无上游增量。
- 整体结论为 Approved。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 原 12 项是否真的执行 | change-code-review 独立审查者 review，full | pass | [原运行](https://github.com/Mrchen116/nano-multiagent/actions/runs/51091637783) 的 157762927021、157762927076 与 [Windows 2025 定向运行](https://github.com/Mrchen116/nano-multiagent/actions/runs/51099980003/job/157792250465) 逐名比对，发布 9、安装 1、切换 2 均通过。三文件报告 29 通过，3 个既有 macOS 专属用例在 Windows 直接返回，实际执行 26。 |
| 命令隔离与拒绝路径 | change-code-review 独立审查者 review，源码与进程验证 | pass | 发布缺 gh、安装缺 curl 均要求明确缺失原因。发布核对匿名 HTTPS 参数、同一字节与签名模式、拒绝重复和错误摘要，保留旧清单。安装使用真实归档解包与原摘要、元数据和私有 pnpm 路径，错误 URL 和 SHA 仍拒绝。 |
| 进程与状态边界 | change-code-review 独立审查者 review，原生日志与本机复测 | pass | Windows 使用真实 GatewayHost serve、控制管道、出生时间、交接和独立 worker。断言旧 PID 消失、替换 PID 与摘要、活动指针和切换记录清理、失败回滚。只模拟外部 bootstrap 准备与 IM 注册现场，不覆盖真实安装器或生产发布。 |
| 三文件回归和反例 | 实施者自验，独立审查者复测 | pass | Node 24.22.1 执行 pnpm exec vitest run apps/node/tests/node-release.test.ts apps/node/tests/node-updater.test.ts apps/node/tests/update-process.test.ts --reporter=verbose。macOS 29/29，独立复测排除 3 个未变 Mac 专属项后 26/26。额外反向修改下载参数为 HTTP 重定向或注入凭据，均拒绝且未落文件，合法对照字节一致。 |
| 现有公开行为与契约 | change-code-review 独立审查者 review，最终校对 | no spec delta | service-lifecycle.md 要求的版本、校验及恢复行为不变。生产 curl、进程代码、生成契约、平台选路与长期工作流未改。 |
| 架构、命名、生成契约 | 实施者自验 | pass | pnpm check:client-contracts、pnpm inventory:contracts 通过，54 个具体 IM 请求零未挂载。runtime dependency 与 test naming/size 两组共 18 通过。 |

## Findings 与关闭

无存活 findings。独立审查者初次加用的 macOS sandbox 禁止 /bin/ps 读取进程出生时间，导致 3 项失败。单独复核系统拒绝后，清理该轮实例，在干净环境保留测试命令隔离并恢复身份查询，复测 26 项全部通过。未调整任何业务断言或超时。

## 流程收口

- 重要目标和关键设计覆盖：M1 两条场景由上述同名测试及真实进程验证覆盖。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对：no spec delta
- 版本变化后保留 / 补验的判断与依据：后续仅归档文档，测试证据保留。
- 关键旅程录屏：不适用，仅测试基础设施变更。
- 测试资源回收结果：临时测试进程与目录已回收，临时工作流已删除，PR 工作区按约定保留。
- 交付范围与剩余事项：仅此 12 项。未重跑 Windows 全量六片，其他 264 项由相应专项负责。
