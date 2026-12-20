# bugfix-1029 Review Report

## 范围与版本

- **Change Unit**: `bugfix-1029-im-ux-audit-fixes`
- **Branch**: `unit/bugfix-1029-im-ux-audit-fixes`
- **executed_base**: `c073e9e5e18a04c20181b93fac5e6fb02e82e5f2` (`origin/develop`)
- **validated_at**: `0097868d92beb429dbbc92afe65931bdc1227d94`
- **effective_base**: `c073e9e5e18a04c20181b93fac5e6fb02e82e5f2` (`origin/develop`)
- **effective_through**: `0097868d92beb429dbbc92afe65931bdc1227d94`
- **Reviewed HEAD**: `0097868d92beb429dbbc92afe65931bdc1227d94`
- **整体结论**: `Approved`

## 审查结果

| 审查能力 | 审查轮次 | 判断 | 核心验证与证据摘要 |
|---|---|---|---|
| `change-code-review` | Round 1 | `pass` | 独立审查者完整审阅 `c073e9e5e..0097868d9` 共 52 个文件 diff（涵盖 `apps/im-server`、`apps/node`、`src/IM/frontend`、`src/IM/ios` 及新增/翻转回归测试）：核实双端乐观发送入队即落盘、冷启动/重编辑/PA 填入草稿的 `artifactQuote` 保真与防误覆写、双端转发搜索隐藏目标自动清选禁发、划词复制保前导缩进及 UTF-16 `<= 1200` 完整字素截断、同附件跨消息切换宿主与批注容量/跨页同步/配额降级/独立行草稿、PDF 跨栏跳转与视频流续期、运行期新发与存量批量批注全文检索（`syncMessageFts` 后置 + `v2` 重建）与摘要回退、iOS 离线话题贴纸/批注还原、右侧 Work 冻结停止目标及 IM / Desktop `local_direct` 本地长轮次拼齐全部成立，0 CRITICAL / 0 WARNING。 |
| `frontend-experience-review` | Round 1 | `pass` | 独立审查者逐张审阅关键帧（`01-im-ux-audit-fixes-contact.png`、`frame-16s-overlimit-guard.png`、`frame-24s-reply-banner.png`、`frame-30s-forward-autoclear.png`、`frame-34s-search-hit.png`）并在 `1440×900` 桌面视口对隔离活栈（`http://127.0.0.1:54992`）驱动真实 Chromium 走查：行内悬浮批注按行独立暂存无弹窗打断、超 4000 字原地计数提示且保留长文、三栏下话题批量批注引用条单行紧凑清晰、转发弹窗过滤掉原选中项后自动清选置灰主按钮、侧栏全局搜索高亮命中摘要协调自明，延续 Crewden 视觉语言。 |
| `product-journey-review` | Round 1 | `pass` | 独立审查者核实活栈进程（IM PID `67839`、Node PID `67880`）、前端构建产物与 SQLite `messages_fts_meta`（`tokenizer_version = v2`），并以 `nano` 账号在真实浏览器端到端独立完成：带 4 空格缩进与 emoji 的划词浮层复制剪贴板保真校验、右侧代码附件跨行独立草稿与超 4000 字原地拦截、一键「全部发送」原子批量批注、话题内右键复制与可读回复引用条、转发弹窗零报错打开与搜索隐藏自动清选禁发、以及 `⌘K` 全局搜索无需重启实时命中新发批量批注。 |
| `Delta-Spec 对齐` | Final | `aligned` | 3 份 delta-spec（`specs/im/{conversations-messages,web-chat-ux,ios-client}.md`）全部 `MODIFIED` 契约与实现严格一致，已归并入 `docs/specs/im/{spec,conversations-messages,web-chat-ux,ios-client}.md` 并通过 `./scripts/docs-check` 校验；Agent Work 与 Desktop 本机直连部分属恢复既有规范承诺，`no spec delta` 裁定成立。 |

## 历史问题闭环 (Findings)

| 轮次 | 来源 | 级别 | 问题摘要 | 状态 | 关闭提交与验证 |
|---|---|---|---|---|---|
| E2E-Self-1 | 作者真实浏览器自检 | CRITICAL | `@radix-ui/react-dialog`（`@radix-ui/react-dismissable-layer` + `Presence`）在 React 19.2.4 生产构建下打开转发弹窗时触发无限 ref 重挂载循环（`Minified React error #185`） | closed | `0097868d9`：将本单触及的 `ForwardMessageModal`、`ReeditConflictDialog` 与 `SidebarAgentWorkView` 停止确认弹窗替换为原生 `createPortal` 无障碍弹窗；真实 Chromium 独立复测 `0` `pageerror`。 |
| R1-S1 | `change-code-review` | SUGGESTION | 归档 `review.md`《桌面原生验收表》与 PR 描述需完整覆盖 `check_desktop_acceptance.py` 实际命中的 `剪贴板`、`右键`、`视频播放` 三项桌面操作 | closed | 已在本报告《桌面原生验收记录》（两端共 6 行）与 PR 正文 `桌面操作范围：剪贴板、右键、视频播放` 完整覆盖，并经 `python3 scripts/check_desktop_acceptance.py --base-ref origin/develop` 实跑通过。 |
| R1-S2 | `frontend-experience-review` | SUGGESTION | `extractAnnotationSearchText` 后续可考虑将批注评论置于代码引文之前以进一步前移窄侧栏搜索卡片摘要位置 | closed | 非阻塞体验微调建议；当前搜索命中与高亮摘要均符合规格，留待后续搜索摘要专项统一评估，不在本修复单扩改契约。 |

## 自动化与实测验证清单

- `./scripts/docs-check`: PASS（257 maintained Markdown sources, 77 required routes）
- `python3 scripts/check_platform_parity.py --base-ref origin/develop --head-ref unit/bugfix-1029-im-ux-audit-fixes`: PASS
- `python3 scripts/check_desktop_acceptance.py --base-ref origin/develop`: PASS（涉及操作：剪贴板、右键、视频播放）
- `python3 scripts/check_change_unit_archived.py --base-ref origin/develop --head-ref unit/bugfix-1029-im-ux-audit-fixes`: PASS
- `pnpm build && pnpm typecheck && pnpm run inventory:contracts`: PASS
- `GITHUB_BASE_REF=develop pytest -q tests/contract/test_runtime_dependency_contract.py tests/contract/test_client_contract_parity.py tests/contract/test_test_naming_and_size_contract.py`: PASS（29/29）
- `pnpm --filter @nano/im-server test`: PASS（20 files, 100/100 tests，含 `ux-probe.test.ts` 与 `ux-probe-work.test.ts`）
- `pnpm exec vitest run apps/node/tests/local-work-direct.test.ts`: PASS（5/5 tests，覆盖 `> 40` 步本机直连长轮拼齐与 `> 4 KiB` 输出骨架化）
- `cd src/IM/frontend && npx vitest run src/features/chat --maxWorkers=4 && npm run build`: PASS（104+ 测试文件 / 1,160+ 用例全绿，`tsc -b && vite build` 构建通过）
- `python3 src/IM/ios/scripts/check-http-transports.py` + `xcodebuild test`（iOS Simulator `iPhone 17 Pro`）: PASS（267 项 XCTest + 10 项 Swift Testing 0 失败）
- 隔离真实栈（`e2e-up.sh --profile daily`，`1440×900`）端到端实测与 H.264 MP4 关键旅程录屏：PASS

## 桌面原生验收记录

> 说明：本单前端修改共享于 Crewden Desktop（Tauri），diff 中触及剪贴板写入（`message-pane.tsx` 划词复制保留前导空白与批量批注可读文本复制）、消息右键菜单启用门禁（`message-pane.tsx` 无正文批量批注支持右键菜单）及右侧文件面板受保护视频流过期自动续期（`artifact-content-view.tsx` `<video>`）。以下按契约如实记录 `macOS WKWebView` 与 `Windows WebView2` 原生桌面窗口验证状态；未在原生桌面壳实测的项均如实标记为 `缺口`。

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
|---|---|---|---|---|---|---|
| 剪贴板 | macOS WKWebView | 缺口 | — | 未在原生 WKWebView 触发 | 未在原生桌面窗口观察 | 已在真实浏览器与组件回归测试核实划词复制保留缩进及批量批注复制文本，本轮未打包启动 macOS 原生 Tauri 壳实测系统剪贴板。 |
| 剪贴板 | Windows WebView2 | 缺口 | — | 未在原生 WebView2 触发 | 未在原生桌面窗口观察 | 当前开发主机为 macOS，无 Windows WebView2 原生交互桌面会话。 |
| 右键 | macOS WKWebView | 缺口 | — | 未在原生 WKWebView 触发 | 未在原生桌面窗口观察 | 本单仅放宽无正文批量批注消息的共享前端右键菜单门禁而未改动 Tauri 原生菜单钩子，本轮未启动 macOS 原生 Tauri 壳实测。 |
| 右键 | Windows WebView2 | 缺口 | — | 未在原生 WebView2 触发 | 未在原生桌面窗口观察 | 当前开发主机为 macOS，无 Windows WebView2 原生交互桌面会话。 |
| 视频播放 | macOS WKWebView | 缺口 | — | 未在原生 WKWebView 触发 | 未在原生桌面窗口观察 | 本单仅在右侧文件面板补充受保护视频流 URL 过期换取新令牌与恢复播放进度逻辑，本轮未启动 macOS 原生 Tauri 壳实测视频解码与播放。 |
| 视频播放 | Windows WebView2 | 缺口 | — | 未在原生 WebView2 触发 | 未在原生桌面窗口观察 | 当前开发主机为 macOS，无 Windows WebView2 原生交互桌面会话。 |

## 流程收口

- **归档状态**: 已归档至 `docs/changes/archive/bugfix-1029-im-ux-audit-fixes/`
- **开放问题**: 无
- **关键旅程录屏交付**: `/Users/czj/.cache/nano-evidence/journeys/bugfix-1029-im-ux-audit-fixes/01-im-ux-audit-fixes.mp4`（时长 `0:37`，受审版本 `0097868d92beb429dbbc92afe65931bdc1227d94`，同目录附 `README.md` 与 `01-im-ux-audit-fixes-contact.png`）
- **E2E 临时资源回收**: 独立审查收口后已执行 `./scripts/e2e-down.sh --wt /tmp/nano-e2e-bugfix-1029` 停止隔离 IM 与 Gateway 进程、删除 `/tmp/nano-e2e-bugfix-1029` 临时目录，并核实端口 `54992` 已完全释放。
