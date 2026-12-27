# bugfix-1044-channels-and-external-delivery-resilience: Review

## 范围与版本

- 本次问题与需求/设计位置：`docs/changes/archive/bugfix-1044-channels-and-external-delivery-resilience/fix.md`
- 实际 `executed_base` / `validated_at`：`04a90a67da432541866cde2e14cd3817442bce2d` / `67bdbd0c1e11efd7f9bf012ad0e2421a16c7e29e`
- 最终 `effective_base` / `effective_through` 与保留依据：`a8b1ead526c727ee32724851ff51c539e6d8c525` / `67bdbd0c1e11efd7f9bf012ad0e2421a16c7e29e`（受审提交之后合入 `origin/develop@a8b1ead52` 同步 `refactor-1057` 统一外部媒体暂存基线，并在 `ExternalChannels.flush()` 末尾补回首个瞬时镜像错误的延迟重抛以兼容 `recover()` 调用方契约，经 `external-ingress.test.ts`、`external-media-staging.test.ts` 与 `external.test.ts` 回归补验通过）
- 整体结论：`Approved`

## 审查结果

| 审查项 | 能力、执行者与模式 | 判断 | 证据与说明 |
|---|---|---|---|
| `PA-5` 飞书 `@Bot` 控制命令识别、IM `/stop` 尾随自提及与可见正文保真 | `change-code-review`（`audit-verifier`，独立审查，full） | `pass` | 受审版本 `67bdbd0c1e11efd7f9bf012ad0e2421a16c7e29e`：`feishu.ts`、`external.ts`、`attention.ts` 基于已验证 `bot_mentions` 识别 `@Bot /stop`、`/stop @Bot`、`@Bot /new`、`@Bot /compact` 与 IM `/stop <mention/>`，保持 `message.content` 原文不变并拒绝前缀碰撞与未提及纯文本伪造；`session-controls.test.ts` 与 `feishu.test.ts` 通过 |
| `PA-6` & `PA-13a` `flush()` 逐行镜像故障隔离、`imageMeta()` 无 BLOB 查询与 `external:out:%` 暂存回收 | `change-code-review`（`audit-verifier`，独立审查，full） | `pass` | `external.ts` 与 `external-store.ts` 对确定性 4xx 写入 `mirror_failed` 且保持 `inbound.mirror = NULL`，保留瞬时错误重试；`imageMeta()` 消除重复大体积 BLOB 拷贝，并在平台发送终态且 IM 影子 `message_completed` 确认后删除 `external:out:%`（保留入站 `external:<agent>:%`）；`external.test.ts` 通过 |
| `PA-7` & `CHAN-1..3` 飞书内联图文保序、审批状态本地化、微信确认宽限期与飞书/密钥边界防护 | `change-code-review`（`audit-verifier`，独立审查，full） | `pass` | 飞书出站保留内联 `data:image/` 交由函数式 `renderFeishuImages()` 原位渲染（跳过代码块）且同步 IM 影子附件，审批卡本地化为 `已允许`/`已拒绝`；微信扫码 `confirmed` 60s 幂等读取并按期擦除 `binding`；飞书图片流 20 MiB/30s 中止与空 `post` 守卫、`ChannelKey.load()` 并发单飞与 `.tmp` 清理单测全部通过 |
| 架构依赖边界与契约一致性（corrected-delta） | `change-code-review`（`audit-verifier`，独立审查，full） | `no spec delta` | `test_runtime_dependency_contract.py`、`test_test_naming_and_size_contract.py`（18 passed）、`docs_check.py` 与 `check_platform_parity.py` 全部通过，行为与现有外部渠道规范对齐 |

## Findings 与关闭

无存活 findings（0 CRITICAL, 0 WARNING）。

## 流程收口

- 重要目标和关键设计覆盖：`PA-5`、`PA-6`、`PA-7`、`PA-13a`、`CHAN-1`、`CHAN-2`、`CHAN-3` 七项修复及各自不变量均已由单元测试、类型检查与独立代码审查核实通过。
- 开放问题：无
- 最终 delta 校对：`no spec delta`（修复使实现对齐 `docs/specs/gateway/external-channels.md` 与 `docs/specs/gateway/routing-delivery.md` 既有行为定义）。
- 版本变化后保留 / 补验的判断与依据：受审版本 `67bdbd0c1e11efd7f9bf012ad0e2421a16c7e29e` 后合入 `origin/develop@a8b1ead52`（含已合入的 `refactor-1057` 统一外部媒体暂存），并修正 `PA-6` `ExternalChannels.flush()` 在不阻塞同轮健康消息的前提下于末尾重抛首个瞬时 `mirrorInput` 异常，补跑 `apps/im-server/tests/external-ingress.test.ts`、`packages/personal-assistant/tests/external-media-staging.test.ts`、`packages/personal-assistant/tests/external.test.ts` 及 `@nano/channels` 全量单测与门禁全部通过，原独立审查结论与增量补验均有效。
- 关键旅程录屏：不适用（纯 Node 后端渠道适配、外部投递与本地 SQLite 存储修复，无客户端界面交互变更）。
- 测试资源回收结果：单测临时目录均已回收，无驻留后台测试进程；worktree `.worktrees/bugfix-1044-channels-and-external-delivery-resilience` 按流程保留至 PR 合入后清理。
- 交付范围与剩余事项：本变更单元全部范围已完成收口，无遗留事项。
