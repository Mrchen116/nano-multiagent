# bugfix-1249-pa-create-btn-css-scope: Review

## 范围与版本

- 本次问题与需求/设计位置：`docs/changes/archive/bugfix-1249-pa-create-btn-css-scope/fix.md`
- 实际 `executed_base` / `validated_at`：`f844a4bf5a4847eaeb7315fa507aae1f8afa999f` / `6d2397a2f5f9a22a08d5087714108c560544fe3b`（首轮全量审查）与 `ccb53c3092720e775ff05b22ec202d063bf4ee4e`（增量全仓治本与防回归门禁复审）
- 最终 `effective_base` / `effective_through` 与保留依据：`dd7177abd8135269e142ee0847be7003ee962926` / `ccb53c3092720e775ff05b22ec202d063bf4ee4e`（上游 `dd7177abd` 仅改纯文档 `docs/development/journey-recording.md`，不影响前端代码；首轮前端体验截图审查结论保留有效，增量改动已完成独立 `patch` + `closure` 复审，最终归档更新仅改 `{fix,review}.md`）
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| `.im-settings-action` 盒模型、排版、主色变体与焦点态是否彻底脱离 `.im-agent-settings` 依赖自洽，且未引发特异性倒挂或现有消费方回归；L159 收窄是否互不误伤；回归测试是否有效 | `change-code-review` / 独立子代理 `f3e69593-776c-4aa4-a441-a6f46d5fb34d`（full，版本 `6d2397a2f`） | retained | 核对 `agent-settings.css:14-23,164-165,187-188,511-520` 及全仓 15 个 `.im-settings-action` 消费方与 `agent-create.css` / `agent-details.css` 特异性层级无回归；独立复跑 `agents-rail-desktop.test.tsx` 与 `agents-list-page.test.tsx`（12/12 通过）与 `tsc --noEmit`（通过）。后续 `ccb53c309` 仅在同文件 L125 调整 `.im-feature-checkbox`，未触及 `.im-settings-action` 或 L164，原结论保留有效。 |
| 桌面左侧栏「创建个人助手」按钮修复前后真实渲染是否视觉协调、留白与字号层级合理、与列表页一致且键盘焦点环清晰 | `frontend-experience-review` / 独立子代理 `f3e69593-776c-4aa4-a441-a6f46d5fb34d`（实施模式，版本 `6d2397a2f`） | retained | 独立查验 6 张真实 Chromium 截图与 2 份原始 `getComputedStyle` JSON：按钮由 `padding: 0px / 16px / 26px / outline: none` 修复为 `padding: 5px 11px / 13px / 32px / 2px solid outline`，与列表页 16 项计算样式完全一致，整栏比例协调。后续增量未修改该按钮样式，原画面观察结论保留有效。 |
| 全仓存量同类问题 `.desktop-proxy-inline-btn` 与 `.im-feature-checkbox` 治本修复正确性及特异性无回归；全仓 CSS 作用域静态防回归门禁（`css-scope-contract.test.ts`）是否有效、无绕过漏洞且接入 CI | `change-code-review` / 独立子代理 `dfde55c1-1bc8-4c1c-bac2-4b27c5ab7d52`（patch + closure，版本 `ccb53c309`） | pass | 核实 `desktop-proxy-fields.css` 在 `DesktopNetworkProxyDialog` / `ModelProxyDialog`（`onboarding-proxy` 与 `model-services`）/ `DesktopProxyFields` 全宿主及 `agent-settings.css:125` 在 `agent-detail-page.tsx` / `agent-behavior-fields.tsx` / `agent-details.css` 全宿主下特异性无冲突；实跑 `npx vitest run src/styles/css-scope-contract.test.ts`（6/6 通过），核实 `npm test` 与 CI `Frontend checks` 实际收集；只读全仓反向探针证实旧版 `agent-settings.css` 与 `desktop-proxy-fields.css`（含混合 `:focus-visible` 变体）均可被稳定拦截。限制：未另起真实浏览器截图核查 `agent-detail-page.tsx:423,2535` 复选框视觉画面。 |

## Findings 与关闭

本轮增量审查（版本 `ed4d1cd00`）曾提出 4 项 findings，均已在 `ccb53c309` 修复并由独立审查者 `dfde55c1-1bc8-4c1c-bac2-4b27c5ab7d52` 复审关闭：

- **F1（high / CONFIRMED → closed）**：`css-scope-contract.test.ts` 原将 `:focus-visible` 等裸伪类写入 `bareProps` 导致绕过 Rule 1/2。修复：`isBareBaseClassSelector` 仅接受非伪类基础单类选择器，`isSelfContainedBare` 排除纯 `outline*` 声明，并补反向挑战测试；复审经单测与只读探针确认关闭（`ccb53c309`）。
- **F2（high / CONFIRMED → closed）**：`extractRelativeImports` 原正则跨语句吞并外部 import 导致 18 处虚假 Wrapper 继承。修复：改用单条 ES import 语法边界匹配并取本地绑定名，补反向测试，且暴露并顺手修复了 `.im-feature-checkbox` 真存量缺陷；复审确认关闭（`ccb53c309`）。
- **F3（medium / CONFIRMED → closed）**：原宽泛 `TAILWIND_UTILITY_RE` 误过滤 `group-settings-*` 等项目自定义类。修复：改为以项目 CSS 真实声明为准，仅用严格锚定的 `TAILWIND_TEXT_UTILITY_RE` 排除字号工具类，并补 `group-custom-btn` 反向测试；复审确认关闭（`ccb53c309`）。
- **F4（low / CONFIRMED → closed）**：多祖先选择器原降级为 OR 语义且 Rule 1 注释与实现不一致。修复：`ancestorGroups` 保持段内 OR / 段间 AND 并沿宿主链累加祖先集合，同步更新注释并补测试；复审确认关闭（`ccb53c309`）。

当前无存活 findings。

## 流程收口

- 重要目标和关键设计覆盖：已治本解除 `.im-settings-action`、`.desktop-proxy-inline-btn` 与 `.im-feature-checkbox` 对外层祖先作用域的隐式依赖，修复桌面侧栏「创建个人助手」按钮样式与键盘焦点环，并在前端测试与 CI 建立了全仓 CSS 作用域契约静态防回归门禁。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：no spec delta
- 版本变化后保留 / 补验的判断与依据：首轮受审版本 `6d2397a2f` 的按钮代码与 Chromium 截图结论保留有效；增量提交 `ed4d1cd00..ccb53c309` 已通过独立审查者 `dfde55c1-1bc8-4c1c-bac2-4b27c5ab7d52` 完整 patch + closure 复审并获 `Approved`；随后为满足新增测试文件 400 行上限将分析器纯函数等价拆至 `src/IM/frontend/src/test/css-scope-audit.ts` 并通过 `vitest`、`tsc -b`、`check_source_size.py` 与 `test_test_naming_and_size_contract.py` 校验，原审查结论保留有效。
- 关键旅程录屏（适用时）：不适用：本次仅修复静态控件 CSS 作用域与焦点环缺陷并增加静态防回归测试，不涉及多步流程或跨页面状态流转，核心桌面侧栏按钮已以真实 Chromium 前后截图与计算样式 JSON 对照验收。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：截图采集脚本退出时已自动关闭隔离 Vite 进程与 Chromium，无残留后台进程或临时文件；开发 worktree 按规则在 PR 合入前保留供审查。
- 交付范围与剩余事项：推送更新至 PR #1043（`unit/bugfix-1249-pa-create-btn-css-scope` → `develop`），更新 PR 描述并等待远端 CI 全部通过后交维护者合入。
