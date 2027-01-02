# Gateway Operations

本文负责日常 Gateway 持久配置、后台进程生命周期、外部通道和运行时 provider 配置。Gateway 的对外可观察行为由 [`../specs/gateway/`](../specs/gateway/spec.md) 定义。

## 通过已部署 IM 安装

macOS（Apple Silicon `arm64`）与 Windows 10/11 x64 用户在电脑上打开 IM 的 `/onboarding` 或“电脑”页，可按使用方式二选一：

- **下载完整 Desktop 客户端（日常高频推荐）**：macOS 15.0 及以上的 Apple Silicon Mac 下载 `Crewden-Desktop-arm64.dmg` 拖入 `Applications`，Windows 10/11 x64 下载 `Crewden-Desktop-Setup-x64.exe` 双击完成当前用户安装（无需管理员提权或预装 Node.js / WSL，Windows 10 若缺少 WebView2 会自动引导补齐）。打开 Crewden Desktop 确认 IM 服务地址并登录账号，即可在应用内一键绑定或无损接管本机已有同账号后台节点，默认开启开机静默登录自启（macOS 菜单栏 / Windows 系统托盘常驻），并在 `/settings/nodes` 置顶的「这台电脑」卡片中图形化管理启停、自启、Worker 运行时、HTTP(S) 代理、环境变量、专用审批模型与运行日志，无需终端命令或手改 YAML。Intel Mac 用户请选用右侧轻量后台节点。
- **仅装轻量后台节点**：Windows 10/11 x64 下载 `Crewden-Setup-x64.exe` 双击安装，回到网页点击「连接这台电脑」，在本机窗口核对 IM 域名并等待下载完成，在浏览器中确认绑定后继续设置模型并测试回复，日后可从开始菜单打开 `Crewden` 管理启停与自启（与 `Crewden Desktop` 独立目录和开始菜单入口无损并存）。macOS 和 Linux 用户复制“交给本机 Agent”的完整说明，或执行页面给出的手动安装命令。所有路径均使用同一 IM 指定的固定版本程序包：IM 提供安装脚本和清单，包体直接从 GitHub Release 下载，发布与清单部署见 [安装入口准备](local-stack.md#发布首次安装包)。

默认安装根为 `~/.nanoassistant`，每个 IM origin 的配置放在 `connections/<origin-hash>/config.yaml`，workspace 与运行状态跟随该连接目录。同一账号在 Crewden Desktop 中接管已由 CLI 或 Windows 轻量节点绑定的电脑时，会在同一配置锁下先平滑停止旧入口进程并停用原独立自启触发器，再写入 `.desktop-active.json` 启动唯一受管节点，完整保留 `node_id`、助手、workspace 与历史记忆。页面默认引导选择 API 服务商或自定义 API，真实测试成功后定义助手并开始聊天。原生 Codex 订阅连接是可选路径，需要为 Crewden 完成一次登录，不复制 Codex CLI 的刷新凭据；已有兼容代理可作为自定义 API 手动填写地址和模型，页面不扫描开发者代理配置。

后续从桌面用户菜单或手机“我的”进入“模型服务”，按电脑管理服务与模型。非敏感模型配置写入该连接的本地 YAML，新 API/OAuth 凭据写入该电脑的 DSH 凭据存储；网页提交经 IM 转发，密钥不写入 IM 数据库或状态回显。删除在用服务或模型前，需先调整依赖它的助手。

Windows 安装中断后可以从原网页重新点击连接；下载的同版本完整运行环境会被复用。macOS 和 Linux 安装中断或电脑离线时重跑原页面命令，保留绑定、模型与助手。相同版本已经运行则复用状态；不同版本的受管安装会进入下述安全更新流程，命令打印“已请求更新”不代表切换已完成。Crewden Desktop 受管节点更新时会自动按 SHA-256 复用本机已缓存的 `runtime` 归档，仅下载变更的 `app` 归档并在切换完成后同步刷新桌面前端与后台节点（若 `shell_protocol` 升级不兼容，页面会提示下载一次性新版安装包）。高级启停仍可使用下文 CLI，并传入实际 config 路径。隔离验收可设置 `NANO_INSTALL_ROOT`（Desktop 支持 `--isolated-root <dir>`）；`NANO_INSTALL_AUTOSTART=0` 只在首次生成配置时关闭自启。

## 更新已安装的电脑端

从电脑设置，或聊天顶部电脑名字旁的“有新版本”进入对应电脑卡片，核对版本与说明后点击“更新”。自动检查只读取元数据；点击后才下载。下载时可继续工作，若有在途任务，页面会等待任务完成并允许取消；进入切换后不再取消。切换期间发送的消息会显示等待，恢复后继续处理，不需要重发。结果与数据保留契约见 [服务生命周期](../specs/gateway/service-lifecycle.md)。

旧安装不具备安全更新能力时，卡片提供一次性安装命令。先结束旧版上的现有任务，再执行该电脑对应 IM 的命令；保留原连接配置，不重新创建身份或助手。源码 checkout 显示按原部署方式更新，不通过网页改动仓库。生产源码舰队继续按 [舰队操作](prod-fleet.md) 部署。

下载失败可直接重试；“已恢复原版本”表示旧版已经重新上线。若显示需要恢复，先保留现场，再按卡片的恢复入口操作。排障时核对同一 config 目录的 `node-update.log`、`.node-update.json`、`.gateway-state.json` 和 IM 显示的真实版本/连接状态；不要把旧 ready 文件当作成功，也不要手工删锁或修改更新状态来跳过屏障。发布目标必须先按 [安装入口准备](local-stack.md#发布首次安装包) 部署已验证的清单；按钮不会自行选取主干 HEAD。

## 持久配置

启动已有配置时默认读取 `~/.nanoassistant/config.yaml`。通过 `setup` 或 `pair` 新建连接通常使用 `~/.nanoassistant/connections/<origin-hash>/config.yaml`。节点数据根 `<nodeDataRoot>` 按[当前连接](../specs/gateway/service-lifecycle.md)解析。它属于本机运行配置，可能包含上游地址和登录凭据，不提交仓库。使用其他 config 时，start、stop 和 restart 都应传同一绝对路径。

下面是结构示例；把尖括号内容替换成本机实际值：

```yaml
node:
  node_id: my-macbook

agents:
  - agent_id: assistant
    title: My Assistant
    skills_selection_mode: explicit_denylist

channels:
  - name: web_relay
    enabled: true

im_service:
  url: http://127.0.0.1:8011
  # username: <im-username>
  # password: <im-password>

gateway:
  autostart: true
  environment:
    SEARXNG_URL: http://127.0.0.1:8888

llm:
  default_model: <model-id>
  # tool_approval_model: <registered-model-id>
  providers:
    - name: anthropic
      base_url: <anthropic-compatible-base-url>
      models:
        - name: <model-id>
```

关键约束：

- 仅用外部 CLI 或自定义 ACP 时可以省略 `llm`。内置 DSH 引擎需要可用的模型服务，`llm.default_model` 必须出现在某个 `llm.providers[].models[]` 中；首次设置生成的空节点允许空模型和空 Agent，绑定后由网页完成模型连接。
- `llm.tool_approval_model` 可选。配置后，所有 PA Agent 的自动工具权限分类都使用这个已注册模型；省略时，各次分类复用发起运行的 Agent 模型。未注册的非空值会让 Gateway 在设备绑定与运行前拒绝启动。
- 专用审批模型只影响自动分类，不改变 Agent 的正常回复或工具结果续跑模型。分类调用失败时不会改用 Agent 模型或其他模型；单聊天保留原人工入口，普通全局主任务和其普通子任务返回原因，Heartbeat/Cron 保持无人值守 fallback。规则配置与升级回退见 [Auto 权限操作](auto-permissions.md)。
- 修改 `llm.tool_approval_model` 后需要重启 Gateway；运行中的进程不会热加载该字段。
- 手工 provider 配置应明确匹配上游接口协议；网页设置保存独立 provider 名称、协议和模型，凭据由本机 DSH credentials 持有。
- Web relay 是节点与 IM 的固定产品通路；`channels` 用于外部通道配置，不需要额外开关 Web relay。
- `agents[].workspace_root` 省略时，Gateway 在 `node.workspace_base` 下按 Agent ID 创建工作区，未设基目录时使用 `<nodeDataRoot>/workspaces/<agent-id>/`；需要固定位置时显式填写绝对路径。
- `im_service.username` / `password` 可用于 Gateway 隔离自动化首次设备绑定登录；已绑定运行使用设备 runtime token。
- `gateway.autostart` 默认 `true`。macOS 默认安装当前用户的 LaunchAgent，登录后启动并在异常退出时恢复；设为 `false` 后，下一次有效启动改用普通后台进程并删除持久定义。其他平台始终使用普通后台进程。
- `gateway.environment` 只接受操作系统环境可用的字符串键值，作为普通后台和登录自启共同使用的稳定环境。配置值覆盖同名继承环境；本次显式 CLI 控制仍有最高优先级。macOS 登录服务默认可发现系统目录和 Homebrew 常用目录；工具位于其他目录时，在这里显式设置 `PATH`。
- 本地 LLM 代理配置、协议、交互日志和验证方法见 [`../development/llm-integration.md`](../development/llm-integration.md)。

### 本机 Global worker 框架

在本机 Gateway 配置文件的 `gateway` 段设置 `worker_runtime`，可选 `dsh`（默认）、`codex`、`claude` 或 `antigravity`。例如：

```yaml
gateway:
  worker_runtime: codex
```

用运行 Gateway 的系统用户登录相应 CLI，并确认该用户的 PATH 能找到可执行文件。重启 Gateway 后，普通 Global 和 PA 的新派工使用本机 CLI 的账号、workspace 及默认模型。已有事项仍按创建时的框架续做。登录失效或 CLI 启动失败时，从 Global 收到失败原因。

### 使用普通 HTTP 代理

只开启 Clash 等普通代理即可，无需 TUN。后台 Node 服务不会自动继承浏览器使用的系统代理；在 `gateway.environment` 持久配置自己的代理端口，停止后编辑并重启 Gateway：

```yaml
gateway:
  environment:
    NODE_USE_ENV_PROXY: "1"
    HTTP_PROXY: http://127.0.0.1:<proxy-port>
    HTTPS_PROXY: http://127.0.0.1:<proxy-port>
    ALL_PROXY: http://127.0.0.1:<proxy-port>
    http_proxy: http://127.0.0.1:<proxy-port>
    https_proxy: http://127.0.0.1:<proxy-port>
    all_proxy: http://127.0.0.1:<proxy-port>
    NO_PROXY: localhost,127.0.0.1,::1,<internal-host>
    no_proxy: localhost,127.0.0.1,::1,<internal-host>
```

将 `<internal-host>` 替换为需直连的内网 LLM/IM 地址；保持两种大小写一致，供不同工具读取。DSH 不支持 SOCKS URL，因此 ALL_PROXY 同样使用 HTTP 代理地址。配置作用于原生 HTTP/HTTPS、fetch、通道 WebSocket 和继承环境的工具，不依赖 Clash 控制接口或特定节点组。代理故障时请求失败，不自动回退公网直连。

## 启动、停止与重启

默认 config：

```bash
pnpm pa
pnpm pa stop
pnpm pa restart
```

指定 config：

```bash
GATEWAY_CONFIG=/absolute/path/to/config.yaml

pnpm pa --config "$GATEWAY_CONFIG"
pnpm pa stop --config "$GATEWAY_CONFIG"
pnpm pa restart --config "$GATEWAY_CONFIG"
```

调试时可以把 Gateway 附着在当前终端：

```bash
pnpm pa \
  --config "$GATEWAY_CONFIG" \
  --foreground
```

`--im-service-url` 只覆盖本次启动连接的 IM 地址。`--auto-bind` 自动确认首次节点绑定，供脚本和 E2E 使用；日常实例通过浏览器确认绑定。

macOS 上，默认启动和 `restart` 会按当前配置应用 LaunchAgent。运行中的 Gateway 再次执行默认启动仍会拒绝重复实例；只编辑配置不会切换当前运行方式，使用 `restart` 才会应用。`--foreground` 仅供当前终端调试，不安装或修改 LaunchAgent。

人工 `stop` 会先从当前登录会话 bootout 服务，因此不会被 `KeepAlive` 立即重拉，但仍保留 plist；配置保持 `autostart: true` 时，下次登录会恢复。若要长期关闭，先停止进程，把配置改为 `false`，再执行一次默认启动。若 LaunchAgent 应用失败，CLI 会明确显示 Gateway 已降级为普通后台运行，并返回非零退出码；部署自动化不能把它当作完整成功。

## 运行状态与可用性

同一 config 的 start、stop 和 restart 由 config 目录中的 lifecycle lock 串行化。后台实例的 PID、规范化 config 路径和 process birth 写入同目录的 `.gateway-state.json`，运行日志写入 `gateway.log`。

生命周期命令的结果：

| 输出 | 含义 | 下一步 |
|---|---|---|
| `Gateway started (pid=...)` | 节点及受管 DSH 完成初始化和持久恢复，写出当前执行 PID | 继续看日志和 IM 节点状态 |
| `Autostart: enabled ...` | macOS 当前登录服务已加载，具备登录启动与异常恢复 | 继续验证运行态与节点 online |
| `Autostart: disabled ...` | 配置已关闭自启，当前是普通后台进程 | 无需自启时属于预期状态 |
| `Autostart: failed ...` | Gateway 已降级运行，但登录自启未生效且命令非零 | 保留原始错误，检查 `launchctl` 与 plist |
| `STOPPED ...` | 目标实例已停止；超时强停时带 `forced=true` | 可以关闭 IM 或再次启动 |
| `NOT RUNNING ...` | 该 config 目录没有可管理的运行态 | 确认 config 后直接启动 |
| `STALE ...` | 状态文件中的进程身份已经失效，CLI 已清理陈旧状态 | 保留相关日志后重新启动 |

Gateway 可用需要同时满足：

1. `.gateway-state.json` 指向的 process birth 仍然匹配节点进程，`ready=true` 且 `runtime_pid` 对应本次存活 DSH。
2. `gateway.log` 中没有被后续关闭掩盖的启动首因，并已进入预期的连接或离线重试状态。
3. IM 节点页面显示目标 node 已绑定且 online。
4. Web IM 的真实消息路径能够完成一次往返。

IM 暂时不可达时，Gateway 可以保持本地自治并继续重连；Web IM 路径要等 IM 连接和节点状态恢复。详细契约见 [`../specs/gateway/service-lifecycle.md`](../specs/gateway/service-lifecycle.md)。

DSH 意外退出后节点先变为不可用，最多自动重启三次；每次成功恢复更新运行 PID，超出次数后明确报告需要重启节点。`pnpm pa status --config <path>` 同时呈现节点与 DSH 状态。

## 外部通道

外部通道由 Web IM 托管。Gateway 至少上线一次、完成节点绑定并登记凭据公钥后，在 Web IM 打开 `/settings/agents/<agent_id>`，进入“通道”页，选择“添加通道”，再按向导填写飞书 App ID 和 App Secret。

当前流程的要点：

- provider catalog 当前包含飞书；同一 Agent 最多配置一个飞书实例。
- 飞书应用需要启用 Bot 和长连接，并授予消息收发权限。需要让未 @Bot 的普通群消息成为后续上下文时，还要授予 `im:message.group_msg`。
- 保存成功表示 desired state 已提交；页面中的 runtime 状态和诊断信息表示 Gateway 是否已经实际连接。
- App Secret 经 IM 封装后交给目标节点，不写入普通 `config.yaml`、日志或 HTTP 响应。
- Gateway 在线时新增、编辑、停用、重连或删除通道会热调和；IM 暂时不可达时，已应用通道可以从本机密文 cache 恢复。

用户可见行为、安全边界和离线自治以 [`../specs/gateway/external-channels.md`](../specs/gateway/external-channels.md) 与 [`../specs/im/agents-nodes.md`](../specs/im/agents-nodes.md) 为准。

## `web_search` provider

Gateway 进程通过 `gateway.environment` 中的环境值选择 `web_search` 的运行时 provider：

| provider | 配置 | 默认行为 |
|---|---|---|
| DuckDuckGo | 无需环境变量 | 未配置其他默认项时使用 |
| Brave | `BRAVE_API_KEY` | 调用时显式选择 `brave` |
| SearXNG | `SEARXNG_URL` | 设置后成为未显式选择 provider 时的默认项 |

例如，把下面内容加入 Gateway YAML 后执行 `restart`：

```yaml
gateway:
  environment:
    SEARXNG_URL: http://127.0.0.1:8888
```

显式选择 provider 会覆盖默认选择。provider 未配置、不可达、返回非 2xx 或不可解析响应时，工具明确报错，不静默切换到另一个 provider；SearXNG 实例需要启用 JSON 输出格式。`web_search` 只返回搜索结果，正文读取仍由 `web_fetch` 完成。


## 本机状态与迁移

配置同目录的 `.dsh-runtime/<node_id>/` 持有 Node SQLite、DSH home 和原生会话；owner root 默认 `~/.nanoassistant`，隔离验证通过 `gateway.environment.NANO_OWNER_CONFIG_ROOT` 指向本次目录。不要手工删除状态来修复一条消息，也不要把另一 owner 的 runtime 目录覆盖过来。

旧环境保留与切换见 [DSH 迁移](dsh-migration.md)。仅完成代码合并不表示生产已切换。
