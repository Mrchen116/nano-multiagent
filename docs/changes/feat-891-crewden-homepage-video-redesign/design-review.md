# Design Review — feat-891-crewden-homepage-video-redesign

## Round 1

### Metadata

- **reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer`, subagent `4da7002a-6e7b-4bb9-9d83-7f6f7e14f680`)
- **target**: `spec.md` (v1), `design.md` (v1), `specs/im/auth-tenancy.md`, `deployment-prompt.md`, `prototype.html`（及 `evidence/proto-*.png`）, `M1/.gitkeep`
- **worktree**: `/Users/czj/Repos/nano-multiagent/.worktrees/feat-891-crewden-homepage-video-redesign`
- **review_mode**: `full`
- **mode_reason**: Gate 2 Round 1 首次全量独立设计审查；覆盖共享契约、同源 `/media/*` 分段媒体分发、`publicMedia` HTML bootstrap、官网双视频与核心特性互动展台重构、一次性部署提示词、delta-spec、五端对齐矩阵，并加载 `frontend-experience-review` 设计模式逐张核查原型实测截图与交互源码。
- **started_at**: `2026-12-08T11:00:27+09:00`
- **completed_at**: `2026-12-08T11:10:15+09:00`
- **duration**: `9m 48s`

### Verdict

**Changes Requested** — `2 CRITICAL / 4 WARNING / 4 Recommendations`

总体方向（方案 A 同源 `/media/*` 206 分段分发 + `publicMedia` bootstrap 零探测降级 + 聚焦居中 Hero 影院品牌片 / 原位四章节研发实录 / 三标签 `FeatureShowcase` / 三步上手与下载合流收口）完全契合用户原话与 Crewden 视觉体系，且正确复用了 `desktop-downloads.ts` 分段播放、`im-bootstrap.ts` 与 Radix Dialog 等既有能力。但在对照 worktree 真实源码、逐张实查 8 张原型截图及 `prototype.html`、`specs/im/auth-tenancy.md`、`deployment-prompt.md` 后，发现 **2 处会导致运行时必然 404 / 端内跳转大面积退化为降级态的 CRITICAL 架构缺陷**，以及 **4 处涉及原型体验与降级态语义、delta-spec 跨文档断链、查询参数与 `<video preload="none">` 边界、一次性部署提示词缺口的 WARNING**，需在进入 M1 实施前修订收口。

### Coverage 与证据

- **现状断言与真实代码入口核实**：逐一核对 worktree 源码 `packages/product-contracts/src/im-http-routes.ts`、`im-service-http.ts`、`im-bootstrap.ts`、`im-http-query.ts`、`apps/im-server/src/server.ts`、`main.ts`、`desktop-downloads.ts`、`json-response.ts`、`install.ts`、`scripts/contract-inventory/im-routes.ts`、`apps/im-server/tests/contract-inventory-routes.test.ts`、`frontend.test.ts`、`desktop-downloads.test.ts`、`src/IM/frontend/vite.config.ts`、`index.html`、`src/IM/frontend/src/features/home/*`、`src/IM/frontend/src/desktop/mac-install-guide.tsx`、`desktop-client.test.tsx`、`offline-resilience.test.tsx`、`docs/specs/im/auth-tenancy.md`、`docs/specs/im/spec.md`、`docs/operations/prod-fleet.md`，并对两支本机源视频实跑 `ffprobe` 核实规格。
  - **核实通过**：① `desktop-downloads.ts` 完整实现 `byteRange`、`206`、`ETag`/`If-Range`、`416`、`HEAD` 与 `realpath` 防符号链接穿越；② `server.ts:208-212` 默认 CSP `default-src 'self'` 天然放行同源 `/media/*` 且无需放宽策略；③ `json-response.ts:20` 需为 `/media/` 放行空负载 `416`（`design.md:16` 已识别）；④ `/media` 与 `/media/*` 无条件常驻注册可使 `scripts/contract-inventory/im-routes.ts` 4 个部署 profile 均双向一致且不引起组合爆炸；⑤ 本机两支源视频存在且 `ffprobe` 实测与 `design.md:22` 一致（品牌片 `38.26 MiB`、`60.01s`、`color_space=unknown`；实录 `59.58 MiB`、`127.79s`、`yuvj420p` / `pc` / `bt470bg`），`ffmpeg`/`ffprobe` 已就绪。
  - **核实发现实质缺陷**：见 `R1-C1`（Fastify `/media/*` 路由优先于 `server.ts:440-453` `setNotFoundHandler` 静态资源回退，导致 `public/media/*.webp` 随包封面在降级态、生产态与 `vite dev` 全部 404）、`R1-C2`（`server.ts:454-508` 现有 `publicInstall` 在全部 SPA 路由的 `<div id="root">` 前注入；若 `publicMedia` 仅在 `/` 与 `/about` 注入，从 `/login`/`/register`/`/chat` 端内跳转 `/about` 将无 bootstrap 恒退化为降级态，且 `vite dev` 缺回退机制）、`R1-W3`（漏改 `im-http-query.ts` 放行 `/media*` 查询参数，及 `<video preload="none">` 首次点选非 00:00 章节的 `loadedmetadata` 定位与原生控件互斥契约）。
- **架构职责与复用判断**：
  - 随包前端静态封面（WebP）属于前端构建资产，应由 Vite 模块打包进 `/assets/*`（或非 `/media/` 前缀）并走 `server.ts` 静态资产通道；`/media/*` 应单一归属于管理员外部媒体目录 `IM_PUBLIC_MEDIA_DIR` 托管的大体积 MP4，不再让两者共享 `/media/` 命名空间（`R1-C1`）。
  - `public-media.ts` 参照 `desktop-downloads.ts` 实现合理，并建议抽取两者共享的 byte-range 与 `realpath` 文件打开辅助函数以减少重复维护（`R1-R2`）；`ProductHeader` 与 `MacInstallGuide` 属跨页共享组件/样式，重构时需守住样式作用域与 `.crew-dialog*` 复用契约（`R1-R1`）。
  - 随包内置 Skill（`packages/personal-assistant/assets/skills/`）：本次仅涉及公开官网与 `/media/*`，不触及 Agent 工具、配置、工作模式或权限边界，确认无需同步内置 Skill。
- **前端体验与原型设计判断（`frontend-experience-review` 设计模式）**：
  - **原型必要性**：本次重排整页信息架构、首屏品牌片画框、非对称实录时间轴、三标签互动展台与转化收口区，确有多个必须通过画面与交互对齐的设计决定，生成 [prototype.html](prototype.html) 符合原型边界。
  - **逐图独立审阅**（已直接打开并核查 [proto-1440-top.png](evidence/proto-1440-top.png)、[proto-1024-top.png](evidence/proto-1024-top.png)、[proto-390-top.png](evidence/proto-390-top.png)、[proto-1440-modal.png](evidence/proto-1440-modal.png)、[proto-1440-band1.png](evidence/proto-1440-band1.png)、[proto-1440-band2.png](evidence/proto-1440-band2.png)、[proto-1440-band3.png](evidence/proto-1440-band3.png)、[proto-1440-full.png](evidence/proto-1440-full.png)）：
    - **正向成立**：整体视觉延续 Crewden 淡紫/深梅紫与清晰留白，明显消除旧版纸片拼贴与蚂蚁字；双视频分工清楚（影院 Modal 情绪开场 + 左视频右四章节理性实录）；Tab 1 真实聊天气泡与右侧准备清单可读性良好；三步上手与三端下载卡片合流节奏顺畅；390px 首屏无横向溢出且品牌片画框与标题双 CTA 同屏可见。
    - **画面与交互缺口（判定未完全达标，见 `R1-W1`）**：① `proto-1024-top.png` 顶栏 4 锚点被隐藏却无汉堡按钮，1024px 导航整体丢失；② `proto-1440-top.png` 首屏将品牌片画框底部的「观看品牌宣传片 01:00」标牌与橡木桌面主体截出 900px 视口，首眼只见无标签的圆圈播放图标；③ `prototype.html` 中 Tab 2（PA vs 专职同事角色与 3 聊天切换）完全无 JS 交互、媒体未部署降级态仍保留可聚焦死按钮与无效章节按钮、漏画既有 `MacInstallGuide` / `windowsConnect` 卡片内链接与 FAQ 第 5/6 问、缺粘性顶栏 `scroll-margin-top` 与 `hero-default-actions` 无安装包分支 CTA 决策；④ `evidence/` 缺少 Tab 2、Tab 3、媒体未部署降级态与 390px 全页截图，且 `proto-1440-band2.png` / `proto-1440-band3.png` 仍是修孤字前的过期截屏。
- **五端对齐矩阵、审查安排、`must-match` 投影与 Milestone 核实**：
  - `python3 scripts/docs_check.py` 与 `python3 scripts/check_platform_parity.py` 在 worktree 当前基线均通过；`design.md` `## 五端对齐矩阵` 完整覆写 5 行（`Web: native-sync`、`Desktop (macOS/Windows): shared`、`iOS: platform-exempt`、`Node: platform-exempt`），符合两向门禁与实际影响面。
  - 审查安排选择单一独立 reviewer 合并 `change-code-review` + `frontend-experience-review`（M1 实施收口阶段）合理且覆盖真实浏览器多宽度与 206 Range 录证；`must-match` 4 项均已投影至 M1 `[reviewer]` 与 `[worker]` 退出标准；M1 验收前置（两支源视频、`ffmpeg`/`ffprobe`、无生产账号依赖）已实核落实。
- **delta-spec 核实**：[specs/im/auth-tenancy.md](specs/im/auth-tenancy.md) 锚定 `docs/specs/im/auth-tenancy.md` 的既有 Requirement，保留了会话恢复、多端下载、减弱动效与本地示例边界；但重命名 `Scenario: 协作示例与真实工作明确区分` 导致 `docs/specs/im/spec.md:15` 现有锚点链接失效，且在长期契约中硬编码 4 处具体秒数（`R1-W2`）。
- **一次性部署提示词核实**：[deployment-prompt.md](deployment-prompt.md) 明确未单独授权生产、将功能/幂等/失败恢复验证留在隔离 M1、生产仅做有限只读核对，未违反生产验证边界；但缺少明确**跳过判据**、Range 探测使用 `HEAD`（`curl -fsSI`）而非穿透 Cloudflare 更可靠的只读 1 KB `GET`、未说明跨机离线转码传输（Air `output/` → Mini IM 主机），且误写 HTML `<head>`（`R1-W4`）。

### 历史问题闭环

首次审查（Round 1），无历史问题。

### Issues

#### `R1-C1` [CRITICAL] `/media/*` 常驻路由遮蔽 `public/media/*.webp` 随包封面，导致封面在降级态、生产态与 `vite dev` 全部 404

- **位置**：`design.md` §现状分析（L16、L18）、§关键决策 #2（L88-91）、§接口与数据流 #2/#3/#4（L127-137、L149、L158-161）；`deployment-prompt.md` §1/§3（L10-12、L34）。
- **证据**：
  - `apps/im-server/src/server.ts:440-453` 仅在 `app.setNotFoundHandler` 中服务 `src/IM/frontend/dist/` 的前端静态资产（含 Vite 从 `public/` 拷贝出的文件），其路由优先级低于任何显式注册的 Fastify 路由。
  - `design.md` 一方面将两张随包 WebP 封面置于 `src/IM/frontend/public/media/`（最终 URL 为 `/media/hero-poster.webp` 与 `/media/walkthrough-poster.webp`）并要求在 `server.ts:413-422` 补 `.webp` MIME 以在任意环境零破图；另一方面在 `public-media.ts` 无条件注册 `GET/HEAD /media/*`，只从 `IM_PUBLIC_MEDIA_DIR` 读取文件并在目录未配置或文件缺失时返回 `404`。
  - 结果：① `IM_PUBLIC_MEDIA_DIR` 未配置（单测、CI、未迁移生产降级态）时，`/media/*.webp` 命中 `public-media.ts` 直接 `404`；② 即便执行 `prepare_homepage_media.py` 与 `deployment-prompt.md`，两者只向 `IM_PUBLIC_MEDIA_DIR` 写入两支 `.mp4` 而不写入 `.webp`，生产态访问 `/media/*.webp` 同样 `404`；③ `vite.config.ts` 新增 `/media` 代理后，本地 `vite dev` 也会把 `/media/*.webp` 转发到后端导致 `404`。
- **未修后果**：无论是否部署视频，首屏品牌片舞台与第二幕实录播放器封面均 404 破图，直接击穿 `spec.md` 场景 5 与 `design.md` 风险 2 的降级承诺。
- **修订要求**：彻底分离前端随包封面与管理员外部视频目录的 URL 命名空间——将两张 WebP 封面迁至前端模块资产（如 `src/IM/frontend/src/features/home/assets/*.webp`，由 Vite 打包输出 `/assets/hero-poster-<hash>.webp`，自动匹配 `server.ts:448-452` 不可变缓存且零冲突）或非 `/media/` 前缀（如 `public/posters/`），并在 `server.ts:413-422` 补充 `.webp` MIME；同时将 `public-media.ts` 白名单收敛为 `IM_PUBLIC_MEDIA_DIR` 托管的两支 `.mp4`。

#### `R1-C2` [CRITICAL] `publicMedia` bootstrap 仅在 `/` 与 `/about` 注入会破坏 SPA 端内跳转，且与 `server.ts` 注入位点及 `vite dev` 联调设计不闭合

- **位置**：`design.md` §现状分析（L16）、§架构总览（L55）、§接口与数据流 #2（L135-137）；`deployment-prompt.md` §1（L14）。
- **证据**：
  - `apps/im-server/src/server.ts:454-508` 当前将 `publicInstallScript` 注入到**所有**匹配的 SPA HTML 入口（`/`、`/about`、`/chat`、`/login`、`/register`、`/onboarding`、`/settings` 等），位置在 `<div id="root">` 之前（L504、L507），而非 `<head>`。
  - 前端多条必验路径以 React Router 客户端跳转进入官网：认证页与引导页经 `ProductHeader` 的 `<Link to="/about">` 返回官网（`product-header.tsx:22,26`）；已登录用户在 `/chat` 经 `UserMenu` 的「下载客户端」`<Link to="/about#download">` 进入官网（`public-download-section.test.tsx:201`）。客户端路由切换不会重新拉取 `/about` 的服务端 HTML。若仅对 `/` 与 `/about` 注入 `nano-public-media`，上述用户到达 `/about` 时 `readBootstrap(document, publicMedia)` 恒为 `null`，在已部署视频的生产环境也会被误降级为“无视频”。
  - `design.md:137` 提出给 `vite.config.ts` 增加 `/media` 代理以“便于本地 `vite dev` 联调真实 206 视频流”，但 `vite dev` 直接返回 `src/IM/frontend/index.html`（不含服务端注入的 bootstrap），设计中缺少对应的 `DEV` 探测回退（对照 `public-download-section.tsx:52-68`），导致该代理配置单独存在无法生效。
  - `design.md:136` 描述 `inspectPublicMedia(publicMediaDir)` 检查常规文件存在，但未明确复用与 `/media/*` 一致的 `realpath` 防逃逸校验；若存在指向目录外的符号链接，`inspectPublicMedia` 放行而 `/media/*` 返回 404，会造成前后端状态撕裂。
- **未修后果**：生产用户从 `/login`、`/register`、`/chat` 跳回官网全部看不到视频；`vite dev` 联调路径失效；符号链接边界下前后端可用性判定不一致。
- **修订要求**：① 在 `server.ts:461,504,507` 随 `publicInstallScript` 对**全部 SPA HTML 路由**统一在 `<div id="root">` 前注入 `renderBootstrap(publicMedia, ...)`（同步修正 `design.md` 与 `deployment-prompt.md` 中“注入 `<head>`”的错误表述）；② `inspectPublicMedia` 复用 `public-media.ts` 同源的 `realpath` + 常规文件边界校验；③ 明确本地 `vite dev` 联调策略——要么在前端补充 `import.meta.env.DEV && !import.meta.env.VITEST` 的 `HEAD /media/...` 探测回退，要么移除无效的 `vite dev` 联调声明并明确以隔离 `im-server` 为联调入口。

#### `R1-W1` [WARNING] 原型存在 1024px 顶栏导航失踪、1440×900 品牌片标牌截断、降级态死按钮、Tab 2 无交互与关键状态截图缺失

- **位置**：`prototype.html`（L172-179、L221-256、L339、L633-642、L713-765、L834-861、L919-940、L956-961、L993-1059）；`design.md` §前端原型（L165-208）。
- **证据**：
  1. **`1024×800` 顶栏导航彻底消失**（[proto-1024-top.png](evidence/proto-1024-top.png)、`prototype.html:633-642`）：`@media (max-width: 1024px)` 隐藏了 `.nav`，而汉堡菜单直到 `<= 767px` 才显示，导致 `768–1024px` 视口丢失全部 4 个锚点入口；真实产品 `product-entry.css:53-67` 是在 `<= 1050px` 隐藏 `.product-nav` 的同时立即显示 `.product-menu-trigger`。
  2. **`1440×900` 首屏截断品牌片标牌与橡木桌面**（[proto-1440-top.png](evidence/proto-1440-top.png)、`prototype.html:172-179`）：`1080px` 宽 16:9 画框高 `608px`，即使去除顶部 40px 原型条，底部的「观看品牌宣传片 01:00」标牌与橡木桌面主体仍落出 `900px` 首屏，导致首眼仅见白圆播放图标而缺少用途与时长说明（与 `design.md:206` 结论不符）。
  3. **未部署降级态语义与可操作性破损**（`prototype.html:254-256, 713-723, 736-765`）：`media-missing` 时 Hero `#open-cinema` 仍为 `<button aria-label="播放 Crewden 品牌宣传片（1 分钟）">`（点击无反应且误导键盘/读屏用户），`spec.md:59` 要求的“次级引导平滑滚动到下方产品特性或下载区”只是不可点击的 `<span>`；Walkthrough 隐藏播放按钮后仍保留「真实界面实录 · 02:08」与 4 个可点击却不播放的章节 `<button>`。
  4. **关键交互未接线且代表截图不全/过期**：`prototype.html:834-861, 993-1059` 的 Tab 2（`data-role` 角色切换与 `data-chat` 3 聊天切换）完全没有 JS 事件绑定，与 `design.md:174` 宣称“均可真实点击”不符；`evidence/` 缺少 **Tab 2、Tab 3、媒体未部署降级态、390px 手机全页** 的代表截图（`design.md:198` 宣称已测手机全页但未留证），且 `design.md:203` 链接的 [proto-1440-band2.png](evidence/proto-1440-band2.png) 与 [proto-1440-band3.png](evidence/proto-1440-band3.png) 仍是修孤字前的旧截屏（仍可见 `协/作。` 与 `团/队。`）。
  5. **漏定细节**：① `74px` sticky 顶栏缺少 `#walkthrough` / `#capabilities` / `#getting-started` / `#download` / `#questions` 的 `scroll-margin-top` 防遮挡约定；② `prototype.html` 遗漏 `public-download-section.test.tsx:98-104, 145-147` 强断言的 macOS 卡片内「安装说明」与 Windows 卡片内「安装后连接此 IM」，以及 FAQ 6 问中的 2 问；③ `design.md` 未收口 **Linux / iOS 即将上线 / 桌面包未发布（`hero-default-actions` 分支）** 时的 Hero 主次 CTA 组合（主 CTA 为「创建账号」后，次 CTA 应如何设置而不重复 `/register`）。
- **未修后果**：实施直接跟随原型与文档会在 1024px 丢导航、1440×900 裁切首屏片名标牌、降级态出现无障碍死按钮、窄屏下方与 Tab 2/3 实施返工，并可能破坏既有下载单测或在无下载包系统渲染重复按钮。
- **修订要求**：在 `design.md` 收口上述决策（`<=1050px` 沿用 `product-entry.css` 汉堡菜单、Hero 舞台按视口高度约束或上移标牌使 `1440×900` 首屏完整自明、降级态非交互 `<figure>` + 可点击次级锚点与实录静态章节语义、`hero-default-actions` 主次 CTA、sticky 锚点 `scroll-margin-top`），同步更新 `prototype.html`（补齐 Tab 2 交互、1024px 菜单触发器、卡片既有链接与 6 问），并刷新/补齐 `1440 首屏`、`1024 顶栏`、`390 全页`、`Tab 2`、`Tab 3` 与`媒体未部署降级态`的实测截图。

#### `R1-W2` [WARNING] delta-spec 重命名既有 Scenario 导致 `docs/specs/im/spec.md:15` 断链，且长期契约硬编码具体视频秒数

- **位置**：`specs/im/auth-tenancy.md`（L16、L20）；`design.md` §契约层增量（L228）。
- **证据**：
  - 既有 `docs/specs/im/spec.md:15` 存在跨文档锚点链接：`访客能从[一件具体的团队工作](auth-tenancy.md#scenario-协作示例与真实工作明确区分)看懂谁在协作`。
  - `specs/im/auth-tenancy.md:20` 将原 `#### Scenario: 协作示例与真实工作明确区分` 改名为 `#### Scenario: 核心特性互动展台与真实工作明确区分`，而 `design.md:228` 未提供 `docs/specs/im/spec.md` 的同步 delta，归并后会导致 `docs/specs/im/spec.md:15` 锚点失效。
  - `specs/im/auth-tenancy.md:16` 在长期行为契约中写死了具体秒数（`00:00 / 00:35 / 01:09 / 01:42`）；若未来重剪实录微调章节秒数，该条款会把同样满足用户目标的有效实现误判为回归。
- **未修后果**：规范归并后 `docs/specs/im/spec.md` 出现失效锚点；长期契约与单版视频剪辑时间码过度耦合。
- **修订要求**：在 `specs/im/auth-tenancy.md` 保留原 Scenario 标题 `#### Scenario: 协作示例与真实工作明确区分`（或补充 `specs/im/spec.md` delta 更新第 15 行锚点），并将 L16 的 4 个具体时间码收窄为“任意章节时间点”（具体 4 段秒数保留在 `spec.md` 与 `design.md`）。

#### `R1-W3` [WARNING] 遗漏 `im-http-query.ts` 开放查询参数配置，且 `<video preload="none">` 选章定位与原生控件互斥未闭环

- **位置**：`design.md` §现状分析（L12）、§接口与数据流 #1/#3（L107-108、L148-153）。
- **证据**：
  - `apps/im-server/src/server.ts:176-178` 对所有 `imHttpRoutes` 路由执行 `validateImQuery`。实查 `packages/product-contracts/src/im-http-query.ts:80-83, 105-123`：未登记条目默认严格 `noQuery`（任何 query key 均返回 `400`），因此 `/downloads` 与 `/downloads/*` 均显式登记为 `{...noQuery, open: true}`。`design.md` 遗漏了 `im-http-query.ts` 改动，一旦代理或缓存策略携带 `?v=...` 查询参数请求 `/media/*` 将直接 400 拒绝。
  - `design.md:149-152` 要求深度实录使用 `preload="none"` 并在点击 4 章节之一时 `seek & play()`。浏览器在 `readyState === 0`（尚未加载元数据）时同步设置 `video.currentTime = 35` 在 Safari/WebKit 与部分 Chromium 场景会被忽略或重置为 `0`；且设计未声明 `<video onPlay>` 原生播放控件触发时同步回写 `activeVideo` 与起播后卸载自定义覆盖层（防止遮挡原生控制栏）。
- **未修后果**：带查询参数的 `/media/*` 请求误报 400；真实浏览器中访客首次点击非 00:00 章节从头起播而非跳转目标章节，或点击原生播放键绕过双视频互斥。
- **修订要求**：在 `design.md` 接口清单补充 `packages/product-contracts/src/im-http-query.ts`（为 `GET /media` 与 `GET /media/*` 登记 `{...noQuery, open: true}`）；在前端状态流明确 `preload="none"` 首次选章的“同手势发起 `play()` + 一次性 `loadedmetadata` 定位 `currentTime`”、`<video onPlay>` 互斥回调与起播后移除覆盖层的交互契约。

#### `R1-W4` [WARNING] `deployment-prompt.md` 缺少跳过判据、Range 生产探测用 `HEAD` 易在 Cloudflare 失真且未写清跨机源片传输与部署留档

- **位置**：`deployment-prompt.md` §1-§5（L14、L19、L24-38、L47-48）；`design.md` §Runbook for Reviewer（L245）。
- **证据**：
  - `docs/changes/README.md:25,30` 要求一次性部署提示词必须写清“如何依据部署记录和现场状态避免重复执行（跳过判据）”及“执行结果写入受保护本地部署记录”。当前 `deployment-prompt.md` 缺失跳过判据、未写本地部署留档与 `/tmp/crewden-public-media-staging` 清理。
  - `deployment-prompt.md:47-48` 与 `design.md:245` 均用 `curl -fsSI -H "Range: bytes=0-1023"`（`HEAD` + `Range`）验证 `206`。`HEAD` 既不执行服务端响应体分段流读取（`createReadStream(range)`），且经 Cloudflare Tunnel/Edge 边缘反代时 `HEAD` 常被剥离 `Range` 返回 `200`；改为只读 1 KB 的 `GET`（`curl -fsS -D - -o /dev/null -r 0-1023 <url>`）同样零写入且能稳定验证真实 206 流。
  - 按 `docs/operations/prod-fleet.md:26,63,91`，生产 `im-server` 运行于 Mini，而未入 Git 的 `output/` 源片位于发起部署的开发机（Air）。`deployment-prompt.md:19,34` 仅写“拷贝至 `<prod-data-root>/public-media/`”，未点明两支源片不在 Git 中、需在持片机离线转码后再原子传输（如 `scp`/`rsync` 至 `.tmp` 再 `mv`）到运行 `im-server` 的主机（Mini）。
  - `deployment-prompt.md:14` 的 `HTML <head>` 与 `server.ts:504,507`（`<div id="root">` 前）不一致（关联 `R1-C2`）。
- **未修后果**：后续常规部署缺乏明确跳过条件；生产上线验收在 Cloudflare 下因 `HEAD + Range` 误报失败，或部署者在 Mini checkout 下找不到未入仓源视频。
- **修订要求**：补充明确跳过判据（本地部署记录已登记且现场 `IM_PUBLIC_MEDIA_DIR` 两文件校验通过、只读 `GET -r 0-1023` 返回 `206` 时跳过）；将 `deployment-prompt.md` 与 `design.md` Runbook 的 206 探测改为只读 1 KB `GET`（`curl -fsS -D - -o /dev/null -r 0-1023`）；补充跨机离线转码→原子传输至 Mini→清理暂存目录→写入本地部署记录的明确指引，并同步修正 `<head>` 表述。

### Recommendations

- **`R1-R1`**：**保护跨页复用的 `MacInstallGuide` 与 `ProductHeader` 样式契约**。`src/IM/frontend/src/desktop/mac-install-guide.tsx:22-30` 直接复用 `public-home.css:97-110` 的 `.crew-dialog-overlay` / `.crew-dialog` / `.crew-dialog-close` 与 `crewdenHome.close` 译文，重构移除旧纸片弹窗时须保留这些样式与 key；`ProductHeader` 同时服务于 `/login`、`/register`、`/onboarding`、`/bind/confirm` 及 Desktop 紧凑模式（`product-entry.css:76-96`），首页粘性半透明顶栏样式请严格限定在 `.public-home .product-header` / `.product-header--home` 下，不污染认证页与 Desktop 壳顶栏。
- **`R1-R2`**：**复用 byte-range 与安全打开辅助函数**。`desktop-downloads.ts` 与新增 `public-media.ts` 共享几乎完全相同的 `byteRange`、`ETag`/`If-Range`、`416` 与 `realpath` 常规文件边界逻辑，建议抽为 `apps/im-server/src/static-range.ts`（或同类内部模块）供两处共用，避免安全校验与 Range 边界实现分叉。
- **`R1-R3`**：**在原型中提前验证中文 H1 移动端自然断行**。[proto-390-top.png](evidence/proto-390-top.png) 中 H1 在 `390px` 折行为「让 AI 同事，加 / 入你的团队。」（`design.md:207` 已计划实施期处理），建议在修复 `prototype.html` 时一并用逗号后断点或不可拆分词组验证，提前收口视觉效果。
- **`R1-R4`**：**统一文档内路由模板写法**。`design.md:54` 架构图写作 `GET/HEAD /media/:filename`，其余位置及 `im-http-routes.ts` 约定为 `GET/HEAD /media/*`，建议统一为 `/media/*` 避免实现期混淆 Fastify `req.params['*']`。

### Author Resolutions

- **`R1-C1` [Fixed]**：已将两张随包 WebP 封面迁至 Vite 前端模块资产路径 `src/IM/frontend/src/features/home/assets/{hero-poster,walkthrough-poster}.webp`（经 Vite ES 模块导入打包进 `/assets/<name>-<hash>.webp`，并在 `server.ts` 补充 `.webp` MIME），彻底脱离 `/media/*` 命名空间；`public-media.ts` 白名单收敛为仅服务 `IM_PUBLIC_MEDIA_DIR` 托管的两支 `.mp4`。见 `design.md` §现状分析、§架构总览、§关键决策 #2 与 §接口与数据流 #2。
- **`R1-C2` [Fixed]**：① 明确在 `apps/im-server/src/server.ts` 随 `publicInstallScript` 对**全部 SPA HTML 路由**统一在 `<div id="root">` 之前注入 `renderBootstrap(publicMedia, ...)`（同步修正 `design.md` 与 `deployment-prompt.md` 中的 `<head>` 误写）；② `inspectPublicMedia` 与 `GET/HEAD /media/*` 共用 `static-range.ts` 的 `resolveSafeFile`（`realpath` + 常规文件校验）；③ 前端补充 `import.meta.env.DEV && !import.meta.env.VITEST` 下的 `HEAD /media/...` 探测回退，使 `vite.config.ts` `/media` 代理在本地开发闭环可用。见 `design.md` §关键决策 #3、§接口与数据流 #2/#3。
- **`R1-W1` [Fixed]**：结合用户最新纯白画廊视觉要求（`spec.md` Q4），全面重构 `prototype.html` v2 并补齐全部体验与状态闭环：① 对齐 `<=1050px` 汉堡菜单触发器（见 [proto-1024-top.png](evidence/proto-1024-top.png)）；② Hero 舞台采用视口高度自适应 `width: min(100%, calc((100svh - 395px) * 16 / 9))`，实测 `1440×900` 完整展示橡木桌面与 `观看品牌宣传片 01:00` 标牌（`frame.bottom = 888 < 900` 含原型条、`848 < 900` 净首屏，见 [proto-1440-top-clean.png](evidence/proto-1440-top-clean.png)）；③ 降级态 Hero 切换为非交互 `<figure>` + 可点击 `<a href="#capabilities">`，Walkthrough 切换为静态非交互 `<ol>` 四阶段摘要且在部署态严格隐藏（见 [proto-1440-fallback.png](evidence/proto-1440-fallback.png)、[proto-1440-fallback-band1.png](evidence/proto-1440-fallback-band1.png)）；④ 完整接线 Tab 2（角色 × 3 聊天 = 6 组真实切换）与 Tab 3（在线/离线切换），补齐卡片内 `MacInstallGuide` / `windowsConnect` 链接、全部 6 问 FAQ、`scroll-margin-top: 84px` 与 `hero-default-actions` 无安装包分支 CTA；⑤ 刷新并补齐全部 14 张实测截图（含 Tab 2、Tab 3、降级态、1024px、390px 首屏与全页）。
- **`R1-W2` [Fixed]**：在 `specs/im/auth-tenancy.md` 保留原有 `#### Scenario: 协作示例与真实工作明确区分` 标题确保 `docs/specs/im/spec.md:15` 锚点有效，并将 L16 的 4 个具体秒数收窄为「任意章节时间点」。
- **`R1-W3` [Fixed]**：在 `design.md` §接口与数据流 #1 补充 `packages/product-contracts/src/im-http-query.ts`（`GET /media` 与 `GET /media/*` 登记 `{ ...noQuery, open: true }`）；在 §接口与数据流 #3 明确 `preload="none"` 首次选章的同手势 `play()` + 一次性 `loadedmetadata` 定位、两支 `<video onPlay>` 原生控件互斥回调与实录起播后卸载自定义覆盖层。
- **`R1-W4` [Fixed]**：重写 `deployment-prompt.md` 并同步 `design.md` Runbook：补充 3 项跳过判据、跨机源片说明（Air 离线转码与校验 → `scp`/`rsync` `.tmp` + `mv` 原子传输至 Mini）、改为只读 1 KB `GET` 探测（`curl -fsS -D - -o /dev/null -r 0-1023`）、补充 `/tmp/crewden-public-media-staging` 清理与本地部署记录留档，并修正 `<div id="root">` 注入位点描述。
- **`R1-R1` / `R1-R2` / `R1-R3` / `R1-R4` [Accepted & Applied]**：在 `design.md` 明确首页纯白样式作用域（`.public-home` / `.product-header--home`）并保护跨页 `.crew-dialog*` 与 `crewdenHome.close`；规划抽取共享 `apps/im-server/src/static-range.ts`；在 `prototype.html` 验证移动端中文 H1 逗号自然断行（见 [proto-390-top.png](evidence/proto-390-top.png)）；全文统一 `/media/*` 写法。


## Round 2

### Metadata

- **reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer`, subagent `4da7002a-6e7b-4bb9-9d83-7f6f7e14f680`)
- **target**: `spec.md` (v1 + Q4), `design.md` (v2), `specs/im/auth-tenancy.md`, `deployment-prompt.md`, `prototype.html` (v2) 及 `evidence/proto-*.png`（14 张刷新截图）, `M1/.gitkeep`
- **worktree**: `/Users/czj/Repos/nano-multiagent/.worktrees/feat-891-crewden-homepage-video-redesign`
- **review_mode**: `delta`
- **mode_reason**: 本轮为 Round 1 全部历史问题（`R1-C1`、`R1-C2`、`R1-W1`–`R1-W4`、`R1-R1`–`R1-R4`）的闭环复审，同时覆盖用户 Q4 视觉升级（95% 纯白 + 极浅中性灰 + 炭黑排版/按钮 + `<3%` 品牌紫点缀）及 `prototype.html` v2 全量刷新截屏的有界设计变化；未变动的核心边界与基线事实沿用 Round 1 实核证据。
- **started_at**: `2026-12-08T11:24:50+09:00`
- **completed_at**: `2026-12-08T11:27:10+09:00`
- **duration**: `2m 20s`

### Verdict

**Approved** — `0 CRITICAL / 0 WARNING / 1 Recommendation`

Round 1 提出的 `2 CRITICAL / 4 WARNING` 已全部实质闭环（`4 Recommendations` 亦一并落地），新增的 Q4 纯白画廊视觉体系与刷新后的 `prototype.html` v2 / 14 张实测截图在视觉层级、自明性、跨视口响应式与降级态语义上均达到可直接实施标准；`docs_check.py` 与 `check_platform_parity.py` 复核全绿。方案通过 Gate 2，可进入 M1 实施。

### Coverage 与证据

- **本轮变更与波及面核查（delta）**：
  - **静态资产与 `/media/*` 路由隔离（`R1-C1`）**：核实 `design.md` L9、L28、L70、L106-108、L150-152、L178，两张 WebP 封面迁至 `src/IM/frontend/src/features/home/assets/*.webp` 走 Vite 模块导入输出 `/assets/<name>-<hash>.webp`，匹配 `apps/im-server/src/server.ts:448-452` 不可变缓存正则（`/^\/assets\/[^/]+-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/`）与新增 `.webp` MIME，与 `public-media.ts` 白名单（仅 2 支 `.mp4`）零冲突。
  - **全 SPA 路由 bootstrap 注入、共享 `static-range.ts` 与 `vite dev` 回退（`R1-C2`、`R1-R2`）**：核实 `design.md` L10、L24-26、L71-74、L110-111、L145-162、L168-170，与 `apps/im-server/src/server.ts:454-508` 异步 `setNotFoundHandler` 及 `<div id="root">` 前注入位置完全一致；`inspectPublicMedia` 与 `GET/HEAD /media/*` 共用 `static-range.ts` 的 `resolveSafeFile`（`realpath` + `stat.isFile()`）；`vite dev` 补齐 `import.meta.env.DEV && !import.meta.env.VITEST` 的 `HEAD /media/...` 探测回退。
  - **查询参数契约与 `<video preload="none">` 章节定位/互斥（`R1-W3`）**：核实 `design.md` L21、L42、L69、L125-126 已纳入 `packages/product-contracts/src/im-http-query.ts`（`GET /media` 与 `GET /media/*` 为 `{ ...noQuery, open: true }`）；L114、L174、L179-186 明确同手势 `play()` + 一次性 `loadedmetadata` 定位、两支 `<video onPlay>` 原生控件互斥同步及起播后卸载覆盖层。
  - **Q4 纯白画廊视觉升级与前端体验实查（`frontend-experience-review` 设计模式 + `R1-W1`、`R1-R1`、`R1-R3`）**：逐张亲眼核查 14 张刷新截图与 `prototype.html` v2 全文：
    - [proto-1440-top-clean.png](evidence/proto-1440-top-clean.png) / [proto-1440-top.png](evidence/proto-1440-top.png)：95% 纯白底色 + 炭黑标题/主按钮显著提升高级感，阳光橡木桌面、笔记本、咖啡杯、耳机、播放圆钮与 `观看品牌宣传片 01:00` 标牌全部完整落于 `1440×900` 首屏内，品牌紫仅克制点缀 Logo 与聚焦态，Crewden 辨识度保持完整。
    - [proto-1024-top.png](evidence/proto-1024-top.png)：`<=1050px` 隐藏主导航与登录的同时清晰呈现右上角汉堡菜单按钮（对齐 `product-entry.css:53-67`）。
    - [proto-390-top.png](evidence/proto-390-top.png) / [proto-390-full.png](evidence/proto-390-full.png)：H1 在逗号处自然断行为「让 AI 同事，/ 加入你的团队。」，首屏完整展示双 CTA 与 16:9 品牌片舞台，全页单栏重组无横向溢出。
    - [proto-1440-band1.png](evidence/proto-1440-band1.png)：实录底部玻璃控条零遮挡真实 IM 顶栏，标题无孤字折行，降级静态 `<ol>` 正确隐藏。
    - [proto-1440-band2.png](evidence/proto-1440-band2.png) / [proto-1440-tab2.png](evidence/proto-1440-tab2.png) / [proto-1440-tab3.png](evidence/proto-1440-tab3.png)：Tab 1 协作拍板、Tab 2（专职同事小衡 × `# 客户端发布` + 3 项并行跟进芯片，6 组角色×聊天 JS 全接线）、Tab 3（电脑关机/离线边界切换）视觉层次清晰、字号可读、本地示例披露明确。
    - [proto-1440-band3.png](evidence/proto-1440-band3.png) / [proto-1440-full.png](evidence/proto-1440-full.png) / [proto-1440-modal.png](evidence/proto-1440-modal.png)：三步上手与下载盒合流紧凑，macOS 卡片「安装说明」与 Windows 卡片「安装后连接此 IM」及完整 6 问 FAQ 全部到位；炭黑影院 Modal 清晰无杂讯；`scroll-margin-top: 84px` 与 `hero-default-actions` 无下载包分支 CTA、`.public-home`/`.product-header--home` 样式作用域及 `.crew-dialog*` 保护均已落入 `design.md`。
    - [proto-1440-fallback.png](evidence/proto-1440-fallback.png) / [proto-1440-fallback-band1.png](evidence/proto-1440-fallback-band1.png)：降级态 Hero 切换为非交互 `<figure>` + 可点击 `<a href="#capabilities">了解核心协作特性 ↓</a>`，Walkthrough 切换为静态非交互 `<ol>`（`01`–`04`），彻底消除死按钮与无障碍误导。
  - **delta-spec 与部署提示词（`R1-W2`、`R1-W4`）**：核实 `specs/im/auth-tenancy.md:16,20` 已保留原锚点 `#### Scenario: 协作示例与真实工作明确区分`（保护 `docs/specs/im/spec.md:15` 不断链）且去除硬编码秒数；核实 `deployment-prompt.md` 已补齐 3 项跳过判据、跨机源片说明（Air 离线转码 + `shasum` → `scp`/`rsync` `.tmp` + `mv` 原子传至 Mini）、只读 1 KB `GET`（`-r 0-1023`）探测、staging 清理与本地部署留档及 `<div id="root">` 注入位点修正。
  - **自动化脚本复核**：在 worktree 实跑 `python3 scripts/docs_check.py`（245 篇文档 / 75 条路由通过）与 `python3 scripts/check_platform_parity.py`（通过）。
- **未受影响项（`retained_from: Round 1`）**：
  - `retained_from: Round 1`：CSP `default-src 'self'` 兼容性、`/media` 与 `/media/*` 无条件注册对 `scripts/contract-inventory/im-routes.ts` 4 个 profile 的兼容性、`json-response.ts:20` 对 `/media/` 416 空负载放行、本机两支源视频 `ffprobe` 规格与 `ffmpeg` 验收前置、随包内置 Skill 无需同步判定、五端对齐矩阵 5 行合法性与 M1 并行范围无冲突，以上部分架构与事实未变化，沿用 Round 1 实核结论。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮复核证据 | 状态 |
|---|---|---|---|
| `R1-C1` | WebP 封面迁至 Vite `src/features/home/assets/*.webp`（输出 `/assets/*.webp`），`/media/*` 白名单收敛为 2 支外部 `.mp4` | `design.md` L9、L28、L70、L106-108、L150-152、L178，匹配 `server.ts:448-452` 不可变静态资产通道，零路由遮蔽 | **closed** |
| `R1-C2` | 全部 SPA HTML 在 `<div id="root">` 前注入 `publicMedia`；共用 `static-range.ts` `resolveSafeFile`；前端补 `DEV` `HEAD` 回退 | `design.md` L10、L24-26、L71-74、L110-111、L145-162、L168-170；`deployment-prompt.md:14` 同步修正 `<div id="root">` | **closed** |
| `R1-W1` | 结合 Q4 重构 `prototype.html` v2：补齐 `<=1050px` 汉堡按钮、视口适配 Hero 画框、降级态 `<figure>` + `<ol>`、Tab 2 6 组交互、卡片内链/6 问/锚点留白/无安装包 CTA 及 14 张刷新截图 | 逐张核查 `proto-1440-top-clean.png`、`proto-1024-top.png`、`proto-390-top.png`、`proto-390-full.png`、`proto-1440-band1/2/3.png`、`proto-1440-tab2/3.png`、`proto-1440-fallback(-band1).png` 及 `prototype.html` L46、L211-212、L672-674、L768-826、L975-1016、L1095-1184；`design.md` L116-117、L215-244 | **closed** |
| `R1-W2` | 保留 `#### Scenario: 协作示例与真实工作明确区分` 原锚点并移除长期契约 4 处硬编码秒数 | `specs/im/auth-tenancy.md` L16、L20 与 `docs/specs/im/spec.md:15` 对齐 | **closed** |
| `R1-W3` | 补 `im-http-query.ts` 登记 `/media` 与 `/media/*` `open: true`；补 `preload="none"` 延迟定位、`<video onPlay>` 互斥与起播卸载覆盖层 | `design.md` L11、L21、L114、L125-126、L174、L179-186 | **closed** |
| `R1-W4` | 补 3 项跳过判据、Air→Mini 跨机离线转码与原子传输、只读 1 KB `GET`（`-r 0-1023`）探测、staging 清理与部署留档 | `deployment-prompt.md` L14-19、L24、L29-47、L52-57；`design.md` L276、L282 | **closed** |
| `R1-R1`–`R1-R4` | 作用域隔离并保护 `.crew-dialog*`；抽 `static-range.ts`；验证 390px H1 逗号断行；统一 `/media/*` 写法 | `design.md` L8-12、L24、L29、L44、L69；`proto-390-top.png` | **closed** |

### Issues

无（`0 CRITICAL / 0 WARNING`）。

### Recommendations

- **`R2-R1`**：**移动端实录封面控条微调（可选打磨）**。[proto-390-full.png](evidence/proto-390-full.png) 中 `390px` 窄屏下实录 16:9 缩略图内的 `.walk-overlay`（`▶ 从当前章节播放（00:00）` 与 `真实界面实录 · 02:08`）折成了两行，略占小屏缩略图高度；实施 `showcase-videos.css` 时在 `@media (max-width: 560px)` 下可适当收紧两枚胶囊的字号与内边距（如 `12px` / `7px 12px`），使其单行贴底并露出更多真实 IM 界面画面。
