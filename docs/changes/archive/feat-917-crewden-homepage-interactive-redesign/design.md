# feat-917: Crewden 官网首屏交互视觉、全 5 幕活泼触感体系与双语双片升级 — As-built Design

> 本文在实现完成并经用户亲自浏览验收后，根据实际代码、diff 与已确认决定事后形成（As-built Design），完整记录最终落地设计。

## 实现范围

- **Base**: `origin/develop` (`ca838e4be5894d36a556cd9fb79efb2f6491a9dd`)
- **Branch**: `unit/feat-917-crewden-homepage-interactive-redesign`
- **受影响模块**：
  - 共享引导契约与客户端契约产物：`packages/product-contracts/src/im-bootstrap.ts`、`src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`
  - IM 服务端公开媒体白名单与测试：`apps/im-server/src/public-media.ts`、`apps/im-server/tests/public-media.test.ts`
  - Web 官网前端、品牌标识与双语字典：`src/IM/frontend/public/favicon.svg`、`src/IM/frontend/src/app/shell/nano-brand.tsx`、`src/IM/frontend/src/features/home/{public-home-page.tsx,public-home.css,product-header.tsx,product-entry.css,public-blog-page.tsx,public-blog-page.css,hero-stage.tsx,hero-stage.css,feature-showcase.tsx,feature-showcase.css,showcase-illustrations.tsx,showcase-videos.tsx,showcase-videos.css,product-story.tsx,product-story.css,public-download-section.tsx,public-download-section.css}`、本地化封面 `src/IM/frontend/src/features/home/assets/{hero-poster,hero-poster-en,walkthrough-poster,walkthrough-poster-en}.webp`、`src/IM/frontend/src/i18n/{zh,en}.json` 及对应单测
  - Web 规范 MP4 转码校验脚本：`scripts/prepare_homepage_media.py`
  - 关联媒体私仓（独立维护，大体积 MP4 不入主仓 Git）：`crewden-studio`（`films/crewden-hero-film-v2` 38 秒中英双语品牌短片 + `films/crewden-walkthrough-v5` 88 秒中英双语多人多机体验片）

## 最终结构

### 组件与职责

1. **无外框俏皮眨眼品牌标识（`NanoBrand variant="desktop"` & `favicon.svg`）**：
   - `src/IM/frontend/src/app/shell/nano-brand.tsx` 新增 `variant="desktop"`，渲染源自桌面端图标的无外框 `-9deg` `#6B43D8` 紫色眨眼聊天气泡标识（白色镂空双眼，去除生硬黄色外框），应用于公开站点顶栏、页脚与 `favicon.svg`；工作区内部默认壳保持既有 `default` 变体不回归。
2. **无缝透明置顶导航与首屏多人多机游乐场（Act 1 · `ProductHeader` + `HeroStage`）**：
   - `product-header.tsx` 监听 `.public-home` 滚动位置：置顶（`scrollTop <= 10`）时顶栏完全透明无底边线，`.crew-hero`（及 `/blog` `.crew-blog-hero`）通过负 `margin-top` 将暖色点阵与柔和顶部柔光一直铺满到浏览器顶边，并在底部渐隐融入第二幕；滚动后平滑切换为暖瓷毛玻璃（`.is-scrolled`）。
   - `hero-stage.tsx` 提供可点击切换虚线词槽的 `InteractiveHeroHeadline`（联动倾斜贴纸与探头 `AssistantPortrait` 卡通伙伴）与 `HeroMultiMachineStage`（四角圆窗工位 → 动态数据流 → 中央群聊拍板卡 → 三张倾斜交付贴纸，支持 `团队多机 / 个人多机` 切换、一键拍板/复位与重播，且在 `prefers-reduced-motion` 下停用循环跳步直接呈现完成态）。
   - `HeroDownloadActions` 在品牌短片就绪时渲染紧凑的 `▶ 38s 品牌短片` / `▶ 38s trailer` 胶囊直开影院弹窗。
3. **少字化 4-Tab 卡通角色互动展台（Act 2 · `FeatureShowcase` + `showcase-illustrations.tsx`）**：
   - 直接复用产品内真实 `AssistantPortrait` 卡通角色与 `2px` 墨线贴纸/键帽质感，围绕「少花注意力，多出生产力」呈现 4 个 1–2 秒免读长文即可玩懂的互动舞台：
     - `calm`（少盯窗口）：6 窗催命弹窗围攻人类传话筒 vs 3 位 AI 伙伴内部消化 + 1 次拍板；
     - `memory`（长期记忆）：3 句真实短话对比常驻共享记忆积木 vs 新开窗口失忆清零；
     - `relay`（离桌接力）：下班合盖、深夜熟睡 `zZz`、早起咖啡 3 个时段对照常驻机夜间抓虫修绿推手机；
     - `native`（熟悉的 Agent）：正面呈现「已有装备 · 原样复用（已订 Coding Plan、本机 Skills · MCP、本地代码与密钥）→ 原版满血能力 → 3D 按键切换熟悉的 `Claude Code / Codex / Antigravity`」，按键切换实时联动高亮对应 Coding Plan（`Claude Pro / Max`、`ChatGPT Plus / Pro` 等）与本机命令。
4. **双语匹配 88 秒多机实录与终屏 38 秒短片卡片（Act 3 & Act 5 · `WalkthroughShowcase` & `BrandCinemaStage`）**：
   - `public-home-page.tsx` 的 `resolveLocalizedPublicMedia` 按当前界面语言优先匹配 `hero_zh` / `hero` 与 `walkthrough` / `walkthrough_en`（单一语种部署时自动跨语种回退），`showcase-videos.tsx` 按语言切换 `hero-poster[-en].webp` 与 `walkthrough-poster[-en].webp`，并在切换语言导致 `videoUrl` 变化时自动复位播放态与封面覆盖层。
   - 4 个实录章节时间码锁定为 `00:00`（`gap`）、`00:15`（`memory`）、`00:38`（`parallel` 跨电脑并行开发与 QA 抓虫）、`01:08`（`proactive`），与 `crewden-walkthrough-v5` 中英文成片严格帧级对齐。
   - 旧版末尾突兀的 1 分钟橡木桌独立大屏收束合并进 Act 5 终屏卡片（`closing-cta-band`：5 位 `AssistantPortrait` 伙伴探头 + 主次转化按钮 + 右侧紧凑 38 秒品牌短片预览卡）。
5. **三步上手卡片、多端下载与平实折叠 FAQ（Act 4 & Act 5 · `ProductStorySections` & `PublicDownloadSection`）**：
   - 三步上手升级为带 `AssistantPortrait` 与编号徽标的 `2px` 触感卡片；FAQ 顶标回归平实的「💬 常见问题 / 💬 FAQ」、移除冗余概括副标题 `questions.intro`，并以清晰透明的产品语言解答单人多机、复用已有 Coding Plan、私密边界与合盖后常驻机 24/7 接力机制。

### 调用链与数据流

- `apps/im-server/src/public-media.ts`：`inspectPublicMedia(publicMediaDir)` 通过 `isSafeRegularFile`（`realpath` + 常规文件校验，拒绝符号链接与路径穿越）检查 `crewden-hero-en.mp4`、`crewden-hero-zh.mp4`、`crewden-walkthrough-zh.mp4`（缺失时自动回退兼容 `crewden-walkthrough-v4.mp4`）与 `crewden-walkthrough-en.mp4`，经 `server.ts` 在所有 SPA HTML 路由 `<div id="root">` 前内联注入 `<script id="nano-public-media">`（`packages/product-contracts/src/im-bootstrap.ts`）。
- `GET/HEAD /media/*` 继续复用 `static-range.ts` 提供 `206 Partial Content`、`ETag` / `If-Range` 与 `416` 校验，路由表不变（`im-http-routes.ts` / `im-http-query.ts` 零路由漂移）。

### 状态、数据与兼容性

- 无数据库 schema 迁移，无持久化状态变更。
- `publicMedia.schema` 新增的 `hero_zh` 与 `walkthrough_en` 均为 `.nullish()`，旧版仅含 `{ hero, walkthrough }` 的 bootstrap 负载以及仅部署了 `crewden-hero-en.mp4` + `crewden-walkthrough-v4.mp4` 的现网媒体目录在滚动升级期间 100% 向下兼容，零 `404` 或解析报错。

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
|---|---|---|---|
| `Web` | `native-sync` | 核心改动端：重构 `src/IM/frontend/src/features/home/` 全 5 幕交互视觉、无框桌面气泡品牌标识、中英文案及双语公开媒体消费逻辑，扩展 `packages/product-contracts/src/im-bootstrap.ts` `publicMedia` 与 `apps/im-server/src/public-media.ts`。 | `vitest` 首页/路由/壳层/i18n 全量单测 + `vite build` + 隔离 `im-server` 挂载 4 支转码 MP4 后的桌面（`1440×900`）与手机（`390×844`）双语真实浏览器验收 |
| `Desktop (macOS)` | `shared` | macOS Desktop 主窗口共享 `src/IM/frontend` 构建产物；首页 `.public-home` / `.product-header--home` 样式严格作用域隔离，Desktop 壳内未登录访问 `/` 跳 `/login`、已登录进 `/chat` 及 `MacInstallGuide` 弹窗均保持不变。 | 复用前端路由/下载单测与 `pnpm check:client-contracts` 校验 |
| `Desktop (Windows)` | `shared` | Windows Desktop 主窗口共享同一套 `src/IM/frontend` 构建产物，路由与多端下载连接行为保持不变。 | 复用前端单测与 `pnpm check:client-contracts` 校验 |
| `iOS` | `native-sync` | iOS 原生 SwiftUI 客户端不包含公开营销官网 `/` 与 `/about` 页面，也不消费 `publicMedia`；因 `packages/product-contracts` 构建捆绑更新，同步执行 `generate-client-contracts.ts` 刷新 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`。 | `pnpm check:client-contracts`、`pnpm check:ios-runtime` 与 `test_client_contract_parity.py` 校验通过 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 不触及 `apps/node` 运行时、RPC 或 CLI 生命周期；官网仅继续展示既有轻量后台节点一行安装命令折叠区。 | 无 |

## 关键决策

| 决策 | 原因与约束 | 代码定位 |
|---|---|---|
| 采用产品原生 `AssistantPortrait` 卡通伙伴 + `2px` 触感贴纸视觉与无外框 `-9deg` 紫色眨眼气泡标识 | 对齐「面向年轻人、高级且活泼亲和」产品定位，消除旧版沉闷灰框文字墙以及黄色外框在浅色顶栏上的割裂感 | `src/IM/frontend/src/app/shell/nano-brand.tsx`、`src/IM/frontend/src/features/home/showcase-illustrations.tsx` |
| 顶栏置顶态完全透明并与首屏暖色点阵画布无缝合一，滚动后切换暖瓷毛玻璃 | 消除不透明纯白顶栏与首屏顶部柔光之间的生硬水平切线，同时保证向下滚动经过深色按钮时导航文字清晰可读 | `src/IM/frontend/src/features/home/product-header.tsx`、`product-entry.css`、`public-home.css` |
| Tab 4 与全站去“零加价”辩解腔，聚焦「直调熟悉的满血 CLI + 复用已有 Coding Plan」 | Crewden 本就不向用户售卖加价算力；用户真正认可的核心价值是继续使用原本信赖的 `Claude Code` / `Codex` / `Antigravity` 满血能力并直接复用已有 Coding Plan 与本机 Skills | `src/IM/frontend/src/features/home/feature-showcase.tsx`、`src/IM/frontend/src/i18n/{zh,en}.json` |
| `publicMedia` 扩展 `.nullish()` `hero_zh` / `walkthrough_en` 并保留 `crewden-walkthrough-v4.mp4` 回退 | 让中英文访客各自获得母语视频与原生界面封面，同时确保滚动发布或部分部署环境下零中断回退 | `packages/product-contracts/src/im-bootstrap.ts`、`apps/im-server/src/public-media.ts`、`showcase-videos.tsx` |

## 失败路径、风险与回滚

- **部分或未部署公开视频**：`IM_PUBLIC_MEDIA_DIR` 未设置或仅部署部分语种 MP4 时，前端优先做跨语种视频回退，全部缺失时渲染随 Vite 打包进 `/assets/*.webp` 的本地化静态封面与完整四阶段文字摘要，零报错、零死按钮。
- **回滚方案**：无数据库迁移，共享契约字段均为向后兼容可选字段；如需回滚，直接回退该 PR 即可恢复上一版官网，生产 `IM_PUBLIC_MEDIA_DIR` 中的 `crewden-hero-en.mp4` 与 `crewden-walkthrough-v4.mp4` 无需删除即可继续工作。

## 一次性部署迁移

生产实例升级后如需启用新增的 4 支中英双语品牌短片与多机体验片（`crewden-hero-en.mp4`、`crewden-hero-zh.mp4`、`crewden-walkthrough-zh.mp4`、`crewden-walkthrough-en.mp4`），按 [deployment-prompt.md](deployment-prompt.md) 执行离线转码校验与原子传输替换（代码本身在未传输新视频前仍可安全回退使用既有媒体文件或静态封面）。

## 与初始意图的差异

在迭代验收过程中，经用户明确决策扩展并校准了三处范围：
1. 顶栏、页脚与网站图标统一升级为无外框的桌面端俏皮紫色眨眼聊天气泡标识（Q6），并打通置顶透明顶栏与首屏点阵画布（Q8）；
2. 将原本不在初版计划内的品牌短片与深度体验片纳入整体重做，在 `crewden-studio` 全新构建 38 秒双语品牌短片（`crewden-hero-film-v2`）与 88 秒双语多机体验片（`crewden-walkthrough-v5`），同步扩展 `publicMedia` 双语契约与本地化封面（Q7）；
3. 清理 FAQ 与第 4 个交互 Tab 中的营销辩解腔与冗余副标题，正面突出「直接用熟悉的满血 Agent + 复用已有 Coding Plan 与本机 Skills」（Q8）。

## 本次审查安排（按实际实现校正）

| 审查编组 | 必须回答的问题 | 能力与所需证据 | 已有用户验收 / 证据定位与缺口 |
|---|---|---|---|
| 独立代码与契约审查 | 1. `publicMedia` 双语 schema、`apps/im-server/src/public-media.ts` 白名单及 `v4` 回退、`prepare_homepage_media.py` 与前端全 5 幕实现是否正确、无越界且不破坏既有登录/会话恢复/下载/Desktop 壳与 iOS 生成契约？<br>2. `docs/specs/im/auth-tenancy.md` 最终 delta-spec 与 `deployment-prompt.md` 是否与落地代码一致且保留既有跨文档锚点？ | `change-code-review`（独立 subagent 只读审查完整分支 diff、测试与契约脚本结果） | 用户已在隔离真实 `im-server`（挂载 4 支转码双语 MP4）上亲自浏览验收交互、文案与视觉并确认收尾；独立 reviewer 补齐完整代码/契约/delta-spec 核查 |

## 验证定位

- **用户验收**：用户在挂载全部 4 支 Web 转码双语视频的隔离 `im-server`（`http://127.0.0.1:18179/about`）上逐屏审阅首屏顶栏融合、可切换标题与多机游乐场、4-Tab 互动展台（含重做后的「熟悉的 Agent」Tab）、FAQ 精简文案及新版双语视频，确认「OK，收尾吧，我觉得差不多」。
- **自动化测试**：
  - `packages/product-contracts`：`npx vitest run packages/product-contracts`（17 files / 73 tests passed）+ `pnpm check:client-contracts` + `pnpm check:ios-runtime` + `pytest tests/contract/test_client_contract_parity.py`（8/8 passed）
  - `apps/im-server`：`npx vitest run apps/im-server/tests/public-media.test.ts`（5/5 tests passed）+ `npm run typecheck && npm run build`
  - `src/IM/frontend`：`npx vitest run src/features/home/ src/i18n/i18n.test.ts src/app/router.test.tsx src/app/shell/app-shell.test.tsx`（7 files / 44 tests passed）+ `npm run build`
  - Python 契约与治理检查：`pytest tests/contract/test_runtime_dependency_contract.py`（15/15 passed）、`./scripts/docs-check`、`python3 scripts/check_platform_parity.py`、`python3 scripts/check_change_unit_archived.py`、`ruff check` / `ruff format --check`
- **运行证据**：隔离 `im-server` + `browser` subagent 在桌面（`1440×900`）与窄屏手机（`390×844`）中英双语下完成全 5 幕渲染、零横向溢出、顶栏透明/毛玻璃切换、双视频 `206 Partial Content` 起播、章节定位、互斥暂停及语种切换复位实测。

## Canonical 文档影响

- **Delta-spec**：已直接归并入 `docs/specs/im/auth-tenancy.md`
- **归并目标**：`docs/specs/im/auth-tenancy.md` 中 `### Requirement: Web 官网首页提供可直接进入注册的产品介绍`（完整保留全部 5 个既有 `#### Scenario:` 锚点标题，更新首屏交互游乐场、4-Tab 核心优势展台、中英双语公开视频匹配与回退语义）。
- **随包内置 Skill 与离线评测核对**：本次改动仅限公开营销官网与同源公开展示媒体白名单，不改变任何 Agent 工具参数、提示词、权限边界或 PA 运行时装配，`packages/personal-assistant/assets/skills/` 与 `evals/` 均无需变更。
