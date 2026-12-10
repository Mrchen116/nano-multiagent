# 一次性部署提示词：feat-917 官网双语品牌短片与多人多机体验片更新

> 适用范围：升级包含 `feat-917` 的生产公网 `im-server` 实例，将公开静态媒体目录 `IM_PUBLIC_MEDIA_DIR` 更新为新版 4 支中英双语 Web 规范 MP4 视频（38 秒中英文品牌短片 + 88 秒中英文多机研发体验片）。
> 本文件仅记录部署操作要求，不单独授权执行生产部署；实际操作须由获得用户明确授权的部署执行者按 `prod-fleet-deploy` 规范完成。

## 1. 旧状态、目标状态与跳过判据

- **旧状态**：生产主机（Mini）`<prod-data-root>/public-media/` 目录仅含 `feat-891` 部署的两支旧单语视频（`crewden-hero-en.mp4`、`crewden-walkthrough-v4.mp4`），或尚未配置 `IM_PUBLIC_MEDIA_DIR`。代码先行升级后，即使尚未同步新版视频，`im-server` 仍自动回退兼容既有 `crewden-walkthrough-v4.mp4` 或前端随包打包的本地化 `/assets/*.webp` 静态封面，零 `404` 报错。
- **目标状态**：
  - 生产主机 `<prod-data-root>/public-media/` 目录存在经 `prepare_homepage_media.py --check-only`（或转码时 `--check`）校验通过的 4 个标准常规 MP4 文件（`1920×1080`、`h264`、`yuv420p`、`bt709`、`tv`、`+faststart` `moov` 前置，权限 `0644`）：
    - `crewden-hero-en.mp4`（38s 英文品牌短片）
    - `crewden-hero-zh.mp4`（38s 中文品牌短片）
    - `crewden-walkthrough-zh.mp4`（88s 中文多机研发体验片）
    - `crewden-walkthrough-en.mp4`（88s 英文多机研发体验片）
  - 生产 `im-server` 环境变量保持配置 `IM_PUBLIC_MEDIA_DIR=<prod-data-root>/public-media`。
  - 访问 `/about` 返回的 HTML 内 `<script id="nano-public-media">` 同时包含 `hero`、`hero_zh`、`walkthrough`、`walkthrough_en` 四个 `/media/*.mp4` 地址，且对 4 个地址发起只读 1 KB `GET`（`-r 0-1023`）均返回 `206 Partial Content`。
- **跳过判据（避免重复执行）**：
  - 同时满足以下 3 项条件时直接跳过：
    1. 受保护的本地部署记录已登记 `feat-917` 双语媒体同步完成及 4 个文件的目标 `sha256`；
    2. 生产主机 `<prod-data-root>/public-media/` 内 4 个常规文件均存在且 `sha256` 与部署记录一致；
    3. 下方第 4 节对 4 个 `/media/*.mp4` 的只读 1 KB `GET` 探测均返回 `206 Partial Content`。

## 2. 执行前提与源片位置

- 包含 `feat-917` 的 `packages/product-contracts`、`apps/im-server` 与 `src/IM/frontend/dist` 已构建并准备发布（或已发布）。
- **源片归属独立媒体私仓 `crewden-studio`**：
  - 优先从 `Mrchen116/crewden-studio` 已发布的 GitHub Release `homepage-media-v2` 直接拉取 4 个已转码 Web MP4 成品，或在持有 `crewden-studio` 渲染产物与 `ffmpeg`/`ffprobe` 的开发机离线转码：
    - `films/crewden-hero-film-v2/out/crewden-hero-en.mp4`
    - `films/crewden-hero-film-v2/out/crewden-hero-zh.mp4`
    - `films/crewden-walkthrough-v5/out/crewden-walkthrough-zh.mp4`
    - `films/crewden-walkthrough-v5/out/crewden-walkthrough-en.mp4`
- 严禁修改生产 SQLite 数据库、`uploads/`、桌面端安装包 `downloads/`、JWT 密钥或 Tunnel 配置；既有 `crewden-walkthrough-v4.mp4` 可保留在目录中以便瞬间回退。

## 3. 执行顺序与最小步骤

1. **在开发机拉取已发布 Release 成品（推荐）或离线转码，并校验 4 支 Web 流式 MP4**：
   - 方式 A（直接从 `crewden-studio` GitHub Release `homepage-media-v2` 拉取并校验）：
     ```bash
     mkdir -p /tmp/crewden-public-media-917
     gh release download homepage-media-v2 --repo Mrchen116/crewden-studio --dir /tmp/crewden-public-media-917 --clobber
     python3 scripts/prepare_homepage_media.py --out-dir /tmp/crewden-public-media-917 --check-only
     shasum -a 256 /tmp/crewden-public-media-917/*.mp4
     ```
   - 方式 B（从本地 `crewden-studio` 渲染源片离线转码并校验）：
     ```bash
     python3 scripts/prepare_homepage_media.py \
       --hero-src /path/to/crewden-studio/films/crewden-hero-film-v2/out/crewden-hero-en.mp4 \
       --hero-zh-src /path/to/crewden-studio/films/crewden-hero-film-v2/out/crewden-hero-zh.mp4 \
       --walkthrough-src /path/to/crewden-studio/films/crewden-walkthrough-v5/out/crewden-walkthrough-zh.mp4 \
       --walkthrough-en-src /path/to/crewden-studio/films/crewden-walkthrough-v5/out/crewden-walkthrough-en.mp4 \
       --out-dir /tmp/crewden-public-media-917 \
       --preset medium \
       --check
     shasum -a 256 /tmp/crewden-public-media-917/*.mp4
     ```
2. **原子传输并替换至生产主机 `<prod-data-root>/public-media/`**：
   - 确保 `<prod-data-root>/public-media` 目录存在。
   - 将 4 个 MP4 先传输为 `<prod-data-root>/public-media/<filename>.tmp`，核对 `shasum -a 256` 一致并执行 `chmod 0644` 后，逐个 `mv -f <filename>.tmp <filename>` 原子替换就位（`im-server` 每次请求按需读取磁盘文件与 `inspectPublicMedia`，原子 `mv` 后无需额外重启即可生效；若首次配置 `IM_PUBLIC_MEDIA_DIR`，则先备份启动配置、写入 `IM_PUBLIC_MEDIA_DIR=<prod-data-root>/public-media` 并按 `prod-fleet-deploy` 平滑重启 `im-server`）。
3. **清理暂存并记录部署留档**：
   - 删除开发机 `/tmp/crewden-public-media-917` 临时目录。
   - 将执行时间、主机、4 个 MP4 的 `sha256` 及核对结果写入受保护的本地部署记录（不提交进 Git）。

## 4. 完成判据与只读核对

- **隔离环境验证**（已在 `feat-917` 交付前完成）：4 支视频的 `bt709` + `yuv420p` + `moov` 前置校验、中英双语自动切换、跨语种/旧版 `v4` 回退、`206` 分段定位、互斥暂停及无媒体目录降级均已在本地隔离 `im-server` 实例实测通过。
- **生产有限只读核对**（不写入任何业务数据，使用只读 1 KB `GET -r 0-1023`）：
  1. `curl -fsS https://<prod-host>/health` 返回 `{"status":"ok"}`。
  2. `curl -sS https://<prod-host>/about | grep -o 'crewden-[a-z0-9-]*\.mp4' | sort -u` 同时命中 `crewden-hero-en.mp4`、`crewden-hero-zh.mp4`、`crewden-walkthrough-en.mp4`、`crewden-walkthrough-zh.mp4`。
  3. 对 4 个路径逐一执行 `curl -fsS -D - -o /dev/null -r 0-1023 https://<prod-host>/media/<filename>`，确认均返回 `HTTP 206`、`content-type: video/mp4`、`accept-ranges: bytes`。

## 5. 中断继续与失败回退

- **中断继续**：传输中断时清理残余 `.tmp`，对比 `shasum -a 256` 仅续传未更新文件即可。
- **失败回退**：若某支新视频需撤回，删除或移走对应新文件即可自动触发跨语种或 `crewden-walkthrough-v4.mp4` / 随包静态封面回退，不影响登录、注册、下载与聊天服务。
