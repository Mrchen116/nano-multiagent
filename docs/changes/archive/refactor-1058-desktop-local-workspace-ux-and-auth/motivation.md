# refactor-1058: Desktop 本机工作区纯本地鉴权与极简零按钮路径直点体验

## Relations

- Depends on: 无
- Blocks: 无
- Related: `feat-999`, `bugfix-1008-desktop-system-actions`, `bugfix-1047-desktop-windows-paths-splash-and-tray`

## 原始诉求

> - "我想说这根本不符合我的预期，咋可能是一个链接下面搞三个按钮。任何一家都不是这个体验，哪个unit做的？"
> - "先理顺"
> - "我觉得很离奇，用户本地本来就是自己的电脑，还校验啥？我们拦住他，他也能本地打开啊？"
> - "没必要图标吧。大概这样吧。"

## 澄清记录

- Q1: 本机工作区文件（聊天 Markdown `file://` 链接与工具调用卡片/Work 详情中的本地文件路径）如何交互与呈现？
  A: 移除 `file://` 链接与工具路径旁/下方冗余的 `预览`、`打开文件`、`在 Finder/资源管理器中显示` 三个行内按钮，也不附加尾部文件夹图标；在 Desktop 中针对本机节点所属 Agent，直接让链接或路径文本本身可点击（有右侧 Artifact 工作台时点击直接打开右侧只读预览，工作台顶部工具栏与目录/不支持预览/可执行文件卡片内继续保留系统文件管理器定位与默认应用打开操作；在无右侧工作台的独立设置 Work 页点击则直接执行安全的本地打开或定位，仅失败时行内提示）。Web 端与非本机节点 Agent 保持原有纯文本/`<code>` 展示不变。
- Q2: 本机工作区文件的鉴权是否还需要向远端 IM Server 发起 `POST /im/v1/agents/:agent_id/workspace/authorize` 往返？
  A: 不需要。用户正在操作自己已登录绑定的本机电脑，Desktop 宿主对 `/desktop/v1/workspace/{open,file-meta,file-read}` 及本机节点只读检查收敛为纯本地零 IM 往返校验：保留同源与 Desktop 能力 Cookie、`context_epoch`、本机当前工作区已登录/缓存会话的 `owner_id` 归属匹配（未登录、已退出或非本机节点拥有者严格拒绝）、`resolve-workspace` 的 `realpath` 工作区边界与可执行后缀直开拦截、Rust 读前 `canonicalize` + `is_file()` 与沙箱 HTML 预览票据，从而在远端 IM 或局域网离线（`offline_cached`）时本机拥有者依然能直接预览和定位本机工作区文件；`apps/im-server` 保留既有 `workspace/authorize` 路由以兼容旧版桌面客户端二进制。

## 现状痛点

1. **冗余的行内三按钮严重打断聊天与工具卡片阅读流**：
   - 当前 [`workspace-path-actions.tsx`](../../../../src/IM/frontend/src/desktop/workspace-path-actions.tsx) 在聊天消息内每一个 `file://` 链接旁以及工具调用详情（`NativeToolDetail`、`ToolDetailBody`、`WorkTool`、`SidebarAgentWorkView`）每一条文件路径右侧均额外渲染 `预览`、`打开文件`、`在 Finder / 资源管理器中显示` 三个胶囊按钮（在侧栏 Work 展开详情中甚至与 `ToolDetailBody` 重复叠加）。大段对话或连续 `read`/`edit`/`write` 工具记录中按钮群喧宾夺主，而右侧 Artifact 工作台顶部工具栏本已具备刷新、在文件管理器中定位及默认应用打开按钮。
2. **本机工作区读取与打开耦合远端 IM 网络往返，离线或闪断即不可用且口径割裂（`DESK-12`）**：
   - [`apps/desktop/src/host_server.rs`](../../../../apps/desktop/src/host_server.rs) 中 `authorize_and_resolve_workspace_read` 与 `handle_workspace_open` 每次操作本机磁盘文件都先调用 `authenticate_caller`（`lan::check` + `GET /im/v1/auth/me`）及 `POST /im/v1/agents/:agent_id/workspace/authorize`；其中 `file-meta`/`file-read` 在远端 IM 不可达或 `5xx`/`429` 时直接返回 `503`/`502` 阻断本机文件预览，而 `workspace/open` 又在网络错误或 `5xx` 时不一致地放行。
   - 前端 [`auth-fetch.ts`](../../../../src/IM/frontend/src/features/auth/auth-fetch.ts) 在 `sessionMode === "offline_cached"` 且无在线 `accessToken` 时对 `/desktop/*` 请求统一短路返回合成 `503`，[`use-desktop-local-agents.ts`](../../../../src/IM/frontend/src/desktop/use-desktop-local-agents.ts) 亦要求非空 `accessToken` 才查询 `/desktop/v1/local-node/inspect`，导致断网查看已缓存聊天时连本机自己电脑上的工作区文件也无法点击预览或定位。

## 目标状态

1. **纯本地零 IM 往返工作区安全鉴权与端到端离线可用**：
   - Desktop 宿主处理本机工作区操作（`/desktop/v1/workspace/open`、`/desktop/v1/workspace/file-meta`、`/desktop/v1/workspace/file-read`）与本机节点只读状态查询（`/desktop/v1/local-node/inspect`）时不再向远端 IM 发起 `/im/v1/auth/me`、`lan::check` 或 `/im/v1/agents/:agent_id/workspace/authorize` 请求，直接基于同源能力 Cookie、当前活跃工作区 `context_epoch`、宿主本地持久化的当前工作区登录会话身份（`sessions.by_origin[storage_key]`）以及 `local-admin` 的 `owner_id` 与 `realpath` 工作区边界完成校验。
   - 前端在 `offline_cached` 模式下放行上述纯本地回环只读/打开请求并保持 Artifact 工作台会话键在离线重连前后稳定，使本机拥有者在断网时仍可即时识别本机 Agent 并点击预览或定位本机工作区文件；未登录、退出登录、跨工作区切换、外来账号（`foreign_owner`）、路径穿越与可执行脚本直开拦截等本地安全边界保持零削弱。
2. **极简无按钮、无尾部图标的本地路径直点体验**：
   - 聊天 Markdown `file://` 链接与工具卡片/Work 明细中的本机工作区路径移除全部行内附加按钮与尾部图标，在 Desktop 本机节点归属 Agent 下仅渲染干净可点击的链接或路径文本：存在右侧 Artifact 工作台时点击直接打开右侧工作台预览（由工作台顶栏及目录/受限卡片承载系统定位与默认应用打开），独立设置页无右侧工作台时点击按安全策略打开或定位文件并仅在失败时就地提示。

## 用户侧验收标准（不变性）

在聊天、话题、侧栏实时 Work 与设置页 Work 中，用户阅读含本机文件链接或工具读写路径的记录时不再出现多余的行内三按钮或尾部图标；点击本机路径即可在右侧 Artifact 工作台只读预览或在文件管理器/默认应用中打开，且断网期间同样可用，所有安全与跨端边界保持不变。

### Requirement: Desktop 本机工作区路径直点预览与纯本地鉴权保持既有安全与跨端边界

#### Scenario: 在聊天、工具过程与 Work 视图中一键点击本机路径打开右侧预览或本地定位（含离线状态）
- **GIVEN** 用户在 Crewden Desktop 已登录拥有本机受管节点的账号（无论远端 IM 处于在线还是断网 `offline_cached` 状态），且聊天消息、工具过程卡片或侧栏/设置 Work 详情中包含该本机节点所属 Agent 工作区内的 `file://` 链接或文件路径
- **WHEN** 用户查看该消息或展开工具详情并点击该文件链接或路径文本
- **THEN** 链接与工具路径行内不展示 `预览` / `打开文件` / `在 Finder·资源管理器中显示` 附加按钮或尾部图标；在带右侧工作台的会话与侧栏 Work 中点击路径直接在右侧 Artifact 工作台打开只读预览（不影响外层折叠卡片开关，且工作台顶栏及目录/可执行文件卡片继续提供刷新、系统文件管理器定位与常规文件默认应用打开）；在无右侧工作台的独立设置 Work 页点击常规文件调用系统默认应用打开、点击可执行脚本调用文件管理器定位
- **AND** 整个预览与打开链路不依赖远端 IM 网络往返，在远端 IM 或局域网不可达期间同样即时成功，且离线打开的工作台标签在网络重连后不被意外清空。

#### Scenario: Web 端、远端节点、退出登录、外来账号及路径越界/可执行安全边界保持一致
- **GIVEN** 用户在浏览器 Web 端、查看非本机节点所属 Agent、处于未登录/已退出状态、使用非本机节点拥有者账号登录 Desktop，或目标路径指向工作区外/符号链接越界/可执行脚本
- **WHEN** 用户查看工具路径或尝试请求本机工作区预览与打开接口
- **THEN** Web 端与非本机节点 Agent 的工具路径保持原有纯文本/`<code>` 不可点击展示、`file://` 链接保持不可点击文本；未携带 Desktop 同源能力 Cookie、已退出登录、跨工作区 `context_epoch` 失效或非本机节点拥有者账号的请求均被拒绝；超出 `workspace_root` 的路径与符号链接越界仍返回 `403` 拒绝，可执行脚本与应用程序包仍仅允许只读看源码与文件管理器定位、禁止直接执行。

## 影响范围

- **Desktop Rust 宿主**：`apps/desktop/src/host_server.rs`（`handle_workspace_open`、`authorize_and_resolve_workspace_read`、`handle_local_inspect` 纯本地会话身份解析与移除 `WORKSPACE_AUTHORIZE` / `lan::check` 依赖，保留全部本地安全校验与单测）。
- **Web / Desktop 共享前端**：
  - `src/IM/frontend/src/features/auth/auth-fetch.ts`、`src/IM/frontend/src/desktop/use-desktop-local-agents.ts`、`src/IM/frontend/src/features/chat/artifacts/artifact-context.tsx`（`offline_cached` 下纯本地 Desktop 回环调用放行与会话键稳定）；
  - `src/IM/frontend/src/desktop/workspace-path-actions.tsx`、`src/IM/frontend/src/desktop/desktop.css`、`src/IM/frontend/src/features/chat/components/native-tool-detail.tsx`、`src/IM/frontend/src/features/chat/components/tool-detail-renderers.tsx`、`src/IM/frontend/src/features/settings/agents/agent-work-presenters.tsx`、`src/IM/frontend/src/features/chat/artifacts/sidebar-agent-work-view.tsx`、`src/IM/frontend/src/features/chat/artifacts/sidebar-agent-work.css`（移除行内三按钮，统一为零按钮/零尾部图标的路径直点交互并清理废弃样式）。
- **长青契约**：`docs/specs/im/desktop-client.md`。

## 迁移与回滚策略

- **向后兼容与无需数据迁移**：不涉及数据库或本地配置文件 schema 变更；中心服务端 `apps/im-server` 的 `POST /im/v1/agents/:agent_id/workspace/authorize` 路由与共享契约定义保持原样不删除，旧版 Desktop 客户端二进制连接新版 IM Server 时继续正常工作。
- **回滚方式**：变更完全收敛于 Desktop 宿主回环鉴权分支与前端路径渲染组件，如需回滚可直接整单还原对应提交，不影响任何持久化用户会话或工作区文件。
