# feat-1201: Gate 2 设计审查记录

## Round 1

- **审查提交**：`34ad99abbea6427a1edb8b7609f78b5827b7c0eb`
- **审查者**：Independent Design Reviewer (`e71fd19a-06d8-4523-bdf1-2267195790fc`)
- **结论**：`Changes Requested`（3 CRITICAL, 4 WARNING, 2 Recommendations）

### 问题与修订响应

- **`R1-C1`（CRITICAL）**：`recordVerifiedProbe()` 遗漏 `probeExecutables()` 刷新 `this.lastProbes`、`bumpCustomGeneration(runtime)` 防竞态及 `ready` vs `no_models` 的 `fresh` 语义区分。
  - **处置**：已修订 `design.md` 关键决策 #1，明确入口校验、前置 `ensureLoaded()` + `bumpCustomGeneration(runtime)`、`probeExecutables()` 刷新 `lastProbes`、`ready` (`fresh.add`) vs `no_models` (`fresh.delete`) 及脱敏字段映射。
- **`R1-C2`（CRITICAL）**：前端 422 `errorMessage` 粘滞、新建 Step 2 422 失败缺少存草稿入口、`OnboardingPage` 暴露原始 HTTP URL 调试串、前端 `isDisplayNameOnlyEdit` 需基于规范化字段。
  - **处置**：已修订 `design.md` 关键决策 #3 与 `M1` 范围，补齐 `onClearError`（接入 3 个调用点并在字段变更/`runProbe`/返回 Step 1 时清除）、`AcpTopBanners` Step 2 422 草稿兜底按钮、`onboarding-page.tsx` 使用 `getAgentConfigRequestDetail(err)` 及前端规范化比对口径。
- **`R1-C3`（CRITICAL）**：漏选 `product-journey-review` 与 `agent-context-review`，且未纳入内置 Skill `nano-node-management/SKILL.md` 同步。
  - **处置**：已修订 `design.md` 关键决策 #4 与审查安排，纳入 `packages/personal-assistant/assets/personal-skills/nano-node-management/SKILL.md` 同步并在 Gate 4 编组 1 补选 `product-journey-review`（`e2e-up.sh` 真实隔离栈）与 `agent-context-review`。
- **`R1-W1`（WARNING）**：`关键旅程录屏` 填「不录」与可见交互改动不相称。
  - **处置**：已改为 Gate 4 在 `e2e-up.sh` 隔离现场使用 Playwright 录制关键旅程片段并自看交付。
- **`R1-W2`（WARNING）**：`solo-bridge.ts:1472` 传 `env` 而非 `env_updates` 会在先探后写下导致带环境变量的 Solo ACP 克隆失败。
  - **处置**：已纳入 `design.md` 关键决策 #2 与 `M1` 范围，修正为 `env_updates`。
- **`R1-W3`（WARNING）**：30s 探活窗口内缺少并发写竞态防护与落盘前二次 `updating()` 检查。
  - **处置**：已在 `design.md` 关键决策 #1 补齐按 `runtimeId` 分桶串行队列、写盘前复检 `options.updating()` 及落盘后指纹比对回退 `refresh`。
- **`R1-W4`（WARNING）**：delta-spec 未显式收窄既有 Scenario 末条不可用态子句适用范围。
  - **处置**：已在 `design.md` delta-spec 显式收窄末条仅适用于 `skip_probe: true` 草稿与后续刷新/运行时探测。
- **`R1-R1` / `R1-R2`（Recommendations）**：已将 `creation/iOS` 保留复核项与离线引擎仅改名成功提示一并纳入 `design.md`。

## Round 2

- **审查提交**：`730517a81cd6884770b38c9759f6fa13d3a995c2`
- **审查者**：Independent Design Reviewer (`e71fd19a-06d8-4523-bdf1-2267195790fc`)
- **结论**：`Approved`（`0 CRITICAL, 0 WARNING`，所有 R1 发现均已关闭；采纳 `R2-R1` 建议让同 `runtimeId` 的 upsert 与 delete 共享分桶队列）
