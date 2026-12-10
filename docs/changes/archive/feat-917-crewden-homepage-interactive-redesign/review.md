# feat-917-crewden-homepage-interactive-redesign: Review

## 范围与版本

- 本次问题与需求/设计位置：`docs/changes/archive/feat-917-crewden-homepage-interactive-redesign/spec.md`、`docs/changes/archive/feat-917-crewden-homepage-interactive-redesign/design.md`（As-built Design）、`docs/changes/archive/feat-917-crewden-homepage-interactive-redesign/deployment-prompt.md`、`docs/specs/im/auth-tenancy.md`
- 实际 `executed_base` / `validated_at`：`ca838e4be5894d36a556cd9fb79efb2f6491a9dd`（`origin/develop`） / `e153893d362c31cc3c36d3d74ee4c21bec1782a0`
- 最终 `effective_base` / `effective_through` 与保留依据：`ca838e4be5894d36a556cd9fb79efb2f6491a9dd` / `0f3b44c7227f7cb4f015baaad211a1ca68c7a288`（在 `e153893d3` 基础上仅经 `0f3b44c72` 将 `showcase-illustrations.tsx` 的卡通形象调用统一路由至 `avatar.tsx` 的 `AssistantIllustration`、为首屏 `<br>` 补充可读空格并同步更新 `first-use-entry.test.tsx` 旧首页标题断言，不改变任何用户可见视觉与契约，完整沿用审查结论）
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| `publicMedia` 双语契约扩展（`hero_zh`、`walkthrough_en`）、`apps/im-server/src/public-media.ts` 白名单及 `v4` 回退、`prepare_homepage_media.py` 与前端全 5 幕实现正确性及可访问性 | `change-code-review` · 独立审查 subagent（`ba8da5f4-718a-4e28-889a-8c2d95d33b93`）· 只读全量 diff + 3 轮 closure 复审 | `pass` | 独立核对 `ca838e4be..e153893d3` 全量 37 个文件变更；`F1`–`F5` 全部修复并复审关闭；`product-contracts`（73 tests）、`public-media.test.ts`（5 tests）、`IM/frontend`（7 files / 44 tests + `vite build`）、`pnpm check:client-contracts`、`pnpm check:ios-runtime`、`pytest` 契约测试（23 tests）与 `check_platform_parity.py` 全部通过 |
| 官网全 5 幕活泼触感视觉、无外框紫色眨眼桌面气泡标识、透明置顶顶栏融合、正面化「熟悉的 Agent + 复用已有 Coding Plan」互动展台、平实 FAQ 及中英双语品牌短片/体验片体验 | 用户亲自验收 + 隔离 `im-server` 双语端到端实测（`change-fast-close` 复用已有用户验收证据） | `retained` | 用户在挂载 4 支转码双语 MP4 的隔离 `im-server`（`127.0.0.1:18179/about`）上逐屏审阅并确认三处微调（FAQ 去防御腔与冗余副标题、顶栏置顶透明无缝融合首屏点阵、Tab 4 去零加价辩解腔聚焦熟悉的满血 CLI 与现有 Coding Plan）后明确验收通过（「OK，收尾吧，我觉得差不多」）；`F2`–`F4` 仅补齐键盘焦点与标题词槽双向状态同步，不改变已确认视觉与文案布局 |
| `docs/specs/im/auth-tenancy.md` 最终 canonical delta-spec 与 unit 文档（`spec.md`、`design.md`、`deployment-prompt.md`）一致性 | `change-code-review` · 独立审查 subagent（`ba8da5f4-718a-4e28-889a-8c2d95d33b93`）· `corrected-delta` 校对 | `aligned` | `docs/specs/im/auth-tenancy.md` 完整保留全部 5 个既有 `#### Scenario:` 锚点（含 `docs/specs/im/spec.md:15` 跨文档引用），行为描述与落地代码一致；`./scripts/docs-check`（256 Markdown / 75 routes）通过，`deployment-prompt.md` `方式 A` 已统一为 `--check-only` |

## Findings 与关闭

1. **`F1`（`high`，已关闭）— 分支基线落后 `origin/develop` 导致生成的 `NativeHTTPValidation.js` 覆盖上游契约**
   - **位置**：`src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`（旧基线 `8e67a1901`）
   - **触发条件与影响**：分支创建后 `origin/develop` 合入了 `feat-926`、`feat-925`、`refactor-924` 等 `product-contracts` 变更；在旧基线上运行 `generate-client-contracts.ts` 会使捆绑产物缺失上游新增契约。
   - **修复与独立关闭**：已将分支变基至最新 `origin/develop`（`ca838e4be5894d36a556cd9fb79efb2f6491a9dd`），重新构建 `packages/product-contracts` 并重新生成 `NativeHTTPValidation.js`，保留全部上游契约与 i18n 字段；独立 reviewer 在 Round 2（`b9f05eef6`）核实 `pnpm check:client-contracts`、`pnpm check:ios-runtime` 及 `test_client_contract_parity.py` 通过并关闭。
2. **`F2`（`medium`，已关闭）— `FeatureShowcase` Tab 栏左右方向键未同步移动 DOM 焦点**
   - **位置**：`src/IM/frontend/src/features/home/feature-showcase.tsx:66`
   - **触发条件与影响**：按 `ArrowRight`/`ArrowLeft` 仅更新 `activeTab` 状态而未调用新 Tab 按钮的 `.focus()`，连续第二次按键仍从原聚焦按钮计算索引。
   - **修复与独立关闭**：新增 `tabRefs` 并在 `ArrowRight`、`ArrowLeft`、`Home`、`End` 处理中调用 `tabRefs.current[nextIdx]?.focus()`，在 `feature-showcase.test.tsx` 补充连续按键与 `.toHaveFocus()` 断言；独立 reviewer 在 Round 2（`b9f05eef6`）核实关闭。
3. **`F3`（`medium`，已关闭）— 从首屏 `▶ 38s 品牌短片` 胶囊打开弹窗后关闭时焦点跳回第 5 幕触发器**
   - **位置**：`src/IM/frontend/src/features/home/showcase-videos.tsx:175`、`public-home-page.tsx:175,232`
   - **触发条件与影响**：Radix `Dialog.Content` 默认在关闭时将焦点归还给位于第 5 幕的 `Dialog.Trigger`（`hero-cinema-trigger`），导致从首屏胶囊打开并按 `Escape` 关闭后页面滚动到底部。
   - **修复与独立关闭**：在 `public-home-page.tsx` 记录 `heroOpener`（`'hero' | 'finale'`）并向 `BrandCinemaStage` 传入 `openerTestId`，通过 `onCloseAutoFocus` 将焦点精确归还给实际触发按钮（`hero-trailer-pill` 或 `hero-cinema-trigger`），在 `public-home-showcase.test.tsx` 补充双向 `.toHaveFocus()` 回归测试；独立 reviewer 在 Round 2（`b9f05eef6`）核实关闭。
4. **`F4`（`medium`，已关闭）— 首屏标题词槽与多机游乐场模式双向切换不同步及英文 `who.2` 语义偏差**
   - **位置**：`src/IM/frontend/src/features/home/hero-stage.tsx:63-75`、`src/IM/frontend/src/i18n/en.json:3222`
   - **触发条件与影响**：先点舞台 `个人多机` 再点标题词槽会空转一次，先点标题词槽到 `你的 3 台电脑` 再点舞台 `团队多机` 未复位词槽，且英文 `who.2`（`"every machine you own"`）与 `team` 模式语义不一致。
   - **修复与独立关闭**：在 `InteractiveHeroHeadline` 中通过同步 `resolvedWhoIdx` 与 `useEffect([mode])` 建立双向一致状态，并将 `en.json` `who.2` 更新为 `"remote teammates’ boxes"`（对齐中文 `"异地搭档的电脑"`），在 `public-home-showcase.test.tsx` 补充双向切换断言；独立 reviewer 在 Round 2（`b9f05eef6`）核实关闭。
5. **`F5`（`medium`，已关闭）— `deployment-prompt.md` 推荐方式 A 误用 `--check` 而非 `--check-only`**
   - **位置**：`docs/changes/feat-917-crewden-homepage-interactive-redesign/deployment-prompt.md:10,41`
   - **触发条件与影响**：从 `crewden-studio` GitHub Release `homepage-media-v2` 下载预转码 MP4 后若传 `--check`（而非 `--check-only`），`prepare_homepage_media.py` 会尝试从本地 `output/` 重新转码而非仅校验已下载文件。
   - **修复与独立关闭**：已将第 10 行与第 41 行修正为 `--check-only`；独立 reviewer 在 Round 3（`e153893d3`）核实增量 diff 仅含该两行修正并确认关闭。

当前无存活 findings（`0` surviving findings）。

## 流程收口

- 重要目标和关键设计覆盖：完整覆盖官网全 5 幕活泼卡通交互视觉、无外框 `-9deg` 紫色眨眼气泡标识、置顶透明无缝顶栏、正面化「熟悉的满血 CLI + 复用已有 Coding Plan」Tab 4、平实折叠 FAQ 以及中英双语 38 秒品牌短片与 88 秒多机研发体验片契约、白名单与回退机制。
- 开放问题：无
- 最终 delta 校对：`aligned`（`docs/specs/im/auth-tenancy.md`、`spec.md`、`design.md`、`deployment-prompt.md` 均经独立审查在 `e153893d3` 确认一致）
- 版本变化后保留 / 补验的判断与依据：`0f3b44c72` 仅修复 CI 全量前端单测中的 `assistant-portrait` 私有导出边界与 `first-use-entry.test.tsx` 预登录首页标题断言，`person-avatar-consistency.test.tsx`（10/10）与 `first-use-entry.test.tsx`（5/5）及 `tsc -b` 均已补验通过，保留全部独立审查与用户验收结论。
- 测试资源回收结果 / 例外保留项、owner 与回收触发：本地隔离验收启动的 `im-server`（`:18179`、`:4179`）与临时预览进程均已终止，临时媒体与运行数据目录已删除，无残留后台服务。
- 交付范围与剩余事项：主仓代码、双语封面、共享契约、单测、canonical 规范归并及归档 unit 通过 PR 提交至 `develop`；4 支双语 Web MP4 已发布至 `Mrchen116/crewden-studio` GitHub Release `homepage-media-v2`，生产环境升级后可按 `deployment-prompt.md` 同步媒体目录；开发 worktree 按仓库规范保留至 PR 合入后清理。
