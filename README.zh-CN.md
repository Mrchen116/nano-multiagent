<p align="center">
  <img src="src/IM/frontend/public/og-image.png" alt="Crewden — Agent-Native 协作工作台" width="760" />
</p>

<h1 align="center">Crewden</h1>

<p align="center">
  <strong>可私有化部署的 Agent-Native IM 协作平台 —— 真人、个人助手（PA）与专业数字员工共同工作。</strong><br />
  <em>本机执行保障代码与数据主权；服务端仅需单个 Node 24 进程 + 内置 SQLite，一行 Docker 即可开箱自托管。</em>
</p>

<p align="center">
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md"><strong>简体中文</strong></a> ·
  <a href="SPEC.md">系统架构</a> ·
  <a href="CONTRIBUTING.md">参与贡献</a> ·
  <a href="LICENSE">MIT 协议</a>
</p>

---

## 为什么做 Crewden？

现有 Agent 产品大多在两个极端之间二选一：
- **纯云端 Agent 平台**：碰不到你电脑上的代码库、本地文件和开发工具链，还得把工作区数据与凭据全部交给云端。
- **纯单机本地 Agent**：隐私和本机能力够强，但无法承载多人协作，也缺少让个人助手（PA）和长期在岗的专业数字员工共同参与的组织工作空间与移动端触达。

**Crewden 把两条路径的优势合在一起**：
- **本机执行（Local-First Execution）**：Agent 真实运行在你自己的 Mac、Windows 或 Linux 电脑上，直接访问本机 workspace、Skills、工具与可选的本机 Codex CLI / Claude Code / Antigravity CLI；模型 API Key 与本地数据始终留在你的电脑。
- **共享 Agent-Native IM**：轻量级中心 IM 承载账号、私人空间与公司空间权限、私聊与群聊、渐进式任务图、实时 Work 与执行轨迹查看，并通过 Web、macOS/Windows 桌面端、iPhone 原生端以及飞书/微信通道随时协作。
- **极致轻量的单容器自托管**：IM 服务端只依赖 **Node 24 内置 `node:sqlite`**——**零 PostgreSQL、零 Redis、零消息队列、零外部对象存储**。1 核 1G VPS、家里 NAS 或本机笔记本 60 秒就能完整跑起来。

## 核心能力

- **个人助手（PA）与专业数字员工**：每个人拥有私有的个人助手，跨聊天记忆目标与偏好并守住私人边界；团队还可运行长期在岗的专业 Global Agent 数字员工，支持 `私有 / 项目级 / 团队公开` 三档协作权限。
- **主动履职与多事项并行**：Agent 可同时推进多个独立事项，支持定时任务（Cron）、主动巡检（Heartbeat）、事件等待与长期记忆整理（Dreaming）。
- **执行过程全透明（Work & 轨迹查看器）**：在 IM 内直接查看数字员工的整体工作状态、子 Agent 委派、工具调用细节与人工审批，不打断主聊天讨论。
- **零命令行桌面端接入**：Crewden Desktop（macOS Apple Silicon / Windows x64）内置受管运行环境，同事下载客户端即可连接你的自建 IM、绑定电脑、配置模型服务并开始协作，全程无需打开终端。

## 系统架构

```mermaid
flowchart TD
  Web["Web IM / iPhone 客户端"] -->|HTTP / WS| IM["Crewden IM 中心 (Node 24 + node:sqlite)"]
  Desktop["Crewden Desktop (macOS / Windows)"] -->|HTTP / WS| IM
  Desktop <-->|本机 IPC| Node["用户电脑：Crewden Node"]
  IM <-->|设备主动外连 WS| Node
  Channels["飞书 / 微信通道"] <--> Node
  Node <-->|stdio JSON-RPC| DSH["受管 DSH 执行运行时"]
  DSH --> LLM["自备模型服务 API"]
  DSH --> Workspace["本机 Workspace / Tools / Skills"]
  DSH --> Workers["可选本机 Codex / Claude Code / Antigravity Worker"]
```

用户电脑节点**主动向外连接** IM 中心，不在本机开放入站业务端口；IM 中心不执行 Agent、不读取节点本地文件、也不保存模型 API Key。完整跨包边界与依赖约束见 [SPEC.md](SPEC.md)。

---

## 快速开始：Docker 60 秒一键自托管

### 方式一：单行命令本机启动

在与桌面版对应的 [Release](https://github.com/Mrchen116/nano-multiagent/releases) 中，复制 **Docker IM** 完整镜像地址（含 `@sha256:…`），设为环境变量 `CREWDEN_IM_IMAGE`。请选择已列出摘要的发行版。

```bash
docker run -d \
  --name crewden-im \
  -p 8011:8011 \
  -v crewden-data:/data \
  "${CREWDEN_IM_IMAGE:?Copy the Docker IM reference from the release}"
```

1. 在浏览器打开 **`http://localhost:8011`**（也自动兼容 `http://127.0.0.1:8011`）。
2. 全新空库首次访问会自动进入一次性「**初始化管理员**」页面，创建首个管理员账号并自动登录。
3. 会话签名密钥会自动生成并持久化在 `/data/.im_jwt_secret`，容器重启后已有登录态与数据全部保留。
4. 联网部署无需手工准备发布清单：直接从私服首页下载 **Crewden Desktop**，连接当前 IM 地址、绑定电脑、配置模型 API Key 即可开用。

### 方式二：Docker Compose（VPS / NAS / 团队内网）

从同一 Release 下载已固定镜像摘要的 `docker-compose.yml`。[源码模板](docker-compose.yml) 需要显式设置 `CREWDEN_IM_IMAGE`，该变量也可覆盖发行版的默认镜像。按实际访问地址配置 `IM_PUBLIC_URL` 后启动。

```bash
# 示例 1：配合反向代理（Caddy / Nginx / Cloudflare Tunnel）使用 HTTPS 域名
IM_PUBLIC_URL=https://im.example.com docker compose up -d

# 示例 2：家庭 NAS / 团队局域网明文 HTTP（RFC1918 内网 IP 或 .local 需同时开启 IM_ALLOW_PRIVATE_HTTP=1）
IM_PUBLIC_URL=http://192.168.1.10:8011 IM_ALLOW_PRIVATE_HTTP=1 docker compose up -d
```

常用环境变量说明：

| 环境变量 | Docker 默认值 | 用途 |
| --- | --- | --- |
| `IM_PUBLIC_URL` | `http://localhost:8011` | 浏览器访问该 IM 的实际 Origin（公网部署请用 `https://...`，局域网明文 HTTP 配合 `IM_ALLOW_PRIVATE_HTTP=1`）。 |
| `IM_ALLOW_PRIVATE_HTTP` | `0` | 局域网（`192.168.x.x`、`10.x.x.x`、`.local`）明文 HTTP 部署时设为 `1` 以开放桌面端下载与连接入口；公网明文 HTTP 始终拒绝。 |
| `IM_REGISTRATION_MODE` | `open` | 注册策略：`open`（开放注册）、`invite`（仅限管理员生成的邀请码）或 `closed`（关闭公开注册）。空库首次 `/setup` 不受此限制。 |
| `IM_JWT_SECRET` | 自动落盘 `/data/.im_jwt_secret` | 可选显式签名密钥（>= 32 字符）；显式设置时始终优先于自动生成密钥。 |
| `IM_OFFICIAL_RELEASE_FALLBACK` | `1` | 未挂载本地 `IM_NODE_RELEASE_DIR` 时自动回退读取官方 GitHub Release 下载清单；纯离线内网可设为 `0`。 |

> **安全提示**：公网部署启动新实例后，请第一时间打开浏览器完成一次性 `/setup` 管理员创建（或先通过 `docker exec crewden-im node /app/apps/im-server/lib/main.js init-admin --username root --password '<strong-password>' --display-name Root` 预初始化）。初始化完成后 `/setup` 将永久关闭。

邮箱验证、Google/GitHub 登录、反向代理及内网私有 Desktop 发布源配置见 [docs/operations/local-stack.md](docs/operations/local-stack.md)。

---

## 接入你的电脑

- **推荐（零命令行）**：直接从自建 IM 首页下载区或 [GitHub Releases](https://github.com/Mrchen116/nano-multiagent/releases) 下载 **Crewden Desktop**（macOS Apple Silicon / Windows x64），输入自建 IM 地址并按应用内引导完成绑定与模型配置。
- **Linux / 无界面后台节点**：按网页首次引导中的终端安装命令执行，或参考 [Gateway 与节点操作](docs/operations/gateway.md) 从源码启动 `pnpm pa start`。

---

## 从源码构建运行

环境要求：**Node.js 24.22.1 LTS**（见 `package.json` 的 `engines.node`）与 **pnpm 11.7.0**。

```bash
pnpm install --frozen-lockfile
pnpm build
npm --prefix src/IM/frontend ci
npm --prefix src/IM/frontend run build
```

启动 IM 中心（未传 `IM_JWT_SECRET` 时自动持久化到数据目录，默认 `IM_PUBLIC_URL=http://localhost:8011`）：

```bash
pnpm im serve --host 127.0.0.1 --port 8011
```

打开 `http://localhost:8011` 通过浏览器完成首次管理员初始化；也可以提前用命令行初始化首个管理员：

```bash
pnpm im init-admin --username root --password '<strong-password>' --display-name Root
```

如需从源码启动本机节点连接 IM：

```bash
pnpm pa start --config ~/.nanoassistant/config.yaml
```

---

## 文档导航

- [系统架构与边界](SPEC.md)
- [产品愿景](docs/product/vision.md)
- [单包当前行为契约](docs/specs/README.md)
- [自托管与本地部署指南](docs/operations/local-stack.md)
- [Gateway、飞书与节点运维](docs/operations/gateway.md)
- [本地开发与测试](docs/development/local-development.md)
- [Web IM 前端](src/IM/frontend/README.md) · [iPhone 原生客户端](src/IM/ios/README.md)

## 参与贡献与开源协议

欢迎提交 Issue、建议、文档改进与 Pull Request，请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md)。

Crewden 基于 [MIT License](LICENSE) 开源。
