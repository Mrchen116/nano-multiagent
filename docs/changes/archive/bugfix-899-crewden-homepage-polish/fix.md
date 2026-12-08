# bugfix-899: Crewden 官网 `/about` 文案统一、SEO 元数据与视觉工艺打磨

## Relations

- Related: `feat-891` (`docs/changes/archive/feat-891-crewden-homepage-video-redesign`)

## 原始报告

用户针对上线页面 `https://im.nanoim.win/about` 发起官网评审后，明确点选以下 6 项修改范围，并要求严格守住边界、改完给出对比截图：

> [assistant-quote-1] 工程黑话和内部视角泄露进公开文案（Windows 卡片「安装后连接此 IM / Connect to this IM after installation」、macOS 卡片「轨迹直读秒开 / instant local file and trajectory access」、特性区主标题下「下方为可交互本地示例 · 不向服务器发送消息 / Interactive local previews · Sends nothing to any server」）——「你说这些我全部都同意。」
>
> [assistant-quote-2] SEO 和社交分享卡片几乎为零（`<head>` 缺少 `description`、`og:*`、Twitter Card、`canonical`、完整 `<title>`；切到简体中文后 `<html lang="en">` 未同步切换为 `zh-CN`）——「这个可以改下」
>
> [assistant-quote-3] 视觉系统与像素级工艺问题（顶栏主导航偏左 -90px；Webfont `Inter` 未加载且存在非标准字重 `610/620` 等；视觉语言模板感与 AI 四角星 `✨`；第二屏标题下沉/视频与章节悬空/奶黄播放钮与蒙层；第三屏卡片 02 空白洞；移动端 390px 高度过长、顶栏缺核心 CTA 且语言切换器焦点框突兀、中文副标题断词、移动端主 CTA 仍显示下载 Mac 版）——「这些也可以改」
>
> [assistant-quote-4] 英文版的本地化破绽（卡片 01 里 `Xiaoman` 头像 `M`、`Xiaoheng` 头像 `H` 与英文首字母不一致；`(+420 / -68)` 跨行拆断）——「可以改」
>
> [assistant-quote-5] 角色与核心品类词一致性（第二屏 `00:35`「产品助手阿舟」与第三屏卡片 01/03「阿舟 · 专职研发 / 研发同事」矛盾；全页混用「专职 AI 同事 / 专职 Agent / 专业数字员工 / 数字员工」及英文对应词）——「可以改」
>
> [assistant-quote-6] 英文版第二屏文案括号打补丁 `(narrated in Chinese with English chapters)`——「这个去掉」
>
> 「其他我没说的东西不用改。改完你要对比截图给我看」

## 现象 / 复现

在桌面端（`1440×900`）与移动端（`390×844`）的中/英双语视图下访问 `/about` 可稳定复现全部 6 类问题：

1. **内部黑话泄露**：
   - 下载区 Windows 卡片显示 `安装后连接此 IM` / `Connect to this IM after installation`；
   - macOS 卡片显示 `轨迹直读秒开` / `instant local file and trajectory access`；
   - 特性区 H2 下方显示 `下方为可交互本地示例 · 不向服务器发送消息` / `Interactive local previews · Sends nothing to any server`。
2. **SEO 与 `<html lang>` 缺失**：
   - `src/IM/frontend/index.html` 仅含 `charset` 与 `viewport`，`<title>` 为裸词 `Crewden`，缺少 `description`、`og:*`、`twitter:*`、`canonical`；
   - 切换语言到简体中文后，`document.documentElement.lang` 仍停留在 `"en"`。
3. **视觉与排版工艺缺陷**：
   - 顶栏 `.product-header--home .product-header-inner` 使用 Flex + `margin-left: auto`，因左侧品牌（113px）远窄于右侧操作区（294px），导致居中的 `.product-nav` 相对页面中轴偏左 **90px**；
   - `.public-home` 声明了 `'Inter'` 与 `font-weight: 610/620/560` 等字重，但项目未加载 `Inter` Webfont（`document.fonts` 已加载字体数为 `0`）；
   - Card 02 记忆条使用通用 AI 四角星 `<Sparkles />`，卡片装饰偏通用模板；
   - 第二屏 `.crew-section-head` 使用 `align-items: flex-end` 使左侧短标题下沉；左侧视频框用 `align-self: center` 相对右侧 4 章节卡片上下悬空；播放按钮使用奶黄色与全站视觉体系割裂且底部黑色蒙层过重；
   - 第三屏 Card 02 与 Card 03 并排时，`.crew-bento-card` 使用 `justify-content: space-between`，导致 Card 02 文本与下方演示盒之间出现突兀空白；
   - 移动端（`390×844`）总高 `7436px`，顶栏在 `<= 767px` 隐藏 `.product-header-button` 而只保留语言切换器与菜单按钮；中文副标题在窄屏出现“失/忆”“主/动”断字；窄屏下当浏览器 UA 为 macOS 时主 CTA 仍优先展示「下载 Mac 版」。
4. **英文局部破绽**：
   - Card 01 英文模式中 `Xiaoman` 头像为 `M`、`Xiaoheng` 头像为 `H`；
   - `(+420 / -68)` 在英文卡片中被折断成 `(+420 /` 与 `-68)` 两行。
5. **角色与核心品类词分裂**：
   - 第二屏实录截图及 `00:35` 章节里「阿舟 / Azhou」为产品助手（`阿岚的助手 · 产品调研`），第三屏 Card 01 与 Card 03 中却被写为 `阿舟 · 专职研发` / `Azhou · Specialist Dev` / `阿舟 · 研发同事`；
   - 同一页面混用「专职 AI 同事 / 专职 Agent / 专业数字员工 / 数字员工」与 `specialist AI colleagues / specialist Agents / specialist digital colleagues`。
6. **英文第二屏括号打补丁**：
   - `crewdenHome.walkthrough.subtitle` 包含 `(narrated in Chinese with English chapters)`。

## 根因

本次问题均源自 `feat-891`（commit `b8e945764` / `6bc4e62b3`，归档于 `docs/changes/archive/feat-891-crewden-homepage-video-redesign/`）及其继承的旧版官网文案与壳层样式：

- **原始设计意图（必须保住的不变量）**：
  - 保留 `feat-891` 确立的纯白（`#FFFFFF`）× 淡灰瓷白（`#F8F8FC`）× 轻盈淡紫（`#F5F2FD` / `#5D4A96`）× 奶黄（`#FFF1B8`）与墨黑主行动钮（`#18171C`）视觉体系；
  - 保留双视频播放、互斥暂停、优雅降级封面、键盘无障碍与 `/blog` 共用顶栏；
  - 保留 4 卡 Bento 展台的本地零网络交互（拍板/重置、PA 工作/生活切换、节点在线/离线切换）；
  - 保留设备检测、Mac 安装说明弹窗、Windows 连接链接、iOS 即将上线状态与后台节点折叠说明；
  - **严格限于用户点选的 6 项范围**，不改域名/GitHub 下载链接/公证说明/首屏图/双视频结构/页脚链接/SPA 滚动容器。
- **具体引入原因**：
  - `product-entry.css` 顶栏沿用双 `margin-left: auto` Flex 布局，未改三列等权 Grid；
  - `public-home.css` 仅在 `font-family` 写 `'Inter'` 但未打包自托管字体；
  - `feature-showcase.css` 与 `showcase-videos.css` 在并排容器上使用 `justify-content: space-between` / `align-items: flex-end` / `align-self: center` 导致空白与对齐失衡；
  - `i18n/en.json` 与 `i18n/zh.json` 跨多轮迭代拼接，未做全页角色名、品类词与面向公众文案的总编核校；
  - `index.html` 与 `i18n/index.ts` 仅面向 SPA 内部壳配置，未维护公开官网所需的 OG/Twitter/SEO 元数据与 `<html lang>` 同步。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| G1 代码与体验联合审查 | 1. 6 项改动是否逐条落实、无遗漏且严格未碰用户未要求改动的部分？<br>2. 桌面端（1440px）、移动端（390px）与中/英双语下的改前/改后对比截图是否证明导航居中、字体加载、卡片与实录区构图平衡、无溢出或回归？<br>3. `/blog` 共用顶栏、已有单测、构建与文档检查是否全部通过？ | `change-code-review` + `frontend-experience-review` | 独立审查者核对 git diff、改前/改后多视口真实浏览器截图、DOM 测量指标（导航偏移、已加载字体、`html[lang]`、meta 标签）与 vitest/build 结果 |

## 修复

提交记录：`63138cba6`（首轮 6 项实施）、`26d160a17`（独立审查 F1–F3 收口：跨路由 SEO 卸载与重定向清理、375px/390px 英文移动端顶栏间距收紧、`zh.json` 尾部文案与死键清理）。

严格按用户点选的 6 项范围完成定向修改（不触碰未提及的域名、GitHub 下载源、公证说明、首屏图、双视频结构、页脚链接与滚动容器）：

1. **去除公开文案中的工程黑话与内部视角**：
   - `src/IM/frontend/src/i18n/zh.json` / `en.json`：Windows 连接文案由 `安装后连接此 IM` / `Connect to this IM after installation` 改为 `安装后连接当前工作空间` / `Connect to this workspace after installation`；macOS 卡片描述由 `工作区文件与轨迹直读秒开` / `instant local file and trajectory access` 改为 `工作区文件与执行记录直读秒开` / `instant access to local files and activity history`。
   - `src/IM/frontend/src/features/home/feature-showcase.tsx` / `feature-showcase.css`：移除特性区主标题下方的「下方为可交互本地示例 · 不向服务器发送消息 / Interactive local previews · Sends nothing to any server」免责声明行，继续保持 100% 本地零网络交互。
2. **补齐 SEO / Open Graph 元数据并同步 `<html lang>`**：
   - `src/IM/frontend/index.html` 与 `src/IM/frontend/public/og-image.png`：新增默认 `<title>`、`description`、`theme-color`、`og:*`、`twitter:*` 与 `1200×630` 品牌社交分享图；
   - `src/IM/frontend/src/i18n/index.ts`：初始化及调用 `setLanguage()` 时同步更新 `document.documentElement.lang`（`zh-CN` / `en`）；
   - `src/IM/frontend/src/features/home/public-home-page.tsx`：随语言动态同步 `document.title`、`meta[name="description"]`、`og:*`、`twitter:*` 与 `link[rel="canonical"]`。
3. **视觉系统与像素级工艺打磨**：
   - `src/IM/frontend/src/features/home/product-entry.css`：桌面端 `.product-header--home .product-header-inner` 改为三列等权 Grid（`1fr auto 1fr`），将顶栏导航偏移从 `-90px` 归零至 `0px`；移动端（`<= 767px`）保留紧凑「创建账号 / 进入工作空间」主 CTA 显示在顶栏，并精简语言切换器间距与焦点环；
   - `src/IM/frontend/package.json`、`public-home-page.tsx`、`public-blog-page.tsx`、`public-home.css` 等：引入本地自托管 `@fontsource-variable/inter`（`Inter Variable`，实测已加载），并将官网 CSS 中的非标准悬空字重（`520/540/550/560/580/610/620/650`）收敛为标准 `500/600/700`；调整英文 Hero 容器宽度与字号范围防止 `Inter Variable` 下 `time.` 孤字折行；
   - `src/IM/frontend/src/features/home/feature-showcase.tsx` / `feature-showcase.css`：Card 02 记忆条由通用 AI `<Sparkles />` 换为 `<BookmarkCheck />`；收敛卡片光晕与编号标签为更克制的等宽架构标签；将 `.crew-bento-card` 改为顶部对齐并给 Card 02 补充对等身份条，彻底消除 Card 02 空白洞；
   - `src/IM/frontend/src/features/home/showcase-videos.css` / `public-home.css`：第二屏 `.crew-section-head` 改为顶对齐；视频与 4 章节栏顶部齐平并收紧章节行高，消除上下悬空；将实录播放钮统一为全站毛玻璃白底墨黑字+淡紫播放标，减轻底部暗蒙层；
   - `src/IM/frontend/src/features/home/public-download-section.tsx`、`public-home-page.tsx`、`public-home.css`、`product-story.css`：窄屏移动端（`<= 640px`）不再把桌面端 DMG/EXE 安装包推为 Hero 主 CTA；优化中文 Hero 副标题移动端独立领起行与标点间距避免断词；压缩移动端各区块垂直留白（`7144px` → `6725px`）。
4. **修复英文版局部本地化破绽**：
   - `src/IM/frontend/src/i18n/en.json`、`feature-showcase.css`：Card 01 英文头像首字母统一为与英文名一致的双字母标识（`LL` / `XM` / `AC` / `XH`），`(+420 / -68)` 使用不换行空格与不换行连字符防止跨行拆断。
5. **统一角色设定与全页核心品类词**：
   - `src/IM/frontend/src/i18n/zh.json` / `en.json`：保留第二屏实录视频中「阿舟 / Azhou」作为产品助手，将第三屏 Card 01 / Card 03 的专职研发同事统一命名为「阿辰 / Achen」（`阿辰 · 专职研发` / `Achen · Specialist Dev`）；全页核心品类词统一收敛为中文「专职 AI 同事」、英文 `specialist AI colleagues`，消除「专职 Agent / 专业数字员工 / 数字员工」混用。
6. **移除英文版第二屏括号补丁**：
   - `src/IM/frontend/src/i18n/en.json`：移除 `crewdenHome.walkthrough.subtitle` 中的 `(narrated in Chinese with English chapters)`。

## 验证

- **单元测试**：`src/IM/frontend` 下首页相关 5 组测试（`public-home-showcase.test.tsx`、`feature-showcase.test.tsx`、`public-download-section.test.tsx`、`public-blog-page.test.tsx`、`first-use-entry.test.tsx`，共 23 项）与全量前端测试全部通过；`npm run check:interactive-assets`、`npm run build`、`./scripts/docs-check` 通过。
- **真实浏览器多视口对比实测（Playwright Chromium `1440×900` 桌面端 + `390×844` 移动端，中/英双语）**：
  - 顶栏导航中心偏移：`-90px` → `0px`；
  - 已加载 Webfont：`[]` → `["Inter Variable:100 900"]`；
  - `<html lang>` 与动态 SEO 元数据：英文 `lang="en"` + `title="Crewden — Beyond chat. Work with AI over time."` + `og:image` + `twitter:card` + `canonical`；切换中文后同步更新为 `lang="zh-CN"` + `title="Crewden — 从一问一答，到长期共事"` + `og:locale="zh_CN"`；
  - 移动端（`390×844`）：总高 `7144px` → `6725px`，横向零溢出，顶栏显示主 CTA「创建账号」，Hero 主按钮切换为网页优先「创建账号」而非「下载 Mac 版」；
  - 已生成 6 组改前/改后并排对比截图供审查与交付核对。
