# bugfix-933: Review

## 范围与版本

- 整体结论：Approved。
- executed_base: e1ec00169；effective_base: 5753a1ff1。
- validated_at: 147fb8cb2594078171ee8e84bc78b8fbff7778bf。
- 最终范围：ACP 探测、IM/Relay 请求期限、开箱恢复交互及两份 canonical spec；后续仅文档归档，不改变产品树。

## Round 1

- 独立执行者：review_acp_recovery（gpt-6.2-astra high），change-code-review + frontend-experience-review。
- executed_base: e1ec00169；validated_at: 6b50b7649b4f42b401991db2762849ba833be1c1。
- Verdict: Changes Requested。
- R1-1 / P1 / CONFIRMED：探测请求延长计时却未携带deadline_at，超过10s回包关联丢失；HTTP route仍20s，真实保存/刷新失败。证据为独立浏览器请求与服务日志中的 unsupported_message_type。
- R1-2 / P2 / CONFIRMED：刷新失败后编辑恢复成功仍残留旧红色错误；截图 output/playwright/review-recovered.png。
- 其他观察：失败原因与恢复入口清晰，选择保护、保存等待状态、编辑参数、草稿与绑定保留通过；未创建Agent或调用模型。Windows CodeAgentCLI本体未实测。

### Author resolutions

R1-1 已统一RPC/route等待预算并给探测请求传递deadline_at；补发帧与35s HTTP路由回归。R1-2 已在编辑保存成功后清理旧刷新错误，补失败→编辑恢复测试。待冻结后定向独立复验。

## Round 2

独立执行者 review_acp_recovery（gpt-6.2-astra high）在 147fb8cb2594078171ee8e84bc78b8fbff7778bf 对 R1 findings、实际 delta 与恢复页面执行 closure。

### Verdict

Approved；findings: []。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 慢请求关联与等待预算（R1-1） | change-code-review，review_acp_recovery，closure | pass | 请求携带60s deadline；真实12000ms保存HTTP200耗时12105ms；35000ms fixture在30042.8ms返回HTTP200且明确未就绪，Retry正常结束无504 |
| 旧错误清理（R1-2） | change-code-review + frontend-experience-review，review_acp_recovery，closure | pass | 仅注入一次refresh_cli网络失败，撤销后真实编辑8500ms恢复；红错消失且可继续 |
| 开箱自明性、视觉协调、恢复入口与草稿 | frontend-experience-review，review_acp_recovery，实测 | pass | 1280×900真实页面；失败原因、编辑/重试就地展示，等待状态明确，继续保留“慢启动恢复验证”与绑定 |
| 需求覆盖和最终契约 | change-code-review，review_acp_recovery，corrected-delta | aligned | 两份canonical delta与最终行为一致；未就绪不假冒可用、环境变量不被清空 |
| 原有模型默认、脱敏与零Token边界 | change-code-review，review_acp_recovery | retained | R1未失效结论及相关测试；未调用模型，不改变派工/认证实现 |

## 验证证据

- 最终相关后端9文件59 tests全部通过；前端onboarding与custom ACP共39 tests通过。
- 工作区递归构建、pnpm typecheck、最终IM类型检查、前端TypeScript/Vite构建及docs_check通过。
- 全量前端1682通过/9失败，未声明全绿；preview基线稳定复现cli-main-runtime.test.tsx同一开箱断言失败，其余6个失败文件在当前重跑35 tests全部通过。原始日志保留，未扩大修复范围。
- 独立原始产物：output/playwright/closure-933.webm、closure-933-timeout.png、closure-933-recovered.png；/tmp/bugfix-933-closure-final-requests.txt、/tmp/bugfix-933-closure-timeout-response.txt。
- 持久交付副本：~/.cache/nano-evidence/journeys/bugfix-933-acp-onboarding-recovery/。该目录不随worktree清理。

## 流程收口

- 重要目标和关键设计覆盖：已覆盖；R1-1、R1-2由独立复验关闭。
- 开放问题 / pending / inconclusive：无。
- 最终 delta 校对：aligned。
- 版本变化后保留依据：preview 5753a1ff1合入无冲突；最终147fb8cb2重新实测并通过，后续仅元数据与归档。
- 关键旅程录屏：最终02-acp-recovery-final.mp4为147fb8cb2连续原速录制，含实际等待与操作停顿；未录修前页面，修前由基线失败回归证据记录。
- 测试资源回收：两轮独立浏览器和作者浏览器已关闭；e2e-down已停止本任务IM/Node，临时基线worktree已移除；开发worktree保留供用户试用和后续集成。
- 交付范围：preview派生修复分支；不自动合并或部署。Windows CodeAgentCLI本体、原生WebView与真实模型回复未实测，保持明确边界。
