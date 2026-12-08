# feat-891: 官网首页双视频融入与结构体验升级 — 技术方案

> 对齐: spec.md v1（含 Q4 纯白克制科技品牌视觉方向）

## Changelog

- **v2/v4（回应 Gate 2 Round 1/2 审查与 Q4 视觉/文案校准）**：
  - **视觉体系升级（Q4）**：彻底去除大面积紫色背景及深紫大块按钮带来的审美疲劳，建立 **92%+ 纯白（`#FFFFFF`）与暖日光画廊白（`#FAF8F3`）底色 + 暖炭黑（`#181715`）排版与主行动按钮 + 奶黄（`#FFF0B5` / `#3F300B`）温暖视觉主角（次 CTA「打开网页版」、实录播放钮、步骤徽标、当前设备标识、个人助手气泡）+ 极浅淡紫（`#F5F2FC` / `#EDE7FA` / 柔和鸢尾紫 `#5D4A96`）轻盈高亮**；与 Logo、软件 `global.css` 及两支视频一脉相承；严格限定首页视觉作用域（`.public-home` / `.product-header--home`），保留跨页复用的 `.crew-dialog*` 与认证页/Desktop 顶栏样式（`R1-R1`），并在 `<=560px` 收紧实录底边双胶囊（`R2-R1`）。
  - **分离静态封面与 `/media/*` 命名空间（`R1-C1`）**：将两张随包 WebP 封面迁至 Vite 模块资产 `src/IM/frontend/src/features/home/assets/{hero-poster,walkthrough-poster}.webp`（构建输出 `/assets/<name>-<hash>.webp`，自动享受不可变缓存），`/media/*` 单一归属管理员外部目录 `IM_PUBLIC_MEDIA_DIR` 托管的两支 `.mp4`。
  - **全 SPA 路由注入 `publicMedia` bootstrap、共享 `realpath` 校验与 `vite dev` 回退（`R1-C2`）**：在 `server.ts` 随 `publicInstallScript` 对**全部 SPA HTML 路由**统一在 `<div id="root">` 之前注入 `renderBootstrap(publicMedia, ...)`；抽取共享模块 `apps/im-server/src/static-range.ts` 供 `desktop-downloads.ts`、`public-media.ts` 与 `inspectPublicMedia` 共用（`R1-R2`）；前端补充 `import.meta.env.DEV && !import.meta.env.VITEST` `HEAD /media/...` 探测回退。
  - **查询参数开放与 `<video preload="none">` 章节定位/互斥闭环（`R1-W3`）**：在 `packages/product-contracts/src/im-http-query.ts` 登记 `GET /media` 与 `GET /media/*` 为 `{ ...noQuery, open: true }`；补全 `preload="none"` 首次选章的同手势 `play()` + `loadedmetadata` 一次定位、`<video onPlay>` 原生控件互斥回调与起播后隐藏自定义覆盖层。
  - **原型与体验细节收口（`R1-W1`、`R1-R3`、`R1-R4`）**：对齐 `<=1050px` 汉堡菜单、视口高度自适应 Hero 画框使 `1440×900` 完整展示橡木桌面与 `观看品牌宣传片 01:00` 标牌、降级态非交互 `<figure>` + 可点击锚点与静态 `<ol>` 章节、补齐 Tab 2 交互、sticky `scroll-margin-top: 84px`、`hero-default-actions` 无下载包分支 CTA、卡片内 `MacInstallGuide`/`windowsConnect` 链接、6 问 FAQ、移动端中文 H1 逗号自然断点、统一 `/media/*` 写法并刷新全套截图。
  - **delta-spec 与部署提示词修订（`R1-W2`、`R1-W4`）**：保留 `docs/specs/im/auth-tenancy.md` 原有 `#### Scenario: 协作示例与真实工作明确区分` 锚点并去除长期契约硬编码秒数；在 `deployment-prompt.md` 与 Runbook 补齐跳过判据、跨机离线转码原子传输（Air → Mini）、只读 1 KB `GET`（`-r 0-1023`）探测、staging 清理与部署留档。

## 现状分析

### 涉及范围

- **共享契约（`packages/product-contracts/src/`）**：
  - `im-http-routes.ts`、`im-service-http.ts`：登记公开静态媒体展示路由 `/media` 与 `/media/*`（`GET` / `HEAD`）。
  - `im-http-query.ts`：为 `GET /media` 与 `GET /media/*` 登记 `{ ...noQuery, open: true }`（与 `/downloads`、`/downloads/*` 一致，防止带缓存查询参数请求被 `validateImQuery` 400 拒绝）。
  - `im-bootstrap.ts`：新增首页媒体可用性 HTML bootstrap 契约 `publicMedia`（`id: 'nano-public-media'`），与既有 `publicInstall` 同构，浏览器零额外首屏 API 探测。
- **中心服务（`apps/im-server/src/` 及 `tests/`）**：
  - 抽取 `static-range.ts`：提取 `desktop-downloads.ts` 的 `resolveSafeFile`（`realpath` 常规文件防符号链接逃逸）、`parseByteRange`、`ETag` / `If-Range`、`206 Partial Content` 与 `416` 公共实现，供 `desktop-downloads.ts` 与 `public-media.ts` 复用。
  - 新增 `public-media.ts`：提供管理员配置的公开媒体目录分发（`IM_PUBLIC_MEDIA_DIR` / `options.publicMediaDir`）及 `inspectPublicMedia(publicMediaDir)`（直接复用 `resolveSafeFile`），按严格 `.mp4` 白名单提供 `GET/HEAD /media/*`。
  - `server.ts`、`json-response.ts`：挂载 `registerPublicMedia`；在**全部 SPA HTML 路由**的 `<div id="root">` 之前随 `publicInstallScript` 一并注入 `renderBootstrap(publicMedia, ...)`；在静态文件 MIME 表补充 `.webp` / `.jpg` / `.vtt`；允许 `/media/` 的 `416` 空负载通过错误校验钩子。
- **Web 官网前端（`src/IM/frontend/src/features/home/`、`src/IM/frontend/src/i18n/`、`src/IM/frontend/vite.config.ts`）**：
  - 随包前端模块封面：`src/IM/frontend/src/features/home/assets/hero-poster.webp`（~101 KB）与 `src/IM/frontend/src/features/home/assets/walkthrough-poster.webp`（~45 KB），经 Vite ES 模块静态导入构建为 `/assets/<name>-<hash>.webp`（走 `server.ts` 不可变静态资产通道，与 `/media/*` 彻底零冲突）。
  - 官网纯白克制视觉体系重构（仅作用于 `.public-home` / `.product-header--home`，保护认证页、Desktop 壳顶栏及 `src/IM/frontend/src/desktop/mac-install-guide.tsx` 复用的 `.crew-dialog-overlay` / `.crew-dialog` / `.crew-dialog-close` 与 `crewdenHome.close`）：
    - 重构 `public-home-page.tsx` / `public-home.css`、`product-header.tsx` / `product-entry.css`、`product-story.tsx` / `product-story.css`、`public-download-section.tsx` / `public-download-section.css`；
    - 新增双视频组件 `showcase-videos.tsx` / `showcase-videos.css`（Hero 宽银幕品牌片舞台 + Radix Dialog 炭黑沉浸影院 + 深度研发实录原位播放器与 4 章节交互导航 + 互斥播放协调 + `DEV` 回退探测）；
    - 新增核心特性互动展台 `feature-showcase.tsx` / `feature-showcase.css`（取代旧版 `team-scene.tsx` 与 `companion-scene.tsx` 及其 CSS）；
    - `vite.config.ts` 增加 `/media` 代理指向 `IM_PROXY_TARGET`。
  - 同步 `zh.json` / `en.json` 文案及前端单测（完整保留 `public-download-section.test.tsx`，替换 `team-scene.test.tsx` 为 `feature-showcase.test.tsx` 并新增 `public-home-showcase.test.tsx`）。
- **媒体 Web 发行准备脚本与部署指引**：
  - `scripts/prepare_homepage_media.py`：将原片 `output/crewden-hero-film/out/crewden-hero-en.mp4`（38.2 MB，`color_space=unknown`）与 `output/crewden-walkthrough-v4/out/crewden-walkthrough-v4.mp4`（60 MB，`yuvj420p`）一键转码输出标准 Web 发行版（`yuv420p` + `bt709` + `+faststart`，品牌片 ~12–16 MB、实录 ~22–28 MB）至指定媒体目录并带 `--check` 校验。
  - [deployment-prompt.md](deployment-prompt.md)：生产实例部署公开媒体目录与 `IM_PUBLIC_MEDIA_DIR` 的一次性迁移提示词。

### 既有约束

- **架构红线（`AGENTS.md`）**：不引入额外媒体 HTTP 服务或第三方 CDN 依赖；`src/IM/frontend/dist/` 不提交；大体积 MP4 视频不提交进 Git 仓库。
- **路由与查询契约门禁（`apps/im-server/tests/contract-inventory-routes.test.ts`）**：Fastify 挂载的所有路由必须与 `packages/product-contracts/src/im-http-routes.ts` 双向一致，并通过 `compareImRoutes` 全部 4 个部署 profile 检查；所有路由受 `validateImQuery` 校验，因此 `im-http-query.ts` 须同步登记 `/media` 与 `/media/*`。
- **CSP 与安全边界（`apps/im-server/src/server.ts`）**：HTML 响应默认 `default-src 'self'`，同源 `/media/*` 与 `/assets/*.webp` 天然满足同源策略无需放宽 CSP；`inspectPublicMedia` 与 `GET/HEAD /media/*` 共用同一 `realpath` + 常规文件防逃逸校验。
- **跨页组件样式契约（`R1-R1`）**：`ProductHeader` 服务于 `/login`、`/register`、`/onboarding`、`/bind/confirm` 与 Desktop 紧凑顶栏；`MacInstallGuide` 直接复用 `.crew-dialog-overlay` / `.crew-dialog` / `.crew-dialog-close` 与 `crewdenHome.close`。重构须完整保留这些类名与译文键，并将纯白粘性顶栏样式严格限定在首页容器/修饰类下。
- **既有官网契约（`docs/specs/im/auth-tenancy.md`）**：`/` 恢复有效会话自动跳转 `/chat` 或 `/membership`，Desktop 壳内未登录跳 `/login`，`/about` 常驻可见；智能设备检测推荐下载、Mac 安装说明弹窗、Windows 连接链接、iOS 未配置 `IM_IOS_DOWNLOAD_URL` 时显示「即将上线」、`UserMenu` 指向 `/about#download`、三步开启前提与 6 问 FAQ、键盘无障碍与减弱动效均须保持不回归。

### 可复用能力

- **`apps/im-server/src/desktop-downloads.ts` → 抽取 `static-range.ts`**：提取已验证的 `resolveSafeFile`、`byteRange`、`Accept-Ranges: bytes`、`206 Partial Content`、`ETag` / `If-Range`、`416`、`HEAD` 实现供 `desktop-downloads.ts` 与 `public-media.ts` 共享，消除双份安全与分页代码分叉。
- **`packages/product-contracts/src/im-bootstrap.ts`（`renderBootstrap` / `readBootstrap`）**：**直接复用**。新增 `publicMedia` 契约，在全部 SPA HTML 路由 `<div id="root">` 前随 `publicInstall` 一并内联注入。
- **`@radix-ui/react-dialog`（已在 `public-home-page.tsx` 使用）**：**直接复用**。用于构建品牌片炭黑沉浸影院 Lightbox（焦点陷阱、`Esc` 关闭、遮罩关闭、关闭后焦点回还触发按钮）。
- **`public-download-section.tsx`（`HeroDownloadActions`、`PublicDownloadSection`、`detectVisitorPlatform`、`MacInstallGuide`）**：**沿用并重排布局位置**。保留全部设备识别逻辑、`data-testid`、卡片内链接与真实状态呈现，将下载区移至核心特性之后的转化收口区。
- **`team-scene.tsx` 与 `companion-scene.tsx`**：**替换为统一的 `feature-showcase.tsx`**，将其核心协作心智吸收升级为 3 标签真实风格互动展台。

### 相关历史

- `docs/changes/archive/feat-773-crewden-first-use/`：确立了 Crewden 官网首个完整版本及 `docs/specs/im/auth-tenancy.md` 官网条款。
- `docs/changes/archive/feat-835-private-desktop-release/`：增加了 `desktop-downloads.ts`（`Range/206` 下载分发）、`publicInstall` bootstrap 与多端下载区 `PublicDownloadSection`。本 unit 直接延续其安全静态分发与 HTML bootstrap 模式。

## 架构总览

```text
[管理员外部媒体目录 IM_PUBLIC_MEDIA_DIR]  <── scripts/prepare_homepage_media.py (yuv420p/bt709/faststart)
   ├─ crewden-hero-en.mp4 (~14 MB)
   └─ crewden-walkthrough-v4.mp4 (~24 MB)
            │
            ▼ (static-range.ts: realpath + 常规文件 + 白名单 + GET/HEAD + Range 206 + ETag/If-Range)
[apps/im-server]
   ├─ public-media.ts ──► GET/HEAD /media/* (im-http-routes.ts + im-http-query.ts open:true)
   ├─ server.ts (静态资产 /assets/*.webp ──► 随 Vite 构建产出，与 /media/* 零冲突)
   └─ server.ts (全部 SPA HTML 路由 <div id="root"> 前)
         ──► 注入 <script id="nano-public-media"> + <script id="nano-public-install">
            │
            ▼ (生产 0 额外探测；vite dev 缺 bootstrap 时自动 HEAD /media/... 回退探测)
[src/IM/frontend/src/features/home/PublicHomePage (.public-home 纯白画廊视觉体系)]
   ├─ ProductHeader (.product-header--home: 64px 粘性纯白半透明 · <=1050px 汉堡菜单 · 4 锚点 + 双语 + 登录/注册)
   ├─ Act 1 · Hero + BrandCinemaStage (#FFFFFF 纯白背景)
   │     ├─ 居中编辑排版 (炭黑 H1 含移动端逗号自然断点 + 产品定义 + 智能主次 CTA + 无安装包降级 CTA)
   │     └─ 视口高度自适应 16:9 品牌片舞台 (Vite ES 导入 hero-poster.webp)
   │           ├─ 媒体就绪：可点击 <button> ──► Radix Dialog 深炭黑影院播放 /media/crewden-hero-en.mp4
   │           └─ 未部署降级：非交互 <figure> + 可点击次级锚点 (<a href="#capabilities">)
   ├─ Act 2 · WalkthroughShowcase (#walkthrough · #F7F7F8 极浅中性灰)
   │     ├─ 左 1.58fr: 16:9 原位实录播放器 (walkthrough-poster.webp, preload="none", 底部玻璃控条，起播即卸载覆盖层)
   │     └─ 右 1fr: 媒体就绪为 4 章节可点击时间轴 (00:00 / 00:35 / 01:09 / 01:42)；降级态为非交互 <ol> 静态 4 阶段摘要
   ├─ Act 3 · FeatureShowcase (#capabilities · #FFFFFF 纯白)
   │     ├─ Tab 1: 共享房间协作 (真实 Crewden 气泡 + 人类拍板确认与重置交互)
   │     ├─ Tab 2: 个人助手 vs 专职同事 (角色切换 + 3 聊天切换 = 6 组真实场景 + 记忆唤起与私聊/群聊边界)
   │     └─ Tab 3: 本机执行与确认边界 (电脑在线/离线切换 + 三大真实边界)
   ├─ Act 4 · Getting Started & Download (#getting-started + #download · #F7F7F8 极浅中性灰)
   │     ├─ 3 步开启流程 + 运行前提说明
   │     └─ PublicDownloadSection (macOS 含安装说明 / Windows 含连接此 IM / iOS / 轻量后台节点折叠 / 网页版入口)
   ├─ Act 5 · FAQ (#questions · 全部 6 问 · #FFFFFF 纯白)
   └─ Footer
```

**Before / After 关键变化**：
- **Before**：大面积淡紫（`#EEE9FB` / `#F5F2FB`）页面底色 + 左栏 6 层混排与右栏 `720px` 假纸片拼贴 → 紧贴巨大的 `#download` 墙 → `TeamScene` 抽象 SVG 图 → `CompanionScene` 重复演周三改周五 → `#getting-started` → FAQ（总高 `4826px`，手机 `6964px`，无真实视频，视觉显得繁杂缺乏顶级科技公司克制感）。
- **After**：95% 纯白与极浅建筑中性灰画廊视觉（`<3%` 品牌紫点缀）+ 视口适配 Hero 宽银幕品牌片舞台 → 2 分钟真实产品实录与 4 章节直跳 → 统一精良的 3 标签核心特性互动展台 → 三步上手与多端下载合流收口 → 6 问 FAQ（总高 `~4000px`，手机 `~5670px`，首屏 `1440×900` 完整自明展示橡木桌面与片名标牌）。

## 关键决策

1. **采用「纯白暖灰画廊底 + 暖炭黑主按钮 + 奶黄主角 + 极浅淡紫点缀」，零深紫疲劳且完整延续品牌双主色**
   - **理由**：回应用户多轮审美校准——彻底去除大面积紫底和饱和深紫按钮带来的通用 AI 创业公司疲劳感，用纯白 `#FFFFFF` 与日光暖灰 `#FAF8F3`（类 Anthropic / Apple 质感）托住页面呼吸感，暖炭黑 `#181715` 承担权威排版与主按钮，让 Crewden 的**奶黄 `#FFF0B5`** 温暖领衔（次 CTA「打开网页版」、实录播放钮、步骤标、`当前设备`、个人助手），同时以**极浅淡紫 `#F5F2FC`/`#EDE7FA` + 柔和鸢尾紫 `#5D4A96`** 轻盈点缀激活章节与专职角色，做到“零深紫疲劳，又一眼就是 Crewden”。
   - **作用域隔离**：新纯白轻盈体系严格限定在 `.public-home` 与 `.product-header--home` 下，不污染 `/login`、`/register`、`/onboarding`、Desktop 紧凑顶栏及跨页复用的 `MacInstallGuide`（`.crew-dialog*`）。

2. **彻底分离随包 WebP 封面（Vite `/assets/*`）与外部 MP4 视频目录（`/media/*`）**
   - **理由**：`apps/im-server/src/server.ts:440-453` 仅在 `setNotFoundHandler` 中回退服务前端 `dist/` 静态文件，其优先级低于显式注册的 Fastify `/media/*` 路由。若封面放在 `public/media/*.webp`，将被 `public-media.ts` 遮蔽并在任意环境返回 `404`。改为前端 ES 模块导入 `src/features/home/assets/*.webp` 后，Vite 自动产出带内容哈希的 `/assets/<name>-<hash>.webp`（走不可变静态缓存 + 补 `.webp` MIME），`/media/*` 100% 专属管理员外部目录 `IM_PUBLIC_MEDIA_DIR` 中的两支 `.mp4`。
   - **拒绝备选**：在 `public-media.ts` 里手动 fallback 去读 `frontendDistDir`（耦合两套资产域且破坏 Vite 哈希缓存）。

3. **在全部 SPA HTML 路由的 `<div id="root">` 前注入 `publicMedia` bootstrap，并为 `vite dev` 提供 `HEAD` 回退**
   - **理由**：用户会从 `/login`、`/register`、`/chat`（`UserMenu`「下载客户端」`/about#download`）经 React Router 端内跳转至 `/about`，不会触发浏览器整页重载；若仅在 `/` 和 `/about` 注入 bootstrap，端内跳转用户将误进降级态。随 `publicInstallScript` 在 `server.ts:454-508` 对全部 SPA HTML 统一在 `<div id="root">` 前注入 `publicMedia`，可保证任意入口进入官网状态一致。同时，前端在 `import.meta.env.DEV && !import.meta.env.VITEST` 且 `readBootstrap` 为 `null` 时对两支 `/media/*.mp4` 发 `HEAD` 探测（复用 `public-download-section.tsx` 模式），令 `vite.config.ts` `/media` 代理在本地开发真实可用。

4. **两支视频采用“炭黑影院 Lightbox 品牌片 + 原位章节实录”的差异化承载、`preload="none"` 延迟定位与原生控件互斥协调**
   - **理由**：品牌片追求电影情绪冲击，放在视口高度适配的居中 16:9 宽银幕画框 + 炭黑沉浸 Modal；2 分钟研发实录服务于理性考察，放在第二幕左 1.58fr 原位播放器 + 右 1fr 4 章节时间轴。采用 `preload="none"` 防止首屏预拉几十 MB 视频流；首次点击非 `00:00` 章节时在同一用户手势内触发 `play()` 并通过一次性 `loadedmetadata` 定位 `currentTime`，兼容 Safari/WebKit；同时监听两支 `<video onPlay>` 原生播放事件同步 `activeVideo` 并在起播后隐藏自定义覆盖层，确保互斥不串音且不遮挡原生控制栏。

5. **Hero 无下载包分支（`hero-default-actions`）与降级态语义彻底收口**
   - **理由**：当访客处于 Linux、iOS 即将上线或未发布对应桌面安装包时，Hero 主按钮为「创建账号」（已登录态为「进入工作空间」），次按钮改为平滑滚动到 `#walkthrough` 的「观看 2 分钟产品实录」（绝不渲染两个重复的注册按钮）。当某支视频未部署时，Hero 渲染非交互 `<figure>` + 可点击次级锚点 `<a href="#capabilities">`，Walkthrough 渲染非交互 `<ol>` 静态 4 阶段摘要，彻底消除死按钮与无障碍误导。

## 接口与数据流

### 1. 共享契约变更（`packages/product-contracts`）

- **`im-service-http.ts` & `im-http-routes.ts`**：
  - `serviceHttp.media = read('/media')`、`serviceHttp.mediaAsset = read('/media/*')`（`GET`、`HEAD`，无条件常驻注册以维持 `contract-inventory` 4 个 profile 一致）。
- **`im-http-query.ts`**：
  - 为 `'GET /media'` 与 `'GET /media/*'` 登记 `{ ...noQuery, open: true }`，与 `/downloads`、`/downloads/*` 保持一致。
- **`im-bootstrap.ts`**：
  ```ts
  const publicMediaItem = z.object({
    video_url: z.string(),
    poster_url: z.string().optional(),
  });
  export const publicMedia = {
    id: 'nano-public-media',
    schema: z.object({
      hero: publicMediaItem.nullish(),
      walkthrough: publicMediaItem.nullish(),
    }),
  } as const;
  export type PublicMediaMaterials = z.output<typeof publicMedia.schema>;
  ```

### 2. 服务端公开媒体与共享分段发送模块（`apps/im-server/src/`）

- **共享模块 `static-range.ts`**：
  - `resolveSafeFile(rootDir, relativePath)`：拒绝空值、绝对路径、含 `..` 或反斜杠或嵌套路径（由调用方约定），通过 `realpath` 校验目标文件严格位于 `realpath(rootDir)` 内且 `stat.isFile()` 为真；不合法或不存在返回 `null`。
  - `sendStaticRangeFile(req, reply, filePath, options)`：统一实现 `Accept-Ranges: bytes`、`ETag`、`Last-Modified`、`Content-Type`、`Cache-Control`、`HEAD`、`Range: bytes=`、`If-Range`、`206 Partial Content` 与 `416 Range Not Satisfiable`。`desktop-downloads.ts` 与 `public-media.ts` 均复用此模块。
- **公开媒体模块 `public-media.ts`**：
  - **配置来源**：`options.publicMediaDir ?? process.env.IM_PUBLIC_MEDIA_DIR?.trim()`（无隐式默认目录）。
  - **严格白名单（仅 `.mp4`）**：
    - `crewden-hero-en.mp4` → `video/mp4`
    - `crewden-walkthrough-v4.mp4` → `video/mp4`
  - **接口行为**：
    - `GET /media` → `404 { detail: 'Media not found' }`。
    - `GET/HEAD /media/*`：匹配单层白名单文件名 → 调用 `resolveSafeFile(publicMediaDir, filename)` → 调用 `sendStaticRangeFile(..., { contentType: 'video/mp4', cacheControl: 'public, max-age=86400' })`；未配置目录、白名单外或路径穿越均返回 `404 { detail: 'Media not found' }`。
  - **可用性检查 `inspectPublicMedia(publicMediaDir)`**：
    - 复用同一 `resolveSafeFile` 分别检查 `crewden-hero-en.mp4` 与 `crewden-walkthrough-v4.mp4`，仅在 `realpath` 与常规文件校验通过时输出 `{ video_url: '/media/<file>' }`，否则为 `null`。
- **HTML Bootstrap 与静态资源 MIME（`apps/im-server/src/server.ts`、`json-response.ts`）**：
  - 在 `server.ts:454-508` 渲染**全部 SPA HTML 路由**时，随 `publicInstallScript` 一并在 `<div id="root">` 之前注入 `renderBootstrap(publicMedia, inspectPublicMedia(publicMediaDir))`。
  - `server.ts:413-422` 静态资产 MIME 表补充 `.webp: 'image/webp'`、`.jpg/.jpeg: 'image/jpeg'`、`.vtt: 'text/vtt'`。
  - `json-response.ts:20` 对 `/media/` 路径放行空负载 `416` 响应。
  - `src/IM/frontend/vite.config.ts` 增加 `/media` 代理指向 `IM_PROXY_TARGET`。

### 3. 前端媒体播放、章节延迟定位与互斥状态流

```text
PublicHomePage (.public-home)
  ├─ mediaState = readBootstrap(document, publicMedia)
  │     └─ 若为 null 且 import.meta.env.DEV && !import.meta.env.VITEST：
  │           并发 HEAD /media/crewden-hero-en.mp4 与 /media/crewden-walkthrough-v4.mp4，200/206 则启用对应项
  ├─ activeVideo: 'none' | 'hero' | 'walkthrough'
  ├─ BrandCinemaStage (Hero)
  │     ├─ 媒体就绪 (<button> 触发)：点击 -> setActiveVideo('hero') -> 打开 Radix Dialog Lightbox -> 播放 hero.video_url
  │     ├─ 监听 <video onPlay> -> 确保 setActiveVideo('hero')（即使用户直接点原生播放键亦同步互斥）
  │     ├─ Esc / 关闭 / 遮罩 / activeVideo !== 'hero' -> video.pause() -> 关闭 Dialog -> 焦点回还触发按钮
  │     └─ 未部署降级：渲染非交互 <figure> + <a href="#capabilities">（无死按钮）
  └─ WalkthroughShowcase (#walkthrough)
        ├─ 默认 poster={walkthroughPosterUrl}（Vite ES 导入）+ preload="none" + hasStarted=false
        ├─ 点击播放或 4 章节之一 (0 / 35 / 69 / 102s)：
        │     1) setActiveVideo('walkthrough')，记录 pendingSeekRef.current = targetSec，setHasStarted(true)
        │     2) 若 video.readyState >= 1 直接设置 video.currentTime = targetSec 并调用 video.play()
        │     3) 若 video.readyState === 0，在同一次用户手势内调用 video.play()（保障 Safari/iOS 手势授权），
        │        并由一次性 loadedmetadata 回调应用 pendingSeekRef.current 后清零
        ├─ 监听 <video onPlay> -> setActiveVideo('walkthrough') + setHasStarted(true)（起播后卸载自定义覆盖层，不遮挡原生控制栏）
        ├─ timeupdate -> 计算当前所处章节索引 -> 高亮右侧对应章节按钮
        ├─ 当 activeVideo === 'hero' -> 自动调用 walkthroughVideoRef.current?.pause()
        └─ 未部署降级：渲染静态封面 <figure> + 非交互 <ol> 四阶段摘要（无播放按钮、无死章节按钮）
```

### 4. Web 视频准备脚本（`scripts/prepare_homepage_media.py`）

- 输入：默认读取本仓 `output/crewden-hero-film/out/crewden-hero-en.mp4` 与 `output/crewden-walkthrough-v4/out/crewden-walkthrough-v4.mp4`（支持 `--hero-src` / `--walkthrough-src` 覆盖）。
- 输出至 `--out-dir <dir>`：
  - `crewden-hero-en.mp4`：`libx264 -preset slow -crf 21 -profile:v high -level 4.2 -pix_fmt yuv420p -colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range tv -movflags +faststart`，音频 AAC 192k（体积从 38.2 MB 压缩至 ~12–16 MB，修复 `color_space=unknown`）。
  - `crewden-walkthrough-v4.mp4`：同上参数（体积从 60 MB 压缩至 ~22–28 MB，修复 `yuvj420p` full-range 浏览器灰阶偏差）。
- `--check` 校验 `ffprobe` 编解码、像素格式、色彩元数据及 `moov` 位于 `mdat` 之前（`faststart`）。

## 前端原型

- **要通过原型判断的设计决定**：
  1. 切换为 **95% 纯白 + 极浅中性灰 + 炭黑排版/按钮 + `<3%` 品牌紫点缀** 后，整体观感是否达到 Apple / OpenAI / Linear 级克制高级感，彻底消除大面积紫色背景带来的廉价感；
  2. 首屏 Hero 舞台在 `1440×900`（桌面）、`1024×800`（平板含汉堡菜单）与 `390×844`（手机含中文 H1 逗号自然断点）下，能否在首屏完整呈现标题、CTA、阳光橡木桌面与 `观看品牌宣传片 01:00` 标牌；
  3. 第二幕「左 1.58fr 实录播放器 + 右 1fr 4 章节时间轴」底部控条是否完全不遮挡真实 IM 界面主体，且媒体未部署时平滑切为静态 `<ol>` 摘要无死按钮；
  4. 第三幕 3 标签 `FeatureShowcase`（Tab 1 协作拍板 / Tab 2 PA vs 专职同事 × 3 聊天 = 6 组交互 / Tab 3 电脑在线离线切换）与第四幕三步上手 + 三端下载合流是否信息清晰、既有链接（Mac 安装说明、Windows 连接）与 6 问 FAQ 完整保留。
- **原型入口**：[prototype.html](prototype.html)（含顶部外层独立原型控制条，可一键切换「媒体已部署态」与「媒体未部署降级态」）。
- **用户目标与体验方案**：让访客在纯白画廊节奏下顺畅完成「首屏 1 分钟品牌片心动 → 2 分钟真实研发实录信服 → 3 标签核心特性互动验证 → 三步上手与多端下载转化 → 6 问 FAQ 消除顾虑」；Web 与 Desktop 共享前端界面（Desktop 未登录仍按既有规则跳 `/login`）。
- **用户需要判断的问题**：纯白克制科技品牌视觉方向、Hero 首屏画框比例、双视频分工与 3 标签特性展台清晰度。
- **呈现方式与覆盖范围**：整页增量原型 v2（覆盖 64px 纯白粘性顶栏与 `<=1050px` 汉堡入口、Act 1 Hero + 炭黑影院 Modal、Act 2 深度实录与 4 章节、Act 3 三标签完整交互展台、Act 4 三步上手与三端下载卡片及既有链接、Act 5 完整 6 问 FAQ 与页脚）。
- **交互边界**：顶部炭黑细条标明“原型 v2（纯白克制科技品牌视觉）· 仅设计对齐”，内含媒体已部署/降级切换；影院 Modal、4 章节切换、3 标签切换、Tab 1 人类确认/重置、Tab 2 角色×3 聊天 6 组切换与 Tab 3 在线/离线切换均可真实点击，视频本体以真实 WebP 封面占位，不接后端。

### 现有 UX grounding

| 当前产品入口 | 画面与操作基线 | 沿用或改善的体验及原因 | 本次设计 |
|---|---|---|---|
| `/` 与 `/about` 顶部导航（`ProductHeader`） | 实测 `100px` 高，大面积淡紫背景，4 个旧锚点 + 双语 + 登录/创建账号；`<=1050px` 隐藏导航并显示汉堡按钮 | **沿用** Crewden 品牌标识、键盘双语切换与 `<=1050px` 汉堡抽屉；**改善** 首页限定为 `64px` 粘性纯白半透明顶栏并更新 4 锚点，不改认证页与 Desktop 壳顶栏 | `.product-header--home` 粘性纯白顶栏，4 锚点更新为 `产品实录 / 核心特性 / 客户端下载 / 常见问题`，`scroll-margin-top: 84px` |
| `/` 与 `/about` 首屏 Hero（`PublicHomePage`） | 实测大面积淡紫底 + 左栏 6 层混排 + 右栏 `720px` 歪斜纸片拼贴（含 `8–10px` 蚂蚁字） | **沿用** 智能 OS 主次下载 CTA、Mac 安装说明与全平台入口；**彻底改善** 切至纯白画廊底色，居中炭黑排版 + 视口高度适配 16:9 品牌片舞台 | 居中纯白 Hero + 智能主次 CTA（无下载包时主 CTA 创建账号、次 CTA 查看产品实录）+ `min(100%, calc((100svh - 395px) * 16 / 9))` 宽银幕画框，点击进炭黑影院 Modal |
| 第二屏 `#download` 与第五屏 `#getting-started` | 实测下载墙紧插 Hero 下方（桌面 `543px`、手机 `1187px`）且大面积淡紫底，与底部三步上手割裂 | **沿用** 全部智能设备高亮、Mac 安装说明弹窗（保留 `.crew-dialog*`）、Windows 连接此 IM 链接、iOS 即将上线与轻量后台节点折叠；**改善** 移至特性展台之后与三步上手合流 | 第四幕 `#F7F7F8` 浅中性灰区先呈 3 步开启，紧接纯白圆角下载卡片盒并保留 `#download` 锚点 |
| 第三屏 `TeamScene` 与第四屏 `CompanionScene` | 实测 `TeamScene` 为 `1067px` 抽象 SVG 连线图，观感像禁用未加载；`CompanionScene` 重复演“周三改周五” | **保留核心价值并全面升级**：用 2 分钟真实研发实录替代抽象 `TeamScene`，将多角色协作拍板 + PA/专职跨聊记忆 + 本机执行边界整合为精良互动展台 | Act 2 真实产品深度实录 + 4 章节导航；Act 3 统一纯白画廊风 3 标签 `FeatureShowcase` |

### 原型对齐契约

| 原型区域 / 状态 | 对齐级别 | 产品入口 | 必验 viewport / 状态 | 下游验收投影 |
|---|---|---|---|---|
| 纯白画廊视觉体系 + Hero 视口适配宽银幕品牌片舞台与炭黑影院 Modal（含无媒体降级非交互 `<figure>` 与无下载包分支 CTA） | `must-match` | `/`、`/about` | `1440×900`、`1024×800`（含汉堡按钮）、`390×844`（含 H1 逗号断点）；有媒体/无媒体、打开/Esc 关闭影院、中英文 | M1 `[reviewer]` #1、`[worker]` #2 |
| 深度研发实录非对称双栏（左原位播放器底部控条 + 右 4 章节时间轴 + `preload="none"` 首次选章定位 + 互斥播放 + 降级静态 `<ol>`） | `must-match` | `/about#walkthrough` | `1440×900`、`1024×800`、`390×844`；点击非 00:00 章节首次起播定位、播放中自动高亮、原生播放键互斥、无媒体静态 `<ol>` 降级态 | M1 `[reviewer]` #2、`[worker]` #2 |
| 3 标签核心特性互动展台（Tab 1 协作拍板 / Tab 2 PA vs 专职 × 3 聊天 / Tab 3 电脑在线离线边界） | `must-match` | `/about#capabilities` | `1440×900`、`390×844`；3 个 Tab 切换、人类确认与重置、角色与 3 聊天全部可切、在线/离线切换、减弱动效无自动跳步 | M1 `[reviewer]` #3、`[worker]` #2 |
| 三步上手与多端客户端下载合流收口（保留智能设备识别、Mac 安装说明、Windows 连接、iOS 即将上线、后台节点折叠与 6 问 FAQ） | `must-match` | `/about#getting-started`、`/about#download`、`/about#questions` | `1440×900`、`390×844`；macOS/Windows/iOS 识别态与未发布态、顶部/Hero/`UserMenu`（跨 SPA 路由）跳转 `#download`、`scroll-margin-top` 防遮挡 | M1 `[reviewer]` #4、`[worker]` #1 & #2 |
| 顶栏汉堡菜单展开抽屉与 FAQ `<details>` 交互 | `may-adapt` | `/about` | `1024×800`、`390×844`；沿用现有 `ProductHeader` 抽屉与 `<details>` 语义 | M1 `[reviewer]` #4 |
| 真实视频解码帧内容与浏览器原生 `<video controls>` 样式 | `out-of-scope` | `/media/*` 真实视频流 | 原型以静态 WebP 占位；真实产品由浏览器原生 `<video controls>` 经 `206 Partial Content` 流式播放 | M1 `[reviewer]` #1 & #2、`[worker]` #1 |

### 原型走查

- **实际渲染与走查范围**：使用无头 Chromium 对纯白画廊版 `prototype.html` v2 实测渲染全部关键视口与状态：`1440×900`（净首屏、含原型条首屏、全页 `4004px`、影院 Modal、Act 2 实录、Act 3 Tab 1 / Tab 2 专职切换 / Tab 3 离线切换、Act 4 上手与下载、媒体未部署降级首屏与降级实录）、`1024×800`（确认 `<=1050px` 汉堡菜单可见）、`390×844`（手机首屏与全页 `5670px`），全部视口横向溢出均为 `0px`。
- **代表性截图（已逐张实查）**：
  - 净产品首屏（桌面 `1440×900`，橡木桌面与 `观看品牌宣传片 01:00` 完整落于首屏内）：[proto-1440-top-clean.png](evidence/proto-1440-top-clean.png)、[proto-1440-top.png](evidence/proto-1440-top.png)
  - 平板 `1024×800`（验证 `<=1050px` 汉堡菜单按钮可见）：[proto-1024-top.png](evidence/proto-1024-top.png)
  - 手机 `390×844`（首屏 H1 逗号自然断点 + 全页无横向溢出）：[proto-390-top.png](evidence/proto-390-top.png)、[proto-390-full.png](evidence/proto-390-full.png)
  - 炭黑沉浸影院 Modal：[proto-1440-modal.png](evidence/proto-1440-modal.png)
  - Act 2 实录（底部玻璃控条零遮挡 IM 顶部）与 Act 3 Tab 1/2/3 与 Act 4 收口：[proto-1440-band1.png](evidence/proto-1440-band1.png)、[proto-1440-band2.png](evidence/proto-1440-band2.png)、[proto-1440-tab2.png](evidence/proto-1440-tab2.png)、[proto-1440-tab3.png](evidence/proto-1440-tab3.png)、[proto-1440-band3.png](evidence/proto-1440-band3.png)、[proto-1440-full.png](evidence/proto-1440-full.png)
  - 媒体未部署降级态（Hero 非交互 `<figure>` + 可点击锚点；Walkthrough 静态 `<ol>` 无死按钮）：[proto-1440-fallback.png](evidence/proto-1440-fallback.png)、[proto-1440-fallback-band1.png](evidence/proto-1440-fallback-band1.png)
- **体验判断与修正记录**：
  1. 响应 Q4 彻底剔除淡紫底色后，首屏由紫调工作坊感跃升为纯白画廊级旗舰视觉，阳光橡木画面与炭黑排版形成强烈对比。
  2. v2 初次实测发现 `.chapter-rail-static` 的 `display: flex` 声明顺序覆写了 `.walk-fallback-only { display: none }` 且 Hero 画框底部略超出 `900px` 27px、实录左上角徽章略遮挡 IM 左侧搜索框 → 已全部修正并重跑截屏复核通过（`frame.bottom = 888 < 900` 含原型条、`848 < 900` 净首屏，`staticRailDisplayInLive = none`，实录顶部零遮挡）。
  3. 手机 `390×844` 顶部 H1 自然断行为「让 AI 同事，/ 加入你的团队。」且取消元信息孤立中点分隔，全页无溢出。
- **未验证项**：真实 `<video>` 经 `apps/im-server` `Range: bytes`（206）分段起播、`preload="none"` 首次选章定位、拖拽跳转与跨 SPA 路由跳转留待 M1 真实隔离实例中验证。

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
|---|---|---|---|
| `Web` | `native-sync` | 本次核心改动端：以纯白克制科技品牌视觉重构 `src/IM/frontend/src/features/home/` 官网首页、双视频播放与核心特性互动展台，消费 `publicMedia` bootstrap 与 `/media/*` 206 分段视频流。 | `vitest` 首页单测 + 前端构建 + 隔离真实服务桌面/平板/手机浏览器实测截屏 |
| `Desktop (macOS)` | `shared` | macOS Desktop 主窗口复用同一套 `src/IM/frontend` 构建产物，首页视觉样式不溢出到 Desktop 紧凑顶栏或 `MacInstallGuide`，未登录访问 `/` 自动跳 `/login` 与已登录进 `/chat` 逻辑不变。 | 复用 Web 单测与 `desktop-client.test.tsx` 回归验证，无需另行原生修改 |
| `Desktop (Windows)` | `shared` | Windows Desktop 主窗口复用同一套 `src/IM/frontend` 构建产物，同上保持登录与工作区路由不变。 | 复用 Web 单测回归验证 |
| `iOS` | `platform-exempt` | iOS 原生客户端不包含公开营销官网 `/` 与 `/about` 页面，也不消费 `/media/*` 或 `publicMedia` bootstrap。 | 无 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 不改动 `apps/node` 运行时、RPC 或 CLI 生命周期；仅在官网展示区保留既有轻量后台节点安装命令折叠入口。 | 无 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 代码、契约与前端体验综合审查（单独立 reviewer） | 1. 服务端 `static-range.ts` + `/media/*`（`Range/206`、`ETag`、`realpath` 防穿越、`404/416`、query `open: true`）、全 SPA 路由 `publicMedia` bootstrap、Vite `/assets/*.webp` 分离与前端实现是否符合 `spec.md` 与 `design.md`，且 `public-download-section`、`MacInstallGuide`、认证页/Desktop 顶栏无回归？<br>2. 在真实隔离服务与真实转码后的两支 MP4 上，桌面（`1440×900`）、平板（`1024×800`）与手机（`390×844`）纯白画廊视觉、中英双语、品牌片影院开关、实录 `preload="none"` 首次点选非 00:00 章节跳转/高亮、原生控件互斥、3 标签互动展台、跨 SPA 跳转 `/about#download` 与未部署降级态是否均达标？<br>3. `delta-spec`（保留锚点）与 `deployment-prompt.md` 是否与最终实现一致？ | `change-code-review` + `frontend-experience-review`（M1 实施收口阶段） | 冻结分支 diff + `packages/product-contracts` / `apps/im-server` / `src/IM/frontend` 全量受影响测试结果 + 隔离回环 `im-server` 携带真实转码 MP4 启动后的 Playwright 实测录证（含只读 1 KB `GET` 206 Range 核验、桌面/平板/手机截屏与降级态截屏）。 |

## 契约层增量 (delta-spec)

- `docs/specs/im/auth-tenancy.md`：见 [specs/im/auth-tenancy.md](specs/im/auth-tenancy.md)，更新 `Requirement: Web 官网首页提供可直接进入注册的产品介绍`，明确覆盖宽银幕品牌片（及未部署降级态）、真实产品深度实录与可点击任意章节时间点（含同源分段播放支持）、升级后的本地核心特性互动展台（保留 `#### Scenario: 协作示例与真实工作明确区分` 原锚点以确保 `docs/specs/im/spec.md:15` 不断链），以及三步上手与多端客户端下载合流收口的长期消费者保证；`docs/specs/im/spec.md` 索引条目与锚点均保持有效。

## 风险与回退

- **风险 1（Safari / 移动端视频播放失败、拖不动或首次点选非 00:00 章节回 0）**：**缓解**：`static-range.ts` + `public-media.ts` 完整覆盖 `HEAD`、`206`、`If-Range`、`416` 并配单元测试；`prepare_homepage_media.py` 强制输出 `yuv420p + bt709 + +faststart` 并内置 `ffprobe` 校验；前端使用同手势 `play()` + 一次性 `loadedmetadata` 定位。
- **风险 2（生产部署代码后忘记上传两支视频文件，或用户从 `/chat`/`/login` 端内跳转 `/about`）**：**缓解**：封面随前端打包进 `/assets/*.webp` 零 404；服务端对全部 SPA HTML 路由注入 `publicMedia` bootstrap，未部署或缺失时自动渲染非交互 `<figure>` 与静态 `<ol>` 章节，绝不出现破损播放器或死按钮；同时提供标准 [deployment-prompt.md](deployment-prompt.md)。
- **风险 3（两支视频同时播放串音或覆盖层挡住原生控制栏）**：**缓解**：由 `PublicHomePage` 持有唯一 `activeVideo` 状态并在点击及 `<video onPlay>` 原生播放回调中双向同步互斥，实录起播后卸载自定义覆盖层。
- **回退方案**：新增路由 `/media/*` 与 `publicMedia` bootstrap 均向后兼容且无数据库迁移；若需回退，整分支 revert 即可恢复旧版官网，不影响任何登录、聊天、下载或节点功能。

## 一次性部署迁移

存在一次性生产静态媒体部署步骤（在持有源片的开发机 Air 离线转码并校验后，原子传输两支标准 MP4 至生产 IM 主机 Mini 的公开媒体目录，配置 `IM_PUBLIC_MEDIA_DIR` 并平滑重启 `im-server`），详见 [deployment-prompt.md](deployment-prompt.md)（含跳过判据、只读 1 KB `GET` 206 核对、staging 清理与部署留档）。功能、幂等性与未部署降级验证均纳入 M1 隔离验收；设计阶段不操作生产环境。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离本地 `im-server`（含前端构建产物与本地转码测试媒体目录） | 终止本轮测试脚本启动的隔离 `im-server` 进程并确认端口释放 | 先在 worktree 内 `pnpm --filter @nano/product-contracts build && pnpm --filter @nano/im-server build && pnpm --filter @nano/im-frontend build`，运行 `python3 scripts/prepare_homepage_media.py --out-dir <tmp-media> --check`，再以 `IM_PUBLIC_URL=http://127.0.0.1:<port> IM_FRONTEND_DIST_DIR=<wt>/src/IM/frontend/dist IM_PUBLIC_MEDIA_DIR=<tmp-media> IM_DB_PATH=<tmp>/im.db node apps/im-server/lib/main.js serve --port <port>` 启动 | `curl -fsS http://127.0.0.1:<port>/health` 及 `curl -fsS -D - -o /dev/null -r 0-1023 http://127.0.0.1:<port>/media/crewden-hero-en.mp4` 返回 `206 Partial Content` |

**Review 驱动方式**：
1. 后端与契约验证：在 worktree 运行 `apps/im-server` 单测（含新增 `public-media.test.ts`、`contract-inventory-routes.test.ts`、`frontend.test.ts`、`desktop-downloads.test.ts`）。
2. 前端单测与构建：在 worktree 运行 `src/IM/frontend` 首页与桌面测试（`public-download-section.test.tsx`、`desktop-client.test.tsx`、新增 `public-home-showcase.test.tsx`、`feature-showcase.test.tsx`）与 `pnpm build`。
3. 真实浏览器多宽度体验实测：在隔离启动的 `im-server`（分别测“携带真实转码 MP4 目录”与“未配置媒体目录降级态”）上使用 Playwright Chromium 打开 `/`、`/about` 及从 `/login` 端内跳转 `/about`，在 `1440×900`、`1024×800`、`390×844` 及中/英文下实测：纯白画廊视觉、品牌片影院打开/播放/`206` 请求/`Esc` 关闭、深度实录首次点击非 00:00 章节跳转/高亮、原生控件互斥暂停、3 标签互动展台（含 Tab 2 角色×3 聊天、Tab 3 离线切换）、`#download` 跳转与全部既有下载交互，并保存可复核截图。

**验收前置**：本机已存在两支源视频（`output/crewden-hero-film/out/crewden-hero-en.mp4` 与 `output/crewden-walkthrough-v4/out/crewden-walkthrough-v4.mp4`）、`ffmpeg`/`ffprobe` 及 Playwright Chromium；无需生产账号或外网；验证结束后停止隔离进程并清理临时媒体与数据库目录。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 同源分段媒体分发与 Crewden 官网纯白双视频及核心特性升级 | 无 | - | `packages/product-contracts/src/`、`apps/im-server/src/`、`apps/im-server/tests/`、`src/IM/frontend/src/features/home/`（含 `assets/*.webp`）、`src/IM/frontend/src/i18n/`、`src/IM/frontend/vite.config.ts`、`scripts/prepare_homepage_media.py` | **[reviewer]** 1) 纯白画廊视觉体系严格限定于首页且不污染认证页/Desktop 顶栏/`MacInstallGuide`，首屏居中排版 + 视口适配 16:9 品牌片舞台在 `1440×900` 完整展示橡木桌面与片名标牌（`1024px` 含汉堡菜单、`390px` H1 逗号自然断点无溢出），点击可进炭黑影院流畅播放并 `Esc`/关闭即停且还焦点，无媒体时展示非交互 `<figure>` + 可点击锚点且无报错；2) 第二幕真实产品实录支持原位播放、`Range/206` 任意拖拽、`preload="none"` 首次点选非 00:00 章节精准定位与进度高亮、起播卸载覆盖层、原生播放键互斥不串音、英文自明标注、未部署降级静态 `<ol>` 无死按钮；3) 第三幕 3 标签 `FeatureShowcase` 视觉精良，Tab 1 协作拍板、Tab 2 PA vs 专职×3 聊天、Tab 3 电脑在线/离线切换全部工作，纯本地示例不发请求，减弱动效无自动跳步；4) 三步上手与多端下载合流收口，`#download` 含跨 SPA 路由入口直达且有 `scroll-margin-top` 防遮挡，完整保留设备识别、无安装包分支 CTA、Mac 安装说明、Windows 连接、iOS 即将上线、轻量节点折叠、6 问 FAQ、`/` 会话恢复与双语。<br>**[worker]** 1) 新增与既有单测全绿（含 `public-media.test.ts`、`contract-inventory-routes.test.ts`、`frontend.test.ts`、`desktop-downloads.test.ts`、`public-download-section.test.tsx`、`desktop-client.test.tsx`、`public-home-showcase.test.tsx`、`feature-showcase.test.tsx`），`product-contracts` / `im-server` / `frontend` 构建与类型检查全过；2) 用 `scripts/prepare_homepage_media.py --check` 实测转码两支源视频并在隔离 `im-server` 上完成桌面/平板/手机真实浏览器体验验收（含只读 1 KB `GET` 206 实测、跨 SPA 跳转与降级态），保存原型对照结论与代表截图至 unit；3) `scripts/docs_check.py` 与 `scripts/check_platform_parity.py` 通过。 |
