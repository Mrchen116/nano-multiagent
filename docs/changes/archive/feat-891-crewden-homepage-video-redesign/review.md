# feat-891-crewden-homepage-video-redesign: Review

## 范围与版本

- 本次问题与需求/设计位置：`spec.md`、`design.md`、`design-review.md`（Gate 2 Round 2 Approved）、`specs/im/auth-tenancy.md`、`deployment-prompt.md`
- 实际 `executed_base` / `validated_at`：`f8212536937d6950adaf88e6e1e34088ebb7b92e`（`origin/develop`） / Round 1 实施冻结 `2b1f761f3502417316a700d57f4b693c38c848fd` → Round 2 闭环修复 `10df13718208caf63b5a2908cd982e7f48141d14` → Round 3 用户实机预览迭代冻结 `e61b3e3a8d8050601abdf5f0b8bfed296e66bd66`
- 最终 `effective_base` / `effective_through` 与保留依据：`f8212536937d6950adaf88e6e1e34088ebb7b92e` → `e61b3e3a8d8050601abdf5f0b8bfed296e66bd66`（及顺手落地的两条非阻塞微调：`/blog` 空分类不回退至 Issue 01 预览、专题卡标题 `text-wrap: balance`）；未触及的 `/media/*` 206 流式分段播放、`preload="none"` 首次选章定位、双视频互斥、降级态与 `/login` 隔离沿用 Round 1/2 实测证据（`retained_from: Round 1 & Round 2`），Round 3 改动区域全部完成独立复验。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 代码、安全、路由与契约正确性（`@nano/product-contracts`、`apps/im-server` `/media/*` 206/白名单/防穿越与 `/blog` SPA 回退、`scripts/prepare_homepage_media.py`、前端首页与 `/blog` 重构及单测） | `change-code-review` · 独立审查 subagent (`a0ecfd69-3d2a-4775-8fac-cb401e423b1c`) · Round 1 `full` + Round 2 `closure` + Round 3 `patch` | `pass` | `F1`–`F4` 全部闭环；Round 3 独立复核 `68141f9da..e61b3e3a8` 全部 21 文件：`/blog` 已接入 `server.ts:464` SPA 路由并由 `frontend.test.ts:17` 覆盖、站点级 3 入口顶栏（产品 / 下载 / 博客）严格隔离认证与 Desktop 顶栏、4 卡 Bento 与 `/blog` 零额外网络请求、`zh.json`/`en.json` 键集 100% 对等；`docs_check.py`、`check_platform_parity.py`、`check_change_unit_archived.py`、`ruff`、`tsc -b --noEmit`、后端 4 files / 14 tests 与前端 5 files / 29 tests 全绿。 |
| 真实产品画面与交互体验（v5 清透纯白 + 50/50 淡紫×暖奶黄视觉体系、站点级顶栏、双视频实播、新 Slogan、4 卡 Bento 核心价值展台、`/blog` 技术博客、390px 窄屏与无视频降级态） | `frontend-experience-review` · 独立审查 subagent (`a0ecfd69-3d2a-4775-8fac-cb401e423b1c`) · 实施模式（Round 1/2/3） | `pass` | Round 1/2 隔离实跑验证 `/media/*` 206、首次选章 `00:35`、影院层 `Esc` 归还焦点、双视频互斥、降级态零 4XX；Round 3 逐张目视核查 11 张刷新实拍图（`evidence/v5-slogan-{zh,en}.png`、`evidence/v5-home-{walkthrough,download}.png`、`evidence/bento-{0-head-card1,2-pa-spec,3-node,mobile-390}.png`、`evidence/v5-blog-{top,series,390}.png`），确认 v5 双色平衡、单行 Slogan、四卡 Bento 无隐藏页签直观展示、`/blog` 主题筛选与 390px 零溢出均表现良好。限制：未在真实 Safari/iOS 真机复测视频播放。 |
| 最终 delta-spec 与实现及 canonical spec 校对 | `change-code-review` · 独立审查 subagent (`a0ecfd69-3d2a-4775-8fac-cb401e423b1c`) · `corrected-delta`（Round 2 + Round 3） | `aligned` | `docs/specs/im/auth-tenancy.md` 与 `specs/im/auth-tenancy.md` 逐字一致，已同步涵盖站点级顶栏、公开 `/blog` 路由及四卡 Bento 核心价值展台，完整保留 `#scenario-协作示例与真实工作明确区分` 锚点（`docs/specs/im/spec.md:15` 不断链），与最终实现及测试完全一致。 |

## Findings 与关闭

- **`F1`（`high` · 已关闭 `closed`）**
  - 位置与影响：`src/IM/frontend/src/i18n/en.json` 中 `crewdenHome.download.macNotarized` 误改为 `"Not notarized by Apple"`。
  - 修复与独立关闭依据：`10df13718` 恢复为 `"Notarized by Apple"` 并新增英文回归用例；Round 2 与 Round 3 均独立复核通过。
- **`F2`（`high` · 已关闭 `closed`）**
  - 位置与影响：`design.md` 与 `design-review.md` 中对 gitignored `evidence/*.png` 使用 Markdown 链接导致 `docs_check.py` 报断链；`scripts/prepare_homepage_media.py` 未通过 `ruff format --check`。
  - 修复与独立关闭依据：`10df13718` 修复并格式化；Round 2 与 Round 3 独立实跑 `docs_check.py` 与 `ruff` 全绿。
- **`F3`（`medium` · 已关闭 `closed`）**
  - 位置与影响：`showcase-videos.tsx` 章节 rail 使用 `<button role="listitem">` 覆盖原生按钮语义。
  - 修复与独立关闭依据：`10df13718` 改为 `<ol><li><button type="button">` 并以 `getByRole('button')` 覆盖；Round 2 独立复核关闭。
- **`F4`（`medium` · 已关闭 `closed`）**
  - 位置与影响：Tab 3 `<ol>` 缺序号；无视频降级态 Hero 次 CTA 与 Walkthrough 副标题仍提示播放视频。
  - 修复与独立关闭依据：`10df13718` 补齐降级态文案与样式；Round 3 将核心特性进一步重构为无隐藏页签的 4 卡 Bento 展示并通过独立验收。
- **当前存活 Findings**：`findings: []`（无阻塞缺陷）。

## 流程收口

- 重要目标和关键设计覆盖：同源 `/media/*`（`Range 206`、白名单、`realpath` 防穿越、静态封面降级）、Web 规范转码脚本 `scripts/prepare_homepage_media.py`、v5 纯白+瓷白+50/50 淡紫×暖奶黄视觉体系、站点级顶栏（产品 / 下载 / 博客）、`/blog` 技术博客骨架页、新 Slogan「从一问一答，到长期共事。」、四卡 Bento 核心价值展台及统一多端下载收口区均已落地并通过用户实机预览验收。
- 开放问题 / pending / inconclusive：无；Safari/iOS 真机播放随后续线上部署 `IM_PUBLIC_MEDIA_DIR` 一起验证。
- 最终 delta 校对：`aligned`（已同步合入 `docs/specs/im/auth-tenancy.md`）。
- 版本变化后保留 / 补验的判断与依据：Round 3 改动已于 `e61b3e3a8` 完成全量增量独立审查与测试；合入前补入的两条 1 行非阻塞微调（`public-blog-page.tsx` 空分类判断与 `public-blog-page.css` 标题折行平衡）已重跑单测与构建确认无回归。
- 测试资源回收结果：隔离实跑与本机预览使用的临时进程（`task-2320`）、`/tmp/feat891_media` 与 `/tmp/crewden-preview-feat891` 均已停止与清理，确认本机无残留测试 `im-server` 进程；PR 合入 `develop` 后立即按仓库规则移除开发 worktree `.worktrees/feat-891-crewden-homepage-video-redesign` 并核实目录与 Git 登记均已清除。
- 交付范围与剩余事项：分支 `unit/feat-891-crewden-homepage-video-redesign` 交付至 `develop`（不提交大型 MP4 或 `src/IM/frontend/dist/`）；线上公网服务器转码拷贝与 `IM_PUBLIC_MEDIA_DIR` 环境变量配置步骤见 `deployment-prompt.md`。
