# 一次性部署提示词：feat-891 官网公开展示视频目录初始化

> 适用范围：首次升级包含 `feat-891` 的生产公网 `im-server` 实例，为新官网首页启用同源品牌片与深度研发实录分段播放。
> 本文件仅记录部署操作要求，不单独授权执行生产部署；实际操作由获得用户授权的部署执行者结合 `prod-fleet-deploy` 规范完成。

## 1. 旧状态、目标状态与跳过判据

- **旧状态**：生产 `im-server` 仅配置前端构建产物 `IM_FRONTEND_DIST_DIR` 与桌面安装包目录 `IM_DOWNLOAD_DIR`，未配置官网公开视频目录 `IM_PUBLIC_MEDIA_DIR`。代码升级完成后，即使尚未部署视频文件，官网也会自动降级为随前端构建打包进 `/assets/*.webp` 的高清封面展示，不会报错或阻断访问。
- **目标状态**：
  - 运行 `im-server` 的生产主机（按 `docs/operations/prod-fleet.md` 为 Mini）存在受保护的只读静态媒体目录（建议与既有下载目录同级，例如 `<prod-data-root>/public-media`），内含经 Web 规范转码验证的 2 个标准 MP4 文件（权限 `0644`）：
    - `crewden-hero-en.mp4`（`1920×1080`，`yuv420p`，`bt709`，`+faststart`）
    - `crewden-walkthrough-v4.mp4`（`1920×1080`，`yuv420p`，`bt709`，`+faststart`）
  - 生产 `im-server` 启动环境配置 `IM_PUBLIC_MEDIA_DIR=<prod-data-root>/public-media`。
  - 访问 `/` 或 `/about` 的 SPA HTML 在 `<div id="root">` 之前内联包含 `<script id="nano-public-media">` bootstrap，且只读 1 KB `GET` 字节区间请求 `/media/crewden-hero-en.mp4` 与 `/media/crewden-walkthrough-v4.mp4` 均返回 `206 Partial Content`。
- **跳过判据（避免重复执行）**：
  - 同时满足以下 3 项条件时，直接跳过本一次性步骤，不在常规发布中重复转码或覆写：
    1. 受保护的本地部署记录已登记 `feat-891` 媒体初始化完成及目标版本 `sha256`；
    2. 生产主机 `<prod-data-root>/public-media/` 已存在上述两个常规文件且与记录一致，`im-server` 已注入 `IM_PUBLIC_MEDIA_DIR`；
    3. 下方第 4 节的只读 1 KB `GET`（`-r 0-1023`）对两支视频均返回 `206 Partial Content`。

## 2. 执行前提与跨机源片说明

- 包含 `feat-891` 的 `apps/im-server` 与 `src/IM/frontend/dist` 已完成构建或即将与本次变更同步发布。
- **源视频不在 Git 仓库中**：原始成片位于开发机（Air）的未跟踪目录 `output/crewden-hero-film/out/crewden-hero-en.mp4` 与 `output/crewden-walkthrough-v4/out/crewden-walkthrough-v4.mp4`，生产主机（Mini）checkout 内无此两文件。须在持有源片与 `ffmpeg`/`ffprobe` 的开发机离线完成转码与校验，再将两个转码后 MP4 原子传输至运行 `im-server` 的主机（Mini）。
- 仅修改 `IM_PUBLIC_MEDIA_DIR` 配置与新增上述两个视频文件；严禁改动生产数据库、`uploads/` 目录、现有桌面端 `downloads/` 目录、JWT 密钥或 Tunnel 配置。

## 3. 执行顺序与最小步骤

1. **在持有源片的开发机（Air）离线生成并校验 Web 发行版媒体**（不影响线上服务）：
   ```bash
   python3 scripts/prepare_homepage_media.py \
     --hero-src output/crewden-hero-film/out/crewden-hero-en.mp4 \
     --walkthrough-src output/crewden-walkthrough-v4/out/crewden-walkthrough-v4.mp4 \
     --out-dir /tmp/crewden-public-media-staging \
     --check
   shasum -a 256 /tmp/crewden-public-media-staging/*.mp4
   ```
2. **原子传输到运行 `im-server` 的生产主机（Mini）目标目录**（幂等，先写 `.tmp` 再 `mv` 替换，不删无关目录）：
   - 在生产主机创建 `<prod-data-root>/public-media`（若不存在）。
   - 使用 `scp` / `rsync` 将两个转码后的 MP4 分别传为 `<prod-data-root>/public-media/<name>.tmp`，核对 `shasum -a 256` 与开发机暂存目录完全一致、权限设为 `0644` 后，再 `mv -f <name>.tmp <name>` 完成原子就位。
3. **更新 `im-server` 启动环境变量并重启服务**：
   - 备份当前生产启动配置/plist/env 文件到受保护的本地备份位置。
   - 仅追加 `IM_PUBLIC_MEDIA_DIR=<prod-data-root>/public-media`（不改其他变量）。
   - 按既有 `prod-fleet-deploy` 流程平滑重启 `im-server`。
4. **清理暂存并写入部署留档**：
   - 删除开发机暂存目录 `/tmp/crewden-public-media-staging`（保留源目录 `output/` 原状）。
   - 将本次执行时间、主机、两个 MP4 的 `sha256` 与第 4 节核对结果写入受保护的本地部署记录（不提交进 Git）。

## 4. 完成判据与只读核对

- **隔离环境验证**（已在 `feat-891` M1 交付前完成，不留待生产补测）：完整功能、幂等重复执行、206 Range 播放、缺文件降级与失败恢复均在隔离本地实例验完。
- **生产有限只读核对**（重启后 1 分钟内完成，不写入任何业务数据；使用只读 1 KB `GET` 探测而非 `HEAD`，避免 Cloudflare 边缘反代剥离 `HEAD` 的 `Range` 请求头）：
  1. `curl -fsS https://<prod-host>/health` 返回 `{"status":"ok"}`。
  2. `curl -sS https://<prod-host>/about | grep -q 'id="nano-public-media"'` 命中，且内含 `/media/crewden-hero-en.mp4` 与 `/media/crewden-walkthrough-v4.mp4`。
  3. 对两支视频分别执行一次只读 1 KB `GET` 字节区间探测：
     - `curl -fsS -D - -o /dev/null -r 0-1023 https://<prod-host>/media/crewden-hero-en.mp4` 返回 `206` 且包含 `content-type: video/mp4`、`accept-ranges: bytes`、`content-range: bytes 0-1023/...`。
     - `curl -fsS -D - -o /dev/null -r 0-1023 https://<prod-host>/media/crewden-walkthrough-v4.mp4` 返回 `206` 且包含 `content-type: video/mp4`、`accept-ranges: bytes`、`content-range: bytes 0-1023/...`。

## 5. 中断继续与失败回退

- **中断继续**：转码、原子传输与环境变量配置均幂等；若传输中断，清理残余 `.tmp` 并对比目标文件与 staging 的 `shasum -a 256` 即可从未完成步骤续做，无需重复转码。
- **失败回退**：若发现异常，移除 `IM_PUBLIC_MEDIA_DIR` 环境变量并按备份恢复启动配置后重启 `im-server`；官网将立即无痛回落为随包 `/assets/*.webp` 封面降级态，不影响任何现有登录、聊天与下载链路。
