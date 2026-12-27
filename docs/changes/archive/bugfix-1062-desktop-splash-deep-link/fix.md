# bugfix-1062: 桌面端启动准备页与失败页支持 `crewden-desktop://` 深链确认与拦截反馈

## Relations

- Related: feat-790-desktop-client, feat-921-desktop-local-solo-workspace, bugfix-1047-desktop-windows-paths-splash-and-tray

## 原始报告

Windows 10/11 实测报告（`nano-windows-bug-report-2026-12-21.md`）记录桌面端失败页无深链反馈问题（W4）：

> **W4：失败页吞掉 `crewden-desktop://` 连接请求的界面反馈**
> 桌面端停在“本机工作区未能启动”时，通过系统协议打开 `crewden-desktop://connect?origin=https%3A%2F%2Fim.example.invalid%2F`，桌面端内部记下了待切换的服务器，但之后 60 秒界面一直是失败页，没有任何确认或提示。
> 请求后 `/desktop/internal/status` 的 `pending_server_switch` 从 `null` 变为 `{target_origin: https://im.example.invalid}`，`deep_link_error=null`，说明请求已被接收。

用户已确认采用成熟商业桌面产品的交互策略（方案 A）：无论桌面端处于运行环境解压中、初始化失败、本机团队启动中还是本机团队启动失败页，收到外部 `crewden-desktop://` 深链时均在当前页立即渲染确认或安全拦截卡片；确认后若运行环境已就绪则立即中止本机启动并直达目标团队登录或配对页，若仍在解压则保存目标并在解压完成后自动进入目标登录或配对页。

## 现象 / 复现

- 当桌面端处于 `!state.is_workspace_ready(&cfg)`（首次解压中、初始化失败、Solo 启动中或 Solo 启动失败）时，宿主返回内嵌 HTML（`render_seed_preparation_html`）而非 React SPA。
- 外部网页点击 `crewden-desktop://connect?origin=...`、`crewden-desktop://pair?...` / `pair-node?...` 或被安全策略拦截的公网明文 HTTP 链接时，`handle_deep_link_url` 将结果写入内存中的 `pending_server_switch` / `deep_link_error` 并聚焦窗口，但内嵌页面完全不消费这两个字段，导致窗口置前后无任何确认或错误反馈。
- 若本机工作区一直停在失败页，确认框永远不会出现；点击页面下方手动“加入团队”还会通过 `apply_server_switch` 清空挂起的深链请求。

## 根因

- `feat-790-desktop-client` 将深链确认与明文 HTTP 拦截弹窗实现在前端 SPA 的 `DesktopServerSwitchModal`（挂载于 `providers.tsx`），而 `feat-921-desktop-local-solo-workspace` 扩展宿主内嵌准备/失败页 `render_seed_preparation_html` 时，未将 `pending_server_switch`、`deep_link_error` 及 `/desktop/v1/server/pending/dismiss` 接入内嵌页状态机与渲染逻辑。
- `scripts/generate-desktop-http.ts` 未向 Rust 非测试代码导出 `DISMISS_PENDING_SERVER` 路由常量。

原始设计意图与修复必须保住的不变量：
- 外部深链不得静默切换服务器，必须经用户显式确认；公网明文 HTTP 仍须拦截并清晰告知原因，内网明文 HTTP 仍须展示安全风险警示。
- 内嵌页全部动态文本严格通过 `.textContent` 渲染且 `INIT` JSON 经 `escape_inline_script_json` 转义，杜绝 `</script>`、U+2028/U+2029 与 XSS 注入。
- 确认切换目标团队时复用 `PUT /desktop/v1/server` 既有契约（自动取消在途 Solo 启动并切至 `remote` 模式）；若为带 `pairing_code` 的配对深链，须保留 `/pair?kind=<kind>#code=<code>` 目标路由（无论运行环境已就绪还是仍在解压中，就绪后均准确落到配对页）。
- 仅在 `scripts/generate-desktop-http.ts` 增加生产端常量导出并重新生成 `apps/desktop/src/generated_desktop_http.rs`，不改变 HTTP 路由路径或 schema。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| M1-fix | 准备/启动/失败内嵌页在收到 `connect`、`pair`/`pair-node`（含内网明文 HTTP 提示）及公网明文/非法深链错误时的确认、取消、跨解压保留配对路由、即时事件监听与转义防 XSS 逻辑是否正确，且与 `generated_desktop_http.rs` 契约一致 | change-code-review | `cargo test --locked --lib --manifest-path apps/desktop/Cargo.toml host_server::tests`（含新增端到端深链确认/取消/转义回归测试）+ `test_client_contract_parity.py` + 仓库门禁脚本 |

**关键旅程录屏**: 不录：宿主内嵌 HTML 准备/失败页的深链弹窗接入，由真实本地回环宿主 HTTP 与 DOM/JSON 渲染回归测试完整覆盖，后续可在桌面实机进一步复核视觉表现。

## 修复

- `scripts/generate-desktop-http.ts` 与 `apps/desktop/src/generated_desktop_http.rs`：
  - 将既有 `/desktop/v1/server/pending/dismiss` 路由常量 `DISMISS_PENDING_SERVER` 纳入 Rust 生产代码导出并重新生成 `generated_desktop_http.rs`，避免内嵌页硬编码端点路径。
- `apps/desktop/src/host_server.rs`（`render_seed_preparation_html`）：
  - 在 `INIT` 载荷中注入 `dismissPendingServer`、`contextEventName`（`crewden:host-context-updated`）、`pendingServerSwitch` 与 `deepLinkError`，全部经 `escape_inline_script_json` 安全转义。
  - 新增与主界面 `DesktopServerSwitchModal` 对齐的深链确认 / 安全拦截浮层（`data-testid="splash-deep-link-modal"`），严格使用 `.textContent` 渲染动态内容：
    - 覆盖公网明文 HTTP 拦截与非法连接错误（`deepLinkError`）及确认关闭；
    - 覆盖普通团队连接（`connect`）与配对深链（`pair` / `pair-node`），含内网明文 HTTP 风险提示；
    - 在运行环境解压中、初始化失败、本机团队启动中、本机团队启动失败 4 种宿主页面状态均立即响应（同时监听 `crewden:host-context-updated`、`focus` 与 600ms 轮询）；
    - 用户点击“确认切换”调用 `PUT /desktop/v1/server`：若运行环境已就绪（`seed_ready == true`）立即中止本机启动并跳转 `/login` 或 `/pair?kind=<kind>#code=<code>`；若仍在解压，记录 `pendingPostSeedRoute`、切入目标团队解压态并在就绪后自动跳转目标登录或配对页；点击“保留原服务 / 我知道了”调用 `POST /desktop/v1/server/pending/dismiss` 清除挂起状态。
    - 引入请求代次 `ctxSeq` 与 `dlBusy` 双重守卫，阻止确认/取消在途期间的并发轮询抢先跳转或闪回旧弹窗；通过页面底部手动“加入团队”表单或已保存团队按钮切换远端服务时同步重置 `pendingPostSeedRoute = "/login"` 并清空挂起深链状态；切换弹窗目标/错误视图或关闭弹窗时通过 `dlModalKey` 自动清理残留的 `#dl-action-err`；弹窗首次打开时自动聚焦安全取消按钮（「保留原服务」/「我知道了」，轮询不抢焦点），并支持按 `Escape` 键安全关闭。
  - 新增端到端测试 `seed_preparation_splash_surfaces_deep_link_confirmation_errors_and_switch_flow`，除覆盖 Solo 失败页深链渲染、dismiss 清理、解压中内网配对深链字段注入、含 `</script>` 与 `U+2028` 逃逸字符的 `deepLinkError` 转义与确认切服外，还在 Node `vm` 中真实执行渲染出的内嵌 `<script>`，验证 `dlBusy` 拦截并发轮询跳转、跨解压跳配对页、手动切服清空旧配对路由、错误态自动清理以及首次打开聚焦与 `Escape` 关闭。

## 验证

- `git diff --check`：无空白或补丁格式异常。
- `tsx scripts/generate-desktop-http.ts`：重新生成 `generated_desktop_http.rs` 与当前提交完全一致。
- `node --check`：校验 `render_seed_preparation_html` 内嵌 `<script>` 语法无误。
- `cargo test --locked --lib --manifest-path apps/desktop/Cargo.toml -- seed_preparation_splash enforces_deep_link pair_redeem`：4 passed, 0 failed（R3 含 Node VM 真实脚本状态机 5 场景验证，耗时 0.16s）。
- `cargo test --locked --lib --manifest-path apps/desktop/Cargo.toml host_server::tests::mounted_http_contract`：1 passed, 0 failed。
