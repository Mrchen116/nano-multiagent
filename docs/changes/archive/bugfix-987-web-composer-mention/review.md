# bugfix-987-web-composer-mention: Review

## 范围与版本

- 本次问题与需求/设计位置：`incident.md`（13 条用户可观察 Scenario）、`design.md`（Gate 2 Round 2 Approved）、`specs/im/web-chat-ux.md`
- 实际 `executed_base` / `validated_at`：`origin/develop` (`303b7ace4`) / `e438fdcb9`（首轮实现 `72ff9aff4`，修复代码审查 `F1`/`F2` 后提交 `e438fdcb9`）
- 最终 `effective_base` / `effective_through` 与保留依据：`origin/develop` (`303b7ace4`) / `e438fdcb9`（增量 `72ff9aff4..e438fdcb9` 仅修复纯函数 `composer-mentions.ts` 的紧邻 `@` 前插 `prefixCap` 与含 `@` 显示名边界及对应回归测试，无组件布局/视觉/协议变更；组 1 已在 `e438fdcb9` 独立复验闭环，组 2 真实浏览器桌面/话题/移动端视觉与交互实测证据未失效予以保留）
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 代码实现正确性、13 条 Scenario 覆盖、Gate 2 收口项（受控光标同步、空态按键分流、左右边界、移动端换行保留、排除 `selfUserId`、单向依赖）与回归测试 | `change-code-review`（独立 subagent `0fc4e227-965b-4ca9-86da-d8451365ff75`，R1 `full` @ `72ff9aff4` → R2 `patch` / `closure` @ `e438fdcb9`） | `pass` | R1 检出 `F1`（阻塞）与 `F2`（非阻塞）；修复提交 `e438fdcb9` 经独立复验关闭全部 2 项 finding，5 个相关测试文件 163/163 通过（全量前端 197 文件 Vitest + `tsc -b && vite build` 通过），`check_platform_parity.py` 与 `docs-check` 全绿 |
| 最终 delta-spec（`specs/im/web-chat-ux.md`）与 canonical spec（`docs/specs/im/web-chat-ux.md`）一致性校对 | `change-code-review`（独立 subagent `0fc4e227-965b-4ca9-86da-d8451365ff75`，R2 `corrected-delta` @ `e438fdcb9`） | `aligned` | 核对移动端换行、会话隔离恢复、快捷 `@`、可读副标题、长草稿对齐与话题复用条款无冲突、无重复归属，`F1` 闭环后实现与 delta-spec 完全一致 |
| Web 真实浏览器交互体验审查（桌面 `1440×900` 主聊天框/话题回复框与移动端 `390×844` 视口：自明性、真高亮与像素对齐、滚动同步与无遮挡） | `frontend-experience-review`（独立 subagent `38dbb4c9-9ca6-4b59-9676-bfbaa63c99e1`，独立实测 @ `72ff9aff4`；`e438fdcb9` 保留） | `retained` | 独立 Chromium 实测活栈 `http://127.0.0.1:64048` 并肉眼检查 24 张截图（`01`~`24`，无重影/错位/溢出、0 `pageerror`、0 登录后 console 错误）；`72ff9aff4..e438fdcb9` 无样式/组件结构改动，体验结论有效保留 |
| Web 真实产品旅程端到端验收（主框/话题框先写字中间及开头补 `@`、中文/全角 `＠`、邮箱/私聊非触发、带空格高亮、整块退格、前缀包含与同名重排持久化 XML、排除本人/子串/username/`agent_id` 搜索、方向键滚动、`Tab`/`Enter`/`Shift+Enter`/IME、关闭态与跨群重置、空群发送） | `product-journey-review`（独立 subagent `38dbb4c9-9ca6-4b59-9676-bfbaa63c99e1`，独立实测 @ `72ff9aff4`；`e438fdcb9` 保留） | `retained` | 活栈实测全部 13 条 Scenario 通过并核验服务端持久化 `<mention/>` XML 与气泡 `data-target-id`；`72ff9aff4..e438fdcb9` 仅修复紧邻 `@` 前插纯函数边界并已补齐 `<ChatComposer>` 端到端单测，既有真实旅程证据有效保留 |

## Findings 与关闭

- **`F1`**（`composer-mentions.ts:174-183`，`HIGH` / `CONFIRMED`）：`reconcileDraftMentions` 插入场景 `prefixCap` 未扣除正 `delta`，在已有 `@Al` 正前方紧贴输入 `@` 或粘贴 `@Bob ` 时吞掉原 `@` 导致旧绑定丢失。
  - **Resolution**：在 `e438fdcb9` 先算 `delta = nextText.length - prevText.length`，将 `prefixCap` 修正为 `Math.min(minLen, Math.max(0, Math.min(nextCursor, nextText.length) - Math.max(0, delta)))`，并补充纯函数与 `<ChatComposer>` 回归测试。
  - **独立关闭依据**：组 1 审查者（`0fc4e227-965b-4ca9-86da-d8451365ff75`）在 `e438fdcb9` 核对 diff 并独立运行 `composer-mentions.test.tsx`（14/14 通过），确认 `closed`。
- **`F2`**（`composer-mentions.ts:146`，`LOW` / `CONFIRMED`）：`matchMentionTrigger` 仅以 `span.start === start` 防重复触发，若显示名含 `@`（如 `@张@李`）时光标落在后段或右边界仍会误弹选择器。
  - **Resolution**：在 `e438fdcb9` 改为 `resolved.some((span) => cursor > span.start && cursor <= span.end)` 并补充 `@张@李 ` 回归用例。
  - **独立关闭依据**：组 1 审查者（`0fc4e227-965b-4ca9-86da-d8451365ff75`）在 `e438fdcb9` 核实确认 `closed`。
- **当前存活 Findings**：无。

## 流程收口

- 重要目标和关键设计覆盖：`incident.md` 13 条 Scenario、`design.md` 关键决策与 Gate 2 `R1-W1`~`R1-W5` / `R1-R1`~`R1-R3` 全部覆盖并验证通过。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：`aligned`；已归并至 `docs/specs/im/web-chat-ux.md` 并同步更新 `docs/specs/im/spec.md`（`Web Chat UX` Requirement 计数 `53 → 54`、`> 对齐: bugfix-987`）。
- 版本变化后保留 / 补验的判断与依据：`72ff9aff4 → e438fdcb9` 仅修改 `composer-mentions.ts`（6 行）与 `composer-mentions.test.tsx`（53 行），组 1 已对 `e438fdcb9` 完成独立复验并给出 `Approved` + `aligned`；组 2 真实浏览器视觉与交互结论不因该纯函数边界补丁失效，予以保留。
- 关键旅程录屏（适用时）：已录制 Web 桌面 `1440×900` 关键交互短录屏（约 29.7s）并保存至本机 `~/.cache/nano-evidence/journeys/bugfix-987-web-composer-mention/01-web-composer-mention.mp4`（对应版本 `72ff9aff4`，附 `README.md` 与 5 张关键帧截图，已自看确认；`e438fdcb9` 未改变所录画面与交互流）。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：已执行 `./scripts/e2e-down.sh` 停止本 worktree 全部隔离 IM/Gateway 进程并核实无残留活进程；按 PR 合入后清理规则，开发 worktree `/Users/czj/Repos/nano-multiagent/.worktrees/bugfix-987-web-composer-mention` 在 PR 审查期间保留，合入后回收。
- 交付范围与剩余事项：分支 `unit/bugfix-987-web-composer-mention` 已归档至 `docs/changes/archive/bugfix-987-web-composer-mention/`，推送远端并创建目标为 `develop` 的 PR 交由人审查合并（不自动 merge）。
