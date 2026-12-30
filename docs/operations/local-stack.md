# Local Stack

本机开发运行 TypeScript IM + Node + DSH，生产拓扑另见 [fleet](prod-fleet.md)。临时验证用 [worktree 隔离脚本](../development/worktree-runtime.md)，不要占生产 `8011` 或复用生产数据。

## Docker 一键自托管

单容器镜像内置已构建的 IM 服务端、Web 前端与轨迹查看器，使用 Node 24 内置 `node:sqlite`，挂载 `/data` 即可持久保存数据库、上传文件与自动生成的会话密钥 `/data/.im_jwt_secret`：

在与桌面版对应的 [Release](https://github.com/Mrchen116/nano-multiagent/releases) 中，复制 **Docker IM** 完整镜像地址（含 `@sha256:…`），设为环境变量 `CREWDEN_IM_IMAGE`。请选择已列出摘要的发行版。

```bash
docker run -d \
  --name crewden-im \
  -p 8011:8011 \
  -v crewden-data:/data \
  "${CREWDEN_IM_IMAGE:?Copy the Docker IM reference from the release}"
```

- **首次初始化管理员**：全新空库（尚无真人账号且未初始化组织）首次访问 `/`、`/login` 或 `/register` 时自动进入一次性 `/setup` 页面创建管理员并登录，完成后永久关闭；也可提前执行 `pnpm im init-admin` 跳过该向导。
- **公网 / 局域网地址**：`IM_PUBLIC_URL` 须与浏览器实际访问 Origin 一致（本机默认 `http://localhost:8011`，自动兼容同端口 `127.0.0.1`）。局域网明文 HTTP（RFC1918 / `.local`）须同时设置 `IM_ALLOW_PRIVATE_HTTP=1` 才开放桌面端与 Unix 后台节点（`/install.sh`）下载与连接入口；公网暴露须使用 HTTPS 反向代理，公网明文 HTTP 始终拒绝开放任何安装入口。
- **官方下载清单回退**：未配置 `IM_NODE_RELEASE_DIR` 与 `IM_RELEASE_BASE_URL` 时，IM 默认非阻塞同步官方 GitHub Release 清单并经 `parseReleaseManifest` 校验，离线环境优雅降级且可设 `IM_OFFICIAL_RELEASE_FALLBACK=0` 关闭；配置本地目录时本地清单始终优先。新装优先使用同版 Release 附带的 `docker-compose.yml`。官方桌面迁移包与该文件均固定同一镜像摘要。若用[源码模板](../../docker-compose.yml)或未绑定镜像的自建包，请先导出 `CREWDEN_IM_IMAGE`，该变量也可显式覆盖默认值。

### 使用统计（可选）

标准与导出的 Compose 都从部署环境或同目录的 `.env` 读取以下配置。导出包只带变量占位符。请在目标部署重新配置并执行 `docker compose up -d`。不设置时保持关闭。

- 发行方接收 IM 配置 `IM_USAGE_ACCEPT_TOKEN`，用独立的发行写入值启用接收和下载计数。登录该实例的管理员账号，访问 `/settings/usage`。官网经 IM 跳转和内网安装包起始请求可计数，直接访问 GitHub 下载不计。
- 发送 IM 另设 `IM_USAGE_RECEIVER_URL`（完整 HTTPS 地址，路径为 `/im/v1/usage/ingest`）、`IM_USAGE_TOKEN`（与接收端写入值一致）和 `IM_USAGE_CHANNEL`（例如 `internal`）。仅在明确允许内网 HTTP 时再设 `IM_USAGE_ALLOW_PRIVATE_HTTP=1`。容器内的 127.0.0.1 指向该容器自身。
- 使用 Cloudflare Tunnel 时，`public-server` 已指定本地 127.0.0.1 代理。Compose 的 `serve` 默认不信任转发头。仅当直连对端是专用代理且会覆盖外部传入的 `CF-Connecting-IP` 时，将 `IM_TRUSTED_PROXY` 设为该对端 IP。不要信任同时转发普通直连流量的共享网关。设置也会影响认证限速。同一出口仍共享每分钟 60 次统计写入额度。
- 配置不代表同意。按[使用统计契约](../specs/im/usage-telemetry.md)核对「帮助改进 Crewden」的告知范围。只有有效所有者明确开启才包含该团队的匿名汇总，成员个人统计仍须各自同意。接收地址变更后重新征求同意。

## 企业共享出口

已有登录态从同一办公网恢复无需配置出口列表。使用有效凭据续期与使用有效票据握手各有独立预算，每个来源每分钟各 3000 次、每个账号每分钟各 60 次。每个会话每分钟最多取票 10 次，续期按会话和凭据分别限制为每分钟 20 次。同一账号最多保留 5 个打开的用户连接。超限按 HTTP 429 的 `Retry-After` 退避，限流本身不撤销会话。

首次密码登录仍按来源限制。只有能确认归属、多人共用且来源稳定的团队出口才适合增加下表预算。IM 启动时读取 `IM_SHARED_EGRESS_IPS`。未设置或留空时使用默认值。示例地址需替换成当前 IM 实际识别的出口地址。

```dotenv
IM_SHARED_EGRESS_IPS=203.0.113.8,2001:db8::1
```

使用逗号分隔单个 IPv4 或 IPv6 地址。会去除列表项两侧空格，按来源文本精确匹配，IPv6 缩写及 IPv4 映射地址的写法须和服务收到的一致。不接受通配符、网段、域名、端口、空项或带区域标识的地址，配置错误会阻止启动。

| 每个来源的预算 | 默认 | 指定出口 |
|---|---|---|
| 无效或重复的用户 WS 票据 | 30 次/分钟 | 3000 次/分钟 |
| 密码登录 | 30 次/5 分钟 | 1200 次/5 分钟 |
| 无效续期请求 | 60 次/分钟 | 3000 次/分钟 |

IM 默认使用直连对端地址。只有直连对端与 `IM_TRUSTED_PROXY` 一致时才采信单一合法的 `CF-Connecting-IP`。代理须覆盖客户端自带的来源头。不要把反向代理放进出口列表，配置的可信代理地址本身不能获得额外预算。无法区分来源时保留默认限额。

握手预算在 HTTP 升级前扣减。取票接口预查有效握手额度，实际握手仍会校验并一次性消费票据。无效请求超额不会占用其他用户的已认证恢复额度。集中首次登录仍须考虑密码计算并发与针对账号的保护。

先在隔离环境用真实代理配置核对指定出口、未指定出口及缺失转发头三种情况。变更环境变量后重启 IM 生效。撤回时清空该变量并重启，已持久化的窗口计数会自然到期。

## 准备

先按 [开发环境](../development/local-development.md) 安装并构建后端与 Web。配置 `~/.nanoassistant/config.yaml`，字段见 [Gateway](gateway.md)。

非 `IM_PUBLIC_MODE=1` 模式下未显式设置 `IM_JWT_SECRET` 时，IM 会在数据库所在目录自动生成并持久化 `.im_jwt_secret`（权限 `0600`）；公网严格模式（`public-server` / `IM_PUBLIC_MODE=1`）仍要求显式提供至少 32 字符的持久 `IM_JWT_SECRET`。已有数据库重启不能更换此密钥。可设置 `IM_DB_PATH`、`IM_UPLOAD_DIR`、`IM_FRONTEND_DIST_DIR` 为明确的绝对路径；默认分别为 `data/im_service.sqlite3`、`data/uploads` 与仓内 `src/IM/frontend/dist`。

## iOS 语音输入

在 IM 进程的受保护启动环境设置 `IM_OPENAI_TRANSCRIPTION_API_KEY`，重启该实例即可向已获准使用它的账号提供语音输入。使用享受 API 额度的 OpenAI organization 下的项目 key，并允许服务访问 `https://api.openai.com/v1/audio/transcriptions`。账号额度领取方式见 [OpenAI 说明](https://help.openai.com/en/articles/20001626-api-credits-benefit-for-eligible-chatgpt-subscriptions)。每段最多录制 60 秒，使用 `gpt-transcribe` 按音频时长计费。客户端继续使用自己的 IM 登录会话。

## 内网部署与 Windows 首次连接

1. 在 Linux 上检出与所选 Windows Desktop 安装包配套的发布标签，再按 [README.zh-CN 的源码构建与管理员初始化步骤](../../README.zh-CN.md#从源码构建运行) 构建 IM 与 Web。定制候选包应配套使用同一源码。仅根据仓库默认分支部署，可能得到尚未提供 Desktop 安装接口的旧服务。
2. 从该版本成功的 `Publish Node installer` 运行取得 `node-manifest-X.Y.Z` artifact，将其中的 `manifest.desktop-win32-x64.json` 放入 IM 的发布目录。例如，设好所选运行的 `RUN_ID` 和版本号 `VERSION` 后，在 Linux 上执行：

   ```bash
   export IM_NODE_RELEASE_DIR="$PWD/dist/node-release"
   gh run download "$RUN_ID" --repo Mrchen116/nano-multiagent \
     --name "node-manifest-$VERSION" --dir "$IM_NODE_RELEASE_DIR"
   ```

3. 使用 Windows 能访问的地址启动服务。以下示例将 `192.168.1.10` 替换为 Linux 的实际内网 IP；明确选择私网明文 HTTP 时才设置 `IM_ALLOW_PRIVATE_HTTP=1`。使用 HTTPS 反向代理时，将 `IM_PUBLIC_URL` 设为实际 HTTPS 地址。

   ```bash
   IM_LAN_IP=192.168.1.10
   export IM_PUBLIC_URL="http://$IM_LAN_IP:8011"
   export IM_ALLOW_PRIVATE_HTTP=1
   pnpm im serve --host "$IM_LAN_IP" --port 8011
   ```

4. 从 Windows 打开 `IM_PUBLIC_URL`。首页提供 Windows 下载。若缺少下载按钮，在浏览器访问该服务器的 `/im/v1/public/install`：应返回 JSON，且 `desktop_win32_x64` 含安装包地址和指向当前 IM 的 `connect_url`。接口不存在时核对服务版本；该字段为空时核对发布清单、`IM_PUBLIC_URL` 和私网 HTTP 开关。
5. 安装 Desktop 后返回同一下载页，点击「安装后连接此 IM」，在客户端中核对目标地址并确认。随后在客户端注册或登录，按向导绑定这台 Windows、连接模型、创建助手。若沿用通用包，Windows 需要能访问安装器的下载地址；缺少 WebView2 的电脑还需能下载微软运行环境，离线电脑可由管理员预装 WebView2。

### 选择 Desktop 更新源

通用 Windows 安装包和公网 IM 默认使用官方 GitHub Release。使用上面的正式清单即可。已经使用平铺静态镜像的部署仍可按原来的 `-BaseUrl` 构建和放置文件。

#### 在 Linux IM 上发布 Windows Desktop

在 Linux IM 的启动环境中配置独立的下载目录、清单目录与 Windows 实际可访问的稳定软件源。示例沿用上面的内网地址和私网 HTTP 设置。HTTPS 部署使用对应的 HTTPS 地址。

```bash
export IM_DOWNLOAD_DIR=/srv/crewden/downloads
export IM_NODE_RELEASE_DIR=/srv/crewden/manifests
export IM_RELEASE_BASE_URL="${IM_PUBLIC_URL%/}/downloads/"
```

让 IM 用户可读取两个目录，并以新配置启动 IM。选择要发布的源码和版本后，在匹配的 Windows 构建机运行下面的命令。示例中所选版本为 `2.3.0`，Windows 和 Linux 使用同一个软件下载根地址。

```powershell
pnpm install --frozen-lockfile
./scripts/build-desktop-windows.ps1 -Version 2.3.0 -DefaultImOrigin http://192.168.1.10:8011 -BaseUrl http://192.168.1.10:8011/downloads/ -VersionedReleaseBase
```

将完整的 `dist/desktop-windows-release/` 目录传到 Linux 上的暂存位置。在同一 Linux 环境运行发布命令，操作账号需要下载目录与清单目录的写权限。也可通过 `--download-dir`、`--manifest-dir` 和 `--base-url` 显式传入这三项配置。

```bash
python3 scripts/publish-desktop-release.py --source /srv/crewden/incoming/desktop-windows-release
```

命令先检查六个候选文件。验证通过后，将安装包、描述符和两份归档放入固定的版本目录，逐个从实际下载地址匿名读取并核对大小和 SHA-256。运行中的 IM 会用自己的发布源与私网配置读取暂存清单，确认可以给客户端提供这一版本后，工具才切换正式清单。输出列出四个下载结果、版本和生效清单路径。缺件或校验失败时，按报错的文件补齐原始候选并重跑；线上读回失败时先检查下载地址和 IM 的目录读取权限，再重跑。同一版本可重复发布相同文件；要更换内容，构建并发布新版本。保留旧版本目录供已有下载完成。需要回到既有版本时，重新发布该版本的完整原始候选。

首次使用私有源时从 IM 安装这个私有包；若电脑已有只信任官方源的通用包，先覆盖安装一次私有包。`desktop-defaults.json` 随安装器提供稳定信任根，后续 `vX.Y.Z/` 或源码候选 `node-<40 位 SHA>/` 都使用这个根。公网或官方域名使用 HTTPS；私网明文 HTTP 需要受支持的私网 IP 或 `.local` 主机和 `IM_ALLOW_PRIVATE_HTTP=1`。使用独立静态服务器的内网也可将下载目录指向其静态根，使用实际镜像基址运行同一发布命令，并以 IM_PUBLIC_URL 或 --im-url 指定运行中 IM 的地址。

#### 在内网 IM 上按需发布 Unix Headless Node 离线包（可选平台子集）

纯离线或私有源内网部署支持按需单独构建并发布四平台自包含 Unix Headless Node（`headless-linux-x64`、`headless-linux-arm64`、`headless-darwin-arm64`、`headless-darwin-x64`），可只构建和发布团队实际使用的子集（例如仅 Windows Desktop + `headless-linux-x64`，不构建也不发布 macOS）。

在匹配目标系统与架构的构建机（或对应架构容器）完成 `pnpm install --frozen-lockfile && pnpm build` 后，按需执行单个平台的离线构建：

```bash
python3 scripts/build-headless-archives.py \
  --platform headless-linux-x64 \
  --version 2.3.0 \
  --base-url http://192.168.1.10:8011/downloads/ \
  --versioned-release-base \
  --out-dir dist/headless-release
```

将产物目录传至运行中的 IM 主机（或静态源主机），使用统一私有发布器发布所选平台（同一版本目录可分批追加不同平台，也可用 `--unpublish` 单独撤回某一平台而不影响其他平台）：

```bash
python3 scripts/publish-private-release.py \
  --source /srv/crewden/incoming/headless-release \
  --download-dir /srv/crewden/downloads \
  --manifest-dir /srv/crewden/manifests \
  --base-url http://192.168.1.10:8011/downloads/ \
  --im-url http://192.168.1.10:8011

# 仅撤回某一平台（不影响其余已发布平台）：
python3 scripts/publish-private-release.py \
  --unpublish headless-darwin-arm64 \
  --manifest-dir /srv/crewden/manifests
```

目标内网机器无需预装 Node.js / pnpm 且无需外网访问，直接执行内网 IM 页面展示的 `curl ... /install.sh` 命令即可完成自动架构识别、完整性校验、绑定上线及后续从同一受信私有源的离线热更新。

## 发布首次安装包

`pnpm build` 生成本地候选 `dist/node-release/manifest.candidate.json` 与 `nano-node.tgz`，不会发布 GitHub Release，也不会生成可部署的 `manifest.json`。不要把候选清单改名后用于正式安装入口。

只有用户明确要求“发包/发布安装包/创建 Release”时才执行以下步骤；合并、构建、部署、重启或“更新到最新代码”均不隐含发包授权。纯源码维护和服务重启沿用当前选定的整组安装清单。切换 checkout 时将整组清单带到新的 `IM_NODE_RELEASE_DIR`；缺失时保留“未发布”状态，不能为补齐清单自行发包。若服务变更与已发布安装包存在已确认的不兼容，报告差异并请求用户决定，不能自动发布。

正式发包授权包含发布同版 IM 镜像。先确认版本号和已通过 CI 的完整源码 SHA，检查 GHCR 同版镜像。已存在且校验匹配时复用，版本或源码不符时停止，不能覆盖。镜像缺失时，在 [Docker 工作流](../../.github/workflows/docker-im.yml) 选择指向目标提交的分支或标签，填写不含 v 的 `X.Y.Z` 作为 tag，关闭 validation_only，保持 publish_latest 关闭。确认运行的完整提交 SHA 与目标一致，等待镜像发布成功后再触发安装包工作流。仅验证时保持 validation_only 开启，不会推送镜像。不要依赖由 Release 创建的标签触发构建。

安装包工作流用 skopeo 匿名读取官方 GHCR 版本索引，逐个核对 Linux amd64 和 arm64 配置中的版本、源码仓库和提交。缺失或不匹配时停止，检查镜像可见性、版本和实际构建提交。两端桌面归档与发行 Compose 固定相同索引摘要，Release 说明列出该引用。正式验证须从发行物核对摘要并完成全新安装与导出启动，PR 的本地镜像仅验证容器行为。

镜像校验通过后，Node 候选与平台构建并行执行。发布作业只使用本次运行中通过测试的 Node 工件，按候选作业输出的 ID 下载，复核安装包和候选清单的 SHA-256。仅重跑发布作业时继续使用原工件。如果工件过期、缺失或校验失败，先核对原始失败，再重跑 node-candidate 及其下游。不得手动替换包或跳过验证。

选择已通过 CI 的完整源码 SHA，在 [Publish Node installer](../../.github/workflows/node-release.yml) 工作流中显式填写 `commit` 与 `version`。版本采用 `X.Y.Z`（例如 `0.2.0`，不含 `v` 前缀）；版本未确定时先确认，不用 SHA 代替、不自动递增。工作流构建并测试固定源码，再发布标题 `Nano Node vX.Y.Z`、tag `vX.Y.Z` 及资产 `nano-node.tgz`。支持 Windows 的源码还会构建 `Crewden-Setup-x64.exe`、`windows-x64.json`、`windows-runtime-x64.zip` 和 `windows-app-x64.zip`。源码 SHA 保留在 Release 说明和清单的 `source_commit`，清单 `version` 为版本号。同一版本不能覆盖；现有 `node-<SHA>` Release 不改名、不删除，仍可由旧清单安装。

从 develop 手动发布当前提交或已合入的历史提交时，工作流和 Mini 分别核对目标提交是派发提交本身或其祖先。构建和传输草稿固定使用目标 SHA，接单状态关联派发 SHA。开启 `/Users/Shared/nano-ios-live/release-enabled` 的 Mini 会优先等待正在执行的 PR 结束。发布构建进程在 Mini 的操作员 SSH 会话里启动，重启后运行 `ssh mini 'cd /Users/Shared/nano-ios-live && nohup /usr/bin/python3 -IB release_worker.py </dev/null >release-session.log 2>&1 &'`。调度器通过本机用户专用套接字只传任务编号。进程离线、两分钟内未接单或机器资源不足则使用云端。外盘发布要求系统盘剩余至少 20 GiB、NanoCI 超过 100 GiB，运行中系统盘低于 15 GiB 或 NanoCI 不超过 50 GiB 时停止。Archive 必须空闲，无需满足新接 Archive 的磁盘条件。接单后在 NanoCI 独立临时目录编译和打包，用未发布的草稿 `release-<run>-<attempt>-staging` 传输，按资产 ID 和 SHA-256 校验。macOS 15 对同一 DMG 做启动与生命周期验证。独立的 macOS 15 接口检查可复用 develop 最近一次手动触发的每日回归单项。要求实际运行步骤成功、运行器匹配、受测树与发布树除 docs/changes 外一致，并且 CI 工作流和检查脚本与派发版本一致。发布摘要提供证据链接。无法确认时仍执行完整接口检查。编译、测试或校验失败均阻止发布。确认工件已上传后可删除该次传输草稿。签名、公证和发布权限留在原工作流。

正式发包默认在安装包工作流显式传入 `promote_latest=true`，用户明确要求保留原镜像标签时传入 `promote_latest=false`。发布成功后，`promote-latest` 作业将已校验的同一镜像摘要复制到 GHCR `latest` 并匿名回读校验。核对该作业结果，若同步失败，分别报告安装包和镜像状态。

桌面发行须显式选择 `usage_distribution`。选择 `disabled` 不携带统计配置。选择 `enabled` 前，在 GitHub Actions 仓库变量配置 `CREWDEN_USAGE_RECEIVER_URL`（规范化 HTTPS 地址、小写主机、无默认端口、路径为 `/im/v1/usage/ingest`）与 `CREWDEN_USAGE_WRITE_TOKEN`（与接收 IM 一致的 1–512 位可打印非空白 ASCII）。该写入值随包公开，严禁复用业务凭据。Mac 与 Windows 官方渠道均为 `official`。PR 构建只用测试域名与测试值，单独手动候选默认关闭。

内网定制包可在两端打包命令前设置相同的两个环境变量，另设 `CREWDEN_USAGE_CHANNEL=internal`。若使用私网 HTTP，Mac 加 `--usage-allow-private-http`，Windows 加 `-UsageAllowPrivateHttp`。统计地址与默认团队和更新源分开配置。

GitHub 根据版本和发布日期自动选择 Latest。发布后工作流匿名下载并校验实际包体，成功才生成 `manifest.json` 和适用的 `manifest.win32-x64.json`，保存到本次运行的 `node-manifest-X.Y.Z` artifact。

正式升级已发布版本时，从成功运行下载整组原始清单，备份当前选择并成组切换到 IM 的 `IM_NODE_RELEASE_DIR`；未配置该变量时默认使用 IM checkout 的 `dist/node-release`。核对版本号、源码 SHA、固定下载地址和 SHA-256。IM 只需这份清单，包体留在 GitHub。官网切换与回退均按[官网安装入口验收](../../.agents/skills/prod-fleet-deploy/references/runbook.md#官网安装入口验收)验证所有公开入口同版。

Windows x64 安装入口单独读取同目录的 `manifest.win32-x64.json`；macOS Apple Silicon 与 Windows x64 的 Crewden Desktop 桌面客户端分别读取同目录的 `manifest.desktop-darwin-arm64.json` 与 `manifest.desktop-win32-x64.json`（均随 `Publish Node installer` 工作流的 `node-manifest-X.Y.Z` 一并校验产出）。在隔离实例中选择候选时，核对平台、源码 SHA、安装器和对应描述文件的大小及 SHA-256，保留前一份验证过的清单。正式启用时使用对应 Release 实际下载验证后的清单。若只需撤回某一平台下载入口，撤下对应清单即可；官网多端下载区中 iOS 入口默认展示「即将上线」，待上架 App Store 或 TestFlight 后可通过环境变量 `IM_IOS_DOWNLOAD_URL`（仅接受 `https://` 地址）点亮跳转。

IM 提供 `/install.sh` 与 `/install/manifest.json`，旧 `/install/nano-node.tgz` 仅重定向到清单中的固定 GitHub 地址。清单缺失或无效时返回未发布状态，不提供失效安装命令。正式开放安装前，还需从公网入口完成匿名下载、真实首次安装、绑定和助手回复；本地候选包或下载 fixture 不能替代这项验收。

`IM_PUBLIC_URL` 必须是用户实际访问的 IM origin，安装材料从该地址生成；不要用请求 Host 代替部署配置。更新 IM 时按变更重建 Web 产物；Node 安装包按上面的独立授权流程发布。首次使用者可直接在网页注册、绑定空节点和配置模型；下文手工 config 启动仍用于开发与运维。

### Mac 桌面包分发

Crewden Desktop 支持 macOS 15.0 及以上的 Apple Silicon Mac。v2.2.0 的历史 DMG 使用 ad-hoc 应用签名，缺少公证票据。发布带 Mac 桌面端的新版本时，所选源码 SHA 必须包含支持 `verify --mode` 的 bugfix-811 产物检查。历史资产保持原版本。

PR 生成 `unsigned-test` 内测 artifact；发布工作流默认选择 `macos_distribution=unnotarized`，生成按版本校验的对外 DMG，与 Windows 和 Node 一起发布，无需 Apple 付费账号或签名凭据。两条路径均挂载最终 DMG，对照包内和 OTA 归档，检查 arm64 系统下限，并从 DMG 拷出 app 验证首启及默认 DSH 健康。发布器拒收内测包或与所选模式不符的包。用户可在下载入口打开安装说明。安装说明和发行说明展示「未经 Apple 公证」。

本地生成候选或公证 DMG 前，在打包所用的 Python 环境执行 `python3 -m pip install -r packaging/desktop/macos/requirements.txt` 安装 Finder 布局构建工具。

在 Apple Silicon Mac 上可用 Python 3.11+ 独立复核同一批产物，成功后外部清单记录所选渠道：

```sh
python3 packaging/desktop/macos/distribution.py verify candidate --mode unnotarized
```

仅显式选择 `developer-id-notarized` 时，组织运维应为受保护的 `macos-distribution` 环境预配专用临时 macOS 签名 runner，只允许受信发布工作流使用。在仓库变量 `MACOS_SIGNING_RUNNER` 指定其标签，`MACOS_TEAM_ID` 指定预期开发团队。该环境的 `MACOS_SIGNING_IDENTITY` 指向已有的完整 Developer ID Application 身份名，`MACOS_NOTARY_PROFILE` 指向已有的 notarytool 钥匙串凭据配置。runner 需提供 Xcode 命令行工具并允许无交互签名。业务凭据由组织管理，脚本只引用现成身份和配置名。

签名 runner 对已经测试的候选包内原生文件签名，重新计算种子和 OTA 校验值，依次公证并装订 app 和最终 DMG。独立的 GitHub macOS 15 runner 检查签名团队、两张票据与 Gatekeeper，再从最终包验证首次启动。验证成功后才在外部清单写入公证渠道并输出 verified-notarized artifact。公证版发布只接收这份验收产物，失败即终止。需要在正式发布前独立验收时，在签名 runner 执行第一条命令，将完整输出目录交给干净的 Mac 执行第二条。两条命令都不会创建 GitHub Release。

```sh
python3 packaging/desktop/macos/distribution.py sign candidate signed
MACOS_TEAM_ID="$expected_team" python3 packaging/desktop/macos/distribution.py verify signed --mode developer-id-notarized
```

### GitHub 发行说明格式

每版 Release 的正文使用以下三个二级标题，按表中顺序排列。发布者为前两节提供 Markdown 正文，标题和最后一节由[发布脚本](../../scripts/publish-node-release.mjs)生成。

| 标题 | 内容 | 来源 |
|---|---|---|
| 本版变化 | 以上一正式版为基线，分条写用户现在能做什么、哪些问题已修复。涉及配套 IM 或 Web 时标明范围，可附 PR 或完整差异链接。 | 工作流输入 `changes` |
| 升级说明 | 写清受影响的用户、升级顺序、兼容性和必要的迁移操作，复杂步骤链接到该版本的操作文档。无特殊要求时填写“无需额外操作”。 | 工作流输入 `upgrade_notes` |
| 安装包与校验 | 固定版本的安装包下载链接、完整源码提交链接和该包的 SHA-256。 | 当前构建候选 |

## 启动

空库仅执行一次管理员初始化，再启动 IM：

```bash
pnpm im init-admin --username root --password '<strong-password>' --display-name Root
pnpm im serve --host 127.0.0.1 --port 8011
```

保持该 IM 终端运行。`curl -fsS http://127.0.0.1:8011/health` 验证监听；浏览器打开 `http://127.0.0.1:8011/` 登录。

另一个终端启动节点：

```bash
pnpm pa start --config ~/.nanoassistant/config.yaml
```

首次启动通过终端显示的设备绑定页面，以目标 owner 登录并完成确认。`--auto-bind` 只用于配置了测试登录身份的隔离自动化。已有绑定不会重复创建所有者身份。

`Gateway started` 表示 DSH 已完成初始化和持久恢复，IM 与飞书连接仍需分别观察。在节点页面确认 online，再向目标 Agent 发消息，确认真实回复出现在同一聊天。

```text
Web/iOS → IM HTTP/WS → Node 产品路由 → stdio DSH → 产品交付 → 原聊天
```

## 停止和恢复

```bash
pnpm pa status --config ~/.nanoassistant/config.yaml
pnpm pa stop --config ~/.nanoassistant/config.yaml
```

先停节点，让 DSH 排空和刷盘，再在 IM 终端按 Ctrl-C。macOS 登录自启、PID/birth 身份校验、降级处理与恢复见 [Gateway 操作](gateway.md)；消息不通按 [排障顺序](troubleshooting.md) 保存首个错误。

## 认证配置与本机密码重置

IM 默认以零配置自部署模式启动（`IM_MAILER_PROVIDER=none`，不启用第三方登录）。一个 IM 服务即一个团队：空白实例通过 `/setup` 创建所有者并命名团队，默认仅限邀请；所有者或管理员在团队设置中管理公开申请。持有效邀请注册直接入队，无邀请公开注册进入待审批。以下环境变量用于邮件发信与 Google / GitHub 登录（部分配置缺失时服务启动会立即报错）：

| 环境变量 | 说明 |
|---|---|
| `IM_REGISTRATION_MODE` | 已退役；仅升级已有库的 `single-team-v1` 迁移时读取一次，保持原申请开放程度。新建团队默认关闭公开申请，之后只由团队设置决定。 |
| `IM_MAILER_PROVIDER` | `none`（默认）\| `resend` \| `smtp`；非 `none` 时必须同时设置 `IM_MAIL_FROM` |
| `IM_MAIL_FROM` | 发件人，例如 `Crewden <noreply@mail.example.com>` |
| `RESEND_API_KEY` | `IM_MAILER_PROVIDER=resend` 时必填，仅放部署环境，不入库 |
| `IM_SMTP_HOST` / `IM_SMTP_PORT` / `IM_SMTP_SECURE` / `IM_SMTP_USER` / `IM_SMTP_PASS` | `IM_MAILER_PROVIDER=smtp` 时必填 `IM_SMTP_HOST`（端口默认 `587`） |
| `IM_OAUTH_GOOGLE_CLIENT_ID` / `IM_OAUTH_GOOGLE_CLIENT_SECRET` | 成对配置后启用 Google 登录，回调 URL 为 `${IM_PUBLIC_URL}/im/v1/auth/oauth/google/callback` |
| `IM_OAUTH_GITHUB_CLIENT_ID` / `IM_OAUTH_GITHUB_CLIENT_SECRET` | 成对配置后启用 GitHub 登录，回调 URL 为 `${IM_PUBLIC_URL}/im/v1/auth/oauth/github/callback` |

未配置发信服务的自部署实例中，团队所有者或管理员可在成员管理页为有效或待审批成员生成 15 分钟一次性重置链接；若运维或单人自部署需要从服务器本机直接生成重置链接，执行：

```bash
IM_PUBLIC_URL=https://your-im.example.com pnpm im create-reset-link --username <username>
# 或按邮箱：
IM_PUBLIC_URL=https://your-im.example.com pnpm im create-reset-link --email <email>
```
