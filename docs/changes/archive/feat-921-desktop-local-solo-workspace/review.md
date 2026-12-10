# feat-921-desktop-local-solo-workspace: Review

## 范围与版本

- 本次问题与需求/设计位置：[spec.md](spec.md)、[design.md](design.md)、[design-review.md](design-review.md)、[specs/im/desktop-client.md](specs/im/desktop-client.md)、[specs/im/auth-tenancy.md](specs/im/auth-tenancy.md)、[specs/im/spec.md](specs/im/spec.md)
- 实际 `executed_base` / `validated_at`：`efd081b81af97ca5fac48bc6e20e1b9149c54cad` / `cf0627c12c11984e840981ea139e2deebacb6636`（首轮冻结受审提交 `0ff3172bc6015a6b9541a5102029cf4e7374ed40`）
- 最终 `effective_base` / `effective_through` 与保留依据：`b0f31c85524ac969acecbb4add9bc041121bf7cc` / `9d4e0995eb71fc2d54944152b6a8efef13707c41`（变基同步最新 `origin/develop` 仅重生成单文件 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`，经 `pnpm build`、`pnpm typecheck`、`pnpm check:client-contracts`、`pnpm check:ios-runtime`、`pnpm inventory:contracts` 与 `solo-bootstrap.test.ts` 复核完全等价）
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| G1-Q1：Desktop 归档、`layout.mjs verify`（含 `sharp` PNG 冒烟）与双平台 CI Solo/Remote 拆分覆盖 | `change-code-review` · 独立审查子代理 `79665ba0`（full + closure） | `pass` | `scripts/desktop_archive_graph.py:158`、`scripts/build-desktop-archives.py:48-67,514-521`、`packaging/desktop/layout.mjs:53-62`、`packaging/desktop/macos/smoke.sh:48`、`packaging/desktop/windows/smoke.ps1:109-110`、`.github/workflows/desktop-candidate.yml:129`；实测真种子包内置 Node `layout.mjs verify` 退出码 `0` 且 `pytest tests/unit/test_desktop_packaging.py tests/contract/test_ci_change_scope_contract.py`（96 passed）通过；PR 提交后由 GitHub Actions `desktop-candidate.yml` 执行 macOS 与 Windows 双端实机安装包冒烟。 |
| G1-Q2：`solo-bootstrap` fail-closed 安全边界、`/setup` 互斥、宿主代理 `403` 拦截与 `refresh_token` 隔离 | `change-code-review` · 独立审查子代理 `79665ba0`（full + retained） | `pass` | `apps/im-server/src/{server.ts:156-168,247, main.ts:62-72,102-106, identity.ts:587-649, identity-routes.ts:163,246-283}`、`apps/desktop/src/host_server.rs:2365-2429,2755-2823`；`pnpm exec vitest run apps/im-server/tests/solo-bootstrap.test.ts`（4 passed）与 `cargo test` 专项断言通过。 |
| G1-Q3：双键模型、`local-admin --config`、进程监管、30 天刷新自愈、异步安全热更新回滚、`shell_protocol` 递增及 `R2-R1`/`R2-R2` | `change-code-review` · 独立审查子代理 `79665ba0`（full + closure） | `pass` | `apps/desktop/src/{config.rs:453-496,627-652, local_im.rs:55-162,353-532,784-1035, host_server.rs:1310-1486,2535-2643,5246-5266, updater.rs:1209-1212,1803-1940,3408-3478}`；`cargo test --manifest-path apps/desktop/Cargo.toml`（55 passed, 0 failed）与 `apps/node/tests/node-updater.test.ts`（11 passed）通过。 |
| G1-Q4：前端导流与精简、双向无登出切服、五端契约生成、架构依赖红线、`SPEC.md` 与 `corrected-delta` 校对 | `change-code-review` · 独立审查子代理 `79665ba0`（full + corrected-delta） | `pass` | `SPEC.md:22-26,59`、`src/IM/frontend/src/desktop/*`；`pnpm check:client-contracts`、`pnpm inventory:contracts`（`imMethodPathPairs: 306`）、`pytest tests/contract/`（170 passed）、`./scripts/docs-check` 全部退出码 `0`；`corrected-delta` 结论为 `aligned`。 |
| G2-Q1：全新本机冷启动双路径（准备页与引导首屏立刻进团队 vs 免登录直达 Step 1 → Step 2 → `/chat`、无闪现 Step 0、关闭续接） | `product-journey-review` + `frontend-experience-review` · 独立审查子代理 `7665271b`（隔离实测，`0ff3172bc` 审查并经无前端改动保留至 `cf0627c12`） | `retained` | 在 `--isolated-root` 真实种子包环境实测准备页直接切团队服、`MutationObserver` 核验零闪现 Step 0、通过本机回环 OpenAI-compatible 桩走通模型验证 → Step 2（隐藏协作范围）→ 创建 `owner_only` PA → `/chat` 真实 Solo IM ↔ Solo Node ↔ DSH 回复与原生轨迹查看（客观限制：仅外部收费商业 LLM API 由本机 OpenAI 协议桩替代）；检视 `1280×800` 与 `900×600` 截图确认主次协调无裁切。 |
| G2-Q2：本机工作台多租户/密码噪音精简与完全断网冷启动可用性 | `product-journey-review` + `frontend-experience-review` · 独立审查子代理 `7665271b`（隔离实测 + retained） | `retained` | 亲自实测并检视 `UserMenu`、`MePage`（`390×844`）、`AccountPage`、`OnboardingPage` Step 2、`PersonalAgentDialog`、普通助手创建/详情页与主导航，确认退出登录、团队空间、成员审批、密码/邮箱/OAuth 及协作范围全部隐藏且无裸露 `solo://local`；以 `HTTP_PROXY=http://127.0.0.1:1` 断网冷启动直接进入 `/chat` 完整展示既有对话历史。 |
| G2-Q3：存量远端 `host-config.json`、企业预设 `desktop-defaults.json` 兼容与 Solo ↔ Remote 登录态双向隔离切换 | `product-journey-review` + `frontend-experience-review` · 独立审查子代理 `7665271b`（隔离实测 + retained） | `retained` | 独立隔离实例核实旧版无 `workspace_mode` 的 `host-config.json` 与 `desktop-defaults.json` 均零回归保持 `remote` 且不拉起 `solo-im`；实测 `/login` `DesktopServerBar`（含 `380×560` 紧凑视口 `scrollWidth == 380`）与登录态 `DesktopWorkspaceSwitchDialog` 在 `本机用户` 与 `team_admin` 间双向切换，两侧会话均免重登恢复且数据严格隔离无串台。 |
| G2-Q4：本机工作区启动失败诊断页一屏可读性与权限恢复闭环 | `product-journey-review` + `frontend-experience-review` · 独立审查子代理 `7665271b`（隔离实测 + retained） | `retained` | 在只读 `nano/solo-im`（`chmod 500`）隔离实例核实 `74ms` 呈现中文诊断卡（`1280×800` 与 `900×600` 一屏完整可读），「重试启动」「查看本机日志」「连接团队 / 自建服务器」均可正常交互；恢复 `chmod 700` 点击「重试启动」后自动避让端口至 `18012` 并平滑进入 `/onboarding` Step 1。 |

## Findings 与关闭

- **`G1-F1`**（`packaging/desktop/macos/smoke.sh:47-48`、`packaging/desktop/windows/smoke.ps1:106-110`、`.github/workflows/desktop-candidate.yml:128-129`，`WARNING` / `CONFIRMED`）：首轮双平台 CI 冒烟脚本未显式调用 `runtime/layout.mjs verify` 执行 `sharp` 1×1 PNG 编码校验。**Resolution**：在三处脚本均补入 `<bundled_node> <version_root>/runtime/layout.mjs verify <version_root>` 并在 `tests/unit/test_desktop_packaging.py:142-152` 新增契约断言。**关闭依据**：独立审查者 `79665ba0` 在 `cf0627c12c11984e840981ea139e2deebacb6636` 复跑契约测试确认 `closed`。
- **`G1-F2`**（`apps/desktop/src/updater.rs:1209-1212`，`WARNING` / `CONFIRMED`）：`finish_ui_boot` 30 秒超时回退异步任务等待 `solo_transition_lock` 期间若并发切至 `Remote`，获锁后未重检 `is_solo()`。**Resolution**：获锁后立即复核 `if !state_rb.host_config.read().unwrap().is_solo() { return; }` 并新增并发单测（`updater.rs:3408-3478`）。**关闭依据**：独立审查者 `79665ba0` 在 `cf0627c12c11984e840981ea139e2deebacb6636` 复跑 `cargo test` 确认 `closed`。
- **`G1-F3`**（`apps/desktop/src/host_server.rs:1328-1334`，`WARNING` / `CONFIRMED`）：`stop_solo_node_only` 在获取 `node_lifecycle` 锁前提前判定 `!active_path.is_file()` 早退，使 `R2-R2` 首次连接取消存在竞态窗口。**Resolution**：将 `!active_path.is_file()` 移入 `spawn_blocking` 内的 `let _guard = lock.lock().unwrap();` 之后并新增持锁序列化回归断言（`host_server.rs:5246-5266`）。**关闭依据**：独立审查者 `79665ba0` 在 `cf0627c12c11984e840981ea139e2deebacb6636` 复跑 `cargo test` 确认 `closed`。
- **非阻塞可选观察（`INFO`）**：G2 记录 2 条不影响理解与操作的可选体验润色建议（`/settings/account` 底部「连接团队 / 自建服务器」按钮在固定侧栏宽度下可加 `nowrap`，以及 `/chat` 会话筛选胶囊保留既有「同事」筛选项可留待 Unit 2 原地开启团队能力统一衔接）；当前无存活阻塞 findings。

## 流程收口

- 重要目标和关键设计覆盖：`design.md` D1–D7、五端对齐矩阵（含 `shell_protocol` 递增 macOS `3` / Windows `4`、iOS 生成契约同步、根目录 `SPEC.md` 同步）、Gate 2 `R2-R1`/`R2-R2` 顺带建议及 `M1` 全部退出标准均已落实并通过独立验证。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：`aligned`；`specs/im/{desktop-client,auth-tenancy,spec}.md` 已完整归并至 `docs/specs/im/{desktop-client,auth-tenancy,spec}.md`（`Auth and Tenancy` `23 → 24`，`Desktop Client` `9 → 10`）。
- 版本变化后保留 / 补验的判断与依据：`0ff3172bc..cf0627c12` 仅含 CI 冒烟脚本与两处 Rust 并发锁保护（零前端改动），由 G1 复审关闭并保留 G2 通过结论；`cf0627c12..9d4e0995e` 变基最新 `origin/develop` 仅重生成 `NativeHTTPValidation.js`，全量契约与类型检查复跑通过。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：全部 `--isolated-root` 实例（`selfcheck-*`、`gate4-solo`、`gate4-fail`、`gate4-g2-*`）、对照测试 IM（`18021`）及临时种子/截图目录均已优雅停止并清理，`ps` 核实零残留进程，宿主机生产目录全程零触碰；开发 worktree `.worktrees/feat-921-desktop-local-solo-workspace` 按仓库规则在 PR 合入前保留。
- 交付范围与剩余事项：归档 unit 至 `docs/changes/archive/feat-921-desktop-local-solo-workspace/`，推送 `unit/feat-921-desktop-local-solo-workspace` 创建面向 `develop` 的 PR，并盯完远端 CI（含双平台 `desktop-candidate.yml` 安装器与 Solo 冒烟）。
