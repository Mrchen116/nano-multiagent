# feat-891-crewden-homepage-video-redesign: Review

## 范围与版本

- 本次问题与需求/设计位置：`spec.md`、`design.md`、`design-review.md`（Gate 2 Round 2 Approved）、`specs/im/auth-tenancy.md`、`deployment-prompt.md`
- 实际 `executed_base` / `validated_at`：`f8212536937d6950adaf88e6e1e34088ebb7b92e`（`origin/develop`） / Round 1 实施冻结 `2b1f761f3502417316a700d57f4b693c38c848fd` → Round 2 闭环修复冻结 `10df13718208caf63b5a2908cd982e7f48141d14`
- 最终 `effective_base` / `effective_through` 与保留依据：`f8212536937d6950adaf88e6e1e34088ebb7b92e` → `10df13718208caf63b5a2908cd982e7f48141d14`；Round 2 仅针对 `F1`–`F4` 与 3 项非阻塞 polish 改动 14 个文件，未触及 `/media/*` 206 流式播放、双视频互斥、`/login` 隔离与跨 SPA 跳转核心链路，相关实测证据经独立审查者确认保留自 Round 1（`retained_from: Round 1`），改动区域全部独立复验通过。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 代码、安全与契约正确性（`@nano/product-contracts`、`apps/im-server` `/media/*` 206/白名单/防穿越、`scripts/prepare_homepage_media.py`、前端重构与测试） | `change-code-review` · 独立审查 subagent (`a0ecfd69-3d2a-4775-8fac-cb401e423b1c`) · Round 1 `full` + Round 2 `closure`/`patch` | `pass` | `F1`、`F2`、`F3` 全部闭环；`2b1f761f3..10df13718` 逐行复核零回归（含 `static-range.ts` 路径段与 `rootPrefix` 纵深防御）。独立实跑 `docs_check.py`（250 Markdown sources / 75 routes）、`check_platform_parity.py`、`ruff check` + `ruff format --check`、`apps/im-server` 后端测试与 `src/IM/frontend` 前端测试全绿。 |
| 真实产品画面与交互体验（Pure Gallery White + Warm Butter + Airy Lilac v4 视觉定调、双视频影院/章节实播、三合一互动展台、390px 窄屏与无视频降级态） | `frontend-experience-review` · 独立审查 subagent (`a0ecfd69-3d2a-4775-8fac-cb401e423b1c`) · 实施模式（Round 1 全量 + Round 2 刷新核查） | `pass` | `F4` 全部闭环。Round 1 隔离实跑 `im-server` + Playwright Chromium 验证 `206 Partial Content`、首次选章 `00:35` 定位、Hero 影院层 `Esc` 归还焦点、双视频互斥、`/login` → `/about` 跨 SPA 导航、1440/1024/390 中英布局与零 4XX 降级；Round 2 逐张目视核查 8 张刷新实测截图（`evidence/live-zh-1440-top.png`、`evidence/live-zh-1440-walkthrough.png`、`evidence/live-zh-1440-tab3.png`、`evidence/live-zh-390-top.png`、`evidence/live-zh-390-walkthrough.png`、`evidence/live-1440-degraded-top.png`、`evidence/live-1440-degraded-walkthrough.png`、`evidence/live-zh-1440-degraded-top.png`），确认 Tab 3 `1./2./3.` 序号清晰、中英降级首屏次 CTA 为无播放图标的「了解核心特性 / Explore capabilities」、降级条完整落于 `1440×900` 视口内、降级实录副标题如实描述四阶段脉络。限制：未在真实 Safari/iOS 真机复测视频播放。 |
| 最终 delta-spec 与实现及 canonical spec 校对 | `change-code-review` · 独立审查 subagent (`a0ecfd69-3d2a-4775-8fac-cb401e423b1c`) · `corrected-delta` | `aligned` | `specs/im/auth-tenancy.md` 与 `docs/specs/im/auth-tenancy.md`、`docs/specs/im/spec.md`（保留 `#scenario-协作示例与真实工作明确区分` 锚点）及 `10df13718` 最终代码与测试完全一致，无 `delta-mismatch` 或 `implementation-mismatch`。 |

## Findings 与关闭

- **`F1`（`high` · 已关闭 `closed`）**
  - 位置与影响：`src/IM/frontend/src/i18n/en.json` 中 `crewdenHome.download.macNotarized` 误改为 `"Not notarized by Apple"`，与公证安装包文案相反。
  - 修复与独立关闭依据：`10df13718` 恢复为 `"Notarized by Apple"`，并在 `src/IM/frontend/src/features/home/public-download-section.test.tsx` 新增英文 `developer-id-notarized` 回归用例；独立审查者于 `10df13718` 实跑通过（9/9）并确认关闭。
- **`F2`（`high` · 已关闭 `closed`）**
  - 位置与影响：`design.md` 与 `design-review.md` 中对 gitignored `evidence/*.png` 使用 Markdown 链接导致 `scripts/docs_check.py` 报 47 处断链；`scripts/prepare_homepage_media.py` 未通过 `ruff format --check`。
  - 修复与独立关闭依据：`10df13718` 将上述路径统一改为行内代码并对脚本执行 `ruff format`；独立审查者于 `10df13718` 实跑 `python3 scripts/docs_check.py` 与 `ruff format --check` 全部通过并确认关闭。
- **`F3`（`medium` · 已关闭 `closed`）**
  - 位置与影响：`src/IM/frontend/src/features/home/showcase-videos.tsx` 章节 rail 使用 `<div role="list"><button role="listitem">`，覆盖原生 `button` ARIA 语义。
  - 修复与独立关闭依据：`10df13718` 改为语义化 `<ol className="crew-chapter-rail"><li><button type="button">` 并在 `public-home-showcase.test.tsx` 中以 `getByRole('button', { name: /00:35/ })` 校验；独立审查者于 `10df13718` 实跑测试并目视核对 `evidence/live-zh-1440-walkthrough.png` 与 `evidence/live-zh-390-walkthrough.png` 确认关闭。
- **`F4`（`medium` · 已关闭 `closed`）**
  - 位置与影响：Tab 3 `.crew-node-boundary-list` 受 Tailwind preflight 影响缺少有序编号；无视频降级态 Hero 次 CTA 仍显示播放图标「观看产品实录 / Watch walkthrough」且 Walkthrough 副标题仍提及「2 分钟完整研发实录」。
  - 修复与独立关闭依据：`10df13718` 在 `feature-showcase.css` 补充 `list-style: decimal`；在 `public-home-page.tsx` 与 `public-download-section.tsx` 传入 `hasWalkthrough`，降级态改为无播放图标的「了解核心特性 / Explore capabilities」并滚动至 `#capabilities`；在 `showcase-videos.tsx`、`zh.json`、`en.json` 增加 `subtitleFallback` 及单测断言。独立审查者于 `10df13718` 核查刷新实测截图与测试确认关闭。
- **当前存活 Findings**：`findings: []`（无阻塞及非阻塞遗留缺陷）。

## 流程收口

- 重要目标和关键设计覆盖：双视频同源 `/media/*`（`Range 206`、白名单、`realpath` 防穿越、未部署静态封面降级）、前端 Vite 内联海报与 `/media` 开发代理、Web 规范转码脚本 `scripts/prepare_homepage_media.py`、Pure Gallery White + Warm Butter + Airy Lilac 视觉重构（去除大面积紫色与饱和深紫主按钮）、统一「打开网页版 / 观看影片」文案、三合一核心特性互动展台及多端转化收口区均已完整落地并验收。
- 开放问题 / pending / inconclusive：无；Safari/iOS 真机播放将在后续公网部署 `IM_PUBLIC_MEDIA_DIR` 后随发布验证。
- 最终 delta 校对：`aligned`（已并入 `docs/specs/im/auth-tenancy.md`）。
- 版本变化后保留 / 补验的判断与依据：所有修复与 polish 均在冻结提交 `10df13718` 上完成定向单测、静态门禁与刷新截图实测复核，未改动核心 HTTP Range/播放互斥链路合理沿用 Round 1 实测证据。
- 测试资源回收结果：隔离测试启动的临时 `im-server` 进程与临时 DB 目录已于脚本 `finally` 释放；用于隔离实跑转码验证的 `/tmp/feat891_media` 目录已清理，并核实本机无残留测试 `im-server` 进程；开发 worktree `.worktrees/feat-891-crewden-homepage-video-redesign` 按仓库规则保留至 PR 合入后由接手或合并 Agent 清理。
- 交付范围与剩余事项：分支 `unit/feat-891-crewden-homepage-video-redesign` 已完成 spec 回合、审查落盘与 unit 归档（未提交任何大型 MP4 或 `src/IM/frontend/dist/`）；线上生产服务器 `/media/*` 视频转码拷贝与 `IM_PUBLIC_MEDIA_DIR` 配置不在本轮代码修改范围内，完整步骤见 `deployment-prompt.md`。
