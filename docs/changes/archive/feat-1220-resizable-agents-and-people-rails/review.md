# feat-1220: 智能体页与同事页左侧列表支持左右拖拽调宽 — 审查记录

## 范围与版本

- **Unit**: `feat-1220-resizable-agents-and-people-rails`
- **Branch**: `unit/feat-1220-resizable-agents-and-people-rails`
- **executed_base**: `bcd209d06c314774561b15e6751bc79a53a05e3d` (`origin/develop`)
- **validated_at**: `1d966abb64fa02fbee6903c6a1d699495f950486`
- **effective_through**: `1d966abb64fa02fbee6903c6a1d699495f950486`（纯归档移动与补充本审查报告，不改变任何产品代码与契约内容）
- **独立审查执行者**: 组 1 合并独立审查者（`change-code-review` + `frontend-experience-review`，subagent `581fdf08-b2e9-4777-8276-46c417065fd3`）
- **整体结论**: `Approved`（0 CRITICAL / 0 WARNING）

## 审查结果

| 审查项 / Scenario | 能力 | 判断 | 决定性证据与说明 |
|---|---|---|---|
| 共享原语与双页实现正确性、监听/存储边界与无越界改动 | `change-code-review` | pass | 核实 `use-resizable-pane-width.ts`（320 行）、`resizable-pane-splitter.tsx`（76 行）、`agents-rail-desktop.tsx`、`people-directory-page.tsx` 及 CSS/i18n；无 `hooks/` 反向依赖 `features/chat/`；窄窗零位移点击、`pointercancel`、卸载与 `disabled=true` 均清理监听与 `body.im-pane-resizing` 且不覆写宽屏偏好；`body.im-pane-resizing iframe { pointer-events: none !important; }` 保护工作页轨迹 iframe；独立复跑 Vitest 17 条核心单测与 `npm --prefix src/IM/frontend run build` 全通过。 |
| 真实多视口视觉协调、拖拽手感、768px 窄窗排版与移动单栏 | `frontend-experience-review` | pass | 独立查阅全部 8 张真实 Chromium 截图及 12.9s 关键旅程录屏关键帧：智能体详情/工作/新建与同事页默认 280px 与聊天页 S1 节奏统一，1px 边线悬停/拖拽高亮 2px 主题紫、平滑无选字；拉宽至 350px/380px 后长名称完整展开；`768×840` 同事页通过 `@container (max-width: 480px)` 令 `Edit profile` 下移左对齐、长姓名自然折行零溢出；`390×844` 移动端全宽单栏无分隔线。 |
| 最终 Canonical Delta-Spec 校对（`web-chat-ux.md` + `spec.md`） | `change-code-review` | aligned | `docs/specs/im/web-chat-ux.md` 新增桌面智能体/同事左侧列表可拖拽调宽 Requirement 与 3 条 Scenario，`docs/specs/im/spec.md` 同步 `> 对齐: feat-1220`、`Covers` 摘要及 `Requirements` 计数 `72 → 73`（实际统计 `73 == 73`），与实现 100% 一致。 |
| Scenario 1：首次进入智能体详情与新建页呈现 280px 默认宽并可平滑拖拽调宽 | `change-code-review` + `frontend-experience-review` | pass | `agents-rail-desktop.test.tsx` + `use-resizable-pane-width.test.tsx`；Chromium 1280×840 实测默认 280px → 拖拽 350px 零溢出无选字；新建页 280px。 |
| Scenario 2：双击复位、键盘微调与跨刷新及页内切换持久化 | `change-code-review` + `frontend-experience-review` | pass | Chromium 1280×840 实测详情 350px → 切 `?view=work` 保持 350px 且跨沙箱 iframe 拖至 240px → 他人公开助手保持 240px → 双击复位 280px → 键盘 `ArrowRight`=296 / `Shift+ArrowRight`=344 / `Home`=280 → 新建页保持 280px。 |
| Scenario 3：桌面端同事页默认 280px 并支持拖拽调宽、复位与持久化 | `change-code-review` + `frontend-experience-review` | pass | `people-directory-page.test.tsx`；Chromium 1280×840 实测 `/people/u-self` 默认 280px → 拖至 380px → 刷新保持 380px → 双击复位 280px。 |
| Scenario 4：移动窄屏同事页保持原有单栏交互 | `change-code-review` + `frontend-experience-review` | pass | `people-directory-page.test.tsx`（390px 0 分隔线、无内联宽）；Chromium 390×844 实测全宽 390px、0 分隔线、零溢出、底部导航正常。 |
| Scenario 5：窄窗临时保护右侧主区并在拉宽后还原用户偏好 | `change-code-review` + `frontend-experience-review` | pass | `use-resizable-pane-width.test.tsx`；Chromium 实测同事页保存 380px 后缩至 768×840 收敛至 339px（单击不覆写 380px），拉宽至 1280×840 恢复 380px；智能体页 1024×768 380px 零溢出，900×768 侧栏与分隔线同步隐藏。 |
| Scenario 6：智能体页、同事页与聊天页的列表宽度偏好互不干扰 | `change-code-review` + `frontend-experience-review` | pass | 三页使用独立 `localStorage` 键（`crewden:workspace-layout:v1` / `crewden:pane-width:agents-rail:v1` / `crewden:pane-width:people-sidebar:v1`），单测与 Chromium 实测交叉操作互不覆盖。 |

## 关键场景复核

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| people/iOS | retained | src/IM/ios/UITests/LocalFirstLaunchUITests.swift | 仅调整桌面双栏左侧同事列表分隔线拖拽与默认宽，零改动原生 iOS 与后端/共享契约；原生单栏仍按姓名搜索并打开同事主页，已逐行核对 testTeamSearchCreationAndPreferences |

## 桌面原生验收表

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
|---|---|---|---|---|---|---|
| 快捷键 | macOS WKWebView | 不涉及 | — | — | — | `agents-rail-desktop.tsx` 仅因外层包入 Fragment 导致既有 `<Link>` 修饰键判断行（`ctrlKey/metaKey`）缩进重排误命中检测；本单未新增或修改任何桌面系统快捷键，分隔线仅支持聚焦后的标准方向键与 `Home` |
| 快捷键 | Windows WebView2 | 不涉及 | — | — | — | 同上，仅因既有行缩进重排误命中，未改变任何 Windows 桌面快捷键行为 |

## 发现与非阻塞透明备注

- 阻塞问题：无。
- 非阻塞备注：Work 页实测在 `Records` 态挂载同款 `sandbox="allow-scripts"` iframe 验证了 `body.im-pane-resizing iframe { pointer-events: none !important; }` 全局生效与跨 iframe 拖拽，与 `.im-native-trajectory iframe` 规则完全一致；录屏覆盖 `1280×840` 连续拖拽/切换/刷新/双击复位流程，新建页与 `768×840`/`390×844` 由同轮多视口 Chromium 截图与断言覆盖。

## 流程收口

- **Gate 2 设计审查**: `Approved`（Round 2，0 CRITICAL / 0 WARNING）
- **交付审查结论**: `Approved`
- **开放问题**: 无
- **关键旅程录屏**: 已基于 `1d966abb64fa02fbee6903c6a1d699495f950486` 在本机录制并自看确认，保存于 `~/.cache/nano-evidence/journeys/feat-1220-resizable-agents-and-people-rails/01-agents-and-people-resizable-rails.mp4`（`1280×840`，`12.9s`，附同目录 `README.md` 与关键帧总览，不入仓）。
- **验证证据摘要**: 前端定向与扩展单测 6 个文件 34/34 通过（独立复跑核心 4 个文件 17/17 通过）；`npm --prefix src/IM/frontend run build` 通过；真实 Chromium 5 组视口（`1280×840`、`1024×768`、`900×768`、`768×840`、`390×844`）断言与截图全绿。
