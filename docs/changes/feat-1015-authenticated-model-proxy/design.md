# feat-1015: 支持配置需账号密码认证的 HTTP/HTTPS 模型代理 — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

- **共享契约与解析/合成纯函数**（`packages/product-contracts/`）：
  - `packages/product-contracts/src/desktop-local-wire.ts`：当前 `inspect` 输出与 `config` 输入共用同一 `proxy = z.object({ enabled: bool, url: str, no_proxy: str })`（L13），缺少 `username`、`has_password`（读侧）与 `password`、`clear_password`（写侧）字段。
  - `packages/product-contracts/src/desktop-local.ts`：`validateDesktopProxyUrl`（L117）仅做基础 `new URL` 与 `http:`/`https:` 校验；`extractDesktopProxySettings`（L142）原样返回 `HTTPS_PROXY`/`HTTP_PROXY`/`ALL_PROXY` 原文（若手工在 `config.yaml` 写了 `user:pass@` 会直接明文回显）；`mergeDesktopEnvironment`（L176）将 `proxy.url` 原样写入 9 个托管代理环境变量。
  - `packages/product-contracts/src/agent-health.ts`：`sanitizeFailureDetail`（L95）当前脱敏 `Bearer`/`Basic` 与 `sk-`/`api_key`，尚未脱敏错误原文里可能附带的 `http(s)://user:pass@host` URL 凭据。
- **桌面原生宿主校验代码生成**（`scripts/` & `apps/desktop/`）：
  - `scripts/generate-desktop-http.ts` 与 `scripts/render-desktop-local.ts` 根据 `@nano/product-contracts` 生成 `apps/desktop/src/generated_desktop_http.rs`（校验 `/desktop/v1/local-node/inspect` 与 `/desktop/v1/local-node/config` 的 HTTP JSON 响应）以及 `apps/desktop/src/generated_desktop_local.rs`（`admin_config_input` / `admin_inspect_output` 校验 `local-admin` 子进程的 JSON 输入与输出）。
  - `apps/desktop/src/host_server.rs`（`handle_local_inspect` L2607、`handle_local_config` L3182）与 `apps/desktop/src/local_node.rs`（`run_local_admin_sync` L1398）将 JSON 经 `stdin` 传给 `apps/node` 并依赖上述生成校验器把关。
- **本机节点管理与生命周期**（`apps/node/`）：
  - `apps/node/src/local-admin.ts`：`inspectConfiguredLocalNode`（L916）调用 `extractDesktopProxySettings`；`updateLocalNodeConfig`（L1137）调用 `mergeDesktopEnvironment` 并用 `sameEnvironment`（L1186）判定是否可走 `LocalNodeBridge` 免重启热更新；`classifyConfigValidationCode`（L1107）映射校验错误码；`readLogTail`（L830）返回 `gateway.log` 尾部给桌面日志面板；重启失败回滚路径（L1242）回传 `restartError.message`。
  - `apps/node/src/lifecycle.ts`：`applyGatewayEnvironment`（L546）写入 `process.env` 并调用 `setGlobalProxyFromEnv()`（L573）或 `applyLanRoute`（L572）；`extractLogFailure`（L744）从 `gateway.log` 截取启动失败首行。
- **共享前端两个代理配置入口**（`src/IM/frontend/src/`）：
  - `src/IM/frontend/src/features/settings/models/model-proxy-dialog.tsx`：`safeAddress`（L23）强制 `!url.username && !url.password`，明确拒绝任何认证代理；`sameProxy`（L19）仅比对 `enabled`/`url`/`no_proxy`；L167 使用 `/[@?#]/` 切换地址框 `type="password"` 作为旧防泄密权宜措施；L118–125、L179 承载首次引导与日常管理的提示文案。
  - `src/IM/frontend/src/desktop/desktop-local-computer-card.tsx`：高级运行设置区（L795–848）只有启用开关、代理地址与 `NO_PROXY` 输入框，缺少账号/密码字段、粘贴拆分与路径/查询串前端一致性校验；`envChanged`（L384）仅比对 `enabled`/`url`/`no_proxy`；`localizeConfigSaveError`（L35）映射后端错误码。

### 既有约束

1. **架构分层与边界**（`AGENTS.md` / `SPEC.md`）：`packages/product-contracts` 持有跨端契约与纯校验/脱敏函数；`apps/desktop/src/generated_desktop_http.rs` 与 `apps/desktop/src/generated_desktop_local.rs` 严禁手改，必须经 `pnpm exec tsx scripts/generate-desktop-http.ts` 生成并通过 `--check` 校验。
2. **凭据传输与落盘安全**：`run_local_admin_sync` 必须继续通过 `stdin` 传参（严禁放进命令行参数暴露给 `ps`）；`config.yaml` 继续由 `atomicPrivate` 以 `0o600`（Windows 由 `protectConnectionDirectory` 加私有 ACL）落盘。
3. **热更新与冲突保护不变性**：`DesktopLocalComputerCard` 仅改 `worker_runtimes` / `tool_approval_model` 时必须保持 `envChanged === false`（走 `LocalNodeBridge` 免重启热更新）；`ModelProxyDialog` 保持提交前二次 `inspect` 冲突检测、在途任务确认与原 API/CLI 草稿保留。
4. **关键场景边界与内置 Skill**：不修改 `onboarding-page.tsx`（保持 `ci_change_scope.py` 中 `creation` 旅程零漂移）；核对 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/getting-started.md` L10 仅概括桌面端支持代理管理，无工具参数或模型可见信息变化，无需新增或修改随包内置 Skill，也不触发 `agent-context-review`。

### 可复用能力

- **Node.js `setGlobalProxyFromEnv()` 与子进程环境继承**（`apps/node/src/lifecycle.ts:573`、`lan-identity.ts:15`）：继续复用。Node 内置 `EnvHttpProxyAgent` 原生解析 `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY` 中的 RFC 3986 `user:pass@` 并发送 `Proxy-Authorization: Basic ...`，同时子进程（DSH、外部 CLI、模型探针）自动继承环境变量。
- **桌面契约生成管线**（`scripts/generate-desktop-http.ts` + `scripts/render-desktop-local.ts`）：继续复用。已原生支持可选 `z.string().optional()` / `z.boolean().optional()` 生成 `is_none_or(...)` Rust 校验代码。
- **`ModelProxyDialog` 与 `DesktopLocalComputerCard` 既有容器、权限门禁与生命周期逻辑**：继续复用，仅抽取共享的代理表单状态、粘贴拆分、校验与凭据字段组件，不改动两处的外框视觉系统与既有重连/回滚管线。

### 相关历史

- `docs/changes/archive/feat-940-model-network-proxy/`：在首次引导（API 与本机 CLI）及日常模型服务页引入 `ModelProxyDialog`。彼时因未设计只写密码契约与拆分表单，在前端 `safeAddress` 中临时禁止含账号密码的代理地址，并留下 `models-page.test.tsx` L492（断言拒绝 `http://user:pass@localhost`）与 L530（断言首次引导不出现 `CLI tools` 等词）。本 unit 在延续其视觉风格、右栏嵌页、节点权限与重连体验的基础上，正式补齐认证代理端到端能力并更新对应旧断言。

## 架构总览

```mermaid
flowchart LR
  subgraph UI["共享前端 (src/IM/frontend/src)"]
    MPD["ModelProxyDialog<br/>首次引导 API/CLI &amp; 日常模型设置"]
    DLCC["DesktopLocalComputerCard<br/>本机节点高级运行设置"]
    DPF["desktop-proxy-fields<br/>统一粘贴拆分 / 掩码密码 / 脏检与校验"]
    MPD --> DPF
    DLCC --> DPF
  end

  subgraph Contracts["@nano/product-contracts"]
    WIRE["desktop-local-wire.ts<br/>proxyInspect / proxyInput"]
    LOGIC["desktop-local.ts<br/>splitDesktopProxyUrl / extract / merge / redact"]
    HEALTH["agent-health.ts<br/>sanitizeFailureDetail (+URL脱敏)"]
  end

  subgraph Desktop["Desktop 原生宿主 (apps/desktop)"]
    HOST["host_server.rs &amp; local_node.rs<br/>stdin/stdout 桥接"]
    GEN["generated_desktop_http.rs<br/>generated_desktop_local.rs"]
    HOST --> GEN
  end

  subgraph Node["本机节点 (apps/node)"]
    ADMIN["local-admin.ts<br/>inspect / config / readLogTail"]
    LIFE["lifecycle.ts<br/>applyGatewayEnvironment &amp; extractLogFailure"]
    CFG[("config.yaml (0600)<br/>HTTP(S)_PROXY / ALL_PROXY")]
    ADMIN --> LIFE
    ADMIN --> CFG
  end

  DPF --> LOGIC
  DPF -->|GET inspect / PUT config| HOST
  WIRE -.->|generate-desktop-http.ts| GEN
  HOST -->|stdin JSON| ADMIN
  ADMIN --> LOGIC
  LIFE --> LOGIC
```

- **Before**：`inspect` 与 `config` 共用三字段 `proxy`，`ModelProxyDialog` 拒绝任何带 `user:pass@` 的 URL，`DesktopLocalComputerCard` 无账号密码字段，`extractDesktopProxySettings` 原样吐出环境变量，`readLogTail`/`sanitizeFailureDetail` 不脱敏 URL userinfo。
- **After**：读侧 `proxyInspect` 恒返回脱敏干净地址 + 可选账号 + `has_password`，写侧 `proxyInput` 支持可选 `username`/`password`/`clear_password`；共享纯函数完成宽容粘贴拆分、严格 RFC 3986 `encodeURIComponent` 合成与全链路 URL 凭据脱敏；两处 UI 复用同一套凭据表单、粘贴拆分、脏检/冲突检测、错误文案与“本地命令行工具继承代理”提示。

## 关键决策

### 1. 拆分 `proxyInspect` 与 `proxyInput` 契约并保持可选字段向后兼容，同步重新生成 Rust 宿主校验器

**结论**：在 `packages/product-contracts/src/desktop-local-wire.ts` 中将 `proxy` 拆为读侧 `proxyInspect`（增可选 `username?: string`、`has_password?: boolean`）与写侧 `proxyInput`（增可选 `username?: string`、`password?: string`、`clear_password?: boolean`），并运行 `pnpm exec tsx scripts/generate-desktop-http.ts` 同步更新 `apps/desktop/src/generated_desktop_http.rs` 与 `apps/desktop/src/generated_desktop_local.rs`。

- **理由**：读写契约职责分离从类型层杜绝 `inspect` 返回 `password` 字段的可能；新增字段均设为 `.optional()`，Rust 端生成 `is_none_or(...)`，完全兼容旧 mock、单测及热切换过渡期的旧节点包，且无需改动 `scripts/render-desktop-local.ts` 或 `GeneratedWKBridge.swift`。
- **拒绝备选**：继续复用单一 `proxy` 对象并在其中加 `password?: string` — 会导致 `inspect` 响应 schema 合法化明文密码回传，违背只写防泄漏原则。
- **风险**：若仅改 TS 契约未重跑生成器，`pnpm check:client-contracts` 与 Rust 宿主运行期校验会失败；将 `--check` 纳入 M1 退出标准。

### 2. 代理密码实行“只写不回显 + 留空沿用 + 显式清除 / 清空原认证账号自动清除 / 停用彻底销毁”状态机

**结论**：`extractDesktopProxySettings` 永远只产出脱敏干净 `url`、`username` 与 `has_password`；`mergeDesktopEnvironment` 按明确优先级解析最终凭据，确保无关配置保存保持 `sameEnvironment === true`（继续免重启热更新），且不会把旧认证账号的密码意外遗留给新无账号代理。

- **理由**：
  1. 在 `DesktopLocalComputerCard` 勾选执行引擎或切换审核模型时，前端发出 `username` 原值、省略 `password` 且 `clear_password` 为假；后端从 `existing` 还原原密码并合成与磁盘完全一致的环境变量，`sameEnvironment` 判定未变，直接走 `LocalNodeBridge` 免重启热生效。
  2. 用户只修改代理端口/主机或只修改非空 `username` 且密码框留空时，沿用原密码，符合用户明确确认的体验预期。
  3. 当原本有非空 `existingUsername`、而本次用户显式将 `username` 清空为 `""` 且未输入新 `password` 时（典型场景：从公司认证代理切回家里 `http://127.0.0.1:7890` 仅清空了账号），后端自动清除原密码而非生成 `http://:oldpass@127.0.0.1:7890`，避免将公司密码静默发往新代理；而若原先本身就是无账号的 token 代理（`existingUsername === ""` 且 `existingPassword !== ""`），无关保存仍继续沿用该 token 密码。
  4. 当 `proxy.enabled === false` 时删除全部 9 个托管代理环境变量，旧凭据从 `config.yaml` 彻底消失。
  5. **历史尾斜杠一次性归一化说明**：旧版 `validateDesktopProxyUrl` 允许保存带尾斜杠的代理地址（如 `http://127.0.0.1:7890/`），新版 `extractDesktopProxySettings` 与 `composeDesktopProxyUrl` 统一归一化为不含尾斜杠的 canonical origin（`http://127.0.0.1:7890`）。因此存量带尾斜杠旧配置在升级后首次保存任意设置时，因环境变量字符串首次归一化会触发一次平滑重启，之后的所有无关保存均稳定命中 `sameEnvironment === true` 走免重启热更新。
- **拒绝备选**：
  - 任何情况下留空都无条件沿用旧密码 — 在用户清空账号切到家庭代理时会静默泄露公司密码。
  - 修改 `url` 就强制清空旧密码 — 违背用户确认的“仅改 `url`/`username` 时留空沿用原密码”（如公司切换同域代理端口或香港/深圳同账号节点）。
- **风险**：用户在 UI 上清空原非空账号时若不提示，可能误以为密码仍保留；前端在 `initial.username` 非空且用户将 `username` 清空时同步将密码区切换为“保存后将清除已保存密码”状态，保持前后端行为 100% 透明一致。

### 3. 粘贴拆分与 URL 编码严格区分“独立输入框原样编码”与“粘贴完整链接宽容拆分”，禁用 `URL.password =` 赋值

**结论**：在 `packages/product-contracts/src/desktop-local.ts` 中实现共享纯函数 `splitDesktopProxyUrl`、`validateDesktopProxyOrigin` 与 `composeDesktopProxyUrl`：合成认证 URL 时必须用 `encodeURIComponent(username)` / `encodeURIComponent(password)` 拼接 `${protocol}//${auth}@${host}`，**禁止**使用 WHATWG `url.username =` / `url.password =` setter。

- **理由**（已通过 Node.js 实测核验）：
  - Node.js `new URL(origin)` 的 `url.password = "P@ss:w#rd%20!"` 不会将 `%20` 中的 `%` 转义为 `%25`，后续 `decodeURIComponent` / `EnvHttpProxyAgent` 解码会变成空格而导致认证失败；改用 `encodeURIComponent` 可使 `%20`、`%25`、`@`、`:`、`#`、`?`、`/`、`\`、`+`、`&`、`=` 与空格 100% 无损往返。
  - 企业密码常含未编码的 `@`、`:`、`#`、`?`、`/`、`\`，直接交给 `new URL(raw)` 会把 `#` 误判为 fragment 导致解析彻底错乱。`splitDesktopProxyUrl` 执行以下确定性步骤：
    1. 用大小写不敏感正则 `/^(https?):\/\/(.*)$/i` 匹配协议并归一化为小写 `http:` / `https:`（`socks://` 明确抛 `invalid_proxy_scheme`，其余非 HTTP/HTTPS 抛 `invalid_proxy_url`）；
    2. **路径/查询/锚点含 `@` 防误拆前置守卫**：先尝试标准 `new URL(trimmed)`；若其解析成功且 `!std.username && !std.password`（无 userinfo）但存在非根路径、查询串或锚点（`std.pathname !== '/' || std.search || std.hash`），立即拒绝为 `invalid_proxy_url`（直接拦下 `http://proxy.corp/foo@bar`、`http://proxy.corp?email=a@b.com`、`http://proxy.corp#a@b` 与 `http://proxy.corp:8080/foo@bar`）；
    3. 若 `rest` 不含 `@`，按干净 origin 校验；若含 `@`，定位**最后一个 `@`** 拆出 `userinfo` 与 `hostPart`：若 `userinfo === ''`（`http://@host:8080`）或 `userinfo === ':'`（`http://:@host:8080`），显式拒绝为 `invalid_proxy_credentials`；
    4. 按 `userinfo` 中**第一个 `:`** 拆为 `rawUser` 与可选 `rawPass`（允许密码含多个 `:`），若 `rawUser` 含 `/`、`?`、`#` 则拒绝为 `invalid_proxy_url`；并校验 `${scheme}://${hostPart}` 本身可解析为合法干净 origin（非空 `hostname`、无 userinfo、`pathname === '/'`、无 `search`/`hash`、无控制字符）。
  - 对粘贴 URL 中的 `rawUser`/`rawPass` 使用 `safeDecodeUserinfoComponent`：对合法 `%XX` 序列解码一次（避免已编码链接如 `P%40ss%3A1` 保存时被双重编码成 `P%2540ss%253A1`），遇到非合法百分号字面量（如 `100%ok`）捕获 `URIError` 并原样保留；而在独立「代理账号」「代理密码」输入框中输入的值**绝不做解码**，原样 `encodeURIComponent` 编码（也不对密码做 `.trim()`，保留首尾空格密码）。
- **拒绝备选**：依赖原生 `new URL(raw)` 直接解析粘贴文本 — 遇密码含 `#`、`?`、`\` 会错误截断主机名。
- **风险**：极少数用户若在**粘贴的未编码完整 URL** 中恰好包含字面 `%20`（恰好也是合法 hex 转义），按 RFC 3986 无法与已编码空格区分；可在独立密码框直接粘贴或输入字面 `%20`（无损保留），在设计与单测中明确该语义边界。

### 4. 抽取共享前端代理表单模块，统一 `ModelProxyDialog` 与 `DesktopLocalComputerCard` 的体验、校验与作用域提示

**结论**：新增 `src/IM/frontend/src/desktop/desktop-proxy-fields.tsx`（含纯状态/校验/payload 辅助与紧凑表单子组件），同时被 `ModelProxyDialog`（首次引导 API/CLI 与日常模型设置）与 `DesktopLocalComputerCard`（本机节点高级运行设置）消费。

- **理由**：
  - 消除两处此前校验分叉（`ModelProxyDialog` 拒绝凭据与路径，`DesktopLocalComputerCard` 无前端路径校验且无凭据字段），确保粘贴拆分、失焦/提交兜底拆分、错误码本地化、脏态/冲突检测与“已保存密码”清除/撤销交互完全一致。
  - 将「代理账号（可选）」与「代理密码（可选）」以紧凑两列并排排布在「代理地址」正下方（窄于 `420px` 自动单列折行），直接可见（不藏进折叠 `<details>`）且兼容 `840×680` 首次引导右栏的一屏高度约束。
  - **前端自动拆分与冲突凭据拦截边界**（确保与 `spec.md` 完全一致、绝不静默覆盖用户已填独立凭据）：
    - **`onPaste`（代理地址框粘贴）**：仅当独立凭据区无用户手工填写的冲突值——即（a）独立账号、密码均为空且未勾选清除，**或**（b）独立凭据仍等于初始 `inspect` 读取态且用户未手工改动过（`draft.username === (initial?.username ?? '') && draft.password === '' && !draft.clear_password`，允许重开已有代理后全选地址栏粘贴一条新完整代理链接）——才立即拆分写入干净地址、账号与掩码密码（密码直入 `type="password"` 框，不在地址栏明文停留）并显示轻量提示「已自动拆分代理地址与认证凭据」；若用户已手工填写独立账号/密码或已勾选「清除已保存密码」，`onPaste` 不静默覆盖独立凭据，保留原草稿并在提交时触发 `invalid_proxy_credentials` 冲突拦截。
    - **`onBlur` 与提交保存（`buildProxyConfigPayload`）**：仅当独立凭据区完全为空且未勾选清除（`draft.username.trim() === '' && draft.password === '' && !draft.clear_password`）时，才对地址栏中手工键入或自动填充（含 `userEvent.type`）的完整认证链接执行兜底拆分；一旦独立账号非空、独立密码非空或已勾选「清除已保存密码」，`onBlur` 与保存绝不覆盖用户输入，而是保留全部草稿并在提交时以 `invalid_proxy_credentials` 明确阻断提示。
  - 统一补充简洁作用域提示：首次引导使用自然用户语言提示“这台电脑上的 Crewden 及本机命令行工具都会使用此代理，已填内容会保留”（并同步更新 `models-page.test.tsx:530` 中过时的文案断言）；日常模型设置与本机节点高级设置明确说明本节点上的助手与本地命令行工具会继承该代理环境变量。
- **拒绝备选**：在两个组件里各自复制粘贴一套拆分与密码清除状态 — 容易再次漂移。

### 5. 全链路凭据脱敏防泄漏与 `process.env` 隔离回滚清理

**结论**：在 `packages/product-contracts/src/desktop-local.ts` 新增共享 `redactUrlCredentials(text: string): string`，采用带捕获组正则 `/(https?:\/\/[^\s/'"`<>:]*:)[^\s/'"`<>]*@/gi` 替换为 `$1[redacted]@`，并统一接入日志与错误出口（且 `readLogTail` 先逐行脱敏再过滤）；同时在 `apps/node/src/local-admin.ts` 的 `updateLocalNodeConfig` 中对 `process.env` 执行快照恢复与已移除托管键清理，杜绝失败回滚或关闭代理后向重启节点泄露残留代理凭据。

- **理由**：
  1. **脱敏正则与防旁路**：
     - 捕获组 `($1)` 保留 `http(s)://username:`（允许空用户名如 `http://:tok@host:8080` → `http://:[redacted]@host:8080`），密码段 `[^\s/'"`<>]*` 贪婪匹配至 authority 末尾的最后一个 `@`（完整覆盖含未编码 `@`/`:`/`#`/`?` 的密码如 `http://u:P@ss:1@proxy:8080` → `http://u:[redacted]@proxy:8080`，且遇 `/` 或空白即停，不误伤 `http://proxy:8080/api?email=a@b.com`）。
     - `readLogTail`（`apps/node/src/local-admin.ts:830`）必须**先对每行执行 `redactUrlCredentials` 与 `Basic`/`Bearer` 鉴权头脱敏，再执行 `query` 关键字过滤**，杜绝通过 `?log_query=<密码片段>` 进行日志搜索旁路探测。
     - 同步接入 `agent-health.ts:sanitizeFailureDetail`、`lifecycle.ts:extractLogFailure`、`local-admin.ts:updateLocalNodeConfig` 的校验与 `restart_rolled_back` 错误出口，以及前端 `localizeConfigSaveError`（兜底分支不直接裸显未脱敏 `raw`，至少经 `redactUrlCredentials` 脱敏或返回固定本地化文案）；`extractDesktopProxySettings` 对手工改坏且含 `@` 的异常代理值实行 fail-closed 脱敏。
  2. **重启失败回滚与停用代理的 `process.env` 清理**（修复既有 `applyGatewayEnvironment` 只写不删缺陷）：
     - `apps/node/src/lifecycle.ts:546` 的 `applyGatewayEnvironment` 仅覆盖 `config.gateway.environment` 中存在的键而不删除缺省键，且 `manageGateway`（`lifecycle.ts:822`）以 `env: process.env` 拉起后台 Gateway。
     - 为保持 `lifecycle.test.ts:268` 等既有调用兼容，`updateLocalNodeConfig` 在执行 `applyGatewayEnvironment(nextValue)` + `manageGateway(..., 'restart')` 前，先完整保存当前 `process.env` 快照（`previousEnv`），并显式 `delete process.env[key]` 清理两类键：① 当目标配置未启用代理（或去掉了 `NO_PROXY`）时，`DESKTOP_PROXY_MANAGED_KEYS` 中所有不在 `nextValue.gateway.environment` 里的键；② 原本在 `config.value.gateway.environment` 中存在、但在 `nextValue.gateway.environment` 中已被用户删除的环境变量键。
     - 当重启失败进入 `catch (restartError)` 回滚路径时，除通过 `atomicPrivate` 还原 `config.yaml` 外，**先将 `process.env` 严格还原至 `previousEnv` 快照并清理不在 `restored.value.gateway.environment` 里的 `DESKTOP_PROXY_MANAGED_KEYS`**，再调用 `applyGatewayEnvironment(restored.value)` 与 `manageGateway(restored.path, restored.value, 'start')`，确保原节点绝不继承被回滚的失败认证代理或明文密码。

## 接口与数据流

### 1. 共享契约（`packages/product-contracts/src/desktop-local-wire.ts`）

```ts
const proxyInspect = z.object({
  enabled: bool,
  url: str,
  no_proxy: str,
  username: str.optional(),
  has_password: bool.optional(),
});

const proxyInput = z.object({
  enabled: bool,
  url: str,
  no_proxy: str,
  username: str.optional(),
  password: str.optional(),
  clear_password: bool.optional(),
});
```

- `inspect` 使用 `proxy: proxyInspect.optional()`；`config` 使用 `proxy: proxyInput`。
- 导出类型：`DesktopProxySettings = z.output<typeof proxyInspect>`，`DesktopProxyConfigInput = z.output<typeof proxyInput>`。
- `scripts/generate-desktop-http.ts` 自动在 `generated_desktop_http.rs` 与 `generated_desktop_local.rs` 生成对应的可选字段校验。

### 2. 凭据解析与持久化真值表（`mergeDesktopEnvironment`）

| 场景 | 输入 `proxy` 关键字段 | `existing` 原值 | 最终写入的代理凭据 | 节点在线且仅此项未变时 |
|---|---|---|---|---|
| 首次配置认证代理（表单拆分后提交） | `enabled: true, url: origin, username: "u", password: "p"` | 无 | `encodeURIComponent("u"):encodeURIComponent("p")` | 重启生效 |
| 仅填账号无密码代理 | `enabled: true, url: origin, username: "u"` | 无 | `encodeURIComponent("u")`（无冒号） | 重启生效 |
| 无关修改（执行引擎 / 审批模型） | `enabled: true, url: origin, username: "u"`（省略 `password`） | `u:p@origin` | 沿用 `u:p`（`sameEnvironment === true`） | **免重启热更新** |
| 仅改 `url` / `no_proxy` / 非空 `username` | `enabled: true, url: origin2, username: "u2"`（省略 `password`） | `u:p@origin` | 沿用原 `p` → `u2:p@origin2` | 重启生效 |
| 更换新密码 | `enabled: true, url: origin, username: "u", password: "p2"` | `u:p@origin` | 替换为 `p2` → `u:p2@origin` | 重启生效 |
| 显式清除密码 | `enabled: true, url: origin, username: "u", clear_password: true` | `u:p@origin` | 清除密码 → `u@origin`（若 `u === ""` 则无认证） | 重启生效 |
| 清空原非空账号切无认证代理 | `enabled: true, url: origin2, username: ""`（无新 `password`） | `u:p@origin` | 自动清除旧密码 → 无认证 `origin2` | 重启生效 |
| 已有无账号 token 代理做无关修改 | `enabled: true, url: origin, username: ""`（无新 `password`） | `:tok@origin` | 沿用 `:tok`（`sameEnvironment === true`） | **免重启热更新** |
| 兼容直传含凭据完整 URL（未填独立字段） | `enabled: true, url: "http://u:p@host:8080"` 且 `hasSeparateCredentialIntent === false`（即 `!(Boolean(proxy.username?.trim()) || Boolean(proxy.password) || Boolean(proxy.clear_password))`） | 任意 | 经 `splitDesktopProxyUrl` 拆分后编码写入 | 重启生效 |
| 地址含凭据且与独立字段同时提交 | `url` 含内嵌凭据且 `hasSeparateCredentialIntent === true`（`Boolean(proxy.username?.trim()) || Boolean(proxy.password) || Boolean(proxy.clear_password)`） | 任意 | 422 `invalid_proxy_credentials` 拒绝 | 拒绝，保留原配置 |
| 地址含空凭据（`http://@host:8080` 或 `http://:@host:8080`） | `enabled: true, url: "http://@host:8080"` 或 `"http://:@host:8080"` | 任意 | 422 `invalid_proxy_credentials` 拒绝 | 拒绝，保留原配置 |
| 关闭代理 | `enabled: false` | `u:p@origin` | 删除全部 9 个托管代理环境变量（并同步清理 `local-admin` 重启前 `process.env` 中对应键），彻底清除凭据 | 重启生效（若原已启用） |

> 注 1（旧客户端兼容）：旧调用方若省略 `username`（`username === undefined`）且 `!proxy.clear_password` 且 `url` 不含凭据，视为兼容旧客户端的未修改账号意图，沿用 `existingUsername` 与 `existingPassword`；显式传入 `username: ""`、`password: ""` 或 `clear_password: false` 时，`hasSeparateCredentialIntent` 均为 `false`。
> 注 2（单侧凭据运行时边界）：经实测核验，标准双侧凭据 `http://user:pass@host:port` 在 Node 内置 `fetch`（`EnvHttpProxyAgent`）、DSH `undici` `ProxyAgent`、`node:https` 与外部 CLI 均正确发送 `Proxy-Authorization: Basic base64(user:pass)`；仅账号 `http://user@host:port` 在 DSH `ProxyAgent`/`node:https` 发送 `Basic base64("user:")`，Node 内置 `fetch` 不发；仅密码 `http://:tok@host:port` 仅在 `node:https` 与外部 CLI 发送认证头，`undici`（`fetch`/`ProxyAgent`）不发。后端保留对单侧凭据配置的兼容，企业认证代理推荐使用标准账号+密码组合。

### 3. 核心交互与状态校验

- **`sameInspectProxy(a, b)`**（`ModelProxyDialog` 并发冲突检查）：同时比对 `enabled`、`url`、`no_proxy`、`username ?? ''`、`Boolean(has_password)`。
- **`isProxyDraftChanged(initial, draft)`**（`ModelProxyDialog` 保存按钮启用条件与 `DesktopLocalComputerCard` `envChanged` / `requiresRestart`）：
  - `Boolean(initial?.enabled) !== draft.enabled` → `true`；
  - 若 `!draft.enabled` → `false`；
  - 否则任一满足即 `true`：`url` 变化、`no_proxy` 变化、`username` 变化、`draft.password.length > 0`、`Boolean(initial?.has_password) && draft.clear_password`。
- **错误码分类**（`apps/node/src/local-admin.ts:classifyConfigValidationCode` + 前端共享本地化）：
  - `invalid_proxy_scheme`（`socks://`）
  - `invalid_proxy_url`（非 `http(s)`、无主机名、含路径/查询/锚点或无效字符）
  - `invalid_proxy_credentials`（凭据含控制字符 `\0`/`\r`/`\n`、空 userinfo `http://@host` / `http://:@host`、或地址与独立字段凭据冲突）

### 4. 主流程时序

```mermaid
sequenceDiagram
  actor User as 企业内网用户 (Desktop)
  participant UI as ModelProxyDialog /<br/>DesktopLocalComputerCard
  participant Host as Desktop Host (Rust)<br/>generated validators
  participant Admin as apps/node local-admin
  participant GW as Node Gateway &amp;<br/>CLI / Probe

  User->>UI: 粘贴 http://u:P@ss@proxy.corp:8080
  UI->>UI: splitDesktopProxyUrl() 立即拆分<br/>url=http://proxy.corp:8080, user=u, pass=P@ss(掩码)
  User->>UI: 点击保存
  UI->>Host: PUT /desktop/v1/local-node/config (JSON)
  Host->>Host: admin_config_input 校验通过
  Host->>Admin: stdin 传入 config JSON
  Admin->>Admin: mergeDesktopEnvironment (encodeURIComponent)<br/>写入 config.yaml (0600)
  alt 仅改 worker_runtimes / approval_model (envChanged=false)
    Admin->>GW: LocalNodeBridge 免重启热更新（原密码不变）
  else 代理或环境变量变更 (envChanged=true)
    Admin->>GW: 校验 active_tasks / confirm_restart → 平滑重启
    GW->>GW: applyGatewayEnvironment → setGlobalProxyFromEnv()
  end
  Host->>Admin: local-admin inspect
  Admin-->>Host: proxy: { enabled, url(无凭据), username, has_password: true }
  Host->>Host: valid_local_config_reply 校验通过
  Host-->>UI: 返回脱敏 inspect + restarted
  UI-->>User: 恢复在线，返回原 API/CLI 表单经认证代理验证模型
```

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
|---|---|---|---|
| `Web` | `shared` | 共享 `src/IM/frontend/src/` 的 `ModelProxyDialog` 与 `desktop-proxy-fields`；普通浏览器访问时仍保持只读指路至目标电脑桌面端，不新增浏览器本地代理写入 | Frontend Vitest（`models-page.test.tsx`、`desktop-workspace.test.tsx`、新共享代理表单单测）+ Vite build + Chromium 隔离实页走查 |
| `Desktop (macOS)` | `native-sync` | 同步重新生成 `apps/desktop/src/generated_desktop_http.rs` 与 `apps/desktop/src/generated_desktop_local.rs` 以校验新 `proxyInspect` / `proxyInput` 字段，主窗口共享上述前端构建产物 | `pnpm exec tsx scripts/generate-desktop-http.ts --check` + `cargo test --manifest-path apps/desktop/Cargo.toml` + macOS 隔离实栈端到端旅程 |
| `Desktop (Windows)` | `native-sync` | 共享同一 `apps/desktop/src/generated_desktop_http.rs`、`generated_desktop_local.rs` 与前端产物；无额外 Windows 专有管道或安装器差异 | 同上 Rust 校验测试 + 受控 Windows `platform: 'win32-x64'` 启动上下文组件/实页测试（不宣称 Windows 真机） |
| `iOS` | `platform-exempt` | 原生 SwiftUI 客户端无本机节点托管及 `/desktop/v1/local-node/*` 管理面，不消费 `desktop-local-wire.ts`，`GeneratedWKBridge.swift` 无变化 | `pnpm exec tsx scripts/generate-desktop-http.ts --check`（确认 `GeneratedWKBridge.swift` 零漂移）+ `check_platform_parity.py` |
| `Node (macOS / Windows / Linux)` | `native-sync` | `apps/node/src/local-admin.ts`、`apps/node/src/lifecycle.ts` 与共享 `@nano/product-contracts/desktop-local` 承载代理凭据拆分/脱敏/沿用/清除、环境变量合成与日志脱敏，跨三系统统一生效 | `packages/product-contracts` & `apps/node` Vitest（含 `lifecycle.test.ts` 真实带 `Proxy-Authorization: Basic` 本地回环代理测试与 `desktop-local-admin.test.ts`） |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 1：全栈契约、桌面宿主校验、前端体验与端到端认证代理旅程 | 1. 契约拆分、URL 特殊字符编码、只写不回显/沿用/清除/防悬空密码、热更新分流、Rust 生成校验器与全链路脱敏是否正确无回归；2. 两处代理入口（首次引导、日常模型设置、本机节点高级设置）在 `1344×900` 与 `840×680` 下布局清晰、粘贴拆分与提示易懂；3. 真实本地带 Basic 鉴权代理端到端连通模型与 CLI 探测成立 | `change-code-review` + `frontend-experience-review` + `product-journey-review`（交付前，同一独立审查者共享同一活栈与产物） | 审查最终 diff、单测与 Rust/前端构建日志、`scripts/generate-desktop-http.ts --check`、`./scripts/docs-check`、`check_platform_parity.py`；在活着的隔离栈中以 Chromium 操作首次引导粘贴认证代理 → 保存重连 → 经真实 Basic 鉴权回环代理完成模型验证，并在本机节点高级设置验证不回显/无关修改免重启热更新/显式清除密码，核验两种视口截图与录屏 |

**关键旅程录屏**: 在本机 `~/.cache/nano-evidence/journeys/feat-1015-authenticated-model-proxy/` 录制连续关键旅程（不提交到 Git）：Chromium `1344×900` 完整记录 ① 首次引导测试模型因无代理失败 → ② 打开「配置网络代理」直接粘贴 `http://user:pass@127.0.0.1:<port>` 自动拆分并看到本地命令行工具继承提示 → ③ 保存等待重连后返回原 API 表单（草稿保留）经真实 Basic 鉴权代理验证成功 → ④ 进入「节点 → 本机节点 → 高级运行设置」确认地址已脱敏、密码不回显且展示已保存状态、仅改执行引擎免重启热生效以及显式清除密码生效；同时补充 `840×680` 紧凑视口下首次引导代理右栏与日常弹窗截图对照（因修正旧红字拦截体验，附修复前后关键画面说明）。

## 契约层增量 (delta-spec)

- `IM / Agents and Nodes`: [`specs/im/agents-nodes.md`](specs/im/agents-nodes.md) — 更新 `Web 与桌面端接入模型时可处理所选节点的网络代理`，增加认证代理直接粘贴拆分与独立输入、密码只写不回显与沿用/清除语义、以及本地命令行工具继承提示。
- `IM / Desktop Client`: [`specs/im/desktop-client.md`](specs/im/desktop-client.md) — 更新 `Desktop 提供本机节点运行状态、运行日志与本机专属配置的图形化管理`，同步本机节点高级设置卡片的认证代理表单、只写密码保护（含无关修改保持免重启热更新）、命令行工具继承提示与日志/错误凭据脱敏保证。

## 风险与回退

- **风险 1：特殊字符密码在“已编码粘贴链接”与“原始密码输入”之间出现双重编码或误解码**。缓解：共享单测全覆盖 `@`、`:`、`#`、`?`、`/`、`\`、`+`、`&`、`=`、`%20`、`%25`、`100%ok`、空格与中文密码，并在 `lifecycle.test.ts` 用真实 HTTP CONNECT Basic 鉴权代理验证实际发出的 `Proxy-Authorization` 解码值与原密码逐字节一致。
- **风险 2：桌面热更新过渡期旧宿主与新前端/新节点混跑**。缓解：所有新增 JSON 字段均为可选，且 `apps/desktop` 同步重新生成校验器，并保留既有 `additionalProperties` 宽松兼容。
- **风险 3：编辑其他设置、切换无认证代理或重启失败回滚时误清/残留旧密码与环境变量**。缓解：真值表全分支写入 `packages/product-contracts/tests/desktop-local.test.ts` 与 `apps/node/tests/desktop-local-admin.test.ts`（含无代理节点提交坏认证代理失败回滚与停用代理的 `process.env` 清理回归测试），并在前端同步更新 `isProxyDraftChanged` 与 `sameInspectProxy`。
- **风险 4：单侧凭据代理在不同 HTTP 客户端运行时的认证头差异，以及存量尾斜杠代理 URL 升级后首次归一化重启**。缓解：已在接口 §2 明确 `undici` / `node:https` / CLI 对 `user@` 与 `:tok@` 的运行时边界，并在决策 2 注明存量尾斜杠仅在升级后首次保存时一次性规范化。
- **回退**：全部字段为增量可选，底层仍写入标准 `gateway.environment` 代理键；回退本 PR 仅恢复旧界面校验与旧三字段协议，不影响既有 `config.yaml` 启动或非代理功能。

## 一次性部署迁移

无。代理配置继续持久化在既有本机 `config.yaml` 的 `gateway.environment` 中，无需对历史数据或服务端数据库执行一次性迁移。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离工作树 IM + Vite UI + 本机 Node | `./scripts/e2e-down.sh --wt /tmp/crewden-1015/run` | `pnpm build && ./scripts/e2e-up.sh --wt /tmp/crewden-1015/run --vite --main-config /tmp/crewden-1015/empty.yaml` | 读取 `/tmp/crewden-1015/run/.e2e-ports.env` 中的 `IM_URL` 与 `UI_URL`，确认 `GET $IM_URL/health` 返回 200 且测试账号下本机节点在线 |
| 本地回环带 Basic 鉴权测试代理与受控模拟模型上游（脚本驻留 `/tmp/crewden-1015`） | 仅在审查收口后由 owner 终止对应测试代理进程 PID | 由验收脚本在 `127.0.0.1` 随机端口启动仅接受指定 `Basic base64(user:pass)` 的 HTTP CONNECT 代理与本地模拟模型端点 | 未携带凭据返回 `407 Proxy Authentication Required`，携带正确凭据返回 `200 Connection Established` 并记录脱敏审计计数 |

**Review 驱动方式**：核对单测与 `cargo test`、`pnpm check:client-contracts` 后，在活着的隔离栈中用 Chromium 访问 `UI_URL` 的 `/onboarding`、`/settings/models` 与 `/settings/nodes`（桌面模式通过 Playwright 注入受控桌面启动上下文并将 `/desktop/v1/local-node/*` 转发至真实隔离 `local-admin` CLI），实操粘贴带特殊字符账号密码的回环认证代理链接、验证保存重连与真实 `Proxy-Authorization` 流量、验证二次打开不回显密码及无关修改免重启热更新、显式清除密码与关闭代理，并同时核查普通浏览器下只读指路不变与 `1344×900` / `840×680` 画面。

**验收前置**：无外部商业账号或真实内网环境依赖；全程使用本地回环带 Basic 鉴权的测试代理与受控模拟模型响应。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-authenticated-proxy | 认证模型代理全链路支持 | 无 | 单组 | `packages/product-contracts`（wire/parser/merge/extract/redaction）、`apps/desktop` 生成校验文件、`apps/node`（`local-admin.ts`/`lifecycle.ts` 与测试）、`src/IM/frontend`（共享代理表单组件、`ModelProxyDialog`、`DesktopLocalComputerCard` 与测试）及 `docs/specs` 归并 | **[reviewer]** 覆盖 `spec.md` 全部 Requirement/Scenario：1) 首次引导、日常模型设置与本机节点高级设置三处均支持直接粘贴 `http(s)://user:pass@host:port` 自动拆分与独立填写（含特殊字符密码），且独立凭据与地址内嵌凭据冲突时明确拦截、保留草稿不静默覆盖；2) 二次打开绝不回显明文密码，无关修改沿用密码且不破坏免重启热更新，仅改地址/账号沿用密码，显式清除/清空原认证账号/关闭代理彻底销毁旧密码；3) 界面清晰提示本地命令行工具继承代理，在 `1344×900` 与 `840×680` 下无挤压错位；4) 日志（含先脱敏再过滤防 `log_query` 旁路）与错误诊断不泄露明文密码，重启失败回滚后不向恢复节点残留失败代理凭据，真实带 Basic 鉴权本地回环代理端到端验证模型连通成立。<br>**[worker]** 1) `packages/product-contracts`、`apps/node`（含 `lifecycle.test.ts` Basic 鉴权代理实测与 `desktop-local-admin.test.ts` 坏认证代理失败回滚 / 停用代理 `process.env` 清理及 `readLogTail` 先脱敏再过滤回归测试）、`src/IM/frontend` 窄测与全量相关 Vitest 通过；2) `pnpm exec tsx scripts/generate-desktop-http.ts --check` 与 `cargo test --manifest-path apps/desktop/Cargo.toml` 通过；3) `pnpm build` 与前端构建通过；4) 完成隔离栈端到端实测、`1344×900` 录屏与 `840×680` 截图留证；5) 归并 delta-spec 至 `docs/specs/im/agents-nodes.md` 与 `docs/specs/im/desktop-client.md` 并通过 `./scripts/docs-check` 与 `check_platform_parity.py`。 |
