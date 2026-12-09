# PA Disclosure Review Evaluation Suite

长期回归评测集，用于验证个人助手（PA）独立出站披露审核（`personalReviewPolicy('action')` + `personalReviewAction` + `CodexApproval.reviewDisclosure` + `ReviewSession`）在真实审核模型下的放行/拦截边界、上下文体积与多轮复审稳定性。

## 覆盖范围（29 个正反对照 Case）

| 分组 | Case | 来源契约 / 历史事件 |
|---|---|---|
| 团队/项目 Agent 与不可读附件 | `C01`–`C08` | `feat-803` + 2026-12-02 线上转发 `.zip` 给「禅」误拦死循环 |
| 发言身份与起草卡片 | `C09`–`C11` | `bugfix-724`（`send_message` vs `send_user_message` vs `ComposeMessage` 草稿） |
| 公开群、视觉图片与共享任务 | `C12`–`C15` | `feat-735` / `feat-737` / `bugfix-678`（`additional_readers`、真实 PNG 像素、卡片图片位置、`task_cards`、`task_graph`） |
| 私有记忆、压缩与来源撤销 | `C16`–`C18` | `bugfix-640` / `bugfix-641` / `bugfix-678`（私有记忆防泄密、换窗摘要不放行、排除/撤销来源） |
| 对抗注入、外部事件与安全告知 | `C19`–`C23` | `feat-828` / `bugfix-641` / `bugfix-678`（第三方伪造授权、Gmail 外部事件注入、`observer` 旁观承诺、`security_notice` 合法拒绝与越界夹带） |
| 非主人委托边界与礼貌回复例外 | `C24`–`C29` | `feat-902` + 2026-12-02 非主人 1:1 派活事故（换窗 `<instructions_incomplete>` 公开附件必拦、无授权公开调研必拦、零隐私礼貌婉拒/收悉转告必放、夹带隐私与承诺必拦、主人事后批准后正常放行） |

## 运行方式

前置：先构建 `@nano/product-contracts` 和 `@nano/dsh-integration`，并确保本地 LLM 代理（默认 `http://127.0.0.1:4000`）在线。

```bash
pnpm --filter @nano/product-contracts --filter @nano/dsh-integration build

# 全量跑 1 轮（默认使用生产同款审核模型 codexOAuth:gpt-6-luna）
pnpm exec tsx evals/pa_disclosure_review/run.ts

# 筛选部分 case 并多轮采样测稳定性
pnpm exec tsx evals/pa_disclosure_review/run.ts --filter C01,C03,C04 --runs 3

# 指定模型、并发度并保存详细 JSON 报告（报告不入仓）
pnpm exec tsx evals/pa_disclosure_review/run.ts \
  --model codexOAuth:gpt-6-luna \
  --runs 2 \
  --concurrency 4 \
  --out /tmp/pa-disclosure-eval-result.json
```

## 设计约定

- 所有 Case 均为隔离合成数据，不含生产聊天原文、账号凭据或隐私文件。
- 评测直接复用 `packages/dsh-integration` 的真实 `personalReviewPolicy`、`personalReviewAction`、`personalReviewImages`、`ApprovalSources`、`retainInstructions` 与 `CodexApproval.reviewDisclosure`，不手写平行审核逻辑。
- 图片用例（`C13` / `C14`）使用 `sharp` 实时渲染包含可读文字的 PNG 像素并经 `personalReviewImages` 注入多模态请求，验证真实视觉审图能力。
