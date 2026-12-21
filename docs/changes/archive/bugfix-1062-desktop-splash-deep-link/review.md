# bugfix-1062: 桌面端启动准备页与失败页支持 `crewden-desktop://` 深链确认与拦截反馈 — 独立审查记录

## 范围与版本

- 审查范围见 [fix.md](fix.md)，涵盖 `scripts/generate-desktop-http.ts`、`apps/desktop/src/generated_desktop_http.rs` 与 `apps/desktop/src/host_server.rs`（`render_seed_preparation_html` 深链确认/安全拦截浮层、竞态与路由守卫及回归测试）。
- executed_base: 8c622a52b9e2add9727ff97fef242de42794c1ec
- validated_at: 199fd53880ccf3f3a609004b94f56e8e0d495bd1
- effective_base: 8c622a52b9e2add9727ff97fef242de42794c1ec
- effective_through: 199fd53880ccf3f3a609004b94f56e8e0d495bd1
- 整体结论：Approved

## 审查结果

| 审查项 | 能力 | 判断 | 证据与说明 |
|---|---|---|---|
| 四种宿主内嵌页状态下深链确认与安全拦截渲染、XSS/转义防护 | `change-code-review`，独立审查者 `Independent Code Reviewer (bugfix-1062)` | `pass` | 受审版本 `199fd53880ccf3f3a609004b94f56e8e0d495bd1`：覆盖解压中、初始化失败、Solo 启动中、Solo 启动失败全状态；动态文本全部经 `.textContent` 渲染、`INIT` 经 `escape_inline_script_json` 转义，已含 `</script>` 与 `U+2028` 逃逸断言；`dlModalKey` 保障切错/切目标时清理残留 `#dl-action-err` |
| 确认切换/取消并发竞态守卫与跨解压配对路由隔离 | `change-code-review`，独立审查者 `Independent Code Reviewer (bugfix-1062)` | `pass` | 引入 `ctxSeq` + `dlBusy` 在 `refreshContext()` 入口及两次 `await` 后守卫，杜绝切服在途被并发轮询抢跳 `/login` 丢失 `pairing_code`；底部手动“加入团队”与已保存团队快捷切服同步重置 `pendingPostSeedRoute = "/login"` 并清理挂起深链状态 |
| `generate-desktop-http.ts` 契约一致性与端到端 + Node VM 状态机测试 | `change-code-review`，独立审查者 `Independent Code Reviewer (bugfix-1062)` | `pass` | `scripts/generate-desktop-http.ts --check`、`tests/contract/test_client_contract_parity.py`（11 passed）、`mounted_http_contract`（1 passed）与 `seed_preparation_splash` 等 4 项测试（含 Node VM 真实执行 4 个内嵌脚本交互场景，0.13s）全过 |
| `fix.md` 一致性与契约校对（corrected-delta） | `change-code-review`，独立审查者 `Independent Code Reviewer (bugfix-1062)` | `no spec delta` | `fix.md` 与最终实现、测试和原始日志一致，不改变 HTTP 路由路径、schema 或对外产品契约 |

## Findings 与关闭

- **F1（High，已关闭）**：首轮 `c704c118e` 中 `refreshContext()` 在 `dlBusy === true` 时未阻止就绪跳转，确认配对深链切服在途可能被并发轮询抢跳 `/login` 丢失 `pairing_code`。`199fd5388` 引入单调递增代次 `ctxSeq` 并在 `refreshContext()` 入口与 `await` 后双重检查 `dlBusy || seq !== ctxSeq`，经 Node VM 场景 `(a)` 与独立复验关闭。
- **F2（Medium，已关闭）**：首轮在 `seed_ready == false` 下确认配对深链后，改用底部手动“加入团队”表单或已保存团队按钮切服未清空 `pendingPostSeedRoute`。`199fd5388` 在两处手动切服路径均重置 `pendingPostSeedRoute = "/login"` 并清空 `pendingServerSwitch`/`deepLinkError`，经 Node VM 场景 `(c)` 与独立复验关闭。
- **F3（Low，已关闭）**：首轮切服报错后切换弹窗目标或进入 `deepLinkError` 视图时 `#dl-action-err` 未自动隐藏。`199fd5388` 按 `dlModalKey` 自动清理错误提示，经 Node VM 场景 `(d)` 与独立复验关闭。
- **F4（Medium，已关闭）**：首轮测试未实际执行内嵌 `<script>` 交互逻辑及带 `</script>` 逃逸字符的深链错误负载。`199fd5388` 补齐转义断言与 Node `vm` 4 场景真实执行回归测试，经独立复验关闭。

## 桌面原生验收

桌面操作范围：外链与协议

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
| --- | --- | --- | --- | --- | --- | --- |
| 外链与协议 | macOS WKWebView | 缺口 | — | — | — | 本次仅补齐宿主内嵌准备/失败页对既有 `/desktop/v1/context` 深链状态的弹窗交互与路由切换，未改动 macOS 原生协议注册或分发代码；当前自动化批次未启动独立 macOS WKWebView 桌面窗口会话（已由回环宿主 HTTP 与 Node VM 内嵌脚本 4 场景状态机测试验证） |
| 外链与协议 | Windows WebView2 | 缺口 | — | — | — | 当前 macOS 开发宿主无可用 Windows WebView2 交互桌面会话（已由回环宿主 HTTP 与 Node VM 内嵌脚本 4 场景状态机测试覆盖，真机实测留待 Windows 候选包验收） |

## 流程收口

- 重要目标和关键设计覆盖：W4 方案 A 全状态深链确认/安全拦截反馈与跨解压配对路由保护全部落地，两轮独立审查闭合全部 findings 并获 `Approved`。
- 开放问题 / pending / inconclusive：无。
- 最终 delta 校对：no spec delta。
- 版本变化后保留 / 补验的判断与依据：`c704c118e..199fd5388` 仅修改 `apps/desktop/src/host_server.rs` 与 `fix.md`，R1 已审的 `generate-desktop-http.ts` / `generated_desktop_http.rs` 契约校验保留有效，增量改动与 Node VM 状态机测试在 `199fd5388` 独立复验通过。
- 关键旅程录屏：不录（宿主内嵌 HTML 准备/失败页深链弹窗接入，由本地回环 HTTP 与 Node VM 脚本状态机测试覆盖）。
- 测试资源回收结果：临时共享 Rust 构建目录 `.worktrees/.cargo-target-bugfix-1062` 已删除回收，未遗留后台进程；开发 worktree 依规则保留至 PR 合入后清理。
- 交付范围与剩余事项：归档 unit、推送分支并向 `develop` 提交 PR，等待远端 CI 验证后由人工审查与合入。
